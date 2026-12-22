/**
 * A stand-in chain for tests that pay the kit with x402's v2 EVM client (#5132,
 * #5159): a REAL viem public client over a stub JSON-RPC node, with the kit's
 * own reader over it. Moved here unchanged from `x402-v2-acceptance.test.ts`
 * so the test of the #5159 buyer script uses the same chain. Test support
 * only: nothing the proxy runs imports it.
 */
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
import {
  CDP_ACCEPTANCE_BOUND_SECONDS,
  createCdpChainReader,
  type CdpChainReader,
  type ChainReadClient,
} from '@haven_ai/merchant-payments'
import { PAY_TO, SEPOLIA_USDC } from './test-harness.js'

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


export interface StandInChain {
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
export function standInChain(): StandInChain {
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
