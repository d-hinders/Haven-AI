/**
 * #5215: a payment header nothing has verified counts as unpaid for the
 * pre-payment check (owner decision 2026-12-20).
 *
 * Before this, the check on a payment the store had not seen drew from a
 * per-payment allowance keyed by the payer and nonce the caller wrote, and held
 * the paid gate. A caller with no money got a fresh allowance on every request
 * by changing the nonce. Now such a header is charged against the client
 * address's unpaid check allowance, is counted per address while its check is
 * in flight, and never holds the paid gate. The per-payment
 * allowance is kept for a payment the store already holds.
 *
 * The first three tests are the issue's criteria and fail on the tree before
 * the change (`ddeeb44a1`).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { decodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentSignatureHeader } from '@x402/core/http'
import { x402Client } from '@x402/core/client'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { DEFAULT_LIMITS } from './limits.js'
import { newBuyer, startHarness, type Harness, type ProductFixture, type UpstreamBehaviour } from './test-harness.js'
import type { SiwxChallenge } from './siwx.js'

let h: Harness
afterEach(async () => {
  await h?.stop()
})

const CREDITS: ProductFixture = {
  id: 'credits-small',
  route: 'POST /v1/accounts/{account}/credits/small',
  price: '10000',
  description: 'One top-up of 100 credits on the account named in the path.',
  sell_check: 'GET /v1/accounts/{account}/check',
}
const SELL: Partial<UpstreamBehaviour> = { status: 200, body: 'sell' }
const checkPath = (account: string): string => `/v1/accounts/${account}/check`
const soldPath = (account: string): string => `/v1/accounts/${account}/credits/small`

/** The client address is this header, so a test decides which address each request comes from. */
const ADDRESS_HEADER = { CLIENT_IP_HEADER: 'x-client-ip' }

function post(path: string, address: string, extra: Record<string, string> = {}): Promise<Response> {
  return fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-ip': address, ...extra },
    body: '{}',
  })
}

/** The check calls the upstream saw for one account. */
function checksFor(account: string): number {
  return h.upstream.seen.filter((seen) => seen.method === 'GET' && seen.url === checkPath(account)).length
}

function randomNonce(): string {
  return `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}`
}

/** A header that parses and does not verify: a signed payment with its nonce rewritten. */
function forge(header: string): string {
  const payload = decodePaymentSignatureHeader(header)
  const inner = payload.payload as { authorization: Record<string, string>; signature: string }
  return encodePaymentSignatureHeader({
    ...payload,
    payload: { ...inner, authorization: { ...inner.authorization, nonce: randomNonce() } },
  })
}

/** One signed payment for a path, fetched and signed from an address of its own. */
async function signedPayment(path: string, address: string): Promise<string> {
  const paid = await newBuyer().pay(h, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-ip': address },
    body: '{}',
  })
  return paid.header
}

describe('#5215: a header nothing has verified draws no more checks than an unpaid request', () => {
  it('40 forged headers with different nonces from one address reach the upstream check no more than the unpaid allowance', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      env: ADDRESS_HEADER,
      // No refill worth counting during the test, so the bound is the burst exactly.
      overrides: { limits: { sellCheckPerMinute: 1 }, unpaidTraceWindowMs: 3_600_000 },
    })
    const real = await signedPayment(soldPath('acme'), 'setup')
    // From here the check refuses, so no forged request gets past it to be verified.
    h.upstream.routes[checkPath('acme')] = { status: 404 }
    const before = checksFor('acme')

    const statuses: number[] = []
    for (let i = 0; i < 40; i += 1) {
      statuses.push((await post(soldPath('acme'), 'attacker', { 'payment-signature': forge(real) })).status)
    }

    expect(checksFor('acme') - before).toBe(DEFAULT_LIMITS.sellCheckBurst)
    // The checks that ran refused the sale; every request after the allowance is a rate limit.
    expect(statuses.filter((s) => s === 400)).toHaveLength(DEFAULT_LIMITS.sellCheckBurst)
    expect(statuses.filter((s) => s === 429)).toHaveLength(40 - DEFAULT_LIMITS.sellCheckBurst)
    expect(h.facilitator.verifyCalls).toBe(0)
    expect(h.facilitator.settleCalls).toBe(0)

    // The rate limits are counted where the merchant reads unpaid traffic.
    const logs = h.logs
    await h.stop()
    const traces = logs.filter((line) => line.event === 'unpaid_traffic')
    const limited = traces.reduce((sum, line) => sum + ((line.rate_limited as { sell_check_per_address: number }).sell_check_per_address ?? 0), 0)
    expect(limited).toBe(40 - DEFAULT_LIMITS.sellCheckBurst)
  })

  it('40 payments that verify locally, each from a new key with no funds, are bounded by the same allowance', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      env: ADDRESS_HEADER,
      overrides: { limits: { sellCheckPerMinute: 1 } },
    })
    // An empty account: the signature is valid, and the facilitator refuses at verification.
    h.facilitator.verifyResult = { isValid: false, invalidReason: 'insufficient_funds' }
    const unpaid = await post(soldPath('acme'), 'setup')
    const challenge = decodePaymentRequiredHeader(unpaid.headers.get('payment-required')!)
    const before = checksFor('acme')

    const statuses: number[] = []
    for (let i = 0; i < 40; i += 1) {
      const client = new x402Client()
      registerExactEvmScheme(client, { signer: privateKeyToAccount(generatePrivateKey()) })
      const header = encodePaymentSignatureHeader(await client.createPaymentPayload(challenge))
      statuses.push((await post(soldPath('acme'), 'attacker', { 'payment-signature': header })).status)
    }

    expect(checksFor('acme') - before).toBeLessThanOrEqual(DEFAULT_LIMITS.sellCheckBurst)
    expect(checksFor('acme') - before).toBeGreaterThan(0)
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(40 - DEFAULT_LIMITS.sellCheckBurst)
    expect(h.facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen.filter((seen) => seen.method === 'POST')).toHaveLength(0)
  })

  it('forged-header checks held in flight from one address do not stop the check of a payment from another address', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        // The check does not answer while the test runs.
        [checkPath('slow')]: { status: 200, body: 'sell', delayMs: 1_500 },
        [checkPath('fast')]: SELL,
      },
      env: ADDRESS_HEADER,
      // An allowance larger than the slots across all callers, so what bounds the
      // checks one address holds in flight is its unpaid slots, not its allowance.
      overrides: { limits: { sellCheckBurst: 2 * DEFAULT_LIMITS.sellCheckConcurrency } },
    })
    // Signed for the fast route, so the setup does not wait on the slow check.
    // The forged copies never verify, so which route they were signed for does not matter.
    const real = await signedPayment(soldPath('fast'), 'setup')
    const victim = await signedPayment(soldPath('fast'), 'victim')
    const slowBefore = checksFor('slow')

    // As many forged-header requests as there are check slots across all callers.
    const held = Array.from({ length: DEFAULT_LIMITS.sellCheckConcurrency }, () =>
      post(soldPath('slow'), 'attacker', { 'payment-signature': forge(real) }).catch(() => undefined),
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    // One address holds no more such checks in flight than its per-address count allows.
    expect(checksFor('slow') - slowBefore).toBe(DEFAULT_LIMITS.unpaidConcurrentPerIp)

    const answered = await post(soldPath('fast'), 'victim', { 'payment-signature': victim })
    expect(answered.status).toBe(200)
    expect(((await answered.json()) as { error?: string }).error).toBeUndefined()
    expect(h.facilitator.settleCalls).toBe(1)
    await Promise.all(held)
  })

  it('one address cannot hold every check slot: its unpaid slots are fewer than the slots across all callers', () => {
    // The test above relies on this. If the two limits are ever made equal, one
    // address could hold the gate and this must be thought through again.
    expect(DEFAULT_LIMITS.unpaidConcurrentPerIp).toBeLessThan(DEFAULT_LIMITS.sellCheckConcurrency)
  })

  it('gives the address its slot back when the check ends: more sequential checks than slots all run', async () => {
    const allowance = 2 * DEFAULT_LIMITS.unpaidConcurrentPerIp
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      env: ADDRESS_HEADER,
      overrides: { limits: { sellCheckPerMinute: 1, sellCheckBurst: allowance } },
    })
    const real = await signedPayment(soldPath('acme'), 'setup')
    h.upstream.routes[checkPath('acme')] = { status: 404 }
    const before = checksFor('acme')
    for (let i = 0; i < allowance; i += 1) {
      expect((await post(soldPath('acme'), 'attacker', { 'payment-signature': forge(real) })).status).toBe(400)
    }
    expect(checksFor('acme') - before).toBe(allowance)
  })

  it('never holds the paid gate: forged-header checks in flight do not stop the check of a payment the store holds', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('slow')]: { status: 200, body: 'sell', delayMs: 1_500 },
        [checkPath('good')]: SELL,
        // The forward fails, so the settled payment can be presented again.
        [soldPath('good')]: { status: 500 },
      },
      env: ADDRESS_HEADER,
      // Two check slots per gate, so two forged requests fill the gate they hold.
      overrides: { limits: { sellCheckConcurrency: 2 } },
    })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('good'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-ip': 'buyer' },
      body: '{}',
    })
    const failed = await post(soldPath('good'), 'buyer', { 'payment-signature': paid.header })
    const failure = (await failed.json()) as { error: string; sign_in_with_x: SiwxChallenge }
    expect(failure.error).toBe('upstream_failed_after_settlement')
    const proof = await buyer.signIn(failure.sign_in_with_x, `${h.base}${soldPath('good')}`)

    const slowBefore = checksFor('slow')
    const held = [0, 1].map(() => post(soldPath('slow'), 'attacker', { 'payment-signature': forge(paid.header) }).catch(() => undefined))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(checksFor('slow') - slowBefore).toBe(2)

    // The gate the forged requests hold is full: another unverified header finds no slot.
    const third = await post(soldPath('slow'), 'other', { 'payment-signature': forge(paid.header) })
    expect(third.status).toBe(429)

    // The held payment's check runs all the same, on the paid gate.
    const goodBefore = checksFor('good')
    const again = await post(soldPath('good'), 'buyer', { 'payment-signature': paid.header, 'sign-in-with-x': proof })
    expect(((await again.json()) as { error: string }).error).toBe('upstream_failed_after_settlement')
    expect(checksFor('good') - goodBefore).toBe(1)
    await Promise.all(held)
  })
})

describe('#5215: what is unchanged, and the cost that was accepted', () => {
  it('a second first-time payment from one address shares that address\'s allowance: it is rate-limited before anything is verified', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      env: ADDRESS_HEADER,
      overrides: { limits: { sellCheckPerMinute: 1, sellCheckBurst: 1 } },
    })
    const first = await signedPayment(soldPath('acme'), 'setup-1')
    const second = await signedPayment(soldPath('acme'), 'setup-2')

    const answeredFirst = await post(soldPath('acme'), 'buyer', { 'payment-signature': first })
    expect(answeredFirst.status).toBe(200)
    expect(h.facilitator.settleCalls).toBe(1)

    // The accepted cost: two buyers behind one address share its unpaid allowance.
    const answeredSecond = await post(soldPath('acme'), 'buyer', { 'payment-signature': second })
    expect(answeredSecond.status).toBe(429)
    expect(((await answeredSecond.json()) as { error: string }).error).toBe('rate_limited')
    // Nothing was verified or settled for it: the buyer paid nothing and can try again.
    expect(h.facilitator.verifyCalls).toBe(1)
    expect(h.facilitator.settleCalls).toBe(1)
  })

  it('a payment the store already holds keeps its own allowance: its re-forward is checked when the address has none left', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('good')]: SELL,
        // The forward fails, so the settled payment can be presented again.
        [soldPath('good')]: { status: 500 },
      },
      env: ADDRESS_HEADER,
      overrides: { limits: { sellCheckPerMinute: 1, sellCheckBurst: 1 } },
    })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, soldPath('good'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-ip': 'setup' },
      body: '{}',
    })
    // The first presentation uses the buyer address's one unpaid check.
    const failed = await post(soldPath('good'), 'buyer', { 'payment-signature': paid.header })
    expect(failed.status).toBe(200)
    const failure = (await failed.json()) as { error: string; sign_in_with_x: SiwxChallenge }
    expect(failure.error).toBe('upstream_failed_after_settlement')
    expect(checksFor('good')).toBe(2)

    // The settled payment again, with its proof, from the same address: the
    // check runs on the payment's own allowance, not the address's spent one.
    // (Before #5215 the first presentation spent the payment's own allowance,
    // so with one check per allowance this re-forward was rate-limited.)
    const proof = await buyer.signIn(failure.sign_in_with_x, `${h.base}${soldPath('good')}`)
    const again = await post(soldPath('good'), 'buyer', { 'payment-signature': paid.header, 'sign-in-with-x': proof })
    expect(again.status).toBe(200)
    expect(((await again.json()) as { error: string }).error).toBe('upstream_failed_after_settlement')
    expect(checksFor('good')).toBe(3)
  })

  it('a header nothing has verified does not take one of the address\'s unpaid request slots', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('slow')]: { status: 200, body: 'sell', delayMs: 1_200 },
        [checkPath('fast')]: SELL,
      },
      env: ADDRESS_HEADER,
      // One unpaid request in flight per address.
      overrides: { limits: { unpaidConcurrentPerIp: 1 } },
    })
    const real = await signedPayment(soldPath('fast'), 'setup')
    // The address's one unpaid request slot is held by a slow unpaid request.
    const slow = post(soldPath('slow'), 'buyer').catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 150))
    // A request with a payment header from the same address is still checked:
    // it is not counted with the address's unpaid requests in flight (§7).
    const before = checksFor('fast')
    const answer = await post(soldPath('fast'), 'buyer', { 'payment-signature': forge(real) })
    expect(answer.status).toBe(402)
    expect(checksFor('fast') - before).toBe(1)
    await slow
  })

  it('an unpaid request takes no second slot for its check: with one slot per address it still gets its challenge', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: { [checkPath('acme')]: SELL },
      env: ADDRESS_HEADER,
      overrides: { limits: { unpaidConcurrentPerIp: 1 } },
    })
    expect((await post(soldPath('acme'), 'buyer')).status).toBe(402)
    // And a header nothing has verified, alone, gets its check with that one slot.
    const real = await signedPayment(soldPath('acme'), 'setup')
    h.upstream.routes[checkPath('acme')] = { status: 404 }
    expect((await post(soldPath('acme'), 'buyer', { 'payment-signature': forge(real) })).status).toBe(400)
  })

  it('a first-time payment\'s check is not stopped by plain unpaid checks in flight', async () => {
    h = await startHarness({
      products: [CREDITS],
      upstreamRoutes: {
        [checkPath('slow')]: { status: 200, body: 'sell', delayMs: 1_500 },
        [checkPath('fast')]: SELL,
      },
      env: ADDRESS_HEADER,
      // One unpaid check slot across all callers, held by the slow request below.
      overrides: { limits: { sellCheckConcurrency: 1 } },
    })
    const paid = await signedPayment(soldPath('fast'), 'buyer')
    const slow = post(soldPath('slow'), 'other').catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 150))

    const answered = await post(soldPath('fast'), 'buyer', { 'payment-signature': paid })
    expect(answered.status).toBe(200)
    expect(((await answered.json()) as { error?: string }).error).toBeUndefined()
    await slow
  })
})
