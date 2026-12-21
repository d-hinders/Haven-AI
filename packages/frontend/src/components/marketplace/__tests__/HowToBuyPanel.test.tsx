import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HowToBuyPanel } from '../HowToBuyPanel'
import type { BudgetAgent } from '@/lib/marketplace'
import type { CatalogEntry, MerchantFundingTarget } from '@/hooks/useCatalog'
import type { DashboardBudgetRemainingEntry } from '@/hooks/useBudgetRemaining'
import type { MerchantBudget } from '@/hooks/useMerchantBudgets'

/**
 * The "How to buy" panel (#4005): each step reflects the user's real state,
 * read from the wires the page already loads. The fixtures are wire-shaped
 * (typed against the hook return types), mirroring `lib/__tests__`'s #4004
 * set: real Base USDC address, atomic amounts, the #2295 unknown-is-silent
 * rule. The helper's own truth table is pinned in `marketplace.test.ts`;
 * this file pins what the panel RENDERS for each state, including the
 * never-claims rules (a failed agents read, loading skeletons, later steps).
 */

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const PAY_TO = `0x${'ab'.repeat(40)}`

const funding: MerchantFundingTarget[] = [
  { network: 'eip155:84532', chain_id: 84532, pay_to: PAY_TO, pay_to_status: 'verified', erc7710: true },
]

const atlas: BudgetAgent = {
  id: 'agent-1',
  name: 'Atlas',
  status: 'active',
  account_chain_id: 84532,
  allowances: [
    { id: 'alw-1', agent_id: 'agent-1', token_address: USDC, token_symbol: 'USDC', allowance_amount: '25.00', reset_period_min: 10080 },
  ],
  receivedSubBudgets: [],
}

function offer(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: 'offer-1',
    name: 'Joke',
    description: 'Returns a joke.',
    category: 'api',
    resource_url: 'https://services.example/api/joke',
    merchant: { id: 'm-1', slug: 'merchant-example', name: 'Merchant Example', listing_status: 'live', is_test_merchant: false },
    rail: 'x402',
    protocol: 'http',
    tool_name: null,
    tool_arguments: null,
    tool_arguments_schema: null,
    http_method: null,
    body_type: null,
    body_example: null,
    price_display: '$0.01 USDC',
    price_atomic: '10000',
    asset: 'USDC',
    network: 'eip155:84532',
    asset_transfer_methods: null,
    status: 'active',
    verified_at: new Date().toISOString(),
    source: 'operator',
    domain_verified: false,
    verified_payable: true,
    ...overrides,
  }
}

function budgetRow(overrides: Partial<DashboardBudgetRemainingEntry> = {}): DashboardBudgetRemainingEntry {
  return {
    agent_id: 'agent-1',
    chain_id: 84532,
    delegation_hash: `0x${'1'.repeat(64)}`,
    token_address: USDC,
    token_symbol: 'USDC',
    token_decimals: 6,
    budget_atomic: '25000000',
    read_at: null,
    period_end: new Date(Date.now() + 86_400_000).toISOString(),
    remaining_atomic: '20000000',
    remaining_from_chain: true,
    used_atomic: '5000000',
    sub_budget_spend: [],
    ...overrides,
  }
}

function merchantBudgetRow(overrides: Partial<MerchantBudget> = {}): MerchantBudget {
  return {
    agent_id: 'agent-1',
    agent_name: 'Atlas',
    chain_id: 84532,
    // Base Sepolia USDC — the offer's token is resolved by ADDRESS through the
    // chain registry, so the wire's token_address must be the 84532 one.
    token_address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    recipient_address: PAY_TO,
    delegation_hash: `0x${'2'.repeat(64)}`,
    budget_atomic: '25000000',
    period_seconds: 604_800,
    expires_at: String(Math.floor(Date.now() / 1000) + 30 * 86_400),
    remaining_atomic: '20000000',
    remaining_is_from_chain: true,
    pin_status: 'current',
    ...overrides,
  } as MerchantBudget
}

const baseProps = {
  merchantName: 'Merchant Example',
  offers: [offer()],
  agents: [] as BudgetAgent[],
  agentsLoading: false,
  agentsError: null as string | null,
  budgets: [] as DashboardBudgetRemainingEntry[],
  budgetsPending: false,
  budgetsError: null as string | null,
  merchantBudgets: [] as MerchantBudget[],
  funding,
  // The default account is on the agent's chain unless a test says otherwise.
  defaultChainId: 84532 as number | null,
  fundActionAvailable: false,
  onSetBudget: vi.fn(),
  onRetryBudgets: vi.fn(),
}

function step(n: number) {
  return within(screen.getByTestId(`how-to-buy-step-${n}`))
}

/** The step's whole text — the bodies mix elements, so assertions read textContent. */
function stepText(n: number) {
  return screen.getByTestId(`how-to-buy-step-${n}`).textContent
}

/**
 * The step ids whose dot wears the open ring — the panel's "your turn"
 * marker. At most one, and only the first step that is not done (#4646).
 */
function openStepIds(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll('[data-testid^="how-to-buy-step-"] > [aria-hidden="true"][class*="border-[1.5px]"]'),
  ).map((dot) => dot.parentElement!.getAttribute('data-testid')!)
}

describe('HowToBuyPanel', () => {
  it('no active agents: step 1 is open with the /agents link; steps 2 and 3 are later steps claiming nothing', () => {
    render(<HowToBuyPanel {...baseProps} />)
    expect(step(1).getByText('Connect an agent to buy from Merchant Example.')).toBeDefined()
    expect(step(1).getByRole('link', { name: 'Go to Agents' }).getAttribute('href')).toBe('/agents')
    // Later steps describe, never claim.
    expect(step(2).getByText('Once an agent is connected, it needs a budget it can spend here.')).toBeDefined()
    expect(step(2).queryByRole('button')).toBeNull()
    expect(step(3).getByText(/paste it into your agent's chat/)).toBeDefined()
  })

  it('a failed agents read never renders "Connect an agent"', () => {
    render(<HowToBuyPanel {...baseProps} agentsError="boom" />)
    expect(step(1).getByText("Haven couldn't load your agents.")).toBeDefined()
    expect(step(1).queryByText(/Connect an agent to buy from/)).toBeNull()
  })

  it('while agents load the steps are skeletons that claim nothing', () => {
    const { container } = render(<HowToBuyPanel {...baseProps} agentsLoading />)
    expect(document.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
    expect(step(1).queryByText(/Connect an agent to buy from/)).toBeNull()
    expect(openStepIds(container)).toEqual([])
  })

  it('while the budget wires load, step 2 is a skeleton and claims nothing', () => {
    const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgetsPending />)
    expect(document.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
    expect(screen.queryByText(/left of/)).toBeNull()
    expect(openStepIds(container)).toEqual([])
  })

  it('a failed budget read is a retryable line, and retrying refetches both wires', () => {
    const onRetryBudgets = vi.fn()
    render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgetsError="boom" onRetryBudgets={onRetryBudgets} />)
    expect(screen.getByText(/Haven couldn't check budgets — try again./)).toBeDefined()
    screen.getByRole('button', { name: 'Try again' }).click()
    expect(onRetryBudgets).toHaveBeenCalledTimes(1)
  })

  it('an agent that can pay: all three steps read done or ready, and step 2 says "can pay anyone" once — no repeated any-recipient line (#4015)', () => {
    render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgets={[budgetRow()]} />)
    // The offer is bridge-only and the paying budget is open: "can pay anyone".
    expect(step(1).getByText('Atlas is connected on Base Sepolia.')).toBeDefined()
    expect(step(2).getByText('Give it a budget it can spend here')).toBeDefined()
    expect(stepText(2)).toBe(
      'Give it a budget it can spend hereAtlas has 20.00 USDC left of 25.00 USDC this week, and can pay anyone — so it can pay Merchant Example.',
    )
    expect(screen.getByTestId('how-to-buy-step-2').querySelector('svg.lucide-check')).toBeInTheDocument()
    expect(screen.getByTestId('how-to-buy-step-2').querySelector('.v2-step-halo')).not.toBeInTheDocument()
    // The open budget already says it — the sentence that repeated it is gone.
    expect(stepText(2)).not.toContain("A budget limited to one recipient can't pay")
    expect(step(2).queryByRole('button')).toBeNull()
    // Step 3 names the agent the panel just claimed can pay.
    expect(stepText(3)).toContain("paste it into Atlas's chat")
    expect(step(3).getByRole('link', { name: 'Transactions' }).getAttribute('href')).toBe('/transactions')
  })

  it('uses a static unfilled ink-2 ring for the current hand-rolled step', () => {
    const { container } = render(<HowToBuyPanel {...baseProps} />)
    const active = container.querySelector('[data-testid="how-to-buy-step-1"] [aria-hidden="true"]')!
    expect(active).toHaveClass('border-[1.5px]', 'border-[var(--v2-ink-2)]', 'text-[var(--v2-ink-2)]')
    // One border width only: a bare `border` beside the ring's width lets class order decide.
    expect(active).not.toHaveClass('border')
    expect(active.className).not.toContain('v2-step-halo')
  })

  it('names the merchant-locked budget that pays, without the any-recipient appendix when the offers advertise erc7710', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas]}
        budgets={[]}
        merchantBudgets={[merchantBudgetRow()]}
        offers={[offer({ asset_transfer_methods: 'eip3009,erc7710' })]}
      />,
    )
    expect(stepText(2)).toContain('Atlas has 20.00 USDC left of 25.00 USDC this week, and can pay only Merchant Example.')
    expect(stepText(2)).not.toContain('any-recipient')
  })

  it('says "for some offers" when the agent cannot pay every offer on its own chain, and carries the mixed-merchant tag line (#4015)', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas]}
        budgets={[budgetRow()]}
        offers={[
          offer({ asset_transfer_methods: null }),
          // SAME chain, erc7710, and more than the 20 USDC left: the agent
          // cannot pay it, so the answer is partial — and the set is mixed.
          offer({ id: 'o-2', asset_transfer_methods: 'eip3009,erc7710', price_atomic: '50000000' }),
        ]}
      />,
    )
    expect(stepText(2)).toContain('so it can pay Merchant Example for some offers.')
    expect(stepText(2)).toContain('The offers marked "any-recipient budget" need a budget that can pay anyone.')
  })

  it('does not say "for some offers" when the only offers it cannot pay are on another network — and no tag line from them (#4015)', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas]}
        budgets={[budgetRow()]}
        offers={[
          offer({ asset_transfer_methods: null }),
          // On ANOTHER chain (Base): the offers table puts it behind its own
          // disclosure, so it neither makes step 2 partial nor makes the set
          // mixed.
          offer({ id: 'o-2', asset_transfer_methods: 'eip3009,erc7710', network: 'eip155:8453' }),
        ]}
      />,
    )
    expect(stepText(2)).toContain('and can pay anyone — so it can pay Merchant Example.')
    expect(stepText(2)).not.toContain('for some offers')
    expect(stepText(2)).not.toContain('any-recipient')
  })

  it("names the network when the agent's chain is not the user's default chain (#4015)", () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        // The default account is on Base; the agent pays on Base Sepolia.
        defaultChainId={8453}
        agents={[atlas]}
        budgets={[budgetRow()]}
        offers={[offer(), offer({ id: 'o-2', network: 'eip155:8453' })]}
      />,
    )
    expect(stepText(2)).toContain('and can pay anyone — so it can pay Merchant Example on Base Sepolia.')
    expect(stepText(2)).not.toContain('for some offers')
  })

  it('names the network AND keeps "for some offers" when the agent is partial on its own, non-default chain (#4015)', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        defaultChainId={8453}
        agents={[atlas]}
        budgets={[budgetRow()]}
        offers={[offer(), offer({ id: 'o-2', price_atomic: '50000000' }), offer({ id: 'o-3', network: 'eip155:8453' })]}
      />,
    )
    expect(stepText(2)).toContain('so it can pay Merchant Example on Base Sepolia for some offers.')
  })

  it('no budget: step 2 names the fix — the fund action when available, else a link to the agent page', () => {
    const onSetBudget = vi.fn()
    const { unmount } = render(
      <HowToBuyPanel {...baseProps} agents={[atlas]} fundActionAvailable onSetBudget={onSetBudget} />,
    )
    expect(stepText(2)).toContain('Atlas has no budget that can pay Merchant Example yet.')
    screen.getByRole('button', { name: 'Set a budget for this merchant' }).click()
    expect(onSetBudget).toHaveBeenCalledTimes(1)
    unmount()

    render(<HowToBuyPanel {...baseProps} agents={[atlas]} />)
    expect(stepText(2)).toContain('Atlas has no budget that can pay Merchant Example yet.')
    expect(step(2).getByRole('link', { name: /Atlas's page/ }).getAttribute('href')).toBe('/agents/agent-1')
    // #4015: the budget-fix branch keeps the any-recipient sentence — the
    // offer is bridge-only, and here it is the rule the fix must follow.
    expect(stepText(2)).toContain(
      "A budget limited to one recipient can't pay Merchant Example — keep the budget that can pay anyone open.",
    )
  })

  it('a budget locked to another recipient is no budget that can pay here — the same fix is named', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas]}
        budgets={[budgetRow({ recipient_address: `0x${'cd'.repeat(20)}` })]}
      />,
    )
    expect(stepText(2)).toContain('Atlas has no budget that can pay Merchant Example yet.')
  })

  it('nothing left this period: step 2 names what is left and points at the agent page', () => {
    render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgets={[budgetRow({ remaining_atomic: '1000' })]} />)
    expect(stepText(2)).toContain('Atlas has 0.0010 USDC left of 25.00 USDC this week — not enough for any offer here.')
    expect(step(2).getByRole('link', { name: /Atlas's page/ })).toBeDefined()
  })

  // #5195 step 1b: the remaining figure and the cap both round DOWN, at two
  // decimals or four — the same figures `MerchantBudgetsList` prints.
  it('the amount line pads to two decimals, prints four when needed, and never rounds up', () => {
    const { unmount } = render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas]}
        budgets={[budgetRow({ remaining_atomic: '187500000', budget_atomic: '250000000' })]}
      />,
    )
    expect(stepText(2)).toContain('Atlas has 187.50 USDC left of 250.00 USDC this week')
    unmount()
    const second = render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas]}
        budgets={[budgetRow({ remaining_atomic: '1999999', budget_atomic: '2239999' })]}
      />,
    )
    expect(stepText(2)).toContain('Atlas has 1.9999 USDC left of 2.2399 USDC this week')
    second.unmount()
    render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgets={[budgetRow({ remaining_atomic: '50' })]} />)
    expect(stepText(2)).toContain('Atlas has <0.0001 USDC left of 25.00 USDC this week — not enough for any offer here.')
  })

  it('wrong network: the step says so plainly, with no fix button', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        agents={[{ ...atlas, account_chain_id: 8453, allowances: [] }]}
        budgets={[]}
        offers={[offer()]}
      />,
    )
    expect(stepText(2)).toContain(
      "Atlas's Haven wallet is on Base — this merchant's offers are on Base Sepolia. Haven can't add a second account from here.",
    )
    expect(step(2).queryByRole('button')).toBeNull()
    expect(step(2).queryByRole('link')).toBeNull()
  })

  it('several active agents: step 1 shows the count and names one', () => {
    render(
      <HowToBuyPanel
        {...baseProps}
        agents={[atlas, { ...atlas, id: 'agent-2', name: 'Blinks', allowances: [] }]}
        budgets={[]}
      />,
    )
    expect(step(1).getByText('Atlas is connected on Base Sepolia, along with 1 more agent.')).toBeDefined()
  })

  it('an unknown answer: step 2 says it could not confirm, offers no fix, and is the one open step (#4646)', () => {
    const { container } = render(
      <HowToBuyPanel
        {...baseProps}
        agents={[{ ...atlas, allowances: [], receivedSubBudgets: [{ parent_agent_id: 'p', parent_agent_name: 'P', open: true }] }]}
        budgets={[]}
      />,
    )
    expect(step(2).getByText(/Haven couldn't confirm what your agent can spend here just now\./)).toBeDefined()
    expect(step(2).queryByRole('button')).toBeNull()
    expect(openStepIds(container)).toEqual(['how-to-buy-step-2'])
  })

  // #4646: the current step is the FIRST step that is not done — every step
  // after it is `later`, and loading claims nothing for any step. Each case
  // asserts the exact owning ids, so a second ring fails here.
  describe('one open step at a time (#4646)', () => {
    it('wrong network: step 2 is the only open step — step 3 is later', () => {
      const { container } = render(
        <HowToBuyPanel
          {...baseProps}
          agents={[{ ...atlas, account_chain_id: 8453, allowances: [] }]}
          offers={[offer()]}
        />,
      )
      expect(openStepIds(container)).toEqual(['how-to-buy-step-2'])
    })

    it('a budget fix: step 2 is the only open step', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgets={[]} />)
      expect(openStepIds(container)).toEqual(['how-to-buy-step-2'])
    })

    it('a failed budget read with an active agent: step 2 is the only open step — its retry is the action', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgetsError="boom" />)
      expect(openStepIds(container)).toEqual(['how-to-buy-step-2'])
    })

    it('no active agent and budgets still loading: no ring at all — loading claims nothing', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} budgetsPending />)
      expect(openStepIds(container)).toEqual([])
    })

    it('an active agent and budgets still loading: no ring at all', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgetsPending />)
      expect(openStepIds(container)).toEqual([])
    })

    it('agents loading with budgets pending: no ring at all', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} agentsLoading budgetsPending />)
      expect(openStepIds(container)).toEqual([])
    })

    it('a failed agents read with stale agents still present: no ring at all', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} agentsError="boom" />)
      expect(openStepIds(container)).toEqual([])
    })

    it('steps 1 and 2 done: step 3 is the only open step', () => {
      const { container } = render(<HowToBuyPanel {...baseProps} agents={[atlas]} budgets={[budgetRow()]} />)
      expect(openStepIds(container)).toEqual(['how-to-buy-step-3'])
    })
  })

  it('the title is a Card.Header band, with the h2 kept, and the rows section drops its own top border (#4015)', () => {
    render(<HowToBuyPanel {...baseProps} />)
    const heading = screen.getByRole('heading', { level: 2, name: 'How to buy' })
    // Card.Header renders the heading inside a flex wrapper inside the band.
    const band = heading.closest('[class*="bg-[var(--v2-surface)]"]')
    expect(band).not.toBeNull()
    expect(band!.className).toContain('border-b')
    // The rows' section follows the band and carries no second hairline.
    const section = screen.getByTestId('how-to-buy-step-1').parentElement!
    expect(band!.nextElementSibling).toBe(section)
    expect(section.className.split(/\s+/)).toContain('border-t-0')
  })

  it('every step row owns its vertical padding — no first:/last: overrides that strip it (#4014)', () => {
    render(<HowToBuyPanel {...baseProps} />)
    for (const n of [1, 2, 3]) {
      const classes = screen.getByTestId(`how-to-buy-step-${n}`).className.split(/\s+/)
      expect(classes).toContain('py-3')
      expect(classes).not.toContain('first:pt-0')
      expect(classes).not.toContain('last:pb-0')
    }
  })
})
