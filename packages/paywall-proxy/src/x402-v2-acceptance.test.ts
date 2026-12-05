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
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  getAddress,
  pad,
  toEventSelector,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import { baseSepolia } from 'viem/chains'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  CDP_ACCEPTANCE_BOUND_SECONDS,
  createCdpChainReader,
  type CdpChainReader,
  type ChainReadClient,
} from '@haven_ai/merchant-payments'
import {
  CHAT_PATH,
  PAY_TO,
  SEPOLIA_USDC,
  chatRequest,
  signInAs,
  startHarness,
  FakeFacilitator,
  type Harness,
} from './test-harness.js'

const TX = `0x${'1'.repeat(64)}` as Hex
const OTHER = getAddress('0x2222222222222222222222222222222222222222')
const USED_TOPIC = toEventSelector('AuthorizationUsed(address,bytes32)')
const TRANSFER_TOPIC = toEventSelector('Transfer(address,address,uint256)')
const BLOCK_HASH = `0x${'11'.repeat(32)}` as Hex
const AUTHORIZATION_STATE_ABI = [
  {
    type: 'function',
    name: 'authorizationState',
    stateMutability: 'view',
    inputs: [
      { name: 'authorizer', type: 'address' },
      { name: 'nonce', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
] as const

let h: Harness
afterEach(async () => {
  await h?.stop()
})

interface StandInChain {
  reader: CdpChainReader
  /** The authorization's nonce is used on-chain (a payment, a cancellation, or a reuse). */
  markUsed(payer: Address, nonce: Hex): void
  /** An `AuthorizationUsed` event for (payer, nonce) `blocksBack` blocks behind the head. */
  addEvent(payer: Address, nonce: Hex, blocksBack: bigint, tx: Hex): void
  /** The receipt every transaction returns: a transfer of `value` from `payer` to the merchant. */
  paysMerchant(payer: Address, value: bigint): void
  /** The receipt every transaction returns: a transfer of `value` from `payer` to someone else. */
  paysElsewhere(payer: Address, value: bigint): void
  /** Move the head forward by `seconds` (2 s a block), as the chain does while a buyer retries. */
  advance(seconds: number): void
  /** The `eth_getLogs` ranges the node was asked for. */
  ranges: Array<{ fromBlock: bigint; toBlock: bigint }>
}

function topicAddress(address: Address): Hex {
  return pad(address.toLowerCase() as Hex, { size: 32 })
}

function rawLog(fields: { address: Address; topics: Hex[]; data: Hex; block: bigint; tx: Hex }) {
  return {
    address: fields.address,
    topics: fields.topics,
    data: fields.data,
    blockNumber: toHex(fields.block),
    blockHash: BLOCK_HASH,
    transactionHash: fields.tx,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: false,
  }
}

/**
 * A real viem client over a stub node, with the kit's own reader over it. The
 * stub filters `eth_getLogs` by its topics exactly as a node does: a topic slot
 * that is absent matches anything.
 */
function standInChain(): StandInChain {
  const state = {
    latestNumber: 30_000_000n,
    latestTimestamp: BigInt(Math.floor(Date.now() / 1000)),
    used: new Set<string>(),
    events: [] as Array<{ authorizer: Address; nonce: Hex; block: bigint; tx: Hex }>,
    receipt: { status: '0x1' as '0x1' | '0x0', transfers: [] as Array<{ from: Address; to: Address; value: bigint }> },
  }
  const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = []
  const key = (payer: Address, nonce: Hex): string => `${payer.toLowerCase()}:${nonce.toLowerCase()}`

  const transport = custom(
    {
      async request({ method, params }: { method: string; params?: unknown }) {
        const p = (params ?? []) as unknown[]
        switch (method) {
          case 'eth_chainId':
            return toHex(baseSepolia.id)
          case 'eth_getBlockByNumber':
            return {
              number: toHex(state.latestNumber),
              timestamp: toHex(state.latestTimestamp),
              hash: BLOCK_HASH,
              parentHash: BLOCK_HASH,
              transactions: [],
              gasLimit: '0x0',
              gasUsed: '0x0',
              baseFeePerGas: '0x0',
            }
          case 'eth_getLogs': {
            const filter = p[0] as { address: string; topics: Array<string | string[] | null>; fromBlock: Hex; toBlock: Hex }
            const fromBlock = BigInt(filter.fromBlock)
            const toBlock = BigInt(filter.toBlock)
            ranges.push({ fromBlock, toBlock })
            const matches = (slot: string | string[] | null | undefined, value: Hex) =>
              slot == null || (Array.isArray(slot) ? slot.includes(value) : slot === value)
            return state.events
              .filter((event) => event.block >= fromBlock && event.block <= toBlock)
              .map((event) => ({ ...event, topics: [USED_TOPIC, topicAddress(event.authorizer), event.nonce] as Hex[] }))
              .filter((event) => event.topics.every((topic, i) => matches(filter.topics[i], topic)))
              .map((event) => rawLog({ address: SEPOLIA_USDC, topics: event.topics, data: '0x', block: event.block, tx: event.tx }))
          }
          case 'eth_getTransactionReceipt':
            return {
              transactionHash: p[0],
              transactionIndex: '0x0',
              blockHash: BLOCK_HASH,
              blockNumber: toHex(state.latestNumber - 10n),
              from: OTHER,
              to: SEPOLIA_USDC,
              cumulativeGasUsed: '0x0',
              gasUsed: '0x0',
              effectiveGasPrice: '0x0',
              contractAddress: null,
              logsBloom: `0x${'0'.repeat(512)}`,
              type: '0x2',
              status: state.receipt.status,
              logs: state.receipt.transfers.map((t) =>
                rawLog({
                  address: SEPOLIA_USDC,
                  topics: [TRANSFER_TOPIC, topicAddress(t.from), topicAddress(t.to)],
                  data: toHex(t.value, { size: 32 }),
                  block: state.latestNumber - 10n,
                  tx: p[0] as Hex,
                }),
              ),
            }
          case 'eth_call': {
            const call = p[0] as { data: Hex }
            const decoded = decodeFunctionData({ abi: AUTHORIZATION_STATE_ABI, data: call.data })
            const [authorizer, nonce] = decoded.args as [Address, Hex]
            return encodeAbiParameters([{ type: 'bool' }], [state.used.has(key(authorizer, nonce))])
          }
          default:
            throw new Error(`stub node: unexpected ${method}`)
        }
      },
    },
    { retryCount: 0 },
  )
  const client = createPublicClient({ chain: baseSepolia, transport }) as ChainReadClient
  return {
    reader: createCdpChainReader(client, {
      usdcAddress: SEPOLIA_USDC,
      acceptanceBoundSeconds: CDP_ACCEPTANCE_BOUND_SECONDS,
    }),
    markUsed: (payer, nonce) => state.used.add(key(payer, nonce)),
    addEvent: (authorizer, nonce, blocksBack, tx) =>
      state.events.push({ authorizer, nonce, block: state.latestNumber - blocksBack, tx }),
    paysMerchant: (payer, value) => {
      state.receipt = { status: '0x1', transfers: [{ from: payer, to: PAY_TO, value }] }
    },
    paysElsewhere: (payer, value) => {
      state.receipt = { status: '0x1', transfers: [{ from: payer, to: OTHER, value }] }
    },
    advance: (seconds) => {
      state.latestTimestamp += BigInt(seconds)
      state.latestNumber += BigInt(Math.floor(seconds / 2))
    },
    ranges,
  }
}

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
