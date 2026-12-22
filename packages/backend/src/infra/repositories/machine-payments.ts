/**
 * Data access for the machine-payment settlement-evidence aggregate (#995,
 * epic #980 M3): `machine_payment_evidence`, `merchant_receipts`,
 * `machine_payment_reconciliation_events` and `delegate_sweeps`, plus the
 * evidence-flow projections of `payment_intents` / `approval_requests` that
 * feed them. Extracted verbatim from `lib/machine-payment-evidence.ts`,
 * `lib/merchant-receipt.ts` and `routes/machine-payments.ts`.
 *
 * Invariant a reader must not break (#956, #995 invariant 3): the evidence
 * upsert is keyed on the payment reference (`payment_intent_id` /
 * `approval_request_id`) and is idempotent, so recording evidence after a
 * settlement can never race itself into a duplicate — and a settled payment's
 * evidence row is created from the SETTLED row's own fields, never from
 * request input. Merchant receipts are first-write-wins (`ON CONFLICT DO
 * NOTHING`): a merchant's receipt is immutable source material.
 *
 * Convention — see `README.md` in this directory. Executor last, defaulting to
 * the pool; tenant scope (`agentId`) required; SQL in exported constants so
 * `scripts/db-schema-smoke.ts` can PREPARE it by import. The statements that
 * interpolate a reference column do so through a single-valued literal type
 * mapped to exported concrete constants — never raw input. (#2118 narrowed
 * that from a two-value union when the approval-anchored writes were
 * deleted; the interpolation seam stays, so a second anchor could only ever
 * be added back as a type, not as a caller-supplied string.)
 *
 * **The SQL here is verbatim from the call sites.**
 */

import pool from '../../db.js'
import { type Executor, type QueryRow, withTransaction } from '../transaction.js'
import { DIRECT_PAYMENT_RAIL_SQL } from './direct-payment-accounting.js'
import { OWNER_COMPANY_DETAILS_JOIN_COLUMNS } from './owner-company-details.js'

export type { Executor }

// ── Evidence base upsert (lib/machine-payment-evidence.ts) ───────────────────

/**
 * The book-time capture — `amount_sek`, `fx_rate_sek`, `fx_source`, `fx_rates`
 * and `fx_at` — freezes as ONE record, written only when the row holds no
 * capture yet (migrations 026 and 082). See the
 * CASE block below for why per-column COALESCE stopped being safe once a
 * capture could succeed for one currency and fail for another.
 *
 * #2118: this was parameterised so the intent- and approval-anchored writes
 * could not drift. Only the intent-anchored write survives.
 */
function evidenceBaseUpsertSql(conflictClause: string): string {
  return `INSERT INTO machine_payment_evidence (
      payment_intent_id, approval_request_id, agent_id, user_id, rail, proof_status, tx_hash,
      chain_id, resource_url, merchant_address, payer_address, settlement_address,
      token_symbol, token_address, amount_raw, amount_human, challenge_id,
      idempotency_key, challenge_payload, confirmed_at,
      amount_sek, fx_rate_sek, fx_source, fx_at, fx_rates
    ) VALUES (
      $1, $2, $3, $4, $5, 'payment_confirmed', LOWER($6::TEXT),
      $7, $8, LOWER($9::TEXT), LOWER($10::TEXT), LOWER($11::TEXT),
      $12, LOWER($13::TEXT), $14, $15, $16,
      $17, $18, $19,
      $20, $21, $22, $23, $24::JSONB
    )
    ${conflictClause}
    DO UPDATE SET
      rail = EXCLUDED.rail,
      tx_hash = EXCLUDED.tx_hash,
      chain_id = EXCLUDED.chain_id,
      resource_url = EXCLUDED.resource_url,
      merchant_address = EXCLUDED.merchant_address,
      payer_address = EXCLUDED.payer_address,
      settlement_address = EXCLUDED.settlement_address,
      token_symbol = EXCLUDED.token_symbol,
      token_address = EXCLUDED.token_address,
      amount_raw = EXCLUDED.amount_raw,
      amount_human = EXCLUDED.amount_human,
      challenge_id = EXCLUDED.challenge_id,
      idempotency_key = EXCLUDED.idempotency_key,
      challenge_payload = COALESCE(machine_payment_evidence.challenge_payload, EXCLUDED.challenge_payload),
      confirmed_at = EXCLUDED.confirmed_at,
      -- The book-time capture is written ATOMICALLY, by the one write that
      -- finds the row holding no capture at all (#2877). One predicate gates
      -- all five columns, so what the row holds is always one capture from one
      -- price read, never a mixture of two taken on different days.
      --
      -- Per-column COALESCE was safe only while the capture was all-or-nothing
      -- (pre-#2877, getBookTimeSekValue returned a value or null, so fx_at
      -- was non-NULL exactly when amount_sek was). getBookTimeCapture can
      -- succeed for the rate map and fail for SEK — the price source quotes
      -- per currency — which makes fx_at set, amount_sek NULL reachable. The
      -- proof-attach path re-runs this write weeks later and re-reads prices,
      -- so under COALESCE that row would fill amount_sek with THAT day's rate
      -- while fx_at still said settlement. Found by review before merge.
      --
      -- The gate is "this row holds NO capture yet", not "fx_at is null":
      -- keying on the timestamp alone would leave a row that somehow holds an
      -- amount without a timestamp open to a later rewrite, which is a caller
      -- invariant to rely on rather than a property of the statement. The
      -- repository's own freeze test writes exactly that shape.
      --
      -- The accepted cost: a row that captured anything keeps exactly what it
      -- captured. A pre-082 row (or a partial capture) never gains the missing
      -- half, because that half's book-time value is not knowable after the
      -- fact — a ledger in the missing currency reads it as not-ready, which
      -- is the honest answer rather than a rate from the wrong day.
      amount_sek = CASE WHEN machine_payment_evidence.fx_at IS NULL AND machine_payment_evidence.amount_sek IS NULL AND machine_payment_evidence.fx_rates IS NULL
        THEN EXCLUDED.amount_sek ELSE machine_payment_evidence.amount_sek END,
      fx_rate_sek = CASE WHEN machine_payment_evidence.fx_at IS NULL AND machine_payment_evidence.amount_sek IS NULL AND machine_payment_evidence.fx_rates IS NULL
        THEN EXCLUDED.fx_rate_sek ELSE machine_payment_evidence.fx_rate_sek END,
      fx_source = CASE WHEN machine_payment_evidence.fx_at IS NULL AND machine_payment_evidence.amount_sek IS NULL AND machine_payment_evidence.fx_rates IS NULL
        THEN EXCLUDED.fx_source ELSE machine_payment_evidence.fx_source END,
      fx_rates = CASE WHEN machine_payment_evidence.fx_at IS NULL AND machine_payment_evidence.amount_sek IS NULL AND machine_payment_evidence.fx_rates IS NULL
        THEN EXCLUDED.fx_rates ELSE machine_payment_evidence.fx_rates END,
      fx_at = CASE WHEN machine_payment_evidence.fx_at IS NULL AND machine_payment_evidence.amount_sek IS NULL AND machine_payment_evidence.fx_rates IS NULL
        THEN EXCLUDED.fx_at ELSE machine_payment_evidence.fx_at END,
      updated_at = NOW()`
}

export const UPSERT_EVIDENCE_BASE_FOR_INTENT_SQL = evidenceBaseUpsertSql(
  'ON CONFLICT (payment_intent_id)',
)

export interface EvidenceBaseInput {
  paymentIntentId: string | null
  /**
   * #2118: pinned to `null`. The COLUMN survives and historical rows still
   * carry values (migration 070), but no NEW evidence row can be anchored to
   * an approval — the type, not a convention, is what makes that impossible.
   */
  approvalRequestId: null
  agentId: string
  userId: string
  rail: string
  txHash: string
  chainId: number
  resourceUrl: string
  merchantAddress: string | null
  payerAddress: string
  settlementAddress: string
  tokenSymbol: string
  tokenAddress: string
  amountRaw: string
  amountHuman: string
  challengeId: string | null
  idempotencyKey: string | null
  challengePayload: string | null
  confirmedAt: string | null
  amountSek: number | string | null
  fxRateSek: number | string | null
  fxSource: string | null
  fxAt: string | null
  /**
   * Book-time token→currency rates for the supported ledger currencies (#2877),
   * serialised JSON. Frozen as part of the one capture, under the same
   * "row holds no capture yet" gate as the SEK columns: a later write neither
   * overwrites what was captured nor adds a half that was missing.
   */
  fxRates: string | null
}

export async function upsertEvidenceBase(
  input: EvidenceBaseInput,
  db: Executor = pool,
): Promise<void> {
  await db.query(UPSERT_EVIDENCE_BASE_FOR_INTENT_SQL, [
    input.paymentIntentId,
    input.approvalRequestId,
    input.agentId,
    input.userId,
    input.rail,
    input.txHash,
    input.chainId,
    input.resourceUrl,
    input.merchantAddress,
    input.payerAddress,
    input.settlementAddress,
    input.tokenSymbol,
    input.tokenAddress,
    input.amountRaw,
    input.amountHuman,
    input.challengeId,
    input.idempotencyKey,
    input.challengePayload,
    input.confirmedAt,
    input.amountSek,
    input.fxRateSek,
    input.fxSource,
    input.fxAt,
    input.fxRates,
  ])
}

// ── Evidence source reads (payment_intents / approval_requests projections) ──

export const FIND_INTENT_EVIDENCE_SOURCE_SQL = `SELECT 'payment_intent'::TEXT AS kind,
            id, agent_id, user_id, account_address, chain_id, token_symbol, token_address,
            to_address, amount_raw, amount_human, tx_hash, status, source,
            x402_resource_url, x402_merchant_address, x402_idempotency_key,
            payment_rail, payment_resource_url, merchant_address,
            machine_challenge_id, machine_idempotency_key, machine_metadata,
            execution_rail,
            delegation_hash,
            created_at,
            confirmed_at
     FROM payment_intents
     WHERE id = $1
       AND ($2::UUID IS NULL OR agent_id = $2)
     LIMIT 1`

export interface EvidenceSourceRow {
  /**
   * #2085: narrowed to the literal this query actually selects
   * (`'payment_intent'::TEXT AS kind`, FROM `payment_intents`). #2055 dropped
   * `approval_requests`, so no sibling read can widen it again without a
   * migration. Pinned by
   * `infra/repositories/__tests__/approval-kind-unconstructible.test.ts`.
   */
  kind: 'payment_intent'
  id: string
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
  source: string | null
  x402_resource_url: string | null
  x402_merchant_address: string | null
  x402_idempotency_key: string | null
  payment_rail: string | null
  payment_resource_url: string | null
  merchant_address: string | null
  machine_challenge_id: string | null
  machine_idempotency_key: string | null
  machine_metadata: Record<string, unknown> | string | null
  /** #2092: the rail the intent was authorized on — the erc7710 completion seam's guard. */
  execution_rail: string | null
  /**
   * #2094: the settlement child's hash. Intent-unique since the child is
   * salted from the intent id, so the completion seam can bind the reported
   * settlement to THIS payment via the DelegationManager's own
   * `RedeemedDelegation` log instead of to its transfer shape alone.
   */
  delegation_hash: string | null
  /** #2092: authorize time — the origin of the erc7710 settlement window. */
  created_at: string | null
  confirmed_at: string | null
}

/**
 * Evidence-source read used by the by-id recorder: `agentId` here is an
 * OPTIONAL narrowing (the caller may already be trusted, e.g. an internal
 * post-confirm hook), which the SQL expresses as `$2 IS NULL OR agent_id = $2`.
 */
export async function findIntentEvidenceSource(
  paymentIntentId: string,
  agentId: string | null,
  db: Executor = pool,
): Promise<EvidenceSourceRow | null> {
  const result = await db.query<EvidenceSourceRow>(FIND_INTENT_EVIDENCE_SOURCE_SQL, [
    paymentIntentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

/**
 * The stored PROOFS the #4319 proof ladder reads off the evidence row: the
 * X-PAYMENT header (Tier 1's attribution source) and the merchant receipt
 * payload (Tier 2's candidate hash). Read-only; `null` when the payment has
 * no evidence row yet — no header was stored, so Tier 1 cannot run and the
 * ladder falls to Tier 2 (never the reverse: the strongest proof first).
 */
export interface EvidenceProofsRow {
  payment_proof_header: string | null
  protocol_receipt_header: string | null
  protocol_receipt_payload: unknown
}

export const FIND_EVIDENCE_PROOFS_FOR_INTENT_SQL = `SELECT payment_proof_header,
              protocol_receipt_header,
              protocol_receipt_payload
         FROM machine_payment_evidence
        WHERE payment_intent_id = $1 AND ($2::UUID IS NULL OR agent_id = $2)
        LIMIT 1`

export async function findEvidenceProofsForIntent(
  paymentIntentId: string,
  agentId: string | null,
  db: Executor = pool,
): Promise<EvidenceProofsRow | null> {
  const result = await db.query<EvidenceProofsRow>(FIND_EVIDENCE_PROOFS_FOR_INTENT_SQL, [
    paymentIntentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

export const FIND_INTENT_FOR_EVIDENCE_SQL = `SELECT 'payment_intent'::TEXT AS kind,
            id, agent_id, user_id, account_address, chain_id, token_symbol, token_address,
            to_address, amount_raw, amount_human, tx_hash, status, source,
            x402_resource_url, x402_merchant_address, x402_idempotency_key,
            payment_rail, payment_resource_url, merchant_address,
            machine_challenge_id, machine_idempotency_key, machine_metadata,
            execution_rail,
            delegation_hash,
            created_at,
            confirmed_at
     FROM payment_intents
     WHERE id = $1 AND agent_id = $2
     LIMIT 1`

export async function findIntentForEvidenceScoped(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<EvidenceSourceRow | null> {
  const result = await db.query<EvidenceSourceRow>(FIND_INTENT_FOR_EVIDENCE_SQL, [
    paymentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

// #2055: `FIND_APPROVAL_FOR_EVIDENCE_SQL` / `findApprovalForEvidenceScoped`
// are gone with `approval_requests`. This note used to add that the evidence
// WRITE variants keyed on `approval_request_id` STAY, because the column
// survives the drop — true when it was written, and false as of #2118 below.
// The column's survival is still the reason the READ path stays; it stopped
// being a reason to keep the writes once nothing could reach them.
//
// #2118: the approval-keyed evidence/reconciliation WRITE builders that used
// to live here are DELETED. They were fully unreachable after #2085 — every
// caller resolved its reference column through `referenceColumnForPayment`
// (`modules/mpp/evidence.ts`) or the inlined literal in `reconciliation.ts`,
// and both always answered `'payment_intent_id'`. The removal is pinned by
// `__tests__/approval-reference-unreachable.test.ts`, which proves the write
// path unreachable AND the read path intact, on the real-DB harness.
//
// What deliberately SURVIVES, and why the deletion stops exactly here: the
// `approval_request_id` COLUMN and every READ of it. Migration 070 dropped
// `approval_requests` with CASCADE precisely so historical evidence and
// reconciliation rows would keep their values, and `mapEvidence` uses the
// column as those rows' only `payment_id` anchor — reachable today through
// `GET /receipts`. Removing the column or the fallback returns
// `payment_id: null` for every pre-#2055 receipt; the test asserts exactly that.

// ── Evidence attach (proof upgrade, lib/machine-payment-evidence.ts) ─────────

function evidenceAttachSql(referenceColumn: 'payment_intent_id'): string {
  return `UPDATE machine_payment_evidence
     SET proof_status = CASE
           WHEN $3 = 'protocol_receipt_attached' THEN $3
           WHEN proof_status = 'protocol_receipt_attached' THEN proof_status
           ELSE $3
         END,
         challenge_payload = COALESCE($4::JSONB, challenge_payload),
         selected_payment = COALESCE($5::JSONB, selected_payment),
         payment_proof_header_name = COALESCE($6, payment_proof_header_name),
         payment_proof_header = COALESCE($7, payment_proof_header),
         protocol_receipt_header_name = COALESCE($8, protocol_receipt_header_name),
         protocol_receipt_header = COALESCE($9, protocol_receipt_header),
         protocol_receipt_payload = COALESCE($10::JSONB, protocol_receipt_payload),
         merchant_status = COALESCE($11, merchant_status),
         delivery_reference = COALESCE($12, delivery_reference),
         updated_at = NOW()
     WHERE ${referenceColumn} = $1
       AND agent_id = $2
     RETURNING *`
}

export const ATTACH_EVIDENCE_FOR_INTENT_SQL = evidenceAttachSql('payment_intent_id')

export interface AttachEvidenceParams {
  paymentId: string
  agentId: string
  proofStatus: string
  challengePayload: string | null
  selectedPayment: string | null
  paymentProofHeaderName: string | null
  paymentProofHeader: string | null
  protocolReceiptHeaderName: string | null
  protocolReceiptHeader: string | null
  protocolReceiptPayload: string | null
  merchantStatus: number | null
  /**
   * #3778: the optional NON-SECRET delivery pointer ("Bik Bok 5 SEK, order
   * 6ac7…"). Validated upstream (`@haven_ai/core`'s `deliveryReferenceError`)
   * — a secret-shaped value never reaches this write. COALESCE keeps the
   * attach idempotent: a re-attach without one never clears a recorded one.
   */
  deliveryReference: string | null
}

export async function attachEvidenceProof<R extends QueryRow>(
  input: AttachEvidenceParams,
  db: Executor = pool,
): Promise<R | null> {
  const result = await db.query<R>(ATTACH_EVIDENCE_FOR_INTENT_SQL, [
    input.paymentId,
    input.agentId,
    input.proofStatus,
    input.challengePayload,
    input.selectedPayment,
    input.paymentProofHeaderName,
    input.paymentProofHeader,
    input.protocolReceiptHeaderName,
    input.protocolReceiptHeader,
    input.protocolReceiptPayload,
    input.merchantStatus,
    input.deliveryReference,
  ])
  return result.rows[0] ?? null
}

// ── Delivery-quality reports (#3770) ─────────────────────────────────────────

/**
 * #3770: the agent's evidence-only verdict on what a settled payment
 * DELIVERED. One row per (payment, agent); a re-report replaces the agent's
 * own row (last write wins, never another agent's). Writes NOTHING on
 * `payment_intents` — the report cannot touch `status`, `tx_hash`, any
 * amount, or `settled`; it is a fact ABOUT the payment, recorded beside it.
 */
export const UPSERT_DELIVERY_QUALITY_SQL = `
  INSERT INTO machine_payment_delivery_reports
    (payment_intent_id, agent_id, user_id, quality, note)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (payment_intent_id, agent_id)
  DO UPDATE SET quality = EXCLUDED.quality, note = EXCLUDED.note, updated_at = NOW()
  RETURNING quality, note, updated_at
`

export interface DeliveryQualityReportRow {
  quality: 'ok' | 'unusable' | 'partial'
  note: string | null
  updated_at: string
}

export async function upsertDeliveryQualityReport(
  input: {
    paymentIntentId: string
    agentId: string
    userId: string
    quality: DeliveryQualityReportRow['quality']
    note: string | null
  },
  db: Executor = pool,
): Promise<DeliveryQualityReportRow> {
  const result = await db.query<DeliveryQualityReportRow>(UPSERT_DELIVERY_QUALITY_SQL, [
    input.paymentIntentId,
    input.agentId,
    input.userId,
    input.quality,
    input.note,
  ])
  return result.rows[0]
}

/**
 * #3778: record the delivery reference on an EXISTING evidence row — the
 * #3475 eip3009 settlement branch of `attachMachinePaymentEvidence` returns
 * after the base write without reaching `attachEvidenceProof`, so a reference
 * supplied with that report would otherwise be dropped. Scoped to the
 * payment + agent exactly like every other evidence write; a row that does
 * not exist (base write failed) is a no-op, matching that branch's swallow.
 */
export async function setEvidenceDeliveryReference(
  paymentIntentId: string,
  agentId: string,
  deliveryReference: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(
    `UPDATE machine_payment_evidence
        SET delivery_reference = $3, updated_at = NOW()
      WHERE payment_intent_id = $1 AND agent_id = $2`,
    [paymentIntentId, agentId, deliveryReference],
  )
}

// ── Purchase correlation key (#4534) ─────────────────────────────────────────

/**
 * #4534: write the correlation key onto an EXISTING evidence row. Scoped to
 * the payment + agent exactly like every other evidence write.
 *
 * Both columns are FIRST-WRITE-WINS (`COALESCE`), the same discipline the
 * evidence row applies to every other piece of source material: a later
 * report never rewrites what the document already says, and a re-attach that
 * carries no correlation never clears one that was recorded. `parentPaymentId`
 * is null for the purchase leg itself and for a payment whose group has no
 * known purchase member yet — the backfill below fills it in when one lands.
 */
export const SET_EVIDENCE_PURCHASE_GROUP_SQL = `UPDATE machine_payment_evidence
   SET purchase_group_id = COALESCE(machine_payment_evidence.purchase_group_id, $3),
       parent_payment_id = COALESCE(machine_payment_evidence.parent_payment_id, $4),
       updated_at = NOW()
 WHERE payment_intent_id = $1
   AND agent_id = $2
 RETURNING id, purchase_group_id, parent_payment_id`

export interface EvidencePurchaseGroupRow {
  id: string
  purchase_group_id: string | null
  parent_payment_id: string | null
}

export async function setEvidencePurchaseGroup(
  input: {
    paymentIntentId: string
    agentId: string
    purchaseGroupId: string
    parentPaymentId: string | null
  },
  db: Executor = pool,
): Promise<EvidencePurchaseGroupRow | null> {
  const result = await db.query<EvidencePurchaseGroupRow>(SET_EVIDENCE_PURCHASE_GROUP_SQL, [
    input.paymentIntentId,
    input.agentId,
    input.purchaseGroupId,
    input.parentPaymentId,
  ])
  return result.rows[0] ?? null
}

/**
 * #4534: every evidence row of one purchase group, oldest first. The caller
 * classifies each member's route to find the purchase leg — the merchant's own
 * route is the only fact that distinguishes `invoice/pay` from
 * `invoice/create` and `invoice/status`.
 */
export const FIND_PURCHASE_GROUP_MEMBERS_SQL = `SELECT id, resource_url, purchase_group_id, parent_payment_id
   FROM machine_payment_evidence
  WHERE purchase_group_id = $1
    AND user_id = $2
  ORDER BY COALESCE(confirmed_at, created_at) ASC, id ASC`

export interface PurchaseGroupMemberRow {
  id: string
  resource_url: string | null
  purchase_group_id: string | null
  parent_payment_id: string | null
}

export async function findPurchaseGroupMembers(
  purchaseGroupId: string,
  userId: string,
  db: Executor = pool,
): Promise<PurchaseGroupMemberRow[]> {
  const result = await db.query<PurchaseGroupMemberRow>(FIND_PURCHASE_GROUP_MEMBERS_SQL, [
    purchaseGroupId,
    userId,
  ])
  return result.rows
}

/**
 * #4534: when the PURCHASE leg lands, point the group's FEE legs that have no
 * parent yet at it. This is what makes the link independent of settlement
 * order: `invoice/create` settles before `invoice/pay`, so the fee row is
 * written first and its parent is filled in here.
 *
 * The caller passes the ids it classified as fee legs, rather than the SQL
 * excluding only the purchase row. Two reasons, both about never guessing:
 * a member whose merchant route the map does not recognise is not linked (its
 * leg is unknown), and a SECOND purchase leg in the same group (a retried
 * `invoice/pay`) never becomes a child of the first — a purchase's parent is
 * null by definition.
 */
export const BACKFILL_PURCHASE_GROUP_PARENT_SQL = `UPDATE machine_payment_evidence
   SET parent_payment_id = $3,
       updated_at = NOW()
 WHERE purchase_group_id = $1
   AND user_id = $2
   AND id = ANY($4::uuid[])
   AND parent_payment_id IS NULL`

export async function backfillPurchaseGroupParent(
  purchaseGroupId: string,
  userId: string,
  parentPaymentId: string,
  feeMemberIds: string[],
  db: Executor = pool,
): Promise<void> {
  if (feeMemberIds.length === 0) return
  await db.query(BACKFILL_PURCHASE_GROUP_PARENT_SQL, [
    purchaseGroupId,
    userId,
    parentPaymentId,
    feeMemberIds,
  ])
}

// ── Receipts list + evidence echo (routes/machine-payments.ts) ───────────────

// #2960: `intent_delegate_address` / `intent_delegate_account_address` are
// the delegate that PAID this intent and its erc7710 delegate account,
// captured at authorize time — NOT `agents.delegate_address`, which rotates
// on rekey and would silently repaint a historical receipt's payer.
// #3128: keyset paging on (created_at, id) — the agent index
// (`idx_machine_payment_evidence_agent_created`) orders by (agent_id,
// created_at DESC); `id` is the tiebreak the planner adds by incremental
// sort — with the cursor being the LAST receipt id the caller saw. A cursor that names another agent's receipt (or no receipt) resolves
// to NULL in the subquery, and `(row) < NULL` is never true: the page is
// empty rather than another agent's history. `$3::uuid IS NULL` is the
// first page.
export const LIST_EVIDENCE_RECEIPTS_SQL = `SELECT e.*, pi.machine_metadata->>'settlement_scheme' AS settlement_scheme,
              pi.machine_metadata->>'delegate_account_address' AS intent_delegate_account_address,
              pi.machine_metadata->>'merchant_settlement_tx_hash' AS verified_merchant_settlement_tx_hash,
              pi.budget_delegation_hash,
              pi.delegate_address AS intent_delegate_address,
              dq.quality AS delivery_quality,
              dq.note AS delivery_note,
              dq.updated_at AS delivery_reported_at,
              ${OWNER_COMPANY_DETAILS_JOIN_COLUMNS}
       FROM machine_payment_evidence e
       LEFT JOIN payment_intents pi ON pi.id = e.payment_intent_id
       LEFT JOIN owner_company_details ocd ON ocd.user_id = e.user_id
       LEFT JOIN machine_payment_delivery_reports dq ON dq.payment_intent_id = e.payment_intent_id AND dq.agent_id = e.agent_id
       WHERE e.agent_id = $1
         AND ($3::uuid IS NULL OR (e.created_at, e.id) < (
           SELECT c.created_at, c.id FROM machine_payment_evidence c WHERE c.id = $3::uuid AND c.agent_id = $1
         ))
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT $2`

export const COUNT_EVIDENCE_RECEIPTS_SQL = `SELECT COUNT(*)::text AS total FROM machine_payment_evidence WHERE agent_id = $1`

// #3128 review: a well-formed cursor that names no receipt OF THIS AGENT
// must be refused, not answered with an empty page beside a non-zero total
// — the ambiguity the page exists to remove. Resolved under the agent id, so
// another agent's receipt id is "unresolved", never a probe result.
export const RESOLVE_RECEIPT_CURSOR_SQL = `SELECT 1 AS found FROM machine_payment_evidence WHERE id = $2 AND agent_id = $1`

export async function receiptCursorResolvesForAgent(agentId: string, cursor: string, db: Executor = pool): Promise<boolean> {
  const result = await db.query<{ found: number }>(RESOLVE_RECEIPT_CURSOR_SQL, [agentId, cursor])
  return result.rows.length > 0
}

export async function listEvidenceReceiptsForAgent<R extends QueryRow>(
  agentId: string,
  limit: number,
  cursor: string | null = null,
  db: Executor = pool,
): Promise<R[]> {
  const result = await db.query<R>(LIST_EVIDENCE_RECEIPTS_SQL, [agentId, limit, cursor])
  return result.rows
}

/** #3128: how many receipts Haven holds for the agent — the figure that makes an empty page mean "none", not "not yet". */
export async function countEvidenceReceiptsForAgent(agentId: string, db: Executor = pool): Promise<number> {
  const result = await db.query<{ total: string }>(COUNT_EVIDENCE_RECEIPTS_SQL, [agentId])
  return Number(result.rows[0]?.total ?? 0)
}

// #2960: same intent-captured delegate/delegate-account columns as
// `LIST_EVIDENCE_RECEIPTS_SQL`, so the evidence-attach echo and the
// receipts list report the same truth.
export const GET_INTENT_SETTLEMENT_FIELDS_SQL = `SELECT machine_metadata->>'settlement_scheme' AS settlement_scheme, budget_delegation_hash,
             delegate_address AS intent_delegate_address,
             machine_metadata->>'delegate_account_address' AS intent_delegate_account_address,
             machine_metadata->>'merchant_settlement_tx_hash' AS verified_merchant_settlement_tx_hash
             FROM payment_intents WHERE id = $1`

export interface IntentSettlementFields {
  settlement_scheme: string | null
  budget_delegation_hash: string | null
  intent_delegate_address: string | null
  intent_delegate_account_address: string | null
  /** #3475: the eip3009 merchant settlement hash Haven verified on-chain, if any. */
  verified_merchant_settlement_tx_hash: string | null
}

/** Echo enrichment for the evidence 202 (#1118 review NB2). */
export async function getIntentSettlementFields(
  paymentIntentId: string,
  db: Executor = pool,
): Promise<IntentSettlementFields | null> {
  const result = await db.query<IntentSettlementFields>(GET_INTENT_SETTLEMENT_FIELDS_SQL, [
    paymentIntentId,
  ])
  return result.rows[0] ?? null
}

// ── Reconciliation events ────────────────────────────────────────────────────

export interface ReconciliationPaymentRow {
  id: string
  /**
   * #2085: narrowed to the literal this query actually selects
   * (`'payment_intent'::TEXT AS kind`, FROM `payment_intents`). #2055 dropped
   * `approval_requests`, so no sibling read can widen it again without a
   * migration. Pinned by
   * `infra/repositories/__tests__/approval-kind-unconstructible.test.ts`.
   */
  kind: 'payment_intent'
  user_id: string
  tx_hash: string | null
  status: string
  payment_rail: string | null
  source: string | null
  payment_resource_url: string | null
  x402_resource_url: string | null
  merchant_address: string | null
  x402_merchant_address: string | null
  machine_challenge_id: string | null
  machine_idempotency_key: string | null
  x402_idempotency_key: string | null
}

export const FIND_RECONCILIATION_INTENT_SQL = `SELECT 'payment_intent'::TEXT AS kind,
              id, user_id, tx_hash, status, payment_rail, source,
              payment_resource_url, x402_resource_url,
              merchant_address, x402_merchant_address,
              machine_challenge_id, machine_idempotency_key, x402_idempotency_key
       FROM payment_intents
       WHERE id = $1 AND agent_id = $2
       LIMIT 1`

export async function findReconciliationIntent(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<ReconciliationPaymentRow | null> {
  const result = await db.query<ReconciliationPaymentRow>(FIND_RECONCILIATION_INTENT_SQL, [
    paymentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

// #2055: `FIND_RECONCILIATION_APPROVAL_SQL` / `findReconciliationApproval`
// are gone with `approval_requests` (see the evidence-read note above).

/**
 * #5199: what Haven itself knows about whether a payment's merchant was paid.
 * `settlement_scheme` is recorded at authorize; `verified_merchant_settlement_tx_hash`
 * is written only after the delegate-to-merchant transfer was verified
 * on-chain (the same value the status read's `hasVerifiedMerchantSettlement`
 * keys on).
 */
export const FIND_MERCHANT_SETTLEMENT_FACTS_SQL = `SELECT machine_metadata->>'settlement_scheme' AS settlement_scheme,
              machine_metadata->>'merchant_settlement_tx_hash' AS verified_merchant_settlement_tx_hash
       FROM payment_intents
       WHERE id = $1 AND agent_id = $2
       LIMIT 1`

export interface MerchantSettlementFacts {
  settlement_scheme: string | null
  verified_merchant_settlement_tx_hash: string | null
}

/** `agentId` is REQUIRED: the read is scoped to the calling agent's own payment. */
export async function findMerchantSettlementFacts(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<MerchantSettlementFacts | null> {
  const result = await db.query<MerchantSettlementFacts>(FIND_MERCHANT_SETTLEMENT_FACTS_SQL, [paymentId, agentId])
  return result.rows[0] ?? null
}

function reconciliationEventUpsertSql(conflictColumn: 'payment_intent_id'): string {
  return `INSERT INTO machine_payment_reconciliation_events (
        agent_id, user_id, payment_intent_id, approval_request_id, rail, event_type, tx_hash,
        resource_url, merchant_address, machine_challenge_id, machine_idempotency_key,
        reason, details
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT (${conflictColumn}, event_type)
        WHERE ${conflictColumn} IS NOT NULL
      DO UPDATE SET
        tx_hash = EXCLUDED.tx_hash,
        resource_url = EXCLUDED.resource_url,
        merchant_address = EXCLUDED.merchant_address,
        machine_challenge_id = EXCLUDED.machine_challenge_id,
        machine_idempotency_key = EXCLUDED.machine_idempotency_key,
        reason = EXCLUDED.reason,
        details = EXCLUDED.details,
        status = 'open',
        updated_at = NOW()
      WHERE machine_payment_reconciliation_events.status <> 'resolved'
      RETURNING id, status, created_at`
}

export const UPSERT_RECONCILIATION_EVENT_FOR_INTENT_SQL =
  reconciliationEventUpsertSql('payment_intent_id')

export interface ReconciliationEventRow {
  id: string
  status: string
  created_at: string
}

export interface UpsertReconciliationEventInput {
  agentId: string
  userId: string
  paymentIntentId: string | null
  /** #2118: pinned to `null` — see `EvidenceBaseInput.approvalRequestId`. */
  approvalRequestId: null
  rail: string
  eventType: string
  txHash: string
  resourceUrl: string | null
  merchantAddress: string | null
  machineChallengeId: string | null
  machineIdempotencyKey: string | null
  reason: string | null
  details: string | null
}

/**
 * Upsert an agent-reported reconciliation event, re-opening a non-resolved
 * one. Returns `null` when the guarded upsert matched nothing (the existing
 * event is already resolved) — callers reload with `findReconciliationEvent`.
 */
export async function upsertReconciliationEvent(
  input: UpsertReconciliationEventInput,
  db: Executor = pool,
): Promise<ReconciliationEventRow | null> {
  const result = await db.query<ReconciliationEventRow>(UPSERT_RECONCILIATION_EVENT_FOR_INTENT_SQL, [
    input.agentId,
    input.userId,
    input.paymentIntentId,
    input.approvalRequestId,
    input.rail,
    input.eventType,
    input.txHash,
    input.resourceUrl,
    input.merchantAddress,
    input.machineChallengeId,
    input.machineIdempotencyKey,
    input.reason,
    input.details,
  ])
  return result.rows[0] ?? null
}

function reconciliationEventFindSql(conflictColumn: 'payment_intent_id'): string {
  return `SELECT id, status, created_at
         FROM machine_payment_reconciliation_events
         WHERE ${conflictColumn} = $1
           AND agent_id = $2
           AND event_type = $3
         LIMIT 1`
}

export const FIND_RECONCILIATION_EVENT_FOR_INTENT_SQL =
  reconciliationEventFindSql('payment_intent_id')

export async function findReconciliationEvent(
  paymentId: string,
  agentId: string,
  eventType: string,
  db: Executor = pool,
): Promise<ReconciliationEventRow | null> {
  const result = await db.query<ReconciliationEventRow>(
    FIND_RECONCILIATION_EVENT_FOR_INTENT_SQL,
    [paymentId, agentId, eventType],
  )
  return result.rows[0] ?? null
}

/**
 * #3475: the evidence row of one intent, read as it stands. The eip3009
 * settlement report records its hash on the intent and must not rewrite the
 * row's proof status (a verified settlement is not a merchant response), so it
 * echoes the row through this read instead of through the attach UPDATE.
 */
export const FIND_EVIDENCE_FOR_INTENT_SQL = `SELECT *
     FROM machine_payment_evidence
     WHERE payment_intent_id = $1
       AND agent_id = $2
     LIMIT 1`

export async function findEvidenceForIntent<R extends QueryRow>(
  paymentIntentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<R | null> {
  const result = await db.query<R>(FIND_EVIDENCE_FOR_INTENT_SQL, [paymentIntentId, agentId])
  return result.rows[0] ?? null
}

/**
 * #2292: does this payment already carry a CLIENT-UPGRADED evidence row —
 * i.e. has a merchant response been recorded for it?
 *
 * The same predicate `FIND_INTENT_STATUS_ROW_SQL` derives as
 * `merchant_leg_reported`, asked directly. `payment_confirmed` is the base
 * row the backend writes at funding-confirm and is deliberately NOT a
 * merchant response; only the two upgraded statuses count.
 */
export const HAS_MERCHANT_RESPONSE_EVIDENCE_SQL = `SELECT 1
     FROM machine_payment_evidence
     WHERE payment_intent_id = $1
       AND agent_id = $2
       AND proof_status IN ('merchant_response_observed', 'protocol_receipt_attached')
     LIMIT 1`

export async function hasMerchantResponseEvidence(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query(HAS_MERCHANT_RESPONSE_EVIDENCE_SQL, [paymentId, agentId])
  return result.rows.length > 0
}

function resolveReconciliationForPaymentSql(referenceColumn: 'payment_intent_id'): string {
  return `UPDATE machine_payment_reconciliation_events
       SET status = 'resolved',
           updated_at = NOW()
       WHERE ${referenceColumn} = $1
         AND agent_id = $2
         AND status = 'open'
         AND event_type = 'merchant_retry_rejected_after_payment'`
}

export const RESOLVE_RECONCILIATION_FOR_INTENT_SQL =
  resolveReconciliationForPaymentSql('payment_intent_id')

/** A settle proof arrived for this payment — close its stranded-funds flag. */
export async function resolveReconciliationForPayment(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(RESOLVE_RECONCILIATION_FOR_INTENT_SQL, [paymentId, agentId])
}

/**
 * #5199 step 2: a merchant response was recorded for this payment, so an open
 * `merchant_call_failed_after_settlement` event on it is closed: the call that
 * had failed was delivered after all (the buyer presented the payment again).
 * Its own statement and its own caller, apart from the stranded-funds resolve
 * above: that one runs on a settlement proof too, which says the merchant was
 * paid and nothing about delivery, and must leave this event open.
 */
export const RESOLVE_CALL_FAILED_FOR_INTENT_SQL = `UPDATE machine_payment_reconciliation_events
       SET status = 'resolved',
           updated_at = NOW()
       WHERE payment_intent_id = $1
         AND agent_id = $2
         AND status = 'open'
         AND event_type = 'merchant_call_failed_after_settlement'`

export async function resolveCallFailedForPayment(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(RESOLVE_CALL_FAILED_FOR_INTENT_SQL, [paymentId, agentId])
}

export const RESOLVE_STRANDED_EVENTS_FOR_AGENT_SQL = `UPDATE machine_payment_reconciliation_events
       SET status = 'resolved', updated_at = NOW()
       WHERE agent_id = $1
         AND status <> 'resolved'
         AND event_type = 'merchant_retry_rejected_after_payment'`

/** A successful sweep recovered the stranded funds — close the open flags. */
export async function resolveStrandedEventsForAgent(
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(RESOLVE_STRANDED_EVENTS_FOR_AGENT_SQL, [agentId])
}

export const INSERT_RESIDUE_EVENT_SQL = `INSERT INTO machine_payment_reconciliation_events (
      agent_id, user_id, payment_intent_id, rail, event_type, tx_hash,
      resource_url, merchant_address, reason, details
    ) VALUES ($1, $2, $3, $4, 'delegate_residue_after_settlement', $5, $6, $7, $8, $9)
    ON CONFLICT (payment_intent_id, event_type)
      WHERE payment_intent_id IS NOT NULL
    DO UPDATE SET details = EXCLUDED.details, updated_at = NOW()`

export interface ResidueEventInput {
  agentId: string
  userId: string
  paymentIntentId: string
  rail: string
  txHash: string | null
  resourceUrl: string | null
  merchantAddress: string | null
  reason: string
  details: string
}

/** #716: flag funds still on the delegate right after a settle proof. */
export async function insertResidueEvent(
  input: ResidueEventInput,
  db: Executor = pool,
): Promise<void> {
  await db.query(INSERT_RESIDUE_EVENT_SQL, [
    input.agentId,
    input.userId,
    input.paymentIntentId,
    input.rail,
    input.txHash,
    input.resourceUrl,
    input.merchantAddress,
    input.reason,
    input.details,
  ])
}

// ── Delegate sweeps (routes/machine-payments.ts) ─────────────────────────────

export interface DelegateSweepRow {
  id: string
  chain_id: number
  token_address: string
  from_address: string
  to_address: string
  value_atomic: string
  valid_after: string
  valid_before: string
  nonce: string
  status: string
  tx_hash: string | null
}

export const INSERT_PREPARED_SWEEP_SQL = `INSERT INTO delegate_sweeps (
        agent_id, user_id, chain_id, token_address, from_address, to_address,
        value_atomic, valid_after, valid_before, nonce, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'prepared')`

export interface NewPreparedSweep {
  agentId: string
  userId: string
  chainId: number
  tokenAddress: string
  fromAddress: string
  toAddress: string
  valueAtomic: string
  validAfter: string
  validBefore: string
  nonce: string
}

export interface AgentAccountBindingRow {
  account_address: string | null
}

/** The same agent-row lock used by Safe unlink, so recovery cannot use stale binding data. */
export const LOCK_AGENT_ACCOUNT_BINDING_SQL = `SELECT us.account_address
       FROM agents a
       LEFT JOIN smart_accounts us ON us.id = a.account_id
       WHERE a.id = $1 AND a.user_id = $2
       FOR UPDATE OF a`

async function lockAgentAccountBinding(
  agentId: string,
  userId: string,
  db: Executor,
): Promise<AgentAccountBindingRow | null> {
  const result = await db.query<AgentAccountBindingRow>(LOCK_AGENT_ACCOUNT_BINDING_SQL, [agentId, userId])
  return result.rows[0] ?? null
}

function matchesAccountAddress(current: string | null, expected: string): boolean {
  return Boolean(current && current.toLowerCase() === expected.toLowerCase())
}

export async function insertPreparedSweep(
  input: NewPreparedSweep,
  db: Executor = pool,
): Promise<void> {
  await db.query(INSERT_PREPARED_SWEEP_SQL, [
    input.agentId,
    input.userId,
    input.chainId,
    input.tokenAddress,
    input.fromAddress,
    input.toAddress,
    input.valueAtomic,
    input.validAfter,
    input.validBefore,
    input.nonce,
  ])
}

/** Insert only while the agent still points at the authorization destination. */
export async function insertPreparedSweepForBoundAgent(
  input: NewPreparedSweep,
  db: Executor = pool,
): Promise<boolean> {
  return withTransaction(db, async (tx) => {
    const binding = await lockAgentAccountBinding(input.agentId, input.userId, tx)
    if (!matchesAccountAddress(binding?.account_address ?? null, input.toAddress)) return false
    await tx.query(INSERT_PREPARED_SWEEP_SQL, [
      input.agentId,
      input.userId,
      input.chainId,
      input.tokenAddress,
      input.fromAddress,
      input.toAddress,
      input.valueAtomic,
      input.validAfter,
      input.validBefore,
      input.nonce,
    ])
    return true
  })
}

export const FIND_SWEEP_BY_NONCE_SQL = `SELECT id, chain_id, token_address, from_address, to_address, value_atomic,
              valid_after, valid_before, nonce, status, tx_hash
       FROM delegate_sweeps
       WHERE nonce = $1 AND agent_id = $2
       LIMIT 1`

export async function findSweepByNonce(
  nonce: string,
  agentId: string,
  db: Executor = pool,
): Promise<DelegateSweepRow | null> {
  const result = await db.query<DelegateSweepRow>(FIND_SWEEP_BY_NONCE_SQL, [nonce, agentId])
  return result.rows[0] ?? null
}

export const FIND_SWEEP_BY_ID_SQL = `SELECT id, chain_id, token_address, from_address, to_address, value_atomic,
                valid_after, valid_before, nonce, status, tx_hash
         FROM delegate_sweeps WHERE id = $1 LIMIT 1`

/** Reload after a lost claim CAS — reports whether the winner already relayed. */
export async function findSweepById(
  sweepId: string,
  db: Executor = pool,
): Promise<DelegateSweepRow | null> {
  const result = await db.query<DelegateSweepRow>(FIND_SWEEP_BY_ID_SQL, [sweepId])
  return result.rows[0] ?? null
}

export const EXPIRE_PREPARED_SWEEP_SQL = `UPDATE delegate_sweeps SET status = 'expired' WHERE id = $1 AND status = 'prepared'`

export async function expirePreparedSweep(sweepId: string, db: Executor = pool): Promise<void> {
  await db.query(EXPIRE_PREPARED_SWEEP_SQL, [sweepId])
}

export const CLAIM_PREPARED_SWEEP_SQL = `UPDATE delegate_sweeps SET status = 'submitting'
       WHERE id = $1 AND status = 'prepared'
       RETURNING id`

/**
 * Atomically claim the prepared sweep before relaying. Two concurrent submits
 * can otherwise both broadcast — this compare-and-swap is the guard; the loser
 * re-reads and replays instead of relaying. False when the claim was lost.
 */
export async function claimPreparedSweep(sweepId: string, db: Executor = pool): Promise<boolean> {
  const result = await db.query<{ id: string }>(CLAIM_PREPARED_SWEEP_SQL, [sweepId])
  return result.rows.length > 0
}

export type BoundSweepClaim = 'claimed' | 'already_claimed' | 'not_bound'

/**
 * Revalidate the live Safe binding and claim in one transaction. Safe unlink
 * takes the same agent-row lock and refuses while a prepared/submitting sweep
 * exists, closing both sides of the race.
 */
export async function claimPreparedSweepForBoundAgent(
  sweepId: string,
  agentId: string,
  userId: string,
  accountAddress: string,
  db: Executor = pool,
): Promise<BoundSweepClaim> {
  return withTransaction(db, async (tx) => {
    const binding = await lockAgentAccountBinding(agentId, userId, tx)
    if (!matchesAccountAddress(binding?.account_address ?? null, accountAddress)) return 'not_bound'
    const result = await tx.query<{ id: string }>(CLAIM_PREPARED_SWEEP_SQL, [sweepId])
    return result.rows.length > 0 ? 'claimed' : 'already_claimed'
  })
}

export const RELEASE_SWEEP_CLAIM_SQL = `UPDATE delegate_sweeps SET status = 'prepared' WHERE id = $1 AND status = 'submitting'`

/** #717: a relayer-budget refusal releases the claim so the sweep stays retryable. */
export async function releaseSweepClaim(sweepId: string, db: Executor = pool): Promise<void> {
  await db.query(RELEASE_SWEEP_CLAIM_SQL, [sweepId])
}

export const MARK_SWEEP_FAILED_SQL = `UPDATE delegate_sweeps SET status = 'failed', error_message = $1 WHERE id = $2 AND status = 'submitting'`

export async function markSweepFailed(
  errorMessage: string,
  sweepId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(MARK_SWEEP_FAILED_SQL, [errorMessage, sweepId])
}

export const MARK_SWEEP_SUBMITTED_SQL = `UPDATE delegate_sweeps SET status = 'submitted', tx_hash = $1, submitted_at = NOW()
       WHERE id = $2 AND status = 'submitting'`

export async function markSweepSubmitted(
  txHash: string,
  sweepId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(MARK_SWEEP_SUBMITTED_SQL, [txHash, sweepId])
}

// ── #5035: outcome-unknown sweeps ───────────────────────────────────────────
//
// A sweep whose receipt wait timed out (or whose broadcast answer was lost)
// after the transaction was broadcast is NOT a failure: the tx may still land.
// It is booked `outcome_unknown` with the hash it was broadcast under, and a
// confirmer decides the real outcome from USDC `authorizationState(from, nonce)`
// — independent of which hash mined. `outcome_unknown` is deliberately NOT
// `submitted`: six queries read `ds.status = 'submitted'` as "landed"
// (analytics.ts:184/:344/:447, dashboard.ts:550/:695,
// transaction-history.ts:319), and an unconfirmed sweep must not count as one.

export const MARK_SWEEP_OUTCOME_UNKNOWN_SQL = `UPDATE delegate_sweeps
       SET status = 'outcome_unknown', tx_hash = $1
       WHERE id = $2 AND status = 'submitting'`

/** Book a broadcast sweep whose outcome is not confirmed yet, keeping its hash. */
export async function markSweepOutcomeUnknown(
  txHash: string,
  sweepId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(MARK_SWEEP_OUTCOME_UNKNOWN_SQL, [txHash, sweepId])
}

export const MARK_SWEEP_SUBMITTED_FROM_OUTCOME_UNKNOWN_SQL = `UPDATE delegate_sweeps
       SET status = 'submitted', tx_hash = $1, submitted_at = NOW()
       WHERE id = $2 AND status = 'outcome_unknown'`

/**
 * The confirmer's terminal write: the authorization is used on-chain, so the
 * sweep landed. The hash is the one that actually mined (the first broadcast
 * hash or a bump-worker replacement), which is what transaction-history
 * attribution matches on.
 */
export async function markSweepSubmittedFromOutcomeUnknown(
  txHash: string,
  sweepId: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query(MARK_SWEEP_SUBMITTED_FROM_OUTCOME_UNKNOWN_SQL, [txHash, sweepId])
  return (result.rowCount ?? 0) > 0
}

export const MARK_SWEEP_FAILED_FROM_OUTCOME_UNKNOWN_SQL = `UPDATE delegate_sweeps
       SET status = 'failed', error_message = $1
       WHERE id = $2 AND status = 'outcome_unknown'`

/**
 * The confirmer's other terminal write: the authorization expired unused, so
 * the sweep can never land. Only reachable once `valid_before` has passed.
 */
export async function markSweepFailedFromOutcomeUnknown(
  errorMessage: string,
  sweepId: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query(MARK_SWEEP_FAILED_FROM_OUTCOME_UNKNOWN_SQL, [errorMessage, sweepId])
  return (result.rowCount ?? 0) > 0
}

export interface OutcomeUnknownSweepRow extends DelegateSweepRow {
  agent_id: string
  user_id: string
  created_at: Date
}

export const FIND_OUTCOME_UNKNOWN_SWEEPS_SQL = `SELECT id, agent_id, user_id, chain_id, token_address,
              from_address, to_address, value_atomic, valid_after, valid_before,
              nonce, status, tx_hash, created_at
       FROM delegate_sweeps
       WHERE status = 'outcome_unknown'
       ORDER BY created_at, id
       LIMIT $1`

/** The confirmer's candidate set, oldest first. */
export async function findOutcomeUnknownSweeps(
  limit: number,
  db: Executor = pool,
): Promise<OutcomeUnknownSweepRow[]> {
  const result = await db.query<OutcomeUnknownSweepRow>(FIND_OUTCOME_UNKNOWN_SWEEPS_SQL, [limit])
  return result.rows
}

export const FIND_OPEN_OUTCOME_UNKNOWN_SWEEP_FOR_AGENT_SQL = `SELECT id, chain_id, token_address, from_address, to_address,
              value_atomic, valid_after, valid_before, nonce, status, tx_hash
       FROM delegate_sweeps
       WHERE agent_id = $1 AND status = 'outcome_unknown'
       ORDER BY created_at DESC
       LIMIT 1`

/**
 * #5035: the in-flight sweep prepare must not mint a second authorization
 * around. Returns the newest unresolved sweep for the agent, if any — the full
 * row, so prepare can answer its current state instead of only refusing.
 */
export async function findOpenOutcomeUnknownSweepForAgent(
  agentId: string,
  db: Executor = pool,
): Promise<DelegateSweepRow | null> {
  const result = await db.query<DelegateSweepRow>(
    FIND_OPEN_OUTCOME_UNKNOWN_SWEEP_FOR_AGENT_SQL,
    [agentId],
  )
  return result.rows[0] ?? null
}

// ── Merchant receipts (#956, lib/merchant-receipt.ts) ────────────────────────

// #2055: the `approval_requests` join half is gone with the table —
// approval-anchored evidence rows keep their column value but are no longer
// reachable through this lookup (queue-history readability waived, #2021).
export const FIND_EVIDENCE_ANCHOR_FOR_AGENT_SQL = `SELECT mpe.id, mpe.user_id
     FROM machine_payment_evidence mpe
     JOIN payment_intents pi ON pi.id = mpe.payment_intent_id
     WHERE mpe.payment_intent_id = $1
       AND pi.agent_id = $2`

export interface EvidenceAnchorRow {
  id: string
  user_id: string
}

/**
 * The evidence row is the anchor (#498's receiptRef) — agent-scoped via the
 * intent join so an agent can only annotate its own payments.
 */
export async function findEvidenceAnchorForAgent(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<EvidenceAnchorRow | null> {
  const result = await db.query<EvidenceAnchorRow>(FIND_EVIDENCE_ANCHOR_FOR_AGENT_SQL, [
    paymentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

export const INSERT_MERCHANT_RECEIPT_SQL = `INSERT INTO merchant_receipts (evidence_id, url, inline_json)
     VALUES ($1, $2, $3)
     ON CONFLICT (evidence_id) DO NOTHING
     RETURNING evidence_id`

/**
 * First write wins — a merchant's receipt for a settled payment is immutable
 * source material; duplicates are dropped, never replaced. True when stored.
 */
export async function insertMerchantReceiptOnce(
  evidenceId: string,
  url: string | null,
  inlineJson: string | null,
  db: Executor = pool,
): Promise<boolean> {
  const inserted = await db.query(INSERT_MERCHANT_RECEIPT_SQL, [evidenceId, url, inlineJson])
  return inserted.rows.length > 0
}

export const GET_MERCHANT_RECEIPT_SQL = `SELECT url, inline_json FROM merchant_receipts WHERE evidence_id = $1`

export interface MerchantReceiptRow {
  url: string | null
  inline_json: unknown
}

export async function getMerchantReceiptRow(
  evidenceId: string,
  db: Executor = pool,
): Promise<MerchantReceiptRow | null> {
  const result = await db.query<MerchantReceiptRow>(GET_MERCHANT_RECEIPT_SQL, [evidenceId])
  return result.rows[0] ?? null
}

// ── Receipt underlag source (moved from modules/accounting/receipt-underlag.ts, #999)

// #4533: TWO sources, one shape. The evidence row is the protocol-payment
// source (its id is the entry's `receiptRef`). A direct payment has no
// evidence row, so its `receiptRef` is the intent id and the intent itself
// supplies the settlement facts — without this branch the Accounted connector
// would skip the payment with "receipt evidence not found" and no document
// would ever be uploaded.
// #4824: the render inputs pinned at the payment's first render ride the same
// read — one query returns the source row AND the pin, so the renderer never
// pays a second round trip to learn what it must reproduce.
export const LOAD_RECEIPT_UNDERLAG_SOURCE_SQL = `SELECT mpe.tx_hash, mpe.chain_id, mpe.merchant_address,
            pi.sign_hash, pi.signature, pi.delegate_address,
            pi.machine_metadata->'accounting_underlag_inputs' AS pinned_underlag_inputs
     FROM machine_payment_evidence mpe
     LEFT JOIN payment_intents pi ON pi.id = mpe.payment_intent_id
     WHERE mpe.id = $1 AND mpe.user_id = $2
     UNION ALL
     SELECT pi.tx_hash, pi.chain_id, pi.to_address AS merchant_address,
            pi.sign_hash, pi.signature, pi.delegate_address,
            pi.machine_metadata->'accounting_underlag_inputs' AS pinned_underlag_inputs
     FROM payment_intents pi
     WHERE pi.id = $1 AND pi.user_id = $2
       AND ${DIRECT_PAYMENT_RAIL_SQL}
     LIMIT 1`
export interface UnderlagSourceRow {
  tx_hash: string | null
  chain_id: number | null
  merchant_address: string | null
  sign_hash: string | null
  signature: string | null
  delegate_address: string | null
  /**
   * #4824: the underlag render inputs pinned at the payment's first render
   * (`payment_intents.machine_metadata->'accounting_underlag_inputs'`), or
   * null when the payment has never rendered. Typed `unknown` because the
   * renderer validates it — a JSONB column written by an older or newer build
   * must never be trusted into a document.
   */
  pinned_underlag_inputs?: unknown
}

/**
 * `userId` is REQUIRED — the underlag join is tenant-scoped on the evidence
 * row. Returns null only when the evidence row genuinely does not exist; a
 * query FAILURE throws so the caller degrades with a "lookup failed" note
 * rather than a false "no receipt exists" diagnosis.
 */
export async function loadReceiptUnderlagSource(
  evidenceId: string,
  userId: string,
  db: Executor = pool,
): Promise<UnderlagSourceRow | null> {
  const result = await db.query<UnderlagSourceRow>(LOAD_RECEIPT_UNDERLAG_SOURCE_SQL, [
    evidenceId,
    userId,
  ])
  return result.rows[0] ?? null
}

// ── Booked-hash pin (#3767 B2) ────────────────────────────────────────────────
//
// What the accounting surfaces book for a payment is decided ONCE, at its
// first feed claim, and frozen here — so a settlement recorded AFTER the pin
// (or between two attempts) can never change the bytes a retry renders. That
// is what keeps Accounted's idempotency key (which derives from the
// paymentId) from going terminal on a re-file with different bytes.
//
// The hash is only ONE of the render inputs that can move between attempts;
// #4824 pins the rest (the merchant receipt, the delivery reference, the
// purchase group and the catalog country, and since #4877 the product sources) at the payment's first render, in
// the same JSONB, so a retry reproduces the first attempt's bytes whichever
// of them was written in between. See the underlag-input pin below.
//
// Storage is `payment_intents.machine_metadata` JSONB — deliberately no
// migration and no `accounting_feed_syncs` column (the latter would put the
// change under CODEOWNERS for a fact that lives with the payment, not with
// one destination's ledger row).

export const PIN_ACCOUNTING_BOOKED_TX_SQL = `UPDATE payment_intents
     SET machine_metadata = COALESCE(machine_metadata, '{}'::jsonb) || jsonb_build_object(
           'accounting_booked_tx_hash', LOWER($2::text),
           'accounting_booked_tx_kind', $3::text)
     WHERE id = $1
       AND machine_metadata->>'accounting_booked_tx_hash' IS NULL
     RETURNING id`

/**
 * Pin the hash (and its `settlement` | `funding` label) a feed push will
 * render, on the payment's FIRST claim only. First-writer-wins: a pin that
 * already exists is never replaced, which is exactly the guarantee the
 * stable-bytes acceptance rests on. True when this call wrote the pin.
 */
export async function pinAccountingBookedTx(
  paymentIntentId: string,
  txHash: string,
  kind: 'settlement' | 'funding',
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query(PIN_ACCOUNTING_BOOKED_TX_SQL, [paymentIntentId, txHash, kind])
  return result.rows.length > 0
}

// ── Underlag-input pin (#4824) ────────────────────────────────────────────────
//
// The underlag is rendered from live reads on every attempt. Several of those
// reads can be written AFTER a payment's first render — the merchant receipt
// (the seller block AND the transaction kind), the delivery reference, the
// purchase group / parent receipt, the catalog country, and (#4877) the
// catalog name and quote description. Accounted's
// idempotency key derives from the paymentId alone, so a retry that renders
// different bytes is refused as `IDEMPOTENCY_KEY_REUSE` and the row ends
// `skipped` although the document is already in the customer's store.
//
// The remedy (owner decision 2026-11-12) pins the INPUTS — not the bytes — at
// the payment's first render, stored the #3767 way in
// `payment_intents.machine_metadata`, and renders every retry from the pin.
// Template drift stays the accepted risk it already is.
//
// Storage is `machine_metadata` for the same reason as the booked-hash pin:
// no migration, and the fact lives with the payment rather than with one
// destination's ledger row.

/**
 * The render inputs frozen at a payment's first render. Deliberately the
 * MUTABLE ones only: the FX capture, `Settled at`, the booked hash (#3767),
 * the authorization block and the ledger currency are already stable between
 * attempts, so pinning them would be pinning the bytes.
 */
export interface AccountingUnderlagPin {
  /** The merchant's own receipt as captured at the first render (#956). */
  merchantReceipt: { url: string | null; inlineJson: unknown | null } | null
  /** The derived kind and its description line at the first render (#4532). */
  transactionKind: string
  description: string
  /** The purchase correlation key at the first render (#4534). */
  purchaseGroupId: string | null
  parentReceiptRef: string | null
  /** The catalog country at the first render (#3918). */
  merchantCountry: string | null
  /**
   * #4876: true when the first render showed the merchant-receipt block (lines
   * and VAT, or "VAT not stated by the merchant"). A pin written before #4876
   * lacks it, and its retries render no block, so their bytes never move.
   */
  receiptLines?: boolean
  /**
   * #4877: the product sources at the first render — Haven's catalog name,
   * the merchant's quote description, the agent's delivery reference. A pin
   * written before #4877 lacks them and renders none, so its bytes never move.
   */
  productSources?: { catalogName: string | null; quoteDescription: string | null; deliveryReference: string | null }
}

export const PIN_ACCOUNTING_UNDERLAG_INPUTS_SQL = `UPDATE payment_intents
     SET machine_metadata = COALESCE(machine_metadata, '{}'::jsonb) || jsonb_build_object(
           'accounting_underlag_inputs', $2::jsonb)
     WHERE id = $1
       AND machine_metadata->'accounting_underlag_inputs' IS NULL
     RETURNING id`

/** A payment reference that is not a UUID cannot be a `payment_intents.id`. */
const PAYMENT_INTENT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Pin the underlag render inputs, on the payment's FIRST render only.
 * First-writer-wins: a pin that already exists is never replaced, which is
 * exactly the guarantee the stable-bytes acceptance rests on. True when this
 * call wrote the pin.
 *
 * A reference that is not a UUID (a legacy approval-request id, a test
 * fixture) is not a `payment_intents.id` and is answered `false` without a
 * query — the pin is a fact about an intent, and there is no intent to hold
 * it.
 */
export async function pinAccountingUnderlagInputs(
  paymentIntentId: string,
  pin: AccountingUnderlagPin,
  db: Executor = pool,
): Promise<boolean> {
  if (!PAYMENT_INTENT_UUID_RE.test(paymentIntentId)) return false
  const result = await db.query(PIN_ACCOUNTING_UNDERLAG_INPUTS_SQL, [paymentIntentId, JSON.stringify(pin)])
  return result.rows.length > 0
}
