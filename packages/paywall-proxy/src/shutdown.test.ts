/**
 * #5156: what a stop does to a paid call in flight.
 *
 * Measured before the change (at d89968fe9, `close()` called `server.close` and
 * `closeAllConnections()` on the next line): a paid call waiting on its
 * upstream was cut ("socket hang up" for the buyer), its record was left in
 * `forwarding` — neither delivered nor failed — and nothing was logged about
 * it. These tests pin the stop that replaces it.
 */
import { connect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { drainLimitMs } from './main.js'
import { openSqliteConsumedPaymentStore } from './sqlite-store.js'
import { CHAT_BODY, CHAT_PATH, chatRequest, newBuyer, rawRequest, startHarness, until, type Harness } from './test-harness.js'

let h: Harness | undefined

afterEach(async () => {
  await h?.stop()
  h = undefined
})

function keyOf(paid: { payload: { payload: unknown } }): string {
  const a = (paid.payload.payload as { authorization: { from: string; nonce: string } }).authorization
  return `eip3009:84532:${a.from}:${a.nonce}`.toLowerCase()
}

/** Pay for a chat call and send it, without waiting for the answer. */
async function startPaidCall(harness: Harness) {
  const paid = await newBuyer().pay(harness, CHAT_PATH, chatRequest())
  const { done } = rawRequest(harness.base, CHAT_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'payment-signature': paid.header },
    body: CHAT_BODY,
  })
  const answer = done.then(
    (r) => ({ ok: true as const, status: r.status, text: r.text }),
    (err: Error) => ({ ok: false as const, error: err.message }),
  )
  await until(() => harness.upstream.seen.length === 1)
  return { paid, answer }
}

/** The record as the next proxy would read it, after this one has closed the store. */
async function storedState(harness: Harness, key: string) {
  const reopened = openSqliteConsumedPaymentStore(harness.env.PAYMENTS_DB!, { takeoverAfterMs: 1 })
  try {
    return await reopened.get(key)
  } finally {
    reopened.close()
  }
}

const events = (harness: Harness, name: string) => harness.logs.filter((l) => l.event === name)

describe('a stop lets a paid call in flight finish', () => {
  it('a paid call whose upstream answers during the drain is delivered, and its record says so', async () => {
    h = await startHarness({ upstream: { delayMs: 300 }, overrides: { drainLimitMs: 5_000 } })
    const { paid, answer } = await startPaidCall(h)
    await h.proxy.close({ signal: 'SIGTERM' })
    const got = await answer
    expect(got).toMatchObject({ ok: true, status: 200 })
    expect((await storedState(h, keyOf(paid)))?.state).toBe('delivered')
    expect(events(h, 'stopping')).toEqual([{ event: 'stopping', signal: 'SIGTERM', in_flight: 1, drain_limit_s: 5 }])
    expect(events(h, 'stopped')).toEqual([{ event: 'stopped', cut_at_limit: 0 }])
  })

  it('a paid call still open at the drain limit is cut, recorded failed, and counted in the log', async () => {
    h = await startHarness({ upstream: { hang: true }, overrides: { drainLimitMs: 200 } })
    const { paid, answer } = await startPaidCall(h)
    await h.proxy.close()
    expect((await answer).ok).toBe(false)
    const record = await storedState(h, keyOf(paid))
    expect(record?.state).toBe('failed')
    expect(events(h, 'upstream_failed_after_settlement').map((l) => l.reason)).toEqual(['buyer_disconnected'])
    expect(events(h, 'stopped')).toEqual([{ event: 'stopped', cut_at_limit: 1, still_open: 0 }])
  })

  it('a second stop while draining cuts at once', async () => {
    h = await startHarness({ upstream: { hang: true }, overrides: { drainLimitMs: 60_000 } })
    const { paid, answer } = await startPaidCall(h)
    const first = h.proxy.close({ signal: 'SIGINT' })
    await until(() => events(h!, 'stopping').length === 1)
    const started = Date.now()
    await h.proxy.close({ signal: 'SIGINT' })
    await first
    expect(Date.now() - started).toBeLessThan(5_000)
    expect((await answer).ok).toBe(false)
    expect((await storedState(h, keyOf(paid)))?.state).toBe('failed')
    expect(events(h, 'stopping')).toHaveLength(1)
    expect(events(h, 'stopped')).toEqual([{ event: 'stopped', cut_at_limit: 1, still_open: 0 }])
  })

  it('no new connection is taken once the stop has begun', async () => {
    h = await startHarness({ upstream: { delayMs: 400 }, overrides: { drainLimitMs: 5_000 } })
    const { answer } = await startPaidCall(h)
    const closed = h.proxy.close()
    await until(() => events(h!, 'stopping').length === 1)
    const refused = await fetch(`${h.base}/healthz`).then(
      () => 'answered',
      () => 'refused',
    )
    expect(refused).toBe('refused')
    await closed
    expect((await answer).ok).toBe(true)
  })

  it('a request arriving on a kept-alive connection while the proxy drains gets 503 stopping and the connection is closed', async () => {
    h = await startHarness({ upstream: { delayMs: 400 }, overrides: { drainLimitMs: 5_000 } })
    const { answer } = await startPaidCall(h)
    // A second connection, mid-request when the stop begins: its headers are
    // sent before close(), so Node has not yet dispatched it as idle; its end
    // arrives during the drain.
    const port = new URL(h.base).port
    const socket = connect(Number(port), '127.0.0.1')
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
    let received = ''
    socket.on('data', (d: Buffer) => {
      received += d.toString('utf8')
    })
    const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()))
    socket.write('GET /healthz HTTP/1.1\r\nHost: x\r\n')
    await new Promise((r) => setTimeout(r, 50))
    const closed = h.proxy.close()
    await until(() => events(h!, 'stopping').length === 1)
    socket.write('\r\n')
    await ended
    await closed
    expect(received).toMatch(/^HTTP\/1\.1 503/)
    expect(received).toMatch(/connection: close/i)
    expect(received).toContain('"error":"stopping"')
    expect((await answer).ok).toBe(true)
  })
})

describe('the drain limit', () => {
  it('covers the whole paid call: the 110 s before the upstream call plus UPSTREAM_TIMEOUT_MS', () => {
    expect(drainLimitMs(180_000)).toBe(290_000)
    expect(drainLimitMs(60_000)).toBe(170_000)
  })

  it('is what a started proxy reports, from UPSTREAM_TIMEOUT_MS', async () => {
    h = await startHarness({ env: { UPSTREAM_TIMEOUT_MS: '60000' }, overrides: { limits: { upstreamSlotWaitMs: 10_000 } } })
    expect(h.proxy.drainLimitMs).toBe(170_000)
  })
})
