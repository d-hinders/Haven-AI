/**
 * Real-Postgres proof for migration 136 — the call shape of a plain-HTTP
 * self-submitted listing (#5249). No mocks — #1219's rule.
 *
 * Pins:
 *   - the five columns exist with the types and nullability the migration
 *     states, and `protocol` defaults to `'mcp'`;
 *   - a row written without them (every writer before 136, and a row that
 *     predates the columns) reads `protocol = 'mcp'` with the other four NULL;
 *   - the CHECKs keep the vocabulary closed: a protocol other than
 *     `mcp`/`http`, a method other than `GET`/`POST`, and an `http` row with
 *     no URL, method or network are refused;
 *   - `up()` is idempotent and `down()` drops exactly what `up()` created;
 *   - the table has no price, amount, asset or recipient column: a
 *     self-submitted row cannot store one.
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
import { down, up, version } from '../136_catalog_submissions_http.js'

const NEW_COLUMNS = ['body_example', 'http_method', 'network', 'probed_url', 'protocol']

let seq = 0

/** A pre-136 style insert: names none of the new columns. */
async function seedSubmission(status = 'verified_payable'): Promise<string> {
  seq += 1
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO catalog_submissions (hostname, resource_url, status, submitter_ip, verify_token)
     VALUES ($1, $2, $3, '127.0.0.1', 'tok')
     RETURNING id`,
    [`m136-${seq}.example`, `https://m136-${seq}.example/mcp`, status],
  )
  return rows[0].id
}

async function columns(): Promise<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>> {
  const { rows } = await db.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
    `SELECT column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_name = 'catalog_submissions' AND table_schema = current_schema()
     ORDER BY column_name`,
  )
  return rows
}

async function checkConstraints(): Promise<string[]> {
  const { rows } = await db.query<{ conname: string }>(
    `SELECT c.conname
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE t.relname = 'catalog_submissions' AND n.nspname = current_schema() AND c.contype = 'c'
     ORDER BY c.conname`,
  )
  return rows.map((r) => r.conname)
}

describeDb('migration 136: catalog_submissions call shape (#5249)', () => {
  beforeAll(async () => {
    await initDbHarness()
  })

  // This file hand-drives up()/down(); fail here rather than letting the next
  // file on this worker inherit an off-head schema (#2616).
  afterAll(assertWorkerSchemaAtHead)

  // Every test reads the columns as THIS file's up() builds them, not as the
  // harness built the worker schema at init.
  beforeEach(async () => {
    await resetDb()
    await down(db as never)
    await up(db as never)
  })

  it('declares the migration version', () => {
    expect(version).toBe('136_catalog_submissions_http')
  })

  it('adds five columns: a defaulted NOT NULL protocol and four nullable ones', async () => {
    const added = (await columns()).filter((c) => NEW_COLUMNS.includes(c.column_name))
    expect(added.map((c) => [c.column_name, c.data_type, c.is_nullable])).toEqual([
      ['body_example', 'jsonb', 'YES'],
      ['http_method', 'text', 'YES'],
      ['network', 'text', 'YES'],
      ['probed_url', 'text', 'YES'],
      ['protocol', 'text', 'NO'],
    ])
    expect(added.find((c) => c.column_name === 'protocol')!.column_default).toContain("'mcp'")
    for (const name of ['body_example', 'http_method', 'network', 'probed_url']) {
      expect(added.find((c) => c.column_name === name)!.column_default, name).toBeNull()
    }
  })

  it('a row written without the columns reads as an MCP row with no call shape', async () => {
    const id = await seedSubmission()
    const { rows } = await db.query(
      `SELECT protocol, probed_url, http_method, body_example, network FROM catalog_submissions WHERE id = $1`,
      [id],
    )
    expect(rows[0]).toEqual({ protocol: 'mcp', probed_url: null, http_method: null, body_example: null, network: null })
  })

  it('a row that PREDATES the columns reads the same after up()', async () => {
    const id = await withMigrationReverted(
      () => down(db as never),
      async () => {
        expect((await columns()).filter((c) => NEW_COLUMNS.includes(c.column_name))).toEqual([])
        return seedSubmission()
      },
      () => up(db as never),
    )
    const { rows } = await db.query(
      `SELECT protocol, probed_url, http_method, body_example, network FROM catalog_submissions WHERE id = $1`,
      [id],
    )
    expect(rows[0]).toEqual({ protocol: 'mcp', probed_url: null, http_method: null, body_example: null, network: null })
  })

  it('accepts a complete http row, with and without a body', async () => {
    const id = await seedSubmission()
    await db.query(
      `UPDATE catalog_submissions
       SET protocol = 'http', probed_url = 'https://m.example/p', http_method = 'POST',
           body_example = '{"a":1}'::jsonb, network = 'eip155:84532'
       WHERE id = $1`,
      [id],
    )
    const other = await seedSubmission()
    await db.query(
      `UPDATE catalog_submissions
       SET protocol = 'http', probed_url = 'https://m.example/q', http_method = 'GET', network = 'eip155:84532'
       WHERE id = $1`,
      [other],
    )
    const { rows } = await db.query<{ body_example: unknown }>(
      `SELECT body_example FROM catalog_submissions WHERE id = ANY($1::uuid[]) ORDER BY http_method DESC`,
      [[id, other]],
    )
    expect(rows.map((r) => r.body_example)).toEqual([{ a: 1 }, null])
  })

  it('refuses a protocol outside mcp/http and a method outside GET/POST', async () => {
    const id = await seedSubmission()
    await expect(db.query(`UPDATE catalog_submissions SET protocol = 'grpc' WHERE id = $1`, [id])).rejects.toThrow(
      /catalog_submissions_protocol_check/,
    )
    for (const method of ['DELETE', 'PUT', 'get']) {
      await expect(
        db.query(`UPDATE catalog_submissions SET http_method = $2 WHERE id = $1`, [id, method]),
        method,
      ).rejects.toThrow(/catalog_submissions_http_method_check/)
    }
  })

  it('refuses an http row that lacks its URL, its method or its network', async () => {
    const id = await seedSubmission()
    const complete = { probed_url: 'https://m.example/p', http_method: 'GET', network: 'eip155:84532' }
    for (const missing of Object.keys(complete) as Array<keyof typeof complete>) {
      const values = { ...complete, [missing]: null }
      await expect(
        db.query(
          `UPDATE catalog_submissions SET protocol = 'http', probed_url = $2, http_method = $3, network = $4 WHERE id = $1`,
          [id, values.probed_url, values.http_method, values.network],
        ),
        missing,
      ).rejects.toThrow(/catalog_submissions_http_shape_check/)
    }
    // An MCP row needs none of them.
    await db.query(`UPDATE catalog_submissions SET protocol = 'mcp' WHERE id = $1`, [id])
  })

  it('up() is idempotent: a second run changes nothing', async () => {
    const before = { columns: await columns(), checks: await checkConstraints() }
    await up(db as never)
    await up(db as never)
    expect({ columns: await columns(), checks: await checkConstraints() }).toEqual(before)
    expect(before.checks).toEqual(
      expect.arrayContaining([
        'catalog_submissions_http_method_check',
        'catalog_submissions_http_shape_check',
        'catalog_submissions_protocol_check',
      ]),
    )
  })

  it('down() drops exactly the five columns and the three CHECKs; up() restores them', async () => {
    const before = { columns: await columns(), checks: await checkConstraints() }
    await withMigrationReverted(
      () => down(db as never),
      async () => {
        const reverted = await columns()
        expect(reverted.map((c) => c.column_name)).toEqual(
          before.columns.map((c) => c.column_name).filter((name) => !NEW_COLUMNS.includes(name)),
        )
        expect(await checkConstraints()).toEqual(
          before.checks.filter((name) => !/_(protocol|http_method|http_shape)_check$/.test(name)),
        )
        // down() twice is harmless.
        await down(db as never)
      },
      () => up(db as never),
    )
    expect({ columns: await columns(), checks: await checkConstraints() }).toEqual(before)
  })

  it('the table has no column that could hold a price or a recipient', async () => {
    const names = (await columns()).map((c) => c.column_name)
    expect(names.filter((name) => /price|amount|asset|pay_?to|recipient/i.test(name))).toEqual([])
  })
})
