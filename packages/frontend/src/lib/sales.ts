/**
 * The pure half of the Sales page (#4900, epic #4885).
 *
 * The reads (`GET /merchant-sales/*`, #4897) answer in atomic USDC and in the
 * owner's own vocabulary of payer kinds. Everything the page decides that does
 * not need React lives here so one fixture can prove the tiles, the
 * breakdowns and the rows agree: the period's UTC day range, the previous
 * period for the Revenue comparison, the payer's name, the amount's words and
 * the figures the page derives from the summary.
 *
 * Every money figure is struck by ONE helper (`salesRate`, #4963): USDC atomic
 * to the display currency, from the one rate the answer it came from carries.
 */

import { shouldMarkApprox, tokenPeg, type ApiSchema } from '@haven_ai/core'
import { formatAnalyticsDay, formatAnalyticsTick, unknownRecipientShortAddress } from '@/lib/analytics-format'
import { currencyLocale, formatClockTime, formatFiatAt, formatFiatDisplay, isSubCent } from '@/lib/format'
import { formatTokenAmount } from '@/lib/token-amount'
import { samePeriod, type ListState, type PeriodValue } from '@/components/ui/list-url-codec'
import type { StackedBarDay } from '@/components/ui/StackedBarChart'
import type { BreakdownLine } from '@/components/sales/SalesBreakdownCard'

export type SalesSummary = ApiSchema<'MerchantSalesSummary'>
export type SalesPayment = ApiSchema<'MerchantSalesPayment'>
export type SalesPaymentsPage = ApiSchema<'MerchantSalesPaymentsPage'>
export type SalesPayer = ApiSchema<'MerchantSalesPayer'>
export type SalesFacets = ApiSchema<'MerchantSalesFacets'>
export type SalesKind = SalesPayment['kind']

/** The page size the ledger asks for and "Show N more" names. */
export const SALES_PAGE_SIZE = 50

/**
 * The backend's cap on one payments page (`PAYMENTS_MAX_LIMIT`,
 * `packages/backend/src/modules/transactions/merchant-sales-reads.ts`): the
 * route rejects `limit=201` with a 400. The live re-read walks the loaded
 * window in pages of at most this many rows (#5038).
 */
export const SALES_PAYMENTS_MAX_LIMIT = 200

/**
 * The one sentence that says what a Sales key cannot do (#4984). The Setup
 * tab's keys section and the create dialog both read it, so those two carry
 * one wording rather than two. The first-run checklist keeps its own shorter
 * sentence.
 */
export const SALES_KEY_CANT_SENTENCE =
  'A key can’t move money, sign, or see anything but this account’s sales.'

/** USDC has six decimals; the reads never pre-scale. */
const USDC_DECIMALS = 6

// ── The period ──────────────────────────────────────────────────────────────

/** A period as the reads take it: UTC calendar days, both inclusive. */
export interface SalesDayRange {
  from: string
  to: string
}

const DAY_MS = 24 * 60 * 60 * 1000

function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function utcDayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`)
}

/**
 * The URL's period as a day range. A preset is the last N UTC days INCLUDING
 * today (so "Last 30 days" is 30 calendar days, not 31); a custom range is its
 * own days. Anything else (All time) is not a range the page offers, so it
 * reads as the default 30 days rather than an unbounded read.
 */
export function salesDayRange(period: PeriodValue | undefined, now: Date = new Date()): SalesDayRange {
  if (period?.from && period.to) return { from: period.from, to: period.to }
  const days = period?.preset ? Number(period.preset.replace('d', '')) : 30
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return { from: utcDayKey(today - (days - 1) * DAY_MS), to: utcDayKey(today) }
}

/** The days in a range, both ends included. */
export function salesRangeDays(range: SalesDayRange): number {
  return Math.round((utcDayMs(range.to) - utcDayMs(range.from)) / DAY_MS) + 1
}

/**
 * Every UTC calendar day of a range, in order — the axis both revenue charts
 * draw one slot per day on (the Sales By-day chart and the Analytics Revenue
 * chart, #4901), so a quiet day is an empty slot rather than a missing one.
 */
export function salesDayKeys(range: SalesDayRange): string[] {
  const start = utcDayMs(range.from)
  return Array.from({ length: salesRangeDays(range) }, (_, i) => utcDayKey(start + i * DAY_MS))
}

/** The period of the same length that ends the day before this one starts. */
export function previousSalesRange(range: SalesDayRange): SalesDayRange {
  const days = salesRangeDays(range)
  const to = utcDayMs(range.from) - DAY_MS
  return { from: utcDayKey(to - (days - 1) * DAY_MS), to: utcDayKey(to) }
}

// ── Amounts ─────────────────────────────────────────────────────────────────

/** Atomic USDC to a number of dollars. Safe far past any single merchant's total. */
export function usdcOf(raw: string): number {
  return Number(BigInt(raw || '0')) / 10 ** USDC_DECIMALS
}

/** The display currencies the page can show. */
export type SalesCurrency = 'USD' | 'EUR' | 'SEK'

/** Today's USDC price in each display currency, as the reads carry it (#4963). */
export type SalesUsdcRates = ApiSchema<'MerchantSalesUsdcRates'>

/**
 * How one view strikes its figures: the display currency, the Sales account's
 * chain (it decides whether USDC IS the display currency), and the ONE rate
 * the view's answer carries. `rates` is undefined for an older backend and
 * null when the read failed; both read as "no rate".
 */
export interface SalesMoney {
  currency: SalesCurrency
  chainId: number | null | undefined
  rates: SalesUsdcRates | undefined
}

/**
 * The multiplier from USDC to the display currency, or null for token mode.
 *
 * - The registry pegs USDC to the display currency (USD on Base): exactly 1,
 *   and `rates.usd` is never read — the feed says about 0.9998.
 * - Otherwise today's rate for that currency (EUR, SEK).
 * - No usable rate, or no `usdc_rates` at all: null, and the figure reads in
 *   USDC — the existing "an unknown rate falls back to token mode" rule
 *   (`lib/budget-caption.ts`).
 */
export function salesRate(money: SalesMoney): number | null {
  if (tokenPeg(money.chainId, 'USDC') === money.currency) return 1
  const rate = money.rates?.[money.currency.toLowerCase() as 'usd' | 'eur' | 'sek']
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null
}

/** True when the figures strike in the display currency (the rate is known). */
export function salesInFiat(money: SalesMoney): boolean {
  return salesRate(money) !== null
}

/**
 * Whether a figure of this kind carries "≈": the one rule (`shouldMarkApprox`),
 * asked only where the figure was actually converted. Rows never mark.
 */
export function salesApprox(money: SalesMoney, kind: 'total' | 'detail' | 'row'): boolean {
  return (
    salesInFiat(money) &&
    shouldMarkApprox({
      repriced: true,
      chainId: money.chainId,
      tokenSymbol: 'USDC',
      displayCurrency: money.currency,
      kind,
    })
  )
}

/**
 * USDC in words: two decimals, four when the amount needs them (the one rule,
 * #5193), ROUNDED DOWN to four from the atomic amount (#5195): `1999999` reads
 * `1.9999 USDC`, never `2.0000 USDC`.
 */
export function usdcText(raw: string): string {
  return tokenAtomicText(atomicOf(raw))
}

/**
 * A figure in USDC as text, by the token rule (`formatTokenAmount`, #5195):
 * two decimals, or four when the amount rounded DOWN to four is not a whole
 * cent, and "<0.0001 USDC" for any non-zero amount under 0.0001. The float is
 * converted to its atomic amount first, so the rounding is integer
 * arithmetic.
 */
export function tokenText(human: number): string {
  return tokenAtomicText(atomicOf(atomicOfHuman(human)))
}

/** A figure in USDC, converted to the display currency when there is a rate. */
export function salesFiatAmount(human: number, money: SalesMoney): number | null {
  const rate = salesRate(money)
  return rate === null ? null : human * rate
}

/** A figure in USDC as text, in the display currency's mode, by the one rule (#5193). */
export function salesNumberText(human: number, money: SalesMoney): string {
  const raw = atomicOfHuman(human)
  return amountTextAt(raw, money, amountDecimals(raw, money))
}

/**
 * #4963: the chart's formatters. The chart's amounts are already struck in the
 * display currency (`salesChartDays` with the rate), so its values and its
 * axis ticks format those numbers as they are; in token mode both read USDC.
 *
 * In token mode the figure is an exact atomic amount, so it takes the one
 * rule (#5193) per value. In a converted currency the chart holds a float
 * struck at today's rate, not the atomic amount behind it, so it keeps
 * `formatFiatDisplay` — the rule for a figure with no exact amount behind it
 * (#5194's scope).
 */
export function salesChartFormat(money: SalesMoney): {
  rate: number | null
  formatValue: (value: number) => string
  formatTick: (value: number, step: number) => string
} {
  const rate = salesRate(money)
  if (rate === null) return { rate, formatValue: tokenText, formatTick: (value) => tokenText(value) }
  return {
    rate,
    formatValue: (value) => formatFiatDisplay(value, money.currency),
    formatTick: (value, step) => formatAnalyticsTick(value, step, money.currency),
  }
}

/** One atomic amount as text, in the display currency's mode, by the one rule (#5193). */
export function salesAmountText(raw: string, money: SalesMoney): string {
  return amountTextAt(raw, money, amountDecimals(raw, money))
}

/**
 * A total or detail figure as text: "≈" prefixed where the conversion changes
 * the number, as the budget caption prints it (`lib/budget-caption.ts`).
 *
 * This is the 2026-10-22 rule — two decimals, four under half a cent
 * (`formatFiatDisplay`) — NOT the one rule: it is what the average sale reads
 * (#5193 item 6, the one named exception to the single-payment rule) and what
 * every figure with no exact amount behind it keeps until #5194.
 */
export function salesTotalText(raw: string, money: SalesMoney, kind: 'total' | 'detail' = 'total'): string {
  return `${salesApprox(money, kind) ? '≈' : ''}${displayAmountText(raw, money)}`
}

// ── The one precision decision (epic #5192, #5193) ──────────────────────────

/** The two decimal counts the one rule allows: two by default, four when needed. */
export type AmountDecimals = 2 | 4

/** One cent of USDC in atomic units. */
const USDC_CENT_ATOMIC = 10n ** BigInt(USDC_DECIMALS - 2)

/** Four decimals of USDC in atomic units — the finest figure the rule prints. */
const USDC_FOURTH_ATOMIC = 10n ** BigInt(USDC_DECIMALS - 4)

/** An atomic amount as a bigint; a malformed string reads as zero. */
function atomicOf(raw: string): bigint {
  try {
    return BigInt(raw || '0')
  } catch {
    return 0n
  }
}

/** A human USDC figure back to its atomic string, for the one decision. */
function atomicOfHuman(human: number): string {
  return String(Math.round(human * 10 ** USDC_DECIMALS))
}

/**
 * The ONE precision decision (epic #5192, #5193): does this atomic amount need
 * four decimals, or two?
 *
 * - judged on the MAGNITUDE, so a negative figure follows the same rule;
 * - judged on the amount ROUNDED DOWN TO FOUR DECIMALS (settled detail
 *   2026-12-09, direction fixed by the owner on 2026-12-10: "yes round down if
 *   needed on the 4 decimals"), so 1.00001 reads `$1.00`, not `$1.0000`;
 * - unconverted (`$` at the USDC peg, or USDC mode): four when that rounded
 *   amount is not a whole USDC cent — 0.018, 0.0135 and 1.2345 do, 1.56 and
 *   0.03 do not;
 * - converted ("≈"): four only when the sub-cent remainder, converted, is
 *   under half a cent (`isSubCent`), so a figure struck at today's rate never
 *   claims precision it lacks (#5088's rule, kept);
 * - a non-zero amount under 0.0001 needs four (#5195): rounded down it would
 *   be nothing, so it reads the floor string (or, converted, its own
 *   magnitude), never `$0.00`.
 *
 * `rate` is the display rate (`salesRate`): null or 1 means the figure is
 * struck in USDC itself.
 */
function atomicNeedsFourDecimals(raw: string, rate: number | null): boolean {
  const value = atomicOf(raw)
  const magnitude = value < 0n ? -value : value
  if (magnitude === 0n) return false
  if (magnitude < USDC_FOURTH_ATOMIC) return true
  // Round DOWN to four decimals, on the magnitude.
  const rounded = (magnitude / USDC_FOURTH_ATOMIC) * USDC_FOURTH_ATOMIC
  const remainder = rounded % USDC_CENT_ATOMIC
  if (remainder === 0n) return false
  if (rate === null || rate === 1) return true
  return isSubCent((Number(remainder) / 10 ** USDC_DECIMALS) * rate)
}

/**
 * The one precision decision, for ONE atomic amount or for a SET of them (a
 * table's column): four when any of them needs four, so the column's decimal
 * points line up; two otherwise. `salesAmountText`, `salesNumberText`,
 * `salesSumAmountText` (through `salesAmountText`) and the breakdown card's
 * Revenue column (`salesColumnTexts`) ask this. `tokenText` and `usdcText`
 * do not: a per-value USDC figure is decided by the token formatter
 * (`formatTokenAmount`, #5195), which gives the same answer in token mode.
 */
export function amountDecimals(raw: string | readonly string[], money: SalesMoney): AmountDecimals {
  const raws = typeof raw === 'string' ? [raw] : raw
  const rate = salesRate(money)
  return raws.some((value) => atomicNeedsFourDecimals(value, rate)) ? 4 : 2
}

/**
 * An atomic USDC amount as token text (#5195): the magnitude through the one
 * token formatter, rounded DOWN, grouped as Sales groups (`1,234.50 USDC`),
 * with the sign placed here. `columnDecimals` is a column's answer from
 * `amountDecimals`; it can only raise precision.
 */
function tokenAtomicText(value: bigint, columnDecimals?: AmountDecimals): string {
  const magnitude = value < 0n ? -value : value
  const text = formatTokenAmount({ atomic: magnitude, decimals: USDC_DECIMALS }, 'down', {
    grouping: true,
    columnDecimals,
  })
  return `${value < 0n ? '-' : ''}${text} USDC`
}

/**
 * The average sale's USDC-mode figure only (`displayAmountText`): a quotient,
 * not a held amount, at an explicit decimal count and rounded to nearest as
 * before #5195. Every other token figure reads `tokenAtomicText`.
 */
function tokenTextAt(human: number, digits: AmountDecimals): string {
  if (human !== 0 && Math.abs(human) < 0.00005) return `${human < 0 ? '-' : ''}<0.0001 USDC`
  return `${new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(human)} USDC`
}

/**
 * Any magnitude under `formatFiatAt`'s floor (0.00005): handed to it, the
 * answer is the floor string in the currency's own format (`<$0.0001`).
 */
const FIAT_FLOOR_PROBE = 0.00001

/** A figure at an explicit decimal count, in the display currency's mode. */
function amountTextAt(raw: string, money: SalesMoney, digits: AmountDecimals): string {
  const value = atomicOf(raw)
  const rate = salesRate(money)
  if (rate === null) return tokenAtomicText(value, digits)
  const sign = value < 0n ? -1 : 1
  const magnitude = value < 0n ? -value : value
  if (magnitude !== 0n && magnitude < USDC_FOURTH_ATOMIC) {
    // Under 0.0001 USDC (#5195): rounded down it would be nothing. At the
    // peg the figure IS the token amount, so it reads the floor string for
    // the whole range (0.00006 is not `$0.0001`, which would read higher
    // than it is). Converted, it keeps its own magnitude at today's rate
    // (60 atomic at 10.5 reads `0,0006 kr`), never `0,00 kr`.
    const own = rate === 1 ? FIAT_FLOOR_PROBE : (Number(magnitude) / 10 ** USDC_DECIMALS) * rate
    return formatFiatAt(sign * own, money.currency, 4)
  }
  // Round DOWN to four decimals (owner decision 2026-12-10): a figure never
  // reads higher than it is, and the decision above judged this same amount.
  const shown = (magnitude / USDC_FOURTH_ATOMIC) * USDC_FOURTH_ATOMIC
  return formatFiatAt(sign * (Number(shown) / 10 ** USDC_DECIMALS) * rate, money.currency, digits)
}

/** The 2026-10-22 rule: two decimals, four under half a cent (`formatFiatDisplay`). */
function displayAmountText(raw: string, money: SalesMoney): string {
  const human = usdcOf(raw)
  const fiat = salesFiatAmount(human, money)
  if (fiat !== null) return formatFiatDisplay(fiat, money.currency)
  // USDC mode: four decimals under a cent, as `tokenText` read before #5193.
  return tokenTextAt(human, human !== 0 && Math.abs(human) < 0.01 ? 4 : 2)
}

/**
 * A Revenue column's figures (#5193): ONE decision for the column, then each
 * value at it — four decimals for every line when any line needs them, so the
 * decimal points line up; a value under the floor still reads "<$0.0001".
 */
export function salesColumnTexts(raws: readonly string[], money: SalesMoney): string[] {
  const digits = amountDecimals(raws, money)
  return raws.map((raw) => amountTextAt(raw, money, digits))
}

/**
 * Whether a revenue sum needs four decimals (#5088): the one decision, asked
 * of one amount. Kept as the name the sums read by.
 */
export function salesSumNeedsFourDecimals(raw: string, money: SalesMoney): boolean {
  return amountDecimals(raw, money) === 4
}

/**
 * A revenue sum as text (#5088, #5193): the same rule as a single amount — a
 * sum is judged on its own atomic amount, so 0.0135 reads `$0.0135`, six
 * 0.001 payments read `$0.0060`, and 0.30 + 0.20 still reads `$0.50`.
 */
export function salesSumAmountText(raw: string, money: SalesMoney): string {
  return salesAmountText(raw, money)
}

/** A revenue sum as a total (#5088): `salesTotalText`'s "≈" with `salesSumAmountText`'s decimals. */
export function salesSumText(raw: string, money: SalesMoney, kind: 'total' | 'detail' = 'total'): string {
  return `${salesApprox(money, kind) ? '≈' : ''}${salesSumAmountText(raw, money)}`
}

/**
 * #5105 (owner decision 2026-11-26, "Smaller in USDC mode"): the Revenue tile's
 * figure, shaped so it never wraps in the four-across row (design-system.md
 * #4400). In USDC mode (no rate for the display currency) the sum can read
 * `12,345.6789 USDC`, wider than the tile at desktop 1280. So in that mode only:
 * "USDC" moves to the tile's unit slot, and a figure of four or more integer
 * digits asks for the `compact` size (one step down). `$`, kr and € figures
 * fit at the default size and keep it. Used by both Revenue tiles (Sales and
 * Analytics), so the same total reads the same on both pages.
 */
export function salesRevenueTile(
  raw: string,
  money: SalesMoney,
): { value: string; unit?: string; valueSize: 'default' | 'compact' } {
  const text = salesSumText(raw, money)
  if (salesRate(money) !== null || !text.endsWith(' USDC')) return { value: text, valueSize: 'default' }
  const value = text.slice(0, -' USDC'.length)
  // The PRINTED figure's integer digits, not the raw amount. The figure is
  // rounded down, so 999.99995 USDC prints as "999.9999", three digits.
  const integerDigits = (value.split('.')[0] ?? '').replace(/\D/g, '').length
  return { value, unit: 'USDC', valueSize: integerDigits >= 4 ? 'compact' : 'default' }
}

// ── Payers ──────────────────────────────────────────────────────────────────

/**
 * What a payer is called. A contact or one of the owner's own accounts and
 * agents is named; EVERY other payer is "Wallet" — including another Haven
 * user's agent, because the page never tells a merchant that a payer uses
 * Haven (owner decision 2, #4894). A named payer whose name is missing falls
 * back to "Wallet" rather than to an address.
 */
export function payerName(payer: SalesPayer | null): string {
  if (payer !== null && payer.kind !== 'wallet' && payer.name) return payer.name
  return 'Wallet'
}

/** The second line under a payer's name in the breakdown: its kind, or the short address of a wallet. */
export function payerKindLine(payer: SalesPayer | null): string {
  if (payer === null) return ''
  if (payer.kind === 'contact' && payer.name) return 'Contact'
  // `own` covers the owner's accounts AND agents and the payer does not say
  // which, so the line is true for both.
  if (payer.kind === 'own' && payer.name) return 'Your account or agent'
  return unknownRecipientShortAddress(payer.address)
}

/** The payer in a ledger row's subline: the name, with a wallet's short address beside it. */
export function payerSubline(payer: SalesPayer | null, severalPayers: boolean): string {
  if (payer === null) return severalPayers ? 'Several wallets' : 'Wallet'
  if (payer.kind !== 'wallet' && payer.name) return payer.name
  return `Wallet · ${unknownRecipientShortAddress(payer.address)}`
}

/** A stable key for a payer row, by address (the reads give one row per payer). */
export function payerKey(payer: SalesPayer): string {
  return `${payer.kind}:${payer.address.toLowerCase()}`
}

// ── What the summary says ───────────────────────────────────────────────────

/**
 * Every payment the ledger lists for the period: the sales (a Stripe-held sale
 * is one of them since #4981, so it is NOT added again), the no-product
 * payments and the own moves. The list carries all three kinds.
 */
export function ledgerCount(summary: SalesSummary): number {
  return accountLedgerCount(summary)
}

/**
 * The payments the summary counts: sales (wherever the money landed, #4981),
 * payments with no product, and own moves. Own moves are always account-held.
 */
export function accountLedgerCount(summary: SalesSummary): number {
  return summary.sales + summary.without_product.count + summary.own_moves.count
}

// ── Where it was received (#4954, #4981; dev and Stripe sandbox) ────────────
//
// A sale paid to a Stripe deposit address the owner registered (#4952) is a
// sale like any other: Revenue, Sales, Average sale, the chart and both
// breakdowns count it, wherever the money landed. Only BALANCES stay
// Haven-only. The summary carries the split (`revenue_in_account_raw`,
// `received_in_stripe`, `by_day[].in_stripe_raw`) so the page names where the
// money was received without deriving it. Nothing here is a Stripe balance:
// Haven reads no Stripe account, only what the chain says reached the
// registered address.

/** The mark a Stripe-held sale carries, in the row and in its detail. */
export const STRIPE_MARK = { label: 'Received in Stripe', tone: 'brand' } as const

/** The sales received at a registered Stripe deposit address in the period. */
export function stripeSalesCount(summary: SalesSummary): number {
  return summary.received_in_stripe?.count ?? 0
}

/** Their amount, atomic USDC: the Stripe-held part of `revenue_raw`. */
export function stripeSalesRaw(summary: SalesSummary): string {
  return summary.received_in_stripe?.amount_raw ?? '0'
}

/**
 * The part of `revenue_raw` received in the Haven account, from the read only
 * (#4981: never derived). A backend from before #4981 does not send it, and
 * its `revenue_raw` is account-only, so a remainder would state a false split:
 * null there, and the split is not shown.
 */
export function revenueInAccountRaw(summary: SalesSummary): string | null {
  return typeof summary.revenue_in_account_raw === 'string' ? summary.revenue_in_account_raw : null
}

/**
 * "{in Haven} in Haven · {in Stripe} in Stripe" in the display currency, or
 * null when the (filtered) summary has no Stripe-held sale: there is then
 * nothing to split. One helper for the Revenue tile's foot and the list's
 * summary line (shown under a filter, #5187), so the two cannot word it apart.
 */
export function revenueSplitText(summary: SalesSummary, money: SalesMoney): string | null {
  if (stripeSalesCount(summary) === 0) return null
  const inAccount = revenueInAccountRaw(summary)
  if (inAccount === null) return null
  return `${salesSumText(inAccount, money)} in Haven · ${salesSumText(stripeSalesRaw(summary), money)} in Stripe`
}

/** True for a sale received in Stripe, from the row's `held_by` (the registry's answer, never the record's). */
export function isStripeHeld(payment: { held_by?: string | null }): boolean {
  return payment.held_by === 'stripe'
}

/** Payments that count as revenue: sales plus payments with no product. */
export function revenueCount(summary: SalesSummary): number {
  return summary.sales + summary.without_product.count
}

/** The payers the Sales tile says the sales came from. */
export function payerCount(summary: SalesSummary): number {
  return summary.by_payer.length + summary.by_payer_other.payers
}

/** "N payment(s) of $X": the words the own-moves notice and the tiles share. */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/**
 * The By product lines: every product, the products folded into "Other", then
 * payments with no product. One projection for both revenue surfaces — the
 * Analytics Revenue side's By product card (#4901) and, through
 * `productTableRows`, the Sales Products table's Revenue and Sales cells
 * (#5188) — so the two pages cannot disagree about what a product line says.
 * Each line carries its atomic revenue; the card decides the column's decimals
 * (#5193).
 */
export function productLines(summary: SalesSummary): BreakdownLine[] {
  const lines: BreakdownLine[] = summary.by_product.map((product) => ({
    key: `product:${product.product_id}`,
    name: product.label,
    detail: product.product_id !== product.label ? product.product_id : undefined,
    revenueRaw: product.amount_raw,
    count: product.sales,
  }))
  const other = summary.by_product_other
  if (other.products > 0 || other.sales > 0) {
    lines.push({
      key: 'product:other',
      name: 'Other',
      detail: plural(other.products, 'product'),
      revenueRaw: other.amount_raw,
      count: other.sales,
    })
  }
  if (summary.without_product.count > 0) {
    lines.push({
      key: 'product:none',
      name: 'No product',
      detail: 'Paid, but your seller sent no sale record',
      revenueRaw: summary.without_product.amount_raw,
      count: summary.without_product.count,
      muted: true,
      countNoun: 'payment',
    })
  }
  return lines
}

/** One row of the Sales Products table (#5188). */
export interface ProductTableRow {
  key: string
  /** `listed`: in the seller's list. `unlisted`: sold, but the list never held it. `other` and `none`: the folded lines. */
  kind: 'listed' | 'unlisted' | 'other' | 'none'
  name: string
  /** The product id beneath the name, or why the line exists ("2 products"). */
  detail?: string
  /** The listed product, for its price, network and status. */
  product?: SalesCatalogueProduct
  /** The product id this row stands for (#5189): the Overview's Product facet value, when the row has one. */
  productId?: string
  /** Its place in the seller's list: a table that keeps list order sorts by it. */
  listIndex?: number
  /** Revenue, formatted by the Revenue column's ONE decision (#5193); null reads "—" (no answer, or folded into "Other"). */
  revenue: string | null
  /** Sales (payments on the "No product" line); null reads "—". */
  count: number | null
  /** The phone line's noun for the count. */
  countNoun: 'sale' | 'payment'
  /** The folded "Other" and "No product" lines: last, and muted. */
  muted: boolean
}

/**
 * The Products table's rows (#5188), built on `productLines` so the Revenue
 * text and the counts are the very values Analytics' By product card shows.
 *
 * Order: products that sold, revenue descending (`amount_raw` compared as
 * integers; a tie keeps the seller's list order, then the summary's); then
 * listed products folded into "Other" (no answer for them: "—"); then listed
 * products with no sales, in the list's own order; then, last and muted, the
 * "Other" and "No product" lines. A product the list never held gets a row of
 * its own. `products` null (no list to show) leaves the sold rows alone; a
 * null `summary` (loading or failed) leaves the list in its own order with
 * "—" for revenue and sales.
 */
export function productTableRows(
  products: SalesCatalogueProduct[] | null,
  summary: SalesSummary | null,
  money: SalesMoney,
): ProductTableRow[] {
  const listed = products ?? []
  if (summary === null) {
    return listed.map((product, listIndex) => ({
      key: `listed:${product.product_id}`,
      kind: 'listed',
      name: product.name ?? product.product_id,
      detail: product.name ? product.product_id : undefined,
      product,
      productId: product.product_id,
      listIndex,
      revenue: null,
      count: null,
      countNoun: 'sale',
      muted: false,
    }))
  }
  const lines = new Map(productLines(summary).map((line) => [line.key, line]))
  const sold = new Map(summary.by_product.map((line) => [line.product_id, line]))
  const folded = summary.by_product_other.products > 0
  const listedIds = new Set(listed.map((product) => product.product_id))

  // The rows carry their ATOMIC revenue until the column's decimals are
  // decided below (#5193).
  type RawRow = Omit<ProductTableRow, 'revenue'> & { revenueRaw: string | null }
  const withSales: Array<{ row: RawRow; amount: bigint }> = []
  const foldedIntoOther: RawRow[] = []
  const withoutSales: RawRow[] = []
  listed.forEach((product, listIndex) => {
    const base = {
      key: `listed:${product.product_id}`,
      kind: 'listed' as const,
      name: product.name ?? product.product_id,
      detail: product.name ? product.product_id : undefined,
      product,
      productId: product.product_id,
      listIndex,
      countNoun: 'sale' as const,
      muted: false,
    }
    const line = lines.get(`product:${product.product_id}`)
    const entry = sold.get(product.product_id)
    if (line && entry) {
      withSales.push({ row: { ...base, revenueRaw: line.revenueRaw, count: line.count }, amount: BigInt(entry.amount_raw || '0') })
    } else if (folded) {
      foldedIntoOther.push({ ...base, revenueRaw: null, count: null })
    } else {
      withoutSales.push({ ...base, revenueRaw: '0', count: 0 })
    }
  })
  for (const entry of summary.by_product) {
    if (listedIds.has(entry.product_id)) continue
    const line = lines.get(`product:${entry.product_id}`)
    if (!line) continue
    withSales.push({
      row: {
        key: line.key,
        kind: 'unlisted',
        name: line.name,
        detail: typeof line.detail === 'string' ? line.detail : undefined,
        productId: entry.product_id,
        revenueRaw: line.revenueRaw,
        count: line.count,
        countNoun: 'sale',
        muted: false,
      },
      amount: BigInt(entry.amount_raw || '0'),
    })
  }
  withSales.sort((a, b) => (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1))

  const tail: RawRow[] = []
  for (const key of ['product:other', 'product:none']) {
    const line = lines.get(key)
    if (!line) continue
    tail.push({
      key: line.key,
      kind: key === 'product:other' ? 'other' : 'none',
      name: line.name,
      detail: typeof line.detail === 'string' ? line.detail : undefined,
      revenueRaw: line.revenueRaw,
      count: line.count,
      countNoun: line.countNoun === 'payment' ? 'payment' : 'sale',
      muted: true,
    })
  }
  const rows = [...withSales.map((entry) => entry.row), ...foldedIntoOther, ...withoutSales, ...tail]
  // #5193: ONE precision decision for the Revenue column — four decimals for
  // every row when any row needs them, so the decimal points line up. A row
  // with no answer ("—") takes no part in the decision.
  const texts = salesColumnTexts(
    rows.map((row) => row.revenueRaw).filter((value): value is string => value !== null),
    money,
  )
  let next = 0
  return rows.map(({ revenueRaw, ...row }) => ({
    ...row,
    revenue: revenueRaw === null ? null : texts[next++],
  }))
}

/**
 * The Overview link for one Products-table row (#5189), or null when the row
 * has no filter value: the folded "Other" line, and a product with no sales in
 * the period. "No product" opens the Recorded facet's `no_product`, which
 * selects exactly the payments the summary counts as `without_product` (both
 * read `kind = 'no_product'` from the same relation).
 */
export function productRowLink(row: ProductTableRow, period: PeriodValue | undefined): string | null {
  if (row.count === null || row.count === 0) return null
  if (row.kind === 'none') return salesOverviewLinkTarget({ key: SALES_FACET_KEYS.kind, value: 'no_product' }, period)
  if (row.kind === 'other' || row.productId === undefined) return null
  return salesOverviewLinkTarget({ key: SALES_FACET_KEYS.product, value: productFacetValue(row.productId) }, period)
}

/** Nothing in the period reached the account or a registered Stripe address (a quiet period, not a first run); a Stripe-held sale is one of the sales counted. */
export function isEmptyPeriod(summary: SalesSummary): boolean {
  return ledgerCount(summary) === 0
}

/** The revenue change against the previous period, as a signed whole percent; null when there is no basis. */
export function revenueChangePercent(current: SalesSummary, previous: SalesSummary | null): number | null {
  if (previous === null) return null
  const before = usdcOf(previous.revenue_raw)
  if (before <= 0) return null
  return ((usdcOf(current.revenue_raw) - before) / before) * 100
}

// ── The chart ───────────────────────────────────────────────────────────────

/** The one series the by-day chart draws when nothing was received in Stripe: revenue, in the brand colour. */
export const REVENUE_SERIES = { id: 'revenue', name: 'Revenue' } as const

/** The two series the chart draws when the period has Stripe-held sales (#4981): where the money was received. */
export const IN_HAVEN_SERIES = { id: 'in-haven', name: 'In Haven' } as const
export const IN_STRIPE_SERIES = { id: 'in-stripe', name: 'In Stripe' } as const

/**
 * One slot per calendar day of the period, so a quiet day is an empty slot and
 * the axis reads as time. The reads give each day's revenue only, not its
 * products, so the bar is one series (a stack by product needs `by_day` to
 * carry them) — or, when the filtered summary has Stripe-held sales, two:
 * "In Haven" (`seriesIndex` 0) and "In Stripe" (1), each day's `in_stripe_raw`
 * split out of its revenue. A zero segment is dropped, so a Stripe-only day
 * draws one segment and the series add up to the day's revenue.
 */
export function salesChartDays(
  summary: SalesSummary,
  range: SalesDayRange,
  /** #4963: the display-currency rate; the bars, and so the ticks, are struck in it. Null keeps USDC. */
  rate: number | null = null,
): StackedBarDay[] {
  const scale = rate ?? 1
  // Split only when the read carries the per-day Stripe part: a backend from
  // before #4981 sends `received_in_stripe` but no `in_stripe_raw`, and its
  // days are account-held only (one Revenue series, as the tile shows no split).
  const split = stripeSalesCount(summary) > 0 && summary.by_day.every((d) => typeof d.in_stripe_raw === 'string')
  const byDay = new Map(summary.by_day.map((d) => [d.day, d]))
  return salesDayKeys(range).map((day) => {
    const entry = byDay.get(day)
    const total = entry ? usdcOf(entry.revenue_raw) : 0
    if (!split) {
      const amount = total * scale
      return {
        label: formatAnalyticsDay(day),
        series: amount > 0 ? [{ ...REVENUE_SERIES, amount, seriesIndex: 0 }] : [],
      }
    }
    const stripe = entry ? usdcOf(entry.in_stripe_raw ?? '0') : 0
    const haven = Math.max(total - stripe, 0) * scale
    const inStripe = stripe * scale
    return {
      label: formatAnalyticsDay(day),
      series: [
        ...(haven > 0 ? [{ ...IN_HAVEN_SERIES, amount: haven, seriesIndex: 0 }] : []),
        ...(inStripe > 0 ? [{ ...IN_STRIPE_SERIES, amount: inStripe, seriesIndex: 1 }] : []),
      ],
    }
  })
}

// ── Filters and search (#4960; the reads are #4959) ─────────────────────────

/**
 * The URL keys of the payments list's controls, beside the period. Product and
 * payer options load with the facets read, so they list no `values` (a value
 * read before the options arrive must survive); Recorded's three are fixed.
 */
export const SALES_FACET_KEYS = { product: 'product', payer: 'payer', kind: 'recorded' } as const

/** The Recorded facet's values (the reads' `kind`) and the words each one renders as; the raw kind never renders. */
export const SALES_KIND_LABELS: Readonly<Record<SalesKind, string>> = {
  sale: 'Sale',
  no_product: 'No product recorded',
  own_move: 'Moved between your accounts',
}
export const SALES_KINDS = Object.keys(SALES_KIND_LABELS) as SalesKind[]

/** What every Overview read sends for one control state. Empty lists and an empty search are "no filter". */
export interface SalesFilters {
  q: string
  products: string[]
  payers: string[]
  kinds: SalesKind[]
}

export const NO_SALES_FILTERS: SalesFilters = { q: '', products: [], payers: [], kinds: [] }

/**
 * The reads refuse a search under 2 characters or over 100 (#4959), counted
 * as the backend's schema counts them: in CODE POINTS, so one emoji is one
 * character, not the two UTF-16 units `.length` would say.
 */
const SEARCH_MIN = 2
const SEARCH_MAX = 100

/** The search the reads are sent: trimmed, cut at 100 characters, and only once it is 2 or more. */
export function salesSearchTerm(q: string): string {
  const term = Array.from(q.trim()).slice(0, SEARCH_MAX).join('').trim()
  return Array.from(term).length >= SEARCH_MIN ? term : ''
}

/**
 * A product id as a facet value in the URL, and back. A product id is free
 * text (1–200 characters), but the list codec joins a facet's values with
 * commas, trims each one and reads `all` as All. An id that would not survive
 * that — one with a comma, an outer space, a leading `~`, or the word `all` —
 * is written as `~` and its percent-encoding (which holds no comma or space);
 * every other id is written as itself, so an ordinary link shows the plain id.
 */
const PRODUCT_ESCAPE = '~'

export function productFacetValue(productId: string): string {
  const unsafe =
    productId.includes(',') ||
    productId !== productId.trim() ||
    productId.startsWith(PRODUCT_ESCAPE) ||
    productId.toLowerCase() === 'all'
  return unsafe ? `${PRODUCT_ESCAPE}${encodeURIComponent(productId)}` : productId
}

export function productIdFromFacetValue(value: string): string {
  if (!value.startsWith(PRODUCT_ESCAPE)) return value
  try {
    return decodeURIComponent(value.slice(PRODUCT_ESCAPE.length))
  } catch {
    return value
  }
}

/** The URL keys the Overview's facets write, as a union. */
export type SalesFacetKey = (typeof SALES_FACET_KEYS)[keyof typeof SALES_FACET_KEYS]

/**
 * The Sales page's default period (#5189). The codec writes it without a
 * parameter (`serializeListState` deletes `period` when it equals the default),
 * so a link that carries the page's period must omit it too.
 */
export const SALES_DEFAULT_PERIOD: PeriodValue = { preset: '30d' }

/**
 * The Overview's URL filtered to one facet (#5189): a payer row, a product row
 * and the "No product" line each open the payments behind them.
 *
 * Built the way Analytics' `merchantsLinkTarget` builds its Transactions link —
 * `URLSearchParams`, the page's own period, and nothing else. No `tab`: the
 * Overview is the default tab and the codec writes it without a parameter. No
 * search and no other facet, so the click selects exactly the one facet the row
 * stands for. The period is carried as the codec writes it: the page default is
 * omitted, a rolling preset stays a preset (never turned into dates), and a
 * custom range carries `from` and `to`.
 */
export function salesOverviewLinkTarget(
  facet: { key: SalesFacetKey; value: string },
  period: PeriodValue | undefined,
): string {
  const params = new URLSearchParams()
  params.set(facet.key, facet.value)
  if (!samePeriod(period, SALES_DEFAULT_PERIOD)) {
    if (period?.from && period?.to) {
      params.set('from', period.from)
      params.set('to', period.to)
    } else if (period?.preset) {
      params.set('period', period.preset)
    }
  }
  return `/sales?${params.toString()}`
}

/** The control state as the reads' filters. */
export function salesFiltersFromList(state: ListState): SalesFilters {
  const kinds = (state.facets[SALES_FACET_KEYS.kind] ?? []).filter((k): k is SalesKind => SALES_KINDS.includes(k as SalesKind))
  return {
    q: salesSearchTerm(state.q),
    products: (state.facets[SALES_FACET_KEYS.product] ?? []).map(productIdFromFacetValue),
    payers: state.facets[SALES_FACET_KEYS.payer] ?? [],
    kinds,
  }
}

/** True when any filter narrows the reads. */
export function hasSalesFilters(filters: SalesFilters): boolean {
  return filters.q !== '' || filters.products.length > 0 || filters.payers.length > 0 || filters.kinds.length > 0
}

/**
 * The filters as query parameters, in one fixed order so the same filters are
 * the same string (the hooks key their reads on it). Each list value repeats
 * its key, as the reads take it.
 */
export function salesFilterQuery(filters: SalesFilters): string {
  const params = new URLSearchParams()
  for (const kind of [...filters.kinds].sort()) params.append('kind', kind)
  for (const product of [...filters.products].sort()) params.append('product_id', product)
  for (const payer of [...filters.payers].map((p) => p.toLowerCase()).sort()) params.append('payer', payer)
  if (filters.q !== '') params.set('q', filters.q)
  return params.toString()
}

/**
 * "Today, 14:17" or "12 Nov, 09:10": when a payer last paid, in the VIEWER's
 * local time (the periods and `by_day` stay UTC days). The year is added only
 * when it is not this year.
 */
export function lastPaidText(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  const time = formatClockTime(at)
  const sameDay =
    at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate()
  if (sameDay) return `Today, ${time}`
  const day = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(at)
  return `${day}, ${time}`
}

// ── The payment's detail ────────────────────────────────────────────────────

export type SalesPaymentDetail = ApiSchema<'MerchantSalesPaymentDetail'>

/** A payment hash the explorer can open: a 32-byte hex string. A Stripe-held sale carries one too: the payment into the deposit address. */
export function isOnChainHash(value: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(value)
}

// ── The catalogue ───────────────────────────────────────────────────────────

export type SalesCatalogue = ApiSchema<'MerchantCatalogueState'>
export type SalesCatalogueProduct = ApiSchema<'MerchantCatalogueProduct'>
export type SalesKey = ApiSchema<'MerchantKey'>

/**
 * A product's price in USDC, exact: every decimal the atomic amount has (at
 * most six), trailing zeros dropped, never fewer than two. Products is a token
 * surface — the ledger's two-or-four rule stops at four decimals ($0.0180),
 * and this is where the exact figure is.
 */
export function usdcExactText(atomic: string): string {
  let raw: bigint
  try {
    raw = BigInt(atomic || '0')
  } catch {
    return `${atomic} USDC`
  }
  const whole = raw / BigInt(10 ** USDC_DECIMALS)
  const fraction = (raw % BigInt(10 ** USDC_DECIMALS)).toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '')
  const decimals = fraction.padEnd(2, '0')
  return `${new Intl.NumberFormat('en-US').format(whole)}.${decimals} USDC`
}

/** The chain a CAIP-2 network names (`eip155:8453`), or undefined for one Haven does not know. */
export function catalogueChainId(network: string | null | undefined): number | undefined {
  const match = network ? /^eip155:(\d+)$/.exec(network) : null
  return match ? Number(match[1]) : undefined
}

/** The host of the saved product list address, for "Read from {host}". */
export function catalogueHost(deploymentUrl: string): string {
  try {
    return new URL(deploymentUrl).host
  } catch {
    return deploymentUrl
  }
}

/**
 * Haven's API origin, for the merchant kit's `HAVEN_SALES_URL` (#4985).
 *
 * The merchant kit refuses a URL with a path
 * (`packages/paywall-proxy/src/config.ts`), so this returns an ORIGIN and
 * nothing else. `NEXT_PUBLIC_API_URL` is the deployment's backend origin — the
 * same variable `next.config.ts` rewrites `/api` to — and is the only source
 * that names the backend directly. Without it, the frontend's own origin is the
 * best available answer: on a deployment where the frontend and backend share
 * an origin, that origin is where the backend answers.
 */
export function havenApiOrigin(): string {
  const configured = (process.env.NEXT_PUBLIC_API_URL || '').trim()
  if (configured !== '') {
    try {
      return new URL(configured).origin
    } catch {
      // A malformed value is not an origin; fall through to the page's own.
    }
  }
  if (typeof window !== 'undefined') return window.location.origin
  return ''
}

/**
 * Which Products tab the catalogue read says, in the order the owner meets
 * them: no address saved; a read that has not happened; one whose document is
 * another account's (`mismatch`); one that could not be read or understood
 * (`unreachable`, `malformed`, `refused`); and a good list.
 */
export type CatalogueView = 'none' | 'never' | 'mismatch' | 'unreachable' | 'malformed' | 'refused' | 'ok'

export function catalogueView(catalogue: SalesCatalogue): CatalogueView {
  if (catalogue.deployment_url === null) return 'none'
  if (catalogue.mismatch || catalogue.last_read_status === 'mismatch') return 'mismatch'
  switch (catalogue.last_read_status) {
    case 'never':
      return 'never'
    case 'unreachable':
      return 'unreachable'
    case 'malformed':
      return 'malformed'
    case 'refused':
      return 'refused'
    default:
      return 'ok'
  }
}

/** The tabs the catalogue puts a warning dot on: a list Haven is not using, or one it could not read. */
export function catalogueNeedsAttention(catalogue: SalesCatalogue | null): boolean {
  if (catalogue === null) return false
  const view = catalogueView(catalogue)
  return view === 'mismatch' || view === 'unreachable' || view === 'malformed' || view === 'refused'
}
