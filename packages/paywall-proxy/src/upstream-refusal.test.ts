/**
 * #5154: an upstream that refuses the merchant's key stops the proxy asking for
 * payment (docs/architecture/12-merchant-kit.md §7, *An upstream that refuses
 * the merchant's key*).
 *
 * The first block pins today's behaviour for 401, 402, 403 and 407 — the money
 * that has already moved keeps its answer — before the change. The rest covers
 * the stop, the two ways back, and the named-upstream case.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { decodePaymentResponseHeader } from '@x402/core/http'
import {
  CHAT_PATH,
  CHAT_PRODUCT,
  chatRequest,
  newBuyer,
  startHarness,
  until,
  type Buyer,
  type Harness,
  type ProductFixture,
} from './test-harness.js'
import { UPSTREAM_COOL_DOWN_MS, UPSTREAM_PROBE_INTERVAL_MS } from './upstream-health.js'

let h: Harness
afterEach(async () => {
  await h?.stop()
})

const TX = `0x${'1'.repeat(64)}`

async function paidChat(buyer: Buyer) {
  const paid = await buyer.pay(h, CHAT_PATH, chatRequest())
  const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
  return { res, paid }
}

/** A clock the test moves by hand, so the probe interval and the cool-down are exercised without waiting. */
function clock(start = Date.now()) {
  let ms = start
  return {
    now: () => new Date(ms),
    advance: (by: number) => {
      ms += by
    },
  }
}

const SEARCH_PRODUCT: ProductFixture = {
  id: 'search',
  route: 'GET /v1/search',
  price: '20000',
  description: 'One search.',
  upstream: 'search',
}

describe('characterization: what a paid call answers today when the upstream refuses', () => {
  it.each([
    { label: '401', status: 401, reason: 'upstream_auth_refused' },
    { label: '403', status: 403, reason: 'upstream_auth_refused' },
    // The Fetch standard turns a 407 into a network error, so the live path
    // never sees the status: it is a failed call, not a refusal.
    { label: '407', status: 407, reason: 'upstream_unreachable' },
    // #5154's one intentional change: a 402 is its own reason, not a refused key.
    { label: '402', status: 402, reason: 'upstream_payment_required' },
  ])(
    'a $label is 200 upstream_failed_after_settlement, the payment is recorded failed, and the retry information is unchanged',
    async ({ status, reason }) => {
      h = await startHarness({ upstream: { status, body: 'the merchant key is wrong' } })
      h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
      const { res, paid } = await paidChat(newBuyer())
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toMatchObject({
        error: 'upstream_failed_after_settlement',
        reason,
        payment: { tx_hash: TX, chain: 'eip155:84532' },
        retry: { same_payment: true, forwards_left: 2 },
      })
      expect(body.isError).toBeUndefined()
      expect(body.success).toBeUndefined()
      expect(decodePaymentResponseHeader(res.headers.get('payment-response')!).transaction).toBe(TX)
      const a = paid.payload.payload.authorization as { from: string; nonce: string }
      const key = `eip3009:84532:${a.from}:${a.nonce}`.toLowerCase()
      expect((await h.proxy.store.get(key))?.state).toBe('failed')
      // The log line names the reason, and a 402 has its own line.
      expect(
        h.logs.some((l) => l.reason === reason && (l.event === reason || l.event === 'upstream_failed_after_settlement')),
      ).toBe(true)
    },
  )

  it.each([
    { label: '401', status: 401, error: 'free_upstream_auth_refused', reason: 'upstream_auth_refused' },
    { label: '403', status: 403, error: 'free_upstream_auth_refused', reason: 'upstream_auth_refused' },
    { label: '402', status: 402, error: 'free_upstream_auth_refused', reason: 'upstream_payment_required' },
    { label: '407', status: 407, error: 'free_upstream_failed', reason: 'upstream_unreachable' },
  ])(
    'a free route whose upstream answers $label is 502 $error with no upstream body, and the log names the reason',
    async ({ status, error, reason }) => {
      h = await startHarness({ freeRoutes: [{ route: 'GET /status' }], upstream: { status, body: 'the merchant key is wrong' } })
      const res = await fetch(`${h.base}/status`)
      expect(res.status).toBe(502)
      const body = (await res.json()) as { error: string }
      expect(body.error).toBe(error)
      expect(JSON.stringify(body)).not.toContain('the merchant key is wrong')
      expect(h.logs.some((l) => l.event === 'free_forward' && l.reason === reason)).toBe(true)
    },
  )
})

describe('the stop', () => {
  it('a paid refusal stops the challenge for that product, before any verify or settle call', async () => {
    h = await startHarness({ upstream: { status: 401, body: 'the merchant key is wrong' } })
    const { res } = await paidChat(newBuyer())
    expect(res.status).toBe(200)
    expect((await res.json()).reason).toBe('upstream_auth_refused')
    expect(
      h.logs.some((l) => l.event === 'upstream_refused_stop' && l.upstream === 'default' && l.reason === 'upstream_auth_refused'),
    ).toBe(true)

    const verifyCalls = h.facilitator.verifyCalls
    const settleCalls = h.facilitator.settleCalls
    const unpaid = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
    expect(unpaid.status).toBe(503)
    const body = (await unpaid.json()) as { error: string; reason_code: string; retry_after_s: number; retry_after_seconds?: number }
    expect(body.error).toBe('merchant_not_ready')
    expect(body.reason_code).toBe('upstream_auth_refused')
    expect(typeof body.retry_after_s).toBe('number')
    // The kit's other 503s send `retry_after_seconds`; this one carries the name
    // Haven's MCP-merchant path reads.
    expect(body.retry_after_seconds).toBeUndefined()
    expect(unpaid.headers.get('retry-after')).toBe(String(body.retry_after_s))
    expect(unpaid.headers.get('payment-required')).toBeNull()
    expect(h.facilitator.verifyCalls).toBe(verifyCalls)
    expect(h.facilitator.settleCalls).toBe(settleCalls)
  })

  it('a payment header presented while the upstream is closed is answered 503 and is not settled', async () => {
    h = await startHarness({ upstream: { status: 401 } })
    // A buyer that fetched its challenge before the refusal.
    const buyer = newBuyer()
    const paid = await buyer.pay(h, CHAT_PATH, chatRequest())
    // Another buyer's paid call is the refusal that closes the upstream.
    await paidChat(newBuyer())

    const verifyCalls = h.facilitator.verifyCalls
    const settleCalls = h.facilitator.settleCalls
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: string }).error).toBe('merchant_not_ready')
    expect(h.facilitator.verifyCalls).toBe(verifyCalls)
    expect(h.facilitator.settleCalls).toBe(settleCalls)
  })

  it("a free route's refusal is logged and does not stop paid products", async () => {
    h = await startHarness({ freeRoutes: [{ route: 'GET /status' }], upstream: { status: 401 } })
    const free = await fetch(`${h.base}/status`)
    expect(free.status).toBe(502)
    expect(h.logs.some((l) => l.event === 'free_forward' && l.reason === 'upstream_auth_refused')).toBe(true)
    expect(h.logs.some((l) => l.event === 'upstream_refused_stop')).toBe(false)
    // The paid product still gets its challenge.
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(402)
  })

  it('a 402 closes the upstream with its own reason code, distinct from a refused key', async () => {
    h = await startHarness({ upstream: { status: 402 } })
    await paidChat(newBuyer())
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
    expect(res.status).toBe(503)
    const body = (await res.json()) as { error: string; reason_code: string }
    expect(body.error).toBe('merchant_not_ready')
    expect(body.reason_code).toBe('upstream_payment_required')
  })
})

describe('the resume', () => {
  it('with UPSTREAM_CHECK_PATH set, the proxy probes it and reopens only when the probe succeeds', async () => {
    const c = clock()
    h = await startHarness({ env: { UPSTREAM_CHECK_PATH: '/health' }, upstream: { status: 401 }, overrides: { now: c.now } })
    await paidChat(newBuyer())
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)

    // Before the interval: no probe, still closed.
    c.advance(UPSTREAM_PROBE_INTERVAL_MS - 1_000)
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)
    expect(h.upstream.seen.some((r) => r.url === '/health')).toBe(false)

    // The probe answers 401: still closed, and the interval restarts.
    c.advance(1_000)
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)
    await until(() => h.upstream.seen.some((r) => r.url === '/health'))
    expect(h.logs.some((l) => l.event === 'upstream_resumed')).toBe(false)

    // The upstream recovers; the next probe reopens it.
    h.upstream.behaviour.status = 200
    h.upstream.behaviour.body = JSON.stringify({ ok: true })
    c.advance(UPSTREAM_PROBE_INTERVAL_MS)
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)
    await until(() => h.logs.some((l) => l.event === 'upstream_resumed' && l.via === 'probe'))
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(402)
  })

  it('without a check path, after the cool-down one paid call is let through and a delivered call reopens the upstream', async () => {
    const c = clock()
    h = await startHarness({ upstream: { status: 401 }, overrides: { now: c.now } })
    await paidChat(newBuyer())
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)

    // Before the cool-down: still closed, and no challenge is issued.
    c.advance(UPSTREAM_COOL_DOWN_MS - 1_000)
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)

    // The upstream recovers; the trial call is delivered and reopens it.
    h.upstream.behaviour.status = 200
    h.upstream.behaviour.body = JSON.stringify({ id: 'cmpl-1', choices: [{ message: { content: 'hello' } }], usage: { completion_tokens: 5 } })
    c.advance(1_000)
    const trial = await paidChat(newBuyer())
    expect(trial.res.status).toBe(200)
    expect((await trial.res.json()).choices).toBeDefined()
    expect(h.logs.some((l) => l.event === 'upstream_resumed' && l.via === 'paid_call')).toBe(true)
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(402)
  })

  it('a trial call that is refused keeps the upstream closed for another cool-down', async () => {
    const c = clock()
    h = await startHarness({ upstream: { status: 401 }, overrides: { now: c.now } })
    await paidChat(newBuyer())
    c.advance(UPSTREAM_COOL_DOWN_MS)
    const trial = await paidChat(newBuyer())
    expect(trial.res.status).toBe(200)
    expect((await trial.res.json()).reason).toBe('upstream_auth_refused')
    expect(h.logs.some((l) => l.event === 'upstream_refused_stay_closed' && l.upstream === 'default')).toBe(true)

    // Still closed, and the cool-down restarted from the trial.
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)
    c.advance(UPSTREAM_COOL_DOWN_MS - 1_000)
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)
  })
})

describe('named upstreams', () => {
  it("one upstream's refusal stops only the products on that upstream", async () => {
    h = await startHarness({
      products: [CHAT_PRODUCT, SEARCH_PRODUCT],
      second: { name: 'search', key: 'search-key-1234567890' },
      upstream: { status: 401 },
    })
    await paidChat(newBuyer())
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).status).toBe(503)
    // The product on the other upstream still gets its challenge.
    expect((await fetch(`${h.base}/v1/search`)).status).toBe(402)
  })
})

describe('/healthz', () => {
  it('stays 200 and counts the refusing upstreams, never their names', async () => {
    h = await startHarness({ upstream: { status: 401 } })
    const before = (await (await fetch(`${h.base}/healthz`)).json()) as Record<string, unknown>
    expect(before.upstreams_refusing).toBeUndefined()

    await paidChat(newBuyer())
    const res = await fetch(`${h.base}/healthz`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.upstreams_refusing).toBe(1)
    expect(JSON.stringify(body)).not.toContain('default')
  })
})
