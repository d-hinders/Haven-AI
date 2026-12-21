/**
 * Machine-payment evidence recording + attach orchestration (#997, epic #980
 * M4). Extracted verbatim from `lib/machine-payment-evidence.ts`:
 * `recordMachinePaymentEvidenceBase` (the settlement-time base row, #956),
 * `attachMachinePaymentEvidence` (the agent-reported proof attach, first-
 * write-wins on `proof_status` via the repository's sticky `CASE`), and
 * `reconcileDelegateResidueAfterSettlement` (#716). `isProtocolPaymentRail`
 * now lives in `rail-dispatch.ts` alongside the module's other protocol-rail
 * checks — everything else here is unchanged.
 *
 * Also holds the HTTP-adjacent orchestration `routes/machine-payments.ts`
 * used to do inline: `mapEvidence` (proof-header-safe serialization shared by
 * `GET /receipts` and `POST /evidence`), the receipts-list read, and the
 * marker-to-HTTP-status mapping for `attachEvidenceHandler` — the route keeps
 * only request-shape validation and `reply.code(...).send(...)`.
 */
import {
  attachEvidenceProof,
  backfillPurchaseGroupParent,
  findEvidenceForIntent,
  findEvidenceProofsForIntent,
  findIntentEvidenceSource,
  findIntentForEvidenceScoped,
  findPurchaseGroupMembers,
  getIntentSettlementFields,
  insertResidueEvent,
  listEvidenceReceiptsForAgent,
  countEvidenceReceiptsForAgent,
  receiptCursorResolvesForAgent,
  resolveCallFailedForPayment,
  resolveReconciliationForPayment,
  setEvidenceDeliveryReference,
  setEvidencePurchaseGroup,
  upsertEvidenceBase,
  type IntentSettlementFields,
} from '../../infra/repositories/machine-payments.js'
import { findAgentDelegateAddress } from '../../infra/repositories/agents.js'
import { buyerPartyFromJoin, type ViesStatus } from '../../infra/repositories/owner-company-details.js'
import { config } from '../../config.js'
import { getBookTimeCapture } from '../../infra/fiat-values.js'
import { getTokenBalance } from '../../infra/chain/relayer-reads.js'
import { quoteFee, recordSettledFee } from '../fee/index.js'
import { feedSettledPaymentBestEffort } from '../accounting/index.js'
import { isProtocolPaymentRail } from './rail-dispatch.js'
import { machineMetadataObjectOrEmpty, settlementSchemeOfStrict } from '../../domain/machine-metadata.js'
// dep-lint-exempt: the x402 barrel re-exports settlement-sweeper.ts, which imports the mpp barrel (and so this file), so importing through it closes an mpp ↔ x402 cycle; this x402 leaf imports nothing from mpp (#4379)
import { observeErc7710Settlement } from '../x402/settlement-observed.js'
// dep-lint-exempt: the x402 barrel re-exports settlement-sweeper.ts, which imports the mpp barrel (and so this file), so importing through it closes an mpp ↔ x402 cycle; this x402 leaf imports nothing from mpp (#4379)
import {
  isFundedEip3009Payment,
  observeEip3009MerchantSettlement,
  eip3009SettlementProofFromHeader,
  type SettlementProofErrorCode,
} from '../x402/eip3009-settlement-evidence.js'
// dep-lint-exempt: the x402 barrel re-exports settlement-sweeper.ts, which imports the mpp barrel (and so this file), so importing through it closes an mpp ↔ x402 cycle; this x402 leaf imports nothing from mpp (#4379)
import {
  observeEip3009ReceiptSettlement,
  receiptPayloadTransaction,
  recordTier1SettlementFromStoredHeader,
} from '../x402/eip3009-receipt-settlement.js'
import { withParties } from '../../openapi/party-model.js'
import { toCanonicalAddress } from '../transactions/index.js'
import type { EvidenceBody, MppHandlerResult } from './types.js'
import { purchaseGroupRoleForResourceUrl, resolvePurchaseGroup } from './purchase-group.js'
import { isZeroSettlementTxHash, merchantAnswerNotADeliveryFor } from '@haven_ai/sdk'
import { deliveryReferenceError } from '@haven_ai/core'

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/

/**
 * #3475: a settlement-report refusal that knows its scheme and why. `message`
 * is the same marker the plain `Error`s carry, so every existing marker check
 * still matches; the handler reads `scheme` and `reason` to say what actually
 * happened instead of the erc7710 wording.
 */
export class SettlementReportRefusal extends Error {
  constructor(
    marker: 'settlement_unobservable' | 'settlement_unverified',
    readonly scheme: 'eip3009',
    readonly reason: string,
    /**
     * #4061: the refusal's machine code, when it has one — relayed as the
     * body's `error_code` so a client branches on it, not on `reason`.
     */
    readonly errorCode?: SettlementProofErrorCode,
  ) {
    super(marker)
    this.name = 'SettlementReportRefusal'
  }
}

export type PaymentProofStatus =
  | 'payment_confirmed'
  | 'merchant_response_observed'
  | 'protocol_receipt_attached'

/**
 * #2085: narrowed to the only constructible value. `FIND_INTENT_FOR_EVIDENCE_SQL`
 * selects `'payment_intent'::TEXT AS kind` as a literal FROM `payment_intents`,
 * and #2055 dropped `approval_requests`. Pinned by
 * `infra/repositories/__tests__/approval-kind-unconstructible.test.ts`.
 *
 * This narrows what evidence is WRITTEN. It does not touch the read side:
 * migration 070 dropped the table with CASCADE and deliberately left historical
 * evidence rows holding `approval_request_id`, which `mapEvidence` still needs.
 */
type MachinePaymentReferenceKind = 'payment_intent'

export interface MachinePaymentEvidenceSource {
  id: string
  kind?: MachinePaymentReferenceKind
  agent_id: string
  user_id: string
  account_address: string
  chain_id: number
  token_symbol: string
  token_address: string
  to_address: string
  amount_raw: string
  amount_human: string
  tx_hash: string | null
  status: string
  source?: string | null
  payment_rail?: string | null
  /** #2092: the authorizing rail — the erc7710 completion seam guards on it. */
  execution_rail?: string | null
  /** #2092: authorize time — the origin of the erc7710 settlement window. */
  created_at?: string | null
  payment_resource_url?: string | null
  x402_resource_url?: string | null
  merchant_address?: string | null
  x402_merchant_address?: string | null
  machine_challenge_id?: string | null
  machine_idempotency_key?: string | null
  x402_idempotency_key?: string | null
  machine_metadata?: Record<string, unknown> | string | null
  confirmed_at?: string | null
}

export interface AttachMachinePaymentEvidenceInput {
  agentId: string
  paymentId: string
  rail: string
  txHash: string
  resourceUrl?: string
  merchantStatus?: number
  challengePayload?: Record<string, unknown>
  selectedPayment?: Record<string, unknown>
  paymentProofHeaderName?: string
  paymentProofHeader?: string
  protocolReceiptHeaderName?: string
  protocolReceiptHeader?: string
  protocolReceiptPayload?: Record<string, unknown>
  /**
   * #3778: the optional NON-SECRET delivery pointer. Validated here (the one
   * semantic layer every caller funnels through) — a secret-shaped value is
   * refused before anything is written, exactly like the other cross-field
   * guards. The MCP layer refuses earlier still (fail-fast, pre-funding);
   * this is the defense in depth for direct SDK/API callers.
   */
  deliveryReference?: string
  /**
   * #4534: the merchant's PAID response body, when the agent reports one.
   * Read by the explicit per-merchant map in `purchase-group.ts` to derive the
   * purchase correlation key — never scraped generically, and never stored
   * (only the derived id is). Absent is the normal case.
   */
  merchantResponse?: Record<string, unknown>
  /**
   * #4534: an agent-supplied purchase group key — its own field, never
   * overloaded onto `idempotency_key`. Used only when the merchant's own
   * response supplies no correlation (derivation #2 in the issue).
   */
  purchaseGroupId?: string
}

export interface MachinePaymentEvidenceRow {
  id: string
  payment_intent_id: string | null
  approval_request_id: string | null
  agent_id: string
  user_id: string
  rail: string
  proof_status: PaymentProofStatus
  tx_hash: string
  chain_id: number
  resource_url: string
  merchant_address: string | null
  payer_address: string
  settlement_address: string
  token_symbol: string
  token_address: string
  amount_raw: string
  amount_human: string
  challenge_id: string | null
  idempotency_key: string | null
  challenge_payload: Record<string, unknown> | null
  selected_payment: Record<string, unknown> | null
  payment_proof_header_name: string | null
  payment_proof_header: string | null
  protocol_receipt_header_name: string | null
  protocol_receipt_header: string | null
  protocol_receipt_payload: Record<string, unknown> | null
  merchant_status: number | null
  delivery_reference: string | null
  /**
   * #4534: the purchase correlation key. `purchase_group_id` is the merchant's
   * own invoice/order id (or an agent-supplied group key) shared by every
   * payment of one purchase; `parent_payment_id` holds the purchase's receipt
   * (evidence) id — the `machine_payment_evidence.id` of the purchase leg a fee
   * call paid for, NOT a payment-intent id. Both null on an ungrouped payment —
   * which is fed exactly as before, never withheld.
   *
   * #4577: the column name is kept (no migration); the wire carries the same
   * value as `parent_receipt_id`, and `parent_payment_id` stays beside it as a
   * deprecated alias.
   */
  purchase_group_id: string | null
  parent_payment_id: string | null
  confirmed_at: string | null
  amount_sek: string | null
  fx_rate_sek: string | null
  fx_source: string | null
  fx_at: string | null
  created_at: string
  updated_at: string
  /** Which settlement branch ran (eip3009 | erc7710), joined from the intent (#946/#1063). */
  settlement_scheme?: string | null
  /** The metering budget, uniform across schemes (#1059) — null on the legacy rail. */
  budget_delegation_hash?: string | null
  /**
   * #2960: the delegate that PAID this intent, joined from
   * `payment_intents.delegate_address` — captured at intent time and never
   * rotated. Distinct from `AgentContext.delegate_address` (the calling
   * agent's CURRENT delegate), which rotates on rekey and is the wrong value
   * for a receipt. Null on pre-#2055 approval-era rows, which never joined
   * to a payment intent.
   */
  intent_delegate_address?: string | null
  /**
   * #2960: `payment_intents.machine_metadata->>'delegate_account_address'`,
   * written at authorize on both delegation-rail legs
   * (`modules/x402/delegation-authorize.ts`). Null on rows authorized
   * before #2960 and on the legacy rail, where no such account exists.
   */
  intent_delegate_account_address?: string | null
  /**
   * #3475: `payment_intents.machine_metadata->>'merchant_settlement_tx_hash'`,
   * the eip3009 merchant settlement an agent reported and Haven verified
   * on-chain (`modules/x402/eip3009-settlement-evidence.ts`). Null until one is.
   */
  verified_merchant_settlement_tx_hash?: string | null
  /**
   * #3770: the calling agent's evidence-only delivery verdict, joined from
   * `machine_payment_delivery_reports` (LIST_EVIDENCE_RECEIPTS_SQL). Null
   * while the agent has reported nothing — it never gates anything and
   * never changes the payment.
   */
  delivery_quality?: string | null
  delivery_note?: string | null
  delivery_reported_at?: string | null
  /** #3332: joined from `owner_company_details` on `user_id` — `OWNER_COMPANY_DETAILS_JOIN_COLUMNS`. */
  buyer_legal_name?: string | null
  buyer_country?: string | null
  buyer_org_number?: string | null
  buyer_vat_number?: string | null
  buyer_vies_status?: ViesStatus | null
  buyer_vies_checked_at?: string | null
}

interface PaymentIntentEvidenceRow extends MachinePaymentEvidenceSource {
  kind: 'payment_intent'
  tx_hash: string
}

type ProtocolPaymentEvidenceRow = PaymentIntentEvidenceRow

interface EvidenceLogger {
  warn: (payload: Record<string, unknown>, message: string) => void
}

function railForPayment(intent: MachinePaymentEvidenceSource): string | null {
  return intent.payment_rail ?? intent.source ?? null
}

/**
 * #4319: the generic attach path's eip3009 bridge population — a confirmed
 * x402 delegation-rail payment whose settlement scheme is eip3009. This is
 * the shape the funding-hash report (Lovable Dev's) produces, which the
 * eip3009 settlement branch above (reported hash ≠ funding hash) never sees;
 * the proof ladder runs here for it and nowhere else.
 */
export function isEip3009BridgePayment(intent: MachinePaymentEvidenceSource): boolean {
  // The scheme read is the last operand, exactly where the inline
  // `metadata.settlement_scheme` dereference sat: a JSON text that parses to a
  // non-object throws only once the three gates pass. Before that the chain
  // short-circuits to false, as it always did.
  return (
    intent.status === 'confirmed' &&
    (intent.payment_rail ?? intent.source) === 'x402' &&
    intent.execution_rail === 'delegation' &&
    settlementSchemeOfStrict(intent.machine_metadata) === 'eip3009'
  )
}

/** The payment's persisted receipt-attribution verdict, when one is stored (#4319 limit 7). */
export function storedReceiptVerdict(intent: MachinePaymentEvidenceSource): string | null {
  const metadata = machineMetadataObjectOrEmpty(intent.machine_metadata)
  const verdict = metadata.merchant_settlement_receipt_verdict
  return typeof verdict === 'string' ? verdict : null
}

function resourceUrlForPayment(intent: MachinePaymentEvidenceSource): string | null {
  return intent.payment_resource_url ?? intent.x402_resource_url ?? null
}

function merchantAddressForPayment(intent: MachinePaymentEvidenceSource): string | null {
  return intent.merchant_address ?? intent.x402_merchant_address ?? null
}

function idempotencyKeyForPayment(intent: MachinePaymentEvidenceSource): string | null {
  return intent.machine_idempotency_key ?? intent.x402_idempotency_key ?? null
}

function referenceKindForPayment(intent: MachinePaymentEvidenceSource): MachinePaymentReferenceKind {
  return intent.kind ?? 'payment_intent'
}

function expectedStatusForPayment(_intent: MachinePaymentEvidenceSource): string {
  return 'confirmed'
}

function normalizeJson(value: Record<string, unknown> | string | null | undefined): string | null {
  if (!value) return null
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

function cleanHeaderName(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128) return null
  return trimmed
}

function cleanHeaderValue(value: string | undefined): string | null {
  if (!value) return null
  return value.length > 16384 ? value.slice(0, 16384) : value
}

function proofStatusForAttach(input: AttachMachinePaymentEvidenceInput): PaymentProofStatus {
  if (input.protocolReceiptHeader || input.protocolReceiptPayload) {
    return 'protocol_receipt_attached'
  }
  return 'merchant_response_observed'
}

/**
 * Why a `machine_payment_evidence` row did NOT get written (#2213).
 *
 * The seam used to return `void` and every refusal above looked identical from
 * the outside: a silent no-op. That was survivable for the callers it was
 * written for — `POST /payments` and the attach path call it optimistically on
 * rows that may not be evidence-bearing at all — and NOT survivable for the
 * settlement sweeper, which calls it having just flipped an intent
 * `submitted → confirmed` and cannot undo that. See the sweeper's own comment.
 *
 * The distinction the type encodes is the crux, and it is not the same
 * distinction everywhere:
 *
 * - `not_applicable` — **nothing to record.** The payment is not an
 *   evidence-bearing settled protocol payment: wrong rail, or not settled yet.
 *   These are the deliberate early returns; a caller polling an unsettled row
 *   is behaving correctly and must not be told anything failed.
 * - `failed` — **should have a row, does not.** For an x402 intent
 *   `resource_url` is written at authorize time and is NOT NULL on the evidence
 *   table, so a missing one means the row is unwritable, permanently. Likewise
 *   an intent that cannot be re-read, or a write that threw.
 *
 * Note that "nothing to record" is caller-relative. A caller that has already
 * established the preconditions — as the sweeper has — should treat ANY
 * non-`recorded` outcome as a failure, because for it there is no legitimate
 * "nothing to record" left.
 */
export type EvidenceRecordOutcome =
  | { status: 'recorded' }
  | { status: 'not_applicable'; reason: 'not_protocol_rail' | 'not_settled' }
  | { status: 'failed'; reason: 'missing_resource_url' | 'intent_not_found' | 'write_threw' }

export async function recordMachinePaymentEvidenceBase(
  intent: MachinePaymentEvidenceSource,
  opts: { suppressFeed?: boolean } = {},
): Promise<EvidenceRecordOutcome> {
  const rail = railForPayment(intent)
  // Nothing to record: evidence is a protocol-payment concept, and callers on
  // the generic payment path reach this with plain sends.
  if (!isProtocolPaymentRail(rail)) {
    return { status: 'not_applicable', reason: 'not_protocol_rail' }
  }
  // Nothing to record YET: evidence is settlement-time proof. An unsettled
  // intent is not a failure, it is a row whose turn has not come.
  if (intent.status !== expectedStatusForPayment(intent) || !intent.tx_hash) {
    return { status: 'not_applicable', reason: 'not_settled' }
  }

  const resourceUrl = resourceUrlForPayment(intent)
  // FAILED, not "nothing to record": `machine_payment_evidence.resource_url` is
  // NOT NULL, so a settled protocol payment without one can never reach the
  // accounting feed. Historically the only reachable silent no-op after a
  // successful confirm, and therefore the exact fail-forever gap #2117 exists
  // to close — credit to PR #2134 (PhilipEriksson) for naming it.
  if (!resourceUrl) {
    return { status: 'failed', reason: 'missing_resource_url' }
  }
  const paymentIntentId = intent.id
  // #2085: a NEW evidence row is always anchored to a payment intent. The
  // COLUMN survives with historical values (migration 070) and `mapEvidence`
  // still reads it — only this write branch is gone.
  const approvalRequestId = null

  // Book-time FX (migration 026): captured here, at settlement, and never
  // overwritten (the COALESCE in the repository's upsert). A pricing outage
  // yields null, which is backfillable — it must not block settlement.
  //
  // #2877 adds the ledger-currency rate map (migration 082) to the SAME
  // capture: one settled payment can be fed to connections booking in
  // different currencies, so every supported currency's rate is frozen here
  // rather than recomputed when a feed asks for it. ONE price read produces
  // both halves — see `getBookTimeCapture` for why that is not just tidier —
  // and `fx_at` timestamps the pair.
  //
  // This function also runs from the proof-attach path, hours or weeks after
  // settlement. That is why the map is written under the SAME condition that
  // first set `fx_at` (the CASE in the upsert), not under its own COALESCE:
  // a row that already has a capture must never gain a map taken later, which
  // would be a feed-time rate sitting next to a settlement timestamp.
  const capture = await getBookTimeCapture(intent.token_symbol, intent.amount_human)
  const amountSek = capture?.sek ? capture.sek.amountSek : null
  const fxRateSek = capture?.sek ? capture.sek.fxRate : null
  const fxSource = capture ? capture.fxSource : null
  const fxAt = capture ? new Date().toISOString() : null
  const fxRates = capture && Object.keys(capture.rates).length > 0 ? JSON.stringify(capture.rates) : null

  await upsertEvidenceBase({
    paymentIntentId,
    approvalRequestId,
    agentId: intent.agent_id,
    userId: intent.user_id,
    rail,
    txHash: intent.tx_hash,
    chainId: intent.chain_id,
    resourceUrl,
    merchantAddress: merchantAddressForPayment(intent),
    payerAddress: intent.account_address,
    settlementAddress: intent.to_address,
    tokenSymbol: intent.token_symbol,
    tokenAddress: intent.token_address,
    amountRaw: intent.amount_raw,
    amountHuman: intent.amount_human,
    challengeId: intent.machine_challenge_id ?? null,
    idempotencyKey: idempotencyKeyForPayment(intent),
    challengePayload: normalizeJson(intent.machine_metadata),
    confirmedAt: intent.confirmed_at ?? null,
    amountSek,
    fxRateSek,
    fxSource,
    fxAt,
    fxRates,
  })

  // Record the (currently zero) platform fee for this payment so the fee ledger
  // and the bookkeeping export have a complete, reconcilable history (#386
  // scaffold). Best-effort and idempotent — must never block settlement, and
  // moves no funds while the fee module is dark.
  try {
    let grossAtomic = 0n
    try { grossAtomic = BigInt(intent.amount_raw) } catch { grossAtomic = 0n }
    const quote = quoteFee({
      paymentId: intent.id,
      rail: rail ?? 'unknown',
      grossAtomic,
      token: intent.token_symbol,
      userId: intent.user_id,
    })
    await recordSettledFee(quote)
  } catch {
    // swallow — fee recording is non-critical to settlement
  }

  // Auto-feed the settled payment into the user's accounting tool (#491/#499).
  // Fire-and-forget + idempotent: never blocks or delays settlement, inert
  // unless the hosted reporting feed is available for this user.
  //
  // #3767 (B1): a caller that will write MORE evidence after this row — the
  // #3475 settlement branch, which records the verified merchant settlement
  // hash RIGHT AFTER this call — suppresses the fire here and fires the feed
  // itself once its write has landed. Firing here would push the funding
  // hash milliseconds before the settlement is written, and the feed would
  // book a payment whose settlement hash it cannot yet see.
  if (!opts.suppressFeed) {
    feedSettledPaymentBestEffort(intent.user_id, intent.id)
  }

  return { status: 'recorded' }
}

export async function recordMachinePaymentEvidenceBaseById(
  paymentIntentId: string,
  agentId?: string,
): Promise<EvidenceRecordOutcome> {
  const intent = await findIntentEvidenceSource(paymentIntentId, agentId ?? null)
  // FAILED, not "nothing to record": the caller named a payment id, so a row
  // that cannot be re-read (deleted, or not scoped to this agent) means the
  // evidence write cannot happen for a payment the caller believes exists.
  if (!intent) return { status: 'failed', reason: 'intent_not_found' }
  return await recordMachinePaymentEvidenceBase(intent)
}

export async function tryRecordMachinePaymentEvidenceBaseById(
  paymentIntentId: string,
  agentId?: string,
  log?: EvidenceLogger,
): Promise<EvidenceRecordOutcome> {
  try {
    return await recordMachinePaymentEvidenceBaseById(paymentIntentId, agentId)
  } catch (err) {
    if (log) {
      log.warn(
        { err, paymentIntentId, agentId },
        'Machine payment evidence recording failed after confirmed payment',
      )
      return { status: 'failed', reason: 'write_threw' }
    }

    console.warn(
      'Machine payment evidence recording failed after confirmed payment',
      { paymentIntentId, agentId, err },
    )
    // #2213: still SWALLOWED — the "try" contract is that a caller on the
    // settlement hot path is never blocked by evidence recording. What changed
    // is that the swallow is no longer invisible: the failure is reported
    // through the return value, so a caller that cares can act on it.
    return { status: 'failed', reason: 'write_threw' }
  }
}

async function findProtocolPaymentForEvidence(
  agentId: string,
  paymentId: string,
): Promise<ProtocolPaymentEvidenceRow | null> {
  // #2055: the approval_requests fallback is gone with the table — a payment
  // id either resolves as an intent or is unknown.
  const payment = await findIntentForEvidenceScoped(paymentId, agentId)
  return (payment as PaymentIntentEvidenceRow | null) ?? null
}

/**
 * #4534: persist the purchase correlation key on the evidence row.
 *
 * Exported as the seam the DB suite drives directly: the derivation and the
 * parent resolution are the behaviour under test, and they need real rows to
 * resolve against.
 *
 * Resolution order is the issue's: the merchant's own invoice/order id from
 * the reported response body, then an agent-supplied group key, then nothing.
 * Nothing is ever guessed from a time window — two purchases from the same
 * merchant minutes apart would mix, and there is no way to tell afterwards.
 *
 * The parent link is resolved from the group's own members: the purchase leg
 * is the member whose merchant route names the purchase (`invoice/pay`), and
 * every other member points at it. Because `invoice/create` settles before
 * `invoice/pay`, a fee row written first has no parent yet — when the purchase
 * row lands it backfills the group. A member whose route the merchant map does
 * not recognise stays unlinked rather than guessed.
 *
 * Best-effort by contract: the correlation key is descriptive metadata on a
 * document the feed already produces, so a failure here must never fail the
 * evidence report (which is the payment's own record). The feed then carries
 * both fields null, exactly as for an ungrouped payment — never withheld.
 */
export async function recordPurchaseGroup(
  payment: MachinePaymentEvidenceSource,
  input: Pick<AttachMachinePaymentEvidenceInput, 'agentId' | 'merchantResponse' | 'purchaseGroupId'>,
): Promise<void> {
  const verdict = resolvePurchaseGroup({
    merchantUrl: resourceUrlForPayment(payment),
    merchantResponse: input.merchantResponse,
    agentGroupId: input.purchaseGroupId,
  })
  if (!verdict) return

  let parentPaymentId: string | null = null
  if (verdict.role === 'fee') {
    const members = await findPurchaseGroupMembers(verdict.purchaseGroupId, payment.user_id)
    const purchase = members.find(
      (member) => purchaseGroupRoleForResourceUrl(member.resource_url) === 'purchase',
    )
    parentPaymentId = purchase?.id ?? null
  }

  const row = await setEvidencePurchaseGroup({
    paymentIntentId: payment.id,
    agentId: input.agentId,
    purchaseGroupId: verdict.purchaseGroupId,
    parentPaymentId,
  })

  // The purchase leg landed: point the group's FEE legs that have no parent
  // yet at it. This is what makes the link independent of settlement order.
  // Only fee legs are linked — a member whose route the map does not recognise
  // stays unlinked rather than guessed, and a second purchase leg (a retried
  // `invoice/pay`) never becomes a child of the first.
  if (verdict.role === 'purchase' && row) {
    const members = await findPurchaseGroupMembers(verdict.purchaseGroupId, payment.user_id)
    const feeMemberIds = members
      .filter((member) => member.id !== row.id && member.parent_payment_id === null)
      .filter((member) => purchaseGroupRoleForResourceUrl(member.resource_url) === 'fee')
      .map((member) => member.id)
    await backfillPurchaseGroupParent(
      verdict.purchaseGroupId,
      payment.user_id,
      row.id,
      feeMemberIds,
    )
  }
}

export async function attachMachinePaymentEvidence(
  input: AttachMachinePaymentEvidenceInput,
): Promise<MachinePaymentEvidenceRow | null> {
  if (!TX_HASH_RE.test(input.txHash)) {
    throw new Error('tx_hash_invalid')
  }
  if (!isProtocolPaymentRail(input.rail)) {
    throw new Error('unsupported_rail')
  }
  if (
    input.merchantStatus !== undefined &&
    (!Number.isInteger(input.merchantStatus) || input.merchantStatus < 100 || input.merchantStatus > 599)
  ) {
    throw new Error('merchant_status_invalid')
  }
  // #3778: the delivery reference is validated BEFORE anything is written —
  // the same fail-closed ordering every other cross-field guard here uses. A
  // secret-shaped value never reaches the row, on any branch below.
  const normalizedDeliveryReference = input.deliveryReference?.trim()
  if (normalizedDeliveryReference) {
    const referenceError = deliveryReferenceError(normalizedDeliveryReference)
    if (referenceError) throw new Error('delivery_reference_refused')
  }
  // #5241: a reported merchant response that is the merchant kit's answer
  // about a settled payment that is NOT a delivery (a failed call, a call still
  // in flight, a payment for another product, an unknown settled answer) is
  // never recorded as one. Recording it would close an open failed-call event
  // and refuse every later report of it. Checked with the input gates, before
  // the payment is read, so nothing is written on any branch below: no
  // evidence row, no settlement hash, and no erc7710 intent confirmed. The same
  // predicate the SDK and the hosted report tool refuse with. A status other
  // than 200 is never such an answer (the predicate says so itself).
  if (
    input.merchantResponse !== undefined &&
    merchantAnswerNotADeliveryFor(input.merchantStatus ?? 200, input.merchantResponse) !== null
  ) {
    throw new Error('merchant_answer_not_a_delivery')
  }

  let payment = await findProtocolPaymentForEvidence(input.agentId, input.paymentId)
  if (!payment) return null

  // #2092: the scheme-agnostic completion seam. On erc7710 direct settlement
  // the MERCHANT redeems the delegation chain, so Haven never learns the
  // settlement hash on its own and the intent sits at `submitted` — which the
  // gate below would reject, leaving the whole scheme without evidence, and so
  // invisible to the Fortnox feed, `GET /receipts`, merchant-receipt capture
  // and transaction history.
  //
  // Rather than teaching each consumer about schemes, complete the intent HERE
  // from the hash the agent just reported — after verifying it on-chain — so
  // that from the next line onwards an erc7710 payment is indistinguishable
  // from a 3009 one and the pipeline below runs unchanged.
  //
  // `observeErc7710Settlement` is a no-op for every other shape, so eip3009
  // and the legacy rail reach the gate below exactly as before.
  const observation = await observeErc7710Settlement(payment, input.txHash)
  if (observation.outcome === 'unverified') {
    // Fail closed: the intent is still `submitted` and no evidence exists.
    throw new Error(
      observation.retryable ? 'settlement_unobservable' : 'settlement_unverified',
    )
  }
  if (observation.outcome === 'confirmed') {
    // Re-read rather than patch the in-memory row: `confirmed_at` is the
    // database's NOW(), and it is copied onto the evidence row below.
    const reloaded = await findProtocolPaymentForEvidence(input.agentId, input.paymentId)
    if (!reloaded) return null
    payment = reloaded
  }

  // #3475: the eip3009 twin of the seam above. A funded eip3009 payment
  // reported with a hash that is NOT its funding hash is the agent handing
  // Haven the merchant's settlement (`PAYMENT-RESPONSE.transaction`), which on
  // the plain-HTTP path nothing else ever carries back. Verified on-chain and
  // recorded beside the funding hash, which stays. The row's proof status is
  // left exactly as it was: a verified settlement proves the merchant pulled
  // the funds, not that it delivered, and `merchant_leg_reported` reads that
  // status. So the row is echoed as it stands instead of re-attached.
  //
  // Scoped to exactly that payment, so every other payment keeps the gate
  // order below (`payment_not_confirmed`, then `tx_hash_mismatch`, …).
  if (observation.outcome === 'not_applicable' && isFundedEip3009Payment(payment, input.txHash)) {
    // The input gates the attach path applies below, run BEFORE anything is
    // written, since this branch returns without reaching them.
    if (railForPayment(payment) !== input.rail) throw new Error('rail_mismatch')
    if (input.resourceUrl && input.resourceUrl !== resourceUrlForPayment(payment)) {
      throw new Error('resource_mismatch')
    }
    // The base row first: if it cannot exist (no resource URL), refuse before
    // the hash is committed rather than commit it and answer "not found".
    // #3767 (B1): the feed fire inside the base call is SUPPRESSED — this
    // branch is about to write the verified settlement hash below, and the
    // feed must see it (or the expired window) when it fires, never push the
    // funding hash ahead of that write. Fired once, after the outcome, below.
    const base = await recordMachinePaymentEvidenceBase(payment, { suppressFeed: true })
    if (base.status === 'failed' && base.reason === 'missing_resource_url') throw new Error('resource_missing')
    if (base.status !== 'recorded') throw new Error(`evidence_base_${base.reason}`)
    // #3925: the header the SDK posts WITH the evidence is the nonce proof.
    // The eip3009 branch returns before `attachEvidenceProof` below would
    // store it, so it is read HERE, before the observe call: its own
    // `authorization.nonce` — signature-checked against the delegate — is the
    // attribution the record is bound to. A report without a header (an older
    // client, or one after the retry path) is refused rather than attributed
    // by transfer shape; the passive sweep still attributes derived-nonce
    // payments without any report. #4061: that refusal carries
    // `error_code: settlement_proof_header_missing` — the one refusal whose
    // remedy is to report again, WITH the header (the hosted report tools
    // take it as `payment_header`).
    const proof = eip3009SettlementProofFromHeader(payment, input.paymentProofHeader ?? null)
    if (!proof.ok) {
      throw new SettlementReportRefusal('settlement_unverified', 'eip3009', proof.reason, proof.errorCode)
    }
    const settled = await observeEip3009MerchantSettlement(payment, input.txHash, undefined, proof.proof)
    if (settled.outcome === 'unverified') {
      // Nothing was fed: the evidence row exists, but the settlement report
      // was refused — the feed fires on the next evidence call, Sync now,
      // the backfill, or the retry sweep's #3767 second selection.
      throw new SettlementReportRefusal(
        settled.retryable ? 'settlement_unobservable' : 'settlement_unverified',
        'eip3009',
        settled.reason,
        settled.errorCode,
      )
    }
    // The settlement write has landed (or, for the defensively-handled
    // not_applicable — unreachable behind isFundedEip3009Payment above — the
    // base row is written and the feed's own gates apply). Fire ONCE.
    feedSettledPaymentBestEffort(payment.user_id, payment.id)
    // #3778: this branch returns without reaching the attach below, so a
    // delivery reference supplied with the settlement report is recorded on
    // the (already-existing) base row directly. Validated above, before the
    // hash was verified — nothing is written when the value is refused.
    if (normalizedDeliveryReference) {
      await setEvidenceDeliveryReference(payment.id, input.agentId, normalizedDeliveryReference)
    }
    if (settled.outcome === 'recorded') {
      // #4534: the correlation key rides the same report — persisted before
      // the row is echoed, so the caller sees what was stored.
      try {
        await recordPurchaseGroup(payment, input)
      } catch {
        // Descriptive metadata only — never fail the settlement report.
      }
      return findEvidenceForIntent<MachinePaymentEvidenceRow>(payment.id, input.agentId)
    }
  }

  if (payment.status !== expectedStatusForPayment(payment) || !payment.tx_hash) {
    throw new Error('payment_not_confirmed')
  }
  if (payment.tx_hash.toLowerCase() !== input.txHash.toLowerCase()) {
    throw new Error('tx_hash_mismatch')
  }

  const rail = railForPayment(payment)
  if (rail !== input.rail) {
    throw new Error('rail_mismatch')
  }

  const resourceUrl = resourceUrlForPayment(payment)
  if (!resourceUrl) {
    throw new Error('resource_missing')
  }
  if (input.resourceUrl && input.resourceUrl !== resourceUrl) {
    throw new Error('resource_mismatch')
  }

  // #4319 (B1): the base row's feed fire is SUPPRESSED here — the generic
  // attach path is about to store the proof header and the receipt, and the
  // #3767 rule is that the feed must never fire before the settlement hash
  // write it could carry. ONE fire below, after the attach and the proof
  // ladder, for every rail. (Previously the feed fired here, BEFORE the
  // attach — the other rails' only behaviour change is that later timing.)
  await recordMachinePaymentEvidenceBase(payment, { suppressFeed: true })

  // #4534: the purchase correlation key, persisted BEFORE the attach and the
  // feed fire so the row the attach returns (and the document the feed pushes)
  // already carries it. Best-effort: descriptive metadata must never fail the
  // evidence report.
  try {
    await recordPurchaseGroup(payment, input)
  } catch {
    // The feed then carries both fields null — an ungrouped payment, which is
    // fed exactly as before and never withheld.
  }

  const proofStatus = proofStatusForAttach(input)
  const evidence = await attachEvidenceProof<MachinePaymentEvidenceRow>({
    paymentId: payment.id,
    agentId: input.agentId,
    proofStatus,
    challengePayload: normalizeJson(input.challengePayload),
    selectedPayment: normalizeJson(input.selectedPayment),
    paymentProofHeaderName: cleanHeaderName(input.paymentProofHeaderName),
    paymentProofHeader: cleanHeaderValue(input.paymentProofHeader),
    protocolReceiptHeaderName: cleanHeaderName(input.protocolReceiptHeaderName),
    protocolReceiptHeader: cleanHeaderValue(input.protocolReceiptHeader),
    protocolReceiptPayload: normalizeJson(input.protocolReceiptPayload),
    merchantStatus: input.merchantStatus ?? null,
    deliveryReference: normalizedDeliveryReference || null,
  })

  // #4319: the proof ladder, strongest first, for eip3009 bridge payments on
  // the generic attach path — the shape clients like Lovable Dev's produce
  // (they report the FUNDING hash, so the eip3009 settlement branch above
  // never runs for them, and today nothing ever recorded their settlement).
  //   Tier 1 — the X-PAYMENT header (input, or the row just attached):
  //   delegate-signed nonce, recorded nonce-bound through the standard seam.
  //   Tier 2 — the stored receipt's transaction hash, under the flag and the
  //   seven limits, labelled `receipt` — and ONLY when no header is stored:
  //   a header-holding payment gets Tier 1 or nothing, never a weaker
  //   receipt record that would pin the one hash the CAS writer allows and
  //   pre-empt a later Tier 1. A final refused verdict is never
  //   re-checked. Both best-effort around the attach: a ladder refusal does
  //   NOT fail the evidence post — the report itself is valid — but the feed
  //   still fires exactly once, AFTER whatever the ladder wrote.
  if (isEip3009BridgePayment(payment)) {
    try {
      const inputHeader = cleanHeaderValue(input.paymentProofHeader)
      // One proofs read serves both tiers: the STORED header must reach
      // Tier 1 even on a re-attach that carries no input header (the row
      // holds the strongest proof), and Tier 2 reads the receipt payload
      // from the same row.
      const storedProofs = inputHeader ? null : await findEvidenceProofsForIntent(payment.id, input.agentId)
      const headerForLadder = inputHeader ?? storedProofs?.payment_proof_header ?? null
      let tier1Recorded = false
      if (headerForLadder) {
        const tier1 = await recordTier1SettlementFromStoredHeader(payment, {
          findProofs: async () => ({
            payment_proof_header: headerForLadder,
          }),
        })
        tier1Recorded = tier1.outcome === 'recorded'
      }
      if (
        !tier1Recorded &&
        // Owner decision: Tier 1 is preferred wherever a signed header
        // exists — Tier 2 (the receipt hash) runs ONLY when no header is
        // stored. The CAS writer allows ONE hash per payment, so a weaker
        // receipt record would pin the settlement hash and permanently
        // pre-empt a later Tier 1 sweep/backfill (`hash_taken`) — the same
        // hazard limit 6 exists to prevent.
        !headerForLadder &&
        storedReceiptVerdict(payment) !== 'refused_ambiguous' &&
        storedReceiptVerdict(payment) !== 'refused_mismatch'
      ) {
        const receiptPayload = input.protocolReceiptPayload
          ? normalizeJson(input.protocolReceiptPayload)
          : storedProofs?.protocol_receipt_payload
        const candidate = receiptPayloadTransaction(receiptPayload)
        if (candidate) {
          await observeEip3009ReceiptSettlement(payment, candidate)
        }
      }
    } catch {
      // Fail-open around the ladder: the evidence attach stands, the feed
      // fires, and the sweep/backfill remain the retry. A ladder failure
      // must never lose a valid evidence report.
    }
    feedSettledPaymentBestEffort(payment.user_id, payment.id)
  } else {
    // Every other rail: the feed fires after the attach (previously before).
    feedSettledPaymentBestEffort(payment.user_id, payment.id)
  }

  if (evidence) {
    await resolveReconciliationForPayment(payment.id, input.agentId)
    // #5199 step 2: this is the attach path, so what was just recorded is a
    // merchant response (`proofStatusForAttach`): the call was delivered. An
    // open failed-call event on the payment is closed by it. The settlement
    // branch above returns before this line, so a settlement proof alone never
    // closes that event.
    await resolveCallFailedForPayment(payment.id, input.agentId)

    // Post-settlement delegate reconciliation (#716, epic #713): a settle
    // proof just arrived, so for standard x402 (funding went to the agent's
    // own delegate EOA) that funding should have LEFT the delegate. Read the
    // balance now and flag residue at payment time instead of leaving it for
    // the sweep/monitor to discover later. Best-effort — a flaky RPC must
    // never fail the proof attach.
    if (
      (payment.payment_rail ?? payment.source) === 'x402' &&
      (proofStatus === 'protocol_receipt_attached' || proofStatus === 'merchant_response_observed')
    ) {
      try {
        await reconcileDelegateResidueAfterSettlement(payment, input.agentId)
      } catch {
        // best-effort: the #714 balance monitor is the standing backstop
      }
    }
  }

  return evidence
}

/**
 * Flag funds still sitting on the delegate right after a settle proof (#716).
 * Only for standard x402 where the funding recipient IS the agent's own
 * delegate EOA — anything else (merchant-direct payTo) is not ours to read.
 * The threshold is THIS payment's amount: at/above it, this payment's funding
 * very likely never settled; smaller balances are ambient dust, which the
 * #714 monitor owns. Idempotent per (payment, event type); read-only apart
 * from the flag row — recovery stays with the sweep.
 */
export async function reconcileDelegateResidueAfterSettlement(
  payment: MachinePaymentEvidenceSource,
  agentId: string,
): Promise<void> {
  const delegate = await findAgentDelegateAddress(agentId)
  if (!delegate || delegate.toLowerCase() !== payment.to_address.toLowerCase()) return

  const balance = await getTokenBalance(payment.chain_id, delegate, payment.token_address)
  if (balance < BigInt(payment.amount_raw)) return

  await insertResidueEvent({
    agentId,
    userId: payment.user_id,
    paymentIntentId: payment.id,
    rail: payment.payment_rail ?? payment.source ?? 'x402',
    txHash: payment.tx_hash,
    resourceUrl: resourceUrlForPayment(payment),
    merchantAddress: payment.merchant_address ?? payment.x402_merchant_address ?? null,
    reason:
      'Delegate still holds at least the funded amount after the settle proof — funding may not have settled',
    details: JSON.stringify({
      observed_balance_atomic: balance.toString(),
      payment_amount_raw: payment.amount_raw,
      delegate_address: delegate,
    }),
  })
}

// ── HTTP-adjacent orchestration (moved from routes/machine-payments.ts) ─────

/**
 * Wire-shape a `machine_payment_evidence` row for an agent response. Strips
 * the raw proof-header VALUES (`payment_proof_header`, `protocol_receipt_header`)
 * — those are Haven-internal verification material, never echoed back.
 *
 * ## `approval_request_id` here is LIVE — do not delete it (#2085)
 *
 * Nothing writes it any more, which makes it look like the dead code #2085
 * removed elsewhere in this file. It is not. Migration 070 dropped
 * `approval_requests` with `DROP TABLE ... CASCADE` **specifically so that
 * evidence rows would survive** — its own header calls the alternative an FK
 * hazard that would cascade away proof-of-payment records. Historical rows
 * therefore still carry `approval_request_id`, and it is the only anchor they
 * have: removing the fallback below would return `payment_id: null` for every
 * pre-#2055 approval-era receipt an agent asks about.
 */
/**
 * #2960: `parties.delegate` is the delegate that PAID this intent
 * (`row.intent_delegate_address`, joined from `payment_intents.delegate_address`
 * in `LIST_EVIDENCE_RECEIPTS_SQL` / `GET_INTENT_SETTLEMENT_FIELDS_SQL`), NOT
 * the calling agent's current delegate — an agent that rekeys after the
 * intent must still show the delegate that actually paid on its historical
 * receipts. `parties.delegate_account` is `row.intent_delegate_account_address`,
 * from `payment_intents.machine_metadata->>'delegate_account_address'`,
 * written at authorize on both delegation-rail legs
 * (`modules/x402/delegation-authorize.ts`) — null on rows authorized before
 * #2960 and on the legacy rail.
 */
/**
 * #2998: names the two hashes a receipt can carry, additive alongside the
 * deprecated-in-description `tx_hash`. erc7710 settles in one transaction —
 * `tx_hash` IS the settlement, there is no funding leg. eip3009 is a
 * two-leg bridge — `tx_hash` is Haven's own FUNDING transaction
 * (treasury → delegate), and the merchant's SETTLEMENT transaction, if any,
 * lives in `protocol_receipt_payload.transaction` (the header the merchant
 * returns, #2092's completion seam). A scheme-less (legacy-rail) row falls
 * into the same branch as eip3009: its `tx_hash` was that era's payment
 * transaction, and it has no settlement leg of its own to report.
 * `isZeroSettlementTxHash` is the same zero-hash recognizer the #2970
 * hosted gate uses (a demo-merchant "delivered, not settled" marker, never
 * a real transaction) — applied here so `settlement_tx_hash` never surfaces
 * that placeholder as if it were one.
 *
 * #3475: on eip3009, a settlement hash the agent reported and Haven verified
 * on-chain (`verified_merchant_settlement_tx_hash`) wins over the merchant's
 * own echo, which is unverified and absent entirely on the plain-HTTP path.
 */
function deriveReceiptTxHashes(row: {
  tx_hash: string
  rail: string
  settlement_scheme?: string | null
  protocol_receipt_payload: Record<string, unknown> | null
  verified_merchant_settlement_tx_hash?: string | null
}): { funding_tx_hash: string | null; settlement_tx_hash: string | null } {
  if (row.settlement_scheme === 'erc7710') {
    return { funding_tx_hash: null, settlement_tx_hash: row.tx_hash }
  }
  // #3006 review: a scheme-less row is a retired-rail receipt (#1328 keeps
  // them readable). On the retired x402 rails the sequence was funding then
  // EIP-3009, so `tx_hash` was the funding leg — same as eip3009 below. On
  // the retired mpp rails (`mpp_demo`) the ONE transaction moved
  // account → merchant directly (`safe_allowance_transfer`): that `tx_hash`
  // IS the settlement and there was no funding leg. Labelling it "funding"
  // would be the exact lie this field exists to remove.
  if (!row.settlement_scheme && row.rail !== 'x402') {
    return { funding_tx_hash: null, settlement_tx_hash: row.tx_hash }
  }

  const verified = row.verified_merchant_settlement_tx_hash
  if (typeof verified === 'string' && TX_HASH_RE.test(verified)) {
    return { funding_tx_hash: row.tx_hash, settlement_tx_hash: verified }
  }
  const candidate = row.protocol_receipt_payload?.transaction
  const settlementTxHash =
    typeof candidate === 'string' && TX_HASH_RE.test(candidate) && !isZeroSettlementTxHash(candidate)
      ? candidate
      : null
  return { funding_tx_hash: row.tx_hash, settlement_tx_hash: settlementTxHash }
}

/**
 * #3132 (owner decision 3 on #3130): every receipt row states its population
 * and narrowing as two values. Receipts are AGENT-scoped by the authenticated
 * principal — evidence rows of this agent only — and `GET /receipts` applies
 * no query-time narrowing (`limit`/`cursor` page, they do not filter), so the
 * filter is `null`. The wallet feed's `{ source: 'wallet', filter: 'agent' }`
 * is a different population narrowed, never this view.
 */
export const RECEIPT_LIST_SCOPE = { source: 'agent', filter: null } as const

export function mapEvidence(row: MachinePaymentEvidenceRow) {
  // #3307: Haven-owned addresses are EIP-55 checksummed at this read
  // boundary, as the transactions feed does since #3129 — storage stays
  // `LOWER(...)` (the evidence upsert), so an agent reconciling a receipt
  // against its transaction row with `===` no longer sees a false mismatch.
  // Canonicalised HERE, in this caller's arguments, not inside `withParties`:
  // that helper also builds the signed receipt bundle, whose bytes are signed
  // and deliberately stay as they are (owner decision on #3307). `tx_hash` is a
  // hash, and the relayed merchant objects stay byte-for-byte (#3125).
  const merchantAddress = toCanonicalAddress(row.merchant_address)
  const payerAddress = toCanonicalAddress(row.payer_address)
  return withParties(
    {
      id: row.id,
      settlement_scheme: row.settlement_scheme ?? null,
      budget_delegation_hash: row.budget_delegation_hash ?? null,
      payment_id: row.payment_intent_id ?? row.approval_request_id,
      payment_intent_id: row.payment_intent_id,
      approval_request_id: row.approval_request_id,
      rail: row.rail,
      proof_status: row.proof_status,
      tx_hash: row.tx_hash,
      ...deriveReceiptTxHashes(row),
      chain_id: row.chain_id,
      resource_url: row.resource_url,
      merchant_address: merchantAddress,
      payer_address: payerAddress,
      settlement_address: toCanonicalAddress(row.settlement_address),
      token_symbol: row.token_symbol,
      token_address: toCanonicalAddress(row.token_address),
      amount_raw: row.amount_raw,
      amount_human: row.amount_human,
      challenge_id: row.challenge_id,
      idempotency_key: row.idempotency_key,
      challenge_payload: row.challenge_payload,
      selected_payment: row.selected_payment,
      payment_proof_header_name: row.payment_proof_header_name,
      protocol_receipt_header_name: row.protocol_receipt_header_name,
      // #3125: relayed VERBATIM — the merchant's PAYMENT-RESPONSE object,
      // opaque and merchant-controlled. Nothing inside it (including `payer`)
      // is Haven's record: Haven's own payer is `payer_address` above, and the
      // authoritative party set is the `withParties` payload below. Wire
      // namespacing/key-prefix was decided AGAINST (#3125): the relay must
      // stay the merchant's object verbatim (settlement-hash derivation above
      // reads payload.transaction), and prefixing the envelope could not
      // prefix the merchant-controlled keys inside it — provenance is stated
      // at the read surfaces instead (SDK type doc, tool description).
      protocol_receipt_payload: row.protocol_receipt_payload,
      merchant_status: row.merchant_status,
      // #3770: the agent's own delivery verdict, when it reported one.
      // Evidence-only — it never gates anything and the payment itself is
      // unchanged; declared on the served schema (MachinePaymentReceipt) as
      // nullable so absence reads as "not reported".
      delivery_quality: row.delivery_quality ?? null,
      delivery_note: row.delivery_note ?? null,
      delivery_reported_at: row.delivery_reported_at ?? null,
      // #3778: the non-secret delivery pointer, echoed on the receipt — the
      // owner's "a deliverable exists and here is the pointer to it" field.
      // Written only from validated input (see `attachMachinePaymentEvidence`),
      // never the merchant body. Declared on the served schema
      // (`MachinePaymentReceipt`) as nullable (#4579).
      delivery_reference: row.delivery_reference ?? null,
      // #4534: the purchase correlation key — the merchant's own invoice/order
      // id (or an agent-supplied group key) and, for a fee call, the purchase's
      // receipt (evidence) id. Both null on an ungrouped payment.
      // #4577: `parent_receipt_id` names what the value IS (a receipt id, the
      // parent purchase receipt's `id`); `parent_payment_id` carries the same
      // value as a deprecated alias, because the SDK shipped it in
      // 0.13.0-alpha.0. Additive on the wire; nothing stored changes.
      purchase_group_id: row.purchase_group_id ?? null,
      parent_receipt_id: row.parent_payment_id ?? null,
      parent_payment_id: row.parent_payment_id ?? null,
      confirmed_at: row.confirmed_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    {
      // `row.payer_address` is `machine_payment_evidence.payer_address`,
      // written from `intent.account_address` (`modules/mpp/evidence.ts`'s
      // own evidence-base write) — the treasury, not the delegate.
      account_address: payerAddress ?? null,
      delegate_address: toCanonicalAddress(row.intent_delegate_address) ?? null,
      delegate_account_address: toCanonicalAddress(row.intent_delegate_account_address) ?? null,
      merchant_address: merchantAddress ?? null,
      // #3332: additive, flag-gated — see `buyerPartyFromJoin`'s own doc.
      buyer_details: buyerPartyFromJoin(
        {
          buyer_legal_name: row.buyer_legal_name ?? null,
          buyer_country: row.buyer_country ?? null,
          buyer_org_number: row.buyer_org_number ?? null,
          buyer_vat_number: row.buyer_vat_number ?? null,
          buyer_vies_status: row.buyer_vies_status ?? null,
          buyer_vies_checked_at: row.buyer_vies_checked_at ?? null,
        },
        config.ownerCompanyDetailsEnabled,
      ),
    },
  )
}

/** `GET /receipts` orchestration: recent evidence rows, agent-scoped. */
/**
 * #3128: a page, not a bare array. `total` is the count Haven holds for the
 * agent, so `receipts: []` with `total: 0` is "no receipt exists" — there is
 * no indexing delay behind this list (a receipt row is written when evidence
 * attaches, synchronously with the settlement report), so a settled payment
 * without a receipt is a payment-status question, not a retry-later one.
 * `has_more` comes from fetching one row past the limit; `next_cursor` is
 * the last returned receipt's id, fed back as `cursor`. A cursor that names
 * no receipt of this agent returns `null` (the route answers 400) rather
 * than an empty page beside a non-zero total.
 */
export async function listReceipts(agentId: string, limit: number, cursor: string | null = null) {
  if (cursor !== null && !(await receiptCursorResolvesForAgent(agentId, cursor))) return null
  const [rows, total] = await Promise.all([
    listEvidenceReceiptsForAgent<MachinePaymentEvidenceRow>(agentId, limit + 1, cursor),
    countEvidenceReceiptsForAgent(agentId),
  ])
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const receipts = page.map((row) => mapEvidence(row))
  return {
    receipts,
    total,
    has_more: hasMore,
    next_cursor: hasMore ? page[page.length - 1]!.id : null,
  }
}

/**
 * `POST /evidence` orchestration: attach + the marker-to-HTTP-status mapping.
 * Assumes `validateEvidenceBody` already passed. Preserves the exact
 * evidence-write-then-echo-enrichment ordering (#1118 review NB2): the
 * intent's `settlement_scheme`/`budget_delegation_hash` are looked up AFTER
 * the attach succeeds and are best-effort — a lookup failure never fails the
 * 202 the attach already earned.
 */
export async function attachEvidenceHandler(
  agentId: string,
  body: EvidenceBody,
): Promise<MppHandlerResult> {
  try {
    const evidence = await attachMachinePaymentEvidence({
      agentId,
      paymentId: body.paymentId as string,
      rail: body.rail as string,
      txHash: body.txHash as string,
      resourceUrl: body.resourceUrl,
      merchantStatus: body.merchantStatus,
      challengePayload: body.challengePayload,
      selectedPayment: body.selectedPayment,
      paymentProofHeaderName: body.paymentProofHeaderName,
      paymentProofHeader: body.paymentProofHeader,
      protocolReceiptHeaderName: body.protocolReceiptHeaderName,
      protocolReceiptHeader: body.protocolReceiptHeader,
      protocolReceiptPayload: body.protocolReceiptPayload,
      // #3778: the optional non-secret delivery pointer.
      deliveryReference: body.deliveryReference,
      // #4534: the purchase correlation key — the merchant's paid response
      // body (read by the explicit per-merchant map) and the agent-supplied
      // group key. Both optional; absent is the normal case.
      merchantResponse: body.merchantResponse,
      purchaseGroupId: body.purchaseGroupId,
    })

    if (!evidence) {
      return { statusCode: 404, body: { error: 'Payment not found' } }
    }

    // The INSERT…RETURNING row has no intent join — look the intent
    // fields up so this echo reports the same truth the receipts list does
    // (previously both always echoed null here, #1118 review NB2). #2960
    // extends this to the intent-captured delegate/delegate-account, for
    // the same reason `LIST_EVIDENCE_RECEIPTS_SQL` joins them.
    let intentFields: IntentSettlementFields | Record<string, never> = {}
    if (evidence.payment_intent_id) {
      try {
        intentFields = (await getIntentSettlementFields(evidence.payment_intent_id)) ?? {}
      } catch {
        // Echo enrichment only — never fail the 202 over it.
      }
    }
    return {
      statusCode: 202,
      body: { evidence: mapEvidence({ ...evidence, ...intentFields }) },
    }
  } catch (err) {
    const marker = err instanceof Error ? err.message : String(err)
    if (marker === 'payment_not_confirmed') {
      return { statusCode: 409, body: { error: 'Evidence requires a confirmed payment' } }
    }
    // #2092: the erc7710 completion seam refused. Distinct statuses because
    // the remedies differ — 503 says "the chain could not be read, or the
    // transaction is not mined yet; report it again", while 409 says "that
    // transaction does not settle this payment, and reporting it again will
    // not change that". Neither confirmed anything.
    // #3475: an eip3009 refusal names its reason, and must not repeat the
    // erc7710 wording: that payment IS confirmed (by its funding), and a
    // hash already recorded elsewhere does match this payment on-chain.
    const refusal = err instanceof SettlementReportRefusal ? err : null
    if (marker === 'settlement_unobservable') {
      return {
        statusCode: 503,
        body: {
          error:
            'The reported settlement transaction could not be verified on-chain yet — ' +
            'the payment is unchanged; retry once it is mined',
          ...(refusal ? { reason: refusal.reason } : {}),
        },
      }
    }
    if (marker === 'settlement_unverified' && refusal) {
      return {
        statusCode: 409,
        body: {
          error:
            'The reported settlement transaction was not recorded for this payment — ' +
            'the payment is unchanged',
          reason: refusal.reason,
          // #4061: present only when the refusal has a code (the missing
          // proof header) — absent, not null, on every other refusal.
          ...(refusal.errorCode ? { error_code: refusal.errorCode } : {}),
        },
      }
    }
    if (marker === 'settlement_unverified') {
      return {
        statusCode: 409,
        body: {
          error:
            'The reported settlement transaction does not match this payment on-chain — ' +
            'the payment was not confirmed',
        },
      }
    }
    if (marker === 'tx_hash_mismatch') {
      return { statusCode: 409, body: { error: 'txHash does not match payment intent' } }
    }
    if (marker === 'rail_mismatch') {
      return { statusCode: 409, body: { error: 'rail does not match payment intent' } }
    }
    if (marker === 'resource_missing') {
      return {
        statusCode: 409,
        body: { error: 'This payment has no resource URL, so no evidence can be recorded for it' },
      }
    }
    if (marker === 'resource_mismatch') {
      return { statusCode: 409, body: { error: 'resourceUrl does not match payment intent' } }
    }
    if (marker === 'unsupported_rail') {
      return { statusCode: 400, body: { error: 'Unsupported evidence rail' } }
    }
    if (marker === 'tx_hash_invalid') {
      return { statusCode: 400, body: { error: 'txHash must be a 0x-prefixed transaction hash' } }
    }
    if (marker === 'merchant_status_invalid') {
      return { statusCode: 400, body: { error: 'merchantStatus must be an HTTP status code' } }
    }
    // #3778: a secret-shaped delivery reference never reaches the row. The
    // wording says WHY it was refused (shape, not length) and what to send
    // instead, mirroring `deliveryReferenceError`'s message intent.
    // #5241: the reported merchant response is an answer about a settled
    // payment that is not a delivery. Nothing was written.
    if (marker === 'merchant_answer_not_a_delivery') {
      return {
        statusCode: 400,
        body: {
          error:
            'merchantResponse refused: it is the merchant\'s answer about a settled payment that is not a ' +
            'delivery (a failed call, a call still in flight, a payment for another product, or an unknown ' +
            'settled answer), so it is not recorded as delivered. Nothing was written.',
          error_code: 'merchant_answer_not_a_delivery',
        },
      }
    }
    if (marker === 'delivery_reference_refused') {
      return {
        statusCode: 400,
        body: {
          error:
            'deliveryReference refused: the value is shaped like a credential (a code, token or key), ' +
            'not like a delivery reference. Report the non-secret pointer instead (merchant, product, ' +
            'value, order id) and relay the secret itself to the owner directly.',
        },
      }
    }

    throw err
  }
}
