/**
 * #5153: what the running proxy says about the Sales key.
 *
 * Before #5153 the `started` line and `/healthz` said `"on"` as soon as the key
 * had the right prefix, and a key Haven refused was only learned after a sale
 * had settled. Now one probe after startup — `check`'s own Sales-key call —
 * settles it, and every sale report Haven answers about the key keeps it
 * current: a start that left it `not verified` is settled by the first, and a
 * key revoked while the proxy runs shows as `refused` at the next.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSalesKeyTracker, SALES_KEY_REFUSED_REASON, stateFromReport } from './sales-key.js'
import {
  CHAT_PATH,
  chatRequest,
  newBuyer,
  SALES_KEY,
  startHarness,
  startHaven,
  until,
  type Harness,
  type MockHaven,
} from './test-harness.js'

let harness: Harness | undefined
let haven: MockHaven | undefined
let raw: Server | undefined

afterEach(async () => {
  await harness?.stop()
  await haven?.close()
  if (raw) {
    raw.closeAllConnections()
    await new Promise<void>((resolve) => raw!.close(() => resolve()))
  }
  harness = undefined
  haven = undefined
  raw = undefined
})

const FAST = { salesRetryDelaysMs: [10], salesAttemptTimeoutMs: 300, salesOutboxReplayMs: 10_000 }

function salesEnv(url: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'paywall-sales-key-'))
  return { HAVEN_MERCHANT_KEY: SALES_KEY, HAVEN_SALES_URL: url, SALES_OUTBOX: join(dir, 'sales-outbox.jsonl') }
}

async function healthz(h: Harness): Promise<Record<string, unknown>> {
  return (await (await fetch(`${h.base}/healthz`)).json()) as Record<string, unknown>
}

function keyLines(h: Harness): Record<string, unknown>[] {
  return h.logs.filter((line) => line.event === 'sales_key')
}

describe('the Sales key state (#5153)', () => {
  it('reads a sale report as Haven\'s answer about the key', () => {
    expect(stateFromReport({ outcome: 'accepted', status: 201, attempts: 1 })).toBe('accepted')
    expect(stateFromReport({ outcome: 'refused', status: 401, code: null, attempts: 1 })).toBe('refused')
    expect(stateFromReport({ outcome: 'refused', status: 403, code: 'sales_off', attempts: 1 })).toBe('sales_off')
    expect(stateFromReport({ outcome: 'refused', status: 422, code: 'no_payment_to_account', attempts: 1 })).toBe('accepted')
    expect(stateFromReport({ outcome: 'refused', status: 422, code: 'chain_mismatch', attempts: 1 })).toBe('accepted')
    expect(stateFromReport({ outcome: 'refused', status: 409, code: 'sale_record_conflict', attempts: 1 })).toBe('accepted')
    expect(stateFromReport({ outcome: 'refused', status: 400, code: 'invalid_record', attempts: 1 })).toBe('accepted')
    // An answer that is not Haven's route: a wrong HAVEN_SALES_URL says nothing about the key.
    expect(stateFromReport({ outcome: 'refused', status: 404, code: 'not_found', attempts: 1 })).toBeUndefined()
    expect(stateFromReport({ outcome: 'refused', status: 400, code: 'bad_request', attempts: 1 })).toBeUndefined()
    expect(stateFromReport({ outcome: 'refused', status: 422, code: 'unprocessable', attempts: 1 })).toBeUndefined()
    // A 429 says nothing about the key, even with Haven's own error_code on it.
    expect(stateFromReport({ outcome: 'refused', status: 429, code: 'rate_limited', attempts: 1 })).toBeUndefined()
    expect(stateFromReport({ outcome: 'refused', status: 404, code: null, attempts: 1 })).toBeUndefined()
    expect(stateFromReport({ outcome: 'gave_up', status: null, code: null, attempts: 4 })).toBeUndefined()
  })

  it('follows each report Haven answers about the key, writing a line only when the state changes', () => {
    const lines: Record<string, unknown>[] = []
    const tracker = createSalesKeyTracker((event, fields) => lines.push({ event, ...fields }))
    tracker.fromProbe({ state: 'accepted', checkStatus: 'ok', reason: 'the key was accepted' })
    // A report that says nothing about the key leaves it as it is.
    tracker.fromReport({ outcome: 'gave_up', status: null, code: null, attempts: 4 })
    tracker.fromReport({ outcome: 'refused', status: 429, code: 'rate_limited', attempts: 1 })
    expect(tracker.state()).toBe('accepted')
    // The key is revoked while the proxy runs: the next report says so, once.
    tracker.fromReport({ outcome: 'refused', status: 401, code: null, attempts: 1 })
    tracker.fromReport({ outcome: 'refused', status: 401, code: null, attempts: 1 })
    expect(tracker.state()).toBe('refused')
    // A new key is accepted again.
    tracker.fromReport({ outcome: 'accepted', status: 201, attempts: 1 })
    expect(tracker.state()).toBe('accepted')
    expect(lines.map((line) => [line.state, line.source])).toEqual([
      ['accepted', 'startup_probe'],
      ['refused', 'sale_report'],
      ['accepted', 'sale_report'],
    ])
    expect(lines[1]).toMatchObject({ setting: 'HAVEN_MERCHANT_KEY', reason: SALES_KEY_REFUSED_REASON })
  })

  it('keeps a report\'s answer when a probe that got no answer about the key returns after it', () => {
    const tracker = createSalesKeyTracker(() => {})
    tracker.fromReport({ outcome: 'accepted', status: 201, attempts: 1 })
    tracker.fromProbe({ state: 'not_verified', checkStatus: 'not verified', reason: 'rate limited' })
    expect(tracker.state()).toBe('accepted')
    // A probe that did get an answer about the key still counts.
    tracker.fromProbe({ state: 'refused', checkStatus: 'fail', reason: SALES_KEY_REFUSED_REASON })
    expect(tracker.state()).toBe('refused')
  })

  it('starts as not verified, then logs the probe\'s answer and shows it in /healthz: accepted', async () => {
    haven = await startHaven()
    harness = await startHarness({ env: salesEnv(haven.url), overrides: FAST })
    expect(harness.logs.find((line) => line.event === 'started')).toMatchObject({ sales_reporting: 'not verified' })
    await harness.proxy.salesKeyProbed
    expect(haven.probes).toHaveLength(1)
    expect(haven.probes[0]!.body).toBe('{}')
    expect(haven.seen).toHaveLength(0)
    expect(keyLines(harness)).toEqual([
      { event: 'sales_key', state: 'accepted', source: 'startup_probe', reason: 'the key was accepted' },
    ])
    expect(await healthz(harness)).toMatchObject({ sales: { reporting: 'accepted' } })
  })

  it('names HAVEN_MERCHANT_KEY when Haven refuses the key, without waiting for a sale', async () => {
    haven = await startHaven()
    haven.probeBehaviour = { status: 401, body: { error: 'unauthorized' } }
    harness = await startHarness({ env: salesEnv(haven.url), overrides: FAST })
    await harness.proxy.salesKeyProbed
    expect(keyLines(harness)).toEqual([
      expect.objectContaining({ state: 'refused', source: 'startup_probe', setting: 'HAVEN_MERCHANT_KEY' }),
    ])
    expect(await healthz(harness)).toMatchObject({ sales: { reporting: 'refused' } })
    expect(JSON.stringify(harness.logs)).not.toContain(SALES_KEY)
  })

  it('says Sales is off for the account on a 403', async () => {
    haven = await startHaven()
    haven.probeBehaviour = { status: 403, body: { error: 'sales_off' } }
    harness = await startHarness({ env: salesEnv(haven.url), overrides: FAST })
    await harness.proxy.salesKeyProbed
    expect(keyLines(harness)).toEqual([expect.objectContaining({ state: 'Sales off for the account' })])
    expect(await healthz(harness)).toMatchObject({ sales: { reporting: 'Sales off for the account' } })
  })

  it('starts with Haven unreachable and reports not verified, never refused; the first sale report Haven answers settles it', async () => {
    // A port nobody listens on yet.
    raw = createServer()
    await new Promise<void>((resolve) => raw!.listen(0, '127.0.0.1', resolve))
    const port = (raw.address() as AddressInfo).port
    await new Promise<void>((resolve) => raw!.close(() => resolve()))
    raw = undefined

    harness = await startHarness({ env: salesEnv(`http://127.0.0.1:${port}`), overrides: FAST })
    await harness.proxy.salesKeyProbed
    expect(harness.proxy.server.listening).toBe(true)
    expect(keyLines(harness)).toEqual([expect.objectContaining({ state: 'not verified', source: 'startup_probe' })])
    expect(await healthz(harness)).toMatchObject({ sales: { reporting: 'not verified' } })

    // Haven comes up on that port, answering 401 to every sale record.
    const seen: string[] = []
    raw = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        seen.push(Buffer.concat(chunks).toString('utf8'))
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
      })
    })
    await new Promise<void>((resolve) => raw!.listen(port, '127.0.0.1', resolve))

    // One sale.
    const buyer = newBuyer()
    const { header } = await buyer.pay(harness, CHAT_PATH, chatRequest())
    const res = await fetch(`${harness.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': header }))
    expect(res.status).toBe(200)
    await until(() => keyLines(harness!).length === 2, 5_000)

    expect(seen.length).toBeGreaterThanOrEqual(1)
    expect(keyLines(harness)[1]).toMatchObject({ state: 'refused', source: 'sale_report', setting: 'HAVEN_MERCHANT_KEY' })
    expect(await healthz(harness)).toMatchObject({ sales: { reporting: 'refused' } })
  })

  it('settles the key from an outbox replay as well as from a first delivery', async () => {
    // The probe is rate limited, the first delivery gets two 503s and gives up,
    // and the replay of the record from the outbox is the first answer about the key.
    const unavailable = { status: 503, body: { error: 'unavailable' } }
    haven = await startHaven(undefined, [unavailable, unavailable, { status: 401, body: { error: 'unauthorized' } }])
    haven.probeBehaviour = { status: 429, body: { error: 'rate_limited' } }
    harness = await startHarness({ env: salesEnv(haven.url), overrides: { ...FAST, salesOutboxReplayMs: 40 } })
    await harness.proxy.salesKeyProbed
    expect(keyLines(harness)).toEqual([expect.objectContaining({ state: 'not verified', reason: 'rate limited' })])

    const buyer = newBuyer()
    const { header } = await buyer.pay(harness, CHAT_PATH, chatRequest())
    expect((await fetch(`${harness.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': header }))).status).toBe(200)
    await until(() => keyLines(harness!).length === 2, 5_000)

    expect(haven.seen.length).toBeGreaterThanOrEqual(3)
    expect(keyLines(harness)[1]).toMatchObject({ state: 'refused', source: 'sale_report' })
    expect(await healthz(harness)).toMatchObject({ sales: { reporting: 'refused' } })
  })
})
