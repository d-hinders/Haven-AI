import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { eligibleSubBudgetParents } from '@/lib/sub-budget'
import type { DelegationBudget } from '@/hooks/useDelegationBudget'

const { mockIssue } = vi.hoisted(() => ({ mockIssue: vi.fn() }))

vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => ({
    loading: false,
    agents: [
      { id: 'agent-a', name: 'Atlas', status: 'active', delegate_address: '0x' + '11'.repeat(20), account_id: 'acc-1' },
      { id: 'agent-b', name: 'Scout', status: 'active', delegate_address: '0x' + '22'.repeat(20), account_id: 'acc-1' },
      { id: 'agent-c', name: 'Elsewhere', status: 'active', delegate_address: '0x' + '33'.repeat(20), account_id: 'acc-2' },
      { id: 'agent-d', name: 'Retired', status: 'revoked', delegate_address: '0x' + '44'.repeat(20), account_id: 'acc-1' },
      { id: 'agent-e', name: 'Shelved', status: 'active', archived_at: '2026-09-01T00:00:00Z', delegate_address: '0x' + '55'.repeat(20), account_id: 'acc-1' },
      { id: 'agent-f', name: 'Waiting', status: 'pending_approval', delegate_address: '0x' + '66'.repeat(20), account_id: 'acc-1' },
      { id: 'agent-g', name: 'Resting', status: 'paused', archived_at: null, delegate_address: '0x' + '77'.repeat(20), account_id: 'acc-1' },
    ],
  }),
}))
vi.mock('@/hooks/useSubBudgets', () => ({ issueSubBudget: mockIssue }))

const IssueSubBudgetModal = (await import('../IssueSubBudgetModal')).default

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const TOKENS = [{ address: USDC, symbol: 'USDC', decimals: 6 }]
const FAR = Math.floor(Date.now() / 1000) + 90 * 86_400

function budget(overrides: Record<string, unknown> = {}): DelegationBudget {
  return {
    id: 'b1', token_address: USDC, recipient_address: null, delegation_hash: '0x' + 'ab'.repeat(32),
    version: 1, status: 'active', budget_atomic: '50000000', period_seconds: 604_800, expires_at: FAR,
    ...overrides,
  } as DelegationBudget
}

function renderModal(onIssued = vi.fn(), budgets: DelegationBudget[] = [budget()]) {
  render(
    <IssueSubBudgetModal open onClose={vi.fn()} agentId="agent-a" budgets={budgets} tokens={TOKENS} onIssued={onIssued} />,
  )
  return onIssued
}

function fill() {
  fireEvent.change(screen.getByLabelText('Agent to share with'), { target: { value: 'agent-b' } })
  fireEvent.change(screen.getByLabelText('Sub-budget amount'), { target: { value: '1.5' } })
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
  fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: soon } })
}

beforeEach(() => mockIssue.mockReset())

describe('IssueSubBudgetModal (#3506)', () => {
  it('shows the parent budget as the ceiling and lists only eligible agents', () => {
    renderModal()
    expect(screen.getByTestId('sub-budget-ceiling').textContent).toMatch(/Atlas.s budget is 50\.00 USDC per week/)
    const options = Array.from(screen.getByLabelText('Agent to share with').querySelectorAll('option')).map((o) => o.textContent)
    expect(options).toEqual(['Choose an agent', 'Scout', 'Resting'])
  })

  it('says the sharing agent signs, so the owner gets no passkey prompt', () => {
    // The sharing agent's key signs the sub-delegation; the owner neither signs
    // nor approves here (copy-guidelines.md, "The owner approves; only an
    // agent's key signs"). "No approval needed" would misdescribe a modal
    // whose whole point is the owner deciding to issue it.
    renderModal()
    expect(screen.getByText(/Atlas signs it with its own key — no passkey prompt for you\./)).toBeTruthy()
    expect(screen.queryByText(/No approval needed/)).toBeNull()
  })

  it('#5243: every date in a sentence stays on one line (a no-wrap span), and the text is unchanged', async () => {
    renderModal()
    const nowrapDateIn = (testId: string) => {
      const span = screen.getByTestId(testId).querySelector('span.whitespace-nowrap')
      expect(span, testId).not.toBeNull()
      expect(span!.textContent).toMatch(/^\d{1,2} [A-Z][a-z]{2,3} \d{4}$/)
    }
    nowrapDateIn('sub-budget-ceiling')
    // The clamped hint: an end date past the parent's end is pulled back to it.
    fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: '2999-01-01' } })
    nowrapDateIn('sub-budget-end-clamped')
    // The pending sentence, after issuing.
    mockIssue.mockResolvedValue({ sub_budget: { expires_at: FAR }, parent_child_sub_budget: {}, next_action: 'x', sign_targets: [] })
    fill()
    fireEvent.click(screen.getByText('Issue sub-budget', { selector: 'button' }))
    await waitFor(() => expect(screen.getByTestId('sub-budget-pending')).toBeTruthy())
    nowrapDateIn('sub-budget-pending')
    expect(screen.getByTestId('sub-budget-pending').textContent).toMatch(/nothing has moved\. It ends \d{1,2} [A-Z][a-z]{2,3} \d{4}\./)
  })

  it('validates before calling the API', async () => {
    renderModal()
    fireEvent.click(screen.getByText('Issue sub-budget', { selector: 'button' }))
    expect(mockIssue).not.toHaveBeenCalled()
    expect(screen.getByText('Choose which agent to share with.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Sub-budget amount'), { target: { value: '1.0000001' } })
    expect(screen.getByText('Use at most 6 decimal places.')).toBeTruthy()
  })

  it('sends atomic amount + unix expiry and then shows the pending state', async () => {
    mockIssue.mockResolvedValue({ sub_budget: {}, parent_child_sub_budget: {}, next_action: 'x', sign_targets: [] })
    const onIssued = renderModal()
    fill()
    fireEvent.click(screen.getByText('Issue sub-budget', { selector: 'button' }))
    await waitFor(() => expect(screen.getByTestId('sub-budget-pending')).toBeTruthy())
    const [agentId, body] = mockIssue.mock.calls[0]
    expect(agentId).toBe('agent-a')
    expect(body).toMatchObject({ sub_agent_id: 'agent-b', token_address: USDC, period_amount_atomic: '1500000' })
    expect(Number.isInteger(body.expires_at)).toBe(true)
    expect(screen.getByTestId('sub-budget-pending').textContent).toMatch(/waiting for Atlas/)
    expect(screen.getByTestId('sub-budget-pending').textContent).toMatch(/Ask Atlas to finish setting it up/)
    expect(onIssued).toHaveBeenCalledTimes(1)
  })

  it('shows plain-words copy for a refusal and keeps the form', async () => {
    mockIssue.mockRejectedValueOnce(
      Object.assign(new Error('refused'), {
        status: 400,
        body: { error_code: 'sub_budget_wider_than_parent', reason: 'amount' },
      }),
    )
    renderModal()
    fill()
    fireEvent.click(screen.getByText('Issue sub-budget', { selector: 'button' }))
    await waitFor(() =>
      expect(screen.getByText("This is more than Atlas's own budget allows per period. Lower the amount.")).toBeTruthy(),
    )
    expect(screen.queryByTestId('sub-budget-pending')).toBeNull()
  })

  // #5195 step 1b: the two lines that name the parent budget round down at
  // two decimals or four. The typed sub-budget amount is not touched.
  describe('budget figures (#5195 step 1b)', () => {
    const ceiling = () => screen.getByTestId('sub-budget-ceiling').textContent ?? ''
    const optionLabels = () =>
      Array.from(screen.getByLabelText('From budget').querySelectorAll('option')).map((o) => o.textContent)

    it('"{name}\u2019s budget is X" pads, prints four decimals when needed, and never rounds up', () => {
      for (const [atomic, figure] of [
        ['250000000', '250.00'],
        ['187500000', '187.50'],
        ['1239999', '1.2399'],
        ['99', '<0.0001'],
      ] as const) {
        const { unmount } = render(
          <IssueSubBudgetModal open onClose={vi.fn()} agentId="agent-a" budgets={[budget({ budget_atomic: atomic })]} tokens={TOKENS} />,
        )
        expect(ceiling()).toContain(`budget is ${figure} USDC per week, until`)
        unmount()
      }
    })

    it('the picker option text reads the same figures', () => {
      renderModal(vi.fn(), [
        budget({ budget_atomic: '1239999' }),
        budget({ delegation_hash: '0x' + 'cd'.repeat(32), budget_atomic: '12500000', period_seconds: 86_400 }),
      ])
      expect(optionLabels()).toEqual(['1.2399 USDC per week · to any recipient', '12.50 USDC per day · to any recipient'])
    })

    it('fallback unchanged: an unknown token still divides by 6 in the picker, and a malformed amount prints as stored', () => {
      const other = '0x' + 'ee'.repeat(20)
      renderModal(vi.fn(), [
        budget({ token_address: other, budget_atomic: '1239999' }),
        budget({ delegation_hash: '0x' + 'cd'.repeat(32), budget_atomic: 'n/a' }),
      ])
      expect(optionLabels()).toEqual(['1.2399 per week · to any recipient', 'n/a USDC per week · to any recipient'])
    })

    it('fallback unchanged: a malformed amount on the ceiling line prints as stored', () => {
      renderModal(vi.fn(), [budget({ budget_atomic: 'n/a' })])
      expect(ceiling()).toContain('budget is n/a USDC per week, until')
    })
  })

  describe('several budgets (#3506 S4)', () => {
    const PIN = '0x' + 'cc'.repeat(20)
    const open = budget()
    const pinned = budget({
      delegation_hash: '0x' + 'cd'.repeat(32), recipient_address: PIN, budget_atomic: '10000000', period_seconds: 86_400,
    })

    it('shows no picker with one eligible budget', () => {
      renderModal()
      expect(screen.queryByLabelText('From budget')).toBeNull()
    })

    it('shows a picker listing each budget by amount, period and pin', () => {
      renderModal(vi.fn(), [open, pinned])
      const labels = Array.from(screen.getByLabelText('From budget').querySelectorAll('option')).map((o) => o.textContent)
      expect(labels).toHaveLength(2)
      expect(labels[0]).toMatch(/^50\.00 USDC per week/)
      expect(labels[1]).toMatch(/^10\.00 USDC per day · to 0xcc/)
    })

    it('the selected budget drives the ceiling and the request', async () => {
      mockIssue.mockResolvedValueOnce({ sub_budget: {}, parent_child_sub_budget: {}, next_action: 'x', sign_targets: [] })
      renderModal(vi.fn(), [open, pinned])
      expect(screen.getByTestId('sub-budget-ceiling').textContent).toMatch(/ 50\.00 USDC per week/)
      fireEvent.change(screen.getByLabelText('From budget'), { target: { value: pinned.delegation_hash } })
      expect(screen.getByTestId('sub-budget-ceiling').textContent).toMatch(/ 10\.00 USDC per day/)
      expect(screen.getByTestId('sub-budget-recipient-pinned')).toBeTruthy()
      fill()
      fireEvent.click(screen.getByText('Issue sub-budget', { selector: 'button' }))
      await waitFor(() => expect(mockIssue).toHaveBeenCalled())
      expect(mockIssue.mock.calls[0][1]).toMatchObject({ token_address: USDC, recipient_address: PIN })
    })

    it('an open budget sends no recipient', async () => {
      mockIssue.mockResolvedValueOnce({ sub_budget: {}, parent_child_sub_budget: {}, next_action: 'x', sign_targets: [] })
      renderModal(vi.fn(), [pinned, open])
      fireEvent.change(screen.getByLabelText('From budget'), { target: { value: open.delegation_hash } })
      fill()
      fireEvent.click(screen.getByText('Issue sub-budget', { selector: 'button' }))
      await waitFor(() => expect(mockIssue).toHaveBeenCalled())
      expect(mockIssue.mock.calls[0][1]).not.toHaveProperty('recipient_address')
    })
  })
})

describe('eligibleSubBudgetParents (#3506 S4)', () => {
  // #3922: liveness is the server's `is_live` (active and unexpired), never
  // recomputed from status/expires_at here.
  const b = (o: Record<string, unknown>) => ({ is_live: true, status: 'active', expires_at: 9_999_999_999, merchant_slug: null, ...o })
  it('keeps only live, non-merchant-locked budgets', () => {
    const rows = [
      b({ id: 'ok' }),
      b({ id: 'expired', is_live: false }),
      b({ id: 'merchant', merchant_slug: 'acme' }),
      b({ id: 'pending', is_live: false }),
    ]
    expect(eligibleSubBudgetParents(rows).map((r) => (r as { id?: string }).id)).toEqual(['ok'])
    expect(eligibleSubBudgetParents(null)).toEqual([])
  })
})
