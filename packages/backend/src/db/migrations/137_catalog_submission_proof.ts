import type { PoolClient } from 'pg'

/**
 * 137 — what a listed row's recurring domain-proof check needs (#5262).
 *
 * Until now a self-submitted row proved its address once, and an address that
 * changed hands kept its listing for as long as it answered with a payable
 * price. The daily visit now checks the proof as well
 * (`modules/catalog/lifecycle.ts`), and needs three facts it did not have:
 *
 *   - `proof_sha256`       — SHA-256, in hex, of the exact line this row was
 *     proven with. The check compares against it, so rotating
 *     `CATALOG_OWNERSHIP_SECRET` does not make a correct proof look wrong. It
 *     is a hash and not the line: the line, read out of a backup, could be
 *     published by whoever holds the address next.
 *   - `proof_confirmed_at` — when the proof was last seen in place. It bounds
 *     how long an unreadable answer is tolerated.
 *   - `proof_lost_at`      — when the proof was first found missing, NULL once
 *     it is seen again. A `failed` row that carries it does not hand its
 *     merchant to the next submission of the same address
 *     (`infra/repositories/merchants.ts`; owner decision, 2026-12-23).
 *
 * ## Additive
 *
 * Three nullable columns, no default, no index, no rewrite. A row from before
 * this migration has NULL in all three: its first check compares against the
 * line the current secret gives, and fills the hash in when it passes.
 *
 * ## Rollback
 *
 * Code from before #5262 ignores the columns, and `down()` drops them.
 *
 * ## Money path
 *
 * `packages/backend/src/db/migrations/**` is on the money-path perimeter, so
 * this migration is owner-reviewed. It stores no amount and no recipient.
 */
export const version = '137_catalog_submission_proof'

export async function up(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE catalog_submissions
      ADD COLUMN IF NOT EXISTS proof_sha256 TEXT
        CHECK (proof_sha256 IS NULL OR proof_sha256 ~ '^[0-9a-f]{64}$'),
      ADD COLUMN IF NOT EXISTS proof_confirmed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS proof_lost_at TIMESTAMPTZ;
  `)
}

/** Structural down (#1139): drops exactly what this migration created. */
export async function down(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE catalog_submissions
      DROP COLUMN IF EXISTS proof_sha256,
      DROP COLUMN IF EXISTS proof_confirmed_at,
      DROP COLUMN IF EXISTS proof_lost_at;
  `)
}
