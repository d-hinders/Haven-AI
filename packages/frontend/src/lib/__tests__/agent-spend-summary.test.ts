/**
 * #4097 — the Agents tab's budget snapshot line, over
 * `lib/agent-spend-summary.ts`: the shared-period total in token units, the
 * mixed-period fallback ("5 agents with budgets"), the no-budget framing,
 * mixed tokens summed through the #3803 spot rates, and a missing rate never
 * producing a guessed figure.
 */
import { describe, expect, it } from 'vitest'
import { agentSpendSummaryLine } from '../agent-spend-summary'
import type { DashboardAgent } from '@/components/haven'

function budgetAgent(
  overrides: Partial<DashboardAgent> & { budgets?: DashboardAgent['budgets'] },
): DashboardAgent {
  return {
    id: 'agent-1',
    name: 'Research agent',
    status: 'active',
    accountId: 'safe-1',
    budgets: [
      {
        id: 'budget-1',
        delegationHash: '0xabc',
        chainId: 8453,
        tokenAddress: '0x' + 'aa'.repeat(20),
        tokenSymbol: 'USDC',
        decimals: 6,
        budgetAtomic: '5000000', // 5 USDC per day
        periodSeconds: 86_400,
        startDate: '2026-10-01T00:00:00Z',
        expiresAt: '2026-11-01T00:00:00Z',
        periodEnd: '2026-10-20T00:00:00Z',
      },
    ],
    ...overrides,
  } as DashboardAgent
}

describe('agentSpendSummaryLine (#4097)', () => {
  it('a shared daily period sums the caps in token units', () => {
    // Two agents, 5 + 22.01 USDC per day each.
    const agents = [
      budgetAgent({}),
      budgetAgent({
        id: 'agent-2',
        budgets: [
          {
            id: 'budget-2',
            delegationHash: '0xdef',
            chainId: 8453,
            tokenAddress: '0x' + 'aa'.repeat(20),
            tokenSymbol: 'USDC',
            decimals: 6,
            budgetAtomic: '22010000',
            periodSeconds: 86_400,
            startDate: '2026-10-01T00:00:00Z',
            expiresAt: '2026-11-01T00:00:00Z',
            periodEnd: '2026-10-20T00:00:00Z',
          },
        ],
      }),
    ]
    expect(agentSpendSummaryLine(agents, 'USD', undefined)).toBe(
      '2 agents can spend up to 27.01 USDC per day from this account.',
    )
  })

  it('mixed periods fall back to the count ("5 agents with budgets")', () => {
    const agents = [
      budgetAgent({}),
      budgetAgent({
        id: 'agent-2',
        budgets: [
          {
            id: 'budget-2',
            delegationHash: '0xdef',
            chainId: 8453,
            tokenAddress: '0x' + 'aa'.repeat(20),
            tokenSymbol: 'USDC',
            decimals: 6,
            budgetAtomic: '10000000',
            periodSeconds: 604_800, // a week, not a day
            startDate: '2026-10-01T00:00:00Z',
            expiresAt: '2026-11-01T00:00:00Z',
            periodEnd: '2026-10-20T00:00:00Z',
          },
        ],
      }),
    ]
    expect(agentSpendSummaryLine(agents, 'USD', undefined)).toBe('2 agents with budgets.')
  })

  it('agents with no budgets keep the request-payment framing', () => {
    const agents = [
      budgetAgent({ id: 'agent-1', budgets: [] }),
      budgetAgent({ id: 'agent-2', budgets: [] }),
    ]
    expect(agentSpendSummaryLine(agents, 'USD', undefined)).toBe(
      '2 agents can request payments from this account.',
    )
  })

  it('mixed tokens sum through the #3803 spot rates in the display currency', () => {
    const agents = [
      budgetAgent({}), // 5 USDC/day
      budgetAgent({
        id: 'agent-2',
        budgets: [
          {
            id: 'budget-2',
            delegationHash: '0xdef',
            chainId: 8453,
            tokenAddress: '0x' + 'bb'.repeat(20),
            tokenSymbol: 'ETH',
            decimals: 18,
            budgetAtomic: '10000000000000000', // 0.01 ETH per day
            periodSeconds: 86_400,
            startDate: '2026-10-01T00:00:00Z',
            expiresAt: '2026-11-01T00:00:00Z',
            periodEnd: '2026-10-20T00:00:00Z',
          },
        ],
      }),
    ]
    // 5 USDC at 9.5 kr + 0.01 ETH at 18 000 kr = 47.50 + 180 = 227.50 kr.
    // #4288: a mixed-token line always includes a floating token, and this
    // is a converted total — the line carries the "≈" mark.
    const line = agentSpendSummaryLine(agents, 'SEK', { USDC: 9.5, ETH: 18_000 })
    expect(line).toBe(
      '2 agents can spend up to ≈227,50\u00a0kr per day from this account.',
    )
  })

  it('mixed tokens in USD mark ≈ and price the pegged token at exactly 1.0 — no spot rate needed (#4288)', () => {
    const agents = [
      budgetAgent({}), // 5 USDC/day
      budgetAgent({
        id: 'agent-2',
        budgets: [
          {
            id: 'budget-2',
            delegationHash: '0xdef',
            chainId: 8453,
            tokenAddress: '0x' + 'bb'.repeat(20),
            tokenSymbol: 'ETH',
            decimals: 18,
            budgetAtomic: '10000000000000000', // 0.01 ETH per day
            periodSeconds: 86_400,
            startDate: '2026-10-01T00:00:00Z',
            expiresAt: '2026-11-01T00:00:00Z',
            periodEnd: '2026-10-20T00:00:00Z',
          },
        ],
      }),
    ]
    // USDC in USD is dollars (the peg is a registry fact) — priced at 1.0
    // with NO USDC rate in the map, not at the ≈0.9998 market rate and not
    // a fallback. 0.01 ETH at $3 000 = 30. The ETH budget is the float, so
    // the line carries the mark.
    const line = agentSpendSummaryLine(agents, 'USD', { ETH: 3_000 })
    expect(line).toBe('2 agents can spend up to ≈$35.00 per day from this account.')
  })

  it('the same-token line stays unmarked and in token units (#4288 regression guard)', () => {
    const agents = [budgetAgent({}), budgetAgent({ id: 'agent-2', budgets: undefined })]
    const line = agentSpendSummaryLine(agents, 'USD', { USDC: 0.9998 })
    expect(line).toBe('2 agents can spend up to 5.00 USDC per day from this account.')
  })

  it('a missing spot rate never produces a guessed figure', () => {
    const agents = [
      budgetAgent({}), // USDC
      budgetAgent({
        id: 'agent-2',
        budgets: [
          {
            id: 'budget-2',
            delegationHash: '0xdef',
            chainId: 8453,
            tokenAddress: '0x' + 'bb'.repeat(20),
            tokenSymbol: 'ETH',
            decimals: 18,
            budgetAtomic: '10000000000000000',
            periodSeconds: 86_400,
            startDate: '2026-10-01T00:00:00Z',
            expiresAt: '2026-11-01T00:00:00Z',
            periodEnd: '2026-10-20T00:00:00Z',
          },
        ],
      }),
    ]
    // ETH has no rate in the map (a failed #3803 read serves null).
    expect(agentSpendSummaryLine(agents, 'SEK', { USDC: 9.5, ETH: null })).toBe(
      '2 agents with budgets.',
    )
  })

  it('a zero cap is no authority and joins no total (#3802)', () => {
    const agents = [
      budgetAgent({}),
      budgetAgent({
        id: 'agent-2',
        budgets: [
          {
            id: 'budget-2',
            delegationHash: '0xdef',
            chainId: 8453,
            tokenAddress: '0x' + 'aa'.repeat(20),
            tokenSymbol: 'USDC',
            decimals: 6,
            budgetAtomic: '0',
            periodSeconds: 86_400,
            startDate: '2026-10-01T00:00:00Z',
            expiresAt: '2026-11-01T00:00:00Z',
            periodEnd: '2026-10-20T00:00:00Z',
          },
        ],
      }),
    ]
    expect(agentSpendSummaryLine(agents, 'USD', undefined)).toBe(
      '2 agents can spend up to 5.00 USDC per day from this account.',
    )
  })

  it('one agent reads naturally', () => {
    expect(agentSpendSummaryLine([budgetAgent({})], 'USD', undefined)).toBe(
      '1 agent can spend up to 5.00 USDC per day from this account.',
    )
  })
})

// #5195 step 1b: the same-token total is summed in ATOMIC units and printed by
// the token formatter, rounded down; the mixed-token total is a converted
// figure on the booked rule (`formatFiatDisplay`).
describe('agentSpendSummaryLine figures (#5195 step 1b)', () => {
  type Budget = NonNullable<DashboardAgent['budgets']>[number]
  const usdcBudget = (budgetAtomic: string, id = 'budget-1'): Budget =>
    ({
      id,
      delegationHash: `0x${id}`,
      chainId: 8453,
      tokenAddress: '0x' + 'aa'.repeat(20),
      tokenSymbol: 'USDC',
      decimals: 6,
      budgetAtomic,
      periodSeconds: 86_400,
      startDate: '2026-10-01T00:00:00Z',
      expiresAt: '2026-11-01T00:00:00Z',
      periodEnd: '2026-10-20T00:00:00Z',
    }) as Budget
  const ethBudget = (budgetAtomic: string): Budget =>
    ({ ...usdcBudget(budgetAtomic, 'budget-eth'), tokenAddress: '0x' + 'bb'.repeat(20), tokenSymbol: 'ETH', decimals: 18 }) as Budget
  const line = (...atomics: string[]) =>
    agentSpendSummaryLine(
      atomics.map((atomic, i) => budgetAgent({ id: `agent-${i}`, budgets: [usdcBudget(atomic, `budget-${i}`)] })),
      'USD',
      undefined,
    )
  const figure = (...atomics: string[]) => / up to (\S+) USDC per day /.exec(line(...atomics))?.[1]

  it('1.999999 reads 1.9999, never 2.00: the total rounds DOWN', () => {
    expect(line('1999999')).toBe('1 agent can spend up to 1.9999 USDC per day from this account.')
    expect(figure('1239999')).toBe('1.2399')
  })

  it('pads to two decimals, and prints four when the total needs them', () => {
    expect(figure('250000000')).toBe('250.00')
    expect(figure('187500000')).toBe('187.50')
    expect(figure('12500000')).toBe('12.50')
    expect(figure('5000000', '22015000')).toBe('27.0150')
    expect(figure('4000')).toBe('0.0040')
  })

  it('sums in atomic units before rounding: two caps under the fourth decimal add up to one above it', () => {
    // Each alone rounds down to nothing; together they are 0.0001.
    expect(figure('50')).toBe('<0.0001')
    expect(figure('50', '50')).toBe('0.0001')
    // Rounded separately and then added, 0.99995 + 0.99995 would read 1.9998.
    expect(figure('999950', '999950')).toBe('1.9999')
  })

  it('sums exactly past what a float holds', () => {
    // 2^53 + 1 atomic and 1 atomic: a float sum loses the last unit.
    expect(figure('9007199254740993', '7')).toBe('9007199254.7410')
  })

  it('fallback unchanged: a cap that is not a whole atomic number keeps the line this printed before', () => {
    expect(line('n/a')).toBe('1 agent can spend up to NaN USDC per day from this account.')
    expect(line('1.5')).toBe('1 agent can spend up to 0.00 USDC per day from this account.')
  })

  it('the mixed-token total prints on the booked rule: four decimals under half a cent, never $0.00', () => {
    // 0.001 USDC (pegged, $0.001) + 0.0000007 ETH at $3 000 ($0.0021) = $0.0031.
    const agents = [
      budgetAgent({ budgets: [usdcBudget('1000')] }),
      budgetAgent({ id: 'agent-2', budgets: [ethBudget('700000000000')] }),
    ]
    expect(agentSpendSummaryLine(agents, 'USD', { ETH: 3_000 })).toBe(
      '2 agents can spend up to ≈$0.0031 per day from this account.',
    )
  })

  it('the mixed-token total at or above half a cent is nearest at two decimals, as before', () => {
    // 5 USDC + 0.0000033 ETH at $3 000 ($0.0099) = $5.0099 → $5.01.
    const agents = [
      budgetAgent({ budgets: [usdcBudget('5000000')] }),
      budgetAgent({ id: 'agent-2', budgets: [ethBudget('3300000000000')] }),
    ]
    expect(agentSpendSummaryLine(agents, 'USD', { ETH: 3_000 })).toBe(
      '2 agents can spend up to ≈$5.01 per day from this account.',
    )
  })
})
