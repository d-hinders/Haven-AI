import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_FORWARDS_PER_PAYMENT } from '@haven_ai/merchant-payments'
import {
  StoreLockedError,
  StorePermissionError,
  openSqliteConsumedPaymentStore,
  type SqliteConsumedPaymentStore,
} from './sqlite-store.js'

const TAKEOVER_MS = 210_000
const T0 = '2026-11-17T10:00:00.000Z'
const iso = (offsetMs: number): string => new Date(Date.parse(T0) + offsetMs).toISOString()

const input = (key = 'eip3009:84532:0xpayer:0xnonce') => ({
  key,
  productId: 'p1',
  chain: 'eip155:84532',
  payer: '0xpayer',
  amount: '10000',
  validBefore: 1_900_000_000,
  merchantReference: 'ref-1',
  authorizationDigest: 'd'.repeat(64),
  now: T0,
})

let dir: string
let file: string
const opened: SqliteConsumedPaymentStore[] = []
const open = (): SqliteConsumedPaymentStore => {
  const store = openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })
  opened.push(store)
  return store
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'paywall-store-'))
  file = join(dir, 'payments.sqlite')
})
afterEach(() => {
  for (const store of opened.splice(0)) {
    try {
      store.close()
    } catch {
      // already closed by the test
    }
  }
  rmSync(dir, { recursive: true, force: true })
})

describe('sqlite consumed-payment store (real database)', () => {
  it('reserves a new key and answers the existing record for a known one, never returning the token', async () => {
    const store = open()
    const first = await store.reserve(input())
    expect(first.reserved).toBe(true)
    const second = await store.reserve(input())
    expect(second.reserved).toBe(false)
    if (!second.reserved) {
      expect(second.record.state).toBe('settling')
      expect(JSON.stringify(second.record)).not.toContain((first as { reservationToken: string }).reservationToken)
    }
    expect(JSON.stringify(await store.get(input().key))).not.toMatch(/token/i)
  })

  it('markSettled with the reservation token goes straight to forwarding with forwardCount 1', async () => {
    const store = open()
    const r = await store.reserve(input())
    if (!r.reserved) throw new Error('expected a reservation')
    await expect(store.markSettled(input().key, { txHash: '0xabc', settledAt: T0, reservationToken: 'wrong' })).resolves.toBe(
      'not_settleable',
    )
    await expect(
      store.markSettled(input().key, { txHash: '0xabc', settledAt: T0, reservationToken: r.reservationToken }),
    ).resolves.toBe('forward')
    const record = await store.get(input().key)
    expect(record).toMatchObject({ state: 'forwarding', forwardCount: 1, txHash: '0xabc', forwardingStartedAt: T0 })
    // a second holder-style call changes nothing
    await expect(
      store.markSettled(input().key, { txHash: '0xdef', settledAt: T0, reservationToken: r.reservationToken }),
    ).resolves.toBe('not_settleable')
  })

  it('markSettled without a token settles only a settlement_unknown or a tokenless settling record', async () => {
    const store = open()
    await store.reserve(input('k1'))
    // settling WITH a token hash: a tokenless markSettled changes nothing
    await expect(store.markSettled('k1', { txHash: '0x1', settledAt: T0 })).resolves.toBe('not_settleable')
    await store.markSettlementUnknown('k1', T0)
    expect((await store.get('k1'))?.state).toBe('settlement_unknown')
    await expect(store.markSettled('k1', { txHash: '0x1', settledAt: T0 })).resolves.toBe('settled')
    expect(await store.get('k1')).toMatchObject({ state: 'settled', txHash: '0x1', forwardCount: 0 })
    await expect(store.markSettled('k1', { txHash: '0x2', settledAt: T0 })).resolves.toBe('not_settleable')
    await expect(store.markSettled('missing', { txHash: '0x2', settledAt: T0 })).resolves.toBe('not_settleable')
  })

  it('clearing a reservation token (past the deadline) makes the record resolvable and voids the holder', async () => {
    const store = open()
    const r = await store.reserve(input('k2'))
    if (!r.reserved) throw new Error('expected a reservation')
    await expect(store.clearReservation('k2', 'not-the-reserved-at')).resolves.toBe(false)
    await expect(store.clearReservation('k2', T0)).resolves.toBe(true)
    await expect(store.clearReservation('k2', T0)).resolves.toBe(false)
    // a late holder is refused; a later request settles it
    await expect(store.markSettled('k2', { txHash: '0x1', settledAt: T0, reservationToken: r.reservationToken })).resolves.toBe(
      'not_settleable',
    )
    await expect(store.markSettled('k2', { txHash: '0x1', settledAt: T0 })).resolves.toBe('settled')
  })

  it('release removes a settling or settlement_unknown record and nothing else', async () => {
    const store = open()
    await store.reserve(input('a'))
    await store.release('a')
    expect(await store.get('a')).toBeNull()
    await store.reserve(input('b'))
    await store.markSettlementUnknown('b', T0)
    await store.release('b')
    expect(await store.get('b')).toBeNull()
    const r = await store.reserve(input('c'))
    if (!r.reserved) throw new Error('expected a reservation')
    await store.markSettled('c', { txHash: '0x1', settledAt: T0, reservationToken: r.reservationToken })
    await store.release('c')
    expect((await store.get('c'))?.state).toBe('forwarding')
  })

  it('beginForwarding: settled -> forward, delivered stays delivered, and the cap exhausts a payment', async () => {
    const store = open()
    await store.reserve(input('s'))
    await store.markSettlementUnknown('s', T0)
    await store.markSettled('s', { txHash: '0x1', settledAt: T0 })
    await expect(store.beginForwarding('s', iso(1))).resolves.toBe('forward')
    expect(await store.get('s')).toMatchObject({ state: 'forwarding', forwardCount: 1 })
    // a young forwarding record is in flight
    await expect(store.beginForwarding('s', iso(2))).resolves.toBe('in_flight')
    await store.markFailed('s', { reason: 'upstream_timeout', failedAt: iso(3) })
    await expect(store.beginForwarding('s', iso(4))).resolves.toBe('forward')
    await store.markFailed('s', { reason: 'upstream_timeout', failedAt: iso(5) })
    await expect(store.beginForwarding('s', iso(6))).resolves.toBe('forward')
    expect((await store.get('s'))?.forwardCount).toBe(MAX_FORWARDS_PER_PAYMENT)
    await store.markFailed('s', { reason: 'upstream_timeout', failedAt: iso(7) })
    await expect(store.beginForwarding('s', iso(8))).resolves.toBe('exhausted')
    expect((await store.get('s'))?.state).toBe('exhausted')
    await expect(store.beginForwarding('s', iso(9))).resolves.toBe('exhausted')
  })

  it('beginForwarding takes over a forwarding record only past the takeover threshold', async () => {
    const store = open()
    const r = await store.reserve(input('t'))
    if (!r.reserved) throw new Error('expected a reservation')
    await store.markSettled('t', { txHash: '0x1', settledAt: T0, reservationToken: r.reservationToken })
    await expect(store.beginForwarding('t', iso(TAKEOVER_MS - 1))).resolves.toBe('in_flight')
    await expect(store.beginForwarding('t', iso(TAKEOVER_MS + 1))).resolves.toBe('forward')
    expect(await store.get('t')).toMatchObject({ state: 'forwarding', forwardCount: 2, failureReason: 'forwarding_abandoned' })
  })

  it('markDelivered and markFailed only act on a forwarding record, and a delivered record is final', async () => {
    const store = open()
    await store.reserve(input('d'))
    await store.markDelivered('d', { upstreamStatus: 200, deliveredAt: T0 })
    expect((await store.get('d'))?.state).toBe('settling')
    const r = await store.reserve(input('e'))
    if (!r.reserved) throw new Error('expected a reservation')
    await store.markSettled('e', { txHash: '0x1', settledAt: T0, reservationToken: r.reservationToken })
    await store.markDelivered('e', { upstreamStatus: 200, deliveredAt: T0 })
    expect(await store.get('e')).toMatchObject({ state: 'delivered', upstreamStatus: 200, deliveredAt: T0 })
    await store.markFailed('e', { reason: 'x', failedAt: T0 })
    expect((await store.get('e'))?.state).toBe('delivered')
    await expect(store.beginForwarding('e', iso(TAKEOVER_MS * 3))).resolves.toBe('delivered')
  })

  it('one-call policy survives a restart: a delivered payment stays delivered in a fresh store on the same file', async () => {
    const first = open()
    const r = await first.reserve(input('persist'))
    if (!r.reserved) throw new Error('expected a reservation')
    await first.markSettled('persist', { txHash: '0xhash', settledAt: T0, reservationToken: r.reservationToken })
    await first.markDelivered('persist', { upstreamStatus: 200, deliveredAt: T0 })
    first.close()
    const second = open()
    expect(await second.get('persist')).toMatchObject({ state: 'delivered', txHash: '0xhash', forwardCount: 1 })
    await expect(second.beginForwarding('persist', iso(10 * TAKEOVER_MS))).resolves.toBe('delivered')
    const again = await second.reserve(input('persist'))
    expect(again.reserved).toBe(false)
  })

  it('clears every reservation-token hash at startup: a restart voids the holder', async () => {
    const first = open()
    const r = await first.reserve(input('restart'))
    if (!r.reserved) throw new Error('expected a reservation')
    first.close()
    const second = open()
    await expect(
      second.markSettled('restart', { txHash: '0x1', settledAt: T0, reservationToken: r.reservationToken }),
    ).resolves.toBe('not_settleable')
    // and the record is now resolvable by a later request
    await expect(second.markSettled('restart', { txHash: '0x1', settledAt: T0 })).resolves.toBe('settled')
  })

  it('refuses to open a database another process (connection) holds, and recovers once it is closed', () => {
    const first = open()
    expect(() => openSqliteConsumedPaymentStore(file, { takeoverAfterMs: TAKEOVER_MS })).toThrow(StoreLockedError)
    first.close()
    expect(() => open()).not.toThrow()
  })

  it('keeps the file locked against a plain reader while open (exclusive locking mode)', () => {
    open()
    const other = new DatabaseSync(file)
    expect(() => other.prepare('SELECT count(*) FROM payments').get()).toThrow(/locked/i)
    other.close()
  })

  it('reports writability', () => {
    const store = open()
    expect(store.isWritable()).toBe(true)
  })

  // #5007: the container image runs as a non-root user, so a host directory bind
  // mounted at `/data` can be unwritable. The CLI must say so in words instead of
  // printing "The proxy cannot start (Error)."
  it('names a missing store directory instead of the driver message', () => {
    const missing = join(dir, 'no-such-directory', 'payments.sqlite')
    let caught: unknown
    try {
      openSqliteConsumedPaymentStore(missing, { takeoverAfterMs: TAKEOVER_MS })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(StorePermissionError)
    const error = caught as StorePermissionError
    expect(error.reason).toBe('missing')
    expect(error.directory).toBe(join(dir, 'no-such-directory'))
    expect(error.message).toContain('does not exist')
  })

  it('says the store directory is not writable when the filesystem refuses the open', () => {
    // Root ignores the mode bits, so the probe would succeed and the test would
    // assert nothing. CI and a developer machine both run unprivileged.
    if (process.getuid?.() === 0) return
    chmodSync(dir, 0o555)
    try {
      let caught: unknown
      try {
        openSqliteConsumedPaymentStore(join(dir, 'payments.sqlite'), { takeoverAfterMs: TAKEOVER_MS })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(StorePermissionError)
      const error = caught as StorePermissionError
      expect(error.reason).toBe('not-writable')
      expect(error.message).toContain('is not writable')
      expect(error.message).toContain(dir)
    } finally {
      chmodSync(dir, 0o755)
    }
  })
})

/**
 * #5197: the first change to the store's schema. The statements below are the
 * schema and the insert of the image before it (`payments` as created at
 * 57e75091c), frozen here on purpose: they must not follow the source, because
 * what they stand for is a file a merchant already has.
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
const FROZEN_NONCES_BEFORE_5197 = `
  CREATE TABLE IF NOT EXISTS siwx_nonces (
    key TEXT PRIMARY KEY,
    nonce TEXT NOT NULL,
    issued_at TEXT NOT NULL,
    expiration_time TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    retired INTEGER NOT NULL DEFAULT 0
  )
`
const FROZEN_INSERT_BEFORE_5197 = `
  INSERT INTO payments (key, state, product_id, chain, payer, amount, valid_before, reserved_at,
    merchant_reference, authorization_digest, reservation_token_hash, forward_count, sale_reported)
  VALUES (?, 'settling', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
  ON CONFLICT(key) DO NOTHING
`

/** The store file as the image before #5197 left it: one payment whose forward failed, one live nonce. */
function writeStoreFromBefore5197(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(FROZEN_PAYMENTS_BEFORE_5197)
  db.exec(FROZEN_NONCES_BEFORE_5197)
  db.prepare(FROZEN_INSERT_BEFORE_5197).run('old-key', 'p1', 'eip155:84532', '0xpayer', '10000', 1_900_000_000, T0, 'ref-old', 'd'.repeat(64), null)
  db.prepare(
    `UPDATE payments SET state = 'failed', forward_count = 1, tx_hash = '0xabc', settled_at = ?, forwarding_started_at = ?,
       failed_at = ?, failure_reason = 'upstream_error', upstream_status = 503, sale_reported = 1 WHERE key = 'old-key'`,
  ).run(iso(1000), iso(1000), iso(2000))
  db.prepare('INSERT INTO siwx_nonces (key, nonce, issued_at, expiration_time, expires_ms) VALUES (?, ?, ?, ?, ?)').run(
    'old-key',
    'nonce-old',
    T0,
    iso(300_000),
    Date.parse(T0) + 300_000,
  )
  db.close()
}

/** `PRAGMA table_info`, read from a file no store has open. */
function columnsOf(path: string, table: string): unknown[] {
  const db = new DatabaseSync(path)
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => ({ ...row }))
  } finally {
    db.close()
  }
}

describe('#5197: the path a payment was first presented on, and the store upgrade that adds it', () => {
  it('keeps the path the reservation gives, returns it on the record, and keeps it across a restart', async () => {
    const store = open()
    await store.reserve({ ...input(), path: '/v1/items/1' })
    expect((await store.get(input().key))?.firstPath).toBe('/v1/items/1')
    const known = await store.reserve({ ...input(), path: '/v1/items/2' })
    // A known key is never rewritten: the path stays the first one.
    expect(known).toMatchObject({ reserved: false, record: { firstPath: '/v1/items/1' } })
    store.close()
    expect((await open().get(input().key))?.firstPath).toBe('/v1/items/1')
  })

  it('a reservation that gives no path has none on its record', async () => {
    const store = open()
    await store.reserve(input())
    const record = await store.get(input().key)
    expect(record).not.toBeNull()
    expect(record).not.toHaveProperty('firstPath')
  })

  it('no later transition changes the path', async () => {
    const store = open()
    const reserved = await store.reserve({ ...input(), path: '/v1/items/1' })
    if (!reserved.reserved) throw new Error('expected a reservation')
    await store.markSettled(input().key, { txHash: '0xabc', settledAt: iso(1000), reservationToken: reserved.reservationToken })
    await store.markFailed(input().key, { failedAt: iso(2000), reason: 'upstream_error' })
    await store.beginForwarding(input().key, iso(3000))
    await store.markDelivered(input().key, { upstreamStatus: 200, deliveredAt: iso(4000) })
    expect(await store.get(input().key)).toMatchObject({ state: 'delivered', firstPath: '/v1/items/1' })
    expect((await store.findByTxHash('0xabc'))?.firstPath).toBe('/v1/items/1')
  })

  it('opens a store made before the column existed, keeps every payment and nonce, and leaves their path empty', async () => {
    writeStoreFromBefore5197(file)
    const store = open()
    expect(store.count()).toBe(1)
    const record = await store.get('old-key')
    expect(record).toEqual({
      key: 'old-key',
      state: 'failed',
      productId: 'p1',
      chain: 'eip155:84532',
      payer: '0xpayer',
      amount: '10000',
      validBefore: 1_900_000_000,
      reservedAt: T0,
      merchantReference: 'ref-old',
      authorizationDigest: 'd'.repeat(64),
      txHash: '0xabc',
      settledAt: iso(1000),
      forwardingStartedAt: iso(1000),
      forwardCount: 1,
      failedAt: iso(2000),
      failureReason: 'upstream_error',
      upstreamStatus: 503,
      saleReported: true,
    })
    expect(store.siwxNonces.current('old-key', Date.parse(T0) + 1000)?.nonce).toBe('nonce-old')

    // The old payment still moves, and a new one is written with its path.
    expect(await store.beginForwarding('old-key', iso(5000))).toBe('forward')
    await store.reserve({ ...input('new-key'), path: '/v1/items/9' })
    expect((await store.get('new-key'))?.firstPath).toBe('/v1/items/9')
    expect(store.count()).toBe(2)
  })

  it('an upgraded store has exactly the columns of a new one, in the same order', () => {
    writeStoreFromBefore5197(file)
    const before = columnsOf(file, 'payments')
    open().close()
    const upgraded = columnsOf(file, 'payments')

    const freshFile = join(dir, 'fresh.sqlite')
    openSqliteConsumedPaymentStore(freshFile, { takeoverAfterMs: TAKEOVER_MS }).close()
    const fresh = columnsOf(freshFile, 'payments')

    expect(upgraded).toEqual(fresh)
    expect(columnsOf(file, 'siwx_nonces')).toEqual(columnsOf(freshFile, 'siwx_nonces'))
    // The upgrade added one column, at the end, nullable and with no default.
    expect(upgraded).toHaveLength(before.length + 1)
    expect(upgraded.slice(0, before.length)).toEqual(before)
    expect(upgraded.at(-1)).toMatchObject({ name: 'first_path', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 })
  })

  it('opening an upgraded store again changes nothing', async () => {
    writeStoreFromBefore5197(file)
    open().close()
    const once = columnsOf(file, 'payments')
    const store = open()
    expect(store.count()).toBe(1)
    store.close()
    expect(columnsOf(file, 'payments')).toEqual(once)
  })

  it.each([
    ['a store this image created', (): void => undefined],
    ['a store this image upgraded', (): void => writeStoreFromBefore5197(file)],
  ])('the image before the upgrade can still write to %s: its insert names its own columns', async (_name, prepare) => {
    prepare()
    const store = open()
    await store.reserve({ ...input(), path: '/v1/items/1' })
    store.close()

    // What a rollback to the earlier image runs against the file.
    const db = new DatabaseSync(file)
    db.exec(FROZEN_PAYMENTS_BEFORE_5197)
    const changes = db
      .prepare(FROZEN_INSERT_BEFORE_5197)
      .run('rollback-key', 'p1', 'eip155:84532', '0xpayer', '10000', 1_900_000_000, T0, 'ref-2', 'e'.repeat(64), null).changes
    db.close()
    expect(Number(changes)).toBe(1)

    // Back on this image: the payment the earlier image wrote has no path.
    const again = open()
    expect(await again.get('rollback-key')).not.toHaveProperty('firstPath')
    expect((await again.get(input().key))?.firstPath).toBe('/v1/items/1')
  })

  it('a takeover of a stale forwarding record keeps the path', async () => {
    const store = open()
    const reserved = await store.reserve({ ...input(), path: '/v1/items/1' })
    if (!reserved.reserved) throw new Error('expected a reservation')
    await store.markSettled(input().key, { txHash: '0xabc', settledAt: iso(1000), reservationToken: reserved.reservationToken })
    expect(await store.beginForwarding(input().key, iso(1000 + TAKEOVER_MS + 1000))).toBe('forward')
    expect(await store.get(input().key)).toMatchObject({ state: 'forwarding', forwardCount: 2, firstPath: '/v1/items/1' })
  })
})

describe('the challenge nonces (§6, the proxy\'s own table in PAYMENTS_DB)', () => {
  const NOW = Date.parse(T0)
  const KEY = 'eip3009:84532:0xpayer:0xnonce'

  it('one live nonce per key: issued again unchanged while 60 s of it remain, then replaced', () => {
    const { siwxNonces } = open()
    expect(siwxNonces.current(KEY, NOW)).toBeNull()
    const first = siwxNonces.issue(KEY, NOW)
    expect(first.nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(first.expiresMs - NOW).toBe(300_000)
    expect(first.expirationTime).toBe(new Date(first.expiresMs).toISOString())
    expect(siwxNonces.issue(KEY, NOW + 240_000)).toEqual(first)
    expect(siwxNonces.current(KEY, NOW + 240_001)).toEqual(first)
    const second = siwxNonces.issue(KEY, NOW + 240_001)
    expect(second.nonce).not.toBe(first.nonce)
    expect(siwxNonces.current(KEY, NOW + 240_001)).toEqual(second)
    expect(siwxNonces.issue('another-key', NOW).nonce).not.toBe(second.nonce)
  })

  it('a nonce retires once: only for the key, while live and unexpired, and the next issue is fresh', () => {
    const { siwxNonces } = open()
    const live = siwxNonces.issue(KEY, NOW)
    expect(siwxNonces.retire('another-key', live.nonce, NOW)).toBe(false)
    expect(siwxNonces.retire(KEY, 'ffffffffffffffffffffffffffffffff', NOW)).toBe(false)
    expect(siwxNonces.retire(KEY, live.nonce, live.expiresMs)).toBe(false)
    expect(siwxNonces.retire(KEY, live.nonce, NOW)).toBe(true)
    expect(siwxNonces.retire(KEY, live.nonce, NOW)).toBe(false)
    expect(siwxNonces.current(KEY, NOW)).toBeNull()
    expect(siwxNonces.issue(KEY, NOW).nonce).not.toBe(live.nonce)
  })

  it('expired rows are pruned on the next fresh issue, and nonces survive a restart', () => {
    let store = open()
    store.siwxNonces.issue('old', NOW)
    const kept = store.siwxNonces.issue(KEY, NOW + 200_000)
    store.close()
    store = open()
    expect(store.siwxNonces.current(KEY, NOW + 200_000)).toEqual(kept)
    store.siwxNonces.issue('new', NOW + 300_000)
    store.close()
    const raw = new DatabaseSync(file)
    const keys = (raw.prepare('SELECT key FROM siwx_nonces ORDER BY key').all() as { key: string }[]).map((r) => r.key)
    raw.close()
    expect(keys).toEqual([KEY, 'new'])
  })
})
