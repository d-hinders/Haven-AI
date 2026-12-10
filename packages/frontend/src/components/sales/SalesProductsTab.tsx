'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Package } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Icon } from '@/components/ui/Icon'
import { InlineAlert } from '@/components/ui/InlineAlert'
import { Row } from '@/components/ui/Row'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Table } from '@/components/ui/Table'
import NetworkPill from '@/components/NetworkPill'
import { NoticeRow } from '@/components/haven/NoticeRow'
import { useMerchantServicesContext } from '@/context/MerchantServicesContext'
import { useSalesSummary, type UseSalesSummaryResult } from '@/hooks/useSalesSummary'
import { Skeleton } from '@/components/ui/Skeleton'
import type { UseMerchantCatalogueResult } from '@/hooks/useMerchantCatalogue'
import { resolveChainOrNull } from '@/lib/chains'
import { formatDateTime, timeAgo, truncate } from '@/lib/format'
import { SALES_STATUS } from '@/lib/payment-status'
import {
  catalogueChainId,
  catalogueHost,
  catalogueView,
  productRowLink,
  productTableRows,
  salesRangeDays,
  usdcExactText,
  type SalesCatalogue,
  type SalesCatalogueProduct,
  type SalesCurrency,
  type SalesDayRange,
  type SalesMoney,
  type ProductTableRow,
} from '@/lib/sales'
import type { PeriodValue } from '@/components/ui/list-url-codec'
import { NAME_LINK_FOCUS } from './SalesBreakdownCard'
import { SalesCardLoading } from './SalesCardLoading'

const CELL = 'px-4 py-3'

/** What the Products description says in every state: Haven reads, the owner edits in the seller. */
const DESCRIPTION = 'Read from your seller. To change a product, change it in your seller; Haven picks it up on the next read.'

function chainName(chainId: number | undefined): string | null {
  return chainId === undefined ? null : (resolveChainOrNull(chainId)?.name ?? null)
}

/** The warning the mismatch state shows: where the seller's list says payments go, against this account. */
export function mismatchText(
  catalogue: SalesCatalogue,
  account: { name: string; chain_id: number } | null,
): string {
  const theirs = chainName(catalogueChainId(catalogue.document_network))
  const ours = account ? chainName(account.chain_id) : null
  const where =
    catalogue.document_pay_to && theirs && ours && account
      ? `Its product list says payments go to ${truncate(catalogue.document_pay_to)} on ${theirs}, not to ${account.name} on ${ours}.`
      : 'Its product list names a different receiving address or network.'
  return `${where} Haven isn’t using the product list from that address until the two match. Update the payment address and network in your seller.`
}

/** The freshness line in `Card.Header`'s actions slot (design-system § Card header freshness line). */
function FreshnessSlot({ catalogue, reading, onReadNow }: { catalogue: SalesCatalogue; reading: boolean; onReadNow: () => void }) {
  const host = catalogue.deployment_url ? catalogueHost(catalogue.deployment_url) : ''
  const failedRead = ['unreachable', 'malformed', 'refused'].includes(catalogue.last_read_status)
  const when = catalogue.last_read_at
  return (
    // Stacked below `sm`: `Card.Header`'s actions slot never shrinks, so a
    // single row of line plus button is wider than a phone's card (measured at
    // 390px: "Read now" clipped). The cap keeps a long host inside the viewport.
    <div
      className="flex max-w-[calc(100vw-6rem)] flex-col items-start gap-2 sm:max-w-none sm:flex-row sm:items-center sm:gap-3"
      data-testid="sales-products-freshness"
    >
      <span className="min-w-0 break-words text-xs text-[var(--v2-ink-3)]" title={when ? formatDateTime(when) : undefined}>
        {when === null
          ? `Not read yet from ${host}`
          : failedRead
            ? `Last tried ${timeAgo(when)} · ${host}`
            : `Read from ${host} · ${timeAgo(when)}`}
      </span>
      <Button variant="ghost" size="sm" onClick={onReadNow} disabled={reading}>
        {reading ? 'Reading…' : 'Read now'}
      </Button>
    </div>
  )
}

function ProductStatus({ product }: { product: SalesCatalogueProduct }) {
  return product.offered ? (
    <span className="text-sm text-[var(--v2-ink-2)]">Offered</span>
  ) : (
    <StatusBadge tone={SALES_STATUS.no_longer_offered.tone}>{SALES_STATUS.no_longer_offered.label}</StatusBadge>
  )
}

/** The Status cell: the list's own answer for a listed product, "Not in your list" for one that sold without ever being in it, "—" on the folded lines. */
function RowStatus({ row }: { row: ProductTableRow }) {
  if (row.kind === 'listed' && row.product) return <ProductStatus product={row.product} />
  if (row.kind === 'unlisted') {
    return <StatusBadge tone={SALES_STATUS.not_in_list.tone}>{SALES_STATUS.not_in_list.label}</StatusBadge>
  }
  return <span className="text-sm text-[var(--v2-ink-3)]">—</span>
}

/** The rows' shape in each state of the one summary read (#5188). */
type RevenueState = 'off' | 'loading' | 'failed' | 'ready'

const DASH = '—'

/** A numeric header or cell keeps to one line (#4400): the Product column absorbs a narrow table. */
const nowrap = (text: string) => <span className="whitespace-nowrap">{text}</span>
const SKELETON_FALLBACK_ROWS = 3

function rowNameInk(row: ProductTableRow): string {
  const dim = row.muted || (row.product !== undefined && !row.product.offered)
  return dim ? 'text-[var(--v2-ink-3)]' : 'text-[var(--v2-ink)]'
}

function networkText(product: SalesCatalogueProduct): string {
  const id = catalogueChainId(product.network)
  return (id !== undefined ? chainName(id) : null) ?? product.network
}

/**
 * The summary read failed: the list stays in its own order with "—" for revenue
 * and sales, and this one line says why, with the retry (#5188).
 */
function SummaryFailedNotice({ onRetry, withList }: { onRetry: () => void; withList: boolean }) {
  return (
    <div className="px-5 py-4" data-testid="sales-products-summary-failed">
      <NoticeRow
        action={
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        <strong className="font-semibold text-[var(--v2-ink)]">
          {/* Beside a list, what is missing is two columns; no heading on screen says "Sales by product". */}
          {withList ? 'Revenue and sales could not load.' : 'Sales by product could not load.'}
        </strong>{' '}
        Your payments are unchanged.
      </NoticeRow>
    </div>
  )
}

/**
 * The one Products table (#5188): the seller's list with what each product
 * sold, ranked by revenue (`productTableRows`). `products` null is no list to
 * show (no address, a failed or empty read): only what sold, as Product |
 * Revenue | Sales. `revenue` false is first run: the list as it was before
 * #5188, in its own order, with no Revenue column and no wait on the summary.
 */
function ProductsTable({
  products,
  summary,
  money,
  days,
  dimmed,
  revenue,
  period,
}: {
  products: SalesCatalogueProduct[] | null
  summary: UseSalesSummaryResult
  money: SalesMoney
  days: number
  dimmed: boolean
  revenue: boolean
  /** The page's period value, carried into each row's link (#5189). */
  period: PeriodValue
}) {
  const withList = products !== null
  const state: RevenueState = !revenue
    ? 'off'
    : summary.loading
      ? 'loading'
      : summary.failed || summary.data === null
        ? 'failed'
        : 'ready'
  // Nothing sold and nothing to list: no table, and no card around one.
  if (!withList && state === 'failed') return <SummaryFailedNotice onRetry={summary.refetch} withList={false} />

  const showRevenue = state !== 'off'
  const all = productTableRows(products, state === 'ready' || state === 'off' ? summary.data : null, money)
  const rows =
    state === 'off'
      ? all.filter((row) => row.kind === 'listed').sort((a, b) => (a.listIndex ?? 0) - (b.listIndex ?? 0))
      : all
  if (!withList && rows.length === 0) return null

  const skeletonCount = products && products.length > 0 ? products.length : SKELETON_FALLBACK_ROWS
  const loading = state === 'loading'
  const dash = <span className="text-sm text-[var(--v2-ink-3)]">{DASH}</span>

  return (
    <>
      {state === 'failed' ? <SummaryFailedNotice onRetry={summary.refetch} withList={withList} /> : null}
      <div
        className={dimmed ? 'opacity-75' : undefined}
        data-testid="sales-products-table"
        {...(loading ? { role: 'status', 'aria-busy': true, 'aria-label': 'Loading sales by product' } : {})}
      >
        <div className="hidden lg:block">
          <Table>
            <Table.Head collapseWhenNarrow={false}>
              <tr>
                <Table.HeaderCell align="left">Product</Table.HeaderCell>
                {withList ? <Table.HeaderCell align="right">{nowrap('Price')}</Table.HeaderCell> : null}
                {withList ? <Table.HeaderCell align="left">Network</Table.HeaderCell> : null}
                {showRevenue ? <Table.HeaderCell align="right">{nowrap('Revenue')}</Table.HeaderCell> : null}
                <Table.HeaderCell align="right">{nowrap(`Sales, ${days} days`)}</Table.HeaderCell>
                {withList ? <Table.HeaderCell align="left">Status</Table.HeaderCell> : null}
              </tr>
            </Table.Head>
            <Table.Body>
              {loading
                ? Array.from({ length: skeletonCount }, (_, index) => (
                    <tr key={index} data-testid="sales-products-skeleton-row">
                      {Array.from({ length: 3 + (withList ? 3 : 0) }, (_, cell) => (
                        <td key={cell} className={CELL}>
                          <Skeleton variant="text" className="h-4 w-full" />
                        </td>
                      ))}
                    </tr>
                  ))
                : rows.map((row) => {
                    const chainId = row.product ? catalogueChainId(row.product.network) : undefined
                    // #5189: the row's NAME opens the Overview filtered to it; a
                    // folded line or a product with no sales has no filter value.
                    const href = productRowLink(row, period)
                    return (
                      <tr
                        key={row.key}
                        data-testid={`sales-products-row-${row.kind}`}
                        className="transition-colors duration-150 hover:bg-[var(--v2-surface-hover)]"
                      >
                        <td className={CELL}>
                          <span className="inline-flex flex-col">
                            {href ? (
                              <Link
                                href={href}
                                className={`inline-flex min-w-0 text-left ${NAME_LINK_FOCUS} text-sm font-medium ${rowNameInk(row)}`}
                              >
                                {row.name}
                              </Link>
                            ) : (
                              <span className={`text-sm font-medium ${rowNameInk(row)}`}>{row.name}</span>
                            )}
                            {row.detail ? (
                              <span className={`text-xs text-[var(--v2-ink-3)] ${row.kind === 'listed' || row.kind === 'unlisted' ? 'font-mono' : ''}`}>
                                {row.detail}
                              </span>
                            ) : null}
                          </span>
                        </td>
                        {withList ? (
                          <td className={`${CELL} text-right`}>
                            {row.product ? (
                              <span className="v2-tabular whitespace-nowrap text-sm font-medium text-[var(--v2-ink)]">{usdcExactText(row.product.price_atomic)}</span>
                            ) : (
                              dash
                            )}
                          </td>
                        ) : null}
                        {withList ? (
                          <td className={CELL}>
                            {row.product ? (
                              chainId !== undefined ? (
                                <NetworkPill chainId={chainId} />
                              ) : (
                                <span className="text-xs text-[var(--v2-ink-3)]">{row.product.network}</span>
                              )
                            ) : (
                              dash
                            )}
                          </td>
                        ) : null}
                        {showRevenue ? (
                          <td className={`${CELL} text-right`}>
                            {row.revenue === null ? (
                              dash
                            ) : (
                              <span className={`v2-tabular whitespace-nowrap text-sm ${row.muted ? 'text-[var(--v2-ink-3)]' : 'font-medium text-[var(--v2-ink)]'}`}>
                                {row.revenue}
                              </span>
                            )}
                          </td>
                        ) : null}
                        <td className={`${CELL} text-right`}>
                          {row.count === null ? (
                            dash
                          ) : (
                            <span className={`v2-tabular whitespace-nowrap text-sm ${row.muted ? 'text-[var(--v2-ink-3)]' : 'text-[var(--v2-ink-2)]'}`}>
                              {row.count}
                            </span>
                          )}
                        </td>
                        {withList ? (
                          <td className={CELL}>
                            <RowStatus row={row} />
                          </td>
                        ) : null}
                      </tr>
                    )
                  })}
            </Table.Body>
          </Table>
        </div>

        <div className="divide-y divide-[var(--v2-table-row-border)] lg:hidden">
          {loading
            ? Array.from({ length: skeletonCount }, (_, index) => (
                <div key={index} className="space-y-2 px-4 py-3">
                  <Skeleton variant="text" className="h-4 w-1/2" />
                  <Skeleton variant="text" className="h-3 w-3/4" />
                </div>
              ))
            : rows.map((row) => {
                const count = row.count === null ? null : `${row.count} ${row.count === 1 ? row.countNoun : `${row.countNoun}s`}`
                // #5189: the same link the desktop name cell carries.
                const href = productRowLink(row, period)
                // No answer for the row (folded into Other, or the period could not load): a plain dash.
                const countText = count ?? DASH
                // With revenue the count leads: the line truncates, and the id is
                // the part a phone can lose. First run keeps its line: id, then count.
                const detail = (
                  showRevenue
                    ? [
                        countText,
                        row.product ? usdcExactText(row.product.price_atomic) : null,
                        row.product ? networkText(row.product) : null,
                        row.detail,
                      ]
                    : [row.detail, countText]
                ).filter((part): part is string => part !== null && part !== undefined)
                const isId = row.detail !== undefined && (row.kind === 'listed' || row.kind === 'unlisted')
                const idIndex = !isId ? -1 : showRevenue ? detail.length - 1 : 0
                return (
                  <div key={row.key} className="px-4 py-3" data-testid={`sales-products-phone-row-${row.kind}`}>
                    <Row
                      title={
                        href ? (
                          <Link
                            href={href}
                            className={`${NAME_LINK_FOCUS} ${row.muted || (row.product && !row.product.offered) ? 'text-[var(--v2-ink-3)]' : ''}`}
                          >
                            {row.name}
                          </Link>
                        ) : (
                          <span className={`truncate ${row.muted || (row.product && !row.product.offered) ? 'text-[var(--v2-ink-3)]' : ''}`}>{row.name}</span>
                        )
                      }
                      subtitle={
                        <span className="v2-tabular">
                          {detail.map((part, index) => (
                            // The separator stays outside the mono span, or it renders with wide gaps.
                            <span key={index}>
                              {index > 0 ? ' · ' : null}
                              <span className={index === idIndex ? 'font-mono' : undefined}>{part}</span>
                            </span>
                          ))}
                        </span>
                      }
                      trailing={
                        // The badge sits under the figure, never in the truncating subtitle.
                        <span className="flex flex-col items-end gap-1">
                          {(() => {
                            const figure = showRevenue ? row.revenue : row.product ? usdcExactText(row.product.price_atomic) : null
                            if (figure === null) return dash
                            return (
                              <span className={`v2-tabular whitespace-nowrap text-sm ${row.muted ? 'text-[var(--v2-ink-3)]' : 'font-medium text-[var(--v2-ink)]'}`}>
                                {figure}
                              </span>
                            )
                          })()}
                          {row.product?.offered === false ? (
                            <StatusBadge tone={SALES_STATUS.no_longer_offered.tone}>{SALES_STATUS.no_longer_offered.label}</StatusBadge>
                          ) : row.kind === 'unlisted' && withList ? (
                            <StatusBadge tone={SALES_STATUS.not_in_list.tone}>{SALES_STATUS.not_in_list.label}</StatusBadge>
                          ) : null}
                        </span>
                      }
                      density="flush"
                    />
                  </div>
                )
              })}
        </div>
      </div>
    </>
  )
}

interface ProductListWarning {
  view: string
  headline: string
  text: string
  setup: boolean
}

/**
 * The warning a product list that needs attention carries: the same states that
 * put the warning dot on the Products tab. It renders FIRST on the tab, above
 * the table, so whoever follows the dot reads the reason before anything else;
 * it says "the product list" because the table under it also carries what sold
 * (#5188).
 */
function productListWarning(
  data: SalesCatalogue | null,
  merchantAccount: { name: string; chain_id: number } | null,
): ProductListWarning | null {
  if (data === null) return null
  const view = catalogueView(data)
  // #4985: a seller that answers 404 or 410 at `/.well-known/x402` has no
  // product list. The guard records every non-200 as `http_status` with detail
  // `HTTP <n>`, and the catalogue composes `last_read_detail` as
  // `${reason}: ${detail}` — so these two exact strings are the no-product-list
  // case. Every other `unreachable` is an outage and keeps the outage copy.
  const noProductList =
    view === 'unreachable' &&
    (data.last_read_detail === 'http_status: HTTP 404' || data.last_read_detail === 'http_status: HTTP 410')

  const warning: Omit<ProductListWarning, 'view'> | null =
    view === 'mismatch'
      ? {
          headline: 'Your seller isn’t set up for this Sales account.',
          text: mismatchText(data, merchantAccount),
          setup: false,
        }
      : view === 'unreachable'
        ? noProductList
          ? {
              headline: 'Haven reached that address, but there is no product list at /.well-known/x402.',
              text: 'The product list is from the last good read, and sales keep counting.',
              setup: true,
            }
          : {
              headline: 'Haven couldn’t read your seller just now.',
              text: 'The address didn’t answer. The product list is from the last good read, and sales keep counting. Haven tries again every 15 minutes.',
              setup: false,
            }
        : view === 'malformed'
          ? {
              headline: 'Haven found something at that address, but it isn’t a product list Haven can read.',
              text: 'The product list is from the last good read, and sales keep counting. Check that the address is where your seller runs.',
              setup: true,
            }
          : view === 'refused'
            ? {
                headline: 'Haven can’t read that address.',
                text: 'Use the public https address of your seller, without a port or login. Sales keep counting.',
                setup: true,
              }
            : null
  return warning ? { view, ...warning } : null
}

/**
 * The Products tab (#4900, approved on #4894; seller-neutral copy and the 404
 * case by #4985): the product list Haven read from the seller's discovery
 * document, prices in exact USDC (a token surface), the network, what each
 * product sold in the page's period and whether the seller still offers it.
 * Haven does not edit products; the owner changes them in the seller.
 *
 * **One table** (#5188, reversing #5137's separate By product card): the list
 * and what sold are the same rows, ranked by revenue, with a product that sold
 * but was never in the list as a row of its own ("Not in your list") and the
 * folded "Other" and "No product" lines last. That ONE summary read,
 * unfiltered, feeds the Revenue and Sales cells, so they agree with Analytics'
 * By product card. It is live once the account has been paid (as the
 * Overview's is, #5012), so a new payment appears without a reload; in first
 * run (`byProduct` false) there is no Revenue column, no wait and no live
 * re-read. With no list to show (no address, a failed or empty read) the same
 * table carries only what sold. The Overview list's filters stay in the URL
 * across a tab switch and do nothing here.
 *
 * States, from the one catalogue read: no address saved (a bare empty state
 * pointing to Setup); a good list; a mismatch (the seller's document names
 * another receiving address or network, so Haven is not using its names); and a
 * seller that could not be read (the last good list stays, sales keep
 * counting). The freshness line sits in the card header with "Read now".
 *
 * **The 404 case has its own copy** (#4985). The guard refuses every non-200
 * answer as `http_status` with detail `HTTP <n>`, and the catalogue records it
 * as `unreachable` with `last_read_detail` = `` `${reason}: ${detail}` ``. A
 * seller that answers 404 or 410 at `/.well-known/x402` has no product list —
 * that is a mistake to fix, not an outage — so those two exact details get the
 * no-product-list copy and **Go to Setup**. Every other `unreachable`, a
 * 502/503 included, keeps the outage copy: a seller that is down must not be
 * told to fix its address. The detail format is pinned by a backend unit test.
 */
export function SalesProductsTab({
  catalogue,
  range,
  period,
  currency,
  chainId,
  byProduct = true,
  pending = false,
  onOpenSetup,
}: {
  catalogue: UseMerchantCatalogueResult
  range: SalesDayRange
  /** The page's period value, carried into each row's link (#5189). */
  period: PeriodValue
  currency: SalesCurrency
  /** The Sales account's chain: it decides whether USDC is the display currency itself. */
  chainId: number | null
  /**
   * False in first run and while the ever-paid read is loading. In first run the tab
   * is as it was before #5137: no Revenue column, no sold-only rows, no skeleton
   * wait, no notice, and no live re-read.
   */
  byProduct?: boolean
  /**
   * True while the page does not yet know whether the account was ever paid
   * (#5188). The card shows its loading state until it does, so a direct open
   * of the tab never draws the list in its own order and then ranks it.
   */
  pending?: boolean
  onOpenSetup: () => void
}) {
  const { merchantAccount } = useMerchantServicesContext()
  const summary = useSalesSummary(range, undefined, { live: byProduct })
  const money: SalesMoney = { currency, chainId, rates: summary.data?.usdc_rates ?? undefined }
  const warning = catalogue.failed ? null : productListWarning(catalogue.data, merchantAccount)
  return (
    <div className="mt-6 space-y-4" data-testid="sales-products-tab">
      {warning ? (
        <div data-testid={`sales-products-${warning.view}`}>
          <NoticeRow
            action={
              warning.setup ? (
                <Button variant="ghost" size="sm" onClick={onOpenSetup}>
                  Go to Setup
                </Button>
              ) : undefined
            }
          >
            <strong className="font-semibold text-[var(--v2-ink)]">{warning.headline}</strong> {warning.text}
          </NoticeRow>
        </div>
      ) : null}
      <ProductList catalogue={catalogue} range={range} summary={summary} money={money} revenue={byProduct} pending={pending} period={period} onOpenSetup={onOpenSetup} />
    </div>
  )
}

/**
 * The product list card in each of its states (the tab above owns the wrapper
 * and the summary read). Where there is no list to show, the same table
 * carries what sold: under the empty state inside the card, or in a card of its
 * own when the list is loading or could not load (#5188).
 */
function ProductList({
  catalogue,
  range,
  summary,
  money,
  revenue,
  pending,
  period,
  onOpenSetup,
}: {
  catalogue: UseMerchantCatalogueResult
  range: SalesDayRange
  summary: UseSalesSummaryResult
  money: SalesMoney
  revenue: boolean
  pending: boolean
  /** The page's period value, carried into each row's link (#5189). */
  period: PeriodValue
  onOpenSetup: () => void
}) {
  const [readError, setReadError] = useState<string | null>(null)
  const days = salesRangeDays(range)

  const readNow = async () => {
    setReadError(null)
    const result = await catalogue.readNow()
    if (!result.ok) setReadError(result.message)
  }

  const { data, loading, failed } = catalogue

  // What sold, with no list beside it. Absent in first run (`revenue` false).
  const soldOnly = revenue ? (
    <ProductsTable products={null} summary={summary} money={money} days={days} dimmed={false} revenue period={period} />
  ) : null
  // A card of its own only when there is something to say: a table of sold rows or the failed notice.
  const soldOnlyCard =
    revenue && !summary.loading && (summary.failed || summary.data === null || productTableRows(null, summary.data, money).length > 0) ? (
      <div data-testid="sales-products-sold-only">
        <Card hover={false} className="overflow-hidden">
          <Card.Header as="h2" title="Sales by product" description="What sold in this period, ranked by revenue." />
          {soldOnly}
        </Card>
      </div>
    ) : null

  if (pending) return <SalesCardLoading title="Products" description={DESCRIPTION} label="Loading products" />

  if (loading && data === null) {
    return (
      <>
        <SalesCardLoading title="Products" description={DESCRIPTION} label="Loading products" />
        {soldOnlyCard}
      </>
    )
  }

  if (failed || data === null) {
    return (
      <>
        <EmptyState
          title="Products could not load"
          body="Your payments are unchanged."
          action={
            <Button variant="ghost" size="sm" onClick={catalogue.reload}>
              Try again
            </Button>
          }
        />
        {soldOnlyCard}
      </>
    )
  }

  const view = catalogueView(data)

  if (view === 'none') {
    return (
      <Card hover={false} className="overflow-hidden">
        <Card.Header as="h2" title="Products" description="Read from your seller. Haven doesn’t edit them." />
        <div className="p-5" data-testid="sales-products-none">
          <EmptyState
            bare
            icon={<Icon icon={Package} className="h-full w-full" />}
            tone="brand"
            title="No product list address yet"
            body="The product list is optional. Add your seller’s address on Setup, and Haven reads your product list from it. Until then, sales show the product name your seller reports."
            action={
              <Button variant="ghost" size="sm" onClick={onOpenSetup}>
                Go to Setup
              </Button>
            }
          />
        </div>
        {soldOnly}
      </Card>
    )
  }

  return (
    <>
      <Card hover={false} className="overflow-hidden">
        <Card.Header
          as="h2"
          title="Products"
          description={DESCRIPTION}
          actions={<FreshnessSlot catalogue={data} reading={catalogue.reading} onReadNow={() => void readNow()} />}
        />
        {readError ? (
          <div className="px-5 pt-4" data-testid="sales-products-read-error">
            <InlineAlert>{readError}</InlineAlert>
          </div>
        ) : null}
        {data.products.length > 0 ? (
          <ProductsTable
            products={data.products}
            summary={summary}
            money={money}
            days={days}
            dimmed={view === 'mismatch'}
            revenue={revenue}
            period={period}
          />
        ) : view === 'ok' || view === 'never' ? (
          <div className="p-5" data-testid="sales-products-empty">
            <EmptyState
              bare
              icon={<Icon icon={Package} className="h-full w-full" />}
              tone="brand"
              title={view === 'never' ? 'No products read yet' : 'Your seller lists no products'}
              body={
                view === 'never'
                  ? 'Haven reads your seller’s address on a schedule. Press Read now to do it straight away.'
                  : 'Haven read your seller, and its product list is empty. Add products in your seller; Haven picks them up on the next read.'
              }
            />
          </div>
        ) : null}
        {data.products.length === 0 ? soldOnly : null}
      </Card>
    </>
  )
}

export default SalesProductsTab
