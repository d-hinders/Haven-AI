'use client'

import { useState } from 'react'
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
import type { UseMerchantCatalogueResult } from '@/hooks/useMerchantCatalogue'
import { resolveChainOrNull } from '@/lib/chains'
import { formatDateTime, timeAgo, truncate } from '@/lib/format'
import { SALES_STATUS } from '@/lib/payment-status'
import {
  catalogueChainId,
  catalogueHost,
  catalogueView,
  productLines,
  salesRangeDays,
  usdcExactText,
  type SalesCatalogue,
  type SalesCatalogueProduct,
  type SalesCurrency,
  type SalesDayRange,
  type SalesMoney,
  type SalesSummary,
} from '@/lib/sales'
import { SalesBreakdownCard } from './SalesBreakdownCard'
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

/** Sales per product in the period, from the summary's by-product lines; "—" when the summary has no answer for it. */
function salesCount(summary: SalesSummary | null, productId: string): string {
  if (summary === null) return '—'
  const line = summary.by_product.find((p) => p.product_id === productId)
  if (line) return String(line.sales)
  return summary.by_product_other.products > 0 ? '—' : '0'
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

function ProductsTable({
  products,
  summary,
  days,
  dimmed,
}: {
  products: SalesCatalogueProduct[]
  summary: SalesSummary | null
  days: number
  dimmed: boolean
}) {
  return (
    <div className={dimmed ? 'opacity-75' : undefined} data-testid="sales-products-table">
      <div className="hidden lg:block">
        <Table>
          <Table.Head collapseWhenNarrow={false}>
            <tr>
              <Table.HeaderCell align="left">Product</Table.HeaderCell>
              <Table.HeaderCell align="right">Price</Table.HeaderCell>
              <Table.HeaderCell align="left">Network</Table.HeaderCell>
              <Table.HeaderCell align="right">{`Sales, ${days} days`}</Table.HeaderCell>
              <Table.HeaderCell align="left">Status</Table.HeaderCell>
            </tr>
          </Table.Head>
          <Table.Body>
            {products.map((product) => {
              const chainId = catalogueChainId(product.network)
              return (
                <tr
                  key={product.product_id}
                  className="transition-colors duration-150 hover:bg-[var(--v2-surface-hover)]"
                >
                  <td className={CELL}>
                    <span className="inline-flex flex-col">
                      <span className={`text-sm font-medium ${product.offered ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-3)]'}`}>
                        {product.name ?? product.product_id}
                      </span>
                      {product.name ? (
                        <span className="font-mono text-xs text-[var(--v2-ink-3)]">{product.product_id}</span>
                      ) : null}
                    </span>
                  </td>
                  <td className={`${CELL} text-right`}>
                    <span className="v2-tabular text-sm font-medium text-[var(--v2-ink)]">{usdcExactText(product.price_atomic)}</span>
                  </td>
                  <td className={CELL}>
                    {chainId !== undefined ? (
                      <NetworkPill chainId={chainId} />
                    ) : (
                      <span className="text-xs text-[var(--v2-ink-3)]">{product.network}</span>
                    )}
                  </td>
                  <td className={`${CELL} text-right`}>
                    <span className="v2-tabular text-sm text-[var(--v2-ink-2)]">{salesCount(summary, product.product_id)}</span>
                  </td>
                  <td className={CELL}>
                    <ProductStatus product={product} />
                  </td>
                </tr>
              )
            })}
          </Table.Body>
        </Table>
      </div>

      <div className="divide-y divide-[var(--v2-table-row-border)] lg:hidden">
        {products.map((product) => {
          const count = salesCount(summary, product.product_id)
          return (
            <div key={product.product_id} className="px-4 py-3">
              <Row
                title={<span className={`truncate ${product.offered ? '' : 'text-[var(--v2-ink-3)]'}`}>{product.name ?? product.product_id}</span>}
                subtitle={
                  <span className="v2-tabular">
                    {product.name ? <span className="font-mono">{product.product_id}</span> : null}
                    {product.name ? ' · ' : null}
                    {count} {count === '1' ? 'sale' : 'sales'}
                  </span>
                }
                trailing={
                  // The badge sits under the price, never in the truncating subtitle.
                  <span className="flex flex-col items-end gap-1">
                    <span className="v2-tabular text-sm font-medium text-[var(--v2-ink)]">{usdcExactText(product.price_atomic)}</span>
                    {product.offered ? null : (
                      <StatusBadge tone={SALES_STATUS.no_longer_offered.tone}>{SALES_STATUS.no_longer_offered.label}</StatusBadge>
                    )}
                  </span>
                }
                density="flush"
              />
            </div>
          )
        })}
      </div>
    </div>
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
 * the By product card (#5137), so whoever follows the dot reads the reason
 * before anything else; it says "the product list" because the card under it
 * is no longer the list.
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

const BY_PRODUCT_DESCRIPTION = 'What sold, ranked by revenue.'

/**
 * The By product card (#5137), moved here whole from the Overview tab: the
 * period's products by revenue, the folded "Other" line and "No product". It
 * reads the period summary, not the product list, so it renders above the list
 * in every state the list can be in — a seller with no product list still sees
 * what sold. With no line in the period it is absent.
 */
function ByProduct({ summary, money }: { summary: UseSalesSummaryResult; money: SalesMoney }) {
  if (summary.loading) {
    return (
      <SalesCardLoading
        title="By product"
        description={BY_PRODUCT_DESCRIPTION}
        label="Loading sales by product"
        testId="sales-by-product-skeleton"
      />
    )
  }
  if (summary.failed || summary.data === null) {
    return (
      <Card hover={false} className="overflow-hidden">
        <Card.Header as="h2" title="By product" description={BY_PRODUCT_DESCRIPTION} />
        <div className="p-5" data-testid="sales-by-product-error">
          <EmptyState
            bare
            title="Sales by product could not load"
            body="Your payments are unchanged."
            action={
              <Button variant="ghost" size="sm" onClick={summary.refetch}>
                Try again
              </Button>
            }
          />
        </div>
      </Card>
    )
  }
  const lines = productLines(summary.data)
  if (lines.length === 0) return null
  return (
    <SalesBreakdownCard
      testId="sales-by-product"
      title="By product"
      description={BY_PRODUCT_DESCRIPTION}
      nameHeader="Product"
      countHeader="Sales"
      countNoun="sale"
      lines={lines}
      money={money}
    />
  )
}

/**
 * The Products tab (#4900, approved on #4894; seller-neutral copy and the 404
 * case by #4985): the product list Haven read from the seller's discovery
 * document, prices in exact USDC (a token surface), the network, how each
 * product sold in the page's period, and whether the seller still offers it.
 * Haven does not edit products; the owner changes them in the seller.
 *
 * Above the list, the By product card (#5137): what sold in the period, from
 * the summary read. That ONE read, unfiltered, feeds the card and the list's
 * sales column, so the two agree. It is live once the account has been paid
 * (as the Overview's is, #5012), so a new payment appears without a reload; in
 * first run there is no card and the read is not live. The Overview list's
 * filters stay in the URL across a tab switch and do nothing here.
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
  currency,
  chainId,
  byProduct = true,
  onOpenSetup,
}: {
  catalogue: UseMerchantCatalogueResult
  range: SalesDayRange
  currency: SalesCurrency
  /** The Sales account's chain: it decides whether USDC is the display currency itself. */
  chainId: number | null
  /**
   * False in first run and while the ever-paid read is loading. In first run the tab
   * is as it was before #5137: no By product card in any state (no skeleton,
   * no could-not-load card) and no live re-read.
   */
  byProduct?: boolean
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
      {byProduct ? <ByProduct summary={summary} money={money} /> : null}
      <ProductList catalogue={catalogue} range={range} summary={summary.data} onOpenSetup={onOpenSetup} />
    </div>
  )
}

/** The product list card in each of its states (unchanged by #5137; the tab above owns the wrapper and the summary read). */
function ProductList({
  catalogue,
  range,
  summary,
  onOpenSetup,
}: {
  catalogue: UseMerchantCatalogueResult
  range: SalesDayRange
  summary: SalesSummary | null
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

  if (loading && data === null) {
    return <SalesCardLoading title="Products" description={DESCRIPTION} label="Loading products" />
  }

  if (failed || data === null) {
    return (
      <EmptyState
        title="Products could not load"
        body="Your payments are unchanged."
        action={
          <Button variant="ghost" size="sm" onClick={catalogue.reload}>
            Try again
          </Button>
        }
      />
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
          <ProductsTable products={data.products} summary={summary} days={days} dimmed={view === 'mismatch'} />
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
      </Card>
    </>
  )
}

export default SalesProductsTab
