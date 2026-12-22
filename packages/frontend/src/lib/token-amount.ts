/**
 * The ONE display formatter for a token amount (#5195 step 1a, epic #5192).
 *
 * The rule (owner decisions: d-hinders 2026-12-10 on #5192, Antonio
 * 2026-12-21 on #5195):
 *
 * - two decimals by default, four when the amount ROUNDED TO FOUR in the
 *   asked direction is not a whole hundredth; never one, three, five or none
 *   ("always two": a zero reads `0.00`, 250 reads `250.00`);
 * - `'down'` (a balance, a budget, what is left): the figure never reads
 *   higher than the amount. A non-zero amount that rounds down to nothing
 *   reads `<0.0001`, never `0.0000` or `0.00`;
 * - `'up'` (what is used or spent): the figure never reads lower than the
 *   amount. Its smallest non-zero output is `0.0001`; the floor string is
 *   never printed in this direction;
 * - integer and string arithmetic only. No amount passes through a float, so
 *   `0.57` cannot land at `0.5699` and an 18-decimal amount keeps every digit
 *   it is judged on.
 *
 * This is a DISPLAY function. What the user types, a prefill, an amount about
 * to be signed or just signed, a price, and a string the backend already
 * formatted are exempt and never pass through here (see "Token amounts" in
 * docs/product/design-system.md).
 *
 * It lives in its own module rather than in `lib/format.ts`: that file's fiat
 * helpers are float-and-Intl by design (a booked figure, rounded to nearest),
 * and this one must stay free of both.
 */

/** Which way a figure with more than four decimals is rounded. */
export type TokenRounding = 'down' | 'up'

/**
 * The amount to print, non-negative:
 * - a decimal string as the wire's `formatted` fields carry it (`'1.234'`,
 *   `'0'`, `'1250.00'`): digits, optionally one `.` and more digits;
 * - or an atomic amount (a bigint or a string of digits) with the token's
 *   decimals.
 */
export type TokenAmountInput = string | { atomic: bigint | string; decimals: number }

export interface TokenAmountOptions {
  /** en-US thousands separators in the integer part (`1,234.50`). Off by default. */
  grouping?: boolean
  /**
   * A column's answer (`tokenAmountDecimals` over its values): at 4 every
   * value prints four decimals so the decimal points line up. It can only
   * RAISE precision: at 2 or absent a value that needs four still prints
   * four.
   */
  columnDecimals?: 2 | 4
}

/** The floor string: a non-zero amount that rounds DOWN to nothing at four decimals. */
export const TOKEN_AMOUNT_FLOOR = '<0.0001'

/** An amount in units of 0.0001, with whether anything was cut below that. */
interface Scaled {
  /** floor(amount * 10^4) */
  units: bigint
  /** True when the amount has a non-zero digit past its fourth decimal. */
  remainder: boolean
}

const DECIMAL_STRING = /^(\d+)(?:\.(\d*))?$/
const DIGITS = /^\d+$/

function scale(amount: TokenAmountInput): Scaled | null {
  if (typeof amount === 'string') {
    const match = DECIMAL_STRING.exec(amount)
    if (!match) return null
    const frac = match[2] ?? ''
    return {
      units: BigInt(match[1] + frac.slice(0, 4).padEnd(4, '0')),
      remainder: /[1-9]/.test(frac.slice(4)),
    }
  }
  const { atomic, decimals } = amount
  if (!Number.isInteger(decimals) || decimals < 0) return null
  let value: bigint
  if (typeof atomic === 'bigint') value = atomic
  else if (DIGITS.test(atomic)) value = BigInt(atomic)
  else return null
  if (value < 0n) return null
  if (decimals <= 4) return { units: value * 10n ** BigInt(4 - decimals), remainder: false }
  const divisor = 10n ** BigInt(decimals - 4)
  return { units: value / divisor, remainder: value % divisor !== 0n }
}

/** The amount in units of 0.0001 after rounding in the asked direction. */
function rounded(scaled: Scaled, direction: TokenRounding): bigint {
  return direction === 'up' && scaled.remainder ? scaled.units + 1n : scaled.units
}

/**
 * How many decimals the rule gives this amount in this direction: four when
 * the amount rounded to four is not a whole hundredth, or when it is a
 * non-zero amount that rounds down to nothing (the floor string stands in
 * the four-decimal column). `null` for an amount `formatTokenAmount` cannot
 * read. Asked of a set by a column: four if any value answers four.
 */
export function tokenAmountDecimals(amount: TokenAmountInput, direction: TokenRounding): 2 | 4 | null {
  const scaled = scale(amount)
  if (!scaled) return null
  const units = rounded(scaled, direction)
  if (units === 0n) return scaled.remainder ? 4 : 2
  return units % 100n === 0n ? 2 : 4
}

/**
 * The amount in units of 0.0001 after rounding in the asked direction, or
 * `null` for an amount `formatTokenAmount` cannot read. This is the integer
 * two printed figures are COMPARED on (the used-figure cap in
 * `lib/budget-figure.ts`, #5195 step 1b): never compare the printed strings.
 * A non-zero amount that rounds down to nothing answers `0n`, like zero.
 */
export function tokenAmountUnits(amount: TokenAmountInput, direction: TokenRounding): bigint | null {
  const scaled = scale(amount)
  return scaled ? rounded(scaled, direction) : null
}

/**
 * A token amount as displayed text, WITHOUT its symbol: `1.00`, `1.2340`,
 * `1234.50` (`1,234.50` with `grouping`), `<0.0001`.
 *
 * A malformed string or amount returns `null` rather than throwing, so a
 * render path cannot crash on a wire surprise and each call site keeps its own fallback (the
 * Holdings amount prints the served string). Malformed means: a decimal
 * string that is not digits with at most one `.` (a sign, an exponent,
 * grouping, an empty string), an atomic string that is not digits, a negative
 * bigint, or decimals that are not a non-negative integer. A caller with a
 * signed figure formats the magnitude and places the sign itself.
 */
export function formatTokenAmount(
  amount: TokenAmountInput,
  direction: TokenRounding,
  options: TokenAmountOptions = {},
): string | null {
  const scaled = scale(amount)
  if (!scaled) return null
  const units = rounded(scaled, direction)
  // Only 'down' can reach zero with a remainder: 'up' added one above.
  if (units === 0n && scaled.remainder) return TOKEN_AMOUNT_FLOOR
  const four = options.columnDecimals === 4 || units % 100n !== 0n
  const whole = (units / 10000n).toString()
  const frac = (units % 10000n).toString().padStart(4, '0')
  const integer = options.grouping ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : whole
  return `${integer}.${four ? frac : frac.slice(0, 2)}`
}
