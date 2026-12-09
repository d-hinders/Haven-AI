/**
 * #5183: a forwarded paid call carries the payment's own reference to the
 * merchant's API (docs/architecture/12-merchant-kit.md §7). Each test is named
 * for the acceptance criterion it proves.
 */
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { UpstreamConfig } from './config.js'
import { PAYMENT_HEADERS, STRIPPED_REQUEST_HEADERS, buildUpstreamHeaders, type PaymentHeaders } from './forward.js'
import type { SiwxChallenge } from './siwx.js'
import { openSqliteConsumedPaymentStore } from './sqlite-store.js'
import { PLAIN_PRODUCT, UPSTREAM_KEY, newBuyer, startHarness, type Harness } from './test-harness.js'

let h: Harness
afterEach(async () => {
  await h?.stop()
})

const TX = `0x${'2'.repeat(64)}`
/** The shape `newMerchantReference` produces: `sale_` and 26 Crockford characters. */
const REFERENCE = /^sale_[0-9A-Z]{26}$/
const PAYMENT: PaymentHeaders = {
  reference: 'sale_00000000000000000000000000',
  transaction: TX,
  product: PLAIN_PRODUCT.id,
  network: 'eip155:84532',
}
const upstream = (auth: 'key' | 'none' = 'key'): UpstreamConfig => ({
  baseUrl: new URL('https://api.example.com'),
  apiKey: UPSTREAM_KEY,
  authHeader: 'Authorization',
  authScheme: 'Bearer',
  auth,
})

/** The five names a caller must not be able to set: the four the proxy sets, and the payer it never does. */
const CALLER_NAMES = [...Object.values(PAYMENT_HEADERS), 'Payment-Payer']

describe('the strip list', () => {
  it('names the four payment headers and Payment-Payer', () => {
    for (const name of CALLER_NAMES) expect(STRIPPED_REQUEST_HEADERS.has(name.toLowerCase())).toBe(true)
  })

  it('forwards none of the five where the proxy sets nothing: a caller cannot name a payment or a payer', () => {
    const headers = buildUpstreamHeaders(
      {
        'payment-reference': 'caller-reference',
        'payment-transaction': 'caller-transaction',
        'payment-product': 'caller-product',
        'payment-network': 'caller-network',
        'payment-payer': '0xcaller',
        'x-keep': 'kept',
      },
      upstream(),
    )
    for (const name of CALLER_NAMES) expect(headers.get(name)).toBeNull()
    expect(headers.get('x-keep')).toBe('kept')
  })

  it("replaces a caller's value under each of the four names with the proxy's, and never sets Payment-Payer", () => {
    const headers = buildUpstreamHeaders(
      {
        'payment-reference': 'caller-reference',
        'payment-transaction': 'caller-transaction',
        'payment-product': 'caller-product',
        'payment-network': 'caller-network',
        'payment-payer': '0xcaller',
      },
      upstream(),
      PAYMENT,
    )
    expect(headers.get(PAYMENT_HEADERS.reference)).toBe(PAYMENT.reference)
    expect(headers.get(PAYMENT_HEADERS.transaction)).toBe(PAYMENT.transaction)
    expect(headers.get(PAYMENT_HEADERS.product)).toBe(PAYMENT.product)
    expect(headers.get(PAYMENT_HEADERS.network)).toBe(PAYMENT.network)
    expect(headers.get('Payment-Payer')).toBeNull()
  })
})

describe('a forwarded paid call', () => {
  it('carries the payment reference, the settlement hash, the product id and the network, and no payer', async () => {
    h = await startHarness({ products: [PLAIN_PRODUCT] })
    h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const res = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
    expect(res.status).toBe(200)

    const seen = h.upstream.seen[0]!
    expect(seen.headers['payment-reference']).toMatch(REFERENCE)
    expect(seen.headers['payment-transaction']).toBe(TX)
    expect(seen.headers['payment-product']).toBe(PLAIN_PRODUCT.id)
    expect(seen.headers['payment-network']).toBe('eip155:84532')
    expect(seen.headers['payment-payer']).toBeUndefined()
    expect(JSON.stringify(seen.headers)).not.toContain(buyer.address.toLowerCase())
  })

  it("replaces a caller's value under each of the four names, and never carries Payment-Payer", async () => {
    h = await startHarness({ products: [PLAIN_PRODUCT] })
    h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const res = await fetch(`${h.base}/v1/lookup`, {
      headers: {
        'payment-signature': paid.header,
        'payment-reference': 'caller-reference',
        'payment-transaction': 'caller-transaction',
        'payment-product': 'caller-product',
        'payment-network': 'caller-network',
        'payment-payer': '0xcaller',
      },
    })
    expect(res.status).toBe(200)

    const seen = h.upstream.seen[0]!
    expect(seen.headers['payment-reference']).toMatch(REFERENCE)
    expect(seen.headers['payment-transaction']).toBe(TX)
    expect(seen.headers['payment-product']).toBe(PLAIN_PRODUCT.id)
    expect(seen.headers['payment-network']).toBe('eip155:84532')
    expect(seen.headers['payment-payer']).toBeUndefined()
    expect(JSON.stringify(seen.headers)).not.toContain('caller-')
  })

  it('sends the same reference on a second forward, after a restart and on a SIGN-IN-WITH-X proof, and it is the record\'s own', async () => {
    h = await startHarness({ products: [PLAIN_PRODUCT], upstream: { status: 503 } })
    h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const failed = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
    expect(failed.status).toBe(200)
    const body = (await failed.json()) as { error: string; sign_in_with_x: SiwxChallenge }
    expect(body.error).toBe('upstream_failed_after_settlement')

    const first = h.upstream.seen[0]!.headers['payment-reference']
    expect(first).toMatch(REFERENCE)
    // The reference is never disclosed to the buyer: not in the failure answer.
    expect(JSON.stringify(body)).not.toContain(first)

    // A restart, then the same payment presented again with its proof. The
    // restart binds the proxy to a new port, so the challenge's origin is
    // re-pointed at it; the nonce, which is what the proxy checks against the
    // record, is unchanged.
    await h.restart()
    h.upstream.behaviour.status = 200
    const resource = `${h.base}/v1/lookup`
    const origin = new URL(resource)
    const challenge: SiwxChallenge = {
      ...body.sign_in_with_x,
      info: { ...body.sign_in_with_x.info, domain: origin.host, uri: `${origin.origin}${origin.pathname}` },
    }
    const proof = await buyer.signIn(challenge, resource)
    const again = await fetch(resource, { headers: { 'payment-signature': paid.header, 'sign-in-with-x': proof } })
    expect(again.status).toBe(200)
    expect(h.upstream.seen).toHaveLength(2)
    expect(h.upstream.seen[1]!.headers['payment-reference']).toBe(first)
    expect(h.upstream.seen[1]!.headers['payment-transaction']).toBe(TX)

    // The header carries the reference the store reserved for the payment, not a fresh one.
    await h.proxy.close()
    const store = openSqliteConsumedPaymentStore(h.env.PAYMENTS_DB!, { takeoverAfterMs: 1 })
    try {
      const record = await store.findByTxHash(TX)
      expect(record?.merchantReference).toBe(first)
    } finally {
      store.close()
    }
  })

  it("carries the chain on the payment's own record, not the proxy's configuration", async () => {
    // The configured chain and the recorded chain are the same on every other
    // test, so only a record rewritten to a different chain can tell the two
    // apart. The store holds the file exclusively, so the proxy stops first.
    const RECORDED = 'eip155:8453'
    h = await startHarness({ products: [PLAIN_PRODUCT], upstream: { status: 503 } })
    h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const failed = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
    expect(failed.status).toBe(200)
    const body = (await failed.json()) as { error: string; sign_in_with_x: SiwxChallenge }
    expect(body.error).toBe('upstream_failed_after_settlement')
    expect(h.upstream.seen[0]!.headers['payment-network']).toBe('eip155:84532')

    await h.proxy.close()
    const db = new DatabaseSync(h.env.PAYMENTS_DB!)
    try {
      db.prepare('UPDATE payments SET chain = ? WHERE lower(tx_hash) = lower(?)').run(RECORDED, TX)
    } finally {
      db.close()
    }

    await h.restart()
    h.upstream.behaviour.status = 200
    const resource = `${h.base}/v1/lookup`
    const origin = new URL(resource)
    const challenge: SiwxChallenge = {
      ...body.sign_in_with_x,
      info: { ...body.sign_in_with_x.info, domain: origin.host, uri: `${origin.origin}${origin.pathname}` },
    }
    const proof = await buyer.signIn(challenge, resource)
    const again = await fetch(resource, { headers: { 'payment-signature': paid.header, 'sign-in-with-x': proof } })
    expect(again.status).toBe(200)

    const seen = h.upstream.seen[1]!
    expect(seen.headers['payment-network']).toBe(RECORDED)
    expect(seen.headers['payment-network']).not.toBe('eip155:84532')
  })

  it('is never disclosed to the buyer, paid or unpaid', async () => {
    h = await startHarness({ products: [PLAIN_PRODUCT] })
    h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })

    // Unpaid: the challenge.
    const unpaid = await fetch(`${h.base}/v1/lookup`)
    expect(unpaid.status).toBe(402)
    const unpaidText = await unpaid.text()

    // Paid: the delivered answer, its headers and the receipt.
    const res = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
    expect(res.status).toBe(200)
    const paidText = await res.text()
    const reference = h.upstream.seen[0]!.headers['payment-reference']!
    expect(reference).toMatch(REFERENCE)

    expect(unpaidText).not.toContain(reference)
    expect(paidText).not.toContain(reference)
    expect(JSON.stringify([...res.headers])).not.toContain(reference)
  })

  it('reaches the product\'s own upstream only, a named upstream included', async () => {
    h = await startHarness({
      products: [{ ...PLAIN_PRODUCT, upstream: 'second' }],
      second: { name: 'second', key: 'second-upstream-key' },
    })
    h.facilitator.settleResult = { success: true, transaction: TX, network: 'eip155:84532' }
    const buyer = newBuyer()
    const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
    const res = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
    expect(res.status).toBe(200)

    expect(h.upstream.seen).toHaveLength(0)
    const seen = h.second!.seen[0]!
    expect(seen.headers['payment-reference']).toMatch(REFERENCE)
    expect(seen.headers['payment-transaction']).toBe(TX)
    expect(seen.headers['payment-product']).toBe(PLAIN_PRODUCT.id)
    expect(seen.headers['payment-network']).toBe('eip155:84532')
  })
})

describe('a free route', () => {
  it('forwards none of the five names a caller sends', async () => {
    h = await startHarness({ freeRoutes: [{ route: 'GET /status' }] })
    const res = await fetch(`${h.base}/status`, {
      headers: {
        'payment-reference': 'caller-reference',
        'payment-transaction': 'caller-transaction',
        'payment-product': 'caller-product',
        'payment-network': 'caller-network',
        'payment-payer': '0xcaller',
        'x-keep': 'kept',
      },
    })
    expect(res.status).toBe(200)
    const seen = h.upstream.seen[0]!
    for (const name of CALLER_NAMES) expect(seen.headers[name.toLowerCase()]).toBeUndefined()
    expect(seen.headers['x-keep']).toBe('kept')
  })
})
