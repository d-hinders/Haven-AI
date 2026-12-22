import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Amount } from '@/components/haven/Amount'
import { formatAnalyticsAmount, formatAnalyticsAmountCompact, formatAnalyticsValue } from '../analytics-format'

/**
 * The two-or-four rule as a property over a value grid (#5194): every booked
 * figure prints exactly two or exactly four fraction digits, and a non-zero
 * figure never prints as a zero. One grid, every formatter a booked figure
 * reaches the screen through.
 */
const VALUES = [0, 0.00002, 0.0031, 0.0049, 0.005, 0.018, 12.5, 1234.5678]
const CURRENCIES = ['USD', 'EUR', 'SEK'] as const
type Currency = (typeof CURRENCIES)[number]

const PRINTERS: Array<[string, (value: number, currency: Currency) => string]> = [
  ['formatAnalyticsAmount', (value, currency) => formatAnalyticsAmount(String(value), currency)],
  ['formatAnalyticsValue', (value, currency) => formatAnalyticsValue(value, currency)],
  ['formatAnalyticsAmountCompact', (value, currency) => formatAnalyticsAmountCompact(String(value), currency)],
  [
    'Amount',
    (value, currency) => {
      const { container, unmount } = render(<Amount amount={value} currency={currency} />)
      const text = container.textContent ?? ''
      unmount()
      return text
    },
  ],
]

/**
 * The number inside a printed figure: digits, group separators and the
 * decimal mark. The symbol, the "<" of the floor form and a compact suffix
 * ("K", "tn") fall outside it.
 */
function numberOf(printed: string, currency: Currency): { whole: string; fraction: string } {
  const decimalMark = currency === 'USD' ? '.' : ','
  const match = printed.match(/\d[\d.,\u00a0\u202f]*\d|\d/)
  if (!match) throw new Error(`no number in ${JSON.stringify(printed)}`)
  const number = match[0]
  const at = number.lastIndexOf(decimalMark)
  return { whole: number, fraction: at === -1 ? '' : number.slice(at + 1) }
}

const CASES = PRINTERS.flatMap(([name, print]) =>
  VALUES.flatMap((value) => CURRENCIES.map((currency) => [name, value, currency, print] as const)),
)

describe('a booked figure prints two or four decimals, never a false zero (#5194)', () => {
  it.each(CASES)('%s: %s %s', (_name, value, currency, print) => {
    const printed = print(value, currency)
    const { whole, fraction } = numberOf(printed, currency)

    expect([2, 4]).toContain(fraction.length)
    // Four exactly when the figure is non-zero and under half a cent.
    expect(fraction.length).toBe(value !== 0 && value < 0.005 ? 4 : 2)

    if (value !== 0) {
      expect(['0.00', '0,00', '0.0000', '0,0000']).not.toContain(whole)
      // Stronger than the list: some digit of a non-zero figure is not 0.
      expect(whole).toMatch(/[1-9]/)
    } else {
      expect(['0.00', '0,00']).toContain(whole)
    }
  })

  it('the floor form counts as four: "<" against the smallest figure four decimals can show', () => {
    for (const [, print] of PRINTERS) {
      expect(print(0.00002, 'USD')).toBe('<$0.0001')
    }
  })

  it('the parser reads the fraction of each printed form', () => {
    expect(numberOf('$1.23K', 'USD')).toEqual({ whole: '1.23', fraction: '23' })
    expect(numberOf('1,23\u00a0tn\u00a0kr', 'SEK')).toEqual({ whole: '1,23', fraction: '23' })
    expect(numberOf('<0,0001\u00a0€', 'EUR')).toEqual({ whole: '0,0001', fraction: '0001' })
    expect(numberOf('$1,234.57', 'USD')).toEqual({ whole: '1,234.57', fraction: '57' })
    expect(numberOf('$0.00', 'USD')).toEqual({ whole: '0.00', fraction: '00' })
    expect(numberOf('$12', 'USD')).toEqual({ whole: '12', fraction: '' })
  })
})
