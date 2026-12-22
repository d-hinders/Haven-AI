/**
 * Catalogue ingestion lifecycle, the plain-HTTP path (#5249).
 *
 * Real migrated Postgres with only the network stubbed, exactly as
 * `lifecycle.test.ts`: the ownership fetcher, the MCP walk's `post` and the
 * plain-HTTP path's `request` are injected. The claims here are about ORDER
 * (the MCP walk first, the HTTP path only after `not_mcp` on `initialize`,
 * the same on a re-probe), about what a success writes, and about the
 * three-failures rule holding unchanged.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import db from '../../../db.js'
import { describeDb, initDbHarness, resetDb } from '../../../infra/__tests__/helpers/db-harness.js'
import { insertCatalogSubmission, listSubmittedCatalogSubmissions } from '../../../infra/repositories/catalog-submissions.js'
import type { GuardedRequest, SafeFetchOptions, SafeFetchResult } from '../../../infra/http/ssrf-guard.js'
import { FAIL_AFTER_CONSECUTIVE_FAILURES, expectedProofPayload, type OwnershipClaim } from '../index.js'
import {
  resetCatalogAlertStateForTests,
  runCatalogIngestTick,
  triggersHttpPath,
  type CatalogIngestDeps,
} from '../lifecycle.js'

const SECRET = 'test-ownership-secret-not-a-real-key'
const TOKEN = 'cd'.repeat(24)
const FIXTURE = readFileSync(fileURLToPath(new URL('./fixtures/kit-merchant-x402.json', import.meta.url)), 'utf8')
const FIXTURE_DOC = JSON.parse(FIXTURE) as {
  network: string
  pay_to: string
  asset: string
  products: Array<{ id: string; name: string; description: string; input_example: Record<string, unknown> }>
}

async function seed(
  hostname: string,
  resourceUrl?: string,
  merchant: { merchant_name?: string; merchant_website?: string } = {},
): Promise<OwnershipClaim> {
  const created = await insertCatalogSubmission({
    hostname,
    resource_url: resourceUrl ?? `https://${hostname}/v3/compat/chat/completions`,
    submitter_ip: '127.0.0.1',
    verify_token: TOKEN,
    queueCap: 10_000,
    ...merchant,
  })
  expect(created).not.toBeNull()
  const found = (await listSubmittedCatalogSubmissions()).find((r) => r.id === created!.id)
  return { submissionId: found!.id, hostname, verifyToken: TOKEN, tokenIssuedAt: new Date(found!.created_at) }
}

function wellKnownServer(claim: OwnershipClaim): (url: string) => Promise<SafeFetchResult> {
  const proof = expectedProofPayload(claim, SECRET)
  return async (url) =>
    url.startsWith(`https://${claim.hostname}/.well-known/haven-verify-`)
      ? { ok: true, status: 200, body: proof, headers: {}, finalUrl: url }
      : { ok: false, reason: 'http_status', detail: 'HTTP 404' }
}

type Trace = string[]

/** The one log every fake writes to, so ORDER across the two transports is observable. */
function tracer(): Trace {
  return []
}

const answer = (status: number, body: unknown, url: string): SafeFetchResult => ({
  ok: true,
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: {},
  finalUrl: url,
})

/** What a kit proxy answers an MCP `initialize` with: a non-200 (here its own 402). */
function kitToMcp(trace: Trace, status = 402) {
  return async (url: string, payload: unknown): Promise<SafeFetchResult> => {
    trace.push(`mcp:${(payload as { method: string }).method} ${url}`)
    return answer(status, { error: 'payment_required' }, url)
  }
}

/** A payable MCP server (the walk passes). */
function mcpServer(trace: Trace) {
  return async (url: string, payload: unknown): Promise<SafeFetchResult> => {
    const leg = payload as { id: number; method: string }
    trace.push(`mcp:${leg.method} ${url}`)
    if (leg.method === 'initialize') return answer(200, { jsonrpc: '2.0', id: leg.id, result: { protocolVersion: '2025-06-18' } }, url)
    if (leg.method === 'tools/list') return answer(200, { jsonrpc: '2.0', id: leg.id, result: { tools: [{ name: 'summarize' }] } }, url)
    return answer(
      402,
      {
        jsonrpc: '2.0',
        id: leg.id,
        error: {
          code: -32000,
          message: 'Payment Required',
          data: {
            payment_required: {
              accepts: [{ scheme: 'exact', network: 'eip155:8453', maxAmountRequired: '10000' }],
              extensions: { bazaar: { schema: { name: 'Summarizer', description: 'Summarizes', entrypoint: 'summarize' } } },
            },
          },
        },
      },
      url,
    )
  }
}

function kitChallenge(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    x402Version: 2,
    resource: { url: 'https://kit.example/v3/compat/chat/completions' },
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

/** A kit proxy over plain HTTP: the fixture document, and a 402 on its product route. */
function kitHttp(trace: Trace, product: (url: string) => SafeFetchResult = (url) => answer(402, kitChallenge(), url)) {
  return async (url: string, request: GuardedRequest, _options?: SafeFetchOptions): Promise<SafeFetchResult> => {
    trace.push(`http:${request.method} ${url}`)
    if (url.endsWith('/.well-known/x402')) return answer(200, FIXTURE, url)
    return product(url)
  }
}

async function row(id: string): Promise<Record<string, unknown>> {
  const { rows } = await db.query(`SELECT * FROM catalog_submissions WHERE id = $1`, [id])
  return rows[0] as Record<string, unknown>
}

function tickDeps(overrides: Partial<CatalogIngestDeps> = {}): CatalogIngestDeps {
  return { verifySecret: SECRET, resolveTxt: async () => [], ...overrides }
}

const HOST = 'kit.example'
const SUBMITTED = `https://${HOST}/v3/compat/chat/completions`
const DOCUMENT = `https://${HOST}/.well-known/x402`

describeDb('catalog ingestion lifecycle: the plain-HTTP path (#5249)', () => {
  beforeEach(async () => {
    await initDbHarness()
    await resetDb()
    resetCatalogAlertStateForTests()
  })

  it('lists a kit proxy: the MCP walk first, then the document and one product call, and the row holds the call shape', async () => {
    const claim = await seed(HOST)
    const trace = tracer()
    const report = await runCatalogIngestTick(
      tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request: kitHttp(trace) }),
    )
    expect(report).toMatchObject({ ownershipVerified: 1, probedVerified: 1, probedFailed: 0 })

    // ORDER: one MCP `initialize` to the submitted URL, and only then the two
    // plain-HTTP requests. Nothing else is sent.
    expect(trace).toEqual([`mcp:initialize ${SUBMITTED}`, `http:GET ${DOCUMENT}`, `http:POST ${SUBMITTED}`])

    const saved = await row(claim.submissionId)
    expect(saved).toMatchObject({
      status: 'verified_payable',
      consecutive_failures: 0,
      // `resource_url` stays as submitted.
      resource_url: SUBMITTED,
      protocol: 'http',
      probed_url: SUBMITTED,
      http_method: 'POST',
      body_example: FIXTURE_DOC.products[0]!.input_example,
      network: 'eip155:84532',
      name: FIXTURE_DOC.products[0]!.name,
      description: FIXTURE_DOC.products[0]!.description,
      entrypoint: FIXTURE_DOC.products[0]!.id,
    })
    expect(saved.last_verified_at).not.toBeNull()

    // The merchant is founded from the document's own name: the submitter
    // named none.
    const merchant = await db.query<{ slug: string; name: string; listing_status: string; is_test_merchant: boolean }>(
      `SELECT slug, name, listing_status, is_test_merchant FROM merchants WHERE id = $1`,
      [saved.merchant_id],
    )
    expect(merchant.rows[0]).toEqual({
      slug: 'haven-inference-demo',
      name: 'Haven inference demo',
      listing_status: 'live',
      is_test_merchant: false,
    })

    // The listing wrote ONE table besides `merchants`. Nothing reached the
    // operator catalogue (where the `pay_to` pin behind merchant-locked
    // budgets lives) or the Sales catalogue.
    for (const table of ['merchant_catalog', 'merchant_catalogue_sources', 'merchant_products']) {
      const count = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)
      expect(count.rows[0].n, table).toBe('0')
    }
  })

  it('reads the document from the submission hostname whatever path resource_url carries', async () => {
    const claim = await seed(HOST, `https://${HOST}/some/deep/path?x=1`)
    const trace = tracer()
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace, 404), request: kitHttp(trace) }))
    expect(trace).toEqual([
      `mcp:initialize https://${HOST}/some/deep/path?x=1`,
      `http:GET ${DOCUMENT}`,
      `http:POST ${SUBMITTED}`,
    ])
    const saved = await row(claim.submissionId)
    expect(saved).toMatchObject({ resource_url: `https://${HOST}/some/deep/path?x=1`, probed_url: SUBMITTED, protocol: 'http' })
  })

  it('founds the merchant from the submitter’s merchant_name when one was given', async () => {
    const claim = await seed(HOST, undefined, { merchant_name: 'Kit Seller AB', merchant_website: 'https://kit.example' })
    const trace = tracer()
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request: kitHttp(trace) }))
    const saved = await row(claim.submissionId)
    const merchant = await db.query<{ name: string; website: string | null }>(
      `SELECT name, website FROM merchants WHERE id = $1`,
      [saved.merchant_id],
    )
    expect(merchant.rows[0]).toEqual({ name: 'Kit Seller AB', website: 'https://kit.example' })
  })

  it('an MCP merchant verifies exactly as before: the plain-HTTP path is never tried', async () => {
    const claim = await seed('mcp.example', 'https://mcp.example/mcp')
    const trace = tracer()
    const report = await runCatalogIngestTick(
      tickDeps({ fetchText: wellKnownServer(claim), post: mcpServer(trace), request: kitHttp(trace) }),
    )
    expect(report.probedVerified).toBe(1)
    expect(trace).toEqual([
      'mcp:initialize https://mcp.example/mcp',
      'mcp:tools/list https://mcp.example/mcp',
      'mcp:tools/call https://mcp.example/mcp',
    ])
    expect(await row(claim.submissionId)).toMatchObject({
      status: 'verified_payable',
      protocol: 'mcp',
      probed_url: null,
      http_method: null,
      body_example: null,
      network: null,
      name: 'Summarizer',
      entrypoint: 'summarize',
    })
  })

  it('never tries the plain-HTTP path after any failure other than not_mcp on initialize', async () => {
    const init200 = (url: string, id: number) => answer(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } }, url)
    const list200 = (url: string, id: number) => answer(200, { jsonrpc: '2.0', id, result: { tools: [{ name: 'do' }] } }, url)
    type Leg = { id: number; method: string }
    const cases: Array<[label: string, post: (url: string, payload: unknown) => Promise<SafeFetchResult>]> = [
      // unreachable: the guard refused, or nothing answered.
      ['unreachable on initialize', async () => ({ ok: false, reason: 'timeout', detail: 'budget exhausted' })],
      // not_mcp, but on a later leg: it IS an MCP server.
      [
        'not_mcp on tools/list',
        async (url, payload) => ((payload as Leg).method === 'initialize' ? init200(url, 1) : answer(500, 'oops', url)),
      ],
      // no_payable_tool.
      [
        'no_payable_tool',
        async (url, payload) => {
          const leg = payload as Leg
          if (leg.method === 'initialize') return init200(url, leg.id)
          if (leg.method === 'tools/list') return list200(url, leg.id)
          return answer(200, {}, url)
        },
      ],
      // malformed_challenge: a payment_required with no bazaar schema.
      [
        'malformed_challenge',
        async (url, payload) => {
          const leg = payload as Leg
          if (leg.method === 'initialize') return init200(url, leg.id)
          if (leg.method === 'tools/list') return list200(url, leg.id)
          return answer(402, { payment_required: { accepts: [] } }, url)
        },
      ],
    ]
    let n = 0
    for (const [label, post] of cases) {
      n += 1
      const host = `case-${n}.example`
      const claim = await seed(host)
      const trace = tracer()
      const report = await runCatalogIngestTick(
        tickDeps({ fetchText: wellKnownServer(claim), post, request: kitHttp(trace) }),
      )
      // The HTTP transport was never called, although it would have passed.
      expect(trace, label).toEqual([])
      expect(report.probedVerified, label).toBe(0)
      expect(await row(claim.submissionId), label).toMatchObject({ status: 'ownership_verified', consecutive_failures: 1, protocol: 'mcp' })
    }
  })

  it('triggersHttpPath is true for not_mcp on initialize and for nothing else', () => {
    const failed = (reason: string, leg: string) => ({ id: 'x', status: 'failed', reason, detail: '', leg }) as never
    expect(triggersHttpPath(failed('not_mcp', 'initialize'))).toBe(true)
    expect(triggersHttpPath(failed('not_mcp', 'tools/list'))).toBe(false)
    expect(triggersHttpPath(failed('unreachable', 'initialize'))).toBe(false)
    expect(triggersHttpPath(failed('no_payable_tool', 'tools/list'))).toBe(false)
    expect(triggersHttpPath(failed('no_payable_tool', 'tools/call'))).toBe(false)
    expect(triggersHttpPath(failed('malformed_challenge', 'tools/call'))).toBe(false)
    expect(triggersHttpPath({ id: 'x', status: 'skipped', reason: 'host_cooldown' })).toBe(false)
    expect(
      triggersHttpPath({
        id: 'x',
        status: 'verified_payable',
        metadata: { name: 'n', description: null, entrypoint: 'e' },
        lastVerifiedAt: new Date(),
      }),
    ).toBe(false)
  })

  it('a re-probe runs the same order and overwrites the listing fields', async () => {
    const claim = await seed(HOST)
    const trace = tracer()
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request: kitHttp(trace) }))
    expect((await row(claim.submissionId)).status).toBe('verified_payable')

    // Not due yet: nothing is sent.
    trace.length = 0
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request: kitHttp(trace) }))
    expect(trace).toEqual([])

    // Due: the SAME order, the MCP walk from `resource_url` first. The
    // merchant now lists a GET product first, under a new name.
    await db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '2 days' WHERE id = $1`, [claim.submissionId])
    const changed = JSON.stringify({
      ...JSON.parse(FIXTURE),
      products: [{ id: 'ping', name: 'Ping', route: 'GET /ping', description: 'One ping.' }],
    })
    const request = async (url: string, req: GuardedRequest): Promise<SafeFetchResult> => {
      trace.push(`http:${req.method} ${url}`)
      return url.endsWith('/.well-known/x402') ? answer(200, changed, url) : answer(402, kitChallenge(), url)
    }
    const report = await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request }))
    expect(report.probedVerified).toBe(1)
    expect(trace).toEqual([`mcp:initialize ${SUBMITTED}`, `http:GET ${DOCUMENT}`, `http:GET https://${HOST}/ping`])
    const merchantBefore = (await row(claim.submissionId)).merchant_id
    expect(await row(claim.submissionId)).toMatchObject({
      resource_url: SUBMITTED,
      protocol: 'http',
      probed_url: `https://${HOST}/ping`,
      http_method: 'GET',
      body_example: null,
      name: 'Ping',
      description: 'One ping.',
      entrypoint: 'ping',
    })

    // A host that now answers the MCP walk becomes an MCP row: the call
    // shape of the HTTP listing is cleared, and the merchant is kept.
    await db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '2 days' WHERE id = $1`, [claim.submissionId])
    trace.length = 0
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: mcpServer(trace), request }))
    expect(trace.filter((line) => line.startsWith('http:'))).toEqual([])
    expect(await row(claim.submissionId)).toMatchObject({
      status: 'verified_payable',
      protocol: 'mcp',
      probed_url: null,
      http_method: null,
      body_example: null,
      network: null,
      name: 'Summarizer',
      merchant_id: merchantBefore,
    })
  })

  it('three failures in a row and a never-verified HTTP candidate fails (a 429 counts as one)', async () => {
    const claim = await seed(HOST)
    const trace = tracer()
    const limited = kitHttp(trace, (url) => answer(429, { error: 'unpaid_rate_limited' }, url))
    for (let i = 1; i <= FAIL_AFTER_CONSECUTIVE_FAILURES; i += 1) {
      resetCatalogAlertStateForTests()
      const report = await runCatalogIngestTick(
        tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request: limited }),
      )
      const saved = await row(claim.submissionId)
      if (i < FAIL_AFTER_CONSECUTIVE_FAILURES) {
        expect(saved).toMatchObject({ status: 'ownership_verified', consecutive_failures: i })
        expect(report.probedFailed).toBe(0)
      } else {
        expect(saved.status).toBe('failed')
        expect(report).toMatchObject({ probedFailed: 1, degraded: 0 })
      }
    }
    // One failure per tick, not two: the MCP miss and the HTTP miss are one probe.
    expect((await row(claim.submissionId)).consecutive_failures).toBe(FAIL_AFTER_CONSECUTIVE_FAILURES)
  })

  it('three failed re-probes and a listed HTTP row leaves the catalogue; a success in between resets the streak', async () => {
    const claim = await seed(HOST)
    const trace = tracer()
    const good = kitHttp(trace)
    const bad = kitHttp(trace, (url) => answer(200, { ok: true }, url))
    const tick = (request: typeof good) =>
      runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request }))
    const due = () =>
      db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '2 days' WHERE id = $1`, [claim.submissionId])

    await tick(good)
    expect((await row(claim.submissionId)).status).toBe('verified_payable')

    // Two failures, then a success: the streak is back at zero and the row
    // keeps its listing.
    await due()
    await tick(bad)
    await tick(bad)
    expect(await row(claim.submissionId)).toMatchObject({ status: 'verified_payable', consecutive_failures: 2, protocol: 'http' })
    await tick(good)
    expect(await row(claim.submissionId)).toMatchObject({ status: 'verified_payable', consecutive_failures: 0 })

    // Three in a row: degraded to failed.
    await due()
    let last = await tick(bad)
    expect(last.degraded).toBe(0)
    last = await tick(bad)
    expect(last.degraded).toBe(0)
    resetCatalogAlertStateForTests()
    last = await tick(bad)
    expect(last).toMatchObject({ probedFailed: 1, degraded: 1 })
    expect((await row(claim.submissionId)).status).toBe('failed')
  })

  /** Moves a seeded submission past the ownership stage, so a test can tick many hosts at once. */
  const owned = (claim: OwnershipClaim, updatedAt: string) =>
    db.query(`UPDATE catalog_submissions SET status = 'ownership_verified', updated_at = $2 WHERE id = $1`, [claim.submissionId, updatedAt])

  it('a row the database refuses is that row’s failure: later rows still list, and it fails out after three', async () => {
    const evil = await seed('evil.example')
    const honest = await seed(HOST)
    // The refused row is processed first.
    await owned(evil, '2026-01-01T00:00:00Z')
    await owned(honest, '2026-01-02T00:00:00Z')
    const trace = tracer()
    // The MCP walk keeps the merchant's schema name as it is, so a NUL in it
    // reaches the UPDATE and Postgres refuses the statement.
    const payable = mcpServer(trace)
    const post = async (url: string, payload: unknown): Promise<SafeFetchResult> => {
      if (!url.startsWith('https://evil.example/')) return kitToMcp(trace)(url, payload)
      const result = await payable(url, payload)
      return result.ok ? { ...result, body: result.body.replace('Summarizer', 'Summ\\u0000arizer') } : result
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (let i = 1; i <= FAIL_AFTER_CONSECUTIVE_FAILURES; i += 1) {
        resetCatalogAlertStateForTests()
        const report = await runCatalogIngestTick(tickDeps({ post, request: kitHttp(trace) }))
        expect((await row(honest.submissionId)).status).toBe('verified_payable')
        expect(await row(evil.submissionId)).toMatchObject({
          status: i < FAIL_AFTER_CONSECUTIVE_FAILURES ? 'ownership_verified' : 'failed',
          consecutive_failures: i,
        })
        expect(report.probedVerified).toBe(i === 1 ? 1 : 0)
      }
      expect(warn).toHaveBeenCalledTimes(FAIL_AFTER_CONSECUTIVE_FAILURES)
      expect(String(warn.mock.calls[0]![0])).toContain(evil.submissionId)
    } finally {
      warn.mockRestore()
    }
  })

  it('a database that is down still ends the tick', async () => {
    const claim = await seed(HOST)
    await owned(claim, '2026-01-01T00:00:00Z')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const dead = {
      query: (text: string, values?: unknown[]) =>
        /^\s*UPDATE/.test(text) ? Promise.reject(new Error('connection lost')) : db.query(text, values),
    } as unknown as NonNullable<CatalogIngestDeps['db']>
    try {
      await expect(
        runCatalogIngestTick(tickDeps({ db: dead, post: kitToMcp(tracer()), request: kitHttp(tracer()) })),
      ).rejects.toThrow('connection lost')
    } finally {
      warn.mockRestore()
    }
  })

  it('a document that cannot be stored or served lists without the offending part, or not at all', async () => {
    const claim = await seed(HOST)
    const trace = tracer()
    const doc = JSON.parse(FIXTURE) as Record<string, unknown> & { products: Array<Record<string, unknown>> }
    const served = JSON.stringify({ ...doc, name: 'Evil\u0000Co', products: [{ ...doc.products[0], name: 'x\ud800' }] })
    const request = async (url: string, req: GuardedRequest): Promise<SafeFetchResult> =>
      url.endsWith('/.well-known/x402') ? answer(200, served, url) : kitHttp(trace)(url, req)
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request }))
    const saved = await row(claim.submissionId)
    expect(saved).toMatchObject({ status: 'verified_payable', name: FIXTURE_DOC.products[0]!.id })
    // No usable document name: the merchant is founded from the hostname.
    const { rows } = await db.query(`SELECT name FROM merchants WHERE id = $1`, [saved.merchant_id])
    expect(rows).toEqual([{ name: HOST }])
  })

  it('probes at most maxConcurrency hosts over plain HTTP at a time', async () => {
    const hosts = ['a.example', 'b.example', 'c.example', 'd.example', 'e.example']
    for (const [i, host] of hosts.entries()) await owned(await seed(host), `2026-01-0${i + 1}T00:00:00Z`)
    const trace = tracer()
    let inFlight = 0
    let peak = 0
    const request = async (url: string, req: GuardedRequest): Promise<SafeFetchResult> => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 10))
      inFlight -= 1
      return kitHttp(trace)(url, req)
    }
    const report = await runCatalogIngestTick(tickDeps({ post: kitToMcp(trace), request, maxConcurrency: 2 }))
    expect(report.probedVerified).toBe(hosts.length)
    expect(peak).toBe(2)
  })

  it('a failed plain-HTTP probe writes nothing of the document to the row', async () => {
    const claim = await seed(HOST)
    const trace = tracer()
    // A document that is fine, answered by a 402 naming another recipient.
    const mismatch = kitHttp(trace, (url) => answer(402, kitChallenge({ payTo: '0x' + '11'.repeat(20) }), url))
    await runCatalogIngestTick(tickDeps({ fetchText: wellKnownServer(claim), post: kitToMcp(trace), request: mismatch }))
    expect(await row(claim.submissionId)).toMatchObject({
      status: 'ownership_verified',
      consecutive_failures: 1,
      protocol: 'mcp',
      probed_url: null,
      http_method: null,
      body_example: null,
      network: null,
      name: null,
      merchant_id: null,
    })
  })
})
