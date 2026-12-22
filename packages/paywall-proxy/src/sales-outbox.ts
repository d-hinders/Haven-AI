/**
 * The proxy's sales outbox (docs/architecture/12-merchant-kit.md §5 *Delivery*,
 * §12): a bounded, persistent JSON Lines file at `SALES_OUTBOX` holding every
 * sale record from the moment it is built, replayed by a background task every
 * 60 s.
 *
 * **Queue-first (#5032).** The record is written here *before* the first
 * attempt, so a proxy that stops mid-delivery — between resends, or inside one —
 * loses nothing: the file is the durable record a restart replays. The record is
 * removed by key when Haven accepts it or refuses it for good (a 4xx other than
 * 401, 403 and 429); a record whose first delivery round ended without an answer
 * stays and waits for a replay.
 *
 * A record in its first delivery round is **held**: the reporter is delivering
 * it right now, so a replay skips it. The hold is in memory only — a restart
 * holds nothing, which is exactly what makes the record replayable.
 *
 * The file is rewritten whole (temp file, then rename) on every change, so a
 * crash leaves either the old file or the new one, never a half-written line. A
 * replay takes a snapshot of the records due, attempts each one, and then
 * removes only the snapshot's entries by id: a sale that settles while a replay
 * is running is appended and survives the merge. A crash mid-replay leaves every
 * entry in the file, so the next replay sends it again — Haven's ingest is
 * idempotent on an identical record (§5).
 *
 * The bound is 10,000 records (§12). When it is full the proxy keeps what it has
 * and logs `sales_outbox_full` for each record it cannot add; the merchant clears
 * the cause (§12).
 *
 * **The 24-hour window (#5128).** A record Haven does not accept or refuse for
 * good — a 5xx, a timeout, a network failure, 425, 429, or a 401 or 403 from
 * Haven's auth door — is replayed at growing intervals, capped at one hour, and
 * dropped only after an attempt made by the running process finds it over 24
 * hours old (`sales_outbox_gave_up`). With the deployment's 60 s base the waits
 * are 1, 2, 4, 8, 16, 32, 60, 60 … minutes, so one record gets 29 replays in its
 * 24 hours — under the 40-replay ceiling. A record loaded from the file at
 * startup is due at once, whatever its age and `attempts`, so a proxy that was
 * stopped for longer than 24 hours still sends what it had queued (#5032).
 *
 * A 401, 403 or 429 ends the pass: every remaining record would get the same
 * answer, so they are not attempted and are not charged an attempt. A tick while
 * a pass is running starts no second pass.
 *
 * No entry, log line or error from here carries the merchant key: the key is the
 * reporter's, and this module never sees it.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { SaleRecord, SaleReportOutcome } from '@haven_ai/merchant-payments'
import type { LogFn } from './log.js'

/** §12: the outbox holds at most this many records. */
export const SALES_OUTBOX_MAX_RECORDS = 10_000

/** §5: the background task replays the outbox every 60 s. */
export const SALES_OUTBOX_REPLAY_INTERVAL_MS = 60_000

/**
 * §5 (#5128): an undelivered record is kept until it is 24 hours old, and
 * dropped only after an attempt made by the running process finds it older.
 */
export const SALES_OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** §5 (#5128): the wait between two replays of one record grows to this cap. */
export const SALES_OUTBOX_MAX_REPLAY_WAIT_MS = 60 * 60 * 1000

/**
 * §5 (#5128): the statuses that keep a record. Haven's auth door answers 401
 * (the key is missing, wrong or revoked, or the account is no longer a merchant
 * account) and 403 (Sales is turned off for the account); the route answers 429
 * (the 120-a-minute limit). None of them is a judgement on the record, so the
 * record waits under the same 24-hour rule as a 5xx. Every other refusal
 * removes it.
 */
export const SALES_OUTBOX_KEPT_STATUSES: ReadonlySet<number> = new Set([401, 403, 429])

/** One record waiting in the outbox, as stored. */
export interface SalesOutboxEntry {
  /** Unique per entry, so a replay can remove exactly what it attempted. */
  id: string
  /** The consumed-payment store's key for the payment, so an accepted replay can mark it reported. */
  key: string
  record: SaleRecord
  /** Replays already made by the outbox; the first round's attempts are not counted. */
  attempts: number
  queued_at: string
  /**
   * When the next replay is due (#5128). Absent on a file written before the
   * 24-hour window, and optional on read: a loaded entry is due at once anyway.
   */
  next_due_at?: string
  /** The last answer's status, or `null` when the last attempt got none. */
  last_status: number | null
  last_code: string | null
}

export interface SalesOutboxDeps {
  path: string
  /**
   * One attempt at one record: the core reporter with no inline retries, so the
   * outbox's own cadence is the retry. Never throws.
   */
  send: (record: SaleRecord, key: string) => Promise<SaleReportOutcome>
  log: LogFn
  now?: () => Date
  maxRecords?: number
  replayIntervalMs?: number
}

export interface SalesOutbox {
  /**
   * Write the record before the first attempt, and hold its key from replay
   * until `release` or `remove`. Never throws.
   */
  queue(key: string, record: SaleRecord): Promise<void>
  /**
   * The first delivery round ended without an answer (a 5xx, a timeout, a
   * network failure, 425, or a 401, 403 or 429): the record now waits for a
   * replay. Never throws.
   */
  release(key: string, outcome: SaleReportOutcome): Promise<void>
  /**
   * Haven accepted the record, or refused it for good: remove it by key, so no
   * restart sends it again. Never throws.
   */
  remove(key: string, reason: 'accepted' | 'refused'): Promise<void>
  /** One pass over the records due for a replay. Never throws. */
  replay(): Promise<void>
  /**
   * How many records are waiting for a replay. A record in its first delivery
   * round is not counted: the reporter is delivering it, not the outbox.
   */
  depth(): number
  /** Start the 60 s replay task (unref'd: it never holds the process open). */
  start(): void
  stop(): void
}

function isEntry(value: unknown): value is SalesOutboxEntry {
  if (value === null || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  const record = entry.record
  if (record === null || typeof record !== 'object') return false
  const sale = record as Record<string, unknown>
  return (
    typeof entry.id === 'string' &&
    typeof entry.key === 'string' &&
    typeof entry.attempts === 'number' &&
    typeof sale.tx_hash === 'string' &&
    typeof sale.merchant_reference === 'string' &&
    typeof sale.product_id === 'string'
  )
}

/** Read the file, skipping a line that is not an entry (a hand-edited or truncated file). */
function loadEntries(path: string, log: LogFn): SalesOutboxEntry[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    // No file yet: an empty outbox.
    return []
  }
  const entries: SalesOutboxEntry[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      log('sales_outbox_line_skipped', { reason: 'not_json' })
      continue
    }
    if (!isEntry(parsed)) {
      log('sales_outbox_line_skipped', { reason: 'not_an_entry' })
      continue
    }
    entries.push(parsed)
  }
  return entries
}

/**
 * The wait after the `attempts`-th replay: the base interval doubled for each
 * earlier replay, capped at one hour. With the deployment's 60 s base the waits
 * are 1, 2, 4, 8, 16, 32, 60, 60 … minutes, so one record gets 29 replays in its
 * 24 hours — under the 40-replay ceiling.
 */
function replayWaitMs(baseMs: number, attempts: number): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 30)
  return Math.min(baseMs * 2 ** exponent, SALES_OUTBOX_MAX_REPLAY_WAIT_MS)
}

export function openSalesOutbox(deps: SalesOutboxDeps): SalesOutbox {
  const { path, send, log } = deps
  const now = deps.now ?? (() => new Date())
  const maxRecords = deps.maxRecords ?? SALES_OUTBOX_MAX_RECORDS
  const replayIntervalMs = deps.replayIntervalMs ?? SALES_OUTBOX_REPLAY_INTERVAL_MS

  const entries = loadEntries(path, log)
  // #5128: an entry without a usable `queued_at` is treated as queued when it
  // was loaded — neither dropped at once nor kept for ever. The correction is
  // in memory only: opening the outbox never writes the file, so `check` reads
  // it without changing it.
  const loadedAt = now().toISOString()
  for (const entry of entries) {
    if (Number.isNaN(Date.parse(entry.queued_at))) entry.queued_at = loadedAt
  }
  if (entries.length > 0) log('sales_outbox_loaded', { depth: entries.length })

  // Keys whose first delivery round is running: a replay skips them. In memory
  // only, so a restart holds nothing and replays everything the file holds.
  const held = new Set<string>()

  // #5128: entries this process has attempted. A loaded entry is due until it
  // has been attempted once, whatever its `attempts` and `next_due_at`; after
  // that the wait is the one its `attempts` gives, so the ramp does not restart.
  const attemptedThisRun = new Set<string>()

  /** The records a replay may attempt: everything not in its first delivery round. */
  function waiting(): SalesOutboxEntry[] {
    return entries.filter((entry) => !held.has(entry.key))
  }

  function isDue(entry: SalesOutboxEntry, at: Date): boolean {
    if (!attemptedThisRun.has(entry.id)) return true
    if (entry.next_due_at === undefined) return true
    const due = Date.parse(entry.next_due_at)
    if (Number.isNaN(due)) return true
    return at.getTime() >= due
  }

  /** The records a replay may attempt now: waiting, and due. */
  function dueEntries(): SalesOutboxEntry[] {
    const at = now()
    return entries.filter((entry) => !held.has(entry.key) && isDue(entry, at))
  }

  // Every change to `entries` and the file runs one at a time, in call order.
  let tail: Promise<unknown> = Promise.resolve()
  function serial<T>(op: () => Promise<T> | T): Promise<T> {
    const run = tail.then(op, op)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function persist(): void {
    const text = entries.map((entry) => JSON.stringify(entry)).join('\n')
    const temporary = `${path}.tmp`
    writeFileSync(temporary, text === '' ? '' : `${text}\n`, 'utf8')
    renameSync(temporary, path)
  }

  let timer: ReturnType<typeof setInterval> | undefined
  // #5128: a pass over many due records can outlast the 60 s tick during an
  // outage, so a tick while a pass is running starts no second pass.
  let passInFlight = false

  const outbox: SalesOutbox = {
    async queue(key, record) {
      try {
        await serial(() => {
          held.add(key)
          // One record per payment: a key already in the file is not added twice.
          if (entries.some((entry) => entry.key === key)) return
          if (entries.length >= maxRecords) {
            log('sales_outbox_full', {
              tx_hash: record.tx_hash,
              merchant_reference: record.merchant_reference,
              depth: entries.length,
            })
            return
          }
          entries.push({
            id: randomBytes(8).toString('hex'),
            key,
            record,
            attempts: 0,
            queued_at: now().toISOString(),
            last_status: null,
            last_code: null,
          })
          persist()
        })
      } catch (err) {
        // A full disk is not a reason to fail a settled call; the record is lost
        // and the line says so.
        log('sales_outbox_write_failed', {
          tx_hash: record.tx_hash,
          merchant_reference: record.merchant_reference,
          error: err instanceof Error ? err.name : 'UnknownError',
        })
      }
    },

    async release(key, outcome) {
      let record: SaleRecord | undefined
      try {
        await serial(() => {
          held.delete(key)
          const index = entries.findIndex((entry) => entry.key === key)
          if (index === -1) return
          const entry = entries[index]!
          record = entry.record
          entries[index] = {
            ...entry,
            last_status: outcome.status ?? null,
            last_code: outcome.outcome === 'accepted' ? null : outcome.code,
          }
          persist()
          log('sales_outbox_queued', {
            tx_hash: entry.record.tx_hash,
            merchant_reference: entry.record.merchant_reference,
            status: outcome.status ?? null,
            code: outcome.outcome === 'accepted' ? null : outcome.code,
            depth: waiting().length,
          })
        })
      } catch (err) {
        log('sales_outbox_write_failed', {
          tx_hash: record?.tx_hash ?? null,
          merchant_reference: record?.merchant_reference ?? null,
          error: err instanceof Error ? err.name : 'UnknownError',
        })
      }
    },

    async remove(key, reason) {
      let record: SaleRecord | undefined
      try {
        await serial(() => {
          held.delete(key)
          const index = entries.findIndex((entry) => entry.key === key)
          if (index === -1) return
          const [entry] = entries.splice(index, 1)
          record = entry!.record
          persist()
          log('sales_outbox_removed', {
            tx_hash: entry!.record.tx_hash,
            merchant_reference: entry!.record.merchant_reference,
            reason,
            depth: waiting().length,
          })
        })
      } catch (err) {
        log('sales_outbox_write_failed', {
          tx_hash: record?.tx_hash ?? null,
          merchant_reference: record?.merchant_reference ?? null,
          error: err instanceof Error ? err.name : 'UnknownError',
        })
      }
    },

    async replay() {
      if (passInFlight) return
      passInFlight = true
      try {
        const snapshot = await serial(() => dueEntries())
        if (snapshot.length === 0) return
        // What this pass keeps, by id; anything it removes is left out.
        const kept = new Map<string, SalesOutboxEntry>()
        const removed = new Set<string>()
        let attempted = 0
        for (let index = 0; index < snapshot.length; index += 1) {
          const entry = snapshot[index]!
          const outcome = await send(entry.record, entry.key)
          attemptedThisRun.add(entry.id)
          attempted += 1
          if (outcome.outcome === 'accepted') {
            log('sales_outbox_accepted', {
              tx_hash: entry.record.tx_hash,
              merchant_reference: entry.record.merchant_reference,
              status: outcome.status,
              attempts: entry.attempts + 1,
            })
            removed.add(entry.id)
            continue
          }
          if (outcome.outcome === 'refused' && !SALES_OUTBOX_KEPT_STATUSES.has(outcome.status)) {
            log('sales_outbox_refused', {
              tx_hash: entry.record.tx_hash,
              merchant_reference: entry.record.merchant_reference,
              status: outcome.status,
              code: outcome.code,
              attempts: entry.attempts + 1,
            })
            removed.add(entry.id)
            continue
          }
          // Kept: a 5xx, a timeout, a network failure or 425 (`gave_up`), or a
          // 401, 403 or 429. The record is dropped only once an attempt made by
          // this process finds it over 24 hours old.
          const attempts = entry.attempts + 1
          const at = now()
          const ageMs = at.getTime() - Date.parse(entry.queued_at)
          if (ageMs > SALES_OUTBOX_MAX_AGE_MS) {
            log('sales_outbox_gave_up', {
              tx_hash: entry.record.tx_hash,
              merchant_reference: entry.record.merchant_reference,
              status: outcome.status ?? null,
              code: outcome.code ?? null,
              attempts,
            })
            removed.add(entry.id)
          } else {
            kept.set(entry.id, {
              ...entry,
              attempts,
              next_due_at: new Date(at.getTime() + replayWaitMs(replayIntervalMs, attempts)).toISOString(),
              last_status: outcome.status ?? null,
              last_code: outcome.code ?? null,
            })
            if (outcome.outcome === 'refused') {
              log('sales_outbox_kept', {
                tx_hash: entry.record.tx_hash,
                merchant_reference: entry.record.merchant_reference,
                status: outcome.status,
                code: outcome.code,
                attempts,
              })
            }
          }
          if (outcome.outcome === 'refused') {
            // #5128: a 401, 403 or 429 ends the pass — every remaining record
            // would get the same answer, so they are not attempted and are not
            // charged an attempt.
            for (let rest = index + 1; rest < snapshot.length; rest += 1) {
              kept.set(snapshot[rest]!.id, snapshot[rest]!)
            }
            break
          }
        }
        await serial(() => {
          // Remove exactly what this pass attempted; keep anything added while it ran.
          const attemptedIds = new Set(snapshot.map((entry) => entry.id))
          const added = entries.filter((entry) => !attemptedIds.has(entry.id))
          const survivors: SalesOutboxEntry[] = []
          for (const entry of snapshot) {
            if (removed.has(entry.id)) continue
            survivors.push(kept.get(entry.id) ?? entry)
          }
          entries.length = 0
          entries.push(...survivors, ...added)
          persist()
          log('sales_outbox_replayed', {
            attempted,
            kept: survivors.length,
            depth: waiting().length,
          })
        })
      } catch (err) {
        log('sales_outbox_replay_failed', { error: err instanceof Error ? err.name : 'UnknownError' })
      } finally {
        passInFlight = false
      }
    },

    depth: () => waiting().length,

    start() {
      if (timer !== undefined) return
      timer = setInterval(() => {
        void outbox.replay()
      }, replayIntervalMs)
      timer.unref()
    },

    stop() {
      if (timer === undefined) return
      clearInterval(timer)
      timer = undefined
    },
  }

  return outbox
}
