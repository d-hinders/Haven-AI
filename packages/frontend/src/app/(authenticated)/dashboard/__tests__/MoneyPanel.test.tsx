/**
 * MoneyPanel unit tests (#3807). The panel is a pure render of the overview
 * wire, so these pin the money-clarity rules at the component boundary —
 * the headless equivalent of the rendered captures (repo closeout rule:
 * a logic-only change gets a vitest pin, not a screenshot).
 *
 * Round-2 design review (2026-10-09): the spending breakdown must RECONCILE
 * with its own headline. Revoked agents' 30-day spend sits inside
 * `spend.d30.net` but has no agent row on the wire — an unattributed
 * remainder renders as an "Agents since removed" row so the total the card
 * states is never contradicted by its own rows.
 */

import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import MoneyPanel from '../MoneyPanel'
import { seriesColorForAgent } from '@/lib/avatar-tint'
import { hasEntered } from '@/lib/entry-latch'
import type {
  DashboardAgentPreview,
  DashboardOverviewResponse,
  DashboardSinceResponse,
} from '@/types/dashboard'

const baseProps = {
  loading: false,
  unavailable: false,
  currency: 'USD' as const,
  totalFiat: 0,
  changeAvailable: false,
  sekChangeUnavailable: false,
  changeUnavailable: false,
  changeAmount: null,
  changePercent: 0,
  hasAccounts: true,
  hasFunds: true,
  fundingStateKnown: true,
  watchingForDeposit: false,
  requiresOtherDevice: false,
  showSpending: true,
  onReceive: vi.fn(),
  onSend: vi.fn(),
}

function agent(id: string, name: string, d30NetUsd: number, tint = 1): DashboardAgentPreview {
  return {
    id,
    name,
    status: 'active',
    // #4431: the overview always carries the agent's stored tint; the split
    // bar and the legend dot read it.
    avatarTint: tint,
    accountId: null,
    accountName: null,
    accountChainId: 8453, budgetEndedAt: null,
    allowances: [],
    budgets: [],
    receivedSubBudgets: [],
    stats: {
      d7: {
        gross: { usd: 0, eur: 0, sek: 0 },
        net: { usd: 0, eur: 0, sek: 0 },
        approx: false,
        payments: 0,
        refusals: { budget: 0, expired: 0, scope: 0, failed: 0, haven: 0 },
      },
      d30: {
        gross: { usd: 0, eur: 0, sek: 0 },
        net: { usd: d30NetUsd, eur: 0, sek: 0 },
        approx: false,
        payments: 0,
        refusals: { budget: 0, expired: 0, scope: 0, failed: 0, haven: 0 },
      },
      lastPaymentAt: null,
      lastCounterparty: null,
    },
  }
}

function overview(overrides: {
  d30NetUsd: number
  d30NetSek?: number
  /** #4288: the pre-sweep gross the "—" test reads; omitted = 0. */
  d30GrossUsd?: number
  d30Approx?: boolean
  /** #4165: the server's per-currency "≈" decision; omitted = an older backend. */
  d30ApproxByCurrency?: { usd: boolean; eur: boolean; sek: boolean }
  d30UnpricedByCurrency?: { usd: boolean; eur: boolean; sek: boolean }
  agents: DashboardAgentPreview[]
}): DashboardOverviewResponse {
  return {
    totals: { usd: 0, eur: 0 },
    change: {
      available: false,
      usdAmount: 0,
      eurAmount: 0,
      usdPercent: 0,
      eurPercent: 0,
    },
    actionableApprovals: 0,
    pendingApprovals: 0,
    onboardingProgress: { hasFirstAgentPayment: false },
    agents: overrides.agents,
    agentCount: { active: overrides.agents.length, paused: 0, pending_approval: 0 },
    accounts: [],
    spotRates: {},
    spend: {
      scope: 'mainnet',
      d7: {
        gross: { usd: 0, eur: 0, sek: 0 },
        net: { usd: 0, eur: 0, sek: 0 },
        approx: false,
        payments: 0,
        distinctMerchants: 0,
        budgetStops: 0,
      },
      d30: {
        gross: { usd: overrides.d30GrossUsd ?? 0, eur: 0, sek: 0 },
        net: { usd: overrides.d30NetUsd, eur: 0, sek: overrides.d30NetSek ?? 0 },
        approx: overrides.d30Approx ?? false,
        ...(overrides.d30ApproxByCurrency ? { approxByCurrency: overrides.d30ApproxByCurrency } : {}),
        ...(overrides.d30UnpricedByCurrency ? { unpricedByCurrency: overrides.d30UnpricedByCurrency } : {}),
        payments: 0,
        distinctMerchants: 0,
        budgetStops: 0,
      },
      topMerchant7d: null,
      failedIntents7d: 0,
      balance_by_day: [],
    },
  }
}

describe('MoneyPanel — spending breakdown reconciles with the headline (#3807 round-2 review)', () => {
  it('names the unattributed remainder when the total carries spend no row accounts for', () => {
    // Two active agents at 17.485 each (34.97 attributed) against a 51.76
    // total — the 16.79 difference is removed agents' spend.
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 51.76,
          agents: [agent('a1', 'Research agent', 17.485), agent('a2', 'Data-feed agent', 17.485)],
        })}
      />,
    )

    const row = screen.getByText('Agents since removed').closest('div')
    expect(row).not.toBeNull()
    expect(row).toHaveTextContent('$16.79')
  })

  it('re-priced USDC in USD carries no ≈ — on the total or the remainder (#4165)', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 51.76,
          d30Approx: true,
          d30ApproxByCurrency: { usd: false, eur: true, sek: true },
          agents: [agent('a1', 'Research agent', 17.485), agent('a2', 'Data-feed agent', 17.485)],
        })}
      />,
    )

    const row = screen.getByText('Agents since removed').closest('div')
    expect(row).not.toHaveTextContent('\u2248')
    expect(screen.queryByTitle("Converted at today's rate")).not.toBeInTheDocument()
  })

  it('marks the total and the remainder ≈ in another currency, where the conversion changes the number', () => {
    render(
      <MoneyPanel
        {...baseProps}
        currency="SEK"
        overview={overview({
          d30NetUsd: 51.76,
          d30NetSek: 556.94,
          d30Approx: true,
          d30ApproxByCurrency: { usd: false, eur: true, sek: true },
          agents: [agent('a1', 'Research agent', 0), agent('a2', 'Data-feed agent', 0)].map((row) => ({
            ...row,
            stats: { ...row.stats, d30: { ...row.stats.d30, net: { usd: 0, eur: 0, sek: 188.14 } } },
          })),
        })}
      />,
    )

    const row = screen.getByText('Agents since removed').closest('div')
    expect(row).toHaveTextContent('\u2248')
    expect(screen.getAllByTitle("Converted at today's rate").length).toBeGreaterThan(1)
  })

  it('falls back to the provenance flag when an older backend sends no per-currency decision', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 51.76,
          d30Approx: true,
          agents: [agent('a1', 'Research agent', 17.485), agent('a2', 'Data-feed agent', 17.485)],
        })}
      />,
    )

    const row = screen.getByText('Agents since removed').closest('div')
    expect(row).toHaveTextContent('\u2248')
  })

  it('an unpriced 30-day total says so in words, and with nothing priced reads "—", never "$0.00" (#4165)', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 0,
          d30Approx: true,
          d30ApproxByCurrency: { usd: false, eur: false, sek: false },
          d30UnpricedByCurrency: { usd: true, eur: false, sek: false },
          agents: [],
        })}
      />,
    )

    expect(screen.getByText('Some amounts couldn’t be valued and aren’t included.')).toBeInTheDocument()
    // The spend half's headline — not the balance half, which has its own $0.00.
    const spending = screen.getByText('Agent spending, last 30 days').parentElement!
    expect(spending).not.toHaveTextContent('$0.00')
    expect(within(spending).getByText('\u2014')).toBeInTheDocument()
    expect(spending).not.toHaveTextContent('\u2248')
  })

  it('priced rows that net to 0 through sweep netting render "$0.00" plus the note, not an em dash (#4288)', () => {
    // Partly unpriced AND gross > 0: rows were priced (gross carries the
    // pre-sweep fiat), the netting only zeroed the NET. The total was
    // decided, it just nets to nothing — "—" would claim the window was
    // unknown. The old net-based test rendered "—" here.
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 0,
          d30GrossUsd: 25,
          d30Approx: true,
          d30ApproxByCurrency: { usd: false, eur: false, sek: false },
          d30UnpricedByCurrency: { usd: true, eur: false, sek: false },
          agents: [],
        })}
      />,
    )

    const spending = screen.getByText('Agent spending, last 30 days').parentElement!
    expect(spending).toHaveTextContent('$0.00')
    expect(spending).not.toHaveTextContent('\u2248$0.00')
    expect(screen.getByText('Some amounts couldn’t be valued and aren’t included.')).toBeInTheDocument()
    expect(within(spending).queryByText('\u2014')).not.toBeInTheDocument()
  })

  it('renders no remainder row when the agent rows already account for the total', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 34.97,
          agents: [agent('a1', 'Research agent', 17.485), agent('a2', 'Data-feed agent', 17.485)],
        })}
      />,
    )

    expect(screen.queryByText('Agents since removed')).not.toBeInTheDocument()
  })

  it('holds a cent-level remainder back — rounding is not a hidden agent', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 34.971,
          agents: [agent('a1', 'Research agent', 17.485), agent('a2', 'Data-feed agent', 17.485)],
        })}
      />,
    )

    expect(screen.queryByText('Agents since removed')).not.toBeInTheDocument()
  })
})

describe('MoneyPanel — spending half to the mockup (#3902)', () => {
  const twoAgents = () =>
    overview({
      d30NetUsd: 34.97,
      agents: [agent('a1', 'Research agent', 17.485), agent('a2', 'Data-feed agent', 17.485)],
    })

  const follows = (a: Element, b: Element) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('labels the half "Agent spending, last 30 days" and keeps it the section heading', () => {
    render(<MoneyPanel {...baseProps} overview={twoAgents()} />)

    const heading = screen.getByRole('heading', { name: 'Agent spending, last 30 days' })
    expect(heading.textContent).toBe('Agent spending, last 30 days')
    expect(heading.closest('section')).toHaveAttribute('aria-label', 'Spending')
    expect(heading).toHaveClass('text-[var(--v2-ink-2)]')
  })

  it('orders label, total, split bar, then the counts', () => {
    render(<MoneyPanel {...baseProps} overview={twoAgents()} />)

    const label = screen.getByRole('heading', { name: 'Agent spending, last 30 days' })
    const total = within(screen.getByRole('region', { name: 'Spending' })).getByText('$34.97', {
      selector: 'span.text-2xl',
    })
    const bar = screen.getByTestId('spending-split-bar')
    const counts = screen.getByTestId('spending-counts')

    expect(follows(label, total)).toBe(true)
    expect(follows(total, bar)).toBe(true)
    expect(follows(bar, counts)).toBe(true)
    // Left-aligned below the label: no justify-between row pushing it right.
    expect(total.closest('.justify-between')).toBeNull()
  })

  it('puts Payments, Merchants and Stopped by budget below a hairline divider', () => {
    render(<MoneyPanel {...baseProps} overview={twoAgents()} />)

    const counts = screen.getByTestId('spending-counts')
    expect(counts).toHaveClass('border-t', 'border-[var(--v2-border)]')
    // #3902 design review: the gap above the rule is padding on the pinned
    // wrapper, so it survives `lg:mt-auto` resolving to 0 — never a margin on
    // the ruled element itself.
    expect(counts.parentElement).toHaveClass('pt-5', 'lg:mt-auto')
    expect(counts.className).not.toMatch(/(^|\s)(lg:)?mt-/)
    for (const name of ['Payments', 'Merchants', 'Stopped by budget']) {
      expect(within(counts).getByText(name)).toBeInTheDocument()
    }
  })

  it('shows the muted "Agent spending" label before the first payment', () => {
    render(<MoneyPanel {...baseProps} noPaymentsYet overview={overview({ d30NetUsd: 0, agents: [] })} />)

    const heading = screen.getByRole('heading', { name: 'Agent spending' })
    expect(heading.textContent).toBe('Agent spending')
    expect(heading).toHaveClass('text-[var(--v2-ink-2)]')
    expect(screen.getByText(/After your agents/)).toBeInTheDocument()
    expect(screen.queryByTestId('spending-counts')).not.toBeInTheDocument()
  })
})

describe('MoneyPanel — the balance figures say what they measure (#3977)', () => {
  it('the sparkline aria-label names the UTC days the series is dated by', () => {
    // The snapshot rows are UTC-dated (builder's choice (b) on #3977), so the
    // label must not read like the Activity card's local-day windows beside
    // it. The empty-state variant carries the same qualifier — the flat
    // placeholder renders with < 3 measured days, and this fixture has none.
    render(
      <MoneyPanel
        {...baseProps}
        currency="USD"
        totalFiat={0}
        overview={overview({ d30NetUsd: 0, agents: [] })}
      />,
    )
    expect(screen.getByRole('img', { name: 'Balance over the last 30 UTC days. No snapshots yet.' })).toBeInTheDocument()
  })
})

/** The lucide glyph a button leads with (#4639) — `lucide-<name>` on its first svg. */
const leadingGlyph = (button: HTMLElement) => {
  const svg = button.firstElementChild
  if (!svg || svg.tagName.toLowerCase() !== 'svg') return null
  return Array.from(svg.classList).find((c) => c.startsWith('lucide-') && c !== 'lucide-icon') ?? null
}

describe('MoneyPanel — Send and Receive lead with the direction marks (#4639)', () => {
  it('Send leads with ArrowUp and Receive with ArrowDown, the DirectionMark glyphs', () => {
    render(<MoneyPanel {...baseProps} usdcFunded overview={null} />)
    expect(leadingGlyph(screen.getByRole('button', { name: 'Send' }))).toBe('lucide-arrow-up')
    expect(leadingGlyph(screen.getByRole('button', { name: 'Receive' }))).toBe('lucide-arrow-down')
  })
})

describe('MoneyPanel — the ONE primary-button rule (#4167)', () => {
  const receive = () => screen.getByRole('button', { name: 'Receive' })
  const send = () => screen.getByRole('button', { name: 'Send' })

  it('keeps "Send" primary and enabled while the funding state is unknown', () => {
    // `usdcFunded` null (loading, or the read failed): never read as empty —
    // the card does not flip on a load-shaped condition.
    render(<MoneyPanel {...baseProps} overview={null} />)

    expect(send()).toHaveClass('bg-[var(--v2-brand)]')
    expect(send()).toBeEnabled()
    expect(receive()).not.toHaveClass('bg-[var(--v2-brand)]')
  })

  it('makes "Send" primary once the account holds USDC', () => {
    render(<MoneyPanel {...baseProps} usdcFunded overview={null} />)

    expect(send()).toHaveClass('bg-[var(--v2-brand)]')
    expect(send()).toBeEnabled()
    expect(receive()).not.toHaveClass('bg-[var(--v2-brand)]')
    expect(receive()).toHaveClass('border-[var(--v2-border-strong)]')
  })

  it('makes "Receive" primary and disables "Send" when the account is known empty', () => {
    render(<MoneyPanel {...baseProps} usdcFunded={false} overview={null} />)

    expect(receive()).toHaveClass('bg-[var(--v2-brand)]')
    expect(send()).toBeDisabled()
    expect(send()).not.toHaveClass('bg-[var(--v2-brand)]')
  })

  it('steps "Receive" down to ghost while the first-run guide owns the primary (#3902, #4167)', () => {
    render(<MoneyPanel {...baseProps} usdcFunded={false} receiveSecondary overview={null} />)

    expect(receive()).toHaveClass('border-[var(--v2-border-strong)]')
    expect(receive()).not.toHaveClass('bg-[var(--v2-brand)]')
    expect(send()).toBeDisabled()
  })
})

describe('MoneyPanel — the legend dots are the chart SeriesSwatch (#4426)', () => {
  // The money card hand-built its list dots beside the chart's own
  // `SeriesSwatch`. They are `SeriesSwatch` now, keeping the agreed
  // mockup's small SQUARE (#3901, Refs #3897) through `shape="square"`, so
  // the card's pixels do not move. Mutation: hand-build any row's dot again
  // → that row has no `series-swatch` → red; drop `shape="square"` → the
  // row's swatch is round → red.
  const expectSquareSwatch = (dt: Element, background: string) => {
    const swatch = within(dt as HTMLElement).getByTestId('series-swatch')
    expect(swatch.className.split(/\s+/)).toEqual(expect.arrayContaining(['h-2', 'w-2', 'rounded-sm']))
    expect(swatch.className).not.toContain('rounded-full')
    expect(swatch.style.backgroundColor).toBe(background)
  }

  it('keys each agent row, and the removed-agents remainder, with a small square SeriesSwatch', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 51.76,
          agents: [agent('a1', 'Research agent', 17.485, 1), agent('a2', 'Data-feed agent', 17.485, 2)],
        })}
      />,
    )
    const spending = screen.getByRole('region', { name: 'Spending' })
    const terms = spending.querySelectorAll('dl dt')
    expect(terms.length).toBe(3) // two agents + "Agents since removed"
    // #4431: each dot wears the agent's STORED tint. The two fixture names
    // hash alike (both 6), so the pair being two different colours is the
    // rule the epic changed.
    expectSquareSwatch(terms[0]!, seriesColorForAgent({ name: 'Research agent', avatarTint: 1 }))
    expectSquareSwatch(terms[1]!, seriesColorForAgent({ name: 'Data-feed agent', avatarTint: 2 }))
    expect(terms[0]!.querySelector('[data-testid="series-swatch"]')!.getAttribute('style')).not.toBe(
      terms[1]!.querySelector('[data-testid="series-swatch"]')!.getAttribute('style'),
    )
    expect(terms[2]).toHaveTextContent('Agents since removed')
    expectSquareSwatch(terms[2]!, 'var(--v2-ink-3)')
  })

  it('keys the "N other agents" row past the top three with the same square SeriesSwatch', () => {
    // Five spending agents: the list names the top three and folds the rest
    // into one "2 other agents" row — the branch the two-agent fixture above
    // never reaches.
    const agents = [
      agent('a1', 'Research agent', 20),
      agent('a2', 'Data-feed agent', 15),
      agent('a3', 'Ops agent', 10),
      agent('a4', 'Billing agent', 5),
      agent('a5', 'Support agent', 2),
    ]
    render(<MoneyPanel {...baseProps} overview={overview({ d30NetUsd: 52, agents })} />)
    const spending = screen.getByRole('region', { name: 'Spending' })
    const other = Array.from(spending.querySelectorAll('dl dt')).find((dt) =>
      /2 other agents/.test(dt.textContent ?? ''),
    )
    expect(other, 'no "2 other agents" row').toBeDefined()
    expectSquareSwatch(other!, 'var(--v2-ink-3)')
  })
})

describe('MoneyPanel — "Since your last visit" (#4709)', () => {
  const sinceFigures = (overrides: Partial<DashboardSinceResponse> = {}): DashboardSinceResponse => ({
    after: '2026-11-02T10:00:00.000Z',
    through: '2026-11-03T10:00:00.000Z',
    timeWord: 'Since yesterday',
    currency: 'USD',
    payments: 3,
    net: 4.2,
    agents: [{ id: 'a1', name: 'Research agent', netSpend: 4.2, payments: 3 }],
    ...overrides,
  })

  it('renders the line ABOVE the 7-day sentence, in the header subtitle', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({ d30NetUsd: 0, agents: [] })}
        since={sinceFigures()}
        sincePrevious="2026-11-02T10:00:00.000Z"
      />,
    )

    const header = screen.getByRole('heading', { name: 'Dashboard' }).closest('header')!
    const subtitle = header.querySelector('p')!
    const lines = Array.from(subtitle.querySelectorAll('span.block')).map((span) => span.textContent)
    expect(lines[0]).toBe('Since yesterday, Research agent made 3 payments for $4.20.')
    expect(lines[1]).toBe('No agent payments in the last 7 days.')
  })

  // #4839: the owner's production case — every payment of the 7-day window
  // happened since yesterday, so the Since line would repeat the 7-day one.
  const withSevenDay = (payments: number) => {
    const base = overview({ d30NetUsd: 0, agents: [] })
    return {
      ...base,
      activityWindowStart: '2026-10-28T12:00:00.000Z',
      spend: { ...base.spend, d7: { ...base.spend.d7, payments } },
    }
  }
  const headerLines = () => {
    const header = screen.getByRole('heading', { name: 'Dashboard' }).closest('header')!
    return Array.from(header.querySelector('p')!.querySelectorAll('span.block')).map((span) => span.textContent)
  }

  it('#4839: hides the Since line when it would only repeat the 7-day sentence', () => {
    render(
      <MoneyPanel {...baseProps} overview={withSevenDay(3)} since={sinceFigures()} sincePrevious="2026-11-02T10:00:00.000Z" />,
    )
    const lines = headerLines()
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toMatch(/^Since /)
    expect(lines[0]).toMatch(/in the last 7 days\.$/)
  })

  it('#4839: keeps both lines when the Since window holds fewer payments than the 7 days', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={withSevenDay(3)}
        since={sinceFigures({ payments: 2, agents: [{ id: 'a1', name: 'Research agent', netSpend: 4.2, payments: 2 }] })}
        sincePrevious="2026-11-02T10:00:00.000Z"
      />,
    )
    const lines = headerLines()
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('Since yesterday, Research agent made 2 payments for $4.20.')
  })

  it('shows no line on a first ever visit (no previous marker)', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({ d30NetUsd: 0, agents: [] })}
        since={sinceFigures()}
        sincePrevious={null}
      />,
    )

    const header = screen.getByRole('heading', { name: 'Dashboard' }).closest('header')!
    expect(header.textContent).not.toContain('Since ')
    expect(header.textContent).toContain('No agent payments in the last 7 days.')
  })

  it('shows no line when the figures are absent (nothing since, or a failed read)', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({ d30NetUsd: 0, agents: [] })}
        since={null}
        sincePrevious="2026-11-02T10:00:00.000Z"
      />,
    )

    const header = screen.getByRole('heading', { name: 'Dashboard' }).closest('header')!
    expect(header.textContent).not.toContain('Since ')
    expect(header.textContent).toContain('No agent payments in the last 7 days.')
  })
})

/**
 * The agent rows are one column (#5194): the named agents, "N other agents"
 * and "Agents since removed" decide their decimals together, four on every
 * row when any of them is under half a cent. The headline above them is a
 * standalone figure and stays at two.
 */
describe('MoneyPanel — the agent rows under half a cent (#5194)', () => {
  /** [label, figure] of every row in the split list, in order. */
  function rows(): Array<[string, string]> {
    const spending = screen.getByRole('region', { name: 'Spending' })
    return Array.from(spending.querySelectorAll('dl > div')).map((row) => [
      row.querySelector('dt')!.textContent ?? '',
      row.querySelector('dd')!.textContent ?? '',
    ])
  }

  /** The 30-day headline figure: the first money figure of the Spending half. */
  function headline(): string {
    const spending = screen.getByRole('region', { name: 'Spending' })
    return spending.querySelector('h2')!.nextElementSibling!.textContent ?? ''
  }

  it('prints four decimals on every row when one agent is under half a cent, the headline stays two', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 12.5014,
          agents: [agent('a1', 'Research agent', 12.4983), agent('a2', 'Data-feed agent', 0.0031)],
        })}
      />,
    )
    expect(rows()).toEqual([
      ['Research agent', '$12.4983'],
      ['Data-feed agent', '$0.0031'],
    ])
    expect(headline()).toBe('$12.50')
  })

  it('prints two decimals on every row when no row is under half a cent', () => {
    render(
      <MoneyPanel
        {...baseProps}
        overview={overview({
          d30NetUsd: 12.5163,
          agents: [agent('a1', 'Research agent', 12.4983), agent('a2', 'Data-feed agent', 0.018)],
        })}
      />,
    )
    expect(rows()).toEqual([
      ['Research agent', '$12.50'],
      ['Data-feed agent', '$0.02'],
    ])
    expect(headline()).toBe('$12.52')
  })

  it('carries the four decimals onto "N other agents" and "Agents since removed"', () => {
    // Five spending agents and a removed agent's 16.79 inside the total: the
    // third named row is under half a cent, so every row prints four.
    const agents = [
      agent('a1', 'Research agent', 20),
      agent('a2', 'Data-feed agent', 12.4983),
      agent('a3', 'Ops agent', 0.0031),
      agent('a4', 'Billing agent', 0.002),
      agent('a5', 'Support agent', 0.001),
    ]
    render(<MoneyPanel {...baseProps} overview={overview({ d30NetUsd: 49.2944, agents })} />)
    expect(rows()).toEqual([
      ['Research agent', '$20.0000'],
      ['Data-feed agent', '$12.4983'],
      ['Ops agent', '$0.0031'],
      ['2 other agents', '$0.0030'],
      ['Agents since removed', '$16.7900'],
    ])
    expect(headline()).toBe('$49.29')
  })

  it('counts the "N other agents" figure in the decision: it alone under half a cent raises every row', () => {
    const agents = [
      agent('a1', 'Research agent', 20),
      agent('a2', 'Data-feed agent', 15),
      agent('a3', 'Ops agent', 10),
      agent('a4', 'Billing agent', 0.003),
    ]
    render(<MoneyPanel {...baseProps} overview={overview({ d30NetUsd: 45.003, agents })} />)
    expect(rows()).toEqual([
      ['Research agent', '$20.0000'],
      ['Data-feed agent', '$15.0000'],
      ['Ops agent', '$10.0000'],
      ['1 other agent', '$0.0030'],
    ])
    expect(headline()).toBe('$45.00')
  })

  it('decides over the rows rendered, not over every agent: folded agents under half a cent do not raise the column', () => {
    // Each folded agent is under half a cent, but no ROW is: their sum reads
    // $0.01. Deciding over all agents would print four decimals everywhere.
    const agents = [
      agent('a1', 'Research agent', 20),
      agent('a2', 'Data-feed agent', 15),
      agent('a3', 'Ops agent', 10),
      agent('a4', 'Billing agent', 0.004),
      agent('a5', 'Support agent', 0.004),
    ]
    render(<MoneyPanel {...baseProps} overview={overview({ d30NetUsd: 45.008, agents })} />)
    expect(rows()).toEqual([
      ['Research agent', '$20.00'],
      ['Data-feed agent', '$15.00'],
      ['Ops agent', '$10.00'],
      ['2 other agents', '$0.01'],
    ])
  })

  it('raises an "N other agents" figure that is itself at or above half a cent', () => {
    // The two folded agents add up to 0.006, which alone would print $0.01:
    // the named row under half a cent is what raises it to four.
    const agents = [
      agent('a1', 'Research agent', 20),
      agent('a2', 'Data-feed agent', 12.4983),
      agent('a3', 'Ops agent', 0.004),
      agent('a4', 'Billing agent', 0.003),
      agent('a5', 'Support agent', 0.003),
    ]
    render(<MoneyPanel {...baseProps} overview={overview({ d30NetUsd: 32.5083, agents })} />)
    expect(rows()).toEqual([
      ['Research agent', '$20.0000'],
      ['Data-feed agent', '$12.4983'],
      ['Ops agent', '$0.0040'],
      ['2 other agents', '$0.0060'],
    ])
  })

  it('keeps "N other agents" and "Agents since removed" at two when no row is under half a cent', () => {
    const agents = [
      agent('a1', 'Research agent', 20),
      agent('a2', 'Data-feed agent', 15),
      agent('a3', 'Ops agent', 10),
      agent('a4', 'Billing agent', 5),
      agent('a5', 'Support agent', 2),
    ]
    render(<MoneyPanel {...baseProps} overview={overview({ d30NetUsd: 68.79, agents })} />)
    expect(rows()).toEqual([
      ['Research agent', '$20.00'],
      ['Data-feed agent', '$15.00'],
      ['Ops agent', '$10.00'],
      ['2 other agents', '$7.00'],
      ['Agents since removed', '$16.79'],
    ])
  })
})

describe('MoneyPanel — the "since yesterday" amount under half a cent (#5194)', () => {
  function changeLine(changeAmount: number, changePercent: number): string {
    render(
      <MoneyPanel
        {...baseProps}
        totalFiat={100}
        changeAvailable
        changeAmount={changeAmount}
        changePercent={changePercent}
        overview={overview({ d30NetUsd: 0, agents: [] })}
      />,
    )
    return screen.getByText(/since yesterday \(UTC\)$/).textContent ?? ''
  }

  // The percent half is not this rule's: `signDisplay: 'exceptZero'` drops
  // the sign of a percentage that rounds to 0.00.
  it('reads a gain under half a cent at four decimals', () => {
    expect(changeLine(0.003, 0.003)).toBe('+$0.0030 (0.00%) since yesterday (UTC)')
  })

  it('reads a loss under half a cent at four decimals', () => {
    expect(changeLine(-0.003, -0.003)).toBe('-$0.0030 (0.00%) since yesterday (UTC)')
  })

  it('reads "<" for a change under the four-decimal floor', () => {
    expect(changeLine(0.00002, 0)).toBe('+<$0.0001 (0.00%) since yesterday (UTC)')
  })

  it('keeps no change at "$0.00" with no sign', () => {
    expect(changeLine(0, 0)).toBe('$0.00 (0.00%) since yesterday (UTC)')
  })

  it('keeps a change of a cent or more at two decimals', () => {
    expect(changeLine(12.34, 1.23)).toBe('+$12.34 (+1.23%) since yesterday (UTC)')
  })
})

/**
 * #5195: the balance total is a booked figure, per value (`formatFiatDisplay`):
 * two decimals, four only under half a cent. A total that needs four does
 * not count up; any other total counts as before, every frame at two.
 */
describe('MoneyPanel — the balance total under half a cent (#5195)', () => {
  const USER = 'user-5195'

  function setReducedMotion(reduce: boolean) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: reduce && query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  }

  // A hand-driven animation clock: frames run only when the test says so.
  let now = 0
  let queued: Array<(t: number) => void> = []
  function runFrames(ms: number) {
    const steps = Math.ceil(ms / 16)
    for (let i = 0; i < steps; i++) {
      now += 16
      const callbacks = queued
      queued = []
      act(() => {
        for (const cb of callbacks) cb(now)
      })
    }
  }

  beforeEach(() => {
    setReducedMotion(false)
    window.sessionStorage.clear()
    now = 0
    queued = []
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      queued.push(cb)
      return queued.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    setReducedMotion(true)
    window.sessionStorage.clear()
  })

  /** The headline figure of the Balance half. */
  function total(): string {
    const balance = screen.getByRole('region', { name: 'Balance' })
    return balance.querySelector('p.text-4xl')!.textContent ?? ''
  }

  function panel(totalFiat: number, currency: 'USD' | 'SEK' = 'USD') {
    return render(
      <MoneyPanel
        {...baseProps}
        currency={currency}
        totalFiat={totalFiat}
        countUpUserId={USER}
        overview={overview({ d30NetUsd: 0, agents: [] })}
      />,
    )
  }

  it('shows a total under half a cent at once, at four decimals, with no count-up', () => {
    panel(0.0031)
    // The very first render is the end value: no frame of $0.00.
    expect(total()).toBe('$0.0031')
    // The count never starts: nothing asked for an animation frame.
    expect(window.requestAnimationFrame).not.toHaveBeenCalled()
    runFrames(700)
    expect(total()).toBe('$0.0031')
  })

  it('a total under half a cent uses the entrance up, as a zero balance does', () => {
    panel(0.0031)
    expect(hasEntered('count-up', USER)).toBe(true)
  })

  it('reads "<" for a total under the four-decimal floor, and keeps the currency voice', () => {
    const view = panel(0.00002)
    expect(total()).toBe('<$0.0001')
    view.unmount()
    panel(0.0031, 'SEK')
    expect(total()).toBe('0,0031\u00a0kr')
  })

  it('any other total still counts up on the entrance, every frame at two decimals', () => {
    // 0.02 is at or above half a cent, so it counts; its first frames are
    // under half a cent and must still read two decimals, never four and
    // never the floor string.
    panel(0.02)
    expect(window.requestAnimationFrame).toHaveBeenCalled()
    const seen = [total()]
    for (let i = 0; i < 45; i++) {
      runFrames(16)
      seen.push(total())
    }
    expect(seen[0]).toBe('$0.00')
    expect(seen[1]).toBe('$0.00')
    for (const text of seen) expect(text).toMatch(/^\$0\.0[0-2]$/)
    expect(seen).toContain('$0.01')
    expect(seen[seen.length - 1]).toBe('$0.02')
  })

  it('a total of half a cent or more reads two decimals, rounded to nearest', () => {
    setReducedMotion(true)
    panel(12.4983)
    expect(total()).toBe('$12.50')
  })

  it('a zero total reads $0.00', () => {
    panel(0)
    expect(total()).toBe('$0.00')
  })
})

describe('MoneyPanel — the sparkline\u2019s spoken range, per value (#5195)', () => {
  function withSeries(values: number[]) {
    const data = overview({ d30NetUsd: 0, agents: [] })
    data.spend!.balance_by_day = values.map((value, index) => ({
      snapshotDate: `2026-12-${String(10 + index).padStart(2, '0')}`,
      totalUsd: value,
      totalEur: value,
      totalSek: value,
    })) as NonNullable<DashboardOverviewResponse['spend']>['balance_by_day']
    render(<MoneyPanel {...baseProps} currency="USD" totalFiat={0} overview={data} />)
    return screen.getByTestId('money-card-sparkline').querySelector('[role="img"]')!.getAttribute('aria-label')
  }

  it('each figure decides for itself: four under half a cent beside two', () => {
    expect(withSeries([0.0031, 5, 12.4983])).toBe(
      'Balance over the last 30 UTC days, from $0.0031 to $12.50.',
    )
  })

  it('reads "<" for a figure under the four-decimal floor', () => {
    expect(withSeries([12, 5, 0.00002])).toBe('Balance over the last 30 UTC days, from $12.00 to <$0.0001.')
  })

  it('keeps two decimals when neither end is under half a cent', () => {
    expect(withSeries([0.018, 5, 1234.5612])).toBe('Balance over the last 30 UTC days, from $0.02 to $1,234.56.')
  })
})

