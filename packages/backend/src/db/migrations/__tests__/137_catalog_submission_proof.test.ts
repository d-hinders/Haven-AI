/**
 * Real-Postgres proof for migration 137 — what the recurring domain-proof
 * check of a listed row needs (#5262). No mocks — #1219's rule.
 *
 * Pins: three nullable columns with no default; a row that predates them reads
 * NULL in all three; the hash column takes a SHA-256 in hex and nothing else,
 * so the proof line itself cannot be stored there; `up()` is idempotent and
 * `down()` drops exactly what `up()` created.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import db from '../../../db.js'
import {
  assertWorkerSchemaAtHead,
  describeDb,
  initDbHarness,
  resetDb,
  withMigrationReverted,
} from '../../../infra/__tests__/helpers/db-harness.js'
import { down, up, version } from '../137_catalog_submission_proof.js'

const NEW_COLUMNS = ['proof_confirmed_at', 'proof_lost_at', 'proof_sha256']

async function seedSubmission(hostname = 'm137.example'): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token)
     VALUES ($1, 'https://m137.example/mcp', 'verified_payable', '127.0.0.1', 'tok') RETURNING id`,
    [hostname],
  )
  return rows[0].id
}

async function columns(): Promise<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>> {
  const { rows } = await db.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
    `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_name = 'catalog_submissions' AND table_schema = current_schema() ORDER BY column_name`,
  )
  return rows
}

describeDb('migration 137: catalog_submissions domain proof (#5262)', () => {
  beforeAll(async () => {
    await initDbHarness()
  })
  afterAll(assertWorkerSchemaAtHead)
  beforeEach(async () => {
    await resetDb()
    await down(db as never)
    await up(db as never)
  })

  it('adds three nullable columns with no default', async () => {
    expect(version).toBe('137_catalog_submission_proof')
    const added = (await columns()).filter((c) => NEW_COLUMNS.includes(c.column_name))
    expect(added.map((c) => [c.column_name, c.data_type, c.is_nullable, c.column_default])).toEqual([
      ['proof_confirmed_at', 'timestamp with time zone', 'YES', null],
      ['proof_lost_at', 'timestamp with time zone', 'YES', null],
      ['proof_sha256', 'text', 'YES', null],
    ])
  })

  it('a row that predates the columns reads NULL in all three', async () => {
    const id = await withMigrationReverted(
      () => down(db as never),
      () => seedSubmission(),
      () => up(db as never),
    )
    const { rows } = await db.query(
      `SELECT proof_sha256, proof_confirmed_at, proof_lost_at FROM catalog_submissions WHERE id = $1`,
      [id],
    )
    expect(rows[0]).toEqual({ proof_sha256: null, proof_confirmed_at: null, proof_lost_at: null })
  })

  it('takes a SHA-256 in hex and refuses anything else, the proof line included', async () => {
    const id = await seedSubmission()
    const set = (value: string) => db.query(`UPDATE catalog_submissions SET proof_sha256 = $2 WHERE id = $1`, [id, value])
    await set('0f'.repeat(32))
    for (const value of ['', '0F'.repeat(32), 'ab', `haven-domain-verification=v1.${id}.${'A'.repeat(43)}`]) {
      await expect(set(value), value).rejects.toThrow(/proof_sha256_check/)
    }
  })

  it('up() is idempotent, and down() drops exactly what up() created', async () => {
    const after = await columns()
    await up(db as never)
    expect(await columns()).toEqual(after)
    await withMigrationReverted(
      () => down(db as never),
      async () => {
        expect(await columns()).toEqual(after.filter((c) => !NEW_COLUMNS.includes(c.column_name)))
      },
      () => up(db as never),
    )
  })
})
