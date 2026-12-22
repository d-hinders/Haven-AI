import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SaleRecord, SaleReportOutcome } from '@haven_ai/merchant-payments'
import {
  openSalesOutbox,
  SALES_OUTBOX_MAX_AGE_MS,
  SALES_OUTBOX_MAX_REPLAY_WAIT_MS,
  SALES_OUTBOX_REPLAY_INTERVAL_MS,
  type SalesOutbox,
} from './sales-outbox.js'

const RECORD: SaleRecord = {
  version: 1,
  tx_hash: `0x${'1'.repeat(64)}`,
  chain: 'eip155:84532',
  product_id: 'chat-sol-1k',
  product_name: 'Chat, 1,000 output tokens',
  amount: '10000',
  payer: '0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a',
  merchant_reference: 'sale_01JB8Z3K4M5N6P7Q8R9S0T1V2W',
}

const GAVE_UP: SaleReportOutcome = { outcome: 'gave_up', status: 503, code: 'chain_unavailable', attempts: 4 }
const ACCEPTED: SaleReportOutcome = { outcome: 'accepted', status: 201, attempts: 1 }
const REFUSED_422: SaleReportOutcome = { outcome: 'refused', status: 422, code: 'no_payment_to_account', attempts: 1 }
const REFUSED_429: SaleReportOutcome = { outcome: 'refused', status: 429, code: 'rate_limited', attempts: 1 }

function refused(status: number): SaleReportOutcome {
  return { outcome: 'refused', status, code: `status_${status}`, attempts: 1 }
}

const dirs: string[] = []

function outboxPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sales-outbox-'))
  dirs.push(dir)
  return join(dir, 'sales-outbox.jsonl')
}

function lines(path: string): unknown[] {
  const text = readFileSync(path, 'utf8')
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as unknown)
}

interface Clock {
  now: () => Date
  advance: (ms: number) => void
}

/** An injected clock, so a test can walk a record through its 24 hours. */
function makeClock(start = '2026-12-05T00:00:00.000Z'): Clock {
  let current = new Date(start)
  return {
    now: () => current,
    advance: (ms) => {
      current = new Date(current.getTime() + ms)
    },
  }
}

/** Advance the clock one replay tick at a time, replaying each tick. */
async function replayFor(outbox: SalesOutbox, clock: Clock, ms: number, stepMs = SALES_OUTBOX_REPLAY_INTERVAL_MS): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
    clock.advance(stepMs)
    await outbox.replay()
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the sales outbox (#4898, #5032)', () => {
  it('writes the record before the first attempt, and holds it from a replay until the first round ends', async () => {
    const path = outboxPath()
    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      send: async () => {
        sends += 1
        return ACCEPTED
      },
    })

    await outbox.queue('key', RECORD)
    // The file is the durable record from the first moment...
    expect(lines(path)).toHaveLength(1)
    // ...but the reporter is delivering it, so it is not waiting for a replay.
    expect(outbox.depth()).toBe(0)
    await outbox.replay()
    expect(sends).toBe(0)

    // The first round ended without an answer: now it waits.
    await outbox.release('key', GAVE_UP)
    expect(outbox.depth()).toBe(1)
    await outbox.replay()
    expect(sends).toBe(1)
    expect(outbox.depth()).toBe(0)
    expect(lines(path)).toHaveLength(0)
  })

  it('removes a record by key when Haven accepts it, and a restart does not send it again', async () => {
    const path = outboxPath()
    const logs: Record<string, unknown>[] = []
    const first = openSalesOutbox({ path, log: (event, fields) => logs.push({ event, ...fields }), send: async () => ACCEPTED })
    await first.queue('key', RECORD)
    await first.remove('key', 'accepted')
    expect(lines(path)).toHaveLength(0)
    expect(logs.find((line) => line.event === 'sales_outbox_removed')).toMatchObject({ reason: 'accepted', depth: 0 })
    first.stop()

    let sends = 0
    const second = openSalesOutbox({
      path,
      log: () => undefined,
      send: async () => {
        sends += 1
        return ACCEPTED
      },
    })
    expect(second.depth()).toBe(0)
    await second.replay()
    expect(sends).toBe(0)
  })

  it('removes a record Haven refuses for good, and a restart does not send it again', async () => {
    const path = outboxPath()
    const first = openSalesOutbox({ path, log: () => undefined, send: async () => REFUSED_422 })
    await first.queue('key', RECORD)
    await first.remove('key', 'refused')
    expect(lines(path)).toHaveLength(0)
    first.stop()

    let sends = 0
    const second = openSalesOutbox({
      path,
      log: () => undefined,
      send: async () => {
        sends += 1
        return ACCEPTED
      },
    })
    expect(second.depth()).toBe(0)
    await second.replay()
    expect(sends).toBe(0)
  })

  it('replays a record whose first delivery round never ended: the file is the record', async () => {
    // The proxy stopped mid-delivery: the first outbox queued the record and
    // never released or removed it. A new outbox on the same file replays it.
    const path = outboxPath()
    const first = openSalesOutbox({ path, log: () => undefined, send: async () => ACCEPTED })
    await first.queue('key', RECORD)
    first.stop()

    const second = openSalesOutbox({ path, log: () => undefined, send: async () => ACCEPTED })
    expect(second.depth()).toBe(1)
    await second.replay()
    expect(second.depth()).toBe(0)
    expect(lines(path)).toHaveLength(0)
  })

  it('keeps an undelivered record for 24 hours, replaying it at growing intervals capped at one hour', async () => {
    const path = outboxPath()
    const clock = makeClock()
    const sendTimes: number[] = []
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      now: clock.now,
      send: async () => {
        sendTimes.push(clock.now().getTime())
        return GAVE_UP
      },
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    await outbox.replay()
    const start = clock.now().getTime()
    await replayFor(outbox, clock, 6 * 60 * 60 * 1000 + 5 * 60 * 1000)

    // Six hours after it was queued the record is still there, and still replayed.
    expect(outbox.depth()).toBe(1)
    expect(lines(path)).toHaveLength(1)
    expect(sendTimes.length).toBeGreaterThan(1)
    expect(sendTimes[sendTimes.length - 1]!).toBeGreaterThanOrEqual(start + 6 * 60 * 60 * 1000)

    // The wait between two replays grows, and never exceeds one hour.
    const gaps = sendTimes.slice(1).map((time, index) => time - sendTimes[index]!)
    for (let index = 1; index < gaps.length; index += 1) {
      expect(gaps[index]!).toBeGreaterThanOrEqual(gaps[index - 1]!)
    }
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(SALES_OUTBOX_MAX_REPLAY_WAIT_MS)
  })

  it('gives up only after an attempt made by the running process, once the record is over 24 hours old', async () => {
    const path = outboxPath()
    const clock = makeClock()
    const logs: Record<string, unknown>[] = []
    const outbox = openSalesOutbox({
      path,
      log: (event, fields) => logs.push({ event, ...fields }),
      now: clock.now,
      send: async () => GAVE_UP,
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    await outbox.replay()
    expect(outbox.depth()).toBe(1)

    // Just over 24 hours: the next attempt finds it too old and drops it.
    clock.advance(SALES_OUTBOX_MAX_AGE_MS + SALES_OUTBOX_REPLAY_INTERVAL_MS)
    await outbox.replay()
    expect(outbox.depth()).toBe(0)
    expect(lines(path)).toHaveLength(0)
    const gaveUp = logs.find((line) => line.event === 'sales_outbox_gave_up')
    expect(gaveUp).toMatchObject({
      tx_hash: RECORD.tx_hash,
      merchant_reference: RECORD.merchant_reference,
      status: 503,
      code: 'chain_unavailable',
      attempts: 2,
    })
  })

  it('sends a record loaded from the file at startup whatever its age', async () => {
    const path = outboxPath()
    const clock = makeClock('2026-12-05T00:00:00.000Z')
    writeFileSync(
      path,
      `${JSON.stringify({
        id: 'a',
        key: 'key',
        record: RECORD,
        attempts: 3,
        queued_at: '2026-12-01T00:00:00.000Z',
        last_status: 503,
        last_code: null,
      })}\n`,
    )

    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      now: clock.now,
      send: async () => {
        sends += 1
        return ACCEPTED
      },
    })
    expect(outbox.depth()).toBe(1)
    await outbox.replay()
    expect(sends).toBe(1)
    expect(outbox.depth()).toBe(0)
  })

  it('counts at most 40 outbox replays in one record’s 24 hours', async () => {
    const path = outboxPath()
    const clock = makeClock()
    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      now: clock.now,
      send: async () => {
        sends += 1
        return GAVE_UP
      },
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    await outbox.replay()
    // Walk past the 24-hour window so the record is given up on.
    await replayFor(outbox, clock, SALES_OUTBOX_MAX_AGE_MS + 60 * 60 * 1000)

    expect(sends).toBeLessThanOrEqual(40)
    expect(sends).toBeGreaterThan(0)
    expect(outbox.depth()).toBe(0)
  })

  it('starts no second pass while one is running', async () => {
    const path = outboxPath()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      send: async () => {
        sends += 1
        await gate
        return ACCEPTED
      },
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    const first = outbox.replay()
    const second = outbox.replay()
    release?.()
    await Promise.all([first, second])
    expect(sends).toBe(1)
  })

  it('does not send a record Haven accepted in one pass again in another', async () => {
    const path = outboxPath()
    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      send: async () => {
        sends += 1
        return ACCEPTED
      },
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    await outbox.replay()
    await outbox.replay()
    expect(sends).toBe(1)
  })

  it('keeps a 401 and a 403 under the 24-hour rule, and drops every other refusal', async () => {
    for (const status of [401, 403]) {
      const path = outboxPath()
      const outbox = openSalesOutbox({ path, log: () => undefined, send: async () => refused(status) })
      await outbox.queue('key', RECORD)
      await outbox.release('key', refused(status))
      await outbox.replay()
      expect(outbox.depth()).toBe(1)
      expect(lines(path)).toHaveLength(1)
    }

    for (const status of [400, 404, 409, 422]) {
      const path = outboxPath()
      const outbox = openSalesOutbox({ path, log: () => undefined, send: async () => refused(status) })
      await outbox.queue('key', RECORD)
      await outbox.release('key', refused(status))
      await outbox.replay()
      expect(outbox.depth()).toBe(0)
      expect(lines(path)).toHaveLength(0)
    }
  })

  it('ends the pass on a 401, 403 or 429 and does not charge the records it did not reach', async () => {
    for (const status of [401, 403, 429]) {
      const path = outboxPath()
      let sends = 0
      const outbox = openSalesOutbox({
        path,
        log: () => undefined,
        send: async () => {
          sends += 1
          return refused(status)
        },
      })

      await outbox.queue('key1', RECORD)
      await outbox.release('key1', GAVE_UP)
      await outbox.queue('key2', { ...RECORD, merchant_reference: 'sale_second' })
      await outbox.release('key2', GAVE_UP)

      await outbox.replay()
      expect(sends).toBe(1)
      const kept = lines(path) as { key: string; attempts: number }[]
      expect(kept.find((entry) => entry.key === 'key2')!.attempts).toBe(0)
    }
  })

  it('makes every loaded entry due until the process has attempted it once, whatever its attempts', async () => {
    const path = outboxPath()
    const clock = makeClock('2026-12-05T00:00:00.000Z')
    // Both entries carry a `next_due_at` far in the future: without the
    // loaded-entry rule neither would be due.
    const far = '2026-12-06T00:00:00.000Z'
    writeFileSync(
      path,
      [
        JSON.stringify({
          id: 'a',
          key: 'key1',
          record: RECORD,
          attempts: 12,
          queued_at: '2026-12-04T23:00:00.000Z',
          next_due_at: far,
          last_status: 503,
          last_code: null,
        }),
        JSON.stringify({
          id: 'b',
          key: 'key2',
          record: { ...RECORD, merchant_reference: 'sale_second' },
          attempts: 12,
          queued_at: '2026-12-04T23:00:00.000Z',
          next_due_at: far,
          last_status: 503,
          last_code: null,
        }),
      ].join('\n') + '\n',
    )

    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      now: clock.now,
      send: async () => {
        sends += 1
        return sends === 1 ? REFUSED_429 : ACCEPTED
      },
    })

    // The first entry is answered 429, which ends the pass.
    await outbox.replay()
    expect(sends).toBe(1)
    const afterFirst = lines(path) as { key: string; attempts: number }[]
    expect(afterFirst.find((entry) => entry.key === 'key2')!.attempts).toBe(12)

    // The second entry was not reached, so it is still due on the next pass.
    await outbox.replay()
    expect(sends).toBe(2)
    expect(outbox.depth()).toBe(1)
  })

  it('loads a file written by the current version and replays its entries', async () => {
    const path = outboxPath()
    const clock = makeClock('2026-12-05T00:00:00.000Z')
    // Today's entry shape, with the highest `attempts` today's version leaves.
    writeFileSync(
      path,
      `${JSON.stringify({
        id: 'a',
        key: 'key',
        record: RECORD,
        attempts: 4,
        queued_at: '2026-12-04T23:00:00.000Z',
        last_status: 503,
        last_code: null,
      })}\n`,
    )

    const outbox = openSalesOutbox({ path, log: () => undefined, now: clock.now, send: async () => GAVE_UP })
    expect(outbox.depth()).toBe(1)
    await outbox.replay()
    // It survives one more undelivered replay.
    expect(outbox.depth()).toBe(1)
    const kept = lines(path) as { attempts: number }[]
    expect(kept[0]!.attempts).toBe(5)
  })

  it('treats a missing or unparseable queued_at as queued when it was loaded', async () => {
    for (const queuedAt of [undefined, 'not-a-date']) {
      const path = outboxPath()
      const clock = makeClock('2026-12-05T00:00:00.000Z')
      const entry: Record<string, unknown> = {
        id: 'a',
        key: 'key',
        record: RECORD,
        attempts: 0,
        last_status: 503,
        last_code: null,
      }
      if (queuedAt !== undefined) entry.queued_at = queuedAt
      writeFileSync(path, `${JSON.stringify(entry)}\n`)

      const outbox = openSalesOutbox({ path, log: () => undefined, now: clock.now, send: async () => GAVE_UP })
      await outbox.replay()
      // Not dropped at once...
      expect(outbox.depth()).toBe(1)
      // ...and not kept for ever.
      clock.advance(SALES_OUTBOX_MAX_AGE_MS + SALES_OUTBOX_REPLAY_INTERVAL_MS)
      await outbox.replay()
      expect(outbox.depth()).toBe(0)
    }
  })

  it('drops a refusal and never resends it', async () => {
    const path = outboxPath()
    const logs: Record<string, unknown>[] = []
    let sends = 0
    const outbox = openSalesOutbox({
      path,
      log: (event, fields) => logs.push({ event, ...fields }),
      send: async () => {
        sends += 1
        return REFUSED_422
      },
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', REFUSED_422)
    await outbox.replay()
    expect(outbox.depth()).toBe(0)
    expect(sends).toBe(1)
    expect(logs.find((line) => line.event === 'sales_outbox_refused')).toMatchObject({
      status: 422,
      code: 'no_payment_to_account',
    })
  })

  it('keeps a 429: the rate limit is "could not be sent", not a refusal', async () => {
    const path = outboxPath()
    const outbox = openSalesOutbox({ path, log: () => undefined, send: async () => REFUSED_429 })

    await outbox.queue('key', RECORD)
    await outbox.release('key', REFUSED_429)
    await outbox.replay()
    expect(outbox.depth()).toBe(1)
    expect(lines(path)).toHaveLength(1)
  })

  it('keeps what it has when it is full, and logs each record it cannot add', async () => {
    const path = outboxPath()
    const logs: Record<string, unknown>[] = []
    const outbox = openSalesOutbox({ path, log: (event, fields) => logs.push({ event, ...fields }), send: async () => ACCEPTED, maxRecords: 1 })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    await outbox.queue('key2', { ...RECORD, merchant_reference: 'sale_second' })
    expect(outbox.depth()).toBe(1)
    expect(logs.filter((line) => line.event === 'sales_outbox_full')).toHaveLength(1)
  })

  it('does not add a second entry for a key it already holds', async () => {
    const path = outboxPath()
    const outbox = openSalesOutbox({ path, log: () => undefined, send: async () => ACCEPTED })

    await outbox.queue('key', RECORD)
    await outbox.queue('key', { ...RECORD, merchant_reference: 'sale_second' })
    expect(lines(path)).toHaveLength(1)
  })

  it('keeps a record queued while a replay is running', async () => {
    const path = outboxPath()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const outbox = openSalesOutbox({
      path,
      log: () => undefined,
      send: async () => {
        await gate
        return ACCEPTED
      },
    })

    await outbox.queue('key', RECORD)
    await outbox.release('key', GAVE_UP)
    const replaying = outbox.replay()
    await outbox.queue('key3', { ...RECORD, merchant_reference: 'sale_added_during_replay' })
    await outbox.release('key3', GAVE_UP)
    release?.()
    await replaying

    expect(outbox.depth()).toBe(1)
    const kept = lines(path) as { record: SaleRecord }[]
    expect(kept).toHaveLength(1)
    expect(kept[0]!.record.merchant_reference).toBe('sale_added_during_replay')
  })

  it('skips a line that is not an entry and keeps the rest', async () => {
    const path = outboxPath()
    const logs: Record<string, unknown>[] = []
    writeFileSync(
      path,
      `${JSON.stringify({ id: 'a', key: 'key', record: RECORD, attempts: 0, queued_at: '2026-11-18T00:00:00.000Z', last_status: 503, last_code: null })}\nnot json\n{"id":"b"}\n`,
    )
    const outbox = openSalesOutbox({ path, log: (event, fields) => logs.push({ event, ...fields }), send: async () => ACCEPTED })
    expect(outbox.depth()).toBe(1)
    expect(logs.filter((line) => line.event === 'sales_outbox_line_skipped')).toHaveLength(2)
  })

  it('survives a restart: the file is the record', async () => {
    const path = outboxPath()
    const first = openSalesOutbox({ path, log: () => undefined, send: async () => ACCEPTED })
    await first.queue('key', RECORD)
    await first.release('key', GAVE_UP)
    first.stop()

    const second = openSalesOutbox({ path, log: () => undefined, send: async () => ACCEPTED })
    expect(second.depth()).toBe(1)
    await second.replay()
    expect(second.depth()).toBe(0)
  })
})
