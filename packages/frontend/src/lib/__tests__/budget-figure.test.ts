/**
 * #5195 step 1b — the budget-figure layer over `formatTokenAmount`: which
 * figure rounds which way, the used-figure cap and its edges, and the
 * exact-path fallback the atomic variants keep for an amount the formatter
 * cannot read.
 */
import { describe, expect, it } from 'vitest'
import { formatUnits } from 'viem'
import { budgetFigure, budgetFigureAtomic, usedFigure, usedFigureAtomic, type DownFigure } from '../budget-figure'
import { TOKEN_AMOUNT_FLOOR, tokenAmountUnits } from '../token-amount'

const usdc = (atomic: string | bigint) => ({ atomic, decimals: 6 })

describe('budgetFigure: a budget, what is left, a reserved sum, an "at least" floor round DOWN', () => {
  const kinds: DownFigure[] = ['budget', 'left', 'reserved', 'at-least-spent']

  it.each(kinds)('%s pads to two decimals', (kind) => {
    expect(budgetFigure(kind, usdc('250000000'))).toBe('250.00')
    expect(budgetFigure(kind, usdc('187500000'))).toBe('187.50')
    expect(budgetFigure(kind, usdc('12500000'))).toBe('12.50')
    expect(budgetFigure(kind, usdc('0'))).toBe('0.00')
  })

  it.each(kinds)('%s prints four decimals when the amount needs them, never rounding up', (kind) => {
    expect(budgetFigure(kind, usdc('1239999'))).toBe('1.2399')
    expect(budgetFigure(kind, usdc('1234000'))).toBe('1.2340')
    expect(budgetFigure(kind, usdc('2500'))).toBe('0.0025')
  })

  it.each(kinds)('%s prints the floor string for a non-zero amount that rounds down to nothing', (kind) => {
    expect(budgetFigure(kind, usdc('1'))).toBe(TOKEN_AMOUNT_FLOOR)
    expect(budgetFigure(kind, usdc('99'))).toBe('<0.0001')
  })

  it('answers null for an amount the formatter cannot read', () => {
    expect(budgetFigure('budget', usdc('-5'))).toBeNull()
    expect(budgetFigure('budget', usdc('abc'))).toBeNull()
  })
})

describe('usedFigure: rounds UP, capped at the budget printed beside it', () => {
  it('rounds up where the same amount as a remaining figure rounds down', () => {
    expect(usedFigure(usdc('1234001'), null)).toBe('1.2341')
    expect(budgetFigure('left', usdc('1234001'))).toBe('1.2340')
    expect(usedFigure(usdc('1239999'), null)).toBe('1.24')
    expect(budgetFigure('left', usdc('1239999'))).toBe('1.2399')
  })

  it('zero reads 0.00, and the smallest non-zero used figure is 0.0001', () => {
    expect(usedFigure(usdc('0'), usdc('3000000'))).toBe('0.00')
    expect(usedFigure(usdc('1'), usdc('3000000'))).toBe('0.0001')
    expect(usedFigure(usdc('1'), null)).toBe('0.0001')
  })

  it('pads like every figure', () => {
    expect(usedFigure(usdc('1500000'), usdc('3000000'))).toBe('1.50')
    expect(usedFigure(usdc('1500'), usdc('2500'))).toBe('0.0015')
  })

  it('the cap: used = budget = 1.239999 reads 1.2399 beside 1.2399, never 1.24', () => {
    expect(usedFigure(usdc('1239999'), usdc('1239999'))).toBe('1.2399')
    expect(budgetFigure('budget', usdc('1239999'))).toBe('1.2399')
  })

  it('the cap binds only when the rounded-up figure would exceed the printed budget', () => {
    // 1.23991 of 1.24: rounds up to 1.24, which is the budget. No cap needed.
    expect(usedFigure(usdc('1239910'), usdc('1240000'))).toBe('1.24')
    // 1.239901 of 1.239999: rounds up to 1.24, above the printed 1.2399.
    expect(usedFigure(usdc('1239901'), usdc('1239999'))).toBe('1.2399')
    // 1.2398 of 1.239999: 1.2398 is below the printed budget and stays.
    expect(usedFigure(usdc('1239800'), usdc('1239999'))).toBe('1.2398')
  })

  it('a budget that prints the floor string caps a non-zero used figure at the floor string', () => {
    expect(budgetFigure('budget', usdc('2'))).toBe('<0.0001')
    expect(usedFigure(usdc('1'), usdc('2'))).toBe('<0.0001')
    expect(usedFigure(usdc('2'), usdc('2'))).toBe('<0.0001')
    // Nothing used still reads zero beside it.
    expect(usedFigure(usdc('0'), usdc('2'))).toBe('0.00')
  })

  it('the cap corrects rounding only: a used amount truly above its budget prints as it is', () => {
    // A budget lowered mid-period: the overspend shows (owner decision,
    // Antonio, 2026-12-21), it is never hidden behind the budget's figure.
    expect(usedFigure(usdc('3000000'), usdc('2000000'))).toBe('3.00')
    expect(usedFigure(usdc('1240100'), usdc('1239999'))).toBe('1.2401')
    expect(usedFigure(usdc('1'), usdc('0'))).toBe('0.0001')
    // Above by less than 0.0001, inside one four-decimal step: still above,
    // so it still shows. Only a used amount not above its budget is capped.
    expect(usedFigure(usdc('1239999'), usdc('1239910'))).toBe('1.24')
    expect(usedFigure(usdc('1239910'), usdc('1239900'))).toBe('1.24')
    expect(usedFigure(usdc('1239910'), usdc('1239999'))).toBe('1.2399')
    // Exact across precisions: a decimal-string budget beside an atomic used.
    expect(usedFigure({ atomic: '1239999', decimals: 6 }, '1.239999')).toBe('1.2399')
    expect(usedFigure({ atomic: '1240000', decimals: 6 }, '1.239999')).toBe('1.24')
  })

  it('a budget the formatter cannot read caps nothing', () => {
    expect(usedFigure(usdc('1239999'), usdc('abc'))).toBe('1.24')
  })

  it('answers null for a used amount the formatter cannot read', () => {
    expect(usedFigure(usdc('-1'), usdc('2000000'))).toBeNull()
  })

  it('property: within the budget the printed used figure never exceeds it; above it, it always does', () => {
    // A small deterministic generator: no dependency, the same cases each run.
    let seed = 0x5195
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed
    }
    for (let i = 0; i < 2000; i += 1) {
      const budget = BigInt(next() % 3_000_000)
      const used = BigInt(next() % 3_000_000)
      const printedUsed = usedFigure(usdc(used), usdc(budget))!
      const printedBudget = budgetFigure('budget', usdc(budget))!
      const usedUnits = printedUsed === TOKEN_AMOUNT_FLOOR ? 0n : tokenAmountUnits(printedUsed, 'down')!
      const budgetUnits = printedBudget === TOKEN_AMOUNT_FLOOR ? 0n : tokenAmountUnits(printedBudget, 'down')!
      const budgetDown = tokenAmountUnits(usdc(budget), 'down')!
      if (used <= budget) {
        // Within the budget at four decimals: never printed above it.
        expect(usedUnits <= budgetUnits).toBe(true)
      } else {
        // Truly above it, by however little: printed above it, never capped.
        expect(usedUnits > budgetUnits).toBe(true)
      }
      // And when the amount fits under the printed budget it is never understated.
      if (tokenAmountUnits(usdc(used), 'up')! <= budgetDown) {
        expect(usedUnits * 100n >= used).toBe(true)
      }
    }
  })
})

describe('the atomic variants keep the exact path for what the formatter cannot read', () => {
  it('a readable amount prints through the formatter', () => {
    expect(budgetFigureAtomic('budget', '250000000', 6)).toBe('250.00')
    expect(budgetFigureAtomic('left', 187500000n, 6)).toBe('187.50')
    expect(usedFigureAtomic('1239999', '1239999', 6)).toBe('1.2399')
    expect(usedFigureAtomic('1239999', null, 6)).toBe('1.24')
  })

  it('a negative amount prints as viem printed it before', () => {
    expect(budgetFigureAtomic('budget', '-5000000', 6)).toBe(formatUnits(-5000000n, 6))
    expect(budgetFigureAtomic('budget', '-5000000', 6)).toBe('-5')
    expect(usedFigureAtomic('-1500000', '3000000', 6)).toBe('-1.5')
  })

  it('a malformed amount throws as `BigInt` threw before, for the call site to catch', () => {
    expect(() => budgetFigureAtomic('budget', 'not-a-number', 6)).toThrow(SyntaxError)
    expect(() => usedFigureAtomic('1.5', '3000000', 6)).toThrow(SyntaxError)
  })
})
