import { AgentPaymentFailureCode, AgentPaymentNextAction, HavenApiError, HavenError } from '@haven_ai/sdk'
import { PAYMENT_SCOPE_REFUSAL_STATUS, type PaymentScopeRefusalCode } from '@haven_ai/core'
import type { HostedToolError } from '../tools/support/errors.js'
import { paymentStatusHandoff, refusalNextStep } from '../tools/support/guidance.js'
import { AGENT_IDENTITY_UNVERIFIED_OMITTED_REASON } from '../tools/identity-gate.js'

/**
 * #3101–#3104: the hosted next-step FIXTURES, one per emission site — the
 * 17 `buildAgentGuidance` sites (`EMISSION_SITES`) and the 35 refusal steps
 * (`REFUSAL_SITES`: 31 site-thrown `HostedToolError`s plus the 4 generic
 * `normalizeError` branches #3214 added). Owned here so the characterization
 * tests and the cross-package parity walk read one list; the census constants
 * live beside their tests.
 */
const SIGNER = (name: string) => ({
  next_tool: `mcp__haven-signer__${name}`,
  next_tool_server: 'haven-signer',
  next_tool_name: name,
  next_tool_server_role: 'signer',
})
const HOSTED = (name: string) => ({
  next_tool: `mcp__haven__${name}`,
  next_tool_server: 'haven',
  next_tool_name: name,
  next_tool_server_role: 'hosted',
})

/**
 * `buildAgentGuidance(` call sites in the hosted non-test source — the
 * census `next-step-characterization.test.ts` enforces. #3475 follow-up
 * review round 1 (S3) added one: the missing-settlement-hash success no-op
 * that used to be a `refusalNextStep(` site. #3495 review round 1 (S5) adds
 * TWO more: `respondToNoSignDataReplay` in `state-direct-recovery.ts`
 * (shared by `haven_send`/`haven_pay`'s no-sign-data replay guard) is
 * written as two full call sites — confirmed and still-resolving — rather
 * than one call with a conditional spread, because `lint:next-steps`
 * requires a handoff to be named at the emission's OWN top level; a handoff
 * hidden behind a ternary spread reads as unnamed. #3529 adds one: the
 * reason-bearing evidence-refusal arm — a refused report whose backend
 * relayed a `reason` (only the eip3009 settlement seam emits one) is its
 * own emission, keyed on the reason's PRESENCE, never on payment status.
 * #3527 adds TWO more: `eip3009ConfirmedReplayResponse` (`guidance.ts`) is
 * the EIP-3009 twin of `settledReplayResponse` for a confirmed
 * `createX402Intent` replay, and it is two full call sites of its own
 * (merchant-leg verified/reported → done; otherwise → the #2290 remedy),
 * shared by `haven_prepare_catalog_purchase` step 9 and
 * `haven_pay_mcp_tool`'s 3009 branch.
 * #3739 adds THREE: `requestModeReplay` (`plain-http-x402.ts`) answers a
 * request-mode call whose idempotency_key already has an intent, before any
 * probe — erc7710 awaiting signature, eip3009 awaiting signature, and past
 * the signing step — one full call site each.
 * #3764 adds ONE: `haven_complete_mcp_tool`'s conditional settlement-evidence
 * arm — a retryable or refused merchant-settlement report rides its own
 * `buildAgentGuidance` (the recorded arm answers with no guidance at all,
 * byte-for-byte the pre-#3764 shape). `haven_settle_mcp_tool`'s eip3009
 * settled arm keeps its single site, now fed by `settlementEvidenceHandoff`.
 * #3774 adds ONE: `haven_submit { payment_id }`'s success, which returned a
 * bare `{ status, tx_hash }` — one site, its handoff chosen by
 * `submitFollowUp` (x402 retry, direct done, or a status read).
 * #4061 adds ONE: `haven_report_settlement_evidence`'s missing-proof-header
 * arm (`classifySettlementEvidenceReport`) — a report refused for want of
 * the payment header names the same tool again, hash prefilled. The two
 * other #4061 arms (the outcome report's and the settle/complete mapping)
 * ride existing sites through `evidenceHandoff` / `settlementEvidenceHandoff`.
 * #4061 review round 2 adds ONE: the same tool's status-unavailable answer —
 * the agent passed `payment_header` but the payment could not be read, so
 * nothing was posted and the same call is named again.
 */
export const EMISSION_SITE_COUNT = 33
/**
 * Fixtures for those sites: the held-hash site has two branches, the three
 * null-id sites share one helper, the report-outcome accepted site has two
 * branches of its own (offer settlement evidence, or not — #3475
 * follow-up), the missing-settlement-hash success no-op is its own site
 * (#3475 follow-up review round 1, S3), and the no-sign-data replay guard
 * (#3495 review round 1, S5) is two full sites of its own (confirmed / still
 * resolving) — one fixture each, matching the two call sites. #3529 adds
 * one (the reason-bearing evidence-refusal arm). #3527 adds two more:
 * `eip3009ConfirmedReplayResponse`'s done-state and
 * funded-awaiting-merchant-remedy branches, one fixture each. #3739 adds
 * three (request mode's replay-before-probe arms), one fixture each.
 * #3764 adds two (the complete handler's settlement-evidence conditional
 * arm: retryable with the hash prefilled, refused with no tool), one each.
 * #3774 adds five (the submit follow-up's MCP-tool completion, plain-HTTP
 * retry, unreadable-flow, direct done, and status-read arms), one each.
 * #4061 adds two (the missing-proof-header arms: the evidence tool's own new
 * site, and the outcome report's folded-evidence branch), one each, and
 * review round 2 one more (the status-unavailable answer).
 * #4530 adds two more, one per arm that had no row: the settle retryable arm
 * (the complete arm's row gains the prefilled header) and the plain-HTTP
 * folded-evidence retryable arm. The offer arm's row gains the header too.
 */
export const EMISSION_FIXTURE_COUNT = 45

/**
 * #4530: a sample EIP-3009 payment header for the prefill fixtures — a real
 * header is about 4.5 KB, and this one is well under
 * `SETTLEMENT_PROOF_HEADER_MAX_LENGTH` (16,384), so the arms that prefill it
 * do. The cap-omission case is proven in `tools.test.ts`, not here: a fixture
 * row is a shape, and the corpus only needs the key present.
 */
const SAMPLE_PAYMENT_HEADER =
  'eyJ4NDAyVmVyc2lvbiI6MSwic2NoZW1lIjoiZXhhY3QiLCJuZXR3b3JrIjoiYmFzZSIsInBheWxvYWQiOnsic2lnbmF0dXJlIjoiMHg1YTU5In19'

export const EMISSION_SITES = [
  { site: 'catalog-purchase.ts prepare erc7710', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'catalog-purchase.ts prepare 3009', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign_x402', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign_x402'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'catalog-purchase.ts prepare window-expired (payment_id unknown)', action: AgentPaymentNextAction.StopAndTellUser, handoff: paymentStatusHandoff(undefined), expect: { next_tool_omitted_reason: 'no payment_id is known for this refusal, so haven_get_payment_status cannot be named; nothing was funded or signed' } } /* RE-DECIDED: was next_tool + { payment_id: null } */,
  { site: 'catalog-purchase.ts pay erc7710', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'catalog-purchase.ts pay 3009', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign_x402', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign_x402'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'catalog-purchase.ts pay window-expired (payment_id unknown)', action: AgentPaymentNextAction.StopAndTellUser, handoff: paymentStatusHandoff(undefined), expect: { next_tool_omitted_reason: 'no payment_id is known for this refusal, so haven_get_payment_status cannot be named; nothing was funded or signed' } } /* RE-DECIDED: was next_tool + { payment_id: null } */,
  { site: 'plain-http-x402.ts pay erc7710', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts pay 3009', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign_x402', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign_x402'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts pay window-expired (payment_id unknown)', action: AgentPaymentNextAction.StopAndTellUser, handoff: paymentStatusHandoff(undefined), expect: { next_tool_omitted_reason: 'no payment_id is known for this refusal, so haven_get_payment_status cannot be named; nothing was funded or signed' } } /* RE-DECIDED: was next_tool + { payment_id: null } */,
  // #3739: request mode's replay BEFORE any probe (caller's idempotency_key already has an intent).
  { site: 'plain-http-x402.ts pay request-mode replay: erc7710 awaiting signature', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts pay request-mode replay: 3009 awaiting signature', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign_x402', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign_x402'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts pay request-mode replay: past the signing step', action: AgentPaymentNextAction.CheckStatusLater, handoff: paymentStatusHandoff('pay_1'), expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts report outcome rejected', action: AgentPaymentNextAction.SweepStrandedFunds, tool: 'haven_sweep_delegate', args: {}, expect: { ...HOSTED('haven_sweep_delegate'), next_arguments: {} } },
  { site: 'plain-http-x402.ts report outcome accepted, no settlement offer (no tool)', action: AgentPaymentNextAction.None, tool: null, reason: 'the merchant accepted the paid retry; the purchase is complete and no Haven tool follows', expect: { next_tool_omitted_reason: 'the merchant accepted the paid retry; the purchase is complete and no Haven tool follows' } } /* RE-DECIDED: additive reason, no tool before either */,
  // #3475 follow-up: an eip3009 acceptance with no merchant settlement recorded yet names haven_report_settlement_evidence, payment_id only — see the owner decision in plain-http-x402.ts.
  // Review round 1 (S1): next_action stays None here (the same fallback the
  // "no settlement offer" branch above uses) — the offer rides next_tool /
  // next_arguments / reason only, so AgentPaymentNextAction.AwaitingSettlementEvidence's
  // published meaning (an erc7710 payment past its settlement window) is
  // never reused for a different fact.
  { site: 'plain-http-x402.ts report outcome accepted, eip3009 unsettled (offer settlement evidence)', action: AgentPaymentNextAction.None, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', payment_header: SAMPLE_PAYMENT_HEADER }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', payment_header: SAMPLE_PAYMENT_HEADER } } },
  { site: 'paid-mcp-completion.ts pending', action: AgentPaymentNextAction.CheckStatusLater, tool: 'haven_get_payment_status', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  // #3529: the reason-bearing evidence refusal is its own arm — keyed on the
  // relayed reason's PRESENCE (only the eip3009 settlement seam emits one),
  // never on payment status. Same poll-status handoff as the pending arm.
  { site: 'paid-mcp-completion.ts report settlement evidence: reason-bearing refusal', action: AgentPaymentNextAction.CheckStatusLater, tool: 'haven_get_payment_status', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'paid-mcp-completion.ts settle held-hash, can report', action: AgentPaymentNextAction.CheckStatusLater, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: '0x' + 'ab'.repeat(32) }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: '0x' + 'ab'.repeat(32) } } },
  { site: 'paid-mcp-completion.ts settle held-hash, cannot report', action: AgentPaymentNextAction.CheckStatusLater, tool: 'haven_get_payment_status', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'paid-mcp-completion.ts settle funding pending', action: AgentPaymentNextAction.CheckStatusLater, tool: 'haven_get_payment_status', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  // #3475 follow-up review round 1 (S3): a call with no settlement_tx_hash is a SUCCESS no-op, not a refusal — moved here from REFUSAL_SITES.
  { site: 'paid-mcp-completion.ts report settlement evidence: no hash supplied (success no-op)', action: AgentPaymentNextAction.None, tool: null, reason: 'no settlement hash was supplied; nothing was checked or recorded', expect: { next_tool_omitted_reason: 'no settlement hash was supplied; nothing was checked or recorded' } },
  // The four no-tool sites (no `nextTool:` line before #3101; the required input surfaced them).
  { site: 'paid-mcp-completion.ts complete settled', action: AgentPaymentNextAction.None, tool: null, reason: 'the purchase is settled; no Haven tool follows', expect: { next_tool_omitted_reason: 'the purchase is settled; no Haven tool follows' } } /* RE-DECIDED: additive reason */,
  { site: 'paid-mcp-completion.ts settle erc7710 settled', action: AgentPaymentNextAction.None, tool: null, reason: 'the purchase is settled; no Haven tool follows', expect: { next_tool_omitted_reason: 'the purchase is settled; no Haven tool follows' } } /* RE-DECIDED: additive reason */,
  { site: 'paid-mcp-completion.ts settle 3009 settled', action: AgentPaymentNextAction.None, tool: null, reason: 'the purchase is settled; no Haven tool follows', expect: { next_tool_omitted_reason: 'the purchase is settled; no Haven tool follows' } } /* RE-DECIDED: additive reason */,
  // #3417: the settled idempotent replay of an erc7710 prepare (shared by the three prepare sites via catchSettledReplay).
  { site: 'guidance.ts settled idempotent replay (no tool)', action: AgentPaymentNextAction.None, tool: null, reason: 'this idempotency_key already settled; there is nothing left to sign, settle or pay', expect: { next_tool_omitted_reason: 'this idempotency_key already settled; there is nothing left to sign, settle or pay' } },
  // #3423: the settle-side variant of the same builder (a repeated haven_settle_mcp_tool); same call site, its own reason.
  { site: 'guidance.ts settled re-settle (no tool)', action: AgentPaymentNextAction.None, tool: null, reason: 'this payment already settled; there is nothing left to sign, settle or pay', expect: { next_tool_omitted_reason: 'this payment already settled; there is nothing left to sign, settle or pay' } },
  // #3774: the erc7710 submit names the Haven step after the agent's own retry — the settlement-evidence report.
  { site: 'state-direct-recovery.ts erc7710 submit: retry, then report settlement evidence', action: AgentPaymentNextAction.RetryOriginalX402Request, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1' } } },
  // #3774: haven_submit { payment_id } success — one site, five arms (submitFollowUp).
  { site: 'state-direct-recovery.ts submit follow-up: x402 funding confirmed, plain HTTP (own retry, then report)', action: AgentPaymentNextAction.RetryOriginalX402Request, tool: null, reason: 'the next step is your own HTTP retry of the merchant with the payment_header the signer returned; after it, report what the merchant answered with haven_report_x402_outcome, passing that same payment_header', expect: { next_tool_omitted_reason: 'the next step is your own HTTP retry of the merchant with the payment_header the signer returned; after it, report what the merchant answered with haven_report_x402_outcome, passing that same payment_header' } },
  { site: 'state-direct-recovery.ts submit follow-up: x402 funding confirmed, MCP-tool purchase (complete the call)', action: AgentPaymentNextAction.RetryOriginalX402Request, tool: 'haven_complete_mcp_tool', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_complete_mcp_tool'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'state-direct-recovery.ts submit follow-up: x402 funding confirmed, flow unreadable (both continuations)', action: AgentPaymentNextAction.RetryOriginalX402Request, tool: null, reason: 'Haven could not read whether this payment came from an MCP-tool purchase or a plain-HTTP one, and the two continue with different tools; the reason names both', expect: { next_tool_omitted_reason: 'Haven could not read whether this payment came from an MCP-tool purchase or a plain-HTTP one, and the two continue with different tools; the reason names both' } },
  { site: 'state-direct-recovery.ts submit follow-up: direct payment confirmed (done)', action: AgentPaymentNextAction.None, tool: null, reason: 'the direct payment is confirmed; no Haven tool follows', expect: { next_tool_omitted_reason: 'the direct payment is confirmed; no Haven tool follows' } },
  { site: 'state-direct-recovery.ts submit follow-up: not confirmed or status unreadable (read status)', action: AgentPaymentNextAction.CheckStatusLater, handoff: paymentStatusHandoff('pay_1'), expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  // #3277: haven_send / haven_pay success — the direct-payment byte-free handoff, always named (refusal recovery, the #1547 pattern; signer_compatibility rides the result alongside these fields and stays off this next-step census).
  { site: 'state-direct-recovery.ts haven_send success', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'state-direct-recovery.ts haven_pay success', action: AgentPaymentNextAction.SignAndSubmitPayment, tool: 'haven_sign', args: { payment_id: 'pay_1' }, expect: { ...SIGNER('haven_sign'), next_arguments: { payment_id: 'pay_1' } } },
  // #3495 review S5: a same-key replay of an already-progressed payment
  // (no sign_data at all) — respondToNoSignDataReplay, shared by both
  // haven_send and haven_pay, so it is ONE source call site with two
  // branches: confirmed (no tool follows) and still-resolving (poll status).
  { site: 'state-direct-recovery.ts no-sign-data replay: confirmed (no tool)', action: AgentPaymentNextAction.None, tool: null, reason: 'this idempotency_key already settled; there is nothing left to sign', expect: { next_tool_omitted_reason: 'this idempotency_key already settled; there is nothing left to sign' } },
  { site: 'state-direct-recovery.ts no-sign-data replay: still resolving', action: AgentPaymentNextAction.CheckStatusLater, tool: 'haven_get_payment_status', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  // #3527: guidance.ts's eip3009ConfirmedReplayResponse — the EIP-3009 twin of the erc7710 settled-replay answer, shared by haven_prepare_catalog_purchase step 9 and haven_pay_mcp_tool's 3009 branch.
  { site: 'guidance.ts eip3009 confirmed replay: merchant leg verified/reported (no tool)', action: AgentPaymentNextAction.None, tool: null, reason: 'this idempotency_key already funded this payment and the merchant leg is recorded; there is nothing left to sign or pay', expect: { next_tool_omitted_reason: 'this idempotency_key already funded this payment and the merchant leg is recorded; there is nothing left to sign or pay' } },
  { site: 'guidance.ts eip3009 confirmed replay: funded-awaiting-merchant (poll status)', action: AgentPaymentNextAction.RetryOriginalX402Request, tool: 'haven_get_payment_status', args: { payment_id: 'pay_1' }, expect: { ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  // #3764: paid-mcp-completion.ts's complete/settle eip3009 mapping of the
  // merchant settlement evidence — ONE literal emission in the complete
  // handler (the retryable/refused conditional arm; the recorded arm answers
  // the pre-#3764 shape with no guidance at all), and the settle arm's
  // existing site now reads the same helper. The retryable arm names the
  // report tool with the hash prefilled; the refused one names no tool.
  { site: 'paid-mcp-completion.ts complete eip3009: settlement evidence retryable (hash + header prefilled)', action: AgentPaymentNextAction.None, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: `0x${'a'.repeat(64)}`, payment_header: SAMPLE_PAYMENT_HEADER }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: `0x${'a'.repeat(64)}`, payment_header: SAMPLE_PAYMENT_HEADER } } },
  // #4530: the settle arm shares `settlementEvidenceHandoff` with the complete
  // arm but is its own emission site — the same prefill, its own row.
  { site: 'paid-mcp-completion.ts settle eip3009: settlement evidence retryable (hash + header prefilled)', action: AgentPaymentNextAction.None, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: `0x${'a'.repeat(64)}`, payment_header: SAMPLE_PAYMENT_HEADER }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: `0x${'a'.repeat(64)}`, payment_header: SAMPLE_PAYMENT_HEADER } } },
  { site: 'paid-mcp-completion.ts complete eip3009: settlement evidence refused (no tool, reason)', action: AgentPaymentNextAction.None, tool: null, reason: 'the merchant settlement hash was refused: it does not match this payment on-chain — do not re-report the same hash', expect: { next_tool_omitted_reason: 'the merchant settlement hash was refused: it does not match this payment on-chain — do not re-report the same hash' } },
  // #4061: a settlement report refused for want of the proof header (backend
  // error_code settlement_proof_header_missing) names the evidence tool again,
  // payment_id + hash prefilled; the agent adds its own payment_header.
  { site: 'paid-mcp-completion.ts report settlement evidence: proof header missing (re-call adding payment_header)', action: AgentPaymentNextAction.RetryWithExplicitContext, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}` }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}` } } },
  { site: 'paid-mcp-completion.ts report settlement evidence: status unreadable with payment_header (nothing posted, call again)', action: AgentPaymentNextAction.RetryWithExplicitContext, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}`, payment_header: SAMPLE_PAYMENT_HEADER }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}`, payment_header: SAMPLE_PAYMENT_HEADER } } },
  { site: 'plain-http-x402.ts report outcome accepted: folded evidence missing the proof header (re-report adding payment_header)', action: AgentPaymentNextAction.None, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}` }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}` } } },
  // #4530: the plain-HTTP folded-evidence RETRYABLE arm — the header this call
  // forwarded is prefilled beside the hash. It had no row before.
  { site: 'plain-http-x402.ts report outcome accepted: folded evidence retryable (hash + forwarded header prefilled)', action: AgentPaymentNextAction.None, tool: 'haven_report_settlement_evidence', args: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}`, payment_header: SAMPLE_PAYMENT_HEADER }, expect: { ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: `0x${'be'.repeat(32)}`, payment_header: SAMPLE_PAYMENT_HEADER } } },
] as const


const A = AgentPaymentNextAction
const F = AgentPaymentFailureCode
/** #3416: pinned verbatim here, not imported, so a reworded reason reddens the fixture. */
const RAIL_UNAVAILABLE_OMITTED_REASON =
  "this Haven deployment cannot serve this chain's payments until its operator provisions it; retrying gets the same answer, so tell the user"
/** #3500: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const TASK_BUDGET_EXCEEDED_OMITTED_REASON =
  "the task budget's cap is spent and is enforced on-chain, so retrying cannot succeed; close it and open a new one, or pay without it, after telling the user"
/**
 * #4468: the ten payment-scope refusal reasons, pinned verbatim (not imported)
 * so a reworded reason reddens the fixture. Each names the remedy for its own
 * code; each one that mentions paying without the id ends "after telling the
 * user", because dropping `task_budget_id` / `sub_budget_id` silently re-scopes
 * the payment to the agent's whole budget (#3378).
 *
 * Exported because the dedicated per-code test in `next-step-refusal.test.ts`
 * pins the same strings: one pinned copy, two readers.
 */
export const PAYMENT_SCOPE_REFUSAL_REASONS: Record<PaymentScopeRefusalCode, string> = {
  task_budget_not_found:
    'no task budget with this id belongs to this agent, so the payment was refused before anything moved; check the id with haven_get_task_budget, and pay without it only after telling the user',
  task_budget_not_open:
    'the task budget is not open — a pending one is your own unsigned row (sign it and submit it with haven_submit), while a closed or expired one needs a new task budget, opened after telling the user; haven_get_task_budget says which, and paying without it is allowed only after telling the user',
  task_budget_token_mismatch:
    "the payment's token differs from the token the task budget was opened for, so it cannot be charged to it; pay in the task budget's token, or pay without it only after telling the user",
  task_budget_recipient_mismatch:
    'the payment recipient differs from the recipient pinned on the task budget, so it cannot be charged to it; pay the pinned recipient, or pay without it only after telling the user',
  task_budget_parent_mismatch:
    'the budget delegation this task budget was carved from is not active or is outside its window, so the task budget cannot authorize a payment and there is no other id to offer; the wallet owner has to restore that delegation, and paying without the task budget is allowed only after telling the user',
  sub_budget_not_found:
    "no sub-budget with this id belongs to this agent, so the payment was refused before anything moved; the grant is the issuer's — ask the issuer for the right id, and pay without it only after telling the user",
  sub_budget_not_open:
    "the sub-budget is not open (closed, closing, pending or expired), so it cannot authorize a payment; the grant is the issuer's, not yours — ask the issuer to open it, and pay without it only after telling the user",
  sub_budget_token_mismatch:
    "the payment's token differs from the token the sub-budget was granted for, so it cannot be charged to it; pay in the granted token, or pay without it only after telling the user",
  sub_budget_recipient_mismatch:
    'the payment recipient differs from the recipient pinned on the sub-budget, so it cannot be charged to it; pay the pinned recipient, or pay without it only after telling the user',
  sub_budget_parent_mismatch:
    "the sub-budget's chain is broken — its parent-child link is closed, or it was not carved from the budget delegation selected for this payment; the grant is the issuer's, so ask the issuer to re-grant it, and pay without it only after telling the user",
}
/** #4468 sibling: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const TASK_BUDGET_EXCEEDS_REMAINING_OMITTED_REASON =
  "the requested cap exceeds the parent budget's remaining, unreserved amount, so no task budget was opened; open a smaller one, or close the open task budgets that reserve it, after telling the user"
/** #3504: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const DELEGATION_BUDGET_EXCEEDED_OMITTED_REASON =
  "the agent's period budget is spent and is enforced on-chain, so retrying cannot succeed; the wallet owner can raise the budget in Haven or wait for the period to reset; tell the user the remaining and shortfall figures on this failure"
/** #4458: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const DELEGATION_EXPIRED_OMITTED_REASON =
  "the agent's budget for this token has ENDED and is enforced on-chain, so retrying cannot succeed and waiting will not help; ask the owner to set a new one in Haven; tell the user the end date on this failure"
/** #3494: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const SIGNATURE_REJECTED_OMITTED_REASON =
  'the account rejected this signature during on-chain validation; retrying this payment_id cannot succeed — update the signer, then create a NEW payment, after telling the user'
/** #3494: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const ONCHAIN_EXECUTION_FAILED_OMITTED_REASON =
  'this payment_id already failed on-chain and cannot be retried; tell the user what the message says, and create a new payment if they still want to pay'
/** #3609: pinned verbatim here, not imported, so a reworded reason reddens the fixture. */
const PREPARE_REVERTED_OMITTED_REASON =
  'the payment reverted during on-chain simulation (see revert_reason); nothing was signed or moved and retrying the same payment reverts again — tell the user the reason; a budget, recipient or expiry caveat is changed by the wallet owner in Haven'
/** #3731: pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const PREPARE_REVERTED_FUNDING_OMITTED_REASON =
  'the account does not hold enough of the token to fund this payment; the revert already proves the shortfall and the body carries no token or amount to check with — tell the user the account needs funds, and the payment can be re-made once it is funded'
/** #3494 review round 1 (S1): pinned verbatim, not imported, so a reworded reason reddens the fixture. */
const ACCOUNT_VALIDATION_FAILED_OMITTED_REASON =
  'the account rejected this payment during on-chain validation (not a signature cause); retrying this payment_id cannot succeed — create a new payment, after telling the user'
/** #3564: pinned verbatim, not imported, so a reworded reason reddens the fixture (the no-payment_id arm). */
const SUBMISSION_OUTCOME_UNKNOWN_OMITTED_REASON =
  'the payment was submitted but its on-chain outcome is not known yet, and no payment id is available to poll; do not create a new payment for this — tell the user, who can check the account\'s activity or the userOpHash before paying again'
const RETRY = 're-call the same tool with the explicit context this message names; no tool can be named until you supply it'
const STOP = 'the user has to decide before anything is called again'
const STOP_SUG = 'the user has to decide before anything is called again; suggested_tool names the tool for after that'
// #3214: the generic branches' reasons — byte-identical to errors.ts, which the registry walk enforces.
const RETRY_API = 'the upstream call failed transiently; re-call the same tool with the same arguments (and the same idempotency_key where the tool has one) once before telling the user'
const STOP_API = 'the upstream call was refused as made (4xx); re-calling it the same way cannot succeed, so tell the user what failed'
const STOP_HAVEN = 'the client failed before an upstream answer (code and message say how); re-calling it the same way will fail the same way, so tell the user'
const STOP_UNKNOWN = 'the failure had no recognizable shape (no code, no status); re-calling it the same way will fail the same way, so tell the user'
// #4470: the cause-first generic branches and the two funding-wait refusals — pinned verbatim, not imported.
const NO_ANSWER_READ = 'Haven did not answer this read (it timed out, was unreachable, or sent an unreadable body); a read changes nothing, so re-call the same tool with the same arguments once before telling the user'
const NO_ANSWER_WRITE = 'Haven did not answer this write (it timed out, was unreachable, or sent an unreadable body), so whether it took effect is unknown; do not re-call it or create a new payment — if it concerned a payment_id, read haven_get_payment_status for it, otherwise tell the user'
const DETERMINISTIC_API = 'Haven answered, but with something this client cannot use (the message says what); re-calling it the same way gets the same answer, so tell the user what failed'
const FUNDING_REVERTED = 'the funding transaction reverted on-chain, so nothing reached the delegate and nothing was delivered; retrying this payment_id reads the same receipt, so tell the user'
// #4828: the two 429 branches — pinned verbatim, not imported, so a reworded reason reddens the fixture.
const RATE_LIMITED = 'the upstream call was rate-limited; wait (retry_after_seconds when the answer carries it), then re-call the same tool with the same arguments (and the same idempotency_key where the tool has one) once before telling the user'
const RELAYER_BUDGET_EXCEEDED = 'the relayer sponsorship budget for this operation is exhausted; a slot frees when the oldest counted operation ages out (up to 24 hours for an account deploy, up to 60 minutes for a sweep), so tell the user the window and do not re-call it now'
const STATUS = (id: string) => ({ next_tool: 'mcp__haven__haven_get_payment_status', next_tool_server: 'haven', next_tool_name: 'haven_get_payment_status', next_tool_server_role: 'hosted', next_arguments: { payment_id: id } })
const OMIT = (reason: string) => ({ next_tool_omitted_reason: reason })
/**
 * #4468: a payment-scope refusal built the way the SDK transport builds it
 * (`packages/sdk/src/haven-api-transport.ts`): message = the backend's `error`,
 * the shared status table's status, body `{ error, error_code }`.
 */
const paymentScopeRefusal = (errorCode: PaymentScopeRefusalCode, error: string) =>
  new HavenApiError(error, PAYMENT_SCOPE_REFUSAL_STATUS[errorCode], { error, error_code: errorCode })

type Base = Omit<ConstructorParameters<typeof HostedToolError>[0], 'nextStep'>
type Site = {
  site: string
  base: Base
  step: Parameters<typeof refusalNextStep>[0] | 'window-expired-helper'
  expect: { next_action: string; suggested_tool?: string } & Record<string, unknown>
  /**
   * #3214: a GENERIC `normalizeError` branch — no site throws a
   * `HostedToolError` here; the test throws THIS instead. `base`/`step`
   * mirror the branch's literal for the reader and are unused when set.
   */
  thrown?: unknown
}

/**
 * Refusal fixtures: 34 site-thrown `HostedToolError` rows (the eip3009
 * rejection carrying a live-state branch; #3834 adds the out-of-gas
 * `merchant_not_ready` row) + the 7 generic `normalizeError`
 * branches (the HavenApiError 4xx/5xx pair, `HavenError` and UNKNOWN_ERROR
 * from #3214, #3416's typed rail-unavailable branch, #3500's typed
 * task-budget-exceeded branch and #3504's typed delegation-budget-exceeded
 * branch — the last three no site throws; the test throws the typed
 * `HavenApiError` the branch reads).
 * #3475 follow-up review round 1 (S3): the missing-settlement-hash case is a
 * SUCCESS no-op, not a refusal — its fixture moved to `EMISSION_SITES`.
 * #4468 adds THIRTEEN: the ten payment-scope refusals (one fixture per code,
 * each thrown as the SDK transport builds it), the `task_budget_exceeds_remaining`
 * sibling, and the two close codes on `haven_submit`'s task-budget path.
 */
// #4470: 84 = 78 + 6 — three cause-first generic HavenApiError rows (no answer
// on a read, no answer on a write, deterministic), mcp-context's submit
// no-answer refusal, and paid-mcp-completion's two funding-wait refusals.
// #4828: 92 = 84 + 8 — one row per 429 sender in the issue's table (plugin
// rate limit, hourly x402 cap with its wait, catalog queue full, the two
// sponsorship budgets, and the merchant's status-only 429 on the unpaid MCP
// probe), plus the two pins the issue asks for (a JSON 503 and a second 4xx).
// #4826: 93 = 92 + 1 — the typed payment_already_submitted 409 on an x402
// authorize replay.
// #5035: 94 = 93 + 1 — the typed sweep_outcome_unknown 409 on a delegate sweep
// broadcast but not yet confirmed.
// #5084: 98 = 94 + 4 — resource-address.ts's pay-time mismatch refusal, its
// settle-time mismatch refusal, and its settle-time unreadable-status
// refusals (a transient read, and a deterministic 4xx).
// #5086: 99 = 98 - 1 + 2 — the pay-time refusal is gone (an mcp://tool/<name>
// address is payable); the stored-endpoint mismatch refuses at settle and at
// complete.
// #5205: 101 = 99 + 2 — cap-price.ts's two agent-chain refusals: the merchant
// offers no payment option on the agent's network, and a challenge spanning
// two payable chains while the agent could not be read.
// #5198: 103 = 101 + 2 — the merchant kit's pre-payment check refusal at the
// plain-HTTP quote and the pay probe: final for this target (not_found,
// not_allowed), or try again later (unavailable).
// #5199: 104 = 103 + 1 — the call_failed report whose settlement Haven has not verified.
// #5241: 106 = 104 + 2 — the accepted report whose answer is not a delivery, one
// row per handoff: the same call handed back as call_failed, and the status read.
// #5252: 107 = 106 + 1 — the plain-HTTP row's refusal with the whole declared call.
export const REFUSAL_SITE_COUNT = 107
/** `refusalNextStep(` calls in the hosted source: 30 inline site steps + rejectedAfterFundingStep's 3 + stateErrorNextStep's 5 (round 3 of #3126 migrated the three check_funds cap refusals onto the builder; #3213 added the symbol-resolution refusal) + #3214's 4 in normalizeError (the HavenApiError 4xx/5xx pair, HavenError, UNKNOWN_ERROR) + #3329's 3 (task-budgets.ts's unresolvable-token and over-precise-amount refusals, and state-direct-recovery.ts's haven_submit payment_id/task_budget_id/sub_budget_id exactly-one refusal (#3506 widened it to three ids; still one refusalNextStep site)) + #3423's 1 (catalog-entry.ts's http-row refusal, split out of the combined mcp-row check) + #3416's 1 in normalizeError (the typed rail_unavailable_for_chain 503) + #3500's 1 in normalizeError (the typed task_budget_exceeded 403) + #3504's 1 in normalizeError (the typed delegation_budget_exceeded 403). + #3506 review S2's 2 (state-direct-recovery.ts haven_submit sub_budget_id: the close_needs_reprepare and close_outcome_unconfirmed recovery refusals). + #3494's 2 in normalizeError (the typed signature_rejected and onchain_execution_failed 502s on `POST /payments/:id/sign`) + #3494 review round 1's 1 more in normalizeError (the typed account_validation_failed 502 on the same route). + #3564's 2 in normalizeError (the typed submission_outcome_unknown 502, replacing #3494 round 2's one stop-only arm: the payment_id arm names the status read, the no-id arm stops — no id to poll, so check_status_later's default tool is uncallable). + #3609's 1 in normalizeError (the typed prepare_reverted 502 on `POST /payments` and the x402 funding leg). + #3731's 1 more in the same branch (the insufficient-balance arm of the typed prepare_reverted 502 — the funding step beside the caveat stop). + #3747's 7 (the merchant-egress refusal sites: mcp-context's pre-intent quote/probe refusal, plain-http-x402's pre-funding refusal, and paid-mcp-completion's delivery-time refusal branches). + #3739's 2 in plain-http-x402.ts (request mode's url-required refusal, and `probeRefusal`, the one builder behind the probe's redirect, timeout, size and not-payable refusals). + #3774's 2 in plain-http-x402.ts (`erc7710OutcomeRefusal`'s settlement-evidence and rejected arms). + 1 in identity-gate.ts (the hosted dispatch gate's rejected-key refusal). + #5035's 1 in normalizeError (the typed sweep_outcome_unknown 409, naming haven_sweep_delegate with no arguments as the status read). */
// #3769: 72 = 70 + 2 — the catalog argument-resolution support
// (`tools/support/catalog-arguments.ts`) adds two refusalNextStep sites: the
// fixed-SKU caller-arguments refusal and the shared argumentRefusal builder
// (used for both the uncompilable-row-schema and the schema-violation
// refusals).
// #3834: 73 = 72 + 1 — mcp-context.ts's out-of-gas `merchant_not_ready`
// refusal, its own site beside the generic one.
// #4458: 75 = 73 + 2 — the typed delegation_expired 403 gets its own
// normalizeError branch (the owner-sets-a-new-budget reason, never "wait for
// the period to reset"), and the catalog prepare preflight throws its own
// DELEGATION_EXPIRED refusal at step 6 for the same condition.
// #4468: 79 = 75 + 4 — the ten payment-scope refusals share ONE table-driven
// normalizeError branch (one `refusalNextStep` call, ten codes), the
// task_budget_exceeds_remaining sibling gets its own branch, and
// haven_submit's task-budget path gains the two close-code steps the
// sub-budget path already had (#3506's shape).
// #4470: 85 = 79 + 6 — normalizeError's generic HavenApiError branch decides
// by cause before status (three new steps: no answer on a read, no answer on
// a write, deterministic), mcp-context.ts's no-answer-on-submit refusal, and
// paid-mcp-completion.ts's funding-confirmation-unknown and funding-reverted
// refusals.
// #4828: 87 = 85 + 2 — normalizeError's generic HavenApiError branch gains the
// typed sponsorship-budget stop and the 429 rate-limit step, both ahead of the
// status split.
// #4826: 88 = 87 + 1 — normalizeError's typed payment_already_submitted 409
// branch names the status read.
// #4872: 89 = 88 + 1 — normalizeError's CHECKOUT_DETAILS_UNAVAILABLE branch
// (stop_and_tell_user, no tool: only the owner can share the field).
// #5084: 94 = 90 + 4 — resource-address.ts's four refusals (pay-time
// mismatch, settle-time mismatch, settle-time unreadable status: transient
// and deterministic).
// #5086: 94 = 94 - 1 + 1 — the pay-time refusal is gone; the stored-endpoint
// mismatch (one site, worded per phase) joins.
// #5205: 96 = 94 + 2 — cap-price.ts's two agent-chain refusals.
// #5198: 97 = 96 + 1 — mcp-context.ts's merchant check refusal (one site; its
// omitted reason differs for `unavailable`).
// #5199: 98 = 97 + 1 — plain-http-x402.ts's refusal of a `call_failed` report
// whose settlement Haven has not verified (one site, worded by what the
// folded evidence learned).
// #5241: 99 = 98 + 1 — plain-http-x402.ts's refusal of an `accepted` report
// whose answer is not a delivery (one site; its handoff is chosen up front).
export const REFUSAL_STEP_CALLS = 99

export const REFUSAL_SITES: Site[] = [
  // #5205: the option on the agent's chain, before any intent exists.
  { site: 'cap-price.ts agent chain: the merchant offers no payment option on it (#5205)', base: { code: 'X402_NO_OPTION_ON_AGENT_CHAIN', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: "no Haven tool follows: the merchant offers no payment option on the agent's network, so no call can pay it — tell the user" }, expect: { next_action: 'stop_and_tell_user', ...OMIT("no Haven tool follows: the merchant offers no payment option on the agent's network, so no call can pay it — tell the user") } },
  { site: 'cap-price.ts agent chain: unread agent, challenge spans two payable chains (#5205)', base: { code: 'X402_AGENT_CHAIN_UNKNOWN', message: 'm', statusCode: 503 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: "no other Haven tool follows: the agent read failed, so the option on the agent's network could not be chosen — re-call this same tool once with the same arguments before telling the user" }, expect: { next_action: 'retry_with_explicit_context', ...OMIT("no other Haven tool follows: the agent read failed, so the option on the agent's network could not be chosen — re-call this same tool once with the same arguments before telling the user") } },
  // #5084: the resource-address check, before any money moves.
  { site: 'resource-address.ts settle-time: explicit merchant_url is not the stored MCP endpoint (#5086)', base: { code: 'MERCHANT_RESOURCE_MISMATCH', message: 'm', statusCode: 409, paymentId: 'pay_1', rail: 'x402' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call the same tool without merchant_url (Haven rehydrates the stored context) or with merchant_url set to the approved endpoint the message names; this call funded and submitted nothing' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call the same tool without merchant_url (Haven rehydrates the stored context) or with merchant_url set to the approved endpoint the message names; this call funded and submitted nothing') } },
  { site: 'resource-address.ts complete-time: explicit merchant_url is not the stored MCP endpoint (#5086)', base: { code: 'MERCHANT_RESOURCE_MISMATCH', message: 'm', statusCode: 409, paymentId: 'pay_1', rail: 'x402' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call the same tool without merchant_url (Haven rehydrates the stored context) or with merchant_url set to the approved endpoint the message names; the payment header was not delivered' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call the same tool without merchant_url (Haven rehydrates the stored context) or with merchant_url set to the approved endpoint the message names; the payment header was not delivered') } },
  { site: 'resource-address.ts settle-time: explicit merchant_url is not the approved address', base: { code: 'MERCHANT_RESOURCE_MISMATCH', message: 'm', statusCode: 409, paymentId: 'pay_1', status: 'pending_signature', phase: 'not_started', rail: 'x402' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call the same tool without merchant_url (Haven rehydrates the stored context) or with merchant_url set to the approved address the message names; nothing was funded or submitted' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call the same tool without merchant_url (Haven rehydrates the stored context) or with merchant_url set to the approved address the message names; nothing was funded or submitted') } },
  { site: 'resource-address.ts settle-time: payment status read refused deterministically (4xx)', base: { code: 'PAYMENT_STATE_UNAVAILABLE', message: 'm', statusCode: 404, paymentId: 'pay_1', rail: 'x402' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'Haven refused to read this payment (an unknown or foreign payment_id, or an auth refusal), so reading it again answers the same; this call funded and submitted nothing — tell the user' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('Haven refused to read this payment (an unknown or foreign payment_id, or an auth refusal), so reading it again answers the same; this call funded and submitted nothing — tell the user') } },
  { site: 'resource-address.ts settle-time: payment status unreadable before spend', base: { code: 'PAYMENT_STATE_UNAVAILABLE', message: 'm', statusCode: 503, paymentId: 'pay_1', rail: 'x402' }, step: { nextAction: A.CheckStatusLater, ...paymentStatusHandoff('pay_1') }, expect: { next_action: 'check_status_later', ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'catalog-purchase.ts prepare: allowance short', base: { code: 'INSUFFICIENT_ALLOWANCE', message: 'm', statusCode: 402, suggestedTool: 'haven_get_allowances' }, step: { nextAction: A.FundAccountOrRaiseAllowance, nextTool: null, nextToolOmittedReason: 'the account needs funds or a higher allowance first; haven_get_allowances shows the numbers' }, expect: { next_action: 'fund_account_or_raise_allowance', suggested_tool: 'haven_get_allowances', ...OMIT('the account needs funds or a higher allowance first; haven_get_allowances shows the numbers') } },
  { site: 'paid-mcp-completion.ts merchant context: half-explicit pair', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400, paymentId: 'pay_1', status: 'invalid_input', phase: 'not_started' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RETRY }, expect: { next_action: 'retry_with_explicit_context', ...OMIT(RETRY) } },
  { site: 'paid-mcp-completion.ts merchant context: unavailable', base: { code: F.MerchantCallContextUnavailable, message: 'm', statusCode: 409, paymentId: 'pay_1' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RETRY }, expect: { next_action: 'retry_with_explicit_context', ...OMIT(RETRY) } },
  { site: 'paid-mcp-completion.ts window expired (helper)', base: { code: F.PaymentWindowExpired, message: 'm' }, step: 'window-expired-helper', expect: { next_action: 'payment_window_expired', suggested_tool: 'haven_pay_mcp_tool', ...OMIT('re-run the tool you called with the same idempotency_key; which tool depends on the flow (suggested_tool names the MCP one)') } },
  { site: 'paid-mcp-completion.ts timeout erc7710', base: { code: F.MerchantUnresponsiveAfterFunding, message: 'm', statusCode: 504, paymentId: 'pay_1', status: 'merchant_unresponsive_after_funding', phase: 'not_delivered', rail: 'erc7710', suggestedTool: 'haven_get_payment_status' }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, expect: { next_action: 'check_status_later', suggested_tool: 'haven_get_payment_status', ...STATUS('pay_1') } },
  { site: 'paid-mcp-completion.ts timeout eip3009', base: { code: F.MerchantUnresponsiveAfterFunding, message: 'm', statusCode: 504, paymentId: 'pay_1', status: 'merchant_unresponsive_after_funding', phase: 'funded_but_unsettled', rail: 'x402', suggestedTool: 'haven_get_payment_status' }, step: { nextAction: A.SweepStrandedFunds, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, expect: { next_action: 'sweep_stranded_funds', suggested_tool: 'haven_get_payment_status', ...STATUS('pay_1') } },
  { site: 'paid-mcp-completion.ts insecure target erc7710', base: { code: 'INSECURE_RETRY_TARGET', message: 'm', statusCode: 400, paymentId: 'pay_1', phase: 'not_delivered', rail: 'erc7710', suggestedTool: 'haven_quote_mcp_tool' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-quote the merchant at its https URL; nothing moved' }, expect: { next_action: 'retry_with_explicit_context', suggested_tool: 'haven_quote_mcp_tool', ...OMIT('re-quote the merchant at its https URL; nothing moved') } },
  { site: 'paid-mcp-completion.ts insecure target eip3009', base: { code: 'INSECURE_RETRY_TARGET', message: 'm', statusCode: 400, paymentId: 'pay_1', phase: 'funded_but_unsettled', rail: 'x402', suggestedTool: 'haven_get_payment_status' }, step: { nextAction: A.SweepStrandedFunds, nextTool: 'haven_sweep_delegate', nextArguments: {} }, expect: { next_action: 'sweep_stranded_funds', suggested_tool: 'haven_get_payment_status', next_tool: 'mcp__haven__haven_sweep_delegate', next_tool_server: 'haven', next_tool_name: 'haven_sweep_delegate', next_tool_server_role: 'hosted', next_arguments: {} } },
  { site: 'paid-mcp-completion.ts rejected after funding: merchant not ready', base: { code: F.MerchantRejectedAfterFunding, message: 'm', statusCode: 503, paymentId: 'pay_1', status: 'merchant_rejected_after_funding', phase: 'not_delivered', rail: 'erc7710', retryWithNewQuote: true }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant is not ready to settle; tell the user and re-quote later' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant is not ready to settle; tell the user and re-quote later') } },
  { site: 'paid-mcp-completion.ts rejected after funding: erc7710', base: { code: F.MerchantRejectedAfterFunding, message: 'm', statusCode: 402, paymentId: 'pay_1', status: 'merchant_rejected_after_funding', phase: 'not_delivered', suggestedTool: 'haven_get_payment_status', rail: 'erc7710', retryWithNewQuote: true }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, expect: { next_action: 'check_status_later', suggested_tool: 'haven_get_payment_status', ...STATUS('pay_1') } },
  { site: 'paid-mcp-completion.ts rejected after funding: eip3009', base: { code: F.MerchantRejectedAfterFunding, message: 'm', statusCode: 402, paymentId: 'pay_1', status: 'merchant_rejected_after_funding', phase: 'funded_but_unsettled', suggestedTool: 'haven_sweep_delegate' }, step: { nextAction: A.SweepStrandedFunds, nextTool: 'haven_sweep_delegate', nextArguments: {} }, expect: { next_action: 'sweep_stranded_funds', suggested_tool: 'haven_sweep_delegate', next_tool: 'mcp__haven__haven_sweep_delegate', next_tool_server: 'haven', next_tool_name: 'haven_sweep_delegate', next_tool_server_role: 'hosted', next_arguments: {} } },
  { site: 'paid-mcp-completion.ts rejected after funding: eip3009, live state is not a sweep', base: { code: F.MerchantRejectedAfterFunding, message: 'm', statusCode: 402, paymentId: 'pay_1', status: 'funded_but_unsettled', phase: 'funded_but_unsettled', suggestedTool: 'haven_sweep_delegate' }, step: { nextAction: A.RetryOriginalX402Request, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, expect: { next_action: 'retry_original_x402_request', suggested_tool: 'haven_sweep_delegate', ...STATUS('pay_1') } },
  { site: 'paid-mcp-completion.ts header preflight', base: { code: 'INVALID_PAYMENT_HEADER', message: 'm', statusCode: 400, paymentId: 'pay_1', status: 'invalid_payment_header', phase: 'not_started', suggestedTool: 'haven_sign_x402' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_SUG }, expect: { next_action: 'stop_and_tell_user', suggested_tool: 'haven_sign_x402', ...OMIT(STOP_SUG) } },
  { site: 'plain-http-x402.ts pay: insecure target', base: { code: 'INSECURE_RETRY_TARGET', message: 'm', statusCode: 400 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the https URL you quoted as url; nothing was funded or signed' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call with the https URL you quoted as url; nothing was funded or signed') } },
  // #3739: request mode — no url, and the probe's egress/not-payable refusals (one builder, many codes).
  { site: 'plain-http-x402.ts pay request mode: url missing', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call this tool with url; nothing was probed, funded or signed' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call this tool with url; nothing was probed, funded or signed') } },
  // #3774: each probe refusal states what happened; the egress-policy wording stays on the redirect row below.
  { site: 'plain-http-x402.ts pay request mode: probe refused, timeout', base: { code: 'X402_PROBE_TIMEOUT', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant did not answer the unpaid probe in time; nothing was created, so there is nothing to resume' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant did not answer the unpaid probe in time; nothing was created, so there is nothing to resume') } },
  { site: 'plain-http-x402.ts pay request mode: probe refused, transport failure', base: { code: 'X402_PROBE_FAILED', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the unpaid probe to the merchant failed in transit; nothing was created, so there is nothing to resume' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the unpaid probe to the merchant failed in transit; nothing was created, so there is nothing to resume') } },
  { site: 'plain-http-x402.ts pay request mode: probe refused, response over the read cap', base: { code: 'X402_PROBE_TOO_LARGE', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant answered the unpaid probe with more data than an x402 challenge holds; nothing was created, so there is nothing to resume' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant answered the unpaid probe with more data than an x402 challenge holds; nothing was created, so there is nothing to resume') } },
  { site: 'plain-http-x402.ts pay request mode: probe refused, non-402 answer', base: { code: 'X402_PROBE_NOT_PAYMENT_REQUIRED', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant answered the unpaid probe without a 402, so there is nothing to pay; nothing was created' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant answered the unpaid probe without a 402, so there is nothing to pay; nothing was created') } },
  { site: 'plain-http-x402.ts pay request mode: probe refused, unreadable 402', base: { code: 'X402_PROBE_NOT_PAYMENT_REQUIRED', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant answered 402, but not with an x402 challenge Haven can read; nothing was created' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant answered 402, but not with an x402 challenge Haven can read; nothing was created') } },
  { site: 'plain-http-x402.ts pay request mode: probe refused, no payable option', base: { code: 'X402_NO_PAYABLE_OPTION', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: "the merchant's 402 offers no payment option Haven can settle; nothing was created" }, expect: { next_action: 'stop_and_tell_user', ...OMIT("the merchant's 402 offers no payment option Haven can settle; nothing was created") } },
  { site: 'plain-http-x402.ts pay request mode: probe refused, challenge too large to store', base: { code: 'X402_CHALLENGE_TOO_LARGE', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: "the merchant's x402 challenge is too large for Haven to store, and request mode pays only from the stored copy; nothing was created" }, expect: { next_action: 'stop_and_tell_user', ...OMIT("the merchant's x402 challenge is too large for Haven to store, and request mode pays only from the stored copy; nothing was created") } },
  { site: 'errors.ts egressRefusalBeforeIntent: url target (plain-HTTP x402)', base: { code: 'MERCHANT_EGRESS_REFUSED', message: 'm', statusCode: 400 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the merchant’s public https URL as url (no IP literals, no localhost or internal names); nothing was funded or signed' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call with the merchant’s public https URL as url (no IP literals, no localhost or internal names); nothing was funded or signed') } },
  { site: 'errors.ts egressRefusalBeforeIntent: merchant_url target (MCP-tool purchase)', base: { code: 'MERCHANT_EGRESS_REFUSED', message: 'm', statusCode: 400 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the merchant’s public https URL as merchant_url (no IP literals, no localhost or internal names); nothing was funded or signed' }, expect: { next_action: 'retry_with_explicit_context', ...OMIT('re-call with the merchant’s public https URL as merchant_url (no IP literals, no localhost or internal names); nothing was funded or signed') } },
  { site: 'errors.ts egressRefusalBeforeIntent: catalog target (no URL argument)', base: { code: 'MERCHANT_EGRESS_REFUSED', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'this catalog entry’s merchant URL is refused by the hosted egress policy, and no argument here can change it; pick another catalog entry. Nothing was funded or signed' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('this catalog entry’s merchant URL is refused by the hosted egress policy, and no argument here can change it; pick another catalog entry. Nothing was funded or signed') } },
  // #3774: an erc7710 payment reported through haven_report_x402_outcome gets a typed refusal naming the tool that records its settlement, the caller's hash carried over.
  { site: 'plain-http-x402.ts report outcome: erc7710 accepted (report settlement evidence)', base: { code: 'ERC7710_REPORT_SETTLEMENT_EVIDENCE', message: 'm', statusCode: 409, paymentId: 'pay_1' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: 'haven_report_settlement_evidence', nextArguments: { payment_id: 'pay_1', settlement_tx_hash: '0x' + 'ab'.repeat(32) } }, expect: { next_action: 'retry_with_explicit_context', ...HOSTED('haven_report_settlement_evidence'), next_arguments: { payment_id: 'pay_1', settlement_tx_hash: '0x' + 'ab'.repeat(32) } } },
  // #5199: a call_failed report Haven refuses because it does not know the payment's settlement names the status read.
  { site: 'plain-http-x402.ts report outcome: call_failed, settlement not verified', base: { code: 'CALL_FAILED_SETTLEMENT_NOT_VERIFIED', message: 'm', statusCode: 409, paymentId: 'pay_1' }, step: { nextAction: A.CheckStatusLater, ...paymentStatusHandoff('pay_1') }, expect: { next_action: 'check_status_later', ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  // #5241: an accepted report whose answer is a failed call hands back the same call as call_failed.
  { site: 'plain-http-x402.ts report outcome: accepted refused, the answer is a failed call', base: { code: 'ACCEPTED_OUTCOME_IS_CALL_FAILED', message: 'm', statusCode: 400, paymentId: 'pay_1' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: 'haven_report_x402_outcome', nextArguments: { payment_id: 'pay_1', outcome: 'call_failed', merchant_status: 200, merchant_body: '{"error":"upstream_failed_after_settlement","payment":{"tx_hash":"0x' + 'cd'.repeat(32) + '"}}', settlement_tx_hash: '0x' + 'cd'.repeat(32), payment_header: 'aGVhZGVy' } }, expect: { next_action: 'retry_with_explicit_context', ...HOSTED('haven_report_x402_outcome'), next_arguments: { payment_id: 'pay_1', outcome: 'call_failed', merchant_status: 200, merchant_body: '{"error":"upstream_failed_after_settlement","payment":{"tx_hash":"0x' + 'cd'.repeat(32) + '"}}', settlement_tx_hash: '0x' + 'cd'.repeat(32), payment_header: 'aGVhZGVy' } } },
  // #5241: any other answer that is not a delivery names the status read, never a payment tool or the sweep.
  { site: 'plain-http-x402.ts report outcome: accepted refused, the answer is not a delivery', base: { code: 'ACCEPTED_OUTCOME_NOT_A_DELIVERY', message: 'm', statusCode: 400, paymentId: 'pay_1' }, step: { nextAction: A.CheckStatusLater, ...paymentStatusHandoff('pay_1') }, expect: { next_action: 'check_status_later', ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts report outcome: erc7710 rejected (verify settlement before re-quoting)', base: { code: 'ERC7710_OUTCOME_NOT_REPORTABLE', message: 'm', statusCode: 409, paymentId: 'pay_1' }, step: { nextAction: A.CheckStatusLater, ...paymentStatusHandoff('pay_1') }, expect: { next_action: 'check_status_later', ...HOSTED('haven_get_payment_status'), next_arguments: { payment_id: 'pay_1' } } },
  { site: 'plain-http-x402.ts pay request mode: probe refused (probeRefusal)', base: { code: 'X402_PROBE_REDIRECT_REFUSED', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant request could not be probed under the egress policy; nothing was created, so there is nothing to resume' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant request could not be probed under the egress policy; nothing was created, so there is nothing to resume') } },
  { site: 'plain-http-x402.ts pay: erc7710-only merchant on a 3009 account', base: { code: 'ERC7710_ONLY', message: 'm', statusCode: 400, suggestedTool: 'haven_quote_x402' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_SUG }, expect: { next_action: 'stop_and_tell_user', suggested_tool: 'haven_quote_x402', ...OMIT(STOP_SUG) } },
  { site: 'plain-http-x402.ts resume: insecure target', base: { code: 'INSECURE_RETRY_TARGET', message: 'm', statusCode: 400, paymentId: 'pay_1', phase: 'funded_but_unsettled', suggestedTool: 'haven_get_payment_status' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: 're-call with the https URL you originally quoted as url; the status and sweep exits are in the message' }, expect: { next_action: 'retry_with_explicit_context', suggested_tool: 'haven_get_payment_status', ...OMIT('re-call with the https URL you originally quoted as url; the status and sweep exits are in the message') } },
  { site: 'cap-price.ts invalid max_amount', base: { code: 'INVALID_MAX_AMOUNT', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'cap-price.ts price exceeds max', base: { code: F.PriceExceedsMax, message: 'm', statusCode: 402 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'cap-price.ts both caps supplied', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'cap-price.ts invalid human cap', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'cap-price.ts unknown asset decimals', base: { code: F.MaxAmountUnconvertible, message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'cap-price.ts human cap too precise', base: { code: F.MaxAmountUnconvertible, message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'cap-price.ts rail cannot settle erc7710', base: { code: 'RAIL_UNSUPPORTED', message: 'm', statusCode: 403, suggestedTool: 'haven_get_agent' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_SUG }, expect: { next_action: 'stop_and_tell_user', suggested_tool: 'haven_get_agent', ...OMIT(STOP_SUG) } },
  { site: 'state-direct-recovery.ts check_funds: both-or-neither amount', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'state-direct-recovery.ts check_funds: unrecognised token address', base: { code: F.MaxAmountUnconvertible, message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'state-direct-recovery.ts check_funds: symbol resolves to no or several allowances (#3213)', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: 'haven_get_allowances', nextArguments: {} }, expect: { next_action: 'retry_with_explicit_context', next_tool: 'mcp__haven__haven_get_allowances', next_tool_server: 'haven', next_tool_name: 'haven_get_allowances', next_tool_server_role: 'hosted', next_arguments: {} } },
  { site: 'state-direct-recovery.ts check_funds: human cap too precise', base: { code: F.MaxAmountUnconvertible, message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP }, expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP) } },
  { site: 'catalog-entry.ts not found', base: { code: 'CATALOG_ENTRY_NOT_FOUND', message: 'm', statusCode: 404, suggestedTool: 'haven_discover_tools' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_SUG }, expect: { next_action: 'stop_and_tell_user', suggested_tool: 'haven_discover_tools', ...OMIT(STOP_SUG) } },
  { site: 'catalog-entry.ts unusable', base: { code: 'CATALOG_ENTRY_UNUSABLE', message: 'm', statusCode: 409, suggestedTool: 'haven_pay_mcp_tool' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_SUG }, expect: { next_action: 'stop_and_tell_user', suggested_tool: 'haven_pay_mcp_tool', ...OMIT(STOP_SUG) } },
  // #3423 item 1: an http catalog row hands off to haven_quote_x402, not the mcp-only haven_pay_mcp_tool fallback above.
  { site: 'catalog-entry.ts http row', base: { code: 'CATALOG_ENTRY_UNUSABLE', message: 'm', statusCode: 409, suggestedTool: 'haven_quote_x402' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: 'haven_quote_x402', nextArguments: { url: 'https://merchant.example/paid' } }, expect: { next_action: 'retry_with_explicit_context', suggested_tool: 'haven_quote_x402', next_tool: 'mcp__haven__haven_quote_x402', next_tool_server: 'haven', next_tool_name: 'haven_quote_x402', next_tool_server_role: 'hosted', next_arguments: { url: 'https://merchant.example/paid' } } },
  // #5252: the same refusal for a row that declares a method and an example body.
  { site: 'catalog-entry.ts http row with a declared call', base: { code: 'CATALOG_ENTRY_UNUSABLE', message: 'm', statusCode: 409, suggestedTool: 'haven_quote_x402' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: 'haven_quote_x402', nextArguments: { url: 'https://merchant.example/paid', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"symbol":"BTC"}' } }, expect: { next_action: 'retry_with_explicit_context', suggested_tool: 'haven_quote_x402', next_tool: 'mcp__haven__haven_quote_x402', next_tool_server: 'haven', next_tool_name: 'haven_quote_x402', next_tool_server_role: 'hosted', next_arguments: { url: 'https://merchant.example/paid', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"symbol":"BTC"}' } } },
  // #3834: an out-of-gas refusal names the operator top-up, not a retry interval; the generic row below keeps every other reason_code.
  { site: 'mcp-context.ts merchant not ready: settlement wallet out of gas', base: { code: 'MERCHANT_NOT_READY', message: 'm', statusCode: 503, retryWithNewQuote: true }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: "the merchant's operator must top up its settlement wallet first; re-quote after that" }, expect: { next_action: 'stop_and_tell_user', ...OMIT("the merchant's operator must top up its settlement wallet first; re-quote after that") } },
  { site: 'mcp-context.ts merchant not ready', base: { code: 'MERCHANT_NOT_READY', message: 'm', statusCode: 503, retryWithNewQuote: true }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the merchant needs to recover first; re-quote after retry_after_s' }, expect: { next_action: 'stop_and_tell_user', ...OMIT('the merchant needs to recover first; re-quote after retry_after_s') } },
  // #5198: the kit's pre-payment check refusal (#5184) — one site, two reasons.
  { site: 'mcp-context.ts merchant check refused: final for this target', base: { code: 'MERCHANT_CHECK_REFUSED', message: 'm', statusCode: 400 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: "the merchant's own check refused this target; this call created nothing, and the same request would be refused again" }, expect: { next_action: 'stop_and_tell_user', ...OMIT("the merchant's own check refused this target; this call created nothing, and the same request would be refused again") } },
  { site: 'mcp-context.ts merchant check refused: the check did not answer', base: { code: 'MERCHANT_CHECK_REFUSED', message: 'm', statusCode: 400, retryWithNewQuote: true }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: "the merchant's own check did not answer; this call created nothing, so re-quote later" }, expect: { next_action: 'stop_and_tell_user', ...OMIT("the merchant's own check did not answer; this call created nothing, so re-quote later") } },
  { site: 'mcp-context.ts insecure merchant url', base: { code: 'INSECURE_RETRY_TARGET', message: 'm', statusCode: 400 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: "re-call with the merchant's https URL as merchant_url; nothing was funded or signed" }, expect: { next_action: 'retry_with_explicit_context', ...OMIT("re-call with the merchant's https URL as merchant_url; nothing was funded or signed") } },
  { site: 'mcp-context.ts mcp_transport unrecognised', base: { code: 'INVALID_INPUT', message: 'm', statusCode: 400, status: 'invalid_input', phase: 'not_started', rail: 'x402' }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RETRY }, expect: { next_action: 'retry_with_explicit_context', ...OMIT(RETRY) } },
  // #3214: the four GENERIC normalizeError branches — no HostedToolError site; `thrown` is what the test throws.
  { site: 'errors.ts normalizeError: HavenApiError 5xx', base: { code: 'API_ERROR', message: 'Expected an x402 quote response with HTTP 402, got HTTP 500.', statusCode: 500 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RETRY_API }, thrown: new HavenApiError('Expected an x402 quote response with HTTP 402, got HTTP 500.', 500), expect: { next_action: 'retry_with_explicit_context', ...OMIT(RETRY_API) } },
  // #3416: the typed chain-unavailable 503 is a stop, not the 5xx retry above.
  { site: 'errors.ts normalizeError: rail unavailable for chain (typed 503)', base: { code: 'RAIL_UNAVAILABLE_FOR_CHAIN', message: 'cannot serve chain 84532', statusCode: 503 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: RAIL_UNAVAILABLE_OMITTED_REASON }, thrown: new HavenApiError('cannot serve chain 84532', 503, { error_code: 'rail_unavailable_for_chain', chain_id: 84532 }), expect: { next_action: 'stop_and_tell_user', ...OMIT(RAIL_UNAVAILABLE_OMITTED_REASON) } },
  // #3500: the typed task-budget 403 names its own code and reason, not the generic 4xx API_ERROR below.
  { site: 'errors.ts normalizeError: task budget exceeded (typed 403)', base: { code: 'TASK_BUDGET_EXCEEDED', message: 'task budget spent', statusCode: 403 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: TASK_BUDGET_EXCEEDED_OMITTED_REASON }, thrown: new HavenApiError('task budget spent', 403, { error_code: 'task_budget_exceeded', task_budget_id: 'tb_1', remaining_atomic: '0' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(TASK_BUDGET_EXCEEDED_OMITTED_REASON) } },
  // #4468: the ten payment-scope refusals. Each is its own typed code with the
  // backend's `error_code` relayed and `stop_and_tell_user` kept — the agent
  // may never re-make the payment without the id on its own (#3378).
  { site: 'errors.ts normalizeError: task budget not found (typed 404)', base: { code: 'TASK_BUDGET_NOT_FOUND', message: 'Task budget not found', statusCode: 404 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_not_found }, thrown: paymentScopeRefusal('task_budget_not_found', 'Task budget not found'), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_not_found) } },
  { site: 'errors.ts normalizeError: task budget not open (typed 409)', base: { code: 'TASK_BUDGET_NOT_OPEN', message: 'Task budget is not open (closed, closing, pending, or expired)', statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_not_open }, thrown: paymentScopeRefusal('task_budget_not_open', 'Task budget is not open (closed, closing, pending, or expired)'), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_not_open) } },
  { site: 'errors.ts normalizeError: task budget token mismatch (typed 409)', base: { code: 'TASK_BUDGET_TOKEN_MISMATCH', message: "This payment's token does not match the task budget's token", statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_token_mismatch }, thrown: paymentScopeRefusal('task_budget_token_mismatch', "This payment's token does not match the task budget's token"), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_token_mismatch) } },
  { site: 'errors.ts normalizeError: task budget recipient mismatch (typed 409)', base: { code: 'TASK_BUDGET_RECIPIENT_MISMATCH', message: "This payment's recipient does not match the task budget's pinned recipient", statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_recipient_mismatch }, thrown: paymentScopeRefusal('task_budget_recipient_mismatch', "This payment's recipient does not match the task budget's pinned recipient"), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_recipient_mismatch) } },
  { site: 'errors.ts normalizeError: task budget parent mismatch (typed 409)', base: { code: 'TASK_BUDGET_PARENT_MISMATCH', message: 'The task budget was not carved from the budget delegation selected for this payment', statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_parent_mismatch }, thrown: paymentScopeRefusal('task_budget_parent_mismatch', 'The task budget was not carved from the budget delegation selected for this payment'), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.task_budget_parent_mismatch) } },
  { site: 'errors.ts normalizeError: sub-budget not found (typed 404)', base: { code: 'SUB_BUDGET_NOT_FOUND', message: 'Sub-budget not found', statusCode: 404 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_not_found }, thrown: paymentScopeRefusal('sub_budget_not_found', 'Sub-budget not found'), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_not_found) } },
  { site: 'errors.ts normalizeError: sub-budget not open (typed 409)', base: { code: 'SUB_BUDGET_NOT_OPEN', message: 'Sub-budget is not open (closed, closing, pending, or expired)', statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_not_open }, thrown: paymentScopeRefusal('sub_budget_not_open', 'Sub-budget is not open (closed, closing, pending, or expired)'), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_not_open) } },
  { site: 'errors.ts normalizeError: sub-budget token mismatch (typed 409)', base: { code: 'SUB_BUDGET_TOKEN_MISMATCH', message: "This payment's token does not match the sub-budget's token", statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_token_mismatch }, thrown: paymentScopeRefusal('sub_budget_token_mismatch', "This payment's token does not match the sub-budget's token"), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_token_mismatch) } },
  { site: 'errors.ts normalizeError: sub-budget recipient mismatch (typed 409)', base: { code: 'SUB_BUDGET_RECIPIENT_MISMATCH', message: "This payment's recipient does not match the sub-budget's pinned recipient", statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_recipient_mismatch }, thrown: paymentScopeRefusal('sub_budget_recipient_mismatch', "This payment's recipient does not match the sub-budget's pinned recipient"), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_recipient_mismatch) } },
  { site: 'errors.ts normalizeError: sub-budget parent mismatch (typed 409)', base: { code: 'SUB_BUDGET_PARENT_MISMATCH', message: "The sub-budget's chain is broken", statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_parent_mismatch }, thrown: paymentScopeRefusal('sub_budget_parent_mismatch', "The sub-budget's chain is broken"), expect: { next_action: 'stop_and_tell_user', ...OMIT(PAYMENT_SCOPE_REFUSAL_REASONS.sub_budget_parent_mismatch) } },
  // #4468 sibling: a new task budget whose cap exceeds the parent's remaining, unreserved amount — the three atomic figures ride the refusal.
  { site: 'errors.ts normalizeError: task budget exceeds remaining (typed 409)', base: { code: 'TASK_BUDGET_EXCEEDS_REMAINING', message: "This task budget's cap exceeds the parent budget's remaining, unreserved amount", statusCode: 409 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: TASK_BUDGET_EXCEEDS_REMAINING_OMITTED_REASON }, thrown: new HavenApiError("This task budget's cap exceeds the parent budget's remaining, unreserved amount", 409, { error_code: 'task_budget_exceeds_remaining', remaining_atomic: '500', reserved_atomic: '200', requested_atomic: '1000' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(TASK_BUDGET_EXCEEDS_REMAINING_OMITTED_REASON) } },
  // #4468: the two close codes on haven_submit's TASK-budget path — the handler knows the id, so the step names haven_close_task_budget with it (the sub-budget path's #3506 shape).
  { site: 'state-direct-recovery.ts haven_submit task budget: close needs reprepare', base: { code: 'CLOSE_NEEDS_REPREPARE', message: 'm', statusCode: 409 }, step: { nextAction: A.SignAndSubmitPayment, nextTool: 'haven_close_task_budget', nextArguments: { task_budget_id: 'tb_1' } }, expect: { next_action: 'sign_and_submit_payment', ...HOSTED('haven_close_task_budget'), next_arguments: { task_budget_id: 'tb_1' } } },
  { site: 'state-direct-recovery.ts haven_submit task budget: close outcome unconfirmed', base: { code: 'CLOSE_OUTCOME_UNCONFIRMED', message: 'm', statusCode: 502 }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_close_task_budget', nextArguments: { task_budget_id: 'tb_1' } }, expect: { next_action: 'check_status_later', ...HOSTED('haven_close_task_budget'), next_arguments: { task_budget_id: 'tb_1' } } },
  // #3504: the typed delegation-budget 403 keeps the backend's own fund_account_or_raise_allowance step and figures, not the generic 4xx API_ERROR below.
  { site: 'errors.ts normalizeError: delegation budget exceeded (typed 403)', base: { code: 'DELEGATION_BUDGET_EXCEEDED', message: 'period budget exceeded', statusCode: 403 }, step: { nextAction: A.FundAccountOrRaiseAllowance, nextTool: null, nextToolOmittedReason: DELEGATION_BUDGET_EXCEEDED_OMITTED_REASON }, thrown: new HavenApiError('period budget exceeded', 403, { error_code: 'delegation_budget_exceeded', phase: 'insufficient_funds', next_action: 'fund_account_or_raise_allowance', rail: 'x402', remaining_atomic: '500', shortfall_atomic: '500' }), expect: { next_action: 'fund_account_or_raise_allowance', ...OMIT(DELEGATION_BUDGET_EXCEEDED_OMITTED_REASON) } },
  // #4458: the typed delegation-EXPIRED 403 — the same taxonomy step, but the owner sets a NEW budget; the reason never says "wait for the period to reset".
  { site: 'errors.ts normalizeError: delegation expired (typed 403)', base: { code: 'DELEGATION_EXPIRED', message: 'this budget ended on 2026-10-23', statusCode: 403 }, step: { nextAction: A.FundAccountOrRaiseAllowance, nextTool: null, nextToolOmittedReason: DELEGATION_EXPIRED_OMITTED_REASON }, thrown: new HavenApiError('this budget ended on 2026-10-23', 403, { error_code: 'delegation_expired', phase: 'insufficient_funds', next_action: 'fund_account_or_raise_allowance', rail: 'x402', remaining_atomic: '0', budget_ended_at: '2026-10-23T00:00:00.000Z' }), expect: { next_action: 'fund_account_or_raise_allowance', ...OMIT(DELEGATION_EXPIRED_OMITTED_REASON) } },
  // #4458: the catalog prepare preflight's own typed refusal for an ENDED budget (step 6), thrown before any funding intent.
  { site: 'catalog-purchase.ts prepare: budget ended', base: { code: 'DELEGATION_EXPIRED', message: 'm', statusCode: 403, suggestedTool: 'haven_get_allowances' }, step: { nextAction: A.FundAccountOrRaiseAllowance, nextTool: null, nextToolOmittedReason: DELEGATION_EXPIRED_OMITTED_REASON }, expect: { next_action: 'fund_account_or_raise_allowance', suggested_tool: 'haven_get_allowances', ...OMIT(DELEGATION_EXPIRED_OMITTED_REASON) } },
  // #3564: the typed submission_outcome_unknown 502 is a POLL, not the 5xx retry below — the backend books the intent outcome-pending (never failed), so the status read IS the follow-up. With the body's payment_id the step names haven_get_payment_status with the id; without it, the reason says why no new payment may be created and the user checks the account's activity.
  { site: 'errors.ts normalizeError: submission outcome unknown (typed 502, payment_id known)', base: { code: 'SUBMISSION_OUTCOME_UNKNOWN', message: 'on-chain submission outcome unknown', statusCode: 502 }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, thrown: new HavenApiError('on-chain submission outcome unknown', 502, { error_code: 'submission_outcome_unknown', payment_id: 'pay_1', user_op_hash: '0x' + 'cd'.repeat(32) }), expect: { next_action: 'check_status_later', ...STATUS('pay_1') } },
  { site: 'errors.ts normalizeError: submission outcome unknown (typed 502, no payment_id)', base: { code: 'SUBMISSION_OUTCOME_UNKNOWN', message: 'on-chain submission outcome unknown', statusCode: 502 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: SUBMISSION_OUTCOME_UNKNOWN_OMITTED_REASON }, thrown: new HavenApiError('on-chain submission outcome unknown', 502, { error_code: 'submission_outcome_unknown' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(SUBMISSION_OUTCOME_UNKNOWN_OMITTED_REASON) } },
  // #5035: a delegate sweep broadcast but not yet confirmed. A sweep has no payment_id, so the status read is the sweep tool itself — called with no arguments it answers the in-flight sweep's state. Never a new prepare, never a second payment.
  { site: 'errors.ts normalizeError: sweep outcome unknown (typed 409, #5035)', base: { code: 'SWEEP_OUTCOME_UNKNOWN', message: 'Sweep was broadcast but its outcome is not confirmed yet — it may still land.', statusCode: 409 }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_sweep_delegate', nextArguments: {} }, thrown: new HavenApiError('Sweep was broadcast but its outcome is not confirmed yet — it may still land.', 409, { error: 'Sweep was broadcast but its outcome is not confirmed yet — it may still land.', error_code: 'sweep_outcome_unknown', tx_hash: '0x' + 'ef'.repeat(32) }), expect: { next_action: 'check_status_later', ...HOSTED('haven_sweep_delegate'), next_arguments: {} } },
  // #4826: an x402 authorize replay whose idempotency key belongs to a `submitted` payment. The payment is in flight, so the step is the status read — never a retry and never a second authorize.
  { site: 'errors.ts normalizeError: payment already submitted (typed 409, #4826)', base: { code: 'PAYMENT_ALREADY_SUBMITTED', message: 'This idempotency key already authorized a payment that is submitted — read its status with haven_get_payment_status and do not authorize again.', statusCode: 409 }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, thrown: new HavenApiError('This idempotency key already authorized a payment that is submitted — read its status with haven_get_payment_status and do not authorize again.', 409, { error: 'This idempotency key already authorized a payment that is submitted — read its status with haven_get_payment_status and do not authorize again.', error_code: 'payment_already_submitted', payment_id: 'pay_1', status: 'submitted' }), expect: { next_action: 'check_status_later', ...STATUS('pay_1') } },
  // #3494 review round 1 (S1): the account rejected this PAYMENT during
  // validation, but not its signature — never names the signer.
  { site: 'errors.ts normalizeError: account validation failed, not a signature cause (typed 502)', base: { code: 'ACCOUNT_VALIDATION_FAILED', message: 'the account rejected this payment during on-chain validation', statusCode: 502 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: ACCOUNT_VALIDATION_FAILED_OMITTED_REASON }, thrown: new HavenApiError('the account rejected this payment during on-chain validation', 502, { error_code: 'account_validation_failed' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(ACCOUNT_VALIDATION_FAILED_OMITTED_REASON) } },
  // #3494: the typed signature-rejected 502 (`POST /payments/:id/sign`, AA24 only — see errors.ts's own doc comment) is a stop, naming its own code — not the generic 5xx retry-once branch above.
  { site: 'errors.ts normalizeError: signature rejected (typed 502)', base: { code: 'SIGNATURE_REJECTED', message: 'the account rejected this signature during on-chain validation', statusCode: 502 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: SIGNATURE_REJECTED_OMITTED_REASON }, thrown: new HavenApiError('the account rejected this signature during on-chain validation', 502, { error_code: 'signature_rejected' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(SIGNATURE_REJECTED_OMITTED_REASON) } },
  { site: 'errors.ts normalizeError: prepare reverted (typed 502, #3609)', base: { code: 'PREPARE_REVERTED', message: 'The payment reverted during on-chain simulation', statusCode: 502 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: PREPARE_REVERTED_OMITTED_REASON }, thrown: new HavenApiError('The payment reverted during on-chain simulation', 502, { error_code: 'prepare_reverted', refusal_reason: 'delegation_expired', revert_reason: 'TimestampEnforcer:expired-delegation' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(PREPARE_REVERTED_OMITTED_REASON) } },
  // #3731: a `revert_cause: insufficient_balance` body is a FUNDING case — the real remedy, not the caveat text.
  { site: 'errors.ts normalizeError: prepare reverted, insufficient balance (typed 502, #3731)', base: { code: 'PREPARE_REVERTED', message: 'The account does not hold enough of the token for this payment', statusCode: 502 }, step: { nextAction: A.FundAccountOrRaiseAllowance, nextTool: null, nextToolOmittedReason: PREPARE_REVERTED_FUNDING_OMITTED_REASON }, thrown: new HavenApiError('The account does not hold enough of the token for this payment', 502, { error_code: 'prepare_reverted', refusal_reason: 'onchain_revert', revert_reason: 'ERC20: transfer amount exceeds balance', revert_cause: 'insufficient_balance' }), expect: { next_action: 'fund_account_or_raise_allowance', ...OMIT(PREPARE_REVERTED_FUNDING_OMITTED_REASON) } },
  // #3494, review round 2 (N3): every other `POST /payments/:id/sign` on-chain/bundler failure, INCLUDING a SubmittedUserOpFailedError whose op executed and reverted (a KNOWN, confirmed outcome — never submission_outcome_unknown) — still a stop (the intent already failed), not the generic 5xx retry-once branch above.
  { site: 'errors.ts normalizeError: onchain execution failed (typed 502)', base: { code: 'ONCHAIN_EXECUTION_FAILED', message: 'On-chain execution failed', statusCode: 502 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: ONCHAIN_EXECUTION_FAILED_OMITTED_REASON }, thrown: new HavenApiError('On-chain execution failed', 502, { error_code: 'onchain_execution_failed' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(ONCHAIN_EXECUTION_FAILED_OMITTED_REASON) } },
  { site: 'identity-gate.ts requireAgentIdentity: key not accepted (401)', base: { code: 'AGENT_IDENTITY_UNVERIFIED', message: 'm', statusCode: 401 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: AGENT_IDENTITY_UNVERIFIED_OMITTED_REASON }, expect: { next_action: 'stop_and_tell_user', ...OMIT(AGENT_IDENTITY_UNVERIFIED_OMITTED_REASON) } },
  { site: 'errors.ts normalizeError: HavenApiError 4xx', base: { code: 'API_ERROR', message: 'refused as made', statusCode: 404 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_API }, thrown: new HavenApiError('refused as made', 404), expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP_API) } },
  { site: 'errors.ts normalizeError: HavenApiError no answer on a read (#4470)', base: { code: 'API_ERROR', message: 'Request to /machine-payments/agent timed out', statusCode: 408 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: NO_ANSWER_READ }, thrown: new HavenApiError('Request to /machine-payments/agent timed out', 408, undefined, undefined, { kind: 'no_answer', method: 'GET' }), expect: { next_action: 'retry_with_explicit_context', ...OMIT(NO_ANSWER_READ) } },
  { site: 'errors.ts normalizeError: HavenApiError no answer on a write (#4470)', base: { code: 'API_ERROR', message: 'Request to /x402/pay_1/settle failed: fetch failed', statusCode: 0 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: NO_ANSWER_WRITE }, thrown: new HavenApiError('Request to /x402/pay_1/settle failed: fetch failed', 0, undefined, undefined, { kind: 'no_answer', method: 'POST' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(NO_ANSWER_WRITE) } },
  { site: 'errors.ts normalizeError: HavenApiError deterministic (#4470)', base: { code: 'API_ERROR', message: 'No sign_hash returned from x402/authorize', statusCode: 500 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: DETERMINISTIC_API }, thrown: HavenApiError.deterministic('No sign_hash returned from x402/authorize', 500), expect: { next_action: 'stop_and_tell_user', ...OMIT(DETERMINISTIC_API) } },
  { site: 'mcp-context.ts submit: no answer, outcome unknown (#4470)', base: { code: 'NO_ANSWER_OUTCOME_UNKNOWN', message: 'm', statusCode: 0, paymentId: 'pay_1', suggestedTool: 'haven_get_payment_status' }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, expect: { next_action: 'check_status_later', suggested_tool: 'haven_get_payment_status', ...STATUS('pay_1') } },
  { site: 'paid-mcp-completion.ts funding confirmation unknown (#4470)', base: { code: 'FUNDING_CONFIRMATION_UNKNOWN', message: 'm', statusCode: 504, paymentId: 'pay_1', rail: 'x402', suggestedTool: 'haven_get_payment_status' }, step: { nextAction: A.CheckStatusLater, nextTool: 'haven_get_payment_status', nextArguments: { payment_id: 'pay_1' } }, expect: { next_action: 'check_status_later', suggested_tool: 'haven_get_payment_status', ...STATUS('pay_1') } },
  { site: 'paid-mcp-completion.ts funding reverted (#4470)', base: { code: 'FUNDING_REVERTED', message: 'm', statusCode: 502, paymentId: 'pay_1', rail: 'x402' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: FUNDING_REVERTED }, expect: { next_action: 'stop_and_tell_user', ...OMIT(FUNDING_REVERTED) } },
  { site: 'errors.ts normalizeError: HavenError', base: { code: 'CONFIG_ERROR', message: 'cfg broke', statusCode: 500 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_HAVEN }, thrown: new HavenError('cfg broke', 'CONFIG_ERROR', 500), expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP_HAVEN) } },
  { site: 'errors.ts normalizeError: UNKNOWN_ERROR (thrown non-Error)', base: { code: 'UNKNOWN_ERROR', message: 'a string failure' }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_UNKNOWN }, thrown: 'a string failure', expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP_UNKNOWN) } },
  // #4828: a 429 is a rate limit, not a refusal as made. One fixture per row of
  // the issue's table, each body copied from the sending statement, plus the
  // two pins the issue asks for (a JSON 503 and a second 4xx).
  { site: 'errors.ts normalizeError: plugin rate limit (429)', base: { code: 'API_ERROR', message: 'Rate limit exceeded, retry in 1 minute', statusCode: 429 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RATE_LIMITED }, thrown: new HavenApiError('Rate limit exceeded, retry in 1 minute', 429, { error: 'Rate limit exceeded, retry in 1 minute', statusCode: 429 }), expect: { next_action: 'retry_with_explicit_context', ...OMIT(RATE_LIMITED) } },
  { site: 'errors.ts normalizeError: hourly x402 cap (429, retry_after_seconds)', base: { code: 'API_ERROR', message: 'Rate limit exceeded: max 60 x402 payments per hour', statusCode: 429 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RATE_LIMITED }, thrown: new HavenApiError('Rate limit exceeded: max 60 x402 payments per hour', 429, { error: 'Rate limit exceeded: max 60 x402 payments per hour', retry_after_seconds: 60 }), expect: { next_action: 'retry_with_explicit_context', retry_after_seconds: 60, ...OMIT(RATE_LIMITED) } },
  { site: 'errors.ts normalizeError: catalog submission queue full (429)', base: { code: 'API_ERROR', message: 'The submission queue is full, try again later', statusCode: 429 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RATE_LIMITED }, thrown: new HavenApiError('The submission queue is full, try again later', 429, { error: 'The submission queue is full, try again later' }), expect: { next_action: 'retry_with_explicit_context', ...OMIT(RATE_LIMITED) } },
  { site: 'errors.ts normalizeError: sponsorship budget, account deploy (typed 429)', base: { code: 'API_ERROR', message: 'Relayer budget exceeded: more than 10 hybrid_deploy operations in 1440 minutes. This protects the shared gas sponsor — wait and retry, or contact Haven if this is organic volume.', statusCode: 429 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: RELAYER_BUDGET_EXCEEDED }, thrown: new HavenApiError('Relayer budget exceeded: more than 10 hybrid_deploy operations in 1440 minutes. This protects the shared gas sponsor — wait and retry, or contact Haven if this is organic volume.', 429, { error: 'Relayer budget exceeded: more than 10 hybrid_deploy operations in 1440 minutes. This protects the shared gas sponsor — wait and retry, or contact Haven if this is organic volume.', error_code: 'relayer_budget_exceeded' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(RELAYER_BUDGET_EXCEEDED) } },
  { site: 'errors.ts normalizeError: sponsorship budget, sweep (typed 429)', base: { code: 'API_ERROR', message: 'Relayer budget exceeded: more than 30 sweep operations in 60 minutes. This protects the shared gas sponsor — wait and retry, or contact Haven if this is organic volume.', statusCode: 429 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: RELAYER_BUDGET_EXCEEDED }, thrown: new HavenApiError('Relayer budget exceeded: more than 30 sweep operations in 60 minutes. This protects the shared gas sponsor — wait and retry, or contact Haven if this is organic volume.', 429, { error: 'Relayer budget exceeded: more than 30 sweep operations in 60 minutes. This protects the shared gas sponsor — wait and retry, or contact Haven if this is organic volume.', error_code: 'relayer_budget_exceeded' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(RELAYER_BUDGET_EXCEEDED) } },
  { site: 'errors.ts normalizeError: merchant 429 on the unpaid MCP probe (status-only)', base: { code: 'API_ERROR', message: 'Expected an x402 quote response with HTTP 402, got HTTP 429.', statusCode: 429 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RATE_LIMITED }, thrown: new HavenApiError('Expected an x402 quote response with HTTP 402, got HTTP 429.', 429), expect: { next_action: 'retry_with_explicit_context', ...OMIT(RATE_LIMITED) } },
  { site: 'errors.ts normalizeError: HavenApiError JSON 503', base: { code: 'API_ERROR', message: 'upstream unavailable', statusCode: 503 }, step: { nextAction: A.RetryWithExplicitContext, nextTool: null, nextToolOmittedReason: RETRY_API }, thrown: new HavenApiError('upstream unavailable', 503, { error: 'upstream unavailable' }), expect: { next_action: 'retry_with_explicit_context', ...OMIT(RETRY_API) } },
  { site: 'errors.ts normalizeError: HavenApiError second 4xx (422)', base: { code: 'API_ERROR', message: 'unprocessable', statusCode: 422 }, step: { nextAction: A.StopAndTellUser, nextTool: null, nextToolOmittedReason: STOP_API }, thrown: new HavenApiError('unprocessable', 422, { error: 'unprocessable' }), expect: { next_action: 'stop_and_tell_user', ...OMIT(STOP_API) } },
]

