/**
 * Haven's domain-proof file (#5263): two settings, one path, one line.
 *
 * The fixture is shared with the backend's `kit-domain-proof.test.ts`, which
 * passes the same bytes through Haven's own ownership check.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { formatCheckReport, runChecks } from './check.js'
import { ConfigError, loadConfig } from './config.js'
import { startHarness, type Harness } from './test-harness.js'

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../backend/src/modules/catalog/__tests__/fixtures/kit-domain-proof.json', import.meta.url)),
    'utf8',
  ),
) as { url: string; line: string; served_body: string; claim: { verifyToken: string; hostname: string } }

const PATH = new URL(fixture.url).pathname
const BOTH = { HAVEN_LISTING_PROOF_URL: fixture.url, HAVEN_LISTING_PROOF: fixture.line }
const UNKNOWN_PATH = `/.well-known/haven-verify-${'x'.repeat(48)}.txt`

let h: Harness | undefined
afterEach(async () => {
  await h?.stop()
  h = undefined
})

/** The problems `loadConfig` reports about these settings alone. */
function problems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env)
  } catch (err) {
    if (err instanceof ConfigError) return err.problems.filter((problem) => problem.includes('HAVEN_LISTING_PROOF'))
    throw err
  }
  return []
}

describe("serving Haven's domain-proof file (#5263)", () => {
  it('serves the bytes Haven accepts, as text, uncached, with no payment and no upstream or facilitator call', async () => {
    h = await startHarness({ env: BOTH })
    const res = await fetch(`${h.base}${PATH}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(fixture.served_body)
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('payment-required')).toBeNull()

    expect(await (await fetch(`${h.base}${PATH}?check=1`)).text()).toBe(fixture.served_body)

    const head = await fetch(`${h.base}${PATH}`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength(fixture.served_body)))
    expect(await head.text()).toBe('')

    expect(h.upstream.seen).toHaveLength(0)
    expect(h.facilitator.verifyCalls).toBe(0)
  })

  it('is not counted against the unpaid-call limit', async () => {
    h = await startHarness({ env: BOTH })
    for (let i = 0; i < 80; i += 1) expect((await fetch(`${h.base}${PATH}`)).status).toBe(200)
    expect((await fetch(`${h.base}/v1/lookup`)).status).toBe(402)
    await h.proxy.close()
    // Nor traced as unpaid traffic: the one challenge above is all the line counts.
    const traces = h.logs.filter((line) => line.event === 'unpaid_traffic')
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({ challenges: { lookup: 1 } })
    expect(traces[0]).not.toHaveProperty('unknown_route')
  })

  it('sits outside BASE_PATH', async () => {
    h = await startHarness({ env: { ...BOTH, BASE_PATH: '/api' } })
    expect((await fetch(`${h.base}${PATH}`)).status).toBe(200)
    expect((await fetch(`${h.base}/api${PATH}`)).status).toBe(404)
  })

  it('answers only its own path: another token, and another method, are handled as with the settings unset', async () => {
    const answers = async (env: Record<string, string>): Promise<unknown[]> => {
      const harness = await startHarness({ env })
      try {
        const out: unknown[] = []
        for (const [method, path] of [
          ['GET', UNKNOWN_PATH],
          ['GET', PATH.toUpperCase()],
          ['GET', `${PATH}/`],
          ['POST', PATH],
          ['OPTIONS', PATH],
        ] as const) {
          const res = await fetch(`${harness.base}${path}`, { method })
          out.push([method, res.status, (await res.text()).replaceAll(harness.base, '<origin>')])
        }
        return out
      } finally {
        await harness.stop()
      }
    }
    const unset = await answers({})
    expect(await answers(BOTH)).toEqual(unset)
    expect(unset[0]).toEqual(['GET', 404, expect.stringContaining('unknown_route')])
  })

  it('with neither setting, the path is an unknown route and the config carries nothing', async () => {
    h = await startHarness()
    expect((await fetch(`${h.base}${PATH}`)).status).toBe(404)
    expect(h.proxy.config.listingProof).toBeUndefined()
    expect(h.logs.find((line) => line.event === 'started')).not.toHaveProperty('listing_proof')
  })

  it('says in the started line that it is served, and puts neither value in a log line or in /healthz', async () => {
    h = await startHarness({ env: BOTH })
    await fetch(`${h.base}${PATH}`)
    const health = await (await fetch(`${h.base}/healthz`)).text()
    expect(h.logs.find((line) => line.event === 'started')).toMatchObject({ listing_proof: 'served' })
    for (const text of [JSON.stringify(h.logs), health]) {
      expect(text).not.toContain(fixture.claim.verifyToken)
      expect(text).not.toContain(fixture.line)
    }
  })

  it('PREVIEW=on starts with the settings, and a host that is not loopback is still refused', async () => {
    h = await startHarness({
      env: { ...BOTH, PREVIEW: 'on', PUBLIC_BASE_URL: 'http://localhost:8080', CDP_API_KEY_ID: undefined, CDP_API_KEY_SECRET: undefined },
    })
    expect((await fetch(`${h.base}${PATH}`)).status).toBe(200)
    const { port } = new URL(h.base)
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: PATH, headers: { host: fixture.claim.hostname } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(403)
  })
})

describe('the two settings (#5263)', () => {
  it('takes them as a paste leaves them, and matches PUBLIC_BASE_URL by host', () => {
    expect(problems({ HAVEN_LISTING_PROOF_URL: ` ${fixture.url}\n`, HAVEN_LISTING_PROOF: `${fixture.line}\r\n` })).toEqual([])
    expect(problems({ ...BOTH, PUBLIC_BASE_URL: `https://${fixture.claim.hostname.toUpperCase()}/` })).toEqual([])
    expect(problems({ HAVEN_LISTING_PROOF_URL: '  ', HAVEN_LISTING_PROOF: '' })).toEqual([])
    // Haven's id alphabet is wider than the UUIDs it uses today.
    expect(problems({ ...BOTH, HAVEN_LISTING_PROOF: fixture.line.replace(/v1\.[^.]+\./, 'v1.sub:01_A.b-2.') })).toEqual([])
  })

  it('one without the other is refused, naming both', () => {
    expect(problems({ HAVEN_LISTING_PROOF_URL: fixture.url })).toEqual([
      'HAVEN_LISTING_PROOF_URL is set without HAVEN_LISTING_PROOF: set both, copied from the same answer from Haven, or neither',
    ])
    expect(problems({ HAVEN_LISTING_PROOF: fixture.line })).toEqual([
      'HAVEN_LISTING_PROOF is set without HAVEN_LISTING_PROOF_URL: set both, copied from the same answer from Haven, or neither',
    ])
  })

  it('a proof for another host than PUBLIC_BASE_URL is refused', () => {
    const found = problems({ ...BOTH, PUBLIC_BASE_URL: 'https://api.example.com' })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('is for another host than PUBLIC_BASE_URL')
    expect(found[0]).not.toContain(fixture.claim.hostname)
  })

  const token = fixture.claim.verifyToken
  const origin = `https://${fixture.claim.hostname}`
  it.each([
    ['plain http', `http://${fixture.claim.hostname}${PATH}`],
    ['a port', `${origin}:8443${PATH}`],
    ['credentials', `https://user:pw@${fixture.claim.hostname}${PATH}`],
    ['a query', `${fixture.url}?x=1`],
    ['a fragment', `${fixture.url}#x`],
    ['another path', `${origin}/haven-verify-${token}.txt`],
    ['the discovery path', `${origin}/.well-known/x402`],
    ['a token that climbs out', `${origin}/.well-known/haven-verify-../../../healthz.txt`],
    ['a token with a dot', `${origin}/.well-known/haven-verify-${token}.x.txt`],
    ['a short token', `${origin}/.well-known/haven-verify-${'a'.repeat(15)}.txt`],
    ['a long token', `${origin}/.well-known/haven-verify-${'a'.repeat(129)}.txt`],
    ['the path in upper case', `${origin}${PATH.toUpperCase()}`],
    ['the token alone', token],
  ])('refuses a URL with %s, and never prints it', (_what, url) => {
    const found = problems({ ...BOTH, HAVEN_LISTING_PROOF_URL: url })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('HAVEN_LISTING_PROOF_URL must be the address in instructions.well_known.url')
    expect(found[0]).not.toContain(url)
  })

  it.each([
    ['no prefix', fixture.line.replace('haven-domain-verification=', '')],
    ['another version', fixture.line.replace('=v1.', '=v2.')],
    ['a short proof', fixture.line.slice(0, -1)],
    ['a long proof', `${fixture.line}A`],
    ['a second line', `${fixture.line}\nhaven-domain-verification=v1.other`],
    ['quotes from the JSON', `"${fixture.line}"`],
    ['a space in the submission id', fixture.line.replace('=v1.', '=v1. ')],
  ])('refuses a line with %s, and never prints it', (_what, line) => {
    const found = problems({ ...BOTH, HAVEN_LISTING_PROOF: line })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('HAVEN_LISTING_PROOF must be the whole line')
    expect(found[0]).not.toContain(line)
  })
})

describe('a route at the proof path (#5263)', () => {
  const product = { id: 'proof', route: `GET ${PATH}`, price: '20000', description: 'A product at the proof path.' }
  const collides = `is served at ${PATH}, a path the proxy answers itself (Haven's domain-proof file)`

  it('does not start with a product or a free route there, and opens no store first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paywall-proof-'))
    try {
      await expect(startHarness({ dir, products: [product], env: BOTH })).rejects.toThrow(collides)
      expect(existsSync(join(dir, 'payments.sqlite'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    await expect(startHarness({ freeRoutes: [{ route: `GET ${PATH}` }], env: BOTH })).rejects.toThrow(collides)
  })

  it('starts with the same route when the settings are unset, and with a POST there when they are set', async () => {
    h = await startHarness({ products: [product] })
    expect((await fetch(`${h.base}${PATH}`)).status).toBe(402)
    await h.stop()
    h = await startHarness({ products: [{ ...product, route: `POST ${PATH}` }], env: BOTH })
    expect((await fetch(`${h.base}${PATH}`, { method: 'POST' })).status).toBe(402)
    expect((await fetch(`${h.base}${PATH}`)).status).toBe(200)
  })

  it('check gives the same two refusals, under settings and under products', async () => {
    h = await startHarness({ products: [product] })
    const { env, facilitator } = h
    // No network: the chain read and the facilitator are the harness's fakes.
    const deps = { readChainId: async () => 84532, createFacilitator: async () => facilitator }
    const report = async (extra: Record<string, string>): Promise<string> =>
      formatCheckReport(await runChecks({ ...env, ...extra }, deps)).join('\n')
    expect(await report({ HAVEN_LISTING_PROOF: fixture.line })).toMatch(/settings: fail[\s\S]*HAVEN_LISTING_PROOF is set without HAVEN_LISTING_PROOF_URL/)
    expect(await report(BOTH)).toMatch(/products: fail[\s\S]*Haven's domain-proof file/)
  })
})
