import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

/**
 * The Sales payments list's amounts (#5193): a row is a FEED, so the one
 * precision decision is asked PER VALUE — a row already on screen never
 * changes format when a later page brings a sub-cent one.
 */

import type { SalesMoney, SalesPayment } from '@/lib/sales'
import type { UseSalesPaymentsResult } from '@/hooks/useSalesPayments'
import { SalesPaymentsList } from '../SalesPaymentsList'

const MONEY: SalesMoney = { currency: 'USD', chainId: 8453, rates: { usd: 1, eur: null, sek: null } }

function payment(overrides: Partial<SalesPayment> & { tx_hash: string }): SalesPayment {
  return {
    block_time: '2026-11-17T14:05:00.000Z',
    kind: 'sale',
    amount_raw: '420000',
    product_id: 'chat',
    product_label: 'Chat completion',
    payer: { kind: 'wallet', name: null, address: '0x8f3a5e0b7c1d4a92e6f03b8d15c7a90e4b6d21c0' },
    several_payers: false,
    receipt_number: null,
    vat_treatment: null,
    held_by: 'account',
    ...overrides,
  } as SalesPayment
}

function list(payments: SalesPayment[]): UseSalesPaymentsResult {
  return {
    payments,
    hasMore: false,
    total: payments.length,
    usdcRates: { usd: 1, eur: null, sek: null },
    loading: false,
    loadingMore: false,
    failed: false,
    loadMore: vi.fn(),
    refetch: vi.fn(),
  }
}

function renderList(payments: SalesPayment[]) {
  return render(
    <SalesPaymentsList
      list={list(payments)}
      periodTotal={payments.length}
      revenueText={null}
      money={MONEY}
      merchantName="Sales"
      onOpenPayment={vi.fn()}
      controls={{
        state: { q: '', facets: {} },
        onChange: vi.fn(),
        searchEpoch: 0,
        bumpSearchEpoch: vi.fn(),
      }}
      facets={[]}
      filtered={false}
      onClearFilters={vi.fn()}
    />,
  )
}

describe('a payments-list row (#5193)', () => {
  it('reads a single payment by the one rule: 1.2345 USDC is +$1.2345', () => {
    renderList([payment({ tx_hash: '0x1', amount_raw: '1234500' })])
    expect(screen.getAllByText('+$1.2345').length).toBeGreaterThan(0)
  })

  it('reads a sub-cent payment with four decimals: 0.018 USDC is +$0.0180', () => {
    renderList([payment({ tx_hash: '0x2', amount_raw: '18000' })])
    expect(screen.getAllByText('+$0.0180').length).toBeGreaterThan(0)
  })

  it('keeps a whole-cent payment at two decimals: 0.42 USDC is +$0.42', () => {
    renderList([payment({ tx_hash: '0x3', amount_raw: '420000' })])
    expect(screen.getAllByText('+$0.42').length).toBeGreaterThan(0)
  })

  it('leaves the rows already on screen unchanged when a later page brings a sub-cent row', () => {
    const first = payment({ tx_hash: '0x4', amount_raw: '420000' })
    const { rerender } = renderList([first])
    expect(screen.getAllByText('+$0.42').length).toBeGreaterThan(0)

    // The next page arrives: the same row, plus a sub-cent one. A COLUMN rule
    // would re-format the first row to four decimals; a feed does not.
    rerender(
      <SalesPaymentsList
        list={list([
          first,
          payment({ tx_hash: '0x5', amount_raw: '18000', block_time: '2026-11-16T09:00:00.000Z' }),
        ])}
        periodTotal={2}
        revenueText={null}
        money={MONEY}
        merchantName="Sales"
        onOpenPayment={vi.fn()}
        controls={{
          state: { q: '', facets: {} },
          onChange: vi.fn(),
          searchEpoch: 0,
          bumpSearchEpoch: vi.fn(),
        }}
        facets={[]}
        filtered={false}
        onClearFilters={vi.fn()}
      />,
    )

    expect(screen.getAllByText('+$0.42').length).toBeGreaterThan(0)
    expect(screen.queryByText('+$0.4200')).toBeNull()
    expect(screen.getAllByText('+$0.0180').length).toBeGreaterThan(0)
  })
})
