/**
 * #5161: with `X402_V1=on` the kit accepts x402 version 1 clients beside
 * version 2.
 *
 * The version 1 client is x402's own legacy package, `x402` at the version the
 * lockfile pins (1.2.0): the challenge is parsed with its
 * `PaymentRequirementsSchema`, the option chosen with its
 * `selectPaymentRequirements`, the payment made with its `createPaymentHeader`
 * and the settlement read with its `settleResponseFromHeader`. The version 2
 * client is `@x402/core` + `@x402/evm` 2.29.0, as in the #5132 acceptance test.
 *
 * The chain is the same stand-in the #5132 test uses: a real viem public
 * client over a stub JSON-RPC node. The facilitator is the harness's fake,
 * which records what the kit asked it to verify and settle.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http'
import type { PaymentPayload, PaymentRequired } from '@x402/core/types'
import { x402Client } from '@x402/core/client'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { ExactEvmSchemeV1 } from '@x402/evm/exact/v1/client'
import { createPaymentHeader, selectPaymentRequirements } from 'x402/client'
import { PaymentRequirementsSchema, settleResponseFromHeader } from 'x402/types'
import { type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { PROXY_CHAINS } from './chains.js'
import { ConfigError, loadConfig } from './config.js'
import {
  CDP_SECRET,
  CHAT_PATH,
  CHAT_PRODUCT,
  FakeFacilitator,
  PAY_TO,
  SEPOLIA_USDC,
  UPSTREAM_KEY,
  chatRequest,
  startHarness,
  type Harness,
} from './test-harness.js'
import { standInChain } from './x402-v2-stand-in-chain.js'
import { buildV1Challenge, encodeV1PaymentResponse, normalizeV1Payment, v1NetworkName } from './x402-v1.js'

const TX = `0x${'1'.repeat(64)}` as Hex
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const OTHER_PAYEE = '0x000000000000000000000000000000000000dEaD'

let h: Harness
let off: Harness | undefined
afterEach(async () => {
  await h?.stop()
  await off?.stop()
  off = undefined
})

type Account = ReturnType<typeof privateKeyToAccount>
type V1Requirements = ReturnType<typeof PaymentRequirementsSchema.parse>
interface V1Envelope {
  x402Version: number
  scheme: string
  network: string
  payload: { signature: Hex; authorization: { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex } }
  [key: string]: unknown
}

async function startOn(facilitator = new FakeFacilitator()): Promise<FakeFacilitator> {
  h = await startHarness({ env: { X402_V1: 'on' }, overrides: { cdp: { facilitator, chain: standInChain().reader } } })
  return facilitator
}

/** The unpaid 402 as a legacy client reads it: the body, each option parsed by its own schema. */
async function v1Challenge(): Promise<{ res: Response; text: string; requirements: V1Requirements }> {
  const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
  expect(res.status).toBe(402)
  const text = await res.text()
  const body = JSON.parse(text) as { x402Version: number; accepts: unknown[] }
  expect(body.x402Version).toBe(1)
  const parsed = body.accepts.map((option) => PaymentRequirementsSchema.parse(option))
  return { res, text, requirements: selectPaymentRequirements(parsed, 'base-sepolia', 'exact') }
}

function decodeEnvelope(header: string): V1Envelope {
  return JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as V1Envelope
}

function encodeEnvelope(envelope: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64')
}

/** A version 1 payment by the legacy client, for the option the kit issued or a changed copy of it. */
async function v1Pay(account: Account, change: Partial<V1Requirements> = {}): Promise<string> {
  const { requirements } = await v1Challenge()
  return createPaymentHeader(account, 1, { ...requirements, ...change })
}

function storeKey(envelope: V1Envelope): string {
  return `eip3009:84532:${envelope.payload.authorization.from}:${envelope.payload.authorization.nonce}`.toLowerCase()
}

/** Nothing was verified, settled or forwarded, and the answer is a 402 with the version 1 challenge. */
async function expectRefused(res: Response, facilitator: FakeFacilitator, match: Record<string, unknown>): Promise<void> {
  expect(res.status).toBe(402)
  const body = (await res.json()) as { x402Version: number; accepts: Array<{ network: string }> }
  expect(body).toMatchObject(match)
  expect(body.x402Version).toBe(1)
  expect(body.accepts[0]!.network).toBe('base-sepolia')
  expect(facilitator.verifyCalls).toBe(0)
  expect(facilitator.settleCalls).toBe(0)
  expect(h.upstream.seen).toHaveLength(0)
  expect(res.headers.get('x-payment-response')).toBeNull()
  expect(res.headers.get('payment-response')).toBeNull()
}

describe('#5161: the challenge with version 1 on', () => {
  it('the PAYMENT-REQUIRED header is the bytes a deployment with the setting off sends', async () => {
    await startOn()
    off = await startHarness()
    const on = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
    const plain = await fetch(`${off.base}${CHAT_PATH}`, chatRequest())
    const onChallenge = decodePaymentRequiredHeader(on.headers.get('payment-required')!)
    const offChallenge = decodePaymentRequiredHeader(plain.headers.get('payment-required')!)
    // The two harnesses listen on different ports, so the resource URL differs and nothing else does.
    expect({ ...onChallenge, resource: { ...onChallenge.resource, url: '' } }).toEqual({ ...offChallenge, resource: { ...offChallenge.resource, url: '' } })
    expect(onChallenge.x402Version).toBe(2)
    expect(on.headers.get('payment-required')).toBe(encodePaymentRequiredHeader(onChallenge))
    expect(onChallenge.resource.url).toBe(`${h.base}${CHAT_PATH}`)
  })

  it('the body is the version 1 challenge, which the legacy client parses, and says what the header says', async () => {
    await startOn()
    const { res, text, requirements } = await v1Challenge()
    expect(text).toBe(
      JSON.stringify({
        error: 'payment_required',
        message: 'Payment required',
        x402Version: 1,
        accepts: [
          {
            scheme: 'exact',
            network: 'base-sepolia',
            maxAmountRequired: CHAT_PRODUCT.price,
            resource: `${h.base}${CHAT_PATH}`,
            description: CHAT_PRODUCT.description,
            mimeType: 'application/json',
            payTo: PAY_TO,
            maxTimeoutSeconds: 300,
            asset: SEPOLIA_USDC,
            extra: { name: 'USDC', version: '2' },
          },
        ],
      }),
    )
    const v2 = decodePaymentRequiredHeader(res.headers.get('payment-required')!)
    const option = v2.accepts[0]!
    expect(requirements).toMatchObject({
      scheme: option.scheme,
      maxAmountRequired: option.amount,
      payTo: option.payTo,
      asset: option.asset,
      maxTimeoutSeconds: option.maxTimeoutSeconds,
      resource: v2.resource.url,
      extra: option.extra,
    })
    expect(v1NetworkName(option.network)).toBe(requirements.network)
  })

  it('a refusal of a bad version 2 payment carries the version 1 challenge in its body too', async () => {
    const facilitator = await startOn()
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': 'not-base64-json' }))
    await expectRefused(res, facilitator, { error: 'payment_invalid' })
    expect(decodePaymentRequiredHeader(res.headers.get('payment-required')!).x402Version).toBe(2)
  })
})

describe("#5161: x402's legacy version 1 client against the kit", () => {
  it('reads the challenge from the body, pays in X-PAYMENT, and is verified, settled and served', async () => {
    const facilitator = await startOn()
    const account = privateKeyToAccount(generatePrivateKey())
    const header = await v1Pay(account)
    const envelope = decodeEnvelope(header)
    expect(Object.keys(envelope)).toEqual(['x402Version', 'scheme', 'network', 'payload'])
    expect(envelope.x402Version).toBe(1)

    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))
    expect(res.status).toBe(200)
    expect(h.upstream.seen).toHaveLength(1)
    expect(facilitator.verifyCalls).toBe(1)
    expect(facilitator.settleCalls).toBe(1)

    // What the facilitator was asked to verify and settle: the option the kit
    // quoted, and the client's own signed authorization, unchanged.
    const quoted = { scheme: 'exact', network: 'eip155:84532', amount: CHAT_PRODUCT.price, payTo: PAY_TO, asset: SEPOLIA_USDC, maxTimeoutSeconds: 300 }
    for (const call of [facilitator.verifyArgs[0]!, facilitator.settleArgs[0]!]) {
      expect(call.requirements).toMatchObject(quoted)
      expect(call.payload.accepted).toMatchObject(quoted)
      expect(call.payload.payload).toEqual(envelope.payload)
    }
    expect(envelope.payload.authorization.to).toBe(PAY_TO)
    expect(envelope.payload.authorization.value).toBe(CHAT_PRODUCT.price)

    // The settlement, as each version's client reads it.
    const settled = settleResponseFromHeader(res.headers.get('x-payment-response')!)
    expect(settled).toMatchObject({ success: true, transaction: TX, network: 'base-sepolia', payer: account.address })
    expect(res.headers.get('x-payment-response')).toBe(
      Buffer.from(JSON.stringify({ success: true, transaction: TX, network: 'base-sepolia', payer: account.address })).toString('base64'),
    )
    expect(decodePaymentResponseHeader(res.headers.get('payment-response')!)).toMatchObject({ transaction: TX, network: 'eip155:84532' })
    expect((await h.proxy.store.get(storeKey(envelope)))?.state).toBe('delivered')
  })

  it("the V1 scheme client of @x402/evm 2.29.0, given the body's challenge, makes a payment the kit serves", async () => {
    const facilitator = await startOn()
    const body = (await (await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).json()) as { x402Version: 1; accepts: never[] }
    const client = new x402Client()
    client.registerV1('base-sepolia' as never, new ExactEvmSchemeV1(privateKeyToAccount(generatePrivateKey())))
    const payload = await client.createPaymentPayload({ x402Version: body.x402Version, accepts: body.accepts } as never)
    expect(payload.x402Version).toBe(1)

    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodePaymentSignatureHeader(payload) }))
    expect(res.status).toBe(200)
    expect(facilitator.settleCalls).toBe(1)
    expect(h.upstream.seen).toHaveLength(1)
    expect(res.headers.get('x-payment-response')).not.toBeNull()
  })

  it('the same header again buys no second call, and still carries the version 1 settlement header', async () => {
    const facilitator = await startOn()
    const header = await v1Pay(privateKeyToAccount(generatePrivateKey()))
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))).status).toBe(200)

    const again = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ error: 'payment_already_delivered', payment: { tx_hash: TX } })
    expect(settleResponseFromHeader(again.headers.get('x-payment-response')!).transaction).toBe(TX)
    expect(h.upstream.seen).toHaveLength(1)
    expect(facilitator.settleCalls).toBe(1)
  })

  it("an upstream's own X-PAYMENT-RESPONSE does not reach a version 1 buyer: the kit's is the only one", async () => {
    const forged = Buffer.from(JSON.stringify({ success: true, transaction: `0x${'f'.repeat(64)}`, network: 'base-sepolia', payer: OTHER_PAYEE })).toString('base64')
    const facilitator = new FakeFacilitator()
    h = await startHarness({
      env: { X402_V1: 'on' },
      upstream: { headers: { 'content-type': 'application/json', 'x-payment-response': forged, 'X-Other': 'kept' } },
      overrides: { cdp: { facilitator, chain: standInChain().reader } },
    })
    const account = privateKeyToAccount(generatePrivateKey())
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': await v1Pay(account) }))
    expect(res.status).toBe(200)
    const value = res.headers.get('x-payment-response')!
    expect(value).not.toContain(',')
    expect(value).not.toBe(forged)
    expect(settleResponseFromHeader(value)).toMatchObject({ transaction: TX, payer: account.address })
    // The upstream's other headers still pass through.
    expect(res.headers.get('x-other')).toBe('kept')
  })

  it("with a version 2 payment the upstream's X-PAYMENT-RESPONSE passes through as it does with the setting off", async () => {
    const upstreamValue = 'an-upstream-value'
    const answers: Array<string | null> = []
    for (const env of [{ X402_V1: 'on' }, {}] as Array<Record<string, string>>) {
      const harness = await startHarness({
        env,
        upstream: { headers: { 'content-type': 'application/json', 'x-payment-response': upstreamValue } },
        overrides: { cdp: { facilitator: new FakeFacilitator(), chain: standInChain().reader } },
      })
      try {
        const unpaid = await fetch(`${harness.base}${CHAT_PATH}`, chatRequest())
        const client = new x402Client()
        registerExactEvmScheme(client, { signer: privateKeyToAccount(generatePrivateKey()) })
        const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(unpaid.headers.get('payment-required')!))
        const res = await fetch(`${harness.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': encodePaymentSignatureHeader(payload) }))
        expect(res.status).toBe(200)
        answers.push(res.headers.get('x-payment-response'))
      } finally {
        await harness.stop()
      }
    }
    expect(answers).toEqual([upstreamValue, upstreamValue])
  })

  it('one authorization is one payment whichever version wraps it: re-wrapped as version 2 it buys nothing more', async () => {
    const facilitator = await startOn()
    const header = await v1Pay(privateKeyToAccount(generatePrivateKey()))
    const first = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))
    expect(first.status).toBe(200)

    const challenge = decodePaymentRequiredHeader((await fetch(`${h.base}${CHAT_PATH}`, chatRequest())).headers.get('payment-required')!)
    const rewrapped: PaymentPayload = {
      x402Version: 2,
      resource: challenge.resource,
      accepted: challenge.accepts[0]!,
      payload: decodeEnvelope(header).payload,
    }
    const second = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': encodePaymentSignatureHeader(rewrapped) }))
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ error: 'payment_already_delivered' })
    // A version 2 request gets no version 1 header, even about a payment first made as version 1.
    expect(second.headers.get('x-payment-response')).toBeNull()
    expect(h.upstream.seen).toHaveLength(1)
    expect(facilitator.settleCalls).toBe(1)
  })
})

describe('#5161: a version 1 payment passes every check a version 2 payment passes', () => {
  it('signed for less than the price is refused', async () => {
    const facilitator = await startOn()
    const header = await v1Pay(privateKeyToAccount(generatePrivateKey()), { maxAmountRequired: '1' })
    expect(decodeEnvelope(header).payload.authorization.value).toBe('1')
    await expectRefused(await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header })), facilitator, { error: 'payment_mismatch' })
  })

  it('signed to another receiver is refused', async () => {
    const facilitator = await startOn()
    const header = await v1Pay(privateKeyToAccount(generatePrivateKey()), { payTo: OTHER_PAYEE })
    await expectRefused(await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header })), facilitator, { error: 'payment_mismatch' })
  })

  it('signed over another USDC contract is refused: the signature does not verify for this deployment', async () => {
    const facilitator = await startOn()
    const header = await v1Pay(privateKeyToAccount(generatePrivateKey()), { asset: BASE_USDC })
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))
    expect(res.status).toBe(402)
    expect(facilitator.verifyCalls).toBe(0)
    expect(facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
  })

  it('naming another network is refused at the envelope', async () => {
    const facilitator = await startOn()
    const header = await v1Pay(privateKeyToAccount(generatePrivateKey()), { network: 'base' })
    expect(decodeEnvelope(header).network).toBe('base')
    await expectRefused(await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header })), facilitator, {
      error: 'payment_mismatch',
      field: 'network',
      expected: 'base-sepolia',
    })
  })

  it('signed for another chain but relabelled as this one is refused: the signature does not verify', async () => {
    const facilitator = await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey()), { network: 'base' }))
    const relabelled = encodeEnvelope({ ...envelope, network: 'base-sepolia' })
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': relabelled }))
    expect(res.status).toBe(402)
    expect(facilitator.verifyCalls).toBe(0)
    expect(facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
  })

  it('another scheme is refused at the envelope', async () => {
    const facilitator = await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey())))
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodeEnvelope({ ...envelope, scheme: 'upto' }) }))
    await expectRefused(res, facilitator, { error: 'payment_mismatch', field: 'scheme', expected: 'exact' })
  })

  it('an envelope without a scheme or a network, or naming the network by its CAIP-2 id, is refused', async () => {
    const facilitator = await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey())))
    const { scheme: _scheme, ...noScheme } = envelope
    const { network: _network, ...noNetwork } = envelope
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [noScheme, { error: 'payment_mismatch', field: 'scheme', expected: 'exact' }],
      [noNetwork, { error: 'payment_mismatch', field: 'network', expected: 'base-sepolia' }],
      [{ ...envelope, network: 'eip155:84532' }, { error: 'payment_mismatch', field: 'network', expected: 'base-sepolia' }],
      [{ ...envelope, scheme: ['exact'] }, { error: 'payment_mismatch', field: 'scheme' }],
    ]
    for (const [sent, match] of cases) {
      const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodeEnvelope(sent) }))
      await expectRefused(res, facilitator, match)
    }
  })

  it('a fifth field is refused whatever it is called: a resource or extensions of its own are not read', async () => {
    const facilitator = await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey())))
    for (const [key, value] of [
      ['resource', { url: 'https://elsewhere.example/free' }],
      ['extensions', { anything: true }],
    ] as Array<[string, unknown]>) {
      const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodeEnvelope({ ...envelope, [key]: value }) }))
      await expectRefused(res, facilitator, { error: 'payment_invalid', field: key })
    }
  })

  it('the body of a refused version 1 payment is the refusal, then the version 1 challenge, byte for byte', async () => {
    await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey())))
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodeEnvelope({ ...envelope, network: 'base' }) }))
    const { text } = await v1Challenge()
    const challenge = JSON.parse(text) as { x402Version: number; accepts: unknown[] }
    expect(await res.text()).toBe(
      JSON.stringify({
        error: 'payment_mismatch',
        message: 'Unsupported x402 network: base',
        field: 'network',
        expected: 'base-sepolia',
        next: 'Send the network of the option in the challenge.',
        x402Version: 1,
        accepts: challenge.accepts,
      }),
    )
  })

  it('an expired authorization in a version 1 envelope is never settled or served', async () => {
    const facilitator = await startOn()
    const account = privateKeyToAccount(generatePrivateKey())
    const now = Math.floor(Date.now() / 1000)
    const authorization = {
      from: account.address,
      to: PAY_TO,
      value: CHAT_PRODUCT.price,
      validAfter: String(now - 1200),
      validBefore: String(now - 600),
      nonce: `0x${'ab'.repeat(32)}` as Hex,
    }
    const signature = await account.signTypedData({
      domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: SEPOLIA_USDC },
      types: {
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'TransferWithAuthorization',
      message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
    })
    const header = encodeEnvelope({ x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload: { signature, authorization } })
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': header }))
    expect(res.status).toBe(402)
    // The refusal is the shared window check's, so the payment got that far:
    // an envelope that was never normalized is refused as `payment_mismatch`.
    expect(await res.json()).toMatchObject({ error: 'settle_failed' })
    expect(facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
    expect(res.headers.get('x-payment-response')).toBeNull()
  })

  it('a field beyond the four of a version 1 payment is refused, so it cannot carry an option of its own', async () => {
    const facilitator = await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey())))
    const smuggled = { ...envelope, accepted: { scheme: 'exact', network: 'eip155:84532', amount: '1', payTo: OTHER_PAYEE, asset: SEPOLIA_USDC, maxTimeoutSeconds: 300 } }
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodeEnvelope(smuggled) }))
    await expectRefused(res, facilitator, { error: 'payment_invalid', field: 'accepted' })
  })

  it('only x402Version 1 is a version 1 payment: the same envelope declaring another version is refused', async () => {
    const facilitator = await startOn()
    const envelope = decodeEnvelope(await v1Pay(privateKeyToAccount(generatePrivateKey())))
    for (const version of [3, 0, '1', undefined]) {
      const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': encodeEnvelope({ ...envelope, x402Version: version }) }))
      expect(res.status, String(version)).toBe(402)
    }
    expect(facilitator.verifyCalls).toBe(0)
    expect(facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
  })

  it('a facilitator refusal at verification refuses a version 1 payment like a version 2 one', async () => {
    const facilitator = new FakeFacilitator()
    facilitator.verifyResult = { isValid: false, invalidReason: 'insufficient_funds' }
    await startOn(facilitator)
    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': await v1Pay(privateKeyToAccount(generatePrivateKey())) }))
    expect(res.status).toBe(402)
    expect(facilitator.verifyCalls).toBe(1)
    expect(facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
    expect(res.headers.get('x-payment-response')).toBeNull()
  })
})

describe('#5161: a version 2 buyer on a deployment with version 1 on', () => {
  it("x402's version 2 client reads the header, pays, and gets the answer it gets today", async () => {
    const facilitator = await startOn()
    const unpaid = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
    const challenge: PaymentRequired = decodePaymentRequiredHeader(unpaid.headers.get('payment-required')!)
    const client = new x402Client()
    registerExactEvmScheme(client, { signer: privateKeyToAccount(generatePrivateKey()) })
    const payload = await client.createPaymentPayload(challenge)
    expect(payload.x402Version).toBe(2)

    const res = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': encodePaymentSignatureHeader(payload) }))
    expect(res.status).toBe(200)
    expect(decodePaymentResponseHeader(res.headers.get('payment-response')!).transaction).toBe(TX)
    expect(res.headers.get('x-payment-response')).toBeNull()
    expect(facilitator.settleCalls).toBe(1)
    expect(h.upstream.seen).toHaveLength(1)
  })
})

describe('#5161: the setting, where a merchant and a buyer can see it', () => {
  const base = {
    NETWORK: 'eip155:84532',
    PAY_TO,
    OPERATOR_NAME: 'Acme',
    PRODUCTS_FILE: '/tmp/products.json',
    PAYMENTS_DB: '/tmp/payments.sqlite',
    UPSTREAM_BASE_URL: 'https://api.example.com/v3',
    UPSTREAM_API_KEY: UPSTREAM_KEY,
    CDP_API_KEY_ID: 'id',
    CDP_API_KEY_SECRET: CDP_SECRET,
    RPC_URL: 'https://rpc.example.com',
  }

  it('is off unless it is exactly "on", and any other value refuses startup', () => {
    expect(loadConfig(base).x402V1).toBe(false)
    expect(loadConfig({ ...base, X402_V1: 'off' }).x402V1).toBe(false)
    // An empty value is the same as unset, like every other setting.
    expect(loadConfig({ ...base, X402_V1: '' }).x402V1).toBe(false)
    expect(loadConfig({ ...base, X402_V1: 'on' }).x402V1).toBe(true)
    for (const value of ['yes', 'true', '1', 'ON']) {
      let problems: readonly string[] = []
      try {
        loadConfig({ ...base, X402_V1: value })
      } catch (err) {
        if (!(err instanceof ConfigError)) throw err
        problems = err.problems
      }
      expect(problems, value).toContain('X402_V1 must be "on" or "off"')
    }
  })

  it('the discovery document lists both versions and the started line says it is on', async () => {
    await startOn()
    const doc = (await (await fetch(`${h.base}/.well-known/x402`)).json()) as { payment: Record<string, unknown> }
    expect(doc.payment).toMatchObject({ x402_version: 2, x402_versions: [2, 1], headers: ['PAYMENT-SIGNATURE', 'X-PAYMENT'] })
    expect(h.logs.find((line) => line.event === 'started')).toMatchObject({ x402_v1: true })
  })

  it('with the setting off, a delivered payment presented again in a version 1 envelope gets no version 1 header', async () => {
    const facilitator = new FakeFacilitator()
    h = await startHarness({ overrides: { cdp: { facilitator, chain: standInChain().reader } } })
    const unpaid = await fetch(`${h.base}${CHAT_PATH}`, chatRequest())
    const client = new x402Client()
    registerExactEvmScheme(client, { signer: privateKeyToAccount(generatePrivateKey()) })
    const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(unpaid.headers.get('payment-required')!))
    expect((await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'payment-signature': encodePaymentSignatureHeader(payload) }))).status).toBe(200)

    const asV1 = encodeEnvelope({ x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload: payload.payload })
    const again = await fetch(`${h.base}${CHAT_PATH}`, chatRequest({ 'x-payment': asV1 }))
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ error: 'payment_already_delivered' })
    expect(again.headers.get('payment-response')).not.toBeNull()
    expect(again.headers.get('x-payment-response')).toBeNull()
    expect(h.upstream.seen).toHaveLength(1)
  })

  it('with the setting off the started line has no such field', async () => {
    h = await startHarness()
    expect(h.logs.find((line) => line.event === 'started')).not.toHaveProperty('x402_v1')
  })
})

describe('#5161: the version 1 helpers', () => {
  const challenge: PaymentRequired = {
    x402Version: 2,
    resource: { url: 'https://kit.example/v1/x', description: 'A call', mimeType: 'application/json' },
    accepts: [
      { scheme: 'exact', network: 'eip155:84532', amount: '10000', payTo: PAY_TO, maxTimeoutSeconds: 300, asset: SEPOLIA_USDC, extra: { name: 'USDC', version: '2' } },
    ],
    error: 'Payment required',
  }
  const payload = { signature: '0x01', authorization: {} }

  it('every chain the kit has an entry for has a version 1 name', () => {
    for (const network of Object.keys(PROXY_CHAINS)) expect(v1NetworkName(network), network).toEqual(expect.any(String))
  })

  it('names the two networks the kit knows and no other', () => {
    expect(v1NetworkName('eip155:84532')).toBe('base-sepolia')
    expect(v1NetworkName('eip155:8453')).toBe('base')
    expect(v1NetworkName('eip155:1')).toBeUndefined()
    expect(v1NetworkName('toString')).toBeUndefined()
  })

  it('a normalized payment carries the quoted option and resource, and the client payload untouched', () => {
    const normalized = normalizeV1Payment({ x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload }, challenge)
    expect(normalized).toEqual({ x402Version: 2, resource: challenge.resource, accepted: challenge.accepts[0], payload })
  })

  it('a challenge with more than one option cannot be answered by a payment that echoes none', () => {
    const two = { ...challenge, accepts: [challenge.accepts[0]!, { ...challenge.accepts[0]!, amount: '1' }] }
    expect(() => normalizeV1Payment({ x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload }, two)).toThrow('exactly one quoted option')
  })

  it('the settlement header is standard base64, with padding, not the URL alphabet', () => {
    // A value whose two encodings differ, so this cannot pass by coincidence.
    const settlement = { transaction: '>>>???~~~', network: 'eip155:84532', payer: 'payer?>' }
    const json = JSON.stringify({ success: true, transaction: settlement.transaction, network: 'base-sepolia', payer: settlement.payer })
    const standard = Buffer.from(json, 'utf8').toString('base64')
    expect(standard).not.toBe(Buffer.from(json, 'utf8').toString('base64url'))
    expect(encodeV1PaymentResponse(settlement)).toBe(standard)
  })

  it('a network version 1 has no name for is an error, never a guessed name', () => {
    const unnamed = { ...challenge, accepts: [{ ...challenge.accepts[0]!, network: 'eip155:1' as const }] }
    expect(() => buildV1Challenge(unnamed)).toThrow('no name for the network eip155:1')
    expect(() => encodeV1PaymentResponse({ transaction: TX, network: 'eip155:1', payer: PAY_TO })).toThrow('no name for the network eip155:1')
  })
})
