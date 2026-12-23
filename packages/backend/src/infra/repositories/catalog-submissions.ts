/**
 * Data access for the self-service catalogue submission queue (epic #1717,
 * #1711).
 *
 * The queue is deliberately narrow: dedupe by pending hostname, count the
 * pending set for the flood cap, and insert a row. Ownership proof (#1712),
 * the SSRF-hardened probe (#1713) and lifecycle (#1714) build on this table in
 * later slices; nothing here makes outbound requests of any kind.
 *
 * Dedupe is a DATABASE guarantee, not a check-then-act race: the partial
 * unique index `idx_catalog_submissions_pending_host` (migration 066) makes
 * `ON CONFLICT (hostname) WHERE status IN (...)` target exactly the
 * pending/active rows, so two concurrent first-time submits of the same host
 * cannot produce two queue rows. The `... AND EXISTS(...)` follow-up SELECT is
 * the read-back for the no-op path ("same id returned").
 */
import pool from '../../db.js'
import { KEYED_LOCK_NAMESPACES } from '../../platform/leader-lock.js'
import { withTransaction, type Executor } from '../transaction.js'

export interface CatalogSubmissionRow {
  id: string
  hostname: string
  resource_url: string
  status: string
  submitter_ip: string
  verify_token: string
  created_at: string
  updated_at: string
}

/** The statuses a host is "owned by" for dedupe / cap purposes. */
const PENDING_STATUSES = "'submitted', 'ownership_verified', 'verified_payable'"

/**
 * Serialises the count-then-insert of the queue cap. Transaction-scoped, so
 * Postgres releases it at COMMIT/ROLLBACK with no unlock path to leak.
 *
 * Why a lock rather than a cleverer statement: under READ COMMITTED every
 * statement takes a FRESH snapshot, so folding the ceiling into the INSERT as
 * `... WHERE (SELECT COUNT(*) ...) < cap` does NOT serialise anything — two
 * concurrent inserts each evaluate the subquery before the other commits, both
 * see room, and both write. Only mutual exclusion actually bounds the set.
 *
 * Uses its OWN keyed namespace rather than `LEADER_LOCK_KEYS`, so it can
 * collide neither with the `catalogIngest` monitor key #1713 adds nor with
 * `accountDeploy`'s hashed subject ids — the namespace registry's rule is
 * never to reuse a value, and an earlier version of this file hardcoded
 * `accountDeploy`'s.
 */
const QUEUE_CAP_LOCK_NAMESPACE = KEYED_LOCK_NAMESPACES.catalogSubmissionQueue
const QUEUE_CAP_LOCK_ID = 1711

export const INSERT_CATALOG_SUBMISSION_SQL = `
  INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token, merchant_name, merchant_website)
  SELECT $1, $2, 'submitted', $3, $4, $6, $7
  WHERE (
    SELECT COUNT(*) FROM catalog_submissions WHERE status IN (${PENDING_STATUSES})
  ) < $5
  ON CONFLICT (hostname) WHERE status IN (${PENDING_STATUSES}) DO NOTHING
  RETURNING id, verify_token, status`

export const FIND_PENDING_CATALOG_SUBMISSION_BY_HOST_SQL = `
  SELECT id, hostname, resource_url, status, submitter_ip, verify_token, created_at, updated_at
  FROM catalog_submissions
  WHERE hostname = $1
    AND status IN (${PENDING_STATUSES})
  LIMIT 1`

export const COUNT_PENDING_CATALOG_SUBMISSIONS_SQL = `
  SELECT COUNT(*)::int AS pending
  FROM catalog_submissions
  WHERE status IN (${PENDING_STATUSES})`

export interface CatalogSubmissionHandle {
  id: string
  verify_token: string
  status: string
}

function toHandle(row: Pick<CatalogSubmissionRow, 'id' | 'verify_token' | 'status'>): CatalogSubmissionHandle {
  return { id: row.id, verify_token: row.verify_token, status: row.status }
}

/**
 * The pending/active submission for a host, if any — the no-op path of
 * `POST /catalog/submit` (same id returned). `null` means new work.
 */
export async function findPendingCatalogSubmissionByHost(
  hostname: string,
  db: Executor = pool,
): Promise<CatalogSubmissionHandle | null> {
  const result = await db.query<CatalogSubmissionRow>(FIND_PENDING_CATALOG_SUBMISSION_BY_HOST_SQL, [
    hostname,
  ])
  const row = result.rows[0]
  return row ? toHandle(row) : null
}

/**
 * Number of pending/active rows — the flood ceiling behind the route's 429.
 */
export async function countPendingCatalogSubmissions(
  db: Executor = pool,
): Promise<number> {
  const result = await db.query<{ pending: number }>(COUNT_PENDING_CATALOG_SUBMISSIONS_SQL)
  return result.rows[0]?.pending ?? 0
}

/**
 * Insert a new submission and return its handle, refusing to push the pending
 * set past `queueCap`.
 *
 * Returns `null` for BOTH refusal modes — a same-host row won the race (the
 * partial unique index turned it into an `ON CONFLICT ... DO NOTHING` no-op),
 * or the queue was full. They are distinguished by the caller, which reads the
 * host back: a winner means dedupe, no winner means the cap.
 *
 * The whole check runs under `pg_advisory_xact_lock` inside one transaction,
 * which is what makes the ceiling a real ceiling instead of a suggestion —
 * see the note on the lock constants above.
 */
export async function insertCatalogSubmission(
  params: {
    hostname: string
    resource_url: string
    submitter_ip: string
    verify_token: string
    queueCap: number
    /** #3078: what the submitter said the seller is; used only if no merchant owns the host at verification. */
    merchant_name?: string | null
    merchant_website?: string | null
  },
  db: Executor = pool,
): Promise<CatalogSubmissionHandle | null> {
  return withTransaction(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [
      QUEUE_CAP_LOCK_NAMESPACE,
      QUEUE_CAP_LOCK_ID,
    ])
    const result = await tx.query<CatalogSubmissionRow>(INSERT_CATALOG_SUBMISSION_SQL, [
      params.hostname,
      params.resource_url,
      params.submitter_ip,
      params.verify_token,
      params.queueCap,
      params.merchant_name ?? null,
      params.merchant_website ?? null,
    ])
    const row = result.rows[0]
    return row ? toHandle(row) : null
  })
}

// ---------------------------------------------------------------------------
// Lifecycle verbs (#1714). The queue is DUMB on purpose: these are single
// statements with guarded transitions (`... WHERE status = <expected>`), so
// the once-only property of each move is a database fact, not a caller
// convention. The lifecycle module (`modules/catalog/lifecycle.ts`) holds the
// policy — cadence, failure thresholds, retention, alarm thresholds. The
// per-host probe cooldown is enforced up-stack: `runProbeBatch` records it
// before dispatch (so a burst cannot slip past it), and the monitor
// (`createCatalogIngestMonitor`) holds one instance across ticks (#4407).
// ---------------------------------------------------------------------------

export interface CatalogLifecycleRow {
  id: string
  hostname: string
  resource_url: string
  status: string
  verify_token: string
  created_at: string
  consecutive_failures: number
}

export const LIST_SUBMITTED_CATALOG_SUBMISSIONS_SQL = `
  SELECT id, hostname, resource_url, status, verify_token, created_at
  FROM catalog_submissions
  WHERE status = 'submitted'
  ORDER BY created_at ASC`

export const LIST_OWNERSHIP_VERIFIED_CATALOG_SUBMISSIONS_SQL = `
  SELECT id, hostname, resource_url
  FROM catalog_submissions
  WHERE status = 'ownership_verified'
  ORDER BY updated_at ASC`

/** Verified rows whose last success is older than the re-verification cadence. */
export const LIST_VERIFIED_CATALOG_SUBMISSIONS_DUE_SQL = `
  SELECT id, hostname, resource_url, verify_token, created_at,
         proof_sha256, COALESCE(proof_confirmed_at, last_verified_at) AS proof_seen_at
  FROM catalog_submissions
  WHERE status = 'verified_payable'
    AND (last_verified_at IS NULL OR last_verified_at < $1)
  ORDER BY last_verified_at ASC NULLS FIRST`

/**
 * `submitted -> ownership_verified`. The WHERE guard makes the transition
 * once-only even across leader crashes: only a row still in `submitted` can
 * move, and nothing re-enters that status. The hash of the line it was proven
 * with is what the recurring check compares against (#5262).
 */
export const MARK_CATALOG_SUBMISSION_OWNERSHIP_VERIFIED_SQL = `
  UPDATE catalog_submissions
  SET status = 'ownership_verified', consecutive_failures = 0,
      proof_sha256 = $2, proof_confirmed_at = now(), proof_lost_at = NULL, updated_at = now()
  WHERE id = $1 AND status = 'submitted'`

/**
 * `* -> verified_payable`, for both the first success and a re-verification.
 * Persists the pointer metadata from the x402 quote. The status guard accepts
 * the two non-terminal outcomes the probe can hit.
 *
 * #5249: every success writes ALL of the listing fields, the call shape
 * included (`protocol`, `probed_url`, `http_method`, `body_example`,
 * `network`, migration 136). An MCP success writes `'mcp'` and four NULLs, so
 * a row that was once verified over plain HTTP and now answers the MCP walk
 * keeps nothing of its HTTP shape. There is no price and no recipient column
 * to write.
 */
export const MARK_CATALOG_SUBMISSION_VERIFIED_PAYABLE_SQL = `
  UPDATE catalog_submissions
  SET status = 'verified_payable',
      last_verified_at = now(),
      consecutive_failures = 0,
      name = $2, description = $3, entrypoint = $4,
      protocol = $5, probed_url = $6, http_method = $7, body_example = $8::jsonb, network = $9,
      updated_at = now()
  WHERE id = $1 AND status IN ('ownership_verified', 'verified_payable')
  RETURNING id, hostname, merchant_id, merchant_name AS submitted_merchant_name, merchant_website AS submitted_merchant_website`

/** What `markCatalogSubmissionVerifiedPayable` hands back for the merchant hook (#3078). */
export interface VerifiedPayableMark {
  id: string
  hostname: string
  merchant_id: string | null
  /** What the SUBMITTER said the seller is — not the merchant's display name (that is the join's `merchant_name`). */
  submitted_merchant_name: string | null
  submitted_merchant_website: string | null
}

export const SET_CATALOG_SUBMISSION_MERCHANT_SQL = `
  UPDATE catalog_submissions
  SET merchant_id = $2, updated_at = now()
  WHERE id = $1 AND merchant_id IS NULL`

/**
 * Count one more consecutive failure and report the streak + the pre-update
 * status, so the lifecycle can decide whether this is a fresh candidate that
 * failed or a previously-verified entry degrading.
 */
export const INCREMENT_CATALOG_SUBMISSION_FAILURES_SQL = `
  UPDATE catalog_submissions
  SET consecutive_failures = consecutive_failures + 1, updated_at = now()
  WHERE id = $1 AND status <> 'delisted'
  RETURNING consecutive_failures, status`

/** `* -> failed`. `failed_at` anchors the retention TTL for the purge. */
export const MARK_CATALOG_SUBMISSION_FAILED_SQL = `
  UPDATE catalog_submissions
  SET status = 'failed', failed_at = now(), updated_at = now()
  WHERE id = $1 AND status <> 'failed' AND status <> 'delisted'`

/** Submitted rows that have not moved in `olderThan` — the stuck-alarm input. */
export const COUNT_STUCK_CATALOG_SUBMISSIONS_SQL = `
  SELECT COUNT(*)::int AS n
  FROM catalog_submissions
  WHERE status = 'submitted' AND created_at < $1`

/**
 * Purge terminal rows past their retention anchor — `failed_at` for failed
 * rows, `updated_at` for operator-delisted ones. This is what keeps the table
 * bounded under sustained failure: nothing terminal survives `retention`.
 */
export const DELETE_TERMINAL_CATALOG_SUBMISSIONS_BEFORE_SQL = `
  DELETE FROM catalog_submissions
  WHERE status IN ('failed', 'delisted')
    AND COALESCE(failed_at, updated_at) < $1`

export async function listSubmittedCatalogSubmissions(
  db: Executor = pool,
): Promise<CatalogLifecycleRow[]> {
  const result = await db.query<CatalogLifecycleRow>(LIST_SUBMITTED_CATALOG_SUBMISSIONS_SQL)
  return result.rows
}

/** What the probe stage needs of a candidate: the URL for the MCP walk, the host for the HTTP path (#5249). */
export type CatalogProbeCandidateRow = Pick<CatalogLifecycleRow, 'id' | 'hostname' | 'resource_url'>

export async function listOwnershipVerifiedCatalogSubmissions(
  db: Executor = pool,
): Promise<CatalogProbeCandidateRow[]> {
  const result = await db.query<CatalogLifecycleRow>(LIST_OWNERSHIP_VERIFIED_CATALOG_SUBMISSIONS_SQL)
  return result.rows.map((r) => ({ id: r.id, hostname: r.hostname, resource_url: r.resource_url }))
}

/** A listed row due for its daily visit, with what the proof check needs (#5262). */
export interface CatalogRecheckRow extends CatalogProbeCandidateRow {
  verify_token: string
  created_at: string
  /** NULL on a row proven before migration 137. */
  proof_sha256: string | null
  /** When the proof was last seen; before migration 137, the last good visit. */
  proof_seen_at: string | null
}

export async function listVerifiedCatalogSubmissionsDueForRecheck(
  olderThan: Date,
  db: Executor = pool,
): Promise<CatalogRecheckRow[]> {
  const result = await db.query<CatalogRecheckRow>(
    LIST_VERIFIED_CATALOG_SUBMISSIONS_DUE_SQL,
    [olderThan.toISOString()],
  )
  return result.rows
}

/**
 * The proof is in place (#5262). Fills the hash in once, for a row proven
 * before migration 137. It does NOT touch the failure streak: only a visit
 * where the price probe passed too resets that.
 */
export const RECORD_CATALOG_SUBMISSION_PROOF_CONFIRMED_SQL = `
  UPDATE catalog_submissions
  SET proof_sha256 = COALESCE(proof_sha256, $2), proof_confirmed_at = now(), proof_lost_at = NULL
  WHERE id = $1 AND status = 'verified_payable'`

/** The proof is gone (#5262). Keeps the first time; the caller counts the failure. */
export const RECORD_CATALOG_SUBMISSION_PROOF_LOST_SQL = `
  UPDATE catalog_submissions
  SET proof_lost_at = COALESCE(proof_lost_at, now())
  WHERE id = $1 AND status = 'verified_payable'`

export async function recordCatalogSubmissionProofConfirmed(
  id: string,
  proofSha256: string,
  db: Executor = pool,
): Promise<void> {
  await db.query(RECORD_CATALOG_SUBMISSION_PROOF_CONFIRMED_SQL, [id, proofSha256])
}

export async function recordCatalogSubmissionProofLost(id: string, db: Executor = pool): Promise<void> {
  await db.query(RECORD_CATALOG_SUBMISSION_PROOF_LOST_SQL, [id])
}

/** True when the row was still `submitted` and moved to `ownership_verified`. */
export async function markCatalogSubmissionOwnershipVerified(
  id: string,
  proofSha256: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query(MARK_CATALOG_SUBMISSION_OWNERSHIP_VERIFIED_SQL, [id, proofSha256])
  return (result.rowCount ?? 0) > 0
}

/**
 * The call shape of a listing the plain-HTTP probe verified (#5249). No
 * price and no recipient: the table has no column for either.
 */
export interface VerifiedHttpCallShape {
  probedUrl: string
  httpMethod: 'GET' | 'POST'
  bodyExample: Record<string, unknown> | null
  /** CAIP-2. */
  network: string
}

export async function markCatalogSubmissionVerifiedPayable(
  id: string,
  metadata: {
    name: string
    description: string | null
    entrypoint: string
    /** Present for a plain-HTTP success; absent for an MCP one, which clears the shape. */
    http?: VerifiedHttpCallShape
  },
  db: Executor = pool,
): Promise<VerifiedPayableMark | null> {
  const http = metadata.http
  const result = await db.query<VerifiedPayableMark>(MARK_CATALOG_SUBMISSION_VERIFIED_PAYABLE_SQL, [
    id,
    metadata.name,
    metadata.description,
    metadata.entrypoint,
    http ? 'http' : 'mcp',
    http ? http.probedUrl : null,
    http ? http.httpMethod : null,
    http && http.bodyExample !== null ? JSON.stringify(http.bodyExample) : null,
    http ? http.network : null,
  ])
  return result.rows[0] ?? null
}

/**
 * Attach a verified submission to its merchant (#3078). Once: a row that
 * already has a merchant keeps it, so a re-verification cannot re-home an
 * offer. Returns whether this call attached it.
 */
export async function setCatalogSubmissionMerchant(
  id: string,
  merchantId: string,
  db: Executor = pool,
): Promise<boolean> {
  const result = await db.query(SET_CATALOG_SUBMISSION_MERCHANT_SQL, [id, merchantId])
  return (result.rowCount ?? 0) > 0
}

export interface CatalogFailureTally {
  streak: number
  /** Status BEFORE the increment — lets the caller distinguish degrading a
   * previously-verified entry from failing a never-verified candidate. */
  status: string
}

export async function incrementCatalogSubmissionFailures(
  id: string,
  db: Executor = pool,
): Promise<CatalogFailureTally | null> {
  const result = await db.query<Pick<CatalogLifecycleRow, 'consecutive_failures' | 'status'>>(
    INCREMENT_CATALOG_SUBMISSION_FAILURES_SQL,
    [id],
  )
  const row = result.rows[0]
  return row ? { streak: row.consecutive_failures, status: row.status } : null
}

export async function markCatalogSubmissionFailed(id: string, db: Executor = pool): Promise<boolean> {
  const result = await db.query(MARK_CATALOG_SUBMISSION_FAILED_SQL, [id])
  return (result.rowCount ?? 0) > 0
}

export async function countStuckCatalogSubmissions(
  olderThan: Date,
  db: Executor = pool,
): Promise<number> {
  const result = await db.query<{ n: number }>(COUNT_STUCK_CATALOG_SUBMISSIONS_SQL, [
    olderThan.toISOString(),
  ])
  return result.rows[0]?.n ?? 0
}

export async function deleteTerminalCatalogSubmissionsBefore(
  olderThan: Date,
  db: Executor = pool,
): Promise<number> {
  const result = await db.query(DELETE_TERMINAL_CATALOG_SUBMISSIONS_BEFORE_SQL, [
    olderThan.toISOString(),
  ])
  return result.rowCount ?? 0
}

// ---------------------------------------------------------------------------
// Read-back for the status surface (#1715): one row by id, full lifecycle
// columns, so the public status endpoint can render current state without the
// caller ever seeing `verify_token` (the route decides what crosses the wire).
// ---------------------------------------------------------------------------

export interface CatalogSubmissionDetail extends CatalogLifecycleRow, CatalogSubmissionMerchantJoin, CatalogSubmissionCallShape {
  resource_url: string
  updated_at: string
  last_verified_at: string | null
  failed_at: string | null
  name: string | null
  description: string | null
  entrypoint: string | null
}

/**
 * How a verified row is called (migration 136, #5249). `protocol` is `'mcp'`
 * with the other four NULL on every row the MCP walk verified.
 */
export interface CatalogSubmissionCallShape {
  protocol: 'mcp' | 'http'
  probed_url: string | null
  http_method: string | null
  body_example: Record<string, unknown> | null
  network: string | null
}

/** The merchant columns a listing/detail read joins in (#3078); null before verification. */
export interface CatalogSubmissionMerchantJoin {
  merchant_id: string | null
  merchant_slug: string | null
  merchant_name: string | null
  merchant_listing_status: 'live' | 'coming_soon' | null
  merchant_is_test_merchant: boolean | null
}

export const GET_CATALOG_SUBMISSION_SQL = `
  SELECT cs.id, cs.hostname, cs.resource_url, cs.status, cs.submitter_ip, cs.verify_token,
         cs.created_at, cs.updated_at, cs.last_verified_at, cs.consecutive_failures,
         cs.failed_at, cs.name, cs.description, cs.entrypoint,
         cs.protocol, cs.probed_url, cs.http_method, cs.body_example, cs.network,
         cs.merchant_id,
         m.slug AS merchant_slug,
         m.name AS merchant_name,
         m.listing_status AS merchant_listing_status,
         m.is_test_merchant AS merchant_is_test_merchant
  FROM catalog_submissions cs
  LEFT JOIN merchants m ON m.id = cs.merchant_id
  WHERE cs.id = $1
  LIMIT 1`

export async function getCatalogSubmission(
  id: string,
  db: Executor = pool,
): Promise<CatalogSubmissionDetail | null> {
  const result = await db.query<CatalogSubmissionDetail>(GET_CATALOG_SUBMISSION_SQL, [id])
  return result.rows[0] ?? null
}

/** Verified, listable rows — the ingestion half of the public catalogue. */
const VERIFIED_LISTING_COLUMNS = `
  cs.id, cs.resource_url, cs.name, cs.description, cs.entrypoint, cs.last_verified_at,
  cs.protocol, cs.probed_url, cs.http_method, cs.body_example, cs.network,
  cs.merchant_id,
  m.slug AS merchant_slug,
  m.name AS merchant_name,
  m.listing_status AS merchant_listing_status,
  m.is_test_merchant AS merchant_is_test_merchant`

/**
 * Chain scope of the ingestion half (#5249). An MCP row carries no network
 * and is listed on every chain, as before. A plain-HTTP row names the one
 * network its merchant is paid on, so it is listed only where a reader's
 * scope includes that network: `$1` is the scope as CAIP-2 strings, or NULL
 * for "every chain".
 */
export const LIST_VERIFIED_CATALOG_SUBMISSIONS_SQL = `
  SELECT ${VERIFIED_LISTING_COLUMNS}
  FROM catalog_submissions cs
  LEFT JOIN merchants m ON m.id = cs.merchant_id
  WHERE cs.status = 'verified_payable'
    AND (cs.protocol <> 'http' OR $1::text[] IS NULL OR cs.network = ANY($1::text[]))
  ORDER BY cs.name ASC NULLS LAST, cs.id ASC`

/** The same scope for one merchant's page; `$2` is the scope. */
export const LIST_VERIFIED_CATALOG_SUBMISSIONS_FOR_MERCHANT_SQL = `
  SELECT ${VERIFIED_LISTING_COLUMNS}
  FROM catalog_submissions cs
  LEFT JOIN merchants m ON m.id = cs.merchant_id
  WHERE cs.status = 'verified_payable' AND cs.merchant_id = $1
    AND (cs.protocol <> 'http' OR $2::text[] IS NULL OR cs.network = ANY($2::text[]))
  ORDER BY cs.name ASC NULLS LAST, cs.id ASC`

/** The reader's chains as the `network` column spells them; `null` = every chain. */
function networksOfScope(chainIds: number[] | null): string[] | null {
  return chainIds === null ? null : chainIds.map((id) => `eip155:${id}`)
}

/**
 * Whether ONE verified row is in a reader's chain scope: the by-id read's
 * form of the clause the two listings carry in SQL. An MCP row always is.
 */
export function submissionInChainScope(
  row: Pick<CatalogSubmissionCallShape, 'protocol' | 'network'>,
  chainIds: number[] | null,
): boolean {
  if (row.protocol !== 'http') return true
  if (chainIds === null) return true
  return row.network !== null && chainIds.some((id) => row.network === `eip155:${id}`)
}

export interface VerifiedCatalogListingRow extends CatalogSubmissionMerchantJoin, CatalogSubmissionCallShape {
  id: string
  resource_url: string
  name: string | null
  description: string | null
  entrypoint: string | null
  last_verified_at: string | null
}

/** A merchant's verified self-submitted offers — the ingestion half of its page (#3078). */
export async function listVerifiedCatalogSubmissionsForMerchant(
  merchantId: string,
  /** The reader's chains (`null` = every chain); scopes plain-HTTP rows only (#5249). */
  chainIds: number[] | null,
  db: Executor = pool,
): Promise<VerifiedCatalogListingRow[]> {
  const result = await db.query<VerifiedCatalogListingRow>(LIST_VERIFIED_CATALOG_SUBMISSIONS_FOR_MERCHANT_SQL, [
    merchantId,
    networksOfScope(chainIds),
  ])
  return result.rows
}

export async function listVerifiedCatalogSubmissions(
  /** The reader's chains (`null` = every chain); scopes plain-HTTP rows only (#5249). */
  chainIds: number[] | null,
  db: Executor = pool,
): Promise<VerifiedCatalogListingRow[]> {
  const result = await db.query<VerifiedCatalogListingRow>(LIST_VERIFIED_CATALOG_SUBMISSIONS_SQL, [
    networksOfScope(chainIds),
  ])
  return result.rows
}
