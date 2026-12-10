import { describe, expect, it } from 'vitest'
import type { X402PaymentOption, X402PaymentRequired, X402Quote } from './types.js'
import { buildX402Quote } from './x402-protocol.js'
import {
  narrowX402PaymentRequiredToChain,
  x402OptionsOnChain,
  x402PayableChainIds,
  x402QuoteForChain,
} from './x402-chain.js'

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'

function option(network: string, over: Partial<X402PaymentOption> = {}): X402PaymentOption {
  const sepolia = network === 'eip155:84532' || network === 'base-sepolia'
  return {
    scheme: 'exact',
    network,
    amount: sepolia ? '2000' : '3000',
    asset: sepolia ? SEPOLIA_USDC : BASE_USDC,
    payTo: sepolia ? '0x00000000000000000000000000000000000000b2' : '0x00000000000000000000000000000000000000a1',
    maxTimeoutSeconds: 60,
    ...over,
  }
}

function challenge(accepts: X402PaymentOption[]): X402PaymentRequired {
  return { x402Version: 2, resource: { url: 'https://merchant.test/paid' }, accepts }
}

function quote(accepts: X402PaymentOption[]): X402Quote {
  return buildX402Quote(challenge(accepts), { url: 'https://merchant.test/paid', method: 'GET', headers: [] })
}

describe('#5205 x402 options on the agent chain', () => {
  it('the positional quote describes the FIRST entry — the behaviour the narrowing replaces', () => {
    const q = quote([option('eip155:8453'), option('eip155:84532')])
    expect(q.chainId).toBe(8453)
  })

  it('re-describes a mainnet-first quote for a Base Sepolia agent', () => {
    const q = x402QuoteForChain(quote([option('eip155:8453'), option('eip155:84532')]), 84532)
    expect(q).not.toBeNull()
    expect(q?.accepted.network).toBe('eip155:84532')
    expect(q?.chainId).toBe(84532)
    expect(q?.amountAtomic).toBe('2000')
    expect(q?.asset).toBe(SEPOLIA_USDC)
    expect(q?.merchantAddress).toBe('0x00000000000000000000000000000000000000b2')
    expect(q?.paymentRequired.accepts.map((o) => o.network)).toEqual(['eip155:84532'])
  })

  it('the mirror: a Sepolia-first quote for a Base agent', () => {
    const q = x402QuoteForChain(quote([option('eip155:84532'), option('eip155:8453')]), 8453)
    expect(q?.accepted.network).toBe('eip155:8453')
    expect(q?.chainId).toBe(8453)
    expect(q?.amountAtomic).toBe('3000')
    expect(q?.paymentRequired.accepts.map((o) => o.network)).toEqual(['eip155:8453'])
  })

  it('maps short network names to a chain id instead of comparing text', () => {
    const q = x402QuoteForChain(quote([option('base'), option('base-sepolia')]), 84532)
    expect(q?.accepted.network).toBe('base-sepolia')
    expect(q?.chainId).toBe(84532)
    expect(x402OptionsOnChain([option('base'), option('eip155:8453'), option('base-sepolia')], 8453)).toHaveLength(2)
  })

  it('keeps the erc7710 preference inside the chain: another chain\'s erc7710 entry is dropped', () => {
    const accepts = [
      option('eip155:8453', { extra: { assetTransferMethod: 'erc7710' } }),
      option('eip155:84532'),
    ]
    const narrowed = narrowX402PaymentRequiredToChain(challenge(accepts), 84532)
    expect(narrowed.accepts).toHaveLength(1)
    expect(narrowed.accepts[0].extra).toBeUndefined()
    const q = x402QuoteForChain(quote(accepts), 84532)
    expect(q?.acceptedScheme).toBe('standard')
    expect(q?.accepted.network).toBe('eip155:84532')
  })

  it('returns null when the merchant offers nothing payable on the chain', () => {
    expect(x402QuoteForChain(quote([option('eip155:8453')]), 84532)).toBeNull()
    // An entry on the chain that Haven cannot pay is not an option either.
    const unpayable = option('eip155:84532', { scheme: 'upto' })
    expect(x402QuoteForChain(quote([option('eip155:8453'), unpayable]), 84532)).toBeNull()
  })

  it('returns a single-chain quote unchanged, idempotency key included', () => {
    const q = quote([option('eip155:84532')])
    expect(x402QuoteForChain(q, 84532)).toBe(q)
  })

  it('lists the payable chains in offer order, once each, skipping holes and unpayable entries', () => {
    const accepts = [
      null as unknown as X402PaymentOption,
      option('eip155:8453'),
      option('base'),
      option('eip155:84532', { scheme: 'upto' }),
      option('eip155:1'),
      option('base-sepolia'),
    ]
    expect(x402PayableChainIds(accepts)).toEqual([8453, 84532])
    expect(x402PayableChainIds([option('eip155:8453')])).toEqual([8453])
  })

  it('narrowing keeps the merchant\'s resource and extensions untouched', () => {
    const pr = { ...challenge([option('eip155:8453'), option('eip155:84532')]), extensions: { k: 1 } }
    const narrowed = narrowX402PaymentRequiredToChain(pr, 84532)
    expect(narrowed.resource).toBe(pr.resource)
    expect(narrowed.extensions).toBe(pr.extensions)
    expect(pr.accepts).toHaveLength(2)
  })

  it('a narrowed quote keeps a key the caller supplied and re-derives a derived one', () => {
    const accepts = [option('eip155:8453'), option('eip155:84532')]
    const request = { url: 'https://merchant.test/paid', method: 'GET', headers: [] as [string, string][] }
    const supplied = buildX402Quote(challenge(accepts), request, 'caller-key-5205')
    expect(x402QuoteForChain(supplied, 84532)?.idempotencyKey).toBe('caller-key-5205')
    const derived = quote(accepts)
    const narrowed = x402QuoteForChain(derived, 84532)
    expect(narrowed?.idempotencyKey).not.toBe(derived.idempotencyKey)
    expect(narrowed?.idempotencyKey).toBe(quote([option('eip155:84532')]).idempotencyKey)
  })
})
