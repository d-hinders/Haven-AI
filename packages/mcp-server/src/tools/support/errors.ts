/**
 * Shared hosted-MCP support — error normalization and the hosted tool error.
 *
 * Extracted VERBATIM from `tools.ts` by #2808 (behavior-preserving move).
 * `HostedToolError` is the one thrown shape every hosted tool refuses
 * through; `normalizeError`/`runTool` are the single failure envelope every
 * handler returns through. Every planned capability slice (#2809–#2812)
 * crosses this boundary, so it lives in shared support — never copied.
 *
 * The payment-window expiry mapping lives here too: it EXISTS to convert raw
 * relay failures into the normalized `payment_window_expired` HostedToolError,
 * and `normalizeError`'s HavenPaymentStateError branch reads the same
 * predicate — one home, no drift.
 *
 * One-direction dependencies: imports only the SDK, zod, and the #2807
 * contract seam (`../contracts.js`). Never imports a capability module.
 */
import { z } from 'zod/v3'
import {
  CheckoutDetailsUnavailableError,
  HavenApiError,
  HavenError,
  HavenPaymentStateError,
  MerchantEgressRefusedError,
  MerchantEgressResponseCapError,
  AgentPaymentFailureCode,
  AgentPaymentNextAction,
  type AgentNextStep,
  type EvidenceReportOutcome,
  type HavenClient,
  type NextStep,
  type CheckoutDetailsRefusalStage,
} from '@haven_ai/sdk'
import { refusalNextStep } from './guidance.js'
import type { PaymentScopeRefusalCode } from '@haven_ai/core'
import type { ToolFailure, ToolPayload } from '../contracts.js'

/** #4470: Haven gave no answer to a read (`GET`); a read changes nothing, so one re-call is safe. */
const NO_ANSWER_READ_OMITTED_REASON =
  'Haven did not answer this read (it timed out, was unreachable, or sent an unreadable body); a read changes nothing, so re-call the same tool with the same arguments once before telling the user'
/** #4470: Haven gave no answer to a write (`POST`); it may have taken effect. */
const NO_ANSWER_WRITE_OMITTED_REASON =
  'Haven did not answer this write (it timed out, was unreachable, or sent an unreadable body), so whether it took effect is unknown; do not re-call it or create a new payment — if it concerned a payment_id, read haven_get_payment_status for it, otherwise tell the user'
/** #4470: the SDK refused an answer it cannot use; the same call gets the same answer. */
const DETERMINISTIC_API_OMITTED_REASON =
  'Haven answered, but with something this client cannot use (the message says what); re-calling it the same way gets the same answer, so tell the user what failed'

export class HostedToolError extends Error {
  readonly code: string
  readonly statusCode?: number
  readonly paymentId?: string
  readonly status?: string
  readonly phase?: string
  /** Derived from `nextStep` (#3102): a refusal names an action only through its typed step. */
  readonly nextAction?: string
  readonly rail?: string
  readonly idempotencyKey?: string | null
  readonly retryWithNewQuote?: boolean
  readonly suggestedTool?: string
  /** #3101 (decision 7): the typed next step a refusal hands the agent, emitted by `normalizeError`. */
  readonly nextStep?: NextStep
  /** #5256: the arguments of `nextStep` whose values are a merchant's example. */
  readonly exampleArguments?: string[]

  constructor(input: {
    code: string
    message: string
    statusCode?: number
    paymentId?: string
    status?: string
    phase?: string
    rail?: string
    idempotencyKey?: string | null
    retryWithNewQuote?: boolean
    suggestedTool?: string
    /** #3102: the typed next step; the only way a refusal names a `next_action`. */
    nextStep?: NextStep
    exampleArguments?: string[]
  }) {
    super(input.message)
    this.name = 'HostedToolError'
    this.code = input.code
    this.statusCode = input.statusCode
    this.paymentId = input.paymentId
    this.status = input.status
    this.phase = input.phase
    this.nextAction = input.nextStep?.next_action
    this.rail = input.rail
    this.idempotencyKey = input.idempotencyKey
    this.retryWithNewQuote = input.retryWithNewQuote
    this.suggestedTool = input.suggestedTool
    this.nextStep = input.nextStep
    this.exampleArguments = input.exampleArguments
  }
}

export async function runTool<T>(fn: () => Promise<T>): Promise<ToolPayload<T>> {
  try {
    return { success: true, data: await fn() }
  } catch (err) {
    return normalizeError(err)
  }
}

export function isX402PaymentWindowExpired(state: {
  rail?: string
  status?: string
  phase?: string
  nextAction?: string
}): boolean {
  return state.rail === 'x402' && (state.status === 'expired' || state.phase === 'expired')
}

export function paymentWindowExpiredError(state: {
  paymentId: string
  status: string
  phase: string
  rail: string
  idempotencyKey?: string | null
}): HostedToolError {
  const idempotencyGuidance = state.idempotencyKey
    ? ` Re-quote with haven_pay_mcp_tool using the same idempotency_key (${state.idempotencyKey}).`
    : ' Re-quote with haven_pay_mcp_tool using the same idempotency_key from the original call.'
  return new HostedToolError({
    code: AgentPaymentFailureCode.PaymentWindowExpired,
    message: `The x402 payment window expired before completion.${idempotencyGuidance}`,
    statusCode: 410,
    paymentId: state.paymentId,
    status: state.status,
    phase: state.phase,
    // #3102: which tool to re-run depends on the flow this helper serves
    // (paid-MCP, catalog, plain HTTP), so the step names none; the
    // idempotency key in the message is the argument that matters.
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.PaymentWindowExpired,
      nextTool: null,
      nextToolOmittedReason:
        're-run the tool you called with the same idempotency_key; which tool depends on the flow (suggested_tool names the MCP one)',
    }),
    rail: state.rail,
    idempotencyKey: state.idempotencyKey,
    retryWithNewQuote: true,
    suggestedTool: 'haven_pay_mcp_tool',
  })
}

export async function paymentWindowExpiredErrorFor(
  haven: HavenClient,
  paymentId: string,
  err: unknown,
): Promise<HostedToolError | null> {
  if (err instanceof HavenPaymentStateError && isX402PaymentWindowExpired(err.state)) {
    return paymentWindowExpiredError(err.state)
  }
  if (!(err instanceof HavenApiError) || err.statusCode !== 410) return null
  try {
    const status = await haven.getPaymentStatus(paymentId)
    if (isX402PaymentWindowExpired(status)) return paymentWindowExpiredError(status)
  } catch {
    // Preserve the original API error if the status lookup cannot confirm this
    // was an x402 funding-window expiry.
  }
  return null
}

/** The `next_tool` family of a NextStep, for the failure envelope (additive, #3101). */
function nextStepWireFields(step: NextStep): Pick<ToolFailure, 'next_tool' | 'next_tool_server' | 'next_tool_name' | 'next_tool_server_role' | 'next_arguments' | 'next_tool_omitted_reason'> {
  return {
    ...(step.next_tool ? { next_tool: step.next_tool } : {}),
    ...(step.next_tool_server ? { next_tool_server: step.next_tool_server } : {}),
    ...(step.next_tool_name ? { next_tool_name: step.next_tool_name } : {}),
    ...(step.next_tool_server_role ? { next_tool_server_role: step.next_tool_server_role } : {}),
    ...(step.next_arguments ? { next_arguments: step.next_arguments } : {}),
    ...(step.next_tool_omitted_reason ? { next_tool_omitted_reason: step.next_tool_omitted_reason } : {}),
  }
}

/** #3102: the typed step for a payment-state refusal, from the per-action default table. */
function stateErrorNextStep(nextAction: string, paymentId: string | undefined): NextStep {
  const action = nextAction as AgentPaymentNextAction
  if (action === AgentPaymentNextAction.CheckStatusLater && paymentId) {
    return refusalNextStep({ nextAction: action, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: paymentId } })
  }
  if (action === AgentPaymentNextAction.SweepStrandedFunds) {
    return refusalNextStep({ nextAction: action, nextTool: 'haven_sweep_delegate', nextArguments: {} })
  }
  if (action === AgentPaymentNextAction.CheckStatusLater) {
    return refusalNextStep({ nextAction: action, nextTool: null, nextToolOmittedReason: 'no payment_id is known for this state, so haven_get_payment_status cannot be named' })
  }
  if (action === AgentPaymentNextAction.RetryOriginalX402Request) {
    return refusalNextStep({ nextAction: action, nextTool: null, nextToolOmittedReason: 'the retry is your own HTTP call with the payment header; haven_resume_x402_payment hands the context back if you lost it' })
  }
  return refusalNextStep({
    nextAction: action,
    nextTool: null,
    nextToolOmittedReason: 'the payment is in a state this tool cannot act on; next_action and message say what can',
  })
}

/**
 * #4061: the backend's `error_code` on the #3925 refusal of an eip3009
 * merchant-settlement report that carried no payment header
 * (`SETTLEMENT_PROOF_HEADER_MISSING_ERROR_CODE` in
 * `packages/backend/src/modules/x402/eip3009-settlement-evidence.ts`), and
 * the hosted code both settlement reports map it to. It is the ONE settlement
 * refusal a repeated report can clear — with `payment_header` — so it is the
 * one arm that names the evidence tool again rather than "do not re-report".
 * Both report tools (s2811's haven_report_x402_outcome, s2812's
 * haven_report_settlement_evidence) branch on the code, never the sentence.
 */
const SETTLEMENT_PROOF_HEADER_MISSING_ERROR_CODE = 'settlement_proof_header_missing'
export const SETTLEMENT_PROOF_HEADER_MISSING_CODE = 'SETTLEMENT_PROOF_HEADER_MISSING'

/** #4061: true when a settlement report was refused for want of the proof header. */
export function isMissingProofHeaderRefusal(outcome: EvidenceReportOutcome | undefined): boolean {
  return outcome?.outcome === 'refused' && outcome.errorCode === SETTLEMENT_PROOF_HEADER_MISSING_ERROR_CODE
}

/** #3416: the backend's `error_code` for a chain this deployment cannot serve a bundler leg on. */
const RAIL_UNAVAILABLE_ERROR_CODE = 'rail_unavailable_for_chain'
const RAIL_UNAVAILABLE_OMITTED_REASON =
  "this Haven deployment cannot serve this chain's payments until its operator provisions it; retrying gets the same answer, so tell the user"

/** #3500: the backend's `error_code` for a payment an open task budget's cap cannot cover. */
const TASK_BUDGET_EXCEEDED_ERROR_CODE = 'task_budget_exceeded'
const TASK_BUDGET_EXCEEDED_OMITTED_REASON =
  "the task budget's cap is spent and is enforced on-chain, so retrying cannot succeed; close it and open a new one, or pay without it, after telling the user"

/**
 * #4468: the ten payment-scope refusals — a payment that names a task budget
 * or a sub-budget the backend cannot use. The codes and their statuses are the
 * shared `@haven_ai/core` artifact (`PAYMENT_SCOPE_REFUSAL_CODES`), the same
 * one the backend's scope resolver answers from, so a member added on either
 * side cannot go unanswered here without a test going red.
 *
 * Every one of them keeps `stop_and_tell_user`. Re-making the payment without
 * `task_budget_id` / `sub_budget_id` draws from the agent's WHOLE budget
 * instead of the scope the caller chose — the silent re-scoping #3378 fixed
 * (`state-direct-recovery.ts`: the handler "dropped it, so the payment was
 * charged to the whole budget"). The agent may never do that on its own, so
 * each reason that mentions paying without the id ends "after telling the
 * user", and none of them names a tool: the remedy is a decision the user
 * makes, not a call the agent can make for them.
 *
 * The reasons follow what each code means in PRODUCTION, which differs in
 * places from what the names suggest:
 * - `task_budget_parent_mismatch` comes only from the resolver's parent
 *   lookup by the row's OWN `parent_delegation_hash`; the parent is not
 *   active or is outside its window, so there is no "right id" to offer.
 * - `task_budget_not_open` covers `pending` too — the agent's own unsigned
 *   row, whose remedy is to sign and submit it, not to open a new one. The
 *   body cannot tell pending from closed or expired; `haven_get_task_budget`
 *   can, so the reason names that read.
 * - The sub-budget codes are about a grant the ISSUER holds, not the paying
 *   agent.
 */
const PAYMENT_SCOPE_REFUSAL_ANSWERS: Record<PaymentScopeRefusalCode, { code: string; reason: string }> = {
  task_budget_not_found: {
    code: 'TASK_BUDGET_NOT_FOUND',
    reason:
      'no task budget with this id belongs to this agent, so the payment was refused before anything moved; check the id with haven_get_task_budget, and pay without it only after telling the user',
  },
  task_budget_not_open: {
    code: 'TASK_BUDGET_NOT_OPEN',
    reason:
      'the task budget is not open — a pending one is your own unsigned row (sign it and submit it with haven_submit), while a closed or expired one needs a new task budget, opened after telling the user; haven_get_task_budget says which, and paying without it is allowed only after telling the user',
  },
  task_budget_token_mismatch: {
    code: 'TASK_BUDGET_TOKEN_MISMATCH',
    reason:
      "the payment's token differs from the token the task budget was opened for, so it cannot be charged to it; pay in the task budget's token, or pay without it only after telling the user",
  },
  task_budget_recipient_mismatch: {
    code: 'TASK_BUDGET_RECIPIENT_MISMATCH',
    reason:
      'the payment recipient differs from the recipient pinned on the task budget, so it cannot be charged to it; pay the pinned recipient, or pay without it only after telling the user',
  },
  task_budget_parent_mismatch: {
    code: 'TASK_BUDGET_PARENT_MISMATCH',
    reason:
      'the budget delegation this task budget was carved from is not active or is outside its window, so the task budget cannot authorize a payment and there is no other id to offer; the wallet owner has to restore that delegation, and paying without the task budget is allowed only after telling the user',
  },
  sub_budget_not_found: {
    code: 'SUB_BUDGET_NOT_FOUND',
    reason:
      "no sub-budget with this id belongs to this agent, so the payment was refused before anything moved; the grant is the issuer's — ask the issuer for the right id, and pay without it only after telling the user",
  },
  sub_budget_not_open: {
    code: 'SUB_BUDGET_NOT_OPEN',
    reason:
      "the sub-budget is not open (closed, closing, pending or expired), so it cannot authorize a payment; the grant is the issuer's, not yours — ask the issuer to open it, and pay without it only after telling the user",
  },
  sub_budget_token_mismatch: {
    code: 'SUB_BUDGET_TOKEN_MISMATCH',
    reason:
      "the payment's token differs from the token the sub-budget was granted for, so it cannot be charged to it; pay in the granted token, or pay without it only after telling the user",
  },
  sub_budget_recipient_mismatch: {
    code: 'SUB_BUDGET_RECIPIENT_MISMATCH',
    reason:
      'the payment recipient differs from the recipient pinned on the sub-budget, so it cannot be charged to it; pay the pinned recipient, or pay without it only after telling the user',
  },
  sub_budget_parent_mismatch: {
    code: 'SUB_BUDGET_PARENT_MISMATCH',
    reason:
      "the sub-budget's chain is broken — its parent-child link is closed, or it was not carved from the budget delegation selected for this payment; the grant is the issuer's, so ask the issuer to re-grant it, and pay without it only after telling the user",
  },
}

/**
 * #4468: the answer for a payment-scope refusal code, or `undefined` for any
 * other `error_code`. The cast is the lookup's whole job: the table is keyed by
 * the shared union, and the body's `error_code` is an arbitrary string.
 *
 * The `Object.hasOwn` guard is load-bearing, not defensive noise: the cast
 * inherits `Object.prototype`, so a body carrying `error_code: "constructor"`
 * (or `toString`, `valueOf`, `hasOwnProperty`, `__proto__`) would otherwise
 * return a truthy non-answer and the branch would emit a failure with
 * `code: undefined` — breaking `ToolFailure.code: string` and the typed-code
 * contract this whole change exists to uphold.
 */
function paymentScopeRefusalAnswer(errorCode: string | undefined): { code: string; reason: string } | undefined {
  if (!errorCode) return undefined
  if (!Object.hasOwn(PAYMENT_SCOPE_REFUSAL_ANSWERS, errorCode)) return undefined
  return (PAYMENT_SCOPE_REFUSAL_ANSWERS as Record<string, { code: string; reason: string } | undefined>)[errorCode]
}

/**
 * #4468 sibling: the backend's `error_code` when a NEW task budget's cap
 * exceeds what the parent budget has left unreserved
 * (`packages/backend/src/routes/task-budgets.ts`). It reaches the generic 4xx
 * branch from `haven_open_task_budget`, which drops the three atomic figures
 * the backend sends. Nothing was opened, so this is a stop — the agent must
 * not shrink the cap on its own.
 */
const TASK_BUDGET_EXCEEDS_REMAINING_ERROR_CODE = 'task_budget_exceeds_remaining'
const TASK_BUDGET_EXCEEDS_REMAINING_OMITTED_REASON =
  "the requested cap exceeds the parent budget's remaining, unreserved amount, so no task budget was opened; open a smaller one, or close the open task budgets that reserve it, after telling the user"

/** #3564 (the #3494 mapping follow-through): the backend's `error_code` for a submit whose receipt was never confirmed. */
const SUBMISSION_OUTCOME_UNKNOWN_ERROR_CODE = 'submission_outcome_unknown'
const SUBMISSION_OUTCOME_UNKNOWN_OMITTED_REASON =
  'the payment was submitted but its on-chain outcome is not known yet, and no payment id is available to poll; do not create a new payment for this — tell the user, who can check the account\'s activity or the userOpHash before paying again'

/**
 * #5035: the backend's typed `error_code` for a delegate sweep that was
 * broadcast but whose outcome is not confirmed yet. The body carries the hash.
 * A sweep has no `payment_id`, so `haven_get_payment_status` cannot check it —
 * the call that reads the current state is `haven_sweep_delegate` itself:
 * called with no arguments it answers the in-flight sweep's state, and
 * re-submitting the SAME authorization and signature answers it too. Never a
 * new prepare (the backend refuses to mint a second authorization while one is
 * in flight) and never a second payment.
 */
const SWEEP_OUTCOME_UNKNOWN_ERROR_CODE = 'sweep_outcome_unknown'
const SWEEP_OUTCOME_UNKNOWN_OMITTED_REASON =
  'the sweep was broadcast but its outcome is not confirmed yet; do not prepare a new sweep — call haven_sweep_delegate again (no arguments) to read its current state, or re-submit the SAME authorization and signature; it answers swept once the authorization is used on-chain, or expired once it can no longer be used'

/**
 * #4826: the backend's `error_code` for an x402 authorize replay whose
 * idempotency key already belongs to a `submitted` payment — the agent
 * settled and the outcome is not booked yet. The row is in flight, so the
 * answer is a status READ, never a retry and never a second authorize. The
 * body always carries `payment_id`; the branch below requires it, because
 * `check_status_later`'s default tool cannot be called without one.
 */
const PAYMENT_ALREADY_SUBMITTED_ERROR_CODE = 'payment_already_submitted'

/** #3504: the backend's `error_code` for a payment the delegation's period budget cannot cover. */
const DELEGATION_BUDGET_EXCEEDED_ERROR_CODE = 'delegation_budget_exceeded'
const DELEGATION_BUDGET_EXCEEDED_OMITTED_REASON =
  "the agent's period budget is spent and is enforced on-chain, so retrying cannot succeed; the wallet owner can raise the budget in Haven or wait for the period to reset; tell the user the remaining and shortfall figures on this failure"

/**
 * #4458: the backend's `error_code` for an agent whose only budget for the
 * token has ENDED. The same taxonomy step as the over-budget refusal
 * (`fund_account_or_raise_allowance` — the taxonomy has no renewal action),
 * but the remedy is the owner setting a NEW budget: waiting for a period to
 * reset cannot help, so the reason must never say it. Exported because the
 * catalog prepare preflight throws its own typed refusal for the same
 * condition and must use the same words.
 */
const DELEGATION_EXPIRED_ERROR_CODE = 'delegation_expired'
export const DELEGATION_EXPIRED_OMITTED_REASON =
  "the agent's budget for this token has ENDED and is enforced on-chain, so retrying cannot succeed and waiting will not help; ask the owner to set a new one in Haven; tell the user the end date on this failure"

/**
 * #3494: the backend's `error_code` when the delegate account rejected the
 * UserOperation signature during on-chain validation (`POST
 * /payments/:id/sign`, ERC-4337 `AA24 signature error` — the ONE AA2x code
 * this backend attributes to the signer; see `ACCOUNT_VALIDATION_FAILED`
 * below for the rest of the family). The intent is already `failed`; this
 * payment_id has nothing left to resubmit — a NEW payment, signed by a
 * corrected signer, is the only path.
 */
const SIGNATURE_REJECTED_ERROR_CODE = 'signature_rejected'
const SIGNATURE_REJECTED_OMITTED_REASON =
  'the account rejected this signature during on-chain validation; retrying this payment_id cannot succeed — update the signer, then create a NEW payment, after telling the user'

/**
 * #3494 review round 1 (S1): every OTHER ERC-4337 AA2x validation failure —
 * a real `validateUserOp` rejection, but NOT evidence the signature itself
 * is wrong (AA24 alone is `signature_rejected` above). Deliberately never
 * names the signer: the remedy is a new payment, not a signer update.
 */
const ACCOUNT_VALIDATION_FAILED_ERROR_CODE = 'account_validation_failed'
const ACCOUNT_VALIDATION_FAILED_OMITTED_REASON =
  'the account rejected this payment during on-chain validation (not a signature cause); retrying this payment_id cannot succeed — create a new payment, after telling the user'

/**
 * #3494: the backend's `error_code` for every other `POST /payments/:id/sign`
 * on-chain/bundler failure — the one case this route cannot classify as a
 * signature, account-validation or budget cause, INCLUDING a
 * `SubmittedUserOpFailedError` whose `reverted` flag is `true` (round 2,
 * N3): the op executed and reverted is a KNOWN, confirmed outcome (the execution call reverts, so no token transfer and no delegation spend; only the EntryPoint nonce and the paymaster's sponsored gas are consumed), unlike
 * `SUBMISSION_OUTCOME_UNKNOWN` below. Still a failed intent, so still
 * stop-and-tell, never the generic 5xx "retry once" below (there is no live
 * state left on this payment_id for a retry to find).
 */
const ONCHAIN_EXECUTION_FAILED_ERROR_CODE = 'onchain_execution_failed'
const ONCHAIN_EXECUTION_FAILED_OMITTED_REASON =
  'this payment_id already failed on-chain and cannot be retried; tell the user what the message says, and create a new payment if they still want to pay'

/**
 * #3609: the backend's `error_code` when a delegation-rail PREPARE simulation
 * REVERTED (`POST /payments`, the x402 EIP-3009 funding leg) — a caveat
 * enforcer or any other on-chain revert. Deterministic: the same payment
 * reverts again on every retry, so this is stop-and-tell, never the generic
 * 5xx "retry once" below. Its sibling `prepare_failed` (not a revert — a
 * bundler, RPC or transport failure) deliberately has NO branch here: it is
 * the transient case the generic 5xx step was written for.
 */
const PREPARE_REVERTED_ERROR_CODE = 'prepare_reverted'
const PREPARE_REVERTED_OMITTED_REASON =
  'the payment reverted during on-chain simulation (see revert_reason); nothing was signed or moved and retrying the same payment reverts again — tell the user the reason; a budget, recipient or expiry caveat is changed by the wallet owner in Haven'

/**
 * #3731: the backend's `revert_cause` when the revert was the token's own
 * insufficient-balance error — the wallet is SHORT. The funding-specific
 * step: the account needs funds before this payment can be attempted, and
 * the revert already proves the shortfall, so no tool call adds anything
 * (the body carries no token or amount to build a check from). The ledger
 * still books `onchain_revert` — this only names the real remedy.
 */
const INSUFFICIENT_BALANCE_REVERT_CAUSE = 'insufficient_balance'
const PREPARE_REVERTED_FUNDING_OMITTED_REASON =
  'the account does not hold enough of the token to fund this payment; the revert already proves the shortfall and the body carries no token or amount to check with — tell the user the account needs funds, and the payment can be re-made once it is funded'

/**
 * #4828: the backend's typed `error_code` on a sponsorship-budget 429 — the
 * relayer's per-identity window cap (`hybrid_deploy` for an account deploy,
 * `sweep` for a sweep). One value for both bodies, so the mapper never
 * matches on English. A slot frees when the oldest counted operation ages
 * out, so this is a stop that names the window, not a retry.
 */
const RELAYER_BUDGET_EXCEEDED_ERROR_CODE = 'relayer_budget_exceeded'
const RELAYER_BUDGET_EXCEEDED_OMITTED_REASON =
  'the relayer sponsorship budget for this operation is exhausted; a slot frees when the oldest counted operation ages out (up to 24 hours for an account deploy, up to 60 minutes for a sweep), so tell the user the window and do not re-call it now'

/**
 * #4828: a 429 is a rate limit, not a refusal as made. The limiter may be
 * Haven (the plugin's per-route limit, the hourly x402 cap, the catalog
 * submission queue) or the merchant (a 429 on the unpaid MCP probe, which
 * reaches this branch as a status-only `HavenApiError`), so the reason names
 * neither: it says the upstream call was rate-limited and tells the agent to
 * wait, then re-call once. `retry_after_seconds` rides the result when the
 * body carries it (the hourly x402 cap does).
 */
const RATE_LIMITED_OMITTED_REASON =
  'the upstream call was rate-limited; wait (retry_after_seconds when the answer carries it), then re-call the same tool with the same arguments (and the same idempotency_key where the tool has one) once before telling the user'

/**
 * #3747: the structured hosted refusal for a merchant-egress policy refusal
 * that happened BEFORE anything was sent — the quote/prepare seams run the
 * policy pre-intent, so the sentence can say nothing was funded or signed
 * with certainty.
 */
/**
 * #3774: which argument carried the refused URL, so the refusal names
 * something the calling tool actually takes — `url` (the plain-HTTP x402
 * tools), `merchant_url` (the MCP-tool purchase and settle tools), or a
 * catalog entry (the catalog tools take only `catalog_id`, so there is no URL
 * argument to correct; the remedy is another entry).
 */
export type EgressRefusalTarget = 'url' | 'merchant_url' | 'catalog'

const EGRESS_REMEDY: Record<
  EgressRefusalTarget,
  { nextAction: AgentNextStep['next_action']; nextTool: null; nextToolOmittedReason: string }
> = {
  url: {
    nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
    nextTool: null,
    nextToolOmittedReason:
      're-call with the merchant’s public https URL as url (no IP literals, no localhost or internal names); nothing was funded or signed',
  },
  merchant_url: {
    nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
    nextTool: null,
    nextToolOmittedReason:
      're-call with the merchant’s public https URL as merchant_url (no IP literals, no localhost or internal names); nothing was funded or signed',
  },
  catalog: {
    nextAction: AgentPaymentNextAction.StopAndTellUser,
    nextTool: null,
    nextToolOmittedReason:
      'this catalog entry’s merchant URL is refused by the hosted egress policy, and no argument here can change it; pick another catalog entry. Nothing was funded or signed',
  },
}

export function egressRefusalBeforeIntent(err: unknown, target: EgressRefusalTarget): HostedToolError {
  const refused = err instanceof MerchantEgressRefusedError
    ? err
    : new MerchantEgressRefusedError(String(err instanceof Error ? err.message : err), '', 'url_not_allowed', true)
  return new HostedToolError({
    code: 'MERCHANT_EGRESS_REFUSED',
    message: `${refused.message} Nothing was funded or signed.`,
    statusCode: 400,
    nextStep: refusalNextStep(EGRESS_REMEDY[target]),
  })
}

/**
 * #3747: the structured refusal for egress refusals raised at the transport —
 * the fallback envelope for every quote-path refusal (a refused initial URL,
 * a refused redirect hop, a body over the while-reading cap). Delivery-time
 * refusals are mapped earlier, in paid-mcp-completion, where the payment id
 * and the verify-then-sweep state are known.
 */
function normalizeMerchantEgressError(
  err: MerchantEgressRefusedError | MerchantEgressResponseCapError,
): ToolFailure {
  const code = err instanceof MerchantEgressResponseCapError
    ? 'MERCHANT_EGRESS_RESPONSE_CAP'
    : 'MERCHANT_EGRESS_REFUSED'
  const omittedReason = err instanceof MerchantEgressResponseCapError
    ? 'the merchant’s response exceeded the hosted response-size cap while it was being read and the read was aborted; re-quote the resource, and tell the user if it persists'
    : err.beforeRequest
      ? 'the hosted egress policy refuses this merchant URL: re-call with a public https merchant URL (no IP literals, no localhost or internal names); nothing was sent'
      : 'the hosted egress policy refused a redirect mid-flight; nothing further was sent to the refused target — if a payment was in flight, check haven_get_payment_status before anything else'
  const step = err instanceof MerchantEgressResponseCapError || !err.beforeRequest
    ? refusalNextStep({
        nextAction: AgentPaymentNextAction.StopAndTellUser,
        nextTool: null,
        nextToolOmittedReason: omittedReason,
      })
    : refusalNextStep({
        nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
        nextTool: null,
        nextToolOmittedReason: omittedReason,
      })
  return {
    success: false,
    code,
    message: err.message,
    statusCode: 400,
    next_action: step.next_action,
    ...nextStepWireFields(step),
  }
}

/** #4872: why no tool follows a checkout-details refusal (the local runtime's reason, verbatim). */
export const CHECKOUT_DETAILS_OMITTED_REASON =
  'the merchant needs a checkout detail only the owner can share: tell the user to save it in business details and turn on checkout-details sharing for this agent, then retry'

/**
 * #4872: the reason per stage. Only `before_payment` may say "retry the same
 * tool": nothing was spent. A FUNDED refusal must never send the agent back to
 * haven_settle_mcp_tool (it would relay funding again); an UNSENT erc7710
 * settlement child is consumed, so only a new purchase works. A
 * STATE_UNKNOWN refusal sends the agent to the status read first: an earlier
 * settle may already have moved the payment.
 */
const CHECKOUT_DETAILS_STAGE_REASON: Record<CheckoutDetailsRefusalStage, string> = {
  before_payment: CHECKOUT_DETAILS_OMITTED_REASON,
  funded:
    'the payment is funded but was not delivered: once the owner has saved the field and turned sharing on, call haven_complete_mcp_tool with this payment_id and payment_header; if they will not, check haven_get_payment_status first, then haven_sweep_delegate',
  unsent:
    'the settlement was never sent to the merchant, so nothing was redeemed: once the owner has saved the field and turned sharing on, start a new purchase with the pay tool you used (haven_pay_mcp_tool, haven_prepare_catalog_purchase or haven_pay_x402_quote); do not settle or submit this payment again',
  state_unknown:
    "Haven could not read this payment's state, so an earlier settle or submit may already have funded or settled it: call haven_get_payment_status with this payment_id first: if it is still awaiting a signature, call the same tool again (haven_settle_mcp_tool or haven_submit) once the owner has fixed sharing; if it shows funded or settled, do not pay again",
}
const CHECKOUT_DETAILS_STAGE_PHASE: Record<CheckoutDetailsRefusalStage, string> = {
  before_payment: 'not_started',
  funded: 'funded_but_unsettled',
  unsent: 'not_delivered',
  state_unknown: 'unknown',
}

export function normalizeError(err: unknown): ToolFailure {
  // #4872: a merchant requires a checkout detail this agent cannot share.
  // The hosted pay tools throw it BEFORE any intent is created, and the
  // settle leg and the plain-HTTP haven_submit before anything is spent or
  // sent. Field names, never values.
  if (err instanceof CheckoutDetailsUnavailableError) {
    return {
      success: false,
      code: AgentPaymentFailureCode.CheckoutDetailsUnavailable,
      message: err.message,
      statusCode: err.statusCode,
      ...(err.paymentId ? { paymentId: err.paymentId } : {}),
      phase: CHECKOUT_DETAILS_STAGE_PHASE[err.stage],
      missing_fields: err.missingFields,
      reason: err.reason,
      next_action: AgentPaymentNextAction.StopAndTellUser,
      ...nextStepWireFields(
        refusalNextStep({
          nextAction: AgentPaymentNextAction.StopAndTellUser,
          nextTool: null,
          nextToolOmittedReason: CHECKOUT_DETAILS_STAGE_REASON[err.stage],
        }),
      ),
    }
  }
  if (err instanceof HostedToolError) {
    return {
      success: false,
      code: err.code,
      message: err.message,
      suggested_tool: err.suggestedTool,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      status: err.status,
      phase: err.phase,
      next_action: err.nextAction,
      rail: err.rail,
      idempotency_key: err.idempotencyKey,
      retry_with_new_quote: err.retryWithNewQuote,
      // #3101: the typed next step rides on refusals exactly as on successes.
      ...(err.nextStep ? nextStepWireFields(err.nextStep) : {}),
      ...(err.exampleArguments ? { example_arguments: err.exampleArguments } : {}),
    }
  }
  if (err instanceof z.ZodError) {
    return {
      success: false,
      code: 'INVALID_INPUT',
      message: err.errors.map((e) => `${e.path.join('.') || '(root)'}: ${e.message}`).join('; '),
      statusCode: 400,
    }
  }
  if (err instanceof HavenPaymentStateError) {
    if (isX402PaymentWindowExpired(err.state)) {
      return normalizeError(paymentWindowExpiredError(err.state))
    }
    return {
      success: false,
      code: err.code,
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      status: err.status,
      phase: err.phase,
      next_action: err.nextAction,
      rail: err.state.rail,
      idempotency_key: err.state.idempotencyKey,
      // #3102: the SDK's state error names an action the backend chose; the
      // step follows decision 9's default table (check_status_later → the
      // status read, sweep_stranded_funds → the sweep) and says why none
      // follows otherwise — so no hosted refusal carries a bare next_action.
      ...nextStepWireFields(stateErrorNextStep(err.nextAction, err.paymentId)),
    }
  }
  // #3416: the backend's typed "this deployment has no bundler credential for
  // this chain" refusal. It is a 5xx (503), but it is NOT transient: retrying
  // gets the same answer until an operator provisions the chain. So it must
  // not fall into the 5xx branch below, which tells the agent to retry once.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === RAIL_UNAVAILABLE_ERROR_CODE
  ) {
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: RAIL_UNAVAILABLE_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'RAIL_UNAVAILABLE_FOR_CHAIN',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #3500: a payment the task budget's cap cannot cover. A 403 would already
  // say stop, but under the generic API_ERROR code; the agent needs to know
  // it is the TASK BUDGET that is spent (so it can close it and open a new
  // one), not the agent's budget, and never to retry.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === TASK_BUDGET_EXCEEDED_ERROR_CODE
  ) {
    const body = err.body as { task_budget_id?: string; remaining_atomic?: string | null }
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: TASK_BUDGET_EXCEEDED_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'TASK_BUDGET_EXCEEDED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      ...(body.task_budget_id ? { task_budget_id: body.task_budget_id } : {}),
      ...(body.remaining_atomic !== undefined ? { remaining_atomic: body.remaining_atomic } : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #4468: the ten payment-scope refusals — a payment naming a task budget or
  // a sub-budget the backend cannot use. Before this branch every one of them
  // fell into the generic 4xx `API_ERROR` stop below, so the backend's typed
  // reason survived only as English in `message` and the agent could not tell
  // a wrong id from a spent cap. The answer table is keyed by the shared
  // `@haven_ai/core` union, so a member added on either side cannot go
  // unanswered here without a test going red.
  //
  // No status guard, by decision: `error_code` is the discriminator the
  // backend sends on both payment routes, and the status table is the
  // backend's own (`PAYMENT_SCOPE_REFUSAL_STATUS`). Re-checking it here would
  // duplicate that table across packages and silently degrade a refusal to
  // `API_ERROR` if the backend ever moved a status — the guidance is the same
  // whichever status carried the code.
  if (err instanceof HavenApiError) {
    const errorCode = (err.body as { error_code?: string } | undefined)?.error_code
    const answer = paymentScopeRefusalAnswer(errorCode)
    if (answer) {
      const step = refusalNextStep({
        nextAction: AgentPaymentNextAction.StopAndTellUser,
        nextTool: null,
        nextToolOmittedReason: answer.reason,
      })
      return {
        success: false,
        code: answer.code,
        message: err.message,
        statusCode: err.statusCode,
        paymentId: err.paymentId,
        error_code: errorCode,
        next_action: step.next_action,
        ...nextStepWireFields(step),
      }
    }
  }
  // #4468 sibling: a NEW task budget whose cap exceeds the parent budget's
  // remaining, unreserved amount. The backend sends the three atomic figures;
  // the generic 4xx branch dropped them, leaving the agent unable to say how
  // much smaller the cap has to be. Nothing was opened, so this is a stop.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === TASK_BUDGET_EXCEEDS_REMAINING_ERROR_CODE
  ) {
    const body = err.body as {
      remaining_atomic?: string | null
      reserved_atomic?: string | null
      requested_atomic?: string | null
    }
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: TASK_BUDGET_EXCEEDS_REMAINING_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'TASK_BUDGET_EXCEEDS_REMAINING',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      error_code: TASK_BUDGET_EXCEEDS_REMAINING_ERROR_CODE,
      ...(body.remaining_atomic !== undefined ? { remaining_atomic: body.remaining_atomic } : {}),
      ...(body.reserved_atomic !== undefined ? { reserved_atomic: body.reserved_atomic } : {}),
      ...(body.requested_atomic !== undefined ? { requested_atomic: body.requested_atomic } : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #3504: a payment the delegation's period budget cannot cover. The same
  // condition already reached the agent as the catalog path's typed
  // DELEGATION_BUDGET_EXCEEDED refusal (catalog-purchase.ts step 6); every
  // other tool relayed the backend's typed 403 as the generic 4xx API_ERROR
  // below, dropping the backend's own next_action and the remaining/shortfall
  // figures. The backend's body carries the taxonomy field for field on every
  // path that answers it (delegation-authorize.ts both schemes, mpp
  // budget-precheck, the direct POST /payments pre-check), so this branch
  // relays the decision: the body's fund_account_or_raise_allowance step with
  // a reason naming the remedy, and the atomic figures the agent reports.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === DELEGATION_BUDGET_EXCEEDED_ERROR_CODE
  ) {
    const body = err.body as {
      remaining_atomic?: string | null
      shortfall_atomic?: string | null
      phase?: string
      rail?: string
    }
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.FundAccountOrRaiseAllowance,
      nextTool: null,
      nextToolOmittedReason: DELEGATION_BUDGET_EXCEEDED_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'DELEGATION_BUDGET_EXCEEDED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      ...(body.remaining_atomic !== undefined ? { remaining_atomic: body.remaining_atomic } : {}),
      ...(body.shortfall_atomic !== undefined ? { shortfall_atomic: body.shortfall_atomic } : {}),
      ...(body.phase !== undefined ? { phase: body.phase } : {}),
      ...(body.rail !== undefined ? { rail: body.rail } : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #4458: the same 403 family, one reason further — the agent's only budget
  // for the token has ENDED. The backend's next_action is the same
  // fund_account_or_raise_allowance (the taxonomy has no renewal action), but
  // the remedy is the owner setting a NEW budget: "wait for the period to
  // reset" is the over-budget remedy and is false here, so this branch has
  // its own code and its own omitted reason.
  if (
    err instanceof HavenApiError &&
    err.statusCode === 403 &&
    (err.body as { error_code?: string } | undefined)?.error_code === DELEGATION_EXPIRED_ERROR_CODE
  ) {
    const body = err.body as {
      budget_ended_at?: string | null
      phase?: string
      rail?: string
    }
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.FundAccountOrRaiseAllowance,
      nextTool: null,
      nextToolOmittedReason: DELEGATION_EXPIRED_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'DELEGATION_EXPIRED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      ...(body.budget_ended_at !== undefined && body.budget_ended_at !== null
        ? { budget_ended_at: body.budget_ended_at }
        : {}),
      ...(body.phase !== undefined ? { phase: body.phase } : {}),
      ...(body.rail !== undefined ? { rail: body.rail } : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #3564 (the #3494 mapping follow-through): `POST /payments/:id/sign`'s
  // receipt-unconfirmed case is NO longer a transient 5xx and the backend no
  // longer books it `failed` — the intent row stays outcome-pending
  // (`submitted`, userOpHash recorded) and the submission reconciler resolves
  // it from the chain. Unlike #3494's world, `haven_get_payment_status` IS
  // truthful here, so with the body's payment_id the step names that read
  // (the id comes from the body — the SDK builds these errors without a
  // paymentId arg). What did NOT change: "create a new payment" is still the
  // wrong instruction — the submitted UserOp may have landed — so the step
  // never says retry, and without a payment id to poll (older backend or an
  // unparseable body) the answer is stop_and_tell_user with the user checking
  // the account's activity or the UserOperation hash, never a new payment.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === SUBMISSION_OUTCOME_UNKNOWN_ERROR_CODE
  ) {
    const body = err.body as { error_code?: string; payment_id?: string }
    const step =
      body.payment_id
        ? refusalNextStep({
            nextAction: AgentPaymentNextAction.CheckStatusLater,
            nextTool: 'haven_get_payment_status',
            nextArguments: { payment_id: body.payment_id },
          })
        : refusalNextStep({
            // Not check_status_later here: that action's default table names
            // haven_get_payment_status, which cannot be called without a
            // payment id. Stop, say why no new payment may be created, and
            // let the user check the account's activity or the UserOperation
            // hash.
            nextAction: AgentPaymentNextAction.StopAndTellUser,
            nextTool: null,
            nextToolOmittedReason: SUBMISSION_OUTCOME_UNKNOWN_OMITTED_REASON,
          })
    return {
      success: false,
      code: 'SUBMISSION_OUTCOME_UNKNOWN',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId ?? body.payment_id,
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #5035: a delegate sweep that was broadcast but whose outcome is not
  // confirmed yet. The body carries the hash. A sweep has no payment_id, so the
  // status read is the sweep tool itself — called with no arguments it answers
  // the in-flight sweep's state. Never a new prepare, never a second payment.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === SWEEP_OUTCOME_UNKNOWN_ERROR_CODE
  ) {
    const body = err.body as { error_code?: string; tx_hash?: string }
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.CheckStatusLater,
      nextTool: 'haven_sweep_delegate',
      nextArguments: {},
    })
    return {
      success: false,
      code: 'SWEEP_OUTCOME_UNKNOWN',
      message: err.message,
      statusCode: err.statusCode,
      ...(typeof body.tx_hash === 'string' ? { tx_hash: body.tx_hash } : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  // #4826: an x402 authorize replay whose key belongs to a `submitted`
  // payment. The payment is in flight — the agent settled and the outcome is
  // not booked yet — so the ONLY follow-up is reading its status. Never a
  // retry (a second authorize cannot succeed: the key is taken) and never a
  // new payment. The body always carries `payment_id`; a body without one
  // falls through to the generic 4xx branch below, which also never retries.
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === PAYMENT_ALREADY_SUBMITTED_ERROR_CODE &&
    typeof (err.body as { payment_id?: unknown }).payment_id === 'string'
  ) {
    const body = err.body as { error_code?: string; payment_id: string }
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.CheckStatusLater,
      nextTool: 'haven_get_payment_status',
      nextArguments: { payment_id: body.payment_id },
    })
    return {
      success: false,
      code: 'PAYMENT_ALREADY_SUBMITTED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId ?? body.payment_id,
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === ACCOUNT_VALIDATION_FAILED_ERROR_CODE
  ) {
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: ACCOUNT_VALIDATION_FAILED_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'ACCOUNT_VALIDATION_FAILED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === SIGNATURE_REJECTED_ERROR_CODE
  ) {
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: SIGNATURE_REJECTED_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'SIGNATURE_REJECTED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === PREPARE_REVERTED_ERROR_CODE
  ) {
    const body = err.body as { revert_reason?: string | null; refusal_reason?: string; revert_cause?: string }
    // #3731: an insufficient-balance revert names the REAL remedy — fund the
    // account (fund_account_or_raise_allowance, already the enum's value for
    // the shortfalls the backend refuses before prepare) — instead of the
    // caveat text, which pointed at the wrong fix. No tool is named: the
    // body carries no token or amount to build a check from, and the revert
    // already proves the shortfall. Without `revert_cause`, today's caveat
    // text stays.
    const step =
      body.revert_cause === INSUFFICIENT_BALANCE_REVERT_CAUSE
        ? refusalNextStep({
            nextAction: AgentPaymentNextAction.FundAccountOrRaiseAllowance,
            nextTool: null,
            nextToolOmittedReason: PREPARE_REVERTED_FUNDING_OMITTED_REASON,
          })
        : refusalNextStep({
            nextAction: AgentPaymentNextAction.StopAndTellUser,
            nextTool: null,
            nextToolOmittedReason: PREPARE_REVERTED_OMITTED_REASON,
          })
    return {
      success: false,
      code: 'PREPARE_REVERTED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      ...(body.revert_reason !== undefined ? { revert_reason: body.revert_reason } : {}),
      ...(body.refusal_reason !== undefined ? { refusal_reason: body.refusal_reason } : {}),
      ...(body.revert_cause !== undefined ? { revert_cause: body.revert_cause } : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  if (
    err instanceof HavenApiError &&
    (err.body as { error_code?: string } | undefined)?.error_code === ONCHAIN_EXECUTION_FAILED_ERROR_CODE
  ) {
    const step = refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason: ONCHAIN_EXECUTION_FAILED_OMITTED_REASON,
    })
    return {
      success: false,
      code: 'ONCHAIN_EXECUTION_FAILED',
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  if (err instanceof HavenApiError) {
    // #3214: the #3102 rule — no hosted refusal carries a bare next_action —
    // also covers the generic branches. No tool is named because
    // normalizeError sees every tool's errors (the message and the agent's own
    // last call say which), and the idempotency key, where the tool has one,
    // must not change.
    //
    // #4470: the step is decided by the cause first and the status second.
    // - `no_answer` (the SDK transport's own 408 timeout and status 0 — a
    //   `fetch` that threw or a body that was not JSON) is no refusal: a read
    //   is re-called once, a write's outcome is unknown, so it is never
    //   re-called. A handler that knows the payment id answers the write with
    //   the status read first (`noAnswerOnSubmitErrorFor`).
    // - `deterministic` (an SDK refusal of an answer it cannot use) is the
    //   same answer on every retry, whatever its status.
    // - Otherwise the status: a 5xx is usually transient — the live 500 that
    //   filed #3214 re-ran the same quote with the same arguments and
    //   succeeded — and a 4xx is the call refused as made.
    // - #4828: a 429 is neither. It is a rate limit, so it takes the
    //   transient step (wait, then re-call once) whatever the limiter; the
    //   sponsorship budget is the one 429 that is a stop, and it is typed by
    //   `error_code` rather than by English.
    const cause = err.failureCause
    const body = err.body as { error_code?: string; retry_after_seconds?: unknown } | undefined
    const step =
      cause?.kind === 'no_answer'
        ? cause.method === 'GET'
          ? refusalNextStep({
              nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
              nextTool: null,
              nextToolOmittedReason: NO_ANSWER_READ_OMITTED_REASON,
            })
          : refusalNextStep({
              nextAction: AgentPaymentNextAction.StopAndTellUser,
              nextTool: null,
              nextToolOmittedReason: NO_ANSWER_WRITE_OMITTED_REASON,
            })
        : cause?.kind === 'deterministic'
          ? refusalNextStep({
              nextAction: AgentPaymentNextAction.StopAndTellUser,
              nextTool: null,
              nextToolOmittedReason: DETERMINISTIC_API_OMITTED_REASON,
            })
          : body?.error_code === RELAYER_BUDGET_EXCEEDED_ERROR_CODE
            ? refusalNextStep({
                nextAction: AgentPaymentNextAction.StopAndTellUser,
                nextTool: null,
                nextToolOmittedReason: RELAYER_BUDGET_EXCEEDED_OMITTED_REASON,
              })
            : err.statusCode === 429
              ? refusalNextStep({
                  nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
                  nextTool: null,
                  nextToolOmittedReason: RATE_LIMITED_OMITTED_REASON,
                })
              : err.statusCode !== undefined && err.statusCode < 500
                ? refusalNextStep({
                    nextAction: AgentPaymentNextAction.StopAndTellUser,
                    nextTool: null,
                    nextToolOmittedReason:
                      'the upstream call was refused as made (4xx); re-calling it the same way cannot succeed, so tell the user what failed',
                  })
                : refusalNextStep({
                    nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
                    nextTool: null,
                    nextToolOmittedReason:
                      'the upstream call failed transiently; re-call the same tool with the same arguments (and the same idempotency_key where the tool has one) once before telling the user',
                  })
    return {
      success: false,
      code: err.code,
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      // #4828: the wait the limiter stated, when the body carries one. Additive
      // and only present when the body has a finite number.
      ...(typeof body?.retry_after_seconds === 'number' && Number.isFinite(body.retry_after_seconds)
        ? { retry_after_seconds: body.retry_after_seconds }
        : {}),
      next_action: step.next_action,
      ...nextStepWireFields(step),
    }
  }
  if (err instanceof MerchantEgressRefusedError || err instanceof MerchantEgressResponseCapError) {
    return normalizeMerchantEgressError(err)
  }
  if (err instanceof HavenError) {
    return {
      success: false,
      code: err.code,
      message: err.message,
      statusCode: err.statusCode,
      paymentId: err.paymentId,
      // #3214: a client-side Haven failure (no upstream answer to retry) —
      // the step says stop rather than send the agent into a doomed retry.
      next_action: AgentPaymentNextAction.StopAndTellUser,
      ...nextStepWireFields(
        refusalNextStep({
          nextAction: AgentPaymentNextAction.StopAndTellUser,
          nextTool: null,
          nextToolOmittedReason:
            'the client failed before an upstream answer (code and message say how); re-calling it the same way will fail the same way, so tell the user',
        }),
      ),
    }
  }
  return {
    success: false,
    code: 'UNKNOWN_ERROR',
    message: err instanceof Error ? err.message : String(err),
    // #3214: even a refusal with no code or status carries the family —
    // the agent is told to stop instead of reading the dead end as an answer.
    next_action: AgentPaymentNextAction.StopAndTellUser,
    ...nextStepWireFields(
      refusalNextStep({
        nextAction: AgentPaymentNextAction.StopAndTellUser,
        nextTool: null,
        nextToolOmittedReason:
          'the failure had no recognizable shape (no code, no status); re-calling it the same way will fail the same way, so tell the user',
      }),
    ),
  }
}
