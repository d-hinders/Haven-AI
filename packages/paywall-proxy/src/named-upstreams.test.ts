/**
 * Named upstreams (#5126, docs/architecture/12-merchant-kit.md §3, §7, §12):
 * one proxy, products on different upstream APIs. Each test is named for the
 * acceptance criterion it proves; the first block pins today's single-upstream
 * forward so it must pass before and after the change.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CdpFacilitator } from '@haven_ai/merchant-payments'
import { runChecks, formatCheckLine } from './check.js'
import { ConfigError, loadConfig, secretValues, upstreamFor } from './config.js'
import { buildDiscoveryDocument, DISCOVERY_PATH } from './discovery.js'
import { createLogger } from './log.js'
import { startupUpstreamFields, startProxy } from './main.js'
import { loadProductsFile, parseProducts, ProductsFileError } from './products.js'
import { runReportSaleCommand } from './report-sale.js'
import {
  CDP_SECRET,
  CHAT_PATH,
  CHAT_PRODUCT,
  PAY_TO,
  PLAIN_PRODUCT,
  UPSTREAM_KEY,
  chatRequest,
  newBuyer,
  startHarness,
  startUpstream,
  type Harness,
  type MockUpstream,
  type ProductFixture,
} from './test-harness.js'

let h: Harness
const extra: MockUpstream[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.stop()
  for (const u of extra.splice(0)) await u.close()
})

const SEARCH_KEY = 'sk-search-SECRET-0123456789'
const FILES_KEY = 'sk-files-SECRET-9876543210'
const LOOKUP_PATH = '/v1/lookup'

const BASE_ENV: Record<string, string> = {
  NETWORK: 'eip155:84532',
  PAY_TO,
  OPERATOR_NAME: 'Test operator',
  PRODUCTS_FILE: '/tmp/products.json',
  PAYMENTS_DB: '/tmp/payments.sqlite',
  CDP_API_KEY_ID: 'id',
  CDP_API_KEY_SECRET: CDP_SECRET,
  RPC_URL: 'http://127.0.0.1:1',
}
const SINGLE = { UPSTREAM_BASE_URL: 'https://api.one.example/v1', UPSTREAM_API_KEY: UPSTREAM_KEY }

function problemsOf(env: Record<string, string | undefined>): readonly string[] {
  try {
    loadConfig({ ...BASE_ENV, ...env })
  } catch (err) {
    if (err instanceof ConfigError) return err.problems
    throw err
  }
  return []
}

async function paidGet(buyer = newBuyer(), headers: Record<string, string> = {}, query = '') {
  const paid = await buyer.pay(h, LOOKUP_PATH, { method: 'GET' })
  return fetch(`${h.base}${LOOKUP_PATH}${query}`, { method: 'GET', headers: { 'payment-signature': paid.header, ...headers } })
}
async function paidChat(model: string, headers: Record<string, string> = {}) {
  const body = JSON.stringify({ model, messages: [], max_tokens: 10 })
  const buyer = newBuyer()
  const paid = await buyer.pay(h, CHAT_PATH, chatRequest({}, body))
  return fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header, ...headers }, body))
}

describe('with UPSTREAMS unset (characterization, passes before and after #5126)', () => {
  it('forwards every product to the one upstream with Authorization: Bearer <key>', async () => {
    h = await startHarness({ products: [CHAT_PRODUCT, PLAIN_PRODUCT] })
    const res = await paidGet()
    expect(res.status).toBe(200)
    expect(h.upstream.seen).toHaveLength(1)
    const seen = h.upstream.seen[0]!
    expect(seen.url).toBe(LOOKUP_PATH)
    expect(seen.headers.host).toBe(new URL(h.upstream.url).host)
    expect(seen.headers.authorization).toBe(`Bearer ${UPSTREAM_KEY}`)
    expect((await paidChat('openai/gpt-6-sol')).status).toBe(200)
    expect(h.upstream.seen[1]!.headers.authorization).toBe(`Bearer ${UPSTREAM_KEY}`)
  })

  it('startup line and secret list are as they were: upstream_auth only, the one key first', async () => {
    h = await startHarness()
    const started = h.logs.find((l) => l.event === 'started')!
    expect(started.upstream_auth).toBe('key')
    expect(started).not.toHaveProperty('upstreams')
    expect(secretValues(loadConfig(h.env))).toEqual([UPSTREAM_KEY, CDP_SECRET])
  })
})

describe('forwarding to the product\'s own upstream', () => {
  const searchProduct: ProductFixture = { ...CHAT_PRODUCT, upstream: 'search' }
  const filesProduct: ProductFixture = { ...PLAIN_PRODUCT, upstream: 'files' }

  async function twoNamed(): Promise<MockUpstream> {
    const files = await startUpstream({ body: '{"files":true}' })
    extra.push(files)
    h = await startHarness({
      products: [searchProduct, filesProduct],
      second: { name: 'search', key: SEARCH_KEY },
      env: {
        UPSTREAMS: 'search,files',
        UPSTREAM_BASE_URL: undefined,
        UPSTREAM_API_KEY: undefined,
        UPSTREAM_SEARCH_AUTH_HEADER: 'x-api-key',
        UPSTREAM_SEARCH_AUTH_SCHEME: '',
        UPSTREAM_FILES_BASE_URL: `${files.url}/base`,
        UPSTREAM_FILES_API_KEY: FILES_KEY,
      },
    })
    return files
  }

  it('sends each product to its own host with its own header name, scheme and key, and neither request carries the other\'s key', async () => {
    const files = await twoNamed()
    const search = h.second!
    expect((await paidChat('openai/gpt-6-sol', { 'x-api-key': 'buyer-key', authorization: 'Bearer buyer-token' })).status).toBe(200)
    expect((await paidGet(newBuyer(), { authorization: 'Bearer buyer-token' }, '?upstream=search')).status).toBe(200)

    expect(search.seen).toHaveLength(1)
    expect(files.seen).toHaveLength(1)
    expect(h.upstream.seen).toHaveLength(0)
    const s = search.seen[0]!
    const f = files.seen[0]!
    expect(s.headers.host).toBe(new URL(search.url).host)
    expect(s.headers['x-api-key']).toBe(SEARCH_KEY)
    expect(s.headers.authorization).toBeUndefined()
    expect(f.headers.host).toBe(new URL(files.url).host)
    expect(f.headers.authorization).toBe(`Bearer ${FILES_KEY}`)
    expect(f.headers['x-api-key']).toBeUndefined()
    expect(f.url).toBe('/base/v1/lookup?upstream=search')
    expect(JSON.stringify(s.headers)).not.toContain(FILES_KEY)
    expect(JSON.stringify(f.headers)).not.toContain(SEARCH_KEY)
    expect(JSON.stringify([s, f])).not.toContain('buyer-key')
    expect(JSON.stringify([s, f])).not.toContain('buyer-token')
  })

  it('startup line carries the names and no auth for an unconfigured default', async () => {
    await twoNamed()
    const started = h.logs.find((l) => l.event === 'started')!
    expect(started.upstreams).toEqual(['search', 'files'])
    expect(started).not.toHaveProperty('upstream_auth')
    expect(JSON.stringify(started)).not.toContain(SEARCH_KEY)
    expect(JSON.stringify(started)).not.toContain(FILES_KEY)
  })

  it('two products on one route with different models and different upstreams each reach their own', async () => {
    const b = { ...CHAT_PRODUCT, id: 'chat-b', model: 'model-b', upstream: 'search' }
    const a = { ...CHAT_PRODUCT, id: 'chat-a', model: 'model-a' } // default upstream
    h = await startHarness({ products: [a, b], second: { name: 'search', key: SEARCH_KEY } })
    expect((await paidChat('model-b')).status).toBe(200)
    expect(h.second!.seen).toHaveLength(1)
    expect(h.upstream.seen).toHaveLength(0)
    expect(h.second!.seen[0]!.headers.authorization).toBe(`Bearer ${SEARCH_KEY}`)
    expect((await paidChat('model-a')).status).toBe(200)
    expect(h.upstream.seen).toHaveLength(1)
    expect(h.upstream.seen[0]!.headers.authorization).toBe(`Bearer ${UPSTREAM_KEY}`)
    expect(h.second!.seen).toHaveLength(1)
  })

  it('the discovery document names no upstream and no upstream host', async () => {
    await twoNamed()
    const res = await fetch(`${h.base}${DISCOVERY_PATH}`)
    const text = await res.text()
    for (const forbidden of ['search', 'files', new URL(h.second!.url).host, h.second!.url, SEARCH_KEY, FILES_KEY]) {
      expect(text).not.toContain(forbidden)
    }
    const config = loadConfig(h.env)
    expect(JSON.stringify(buildDiscoveryDocument({ config, products: loadProductsFile(h.env.PRODUCTS_FILE!) }))).not.toContain('"upstream"')
  })

  it('upstreamFor fails closed rather than falling back to default', () => {
    const config = loadConfig({ ...BASE_ENV, ...SINGLE })
    expect(() => upstreamFor(config, { upstream: 'search' })).toThrow(/not configured/)
    expect(upstreamFor(config, {}).apiKey).toBe(UPSTREAM_KEY)
  })
})

describe('settings', () => {
  const named = { UPSTREAMS: 'search', UPSTREAM_SEARCH_BASE_URL: 'https://api.two.example', UPSTREAM_SEARCH_API_KEY: SEARCH_KEY }

  it('loads default plus named upstreams, each with its own settings and the shared defaults', () => {
    const config = loadConfig({ ...BASE_ENV, ...SINGLE, ...named, UPSTREAM_SEARCH_CHECK_PATH: '/ping' })
    expect(Object.keys(config.upstreams)).toEqual(['default', 'search'])
    expect(config.upstreams.search).toMatchObject({ authHeader: 'Authorization', authScheme: 'Bearer', auth: 'key', checkPath: '/ping' })
    expect(config.upstreams.search!.baseUrl.host).toBe('api.two.example')
    expect(config.upstream).toBe(config.upstreams.default)
  })

  it('does not require the default upstream when UPSTREAMS is set, and its alias then throws', () => {
    const config = loadConfig({ ...BASE_ENV, ...named })
    expect(Object.keys(config.upstreams)).toEqual(['search'])
    expect(() => config.upstream).toThrow(/not configured/)
    expect({ ...config }).not.toHaveProperty('upstream')
  })

  it('still requires the default upstream exactly as before when UPSTREAMS is unset', () => {
    expect(problemsOf({})).toEqual(['UPSTREAM_API_KEY is required', 'UPSTREAM_BASE_URL is required'])
  })

  it.each([
    ['UPSTREAM_API_KEY', { UPSTREAM_API_KEY: 'k' }],
    ['UPSTREAM_AUTH_HEADER', { UPSTREAM_AUTH_HEADER: 'x-api-key' }],
    ['UPSTREAM_AUTH_SCHEME', { UPSTREAM_AUTH_SCHEME: '' }],
    ['UPSTREAM_AUTH', { UPSTREAM_AUTH: 'none' }],
    ['UPSTREAM_CHECK_PATH', { UPSTREAM_CHECK_PATH: '/ping' }],
  ])('refuses %s without UPSTREAM_BASE_URL when UPSTREAMS is set', (variable, env) => {
    const problems = problemsOf({ ...named, ...env })
    expect(problems.some((p) => p.startsWith(`${variable} is set without UPSTREAM_BASE_URL`))).toBe(true)
  })

  it.each([
    ['an upper-case name', 'Search', /UPSTREAMS name "Search"/],
    ['a name starting with a digit', '1search', /UPSTREAMS name "1search"/],
    ['a hyphen', 'my-api', /UPSTREAMS name "my-api"/],
    ['default', 'default', /UPSTREAMS must not name "default"/],
    ['a duplicate', 'search,search', /UPSTREAMS names "search" twice/],
    ['an empty name', 'search,', /UPSTREAMS must not contain an empty name/],
  ])('refuses %s in UPSTREAMS, naming the variable', (_why, value, pattern) => {
    expect(problemsOf({ ...SINGLE, ...named, UPSTREAMS: value }).join('\n')).toMatch(pattern)
  })

  it('refuses a named upstream with no base URL, naming its variable', () => {
    const { UPSTREAM_SEARCH_BASE_URL: _omit, ...rest } = named
    expect(problemsOf({ ...SINGLE, ...rest })).toContain('UPSTREAM_SEARCH_BASE_URL is required')
  })

  it('refuses a named base URL with credentials, naming its variable, and never echoing the value', () => {
    const problems = problemsOf({ ...SINGLE, ...named, UPSTREAM_SEARCH_BASE_URL: 'https://user:pass-SECRET@api.two.example' })
    expect(problems).toContain('UPSTREAM_SEARCH_BASE_URL must not carry credentials; use UPSTREAM_SEARCH_API_KEY')
    expect(problems.join('\n')).not.toContain('pass-SECRET')
  })

  it('applies the unprefixed refusals to a named upstream under its own names', () => {
    const problems = problemsOf({ ...SINGLE, UPSTREAMS: 'search', UPSTREAM_SEARCH_BASE_URL: 'https://x.example', UPSTREAM_SEARCH_AUTH: 'none', UPSTREAM_SEARCH_API_KEY: 'k', UPSTREAM_SEARCH_CHECK_PATH: 'ping' })
    expect(problems).toEqual(
      expect.arrayContaining([
        'UPSTREAM_SEARCH_API_KEY must not be set with UPSTREAM_SEARCH_AUTH=none',
        'UPSTREAM_SEARCH_CHECK_PATH must start with "/" (it is joined onto UPSTREAM_SEARCH_BASE_URL)',
      ]),
    )
    expect(problemsOf({ ...SINGLE, ...named, UPSTREAM_SEARCH_AUTH: 'maybe' })).toContain('UPSTREAM_SEARCH_AUTH must be "none" when set; unset sends UPSTREAM_SEARCH_API_KEY')
  })

  it('puts every named key in the redaction list, after the existing ones, and the redactor removes it', () => {
    const config = loadConfig({ ...BASE_ENV, ...SINGLE, ...named })
    expect(secretValues(config)).toEqual([UPSTREAM_KEY, CDP_SECRET, SEARCH_KEY])
    const lines: string[] = []
    createLogger(secretValues(config), (l) => lines.push(l))('upstream_error', { error: `refused ${SEARCH_KEY}` })
    expect(lines[0]).not.toContain(SEARCH_KEY)
    expect(lines[0]).toContain('[redacted]')
    expect(startupUpstreamFields(config)).toEqual({ upstream_auth: 'key', upstreams: ['search'] })
  })
})

describe('a product naming an upstream nobody configured', () => {
  const unknown: ProductFixture = { ...PLAIN_PRODUCT, id: 'lookup-x', route: 'GET /v1/ghost', upstream: 'ghost' }

  async function withUnknown(): Promise<void> {
    h = await startHarness()
    writeFileSync(join(h.dir, 'products.json'), JSON.stringify({ version: 1, products: [PLAIN_PRODUCT, unknown] }))
  }

  it('is refused by start, naming the product and the upstream', async () => {
    await withUnknown()
    // A store path nothing has opened yet, so its absence afterwards proves the refusal came first.
    const freshDb = join(h.dir, 'never-opened.sqlite')
    const err = await startProxy({ ...h.env, PAYMENTS_DB: freshDb }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProductsFileError)
    expect((err as ProductsFileError).problems).toEqual([expect.stringContaining('product "lookup-x"')])
    expect((err as ProductsFileError).problems[0]).toContain('upstream "ghost"')
    // Refused before the store is opened: no payments database was created.
    expect(existsSync(freshDb)).toBe(false)
  })

  it('is refused by check, as a products failure', async () => {
    await withUnknown()
    const { lines } = await runChecks(h.env, {
      readChainId: async () => 84532,
      preflight: async () => undefined,
      createFacilitator: async () => ({ getSupported: async () => ({ kinds: [] }) }) as unknown as CdpFacilitator,
    })
    const products = lines.find((l) => l.name === 'products')!
    expect(products.status).toBe('fail')
    expect(products.details!.join('\n')).toMatch(/product "lookup-x".*upstream "ghost"/)
  })

  it('is refused by report-sale', async () => {
    await withUnknown()
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args.join(' ')))
    expect(await runReportSaleCommand([`0x${'a'.repeat(64)}`], h.env)).toBe(1)
    expect(errors.join('\n')).toMatch(/product "lookup-x".*upstream "ghost"/s)
  })

  it('refuses a product that uses the default upstream when only named ones are configured', async () => {
    h = await startHarness({ second: { name: 'search', key: SEARCH_KEY } })
    writeFileSync(join(h.dir, 'products.json'), JSON.stringify({ version: 1, products: [PLAIN_PRODUCT, { ...CHAT_PRODUCT, upstream: 'search' }] }))
    const env = { ...h.env, UPSTREAM_BASE_URL: undefined, UPSTREAM_API_KEY: undefined }
    const err = await startProxy(env).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProductsFileError)
    expect((err as ProductsFileError).problems[0]).toMatch(/product "lookup".*default upstream/)
  })

  it('refuses a malformed upstream field in the products file', () => {
    const file = { version: 1, products: [{ id: 'a', route: 'GET /a', price: '1', description: 'd', upstream: 'Bad-Name' }] }
    expect(() => parseProducts(file)).toThrow(/product "a": "upstream" must be an upstream name/)
  })
})

describe('check with named upstreams', () => {
  const deps = {
    readChainId: async () => 84532,
    preflight: async () => undefined,
    createFacilitator: async () => ({ getSupported: async () => ({ kinds: [{ scheme: 'exact', network: 'eip155:84532' }] }) }) as unknown as CdpFacilitator,
  }

  it('prints `upstream` for the default and `upstream <name>` per named one, probing each with its own key', async () => {
    h = await startHarness({
      products: [PLAIN_PRODUCT],
      second: { name: 'search', key: SEARCH_KEY },
      env: { UPSTREAM_SEARCH_CHECK_PATH: '/ping', UPSTREAM_SEARCH_AUTH_HEADER: 'x-api-key', UPSTREAM_SEARCH_AUTH_SCHEME: '' },
    })
    const probes: { url: string; headers: Headers }[] = []
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      probes.push({ url: String(input), headers: new Headers(init?.headers) })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const { lines } = await runChecks(h.env, { ...deps, fetch: fetchImpl })
    const upstreamLines = lines.filter((l) => l.name.startsWith('upstream'))
    expect(upstreamLines.map(formatCheckLine)).toEqual([
      'upstream: skipped (UPSTREAM_CHECK_PATH is not set)',
      `upstream search: ok (GET /ping at ${new URL(h.second!.url).host} answered 200)`,
    ])
    expect(probes).toHaveLength(1)
    expect(probes[0]!.headers.get('x-api-key')).toBe(SEARCH_KEY)
  })

  it('names the prefixed variable in a named upstream\'s skipped and failing lines, and prints no key', async () => {
    h = await startHarness({ products: [PLAIN_PRODUCT], second: { name: 'search', key: SEARCH_KEY } })
    const skipped = await runChecks(h.env, deps)
    expect(skipped.lines.map(formatCheckLine)).toContain('upstream search: skipped (UPSTREAM_SEARCH_CHECK_PATH is not set)')

    const withPath = { ...h.env, UPSTREAM_SEARCH_CHECK_PATH: '/ping' }
    const refused = await runChecks(withPath, { ...deps, fetch: (async () => new Response('', { status: 401 })) as unknown as typeof fetch })
    expect(refused.lines.find((l) => l.name === 'upstream search')).toMatchObject({ status: 'fail', reason: expect.stringContaining('refused the key (401)') })
    const odd = await runChecks(withPath, { ...deps, fetch: (async () => new Response('', { status: 302 })) as unknown as typeof fetch })
    expect(odd.lines.find((l) => l.name === 'upstream search')!.reason).toContain('check UPSTREAM_SEARCH_CHECK_PATH')
    expect(JSON.stringify([skipped.lines, refused.lines, odd.lines])).not.toContain(SEARCH_KEY)
  })
})
