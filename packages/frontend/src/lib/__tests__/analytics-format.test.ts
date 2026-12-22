import { describe, expect, it } from 'vitest'
import { currentPeriodBounds } from '@haven_ai/core'
import {
  analyticsColumnDecimals,
  analyticsCurrencyLocale,
  budgetBandsCaption,
  formatAnalyticsAmount,
  formatAnalyticsAmountCompact,
  formatBudgetResetDate,
  formatRefusedCount,
  formatSharePercent,
  lastPaymentCaption,
  paymentsAgentsCaption,
  spentComparisonCaption,
  unknownRecipientShortAddress,
  formatAnalyticsTick,
  formatAnalyticsValue,
} from '../analytics-format'

/**
 * The formatter contract for the Analytics surface (#2947, slice C).
 *
 * The load-bearing expectation across this whole file is that a formatter is a
 * RENDERER, not a calculator: every input here is a value that already exists
 * on `GET /analytics/overview`'s response, in the type the endpoint sends it
 * (money as a numeric STRING — slice B books fiat via `::text` in SQL and
 * never coerces). A test that fed these functions a number where the wire
 * carries a string would be testing a call site that does not exist.
 *
 * The exact strings below are what this repo's Node (`v22`, full ICU) emits,
 * read off the real formatter rather than guessed: the EUR form puts the
 * symbol AFTER the figure behind a no-break space. It was wrong in the first
 * draft of this file, which is the argument for reading it off the run.
 */

describe('formatAnalyticsAmount', () => {
  it('renders a booked decimal string as USD, parsed only at the edge', () => {
    // The endpoint's own shape: `totals.spent` arrives as "324.75".
    expect(formatAnalyticsAmount('324.75', 'USD')).toBe('$324.75')
    expect(formatAnalyticsAmount('12.50', 'USD')).toBe('$12.50')
  })

  it('renders EUR in the locale form: grouped with a comma, symbol after, no-break space between', () => {
    // The wire is dot-delimited everywhere (SQL `::text`); only the DISPLAY is
    // locale-formatted. The `\u00A0` is the no-break space Intl emits between
    // figure and symbol in de-DE — pinned because a plain space there would
    // let the amount and its currency break onto two lines in a narrow table
    // cell, which reads as two different figures.
    expect(formatAnalyticsAmount('1234.56', 'EUR')).toBe('1.234,56\u00A0€')
  })

  it('renders a booked zero as zero, not as blank or as a dash', () => {
    // The fees tile does NOT use this when the flag is off (it renders words
    // instead), but refusals do, and a $0.00 refused amount is a real reading
    // of a real row.
    expect(formatAnalyticsAmount('0', 'USD')).toBe('$0.00')
    expect(formatAnalyticsAmount('0.00', 'USD')).toBe('$0.00')
  })

  it('groups thousands and keeps both decimals on a large figure', () => {
    // Float smearing is why these fields are strings on the wire; the pin is
    // that the render is exact to the cent the endpoint sent.
    expect(formatAnalyticsAmount('1234567.89', 'USD')).toBe('$1,234,567.89')
    expect(formatAnalyticsAmount('0.30', 'USD')).toBe('$0.30')
  })

  it('renders a negative booked amount with the minus outside the symbol', () => {
    // The correction-row case: a refund nets into the window's sum. Pinned
    // because a screen reader reads this cell verbatim, and "-$4.20" and
    // "$-4.20" are not the same thing to hear.
    expect(formatAnalyticsAmount('-4.20', 'USD')).toBe('-$4.20')
  })
})

describe('formatAnalyticsAmountCompact', () => {
  it('keeps a figure under the threshold exact and compacts only what Intl compacts', () => {
    // The mobile agents row reads this form at a glance, so a value that has
    // not reached the thousands must NOT gain a suffix — and one that has must
    // not be printed in full width.
    expect(formatAnalyticsAmountCompact('12.50', 'USD')).toBe('$12.50')
    expect(formatAnalyticsAmountCompact('324.75', 'USD')).toBe('$324.75')
    expect(formatAnalyticsAmountCompact('1234.00', 'USD')).toBe('$1.23K')
  })
})

describe('formatSharePercent', () => {
  it('rounds the endpoint fraction to a whole percent for the share column', () => {
    // `share` is the response's one number-typed money-adjacent field, and B
    // derives it (spent divided by the window total) rather than shipping a
    // string, so the rounding is this file's to own — and to pin.
    expect(formatSharePercent(0.9615)).toBe('96%')
    expect(formatSharePercent(0.0385)).toBe('4%')
    expect(formatSharePercent(0)).toBe('0%')
    expect(formatSharePercent(1)).toBe('100%')
  })

  it('never reads 0% for a share that is not zero (#5233)', () => {
    // The sub-cent fixture's second agent: $0.0031 of $312.5014.
    expect(formatSharePercent(0.0031 / 312.5014)).toBe('<1%')
    expect(formatSharePercent(0.0049)).toBe('<1%')
    // The other side of the boundary rounds to a real 1%.
    expect(formatSharePercent(0.005)).toBe('1%')
    // Exactly nothing is still nothing.
    expect(formatSharePercent(0)).toBe('0%')
  })

  it('never reads 100% for a share that is not the whole (#5233)', () => {
    expect(formatSharePercent(0.994)).toBe('99%')
    expect(formatSharePercent(0.995)).toBe('>99%')
    // The sub-cent fixture's first agent: $312.4983 of $312.5014.
    expect(formatSharePercent(312.4983 / 312.5014)).toBe('>99%')
    // Exactly all of it is still all of it.
    expect(formatSharePercent(1)).toBe('100%')
  })
})

describe('formatRefusedCount (#4426)', () => {
  it('prints the count alone when the attempts agree, and the attempts beside it when they do not', () => {
    // One home for the Refused string the desktop cell and the phone row
    // both print. Mutations: always append the attempts → the first pin is
    // red; a different separator → the second is red.
    expect(formatRefusedCount(1, 1)).toBe('1')
    expect(formatRefusedCount(1, 2)).toBe('1 · 2 attempts')
    expect(formatRefusedCount(0, 0)).toBe('0')
  })
})

describe('formatBudgetResetDate', () => {
  // #3844: the period-end voice is the caption helper's `formatNextEvent` —
  // the same three-distance phrasing a budget meter's "refills …" line uses.
  // `nowMs` is a parameter (nothing here reads the clock), the zone is
  // explicit, and the end instant is a boundary of `start_date` via
  // `currentPeriodBounds` in `@haven_ai/core`, not an invented timestamp.
  const TZ = 'Europe/Stockholm'
  // start_date 2026-10-08T12:02:00Z, period 86 400 s, now 2026-10-09T09:00Z
  // → the same anchor fixture #3806 pins for `currentPeriodBounds`.
  const startSec = Math.floor(Date.parse('2026-10-08T12:02:00Z') / 1000)
  const nowMs = Date.parse('2026-10-09T09:00:00Z')

  it('says "in 3h" when the end is under 24 h away', () => {
    const end = currentPeriodBounds(startSec, 86_400, Math.floor(nowMs / 1000)).end * 1000
    expect(end).toBe(Date.parse('2026-10-09T12:02:00Z'))
    // 3 h 2 m away rounds to whole hours in the helper's near band.
    expect(formatBudgetResetDate(new Date(end).toISOString(), nowMs, TZ)).toBe('in 3h')
  })

  it('says "Thu 14:02" when the end is under 7 days away', () => {
    const end = currentPeriodBounds(startSec, 4 * 86_400, Math.floor(nowMs / 1000)).end * 1000
    // 2026-10-12T12:02:00Z is a Monday; 14:02 in Stockholm (UTC+2).
    expect(formatBudgetResetDate(new Date(end).toISOString(), nowMs, TZ)).toBe('Mon 14:02')
  })

  it('renders the far band as day and short month, with no year', () => {
    // A delegation period is short by nature, so a year would read as a
    // period years away. A 30-day budget's boundary: 2026-11-07T12:02:00Z —
    // the helper's ≥ 7-day band, the voice this formatter used to roll
    // itself, now byte-identical from the helper.
    const end = currentPeriodBounds(startSec, 30 * 86_400, Math.floor(nowMs / 1000)).end * 1000
    expect(formatBudgetResetDate(new Date(end).toISOString(), nowMs, TZ)).toBe('7 Nov')
  })
})

describe('budgetBandsCaption', () => {
  it('counts the denominator of agents WITH a budget, never the agent list', () => {
    // An agent with no delegation budget is not at 0% of anything, and
    // counting it would report a coverage the response does not claim.
    expect(budgetBandsCaption(1, 2)).toBe('1 of 2 agents above 75% of their period budget')
    expect(budgetBandsCaption(0, 2)).toBe('0 of 2 agents above 75% of their period budget')
  })
})

describe('spentComparisonCaption — the absolute comparison (#4333)', () => {
  it('puts the previous window beside this one as an amount, never a ratio', () => {
    // The harness pair the old delta pill used to ratio: 324.75 now on
    // 280.10 then. The comparison is the AMOUNT ("vs $280.10 the 30 days
    // before"), because a percentage is a derivation the endpoint did not
    // make — the response reports both windows and the tile puts them side
    // by side.
    expect(spentComparisonCaption('280.10', 30, 'USD')).toBe('vs $280.10 the 30 days before')
  })

  it('names the window from the response, and the currency from the preference', () => {
    expect(spentComparisonCaption('87.25', 7, 'USD')).toBe('vs $87.25 the 7 days before')
    expect(spentComparisonCaption('87.25', 90, 'EUR')).toMatch(/^vs .*87,25.* the 90 days before$/)
  })
})

describe('paymentsAgentsCaption — the Payments tile (#4333)', () => {
  it('counts the agents the window came from, out of the agents listed', () => {
    expect(paymentsAgentsCaption(2, 3)).toBe('by 2 of 3 agents')
    expect(paymentsAgentsCaption(1, 1)).toBe('by 1 of 1 agents')
    expect(paymentsAgentsCaption(0, 2)).toBe('by 0 of 2 agents')
  })
})

describe('unknownRecipientShortAddress — the kind line, never a label (#4333)', () => {
  it('truncates through the one app rule (#853)', () => {
    expect(unknownRecipientShortAddress('0x71C2E8a4D5f6093b1a7C8e2F4B6D0A9C3E5F7128')).toBe(
      '0x71C2…7128',
    )
  })
})

describe('lastPaymentCaption', () => {
  it('says never in words for a null last payment', () => {
    // A bare "-" in this column is read as "no payments" and as "unknown"
    // with equal ease by two readers, and the page cannot tell them which it
    // got. The words are the column's answer for the null case.
    expect(lastPaymentCaption(null)).toBe('No payments in this range')
  })

  it('renders a recent timestamp through the shared relative vocabulary', () => {
    // The same `timeAgo` the transaction rows use, so the two surfaces say
    // "2h ago" and not one "2h ago" plus one "2 hours ago".
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString()
    expect(lastPaymentCaption(twoHoursAgo)).toBe('2h ago')
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString()
    expect(lastPaymentCaption(fiveMinutesAgo)).toBe('5m ago')
  })

  it('collapses an old fixed date into a relative bucket rather than printing an absolute one', () => {
    // The harness's fixed `last_payment_at` is a past absolute instant, so its
    // bucket is pinned by SHAPE here rather than by value: a value pin would
    // rot as "now" moves, and a rotting pin that fails in a month is worse
    // than no pin. The absolute instant rides on the element's title instead.
    expect(lastPaymentCaption('2020-01-01T00:00:00.000Z')).toMatch(/^[0-9]+(m|h|d|mo|y) ago$/)
  })
})

describe('formatAnalyticsTick — the y-axis tick, its decimals from the tick step (#4334)', () => {
  it('prints whole currency units for a whole-unit step, never the cents a figure carries', () => {
    expect(formatAnalyticsTick(100, 50, 'USD')).toBe('$100')
    expect(formatAnalyticsTick(1240, 500, 'USD')).toBe('$1,240')
    // A figure in the same voice keeps its cents — the tick deliberately does not.
    expect(formatAnalyticsValue(100, 'USD')).toBe('$100.00')
  })

  it('keeps the EUR form (symbol after, no-break space) with no fraction digits', () => {
    expect(formatAnalyticsTick(100, 50, 'EUR')).toBe('100\u00a0€')
    expect(formatAnalyticsTick(1240, 500, 'EUR')).toBe('1.240\u00a0€')
  })

  it('reads sub-cent ticks to 4 decimals so they stay DISTINCT, not "$0, $0" (#4334)', () => {
    // The three peaks the issue names, at the steps chartScale gives them
    // (pinned at the source in chart-scale's own suite): every step is
    // under a cent, so every tick carries 4 decimals and no two ticks
    // round onto each other.
    expect(formatAnalyticsTick(0.001, 0.001, 'USD')).toBe('$0.0010')
    expect(formatAnalyticsTick(0.003, 0.001, 'USD')).toBe('$0.0030')
    expect(formatAnalyticsTick(0.004, 0.001, 'USD')).toBe('$0.0040')
    expect(formatAnalyticsTick(0.004, 0.002, 'USD')).toBe('$0.0040')
    expect(formatAnalyticsTick(0.008, 0.002, 'USD')).toBe('$0.0080')
    expect(formatAnalyticsTick(0.005, 0.005, 'USD')).toBe('$0.0050')
    expect(formatAnalyticsTick(0.02, 0.005, 'USD')).toBe('$0.0200')
    // SEK reads the same rule in its own voice — the narrow-gutter case the
    // review measured ("0,0040 kr" at 390).
    expect(formatAnalyticsTick(0.004, 0.001, 'SEK')).toBe('0,0040\u00a0kr')
  })

  it('prints 2 decimals for a fractional step of a cent or more', () => {
    expect(formatAnalyticsTick(0.05, 0.025, 'USD')).toBe('$0.05')
    expect(formatAnalyticsTick(0.5, 0.5, 'USD')).toBe('$0.50')
    expect(formatAnalyticsTick(2.5, 0.5, 'USD')).toBe('$2.50')
  })

  it('treats a degenerate step (no data) as the 2-decimal default', () => {
    expect(formatAnalyticsTick(0, 0, 'USD')).toBe('$0.00')
  })
})

/**
 * SEK, the served default (#3127). Same provenance rule as the header states
 * for USD/EUR: the exact strings are this repo's Node (v24, full ICU) sv-SE
 * output, read off the real formatter rather than guessed — NBSP group
 * separators, decimal comma, the "kr" suffix behind an NBSP, and a true
 * U+2212 minus sign (not the ASCII hyphen) on negatives.
 */
describe('SEK renders in the sv-SE voice (#3127)', () => {
  it('formats a booked amount with the group separator, decimal comma, and suffix', () => {
    expect(formatAnalyticsAmount('1234.56', 'SEK')).toBe('1\u00a0234,56\u00a0kr')
    expect(formatAnalyticsAmount('0', 'SEK')).toBe('0,00\u00a0kr')
  })

  it('negatives carry the U+2212 minus the sv-SE locale actually emits', () => {
    expect(formatAnalyticsAmount('-4.20', 'SEK')).toBe('\u22124,20\u00a0kr')
  })

  it('compacts, values, and ticks in the same voice as the other currencies', () => {
    expect(formatAnalyticsAmountCompact('1234.00', 'SEK')).toBe('1,23\u00a0tn\u00a0kr')
    expect(formatAnalyticsValue(1234.56, 'SEK')).toBe('1\u00a0234,56\u00a0kr')
    expect(formatAnalyticsTick(1240, 500, 'SEK')).toBe('1\u00a0240\u00a0kr')
  })
})

/**
 * The two-or-four rule for a booked figure (#5194): two decimals, or four
 * when the figure is non-zero and under half a cent, "<" under the
 * four-decimal floor. A table column asks `analyticsColumnDecimals` once and
 * hands the answer to every cell.
 */
describe('booked figures under half a cent (#5194)', () => {
  it('formatAnalyticsAmount prints four decimals under half a cent, two otherwise', () => {
    expect(formatAnalyticsAmount('0.0031', 'USD')).toBe('$0.0031')
    expect(formatAnalyticsAmount('0.00002', 'USD')).toBe('<$0.0001')
    expect(formatAnalyticsAmount('12.5', 'USD')).toBe('$12.50')
    expect(formatAnalyticsAmount('0', 'USD')).toBe('$0.00')
    expect(formatAnalyticsAmount('0.018', 'USD')).toBe('$0.02')
    expect(formatAnalyticsAmount('0.005', 'USD')).toBe('$0.01')
  })

  it('keeps the currency voice at four decimals', () => {
    expect(formatAnalyticsAmount('0.0031', 'SEK')).toBe('0,0031\u00a0kr')
    expect(formatAnalyticsAmount('0.0031', 'EUR')).toBe('0,0031\u00a0€')
    expect(formatAnalyticsAmount('0.00002', 'SEK')).toBe('<0,0001\u00a0kr')
    expect(formatAnalyticsAmount('-0.0031', 'SEK')).toBe('\u22120,0031\u00a0kr')
  })

  it('prints a column cell at the column count, the value rounded to four as received', () => {
    expect(formatAnalyticsAmount('12.4983', 'USD', 4)).toBe('$12.4983')
    expect(formatAnalyticsAmount('12.5', 'USD', 4)).toBe('$12.5000')
    expect(formatAnalyticsAmount('0.00002', 'USD', 4)).toBe('<$0.0001')
    expect(formatAnalyticsAmount('12.4983', 'USD', 2)).toBe('$12.50')
    // A column count of two cannot hide a figure under half a cent.
    expect(formatAnalyticsAmount('0.0031', 'USD', 2)).toBe('$0.0031')
  })

  it('analyticsColumnDecimals answers four when any row is under half a cent', () => {
    expect(analyticsColumnDecimals(['12.4983', '0.0031'])).toBe(4)
    expect(analyticsColumnDecimals(['12.4983', '0.018'])).toBe(2)
    expect(analyticsColumnDecimals(['0.005'])).toBe(2)
    expect(analyticsColumnDecimals(['0.0049'])).toBe(4)
    expect(analyticsColumnDecimals(['-0.0031', '5'])).toBe(4)
    expect(analyticsColumnDecimals([])).toBe(2)
    // A booked zero is not a figure under half a cent.
    expect(analyticsColumnDecimals(['0', '0.00', '12.5'])).toBe(2)
  })

  it('formatAnalyticsValue prints four decimals under half a cent, two otherwise', () => {
    expect(formatAnalyticsValue(0.0031, 'USD')).toBe('$0.0031')
    expect(formatAnalyticsValue(0.00002, 'USD')).toBe('<$0.0001')
    expect(formatAnalyticsValue(0, 'USD')).toBe('$0.00')
    expect(formatAnalyticsValue(0.018, 'USD')).toBe('$0.02')
    expect(formatAnalyticsValue(1234.5678, 'USD')).toBe('$1,234.57')
    expect(formatAnalyticsValue(0.0031, 'SEK')).toBe('0,0031\u00a0kr')
  })

  it('spentComparisonCaption carries a previous window under half a cent at four decimals', () => {
    expect(spentComparisonCaption('0.0031', 30, 'USD')).toBe('vs $0.0031 the 30 days before')
    expect(spentComparisonCaption('0.00002', 7, 'USD')).toBe('vs <$0.0001 the 7 days before')
    expect(spentComparisonCaption('0.0031', 30, 'SEK')).toBe('vs 0,0031\u00a0kr the 30 days before')
  })
})

describe('formatAnalyticsAmountCompact under half a cent (#5194)', () => {
  const CURRENCIES = ['USD', 'EUR', 'SEK'] as const
  // Built here, not imported: the compact form at or above half a cent must
  // stay byte-identical to what it was before #5194.
  const compactBefore = (value: number, currency: (typeof CURRENCIES)[number]) =>
    new Intl.NumberFormat(analyticsCurrencyLocale(currency), {
      style: 'currency',
      currency,
      notation: 'compact',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value)

  const unchanged = ['0.005', '0.01', '0.5', '999', '1234', '1234567'].flatMap((amount) =>
    CURRENCIES.map((currency) => [amount, currency] as const),
  )
  it('a negative figure keeps the compact form from half a cent up, and the full form below', () => {
    expect(formatAnalyticsAmountCompact('-1234', 'USD')).toBe(compactBefore(-1234, 'USD'))
    expect(formatAnalyticsAmountCompact('-0.0031', 'USD')).toBe('-$0.0031')
  })

  it.each(unchanged)('%s %s is the compact Intl output, unchanged', (amount, currency) => {
    expect(formatAnalyticsAmountCompact(amount, currency)).toBe(compactBefore(Number.parseFloat(amount), currency))
  })

  it('pins the locale the comparison is built on', () => {
    expect(CURRENCIES.map(analyticsCurrencyLocale)).toEqual(['en-US', 'de-DE', 'sv-SE'])
    expect(compactBefore(1234, 'USD')).toBe('$1.23K')
  })

  it('reads as the full form under half a cent, never a compacted zero', () => {
    expect(formatAnalyticsAmountCompact('0.0031', 'USD')).toBe('$0.0031')
    expect(formatAnalyticsAmountCompact('0.0049', 'USD')).toBe('$0.0049')
    expect(formatAnalyticsAmountCompact('0.00002', 'USD')).toBe('<$0.0001')
    expect(formatAnalyticsAmountCompact('0.0031', 'SEK')).toBe('0,0031\u00a0kr')
    expect(formatAnalyticsAmountCompact('0.0031', 'EUR')).toBe('0,0031\u00a0€')
    expect(formatAnalyticsAmountCompact('0.00002', 'EUR')).toBe('<0,0001\u00a0€')
  })

  it('keeps a booked zero at two decimals', () => {
    expect(formatAnalyticsAmountCompact('0', 'USD')).toBe('$0.00')
    expect(formatAnalyticsAmountCompact('0', 'SEK')).toBe('0,00\u00a0kr')
  })
})
