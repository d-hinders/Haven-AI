/**
 * Which public x402 indexes catalog discovery reads, and how many resources a
 * run takes from each. Dependency-free so `config.ts` and the tests can both
 * import it without the module-level `config` object.
 *
 * Fail loud, like `parseBooleanFlag`: a value that is not a known index
 * refuses the boot rather than silently reading fewer indexes than the
 * operator set, which would look exactly like "the index lists nothing new".
 */

/** Mirrors `DiscoveryIndex` in `modules/catalog/catalog-discovery.ts`. */
export type DiscoverySourceName = 'x402_bazaar' | 'circle'

const ALIASES: Record<string, DiscoverySourceName> = {
  x402_bazaar: 'x402_bazaar',
  bazaar: 'x402_bazaar',
  circle: 'circle',
}

/**
 * `CATALOG_DISCOVERY_SOURCES`: a comma-separated list of `x402_bazaar` (alias
 * `bazaar`) and `circle`. Unset or empty means the Bazaar only — what
 * discovery read before Circle was added, so no deployment changes by
 * upgrading. Duplicates collapse; order is kept (the first index read wins a
 * resource both list).
 */
export function parseDiscoverySources(raw: string | undefined | null): DiscoverySourceName[] {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return ['x402_bazaar']
  const out: DiscoverySourceName[] = []
  for (const part of trimmed.split(',')) {
    const key = part.trim()
    if (!key) continue
    const name = ALIASES[key]
    if (!name) {
      throw new Error(
        `CATALOG_DISCOVERY_SOURCES: unknown index ${JSON.stringify(key)}. ` +
          'Use a comma-separated list of x402_bazaar (or bazaar) and circle.',
      )
    }
    if (!out.includes(name)) out.push(name)
  }
  if (out.length === 0) return ['x402_bazaar']
  return out
}

/** The default and the ceiling for `CATALOG_DISCOVERY_MAX_ITEMS`. */
export const DISCOVERY_MAX_ITEMS_DEFAULT = 50
export const DISCOVERY_MAX_ITEMS_CEILING = 500

/**
 * `CATALOG_DISCOVERY_MAX_ITEMS`: resources one run reads from each index.
 * Unset means 50. A whole number from 1 to 500 (what five 100-item pages
 * hold); anything else refuses the boot.
 */
export function parseDiscoveryMaxItems(raw: string | undefined | null): number {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return DISCOVERY_MAX_ITEMS_DEFAULT
  if (!/^[0-9]+$/.test(trimmed)) {
    throw new Error(`CATALOG_DISCOVERY_MAX_ITEMS: ${JSON.stringify(trimmed)} is not a whole number.`)
  }
  const n = Number(trimmed)
  if (n < 1 || n > DISCOVERY_MAX_ITEMS_CEILING) {
    throw new Error(`CATALOG_DISCOVERY_MAX_ITEMS: ${n} is outside 1–${DISCOVERY_MAX_ITEMS_CEILING}.`)
  }
  return n
}
