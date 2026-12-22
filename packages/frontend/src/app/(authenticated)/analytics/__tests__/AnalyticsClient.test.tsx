import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

/**
 * The Analytics page's states (#2947, slice C; the #4333 rebuild).
 *
 * What is under test is the MUTUAL EXCLUSION of those states, because that is
 * what the page's honesty rests on: the empty state reports "the endpoint
 * answered and the window holds nothing", the new-user state reports "there
 * is no agent the page could ever report on", the error state reports "it did
 * not answer", and a page of confident zeros is exactly what an outage is
 * mistaken for. Every pair of states therefore gets an assertion that the
 * other one is ABSENT, not merely that its own copy is present.
 *
 * Both hooks are mocked at their seam (`useAnalyticsOverview`,
 * `useAgents`), following `DashboardClient.test.tsx`'s idiom, so the states
 * can be driven directly instead of through a timer and a fetch
 * double-crossing. The request hook's own contract — one request per window,
 * the superseded-response guard, the `tz` parameter, the `agentId` path — is
 * pinned in `hooks/__tests__/useAnalyticsOverview.test.ts`.
 *
 * The fixtures are the CAPTURE HARNESS's own constants, imported from
 * `scripts/screenshot.mjs` exactly as `screenshot-fixture.test.ts` does,
 * rather than re-typed here. That is deliberate and it is load-bearing: the
 * harness serves these bytes to the page under `/analytics/overview` in the
 * `analytics-*` captures, so the unit assertions and the rendered evidence
 * cannot describe two different endpoints. The parity of the fixture with slice
 * B's generated wire types is checked by `screenshot-fixture.test.ts`; the cast
 * below hands that guarantee over rather than restating it.
 */

const mockUsePreferences = vi.fn()
const mockUseAnalyticsOverview = vi.fn()
const mockUseAgents = vi.fn()
const mockUseMerchantServices = vi.fn()
const mockUseSalesSummary = vi.fn()
const mockRefetch = vi.fn()

vi.mock('@/hooks/usePreferences', () => ({
  usePreferences: () => mockUsePreferences(),
}))

vi.mock('@/hooks/useAnalyticsOverview', () => ({
  useAnalyticsOverview: (range: string | null, currency: string, agentId: string | null) =>
    mockUseAnalyticsOverview(range, currency, agentId),
}))

vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => mockUseAgents(),
}))

// #4901: the switch exists only while merchant services are on, and the
// revenue side reads the Sales summary. Both are mocked at their seam, the
// same idiom the two hooks above use.
vi.mock('@/context/MerchantServicesContext', () => ({
  useMerchantServicesContext: () => mockUseMerchantServices(),
}))

vi.mock('@/hooks/useSalesSummary', () => ({
  useSalesSummary: (range: unknown) => mockUseSalesSummary(range),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}))

// AgentsTable's whole-row link navigates via `useRouter`; jsdom has no app
// router to mount, so the router seam is stubbed — the row's navigation is
// the component's own concern (pinned in AgentsTable.test.tsx).
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}))

import AnalyticsClient from '../AnalyticsClient'
import {
  FIXTURE_ANALYTICS_OVERVIEW,
  FIXTURE_ANALYTICS_OVERVIEW_EMPTY,
} from '../../../../../scripts/screenshot.mjs'
import type { AnalyticsOverviewResponse } from '@/types/analytics'
import type { SalesSummary } from '@/lib/sales'
import { salesRangeDays, salesSumText } from '@/lib/sales'
import { ANALYTICS_RANGE_STORAGE_KEY } from '@/lib/analytics-range'

// See the note above: the parity test owns the fixture's fidelity to the
// generated types, and this file's silence about it is not a gap.
const POPULATED = FIXTURE_ANALYTICS_OVERVIEW as AnalyticsOverviewResponse
const EMPTY = FIXTURE_ANALYTICS_OVERVIEW_EMPTY as AnalyticsOverviewResponse

/** The sparse case is DERIVED from the populated one, so its figures stay the
 *  ones the harness declares and only the day-count moves. */
const SPARSE: AnalyticsOverviewResponse = { ...POPULATED, by_day: POPULATED.by_day.slice(0, 2) }

/** A populated window with payments but no refusals at all — a real production
 *  state (an account whose agents stayed inside every budget). */
const NO_REFUSALS: AnalyticsOverviewResponse = {
  ...POPULATED,
  totals: { ...POPULATED.totals, refused_count: 0, refused_attempts: 0, refused_amount: '0', refused_previous_count: 0 },
}

/** Fees ON: the fifth tile exists only while the flag is on (#4333). */
const FEES_ON: AnalyticsOverviewResponse = {
  ...POPULATED,
  totals: { ...POPULATED.totals, fees: { amount: '1.25', previous: '0', flag_on: true } },
}

function settled(overrides: Record<string, unknown> = {}) {
  return { data: POPULATED, loading: false, failed: false, agentNotFound: false, refetch: mockRefetch, ...overrides }
}

function preferences(currency: 'USD' | 'EUR' | 'SEK' = 'USD') {
  mockUsePreferences.mockReturnValue({ currency, setCurrency: vi.fn(), saving: false })
}

/** Two agents the list names — the facet's options and the new-user rule's
 *  counterexample. Not the harness's rows: this is the LIST's shape (Agent),
 *  and the overview fixture's rows are the response's. */
const AGENTS_LIST = [
  { id: 'agent-research', name: 'Research agent', status: 'active' as const },
  { id: 'agent-retired', name: 'Data-feed agent', status: 'revoked' as const },
]

function agentList(overrides: Partial<{ agents: typeof AGENTS_LIST; loading: boolean }> = {}) {
  return { agents: AGENTS_LIST, loading: false, error: null, refetch: vi.fn(), ...overrides }
}

/** The merchant-services setting (#4904): OFF by default — the state every
 *  user starts in, and the state the page shipped in. */
function merchantServices(
  overrides: Partial<{ status: 'loading' | 'ready' | 'error'; enabled: boolean; merchantAccount: unknown }> = {},
) {
  return {
    status: 'ready' as const,
    state: null,
    enabled: false,
    merchantAccount: null,
    refresh: vi.fn(),
    turnOn: vi.fn(),
    turnOff: vi.fn(),
    ...overrides,
  }
}

/** The Sales account the setting names when Sales is on. */
const SALES_ACCOUNT = {
  id: 'account-sales',
  account_address: '0x5555555555555555555555555555555555555555',
  chain_id: 8453,
  name: 'Sales',
  created_at: '2026-05-04T09:00:00.000Z',
}

/** The revenue side's ONE read: the Sales summary (#4897). Its figures agree
 *  with each other — $2.14 = two chat sales ($0.84) + one embeddings sale
 *  ($0.30) + one payment with no product ($1.00); a $0.50 own move is in no
 *  total. The Sales tile counts every revenue payment (3 sales + 1 without a
 *  product = 4) and the average is the total over those 4: $0.535 (#4981). */
const REVENUE_SUMMARY = {
  usdc_rates: { usd: 0.9998, eur: 0.92, sek: 11.2 },
  revenue_raw: '2140000',
  revenue_in_account_raw: '2140000',
  sales: 3,
  average_sale_raw: '535000',
  without_product: { count: 1, amount_raw: '1000000' },
  own_moves: { count: 1, amount_raw: '500000' },
  by_product: [
    { product_id: 'chat', label: 'Chat completion', sales: 2, amount_raw: '840000' },
    { product_id: 'embed', label: 'Embeddings', sales: 1, amount_raw: '300000' },
  ],
  by_product_other: { products: 0, sales: 0, amount_raw: '0' },
  by_payer: [
    {
      payer: { kind: 'wallet', name: null, address: '0x8f3a5e0b7c1d4a92e6f03b8d15c7a90e4b6d21c0' },
      payments: 4,
      amount_raw: '2140000',
      last_paid_at: '2026-11-16T14:05:00.000Z',
    },
  ],
  by_payer_other: { payers: 0, payments: 0, amount_raw: '0' },
  unattributed: { payments: 0, amount_raw: '0' },
  by_day: [
    {
      day: '2026-11-16',
      payments: 2,
      sales: 1,
      revenue_raw: '1420000',
      without_product_raw: '1000000',
      in_stripe_raw: '0',
      by_product: [{ product_id: 'chat', amount_raw: '420000' }],
      other_products_raw: '0',
    },
  ],
  received_in_stripe: { count: 0, amount_raw: '0' },
} as unknown as SalesSummary

function revenue(overrides: Record<string, unknown> = {}) {
  return { data: REVENUE_SUMMARY, loading: false, failed: false, refetch: vi.fn(), ...overrides }
}

beforeEach(() => {
  preferences()
  mockUseAnalyticsOverview.mockReset()
  mockRefetch.mockReset()
  mockUseAgents.mockReset()
  mockUseMerchantServices.mockReset()
  mockUseSalesSummary.mockReset()
  mockUseAnalyticsOverview.mockReturnValue(settled())
  mockUseAgents.mockReturnValue(agentList())
  mockUseMerchantServices.mockReturnValue(merchantServices())
  mockUseSalesSummary.mockReturnValue({ data: null, loading: false, failed: false, refetch: vi.fn() })
})

afterEach(() => {
  window.history.replaceState(null, '', '/')
})

/** The facet's resting trigger: the list-controls chip, "Agent: All agents". */
function agentFacetTrigger() {
  return screen.getByRole('button', { name: 'Agent: All agents' })
}

describe('Analytics — the header the capture harness waits on', () => {
  it('renders the declared title and the subtitle that frames the whole page', () => {
    render(<AnalyticsClient />)
    expect(screen.getByRole('heading', { level: 1, name: 'Analytics' })).toBeTruthy()
    expect(screen.getByText('What your agents did with your money.')).toBeTruthy()
  })

  it('carries the Agent facet beside the PeriodPicker, and nothing else (#4333)', () => {
    // The mockup's header: the facet, the picker. The old window caption
    // ("Last 30 days" beside the picker) is gone — the trigger's own value
    // span is the ONE place the window is named.
    render(<AnalyticsClient />)
    expect(agentFacetTrigger()).toHaveAttribute('aria-haspopup', 'menu')
    expect(screen.getByRole('button', { name: 'Period: Last 30 days' })).toBeTruthy()
    // Exactly ONE element carries the window words, and it is inside the
    // trigger: the bare caption beside the picker did not survive #4333.
    const copies = screen.getAllByText('Last 30 days', { exact: true })
    expect(copies).toHaveLength(1)
    expect(copies[0].closest('button')).not.toBeNull()
  })

  it("hands both controls to PageHeader's own wrapping actions row, with no wrapper of its own (#4401)", () => {
    // A non-wrapping wrapper made the pair ONE unbreakable child, so at 390
    // the header ran 420 px wide. Each control's root must be a DIRECT child
    // of the row that wraps.
    render(<AnalyticsClient />)
    const header = screen.getByTestId('analytics-page').querySelector('header') as HTMLElement
    const row = header.lastElementChild as HTMLElement
    expect(row.className.split(/\s+/)).toContain('flex-wrap')
    const facetRoot = agentFacetTrigger().parentElement
    const periodRoot = screen.getByRole('button', { name: 'Period: Last 30 days' }).parentElement
    expect(facetRoot?.parentElement).toBe(row)
    expect(periodRoot?.parentElement).toBe(row)
    // Facet first, then Period (design-system § Analytics header).
    expect(Array.from(row.children)).toEqual([facetRoot, periodRoot])
  })

  it('stacks the range control under the title below `sm` rather than beside it', () => {
    render(<AnalyticsClient />)
    const header = screen.getByTestId('analytics-page').querySelector('header') as HTMLElement
    expect(header.className).toContain('flex-col')
    expect(header.className).toContain('sm:flex-row')
    expect(header.className.split(/\s+/)).not.toContain('flex-row')
  })

  it('offers the facet one option per agent on the LIST, All agents first, and collapses the unusable ones (#4453)', async () => {
    // Options come from `useAgents` — NOT the overview's filtered response —
    // so the facet cannot vanish the moment an agent is picked
    // (FacetMenu hides itself at one option or fewer).
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())
    const radios = screen.getAllByRole('menuitemradio')
    expect(radios.map((r) => r.textContent)).toEqual(['All agents', 'Research agent'])
    // The revoked agent is not gone: it sits behind the inactive group's
    // disclosure row, which names the count.
    const toggle = screen.getByRole('menuitem', { name: 'Show 1 inactive' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows each agent’s status in `meta` and the inactive group, from the shared builder (#4453)', async () => {
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())

    // An active agent carries no status suffix — "Active" is the resting state.
    const active = screen.getByRole('menuitemradio', { name: /Research agent/ })
    expect(active).toHaveTextContent('Research agent')
    expect(active).not.toHaveTextContent('Active')

    await user.click(screen.getByRole('menuitem', { name: 'Show 1 inactive' }))
    const revoked = screen.getByRole('menuitemradio', { name: /Data-feed agent/ })
    // The label is the name alone; the status is the non-truncating `meta` slot.
    expect(revoked).toHaveTextContent('Data-feed agent')
    expect(revoked).toHaveTextContent('Revoked')
  })

  it('writes ?agentId= and re-asks the overview with it when an agent is picked', async () => {
    // The key is the one /transactions reads, so an agent page's link to
    // /analytics?agentId=<id> and a facet pick land in the same place.
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())
    await user.click(screen.getByRole('menuitemradio', { name: 'Research agent' }))
    expect(window.location.search).toBe('?agentId=agent-research')
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', 'agent-research')
    // The trigger now names the agent: the facet is the one place the filter
    // is visible.
    expect(screen.getByRole('button', { name: 'Agent: Research agent' })).toBeTruthy()
  })

  it('clears a stale or foreign agentId with a one-line notice, not the page error (#4333)', () => {
    window.history.replaceState(null, '', '/analytics?agentId=agent-ghost')
    render(<AnalyticsClient />)
    // The list arrived and names no such agent: the filter is gone and the
    // reader is told, rather than shown the unfiltered page as if the link
    // had worked — and rather than an error state for a request that never
    // needed to fail.
    expect(screen.getByTestId('analytics-agent-notice').textContent).toMatch(/That agent isn't available/)
    // The first request carried the stale id; after the clear the page asks
    // once more WITHOUT it — the unfiltered report, announced by the notice.
    expect(mockUseAnalyticsOverview).toHaveBeenCalledWith('30d', 'usd', 'agent-ghost')
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
    expect(window.location.search).not.toContain('agentId')
  })

  it('does not persist the agent filter in localStorage (#4333)', async () => {
    // The agent filter is linkable state, not a device preference: the range
    // keeps `haven.analytics.range`, the agent does not.
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())
    await user.click(screen.getByRole('menuitemradio', { name: 'Research agent' }))
    expect(window.localStorage.getItem(ANALYTICS_RANGE_STORAGE_KEY)).not.toBe('agent-research')
    expect(JSON.stringify(window.localStorage)).not.toContain('agent-research')
  })
})

describe('Analytics — loading', () => {
  beforeEach(() => {
    mockUseAnalyticsOverview.mockReturnValue({ data: null, loading: true, failed: false, agentNotFound: false, refetch: mockRefetch })
  })

  it('is announced as a busy region that says what it is waiting for', () => {
    render(<AnalyticsClient />)
    const skeleton = screen.getByTestId('analytics-skeleton')
    expect(skeleton.getAttribute('role')).toBe('status')
    expect(skeleton.getAttribute('aria-busy')).toBe('true')
    expect(skeleton.getAttribute('aria-label')).toBe('Loading analytics')
  })

  it('renders nothing that asserts a figure while the request is in flight', () => {
    // The headless equivalent AGENTS.md asks for on a loading-state flash: the
    // gated content does not render while its prerequisite is loading. A tile
    // painted before the answer arrives is a number the endpoint never sent,
    // and the skeleton is the only thing standing in its place.
    render(<AnalyticsClient />)
    expect(screen.queryByTestId('analytics-tiles')).toBeNull()
    expect(screen.queryByTestId('stat-tile-spent')).toBeNull()
    expect(screen.queryByTestId('stat-tile-refused')).toBeNull()
    expect(screen.queryByTestId('stat-tile-agents-near-their-budget')).toBeNull()
    expect(screen.queryByTestId('stat-tile-fees-paid-to-haven')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('No agent activity in this range')).toBeNull()
    expect(screen.queryByText('No agent activity yet')).toBeNull()
  })

  it('keeps the shape of the settled page while it waits, so nothing jumps when it fills', () => {
    render(<AnalyticsClient />)
    const skeleton = screen.getByTestId('analytics-skeleton')
    expect(skeleton.children.length).toBe(2)
    expect(skeleton.children[0].children.length).toBe(4) // the four tiles
    expect(skeleton.children[1].children.length).toBe(4) // header bar plus three rows
    expect(skeleton.querySelectorAll('[class*="rounded-"]').length).toBeGreaterThan(4)
  })
})

describe('Analytics — failure', () => {
  beforeEach(() => {
    mockUseAnalyticsOverview.mockReturnValue({ data: null, loading: false, failed: true, agentNotFound: false, refetch: mockRefetch })
  })

  it('reports the failure as an alert and says what did not load', () => {
    render(<AnalyticsClient />)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('Analytics could not load')).toBeTruthy()
  })

  it('does not let an outage read as a quiet window', () => {
    // The pair of the empty state's assertion below, and the reason the two
    // states are mutually exclusive: a page of zeros would be the outage's
    // most convincing disguise.
    render(<AnalyticsClient />)
    expect(screen.queryByText('No agent activity in this range')).toBeNull()
    expect(screen.queryByText('No agent activity yet')).toBeNull()
    expect(screen.queryByTestId('analytics-tiles')).toBeNull()
    expect(screen.queryByTestId('analytics-skeleton')).toBeNull()
  })

  it('says the money has not stopped, because a reader may reasonably fear it has', () => {
    render(<AnalyticsClient />)
    expect(screen.getByText(/Your agents keep spending under the rules you set/)).toBeTruthy()
    expect(screen.getByText(/Nothing here moved or changed/)).toBeTruthy()
  })

  it('offers the one remedy it has evidence for, and hands it to the caller', async () => {
    render(<AnalyticsClient />)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mockRefetch).toHaveBeenCalledTimes(1)
  })

  it('echoes nothing of the failure back to the reader', () => {
    render(<AnalyticsClient />)
    expect(screen.getByRole('alert').textContent).not.toMatch(/500|40[0-9]|TypeError|undefined/)
  })
})

describe('Analytics — the new user (#4333)', () => {
  beforeEach(() => {
    mockUseAgents.mockReturnValue(agentList({ agents: [] }))
    mockUseAnalyticsOverview.mockReturnValue(settled({ data: EMPTY }))
  })

  it('renders one empty state for a user with no agents at all, replacing the zero tiles', () => {
    // "No agents" means no agents at all — revoked included. One state with
    // one sentence replaces the zero tiles and the empty sections: four tiles
    // each asserting "nothing" in the confident layout of a working page is
    // the screen-shape an outage passes for free.
    render(<AnalyticsClient />)
    expect(screen.getByText('No agent activity yet')).toBeTruthy()
    expect(screen.queryByTestId('analytics-tiles')).toBeNull()
    expect(screen.queryByTestId('stat-tile-spent')).toBeNull()
    expect(screen.queryByTestId('analytics-spend-section')).toBeNull()
    expect(screen.queryByTestId('analytics-agents-section')).toBeNull()
    expect(screen.queryByTestId('analytics-merchants-section')).toBeNull()
    expect(screen.queryByTestId('analytics-balance-section')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offers Connect agent, opening the existing connect flow on /agents', () => {
    render(<AnalyticsClient />)
    const link = screen.getByRole('link', { name: 'Connect agent' })
    expect(link.getAttribute('href')).toBe('/agents')
  })

  it('is not the quiet-window state, and not an alert — the endpoint did answer', () => {
    render(<AnalyticsClient />)
    expect(screen.queryByText('No agent activity in this range')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not fire for an agent-owning user, even when the window is quiet', () => {
    // The same empty overview WITH agents on the list is the quiet-window
    // state, not the new-user one: the page can report something, it just
    // has nothing in this range.
    mockUseAgents.mockReturnValue(agentList())
    render(<AnalyticsClient />)
    expect(screen.queryByText('No agent activity yet')).toBeNull()
    expect(screen.getByText('No agent activity in this range')).toBeTruthy()
  })
})

describe('Analytics — the empty window', () => {
  beforeEach(() => {
    mockUseAnalyticsOverview.mockReturnValue({
      data: EMPTY,
      loading: false,
      failed: false,
      agentNotFound: false,
      refetch: mockRefetch,
    })
  })

  it('says so in one sentence rather than in four tiles asserting zeros', () => {
    render(<AnalyticsClient />)
    expect(screen.getByText('No agent activity in this range')).toBeTruthy()
    expect(screen.getByTestId('analytics-page')).toBeTruthy()
    // The load-bearing half: the tiles are GONE. Four confident zeros in the
    // layout of a working page is the screen-shape an outage passes for free.
    expect(screen.queryByTestId('analytics-tiles')).toBeNull()
    expect(screen.queryByTestId('stat-tile-spent')).toBeNull()
    // Neither of the two sections the reorder touches renders in this state:
    // the empty state replaces them, not just the tiles (#4481).
    expect(screen.queryByTestId('analytics-spend-section')).toBeNull()
    expect(screen.queryByTestId('analytics-agents-section')).toBeNull()
  })

  it('is not an alert, because the endpoint did answer', () => {
    render(<AnalyticsClient />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('points at the two things the reader can still do', () => {
    render(<AnalyticsClient />)
    expect(screen.getByText(/A longer range may reach further back/)).toBeTruthy()
    expect(screen.getByText(/the Agents page shows what each agent is allowed to spend/)).toBeTruthy()
  })
})

describe('Analytics — the populated page (#4333 tiles)', () => {
  it('renders the four figures the page answers with, in the order they are scanned', () => {
    render(<AnalyticsClient />)
    const tiles = screen.getByTestId('analytics-tiles')
    const labels = Array.from(tiles.querySelectorAll('[data-testid^="stat-tile-"]')).map((el) =>
      el.getAttribute('data-testid'),
    )
    // The fixture's fee flag is off, so the fees tile is ABSENT — the tile
    // exists only while Haven charges (#4333).
    expect(labels).toEqual([
      'stat-tile-spent',
      'stat-tile-payments',
      'stat-tile-refused',
      'stat-tile-agents-near-their-budget',
    ])
  })

  it('compares Spent against the previous window as an amount, never a pill', () => {
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-spent')
    expect(within(tile).getByText('$324.75')).toBeTruthy()
    // The absolute comparison (#4333): the previous window's booked total,
    // beside this one — a ratio of the two is a derivation the endpoint did
    // not make, which is why `percentChange` is gone.
    expect(tile.textContent).toMatch(/vs \$280\.10 the 30 days before/)
    // No delta chip renders anywhere on the tile: the comparison is the
    // footnote, the figure carries no polarity colour.
    expect(tile.textContent).not.toMatch(/[+-]\d+(\.\d+)?%/)
  })

  it('caption the Payments count with the agents it came from', () => {
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-payments')
    expect(within(tile).getByText('5')).toBeTruthy()
    // Both fixture agents have payments, so both counts agree; the caption is
    // read off the response's own agents rows, not derived elsewhere.
    expect(tile.textContent).toMatch(/by 2 of 2 agents/)
  })

  it('renders the refusals with the attempts behind them and the caveats in the hint', () => {
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-refused')
    expect(within(tile).getByText('2')).toBeTruthy()
    // All agents shown: no Review link — there is no page-level refused list
    // to review (#4333).
    expect(within(tile).queryByText('Review')).toBeNull()
    // The two recording caveats moved ONTO the label as an ⓘ hint: a tooltip
    // elaborates on something already visible, and these two sentences
    // elaborate the count. The floor date is the response's own.
    const trigger = tile.querySelector('span[data-testid="analytics-refused-hint"]')
    expect(trigger).not.toBeNull()
    // The #3055 limit-of-visibility clause: the ONE refusal class the ledger
    // never sees, named by who raises it — and nothing the ledger records.
    expect(tile.textContent).not.toMatch(/Price-cap refusals/)
    expect(tile.textContent).not.toMatch(/quote/i)
    // The price cap and (once the floor exists) its date ride the TOOLTIP
    // content, which renders in a portal on open — asserted in the hint's
    // own test below through the aria-label the trigger carries.
    expect(trigger!.getAttribute('aria-label')).toBeTruthy()
  })

  it('carries the ledger floor and the price-cap note in the refused hint, verbatim', () => {
    // The hint's content is the same sentences the old footnote line printed:
    // the response's floor date (en-GB day + short month) and the price cap.
    // Asserted on the trigger's aria-label, which names the hint for AT —
    // the tooltip's own copy rules (design-system § Tooltips) keep these as
    // elaboration, not essential copy.
    render(<AnalyticsClient />)
    const expected = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(
      new Date('2026-05-28'),
    )
    const hint = screen.getByTestId('analytics-refused-hint')
    expect(hint.getAttribute('aria-label')).toContain(`Refusals are recorded from ${expected}`)
    expect(hint.getAttribute('aria-label')).toContain(
      "Price-cap refusals in your agent's runtime are not recorded.",
    )
    expect(hint.getAttribute('aria-label')).not.toMatch(/hosted tools/)
    expect(hint.getAttribute('aria-label')).not.toMatch(/quote/i)
  })

  it('links Review to the agent’s refused attempts only when one agent is filtered (#4333)', async () => {
    // #4323 has landed, so the link is unconditional WHERE a target exists —
    // the agent's activity tab pre-filtered. With all agents shown there is
    // no page-level refused list, so there is nothing to review.
    const { unmount } = render(<AnalyticsClient />)
    expect(screen.queryByTestId('stat-tile-refused')?.textContent).not.toMatch(/Review/)
    unmount()

    mockUseAnalyticsOverview.mockReturnValue(settled({ data: POPULATED }))
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())
    await user.click(screen.getByRole('menuitemradio', { name: 'Research agent' }))
    const link = screen.getByTestId('stat-tile-refused').querySelector('a')
    expect(link?.getAttribute('href')).toBe('/agents/agent-research?tab=activity&status=refused')
    expect(link?.textContent).toBe('Review')
  })

  it('names the filtered agent on the Payments tile instead of counting agents', async () => {
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())
    await user.click(screen.getByRole('menuitemradio', { name: 'Research agent' }))
    expect(screen.getByTestId('stat-tile-payments').textContent).toMatch(/Research agent/)
    expect(screen.getByTestId('stat-tile-payments').textContent).not.toMatch(/by \d of \d agents/)
  })

  it('counts the agents near their budget, of the agents with budgets', () => {
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-agents-near-their-budget')
    expect(within(tile).getByText('1/2')).toBeTruthy()
    expect(tile.textContent).toMatch(/above 75% of a period budget/)
  })

  it('renders NO fees tile while the fee flag is off, and one when it is on', () => {
    const { unmount } = render(<AnalyticsClient />)
    // Flag off: no tile at all. A $0.00 there would report "nothing charged
    // this period", which is not the same fact as "the product is not
    // charging fees" — and the absence IS the saying now.
    expect(screen.queryByTestId('stat-tile-fees-paid-to-haven')).toBeNull()
    unmount()

    mockUseAnalyticsOverview.mockReturnValue(settled({ data: FEES_ON }))
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-fees-paid-to-haven')
    expect(within(tile).getByText('$1.25')).toBeTruthy()
    // The gas note rides the tile when the tile exists.
    expect(tile.textContent).toMatch(/Haven sponsored 7 operations' gas/)
  })

  it('mounts the spend chart off the same response, ABOVE the agents table and above merchants (#4481; owner decision 2026-10-27)', () => {
    render(<AnalyticsClient />)
    const spend = screen.getByTestId('analytics-spend-section')
    expect(within(spend).getByRole('heading', { name: 'Spend over time' })).toBeTruthy()
    expect(within(spend).getAllByTestId('stacked-bar-chart')).toHaveLength(2)
    expect(within(spend).getAllByTestId('chart-refusal-marker')).toHaveLength(4)
    const table = screen.getByTestId('analytics-agents-section')
    const merchants = screen.getByTestId('analytics-merchants-section')
    // The order the owner asked for: spend, agents, merchants, balance.
    expect(spend.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(table.compareDocumentPosition(merchants) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps that order for a one-agent account: spend above the agents table (#4481)', () => {
    // No one-agent overview fixture exists, so it is derived from POPULATED:
    // one agent row, and the chart's series list follows `agents`.
    mockUseAnalyticsOverview.mockReturnValue(
      settled({ data: { ...POPULATED, agents: POPULATED.agents.slice(0, 1) } }),
    )
    render(<AnalyticsClient />)
    const spend = screen.getByTestId('analytics-spend-section')
    const table = screen.getByTestId('analytics-agents-section')
    expect(spend.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(table).getAllByText('Research agent')).toHaveLength(2)
    expect(within(table).queryAllByText('Data-feed agent')).toHaveLength(0)
  })

  it('shows the trend figures and the agents table once there is data', () => {
    render(<AnalyticsClient />)
    // The page-level sparse band is gone (#4333): sections render whenever
    // the window has any activity, each keeping its own guard.
    expect(screen.queryByTestId('analytics-sparse-line')).toBeNull()
    const agentsSection = screen.getByTestId('analytics-agents-section')
    expect(within(agentsSection).getAllByText('Research agent')).toHaveLength(2)
    expect(within(agentsSection).getAllByText('Data-feed agent')).toHaveLength(2)
  })
})

describe('Analytics — tiles under half a cent (#5194)', () => {
  const SUB_CENT: AnalyticsOverviewResponse = {
    ...POPULATED,
    totals: {
      ...POPULATED.totals,
      spent: '0.0031',
      spent_previous: '0.00002',
      fees: { amount: '0.0031', previous: '0', flag_on: true },
    },
  }

  it('reads the Spent tile at four decimals, and "<" for a previous window under the floor', () => {
    mockUseAnalyticsOverview.mockReturnValue(settled({ data: SUB_CENT }))
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-spent')
    expect(within(tile).getByText('$0.0031')).toBeTruthy()
    expect(tile.textContent).toContain('vs <$0.0001 the 30 days before')
  })

  it('reads the fees tile at four decimals', () => {
    mockUseAnalyticsOverview.mockReturnValue(settled({ data: SUB_CENT }))
    render(<AnalyticsClient />)
    const tile = screen.getByTestId('stat-tile-fees-paid-to-haven')
    expect(within(tile).getByText('$0.0031')).toBeTruthy()
  })
})

describe('Analytics — the sparse window (#4333: the band is gone)', () => {
  beforeEach(() => {
    mockUseAnalyticsOverview.mockReturnValue({
      data: SPARSE,
      loading: false,
      failed: false,
      agentNotFound: false,
      refetch: mockRefetch,
    })
  })

  it('keeps the tiles and the table — the sparse band no longer hides them together', () => {
    // A total over two days is still the total over those two days, and the
    // agents rows are the same figures. What declines to draw is the CHARTS,
    // each on its own floor — the page no longer removes a whole band of
    // sections behind MIN_CHARTABLE_DAYS (#4333).
    render(<AnalyticsClient />)
    expect(screen.getByTestId('analytics-tiles')).toBeTruthy()
    expect(screen.getByTestId('analytics-agents-section')).toBeTruthy()
    expect(screen.queryByTestId('analytics-sparse-line')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('No agent activity in this range')).toBeNull()
  })

  it('still withholds the merchants table when the response reported no merchant row', () => {
    // Each section keeps its own guard: a sparse window with merchant rows
    // shows them, one without shows none.
    const noMerchants = { ...SPARSE, merchants: [] }
    mockUseAnalyticsOverview.mockReturnValue({
      data: noMerchants,
      loading: false,
      failed: false,
      agentNotFound: false,
      refetch: mockRefetch,
    })
    render(<AnalyticsClient />)
    expect(screen.queryByTestId('analytics-merchants-section')).toBeNull()
  })
})

describe('Analytics — the window the reader chose', () => {
  it('asks for the stored window on the FIRST request, without asking for the default first', () => {
    window.localStorage.setItem(ANALYTICS_RANGE_STORAGE_KEY, '90d')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenCalledTimes(1)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('90d', 'usd', null)
    expect(screen.getByRole('button', { name: 'Period: Last 90 days' })).toBeTruthy()
  })

  it('asks for the URL period on the FIRST request, ahead of the stored choice', () => {
    window.localStorage.setItem(ANALYTICS_RANGE_STORAGE_KEY, '90d')
    window.history.replaceState(null, '', '/analytics?period=7d')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('7d', 'usd', null)
    expect(screen.getByRole('button', { name: 'Period: Last 7 days' })).toBeTruthy()
  })

  it('asks for the URL agentId on the FIRST request, without a second fetch (#4333)', () => {
    // An agent page's link to /analytics?agentId=<id> opens already filtered:
    // the initialiser reads the URL, so the first request carries it.
    window.history.replaceState(null, '', '/analytics?agentId=agent-research')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenCalledTimes(1)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', 'agent-research')
  })

  it('falls back to the default when nothing is stored and the URL carries no period', () => {
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
  })

  it('ignores a stored value the endpoint would answer 400 to, and still renders', () => {
    window.localStorage.setItem(ANALYTICS_RANGE_STORAGE_KEY, '180d')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a URL period the endpoint would answer 400 to, and falls back to the device', () => {
    window.localStorage.setItem(ANALYTICS_RANGE_STORAGE_KEY, '90d')
    window.history.replaceState(null, '', '/analytics?period=180d')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('90d', 'usd', null)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('remembers the window the reader picks, for this device and in the URL', async () => {
    window.history.replaceState(null, '', '/analytics')
    render(<AnalyticsClient />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Period: Last 30 days' }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Last 7 days' }))
    expect(window.localStorage.getItem(ANALYTICS_RANGE_STORAGE_KEY)).toBe('7d')
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('7d', 'usd', null)
    // The URL mirrors the choice, so a reload or a shared link reopens it —
    // and it is a replaceState write, so the back button still leaves the page.
    expect(window.location.search).toBe('?period=7d')
    expect(screen.getByRole('button', { name: 'Period: Last 7 days' })).toBeTruthy()
  })

  it('offers exactly the three windows the endpoint documents, and marks the chosen one', async () => {
    render(<AnalyticsClient />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Period: Last 30 days' }))
    const radios = screen.getAllByRole('menuitemradio', { name: /Last (7|30|90) days/ })
    expect(radios.map((r) => r.textContent)).toEqual(['Last 7 days', 'Last 30 days', 'Last 90 days'])
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
  })

  it('offers no All time and no custom range — the endpoint takes a rolling range', async () => {
    render(<AnalyticsClient />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Period: Last 30 days' }))
    const labels = screen.getAllByRole('menuitemradio').map((r) => r.textContent)
    expect(labels).not.toContain('All time')
    expect(labels).not.toContain('Custom range')
  })

  it('clears the agent filter from the URL when All agents is picked again', async () => {
    window.history.replaceState(null, '', '/analytics?agentId=agent-research')
    render(<AnalyticsClient />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Agent: Research agent' }))
    await user.click(screen.getByRole('menuitemradio', { name: 'All agents' }))
    expect(window.location.search).not.toContain('agentId')
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
  })
})

describe('Analytics — the currency is the one the Settings surface owns', () => {
  it('sends the preference on the wire and renders the same one in the tiles', () => {
    preferences('EUR')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'eur', null)
    const tile = screen.getByTestId('stat-tile-spent')
    expect(tile.textContent).toMatch(/324,75/)
    expect(tile.textContent).not.toContain('$')
  })

  it('renders USD when the preference is USD, so the two currencies are both covered', () => {
    preferences('USD')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
    expect(screen.getByTestId('stat-tile-spent').textContent).toMatch(/\$324\.75/)
  })

  it('sends sek on the wire for a SEK preference and renders sv-SE figures in the tiles (#3127)', () => {
    preferences('SEK')
    render(<AnalyticsClient />)
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'sek', null)
    const tile = screen.getByTestId('stat-tile-spent')
    expect(tile.textContent).toContain('324,75\u00a0kr')
    expect(tile.textContent).not.toContain('$')
    expect(tile.textContent).not.toContain('€')
  })
})

/**
 * ── Slice E (#2949): the two sections the wire contract parked here ───────
 *
 * `MerchantsTable` and the balance-over-time chart, mounted. What the page
 * is under test for is the GUARDING, not the internals of either component —
 * those suites pin their own behaviour (`MerchantsTable.test.tsx` owns the
 * columns, the kind lines and the link target; the chart's own primitives are
 * pinned at their homes in the design system). The fixtures are the capture
 * harness's again, imported and not re-typed.
 */
import {
  FIXTURE_ANALYTICS_BALANCE_BY_DAY,
  FIXTURE_ANALYTICS_MERCHANTS,
} from '../../../../../scripts/screenshot.mjs'
import { formatAnalyticsValue } from '@/lib/analytics-format'

const FIRST_SNAPSHOT = FIXTURE_ANALYTICS_BALANCE_BY_DAY[0]
const LAST_SNAPSHOT = FIXTURE_ANALYTICS_BALANCE_BY_DAY[FIXTURE_ANALYTICS_BALANCE_BY_DAY.length - 1]

/** Derived from the populated fixture, so the figures stay the harness's and
 *  only the array under test moves — the idiom of SPARSE above. */
const NO_MERCHANTS: AnalyticsOverviewResponse = { ...POPULATED, merchants: [] }
const SHORT_BALANCE: AnalyticsOverviewResponse = {
  ...POPULATED,
  balance_by_day: POPULATED.balance_by_day.slice(0, 2),
}
const LONGER_LAST: AnalyticsOverviewResponse = {
  ...POPULATED,
  balance_by_day: [...POPULATED.balance_by_day.slice(0, -1), { ...LAST_SNAPSHOT, value: '9999.00' }],
}

function settledWith(data: AnalyticsOverviewResponse) {
  return { data, loading: false, failed: false, agentNotFound: false, refetch: mockRefetch }
}

describe('Analytics — the merchants and balance sections (slice E, #2949)', () => {
  it('mounts both sections off the one response the page already has', () => {
    render(<AnalyticsClient />)
    expect(screen.getByTestId('analytics-merchants-section')).toBeTruthy()
    expect(screen.getByTestId('analytics-balance-section')).toBeTruthy()
    expect(mockUseAnalyticsOverview).toHaveBeenCalledTimes(1)
  })

  it('lists the three harness merchants under a heading, in the endpoint’s order', () => {
    render(<AnalyticsClient />)
    const page = screen.getByTestId('analytics-page')
    const heading = within(page).getByRole('heading', { level: 2, name: 'Top merchants' })
    expect(heading).toBeTruthy()
    const rows = Array.from(
      screen.getByTestId('analytics-merchants-section').querySelectorAll('tbody tr'),
    )
    // #4333: an unresolved label reads "Unknown recipient" — no cell renders
    // a 0x… address as a label.
    expect(rows.map((row) => row.querySelectorAll('td')[0].querySelector('span.font-medium')?.textContent)).toEqual([
      FIXTURE_ANALYTICS_MERCHANTS[0].label,
      FIXTURE_ANALYTICS_MERCHANTS[1].label,
      'Unknown recipient',
    ])
  })

  it('renders the chart’s accessible name from the wire rows, not from a typed sentence', () => {
    render(<AnalyticsClient />)
    const svg = screen.getByTestId('analytics-balance-section').querySelector('svg[role="img"]')
    const label = svg?.getAttribute('aria-label') ?? ''
    expect(label).toMatch(/^Balance over 30 days:/)
    expect(label).toContain(`started at ${formatAnalyticsValue(Number(FIRST_SNAPSHOT.value), 'USD')}`)
    expect(label).toContain(`ended at ${formatAnalyticsValue(Number(LAST_SNAPSHOT.value), 'USD')}`)
    // #4333: the movement is a SIGNED net change, not a "gained"/"spent" verb.
    expect(label).toContain('Net change')
    expect(label).not.toMatch(/\b(gained|spent)\b/)
  })

  it('follows the wire: change the last snapshot and the summary sentence changes', () => {
    mockUseAnalyticsOverview.mockReturnValue(settledWith(LONGER_LAST))
    render(<AnalyticsClient />)
    const svg = screen.getByTestId('analytics-balance-section').querySelector('svg[role="img"]')
    // Signed fall: the moved last snapshot (9,999.00) sits below the fixture's
    // actual first one, so the net change reads with a minus, computed from
    // the same rows the sentence is.
    expect(svg?.getAttribute('aria-label')).toContain(
      `Net change -${formatAnalyticsValue(Math.abs(9_999 - Number(FIRST_SNAPSHOT.value)), 'USD')}`,
    )
  })

  it('says the chart is not filtered when the Agent facet is set (#4333)', async () => {
    // The balance series is per-user; an agent-filtered page must say so or
    // the reader reads the OTHER agents' movements as this agent's.
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(agentFacetTrigger())
    await user.click(screen.getByRole('menuitemradio', { name: 'Research agent' }))
    expect(screen.getByTestId('analytics-balance-section').textContent).toMatch(
      /Balance isn’t filtered by agent/,
    )
  })

  it('speaks the chart in the currency the Settings surface owns, as it speaks the tiles', () => {
    preferences('EUR')
    render(<AnalyticsClient />)
    const svg = screen.getByTestId('analytics-balance-section').querySelector('svg[role="img"]')
    const label = svg?.getAttribute('aria-label') ?? ''
    expect(label).toContain(formatAnalyticsValue(Number(LAST_SNAPSHOT.value), 'EUR'))
    expect(label).not.toContain('$')
  })

  it('hands the chart the two-renderings pair, so a phone gets a narrower plot and not a second request', () => {
    const { container } = render(<AnalyticsClient />)
    const section = container.querySelector('[data-testid="analytics-balance-section"]') as HTMLElement
    const charts = Array.from(section.querySelectorAll('[data-testid="area-chart"]'))
    expect(charts).toHaveLength(2)
    const wrappers = charts.map((el) => el.parentElement?.className ?? '')
    expect(wrappers.some((c) => c.includes('hidden') && c.includes('lg:block'))).toBe(true)
    expect(wrappers.some((c) => c.includes('lg:hidden'))).toBe(true)
  })

  it('withholds the merchants table when the endpoint reported no merchant', () => {
    mockUseAnalyticsOverview.mockReturnValue(settledWith(NO_MERCHANTS))
    render(<AnalyticsClient />)
    expect(screen.queryByTestId('analytics-merchants-section')).toBeNull()
    expect(screen.queryByText('Top merchants')).toBeNull()
    expect(screen.getByTestId('analytics-balance-section')).toBeTruthy()
    const agentsSection = screen.getByTestId('analytics-agents-section')
    expect(within(agentsSection).getAllByText('Research agent')).toHaveLength(2)
  })

  it('withholds the chart when the balance series is shorter than the chartable floor', () => {
    // Two snapshots are not a trend: a line through two points agrees with
    // every trend whatsoever and proves none of them, and the floor is the
    // chart system's own constant — the section's OWN guard now that the
    // page-level sparse band is gone (#4333). The merchants table stands.
    mockUseAnalyticsOverview.mockReturnValue(settledWith(SHORT_BALANCE))
    render(<AnalyticsClient />)
    expect(screen.queryByTestId('analytics-balance-section')).toBeNull()
    expect(screen.getByTestId('analytics-merchants-section')).toBeTruthy()
  })

  it('renders neither section in the empty window, where the page answers with its own state', () => {
    mockUseAnalyticsOverview.mockReturnValue({
      data: EMPTY,
      loading: false,
      failed: false,
      agentNotFound: false,
      refetch: mockRefetch,
    })
    const { container } = render(<AnalyticsClient />)
    expect(container.textContent).toMatch(/No agent activity in this range/)
    expect(screen.queryByTestId('analytics-merchants-section')).toBeNull()
    expect(screen.queryByTestId('analytics-balance-section')).toBeNull()
  })

  it('renders neither section on a failed request, which is an error and not an absence', () => {
    mockUseAnalyticsOverview.mockReturnValue({
      data: null,
      loading: false,
      failed: true,
      agentNotFound: false,
      refetch: mockRefetch,
    })
    render(<AnalyticsClient />)
    expect(screen.queryByTestId('analytics-merchants-section')).toBeNull()
    expect(screen.queryByTestId('analytics-balance-section')).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('reports money and never savings, in the two sections as in the tiles', () => {
    render(<AnalyticsClient />)
    const page = screen.getByTestId('analytics-page').textContent ?? ''
    expect(page).not.toMatch(/\bsavings\b/i)
    expect(page).not.toMatch(/\bwallet\b/i)
  })
})

describe('Analytics — the Spending / Revenue switch (#4901)', () => {
  const salesOn = () => merchantServices({ enabled: true, merchantAccount: SALES_ACCOUNT })

  it('shows no switch while merchant services are off, and reads the spend side', () => {
    // The acceptance criterion: with merchant services off the page renders as
    // it does today and no switch is shown — the existing baselines are the
    // pixel half of this assertion.
    render(<AnalyticsClient />)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Revenue' })).toBeNull()
    expect(agentFacetTrigger()).toBeTruthy()
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
    // The revenue side's read is skipped, not merely hidden: its section is
    // not mounted, so the Sales summary is never asked for.
    expect(mockUseSalesSummary).not.toHaveBeenCalled()
  })

  it('shows the switch while merchant services are on, Spending selected', () => {
    mockUseMerchantServices.mockReturnValue(salesOn())
    render(<AnalyticsClient />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Spending', 'Revenue'])
    expect(screen.getByRole('tab', { name: 'Spending' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Revenue' }).getAttribute('aria-selected')).toBe('false')
    // The spend side is still the one on screen, with its own controls.
    expect(agentFacetTrigger()).toBeTruthy()
    expect(screen.getByTestId('analytics-tiles')).toBeTruthy()
  })

  it('switches to revenue: one Sales read, the spend read skipped, the facet hidden', async () => {
    mockUseMerchantServices.mockReturnValue(salesOn())
    mockUseSalesSummary.mockReturnValue(revenue())
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(screen.getByRole('tab', { name: 'Revenue' }))

    // The side is held in the address beside the period.
    expect(new URLSearchParams(window.location.search).get('view')).toBe('revenue')
    // The spend side's request is SKIPPED — the page keeps one request per
    // side, not two.
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith(null, 'usd', null)
    // The revenue side's one read carries the Sales day range for the period.
    const range = mockUseSalesSummary.mock.calls[mockUseSalesSummary.mock.calls.length - 1][0] as {
      from: string
      to: string
    }
    expect(range.from).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(range.to).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(salesRangeDays(range)).toBe(30)

    // The Agent facet is hidden on the revenue side; the link to Sales takes
    // its place.
    expect(screen.queryByRole('button', { name: 'Agent: All agents' })).toBeNull()
    // #5188: the Sales Products table carries each product's revenue, so the link opens that tab.
    expect(screen.getByRole('link', { name: 'View in Sales' }).getAttribute('href')).toBe('/sales?tab=products')

    // The tiles: the total, the count of sales, the average, and what was left
    // out of every total.
    const tiles = screen.getByTestId('analytics-revenue-tiles')
    expect(within(tiles).getByText('Revenue')).toBeTruthy()
    expect(within(tiles).getByText('$2.14')).toBeTruthy()
    expect(within(tiles).getByText('from 4 payments')).toBeTruthy()
    expect(within(tiles).getByText('Sales')).toBeTruthy()
    // Every revenue payment, as the Sales page counts it: 3 sales + 1 without a product.
    expect(within(tiles).getByText('4')).toBeTruthy()
    expect(within(tiles).getByText('from 1 payer')).toBeTruthy()
    expect(within(tiles).getByText('Average sale')).toBeTruthy()
    // The total over every payment counted: $2.14 / 4 (#4981), "per payment".
    expect(within(tiles).getByText('$0.54')).toBeTruthy()
    expect(within(tiles).getByText('per payment')).toBeTruthy()
    expect(within(tiles).getByText('Not counted')).toBeTruthy()
    expect(within(tiles).getByText('$0.50')).toBeTruthy()
    expect(within(tiles).getByText('1 transfer between your accounts')).toBeTruthy()

    // The chart and the by-product card are the SHARED components, fed by the
    // one summary: no new chart or tile component exists for this side.
    expect(screen.getByTestId('analytics-revenue-by-day')).toBeTruthy()
    expect(screen.getByTestId('analytics-revenue-by-product')).toBeTruthy()
    expect(screen.getAllByText('Chat completion').length).toBeGreaterThan(0)
    // #5190: the By product card passes no per-line action, so it renders no
    // action column — "Add to contacts" is the Sales Payers tab's alone.
    expect(screen.queryAllByTestId('breakdown-action-cell')).toHaveLength(0)
    expect(screen.queryByText('Actions')).toBeNull()
    // The spend side's sections are gone with its request.
    expect(screen.queryByTestId('analytics-tiles')).toBeNull()
    expect(screen.queryByTestId('analytics-spend-section')).toBeNull()
  })

  it('counts a Stripe-held sale in the Revenue tiles: Sales is every payment and Average reads the read’s figure (#4981)', async () => {
    window.history.replaceState(null, '', '/analytics?view=revenue')
    mockUseMerchantServices.mockReturnValue(salesOn())
    // One more sale, received in Stripe ($0.01): 4 sales + 1 without a product = 5 payments.
    mockUseSalesSummary.mockReturnValue(
      revenue({
        data: {
          ...REVENUE_SUMMARY,
          revenue_raw: '2150000',
          sales: 4,
          average_sale_raw: '430000',
          received_in_stripe: { count: 1, amount_raw: '10000' },
        },
      }),
    )
    render(<AnalyticsClient />)
    const tiles = screen.getByTestId('analytics-revenue-tiles')
    expect(within(tiles).getByText('$2.15')).toBeTruthy()
    expect(within(tiles).getByText('from 5 payments')).toBeTruthy()
    expect(within(tiles).getByText('5')).toBeTruthy()
    expect(within(tiles).getByText('$0.43')).toBeTruthy()
    expect(within(tiles).getByText('per payment')).toBeTruthy()
    expect(within(tiles).queryByText('per sale')).toBeNull()
  })

  it('keeps the chosen side when the period changes', async () => {
    mockUseMerchantServices.mockReturnValue(salesOn())
    mockUseSalesSummary.mockReturnValue(revenue())
    const user = userEvent.setup()
    render(<AnalyticsClient />)
    await user.click(screen.getByRole('tab', { name: 'Revenue' }))
    await user.click(screen.getByRole('button', { name: 'Period: Last 30 days' }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Last 7 days' }))

    const params = new URLSearchParams(window.location.search)
    expect(params.get('view')).toBe('revenue')
    expect(params.get('period')).toBe('7d')
    expect(screen.getByRole('tab', { name: 'Revenue' }).getAttribute('aria-selected')).toBe('true')
    // The revenue read follows the new period: seven days, not thirty.
    const range = mockUseSalesSummary.mock.calls[mockUseSalesSummary.mock.calls.length - 1][0] as {
      from: string
      to: string
    }
    expect(salesRangeDays(range)).toBe(7)
  })

  it('opens on the side the address names, without spending the other side’s request', () => {
    window.history.replaceState(null, '', '/analytics?view=revenue')
    mockUseMerchantServices.mockReturnValue(salesOn())
    mockUseSalesSummary.mockReturnValue(revenue())
    render(<AnalyticsClient />)
    expect(screen.getByRole('tab', { name: 'Revenue' }).getAttribute('aria-selected')).toBe('true')
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith(null, 'usd', null)
    expect(screen.getByTestId('analytics-revenue')).toBeTruthy()
  })

  it('renders the spend page when the address names revenue but merchant services are off', () => {
    // There is no revenue side to show, so the URL's hint loses to the
    // setting: the page renders exactly as it shipped.
    window.history.replaceState(null, '', '/analytics?view=revenue')
    render(<AnalyticsClient />)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByTestId('analytics-revenue')).toBeNull()
    expect(screen.getByTestId('analytics-tiles')).toBeTruthy()
    expect(mockUseAnalyticsOverview).toHaveBeenLastCalledWith('30d', 'usd', null)
  })

  it('the Revenue tile shows a sum’s sub-cent part as the Sales tile does (#5088): 0.0135 is $0.0135', () => {
    window.history.replaceState(null, '', '/analytics?view=revenue')
    mockUseMerchantServices.mockReturnValue(salesOn())
    mockUseSalesSummary.mockReturnValue(
      revenue({ data: { ...REVENUE_SUMMARY, revenue_raw: '13500', average_sale_raw: '4500' } }),
    )
    render(<AnalyticsClient />)
    const tiles = screen.getByTestId('analytics-revenue-tiles')
    expect(within(tiles).getByText('$0.0135')).toBeTruthy()
    // The same helper the Sales tile reads, so the same figure never shows two ways.
    expect(salesSumText('13500', { currency: 'USD', chainId: 8453, rates: undefined })).toBe('$0.0135')
  })

  it('renders the revenue side’s own loading, empty and error states', () => {
    window.history.replaceState(null, '', '/analytics?view=revenue')
    mockUseMerchantServices.mockReturnValue(salesOn())

    mockUseSalesSummary.mockReturnValue({ data: null, loading: true, failed: false, refetch: vi.fn() })
    const loading = render(<AnalyticsClient />)
    expect(screen.getByTestId('analytics-revenue-skeleton')).toBeTruthy()
    expect(screen.queryByTestId('analytics-revenue-tiles')).toBeNull()
    loading.unmount()

    // A period with nothing in it is one empty state, not four tiles
    // asserting zeros.
    mockUseSalesSummary.mockReturnValue(
      revenue({
        data: {
          ...REVENUE_SUMMARY,
          revenue_raw: '0',
          sales: 0,
          average_sale_raw: '0',
          without_product: { count: 0, amount_raw: '0' },
          own_moves: { count: 0, amount_raw: '0' },
          by_product: [],
          by_day: [],
        },
      }),
    )
    const empty = render(<AnalyticsClient />)
    expect(screen.getByText('No sales in this period')).toBeTruthy()
    expect(screen.queryByTestId('analytics-revenue-tiles')).toBeNull()
    empty.unmount()

    mockUseSalesSummary.mockReturnValue({ data: null, loading: false, failed: true, refetch: vi.fn() })
    render(<AnalyticsClient />)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('Analytics could not load')).toBeTruthy()
    expect(screen.queryByTestId('analytics-revenue-tiles')).toBeNull()
  })

  it('renders a period whose only money moved between the owner’s accounts, rather than calling it empty', () => {
    // Revenue is zero, but the Not counted tile carries the figure: the period
    // is not empty, and hiding it behind an empty state would lose the one
    // fact it has.
    window.history.replaceState(null, '', '/analytics?view=revenue')
    mockUseMerchantServices.mockReturnValue(salesOn())
    mockUseSalesSummary.mockReturnValue(
      revenue({
        data: {
          ...REVENUE_SUMMARY,
          revenue_raw: '0',
          sales: 0,
          average_sale_raw: '0',
          without_product: { count: 0, amount_raw: '0' },
          by_product: [],
          by_day: [],
        },
      }),
    )
    render(<AnalyticsClient />)
    expect(screen.queryByText('No sales in this period')).toBeNull()
    const tiles = screen.getByTestId('analytics-revenue-tiles')
    // Revenue and Average sale are both zero; the own move is the figure.
    expect(within(tiles).getAllByText('$0.00')).toHaveLength(2)
    expect(within(tiles).getByText('$0.50')).toBeTruthy()
    expect(within(tiles).getByText('1 transfer between your accounts')).toBeTruthy()
  })
})
