/**
 * Real-Postgres tests for the plain-HTTP half of the `catalog_submissions`
 * repository (#5249, migration 136). No mocks — the claims are about what the
 * statements write and which rows a chain scope returns.
 */
import { beforeEach, expect, it } from 'vitest'
import db from '../../../db.js'
import { describeDb, initDbHarness, resetDb } from '../../__tests__/helpers/db-harness.js'
import {
  getCatalogSubmission,
  insertCatalogSubmission,
  listOwnershipVerifiedCatalogSubmissions,
  listVerifiedCatalogSubmissions,
  listVerifiedCatalogSubmissionsDueForRecheck,
  listVerifiedCatalogSubmissionsForMerchant,
  markCatalogSubmissionOwnershipVerified,
  markCatalogSubmissionVerifiedPayable,
  setCatalogSubmissionMerchant,
  submissionInChainScope,
  type VerifiedHttpCallShape,
} from '../catalog-submissions.js'
import { findOrCreateMerchantByHost, getMerchantBySlug, listMerchantFundingTargets, listMerchants } from '../merchants.js'

let n = 0

async function ownershipVerified(hostname: string): Promise<string> {
  n += 1
  const created = await insertCatalogSubmission({
    hostname,
    resource_url: `https://${hostname}/submitted`,
    submitter_ip: '127.0.0.1',
    verify_token: `tok-${n}`,
    queueCap: 10_000,
  })
  expect(created).not.toBeNull()
  expect(await markCatalogSubmissionOwnershipVerified(created!.id, 'ab'.repeat(32))).toBe(true)
  return created!.id
}

const shape = (network: string, over: Partial<VerifiedHttpCallShape> = {}): VerifiedHttpCallShape => ({
  probedUrl: 'https://kit.example/v1/chat',
  httpMethod: 'POST',
  bodyExample: { model: 'm', messages: [] },
  network,
  ...over,
})

/** A verified plain-HTTP row on `network`, attached to a merchant founded on its host. */
async function httpRow(hostname: string, network: string, merchantName: string): Promise<{ id: string; merchantId: string }> {
  const id = await ownershipVerified(hostname)
  const mark = await markCatalogSubmissionVerifiedPayable(id, {
    name: `${merchantName} product`,
    description: 'A product.',
    entrypoint: 'product-1',
    http: shape(network, { probedUrl: `https://${hostname}/v1/chat` }),
  })
  expect(mark).not.toBeNull()
  const merchant = await findOrCreateMerchantByHost(hostname, { name: merchantName })
  await setCatalogSubmissionMerchant(id, merchant.id)
  return { id, merchantId: merchant.id }
}

async function mcpRow(hostname: string, merchantName: string): Promise<{ id: string; merchantId: string }> {
  const id = await ownershipVerified(hostname)
  await markCatalogSubmissionVerifiedPayable(id, { name: `${merchantName} tool`, description: null, entrypoint: 'tool' })
  const merchant = await findOrCreateMerchantByHost(hostname, { name: merchantName })
  await setCatalogSubmissionMerchant(id, merchant.id)
  return { id, merchantId: merchant.id }
}

const raw = async (id: string): Promise<Record<string, unknown>> =>
  (await db.query(`SELECT * FROM catalog_submissions WHERE id = $1`, [id])).rows[0] as Record<string, unknown>

describeDb('catalog_submissions repository: the plain-HTTP call shape (#5249)', () => {
  beforeEach(async () => {
    await initDbHarness()
    await resetDb()
  })

  it('the probe-stage lists carry the hostname the plain-HTTP path needs', async () => {
    const id = await ownershipVerified('kit.example')
    expect(await listOwnershipVerifiedCatalogSubmissions()).toEqual([
      { id, hostname: 'kit.example', resource_url: 'https://kit.example/submitted' },
    ])
    await markCatalogSubmissionVerifiedPayable(id, { name: 'n', description: null, entrypoint: 'e', http: shape('eip155:84532') })
    await db.query(`UPDATE catalog_submissions SET last_verified_at = now() - interval '2 days' WHERE id = $1`, [id])
    // #5262: a listed row due for its visit also carries what the proof check needs.
    expect(await listVerifiedCatalogSubmissionsDueForRecheck(new Date(Date.now() - 86_400_000))).toEqual([
      {
        id,
        hostname: 'kit.example',
        resource_url: 'https://kit.example/submitted',
        verify_token: expect.any(String),
        created_at: expect.anything(),
        proof_sha256: 'ab'.repeat(32),
        proof_seen_at: expect.anything(),
      },
    ])
  })

  it('an HTTP success writes the call shape and leaves resource_url as submitted', async () => {
    const id = await ownershipVerified('kit.example')
    const mark = await markCatalogSubmissionVerifiedPayable(id, {
      name: 'Chat',
      description: 'One chat completion.',
      entrypoint: 'chat-1',
      http: shape('eip155:84532'),
    })
    expect(mark).toMatchObject({ id, hostname: 'kit.example', merchant_id: null })
    expect(await raw(id)).toMatchObject({
      status: 'verified_payable',
      resource_url: 'https://kit.example/submitted',
      name: 'Chat',
      description: 'One chat completion.',
      entrypoint: 'chat-1',
      protocol: 'http',
      probed_url: 'https://kit.example/v1/chat',
      http_method: 'POST',
      body_example: { model: 'm', messages: [] },
      network: 'eip155:84532',
    })
    const detail = await getCatalogSubmission(id)
    expect(detail).toMatchObject({
      protocol: 'http',
      probed_url: 'https://kit.example/v1/chat',
      http_method: 'POST',
      body_example: { model: 'm', messages: [] },
      network: 'eip155:84532',
    })
  })

  it('a GET shape stores a NULL body, not a JSON null', async () => {
    const id = await ownershipVerified('kit.example')
    await markCatalogSubmissionVerifiedPayable(id, {
      name: 'Ping',
      description: null,
      entrypoint: 'ping',
      http: shape('eip155:84532', { httpMethod: 'GET', bodyExample: null }),
    })
    const { rows } = await db.query<{ is_sql_null: boolean }>(
      `SELECT body_example IS NULL AS is_sql_null FROM catalog_submissions WHERE id = $1`,
      [id],
    )
    expect(rows[0].is_sql_null).toBe(true)
  })

  it('every success overwrites the shape: an MCP success after an HTTP one clears it, and the reverse sets it', async () => {
    const id = await ownershipVerified('kit.example')
    await markCatalogSubmissionVerifiedPayable(id, { name: 'Chat', description: 'd', entrypoint: 'chat-1', http: shape('eip155:84532') })
    await markCatalogSubmissionVerifiedPayable(id, { name: 'Tool', description: null, entrypoint: 'tool' })
    expect(await raw(id)).toMatchObject({
      name: 'Tool',
      description: null,
      entrypoint: 'tool',
      protocol: 'mcp',
      probed_url: null,
      http_method: null,
      body_example: null,
      network: null,
    })
    await markCatalogSubmissionVerifiedPayable(id, {
      name: 'Chat 2',
      description: 'd2',
      entrypoint: 'chat-2',
      http: shape('eip155:8453', { httpMethod: 'GET', bodyExample: null, probedUrl: 'https://kit.example/two' }),
    })
    expect(await raw(id)).toMatchObject({
      name: 'Chat 2',
      entrypoint: 'chat-2',
      protocol: 'http',
      probed_url: 'https://kit.example/two',
      http_method: 'GET',
      body_example: null,
      network: 'eip155:8453',
    })
  })

  it('the listing scopes a plain-HTTP row to its network and never scopes an MCP row', async () => {
    const sepolia = await httpRow('sepolia-kit.example', 'eip155:84532', 'Sepolia Kit')
    const base = await httpRow('base-kit.example', 'eip155:8453', 'Base Kit')
    const mcp = await mcpRow('mcp.example', 'Mcp Seller')
    const ids = async (scope: number[] | null) => (await listVerifiedCatalogSubmissions(scope)).map((r) => r.id).sort()

    expect(await ids(null)).toEqual([sepolia.id, base.id, mcp.id].sort())
    expect(await ids([8453])).toEqual([base.id, mcp.id].sort())
    expect(await ids([84532])).toEqual([sepolia.id, mcp.id].sort())
    expect(await ids([84532, 8453])).toEqual([sepolia.id, base.id, mcp.id].sort())
    // A scope that names neither network still lists the MCP row.
    expect(await ids([1])).toEqual([mcp.id])
    // An EMPTY scope is not "every chain": it lists no plain-HTTP row.
    expect(await ids([])).toEqual([mcp.id])

    const listed = (await listVerifiedCatalogSubmissions([84532])).find((r) => r.id === sepolia.id)!
    expect(listed).toMatchObject({
      protocol: 'http',
      probed_url: 'https://sepolia-kit.example/v1/chat',
      http_method: 'POST',
      body_example: { model: 'm', messages: [] },
      network: 'eip155:84532',
      merchant_slug: 'sepolia-kit',
    })
  })

  it('a merchant’s own listing applies the same scope', async () => {
    const sepolia = await httpRow('sepolia-kit.example', 'eip155:84532', 'Sepolia Kit')
    const mcp = await mcpRow('mcp.example', 'Mcp Seller')
    expect((await listVerifiedCatalogSubmissionsForMerchant(sepolia.merchantId, null)).map((r) => r.id)).toEqual([sepolia.id])
    expect((await listVerifiedCatalogSubmissionsForMerchant(sepolia.merchantId, [84532])).map((r) => r.id)).toEqual([sepolia.id])
    expect(await listVerifiedCatalogSubmissionsForMerchant(sepolia.merchantId, [8453])).toEqual([])
    expect((await listVerifiedCatalogSubmissionsForMerchant(mcp.merchantId, [8453])).map((r) => r.id)).toEqual([mcp.id])
  })

  it('submissionInChainScope is the same rule for one row', () => {
    const http = { protocol: 'http' as const, network: 'eip155:84532' }
    expect(submissionInChainScope(http, null)).toBe(true)
    expect(submissionInChainScope(http, [84532])).toBe(true)
    expect(submissionInChainScope(http, [8453, 84532])).toBe(true)
    expect(submissionInChainScope(http, [8453])).toBe(false)
    expect(submissionInChainScope(http, [])).toBe(false)
    // An http row with no network is in no named scope.
    expect(submissionInChainScope({ protocol: 'http', network: null }, [84532])).toBe(false)
    // An MCP row is never scoped.
    expect(submissionInChainScope({ protocol: 'mcp', network: null }, [8453])).toBe(true)
    expect(submissionInChainScope({ protocol: 'mcp', network: null }, [])).toBe(true)
  })

  it('merchant aggregates count a plain-HTTP row only on its network, and name that network', async () => {
    const sepolia = await httpRow('sepolia-kit.example', 'eip155:84532', 'Sepolia Kit')
    await mcpRow('mcp.example', 'Mcp Seller')
    // A merchant with an operator offer on Base and a plain-HTTP row on Base Sepolia.
    const mixed = await httpRow('mixed.example', 'eip155:84532', 'Mixed')
    await db.query(
      `INSERT INTO merchant_catalog
         (name, description, category, resource_url, rail, protocol, tool_name, network, status, verified_at, merchant_id)
       VALUES ('Mixed offer', 'x', 'api', 'https://mixed.example/op', 'x402', 'http', NULL, 'eip155:8453', 'active', now(), $1)`,
      [mixed.merchantId],
    )
    const bySlug = async (scope: number[] | null) =>
      Object.fromEntries(
        (await listMerchants({ chainIds: scope, includeProspects: false })).map((m) => [
          m.slug,
          { offer_count: m.offer_count, networks: m.networks, verified_payable: m.verified_payable },
        ]),
      )

    expect(await bySlug([8453])).toEqual({
      'mcp-seller': { offer_count: 1, networks: [], verified_payable: true },
      mixed: { offer_count: 1, networks: ['eip155:8453'], verified_payable: true },
    })
    expect(await bySlug([84532])).toEqual({
      'mcp-seller': { offer_count: 1, networks: [], verified_payable: true },
      mixed: { offer_count: 1, networks: ['eip155:84532'], verified_payable: true },
      'sepolia-kit': { offer_count: 1, networks: ['eip155:84532'], verified_payable: true },
    })
    expect(await bySlug([84532, 8453])).toEqual({
      'mcp-seller': { offer_count: 1, networks: [], verified_payable: true },
      mixed: { offer_count: 2, networks: ['eip155:8453', 'eip155:84532'], verified_payable: true },
      'sepolia-kit': { offer_count: 1, networks: ['eip155:84532'], verified_payable: true },
    })
    expect((await bySlug(null))['sepolia-kit']).toEqual({ offer_count: 1, networks: ['eip155:84532'], verified_payable: true })

    // The by-slug read answers from the same aggregates.
    expect(await getMerchantBySlug('sepolia-kit', [8453])).toMatchObject({ offer_count: 0, networks: [], verified_payable: false })
    expect(await getMerchantBySlug('sepolia-kit', [84532])).toMatchObject({
      offer_count: 1,
      networks: ['eip155:84532'],
      verified_payable: true,
    })
    expect(await getMerchantBySlug('mixed', [84532, 8453])).toMatchObject({
      offer_count: 2,
      networks: ['eip155:8453', 'eip155:84532'],
    })

    // No recipient anywhere: a self-submitted row gives its merchant no
    // funding target, on its own network or on every chain.
    expect(await listMerchantFundingTargets(sepolia.merchantId, [84532])).toEqual([])
    expect(await listMerchantFundingTargets(sepolia.merchantId, null)).toEqual([])
  })
})
