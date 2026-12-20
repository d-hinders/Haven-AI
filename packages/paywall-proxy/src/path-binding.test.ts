/**
 * #5197: a settled payment is forwarded only on the path it was first
 * presented on.
 *
 * Before this, a payment whose forward had failed could be presented again,
 * with the payer's proof, on any other path of the same product, and the proxy
 * forwarded it there. The path is now written by the reservation, as the URL
 * parser gives it, not percent-decoded and without the query string, and a forward with a proof on another path is
 * refused under its own error name: nothing is forwarded, no forward is used,
 * the product's check is not called, and the answer does not name the path the
 * payment is bound to.
 *
 * A payment recorded before the path was kept has none, and is forwarded on
 * any path of its product, as it was then (owner decision 2 on the issue).
 */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { newBuyer, startHarness, type Buyer, type Harness, type ProductFixture, type UpstreamBehaviour } from './test-harness.js'
import type { SiwxChallenge } from './siwx.js'

const ITEM: ProductFixture = { id: 'item', route: 'GET /v1/items/{id}', price: '30000', description: 'One item.' }
const TX = `0x${'ab'.repeat(32)}`

interface Refusal {
  error: string
  message: string
  sign_in_with_x: SiwxChallenge
  retry: { forwards_left: number }
  payment: { tx_hash: string }
}

let h: Harness
afterEach(async () => {
  await h?.stop()
})

/** The payer's proof for `path`, signed over the nonce of the challenge an earlier answer carried. */
function proofFor(buyer: Buyer, challenge: SiwxChallenge, path: string): Promise<string> {
  const resource = new URL(`${h.base}${path}`)
  const uri = `${resource.origin}${resource.pathname}`
  return buyer.signIn({ ...challenge, info: { ...challenge.info, domain: resource.host, uri } }, uri)
}

function get(path: string, headers: Record<string, string>): Promise<Response> {
  return fetch(`${h.base}${path}`, { headers })
}

/** Pay on `path` against an upstream that fails, so the payment is `failed` and can be presented again. */
async function payAndFail(buyer: Buyer, path: string): Promise<{ header: string; failure: Refusal }> {
  const paid = await buyer.pay(h, path, { method: 'GET' })
  const failed = await get(path, { 'payment-signature': paid.header })
  expect(failed.status).toBe(200)
  const failure = (await failed.json()) as Refusal
  expect(failure.error).toBe('upstream_failed_after_settlement')
  expect(failure.retry.forwards_left).toBe(2)
  return { header: paid.header, failure }
}

describe('#5197: a settled payment is bound to the path it was first presented on', () => {
  it('refuses a forward with a proof on another path: nothing forwarded, no forward used, the first path not named', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/first-1')
    expect(h.upstream.seen).toHaveLength(1)

    h.upstream.behaviour.status = 200
    const proof = await proofFor(buyer, failure.sign_in_with_x, '/v1/items/second-2')
    const res = await get('/v1/items/second-2', { 'payment-signature': header, 'sign-in-with-x': proof })
    expect(res.status).toBe(200)
    const text = await res.text()
    const body = JSON.parse(text) as Refusal
    expect(body.error).toBe('payment_bound_to_other_path')
    // Nothing reached the upstream, and the payment still has both forwards.
    expect(h.upstream.seen).toHaveLength(1)
    expect(body.retry.forwards_left).toBe(2)
    expect((await h.proxy.store.get(storeKey(buyer, header)))?.forwardCount).toBe(1)
    // The answer carries what a retry needs, and nowhere the path the payment is bound to.
    expect(body.payment.tx_hash).toMatch(/^0x/)
    expect(body.sign_in_with_x.info.uri).toBe(`${h.base}/v1/items/second-2`)
    expect(text).not.toContain('first-1')
    expect(h.facilitator.settleCalls).toBe(1)
    // The log names the payment, and neither path.
    const line = h.logs.find((entry) => entry.event === 'payment_path_refused')
    expect(line).toMatchObject({ key: storeKey(buyer, header), product_id: ITEM.id })
    expect(JSON.stringify(line)).not.toContain('/v1/items')
  })

  it.each([
    ['a path that only extends the recorded one', '/v1/items/1', '/v1/items/12'],
    ['a path the recorded one extends', '/v1/items/12', '/v1/items/1'],
    ['the same path in another case', '/v1/items/abc', '/v1/items/ABC'],
  ])('the comparison is exact: %s is another path', async (_name, first, other) => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, first)
    h.upstream.behaviour.status = 200
    const res = await get(other, {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, other),
    })
    expect(((await res.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('under BASE_PATH the recorded path is the one after it: the own path forwards and another is refused', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 }, env: { BASE_PATH: '/api' } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/api/v1/items/1')
    expect((await h.proxy.store.get(storeKey(buyer, header)))?.firstPath).toBe('/v1/items/1')
    h.upstream.behaviour.status = 200

    const other = await get('/api/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/api/v1/items/2'),
    })
    expect(((await other.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    const own = await get('/api/v1/items/1', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/api/v1/items/1'),
    })
    expect(own.status).toBe(200)
    expect(own.headers.get('payment-response')).not.toBeNull()
    expect(h.upstream.seen).toHaveLength(2)
  })

  it('a stale forwarding record taken over with a proof is bound too', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/1')
    const key = storeKey(buyer, header)

    // What a proxy that died mid-forward leaves: `forwarding`, started long ago.
    await h.proxy.close()
    const db = new DatabaseSync(join(h.dir, 'payments.sqlite'))
    const stale = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
    expect(Number(db.prepare("UPDATE payments SET state = 'forwarding', forwarding_started_at = ? WHERE key = ?").run(stale, key).changes)).toBe(1)
    db.close()
    await h.restart()
    h.upstream.behaviour.status = 200

    const other = await get('/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/2'),
    })
    expect(((await other.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    expect(await h.proxy.store.get(key)).toMatchObject({ state: 'forwarding', forwardCount: 1 })
    expect(h.upstream.seen).toHaveLength(1)

    const own = await get('/v1/items/1', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/1'),
    })
    expect(own.status).toBe(200)
    expect(await h.proxy.store.get(key)).toMatchObject({ state: 'delivered', forwardCount: 2, firstPath: '/v1/items/1' })
    expect(h.upstream.seen[1]!.url).toBe('/v1/items/1')
  })

  it('does not retire the proof nonce it refuses: the same payment then forwards on its own path', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/1')
    h.upstream.behaviour.status = 200

    const wrong = await get('/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/2'),
    })
    const refusal = (await wrong.json()) as Refusal
    expect(refusal.error).toBe('payment_bound_to_other_path')
    expect(refusal.sign_in_with_x.info.nonce).toBe(failure.sign_in_with_x.info.nonce)

    // A proof over the nonce the first failure handed back, for the first path.
    const right = await get('/v1/items/1', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/1'),
    })
    expect(right.status).toBe(200)
    expect(right.headers.get('payment-response')).not.toBeNull()
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.upstream.seen[1]!.url).toBe('/v1/items/1')
    expect(h.facilitator.settleCalls).toBe(1)

    // The forward counted toward delivery, and the log lines carry the concrete path.
    const third = await get('/v1/items/1', { 'payment-signature': header })
    expect(((await third.json()) as Refusal).error).toBe('payment_already_delivered')
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.logs.find((line) => line.event === 'payment_settled')).toMatchObject({ path: '/v1/items/1' })
    expect(h.logs.find((line) => line.event === 'payment_delivered')).toMatchObject({ path: '/v1/items/1' })
  })

  it('answers a request with no proof the same on every path, so only the payer learns the path differs', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header } = await payAndFail(buyer, '/v1/items/1')

    const own = (await (await get('/v1/items/1', { 'payment-signature': header })).json()) as Refusal
    const other = (await (await get('/v1/items/2', { 'payment-signature': header })).json()) as Refusal
    expect(own.error).toBe('payment_retry_needs_proof')
    expect(other.error).toBe('payment_retry_needs_proof')
    expect(other.message).toBe(own.message)

    // A proof signed by someone who is not the payer gets that answer too, on the other path.
    const stranger = newBuyer()
    const forged = await get('/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(stranger, other.sign_in_with_x, '/v1/items/2'),
    })
    expect(((await forged.json()) as Refusal).error).toBe('payment_retry_needs_proof')
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('compares the path without the query string: the same path with another query forwards', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/items/1?view=full', { method: 'GET' })
    const failed = await get('/v1/items/1?view=full', { 'payment-signature': paid.header })
    const failure = (await failed.json()) as Refusal
    expect(failure.error).toBe('upstream_failed_after_settlement')
    expect((await h.proxy.store.get(storeKey(buyer, paid.header)))?.firstPath).toBe('/v1/items/1')

    h.upstream.behaviour.status = 200
    const again = await get('/v1/items/1?view=short', {
      'payment-signature': paid.header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/1'),
    })
    expect(again.status).toBe(200)
    expect(again.headers.get('payment-response')).not.toBeNull()
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.upstream.seen[1]!.url).toBe('/v1/items/1?view=short')
  })

  it('does not percent-decode the path: another spelling of the same value is another path', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/a%62c')
    expect((await h.proxy.store.get(storeKey(buyer, header)))?.firstPath).toBe('/v1/items/a%62c')

    h.upstream.behaviour.status = 200
    const res = await get('/v1/items/abc', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/abc'),
    })
    expect(((await res.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('binds to the path of the request that reserved the payment, when a later request on another path records the settlement', async () => {
    h = await startHarness({ products: [ITEM] })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/items/1', { method: 'GET' })
    const auth = paid.payload.payload.authorization as { from: `0x${string}`; nonce: `0x${string}` }
    h.facilitator.settleResult = new Error('timeout')
    const first = await get('/v1/items/1', { 'payment-signature': paid.header })
    expect(first.status).toBe(503)
    expect(((await first.json()) as Refusal).error).toBe('settlement_unknown')

    // The settle landed after all. The request that finds it arrives on another path.
    h.chain.markUsed(auth.from, auth.nonce)
    h.chain.outcome = { kind: 'settled', txHash: TX as `0x${string}` }
    const found = await get('/v1/items/2', { 'payment-signature': paid.header })
    const asked = (await found.json()) as Refusal
    expect(asked.error).toBe('payment_retry_needs_proof')
    const record = await h.proxy.store.get(storeKey(buyer, paid.header))
    expect(record).toMatchObject({ state: 'settled', firstPath: '/v1/items/1' })

    const other = await get('/v1/items/2', {
      'payment-signature': paid.header,
      'sign-in-with-x': await proofFor(buyer, asked.sign_in_with_x, '/v1/items/2'),
    })
    expect(((await other.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    expect(h.upstream.seen).toHaveLength(0)

    const own = await get('/v1/items/1', {
      'payment-signature': paid.header,
      'sign-in-with-x': await proofFor(buyer, asked.sign_in_with_x, '/v1/items/1'),
    })
    expect(own.status).toBe(200)
    expect(h.upstream.seen).toHaveLength(1)
    expect(h.upstream.seen[0]!.url).toBe('/v1/items/1')
  })

  it('does not call the product check for a forward it refuses for its path', async () => {
    const SELL: Partial<UpstreamBehaviour> = { status: 200, body: 'sell' }
    const CHECKED: ProductFixture = { ...ITEM, sell_check: 'GET /v1/items/{id}/check' }
    h = await startHarness({
      products: [CHECKED],
      upstream: { status: 503 },
      upstreamRoutes: { '/v1/items/1/check': SELL, '/v1/items/2/check': SELL },
    })
    const checks = (): number => h.upstream.seen.filter((seen) => seen.url.endsWith('/check')).length
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/1')
    const before = checks()
    expect(before).toBeGreaterThan(0)

    const res = await get('/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/2'),
    })
    expect(((await res.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    expect(checks()).toBe(before)
  })

  it('a payment recorded before the path was kept forwards on another path, as it did then', async () => {
    h = await startHarness({ products: [ITEM], upstream: { status: 503 } })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/1')
    const key = storeKey(buyer, header)

    // Make the record what an earlier image left: the same row, with no path.
    // The store holds its file exclusively, so the proxy is stopped around the edit.
    await h.proxy.close()
    const db = new DatabaseSync(join(h.dir, 'payments.sqlite'))
    expect(Number(db.prepare('UPDATE payments SET first_path = NULL WHERE key = ?').run(key).changes)).toBe(1)
    db.close()
    await h.restart()
    expect((await h.proxy.store.get(key))?.firstPath).toBeUndefined()

    h.upstream.behaviour.status = 200
    const res = await get('/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/2'),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('payment-response')).not.toBeNull()
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.upstream.seen[1]!.url).toBe('/v1/items/2')
  })

  it('"first" is first to this store: a payment the store does not know is reserved on the path its payload names, and bound to it', async () => {
    h = await startHarness({ products: [ITEM] })
    const buyer = newBuyer()
    // Signed for a challenge fetched on /v1/items/1. The store has never seen it
    // (a store restored from a backup taken before the payment); the chain has.
    const paid = await buyer.pay(h, '/v1/items/1', { method: 'GET' })
    const auth = paid.payload.payload.authorization as { from: `0x${string}`; nonce: `0x${string}` }
    const key = storeKey(buyer, paid.header)
    h.chain.markUsed(auth.from, auth.nonce)
    h.chain.outcome = { kind: 'settled', txHash: TX as `0x${string}` }

    // An older check, not this change: a payment the store does not know is
    // refused on a path other than the one its payload names, before anything
    // is reserved. So the reservation, and with it the path, is made on that path.
    const elsewhere = await get('/v1/items/2', { 'payment-signature': paid.header })
    expect(elsewhere.status).toBe(402)
    expect(await elsewhere.json()).toMatchObject({ error: 'payment_mismatch', field: 'resource.url' })
    expect(await h.proxy.store.get(key)).toBeNull()

    const found = await get('/v1/items/1', { 'payment-signature': paid.header })
    const asked = (await found.json()) as Refusal
    expect(asked.error).toBe('payment_retry_needs_proof')
    expect(await h.proxy.store.get(key)).toMatchObject({ state: 'settled', firstPath: '/v1/items/1' })
    expect(h.facilitator.settleCalls).toBe(0)

    const other = await get('/v1/items/2', {
      'payment-signature': paid.header,
      'sign-in-with-x': await proofFor(buyer, asked.sign_in_with_x, '/v1/items/2'),
    })
    expect(((await other.json()) as Refusal).error).toBe('payment_bound_to_other_path')
    expect(h.upstream.seen).toHaveLength(0)
  })

  it('a payment recorded before the path was kept is still checked for the path it arrives on', async () => {
    const CHECKED: ProductFixture = { ...ITEM, sell_check: 'GET /v1/items/{id}/check' }
    h = await startHarness({
      products: [CHECKED],
      upstream: { status: 503 },
      upstreamRoutes: { '/v1/items/1/check': { status: 200, body: 'sell' }, '/v1/items/2/check': { status: 404 } },
    })
    const buyer = newBuyer()
    const { header, failure } = await payAndFail(buyer, '/v1/items/1')
    await h.proxy.close()
    const db = new DatabaseSync(join(h.dir, 'payments.sqlite'))
    db.prepare('UPDATE payments SET first_path = NULL WHERE key = ?').run(storeKey(buyer, header))
    db.close()
    await h.restart()
    h.upstream.behaviour.status = 200
    const checksFor2 = (): number => h.upstream.seen.filter((seen) => seen.url === '/v1/items/2/check').length
    expect(checksFor2()).toBe(0)

    // No path is recorded, so the path does not refuse it; the check for the path it arrived on does.
    const res = await get('/v1/items/2', {
      'payment-signature': header,
      'sign-in-with-x': await proofFor(buyer, failure.sign_in_with_x, '/v1/items/2'),
    })
    const body = (await res.json()) as Refusal & { code: string }
    expect(body.error).toBe('sell_check_refused')
    expect(body.code).toBe('not_found')
    expect(body.retry.forwards_left).toBe(2)
    expect(checksFor2()).toBe(1)
    expect(h.upstream.seen.filter((seen) => seen.url === '/v1/items/2')).toHaveLength(0)
  })

  it('a delivered payment answers as delivered on every path, as before', async () => {
    h = await startHarness({ products: [ITEM] })
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/items/1', { method: 'GET' })
    expect((await get('/v1/items/1', { 'payment-signature': paid.header })).status).toBe(200)
    const again = await get('/v1/items/2', { 'payment-signature': paid.header })
    expect(((await again.json()) as Refusal).error).toBe('payment_already_delivered')
    expect(h.upstream.seen).toHaveLength(1)
  })
})

function storeKey(buyer: Buyer, header: string): string {
  const payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as {
    payload: { authorization: { from: string; nonce: string } }
  }
  expect(payload.payload.authorization.from.toLowerCase()).toBe(buyer.address.toLowerCase())
  return `eip3009:84532:${payload.payload.authorization.from}:${payload.payload.authorization.nonce}`.toLowerCase()
}
