import type { PoolClient } from 'pg'

export const version = '136_merchant_catalog_listed_on'

/**
 * 136 — which public x402 index a discovered `merchant_catalog` row came from.
 *
 * Discovery reads two indexes since this migration: Coinbase's x402 Bazaar
 * and Circle's Agent Marketplace Discovery API
 * (`modules/catalog/catalog-discovery.ts`). Both hand Haven a seller's own
 * name and description, so both rows keep `source = 'bazaar'` — that column
 * (migration 117) is the TRUST class every reader already acts on: seller
 * asserted, listed by a third-party index, not operator-curated. What a buyer
 * also needs is WHERE the listing came from, so the marketplace can credit
 * the index and link back to it. That is a different fact, so it is a
 * different column rather than a third `source` value: widening `source`
 * would have changed a published wire enum (`CatalogEntry.source`, the SDK's
 * `verified: 'operator'` filter) for no gain in trust information.
 *
 * `listed_on` is `'x402_bazaar'`, `'circle'` or NULL (an operator row, or a
 * row written by anything that is not discovery). The CHECK keeps the
 * vocabulary closed; adding an index means adding its value here.
 *
 * Backfill: every `source = 'bazaar'` row before this migration was written
 * by the Bazaar discovery cron, its only writer of that value, so those rows
 * get `'x402_bazaar'`. Deterministic, not a heuristic.
 */
export async function up(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE merchant_catalog
      ADD COLUMN IF NOT EXISTS listed_on TEXT NULL
        CHECK (listed_on IN ('x402_bazaar', 'circle'))
  `)
  await client.query(`
    UPDATE merchant_catalog SET listed_on = 'x402_bazaar'
    WHERE source = 'bazaar' AND listed_on IS NULL
  `)
}

export async function down(client: PoolClient): Promise<void> {
  await client.query(`ALTER TABLE merchant_catalog DROP COLUMN IF EXISTS listed_on`)
}
