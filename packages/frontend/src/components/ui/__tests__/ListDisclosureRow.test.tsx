import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ListDisclosureRow } from '../ListDisclosureRow'

const HERE = dirname(fileURLToPath(import.meta.url))
const COMPONENT_SRC = readFileSync(join(HERE, '..', 'ListDisclosureRow.tsx'), 'utf8')
const TOOLBAR_SRC = readFileSync(join(HERE, '..', 'ListToolbar.tsx'), 'utf8')

/** The group's rows, as a caller passes them: a plain list of labels. */
function Rows({ labels }: { labels: string[] }) {
  return (
    <ul>
      {labels.map((label) => (
        <li key={label}>{label}</li>
      ))}
    </ul>
  )
}

describe('ListDisclosureRow (#5203)', () => {
  it('names the group and its size in both states, closed by default', async () => {
    const user = userEvent.setup()
    render(
      <ListDisclosureRow count={3} label="revoked">
        <Rows labels={['Atlas', 'Borealis', 'Cygnus']} />
      </ListDisclosureRow>,
    )

    // Closed by default: the label carries the state, not just the size.
    const toggle = screen.getByRole('button', { name: 'Show 3 revoked' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Hide 3 revoked' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('keeps the region mounted and empty while closed, and holds the rows when open', async () => {
    const user = userEvent.setup()
    render(
      <ListDisclosureRow count={2} label="revoked">
        <Rows labels={['Atlas', 'Borealis']} />
      </ListDisclosureRow>,
    )

    const toggle = screen.getByRole('button', { name: 'Show 2 revoked' })
    const regionId = toggle.getAttribute('aria-controls')
    expect(regionId).toBeTruthy()

    // `aria-controls` always names an element — the region is mounted, empty.
    const region = document.getElementById(regionId!)
    expect(region).not.toBeNull()
    expect(region!.childElementCount).toBe(0)
    expect(screen.queryByText('Atlas')).not.toBeInTheDocument()

    await user.click(toggle)
    expect(document.getElementById(regionId!)).toBe(region)
    expect(region!.childElementCount).toBe(1)
    expect(screen.getByText('Atlas')).toBeInTheDocument()
    expect(screen.getByText('Borealis')).toBeInTheDocument()
  })

  it('toggles by keyboard: Enter and Space', async () => {
    const user = userEvent.setup()
    render(
      <ListDisclosureRow count={1} label="revoked">
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )

    const toggle = screen.getByRole('button', { name: 'Show 1 revoked' })
    toggle.focus()
    expect(toggle).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Hide 1 revoked' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Atlas')).toBeInTheDocument()

    await user.keyboard(' ')
    expect(screen.getByRole('button', { name: 'Show 1 revoked' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Atlas')).not.toBeInTheDocument()
  })

  it('is a plain button reached by Tab, with the filter group row treatment', () => {
    render(
      <ListDisclosureRow count={1} label="revoked">
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    const toggle = screen.getByRole('button', { name: 'Show 1 revoked' })
    expect(toggle.tagName).toBe('BUTTON')
    expect(toggle).toHaveAttribute('type', 'button')
    // The 44px touch target and the system focus ring.
    expect(toggle.className).toMatch(/\bmin-h-11\b/)
    expect(toggle.className).toMatch(/focus-visible:ring-2/)
    // The chevron: 14px, rotated closed, upright open, motion-safe.
    const chevron = toggle.querySelector('svg')!
    expect(chevron.getAttribute('class')).toMatch(/\bh-3\.5\b/)
    expect(chevron.getAttribute('class')).toMatch(/\bw-3\.5\b/)
    expect(chevron.getAttribute('class')).toMatch(/-rotate-90/)
    expect(chevron.getAttribute('class')).toMatch(/motion-safe:transition-transform/)
  })

  it('forwards a ref to its button, so a consumer can move focus to it', () => {
    const ref = createRef<HTMLButtonElement>()
    render(
      <ListDisclosureRow ref={ref} count={1} label="revoked">
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Show 1 revoked' }))
    ref.current!.focus()
    expect(ref.current).toHaveFocus()
  })

  it('renders nothing at count 0', () => {
    const { container } = render(
      <ListDisclosureRow count={0} label="revoked">
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('the locked state is aria-disabled, reads "N label" and does not toggle', async () => {
    const user = userEvent.setup()
    const seen: boolean[] = []
    render(
      <ListDisclosureRow count={2} label="revoked" locked onOpenChange={(next) => seen.push(next)}>
        <Rows labels={['Atlas', 'Borealis']} />
      </ListDisclosureRow>,
    )

    // A state, not an action: no verb, open, and never the `disabled` attribute
    // (which would drop it out of the Tab order).
    const locked = screen.getByRole('button', { name: '2 revoked' })
    expect(locked).toHaveAttribute('aria-disabled', 'true')
    expect(locked).toHaveAttribute('aria-expanded', 'true')
    expect(locked).not.toHaveAttribute('disabled')
    expect(locked).not.toBeDisabled()
    expect(screen.getByText('Atlas')).toBeInTheDocument()

    await user.click(locked)
    expect(screen.getByRole('button', { name: '2 revoked' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Atlas')).toBeInTheDocument()
    // The callback is never called while locked: a caller must not be told the
    // group closed when it cannot.
    expect(seen).toEqual([])
  })

  it('a caller that passes `open` owns the state', async () => {
    const user = userEvent.setup()
    const seen: boolean[] = []
    const { rerender } = render(
      <ListDisclosureRow count={1} label="revoked" open={false} onOpenChange={(next) => seen.push(next)}>
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    // Controlled: the click reports the next state and does NOT move on its own.
    await user.click(screen.getByRole('button', { name: 'Show 1 revoked' }))
    expect(seen).toEqual([true])
    expect(screen.getByRole('button', { name: 'Show 1 revoked' })).toHaveAttribute('aria-expanded', 'false')

    rerender(
      <ListDisclosureRow count={1} label="revoked" open onOpenChange={(next) => seen.push(next)}>
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    expect(screen.getByRole('button', { name: 'Hide 1 revoked' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Atlas')).toBeInTheDocument()
  })

  it('carries its own top hairline only when `divided`', () => {
    const { container, rerender } = render(
      <ListDisclosureRow count={1} label="revoked">
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    expect((container.firstElementChild as HTMLElement).className).not.toMatch(/border-t/)

    rerender(
      <ListDisclosureRow count={1} label="revoked" divided>
        <Rows labels={['Atlas']} />
      </ListDisclosureRow>,
    )
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.className).toMatch(/\bborder-t\b/)
    expect(wrapper.className).toMatch(/border-\[var\(--v2-border\)\]/)
  })
})

describe('ListDisclosureRow — one source for the text and the button (#5203)', () => {
  it('imports its label from list-controls-copy and holds no Show/Hide template', () => {
    // The text has ONE source: `facetGroupToggleLabel`. A copy of the template
    // here would pass every behavioural test above and still drift.
    expect(COMPONENT_SRC).toMatch(/import \{ facetGroupToggleLabel \} from '\.\/list-controls-copy'/)
    expect(COMPONENT_SRC).not.toMatch(/Show \$\{/)
    expect(COMPONENT_SRC).not.toMatch(/Hide \$\{/)
  })

  it('the phone filter sheet has no second copy of the disclosure button', () => {
    // The sheet renders the component; the class string lives in one file.
    expect(TOOLBAR_SRC).not.toMatch(/SHEET_GROUP_TOGGLE_CLASSES/)
    expect(TOOLBAR_SRC).not.toMatch(/min-h-11 w-full items-center gap-2/)
    expect(TOOLBAR_SRC).toMatch(/import \{ ListDisclosureRow \} from '\.\/ListDisclosureRow'/)
    expect(COMPONENT_SRC).toMatch(/min-h-11 w-full items-center gap-2/)
  })
})
