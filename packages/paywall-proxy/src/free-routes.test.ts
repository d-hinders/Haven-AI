/**
 * #5130: routes the merchant kit forwards without a payment, for an API with
 * paid and unpaid routes. Each test is named for the acceptance criterion it
 * proves.
 *
 * The startup refusals are proved against the functions startup itself calls
 * (`parseProductsFile`, `assertUpstreamsConfigured`, `assertFreeRoutesConfigured`),
 * which is the same path `startProxy` and `haven-paywall-proxy check` take.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_FREE_ROUTE_RATE_PER_MINUTE,
  assertFreeRoutesConfigured,
  assertUpstreamsConfigured,
  parseProductsFile,
  type FreeRoute,
  type ProductsFile,
} from './products.js'
import {
  CHAT_PRODUCT,
  PLAIN_PRODUCT,
  SALES_KEY,
  UPSTREAM_KEY,
  newBuyer,
  startHarness,
  startHaven,
  until,
  type FreeRouteFixture,
  type Harness,
  type ProductFixture,
} from './test-harness.js'

let h: Harness
afterEach(async () => {
  await h?.stop()
})

/** The problems `parseProductsFile` reports, or `[]` when the file is valid. */
function problems(raw: unknown): string[] {
  try {
    parseProductsFile(raw)
    return []
  } catch (err) {
    return (err as { problems?: string[] }).problems ?? [String(err)]
  }
}

const PRODUCT: ProductFixture = { id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }

/** A products file with one product and the given free routes. */
function file(freeRoutes: unknown[], products: unknown[] = [PRODUCT]): unknown {
  return { version: 1, products, free_routes: freeRoutes }
}

/** The free routes a valid file parsed to. */
function parsed(raw: unknown): ProductsFile {
  return parseProductsFile(raw)
}

/** A free route as the proxy holds it, for the config-level assertions. */
function freeRoute(route: string, upstream?: string): FreeRoute {
  const path = route.split(' ')[1]!
  return {
    route,
    method: route.split(' ')[0] as FreeRoute['method'],
    path,
    paramNames: path
      .split('/')
      .slice(1)
      .flatMap((segment) => {
        const braced = /^\{([^}]*)\}$/.exec(segment)
        return braced ? [braced[1]!] : []
      }),
    ...(upstream !== undefined ? { upstream } : {}),
    ratePerMinute: DEFAULT_FREE_ROUTE_RATE_PER_MINUTE,
  }
}

/** The rows in the payments table, read through the store's own diagnostic. */
function paymentRows(harness: Harness): number {
  return harness.proxy.store.count()
}

describe('free routes and products are matched as one set (#5130)', () => {
  it('a free route and a product on the same method and path refuse startup and name both', () => {
    const found = problems(file([{ route: 'GET /v1/lookup' }]))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('free route "GET /v1/lookup" and product "lookup" (route "GET /v1/lookup") are the same route')
  })

  it('a free route and a product that are the same route up to parameter names refuse startup', () => {
    const found = problems(
      file([{ route: 'GET /docs/{page}' }], [{ id: 'docs', route: 'GET /docs/{id}', price: '100', description: 'One doc.' }]),
    )
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('free route "GET /docs/{page}"')
    expect(found[0]).toContain('product "docs" (route "GET /docs/{id}")')
  })

  it('a free template and a paid template that can match the same path with the same method refuse startup, naming both', () => {
    const found = problems(
      file([{ route: 'GET /v1/{a}/items' }], [{ id: 'items', route: 'GET /v1/x/{b}', price: '100', description: 'One item.' }]),
    )
    expect(found.some((p) => p.includes('can match the same path with GET'))).toBe(true)
    expect(found.join('\n')).toContain('GET /v1/{a}/items')
    expect(found.join('\n')).toContain('GET /v1/x/{b}')
  })

  it('a free GET /docs/{page} beside a paid GET /docs/{id} refuses startup', () => {
    const found = problems(
      file([{ route: 'GET /docs/{page}' }], [{ id: 'docs', route: 'GET /docs/{id}', price: '100', description: 'One doc.' }]),
    )
    expect(found.length).toBeGreaterThan(0)
    expect(found.join('\n')).toContain('GET /docs/{page}')
    expect(found.join('\n')).toContain('GET /docs/{id}')
  })

  it('the same free route listed twice refuses startup', () => {
    const found = problems(file([{ route: 'GET /status' }, { route: 'GET /status' }]))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('route "GET /status" is listed as a free route twice')
  })

  it('a free literal inside a paid template family is allowed, and the literal wins', async () => {
    h = await startHarness({
      products: [{ id: 'item', route: 'GET /v1/items/{id}', price: '100', description: 'One item.' }],
      freeRoutes: [{ route: 'GET /v1/items/latest' }],
    })
    const free = await fetch(`${h.base}/v1/items/latest`)
    expect(free.status).toBe(200)
    expect(h.upstream.seen).toHaveLength(1)
    // The paid template still sells the rest of the family.
    const paid = await fetch(`${h.base}/v1/items/7`)
    expect(paid.status).toBe(402)
  })

  it('a free GET /v1/items beside a paid POST /v1/items is allowed, and the 405 Allow header lists both methods', async () => {
    h = await startHarness({
      products: [{ id: 'create', route: 'POST /v1/items', price: '100', description: 'Create one item.' }],
      freeRoutes: [{ route: 'GET /v1/items' }],
    })
    const wrong = await fetch(`${h.base}/v1/items`, { method: 'PUT' })
    expect(wrong.status).toBe(405)
    expect(new Set(wrong.headers.get('allow')!.split(', '))).toEqual(new Set(['GET', 'POST']))
    const options = await fetch(`${h.base}/v1/items`, { method: 'OPTIONS' })
    expect(options.status).toBe(204)
    expect(new Set(options.headers.get('allow')!.split(', '))).toEqual(new Set(['GET', 'POST']))
  })

  it('a path that is neither a product nor a listed free route is still answered 404', async () => {
    h = await startHarness({ freeRoutes: [{ route: 'GET /status' }] })
    const res = await fetch(`${h.base}/v1/not-listed`)
    expect(res.status).toBe(404)
    expect(((await res.json()) as { error: string }).error).toBe('unknown_route')
    expect(h.upstream.seen).toHaveLength(0)
  })
})

describe('a free route resolves and checks its upstream like a product (#5130)', () => {
  it('an unknown upstream name refuses startup and fails check, never the first request', () => {
    const file = parsed({ version: 1, products: [PRODUCT], free_routes: [{ route: 'GET /status', upstream: 'nope' }] })
    expect(() => assertUpstreamsConfigured(file.products, ['default'], file.freeRoutes)).toThrow(
      /free route "GET \/status": upstream "nope" is not configured/,
    )
  })

  it('a free route with a path parameter on a keyed upstream refuses startup, naming the route', () => {
    const freeRoutes = [freeRoute('GET /docs/{page}')]
    expect(() => assertFreeRoutesConfigured(freeRoutes, { default: { auth: 'key' } })).toThrow(
      /free route "GET \/docs\/\{page\}" has a path parameter and its upstream "default" carries the merchant's key/,
    )
  })

  it('a free route with a path parameter on an upstream whose auth is none is allowed', () => {
    const freeRoutes = [freeRoute('GET /docs/{page}', 'open')]
    expect(() => assertFreeRoutesConfigured(freeRoutes, { open: { auth: 'none' } })).not.toThrow()
  })

  it('a free route with a path parameter on an auth:none upstream serves the path', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /docs/{page}', upstream: 'open' }],
      second: { name: 'open', key: '', behaviour: { body: 'a page' } },
      env: { UPSTREAM_OPEN_AUTH: 'none', UPSTREAM_OPEN_API_KEY: undefined },
    })
    const res = await fetch(`${h.base}/docs/intro`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('a page')
    expect(h.second!.seen[0]!.url).toBe('/docs/intro')
  })
})

describe('a free forward (#5130)', () => {
  it('makes no verify, settle or chain call, writes nothing to the store, sends no sale record and issues no receipt', async () => {
    const haven = await startHaven()
    try {
      h = await startHarness({
        freeRoutes: [{ route: 'GET /status' }],
        env: { HAVEN_MERCHANT_KEY: SALES_KEY, HAVEN_SALES_URL: haven.url },
      })
      const res = await fetch(`${h.base}/status`)
      expect(res.status).toBe(200)
      expect(h.facilitator.verifyCalls + h.facilitator.settleCalls).toBe(0)
      expect(h.chain.reads + h.chain.searches).toBe(0)
      expect(paymentRows(h)).toBe(0)
      expect(h.proxy.sales!.outboxDepth()).toBe(0)
      expect(haven.seen).toHaveLength(0)
      expect(res.headers.get('payment-response')).toBeNull()
      expect(res.headers.get('x-receipt-json')).toBeNull()
    } finally {
      await haven.close()
    }
  })

  it("answers with the upstream's own status and body, never the paid wrapper", async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status' }],
      upstream: { status: 404, headers: { 'content-type': 'text/plain', 'x-upstream': 'yes' }, body: 'no such thing' },
    })
    const res = await fetch(`${h.base}/status`)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('no such thing')
    expect(res.headers.get('x-upstream')).toBe('yes')
    expect(res.headers.get('payment-response')).toBeNull()
  })

  it('passes an upstream 5xx through as the upstream sent it', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status' }],
      upstream: { status: 503, body: 'busy' },
    })
    const res = await fetch(`${h.base}/status`)
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('busy')
  })

  it('answers an upstream 401, 402 or 403 itself, with 502 and no upstream body', async () => {
    for (const status of [401, 402, 403]) {
      const harness = await startHarness({
        freeRoutes: [{ route: 'GET /status' }],
        upstream: { status, body: 'the merchant key is wrong' },
      })
      try {
        const res = await fetch(`${harness.base}/status`)
        expect(res.status, `status ${status}`).toBe(502)
        const body = (await res.json()) as { error: string }
        expect(body.error, `status ${status}`).toBe('free_upstream_auth_refused')
        expect(JSON.stringify(body)).not.toContain('the merchant key is wrong')
        // #5154: a 402 is its own reason, distinct from a refused key.
        const reason = status === 402 ? 'upstream_payment_required' : 'upstream_auth_refused'
        expect(harness.logs.some((l) => l.event === 'free_forward' && l.reason === reason)).toBe(true)
      } finally {
        await harness.stop()
      }
    }
  })

  it('answers an upstream 407 as a failed call, because the Fetch standard turns a 407 into a network error', async () => {
    // The proxy's upstream client is `fetch`, and the Fetch standard returns a
    // network error for a 407 response, so the status is never observable. The
    // answer is still a 502 with no upstream body or headers, and the log line
    // says the call failed; the README and the design say so.
    const harness = await startHarness({
      freeRoutes: [{ route: 'GET /status' }],
      upstream: { status: 407, body: 'the merchant key is wrong' },
    })
    try {
      const res = await fetch(`${harness.base}/status`)
      expect(res.status).toBe(502)
      const body = (await res.json()) as { error: string }
      expect(body.error).toBe('free_upstream_failed')
      expect(JSON.stringify(body)).not.toContain('the merchant key is wrong')
      expect(harness.logs.some((l) => l.event === 'free_forward' && l.reason === 'upstream_unreachable')).toBe(true)
    } finally {
      await harness.stop()
    }
  })

  it("builds the upstream headers with the paid call's builder: the caller's auth, cookie and payment headers are stripped and the merchant's key replaces a copy of the auth header", async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status' }],
      env: { UPSTREAM_AUTH_HEADER: 'x-api-key', UPSTREAM_AUTH_SCHEME: '' },
    })
    const res = await fetch(`${h.base}/status`, {
      headers: {
        authorization: 'Bearer caller-token',
        cookie: 'session=caller',
        'payment-signature': 'caller-payment',
        'x-api-key': 'caller-copy',
        'x-keep': 'kept',
      },
    })
    expect(res.status).toBe(200)
    const seen = h.upstream.seen[0]!
    expect(seen.headers['authorization']).toBeUndefined()
    expect(seen.headers['cookie']).toBeUndefined()
    expect(seen.headers['payment-signature']).toBeUndefined()
    expect(seen.headers['x-api-key']).toBe(UPSTREAM_KEY)
    expect(seen.headers['x-keep']).toBe('kept')
  })

  it('sends no Authorization to an upstream whose auth is none', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status', upstream: 'open' }],
      second: { name: 'open', key: '', behaviour: {} },
      env: { UPSTREAM_OPEN_AUTH: 'none', UPSTREAM_OPEN_API_KEY: undefined },
    })
    await fetch(`${h.base}/status`, { headers: { authorization: 'Bearer caller-token' } })
    expect(h.second!.seen[0]!.headers['authorization']).toBeUndefined()
  })

  it('reaches the upstream its route names, with that upstream key, when two keyed upstreams are configured', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status', upstream: 'second' }],
      second: { name: 'second', key: 'second-upstream-key' },
    })
    await fetch(`${h.base}/status`)
    expect(h.upstream.seen).toHaveLength(0)
    expect(h.second!.seen).toHaveLength(1)
    expect(h.second!.seen[0]!.headers['authorization']).toBe('Bearer second-upstream-key')
  })

  it('redacts the merchant key from a text body and from the header values', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status' }],
      upstream: { status: 200, headers: { 'x-echo': UPSTREAM_KEY }, body: `the key is ${UPSTREAM_KEY}` },
    })
    const res = await fetch(`${h.base}/status`)
    const text = await res.text()
    expect(text).not.toContain(UPSTREAM_KEY)
    expect(text).toContain('[redacted]')
    expect(res.headers.get('x-echo')).not.toContain(UPSTREAM_KEY)
  })

  it('logs one line with the route as listed and the upstream status, never the query string', async () => {
    h = await startHarness({ freeRoutes: [{ route: 'GET /status' }] })
    await fetch(`${h.base}/status?token=secret-value`)
    const line = h.logs.find((l) => l.event === 'free_forward')
    expect(line).toMatchObject({ route: 'GET /status', upstream_status: 200 })
    expect(JSON.stringify(line)).not.toContain('secret-value')
  })

  it('forwards a request body under the paid path 1 MiB cap', async () => {
    h = await startHarness({ freeRoutes: [{ route: 'POST /echo' }] })
    const res = await fetch(`${h.base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })
    expect(res.status).toBe(200)
    expect(h.upstream.seen[0]!.body).toBe('{"a":1}')
  })

  it('is forwarded without a payment even when the caller sends a payment header, and counts against the free limits', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status', rate_per_minute: 2 }],
      overrides: { limits: { freeBurst: 1000, freePerMinute: 600_000, freeConcurrentPerIp: 1000 } },
    })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const statuses: number[] = []
    for (let i = 0; i < 3; i++) {
      statuses.push((await fetch(`${h.base}/status`, { headers: { 'payment-signature': paid.header } })).status)
    }
    expect(statuses).toEqual([200, 200, 429])
    expect(h.facilitator.verifyCalls + h.facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(2)
  })
})

describe("a free route's limits (#5130)", () => {
  it('serves exactly the rate set in the file, and answers 429 free_route_rate_limited with Retry-After past it', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status', rate_per_minute: 3 }],
      overrides: { limits: { freeBurst: 1000, freePerMinute: 600_000, freeConcurrentPerIp: 1000 } },
    })
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) statuses.push((await fetch(`${h.base}/status`)).status)
    expect(statuses).toEqual([200, 200, 200, 429, 429])
    expect(h.upstream.seen).toHaveLength(3)
    const refused = await fetch(`${h.base}/status`)
    expect(refused.status).toBe(429)
    expect(((await refused.json()) as { error: string }).error).toBe('free_route_rate_limited')
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('applies the documented default rate when the file sets none', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status' }],
      overrides: { limits: { freeBurst: 1000, freePerMinute: 600_000, freeConcurrentPerIp: 1000 } },
    })
    expect(h.proxy.freeRoutes[0]!.ratePerMinute).toBe(DEFAULT_FREE_ROUTE_RATE_PER_MINUTE)
    let served = 0
    let refused = 0
    for (let i = 0; i < DEFAULT_FREE_ROUTE_RATE_PER_MINUTE + 1; i++) {
      const res = await fetch(`${h.base}/status`, { headers: { 'x-client-ip': `10.1.0.${i}` } })
      if (res.status === 200) served += 1
      else if (res.status === 429) refused += 1
    }
    expect(served).toBe(DEFAULT_FREE_ROUTE_RATE_PER_MINUTE)
    expect(refused).toBe(1)
    expect(h.upstream.seen).toHaveLength(DEFAULT_FREE_ROUTE_RATE_PER_MINUTE)
  })

  it('one address past its own per-address limit does not reduce what other addresses get', async () => {
    h = await startHarness({
      freeRoutes: [{ route: 'GET /status', rate_per_minute: 1000 }],
      env: { CLIENT_IP_HEADER: 'x-client-ip' },
    })
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) {
      statuses.push((await fetch(`${h.base}/status`, { headers: { 'x-client-ip': '10.2.0.1' } })).status)
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200))
    expect(statuses[10]).toBe(429)
    const other = await fetch(`${h.base}/status`, { headers: { 'x-client-ip': '10.2.0.2' } })
    expect(other.status).toBe(200)
  })

  it('serves a second free route while the first is at its rate', async () => {
    h = await startHarness({
      freeRoutes: [
        { route: 'GET /status', rate_per_minute: 1 },
        { route: 'GET /version', rate_per_minute: 1 },
      ],
      overrides: { limits: { freeBurst: 1000, freePerMinute: 600_000, freeConcurrentPerIp: 1000 } },
    })
    expect((await fetch(`${h.base}/status`)).status).toBe(200)
    expect((await fetch(`${h.base}/status`)).status).toBe(429)
    expect((await fetch(`${h.base}/version`)).status).toBe(200)
  })

  it('a flood of free traffic cannot take what payments need', async () => {
    h = await startHarness({
      products: [PLAIN_PRODUCT],
      freeRoutes: [{ route: 'GET /free/flood', upstream: 'slow', rate_per_minute: 1000 }],
      second: { name: 'slow', key: 'slow-key', behaviour: { hang: true } },
      env: { CLIENT_IP_HEADER: 'x-client-ip' },
    })
    const controllers: AbortController[] = []
    const pending: Promise<unknown>[] = []
    for (let i = 0; i < 40; i++) {
      const controller = new AbortController()
      controllers.push(controller)
      pending.push(
        fetch(`${h.base}/free/flood`, { headers: { 'x-client-ip': `10.3.0.${i}` }, signal: controller.signal }).catch(() => undefined),
      )
    }
    // More than 32 free forwards would be in flight if nothing capped them; the
    // free in-flight cap (16) is reached.
    await until(() => h.second!.seen.length >= 16)
    const over = await fetch(`${h.base}/free/flood`, { headers: { 'x-client-ip': '10.3.1.1' } })
    expect(over.status).toBe(503)
    expect(((await over.json()) as { error: string }).error).toBe('free_at_capacity')

    // Meanwhile a paid call is still verified, settled and served.
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const paidRes = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
    expect(paidRes.status).toBe(200)
    expect(h.facilitator.verifyCalls).toBe(1)
    expect(h.facilitator.settleCalls).toBe(1)

    // A fresh payment from one of the flooding addresses is not answered 429
    // because of its free-route traffic.
    const buyer2 = newBuyer()
    const paid2 = await buyer2.pay(h, '/v1/lookup', { method: 'GET' })
    const paidRes2 = await fetch(`${h.base}/v1/lookup`, {
      headers: { 'payment-signature': paid2.header, 'x-client-ip': '10.3.0.0' },
    })
    expect(paidRes2.status).toBe(200)

    for (const controller of controllers) controller.abort()
    await Promise.all(pending)
  })
})

describe('the discovery document lists free routes apart from products (#5130)', () => {
  it('lists each free route with BASE_PATH in front, and omits the field when there are none', async () => {
    h = await startHarness({ freeRoutes: [{ route: 'GET /status' }], env: { BASE_PATH: '/api' } })
    const doc = (await (await fetch(`${h.base}/.well-known/x402`)).json()) as { free_routes?: { route: string }[] }
    expect(doc.free_routes).toEqual([{ route: 'GET /api/status' }])
    await h.stop()

    h = await startHarness()
    const plain = (await (await fetch(`${h.base}/.well-known/x402`)).json()) as Record<string, unknown>
    expect(plain.free_routes).toBeUndefined()
  })
})

describe('the started line and check show each free route (#5130)', () => {
  it('the started line carries each free route with its rate and whether its upstream carries the key', async () => {
    h = await startHarness({
      freeRoutes: [
        { route: 'GET /status', rate_per_minute: 30 },
        { route: 'GET /docs', upstream: 'open' },
      ],
      second: { name: 'open', key: '', behaviour: {} },
      env: { UPSTREAM_OPEN_AUTH: 'none', UPSTREAM_OPEN_API_KEY: undefined },
    })
    const started = h.logs.find((l) => l.event === 'started')!
    expect(started.free_routes).toEqual([
      { route: 'GET /status', rate_per_minute: 30, upstream_auth: 'key' },
      { route: 'GET /docs', rate_per_minute: DEFAULT_FREE_ROUTE_RATE_PER_MINUTE, upstream_auth: 'none' },
    ])
  })
})

describe('the products file shape (#5130)', () => {
  it('accepts free_routes under version 1 and defaults the rate', () => {
    const file = parsed({ version: 1, products: [PRODUCT], free_routes: [{ route: 'GET /status' }] })
    expect(file.freeRoutes).toHaveLength(1)
    expect(file.freeRoutes[0]).toMatchObject({ route: 'GET /status', method: 'GET', path: '/status', ratePerMinute: 60 })
  })

  it('refuses an unknown field on a free route and a rate that is not a whole number from 1', () => {
    expect(problems(file([{ route: 'GET /status', typo: 1 }]))[0]).toContain('unknown field "typo"')
    expect(problems(file([{ route: 'GET /status', rate_per_minute: 0 }]))[0]).toContain('"rate_per_minute" must be a whole number')
    expect(problems(file([{ route: 'GET /status', rate_per_minute: 1.5 }]))[0]).toContain('"rate_per_minute" must be a whole number')
  })

  it('refuses a free route with no route, and a brace outside a whole-segment parameter', () => {
    expect(problems(file([{}]))[0]).toContain('"route" is required')
    expect(problems(file([{ route: 'GET /docs/{page' }]))[0]).toContain('brace outside a whole-segment parameter')
  })

  it('a file with no free_routes parses as before', () => {
    const file = parsed({ version: 1, products: [CHAT_PRODUCT] })
    expect(file.freeRoutes).toEqual([])
    expect(file.products).toHaveLength(1)
  })
})

describe("startup refuses what the load refuses, and the example file forwards nothing unpaid (#5149)", () => {
  it('the proxy does not start with a "*" route', async () => {
    await expect(
      startHarness({ products: [{ id: 'any', route: 'GET /v1/*', price: '20000', description: 'Anything.' }] }),
    ).rejects.toThrow('has a "*": there is no wildcard')
  })

  it('the proxy does not start with a product or a free route on /healthz, and opens no store first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paywall-reserved-'))
    try {
      await expect(
        startHarness({ dir, products: [{ id: 'health', route: 'GET /healthz', price: '20000', description: 'Health.' }] }),
      ).rejects.toThrow('route "GET /healthz" is served at /healthz, a path the proxy answers itself')
      // The refusal comes before the payments store is opened.
      expect(existsSync(join(dir, 'payments.sqlite'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    await expect(startHarness({ freeRoutes: [{ route: 'GET /healthz' }] })).rejects.toThrow(
      'free route "GET /healthz": route "GET /healthz" is served at /healthz',
    )
  })

  it('the proxy does not start when BASE_PATH + route is the discovery path', async () => {
    const products = [{ id: 'doc', route: 'GET /x402', price: '20000', description: 'A document.' }]
    await expect(startHarness({ products, env: { BASE_PATH: '/.well-known' } })).rejects.toThrow(
      'route "GET /x402" is served at /.well-known/x402',
    )
    // Control: the same file with no BASE_PATH starts and sells the route.
    h = await startHarness({ products })
    expect((await fetch(`${h.base}/x402`)).status).toBe(402)
  })

  it('a POST product on /healthz and on the discovery path starts and is sold: the proxy answers only GET there', async () => {
    h = await startHarness({
      products: [
        { id: 'health-post', route: 'POST /healthz', price: '20000', description: 'A POST on the health path.' },
        { id: 'doc-post', route: 'POST /.well-known/x402', price: '20000', description: 'A POST on the discovery path.' },
      ],
    })
    const post = (path: string): Promise<Response> =>
      fetch(`${h.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect((await post('/healthz')).status).toBe(402)
    expect((await post('/.well-known/x402')).status).toBe(402)
    // The proxy's own answers on GET are untouched.
    expect((await fetch(`${h.base}/healthz`)).status).toBe(200)
    expect((await fetch(`${h.base}/.well-known/x402`)).status).toBe(200)
  })

  it('the example file, copied unchanged onto a keyed upstream, forwards no request without payment', async () => {
    const example = JSON.parse(readFileSync(new URL('../products.example.json', import.meta.url), 'utf8')) as {
      products: ProductFixture[]
      free_routes?: FreeRouteFixture[]
    }
    h = await startHarness({ products: example.products, freeRoutes: example.free_routes })
    // The harness's default upstream carries a key, as the quickstart's does.
    expect(h.env.UPSTREAM_API_KEY).toBe(UPSTREAM_KEY)

    // The route the example used to list as free, then every route it lists.
    expect((await fetch(`${h.base}/v1/status`)).status).toBe(404)
    for (const product of example.products) {
      const [method, path] = product.route.split(' ') as [string, string]
      const res = await fetch(`${h.base}${path}`, {
        method,
        ...(method === 'GET'
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(product.input_example ?? {}) }),
      })
      expect(res.status, product.route).toBe(402)
    }
    expect(h.upstream.seen).toEqual([])
  })
})
