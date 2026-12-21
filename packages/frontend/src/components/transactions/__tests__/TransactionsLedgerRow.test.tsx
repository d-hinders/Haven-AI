/**
 * The `/transactions` ledger row (#4266, epic #4263): merchant-first title,
 * who acted on the subline (plus the account with 2+ accounts), the one
 * badge precedence plus the accounting badge, and one folded row for a move
 * between the user's own accounts (#4265's `ownTransfer`).
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '@/context/LocaleContext'
import TransactionsLedgerRow from '@/components/transactions/TransactionsLedgerRow'
import type { AggregatedTransaction } from '@/types/transactions'

const MAIN = '0x1111111111111111111111111111111111111111'
const RESERVE = '0x2222222222222222222222222222222222222222'
const ALICE = '0x3333333333333333333333333333333333333333'
const STRANGER = '0x4444444444444444444444444444444444444444'

function tx(overrides: Partial<AggregatedTransaction> = {}): AggregatedTransaction {
  return {
    hash: '0xabc',
    type: 'erc20',
    from: MAIN,
    to: ALICE,
    value: '1000000',
    valueFormatted: '1.00',
    asset: 'USDC',
    tokenSymbol: 'USDC',
    decimals: 6,
    direction: 'out',
    timestamp: 1_700_000_000,
    blockNumber: 1,
    isError: false,
    chainId: 8453,
    accountId: 'acc-main',
    accountAddress: MAIN,
    accountName: 'Main',
    convertedAmount: '1.00',
    convertedCurrency: 'USD',
    ...overrides,
  }
}

function renderRow(
  row: AggregatedTransaction,
  { showAccount = false, onOpen = vi.fn() }: { showAccount?: boolean; onOpen?: () => void } = {},
) {
  render(
    <LocaleProvider>
      <TransactionsLedgerRow
        tx={row}
        resolveAddress={(address) => (address.toLowerCase() === ALICE ? 'Alice' : null)}
        accountNamesByAddress={new Map([
          [`${MAIN}:8453`, 'Main'],
          [`${RESERVE}:8453`, 'Reserve'],
        ])}
        showAccount={showAccount}
        onOpen={onOpen}
        insetDivider={false}
      />
    </LocaleProvider>,
  )
  return screen.getByRole('button', { name: /./ })
}

const x402 = tx({
  source: 'x402',
  x402ResourceUrl: 'https://api.vendor.com/search',
  to: STRANGER,
  agentId: 'agent-1',
  agentName: 'Atlas',
  initiatedBy: 'agent',
})
const contactSend = tx({ initiatedBy: 'human' })
const deposit = tx({ direction: 'in', from: STRANGER, to: MAIN })
const sweep = tx({
  direction: 'in',
  activityType: 'delegate_sweep',
  agentName: 'Atlas',
  from: STRANGER,
  to: MAIN,
})
const ownTransfer = tx({
  to: RESERVE,
  initiatedBy: 'human',
  ownTransfer: { toAccountId: 'acc-reserve', toAccountName: 'Reserve', toAccountAddress: RESERVE },
})

describe('TransactionsLedgerRow — titles and sublines', () => {
  it('an x402 payment: the merchant host, by the agent', () => {
    const row = renderRow(x402)
    expect(within(row).getByText('api.vendor.com')).toBeInTheDocument()
    expect(within(row).getByText('Atlas')).toBeInTheDocument()
  })

  it('a contact send: the contact, by You', () => {
    const row = renderRow(contactSend)
    expect(within(row).getByText('Alice')).toBeInTheDocument()
    expect(within(row).getByText('You')).toBeInTheDocument()
  })

  it('a deposit: "Deposit", and no actor', () => {
    const row = renderRow(deposit)
    expect(within(row).getByText('Deposit')).toBeInTheDocument()
    expect(row.textContent).not.toMatch(/You|Unknown/)
  })

  it('a sale (#5000): "Sale · <product>" when recorded', () => {
    const recorded = renderRow({
      ...deposit,
      sale: { productName: 'Haven Field Notes', receiptNumber: 'R-1', merchantReference: null },
    })
    expect(within(recorded).getByText('Sale · Haven Field Notes')).toBeInTheDocument()
    expect(within(recorded).queryByText('Deposit')).not.toBeInTheDocument()
  })

  it('a sale with no recorded product (#5000) reads "Sale"', () => {
    const row = renderRow({ ...deposit, sale: { productName: null, receiptNumber: null, merchantReference: null } })
    expect(within(row).getByText('Sale')).toBeInTheDocument()
    expect(within(row).queryByText('Deposit')).not.toBeInTheDocument()
  })

  it('a sweep: "Returned from <agent>" with the Recovered badge', () => {
    const row = renderRow(sweep)
    expect(within(row).getByText('Returned from Atlas')).toBeInTheDocument()
    expect(within(row).getByText('Recovered')).toBeInTheDocument()
  })

  it('one account: the subline names no account', () => {
    const row = renderRow(contactSend, { showAccount: false })
    expect(within(row).getByText('You')).toBeInTheDocument()
    expect(row.textContent).not.toContain('Main')
  })

  it('two accounts: the subline adds " · <account>"', () => {
    const row = renderRow(contactSend, { showAccount: true })
    expect(within(row).getByText('You · Main')).toBeInTheDocument()
  })
})

describe('TransactionsLedgerRow — badges', () => {
  it('needs attention, from the machine-payment lifecycle', () => {
    const row = renderRow(tx({ ...x402, paymentFlowStatus: 'needs_attention' }))
    expect(within(row).getByText('Needs attention')).toBeInTheDocument()
  })

  it('confirming, from the machine-payment lifecycle', () => {
    const row = renderRow(tx({ ...x402, paymentFlowStatus: 'confirming_merchant' }))
    expect(within(row).getByText('Confirming')).toBeInTheDocument()
  })

  it('an on-chain failure reads Failed', () => {
    const row = renderRow(tx({ ...contactSend, isError: true }))
    expect(within(row).getByText('Failed')).toBeInTheDocument()
  })

  it('a confirmed row carries NO status badge (#3810) — the panel is where "Sent" lives (#4567)', () => {
    const row = renderRow(contactSend)
    // The list row's rule: a confirmed row's direction is already the sign and
    // tone of the amount, so it names no state. The detail panel's anatomy
    // carries the badge, and it says "Sent".
    for (const label of ['Sent', 'Executed', 'Confirmed']) {
      expect(within(row).queryByText(label)).toBeNull()
    }
  })

  it('carries the accounting badge beside the status', () => {
    const row = renderRow(
      tx({
        ...x402,
        paymentId: 'pay-1',
        accounting: { status: 'pushed', provider: 'fortnox', externalRef: 'fortnox:supplierinvoice:11', error: null },
      }),
    )
    expect(within(row).getByTestId('accounting-badge')).toHaveTextContent('In Fortnox')
  })
})

describe('TransactionsLedgerRow — a move between your accounts', () => {
  it('one row: the move title, You · Main → Reserve, and an unsigned amount', () => {
    const row = renderRow(ownTransfer, { showAccount: true })
    expect(within(row).getByText('Moved between your accounts')).toBeInTheDocument()
    const subline = within(row).getByText('Main').closest('div')
    // The subline reads "You · Main → Reserve" (the arrow is aria-hidden,
    // an sr-only "to" stands in for it).
    expect(subline?.textContent).toBe('You · Main→toReserve')
    expect(within(row).getByText('Reserve')).toBeInTheDocument()
    const amount = row.querySelector('.v2-tabular')
    expect(amount?.textContent).not.toMatch(/^[-+−]/)
    expect(amount?.textContent).toMatch(/1\.00/)
  })

  it('says "Your accounts", never "You", when no owner send was recorded (#2097)', () => {
    const row = renderRow(tx({ ...ownTransfer, initiatedBy: 'unknown' }))
    const subline = within(row).getByText('Main').closest('div')
    expect(subline?.textContent).toMatch(/^Your accounts · /)
    expect(row.textContent).not.toContain('Unknown')
  })
})

describe('TransactionsLedgerRow — what a row never says', () => {
  const rows: Array<[string, AggregatedTransaction]> = [
    ['x402', x402],
    ['contact send', contactSend],
    ['send to an unknown address', tx({ to: STRANGER, initiatedBy: 'human' })],
    ['deposit', deposit],
    ['sweep', sweep],
    ['failed', tx({ ...x402, isError: true })],
    ['own transfer', ownTransfer],
  ]
  it.each(rows)('%s: no "Agent payment by", no "From … →", no 0x address', (_, row) => {
    const button = renderRow(row, { showAccount: true })
    const text = button.textContent ?? ''
    expect(text).not.toContain('Agent payment by')
    expect(text).not.toMatch(/From .*→/)
    expect(text).not.toMatch(/0x[0-9a-fA-F]{4}/)
  })
})

describe('TransactionsLedgerRow — activation', () => {
  it('click, Enter and Space open the panel', () => {
    const onOpen = vi.fn()
    const row = renderRow(x402, { onOpen })
    fireEvent.click(row)
    fireEvent.keyDown(row, { key: 'Enter' })
    fireEvent.keyDown(row, { key: ' ' })
    expect(onOpen).toHaveBeenCalledTimes(3)
  })

  it('nests no control inside the row button — the accounting badge is a plain pill here', () => {
    const onOpen = vi.fn()
    const row = renderRow(
      tx({
        ...x402,
        paymentId: 'pay-1',
        accounting: { status: 'failed', provider: 'fortnox', externalRef: null, error: 'Rejected' },
      }),
      { onOpen },
    )
    const badge = within(row).getByTestId('accounting-badge')
    expect(badge).toHaveTextContent('Not sent')
    expect(row.querySelectorAll('a, button, [role="button"], [tabindex]:not([tabindex="-1"])')).toHaveLength(0)
    fireEvent.click(badge)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})

describe('TransactionsLedgerRow — a feed decides per row (#5194)', () => {
  it('prints a payment under half a cent at four decimals beside one at two', () => {
    const rows = [
      tx({ hash: '0xsmall', convertedAmount: '0.0031' }),
      tx({ hash: '0xlarge', convertedAmount: '12.50' }),
    ]
    render(
      <LocaleProvider>
        {rows.map((row) => (
          <TransactionsLedgerRow
            key={row.hash}
            tx={row}
            resolveAddress={() => null}
            accountNamesByAddress={new Map()}
            showAccount={false}
            onOpen={vi.fn()}
            insetDivider={false}
          />
        ))}
      </LocaleProvider>,
    )
    const [small, large] = screen.getAllByRole('button', { name: /./ })
    // A feed is not a column: the larger row keeps its two decimals.
    expect(within(small).getByText('-$0.0031')).toBeInTheDocument()
    expect(within(large).getByText('-$12.50')).toBeInTheDocument()
    expect(large.textContent).not.toContain('12.5000')
  })

  it('reads "<" for a payment under the four-decimal floor', () => {
    const row = renderRow(tx({ convertedAmount: '0.00002' }))
    expect(within(row).getByText('-<$0.0001')).toBeInTheDocument()
  })
})
