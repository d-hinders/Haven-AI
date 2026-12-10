'use client'

import { useEffect, useMemo, useRef } from 'react'
import { Info } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Icon } from '@/components/ui/Icon'
import { Skeleton } from '@/components/ui/Skeleton'
import { StackedBarChart } from '@/components/ui/StackedBarChart'
import { StatTile } from '@/components/ui/StatTile'
import { Tooltip } from '@/components/ui/Tooltip'
import { NoticeRow } from '@/components/haven/NoticeRow'
import { currencyLocale } from '@/lib/format'
import { useSalesFacets } from '@/hooks/useSalesFacets'
import { useSalesPayments, useSalesPeriodTotal } from '@/hooks/useSalesPayments'
import { useSalesSummary } from '@/hooks/useSalesSummary'
import type { ListFacet } from '@/components/ui/FacetMenu'
import {
  SALES_FACET_KEYS,
  SALES_KINDS,
  SALES_KIND_LABELS,
  hasSalesFilters,
  isEmptyPeriod,
  payerSubline,
  productFacetValue,
  salesFiltersFromList,
  payerCount,
  plural,
  revenueCount,
  previousSalesRange,
  revenueChangePercent,
  salesChartDays,
  salesChartFormat,
  salesRangeDays,
  salesRevenueTile,
  salesSumAmountText,
  salesSumText,
  salesTotalText,
  revenueSplitText,
  type SalesCurrency,
  type SalesDayRange,
  type SalesFacets,
  type SalesMoney,
  type SalesSummary,
  type SalesUsdcRates,
} from '@/lib/sales'
import { SalesPaymentsList, type SalesListControls } from './SalesPaymentsList'

/**
 * The Product, Payer and Recorded facets (#4960). The options come from the
 * period's UNFILTERED facets read, so they never shrink to the value just
 * chosen; a payer is named as everywhere on the page ("Wallet" with a short
 * address unless it is a contact or the owner's own), and Recorded's values
 * render as words, never as the raw kind.
 */
export function salesFacets(facets: SalesFacets | null): ListFacet[] {
  return [
    {
      id: SALES_FACET_KEYS.product,
      label: 'Product',
      selection: 'multi',
      // A product id is free text: `productFacetValue` keeps one with a comma
      // (or an outer space, or the word "all") intact through the URL.
      options: (facets?.products ?? []).map((p) => ({ value: productFacetValue(p.product_id), label: p.label })),
    },
    {
      id: SALES_FACET_KEYS.payer,
      label: 'Payer',
      selection: 'multi',
      options: (facets?.payers ?? []).map((payer) => ({ value: payer.address.toLowerCase(), label: payerSubline(payer, false) })),
    },
    {
      id: SALES_FACET_KEYS.kind,
      label: 'Recorded',
      selection: 'multi',
      values: SALES_KINDS,
      options: SALES_KINDS.map((kind) => ({ value: kind, label: SALES_KIND_LABELS[kind] })),
    },
  ]
}

function OverviewSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" aria-label="Loading sales" data-testid="sales-skeleton">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-bg)] p-5 shadow-card">
            <Skeleton variant="text" className="h-3 w-24" />
            <Skeleton variant="text" className="mt-2 h-6 w-20" />
            <Skeleton variant="text" className="mt-3 h-3 w-32" />
          </div>
        ))}
      </div>
      <Skeleton variant="rect" className="mt-4 h-56 w-full" />
    </div>
  )
}

const WITHOUT_PRODUCT_HINT =
  'A payment your seller sent no sale record for. It still counts as revenue; the product is what is missing.'

/**
 * The Sales Overview tab (#4900): totals, the by-day chart and the payments
 * list for one period. The two breakdowns live on their own tabs (#5137): what
 * sold is the Products table's Revenue column (#5188), By payer is on Payers.
 *
 * Every figure is a read of the period, never a sum of loaded rows: the tiles
 * and the chart come from ONE summary response, and the list's
 * count and revenue line read the same response, so they agree by construction
 * while the rows themselves are paged. Moves from the owner's own accounts or
 * agents are left out of every figure and named once, in the notice.
 *
 * A sale received in Stripe (#4954) is a sale like any other (#4981): every
 * figure counts it, wherever the money landed, and the page says where. The
 * Revenue tile's foot splits the total into "in Haven" and "in Stripe", as
 * does the list's summary line under a filter (#5187: unfiltered, the list
 * states no Revenue, the tile already does), and the by-day chart draws the
 * two as series.
 * Balances stay Haven-only: this page never says a Stripe sale is in one.
 */
export function SalesOverviewTab({
  range,
  currency,
  chainId,
  merchantName,
  onOpenPayment,
  refreshKey = 0,
  controls,
}: {
  range: SalesDayRange
  currency: SalesCurrency
  /** The Sales account's chain: it decides whether USDC is the display currency itself. */
  chainId: number | null
  merchantName: string
  onOpenPayment: (txHash: string) => void
  /** Changes when something the figures describe changed (a sale record cleared): read both again. */
  refreshKey?: number
  /** The payments list's controls, owned by the page's URL state (#4960). */
  controls: SalesListControls
}) {
  // #4960: ONE filter set for every read on the tab — the summary (tiles,
  // chart), the previous period it is compared with, and the
  // list — so for any filter the figures and the rows describe the same
  // payments. The facet options are the one unfiltered read.
  const filterState = controls.state
  const filters = useMemo(() => salesFiltersFromList(filterState), [filterState])
  const filtered = hasSalesFilters(filters)
  // #5012: the period's figures and rows follow new payments while the page is
  // visible; the previous-period comparison does not need to.
  const summary = useSalesSummary(range, filters, { live: true })
  const previousRange = previousSalesRange(range)
  const previous = useSalesSummary(previousRange, filters)
  const list = useSalesPayments(range, { filters, live: true })
  const facetsRead = useSalesFacets(range, refreshKey)
  const periodTotal = useSalesPeriodTotal(range, filtered)
  const facets = useMemo(() => salesFacets(facetsRead.data), [facetsRead.data])

  const refetchAll = useRef(() => {})
  refetchAll.current = () => {
    summary.refetch()
    list.refetch()
  }
  const lastKey = useRef(refreshKey)
  useEffect(() => {
    if (refreshKey === lastKey.current) return
    lastKey.current = refreshKey
    refetchAll.current()
  }, [refreshKey])

  // The display rate is today's, the same for every filter: the last summary's
  // is kept so the rows keep their currency while a new filter's summary loads.
  // Before the first summary answers (a filtered link renders the list at
  // once), the rows take the rate their own page carried.
  const lastRates = useRef<SalesUsdcRates | null>(null)
  if (summary.data?.usdc_rates) lastRates.current = summary.data.usdc_rates
  const money: SalesMoney = { currency, chainId, rates: lastRates.current ?? list.usdcRates ?? undefined }

  // Clears the toolbar's own keys and nothing else: the period lives in the
  // header and is kept (the codec's `clearedListState` would reset it).
  const clearFilters = () => {
    controls.bumpSearchEpoch()
    controls.onChange({
      ...controls.state,
      q: '',
      facets: Object.fromEntries(Object.values(SALES_FACET_KEYS).map((key) => [key, [] as string[]])),
    })
  }

  const data = summary.loading || summary.failed ? null : summary.data
  const emptyUnfiltered = data !== null && !filtered && isEmptyPeriod(data)
  // The list (and its toolbar) stays mounted once it has been shown for this
  // period, through every reload a filter change causes — adding one AND
  // removing the last one — so the search field keeps its focus and its draft
  // and an open menu stays open. Before the period's first answer, and for a
  // period with no payments at all, there is no list.
  const rangeKey = `${range.from}..${range.to}`
  const listShownFor = useRef<string | null>(null)
  if (filtered || (data !== null && !emptyUnfiltered)) listShownFor.current = rangeKey
  const showList = !emptyUnfiltered && listShownFor.current === rangeKey
  const revenueText = data !== null ? salesSumText(data.revenue_raw, money) : null
  const splitText = data !== null ? revenueSplitText(data, money) : null

  return (
    <div className="mt-6 space-y-4" data-testid="sales-overview">
      <div className="space-y-4">
        <OverviewFigures
          summary={summary}
          previous={previous.data}
          range={range}
          currency={currency}
          money={money}
          filtered={filtered}
        />
      </div>
      {showList ? (
        <div className="pt-2">
          <SalesPaymentsList
            list={list}
            periodTotal={periodTotal}
            revenueText={revenueText}
            splitText={splitText}
            money={money}
            merchantName={merchantName}
            onOpenPayment={onOpenPayment}
            controls={controls}
            facets={facets}
            filtered={filtered}
            onClearFilters={clearFilters}
            facetsFailed={facetsRead.failed}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * Everything above the list: the tiles, the own-moves notice and
 * the by-day chart, all from the ONE (filtered) summary.
 * While it loads, a skeleton; on a failed read, the retry; a period with no
 * payments says so — unless a filter emptied it, when the list's no-match
 * state under its toolbar says it instead, where the filter can be cleared.
 */
function OverviewFigures({
  summary,
  previous,
  range,
  currency,
  money,
  filtered,
}: {
  summary: ReturnType<typeof useSalesSummary>
  previous: SalesSummary | null
  range: SalesDayRange
  currency: SalesCurrency
  money: SalesMoney
  filtered: boolean
}) {
  const days = salesRangeDays(range)

  if (summary.loading) return <OverviewSkeleton />

  if (summary.failed || summary.data === null) {
    return (
      <div data-testid="sales-error">
        <EmptyState
          title="Sales could not load"
          body="Your payments are unchanged."
          action={
            <Button variant="ghost" size="sm" onClick={summary.refetch}>
              Try again
            </Button>
          }
        />
      </div>
    )
  }

  const data = summary.data

  if (isEmptyPeriod(data)) {
    if (filtered) return null
    return (
      <div data-testid="sales-empty-period">
        <EmptyState
          title="No payments in this period"
          body="Nothing reached your Sales account in these days. A longer period may reach further back."
        />
      </div>
    )
  }
  const change = revenueChangePercent(data, previous)
  const previousRevenueIsZero = previous !== null && previous.revenue_raw === '0'
  const revenueCaption = `vs the ${days} days before`
  const payers = payerCount(data)
  // The payer count is exact only when every payment has a payer on the
  // breakdown; a payment from several wallets at once has none to count.
  const payersExact = data.unattributed.payments === 0
  const revenuePayments = revenueCount(data)
  const chart = salesChartFormat(money)
  const chartDays = salesChartDays(data, range, chart.rate)
  const own = data.own_moves
  // #4981: with a Stripe-held sale in the (filtered) period, the foot says where
  // the money was received; it takes the slot the "no sales before" line has.
  const splitText = revenueSplitText(data, money)

  // #4963: the bars are struck in the display currency, so the values and the
  // axis ticks format them as they are (USDC in token mode).
  const { formatValue, formatTick } = chart
  const chartLabel = `Revenue over ${days} days: ${salesSumText(data.revenue_raw, money)} from ${plural(revenuePayments, 'payment')}.`

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="sales-tiles">
        <StatTile
          label="Revenue"
          {...salesRevenueTile(data.revenue_raw, money)}
          {...(change !== null
            ? {
                delta: change,
                polarity: 'neutral' as const,
                deltaCaption: revenueCaption,
                // #4963: the chip's decimal mark follows the figure's (no "+15.9%" beside "23,03 kr").
                ...(chart.rate !== null ? { deltaLocale: currencyLocale(currency) } : {}),
              }
            : {})}
          {...(splitText !== null
            ? { footnote: splitText }
            : change === null && previousRevenueIsZero
              ? { footnote: `No sales in the ${days} days before` }
              : {})}
        />
        <StatTile
          label="Sales"
          value={String(revenuePayments)}
          {...(payersExact ? { footnote: `from ${plural(payers, 'payer')}` } : {})}
        />
        <StatTile label="Average sale" value={salesTotalText(data.average_sale_raw, money)} footnote="per payment" />
        <StatTile
          label="Without a product"
          value={String(data.without_product.count)}
          footnote="Paid, but your seller sent no sale record"
          hint={
            <Tooltip label={WITHOUT_PRODUCT_HINT} side="bottom">
              <span
                tabIndex={0}
                role="button"
                aria-label={`What this counts: ${WITHOUT_PRODUCT_HINT}`}
                className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80"
              >
                <Icon icon={Info} className="h-3.5 w-3.5" />
              </span>
            </Tooltip>
          }
        />
      </div>

      {own.count > 0 ? (
        <NoticeRow>
          <strong className="font-semibold text-[var(--v2-ink)]">Not counted:</strong>{' '}
          {plural(own.count, 'payment')} of {salesSumAmountText(own.amount_raw, money)} from your own accounts or
          agents. Moves between your accounts are never revenue.
        </NoticeRow>
      ) : null}

      <div data-testid="sales-by-day">
        <Card hover={false} className="overflow-hidden">
          <Card.Header as="h2" title="By day" description="Revenue per day." />
          <div className="px-5 pb-5 pt-2">
            <div className="hidden lg:block">
              <StackedBarChart
                days={chartDays}
                currency={currency}
                ariaLabel={chartLabel}
                formatValue={formatValue}
                formatTick={formatTick}
                hideRefusals
              />
            </div>
            <div className="lg:hidden">
              <StackedBarChart
                days={chartDays}
                currency={currency}
                ariaLabel={chartLabel}
                formatValue={formatValue}
                formatTick={formatTick}
                narrow
                hideRefusals
              />
            </div>
          </div>
        </Card>
      </div>

    </>
  )
}

export default SalesOverviewTab
