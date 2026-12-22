import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Amount } from '@/components/haven/Amount'

function renderAmount(props: Parameters<typeof Amount>[0]) {
  const { container } = render(<Amount {...props} />)
  return container.querySelector('span')!
}

describe('Amount currency mode under a cent (2026-10-22, superseding #3897)', () => {
  it('an outgoing sub-cent figure reads exactly 4 decimals, never "-$0.00"', () => {
    const el = renderAmount({ amount: 0.004, currency: 'USD', direction: 'out' })
    expect(el.textContent).toBe('-$0.0040')
  })

  it('a figure below 0.00005 reads "<" against the smallest showable figure', () => {
    const el = renderAmount({ amount: 0.00003, currency: 'USD', direction: 'out' })
    expect(el.textContent).toBe('-<$0.0001')
  })

  it('zero stays "$0.00"', () => {
    const el = renderAmount({ amount: 0, currency: 'USD' })
    expect(el.textContent).toBe('$0.00')
  })
})

describe('Amount (#853)', () => {
  it('renders a signless neutral figure by default (budgets, balances)', () => {
    const el = renderAmount({ value: '250.00', symbol: 'USDC' })
    expect(el.textContent).toBe('250.00 USDC')
    expect(el.className).toContain('text-[var(--v2-ink)]')
    expect(el.className).toContain('v2-tabular')
  })

  it('incoming gets + and the success tone', () => {
    const el = renderAmount({ value: '12.00', symbol: 'USDC', direction: 'in' })
    expect(el.textContent).toBe('+12.00 USDC')
    expect(el.className).toContain('text-[var(--v2-success)]')
  })

  it('outgoing gets − but STAYS neutral ink — money is calm', () => {
    const el = renderAmount({ value: '12.00', symbol: 'USDC', direction: 'out' })
    expect(el.textContent).toBe('-12.00 USDC')
    expect(el.className).toContain('text-[var(--v2-ink)]')
    // The debit colour belongs to DirectionMark, never the number:
    expect(el.className).not.toContain('debit')
  })

  it('failed renders danger regardless of direction — the only red money gets', () => {
    const el = renderAmount({ value: '80.00', symbol: 'USDC', direction: 'in', failed: true })
    expect(el.className).toContain('text-[var(--v2-danger)]')
    expect(el.className).not.toContain('success')
  })

  // #4312 F, owner ruling 2026-10-23: a failed payment keeps the sign of the
  // direction it WOULD have moved, with no strike-through — the failure reads
  // through the danger tone, the "Failed" badge and the on-chain callout, not
  // through the figure. Pinned whole, not just by class.
  it('a failed figure keeps its direction’s sign, whole, in the danger tone', () => {
    const outgoing = renderAmount({ amount: 0.5, currency: 'USD', direction: 'out', failed: true })
    expect(outgoing.textContent).toBe('-$0.50')
    expect(outgoing.className).toContain('text-[var(--v2-danger)]')
    const incoming = renderAmount({ value: '0.50', symbol: 'USDC', direction: 'in', failed: true })
    expect(incoming.textContent).toBe('+0.50 USDC')
    expect(incoming.className).toContain('text-[var(--v2-danger)]')
  })

  it('size="lg" renders the detail-panel headline scale', () => {
    const el = renderAmount({ value: '320.00', symbol: 'USDC', direction: 'out', size: 'lg' })
    expect(el.className).toContain('text-2xl')
  })

  it('size="md" puts the 20px secondary-figure scale on the span itself (#4259)', () => {
    const el = renderAmount({ value: '42.00', symbol: 'USDC', direction: 'out', size: 'md' })
    expect(el.className).toContain('text-xl')
    expect(el.className).not.toContain('text-sm')
    expect(el.className).not.toContain('text-2xl')
  })

  it('size="sm" stays the default row scale', () => {
    expect(renderAmount({ value: '1.00' }).className).toContain('text-sm')
    expect(renderAmount({ value: '1.00', size: 'sm' }).className).toContain('text-sm')
  })

  it('omits the symbol cleanly when not provided', () => {
    const el = renderAmount({ value: '1.5', direction: 'out' })
    expect(el.textContent).toBe('-1.5')
  })

  // #5193: a caller that formats the figure itself (the Sales payment panel)
  // still needs the mark, and it must be a CHILD of the figure span so it
  // inherits the figure's size and tone. A bare sibling span renders at the
  // inherited body size in default ink — the regression this pins.
  it('draws ≈ inside the figure span in token mode, before the sign (#5193)', () => {
    const el = renderAmount({ value: '4.20', direction: 'in', size: 'lg', approx: true })
    expect(el.textContent).toBe('\u2248 +4.20')
    const mark = el.querySelector('span')!
    expect(mark.getAttribute('title')).toBe("Converted at today's rate")
    // The mark's parent IS the figure span — the one carrying size and tone.
    expect(mark.parentElement).toBe(el)
    expect(el.className).toContain('text-2xl')
    expect(el.className).toContain('text-[var(--v2-success)]')
  })

  it('omits the mark in token mode unless approx is passed', () => {
    expect(renderAmount({ value: '4.20', direction: 'in' }).textContent).toBe('+4.20')
    expect(renderAmount({ value: '4.20', direction: 'in' }).querySelector('span')).toBeNull()
  })
})

/**
 * The currency mode's exact code points (#3805), including the NBSP that
 * `Intl` emits — sv-SE and de-DE set a no-break space before the symbol, and
 * a test that typed a plain space would pass a render that reads differently
 * from the pinned one. The mode formats through `formatFiatDisplay` —
 * `formatFiat`'s output above a cent (#3897): the figures below are
 * byte-for-byte what that formatter produces.
 */
describe('Amount — currency mode (#3805)', () => {
  it('formats the magnitude through formatFiatDisplay (formatFiat above a cent) in the given currency', () => {
    expect(renderAmount({ amount: 9.09, currency: 'SEK' }).textContent).toBe('9,09\u00a0kr')
    expect(renderAmount({ amount: 0.96, currency: 'USD' }).textContent).toBe('$0.96')
    expect(renderAmount({ amount: 0.88, currency: 'EUR' }).textContent).toBe('0,88\u00a0\u20ac')
  })

  it('adds the sign from direction — never from the value', () => {
    expect(renderAmount({ amount: 0.96, currency: 'USD', direction: 'in' }).textContent).toBe('+$0.96')
    expect(renderAmount({ amount: 9.09, currency: 'SEK', direction: 'out' }).textContent).toBe(
      '-9,09\u00a0kr',
    )
  })

  it('does not double-sign a negative magnitude', () => {
    // A negative `amount` is a caller bug or a signed feed; the magnitude is
    // formatted through its absolute value so the sign stays `direction`'s
    // alone.
    expect(renderAmount({ amount: -9.09, currency: 'SEK', direction: 'out' }).textContent).toBe(
      '-9,09\u00a0kr',
    )
    expect(renderAmount({ amount: -9.09, currency: 'SEK', direction: 'in' }).textContent).toBe(
      '+9,09\u00a0kr',
    )
    expect(renderAmount({ amount: -9.09, currency: 'SEK' }).textContent).toBe('9,09\u00a0kr')
  })

  it('puts ≈ before the sign, with the conversion disclosure in its title', () => {
    const el = renderAmount({ amount: 9.09, currency: 'SEK', direction: 'out', approx: true })
    expect(el.textContent).toBe('\u2248 -9,09\u00a0kr')
    const mark = el.querySelector('span')!
    expect(mark.getAttribute('title')).toBe("Converted at today's rate")
  })

  it('renders — for null in secondary ink, never 0,00 kr', () => {
    const el = renderAmount({ amount: null, currency: 'SEK', direction: 'out' })
    expect(el.textContent).toBe('\u2014')
    expect(el.className).toContain('text-[var(--v2-ink-3)]')
    // No sign on an unknown: the state is "no valuation", not a signed zero.
    expect(el.textContent).not.toContain('-')
    // Nor a mark: "≈ —" would claim a conversion that did not happen (#5193).
    expect(renderAmount({ amount: null, currency: 'SEK', approx: true }).textContent).toBe('\u2014')
  })

  it('renders — for a non-finite value too', () => {
    expect(renderAmount({ amount: Number.NaN, currency: 'USD' }).textContent).toBe('\u2014')
    expect(renderAmount({ amount: Number.POSITIVE_INFINITY, currency: 'USD' }).textContent).toBe(
      '\u2014',
    )
  })

  it('renders 0 as a real valuation — zero is a fact, unknown is not', () => {
    expect(renderAmount({ amount: 0, currency: 'SEK' }).textContent).toBe('0,00\u00a0kr')
  })

  it('keeps the size and tabular contracts of the token mode', () => {
    const el = renderAmount({ amount: 320.0, currency: 'USD', direction: 'out', size: 'lg' })
    expect(el.className).toContain('text-2xl')
    expect(el.className).toContain('v2-tabular')
  })
})

describe('Amount never wraps (#4400)', () => {
  it('every mode renders a whitespace-nowrap span — currency, token, unknown, every size', () => {
    const spans = [
      render(<Amount amount={1748.5} currency="SEK" approx size="md" />).container.firstElementChild,
      render(<Amount value="0.123456789" symbol="USDC" />).container.firstElementChild,
      render(<Amount amount={null} currency="USD" size="lg" />).container.firstElementChild,
      render(<Amount amount={12} currency="EUR" size="sm" direction="out" />).container.firstElementChild,
    ]
    for (const span of spans) {
      expect(span?.tagName).toBe('SPAN')
      expect(span?.className.split(/\s+/)).toContain('whitespace-nowrap')
    }
  })
})

describe('Amount currency mode with a column decimal count (#5194)', () => {
  it('decimals={4} prints four decimals, the value rounded to four as received', () => {
    expect(renderAmount({ amount: 12.5, currency: 'USD', decimals: 4 }).textContent).toBe('$12.5000')
    expect(renderAmount({ amount: 12.4983, currency: 'USD', decimals: 4 }).textContent).toBe('$12.4983')
    expect(renderAmount({ amount: 12.4983, currency: 'SEK', decimals: 4 }).textContent).toBe('12,4983\u00a0kr')
  })

  it('decimals={4} keeps the sign and the approx mark around the four-decimal figure', () => {
    const el = renderAmount({ amount: 12.5, currency: 'USD', decimals: 4, direction: 'out', approx: true })
    expect(el.textContent).toBe('≈ -$12.5000')
  })

  it('decimals={2} cannot hide a figure under half a cent', () => {
    expect(renderAmount({ amount: 0.0031, currency: 'USD', decimals: 2 }).textContent).toBe('$0.0031')
    expect(renderAmount({ amount: 0.00002, currency: 'USD', decimals: 2 }).textContent).toBe('<$0.0001')
  })

  it('decimals={2} and absent print two for a figure at or above half a cent', () => {
    expect(renderAmount({ amount: 12.4983, currency: 'USD', decimals: 2 }).textContent).toBe('$12.50')
    expect(renderAmount({ amount: 12.4983, currency: 'USD' }).textContent).toBe('$12.50')
    expect(renderAmount({ amount: 12.5, currency: 'USD' }).textContent).toBe('$12.50')
    expect(renderAmount({ amount: 0.0031, currency: 'USD' }).textContent).toBe('$0.0031')
  })

  it('an unknown amount is still the em dash at any decimal count', () => {
    expect(renderAmount({ amount: null, currency: 'USD', decimals: 4 }).textContent).toBe('\u2014')
    expect(renderAmount({ amount: null, currency: 'USD', decimals: 2 }).textContent).toBe('\u2014')
    expect(renderAmount({ amount: Number.NaN, currency: 'SEK', decimals: 4 }).textContent).toBe('\u2014')
  })
})
