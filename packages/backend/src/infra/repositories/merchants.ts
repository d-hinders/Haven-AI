/**
 * Merchants — the sell side the catalog rows belong to (#3078, epic #3077).
 *
 * Read paths for the marketplace (`GET /merchants`, `GET /merchants/{slug}`)
 * and the ONE write path every catalog writer shares:
 * `findOrCreateMerchantByHost`. The Bazaar discovery cron and the ingestion
 * lifecycle both go through it, so `merchant_catalog.merchant_id NOT NULL`
 * (migration 088) holds by construction — a writer that forgot would throw
 * at the database, not list an orphan.
 *
 * The hostname is the find key: a merchant is whoever answers on that host.
 * A curated merchant seeded on two hosts (Ampersend, the demo store) is found
 * on either, and a third-party submission on a curated merchant's host joins
 * that merchant rather than founding a look-alike — the host proves the
 * seller and `verified_payable` proves the offer.
 */
import pool from '../../db.js'
import type { Executor } from '../transaction.js'
import { HOST_OF_URL_SQL, hostOfUrl, siteOfColumnSql, siteOfUrl } from '../../db/url-host.js'
import { CHAIN_REGISTRY } from '@haven_ai/core'

export type MerchantListingStatus = 'live' | 'coming_soon'

/**
 * Every wire form "USDC" takes in `merchant_catalog.asset` (#3980): most rows
 * carry the symbol, the Ampersend seeds carry Circle's canonical contract
 * address (`088_merchants.ts`). Derived from core's chain registry — the same
 * addresses the wallet pays with — so a chain added there is matched here
 * without a second hand-maintained list. Compared lowercased on both sides:
 * asset strings come from merchant operators, not from this codebase.
 */
export const USDC_ASSET_IDENTIFIERS: readonly string[] = (() => {
  const ids = new Set<string>(['usdc'])
  for (const chain of Object.values(CHAIN_REGISTRY)) {
    for (const token of chain.tokens) {
      if (token.symbol.toUpperCase() === 'USDC' && token.address) {
        ids.add(token.address.toLowerCase())
      }
    }
  }
  return [...ids]
})()

/**
 * The merchant columns every catalog read joins onto a `merchant_catalog`
 * row (#3078). One SELECT fragment for the catalog list, the detail and the
 * merchant page, so the three cannot disagree about which columns make a
 * `merchant`. `LEFT JOIN`, not inner: the column is NOT NULL after
 * migration 088, but a test fixture or a mocked query may hand the
 * serializer a row without the joined fields, and the entry then carries
 * `merchant: null` rather than a crash.
 */
export const CATALOG_ROW_WITH_MERCHANT_SELECT = `
  SELECT mc.*,
         m.slug AS merchant_slug,
         m.name AS merchant_name,
         m.listing_status AS merchant_listing_status,
         m.is_test_merchant AS merchant_is_test_merchant
  FROM merchant_catalog mc
  LEFT JOIN merchants m ON m.id = mc.merchant_id`

/** A catalog row's joined merchant columns (absent on a bare row). */
export interface CatalogRowWithMerchant {
  merchant_id?: string | null
  merchant_slug?: string | null
  merchant_name?: string | null
  merchant_listing_status?: MerchantListingStatus | null
  merchant_is_test_merchant?: boolean | null
}

/**
 * A merchant's non-delisted operator offers on the given chains (`null` =
 * every chain), with the merchant columns joined — the operator half of
 * `GET /merchants/{slug}`.
 */
export async function listOperatorOffersForMerchant<Row extends CatalogRowWithMerchant>(
  merchantId: string,
  chainIds: number[] | null,
  db: Executor = pool,
): Promise<Row[]> {
  const conditions = [`mc.merchant_id = $1`, `mc.status != 'delisted'`]
  const values: unknown[] = [merchantId]
  if (chainIds !== null) {
    values.push(chainIds.map((id) => `eip155:${id}`))
    conditions.push(`mc.network = ANY($${values.length}::text[])`)
  }
  const result = await db.query<Row>(
    `${CATALOG_ROW_WITH_MERCHANT_SELECT}
     WHERE ${conditions.join(' AND ')}
     ORDER BY mc.status = 'active' DESC, mc.name ASC, mc.id ASC`,
    values,
  )
  return result.rows
}

export interface MerchantRow {
  id: string
  slug: string
  name: string
  description: string
  website: string | null
  logo_url: string | null
  category: string
  country: string | null
  listing_status: MerchantListingStatus
  is_test_merchant: boolean
  created_at: string
  updated_at: string
}

/** A merchant as the listing shows it: the row plus what its offers say. */
export interface MerchantListingRow extends MerchantRow {
  /** Non-delisted offers on the listed chains, both halves. */
  offer_count: number
  /** Distinct `network` values of those offers (ingestion rows carry none). */
  networks: string[]
  /** Any offer verified payable (operator: active + verified_at; ingestion: always). */
  verified_payable: boolean
  /**
   * The lowest USDC price among those offers in atomic units (#3980), or null
   * when none of them names one — the marketplace card's "From <price> USDC".
   */
  lowest_price_atomic: string | null
  /**
   * The public indexes those offers were listed on (migration 136), sorted —
   * the marketplace's "Listed on Circle Agent Marketplace" credit. Empty
   * unless every catalog row the merchant has, on any chain and in any status,
   * is an index listing (`source = 'bazaar'`) and it has no submission: the credit comes with "the description is the
   * seller's own", which is false for a curated merchant an index row joined
   * by host.
   */
  listed_on: string[]
}

/**
 * The lowercased host of a URL by the ONE rule the SQL side uses
 * (`db/url-host.ts`), or null when it will not parse. Not `new URL()`: its
 * `hostname` punycodes an IDN and drops userinfo the way the regex does not,
 * and two definitions of the find key found two merchants for one row.
 */
export function merchantHostOf(resourceUrl: string): string | null {
  return hostOfUrl(resourceUrl)
}

/** A URL-safe slug from a display name; never empty. */
export function slugifyMerchantName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'merchant'
}

/**
 * The chain filter every listing applies on the operator half: `null` means
 * "every chain" (no marketplace list and no deploy list configured — a test
 * environment must never return zero rows by accident); ingestion rows carry
 * `network: null` and are never chain-filtered (routes/catalog.ts documents
 * why: an x402 endpoint is self-describing at pay time).
 */
export type ChainScope = number[] | null

function networksOf(chainIds: ChainScope): string[] | null {
  return chainIds === null ? null : chainIds.map((id) => `eip155:${id}`)
}

const MERCHANT_COLUMNS = `
  m.id, m.slug, m.name, m.description, m.website, m.logo_url, m.category, m.country,
  m.listing_status, m.is_test_merchant, m.created_at, m.updated_at`

/**
 * Offer aggregates per merchant: operator rows on the listed chains that are
 * not delisted, plus verified_payable submissions (any chain). `$1` is the
 * network list or NULL for "every chain"; `$2` is the set of `asset` values
 * that count as USDC (`USDC_ASSET_IDENTIFIERS`) — the data carries the symbol
 * on most rows and Circle's contract address on the Ampersend seeds, so the
 * lowest price matches both. The lowest price is read over the SAME rows the
 * count is: every non-delisted offer (a degraded offer is still listed),
 * whose `price_atomic` is a plain digit string (the value is the merchant's
 * own advertisement — a malformed one is excluded, not cast, the same
 * defensiveness `agentsThatCanPay` applies client-side) and whose asset is
 * USDC.
 * The original text wins through `array_agg ... ORDER BY numeric` — no
 * reformatting round-trip, and a lexicographic MIN over text would answer
 * "1000" over "900".
 */
const OFFER_AGGREGATES_SQL = `
  WITH operator AS (
    SELECT merchant_id,
           count(*)::int AS n,
           array_remove(array_agg(DISTINCT network), NULL) AS networks,
           array_remove(array_agg(DISTINCT listed_on ORDER BY listed_on), NULL) AS listed_on,
           bool_or(status = 'active' AND verified_at IS NOT NULL) AS any_verified,
           (array_agg(price_atomic ORDER BY price_atomic::numeric ASC) FILTER (
              WHERE price_atomic IS NOT NULL
                AND price_atomic ~ '^[0-9]+$'
                AND lower(COALESCE(asset, '')) = ANY($2::text[])
           ))[1] AS lowest_price_atomic
    FROM merchant_catalog
    WHERE status != 'delisted'
      AND ($1::text[] IS NULL OR network = ANY($1::text[]))
    GROUP BY merchant_id
  ),
  ingestion AS (
    SELECT merchant_id, count(*)::int AS n
    FROM catalog_submissions
    WHERE status = 'verified_payable' AND merchant_id IS NOT NULL
    GROUP BY merchant_id
  )`

const LIST_MERCHANTS_SQL = `
  ${OFFER_AGGREGATES_SQL}
  SELECT ${MERCHANT_COLUMNS},
         (COALESCE(o.n, 0) + COALESCE(i.n, 0)) AS offer_count,
         COALESCE(o.networks, ARRAY[]::text[]) AS networks,
         CASE WHEN NOT EXISTS (SELECT 1 FROM merchant_catalog c WHERE c.merchant_id = m.id AND c.source <> 'bazaar')
               AND NOT EXISTS (SELECT 1 FROM catalog_submissions s WHERE s.merchant_id = m.id)
              THEN COALESCE(o.listed_on, ARRAY[]::text[]) ELSE ARRAY[]::text[] END AS listed_on,
         (COALESCE(o.any_verified, false) OR COALESCE(i.n, 0) > 0) AS verified_payable,
         o.lowest_price_atomic
  FROM merchants m
  LEFT JOIN operator o ON o.merchant_id = m.id
  LEFT JOIN ingestion i ON i.merchant_id = m.id
  WHERE (m.listing_status = 'live' AND (COALESCE(o.n, 0) + COALESCE(i.n, 0)) > 0)
     OR ($3::boolean AND m.listing_status = 'coming_soon')
  ORDER BY m.is_test_merchant ASC, m.listing_status ASC, m.name ASC, m.id ASC`

const GET_MERCHANT_BY_SLUG_SQL = `
  ${OFFER_AGGREGATES_SQL}
  SELECT ${MERCHANT_COLUMNS},
         (COALESCE(o.n, 0) + COALESCE(i.n, 0)) AS offer_count,
         COALESCE(o.networks, ARRAY[]::text[]) AS networks,
         CASE WHEN NOT EXISTS (SELECT 1 FROM merchant_catalog c WHERE c.merchant_id = m.id AND c.source <> 'bazaar')
               AND NOT EXISTS (SELECT 1 FROM catalog_submissions s WHERE s.merchant_id = m.id)
              THEN COALESCE(o.listed_on, ARRAY[]::text[]) ELSE ARRAY[]::text[] END AS listed_on,
         (COALESCE(o.any_verified, false) OR COALESCE(i.n, 0) > 0) AS verified_payable,
         o.lowest_price_atomic
  FROM merchants m
  LEFT JOIN operator o ON o.merchant_id = m.id
  LEFT JOIN ingestion i ON i.merchant_id = m.id
  WHERE m.slug = $3
  LIMIT 1`

export interface ListMerchantsOptions {
  chainIds: ChainScope
  /** Include `coming_soon` rows (they have no offers by construction). */
  includeProspects: boolean
}

/**
 * Live merchants with at least one offer on a listed chain (or a verified
 * submission), plus prospects when asked. A live merchant whose only offers
 * sit on an unlisted chain is not listed — its offers are invisible on this
 * deployment, so a card would lead nowhere.
 */
export async function listMerchants(
  options: ListMerchantsOptions,
  db: Executor = pool,
): Promise<MerchantListingRow[]> {
  const result = await db.query<MerchantListingRow>(LIST_MERCHANTS_SQL, [
    networksOf(options.chainIds),
    USDC_ASSET_IDENTIFIERS,
    options.includeProspects,
  ])
  return result.rows
}

/** One merchant by slug with its aggregates, or null. Visibility is the route's call. */
export async function getMerchantBySlug(
  slug: string,
  chainIds: ChainScope,
  db: Executor = pool,
): Promise<MerchantListingRow | null> {
  const result = await db.query<MerchantListingRow>(GET_MERCHANT_BY_SLUG_SQL, [
    networksOf(chainIds),
    USDC_ASSET_IDENTIFIERS,
    slug,
  ])
  return result.rows[0] ?? null
}

/**
 * `m.listing_status = 'live'` is the zero-offers rule at the SQL level
 * (#3080): a `coming_soon` prospect has no offers by construction, so it can
 * never legitimately match through this join, but the filter is defense in
 * depth — a database where that invariant was ever violated by hand must
 * still not hand a writer a prospect to attach an offer to. Combined with
 * `assertMerchantAcceptsOffers` below (the application-level half, called on
 * every path this function returns through) so the rule holds even if one of
 * the two is ever edited without the other.
 */
const FIND_MERCHANT_BY_HOST_SQL = `
  SELECT ${MERCHANT_COLUMNS}
  FROM merchants m
  WHERE m.listing_status = 'live'
    AND m.id IN (
      SELECT merchant_id FROM merchant_catalog WHERE ${HOST_OF_URL_SQL} = $1
      UNION
      SELECT merchant_id FROM catalog_submissions WHERE merchant_id IS NOT NULL AND lower(hostname) = $1
    )
  ORDER BY m.created_at ASC, m.id ASC
  LIMIT 1`

/** The same columns, unqualified, for a statement with no alias. */
const MERCHANT_COLUMNS_BARE = `
  id, slug, name, description, website, logo_url, category, country,
  listing_status, is_test_merchant, created_at, updated_at`

const INSERT_MERCHANT_SQL = `
  INSERT INTO merchants (slug, name, description, website, category)
  VALUES ($1, $2, $3, $4, $5)
  RETURNING ${MERCHANT_COLUMNS_BARE}`

export interface NewMerchantSeed {
  name: string
  description?: string | null
  website?: string | null
  category?: string
}

/** How many suffixed slugs to try before giving up — a defect, not a race. */
const MAX_SLUG_ATTEMPTS = 25

/**
 * Thrown by `assertMerchantAcceptsOffers` — a named error so a caller can
 * branch on it rather than string-matching a generic `Error` (#3080).
 */
export class ProspectMerchantWriteError extends Error {
  constructor(merchantId: string) {
    super(
      `merchant ${merchantId} is coming_soon and cannot receive an offer — ` +
        'a prospect becomes live only through the operator SQL in ' +
        'docs/product/marketplace.md § Prospects, never implicitly through a catalog write.',
    )
    this.name = 'ProspectMerchantWriteError'
  }
}

/**
 * The application-level half of the zero-offers rule (#3080): a cross-table
 * CHECK cannot express "this merchant has no rows in another table" without a
 * trigger, so this is the one place a writer proves it before attaching an
 * offer. Throws `ProspectMerchantWriteError` for a `coming_soon` merchant;
 * a merchant id that does not exist is a caller bug elsewhere and is left to
 * surface as a foreign-key violation, not swallowed here.
 */
export async function assertMerchantAcceptsOffers(merchantId: string, db: Executor = pool): Promise<void> {
  const { rows } = await db.query<{ listing_status: MerchantListingStatus }>(
    `SELECT listing_status FROM merchants WHERE id = $1`,
    [merchantId],
  )
  if (rows[0]?.listing_status === 'coming_soon') {
    throw new ProspectMerchantWriteError(merchantId)
  }
}

/**
 * The one write path. Finds the merchant that already owns `host` (through
 * an offer or a verified submission), else creates one from `seed` with a
 * slug from its name — suffixed `-2`, `-3`, … when the slug is taken by a
 * different merchant (a submission on `berget.ai` must not become the
 * prospect `berget-ai` seeded by #3080; it becomes `berget-ai-2`).
 *
 * `assertMerchantAcceptsOffers` guards every return so the zero-offers rule
 * holds even if `FIND_MERCHANT_BY_HOST_SQL`'s own `listing_status = 'live'`
 * filter is ever edited without this — defense in depth, not redundant dead
 * code: a newly created merchant is `live` by the table's own DEFAULT, so
 * this never fires on the creation path today, but it fires immediately if
 * that default is ever changed.
 */
export async function findOrCreateMerchantByHost(
  host: string,
  seed: NewMerchantSeed,
  db: Executor = pool,
): Promise<MerchantRow> {
  const key = host.trim().toLowerCase()
  if (!key) throw new Error('findOrCreateMerchantByHost: host is empty')
  const existing = await db.query<MerchantRow>(FIND_MERCHANT_BY_HOST_SQL, [key])
  if (existing.rows[0]) {
    await assertMerchantAcceptsOffers(existing.rows[0].id, db)
    return existing.rows[0]
  }

  const base = slugifyMerchantName(seed.name)
  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt += 1) {
    const slug = attempt === 1 ? base : `${base}-${attempt}`
    try {
      const inserted = await db.query<MerchantRow>(INSERT_MERCHANT_SQL, [
        slug,
        seed.name,
        seed.description ?? '',
        seed.website ?? null,
        seed.category ?? 'api',
      ])
      await assertMerchantAcceptsOffers(inserted.rows[0].id, db)
      return inserted.rows[0]
    } catch (err) {
      if ((err as { code?: string }).code !== '23505') throw err
      // Slug taken by another merchant: suffix. The re-find only helps when a
      // concurrent writer has ALSO written its catalog row by now (the host
      // is discoverable through rows alone); a writer that inserted the
      // merchant but not yet the row is invisible here, so two truly
      // simultaneous founders on one host would found two merchants. Both
      // writers today are leader-locked cron ticks (the Bazaar discovery
      // cron, the ingestion lifecycle), so the window is between two ticks
      // that never overlap — a host registry would close it for good
      // (review S3, left as a recorded residual).
      const again = await db.query<MerchantRow>(FIND_MERCHANT_BY_HOST_SQL, [key])
      if (again.rows[0]) {
        await assertMerchantAcceptsOffers(again.rows[0].id, db)
        return again.rows[0]
      }
    }
  }
  throw new Error(`findOrCreateMerchantByHost: no free slug for ${JSON.stringify(seed.name)} after ${MAX_SLUG_ATTEMPTS} attempts`)
}

/**
 * A merchant founded from Circle's Agent Marketplace listings whose website is
 * `site`, and that holds nothing else: every one of its catalog rows is an
 * index listing (`source = 'bazaar'`), at least one came from Circle, and no
 * self-submission belongs to it.
 *
 * Why: Circle lists a provider once and its endpoints on several hosts
 * (`aero.` and `africa.lonestaroracle.xyz`, `arc.` and `nano.blockrun.ai`).
 * Keyed by host alone, each host would found its own merchant under the same
 * provider name. The website is the provider's own claim, so it is a grouping
 * key only when the listing's host is that site or under it, and only AMONG
 * CIRCLE-FOUNDED MERCHANTS. It is never a key
 * into an operator-curated or self-submitted merchant: a listing that only
 * claims a curated merchant's website must not list under that merchant's
 * name (the #3078 rule the host key already keeps).
 */
const FIND_DISCOVERED_MERCHANT_BY_SITE_SQL = `
  SELECT ${MERCHANT_COLUMNS}
  FROM merchants m
  WHERE m.listing_status = 'live'
    AND m.website IS NOT NULL
    AND ${siteOfColumnSql('m.website')} = $1
    AND EXISTS (SELECT 1 FROM merchant_catalog c WHERE c.merchant_id = m.id AND c.listed_on = 'circle')
    AND NOT EXISTS (SELECT 1 FROM merchant_catalog c WHERE c.merchant_id = m.id AND c.source <> 'bazaar')
    AND NOT EXISTS (SELECT 1 FROM catalog_submissions s WHERE s.merchant_id = m.id)
  ORDER BY m.created_at ASC, m.id ASC
  LIMIT 1`

/**
 * The merchant writer for a Circle listing: the merchant that owns `host`
 * (the ordinary rule, `findOrCreateMerchantByHost`), else a Circle-founded
 * merchant with the same website (see above), else a new one from `seed`.
 * The host rule is asked first so a listing on a host a curated merchant
 * already answers on still joins that merchant, exactly as before.
 */
export async function findOrCreateDiscoveredMerchant(
  host: string,
  seed: NewMerchantSeed,
  db: Executor = pool,
): Promise<MerchantRow> {
  const key = host.trim().toLowerCase()
  if (!key) throw new Error('findOrCreateDiscoveredMerchant: host is empty')
  const byHost = await db.query<MerchantRow>(FIND_MERCHANT_BY_HOST_SQL, [key])
  if (byHost.rows[0]) {
    await assertMerchantAcceptsOffers(byHost.rows[0].id, db)
    return byHost.rows[0]
  }
  // The provider's website is the provider's own claim. It is a grouping key
  // only when the listing is served from that site (the host is the site or
  // under it), so a seller cannot list under another provider's name by
  // naming its website. A claim the host does not back is dropped from the
  // seed too: kept, it would make the claimant's merchant the one the real
  // provider's later hosts group into.
  const claimed = seed.website ? siteOfUrl(seed.website) : null
  const site = claimed && (key === claimed || key.endsWith(`.${claimed}`)) ? claimed : null
  if (!site) return findOrCreateMerchantByHost(key, { ...seed, website: null }, db)
  const bySite = await db.query<MerchantRow>(FIND_DISCOVERED_MERCHANT_BY_SITE_SQL, [site])
  if (bySite.rows[0]) {
    await assertMerchantAcceptsOffers(bySite.rows[0].id, db)
    return bySite.rows[0]
  }
  return findOrCreateMerchantByHost(key, seed, db)
}

/**
 * Where a merchant is paid on one chain, for a merchant-locked budget (#3331).
 *
 * `pay_to` is non-null only when `pay_to_status` is `verified`: every active,
 * verified x402 offer of the merchant on that network names the SAME payTo.
 * `conflicting` (two offers name different addresses) and `unstated` (some
 * offer names none — not yet probed since migration 101, or its challenge
 * carries none) both mean "we do not know where this merchant is paid";
 * `shared` (another merchant's offer names the same address on that network)
 * means a pin would not be to THIS merchant alone. None of them is offered. `erc7710` is true when every one
 * of those offers advertises the ERC-7710 transfer method — the rail a pinned
 * budget pays through; an EIP-3009-only offer is paid from the open budget.
 */
export interface MerchantFundingTarget {
  network: string
  chain_id: number
  pay_to: string | null
  pay_to_status: 'verified' | 'conflicting' | 'unstated' | 'shared'
  erc7710: boolean
}

export interface MerchantFundingAggregateRow {
  network: string
  pay_tos: string[] | null
  any_unstated: boolean
  all_erc7710: boolean
  /**
   * Another merchant's non-delisted offer on the network names one of these
   * payTos. Deliberately wider than what counts toward the merchant's OWN
   * payTo: a degraded offer recovers without anyone re-issuing a budget, and
   * a pin built while it was degraded would then pay that merchant too.
   * `pay_to` is only ever written by a successful x402 probe, so no rail or
   * verified filter is needed to know the address is real.
   */
  shared: boolean
}

/**
 * The per-network aggregate `resolveFundingTarget` decides from. Only
 * `status = 'active'` rows with a `verified_at` count — a degraded offer's
 * last-seen payTo is not evidence of where the merchant is paid now — and
 * only x402 rows, the rail whose challenge names a payTo.
 */
const MERCHANT_FUNDING_AGGREGATES_SQL = `
  WITH mine AS (
    SELECT network,
           array_agg(DISTINCT pay_to) FILTER (WHERE pay_to IS NOT NULL) AS pay_tos,
           bool_or(pay_to IS NULL) AS any_unstated,
           bool_and('erc7710' = ANY(string_to_array(COALESCE(asset_transfer_methods, ''), ','))) AS all_erc7710
    FROM merchant_catalog
    WHERE merchant_id = $1
      AND rail = 'x402'
      AND status = 'active'
      AND verified_at IS NOT NULL
      AND network IS NOT NULL
      AND ($2::text[] IS NULL OR network = ANY($2::text[]))
    GROUP BY network
  )
  SELECT mine.*,
         EXISTS (
           SELECT 1 FROM merchant_catalog o
           WHERE o.merchant_id <> $1
             AND o.network = mine.network
             AND o.status <> 'delisted'
             AND o.pay_to = ANY(mine.pay_tos)
         ) AS shared
  FROM mine
  ORDER BY network`

const EIP155_NETWORK = /^eip155:([0-9]+)$/

/** One network's aggregate → the funding target, or null for a non-EVM network. */
export function resolveFundingTarget(row: MerchantFundingAggregateRow): MerchantFundingTarget | null {
  const match = EIP155_NETWORK.exec(row.network)
  if (!match) return null
  const payTos = row.pay_tos ?? []
  // `shared`: another merchant is paid at the same address on this network
  // (an aggregator or platform payout address). A pin there is not "this
  // merchant" — it would pay the other one too, and the two merchants'
  // budgets would replace each other in one (agent, token, recipient) slot.
  const status: MerchantFundingTarget['pay_to_status'] =
    row.any_unstated || payTos.length === 0
      ? 'unstated'
      : payTos.length > 1
        ? 'conflicting'
        : row.shared
          ? 'shared'
          : 'verified'
  return {
    network: row.network,
    chain_id: Number(match[1]),
    pay_to: status === 'verified' ? payTos[0] : null,
    pay_to_status: status,
    erc7710: row.all_erc7710,
  }
}

/** The merchant's funding target on each listed chain (`null` = every chain). */
export async function listMerchantFundingTargets(
  merchantId: string,
  chainIds: ChainScope,
  db: Executor = pool,
): Promise<MerchantFundingTarget[]> {
  const result = await db.query<MerchantFundingAggregateRow>(MERCHANT_FUNDING_AGGREGATES_SQL, [
    merchantId,
    networksOf(chainIds),
  ])
  return result.rows.map(resolveFundingTarget).filter((t): t is MerchantFundingTarget => t !== null)
}

// ── Recipient naming: the catalog step (#4882) ──────────────────────────────
//
// READ-ONLY reverse lookups for the recipient-naming order
// (`modules/transactions/counterparty-name.ts`). Nothing here is payment
// authority, and neither statement shares `MERCHANT_FUNDING_AGGREGATES_SQL`,
// which feeds `resolveFundingTarget` (spend-authority derivation).

/** One catalog merchant named at one receiving address on one chain. */
export interface CatalogRecipientNameRow {
  /** `bigint` in SQL (a CAIP-2 chain id can exceed int4), so pg may return a string. */
  chain_id: number | string
  pay_to: string
  name: string
}

/**
 * The catalog merchant at each `(network, pay_to)` among `$1`, when it is
 * unambiguous and Haven's own (owner decision 1 of 2026-11-17 on #4882):
 *
 * - every live row (status other than `delisted`, any source) at that address
 *   on that network belongs to ONE merchant, and all of those rows are
 *   `operator` rows (never a seller-listed `bazaar` row);
 * - at least one is an active, verified x402 row — the rows whose challenge
 *   recorded the `pay_to`;
 * - the merchant's active, verified x402 offers on that network AGREE on this
 *   one address, none of them unstated — the same "verified payTo" the
 *   funding derivation requires (`resolveFundingTarget`: no `conflicting`,
 *   no `unstated`), so naming never calls an address verified that funding
 *   would not.
 *
 * An address shared by two merchants names neither; a row with no recorded
 * `pay_to` matches nothing. `pay_to` is stored lowercase (CHECK in migration
 * 101), so the caller passes lowercased addresses.
 */
export const CATALOG_RECIPIENT_NAMES_SQL = `
  WITH candidates AS (
    SELECT mc.network, mc.pay_to
    FROM merchant_catalog mc
    WHERE mc.pay_to = ANY($1::text[])
      AND mc.status <> 'delisted'
      AND mc.network ~ '^eip155:[0-9]{1,18}$'
    GROUP BY mc.network, mc.pay_to
    HAVING COUNT(DISTINCT mc.merchant_id) = 1
       AND bool_and(mc.source = 'operator')
       AND bool_or(mc.rail = 'x402' AND mc.status = 'active' AND mc.verified_at IS NOT NULL)
  )
  SELECT substring(c.network FROM '^eip155:([0-9]+)$')::bigint AS chain_id,
         c.pay_to,
         m.name
  FROM candidates c
  JOIN merchant_catalog mc ON mc.network = c.network AND mc.pay_to = c.pay_to AND mc.status <> 'delisted'
  JOIN merchants m ON m.id = mc.merchant_id
  WHERE NOT EXISTS (
    SELECT 1 FROM merchant_catalog o
    WHERE o.merchant_id = mc.merchant_id
      AND o.network = c.network
      AND o.rail = 'x402'
      AND o.status = 'active'
      AND o.verified_at IS NOT NULL
      AND (o.pay_to IS NULL OR o.pay_to <> c.pay_to)
  )
  GROUP BY c.network, c.pay_to, m.name`

export async function listCatalogRecipientNames(
  addresses: string[],
  db: Executor = pool,
): Promise<CatalogRecipientNameRow[]> {
  if (addresses.length === 0) return []
  const result = await db.query<CatalogRecipientNameRow>(CATALOG_RECIPIENT_NAMES_SQL, [
    [...new Set(addresses.map((a) => a.toLowerCase()))],
  ])
  return result.rows
}

/**
 * The comparison key the receipt-borrowing rule matches names by, in SQL: the
 * name's compatibility decomposition (NFKD), lower-cased, with everything but
 * ASCII letters and digits removed — so spacing, punctuation, zero-width
 * characters and accents cannot separate a borrowed name from the original.
 * `recipientNameKey` (`modules/transactions/counterparty-name.ts`) is the
 * same key in TypeScript; the two must stay identical.
 */
const NAME_KEY_SQL = (column: string) => `regexp_replace(lower(normalize(${column}, NFKD)), '[^a-z0-9]', '', 'g')`

/** A catalog merchant's name key, one address a live row of it records (null when none), and that row's source. */
export interface CatalogMerchantNameAddressRow {
  name_key: string
  pay_to: string | null
  source: string
}

/**
 * For the receipt-borrowing rule (#4882): every catalog merchant — ANY source,
 * any live row — whose name key is among `$1`, with each receiving address
 * its rows record and the row's source. The caller decides per name key
 * (`recipient-name-index.ts`): when any curated (`operator`) row holds the
 * name, only curated rows' addresses are allowed, so a seller-listed copy of
 * a curated name cannot vouch for its own address; when only seller-listed
 * rows hold it, their own addresses are allowed, so an honest seller's
 * receipt still names its own payments.
 */
export const CATALOG_MERCHANT_NAME_ADDRESSES_SQL = `
  SELECT DISTINCT ${NAME_KEY_SQL('m.name')} AS name_key,
         mc.pay_to,
         mc.source
  FROM merchants m
  JOIN merchant_catalog mc ON mc.merchant_id = m.id
  WHERE mc.status <> 'delisted'
    AND ${NAME_KEY_SQL('m.name')} = ANY($1::text[])`

export async function listCatalogMerchantNameAddresses(
  nameKeys: string[],
  db: Executor = pool,
): Promise<CatalogMerchantNameAddressRow[]> {
  if (nameKeys.length === 0) return []
  const result = await db.query<CatalogMerchantNameAddressRow>(CATALOG_MERCHANT_NAME_ADDRESSES_SQL, [
    [...new Set(nameKeys)],
  ])
  return result.rows
}
