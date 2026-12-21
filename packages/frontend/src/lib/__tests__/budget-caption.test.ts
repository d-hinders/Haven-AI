import { describe, expect, it } from 'vitest'
import { currentPeriodBounds } from '@haven_ai/core'
import {
  budgetCaption,
  budgetNoteLine,
  budgetPeriodWords,
  budgetReservedNote,
  formatNextEvent,
  nextRefillAt,
  selectPrimaryBudgets,
  type BudgetCaptionRow,
} from '../budget-caption'

// The #3806 anchor: a period runs from start_date. start 2026-10-08T12:02:00Z,
// daily, read at 2026-10-09T09:00:00Z → the current period ends 12:02:00Z.
const ANCHOR_START = 1_791_460_920
const ANCHOR_NOW = Date.parse('2026-10-09T09:00:00Z')

function row(overrides: Partial<BudgetCaptionRow> = {}): BudgetCaptionRow {
  return {
    token: 'USDC',
    recipient: null,
    startSec: ANCHOR_START,
    periodSeconds: 86_400,
    expiresSec: null,
    budgetAtomic: '5000000',
    usedAtomic: '1250000',
    readFromChain: true,
    periodEndMs: null,
    symbol: 'USDC',
    chainId: 8453,
    ...overrides,
  }
}

describe('the anchor (#3806)', () => {
  it('start 2026-10-08T12:02Z + 1 day, read 2026-10-09T09:00Z → next refill 2026-10-09T12:02Z', () => {
    expect(nextRefillAt(ANCHOR_START, 86_400, ANCHOR_NOW)).toBe(Date.parse('2026-10-09T12:02:00Z'))
  })

  it('the next refill is the shared currentPeriodBounds end — one definition, both sides', () => {
    expect(nextRefillAt(ANCHOR_START, 86_400, ANCHOR_NOW)).toBe(
      currentPeriodBounds(ANCHOR_START, 86_400, Math.floor(ANCHOR_NOW / 1000)).end * 1000,
    )
  })

  it('rendered in a named zone it reads 14:02 — and 13:02 across the 2026-10-25 DST change', () => {
    // Three days before the refill the weekday branch renders the time of day:
    // 12:02Z is 14:02 in Stockholm while CEST (UTC+2) holds…
    const before = Date.parse('2026-10-06T09:00:00Z')
    expect(formatNextEvent(nextRefillAt(ANCHOR_START, 86_400, before), before, 'Europe/Stockholm')).toBe('Fri 14:02')
    // …and 13:02 once CET (UTC+1) begins on 2026-10-25. The boundary keeps its
    // UTC phase; the zone's rendering moves under it.
    const afterStart = 1_793_016_120 // 2026-10-26T12:02:00Z
    const afterNow = Date.parse('2026-10-24T09:00:00Z')
    expect(formatNextEvent(nextRefillAt(afterStart, 86_400, afterNow), afterNow, 'Europe/Stockholm')).toBe('Tue 13:02')
  })
})

describe('the next-refill property', () => {
  // Deterministic PRNG so a failure is reproducible from this file alone.
  let seed = 0x3806
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed % n
  }

  it('next refill = currentPeriodBounds(start, P, floor(now/1000)).end, over random start, P ≥ 60, read time and lag up to 3P', () => {
    for (let i = 0; i < 500; i++) {
      const periodSeconds = 60 + rand(3_000_000)
      // The read's own period_end may lag the true boundary by up to 3P: the
      // anchor still decides, and the refill never lands at or before now.
      const startSec = 1_700_000_000 + rand(50_000_000)
      const boundarySec = currentPeriodBounds(startSec, periodSeconds, 1_900_000_000).end
      const lagSec = rand(periodSeconds * 3)
      const nowMs = (boundarySec - lagSec) * 1000 + rand(1_000)
      const refill = nextRefillAt(startSec, periodSeconds, nowMs)
      expect(refill).toBe(currentPeriodBounds(startSec, periodSeconds, Math.floor(nowMs / 1000)).end * 1000)
      expect(refill).toBeGreaterThan(nowMs)
    }
  })

  it('includes now = boundary + {−1000, −1, 0, +1, +999} ms — the ceil((now−end)/P) mutant dies at +0', () => {
    // start 12:02:00Z, daily: the boundary after the anchor now is 12:02:00Z
    // on 10-09. A mutant that rolls with ceil((now−end)/P) instead of the
    // anchor's floor returns the boundary ITSELF when now lands exactly on
    // it — a refill in the past.
    const boundaryMs = 1_791_547_320_000 // 2026-10-09T12:02:00Z
    for (const delta of [-1_000, -1, 0, 1, 999]) {
      const nowMs = boundaryMs + delta
      expect(nextRefillAt(ANCHOR_START, 86_400, nowMs)).toBe(
        currentPeriodBounds(ANCHOR_START, 86_400, Math.floor(nowMs / 1000)).end * 1000,
      )
      expect(nextRefillAt(ANCHOR_START, 86_400, nowMs)).toBeGreaterThan(nowMs)
    }
  })
})

describe('period words (owner decision 2)', () => {
  it('the named rhythms', () => {
    expect(budgetPeriodWords(86_400)).toBe('per day')
    expect(budgetPeriodWords(604_800)).toBe('per week')
    expect(budgetPeriodWords(2_592_000)).toBe('per month')
    expect(budgetPeriodWords(3_600)).toBe('per hour')
  })

  it('anything else: the largest unit that divides it exactly', () => {
    expect(budgetPeriodWords(60)).toBe('every 1 minute')
    expect(budgetPeriodWords(90)).toBe('every 90 seconds')
    expect(budgetPeriodWords(5_400)).toBe('every 90 minutes')
    expect(budgetPeriodWords(14_400)).toBe('every 4 hours')
    expect(budgetPeriodWords(86_401)).toBe('every 86401 seconds')
    expect(budgetPeriodWords(1_209_600)).toBe('every 14 days')
    expect(budgetPeriodWords(31_536_000)).toBe('every 365 days')
  })
})

describe('next-event phrasing', () => {
  const now = Date.parse('2026-10-09T09:00:00Z')
  it('under 24 h: relative', () => {
    expect(formatNextEvent(now + 45 * 60_000, now, 'UTC')).toBe('in 45m')
    expect(formatNextEvent(now + 5 * 3_600_000, now, 'UTC')).toBe('in 5h')
  })

  it('under 7 days: weekday and 24-hour time, in the explicit zone', () => {
    expect(formatNextEvent(Date.parse('2026-10-14T14:02:00Z'), now, 'UTC')).toBe('Wed 14:02')
  })

  it('otherwise: day and month', () => {
    expect(formatNextEvent(Date.parse('2026-11-14T00:00:00Z'), now, 'UTC')).toBe('14 Nov')
  })
})

describe('states', () => {
  it('meter: used of cap, two decimals, with the next event', () => {
    const caption = budgetCaption(row(), { nowMs: ANCHOR_NOW, timeZone: 'UTC' })
    expect(caption).toEqual({
      kind: 'meter',
      usedPercent: 25,
      label: 'USDC budget used',
      caption: '1.25 of 5.00 USDC used this period · refills in 3h',
    })
  })

  // #4333: the analytics read projects a symbol-only row — `chainId: null` —
  // because the overview carries the token's SYMBOL, not its chain. The
  // caption must divide by the SYMBOL's decimals (the same table
  // `formatAllowanceForToken` consults), not a blind 18: a 1.00 USDC budget
  // is 1_000_000 atomic, and at 18 decimals it read "0.00 of 0.00".
  it('a symbol-only row (chainId null) divides by the symbol\u2019s decimals, so 1.00 USDC reads 0.00 of 1.00 (#4333)', () => {
    const caption = budgetCaption(
      row({
        budgetAtomic: '1000000',
        usedAtomic: '0',
        chainId: null,
        // A period end after now, so the caption is the meter and its refill
        // phrase is the deterministic relative band.
        periodEndMs: ANCHOR_NOW + 3_600_000,
      }),
      { nowMs: ANCHOR_NOW, timeZone: 'UTC' },
    )
    expect(caption.kind).toBe('meter')
    if (caption.kind !== 'meter') return
    // Full style joins the figures and the symbol with a plain space; the
    // " · " separators are the caption's own. Asserted as the whole string so
    // a decimals regression cannot hide behind a partial match.
    expect(caption.caption).toBe('0.00 of 1.00 USDC used this period · refills in 3h')
    expect(caption.caption).not.toContain('0.00 of 0.00')
  })

  it('expired: no meter, no countdown', () => {
    const caption = budgetCaption(row({ expiresSec: Math.floor(ANCHOR_NOW / 1000) - 60 }), { nowMs: ANCHOR_NOW })
    expect(caption).toEqual({ kind: 'expired', caption: 'This budget has expired and can no longer be spent.' })
  })

  // #3922: the server's `is_live: false` is honoured even where this render's
  // clock says the row has not expired; `true`/absent defer to the clock.
  it('is_live false reads expired even before expires_at; is_live true still flips on the clock (#3922)', () => {
    const future = Math.floor(ANCHOR_NOW / 1000) + 86_400 * 30
    expect(budgetCaption(row({ expiresSec: future, isLive: false }), { nowMs: ANCHOR_NOW }).kind).toBe('expired')
    expect(budgetCaption(row({ expiresSec: future, isLive: true }), { nowMs: ANCHOR_NOW }).kind).toBe('meter')
    expect(budgetCaption(row({ expiresSec: Math.floor(ANCHOR_NOW / 1000) - 60, isLive: true }), { nowMs: ANCHOR_NOW }).kind).toBe('expired')
  })

  it('not-started: a future start_date — the dormant half of a re-key', () => {
    const caption = budgetCaption(row({ startSec: Math.floor(ANCHOR_NOW / 1000) + 3 * 86_400 }), {
      nowMs: ANCHOR_NOW,
      timeZone: 'UTC',
    })
    expect(caption).toEqual({ kind: 'not-started', caption: 'Starts Mon 09:00' })
  })

  it('unknown: the chain read failed — no meter, never "0 used", never "snapshot"', () => {
    const caption = budgetCaption(row({ usedAtomic: '5000000', readFromChain: false }), { nowMs: ANCHOR_NOW })
    expect(caption.kind).toBe('unknown')
    if (caption.kind !== 'unknown') return
    expect(caption.caption).toMatch(/couldn.t be read/)
    expect(caption.caption).not.toMatch(/snapshot/)
  })

  it('refilled-updating: now ≥ the read period_end — the old amount is never paired with the next refill', () => {
    // The read's boundary passed two hours ago; the used amount belongs to a
    // FINISHED period, so it shows as unknown until the next read.
    const caption = budgetCaption(row({ periodEndMs: ANCHOR_NOW - 2 * 3_600_000 }), { nowMs: ANCHOR_NOW })
    expect(caption.kind).toBe('refilled-updating')
    if (caption.kind !== 'refilled-updating') return
    expect(caption.caption).toMatch(/couldn.t be read/)
    expect(caption.caption).not.toMatch(/refills|used this period/)
  })

  it('none: no figure on the row renders nothing, not zero', () => {
    expect(budgetCaption(row({ usedAtomic: null }), { nowMs: ANCHOR_NOW })).toEqual({ kind: 'none' })
  })

  it('"does not refill" is never keyed on a period length — the earlier of refill and expiry wins', () => {
    // A re-key carry row: expires AT its period boundary, so it reads as an
    // expiry — while a shorter-lived budget with room after it still refills.
    // #4350: the expiry phrase is the absolute "ends <date>" — always shown.
    const carry = budgetCaption(row({ expiresSec: Math.floor(ANCHOR_NOW / 1000) + 3 * 3_600 }), {
      nowMs: ANCHOR_NOW,
      timeZone: 'UTC',
    })
    expect(carry).toEqual({
      kind: 'meter',
      usedPercent: 25,
      label: 'USDC budget used',
      // 2026-10-09T12:00Z is at the boundary — expiry ties the refill — and
      // the end date is stated as an absolute day, not a countdown.
      caption: '1.25 of 5.00 USDC used this period · ends 9 Oct 2026',
    })
  })

  it('#4350: the caption shows the end date for a daily budget 89 days out', () => {
    // The acceptance case: a daily budget whose expiry sits far past the next
    // refill. The old wording read a bare "refills …" for 89 days; the end
    // date must be named anyway, as an absolute day.
    const caption = budgetCaption(row({ expiresSec: Math.floor(ANCHOR_NOW / 1000) + 89 * 86_400 }), {
      nowMs: ANCHOR_NOW,
      timeZone: 'UTC',
    })
    expect(caption.kind).toBe('meter')
    if (caption.kind !== 'meter') return
    expect(caption.caption).toBe('1.25 of 5.00 USDC used this period · refills in 3h · ends 6 Jan 2027')
  })

  it('#4350: the end date rides the compact row wording too, and a row with no expiry names none', () => {
    const withEnd = budgetCaption(row({ expiresSec: Math.floor(ANCHOR_NOW / 1000) + 89 * 86_400 }), {
      nowMs: ANCHOR_NOW,
      timeZone: 'UTC',
      style: 'row',
    })
    if (withEnd.kind !== 'meter') throw new Error('expected a meter')
    expect(withEnd.caption).toBe('1.25 of 5.00\u00a0USDC · per day · refills in 3h · ends 6 Jan 2027')
    // No `expires_at` (the analytics read): no "ends" segment — the pin at
    // the meter test above is exactly this row.
    const noEnd = budgetCaption(row(), { nowMs: ANCHOR_NOW, timeZone: 'UTC', style: 'row' })
    if (noEnd.kind !== 'meter') throw new Error('expected a meter')
    expect(noEnd.caption).not.toMatch(/ends/)
  })

  it('currency mode: USDC in USD is dollars — no ≈ (#4165)', () => {
    const caption = budgetCaption(row(), { nowMs: ANCHOR_NOW, timeZone: 'UTC', rate: { currency: 'USD', perToken: 1 } })
    expect(caption.kind).toBe('meter')
    if (caption.kind !== 'meter') return
    expect(caption.caption).toBe('$1.25 of $5.00 used this period · refills in 3h')
  })

  it('currency mode in another currency: one leading ≈, the caller’s rate', () => {
    const caption = budgetCaption(row(), { nowMs: ANCHOR_NOW, timeZone: 'UTC', rate: { currency: 'SEK', perToken: 10 } })
    expect(caption.kind).toBe('meter')
    if (caption.kind !== 'meter') return
    expect(caption.caption).toBe('≈12,50\u00A0kr of 50,00\u00A0kr used this period · refills in 3h')
    expect(caption.caption.match(/≈/g)).toHaveLength(1)
  })

  it('a used amount under a cent reads 4 decimals, "<$0.0001" below 0.00005, never "$0.00" (2026-10-22, superseding #3897)', () => {
    // 3 atomic units of USDC (0.000003) at $1 — the "≈$0.00 of $0.00" class
    // reported on dev, which the display helper now renders honestly. USDC in
    // USD carries no ≈ since #4165. 0.000003 is below the 0.00005 floor, so
    // the figure is "<$0.0001" (was "<$0.01" under #3897); the budget itself
    // (30 atomic = 0.00003) stays under the floor too, so both figures are "<".
    const caption = budgetCaption(row({ usedAtomic: '3', budgetAtomic: '30' }), {
      nowMs: ANCHOR_NOW,
      timeZone: 'UTC',
      rate: { currency: 'USD', perToken: 1 },
    })
    expect(caption.kind).toBe('meter')
    if (caption.kind !== 'meter') return
    expect(caption.caption).toBe('<$0.0001 of <$0.0001 used this period · refills in 3h')
  })

  it('a used amount at or above 0.00005 reads exactly 4 decimals in the caption', () => {
    // 4900 atomic units of USDC (0.0049) at $1: 4 decimals, the currency's own format.
    const caption = budgetCaption(row({ usedAtomic: '4900', budgetAtomic: '4000000' }), {
      nowMs: ANCHOR_NOW,
      timeZone: 'UTC',
      rate: { currency: 'USD', perToken: 1 },
    })
    expect(caption.kind).toBe('meter')
    if (caption.kind !== 'meter') return
    expect(caption.caption).toBe('$0.0049 of $4.00 used this period · refills in 3h')
  })
})

describe("the dashboard row's compact wording (#3908)", () => {
  it('is opt-in: the same row reads in full by default and compact only with style "row"', () => {
    // Token mode, as the shared agent row renders it since #4165 (no rate).
    const opts = { nowMs: ANCHOR_NOW, timeZone: 'UTC' }
    const full = budgetCaption(row(), opts)
    const compact = budgetCaption(row(), { ...opts, style: 'row' })
    if (full.kind !== 'meter' || compact.kind !== 'meter') throw new Error('expected meters')
    // Every surface but the agent row keeps the full wording.
    expect(full.caption).toBe('1.25 of 5.00 USDC used this period · refills in 3h')
    // The row joins the cap and its symbol with a no-break space (#3910).
    expect(compact.caption).toBe('1.25 of 5.00\u00a0USDC · per day · refills in 3h')
  })

  it('names an odd period in token mode', () => {
    const compact = budgetCaption(row({ periodSeconds: 14_400 }), { nowMs: ANCHOR_NOW, timeZone: 'UTC', style: 'row' })
    if (compact.kind !== 'meter') throw new Error('expected a meter')
    // #3910: a no-break space keeps the cap and its symbol on one line.
    expect(compact.caption).toMatch(/^1\.25 of 5\.00\u00a0USDC · every 4 hours · /)
  })
})

describe('notes', () => {
  const opts = { chainId: 8453 as number | null }
  it('incl. … by Helper, in the caption mode', () => {
    expect(budgetNoteLine({ agentName: 'Helper', usedAtomic: '1250000' }, 'USDC', opts)).toBe('incl. 1.25 USDC by Helper')
    expect(budgetNoteLine({ agentName: 'Helper', usedAtomic: '1250000' }, 'USDC', { ...opts, rate: { currency: 'SEK', perToken: 10 } })).toBe(
      // sv-SE styles the suffix with an NBSP before "kr".
      'incl. ≈12,50\u00A0kr by Helper',
    )
  })

  it('the reserved-for-task-budgets line', () => {
    expect(budgetReservedNote('1000000', 'USDC', opts)).toBe('1.00 USDC reserved for task budgets')
  })
})

describe('several budgets (the dashboard row)', () => {
  const now = ANCHOR_NOW
  const nowSec = Math.floor(now / 1000)
  it('a carry/steady pair in one slot counts as one', () => {
    // The carry lives until its boundary; the steady grant starts exactly
    // there (future) — so exactly one row is live and the pair is one budget.
    const carry = row({ token: 'USDC', recipient: null, expiresSec: nowSec + 3_600 })
    const steady = row({ token: 'USDC', recipient: null, startSec: nowSec + 3_600 })
    const selected = selectPrimaryBudgets([carry, steady], now)
    expect(selected).not.toBeNull()
    expect(selected!.extraCount).toBe(0)
    expect(selected!.primary).toBe(carry)
  })

  it('a future-start row on its own is excluded from the count', () => {
    const live = row({})
    const dormant = row({ token: 'USDC', recipient: null, startSec: nowSec + 86_400 })
    const selected = selectPrimaryBudgets([live, dormant], now)
    expect(selected!.extraCount).toBe(0)
    expect(selected!.primary).toBe(live)
  })

  it('expired rows are excluded from the count (#3802)', () => {
    const live = row({})
    const dead = row({ token: 'USDC', recipient: null, expiresSec: nowSec - 60 })
    const selected = selectPrimaryBudgets([live, dead], now)
    expect(selected!.extraCount).toBe(0)
    expect(selected!.primary).toBe(live)
  })

  it('a row the server says is not live is excluded from the count (#3922)', () => {
    const live = row({ isLive: true })
    const dead = row({ isLive: false })
    const selected = selectPrimaryBudgets([live, dead], now)
    expect(selected!.extraCount).toBe(0)
    expect(selected!.primary).toBe(live)
  })

  it('primary: the highest used % among rows with a read, ties by the soonest refill', () => {
    const low = row({ token: 'USDC', recipient: '0x' + 'aa'.repeat(20), usedAtomic: '500000' }) // 10%
    const high = row({ token: 'USDC', recipient: '0x' + 'bb'.repeat(20), usedAtomic: '2500000' }) // 50%
    const tie = row({ token: 'USDC', recipient: '0x' + 'cc'.repeat(20), usedAtomic: '1250000', periodSeconds: 3_600 }) // 25%, sooner refill
    const selected = selectPrimaryBudgets([low, high, tie], now)
    expect(selected!.primary).toBe(high)
    expect(selected!.extraCount).toBe(2)
    // 25% vs 25%: the hourly tie refills sooner than the daily row.
    const tieLow = row({ token: 'USDC', recipient: '0x' + 'dd'.repeat(20), usedAtomic: '1250000' })
    const tieSoon = row({ token: 'USDC', recipient: '0x' + 'ee'.repeat(20), usedAtomic: '1250000', periodSeconds: 3_600 })
    expect(selectPrimaryBudgets([tieLow, tieSoon], now)!.primary).toBe(tieSoon)
  })

  it('no row has a read: the first by created_at, used unknown', () => {
    const second = row({ token: 'USDC', recipient: '0x' + 'aa'.repeat(20), usedAtomic: null, createdMs: ANCHOR_NOW - 1_000 })
    const first = row({ token: 'USDC', recipient: '0x' + 'bb'.repeat(20), usedAtomic: null, createdMs: ANCHOR_NOW - 60_000 })
    const selected = selectPrimaryBudgets([second, first], now)
    expect(selected!.primary).toBe(first)
    expect(budgetCaption(selected!.primary, { nowMs: now }).kind).toBe('none')
  })

  it('nothing live: no primary at all', () => {
    expect(selectPrimaryBudgets([], now)).toBeNull()
    expect(selectPrimaryBudgets([row({ startSec: nowSec + 86_400 })], now)).toBeNull()
  })
})

// #5195 step 1b: token mode prints through the budget-figure layer. The budget
// and a reserved sum round down, a used figure rounds up and is capped at the
// budget beside it, and each figure decides its decimals for itself. Currency
// mode is untouched.
describe('token mode at two decimals or four (#5195 step 1b)', () => {
  const opts = { nowMs: ANCHOR_NOW, timeZone: 'UTC' }
  const tokenCaption = (overrides: Partial<BudgetCaptionRow>, style?: 'row'): string => {
    const caption = budgetCaption(row(overrides), { ...opts, ...(style ? { style } : {}) })
    if (caption.kind !== 'meter') throw new Error(`expected a meter, got ${caption.kind}`)
    return caption.caption
  }

  it('used 0.0015 of 0.0025 reads its figures, not "0.00 of 0.00"', () => {
    expect(tokenCaption({ usedAtomic: '1500', budgetAtomic: '2500' })).toBe(
      '0.0015 of 0.0025 USDC used this period · refills in 3h',
    )
    expect(tokenCaption({ usedAtomic: '1500', budgetAtomic: '2500' }, 'row')).toBe(
      '0.0015 of 0.0025\u00a0USDC · per day · refills in 3h',
    )
  })

  it('pads whole and one-decimal amounts to two', () => {
    expect(tokenCaption({ usedAtomic: '187500000', budgetAtomic: '250000000' })).toMatch(/^187\.50 of 250\.00 USDC used/)
    expect(tokenCaption({ usedAtomic: '12500000', budgetAtomic: '250000000' })).toMatch(/^12\.50 of 250\.00 USDC used/)
  })

  it('used 0 reads 0.00, beside a four-decimal budget too', () => {
    expect(tokenCaption({ usedAtomic: '0', budgetAtomic: '5000000' })).toMatch(/^0\.00 of 5\.00 USDC used/)
    expect(tokenCaption({ usedAtomic: '0', budgetAtomic: '1239999' })).toMatch(/^0\.00 of 1\.2399 USDC used/)
  })

  it('the two figures of one caption decide their decimals each for itself', () => {
    expect(tokenCaption({ usedAtomic: '1234500', budgetAtomic: '5000000' })).toMatch(/^1\.2345 of 5\.00 USDC used/)
    expect(tokenCaption({ usedAtomic: '1000000', budgetAtomic: '1239999' })).toMatch(/^1\.00 of 1\.2399 USDC used/)
  })

  it('the used figure rounds UP and the budget rounds DOWN, from the same amount', () => {
    // 1.234567 as a used figure is 1.2346; as the budget it is 1.2345.
    expect(tokenCaption({ usedAtomic: '1234567', budgetAtomic: '5000000' })).toMatch(/^1\.2346 of 5\.00 USDC used/)
    expect(tokenCaption({ usedAtomic: '0', budgetAtomic: '1234567' })).toMatch(/^0\.00 of 1\.2345 USDC used/)
    // A used amount under the fourth decimal reads 0.0001, never zero or the floor string.
    expect(tokenCaption({ usedAtomic: '1', budgetAtomic: '5000000' })).toMatch(/^0\.0001 of 5\.00 USDC used/)
  })

  it('the cap: used = budget = 1.239999 reads "1.2399 of 1.2399", never "1.24 of 1.2399"', () => {
    const caption = tokenCaption({ usedAtomic: '1239999', budgetAtomic: '1239999' })
    expect(caption).toBe('1.2399 of 1.2399 USDC used this period · refills in 3h')
    expect(caption).not.toContain('1.24 of')
    expect(tokenCaption({ usedAtomic: '1239999', budgetAtomic: '1239999' }, 'row')).toBe(
      '1.2399 of 1.2399\u00a0USDC · per day · refills in 3h',
    )
  })

  it('a budget that prints the floor string caps a non-zero used figure at the floor string', () => {
    expect(tokenCaption({ usedAtomic: '1', budgetAtomic: '2' })).toMatch(/^<0\.0001 of <0\.0001 USDC used/)
    expect(tokenCaption({ usedAtomic: '0', budgetAtomic: '2' })).toMatch(/^0\.00 of <0\.0001 USDC used/)
  })

  it('an 18-decimal token follows the same rule', () => {
    expect(
      tokenCaption({ symbol: 'ETH', token: 'ETH', usedAtomic: '1234567890000000', budgetAtomic: '1000000000000000000' }),
    ).toMatch(/^0\.0013 of 1\.00 ETH used/)
  })

  it('an unknown symbol still divides by 18 (the fallback decimals are unchanged)', () => {
    expect(
      tokenCaption({ symbol: 'ZZZ', token: 'ZZZ', chainId: null, usedAtomic: '0', budgetAtomic: '1500000000000000000' }),
    ).toMatch(/^0\.00 of 1\.50 ZZZ used/)
    // A USDC-sized amount under an unknown symbol is far below the fourth
    // decimal at 18: the floor string, where two cut decimals read "0.00".
    expect(
      tokenCaption({ symbol: 'ZZZ', token: 'ZZZ', chainId: null, usedAtomic: '0', budgetAtomic: '1000000' }),
    ).toMatch(/^0\.00 of <0\.0001 ZZZ used/)
  })

  it('an amount the formatter cannot read keeps the string printed before this step', () => {
    // An already-decimal string and a negative amount took `formatAllowanceAmount`'s
    // own paths before, at two cut decimals; they still do.
    expect(budgetReservedNote('5.129', 'USDC', { chainId: 8453 })).toBe('5.12 USDC reserved for task budgets')
    expect(budgetReservedNote('-1500000', 'USDC', { chainId: 8453 })).toBe('-1.50 USDC reserved for task budgets')
    expect(budgetNoteLine({ agentName: 'Helper', usedAtomic: 'n/a' }, 'USDC', { chainId: 8453 })).toBe(
      'incl. n/a USDC by Helper',
    )
  })

  it('"incl. X by …" is a spent figure: it rounds UP, with nothing to cap it', () => {
    const note = (usedAtomic: string) => budgetNoteLine({ agentName: 'Helper', usedAtomic }, 'USDC', { chainId: 8453 })
    expect(note('1239999')).toBe('incl. 1.24 USDC by Helper')
    expect(note('1234001')).toBe('incl. 1.2341 USDC by Helper')
    expect(note('1')).toBe('incl. 0.0001 USDC by Helper')
    expect(note('12500000')).toBe('incl. 12.50 USDC by Helper')
  })

  it('the reserved note rounds DOWN and agrees with the cap a task-budget row prints', () => {
    expect(budgetReservedNote('1239999', 'USDC', { chainId: 8453 })).toBe('1.2399 USDC reserved for task budgets')
    expect(budgetReservedNote('250000000', 'USDC', { chainId: 8453 })).toBe('250.00 USDC reserved for task budgets')
    expect(budgetReservedNote('50', 'USDC', { chainId: 8453 })).toBe('<0.0001 USDC reserved for task budgets')
  })

  it('currency mode is unchanged: the same amounts in fiat print as they did', () => {
    const usd = { currency: 'USD' as const, perToken: 1 }
    const caption = budgetCaption(row({ usedAtomic: '1239999', budgetAtomic: '1239999' }), { ...opts, rate: usd })
    if (caption.kind !== 'meter') throw new Error('expected a meter')
    expect(caption.caption).toBe('$1.24 of $1.24 used this period · refills in 3h')
    expect(budgetNoteLine({ agentName: 'Helper', usedAtomic: '1239999' }, 'USDC', { chainId: 8453, rate: usd })).toBe(
      'incl. $1.24 by Helper',
    )
    expect(budgetReservedNote('1239999', 'USDC', { chainId: 8453, rate: usd })).toBe('$1.24 reserved for task budgets')
    // An amount fiat mode cannot parse falls to the two-decimal token figure, as before.
    expect(budgetReservedNote('n/a', 'USDC', { chainId: 8453, rate: usd })).toBe('n/a reserved for task budgets')
  })
})
