/**
 * #5184: a product can name a check against the merchant's API before the buyer
 * pays. Each test is named for the acceptance criterion it proves.
 *
 * The startup refusals are proved against `parseProductsFile`, which is the
 * same path `startProxy` and `haven-paywall-proxy check` take. The live tests
 * run the proxy in front of the harness's mock upstream, with a per-path answer
 * for the check route so the check and the route it guards can differ.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { callSellCheck, SELL_CHECK_MAX_BYTES } from './forward.js'
import { parseProductsFile, type Product } from './products.js'
import {
  UPSTREAM_KEY,
  newBuyer,
  startHarness,
  type Harness,
  type ProductFixture,
  type UpstreamBehaviour,
} from './test-harness.js'
import type { SiwxChallenge } from './siwx.js'

let h: Harness
afterEach(async () => {
  await h?.stop()
})

/** The problems `parseProductsFile` reports, or `[]` when the file is valid. */
function problems(raw: unknown): string[] {
  try {
    parseProductsFile(raw)
    return []
  } catch (err) {
    return (err as { problems?: string[] }).problems ?? [String(err)]
  }
}

/** A product whose target is a path parameter, with a check on the same upstream. */
const CREDITS: ProductFixture = {
  id: 'credits-small',
  route: 'POST /v1/accounts/{account}/credits/small',
  price: '10000',
  description: 'One top-up of 100 credits on the account named in the path.',
  sell_check: 'GET /v1/accounts/{account}/check',
}

/** The check route's answer for one account. */
const SELL: Partial<UpstreamBehaviour> = { status: 200, body: 'sell' }

/** The check route's path for an account. */
const checkPath = (account: string): string => `/v1/accounts/${account}/check`

/** The sold route's path for an account. */
const soldPath = (account: string): string => `/v1/accounts/${account}/credits/small`

/** A POST to a sold route, with a body and a query string the check must not see. */
function post(base: string, path: string, extra: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extra },
    body: JSON.stringify({ note: 'a body the check must not see' }),
  })
}

/** The check requests the upstream saw, in order. */
function checks(h: Harness): { url: string; headers: Record<string, unknown>; body: string }[] {
  return h.upstream.seen.filter((seen) => seen.method === 'GET' && seen.url.endsWith('/check'))
}

describe('the products file (#5184)', () => {
  it('parses a product\'s sell_check into a GET route with the product\'s own parameters', () => {
    const file = parseProductsFile({ version: 1, products: [CREDITS] })
    const product = file.products[0]!
    expect(product.sellCheck).toEqual({
      route: 'GET /v1/accounts/{account}/check',
      method: 'GET',
      path: '/v1/accounts/{account}/check',
      segments: [{ literal: 'v1' }, { literal: 'accounts' }, { param: 'account' }, { literal: 'check' }],
      paramNames: ['account'],
    })
    // A product that declares none carries no field, so nothing else changes.
    const plain = parseProductsFile({
      version: 1,
      products: [{ id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }],
    })
    expect(plain.products[0]!.sellCheck).toBeUndefined()
  })

  it('refuses a sell_check that is not a GET route, names a parameter the route does not have, or is not a route', () => {
    const withCheck = (sellCheck: unknown, route = CREDITS.route): unknown => ({
      version: 1,
      products: [{ ...CREDITS, route, sell_check: sellCheck }],
    })
    expect(problems(withCheck('POST /v1/accounts/{account}/check'))).toEqual([
      'product "credits-small": "sell_check" must be a GET route, not POST: the proxy sends the check no body, and a check must not have a side effect',
    ])
    expect(problems(withCheck('GET /v1/accounts/{other}/check'))).toEqual([
      'product "credits-small": "sell_check" names the parameter "{other}", which the product\'s route does not have: the check is called with the request\'s path parameters and nothing else, so the route\'s parameters are "account"',
    ])
    expect(problems(withCheck('GET /v1/accounts/{account}/check', 'GET /v1/lookup'))).toEqual([
      'product "credits-small": "sell_check" names the parameter "{account}", which the product\'s route does not have: the check is called with the request\'s path parameters and nothing else, so the route has no parameter',
    ])
    expect(problems(withCheck('nonsense'))).toEqual([
      'product "credits-small": "sell_check" must be "METHOD /path" with a method of GET, POST, PUT, PATCH, DELETE',
    ])
    expect(problems(withCheck('GET /v1/*'))).toEqual([
      'product "credits-small": "sell_check" "GET /v1/*" has a "*": there is no wildcard, so a route is one exact path and "*" would match only itself; list each path, or use a whole-segment parameter written "{name}"',
    ])
    // A check route that names no parameter is fine: it is a fixed path.
    expect(problems(withCheck('GET /v1/health'))).toEqual([])
  })

  it('refuses startup when the check route is also a sold or free route, judged by the proxy\'s own matching', () => {
    // The same route as the product's own.
    expect(
      problems({
        version: 1,
        products: [
          {
            id: 'self',
            route: 'GET /v1/accounts/{account}/check',
            price: '20000',
            description: 'A product on the check route itself.',
            sell_check: 'GET /v1/accounts/{account}/check',
          },
        ],
      }),
    ).toEqual([
      'product "self": "sell_check" route "GET /v1/accounts/{account}/check" is also a route the proxy serves (product "self"): a check route must not be a sold or free route, because the proxy would answer it instead of calling it',
    ])
    // A sold template that can match the check route, with a different parameter name.
    expect(
      problems({
        version: 1,
        products: [
          CREDITS,
          { id: 'other', route: 'GET /v1/accounts/{id}/check', price: '20000', description: 'Another.' },
        ],
      }),
    ).toEqual([
      'product "credits-small": "sell_check" route "GET /v1/accounts/{account}/check" is also a route the proxy serves (product "other"): a check route must not be a sold or free route, because the proxy would answer it instead of calling it',
    ])
    // A free route that can match it.
    expect(
      problems({
        version: 1,
        products: [CREDITS],
        free_routes: [{ route: 'GET /v1/accounts/{account}/check' }],
      }),
    ).toEqual([
      'product "credits-small": "sell_check" route "GET /v1/accounts/{account}/check" is also a route the proxy serves (free route "GET /v1/accounts/{account}/check"): a check route must not be a sold or free route, because the proxy would answer it instead of calling it',
    ])
    // A literal sold route on the check route's exact path.
    expect(
      problems({
        version: 1,
        products: [
          CREDITS,
          { id: 'literal', route: 'GET /v1/accounts/acme/check', price: '20000', description: 'Another.' },
        ],
      }),
    ).toEqual([
      'product "credits-small": "sell_check" route "GET /v1/accounts/{account}/check" is also a route the proxy serves (product "literal"): a check route must not be a sold or free route, because the proxy would answer it instead of calling it',
    ])
    // A route on another method is not the same route.
    expect(
      problems({
        version: 1,
        products: [
          CREDITS,
          { id: 'poster', route: 'POST /v1/accounts/{account}/check', price: '20000', description: 'Another.' },
        ],
      }),
    ).toEqual([])
  })
})

describe('the check call (#5184)', () => {
  it('calls the check with the request\'s path parameters and nothing else, carrying the merchant\'s key', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
    })
    const unpaid = await post(h.base, `${soldPath('acme')}?secret=1`, { 'x-buyer': 'a-header' })
    expect(unpaid.status).toBe(402)

    const [check] = checks(h)
    expect(check).toBeDefined()
    // The path parameters, filled in; no query string, no body.
    expect(check!.url).toBe(checkPath('acme'))
    expect(check!.body).toBe('')
    // The merchant's key, as a forward carries it.
    expect(check!.headers['authorization']).toBe(`Bearer ${UPSTREAM_KEY}`)
    // Nothing the buyer sent: not their header, not their payment header.
    expect(check!.headers['x-buyer']).toBeUndefined()
    expect(check!.headers['payment-signature']).toBeUndefined()
    expect(check!.headers['content-type']).toBeUndefined()
  })

  it('sells only on exactly "sell": any other 200 body refuses, never a sale', async () => {
    h = await startHarness({ products: [CREDITS], upstreamRoutes: { [checkPath('acme')]: SELL } })
    const bodies: { body: string; sells: boolean }[] = [
      { body: 'sell', sells: true },
      // Surrounding whitespace is removed, so a shell's trailing newline is fine.
      { body: ' sell\n', sells: true },
      { body: 'refuse', sells: false },
      { body: 'SELL', sells: false },
      { body: 'sell please', sells: false },
      { body: '', sells: false },
      { body: '{"sell":true}', sells: false },
      { body: 'yes', sells: false },
    ]
    for (const { body, sells } of bodies) {
      h.upstream.routes[checkPath('acme')] = { status: 200, body }
      const answer = await post(h.base, soldPath('acme'))
      if (sells) {
        expect(answer.status, `body ${JSON.stringify(body)}`).toBe(402)
        expect(answer.headers.get('payment-required')).not.toBeNull()
      } else {
        expect(answer.status, `body ${JSON.stringify(body)}`).toBe(400)
        const refused = (await answer.json()) as { error: string; code: string }
        expect(refused.error).toBe('sell_check_refused')
        expect(refused.code).toBe('not_allowed')
        expect(answer.headers.get('payment-required')).toBeNull()
      }
    }
  })

  it('refuses an unpaid request before the challenge, with no challenge and no settlement', async () => {
    h = await startHarness({ products: [CREDITS], upstreamRoutes: { [checkPath('acme')]: { status: 404 } } })
    const answer = await post(h.base, soldPath('acme'))
    expect(answer.status).toBe(400)
    // No challenge: the proxy is not asking for a payment it would refuse.
    expect(answer.headers.get('payment-required')).toBeNull()
    const body = (await answer.json()) as { error: string; code: string; message: string }
    expect(body.error).toBe('sell_check_refused')
    expect(body.code).toBe('not_found')
    expect(body.message).toContain('Nothing was verified, settled or charged')
    // Nothing reached the facilitator, and the sold route was never forwarded.
    expect(h.facilitator.verifyCalls).toBe(0)
    expect(h.facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen.filter((seen) => seen.method === 'POST')).toHaveLength(0)
  })

  it('refuses a payment the proxy has not seen before it is verified', async () => {
    h = await startHarness({ products: [CREDITS], upstreamRoutes: { [checkPath('acme')]: SELL } })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('acme'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    // The target stops existing between the challenge and the payment.
    h.upstream.routes[checkPath('acme')] = { status: 404 }
    const answer = await post(h.base, soldPath('acme'), { 'payment-signature': paid.header })
    expect(answer.status).toBe(400)
    const body = (await answer.json()) as { error: string; code: string }
    expect(body.error).toBe('sell_check_refused')
    expect(body.code).toBe('not_found')
    // The check decided before verify, so nothing was verified and nothing settled.
    expect(h.facilitator.verifyCalls).toBe(0)
    expect(h.facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen.filter((seen) => seen.method === 'POST')).toHaveLength(0)
  })

  it('refuses a settled payment forwarded again, forwards nothing and uses no forward', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('good')]: SELL,
        [checkPath('bad')]: { status: 404 },
        // The first forward fails, so the payment is `failed` and can be presented again.
        [soldPath('good')]: { status: 500 },
      },
    })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('good'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const failed = await post(h.base, soldPath('good'), { 'payment-signature': paid.header })
    expect(failed.status).toBe(200)
    const failure = (await failed.json()) as { error: string; sign_in_with_x: SiwxChallenge; retry: { forwards_left: number } }
    expect(failure.error).toBe('upstream_failed_after_settlement')
    expect(failure.retry.forwards_left).toBe(2)

    // The same payment, on another target of the same product, with its proof.
    // A settled payment is not bound to its path, so the check must run again.
    const resource = `${h.base}${soldPath('bad')}`
    const origin = new URL(resource)
    const challenge: SiwxChallenge = {
      ...failure.sign_in_with_x,
      info: { ...failure.sign_in_with_x.info, domain: origin.host, uri: `${origin.origin}${origin.pathname}` },
    }
    const proof = await buyer.signIn(challenge, resource)
    const refused = await post(h.base, soldPath('bad'), { 'payment-signature': paid.header, 'sign-in-with-x': proof })
    expect(refused.status).toBe(200)
    const body = (await refused.json()) as { error: string; code: string; retry: { forwards_left: number } }
    expect(body.error).toBe('sell_check_refused')
    expect(body.code).toBe('not_found')
    // No forward was used, and nothing reached the upstream for that target.
    expect(body.retry.forwards_left).toBe(2)
    expect(h.upstream.seen.filter((seen) => seen.method === 'POST' && seen.url === soldPath('bad'))).toHaveLength(0)
  })

  it('does not call the check for a settled payment that will not forward', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('good')]: SELL,
        [soldPath('good')]: { status: 500 },
      },
    })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('good'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const failed = await post(h.base, soldPath('good'), { 'payment-signature': paid.header })
    expect(failed.status).toBe(200)
    const before = checks(h).length

    // The same payment with no proof: it cannot forward, so the check is not
    // called. A request that will not forward costs the merchant no check call.
    const noProof = await post(h.base, soldPath('good'), { 'payment-signature': paid.header })
    expect(noProof.status).toBe(200)
    expect(((await noProof.json()) as { error: string }).error).toBe('payment_retry_needs_proof')
    expect(checks(h)).toHaveLength(before)
  })

  it('does not retire the proof it refuses, so a proof for an accepted path still forwards', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('good')]: SELL,
        [checkPath('bad')]: { status: 404 },
        [soldPath('good')]: { status: 500 },
      },
    })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('good'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const failed = await post(h.base, soldPath('good'), { 'payment-signature': paid.header })
    const failure = (await failed.json()) as { sign_in_with_x: SiwxChallenge }

    // Refused on `bad`, with a proof signed for `bad`.
    const badResource = `${h.base}${soldPath('bad')}`
    const badOrigin = new URL(badResource)
    const badChallenge: SiwxChallenge = {
      ...failure.sign_in_with_x,
      info: { ...failure.sign_in_with_x.info, domain: badOrigin.host, uri: `${badOrigin.origin}${badOrigin.pathname}` },
    }
    const badProof = await buyer.signIn(badChallenge, badResource)
    const refused = await post(h.base, soldPath('bad'), { 'payment-signature': paid.header, 'sign-in-with-x': badProof })
    const refusedBody = (await refused.json()) as { error: string; sign_in_with_x: SiwxChallenge }
    expect(refusedBody.error).toBe('sell_check_refused')
    // The refusal hands back the same live nonce: it did not retire it.
    expect(refusedBody.sign_in_with_x.info.nonce).toBe(failure.sign_in_with_x.info.nonce)

    // A proof for `good`, signed over the challenge the first failure handed
    // back, still forwards: the refusal did not retire the nonce.
    const goodResource = `${h.base}${soldPath('good')}`
    const goodOrigin = new URL(goodResource)
    const goodChallenge: SiwxChallenge = {
      ...failure.sign_in_with_x,
      info: { ...failure.sign_in_with_x.info, domain: goodOrigin.host, uri: `${goodOrigin.origin}${goodOrigin.pathname}` },
    }
    const goodProof = await buyer.signIn(goodChallenge, goodResource)
    const forwarded = await post(h.base, soldPath('good'), { 'payment-signature': paid.header, 'sign-in-with-x': goodProof })
    expect(forwarded.status).toBe(200)
    const forwardedBody = (await forwarded.json()) as { error: string; retry: { forwards_left: number } }
    expect(forwardedBody.error).toBe('upstream_failed_after_settlement')
    expect(forwardedBody.retry.forwards_left).toBe(1)
  })

  it('never repeats a value the buyer sent and never carries the upstream\'s own words', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('acme')]: { status: 200, body: 'refuse: account acme is closed for maintenance' },
      },
    })
    const answer = await post(h.base, soldPath('acme'))
    expect(answer.status).toBe(400)
    const text = await answer.text()
    const body = JSON.parse(text) as { error: string; code: string; message: string }
    expect(body.error).toBe('sell_check_refused')
    expect(body.code).toBe('not_allowed')
    // The upstream's own words, and the value the buyer sent, never reach the caller.
    expect(text).not.toContain('closed for maintenance')
    expect(text).not.toContain('acme')
    expect(text).not.toContain('refuse:')
  })

  it('refuses the sale when the check times out or errors', async () => {
    // A check that does not answer within its deadline.
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: { status: 200, body: 'sell', hang: true } },
      overrides: { sellCheckTimeoutMs: 100 },
    })
    const timedOut = await post(h.base, soldPath('acme'))
    expect(timedOut.status).toBe(400)
    expect(((await timedOut.json()) as { code: string }).code).toBe('unavailable')
    expect(h.facilitator.verifyCalls).toBe(0)
    await h.stop()

    // A check that answers an error.
    h = await startHarness({ products: [CREDITS], upstreamRoutes: { [checkPath('acme')]: { status: 500 } } })
    const errored = await post(h.base, soldPath('acme'))
    expect(errored.status).toBe(400)
    expect(((await errored.json()) as { code: string }).code).toBe('unavailable')
    expect(h.facilitator.verifyCalls).toBe(0)
  })

  it('does not serve the check route in the discovery document', async () => {
    h = await startHarness({ products: [CREDITS], upstreamRoutes: { [checkPath('acme')]: SELL } })
    const document = await (await fetch(`${h.base}/.well-known/x402`)).text()
    expect(document).not.toContain('sell_check')
    expect(document).not.toContain('/check')
  })
})

describe('the check\'s bounds (#5184)', () => {
  it('bounds the unpaid allowance per address and answers a rate limit, never unavailable', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      overrides: { limits: { sellCheckPerMinute: 1, sellCheckBurst: 1 } },
    })
    const first = await post(h.base, soldPath('acme'))
    expect(first.status).toBe(402)
    const second = await post(h.base, soldPath('acme'))
    // A rate limit, as a free route over its limit is: "ask again later", never
    // "the merchant cannot answer".
    expect(second.status).toBe(429)
    expect(second.headers.get('retry-after')).not.toBeNull()
    const body = (await second.json()) as { error: string; retry_after_seconds: number }
    expect(body.error).toBe('rate_limited')
    expect(body.retry_after_seconds).toBeGreaterThan(0)
    // The refused request took no check: the upstream saw one.
    expect(checks(h)).toHaveLength(1)
  })

  it('counts one refused unpaid request once in unpaid_traffic, never twice', async () => {
    // A window that never closes on its own: the line is written when the proxy
    // stops, so the whole test's answers land in one line.
    const harness = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      overrides: {
        limits: { sellCheckPerMinute: 1, sellCheckBurst: 1 },
        unpaidTraceWindowMs: 3_600_000,
      },
    })
    try {
      expect((await post(harness.base, soldPath('acme'))).status).toBe(402)
      expect((await post(harness.base, soldPath('acme'))).status).toBe(429)
    } finally {
      await harness.stop()
    }
    const traces = harness.logs.filter((line) => line.event === 'unpaid_traffic')
    expect(traces).toHaveLength(1)
    // One 429, counted once: the merchant's counter is the rate the proxy
    // actually answered, and the README and §12 both document it as that.
    expect(traces[0]).toMatchObject({ rate_limited: { sell_check_per_address: 1 } })
  })

  it('draws a paid request\'s check from its own allowance, counted per payment and never per address', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      // The client address is the header, so the two challenge fetches below can
      // come from addresses of their own and leave the buyer's allowance alone.
      env: { CLIENT_IP_HEADER: 'x-client-ip' },
      // One check per allowance: if the paid allowance were counted per address,
      // the second payment from the buyer's address would be refused.
      overrides: { limits: { sellCheckPerMinute: 1, sellCheckBurst: 1 } },
    })
    const first = newBuyer()
    const second = newBuyer()
    const paidFirst = await first.pay(h, soldPath('acme'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-ip': 'setup-1' },
      body: '{}',
    })
    const paidSecond = await second.pay(h, soldPath('acme'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-ip': 'setup-2' },
      body: '{}',
    })

    // Two paid requests, with different payments, from one address: each gets
    // its own check, because the paid allowance is counted per payment.
    const answeredFirst = await post(h.base, soldPath('acme'), {
      'payment-signature': paidFirst.header,
      'x-client-ip': 'buyer',
    })
    const answeredSecond = await post(h.base, soldPath('acme'), {
      'payment-signature': paidSecond.header,
      'x-client-ip': 'buyer',
    })
    expect(answeredFirst.status).toBe(200)
    expect(answeredSecond.status).toBe(200)
    expect(((await answeredFirst.json()) as { error?: string }).error).toBeUndefined()
    expect(((await answeredSecond.json()) as { error?: string }).error).toBeUndefined()
    expect(h.facilitator.settleCalls).toBe(2)
    // Two unpaid checks (the challenge fetches) and two paid ones.
    expect(checks(h)).toHaveLength(4)
  })

  it('draws a check from its own concurrency limit, so checks in flight cannot stop a paid forward', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        // The unpaid check is slow, so it is in flight while the paid call runs.
        [checkPath('slow')]: { status: 200, body: 'sell', delayMs: 1_500 },
        [checkPath('fast')]: SELL,
      },
      // One check in flight, and one upstream slot: if a check drew from the
      // upstream slots, the paid forward below would find none free.
      overrides: { limits: { sellCheckConcurrency: 1, upstreamConcurrency: 1 } },
    })
    // The payment is taken first, while the unpaid check allowance is free.
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('fast'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })

    const slow = post(h.base, soldPath('slow')).catch(() => undefined)
    // Give the slow check time to reach the upstream and hold its permit.
    await new Promise((resolve) => setTimeout(resolve, 100))

    const answered = await post(h.base, soldPath('fast'), { 'payment-signature': paid.header })
    expect(answered.status).toBe(200)
    const body = (await answered.json()) as { error?: string }
    // Delivered, not `at_capacity_after_settlement`: the paid forward got a slot.
    expect(body.error).toBeUndefined()
    expect(h.upstream.seen.filter((seen) => seen.method === 'POST' && seen.url === soldPath('fast'))).toHaveLength(1)

    // The slow unpaid request still gets its challenge once its check answers.
    const slowAnswer = await slow
    expect(slowAnswer?.status).toBe(402)
  })
})

describe('what a Haven buyer reads (#5198)', () => {
  /**
   * The refusal bodies Haven's buyer tools classify. The fixture is the test
   * input of `packages/sdk`, `packages/mcp-server` and `packages/mcp`; this
   * test is what keeps it equal to what the proxy really answers.
   */
  const fixture = JSON.parse(
    readFileSync(new URL('./__fixtures__/sell-check-refusals.json', import.meta.url), 'utf8'),
  ) as Record<'not_found' | 'not_allowed' | 'unavailable' | 'rate_limited', { status: number; body: Record<string, unknown> }>

  it('answers an unpaid refusal with exactly the status and body in the shared fixture', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('gone')]: { status: 404 },
        [checkPath('barred')]: { status: 200, body: 'refuse' },
        [checkPath('down')]: { status: 500 },
      },
      // Three checks, then the allowance is used up and the fourth is a rate limit.
      overrides: { limits: { sellCheckPerMinute: 3, sellCheckBurst: 3 } },
    })
    for (const [account, code] of [
      ['gone', 'not_found'],
      ['barred', 'not_allowed'],
      ['down', 'unavailable'],
    ] as const) {
      const answer = await post(h.base, soldPath(account))
      expect(answer.status).toBe(fixture[code].status)
      expect(await answer.json()).toEqual(fixture[code].body)
    }
    // The rate limit: the same status, error and message; the wait is the clock's.
    const limited = await post(h.base, soldPath('gone'))
    expect(limited.status).toBe(fixture.rate_limited.status)
    const body = (await limited.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(Object.keys(fixture.rate_limited.body).sort())
    expect({ ...body, retry_after_seconds: 0 }).toEqual({ ...fixture.rate_limited.body, retry_after_seconds: 0 })
  })
})

describe('callSellCheck (#5184)', () => {
  it('refuses with unavailable when the call is aborted, and reads at most SELL_CHECK_MAX_BYTES', async () => {
    const upstream = { baseUrl: new URL('http://127.0.0.1:1'), auth: 'none' as const, authHeader: 'authorization', authScheme: 'Bearer', apiKey: '' }
    const aborted = new AbortController()
    aborted.abort()
    expect(await callSellCheck({ upstream, path: '/check', signal: aborted.signal, fetchImpl: fetch })).toEqual({
      kind: 'refuse',
      code: 'unavailable',
    })

    // An answer over the cap is `unavailable`: the merchant's answer could not be read.
    const big = new Response('sell'.padEnd(SELL_CHECK_MAX_BYTES + 1, ' '), { status: 200 })
    expect(
      await callSellCheck({ upstream, path: '/check', signal: new AbortController().signal, fetchImpl: async () => big }),
    ).toEqual({ kind: 'refuse', code: 'unavailable' })

    // A 3xx is not followed, and is not a sale.
    const redirect = new Response(null, { status: 302, headers: { location: '/elsewhere' } })
    expect(
      await callSellCheck({ upstream, path: '/check', signal: new AbortController().signal, fetchImpl: async () => redirect }),
    ).toEqual({ kind: 'refuse', code: 'unavailable' })
  })
})

/** A product as the proxy holds it, for the type-level assertions above. */
export type SellCheckProduct = Product
