import { describe, expect, it } from 'vitest'
import { parseDiscoveryMaxItems, parseDiscoverySources } from '../config/discovery-sources.js'

describe('CATALOG_DISCOVERY_SOURCES', () => {
  it('reads the Bazaar only when unset or blank, as before Circle was added', () => {
    expect(parseDiscoverySources(undefined)).toEqual(['x402_bazaar'])
    expect(parseDiscoverySources(null)).toEqual(['x402_bazaar'])
    expect(parseDiscoverySources('  ')).toEqual(['x402_bazaar'])
    expect(parseDiscoverySources(' , ')).toEqual(['x402_bazaar'])
  })

  it('reads a list in order, with the bazaar alias, and collapses repeats', () => {
    expect(parseDiscoverySources('circle')).toEqual(['circle'])
    expect(parseDiscoverySources('bazaar, circle')).toEqual(['x402_bazaar', 'circle'])
    expect(parseDiscoverySources('circle,x402_bazaar,bazaar,circle')).toEqual(['circle', 'x402_bazaar'])
  })

  it('refuses the boot on an index it does not know, rather than reading fewer', () => {
    expect(() => parseDiscoverySources('circle,aws')).toThrow(/unknown index "aws"/)
    expect(() => parseDiscoverySources('Circle')).toThrow(/unknown index "Circle"/)
  })
})

describe('CATALOG_DISCOVERY_MAX_ITEMS', () => {
  it('is 50 when unset or blank', () => {
    expect(parseDiscoveryMaxItems(undefined)).toBe(50)
    expect(parseDiscoveryMaxItems('')).toBe(50)
  })

  it('takes a whole number from 1 to 500', () => {
    expect(parseDiscoveryMaxItems('1')).toBe(1)
    expect(parseDiscoveryMaxItems(' 400 ')).toBe(400)
    expect(parseDiscoveryMaxItems('500')).toBe(500)
  })

  it('refuses anything else', () => {
    for (const bad of ['0', '501', '-5', '1.5', '1e3', 'many']) {
      expect(() => parseDiscoveryMaxItems(bad), bad).toThrow(/CATALOG_DISCOVERY_MAX_ITEMS/)
    }
  })
})
