/**
 * Shared hosted-MCP support — MCP transport serialization, merchant-call
 * context validation, merchant delivery, and the expiry-aware signing context.
 *
 * Extracted VERBATIM from `tools.ts` by #2808 (behavior-preserving move; doc
 * comments moved with the code they explain). These helpers are called from
 * handler bodies in more than one planned capability slice (#2809–#2812):
 * the transport/context validation is the #2282/#2283 fail-closed seam, the
 * delivery helper is the #1300/#1508 merchant leg, and the signing context is
 * the #1138/#1155 local-signer handoff — so they live in shared support,
 * never copied.
 *
 * One-direction dependencies: imports the SDK, the #2807 contract seam, the
 * connector channel, and sibling support modules only. Never imports a
 * capability module.
 */
import { randomUUID } from 'node:crypto'
import {
  AgentPaymentFailureCode,
  AgentPaymentNextAction,
  HavenApiError,
  X402UnexpectedStatusError,
  HavenClient,
  MerchantEgressRefusedError,
  discoverMerchantMcpUrl,
  isSecureX402RetryTarget,
  merchantCheckRefusalBeforePayment,
  merchantCheckRefusalFor,
  sameUrl,
  type X402McpTransport,
  type X402Quote,
} from '@haven_ai/sdk'
import { MCP_TRANSPORT_CASE_HINT } from '../contracts.js'
import { signerCompatibilityNotice } from './signer-compat.js'
import { HostedToolError, egressRefusalBeforeIntent, paymentWindowExpiredErrorFor } from './errors.js'
import { refusalNextStep } from './guidance.js'

/**
 * #1254: the delegation-rail signing fields, forwarded VERBATIM whenever the
 * backend sent them. The x402 quote path always did this; the direct
 * haven_pay/haven_send path dropped them — so the local signer raw-signed the
 * userOp hash and the Hybrid account rejected it at validation (AA24). One
 * helper now, so a future surface cannot re-make the mistake by omission.
 */
export function delegationSignFields(signData: {
  signature_scheme?: string
  typed_data?: Record<string, unknown>
}): Record<string, unknown> {
  return signData.signature_scheme
    ? {
        signature_scheme: signData.signature_scheme,
        typed_data: signData.typed_data,
        // #1255: the same payload as ONE opaque base64 string. A redemption
        // UserOp's callData makes typed_data a multi-KB nested object, and an
        // agent re-emitting it between tool calls can truncate or reshape it.
        // Since #3271 the signer runs the UserOp binding check (the v0.7 hash
        // recomputed from this typed data's own message + domain against
        // payload_hash, plus the pinned domain/EntryPoint constants) on a
        // relayed direct payload exactly as it does on a fetched one, and
        // refuses a mismatch before signing — before #3271 a corrupted relay
        // signed anyway and only failed on-chain (AA24, #3271's own
        // reproduction). The b64 form is copied as a single string; the
        // signer decodes it into the SAME check, so transport gets safer
        // while the trust model is unchanged. Since #3277 these relay fields
        // are the RECOVERY route a signer follows after its
        // `haven_sign({ payment_id })` refusal (see
        // `directSignerCompatibilityNotice`). Since #3495 they are no longer
        // unconditional on the direct-payment tools: `haven_send` / `haven_pay`
        // are compact by default (this function returns only
        // `signature_scheme` there), and these bulky fields ride the result
        // only on a same-`idempotency_key` re-run with
        // `include_signing_payload: true` — mirroring the x402 quote tools'
        // #1272 contract, which this same function has always implemented.
        ...(signData.typed_data
          ? {
              typed_data_b64: Buffer.from(JSON.stringify(signData.typed_data)).toString('base64'),
            }
          : {}),
      }
    : {}
}

/**
 * #3495 (review correction, 2026-09-30): a fresh per-call `idempotency_key`
 * for a direct payment (`haven_send` / `haven_pay`) when the caller passed
 * none — generated in the HOSTED TOOL, not the SDK, because only the hosted
 * server needs to hand the caller a key to echo back on the opt-in re-run
 * (the SDK's own callers already choose their own keys or accept none).
 *
 * DELIBERATELY RANDOM, not derived from the payment's parameters. A first
 * design bucketed a hash of token/amount/recipient/budget ids into a 5-minute
 * window, mirroring the x402 tools' `buildX402IdempotencyKey`
 * (`@haven_ai/sdk`'s `x402.ts`) — but x402's key identifies a QUOTE for one
 * paid resource, where two calls with the same parameters inside the bucket
 * really are the same purchase. A direct send has no such identity: "send 5
 * USDC to 0xabc" said twice in five minutes is routinely two DIFFERENT
 * payments (two tips, two payouts), and bucketing them onto the same key
 * would make the backend's replay (`findPaymentReplay`, `payments.ts`) return
 * the FIRST payment for the second call — an agent told the second send
 * succeeded while no second transfer ever happened. Randomness makes every
 * no-key call its own payment by default, exactly like omitting the key
 * always has; the ONLY way two calls share a payment is the caller
 * deliberately echoing the same key back (the `include_signing_payload: true`
 * opt-in re-run this key exists for).
 */
export function generateDirectIdempotencyKey(): string {
  return `direct:${randomUUID()}`
}

/** The probe failure shape that means "this URL is not the MCP endpoint". */
export function isMerchantEndpointMiss(err: unknown): boolean {
  // #1300: the typed class is authoritative; the message check keeps the
  // predicate working against an older bundled SDK during version skew.
  if (err instanceof X402UnexpectedStatusError) return true
  return (
    err instanceof HavenApiError &&
    (err.message.includes('Expected an x402 quote response') ||
      (typeof err.body === 'object' &&
        err.body != null &&
        'mcpSessionNotEstablished' in err.body &&
        err.body.mcpSessionNotEstablished === true))
  )
}

/**
 * #2979: the merchant answered the `tools/call` probe with its OWN
 * machine-readable "cannot settle right now" refusal — the demo merchant's
 * `/mcp` settlement-readiness gate answers `503
 * { error: 'merchant_not_ready', reason_code, settlements_remaining,
 * fail_floor, retry_after_s }` before ever issuing a 402 — rather than a
 * genuine "this is not the x402 endpoint" miss.
 *
 * Before this, BOTH shapes were just "some non-402 status" to
 * `isMerchantEndpointMiss`, so this one was funnelled into the #1271
 * same-origin discovery fallback below, which (rightly) also failed to find
 * a document at a URL that already WAS the correct endpoint — and the agent
 * was told "no discovery document was found", discarding the merchant's own,
 * perfectly clear reason entirely. Checked FIRST, before the discovery
 * heuristic, so an honest capacity refusal is reported as itself.
 *
 * #5174: the classifier is not MCP-specific — it reads the merchant's own 503
 * body, whatever transport carried it — so the plain-HTTP quote path
 * (`tools/plain-http-x402.ts`) calls it too, on the error `quoteX402` throws
 * for a non-402 answer. The kit (`packages/paywall-proxy`) sends the same
 * shape while its upstream refuses the merchant's key, with
 * `reason_code: upstream_auth_refused | upstream_payment_required`. One
 * classifier, so the two surfaces cannot drift.
 */
export function merchantNotReadyErrorFor(err: unknown): HostedToolError | null {
  if (!(err instanceof X402UnexpectedStatusError) || err.statusCode !== 503) return null
  const body = err.body
  // Only the merchant's OWN refusal shape maps here. A bare 503 (a load
  // balancer, an HTML outage page, a non-JSON body) is not a capacity
  // signal and keeps going through the #1271 discovery path.
  if (!body || typeof body !== 'object' || (body as Record<string, unknown>).error !== 'merchant_not_ready') {
    return null
  }
  const { reason_code, settlements_remaining, fail_floor, retry_after_s } = body as Record<string, unknown>
  // #3834: an out-of-gas refusal does not recover by waiting. The demo
  // merchant refuses below its fail floor and its settlement wallet does not
  // refill itself, so "retry after 60s" sent agents into a loop of refusals
  // while an operator had to top the wallet up. The sentence is Haven's own,
  // keyed on the reason code — merchant prose is never repeated
  // (docs/security/hosted-egress.md). Every other reason keeps the wording
  // below, byte for byte.
  if (reason_code === MERCHANT_OUT_OF_GAS_REASON) {
    return new HostedToolError({
      code: AgentPaymentFailureCode.MerchantNotReady,
      message: merchantOutOfGasMessage(settlements_remaining, fail_floor),
      statusCode: 503,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: "the merchant's operator must top up its settlement wallet first; re-quote after that" }),
      // Still a re-quote once the wallet is topped up — the documented wire
      // field stays true.
      retryWithNewQuote: true,
    })
  }
  return new HostedToolError({
    code: AgentPaymentFailureCode.MerchantNotReady,
    message:
      'The merchant refused this call: it cannot settle a payment right now' +
      (typeof reason_code === 'string' ? ` (reason_code: ${reason_code})` : '') +
      (typeof settlements_remaining === 'number'
        ? `, settlements_remaining: ${settlements_remaining}`
        : '') +
      '. No payment was created.' +
      (typeof retry_after_s === 'number'
        ? ` Retry after approximately ${retry_after_s}s.`
        : ' This is often transient; retry later.'),
    statusCode: 503,
    nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant needs to recover first; re-quote after retry_after_s' }),
    // Genuinely retryable — unlike a rejection, nothing about THIS call was
    // wrong; the merchant's own wallet needs to recover first.
    retryWithNewQuote: true,
  })
}

/**
 * #5198: a merchant kit proxy refused the unpaid request because the product's
 * pre-payment check (#5184) did not say "sell": `400 { error:
 * 'sell_check_refused', code }`, with one code from a closed set. Reported as
 * itself, under `MERCHANT_CHECK_REFUSED`, instead of as a wrong request.
 *
 * It takes a status and a body, not an error, so the plain-HTTP quote (which
 * holds the SDK's `X402UnexpectedStatusError`) and the pay tool's own probe
 * (which holds the raw answer) share it. The decision is the SDK's
 * `merchantCheckRefusalFor`, the same function the SDK's paid retry and the
 * outcome report use; this only builds the hosted refusal around it. It
 * returns null for every other answer, so nothing else changes: a rate-limited
 * check is a 429 and keeps today's reporting.
 *
 * The message is built from the closed-set code alone. The merchant's own
 * `message` is never repeated (docs/security/hosted-egress.md).
 *
 * Nothing was funded: both callers are before `POST /x402`. `unavailable` is
 * "try again later", so it alone sets `retry_with_new_quote`; `not_found` and
 * `not_allowed` are final for this target.
 */
export function merchantCheckRefusedErrorFor(status: number, body: unknown): HostedToolError | null {
  const code = merchantCheckRefusalFor(status, body)
  if (code === null) return null
  // The wording is the SDK's, shared with the local runtime (`packages/mcp`).
  const answer = merchantCheckRefusalBeforePayment(code)
  return new HostedToolError({
    code: AgentPaymentFailureCode.MerchantCheckRefused,
    message: answer.message,
    statusCode: 400,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: answer.nextToolOmittedReason,
    }),
    ...(answer.retryLater ? { retryWithNewQuote: true } : {}),
  })
}

/** The demo merchant's reason code for a settlement wallet below its fail floor (#2979). */
export const MERCHANT_OUT_OF_GAS_REASON = 'settlement_wallet_out_of_gas'

/**
 * #3834: Haven's message for an out-of-gas `merchant_not_ready` refusal. The
 * local runtime (`packages/mcp/src/tools.ts`) writes the same sentence; the
 * hosted and local tests pin the same literal, which is the parity check.
 */
function merchantOutOfGasMessage(settlementsRemaining: unknown, failFloor: unknown): string {
  const remaining = typeof settlementsRemaining === 'number' ? settlementsRemaining : null
  const floor = typeof failFloor === 'number' ? failFloor : null
  const figures =
    remaining !== null && floor !== null
      ? ` It has gas for ${remaining} more settlement${remaining === 1 ? '' : 's'} and refuses new payments below ${floor} (settlements_remaining: ${remaining}, fail_floor: ${floor}).`
      : remaining !== null
        ? ` settlements_remaining: ${remaining}.`
        : ''
  return (
    `The merchant refused this call: its settlement wallet is out of gas (reason_code: ${MERCHANT_OUT_OF_GAS_REASON}).` +
    figures +
    ' No payment was created.' +
    " The merchant's operator must top up its settlement wallet; until then every retry is refused again." +
    ' Tell the user, and re-quote once the merchant has been topped up.'
  )
}

/**
 * Keep the original probe error authoritative, but tell the agent what
 * discovery tried — the pre-#1271 failure mode was silent hand-probing.
 */
export function withDiscoveryGuidance(err: unknown, merchantUrl: string, discovered: string | null): unknown {
  if (!(err instanceof HavenApiError)) return err
  const guidance = discovered
    ? `Same-origin discovery resolved the same URL (${discovered}), which still did not answer 402.`
    : `No same-origin discovery document was found at /.well-known/haven-demo-merchant or /. ` +
      `If ${merchantUrl} is a base merchant URL, pass the exact MCP endpoint instead (often <origin>/mcp).`
  // #4470: the cause rides the rebuild, or a marked error reads by status again.
  return new HavenApiError(`${err.message} ${guidance}`, err.statusCode ?? 400, undefined, undefined, err.failureCause)
}

/**
 * Build the MCP tools/call envelope, probe the merchant, and run the #1271
 * bounded same-origin discovery fallback on a non-402 miss (one retry, at
 * the discovered endpoint only). Shared by the generic/catalog quote and pay
 * tools — the callers differ only in whether they construct an intent after
 * this read and where merchantUrl/toolName/toolArguments came from.
 */
export async function quoteMcpToolCall(
  haven: HavenClient,
  input: {
    merchantUrl: string
    toolName: string
    toolArguments: Record<string, unknown>
    idempotencyKey?: string
    /** #3774: the catalog tools pass 'catalog' — they take no URL argument. */
    egressTarget?: 'merchant_url' | 'catalog'
  },
): Promise<{ quote: X402Quote; merchantUrl: string }> {
  const envelope = {
    jsonrpc: '2.0',
    id: `haven-mcp-${Date.now()}`,
    method: 'tools/call',
    params: {
      name: input.toolName,
      arguments: input.toolArguments,
    },
  }
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope),
  }
  let merchantUrl = input.merchantUrl
  // #3097: the merchant URL IS the paid retry target on this family — the
  // signed header is POSTed back to it by haven_complete_mcp_tool. Refuse a
  // public http:// merchant here, before the unpaid probe and long before any
  // intent, rather than at the SDK's deliverPayment seam where the funding leg
  // has already confirmed (haven-reviewer on #3112). NOT re-checked on the
  // discovered endpoint: discoverMerchantMcpUrl keeps only an mcp_url whose
  // origin — scheme included — equals the input's, so a discovered endpoint
  // cannot differ in scheme from an input this line admitted (a re-check
  // there was a guard no test could fail; round 2 of the same review).
  // #3747: the hosted egress policy runs FIRST — a bad target (an IP
  // literal, localhost, a single-label or internal name) is refused before
  // any intent exists, so it can never be refused only after funding. Ahead
  // of assertSecureMerchantUrl also keeps the hosted refusal copy
  // hosted-accurate (spec review 2026-10-07): the SDK-side "(or a loopback /
  // reserved test host)" clause is false on hosted, where the policy refuses
  // those hosts outright.
  if (haven.merchantEgress) {
    try {
      haven.merchantEgress.assertUrl(merchantUrl)
    } catch (err) {
      throw egressRefusalBeforeIntent(err, input.egressTarget ?? 'merchant_url')
    }
  }
  assertSecureMerchantUrl(merchantUrl)
  // This is an MCP-tool purchase, so always negotiate the Streamable-HTTP
  // lifecycle before its unpaid tools/call — exact MCP endpoints can use any
  // same-origin path, not only `/mcp`. A base URL that cannot complete an MCP
  // handshake (#5089: a session, or a stateless server's valid initialize
  // result) is treated as a bounded #1271 discovery miss; it never receives a
  // bare tools/call probe.
  const probe = () => haven.quoteMcpX402(merchantUrl, init, { idempotencyKey: input.idempotencyKey })
  try {
    const quote = await probe()
    return { quote, merchantUrl }
  } catch (probeErr) {
    // #2979: an honest, machine-readable merchant refusal is reported as
    // itself, BEFORE the #1271 "wrong endpoint" heuristic ever runs — see
    // `merchantNotReadyErrorFor`'s own comment for why the ordering matters.
    const notReady = merchantNotReadyErrorFor(probeErr)
    if (notReady) throw notReady
    if (!isMerchantEndpointMiss(probeErr)) throw probeErr
    const discovered = await discoverMerchantMcpUrl(merchantUrl, haven.merchantEgress)
    // Trailing-slash/case echoes of the input are "same URL" — spend the one
    // retry only on a genuinely different endpoint.
    if (!discovered || sameUrl(discovered, merchantUrl)) {
      throw withDiscoveryGuidance(probeErr, merchantUrl, discovered)
    }
    const inputUrl = merchantUrl
    merchantUrl = discovered
    try {
      const quote = await probe()
      return { quote, merchantUrl }
    } catch (retryErr) {
      const notReadyAtDiscovered = merchantNotReadyErrorFor(retryErr)
      if (notReadyAtDiscovered) throw notReadyAtDiscovered
      // Label which URL failed — the agent otherwise cannot tell the
      // discovered endpoint's miss from the original probe's.
      if (retryErr instanceof HavenApiError) {
        throw new HavenApiError(
          `${retryErr.message} (at the DISCOVERED endpoint ${discovered}, ` +
            `resolved from ${inputUrl} via the merchant discovery document)`,
          retryErr.statusCode ?? 400,
          undefined,
          undefined,
          retryErr.failureCause,
        )
      }
      throw retryErr
    }
  }
}

/**
 * #3097: the pre-intent form of the SDK's `assertSecureX402RetryTarget`, as a
 * hosted refusal. Module-private on purpose: it has exactly one caller
 * (quoteMcpToolCall), so it is not a shared helper for the #2808
 * ownership map — the rule itself is the SDK's, tested there.
 */
function assertSecureMerchantUrl(merchantUrl: string): void {
  if (isSecureX402RetryTarget(merchantUrl)) return
  throw new HostedToolError({
    code: 'INSECURE_RETRY_TARGET',
    message:
      `Refusing to quote or pay an MCP merchant at ${merchantUrl}: the paid call would carry a ` +
      'payment header to a public http:// endpoint. Use the merchant\'s https URL (or a loopback / ' +
      'reserved test host). Nothing was funded or signed.',
    statusCode: 400,
    nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the merchant\'s https URL as merchant_url; nothing was funded or signed' }),
  })
}

export function serializeMcpTransport(input: X402McpTransport | undefined):
  | { handshake_required: boolean; source: X402McpTransport['source'] }
  | undefined {
  if (!input) return undefined
  return {
    handshake_required: input.handshakeRequired,
    source: input.source,
  }
}

/**
 * #2282: defence in depth behind `mcpTransportArg`. This used to answer
 * `undefined` — "no transport" — for ANY object it did not recognise, which is
 * the same value a caller who passed nothing gets. So a transport that was
 * present but wrong-shaped was indistinguishable from one that was absent, at
 * the last point where anyone could still tell the difference.
 *
 * `undefined`/absent still means absent, and `handshake_required: false` still
 * means the same thing it means to the SDK (`mcpTransport?.handshakeRequired
 * === true` is the only read) — those are legitimate "no handshake" answers. A
 * transport that is PRESENT and unrecognised is refused loudly instead, naming
 * the snake_case/camelCase mismatch that is the common cause.
 *
 * The tool schema refuses that shape first on every hosted call, so this is not
 * the only guard — it is the one that holds if the outer boundary is ever
 * looser than it is today (an older MCP SDK, or `createToolHandlers` driven
 * directly by an embedder). A silent drop here strands a payment; a refusal
 * does not.
 */
export function parseMcpTransport(input: unknown): X402McpTransport | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw mcpTransportShapeError(input)
  }
  const transport = input as { handshake_required?: unknown; source?: unknown }
  if (transport.handshake_required === undefined) throw mcpTransportShapeError(input)
  if (typeof transport.handshake_required !== 'boolean') throw mcpTransportShapeError(input)
  if (transport.handshake_required !== true) return undefined
  if (transport.source !== 'path' && transport.source !== 'bazaar') {
    throw mcpTransportShapeError(input)
  }
  return {
    handshakeRequired: true,
    source: transport.source,
  }
}

function mcpTransportShapeError(input: unknown): HostedToolError {
  const camelCase =
    typeof input === 'object' &&
    input !== null &&
    'handshakeRequired' in (input as Record<string, unknown>)
  return new HostedToolError({
    code: 'INVALID_INPUT',
    message:
      (camelCase
        ? 'mcp_transport was supplied in the SDK camelCase shape. '
        : 'mcp_transport was supplied in a shape Haven does not recognise. ') +
      MCP_TRANSPORT_CASE_HINT +
      ' Nothing was relayed and no funds moved.',
    statusCode: 400,
    status: 'invalid_input',
    phase: 'not_started',
    nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call the same tool with the explicit context this message names; no tool can be named until you supply it' }),
    rail: 'x402',
  })
}

/** Shape returned by haven_pay_x402_quote and used by haven_resume_x402_payment. */
export function buildX402SigningContext(
  intent: Awaited<ReturnType<HavenClient['createX402Intent']>>,
  // #1272: compact by default. On the x402 path the signer fetches the exact
  // signing payload from Haven by payment_id (#1263) and verifies the same
  // Haven-signed binding either way, so the multi-KB typed_data /
  // typed_data_b64 blobs here are redundant in the normal flow — and every
  // byte an agent relays by hand is a chance to recreate the #1255 corruption
  // failure. True restores today's full shape for diagnostics and pre-#1263
  // signers; the recovery loop is re-running the quote tool with the SAME
  // idempotency_key, which replays the ORIGINAL sign_data (#1207 semantics).
  // Stale since #3271, fixed by #3495: direct payments (haven_pay/haven_send)
  // gained the identical payment_id fetch path in #3271, and #3495 gave them
  // this exact compact-by-default / include_signing_payload=true contract too
  // (state-direct-recovery.ts) — they are no longer the exception this
  // comment once carved out.
  includeSigningPayload = false,
) {
  return {
    payment_id: intent.paymentId,
    status: intent.status,
    idempotency_key: intent.idempotencyKey,
    payload_hash: intent.signData.hash,
    expires_at: intent.expiresAt,
    // #1155: state the expected-context version this quote is about to emit, so
    // the agent can compare it against the local signer's advertised set BEFORE
    // signing — the #1143 guard only speaks after a quote already exists. Read
    // from the binding Haven signed rather than re-derived here: the version is
    // an attribute of that binding, and a second derivation could disagree with
    // it. Advisory, not a gate: this surface adds no refusal, and a mismatch is
    // still enforced (fail-closed) by the signer at signing time.
    signer_compatibility: signerCompatibilityNotice(intent.expectedAuth.version),
    // #1138: on the delegation rail the account validates typed data, not
    // payload_hash. When the full payload is requested, pass both through
    // verbatim — the local signer picks the path from the Haven-signed
    // expected context below and refuses the wrong one, so this surface never
    // has to be the thing that gets it right. The scheme marker itself is
    // always kept: it is one small string and tells the agent which rail the
    // intent is on.
    ...(includeSigningPayload
      ? delegationSignFields(intent.signData)
      : intent.signData.signature_scheme
        ? { signature_scheme: intent.signData.signature_scheme }
        : {}),
    // The edge signer needs these to build + sign the EIP-3009 merchant header
    // locally after the funding transfer is relayed via haven_submit.
    x402: {
      accepted: intent.accepted,
      resource_url: intent.resourceUrl,
      merchant_to: intent.merchantTo,
      funding_to: intent.fundingTo,
      expected: {
        payment_id: intent.paymentId,
        payload_hash: intent.signData.hash,
        // MUST be exactly what Haven signed: the backend builds this context
        // from `paymentRequired.resource.url` (the SDK's `intent.resourceUrl`),
        // never the accepted option's own `resource`. Preferring the latter
        // reconstructed a different message whenever a merchant set an
        // option-level `resource` — the signer then refused with
        // "authentication message is invalid", which reads as a credential
        // problem rather than a field mismatch (#1189). The signature is the
        // authority; this surface only relays it.
        resource_url: intent.resourceUrl,
        merchant_to: intent.merchantTo,
        amount: intent.amountAtomic,
        asset: intent.asset,
        network: intent.network,
        expires_at: intent.expiresAt,
        // #1138: without this the signer reconstructs a v1 message, which will
        // not match Haven's v2 signature — the delegation-rail intent then
        // fails closed rather than being signed under a weaker commitment.
        ...(intent.expectedTypedDataHash
          ? { typed_data_hash: intent.expectedTypedDataHash }
          : {}),
        // #1690: relay the payer identity VERBATIM when Haven bound one (v3).
        // Same rule as the #1189 lesson above — the signature is the
        // authority, this surface only relays; omitting a bound field would
        // make every signer rebuild a message that no longer matches.
        ...(intent.payerDelegate ? { payer_delegate: intent.payerDelegate } : {}),
        ...(intent.payerAgentId ? { payer_agent_id: intent.payerAgentId } : {}),
        auth: intent.expectedAuth,
      },
    },
  }
}

/**
 * If a caller's transport serialised an object-typed field to a JSON string,
 * parse it back before schema validation (the object-typed schema would
 * otherwise reject the string). Mirrors the same guard in the edge signer.
 */
export function coerceJsonField(input: unknown, field: string): unknown {
  if (!input || typeof input !== 'object') return input
  const record = input as Record<string, unknown>
  if (typeof record[field] !== 'string') return input
  try {
    return { ...record, [field]: JSON.parse(record[field] as string) }
  } catch {
    return input
  }
}

/**
 * #4470: Haven got the write but its answer never arrived (a timeout, an
 * unreachable backend, an unreadable body). The submission may have taken
 * effect — a re-sent erc7710 settle 409s and its payment_header cannot be
 * recovered (`modules/x402/settle.ts`) — so the step is the status read for
 * this payment id, never a retry and never a new payment. The id comes from
 * the caller: transport errors carry none.
 */
function noAnswerOnSubmitErrorFor(err: unknown, paymentId: string): HostedToolError | null {
  if (!(err instanceof HavenApiError) || err.failureCause?.kind !== 'no_answer') return null
  return new HostedToolError({
    code: 'NO_ANSWER_OUTCOME_UNKNOWN',
    message:
      `Haven did not answer this submission, so whether it took effect is unknown. Do not ` +
      `submit it again and do not create a new payment: read haven_get_payment_status for ` +
      `this payment_id first. ${err.message}`,
    statusCode: err.statusCode,
    paymentId,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.CheckStatusLater,
      nextTool: 'haven_get_payment_status',
      nextArguments: { payment_id: paymentId },
    }),
    suggestedTool: 'haven_get_payment_status',
  })
}

export async function submitSignatureWithExpiryMapping(
  haven: HavenClient,
  paymentId: string,
  signature: string,
): ReturnType<HavenClient['submitSignature']> {
  try {
    return await haven.submitSignature(paymentId, signature)
  } catch (err) {
    const mapped = (await paymentWindowExpiredErrorFor(haven, paymentId, err)) ?? noAnswerOnSubmitErrorFor(err, paymentId)
    if (mapped) throw mapped
    throw err
  }
}

/**
 * #2041: the erc7710 twin of `submitSignatureWithExpiryMapping`.
 *
 * Same mapping, different call: on this scheme the signature is the settlement
 * CHILD, so it goes to `POST /x402/:id/settle` rather than the funding relay.
 * `paymentWindowExpiredErrorFor` keys on rail + expired status behind a 410 and
 * is scheme-agnostic, so an expired child yields the structured
 * `payment_window_expired` refusal instead of a raw API error — which matters
 * more here than on the bridge, because the child's window is the shortest in
 * the system.
 */
export async function submitErc7710WithExpiryMapping(
  haven: HavenClient,
  paymentId: string,
  signature: string,
): Promise<string> {
  try {
    return await haven.submitX402Erc7710(paymentId, signature)
  } catch (err) {
    const mapped = (await paymentWindowExpiredErrorFor(haven, paymentId, err)) ?? noAnswerOnSubmitErrorFor(err, paymentId)
    if (mapped) throw mapped
    throw err
  }
}
