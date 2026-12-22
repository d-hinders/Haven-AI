/**
 * #5153: the trace of unpaid answers.
 *
 * The unit tests pin the line's shape and its bound. The proxy test drives a
 * real proxy through each unpaid answer — a 402 challenge, a 404, a 405 and a
 * 429 from each of the three limits — and reads the one `unpaid_traffic` line
 * the proxy writes when it stops. Without the trace the proxy writes no line for
 * any of them (the 2026-12-05 re-run's log held only `started`).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { CHAT_PATH, chatRequest, startHarness, type Harness } from './test-harness.js'
import type { LogFn } from './log.js'
import { createUnpaidTrace } from './unpaid-trace.js'

describe('the unpaid trace (#5153)', () => {
  function capture(): { log: LogFn; lines: Record<string, unknown>[] } {
    const lines: Record<string, unknown>[] = []
    return { log: (event, fields) => lines.push({ event, ...fields }), lines }
  }

  it('writes nothing for a window with no unpaid answer', () => {
    const { log, lines } = capture()
    const trace = createUnpaidTrace({ log })
    trace.flush()
    expect(lines).toEqual([])
  })

  it('writes one line for a window, with the counts by product and by limit, then starts again', () => {
    const { log, lines } = capture()
    let now = 1_000_000
    const trace = createUnpaidTrace({ log, nowMs: () => now })
    trace.challenge('lookup')
    trace.challenge('lookup')
    trace.challenge('chat')
    trace.unknownRoute()
    trace.methodNotAllowed()
    trace.rateLimited('unpaid_per_address')
    trace.rateLimited('free_per_route')
    now += 60_000
    trace.flush()
    expect(lines).toEqual([
      {
        event: 'unpaid_traffic',
        window_seconds: 60,
        challenges: { lookup: 2, chat: 1 },
        unknown_route: 1,
        method_not_allowed: 1,
        rate_limited: { unpaid_per_address: 1, free_per_route: 1 },
      },
    ])
    trace.flush()
    expect(lines).toHaveLength(1)
  })

  it('stays one line however many unpaid answers the window had', () => {
    const { log, lines } = capture()
    const trace = createUnpaidTrace({ log })
    for (let i = 0; i < 100_000; i += 1) {
      trace.challenge('lookup')
      trace.unknownRoute()
      trace.rateLimited('free_per_address')
    }
    trace.flush()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ challenges: { lookup: 100_000 }, unknown_route: 100_000, rate_limited: { free_per_address: 100_000 } })
  })
})

describe('the unpaid trace on a running proxy (#5153)', () => {
  let h: Harness | undefined

  afterEach(async () => {
    await h?.stop()
    h = undefined
  })

  it('counts a challenge by product, a 404, a 405 and each limit\'s 429, and logs no address, path or header', async () => {
    h = await startHarness({
      freeRoutes: [
        { route: 'GET /status', rate_per_minute: 1 },
        { route: 'GET /health-of-upstream' },
      ],
      overrides: {
        // One unpaid request per address, one free request per address on the
        // second free route, one request a minute on the first: each limit
        // answers the second request it sees.
        limits: {
          unpaidBurst: 1,
          unpaidPerMinute: 1,
          unpaidConcurrentPerIp: 10,
          upstreamSlotWaitMs: 200,
          freeBurst: 2,
          freePerMinute: 1,
          freeConcurrentPerIp: 10,
        },
        // The window never closes on its own in this test: the line is written when the proxy stops.
        unpaidTraceWindowMs: 3_600_000,
      },
    })
    const base = h.base

    // 402: an unpaid call to a product.
    expect((await fetch(`${base}/v1/lookup?secret-query=1`)).status).toBe(402)
    // 429 unpaid per address: the second unpaid call from the same address.
    expect((await fetch(`${base}/v1/other`)).status).toBe(429)
    // 404 and 405 are not rate limited.
    expect((await fetch(`${base}/no/such/route/SECRET-PATH`)).status).toBe(404)
    expect((await fetch(`${base}${CHAT_PATH}`, { method: 'GET' })).status).toBe(405)
    // Free per route: the route takes one call a minute across all callers.
    expect((await fetch(`${base}/status`)).status).toBe(200)
    expect((await fetch(`${base}/status`)).status).toBe(429)
    // Free per address: the address's free burst (2) is spent by the two calls above.
    expect((await fetch(`${base}/health-of-upstream`)).status).toBe(429)
    // A paid route with a payment header that cannot be read is a refusal, not a challenge.
    expect((await fetch(`${base}${CHAT_PATH}`, chatRequest({ 'payment-signature': 'not-a-header' }))).status).not.toBe(200)

    expect(h.logs.filter((line) => line.event === 'unpaid_traffic')).toEqual([])
    await h.stop()
    const traces = h.logs.filter((line) => line.event === 'unpaid_traffic')
    h = undefined
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({
      challenges: { lookup: 1 },
      unknown_route: 1,
      method_not_allowed: 1,
      rate_limited: { unpaid_per_address: 1, free_per_route: 1, free_per_address: 1 },
    })
    const text = JSON.stringify(traces[0])
    expect(text).not.toContain('127.0.0.1')
    expect(text).not.toContain('SECRET-PATH')
    expect(text).not.toContain('secret-query')
    expect(text).not.toContain('not-a-header')
  })

  it('writes a window\'s line when the window closes, without waiting for the proxy to stop', async () => {
    h = await startHarness({ overrides: { unpaidTraceWindowMs: 50 } })
    expect((await fetch(`${h.base}/v1/lookup`)).status).toBe(402)
    const deadline = Date.now() + 2_000
    while (!h.logs.some((line) => line.event === 'unpaid_traffic') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(h.logs.filter((line) => line.event === 'unpaid_traffic')).toEqual([
      expect.objectContaining({ challenges: { lookup: 1 } }),
    ])
  })
})
