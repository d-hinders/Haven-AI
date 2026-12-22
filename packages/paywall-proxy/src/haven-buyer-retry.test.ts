/**
 * #5199 step 2: Haven's buyer presents a settled payment again, against a real
 * proxy.
 *
 * The retry is `retrySettledCall` from the SDK, the code Haven's own paid
 * request runs. Here it runs against this package's proxy, started by the
 * harness: a real store, the real proof check, the real forward. What is
 * proven is the one thing the SDK's own tests cannot prove: that the proxy
 * ACCEPTS the proof the SDK composes, and serves the call once more without a
 * second settlement.
 *
 * How it reaches a loopback proxy without weakening the https rule: the SDK
 * refuses to sign a proof for a URL that is not https, and nothing here turns
 * that off. The proxy is started with `PUBLIC_BASE_URL` set to an https origin,
 * as a deployed one is, so its challenge names that origin. The proof is
 * composed for the https URL; only the bytes travel to 127.0.0.1, through the
 * `send` the test passes. A test below asks the SDK to sign for the loopback
 * URL itself, and it refuses.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { decodePaymentResponseHeader } from '@x402/core/http'
import { MAX_SETTLED_CALL_RETRIES, merchantCallFailedAfterSettlementFor, retrySettledCall } from '@haven_ai/sdk'
import { newBuyer, startHarness, type Buyer, type Harness, type ProductFixture } from './test-harness.js'

const PUBLIC = 'https://merchant.test'
const ITEM: ProductFixture = { id: 'item', route: 'GET /v1/items/{id}', price: '30000', description: 'One item.' }
const PATH = '/v1/items/1'
const CHAIN_ID = 84532

let h: Harness
afterEach(async () => {
  await h?.stop()
})

/** Pay against an upstream that fails, and classify the proxy's answer the way the SDK's paid request does. */
async function payAndFail(buyer: Buyer, path = PATH) {
  const paid = await buyer.pay(h, path, { method: 'GET' })
  const res = await fetch(`${h.base}${path}`, { headers: { 'payment-signature': paid.header } })
  expect(res.status).toBe(200)
  const receipt = decodePaymentResponseHeader(res.headers.get('payment-response')!) as { transaction: string }
  const body = (await res.json()) as Record<string, any>
  const answer = merchantCallFailedAfterSettlementFor(res.status, body, receipt.transaction)
  expect(answer).toMatchObject({ code: 'upstream_failed_after_settlement', forwardsLeft: 2 })
  return { header: paid.header, first: { answer: answer!, body } }
}

/** The SDK's retry, with the proof bound to the public https URL and the bytes sent to the harness. */
function retry(buyer: Buyer, paid: Awaited<ReturnType<typeof payAndFail>>, over: { url?: string; sendPath?: string } = {}) {
  const sent: string[] = []
  const result = retrySettledCall({
    url: over.url ?? `${PUBLIC}${PATH}`,
    chainId: CHAIN_ID,
    address: buyer.address,
    signMessage: (message) => buyer.signMessage(message),
    first: paid.first,
    send: (signInWithX) => {
      sent.push(signInWithX)
      return fetch(`${h.base}${over.sendPath ?? PATH}`, { headers: { 'payment-signature': paid.header, 'sign-in-with-x': signInWithX } })
    },
    sleep: async () => undefined,
  })
  return { result, sent }
}

describe('#5199: Haven\'s buyer retries a settled payment whose call failed, against the proxy', () => {
  it('the proxy accepts the proof the SDK composes and serves the call once more: one settlement, one delivered call', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { PUBLIC_BASE_URL: PUBLIC } })
    const buyer = newBuyer()
    const paid = await payAndFail(buyer)
    expect(h.upstream.seen).toHaveLength(1)

    h.upstream.behaviour.status = 200
    const { result, sent } = retry(buyer, paid)
    const outcome = await result
    expect(outcome).toMatchObject({ outcome: 'delivered', retries: 1 })
    expect(sent).toHaveLength(1)
    if (outcome.outcome !== 'delivered') return
    expect(outcome.response.status).toBe(200)
    expect(outcome.response.headers.get('payment-response')).not.toBeNull()
    // The call was forwarded once more, on the same path, and the payment settled once.
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.upstream.seen[1]!.url).toBe(PATH)
    expect(h.facilitator.settleCalls).toBe(1)

    // The payment bought its one call: presenting it again is answered as delivered.
    const again = await fetch(`${h.base}${PATH}`, { headers: { 'payment-signature': paid.header } })
    expect(((await again.json()) as { error: string }).error).toBe('payment_already_delivered')
    expect(h.upstream.seen).toHaveLength(2)
  })

  it('stops at its own cap of two retries while the upstream keeps failing, and never settles again', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { PUBLIC_BASE_URL: PUBLIC } })
    const buyer = newBuyer()
    const paid = await payAndFail(buyer)

    const { result, sent } = retry(buyer, paid)
    const outcome = await result
    expect(MAX_SETTLED_CALL_RETRIES).toBe(2)
    expect(outcome.outcome).toBe('not_delivered')
    expect(outcome.retries).toBe(2)
    expect(sent).toHaveLength(2)
    // The first forward and the two retries: the proxy's three forwards, all failed.
    expect(h.upstream.seen).toHaveLength(3)
    expect(h.facilitator.settleCalls).toBe(1)
    // The proxy now says the payment is exhausted, and a further retry would be told so.
    const after = await fetch(`${h.base}${PATH}`, { headers: { 'payment-signature': paid.header } })
    expect(((await after.json()) as { error: string }).error).toBe('payment_exhausted')
  })

  it('a first answer of payment_exhausted is not retried at all', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { PUBLIC_BASE_URL: PUBLIC } })
    const buyer = newBuyer()
    const paid = await payAndFail(buyer)
    await (await retry(buyer, paid).result)
    const res = await fetch(`${h.base}${PATH}`, { headers: { 'payment-signature': paid.header } })
    const body = (await res.json()) as Record<string, any>
    const receipt = decodePaymentResponseHeader(res.headers.get('payment-response')!) as { transaction: string }
    const answer = merchantCallFailedAfterSettlementFor(res.status, body, receipt.transaction)
    expect(answer?.code).toBe('payment_exhausted')
    const seen = h.upstream.seen.length
    const { result, sent } = retry(buyer, { header: paid.header, first: { answer: answer!, body } })
    expect(await result).toMatchObject({ outcome: 'not_delivered', stop: 'merchant_stopped', code: 'payment_exhausted', retries: 0 })
    expect(sent).toEqual([])
    expect(h.upstream.seen).toHaveLength(seen)
  })

  it('signs nothing for a URL that is not https: a proxy that names its own loopback address gets no proof', async () => {
    // No PUBLIC_BASE_URL: the proxy's challenge names http://127.0.0.1, and the
    // retry is asked to sign for that same URL. Domain and URI agree with it, so
    // the https rule is the only thing that can refuse.
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const paid = await payAndFail(buyer)
    expect(String(paid.first.body.sign_in_with_x.info.uri)).toBe(`${h.base}${PATH}`)
    h.upstream.behaviour.status = 200
    const { result, sent } = retry(buyer, paid, { url: `${h.base}${PATH}` })
    const outcome = await result
    expect(outcome).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused', retries: 0 })
    expect(outcome.outcome === 'not_delivered' && outcome.detail).toContain('https')
    expect(sent).toEqual([])
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('asked to retry on another path of the same host, the SDK signs nothing: the challenge names the path that was paid', async () => {
    // The unattended path signs only a challenge whose uri is exactly the URL
    // it paid. The proxy's challenge names the paid path, so a caller that
    // points the retry elsewhere gets no proof and sends nothing.
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { PUBLIC_BASE_URL: PUBLIC } })
    const buyer = newBuyer()
    const paid = await payAndFail(buyer)
    h.upstream.behaviour.status = 200
    const { result, sent } = retry(buyer, paid, { url: `${PUBLIC}/v1/items/2`, sendPath: '/v1/items/2' })
    expect(await result).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused', retries: 0 })
    expect(sent).toEqual([])
    expect(h.upstream.seen).toHaveLength(1)
    expect(h.facilitator.settleCalls).toBe(1)
    // The payment still has both forwards left for its own path.
    const own = await retry(buyer, paid).result
    expect(own).toMatchObject({ outcome: 'delivered' })
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.upstream.seen[1]!.url).toBe(PATH)
  })

  it('a hand-made proof for another path is stopped by the proxy, which binds the payment to its path', async () => {
    // What the SDK will not do, done by hand with the harness's own signer: the
    // proxy asks for a proof for that path, and given one says the payment
    // belongs elsewhere. Nothing is forwarded and no forward is used.
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { PUBLIC_BASE_URL: PUBLIC } })
    const buyer = newBuyer()
    const paid = await payAndFail(buyer)
    h.upstream.behaviour.status = 200
    const other = `${PUBLIC}/v1/items/2`
    const asked = await fetch(`${h.base}/v1/items/2`, { headers: { 'payment-signature': paid.header } })
    const askedBody = (await asked.json()) as Record<string, any>
    expect(askedBody.error).toBe('payment_retry_needs_proof')
    const proof = await buyer.signIn(askedBody.sign_in_with_x, other)
    const refused = await fetch(`${h.base}/v1/items/2`, { headers: { 'payment-signature': paid.header, 'sign-in-with-x': proof } })
    expect(((await refused.json()) as { error: string }).error).toBe('payment_bound_to_other_path')
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('a proof from a key that is not the payer\'s gets payment_retry_needs_proof, which is retried with the new challenge and then capped', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { PUBLIC_BASE_URL: PUBLIC } })
    const buyer = newBuyer()
    const stranger = newBuyer()
    const paid = await payAndFail(buyer)
    h.upstream.behaviour.status = 200
    // The stranger holds the payment header and the answer, and signs with its own key.
    const { result, sent } = retry({ ...buyer, address: stranger.address, signMessage: stranger.signMessage }, paid)
    const outcome = await result
    expect(outcome).toMatchObject({ outcome: 'not_delivered', stop: 'retry_cap_reached', code: 'payment_retry_needs_proof', retries: 2 })
    expect(sent).toHaveLength(2)
    // Nothing was forwarded for the stranger, and no forward was used.
    expect(h.upstream.seen).toHaveLength(1)
    // The payer's own retry still delivers.
    const fresh = await fetch(`${h.base}${PATH}`, { headers: { 'payment-signature': paid.header } })
    const body = (await fresh.json()) as Record<string, any>
    const receipt = decodePaymentResponseHeader(fresh.headers.get('payment-response')!) as { transaction: string }
    const answer = merchantCallFailedAfterSettlementFor(fresh.status, body, receipt.transaction)
    expect(answer?.code).toBe('payment_retry_needs_proof')
    expect(await retry(buyer, { header: paid.header, first: { answer: answer!, body } }).result).toMatchObject({ outcome: 'delivered' })
    expect(h.upstream.seen).toHaveLength(2)
  })
})
