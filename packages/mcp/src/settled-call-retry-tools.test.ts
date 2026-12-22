/**
 * #5199 step 2: the local tools, when the merchant took the payment and its
 * call failed, and the SDK presents the payment again.
 *
 * The defect this pins lived in the gap between two packages. A first version
 * of the SDK's retry returned the retry's own answer when it did not deliver;
 * a non-2xx there came out of a paid request as a non-OK response, and these
 * tools read that as "the paid request was refused". `haven_pay_mcp_tool` then
 * went on to its next discovery candidate and created a SECOND payment in the
 * same call, and reported "No payment was created" after a settled one. The
 * SDK now never hands out a retry's answer that is not a delivery.
 *
 * Whatever the merchant answers to the retry, each tool here creates exactly
 * one payment, signs for spending exactly once, and reports the first answer
 * (the 200 that said the call failed) or the delivered one.
 *
 * The world is a route-based fetch: Haven's API and the merchant, each
 * answering by URL. It began as the probe the review of that first version
 * ran, kept as a test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HavenClient } from '@haven_ai/sdk'
import { createToolHandlers } from './tools.js'
import { buildFundingLegUserOp } from '@haven_ai/sdk/test-support'

const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const delegateKey = `0x${'01'.repeat(32)}`
const delegateAddress = '0x1a642f0E3c3aF545E7AcBD38b07251B3990914F1'
const safeAddress = '0x135a9215604711AC70d970e12Caa812c53537EF4'
const SETTLEMENT_TX = `0x${'cd'.repeat(32)}`
const FUNDING_TX = `0x${'ab'.repeat(32)}`
const receiptHeader = btoa(JSON.stringify({ transaction: SETTLEMENT_TX }))
const userOp = buildFundingLegUserOp({ delegate: delegateAddress as `0x${string}`, asset: ASSET as `0x${string}`, amount: '20000', chainId: 8453 })
const signData = { hash: userOp.payloadHash, signature_scheme: 'eip712_userop', typed_data: userOp.typedData }

function pr(url: string) {
  return {
    x402Version: 2, error: 'Payment required',
    resource: { url, description: 'x', mimeType: 'application/json' },
    accepts: [{ scheme: 'exact', network: 'eip155:8453', asset: ASSET, amount: '20000', payTo: '0x15179876c595922999C2d5DC7c23Cc7711fE799a', maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } }],
  }
}
const challenge = (url: string, nonce: string) => {
  const u = new URL(url)
  return { info: { domain: u.host, uri: `${u.origin}${u.pathname}`, version: '1', nonce, issuedAt: new Date().toISOString(), expirationTime: new Date(Date.now() + 240_000).toISOString() }, supportedChains: [{ chainId: 'eip155:8453', type: 'eip191' }] }
}
const kitFailure = (url: string, nonce = 'aaaaaaaaaaaa0001', over: Record<string, unknown> = {}) => JSON.stringify({
  error: 'upstream_failed_after_settlement', message: 'The payment settled and the upstream call failed.',
  payment: { tx_hash: SETTLEMENT_TX, chain: 'eip155:8453' }, reason: 'upstream_error', retry: { forwards_left: 2, after_seconds: 0 },
  sign_in_with_x: challenge(url, nonce), ...over,
})

interface World {
  log: string[]
  paid: (url: string) => Response
  retry: (url: string, n: number) => Response | Promise<Response>
  eventStatus?: number
  discovery?: string
}
function install(w: World) {
  let pay = 0
  let retries = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: unknown, init: RequestInit = {}) => {
    const url = String(input)
    const method = (init.method ?? 'GET').toUpperCase()
    const h = new Headers(init.headers)
    const hasPay = h.has('PAYMENT-SIGNATURE') || h.has('X-PAYMENT')
    const hasProof = h.has('SIGN-IN-WITH-X')
    w.log.push(`${method} ${url}${hasPay ? ' [pay]' : ''}${hasProof ? ' [proof]' : ''}`)
    if (url.startsWith('https://haven.example')) {
      const path = url.slice('https://haven.example'.length)
      if (path === '/x402' && method === 'POST') {
        pay += 1
        const body = JSON.parse(String(init.body))
        return new Response(JSON.stringify({ payment_id: `pay_${pay}`, status: 'pending_signature', chain_id: 8453, account_address: safeAddress, token: 'USDC', amount: '0.02', to: delegateAddress, resource_url: body.resource_url ?? body.resourceUrl ?? body.url, sign_data: { hash: signData.hash, signature_scheme: 'eip712_userop', typed_data: signData.typed_data, components: { payer_account: safeAddress }, instructions: 'Sign' } }), { status: 201 })
      }
      if (/^\/payments\/[^/]+\/sign$/.test(path)) {
        return new Response(JSON.stringify({ payment_id: `pay_${pay}`, status: 'confirmed', tx_hash: FUNDING_TX, chain_id: 8453, token: 'USDC', amount: '0.02', to: delegateAddress }), { status: 200 })
      }
      if (path.startsWith('/machine-payments/agent')) return new Response(JSON.stringify({ id: 'agent_x402', name: 'a', status: 'active', account_address: safeAddress, delegate_address: delegateAddress, chain_id: 8453, execution_rail: 'delegation' }), { status: 200 })
      if (path.includes('tax')) return new Response(JSON.stringify({ available: false, reason: 'disabled' }), { status: 200 })
      if (path.endsWith('/machine-payments/reconciliation-events')) {
        const s = w.eventStatus ?? 202
        if (s === 0) throw new TypeError('fetch failed')
        return new Response(JSON.stringify(s < 300 ? { event_id: 'e' } : { error: 'refused' }), { status: s })
      }
      return new Response('{}', { status: 200 })
    }
    // merchant
    if (url.includes('/.well-known/') || url.endsWith('/mcp.json') ) {
      if (w.discovery) return new Response(JSON.stringify({ mcp_url: w.discovery }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response('nope', { status: 404 })
    }
    if (hasPay && hasProof) { retries += 1; return w.retry(url, retries) }
    if (hasPay) return w.paid(url)
    if (method === 'POST') return new Response(JSON.stringify(pr(url)), { status: 402, headers: { 'Content-Type': 'application/json' } })
    return new Response('nope', { status: 404 })
  })
}
const counts = (log: string[]) => ({
  x402: log.filter((l) => l === 'POST https://haven.example/x402').length,
  sign: log.filter((l) => /^POST https:\/\/haven\.example\/payments\/[^/]+\/sign$/.test(l)).length,
  merchantPaid: log.filter((l) => l.includes('[pay]') && !l.includes('[proof]')).length,
  merchantRetries: log.filter((l) => l.includes('[proof]')).length,
  events: log.filter((l) => l.endsWith('/reconciliation-events')).length,
})
const handlers = () => createToolHandlers(new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'https://haven.example', delegateKey }))
const failed200 = (url: string) => new Response(kitFailure(url), { status: 200, headers: { 'Content-Type': 'application/json', 'PAYMENT-RESPONSE': receiptHeader } })
/** What every tool must report: a success carrying a 2xx, with the first answer or the delivered one. Never a refusal of the paid request. */
function expectFirstOrDelivered(name: string, result: unknown): void {
  const r = result as Record<string, any>
  expect(r.success, name).toBe(true)
  expect(r.data?.status, name).toBe(200)
  const body = typeof r.data?.body === 'string' ? safeJson(r.data.body) : r.data?.body
  if (name === 'delivered') expect(body, name).toMatchObject({ ok: 'content' })
  else expect(body?.error, name).toBe('upstream_failed_after_settlement')
  expect(JSON.stringify(r), name).not.toContain('No payment was created')
}
function safeJson(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

afterEach(() => vi.restoreAllMocks())

const M = 'https://api.merchant.example/paid'
const RETRY_ANSWERS: Array<[string, (url: string, n: number) => Response | Promise<Response>]> = [
  ['503', () => new Response(JSON.stringify({ error: 'merchant_not_ready' }), { status: 503, headers: { 'Content-Type': 'application/json' } })],
  ['404', () => new Response('gone', { status: 404 })],
  ['402', (url) => new Response(JSON.stringify(pr(url)), { status: 402, headers: { 'Content-Type': 'application/json' } })],
  ['400', () => new Response(JSON.stringify({ error: 'not_found', code: 'not_found' }), { status: 400, headers: { 'Content-Type': 'application/json' } })],
  ['network-throw', () => { throw new TypeError('fetch failed') }],
  ['delivered', () => new Response(JSON.stringify({ ok: 'content' }), { status: 200, headers: { 'Content-Type': 'application/json', 'PAYMENT-RESPONSE': receiptHeader } })],
  ['failed-again', (url, n) => new Response(kitFailure(url, `aaaaaaaaaaaa000${n + 1}`), { status: 200, headers: { 'Content-Type': 'application/json', 'PAYMENT-RESPONSE': receiptHeader } })],
]

describe('#5199: the local tools never pay twice for a settled payment whose call failed', () => {
  for (const [name, retry] of RETRY_ANSWERS) {
    it(`haven_pay_mcp_tool with discovery doc, retry answers ${name}`, async () => {
      const w: World = { log: [], paid: failed200, retry, discovery: 'https://api.merchant.example/other-mcp' }
      install(w)
      const result = await handlers().haven_pay_mcp_tool({ merchant_url: M, tool_name: 't', arguments: {} })
      expectFirstOrDelivered(name, result)
      expect(counts(w.log).x402).toBe(1)
      expect(counts(w.log).sign).toBe(1)
    })
    it(`haven_pay_x402, retry answers ${name}`, async () => {
      const w: World = { log: [], paid: failed200, retry }
      install(w)
      const result = await handlers().haven_pay_x402({ url: M, method: 'POST', body: '{}' })
      expectFirstOrDelivered(name, result)
      expect(counts(w.log).x402).toBe(1)
      expect(counts(w.log).sign).toBe(1)
    })
    it(`haven_quote_x402 + haven_pay_x402_quote, retry answers ${name}`, async () => {
      const w: World = { log: [], paid: failed200, retry }
      install(w)
      const h = handlers()
      const q = (await h.haven_quote_x402({ url: M, method: 'POST', body: '{}' })) as Record<string, any>
      const result = await h.haven_pay_x402_quote({ quote: q.data?.quote ?? q.data })
      expectFirstOrDelivered(name, result)
      expect(counts(w.log).x402).toBe(1)
      expect(counts(w.log).sign).toBe(1)
    })
  }
  for (const eventStatus of [409, 500, 503, 0]) {
    it(`event route ${eventStatus}: nothing signed, nothing re-sent`, async () => {
      const w: World = { log: [], paid: failed200, retry: RETRY_ANSWERS[5]![1], eventStatus }
      install(w)
      const result = await handlers().haven_pay_x402({ url: M, method: 'POST', body: '{}' })
      expectFirstOrDelivered('event-refused', result)
      expect(counts(w.log).merchantRetries).toBe(0)
      expect(counts(w.log).x402).toBe(1)
      expect(counts(w.log).sign).toBe(1)
    })
  }
})
