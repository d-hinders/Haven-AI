'use client'

import { ChevronDown } from 'lucide-react'
import { useId, useState, type ReactNode, type Ref } from 'react'
import { Icon } from '@/components/ui/Icon'
import { facetGroupToggleLabel } from './list-controls-copy'
import { listFocusRing } from './list-menu'

/**
 * The disclosure row's button treatment (#5203): the filter group row's, moved
 * here from the phone filter sheet so there is exactly one copy of it. The
 * `aria-disabled:` variants are the locked row's treatment — ink-3 text, no
 * hover fill, a default cursor, focus ring kept — and are inert on every other
 * row. `aria-disabled` rather than `disabled`: a native disabled button leaves
 * the Tab order, and the locked row must stay reachable.
 */
const LIST_DISCLOSURE_ROW_CLASSES = `flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm text-[var(--v2-ink-2)] hover:bg-[var(--v2-surface)] aria-disabled:text-[var(--v2-ink-3)] aria-disabled:hover:bg-transparent aria-disabled:cursor-default ${listFocusRing}`

/**
 * A list disclosure row (#5203): one button that hides a named group of a
 * list's rows behind it, closed by default, naming the group and its size in
 * both states — "Show 3 revoked" / "Hide 3 revoked".
 *
 * ── What it is not ───────────────────────────────────────────────────────────
 *
 * It is not paging: `ListShowMore` (`ListToolbar.tsx`) adds the next page and
 * only ever opens. It is not the desktop filter menus' option-group row: that
 * one is a `role="menuitem"` inside a menu (`FacetMenu.tsx`), reached by
 * arrows, and stays as it is. It is not `<details>`: `<details>` keeps the
 * hidden rows in the DOM and its label cannot change text by itself.
 *
 * ── The text ─────────────────────────────────────────────────────────────────
 *
 * The label comes from `facetGroupToggleLabel` in `list-controls-copy`, called
 * with `'collapsed'`, `'open'` or `'locked'` — the same function the filter
 * menus and the phone sheet use, so the three cannot drift. This file holds no
 * Show/Hide template of its own; a test scans it for one.
 *
 * ── The open state ───────────────────────────────────────────────────────────
 *
 * The component owns it by default: closed, unless `defaultOpen`. A caller
 * that derives the open state from something else — the phone filter sheet,
 * where a group holding the selected value is open on every render — passes
 * `open` and `onOpenChange` instead and owns it. The two modes are never
 * mixed: `open` present means controlled, absent means uncontrolled.
 *
 * ── The region ───────────────────────────────────────────────────────────────
 *
 * The rows come in as `children` and render in a region the component owns,
 * below the button. The region element stays mounted and empty while closed,
 * so `aria-controls` always names an element; only the rows are absent from
 * the DOM. The button itself never unmounts and never moves when the group
 * opens — only its text and chevron change.
 *
 * A `DetailList` is a `<dl>`, so the button cannot sit inside one: the caller
 * renders the visible rows, then this row, then passes the group's rows as
 * `children` (a second `DetailList`, for example).
 *
 * ── The locked state ─────────────────────────────────────────────────────────
 *
 * `locked` is a state, not an action: the group is open because it holds the
 * selected value and cannot be collapsed. The row reads "3 revoked" (no verb),
 * carries `aria-disabled="true"` and `aria-expanded="true"`, stays in the Tab
 * order, and clicking it is a no-op.
 *
 * ── The ref ──────────────────────────────────────────────────────────────────
 *
 * React 19 ref-as-prop: `ref` reaches the `<button>` itself, so a consumer can
 * move focus to the row (#5191 moves focus there after a revoke).
 */
export function ListDisclosureRow({
  count,
  label,
  locked = false,
  defaultOpen = false,
  open,
  onOpenChange,
  divided = false,
  className = '',
  children,
  ref,
}: {
  /** The group's size. At 0 the component renders nothing at all. */
  count: number
  /** The group's noun phrase ("revoked", "inactive agents") — never pluralised. */
  label: string
  /** Open because it holds the selection, and cannot be collapsed. */
  locked?: boolean
  /** The uncontrolled initial state. Closed by default. */
  defaultOpen?: boolean
  /** Controlled open state. Passing it makes the caller the owner. */
  open?: boolean
  /** Called with the next state on every toggle. Never called while locked. */
  onOpenChange?: (open: boolean) => void
  /**
   * The row's own top hairline (`border-t border-[var(--v2-border)]`) — the
   * page-list usage, where the row follows the visible rows. The phone filter
   * sheet's groups sit in a fieldset that already draws its own separators, so
   * it does not pass it.
   */
  divided?: boolean
  /** Classes for the wrapper — spacing, a width cap. */
  className?: string
  /** The group's rows. Absent from the DOM while closed. */
  children: ReactNode
  /** React 19 ref-as-prop: reaches the `<button>`. */
  ref?: Ref<HTMLButtonElement>
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const regionId = useId()
  const isOpen = locked || (open ?? uncontrolledOpen)

  // Nothing to disclose: no row, no region, no button.
  if (count === 0) return null

  const state = locked ? 'locked' : isOpen ? 'open' : 'collapsed'

  return (
    <div className={`${divided ? 'border-t border-[var(--v2-border)] ' : ''}${className}`}>
      <button
        ref={ref}
        type="button"
        aria-expanded={isOpen}
        aria-controls={regionId}
        aria-disabled={locked || undefined}
        onClick={() => {
          // The locked row is a state, not an action: clicking it is a no-op.
          if (locked) return
          const next = !isOpen
          if (open === undefined) setUncontrolledOpen(next)
          onOpenChange?.(next)
        }}
        className={LIST_DISCLOSURE_ROW_CLASSES}
      >
        <Icon
          icon={ChevronDown}
          className={`h-3.5 w-3.5 shrink-0 text-[var(--v2-ink-3)] motion-safe:transition-transform ${isOpen ? '' : '-rotate-90'}`}
        />
        <span className="flex-1 text-left">{facetGroupToggleLabel(count, label, state)}</span>
      </button>
      {/* Mounted and empty while closed, so `aria-controls` always names an
          element; only the rows are absent from the DOM. */}
      <div id={regionId}>{isOpen ? children : null}</div>
    </div>
  )
}
