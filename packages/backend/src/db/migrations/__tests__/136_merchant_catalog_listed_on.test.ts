/**
 * Real-Postgres proof for migration 136 — `merchant_catalog.listed_on`, and
 * the Circle index that writes it. No mocks for what the database does
 * (#1219's rule): the CHECK, the backfill, `down()`, the discovery cron's
 * write, the website grouping among Circle-founded merchants, and the
 * merchant listing's `listed_on` aggregate all run against the real tables.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import db from '../../../db.js'
import {
  assertWorkerSchemaAtHead,
  describeDb,
  initDbHarness,
  resetDb,
  withMigrationReverted,
} from '../../../infra/__tests__/helpers/db-harness.js'
import {
  CATALOG_ROW_WITH_MERCHANT_SELECT,
  getMerchantBySlug,
  listMerchants,
  type CatalogRowWithMerchant,
} from '../../../infra/repositories/merchants.js'
import type { CatalogRow } from '../../../modules/catalog/merchant-catalog.js'
import { ingestDiscoveredCatalog } from '../../../modules/catalog/catalog-discovery.js'
import { serialize } from '../../../routes/catalog.js'
import { serializeMerchant } from '../../../routes/merchants.js'
import { down, up, version } from '../136_merchant_catalog_listed_on.js'

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const PAY_TO = '0x' + '11'.repeat(20)
const ACCEPT = { scheme: 'exact', network: 'eip155:8453', asset: BASE_USDC, amount: '20000', payTo: PAY_TO }

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
}

async function seedMerchant(slug: string, website: string | null = null): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO merchants (slug, name, website) VALUES ($1, $1, $2) RETURNING id`,
    [slug, website],
  )
  return rows[0].id
}

async function seedRow(
  merchantId: string,
  resourceUrl: string,
  source: 'operator' | 'bazaar' = 'operator',
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO merchant_catalog
       (name, description, category, resource_url, rail, protocol, tool_name,
        price_display, price_atomic, asset, network, status, verified_at, merchant_id, source)
     VALUES ('Row', 'A row.', 'api', $1, 'x402', 'http', NULL,
             '0.02 USDC', '20000', 'USDC', 'eip155:8453', 'active', now(), $2, $3)
     RETURNING id`,
    [resourceUrl, merchantId, source],
  )
  return rows[0].id
}

async function listedOnOf(id: string): Promise<string | null> {
  const { rows } = await db.query<{ listed_on: string | null }>(
    `SELECT listed_on FROM merchant_catalog WHERE id = $1`,
    [id],
  )
  return rows[0].listed_on
}

/** A fetch that serves one Circle index page and a payable 402 for every resource. */
function circleFetch(items: unknown[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/discovery/resources')) {
      return new Response(
        JSON.stringify({ x402Version: 2, items, pagination: { limit: 100, offset: 0, total: items.length } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(null, {
      status: 402,
      headers: { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [ACCEPT] }) },
    })
  }) as typeof fetch
}

function circleItem(resource: string, website: string, providerName = 'Data Example') {
  return {
    resource,
    type: 'http',
    accepts: [ACCEPT],
    metadata: {
      description: `Endpoint at ${resource}`,
      provider: { name: providerName, description: 'Provider record.', website, category: 'FINANCIAL_ANALYSIS' },
    },
  }
}

async function merchantIdOf(resourceUrl: string): Promise<string> {
  const { rows } = await db.query<{ merchant_id: string }>(
    `SELECT merchant_id FROM merchant_catalog WHERE resource_url = $1`,
    [resourceUrl],
  )
  return rows[0].merchant_id
}

describeDb('migration 136: merchant_catalog.listed_on', () => {
  beforeAll(async () => {
    await initDbHarness()
  })

  afterAll(assertWorkerSchemaAtHead)

  // Read the column as THIS file's up() builds it (see the 117 suite).
  beforeEach(async () => {
    await resetDb()
    await down(db as never)
    await up(db as never)
  })

  it('names itself', () => {
    expect(version).toBe('136_merchant_catalog_listed_on')
  })

  it('keeps the vocabulary closed and leaves a row without the column null', async () => {
    const id = await seedRow(await seedMerchant('m136-a'), 'https://operator-136.example/paid')
    expect(await listedOnOf(id)).toBeNull()
    for (const value of ['bazaar', 'Circle', 'aws', '']) {
      const refusal = await db
        .query(`UPDATE merchant_catalog SET listed_on = $1 WHERE id = $2`, [value, id])
        .then(
          () => null,
          (err: { code?: string }) => err,
        )
      expect(refusal?.code, value).toBe('23514')
    }
    for (const value of ['circle', 'x402_bazaar']) {
      await db.query(`UPDATE merchant_catalog SET listed_on = $1 WHERE id = $2`, [value, id])
      expect(await listedOnOf(id)).toBe(value)
    }
  })

  it('backfills x402_bazaar onto every earlier bazaar row and nothing else, idempotently; down() drops the column', async () => {
    const merchantId = await seedMerchant('m136-b')
    await withMigrationReverted(
      () => down(db as never),
      async () => {
        const { rows: cols } = await db.query(
          `SELECT 1 FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'merchant_catalog' AND column_name = 'listed_on'`,
        )
        expect(cols).toHaveLength(0)

        const bazaarId = await seedRow(merchantId, 'https://bazaar-136.example/paid', 'bazaar')
        const operatorId = await seedRow(merchantId, 'https://operator-136.example/paid', 'operator')
        await up(db as never)
        expect(await listedOnOf(bazaarId)).toBe('x402_bazaar')
        expect(await listedOnOf(operatorId)).toBeNull()

        await db.query(`UPDATE merchant_catalog SET listed_on = 'circle' WHERE id = $1`, [bazaarId])
        await up(db as never)
        expect(await listedOnOf(bazaarId)).toBe('circle')
      },
      () => up(db as never),
    )
  })

  it('Circle discovery writes listed_on circle, groups one provider across hosts, and the listing credits it', async () => {
    const a = 'https://aero.data-136.example/pool'
    const b = 'https://africa.data-136.example/pool'
    const fetchStub = circleFetch([
      circleItem(a, 'https://www.data-136.example'),
      circleItem(b, 'https://data-136.example/'),
    ])

    const result = await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(result.ingested).toBe(2)

    const merchantId = await merchantIdOf(a)
    expect(await merchantIdOf(b)).toBe(merchantId)

    const { rows } = await db.query<CatalogRow & CatalogRowWithMerchant>(
      `${CATALOG_ROW_WITH_MERCHANT_SELECT} WHERE mc.resource_url = $1`,
      [a],
    )
    expect(serialize(rows[0])).toMatchObject({ source: 'bazaar', listed_on: 'circle', domain_verified: false })

    const listed = (await listMerchants({ chainIds: [8453], includeProspects: false })).find((m) => m.id === merchantId)
    expect(listed).toBeDefined()
    expect(serializeMerchant(listed!)).toMatchObject({
      name: 'Data Example',
      website: 'https://www.data-136.example/',
      offer_count: 2,
      listed_on: ['circle'],
    })
    const bySlug = await getMerchantBySlug(listed!.slug, [8453])
    expect(bySlug?.listed_on).toEqual(['circle'])
  })

  it('never groups a listing served from outside the claimed website, and drops the unbacked claim', async () => {
    const real = 'https://aero.data-136.example/pool'
    const spoof = 'https://evil-136.example/x'
    const later = 'https://africa.data-136.example/pool'
    // The spoof comes first: kept, its claim would found the merchant the
    // real provider's hosts group into.
    const fetchStub = circleFetch([
      circleItem(spoof, 'https://data-136.example', 'Spoofed Name'),
      circleItem(real, 'https://data-136.example'),
      circleItem(later, 'https://data-136.example'),
    ])

    const result = await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(result.ingested).toBe(3)

    const spoofMerchant = await merchantIdOf(spoof)
    const realMerchant = await merchantIdOf(real)
    expect(realMerchant).not.toBe(spoofMerchant)
    expect(await merchantIdOf(later)).toBe(realMerchant)
    const { rows } = await db.query<{ website: string | null }>(`SELECT website FROM merchants WHERE id = $1`, [
      spoofMerchant,
    ])
    expect(rows[0].website).toBeNull()
  })

  it('never groups a Circle listing into an operator-curated merchant that shares the website', async () => {
    const curatedId = await seedMerchant('m136-curated', 'https://www.data-136.example')
    await seedRow(curatedId, 'https://api.data-136.example/curated', 'operator')
    const listing = 'https://other.data-136.example/pool'
    const fetchStub = circleFetch([circleItem(listing, 'https://data-136.example')])

    const result = await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(result.ingested).toBe(1)
    expect(await merchantIdOf(listing)).not.toBe(curatedId)
  })

  it('never groups into a curated merchant even after a Circle listing joined it by host', async () => {
    const curatedId = await seedMerchant('m136-curated-2', 'https://www.data-136.example')
    await seedRow(curatedId, 'https://api.data-136.example/curated', 'operator')
    // Same host as the curated row: the host rule joins it, so the curated
    // merchant now holds a Circle row too.
    const onHost = 'https://api.data-136.example/listed'
    const elsewhere = 'https://other.data-136.example/pool'
    const fetchStub = circleFetch([
      circleItem(onHost, 'https://data-136.example'),
      circleItem(elsewhere, 'https://data-136.example'),
    ])

    await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(await merchantIdOf(onHost)).toBe(curatedId)
    expect(await merchantIdOf(elsewhere)).not.toBe(curatedId)

    // The curated merchant is not credited to the index: its description is
    // the operator's, not the seller's.
    const curated = (await listMerchants({ chainIds: [8453], includeProspects: false })).find((m) => m.id === curatedId)
    expect(curated?.offer_count).toBe(2)
    expect(curated?.listed_on).toEqual([])
  })

  it('never credits a curated merchant whose operator rows are delisted or on a chain not listed', async () => {
    const delistedId = await seedMerchant('m136-delisted')
    const op = await seedRow(delistedId, 'https://dl-136.example/curated', 'operator')
    await db.query(`UPDATE merchant_catalog SET status = 'delisted' WHERE id = $1`, [op])
    const otherChainId = await seedMerchant('m136-otherchain')
    const op2 = await seedRow(otherChainId, 'https://oc-136.example/curated', 'operator')
    await db.query(`UPDATE merchant_catalog SET network = 'eip155:84532' WHERE id = $1`, [op2])
    const fetchStub = circleFetch([
      circleItem('https://dl-136.example/listed', 'https://dl-136.example'),
      circleItem('https://oc-136.example/listed', 'https://oc-136.example'),
    ])

    await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(await merchantIdOf('https://dl-136.example/listed')).toBe(delistedId)
    expect(await merchantIdOf('https://oc-136.example/listed')).toBe(otherChainId)
    const listed = await listMerchants({ chainIds: [8453], includeProspects: false })
    for (const id of [delistedId, otherChainId]) {
      const m = listed.find((row) => row.id === id)
      expect(m?.offer_count).toBe(1)
      expect(m?.listed_on).toEqual([])
    }
  })

  it('never groups into, or credits, a self-submitted merchant that shares the website', async () => {
    const submittedId = await seedMerchant('m136-submitted', 'https://data-136.example')
    const circleRow = await seedRow(submittedId, 'https://sub.data-136.example/listed', 'bazaar')
    await db.query(`UPDATE merchant_catalog SET listed_on = 'circle' WHERE id = $1`, [circleRow])
    await db.query(
      `INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token, merchant_id)
       VALUES ('sub.data-136.example', 'https://sub.data-136.example/own', 'failed', '127.0.0.1', 'tok-136', $1)`,
      [submittedId],
    )
    const listing = 'https://other.data-136.example/pool'
    const fetchStub = circleFetch([circleItem(listing, 'https://data-136.example')])

    await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(await merchantIdOf(listing)).not.toBe(submittedId)
    const m = (await listMerchants({ chainIds: [8453], includeProspects: false })).find((row) => row.id === submittedId)
    expect(m?.listed_on).toEqual([])
  })

  it('never groups into a merchant only the Bazaar founded, even with the same website', async () => {
    const bazaarId = await seedMerchant('m136-bazaar', 'https://data-136.example')
    const bazaarRow = await seedRow(bazaarId, 'https://bz.data-136.example/paid', 'bazaar')
    await db.query(`UPDATE merchant_catalog SET listed_on = 'x402_bazaar' WHERE id = $1`, [bazaarRow])
    const listing = 'https://other.data-136.example/pool'
    const fetchStub = circleFetch([circleItem(listing, 'https://data-136.example')])

    await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(await merchantIdOf(listing)).not.toBe(bazaarId)
  })

  it('still joins the merchant that already answers on the host, as the host rule always did', async () => {
    const ownerId = await seedMerchant('m136-owner')
    await seedRow(ownerId, 'https://shared-136.example/curated', 'operator')
    const listing = 'https://shared-136.example/new'
    const fetchStub = circleFetch([circleItem(listing, 'https://elsewhere-136.example')])

    await ingestDiscoveredCatalog(db, fetchStub, 100, undefined, fetchStub, { index: 'circle' })
    expect(await merchantIdOf(listing)).toBe(ownerId)
  })
})
