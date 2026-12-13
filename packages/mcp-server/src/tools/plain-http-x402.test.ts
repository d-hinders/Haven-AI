/**
 * #2811 — colocated tests for the PLAIN-HTTP X402 capability.
 *
 * Moved VERBATIM out of `tools.test.ts` on the #2810 model: every block here
 * invokes ONLY the four tools this capability owns (haven_quote_x402,
 * haven_pay_x402_quote, haven_resume_x402_payment, haven_report_x402_outcome).
 * Blocks that also drive a sibling capability's handler stayed behind — the
 * classification is by the invocation set of a top-level `describe`, not by
 * title (see tools/catalog-purchase.test.ts for the full statement of that
 * rule, and #2811 for AntonioSaaranen's measurement note).
 *
 * `#2145: the hosted resume description gates on the live retry trigger` and
 * the two description-only blocks (`runtime-neutral tool naming (#1588)`,
 * `next_tool emission literals (#1588 review)`) remain in `tools.test.ts`:
 * they invoke no x402 handler (they are description-text assertions over the
 * residual surface) and moving them would be a re-classification, not a move.
 *
 * Fixtures come from the #2808 shared module, never re-declared here.
 */
import { readFileSync } from 'node:fs'
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import {
  AgentPaymentFailureCode,
  AgentPaymentNextAction,
  SIGNER_UPDATE_FALLBACK,
} from '@haven_ai/sdk'
import {
  AGENT_RESPONSE,
  DELEGATE_KEY,
  PAYMENT_REQUIRED,
  X402_EXPECTED_AUTH,
  X402_INTENT_RESPONSE,
  clearCalls,
  handlers,
  installSharedFixtureLifecycle,
  mintPaymentHeaders,
  ok,
  recordedCalls,
  stubFetch,
} from '../test-support/hosted-mcp.js'

installSharedFixtureLifecycle()

beforeEach(() => {
  clearCalls()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// ── x402 fixtures ─────────────────────────────────────────────────────────────

beforeAll(async () => {
  // Headers are minted by the SDK's real signing path so these fixtures
  // cannot drift from what a client actually sends (#1618 note — see the
  // shared fixture's mintPaymentHeaders).
  await mintPaymentHeaders()
})

// ── haven_pay_x402_quote ──────────────────────────────────────────────────────


/**
 * #3417: the backend's confirmed-replay body for an erc7710 row paying the
 * fixture merchant for `resourceUrl` — what `modules/x402/replay.ts` answers
 * for a settled key. `to` is the row's payee (the merchant on erc7710).
 */
function settledReplayBody(resourceUrl: string, over: Record<string, unknown> = {}) {
  return {
    success: true,
    payment_id: 'pay_settled_7710',
    status: 'confirmed',
    tx_hash: '0x' + '7d'.repeat(32),
    to: PAYMENT_REQUIRED.accepts[0].payTo.toLowerCase(),
    merchant_to: PAYMENT_REQUIRED.accepts[0].payTo.toLowerCase(),
    resource_url: resourceUrl,
    explorer_url: 'https://sepolia.basescan.org/tx/0x' + '7d'.repeat(32),
    chain_id: 84532,
    amount: '0.001',
    token: 'USDC',
    ...over,
  }
}

describe('haven_pay_x402_quote', () => {
  it('#3617: refuses sub_budget_id before any Haven call — sub-budgets pay x402 through the local MCP only', async () => {
    // Owner decision 2 on epic #3615: the forwarding #3330 added was dead (the
    // tool never declared the key, so parseStrict refused it first) and was
    // deleted rather than declared. Pin the refusal so a later declaration is
    // a deliberate contract change, not a silent one.
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const payload = await handlers().haven_pay_x402_quote({
      payment_required: PAYMENT_REQUIRED,
      sub_budget_id: 'sb_1',
    } as never)

    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.message).toContain('haven_pay_x402_quote does not accept "sub_budget_id"')
    expect(recordedCalls()).toEqual([])
  })

  it('rejects with PRICE_EXCEEDS_MAX before funding when the option price is above max_amount', async () => {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const payload = await handlers().haven_pay_x402_quote({
      payment_required: PAYMENT_REQUIRED,
      max_amount: '1000000', // below the fixture's authoritative 1500000
    })

    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.code).toBe(AgentPaymentFailureCode.PriceExceedsMax)
    // #2975: same refusal on the plain-HTTP path carries the same guidance.
    expect(payload.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(payload.retry_with_new_quote).toBe(true)
    // #2041 CHARACTERIZATION CHANGE, stated rather than quietly dropped: this
    // used to also assert the agent fetch had not run. The cap is now asserted
    // AFTER scheme selection — because a cap checked before selection is a cap
    // checked against an option that may not be the one authorized, which was
    // wrong in both directions (#2051, and the over-binding mirror) — and
    // selection needs the account's rail. So a read-only GET now precedes this
    // refusal.
    //
    // The property that protects money is unchanged and still pinned: no
    // authorize is created, so no funding intent exists and no funds moved.
    expect(recordedCalls().find((c) => c.url.endsWith('/x402'))).toBeUndefined()
    expect(recordedCalls().every((c) => c.method === 'GET')).toBe(true)
  })

  it('returns the unsigned funding hash + x402 data for the edge, signing nothing', async () => {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{
      payment_id: string
      idempotency_key: string
      payload_hash: string
      next_tool: string
      reason: string
      x402: Record<string, unknown>
    }>(await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }))

    expect(result.data.payment_id).toBe('pay_x402')
    expect(result.data.idempotency_key).toMatch(/^x402:/)
    // #2291: next_tool was already right; the REASON beside it, in the SAME
    // response object, named a successor the named tool cannot serve —
    // "finish with haven_x402_sign_header" after a one-shot that spends its
    // own binding building the header inline. A test asserting only next_tool
    // stayed green while the pair contradicted itself. Cheap literal guards,
    // the same shape the erc7710 branch already uses; nothing interprets a
    // sentence.
    expect(result.data.next_tool).toBe('mcp__haven-signer__haven_sign_x402')
    expect(result.data.reason).toContain('Do NOT call')
    expect(result.data.reason).toContain('haven_x402_sign_header')
    expect(result.data.reason).toContain('payment_header')
    // #4061: the report after the retry carries the same header.
    expect(result.data.reason).toContain('haven_report_x402_outcome, passing that same payment_header')
    expect(result.data.payload_hash).toBe('0xfunding')
    expect(result.data.x402.funding_to).toBe('0xDelegate')
    expect(result.data.x402.merchant_to).toBe('0xMerchant')
    expect(result.data.x402.expected).toEqual({
      payment_id: 'pay_x402',
      payload_hash: '0xfunding',
      // The value Haven SIGNED — `paymentRequired.resource.url`. This used to
      // mirror the implementation's `accepted.resource ?? resourceUrl`, so it
      // passed whichever way the code went (#1189).
      resource_url: PAYMENT_REQUIRED.resource.url,
      merchant_to: '0xMerchant',
      amount: PAYMENT_REQUIRED.accepts[0].maxAmountRequired,
      asset: PAYMENT_REQUIRED.accepts[0].asset,
      network: PAYMENT_REQUIRED.accepts[0].network,
      expires_at: X402_INTENT_RESPONSE.expires_at,
      auth: X402_EXPECTED_AUTH,
    })

    // Custody: the funding request tops up the delegate EOA but carries no key.
    const x402Call = recordedCalls().find((c) => c.url.endsWith('/x402'))
    expect(x402Call?.body).toMatchObject({
      payTo: '0xDelegate',
      merchantPayTo: PAYMENT_REQUIRED.accepts[0].payTo,
      amount: PAYMENT_REQUIRED.accepts[0].maxAmountRequired,
    })
    expect(JSON.stringify(recordedCalls())).not.toContain(DELEGATE_KEY)
    expect(JSON.stringify(recordedCalls())).not.toContain('delegate_key')
  })

  it('binds resource_url to what Haven signed, even when the option carries its own resource (#1189)', async () => {
    // A merchant may set a `resource` on the accepted option that differs from
    // the top-level one. The backend signs the TOP-LEVEL url, so preferring the
    // option's here reconstructed a different message and the signer refused
    // with "authentication message is invalid" — an error that reads as a
    // credential problem, not a field mismatch. The signature is the authority.
    const optionScopedResource = {
      ...PAYMENT_REQUIRED,
      accepts: [{ ...PAYMENT_REQUIRED.accepts[0], resource: 'https://merchant.test/option-scoped' }],
    }
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{ x402: { expected: { resource_url: string } } }>(
      await handlers().haven_pay_x402_quote({ payment_required: optionScopedResource }),
    )

    expect(result.data.x402.expected.resource_url).toBe(PAYMENT_REQUIRED.resource.url)
    expect(result.data.x402.expected.resource_url).not.toBe('https://merchant.test/option-scoped')
  })

  it('reports the expected-context version this quote will emit, pre-payment (#1155)', async () => {
    // The hosted half of pre-payment skew detection. The agent holds the
    // signer's advertised set from that server's initialize handshake; this is
    // the number to compare it against, available before haven_sign is called
    // and before haven_submit moves anything.
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{
      signer_compatibility: {
        x402_expected_context_version: number
        signer_capability: string
        check: string
      }
    }>(await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }))

    // Read from the binding Haven signed, not re-derived here.
    expect(result.data.signer_compatibility.x402_expected_context_version).toBe(
      X402_EXPECTED_AUTH.version,
    )
    expect(result.data.signer_compatibility.signer_capability).toBe('haven/signer-compatibility')
  })

  it('carries the skew warning in-band, naming the #1143 fix (#1155)', async () => {
    // Warning, not refusal: the quote succeeds either way. The instruction
    // travels with the number so an agent that never reads tool descriptions
    // still sees it at the moment it matters.
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{ signer_compatibility: { check: string } }>(
      await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }),
    )

    const check = result.data.signer_compatibility.check
    expect(check).toContain('@haven_ai/signer')
    expect(check).toContain('npx -y @haven_ai/connect@latest --doctor')
    expect(check).toMatch(/STOP before signing/)
    // Same standing instruction as the signing-time error (#1143).
    expect(check).toMatch(/invalidates the signature/)
  })

  it('carries the recovery guidance as STRUCTURED data too, not only inside check (#1309)', async () => {
    // #1309: signer_compatibility is the stable machine-readable compatibility
    // contract. `fallback` is the same fix `check` states in prose, as a field
    // an agent can read without parsing a sentence — and it is the SAME string
    // (SIGNER_UPDATE_FALLBACK) the local signer's own structured refusal uses,
    // so an agent that meets either surface gets identical guidance.
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{ signer_compatibility: { fallback: string } }>(
      await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }),
    )

    expect(result.data.signer_compatibility.fallback).toBe(SIGNER_UPDATE_FALLBACK)
  })

  it('does not refuse a quote whose emitted version the signer may not know (#1155)', async () => {
    // The skew scenario itself. A newer backend emits a version no shipped
    // signer knows; the quote must still succeed and simply report it. Refusing
    // here on reported client metadata would let a false positive block a
    // working payment — strictly worse than the current state.
    const futureVersionIntent = {
      ...X402_INTENT_RESPONSE,
      x402_expected_auth: { ...X402_EXPECTED_AUTH, version: 99 },
    }
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: futureVersionIntent },
    })

    const result = ok<{
      payload_hash: string
      signer_compatibility: { x402_expected_context_version: number }
    }>(await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }))

    expect(result.data.payload_hash).toBe('0xfunding')
    expect(result.data.signer_compatibility.x402_expected_context_version).toBe(99)
  })

  it('surfaces pending_approval (no hash) when the x402 amount is over budget', async () => {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 202, body: { payment_id: 'pay_over', status: 'pending_approval' } },
    })

    const result = ok<{ status: string; payload_hash: unknown }>(
      await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }),
    )
    expect(result.data.status).toBe('pending_approval')
    expect(result.data.payload_hash).toBeNull()
  })
})

// ── haven_quote_x402 ──────────────────────────────────────────────────────────

describe('haven_quote_x402', () => {
  it('probes the merchant, returns payment_required without creating a Haven payment', async () => {
    // The SDK reads payment_required from the PAYMENT-REQUIRED response header (base64 JSON).
    const paymentRequiredHeader = btoa(JSON.stringify(PAYMENT_REQUIRED))
    stubFetch({
      'GET /paid': {
        status: 402,
        responseHeaders: { 'PAYMENT-REQUIRED': paymentRequiredHeader },
      },
      // #2999: the quote now also prefetches the agent, to predict the
      // scheme haven_pay_x402_quote will select — that is a Haven call, not
      // a payment. Stubbed here so this test still measures "no PAYMENT was
      // created", not "no Haven call was ever made".
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
    })

    const result = ok<{
      payment_required: unknown
      amount: string
      resource_url: string
    }>(await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }))

    expect(result.data.payment_required).toBeDefined()
    // No x402 intent/payment was created — the only Haven call is the #2999
    // agent prefetch, never a write.
    expect(recordedCalls().find((c) => c.url.endsWith('/x402'))).toBeUndefined()
    expect(
      recordedCalls().every(
        (c) => c.url.includes('merchant.test') || c.url.endsWith('/machine-payments/agent'),
      ),
    ).toBe(true)
  })

  // ── #2999: expected_settlement_scheme / expected_funding_leg / expected_settleable ──
  //
  // Reuses the same non-throwing agent-prefetch convention haven_pay_x402_quote
  // already used, and the SAME selectX402SettlementScheme call via the shared
  // `settlementPredictionFields` support helper (#2991), so this can never
  // disagree with what haven_pay_x402_quote actually selects next.

  const SCHEME_FACILITATOR = '0x4444444444444444444444444444444444444444'
  const SCHEME_ERC7710_ATOMIC = '2500000'
  /** A merchant advertising BOTH a standard entry and an erc7710 one. */
  const BOTH_ENTRIES_PAYMENT_REQUIRED = {
    ...PAYMENT_REQUIRED,
    accepts: [
      ...PAYMENT_REQUIRED.accepts,
      {
        ...PAYMENT_REQUIRED.accepts[0],
        amount: SCHEME_ERC7710_ATOMIC,
        maxAmountRequired: SCHEME_ERC7710_ATOMIC,
        extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: [SCHEME_FACILITATOR] },
      },
    ],
  }
  const SCHEME_DELEGATION_AGENT = { ...AGENT_RESPONSE, execution_rail: 'delegation' }
  const SCHEME_LEGACY_AGENT = { ...AGENT_RESPONSE, execution_rail: 'legacy' }

  function quoteWithHeader(paymentRequired: unknown, agent?: Record<string, unknown>) {
    stubFetch({
      'GET /paid': {
        status: 402,
        responseHeaders: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(paymentRequired)) },
      },
      ...(agent ? { 'GET /machine-payments/agent': { status: 200, body: agent } } : {}),
      // #3967: the quote now also runs the quote-time budget pre-check on the
      // option pay will select. Explicit SUFFICIENT stub (never a blanket
      // always-sufficient mock — the refusal and degrade branches have their
      // own tests below); over-budget tests stub their own decided 403.
      ...(agent
        ? {
            'POST /machine-payments/budget-precheck': {
              status: 200,
              body: { sufficient: true, remaining_atomic: '5000000' },
            },
          }
        : {}),
    })
    return handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
  }

  it('both entries + a delegation-rail agent: predicts erc7710, no funding leg, settleable', async () => {
    const result = ok<Record<string, any>>(
      await quoteWithHeader(BOTH_ENTRIES_PAYMENT_REQUIRED, SCHEME_DELEGATION_AGENT),
    )
    expect(result.data.expected_settlement_scheme).toBe('erc7710')
    expect(result.data.expected_funding_leg).toBe(false)
    expect(result.data.expected_settleable).toBe(true)
    expect(result.data.warnings).toBeUndefined()
    // #3967: the budget pre-check ran and answered — the block reports it.
    expect(result.data.budget_check).toEqual({
      sufficient: true,
      remaining_atomic: '5000000',
      requested_atomic: SCHEME_ERC7710_ATOMIC,
    })
  })

  it('the same both-entries merchant + a LEGACY-rail agent: predicts eip3009, funding leg, NOT settleable', async () => {
    const result = ok<Record<string, any>>(
      await quoteWithHeader(BOTH_ENTRIES_PAYMENT_REQUIRED, SCHEME_LEGACY_AGENT),
    )
    expect(result.data.expected_settlement_scheme).toBe('eip3009')
    expect(result.data.expected_funding_leg).toBe(true)
    expect(result.data.expected_settleable).toBe(false)
    // #3967: a retired rail cannot run the pre-check (the route 410s it), so
    // the check degrades — sufficient null, an unavailable warning, and the
    // quote otherwise behaves exactly as before (the cap is still prefilled).
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
    ])
    expect(result.data.budget_check).toEqual({
      sufficient: null,
      requested_atomic: '1500000',
    })
    expect(result.data.next_arguments?.max_amount_human).toBeDefined()
  })

  it('a failed agent read predicts nothing and carries the X402_SCHEME_UNKNOWN warning', async () => {
    stubFetch({
      'GET /paid': {
        status: 402,
        responseHeaders: {
          'PAYMENT-REQUIRED': btoa(JSON.stringify(BOTH_ENTRIES_PAYMENT_REQUIRED)),
        },
      },
      // A genuine read FAILURE (500), not merely absent — the prefetch's
      // non-throwing `.then(a => a, () => undefined)` turns this into
      // `undefined`, same convention haven_pay_x402_quote already uses.
      'GET /machine-payments/agent': { status: 500, body: {} },
    })
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(result.data.expected_settlement_scheme).toBeNull()
    expect(result.data.expected_funding_leg).toBeNull()
    expect(result.data.expected_settleable).toBeUndefined()
    // #3967: without an agent the budget pre-check cannot run either — its
    // own degradation warning MERGES with the scheme one, never overwrites it.
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: 'X402_SCHEME_UNKNOWN' }),
      expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
    ])
    // #3007 review: the warning names THIS surface's pay sibling, not the MCP ones.
    expect(result.data.warnings?.[0]?.message).toContain('haven_pay_x402_quote')
    expect(result.data.warnings?.[0]?.message).not.toContain('haven_pay_mcp_tool')
  })

  // #3214: the live refusal that filed the issue — a transient upstream 500
  // during haven_quote_x402 (hosted haven-qa-dev against an Ampersand sandbox
  // fact endpoint, 2026-09-21) surfaced as a bare `API_ERROR` with nothing to
  // act on; the same call succeeded on retry a minute later. Replayed here
  // through the real handler and the SDK's real quote path: the SDK throws
  // X402UnexpectedStatusError (a HavenApiError, statusCode 500) and
  // normalizeError's generic branch now carries the retry-once step.
  it('an upstream 500 during the quote is API_ERROR with a retry step, not a dead end (#3214)', async () => {
    stubFetch({
      'GET /paid': { status: 500, body: { error: 'upstream unavailable' } },
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
    })
    const payload = await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.code).toBe('API_ERROR')
    expect(payload.statusCode).toBe(500)
    expect(payload.next_action).toBe(AgentPaymentNextAction.RetryWithExplicitContext)
    // No tool is named: normalizeError serves every tool, the agent's own last
    // call says which to re-run, and the idempotency key must not change.
    expect(payload.next_tool).toBeUndefined()
    expect(payload.next_tool_omitted_reason).toMatch(/same arguments/)
    expect(payload.next_tool_omitted_reason).toMatch(/idempotency_key/)
  })

  // #5174: the merchant kit's own 503 refusal shape, byte for byte as
  // `packages/paywall-proxy` sends it while its upstream refuses the merchant's
  // key (`{ error, message, reason_code, retry_after_s }` — the same shape the
  // MCP-merchant path already maps in `support/mcp-context.ts`). MEASURED
  // BEFORE the mapping, through this handler and the SDK's real quote path
  // (the mapping disabled, this fixture run): the answer was
  //   { success: false, code: 'API_ERROR', statusCode: 503,
  //     message: 'Expected an x402 quote response with HTTP 402, got HTTP 503.',
  //     next_action: 'retry_with_explicit_context',
  //     next_tool_omitted_reason: 'the upstream call failed transiently; re-call
  //       the same tool with the same arguments (and the same idempotency_key
  //       where the tool has one) once before telling the user' }
  // — the merchant's `reason_code` and `retry_after_s` were dropped, so the
  // agent was told to re-call the same tool once, which the merchant refuses
  // again until its upstream recovers. The control below pins that answer for a
  // 503 that is NOT this shape, so the mapping stays narrow.
  const KIT_MERCHANT_NOT_READY_BODY = {
    error: 'merchant_not_ready',
    message: 'the upstream refused the merchant key',
    reason_code: 'upstream_auth_refused',
    retry_after_s: 60,
  }

  it('a 503 carrying the kit merchant_not_ready body is MERCHANT_NOT_READY, with the reason code and the retry hint (#5174)', async () => {
    stubFetch({
      'GET /paid': { status: 503, body: KIT_MERCHANT_NOT_READY_BODY },
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
    })
    const payload = await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.code).toBe('MERCHANT_NOT_READY')
    expect(payload.statusCode).toBe(503)
    // The reason code and the retry hint ride in the message, as on the
    // MCP-merchant path — the same sentence, so the two surfaces cannot drift.
    expect(payload.message).toContain('reason_code: upstream_auth_refused')
    expect(payload.message).toContain('Retry after approximately 60s')
    expect(payload.message).toContain('No payment was created')
    // A capacity refusal is not a rejection: nothing about THIS call was wrong,
    // so the wire field stays true and the step stops the agent rather than
    // sending it into a re-quote loop.
    expect(payload.retry_with_new_quote).toBe(true)
    expect(payload.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(payload.next_tool).toBeUndefined()
    expect(payload.next_tool_omitted_reason).toMatch(/re-quote after retry_after_s/)
    // No payment was created: the quote path never reaches POST /x402.
    expect(recordedCalls().some((c) => c.method === 'POST' && c.url.includes('/x402'))).toBe(false)
  })

  it('control: a bare 503 without the kit body keeps today\'s answer — API_ERROR with a retry step (#5174)', async () => {
    stubFetch({
      'GET /paid': { status: 503, body: { error: 'upstream unavailable' } },
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
    })
    const payload = await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.code).toBe('API_ERROR')
    expect(payload.statusCode).toBe(503)
    expect(payload.next_action).toBe(AgentPaymentNextAction.RetryWithExplicitContext)
    expect(payload.retry_with_new_quote).toBeUndefined()
  })

  // #5198 — the kit's pre-payment check refusal (#5184) at the quote.
  //
  // RED before the mapping (the mapping disabled, this fixture run): the answer
  // was the generic 4xx — `API_ERROR`, statusCode 400, "Expected an x402 quote
  // response with HTTP 402, got HTTP 400." — with the merchant's code dropped.
  // The proxy's own answers: packages/paywall-proxy/src/__fixtures__/sell-check-refusals.json,
  // which the proxy's sell-check.test.ts holds equal to its real output.
  const KIT = JSON.parse(
    readFileSync(new URL('../../../paywall-proxy/src/__fixtures__/sell-check-refusals.json', import.meta.url), 'utf8'),
  ) as Record<'not_found' | 'not_allowed' | 'unavailable' | 'rate_limited', { status: number; body: Record<string, unknown> }>

  for (const code of ['not_found', 'not_allowed', 'unavailable'] as const) {
    it(`a kit check refusal (${code}) at the quote is MERCHANT_CHECK_REFUSED with the merchant code and nothing else from its body (#5198)`, async () => {
      stubFetch({
        'GET /paid': KIT[code],
        'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      })
      const payload = await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.code).toBe('MERCHANT_CHECK_REFUSED')
      expect(payload.statusCode).toBe(400)
      expect(payload.message).toContain(`code: ${code}`)
      expect(payload.message).toContain('This call created no payment and funded nothing')
      // The merchant's own sentence never reaches the agent.
      expect(JSON.stringify(payload)).not.toContain(String(KIT[code].body.message))
      expect(payload.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
      expect(payload.next_tool).toBeUndefined()
      if (code === 'unavailable') {
        // "Try again later": the only code worth a new quote.
        expect(payload.message).toContain('Try again later')
        expect(payload.retry_with_new_quote).toBe(true)
      } else {
        expect(payload.message).toContain('final for this target')
        expect(payload.retry_with_new_quote).toBeUndefined()
      }
      // No payment was created: the quote path never reaches POST /x402.
      expect(recordedCalls().some((c) => c.method === 'POST' && c.url.includes('/x402'))).toBe(false)
    })
  }

  it('a rate-limited check at the quote is not reported as a check refusal (#5198)', async () => {
    stubFetch({
      'GET /paid': KIT.rate_limited,
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
    })
    const payload = await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.code).not.toBe('MERCHANT_CHECK_REFUSED')
    expect(payload.statusCode).toBe(429)
  })

  it('control: an unrelated 400 at the quote keeps today\'s answer — API_ERROR (#5198)', async () => {
    stubFetch({
      'GET /paid': { status: 400, body: { error: 'invalid_request', code: 'not_found' } },
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
    })
    const payload = await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' })
    expect(payload.success).toBe(false)
    if (payload.success) throw new Error('expected failure')
    expect(payload.code).toBe('API_ERROR')
    expect(payload.statusCode).toBe(400)
    expect(payload.retry_with_new_quote).toBeUndefined()
  })

  it('a pay immediately after the quote selects exactly what the quote predicted', async () => {
    const quote = ok<Record<string, any>>(
      await quoteWithHeader(BOTH_ENTRIES_PAYMENT_REQUIRED, SCHEME_DELEGATION_AGENT),
    )
    expect(quote.data.expected_settlement_scheme).toBe('erc7710')

    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: SCHEME_DELEGATION_AGENT },
      'POST /x402': {
        status: 201,
        body: {
          payment_id: 'pay_quote_predicted',
          status: 'pending_signature',
          sign_data: {
            hash: '0x' + '22'.repeat(32),
            signature_scheme: 'eip712_delegation',
            typed_data: { domain: {}, types: {}, primaryType: 'Delegation', message: { caveats: [] } },
          },
        },
      },
    })
    const pay = ok<Record<string, any>>(
      await handlers().haven_pay_x402_quote({
        payment_required: quote.data.payment_required,
      }),
    )
    expect(pay.data.settlement_scheme).toBe('erc7710')
  })
})

// ── haven_resume_x402_payment ─────────────────────────────────────────────────

describe('haven_resume_x402_payment', () => {
  it('returns signing context when payment is ready to retry', async () => {
    const resumeState = {
      rail: 'x402' as const,
      paymentId: 'pay_approved',
      idempotencyKey: 'idem_1',
      paymentRequired: PAYMENT_REQUIRED,
      accepted: PAYMENT_REQUIRED.accepts[0],
      url: 'https://merchant.test/paid',
      resourceUrl: 'https://merchant.test/paid',
      description: null,
      amountAtomic: '1500000',
      amount: '1.50',
      token: 'USDC',
      asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      network: 'base',
      chainId: 8453,
      merchantAddress: '0xMerchant',
    }

    stubFetch({
      // getPaymentStatus recordedCalls() /machine-payments/:id/status
      'GET /machine-payments/pay_approved/status': {
        status: 200,
        body: {
          payment_id: 'pay_approved',
          status: 'confirmed',
          next_action: 'retry_original_x402_request',
          tx_hash: '0xfunded',
          rail: 'x402',
        },
      },
    })

    const result = ok<{
      payment_id: string
      payment_required: unknown
      x402: Record<string, unknown>
      tx_hash: string
    }>(await handlers().haven_resume_x402_payment({ resume_state: resumeState }))

    expect(result.data.payment_id).toBe('pay_approved')
    expect(result.data.payment_required).toBeDefined()
    expect(result.data.x402).toBeDefined()
    expect(result.data.tx_hash).toBe('0xfunded')
  })

  /**
   * #2041 (re-review NIT): the erc7710 disposition was an ARGUMENT in a comment
   * and nothing would have failed if a future change let an erc7710 intent
   * reach this handler. Pin the invariant instead of resting it on prose.
   *
   * The gate requires nextAction === 'retry_original_x402_request', which the
   * backend emits for exactly one state: 'executed', meaning the user completed
   * the FUNDING payment. A successful erc7710 settle instead leaves the intent
   * at 'submitted' (#1508) — the merchant redeems the chain afterwards. So this
   * models the real end state of an erc7710 payment and pins that resume
   * REFUSES it, rather than half-resuming a flow that has no funding leg to
   * retry. If someone later routes erc7710 into the resume lifecycle, this test
   * is what makes them confront the question.
   */
  it('#2041: refuses a SUBMITTED erc7710 intent — the resume lifecycle is the funding one', async () => {
    stubFetch({
      'GET /machine-payments/pay_7710_submitted/status': {
        status: 200,
        body: {
          payment_id: 'pay_7710_submitted',
          status: 'submitted',
          // NOT retry_original_x402_request: nothing was funded, so there is no
          // funding payment for the user to have completed.
          next_action: 'check_status_later',
          rail: 'x402',
          tx_hash: null,
          message: 'The payment was submitted and is waiting for confirmation.',
        },
      },
    })

    const result = await handlers().haven_resume_x402_payment({
      resume_state: {
        rail: 'x402' as const,
        paymentId: 'pay_7710_submitted',
        paymentRequired: PAYMENT_REQUIRED,
        accepted: PAYMENT_REQUIRED.accepts[0],
        url: 'https://merchant.test/paid',
        resourceUrl: 'https://merchant.test/paid',
        description: null,
        amountAtomic: '2500000',
        amount: '2.50',
        token: 'USDC',
        asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        network: 'base',
        chainId: 8453,
        merchantAddress: '0xMerchant',
      },
    })

    expect(result.success).toBe(false)
    if (result.success) throw new Error('expected failure')
    // The gate refuses with the payment-state 409 rather than handing back a
    // resume context. (The message is the backend's own — the handler prefers
    // it over its fallback string — so the invariant is asserted on the refusal
    // and its status, not on prose that a backend copy edit could change.)
    expect((result as unknown as Record<string, unknown>).statusCode).toBe(409)
    // And critically: no signing context for a scheme whose signing step has
    // already happened.
    expect((result as unknown as Record<string, unknown>).payload_hash).toBeUndefined()
    expect((result as unknown as Record<string, unknown>).x402).toBeUndefined()
  })

  it('rejects when no payment_id and no resume_state provided', async () => {
    stubFetch({})
    const result = await handlers().haven_resume_x402_payment({})
    expect(result.success).toBe(false)
    // HavenApiError uses code 'API_ERROR'
    expect((result as any).code).toBe('API_ERROR')
  })
})

/**
 * #1456 review: the code comment claims "a prefetch FAILURE deliberately
 * yields the 3009 path", and nothing pinned it. Mutating the rail test from
 * `=== 'delegation'` to `!== 'legacy'` — which makes an UNKNOWN rail
 * erc7710-eligible — passed all 151 tests. A guarantee stated in a comment and
 * checked by nothing is the failure mode this repo keeps naming.
 */
describe('null-holed payment_required (#1469)', () => {
  it('haven_pay_x402_quote survives a null accepts entry and still selects the valid one', async () => {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })
    const result = await handlers().haven_pay_x402_quote({
      payment_required: { ...PAYMENT_REQUIRED, accepts: [null, ...PAYMENT_REQUIRED.accepts] },
    })
    // Whatever else this stub run yields, it must NOT be the crash shape.
    expect(JSON.stringify(result)).not.toMatch(/Cannot read properties of null/)
  })

  it('an accepts of ONLY garbage entries refuses cleanly with the wrong-tool guidance', async () => {
    const result = await handlers().haven_pay_x402_quote({
      payment_required: { ...PAYMENT_REQUIRED, accepts: [null, 'garbage', 42] },
    })
    const text = JSON.stringify(result)
    expect(text).not.toMatch(/Cannot read properties/)
    expect(text).toMatch(/No compatible payment option|not a valid x402 PaymentRequired/)
  })
})

// ── generic plain-HTTP x402: settlement-scheme selection (#2041) ─────────────

describe('generic plain-HTTP x402: settlement-scheme selection (#2041)', () => {
  const FACILITATOR = '0x4444444444444444444444444444444444444444'
  /**
   * The load-bearing fixture: a plain-HTTP merchant that ADVERTISES erc7710.
   *
   * The two entries carry **deliberately different amounts**, and that is the
   * point of the fixture rather than incidental detail. #1453 made the two
   * option selectors mutually exclusive, so the cap is compared against one
   * accepts[] entry while the erc7710 branch authorizes the OTHER — and
   * nothing ties their amounts together. Building the erc7710 entry as a plain
   * spread of the standard one (which is what #1456's fixtures do) gives both
   * entries the same amount, which makes that entire failure mode invisible to
   * a green suite. See #2051.
   */
  const STANDARD_ATOMIC = '1500000' // 1.50 USDC — PAYMENT_REQUIRED's maxAmountRequired
  const ERC7710_ATOMIC = '2500000' // 2.50 USDC — what the erc7710 branch really authorizes
  const ERC7710_PAYMENT_REQUIRED = {
    ...PAYMENT_REQUIRED,
    accepts: [
      ...PAYMENT_REQUIRED.accepts,
      {
        ...PAYMENT_REQUIRED.accepts[0],
        amount: ERC7710_ATOMIC,
        maxAmountRequired: ERC7710_ATOMIC,
        extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: [FACILITATOR] },
      },
    ],
  }
  /**
   * The MIRROR of the fixture above: an EXPENSIVE standard entry beside a CHEAP
   * erc7710 one. Same root cause, opposite direction — here a cap compared
   * against the unselected standard entry OVER-binds and refuses a purchase
   * that was never going to cost that much.
   */
  const EXPENSIVE_STANDARD_ATOMIC = '3000000' // 3.00 USDC — never authorized on the erc7710 branch
  const CHEAP_ERC7710_ATOMIC = '500000' // 0.50 USDC — what actually gets authorized
  const CHEAP_ERC7710_PAYMENT_REQUIRED = {
    ...PAYMENT_REQUIRED,
    accepts: [
      {
        ...PAYMENT_REQUIRED.accepts[0],
        amount: EXPENSIVE_STANDARD_ATOMIC,
        maxAmountRequired: EXPENSIVE_STANDARD_ATOMIC,
      },
      {
        ...PAYMENT_REQUIRED.accepts[0],
        amount: CHEAP_ERC7710_ATOMIC,
        maxAmountRequired: CHEAP_ERC7710_ATOMIC,
        extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: [FACILITATOR] },
      },
    ],
  }

  /** A merchant advertising erc7710 and NOTHING else — no standard entry. */
  const ERC7710_ONLY_PAYMENT_REQUIRED = {
    ...PAYMENT_REQUIRED,
    accepts: [
      {
        ...PAYMENT_REQUIRED.accepts[0],
        amount: ERC7710_ATOMIC,
        maxAmountRequired: ERC7710_ATOMIC,
        extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: [FACILITATOR] },
      },
    ],
  }
  const DELEGATION_AGENT = { ...AGENT_RESPONSE, execution_rail: 'delegation' }
  const LEGACY_AGENT = { ...AGENT_RESPONSE, execution_rail: 'legacy' }
  const CHILD = {
    payment_id: 'pay_generic_7710',
    status: 'pending_signature',
    sign_data: {
      hash: '0x' + '11'.repeat(32),
      signature_scheme: 'eip712_delegation',
      typed_data: { domain: {}, types: {}, primaryType: 'Delegation', message: { caveats: [] } },
    },
  }

  /**
   * The /x402 fixture is chosen by the EXPECTED scheme, not by the challenge —
   * a legacy account meeting a 7710-advertising merchant must still get the
   * 3009 intent back, which is the case a careless helper gets wrong.
   */
  async function rawQuotePay(
    paymentRequired: unknown,
    agent: Record<string, unknown>,
    expectErc7710 = false,
    extraArgs: Record<string, unknown> = {},
    extraRoutes: Record<string, { status?: number; body?: unknown }> = {},
  ) {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: agent },
      'POST /x402': { status: 201, body: expectErc7710 ? CHILD : X402_INTENT_RESPONSE },
      ...extraRoutes,
    })
    return handlers().haven_pay_x402_quote({ payment_required: paymentRequired, ...extraArgs })
  }

  async function quotePay(
    paymentRequired: unknown,
    agent: Record<string, unknown>,
    expectErc7710 = false,
    extraArgs: Record<string, unknown> = {},
    extraRoutes: Record<string, { status?: number; body?: unknown }> = {},
  ) {
    return ok(await rawQuotePay(paymentRequired, agent, expectErc7710, extraArgs, extraRoutes)) as {
      data: Record<string, any>
    }
  }

  function authorizeBody() {
    const raw = recordedCalls().find((c) => new URL(c.url).pathname === '/x402')!.body
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>
  }

  it('delegation rail + erc7710 merchant: selects erc7710 and shapes the request for DIRECT settlement', async () => {
    const res = await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)

    expect(res.data.payment_id).toBe('pay_generic_7710')
    expect(res.data.settlement_scheme).toBe('erc7710')
    expect(res.data.settlement.scheme).toBe('erc7710')
    // The defining property of the preferred scheme is this ABSENCE.
    expect(res.data.settlement.funding_leg).toBe(false)
    expect(res.data.settlement.merchant_pay_to).toBe(PAYMENT_REQUIRED.accepts[0].payTo)
    expect(res.data.settlement.facilitator_addresses).toEqual([FACILITATOR])

    const body = authorizeBody()
    // payTo = the MERCHANT is what selects direct settlement server-side, and
    // the explicit scheme must AGREE with that shape (#1360).
    expect(body.payTo).toBe(PAYMENT_REQUIRED.accepts[0].payTo)
    expect(body.settlementScheme).toBe('erc7710')
    // No funding target, so no separate merchant field and no funding leg.
    expect(body).not.toHaveProperty('merchantPayTo')
    expect(body.facilitatorAddresses).toEqual([FACILITATOR])
    // The authorized amount is the ERC7710 entry's own, not the standard
    // entry's — stated here because everything about the cap depends on it.
    expect(body.amount).toBe(ERC7710_ATOMIC)
    expect(res.data.amount_atomic).toBe(ERC7710_ATOMIC)
  })

  it('POSITIVE CONTROL — a merchant that does NOT advertise erc7710 still takes the 3009 bridge', async () => {
    const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT)

    expect(res.data.settlement_scheme).toBeUndefined()
    expect(res.data.settlement).toBeUndefined()
    const body = authorizeBody()
    // Byte-identical to the pre-#2041 generic path: fund the delegate EOA,
    // record the real merchant separately, and SAY 'eip3009' out loud (#1360).
    expect(body.settlementScheme).toBe('eip3009')
    expect(body.payTo).toBe('0xDelegate')
    expect(body.merchantPayTo).toBe(PAYMENT_REQUIRED.accepts[0].payTo)
  })

  it('a LEGACY-rail account never takes the branch, even when the merchant offers it', async () => {
    const res = await quotePay(ERC7710_PAYMENT_REQUIRED, LEGACY_AGENT)

    expect(res.data.settlement_scheme).toBeUndefined()
    expect(authorizeBody().settlementScheme).toBe('eip3009')
  })

  it('an agent record with NO execution_rail is not treated as delegation', async () => {
    // AGENT_RESPONSE carries no execution_rail at all. Guessing 'delegation'
    // here would build a request the backend refuses; the pre-#2041 behaviour
    // of this tool was 3009, and an unknown rail keeps it.
    const res = await quotePay(ERC7710_PAYMENT_REQUIRED, AGENT_RESPONSE)

    expect(res.data.settlement_scheme).toBeUndefined()
    expect(authorizeBody().settlementScheme).toBe('eip3009')
  })

  it('keeps the #1348 round-trip budget on BOTH branches: exactly ONE agent fetch', async () => {
    await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)
    const onErc7710 = recordedCalls().filter((c) =>
      new URL(c.url).pathname.endsWith('/machine-payments/agent'),
    ).length
    clearCalls()
    await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT)
    const on3009 = recordedCalls().filter((c) =>
      new URL(c.url).pathname.endsWith('/machine-payments/agent'),
    ).length
    expect([onErc7710, on3009]).toEqual([1, 1])
  })

  it('points the agent at the erc7710 continuation, not the 3009 header-building one', async () => {
    const res = await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)

    expect(res.data.next_action).toBe(AgentPaymentNextAction.SignAndSubmitPayment)
    expect(res.data.next_tool).toBe('mcp__haven-signer__haven_sign')
    expect(res.data.next_arguments).toEqual({ payment_id: 'pay_generic_7710' })
    // The agent must be told to say the scheme back on submit — the header is
    // assembled by Haven on this path, never by haven_x402_sign_header.
    expect(res.data.reason).toContain("settlement_scheme: 'erc7710'")
    expect(res.data.reason).toContain('Do NOT call haven_x402_sign_header')
    // #2330 added these two assertions, and #2341 INVERTS the second one.
    // #2330 was right that this reason tells the agent to retry the merchant
    // ITSELF and must therefore name the wire correctly; it was wrong about
    // what correct is on THIS scheme. erc7710 is always x402 v2 and its header
    // carries a delegation chain, so telling an agent to also send X-PAYMENT
    // is telling it to overflow the merchant's header limit — HTTP 431, the
    // funding-leg money already gone on the hosted path. The assertion that
    // pinned the fix now pins the defect, which is why it is reversed here in
    // place rather than deleted.
    //
    // The reason deliberately does not name the legacy header even to FORBID
    // it. A first pass wrote "do not add X-PAYMENT", which failed this very
    // assertion — `not.toContain` cannot tell an instruction from a
    // prohibition. Rewording to "ONLY that header name" keeps the guard
    // literal, costs fewer bytes against the #1591 mean, and avoids handing an
    // agent a negated header name to be primed by.
    expect(res.data.reason).toContain('PAYMENT-SIGNATURE')
    expect(res.data.reason).not.toContain('X-PAYMENT')
  })

  it('the optional-cap nudge still fires on the erc7710 branch', async () => {
    const res = await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)
    expect(res.data.cap_warning).toBeTruthy()
  })

  /**
   * #2051 in miniature, fixed for THIS branch only.
   *
   * `payment_required` is merchant-controlled input. Because #1453 made the two
   * option selectors mutually exclusive, a cap compared against the standard
   * entry says nothing about the erc7710 entry the branch actually authorizes —
   * so a merchant could advertise a cheap standard price beside an expensive
   * erc7710 one and walk straight through a user-stated spending limit. That is
   * a bypass an attacker chooses to trigger, not a guard that merely fails to
   * fire, which is why it is proven in both directions here.
   */
  describe('the cap binds the option that is ACTUALLY authorized', () => {
    it('REFUSES when the erc7710 entry exceeds the cap, though the standard entry does not', async () => {
      // 2 USDC cap. Standard entry 1.50 (under), erc7710 entry 2.50 (over).
      // Pre-#2041-review this returned a signable child for 2.50 USDC.
      const payload = await rawQuotePay(
        ERC7710_PAYMENT_REQUIRED,
        DELEGATION_AGENT,
        true,
        { max_amount_human: '2' },
      )

      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.code).toBe(AgentPaymentFailureCode.PriceExceedsMax)
      // The cap is PRE-network on this branch too: nothing was authorized.
      expect(recordedCalls().find((c) => new URL(c.url).pathname === '/x402')).toBeUndefined()
    })

    it('POSITIVE CONTROL — an IN-cap erc7710 payment still succeeds', async () => {
      // Same fixture, same branch, cap raised above the erc7710 entry. Proves
      // the fix refuses the right thing rather than refusing everything.
      const res = await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
        max_amount_human: '3',
      })

      expect(res.data.settlement_scheme).toBe('erc7710')
      expect(authorizeBody().amount).toBe(ERC7710_ATOMIC)
    })

    it('the atomic spelling of the cap binds the erc7710 entry too', async () => {
      const payload = await rawQuotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
        max_amount: STANDARD_ATOMIC, // exactly the standard entry's price
      })

      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.code).toBe(AgentPaymentFailureCode.PriceExceedsMax)
    })

    it('does NOT over-bind: a cheap erc7710 entry is payable under a cap the standard entry exceeds', async () => {
      // The mirror defect, found by the re-review. Before the reordering the
      // pre-network check refused this outright with
      //   "Authorized amount 3000000 exceeds max_amount_human 1 USDC"
      // — a refusal citing an amount that was never going to be authorized. It
      // failed SAFE, which is exactly why it could ship unnoticed; it also hit
      // the recipient-pinned population this issue exists to unblock, since
      // they are the ones on the erc7710 branch.
      const res = await quotePay(CHEAP_ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
        max_amount_human: '1',
      })

      expect(res.data.settlement_scheme).toBe('erc7710')
      expect(authorizeBody().amount).toBe(CHEAP_ERC7710_ATOMIC)
    })

    it('the atomic spelling does not over-bind either', async () => {
      const res = await quotePay(CHEAP_ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
        max_amount: CHEAP_ERC7710_ATOMIC, // exactly the erc7710 price
      })

      expect(res.data.settlement_scheme).toBe('erc7710')
      expect(authorizeBody().amount).toBe(CHEAP_ERC7710_ATOMIC)
    })

    it('POSITIVE CONTROL — the same fixture on a LEGACY rail IS refused, because there the expensive entry is the authorized one', async () => {
      // The control that keeps the fix honest: "do not over-bind" must not
      // decay into "do not bind". Same payment_required, same cap; only the
      // rail differs, and with it which entry is authorized.
      const payload = await rawQuotePay(
        CHEAP_ERC7710_PAYMENT_REQUIRED,
        LEGACY_AGENT,
        false,
        { max_amount_human: '1' },
      )

      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.code).toBe(AgentPaymentFailureCode.PriceExceedsMax)
      expect(recordedCalls().find((c) => new URL(c.url).pathname === '/x402')).toBeUndefined()
    })

    it('POSITIVE CONTROL — the 3009 branch keeps capping against the standard entry', async () => {
      // The same cap that refuses above must still ALLOW the bridge, because
      // there the standard entry IS the authorized one. A fix that simply
      // capped harder everywhere would break this.
      const res = await quotePay(PAYMENT_REQUIRED, LEGACY_AGENT, false, {
        max_amount_human: '2',
      })

      expect(res.data.payment_id).toBe('pay_x402')
      expect(authorizeBody().settlementScheme).toBe('eip3009')
    })
  })

  /**
   * A merchant advertising ONLY erc7710 is payable now, so a CAPPED call must
   * not be refused as "no payment option Haven can settle" while the same call
   * uncapped succeeds — stating a spending limit must never be the thing that
   * breaks a purchase.
   */
  describe('a merchant advertising ONLY erc7710', () => {
    it('is payable with a cap that covers it', async () => {
      const res = await quotePay(ERC7710_ONLY_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
        max_amount_human: '3',
      })

      expect(res.data.settlement_scheme).toBe('erc7710')
      expect(authorizeBody().amount).toBe(ERC7710_ATOMIC)
    })

    it('still REFUSES a cap it exceeds — the widened guard did not disable the cap', async () => {
      const payload = await rawQuotePay(
        ERC7710_ONLY_PAYMENT_REQUIRED,
        DELEGATION_AGENT,
        true,
        { max_amount_human: '1' },
      )

      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.code).toBe(AgentPaymentFailureCode.PriceExceedsMax)
      expect(recordedCalls().find((c) => new URL(c.url).pathname === '/x402')).toBeUndefined()
    })

    it('is still refused on a LEGACY rail, which genuinely cannot settle it', async () => {
      const payload = await rawQuotePay(ERC7710_ONLY_PAYMENT_REQUIRED, LEGACY_AGENT, false, {
        max_amount_human: '3',
      })

      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.message).toContain('No compatible payment option')
    })
  })

  /**
   * The backend has supported replay dedup on this branch all along — the
   * lookup runs before the funding-shape branch and the erc7710 insert carries
   * `conflictTarget: 'x402_idempotency_key'`. It was never invoked, because the
   * SDK options bag had no way to say the key. A retried call therefore minted
   * a second INDEPENDENTLY SIGNABLE settlement child for one purchase, and on
   * this scheme the signed artifact is spend authority, not a funding step.
   */
  describe('idempotency on the erc7710 branch', () => {
    it('sends the caller idempotency_key on the authorize, so a retry can replay', async () => {
      await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
        idempotency_key: 'x402:generic-7710:abc',
      })

      expect(authorizeBody().idempotencyKey).toBe('x402:generic-7710:abc')
    })

    it('sends the SAME key on a repeated call, which is what makes the replay one purchase', async () => {
      const seen: unknown[] = []
      for (let i = 0; i < 2; i++) {
        clearCalls()
        await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, {
          idempotency_key: 'x402:generic-7710:abc',
        })
        seen.push(authorizeBody().idempotencyKey)
      }
      expect(seen).toEqual(['x402:generic-7710:abc', 'x402:generic-7710:abc'])
    })

    it('a replayed key whose payment already settled answers with the original payment (#3417)', async () => {
      stubFetch({
        'GET /machine-payments/agent': { status: 200, body: DELEGATION_AGENT },
        'POST /x402': { status: 200, body: settledReplayBody(PAYMENT_REQUIRED.resource.url) },
      })
      const res = ok(
        await handlers().haven_pay_x402_quote({
          payment_required: ERC7710_PAYMENT_REQUIRED,
          idempotency_key: 'x402:generic-7710:settled',
        }),
      ) as { data: Record<string, any> }
      // #3417: the original payment as a done state — no retry, no signer, no
      // second payment. Before the fix this was a 500 with "retry once".
      expect(res.data).toMatchObject({
        payment_id: 'pay_settled_7710',
        status: 'confirmed',
        settled: true,
        idempotent_replay: true,
        settlement_tx_hash: '0x' + '7d'.repeat(32),
        next_action: 'none',
      })
      expect(res.data.next_tool).toBeUndefined()
      expect(res.data.next_tool_omitted_reason).toMatch(/already settled/)
      expect(res.data.agent_summary).toMatchObject({ payment_id: 'pay_settled_7710', status: 'confirmed', amount: '0.001', token: 'USDC' })
      expect(res.data).toMatchObject({ resource_url: expect.any(String), merchant_to: expect.any(String), explorer_url: expect.any(String), chain_id: 84532 })
      expect(res.data).not.toHaveProperty('delivered')
      expect(res.data.reason).toMatch(/cannot re-deliver/)
      expect(recordedCalls().filter((c) => new URL(c.url).pathname.endsWith('/settle'))).toEqual([])
    })

    it('a replayed key whose confirmed row pays someone else is a 409 collision, never "settled" (#3417)', async () => {
      // An EIP-3009 funding-leg row's payee is the delegate: its confirmed
      // tx_hash proves only that the delegate was funded.
      stubFetch({
        'GET /machine-payments/agent': { status: 200, body: DELEGATION_AGENT },
        'POST /x402': {
          status: 200,
          body: settledReplayBody(PAYMENT_REQUIRED.resource.url, { to: '0x' + '99'.repeat(20) }),
        },
      })
      const res = (await handlers().haven_pay_x402_quote({
        payment_required: ERC7710_PAYMENT_REQUIRED,
        idempotency_key: 'x402:generic-7710:reused',
      })) as Record<string, any>
      expect(res.success).toBe(false)
      expect(res.statusCode).toBe(409)
      expect(res.next_action).toBe('stop_and_tell_user')
      expect(JSON.stringify(res)).not.toContain('"settled":true')
    })

    it('omits the field entirely when the caller gave no key, keeping the old request shape', async () => {
      await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)
      expect(authorizeBody()).not.toHaveProperty('idempotencyKey')
    })
  })

  /**
   * A recipient-PINNED budget cannot fund the delegate EOA, so 3009-mode is
   * structurally impossible for it (owner decision 2026-07-15) and the backend
   * answers 403. Before #2041 that was the ONLY answer a pinned agent could get
   * from this tool — for EVERY merchant, including one advertising erc7710 —
   * because the generic path never asked for anything else.
   */
  describe('recipient-pinned budgets', () => {
    const PINNED_403 = {
      status: 403,
      body: {
        error:
          'Agent has no delegation able to fund EIP-3009 settlement for USDC. ' +
          '3009-mode needs an open (unpinned) budget delegation — merchant-pinned budgets settle via erc7710 only.',
      },
    }

    it('still refuses with the existing 403 at a 3009-only merchant', async () => {
      stubFetch({
        'GET /machine-payments/agent': { status: 200, body: DELEGATION_AGENT },
        'POST /x402': PINNED_403,
      })
      const payload = await handlers().haven_pay_x402_quote({
        payment_required: PAYMENT_REQUIRED,
      })
      expect(payload.success).toBe(false)
      if (payload.success) throw new Error('expected failure')
      expect(payload.message).toContain('erc7710 only')
      expect(authorizeBody().settlementScheme).toBe('eip3009')
    })

    it('reaches the scheme it CAN settle at an erc7710 merchant, instead of that 403', async () => {
      // The severity correction this issue understated: a pinned agent could
      // not pay ANY merchant through this tool, not merely pay them
      // sub-optimally.
      const res = await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)
      expect(res.data.settlement_scheme).toBe('erc7710')
      expect(authorizeBody().settlementScheme).toBe('erc7710')
    })
  })

  /**
   * #3476 — the allowance block. The plain-HTTP sibling must answer with the
   * budget visibility the catalog preflight provides: `{ rail, sufficient,
   * remaining_atomic, source }` from `active_delegations`, degraded to
   * `sufficient: null` + a warning on a failed read, never a refusal.
   * Additive only: every pre-existing field of the successful result is
   * untouched, and the degraded shape keeps the key PRESENT (mirroring
   * `catalog-purchase.ts`'s own catch shape).
   */
  describe('#3476: allowance block', () => {
    // 5 USDC remaining on the delegated budget — above the standard entry's
    // 1.5 USDC and the erc7710 entry's 2.5 USDC, below the expensive-standard
    // fixture's 3 USDC mirror where a deliberate insufficiency is wanted.
    const BUDGET = {
      agent_id: 'agt_1',
      account_address: '0xSafe',
      delegate_address: '0xDelegate',
      chain_id: 8453,
      allowances: [{
        id: 'allowance-1',
        token_address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        token_symbol: 'USDC',
        configured_amount: '5000000',
        reset_period_min: 60,
        onchain: {
          amount: '5000000', spent: '0', remaining: '5000000', effective_spent: '0',
          reset_time_min: 60, last_reset_min: 0, nonce: 0, is_reset_pending: false,
          remaining_is_from_chain: true,
        },
      }],
    }

    it('CHARACTERIZATION — the successful 3009 result carries every pre-#3476 field', async () => {
      stubFetch({
        'GET /machine-payments/agent': { status: 200, body: DELEGATION_AGENT },
        'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
      })
      const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT)
      // The block is additive; this is the pin that fails if ANY existing
      // field moves, renames, or drops while #3476 lands.
      expect(res.data).toMatchObject({
        payment_id: X402_INTENT_RESPONSE.payment_id,
        payload_hash: '0xfunding',
        expires_at: X402_INTENT_RESPONSE.expires_at,
        retry_url: PAYMENT_REQUIRED.resource.url,
        cap_warning: expect.any(String),
        next_tool: 'mcp__haven-signer__haven_sign_x402',
      })
      expect(res.data.x402.expected.auth.version).toBe(2)
    })

    it('delegation rail, 3009: the block rides the signing context, sourced from active_delegations', async () => {
      // Cap supplied so the ONLY warnings are the allowance ones — the no-cap
      // MISSING_MAX_AMOUNT nudge would sit in the same array.
      const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT, false, { max_amount: '1500000' }, {
        'GET /machine-payments/allowances': { status: 200, body: BUDGET },
      })
      expect(res.data.allowance).toEqual({
        rail: 'delegation',
        sufficient: true,
        remaining_atomic: '5000000',
        source: 'active_delegations',
        remainingAtomic: '5000000',
      })
      expect(res.data.warnings).toEqual([])
      // ONE allowances read — the #3464 canonical spelling rides with it.
      expect(recordedCalls().filter((c) => new URL(c.url).pathname.endsWith('/machine-payments/allowances'))).toHaveLength(1)
    })

    it('same block shape on the erc7710 branch, compared against the entry ACTUALLY authorized', async () => {
      const res = await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true, { max_amount: '2500000' }, {
        'GET /machine-payments/allowances': { status: 200, body: BUDGET },
      })
      expect(res.data.settlement_scheme).toBe('erc7710')
      // The erc7710 entry authorizes 2.5 USDC; 5 USDC covers it.
      expect(res.data.allowance).toEqual({
        rail: 'delegation',
        sufficient: true,
        remaining_atomic: '5000000',
        source: 'active_delegations',
        remainingAtomic: '5000000',
      })
    })

    it('sufficient flips false against a smaller budget without refusing the quote', async () => {
      // 1 USDC remaining — below the 1.5 USDC the intent authorizes
      // (PAYMENT_REQUIRED's maxAmountRequired is the authorization amount).
      const SMALL = {
        ...BUDGET,
        allowances: [{
          ...BUDGET.allowances[0],
          configured_amount: '1000000',
          onchain: { ...BUDGET.allowances[0].onchain, amount: '1000000', remaining: '1000000' },
        }],
      }
      // Visibility, not a gate: the quote still returns a signable intent —
      // the tool's own over-budget answer remains the backend's (the pending
      // state / the typed 403 on each leg), and the enforcer is the real gate.
      const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT, false, { max_amount: '1500000' }, {
        'GET /machine-payments/allowances': { status: 200, body: SMALL },
      })
      expect(res.data.payment_id).toBe(X402_INTENT_RESPONSE.payment_id)
      expect(res.data.allowance).toEqual({
        rail: 'delegation',
        sufficient: false,
        remaining_atomic: '1000000',
        source: 'active_delegations',
        remainingAtomic: '1000000',
      })
      expect(res.data.warnings).toEqual([])
    })

    it('a failed allowances read degrades to sufficient null plus a warning — never a refusal', async () => {
      const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT, false, { max_amount: '1500000' }, {
        'GET /machine-payments/allowances': { status: 500, body: {} },
      })
      // The intent still minted: the block degrades, it does not block.
      expect(res.data.payment_id).toBe(X402_INTENT_RESPONSE.payment_id)
      expect(res.data.payload_hash).toBe('0xfunding')
      // The catalog catch shape: key PRESENT, figures absent, null sufficiency.
      expect(res.data.allowance).toEqual({ rail: 'delegation', sufficient: null, source: 'active_delegations' })
      expect(res.data.warnings).toEqual([
        expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
      ])
      expect(res.data.warnings?.[0]?.message).toContain('on-chain policy')
    })

    it('an OPTIMISTIC remaining (the #1145 fallback) warns instead of asserting a live figure', async () => {
      const OPTIMISTIC = {
        ...BUDGET,
        allowances: [{
          ...BUDGET.allowances[0],
          onchain: { ...BUDGET.allowances[0].onchain, remaining_is_from_chain: false },
        }],
      }
      const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT, false, { max_amount: '1500000' }, {
        'GET /machine-payments/allowances': { status: 200, body: OPTIMISTIC },
      })
      expect(res.data.allowance).toMatchObject({ sufficient: true, remaining_atomic: '5000000' })
      expect(res.data.warnings).toEqual([
        expect.objectContaining({ code: 'ALLOWANCE_READ_OPTIMISTIC' }),
      ])
    })

    it('no budget row for the quoted asset reports sufficient false at zero, still no refusal', async () => {
      const OTHER_TOKEN = {
        ...BUDGET,
        allowances: [{
          ...BUDGET.allowances[0],
          token_address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        }],
      }
      const res = await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT, false, { max_amount: '1500000' }, {
        'GET /machine-payments/allowances': { status: 200, body: OTHER_TOKEN },
      })
      expect(res.data.payment_id).toBe(X402_INTENT_RESPONSE.payment_id)
      expect(res.data.allowance).toEqual({
        rail: 'delegation',
        sufficient: false,
        remaining_atomic: '0',
        source: 'active_delegations',
        remainingAtomic: '0',
      })
      expect(res.data.warnings).toEqual([
        expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
      ])
    })

    it('a LEGACY-rail account gets NO allowance block (never a fabricated delegation row) and no extra read', async () => {
      const res = await quotePay(PAYMENT_REQUIRED, LEGACY_AGENT, false, { max_amount: '1500000' })
      expect(res.data).not.toHaveProperty('allowance')
      expect(res.data.warnings).toEqual([
        expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
      ])
      expect(res.data.warnings?.[0]?.message).toContain('retired')
      expect(recordedCalls().filter((c) => new URL(c.url).pathname.endsWith('/machine-payments/allowances'))).toHaveLength(0)
    })

    it('keeps the #1348 budget WITH the block: exactly ONE agent fetch, no second getAgent', async () => {
      await quotePay(ERC7710_PAYMENT_REQUIRED, DELEGATION_AGENT, true)
      const onErc7710 = recordedCalls().filter((c) =>
        new URL(c.url).pathname.endsWith('/machine-payments/agent'),
      ).length
      clearCalls()
      await quotePay(PAYMENT_REQUIRED, DELEGATION_AGENT)
      const on3009 = recordedCalls().filter((c) =>
        new URL(c.url).pathname.endsWith('/machine-payments/agent'),
      ).length
      expect([onErc7710, on3009]).toEqual([1, 1])
    })

    it('CHARACTERIZATION — a failed agent prefetch still fails the pay exactly as before (no hint, no block)', async () => {
      // Pre-#3476 behaviour unchanged: without the agent the 3009 branch has
      // no delegateAddress hint, so createX402Intent's own agent read fails
      // and the tool refuses — the block is never involved. Pinning the read
      // COUNT (prefetch + the SDK's hint-less fetch) proves #3476 added no
      // allowance read on this dead path.
      stubFetch({
        'GET /machine-payments/agent': { status: 500, body: {} },
        'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
      })
      const payload = await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED })
      expect(payload.success).toBe(false)
      expect(JSON.stringify(payload)).not.toContain('allowance')
      expect(recordedCalls().filter((c) => new URL(c.url).pathname.endsWith('/machine-payments/agent'))).toHaveLength(2)
      expect(recordedCalls().filter((c) => new URL(c.url).pathname.endsWith('/machine-payments/allowances'))).toHaveLength(0)
    })
  })
})

/**
 * #2550 — the next-step fields, pinned before and after adding a role.
 *
 * The defect: `next_tool` is a hardcoded literal naming the DEFAULT local
 * server (`mcp__haven-signer__haven_sign`), and `next_tool_server` is parsed
 * back out of that same literal. A connector run with `--name <slug>` wires
 * `haven-signer-<slug>` instead, so both fields name a server that is not the
 * one the user just set up — while the hosted instructions tell the agent to
 * follow those fields FIRST. Observed on dev 2026-09-04 with `--name devtest`.
 *
 * The fix is deliberately ADDITIVE: `next_tool_server_role` is added, and the
 * three existing fields are left byte-identical. The tests below are the two
 * halves of that decision, and the first half is the one that matters most —
 * an agent following `next_tool` on a default install must see exactly what it
 * saw before, or fixing a named-install bug would have broken every default
 * install to do it.
 */
describe('next-step fields (#2550)', () => {
  it('CHARACTERIZATION: the three existing fields are unchanged on the signer path', async () => {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{
      next_tool: string
      next_tool_server: string
      next_tool_name: string
    }>(await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }))

    // Byte-identical to pre-#2550. Do NOT "fix" these to the named form: the
    // hosted server cannot know a client's slug, and changing them here would
    // break every default install to serve the named minority.
    expect(result.data.next_tool).toBe('mcp__haven-signer__haven_sign_x402')
    expect(result.data.next_tool_server).toBe('haven-signer')
    expect(result.data.next_tool_name).toBe('haven_sign_x402')
  })

  it('adds next_tool_server_role so a named install can resolve the signer', async () => {
    stubFetch({
      'GET /machine-payments/agent': { status: 200, body: AGENT_RESPONSE },
      'POST /x402': { status: 201, body: X402_INTENT_RESPONSE },
    })

    const result = ok<{ next_tool_server_role: string }>(
      await handlers().haven_pay_x402_quote({ payment_required: PAYMENT_REQUIRED }),
    )

    // The role is what a `--name devtest` client resolves against: it looks
    // for the signer among ITS OWN configured servers rather than trusting a
    // name minted by a server that cannot see its config.
    expect(result.data.next_tool_server_role).toBe('signer')
  })
})

// ── #3967: quote-time budget gate, expected_amount, merchant denial hints ─────

describe('haven_quote_x402 #3967 — over-budget / expected_amount / denial stops', () => {
  // The incident the issue files: a 0.10 USDC invoice answering a 402 for
  // 1000 USDC whose Lightning entry carried extra.issuanceDenied. The fixture
  // keeps the shape: an amount far above a plausible budget, plus a denial
  // key on the entry itself.
  const BITREFILL_SHAPED_ACCEPTS = [
    {
      ...PAYMENT_REQUIRED.accepts[0],
      amount: '1000000000',
      maxAmountRequired: '1000000000',
      extra: {
        ...PAYMENT_REQUIRED.accepts[0].extra,
        issuanceDenied: 'invoice_not_found',
      },
    },
  ]
  const OVERBUDGET_PAYMENT_REQUIRED = {
    ...PAYMENT_REQUIRED,
    accepts: BITREFILL_SHAPED_ACCEPTS,
  }
  const DELEGATION_AGENT = { ...AGENT_RESPONSE, execution_rail: 'delegation' }
  const SUFFICIENT_PRECHECK = {
    'POST /machine-payments/budget-precheck': {
      status: 200,
      body: { sufficient: true, remaining_atomic: '5000000' },
    },
  }

  function stubQuote(paymentRequired: unknown, agent: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    stubFetch({
      'GET /paid': {
        status: 402,
        responseHeaders: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(paymentRequired)) },
      },
      'GET /machine-payments/agent': { status: 200, body: agent },
      ...extra,
    })
  }

  it('COMBINED — 1000 USDC 402 far above budget + an issuanceDenied entry: stop, no cap, BOTH warnings', async () => {
    stubQuote(
      OVERBUDGET_PAYMENT_REQUIRED,
      DELEGATION_AGENT,
      {
        // The decided refusal the backend answers for an over-budget compare.
        'POST /machine-payments/budget-precheck': {
          status: 403,
          body: {
            error: 'delegation_budget_exceeded',
            error_code: 'delegation_budget_exceeded',
            remaining_atomic: '5000000',
          },
        },
      },
    )
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    // The quote data itself is still returned…
    expect(result.data.payment_required).toBeDefined()
    expect(result.data.amount).toBe('1000')
    // …but the agent is STOPPED: no pay next step, no prefilled cap.
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_tool).toBeUndefined()
    expect(result.data.next_arguments).toBeUndefined()
    expect(result.data.next_tool_omitted_reason).toBeDefined()
    // Both figures ride in the block, not on the warning.
    expect(result.data.budget_check).toEqual({
      sufficient: false,
      remaining_atomic: '5000000',
      requested_atomic: '1000000000',
    })
    // BOTH warnings, merged — the budget one and the merchant's own denial.
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: 'QUOTE_EXCEEDS_REMAINING_BUDGET' }),
      expect.objectContaining({ code: 'MERCHANT_REPORTED_DENIAL' }),
    ])
    expect(result.data.warnings?.[1]?.message).toContain('issuanceDenied: invoice_not_found')
    // Owner decision: the stop reason names the deposit-address fallback's ONE
    // condition — the user's explicit go-ahead.
    expect(result.data.reason).toContain('explicit go-ahead')
    // A quote never writes to the refusals ledger…
    const precheckCall = recordedCalls().find((c) => c.url.includes('/machine-payments/budget-precheck'))
    expect(precheckCall).toBeDefined()
    expect((precheckCall?.body as Record<string, unknown>).recordRefusal).toBe(false)
    // …and never passes an idempotency key (a stale replay must not answer
    // `replay: true` for a repeat purchase).
    expect((precheckCall?.body as Record<string, unknown>).idempotencyKey).toBeUndefined()
  })

  it('#4458 — an ENDED budget (403 delegation_expired) stops the quote with QUOTE_BUDGET_ENDED, naming the end date and the owner step', async () => {
    stubQuote(
      OVERBUDGET_PAYMENT_REQUIRED,
      DELEGATION_AGENT,
      {
        // The decided refusal the backend answers when the agent's only
        // budget for the token has ENDED (#4458).
        'POST /machine-payments/budget-precheck': {
          status: 403,
          body: {
            error:
              'This x402 payment of 1000 USDC cannot proceed — this budget ended on 2026-10-23; ' +
              'ask the owner to set a new one.',
            error_code: 'delegation_expired',
            phase: 'insufficient_funds',
            next_action: 'fund_account_or_raise_allowance',
            budget_ended_at: '2026-10-23T00:00:00.000Z',
            remaining_atomic: '0',
          },
        },
      },
    )
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    // A decided refusal, not a degrade: the agent is STOPPED.
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_tool).toBeUndefined()
    expect(result.data.budget_check).toEqual({
      sufficient: false,
      remaining_atomic: '0',
      requested_atomic: '1000000000',
    })
    // The budget-ended warning, NOT the over-budget one.
    const codes = (result.data.warnings as Array<{ code: string }>).map((w) => w.code)
    expect(codes).toContain('QUOTE_BUDGET_ENDED')
    expect(codes).not.toContain('QUOTE_EXCEEDS_REMAINING_BUDGET')
    const warning = (result.data.warnings as Array<{ code: string; message: string }>).find(
      (w) => w.code === 'QUOTE_BUDGET_ENDED',
    )!
    // The end date and the owner's next step — never "wait for the period to
    // reset", which is the over-budget remedy and is false here.
    expect(warning.message).toContain('2026-10-23')
    expect(warning.message).toContain('set a new budget')
    expect(warning.message).toContain('Waiting will not help')
    expect(warning.message).not.toContain('grant or raise the budget')
    expect(warning.message).not.toContain('period to reset')
  })

  it('expected_amount mismatch ALONE stops the agent with no cap and no pre-check call', async () => {
    stubQuote(
      PAYMENT_REQUIRED, // 1 USDC on the wire
      DELEGATION_AGENT,
      SUFFICIENT_PRECHECK,
    )
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '0.10', // the invoice price — 100000 atomic, not 1000000
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(true)
    // #4754: the reason names the token symbol, never the contract address.
    expect(result.data.reason).toContain(`(${result.data.amount} ${result.data.token}) does not match`)
    expect(result.data.asset).toMatch(/^0x[0-9a-fA-F]{40}$/) // non-vacuity: the address exists to leak
    expect(result.data.reason).not.toContain(result.data.asset)
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_tool).toBeUndefined()
    expect(result.data.next_arguments).toBeUndefined()
    expect(result.data.next_tool_omitted_reason).toBeDefined()
    expect(result.data.reason).toContain('explicit go-ahead')
    // The expectation already decided the stop — the budget call is not spent.
    expect(recordedCalls().find((c) => c.url.includes('/machine-payments/budget-precheck'))).toBeUndefined()
  })

  it('expected_amount that MATCHES changes nothing but the explicit false', async () => {
    stubQuote(PAYMENT_REQUIRED, DELEGATION_AGENT, SUFFICIENT_PRECHECK)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '1.5', // the fixture's authorization amount (maxAmountRequired)
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(false)
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.next_tool).toBe('mcp__haven__haven_pay_x402_quote')
    expect(result.data.next_arguments?.max_amount_human).toBeDefined()
  })

  it('an UNAVAILABLE pre-check fails open: cap still prefilled, sufficient null, a warning', async () => {
    stubQuote(PAYMENT_REQUIRED, DELEGATION_AGENT, {
      'POST /machine-payments/budget-precheck': { status: 500, body: { error: 'down' } },
    })
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.budget_check).toEqual({
      sufficient: null,
      requested_atomic: '1500000',
    })
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
    ])
    expect(result.data.next_action).toBe(AgentPaymentNextAction.SignAndSubmitPayment)
    expect(result.data.next_arguments?.max_amount_human).toBe('1.5')
  })

  // #5205 changed this ON PURPOSE. It used to pin "a CHAIN mismatch skips the
  // check: sufficient null, no warning, cap still prefilled" — a quote that
  // said to go on for a payment the backend then refused. A merchant with no
  // option on the agent's chain is now a stop: still no pre-check call (there
  // is no amount on that chain to ask about), and no prefilled cap.
  it('a CHAIN mismatch is a stop: no pre-check call, no budget_check, no prefilled cap', async () => {
    stubQuote(PAYMENT_REQUIRED, { ...DELEGATION_AGENT, chain_id: 999999 }, SUFFICIENT_PRECHECK)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(recordedCalls().find((c) => c.url.includes('/machine-payments/budget-precheck'))).toBeUndefined()
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.quote_stop_cause).toBe('X402_NO_OPTION_ON_AGENT_CHAIN')
    expect(result.data.budget_check).toBeUndefined()
    expect(result.data.next_tool).toBeUndefined()
    expect(result.data.next_arguments).toBeUndefined()
  })

  it('an amount EXACTLY equal to remaining is not refused — the backend refuses only on <', async () => {
    stubQuote(PAYMENT_REQUIRED, DELEGATION_AGENT, {
      'POST /machine-payments/budget-precheck': {
        status: 200,
        body: { sufficient: true, remaining_atomic: '1500000' },
      },
    })
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.budget_check).toEqual({
      sufficient: true,
      remaining_atomic: '1500000',
      requested_atomic: '1500000',
    })
    expect(result.data.next_arguments?.max_amount_human).toBe('1.5')
  })

  it('warnings MERGE: X402_SCHEME_UNKNOWN survives beside the denial hint', async () => {
    // Agent read fails (scheme unknown) while the merchant denies issuance —
    // both are facts about the quote and neither may overwrite the other.
    stubFetch({
      'GET /paid': {
        status: 402,
        responseHeaders: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(OVERBUDGET_PAYMENT_REQUIRED)) },
      },
      'GET /machine-payments/agent': { status: 500, body: {} },
    })
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: 'X402_SCHEME_UNKNOWN' }),
      expect.objectContaining({ code: 'ALLOWANCE_CHECK_UNAVAILABLE' }),
      expect.objectContaining({ code: 'MERCHANT_REPORTED_DENIAL' }),
    ])
    // The denial hint flips nothing: no budget answer was possible, so the
    // quote proceeds exactly as a scheme-unknown quote always has.
    expect(result.data.next_action).toBe(AgentPaymentNextAction.SignAndSubmitPayment)
    expect(result.data.next_arguments?.max_amount_human).toBe('1000')
  })

  it('a denial hint ALONE is informational: safe_to_continue stays true and no cap changes', async () => {
    const denialOnly = {
      ...PAYMENT_REQUIRED,
      accepts: [
        {
          ...PAYMENT_REQUIRED.accepts[0],
          extra: { ...PAYMENT_REQUIRED.accepts[0].extra, issuanceDenied: 'invoice_not_found' },
        },
      ],
    }
    stubQuote(denialOnly, DELEGATION_AGENT, SUFFICIENT_PRECHECK)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(result.data.warnings).toEqual([
      expect.objectContaining({ code: 'MERCHANT_REPORTED_DENIAL' }),
    ])
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.expected_settleable).toBe(true)
    expect(result.data.next_arguments?.max_amount_human).toBe('1.5')
  })
})

describe('haven_quote_x402 #4830 — a stated expected_amount is never skipped silently', () => {
  // The agent read only chooses BETWEEN the merchant's erc7710 and standard
  // options, so the comparison is decided without it wherever that choice
  // cannot change the answer; when it genuinely cannot be made the result says
  // so and stops. Never `safe_to_continue: true` on a price nobody compared.
  const FACILITATOR = '0x4444444444444444444444444444444444444444'
  const STANDARD_ATOMIC = '1500000' // 1.5 USDC — the fixture's maxAmountRequired
  const ERC7710_ATOMIC = '2500000' // 2.5 USDC
  const DELEGATION_AGENT = { ...AGENT_RESPONSE, execution_rail: 'delegation' }

  /** A merchant advertising a standard entry and an erc7710 one at `erc7710Atomic`. */
  function twoEntries(erc7710Atomic: string) {
    return {
      ...PAYMENT_REQUIRED,
      accepts: [
        ...PAYMENT_REQUIRED.accepts,
        {
          ...PAYMENT_REQUIRED.accepts[0],
          amount: erc7710Atomic,
          maxAmountRequired: erc7710Atomic,
          extra: { assetTransferMethod: 'erc7710', facilitatorAddresses: [FACILITATOR] },
        },
      ],
    }
  }

  /** The cross-network USDC fixture: Base-Sepolia USDC advertised on Base mainnet. */
  const UNKNOWN_DECIMALS_PAYMENT_REQUIRED = {
    ...PAYMENT_REQUIRED,
    accepts: [
      {
        ...PAYMENT_REQUIRED.accepts[0],
        network: 'eip155:8453',
        asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      },
    ],
  }

  function stubQuote(
    paymentRequired: unknown,
    agentRoute: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) {
    stubFetch({
      'GET /paid': {
        status: 402,
        responseHeaders: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(paymentRequired)) },
      },
      'GET /machine-payments/agent': agentRoute,
      ...extra,
    })
  }

  const READ_500 = { status: 500, body: {} }
  const READ_401 = { status: 401, body: { error: 'unauthorized' } }
  const READ_403 = { status: 403, body: { error: 'forbidden' } }

  it('decides a mismatch WITHOUT the agent read: one entry at 1.5, expected 0.10, read 500', async () => {
    stubQuote(PAYMENT_REQUIRED, READ_500)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '0.10',
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(true)
    expect(result.data.price_comparison_made).toBeUndefined()
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_tool).toBeUndefined()
    expect(result.data.next_arguments).toBeUndefined()
    expect(result.data.next_tool_omitted_reason).toBeDefined()
    // The quote data itself is still returned.
    expect(result.data.amount).toBe('1.5')
    // No warning on a stopped quote invites the agent to proceed.
    expect(result.data.warnings).toBeUndefined()
    // The expectation already decided the stop — the budget call is not spent.
    expect(recordedCalls().find((c) => c.url.includes('/machine-payments/budget-precheck'))).toBeUndefined()
  })

  it('decides a MATCH without the agent read: one entry at 1.5, expected 1.5, read 500', async () => {
    stubQuote(PAYMENT_REQUIRED, READ_500)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '1.5',
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(false)
    expect(result.data.price_comparison_made).toBeUndefined()
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.next_arguments?.max_amount_human).toBe('1.5')
  })

  it('decides a mismatch when the stated price equals NEITHER of two differently priced entries', async () => {
    stubQuote(twoEntries(ERC7710_ATOMIC), READ_500)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '0.10',
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(true)
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_arguments).toBeUndefined()
  })

  it('decides when both entries carry the SAME authorization amount, read 500', async () => {
    stubQuote(twoEntries(STANDARD_ATOMIC), READ_500)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '1.5',
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(false)
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.next_arguments?.max_amount_human).toBe('1.5')
  })

  it('NOT COMPARED: two entries priced differently, expected equal to exactly one, read 500', async () => {
    stubQuote(twoEntries(ERC7710_ATOMIC), READ_500)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '1.5', // the standard entry's amount; the erc7710 one is 2.5
      }),
    )
    // The result SAYS the comparison was not made — by name.
    expect(result.data.price_comparison_made).toBe(false)
    expect(result.data.price_comparison_not_made_cause).toBe('agent_read_failed')
    expect(result.data.price_differs_from_expected).toBeUndefined()
    // No `safe_to_continue: true`, no prefilled cap, no pay step.
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_tool).toBeUndefined()
    expect(result.data.next_arguments).toBeUndefined()
    expect(result.data.next_arguments?.max_amount_human).toBeUndefined()
    // The step follows the cause: a transient read failure is worth one re-quote.
    expect(result.data.next_action).toBe(AgentPaymentNextAction.RetryWithExplicitContext)
    expect(result.data.next_tool_omitted_reason).toBeDefined()
    // The quote object itself is still returned.
    expect(result.data.payment_required).toBeDefined()
    expect(result.data.amount).toBe('1.5')
    // The prose says the comparison was not made — never that the price
    // differs, and never the deposit-address fallback.
    expect(result.data.reason).toContain('NOT compared')
    expect(result.data.reason).not.toContain('does not match')
    expect(result.data.reason).not.toContain('differs')
    expect(result.data.reason).not.toContain('deposit address')
    // No warning on the same result tells the agent to proceed.
    expect(result.data.warnings).toBeUndefined()
    // The budget pre-check is not spent on a quote that is stopping.
    expect(recordedCalls().find((c) => c.url.includes('/machine-payments/budget-precheck'))).toBeUndefined()
  })

  it('NOT COMPARED with a REFUSED read (401): the step stops instead of re-quoting', async () => {
    stubQuote(twoEntries(ERC7710_ATOMIC), READ_401)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '1.5',
      }),
    )
    expect(result.data.price_comparison_made).toBe(false)
    expect(result.data.price_comparison_not_made_cause).toBe('agent_read_refused')
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_arguments).toBeUndefined()
    expect(result.data.reason).toContain('refused')
  })

  it('NOT COMPARED with a REFUSED read (403): same stop', async () => {
    stubQuote(twoEntries(ERC7710_ATOMIC), READ_403)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '1.5',
      }),
    )
    expect(result.data.price_comparison_not_made_cause).toBe('agent_read_refused')
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
  })

  it('NOT COMPARED on UNKNOWN DECIMALS: the cross-network USDC fixture stops', async () => {
    stubQuote(UNKNOWN_DECIMALS_PAYMENT_REQUIRED, { status: 200, body: DELEGATION_AGENT })
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '0.10',
      }),
    )
    expect(result.data.price_comparison_made).toBe(false)
    expect(result.data.price_comparison_not_made_cause).toBe('unknown_decimals')
    expect(result.data.price_differs_from_expected).toBeUndefined()
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_arguments).toBeUndefined()
    expect(result.data.reason).toContain('NOT compared')
    expect(result.data.reason).not.toContain('does not match')
    expect(result.data.reason).not.toContain('deposit address')
  })

  it('a stated price FINER than the token scale is a decided mismatch (hosted parity)', async () => {
    stubQuote(PAYMENT_REQUIRED, { status: 200, body: DELEGATION_AGENT })
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({
        url: 'http://merchant.test/paid',
        expected_amount: '0.1234567', // 7 decimals against a 6-decimal token
      }),
    )
    expect(result.data.price_differs_from_expected).toBe(true)
    expect(result.data.price_comparison_made).toBeUndefined()
    expect(result.data.safe_to_continue).toBe(false)
    expect(result.data.next_action).toBe(AgentPaymentNextAction.StopAndTellUser)
    expect(result.data.next_arguments).toBeUndefined()
  })

  it('UNCHANGED: with no expected_amount a failed read changes nothing', async () => {
    stubQuote(PAYMENT_REQUIRED, READ_500)
    const result = ok<Record<string, any>>(
      await handlers().haven_quote_x402({ url: 'http://merchant.test/paid' }),
    )
    expect(result.data.price_differs_from_expected).toBeUndefined()
    expect(result.data.price_comparison_made).toBeUndefined()
    expect(result.data.safe_to_continue).toBe(true)
    expect(result.data.next_arguments?.max_amount_human).toBe('1.5')
  })
})
