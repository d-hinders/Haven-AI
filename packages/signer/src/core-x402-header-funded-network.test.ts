import { describe, expect, it } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import { addressFromKey, buildX402ExpectedMessage } from '@haven_ai/sdk/edge'
import { buildFundingLegUserOp } from '@haven_ai/sdk/test-support'
import { createEdgeSigner } from './core.js'
import { createToolHandlers, type ToolPayload, type ToolSuccess } from './tools.js'

// #5205: a merchant can offer Base and Base Sepolia in one 402. The header
// was built from the FIRST standard entry whatever network the funding leg
// was on, and the binding check then refused ("x402 network does not match
// the funded intent.") — after the funding leg, on the decomposed path. The
// signer now selects the entry on the funded intent's network.

const TEST_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const BINDING_KEY = '0x59c6995e998f97a5a0044966f094538797afad9453b9c9d87f1977948421179d'

const BASE_ENTRY = {
  scheme: 'exact',
  network: 'eip155:8453',
  amount: '3000',
  asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  payTo: '0x00000000000000000000000000000000000000A1',
  maxTimeoutSeconds: 60,
  extra: { name: 'USD Coin', version: '2' },
}
const SEPOLIA_ENTRY = {
  scheme: 'exact',
  network: 'eip155:84532',
  amount: '2000',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  payTo: '0x00000000000000000000000000000000000000b2',
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
}

function challenge(accepts: unknown[]) {
  return { x402Version: 2, resource: { url: 'https://merchant.test/paid', description: 'paid data' }, accepts }
}

function ok<T = unknown>(payload: ToolPayload): ToolSuccess<T> {
  if (!payload.success) throw new Error(`expected success, got failure: ${payload.message}`)
  return payload as ToolSuccess<T>
}

async function signFundingLeg(funded: typeof BASE_ENTRY, chainId: number) {
  const funding = buildFundingLegUserOp({
    delegate: addressFromKey(TEST_KEY) as `0x${string}`,
    asset: funded.asset as `0x${string}`,
    amount: funded.amount,
    chainId,
  })
  const expected = {
    payment_id: 'pay_x402_5205',
    payload_hash: funding.payloadHash as string,
    resource_url: 'https://merchant.test/paid',
    merchant_to: funded.payTo,
    amount: funded.amount,
    asset: funded.asset,
    network: funded.network,
    expires_at: '2099-01-01T00:00:00.000Z',
    typed_data_hash: funding.digest,
  }
  const message = buildX402ExpectedMessage({
    paymentId: expected.payment_id, payloadHash: expected.payload_hash, resourceUrl: expected.resource_url,
    merchantTo: expected.merchant_to, amount: expected.amount, asset: expected.asset, network: expected.network,
    expiresAt: expected.expires_at, typedDataHash: expected.typed_data_hash,
  })
  const account = privateKeyToAccount(BINDING_KEY)
  const handlers = createToolHandlers(
    createEdgeSigner(TEST_KEY, { x402BindingSigner: account.address }),
  )
  const signed = ok<{ x402_binding: string }>(
    await handlers.haven_sign({
      payload_hash: expected.payload_hash,
      typed_data: funding.typedData,
      x402_expected: {
        ...expected,
        auth: { version: 2 as const, message, signature: await account.signMessage({ message }), signer: account.address },
      },
    }),
  )
  return { handlers, binding: signed.data.x402_binding }
}

function decodeHeader(header: string): { accepted?: { network?: string; payTo?: string; amount?: string }; payload: { authorization: { to: string; value: string } } } {
  return JSON.parse(Buffer.from(header, 'base64').toString('utf8'))
}

describe('#5205 the merchant header is built for the entry on the funded network', () => {
  it('mainnet listed first, funding leg on Base Sepolia: builds the Sepolia header instead of refusing', async () => {
    const { handlers, binding } = await signFundingLeg(SEPOLIA_ENTRY, 84532)
    const answer = await handlers.haven_x402_sign_header({
      payment_required: challenge([BASE_ENTRY, SEPOLIA_ENTRY]),
      x402_binding: binding,
    })
    expect(answer.success ? 'header built' : answer.message).toBe('header built')
    const result = ok<{ payment_header: string }>(answer)
    const decoded = decodeHeader(result.data.payment_header)
    expect(decoded.accepted?.network).toBe('eip155:84532')
    expect(decoded.payload.authorization.to.toLowerCase()).toBe(SEPOLIA_ENTRY.payTo.toLowerCase())
    expect(decoded.payload.authorization.value).toBe('2000')
  })

  it('the mirror: Sepolia listed first, funding leg on Base: builds the Base header', async () => {
    const { handlers, binding } = await signFundingLeg(BASE_ENTRY, 8453)
    const result = ok<{ payment_header: string }>(
      await handlers.haven_x402_sign_header({
        payment_required: challenge([SEPOLIA_ENTRY, BASE_ENTRY]),
        x402_binding: binding,
      }),
    )
    const decoded = decodeHeader(result.data.payment_header)
    expect(decoded.accepted?.network).toBe('eip155:8453')
    expect(decoded.payload.authorization.value).toBe('3000')
  })

  it('no entry on the funded network: still refuses with the network mismatch', async () => {
    const { handlers, binding } = await signFundingLeg(SEPOLIA_ENTRY, 84532)
    const refused = await handlers.haven_x402_sign_header({
      payment_required: challenge([BASE_ENTRY]),
      x402_binding: binding,
    })
    if (refused.success) throw new Error('expected a failure payload')
    expect(refused.message).toMatch(/does not match the funded intent/)
  })

  it('a challenge with no accepts array is refused cleanly, not thrown', async () => {
    const { handlers, binding } = await signFundingLeg(SEPOLIA_ENTRY, 84532)
    const refused = await handlers.haven_x402_sign_header({
      payment_required: { x402Version: 2, resource: { url: 'https://merchant.test/paid' } },
      x402_binding: binding,
    })
    if (refused.success) throw new Error('expected a failure payload')
    expect(refused.message).toMatch(/No compatible payment option/)
  })
})
