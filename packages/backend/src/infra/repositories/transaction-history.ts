/**
 * Data access for the transaction-history read model (#992, epic #980 M4):
 * the account list and agent list that drive aggregation, the machine-payment
 * agent-attribution lookups (`payment_intents` / delegate sweeps /
 * `delegate_sweeps`), the confirmed x402 funding lookups, the account-ownership
 * check behind `/transactions/:accountAddress`, and the single-evidence-row
 * lookup behind `/transactions/payment-intents/:paymentId/evidence`.
 *
 * This is NOT the `smart_accounts` or `agents` aggregate owner — those already
 * have their own repositories (`smart-accounts.ts` #988, `agents.ts` #988) with
 * a wider column set for their own routes. `transactions.ts` (the route)
 * only ever needed a 4-column account projection and a 3-column agent
 * projection, so this file keeps that projection rather than pulling in the
 * wider rows, matching the "verbatim, not improved" extraction rule.
 *
 * Extracted verbatim from `routes/transactions.ts` (11 `.query` call sites,
 * per the #992 issue's July count) so `scripts/db-schema-smoke.ts` can
 * PREPARE every statement against the real schema. Convention: `README.md`
 * in this directory.
 *
 * Invariants a reader must not break:
 *
 * - Every machine-payment agent-attribution query joins through `smart_accounts
 *   us` scoped by `us.id = ANY($3)` (the caller's own Safe ids) AND matches
 *   chain — that double join is what stops a same-hash collision on another
 *   chain or another tenant's Safe from attributing an agent to the wrong
 *   transaction. Do not simplify it to a plain `tx_hash` match.
 * - `findAccountOwnership` has two SQL shapes (with/without `chain_id`) because
 *   the route decides, based on how many rows come back, whether a
 *   `chain_id` disambiguator was required — collapsing them changes that
 *   behavior.
 *
 * **The SQL here is verbatim from the route.** Anything that looked
 * improvable was left alone and reported in the pull request instead.
 */

import pool from '../../db.js'
import type { Executor } from '../transaction.js'

export type { Executor }

// ── Row shapes ───────────────────────────────────────────────────────────────

export interface TransactionAccountRow {
  id: string
  account_address: string
  chain_id: number
  name: string
}

export interface TransactionFilterAgentRow {
  id: string
  name: string
  status: string
}

export interface AccountOwnershipRow {
  id: string
  chain_id: number
}

export interface PaymentIntentAgentRow {
  id: string
  tx_hash: string
  account_id: string
  chain_id: number
  agent_id: string
  agent_name: string
  source: string | null
  payment_resource_url: string | null
  merchant_address: string | null
  payment_proof_status: string | null
  payment_reconciliation_event_type: string | null
  amount_sek: string | null
  fx_rate_sek: string | null
  fx_source: string | null
  /** `machine_payment_evidence.fx_rates` (migration 082); pg hands back parsed JSONB. (#3127) */
  fx_rates: Record<string, number> | null
}

export interface DelegateSweepAgentRow {
  id: string
  tx_hash: string
  account_id: string
  chain_id: number
  agent_id: string
  agent_name: string
  from_address: string
  to_address: string
}

export interface X402PaymentIntentRow {
  id: string
  tx_hash: string
  agent_id: string
  agent_name: string
  account_id: string
  account_address: string
  account_name: string
  chain_id: number
  token_symbol: string
  token_address: string
  to_address: string
  amount_raw: string
  amount_human: string
  x402_merchant_address: string | null
  x402_resource_url: string | null
  payment_proof_status: string | null
  /** `machine_payment_evidence.delivery_reference` (migration 107, #3778). */
  delivery_reference: string | null
  payment_reconciliation_event_type: string | null
  amount_sek: string | null
  fx_rate_sek: string | null
  fx_source: string | null
  /** `machine_payment_evidence.fx_rates` (migration 082); pg hands back parsed JSONB. (#3127) */
  fx_rates: Record<string, number> | null
  /** `machine_metadata.settlement_scheme` (#1705). */
  settlement_scheme: string | null
  /**
   * #4319: the stored settlement proof state — the Tier 2 label, the nonce
   * flags, the persisted receipt verdict, and whether an X-PAYMENT header is
   * stored — all read off `payment_intents.machine_metadata` and the evidence
   * row, from which `deriveSettlementTracking` computes the wire fields.
   */
  settlement_proof_label: string | null
  settlement_nonce_bound: boolean | null
  settlement_nonce_derived: boolean | null
  receipt_verdict: string | null
  has_stored_header: boolean | null
  /**
   * #3763: `machine_metadata.merchant_settlement_tx_hash` — the merchant's
   * own delegate → merchant settlement transaction, recorded when an agent
   * reported it or the #3888 settlement sweep detected it on-chain, and it
   * verified on-chain (#3475). `null` on every row that has none: the SDK's
   * default evidence post reports the FUNDING hash, which the writer refuses
   * (`LOWER(tx_hash) <> LOWER($1)`), so many eip3009 payments legitimately
   * never get one.
   */
  settlement_tx_hash: string | null
  confirmed_at: string | null
  created_at: string
}

export interface MachinePaymentEvidenceDetailRow {
  id: string
  payment_intent_id: string | null
  approval_request_id: string | null
  rail: string
  proof_status: string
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
  confirmed_at: string | null
  created_at: string
  updated_at: string
}

// ── Safe / agent lists that drive aggregation ───────────────────────────────

export const LIST_BASIC_ACCOUNTS_FOR_USER_SQL = `SELECT id, account_address, chain_id, name
       FROM smart_accounts
       WHERE user_id = $1
       ORDER BY created_at ASC`

/** `userId` is REQUIRED — the Safe set aggregation runs over is per-tenant. */
export async function listBasicAccountsForUser(
  userId: string,
  db: Executor = pool,
): Promise<TransactionAccountRow[]> {
  const result = await db.query<TransactionAccountRow>(LIST_BASIC_ACCOUNTS_FOR_USER_SQL, [userId])
  return result.rows
}

export const LIST_AGENTS_FOR_TRANSACTION_FILTERS_SQL = `SELECT id, name, status
         FROM agents
         WHERE user_id = $1
         ORDER BY
           CASE status
             WHEN 'active' THEN 0
             WHEN 'paused' THEN 1
             ELSE 2
           END,
           created_at DESC`

/** `userId` is REQUIRED — the agent picklist on the filters endpoint is per-tenant. */
export async function listAgentsForTransactionFilters(
  userId: string,
  db: Executor = pool,
): Promise<TransactionFilterAgentRow[]> {
  const result = await db.query<TransactionFilterAgentRow>(
    LIST_AGENTS_FOR_TRANSACTION_FILTERS_SQL,
    [userId],
  )
  return result.rows
}

// ── Account ownership (GET /:accountAddress) ────────────────────────────────

export const FIND_ACCOUNT_OWNERSHIP_ANY_CHAIN_SQL =
  'SELECT id, chain_id FROM smart_accounts WHERE user_id = $1 AND LOWER(account_address) = LOWER($2)'

export const FIND_ACCOUNT_OWNERSHIP_FOR_CHAIN_SQL =
  'SELECT id, chain_id FROM smart_accounts WHERE user_id = $1 AND LOWER(account_address) = LOWER($2) AND chain_id = $3'

/**
 * `userId` is REQUIRED — this is the ownership check `/:accountAddress` runs
 * before ever touching an explorer API. `chainId === null` returns every
 * chain the address is owned on (the route then decides whether that's
 * ambiguous); the two SQL shapes are preserved separately per the header note.
 */
export async function findAccountOwnership(
  userId: string,
  accountAddress: string,
  chainId: number | null,
  db: Executor = pool,
): Promise<AccountOwnershipRow[]> {
  const result =
    chainId === null
      ? await db.query<AccountOwnershipRow>(FIND_ACCOUNT_OWNERSHIP_ANY_CHAIN_SQL, [userId, accountAddress])
      : await db.query<AccountOwnershipRow>(FIND_ACCOUNT_OWNERSHIP_FOR_CHAIN_SQL, [
          userId,
          accountAddress,
          chainId,
        ])
  return result.rows
}

// ── Machine-payment agent attribution (enrichTransactionsWithAgents) ───────

export const FIND_PAYMENT_INTENT_AGENT_MATCHES_SQL = `SELECT pi.id,
              LOWER(pi.tx_hash) AS tx_hash,
              us.id AS account_id,
              us.chain_id AS chain_id,
              pi.agent_id,
              a.name AS agent_name,
              COALESCE(pi.payment_rail, pi.source, 'direct') AS source,
              COALESCE(pi.payment_resource_url, pi.x402_resource_url) AS payment_resource_url,
              COALESCE(pi.merchant_address, pi.x402_merchant_address) AS merchant_address,
              mpe.proof_status AS payment_proof_status,
              mpe.amount_sek AS amount_sek,
              mpe.fx_rate_sek AS fx_rate_sek,
              mpe.fx_source AS fx_source,
              mpe.fx_rates AS fx_rates,
              COALESCE(mpre.event_type, mpcf.event_type) AS payment_reconciliation_event_type
       FROM payment_intents pi
       JOIN agents a ON a.id = pi.agent_id
       LEFT JOIN machine_payment_evidence mpe ON mpe.payment_intent_id = pi.id
       LEFT JOIN machine_payment_reconciliation_events mpre
         ON mpre.payment_intent_id = pi.id
        AND mpre.status = 'open'
        AND mpre.event_type = 'merchant_retry_rejected_after_payment'
       LEFT JOIN machine_payment_reconciliation_events mpcf
         ON mpcf.payment_intent_id = pi.id
        AND mpcf.status = 'open'
        AND mpcf.event_type = 'merchant_call_failed_after_settlement'
       JOIN smart_accounts us
         ON us.user_id = pi.user_id
        AND us.id = ANY($3)
        AND LOWER(us.account_address) = LOWER(pi.account_address)
        AND pi.chain_id IS NOT NULL
        AND us.chain_id = pi.chain_id
       WHERE LOWER(pi.tx_hash) = ANY($1)
         AND pi.user_id = $2
         AND pi.status = 'confirmed'`

/**
 * `userId` is REQUIRED — `pi.user_id = $2`. `accountIds` further scopes the
 * join to Safes the caller actually owns (`us.id = ANY($3)`); both together
 * are what stop a same-hash collision on another tenant's payment intent.
 */
export async function findPaymentIntentAgentMatches(
  txHashes: string[],
  userId: string,
  accountIds: string[],
  db: Executor = pool,
): Promise<PaymentIntentAgentRow[]> {
  const result = await db.query<PaymentIntentAgentRow>(FIND_PAYMENT_INTENT_AGENT_MATCHES_SQL, [
    txHashes,
    userId,
    accountIds,
  ])
  return result.rows
}

// #2055: `FIND_APPROVAL_REQUEST_AGENT_MATCHES_SQL` /
// `findApprovalRequestAgentMatches` are gone with `approval_requests` — the
// enrichment attribution pass runs on payment intents and sweeps alone.

export const FIND_DELEGATE_SWEEP_AGENT_MATCHES_SQL = `SELECT ds.id,
              LOWER(ds.tx_hash) AS tx_hash,
              us.id AS account_id,
              us.chain_id AS chain_id,
              ds.agent_id,
              a.name AS agent_name,
              ds.from_address,
              ds.to_address
       FROM delegate_sweeps ds
       JOIN agents a ON a.id = ds.agent_id
       JOIN smart_accounts us
         ON us.user_id = ds.user_id
        AND us.id = ANY($3)
        AND LOWER(us.account_address) = LOWER(ds.to_address)
        AND us.chain_id = ds.chain_id
       WHERE LOWER(ds.tx_hash) = ANY($1)
         AND ds.user_id = $2
         AND ds.status = 'submitted'
         AND ds.tx_hash IS NOT NULL`

/** Same tenant-scoping contract as `findPaymentIntentAgentMatches`. */
export async function findDelegateSweepAgentMatches(
  txHashes: string[],
  userId: string,
  accountIds: string[],
  db: Executor = pool,
): Promise<DelegateSweepAgentRow[]> {
  const result = await db.query<DelegateSweepAgentRow>(FIND_DELEGATE_SWEEP_AGENT_MATCHES_SQL, [
    txHashes,
    userId,
    accountIds,
  ])
  return result.rows
}

// ── Confirmed x402 funding (fetchConfirmedX402Transactions) ────────────────

export const FIND_CONFIRMED_X402_PAYMENT_INTENTS_SQL = `SELECT pi.id,
            pi.tx_hash,
            pi.agent_id,
            a.name AS agent_name,
            us.id AS account_id,
            us.account_address,
            us.name AS account_name,
            COALESCE(pi.chain_id, us.chain_id) AS chain_id,
            pi.token_symbol,
            pi.token_address,
            pi.to_address,
            pi.amount_raw,
            pi.amount_human,
            pi.x402_merchant_address,
            pi.x402_resource_url,
            mpe.proof_status AS payment_proof_status,
            mpe.delivery_reference AS delivery_reference,
            mpe.amount_sek AS amount_sek,
            mpe.fx_rate_sek AS fx_rate_sek,
            mpe.fx_source AS fx_source,
            mpe.fx_rates AS fx_rates,
            pi.machine_metadata->>'settlement_scheme' AS settlement_scheme,
            pi.machine_metadata->>'merchant_settlement_tx_hash' AS settlement_tx_hash,
            pi.machine_metadata->>'merchant_settlement_proof' AS settlement_proof_label,
            (pi.machine_metadata->>'merchant_settlement_nonce_bound')::boolean AS settlement_nonce_bound,
            (pi.machine_metadata->>'merchant_settlement_nonce_derived')::boolean AS settlement_nonce_derived,
            pi.machine_metadata->>'merchant_settlement_receipt_verdict' AS receipt_verdict,
            (mpe.payment_proof_header IS NOT NULL) AS has_stored_header,
            COALESCE(mpre.event_type, mpcf.event_type) AS payment_reconciliation_event_type,
            pi.confirmed_at,
            pi.created_at
     FROM payment_intents pi
     JOIN agents a ON a.id = pi.agent_id
     LEFT JOIN machine_payment_evidence mpe ON mpe.payment_intent_id = pi.id
     LEFT JOIN machine_payment_reconciliation_events mpre
       ON mpre.payment_intent_id = pi.id
      AND mpre.status = 'open'
      AND mpre.event_type = 'merchant_retry_rejected_after_payment'
     LEFT JOIN machine_payment_reconciliation_events mpcf
       ON mpcf.payment_intent_id = pi.id
      AND mpcf.status = 'open'
      AND mpcf.event_type = 'merchant_call_failed_after_settlement'
     JOIN smart_accounts us
       ON us.user_id = pi.user_id
      AND us.id = ANY($2)
      AND LOWER(us.account_address) = LOWER(pi.account_address)
      AND pi.chain_id IS NOT NULL
      AND us.chain_id = pi.chain_id
     WHERE pi.user_id = $1
       AND pi.source = 'x402'
       AND pi.status = 'confirmed'
       AND pi.tx_hash IS NOT NULL
     ORDER BY COALESCE(pi.confirmed_at, pi.created_at) DESC`

/** `userId` is REQUIRED — `pi.user_id = $1`, further scoped to `accountIds`. */
export async function findConfirmedX402PaymentIntents(
  userId: string,
  accountIds: string[],
  db: Executor = pool,
): Promise<X402PaymentIntentRow[]> {
  const result = await db.query<X402PaymentIntentRow>(
    FIND_CONFIRMED_X402_PAYMENT_INTENTS_SQL,
    [userId, accountIds],
  )
  return result.rows
}

// #2055: `FIND_CONFIRMED_X402_APPROVAL_REQUESTS_SQL` /
// `findConfirmedX402ApprovalRequests` are gone with `approval_requests` —
// confirmed x402 history is payment_intents alone.

// ── Machine-payment evidence detail ─────────────────────────────────────────

export const FIND_MACHINE_PAYMENT_EVIDENCE_DETAIL_SQL = `SELECT mpe.id,
                mpe.payment_intent_id,
                mpe.approval_request_id,
                mpe.rail,
                mpe.proof_status,
                mpe.tx_hash,
                mpe.chain_id,
                mpe.resource_url,
                mpe.merchant_address,
                mpe.payer_address,
                mpe.settlement_address,
                mpe.token_symbol,
                mpe.token_address,
                mpe.amount_raw,
                mpe.amount_human,
                mpe.challenge_id,
                mpe.idempotency_key,
                mpe.challenge_payload,
                mpe.selected_payment,
                mpe.payment_proof_header_name,
                mpe.payment_proof_header,
                mpe.protocol_receipt_header_name,
                mpe.protocol_receipt_header,
                mpe.protocol_receipt_payload,
                mpe.merchant_status,
                mpe.confirmed_at,
                mpe.created_at,
                mpe.updated_at
         FROM machine_payment_evidence mpe
         JOIN payment_intents pi ON pi.id = mpe.payment_intent_id
         WHERE mpe.payment_intent_id = $1
           AND pi.user_id = $2
         LIMIT 1`

/**
 * `userId` is REQUIRED — the anchoring payment intent's `user_id` is the
 * tenant scope. #2055: the `approval_requests` anchor half is gone with the
 * table; historical approval-anchored evidence rows keep their
 * `approval_request_id` column value but are no longer reachable through
 * this route (queue-history readability waived, owner decision on #2021).
 */
export async function findMachinePaymentEvidenceDetail(
  paymentId: string,
  userId: string,
  db: Executor = pool,
): Promise<MachinePaymentEvidenceDetailRow | null> {
  const result = await db.query<MachinePaymentEvidenceDetailRow>(
    FIND_MACHINE_PAYMENT_EVIDENCE_DETAIL_SQL,
    [paymentId, userId],
  )
  return result.rows[0] ?? null
}
