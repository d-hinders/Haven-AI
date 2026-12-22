/**
 * #2811 — the PLAIN-HTTP X402 capability of the hosted MCP surface, carved
 * out of `tools.ts` (which stays the compatibility facade `index.ts`,
 * `server.ts`, tests and embedders import).
 *
 * Four tools, one owner:
 *
 *   quote    haven_quote_x402
 *   pay      haven_pay_x402_quote
 *   resume   haven_resume_x402_payment
 *   report   haven_report_x402_outcome
 *
 * The handler bodies moved VERBATIM: names, schemas (`tools/contracts.ts`),
 * success/failure shapes, request-context behaviour and agent guidance are
 * unchanged, and so are the behaviours this slice carries — the pre-`runTool`
 * strict-parse failure envelope (#2348/#2349), the ONE cap assertion after
 * scheme selection against the option actually authorized (#2041/#2051), the
 * #1450 scheme-preference rule on the generic path, the resume gate on the
 * backend's live `retry_original_x402_request` trigger (#2145), and the
 * report-then-re-read reconciliation shape (#2292).
 *
 * This module NEVER SIGNS: no key material, no signer call site, and no
 * EIP-712/EIP-3009 header construction lives here. Signing context is BUILT
 * (`buildX402SigningContext`, shared support) and the signing itself stays
 * with the local edge signer through `haven_sign_x402` / `haven_sign` — true
 * at the call graph, not just at the import list.
 *
 * DEPENDENCY RULE (epic #2806): this module imports the #2807 contract and
 * parsing seams and the #2808 shared support, and NEVER another capability
 * module. Of the six helpers the #2806 epic review note names as shared with
 * #2810 — `buildMcpToolQuoteResponse`, `quoteWarnings`, `buildX402SigningContext`,
 * `readMaxAmountCap`, `priceSelectedOption`, `HostedToolError` — five have call
 * sites in these bodies and are imported from support below;
 * `buildMcpToolQuoteResponse` appears only inside a comment on the quote path
 * (#2054) and is deliberately NOT imported — importing an unused helper would
 * be a fake edge, not an owned one. Helpers only this slice calls
 * (`coerceJsonField`, `wrongTool`, `resolveResumeState`) stay in shared
 * support per the retained set in
 * `tools/support/shared-helper-ownership.test.ts` — importing them from here
 * keeps the ownership map's single-slice declarations true.
 *
 * #2999 adds a seventh cross-slice import: `settlementPredictionFields`, the
 * #2991 `expected_settlement_scheme` / `expected_funding_leg` /
 * `expected_settleable` / `warnings` field set, now carried by ALL THREE
 * hosted quote tools rather than the two MCP ones. `haven_quote_x402` prefetches
 * the agent the same non-throwing way `haven_pay_x402_quote` already does and
 * feeds it to the shared helper, so this quote can never predict a scheme its
 * own sibling handler would select differently.
 *
 * #3476 adds the `allowance` block to `haven_pay_x402_quote`'s successful
 * results — the budget visibility `haven_prepare_catalog_purchase`'s preflight
 * already provides, for the plain-HTTP sibling. The read is capability-local
 * (`delegationAllowanceBlock`, then in this file): on current dev the catalog
 * tool no longer runs a client-side budget read at all (the #3054 compare
 * moved server-side into `POST /machine-payments/budget-precheck`), so there
 * was no shared helper left to extract and the ownership map stayed untouched.
 */
import {
  AgentPaymentFailureCode,
  AgentPaymentNextAction,
  HavenApiError,
  HavenClient,
  HavenPaymentStateError,
  selectErc7710PaymentOption,
  selectStandardPaymentOption,
  selectX402SettlementScheme,
  normalizePaymentRequired,
  parsePaymentRequiredResponse,
  resolveTokenFromAddress,
  resolveX402RetryTarget,
  strictMerchantEgressPolicy,
  type MerchantEgressPolicy,
  isSecureX402RetryTarget,
  isZeroSettlementTxHash,
  MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE,
  merchantCallFailedAfterSettlementFor,
  merchantCheckRefusalMeaning,
  parseMerchantSettlement,
  X402UnexpectedStatusError,
  type EvidenceReportOutcome,
  type MerchantCheckRefusalCode,
  type HavenAgent,
  type X402RetryTarget,
  type X402PaymentRequired,
  type X402Quote,
  type X402ResumeState,
} from '@haven_ai/sdk'
import { createHash, randomUUID } from 'node:crypto'
import { deliveryReferenceError } from '@haven_ai/core'
import type { HostedToolHandlers, HostedToolName } from './contracts.js'
import { parseStrict } from './parsing.js'
import { delegationAllowanceBlock } from './support/allowance-block.js'
import {
  AGENT_CHAIN_REFUSAL_CODES,
  CAP_WARNING_TEXT,
  humanToAtomic,
  challengeOnAgentChain,
  priceSelectedOption,
  quoteOnAgentChain,
  quoteWarnings,
  readMaxAmountCap,
} from './support/cap-price.js'
import {
  HostedToolError,
  SETTLEMENT_PROOF_HEADER_MISSING_CODE,
  egressRefusalBeforeIntent,
  isMissingProofHeaderRefusal,
  normalizeError,
  runTool,
} from './support/errors.js'
import {
  buildAgentGuidance,
  catchSettledReplay,
  paymentStatusHandoff,
  type HostedHandoff,
  prefillablePaymentHeader,
  refusalNextStep,
  taskBudgetNextStep,
} from './support/guidance.js'
import { buildX402SigningContext, coerceJsonField, merchantCheckRefusedErrorFor, merchantNotReadyErrorFor } from './support/mcp-context.js'
import { refuseUnshareableCheckoutDetails } from './support/checkout-details.js'
import {
  isPendingApproval,
  compareExpectedAmount,
  expectedAmountNotComparedNextAction,
  expectedAmountNotComparedOmittedReason,
  expectedAmountNotComparedReason,
  merchantDenialWarnings,
  quoteBudgetCheckFields,
  resolveResumeState,
  runQuoteBudgetPrecheck,
  settlementPredictionFields,
  wrongTool,
} from './support/quote-response.js'

// #3097: `resource_url_differs_from_request` is emitted only when a request
// URL existed to compare against. On the pay-from-declaration path nothing was
// compared, and a literal `false` there read as "the merchant agrees with what
// you quoted" (haven-reviewer on #3112).
/**
 * #3774: `haven_report_x402_outcome` anchors a report to a Haven FUNDING
 * transaction, which an erc7710 payment never has — the merchant settles by
 * redeeming the delegation chain itself, so the intent stays `submitted` and
 * the SDK refuses it (`HavenPaymentStateError`, which surfaced as a generic
 * `API_ERROR`, dropping any folded evidence). Mapped HERE, from
 * `err.state.settlementScheme`, to a typed refusal naming the tool that DOES
 * record an erc7710 settlement, with the caller's own hash carried over.
 * An eip3009 payment whose funding is unconfirmed keeps the existing
 * status-read refusal (returns null). An erc7710 `rejected` outcome is
 * verify-then-act (#2987): read the status after the payment window and
 * re-quote only if it shows no settlement. No delegate balance to sweep.
 */
function erc7710OutcomeRefusal(
  err: unknown,
  args: Record<string, any>,
  evidence: { settlementTxHash: string } | null,
): HostedToolError | null {
  if (!(err instanceof HavenPaymentStateError)) return null
  const state = err.state as { settlementScheme?: string | null; status?: string; paymentId?: string }
  if (state.settlementScheme !== 'erc7710' || state.status === 'confirmed') return null
  // #5199: not for `call_failed`. The step below names
  // haven_report_settlement_evidence, which on an unconfirmed erc7710 payment
  // confirms it AND records a merchant response, after which a failed call can
  // no longer be recorded. The SDK's own refusal is passed on instead.
  if (args.outcome === 'call_failed') return null
  const paymentId = state.paymentId ?? args.payment_id
  if (args.outcome === 'rejected') {
    return new HostedToolError({
      code: 'ERC7710_OUTCOME_NOT_REPORTABLE',
      // Verify-then-act, as paid-mcp-completion's erc7710 refusal (#2987): a
      // rejected retry does not prove the merchant never redeemed the
      // single-use settlement authorization it held, so "re-quote now"
      // could pay twice.
      message:
        `Payment ${paymentId} is an erc7710 payment: the merchant settles it by redeeming the delegation ` +
        'itself, so there is no Haven funding transaction for this report to anchor to. Nothing was ' +
        'written. There is no delegate balance to sweep on this scheme. Haven has NOT observed a ' +
        'settlement, but the merchant held a single-use settlement authorization valid for up to the ' +
        'payment window (typically 300s) and may have redeemed it before refusing: check the payment ' +
        'status after that window and re-quote only if it shows no settlement.',
      statusCode: 409,
      paymentId,
      nextStep: refusalNextStep({
        nextAction: AgentPaymentNextAction.CheckStatusLater,
        ...paymentStatusHandoff(paymentId),
      }),
    })
  }
  return new HostedToolError({
    code: 'ERC7710_REPORT_SETTLEMENT_EVIDENCE',
    message:
      `Payment ${paymentId} is an erc7710 payment, which has no Haven funding transaction for this report ` +
      "to anchor to. Record the merchant's settlement with haven_report_settlement_evidence instead: pass " +
      "settlement_tx_hash (the transaction from the merchant's PAYMENT-RESPONSE). Nothing was written.",
    statusCode: 409,
    paymentId,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
      nextTool: 'haven_report_settlement_evidence',
      nextArguments: {
        payment_id: paymentId,
        ...(evidence ? { settlement_tx_hash: evidence.settlementTxHash } : {}),
      },
    }),
  })
}

/**
 * #3101: the handoff after a reported outcome — sweep on a rejection; on
 * acceptance, nothing follows UNLESS `offerSettlementEvidence` is true.
 *
 * #3475 follow-up (owner decision, 2026-09-30): an `accepted` eip3009
 * plain-HTTP payment with no merchant settlement recorded yet names
 * `haven_report_settlement_evidence` as the next tool, `payment_id` prefilled
 * — the schema's `settlement_tx_hash` is optional for exactly this reason
 * (see `contracts.ts`'s `haven_report_settlement_evidence` shape), so this is
 * a genuinely callable next step even though the agent may have nothing to
 * add. Rejected outcomes, erc7710 payments, a non-eip3009/unknown scheme, and
 * a payment whose settlement is already recorded all keep the old answer.
 */
/**
 * #5199: what the agent is told once a failed call is recorded. Haven's own
 * words: nothing of the merchant's body is repeated.
 */
const CALL_FAILED_RECORDED_REASON =
  'Recorded. The merchant took this payment and then answered that its call failed, so nothing was ' +
  'delivered. The money is with the merchant, not on the delegate wallet: do NOT sweep for it and do ' +
  'NOT pay again for the same purchase. Tell the user, who can ask the merchant for the call or a refund. ' +
  "merchant_call_failed is the merchant's own code, not something Haven verified; the settlement is. " +
  'If you have not presented the payment again yet and the answer carried sign_in_with_x, you may: sign ' +
  'it with haven_sign_siwx (url = the URL you called) and send the same request again with the same ' +
  'payment header plus the SIGN-IN-WITH-X header, at most twice and only to that URL. If that delivers, ' +
  'report "accepted" and this record is closed.'

/**
 * #5199: verify and record the folded settlement evidence BEFORE a
 * `call_failed` report. Returns `null`, posting nothing, when the hash is the
 * payment's own funding transaction: that post goes through the evidence
 * attach path and writes a merchant response, which is the delivered record a
 * failed call must not get, and which makes the event unrecordable. (On
 * erc7710 the funding transaction IS the settlement and Haven already knows
 * it, so nothing needs reporting.) For any other hash the payment header is
 * forwarded as its nonce proof.
 */
async function reportFoldedEvidenceFirst(
  haven: HavenClient,
  paymentId: string,
  evidence: { settlementTxHash: string; source: ReportedSettlementEvidence['source'] },
  paymentHeader: string | undefined,
): Promise<ReportedSettlementEvidence | null> {
  const anchor = (await haven.getPaymentStatus(paymentId)).txHash
  if (!anchor || anchor.toLowerCase() === evidence.settlementTxHash.toLowerCase()) return null
  const outcome = await haven.reportSettlementEvidence(
    paymentId,
    evidence.settlementTxHash,
    paymentHeader ? { paymentHeader } : {},
  )
  return {
    settlement_tx_hash: evidence.settlementTxHash,
    source: evidence.source,
    recorded: outcome.outcome === 'confirmed',
    outcome: outcome.outcome,
    ...(outcome.outcome !== 'confirmed' && outcome.statusCode !== undefined ? { status_code: outcome.statusCode } : {}),
    ...(outcome.outcome === 'refused' && outcome.reason ? { refusal_reason: outcome.reason } : {}),
    ...(isMissingProofHeaderRefusal(outcome) ? { code: SETTLEMENT_PROOF_HEADER_MISSING_CODE } : {}),
  }
}

/**
 * #5199: Haven refused a `call_failed` report because it does not know the
 * payment's settlement. The agent is told which of four things happened, from
 * what this call itself learned, instead of a bare 409: the settlement is not
 * visible yet (try again), the proof header was missing, Haven refused the
 * evidence (its own reason is carried), or no evidence that could be checked
 * came with the call (none at all, or only the payment's own hash).
 */
function callFailedSettlementRefusal(
  err: unknown,
  paymentId: string,
  evidence: ReportedSettlementEvidence | null,
): HostedToolError | null {
  if (!(err instanceof HavenApiError) || err.statusCode !== 409) return null
  if ((err.body as { error_code?: unknown } | undefined)?.error_code !== 'merchant_settlement_not_verified') return null
  const why =
    evidence === null
      ? 'No settlement evidence that Haven could check came with this call: pass payment_response (the raw PAYMENT-RESPONSE header) or settlement_tx_hash, and payment_header (the header you retried the merchant with).'
      : evidence.outcome === 'retryable'
        ? "Haven could not see the merchant's settlement transaction yet. This is usually a matter of seconds: call this tool again with the same arguments. The status read named here shows merchant_settlement_recorded once Haven has it."
        : evidence.code === SETTLEMENT_PROOF_HEADER_MISSING_CODE
          ? 'The settlement was not recorded because payment_header was missing: call this tool again with payment_header set to the exact header you retried the merchant with.'
          : `Haven refused the settlement evidence, so it was not recorded${evidence.refusal_reason ? ` (${evidence.refusal_reason})` : ''}.`
  return new HostedToolError({
    code: 'CALL_FAILED_SETTLEMENT_NOT_VERIFIED',
    message:
      `Payment ${paymentId}: the failed call was NOT recorded. Haven records it only for a payment whose ` +
      `settlement with the merchant it has verified. ${why} Nothing here was recorded as delivered. Do not sweep and do not pay again.`,
    statusCode: 409,
    paymentId,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.CheckStatusLater,
      ...paymentStatusHandoff(paymentId),
    }),
  })
}

/**
 * #5241: the longest `merchant_body` `haven_report_x402_outcome` accepts
 * (`contracts.ts`). A body longer than this cannot be handed back.
 */
const REPORT_MERCHANT_BODY_MAX_LENGTH = 4096

/**
 * #5241: the answer an `accepted` report refused as not a delivery can be
 * handed back with, as a `call_failed` report, or `null`. Chosen up front from
 * what the call itself carried; `acceptedNotADeliveryHandoff` builds the step.
 *
 * Handed back only when the answer the call carried
 * is a failed call that the report will record as it stands: read by the same
 * classifier, against the same settlement hash, and short enough for
 * `merchant_body`. The handed-back arguments are this call's own: the answer
 * (as `merchant_body`, or the `merchant_response` object as JSON when only
 * that was sent), the evidence as sent, and the payment header. Not carried:
 * `delivery_reference`, `purchase_group_id` and `merchant_response`, which a
 * `call_failed` report does not use. Otherwise (a call still in flight, a
 * payment for another product, an unknown settled answer, or a failed call
 * that cannot be handed back) the status read, never a payment tool or the
 * sweep.
 */
function callFailedAnswerToHandBack(
  args: Record<string, any>,
  evidence: { settlementTxHash: string } | null,
): string | null {
  const answer: string | undefined =
    typeof args.merchant_body === 'string'
      ? args.merchant_body
      : args.merchant_response !== undefined
        ? JSON.stringify(args.merchant_response)
        : undefined
  if (answer === undefined || answer.length > REPORT_MERCHANT_BODY_MAX_LENGTH) return null
  return merchantCallFailedAfterSettlementFor(args.merchant_status, answer, evidence?.settlementTxHash) !== null
    ? answer
    : null
}

/** #5241: the handoff for the answer chosen by `callFailedAnswerToHandBack` (`null`: the status read). */
function acceptedNotADeliveryHandoff(callFailedAnswer: string | null, args: Record<string, any>): HostedHandoff {
  if (callFailedAnswer === null) return paymentStatusHandoff(args.payment_id)
  return {
    nextTool: 'haven_report_x402_outcome',
    nextArguments: {
      payment_id: args.payment_id,
      outcome: 'call_failed',
      merchant_status: args.merchant_status,
      merchant_body: callFailedAnswer,
      ...(args.settlement_tx_hash ? { settlement_tx_hash: args.settlement_tx_hash } : {}),
      ...(args.payment_response ? { payment_response: args.payment_response } : {}),
      ...prefillablePaymentHeader(args.payment_header),
    },
  }
}

/**
 * #5241: Haven refused an `accepted` report because the merchant's answer is
 * not a delivery (the SDK's `merchant_answer_not_a_delivery`, raised before
 * anything is read or written). Two codes, by the handoff chosen above:
 * `ACCEPTED_OUTCOME_IS_CALL_FAILED` hands back the same call as `call_failed`;
 * `ACCEPTED_OUTCOME_NOT_A_DELIVERY` names the status read. The merchant's
 * code is from the SDK's closed set (or `unknown_settled_answer`); nothing
 * else of the body is repeated.
 */
function acceptedNotADeliveryRefusal(
  err: unknown,
  args: Record<string, any>,
  evidence: { settlementTxHash: string } | null,
): HostedToolError | null {
  if (args.outcome !== 'accepted') return null
  if (!(err instanceof HavenApiError) || err.statusCode !== 400) return null
  const body = err.body as { error_code?: unknown; merchant_answer?: unknown } | undefined
  if (body?.error_code !== 'merchant_answer_not_a_delivery') return null
  const paymentId: string = args.payment_id
  const merchantAnswer = typeof body.merchant_answer === 'string' ? body.merchant_answer : 'unknown_settled_answer'
  const callFailedAnswer = callFailedAnswerToHandBack(args, evidence)
  const callFailed = callFailedAnswer !== null
  return new HostedToolError({
    code: callFailed ? 'ACCEPTED_OUTCOME_IS_CALL_FAILED' : 'ACCEPTED_OUTCOME_NOT_A_DELIVERY',
    message:
      `Payment ${paymentId}: outcome "accepted" was refused and nothing was recorded. The merchant's answer ` +
      `(${merchantAnswer}) is about a settled payment and is not a delivery. ` +
      (callFailed
        ? 'It says the call this payment paid for failed: report it with outcome "call_failed", as next_arguments ' +
          'carry it (the same answer and evidence). '
        : 'Read the payment status; do not report this answer as "accepted" again. ') +
      'Do not sweep and do not pay again.',
    statusCode: 400,
    paymentId,
    nextStep: refusalNextStep({
      nextAction: callFailed ? AgentPaymentNextAction.RetryWithExplicitContext : AgentPaymentNextAction.CheckStatusLater,
      ...acceptedNotADeliveryHandoff(callFailedAnswer, args),
    }),
  })
}

function reportOutcomeHandoff(
  outcome: 'accepted' | 'rejected' | 'call_failed',
  offerSettlementEvidence: boolean,
  paymentId: string,
  // #3727: the folded evidence's result, when the caller supplied evidence.
  // Its answer REPLACES the status re-read's offer — a confirmed record is
  // "no tool follows" even if the re-read somehow lagged, a retryable one
  // re-names the evidence tool with the hash prefilled, and a refused one
  // names NO tool (re-reporting the same hash re-refuses).
  settlementEvidence?: ReportedSettlementEvidence | null,
  // #4530: the header this call forwarded as the #3925 nonce proof, when it
  // forwarded one — prefilled into the report tool's `next_arguments` on the
  // arms that hold it (see `prefillablePaymentHeader`).
  paymentHeader?: string,
): HostedHandoff {
  if (outcome === 'rejected') {
    return { nextTool: 'haven_sweep_delegate', nextArguments: {} }
  }
  // #5199: the merchant took the payment and its call failed. The money is
  // with the merchant, so this never hands off to the sweep, and the
  // settlement was verified before the record, so no evidence tool follows.
  if (outcome === 'call_failed') {
    return {
      nextTool: null,
      nextToolOmittedReason:
        'the merchant took the payment and its call failed; the money is with the merchant, so no Haven tool recovers it',
    }
  }
  if (settlementEvidence) return evidenceHandoff(settlementEvidence, paymentId, paymentHeader)
  if (offerSettlementEvidence) {
    // #4061: payment_header is the agent's own value — Haven never saw it on
    // this path. #4530: the CALL carried it, though, so it is prefilled here
    // when it did; the reason still names it for a client holding a stale
    // list. `haven_report_settlement_evidence` accepts `payment_header`
    // without evidence, so the agent only has to add the hash.
    return {
      nextTool: 'haven_report_settlement_evidence',
      nextArguments: { payment_id: paymentId, ...prefillablePaymentHeader(paymentHeader) },
    }
  }
  return { nextTool: null, nextToolOmittedReason: 'the merchant accepted the paid retry; the purchase is complete and no Haven tool follows' }
}

/**
 * #3727: the settlement evidence a caller may fold INTO the outcome report —
 * the raw base64 `PAYMENT-RESPONSE` header the merchant returned and/or an
 * explicit `settlement_tx_hash`. Resolved and validated BEFORE anything is
 * written, so a malformed or self-contradictory call refuses the same way the
 * strict input contract does and leaves no partial record behind.
 *
 * What the decoder contributes: `parseMerchantSettlement` reads the header
 * for its `transaction` field (and the `txHash`/`tx_hash` spellings some
 * merchants use) and nothing else — a `payer` inside is the merchant's claim
 * about who paid, is NOT Haven's record, and is never written (#3125).
 *
 * Refusals, each before any write:
 * - `PAYMENT_EVIDENCE_UNREADABLE` — `payment_response` decoded to no
 *   transaction field, or to a value that is not a 0x-prefixed 64-hex hash.
 * - `ZERO_SETTLEMENT_HASH` — the decoded (or supplied) hash is the demo
 *   merchant's `0x00…00` "delivered, not settled" marker. Same recognizer
 *   `haven_report_settlement_evidence` refuses with, applied here before the
 *   outcome write so the two tools refuse identically.
 * - `SETTLEMENT_EVIDENCE_CONFLICT` — both inputs supplied and they name
 *   DIFFERENT hashes (hex is case-insensitive: matching case-insensitively is
 *   the honest comparison, since a checksummed copy of the same hash must not
 *   read as a conflict). One hash, asserted twice in agreement, is accepted —
 *   the explicit `settlement_tx_hash` wins for the echo.
 */
type FoldedSettlementEvidence = {
  /** The single hash the evidence names, after decoding and conflict-checking. */
  readonly settlementTxHash: string
  /** Which argument named it — echoed on the response for reconciliation. */
  readonly source: 'settlement_tx_hash' | 'payment_response' | 'both'
}

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/

/**
 * #3778: refuse a credential-shaped `delivery_reference` BEFORE anything is
 * written — the same fail-closed ordering `resolveSettlementEvidence` uses
 * for the folded evidence. Inline here, not support/: each capability calls
 * it once and the canonical shape rules live in `@haven_ai/core`
 * (`deliveryReferenceError`) — this is only the refusal envelope, so a
 * shared wrapper would be an ownership-map entry for two one-line calls.
 */
function assertDeliveryReference(
  tool: HostedToolName,
  args: Record<string, any>,
): void {
  const value = args.delivery_reference
  if (value === undefined) return
  const reason = deliveryReferenceError(String(value))
  if (!reason) return
  throw new HostedToolError({
    code: 'DELIVERY_REFERENCE_REFUSED',
    statusCode: 400,
    paymentId: typeof args.payment_id === 'string' ? args.payment_id : undefined,
    message: `${tool}: ${reason} Nothing was written.`,
  })
}

function resolveSettlementEvidence(args: {
  settlement_tx_hash?: string
  payment_response?: string
}): FoldedSettlementEvidence | null {
  const explicit = args.settlement_tx_hash
  const header = args.payment_response
  if (!explicit && !header) return null

  let decoded: string | undefined
  if (header) {
    const parsed = parseMerchantSettlement(header).settlementTxHash
    if (typeof parsed !== 'string' || parsed.length === 0) {
      throw new HostedToolError({
        code: 'PAYMENT_EVIDENCE_UNREADABLE',
        statusCode: 400,
        message:
          'payment_response did not decode to a settlement transaction: the PAYMENT-RESPONSE header must be ' +
          'the base64 value the merchant returned and carry a `transaction` field. Nothing was written — ' +
          're-report with settlement_tx_hash, or without evidence.',
      })
    }
    if (!TX_HASH_PATTERN.test(parsed)) {
      throw new HostedToolError({
        code: 'PAYMENT_EVIDENCE_UNREADABLE',
        statusCode: 400,
        message:
          'payment_response decoded to a `transaction` that is not a 0x-prefixed 64-hex transaction hash. ' +
          'Nothing was written — re-report with settlement_tx_hash, or without evidence.',
      })
    }
    if (isZeroSettlementTxHash(parsed)) {
      throw new HostedToolError({
        code: 'ZERO_SETTLEMENT_HASH',
        statusCode: 400,
        message:
          'payment_response decoded to the zero hash (0x00…00) — the "delivered, not settled" marker, not a ' +
          'transaction. Nothing was written, and nothing would verify on-chain.',
      })
    }
    decoded = parsed
  }

  if (explicit && decoded && explicit.toLowerCase() !== decoded.toLowerCase()) {
    throw new HostedToolError({
      code: 'SETTLEMENT_EVIDENCE_CONFLICT',
      statusCode: 409,
      message:
        'settlement_tx_hash and the transaction inside payment_response name DIFFERENT hashes. Nothing was ' +
        'written: supply the one hash you hold, or both copies of the same hash.',
    })
  }
  if (explicit && isZeroSettlementTxHash(explicit)) {
    throw new HostedToolError({
      code: 'ZERO_SETTLEMENT_HASH',
      statusCode: 400,
      message:
        'settlement_tx_hash is the zero hash (0x00…00) — the "delivered, not settled" marker, not a ' +
        'transaction. Nothing was written, and nothing would verify on-chain.',
    })
  }

  return {
    settlementTxHash: explicit ?? decoded!,
    source: explicit && decoded ? 'both' : explicit ? 'settlement_tx_hash' : 'payment_response',
  }
}

/**
 * #3727: the `settlement_evidence` block the outcome report carries when the
 * caller supplied evidence — the result of the ONE `reportSettlementEvidence`
 * call it replaced (the same seam `haven_report_settlement_evidence` uses, so
 * the on-chain verification and every refusal are exactly that tool's). Absent
 * entirely when no evidence was supplied: calls without evidence answer the
 * pre-existing shape, byte for byte.
 */
type ReportedSettlementEvidence = {
  readonly settlement_tx_hash: string
  readonly source: FoldedSettlementEvidence['source']
  readonly recorded: boolean
  readonly outcome: EvidenceReportOutcome['outcome'] | 'not_attempted'
  readonly status_code?: number
  readonly refusal_reason?: string
  /**
   * #4061: the typed refusal, when the backend gave one a remedy —
   * `SETTLEMENT_PROOF_HEADER_MISSING` (backend `error_code`
   * `settlement_proof_header_missing`): the report carried no payment
   * header, so the hash was never judged. The handoff and reason branch on
   * THIS, never on `refusal_reason`'s sentence.
   */
  readonly code?: typeof SETTLEMENT_PROOF_HEADER_MISSING_CODE
  readonly note?: string
}

const EVIDENCE_RECORDED_OMITTED_REASON =
  'the merchant accepted the paid retry and the settlement is verified and recorded; the purchase is complete and no Haven tool follows'

function evidenceHandoff(
  reported: ReportedSettlementEvidence,
  paymentId: string,
  paymentHeader?: string,
): HostedHandoff {
  if (reported.recorded) {
    return { nextTool: null, nextToolOmittedReason: EVIDENCE_RECORDED_OMITTED_REASON }
  }
  if (reported.outcome === 'retryable') {
    return {
      nextTool: 'haven_report_settlement_evidence',
      nextArguments: {
        payment_id: paymentId,
        settlement_tx_hash: reported.settlement_tx_hash,
        // #4530: the header this call FORWARDED as the #3925 nonce proof —
        // `proofHeader`, not the raw argument, so a header the handler
        // deliberately withheld is never handed back to the agent.
        ...prefillablePaymentHeader(paymentHeader),
      },
    }
  }
  // #4061: refused for want of the proof header — the hash was never judged,
  // so the evidence tool follows, the hash prefilled. #4530: this arm cannot
  // prefill the header — the report carried none, which is why it was
  // refused — so the prose names it; the retryable arm above prefills the
  // header it forwarded.
  if (reported.code === SETTLEMENT_PROOF_HEADER_MISSING_CODE) {
    return {
      nextTool: 'haven_report_settlement_evidence',
      nextArguments: { payment_id: paymentId, settlement_tx_hash: reported.settlement_tx_hash },
    }
  }
  if (reported.outcome === 'refused') {
    return {
      nextTool: null,
      nextToolOmittedReason:
        'the settlement hash was refused: it does not match this payment on-chain — do not re-report the same hash',
    }
  }
  // Unreachable for an accepted outcome (not_attempted only rides a rejection,
  // which keeps the sweep handoff), but typed honestly rather than asserted.
  return { nextTool: 'haven_get_payment_status', nextArguments: { payment_id: paymentId } }
}

// #4123: the retryable arm names payment_header (an EIP-3009 settlement
// report is refused without it before its hash is judged), unconditionally.
// A PENDING erc7710 report never gets here (`erc7710OutcomeRefusal`); a
// CONFIRMED one does reach `reportSettlementEvidence`, and comes back
// retryable only on a non-answer (#4470): the backend answers 503 only for
// `settlement_unobservable`, raised by the pending-erc7710 seam or the
// eip3009 branch, while the confirmed-erc7710 attach path answers 202/409.
// Either way — a non-answer or a stray 503 — it leaves
// the text harmless: the named report tool drops the header on any
// non-eip3009 payment (`settlementProofHeaderFor`).
// #4530: the retryable arm now ALSO prefills the header it forwarded in
// `next_arguments` (`evidenceHandoff`); the prose stays because it is still
// the instruction a client holding a stale tool list needs.
function evidenceReason(reported: ReportedSettlementEvidence): string {
  if (reported.recorded) {
    return (
      'Recorded. The merchant settlement was verified on-chain and recorded beside the funding ' +
      'transaction; the purchase is complete and no further Haven tool is needed.'
    )
  }
  if (reported.outcome === 'retryable') {
    return (
      'Recorded. The settlement hash could not be verified yet (Haven did not answer, the chain read failed, or the ' +
      'transaction is not mined). Call next_tool (haven_report_settlement_evidence) shortly ' +
      'with next_arguments, adding payment_header: the exact payment_header you sent the merchant.'
    )
  }
  if (reported.code === SETTLEMENT_PROOF_HEADER_MISSING_CODE) {
    return MISSING_PROOF_HEADER_REPORT_REASON
  }
  return (
    'Recorded, but the settlement evidence was refused: the hash does not match this payment ' +
    'on-chain. Do not re-report the same hash — check the PAYMENT-RESPONSE you relayed.'
  )
}

/**
 * #4061: the reason when the folded evidence was refused for want of the
 * proof header. Says what is true — the outcome IS recorded, the hash was not
 * judged — and names the one fix. Never "the hash does not match".
 */
const MISSING_PROOF_HEADER_REPORT_REASON =
  'Recorded. The merchant\'s answer is recorded, but its settlement is not yet: the report carried ' +
  'no payment_header, and Haven records a reported EIP-3009 merchant settlement only with the payment header ' +
  'you retried the merchant with. The hash was not judged. Call next_tool with next_arguments, adding ' +
  'payment_header: the exact payment_header you sent the merchant.'

function differsFromRequest(target: X402RetryTarget): { resource_url_differs_from_request?: boolean } {
  return target.resourceUrlDiffersFromRequest === undefined
    ? {}
    : { resource_url_differs_from_request: target.resourceUrlDiffersFromRequest }
}

// ── #3739: request mode's own unpaid probe ────────────────────────────────
//
// In request mode `haven_pay_x402_quote` makes the unpaid request itself and
// builds the payment from the 402 it fetched, so the challenge never passes
// through the agent (the 2026-10-07 Bitrefill failure was an agent retyping
// it). The probe is a NEW kind of reach for this tool, so it runs under
// #3747's hosted egress policy (the quote's own: public https hosts only, its
// quote timeout and while-reading byte cap) with a stricter redirect rule —
// none is followed. What it cannot do
// from inside mcp-server is refuse a public NAME that resolves to a private
// address (the backend's DNS-pinning guard is not importable here) — the
// accepted residual tracked by #3740. It returns only a parsed challenge to
// the agent, never the response body.

/**
 * #3739: the probe's budgets fall back to these when the client carries no
 * egress policy. They equal #3747's hosted quote budgets
 * (`HOSTED_EGRESS_TIMEOUTS.quote`, `HOSTED_RESPONSE_BYTE_CAPS.quote`), which
 * apply whenever the policy is present.
 */
export const X402_REQUEST_PROBE_TIMEOUT_MS = 15_000
export const X402_REQUEST_PROBE_MAX_BYTES = 256 * 1024
/** `POST /x402` drops a stored challenge over 64 KB (`createX402Intent`). */
const X402_STORED_CHALLENGE_MAX_BYTES = 65_536
/** The SDK's derived-key bucket (`X402_IDEMPOTENCY_BUCKET_MS`), same width. */
const REQUEST_MODE_KEY_BUCKET_MS = 300_000

/**
 * #3774: each probe refusal states what actually happened — the egress-policy
 * wording only where that policy refused (a redirect). A probe that SUCCEEDED
 * and found nothing payable says so, not that it could not be made.
 */
const PROBE_REFUSAL_REASONS = {
  redirect: 'the merchant request could not be probed under the egress policy; nothing was created, so there is nothing to resume',
  timeout: 'the merchant did not answer the unpaid probe in time; nothing was created, so there is nothing to resume',
  transport: 'the unpaid probe to the merchant failed in transit; nothing was created, so there is nothing to resume',
  responseTooLarge: 'the merchant answered the unpaid probe with more data than an x402 challenge holds; nothing was created, so there is nothing to resume',
  notPaymentRequired: 'the merchant answered the unpaid probe without a 402, so there is nothing to pay; nothing was created',
  unreadableChallenge: 'the merchant answered 402, but not with an x402 challenge Haven can read; nothing was created',
  noPayableOption: "the merchant's 402 offers no payment option Haven can settle; nothing was created",
  challengeTooLarge: "the merchant's x402 challenge is too large for Haven to store, and request mode pays only from the stored copy; nothing was created",
} as const
type ProbeRefusalReason = keyof typeof PROBE_REFUSAL_REASONS

function probeRefusal(code: string, message: string, why: ProbeRefusalReason): HostedToolError {
  return new HostedToolError({
    code,
    message: `${message} Nothing was funded or signed, and no payment was created.`,
    statusCode: 400,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: PROBE_REFUSAL_REASONS[why],
    }),
  })
}

/**
 * #5198: the sentence a rejected outcome report leads with when the merchant's
 * answer was a merchant kit check refusal (#5184), else the empty string, so
 * every other rejected report reads byte for byte as before. Built from the
 * closed-set code only: the body is relayed by the agent and is untrusted, and
 * the SDK's classifier returns nothing else from it. The recovery guidance
 * that follows is unchanged. It does not say the merchant did not settle: the
 * answer is relayed and Haven has not read the chain.
 */
function checkRefusalSentence(code: MerchantCheckRefusalCode | null | undefined): string {
  if (!code) return ''
  return (
    `The merchant's pre-payment check refused this request (code: ${code}): ` +
    `${merchantCheckRefusalMeaning(code)}. ${MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE} `
  )
}

/** #5198: the probe's bounded answer as JSON, or `undefined` when it is not JSON. Never throws. */
function probeBodyJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

/** Reads at most `max` bytes; `null` when the body is larger. */
async function readBounded(response: Response, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(response.headers.get('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > max) return null
  if (!response.body) {
    // A Response with no stream (a test double, or an empty body): read it
    // whole — it is already in memory, so the cap is a check, not a bound.
    const buf =
      typeof response.arrayBuffer === 'function'
        ? new Uint8Array(await response.arrayBuffer())
        : new TextEncoder().encode(await response.text())
    return buf.byteLength > max ? null : (buf as Uint8Array<ArrayBuffer>)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
}

/**
 * The request-mode probe: one unpaid request under the egress policy, parsed
 * to an x402 challenge. Anything but a parseable x402 402 refuses here, before
 * any intent, funding or signature exists.
 */
export async function probeX402Challenge(
  rawUrl: string,
  init: RequestInit,
  policy: MerchantEgressPolicy,
): Promise<X402PaymentRequired> {
  // #3747's hosted egress policy decides the target (public https hosts only;
  // no IP literal, localhost, single-label or internal name), BEFORE any fetch.
  try {
    policy.assertUrl(rawUrl)
  } catch (err) {
    throw egressRefusalBeforeIntent(err, 'url')
  }
  const url = new URL(rawUrl)
  const timeoutMs = policy.timeouts?.quote ?? X402_REQUEST_PROBE_TIMEOUT_MS
  const maxBytes = policy.responseByteCaps?.quote ?? policy.maxResponseBytes ?? X402_REQUEST_PROBE_MAX_BYTES
  const signal = AbortSignal.timeout(timeoutMs)
  let response: Response
  let bytes: Uint8Array<ArrayBuffer> | null
  try {
    // `redirect: 'error'`, set per call: stricter than #3747's re-checked GET
    // redirects, as #3739 and #3747 agreed — a 3xx is refused, never followed.
    response = await globalThis.fetch(url.toString(), { ...init, redirect: 'error', signal })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      throw probeRefusal(
        'X402_PROBE_REDIRECT_REFUSED',
        `The merchant answered the unpaid request with HTTP ${response.status} (a redirect). Request mode does not follow redirects: re-call with the final https URL.`,
        'redirect',
      )
    }
    bytes = await readBounded(response, maxBytes)
  } catch (err) {
    if (err instanceof HostedToolError) throw err
    if (isTimeout(err) || signal.aborted) {
      throw probeRefusal(
        'X402_PROBE_TIMEOUT',
        `The merchant did not answer the unpaid request within ${Math.round(timeoutMs / 1000)} s.`,
        'timeout',
      )
    }
    const cause = (err as { cause?: { message?: string } })?.cause?.message ?? ''
    if (/redirect/i.test(`${(err as Error)?.message ?? ''} ${cause}`)) {
      throw probeRefusal(
        'X402_PROBE_REDIRECT_REFUSED',
        'The merchant answered the unpaid request with a redirect. Request mode does not follow redirects: re-call with the final https URL.',
        'redirect',
      )
    }
    throw probeRefusal(
      'X402_PROBE_FAILED',
      `The unpaid request to ${url.origin} failed: ${(err as Error)?.message ?? String(err)}.`,
      'transport',
    )
  }
  if (bytes === null) {
    throw probeRefusal(
      'X402_PROBE_TOO_LARGE',
      `The merchant's answer to the unpaid request is larger than ${maxBytes} bytes, too large to be an x402 challenge.`,
      'responseTooLarge',
    )
  }
  if (response.status !== 402) {
    // #5198: the kit's pre-payment check refusal (#5184) is not a malformed
    // request, so "check the url, method, headers and body" is the wrong
    // advice for it. The body is kept only long enough to classify it: the
    // same classifier the quote uses, which reads the status, the `error` and
    // the closed-set `code` and nothing else. Every other non-402 answer keeps
    // the refusal below, and no body is returned to the agent either way.
    const checkRefused = merchantCheckRefusedErrorFor(response.status, probeBodyJson(bytes))
    if (checkRefused) throw checkRefused
    throw probeRefusal(
      'X402_PROBE_NOT_PAYMENT_REQUIRED',
      `The merchant answered the unpaid request with HTTP ${response.status}, not 402 Payment Required, so there is nothing to pay. ` +
        'Check the url, method, headers and body (Content-Type: application/json for a JSON API).',
      'notPaymentRequired',
    )
  }
  try {
    return await parsePaymentRequiredResponse(
      new Response(bytes, { status: 402, headers: response.headers }),
    )
  } catch {
    throw probeRefusal(
      'X402_PROBE_NOT_PAYMENT_REQUIRED',
      'The merchant answered 402, but not with an x402 challenge Haven can read.',
      'unreadableChallenge',
    )
  }
}

/**
 * A hosted wrapper for the no-payable-option case, refused before any intent
 * exists. The SDK's shared `noCompatiblePaymentOptionError` lives in
 * `x402-protocol.ts`, which the SDK deliberately keeps off its public surface
 * (`x402-module-boundaries.test.ts`), so this restates its #3735 hint for
 * field case 1: Bitrefill answers a JSON POST sent without its body or
 * `Content-Type` with a generic `upto` challenge Haven cannot pay.
 */
function noPayableOptionRefusal(accepts: unknown[]): HostedToolError {
  const offered = [
    ...new Set(
      accepts
        .map((o) => (o && typeof o === 'object' ? (o as { scheme?: unknown }).scheme : undefined))
        .filter((s): s is string => typeof s === 'string' && s !== 'exact'),
    ),
  ]
  return probeRefusal(
    'X402_NO_PAYABLE_OPTION',
    "The merchant's 402 offers no payment option Haven can settle" +
      (offered.length ? ` (it offered only ${offered.map((s) => `'${s}'`).join(', ')}; Haven pays only the 'exact' scheme)` : '') +
      '. For a request with a body, this often means the body or its Content-Type was missing or invalid: ' +
      're-call with the full request (method, body, and Content-Type: application/json for a JSON API).',
    'noPayableOption',
  )
}

/** Key-sorted JSON, so the derived key does not depend on property order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    // Keys holding `undefined` are dropped, as JSON (and the JSONB copy) drops them.
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * Request mode's derived replay key when the caller passed none. It covers the
 * WHOLE probed challenge, `extensions` included, so a request-mode call can
 * never replay an intent built from a different (e.g. agent-edited) challenge.
 * Same 5-minute bucket as the SDK's derived key.
 */
export function requestModeIdempotencyKey(paymentRequired: X402PaymentRequired, now = Date.now()): string {
  const bucket = Math.floor(now / REQUEST_MODE_KEY_BUCKET_MS)
  return `x402r:${createHash('sha256').update(`${canonicalJson(paymentRequired)}|${bucket}`).digest('hex').slice(0, 24)}`
}

/**
 * #3739: request mode's replay, BEFORE any probe. With the caller's
 * `idempotency_key` an existing intent answers from Haven's own record, so a
 * repeated call never depends on the merchant still answering and never
 * re-probes. Returns `null` — fall through to probe + `POST /x402`, whose own
 * key replay still applies — when there is no live intent to answer with: no
 * row, an expired or closed signing window (the backend frees the key), a
 * different task budget (the backend's #3392 pin answers that), an unknown
 * scheme, or a failed lookup (an older backend without the route).
 *
 * #3739 review (B1): it ALSO falls through unless the stored intent is for this
 * request's URL and its amount fits this call's cap. The backend's own replay
 * refuses a reused key on a different resource or amount (409); a shortcut
 * that skipped those checks would hand back a sign instruction for another
 * merchant's, or a larger, payment. Falling through restores both: the probe
 * re-checks the cap, and `POST /x402` re-checks the rest.
 */
async function requestModeReplay(
  haven: HavenClient,
  args: Record<string, any>,
  cap: ReturnType<typeof readMaxAmountCap>,
): Promise<Record<string, unknown> | null> {
  const found = await haven.findX402IntentByIdempotencyKey(args.idempotency_key).catch(() => null)
  if (!found) return null
  const requestedBudget = typeof args.task_budget_id === 'string' ? args.task_budget_id.toLowerCase() : null
  if ((found.taskBudgetId?.toLowerCase() ?? null) !== requestedBudget) return null
  if (!sameRequestUrl(found.resourceUrl, args.url)) return null
  if (!storedAmountWithinCap(found, cap)) return null
  if (found.status === 'expired') return null
  if (found.status === 'pending_signature' && !found.windowOpen) return null
  const facts = {
    payment_id: found.paymentId,
    status: found.status,
    idempotent_replay: true,
    ...(found.settlementScheme ? { settlement_scheme: found.settlementScheme } : {}),
    amount_atomic: found.amountAtomic,
    network: found.network,
    resource_url: found.resourceUrl,
    retry_url: args.url,
  }
  const summary = {
    payment_id: found.paymentId,
    status: found.status,
    amount_atomic: found.amountAtomic,
    network: found.network,
  }
  if (found.status === 'pending_signature' && found.settlementScheme === 'erc7710') {
    return {
      ...facts,
      ...buildAgentGuidance({
        nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
        nextTool: 'haven_sign',
        nextArguments: { payment_id: found.paymentId },
        safeToContinue: true,
        reason:
          'This idempotency_key already has a payment awaiting signature, so nothing was probed or ' +
          'created. Sign locally: call next_tool with next_arguments EXACTLY as given, then ' +
          "haven_submit with settlement_scheme: 'erc7710' to receive the merchant payment_header, " +
          'and retry retry_url yourself with PAYMENT-SIGNATURE set to it.',
        summary,
      }),
    }
  }
  if (found.status === 'pending_signature' && found.settlementScheme === 'eip3009') {
    return {
      ...facts,
      ...buildAgentGuidance({
        nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
        nextTool: 'haven_sign_x402',
        nextArguments: { payment_id: found.paymentId },
        safeToContinue: true,
        reason:
          'This idempotency_key already has a payment awaiting signature, so nothing was probed or ' +
          'created. Sign locally: call next_tool with next_arguments EXACTLY as given — the signer ' +
          'fetches the stored payment challenge itself. It returns BOTH signature and payment_header. ' +
          'Relay signature via haven_submit, then retry retry_url yourself with payment_header, and ' +
          'report the answer with haven_report_x402_outcome, passing that same payment_header.',
        summary,
      }),
    }
  }
  if (found.status === 'pending_signature') return null
  return {
    ...facts,
    ...buildAgentGuidance({
      nextAction: AgentPaymentNextAction.CheckStatusLater,
      ...paymentStatusHandoff(found.paymentId),
      safeToContinue: true,
      reason:
        'This idempotency_key already belongs to a payment past the signing step, so nothing was ' +
        'probed or created. Read its state with next_tool and follow its nextAction. Do NOT pay again.',
      summary,
    }),
  }
}

/** Same resource, compared as parsed URLs (case of scheme/host, default port). */
function sameRequestUrl(stored: string | null, requested: string | undefined): boolean {
  if (!stored || !requested) return false
  try {
    return new URL(stored).href === new URL(requested).href
  } catch {
    return false
  }
}

/**
 * The stored intent's amount against THIS call's cap. A whole-token cap is
 * converted with the stored asset's own decimals; an asset Haven does not
 * recognise, or a cap that cannot be converted, is not "within" — the caller
 * then falls through to the probe, where the cap is enforced as always.
 */
function storedAmountWithinCap(
  found: { amountAtomic: string; asset: string | null; network: string },
  cap: ReturnType<typeof readMaxAmountCap>,
): boolean {
  let amount: bigint
  try {
    amount = BigInt(found.amountAtomic)
  } catch {
    return false
  }
  if (cap.kind === 'atomic') return amount <= BigInt(cap.value)
  if (cap.kind === 'human') {
    const token = found.asset ? resolveTokenFromAddress(found.asset, found.network) : null
    const capAtomic = token ? humanToAtomic(cap.value, token.decimals) : null
    return capAtomic !== null && amount <= capAtomic
  }
  return false
}

// #3497: the block itself moved to `support/allowance-block.ts` — #3476 built
// it here and declared it capability-local because nothing else called it;
// #3497 item 4 wires the same block into `haven_pay_mcp_tool`, which made it
// a two-slice helper. Imported from support (never deep, per the barrel rule)
// — the moved helper's own doc comment carries the data-source and degradation
// reasoning verbatim, and the plain-HTTP call sites are unchanged.

/**
 * The tools this capability owns, as a tuple so the set is data rather than a
 * comment. `satisfies` pins every entry to a real `HostedToolName`, and
 * `createToolHandlers`' `HostedToolHandlers` annotation refuses a surface
 * where a tool ends up with NO owner (TS2741 names the missing one). The
 * disjointness of this tuple against the facade's own literal is asserted in
 * `tools/support/shared-helper-ownership.test.ts` (the shadow check — a
 * duplicate key in the facade's literal would win silently).
 */
export const PLAIN_HTTP_X402_TOOLS = [
  'haven_quote_x402',
  'haven_pay_x402_quote',
  'haven_resume_x402_payment',
  'haven_report_x402_outcome',
] as const satisfies readonly HostedToolName[]

export type PlainHttpX402ToolName = (typeof PLAIN_HTTP_X402_TOOLS)[number]

/**
 * This capability's handler contribution to `createToolHandlers`.
 *
 * The return type is keyed on the tuple above, so adding a name there without
 * a handler (or a handler without a name) is a compile error here rather than
 * a runtime registry issue discovered at server boot.
 */
export function createPlainHttpX402Handlers(
  haven: HavenClient,
): HostedToolHandlers<PlainHttpX402ToolName> {
  return {
    haven_quote_x402: async (input) => {
      // #2348: parsed INSIDE a failure envelope. Unlike batch 1's three, this
      // handler and haven_pay_x402_quote below parse before their `runTool`,
      // so a validation error escaped the direct-embedder path as a raw throw
      // rather than a ToolFailure. That was already true of the permissive
      // `parse` (a missing `url` threw a ZodError), but strictness makes the
      // path reachable often enough that leaving it would be a real defect.
      let args: Record<string, any>
      try {
        args = parseStrict('haven_quote_x402', input)
      } catch (err) {
        return normalizeError(err)
      }
      const init: RequestInit = {}
      if (args.method) init.method = args.method
      if (args.headers) init.headers = args.headers
      // `!== undefined`, not truthiness, matching the local surface's
      // `requestInit`: an empty-string body is a body, and a paywall that
      // varies on `POST` with no payload is a different request from one with
      // no body at all. Conflating them is the same class of error this tool
      // was refusing rather than committing. No Content-Type is inferred —
      // the caller sends `headers` for that, exactly as locally.
      if (args.body !== undefined) init.body = args.body
      // #2999: started BEFORE the quote fetch, same non-throwing
      // `.then(a => a, () => undefined)` convention as haven_pay_x402_quote's
      // own prefetch below — `undefined` means the read failed, not that the
      // agent has no rail. This is one read-only GET per quote (the plain-HTTP
      // quote made none before #2999); a `haven_pay_x402_quote` that follows
      // as a separate tool call makes its own read — the SDK's in-flight
      // dedupe (`AccountReads.agentInFlight`) only collapses reads issued
      // within the same tick. The "exactly ONE agent fetch" pin on this file
      // measures the pay tool alone and is unaffected. Through the hosted
      // server the dispatch identity gate (`identity-gate.ts`) adds one more
      // agent read before this handler runs.
      //
      // #4830: the read's ERROR is kept beside the agent instead of being
      // mapped to `undefined` — a stated `expected_amount` that could not be
      // compared carries a next step decided by the CAUSE (a transient 5xx is
      // worth one re-quote; a 401/403 refusal is not), exactly as
      // `normalizeError` decides its step.
      const agentRead = haven.getAgent().then(
        (a) => ({ agent: a, error: undefined as unknown }),
        (error: unknown) => ({ agent: undefined as HavenAgent | undefined, error }),
      )
      try {
        const fetchedQuote: X402Quote = await haven.quoteX402(args.url, init)
        const { agent, error: agentError } = await agentRead
        // #5205: the quote is re-described for the AGENT'S chain before any
        // field is read from it. A merchant that offers Base and Base Sepolia
        // in one 402 used to be quoted at its FIRST entry whichever chain the
        // agent is on; the budget pre-check then skipped on the chain
        // mismatch and the result named the pay tool for a payment the
        // backend refuses.
        //
        // No entry on the agent's chain, or a multi-chain challenge with the
        // agent unread, is a STOP in this tool's own shape: a quote result
        // with `safe_to_continue: false`, no next tool and no prefilled cap,
        // like the over-budget and price-mismatch stops below. The challenge
        // itself is left out — nothing in it is payable by this agent, and
        // handing it back would invite a payment_required-mode pay call that
        // can only be refused.
        let quote: X402Quote
        try {
          quote = quoteOnAgentChain(fetchedQuote, agent)
        } catch (err) {
          if (
            err instanceof HostedToolError &&
            err.nextStep &&
            (err.code === AGENT_CHAIN_REFUSAL_CODES.noOptionOnAgentChain ||
              err.code === AGENT_CHAIN_REFUSAL_CODES.agentChainUnknown)
          ) {
            return {
              success: true,
              data: {
                rail: fetchedQuote.rail,
                resource_url: fetchedQuote.resourceUrl,
                request_url: fetchedQuote.request.url,
                quote_stop_cause: err.code,
                ...(agent ? { agent_chain_id: agent.chainId } : {}),
                ...err.nextStep,
                reason: err.message,
              },
            }
          }
          throw err
        }
        // #2999: the same #2991 prediction the two MCP quote tools carry,
        // built from the identical selector via the shared support helper —
        // never derived here, so this can never disagree with what
        // haven_pay_x402_quote actually selects next.
        const prediction = settlementPredictionFields(
          quote.paymentRequired.accepts,
          agent,
          'haven_pay_x402_quote',
        )
        // #4830: the prediction's own `warnings` are split out of the field
        // spread — a stopped quote drops them (see mergedWarnings below), and
        // a `warnings` key left in the spread would leak them back in.
        const { warnings: predictionWarnings, ...predictionFields } = prediction
        // #3967: the option pay will ACTUALLY authorize for this account — the
        // budget pre-check asks about IT (its amount, its payTo), never about
        // `quote.accepted`, which describes the merchant's preferred entry
        // (#2051). #4830: the `expected_amount` comparison asks the same
        // question through `compareExpectedAmount`, which selects the option
        // itself (and decides without the agent read where the rail cannot
        // change the answer).
        // #3967: the agent's stated expectation about the price. A mismatch
        // STOPS the agent — the plain-HTTP analogue of the MCP quote tools'
        // `catalog_price_differs`. Compared against the SELECTED option's
        // atomic amount through the quote's own decimals; when the quote's
        // asset is not a token Haven recognises (`decimals: null`) the
        // comparison is not made rather than guessed at a scale, and when the
        // stated price is finer than the token's own scale can express it
        // cannot equal any option amount, so the mismatch is decided.
        // `undefined` = no comparison was made (no field is emitted).
        //
        // #4830: the comparison is now DECIDED without the agent read wherever
        // the rail cannot change the answer (one option, equal amounts, or a
        // stated price equal to neither), and when it genuinely cannot be made
        // the result SAYS SO (`price_comparison_made: false`) and stops —
        // never `safe_to_continue: true` on a price nobody compared.
        const comparison =
          args.expected_amount !== undefined
            ? compareExpectedAmount({
                accepts: quote.paymentRequired.accepts,
                decimals: quote.decimals,
                expectedAmount: args.expected_amount as string,
                agent,
                agentError,
              })
            : null
        const priceDiffers = comparison?.kind === 'compared' ? comparison.differs : undefined
        const notCompared = comparison?.kind === 'not_compared' ? comparison : null
        // #3967: the quote-time budget pre-check, on the option pay selects.
        // SKIPPED entirely when the stated expectation already mismatches —
        // the agent stops on the price, and a budget answer about a wrong
        // amount is moot (and the extra Haven call is saved). Never widens
        // authority: its only STOP outcome is a refusal that the later
        // on-chain evaluatePeriodPrecheck would reach anyway; any failure
        // degrades with a warning, never a refusal.
        //
        // #4830: also skipped when the comparison could not be made — the
        // agent is stopping on an unanswered price question, and a budget
        // answer would only add a warning that invites it to proceed.
        const budgetOutcome =
          priceDiffers || notCompared ? null : await runQuoteBudgetPrecheck(haven, quote, agent)
        const budget = budgetOutcome ? quoteBudgetCheckFields(budgetOutcome) : null
        const overBudget = budget?.budget_check.sufficient === false
        // #3967: the merchant's own denial hints, merged with the prediction's
        // warnings and the budget warning — never a second `warnings` key
        // overwriting `X402_SCHEME_UNKNOWN`.
        //
        // #4830: a STOPPED quote carries NO warning that tells the agent to
        // proceed — the prediction's own text offers "proceed to prepare/pay
        // directly", which contradicts the stop. That covers both the
        // not-compared result and a mismatch decided without the agent read
        // (new in #4830: the comparison no longer needs the read). The
        // merchant's denial hints stay: they are informational and never
        // invite a payment.
        const denialWarnings = merchantDenialWarnings(quote.paymentRequired.accepts)
        const mergedWarnings = [
          ...(notCompared || priceDiffers === true ? [] : (predictionWarnings ?? [])),
          ...(budget?.warnings ?? []),
          ...denialWarnings,
        ]
        const stop = overBudget || priceDiffers === true || notCompared !== null
        // #3739: the result names its next tool for the first time — the pay
        // tool in REQUEST MODE, with the request exactly as the caller sent
        // it (url, method, headers, body), so the agent never copies the
        // challenge. The cap is prefilled with the quoted amount, the
        // no-cap convention every quote → pay pair follows; the agent lowers
        // it to a cap the user stated. payment_required stays in the result
        // for payment_required mode, unchanged.
        // #3739 review (S2): a fresh replay key per quote, so a retried pay
        // call replays its intent instead of minting another — a key derived
        // from the challenge cannot collapse retries against a merchant whose
        // challenge varies per request. A new purchase is a new quote.
        const payNextArguments: Record<string, unknown> = {
          idempotency_key: `x402q:${randomUUID()}`,
          url: args.url,
          ...(args.method ? { method: args.method } : {}),
          ...(args.headers ? { headers: args.headers } : {}),
          ...(args.body !== undefined ? { body: args.body } : {}),
          max_amount_human: quote.amount,
        }
        // Omit the captured request snapshot (it's server-side context, not useful at the agent).
        return {
          success: true,
          data: {
            rail: quote.rail,
            idempotency_key: quote.idempotencyKey,
            payment_required: quote.paymentRequired,
            accepted: quote.accepted,
            // #2054: see buildMcpToolQuoteResponse — same field, same meaning.
            accepted_scheme: quote.acceptedScheme,
            ...(quote.acceptedScheme === 'erc7710' ? { erc7710_only: true } : {}),
            resource_url: quote.resourceUrl,
            // #3097: the URL the agent quoted is the URL the paid retry goes
            // to; the merchant's `resource_url` is its declaration about
            // itself. Pass `request_url` back as `url` to haven_pay_x402_quote.
            request_url: quote.request.url,
            retry_url: quote.request.url,
            resource_url_differs_from_request: quote.resourceUrlDiffersFromRequest,
            description: quote.description,
            mime_type: quote.mimeType,
            amount_atomic: quote.amountAtomic,
            amount: quote.amount,
            token: quote.token,
            asset: quote.asset,
            network: quote.network,
            chain_id: quote.chainId,
            merchant_address: quote.merchantAddress,
            max_timeout_seconds: quote.maxTimeoutSeconds,
            ...predictionFields,
            // #3967: merged, never overwritten — see mergedWarnings above.
            ...(mergedWarnings.length > 0 ? { warnings: mergedWarnings } : {}),
            // #3967: the budget figures ride in a block, not on the warning
            // (`AgentPaymentWarning` is { code, message }). Present whenever
            // the check was asked (any outcome) — absent when skipped for an
            // already-decided price mismatch.
            ...(budget ? { budget_check: budget.budget_check } : {}),
            ...(priceDiffers !== undefined ? { price_differs_from_expected: priceDiffers } : {}),
            // #4830: when the stated price could not be compared, the result
            // SAYS SO — a named field plus the cause — instead of answering as
            // if no expectation had been stated. `price_differs_from_expected`
            // is absent here: nobody compared the price, so there is no
            // decision to report.
            ...(notCompared
              ? {
                  price_comparison_made: false as const,
                  price_comparison_not_made_cause: notCompared.cause,
                }
              : {}),
            // #3967: a stop (over budget, or the price differs from the
            // stated expectation) names NO tool and pre-fills NO cap —
            // `fund_account_or_raise_allowance` would invite raising the
            // budget to cover what may be a wrong price. The quote data
            // itself is still returned. Both stop paths are
            // `stop_and_tell_user`, and both reason texts name the
            // deposit-address fallback's ONE condition: the user's explicit
            // go-ahead (owner decision, #3967) — never automatic, and never
            // once anything has been paid via x402 on the invoice.
            // #4830: when the comparison was NOT made, the step follows the
            // CAUSE (a transient read failure is worth one re-quote; a refused
            // read, an unselectable option and unknown decimals stop the
            // agent), and the prose says the comparison was not made — never
            // that the price differs, and never the deposit-address fallback,
            // which belongs to a challenge found WRONG.
            ...(notCompared
              ? taskBudgetNextStep({
                  nextAction: expectedAmountNotComparedNextAction(notCompared.cause),
                  nextTool: null,
                  nextToolOmittedReason: expectedAmountNotComparedOmittedReason(notCompared.cause),
                  safeToContinue: false,
                  reason: expectedAmountNotComparedReason(
                    args.expected_amount as string,
                    notCompared.cause,
                  ),
                })
              : stop
                ? taskBudgetNextStep({
                    nextAction: AgentPaymentNextAction.StopAndTellUser,
                    nextTool: null,
                    nextToolOmittedReason:
                      'no Haven tool follows: the quoted price does not fit the agent\'s budget ' +
                      'or the stated expectation — the user decides before any payment',
                    safeToContinue: false,
                    reason:
                      (priceDiffers
                        // #4754: the symbol, not the contract address. This reason is only
                        // built when `decimals !== null` (the expected-amount compare needs
                        // them), so the address arm is a defensive fallback that today
                        // never runs — `token` is an unverified label when decimals are null.
                        ? `The merchant's quoted price (${quote.amount} ${quote.decimals !== null ? quote.token : quote.asset}) does not match ` +
                          `the expected price (${args.expected_amount as string}) stated with this quote. `
                        : '') +
                      (overBudget && budget
                        ? `The quoted amount (${budget.budget_check.requested_atomic} atomic) exceeds ` +
                          `the agent's remaining budget (${budget.budget_check.remaining_atomic} atomic), ` +
                          'decided by Haven\'s server-side budget pre-check — the same compare the ' +
                          'payment path runs before funding. '
                        : '') +
                      'Stop and tell the user before any payment; do not re-quote, re-pay, or poll. ' +
                      'If the x402 challenge itself is wrong and nothing has been paid via x402 on ' +
                      'this invoice, the invoice\'s own deposit address MAY be an alternative — but ' +
                      'only with the user\'s explicit go-ahead, never automatically, and never once ' +
                      'anything has been paid via x402.',
                  })
                : taskBudgetNextStep({
                    nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
                    nextTool: 'haven_pay_x402_quote',
                    nextArguments: payNextArguments,
                    reason:
                      'Pay with next_tool and next_arguments: Haven fetches the payment challenge itself ' +
                      'from this same request, so do not copy payment_required. The cap is prefilled ' +
                      'with the quoted amount; lower it to any cap the user stated.',
                  })),
          },
        }
      } catch (err) {
        // #1328: quoteX402's defensive MACHINE-PAYMENT-CHALLENGE guard stays,
        // but nothing in Haven produces that header anymore (the mpp_demo
        // route it identified is retired) — fall through to the generic
        // error rather than suggesting the now-deleted haven_quote_mpp.
        //
        // #5174: the merchant's OWN machine-readable "cannot settle right now"
        // refusal — the kit's `503 { error: 'merchant_not_ready', reason_code,
        // retry_after_s }` — is reported as itself, exactly as the MCP-merchant
        // path reports it (`merchantNotReadyErrorFor`, checked before the
        // discovery heuristic there). Before this, the shape fell into
        // `normalizeError`'s generic 5xx branch: `API_ERROR` with "re-call the
        // same tool once", which the merchant refuses again until its upstream
        // recovers, and the reason code and retry hint were dropped. The
        // classifier is the SAME one, not a copy, so the two surfaces cannot
        // drift; it returns null for every other 503 (a load balancer, an HTML
        // outage page, a non-JSON body), which keeps today's answer for those.
        // Nothing was funded, signed or created: the quote never reaches
        // `POST /x402`.
        const merchantNotReady = merchantNotReadyErrorFor(err)
        if (merchantNotReady) return normalizeError(merchantNotReady)
        // #5198: the kit's pre-payment check refusal (#5184) — `400 { error:
        // 'sell_check_refused', code }` — is reported as itself, with the
        // merchant's closed-set code. Before this it was the generic 4xx: "the
        // request was refused; correct it". The request was well formed; the
        // merchant declined this target. Null for every other answer.
        if (err instanceof X402UnexpectedStatusError) {
          const checkRefused = merchantCheckRefusedErrorFor(err.statusCode ?? 0, err.body)
          if (checkRefused) return normalizeError(checkRefused)
        }
        return normalizeError(err)
      }
    },

    haven_pay_x402_quote: async (input) => {
      // #2348: see haven_quote_x402 above — same pre-`runTool` parse, same
      // normalisation, same reason.
      let args: Record<string, any>
      try {
        args = parseStrict('haven_pay_x402_quote', coerceJsonField(input, 'payment_required'))
      } catch (err) {
        return normalizeError(err)
      }
      // #3739: the mode is selected by whether payment_required is present.
      // Absent → REQUEST MODE: this handler probes the request itself and
      // builds the payment from the 402 it fetched. Present → today's
      // payment_required mode below (narrowed to the agent's chain since
      // #5205, like request mode).
      const requestMode = args.payment_required === undefined
      let payReq: X402PaymentRequired | null = null
      if (!requestMode) {
        // #1469: agent-supplied shape, sanitized through the SAME normalizer the
        // parsed-Response path uses — it drops null/non-object accepts[] entries
        // and validates the envelope. The raw cast this replaced let a null hole
        // reach the selectors and 500 where every other caller gets a clean
        // refusal; the Zod schema only guarantees a string-keyed record.
        payReq = normalizePaymentRequired(args.payment_required)
        if (!payReq) {
          return wrongTool(
            'WRONG_TOOL',
            'The payment_required argument is missing or is not a valid x402 PaymentRequired object. Call haven_quote_x402 first to obtain the payment_required, or use haven_pay_mcp_tool for a full round trip.',
            'haven_quote_x402',
          )
        }
      }
      return runTool(async () => {
        // ── #3739: request mode — cap, replay, probe, all before any intent ──
        let requestModeCap: ReturnType<typeof readMaxAmountCap> | undefined
        let derivedKey: string | undefined
        if (requestMode) {
          if (!args.url) {
            throw new HostedToolError({
              code: 'INVALID_INPUT',
              message:
                'Pass url (the https URL of the request you quoted, with method, headers and body ' +
                'as you sent them) so Haven can fetch the payment challenge itself, or pass ' +
                'payment_required. Nothing was probed, funded or signed.',
              statusCode: 400,
              nextStep: refusalNextStep({
                nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
                nextTool: null,
                nextToolOmittedReason: 're-call this tool with url; nothing was probed, funded or signed',
              }),
            })
          }
          // The cap is REQUIRED here: the price is whatever the merchant
          // answers this probe with, which no one has seen yet.
          requestModeCap = readMaxAmountCap(args, { required: true })
          // A repeated call with the caller's key returns the existing
          // intent BEFORE any re-probe, so a replay never depends on the
          // merchant still answering.
          if (args.idempotency_key) {
            const replayed = await requestModeReplay(haven, args, requestModeCap)
            if (replayed) return replayed
          }
          const init: RequestInit = {}
          if (args.method) init.method = args.method
          if (args.headers) init.headers = args.headers
          if (args.body !== undefined) init.body = args.body
          payReq = await probeX402Challenge(args.url, init, haven.merchantEgress ?? strictMerchantEgressPolicy())
          if (!selectStandardPaymentOption(payReq.accepts) && !selectErc7710PaymentOption(payReq.accepts)) {
            throw noPayableOptionRefusal(payReq.accepts)
          }
          // payment_required mode falls back to the agent's own copy when the
          // backend cannot store an oversized challenge; request mode has no
          // such copy, so it refuses instead.
          if (new TextEncoder().encode(JSON.stringify(payReq)).length > X402_STORED_CHALLENGE_MAX_BYTES) {
            throw probeRefusal(
              'X402_CHALLENGE_TOO_LARGE',
              `The merchant's x402 challenge is larger than ${X402_STORED_CHALLENGE_MAX_BYTES} bytes, too large for Haven to store, and request mode builds the payment only from the stored copy.`,
              'challengeTooLarge',
            )
          }
          derivedKey = args.idempotency_key ? undefined : requestModeIdempotencyKey(payReq)
        }
        if (!payReq) throw new Error('unreachable: payment_required mode returned above')
        // #3097: where the paid retry will go, decided BEFORE any intent exists.
        // The caller's `url` (the one it quoted) wins; the merchant-declared
        // `resource.url` is the fallback. A public http:// target is refused
        // here — this tool never sends the PAID retry itself (request mode's
        // unpaid probe above is the only merchant call it makes, #3739), so
        // this is the last point before a signed header is handed to the agent.
        const retryTarget = resolveX402RetryTarget({
          requestUrl: args.url,
          resourceUrl: payReq.resource.url,
        })
        if (!isSecureX402RetryTarget(retryTarget.url)) {
          throw new HostedToolError({
            code: 'INSECURE_RETRY_TARGET',
            message:
              `Refusing to prepare a payment whose paid retry would go to ${retryTarget.url}: ` +
              'the retry must target an https URL. The merchant\'s challenge declared this ' +
              'resource URL; re-call with the https URL you quoted as `url` (haven_quote_x402 ' +
              'returns it as request_url), and treat a merchant whose challenge downgrades the ' +
              'scheme as suspect. Nothing was funded or signed.',
            statusCode: 400,
            nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the https URL you quoted as url; nothing was funded or signed' }),
          })
        }
        // #3747: the hosted egress policy also runs HERE, at the last point
        // before an intent exists — an https:// IP literal or internal name
        // passes the scheme check above but is refused before funding, so it
        // can never surface only as a funded-but-undeliverable payment.
        if (haven.merchantEgress) {
          try {
            haven.merchantEgress.assertUrl(retryTarget.url)
          } catch (err) {
            throw egressRefusalBeforeIntent(err, 'url')
          }
        }
        // #1351: shape-check the cap before the funding intent. In
        // payment_required mode this tool has no merchant probe of its own, so
        // this is the first thing that runs; request mode read it before probing.
        // #3739: request mode already read (and required) the cap before probing.
        const cap = requestModeCap ?? readMaxAmountCap(args, { required: false })
        try {
          // ── #2041: ONE cap assertion, against the option actually selected ──
          // This tool used to assert the cap HERE, pre-network, against
          // `selectStandardPaymentOption`. #1453 made that selector and
          // `selectErc7710PaymentOption` mutually exclusive, so a cap checked
          // before selection is a cap checked against an option that may not be
          // the one authorized — and that is wrong in BOTH directions:
          //
          //   cheap standard + expensive erc7710 -> the cap UNDER-binds, and a
          //     merchant-controlled payment_required walks straight through a
          //     stated spending limit (measured at 900 USDC against a 1 USDC
          //     cap on the sibling tools, #2051);
          //   expensive standard + cheap erc7710 -> the cap OVER-binds and
          //     refuses a purchase that was never going to cost that much,
          //     citing an amount nothing would have authorized.
          //
          // Two cap checks guarding two selectors is how that happened twice —
          // once in each direction. So the scheme is selected FIRST and the cap
          // is asserted exactly ONCE, after selection, against
          // `selection.option`. The reordering costs one read-only agent GET
          // ahead of a refusal that used to be pure; no authorize is created on
          // either path, which is the property that actually protects money.
          //
          // What still runs pre-network is the honest precondition: a cap
          // cannot be enforced against a payment_required that carries no
          // payable option of EITHER kind, because then there is no
          // merchant-authoritative amount to compare it against. That test is
          // rail-independent, so it does not need the agent.
          if (
            cap.kind !== 'none' &&
            !selectStandardPaymentOption(payReq.accepts) &&
            !selectErc7710PaymentOption(payReq.accepts)
          ) {
            const capField = cap.kind === 'human' ? 'max_amount_human' : 'max_amount'
            throw new HostedToolError({
              code: AgentPaymentFailureCode.MaxAmountUnconvertible,
              message:
                `${capField} ("${cap.value}") could not be enforced: this payment_required ` +
                'carries no payment option Haven can settle, so there is no merchant-authoritative ' +
                'amount to compare it against. Haven refuses rather than proceed on an unchecked ' +
                'cap. No funding intent was created and no funds were moved. Re-quote the ' +
                'merchant with haven_quote_x402.',
              statusCode: 400,
              nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again; suggested_tool names the tool for after that' }),
              suggestedTool: 'haven_quote_x402',
            })
          }
          // ── #2041: the #1450 preference rule reaches the GENERIC path ──
          // #1456 plumbed scheme selection through haven_pay_mcp_tool and
          // haven_prepare_catalog_purchase and said so in its own scope. This
          // third entry point — plain-HTTP merchants, where the catalog's real
          // merchants actually are — was never covered and hard-routed to the
          // EIP-3009 bridge. That made the merchant TRANSPORT decide the
          // settlement SCHEME, which are independent concerns, and it did so
          // invisibly to the agent.
          //
          // Both halves of the rule come from #1453's SINGLE selector — the
          // preference lives in one place and is not re-derived here: the
          // merchant must advertise extra.assetTransferMethod: 'erc7710' AND
          // the account must be on the delegation rail.
          //
          // A prefetch FAILURE deliberately yields the 3009 path. Guessing
          // 'delegation' would build a request the backend refuses, and 3009
          // is this tool's pre-#2041 behaviour anyway. The prefetch doubles as
          // createX402Intent's delegateAddress hint (#1348), so the 3009 branch
          // still makes exactly ONE agent round-trip rather than two (in this
          // handler; the hosted dispatch identity gate makes its own first).
          const prefetchedAgent = await haven.getAgent().then(
            (a) => a,
            () => undefined,
          )
          // #5205: narrowed to the agent's chain BEFORE the scheme is
          // selected, the cap is asserted, and the challenge is handed to
          // createX402Intent / prepareX402Erc7710 — both of which re-select by
          // position from what they are given and store it for the signer,
          // which re-selects by position again. From here on `payReq` carries
          // only entries on the agent's chain.
          payReq = challengeOnAgentChain(payReq, prefetchedAgent)
          const selection = selectX402SettlementScheme(payReq.accepts, {
            delegationRail: prefetchedAgent?.executionRail === 'delegation',
          })

          // THE cap assertion — one, here, against whichever option the
          // selector actually chose, using that option's OWN asset/decimals
          // (#1351: a human cap converts with the decimals of the asset being
          // paid, never a different entry's). `selection` is null only when
          // nothing payable was selected at all, in which case
          // createX402Intent below raises the pre-existing
          // no-compatible-option refusal and there is nothing to cap.
          //
          // #2051 extracted the body of this check into `priceSelectedOption`
          if (selection) {
            priceSelectedOption(cap, selection.option)
            // #4872 part 2b: a required checkout detail this agent cannot
            // share refuses HERE — after the cap and the scheme, before any
            // funding intent or settlement child exists — sized for the option
            // actually paid. The pay tools on the MCP-merchant flow do the same.
            // #5030: the caller's own headers ride the paid request too, so the
            // estimate counts them (the catalog tools have none to pass).
            await refuseUnshareableCheckoutDetails(haven, payReq, selection.option, {
              idempotencyKey: args.idempotency_key ?? derivedKey,
              requestHeaders: args.headers,
            })
          }

          if (selection?.scheme === 'erc7710') {
            const prepared = await haven.prepareX402Erc7710(payReq, {
              delegationRail: true,
              // #2041 (haven-reviewer, BLOCKING): the 3009 fallback below has
              // always passed this. Without it a retried call minted a SECOND
              // independently-signable settlement child instead of replaying
              // the first — and on this scheme the signed artifact IS spend
              // authority, not a funding step. The backend's dedup existed all
              // along (`findX402IntentByIdempotencyKey` runs before the
              // funding-shape branch; the erc7710 insert carries
              // `conflictTarget: 'x402_idempotency_key'`); it was simply never
              // invoked from here.
              // #3739: request mode's derived key covers the whole probed
              // challenge (extensions included) when the caller passed none.
              ...(args.idempotency_key ?? derivedKey ? { idempotencyKey: args.idempotency_key ?? derivedKey } : {}),
              // #3378: build the settlement child under the task budget the
              // caller named (#3329) — this handler used to drop it.
              ...(args.task_budget_id ? { taskBudgetId: args.task_budget_id } : {}),
              // #3617: no sub_budget_id here — haven_pay_x402_quote never
              // declared it, so parseStrict refused it before this line and the
              // forwarding #3330 added was dead. Sub-budgets pay x402 through
              // the local MCP only.
            }).catch(catchSettledReplay)
            // #3417: a replayed key whose payment already settled is a done state,
            // not the transient 500 it used to surface as — answer with the original.
            if ('settledReplay' in prepared) return prepared.settledReplay
            // #3476: same block on the erc7710 branch, built from the settlement
            // child's own asset/amount — the entry the selector actually chose.
            const allowance = await delegationAllowanceBlock(
              haven,
              prefetchedAgent,
              prepared.settlement.amountAtomic,
              prepared.settlement.asset,
            )
            return {
              payment_id: prepared.paymentId,
              status: 'pending_signature',
              // Same vocabulary haven_pay_mcp_tool already returns (#1456), not
              // a parallel one — an agent reads one shape across both entry
              // points.
              settlement_scheme: 'erc7710',
              settlement: {
                scheme: 'erc7710',
                funding_leg: false,
                merchant_pay_to: prepared.settlement.merchantPayTo,
                facilitator_addresses: prepared.settlement.facilitatorAddresses,
              },
              amount_atomic: prepared.settlement.amountAtomic,
              asset: prepared.settlement.asset,
              network: prepared.settlement.network,
              resource_url: payReq.resource?.url,
              // #3097: the URL to send the paid retry to — the caller's, not the
              // merchant's declaration.
              retry_url: retryTarget.url,
              ...differsFromRequest(retryTarget),
              ...(allowance.allowance ? { allowance: allowance.allowance } : {}),
              // #1275/#1351: the optional-cap nudge applies on both schemes.
              ...(cap.kind === 'none' ? { cap_warning: CAP_WARNING_TEXT } : {}),
              ...buildAgentGuidance({
                nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
                nextTool: 'haven_sign',
                nextArguments: { payment_id: prepared.paymentId },
                safeToContinue: true,
                reason:
                  'Sign locally: call next_tool with next_arguments EXACTLY as given — the signer ' +
                  "fetches the settlement child itself and verifies its caveats against Haven's " +
                  'signed context before signing. Then call haven_submit with ' +
                  "settlement_scheme: 'erc7710' to receive the merchant payment_header, and retry " +
                  'the original merchant request yourself, setting PAYMENT-SIGNATURE ' +
                  '(x402 v2) to it and ONLY that name on this scheme. Do NOT call ' +
                  'haven_x402_sign_header: on this scheme Haven assembles the header and there is ' +
                  'no funding transaction to wait for.',
                summary: {
                  payment_id: prepared.paymentId,
                  status: 'pending_signature',
                  amount_atomic: prepared.settlement.amountAtomic,
                  network: prepared.settlement.network,
                  // The child's own short expiry is the binding window on this
                  // scheme, not the intent's — no quote-expiry warning applies.
                  expires_at: undefined,
                },
                warnings: [
                  ...allowance.warnings,
                  ...quoteWarnings({
                    capped: cap.kind !== 'none',
                    expiresAt: undefined,
                  }),
                ],
              }),
            }
          }

          const intent = await haven.createX402Intent(payReq, {
            // #3739: see the erc7710 branch — request mode's derived key.
            idempotencyKey: args.idempotency_key ?? derivedKey,
            // #3378: fund the leg under the task budget the caller named (#3329).
            ...(args.task_budget_id ? { taskBudgetId: args.task_budget_id } : {}),
            // #3617: no sub_budget_id — see the erc7710 branch above.
            ...(prefetchedAgent?.delegateAddress
              ? { delegateAddress: prefetchedAgent.delegateAddress }
              : {}),
          })
          // #3476: the budget block rides the 3009 shape too — the plain-HTTP
          // sibling must answer with the same visibility the catalog preflight
          // gives its agents on the delegation rail. The amount/token compared
          // are `createX402Intent`'s OWN authorization facts
          // (x402AuthorizationAmount(option) over the selected entry's asset),
          // so the figure can never describe a different option than the one
          // this intent funds.
          const allowance = await delegationAllowanceBlock(
            haven,
            prefetchedAgent,
            intent.amountAtomic,
            intent.asset,
          )
          return {
            ...buildX402SigningContext(intent, args.include_signing_payload === true),
            // #3097: see the erc7710 branch — the retry goes to the caller's URL.
            retry_url: retryTarget.url,
            ...differsFromRequest(retryTarget),
            ...(allowance.allowance ? { allowance: allowance.allowance } : {}),
            // #1275: optional-cap soft nudge for this generic x402 flow.
            // #1351: either spelling of the cap clears it.
            ...(cap.kind === 'none' ? { cap_warning: CAP_WARNING_TEXT } : {}),
            // #1308: decomposed-path next step.
            ...buildAgentGuidance({
              nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
              nextTool: 'haven_sign_x402',
              nextArguments: { payment_id: intent.paymentId },
              safeToContinue: true,
              // #2291: this said "relay via haven_submit and finish with
              // haven_x402_sign_header", which next_tool made impossible —
              // haven_sign_x402 is a one-shot that spends its own binding
              // building the header, so the named successor could only refuse.
              // One contract now, and it is the one the tool already implements.
              reason:
                'Sign locally: call next_tool with next_arguments EXACTLY as given — the ' +
                // #3739 review: request mode passed no payment_required, so the
                // fallback clause applies to payment_required mode only.
                (requestMode
                  ? 'signer fetches payment_required itself (Haven stored the challenge it fetched). '
                  : 'signer fetches payment_required itself; only if it reports the context carried ' +
                    'none, re-call with the payment_required you passed to this tool added VERBATIM. ') +
                'It returns BOTH signature and payment_header. Relay signature via haven_submit, ' +
                'then retry retry_url yourself with payment_header, and report the answer with ' +
                'haven_report_x402_outcome, passing that same payment_header. Do NOT call ' +
                'haven_x402_sign_header: haven_sign_x402 already spent its binding building that ' +
                'header, so that call can only refuse. The header is signed before funding ' +
                'confirms, so retry promptly.',
              summary: {
                payment_id: intent.paymentId,
                status: intent.status,
                amount_atomic: intent.amountAtomic,
                network: intent.network,
                expires_at: intent.expiresAt,
              },
              warnings: [
                ...allowance.warnings,
                ...quoteWarnings({
                  capped: cap.kind !== 'none',
                  expiresAt: intent.expiresAt,
                }),
              ],
            }),
          }
        } catch (err) {
          if (err instanceof HavenPaymentStateError && isPendingApproval(err.status)) {
            return {
              payment_id: err.paymentId,
              status: 'pending_approval',
              payload_hash: null,
              // #1308 review: the decomposed twin gets the SAME unsafe-to-continue
              // signal as the one-call tool — this is the state the contract
              // exists for.
              // #2101: this is a DECLINE, not a queue. next_action is the field the
              // agent contract says to follow FIRST, so it must say stop — prose
              // saying "do not wait" beside a next_action of wait_for_user_approval
              // is a payload that contradicts itself, and the field wins.
              ...buildAgentGuidance({
                nextAction: AgentPaymentNextAction.StopAndTellUser,
                // #3101: omitted + reason when the id is unknown (decision 3).
                ...paymentStatusHandoff(err.paymentId),
                safeToContinue: false,
                reason:
                  'The amount exceeds the remaining budget, so the payment was declined. ' +
                  'Nothing is queued and no approval will arrive: tell the user, and ask the ' +
                  'wallet owner to raise the budget in Haven. Do NOT re-quote, re-pay, or poll.',
                summary: { payment_id: err.paymentId ?? 'unknown', status: 'pending_approval' },
              }),
            }
          }
          throw err
        }
      })
    },

    haven_resume_x402_payment: async (input) => {
      // #2145 AMENDS #2131/#2041: the gate below requires
      // nextAction === 'retry_original_x402_request', and it now has exactly
      // one producer — the backend's status projection
      // (agent-payment-status.ts, `intentStateFor`), which emits it for a
      // confirmed eip3009 intent whose merchant leg was never reported
      // (funded-but-undelivered, the crash shape). The SDK's dead `executed`
      // → retry fallback is resolved fail-closed, so the value cannot be
      // minted client-side; this gate reads the backend's verdict verbatim.
      //
      // The #2041 reasoning below is retained because it is still true and is
      // the narrower case — it explains why erc7710 could not reach the gate
      // even while the legacy producer existed:
      //
      // #2041: its gate required a state the backend then emitted for exactly
      // one status — 'executed', meaning "the funding payment completed"
      // (agent-payment-status.ts, before #2055). erc7710 has no
      // funding payment, a successful settle leaves the intent at 'submitted'
      // (#1508), and an over-budget erc7710 authorize now refuses HTTP 403
      // delegation_budget_exceeded before an intent row is even created
      // (#2098/#2082, tightening #2023's finding — it used to return
      // pending_signature and enter no approval lifecycle) — so a fortiori no
      // erc7710 intent reaches 'executed'. Note also that the
      // resume state's `accepted` is SYNTHESIZED as a plain exact option with
      // no extra.assetTransferMethod, so a resumed quote would select 3009 by
      // construction. Left unchanged deliberately: the 3009 path through here
      // is byte-identical, and inventing an erc7710 resume would be inventing
      // a flow no state machine produces.
      // #1328: the mpp-rail redirect (haven_resume_mpp_payment) is retired —
      // a non-x402 resume_state now falls through to resolveResumeState's own
      // rail mismatch, not a "use this other tool" suggestion.
      return runTool(async () => {
        // #2349: parsed INSIDE the failure envelope. This handler parsed before
        // its `runTool`, the same embedder-path defect #2348 fixed on
        // haven_quote_x402 and haven_pay_x402_quote: a validation error
        // escaped `createToolHandlers` as a raw throw instead of a ToolFailure.
        const args = parseStrict('haven_resume_x402_payment', input)
        const state = await resolveResumeState(haven, args, 'x402') as X402ResumeState

        // Verify the payment is ready to retry before returning signing context.
        const status = await haven.getPaymentStatus(state.paymentId)
        if (status.nextAction !== 'retry_original_x402_request') {
          throw new HavenPaymentStateError(
            status.message ??
              `Payment ${state.paymentId} is not ready to resume (nextAction=${status.nextAction}).`,
            409,
            status,
          )
        }

        // #3097: same rule as haven_pay_x402_quote — the caller's `url`, else
        // the captured request, else `state.url` (the SDK builder's "original
        // paid URL", which survives when `request` was never captured); the
        // merchant's `resourceUrl` is the last fallback. A public http:// target
        // is refused before the signing context is handed out — AFTER the
        // readiness gate above, so a payment that needs no retry is never
        // refused for a retry it will not make (haven-reviewer on #3112).
        // A resume from a bare payment_id reads the backend's resume_state,
        // whose `url` IS the merchant declaration; for an http-declaring
        // merchant that resume is refused every time unless the agent
        // supplies `url`, which is why the message names the exits.
        const retryTarget = resolveX402RetryTarget({
          requestUrl: args.url ?? state.request?.url ?? state.url,
          resourceUrl: state.resourceUrl,
        })
        if (!isSecureX402RetryTarget(retryTarget.url)) {
          throw new HostedToolError({
            code: 'INSECURE_RETRY_TARGET',
            message:
              `Refusing to hand out a signing context whose paid retry would go to ${retryTarget.url}: ` +
              'the retry must target an https URL. Re-call with the https URL you originally quoted ' +
              'as `url`. If that URL is gone, the funding leg is already confirmed for this payment: ' +
              'check haven_get_payment_status, and if no settlement appears within the payment ' +
              'window, recover the delegate balance with haven_sweep_delegate. Do not pay again.',
            statusCode: 400,
            nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the https URL you originally quoted as url; the status and sweep exits are in the message' }),
            paymentId: state.paymentId,
            phase: 'funded_but_unsettled',
            suggestedTool: 'haven_get_payment_status',
          })
        }

        // Return the same signing context shape as haven_pay_x402_quote so the
        // signer can rebuild the merchant header from payment_id alone.
        // #2291: this comment used to name haven_x402_sign_header here, which
        // is the fourth place the pre-#2291 contract was written down. On this
        // path the header comes from haven_sign_x402's own result — that
        // one-shot spends its binding building it — and the description
        // constant above (RESUME_X402_DESCRIPTION) is the agent-facing
        // statement of the same thing.
        return {
          payment_id: state.paymentId,
          status: status.status,
          tx_hash: status.txHash ?? null,
          payment_required: state.paymentRequired,
          x402: {
            accepted: state.accepted,
            resource_url: state.resourceUrl,
            retry_url: retryTarget.url,
            amount: state.amount,
            amount_atomic: state.amountAtomic,
            token: state.token,
            asset: state.asset,
            network: state.network,
          },
        }
      })
    },

    // #1328: haven_quote_mpp / haven_pay_mpp_challenge / haven_resume_mpp_payment
    // (the mpp_demo challenge/quote/resume/authorize tools) are retired —
    // haven_pay_mpp_challenge in particular called POST /machine-payments/authorize
    // directly, which now refuses unconditionally on the backend. Use the x402
    // tools for agent-to-merchant payments.

    haven_report_x402_outcome: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_report_x402_outcome', input)
        // #3778: refuse a credential-shaped delivery_reference BEFORE the
        // evidence is resolved and nothing is written — same pre-write
        // ordering as the evidence resolution below.
        assertDeliveryReference('haven_report_x402_outcome', args)
        // #3727: resolve and validate the optional folded evidence BEFORE
        // anything is written — a malformed or self-contradictory call
        // refuses here and leaves no partial record.
        const evidence = resolveSettlementEvidence(args)
        // #5199: a `call_failed` report is recorded only for a payment whose
        // settlement Haven has verified, so the folded evidence goes FIRST
        // here: verified and recorded through the same seam as below, before
        // the report. It does not mark the payment as delivered (a settlement
        // proves the merchant took the money, not that it served the call).
        // A report with no evidence, or one whose hash does not verify, is
        // then refused by Haven with `merchant_settlement_not_verified`, and
        // that refusal is what the agent sees.
        // The answer is classified HERE first, with the same classifier the
        // report uses, so that a call the report will refuse (the wrong body,
        // the wrong status, a body naming another transaction than the
        // evidence) posts nothing before it is refused.
        let callFailedEvidence: ReportedSettlementEvidence | null = null
        const classified =
          args.outcome === 'call_failed'
            ? merchantCallFailedAfterSettlementFor(args.merchant_status, args.merchant_body ?? null, evidence?.settlementTxHash)
            : null
        if (evidence && classified) {
          callFailedEvidence = await reportFoldedEvidenceFirst(haven, args.payment_id, evidence, args.payment_header)
        }
        const report = await haven
          .reportX402MerchantOutcome({
            paymentId: args.payment_id,
            outcome: args.outcome,
            merchantStatus: args.merchant_status,
            // #3778: the validated non-secret delivery pointer — recorded on
            // the evidence row (accepted outcomes only) so the owner's
            // receipt and dashboard show a deliverable exists.
            ...(args.delivery_reference
              ? { deliveryReference: args.delivery_reference }
              : {}),
            ...(args.merchant_body ? { merchantBody: args.merchant_body } : {}),
            // #4534: the purchase correlation key — the agent-supplied group
            // key and the merchant's paid response body (read by the explicit
            // per-merchant map on the backend). Both optional.
            ...(args.purchase_group_id ? { purchaseGroupId: args.purchase_group_id } : {}),
            ...(args.merchant_response ? { merchantResponse: args.merchant_response } : {}),
            // #5199: the body must name the same transaction as the evidence.
            ...(args.outcome === 'call_failed' && evidence ? { receiptSettlementTxHash: evidence.settlementTxHash } : {}),
          })
          .catch((err: unknown) => {
            throw (
              erc7710OutcomeRefusal(err, args, evidence) ??
              (args.outcome === 'call_failed' ? callFailedSettlementRefusal(err, args.payment_id, callFailedEvidence) : null) ??
              // #5241: an `accepted` report whose answer is not a delivery,
              // refused by the SDK before anything was read or written. The
              // folded evidence below is then not posted either.
              acceptedNotADeliveryRefusal(err, args, evidence) ??
              err
            )
          })
        // #3727: on an accepted outcome, record the folded evidence through
        // the SAME seam `haven_report_settlement_evidence` uses — one call
        // replaces the follow-up. Deliberately BEFORE the status re-read
        // below, so the re-read reflects the write: a confirmed evidence
        // report shows up as `merchant_settlement_recorded: true` on the
        // very read this response is reconciled against. On a REJECTED
        // outcome the evidence is ignored with a warning (the report's own
        // handoff to haven_sweep_delegate is unchanged) — there is no
        // merchant settlement to verify when the merchant refused the retry,
        // and the caller can re-send the same evidence once it holds a real
        // acceptance. The three-outcome contract (`confirmed` / `retryable`
        // / `refused`) is that tool's; a refused hash names the same
        // on-chain mismatch it always did.
        let settlementEvidence: ReportedSettlementEvidence | null = callFailedEvidence
        // #4530: the header this call actually FORWARDED as the #3925 nonce
        // proof — undefined when it forwarded none. The retryable handoff
        // prefills THIS, never the raw argument, so a header the handler
        // deliberately withheld is never handed back to the agent.
        let forwardedProofHeader: string | undefined
        if (evidence && report.outcome === 'accepted') {
          // #4061: forwarded with the payment header the agent retried
          // with — the #3925 nonce proof — exactly as the SDK forwards its
          // own (`paymentProofHeader` + the names derived from it).
          // #4061 review: ONLY where it is that proof — a hash other than the
          // payment's own funding anchor (`report.txHash`). A report of the
          // anchor itself (an erc7710 settlement once confirmed) goes through
          // the evidence attach path, which would store the agent's header
          // over the recorded one; a different hash on any non-eip3009
          // payment is refused before attach, so it cannot store it either.
          const proofHeader =
            args.payment_header &&
            report.txHash &&
            report.txHash.toLowerCase() !== evidence.settlementTxHash.toLowerCase()
              ? args.payment_header
              : undefined
          forwardedProofHeader = proofHeader
          const evidenceOutcome = await haven.reportSettlementEvidence(
            report.paymentId,
            evidence.settlementTxHash,
            proofHeader ? { paymentHeader: proofHeader } : {},
          )
          settlementEvidence = {
            settlement_tx_hash: evidence.settlementTxHash,
            source: evidence.source,
            recorded: evidenceOutcome.outcome === 'confirmed',
            outcome: evidenceOutcome.outcome,
            ...(evidenceOutcome.outcome !== 'confirmed' && evidenceOutcome.statusCode !== undefined
              ? { status_code: evidenceOutcome.statusCode }
              : {}),
            ...(evidenceOutcome.outcome === 'refused' && evidenceOutcome.reason
              ? { refusal_reason: evidenceOutcome.reason }
              : {}),
            ...(isMissingProofHeaderRefusal(evidenceOutcome)
              ? { code: SETTLEMENT_PROOF_HEADER_MISSING_CODE }
              : {}),
          }
        } else if (evidence && report.outcome === 'rejected') {
          settlementEvidence = {
            settlement_tx_hash: evidence.settlementTxHash,
            source: evidence.source,
            recorded: false,
            outcome: 'not_attempted',
            note:
              'Evidence is only recorded with outcome "accepted"; the rejection was recorded as reported, ' +
              'and no settlement was verified or written.',
          }
        }
        // Re-read rather than predict. The status this returns is the one the
        // agent would get from haven_get_payment_status on its next call, so
        // "reflected on the NEXT call" is demonstrated in the report's own
        // response instead of being asserted by the description. A status read
        // that fails must not turn a RECORDED report into a reported failure —
        // the write already happened and is not undone by a failed read.
        let status: Awaited<ReturnType<HavenClient['getPaymentStatus']>> | null = null
        try {
          status = await haven.getPaymentStatus(report.paymentId)
        } catch {
          status = null
        }
        // #3475 follow-up (owner decision, 2026-09-30): an `accepted` outcome
        // on an eip3009 plain-HTTP payment with no merchant settlement
        // recorded yet offers haven_report_settlement_evidence as the next
        // step. `settlementScheme`/`merchantSettlementRecorded` are read from
        // the SAME re-read above — no second call — and default to "do not
        // offer" when the read failed or the fields are absent (an older
        // backend, or genuinely unknown), which is the safe side: erc7710,
        // a non-x402 rail, and an already-recorded settlement all keep the
        // pre-existing "no tool follows" answer, unchanged.
        const offerSettlementEvidence =
          report.outcome === 'accepted' &&
          status?.settlementScheme === 'eip3009' &&
          status?.merchantSettlementRecorded !== true
        return {
          payment_id: report.paymentId,
          outcome: report.outcome,
          recorded: report.recorded,
          // Echoed so a reconciling human can see WHICH transaction the report
          // was anchored to — and see that the agent did not choose it.
          tx_hash: report.txHash,
          resource_url: report.resourceUrl,
          // #4552: the merchant's own reason for refusing, echoed from the
          // SDK's parse — the MCP server never parses the body itself. It is
          // merchant-claimed data, never something Haven verified, and it is
          // present on a rejection only, so an accepted report's shape is
          // byte-identical to before.
          ...(report.outcome === 'rejected'
            ? { merchant_reported_error: report.merchantReportedError ?? null }
            : {}),
          // #5199: the merchant's own code for why the paid call was not
          // delivered, from the SDK's closed set. Present on this outcome only.
          ...(report.outcome === 'call_failed' ? { merchant_call_failed: report.merchantCallFailed ?? null } : {}),
          // #3727: present only when the caller supplied evidence — calls
          // without evidence answer the pre-existing shape, byte for byte.
          ...(settlementEvidence ? { settlement_evidence: settlementEvidence } : {}),
          ...buildAgentGuidance({
            // #3475 follow-up review round 1 (S1): next_action is UNCHANGED
            // by the settlement-evidence offer — it stays the status re-read's
            // own answer (or the pre-existing per-outcome default), exactly as
            // before this follow-up. The offer rides next_tool /
            // next_arguments / reason only, so
            // AgentPaymentNextAction.AwaitingSettlementEvidence's published
            // meaning (an erc7710 payment past its settlement window with no
            // verified evidence) is never reused for a different fact.
            // #5199: a recorded failed call is always stop_and_tell_user. The
            // status re-read is not consulted for it: an open rejection event
            // on the same payment would answer sweep_stranded_funds, beside a
            // reason that says do not sweep.
            nextAction:
              report.outcome === 'call_failed'
                ? AgentPaymentNextAction.StopAndTellUser
                : (status?.nextAction ??
                  (report.outcome === 'rejected'
                    ? AgentPaymentNextAction.SweepStrandedFunds
                    : AgentPaymentNextAction.None)),
            // #3727: the handoff comes from the outcome + folded-evidence
            // result — a confirmed record names no tool, a retryable one
            // re-names the evidence tool with the hash prefilled, and a
            // refused one names no tool (re-reporting the same hash
            // re-refuses). Without evidence this is the #3475 offer logic,
            // unchanged.
            ...reportOutcomeHandoff(
              report.outcome,
              offerSettlementEvidence,
              report.paymentId,
              settlementEvidence,
              // #4530: the folded-evidence retryable arm prefills ONLY the
              // header this call forwarded (`forwardedProofHeader`, possibly
              // undefined when the handler withheld it); the offer arm — no
              // evidence supplied, so nothing was forwarded — prefills the
              // header the call carried.
              settlementEvidence ? forwardedProofHeader : args.payment_header,
            ),
            safeToContinue: true,
            reason:
              report.outcome === 'call_failed'
                ? CALL_FAILED_RECORDED_REASON
                : report.outcome === 'rejected'
                ? checkRefusalSentence(report.merchantCheckRefusal) + (settlementEvidence
                  ? 'Recorded. The merchant refused the paid retry, so the funding may be stranded on ' +
                    'the delegate wallet — recover it with haven_sweep_delegate. Do NOT pay again for ' +
                    'the same purchase. The settlement evidence you attached was not used: it is only ' +
                    'recorded with an accepted outcome. merchant_reported_error, when set, is the ' +
                    "merchant's own claim, not something Haven verified."
                  : 'Recorded. The merchant refused the paid retry, so the funding may be stranded on ' +
                    'the delegate wallet — recover it with haven_sweep_delegate. Do NOT pay again for ' +
                    'the same purchase. merchant_reported_error, when set, is the ' +
                    "merchant's own claim, not something Haven verified.")
                : settlementEvidence
                  ? evidenceReason(settlementEvidence)
                  : offerSettlementEvidence
                    ? "Recorded. If the merchant's response carried a settlement transaction " +
                      '(PAYMENT-RESPONSE.transaction), pass it as settlement_tx_hash to ' +
                      'haven_report_settlement_evidence, with payment_header set to the exact header ' +
                      'you retried the merchant with, so Haven can verify and record it. If it did ' +
                      'not, the purchase is already complete and no further Haven tool is needed.'
                    : 'Recorded. The purchase is complete and no longer reads as undelivered; no further ' +
                      'Haven tool is needed.',
            summary: {
              payment_id: report.paymentId,
              status: status?.status ?? 'confirmed',
            },
          }),
          phase: status?.phase ?? null,
        }
      }),
  }
}
