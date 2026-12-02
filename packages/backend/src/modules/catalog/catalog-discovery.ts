/**
 * Merchant-catalog auto-discovery from the x402 Bazaar (#473).
 *
 * The Bazaar (`/v2/x402/discovery/resources`) is the ecosystem's read-only
 * index of x402-payable resources. Rather than hand-curate the catalog forever,
 * we pull candidates from it, keep only the ones on a chain we can actually pay
 * on, and **probe each one before persisting** — reusing the same read-only 402
 * probe that the hourly refresh uses (`probeCatalogEntry`). So discovery never
 * advertises an offer Haven hasn't independently verified, and a bad candidate
 * is simply skipped rather than inserted.
 *
 * Sourcing only; trust still comes from the probe. Network calls and inserts
 * are gated behind `config.catalogDiscoveryEnabled` by the caller.
 *
 * Two indexes, one pipeline. Circle's Agent Marketplace Discovery API
 * (`/v2/x402/discovery/resources` on `api.circle.com`) answers the same
 * `{ items, pagination }` shape as the Bazaar, with the provider's own record
 * (name, description, website, category) under `metadata.provider`. Which
 * indexes a run reads is `CATALOG_DISCOVERY_SOURCES` (default: the Bazaar
 * only), and every row records the index it came from in `listed_on`
 * (migration 136) so the marketplace can credit it. Both kinds of row are
 * `source = 'bazaar'`: seller-asserted, never operator-curated (#4245).
 * Circle's index is asked only for entries that take standard x402
 * (`supportsVanillax402=true`): its Gateway-batched entries are not payable
 * with Haven's EIP-3009 payload, and the SDK's selector refuses them anyway.
 */
import { config } from '../../config.js'
import type { Executor } from '../../infra/transaction.js'
import {
  findOrCreateDiscoveredMerchant,
  findOrCreateMerchantByHost,
  merchantHostOf,
  type NewMerchantSeed,
} from '../../infra/repositories/merchants.js'
import { SUPPORTED_CHAIN_IDS } from '../../domain/chains.js'
import {
  CATALOG_DISCOVERY_PROBE_TIMEOUT_MS,
  guardedDiscoveryProbeFetch,
  probeCatalogEntry,
  selectCatalogPaymentOption,
  type CatalogRow,
  type QueryableLike,
} from './merchant-catalog.js'

/** CAIP-2 ids for the chains Haven can settle on, e.g. `eip155:8453`. */
const SUPPORTED_NETWORKS = new Set(SUPPORTED_CHAIN_IDS.map((id) => `eip155:${id}`))

/** Default category for discovered resources (BAS-mapped in bas-accounts.ts). */
const DEFAULT_DISCOVERY_CATEGORY = 'api'

/**
 * Map a Bazaar resource's `tags` to a catalog category that has a BAS expense
 * account (`lib/bas-accounts.ts`), so discovered spend classifies into the right
 * account instead of always landing on the default (#473 bookkeeping tie-in).
 * Conservative: the first clearly-matching tag wins; otherwise `api`.
 */
const TAG_CATEGORY_RULES: Array<{ category: string; keywords: string[] }> = [
  { category: 'search', keywords: ['search', 'web-search', 'serp'] },
  { category: 'ai', keywords: ['ai', 'llm', 'inference', 'model', 'gpt', 'completion', 'embedding'] },
  { category: 'media', keywords: ['image', 'audio', 'video', 'media', 'music', 'tts', 'speech', 'vision'] },
  { category: 'compute', keywords: ['compute', 'code', 'sandbox', 'execution', 'runtime'] },
  { category: 'data', keywords: ['data', 'weather', 'market', 'finance', 'crypto', 'enrichment', 'lookup'] },
]

/**
 * Circle's provider categories, mapped onto the same BAS-mapped catalog
 * categories the tag rules use. An unknown category falls back to the tags.
 */
const CIRCLE_CATEGORY: Record<string, string> = {
  INFERENCE: 'ai',
  CREATIVE: 'media',
  WEB_SEARCH_RESEARCH: 'search',
  DATA_ENRICHMENT: 'data',
  SOCIAL_INTELLIGENCE: 'data',
  FINANCIAL_ANALYSIS: 'data',
  PREDICTION_MARKETS: 'data',
  MAPS_WEATHER: 'data',
  INFRASTRUCTURE: 'compute',
  COMMUNICATION: 'api',
  TRAVEL_SHOPPING: 'api',
}

function categoryFromTags(tags: string[] | undefined): string {
  if (!tags?.length) return DEFAULT_DISCOVERY_CATEGORY
  const lower = tags.map((t) => t.toLowerCase())
  for (const { category, keywords } of TAG_CATEGORY_RULES) {
    if (lower.some((tag) => keywords.some((kw) => tag.includes(kw)))) return category
  }
  return DEFAULT_DISCOVERY_CATEGORY
}

/**
 * Safety cap on the resources one run reads from an index, before the run
 * budget below bounds the probes. `CATALOG_DISCOVERY_MAX_ITEMS` overrides it,
 * up to what `DISCOVERY_INDEX_MAX_PAGES` pages hold.
 */
const DEFAULT_MAX_ITEMS = 50
const PAGE_SIZE = 100
/**
 * #4300: the Bazaar index read. Its URL is operator-configured
 * (`CATALOG_DISCOVERY_URL`), so it keeps the caller's `fetch`, but one page
 * may take at most this long and be at most this large, and a run reads at
 * most this many pages. Before #4300 none of the three was bounded.
 */
export const DISCOVERY_INDEX_PAGE_TIMEOUT_MS = 15_000
export const DISCOVERY_INDEX_PAGE_MAX_BYTES = 2 * 1024 * 1024
export const DISCOVERY_INDEX_MAX_PAGES = 5
/**
 * #4300: wall-clock budget for probing one run's candidates. With the 5 s
 * candidate probe budget that is at least 24 probes a run. A candidate the run
 * does not reach is not in the catalog yet, so the next run considers it
 * again. Failed candidates are not remembered and the index is read in the
 * same order each run, so if the candidates ahead of it keep using their full
 * probe budget, a late candidate can be deferred run after run. Discovery is
 * opt-in and off by default.
 */
export const DISCOVERY_RUN_BUDGET_MS = 2 * 60_000

/** The public x402 indexes discovery can read; the value `listed_on` records. */
export type DiscoveryIndex = 'x402_bazaar' | 'circle'

export const DISCOVERY_INDEXES: readonly DiscoveryIndex[] = ['x402_bazaar', 'circle']

/** The configured URL of an index. */
export function discoveryIndexUrl(index: DiscoveryIndex): string {
  return index === 'circle' ? config.catalogDiscoveryCircleUrl : config.catalogDiscoveryUrl
}

export interface DiscoveryOptions {
  /** Which index to read. Defaults to the Bazaar. */
  index?: DiscoveryIndex
  /** Wall-clock budget for the candidate probes. Defaults to `DISCOVERY_RUN_BUDGET_MS`. */
  runBudgetMs?: number
  /** The longest one candidate probe can take. Defaults to `CATALOG_DISCOVERY_PROBE_TIMEOUT_MS`. */
  probeBudgetMs?: number
  /** Clock seam for tests. */
  now?: () => number
}

/** Read a response body as text, refusing past `maxBytes`. */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (res.body === null) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel()
      throw new Error(`Discovery index page exceeded ${maxBytes} bytes`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

interface BazaarAccept {
  scheme?: string
  network?: string
  amount?: string
  asset?: string
  payTo?: string
}

interface BazaarResource {
  resource?: string
  type?: string
  accepts?: BazaarAccept[]
  /** Current Bazaar shape: name/description/tags live at the top level. */
  serviceName?: string
  description?: string
  tags?: string[]
  /**
   * Older Bazaar shape — kept as a fallback. Circle's shape: `description` is
   * the endpoint's, `provider` is the seller's own record.
   */
  metadata?: {
    name?: string
    description?: string
    provider?: {
      name?: string
      description?: string
      website?: string
      category?: string
      tags?: string[]
    }
  }
  lastUpdated?: string
}

interface BazaarPage {
  items?: BazaarResource[]
  pagination?: { limit: number; offset: number; total: number }
}

export interface DiscoveryResult {
  /** Resources returned by the Bazaar (after the maxItems cap). */
  scanned: number
  /** Payable by the catalog's verdict on a supported network (#4389), and not already in the catalog. */
  candidates: number
  /** Probed OK and inserted. */
  ingested: number
  /** Already present in the catalog (any status — respects operator delisting). */
  skippedExisting: number
  /**
   * No option the index lists is payable on a supported network (#4389: the
   * same verdict the probe applies, over every option) — e.g. Solana-only, a
   * scheme Haven cannot settle, a non-USDC asset. Never probed.
   */
  skippedUnsupported: number
  /** #3078: a resource whose URL host the merchant rule cannot read — never inserted. */
  skippedUnparseableHost: number
  /** A candidate that did not answer a parsable 402. */
  failedProbe: number
  /**
   * #4341: a candidate the run could not WRITE (the merchant upsert or the
   * insert threw — e.g. an index entry whose name carries a NUL byte, which
   * Postgres rejects in text). The run moves on to the later candidates
   * instead of stopping at this one; the next run considers it again.
   */
  failedWrite: number
  /** #4300: a candidate the run budget did not reach; the next run considers it again. */
  deferred: number
}

/** A title-cased name derived from the resource host when none is provided. */
function deriveName(resource: string): string {
  try {
    return new URL(resource).hostname.replace(/^www\./, '')
  } catch {
    return resource
  }
}

/**
 * Fetch resources from one index, paginating up to `maxItems`. The Bazaar is
 * the default, so existing callers read what they always read.
 */
export async function fetchBazaarResources(
  fetchImpl: typeof fetch = fetch,
  maxItems = DEFAULT_MAX_ITEMS,
  index: DiscoveryIndex = 'x402_bazaar',
): Promise<BazaarResource[]> {
  const out: BazaarResource[] = []
  let offset = 0
  // Circle's index also lists Gateway-batched-only entries Haven cannot pay;
  // ask it for the ones that take standard x402 so the page budget is spent
  // on candidates. The selector below still judges every option.
  const extra = index === 'circle' ? '&supportsVanillax402=true' : ''

  for (let pageNumber = 0; out.length < maxItems && pageNumber < DISCOVERY_INDEX_MAX_PAGES; pageNumber += 1) {
    const url = `${discoveryIndexUrl(index)}?type=http&limit=${PAGE_SIZE}&offset=${offset}${extra}`
    // The signal bounds the whole page, body read included.
    const signal = AbortSignal.timeout(DISCOVERY_INDEX_PAGE_TIMEOUT_MS)
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal })
    if (!res.ok) throw new Error(`Discovery index error (${index}): ${res.status}`)

    const page = JSON.parse(await readCapped(res, DISCOVERY_INDEX_PAGE_MAX_BYTES)) as BazaarPage
    const items = page.items ?? []
    if (items.length === 0) break

    out.push(...items)
    offset += items.length

    const total = page.pagination?.total
    if (typeof total === 'number' && offset >= total) break
  }

  return out.slice(0, maxItems)
}

/** What a listing becomes: the offer's own words, and the merchant seed. */
interface ListingText {
  name: string
  description: string
  category: string
  merchant: NewMerchantSeed
}

/** Trim a seller-supplied string, or undefined when it is empty or not a string. */
function text(value: unknown, max = 500): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

/** An http or https URL, or null — a provider's website is shown as a link. */
function httpUrl(value: unknown): string | null {
  const raw = text(value, 2048)
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    // Credentials in a displayed link are never the provider's website.
    if (url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}

/**
 * The Bazaar's words: the resource's own name and description, and a
 * merchant named after the resource (the host rule decides which merchant).
 */
function bazaarListingText(item: BazaarResource, resourceUrl: string): ListingText {
  const name = text(item.serviceName) ?? text(item.metadata?.name) ?? deriveName(resourceUrl)
  const description =
    text(item.description) ?? text(item.metadata?.description) ?? `x402 resource discovered via the Bazaar (${name}).`
  const category = categoryFromTags(item.tags)
  return { name, description, category, merchant: { name, description, category } }
}

/**
 * Circle's words: the endpoint's description names the offer (Circle has no
 * per-endpoint name), and the provider's record names the merchant, with its
 * website so a provider spread over several hosts is one merchant
 * (`findOrCreateDiscoveredMerchant`).
 */
function circleListingText(item: BazaarResource, resourceUrl: string): ListingText {
  const provider = item.metadata?.provider ?? {}
  const providerName = text(provider.name, 120) ?? deriveName(resourceUrl)
  const endpointDescription = text(item.metadata?.description)
  let path = ''
  try {
    path = new URL(resourceUrl).pathname
  } catch {
    path = ''
  }
  const name = endpointDescription
    ? endpointDescription.length > 80
      ? `${endpointDescription.slice(0, 79).trimEnd()}…`
      : endpointDescription
    : `${providerName} ${path}`.trim()
  const description = endpointDescription ?? `${providerName} x402 endpoint listed on Circle Agent Marketplace.`
  const category =
    (typeof provider.category === 'string' ? CIRCLE_CATEGORY[provider.category] : undefined) ??
    categoryFromTags(Array.isArray(provider.tags) ? provider.tags : undefined)
  return {
    name,
    description,
    category,
    merchant: {
      name: providerName,
      description: text(provider.description) ?? null,
      website: httpUrl(provider.website),
      category,
    },
  }
}

/**
 * Discover x402 resources from the Bazaar and ingest the verified, payable,
 * not-yet-known ones into the catalog. Idempotent: existing resource URLs are
 * skipped, and the insert is `ON CONFLICT DO NOTHING` as a second guard.
 */
/**
 * The merchant writer the cron goes through (#3078). Injectable so the unit
 * test's fake db does not have to answer the repository's SQL; production
 * uses the real `findOrCreateMerchantByHost`.
 */
export interface DiscoveryMerchantWriter {
  findOrCreateMerchantByHost: (
    host: string,
    seed: NewMerchantSeed,
    db: QueryableLike,
  ) => Promise<{ id: string }>
  /**
   * The Circle writer: host first, then a Circle-founded merchant with the
   * same website. Optional so a test stub that predates it still works; an
   * absent one falls back to the host rule.
   */
  findOrCreateDiscoveredMerchant?: (
    host: string,
    seed: NewMerchantSeed,
    db: QueryableLike,
  ) => Promise<{ id: string }>
}

const defaultMerchantWriter: DiscoveryMerchantWriter = {
  findOrCreateMerchantByHost: (host, seed, db) =>
    findOrCreateMerchantByHost(host, seed, db as unknown as Executor),
  findOrCreateDiscoveredMerchant: (host, seed, db) =>
    findOrCreateDiscoveredMerchant(host, seed, db as unknown as Executor),
}

export async function ingestDiscoveredCatalog(
  db: QueryableLike,
  fetchImpl: typeof fetch = fetch,
  maxItems = DEFAULT_MAX_ITEMS,
  merchants: DiscoveryMerchantWriter = defaultMerchantWriter,
  // #4281: candidates are seller-listed URLs, so they are probed through the
  // SSRF guard, never through `fetchImpl`. That one reads only the Bazaar
  // index, whose URL is operator-configured (`CATALOG_DISCOVERY_URL`).
  probeFetch: typeof fetch = guardedDiscoveryProbeFetch,
  options: DiscoveryOptions = {},
): Promise<DiscoveryResult> {
  const index = options.index ?? 'x402_bazaar'
  const runBudgetMs = options.runBudgetMs ?? DISCOVERY_RUN_BUDGET_MS
  const probeBudgetMs = options.probeBudgetMs ?? CATALOG_DISCOVERY_PROBE_TIMEOUT_MS
  const now = options.now ?? Date.now
  const result: DiscoveryResult = {
    scanned: 0,
    candidates: 0,
    ingested: 0,
    skippedExisting: 0,
    skippedUnsupported: 0,
    skippedUnparseableHost: 0,
    failedProbe: 0,
    failedWrite: 0,
    deferred: 0,
  }

  const resources = await fetchBazaarResources(fetchImpl, maxItems, index)
  result.scanned = resources.length
  if (resources.length === 0) return result

  // Dedupe against everything already in merchant_catalog, including delisted
  // entries, so discovery never resurrects a merchant an operator deliberately
  // removed.
  const existingRows = await db.query(`SELECT resource_url FROM merchant_catalog`)
  const known = new Set(existingRows.rows.map((r) => r.resource_url))
  const started = now()

  for (const item of resources) {
    const resourceUrl = item.resource
    if (!resourceUrl) continue

    // #4389: the same payability verdict the probe applies, over every
    // option the index lists. Before, only `accepts[0].network` was read, so
    // a payable Base option listed second was never probed and an
    // unsettleable first option on Base was. The live 402 is judged again by
    // the probe below; this only decides whether to spend a probe on it.
    const indexed = selectCatalogPaymentOption({ accepts: item.accepts })
    if (!indexed || !SUPPORTED_NETWORKS.has(indexed.network)) {
      result.skippedUnsupported += 1
      continue
    }
    if (known.has(resourceUrl)) {
      result.skippedExisting += 1
      continue
    }

    result.candidates += 1
    if (now() - started + probeBudgetMs > runBudgetMs) {
      result.deferred += 1
      continue
    }

    // Verify with the same read-only probe the refresh uses. Bazaar lists only
    // plain-HTTP x402 resources today, so probe as an x402 http merchant.
    const probe = await probeCatalogEntry(
      { resource_url: resourceUrl, protocol: 'http', tool_name: null, tool_arguments: null, rail: 'x402' },
      probeFetch,
    )
    if (!probe.ok) {
      result.failedProbe += 1
      continue
    }

    const listing = index === 'circle' ? circleListingText(item, resourceUrl) : bazaarListingText(item, resourceUrl)
    const { name, description, category } = listing

    // #3078: every catalog writer sets the merchant — the column is NOT NULL.
    // The host is the find key, so a second resource on a host already in
    // the catalog joins its merchant rather than founding another.
    const host = merchantHostOf(resourceUrl)
    if (host === null) {
      result.skippedUnparseableHost += 1
      continue
    }
    // #4341: a candidate whose write fails (the reviewer's repro: an index
    // entry whose name carries a NUL byte — Postgres rejects 0x00 in text)
    // must not stop the run from reaching later candidates. Before, the
    // throw escaped `ingestDiscoveredCatalog` and every run after it died at
    // the same candidate. Count it and go on; the next run considers it
    // again.
    try {
      const merchant =
        index === 'circle' && merchants.findOrCreateDiscoveredMerchant
          ? await merchants.findOrCreateDiscoveredMerchant(host, listing.merchant, db)
          : await merchants.findOrCreateMerchantByHost(host, listing.merchant, db)

      await db.query(
        // #4245: `source = 'bazaar'` — the row's name and description are the
        // seller's own words, and the listing must not present them as an
        // operator's. Every other writer gets the column's `'operator'` default.
        // Migration 136: `listed_on` names the index, whichever it was.
        `INSERT INTO merchant_catalog
           (name, description, category, resource_url, rail, protocol, tool_name,
            price_display, price_atomic, asset, network, asset_transfer_methods, status, verified_at, merchant_id,
            pay_to, source, listed_on)
         VALUES ($1, $2, $3, $4, 'x402', 'http', NULL, $5, $6, $7, $8, $9, 'active', now(), $10, $11, 'bazaar', $12)
         ON CONFLICT DO NOTHING`,
        [
          name,
          description,
          category,
          resourceUrl,
          probe.priceDisplay ?? null,
          probe.priceAtomic ?? null,
          probe.asset ?? null,
          probe.network ?? indexed.network,
          probe.assetTransferMethods?.join(',') ?? null,
          merchant.id,
          // #3331: the same probe's payTo the hourly refresh records.
          probe.payTo ?? null,
          index,
        ],
      )
    } catch (err) {
      console.warn(
        `[catalog] discovery could not record ${resourceUrl}; skipping it for this run: ${err instanceof Error ? err.message : String(err)}`,
      )
      result.failedWrite += 1
      continue
    }
    known.add(resourceUrl)
    result.ingested += 1
  }

  return result
}

/** One index's outcome in a run of every configured index. */
export interface DiscoveryRunReport {
  index: DiscoveryIndex
  result?: DiscoveryResult
  error?: string
}

/**
 * Read every configured index in turn (`CATALOG_DISCOVERY_SOURCES`, default
 * the Bazaar only), each with its own run budget. One index failing — down,
 * slow, a malformed page — never stops the next one.
 */
export async function ingestConfiguredDiscoverySources(
  db: QueryableLike,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscoveryRunReport[]> {
  const reports: DiscoveryRunReport[] = []
  for (const index of config.catalogDiscoverySources) {
    try {
      const result = await ingestDiscoveredCatalog(
        db,
        fetchImpl,
        config.catalogDiscoveryMaxItems,
        defaultMerchantWriter,
        guardedDiscoveryProbeFetch,
        { index },
      )
      reports.push({ index, result })
    } catch (err) {
      reports.push({ index, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return reports
}
