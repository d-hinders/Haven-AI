'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Card } from '@/components/ui/Card'
import { Row } from '@/components/ui/Row'
import { Table, tableColumnClass, tableHideFromClass } from '@/components/ui/Table'
import { salesColumnTexts, type SalesMoney } from '@/lib/sales'

/**
 * One breakdown of the period's revenue — By product on the Analytics Revenue
 * side, By payer on the Sales Payers tab — the
 * Analytics `MerchantsTable` model (#4900): a Table from `lg` up, and below it
 * the same lines as a `Row` list, because a column collapse would silently
 * drop a figure the line exists to show. Each line is one name, its kind or
 * detail beneath, its revenue and its count of payments; the two layouts print
 * the same fields from the same array and are complements by construction
 * (`hidden lg:block` beside `lg:hidden`).
 *
 * By payer adds a "Last paid" column (#4960), on the Table column collapse
 * `MerchantsTable` models: the column reveals at the `md` container stage
 * (`revealAt` on the header, `tableColumnClass` on the cell), and while it is
 * collapsed the same time rides under the name (`tableHideFromClass`), so no
 * width drops it. The phone list carries it on the line under the name.
 */
export interface BreakdownLine {
  key: string
  /** The line's name. */
  name: string
  /** What the name is: a kind, a short address, or why the line exists. */
  detail?: ReactNode
  /**
   * Revenue, atomic USDC (#5193): the card decides the Revenue column's
   * decimals ONCE for the whole column, so the decimal points line up.
   */
  revenueRaw: string
  count: number
  /** A muted line is one that is not a real entity ("No product"). */
  muted?: boolean
  /** Overrides the card's count noun for this line ("No product" counts payments, not sales). */
  countNoun?: string
  /** When this payer last paid, already formatted (#4960); absent on a folded or unattributed line. */
  lastPaid?: string
  /**
   * A trailing action for this line (#5190) — the Payers tab's "Add to
   * contacts". The card renders an action COLUMN only when at least one line
   * carries one, so a card that passes none (Analytics' By product) is
   * unchanged in markup and in pixels.
   */
  action?: ReactNode
  /**
   * A stable key for this line's NAME element (#5190), so a caller can move
   * focus back to it after the line changes — the Payers tab does this once a
   * saved contact replaces the row's "Wallet". The name is then programmatically
   * focusable (`tabIndex={-1}`), never a tab stop.
   */
  focusKey?: string
  /**
   * Where this line's name goes (#5189): the Overview filtered to the payer or
   * product the line stands for. The NAME is the link, in both layouts; the row
   * is never one, so a row action (#5190's "Add to contacts") is never nested
   * inside a link. A line without an href (a folded line, a product with no
   * sales) renders the plain name it rendered before.
   */
  href?: string
}

const CELL = 'px-4 py-3'

/**
 * The name-cell link's shape (#5189), as Analytics' Merchants table has it
 * (`MerchantsTable.tsx`): the name keeps its own ink and gains the standard
 * focus ring, so a linked row and an unlinked one read the same until focused.
 * Exported because the Products table's name cell is the same link.
 */
export const NAME_LINK_FOCUS = 'rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80'

/** "Last paid today, 14:17": the column's value inside a sentence ("Today" opens the column's cell, not a clause). */
function lastPaidPhrase(header: string, value: string): string {
  return `${header} ${value.replace(/^Today/, 'today')}`
}

export function SalesBreakdownCard({
  title,
  description,
  nameHeader,
  countHeader,
  countNoun,
  lines,
  money,
  testId,
  lastPaidHeader,
}: {
  title: string
  description: string
  nameHeader: string
  countHeader: string
  /** Singular noun for the phone line ("sale" → "3 sales"). */
  countNoun: string
  lines: BreakdownLine[]
  /** How the figures strike: the Revenue column's decimals are decided from it (#5193). */
  money: SalesMoney
  testId: string
  /** The "Last paid" column's header; omitted, the card has no such column. */
  lastPaidHeader?: string
}) {
  // #5190: the action column exists only when a line carries an action. A card
  // that passes none renders exactly the markup it rendered before.
  const hasActions = lines.some((line) => line.action !== undefined)
  // #5193: ONE precision decision for the Revenue column — four decimals for
  // every line when any line needs them, two otherwise — so the decimal points
  // line up down the column. The phone list prints the same strings.
  const revenues = salesColumnTexts(
    lines.map((line) => line.revenueRaw),
    money,
  )
  return (
    <div data-testid={testId}>
    <Card hover={false} className="overflow-hidden">
      <Card.Header as="h2" title={title} description={description} />

      <div className="hidden lg:block">
        <Table>
          <Table.Head collapseWhenNarrow={false}>
            <tr>
              <Table.HeaderCell align="left">{nameHeader}</Table.HeaderCell>
              <Table.HeaderCell align="right">Revenue</Table.HeaderCell>
              <Table.HeaderCell align="right">{countHeader}</Table.HeaderCell>
              {lastPaidHeader ? (
                <Table.HeaderCell align="left" revealAt="md">
                  {lastPaidHeader}
                </Table.HeaderCell>
              ) : null}
              {hasActions ? <Table.HeaderCell align="right" srLabel="Actions" /> : null}
            </tr>
          </Table.Head>
          <Table.Body>
            {lines.map((line, index) => (
              <tr key={line.key} className="transition-colors duration-150 hover:bg-[var(--v2-surface-hover)]">
                <td className={CELL}>
                  <span className="inline-flex flex-col">
                    {line.href ? (
                      <Link
                        href={line.href}
                        className={`inline-flex min-w-0 text-left ${NAME_LINK_FOCUS} text-sm font-medium ${line.muted ? 'text-[var(--v2-ink-3)]' : 'text-[var(--v2-ink)]'}`}
                        data-line-name={line.focusKey}
                      >
                        {line.name}
                      </Link>
                    ) : (
                      <span
                        className={`text-sm font-medium ${line.muted ? 'text-[var(--v2-ink-3)]' : 'text-[var(--v2-ink)]'}`}
                        data-line-name={line.focusKey}
                        tabIndex={line.focusKey ? -1 : undefined}
                      >
                        {line.name}
                      </span>
                    )}
                    {line.detail ? <span className="v2-tabular text-xs text-[var(--v2-ink-3)]">{line.detail}</span> : null}
                    {lastPaidHeader && line.lastPaid ? (
                      <span
                        className={`v2-tabular text-xs text-[var(--v2-ink-3)] ${tableHideFromClass('md')}`}
                        data-testid="breakdown-last-paid-inline"
                      >
                        {lastPaidPhrase(lastPaidHeader, line.lastPaid)}
                      </span>
                    ) : null}
                  </span>
                </td>
                <td className={`${CELL} text-right`}>
                  <span className="v2-tabular text-sm font-medium text-[var(--v2-ink)]">{revenues[index]}</span>
                </td>
                <td className={`${CELL} text-right`}>
                  <span className="v2-tabular text-sm text-[var(--v2-ink-2)]">{line.count}</span>
                </td>
                {lastPaidHeader ? (
                  <td className={`${CELL} ${tableColumnClass('md')}`} data-testid="breakdown-last-paid-cell">
                    <span className="v2-tabular text-sm text-[var(--v2-ink-2)]">{line.lastPaid ?? ''}</span>
                  </td>
                ) : null}
                {hasActions ? (
                  <td className={`${CELL} text-right`} data-testid="breakdown-action-cell">
                    {line.action ?? null}
                  </td>
                ) : null}
              </tr>
            ))}
          </Table.Body>
        </Table>
      </div>

      <div className="divide-y divide-[var(--v2-table-row-border)] lg:hidden">
        {lines.map((line, index) => (
          <div key={line.key} className="px-4 py-3">
            <Row
              title={
                line.href ? (
                  // Inline, not `inline-flex`: the row's title paragraph is the
                  // truncating box, and an atomic inline child would clip a long
                  // name without an ellipsis.
                  <Link
                    href={line.href}
                    className={`${NAME_LINK_FOCUS} ${line.muted ? 'text-[var(--v2-ink-3)]' : ''}`}
                    data-line-name={line.focusKey}
                  >
                    {line.name}
                  </Link>
                ) : (
                  <span
                    className={`truncate ${line.muted ? 'text-[var(--v2-ink-3)]' : ''}`}
                    data-line-name={line.focusKey}
                    tabIndex={line.focusKey ? -1 : undefined}
                  >
                    {line.name}
                  </span>
                )
              }
              subtitle={
                <span className="v2-tabular">
                  {line.count} {line.countNoun ?? countNoun}
                  {line.count === 1 ? '' : 's'}
                  {line.detail ? <> · {line.detail}</> : null}
                  {lastPaidHeader && line.lastPaid ? <> · {lastPaidPhrase(lastPaidHeader, line.lastPaid)}</> : null}
                </span>
              }
              trailing={
                line.action ? (
                  <span className="flex flex-col items-end gap-1.5">
                    <span className="v2-tabular text-sm font-medium text-[var(--v2-ink)]">{revenues[index]}</span>
                    {line.action}
                  </span>
                ) : (
                  <span className="v2-tabular text-sm font-medium text-[var(--v2-ink)]">{revenues[index]}</span>
                )
              }
              density="flush"
            />
          </div>
        ))}
      </div>
    </Card>
    </div>
  )
}
