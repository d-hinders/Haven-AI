import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Sales Payers tab (#5190): an unnamed payer row gets "Add to contacts",
 * which opens the SHARED contact dialog with the payer's full address filled
 * in and read-only. Saving re-reads the summary silently — the rows stay on
 * screen and the saved one changes to the name — and focus lands on that row's
 * name, because the button that opened the dialog is gone.
 *
 * The summary read and the contacts write are mocked at `api`, so the real
 * `useSalesSummary` and the real `useContacts` are what the suite exercises.
 */

const mockGet = vi.fn()
const mockPost = vi.fn()

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    get: (path: string) => mockGet(path),
    post: (path: string, body: unknown) => mockPost(path, body),
  },
}))

import { ApiRequestError } from '@/lib/api'
import type { SalesSummary } from '@/lib/sales'
import { SalesBreakdownCard } from '../SalesBreakdownCard'
import { payerLines, SalesPayersTab } from '../SalesPayersTab'

const RANGE = { from: '2026-10-19', to: '2026-11-17' }

/** The unnamed payer the owner can name. */
const WALLET = '0x9f8E7d6C5b4A39281706f5E4d3C2b1A098765432'
const CONTACT_ADDRESS = '0x2222222222222222222222222222222222222222'
const OWN_ADDRESS = '0x3333333333333333333333333333333333333333'

function summary(overrides: Partial<SalesSummary> = {}): SalesSummary {
  return {
    usdc_rates: { usd: 1, eur: null, sek: null },
    revenue_raw: '3000000',
    revenue_in_account_raw: '3000000',
    sales: 3,
    average_sale_raw: '1000000',
    without_product: { count: 0, amount_raw: '0' },
    own_moves: { count: 0, amount_raw: '0' },
    by_product: [],
    by_product_other: { products: 0, sales: 0, amount_raw: '0' },
    by_payer: [
      {
        payer: { kind: 'wallet', name: null, address: WALLET },
        payments: 1,
        amount_raw: '1000000',
        last_paid_at: '2026-11-10T10:00:00.000Z',
      },
      {
        payer: { kind: 'contact', name: 'Acme Services', address: CONTACT_ADDRESS },
        payments: 1,
        amount_raw: '1000000',
        last_paid_at: '2026-11-11T10:00:00.000Z',
      },
      {
        payer: { kind: 'own', name: 'My agent', address: OWN_ADDRESS },
        payments: 1,
        amount_raw: '1000000',
        last_paid_at: '2026-11-12T10:00:00.000Z',
      },
    ],
    by_payer_other: { payers: 2, payments: 2, amount_raw: '2000000' },
    unattributed: { payments: 1, amount_raw: '1000000' },
    received_in_stripe: { count: 0, amount_raw: '0' },
    by_day: [],
    ...overrides,
  }
}

/** The same period once the wallet payer has been saved as a contact. */
function namedSummary(): SalesSummary {
  const base = summary()
  return {
    ...base,
    by_payer: base.by_payer.map((entry) =>
      entry.payer.address === WALLET
        ? { ...entry, payer: { kind: 'contact' as const, name: 'Nordic Labs', address: WALLET } }
        : entry,
    ),
  }
}

const MONEY = { currency: 'USD' as const, chainId: 8453, rates: { usd: 1, eur: null, sek: null } }

/** The page's period value for `RANGE`: a custom range, so a link carries both days. */
const PERIOD = { from: RANGE.from, to: RANGE.to }

/** Serve the summary reads in order, and the contacts list the dialog's hook asks for. */
function serve(summaries: SalesSummary[]) {
  let read = 0
  mockGet.mockImplementation((path: string) => {
    if (path.startsWith('/merchant-sales/summary')) {
      const answer = summaries[Math.min(read, summaries.length - 1)]
      read += 1
      return Promise.resolve(answer)
    }
    if (path === '/contacts') return Promise.resolve({ contacts: [] })
    return Promise.reject(new Error(`unexpected GET ${path}`))
  })
  return () => read
}

async function renderTab() {
  render(
    <SalesPayersTab range={RANGE} period={PERIOD} currency="USD" chainId={8453} firstRun={false} onOpenSetup={vi.fn()} />,
  )
  await act(async () => {})
}

beforeEach(() => {
  mockGet.mockReset()
  mockPost.mockReset()
})

describe('the Payers tab action', () => {
  it('attaches "Add to contacts" to wallet lines only', () => {
    const lines = payerLines(summary(), MONEY, new Date('2026-11-13T00:00:00.000Z'), { onAddToContact: () => {} })
    const withAction = lines.filter((line) => line.action !== undefined)
    expect(withAction.map((line) => line.name)).toEqual(['Wallet'])
    // The folded lines and the named payers carry none.
    expect(lines.map((line) => line.name)).toEqual([
      'Wallet',
      'Acme Services',
      'My agent',
      'Other payers',
      'Several payers',
    ])
  })

  it('renders no action on a contact row, an own-account row, or the two folded lines', async () => {
    serve([summary()])
    await renderTab()

    // One wallet payer, and the card renders each line twice (the `lg` table
    // and the phone `Row` list), so exactly two buttons exist.
    expect(screen.getAllByRole('button', { name: /^Add to contacts/ })).toHaveLength(2)

    for (const name of ['Acme Services', 'My agent', 'Other payers', 'Several payers']) {
      for (const cell of screen.getAllByText(name)) {
        const row = cell.closest('tr')
        if (row) expect(within(row).queryByRole('button', { name: /^Add to contacts/ })).toBeNull()
      }
    }
  })

  it('opens the dialog with the full address read-only, saves, re-reads silently and focuses the name', async () => {
    // The re-read is held open so the test can look at the screen WHILE it is
    // in flight: that is where a `refetch` would have replaced the rows with
    // the skeleton, and where the silent re-read must not.
    let resolveReread!: (value: SalesSummary) => void
    let summaryReads = 0
    mockGet.mockImplementation((path: string) => {
      if (path.startsWith('/merchant-sales/summary')) {
        summaryReads += 1
        if (summaryReads === 1) return Promise.resolve(summary())
        return new Promise((resolve) => {
          resolveReread = resolve
        })
      }
      if (path === '/contacts') return Promise.resolve({ contacts: [] })
      return Promise.reject(new Error(`unexpected GET ${path}`))
    })
    let resolvePost!: (value: unknown) => void
    mockPost.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve
        }),
    )

    await renderTab()
    expect(summaryReads).toBe(1)

    fireEvent.click(screen.getAllByRole('button', { name: /^Add to contacts/ })[0])

    const dialog = screen.getByRole('dialog', { name: 'Add contact' })
    // The payer copy, not the Contacts page's.
    expect(
      within(dialog).getByText(
        'Save a name for this address. Haven shows the name wherever the address appears.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).queryByText(/recipient address/i)).toBeNull()

    const address = within(dialog).getByLabelText('Address') as HTMLInputElement
    // The FULL address, not the short one the row shows.
    expect(address.value).toBe(WALLET)
    expect(address.readOnly).toBe(true)
    // Focus starts in the name field, the only field left to fill.
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Contact name'))

    fireEvent.change(within(dialog).getByLabelText('Contact name'), { target: { value: 'Nordic Labs' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }))

    await act(async () => {
      resolvePost({ id: 'c1', name: 'Nordic Labs', address: WALLET, created_at: '' })
    })

    expect(mockPost).toHaveBeenCalledWith('/contacts', { name: 'Nordic Labs', address: WALLET })
    // The summary was read again — and the rows are still on screen while that
    // read is in flight, with no skeleton in their place.
    await waitFor(() => expect(summaryReads).toBe(2))
    expect(screen.queryByTestId('sales-payers-skeleton')).toBeNull()
    expect(screen.getAllByText('Wallet').length).toBeGreaterThan(0)

    await act(async () => {
      resolveReread(namedSummary())
    })

    // The row now reads the name the backend returned, and focus is on it.
    await waitFor(() => expect(screen.getAllByText('Nordic Labs').length).toBeGreaterThan(0))
    expect(screen.queryByTestId('sales-payers-skeleton')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Nordic Labs')
  })

  it('shows the dialog error on a 409 duplicate and leaves the row unchanged', async () => {
    const reads = serve([summary()])
    mockPost.mockRejectedValue(
      new ApiRequestError('This address is already saved as Acme Services.', 409),
    )

    await renderTab()

    fireEvent.click(screen.getAllByRole('button', { name: /^Add to contacts/ })[0])
    const dialog = screen.getByRole('dialog', { name: 'Add contact' })
    fireEvent.change(within(dialog).getByLabelText('Contact name'), { target: { value: 'Nordic Labs' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }))

    await waitFor(() =>
      expect(within(dialog).getByText('This address is already saved as Acme Services.')).toBeInTheDocument(),
    )
    // The dialog stays open and the row is untouched: no re-read happened.
    expect(screen.getByRole('dialog', { name: 'Add contact' })).toBeInTheDocument()
    expect(reads()).toBe(1)
    expect(screen.getAllByText('Wallet').length).toBeGreaterThan(0)
  })
})

describe('the breakdown card action column', () => {
  it('renders no action column when no line carries an action (Analytics By product)', () => {
    render(
      <SalesBreakdownCard
        testId="analytics-revenue-by-product"
        title="By product"
        description="What sold, ranked by revenue."
        nameHeader="Product"
        countHeader="Sales"
        countNoun="sale"
        lines={[{ key: 'chat', name: 'Chat completion', revenueRaw: '2160000', count: 12 }]}
        money={MONEY}
      />,
    )
    expect(screen.queryAllByTestId('breakdown-action-cell')).toHaveLength(0)
    expect(screen.queryByText('Actions')).toBeNull()
  })
})

/**
 * #5193: the Revenue column is decided ONCE for the whole column — four
 * decimals for every line when any line needs them, two otherwise — so the
 * decimal points line up down the table.
 */
describe('the Revenue column (#5193)', () => {
  function payerSummary(amounts: string[]): SalesSummary {
    return summary({
      by_payer: amounts.map((amount_raw, index) => ({
        payer: { kind: 'wallet' as const, name: null, address: `0x${String(index + 1).repeat(40)}` },
        payments: 1,
        amount_raw,
        last_paid_at: '2026-11-10T10:00:00.000Z',
      })),
      by_payer_other: { payers: 0, payments: 0, amount_raw: '0' },
      unattributed: { payments: 0, amount_raw: '0' },
    })
  }

  it('shows four decimals for every payer when one payer needs them', async () => {
    serve([payerSummary(['1560000', '65000', '5000'])])
    await renderTab()
    const card = await screen.findByTestId('sales-by-payer')
    for (const figure of ['$1.5600', '$0.0650', '$0.0050']) {
      expect(within(card).getAllByText(figure).length).toBeGreaterThan(0)
    }
  })

  it('shows two decimals for every payer when every payer is a whole cent', async () => {
    serve([payerSummary(['1560000', '30000'])])
    await renderTab()
    const card = await screen.findByTestId('sales-by-payer')
    for (const figure of ['$1.56', '$0.03']) {
      expect(within(card).getAllByText(figure).length).toBeGreaterThan(0)
    }
    expect(within(card).queryByText('$1.5600')).toBeNull()
  })
})

describe('the payer row link (#5189)', () => {
  const AT = new Date('2026-11-13T00:00:00.000Z')

  it('opens the Overview filtered to the payer, lowercased, with the page period', () => {
    const lines = payerLines(summary(), MONEY, AT, { period: PERIOD })
    const href = new Map(lines.map((line) => [line.name, line.href]))
    // The wallet's address is mixed case in the read; the Payer facet value is lowercased.
    expect(href.get('Wallet')).toBe(`/sales?payer=${WALLET.toLowerCase()}&from=${RANGE.from}&to=${RANGE.to}`)
    expect(href.get('Acme Services')).toBe(`/sales?payer=${CONTACT_ADDRESS}&from=${RANGE.from}&to=${RANGE.to}`)
    expect(href.get('My agent')).toBe(`/sales?payer=${OWN_ADDRESS}&from=${RANGE.from}&to=${RANGE.to}`)
  })

  it('writes the default period as no parameter and keeps a preset a preset', () => {
    const atDefault = payerLines(summary(), MONEY, AT, { period: { preset: '30d' } })
    expect(atDefault[0].href).toBe(`/sales?payer=${WALLET.toLowerCase()}`)
    const atPreset = payerLines(summary(), MONEY, AT, { period: { preset: '7d' } })
    expect(atPreset[0].href).toBe(`/sales?payer=${WALLET.toLowerCase()}&period=7d`)
  })

  it('links no folded line and no payer with no payments in the period', () => {
    const quiet = summary({
      by_payer: [
        { payer: { kind: 'wallet', name: null, address: WALLET }, payments: 0, amount_raw: '0', last_paid_at: '2026-11-10T10:00:00.000Z' },
      ],
    })
    const lines = payerLines(quiet, MONEY, AT, { period: PERIOD })
    expect(lines.map((line) => [line.name, line.href])).toEqual([
      ['Wallet', undefined],
      ['Other payers', undefined],
      ['Several payers', undefined],
    ])
  })

  it('renders the name as a link in both layouts, a tab stop with the standard focus ring', async () => {
    serve([summary()])
    await renderTab()

    // The card renders each line twice — the `lg` table and the phone row list.
    const links = screen.getAllByRole('link', { name: 'Acme Services' })
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link).toHaveAttribute('href', `/sales?payer=${CONTACT_ADDRESS}&from=${RANGE.from}&to=${RANGE.to}`)
      // Reachable by Tab: no `tabIndex={-1}`, and the shared focus ring.
      expect(link).not.toHaveAttribute('tabindex')
      expect(link.className).toContain('focus-visible:ring-2')
      expect(link.className).toContain('focus-visible:ring-brand/80')
    }
    // The folded lines have no filter value, so they are not links.
    for (const name of ['Other payers', 'Several payers']) {
      expect(screen.queryByRole('link', { name })).toBeNull()
    }
  })
})
