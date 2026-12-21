import { describe, expect, it } from 'vitest'
import { formatTokenAmount, tokenAmountDecimals, TOKEN_AMOUNT_FLOOR } from '../token-amount'
import { usdcExactText } from '../sales'
import { formatUsdcArrival } from '../usdc-arrival'

/**
 * The one token-amount display formatter (#5195 step 1a). The samples are the
 * issue's acceptance rows, verbatim.
 */

const usdc = (atomic: string) => ({ atomic, decimals: 6 })
const ETH = 10n ** 18n

describe('formatTokenAmount — rounded down', () => {
  it.each([
    ['1000000', '1.00'],
    ['1500000', '1.50'],
    ['1234000', '1.2340'],
    ['1239999', '1.2399'],
    ['1999999', '1.9999'],
    ['1000010', '1.00'],
    ['10', '<0.0001'],
    ['99', '<0.0001'],
    ['100', '0.0001'],
    ['0', '0.00'],
    ['1234500000', '1234.50'],
  ])('USDC atomic %s reads %s', (atomic, text) => {
    expect(formatTokenAmount(usdc(atomic), 'down')).toBe(text)
  })

  it('takes the atomic amount as a bigint too', () => {
    expect(formatTokenAmount({ atomic: 1239999n, decimals: 6 }, 'down')).toBe('1.2399')
  })

  it('an 18-decimal token follows the same rule', () => {
    expect(formatTokenAmount({ atomic: ETH, decimals: 18 }, 'down')).toBe('1.00')
    // 0.00123456789 ETH
    expect(formatTokenAmount({ atomic: 1234567890000000n, decimals: 18 }, 'down')).toBe('0.0012')
    expect(formatTokenAmount({ atomic: 1n, decimals: 18 }, 'down')).toBe('<0.0001')
  })

  it('a token with fewer than four decimals pads, and has nothing to cut', () => {
    expect(formatTokenAmount({ atomic: '1234', decimals: 2 }, 'down')).toBe('12.34')
    expect(formatTokenAmount({ atomic: '7', decimals: 0 }, 'down')).toBe('7.00')
    expect(formatTokenAmount({ atomic: '1234', decimals: 3 }, 'down')).toBe('1.2340')
  })
})

describe('formatTokenAmount — rounded up', () => {
  it.each([
    ['1239999', '1.24'],
    ['1234001', '1.2341'],
    ['10', '0.0001'],
    ['0', '0.00'],
    ['1000000', '1.00'],
  ])('USDC atomic %s reads %s', (atomic, text) => {
    expect(formatTokenAmount(usdc(atomic), 'up')).toBe(text)
  })

  it('never prints the floor string, and carries into the integer part', () => {
    expect(formatTokenAmount(usdc('1'), 'up')).toBe('0.0001')
    expect(formatTokenAmount(usdc('99'), 'up')).toBe('0.0001')
    expect(formatTokenAmount(usdc('999999999'), 'up')).toBe('1000.00')
    expect(formatTokenAmount('0.00001', 'up')).toBe('0.0001')
    // A decimal string whose only non-zero digit is the sixth still counts.
    expect(formatTokenAmount('0.000001', 'down')).toBe('<0.0001')
    expect(formatTokenAmount('1.000001', 'up')).toBe('1.0001')
    expect(formatTokenAmount('1.000001', 'down')).toBe('1.00')
  })
})

describe('formatTokenAmount — a decimal string, as the wire formats one', () => {
  it.each([
    ['1.234', '1.2340'],
    ['0', '0.00'],
    ['0.00', '0.00'],
    ['42', '42.00'],
    ['42.00', '42.00'],
    ['1250.00', '1250.00'],
    ['0.57', '0.57'],
    ['8.225255', '8.2252'],
    ['0.99999', '0.9999'],
    ['10.00005', '10.00'],
    ['0.00005', '<0.0001'],
    ['0.000099', '<0.0001'],
    ['0.0001', '0.0001'],
    ['1.', '1.00'],
    ['12345678901234567890.123456789', '12345678901234567890.1234'],
  ])('%s reads %s', (served, text) => {
    expect(formatTokenAmount(served, 'down')).toBe(text)
  })

  it('never goes through a float: 0.57 is not 0.5699', () => {
    expect(formatTokenAmount('0.570009', 'down')).toBe('0.57')
    expect(formatTokenAmount('0.57', 'up')).toBe('0.57')
  })
})

describe('formatTokenAmount — grouping and columns', () => {
  it('is ungrouped by default and groups en-US on request', () => {
    expect(formatTokenAmount(usdc('1234500000'), 'down')).toBe('1234.50')
    expect(formatTokenAmount(usdc('1234500000'), 'down', { grouping: true })).toBe('1,234.50')
    expect(formatTokenAmount(usdc('12345678900000'), 'down', { grouping: true })).toBe('12,345,678.90')
    expect(formatTokenAmount(usdc('999990000'), 'down', { grouping: true })).toBe('999.99')
  })

  it('a column at four raises every value; a column at two cannot lower one', () => {
    expect(formatTokenAmount(usdc('1560000'), 'down', { columnDecimals: 4 })).toBe('1.5600')
    expect(formatTokenAmount(usdc('0'), 'down', { columnDecimals: 4 })).toBe('0.0000')
    expect(formatTokenAmount(usdc('40'), 'down', { columnDecimals: 4 })).toBe('<0.0001')
    expect(formatTokenAmount(usdc('1234500'), 'down', { columnDecimals: 2 })).toBe('1.2345')
  })

  it('tokenAmountDecimals answers what the formatter prints', () => {
    expect(tokenAmountDecimals(usdc('1000000'), 'down')).toBe(2)
    expect(tokenAmountDecimals(usdc('1000010'), 'down')).toBe(2)
    expect(tokenAmountDecimals(usdc('1234000'), 'down')).toBe(4)
    expect(tokenAmountDecimals(usdc('99'), 'down')).toBe(4)
    expect(tokenAmountDecimals(usdc('1239999'), 'up')).toBe(2)
    expect(tokenAmountDecimals(usdc('0'), 'down')).toBe(2)
    expect(tokenAmountDecimals('nope', 'down')).toBeNull()
  })
})

describe('formatTokenAmount — malformed input returns null and never throws', () => {
  it.each([
    ['an empty string', ''],
    ['a sign', '-1.00'],
    ['grouping', '1,250.00'],
    ['an exponent', '1e6'],
    ['two points', '1.2.3'],
    ['a bare point', '.5'],
    ['words', 'abc'],
    ['whitespace', ' 1.00'],
  ])('%s', (_label, served) => {
    expect(formatTokenAmount(served, 'down')).toBeNull()
    expect(formatTokenAmount(served, 'up')).toBeNull()
  })

  it('a bad atomic amount or bad decimals', () => {
    expect(formatTokenAmount({ atomic: '1.5', decimals: 6 }, 'down')).toBeNull()
    expect(formatTokenAmount({ atomic: '-5', decimals: 6 }, 'down')).toBeNull()
    expect(formatTokenAmount({ atomic: -5n, decimals: 6 }, 'down')).toBeNull()
    expect(formatTokenAmount({ atomic: '', decimals: 6 }, 'down')).toBeNull()
    expect(formatTokenAmount({ atomic: '100', decimals: -1 }, 'down')).toBeNull()
    expect(formatTokenAmount({ atomic: '100', decimals: 1.5 }, 'down')).toBeNull()
    expect(formatTokenAmount({ atomic: '100', decimals: Number.NaN }, 'down')).toBeNull()
  })
})

describe('formatTokenAmount — property over random atomic amounts', () => {
  // A small deterministic generator, so a failure names a reproducible amount.
  let seed = 0x5195
  function next(): number {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  /** A random bigint of up to `digits` decimal digits, biased toward short ones. */
  function randomAtomic(digits: number): bigint {
    const length = 1 + (next() % digits)
    let text = ''
    for (let i = 0; i < length; i += 1) text += String(next() % 10)
    return BigInt(text)
  }
  /** A printed figure back to atomic units, exactly. */
  function atomicOfText(text: string, decimals: number): bigint {
    const [whole, frac] = text.split('.')
    return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac) * 10n ** BigInt(decimals - frac.length)
  }

  it.each([
    [6, 14],
    [18, 26],
  ])('%i decimals: two or four digits, never above (down) or below (up) the amount', (decimals, digits) => {
    const fourth = 10n ** BigInt(decimals - 4)
    const edges = [0n, 1n, fourth - 1n, fourth, fourth + 1n, 100n * fourth - 1n, 100n * fourth, 10n ** BigInt(decimals)]
    const amounts = [...edges]
    for (let i = 0; i < 3000; i += 1) amounts.push(randomAtomic(digits))

    for (const atomic of amounts) {
      const label = `${atomic} @ ${decimals}`
      const down = formatTokenAmount({ atomic, decimals }, 'down')
      const up = formatTokenAmount({ atomic, decimals }, 'up')
      expect(down, label).not.toBeNull()
      expect(up, label).not.toBeNull()

      // Down: the floor string only for a non-zero amount under 0.0001;
      // otherwise two or four fraction digits, never above the amount, and
      // less than 0.0001 below it.
      if (down === TOKEN_AMOUNT_FLOOR) {
        expect(atomic > 0n && atomic < fourth, label).toBe(true)
      } else {
        expect(down, label).toMatch(/^\d+\.(\d{2}|\d{4})$/)
        const printed = atomicOfText(down as string, decimals)
        expect(printed <= atomic, label).toBe(true)
        expect(atomic - printed < fourth, label).toBe(true)
        if (atomic > 0n) expect(printed > 0n, label).toBe(true)
      }

      // Up: never the floor string, two or four fraction digits, never below
      // the amount, less than 0.0001 above it, and never a zero string for a
      // non-zero amount.
      expect(up, label).toMatch(/^\d+\.(\d{2}|\d{4})$/)
      const printedUp = atomicOfText(up as string, decimals)
      expect(printedUp >= atomic, label).toBe(true)
      expect(printedUp - atomic < fourth, label).toBe(true)
      if (atomic > 0n) expect(/[1-9]/.test(up as string), label).toBe(true)

      // Four digits exactly when the rounded figure is not a whole hundredth.
      const hundredth = 100n * fourth
      expect((up as string).split('.')[1].length, label).toBe(printedUp % hundredth === 0n ? 2 : 4)
    }
  })
})

/**
 * What stays EXACT (#5195): a price and the arrival line never pass through
 * the display formatter. Each row is an amount the token rule would print
 * differently, so a call site moved onto `formatTokenAmount` fails here.
 * (`usdcExactText` is also pinned in `sales.test.ts`, "exact USDC prices";
 * `formatUsdcArrival` in `DashboardClient.test.tsx`; `MerchantCard`'s price
 * in `MerchantGrid.test.tsx`, "From 0.001 USDC".)
 */
describe('what stays exact', () => {
  it('a Sales product price keeps every decimal: three, five and six', () => {
    expect(usdcExactText('18000')).toBe('0.018 USDC')
    expect(usdcExactText('1234560')).toBe('1.23456 USDC')
    expect(usdcExactText('1999999')).toBe('1.999999 USDC')
    expect(usdcExactText('50')).toBe('0.00005 USDC')
    expect(formatTokenAmount(usdc('1999999'), 'down')).toBe('1.9999')
  })

  it('the arrival line keeps up to six decimals and its grouping', () => {
    expect(formatUsdcArrival('1234567', 6)).toBe('1.234567')
    expect(formatUsdcArrival('1500', 6)).toBe('0.0015')
    expect(formatUsdcArrival('1230000', 6)).toBe('1.23')
    expect(formatUsdcArrival('50', 6)).toBe('0.00005')
    expect(formatUsdcArrival('1234567890000', 6)).toBe('1,234,567.89')
  })
})
