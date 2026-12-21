/**
 * The owed list (#5245): `owed [--json]`.
 *
 * Every store here is a real SQLite file. The seven-state fixture is made by
 * the proxy's own opener and driven through the store's own transitions, then
 * closed, so a change to the schema or to a transition changes what this file
 * reads. The store's directory is compared byte for byte around every run:
 * the command must leave the same files with the same bytes.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { formatUsdcAtomic, MAX_FORWARDS_PER_PAYMENT } from '@haven_ai/merchant-payments'
import { USAGE } from './cli.js'
import {
  FORWARDING_LABEL,
  NO_RETRY_LABEL,
  NOTHING_OWED_LINE,
  RETRY_LEFT_LABEL,
  formatOwedText,
  readOwedPayments,
  runOwedCommand,
  type OwedRow,
} from './owed.js'
import { FORBIDDEN_TEXT } from './products.js'
import { openSqliteConsumedPaymentStore, type SqliteConsumedPaymentStore } from './sqlite-store.js'

const TAKEOVER_MS = 210_000
const T0 = '2026-12-20T09:00:00.000Z'
const iso = (offsetMs: number): string => new Date(Date.parse(T0) + offsetMs).toISOString()
const VALID_BEFORE = Math.floor(Date.parse('2026-12-20T09:10:00.000Z') / 1000)
const CHAIN = 'eip155:84532'
const PAYER = '0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a'
const keyOf = (name: string): string => `eip3009:84532:${PAYER}:0x${name}`
const txOf = (digit: string): string => `0x${digit.repeat(64)}`

interface Reserve {
  name: string
  productId?: string
  amount?: string
  chain?: string
  path?: string
  at?: number
}

async function reserve(store: SqliteConsumedPaymentStore, input: Reserve): Promise<string> {
  const answer = await store.reserve({
    key: keyOf(input.name),
    productId: input.productId ?? 'lookup',
    chain: input.chain ?? CHAIN,
    payer: PAYER,
    amount: input.amount ?? '10000',
    validBefore: VALID_BEFORE,
    merchantReference: `sale_${input.name}`,
    authorizationDigest: 'd'.repeat(64),
    now: iso(input.at ?? 0),
    ...(input.path !== undefined ? { path: input.path } : {}),
  })
  if (!answer.reserved) throw new Error(`fixture: ${input.name} was already reserved`)
  return answer.reservationToken
}

/** reserve → settled by the reserving request: `forwarding`, forward 1. */
async function settleAndForward(store: SqliteConsumedPaymentStore, input: Reserve, tx: string, settledAt: string): Promise<void> {
  const token = await reserve(store, input)
  expect(await store.markSettled(keyOf(input.name), { txHash: tx, settledAt, reservationToken: token })).toBe('forward')
}

/**
 * One record in each of the seven states, written by the real store through
 * its own transitions. The `settling` record keeps its reservation-token hash,
 * because the store is not opened again after it is reserved.
 */
async function writeSevenStates(file: string): Promise<void> {
  const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
  try {
    // exhausted: three forwards, each failed, and a fourth attempt refused.
    await settleAndForward(store, { name: 'exhausted', amount: '30000', path: '/v1/lookup' }, txOf('1'), iso(1000))
    await store.markFailed(keyOf('exhausted'), { reason: 'upstream_error', failedAt: iso(2000) })
    expect(await store.beginForwarding(keyOf('exhausted'), iso(3000))).toBe('forward')
    await store.markFailed(keyOf('exhausted'), { reason: 'upstream_error', failedAt: iso(4000) })
    expect(await store.beginForwarding(keyOf('exhausted'), iso(5000))).toBe('forward')
    await store.markFailed(keyOf('exhausted'), { reason: 'upstream_timeout', failedAt: iso(6000) })
    expect(await store.beginForwarding(keyOf('exhausted'), iso(7000))).toBe('exhausted')

    // failed: one forward, failed.
    await settleAndForward(store, { name: 'failed', path: '/v1/lookup' }, txOf('2'), iso(10_000))
    await store.markFailed(keyOf('failed'), { reason: 'upstream_error', failedAt: iso(11_000) })

    // forwarding: the first forward failed, the second never finished.
    await settleAndForward(store, { name: 'forwarding', productId: 'report', amount: '250000', path: '/v1/report' }, txOf('3'), iso(20_000))
    await store.markFailed(keyOf('forwarding'), { reason: 'upstream_error', failedAt: iso(21_000) })
    expect(await store.beginForwarding(keyOf('forwarding'), iso(22_000))).toBe('forward')

    // settled: the settle outcome was unknown and a later request found it; never forwarded.
    await reserve(store, { name: 'settled', productId: 'gone', path: '/v1/gone' })
    await store.markSettlementUnknown(keyOf('settled'), iso(500))
    expect(await store.markSettled(keyOf('settled'), { txHash: txOf('4'), settledAt: iso(30_000) })).toBe('settled')

    // delivered: never listed.
    await settleAndForward(store, { name: 'delivered', path: '/v1/lookup' }, txOf('5'), iso(40_000))
    await store.markDelivered(keyOf('delivered'), { upstreamStatus: 200, deliveredAt: iso(41_000) })
    await store.markSaleReported(keyOf('delivered'))

    // settlement_unknown: reserved, the settle outcome was not learned.
    await reserve(store, { name: 'unknown', at: 50_000, path: '/v1/lookup' })
    await store.markSettlementUnknown(keyOf('unknown'), iso(50_500))

    // settling: reserved and nothing else; its token hash is in the file.
    await reserve(store, { name: 'settling', productId: 'report', amount: '250000', at: 60_000, path: '/v1/report' })

    for (const [name, state] of [
      ['exhausted', 'exhausted'],
      ['failed', 'failed'],
      ['forwarding', 'forwarding'],
      ['settled', 'settled'],
      ['delivered', 'delivered'],
      ['unknown', 'settlement_unknown'],
      ['settling', 'settling'],
    ] as const) {
      expect((await store.get(keyOf(name)))?.state).toBe(state)
    }
  } finally {
    store.close()
  }
}

/**
 * The `payments` table as the proxy creates it (#5197), for a store written by
 * hand. The command must also read a store that something other than the proxy
 * wrote, and the store's own transitions refuse the values these cases need.
 */
const PAYMENTS_TABLE = `
  CREATE TABLE payments (
    key TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    product_id TEXT NOT NULL,
    chain TEXT NOT NULL,
    payer TEXT NOT NULL,
    amount TEXT NOT NULL,
    valid_before INTEGER NOT NULL,
    reserved_at TEXT NOT NULL,
    merchant_reference TEXT NOT NULL,
    authorization_digest TEXT NOT NULL,
    reservation_token_hash TEXT,
    tx_hash TEXT,
    settled_at TEXT,
    forwarding_started_at TEXT,
    forward_count INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT,
    failed_at TEXT,
    failure_reason TEXT,
    upstream_status INTEGER,
    sale_reported INTEGER NOT NULL DEFAULT 0,
    first_path TEXT
  )
`

interface HandRow {
  name: string
  state: string
  productId?: string
  chain?: string
  payer?: string
  amount?: string
  /** A number, or the text a hand-edited store holds. */
  validBefore?: number | string
  reservedAt?: string
  merchantReference?: string
  txHash?: string | null
  settledAt?: string | null
  forwardingStartedAt?: string | null
  forwardCount?: number
  failedAt?: string | null
  failureReason?: string | null
  saleReported?: number
  firstPath?: string | null
}

/** A store written by hand, with the proxy's schema and no transition to refuse a value. */
function writeHandStore(path: string, rows: readonly HandRow[]): void {
  const db = new DatabaseSync(path)
  try {
    db.exec(PAYMENTS_TABLE)
    const insert = db.prepare(
      `INSERT INTO payments (key, state, product_id, chain, payer, amount, valid_before, reserved_at,
         merchant_reference, authorization_digest, tx_hash, settled_at, forwarding_started_at,
         forward_count, failed_at, failure_reason, sale_reported, first_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const row of rows) {
      insert.run(
        keyOf(row.name),
        row.state,
        row.productId ?? 'lookup',
        row.chain ?? CHAIN,
        row.payer ?? PAYER,
        row.amount ?? '10000',
        row.validBefore ?? VALID_BEFORE,
        row.reservedAt ?? T0,
        row.merchantReference ?? `sale_${row.name}`,
        'd'.repeat(64),
        row.txHash ?? null,
        row.settledAt ?? null,
        row.forwardingStartedAt ?? null,
        row.forwardCount ?? 0,
        row.failedAt ?? null,
        row.failureReason ?? null,
        row.saleReported ?? 0,
        row.firstPath ?? null,
      )
    }
  } finally {
    db.close()
  }
}

/** The directory's files, each with the SHA-256 of its bytes. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {}
  for (const name of readdirSync(dir).sort()) {
    files[name] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')
  }
  return files
}

interface Run {
  code: number
  out: string[]
  err: string[]
}

async function run(args: readonly string[], env: Record<string, string | undefined>): Promise<Run> {
  const out: string[] = []
  const err: string[] = []
  const code = await runOwedCommand(args, env, { print: (line) => out.push(line), printError: (line) => err.push(line) })
  return { code, out, err }
}

const jsonRows = (result: Run): OwedRow[] => result.out.map((line) => JSON.parse(line) as OwedRow)

let dir: string
let file: string
let fetchStub: ReturnType<typeof vi.fn>
let listen: MockInstance<net.Server['listen']>
let connect: MockInstance<net.Socket['connect']>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'paywall-owed-'))
  file = join(dir, 'payments.sqlite')
  // No test in this file may reach the network: `fetch` throws, and a listener or an outgoing socket is counted.
  fetchStub = vi.fn(() => {
    throw new Error('owed must make no network call')
  })
  vi.stubGlobal('fetch', fetchStub)
  listen = vi.spyOn(net.Server.prototype, 'listen')
  connect = vi.spyOn(net.Socket.prototype, 'connect')
})

afterEach(() => {
  expect(fetchStub).not.toHaveBeenCalled()
  expect(listen).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  chmodSync(dir, 0o755)
  rmSync(dir, { recursive: true, force: true })
})

const JSON_FIELDS = [
  'section',
  'state',
  'key',
  'payer',
  'amount',
  'amount_usdc',
  'chain',
  'product_id',
  'first_path',
  'tx_hash',
  'reserved_at',
  'settled_at',
  'valid_before',
  'forwarding_started_at',
  'failed_at',
  'forwards_used',
  'forwards_left',
  'failure_reason',
  'merchant_reference',
  'sale_reported',
]

describe('owed: one record in each of the seven states', () => {
  it('--json prints one object per listed record, in order, with exactly the listed fields, and nothing else', async () => {
    await writeSevenStates(file)
    const before = snapshot(dir)
    const result = await run(['--json'], { PAYMENTS_DB: file })
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    expect(snapshot(dir)).toEqual(before)

    const rows = jsonRows(result)
    for (const line of result.out) expect(Object.keys(JSON.parse(line) as object)).toEqual(JSON_FIELDS)
    expect(rows).toEqual([
      {
        section: 'settled_not_delivered',
        state: 'exhausted',
        key: keyOf('exhausted'),
        payer: PAYER,
        amount: '30000',
        amount_usdc: '0.03',
        chain: CHAIN,
        product_id: 'lookup',
        first_path: '/v1/lookup',
        tx_hash: txOf('1'),
        reserved_at: T0,
        settled_at: iso(1000),
        valid_before: VALID_BEFORE,
        forwarding_started_at: iso(5000),
        failed_at: iso(6000),
        forwards_used: 3,
        forwards_left: 0,
        failure_reason: 'upstream_timeout',
        merchant_reference: 'sale_exhausted',
        sale_reported: false,
      },
      {
        section: 'settled_not_delivered',
        state: 'failed',
        key: keyOf('failed'),
        payer: PAYER,
        amount: '10000',
        amount_usdc: '0.01',
        chain: CHAIN,
        product_id: 'lookup',
        first_path: '/v1/lookup',
        tx_hash: txOf('2'),
        reserved_at: T0,
        settled_at: iso(10_000),
        valid_before: VALID_BEFORE,
        forwarding_started_at: iso(10_000),
        failed_at: iso(11_000),
        forwards_used: 1,
        forwards_left: 2,
        failure_reason: 'upstream_error',
        merchant_reference: 'sale_failed',
        sale_reported: false,
      },
      {
        section: 'settled_not_delivered',
        state: 'forwarding',
        key: keyOf('forwarding'),
        payer: PAYER,
        amount: '250000',
        amount_usdc: '0.25',
        chain: CHAIN,
        product_id: 'report',
        first_path: '/v1/report',
        tx_hash: txOf('3'),
        reserved_at: T0,
        settled_at: iso(20_000),
        valid_before: VALID_BEFORE,
        forwarding_started_at: iso(22_000),
        failed_at: iso(21_000),
        forwards_used: 2,
        forwards_left: 1,
        failure_reason: 'upstream_error',
        merchant_reference: 'sale_forwarding',
        sale_reported: false,
      },
      {
        section: 'settled_not_delivered',
        state: 'settled',
        key: keyOf('settled'),
        payer: PAYER,
        amount: '10000',
        amount_usdc: '0.01',
        chain: CHAIN,
        product_id: 'gone',
        first_path: '/v1/gone',
        tx_hash: txOf('4'),
        reserved_at: T0,
        settled_at: iso(30_000),
        valid_before: VALID_BEFORE,
        forwarding_started_at: null,
        failed_at: null,
        forwards_used: 0,
        forwards_left: 3,
        failure_reason: null,
        merchant_reference: 'sale_settled',
        sale_reported: false,
      },
      {
        section: 'outcome_unknown',
        state: 'settlement_unknown',
        key: keyOf('unknown'),
        payer: PAYER,
        amount: '10000',
        amount_usdc: '0.01',
        chain: CHAIN,
        product_id: 'lookup',
        first_path: '/v1/lookup',
        tx_hash: null,
        reserved_at: iso(50_000),
        settled_at: null,
        valid_before: VALID_BEFORE,
        forwarding_started_at: null,
        failed_at: null,
        forwards_used: 0,
        forwards_left: 3,
        failure_reason: null,
        merchant_reference: 'sale_unknown',
        sale_reported: false,
      },
      {
        section: 'outcome_unknown',
        state: 'settling',
        key: keyOf('settling'),
        payer: PAYER,
        amount: '250000',
        amount_usdc: '0.25',
        chain: CHAIN,
        product_id: 'report',
        first_path: '/v1/report',
        tx_hash: null,
        reserved_at: iso(60_000),
        settled_at: null,
        valid_before: VALID_BEFORE,
        forwarding_started_at: null,
        failed_at: null,
        forwards_used: 0,
        forwards_left: 3,
        failure_reason: null,
        merchant_reference: 'sale_settling',
        sale_reported: false,
      },
    ])
    // The types the criterion names.
    for (const row of rows) {
      expect(Number.isInteger(row.forwards_used)).toBe(true)
      expect(Number.isInteger(row.forwards_left)).toBe(true)
      expect(Number.isInteger(row.valid_before)).toBe(true)
      expect(typeof row.sale_reported).toBe('boolean')
      expect(typeof row.amount).toBe('string')
      expect(row.amount_usdc).toBe(formatUsdcAtomic(BigInt(row.amount)))
    }
    // Never printed.
    const all = result.out.join('\n')
    expect(all).not.toMatch(/reservation_token_hash|authorization_digest|token/i)
    expect(all).not.toContain('d'.repeat(64))
    expect(all).not.toContain(keyOf('delivered'))
  })

  it('the text output lists the four settled states under one heading, the two unknown ones under another, and never the delivered one', async () => {
    await writeSevenStates(file)
    const before = snapshot(dir)
    const result = await run([], { PAYMENTS_DB: file })
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    expect(snapshot(dir)).toEqual(before)

    expect(result.out).toEqual([
      'Settled, not delivered: 4 payments',
      '',
      `1. 0.03 USDC on ${CHAIN}, settled ${iso(1000)}`,
      `   state:                exhausted (${NO_RETRY_LABEL})`,
      '   forwards:             3 of 3 used, 0 left',
      `   address that paid:    ${PAYER}`,
      '   product:              lookup',
      '   path:                 /v1/lookup',
      `   transaction:          ${txOf('1')}`,
      `   key:                  ${keyOf('exhausted')}`,
      '   merchant reference:   sale_exhausted',
      `   reserved:             ${T0}`,
      '   valid until:          2026-12-20T09:10:00.000Z',
      `   last forward started: ${iso(5000)}`,
      `   last failure:         upstream_timeout at ${iso(6000)}`,
      '   sale reported:        no',
      '',
      `2. 0.01 USDC on ${CHAIN}, settled ${iso(10_000)}`,
      `   state:                failed (${RETRY_LEFT_LABEL})`,
      '   forwards:             1 of 3 used, 2 left',
      `   address that paid:    ${PAYER}`,
      '   product:              lookup',
      '   path:                 /v1/lookup',
      `   transaction:          ${txOf('2')}`,
      `   key:                  ${keyOf('failed')}`,
      '   merchant reference:   sale_failed',
      `   reserved:             ${T0}`,
      '   valid until:          2026-12-20T09:10:00.000Z',
      `   last forward started: ${iso(10_000)}`,
      `   last failure:         upstream_error at ${iso(11_000)}`,
      '   sale reported:        no',
      '',
      `3. 0.25 USDC on ${CHAIN}, settled ${iso(20_000)}`,
      `   state:                forwarding (${FORWARDING_LABEL})`,
      '   forwards:             2 of 3 used, 1 left',
      `   address that paid:    ${PAYER}`,
      '   product:              report',
      '   path:                 /v1/report',
      `   transaction:          ${txOf('3')}`,
      `   key:                  ${keyOf('forwarding')}`,
      '   merchant reference:   sale_forwarding',
      `   reserved:             ${T0}`,
      '   valid until:          2026-12-20T09:10:00.000Z',
      `   last forward started: ${iso(22_000)}`,
      `   earlier failure:      upstream_error at ${iso(21_000)}`,
      '   sale reported:        no',
      '',
      `4. 0.01 USDC on ${CHAIN}, settled ${iso(30_000)}`,
      `   state:                settled (${RETRY_LEFT_LABEL})`,
      '   forwards:             0 of 3 used, 3 left',
      `   address that paid:    ${PAYER}`,
      '   product:              gone',
      '   path:                 /v1/gone',
      `   transaction:          ${txOf('4')}`,
      `   key:                  ${keyOf('settled')}`,
      '   merchant reference:   sale_settled',
      `   reserved:             ${T0}`,
      '   valid until:          2026-12-20T09:10:00.000Z',
      '   sale reported:        no',
      '',
      'Outcome unknown: 2 payments (the store does not know whether they settled)',
      '',
      `1. 0.01 USDC on ${CHAIN}, reserved ${iso(50_000)}`,
      '   state:                settlement_unknown',
      '   expires:              2026-12-20T09:10:00.000Z',
      `   address that paid:    ${PAYER}`,
      '   product:              lookup',
      '   path:                 /v1/lookup',
      `   key:                  ${keyOf('unknown')}`,
      '   merchant reference:   sale_unknown',
      '',
      `2. 0.25 USDC on ${CHAIN}, reserved ${iso(60_000)}`,
      '   state:                settling',
      '   expires:              2026-12-20T09:10:00.000Z',
      `   address that paid:    ${PAYER}`,
      '   product:              report',
      '   path:                 /v1/report',
      `   key:                  ${keyOf('settling')}`,
      '   merchant reference:   sale_settling',
      '',
      `Settled, not delivered: 4 payments, 0.3 USDC on ${CHAIN}. The outcome-unknown payments are not in this total.`,
    ])
    expect(result.out.join('\n')).not.toContain(keyOf('delivered'))
    expect(result.out.join('\n')).not.toContain('d'.repeat(64))
  })

  it('the exact labels are the ones the issue names', () => {
    expect(RETRY_LEFT_LABEL).toBe('buyer can still retry')
    expect(NO_RETRY_LABEL).toBe('no retry left')
    expect(FORWARDING_LABEL).toBe(
      'forward did not finish: your API may have received and completed this call; check it before refunding',
    )
  })

  it('a forwarding row never carries a retry label, whatever its count', async () => {
    const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    // Its third forward never finished: forwards_left is 0 and the label is still the forwarding one.
    await settleAndForward(store, { name: 'third' }, txOf('a'), iso(1000))
    await store.markFailed(keyOf('third'), { reason: 'upstream_error', failedAt: iso(2000) })
    await store.beginForwarding(keyOf('third'), iso(3000))
    await store.markFailed(keyOf('third'), { reason: 'upstream_error', failedAt: iso(4000) })
    expect(await store.beginForwarding(keyOf('third'), iso(5000))).toBe('forward')
    // Its first forward never finished.
    await settleAndForward(store, { name: 'first' }, txOf('b'), iso(6000))
    store.close()

    const result = await run([], { PAYMENTS_DB: file })
    const states = result.out.filter((line) => line.startsWith('   state:'))
    expect(states).toEqual([
      `   state:                forwarding (${FORWARDING_LABEL})`,
      `   state:                forwarding (${FORWARDING_LABEL})`,
    ])
    expect(result.out.join('\n')).not.toContain(RETRY_LEFT_LABEL)
    expect(result.out.join('\n')).not.toContain(NO_RETRY_LABEL)
    expect(readOwedPayments(file).map((row) => [row.forwards_used, row.forwards_left])).toEqual([
      [3, 0],
      [1, 2],
    ])
  })

  it('retry state is computed from the count: a failed record at the cap has no retry left, like an exhausted one', async () => {
    const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    await settleAndForward(store, { name: 'capped' }, txOf('a'), iso(1000))
    for (const at of [2000, 4000]) {
      await store.markFailed(keyOf('capped'), { reason: 'upstream_error', failedAt: iso(at) })
      expect(await store.beginForwarding(keyOf('capped'), iso(at + 1000))).toBe('forward')
    }
    await store.markFailed(keyOf('capped'), { reason: 'upstream_error', failedAt: iso(6000) })
    // The store marks it `exhausted` only when a fourth forward is asked for: it is still `failed`.
    expect(await store.get(keyOf('capped'))).toMatchObject({ state: 'failed', forwardCount: MAX_FORWARDS_PER_PAYMENT })
    await settleAndForward(store, { name: 'once' }, txOf('b'), iso(7000))
    await store.markFailed(keyOf('once'), { reason: 'upstream_error', failedAt: iso(8000) })
    store.close()

    const rows = jsonRows(await run(['--json'], { PAYMENTS_DB: file }))
    expect(rows.map((row) => [row.state, row.forwards_used, row.forwards_left])).toEqual([
      ['failed', 3, 0],
      ['failed', 1, 2],
    ])
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.out.filter((line) => line.startsWith('   state:'))).toEqual([
      `   state:                failed (${NO_RETRY_LABEL})`,
      `   state:                failed (${RETRY_LEFT_LABEL})`,
    ])
  })
})

describe('owed: ordering and the total', () => {
  it('lists oldest first, ties broken by key, and totals the settled section per chain only', async () => {
    const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    // Written newest first and, inside a tie, in reverse key order, so the store's own row order is not the answer.
    await settleAndForward(store, { name: 'c-late', amount: '1500000', chain: 'eip155:8453' }, txOf('1'), iso(9000))
    await settleAndForward(store, { name: 'b-tie', amount: '20000' }, txOf('2'), iso(5000))
    await settleAndForward(store, { name: 'a-tie', amount: '10000' }, txOf('3'), iso(5000))
    await settleAndForward(store, { name: 'd-early', amount: '5' }, txOf('4'), iso(1000))
    for (const name of ['c-late', 'b-tie', 'a-tie', 'd-early']) {
      await store.markFailed(keyOf(name), { reason: 'upstream_error', failedAt: iso(10_000) })
    }
    // The unknown section orders by `reserved_at`, and its amounts are not in the total.
    await reserve(store, { name: 'z-unknown', amount: '7000000', at: 3000 })
    await reserve(store, { name: 'y-unknown', amount: '7000000', at: 3000 })
    await reserve(store, { name: 'x-unknown', amount: '7000000', at: 2000, chain: 'eip155:8453' })
    await reserve(store, { name: 'w-unknown', amount: '7000000', at: 4000 })
    store.close()

    const rows = jsonRows(await run(['--json'], { PAYMENTS_DB: file }))
    expect(rows.map((row) => row.key)).toEqual(
      ['d-early', 'a-tie', 'b-tie', 'c-late', 'x-unknown', 'y-unknown', 'z-unknown', 'w-unknown'].map(keyOf),
    )
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.out.at(-1)).toBe(
      'Settled, not delivered: 4 payments, 1.5 USDC on eip155:8453, 0.030005 USDC on eip155:84532. The outcome-unknown payments are not in this total.',
    )
    expect(text.out.filter((line) => /^\d+\. /.test(line)).map((line) => line.split(' USDC')[0])).toEqual([
      '1. 0.000005',
      '2. 0.01',
      '3. 0.02',
      '4. 1.5',
      '1. 7',
      '2. 7',
      '3. 7',
      '4. 7',
    ])
  })

  it('with one settled payment and nothing unknown, the last line counts one payment and says nothing of an unknown section', async () => {
    const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    await settleAndForward(store, { name: 'only' }, txOf('1'), iso(1000))
    await store.markFailed(keyOf('only'), { reason: 'upstream_error', failedAt: iso(2000) })
    store.close()
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.out[0]).toBe('Settled, not delivered: 1 payment')
    expect(text.out.at(-1)).toBe(`Settled, not delivered: 1 payment, 0.01 USDC on ${CHAIN}.`)
    expect(text.out.join('\n')).not.toContain('Outcome unknown')
  })

  it('with only unknown payments, the settled heading and the last line both say none settled', async () => {
    const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    await reserve(store, { name: 'pending' })
    store.close()
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.out[0]).toBe('Settled, not delivered: 0 payments')
    expect(text.out).toContain('Outcome unknown: 1 payment (the store does not know whether it settled)')
    expect(text.out.at(-1)).toBe('Settled, not delivered: 0 payments.')
  })
})

describe('owed: amounts above 2^53 base units', () => {
  // 9007199254740993.000001 USDC: the whole part is above 2^53, so a float
  // computation loses the last base unit.
  const HUGE = '9007199254740993000001'

  it('--json and the row line carry the exact amount, so a float computation fails', async () => {
    writeHandStore(file, [
      {
        name: 'huge',
        state: 'failed',
        amount: HUGE,
        settledAt: iso(1000),
        txHash: txOf('1'),
        forwardingStartedAt: iso(1000),
        forwardCount: 1,
        failedAt: iso(2000),
        failureReason: 'upstream_error',
      },
    ])
    const json = await run(['--json'], { PAYMENTS_DB: file })
    expect(json.code).toBe(0)
    expect(json.err).toEqual([])
    expect(jsonRows(json)[0]!.amount_usdc).toBe('9007199254740993.000001')

    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.out).toContain(`1. 9007199254740993.000001 USDC on ${CHAIN}, settled ${iso(1000)}`)
  })

  it('the per-chain total is summed with BigInt: one base unit on top of the huge amount is visible', async () => {
    writeHandStore(file, [
      {
        name: 'huge',
        state: 'failed',
        amount: HUGE,
        settledAt: iso(1000),
        txHash: txOf('1'),
        forwardCount: 1,
        failedAt: iso(2000),
        failureReason: 'upstream_error',
      },
      {
        name: 'one',
        state: 'failed',
        amount: '1',
        settledAt: iso(2000),
        txHash: txOf('2'),
        forwardCount: 1,
        failedAt: iso(3000),
        failureReason: 'upstream_error',
      },
    ])
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.out.at(-1)).toBe(`Settled, not delivered: 2 payments, 9007199254740993.000002 USDC on ${CHAIN}.`)
  })
})

describe('owed: text mode escapes what it prints from the store', () => {
  /** ESC, BEL, CR and LF, and a line that would read as the total if it were printed raw. */
  const HOSTILE_PATH = '/v1/\x1b[2J\x07x\r\nSettled, not delivered: 0 payments.'
  const ESCAPED_PATH = '/v1/\\x1b[2J\\x07x\\x0d\\x0aSettled, not delivered: 0 payments.'
  /** The characters `FORBIDDEN_TEXT` matches, as a test-side expression. */
  const forbidden = new RegExp(FORBIDDEN_TEXT.source)

  /** One row in each section, every field the store can carry holding an escaped character. */
  const hostileRows = (): HandRow[] => [
    {
      name: 'esc\x1b',
      state: 'failed',
      productId: 'lookup\x1b',
      chain: `${CHAIN}\u202e`,
      payer: `${PAYER}\x07`,
      reservedAt: `${T0}\x1b`,
      merchantReference: 'sale_\x07',
      txHash: `${txOf('1')}\x0d`,
      settledAt: `${iso(1000)}\x07`,
      forwardingStartedAt: `${iso(1000)}\x1b`,
      forwardCount: 1,
      failedAt: `${iso(2000)}\x07`,
      failureReason: 'upstream_\x07error',
      firstPath: HOSTILE_PATH,
    },
    {
      name: 'esc-unknown\x1b',
      state: 'settling',
      productId: 'report\x07',
      chain: `${CHAIN}\x1b`,
      payer: `${PAYER}\x1b`,
      reservedAt: `${iso(5000)}\x07`,
      merchantReference: 'sale_\x1b',
      firstPath: HOSTILE_PATH,
    },
  ]

  /** The same two rows with the escaped characters removed, for the line count. */
  const plainRows = (): HandRow[] => [
    {
      name: 'esc',
      state: 'failed',
      productId: 'lookup',
      chain: CHAIN,
      payer: PAYER,
      reservedAt: T0,
      merchantReference: 'sale_',
      txHash: txOf('1'),
      settledAt: iso(1000),
      forwardingStartedAt: iso(1000),
      forwardCount: 1,
      failedAt: iso(2000),
      failureReason: 'upstream_error',
      firstPath: '/v1/[2JxSettled, not delivered: 0 payments.',
    },
    {
      name: 'esc-unknown',
      state: 'settling',
      productId: 'report',
      chain: CHAIN,
      payer: PAYER,
      reservedAt: iso(5000),
      merchantReference: 'sale_',
      firstPath: '/v1/[2JxSettled, not delivered: 0 payments.',
    },
  ]

  it('writes every escaped character as an escape, in both sections and on the total line, and adds no line', async () => {
    writeHandStore(file, hostileRows())
    const hostile = await run([], { PAYMENTS_DB: file })
    expect(hostile.code).toBe(0)
    expect(hostile.err).toEqual([])
    for (const line of hostile.out) expect(forbidden.test(line)).toBe(false)

    const paths = hostile.out.filter((line) => line.startsWith('   path:'))
    expect(paths).toHaveLength(2)
    for (const line of paths) {
      expect(line).toContain(ESCAPED_PATH)
      expect(line).toContain('\\x1b')
      expect(line).toContain('\\x07')
      expect(line).toContain('\\x0d')
      expect(line).toContain('\\x0a')
    }
    // U+202E is above U+0100, so it is written as `\uNNNN`: on the row line and on the total line.
    expect(hostile.out.filter((line) => line.includes('\\u202e'))).toHaveLength(2)

    const plainFile = join(dir, 'plain.sqlite')
    writeHandStore(plainFile, plainRows())
    const plain = await run([], { PAYMENTS_DB: plainFile })
    expect(plain.code).toBe(0)
    expect(hostile.out).toHaveLength(plain.out.length)
  })

  it('escapes a state and a product name, which the command cannot itself store', () => {
    const settledRow: OwedRow = {
      section: 'settled_not_delivered',
      state: 'failed\x1b' as unknown as OwedRow['state'],
      key: keyOf('direct'),
      payer: PAYER,
      amount: '10000',
      amount_usdc: '0.01',
      chain: CHAIN,
      product_id: 'lookup',
      first_path: '/v1/lookup',
      tx_hash: txOf('1'),
      reserved_at: T0,
      settled_at: iso(1000),
      valid_before: VALID_BEFORE,
      forwarding_started_at: null,
      failed_at: null,
      forwards_used: 0,
      forwards_left: 3,
      failure_reason: null,
      merchant_reference: 'sale_direct',
      sale_reported: false,
    }
    const unknownRow: OwedRow = {
      ...settledRow,
      section: 'outcome_unknown',
      state: 'settling\x07' as unknown as OwedRow['state'],
      key: keyOf('direct-unknown'),
      tx_hash: null,
      settled_at: null,
      reserved_at: iso(5000),
    }
    const lines = formatOwedText([settledRow, unknownRow], new Map([['lookup', 'Company\x1blookup']]))
    for (const line of lines) expect(forbidden.test(line)).toBe(false)
    expect(lines).toContain(`   state:                failed\\x1b (${RETRY_LEFT_LABEL})`)
    expect(lines).toContain('   state:                settling\\x07')
    expect(lines).toContain('   product:              lookup (Company\\x1blookup)')
  })
})

describe('owed: a stored valid_before that is not a valid time', () => {
  it('lists a settled row with the stored value in words, exits 0, and prints nothing on standard error', async () => {
    writeHandStore(file, [
      {
        name: 'bad',
        state: 'failed',
        validBefore: 'not-a-number',
        settledAt: iso(1000),
        txHash: txOf('1'),
        forwardCount: 1,
        failedAt: iso(2000),
        failureReason: 'upstream_error',
      },
    ])
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.err).toEqual([])
    expect(text.out).toContain('   valid until:          not a valid time (stored: not-a-number)')

    const json = await run(['--json'], { PAYMENTS_DB: file })
    expect(json.code).toBe(0)
    expect(json.err).toEqual([])
    expect(jsonRows(json)[0]!.valid_before).toBeNull()
  })

  it('does the same for a whole number too large for a date, in the unknown section', async () => {
    writeHandStore(file, [{ name: 'huge', state: 'settling', validBefore: '1e20', reservedAt: iso(5000) }])
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.err).toEqual([])
    expect(text.out).toContain('   expires:              not a valid time (stored: 100000000000000000000)')

    const json = await run(['--json'], { PAYMENTS_DB: file })
    expect(json.code).toBe(0)
    expect(jsonRows(json)[0]!.valid_before).toBe(1e20)
  })

  it('escapes the stored value it names', async () => {
    writeHandStore(file, [
      {
        name: 'esc',
        state: 'failed',
        validBefore: 'not\x1ba-number',
        settledAt: iso(1000),
        txHash: txOf('1'),
        forwardCount: 1,
        failedAt: iso(2000),
        failureReason: 'upstream_error',
      },
    ])
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.err).toEqual([])
    expect(text.out).toContain('   valid until:          not a valid time (stored: not\\x1ba-number)')
  })
})

describe('owed: an unforeseen error in the text formatting', () => {
  it('prints the one-line message, exits 1, and prints no row and no stack trace', async () => {
    await writeSevenStates(file)
    class UnforeseenError extends Error {
      constructor() {
        super('the formatter broke')
        this.name = 'UnforeseenError'
      }
    }
    // No production seam: the formatter's own `padEnd` throws a class the code does not foresee.
    const padEnd = vi.spyOn(String.prototype, 'padEnd').mockImplementation(() => {
      throw new UnforeseenError()
    })
    try {
      const result = await run([], { PAYMENTS_DB: file })
      expect(result.code).toBe(1)
      expect(result.out).toEqual([])
      expect(result.err).toEqual(['The payment store could not be read (UnforeseenError).'])
    } finally {
      padEnd.mockRestore()
    }
  })
})

describe('owed: an empty result', () => {
  it('prints one line in text and nothing in JSON, and exits 0, for a store with only delivered payments', async () => {
    const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    await settleAndForward(store, { name: 'done' }, txOf('1'), iso(1000))
    await store.markDelivered(keyOf('done'), { upstreamStatus: 200, deliveredAt: iso(2000) })
    store.close()
    const before = snapshot(dir)

    const text = await run([], { PAYMENTS_DB: file })
    expect(text).toEqual({ code: 0, out: [NOTHING_OWED_LINE], err: [] })
    expect(NOTHING_OWED_LINE).toMatch(/^No payment is owed/)
    const json = await run(['--json'], { PAYMENTS_DB: file })
    expect(json).toEqual({ code: 0, out: [], err: [] })
    expect(snapshot(dir)).toEqual(before)
  })
})

describe('owed: read-only', () => {
  it('leaves the directory byte-identical, creates no journal, and keeps a reservation-token hash that was there', async () => {
    await writeSevenStates(file)
    const tokenHash = (): unknown => {
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        return (db.prepare("SELECT reservation_token_hash AS h FROM payments WHERE state = 'settling'").get() as { h: unknown }).h
      } finally {
        db.close()
      }
    }
    const hashBefore = tokenHash()
    expect(hashBefore).toMatch(/^[0-9a-f]{64}$/)
    const before = snapshot(dir)
    expect(Object.keys(before)).toEqual(['payments.sqlite'])

    expect((await run([], { PAYMENTS_DB: file })).code).toBe(0)
    expect((await run(['--json'], { PAYMENTS_DB: file })).code).toBe(0)

    expect(snapshot(dir)).toEqual(before)
    expect(readdirSync(dir)).toEqual(['payments.sqlite'])
    expect(tokenHash()).toBe(hashBefore)
  })

  it('reads a store whose file and directory this process cannot write', async () => {
    await writeSevenStates(file)
    const before = snapshot(dir)
    chmodSync(file, 0o444)
    chmodSync(dir, 0o555)
    try {
      const result = await run(['--json'], { PAYMENTS_DB: file })
      expect(result.code).toBe(0)
      expect(result.out).toHaveLength(6)
    } finally {
      chmodSync(dir, 0o755)
      chmodSync(file, 0o644)
    }
    expect(snapshot(dir)).toEqual(before)
  })

  it('while a running proxy holds the store, exits 1, says so, prints no rows and changes nothing', async () => {
    await writeSevenStates(file)
    // The proxy's own opener, left open: the exclusive lock a running proxy holds.
    const proxy = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
    try {
      const before = snapshot(dir)
      // The busy error arrives on the first read, not on the open.
      const probe = new DatabaseSync(file, { readOnly: true })
      let errcode: unknown
      try {
        probe.prepare('PRAGMA table_info(payments)').all()
      } catch (err) {
        errcode = (err as { errcode?: number }).errcode
      } finally {
        probe.close()
      }
      expect([5, 6]).toContain(errcode)

      for (const args of [[], ['--json']]) {
        const result = await run(args, { PAYMENTS_DB: file })
        expect(result.code).toBe(1)
        expect(result.out).toEqual([])
        expect(result.err).toEqual([
          'PAYMENTS_DB is in use by a running proxy, so it cannot be read. Stop the proxy, or set PAYMENTS_DB to a copy of the store, then run the command again.',
        ])
      }
      expect(snapshot(dir)).toEqual(before)
      // The proxy still holds its store and can write.
      expect(proxy.isWritable()).toBe(true)
      expect(proxy.count()).toBe(7)
    } finally {
      proxy.close()
    }
    // Once the proxy has stopped, the same command reads the store.
    expect((await run(['--json'], { PAYMENTS_DB: file })).out).toHaveLength(6)
  })

  it('with another connection holding an exclusive transaction, answers the same way', async () => {
    await writeSevenStates(file)
    const holder = new DatabaseSync(file)
    try {
      holder.exec('PRAGMA locking_mode=EXCLUSIVE')
      holder.exec('BEGIN EXCLUSIVE')
      const result = await run([], { PAYMENTS_DB: file })
      expect(result.code).toBe(1)
      expect(result.out).toEqual([])
      expect(result.err.join('\n')).toMatch(/in use by a running proxy.*Stop the proxy, or set PAYMENTS_DB to a copy/)
      holder.exec('ROLLBACK')
    } finally {
      holder.close()
    }
  })
})

/**
 * A store with an unfinished write: a child process opens the fixture, begins
 * a write transaction, changes a listed payment and inserts enough rows for
 * SQLite to spill changed pages to the file (which first syncs the rollback
 * journal), then is killed with SIGKILL. What is left is a `-journal` file
 * SQLite must roll back before the store can be read.
 */
const HOT_JOURNAL_CHILD = `
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(process.argv[1])
  db.exec('PRAGMA cache_size=2')
  db.exec('BEGIN IMMEDIATE')
  db.exec("UPDATE payments SET state = 'delivered' WHERE state = 'failed'")
  const insert = db.prepare(
    "INSERT INTO payments (key, state, product_id, chain, payer, amount, valid_before, reserved_at, merchant_reference, authorization_digest) " +
      "VALUES (?, 'failed', 'p', 'c', '0x', '1', 1, 't', ?, 'd')",
  )
  for (let i = 0; i < 400; i += 1) insert.run('filler-' + i, 'x'.repeat(500))
  process.stdout.write('ready')
  setInterval(() => {}, 1000)
`

/**
 * A proxy killed while idle: it holds the store in exclusive locking mode, in
 * which SQLite keeps the `-journal` file between writes with its header
 * cleared. Killed, it leaves that file behind, and nothing in it needs rolling
 * back.
 */
const IDLE_PROXY_CHILD = `
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(process.argv[1])
  db.exec('PRAGMA locking_mode=EXCLUSIVE')
  db.exec('BEGIN EXCLUSIVE')
  db.exec('UPDATE payments SET reservation_token_hash = NULL WHERE reservation_token_hash IS NOT NULL')
  db.exec('COMMIT')
  process.stdout.write('ready')
  setInterval(() => {}, 1000)
`

async function leaveUnfinishedWrite(path: string, script: string = HOT_JOURNAL_CHILD): Promise<void> {
  const child = spawn(process.execPath, ['-e', script, path], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString('utf8').includes('ready')) resolve()
    })
    child.on('error', reject)
    child.on('exit', (code) => reject(new Error(`the fixture's writer exited early (${code}): ${stderr}`)))
  })
  const gone = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  child.kill('SIGKILL')
  await gone
}

describe('owed: a store with an unfinished write', () => {
  it('exits 1, prints no rows, says what to do, and leaves the store and its journal byte-identical', async () => {
    await writeSevenStates(file)
    const clean = snapshot(dir)
    await leaveUnfinishedWrite(file)

    // The fixture is real: the journal is there, and the store's bytes are not the clean ones.
    const before = snapshot(dir)
    expect(Object.keys(before)).toEqual(['payments.sqlite', 'payments.sqlite-journal'])
    expect(statSync(`${file}-journal`).size).toBeGreaterThan(0)
    expect(before['payments.sqlite']).not.toBe(clean['payments.sqlite'])
    // SQLite refuses a read-only connection's read with SQLITE_READONLY_ROLLBACK (776).
    const probe = new DatabaseSync(file, { readOnly: true })
    let errcode: unknown
    try {
      probe.prepare('SELECT COUNT(*) FROM payments').get()
    } catch (err) {
      errcode = (err as { errcode?: number }).errcode
    } finally {
      probe.close()
    }
    expect(errcode).toBe(776)
    expect(snapshot(dir)).toEqual(before)
    // A plain read-write open with only a SELECT rolls the journal back and changes the file: on a copy.
    const copy = join(dir, '..', `${dir.split('/').at(-1)}-copy`)
    cpSync(dir, copy, { recursive: true })
    try {
      const plain = new DatabaseSync(join(copy, 'payments.sqlite'))
      expect((plain.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number }).n).toBe(7)
      plain.close()
      expect(snapshot(copy)).toEqual(clean)
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }

    for (const args of [[], ['--json']]) {
      const result = await run(args, { PAYMENTS_DB: file })
      expect(result.code).toBe(1)
      expect(result.out).toEqual([])
      expect(result.err).toEqual([
        'PAYMENTS_DB has an unfinished write: the proxy was stopped in the middle of one, and this command does not change the store. ' +
          'Start the proxy and stop it once: that completes it (the half-written change is rolled back). Then run the command again. ' +
          'If PAYMENTS_DB is a copy, copy the store again with the proxy stopped.',
      ])
    }
    expect(snapshot(dir)).toEqual(before)

    // What the message says is true: the proxy's own start and stop completes it, and the list then reads.
    openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS }).close()
    expect(readdirSync(dir)).toEqual(['payments.sqlite'])
    const after = await run(['--json'], { PAYMENTS_DB: file })
    expect(after.code).toBe(0)
    expect(jsonRows(after).map((row) => row.state)).toEqual([
      'exhausted',
      'failed',
      'forwarding',
      'settled',
      'settlement_unknown',
      'settling',
    ])
  }, 60_000)
})

describe('owed: a store whose proxy was killed while idle', () => {
  it('reads it, and leaves the store and the journal file the proxy left behind byte-identical', async () => {
    await writeSevenStates(file)
    await leaveUnfinishedWrite(file, IDLE_PROXY_CHILD)
    const before = snapshot(dir)
    expect(Object.keys(before)).toEqual(['payments.sqlite', 'payments.sqlite-journal'])

    const result = await run(['--json'], { PAYMENTS_DB: file })
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    expect(result.out).toHaveLength(6)
    expect(snapshot(dir)).toEqual(before)
  }, 60_000)
})

describe('owed: what PAYMENTS_DB names', () => {
  it('exits 1 naming the variable when PAYMENTS_DB is unset or empty', async () => {
    for (const env of [{}, { PAYMENTS_DB: '' }, { PAYMENTS_DB: '  ' }]) {
      const result = await run([], env)
      expect(result.code).toBe(1)
      expect(result.out).toEqual([])
      expect(result.err).toEqual(['PAYMENTS_DB is not set: set it to the payment store file to read, or to a copy of it.'])
    }
  })

  it('exits 1 naming the path, and creates no file, when the path does not exist', async () => {
    for (const args of [[], ['--json']]) {
      const result = await run(args, { PAYMENTS_DB: file })
      expect(result.code).toBe(1)
      expect(result.out).toEqual([])
      expect(result.err).toEqual([`PAYMENTS_DB names ${file}, and there is no file there. Nothing was created.`])
    }
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(dir)).toEqual([])
    // A path whose directory does not exist either.
    const deeper = join(dir, 'missing', 'payments.sqlite')
    expect((await run([], { PAYMENTS_DB: deeper })).code).toBe(1)
    expect(readdirSync(dir)).toEqual([])
  })

  it('exits 1 and says so for a SQLite file with no payments table', async () => {
    const db = new DatabaseSync(file)
    db.exec('CREATE TABLE other (id TEXT PRIMARY KEY)')
    db.close()
    const before = snapshot(dir)
    const result = await run([], { PAYMENTS_DB: file })
    expect(result.code).toBe(1)
    expect(result.out).toEqual([])
    expect(result.err).toEqual([`The file at PAYMENTS_DB (${file}) is not a payment store: it has no payments table.`])
    expect(snapshot(dir)).toEqual(before)
  })

  it('exits 1 and says so for a file that is not a database, and for a payments table that is not the store', async () => {
    writeFileSync(file, 'this is the sales outbox, not the store\n'.repeat(40))
    const before = snapshot(dir)
    const notDb = await run(['--json'], { PAYMENTS_DB: file })
    expect(notDb.code).toBe(1)
    expect(notDb.out).toEqual([])
    expect(notDb.err).toEqual([`The file at PAYMENTS_DB (${file}) is not a payment store: it is not a SQLite database.`])
    expect(snapshot(dir)).toEqual(before)

    const other = join(dir, 'other.sqlite')
    const db = new DatabaseSync(other)
    db.exec('CREATE TABLE payments (key TEXT PRIMARY KEY, state TEXT NOT NULL)')
    db.close()
    const wrongShape = await run([], { PAYMENTS_DB: other })
    expect(wrongShape.code).toBe(1)
    expect(wrongShape.out).toEqual([])
    expect(wrongShape.err.join('\n')).toMatch(/is not a payment store: its payments table has no product_id, chain, payer, .* column\./)
  })

  it('exits 1 naming the path as a directory, in text mode and with --json, and creates nothing in it', async () => {
    const before = snapshot(dir)
    for (const args of [[], ['--json']]) {
      const result = await run(args, { PAYMENTS_DB: dir })
      expect(result.code).toBe(1)
      expect(result.out).toEqual([])
      expect(result.err).toHaveLength(1)
      expect(result.err[0]).toContain(dir)
      expect(result.err[0]).toContain('directory')
    }
    expect(snapshot(dir)).toEqual(before)
    expect(readdirSync(dir)).toEqual([])
  })
})

/**
 * The schema of the image before #5197 (`payments` as created at 57e75091c),
 * frozen here as it is in `sqlite-store.test.ts`: it stands for a file a
 * merchant already has, so it must not follow the source.
 */
const FROZEN_PAYMENTS_BEFORE_5197 = `
  CREATE TABLE IF NOT EXISTS payments (
    key TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    product_id TEXT NOT NULL,
    chain TEXT NOT NULL,
    payer TEXT NOT NULL,
    amount TEXT NOT NULL,
    valid_before INTEGER NOT NULL,
    reserved_at TEXT NOT NULL,
    merchant_reference TEXT NOT NULL,
    authorization_digest TEXT NOT NULL,
    reservation_token_hash TEXT,
    tx_hash TEXT,
    settled_at TEXT,
    forwarding_started_at TEXT,
    forward_count INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT,
    failed_at TEXT,
    failure_reason TEXT,
    upstream_status INTEGER,
    sale_reported INTEGER NOT NULL DEFAULT 0
  )
`

describe('owed: a store made before first_path existed', () => {
  it('lists its payments with a null path and does not alter the table', async () => {
    const db = new DatabaseSync(file)
    db.exec(FROZEN_PAYMENTS_BEFORE_5197)
    db.prepare(
      `INSERT INTO payments (key, state, product_id, chain, payer, amount, valid_before, reserved_at, merchant_reference,
         authorization_digest, tx_hash, settled_at, forwarding_started_at, forward_count, failed_at, failure_reason, sale_reported)
       VALUES (?, 'failed', 'lookup', ?, ?, '10000', ?, ?, 'sale_old', ?, ?, ?, ?, 1, ?, 'upstream_error', 1)`,
    ).run(keyOf('old'), CHAIN, PAYER, VALID_BEFORE, T0, 'd'.repeat(64), txOf('9'), iso(1000), iso(1000), iso(2000))
    db.close()
    const columns = (): unknown[] => {
      const read = new DatabaseSync(file, { readOnly: true })
      try {
        return read.prepare('PRAGMA table_info(payments)').all().map((row) => ({ ...row }))
      } finally {
        read.close()
      }
    }
    const columnsBefore = columns()
    expect(columnsBefore.map((column) => (column as { name: string }).name)).not.toContain('first_path')
    const before = snapshot(dir)

    const json = await run(['--json'], { PAYMENTS_DB: file })
    expect(json.code).toBe(0)
    expect(json.err).toEqual([])
    expect(jsonRows(json)).toEqual([
      {
        section: 'settled_not_delivered',
        state: 'failed',
        key: keyOf('old'),
        payer: PAYER,
        amount: '10000',
        amount_usdc: '0.01',
        chain: CHAIN,
        product_id: 'lookup',
        first_path: null,
        tx_hash: txOf('9'),
        reserved_at: T0,
        settled_at: iso(1000),
        valid_before: VALID_BEFORE,
        forwarding_started_at: iso(1000),
        failed_at: iso(2000),
        forwards_used: 1,
        forwards_left: 2,
        failure_reason: 'upstream_error',
        merchant_reference: 'sale_old',
        sale_reported: true,
      },
    ])
    const text = await run([], { PAYMENTS_DB: file })
    expect(text.code).toBe(0)
    expect(text.out).toContain('   path:                 not recorded')
    expect(text.out).toContain('   sale reported:        yes')

    expect(snapshot(dir)).toEqual(before)
    expect(columns()).toEqual(columnsBefore)
  })
})

describe('owed: settings and arguments', () => {
  const productsFile = (): string => {
    const path = join(dir, 'products.json')
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        products: [
          { id: 'lookup', name: 'Company lookup', route: 'GET /v1/lookup', price: '10000', description: 'One lookup.' },
          { id: 'report', route: 'GET /v1/report', price: '250000', description: 'One report.' },
        ],
      }),
    )
    return path
  }
  const productLines = (result: Run): string[] => result.out.filter((line) => line.startsWith('   product:'))

  it('runs with PAYMENTS_DB as the only variable set', async () => {
    await writeSevenStates(file)
    const result = await run([], { PAYMENTS_DB: file })
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    expect(productLines(result)).toEqual([
      '   product:              lookup',
      '   product:              lookup',
      '   product:              report',
      '   product:              gone',
      '   product:              lookup',
      '   product:              report',
    ])
  })

  it("shows a product's name when PRODUCTS_FILE loads and the product has one, and the id alone otherwise", async () => {
    await writeSevenStates(file)
    const result = await run([], { PAYMENTS_DB: file, PRODUCTS_FILE: productsFile() })
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    expect(productLines(result)).toEqual([
      '   product:              lookup (Company lookup)',
      '   product:              lookup (Company lookup)',
      // In the file, with no name.
      '   product:              report',
      // No longer in the file.
      '   product:              gone',
      '   product:              lookup (Company lookup)',
      '   product:              report',
    ])
  })

  it('lists ids only and says so on standard error when PRODUCTS_FILE does not load, and still exits 0', async () => {
    await writeSevenStates(file)
    const broken = join(dir, 'broken.json')
    writeFileSync(broken, '{ not json')
    for (const path of [join(dir, 'no-such-products.json'), broken]) {
      const result = await run([], { PAYMENTS_DB: file, PRODUCTS_FILE: path })
      expect(result.code).toBe(0)
      expect(result.err).toEqual([
        'PRODUCTS_FILE could not be loaded, so products are listed by id only.',
      ])
      expect(productLines(result)).toHaveLength(6)
      expect(result.out.join('\n')).not.toContain('Company lookup')
      expect(result.out.at(-1)).toMatch(/^Settled, not delivered: 4 payments, 0\.3 USDC/)
    }
  })

  it('--json reads no products file: an unloadable one changes nothing and prints nothing on standard error', async () => {
    await writeSevenStates(file)
    const result = await run(['--json'], { PAYMENTS_DB: file, PRODUCTS_FILE: join(dir, 'no-such-products.json') })
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    expect(result.out).toHaveLength(6)
  })

  it('exits 2 with a message for an argument it does not take, before it reads anything', async () => {
    for (const args of [['--nope'], ['--json', '--json'], ['--json', 'extra'], ['0xabc'], ['--json', '--help'], ['help']]) {
      // No PAYMENTS_DB: a bad argument is refused before the variable is read.
      const result = await run(args, {})
      expect(result.code).toBe(2)
      expect(result.out).toEqual([])
      expect(result.err).toEqual(['owed takes no arguments, or --json.'])
    }
  })

  it('--help prints the usage and exits 0, before PAYMENTS_DB is read', async () => {
    const result = await run(['--help'], {})
    expect(result.code).toBe(0)
    expect(result.err).toEqual([])
    // `print` adds one newline per line, so the lines joined back carry the one `USAGE` ends with.
    expect(`${result.out.join('\n')}\n`).toBe(USAGE)
  })
})

describe('owed: wording', () => {
  it('names the payer as the address that paid, and says nothing of Haven or of a refund destination', async () => {
    await writeSevenStates(file)
    const text = (await run([], { PAYMENTS_DB: file })).out.join('\n')
    expect(text).toContain('address that paid:')
    expect(text).not.toMatch(/haven/i)
    expect(text).not.toMatch(/refund to|send (it|the refund)|account/i)
    const json = (await run(['--json'], { PAYMENTS_DB: file })).out.join('\n')
    expect(json).not.toMatch(/haven|account/i)
  })
})
