import type { PoolClient } from 'pg'

/**
 * 136 — the call shape of a plain-HTTP self-submitted listing (#5249, second
 * slice of epic #4887).
 *
 * Until now a verified `catalog_submissions` row could only be an MCP
 * endpoint: the probe walked `initialize → tools/list → tools/call`, and the
 * row held the pointer metadata of that walk (`name`, `description`,
 * `entrypoint`, migration 068). A plain-HTTP x402 merchant (a merchant kit
 * proxy) answers that `initialize` with a non-200, so it could never be
 * listed. #5249 adds a second, HTTP verification path
 * (`modules/catalog/http-probe.ts`), and a row verified by it needs to say
 * how it is called and on which network:
 *
 *   - `protocol`     — `'mcp'` (the default, and what every existing row is)
 *     or `'http'`. Which of the two probes last verified the row.
 *   - `probed_url`   — the product URL the HTTP probe sent its one unpaid
 *     request to: `https://<hostname>` plus the product route's path.
 *     `resource_url` stays as submitted; a re-probe starts from it.
 *   - `http_method`  — `'GET'` or `'POST'`, the only two the probe sends.
 *   - `body_example` — the product's own `input_example` (a JSON object), the
 *     body the probe sent on a POST. NULL on a GET.
 *   - `network`      — the CAIP-2 network the merchant's document names and
 *     its 402 confirmed. The catalogue reads scope an HTTP row by it.
 *
 * ## What is deliberately NOT here
 *
 * No price, no asset, no `pay_to`. A self-submitted row is a pointer and a
 * claim of what Haven observed; the price and the recipient are the
 * merchant's own 402 at purchase time. `merchant_catalogue_sources`,
 * `merchant_products` and `merchant_catalog.pay_to` (the pin behind
 * merchant-locked budgets) are untouched, and nothing reads a recipient from
 * this table.
 *
 * ## Additive
 *
 * Four nullable columns and one defaulted one, plus CHECKs that only an
 * `'http'` row can trip: every existing row reads `protocol = 'mcp'` with the
 * four other columns NULL, which is exactly how it is served today. The
 * table-level CHECK is added behind a guard so `up()` is idempotent.
 *
 * ## Rollback
 *
 * Code from before #5249 ignores `protocol`, so it would serve a verified
 * `'http'` row as an MCP one on every chain, and `down()` keeps the rows. Delist
 * them first: the statement is in `docs/operations/catalog-ingestion.md`,
 * *Rolling back*.
 *
 * ## Money path
 *
 * `packages/backend/src/db/migrations/**` is on the money-path perimeter, so
 * this migration is owner-reviewed. It stores no amount and no recipient, and
 * nothing in the payment, delegation or budget path reads these columns.
 *
 * ## Numbering
 *
 * 135 (`agent_checkout_details_sharing`) is the latest on `dev`. The open,
 * unmerged PR #5122 also carries a `136_…` file under a different name; the
 * registry keys on the full version string, so the two do not collide, and
 * whichever merges second renumbers if the maintainers prefer.
 */
export const version = '136_catalog_submissions_http'

export async function up(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE catalog_submissions
      ADD COLUMN IF NOT EXISTS protocol TEXT NOT NULL DEFAULT 'mcp'
        CHECK (protocol IN ('mcp', 'http')),
      ADD COLUMN IF NOT EXISTS probed_url TEXT,
      ADD COLUMN IF NOT EXISTS http_method TEXT
        CHECK (http_method IS NULL OR http_method IN ('GET', 'POST')),
      ADD COLUMN IF NOT EXISTS body_example JSONB,
      ADD COLUMN IF NOT EXISTS network TEXT;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'catalog_submissions_http_shape_check'
          AND conrelid = 'catalog_submissions'::regclass
      ) THEN
        ALTER TABLE catalog_submissions
          ADD CONSTRAINT catalog_submissions_http_shape_check
          CHECK (
            protocol <> 'http'
            OR (probed_url IS NOT NULL AND http_method IS NOT NULL AND network IS NOT NULL)
          );
      END IF;
    END
    $$;
  `)
}

/**
 * Structural down (#1139): drops exactly what this migration created. The two
 * column CHECKs go with their columns; the table-level one is dropped first.
 */
export async function down(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE catalog_submissions
      DROP CONSTRAINT IF EXISTS catalog_submissions_http_shape_check;

    ALTER TABLE catalog_submissions
      DROP COLUMN IF EXISTS protocol,
      DROP COLUMN IF EXISTS probed_url,
      DROP COLUMN IF EXISTS http_method,
      DROP COLUMN IF EXISTS body_example,
      DROP COLUMN IF EXISTS network;
  `)
}
