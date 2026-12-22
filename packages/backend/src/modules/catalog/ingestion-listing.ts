/**
 * The ingestion half of the catalogue listing: how a verified self-submitted
 * row is served, and which readers a plain-HTTP one is served to (#1715,
 * #5249). Read by `routes/catalog.ts` and `routes/merchants.ts`, which
 * re-export it so the four reads cannot drift.
 *
 * Read-only: a row is mapped to a wire shape and nothing else happens.
 */
import type { FastifyRequest } from 'fastify'
import type { VerifiedCatalogListingRow } from '../../infra/repositories/catalog-submissions.js'
import type { CatalogRowWithMerchant } from '../../infra/repositories/merchants.js'
import { marketplaceChainIds } from './marketplace-scope.js'

/** The `merchant` object of a catalog entry, or null when the row carries none. */
export function merchantOf(row: CatalogRowWithMerchant) {
  if (!row.merchant_id || !row.merchant_slug || !row.merchant_name) return null
  return {
    id: row.merchant_id,
    slug: row.merchant_slug,
    name: row.merchant_name,
    listing_status: row.merchant_listing_status ?? 'live',
    is_test_merchant: row.merchant_is_test_merchant ?? false,
  }
}

/**
 * A self-submitted, ownership-proven, probe-verified entry as a catalog row.
 * Pointer-shaped by design: the probe stores no prices (epic #1717), so every
 * price field is null and the badge IS the payload.
 *
 * Two shapes since #5249, told apart by the row's own `protocol` (migration
 * 136). An MCP row is served exactly as before. A plain-HTTP row is served
 * with the call the HTTP probe made: the product URL it reached, the method,
 * the example body when there is one, and the network the merchant's document
 * names and its 402 confirmed. Neither carries a price, an asset or a
 * recipient: the row has no column for them.
 */
export function serializeIngestion(row: VerifiedCatalogListingRow) {
  // Fail closed to the MCP shape: only a row that SAYS `'http'` and carries a
  // probed URL is served as a plain-HTTP listing.
  const http = row.protocol === 'http' && Boolean(row.probed_url)
  const bodyExample = http ? row.body_example ?? null : null
  return {
    id: row.id,
    name: row.name ?? 'Payable service',
    description: row.description ?? '',
    category: 'api',
    resource_url: http ? (row.probed_url as string) : row.resource_url,
    rail: 'x402' as const,
    protocol: http ? ('http' as const) : ('mcp' as const),
    // The product id of an HTTP row stays in the database (`entrypoint`); a
    // plain-HTTP listing has no tool to name.
    tool_name: http ? null : row.entrypoint,
    tool_arguments: null,
    // #3769: the MCP ingestion probe stores no call semantics. #5249: the
    // HTTP probe stores the one call it made, and that is what is served.
    tool_arguments_schema: null,
    http_method: http ? row.http_method ?? null : null,
    body_type: bodyExample !== null ? ('json' as const) : null,
    body_example: bodyExample,
    price_display: null,
    price_atomic: null,
    asset: null,
    network: http ? row.network ?? null : null,
    asset_transfer_methods: null,
    status: 'active' as const,
    verified_at: row.last_verified_at,
    source: 'ingestion' as const,
    domain_verified: true,
    verified_payable: true,
    merchant: merchantOf(row),
  }
}

/**
 * The chains a reader sees plain-HTTP ingestion rows on (#5249): an agent,
 * its own chain and nothing else; any other reader, the chains the
 * marketplace lists (`null` = every chain). The same alternative the operator
 * half applies, and the one `routes/merchants.ts` computes for its two reads.
 */
export function ingestionChainScope(request: FastifyRequest): number[] | null {
  return request.agent ? [request.agent.chain_id] : marketplaceChainIds()
}
