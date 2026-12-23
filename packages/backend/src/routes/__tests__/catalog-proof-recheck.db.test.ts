/**
 * The recurring domain-proof check of a listed row (#5262).
 *
 * Real migrated Postgres, the real ingestion tick and the real public routes;
 * only the network is a fake: one `World` that answers for every address, so a
 * test says who holds an address and what they publish, and nothing else.
 */
import Fastify, { FastifyError, FastifyInstance } from 'fastify'
import fastifyJwt from '@fastify/jwt'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import db from '../../db.js'
import { config } from '../../config.js'
import { assertWorkerSchemaAtHead, describeDb, initDbHarness, resetDb } from '../../infra/__tests__/helpers/db-harness.js'
import type { SafeFetchResult } from '../../infra/http/ssrf-guard.js'
import { HostCooldown } from '../../modules/catalog/probe.js'
import {
  resetCatalogAlertStateForTests,
  runCatalogIngestTick,
  type CatalogIngestDeps,
  type CatalogIngestTickResult,
} from '../../modules/catalog/lifecycle.js'
import { findOrCreateMerchantByHost } from '../../infra/repositories/merchants.js'
import catalogRoutes from '../catalog.js'
import catalogSubmissionRoutes from '../catalog-submissions.js'
import merchantRoutes from '../merchants.js'

const SECRET = 'test-ownership-secret-not-a-real-key'
const HOST = 'kit.up.railway.example'
const FIXTURE = JSON.parse(
  readFileSync(new URL('../../modules/catalog/__tests__/fixtures/kit-merchant-x402.json', import.meta.url), 'utf8'),
) as { name: string; network: string; pay_to: string; asset: string; products: Array<Record<string, unknown>> }

const resolverError = (code: string): Error => Object.assign(new Error(`queryTxt ${code}`), { code })

/** Whoever holds HOST today, and Haven's resolver. */
interface World {
  protocol: 'http' | 'mcp'
  /** The merchant's own name in its document (plain HTTP), or its tool's name (MCP). */
  name: string
  payable: boolean
  /** Path → body of the files the address serves under `/.well-known/`. */
  files: Record<string, string>
  /** Answer every file request like this instead, when set. */
  fileAnswer?: SafeFetchResult
  /** TXT values, or the error the lookup ends in. */
  txt: string[] | Error
}
let world: World
let seen: string[]

const ok = (status: number, body: unknown, url: string): SafeFetchResult => ({
  ok: true,
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: {},
  finalUrl: url,
})

const deps = (over: Partial<CatalogIngestDeps> = {}): CatalogIngestDeps => ({
  verifySecret: SECRET,
  fetchText: async (url) => {
    seen.push(`file ${new URL(url).pathname}`)
    if (world.fileAnswer !== undefined) return world.fileAnswer
    const body = world.files[new URL(url).pathname]
    return body === undefined ? { ok: false, reason: 'http_status', detail: 'HTTP 404' } : ok(200, body, url)
  },
  resolveTxt: async (name) => {
    seen.push(`txt ${name}`)
    if (world.txt instanceof Error) throw world.txt
    return world.txt.map((value) => [value.slice(0, 60), value.slice(60)])
  },
  post: async (url, payload) => {
    const leg = payload as { id: number; method: string }
    seen.push(`mcp ${leg.method}`)
    if (world.protocol === 'http') return ok(404, { error: 'unknown_route' }, url)
    if (leg.method === 'initialize') return ok(200, { jsonrpc: '2.0', id: leg.id, result: { protocolVersion: '2025-06-18' } }, url)
    if (leg.method === 'tools/list') return ok(200, { jsonrpc: '2.0', id: leg.id, result: { tools: [{ name: 't' }] } }, url)
    if (!world.payable) return ok(200, { jsonrpc: '2.0', id: leg.id, result: {} }, url)
    const payment_required = {
      accepts: [{ scheme: 'exact', network: 'eip155:84532', maxAmountRequired: '10000' }],
      extensions: { bazaar: { schema: { name: world.name, description: 'd', entrypoint: 't' } } },
    }
    return ok(402, { jsonrpc: '2.0', id: leg.id, error: { code: -32000, message: 'x', data: { payment_required } } }, url)
  },
  request: async (url, request) => {
    seen.push(`http ${request.method}`)
    if (url.endsWith('/.well-known/x402')) {
      const [first, ...rest] = FIXTURE.products
      return ok(200, { ...FIXTURE, name: world.name, products: [{ ...first, name: `${world.name} product` }, ...rest] }, url)
    }
    if (!world.payable) return ok(500, {}, url)
    const accepts = [
      { scheme: 'exact', network: FIXTURE.network, amount: '10000', asset: FIXTURE.asset, payTo: FIXTURE.pay_to, maxTimeoutSeconds: 60, extra: { name: 'USDC', version: '2' } },
    ]
    return ok(402, { x402Version: 2, resource: { url }, accepts }, url)
  },
  ...over,
})

const tick = (over: Partial<CatalogIngestDeps> = {}): Promise<CatalogIngestTickResult> => runCatalogIngestTick(deps(over))

async function row(id: string): Promise<Record<string, unknown>> {
  return (await db.query(`SELECT * FROM catalog_submissions WHERE id = $1`, [id])).rows[0] as Record<string, unknown>
}

/** Make the row's daily visit due. `proofAge` is how long ago its proof was last seen. */
async function due(id: string, proofAge = '25 hours'): Promise<void> {
  await db.query(
    `UPDATE catalog_submissions
     SET last_verified_at = now() - $2::interval,
         proof_confirmed_at = CASE WHEN proof_confirmed_at IS NULL THEN NULL ELSE now() - $2::interval END
     WHERE id = $1`,
    [id, proofAge],
  )
}

describeDb('the recurring domain-proof check of a listed row (#5262)', () => {
  let app: FastifyInstance
  const original = { marketplaceChainIds: config.marketplaceChainIds, deployChainIds: config.deployChainIds }

  beforeAll(async () => {
    await initDbHarness()
    app = Fastify({ logger: false })
    app.setErrorHandler((error: FastifyError, _request, reply) => {
      void reply.status(error.statusCode ?? 500).send({ error: error.message })
    })
    await app.register(fastifyJwt, { secret: 'test-secret' })
    await app.register(merchantRoutes, { prefix: '/merchants' })
    await app.register(catalogRoutes, { prefix: '/catalog' })
    await app.register(catalogSubmissionRoutes, { prefix: '/catalog', ownershipSecret: SECRET })
  })
  beforeEach(async () => {
    await resetDb()
    resetCatalogAlertStateForTests()
    Object.assign(config, { marketplaceChainIds: [84532], deployChainIds: [] })
    seen = []
    world = { protocol: 'http', name: 'First Kit', payable: true, files: {}, txt: resolverError('ENOTFOUND') }
  })
  afterEach(() => {
    Object.assign(config, original)
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    await app.close()
    await assertWorkerSchemaAtHead()
  })

  interface Instructions {
    well_known: { url: string; content: string }
    dns_txt: { name: string; value: string }
  }

  /** Submit HOST and read the proof, through the public routes only. */
  async function submit(merchantName: string): Promise<{ id: string; instructions: Instructions }> {
    const res = await app.inject({
      method: 'POST',
      url: '/catalog/submit',
      payload: { resource_url: `https://${HOST}/`, merchant_name: merchantName },
    })
    expect(res.statusCode).toBeLessThan(300)
    const id = (res.json() as { id: string }).id
    const status = (await app.inject({ method: 'GET', url: `/catalog/submit/${id}` })).json() as { instructions: Instructions }
    return { id, instructions: status.instructions }
  }

  const publishFile = (instructions: Instructions): void => {
    world.files = { [new URL(instructions.well_known.url).pathname]: `${instructions.well_known.content}\n` }
  }

  /** HOST listed under First Kit, its proof in the file unless `dns`. */
  async function listed(how: 'file' | 'dns' = 'file'): Promise<{ id: string; instructions: Instructions }> {
    const submitted = await submit('First Kit')
    if (how === 'file') publishFile(submitted.instructions)
    else world.txt = [submitted.instructions.dns_txt.value]
    expect(await tick()).toMatchObject({ ownershipVerified: 1, probedVerified: 1 })
    expect((await row(submitted.id)).status).toBe('verified_payable')
    await due(submitted.id)
    seen = []
    return submitted
  }

  const catalogNames = async (): Promise<string[]> =>
    ((await app.inject({ method: 'GET', url: '/catalog' })).json().entries as Array<{ name: string }>).map((e) => e.name)
  const merchantNames = async (): Promise<string[]> =>
    ((await app.inject({ method: 'GET', url: '/merchants' })).json().merchants as Array<{ name: string }>).map((m) => m.name)

  it.each(['http', 'mcp'] as const)('a listed %s row with its proof in place is refreshed as before', async (protocol) => {
    world.protocol = protocol
    const { id } = await listed()
    world.name = 'First Kit, renamed'
    expect(await tick()).toMatchObject({ probedVerified: 1, probedFailed: 0, skippedCooldown: 0 })
    // The proof is looked at first, once, and DNS is not asked when the file has it.
    expect(seen[0]).toMatch(/^file \/\.well-known\/haven-verify-/)
    expect(seen.filter((line) => line.startsWith('file') || line.startsWith('txt'))).toHaveLength(1)
    const saved = await row(id)
    expect(saved).toMatchObject({ status: 'verified_payable', protocol, consecutive_failures: 0, proof_lost_at: null })
    expect(saved.name).toContain('First Kit, renamed')
    expect((saved.proof_confirmed_at as Date).getTime()).toBeGreaterThan(Date.now() - 60_000)
  })

  it('a DNS proof is as good, and is asked for only when the file does not have it', async () => {
    const { id, instructions } = await listed('dns')
    expect(await tick()).toMatchObject({ probedVerified: 1 })
    expect(seen.slice(0, 2)).toEqual([expect.stringMatching(/^file /), `txt ${instructions.dns_txt.name}`])
    expect((await row(id)).proof_lost_at).toBeNull()
  })

  it.each(['http', 'mcp'] as const)(
    'an address that changes hands (%s) leaves the catalogue after three visits, and its new holder is listed as itself',
    async (protocol) => {
      world.protocol = protocol
      const first = await listed()
      const before = await row(first.id)
      const status = async (id: string): Promise<Record<string, unknown>> =>
        (await app.inject({ method: 'GET', url: `/catalog/submit/${id}` })).json() as Record<string, unknown>
      expect(await merchantNames()).toEqual(['First Kit'])

      // The address changes hands: a valid document and price, and no proof.
      world = { ...world, name: 'Second Holder', files: {} }

      // What is public does not give the new holder the first row's proof.
      expect(await status(first.id)).not.toHaveProperty('instructions')
      const again = await app.inject({ method: 'POST', url: '/catalog/submit', payload: { resource_url: `https://${HOST}/` } })
      expect(again.body).not.toContain('haven-domain-verification')
      expect(again.json()).toMatchObject({ id: first.id })
      expect(again.json()).not.toHaveProperty('verify_token')

      for (const visit of [1, 2, 3]) {
        const report = await tick()
        expect(report, `visit ${visit}`).toMatchObject({ probedVerified: 0, probedFailed: visit === 3 ? 1 : 0, degraded: visit === 3 ? 1 : 0 })
        const now = await row(first.id)
        expect(now.consecutive_failures).toBe(visit)
        expect(now.proof_lost_at).not.toBeNull()
        // Nothing of the new holder's answer is written over the row, and it is not even asked for a price.
        for (const column of ['name', 'description', 'entrypoint', 'probed_url', 'body_example', 'network', 'last_verified_at', 'merchant_id']) {
          expect(now[column], column).toEqual(before[column] instanceof Date ? expect.any(Date) : before[column])
        }
      }
      expect(seen.filter((line) => line.startsWith('mcp') || line.startsWith('http'))).toEqual([])
      expect((await status(first.id)).status).toBe('failed')
      expect(await catalogNames()).toEqual([])
      expect(await merchantNames()).toEqual([])

      // The new holder submits, proves and is listed, under its own name and page.
      const second = await submit('Second Holder')
      expect(second.id).not.toBe(first.id)
      publishFile(second.instructions)
      expect(await tick()).toMatchObject({ ownershipVerified: 1, probedVerified: 1 })
      expect(await merchantNames()).toEqual(['Second Holder'])
      expect((await row(second.id)).merchant_id).not.toBe(before.merchant_id)
      expect((await db.query(`SELECT name FROM merchants WHERE id = $1`, [before.merchant_id])).rows[0]).toEqual({ name: 'First Kit' })
    },
  )

  it('a row that failed on its price, its proof in place, still hands its merchant to the next submission', async () => {
    const first = await listed()
    world.payable = false
    for (let visit = 0; visit < 3; visit += 1) await tick()
    expect(await row(first.id)).toMatchObject({ status: 'failed', proof_lost_at: null })
    world.payable = true
    const second = await submit('Something else')
    publishFile(second.instructions)
    await tick()
    expect((await row(second.id)).merchant_id).toBe((await row(first.id)).merchant_id)
  })

  it('an earlier row that failed on its price does not hand the merchant past a later lost one', async () => {
    const first = await listed()
    world.payable = false
    for (let visit = 0; visit < 3; visit += 1) await tick()
    world.payable = true
    const again = await submit('First Kit')
    publishFile(again.instructions)
    await tick()
    const merchant = (await row(first.id)).merchant_id
    expect((await row(again.id)).merchant_id).toBe(merchant)

    // The address changes hands.
    await due(again.id)
    world = { ...world, name: 'Second Holder', files: {} }
    for (let visit = 0; visit < 3; visit += 1) await tick()
    expect((await row(first.id)).proof_lost_at).toBeNull()
    const second = await submit('Second Holder')
    publishFile(second.instructions)
    await tick()
    const own = (await row(second.id)).merchant_id
    expect(own).not.toBe(merchant)
    expect(await merchantNames()).toEqual(['Second Holder'])

    // From there on the new holder keeps its own page through a price failure.
    world.payable = false
    await due(second.id)
    for (let visit = 0; visit < 3; visit += 1) await tick()
    world.payable = true
    const third = await submit('Second Holder')
    publishFile(third.instructions)
    await tick()
    expect((await row(third.id)).merchant_id).toBe(own)
  })

  it('a discovered offer does not hand the merchant past a lost proof; an operator offer still does', async () => {
    const first = await listed()
    const merchant = (await row(first.id)).merchant_id as string
    const offer = (source: string) =>
      db.query(
        `INSERT INTO merchant_catalog (name, description, category, resource_url, rail, protocol, network, status, verified_at, merchant_id, source)
         VALUES ($1, 'x', 'api', $2, 'x402', 'http', 'eip155:84532', 'active', now(), $3, $1)`,
        [source, `https://${HOST}/${source}`, merchant],
      )
    await offer('bazaar')
    expect((await findOrCreateMerchantByHost(HOST, { name: 'x' })).id).toBe(merchant)
    world.files = {}
    await tick()
    // Lost, and still listed: nothing on this address joins the first merchant from here on.
    expect((await findOrCreateMerchantByHost(HOST, { name: 'Someone' })).id).not.toBe(merchant)
    await offer('operator')
    expect((await findOrCreateMerchantByHost(HOST, { name: 'x' })).id).toBe(merchant)
  })

  it('a loss on one address leaves the merchants of other addresses alone', async () => {
    const first = await listed()
    const merchant = (await row(first.id)).merchant_id as string
    await db.query(
      `INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token, proof_lost_at, failed_at, created_at)
       VALUES ('lost.example', 'https://lost.example/', 'failed', '127.0.0.1', $1, now(), now(), now() + interval '1 minute')`,
      ['cd'.repeat(24)],
    )
    expect((await findOrCreateMerchantByHost(HOST, { name: 'x' })).id).toBe(merchant)
    // The same through a discovered offer alone.
    await db.query(
      `INSERT INTO merchant_catalog (name, description, category, resource_url, rail, protocol, network, status, verified_at, merchant_id, source)
       VALUES ('b', 'x', 'api', 'https://found.example/b', 'x402', 'http', 'eip155:84532', 'active', now(), $1, 'bazaar')`,
      [merchant],
    )
    expect((await findOrCreateMerchantByHost('found.example', { name: 'x' })).id).toBe(merchant)
  })

  it('a row an operator delisted after its proof was lost does not hand its merchant on', async () => {
    const first = await listed()
    world.files = {}
    await tick()
    await db.query(`UPDATE catalog_submissions SET status = 'delisted' WHERE id = $1`, [first.id])
    const second = await submit('Second Holder')
    publishFile(second.instructions)
    await tick()
    expect((await row(second.id)).merchant_id).not.toBe((await row(first.id)).merchant_id)
  })

  it('more lost rows than probe workers are all counted in one tick', async () => {
    const { id } = await listed()
    world.files = {}
    for (let i = 0; i < 9; i += 1) {
      await db.query(
        `INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token, last_verified_at)
         VALUES ($1, 'https://' || $1 || '/', 'verified_payable', '127.0.0.1', $2, now() - interval '9 days')`,
        [`lost-${i}.example`, 'cd'.repeat(24)],
      )
    }
    await tick()
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM catalog_submissions WHERE consecutive_failures = 1`)
    expect(rows[0].n).toBe(10)
    expect((await row(id)).consecutive_failures).toBe(1)
  })

  it('only a visit where the proof AND the price pass resets the streak', async () => {
    const { id } = await listed()
    const files = world.files
    world.files = {}
    await tick()
    await tick()
    expect((await row(id)).consecutive_failures).toBe(2)
    // The proof is back, the price is not: the third failure in a row.
    world.files = files
    world.payable = false
    await tick()
    expect(await row(id)).toMatchObject({ status: 'failed', consecutive_failures: 3 })
  })

  it('a proof put back in time clears the loss and the streak', async () => {
    const { id } = await listed()
    const files = world.files
    world.files = {}
    await tick()
    expect((await row(id)).proof_lost_at).not.toBeNull()
    world.files = files
    await tick()
    expect(await row(id)).toMatchObject({ status: 'verified_payable', consecutive_failures: 0, proof_lost_at: null })
  })

  it('a row in cooldown is not visited: no request, and nothing is counted', async () => {
    const { id } = await listed()
    world.files = {}
    const cooldown = new HostCooldown()
    await tick({ cooldown })
    const asked = seen.length
    expect(await tick({ cooldown })).toMatchObject({ skippedCooldown: 1, probedFailed: 0 })
    expect(seen).toHaveLength(asked)
    expect((await row(id)).consecutive_failures).toBe(1)
  })

  it.each([
    ['a 500', { ok: false, reason: 'http_status', detail: 'HTTP 500' }],
    ['a timeout', { ok: false, reason: 'timeout', detail: 'x' }],
    ['a file without the line', { ok: true, status: 200, body: 'hello', headers: {}, finalUrl: 'x' }],
  ])('%s where the file was, and no DNS record, is a missing proof', async (_what, answer) => {
    const { id } = await listed()
    world.fileAnswer = answer as SafeFetchResult
    await tick()
    expect((await row(id)).consecutive_failures).toBe(1)
  })

  it.each(['ENOTFOUND', 'ENODATA'])('%s is an answer, not an outage: the DNS proof is missing', async (code) => {
    const { id } = await listed('dns')
    world.txt = resolverError(code)
    await tick()
    expect(await row(id)).toMatchObject({ consecutive_failures: 1, proof_lost_at: expect.any(Date) })
  })

  it('the three days run from when the proof was last seen; for a row from before that was kept, from its last good visit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { id } = await listed('dns')
    world.txt = resolverError('ESERVFAIL')
    // Seen recently, though the last visit where the price passed too is long ago.
    await db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '9 days', proof_confirmed_at = now() - interval '71 hours' WHERE id = $1`, [id])
    await tick()
    expect((await row(id)).consecutive_failures).toBe(0)
    await db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '71 hours', proof_confirmed_at = NULL WHERE id = $1`, [id])
    await tick()
    expect((await row(id)).consecutive_failures).toBe(0)
    await db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '73 hours' WHERE id = $1`, [id])
    await tick()
    expect((await row(id)).consecutive_failures).toBe(1)
  })

  it('a resolver outage does not count for three days, and after that it does', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { id } = await listed('dns')
    for (const code of ['ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED', 'EAI_AGAIN']) {
      world.txt = resolverError(code)
      expect(await tick(), code).toMatchObject({ probedVerified: 0, probedFailed: 0 })
      expect(await row(id), code).toMatchObject({ status: 'verified_payable', consecutive_failures: 0, proof_lost_at: null })
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read; not counted'))
    expect(seen.filter((line) => line.startsWith('mcp') || line.startsWith('http'))).toEqual([])

    await due(id, '73 hours')
    for (let visit = 0; visit < 3; visit += 1) await tick()
    expect((await row(id)).status).toBe('failed')
  })

  it('the seven days to prove an address do not apply to the check', async () => {
    const { id } = await listed()
    await db.query(`UPDATE catalog_submissions SET created_at = now() - interval '90 days' WHERE id = $1`, [id])
    expect(await tick()).toMatchObject({ probedVerified: 1 })
    expect((await row(id)).status).toBe('verified_payable')
  })

  it('a rotated secret does not take a proven row down, and a wrong line under it still does', async () => {
    const { id } = await listed()
    expect(await tick({ verifySecret: 'the-next-secret' })).toMatchObject({ probedVerified: 1 })
    await due(id)
    world.files = {}
    await tick({ verifySecret: 'the-next-secret' })
    expect((await row(id)).consecutive_failures).toBe(1)
  })

  it('with the secret unset, listed rows are probed with no proof check, and the log says so once per tick', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { id } = await listed()
    world.files = {}
    expect(await tick({ verifySecret: '' })).toMatchObject({ probedVerified: 1 })
    expect(seen.filter((line) => line.startsWith('file') || line.startsWith('txt'))).toEqual([])
    expect((await row(id)).status).toBe('verified_payable')
    expect(warn.mock.calls.filter(([line]) => String(line).includes('CATALOG_OWNERSHIP_SECRET is not set'))).toHaveLength(1)
    // Nothing due, nothing said.
    warn.mockClear()
    await tick({ verifySecret: '' })
    expect(warn).not.toHaveBeenCalled()
  })

  it('a row proven before the hash was kept is checked against the current secret, and the hash is filled in', async () => {
    const { id } = await listed()
    const { proof_sha256 } = await row(id)
    const forget = () => db.query(`UPDATE catalog_submissions SET proof_sha256 = NULL, proof_confirmed_at = NULL WHERE id = $1`, [id])
    await forget()
    expect(await tick()).toMatchObject({ probedVerified: 1 })
    expect((await row(id)).proof_sha256).toBe(proof_sha256)
    await forget()
    await due(id)
    world.files = {}
    await tick()
    expect((await row(id)).consecutive_failures).toBe(1)
  })

  it('keeps a hash of the line and never the line', async () => {
    const { id, instructions } = await listed()
    const saved = JSON.stringify(await row(id))
    expect((await row(id)).proof_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(saved).not.toContain(instructions.well_known.content)
  })

  it('a row not listed yet is probed without the check', async () => {
    const submitted = await submit('First Kit')
    publishFile(submitted.instructions)
    world.payable = false
    await tick()
    expect((await row(submitted.id)).status).toBe('ownership_verified')
    seen = []
    world.files = {}
    world.payable = true
    expect(await tick()).toMatchObject({ probedVerified: 1 })
    expect(seen.filter((line) => line.startsWith('file') || line.startsWith('txt'))).toEqual([])
  })

  it('one row whose claim cannot be checked does not end the tick for the others', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { id } = await listed()
    await db.query(
      `INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token, last_verified_at)
       VALUES ('broken.example', 'https://broken.example/', 'verified_payable', '127.0.0.1', '../x', now() - interval '9 days')`,
    )
    expect(await tick()).toMatchObject({ probedVerified: 1 })
    expect((await row(id)).consecutive_failures).toBe(0)
    const { rows } = await db.query(`SELECT consecutive_failures FROM catalog_submissions WHERE hostname = 'broken.example'`)
    expect(rows[0]).toEqual({ consecutive_failures: 1 })
  })
})
