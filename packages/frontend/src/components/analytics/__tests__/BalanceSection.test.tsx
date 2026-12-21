import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BalanceSection } from '../BalanceSection'
import type { AnalyticsBalanceDay } from '@/types/analytics'

/**
 * Balance over time, read per value (#5194): a snapshot under half a cent
 * reads four decimals in the chart's data table and in the spoken summary,
 * never "$0.00", and the days beside it keep two.
 *
 * jsdom applies no stylesheet, so both renderings (the `hidden lg:block` /
 * `lg:hidden` pair) are in the tree; each assertion reads the first.
 */
function mount(values: string[], currency: 'USD' | 'EUR' | 'SEK' = 'USD') {
  const balanceByDay: AnalyticsBalanceDay[] = values.map((value, index) => ({
    date: `2026-07-0${index + 1}`,
    value,
  }))
  const { container } = render(<BalanceSection balanceByDay={balanceByDay} currency={currency} rangeDays={7} />)
  const table = container.querySelector('[data-testid="chart-data-table"]')!
  return {
    cells: Array.from(table.querySelectorAll('tbody tr')).map((tr) => tr.querySelector('td')!.textContent),
    caption: table.querySelector('caption')!.textContent,
    spoken: container.querySelector('svg[role="img"]')!.getAttribute('aria-label'),
  }
}

describe('BalanceSection — a snapshot under half a cent (#5194)', () => {
  it('reads four decimals in the data table, and two on the days beside it', () => {
    const { cells } = mount(['0.0031', '12.4983', '0.0049'])
    expect(cells).toEqual(['$0.0031', '$12.50', '$0.0049'])
  })

  it('reads four decimals in the spoken summary, the change included', () => {
    const { spoken, caption } = mount(['0.0031', '0.0031', '0.0049'])
    expect(spoken).toBe(
      'Balance over 7 days: started at $0.0031 and ended at $0.0049, Net change +$0.0018 across the range.',
    )
    // The table's caption is the same sentence, from the same array.
    expect(caption).toBe(spoken)
  })

  it('reads "<" for a snapshot under the four-decimal floor', () => {
    const { cells, spoken } = mount(['0.00002', '1', '1'])
    expect(cells[0]).toBe('<$0.0001')
    expect(spoken).toContain('started at <$0.0001')
  })

  it('keeps a zero snapshot at "$0.00" and the currency voice at four decimals', () => {
    expect(mount(['0', '1', '1']).cells[0]).toBe('$0.00')
    expect(mount(['0.0031', '1', '1'], 'SEK').cells[0]).toBe('0,0031\u00a0kr')
  })
})
