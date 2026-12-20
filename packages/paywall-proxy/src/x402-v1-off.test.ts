/**
 * #5161: x402 version 1 is a deployment setting, off by default. These tests
 * pin what a deployment that does not set it answers. They were written and
 * run green against the tree BEFORE the setting existed, and the setting must
 * not change one of them.
 *
 * The version 1 payment here is made by x402's own legacy client, the `x402`
 * package at the version the lockfile pins (1.2.0): `createPaymentHeader`
 * signs an EIP-3009 authorization and wraps it as
 * `{ x402Version: 1, scheme, network, payload }`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@x402/core/http'
import { createPaymentHeader } from 'x402/client'
import { PaymentRequirementsSchema } from 'x402/types'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  CHAT_PATH,
  CHAT_PRODUCT,
  PAY_TO,
  SEPOLIA_USDC,
  chatRequest,
  newBuyer,
  startHarness,
  type Harness,
} from './test-harness.js'

let h: Harness
afterEach(async () => {
  await h?.stop()
})

/** The version 2 challenge the kit issues for the chat product, as a literal. */
function expectedChallenge(base: string): Record<string, unknown> {
  return {
    x402Version: 2,
    resource: {
      url: `${base}${CHAT_PATH}`,
      description: CHAT_PRODUCT.description,
      mimeType: 'application/json',
    },
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:84532',
        amount: CHAT_PRODUCT.price,
        payTo: PAY_TO,
        maxTimeoutSeconds: 300,
        asset: SEPOLIA_USDC,
        extra: { name: 'USDC', version: '2' },
      },
    ],
    error: 'Payment required',
  }
}

/** A version 1 payment for the chat product, signed by the legacy client. */
export async function legacyV1Header(base: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const requirements = PaymentRequirementsSchema.parse({
    scheme: 'exact',
    network: 'base-sepolia',
    maxAmountRequired: CHAT_PRODUCT.price,
    resource: `${base}${CHAT_PATH}`,
    description: CHAT_PRODUCT.description,
    mimeType: 'application/json',
    payTo: PAY_TO,
    maxTimeoutSeconds: 300,
    asset: SEPOLIA_USDC,
    extra: { name: 'USDC', version: '2' },
    ...overrides,
  })
  return createPaymentHeader(privateKeyToAccount(generatePrivateKey()), 1, requirements)
}

describe('#5161: with the version 1 setting off (the default), the kit answers as before', () => {
  it('an unpaid 402 carries the version 2 challenge in the header and in the body, byte for byte', async () => {
    h = await startHarness()
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
    expect(res.status).toBe(402)
    const challenge = expectedChallenge(h.base)
    // The header is the encoding of the challenge itself.
    expect(res.headers.get('payment-required')).toBe(encodePaymentRequiredHeader(challenge as never))
    expect(decodePaymentRequiredHeader(res.headers.get('payment-required')!)).toEqual(challenge)
    // The body is `error` and `message` first, then the challenge without its own `error`.
    const { error: _error, ...rest } = challenge
    expect(await res.text()).toBe(JSON.stringify({ error: 'payment_required', message: 'Payment required', ...rest }))
    expect(res.headers.get('x-payment-response')).toBeNull()
  })

  it('a version 1 payment is refused before any facilitator call, with the version 2 challenge', async () => {
    h = await startHarness()
    const header = await legacyV1Header(h.base)
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))
    expect(res.status).toBe(402)
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      error: 'payment_mismatch',
      message: 'Payment resource does not match quoted resource: the payment names no resource',
      field: 'resource.url',
      x402Version: 2,
    })
    expect((body.accepts as Array<{ network: string }>)[0].network).toBe('eip155:84532')
    expect(h.facilitator.verifyCalls).toBe(0)
    expect(h.facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
    expect(res.headers.get('x-payment-response')).toBeNull()
  })

  it('a version 2 payment is served with PAYMENT-RESPONSE and no X-PAYMENT-RESPONSE', async () => {
    h = await startHarness()
    const buyer = newBuyer()
    const { header } = await buyer.pay(h, CHAT_PATH, chatRequest())
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': header }))
    expect(res.status).toBe(200)
    expect(res.headers.get('payment-response')).not.toBeNull()
    expect(res.headers.get('x-payment-response')).toBeNull()
  })

  it('the discovery document names version 2 and nothing about version 1', async () => {
    h = await startHarness()
    const doc = (await (await fetch(`${h.base}/.well-known/x402`)).json()) as { payment: Record<string, unknown> }
    expect(doc.payment).toEqual({
      headers: ['PAYMENT-SIGNATURE', 'X-PAYMENT'],
      preferred_header: 'PAYMENT-SIGNATURE',
      x402_version: 2,
      spec: 'https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md',
    })
  })
})
