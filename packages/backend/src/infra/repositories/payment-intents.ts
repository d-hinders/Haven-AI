/**
 * Data access for the `payment_intents` aggregate (#995, epic #980 M3).
 *
 * Extracted verbatim from `routes/payments.ts`, `routes/machine-payments.ts`
 * (/send), `lib/machine-payments.ts` (moved to `modules/mpp/` by #997),
 * `lib/agent-payment-status.ts` and
 * `lib/receipt.ts` — the money path's intent lifecycle: create (per rail),
 * claim, confirm, fail, expire, and the idempotency lookups that make a retry
 * resume instead of double-spend.
 *
 * Convention — see `README.md` in this directory. Executor last, defaulting to
 * the pool; tenant scoping (`agentId`) is a required parameter; SQL lives in
 * exported constants so `scripts/db-schema-smoke.ts` can PREPARE it by import.
 *
 * **The SQL here is verbatim from the call sites.** This extraction is
 * behaviour-preserving by construction; anything that looked improvable was
 * left alone and reported in the pull request instead. In particular the
 * status-guarded compare-and-swap UPDATEs (claim → confirm/fail) are the
 * concurrency control on this table — each write carries its own guard in its
 * WHERE clause, which is why none of these functions needs a transaction.
 */

import pool from '../../db.js'
import { withTransaction, type Executor } from '../transaction.js'
import { OWNER_COMPANY_DETAILS_JOIN_COLUMNS, type BuyerJoinColumns, type ViesStatus } from './owner-company-details.js'

export type { Executor }

/**
 * Run `fn` in a transaction against the app pool. Present for parity with the
 * other repositories (routes must not import `db.ts` to get a transaction);
 * the current payment flow is CAS-guarded rather than transactional, so no
 * caller uses this yet.
 */
export async function inTransaction<T>(
  fn: (tx: Executor) => Promise<T>,
  db: Executor = pool,
): Promise<T> {
  return withTransaction(db, fn)
}

// ── Row shapes ───────────────────────────────────────────────────────────────

/**
 * The full `payment_intents` row as the money path reads it (`SELECT *`).
 * Kept permissive on the machine/x402 columns because the legacy direct-send
 * flow and the machine rails share the table.
 */
export interface PaymentIntentRow {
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
  delegate_address: string
  allowance_nonce: number
  sign_hash: string
  signature: string | null
  tx_hash: string | null
  status: string
  error_message: string | null
  source: string | null
  x402_resource_url: string | null
  x402_category: string | null
  x402_merchant_address: string | null
  x402_idempotency_key: string | null
  payment_rail: string | null
  payment_resource_url: string | null
  merchant_address: string | null
  machine_challenge_id: string | null
  machine_idempotency_key: string | null
  machine_metadata: unknown
  created_at: string
  signed_at: string | null
  submitted_at: string | null
  confirmed_at: string | null
  expires_at: string
  /** Execution rail pinned at authorize time; null = legacy AllowanceModule (#745). */
  execution_rail?: string | null
  /** Which delegation authorized a delegation-rail intent (#829). */
  delegation_hash?: string | null
  /** The metering budget, uniform across schemes (#1059). */
  budget_delegation_hash?: string | null
  /** Serialized prepared redemption UserOperation for delegation intents. */
  prepared_user_op?: unknown
  /** #3329: which task budget (if any) authorized this payment. */
  task_budget_id?: string | null
}

// ── Reads ────────────────────────────────────────────────────────────────────

export const FIND_INTENT_FOR_AGENT_SQL = `SELECT * FROM payment_intents WHERE id = $1 AND agent_id = $2`

/** `agentId` is the tenant scope — an agent can only read its own intents. */
export async function findIntentForAgent(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<PaymentIntentRow | null> {
  const result = await db.query<PaymentIntentRow>(FIND_INTENT_FOR_AGENT_SQL, [intentId, agentId])
  return result.rows[0] ?? null
}

export const GET_INTENT_STATUS_SQL = `SELECT status FROM payment_intents WHERE id = $1 AND agent_id = $2`

/** The current status, or `'unknown'` — the shape every 409 responder wants. */
export async function getIntentStatus(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<string> {
  const current = await db.query<{ status: string }>(GET_INTENT_STATUS_SQL, [intentId, agentId])
  return current.rows[0]?.status ?? 'unknown'
}

export const LIST_INTENTS_FOR_AGENT_SQL = `SELECT * FROM payment_intents WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 50`

export async function listIntentsForAgent(
  agentId: string,
  db: Executor = pool,
): Promise<PaymentIntentRow[]> {
  const result = await db.query<PaymentIntentRow>(LIST_INTENTS_FOR_AGENT_SQL, [agentId])
  return result.rows
}

export const HAS_CONFIRMED_PAYMENT_TO_RECIPIENT_SQL = `SELECT EXISTS (
          SELECT 1 FROM payment_intents
          WHERE agent_id = $1 AND chain_id = $2 AND to_address = $3 AND status = 'confirmed'
        ) AS exists`

/**
 * #3531: has THIS agent ever had ANY confirmed payment to this recipient
 * address, on this chain — on any rail (direct, x402, MPP; a build decision
 * made in review round 1 and recorded on #3531: the query is deliberately rail-agnostic, including an
 * EIP-3009 funding leg whose `to_address` happens to be the agent's own
 * delegate EOA — harmless, since it is still this agent's own history)?
 * History-only and agent-scoped by design (owner decision, 2026-10-01) — this
 * is the sole input to the advisory `recipient.class` field on
 * `POST /payments`. It never looks at any other agent's rows (cross-tenant
 * isolation, #3528/#3560's lesson), including another agent belonging to the
 * SAME owner, or any token/own-account/contact table — an agent must not be
 * able to learn anything about the owner's accounts or contacts by guessing
 * addresses. Any token counts: the recipient is the address, not the asset
 * paid in it. Chain-scoped because the same address on a different chain is
 * not provably the same party. `toAddress` must already be lower-cased by
 * the caller, matching how `to_address` is written.
 */
export async function hasConfirmedPaymentToRecipient(
  agentId: string,
  chainId: number,
  toAddress: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ exists: boolean }>(HAS_CONFIRMED_PAYMENT_TO_RECIPIENT_SQL, [
    agentId,
    chainId,
    toAddress,
  ])
  return result.rows[0]?.exists ?? false
}

// ── Inserts (one per rail shape) ─────────────────────────────────────────────

export const INSERT_DELEGATION_INTENT_SQL = `INSERT INTO payment_intents (
          agent_id, user_id, account_address, chain_id, token_symbol, token_address,
          to_address, amount_raw, amount_human, delegate_address,
          allowance_nonce, sign_hash,
          execution_rail, delegation_hash, budget_delegation_hash, prepared_user_op,
          send_idempotency_key, task_budget_id, sub_budget_id,
          status, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
          'pending_signature', NOW() + interval '10 minutes')
        RETURNING *`

export interface NewDelegationIntent {
  agentId: string
  userId: string
  accountAddress: string
  chainId: number
  tokenSymbol: string
  tokenAddress: string
  toAddress: string
  amountRaw: string
  amountHuman: string
  delegateAddress: string
  allowanceNonce: number
  signHash: string
  executionRail: 'delegation'
  delegationHash: string
  /** #1059: the metering budget — same value as delegationHash on direct transfers. */
  budgetDelegationHash: string
  preparedUserOp: string
  /** #1207: migration 020's key column, shared with /machine-payments/send —
   *  the partial unique index is the concurrency guard (23505 → replay). */
  sendIdempotencyKey: string | null
  /** #3329: which task budget (if any) authorized this payment — additive, nullable. */
  taskBudgetId?: string | null
  /** #3330: which sub-budget (if any) authorized this payment — additive, nullable. */
  subBudgetId?: string | null
}

/** Direct delegation-rail transfer intent (`POST /payments`, #829). */
export async function insertDelegationIntent(
  input: NewDelegationIntent,
  db: Executor = pool,
): Promise<PaymentIntentRow> {
  const result = await db.query<PaymentIntentRow>(INSERT_DELEGATION_INTENT_SQL, [
    input.agentId, input.userId, input.accountAddress, input.chainId,
    input.tokenSymbol, input.tokenAddress, input.toAddress,
    input.amountRaw, input.amountHuman, input.delegateAddress,
    input.allowanceNonce,
    input.signHash,
    input.executionRail,
    input.delegationHash,
    input.budgetDelegationHash,
    input.preparedUserOp,
    input.sendIdempotencyKey,
    input.taskBudgetId ?? null,
    input.subBudgetId ?? null,
  ])
  return result.rows[0]
}

export const INSERT_SEND_INTENT_SQL = `INSERT INTO payment_intents (
          agent_id, user_id, account_address, chain_id, token_symbol, token_address,
          to_address, amount_raw, amount_human, delegate_address,
          allowance_nonce, sign_hash, send_idempotency_key, status, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending_signature',
          NOW() + interval '10 minutes')
        RETURNING id, status, expires_at`

/**
 * The column set the send-rail insert writes. It used to be `NewLegacyIntent`,
 * declared beside the AllowanceModule insert and borrowed here; #2264 deleted
 * that insert (the rail retirement left it with no production caller) and the
 * shape moved to its one real consumer rather than being deleted with it.
 */
export interface NewSendIntent {
  agentId: string
  userId: string
  accountAddress: string
  chainId: number
  tokenSymbol: string
  tokenAddress: string
  toAddress: string
  amountRaw: string
  amountHuman: string
  delegateAddress: string
  allowanceNonce: number
  signHash: string
  sendIdempotencyKey: string | null
}

export interface SendIntentRow {
  id: string
  status: string
  expires_at: string
}

/**
 * `/machine-payments/send` intent. The `send_idempotency_key` column carries a
 * partial unique index (migration 020) — a concurrent duplicate throws
 * `23505`, which the caller maps to an idempotent replay. The guard is the
 * index, so the insert and its conflict semantics travel together here.
 */
export async function insertSendIntent(
  input: NewSendIntent,
  db: Executor = pool,
): Promise<SendIntentRow> {
  const result = await db.query<SendIntentRow>(INSERT_SEND_INTENT_SQL, [
    input.agentId,
    input.userId,
    input.accountAddress,
    input.chainId,
    input.tokenSymbol,
    input.tokenAddress,
    input.toAddress,
    input.amountRaw,
    input.amountHuman,
    input.delegateAddress,
    input.allowanceNonce,
    input.signHash,
    input.sendIdempotencyKey,
  ])
  return result.rows[0]
}

/**
 * The machine-rail intent insert, called directly by both `modules/mpp/` and
 * `modules/x402/` (#997 removed the `lib/machine-payments.createPaymentIntent`
 * pass-through — it added no logic over this function, and kept x402 coupled
 * to a private mpp file once mpp's orchestration moved into its module).
 * Parameterised by its ON CONFLICT arbiter so x402 and the MPP rails keep
 * their exact dedup semantics; the two concrete statements are the exported
 * constants below (what the smoke test PREPAREs). `conflictColumn` is a strict
 * union mapped through this template — never raw input — so the interpolation
 * is injection-safe.
 */
function machineIntentInsertSql(
  conflictColumn: 'machine_idempotency_key' | 'x402_idempotency_key',
): string {
  return `INSERT INTO payment_intents (
      id,
      agent_id, user_id, account_address, chain_id, token_symbol, token_address,
      to_address, amount_raw, amount_human, delegate_address,
      allowance_nonce, sign_hash, status, source, x402_resource_url, x402_category,
      x402_merchant_address, x402_idempotency_key,
      payment_rail, payment_resource_url, merchant_address, machine_challenge_id,
      machine_idempotency_key, machine_metadata,
      execution_rail,
      delegation_hash, budget_delegation_hash, prepared_user_op, task_budget_id,
      sub_budget_id, expires_at
    ) VALUES (
      -- #2094: an explicit id when the caller needs the row's identity BEFORE
      -- the insert (the erc7710 settlement child is salted from it); NULL
      -- falls through to the column's own gen_random_uuid() default, which is
      -- what every other caller still gets.
      COALESCE($28::uuid, gen_random_uuid()),
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
      'pending_signature', $13, $14, $15, $16, $17,
      $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $29,
      $30, NOW() + interval '10 minutes')
    ON CONFLICT (agent_id, ${conflictColumn})
      WHERE ${conflictColumn} IS NOT NULL
        AND status NOT IN ('failed', 'expired')
    DO NOTHING
    RETURNING *`
}

export const INSERT_MACHINE_INTENT_MACHINE_KEY_SQL = machineIntentInsertSql('machine_idempotency_key')
export const INSERT_MACHINE_INTENT_X402_KEY_SQL = machineIntentInsertSql('x402_idempotency_key')

export interface NewMachineIntent {
  /**
   * #2094: an explicit primary key, for the one caller that must know the
   * intent's identity before the row exists — the erc7710 authorize salts its
   * settlement child from this id, so the child and the row that stores it are
   * one thing. Omit it everywhere else and the column default supplies a
   * `gen_random_uuid()` exactly as before.
   */
  id?: string
  agent: { id: string; user_id: string; account_address: string; chain_id: number; delegate_address: string }
  rail: string
  payTo: string
  tokenSymbol: string
  tokenAddress: string
  amountRaw: bigint
  amountHuman: string
  allowanceNonce: number
  signHash: string
  resourceUrl: string
  category: string | null
  merchantAddress: string | null
  challengeId: string | null
  idempotencyKey: string | null
  /** Plain object — serialised to JSON here; pass null to store SQL NULL. */
  metadata: unknown | null
  executionRail?: 'delegation'
  delegationHash?: string
  budgetDelegationHash?: string
  preparedUserOp?: string
  /** #3329: which task budget (if any) authorized this payment — additive, nullable. */
  taskBudgetId?: string | null
  /** #3330: which sub-budget (if any) authorized this payment — additive, nullable. */
  subBudgetId?: string | null
  conflictTarget: 'machine_idempotency_key' | 'x402_idempotency_key'
}

/**
 * Returns the inserted row, or `null` when ON CONFLICT … DO NOTHING suppressed
 * the insert (an idempotent replay won the race). Callers own the reload of
 * the pre-existing row. The x402-only column mapping (`x402_resource_url`,
 * `x402_merchant_address`, `x402_idempotency_key` filled only when the rail is
 * x402) is part of the write's semantics and lives here with it.
 */
export async function insertMachineIntent(
  input: NewMachineIntent,
  db: Executor = pool,
): Promise<PaymentIntentRow | null> {
  const {
    id, agent, rail, payTo, tokenSymbol, tokenAddress, amountRaw, amountHuman,
    allowanceNonce, signHash, resourceUrl, category, merchantAddress,
    challengeId, idempotencyKey, metadata,
    executionRail,
    delegationHash, budgetDelegationHash, preparedUserOp, taskBudgetId, subBudgetId, conflictTarget,
  } = input
  const sql =
    conflictTarget === 'x402_idempotency_key'
      ? INSERT_MACHINE_INTENT_X402_KEY_SQL
      : INSERT_MACHINE_INTENT_MACHINE_KEY_SQL
  const result = await db.query<PaymentIntentRow>(sql, [
    agent.id, agent.user_id, agent.account_address, agent.chain_id,
    tokenSymbol, tokenAddress, payTo.toLowerCase(),
    amountRaw.toString(), amountHuman, agent.delegate_address,
    allowanceNonce, signHash,
    rail, rail === 'x402' ? resourceUrl : null, category ?? null,
    rail === 'x402' ? merchantAddress?.toLowerCase() ?? null : null,
    rail === 'x402' ? idempotencyKey ?? null : null,
    rail, resourceUrl, merchantAddress?.toLowerCase() ?? null, challengeId ?? null,
    idempotencyKey ?? null, metadata != null ? JSON.stringify(metadata) : null,
    executionRail ?? null,
    delegationHash ?? null, budgetDelegationHash ?? null, preparedUserOp ?? null,
    id ?? null,
    taskBudgetId ?? null,
    subBudgetId ?? null,
  ])
  return result.rows[0] ?? null
}

// ── Idempotency lookups ──────────────────────────────────────────────────────

export const FIND_SEND_INTENT_BY_KEY_SQL = `SELECT id, status, expires_at, token_address, token_symbol, to_address,
            amount_raw, amount_human, allowance_nonce, sign_hash,
            execution_rail, prepared_user_op, chain_id, task_budget_id, sub_budget_id
     FROM payment_intents
     WHERE agent_id = $1 AND send_idempotency_key = $2
       AND status NOT IN ('failed', 'expired')
     ORDER BY created_at DESC
     LIMIT 1`

export interface SendIntentReplayRow {
  id: string
  status: string
  expires_at: string
  token_address: string
  token_symbol: string
  to_address: string
  amount_raw: string
  amount_human: string
  allowance_nonce: number
  sign_hash: string
  /** #1207: POST /payments shares the key column; its delegation-rail replay
   *  rebuilds the signing payload from these (the #961 discipline). */
  execution_rail: string | null
  prepared_user_op: unknown
  chain_id: number
  /** #3392: which task budget authorized the intent, when one did — part of
   *  the replay mismatch pin, so a retry naming a different budget 409s. */
  task_budget_id: string | null
  /** #3330: which sub-budget authorized the intent, when one did — same pin. */
  sub_budget_id: string | null
}

export async function findSendIntentByIdempotencyKey(
  agentId: string,
  idempotencyKey: string,
  db: Executor = pool,
): Promise<SendIntentReplayRow | null> {
  const result = await db.query<SendIntentReplayRow>(FIND_SEND_INTENT_BY_KEY_SQL, [
    agentId,
    idempotencyKey,
  ])
  return result.rows[0] ?? null
}

export const FIND_MACHINE_INTENT_BY_KEY_OR_CHALLENGE_SQL = `SELECT *
     FROM payment_intents
     WHERE agent_id = $1
       AND status NOT IN ('failed', 'expired')
       AND COALESCE(payment_rail, source) = $4
       AND (
         ($2::TEXT IS NOT NULL AND (
           machine_idempotency_key = $2
           OR x402_idempotency_key = $2
         ))
         OR (
           $3::TEXT IS NOT NULL
           AND machine_challenge_id = $3
           AND payment_rail = $4
         )
       )
     ORDER BY created_at DESC
     LIMIT 1`


// ── Status transitions (each carries its guard in its WHERE clause) ─────────

export const EXPIRE_PENDING_INTENT_SQL = `UPDATE payment_intents
           SET status = 'expired'
           WHERE id = $1 AND agent_id = $2 AND status = 'pending_signature'`

/** Flip an intent the caller has already judged expired. Guarded, no read-back. */
export async function expirePendingIntent(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(EXPIRE_PENDING_INTENT_SQL, [intentId, agentId])
}

export const EXPIRE_PENDING_INTENT_RETURNING_STATUS_SQL = `UPDATE payment_intents
         SET status = 'expired'
         WHERE id = $1 AND agent_id = $2 AND status = 'pending_signature'
         RETURNING status`

/** Same flip, but reports the resulting status (GET /payments/:id read path). */
export async function expirePendingIntentReturningStatus(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<string | null> {
  const result = await db.query<{ status: string }>(EXPIRE_PENDING_INTENT_RETURNING_STATUS_SQL, [
    intentId,
    agentId,
  ])
  return result.rows[0]?.status ?? null
}

export const EXPIRE_OVERDUE_INTENT_RETURNING_STATUS_SQL = `UPDATE payment_intents
           SET status = 'expired'
           WHERE id = $1
             AND agent_id = $2
             AND status = 'pending_signature'
             AND expires_at <= NOW()
           RETURNING status`

/**
 * Expire an intent only if the database clock agrees it is overdue. True when
 * the flip happened — the losing branch of the claim CAS uses this to tell
 * "expired" apart from "someone else claimed it".
 */
export async function expireOverdueIntent(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ status: string }>(EXPIRE_OVERDUE_INTENT_RETURNING_STATUS_SQL, [
    intentId,
    agentId,
  ])
  return result.rows.length > 0
}

export const EXPIRE_OVERDUE_INTENT_BY_ID_SQL = `UPDATE payment_intents
     SET status = 'expired'
     WHERE id = $1 AND agent_id = $2 AND status = 'pending_signature' AND expires_at < NOW()`

/** Lazy expiry before a status read (`lib/agent-payment-status.ts`). */
export async function expireOverdueIntentById(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(EXPIRE_OVERDUE_INTENT_BY_ID_SQL, [intentId, agentId])
}

export const EXPIRE_OVERDUE_INTENTS_FOR_AGENT_SQL = `UPDATE payment_intents
       SET status = 'expired'
       WHERE agent_id = $1 AND status = 'pending_signature' AND expires_at < NOW()`

/** Lazy expiry sweep before the agent's intent list (GET /payments). */
export async function expireOverdueIntentsForAgent(
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(EXPIRE_OVERDUE_INTENTS_FOR_AGENT_SQL, [agentId])
}

// ── The claim, and the hash it records (#4818) ───────────────────────────────
//
// The claim flips the row to `submitted` BEFORE the send, so a sign request
// that dies between the claim and the route's outcome-pending booking used to
// leave a row no job selects: `submitted`, no `tx_hash`, and no
// `machine_metadata.user_op_hash` — the reconciler's only lookup key.
//
// #4818 closes that window at the claim. The row already stores the prepared
// operation's hash in `sign_hash` (`create-payment.ts` and
// `x402/delegation-authorize.ts` both write `authorization.prepared.userOpHash`
// there), so the claim copies it into `machine_metadata.user_op_hash` and
// stamps `submission_claimed: true` beside it. The marker is what makes the
// intake safe: `markIntentSubmittedForSettlement` (the erc7710 settle claim)
// writes no metadata at all, and a row claimed by the OLD code carries neither
// key, so neither can ever be selected however old it is.
//
// `submission_claimed` is provenance, not state: it records that this row was
// claimed for submission and stays true after the row is confirmed or failed.
// The candidate query gates on `status = 'submitted'`, so a resolved row is
// never selected by it.
//
// The prepared hash is not necessarily the hash the bundler indexes (#4817:
// the client re-runs its prepare step inside `sendUserOperation`, so paymaster
// data can change). It is the best hash available at claim time; the route
// upgrades it to the DISPATCHED hash as soon as the submit returns
// (`recordSubmittedUserOpHash` below).
export const CLAIM_INTENT_FOR_SUBMISSION_SQL = `UPDATE payment_intents
         SET signature = $1, signed_at = NOW(), status = 'submitted', submitted_at = NOW(),
             machine_metadata = COALESCE(machine_metadata, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
               'user_op_hash', sign_hash,
               'submission_claimed', true))
         WHERE id = $2
           AND agent_id = $3
           AND status = 'pending_signature'
           AND expires_at > NOW()
         RETURNING id`

/**
 * Atomically claim a pending intent before any on-chain execution
 * (`POST /payments/:id/sign`). The WHERE clause is the whole double-spend
 * guard: two concurrent signs race this CAS and exactly one proceeds. False
 * when the claim was lost — caller distinguishes expired vs already-claimed.
 */
export async function claimIntentForSubmission(
  signature: string,
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ id: string }>(CLAIM_INTENT_FOR_SUBMISSION_SQL, [
    signature,
    intentId,
    agentId,
  ])
  return result.rows.length > 0
}

export const RECORD_SUBMITTED_USER_OP_HASH_SQL = `UPDATE payment_intents
         SET machine_metadata = COALESCE(machine_metadata, '{}'::jsonb) || jsonb_build_object('user_op_hash', $1::text)
         WHERE id = $2 AND agent_id = $3 AND status = 'submitted' AND tx_hash IS NULL
         RETURNING id`

/**
 * #4818: upgrade the row's recorded operation hash to the one the bundler
 * actually indexes.
 *
 * The claim records the PREPARED hash (`sign_hash`), which is the only hash
 * known before the send. #4817 established that the dispatched operation can
 * differ from the prepared one (the client re-runs its prepare step inside
 * `sendUserOperation`), so the route calls this the moment the submit returns
 * — before the confirm booking — and the reconciler then looks up the hash the
 * bundler's receipt index actually holds.
 *
 * Same CAS as every other write on the open submit: a row that is already
 * confirmed or failed is never touched. False when the row was no longer an
 * open submit.
 */
export async function recordSubmittedUserOpHash(
  input: { userOpHash: string; intentId: string; agentId: string },
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ id: string }>(RECORD_SUBMITTED_USER_OP_HASH_SQL, [
    input.userOpHash,
    input.intentId,
    input.agentId,
  ])
  return result.rows.length > 0
}

/**
 * The ONE confirm write (#4819). Both writers — the sign route and the
 * submission reconciler — reach it through `bookConfirmedPayment`, so a
 * confirmed payment records the same thing whichever path confirmed it.
 *
 * Two conjuncts carry the compare-and-set: `status = 'submitted'` makes the
 * second writer the no-op loser, and `tx_hash IS NULL` keeps a row that
 * already carries a hash un-touchable. `agent_id` is the tenant scope the
 * route has always passed; the reconciler passes the row's own agent.
 *
 * The `submission_outcome` CASE is what stops a reconciled row reading
 * "unknown" after it is confirmed: the outcome-pending booking wrote that
 * marker, and a resolved row must not keep it. It is a CASE rather than an
 * unconditional write so a route-confirmed row — which never carried the
 * marker — keeps its `machine_metadata` byte-identical to before this slice.
 */
export const CONFIRM_SUBMITTED_INTENT_SQL = `UPDATE payment_intents
         SET status = 'confirmed',
             tx_hash = $1,
             confirmed_at = NOW(),
             usd_value = $3,
             eur_value = $4,
             sek_value = $6,
             machine_metadata = CASE
               WHEN machine_metadata ? 'submission_outcome'
                 THEN machine_metadata || jsonb_build_object('submission_outcome', 'resolved')
               ELSE machine_metadata
             END
         WHERE id = $2 AND agent_id = $5 AND status = 'submitted' AND tx_hash IS NULL
         RETURNING id`

/**
 * Confirm a claimed (`submitted`) intent after on-chain success.
 *
 * #4819: callers on the money path go through `bookConfirmedPayment`
 * (`modules/payments/confirm-booking.ts`), which prices the payment, calls
 * this write and then runs the evidence hook, the accounting feed and the
 * first-payment event. Calling this directly books the row WITHOUT those side
 * effects — the thin booking this slice exists to remove.
 */
export async function confirmSubmittedIntent(
  input: {
    txHash: string
    intentId: string
    usdValue: number | string | null
    eurValue: number | string | null
    agentId: string
    sekValue: number | string | null
  },
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ id: string }>(CONFIRM_SUBMITTED_INTENT_SQL, [
    input.txHash,
    input.intentId,
    input.usdValue,
    input.eurValue,
    input.agentId,
    input.sekValue,
  ])
  return result.rows.length > 0
}

export const RELEASE_SUBMITTED_CLAIM_SQL = `UPDATE payment_intents SET status = 'pending_signature'
           WHERE id = $1 AND status = 'submitted' AND tx_hash IS NULL`

/**
 * #717/#1119: a relayer-budget refusal happens BEFORE any broadcast, but the
 * sign route claims the intent first — release the claim or the row is stuck
 * unretryable forever. `tx_hash IS NULL` keeps this from ever un-confirming a
 * broadcast payment.
 */
export async function releaseSubmittedClaim(intentId: string, db: Executor = pool): Promise<void> {
  await db.query(RELEASE_SUBMITTED_CLAIM_SQL, [intentId])
}

export const FAIL_SUBMITTED_INTENT_SQL = `UPDATE payment_intents
         SET status = 'failed', error_message = $1, failed_at = NOW()
         WHERE id = $2 AND agent_id = $3 AND status = 'submitted'`

/** Record an execution failure on a claimed intent (error message pre-redacted). */
export async function failSubmittedIntent(
  errorMessage: string,
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(FAIL_SUBMITTED_INTENT_SQL, [errorMessage, intentId, agentId])
}

// ── Outcome-pending booking + chain reconciliation (#3564) ────────────────────
//
// A `SubmittedUserOpFailedError` whose outcome is `receipt_unconfirmed` means
// the UserOp was SENT and MAY have landed — the send's answer was lost, or the
// receipt wait errored (#4817 widened the first case in): booking that row
// `failed` records a funds-moved payment as failed forever. The booking below
// instead leaves the row `submitted` (non-terminal) and records the userOpHash
// in `machine_metadata` as the reconciler's lookup key. The `tx_hash IS NULL`
// conjunct keeps a confirmed row un-touchable; the `status = 'submitted'`
// conjunct makes the write a CAS — a concurrent settle still wins cleanly.

export const BOOK_SUBMITTED_OUTCOME_PENDING_SQL = `UPDATE payment_intents
         SET machine_metadata = COALESCE(machine_metadata, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
               'user_op_hash', $1::text,
               'submission_outcome', 'unknown',
               'tx_hash', $4::text))
         WHERE id = $2 AND agent_id = $3 AND status = 'submitted' AND tx_hash IS NULL
         RETURNING id`

/**
 * #3564: book a receipt-unconfirmed submit as outcome-PENDING — the row stays
 * `submitted` (status reads "outcome pending", next_action check_status_later)
 * and the userOpHash is stored for the reconciler. False when the row was not
 * still an open submit (already confirmed, failed, or expired meanwhile).
 *
 * #4818: `txHash` is optional and records the transaction hash the route
 * OBSERVED when the submit returned but a later step threw. It goes into
 * `machine_metadata`, never the `tx_hash` column: the column is the confirm
 * write's compare-and-set key (`status = 'submitted' AND tx_hash IS NULL`), so
 * writing it here would make the row unreconcilable — the exact defect this
 * slice removes. The metadata copy is evidence for a human; the reconciler
 * still confirms from the bundler's receipt.
 */
export async function bookSubmittedOutcomePending(
  input: { userOpHash: string; intentId: string; agentId: string; txHash?: string | null },
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ id: string }>(BOOK_SUBMITTED_OUTCOME_PENDING_SQL, [
    input.userOpHash,
    input.intentId,
    input.agentId,
    input.txHash ?? null,
  ])
  return result.rows.length > 0
}

export interface OutcomePendingIntentRow {
  id: string
  agent_id: string
  /** The payment's owner — the booking's accounting feed is scoped to them. */
  user_id: string
  chain_id: number
  signed_at: string
  user_op_hash: string
  /** The intent's own token and amount, for the booking's fiat capture. */
  token_symbol: string
  amount_human: string
}

export const FIND_OUTCOME_PENDING_INTENTS_SQL = `SELECT id, agent_id, user_id, chain_id, signed_at,
            token_symbol, amount_human,
            machine_metadata->>'user_op_hash' AS user_op_hash
     FROM payment_intents
     WHERE status = 'submitted'
       AND tx_hash IS NULL
       AND machine_metadata->>'user_op_hash' LIKE '0x%'
       AND (machine_metadata->>'submission_outcome' = 'unknown'
            OR machine_metadata->>'submission_claimed' = 'true')
       AND machine_metadata->>'settlement_scheme' IS DISTINCT FROM 'erc7710'
       AND signed_at < NOW() - ($1 * interval '1 second')
     ORDER BY signed_at ASC
     LIMIT $2`

/**
 * #3564: the reconciler's candidate set — open submits carrying a recorded
 * operation hash. `LIKE '0x%'` is the guard that keeps a non-hash-shaped value
 * out of a bundler call.
 *
 * #4818 widens eligibility to the CLAIM's marker. Two populations qualify:
 *
 * - `submission_outcome = 'unknown'` — the route booked the row outcome-pending
 *   after its receipt wait threw. No live waiter; the row is already past the
 *   route's own window.
 * - `submission_claimed = 'true'` — the claim recorded the operation hash and
 *   the route never reached a booking (the process died, the deploy rolled, the
 *   request was abandoned). This is the population that used to be invisible.
 *
 * The marker is what keeps the intake honest in both directions. A row claimed
 * by the OLD code carries neither key, so it is never selected however old it
 * is (owner decision 2026-11-12 (b): kept out of the intake, listed by the
 * census for manual resolution). An erc7710 settle row is `submitted` with no
 * `tx_hash` too, but `markIntentSubmittedForSettlement` writes no metadata, so
 * it carries no marker — and the explicit `settlement_scheme` exclusion keeps
 * it out even if one were ever written.
 *
 * The age gate is the caller's (`RECONCILE_MIN_AGE_SECONDS`), and it must sit
 * above the route's longest wait: a claimed row can belong to a sign request
 * that is still running.
 */
export async function findOutcomePendingIntents(
  minAgeSeconds: number,
  limit: number,
  db: Executor = pool,
): Promise<OutcomePendingIntentRow[]> {
  const result = await db.query<OutcomePendingIntentRow>(FIND_OUTCOME_PENDING_INTENTS_SQL, [
    minAgeSeconds,
    limit,
  ])
  return result.rows
}

export const RECONCILE_OUTCOME_FAILED_SQL = `UPDATE payment_intents
         SET status = 'failed',
             error_message = COALESCE(error_message, '') || ' | reconciled from chain: redemption UserOp ' || COALESCE(machine_metadata->>'user_op_hash', sign_hash, 'unknown') || $1::text,
             machine_metadata = COALESCE(machine_metadata, '{}'::jsonb) || jsonb_build_object('submission_outcome', 'resolved'),
             failed_at = NOW()
         WHERE id = $2 AND status = 'submitted' AND tx_hash IS NULL
         RETURNING id`

/**
 * #3564: the receipt says the op landed and REVERTED, or the bounded window
 * closed with the op never seen — the row becomes `failed` with the cause
 * appended to the stored wait error. Same CAS as the confirm arm; the
 * `submission_outcome: resolved` marker keeps the row out of every later
 * candidate scan.
 *
 * #4818: the cause text is stored even when `machine_metadata` is NULL. The
 * old statement concatenated `machine_metadata->>'user_op_hash'` straight into
 * `error_message`, so a NULL column made the whole expression NULL — the row
 * flipped `failed` with NO cause recorded, and the metadata write was a no-op
 * too. `COALESCE` on both sides keeps the cause (falling back to the row's own
 * `sign_hash`, then to `unknown`) and still stamps the resolved marker.
 */
export async function reconcileOutcomeFailed(
  intentId: string,
  cause: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ id: string }>(RECONCILE_OUTCOME_FAILED_SQL, [cause, intentId])
  return result.rows.length > 0
}

// ── The epic's census (#4816, #4819) ─────────────────────────────────────────
//
// Read-only. The epic's promotion checklist runs two counts against the dev and
// production databases BEFORE #4818 merges: `submitted` rows without a hash
// (#4818's intake) and the population below — payments the reconciler already
// confirmed with the thin booking. Once #4818's code runs, the reconciler
// consumes the first population within a tick; the second is history that no
// pass repairs (the owner decided no backfill in #4819), so it is counted, not
// healed.
//
// The predicate is the marker the outcome-pending booking wrote and the
// confirm write now resolves: a CONFIRMED row still carrying
// `submission_outcome: 'unknown'` was confirmed by the old reconciler path.
// No index, no migration, no writer — a census that changed the thing it
// measures would be worthless.

export const COUNT_RECONCILER_THIN_BOOKINGS_SQL = `SELECT COUNT(*)::int AS count
     FROM payment_intents
     WHERE status = 'confirmed'
       AND machine_metadata->>'submission_outcome' = 'unknown'`

/**
 * #4819: how many payments the reconciler already confirmed with the thin
 * booking (confirmed rows still carrying the outcome-pending marker). Read-only
 * — the epic's census box, not a repair.
 */
export async function countReconcilerThinBookings(db: Executor = pool): Promise<number> {
  const result = await db.query<{ count: number }>(COUNT_RECONCILER_THIN_BOOKINGS_SQL)
  return result.rows[0]?.count ?? 0
}

// ── The #4818 census ─────────────────────────────────────────────────────────
//
// Read-only, and the PR body carries it. It lists every `submitted` row with no
// transaction hash on a non-erc7710 rail, classified by whether #4818's intake
// will pick it up:
//
// - `reconcilable` — the row carries what the new claim writes (the operation
//   hash plus `submission_claimed`) or the route's outcome-pending marker. The
//   reconciler consumes these within a tick once they are past the age gate.
// - `stranded` — `submitted`, no hash, no marker: claimed by the code that
//   shipped before #4818. Owner decision 2026-11-12 (b) keeps these OUT of the
//   intake (a row with no recorded operation hash cannot be looked up at the
//   bundler without guessing), so they are listed here for manual resolution.
//
// erc7710 settle rows are excluded: they are `submitted` with no `tx_hash` by
// design and are resolved by the settlement-observed confirm, not this intake.
// No index, no migration, no writer — a census that changed the thing it
// measures would be worthless.

export interface SubmittedWithoutHashCensusRow {
  id: string
  agent_id: string
  chain_id: number
  signed_at: string
  /** `reconcilable` = #4818's intake selects it; `stranded` = pre-#4818 row. */
  intake: 'reconcilable' | 'stranded'
}

export const CENSUS_SUBMITTED_WITHOUT_HASH_SQL = `SELECT id, agent_id, chain_id, signed_at,
            CASE
              WHEN machine_metadata->>'submission_outcome' = 'unknown'
                OR machine_metadata->>'submission_claimed' = 'true'
                THEN 'reconcilable'
              ELSE 'stranded'
            END AS intake
     FROM payment_intents
     WHERE status = 'submitted'
       AND tx_hash IS NULL
       AND machine_metadata->>'settlement_scheme' IS DISTINCT FROM 'erc7710'
     ORDER BY signed_at ASC`

/**
 * #4818: the epic's promotion-checklist census — every `submitted` row without
 * a transaction hash, classified by whether this slice's intake reconciles it.
 * Read-only.
 */
export async function censusSubmittedWithoutHash(
  db: Executor = pool,
): Promise<SubmittedWithoutHashCensusRow[]> {
  const result = await db.query<SubmittedWithoutHashCensusRow>(CENSUS_SUBMITTED_WITHOUT_HASH_SQL)
  return result.rows
}

// ── Machine-rail transitions (rail-scoped guards, modules/mpp/authorize.ts) ──

export const REFRESH_MACHINE_INTENT_NONCE_SQL = `UPDATE payment_intents
         SET allowance_nonce = $1,
             sign_hash = $2,
             expires_at = NOW() + interval '10 minutes'
         WHERE id = $3
           AND agent_id = $4
           AND COALESCE(payment_rail, source) = $5
           AND status = 'pending_signature'
           AND tx_hash IS NULL
         RETURNING id`

/**
 * Refresh a pending machine intent whose AllowanceModule nonce moved under it.
 * False when the row progressed meanwhile — the caller must 409, not sign.
 */
export async function refreshMachineIntentNonce(
  input: { allowanceNonce: number; signHash: string; intentId: string; agentId: string; rail: string },
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query<{ id: string }>(REFRESH_MACHINE_INTENT_NONCE_SQL, [
    input.allowanceNonce,
    input.signHash,
    input.intentId,
    input.agentId,
    input.rail,
  ])
  return result.rows.length > 0
}

export const RECORD_MACHINE_INTENT_SIGNATURE_SQL = `UPDATE payment_intents
     SET signature = $1, signed_at = NOW()
     WHERE id = $2
       AND agent_id = $3
       AND payment_rail = $4
       AND status = 'pending_signature'
       AND tx_hash IS NULL
     RETURNING id`


export const CONFIRM_MACHINE_INTENT_SQL = `UPDATE payment_intents
       SET status = 'confirmed',
           tx_hash = $1,
           submitted_at = NOW(),
           confirmed_at = NOW(),
           usd_value = $3,
           eur_value = $4
       WHERE id = $2
         AND agent_id = $5
         AND payment_rail = $6
         AND status = 'pending_signature'
         AND tx_hash IS NULL
       RETURNING id`
// Callerless since #1987 — and deliberately NOT migrated to the three-currency
// booking (#3127): a revival that books only usd/eur would HALF-BOOK the row
// (NULL `sek_value` beside booked siblings), which the live confirm path
// refuses. If this statement comes back, it must book `sek_value` from the
// same fiat read in the same UPDATE, or be deleted instead of revived.


export const FAIL_MACHINE_INTENT_SQL = `UPDATE payment_intents
       SET status = 'failed', error_message = $1, failed_at = NOW()
       WHERE id = $2
         AND agent_id = $3
         AND payment_rail = $4
         AND status = 'pending_signature'
         AND tx_hash IS NULL`


// ── Status projection (lib/agent-payment-status.ts) ──────────────────────────

export const FIND_INTENT_STATUS_ROW_SQL = `SELECT pi.id, pi.chain_id, pi.token_symbol, pi.token_address, pi.amount_human, pi.amount_raw,
            pi.status, pi.tx_hash, pi.expires_at, pi.delegate_address, pi.account_address, pi.confirmed_at, pi.created_at,
            pi.source, pi.payment_rail, pi.payment_resource_url, pi.x402_resource_url,
            pi.merchant_address, pi.x402_merchant_address, pi.x402_idempotency_key,
            pi.machine_challenge_id, pi.machine_idempotency_key, pi.machine_metadata,
            -- #3494: the FAILED cause (bounded+redacted at the read, agent-payment-status.ts)
            -- and the direct rail's own idempotency key — neither was selected before,
            -- so a failed/direct row's status answered with no cause and no key.
            pi.error_message, pi.send_idempotency_key,
            pi.budget_delegation_hash,
            pi.machine_metadata->>'user_op_hash' AS user_op_hash,
            pi.machine_metadata->>'submission_outcome' AS submission_outcome,
            (mpre.id IS NOT NULL) AS funded_but_unsettled,
            -- #5199: an open merchant_call_failed_after_settlement event. A second join, not a wider one:
            -- the money is at the merchant, so this must never read as funded_but_unsettled.
            (mpcf.id IS NOT NULL) AS call_failed_after_settlement,
            EXISTS (SELECT 1 FROM machine_payment_evidence mpe
                    WHERE mpe.payment_intent_id = pi.id
                      AND mpe.proof_status IN ('merchant_response_observed', 'protocol_receipt_attached'))
              AS merchant_leg_reported
     FROM payment_intents pi
     LEFT JOIN machine_payment_reconciliation_events mpre
       ON mpre.payment_intent_id = pi.id
      AND mpre.event_type = 'merchant_retry_rejected_after_payment'
      AND mpre.status = 'open'
     LEFT JOIN machine_payment_reconciliation_events mpcf
       ON mpcf.payment_intent_id = pi.id
      AND mpcf.event_type = 'merchant_call_failed_after_settlement'
      AND mpcf.status = 'open'
     WHERE pi.id = $1 AND pi.agent_id = $2
     LIMIT 1`

export interface PaymentIntentStatusRow {
  id: string
  chain_id: number
  token_symbol: string
  token_address: string | null
  amount_human: string
  amount_raw: string | null
  status: string
  tx_hash: string | null
  expires_at: string
  delegate_address: string
  /** #2960: `parties.treasury_account` — the smart account the funds left. */
  account_address: string
  source: string | null
  payment_rail: string | null
  payment_resource_url: string | null
  x402_resource_url: string | null
  merchant_address: string | null
  x402_merchant_address: string | null
  x402_idempotency_key: string | null
  machine_challenge_id: string | null
  machine_idempotency_key: string | null
  machine_metadata: unknown
  /** #3494: pre-redacted at write (`routes/payments.ts`'s `redactVendorSecrets`), bounded at read. */
  error_message: string | null
  /** #3494: the direct (non-x402/mpp) rail's own idempotency key. */
  send_idempotency_key: string | null
  /** When the funding leg confirmed on-chain; null before confirmation. */
  confirmed_at: string | null
  /** #2970: authorize time — the origin of an erc7710 intent's settlement window. */
  created_at: string
  /**
   * #3518: the budget delegation that METERED this payment — recorded at
   * authorize (migration 053), the settle summary's authoritative answer to
   * "which budget paid" (never re-derived from token+payee, whose window
   * and selection can move between pay and settle). Null on the legacy
   * rail and on rows predating migration 053.
   */
  budget_delegation_hash: string | null
  /**
   * #3564: `machine_metadata.user_op_hash` — recorded ONLY when the sign route
   * books a receipt-unconfirmed submit outcome-pending. Null on every other
   * row; no other writer sets it, so its presence is what marks a `submitted`
   * row as the reconciler's subject.
   */
  user_op_hash: string | null
  /** #3564: `machine_metadata.submission_outcome` — `'unknown'` while the
   * reconciler has not resolved the submit, `'resolved'` once it has. */
  submission_outcome: string | null
  /** True when an open merchant_retry_rejected_after_payment reconciliation event exists. */
  funded_but_unsettled: boolean
  /** #5199: an open `merchant_call_failed_after_settlement` event: the merchant was paid and its call failed. */
  call_failed_after_settlement: boolean
  /**
   * #2145: true when a machine_payment_evidence row records a merchant
   * response ('merchant_response_observed' or 'protocol_receipt_attached').
   * The base row the backend writes at funding-confirm keeps
   * 'payment_confirmed', so this is specifically the CLIENT-UPGRADED state —
   * false means the merchant leg was never reported, whether or not the base
   * row exists.
   */
  merchant_leg_reported: boolean
}

export async function findIntentStatusRow(
  intentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<PaymentIntentStatusRow | null> {
  const result = await db.query<PaymentIntentStatusRow>(FIND_INTENT_STATUS_ROW_SQL, [
    intentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

// ── Receipt assembly (lib/receipt.ts) ────────────────────────────────────────

// #2960: `delegate_account_address` is `pi.machine_metadata->>'delegate_account_address'`,
// written at authorize on both delegation-rail legs — null on rows
// authorized before #2960 and on the legacy rail.
//
// #4822: `merchant_address` is the repository's counterparty expression
// (`COALESCE(merchant_address, x402_merchant_address, to_address)`, the same
// one `dashboard.ts` uses). On the EIP-3009 bridge the intent row is the
// FUNDING leg — its `to_address` is the agent's own delegate — while the
// merchant named at authorize sits in `merchant_address` /
// `x402_merchant_address`. The receipt bundle must name the merchant, so the
// coalesce is resolved here rather than in the mapper: a retired-rail row
// with neither merchant column still falls back to `to_address`, which is
// what the bundle named before this change.
//
// `merchant_settlement_tx_hash` is `machine_metadata.merchant_settlement_tx_hash`
// — the merchant-leg transaction Haven verified on-chain (#4530), the same
// key the status read names. It is null until recorded; the merchant's own
// unverified echo (`protocol_receipt_payload.transaction`, surfaced as
// `settlement_tx_hash` on the receipt list) is deliberately NOT selected.
export const FIND_SETTLED_PAYMENT_RECEIPT_SQL = `SELECT pi.id, pi.account_address, pi.chain_id, pi.token_symbol, pi.token_address,
            pi.to_address, pi.amount_human, pi.delegate_address, pi.sign_hash,
            pi.signature, pi.tx_hash, pi.confirmed_at,
            pi.execution_rail,
            COALESCE(pi.merchant_address, pi.x402_merchant_address, pi.to_address) AS merchant_address,
            pi.machine_metadata->>'settlement_scheme' AS settlement_scheme,
            pi.machine_metadata->>'delegate_account_address' AS delegate_account_address,
            pi.machine_metadata->>'merchant_settlement_tx_hash' AS merchant_settlement_tx_hash,
            mpe.resource_url AS resource_url,
            mpe.amount_sek AS amount_sek,
            dq.quality AS delivery_quality,
            dq.note AS delivery_note,
            dq.updated_at AS delivery_reported_at,
            ${OWNER_COMPANY_DETAILS_JOIN_COLUMNS}
     FROM payment_intents pi
     LEFT JOIN machine_payment_evidence mpe ON mpe.payment_intent_id = pi.id
     LEFT JOIN owner_company_details ocd ON ocd.user_id = pi.user_id
     LEFT JOIN machine_payment_delivery_reports dq ON dq.payment_intent_id = pi.id AND dq.agent_id = pi.agent_id
     WHERE pi.id = $1 AND pi.agent_id = $2 AND pi.status = 'confirmed'`

export interface PaymentReceiptRow extends BuyerJoinColumns {
  id: string
  account_address: string
  chain_id: number
  token_symbol: string
  token_address: string
  to_address: string
  amount_human: string
  delegate_address: string
  sign_hash: string
  signature: string | null
  tx_hash: string | null
  confirmed_at: string | null
  resource_url: string | null
  amount_sek: string | null
  /** #2960: from `machine_metadata`; null on rows authorized before #2960. */
  delegate_account_address: string | null
  /**
   * #4822: the merchant named at authorize —
   * `COALESCE(merchant_address, x402_merchant_address, to_address)`. On the
   * EIP-3009 bridge `to_address` is the agent's own delegate (the funding
   * leg), so this is the only column that names the merchant.
   */
  merchant_address: string | null
  /**
   * #4822: `machine_metadata.merchant_settlement_tx_hash` — the merchant-leg
   * transaction verified on-chain (#4530). Null until recorded; the
   * merchant's unverified echo is never read here.
   */
  merchant_settlement_tx_hash: string | null
  /**
   * #3418: the rail the intent ran on — `delegation` (erc7710 or the eip3009
   * funding leg), `direct`, or null (legacy AllowanceModule / rows read by
   * older callers).
   */
  execution_rail?: string | null
  /**
   * #3418: `machine_metadata.settlement_scheme` — `erc7710`, `eip3009`, or
   * null (direct / retired rails / rows without the metadata).
   */
  settlement_scheme?: string | null
}

export async function findSettledPaymentReceiptRow(
  paymentId: string,
  agentId: string,
  db: Executor = pool,
): Promise<PaymentReceiptRow | null> {
  const result = await db.query<PaymentReceiptRow>(FIND_SETTLED_PAYMENT_RECEIPT_SQL, [
    paymentId,
    agentId,
  ])
  return result.rows[0] ?? null
}

/**
 * Read back a machine intent by idempotency key or challenge id.
 *
 * #1987 kept this while deleting its siblings, and the distinction is the
 * point: `modules/mpp/authorize.ts` was its only PRODUCTION caller and is gone,
 * but it is the READ half of `insertMachineIntent`'s ON CONFLICT DO NOTHING
 * replay contract — and `insertMachineIntent` is LIVE, used by
 * `modules/x402/delegation-authorize.ts`. `__tests__/payment-intents.test.ts`
 * proves that contract on the real-Postgres harness (epic #1219): the replay
 * returns null and the caller reloads the winner, which cannot be asserted
 * without this reader. Deleting it would have forced weakening a live money-path
 * test to make a deletion look tidier.
 */
export async function findMachineIntentByKeyOrChallenge(
  agentId: string,
  idempotencyKey: string | null,
  challengeId: string | null,
  rail: string,
  db: Executor = pool,
): Promise<PaymentIntentRow | null> {
  const result = await db.query<PaymentIntentRow>(FIND_MACHINE_INTENT_BY_KEY_OR_CHALLENGE_SQL, [
    agentId,
    idempotencyKey,
    challengeId,
    rail,
  ])
  return result.rows[0] ?? null
}

// #1987 (epic #1440): `recordMachineIntentSignature`, `confirmMachineIntent`
// and `failMachineIntent` are DELETED. All three were called only from
// `modules/mpp/authorize.ts`, which this slice removed with the legacy MPP
// AllowanceModule orchestration — verified against `origin/dev`, where it was
// the sole caller of each. `haven-reviewer` raised them as under-deletion and
// was right: "the repository layer is shared" is not a reason to keep a
// function with no callers at all. It also listed
// `findMachineIntentByKeyOrChallenge` — that one is KEPT, for the reason given
// on it above; enumerating consumers rather than trusting the list is what
// separated the two.
//
// Deliberately NOT removed here, and handed to #1990 as one unit: the three
// (`insertPaymentApproval`, `insertSendApproval`, `insertMachineApproval`). They
// are equally uncalled now, but they are a cluster #1990 retires together with
// the table itself, and `rails/execution-rail.ts` names all three by hand in the
// prose that justifies #1986's approval 410 — removing one of three named
// siblings would require editing the rail seam, which this diff keeps
// byte-identical to `dev` on purpose.
