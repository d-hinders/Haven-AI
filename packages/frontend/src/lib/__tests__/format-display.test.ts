import { describe, expect, it } from 'vitest'
import { fiatDecimals, formatFiat, formatFiatDisplay, isSubCent, SUB_CENT_THRESHOLD } from '../format'

/**
 * `formatFiatDisplay` (owner decision 2026-10-22, superseding #3897's
 * "<$0.01"): a non-zero figure under a cent renders EXACTLY 4 decimals in
 * the currency's own format, and "<0.0001" when even that would show 0.0000.
 * Exact code points: sv-SE and de-DE separate the symbol with NBSP.
 */
const NBSP = ' '

describe('formatFiatDisplay (sub-cent, owner decision 2026-10-22)', () => {
  const cases: Array<[number, 'USD' | 'EUR' | 'SEK', string]> = [
    // The acceptance table of #4264, USD.
    [0, 'USD', '$0.00'],
    [0.00004, 'USD', '<$0.0001'],
    [0.00008, 'USD', '$0.0001'],
    [0.001, 'USD', '$0.0010'],
    [0.0049, 'USD', '$0.0049'],
    [0.005, 'USD', '$0.01'],
    [0.00995, 'USD', '$0.01'],
    [1.5, 'USD', '$1.50'],
    // Both signs, all three currencies, in the currency's own format.
    [0.001, 'EUR', `0,0010${NBSP}€`],
    [0.0049, 'EUR', `0,0049${NBSP}€`],
    [-0.001, 'EUR', `-0,0010${NBSP}€`],
    [-0.0049, 'EUR', `-0,0049${NBSP}€`],
    [0.001, 'SEK', `0,0010${NBSP}kr`],
    [0.0049, 'SEK', `0,0049${NBSP}kr`],
    [-0.001, 'SEK', `\u22120,0010${NBSP}kr`],
    [-0.0049, 'SEK', `\u22120,0049${NBSP}kr`],
    [0.00004, 'EUR', `<0,0001${NBSP}€`],
    [0.00004, 'SEK', `<0,0001${NBSP}kr`],
    [-0.00004, 'USD', '-<$0.0001'],
    [-0.00004, 'EUR', `-<0,0001${NBSP}€`],
    // sv-SE's minus is U+2212, the same glyph formatFiat(-1, 'SEK') uses.
    [-0.00004, 'SEK', `\u2212<0,0001${NBSP}kr`],
    [0, 'SEK', `0,00${NBSP}kr`],
    [0, 'EUR', `0,00${NBSP}€`],
    [12.5, 'USD', '$12.50'],
    [12.5, 'SEK', `12,50${NBSP}kr`],
    [12.5, 'EUR', `12,50${NBSP}€`],
  ]
  it.each(cases)('%s %s → %j', (value, currency, expected) => {
    expect(formatFiatDisplay(value, currency)).toBe(expected)
  })

  it('switches exactly at the threshold, keyed on the input', () => {
    expect(SUB_CENT_THRESHOLD).toBe(0.005)
    expect(isSubCent(0.0049)).toBe(true)
    expect(isSubCent(0.005)).toBe(false)
    expect(isSubCent(0)).toBe(false)
    expect(formatFiatDisplay(0.005, 'USD')).toBe('$0.01')
  })

  it('switches to "<" exactly at the 4-decimal floor', () => {
    expect(formatFiatDisplay(0.00005, 'USD')).toBe('$0.0001')
    expect(formatFiatDisplay(0.000049, 'USD')).toBe('<$0.0001')
    expect(formatFiatDisplay(-0.00005, 'SEK')).toBe(`\u22120,0001${NBSP}kr`)
  })

  it('signs a negative sub-cent figure with the glyph formatFiat uses for negatives', () => {
    for (const currency of ['USD', 'EUR', 'SEK'] as const) {
      expect(formatFiatDisplay(-0.004, currency)[0]).toBe(formatFiat(-1, currency).match(/[-\u2212]/)?.[0])
    }
  })

  it('leaves formatFiat itself unchanged — the count-up and /accounts keep plain rounding', () => {
    expect(formatFiat(0.004, 'USD')).toBe('$0.00')
  })
})

/**
 * The two-or-four rule for a BOOKED or CONVERTED figure (#5194): two
 * decimals, or four when the figure is non-zero and under half a cent. A
 * COLUMN asks once over its values, and four there means every cell prints
 * four, each value rounded to four as received.
 */
describe('fiatDecimals — the two-or-four decision (#5194)', () => {
  const single: Array<[number, 2 | 4]> = [
    [0, 2],
    [0.00002, 4],
    [0.0031, 4],
    [0.0049, 4],
    [0.005, 2],
    [0.018, 2],
    [12.5, 2],
    [-0.0031, 4],
    [-0.0049, 4],
    [-0.005, 2],
    [-12.5, 2],
  ]
  it.each(single)('one value %s → %s decimals', (value, expected) => {
    expect(fiatDecimals(value)).toBe(expected)
  })

  it('a set answers four when any value is under half a cent', () => {
    expect(fiatDecimals([12.4983, 0.0031])).toBe(4)
    expect(fiatDecimals([0.0031])).toBe(4)
    expect(fiatDecimals([12.5, 0.018, -0.0049])).toBe(4)
  })

  it('a set with no sub-cent value answers two', () => {
    expect(fiatDecimals([12.4983, 0.018])).toBe(2)
    expect(fiatDecimals([0.005, 1234.5678])).toBe(2)
  })

  it('an empty set answers two', () => {
    expect(fiatDecimals([])).toBe(2)
  })

  it('zero does not count as a sub-cent value', () => {
    expect(fiatDecimals([0])).toBe(2)
    expect(fiatDecimals([0, 12.5, 0])).toBe(2)
  })
})

describe('formatFiatDisplay with a column decimal count (#5194)', () => {
  it('at four, prints every value at four decimals, rounded to four as received', () => {
    expect(formatFiatDisplay(12.4983, 'USD', 4)).toBe('$12.4983')
    expect(formatFiatDisplay(12.5, 'USD', 4)).toBe('$12.5000')
    expect(formatFiatDisplay(0.0031, 'USD', 4)).toBe('$0.0031')
    expect(formatFiatDisplay(0.018, 'USD', 4)).toBe('$0.0180')
    expect(formatFiatDisplay(12.4983, 'SEK', 4)).toBe(`12,4983${NBSP}kr`)
    expect(formatFiatDisplay(12.4983, 'EUR', 4)).toBe(`12,4983${NBSP}€`)
  })

  it('at four, a value under the floor still reads "<"', () => {
    expect(formatFiatDisplay(0.00002, 'USD', 4)).toBe('<$0.0001')
    expect(formatFiatDisplay(0.00002, 'SEK', 4)).toBe(`<0,0001${NBSP}kr`)
  })

  it('at four, zero prints four zero decimals', () => {
    expect(formatFiatDisplay(0, 'USD', 4)).toBe('$0.0000')
    expect(formatFiatDisplay(0, 'SEK', 4)).toBe(`0,0000${NBSP}kr`)
  })

  it('a caller cannot force two on a figure under half a cent', () => {
    expect(formatFiatDisplay(0.0031, 'USD', 2)).toBe('$0.0031')
    expect(formatFiatDisplay(0.00002, 'USD', 2)).toBe('<$0.0001')
    expect(formatFiatDisplay(-0.0031, 'SEK', 2)).toBe(`\u22120,0031${NBSP}kr`)
  })

  it('at two, a figure at or above half a cent prints two', () => {
    expect(formatFiatDisplay(12.4983, 'USD', 2)).toBe('$12.50')
    expect(formatFiatDisplay(0.018, 'USD', 2)).toBe('$0.02')
  })

  // The pre-#5194 behaviour, written out rather than imported: `formatFiat`
  // for zero and for anything at or above half a cent, four decimals below
  // it, "<" under the four-decimal floor.
  function before5194(value: number, currency: 'USD' | 'EUR' | 'SEK'): string {
    const locale = currency === 'EUR' ? 'de-DE' : currency === 'SEK' ? 'sv-SE' : 'en-US'
    const at = (v: number, digits: number) =>
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(v)
    if (value === 0 || Math.abs(value) >= 0.005) return at(value, 2)
    if (Math.abs(value) < 0.00005) return `<${at(0.0001, 4)}`
    return at(value, 4)
  }

  const GRID = [0, 0.00002, 0.0031, 0.0049, 0.005, 0.018, 12.5, 1234.5678]
  const grid = GRID.flatMap((value) => (['USD', 'EUR', 'SEK'] as const).map((currency) => [value, currency] as const))
  it.each(grid)('with no third argument %s %s prints what it printed before', (value, currency) => {
    expect(formatFiatDisplay(value, currency)).toBe(before5194(value, currency))
    expect(formatFiatDisplay(value, currency, undefined)).toBe(before5194(value, currency))
  })
})
