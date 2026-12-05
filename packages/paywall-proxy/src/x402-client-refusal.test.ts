/**
 * #5131: x402's own v2 EVM client is refused by the kit on the validity
 * window, before any chain read or facilitator call.
 *
 * The client is the public one: `x402Client` from `@x402/core/client` with the
 * exact EVM scheme from `@x402/evm/exact/client`, on the version line the
 * lockfile pins (2.29.0). Its EIP-3009 payload builder signs `validAfter: "0"`
 * and `validBefore: now + maxTimeoutSeconds`, so the signed window is the whole
 * unix epoch — far longer than the 42,600 s the recovery search can cover.
 *
 * The second case takes only the window check out of the way and shows what
 * the same payment does then. Its limit: it shows whether any OTHER check in
 * the kit refuses the payment. Coinbase's facilitator and the recovery search
 * are stand-ins here and are not observed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { x402Client } from '@x402/core/client'
import { encodePaymentSignatureHeader } from '@x402/core/http'
import type { PaymentPayload, PaymentRequired } from '@x402/core/types'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { CHAT_PATH, chatRequest, startHarness, type Harness } from './test-harness.js'

/**
 * The switch the second case flips. It exists only in this test file: the
 * wrapper below is installed by `vi.mock`, never by non-test source.
 */
const state = vi.hoisted(() => ({ bypassWindowCheck: false }))

vi.mock('@haven_ai/merchant-payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@haven_ai/merchant-payments')>()
  return {
    ...actual,
    async verifyCdpAuthorization(params: Parameters<typeof actual.verifyCdpAuthorization>[0]) {
      if (!state.bypassWindowCheck) return actual.verifyCdpAuthorization(params)
      try {
        return await actual.verifyCdpAuthorization(params)
      } catch (err) {
        // Only the window refusal is out of the way. Every other refusal the
        // real function makes still propagates.
        if (!(err instanceof actual.PaymentError) || !err.message.includes('validity window is longer than')) throw err
        // Rebuild the return value from the exported checks the real function
        // runs before its last line (`cdp-settlement.ts:76`). Replacing the
        // whole function would switch off the amount, recipient and signature
        // checks too and prove nothing.
        const { authorization, signature } = actual.parseExactEvmPayload(params.payload.payload)
        const quoted = actual.selectQuotedPaymentOption(params.payload.accepted, params.paymentRequired)
        actual.assertPaymentOptionMatches(
          params.payload.accepted,
          quoted,
          params.merchantAddress,
          params.expectedAmount,
          'eip3009',
          params.asset,
        )
        actual.assertResourceMatches(params.payload, params.paymentRequired)
        const { expired } = await actual.verifyAuthorization(
          authorization,
          signature,
          params.merchantAddress,
          params.expectedAmount,
          params.asset,
          { allowExpired: true },
        )
        return { authorization, signature, quoted, expired }
      }
    },
  }
})

let h: Harness
afterEach(async () => {
  state.bypassWindowCheck = false
  await h?.stop()
})

/** Fetch the kit's challenge, then build a payment for it with x402's own client. */
async function payWithX402Client(
  harness: Harness,
  path: string,
  init: RequestInit,
): Promise<{ header: string; payload: PaymentPayload; challenge: PaymentRequired }> {
  const unpaid = await fetch(`${harness.base}${path}`, init)
  expect(unpaid.status).toBe(402)
  const challenge = (await unpaid.json()) as PaymentRequired
  const account = privateKeyToAccount(generatePrivateKey())
  const client = new x402Client()
  registerExactEvmScheme(client, { signer: account })
  const payload = await client.createPaymentPayload(challenge)
  return { header: encodePaymentSignatureHeader(payload), payload, challenge }
}

describe("#5131: x402's v2 EVM client against the kit", () => {
  it('is refused on the validity window, with the field, the limit and the fix, before any verify, settle or chain call', async () => {
    h = await startHarness()
    const paid = await payWithX402Client(h, CHAT_PATH, chatRequest())

    // What the client signed: the window is the whole unix epoch.
    const authorization = paid.payload.payload.authorization as { validAfter: string; validBefore: string }
    expect(authorization.validAfter).toBe('0')
    expect(Number(authorization.validBefore) - Number(authorization.validAfter)).toBeGreaterThan(42_600)

    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(res.status).toBe(402)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.error).toBe('payment_invalid')
    expect(body.message).toBe(
      'Payment authorization validity window is longer than 42600 s (validBefore - validAfter); ' +
        'sign it with a validAfter close to now.',
    )
    // #4989's shape, carried through `handler.ts`'s refusal body.
    expect(body.field).toBe('payload.authorization.validAfter')
    expect(body.expected).toBe(42_600)
    expect(body.next).toBe(
      'Sign the authorization with a validAfter close to now, so validBefore - validAfter is at most 42600 s.',
    )

    // Refused before any chain read or facilitator call, and nothing forwarded.
    expect(h.facilitator.verifyCalls).toBe(0)
    expect(h.facilitator.settleCalls).toBe(0)
    expect(h.chain.reads).toBe(0)
    expect(h.chain.searches).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
  })

  it('is accepted once only the window check is out of the way: no other check in the kit refuses it', async () => {
    h = await startHarness()
    const paid = await payWithX402Client(h, CHAT_PATH, chatRequest())

    state.bypassWindowCheck = true
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': paid.header }))
    expect(res.status).toBe(200)
    expect(h.facilitator.verifyCalls).toBe(1)
    expect(h.facilitator.settleCalls).toBe(1)
    expect(h.upstream.seen).toHaveLength(1)
  })
})
