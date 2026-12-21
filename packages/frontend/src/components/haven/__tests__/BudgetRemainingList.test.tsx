import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BudgetRemainingList } from '@/components/haven/BudgetRemainingList'
import type { DashboardBudgetRemainingEntry } from '@/components/haven/BudgetRemainingList'

/**
 * The unknown-state contract (#3804): an entry whose read did not come from
 * the chain must not read as a fact. The pre-#3804 wire shapes would render
 * either "0 … left" (analytics' `used_atomic: "0"`) or "<budget> … left"
 * (`?include=remaining`'s full-budget fallback) — both state a number the
 * chain never gave us, and a meter needs a measurement, which unknown isn't.
 */

const KNOWN: DashboardBudgetRemainingEntry = {
  agent_id: '4f9a1c2e-7b3d-4a10-9c55-2f8e6d0b1a34',
  chain_id: 84532,
  delegation_hash: `0x${'a'.repeat(64)}`,
  token_address: '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
  token_symbol: 'USDC',
  token_decimals: 6,
  budget_atomic: '3000000',
  read_at: '2026-10-09T13:00:00.000Z',
  period_end: '2026-10-10T00:00:00.000Z',
  remaining_atomic: '1500000',
  remaining_from_chain: true,
  used_atomic: '1500000',
  sub_budget_spend: [],
}

const UNKNOWN: DashboardBudgetRemainingEntry = {
  ...KNOWN,
  delegation_hash: `0x${'b'.repeat(64)}`,
  read_at: null,
  remaining_from_chain: false,
  remaining_atomic: null,
  used_atomic: null,
}

describe('BudgetRemainingList', () => {
  it('renders a known read with the remaining amount and a meter', () => {
    render(<BudgetRemainingList budgets={[KNOWN]} />)
    expect(screen.getByText('1.50 USDC left')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'USDC budget used' })).toBeInTheDocument()
  })

  it('UNKNOWN: neither "0 … left", nor "<budget> … left", nor a meter renders', () => {
    render(<BudgetRemainingList budgets={[UNKNOWN]} />)

    // Not "0 … left" (the analytics fallback)…
    expect(screen.queryByText('0.00 USDC left')).not.toBeInTheDocument()
    // …and not the full budget either (the ?include=remaining fallback).
    expect(screen.queryByText('3.00 USDC left')).not.toBeInTheDocument()
    // No meter — unknown is not a measurement.
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    // The unavailability is stated instead.
    expect(screen.getByText('Remaining unavailable')).toBeInTheDocument()
  })

  it('mixed rows keep the known amounts beside the unknown one', () => {
    render(<BudgetRemainingList budgets={[KNOWN, UNKNOWN]} />)
    expect(screen.getByText('1.50 USDC left')).toBeInTheDocument()
    expect(screen.getByText('Remaining unavailable')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('sub-budget spend renders as a floor caption, not as the main figure', () => {
    render(
      <BudgetRemainingList
        budgets={[
          {
            ...KNOWN,
            sub_budget_spend: [{ agent_id: '33333333-3333-4333-8333-333333333333', spent_atomic: '250000' }],
          },
        ]}
      />,
    )
    expect(screen.getByText('At least 0.25 USDC spent through sub-budgets this period')).toBeInTheDocument()
    // The main figure is unchanged by the attribution.
    expect(screen.getByText('1.50 USDC left')).toBeInTheDocument()
  })

  it('an empty budget set renders the empty state', () => {
    render(<BudgetRemainingList budgets={[]} />)
    expect(screen.getByText('No budgets yet.')).toBeInTheDocument()
  })

  // #5195 step 1b: what is left and the budget round down, the used figure
  // rounds up and is capped at the budget beside it, the sub-budget floor
  // rounds down. Every figure is padded to two decimals, or printed at four.
  describe('figures at two decimals or four (#5195 step 1b)', () => {
    const caption = () => screen.getByRole('progressbar', { name: 'USDC budget used' }).parentElement?.textContent ?? ''

    it('pads whole and one-decimal amounts', () => {
      render(
        <BudgetRemainingList
          budgets={[{ ...KNOWN, budget_atomic: '250000000', remaining_atomic: '187500000', used_atomic: '62500000' }]}
        />,
      )
      expect(screen.getByText('187.50 USDC left')).toBeInTheDocument()
      expect(screen.getByText('62.50 of 250.00 USDC used this period')).toBeInTheDocument()
    })

    it('from the same amount: left rounds DOWN, used rounds UP', () => {
      render(
        <BudgetRemainingList
          budgets={[{ ...KNOWN, budget_atomic: '5000000', remaining_atomic: '1234567', used_atomic: '1234567' }]}
        />,
      )
      expect(screen.getByText('1.2345 USDC left')).toBeInTheDocument()
      expect(screen.getByText('1.2346 of 5.00 USDC used this period')).toBeInTheDocument()
    })

    it('a four-decimal budget rounds down, and a used amount equal to it is capped at what the budget prints', () => {
      render(
        <BudgetRemainingList
          budgets={[{ ...KNOWN, budget_atomic: '1239999', remaining_atomic: '0', used_atomic: '1239999' }]}
        />,
      )
      expect(screen.getByText('1.2399 of 1.2399 USDC used this period')).toBeInTheDocument()
      expect(caption()).not.toContain('1.24 of')
      expect(screen.getByText('0.00 USDC left')).toBeInTheDocument()
    })

    it('a remaining amount under the fourth decimal reads the floor string, a used one 0.0001', () => {
      render(
        <BudgetRemainingList
          budgets={[{ ...KNOWN, budget_atomic: '3000000', remaining_atomic: '50', used_atomic: '50' }]}
        />,
      )
      expect(screen.getByText('<0.0001 USDC left')).toBeInTheDocument()
      expect(screen.getByText('0.0001 of 3.00 USDC used this period')).toBeInTheDocument()
    })

    it('"At least X spent" rounds DOWN so it stays true, and reads the floor string when it rounds to nothing', () => {
      const spend = (atomics: string[]) =>
        atomics.map((spent_atomic, i) => ({ agent_id: `3333333${i}-3333-4333-8333-333333333333`, spent_atomic }))
      const { unmount } = render(
        <BudgetRemainingList budgets={[{ ...KNOWN, sub_budget_spend: spend(['1239999']) }]} />,
      )
      expect(screen.getByText('At least 1.2399 USDC spent through sub-budgets this period')).toBeInTheDocument()
      unmount()
      const second = render(
        <BudgetRemainingList budgets={[{ ...KNOWN, sub_budget_spend: spend(['40', '50']) }]} />,
      )
      expect(screen.getByText('At least <0.0001 USDC spent through sub-budgets this period')).toBeInTheDocument()
      second.unmount()
      render(<BudgetRemainingList budgets={[{ ...KNOWN, sub_budget_spend: spend(['1000000', '500000']) }]} />)
      expect(screen.getByText('At least 1.50 USDC spent through sub-budgets this period')).toBeInTheDocument()
    })

    it('an 18-decimal token follows the same rule', () => {
      render(
        <BudgetRemainingList
          budgets={[
            {
              ...KNOWN,
              token_symbol: 'ETH',
              token_decimals: 18,
              budget_atomic: '1000000000000000000',
              remaining_atomic: '998765432100000000',
              used_atomic: '1234567900000000',
            },
          ]}
        />,
      )
      expect(screen.getByText('0.9987 ETH left')).toBeInTheDocument()
      expect(screen.getByText('0.0013 of 1.00 ETH used this period')).toBeInTheDocument()
    })

    it('fallback unchanged: an amount the formatter cannot read still throws from the render, as `BigInt` did', () => {
      // No try/catch stood around this line before, and none does now: a
      // malformed wire amount is a render error, not a silent figure.
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(() =>
        render(<BudgetRemainingList budgets={[{ ...KNOWN, remaining_atomic: 'not-a-number' }]} />),
      ).toThrow(SyntaxError)
      quiet.mockRestore()
    })
  })
})
