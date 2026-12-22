/**
 * #5132: the merchant kit accepts a payment signed by x402's v2 EVM client,
 * which signs `validAfter: "0"`, by bounding the recovery search from the
 * forward-validity bound the core already enforces.
 *
 * The client is the public one: `x402Client` from `@x402/core/client` with the
 * exact EVM scheme from `@x402/evm/exact/client`, on the version line the
 * lockfile pins (2.29.0). Its EIP-3009 payload builder signs `validAfter: "0"`
 * and `validBefore: now + maxTimeoutSeconds`, so the signed window is the whole
 * unix epoch — far longer than the 42,600 s the demo merchant's search covers.
 *
 * The chain here is a stand-in: a REAL viem public client over a stub JSON-RPC
 * node, so the block range the search asks for is what the node receives, and
 * the completeness rule (`validBefore` at least 300 blocks behind the head) is
 * exercised rather than mocked. The facilitator is the harness's fake.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { decodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http'
import type { PaymentPayload, PaymentRequired } from '@x402/core/types'
import { x402Client } from '@x402/core/client'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  CHAT_PATH,
  chatRequest,
  signInAs,
  startHarness,
  FakeFacilitator,
  type Harness,
} from './test-harness.js'
import { standInChain, type StandInChain } from './x402-v2-stand-in-chain.js'

const TX = `0x${'1'.repeat(64)}` as Hex
let h: Harness
afterEach(async () => {
  await h?.stop()
})

/** Fetch the kit's challenge, then build a payment for it with x402's own client. */
async function payWithX402Client(
  harness: Harness,
  account: ReturnType<typeof privateKeyToAccount>,
): Promise<{ header: string; payload: PaymentPayload; challenge: PaymentRequired }> {
  const unpaid = await fetch(`${harness.base}${CHAT_PATH}`, chatRequest())
  expect(unpaid.status).toBe(402)
  const challenge = (await unpaid.json()) as PaymentRequired
  const client = new x402Client()
  registerExactEvmScheme(client, { signer: account })
  const payload = await client.createPaymentPayload(challenge)
  return { header: encodePaymentSignatureHeader(payload), payload, challenge }
}

type Authorization = { from: Address; nonce: Hex; validAfter: string; validBefore: string }

function authorizationOf(paid: { payload: PaymentPayload }): Authorization {
  return paid.payload.payload.authorization as unknown as Authorization
}

function storeKey(auth: Authorization): string {
  return `eip3009:84532:${auth.from}:${auth.nonce}`.toLowerCase()
}

/** Start the kit with the stand-in chain and a fake facilitator the test can inspect. */
async function startKit(chain: StandInChain, facilitator: FakeFacilitator): Promise<void> {
  h = await startHarness({ overrides: { cdp: { facilitator, chain: chain.reader } } })
}

describe("#5132: x402's v2 EVM client against the kit", () => {
  it('is verified, settled and served: the signed window is the whole epoch and the search is bounded', async () => {
    const chain = standInChain()
    const facilitator = new FakeFacilitator()
    await startKit(chain, facilitator)
    const account = privateKeyToAccount(generatePrivateKey())
    const paid = await payWithX402Client(h, account)
    const auth = authorizationOf(paid)
    expect(auth.validAfter).toBe('0')
    expect(Number(auth.validBefore) - Number(auth.validAfter)).toBeGreaterThan(42_600)

    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(res.status).toBe(200)
    expect(facilitator.verifyCalls).toBe(1)
    expect(facilitator.settleCalls).toBe(1)
    expect(h.upstream.seen).toHaveLength(1)
    expect(decodePaymentResponseHeader(res.headers.get('payment-response')!).transaction).toBe(TX)
  })

  it('a cancelled authorization is 503 settlement_unknown while the search cannot be complete, then 402 and released', async () => {
    const chain = standInChain()
    const facilitator = new FakeFacilitator()
    await startKit(chain, facilitator)
    const account = privateKeyToAccount(generatePrivateKey())
    const paid = await payWithX402Client(h, account)
    const auth = authorizationOf(paid)
    // Cancelled: `authorizationState` says used, and no `AuthorizationUsed` event exists.
    chain.markUsed(auth.from, auth.nonce)

    const first = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(first.status).toBe(503)
    expect((await first.json()).error).toBe('settlement_unknown')
    expect(h.upstream.seen).toHaveLength(0)
    expect((await h.proxy.store.get(storeKey(auth)))?.state).toBe('settlement_unknown')

    // The head moves past `validBefore` + 600 s: the bounded range is now fully searched.
    chain.advance(1_000)
    const second = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(second.status).toBe(402)
    const body = (await second.json()) as { error: string; message: string }
    expect(body.error).toBe('payment_mismatch')
    expect(body.message).toContain('no transfer for it was found in the time this proxy could have settled it')
    expect(h.upstream.seen).toHaveLength(0)
    expect(await h.proxy.store.get(storeKey(auth))).toBeNull()
  })

  it('a nonce spent by a transfer that did not pay this merchant is refused, never served, and released', async () => {
    const chain = standInChain()
    const facilitator = new FakeFacilitator()
    await startKit(chain, facilitator)
    const account = privateKeyToAccount(generatePrivateKey())
    const paid = await payWithX402Client(h, account)
    const auth = authorizationOf(paid)
    // The transfer that spent the nonce landed before the kit could have settled it.
    chain.markUsed(auth.from, auth.nonce)
    chain.addEvent(auth.from, auth.nonce, 2_000n, TX)
    chain.paysElsewhere(auth.from, 10_000n)

    const first = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(first.status).toBe(503)
    expect((await first.json()).error).toBe('settlement_unknown')
    expect(h.upstream.seen).toHaveLength(0)

    chain.advance(1_000)
    const second = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(second.status).toBe(402)
    const body = (await second.json()) as { error: string; message: string }
    expect(body.error).toBe('payment_mismatch')
    // The refusal says what is known: no transfer in the time this proxy could have settled it.
    expect(body.message).toContain('no transfer for it was found in the time this proxy could have settled it')
    expect(body.message).not.toContain('was not used to pay this merchant')
    expect(h.upstream.seen).toHaveLength(0)
    expect(await h.proxy.store.get(storeKey(auth))).toBeNull()
  })

  it('a payment that landed is found after the settle call times out, and served once with the transaction as the reference', async () => {
    const chain = standInChain()
    const facilitator = new FakeFacilitator()
    await startKit(chain, facilitator)
    const account = privateKeyToAccount(generatePrivateKey())
    const paid = await payWithX402Client(h, account)
    const auth = authorizationOf(paid)
    // The settle call is sent, the transfer lands, and the answer is lost.
    facilitator.settleResult = async () => {
      chain.markUsed(auth.from, auth.nonce)
      chain.addEvent(auth.from, auth.nonce, 100n, TX)
      chain.paysMerchant(auth.from, 10_000n)
      throw new Error('timeout')
    }

    // The chain-first read found nothing; the post-timeout read finds the transfer and serves.
    const first = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(first.status).toBe(200)
    expect(decodePaymentResponseHeader(first.headers.get('payment-response')!).transaction).toBe(TX)
    expect(h.upstream.seen).toHaveLength(1)
    expect((await h.proxy.store.get(storeKey(auth)))?.state).toBe('delivered')

    // The same header again buys no second call: the payment is found, once.
    const second = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ error: 'payment_already_delivered', payment: { tx_hash: TX } })
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('a payment found after the kit released the row is recorded settled with the transaction as the reference, and served once with a proof', async () => {
    const chain = standInChain()
    const facilitator = new FakeFacilitator()
    facilitator.settleResult = { success: false, errorReason: 'insufficient_funds', transaction: '', network: 'eip155:84532' }
    await startKit(chain, facilitator)
    const account = privateKeyToAccount(generatePrivateKey())
    const paid = await payWithX402Client(h, account)
    const auth = authorizationOf(paid)

    // The facilitator reports the settle failed; the kit refuses and releases the row.
    const first = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(first.status).toBe(402)
    expect((await first.json()).error).toBe('settle_failed')
    expect(await h.proxy.store.get(storeKey(auth))).toBeNull()

    // The transfer lands after the release.
    chain.markUsed(auth.from, auth.nonce)
    chain.addEvent(auth.from, auth.nonce, 100n, TX)
    chain.paysMerchant(auth.from, 10_000n)
    chain.advance(1_000)

    const second = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(second.status).toBe(200)
    const body = (await second.json()) as { error: string; payment: { tx_hash: string }; sign_in_with_x: Parameters<typeof signInAs>[1] }
    expect(body).toMatchObject({ error: 'payment_retry_needs_proof', payment: { tx_hash: TX } })
    expect((await h.proxy.store.get(storeKey(auth)))?.state).toBe('settled')
    expect(h.upstream.seen).toHaveLength(0)

    const proof = await signInAs(account, body.sign_in_with_x, `${h.base}${CHAT_PATH}`)
    const third = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header, 'sign-in-with-x': proof }))
    expect(third.status).toBe(200)
    expect(h.upstream.seen).toHaveLength(1)
  })
})
