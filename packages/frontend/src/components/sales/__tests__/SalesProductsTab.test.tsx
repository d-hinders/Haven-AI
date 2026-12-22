import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Sales Products tab (#4900, epic #4885): the catalogue read, in every
 * state the read can be in. The page owns the one catalogue read, so the tab
 * is rendered with the hook's result as the page hands it over; the summary
 * read (what each product sold, the Revenue and Sales cells of the one table,
 * #5188) is mocked at `api.get`.
 */

const mockGet = vi.fn()

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: (path: string) => mockGet(path) },
}))

vi.mock('@/context/MerchantServicesContext', () => ({
  useMerchantServicesContext: () => ({
    merchantAccount: { id: 'a', account_address: '0x7Ac3E19b5D0F42c86e1A93b7f0D5c2E48b916Fd2', chain_id: 8453, name: 'Sales', created_at: '' },
  }),
}))

import type { UseMerchantCatalogueResult } from '@/hooks/useMerchantCatalogue'
import { RevenueSection } from '@/components/analytics/RevenueSection'
import { mismatchText, SalesProductsTab } from '../SalesProductsTab'
import type { SalesCatalogue } from '@/lib/sales'
import { productIdFromFacetValue } from '@/lib/sales'

const RANGE = { from: '2026-10-19', to: '2026-11-17' }

/** The page's period value for `RANGE`: a custom range, so a link carries both days. */
const PERIOD = { from: RANGE.from, to: RANGE.to }

function product(overrides: Partial<SalesCatalogue['products'][number]> = {}): SalesCatalogue['products'][number] {
  return {
    product_id: 'chat',
    name: 'Chat completion',
    description: null,
    route: 'POST /v1/chat',
    model: null,
    price_atomic: '18000',
    network: 'eip155:8453',
    output_token_cap: null,
    offered: true,
    removed_at: null,
    ...overrides,
  }
}

const OK: SalesCatalogue = {
  deployment_url: 'https://inference.example.com',
  last_read_at: new Date(Date.now() - 4 * 60_000).toISOString(),
  last_read_status: 'ok',
  last_read_detail: null,
  mismatch: false,
  mismatch_reason: null,
  document_name: 'Inference',
  document_operator_name: null,
  document_network: 'eip155:8453',
  document_pay_to: '0x7Ac3E19b5D0F42c86e1A93b7f0D5c2E48b916Fd2',
  document_updated: null,
  products: [
    product(),
    product({ product_id: 'embed', name: 'Embeddings', price_atomic: '100' }),
    product({ product_id: 'legacy', name: 'Legacy model', price_atomic: '1000000', offered: false, removed_at: '2026-11-01T00:00:00.000Z' }),
  ],
}

const SUMMARY = {
  revenue_raw: '0',
  sales: 0,
  average_sale_raw: '0',
  without_product: { count: 0, amount_raw: '0' },
  own_moves: { count: 0, amount_raw: '0' },
  by_product: [
    { product_id: 'chat', label: 'Chat completion', sales: 12, amount_raw: '216000' },
    { product_id: 'legacy', label: 'Legacy model', sales: 1, amount_raw: '1000000' },
  ],
  by_product_other: { products: 0, sales: 0, amount_raw: '0' },
  by_payer: [],
  by_payer_other: { payers: 0, payments: 0, amount_raw: '0' },
  unattributed: { payments: 0, amount_raw: '0' },
  by_day: [],
}

function catalogue(overrides: Partial<UseMerchantCatalogueResult> = {}): UseMerchantCatalogueResult {
  return {
    data: OK,
    loading: false,
    failed: false,
    reading: false,
    saving: false,
    reload: vi.fn(),
    readNow: vi.fn().mockResolvedValue({ ok: true }),
    saveDeployment: vi.fn(),
    ...overrides,
  }
}

/** Renders the tab and lets the summary read settle, so no state update lands outside the test. */
async function renderTab(value: UseMerchantCatalogueResult, onOpenSetup = vi.fn()) {
  render(<SalesProductsTab catalogue={value} range={RANGE} period={PERIOD} currency="USD" chainId={8453} onOpenSetup={onOpenSetup} />)
  await act(async () => {})
  return { onOpenSetup }
}

beforeEach(() => {
  mockGet.mockReset().mockResolvedValue(SUMMARY)
})

describe('the Products tab', () => {
  it('says there is no product list address yet, and goes to Setup', async () => {
    const { onOpenSetup } = await renderTab(
      catalogue({ data: { ...OK, deployment_url: null, last_read_at: null, last_read_status: 'never', products: [] } }),
    )
    expect(screen.getByText('No product list address yet')).toBeTruthy()
    expect(screen.getByText(/The product list is optional\./)).toBeTruthy()
    expect(screen.queryByTestId('sales-products-freshness')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Go to Setup' }))
    expect(onOpenSetup).toHaveBeenCalled()
  })

  it('lists the products read: exact USDC prices, network, sales in the period and status', async () => {
    await renderTab(catalogue())
    const table = await screen.findByTestId('sales-products-table')
    expect(within(table).getAllByText('Chat completion').length).toBeGreaterThan(0)
    // An exact price: the product list prints every decimal the atomic amount
    // has (0.018 USDC), where the ledger's rule stops at four ($0.0180).
    expect(within(table).getAllByText('0.018 USDC').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('0.0001 USDC').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('1.00 USDC').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('Base').length).toBeGreaterThan(0)
    // Sales in the period, from the summary's by-product lines; a product with none reads 0.
    await waitFor(() => expect(within(table).getAllByText('12').length).toBeGreaterThan(0))
    expect(within(table).getAllByText('0').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('Offered').length).toBe(2)
    expect(within(table).getAllByText('No longer offered').length).toBeGreaterThan(0)
    expect(screen.getByText('Sales, 30 days')).toBeTruthy()
    expect(mockGet).toHaveBeenCalledWith('/merchant-sales/summary?from=2026-10-19&to=2026-11-17')
  })

  it('shows the freshness line: where it was read from and how long ago', async () => {
    await renderTab(catalogue())
    const freshness = screen.getByTestId('sales-products-freshness')
    expect(freshness.textContent).toContain('Read from inference.example.com · 4m ago')
    expect(within(freshness).getByRole('button', { name: 'Read now' })).toBeTruthy()
  })

  it('warns on a mismatch, dims the list and says which address and network the seller named', async () => {
    await renderTab(
      catalogue({
        data: {
          ...OK,
          last_read_status: 'mismatch',
          mismatch: true,
          document_network: 'eip155:84532',
          document_pay_to: '0x12D9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae4Ab',
        },
      }),
    )
    const notice = screen.getByTestId('sales-products-mismatch')
    expect(notice.textContent).toContain('Your seller isn’t set up for this Sales account.')
    expect(notice.textContent).toContain('0x12D9…e4Ab on Base Sepolia, not to Sales on Base')
    expect(notice.textContent).toContain('Haven isn’t using the product list from that address until the two match.')
  })

  it('warns when the seller cannot be read: the last good list stays, and Haven retries every 15 minutes', async () => {
    await renderTab(catalogue({ data: { ...OK, last_read_status: 'unreachable' } }))
    const notice = screen.getByTestId('sales-products-unreachable')
    expect(notice.textContent).toContain('Haven couldn’t read your seller just now.')
    expect(notice.textContent).toContain('Haven tries again every 15 minutes.')
    expect(screen.getByTestId('sales-products-table')).toBeTruthy()
    expect(screen.getByTestId('sales-products-freshness').textContent).toContain('Last tried 4m ago · inference.example.com')
  })

  it('gives a 404 its own copy and Go to Setup, not the outage copy (#4985)', async () => {
    const { onOpenSetup } = await renderTab(
      catalogue({ data: { ...OK, last_read_status: 'unreachable', last_read_detail: 'http_status: HTTP 404' } }),
    )
    const notice = screen.getByTestId('sales-products-unreachable')
    expect(notice.textContent).toContain('Haven reached that address, but there is no product list at /.well-known/x402.')
    expect(notice.textContent).not.toContain('Haven couldn’t read your seller just now.')
    await userEvent.click(within(notice).getByRole('button', { name: 'Go to Setup' }))
    expect(onOpenSetup).toHaveBeenCalled()
  })

  it('gives a 410 the same no-product-list copy (#4985)', async () => {
    await renderTab(
      catalogue({ data: { ...OK, last_read_status: 'unreachable', last_read_detail: 'http_status: HTTP 410' } }),
    )
    const notice = screen.getByTestId('sales-products-unreachable')
    expect(notice.textContent).toContain('there is no product list at /.well-known/x402')
    expect(within(notice).getByRole('button', { name: 'Go to Setup' })).toBeTruthy()
  })

  it('keeps the outage copy for a 503 and a timeout, with no Go to Setup (#4985)', async () => {
    for (const detail of ['http_status: HTTP 503', 'timeout: the read timed out']) {
      const { unmount } = render(
        <SalesProductsTab
          catalogue={catalogue({ data: { ...OK, last_read_status: 'unreachable', last_read_detail: detail } })}
          range={RANGE} period={PERIOD}
          currency="USD"
          chainId={8453}
          onOpenSetup={vi.fn()}
        />,
      )
      await act(async () => {})
      const notice = screen.getByTestId('sales-products-unreachable')
      expect(notice.textContent).toContain('Haven couldn’t read your seller just now.')
      expect(notice.textContent).not.toContain('there is no product list')
      expect(within(notice).queryByRole('button', { name: 'Go to Setup' })).toBeNull()
      unmount()
    }
  })

  it('says a seller with no product list is not one Haven can use, and points to Setup', async () => {
    const { onOpenSetup } = await renderTab(catalogue({ data: { ...OK, last_read_status: 'malformed', products: [] } }))
    expect(screen.getByTestId('sales-products-malformed').textContent).toContain(
      'Haven found something at that address, but it isn’t a product list Haven can read.',
    )
    await userEvent.click(within(screen.getByTestId('sales-products-malformed')).getByRole('button', { name: 'Go to Setup' }))
    expect(onOpenSetup).toHaveBeenCalled()
  })

  it('says nothing has been read yet when an address is saved but no read has happened', async () => {
    await renderTab(catalogue({ data: { ...OK, last_read_at: null, last_read_status: 'never', products: [] } }))
    expect(screen.getByText('No products read yet')).toBeTruthy()
    expect(screen.getByTestId('sales-products-freshness').textContent).toContain('Not read yet from inference.example.com')
  })

  it('reads now: asks the read, shows Reading… while it runs, and shows a failed read under the header', async () => {
    let finish: (value: { ok: false; message: string }) => void = () => {}
    const readNow = vi.fn(() => new Promise<{ ok: false; message: string }>((resolve) => (finish = resolve)))
    const { rerender } = render(
      <SalesProductsTab catalogue={catalogue({ readNow })} range={RANGE} period={PERIOD} currency="USD" chainId={8453} onOpenSetup={vi.fn()} />,
    )
    await act(async () => {})
    await userEvent.click(screen.getByRole('button', { name: 'Read now' }))
    expect(readNow).toHaveBeenCalledTimes(1)
    rerender(<SalesProductsTab catalogue={catalogue({ readNow, reading: true })} range={RANGE} period={PERIOD} currency="USD" chainId={8453} onOpenSetup={vi.fn()} />)
    expect((screen.getByRole('button', { name: 'Reading…' }) as HTMLButtonElement).disabled).toBe(true)
    finish({ ok: false, message: 'Save the address of your kit deployment first' })
    expect((await screen.findByTestId('sales-products-read-error')).textContent).toContain('Save the address of your kit')
  })

  it('shows loading, then an error with a retry', async () => {
    const reload = vi.fn()
    const { unmount } = render(
      <SalesProductsTab catalogue={catalogue({ data: null, loading: true })} range={RANGE} period={PERIOD} currency="USD" chainId={8453} onOpenSetup={vi.fn()} />,
    )
    expect(screen.getByRole('status', { name: 'Loading products' })).toBeTruthy()
    await act(async () => {})
    unmount()
    await renderTab(catalogue({ data: null, failed: true, reload }))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reload).toHaveBeenCalled()
  })
})

describe('the one Products table with Revenue (#5188)', () => {
  const NONE = { ...OK, deployment_url: null, last_read_at: null, last_read_status: 'never' as const, products: [] }
  const NO_LIST_STATES: Array<[string, UseMerchantCatalogueResult, () => HTMLElement]> = [
    ['loading', catalogue({ data: null, loading: true }), () => screen.getByRole('status', { name: 'Loading products' })],
    ['could not load', catalogue({ data: null, failed: true }), () => screen.getByText('Products could not load')],
    ['no product list address', catalogue({ data: NONE }), () => screen.getByTestId('sales-products-none')],
    ['no products', catalogue({ data: { ...OK, products: [] } }), () => screen.getByTestId('sales-products-empty')],
  ]

  /** The desktop rows' cells, as text, in row order. */
  const cells = () =>
    screen
      .getAllByTestId(/^sales-products-row-/)
      .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent ?? ''))
  const headers = () => within(screen.getByTestId('sales-products-table')).getAllByRole('columnheader').map((h) => h.textContent)

  it('carries Revenue and Sales beside the list, ranked by revenue, and no By product card', async () => {
    await renderTab(catalogue())
    await screen.findByTestId('sales-products-table')
    expect(headers()).toEqual(['Product', 'Price', 'Network', 'Revenue', 'Sales, 30 days', 'Status'])
    // Legacy ($1.00) outsells Chat ($0.22), so it leads; Embeddings, with no sales, is last.
    const rows = cells()
    expect(rows.map((row) => row[0])).toEqual(['Legacy modellegacy', 'Chat completionchat', 'Embeddingsembed'])
    // #5193: the Revenue column is decided ONCE — 0.216 needs four decimals, so
    // every row in the column shows four, the whole-cent ones included.
    expect(rows[0]).toEqual(['Legacy modellegacy', '1.00 USDC', 'Base', '$1.0000', '1', 'No longer offered'])
    expect(rows[1][3]).toBe('$0.2160')
    expect(rows[1][4]).toBe('12')
    expect(rows[2].slice(3)).toEqual(['$0.0000', '0', 'Offered'])
    expect(screen.queryByText('By product')).toBeNull()
    // One summary read feeds the whole table, unfiltered.
    expect(mockGet.mock.calls.map((c) => String(c[0]))).toEqual(['/merchant-sales/summary?from=2026-10-19&to=2026-11-17'])
  })

  it.each(NO_LIST_STATES)('renders what sold from the summary alone, as Product | Revenue | Sales, when the list is: %s', async (_name, value, list) => {
    await renderTab(value)
    const table = await screen.findByTestId('sales-products-table')
    expect(headers()).toEqual(['Product', 'Revenue', 'Sales, 30 days'])
    const rows = cells()
    expect(rows).toEqual([
      ['Legacy modellegacy', '$1.0000', '1'],
      ['Chat completionchat', '$0.2160', '12'],
    ])
    for (const header of ['Price', 'Network', 'Status']) {
      expect(within(table).queryByRole('columnheader', { name: header })).toBeNull()
    }
    // Under the existing empty state or notice, not above it.
    expect(list().compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows no sold-only table when nothing sold and there is no list', async () => {
    mockGet.mockResolvedValue({ ...SUMMARY, by_product: [] })
    await renderTab(catalogue({ data: NONE }))
    expect(screen.getByTestId('sales-products-none')).toBeTruthy()
    expect(screen.queryByTestId('sales-products-table')).toBeNull()
  })

  it.each([
    ['loading', catalogue({ data: null, loading: true })],
    ['could not load', catalogue({ data: null, failed: true })],
  ])('shows no empty Sales by product card when nothing sold and the list is: %s', async (_name, value) => {
    mockGet.mockResolvedValue({ ...SUMMARY, by_product: [] })
    await renderTab(value)
    expect(screen.queryByTestId('sales-products-sold-only')).toBeNull()
    expect(screen.queryByText('Sales by product')).toBeNull()
  })

  /** The phone rows' text, by row kind, in row order. */
  const phoneRows = () =>
    screen.getAllByTestId(/^sales-products-phone-row-/).map((row) => [row.getAttribute('data-testid'), row.textContent ?? ''] as const)

  it('on a phone: revenue trails the row, the count leads the detail line, and the id comes last', async () => {
    mockGet.mockResolvedValue({
      ...SUMMARY,
      by_product: [
        { product_id: 'ghost', label: 'Ghost product', sales: 5, amount_raw: '500000' },
        { product_id: 'chat', label: 'Chat completion', sales: 2, amount_raw: '216000' },
      ],
      without_product: { count: 1, amount_raw: '1000000' },
    })
    await renderTab(catalogue({ data: { ...OK, products: OK.products.slice(0, 1) } }))
    await screen.findByTestId('sales-products-table')
    const rows = phoneRows()
    expect(rows.map(([kind]) => kind)).toEqual([
      'sales-products-phone-row-unlisted',
      'sales-products-phone-row-listed',
      'sales-products-phone-row-none',
    ])
    // Listed: count, exact price, network, then the id; the trailing figure is the revenue, not the price.
    expect(rows[1][1]).toContain('2 sales · 0.018 USDC · Base · chat')
    expect(rows[1][1]).toContain('$0.2160')
    // Sold but never listed: the third status, beside a real list.
    expect(rows[0][1]).toContain('5 sales · ghost')
    expect(rows[0][1]).toContain('$0.5000')
    expect(rows[0][1]).toContain('Not in your list')
    // No product counts payments, not sales.
    expect(rows[2][1]).toContain('1 payment · Paid, but your seller sent no sale record')
    expect(rows[2][1]).not.toContain('sale ·')
    expect(rows[2][1]).not.toContain('sales')
  })

  it('keeps every money figure and numeric header on one line (#4400)', async () => {
    await renderTab(catalogue())
    const table = await screen.findByTestId('sales-products-table')
    for (const name of ['Price', 'Revenue', 'Sales, 30 days']) {
      expect(within(table).getByRole('columnheader', { name }).querySelector('.whitespace-nowrap')).not.toBeNull()
    }
    const first = within(table).getAllByRole('row')[1]
    // Price, Revenue and Sales: cells 2, 4 and 5 of a listed row.
    const tds = Array.from(first.querySelectorAll('td'))
    for (const index of [1, 3, 4]) expect(tds[index].querySelector('.whitespace-nowrap')).not.toBeNull()
  })

  it('on a phone: the No product revenue is muted, as on the desktop table', async () => {
    mockGet.mockResolvedValue({ ...SUMMARY, without_product: { count: 1, amount_raw: '1000000' } })
    await renderTab(catalogue())
    await screen.findByTestId('sales-products-table')
    const none = screen.getByTestId('sales-products-phone-row-none')
    const figure = Array.from(none.querySelectorAll('span.v2-tabular')).find((span) => span.textContent === '$1.0000')
    expect(figure?.className).toContain('text-[var(--v2-ink-3)]')
    expect(figure?.className).not.toContain('font-medium')
  })

  it('on a phone with no list: no status badge on a sold row', async () => {
    await renderTab(catalogue({ data: NONE }))
    await screen.findByTestId('sales-products-table')
    const rows = phoneRows()
    expect(rows.length).toBeGreaterThan(0)
    for (const [, text] of rows) expect(text).not.toContain('Not in your list')
  })

  it('orders listed sales, unlisted sales, the product folded into Other, then Other and No product last (a to e)', async () => {
    mockGet.mockResolvedValue({
      ...SUMMARY,
      by_product: [
        { product_id: 'ghost', label: 'Ghost product', sales: 5, amount_raw: '500000' },
        { product_id: 'chat', label: 'Chat completion', sales: 2, amount_raw: '216000' },
      ],
      by_product_other: { products: 1, sales: 3, amount_raw: '90000' },
      without_product: { count: 1, amount_raw: '1000000' },
    })
    // The list: chat sold (a), embed is folded into Other, the rest of the list has no row to sell.
    await renderTab(catalogue({ data: { ...OK, products: OK.products.slice(0, 2) } }))
    await screen.findByTestId('sales-products-table')
    const rows = cells()
    expect(rows.map((row) => row[0])).toEqual([
      'Ghost productghost',
      'Chat completionchat',
      'Embeddingsembed',
      'Other1 product',
      'No productPaid, but your seller sent no sale record',
    ])
    // (c) a product the list never held: Price, Network "—", and the third Sales status.
    expect(rows[0]).toEqual(['Ghost productghost', '—', '—', '$0.5000', '5', 'Not in your list'])
    // (b) folded into Other: no answer of its own, so "—" in Revenue and Sales.
    expect(rows[2].slice(3, 5)).toEqual(['—', '—'])
    // (d) and (e): last, muted, and "—" in Price, Network and Status.
    const tail = screen.getAllByTestId(/^sales-products-row-(other|none)$/)
    expect(tail.map((row) => row.getAttribute('data-testid'))).toEqual(['sales-products-row-other', 'sales-products-row-none'])
    expect(rows[3]).toEqual(['Other1 product', '—', '—', '$0.0900', '3', '—'])
    expect(rows[4].slice(1)).toEqual(['—', '—', '$1.0000', '1', '—'])
    // The tab's count is the seller's list, which the page owns; these rows do not add to it.
    expect(rows).toHaveLength(5)
  })

  it('puts listed products with no sales last, in the list order', async () => {
    mockGet.mockResolvedValue({ ...SUMMARY, by_product: [{ product_id: 'legacy', label: 'Legacy model', sales: 1, amount_raw: '1000000' }] })
    await renderTab(
      catalogue({
        data: { ...OK, products: [product({ product_id: 'zeta', name: 'Zeta' }), product({ product_id: 'legacy', name: 'Legacy model' }), product({ product_id: 'alpha', name: 'Alpha' })] },
      }),
    )
    await screen.findByTestId('sales-products-table')
    expect(cells().map((row) => row[0])).toEqual(['Legacy modellegacy', 'Zetazeta', 'Alphaalpha'])
  })

  it('compares revenue as integers, not floats: two sums a float cannot tell apart still rank', async () => {
    mockGet.mockResolvedValue({
      ...SUMMARY,
      by_product: [
        { product_id: 'chat', label: 'Chat completion', sales: 1, amount_raw: '9007199254740992' },
        { product_id: 'embed', label: 'Embeddings', sales: 1, amount_raw: '9007199254740993' },
      ],
    })
    await renderTab(catalogue({ data: { ...OK, products: OK.products.slice(0, 2) } }))
    await screen.findByTestId('sales-products-table')
    expect(cells().map((row) => row[0])).toEqual(['Embeddingsembed', 'Chat completionchat'])
  })

  it('reads a sum with a sub-cent part with 4 decimals in the Revenue cell (#5088)', async () => {
    mockGet.mockResolvedValue({ ...SUMMARY, by_product: [{ product_id: 'chat', label: 'Chat completion', sales: 2, amount_raw: '13500' }] })
    await renderTab(catalogue())
    await screen.findByTestId('sales-products-table')
    expect(cells()[0][3]).toBe('$0.0135')
  })

  it('shows skeleton rows while the period loads, as many as the list has products, and ranks the rows when it answers', async () => {
    let answer: (value: unknown) => void = () => {}
    mockGet.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    // Two products: not the fallback count (3), so the count is the list's.
    await renderTab(catalogue({ data: { ...OK, products: OK.products.slice(1) } }))
    const loading = screen.getByRole('status', { name: 'Loading sales by product' })
    expect(within(loading).getAllByTestId('sales-products-skeleton-row')).toHaveLength(2)
    // Nothing is rendered in the list's own order first.
    expect(screen.queryAllByTestId(/^sales-products-row-/)).toHaveLength(0)
    expect(screen.queryByText('Embeddings')).toBeNull()
    await act(async () => answer(SUMMARY))
    expect(screen.queryByRole('status', { name: 'Loading sales by product' })).toBeNull()
    expect(screen.queryAllByTestId('sales-products-skeleton-row')).toHaveLength(0)
    expect(cells().map((row) => row[0])[0]).toBe('Legacy modellegacy')
  })

  it('keeps the list in its own order with "—" and a notice when the period could not load, and Try again re-reads', async () => {
    mockGet.mockReset().mockRejectedValueOnce(new Error('down')).mockResolvedValue(SUMMARY)
    await renderTab(catalogue())
    const notice = await screen.findByTestId('sales-products-summary-failed')
    // Beside a list the notice names what is missing on screen: the two columns.
    expect(notice.textContent).toContain('Revenue and sales could not load.')
    expect(notice.compareDocumentPosition(screen.getByTestId('sales-products-table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const rows = cells()
    expect(rows.map((row) => row[0])).toEqual(['Chat completionchat', 'Embeddingsembed', 'Legacy modellegacy'])
    for (const row of rows) expect(row.slice(3, 5)).toEqual(['—', '—'])
    // On a phone a row with no answer leads with a plain dash, never "— sales".
    const phone = screen.getAllByTestId(/^sales-products-phone-row-/).map((row) => row.textContent ?? '')
    expect(phone[0]).toContain('— · 0.018 USDC · Base · chat')
    for (const text of phone) expect(text).not.toContain('— sale')
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByTestId('sales-products-summary-failed')).toBeNull())
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(cells().map((row) => row[0])[0]).toBe('Legacy modellegacy')
  })

  it('says a failed period read with no list is a notice, not a table', async () => {
    mockGet.mockReset().mockRejectedValue(new Error('down'))
    await renderTab(catalogue({ data: NONE }))
    const notice = await screen.findByTestId('sales-products-summary-failed')
    // With no list there are no columns to name: the notice says what the card would have shown.
    expect(notice.textContent).toContain('Sales by product could not load.')
    expect(screen.queryByTestId('sales-products-table')).toBeNull()
  })

  it('keeps the product list warning first on the tab, above the table', async () => {
    await renderTab(catalogue({ data: { ...OK, last_read_status: 'unreachable' } }))
    const table = await screen.findByTestId('sales-products-table')
    const notice = screen.getByTestId('sales-products-unreachable')
    expect(notice.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(notice.textContent).toContain('The product list is from the last good read, and sales keep counting.')
    expect(notice.textContent).not.toContain('This list')
  })

  it('shows no product-list warning when the list read failed, even with an earlier answer in hand (#5187)', async () => {
    // A failed read keeps the last data; that data's warning is not this read's.
    await renderTab(catalogue({ data: { ...OK, last_read_status: 'unreachable' }, failed: true }))
    expect(screen.getByText('Products could not load')).toBeTruthy()
    expect(screen.queryByTestId('sales-products-unreachable')).toBeNull()
    expect(screen.queryByText(/The product list is from the last good read/)).toBeNull()
  })

  it('reads in the display currency from the summary rate', async () => {
    mockGet.mockResolvedValue({ ...SUMMARY, usdc_rates: { usd: 0.5, eur: 0.92, sek: 10 } })
    render(<SalesProductsTab catalogue={catalogue()} range={RANGE} period={PERIOD} currency="SEK" chainId={8453} onOpenSetup={vi.fn()} />)
    const table = await screen.findByTestId('sales-products-table')
    const fmt = (v: number) => new Intl.NumberFormat('sv-SE', { style: 'currency', currency: 'SEK' }).format(v)
    await waitFor(() => expect(table.textContent).toContain(fmt(10)))
    expect(table.textContent).not.toContain('≈')
  })

  it('leaves first run as it was: no Revenue column, no sold-only rows, no skeleton, no notice', async () => {
    mockGet.mockReset().mockResolvedValue({
      ...SUMMARY,
      by_product: [...SUMMARY.by_product, { product_id: 'ghost', label: 'Ghost product', sales: 5, amount_raw: '500000' }],
    })
    render(
      <SalesProductsTab catalogue={catalogue()} range={RANGE} period={PERIOD} currency="USD" chainId={8453} byProduct={false} onOpenSetup={vi.fn()} />,
    )
    expect(screen.queryByRole('status', { name: 'Loading sales by product' })).toBeNull()
    await act(async () => {})
    expect(headers()).toEqual(['Product', 'Price', 'Network', 'Sales, 30 days', 'Status'])
    // The list in its own order, a product the list never held not among them.
    expect(cells().map((row) => row[0])).toEqual(['Chat completionchat', 'Embeddingsembed', 'Legacy modellegacy'])
    expect(screen.queryByText('Ghost product')).toBeNull()
    expect(screen.queryByTestId('sales-products-summary-failed')).toBeNull()
    // The phone line keeps its first-run order (id, then count) and the price trails.
    const phone = screen.getAllByTestId(/^sales-products-phone-row-/).map((row) => row.textContent ?? '')
    expect(phone[0]).toContain('chat · 12 sales')
    expect(phone[0]).toContain('0.018 USDC')
    expect(phone[0]).not.toContain('$')
  })

  it('shows nothing sold in first run when the list is absent, and no notice when the read fails', async () => {
    mockGet.mockReset().mockRejectedValue(new Error('down'))
    render(<SalesProductsTab catalogue={catalogue({ data: NONE })} range={RANGE} period={PERIOD} currency="USD" chainId={8453} byProduct={false} onOpenSetup={vi.fn()} />)
    await act(async () => {})
    expect(screen.getByTestId('sales-products-none')).toBeTruthy()
    expect(screen.queryByTestId('sales-products-table')).toBeNull()
    expect(screen.queryByTestId('sales-products-summary-failed')).toBeNull()
  })

  it('agrees with Analytics’ By product card on the revenue text and count of every line, from one summary', async () => {
    const summary = {
      ...SUMMARY,
      by_product: [
        { product_id: 'chat', label: 'Chat completion', sales: 2, amount_raw: '13500' },
        { product_id: 'embed', label: 'Embeddings', sales: 3, amount_raw: '840000' },
      ],
      by_product_other: { products: 2, sales: 4, amount_raw: '100000' },
      without_product: { count: 1, amount_raw: '1000000' },
    }
    mockGet.mockResolvedValue(summary)
    render(
      <>
        <SalesProductsTab catalogue={catalogue({ data: { ...OK, products: OK.products.slice(0, 2) } })} range={RANGE} period={PERIOD} currency="USD" chainId={8453} onOpenSetup={vi.fn()} />
        <RevenueSection range={RANGE} currency="USD" chainId={8453} />
      </>,
    )
    const analytics = await screen.findByTestId('analytics-revenue-by-product')
    await screen.findAllByTestId(/^sales-products-row-/)
    const byName = (rows: HTMLElement[], revenueAt: number, countAt: number) =>
      new Map(rows.map((row) => {
        const tds = within(row).getAllByRole('cell')
        return [(within(tds[0]).getAllByText(/./)[0].textContent ?? '').trim(), [tds[revenueAt].textContent, tds[countAt].textContent]] as const
      }))
    const theirs = byName(within(analytics).getAllByRole('row').slice(1), 1, 2)
    const ours = byName(screen.getAllByTestId(/^sales-products-row-/), 3, 4)
    expect(theirs.size).toBe(4)
    for (const [name, figures] of theirs) expect(ours.get(name), name).toEqual(figures)
    expect(ours.get('Chat completion')?.[0]).toBe('$0.0135')
  })
})

describe('mismatchText', () => {
  it('falls back to a general sentence when the kit named no address or network', async () => {
    const text = mismatchText({ ...OK, document_pay_to: null, document_network: null }, { name: 'Sales', chain_id: 8453 })
    expect(text).toContain('names a different receiving address or network')
    expect(text).not.toContain('0x')
  })
})

describe('the product row link (#5189)', () => {
  it('opens the Overview filtered to the product, with the page period', async () => {
    await renderTab(catalogue())
    // The table renders each row twice — the `lg` table and the phone row list.
    const links = screen.getAllByRole('link', { name: 'Chat completion' })
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link).toHaveAttribute('href', `/sales?product=chat&from=${RANGE.from}&to=${RANGE.to}`)
      // Reachable by Tab: no `tabIndex={-1}`, and the shared focus ring.
      expect(link).not.toHaveAttribute('tabindex')
      expect(link.className).toContain('focus-visible:ring-2')
      expect(link.className).toContain('focus-visible:ring-brand/80')
    }
    // A listed product with no sales in the period has no payments to open.
    expect(screen.queryByRole('link', { name: 'Embeddings' })).toBeNull()
  })

  it('writes the default period as no parameter and keeps a preset a preset', async () => {
    render(<SalesProductsTab catalogue={catalogue()} range={RANGE} period={{ preset: '30d' }} currency="USD" chainId={8453} onOpenSetup={vi.fn()} />)
    await act(async () => {})
    expect(screen.getAllByRole('link', { name: 'Chat completion' })[0]).toHaveAttribute('href', '/sales?product=chat')
    cleanup()
    render(<SalesProductsTab catalogue={catalogue()} range={RANGE} period={{ preset: '7d' }} currency="USD" chainId={8453} onOpenSetup={vi.fn()} />)
    await act(async () => {})
    expect(screen.getAllByRole('link', { name: 'Chat completion' })[0]).toHaveAttribute('href', '/sales?product=chat&period=7d')
  })

  it('escapes a product id the facet codec could not carry, and it round-trips back to the id', async () => {
    const id = 'chat,streaming'
    mockGet.mockResolvedValue({
      ...SUMMARY,
      by_product: [{ product_id: id, label: 'Chat streaming', sales: 1, amount_raw: '18000' }],
    })
    await renderTab(catalogue({ data: { ...OK, products: [product({ product_id: id, name: 'Chat streaming' })] } }))
    const link = screen.getAllByRole('link', { name: 'Chat streaming' })[0]
    // The codec joins facet values with commas, so the id is written as `~` plus
    // its percent-encoding — which URLSearchParams encodes once more (`~` → `%7E`).
    expect(link).toHaveAttribute('href', `/sales?product=%7Echat%252Cstreaming&from=${RANGE.from}&to=${RANGE.to}`)
    const value = new URLSearchParams(link.getAttribute('href')!.split('?')[1]).get('product')!
    expect(productIdFromFacetValue(value)).toBe(id)
  })

  it('opens the Recorded facet for "No product", and links neither "Other" nor a product with no sales', async () => {
    mockGet.mockResolvedValue({
      ...SUMMARY,
      by_product: [{ product_id: 'chat', label: 'Chat completion', sales: 12, amount_raw: '216000' }],
      by_product_other: { products: 1, sales: 2, amount_raw: '200' },
      without_product: { count: 3, amount_raw: '300' },
    })
    await renderTab(catalogue())
    const noProduct = screen.getAllByRole('link', { name: 'No product' })
    expect(noProduct).toHaveLength(2)
    for (const link of noProduct) {
      expect(link).toHaveAttribute('href', `/sales?recorded=no_product&from=${RANGE.from}&to=${RANGE.to}`)
    }
    // "Other" folds several products into one line: no filter value.
    expect(screen.queryByRole('link', { name: 'Other' })).toBeNull()
    // "Embeddings" sold nothing in the period, so its row is not a link.
    expect(screen.queryByRole('link', { name: 'Embeddings' })).toBeNull()
  })

  it('leaves Analytics’ By product card unlinked', async () => {
    // A period with sales, so the card renders at all (an empty period shows the
    // empty state instead).
    mockGet.mockResolvedValue({
      ...SUMMARY,
      sales: 2,
      by_product: [{ product_id: 'chat', label: 'Chat completion', sales: 2, amount_raw: '216000' }],
    })
    render(<RevenueSection range={RANGE} currency="USD" chainId={8453} />)
    const card = await screen.findByTestId('analytics-revenue-by-product')
    expect(within(card).queryAllByRole('link')).toHaveLength(0)
  })
})
