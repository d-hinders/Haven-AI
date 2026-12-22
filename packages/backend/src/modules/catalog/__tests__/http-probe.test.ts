/**
 * Plain-HTTP catalogue probe tests (#5249).
 *
 * Pure-unit: the one I/O seam (`request`, the guard's `safeRequest`) is
 * injected, and a second group runs the REAL `safeRequest` over a fake
 * transport, so the headers that would reach a merchant are read off the wire
 * shape and not off this module's arguments.
 *
 * The bar is `probe.test.ts`'s: every guard has a test that shows it saying
 * NO, and the read-only discipline is pinned by an assertion on this module's
 * own import lines.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '@haven_ai/core/comment-stripper'
import {
  HTTP_PROBE_MAX_BODY_BYTES,
  HTTP_PROBE_MAX_BODY_DEPTH,
  HTTP_PROBE_MAX_BYTES,
  HTTP_PROBE_MAX_PRODUCTS,
  HTTP_PROBE_MAX_URL_LENGTH,
  HTTP_PROBE_TIMEOUT_MS,
  pickProbeTarget,
  probeHttpSubmission,
  readProbeDocument,
  resolveProductUrl,
  type GuardedSend,
  type HttpProbeResult,
} from '../http-probe.js'
import {
  safeRequest,
  type GuardedRequest,
  type PinnedRequest,
  type PinnedResponse,
  type SafeFetchOptions,
  type SafeFetchResult,
} from '../../../infra/http/ssrf-guard.js'

const HOST = 'shop.example'
const FIXTURE = readFileSync(fileURLToPath(new URL('./fixtures/kit-merchant-x402.json', import.meta.url)), 'utf8')
const FIXTURE_DOC = JSON.parse(FIXTURE) as Record<string, unknown> & {
  network: string
  pay_to: string
  asset: string
  products: Array<Record<string, unknown>>
}

/** The challenge a kit answers an unpaid product call with (`paywall-proxy/src/challenge.ts`). */
function kitChallenge(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    x402Version: 2,
    resource: { url: `https://${HOST}/v3/compat/chat/completions`, description: 'x', mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'exact',
        network: FIXTURE_DOC.network,
        amount: '10000',
        asset: FIXTURE_DOC.asset,
        payTo: FIXTURE_DOC.pay_to,
        maxTimeoutSeconds: 60,
        extra: { name: 'USDC', version: '2' },
        ...over,
      },
    ],
  }
}

function ok(status: number, body: unknown, headers: Record<string, string> = {}): SafeFetchResult {
  return {
    ok: true,
    status,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers,
    finalUrl: `https://${HOST}/`,
  }
}

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64')

type Call = [url: string, request: GuardedRequest, options: SafeFetchOptions | undefined]

/** A scripted transport: one response per request, in order. */
function scripted(...responses: SafeFetchResult[]): GuardedSend & { calls: Call[] } {
  const calls: Call[] = []
  const send = (async (url: string, request: GuardedRequest, options?: SafeFetchOptions) => {
    calls.push([url, request, options])
    const next = responses[calls.length - 1]
    if (next === undefined) throw new Error(`no scripted response for request ${calls.length}`)
    return next
  }) as GuardedSend & { calls: Call[] }
  send.calls = calls
  return send
}

/** A document with the fixture's network and recipient and the given products. */
function documentWith(products: unknown[], over: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...FIXTURE_DOC, products, ...over })
}

const GET_PRODUCT = { id: 'quote', name: 'A quote', route: 'GET /quote', description: 'One quote.' }

function expectFailure(result: HttpProbeResult, reason: string, leg: string): void {
  expect(result).toMatchObject({ ok: false, reason, leg })
}

describe('probeHttpSubmission: the kit fixture reaches verified (#5249)', () => {
  it('reads the document, sends one unpaid POST with the product example, and passes on a payable 402', async () => {
    const send = scripted(ok(200, FIXTURE), ok(402, kitChallenge()))
    const at = new Date('2026-12-22T10:00:00.000Z')
    const result = await probeHttpSubmission(HOST, { request: send, now: () => at })

    // The whole result, key for key: a price or a recipient added to the
    // listing fails here.
    expect(result).toEqual({
      ok: true,
      verifiedAt: at,
      listing: {
        name: 'GPT-5 mini, 1,000 output tokens',
        description: FIXTURE_DOC.products[0]!.description,
        entrypoint: 'gpt-5-mini-1k',
        probedUrl: `https://${HOST}/v3/compat/chat/completions`,
        httpMethod: 'POST',
        bodyExample: FIXTURE_DOC.products[0]!.input_example,
        network: 'eip155:84532',
        merchantName: 'Haven inference demo',
      },
    })

    // Exactly two requests, both to the submission hostname.
    expect(send.calls).toHaveLength(2)
    expect(send.calls.map(([url]) => new URL(url).hostname)).toEqual([HOST, HOST])
    expect(send.calls[0]![0]).toBe(`https://${HOST}/.well-known/x402`)
    expect(send.calls[1]![0]).toBe(`https://${HOST}/v3/compat/chat/completions`)
  })

  it('sends exactly a method, a body and an accept value, under the same-host guard budget, on both requests', async () => {
    const send = scripted(ok(200, FIXTURE), ok(402, kitChallenge()))
    await probeHttpSubmission(HOST, { request: send })

    const guard = { timeoutMs: 5_000, maxBytes: 256 * 1024, sameHostOnly: true }
    expect(HTTP_PROBE_TIMEOUT_MS).toBe(5_000)
    expect(HTTP_PROBE_MAX_BYTES).toBe(256 * 1024)
    // toEqual on the whole argument: a `headers` key on the request or an
    // `extraHeaders` key on the options (the only ways this module could try
    // to add a header) fails here.
    expect(send.calls[0]![1]).toEqual({ method: 'GET', body: null, accept: 'application/json' })
    expect(send.calls[0]![2]).toEqual(guard)
    expect(send.calls[1]![1]).toEqual({
      method: 'POST',
      body: JSON.stringify(FIXTURE_DOC.products[0]!.input_example),
      accept: 'application/json',
    })
    // The product call follows no redirect either.
    expect(send.calls[1]![2]).toEqual({ ...guard, maxRedirects: 0 })
  })

  it('reads the challenge from the PAYMENT-REQUIRED header before the body', async () => {
    // A payable header beside a body that is not a challenge at all.
    const fromHeader = scripted(
      ok(200, FIXTURE),
      ok(402, { error: 'payment_required' }, { 'payment-required': b64(kitChallenge()) }),
    )
    expect((await probeHttpSubmission(HOST, { request: fromHeader })).ok).toBe(true)

    // Header first means the header decides: a header naming another
    // recipient fails although the body's challenge would pass.
    const headerWins = scripted(
      ok(200, FIXTURE),
      ok(402, kitChallenge(), { 'payment-required': b64(kitChallenge({ payTo: '0x' + '11'.repeat(20) })) }),
    )
    expectFailure(await probeHttpSubmission(HOST, { request: headerWins }), 'challenge_mismatch', 'product')

    // An unparseable header falls back to the body.
    const fallback = scripted(ok(200, FIXTURE), ok(402, kitChallenge(), { 'payment-required': '%%%not-base64-json' }))
    expect((await probeHttpSubmission(HOST, { request: fallback })).ok).toBe(true)
  })

  it('accepts the x402 short network name on the 402 as the document network', async () => {
    const send = scripted(ok(200, FIXTURE), ok(402, kitChallenge({ network: 'base-sepolia' })))
    expect((await probeHttpSubmission(HOST, { request: send })).ok).toBe(true)
  })

  it('probes a GET product with no body, and names it after its id when it has no name', async () => {
    const send = scripted(ok(200, documentWith([{ id: 'quote', route: 'GET /quote' }])), ok(402, kitChallenge()))
    const result = await probeHttpSubmission(HOST, { request: send })
    expect(result).toMatchObject({
      ok: true,
      listing: {
        name: 'quote',
        description: null,
        entrypoint: 'quote',
        probedUrl: `https://${HOST}/quote`,
        httpMethod: 'GET',
        bodyExample: null,
      },
    })
    expect(send.calls[1]![1]).toEqual({ method: 'GET', body: null, accept: 'application/json' })
  })

  it('caps every kept text at 300 characters', async () => {
    const long = 'x'.repeat(400)
    const send = scripted(
      ok(200, documentWith([{ id: 'p', name: long, description: long, route: 'GET /p' }], { name: long })),
      ok(402, kitChallenge()),
    )
    const result = await probeHttpSubmission(HOST, { request: send })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.listing.name).toHaveLength(300)
    expect(result.listing.description).toHaveLength(300)
    expect(result.listing.merchantName).toHaveLength(300)
  })
})

describe('probeHttpSubmission: the document is read from the submission host only', () => {
  it('fetches /.well-known/x402 on the hostname it is given, and nothing else first', async () => {
    const send = scripted(ok(404, 'not found'))
    await probeHttpSubmission('api.merchant.example', { request: send })
    expect(send.calls).toHaveLength(1)
    expect(send.calls[0]![0]).toBe('https://api.merchant.example/.well-known/x402')
  })

  it('no_discovery_document: any answer other than 200', async () => {
    for (const status of [404, 402, 500, 204]) {
      const send = scripted(ok(status, FIXTURE))
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'no_discovery_document', 'discovery')
      expect(send.calls).toHaveLength(1)
    }
  })

  it('unreachable: a guard refusal on the document, with the granular verdict kept in detail only', async () => {
    const send = scripted({ ok: false, reason: 'redirect_off_host', detail: 'HTTP 302 redirects to other.example' })
    const result = await probeHttpSubmission(HOST, { request: send })
    expectFailure(result, 'unreachable', 'discovery')
    expect(result.ok === false && result.detail).toContain('redirect_off_host')
    expect(send.calls).toHaveLength(1)
  })
})

describe('probeHttpSubmission: every reason a document does not verify', () => {
  const malformed: Array<[string, string]> = [
    ['not JSON', 'not json at all'],
    ['a JSON array', '[]'],
    ['no version', documentWith(FIXTURE_DOC.products, { version: undefined })],
    ['version 2', documentWith(FIXTURE_DOC.products, { version: 2 })],
    ['version "1" as a string', documentWith(FIXTURE_DOC.products, { version: '1' })],
    ['a network that is not CAIP-2', documentWith(FIXTURE_DOC.products, { network: 'base-sepolia' })],
    ['no network', documentWith(FIXTURE_DOC.products, { network: undefined })],
    ['no pay_to', documentWith(FIXTURE_DOC.products, { pay_to: undefined })],
    ['a malformed pay_to', documentWith(FIXTURE_DOC.products, { pay_to: '0x1234' })],
    ['no testnet flag', documentWith(FIXTURE_DOC.products, { testnet: undefined })],
    ['a testnet flag that is not a boolean', documentWith(FIXTURE_DOC.products, { testnet: 'true' })],
    ['no products array', JSON.stringify({ ...FIXTURE_DOC, products: { a: 1 } })],
  ]
  for (const [label, body] of malformed) {
    it(`malformed_document: ${label}`, async () => {
      const send = scripted(ok(200, body))
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'malformed_document', 'discovery')
      // Nothing is sent to a product of a document that was not understood.
      expect(send.calls).toHaveLength(1)
    })
  }

  it('preview_document: a document that says it takes no payment, however well-formed', async () => {
    const preview = documentWith(FIXTURE_DOC.products, {
      preview: { takes_payment: false, statement: 'This endpoint is in preview.' },
    })
    const send = scripted(ok(200, preview), ok(402, kitChallenge()))
    expectFailure(await probeHttpSubmission(HOST, { request: send }), 'preview_document', 'discovery')
    expect(send.calls).toHaveLength(1)

    // The check is on the document's own statement, not on the key: a preview
    // block that does not say `takes_payment: false` is not a preview.
    expect(readProbeDocument(documentWith([], { preview: { takes_payment: true } })).ok).toBe(true)
    expect(readProbeDocument(documentWith([], { preview: null })).ok).toBe(true)
  })

  it('no_probeable_product: nothing callable from the document alone', async () => {
    const cases: unknown[][] = [
      [],
      [{ id: 'd', route: 'DELETE /thing' }],
      [{ id: 'p', route: 'GET /docs/{page}' }],
      // A POST with no example, a non-object example, and an oversized one.
      [{ id: 'a', route: 'POST /a' }],
      [{ id: 'b', route: 'POST /b', input_example: ['not', 'an', 'object'] }],
      [{ id: 'c', route: 'POST /c', input_example: 'text' }],
      [{ id: 'e', route: 'POST /e', input_example: { blob: 'x'.repeat(HTTP_PROBE_MAX_BODY_BYTES) } }],
      // Entries that are not products at all.
      [null, 'text', { route: 'GET /no-id' }, { id: 'no-route' }],
    ]
    for (const products of cases) {
      const send = scripted(ok(200, documentWith(products)))
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'no_probeable_product', 'discovery')
      expect(send.calls).toHaveLength(1)
    }
  })

  it('never probes a {param} route: it is passed over for the next probe-able product', async () => {
    const send = scripted(
      ok(200, documentWith([{ id: 'p', route: 'GET /docs/{page}' }, GET_PRODUCT])),
      ok(402, kitChallenge()),
    )
    const result = await probeHttpSubmission(HOST, { request: send })
    expect(result).toMatchObject({ ok: true, listing: { entrypoint: 'quote', probedUrl: `https://${HOST}/quote` } })
    expect(send.calls).toHaveLength(2)
    expect(send.calls.map(([url]) => url)).not.toContain(`https://${HOST}/docs/%7Bpage%7D`)
    expect(send.calls.some(([url]) => url.includes('docs'))).toBe(false)
  })

  it('takes the FIRST probe-able product in document order, among the first 20 only', async () => {
    const first = pickProbeTarget([
      { id: 'skip-delete', route: 'DELETE /x' },
      { id: 'skip-post', route: 'POST /y' },
      { id: 'one', route: 'GET /one' },
      { id: 'two', route: 'GET /two' },
    ])
    expect(first).toMatchObject({ ok: true, target: { productId: 'one', target: '/one' } })

    expect(HTTP_PROBE_MAX_PRODUCTS).toBe(20)
    const filler = Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, route: 'DELETE /x' }))
    expect(pickProbeTarget([...filler, GET_PRODUCT])).toMatchObject({ ok: false, reason: 'no_probeable_product' })
    expect(pickProbeTarget([...filler.slice(0, 19), GET_PRODUCT])).toMatchObject({ ok: true })
  })

  it('a POST example at the 16 KiB cap is sent; one byte over is not probe-able', () => {
    expect(HTTP_PROBE_MAX_BODY_BYTES).toBe(16 * 1024)
    // {"blob":"…"} is 11 bytes of framing around the string.
    const atCap = { blob: 'x'.repeat(HTTP_PROBE_MAX_BODY_BYTES - 11) }
    expect(Buffer.byteLength(JSON.stringify(atCap))).toBe(HTTP_PROBE_MAX_BODY_BYTES)
    expect(pickProbeTarget([{ id: 'p', route: 'POST /p', input_example: atCap }]).ok).toBe(true)
    const over = { blob: 'x'.repeat(HTTP_PROBE_MAX_BODY_BYTES - 10) }
    expect(pickProbeTarget([{ id: 'p', route: 'POST /p', input_example: over }]).ok).toBe(false)
  })

  it('invalid_route: a route that is not METHOD /path', async () => {
    for (const route of ['nonsense', 'GET', 'GET  /two-spaces', 'GET /a b', 'GET relative/path', 'GET https://shop.example/x']) {
      const send = scripted(ok(200, documentWith([{ id: 'p', route }, GET_PRODUCT])))
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'invalid_route', 'discovery')
      // Nothing is sent, and the walk does not move on to a later product.
      expect(send.calls).toHaveLength(1)
    }
  })

  it('invalid_route: a route that resolves to another host is never requested', async () => {
    for (const route of ['GET //other.example/x', 'POST //other.example/x', 'GET /\\other.example/x', 'GET //other.example:443/x']) {
      const send = scripted(
        ok(200, documentWith([{ id: 'p', route, input_example: { a: 1 } }, GET_PRODUCT])),
        ok(402, kitChallenge()),
      )
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'invalid_route', 'discovery')
      expect(send.calls).toHaveLength(1)
      expect(send.calls.every(([url]) => new URL(url).hostname === HOST)).toBe(true)
    }
    expect(resolveProductUrl(HOST, '//other.example/x')).toBeNull()
    expect(resolveProductUrl(HOST, '/\\other.example/x')).toBeNull()
    expect(resolveProductUrl(HOST, 'https://other.example/x')).toBeNull()
    expect(resolveProductUrl(HOST, '/ok?x=1#frag')).toBe(`https://${HOST}/ok?x=1`)
    // The host is compared case-insensitively, as URL normalises it.
    expect(resolveProductUrl('Shop.Example', '/ok')).toBe(`https://${HOST}/ok`)
  })

  it('not_payment_required: any answer other than 402', async () => {
    for (const status of [200, 401, 404, 429, 500]) {
      // Even with a perfectly payable challenge in the body: the status decides.
      const send = scripted(ok(200, FIXTURE), ok(status, kitChallenge(), { 'payment-required': b64(kitChallenge()) }))
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'not_payment_required', 'product')
    }
  })

  it('unreachable: a guard refusal on the product call', async () => {
    const send = scripted(ok(200, FIXTURE), { ok: false, reason: 'timeout', detail: 'budget of 5000ms exhausted' })
    expectFailure(await probeHttpSubmission(HOST, { request: send }), 'unreachable', 'product')
  })

  it('unpayable_challenge: a 402 the pay path could not pay', async () => {
    const unpayable: unknown[] = [
      'not json',
      {},
      { accepts: [] },
      // An asset the chain registry does not know on that network.
      kitChallenge({ asset: '0x' + '22'.repeat(20) }),
      // A network the pay path does not pay on.
      kitChallenge({ network: 'eip155:1' }),
      // A scheme the pay path does not speak.
      kitChallenge({ scheme: 'upto' }),
      // No amount.
      kitChallenge({ amount: undefined }),
    ]
    for (const body of unpayable) {
      const send = scripted(ok(200, FIXTURE), ok(402, body as never))
      expectFailure(await probeHttpSubmission(HOST, { request: send }), 'unpayable_challenge', 'product')
    }
  })

  it('challenge_mismatch: the 402 names another recipient than the document', async () => {
    const send = scripted(ok(200, FIXTURE), ok(402, kitChallenge({ payTo: '0x' + '11'.repeat(20) })))
    expectFailure(await probeHttpSubmission(HOST, { request: send }), 'challenge_mismatch', 'product')
  })

  it('challenge_mismatch: the 402 is on another network than the document', async () => {
    // A document that says Base mainnet, answered by a Base Sepolia challenge
    // that is payable in itself.
    const send = scripted(
      ok(200, documentWith(FIXTURE_DOC.products, { network: 'eip155:8453' })),
      ok(402, kitChallenge()),
    )
    expectFailure(await probeHttpSubmission(HOST, { request: send }), 'challenge_mismatch', 'product')
  })

  it('compares the recipient as an address, not as a string', async () => {
    const send = scripted(ok(200, FIXTURE), ok(402, kitChallenge({ payTo: FIXTURE_DOC.pay_to.toLowerCase() })))
    expect((await probeHttpSubmission(HOST, { request: send })).ok).toBe(true)
  })

  it('returns a value when the transport throws, on the leg it happened in', async () => {
    const throwing: GuardedSend = async () => {
      throw new Error('boom')
    }
    expectFailure(await probeHttpSubmission(HOST, { request: throwing }), 'unreachable', 'discovery')
    let n = 0
    const throwsSecond: GuardedSend = async () => {
      n += 1
      if (n === 1) return ok(200, FIXTURE)
      throw new Error('boom')
    }
    expectFailure(await probeHttpSubmission(HOST, { request: throwsSecond }), 'unreachable', 'product')
  })
})

describe('a hostile document cannot leave something unstorable or unservable on the row', () => {
  const post = (input_example: unknown) => ({ id: 'p', route: 'POST /p', input_example })
  /** An object nesting `levels` deep, itself included. */
  const nested = (levels: number): unknown => {
    let value: unknown = {}
    for (let i = 1; i < levels; i += 1) value = i === levels - 1 ? { a: value } : [value]
    return value
  }

  it('passes over a POST body with a NUL or half a surrogate pair, in a value or a key, at any level', () => {
    for (const bad of [{ q: 'a\u0000b' }, { q: 'a\ud800b' }, { 'a\u0000': 1 }, { a: { b: ['\udc00'] } }, { a: [{ '\ud800': 1 }] }]) {
      expect(pickProbeTarget([post(bad), GET_PRODUCT])).toMatchObject({ ok: true, target: { productId: 'quote' } })
    }
    // A whole pair is ordinary text.
    expect(pickProbeTarget([post({ q: '\u{1F600}' })])).toMatchObject({ ok: true, target: { bodyExample: { q: '\u{1F600}' } } })
  })

  it('takes a body 32 levels deep and passes over one 33 deep, or 7,000 deep', () => {
    expect(HTTP_PROBE_MAX_BODY_DEPTH).toBe(32)
    expect(pickProbeTarget([post(nested(32))])).toMatchObject({ ok: true, target: { productId: 'p' } })
    expect(pickProbeTarget([post(nested(33))])).toMatchObject({ ok: false, reason: 'no_probeable_product' })
    expect(pickProbeTarget([post(nested(7_000))])).toMatchObject({ ok: false, reason: 'no_probeable_product' })
  })

  it('keeps no unstorable text: a bad name falls back, a bad id is not a product', () => {
    expect(pickProbeTarget([{ ...GET_PRODUCT, name: 'a\u0000', description: '\ud800' }])).toMatchObject({
      ok: true,
      target: { name: 'quote', description: null },
    })
    expect(pickProbeTarget([{ ...GET_PRODUCT, id: 'a\u0000' }])).toMatchObject({ ok: false, reason: 'no_probeable_product' })
    expect(readProbeDocument(documentWith([GET_PRODUCT], { name: 'a\u0000' }))).toMatchObject({ ok: true, document: { name: null } })
  })

  it('the 300-character cap never cuts a surrogate pair in half', () => {
    const picked = pickProbeTarget([{ ...GET_PRODUCT, name: `${'x'.repeat(299)}\u{1F600}` }])
    expect(picked).toMatchObject({ ok: true, target: { name: 'x'.repeat(299) } })
  })

  it('invalid_route: a resolved URL over 2,048 characters, with the boundary', () => {
    expect(HTTP_PROBE_MAX_URL_LENGTH).toBe(2048)
    const base = `https://${HOST}/`.length
    expect(resolveProductUrl(HOST, `/${'a'.repeat(2048 - base)}`)).toHaveLength(2048)
    expect(resolveProductUrl(HOST, `/${'a'.repeat(2049 - base)}`)).toBeNull()
  })

  it('invalid_route: the submission host on another port or with credentials', () => {
    for (const target of [`//${HOST}:8443/x`, `//user@${HOST}/x`, `//user:pw@${HOST}/x`]) {
      expect(resolveProductUrl(HOST, target)).toBeNull()
    }
  })
})

describe('probeHttpSubmission over the real guard: what reaches the wire', () => {
  /** A transport that records every pinned request and answers from a script. */
  function wire(responses: Array<(req: PinnedRequest) => PinnedResponse>) {
    const seen: PinnedRequest[] = []
    const options: SafeFetchOptions = {
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async (req) => {
        seen.push(req)
        const next = responses[seen.length - 1]
        if (next === undefined) throw new Error(`no scripted wire response for request ${seen.length}`)
        return next(req)
      },
    }
    // The probe's own options first, the test seam after: the seam adds a
    // resolver and a transport and overrides nothing the probe set.
    const send: GuardedSend = (url, request, probeOptions) => safeRequest(url, request, { ...probeOptions, ...options })
    return { send, seen }
  }

  const answer = (status: number, body: string, location: string | null = null): PinnedResponse =>
    ({ status, body, location, headers: {} }) as PinnedResponse

  it('sends no payment header: the two requests carry only the guard’s own headers', async () => {
    const { send, seen } = wire([
      () => answer(200, FIXTURE),
      () => answer(402, JSON.stringify(kitChallenge())),
    ])
    const result = await probeHttpSubmission(HOST, { request: send })
    expect(result.ok).toBe(true)

    expect(seen).toHaveLength(2)
    expect(seen.map((req) => req.url.hostname)).toEqual([HOST, HOST])
    expect(seen.map((req) => req.method)).toEqual(['GET', 'POST'])
    for (const req of seen) {
      const names = Object.keys(req.headers ?? {}).map((name) => name.toLowerCase())
      expect(names).not.toContain('payment-signature')
      expect(names).not.toContain('x-payment')
      expect(names).not.toContain('authorization')
      expect(names).not.toContain('cookie')
    }
    // The exact header names, so an added one of any kind is seen.
    expect(Object.keys(seen[0]!.headers ?? {}).sort()).toEqual(['accept', 'user-agent'])
    expect(Object.keys(seen[1]!.headers ?? {}).sort()).toEqual(['accept', 'content-length', 'content-type', 'user-agent'])
    expect(seen[0]!.body).toBeNull()
    expect(seen[1]!.body).toBe(JSON.stringify(FIXTURE_DOC.products[0]!.input_example))
  })

  it('does not follow the document to another host', async () => {
    const { send, seen } = wire([() => answer(302, '', 'https://other.example/.well-known/x402'), () => answer(200, FIXTURE)])
    const result = await probeHttpSubmission(HOST, { request: send })
    expectFailure(result, 'unreachable', 'discovery')
    expect(result.ok === false && result.detail).toContain('redirect_off_host')
    // The off-host URL is never requested.
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url.hostname).toBe(HOST)
  })

  it('follows a same-host redirect of the document and still verifies', async () => {
    const { send, seen } = wire([
      () => answer(301, '', '/.well-known/x402/'),
      () => answer(200, FIXTURE),
      () => answer(402, JSON.stringify(kitChallenge())),
    ])
    expect((await probeHttpSubmission(HOST, { request: send })).ok).toBe(true)
    expect(seen.map((req) => req.url.hostname)).toEqual([HOST, HOST, HOST])
  })

  it('follows no redirect of the product call: the listed URL is the one that answered 402', async () => {
    const send302 = (location: string) =>
      wire([() => answer(200, documentWith([GET_PRODUCT])), () => answer(302, '', location), () => answer(402, JSON.stringify(kitChallenge()))])
    const { send, seen } = send302('/quote-2')
    expectFailure(await probeHttpSubmission(HOST, { request: send }), 'unreachable', 'product')
    // The document and the product call, and nothing after the redirect.
    expect(seen.map((req) => req.url.pathname)).toEqual(['/.well-known/x402', '/quote'])
  })

  it('refuses a document over the 256 KiB cap as unreachable', async () => {
    const { send } = wire([
      (req) =>
        req.maxBytes >= 300 * 1024
          ? answer(200, FIXTURE)
          : ({ ok: false, reason: 'response_too_large', detail: `over ${req.maxBytes}` } as never),
    ])
    const result = await probeHttpSubmission(HOST, { request: send })
    expectFailure(result, 'unreachable', 'discovery')
  })
})

describe('http-probe.ts is read-only by construction', () => {
  const source = readFileSync(fileURLToPath(new URL('../http-probe.ts', import.meta.url)), 'utf8')
  const code = stripComments(source)

  it('imports exactly the guard and the payability verdict', () => {
    // `stripComments` transpiles, so a type-only import (`ProbeLeg` from
    // `./probe.js`) is not in `code`: a type cannot sign. Every import that
    // brings a VALUE into this module is listed here, and there are two.
    const imports = code.match(/from '([^']+)'/g) ?? []
    const specifiers = imports.map((line) => line.match(/from '([^']+)'/)![1]!)
    expect(specifiers).toEqual(['../../infra/http/ssrf-guard.js', './merchant-catalog.js'])
    // The one value taken from each.
    expect(code).toMatch(/import \{ safeRequest,? \} from '\.\.\/\.\.\/infra\/http\/ssrf-guard\.js'/)
    expect(code).toMatch(/import \{ selectCatalogPaymentOption \} from '\.\/merchant-catalog\.js'/)
    // And nothing arrives by a dynamic import or a require.
    expect(code).not.toMatch(/\bimport\s*\(|\brequire\s*\(/)
  })

  it('names nothing that can sign or settle, and no payment header', () => {
    expect(code).not.toMatch(/signer|privateKey|walletClient|settle|redeemDelegation|X-PAYMENT/i)
    expect(code).not.toMatch(/payment-signature/i)
    // No bare fetch and no header map of its own: the guard builds the headers.
    expect(code).not.toMatch(/\bfetch\s*\(/)
    expect(code).not.toMatch(/extraHeaders|safePostJson/)
  })

  it('sends only GET and POST', () => {
    expect(code).not.toMatch(/'(PUT|PATCH|DELETE|HEAD)'/)
  })
})
