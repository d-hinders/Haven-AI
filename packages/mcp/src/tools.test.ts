import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AgentPaymentNextAction,
  HavenClient,
  addressFromKey,
  toolDescriptions as sharedDescriptions,
  verifyPaymentReceipt,
} from '@haven_ai/sdk'
import { buildBoundDirectUserOp, buildFundingLegUserOp, signedErc7710Receipt } from '@haven_ai/sdk/test-support'
import { z } from 'zod'
import { createToolHandlers, toolDescriptions, toolSchemas } from './tools.js'
import { readFileSync } from 'node:fs'

const delegateKey = '0x59c6995e998f97a5a0044966f09453843a4bba3e18a70e0614612ece7c1e4568'
const delegateAddress = '0x1a642f0E3c3aF545E7AcBD38b07251B3990914F1'
const safeAddress = '0x135a9215604711AC70d970e12Caa812c53537EF4'
const baseUrl = 'https://haven.example'
const txHash = `0x${'ab'.repeat(32)}`

const challenge = {
  rail: 'mpp_demo',
  version: '2026-05-12',
  challengeId: 'challenge-123',
  resource: 'https://merchant.example/data',
  description: 'Demo data',
  network: { chainId: 8453, name: 'base' },
  asset: {
    symbol: 'USDC',
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    decimals: 6,
  },
  amount: { display: '0.01', atomic: '10000' },
  recipient: '0x15179876c595922999C2d5DC7c23Cc7711fE799a',
  expiresAt: '2099-01-01T00:00:00.000Z',
} as const

const x402PaymentRequired = {
  x402Version: 2,
  error: 'Payment required',
  resource: {
    url: 'https://merchant.example/data',
    description: 'Premium data',
    mimeType: 'application/json',
  },
  accepts: [
    {
      scheme: 'exact' as const,
      network: 'eip155:8453',
      asset: challenge.asset.address,
      amount: challenge.amount.atomic,
      payTo: challenge.recipient,
      maxTimeoutSeconds: 300,
      extra: { name: 'USD Coin', version: '2' },
    },
  ],
}

// The live funding-leg wire shape (#946): every sign_data the backend emits
// carries 'eip712_userop' plus the account's typed data. Fixtures updated by
// #2850, which retired the SDK's scheme-less bare-hash fallback — a sign_data
// without signature_scheme is now rejected by the client. #3271: the typed
// data must also be a real, self-consistent PackedUserOperation (the SDK's
// binding check recomputes its hash). #3283: and it must be the one shape the
// SDK's allowlist signs — this key's own derived account redeeming a single
// budget delegation through the DelegationManager — so it comes from the ONE
// shared guard-valid builder (`@haven_ai/sdk/test-support`), not a local toy.
// A DIRECT payment (`haven_send`): pays a third party, as `pay()` may.
function buildUserOpSignData(key: string = delegateKey) {
  return buildBoundDirectUserOp({ delegate: addressFromKey(key) as `0x${string}`, chainId: 8453 })
}
// #3375: an x402 FUNDING LEG is pinned to the 402 option's token and amount,
// paid into this key's own delegate EOA — the shape the backend builds. Kept
// apart from the direct-payment builder so `haven_send` keeps its third-party
// recipient and the pin cannot leak into it unnoticed.
function buildFundingLegSignData(key: string = delegateKey) {
  return buildFundingLegUserOp({
    delegate: addressFromKey(key) as `0x${string}`,
    asset: challenge.asset.address as `0x${string}`,
    amount: challenge.amount.atomic,
    chainId: 8453,
  })
}
const { typedData: userOpTypedData, payloadHash: userOpPayloadHash } = buildFundingLegSignData()

// resourceUrl is used by the #190 security tests below
const resourceUrl = challenge.resource

interface CapturedRequest {
  url: string
  init?: RequestInit
}

/**
 * Non-custody assertion: the delegate private key must never appear anywhere
 * in an outgoing HTTP call — URL, header name, header value, or body. The
 * checks handle every variant of the WHATWG fetch RequestInit shape:
 *
 *   - `init.headers` can be `Headers`, a plain record, or an array of
 *     `[name, value]` tuples. `JSON.stringify(new Headers(...))` returns
 *     `"{}"` (Headers does not implement toJSON), so we cannot rely on
 *     stringification alone — every shape is iterated explicitly.
 *   - `init.body` can be `string`, `URLSearchParams`, `FormData`, `Blob`,
 *     `Uint8Array`, or `ReadableStream`. `String(body)` on non-strings
 *     produces `"[object X]"` placeholders that would silently pass a
 *     substring check, so non-string bodies are inspected via their own
 *     iteration where possible and explicitly REJECTED with a clear test
 *     failure otherwise — we'd rather force the caller to widen the helper
 *     than silently green-light a leak.
 *
 * The substring check is case-folded and also tested against the unprefixed
 * (`key.slice(2)`) and URL-encoded (`encodeURIComponent(key)`) variants:
 * ABI encoders emit unprefixed hex, and a URL query parameter would emit the
 * encoded form.
 */
function assertNoDelegateKeyLeak(requests: CapturedRequest[], key: string): void {
  const variants = collectKeyVariants(key)
  for (const request of requests) {
    assertNoVariantPresent(request.url, variants, `request URL ${request.url}`)
    iterateHeaders(request.init?.headers, (name, value) => {
      assertNoVariantPresent(name, variants, `header name in ${request.url}`)
      assertNoVariantPresent(value, variants, `header value in ${request.url}`)
    })
    inspectBody(request.init?.body, (text, label) => {
      assertNoVariantPresent(text, variants, `${label} in ${request.url}`)
    })
  }
}

function collectKeyVariants(key: string): string[] {
  const unprefixed = key.startsWith('0x') ? key.slice(2) : key
  const variants = new Set<string>([
    key,
    key.toLowerCase(),
    key.toUpperCase(),
    unprefixed,
    unprefixed.toLowerCase(),
    unprefixed.toUpperCase(),
    encodeURIComponent(key),
    encodeURIComponent(unprefixed),
  ])
  return Array.from(variants).filter((v) => v.length > 0)
}

function assertNoVariantPresent(haystack: string, variants: string[], label: string): void {
  if (!haystack) return
  const lower = haystack.toLowerCase()
  for (const variant of variants) {
    expect(lower, `${label} contains delegate key (variant: ${variant.slice(0, 12)}…)`)
      .not.toContain(variant.toLowerCase())
  }
}

type HeadersLike = Headers | Record<string, string | string[]> | Array<[string, string]>

function iterateHeaders(
  headers: HeadersInit | undefined,
  visit: (name: string, value: string) => void,
): void {
  if (!headers) return
  if (headers instanceof Headers) {
    for (const [name, value] of headers) visit(name, value)
    return
  }
  if (Array.isArray(headers)) {
    for (const [name, value] of headers) visit(String(name), String(value))
    return
  }
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    if (Array.isArray(value)) for (const v of value) visit(name, String(v))
    else if (value != null) visit(name, String(value))
  }
}

function inspectBody(
  body: BodyInit | null | undefined,
  visit: (text: string, label: string) => void,
): void {
  if (body == null) return
  if (typeof body === 'string') { visit(body, 'body string'); return }
  if (body instanceof URLSearchParams) {
    for (const [k, v] of body) { visit(k, 'body param name'); visit(v, 'body param value') }
    return
  }
  // Force the test to fail loudly if a future SDK call uses a body shape we
  // don't inspect (Blob, FormData, Uint8Array, ReadableStream). Silently
  // passing on `'[object Blob]'` would defeat the non-custody invariant.
  throw new Error(
    `assertNoDelegateKeyLeak does not yet inspect body of type ${Object.prototype.toString.call(body)}; ` +
    `widen the helper before adding a Haven request that uses this body shape.`,
  )
}

describe('Haven MCP tool descriptions', () => {
  // Drift guard: every MCP tool description must contain ALL fragments of the
  // shared description (summary, behavior, nextActionGuidance) — not just the
  // summary. The previous version only asserted .toContain(summary), which
  // (a) missed drift in behavior/nextActionGuidance, and (b) was vacuously
  // true if a summary was ever set to an empty string (every string contains
  // ''). Asserting each fragment individually catches partial drift; the
  // non-empty assertion catches the empty-summary degenerate case.
  const cases: Array<{ tool: keyof typeof toolDescriptions; key: keyof typeof sharedDescriptions }> = [
    { tool: 'haven_quote_x402', key: 'quoteX402' },
    { tool: 'haven_pay_x402_quote', key: 'payX402' },
    { tool: 'haven_pay_x402', key: 'payX402OneShot' },
    { tool: 'haven_resume_x402_payment', key: 'resumeX402' },
    { tool: 'haven_get_payment_status', key: 'getPaymentStatus' },
    { tool: 'haven_get_resume_state', key: 'getResumeState' },
    { tool: 'haven_get_agent', key: 'getAgent' },
    { tool: 'haven_get_allowances', key: 'getAllowances' },
    { tool: 'haven_list_receipts', key: 'listReceipts' },
  ]

  for (const { tool, key } of cases) {
    it(`${tool} composes every fragment from the shared ${key} description`, () => {
      const shared = sharedDescriptions[key]
      const desc = toolDescriptions[tool]
      // #4825: the local surface composes the per-surface form where the shared
      // fragment has one (`selectionGuidanceFor` / `behaviorFor`), exactly as
      // `composeDescription(d, 'local')` does.
      const fragments = shared as {
        selectionGuidance?: string
        selectionGuidanceFor?: Partial<Record<'local' | 'hosted', string>>
        behavior?: string
        behaviorFor?: Partial<Record<'local' | 'hosted', string>>
        nextActionGuidance?: string
      }
      // Every entry must have a non-empty summary so the substring check
      // below has a real anchor rather than the vacuously-true `''`.
      expect(shared.summary.length).toBeGreaterThan(10)
      expect(desc).toContain(shared.summary)
      const selection = fragments.selectionGuidanceFor?.local ?? fragments.selectionGuidance
      if (selection) expect(desc).toContain(selection)
      const behavior = fragments.behaviorFor?.local ?? fragments.behavior
      if (behavior) expect(desc).toContain(behavior)
      if (fragments.nextActionGuidance) expect(desc).toContain(fragments.nextActionGuidance)
    })
  }

  it('points budget and remaining-spend questions at the allowance tool', () => {
    const desc = toolDescriptions.haven_get_allowances.toLowerCase()

    expect(desc).toContain('budget')
    expect(desc).toContain('spend limit')
    expect(desc).toContain('remaining amount')
    expect(desc).toContain('remaining allowance')
    expect(desc).toContain('remaining budget')
    expect(desc).toContain('daily limit')
    expect(desc).toContain('what can i spend')
    expect(desc).toContain('what the agent can still spend')
  })

  it('keeps receipts routed away from remaining-budget questions', () => {
    const desc = toolDescriptions.haven_list_receipts.toLowerCase()

    expect(desc).toContain('transaction history')
    expect(desc).toContain('use the allowance tool instead')
    expect(desc).toContain('remaining allowance')
    expect(desc).toContain('what-can-i-spend')
  })

  it('keeps payment tools routed away from read-only budget questions', () => {
    for (const tool of ['haven_pay_x402_quote'] as const) {
      const desc = toolDescriptions[tool].toLowerCase()

      expect(desc).toContain('do not use this for read-only allowance')
      expect(desc).toContain('what-can-i-spend')
      expect(desc).toContain('use the allowance lookup tool instead')
    }
  })

  it('no longer registers the retired mpp_demo MCP tools (#1328)', () => {
    const names = Object.keys(toolDescriptions)
    expect(names).not.toContain('haven_quote_mpp')
    expect(names).not.toContain('haven_pay_mpp_challenge')
    expect(names).not.toContain('haven_resume_mpp_payment')
  })
})

describe('Haven MCP tool handlers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // #3378: also run with a task budget, through the REAL client — the stub
  // test in task-budgets.test.ts only proves the tool hands the option to the
  // SDK; this proves it reaches the /x402 wire (payX402Quote dropped it).
  it.each([[undefined], ['tb_3378']] as const)('pays x402 quotes without leaking the delegate key over HTTP (task_budget_id: %s)', async (taskBudgetId) => {
    const requests: CapturedRequest[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      requests.push({ url: String(url), init })
      const u = String(url)

      // First call: merchant returns 402 with x402 payload (used by quoteX402).
      // Second call: merchant returns 402 again on the pay path (Haven re-probes).
      if (u === x402PaymentRequired.resource.url) {
        // Has a payment header? It's the retry — return the paid response.
        // #4754: an x402 v2 payload goes out under PAYMENT-SIGNATURE alone.
        const headers = init?.headers ? new Headers(init.headers) : new Headers()
        if (headers.has('PAYMENT-SIGNATURE')) {
          return new Response(JSON.stringify({ ok: true, data: 'paid-x402' }), {
            status: 200,
            headers: {
              'PAYMENT-RESPONSE': btoa(JSON.stringify({
                success: true,
                transaction: txHash,
                network: x402PaymentRequired.accepts[0].network,
              })),
            },
          })
        }
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      if (u.endsWith('/x402')) {
        // Haven funding leg — returns sign_data for the delegate to sign.
        return jsonResponse({
          payment_id: 'x402-pay-1',
          status: 'pending_signature',
          chain_id: 8453,
          account_address: safeAddress,
          token: 'USDC',
          amount: '0.01',
          to: delegateAddress,
          resource_url: x402PaymentRequired.resource.url,
          sign_data: {
            hash: userOpPayloadHash,
            signature_scheme: 'eip712_userop',
            typed_data: userOpTypedData,
            components: {
              payer_account: safeAddress,
              token: x402PaymentRequired.accepts[0].asset,
              to: delegateAddress,
              amount: x402PaymentRequired.accepts[0].amount,
              payment_token: '0x0000000000000000000000000000000000000000',
              payment: '0',
              nonce: 1,
            },
            instructions: 'Sign with delegate key',
          },
        }, 201)
      }

      if (u.endsWith('/payments/x402-pay-1/sign')) {
        return jsonResponse({
          payment_id: 'x402-pay-1',
          status: 'confirmed',
          tx_hash: txHash,
          token: 'USDC',
          amount: '0.01',
          to: delegateAddress,
          explorer_url: `https://basescan.org/tx/${txHash}`,
        })
      }

      if (u.endsWith('/machine-payments/evidence')) {
        return jsonResponse({ evidence: { id: 'evidence-1' } }, 202)
      }

      return jsonResponse({})
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)

    const quote = await handlers.haven_quote_x402({ url: x402PaymentRequired.resource.url })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')

    const paid = await handlers.haven_pay_x402_quote({
      quote: quote.data,
      ...(taskBudgetId ? { task_budget_id: taskBudgetId } : {}),
    })
    expect(paid.success).toBe(true)
    expect(JSON.stringify(paid)).toContain('paid-x402')

    const x402Body = JSON.parse(String(requests.find((r) => r.url.endsWith('/x402'))?.init?.body)) as Record<string, unknown>
    if (taskBudgetId) expect(x402Body.taskBudgetId).toBe(taskBudgetId)
    else expect(x402Body).not.toHaveProperty('taskBudgetId')

    // Haven traffic must have happened (sign data + sign endpoint) and
    // delegate_key must not appear in any request URL, header, or body.
    expect(requests.some((r) => r.url.endsWith('/x402'))).toBe(true)
    expect(requests.some((r) => r.url.endsWith('/payments/x402-pay-1/sign'))).toBe(true)
    assertNoDelegateKeyLeak(requests, delegateKey)
  })

  it('haven_pay_x402 one-shot: probes 402, pays, retries, returns merchant body', async () => {
    // Regression for the agent-feedback fix that added haven_pay_x402: the
    // single-call form must internally do quoteX402 -> payX402Quote -> retry
    // without the agent orchestrating intermediate tools. We assert the merchant
    // sees PAYMENT-SIGNATURE (#4754: the v2 name alone) on exactly one retry
    // and the response body reaches the agent.
    const requests: CapturedRequest[] = []
    let merchantRetries = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      requests.push({ url: String(url), init })
      const u = String(url)

      if (u === x402PaymentRequired.resource.url) {
        const headers = init?.headers ? new Headers(init.headers) : new Headers()
        if (headers.has('PAYMENT-SIGNATURE')) {
          merchantRetries += 1
          return new Response(JSON.stringify({ ok: true, data: 'one-shot-paid' }), {
            status: 200,
            headers: {
              'PAYMENT-RESPONSE': btoa(JSON.stringify({
                success: true,
                transaction: txHash,
                network: x402PaymentRequired.accepts[0].network,
              })),
            },
          })
        }
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      if (u.endsWith('/x402')) {
        return jsonResponse({
          payment_id: 'x402-one-shot-1',
          status: 'pending_signature',
          chain_id: 8453,
          account_address: safeAddress,
          token: 'USDC',
          amount: '0.01',
          to: delegateAddress,
          resource_url: x402PaymentRequired.resource.url,
          sign_data: {
            hash: userOpPayloadHash,
            signature_scheme: 'eip712_userop',
            typed_data: userOpTypedData,
            components: {
              payer_account: safeAddress,
              token: x402PaymentRequired.accepts[0].asset,
              to: delegateAddress,
              amount: x402PaymentRequired.accepts[0].amount,
              payment_token: '0x0000000000000000000000000000000000000000',
              payment: '0',
              nonce: 1,
            },
            instructions: 'Sign with delegate key',
          },
        }, 201)
      }

      if (u.endsWith('/payments/x402-one-shot-1/sign')) {
        return jsonResponse({
          payment_id: 'x402-one-shot-1',
          status: 'confirmed',
          tx_hash: txHash,
          token: 'USDC',
          amount: '0.01',
          to: delegateAddress,
          explorer_url: `https://basescan.org/tx/${txHash}`,
        })
      }

      if (u.endsWith('/machine-payments/evidence')) {
        return jsonResponse({ evidence: { id: 'evidence-1' } }, 202)
      }

      return jsonResponse({})
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)

    const result = await handlers.haven_pay_x402({ url: x402PaymentRequired.resource.url })

    expect(result.success).toBe(true)
    if (!result.success) throw new Error('one-shot pay failed')
    expect(JSON.stringify(result.data)).toContain('one-shot-paid')
    expect((result.data as { status: number }).status).toBe(200)

    expect(merchantRetries).toBe(1)
    expect(requests.some((r) => r.url.endsWith('/x402'))).toBe(true)
    expect(requests.some((r) => r.url.endsWith('/payments/x402-one-shot-1/sign'))).toBe(true)
    assertNoDelegateKeyLeak(requests, delegateKey)
  })

  it('haven_pay_x402 one-shot: surfaces pending-approval state with resume context', async () => {
    // When the agent has insufficient on-chain allowance headroom, the one-shot
    // tool must surface the same approval-required failure shape as the split
    // tools — the agent should never silently succeed or fail.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, _init) => {
      const u = String(url)
      if (u === x402PaymentRequired.resource.url) {
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (u.endsWith('/x402')) {
        return new Response(JSON.stringify({
          payment_id: 'pay-one-shot-overbudget-1',
          kind: 'approval_request',
          status: 'pending_approval',
          phase: 'user_approval_required',
          next_action: 'wait_for_user_approval',
          amount: '0.01',
          token: 'USDC',
          resource_url: x402PaymentRequired.resource.url,
          merchant_address: x402PaymentRequired.accepts[0].payTo,
          tx_hash: null,
          expires_at: '2099-01-01T00:00:00.000Z',
          chain_id: 8453,
          message: 'Allowance exhausted — awaiting user approval',
        }), { status: 202, headers: { 'Content-Type': 'application/json' } })
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)

    const result = await handlers.haven_pay_x402({ url: x402PaymentRequired.resource.url })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.nextAction).toBe('wait_for_user_approval')
      expect(result.status).toBe('pending_approval')
      expect(result.paymentId).toBe('pay-one-shot-overbudget-1')
    }
  })

  it('resumes x402 payments by payment_id without leaking the delegate key', async () => {
    const requests: CapturedRequest[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      requests.push({ url: String(url), init })
      const u = String(url)

      if (u.endsWith('/payments/approval-9/resume_state')) {
        // Server-side resume rehydration — returns the captured x402 context.
        return jsonResponse({
          rail: 'x402',
          paymentId: 'approval-9',
          idempotencyKey: 'x402:approval-9',
          paymentRequired: x402PaymentRequired,
          accepted: x402PaymentRequired.accepts[0],
          url: x402PaymentRequired.resource.url,
          resourceUrl: x402PaymentRequired.resource.url,
          description: x402PaymentRequired.resource.description,
          amountAtomic: x402PaymentRequired.accepts[0].amount,
          amount: '0.01',
          token: 'USDC',
          asset: x402PaymentRequired.accepts[0].asset,
          network: x402PaymentRequired.accepts[0].network,
          chainId: 8453,
          merchantAddress: x402PaymentRequired.accepts[0].payTo,
        })
      }

      if (u.endsWith('/machine-payments/approval-9/status')) {
        // resumeX402Payment calls getPaymentStatus and requires status.rail
        // to be x402 with nextAction=retry_original_x402_request and a real
        // txHash on the funding leg.
        return jsonResponse({
          payment_id: 'approval-9',
          kind: 'approval_request',
          rail: 'x402',
          status: 'executed',
          phase: 'funding_sent',
          next_action: 'retry_original_x402_request',
          amount: '0.01',
          token: 'USDC',
          resource_url: x402PaymentRequired.resource.url,
          merchant_address: x402PaymentRequired.accepts[0].payTo,
          tx_hash: txHash,
          expires_at: '2099-01-01T00:00:00.000Z',
          chain_id: 8453,
          message: 'Resume the original x402 request.',
          amount_atomic: x402PaymentRequired.accepts[0].amount,
          asset: x402PaymentRequired.accepts[0].asset,
          network: x402PaymentRequired.accepts[0].network,
        })
      }

      if (u === x402PaymentRequired.resource.url) {
        return new Response(JSON.stringify({ ok: true, data: 'resumed-x402' }), {
          status: 200,
          headers: {
            'PAYMENT-RESPONSE': btoa(JSON.stringify({
              success: true,
              transaction: txHash,
              network: x402PaymentRequired.accepts[0].network,
            })),
          },
        })
      }

      if (u.endsWith('/machine-payments/evidence')) {
        return jsonResponse({ evidence: { id: 'evidence-1' } }, 202)
      }

      return jsonResponse({})
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)

    // Path 1: rehydrate via getResumeState tool and pass the state in.
    const state = await handlers.haven_get_resume_state({ payment_id: 'approval-9' })
    expect(state.success).toBe(true)
    if (!state.success) throw new Error('get_resume_state failed')

    const resumed = await handlers.haven_resume_x402_payment({ resume_state: state.data })
    expect(resumed.success).toBe(true)

    // Path 2: pass only payment_id — the tool fetches resume state internally.
    const resumedById = await handlers.haven_resume_x402_payment({ payment_id: 'approval-9' })
    expect(resumedById.success).toBe(true)

    assertNoDelegateKeyLeak(requests, delegateKey)
  })


  // ── #190 Security & regulatory tests ────────────────────────────────────

  it('[#190] x402 payment: delegate key never appears in any HTTP request — custody invariant', async () => {
    // This test would FAIL before the fix — a leaky implementation would
    // embed the raw private key in an Authorization header or request body.
    // The non-custodial architecture requires only {payloadHash, signature}
    // to cross the wire, never the raw delegate key.
    const requests: Array<{ url: string; init?: RequestInit }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      requests.push({ url: String(url), init })

      // First call: resource URL probe returns x402 Payment Required
      if (String(url) === resourceUrl && !init?.headers) {
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      // x402 wallet probe (first call with Haven wallet header)
      if (String(url) === resourceUrl) {
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      // Haven backend: POST /x402 (authorize — funds delegate, never receives key)
      if (String(url).endsWith('/x402')) {
        return new Response(JSON.stringify({
          payment_id: 'pay-x402-1',
          status: 'pending_signature',
          chain_id: 8453,
          account_address: safeAddress,
          token: 'USDC',
          amount: '0.01',
          to: delegateAddress,
          resource_url: resourceUrl,
          sign_data: {
            hash: userOpPayloadHash,
            signature_scheme: 'eip712_userop',
            typed_data: userOpTypedData,
            components: {
              payer_account: safeAddress,
              token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
              to: delegateAddress,
              amount: '10000',
              payment_token: '0x0000000000000000000000000000000000000000',
              payment: '0',
              nonce: 1,
            },
            instructions: 'Sign with delegate key',
          },
        }), { status: 201, headers: { 'Content-Type': 'application/json' } })
      }
      // Haven backend: POST /payments/:id/sign (receives signature, not key)
      if (String(url).match(/\/payments\/pay-x402-1\/sign/)) {
        return jsonResponse({
          payment_id: 'pay-x402-1',
          status: 'confirmed',
          tx_hash: txHash,
          chain_id: 8453,
          token: 'USDC',
          amount: '0.01',
          to: delegateAddress,
          explorer_url: `https://basescan.org/tx/${txHash}`,
        })
      }
      // Haven backend: POST /machine-payments/evidence (optional receipt)
      if (String(url).endsWith('/machine-payments/evidence')) {
        return jsonResponse({ evidence: { id: 'ev-1' } }, 202)
      }
      // Resource retry with the payment header — merchant confirms
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'PAYMENT-RESPONSE': btoa(JSON.stringify({
            success: true,
            transaction: txHash,
            network: 'eip155:8453',
          })),
        },
      })
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)

    // Step 1: Quote (inspects resource URL, no payment)
    const quote = await handlers.haven_quote_x402({ url: resourceUrl })
    expect(quote.success).toBe(true)

    // Step 2: Pay — key must NEVER appear in any request
    const paid = await handlers.haven_pay_x402_quote({ quote: (quote as { success: true; data: unknown }).data })
    // Payment may succeed or queue for approval — either way, key must not leak
    expect([true, false]).toContain(paid.success)

    for (const request of requests) {
      const requestText = [
        request.url,
        JSON.stringify(request.init?.headers ?? {}),
        String(request.init?.body ?? ''),
      ].join(' ')
      expect(requestText, `x402: delegate key must not appear in request to ${request.url}`)
        .not.toContain(delegateKey)
    }
  })

  it('[#190] over-budget x402 payment queues for user approval (regression)', async () => {
    // Regression guard: when the Safe AllowanceModule has insufficient headroom,
    // Haven MUST queue the payment for user approval rather than reject it
    // outright or — critically — attempt to bypass the on-chain constraint.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, _init) => {
      if (String(url) === resourceUrl) {
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (String(url).endsWith('/x402')) {
        return new Response(JSON.stringify({
          payment_id: 'pay-overbudget-1',
          kind: 'approval_request',
          status: 'pending_approval',
          phase: 'user_approval_required',
          next_action: 'wait_for_user_approval',
          amount: '0.01',
          token: 'USDC',
          resource_url: resourceUrl,
          merchant_address: x402PaymentRequired.accepts[0].payTo,
          tx_hash: null,
          expires_at: '2099-01-01T00:00:00.000Z',
          chain_id: 8453,
          message: 'Allowance exhausted — awaiting user approval',
        }), { status: 202, headers: { 'Content-Type': 'application/json' } })
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)
    const quote = await handlers.haven_quote_x402({ url: resourceUrl })
    expect(quote.success).toBe(true)

    const result = await handlers.haven_pay_x402_quote({
      quote: (quote as { success: true; data: unknown }).data,
    })

    // Must surface approval-required state — never silently fail or succeed
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.nextAction).toBe('wait_for_user_approval')
      expect(result.status).toBe('pending_approval')
      expect(result.paymentId).toBe('pay-overbudget-1')
      // Note: for x402 approvals, resume_state is fetched lazily via
      // haven_get_resume_state(paymentId) once the user approves the payment.
      // The SDK returns undefined here because the haven backend 202 response
      // doesn't carry the full x402 quote context needed to reconstruct it
      // inline. This is by design — don't assert toBeDefined() here.
    }
  })

  it('insufficient delegate balance + allowance: pre-flight surfaces structured failure', async () => {
    // Slice B regression: when the delegate's on-chain balance plus the
    // remaining Safe AllowanceModule allowance cannot cover the requested
    // amount, the Haven backend returns 422 with a structured shape and the
    // MCP tool MUST surface phase + nextAction so the agent can tell the
    // user "fund the Safe or raise the allowance" rather than silently
    // burning a sign step that would revert on-chain.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, _init) => {
      const u = String(url)
      if (u === resourceUrl) {
        return new Response(JSON.stringify(x402PaymentRequired), {
          status: 402,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (u.endsWith('/x402')) {
        return new Response(JSON.stringify({
          error:
            'Insufficient funds to pay 0.02 USDC: delegate balance 0.0 + remaining allowance 0.005 ' +
            '= 0.005 USDC, short by 0.015. Fund the Safe or raise the agent allowance and retry.',
          error_code: 'insufficient_funds',
          phase: 'insufficient_funds',
          next_action: 'fund_account_or_raise_allowance',
          rail: 'x402',
          chain_id: 8453,
          token: 'USDC',
          asset: x402PaymentRequired.accepts[0].asset,
          network: x402PaymentRequired.accepts[0].network,
          amount: '0.02',
          amount_atomic: '20000',
          delegate_balance: '0.0',
          delegate_balance_atomic: '0',
          remaining_allowance: '0.005',
          remaining_allowance_atomic: '5000',
          shortfall: '0.015',
          shortfall_atomic: '15000',
          resource_url: resourceUrl,
          merchant_address: x402PaymentRequired.accepts[0].payTo,
        }), { status: 422, headers: { 'Content-Type': 'application/json' } })
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      delegateKey,
      baseUrl,
      x402Wallet: safeAddress,
    })
    const handlers = createToolHandlers(haven)

    const result = await handlers.haven_pay_x402({ url: resourceUrl })

    expect(result.success).toBe(false)
    if (!result.success) {
      // The two machine-readable fields the agent should branch on.
      expect(result.nextAction).toBe('fund_account_or_raise_allowance')
      expect(result.phase).toBe('insufficient_funds')
      expect(result.statusCode).toBe(422)
      // No payment_id because no intent was created — the pre-flight check
      // short-circuits before any state-creating write. This is the field
      // an agent uses to decide "is there something to resume?" — there is
      // not, so it should remain undefined.
      expect(result.paymentId).toBeUndefined()
      // The structured body must carry the actionable shortfall details so
      // the agent can surface them to the user verbatim.
      const body = result.body as Record<string, unknown>
      expect(body.error_code).toBe('insufficient_funds')
      expect(body.shortfall_atomic).toBe('15000')
      expect(body.delegate_balance_atomic).toBe('0')
      expect(body.remaining_allowance_atomic).toBe('5000')
      // Non-custody surveillance guard: the structured failure must NOT
      // echo the delegate or Safe address back to the agent runtime. The
      // agent already holds both via its credential; surfacing them here
      // widens the hot-wallet delegate's monitoring surface for no benefit.
      expect(body).not.toHaveProperty('delegate_address')
      expect(body).not.toHaveProperty('safe_address')
      // Message must be human-readable and reference the actual token + amount.
      expect(result.message).toMatch(/Insufficient funds/i)
      expect(result.message).toContain('USDC')
    }
  })

  it('[#190] read-only tools (get_agent, get_allowances) never transmit the delegate key', async () => {
    // Non-payment tools must also uphold the key-isolation invariant.
    const requests: Array<{ url: string; body: string; headers: string }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      requests.push({
        url: String(url),
        body: String(init?.body ?? ''),
        headers: JSON.stringify(init?.headers ?? {}),
      })
      // haven_get_agent now folds in getAllowances (getAgentSummary), so stub
      // BOTH endpoints with valid bodies — otherwise the tool errors out and the
      // test would assert key-isolation on a request that never really happened.
      if (String(url).endsWith('/machine-payments/agent')) {
        return jsonResponse({
          id: 'agt_1', name: 'Test', delegate_address: delegateAddress,
          account_address: safeAddress, chain_id: 8453, status: 'active',
        })
      }
      if (String(url).includes('/allowances')) {
        return jsonResponse({
          agent_id: 'agt_1', account_address: safeAddress, delegate_address: delegateAddress,
          chain_id: 8453, allowances: [],
        })
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const handlers = createToolHandlers(haven)

    const agentResult = await handlers.haven_get_agent({})
    const allowancesResult = await handlers.haven_get_allowances({})
    // Both tools must actually succeed now, so the key-isolation check below runs
    // against real requests rather than a swallowed error path.
    expect(agentResult.success).toBe(true)
    expect(allowancesResult.success).toBe(true)

    expect(requests.length).toBeGreaterThan(0)
    for (const req of requests) {
      const all = `${req.url} ${req.body} ${req.headers}`
      expect(all, `read-only tool: delegate key must not appear in request to ${req.url}`)
        .not.toContain(delegateKey)
    }
  })

  // ── #3967: expected_amount on the LOCAL quote — same stop signals as hosted ──

  it('haven_quote_x402 with a matching expected_amount returns price_differs_from_expected: false', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url)
      if (u === x402PaymentRequired.resource.url) {
        return new Response(null, {
          status: 402,
          headers: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(x402PaymentRequired)) },
        })
      }
      if (u.endsWith('/machine-payments/agent')) {
        return jsonResponse({
          id: 'agt_1', name: 'Test', delegate_address: delegateAddress,
          account_address: safeAddress, chain_id: 8453, status: 'active',
          execution_rail: 'delegation',
        })
      }
      return jsonResponse({})
    })
    const haven = new HavenClient({ apiKey: 'sk_test', delegateKey, baseUrl })
    const handlers = createToolHandlers(haven)
    const quote = await handlers.haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.01', // challenge.amount.atomic = 10000 = 0.01 USDC
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    expect((quote.data as Record<string, unknown>).price_differs_from_expected).toBe(false)
    expect((quote.data as Record<string, unknown>).safe_to_continue).toBeUndefined()
  })

  it('haven_quote_x402 with a MISMATCHED expected_amount stops the agent (hosted-parity stop signals)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url)
      if (u === x402PaymentRequired.resource.url) {
        return new Response(null, {
          status: 402,
          headers: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(x402PaymentRequired)) },
        })
      }
      if (u.endsWith('/machine-payments/agent')) {
        return jsonResponse({
          id: 'agt_1', name: 'Test', delegate_address: delegateAddress,
          account_address: safeAddress, chain_id: 8453, status: 'active',
          execution_rail: 'delegation',
        })
      }
      return jsonResponse({})
    })
    const haven = new HavenClient({ apiKey: 'sk_test', delegateKey, baseUrl })
    const handlers = createToolHandlers(haven)
    const quote = await handlers.haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '5', // wildly off the 0.01 USDC challenge
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_differs_from_expected).toBe(true)
    // #4754: the reason names the token symbol, never the contract address.
    expect(data.reason).toContain(`(${data.amount as string} ${data.token as string}) does not match`)
    expect(data.asset as string).toMatch(/^0x[0-9a-fA-F]{40}$/) // non-vacuity: the address exists to leak
    expect(data.reason).not.toContain(data.asset as string)
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(data.next_tool_omitted_reason).toBeDefined()
    // Owner decision: the reason names the deposit-address fallback's ONE
    // condition — the user's explicit go-ahead.
    expect(String(data.reason)).toContain('explicit go-ahead')
  })

  // ── #4830: a stated expected_amount is never skipped silently ──────────────

  /** A merchant advertising a standard entry (0.01) and an erc7710 one (0.025). */
  const twoEntryChallenge = {
    ...x402PaymentRequired,
    accepts: [
      ...x402PaymentRequired.accepts,
      {
        ...x402PaymentRequired.accepts[0],
        amount: '25000',
        maxAmountRequired: '25000',
        extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: ['0x4444444444444444444444444444444444444444'] },
      },
    ],
  }

  /** The cross-network USDC fixture: Base-Sepolia USDC advertised on Base mainnet. */
  const unknownDecimalsChallenge = {
    ...x402PaymentRequired,
    accepts: [
      {
        ...x402PaymentRequired.accepts[0],
        network: 'eip155:8453',
        asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      },
    ],
  }

  function stubLocalQuote(
    challenge: unknown,
    agentResponse: () => Response,
  ) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u === x402PaymentRequired.resource.url) {
        return new Response(null, {
          status: 402,
          headers: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(challenge)) },
        })
      }
      if (u.endsWith('/machine-payments/agent')) return agentResponse()
      return jsonResponse({})
    })
  }

  const delegationAgent = () =>
    jsonResponse({
      id: 'agt_1', name: 'Test', delegate_address: delegateAddress,
      account_address: safeAddress, chain_id: 8453, status: 'active',
      execution_rail: 'delegation',
    })

  it('decides a mismatch WITHOUT the agent read: one entry at 0.01, expected 0.10, read 500', async () => {
    stubLocalQuote(x402PaymentRequired, () => jsonResponse({ error: 'down' }, 500))
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.10',
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_differs_from_expected).toBe(true)
    expect(data.price_comparison_made).toBeUndefined()
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(data.next_tool_omitted_reason).toBeDefined()
  })

  it('NOT COMPARED: two entries priced differently, expected equal to exactly one, read 500', async () => {
    stubLocalQuote(twoEntryChallenge, () => jsonResponse({ error: 'down' }, 500))
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.01', // the standard entry's amount; the erc7710 one is 0.025
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    // The result SAYS the comparison was not made — by name.
    expect(data.price_comparison_made).toBe(false)
    expect(data.price_comparison_not_made_cause).toBe('agent_read_failed')
    expect(data.price_differs_from_expected).toBeUndefined()
    // No `safe_to_continue: true`, no prefilled cap, no pay step.
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_tool).toBeUndefined()
    expect(data.next_arguments).toBeUndefined()
    // The step follows the cause: a transient read failure is worth one re-quote.
    expect(data.next_action).toBe(AgentPaymentNextAction.RetryWithExplicitContext)
    expect(data.next_tool_omitted_reason).toBeDefined()
    // The quote object itself is still returned.
    expect(data.paymentRequired).toBeDefined()
    // The prose says the comparison was not made — never that the price
    // differs, and never the deposit-address fallback.
    expect(String(data.reason)).toContain('NOT compared')
    expect(String(data.reason)).not.toContain('does not match')
    expect(String(data.reason)).not.toContain('differs')
    expect(String(data.reason)).not.toContain('deposit address')
  })

  it('NOT COMPARED with a REFUSED read (401): the step stops instead of re-quoting', async () => {
    stubLocalQuote(twoEntryChallenge, () => jsonResponse({ error: 'unauthorized' }, 401))
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.01',
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_comparison_made).toBe(false)
    expect(data.price_comparison_not_made_cause).toBe('agent_read_refused')
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(data.next_arguments).toBeUndefined()
  })

  it('NOT COMPARED on UNKNOWN DECIMALS: the cross-network USDC fixture stops', async () => {
    stubLocalQuote(unknownDecimalsChallenge, delegationAgent)
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.01',
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.decimals).toBeNull()
    expect(data.price_comparison_made).toBe(false)
    expect(data.price_comparison_not_made_cause).toBe('unknown_decimals')
    expect(data.price_differs_from_expected).toBeUndefined()
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(data.next_arguments).toBeUndefined()
    expect(String(data.reason)).toContain('NOT compared')
    expect(String(data.reason)).not.toContain('does not match')
    expect(String(data.reason)).not.toContain('deposit address')
  })

  it('a stated price FINER than the token scale is a decided mismatch (hosted parity)', async () => {
    stubLocalQuote(x402PaymentRequired, delegationAgent)
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.1234567', // 7 decimals against a 6-decimal token
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.decimals).toBe(6)
    expect(data.price_differs_from_expected).toBe(true)
    expect(data.price_comparison_made).toBeUndefined()
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(data.next_arguments).toBeUndefined()
  })

  it('NOT COMPARED when no option is selected for this agent (erc7710-only merchant, legacy rail)', async () => {
    const erc7710Only = {
      ...x402PaymentRequired,
      accepts: [
        {
          ...x402PaymentRequired.accepts[0],
          extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: ['0x4444444444444444444444444444444444444444'] },
        },
      ],
    }
    stubLocalQuote(erc7710Only, () =>
      jsonResponse({
        id: 'agt_1', name: 'Test', delegate_address: delegateAddress,
        account_address: safeAddress, chain_id: 8453, status: 'active',
        execution_rail: 'legacy',
      }),
    )
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
      expected_amount: '0.01',
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_comparison_made).toBe(false)
    expect(data.price_comparison_not_made_cause).toBe('no_option_selected')
    expect(data.price_differs_from_expected).toBeUndefined()
    expect(data.safe_to_continue).toBe(false)
    expect(data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(data.next_arguments).toBeUndefined()
  })

  it('UNCHANGED: with no expected_amount no agent read is issued', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      requests.push(u)
      if (u === x402PaymentRequired.resource.url) {
        return new Response(null, {
          status: 402,
          headers: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(x402PaymentRequired)) },
        })
      }
      return jsonResponse({})
    })
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const quote = await createToolHandlers(haven).haven_quote_x402({
      url: x402PaymentRequired.resource.url,
    })
    expect(quote.success).toBe(true)
    if (!quote.success) throw new Error('quote failed')
    const data = quote.data as Record<string, unknown>
    expect(data.price_differs_from_expected).toBeUndefined()
    expect(data.price_comparison_made).toBeUndefined()
    expect(requests.some((u) => u.endsWith('/machine-payments/agent'))).toBe(false)
  })

  it('haven_get_agent returns the enriched bootstrap summary (identity + readiness + remaining)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/machine-payments/agent')) {
        return jsonResponse({
          id: 'agt_1', name: 'Test', status: 'active',
          account_address: safeAddress, delegate_address: delegateAddress, chain_id: 8453,
        })
      }
      if (u.includes('/allowances')) {
        return jsonResponse({
          agent_id: 'agt_1', account_address: safeAddress, delegate_address: delegateAddress, chain_id: 8453,
          allowances: [{
            id: 'a1', token_address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
            token_symbol: 'USDC', configured_amount: '10000', reset_period_min: 60,
            onchain: {
              amount: '10000', spent: '2500', remaining: '7500', effective_spent: '2500',
              reset_time_min: 60, last_reset_min: 100, nonce: 7, is_reset_pending: false,
            },
          }],
        })
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    const result = await createToolHandlers(haven).haven_get_agent({})

    expect(result.success).toBe(true)
    if (!result.success) throw new Error('expected success')
    const data = result.data as { id: string; readiness: string; allowances: Array<Record<string, unknown>> }
    expect(data.id).toBe('agt_1')
    expect(data.readiness).toBe('ready')
    expect(data.allowances[0]).toMatchObject({
      tokenSymbol: 'USDC',
      remainingAtomic: '7500',
      remainingDisplay: '0.0075 USDC',
    })
  })

  it('#4721: haven_get_agent carries the agent\'s passport reference', async () => {
    const uid = '0x' + 'ab'.repeat(32)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/machine-payments/agent')) {
        return jsonResponse({
          id: 'agt_1', name: 'Test', status: 'active', account_address: safeAddress,
          delegate_address: delegateAddress, chain_id: 8453, execution_rail: 'delegation',
          passport: { attestation_uid: uid, chain_id: 84532 },
        })
      }
      if (u.includes('/allowances')) {
        return jsonResponse({
          agent_id: 'agt_1', account_address: safeAddress, delegate_address: delegateAddress,
          chain_id: 8453, allowances: [],
        })
      }
      return jsonResponse({ task_budgets: [] })
    })
    const handlers = createToolHandlers(new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl }))
    const result = await handlers.haven_get_agent({})
    expect(result.success).toBe(true)
    if (!result.success) throw new Error('expected success')
    expect((result.data as { passport: unknown }).passport).toEqual({ attestationUid: uid, chainId: 84532 })
  })

  it('#3772: haven_get_agent and haven_get_allowances carry supersededBy with the warning, null otherwise', async () => {
    const mark = { agent_id: '11111111-2222-4333-8444-555555555555', superseded_at: '2026-10-13T10:00:00.000Z' }
    const serve = (superseded: typeof mark | undefined) =>
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const u = String(url)
        const extra = superseded ? { superseded_by: superseded } : {}
        if (u.endsWith('/machine-payments/agent')) {
          return jsonResponse({
            id: 'agt_1', name: 'Test', status: 'active', account_address: safeAddress,
            delegate_address: delegateAddress, chain_id: 8453, execution_rail: 'delegation', ...extra,
          })
        }
        if (u.includes('/allowances')) {
          return jsonResponse({
            agent_id: 'agt_1', account_address: safeAddress, delegate_address: delegateAddress,
            chain_id: 8453, allowances: [], ...extra,
          })
        }
        return jsonResponse({ task_budgets: [] })
      })
    type Marked = { supersededBy: { replacementAgentId: string; warning: string; nextAction: string } | null }
    const run = async (): Promise<[Marked, Marked]> => {
      const handlers = createToolHandlers(new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl }))
      const agent = await handlers.haven_get_agent({})
      const allowances = await handlers.haven_get_allowances({})
      if (!agent.success || !allowances.success) throw new Error('expected success')
      return [agent.data as Marked, allowances.data as Marked]
    }

    serve(mark)
    for (const data of await run()) {
      expect(data.supersededBy).toMatchObject({ replacementAgentId: mark.agent_id, nextAction: 'stop_and_tell_user' })
      expect(data.supersededBy?.warning).toContain('still running as the old agent')
    }
    vi.restoreAllMocks()
    serve(undefined)
    for (const data of await run()) expect(data.supersededBy).toBeNull()
  })

  it('negative control: assertNoDelegateKeyLeak fails when the key is present', () => {
    // Without these the non-custody assertion could be silently weakened
    // (e.g. comparing against a stripped version of the key) and still pass.
    // Each case targets a different leak path the helper claims to cover.
    const unprefixed = delegateKey.slice(2)
    const cases: Array<{ label: string; req: CapturedRequest }> = [
      { label: 'URL query', req: { url: `https://haven.example/leak?k=${delegateKey}` } },
      { label: 'string body', req: { url: 'https://haven.example/x', init: { body: `{"key":"${delegateKey}"}` } } },
      { label: 'plain-object header value', req: { url: 'https://haven.example/x', init: { headers: { 'X-Leak': delegateKey } } } },
      { label: 'plain-object header name', req: { url: 'https://haven.example/x', init: { headers: { [delegateKey]: '1' } } } },
      { label: 'Headers instance value', req: { url: 'https://haven.example/x', init: { headers: new Headers([['X-Leak', delegateKey]]) } } },
      { label: 'Headers instance name', req: { url: 'https://haven.example/x', init: { headers: new Headers([[`x-${delegateKey.toLowerCase()}`, '1']]) } } },
      { label: 'header-array tuples', req: { url: 'https://haven.example/x', init: { headers: [['X-Leak', delegateKey]] } } },
      { label: 'URL-encoded variant', req: { url: `https://haven.example/leak?k=${encodeURIComponent(delegateKey)}` } },
      { label: 'unprefixed hex (ABI encoder style)', req: { url: 'https://haven.example/x', init: { body: `{"k":"${unprefixed}"}` } } },
      { label: 'uppercased hex', req: { url: 'https://haven.example/x', init: { body: `{"k":"${delegateKey.toUpperCase()}"}` } } },
      { label: 'URLSearchParams body value', req: { url: 'https://haven.example/x', init: { body: new URLSearchParams({ key: delegateKey }) } } },
    ]
    for (const { label, req } of cases) {
      expect(
        () => assertNoDelegateKeyLeak([req], delegateKey),
        `should detect leak in: ${label}`,
      ).toThrow()
    }
  })

  it('negative control: assertNoDelegateKeyLeak loudly rejects unknown body shapes', () => {
    // If a future SDK switches a Haven call to a body shape this helper
    // doesn't inspect (Blob, FormData, ReadableStream, Uint8Array), it must
    // fail loudly rather than green-light the call. The test confirms the
    // helper throws on unknown shapes instead of silently passing.
    const blob = new Blob([delegateKey])
    expect(() =>
      assertNoDelegateKeyLeak(
        [{ url: 'https://haven.example/x', init: { body: blob } }],
        delegateKey,
      ),
    ).toThrow(/does not yet inspect body of type/)
  })

})

describe('haven_send', () => {
  const SEND_DELEGATE_KEY = '0x' + 'b'.repeat(64)
  // #3271: a real, self-consistent PackedUserOperation — a bare hash with no
  // signature_scheme is no longer signable (pay() refuses a missing scheme,
  // and the client's own binding check refuses an inconsistent one).
  const { typedData: SEND_TYPED_DATA, payloadHash: SEND_SIGN_HASH } = buildUserOpSignData(SEND_DELEGATE_KEY)

  function sendHandlers() {
    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      baseUrl: 'http://haven.test',
      delegateKey: SEND_DELEGATE_KEY,
    })
    return createToolHandlers(haven)
  }

  it('sends USDC in-budget: signs locally and confirms', async () => {
    const requests: CapturedRequest[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      requests.push({ url: String(url), init })
      const path = new URL(String(url)).pathname
      // POST /payments → intent
      if (path === '/payments' && (!init?.method || init.method === 'POST')) {
        return jsonResponse({
          payment_id: 'send_1',
          status: 'pending_signature',
          expires_at: '2099-01-01T00:00:00.000Z',
          sign_data: {
            hash: SEND_SIGN_HASH,
            signature_scheme: 'eip712_userop',
            typed_data: SEND_TYPED_DATA,
            components: {},
          },
        }, 201)
      }
      // POST /payments/send_1/sign → submit signature
      if (path.endsWith('/sign')) {
        return jsonResponse({ payment_id: 'send_1', status: 'confirmed', tx_hash: '0xtx' })
      }
      // GET /payments/send_1 → waitForConfirmation poll
      if (path === '/payments/send_1' && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ payment_id: 'send_1', status: 'confirmed', tx_hash: '0xtx' })
      }
      return jsonResponse({})
    })

    const result = await sendHandlers().haven_send({
      asset: 'USDC',
      recipient: '0xRecipient',
      amount: '5.00',
    })

    expect(result.success).toBe(true)
    if (result.success) {
      expect((result.data as any).status).toBe('confirmed')
      expect((result.data as any).tx_hash).toBe('0xtx')
    }

    // Only { signature } was sent to Haven — no key material in transit.
    const signCall = requests.find((r) => r.url.includes('/sign'))
    const signBody = JSON.parse(signCall?.init?.body as string ?? '{}')
    expect(Object.keys(signBody)).toEqual(['signature'])
    expect(JSON.stringify(requests)).not.toContain(SEND_DELEGATE_KEY)
  })

  it('returns pending_approval for over-allowance send', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/payments')) {
        return jsonResponse({
          payment_id: 'send_over',
          status: 'pending_approval',
          expires_at: '2099-01-01T00:00:00.000Z',
        }, 202)
      }
      return jsonResponse({})
    })

    const result = await sendHandlers().haven_send({
      asset: 'USDC',
      recipient: '0xRecipient',
      amount: '9999',
    })

    expect(result.success).toBe(true)
    if (result.success) {
      expect((result.data as any).status).toBe('pending_approval')
    }
  })

  it('rejects unknown asset at schema level before any network call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await sendHandlers().haven_send({
      asset: 'DOGE',
      recipient: '0xRecipient',
      amount: '1',
    })
    expect(result.success).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('haven_pay_mcp_tool', () => {
  const MCP_DELEGATE_KEY = '0x' + 'c'.repeat(64)
  // #3283: the funding-leg UserOp must come from THIS block's delegate key's own account.
  const { typedData: MCP_USEROP_TYPED_DATA, payloadHash: MCP_USEROP_HASH } = buildFundingLegSignData(MCP_DELEGATE_KEY)
  const MCP_MERCHANT_URL = 'https://mcp.merchant.example/mcp'
  const SIGN_HASH = `0x${'cc'.repeat(32)}`

  function mcpHandlers() {
    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      baseUrl: 'http://haven.test',
      delegateKey: MCP_DELEGATE_KEY,
    })
    return createToolHandlers(haven)
  }

  it('calls a free MCP tool and returns the merchant result', async () => {
    const merchantResult = { type: 'text', text: 'Hello from MCP merchant' }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const urlStr = String(url)
      // MCP initialize handshake
      if (urlStr === MCP_MERCHANT_URL && (!init?.body || JSON.parse(init.body as string).method === 'initialize')) {
        return new Response(
          'data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"test"}}}\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sess-abc' } },
        )
      }
      // tools/call request — free (200)
      if (urlStr === MCP_MERCHANT_URL) {
        const body = JSON.parse(init?.body as string ?? '{}')
        if (body.method === 'tools/call') {
          return new Response(
            `data: {"jsonrpc":"2.0","id":"${body.id}","result":${JSON.stringify(merchantResult)}}\n\n`,
            { status: 200, headers: { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sess-abc' } },
          )
        }
      }
      return jsonResponse({})
    })

    const result = await mcpHandlers().haven_pay_mcp_tool({
      merchant_url: MCP_MERCHANT_URL,
      tool_name: 'create_text',
      arguments: { prompt: 'Hello' },
    })

    expect(result.success).toBe(true)
    if (result.success) {
      const data = result.data as any
      expect(data.status).toBe(200)
      expect(JSON.stringify(data.body)).toContain('Hello from MCP merchant')
    }
  })

  it('pays via x402 when merchant returns 402 and returns the tool result', async () => {
    const PAYMENT_REQUIRED_HEADER = btoa(JSON.stringify(x402PaymentRequired))
    const requests: CapturedRequest[] = []
    // Count merchant tools/call hits so we return 402 on the first hit and
    // success on the retry after payment.
    let merchantToolsCallCount = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const urlStr = String(url)
      const path = new URL(urlStr).pathname
      requests.push({ url: urlStr, init })

      if (urlStr === MCP_MERCHANT_URL) {
        const bodyStr = typeof init?.body === 'string' ? init.body : undefined
        const bodyJson = bodyStr ? JSON.parse(bodyStr) : {}

        // MCP initialize/notifications — return session header
        if (!bodyStr || bodyJson.method === 'initialize' || bodyJson.method === 'notifications/initialized') {
          return new Response(
            'data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"test"}}}\n\n',
            { status: 200, headers: { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sess-mcp1' } },
          )
        }

        // tools/call: first hit → 402, second hit → paid result
        if (bodyJson.method === 'tools/call') {
          merchantToolsCallCount++
          if (merchantToolsCallCount === 1) {
            const res = new Response('Payment required', {
              status: 402,
              headers: { 'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER },
            })
            res.clone = () => new Response('Payment required', {
              status: 402,
              headers: { 'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER },
            })
            return res
          }
          return new Response(
            `data: {"jsonrpc":"2.0","id":"${bodyJson.id}","result":{"type":"text","text":"Paid result"}}\n\n`,
            { status: 200, headers: { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sess-mcp1' } },
          )
        }
      }

      // Haven API: POST /x402 → AllowanceModule funding intent
      // (SDK calls this after signing the EIP-3009 header locally)
      if (path === '/x402') {
        return jsonResponse({
          payment_id: 'mcp_x402_1',
          status: 'pending_signature',
          expires_at: '2099-01-01T00:00:00.000Z',
          sign_data: {
            hash: MCP_USEROP_HASH,
            signature_scheme: 'eip712_userop',
            typed_data: MCP_USEROP_TYPED_DATA,
            components: { payer_account: '0xSafe', token: '0xToken', to: '0xTo', amount: '10000', payment_token: '0x0', payment: '0', nonce: 1 },
          },
        }, 201)
      }
      // POST /payments/{id}/sign → confirmed
      if (path.endsWith('/sign')) {
        return jsonResponse({ payment_id: 'mcp_x402_1', status: 'confirmed', tx_hash: '0xtx_mcp' })
      }

      return jsonResponse({})
    })

    const result = await mcpHandlers().haven_pay_mcp_tool({
      merchant_url: MCP_MERCHANT_URL,
      tool_name: 'create_text',
      arguments: { prompt: 'Write me a haiku' },
    })

    expect(result.success).toBe(true)
    if (result.success) {
      const data = result.data as any
      expect(data.status).toBe(200)
      expect(JSON.stringify(data.body)).toContain('Paid result')
    }
    expect(merchantToolsCallCount).toBe(2) // probe 402 + paid retry
    // Signing key never leaked to the network
    expect(JSON.stringify(requests)).not.toContain(MCP_DELEGATE_KEY)
  })

  it('rejects invalid merchant_url at schema level', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await mcpHandlers().haven_pay_mcp_tool({
      merchant_url: 'not-a-url',
      tool_name: 'create_text',
    })
    expect(result.success).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

// ── #1301: bounded same-origin merchant endpoint discovery (local parity with
// mcp-server's #1271) ─────────────────────────────────────────────────────────

describe('merchant MCP endpoint discovery (#1301)', () => {
  const DISCOVERY_DELEGATE_KEY = '0x' + 'e'.repeat(64)
  // #3283: the funding-leg UserOp must come from THIS block's delegate key's own account.
  const { typedData: DISCOVERY_USEROP_TYPED_DATA, payloadHash: DISCOVERY_USEROP_HASH } = buildFundingLegSignData(DISCOVERY_DELEGATE_KEY)
  const DISCOVERY_SIGN_HASH = `0x${'ee'.repeat(32)}`
  const PAYMENT_REQUIRED_HEADER = btoa(JSON.stringify(x402PaymentRequired))

  function discoveryHandlers() {
    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      baseUrl: 'http://haven.test',
      delegateKey: DISCOVERY_DELEGATE_KEY,
    })
    return createToolHandlers(haven)
  }

  /**
   * Installs a fetch stub keyed on exact `METHOD url`, with one exception:
   * any request whose JSON-RPC body names `method: 'initialize'` (the MCP
   * session handshake `haven.fetch()` runs up front for a `/mcp`-suffixed
   * URL) is answered with a plain 200 and no `mcp-session-id` header, which
   * the SDK treats as "not an MCP session" and silently falls back to
   * standard x402 — keeping these fixtures focused on discovery, not the
   * MCP transport layer (covered elsewhere in this file).
   */
  function installDiscoveryFetch(
    routes: Record<string, { status: number; body?: unknown; headers?: Record<string, string> } | ((hitCount: number) => { status: number; body?: unknown; headers?: Record<string, string> })>,
  ): { url: string; method: string }[] {
    const calls: { url: string; method: string }[] = []
    const hitCounts: Record<string, number> = {}
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: unknown, init: RequestInit = {}) => {
      const urlStr = String(url)
      const method = (init.method ?? 'GET').toUpperCase()
      calls.push({ url: urlStr, method })
      const bodyStr = typeof init.body === 'string' ? init.body : undefined
      let bodyJson: Record<string, unknown> | undefined
      if (bodyStr) {
        try {
          bodyJson = JSON.parse(bodyStr)
        } catch {
          bodyJson = undefined
        }
      }
      if (bodyJson?.method === 'initialize') {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      const key = `${method} ${urlStr}`
      hitCounts[key] = (hitCounts[key] ?? 0) + 1
      const raw = routes[key]
      const def = typeof raw === 'function' ? raw(hitCounts[key]) : raw
      if (!def) {
        return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(def.body ?? {}), {
        status: def.status,
        headers: { 'Content-Type': 'application/json', ...(def.headers ?? {}) },
      })
    })
    return calls
  }

  function havenPaymentRoutes(paymentId: string) {
    return {
      'POST http://haven.test/x402': {
        status: 201,
        body: {
          payment_id: paymentId,
          status: 'pending_signature',
          expires_at: '2099-01-01T00:00:00.000Z',
          sign_data: {
            hash: DISCOVERY_USEROP_HASH,
            signature_scheme: 'eip712_userop',
            typed_data: DISCOVERY_USEROP_TYPED_DATA,
            components: {
              payer_account: '0xSafe',
              token: '0xToken',
              to: '0xTo',
              amount: '10000',
              payment_token: '0x0',
              payment: '0',
              nonce: 1,
            },
          },
        },
      },
      [`POST http://haven.test/payments/${paymentId}/sign`]: {
        status: 200,
        body: { payment_id: paymentId, status: 'confirmed', tx_hash: '0xtx_discovery' },
      },
    }
  }

  it('resolves a base URL through /.well-known and returns the RESOLVED merchant_url', async () => {
    const calls = installDiscoveryFetch({
      'POST http://merchant.test/': { status: 404, body: { error: 'Not found' } },
      'GET http://merchant.test/.well-known/haven-demo-merchant': {
        status: 200,
        body: { name: 'Haven Demo Merchant', mcp_url: 'http://merchant.test/mcp' },
      },
      'POST http://merchant.test/mcp': (hit) =>
        hit === 1
          ? { status: 402, headers: { 'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER } }
          : { status: 200, body: { ok: true, result: 'paid' } },
      ...havenPaymentRoutes('mcp_disc_resolve'),
    })

    const result = await discoveryHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/',
      tool_name: 'buy_vpn',
      arguments: { plan: 'basic' },
    })

    expect(result.success).toBe(true)
    if (!result.success) throw new Error('expected success')
    const data = result.data as { merchant_url: string; merchant_url_discovered_from?: string }
    expect(data.merchant_url).toBe('http://merchant.test/mcp')
    expect(data.merchant_url_discovered_from).toBe('http://merchant.test/')
    expect(calls.some((c) => c.url.includes('.well-known'))).toBe(true)
  })

  it('does NOT run discovery when the exact endpoint answers 402', async () => {
    const calls = installDiscoveryFetch({
      'POST http://merchant.test/mcp': (hit) =>
        hit === 1
          ? { status: 402, headers: { 'PAYMENT-REQUIRED': PAYMENT_REQUIRED_HEADER } }
          : { status: 200, body: { ok: true, result: 'paid' } },
      ...havenPaymentRoutes('mcp_disc_shortcircuit'),
    })

    const result = await discoveryHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/mcp',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(true)
    if (!result.success) throw new Error('expected success')
    const data = result.data as { merchant_url: string; merchant_url_discovered_from?: string }
    expect(data.merchant_url).toBe('http://merchant.test/mcp')
    expect(data.merchant_url_discovered_from).toBeUndefined()
    expect(calls.some((c) => c.url.includes('.well-known'))).toBe(false)
  })

  it('fails with actionable guidance when no discovery document exists', async () => {
    installDiscoveryFetch({
      'POST http://merchant.test/': { status: 404, body: { error: 'Not found' } },
      'GET http://merchant.test/.well-known/haven-demo-merchant': { status: 404, body: {} },
      'GET http://merchant.test/': { status: 404, body: {} },
    })

    const result = await discoveryHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect(result.message).toMatch(/No same-origin discovery document/)
    expect(result.message).toMatch(/<origin>\/mcp/)
  })

  it('REFUSES an off-origin mcp_url — never even fetches it (SSRF bound)', async () => {
    const calls = installDiscoveryFetch({
      'POST http://merchant.test/': { status: 404, body: { error: 'Not found' } },
      'GET http://merchant.test/.well-known/haven-demo-merchant': {
        status: 200,
        body: { mcp_url: 'http://evil.example/mcp' },
      },
      'GET http://merchant.test/': {
        status: 200,
        body: { mcp_url: 'http://evil.example/mcp' },
      },
    })

    const result = await discoveryHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    expect(calls.some((c) => c.url.includes('evil.example'))).toBe(false)
  })

  it('bounds discovery fetches to the fixed same-origin path set even on a plain merchant failure', async () => {
    const calls = installDiscoveryFetch({
      'POST http://merchant.test/mcp': { status: 500, body: { error: 'boom' } },
      'GET http://merchant.test/.well-known/haven-demo-merchant': { status: 404, body: {} },
      'GET http://merchant.test/': { status: 404, body: {} },
    })

    const result = await discoveryHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/mcp',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    const fetched = calls.map((c) => c.url)
    expect(
      fetched.every(
        (u) =>
          u.startsWith('http://merchant.test/mcp') ||
          u === 'http://merchant.test/.well-known/haven-demo-merchant' ||
          u === 'http://merchant.test/',
      ),
    ).toBe(true)
  })
})

// ── #2983: local-runtime parity for the demo merchant's own `merchant_not_ready`
// capacity refusal (hosted counterpart: mcp-server's `merchantNotReadyErrorFor`,
// #2979) ───────────────────────────────────────────────────────────────────────

describe('haven_pay_mcp_tool: merchant_not_ready parity (#2983)', () => {
  const NOT_READY_DELEGATE_KEY = '0x' + 'd'.repeat(64)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function notReadyHandlers() {
    const haven = new HavenClient({
      apiKey: 'sk_agent_test',
      baseUrl: 'http://haven.test',
      delegateKey: NOT_READY_DELEGATE_KEY,
    })
    return createToolHandlers(haven)
  }

  function installFetch(
    routes: Record<string, { status: number; body?: unknown }>,
  ): { url: string; method: string }[] {
    const calls: { url: string; method: string }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: unknown, init: RequestInit = {}) => {
      const urlStr = String(url)
      const method = (init.method ?? 'GET').toUpperCase()
      calls.push({ url: urlStr, method })
      const bodyStr = typeof init.body === 'string' ? init.body : undefined
      let bodyJson: Record<string, unknown> | undefined
      if (bodyStr) {
        try {
          bodyJson = JSON.parse(bodyStr)
        } catch {
          bodyJson = undefined
        }
      }
      if (bodyJson?.method === 'initialize') {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      const key = `${method} ${urlStr}`
      const def = routes[key]
      if (!def) {
        return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(def.body ?? {}), {
        status: def.status,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    return calls
  }

  it('a 503 { error: "merchant_not_ready" } body is reported as MERCHANT_NOT_READY, never as a discovery miss', async () => {
    const calls = installFetch({
      'POST http://merchant.test/mcp': {
        status: 503,
        body: { error: 'merchant_not_ready', reason_code: 'fail_floor_reached', settlements_remaining: 0, retry_after_s: 30 },
      },
    })

    const result = await notReadyHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/mcp',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect(result.code).toBe('MERCHANT_NOT_READY')
    expect(result.nextAction).toBe('stop_and_tell_user')
    expect(result.retry_with_new_quote).toBe(true)
    expect(result.message).toMatch(/reason_code: fail_floor_reached/)
    expect(result.message).toMatch(/Retry after approximately 30s/)
    // #3834: every other reason keeps the generic next-step reason.
    expect(result.next_tool_omitted_reason).toBe(
      'the merchant needs to recover first; re-quote after the retry_after_s in the message',
    )
    expect(result.message).not.toMatch(/discovery document/)
    // Never spent the discovery retry — the merchant's own reason is
    // conclusive, no need to probe .well-known or same-origin `/`.
    expect(calls.some((c) => c.url.includes('.well-known'))).toBe(false)
  })

  // #3834: out of gas recovers only when the operator tops the merchant's
  // settlement wallet up. The literal below is the SAME one the hosted test
  // pins (packages/mcp-server/src/tools/catalog-purchase.test.ts) — that pair
  // is the hosted/local parity check.
  it('out of gas: the exact operator-top-up sentence, with the floor (#3834)', async () => {
    installFetch({
      'POST http://merchant.test/mcp': {
        status: 503,
        body: {
          error: 'merchant_not_ready',
          reason_code: 'settlement_wallet_out_of_gas',
          settlements_remaining: 11,
          fail_floor: 12,
          retry_after_s: 60,
          recovery: 'operator_top_up',
        },
      },
    })
    const result = await notReadyHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/mcp',
      tool_name: 'buy_vpn',
    })
    if (result.success) throw new Error('expected failure')
    expect(result.code).toBe('MERCHANT_NOT_READY')
    expect(result.retry_with_new_quote).toBe(true)
    // Same literal the hosted test pins for next_tool_omitted_reason.
    expect(result.next_tool_omitted_reason).toBe(
      "the merchant's operator must top up its settlement wallet first; re-quote after that",
    )
    expect(result.message).toBe(
      "The merchant refused this call: its settlement wallet is out of gas (reason_code: settlement_wallet_out_of_gas). It has gas for 11 more settlements and refuses new payments below 12 (settlements_remaining: 11, fail_floor: 12). No payment was created. The merchant's operator must top up its settlement wallet; until then every retry is refused again. Tell the user, and re-quote once the merchant has been topped up.",
    )
  })

  // #2987 review: the mapping also runs on the retry against a DISCOVERED
  // endpoint — a base URL that 404s, resolves through .well-known, and then
  // answers merchant_not_ready at the real /mcp. Mutation target: dropping the
  // post-discovery check reports this as a discovery miss at the discovered
  // endpoint.
  it('a merchant_not_ready 503 at the DISCOVERED endpoint is still MERCHANT_NOT_READY', async () => {
    const calls = installFetch({
      'POST http://merchant.test/': { status: 404, body: { error: 'Not found' } },
      'GET http://merchant.test/.well-known/haven-demo-merchant': {
        status: 200,
        body: { name: 'Haven Demo Merchant', mcp_url: 'http://merchant.test/mcp' },
      },
      'POST http://merchant.test/mcp': {
        status: 503,
        body: { error: 'merchant_not_ready', reason_code: 'fail_floor_reached', settlements_remaining: 0, retry_after_s: 30 },
      },
    })

    const result = await notReadyHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect(result.code).toBe('MERCHANT_NOT_READY')
    expect(result.message).not.toMatch(/DISCOVERED endpoint|discovery document/)
    expect(result.message).toMatch(/reason_code: fail_floor_reached/)
    expect(calls.some((c) => c.url.includes('.well-known'))).toBe(true)
  })

  it('negative pin: a bare 503 (no matching body) keeps today\'s discovery path, not MERCHANT_NOT_READY', async () => {
    installFetch({
      'POST http://merchant.test/mcp': { status: 503, body: { error: 'service_unavailable' } },
      'GET http://merchant.test/.well-known/haven-demo-merchant': { status: 404, body: {} },
      'GET http://merchant.test/': { status: 404, body: {} },
    })

    const result = await notReadyHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/mcp',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect(result.code).not.toBe('MERCHANT_NOT_READY')
    expect(result.message).toMatch(/No same-origin discovery document/)
  })

  it('negative pin: a non-JSON 503 body keeps today\'s discovery path, not MERCHANT_NOT_READY', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: unknown, init: RequestInit = {}) => {
      const urlStr = String(url)
      const bodyStr = typeof init.body === 'string' ? init.body : undefined
      let bodyJson: Record<string, unknown> | undefined
      if (bodyStr) {
        try {
          bodyJson = JSON.parse(bodyStr)
        } catch {
          bodyJson = undefined
        }
      }
      if (bodyJson?.method === 'initialize') {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (urlStr === 'http://merchant.test/mcp') {
        return new Response('<html>Service Unavailable</html>', { status: 503, headers: { 'Content-Type': 'text/html' } })
      }
      return new Response(JSON.stringify({}), { status: 404, headers: { 'Content-Type': 'application/json' } })
    })

    const result = await notReadyHandlers().haven_pay_mcp_tool({
      merchant_url: 'http://merchant.test/mcp',
      tool_name: 'buy_vpn',
    })

    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect(result.code).not.toBe('MERCHANT_NOT_READY')
    expect(result.message).toMatch(/No same-origin discovery document/)
  })
})

// ── #318 Tool selection clarity ───────────────────────────────────────────────

describe('Tool selection errors (#318)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function baseHandlers() {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    return createToolHandlers(haven)
  }

  // ── haven_quote_x402 WRONG_RAIL ──────────────────────────────────────────

  it('haven_quote_x402: a MACHINE-PAYMENT-CHALLENGE response is a plain error, no dead tool suggestion (#1328)', async () => {
    // #1328: nothing in Haven produces this header anymore (the mpp_demo
    // route it identified is retired) — quoteX402's defensive guard still
    // refuses it, but the old WRONG_RAIL redirect to the now-deleted
    // haven_quote_mpp is gone. Any surviving MACHINE-PAYMENT-CHALLENGE
    // responder (there should be none) now just produces a generic error.
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Payment required', {
        status: 402,
        headers: { 'MACHINE-PAYMENT-CHALLENGE': btoa(JSON.stringify(challenge)) },
      }),
    )

    const result = await baseHandlers().haven_quote_x402({ url: 'https://merchant.example/paid' })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.code).not.toBe('WRONG_RAIL')
      expect(result.suggested_tool).not.toBe('haven_quote_mpp')
    }
  })

  // ── haven_pay_x402_quote WRONG_TOOL ─────────────────────────────────────

  it('haven_pay_x402_quote: returns WRONG_TOOL when quote is null', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await baseHandlers().haven_pay_x402_quote({ quote: null })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.code).toBe('WRONG_TOOL')
      expect(result.suggested_tool).toBe('haven_quote_x402')
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('haven_pay_x402_quote: returns WRONG_TOOL when quote is missing paymentRequired', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await baseHandlers().haven_pay_x402_quote({ quote: { rail: 'x402' } })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.code).toBe('WRONG_TOOL')
      expect(result.suggested_tool).toBe('haven_quote_x402')
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('haven_pay_x402_quote: an mpp-shaped quote is just "missing paymentRequired" now, no MPP tool suggestion (#1328)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const mppShapedQuote = { rail: 'mpp', challenge, amountAtomic: '10000' }
    const result = await baseHandlers().haven_pay_x402_quote({ quote: mppShapedQuote })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.code).toBe('WRONG_TOOL')
      expect(result.suggested_tool).toBe('haven_quote_x402')
      expect(result.suggested_tool).not.toBe('haven_pay_mpp_challenge')
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // ── haven_resume_x402_payment: mpp resume_state is retired, not a redirect ──

  it('haven_resume_x402_payment: an mpp-rail resume_state is a plain state mismatch, no dead tool suggestion (#1328)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const mppState = { rail: 'mpp', paymentId: 'pay-mpp-1', challenge }
    const result = await baseHandlers().haven_resume_x402_payment({ resume_state: mppState })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.suggested_tool).not.toBe('haven_resume_mpp_payment')
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // ── Cross-cutting: structured errors have no network side effects ─────────

  it('WRONG_TOOL errors never make network calls (no false charges)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const handlers = baseHandlers()

    // All of these should be caught before any HTTP request
    await handlers.haven_pay_x402_quote({ quote: null })
    await handlers.haven_pay_x402_quote({ quote: { rail: 'mpp', challenge } })
    await handlers.haven_resume_x402_payment({ resume_state: { rail: 'mpp' } })

    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('no longer exposes haven_quote_mpp / haven_pay_mpp_challenge / haven_resume_mpp_payment handlers (#1328)', () => {
    const handlers = baseHandlers()
    expect((handlers as Record<string, unknown>).haven_quote_mpp).toBeUndefined()
    expect((handlers as Record<string, unknown>).haven_pay_mpp_challenge).toBeUndefined()
    expect((handlers as Record<string, unknown>).haven_resume_mpp_payment).toBeUndefined()
  })
})

describe('haven_discover_tools (#349)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const catalogEntries = [
    {
      id: 'cat-mcp', name: 'Text generation', description: 'd', category: 'media',
      resource_url: 'https://mcp.merchant.example/mcp', rail: 'x402', protocol: 'mcp',
      tool_name: 'create_text', tool_arguments: { prompt: 'hello' },
      price_display: '$0.01 USDC', price_atomic: '10000',
      asset: 'USDC', network: 'eip155:8453', status: 'active', verified_at: '2026-06-10T00:00:00.000Z',
    },
    {
      id: 'cat-http', name: 'Paid API', description: 'd', category: 'data',
      resource_url: 'https://api.merchant.example/paid', rail: 'x402', protocol: 'http',
      tool_name: null, price_display: '$0.02 USDC', price_atomic: '20000',
      asset: 'USDC', network: 'eip155:8453', status: 'active', verified_at: null,
    },
    {
      // #3113 review: an MCP row without tool_name — haven_pay_mcp_tool
      // requires tool_name, so no verbatim hint exists for it.
      id: 'cat-mcp-degraded', name: 'Unnamed MCP tool', description: 'd', category: 'media',
      resource_url: 'https://mcp.merchant.example/mcp', rail: 'x402', protocol: 'mcp',
      tool_name: null, price_display: '$0.01 USDC', price_atomic: '10000',
      asset: 'USDC', network: 'eip155:8453', status: 'degraded', verified_at: null,
    },
    {
      id: 'cat-mpp', name: 'MPP resource', description: 'd', category: 'demo',
      resource_url: 'https://api.merchant.example/mpp', rail: 'mpp', protocol: 'http',
      tool_name: null, price_display: '$0.01 USDC', price_atomic: '10000',
      asset: 'USDC', network: 'eip155:8453', status: 'degraded', verified_at: null,
    },
  ]

  function handlers() {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    return createToolHandlers(haven)
  }

  it('returns catalog entries with the correct suggested_tool per rail and protocol', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ entries: catalogEntries }),
    )

    const result = await handlers().haven_discover_tools({})
    expect(result.success).toBe(true)
    const data = (result as { data: Array<Record<string, unknown>> }).data

    expect(data).toHaveLength(4)
    expect(data[0]).toMatchObject({
      id: 'cat-mcp',
      suggested_tool: 'haven_pay_mcp_tool',
      tool_arguments: { prompt: 'hello' },
    })
    // #5256: a plain-HTTP row is quoted before it is paid.
    expect(data[1]).toMatchObject({ id: 'cat-http', suggested_tool: 'haven_quote_x402' })
    // #3100 (epic #3105, decision 4): the hint carries arguments the suggested
    // tool accepts VERBATIM, spelled in that tool's vocabulary — and the
    // parity check below is the property, not the two literals.
    expect(data[0].suggested_arguments).toEqual({
      merchant_url: 'https://mcp.merchant.example/mcp',
      tool_name: 'create_text',
      arguments: { prompt: 'hello' },
    })
    expect(data[1].suggested_arguments).toEqual({ url: 'https://api.merchant.example/paid' })
    for (const entry of data as Array<{ suggested_tool?: keyof typeof toolSchemas; suggested_arguments?: unknown }>) {
      if (!entry.suggested_tool) continue
      const parsed = z.object(toolSchemas[entry.suggested_tool]).strict().safeParse(entry.suggested_arguments)
      expect(parsed.success, `${entry.suggested_tool} refuses its own discovery hint`).toBe(true)
    }
    // #3113 review: a row without tool_name gets no hint (its tool would refuse
    // one) and says why — never a hint that fails on the first hop.
    expect(data[2]).toMatchObject({ id: 'cat-mcp-degraded', status: 'degraded' })
    expect(data[2]).not.toHaveProperty('suggested_tool')
    expect(data[2]).not.toHaveProperty('suggested_arguments')
    expect(String(data[2].suggested_tool_omitted_reason)).toContain('tool_name')
    // #1328: the 'mpp' rail's suggested_tool fallback no longer names a
    // deleted tool — it now matches the plain-HTTP x402 case (unreachable in
    // practice today; the only-ever 'mpp' catalog row is delisted).
    expect(data[3]).toMatchObject({ id: 'cat-mpp', suggested_tool: 'haven_quote_x402', status: 'degraded' })
    // #5256: no row here carries an example body, so none is marked.
    for (const entry of data) expect(entry).not.toHaveProperty('example_arguments')

    // read-only: exactly one request, a GET to /catalog, nothing else
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${baseUrl}/catalog`)
  })

  it('carries asset_transfer_methods and the funding_leg_expected hint like the hosted surface (#3839)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        entries: [
          { ...catalogEntries[0], id: 'a', asset_transfer_methods: 'eip3009,erc7710' },
          { ...catalogEntries[0], id: 'b', asset_transfer_methods: 'eip3009' },
          { ...catalogEntries[0], id: 'c', asset_transfer_methods: null },
          { ...catalogEntries[0], id: 'd' },
        ],
      }),
    )
    const result = await handlers().haven_discover_tools({})
    const data = (result as { data: Array<Record<string, unknown>> }).data
    expect(data.map((e) => [e.id, e.asset_transfer_methods, e.funding_leg_expected])).toEqual([
      ['a', 'eip3009,erc7710', false],
      ['b', 'eip3009', true],
      ['c', null, 'unknown'],
      ['d', null, 'unknown'],
    ])
  })

  it('forwards category and rail filters as query parameters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ entries: [] }),
    )

    await handlers().haven_discover_tools({ category: 'media', rail: 'x402' })
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${baseUrl}/catalog?category=media&rail=x402`)
  })

  it('forwards a product search without making a payment request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ entries: [] }),
    )

    await handlers().haven_discover_tools({ search: 'NordShield VPN Basic' })
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${baseUrl}/catalog?search=NordShield+VPN+Basic`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('preserves blank search terms so the backend can reject them consistently', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ entries: [] }),
    )

    await handlers().haven_discover_tools({ search: '' })
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${baseUrl}/catalog?search=`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('lets the agent pay a discovered entry in the same session (discover -> quote -> pay), and only the pay step moves money (#5256)', async () => {
    const row = {
      ...catalogEntries[1],
      // The SDK reads the call fields only when the backend sends this key.
      tool_arguments_schema: null,
      http_method: 'POST', body_type: 'json', body_example: { q: 'acme' },
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      // 1. discovery
      .mockResolvedValueOnce(jsonResponse({ entries: [row] }))
      // 2. merchant 402 probe from haven_quote_x402
      .mockResolvedValueOnce(new Response(JSON.stringify(x402PaymentRequired), {
        status: 402,
        headers: { 'Content-Type': 'application/json' },
      }))
      // 3. Haven funding authorize
      .mockResolvedValueOnce(jsonResponse({
        payment_id: 'pay_349',
        status: 'pending_signature',
        chain_id: 8453,
        account_address: safeAddress,
        sign_data: {
          hash: userOpPayloadHash,
          signature_scheme: 'eip712_userop',
          typed_data: userOpTypedData,
          components: {
            payer_account: safeAddress,
            token: x402PaymentRequired.accepts[0].asset,
            to: delegateAddress,
            amount: x402PaymentRequired.accepts[0].amount,
            payment_token: '0x0000000000000000000000000000000000000000',
            payment: '0',
            nonce: 1,
          },
          instructions: 'Sign locally',
        },
      }, 201))
      // 4. sign/relay confirmation
      .mockResolvedValueOnce(jsonResponse({
        payment_id: 'pay_349', status: 'confirmed', tx_hash: txHash, chain_id: 8453,
        token: 'USDC', amount: '0.02', to: delegateAddress,
      }))
      // #3427: the paid-retry tax-declaration resolution reads the agent id,
      // then #3426's content endpoint. Unavailable here — this test pins the
      // discover→pay chain, not the declaration header.
      .mockResolvedValueOnce(jsonResponse({
        id: 'agent_x402', name: 'x402 agent', status: 'active',
        account_address: safeAddress, delegate_address: delegateAddress, chain_id: 8453,
      }))
      .mockResolvedValueOnce(jsonResponse({ available: false, reason: 'disabled' }))
      // 5. merchant retry succeeds
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'PAYMENT-RESPONSE': btoa(JSON.stringify({
            success: true, transaction: txHash, network: 'eip155:8453',
          })),
        },
      }))
      // 6. evidence write
      .mockResolvedValueOnce(jsonResponse({ evidence: { id: 'ev-349' } }, 202))

    const h = handlers()
    const discovery = await h.haven_discover_tools({})
    expect(discovery.success).toBe(true)
    const entry = (discovery as {
      data: Array<{ suggested_tool: string; suggested_arguments: Record<string, unknown>; example_arguments?: string[] }>
    }).data[0]
    expect(entry.suggested_tool).toBe('haven_quote_x402')
    expect(entry.example_arguments).toEqual(['body'])

    // What the marker asks for: the example's field, the user's value, before the quote.
    const quote = await h.haven_quote_x402({ ...entry.suggested_arguments, body: '{"q":"haven"}' })
    expect(quote.success).toBe(true)
    // One catalogue read, then one unpaid merchant request.
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const merchantCalls = () => fetchMock.mock.calls
      .filter(([input]) => String(input).startsWith('https://api.merchant.example/'))
      .map(([input, init]) => new Request(input as string, init))
    expect(merchantCalls()).toHaveLength(1)
    expect(merchantCalls()[0]!.headers.get('payment-signature')).toBeNull()

    const payment = await h.haven_pay_x402_quote({ quote: (quote as { data: unknown }).data })
    expect(payment.success).toBe(true)
    const sent = merchantCalls()
    expect(sent).toHaveLength(2)
    expect(sent[1]!.headers.get('payment-signature')).toBeTruthy()
    for (const request of sent) {
      expect(request.method).toBe('POST')
      expect(request.headers.get('content-type')).toBe('application/json')
      expect(await request.text()).toBe('{"q":"haven"}')
    }
  })
})

describe('haven_discover_tools: a plain-HTTP row carries its call into haven_quote_x402 (#5249, #5256)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const row = {
    name: 'Company lookup', description: 'One lookup', category: 'api', rail: 'x402', protocol: 'http',
    // The SDK reads the call fields only when the backend sends this key (it always does, null here).
    tool_name: null, tool_arguments: null, tool_arguments_schema: null,
    price_display: null, price_atomic: null, asset: null, network: 'eip155:84532',
    status: 'active', verified_at: '2026-12-22T10:00:00.000Z',
    source: 'ingestion', domain_verified: true, verified_payable: true,
  }

  function localHandlers() {
    return createToolHandlers(new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl }))
  }

  it('a POST row suggests the method, the JSON body and its Content-Type; a GET row neither body nor header', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        entries: [
          { ...row, id: 'kit_post', resource_url: 'https://kit.test/v1/enrich', http_method: 'POST', body_type: 'json', body_example: { q: 'acme' } },
          { ...row, id: 'kit_get', resource_url: 'https://kit.test/v1/lookup', http_method: 'GET', body_type: null, body_example: null },
          { ...row, id: 'kit_empty', resource_url: 'https://kit.test/v1/run', http_method: 'POST', body_type: 'json', body_example: {}, status: 'degraded' },
        ],
      }),
    )
    const result = await localHandlers().haven_discover_tools({})
    const data = (result as { data: Array<{ suggested_tool: string; suggested_arguments: unknown; example_arguments?: string[] }> }).data
    expect(data.map((e) => e.suggested_tool)).toEqual(['haven_quote_x402', 'haven_quote_x402', 'haven_quote_x402'])
    expect(data[0].suggested_arguments).toEqual({
      url: 'https://kit.test/v1/enrich',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"q":"acme"}',
    })
    expect(data[1].suggested_arguments).toEqual({ url: 'https://kit.test/v1/lookup', method: 'GET' })
    // #5256: the example is marked beside the arguments; a row without one carries no marker.
    expect(data[0].example_arguments).toEqual(['body'])
    expect(data[1]).not.toHaveProperty('example_arguments')
    // An empty example is still the merchant's, on a degraded row too.
    expect(data[2].suggested_arguments).toMatchObject({ body: '{}' })
    expect(data[2].example_arguments).toEqual(['body'])
    for (const entry of data) {
      expect(z.object(toolSchemas.haven_quote_x402).strict().safeParse(entry.suggested_arguments).success).toBe(true)
    }
  })
})

describe('haven_discover_tools badge fields + verified filter (#1716)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function handlers() {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    return createToolHandlers(haven)
  }

  const badgeFixture = [
    {
      id: 'cat-directory', name: 'Directory Summarizer', description: 'Self-submitted service', category: 'api',
      resource_url: 'https://directory.example.com/mcp', rail: 'x402', protocol: 'mcp',
      tool_name: 'summarize', tool_arguments: null,
      price_display: null, price_atomic: null,
      asset: null, network: null, status: 'active', verified_at: '2026-08-23T10:00:00.000Z',
      source: 'ingestion', domain_verified: true, verified_payable: true,
    },
  ]

  it('surfaces the verified-directory badge fields and forwards the verified filter (#1716)', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(jsonResponse({ entries: badgeFixture })))

    await handlers().haven_discover_tools({ verified: 'verified' })
    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toContain('/catalog')
    // The filter is applied client-side by the SDK, not as a query param.
    expect(url).not.toContain('verified')

    const result = await handlers().haven_discover_tools({})
    const data = (result as { data: Array<Record<string, unknown>> }).data
    expect(data[0]).toMatchObject({
      source: 'ingestion',
      domain_verified: true,
      verified_payable: true,
    })
  })

  it('forwards the verified operator filter to the SDK discoverTools call', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ entries: [] }))
    const discoverSpy = vi
      .spyOn(HavenClient.prototype, 'discoverTools')
      .mockResolvedValue([])

    await handlers().haven_discover_tools({ verified: 'operator' })
    expect(discoverSpy).toHaveBeenCalledWith(
      expect.objectContaining({ verified: 'operator' }),
    )

    await handlers().haven_discover_tools({ verified: 'any' })
    expect(discoverSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ verified: undefined }),
    )
  })
})

describe('haven_submit_catalog_entry (#1716)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function handlers() {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    return createToolHandlers(haven)
  }

  it('submits a resource URL through the SDK and returns id + verify_token + status', async () => {
    const submitSpy = vi
      .spyOn(HavenClient.prototype, 'submitCatalogEntry')
      .mockResolvedValue({
        id: '00000000-0000-4000-8000-000000000001',
        verifyToken: 'ab'.repeat(24),
        status: 'submitted',
      })

    const result = await handlers().haven_submit_catalog_entry({
      resource_url: 'https://merchant.example/mcp',
    })
    expect(result.success).toBe(true)
    expect(submitSpy).toHaveBeenCalledWith('https://merchant.example/mcp', undefined)
    expect((result as { data: Record<string, unknown> }).data).toMatchObject({
      id: '00000000-0000-4000-8000-000000000001',
      verify_token: 'ab'.repeat(24),
      status: 'submitted',
    })
  })
})


// ── haven_get_payment_status: post-purchase allowance summary (#1310) ─────────
// Parity with the hosted MCP's identical addition in packages/mcp-server —
// same condition (rail: x402, phase: payment_confirmed), same SDK call.

describe('haven_get_payment_status: post-purchase allowance summary (#1310)', () => {
  const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'

  function handlers() {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl })
    return createToolHandlers(haven)
  }

  function statusFixture(overrides: Record<string, unknown> = {}) {
    return {
      payment_id: 'pay_x402', kind: 'payment_intent', rail: 'x402',
      status: 'confirmed', phase: 'payment_confirmed', next_action: 'none',
      amount: '1.50', token: 'USDC',
      resource_url: 'https://merchant.example/paid', merchant_address: '0xMerchant',
      tx_hash: txHash, expires_at: '2099-01-01T00:00:00.000Z', chain_id: 8453,
      message: 'The payment is confirmed.', asset: USDC,
      ...overrides,
    }
  }

  function allowancesFixture(remaining: string) {
    return {
      agent_id: 'agent-1', account_address: safeAddress, delegate_address: delegateAddress, chain_id: 8453,
      allowances: [{
        id: 'allowance-1', token_address: USDC, token_symbol: 'USDC',
        configured_amount: '5000000', reset_period_min: 60,
        onchain: {
          amount: remaining, spent: '0', remaining, effective_spent: '0',
          reset_time_min: 60, last_reset_min: 100, nonce: 7, is_reset_pending: false,
        },
      }],
    }
  }

  it('attaches allowance for a genuinely settled x402 payment', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/machine-payments/pay_x402/status')) return jsonResponse(statusFixture())
      if (u.endsWith('/machine-payments/agent')) {
        return jsonResponse({
          id: 'agent-1', name: 'A', status: 'active',
          account_address: safeAddress, delegate_address: delegateAddress, chain_id: 8453,
          execution_rail: 'delegation',
        })
      }
      if (u.endsWith('/machine-payments/allowances')) return jsonResponse(allowancesFixture('3000000'))
      throw new Error(`unexpected fetch: ${u}`)
    })

    const result = await handlers().haven_get_payment_status({ payment_id: 'pay_x402' })
    expect(result.success).toBe(true)
    const data = (result as { data: { allowance: { rail: string; remaining_atomic: string; remainingAtomic?: string } | null } }).data
    expect(data.allowance).toEqual(
      expect.objectContaining({ rail: 'delegation', remaining_atomic: '3000000', remainingAtomic: '3000000' }),
    )
  })

  it('does NOT attach allowance for a non-settled x402 phase (funded_but_unsettled)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/machine-payments/pay_x402/status')) {
        return jsonResponse(statusFixture({ status: 'funded_but_unsettled', phase: 'funded_but_unsettled' }))
      }
      throw new Error(`unexpected fetch: ${u}`)
    })

    const result = await handlers().haven_get_payment_status({ payment_id: 'pay_x402' })
    expect(result.success).toBe(true)
    const data = (result as { data: Record<string, unknown> }).data
    expect('allowance' in data).toBe(false)
  })
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('#2145: the local MCP tool descriptions and README present the resume trigger as live', () => {
  /**
   * The local MCP package has its OWN `toolDescriptions` record — a third
   * agent-facing description surface beside the SDK's and the hosted server's,
   * though `haven_resume_x402_payment` here is composed directly from the
   * SDK's shared `resumeX402` fragment (see `tools.ts`), so it inherits the
   * shared-source fix automatically.
   *
   * #2145 gave `retry_original_x402_request` a real producer
   * (agent-payment-status.ts emits it when the funding leg confirmed but no
   * merchant response was ever recorded). This guard pins that no local
   * description still claims the trigger is unreachable, and that the resume
   * description names it as the gate.
   */
  it('haven_resume_x402_payment names retry_original_x402_request as its gate; nothing claims it is unreachable', () => {
    const entries = Object.entries(toolDescriptions)

    // Non-vacuity: an empty record would satisfy every assertion below.
    expect(entries.length).toBeGreaterThan(0)

    expect(toolDescriptions.haven_resume_x402_payment).toContain(
      'nextAction=retry_original_x402_request',
    )

    for (const [name, description] of entries) {
      const lower = description.toLowerCase()
      expect(
        lower,
        `${name} must not claim retry_original_x402_request is unreachable — #2145 gave it a producer`,
      ).not.toContain('not currently reachable')
      expect(
        lower,
        `${name} must not claim nothing emits a resume trigger — #2145 gave it a producer`,
      ).not.toContain('nothing emits')
    }
  })

  it('the shipped README tells an operator to gate on the live trigger, not to expect it never to fire', () => {
    // Same treatment and same reasoning as the README guard in `consent.test.ts`:
    // this file is shipped on npm, nothing renders it, and #2086 already proved
    // it drifts silently when only the code is checked.
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')

    expect(readme).toContain('haven_resume_x402_payment')
    expect(readme).toContain("nextAction: 'retry_original_x402_request'")
    expect(readme.toLowerCase()).not.toMatch(/is not\s+currently reachable/)
    expect(readme.toLowerCase()).not.toContain('nothing emits')
  })
})

describe('haven_list_receipts (#3128) — the local runtime returns the page, not a bare array', () => {
  it('returns { receipts, total, hasMore, nextCursor } and forwards limit + cursor to the endpoint', async () => {
    const urls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      urls.push(String(url))
      return jsonResponse({
        receipts: [{ id: 'rcpt_1', payment_id: 'pay_1', rail: 'x402', amount_human: '1.00' }],
        total: 7,
        has_more: true,
        next_cursor: 'rcpt_1',
      })
    })
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl, x402Wallet: safeAddress })
    const handlers = createToolHandlers(haven)
    const result = await handlers.haven_list_receipts({ limit: 5, cursor: 'rcpt_0' })
    expect(result.success).toBe(true)
    if (!result.success) throw new Error('list failed')
    const page = result.data as { receipts: Array<{ paymentId: string }>; total: number | null; hasMore: boolean | null; nextCursor: string | null }
    expect(Array.isArray(page.receipts)).toBe(true)
    expect(page.receipts[0].paymentId).toBe('pay_1')
    expect(page).toMatchObject({ total: 7, hasMore: true, nextCursor: 'rcpt_1' })
    const u = urls.find((x) => x.includes('/machine-payments/receipts'))!
    expect(u).toContain('limit=5')
    expect(u).toContain('cursor=rcpt_0')
  })

  it('compact: true drops the three payload echoes; the default keeps them (#3423)', async () => {
    const body = { receipts: [{
            id: 'rcpt_1', payment_id: 'pay_1', rail: 'x402', amount_human: '0.001',
            challenge_payload: { payment_required: { accepts: [{ amount: '1000' }] } },
            selected_payment: { scheme: 'exact' },
            protocol_receipt_payload: { success: true },
          }], total: 1, has_more: false, next_cursor: null }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(body))
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl, x402Wallet: safeAddress })
    const handlers = createToolHandlers(haven)
    const full = await handlers.haven_list_receipts({})
    const compact = await handlers.haven_list_receipts({ compact: true })
    if (!full.success || !compact.success) throw new Error('list failed')
    const fullRow = (full.data as { receipts: Array<Record<string, unknown>> }).receipts[0]
    const compactRow = (compact.data as { receipts: Array<Record<string, unknown>> }).receipts[0]
    expect(fullRow).toHaveProperty('challengePayload')
    for (const key of ['challengePayload', 'selectedPayment', 'protocolReceiptPayload']) {
      expect(compactRow).not.toHaveProperty(key)
    }
    expect(compactRow).toMatchObject({ paymentId: 'pay_1' })
  })

  it('against a backend without the page fields the three are null, never a fabricated 0 / false', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ receipts: [] }))
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl, x402Wallet: safeAddress })
    const handlers = createToolHandlers(haven)
    const result = await handlers.haven_list_receipts({})
    expect(result.success).toBe(true)
    if (!result.success) throw new Error('list failed')
    expect(result.data).toEqual({ receipts: [], total: null, hasMore: null, nextCursor: null })
  })
})

// #3418: the two receipt tools must work together — feeding
// `haven_verify_receipt` a `haven_list_receipts` row (which carries no
// signature, on any rail) used to escape as UNKNOWN_ERROR with a raw
// TypeError. It now answers.
describe('haven_verify_receipt (#3418) — a list row is not a signed bundle', () => {
  // The shape `haven_list_receipts` returns for an erc7710 payment
  // (`mapPaymentReceipt`'s output): no `authorization` key exists on it.
  const erc7710Row = {
    id: '50dec266-a3a5-4e5b-a8ef-8b2f3ad4c111',
    paymentId: 'aa9ece55-9b0c-4f4d-a6b7-1c2d3e4f5a6b',
    source: 'x402',
    paymentProofStatus: 'protocol_receipt_attached',
    txHash: null,
    fundingTxHash: null,
    settlementTxHash: '0xsettlement',
    chainId: 84532,
    x402ResourceUrl: 'https://merchant.example/resource',
    x402MerchantAddress: '0x00000000000000000000000000000000000000aa',
    payerAddress: '0x135a9215604711AC70d970e12Caa812c53537EF4',
    settlementAddress: '0x00000000000000000000000000000000000000bb',
    tokenSymbol: 'USDC',
    tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    amountRaw: '1000000',
    amount: '1.00',
    challengeId: null,
    idempotencyKey: null,
    challengePayload: null,
    selectedPayment: null,
    paymentProofHeaderName: null,
    protocolReceiptHeaderName: 'PAYMENT-RESPONSE',
    protocolReceiptPayload: '{}',
    merchantStatus: null,
    confirmedAt: '2026-09-28T10:00:00.000Z',
    createdAt: '2026-09-28T10:00:00.000Z',
    updatedAt: '2026-09-28T10:00:00.000Z',
  }

  it('an erc7710 list row returns verified false / not_a_signed_receipt — never UNKNOWN_ERROR', async () => {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl, x402Wallet: safeAddress })
    const handlers = createToolHandlers(haven)
    const result = await handlers.haven_verify_receipt({ receipt: erc7710Row as never })
    expect(result.success).toBe(true)
    if (!result.success) throw new Error(`verify failed: ${JSON.stringify(result)}`)
    expect(result.data).toEqual({ verified: false, reason: 'not_a_signed_receipt' })
  })

  it('null and non-object inputs answer the same way', async () => {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl, x402Wallet: safeAddress })
    const handlers = createToolHandlers(haven)
    for (const receipt of [null, 'a row as a string', 42]) {
      const result = await handlers.haven_verify_receipt({ receipt: receipt as never })
      expect(result.success).toBe(true)
      if (!result.success) throw new Error(`verify failed on ${String(receipt)}`)
      expect(result.data).toEqual({ verified: false, reason: 'not_a_signed_receipt' })
    }
  })
})

// #3723: the receipt endpoint's own response is accepted as-is, and the
// bundle itself is reachable through MCP — `haven_get_receipt` — instead of
// the agent calling REST with its credential file by hand.
describe('#3723 — the wrapped response verifies; haven_get_receipt returns the bundle', () => {
  const bundle = signedErc7710Receipt()

  function localHandlers() {
    return createToolHandlers(new HavenClient({ apiKey: 'sk_agent_test', delegateKey, baseUrl, x402Wallet: safeAddress }))
  }

  it('the whole { receipt, verification } response verifies — the first positive erc7710 verify here', async () => {
    expect(verifyPaymentReceipt(bundle)).toMatchObject({ verified: true, verifiedOver: 'delegation_digest' })
    const result = await localHandlers().haven_verify_receipt({
      receipt: { receipt: bundle, verification: { verified: true, recoveredSigner: '0xlies' } } as never,
    })
    expect(result.success).toBe(true)
    if (!result.success) throw new Error(`verify failed: ${result.message}`)
    expect(result.data).toEqual({
      verified: true,
      recoveredSigner: bundle.authorization.delegate,
      verifiedOver: 'delegation_digest',
    })
  })

  it('the spread form — { receipt, verification } as top-level arguments — verifies: verification accepted and ignored', async () => {
    const result = await localHandlers().haven_verify_receipt({
      receipt: bundle,
      verification: { verified: true, recoveredSigner: '0xlies' },
    } as never)
    expect(result.success).toBe(true)
    if (!result.success) throw new Error(`verify failed: ${result.message}`)
    expect(result.data).toEqual({
      verified: true,
      recoveredSigner: bundle.authorization.delegate,
      verifiedOver: 'delegation_digest',
    })
  })

  it('haven_get_receipt returns { receipt } and that output verifies unchanged', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ receipt: bundle, verification: { verified: true, verifiedOver: 'delegation_digest' } }),
    )
    const result = await localHandlers().haven_get_receipt({ payment_id: 'pay_3723' })
    expect(result.success).toBe(true)
    if (!result.success) throw new Error(`get failed: ${result.message}`)
    // { receipt } ONLY — the server-side self-check is not returned.
    expect(result.data).toEqual({ receipt: bundle })
    const verify = await localHandlers().haven_verify_receipt({
      receipt: (result.data as { receipt: unknown }).receipt,
    })
    expect(verify.success).toBe(true)
    if (!verify.success) throw new Error(`verify failed: ${verify.message}`)
    expect(verify.data).toMatchObject({ verified: true, verifiedOver: 'delegation_digest' })
  })

  it('a missing payment_id is a structured INVALID_INPUT, never a thrown ZodError', async () => {
    const result = await localHandlers().haven_get_receipt({})
    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect((result as { code: string }).code).toBe('INVALID_INPUT')
  })

  it('an unknown id carries the structured 404, never a raw error', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ error: 'not_found', message: 'No receipt for payment pay_missing' }, 404),
    )
    const result = await localHandlers().haven_get_receipt({ payment_id: 'pay_missing' })
    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    expect((result as { statusCode?: number }).statusCode).toBe(404)
  })
})
