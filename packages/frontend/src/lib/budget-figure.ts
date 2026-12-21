/**
 * The figures of a displayed budget line (#5195 step 1b, epic #5192).
 *
 * Every budget line in the app prints its token amounts through here, so each
 * call site states what its figure IS and the rounding follows from that
 * (owner decisions, Antonio 2026-12-21 on #5195):
 *
 * - a BUDGET, a cap, what is LEFT, a RESERVED sum, an "AT LEAST … spent"
 *   floor: rounded DOWN (`budgetFigure`). None of them may read higher than
 *   it is: a reserved sum agrees with the caps the rows beside it print, and
 *   "at least" stays true. A non-zero amount that rounds down to nothing
 *   reads `<0.0001`;
 * - what is USED or SPENT of a budget: rounded UP (`usedFigure`), so no line
 *   shows more room than there is, and CAPPED at the budget printed beside
 *   it, so the line never reads `1.24 of 1.2399`.
 *
 * Both are `formatTokenAmount` underneath: two decimals, or four; each figure
 * of one line decides its decimals for itself.
 *
 * DISPLAY only. An amount the user types, a prefill, an amount about to be
 * signed or just signed stays exact and never passes through here (see
 * "Token amounts" in docs/product/design-system.md).
 */
import { formatUnits } from 'viem'
import { formatTokenAmount, tokenAmountUnits, type TokenAmountInput } from './token-amount'

/**
 * What a rounded-down figure is. The word changes nothing in the output: it
 * is there so the call site says which figure it prints, and so a reader can
 * check the direction against the rule above.
 */
export type DownFigure = 'budget' | 'left' | 'reserved' | 'at-least-spent'

/**
 * A budget, a remaining amount, a reserved sum or an "at least … spent"
 * floor: rounded DOWN. `null` for an amount the formatter cannot read (the
 * caller keeps its own fallback).
 */
export function budgetFigure(_kind: DownFigure, amount: TokenAmountInput): string | null {
  return formatTokenAmount(amount, 'down')
}

/**
 * A used or spent amount: rounded UP, and capped at the budget printed beside
 * it. Pass `null` for `printedBudget` when no budget figure stands on the
 * same line ("incl. 1.25 USDC by Helper").
 *
 * The cap is decided on the two four-decimal integers (the used amount
 * rounded up, the budget rounded down), never on the printed strings. When
 * the used figure would exceed the budget's, it prints the budget's own
 * string:
 *
 * - used = budget = 1.239999 → `1.2399` beside `1.2399` (not `1.24`);
 * - a budget that prints the floor string (`<0.0001`) caps a non-zero used
 *   amount at that same floor string, since `0.0001` would read higher than
 *   `<0.0001`; a used amount of zero still reads `0.00`;
 * - the cap corrects rounding only (owner decision, Antonio, 2026-12-21): it
 *   applies when the used amount rounded up is not above the budget rounded
 *   up, which every used amount not above its budget satisfies. A used
 *   amount truly above its budget (a budget lowered mid-period)
 *   prints as it is, `3.00 of 2.00`, so an overspend is never hidden. An
 *   excess smaller than 0.0001 cannot show at four decimals either way.
 *
 * A budget the formatter cannot read caps nothing.
 */
export function usedFigure(used: TokenAmountInput, printedBudget: TokenAmountInput | null): string | null {
  const usedUnits = tokenAmountUnits(used, 'up')
  if (usedUnits === null) return null
  if (printedBudget !== null) {
    const budgetUnits = tokenAmountUnits(printedBudget, 'down')
    // Rounding only: a used amount not above its budget never rounds up past
    // the budget rounded up, so the two ceilings agree. Truly above it, the
    // used ceiling is higher and the figure prints as it is.
    const budgetUpUnits = tokenAmountUnits(printedBudget, 'up')
    if (budgetUnits !== null && budgetUpUnits !== null && usedUnits > budgetUnits && usedUnits <= budgetUpUnits) {
      return formatTokenAmount(printedBudget, 'down')
    }
  }
  return formatTokenAmount(used, 'up')
}

/**
 * `budgetFigure` for an ATOMIC amount at a display site that printed viem's
 * `formatUnits(BigInt(atomic), decimals)` before this step. An amount the
 * formatter cannot read (a negative one, a malformed string) takes exactly
 * that old path, so each site keeps its former fallback: `formatUnits` prints
 * a negative amount, and `BigInt` throws on a malformed one for the site's
 * own `try` to catch (or not, as before).
 */
export function budgetFigureAtomic(kind: DownFigure, atomic: string | bigint, decimals: number): string {
  return budgetFigure(kind, { atomic, decimals }) ?? formatUnits(BigInt(atomic), decimals)
}

/** `usedFigure` for atomic amounts on one token, with the same fallback as `budgetFigureAtomic`. */
export function usedFigureAtomic(
  usedAtomic: string | bigint,
  printedBudgetAtomic: string | bigint | null,
  decimals: number,
): string {
  return (
    usedFigure(
      { atomic: usedAtomic, decimals },
      printedBudgetAtomic === null ? null : { atomic: printedBudgetAtomic, decimals },
    ) ?? formatUnits(BigInt(usedAtomic), decimals)
  )
}
