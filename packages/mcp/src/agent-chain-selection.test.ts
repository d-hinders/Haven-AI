/**
 * #5207 — the published local `@haven_ai/mcp` tools quote and pay the
 * merchant's option on the AGENT'S chain.
 *
 * #5205 fixed the hosted tools; the local package kept selecting the first
 * payable `accepts` entry by position, so a merchant offering Base and Base
 * Sepolia with the other chain's entry first was quoted and paid on the wrong
 * network and refused by the backend at authorize.
 *
 * The rule lives once, in `packages/sdk/src/x402-chain.ts`; these tests pin
 * that the local surface applies it, answers with the SDK's own refusal codes,
 * and still makes no agent read for a single-network challenge.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentPaymentNextAction, HavenClient } from '@haven_ai/sdk'
import type { X402PaymentOption, X402PaymentRequired, X402Quote } from '@haven_ai/sdk'
import { createToolHandlers } from './tools.js'

const delegateKey = '0x59c6995e998f97a5a0044966f09453843a4bba3e18a70e0614612ece7c1e4568'
const delegateAddress = '0x1a642f0E3c3aF545E7AcBD38b07251B3990914F1'
const safeAddress = '0x135a9215604711AC70d970e12Caa812c53537EF4'
const baseUrl = 'https://haven.example'
const MERCHANT_URL = 'https://merchant.example/data'

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const BASE_PAY_TO = '0x15179876c595922999C2d5DC7c23Cc7711fE799a'
const SEPOLIA_PAY_TO = '0x2222222222222222222222222222222222222222'

function entry(network: string): X402PaymentOption {
  const sepolia = network === 'eip155:84532'
  return {
    scheme: 'exact',
    network,
    // Different prices per chain, so a quote or a comparison that describes
    // the wrong entry shows it in the amount as well as in the network.
    amount: sepolia ? '2000' : '3000',
    asset: sepolia ? SEPOLIA_USDC : BASE_USDC,
    payTo: sepolia ? SEPOLIA_PAY_TO : BASE_PAY_TO,
    maxTimeoutSeconds: 300,
    extra: { name: 'USD Coin', version: '2' },
  } as X402PaymentOption
}

function challenge(accepts: X402PaymentOption[]): X402PaymentRequired {
  return {
    x402Version: 2,
    error: 'Payment required',
    resource: { url: MERCHANT_URL, description: 'Premium data', mimeType: 'application/json' },
    accepts,
  } as X402PaymentRequired
}

const MAINNET_FIRST = [entry('eip155:8453'), entry('eip155:84532')]
const SEPOLIA_FIRST = [entry('eip155:84532'), entry('eip155:8453')]

function agentOn(chainId: number) {
  return {
    id: 'agt_5207',
    name: 'Test',
    delegate_address: delegateAddress,
    account_address: safeAddress,
    chain_id: chainId,
    status: 'active',
    execution_rail: 'delegation',
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface Call {
  url: string
  method: string
  body?: Record<string, unknown>
}

/**
 * A fetch stub: the merchant answers 402 with `accepts`, Haven's agent read
 * answers `agentResponse`, and every other Haven call is recorded and answered
 * with `havenResponse` (default: a 500 that stops the flow right after the
 * request body is visible).
 */
function installFetch(
  accepts: X402PaymentOption[],
  agentResponse: () => Response,
  havenResponse: () => Response = () => jsonResponse({ error: 'stop here' }, 500),
): Call[] {
  const calls: Call[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const urlStr = String(url)
    const method = (init.method ?? 'GET').toUpperCase()
    let body: Record<string, unknown> | undefined
    if (typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>
      } catch {
        body = undefined
      }
    }
    calls.push({ url: urlStr, method, body })

    if (urlStr === MERCHANT_URL) {
      return new Response(null, {
        status: 402,
        headers: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(challenge(accepts))) },
      })
    }
    if (urlStr.endsWith('/machine-payments/agent')) return agentResponse()
    return havenResponse()
  })
  return calls
}

function handlers() {
  return createToolHandlers(new HavenClient({ apiKey: 'test-api-key', delegateKey, baseUrl }))
}

function agentReads(calls: Call[]): Call[] {
  return calls.filter((c) => c.url.endsWith('/machine-payments/agent'))
}

function x402Body(calls: Call[]): Record<string, any> {
  const call = calls.find((c) => c.method === 'POST' && new URL(c.url).pathname === '/x402')
  if (!call) throw new Error('no POST /x402 was made')
  return call.body as Record<string, any>
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#5207 the local quote describes the agent-chain entry', () => {
  it('mainnet listed first, agent on Base Sepolia: the Sepolia entry', async () => {
    const calls = installFetch(MAINNET_FIRST, () => jsonResponse(agentOn(84532)))
    const quote = await handlers().haven_quote_x402({ url: MERCHANT_URL })

    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.network).toBe('eip155:84532')
    expect(data.chainId).toBe(84532)
    expect(data.amount).toBe('0.002')
    expect(data.asset).toBe(SEPOLIA_USDC)
    expect(data.merchantAddress).toBe(SEPOLIA_PAY_TO)
    // The quote's own challenge carries agent-chain entries only, so the pay
    // step that re-selects from it cannot land on the other chain.
    const accepts = (data.paymentRequired as X402PaymentRequired).accepts
    expect(accepts.map((o) => o.network)).toEqual(['eip155:84532'])
    expect(agentReads(calls)).toHaveLength(1)
  })

  it('the mirror: Sepolia listed first, agent on Base: the Base entry', async () => {
    installFetch(SEPOLIA_FIRST, () => jsonResponse(agentOn(8453)))
    const quote = await handlers().haven_quote_x402({ url: MERCHANT_URL })

    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.network).toBe('eip155:8453')
    expect(data.amount).toBe('0.003')
    expect(data.asset).toBe(BASE_USDC)
    expect(data.merchantAddress).toBe(BASE_PAY_TO)
  })

  it('the expected-amount comparison uses the agent-chain entry, not the first', async () => {
    // The first entry is 0.003 (Base); the agent is on Sepolia, whose entry is
    // 0.002. A comparison against the first entry would call 0.002 a mismatch.
    installFetch(MAINNET_FIRST, () => jsonResponse(agentOn(84532)))
    const quote = await handlers().haven_quote_x402({
      url: MERCHANT_URL,
      expected_amount: '0.002',
    })

    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_differs_from_expected).toBe(false)
    expect(data.safe_to_continue).toBeUndefined()
  })

  it('and the other chain\'s price IS a mismatch for this agent', async () => {
    installFetch(MAINNET_FIRST, () => jsonResponse(agentOn(84532)))
    const quote = await handlers().haven_quote_x402({
      url: MERCHANT_URL,
      expected_amount: '0.003',
    })

    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_differs_from_expected).toBe(true)
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
  })

  it('a single-network challenge makes no agent read', async () => {
    const calls = installFetch([entry('eip155:8453')], () => jsonResponse(agentOn(84532)))
    const quote = await handlers().haven_quote_x402({ url: MERCHANT_URL })

    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    expect((quote.data as Record<string, unknown>).network).toBe('eip155:8453')
    expect(agentReads(calls)).toHaveLength(0)
  })
})

describe('#5207 the local quote stops when the chain decision cannot be made', () => {
  it('no payable entry on the agent chain: X402_NO_OPTION_ON_AGENT_CHAIN, no next tool', async () => {
    // An account on a chain Haven does not settle on (Gnosis, 100) at a
    // merchant offering both Base networks.
    installFetch(MAINNET_FIRST, () => jsonResponse(agentOn(100)))
    const quote = await handlers().haven_quote_x402({ url: MERCHANT_URL })

    expect(quote.success).toBe(false)
    if (quote.success) throw new Error('expected a refusal')
    expect(quote.code).toBe('X402_NO_OPTION_ON_AGENT_CHAIN')
    expect(quote.statusCode).toBe(400)
    expect(quote.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(quote.nextAction).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(quote.next_tool_name).toBeUndefined()
    expect(quote.next_arguments).toBeUndefined()
    expect(quote.next_tool_omitted_reason).toBeDefined()
    expect(quote.message).toContain("The agent's account is on chain 100")
    expect(quote.message).toContain('Base (eip155:8453) and Base Sepolia (eip155:84532)')
  })

  it('agent unreadable on a multi-chain challenge: X402_AGENT_CHAIN_UNKNOWN, one retry, no comparison', async () => {
    installFetch(MAINNET_FIRST, () => jsonResponse({ error: 'down' }, 500))
    const quote = await handlers().haven_quote_x402({
      url: MERCHANT_URL,
      expected_amount: '0.002',
    })

    expect(quote.success).toBe(false)
    if (quote.success) throw new Error('expected a refusal')
    expect(quote.code).toBe('X402_AGENT_CHAIN_UNKNOWN')
    expect(quote.statusCode).toBe(503)
    expect(quote.next_action).toBe(AgentPaymentNextAction.RetryWithExplicitContext)
    expect(quote.next_tool_name).toBeUndefined()
    expect(quote.next_arguments).toBeUndefined()
    expect(quote.next_tool_omitted_reason).toContain('re-call this same tool once')
    // No expected-amount comparison was made, and none is claimed.
    expect(quote).not.toHaveProperty('price_comparison_made')
    expect(quote).not.toHaveProperty('price_differs_from_expected')
  })
})

describe('#5207 the local pay tool sends the agent-chain entry', () => {
  /**
   * A quote built from the RAW two-network challenge, as a caller that quoted
   * before #5207 (or with a hand-held challenge) would hold it: `accepted` is
   * the FIRST entry, which is the other chain's.
   */
  function rawQuote(accepts: X402PaymentOption[]): X402Quote {
    const paymentRequired = challenge(accepts)
    const first = accepts[0]
    return {
      rail: 'x402',
      idempotencyKey: 'local-5207-key',
      paymentRequired,
      accepted: first,
      acceptedScheme: 'standard',
      request: { url: MERCHANT_URL, method: 'GET', headers: [] },
      resourceUrl: MERCHANT_URL,
      resourceUrlDiffersFromRequest: false,
      description: 'Premium data',
      mimeType: 'application/json',
      amountAtomic: first.amount,
      amount: '0.003',
      token: 'USDC',
      decimals: 6,
      asset: first.asset,
      network: first.network,
      chainId: 8453,
      merchantAddress: first.payTo,
      maxTimeoutSeconds: 300,
    } as X402Quote
  }

  it('mainnet listed first, agent on Base Sepolia: POST /x402 carries the Sepolia entry', async () => {
    const calls = installFetch(MAINNET_FIRST, () => jsonResponse(agentOn(84532)))
    const paid = await handlers().haven_pay_x402_quote({ quote: rawQuote(MAINNET_FIRST) })

    expect(paid.success).toBe(false)
    const body = x402Body(calls)
    expect(body.network).toBe('eip155:84532')
    expect(body.amount).toBe('2000')
    expect(body.merchantPayTo).toBe(SEPOLIA_PAY_TO)
    expect(body.asset).toBe(SEPOLIA_USDC)
  })

  it('the mirror: Sepolia listed first, agent on Base: the Base entry', async () => {
    const calls = installFetch(SEPOLIA_FIRST, () => jsonResponse(agentOn(8453)))
    await handlers().haven_pay_x402_quote({ quote: rawQuote(SEPOLIA_FIRST) })

    const body = x402Body(calls)
    expect(body.network).toBe('eip155:8453')
    expect(body.amount).toBe('3000')
    expect(body.merchantPayTo).toBe(BASE_PAY_TO)
  })

  it('no payable entry on the agent chain: refused before any POST /x402', async () => {
    const calls = installFetch(MAINNET_FIRST, () => jsonResponse(agentOn(100)))
    const paid = await handlers().haven_pay_x402_quote({ quote: rawQuote(MAINNET_FIRST) })

    expect(paid.success).toBe(false)
    if (paid.success) throw new Error('expected a refusal')
    expect(paid.code).toBe('X402_NO_OPTION_ON_AGENT_CHAIN')
    expect(paid.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(paid.next_tool_name).toBeUndefined()
    expect(calls.some((c) => c.method === 'POST' && new URL(c.url).pathname === '/x402')).toBe(false)
  })

  it('a single-network quote makes no agent read', async () => {
    const calls = installFetch([entry('eip155:8453')], () => jsonResponse(agentOn(84532)))
    await handlers().haven_pay_x402_quote({ quote: rawQuote([entry('eip155:8453')]) })

    expect(agentReads(calls)).toHaveLength(0)
    expect(x402Body(calls).network).toBe('eip155:8453')
  })
})
