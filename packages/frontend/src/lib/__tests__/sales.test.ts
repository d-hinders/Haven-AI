import { describe, expect, it } from 'vitest'
import {
  lastPaidText,
  productFacetValue,
  productIdFromFacetValue,
  salesSearchTerm,
  SALES_DEFAULT_PERIOD,
  salesOverviewLinkTarget,
  catalogueChainId,
  catalogueHost,
  catalogueNeedsAttention,
  catalogueView,
  accountLedgerCount,
  isEmptyPeriod,
  isOnChainHash,
  isStripeHeld,
  ledgerCount,
  revenueInAccountRaw,
  revenueSplitText,
  stripeSalesCount,
  stripeSalesRaw,
  payerKindLine,
  payerName,
  payerSubline,
  previousSalesRange,
  revenueChangePercent,
  salesAmountText,
  salesApprox,
  salesRate,
  salesTotalText,
  salesSumAmountText,
  salesSumNeedsFourDecimals,
  salesRevenueTile,
  salesSumText,
  amountDecimals,
  salesColumnTexts,
  type SalesMoney,
  salesChartDays,
  salesDayRange,
  salesRangeDays,
  tokenText,
  usdcExactText,
  usdcText,
  type SalesCatalogue,
  type SalesSummary,
} from '../sales'

const NOW = new Date('2026-11-18T09:30:00.000Z')
const WALLET = { kind: 'wallet' as const, name: null, address: '0x8f3a5e0b7c1d4a92e6f03b8d15c7a90e4b6d21c0' }

describe('the period', () => {
  it('is the last N UTC days including today', () => {
    expect(salesDayRange({ preset: '30d' }, NOW)).toEqual({ from: '2026-10-20', to: '2026-11-18' })
    expect(salesRangeDays(salesDayRange({ preset: '30d' }, NOW))).toBe(30)
    expect(salesDayRange({ preset: '7d' }, NOW)).toEqual({ from: '2026-11-12', to: '2026-11-18' })
  })

  it('takes a custom range as its own days, and defaults to 30 days for anything else', () => {
    expect(salesDayRange({ from: '2026-11-01', to: '2026-11-05' }, NOW)).toEqual({ from: '2026-11-01', to: '2026-11-05' })
    expect(salesDayRange({}, NOW)).toEqual({ from: '2026-10-20', to: '2026-11-18' })
  })

  it('compares with the period of the same length that ends the day before', () => {
    expect(previousSalesRange({ from: '2026-10-20', to: '2026-11-18' })).toEqual({ from: '2026-09-20', to: '2026-10-19' })
    expect(previousSalesRange({ from: '2026-11-01', to: '2026-11-05' })).toEqual({ from: '2026-10-27', to: '2026-10-31' })
  })
})

describe('payers', () => {
  it('names a contact and an own account, and calls every other payer Wallet', () => {
    expect(payerName({ kind: 'contact', name: 'Lumen Research', address: '0x1' })).toBe('Lumen Research')
    expect(payerName({ kind: 'own', name: 'Atlas', address: '0x2' })).toBe('Atlas')
    expect(payerName(WALLET)).toBe('Wallet')
    expect(payerName(null)).toBe('Wallet')
  })

  it('shows a wallet with its short address and never an address as a name', () => {
    expect(payerSubline(WALLET, false)).toBe('Wallet · 0x8f3a…21c0')
    expect(payerKindLine(WALLET)).toBe('0x8f3a…21c0')
    // A named kind that arrives without its name reads as a wallet, not as an address.
    expect(payerName({ kind: 'contact', name: null, address: WALLET.address })).toBe('Wallet')
    expect(payerSubline(null, true)).toBe('Several wallets')
  })
})

describe('a wallet is never named, whatever name it carries (owner decision 2, #4894)', () => {
  // A wallet that arrives with a name (another Haven user's agent, say) must
  // still read as "Wallet": the page never tells a merchant a payer uses Haven.
  const NAMED_WALLET = { kind: 'wallet' as const, name: "Someone's agent", address: WALLET.address }

  it('reads as Wallet in the name, the subline and the kind line', () => {
    expect(payerName(NAMED_WALLET)).toBe('Wallet')
    expect(payerSubline(NAMED_WALLET, false)).toBe('Wallet · 0x8f3a…21c0')
    expect(payerKindLine(NAMED_WALLET)).toBe('0x8f3a…21c0')
    expect(payerSubline(NAMED_WALLET, false)).not.toContain('Someone')
  })

  it('says an own payer is an account or an agent, which the read does not tell apart', () => {
    expect(payerKindLine({ kind: 'own', name: 'Atlas', address: '0x2' })).toBe('Your account or agent')
  })
})

describe('amounts', () => {
  it('floors a token figure under four decimals', () => {
    expect(tokenText(0.00004)).toBe('<0.0001 USDC')
    expect(usdcText('10')).toBe('<0.0001 USDC')
    expect(usdcText('4500')).toBe('0.0045 USDC')
    expect(usdcText('0')).toBe('0.00 USDC')
  })

  const BASE = 8453
  const RATES = { usd: 0.9998, eur: 0.92, sek: 10.5 }
  const usd: SalesMoney = { currency: 'USD', chainId: BASE, rates: RATES }
  const sek: SalesMoney = { currency: 'SEK', chainId: BASE, rates: RATES }
  const eur: SalesMoney = { currency: 'EUR', chainId: BASE, rates: RATES }
  const nbsp = '\u00a0'

  // #5088 (owner decision 3): a revenue SUM shows its sub-cent part. The
  // cold run's data: payments of 0.001 and 0.0025 in the account and a 0.01
  // Stripe-held sale — revenue 0.0135, one payer's row 0.011, another 0.0025.
  describe('revenue sums (#5088)', () => {
    const token: SalesMoney = { ...sek, rates: undefined }

    it('shows the sub-cent part of a sum in $ mode: $0.0135, $0.0110, $0.0025', () => {
      expect(salesSumText('13500', usd)).toBe('$0.0135')
      expect(salesSumAmountText('11000', usd)).toBe('$0.0110')
      expect(salesSumAmountText('2500', usd)).toBe('$0.0025')
      // #5193: a single amount follows the same rule now.
      expect(salesAmountText('13500', usd)).toBe('$0.0135')
      expect(salesAmountText('11000', usd)).toBe('$0.0110')
    })

    it('shows the same sums with 4 decimals in USDC mode', () => {
      expect(salesSumText('13500', token)).toBe('0.0135 USDC')
      expect(salesSumAmountText('11000', token)).toBe('0.0110 USDC')
      expect(salesSumAmountText('1234500', token)).toBe('1.2345 USDC')
    })

    it('a sum with no sub-cent part keeps 2 decimals: 0.30 + 0.20 is $0.50', () => {
      expect(salesSumText('500000', usd)).toBe('$0.50')
      expect(salesSumAmountText('500000', token)).toBe('0.50 USDC')
      expect(salesSumNeedsFourDecimals('500000', usd)).toBe(false)
    })

    it('a remainder of half a cent or more keeps its sub-cent part too: 6 x 0.001 is $0.0060, not $0.01', () => {
      expect(salesSumAmountText('6000', usd)).toBe('$0.0060')
      expect(salesSumAmountText('7000', usd)).toBe('$0.0070')
      expect(salesSumText('16500', usd)).toBe('$0.0165')
      expect(salesSumAmountText('16500', token)).toBe('0.0165 USDC')
      // #5193: the single-amount rule is the same rule now.
      expect(salesAmountText('6000', usd)).toBe('$0.0060')
      expect(salesAmountText('16500', usd)).toBe('$0.0165')
    })

    it('an already sub-cent sum keeps the floor: <$0.0001, never $0.0000', () => {
      expect(salesSumAmountText('30', usd)).toBe('<$0.0001')
      expect(salesSumAmountText('-13500', usd)).toBe('-$0.0135')
    })

    it('in a converted currency (≈) the sub-cent part counts only if it is under half a cent there', () => {
      // 0.001 USDC is 0.0105 kr at 10.5: no false 4-decimal precision on a converted figure.
      expect(salesSumNeedsFourDecimals('11000', sek)).toBe(false)
      expect(salesSumText('11000', sek)).toBe(salesTotalText('11000', sek))
      expect(salesSumText('1234567891', sek)).toBe(salesTotalText('1234567891', sek))
      // 0.0001 USDC is 0.00105 kr: under half an öre, so it does.
      expect(salesSumNeedsFourDecimals('1110100', sek)).toBe(true)
      expect(salesSumAmountText('1110100', sek)).toBe(`11,6561${nbsp}kr`)
    })

    it('the Revenue tile figure in USDC mode moves USDC to the unit and goes compact from 1,000 (#5105)', () => {
      expect(salesRevenueTile('12345678900', token)).toEqual({ value: '12,345.6789', unit: 'USDC', valueSize: 'compact' })
      expect(salesRevenueTile('1000000000', token)).toEqual({ value: '1,000.00', unit: 'USDC', valueSize: 'compact' })
      expect(salesRevenueTile('999990000', token)).toEqual({ value: '999.99', unit: 'USDC', valueSize: 'default' })
      // The printed figure decides, and it rounds DOWN to four decimals
      // (owner decision 2026-12-10): 999.99995 prints as 999.9999, three
      // integer digits, so the default size.
      expect(salesRevenueTile('999999950', token)).toEqual({ value: '999.9999', unit: 'USDC', valueSize: 'default' })
      expect(salesRevenueTile('-12345678900', token)).toEqual({ value: '-12,345.6789', unit: 'USDC', valueSize: 'compact' })
      expect(salesRevenueTile('13500', token)).toEqual({ value: '0.0135', unit: 'USDC', valueSize: 'default' })
    })

    it('a $, kr or € Revenue figure keeps its default size and has no unit, however long (#5105)', () => {
      expect(salesRevenueTile('12345678900', usd)).toEqual({ value: '$12,345.6789', valueSize: 'default' })
      expect(salesRevenueTile('12345678900', sek)).toEqual({ value: salesSumText('12345678900', sek), valueSize: 'default' })
    })

    it('the split names each part with its sub-cent part', () => {
      const split = {
        revenue_raw: '21000',
        revenue_in_account_raw: '11000',
        received_in_stripe: { count: 1, amount_raw: '10000' },
      } as unknown as SalesSummary
      // The in-Haven part is itself a sum: 0.011, not "$0.01".
      expect(revenueSplitText(split, usd)).toBe('$0.0110 in Haven · $0.01 in Stripe')
    })
  })

  it('follows the one rule in USD (#5193)', () => {
    expect(salesAmountText('18000', usd)).toBe('$0.0180')
    expect(salesAmountText('4500', usd)).toBe('$0.0045')
    expect(salesAmountText('2140000', usd)).toBe('$2.14')
  })

  it('the average sale keeps the 2026-10-22 rule: two decimals unless under a cent (#5193 item 6)', () => {
    expect(salesTotalText('70500', usd)).toBe('$0.07')
    expect(salesTotalText('3500', usd)).toBe('$0.0035')
  })

  it('strikes USD 1:1 from the registry peg, never reading rates.usd, and never marks it', () => {
    expect(salesRate(usd)).toBe(1)
    expect(salesAmountText('2140000', usd)).toBe('$2.14')
    expect(salesAmountText('2140000', { ...usd, rates: undefined })).toBe('$2.14')
    expect(salesApprox(usd, 'total')).toBe(false)
    expect(salesTotalText('2140000', usd)).toBe('$2.14')
  })

  it('converts SEK and EUR by the rate and marks totals and details, never rows', () => {
    expect(salesAmountText('2140000', sek)).toBe(`22,47${nbsp}kr`)
    expect(salesAmountText('2140000', eur)).toBe(`1,97${nbsp}\u20ac`)
    expect(salesApprox(sek, 'total')).toBe(true)
    expect(salesApprox(eur, 'detail')).toBe(true)
    expect(salesApprox(sek, 'row')).toBe(false)
    expect(salesTotalText('2140000', sek)).toBe(`\u224822,47${nbsp}kr`)
  })

  it('reads in USDC, not a converted figure, where that currency has no rate or no rates are on the wire', () => {
    expect(salesAmountText('2140000', { ...sek, rates: { ...RATES, sek: null } })).toBe('2.14 USDC')
    expect(salesAmountText('4500', { ...eur, rates: null as never })).toBe('0.0045 USDC')
    expect(salesAmountText('2140000', { ...sek, rates: undefined })).toBe('2.14 USDC')
    expect(salesApprox({ ...sek, rates: undefined }, 'total')).toBe(false)
    expect(salesTotalText('2140000', { ...sek, rates: undefined })).toBe('2.14 USDC')
  })

  it('does not treat an unknown chain as pegged: USD then needs its rate', () => {
    expect(salesRate({ currency: 'USD', chainId: null, rates: undefined })).toBeNull()
    expect(salesRate({ currency: 'USD', chainId: null, rates: RATES })).toBe(0.9998)
  })
})

/**
 * The one precision decision (epic #5192, #5193): two decimals by default,
 * four when needed, never three or five. Every row below is mutation-proven —
 * the comment names the mutation it catches.
 */
describe('the one precision decision (#5193)', () => {
  const BASE = 8453
  const RATES = { usd: 0.9998, eur: 0.92, sek: 10.5 }
  const usd: SalesMoney = { currency: 'USD', chainId: BASE, rates: RATES }
  const sek: SalesMoney = { currency: 'SEK', chainId: BASE, rates: RATES }
  const eur: SalesMoney = { currency: 'EUR', chainId: BASE, rates: RATES }
  const token: SalesMoney = { currency: 'SEK', chainId: BASE, rates: undefined }

  /** The fraction digits a printed figure carries, whatever the currency's separators. */
  function fractionDigits(text: string): number {
    const body = text.replace(/[^\d.,]/g, '')
    const separator = text.includes(' USDC') || text.includes('$') ? '.' : ','
    const at = body.lastIndexOf(separator)
    return at === -1 ? 0 : body.length - at - 1
  }

  it('answers two or four for one atomic amount', () => {
    const rows: Array<[string, SalesMoney, 2 | 4, string]> = [
      // A whole cent is two decimals. Mutation: a rule that always shows four.
      ['500000', usd, 2, 'a whole cent'],
      // Unconverted, the third or fourth decimal is not zero: four.
      ['18000', usd, 4, '0.018'],
      ['13500', usd, 4, '0.0135'],
      ['1234500', usd, 4, '1.2345'],
      // Judged on the amount ROUNDED to four decimals, so 1.00001 is a whole
      // cent. Mutation: judging the raw remainder instead of the rounded amount.
      ['1000010', usd, 2, '1.00001'],
      // Judged on the MAGNITUDE. Mutation: a sign-sensitive comparison.
      ['-13500', usd, 4, 'a negative sub-cent amount'],
      // Converted, a remainder at or above half a cent is two: 0.001 USDC is
      // 0.0105 kr, which rounds honestly to 0.01 kr. Mutation: dropping the
      // converted branch, which would answer four.
      ['11000', sek, 2, 'a converted remainder at half a cent'],
      // Converted, a remainder under half a cent is four: 0.0001 USDC is
      // 0.00105 kr, which two decimals would print as 0.00.
      ['1110100', sek, 4, 'a converted remainder under half a cent'],
    ]
    for (const [raw, money, expected, label] of rows) {
      expect(amountDecimals(raw, money), label).toBe(expected)
    }
    // Under the floor: the floor string, never $0.00.
    expect(amountDecimals('40', usd)).toBe(4)
    expect(salesAmountText('40', usd)).toBe('<$0.0001')
  })

  it('answers for a column: four for every value when any value needs four', () => {
    // 1.56, 0.065 and 0.005: the column shows four, so the points line up.
    expect(amountDecimals(['1560000', '65000', '5000'], usd)).toBe(4)
    expect(salesColumnTexts(['1560000', '65000', '5000'], usd)).toEqual(['$1.5600', '$0.0650', '$0.0050'])
    // 1.56 and 0.03: every value is a whole cent, so the column shows two.
    expect(amountDecimals(['1560000', '30000'], usd)).toBe(2)
    expect(salesColumnTexts(['1560000', '30000'], usd)).toEqual(['$1.56', '$0.03'])
    // A converted column where one value needs four: four for all.
    expect(amountDecimals(['11000', '1110100'], sek)).toBe(4)
    // A value under the floor inside a four-decimal column still reads the floor.
    expect(salesColumnTexts(['1560000', '40'], usd)).toEqual(['$1.5600', '<$0.0001'])
  })

  it('property: every output has two or four decimals, or is the floor string', () => {
    const monies = [usd, sek, eur, token]
    const amounts = [
      '0', '1', '40', '49', '50', '99', '100', '4500', '5000', '6000', '9999', '10000',
      '13500', '18000', '500000', '1000010', '1234500', '999999950', '12345678900',
      '-13500', '-1234500', '-40',
    ]
    for (let i = 0; i < 400; i += 1) amounts.push(String(i * 137 + 3))
    for (const money of monies) {
      for (const raw of amounts) {
        const text = salesAmountText(raw, money)
        // #5195: never a zero string for a non-zero input. `0.00 USDC`,
        // `$0.00` and `0,0000 kr` all fail here; the floor string does not.
        if (BigInt(raw) !== 0n) {
          expect(/[1-9]/.test(text), `${raw} in ${money.currency}: ${text}`).toBe(true)
        }
        if (/<.*0[.,]0001/.test(text)) continue
        expect([2, 4], `${raw} in ${money.currency}: ${text}`).toContain(fractionDigits(text))
      }
    }
    // The same for the per-value USDC texts.
    for (const raw of amounts) {
      for (const text of [usdcText(raw), tokenText(Number(raw) / 1e6)]) {
        if (BigInt(raw) !== 0n) expect(/[1-9]/.test(text), `${raw}: ${text}`).toBe(true)
        if (text.includes('<0.0001')) continue
        expect([2, 4], `${raw}: ${text}`).toContain(fractionDigits(text))
      }
    }
  })

  // #5195: the two defects of merged #5193 the shared token formatter removes.
  describe('token figures round down, and nothing under 0.0001 reads zero (#5195)', () => {
    const nbsp = '\u00a0'

    it('usdcText and tokenText round DOWN to four, never to nearest', () => {
      expect(usdcText('1999999')).toBe('1.9999 USDC')
      expect(tokenText(1.999999)).toBe('1.9999 USDC')
      expect(usdcText('1239999')).toBe('1.2399 USDC')
      expect(usdcText('1000010')).toBe('1.00 USDC')
      expect(usdcText('999999950')).toBe('999.9999 USDC')
      // The same amount in every token-mode path.
      expect(salesAmountText('1999999', token)).toBe('1.9999 USDC')
      expect(salesColumnTexts(['1999999', '1000000'], token)).toEqual(['1.9999 USDC', '1.0000 USDC'])
    })

    it('tokenText converts its float to atomic first: 0.57 is 0.57, not 0.5699', () => {
      expect(tokenText(0.57)).toBe('0.57 USDC')
      expect(tokenText(0.1 + 0.2)).toBe('0.30 USDC')
      expect(tokenText(1.1 * 3)).toBe('3.30 USDC')
    })

    it('keeps Sales grouping and the sign', () => {
      expect(usdcText('1234500000')).toBe('1,234.50 USDC')
      expect(tokenText(1234.5)).toBe('1,234.50 USDC')
      expect(usdcText('-13500')).toBe('-0.0135 USDC')
      expect(tokenText(-0.00004)).toBe('-<0.0001 USDC')
    })

    it.each(['50', '60', '99'])('atomic %s reads the floor string in USDC and at the USDC peg', (raw) => {
      expect(usdcText(raw)).toBe('<0.0001 USDC')
      expect(tokenText(Number(raw) / 1e6)).toBe('<0.0001 USDC')
      expect(salesAmountText(raw, token)).toBe('<0.0001 USDC')
      expect(salesSumAmountText(raw, token)).toBe('<0.0001 USDC')
      expect(salesAmountText(raw, usd)).toBe('<$0.0001')
      expect(salesSumText(raw, usd)).toBe('<$0.0001')
      expect(amountDecimals(raw, usd)).toBe(4)
      expect(amountDecimals(raw, token)).toBe(4)
    })

    it('the floor string holds inside a column, and for a negative amount', () => {
      expect(salesColumnTexts(['1560000', '60'], usd)).toEqual(['$1.5600', '<$0.0001'])
      expect(salesColumnTexts(['1560000', '60'], token)).toEqual(['1.5600 USDC', '<0.0001 USDC'])
      expect(salesAmountText('-60', usd)).toBe('-<$0.0001')
      expect(salesAmountText('-60', token)).toBe('-<0.0001 USDC')
    })

    it('0.0001 itself is not under the floor', () => {
      expect(usdcText('100')).toBe('0.0001 USDC')
      expect(salesAmountText('100', usd)).toBe('$0.0001')
      expect(salesAmountText('199', usd)).toBe('$0.0001')
    })

    it('converted, an amount under 0.0001 USDC keeps its own magnitude, never 0,00', () => {
      // 60 atomic at 10.5 is 0.00063 kr.
      expect(salesAmountText('60', sek)).toBe(`0,0006${nbsp}kr`)
      expect(salesAmountText('50', sek)).toBe(`0,0005${nbsp}kr`)
      expect(salesAmountText('99', sek)).toBe(`0,0010${nbsp}kr`)
      expect(salesSumText('60', sek)).toBe(`\u22480,0006${nbsp}kr`)
      expect(salesColumnTexts(['1110100', '60'], sek)).toEqual([`11,6561${nbsp}kr`, `0,0006${nbsp}kr`])
      // 60 atomic at 0.92 is 0.0000552 EUR: still four decimals, not zero.
      expect(salesAmountText('60', eur)).toBe(`0,0001${nbsp}\u20ac`)
      // Under the fiat floor after conversion: the floor string in that currency.
      expect(salesAmountText('3', sek)).toBe(`<0,0001${nbsp}kr`)
    })
  })
})

describe('what the summary says', () => {
  const summary = {
    revenue_raw: '2140000',
    sales: 3,
    without_product: { count: 1, amount_raw: '1000000' },
    own_moves: { count: 2, amount_raw: '500000' },
    by_day: [{ day: '2026-11-17', payments: 2, sales: 1, revenue_raw: '1000000' }],
  } as unknown as SalesSummary

  it('lists every payment but counts only revenue ones as revenue', () => {
    expect(ledgerCount(summary)).toBe(6)
  })

  it('#4981: does not count a Stripe-held sale twice, because `sales` already includes it', () => {
    // 3 sales (one of them received in Stripe) + 1 with no product + 2 own moves = 6 rows.
    const withStripe = { ...summary, received_in_stripe: { count: 1, amount_raw: '10000' } } as SalesSummary
    expect(ledgerCount(withStripe)).toBe(6)
    expect(ledgerCount(withStripe)).toBe(ledgerCount(summary))
    expect(accountLedgerCount(withStripe)).toBe(6)
    expect(stripeSalesCount(withStripe)).toBe(1)
    expect(stripeSalesRaw(withStripe)).toBe('10000')
    // An older backend without the field reads as none.
    expect(stripeSalesCount(summary)).toBe(0)
    expect(stripeSalesRaw(summary)).toBe('0')
  })

  it('#4981: a period with only Stripe sales is not empty, because the sale is a sale', () => {
    const none = { ...summary, sales: 0, without_product: { count: 0, amount_raw: '0' }, own_moves: { count: 0, amount_raw: '0' } } as unknown as SalesSummary
    expect(isEmptyPeriod(none)).toBe(true)
    expect(isEmptyPeriod({ ...none, sales: 1, received_in_stripe: { count: 1, amount_raw: '10000' } } as SalesSummary)).toBe(false)
  })

  describe('where it was received (#4981)', () => {
    const RATES = { usd: 0.9998, eur: 0.92, sek: 10.5 }
    const usd: SalesMoney = { currency: 'USD', chainId: 8453, rates: RATES }
    const sek: SalesMoney = { currency: 'SEK', chainId: 8453, rates: RATES }
    const split = {
      ...summary,
      revenue_raw: '12500',
      revenue_in_account_raw: '2500',
      received_in_stripe: { count: 1, amount_raw: '10000' },
    } as unknown as SalesSummary

    it('reads the in-account part from the wire only; an older backend shows no split (#4981 review)', () => {
      expect(revenueInAccountRaw(split)).toBe('2500')
      const older = { ...split, revenue_in_account_raw: undefined } as unknown as SalesSummary
      expect(revenueInAccountRaw(older)).toBeNull()
      expect(revenueSplitText(older, { currency: 'USD', chainId: 8453, rates: undefined })).toBeNull()
    })

    it('words the split in the display currency, and only when there is a Stripe sale', () => {
      expect(revenueSplitText(split, usd)).toBe('$0.0025 in Haven · $0.01 in Stripe')
      expect(revenueSplitText({ ...split, received_in_stripe: { count: 0, amount_raw: '0' } } as SalesSummary, usd)).toBeNull()
      expect(revenueSplitText(summary, usd)).toBeNull()
      expect(revenueSplitText(split, sek)).toMatch(/^≈.* in Haven · ≈.* in Stripe$/)
    })

    it('splits each day into In Haven and In Stripe, dropping a zero segment', () => {
      const stripeDays = {
        ...split,
        by_day: [
          { day: '2026-11-16', payments: 1, sales: 1, revenue_raw: '1000000', in_stripe_raw: '0' },
          { day: '2026-11-17', payments: 2, sales: 2, revenue_raw: '1500000', in_stripe_raw: '500000' },
          { day: '2026-11-18', payments: 1, sales: 1, revenue_raw: '250000', in_stripe_raw: '250000' },
        ],
      } as unknown as SalesSummary
      const days = salesChartDays(stripeDays, { from: '2026-11-16', to: '2026-11-18' })
      expect(days[0].series.map((x) => [x.name, x.seriesIndex, x.amount])).toEqual([['In Haven', 0, 1]])
      expect(days[1].series.map((x) => [x.name, x.seriesIndex, x.amount])).toEqual([['In Haven', 0, 1], ['In Stripe', 1, 0.5]])
      // A Stripe-only day draws one segment.
      expect(days[2].series.map((x) => [x.name, x.seriesIndex, x.amount])).toEqual([['In Stripe', 1, 0.25]])
    })

    it('draws one Revenue series when an older backend sends no per-day Stripe part (#4981 review)', () => {
      const older = {
        ...split,
        by_day: [{ day: '2026-11-17', payments: 2, sales: 2, revenue_raw: '1500000' }],
      } as unknown as SalesSummary
      const [day] = salesChartDays(older, { from: '2026-11-17', to: '2026-11-17' })
      expect(day.series.map((x) => x.name)).not.toContain('In Haven')
      expect(day.series.map((x) => x.amount)).toEqual([1.5])
    })

    it('strikes both segments in the display currency', () => {
      const stripeDays = {
        ...split,
        by_day: [{ day: '2026-11-17', payments: 2, sales: 2, revenue_raw: '1500000', in_stripe_raw: '500000' }],
      } as unknown as SalesSummary
      const [day] = salesChartDays(stripeDays, { from: '2026-11-17', to: '2026-11-17' }, 10)
      expect(day.series.map((x) => x.amount)).toEqual([10, 5])
    })
  })

  it('#4954: Stripe-held is the row\'s held_by, and nothing else', () => {
    expect(isStripeHeld({ held_by: 'stripe' })).toBe(true)
    expect(isStripeHeld({ held_by: 'account' })).toBe(false)
    expect(isStripeHeld({})).toBe(false)
  })

  it('gives a comparison only where the period before had revenue', () => {
    expect(revenueChangePercent(summary, { ...summary, revenue_raw: '1070000' })).toBeCloseTo(100)
    expect(revenueChangePercent(summary, { ...summary, revenue_raw: '0' })).toBeNull()
    expect(revenueChangePercent(summary, null)).toBeNull()
  })

  it('draws one slot per calendar day, empty on a quiet day', () => {
    const days = salesChartDays(summary, { from: '2026-11-16', to: '2026-11-18' })
    expect(days.map((d) => d.label)).toEqual(['16 Nov', '17 Nov', '18 Nov'])
    expect(days.map((d) => d.series.length)).toEqual([0, 1, 0])
    expect(days[1].series[0].amount).toBe(1)
  })
})

describe('exact USDC prices (a token surface)', () => {
  it('keeps every decimal the atomic amount has, and never fewer than two', () => {
    expect(usdcExactText('18000')).toBe('0.018 USDC')
    expect(usdcExactText('100')).toBe('0.0001 USDC')
    expect(usdcExactText('1000000')).toBe('1.00 USDC')
    expect(usdcExactText('1230000')).toBe('1.23 USDC')
    expect(usdcExactText('1234567')).toBe('1.234567 USDC')
    expect(usdcExactText('0')).toBe('0.00 USDC')
    expect(usdcExactText('12345000000')).toBe('12,345.00 USDC')
  })
})

describe('the catalogue', () => {
  const none: SalesCatalogue = {
    deployment_url: null,
    last_read_at: null,
    last_read_status: 'never',
    last_read_detail: null,
    mismatch: false,
    mismatch_reason: null,
    document_name: null,
    document_operator_name: null,
    document_network: null,
    document_pay_to: null,
    document_updated: null,
    products: [],
  }
  const saved = { ...none, deployment_url: 'https://inference.example.com' }

  it('names the view the read puts the Products tab in', () => {
    expect(catalogueView(none)).toBe('none')
    expect(catalogueView(saved)).toBe('never')
    expect(catalogueView({ ...saved, last_read_status: 'ok' })).toBe('ok')
    expect(catalogueView({ ...saved, last_read_status: 'unreachable' })).toBe('unreachable')
    expect(catalogueView({ ...saved, last_read_status: 'malformed' })).toBe('malformed')
    expect(catalogueView({ ...saved, last_read_status: 'refused' })).toBe('refused')
    // A mismatch wins over the status the flag rides on.
    expect(catalogueView({ ...saved, last_read_status: 'ok', mismatch: true })).toBe('mismatch')
    expect(catalogueView({ ...saved, last_read_status: 'mismatch' })).toBe('mismatch')
  })

  it('flags the tabs only for a list Haven is not using or could not read', () => {
    expect(catalogueNeedsAttention(null)).toBe(false)
    expect(catalogueNeedsAttention(none)).toBe(false)
    expect(catalogueNeedsAttention({ ...saved, last_read_status: 'ok' })).toBe(false)
    expect(catalogueNeedsAttention({ ...saved, last_read_status: 'unreachable' })).toBe(true)
    expect(catalogueNeedsAttention({ ...saved, mismatch: true })).toBe(true)
  })

  it('reads the chain and host from the strings the document carries', () => {
    expect(catalogueChainId('eip155:8453')).toBe(8453)
    expect(catalogueChainId('solana:mainnet')).toBeUndefined()
    expect(catalogueChainId(null)).toBeUndefined()
    expect(catalogueHost('https://inference.example.com')).toBe('inference.example.com')
    expect(catalogueHost('not a url')).toBe('not a url')
  })

  it('tells an on-chain hash from a held-by-Stripe reference', () => {
    expect(isOnChainHash(`0x${'ab'.repeat(32)}`)).toBe(true)
    expect(isOnChainHash('pi_3Q8example')).toBe(false)
    expect(isOnChainHash('0xab')).toBe(false)
  })
})

describe('filters and Last paid (#4960)', () => {
  // Local-time instants: the text is the VIEWER's clock, whatever zone runs the test.
  const now = new Date(2026, 10, 17, 20, 0)

  it('says Today with the time for a payment earlier today', () => {
    expect(lastPaidText(new Date(2026, 10, 17, 14, 17).toISOString(), now)).toBe('Today, 14:17')
  })

  it('says the day and the time for an earlier day of this year, and adds the year otherwise', () => {
    expect(lastPaidText(new Date(2026, 10, 12, 9, 10).toISOString(), now)).toBe('12 Nov, 09:10')
    expect(lastPaidText(new Date(2026, 10, 16, 23, 59).toISOString(), now)).toBe('16 Nov, 23:59')
    expect(lastPaidText(new Date(2025, 10, 12, 9, 10).toISOString(), now)).toBe('12 Nov 2025, 09:10')
  })

  it('sends a search only from two characters, counted as the backend counts them (code points)', () => {
    expect(salesSearchTerm('a')).toBe('')
    expect(salesSearchTerm('  a  ')).toBe('')
    expect(salesSearchTerm('ab')).toBe('ab')
    // One emoji is TWO UTF-16 units but ONE character to the backend's schema: not sent.
    expect(salesSearchTerm('😀')).toBe('')
    expect(salesSearchTerm('😀😀')).toBe('😀😀')
    // Cut at 100 characters without splitting a surrogate pair.
    const long = '😀'.repeat(120)
    expect(Array.from(salesSearchTerm(long))).toHaveLength(100)
    expect(salesSearchTerm(long)).toBe('😀'.repeat(100))
  })

  it('keeps any product id intact through the comma-joined URL facet', () => {
    for (const id of ['chat', 'pro,annual', ' padded ', 'all', 'ALL', '~tilde', '100%', 'a b']) {
      const value = productFacetValue(id)
      expect(value.includes(','), id).toBe(false)
      expect(value, id).toBe(value.trim())
      expect(value.toLowerCase(), id).not.toBe('all')
      expect(productIdFromFacetValue(value), id).toBe(id)
    }
    // An ordinary id is written as itself.
    expect(productFacetValue('chat')).toBe('chat')
  })
})

describe('the Overview link a row opens (#5189)', () => {
  it('selects exactly one facet, and no tab', () => {
    expect(salesOverviewLinkTarget({ key: 'payer', value: '0xabc' }, SALES_DEFAULT_PERIOD)).toBe('/sales?payer=0xabc')
    expect(salesOverviewLinkTarget({ key: 'product', value: 'chat' }, SALES_DEFAULT_PERIOD)).toBe('/sales?product=chat')
    expect(salesOverviewLinkTarget({ key: 'recorded', value: 'no_product' }, SALES_DEFAULT_PERIOD)).toBe(
      '/sales?recorded=no_product',
    )
  })

  it('carries the period as the codec writes it', () => {
    // The page default is omitted, exactly as `serializeListState` deletes it.
    expect(salesOverviewLinkTarget({ key: 'payer', value: '0xabc' }, { preset: '30d' })).toBe('/sales?payer=0xabc')
    expect(salesOverviewLinkTarget({ key: 'payer', value: '0xabc' }, undefined)).toBe('/sales?payer=0xabc')
    // A rolling preset stays a preset, never turned into dates.
    expect(salesOverviewLinkTarget({ key: 'payer', value: '0xabc' }, { preset: '7d' })).toBe('/sales?payer=0xabc&period=7d')
    // A custom range carries both days.
    expect(
      salesOverviewLinkTarget({ key: 'payer', value: '0xabc' }, { from: '2026-10-19', to: '2026-11-17' }),
    ).toBe('/sales?payer=0xabc&from=2026-10-19&to=2026-11-17')
  })

  it('round-trips a product id the facet codec had to escape', () => {
    const href = salesOverviewLinkTarget({ key: 'product', value: productFacetValue('pro,annual') }, SALES_DEFAULT_PERIOD)
    const params = new URLSearchParams(href.split('?')[1])
    expect(productIdFromFacetValue(params.get('product') ?? '')).toBe('pro,annual')
  })
})
