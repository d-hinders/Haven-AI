/**
 * The pre-flight check (#5008).
 *
 * Each test injects ONE fault and asserts that its own line says `fail`, that
 * the exit code is non-zero, and that the other checks still ran and printed.
 * The network collaborators are injected — the chain-id read, the facilitator,
 * and the `fetch` the upstream probe and the Sales probe share — so nothing here
 * reaches a chain, Coinbase, Haven or an upstream.
 *
 * Two properties are asserted across every case: no line carries a secret
 * (`UPSTREAM_API_KEY`, `CDP_API_KEY_SECRET`, `HAVEN_MERCHANT_KEY`, or the
 * configured `RPC_URL` beyond its host), and `check` makes no call that can
 * move money — no `verify`, no `settle`, no sale record.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCdpFacilitator, type CdpFacilitator } from '@haven_ai/merchant-payments'
import {
  CHECK_NAMES,
  formatCheckLine,
  formatCheckReport,
  runCheckCommand,
  runChecks,
  type CheckDeps,
  type CheckLine,
} from './check.js'
import { openSqliteConsumedPaymentStore } from './sqlite-store.js'
import { CDP_SECRET, PAY_TO, SALES_KEY, UPSTREAM_KEY } from './test-harness.js'

/** A key in the RPC URL's path: the check must print the host and nothing else. */
const RPC_PATH_SECRET = 'RPC-PATH-SECRET-0123456789'
const RPC_URL = `https://rpc.example.com/v2/${RPC_PATH_SECRET}`
const RPC_HOST = 'rpc.example.com'
const HAVEN_URL = 'https://api.haven.example'

const dirs: string[] = []

function workspace(overrides: Record<string, string | undefined> = {}): {
  dir: string
  env: Record<string, string | undefined>
} {
  const dir = mkdtempSync(join(tmpdir(), 'check-'))
  dirs.push(dir)
  const productsFile = join(dir, 'products.json')
  writeFileSync(
    productsFile,
    JSON.stringify({
      version: 1,
      products: [
        { id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' },
        { id: 'chat', route: 'POST /v1/chat', price: '10000', description: 'One chat call.' },
      ],
    }),
  )
  const env: Record<string, string | undefined> = {
    NETWORK: 'eip155:84532',
    PAY_TO,
    OPERATOR_NAME: 'Acme',
    PRODUCTS_FILE: productsFile,
    PAYMENTS_DB: join(dir, 'payments.sqlite'),
    UPSTREAM_BASE_URL: 'https://api.example.com',
    UPSTREAM_API_KEY: UPSTREAM_KEY,
    CDP_API_KEY_ID: 'cdp-key-id',
    CDP_API_KEY_SECRET: CDP_SECRET,
    RPC_URL,
    HAVEN_MERCHANT_KEY: SALES_KEY,
    HAVEN_SALES_URL: HAVEN_URL,
    ...overrides,
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
  }
  return { dir, env }
}

/** A facilitator that answers `getSupported` and refuses to verify or settle. */
function facilitator(overrides: Partial<CdpFacilitator> = {}): CdpFacilitator {
  return {
    verify: async () => {
      throw new Error('check must never verify a payment')
    },
    settle: async () => {
      throw new Error('check must never settle a payment')
    },
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }],
      extensions: [],
      signers: {},
    }),
    ...overrides,
  }
}

interface SeenProbe {
  url: string
  method: string
  body: string | undefined
  authorization: string | undefined
}

/** A `fetch` that answers one status and records what the Sales probe sent. */
function salesFetch(status: number, body: unknown = {}): { fetch: typeof fetch; seen: SeenProbe[] } {
  const seen: SeenProbe[] = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      authorization: headers.get('authorization') ?? undefined,
    })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetch: impl, seen }
}

/** The default deps: a Base Sepolia chain id, a working facilitator, a 400 `invalid_request`. */
function deps(overrides: CheckDeps = {}): CheckDeps {
  return {
    readChainId: async () => 84532,
    createFacilitator: async () => facilitator(),
    fetch: salesFetch(400, { error: 'invalid_request', error_code: 'invalid_request' }).fetch,
    ...overrides,
  }
}

/** #5108: the cheap authenticated `GET` path the upstream check calls. */
const CHECK_PATH = '/v3/compat/models'
/** A body the upstream check must never print. */
const UPSTREAM_BODY_SECRET = 'UPSTREAM-BODY-SECRET-0123456789'

/**
 * #5108: a `fetch` that answers the upstream probe with `upstream` and the Sales
 * probe with 400 `invalid_request`, so one stub serves both network checks.
 */
function probeFetch(upstream: { status: number; body?: unknown }): { fetch: typeof fetch; seen: SeenProbe[] } {
  const seen: SeenProbe[] = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    seen.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      authorization: headers.get('authorization') ?? undefined,
    })
    if (url.endsWith(CHECK_PATH)) {
      return new Response(JSON.stringify(upstream.body ?? {}), {
        status: upstream.status,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ error: 'invalid_request', error_code: 'invalid_request' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { fetch: impl, seen }
}

async function run(env: Record<string, string | undefined>, overrides: CheckDeps = {}): Promise<{
  lines: readonly CheckLine[]
  printed: string[]
  exitCode: number
}> {
  const printed: string[] = []
  const report = await runChecks(env, deps(overrides))
  printed.push(...formatCheckReport(report))
  return { lines: report.lines, printed, exitCode: report.exitCode }
}

function line(lines: readonly CheckLine[], name: string): CheckLine {
  const found = lines.find((candidate) => candidate.name === name)
  if (!found) throw new Error(`no "${name}" line in ${lines.map((l) => l.name).join(', ')}`)
  return found
}

/** Every line, plus the details printed under them, as one blob. */
function blob(lines: readonly CheckLine[]): string {
  return lines.map((l) => `${formatCheckLine(l)}\n${(l.details ?? []).join('\n')}`).join('\n')
}

afterEach(() => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the pre-flight check (#5008)', () => {
  it('prints one ok line per check for a complete, valid Base Sepolia configuration, and exits 0', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { lines, printed, exitCode } = await run(env, { fetch: probeFetch({ status: 200 }).fetch })

    expect(lines.map((l) => l.name)).toEqual([...CHECK_NAMES])
    for (const name of CHECK_NAMES) expect(line(lines, name).status, name).toBe('ok')
    expect(exitCode).toBe(0)
    expect(printed).toHaveLength(CHECK_NAMES.length)
    expect(printed[0]).toBe('settings: ok')
    expect(printed[1]).toBe('products: ok (2 products: lookup, chat)')
    expect(printed[2]).toBe(`rpc: ok (eip155:84532 at ${RPC_HOST})`)
    expect(printed[3]).toBe(`upstream: ok (GET ${CHECK_PATH} at api.example.com answered 200)`)
    expect(printed[4]).toBe('coinbase key: ok (exact on eip155:84532)')
    expect(printed[5]).toBe('sales key: ok (the key was accepted)')
    expect(printed[6]).toBe(`store: ok (will be created at ${env.PAYMENTS_DB})`)
    expect(printed[7]).toBe(`outbox: ok (will be created at ${join(env.PAYMENTS_DB!.replace(/payments\.sqlite$/, ''), 'sales-outbox.jsonl')})`)
  })

  it('says so when x402 version 1 is on, and prints no such line when it is off (#5161)', async () => {
    const on = await run(workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH, X402_V1: 'on' }).env, { fetch: probeFetch({ status: 200 }).fetch })
    expect(on.exitCode).toBe(0)
    expect(on.printed).toContain(
      'x402 version 1: ok (X402_V1=on: version 1 clients can pay, and the JSON body of a 402 carries the version 1 challenge)',
    )
    expect(on.lines.map((l) => l.name)).toEqual([...CHECK_NAMES.slice(0, 5), 'x402 version 1', ...CHECK_NAMES.slice(5)])

    const off = await run(workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH, X402_V1: 'off' }).env, { fetch: probeFetch({ status: 200 }).fetch })
    expect(off.lines.map((l) => l.name)).toEqual([...CHECK_NAMES])
  })

  it('creates no ledger: a missing PAYMENTS_DB stays missing', async () => {
    const { env } = workspace()
    const { existsSync } = await import('node:fs')
    expect(existsSync(env.PAYMENTS_DB!)).toBe(false)
    await run(env)
    expect(existsSync(env.PAYMENTS_DB!)).toBe(false)
  })

  it('never prints a secret, and never the RPC URL beyond its host', async () => {
    const { env } = workspace()
    const { printed } = await run(env)
    const text = printed.join('\n')
    for (const secret of [UPSTREAM_KEY, CDP_SECRET, SALES_KEY, RPC_PATH_SECRET]) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain(RPC_HOST)
  })

  it('makes no call that can move money: no verify, no settle, and the Sales probe sends an empty body', async () => {
    const { env } = workspace()
    const verify = vi.fn(async () => {
      throw new Error('check must never verify a payment')
    })
    const settle = vi.fn(async () => {
      throw new Error('check must never settle a payment')
    })
    const probe = salesFetch(400, { error_code: 'invalid_request' })
    await run(env, {
      createFacilitator: async () => facilitator({ verify, settle }),
      fetch: probe.fetch,
    })
    expect(verify).not.toHaveBeenCalled()
    expect(settle).not.toHaveBeenCalled()
    expect(probe.seen).toHaveLength(1)
    expect(probe.seen[0]).toMatchObject({
      url: `${HAVEN_URL}/merchant/sales`,
      method: 'POST',
      body: '{}',
      authorization: `Bearer ${SALES_KEY}`,
    })
  })

  it('a missing setting prints its problem and skips checks 3-7, while the products check still runs', async () => {
    const { env } = workspace({ NETWORK: undefined })
    const { lines, exitCode } = await run(env)

    const settings = line(lines, 'settings')
    expect(settings.status).toBe('fail')
    expect(settings.details).toContain('NETWORK is required')
    expect(line(lines, 'products').status).toBe('ok')
    for (const name of ['rpc', 'upstream', 'coinbase key', 'sales key', 'store', 'outbox']) {
      expect(line(lines, name), name).toMatchObject({ status: 'skipped', reason: 'settings invalid' })
    }
    expect(exitCode).toBe(1)
  })

  it('Base mainnet fails the settings line with the #5061 refusal and skips checks 3-7', async () => {
    const { env } = workspace({ NETWORK: 'eip155:8453' })
    const { lines, exitCode } = await run(env)

    const settings = line(lines, 'settings')
    expect(settings.status).toBe('fail')
    expect(settings.details).toEqual([
      'NETWORK eip155:8453 (Base mainnet) is not open: the merchant kit runs on Base Sepolia only until the regulatory review in #4888 allows mainnet',
    ])
    expect(line(lines, 'products').status).toBe('ok')
    for (const name of ['rpc', 'upstream', 'coinbase key', 'sales key', 'store', 'outbox']) {
      expect(line(lines, name), name).toMatchObject({ status: 'skipped', reason: 'settings invalid' })
    }
    expect(exitCode).toBe(1)
  })

  it('a malformed products file fails its own line and the other checks still run', async () => {
    const { dir, env } = workspace()
    writeFileSync(join(dir, 'products.json'), '{ not json')
    const { lines, exitCode } = await run(env)

    const products = line(lines, 'products')
    expect(products.status).toBe('fail')
    expect(products.details).toContain('the file is not valid JSON')
    expect(line(lines, 'settings').status).toBe('ok')
    expect(line(lines, 'rpc').status).toBe('ok')
    expect(line(lines, 'store').status).toBe('ok')
    expect(exitCode).toBe(1)
  })

  it('a products file with a brace outside a whole-segment parameter fails its own line (#5129)', async () => {
    const { dir, env } = workspace()
    writeFileSync(
      join(dir, 'products.json'),
      JSON.stringify({ version: 1, products: [{ id: 'item', route: 'GET /v1/items/x{id}', price: '30000', description: 'One item.' }] }),
    )
    const { lines, exitCode } = await run(env)

    const products = line(lines, 'products')
    expect(products.status).toBe('fail')
    expect(products.details).toEqual([expect.stringContaining('product "item": "route" has a brace outside a whole-segment parameter')])
    expect(exitCode).toBe(1)
  })

  it('a route with a "*" fails the products line and names the route (#5149)', async () => {
    const { dir, env } = workspace()
    writeFileSync(
      join(dir, 'products.json'),
      JSON.stringify({ version: 1, products: [{ id: 'any', route: 'GET /v1/*', price: '30000', description: 'Anything.' }] }),
    )
    const { lines, exitCode } = await run(env)

    const products = line(lines, 'products')
    expect(products.status).toBe('fail')
    expect(products.details).toEqual([expect.stringContaining('product "any": "route" "GET /v1/*" has a "*": there is no wildcard')])
    expect(exitCode).toBe(1)
  })

  it("a route served at one of the proxy's own paths fails the products line, on the served path (#5149)", async () => {
    const { dir, env } = workspace()
    writeFileSync(
      join(dir, 'products.json'),
      JSON.stringify({ version: 1, products: [{ id: 'doc', route: 'GET /x402', price: '30000', description: 'A document.' }] }),
    )
    // The route alone is an ordinary path: the line passes.
    expect(line((await run(env)).lines, 'products').status).toBe('ok')

    const { lines, exitCode } = await run({ ...env, BASE_PATH: '/.well-known' })
    const products = line(lines, 'products')
    expect(products.status).toBe('fail')
    expect(products.details).toEqual([
      expect.stringContaining('product "doc": route "GET /x402" is served at /.well-known/x402 (BASE_PATH "/.well-known" + the route\'s path)'),
    ])
    expect(exitCode).toBe(1)
  })

  it('shows each free route with its rate and whether its upstream carries the key (#5130)', async () => {
    const { dir, env } = workspace()
    writeFileSync(
      join(dir, 'products.json'),
      JSON.stringify({
        version: 1,
        products: [{ id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }],
        free_routes: [
          { route: 'GET /v1/status', rate_per_minute: 30 },
          { route: 'GET /v1/docs', upstream: 'open' },
        ],
      }),
    )
    const { lines, printed, exitCode } = await run(
      { ...env, UPSTREAMS: 'open', UPSTREAM_OPEN_BASE_URL: 'https://open.example.com', UPSTREAM_OPEN_AUTH: 'none' },
      { fetch: probeFetch({ status: 200 }).fetch },
    )

    const products = line(lines, 'products')
    expect(products.status).toBe('ok')
    expect(products.reason).toBe('1 product: lookup; 2 free routes')
    expect(products.details).toEqual([
      'free route "GET /v1/status": 30 a minute, upstream "default" carries the key',
      'free route "GET /v1/docs": 60 a minute, upstream "open" carries no key',
    ])
    expect(printed).toContain('  free route "GET /v1/status": 30 a minute, upstream "default" carries the key')
    expect(exitCode).toBe(0)
  })

  it('a free route with a path parameter on a keyed upstream fails the products line (#5130)', async () => {
    const { dir, env } = workspace()
    writeFileSync(
      join(dir, 'products.json'),
      JSON.stringify({
        version: 1,
        products: [{ id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }],
        free_routes: [{ route: 'GET /v1/docs/{page}' }],
      }),
    )
    const { lines, exitCode } = await run(env)

    const products = line(lines, 'products')
    expect(products.status).toBe('fail')
    expect(products.details).toEqual([
      expect.stringContaining('free route "GET /v1/docs/{page}" has a path parameter and its upstream "default" carries the merchant\'s key'),
    ])
    expect(exitCode).toBe(1)
  })

  it('a free route naming an upstream the deployment does not configure fails the products line (#5130)', async () => {
    const { dir, env } = workspace()
    writeFileSync(
      join(dir, 'products.json'),
      JSON.stringify({
        version: 1,
        products: [{ id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }],
        free_routes: [{ route: 'GET /v1/status', upstream: 'nope' }],
      }),
    )
    const { lines, exitCode } = await run(env)

    const products = line(lines, 'products')
    expect(products.status).toBe('fail')
    expect(products.details).toEqual([expect.stringContaining('free route "GET /v1/status": upstream "nope" is not configured')])
    expect(exitCode).toBe(1)
  })

  it('an RPC on the wrong chain fails, naming both chain ids', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, { readChainId: async () => 8453 })

    expect(line(lines, 'rpc')).toMatchObject({
      status: 'fail',
      reason: `the node at ${RPC_HOST} reports chain 8453, not 84532; RPC_URL points at another network's node`,
    })
    expect(line(lines, 'coinbase key').status).toBe('ok')
    expect(exitCode).toBe(1)
  })

  it('an unreachable RPC fails naming the host only, never the URL', async () => {
    const { env } = workspace()
    const { lines, printed, exitCode } = await run(env, {
      readChainId: async () => {
        throw new Error(`fetch failed for ${RPC_URL}`)
      },
    })

    expect(line(lines, 'rpc')).toMatchObject({
      status: 'fail',
      // #5153: the class, then a sentence the kit wrote — never the error's message.
      reason: `the node at ${RPC_HOST} did not answer (Error); check that RPC_URL is reachable from this machine, or leave it unset to use the public default`,
    })
    expect(printed.join('\n')).not.toContain(RPC_PATH_SECRET)
    expect(printed.join('\n')).not.toContain('fetch failed')
    expect(exitCode).toBe(1)
  })

  // #5108: the upstream line. It is the only check that exercises the upstream,
  // so a wrong or revoked key is named here instead of after a buyer has paid.
  it('skips the upstream line when UPSTREAM_CHECK_PATH is unset, and reaches no upstream', async () => {
    const { env } = workspace()
    const probe = probeFetch({ status: 200 })
    const { lines, exitCode } = await run(env, { fetch: probe.fetch })

    expect(line(lines, 'upstream')).toMatchObject({ status: 'skipped', reason: 'UPSTREAM_CHECK_PATH is not set' })
    expect(probe.seen.map((request) => request.url)).toEqual([`${HAVEN_URL}/merchant/sales`])
    expect(exitCode).toBe(0)
  })

  it('sends one authenticated GET to the configured path joined onto UPSTREAM_BASE_URL, and prints ok', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const probe = probeFetch({ status: 200 })
    const { lines, exitCode } = await run(env, { fetch: probe.fetch })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'ok',
      reason: `GET ${CHECK_PATH} at api.example.com answered 200`,
    })
    const upstream = probe.seen.find((request) => request.url.endsWith(CHECK_PATH))!
    expect(upstream).toMatchObject({
      url: `https://api.example.com${CHECK_PATH}`,
      method: 'GET',
      body: undefined,
      authorization: `Bearer ${UPSTREAM_KEY}`,
    })
    expect(exitCode).toBe(0)
  })

  it('a refused upstream key (401) fails naming the key, never the response body', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { lines, printed, exitCode } = await run(env, {
      fetch: probeFetch({ status: 401, body: { error: UPSTREAM_BODY_SECRET } }).fetch,
    })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'fail',
      reason: 'the upstream at api.example.com refused the key (401)',
    })
    expect(printed.join('\n')).not.toContain(UPSTREAM_BODY_SECRET)
    expect(exitCode).toBe(1)
  })

  it('a 402 fails too, and says the upstream asked for payment rather than refusing the key (#5154)', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { lines, exitCode } = await run(env, { fetch: probeFetch({ status: 402 }).fetch })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'fail',
      reason: 'the upstream at api.example.com asked for payment (402)',
    })
    expect(exitCode).toBe(1)
  })

  it('a 5xx fails with the status', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { lines, exitCode } = await run(env, { fetch: probeFetch({ status: 503 }).fetch })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'fail',
      reason: 'the upstream at api.example.com answered 503',
    })
    expect(exitCode).toBe(1)
  })

  it('a 404 fails naming the path, because the path is not the cheap endpoint', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { lines, exitCode } = await run(env, { fetch: probeFetch({ status: 404 }).fetch })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'fail',
      reason: `the upstream at api.example.com answered 404 to GET ${CHECK_PATH}; check UPSTREAM_CHECK_PATH`,
    })
    expect(exitCode).toBe(1)
  })

  it('an unreachable upstream fails naming the host only, never the URL', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { lines, printed, exitCode } = await run(env, {
      fetch: (async () => {
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch,
    })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'fail',
      reason: `the upstream at api.example.com did not answer (TypeError); check that UPSTREAM_BASE_URL is reachable from this machine and answers ${CHECK_PATH} within 10 s`,
    })
    expect(printed.join('\n')).not.toContain('fetch failed')
    expect(exitCode).toBe(1)
  })

  it('with UPSTREAM_AUTH=none no key is sent, and an auth_refused status reads as a refused call without a key', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH, UPSTREAM_AUTH: 'none', UPSTREAM_API_KEY: undefined })
    const probe = probeFetch({ status: 401 })
    const { lines, exitCode } = await run(env, { fetch: probe.fetch })

    expect(line(lines, 'upstream')).toMatchObject({
      status: 'fail',
      reason: 'the upstream at api.example.com refused a call without a key (401)',
    })
    const upstream = probe.seen.find((request) => request.url.endsWith(CHECK_PATH))!
    expect(upstream.authorization).toBeUndefined()
    expect(exitCode).toBe(1)
  })

  it('never prints the upstream key or the response body', async () => {
    const { env } = workspace({ UPSTREAM_CHECK_PATH: CHECK_PATH })
    const { printed } = await run(env, {
      fetch: probeFetch({ status: 200, body: { models: [UPSTREAM_BODY_SECRET] } }).fetch,
    })
    const text = printed.join('\n')
    expect(text).not.toContain(UPSTREAM_KEY)
    expect(text).not.toContain(UPSTREAM_BODY_SECRET)
  })

  it('a malformed Coinbase secret fails locally, with no network call', async () => {
    const { env } = workspace({ CDP_API_KEY_SECRET: 'not-a-key' })
    const fetchSpy = vi.fn(async () => {
      throw new Error('check must not reach the network for a malformed secret')
    })
    vi.stubGlobal('fetch', fetchSpy)

    const { lines, exitCode } = await run(env, {
      // The real factory: the throw comes from JWT signing inside getSupported.
      createFacilitator: (credentials) => createCdpFacilitator(credentials, { timeoutMs: 5_000 }),
    })

    expect(line(lines, 'coinbase key')).toMatchObject({
      status: 'fail',
      reason: 'CDP_API_KEY_SECRET cannot sign a request (not a usable Ed25519 or EC key)',
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(line(lines, 'rpc').status).toBe('ok')
    expect(exitCode).toBe(1)
  })

  // #5060: the cold run's input — 64 random bytes, base64, and an invented key
  // id. It passes the SDK's format check and fails while the JWT is signed, so
  // the line must say the key cannot sign, not that the facilitator did not
  // answer. No request is ever sent.
  it('a well-formed but unusable Coinbase secret fails locally as "cannot sign", with no network call', async () => {
    const randomSecret = randomBytes(64).toString('base64')
    const { env } = workspace({ CDP_API_KEY_ID: 'organizations/invented/apiKeys/invented', CDP_API_KEY_SECRET: randomSecret })
    const fetchSpy = vi.fn(async () => {
      throw new Error('check must not reach the network for a secret that cannot sign')
    })
    vi.stubGlobal('fetch', fetchSpy)

    const { lines, printed, exitCode } = await run(env, {
      createFacilitator: (credentials) => createCdpFacilitator(credentials, { timeoutMs: 5_000 }),
    })

    expect(line(lines, 'coinbase key')).toMatchObject({
      status: 'fail',
      reason: 'CDP_API_KEY_SECRET cannot sign a request (not a usable Ed25519 or EC key)',
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(printed.join('\n')).not.toContain(randomSecret)
    expect(exitCode).toBe(1)
  })

  it('a facilitator that cannot be reached prints "did not answer", never the message', async () => {
    const { env } = workspace()
    const { lines, printed, exitCode } = await run(env, {
      createFacilitator: async () =>
        facilitator({
          getSupported: async () => {
            throw new TypeError('fetch failed')
          },
        }),
    })

    expect(line(lines, 'coinbase key')).toMatchObject({
      status: 'fail',
      reason: 'the facilitator did not answer (TypeError); check that this machine can reach api.cdp.coinbase.com over HTTPS',
    })
    expect(printed.join('\n')).not.toContain('fetch failed')
    expect(exitCode).toBe(1)
  })

  it('a Coinbase key the facilitator refuses fails with the status, never the message', async () => {
    const { env } = workspace()
    const { lines, printed, exitCode } = await run(env, {
      createFacilitator: async () =>
        facilitator({
          getSupported: async () => {
            throw new Error('Facilitator getSupported failed (401): Unauthorized')
          },
        }),
    })

    expect(line(lines, 'coinbase key')).toMatchObject({
      status: 'fail',
      reason: 'the facilitator refused the key (401)',
    })
    expect(printed.join('\n')).not.toContain('Unauthorized')
    expect(exitCode).toBe(1)
  })

  it('a facilitator that does not list exact on the configured network fails', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, {
      createFacilitator: async () =>
        facilitator({
          getSupported: async () => ({
            kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:8453' }],
            extensions: [],
            signers: {},
          }),
        }),
    })

    expect(line(lines, 'coinbase key')).toMatchObject({
      status: 'fail',
      reason: 'the facilitator does not list exact on eip155:84532',
    })
    expect(exitCode).toBe(1)
  })

  it('a facilitator client without getSupported reports not verified, not ok', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, {
      createFacilitator: async () => ({ verify: facilitator().verify, settle: facilitator().settle }),
    })

    expect(line(lines, 'coinbase key').status).toBe('not verified')
    expect(line(lines, 'coinbase key').reason).toContain('no getSupported')
    expect(exitCode).toBe(0)
  })

  it('a Sales key answered 401 fails', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, { fetch: salesFetch(401, { error_code: 'invalid_key' }).fetch })

    expect(line(lines, 'sales key')).toMatchObject({
      status: 'fail',
      reason: 'the key is missing, wrong or revoked, or its account is no longer a merchant account',
    })
    expect(line(lines, 'store').status).toBe('ok')
    expect(exitCode).toBe(1)
  })

  it('Sales off for the account (403) fails', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, {
      fetch: salesFetch(403, { error_code: 'MERCHANT_SERVICES_OFF' }).fetch,
    })

    expect(line(lines, 'sales key')).toMatchObject({ status: 'fail', reason: 'Sales is off for the account' })
    expect(exitCode).toBe(1)
  })

  it('a 400 without Haven\'s error_code means HAVEN_SALES_URL is not Haven\'s API origin', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, { fetch: salesFetch(400, { message: 'nope' }).fetch })

    expect(line(lines, 'sales key')).toMatchObject({
      status: 'fail',
      reason: "HAVEN_SALES_URL is not Haven's API origin (400 without Haven's error_code)",
    })
    expect(exitCode).toBe(1)
  })

  it('a 404 or an HTML answer means HAVEN_SALES_URL is not Haven\'s API origin', async () => {
    const { env } = workspace()
    const notFound = await run(env, { fetch: salesFetch(404, {}).fetch })
    expect(line(notFound.lines, 'sales key').status).toBe('fail')
    expect(line(notFound.lines, 'sales key').reason).toContain("not Haven's API origin")

    const html = (async () =>
      new Response('<html>nope</html>', { status: 400, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    const htmlRun = await run(env, { fetch: html })
    expect(line(htmlRun.lines, 'sales key').status).toBe('fail')
    expect(line(htmlRun.lines, 'sales key').reason).toContain("not Haven's API origin")
  })

  it('a 400 with invalid_record is an accepted key: the handler refused the empty body', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, { fetch: salesFetch(400, { error_code: 'invalid_record' }).fetch })

    expect(line(lines, 'sales key')).toMatchObject({ status: 'ok', reason: 'the key was accepted' })
    expect(exitCode).toBe(0)
  })

  it('a 429 is reported as not verified (rate limited), not as a failure', async () => {
    const { env } = workspace()
    const { lines, exitCode } = await run(env, { fetch: salesFetch(429, {}).fetch })

    expect(line(lines, 'sales key')).toMatchObject({ status: 'not verified', reason: 'rate limited' })
    expect(exitCode).toBe(0)
  })

  it('skips the Sales key and the outbox when HAVEN_MERCHANT_KEY is unset', async () => {
    const { env } = workspace({ HAVEN_MERCHANT_KEY: undefined })
    const { lines, exitCode } = await run(env)

    expect(line(lines, 'sales key')).toMatchObject({
      status: 'skipped',
      reason: 'HAVEN_MERCHANT_KEY is not set',
    })
    expect(line(lines, 'outbox')).toMatchObject({ status: 'skipped', reason: 'HAVEN_MERCHANT_KEY is not set' })
    expect(exitCode).toBe(0)
  })

  it('a store held by another process fails with the one-process rule', async () => {
    const { env } = workspace()
    const held = openSqliteConsumedPaymentStore(env.PAYMENTS_DB!, { takeoverAfterMs: 1 })
    try {
      const { lines, exitCode } = await run(env)
      expect(line(lines, 'store')).toMatchObject({
        status: 'fail',
        reason: 'in use by a running proxy; stop it first',
      })
      expect(line(lines, 'settings').status).toBe('ok')
      expect(line(lines, 'rpc').status).toBe('ok')
      expect(exitCode).toBe(1)
    } finally {
      held.close()
    }
  })

  it('a store file it can lock reports ok, and the outbox depth is read without replaying it', async () => {
    const { dir, env } = workspace()
    const store = openSqliteConsumedPaymentStore(env.PAYMENTS_DB!, { takeoverAfterMs: 1 })
    store.close()

    const outboxPath = join(dir, 'sales-outbox.jsonl')
    writeFileSync(
      outboxPath,
      `${JSON.stringify({
        id: 'a1',
        key: 'k1',
        record: { tx_hash: `0x${'1'.repeat(64)}`, merchant_reference: 'sale_1', product_id: 'lookup' },
        attempts: 0,
        queued_at: '2026-11-20T10:00:00.000Z',
        last_status: 503,
        last_code: null,
      })}\n`,
    )

    const before = readFileSync(outboxPath)
    const { lines, exitCode } = await run(env)
    expect(line(lines, 'store')).toMatchObject({
      status: 'ok',
      reason: `the file at ${env.PAYMENTS_DB} can take the exclusive lock`,
    })
    expect(line(lines, 'outbox')).toMatchObject({ status: 'ok', reason: `1 record waiting at ${outboxPath}` })
    expect(exitCode).toBe(0)
    // #5128: the age check lives in the replay, so opening the outbox to read
    // its depth leaves the file byte-identical.
    expect(readFileSync(outboxPath)).toEqual(before)
  })

  it('a PAYMENTS_DB directory that does not exist fails the store and the outbox', async () => {
    const { dir, env } = workspace({ PAYMENTS_DB: join(tmpdir(), 'check-no-such-dir-5008', 'payments.sqlite') })
    void dir
    const { lines, exitCode } = await run(env)

    expect(line(lines, 'store').status).toBe('fail')
    expect(line(lines, 'store').reason).toContain('does not exist')
    expect(line(lines, 'outbox').status).toBe('fail')
    expect(exitCode).toBe(1)
  })

  // #5153: a line that fails on a network or driver error keeps the error's
  // class and adds a sentence the kit wrote. The error's message is never printed.
  describe('a sentence the kit wrote after the error class (#5153)', () => {
    it('a Coinbase client that cannot be built says to check the key id and secret', async () => {
      const { env } = workspace()
      const { lines, printed } = await run(env, {
        createFacilitator: async () => {
          throw new TypeError('DRIVER-MESSAGE-5153')
        },
      })
      expect(line(lines, 'coinbase key')).toMatchObject({
        status: 'fail',
        reason:
          'the Coinbase client could not be built (TypeError); check CDP_API_KEY_ID and CDP_API_KEY_SECRET against the key in the Coinbase Developer Platform',
      })
      expect(printed.join('\n')).not.toContain('DRIVER-MESSAGE-5153')
    })

    it('a signing dry run that fails with another error says to paste the secret again', async () => {
      const { env } = workspace()
      const { lines, printed } = await run(env, {
        preflight: async () => {
          throw new RangeError('DRIVER-MESSAGE-5153')
        },
      })
      expect(line(lines, 'coinbase key')).toMatchObject({
        status: 'fail',
        reason:
          'CDP_API_KEY_SECRET cannot sign a request (RangeError); paste the secret again from the Coinbase Developer Platform, whole',
      })
      expect(printed.join('\n')).not.toContain('DRIVER-MESSAGE-5153')
    })

    it('a Haven that does not answer says to check HAVEN_SALES_URL and reachability', async () => {
      const { env } = workspace()
      const { lines, printed } = await run(env, {
        fetch: (async () => {
          throw new TypeError('DRIVER-MESSAGE-5153')
        }) as unknown as typeof fetch,
      })
      expect(line(lines, 'sales key')).toMatchObject({
        status: 'fail',
        reason:
          "Haven at api.haven.example did not answer (TypeError); check that HAVEN_SALES_URL is Haven's API origin and that this machine can reach it over HTTPS",
      })
      expect(printed.join('\n')).not.toContain('DRIVER-MESSAGE-5153')
    })

    it('a store file that is not a payments store says so', async () => {
      const { dir, env } = workspace()
      writeFileSync(join(dir, 'payments.sqlite'), 'not a database, and long enough to be read as a header '.repeat(4))
      const { lines } = await run(env)
      expect(line(lines, 'store').status).toBe('fail')
      expect(line(lines, 'store').reason).toMatch(
        /^the file at .*payments\.sqlite could not be opened \([A-Za-z]+\); it may not be a payments store, or this user may not be allowed to read and write it$/,
      )
    })

    it('an outbox path that is a directory is not reported as an empty outbox', async () => {
      const { dir, env } = workspace()
      const outboxDir = join(dir, 'outbox-is-a-directory')
      mkdirSync(outboxDir)
      const { lines } = await run({ ...env, SALES_OUTBOX: outboxDir })
      expect(line(lines, 'outbox')).toMatchObject({ status: 'fail', reason: `${outboxDir} is not a file` })
    })

    it.skipIf(process.getuid?.() === 0)('an outbox this user cannot read says it may be damaged or unreadable', async () => {
      const { dir, env } = workspace()
      const outbox = join(dir, 'sales-outbox.jsonl')
      writeFileSync(outbox, '')
      chmodSync(outbox, 0o000)
      try {
        const { lines } = await run({ ...env, SALES_OUTBOX: outbox })
        expect(line(lines, 'outbox')).toMatchObject({
          status: 'fail',
          reason: `the file at ${outbox} could not be read (Error); it may be damaged, or this user may not be allowed to read it`,
        })
      } finally {
        chmodSync(outbox, 0o600)
      }
    })
  })

  it('refuses an argument it does not take, with exit 2', async () => {
    const { env } = workspace()
    const printed: string[] = []
    const code = await runCheckCommand(['--nope'], env, { ...deps(), print: (line) => printed.push(line) })
    expect(code).toBe(2)
    expect(printed).toHaveLength(0)
  })

  describe('check --products (#5156)', () => {
    /** Every network and chain dependency throws: `--products` must not reach one. */
    const unreachable: CheckDeps = {
      readChainId: async () => {
        throw new Error('rpc called')
      },
      createFacilitator: async () => {
        throw new Error('facilitator built')
      },
      preflight: () => {
        throw new Error('preflight called')
      },
      fetch: async () => {
        throw new Error('fetch called')
      },
    }

    it('prints only the settings and products lines and exits 0, beside a proxy that holds the store, with no network call', async () => {
      const { env } = workspace()
      const held = openSqliteConsumedPaymentStore(env.PAYMENTS_DB!, { takeoverAfterMs: 1 })
      const globalFetch = vi.spyOn(globalThis, 'fetch')
      try {
        const printed: string[] = []
        const code = await runCheckCommand(['--products'], env, { ...unreachable, print: (line) => printed.push(line) })
        expect(printed).toEqual(['settings: ok', 'products: ok (2 products: lookup, chat)'])
        expect(code).toBe(0)
        expect(globalFetch).not.toHaveBeenCalled()
      } finally {
        globalFetch.mockRestore()
        held.close()
      }
    })

    it('exits 1 when the edited products file is refused, with the problems under the line', async () => {
      const { env } = workspace()
      writeFileSync(env.PRODUCTS_FILE!, JSON.stringify({ version: 1, products: [{ id: 'lookup', route: 'GET /v1/lookup', price: '0', description: 'One lookup.' }] }))
      const printed: string[] = []
      const code = await runCheckCommand(['--products'], env, { ...unreachable, print: (line) => printed.push(line) })
      expect(code).toBe(1)
      expect(printed[0]).toBe('settings: ok')
      expect(printed[1]).toBe('products: fail (1 problem)')
      expect(printed[2]).toMatch(/^ {2}product "lookup": "price"/)
    })

    it('makes the same refusals startup makes when the settings are valid: a free route on an unconfigured upstream', async () => {
      const { env } = workspace()
      writeFileSync(
        env.PRODUCTS_FILE!,
        JSON.stringify({
          version: 1,
          products: [{ id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }],
          free_routes: [{ route: 'GET /v1/status', rate_per_minute: 10, upstream: 'nowhere' }],
        }),
      )
      const printed: string[] = []
      const code = await runCheckCommand(['--products'], env, { ...unreachable, print: (line) => printed.push(line) })
      expect(code).toBe(1)
      expect(printed[1]).toMatch(/^products: fail/)
      expect(printed.slice(2).join("\n")).toMatch(/nowhere/)
    })

    it('exits 1 on invalid settings, and still judges the products file', async () => {
      const { env } = workspace({ PAY_TO: undefined })
      const printed: string[] = []
      const code = await runCheckCommand(['--products'], env, { ...unreachable, print: (line) => printed.push(line) })
      expect(code).toBe(1)
      expect(printed).toEqual(['settings: fail (1 problem)', '  PAY_TO is required', 'products: ok (2 products: lookup, chat)'])
    })

    it('refuses --products with another argument, with exit 2', async () => {
      const { env } = workspace()
      const printed: string[] = []
      const code = await runCheckCommand(['--products', '--nope'], env, { ...unreachable, print: (line) => printed.push(line) })
      expect(code).toBe(2)
      expect(printed).toHaveLength(0)
    })
  })

  it('prints the details of a failing check under its line', async () => {
    const { env } = workspace({ NETWORK: undefined, PAY_TO: undefined })
    const printed: string[] = []
    const code = await runCheckCommand([], env, { ...deps(), print: (line) => printed.push(line) })

    expect(code).toBe(1)
    expect(printed[0]).toBe('settings: fail (2 problems)')
    expect(printed[1]).toBe('  NETWORK is required')
    expect(printed[2]).toBe('  PAY_TO is required')
    expect(printed).toContain('rpc: skipped (settings invalid)')
  })

  it('formats a line with and without a reason', () => {
    expect(formatCheckLine({ name: 'settings', status: 'ok', reason: '' })).toBe('settings: ok')
    expect(formatCheckLine({ name: 'rpc', status: 'fail', reason: 'wrong chain' })).toBe('rpc: fail (wrong chain)')
  })

  it('never prints a secret in any failing case either', async () => {
    const { env } = workspace({ NETWORK: undefined })
    const { printed } = await run(env)
    const text = printed.join('\n')
    for (const secret of [UPSTREAM_KEY, CDP_SECRET, SALES_KEY, RPC_PATH_SECRET]) {
      expect(text).not.toContain(secret)
    }
  })
})
