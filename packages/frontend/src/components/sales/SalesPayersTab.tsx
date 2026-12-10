'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ContactDialog } from '@/components/contacts/ContactDialog'
import { useContacts } from '@/hooks/useContacts'
import { useSalesSummary } from '@/hooks/useSalesSummary'
import {
  lastPaidText,
  payerKey,
  payerKindLine,
  payerName,
  plural,
  SALES_FACET_KEYS,
  salesOverviewLinkTarget,
  salesSumAmountText,
  type SalesCurrency,
  type SalesDayRange,
  type SalesMoney,
  type SalesPayer,
  type SalesSummary,
} from '@/lib/sales'
import type { PeriodValue } from '@/components/ui/list-url-codec'
import { unknownRecipientShortAddress } from '@/lib/analytics-format'
import { SalesBreakdownCard, type BreakdownLine } from './SalesBreakdownCard'
import { SalesCardLoading } from './SalesCardLoading'

/**
 * #5088 (owner decision 1): a payer is the address the money came from on
 * chain, so one buyer can show as more than one wallet (a payment by one
 * settlement scheme leaves from the buyer's account, by the other from its
 * delegate key). The page says so, and never says or implies that a payer
 * uses Haven (owner decision 2, #4894) or that two rows are one buyer.
 */
export const BY_PAYER_DESCRIPTION =
  'Who paid. A payer is the address the money came from, so one buyer can appear as more than one wallet. Only your contacts and your own agents and accounts are named.'

/**
 * The By payer lines: contacts and your own accounts by name, every other
 * payer as "Wallet" with a short address, then the folded "Other payers" and
 * the payments from several payers at once. The page never says a payer uses
 * Haven.
 *
 * #5190: a `wallet` line — the only kind the owner can name — carries an
 * "Add to contacts" action when `onAddToContact` is given. Contacts, the
 * owner's own accounts and agents, and the two folded lines never do: the
 * first two are already named, and the folded lines are not one address.
 *
 * #5189: a payer line's NAME opens the Overview filtered to that payer
 * (`?payer=<address, lowercased>`, the value the Overview's Payer facet
 * writes), carrying the page's period. The two folded lines and a payer with
 * no payments in the period carry no link: neither has a filter value.
 */
export function payerLines(
  summary: SalesSummary,
  money: SalesMoney,
  now: Date = new Date(),
  options: {
    onAddToContact?: (payer: SalesPayer) => void
    /** The page's period value, carried into each row's link (#5189). */
    period?: PeriodValue
  } = {},
): BreakdownLine[] {
  const { onAddToContact, period } = options
  const lines: BreakdownLine[] = summary.by_payer.map((entry) => {
    const line: BreakdownLine = {
      key: payerKey(entry.payer),
      name: payerName(entry.payer),
      detail: payerKindLine(entry.payer),
      revenue: salesSumAmountText(entry.amount_raw, money),
      count: entry.payments,
      // An older backend sends no `last_paid_at`: the cell stays empty, never "Invalid Date".
      lastPaid: entry.last_paid_at ? lastPaidText(entry.last_paid_at, now) : undefined,
      // Every payer line is a focus target by address, not only the wallet
      // ones: after a save the row's kind becomes `contact`, and the focus
      // still has to land on the name that replaced "Wallet".
      focusKey: entry.payer.address.toLowerCase(),
    }
    if (entry.payments > 0) {
      line.href = salesOverviewLinkTarget(
        { key: SALES_FACET_KEYS.payer, value: entry.payer.address.toLowerCase() },
        period,
      )
    }
    if (entry.payer.kind === 'wallet' && onAddToContact) {
      line.action = (
        <Button
          variant="ghost"
          size="sm"
          // The visible label is the same on every row, so the accessible name
          // carries the address too — a superset of the label, per WCAG 2.5.3.
          aria-label={`Add to contacts: ${unknownRecipientShortAddress(entry.payer.address)}`}
          onClick={() => onAddToContact(entry.payer)}
        >
          Add to contacts
        </Button>
      )
    }
    return line
  })
  const other = summary.by_payer_other
  if (other.payers > 0 || other.payments > 0) {
    lines.push({
      key: 'payer:other',
      name: 'Other payers',
      detail: plural(other.payers, 'payer'),
      revenue: salesSumAmountText(other.amount_raw, money),
      count: other.payments,
    })
  }
  if (summary.unattributed.payments > 0) {
    lines.push({
      key: 'payer:several',
      name: 'Several payers',
      detail: 'Paid by more than one wallet at once',
      revenue: salesSumAmountText(summary.unattributed.amount_raw, money),
      count: summary.unattributed.payments,
    })
  }
  return lines
}

/**
 * The dialog the Payers tab opens (#5190), mounted only while it is open.
 *
 * `useContacts()` is called HERE rather than in the tab so the contact list is
 * read only when the owner asks to save one — the tab itself never loads it,
 * and a duplicate is answered by the backend's 409, which the dialog shows as
 * its own error. The dialog is the Contacts page's, extracted, not a copy.
 */
function AddPayerContactDialog({
  payer,
  onSaved,
  onClose,
}: {
  payer: SalesPayer
  /** Runs after the contact is saved, before the dialog closes. */
  onSaved: (address: string) => Promise<void>
  onClose: () => void
}) {
  const { addContact } = useContacts()
  return (
    <ContactDialog
      mode="add"
      copy="payer"
      prefilledAddress={payer.address}
      onSave={async (name, address) => {
        await addContact(name, address)
        await onSaved(address)
      }}
      onClose={onClose}
    />
  )
}

/**
 * The Sales Payers tab (#5137): the By payer card for the page's period, moved
 * here whole from the Overview tab.
 *
 * It shows the WHOLE period. The Overview list's search and facets stay in the
 * URL across a tab switch and do nothing here: this read carries no filter. It
 * is live, as the Overview's is (#5012), so a payment appears without a reload.
 *
 * In first run (an account never paid) there is no period to read: the tab
 * points to Setup and makes no summary read.
 *
 * #5190: an unnamed payer row gets "Add to contacts", which opens the shared
 * contact dialog with the payer's full address filled in and read-only. After
 * a save the summary is re-read SILENTLY — the rows stay on screen and the
 * saved one changes to the name — and focus moves to that row's name, because
 * the button that opened the dialog is gone.
 */
export function SalesPayersTab({
  range,
  period,
  currency,
  chainId,
  firstRun,
  onOpenSetup,
}: {
  range: SalesDayRange
  /** The page's period value, carried into each row's link (#5189). */
  period: PeriodValue
  currency: SalesCurrency
  /** The Sales account's chain: it decides whether USDC is the display currency itself. */
  chainId: number | null
  /** The account has never been paid: an empty state that points to Setup, and no read. */
  firstRun: boolean
  onOpenSetup: () => void
}) {
  const summary = useSalesSummary(firstRun ? null : range, undefined, { live: true })
  const [addTarget, setAddTarget] = useState<SalesPayer | null>(null)
  // The address whose row name should take focus once the re-read lands.
  const [focusAddress, setFocusAddress] = useState<string | null>(null)

  useEffect(() => {
    if (focusAddress === null) return
    // The card renders the name twice — the `lg` table and the phone `Row`
    // list — and only one of them is on screen. `offsetParent` is null for the
    // hidden one in a browser; jsdom reports null for both, so the first match
    // is the fallback there.
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-line-name="${focusAddress}"]`),
    )
    const target = candidates.find((element) => element.offsetParent !== null) ?? candidates[0]
    if (!target) return
    target.focus()
    setFocusAddress(null)
  }, [focusAddress, summary.data])

  if (firstRun) {
    return (
      <div className="mt-6" data-testid="sales-payers-tab">
        <div data-testid="sales-payers-first-run">
          <EmptyState
            title="No payers yet"
            body="Who paid you shows here after your first sale. Setup has what your seller needs to start."
            action={
              <Button variant="ghost" size="sm" onClick={onOpenSetup}>
                Go to Setup
              </Button>
            }
          />
        </div>
      </div>
    )
  }

  if (summary.loading) {
    return (
      <div className="mt-6" data-testid="sales-payers-tab">
        <SalesCardLoading
          title="By payer"
          description={BY_PAYER_DESCRIPTION}
          label="Loading payers"
          testId="sales-payers-skeleton"
        />
      </div>
    )
  }

  if (summary.failed || summary.data === null) {
    return (
      <div className="mt-6" data-testid="sales-payers-tab">
        <div data-testid="sales-payers-error">
          <EmptyState
            title="Payers could not load"
            body="Your payments are unchanged."
            action={
              <Button variant="ghost" size="sm" onClick={summary.refetch}>
                Try again
              </Button>
            }
          />
        </div>
      </div>
    )
  }

  const money: SalesMoney = { currency, chainId, rates: summary.data.usdc_rates ?? undefined }
  const lines = payerLines(summary.data, money, new Date(), {
    onAddToContact: (payer) => setAddTarget(payer),
    period,
  })

  if (lines.length === 0) {
    return (
      <div className="mt-6" data-testid="sales-payers-tab">
        <div data-testid="sales-payers-empty-period">
          <EmptyState
            title="No payers in this period"
            body="No one paid your Sales account in these days. A longer period may reach further back."
          />
        </div>
      </div>
    )
  }

  return (
    <div className="mt-6" data-testid="sales-payers-tab">
      <SalesBreakdownCard
        testId="sales-by-payer"
        title="By payer"
        description={BY_PAYER_DESCRIPTION}
        nameHeader="Payer"
        countHeader="Payments"
        countNoun="payment"
        lines={lines}
        lastPaidHeader="Last paid"
      />
      {addTarget && (
        <AddPayerContactDialog
          payer={addTarget}
          onSaved={async (address) => {
            // Silent: `refetch` would set `loading` and flash the skeleton.
            await summary.reread()
            setFocusAddress(address.toLowerCase())
          }}
          onClose={() => setAddTarget(null)}
        />
      )}
    </div>
  )
}

export default SalesPayersTab
