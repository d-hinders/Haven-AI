/**
 * Real-Postgres route tests for a plain-HTTP self-submitted listing (#5249).
 * No mocks — the claims are about what the four reads return to WHICH caller:
 *
 *  - `GET /catalog` serves an HTTP-verified row as `protocol: 'http'`,
 *    `source: 'ingestion'`, with the call the probe made, its network, and
 *    every price field null; an MCP ingestion row is served as before;
 *  - chain scope, in `GET /catalog`, `GET /catalog/{id}`, `GET /merchants`
 *    and `GET /merchants/{slug}`: an agent sees an HTTP row only on its own
 *    chain, any other reader only on the chains the marketplace lists, and
 *    the row's network is in its merchant's `networks`;
 *  - no ingestion row carries a recipient, anywhere.
 */
import Fastify, { FastifyError, FastifyInstance } from 'fastify'
import fastifyJwt from '@fastify/jwt'
import { createHash } from 'crypto'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import db from '../../db.js'
import { config } from '../../config.js'
import { assertWorkerSchemaAtHead, describeDb, initDbHarness, resetDb } from '../../infra/__tests__/helpers/db-harness.js'
import { expectMatchesSpec } from '../../openapi/response-shape.js'
import { installRequestValidation } from '../../openapi/request-validation.js'
import {
  insertCatalogSubmission,
  markCatalogSubmissionOwnershipVerified,
  markCatalogSubmissionVerifiedPayable,
  setCatalogSubmissionMerchant,
} from '../../infra/repositories/catalog-submissions.js'
import { findOrCreateMerchantByHost } from '../../infra/repositories/merchants.js'
import catalogRoutes, { PUBLIC_CATALOG_FIELDS } from '../catalog.js'
import merchantRoutes from '../merchants.js'

const BASE = 8453
const SEPOLIA = 84532
const BASE_AGENT_KEY = 'sk_agent_test_http_ingestion_base'
const SEPOLIA_AGENT_KEY = 'sk_agent_test_http_ingestion_sepolia'

const original = {
  marketplaceChainIds: config.marketplaceChainIds,
  deployChainIds: config.deployChainIds,
  marketplaceProspectsEnabled: config.marketplaceProspectsEnabled,
}

function setConfig(over: Partial<typeof original>): void {
  Object.assign(config, over)
}

let seq = 0

async function seedAgent(chainId: number, key: string): Promise<void> {
  seq += 1
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`,
    [`http-ingestion-${seq}-${Date.now()}@test.example`],
  )
  const account = await db.query<{ id: string }>(
    `INSERT INTO smart_accounts (user_id, account_address, chain_id, execution_rail, account_type)
     VALUES ($1, $2, $3, 'delegation', 'delegator_hybrid') RETURNING id`,
    [user.rows[0].id, '0x' + seq.toString(16).padStart(40, 'a'), chainId],
  )
  await db.query(
    `INSERT INTO agents (user_id, name, description, delegate_address, api_key_hash, api_key_prefix, account_id, status)
     VALUES ($1, 'a', null, $2, $3, 'sk_agent_tst', $4, 'active')`,
    [
      user.rows[0].id,
      '0x' + seq.toString(16).padStart(40, 'b'),
      createHash('sha256').update(key).digest('hex'),
      account.rows[0].id,
    ],
  )
}

async function ownershipVerified(hostname: string): Promise<string> {
  seq += 1
  const created = await insertCatalogSubmission({
    hostname,
    resource_url: `https://${hostname}/submitted-path`,
    submitter_ip: '127.0.0.1',
    verify_token: `tok-${seq}`,
    queueCap: 10_000,
  })
  await markCatalogSubmissionOwnershipVerified(created!.id, 'ab'.repeat(32))
  return created!.id
}

const BODY = { model: 'azure/gpt-5-mini', messages: [{ role: 'user', content: 'Say hello.' }] }

/** A verified plain-HTTP row on `chainId`, attached to the merchant of its host. */
async function httpRow(hostname: string, chainId: number, merchantName: string, name: string): Promise<string> {
  const id = await ownershipVerified(hostname)
  await markCatalogSubmissionVerifiedPayable(id, {
    name,
    description: `${name}, paid per call.`,
    entrypoint: 'gpt-5-mini-1k',
    http: {
      probedUrl: `https://${hostname}/v3/compat/chat/completions`,
      httpMethod: 'POST',
      bodyExample: BODY,
      network: `eip155:${chainId}`,
    },
  })
  const merchant = await findOrCreateMerchantByHost(hostname, { name: merchantName })
  await setCatalogSubmissionMerchant(id, merchant.id)
  return id
}

async function mcpRow(hostname: string, merchantName: string, name: string): Promise<string> {
  const id = await ownershipVerified(hostname)
  await markCatalogSubmissionVerifiedPayable(id, { name, description: 'An MCP tool.', entrypoint: 'summarize' })
  const merchant = await findOrCreateMerchantByHost(hostname, { name: merchantName })
  await setCatalogSubmissionMerchant(id, merchant.id)
  return id
}

interface Seeded {
  sepoliaId: string
  baseId: string
  mcpId: string
  mixedId: string
}

/**
 * The fixture every test starts from:
 *  - `sepolia-kit`: one plain-HTTP row on Base Sepolia, nothing else;
 *  - `base-kit`: one plain-HTTP row on Base;
 *  - `mcp-seller`: one MCP ingestion row;
 *  - `mixed`: an operator offer on Base and a plain-HTTP row on Base Sepolia.
 */
async function seedAll(): Promise<Seeded> {
  const sepoliaId = await httpRow('sepolia-kit.example', SEPOLIA, 'Sepolia Kit', 'Sepolia chat')
  const baseId = await httpRow('base-kit.example', BASE, 'Base Kit', 'Base chat')
  const mcpId = await mcpRow('mcp-seller.example', 'Mcp Seller', 'Mcp summarizer')
  const mixedId = await httpRow('mixed.example', SEPOLIA, 'Mixed', 'Mixed chat')
  const mixed = await db.query<{ id: string }>(`SELECT id FROM merchants WHERE slug = 'mixed'`)
  await db.query(
    `INSERT INTO merchant_catalog
       (name, description, category, resource_url, rail, protocol, tool_name, network, status, verified_at, merchant_id, pay_to)
     VALUES ('Mixed operator offer', 'x', 'api', 'https://mixed.example/op', 'x402', 'http', NULL, 'eip155:8453', 'active', now(), $1, $2)`,
    [mixed.rows[0].id, '0x' + 'aa'.repeat(20)],
  )
  return { sepoliaId, baseId, mcpId, mixedId }
}

type Entry = Record<string, unknown> & { id: string; name: string; source: string }

describeDb('a plain-HTTP self-submitted listing on the four reads (#5249)', () => {
  let app: FastifyInstance
  let seeded: Seeded

  beforeAll(async () => {
    await initDbHarness()
    app = Fastify({ logger: false })
    app.setErrorHandler((error: FastifyError, _request, reply) => {
      void reply.status(error.statusCode ?? 500).send({ error: error.message })
    })
    await app.register(fastifyJwt, { secret: 'test-secret' })
    installRequestValidation(app, { mode: 'enforce', enforcedModules: ['routes/merchants.ts', 'routes/catalog.ts'] })
    await app.register(merchantRoutes, { prefix: '/merchants' })
    await app.register(catalogRoutes, { prefix: '/catalog' })
  })
  beforeEach(async () => {
    await resetDb()
    seeded = await seedAll()
    await seedAgent(BASE, BASE_AGENT_KEY)
    await seedAgent(SEPOLIA, SEPOLIA_AGENT_KEY)
  })
  afterEach(() => {
    setConfig(original)
  })
  afterAll(async () => {
    await app.close()
    await assertWorkerSchemaAtHead()
  })

  const dashboard = (): Record<string, string> => ({
    authorization: `Bearer ${app.jwt.sign({ sub: 'usr-1', email: 'u@test.dev' })}`,
  })
  const agent = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` })
  const lists = (ids: number[]): void => setConfig({ marketplaceChainIds: ids, deployChainIds: [] })

  async function catalog(headers?: Record<string, string>): Promise<Entry[]> {
    const res = await app.inject({ method: 'GET', url: '/catalog', headers })
    expect(res.statusCode).toBe(200)
    return res.json().entries as Entry[]
  }
  const ingestionNames = (entries: Entry[]): string[] =>
    entries.filter((e) => e.source === 'ingestion').map((e) => e.name).sort()

  async function entryStatus(id: string, headers?: Record<string, string>): Promise<number> {
    return (await app.inject({ method: 'GET', url: `/catalog/${id}`, headers })).statusCode
  }

  async function merchantSlugs(headers?: Record<string, string>): Promise<string[]> {
    const res = await app.inject({ method: 'GET', url: '/merchants', headers })
    expect(res.statusCode).toBe(200)
    return (res.json().merchants as Array<{ slug: string }>).map((m) => m.slug).sort()
  }

  // ---- Serialization -------------------------------------------------------

  it('GET /catalog serves an HTTP-verified row with the call the probe made and every price field null', async () => {
    lists([SEPOLIA, BASE])
    const res = await app.inject({ method: 'GET', url: '/catalog', headers: dashboard() })
    expect(res.statusCode).toBe(200)
    expectMatchesSpec('GET', '/catalog', res.json())
    const entry = (res.json().entries as Entry[]).find((e) => e.id === seeded.sepoliaId)!

    const merchant = await db.query<{ id: string }>(`SELECT id FROM merchants WHERE slug = 'sepolia-kit'`)
    // The WHOLE entry, key for key: a field this row must not carry (a price,
    // a recipient) fails here whatever it is called.
    expect(entry).toEqual({
      id: seeded.sepoliaId,
      name: 'Sepolia chat',
      description: 'Sepolia chat, paid per call.',
      category: 'api',
      // The product URL the probe reached, not the URL the submitter typed.
      resource_url: 'https://sepolia-kit.example/v3/compat/chat/completions',
      rail: 'x402',
      protocol: 'http',
      tool_name: null,
      tool_arguments: null,
      tool_arguments_schema: null,
      http_method: 'POST',
      body_type: 'json',
      body_example: BODY,
      price_display: null,
      price_atomic: null,
      asset: null,
      network: 'eip155:84532',
      asset_transfer_methods: null,
      status: 'active',
      verified_at: expect.any(String),
      source: 'ingestion',
      domain_verified: true,
      verified_payable: true,
      merchant: {
        id: merchant.rows[0].id,
        slug: 'sepolia-kit',
        name: 'Sepolia Kit',
        listing_status: 'live',
        is_test_merchant: false,
      },
    })
    expect(Object.keys(entry)).not.toContain('pay_to')
  })

  it('a GET product is served with no body: body_type and body_example are null', async () => {
    lists([SEPOLIA, BASE])
    const id = await ownershipVerified('get-kit.example')
    await markCatalogSubmissionVerifiedPayable(id, {
      name: 'Ping',
      description: null,
      entrypoint: 'ping',
      http: { probedUrl: 'https://get-kit.example/ping', httpMethod: 'GET', bodyExample: null, network: 'eip155:84532' },
    })
    const entry = (await catalog(dashboard())).find((e) => e.id === id)!
    expect(entry).toMatchObject({
      protocol: 'http',
      resource_url: 'https://get-kit.example/ping',
      http_method: 'GET',
      body_type: null,
      body_example: null,
      description: '',
      tool_name: null,
      // Not yet attached to a merchant: the join resolves none.
      merchant: null,
    })
  })

  it('an MCP ingestion row is served exactly as before', async () => {
    lists([BASE])
    const entry = (await catalog(dashboard())).find((e) => e.id === seeded.mcpId)!
    const merchant = await db.query<{ id: string }>(`SELECT id FROM merchants WHERE slug = 'mcp-seller'`)
    expect(entry).toEqual({
      id: seeded.mcpId,
      name: 'Mcp summarizer',
      description: 'An MCP tool.',
      category: 'api',
      resource_url: 'https://mcp-seller.example/submitted-path',
      rail: 'x402',
      protocol: 'mcp',
      tool_name: 'summarize',
      tool_arguments: null,
      tool_arguments_schema: null,
      http_method: null,
      body_type: null,
      body_example: null,
      price_display: null,
      price_atomic: null,
      asset: null,
      network: null,
      asset_transfer_methods: null,
      status: 'active',
      verified_at: expect.any(String),
      source: 'ingestion',
      domain_verified: true,
      verified_payable: true,
      merchant: { id: merchant.rows[0].id, slug: 'mcp-seller', name: 'Mcp Seller', listing_status: 'live', is_test_merchant: false },
    })
  })

  it('the public shape of an HTTP row is the allow-list and nothing more: the host, never the callable URL or the body', async () => {
    lists([SEPOLIA])
    const entries = await catalog()
    const entry = entries.find((e) => e.id === seeded.sepoliaId)!
    expect(Object.keys(entry).sort()).toEqual([...PUBLIC_CATALOG_FIELDS].sort())
    expect(entry).toMatchObject({
      protocol: 'http',
      source: 'ingestion',
      endpoint_host: 'sepolia-kit.example',
      domain_verified: true,
      verified_payable: true,
    })
    for (const withheld of ['resource_url', 'http_method', 'body_example', 'network', 'price_atomic']) {
      expect(entry, withheld).not.toHaveProperty(withheld)
    }
  })

  // ---- Chain scope: GET /catalog ------------------------------------------

  it('GET /catalog: an agent sees an HTTP row on its own chain only, whatever the marketplace lists', async () => {
    // A Base Sepolia row is absent for an agent on 8453, even on a deployment
    // that lists both chains for browsers.
    lists([SEPOLIA, BASE])
    expect(ingestionNames(await catalog(agent(BASE_AGENT_KEY)))).toEqual(['Base chat', 'Mcp summarizer'])
    // And present for a Base Sepolia agent on a deployment that lists 8453 only.
    lists([BASE])
    expect(ingestionNames(await catalog(agent(SEPOLIA_AGENT_KEY)))).toEqual(['Mcp summarizer', 'Mixed chat', 'Sepolia chat'])
    expect(ingestionNames(await catalog(agent(BASE_AGENT_KEY)))).toEqual(['Base chat', 'Mcp summarizer'])
  })

  it('GET /catalog: a non-agent reader sees an HTTP row only on the chains the marketplace lists', async () => {
    // Under a marketplace list of 8453 a Base Sepolia row is absent, for a
    // dashboard user and for a credential-less reader alike.
    lists([BASE])
    expect(ingestionNames(await catalog(dashboard()))).toEqual(['Base chat', 'Mcp summarizer'])
    expect(ingestionNames(await catalog())).toEqual(['Base chat', 'Mcp summarizer'])

    lists([SEPOLIA])
    expect(ingestionNames(await catalog(dashboard()))).toEqual(['Mcp summarizer', 'Mixed chat', 'Sepolia chat'])

    lists([SEPOLIA, BASE])
    expect(ingestionNames(await catalog())).toEqual(['Base chat', 'Mcp summarizer', 'Mixed chat', 'Sepolia chat'])

    // The deploy list is the fallback, and no list at all is every chain.
    setConfig({ marketplaceChainIds: [], deployChainIds: [BASE] })
    expect(ingestionNames(await catalog(dashboard()))).toEqual(['Base chat', 'Mcp summarizer'])
    setConfig({ marketplaceChainIds: [], deployChainIds: [] })
    expect(ingestionNames(await catalog(dashboard()))).toEqual(['Base chat', 'Mcp summarizer', 'Mixed chat', 'Sepolia chat'])
  })

  it('GET /catalog: search and rail filters still apply to an HTTP row', async () => {
    lists([SEPOLIA, BASE])
    const found = await app.inject({ method: 'GET', url: '/catalog?search=sepolia%20chat', headers: dashboard() })
    expect(ingestionNames(found.json().entries)).toEqual(['Sepolia chat'])
    const mpp = await app.inject({ method: 'GET', url: '/catalog?rail=mpp', headers: dashboard() })
    expect(ingestionNames(mpp.json().entries)).toEqual([])
  })

  // ---- Chain scope: GET /catalog/{id} -------------------------------------

  it('GET /catalog/{id}: an HTTP row is served by id inside the reader’s chain scope and 404 outside it', async () => {
    lists([SEPOLIA, BASE])
    // A Base Sepolia row is a 404 for an agent on 8453 and a 200 for one on 84532.
    expect(await entryStatus(seeded.sepoliaId, agent(BASE_AGENT_KEY))).toBe(404)
    expect(await entryStatus(seeded.sepoliaId, agent(SEPOLIA_AGENT_KEY))).toBe(200)
    expect(await entryStatus(seeded.baseId, agent(BASE_AGENT_KEY))).toBe(200)
    expect(await entryStatus(seeded.baseId, agent(SEPOLIA_AGENT_KEY))).toBe(404)
    expect(await entryStatus(seeded.sepoliaId, dashboard())).toBe(200)

    // Under a marketplace list of 8453 it is a 404 for a dashboard user who
    // knows the id, and still a 200 for the Base Sepolia agent.
    lists([BASE])
    expect(await entryStatus(seeded.sepoliaId, dashboard())).toBe(404)
    expect(await entryStatus(seeded.baseId, dashboard())).toBe(200)
    expect(await entryStatus(seeded.sepoliaId, agent(SEPOLIA_AGENT_KEY))).toBe(200)
    expect(await entryStatus(seeded.sepoliaId, agent(BASE_AGENT_KEY))).toBe(404)

    const res = await app.inject({ method: 'GET', url: `/catalog/${seeded.sepoliaId}`, headers: agent(SEPOLIA_AGENT_KEY) })
    expectMatchesSpec('GET', '/catalog/{id}', res.json())
    expect(res.json()).toMatchObject({
      id: seeded.sepoliaId,
      protocol: 'http',
      source: 'ingestion',
      resource_url: 'https://sepolia-kit.example/v3/compat/chat/completions',
      http_method: 'POST',
      body_type: 'json',
      body_example: BODY,
      network: 'eip155:84532',
      price_atomic: null,
      price_display: null,
      asset: null,
    })
  })

  it('GET /catalog/{id}: an MCP ingestion row is unchanged — a non-agent reader on any list, never an agent', async () => {
    lists([BASE])
    expect(await entryStatus(seeded.mcpId, dashboard())).toBe(200)
    expect(await entryStatus(seeded.mcpId, agent(BASE_AGENT_KEY))).toBe(404)
    expect(await entryStatus(seeded.mcpId, agent(SEPOLIA_AGENT_KEY))).toBe(404)
    lists([SEPOLIA])
    expect(await entryStatus(seeded.mcpId, dashboard())).toBe(200)
  })

  it('GET /catalog/{id}: an HTTP row that is no longer verified is a 404 for everyone', async () => {
    lists([SEPOLIA, BASE])
    await db.query(`UPDATE catalog_submissions SET status = 'failed', failed_at = now() WHERE id = $1`, [seeded.sepoliaId])
    expect(await entryStatus(seeded.sepoliaId, dashboard())).toBe(404)
    expect(await entryStatus(seeded.sepoliaId, agent(SEPOLIA_AGENT_KEY))).toBe(404)
  })

  // ---- Chain scope: GET /merchants ----------------------------------------

  it('GET /merchants: a merchant whose only offer is an HTTP row is listed only where that row is', async () => {
    // Under a marketplace list of 8453 the Base Sepolia merchant is absent.
    lists([BASE])
    expect(await merchantSlugs()).toEqual(['base-kit', 'mcp-seller', 'mixed'])
    expect(await merchantSlugs(dashboard())).toEqual(['base-kit', 'mcp-seller', 'mixed'])
    // An agent on 8453 does not get it either, whatever the marketplace lists.
    lists([SEPOLIA, BASE])
    expect(await merchantSlugs(agent(BASE_AGENT_KEY))).toEqual(['base-kit', 'mcp-seller', 'mixed'])
    // An agent on 84532 gets it on a deployment that lists 8453 only.
    lists([BASE])
    expect(await merchantSlugs(agent(SEPOLIA_AGENT_KEY))).toEqual(['mcp-seller', 'mixed', 'sepolia-kit'])
  })

  it('GET /merchants: the row’s network is in its merchant’s networks, and counts as an offer', async () => {
    lists([SEPOLIA, BASE])
    const res = await app.inject({ method: 'GET', url: '/merchants', headers: dashboard() })
    expectMatchesSpec('GET', '/merchants', res.json())
    const bySlug = Object.fromEntries(
      (res.json().merchants as Array<{ slug: string; offer_count: number; networks: string[]; verified_payable: boolean; lowest_price_atomic: string | null }>).map(
        (m) => [m.slug, { offer_count: m.offer_count, networks: m.networks, verified_payable: m.verified_payable, lowest_price_atomic: m.lowest_price_atomic }],
      ),
    )
    expect(bySlug).toEqual({
      'base-kit': { offer_count: 1, networks: ['eip155:8453'], verified_payable: true, lowest_price_atomic: null },
      'mcp-seller': { offer_count: 1, networks: [], verified_payable: true, lowest_price_atomic: null },
      mixed: { offer_count: 2, networks: ['eip155:8453', 'eip155:84532'], verified_payable: true, lowest_price_atomic: null },
      'sepolia-kit': { offer_count: 1, networks: ['eip155:84532'], verified_payable: true, lowest_price_atomic: null },
    })

    // On a 8453-only list the mixed merchant shows its Base offer alone.
    lists([BASE])
    const base = await app.inject({ method: 'GET', url: '/merchants', headers: dashboard() })
    const mixed = (base.json().merchants as Array<{ slug: string }>).find((m) => m.slug === 'mixed')
    expect(mixed).toMatchObject({ offer_count: 1, networks: ['eip155:8453'] })
  })

  // ---- Chain scope: GET /merchants/{slug} ---------------------------------

  it('GET /merchants/{slug}: the page of a Base Sepolia HTTP merchant is a 404 off its chain', async () => {
    lists([BASE])
    expect((await app.inject({ method: 'GET', url: '/merchants/sepolia-kit' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/merchants/sepolia-kit', headers: dashboard() })).statusCode).toBe(404)
    lists([SEPOLIA, BASE])
    expect((await app.inject({ method: 'GET', url: '/merchants/sepolia-kit', headers: agent(BASE_AGENT_KEY) })).statusCode).toBe(404)

    lists([BASE])
    const page = await app.inject({ method: 'GET', url: '/merchants/sepolia-kit', headers: agent(SEPOLIA_AGENT_KEY) })
    expect(page.statusCode).toBe(200)
    expectMatchesSpec('GET', '/merchants/{slug}', page.json())
    expect(page.json().merchant).toMatchObject({ slug: 'sepolia-kit', offer_count: 1, networks: ['eip155:84532'], verified_payable: true })
    expect(page.json().offers).toHaveLength(1)
    expect(page.json().offers[0]).toMatchObject({
      id: seeded.sepoliaId,
      protocol: 'http',
      source: 'ingestion',
      network: 'eip155:84532',
      resource_url: 'https://sepolia-kit.example/v3/compat/chat/completions',
      price_atomic: null,
    })
    // No recipient: a self-submitted row gives its merchant no funding target.
    expect(page.json().funding).toEqual([])
  })

  it('GET /merchants/{slug}: a merchant with offers on two chains shows the HTTP row only where its chain is listed', async () => {
    const offers = async (headers?: Record<string, string>) => {
      const res = await app.inject({ method: 'GET', url: '/merchants/mixed', headers })
      expect(res.statusCode).toBe(200)
      return (res.json().offers as Entry[]).map((o) => o.name).sort()
    }
    lists([BASE])
    expect(await offers(dashboard())).toEqual(['Mixed operator offer'])
    expect(await offers()).toEqual(['Mixed operator offer'])
    expect(await offers(agent(BASE_AGENT_KEY))).toEqual(['Mixed operator offer'])
    expect(await offers(agent(SEPOLIA_AGENT_KEY))).toEqual(['Mixed chat'])
    lists([SEPOLIA, BASE])
    expect(await offers(dashboard())).toEqual(['Mixed chat', 'Mixed operator offer'])
    expect(await offers(agent(BASE_AGENT_KEY))).toEqual(['Mixed operator offer'])

    // The funding target is the operator row's and only that: the HTTP row
    // adds no chain and no recipient to it.
    const page = await app.inject({ method: 'GET', url: '/merchants/mixed', headers: dashboard() })
    expect(page.json().funding).toEqual([
      expect.objectContaining({ network: 'eip155:8453', chain_id: 8453, pay_to: '0x' + 'aa'.repeat(20) }),
    ])
  })

  it('GET /merchants/{slug}: an MCP ingestion merchant’s page is unchanged on any list', async () => {
    for (const ids of [[BASE], [SEPOLIA]]) {
      lists(ids)
      const page = await app.inject({ method: 'GET', url: '/merchants/mcp-seller', headers: dashboard() })
      expect(page.statusCode).toBe(200)
      expect(page.json().offers.map((o: Entry) => [o.id, o.protocol, o.network])).toEqual([[seeded.mcpId, 'mcp', null]])
    }
    lists([SEPOLIA])
    const agentPage = await app.inject({ method: 'GET', url: '/merchants/mcp-seller', headers: agent(BASE_AGENT_KEY) })
    expect(agentPage.statusCode).toBe(200)
    expect(agentPage.json().offers).toHaveLength(1)
  })

  // ---- No recipient --------------------------------------------------------

  it('an ingestion row carries no pay_to: not on the row, not on the wire, not as a funding target', async () => {
    lists([SEPOLIA, BASE])
    // The table has no such column.
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'catalog_submissions' AND table_schema = current_schema()`,
    )
    expect(columns.rows.map((c) => c.column_name).filter((name) => /pay_?to|recipient|price|amount|asset/i.test(name))).toEqual([])

    // No ingestion entry on the wire has the key, in the list or by id.
    for (const entry of (await catalog(dashboard())).filter((e) => e.source === 'ingestion')) {
      expect(Object.keys(entry), entry.name).not.toContain('pay_to')
      expect(JSON.stringify(entry), entry.name).not.toMatch(/pay_?to/i)
    }
    const byId = await app.inject({ method: 'GET', url: `/catalog/${seeded.sepoliaId}`, headers: dashboard() })
    expect(JSON.stringify(byId.json())).not.toMatch(/pay_?to/i)

    // The pin behind merchant-locked budgets reads `merchant_catalog` only:
    // the self-submitted merchants have no row there and no funding target.
    const pinned = await db.query<{ slug: string }>(
      `SELECT m.slug FROM merchant_catalog mc JOIN merchants m ON m.id = mc.merchant_id WHERE mc.pay_to IS NOT NULL`,
    )
    expect(pinned.rows.map((r) => r.slug)).toEqual(['mixed'])
    for (const slug of ['sepolia-kit', 'base-kit']) {
      const page = await app.inject({ method: 'GET', url: `/merchants/${slug}`, headers: dashboard() })
      expect(page.json().funding, slug).toEqual([])
    }
    for (const table of ['merchant_catalogue_sources', 'merchant_products']) {
      const count = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)
      expect(count.rows[0].n, table).toBe('0')
    }
  })
})
