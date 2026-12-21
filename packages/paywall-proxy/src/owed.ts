/**
 * The owed list (#5245): `node dist/index.js owed [--json]`.
 *
 * Lists the payments in `PAYMENTS_DB` that settled and were never delivered,
 * and, apart from them, the payments whose settlement the store does not know:
 *
 * - **Settled, not delivered**: the records in `settled`, `forwarding`,
 *   `failed` and `exhausted`. Each has a transaction hash and no delivery.
 * - **Outcome unknown**: the records in `settling` and `settlement_unknown`.
 *   The store does not know whether these settled.
 *
 * A `delivered` record is never listed.
 *
 * The command only reads. It opens the file itself with `readOnly: true` and
 * never through `openSqliteConsumedPaymentStore`, whose startup takes the
 * exclusive lock, creates the schema and clears every reservation-token hash.
 * It reads `PAYMENTS_DB` from the environment and, for the product names in
 * the text output, `PRODUCTS_FILE` when that is set; it does not run
 * `loadConfig`, makes no network call and writes no file.
 *
 * Two things follow from the read-only open, and the command says each in
 * words instead of printing the driver's message:
 *
 * - **A running proxy holds the store's exclusive lock** (§6: one process per
 *   `PAYMENTS_DB`), so the first read fails with SQLITE_BUSY. The proxy must
 *   be stopped, or `PAYMENTS_DB` must name a copy of the store.
 * - **A store whose last write did not finish** (a proxy killed mid-write
 *   leaves a `-journal` file beside it) cannot be read without first rolling
 *   that write back, which is a write. SQLite answers a read-only connection
 *   `SQLITE_READONLY_ROLLBACK`, and the command stops there and changes
 *   nothing. The proxy's own start rolls it back.
 *
 * The command names the payer only as the address that paid. It does not say
 * where a refund goes, and it cannot know whether a refund was made: a payment
 * stays listed for as long as its record stays undelivered.
 */
import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { formatUsdcAtomic, MAX_FORWARDS_PER_PAYMENT, type ConsumedPaymentState } from '@haven_ai/merchant-payments'
import { USAGE } from './cli.js'
import { FORBIDDEN_TEXT, loadProductsFile } from './products.js'

// Loaded through `require`: the bundler rewrites a bare `node:sqlite` import to `sqlite`, which does not exist.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

/**
 * #5248: the characters the kit refuses in a products file (`FORBIDDEN_TEXT`),
 * as a global expression. Text mode writes each one as a visible escape, so a
 * store edited by hand, or written by something other than the proxy, cannot
 * put a control character on the terminal or start a line of its own.
 */
const ESCAPED_TEXT = new RegExp(FORBIDDEN_TEXT.source, 'g')

/**
 * `text` with every character `FORBIDDEN_TEXT` matches written as `\xNN`
 * (below U+0100) or `\uNNNN`, the form `printable()` in
 * `scripts/docs/issue-method.mjs` uses. Every other character, a backslash
 * included, is printed as it is.
 */
export function escapeText(text: string): string {
  return text.replace(ESCAPED_TEXT, (character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

export type OwedSection = 'settled_not_delivered' | 'outcome_unknown'

/** The section each listed state belongs to. A state that is not a key here (`delivered`) is never listed. */
const SECTION_OF_STATE: Readonly<Partial<Record<ConsumedPaymentState, OwedSection>>> = {
  settled: 'settled_not_delivered',
  forwarding: 'settled_not_delivered',
  failed: 'settled_not_delivered',
  exhausted: 'settled_not_delivered',
  settling: 'outcome_unknown',
  settlement_unknown: 'outcome_unknown',
}

/** One listed payment: the fields `--json` prints, in the order it prints them. */
export interface OwedRow {
  section: OwedSection
  state: ConsumedPaymentState
  key: string
  /** The address that paid. */
  payer: string
  /** The stored amount, in USDC base units. */
  amount: string
  amount_usdc: string
  chain: string
  product_id: string
  /** The path the payment was first presented on; null when the store has none. */
  first_path: string | null
  tx_hash: string | null
  reserved_at: string
  settled_at: string | null
  /** The authorization's `validBefore`, in unix seconds, as stored. */
  valid_before: number
  forwarding_started_at: string | null
  failed_at: string | null
  forwards_used: number
  forwards_left: number
  failure_reason: string | null
  merchant_reference: string
  sale_reported: boolean
}

export class OwedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OwedError'
  }
}

/**
 * #5248: the stored `valid_before` as the driver returned it, for the text
 * output's invalid-time message. A symbol, so `--json` never prints it: the
 * fields `--json` prints are the ones #5245 defined, and its bytes are
 * unchanged.
 */
const STORED_VALID_BEFORE: unique symbol = Symbol('storedValidBefore')

interface OwedRowWithStoredTime extends OwedRow {
  [STORED_VALID_BEFORE]?: string
}

/**
 * The columns the list reads. `reservation_token_hash` and
 * `authorization_digest` are not among them, so neither can be printed.
 */
const REQUIRED_COLUMNS = [
  'key',
  'state',
  'product_id',
  'chain',
  'payer',
  'amount',
  'valid_before',
  'reserved_at',
  'merchant_reference',
  'tx_hash',
  'settled_at',
  'forwarding_started_at',
  'forward_count',
  'failed_at',
  'failure_reason',
  'sale_reported',
] as const

/** Columns added to `payments` after the first schema (#5197): read when the store has them, null when it does not. */
const OPTIONAL_COLUMNS = ['first_path'] as const

interface StoredRow {
  key: string
  state: ConsumedPaymentState
  product_id: string
  chain: string
  payer: string
  amount: string
  valid_before: number
  reserved_at: string
  merchant_reference: string
  tx_hash: string | null
  settled_at: string | null
  forwarding_started_at: string | null
  forward_count: number
  failed_at: string | null
  failure_reason: string | null
  sale_reported: number
  first_path: string | null
}

/** `check.ts`'s busy rule, kept here because this command must not open the store with the proxy's opener. */
function isBusy(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { errcode?: number }).errcode
  return code === 5 || code === 6 || /database is locked|SQLITE_BUSY/i.test(err.message)
}

/** SQLite's `SQLITE_CANTOPEN`: the file could not be opened. */
const SQLITE_CANTOPEN = 14
/** SQLite's `SQLITE_NOTADB`: the file is not a database. */
const SQLITE_NOTADB = 26
/** SQLite's `SQLITE_READONLY_ROLLBACK`: a hot journal needs a rollback this read-only connection cannot make. */
const SQLITE_READONLY_ROLLBACK = 776

const errcodeOf = (err: unknown): number | undefined =>
  err instanceof Error ? (err as { errcode?: number }).errcode : undefined

const LOCKED_MESSAGE =
  'PAYMENTS_DB is in use by a running proxy, so it cannot be read. ' +
  'Stop the proxy, or set PAYMENTS_DB to a copy of the store, then run the command again.'

const UNFINISHED_WRITE_MESSAGE =
  'PAYMENTS_DB has an unfinished write: the proxy was stopped in the middle of one, and this command does not change the store. ' +
  'Start the proxy and stop it once: that completes it (the half-written change is rolled back). Then run the command again. ' +
  'If PAYMENTS_DB is a copy, copy the store again with the proxy stopped.'

const notAStore = (path: string, why: string): OwedError =>
  new OwedError(`The file at PAYMENTS_DB (${path}) is not a payment store: ${why}.`)

function toRow(stored: StoredRow, section: OwedSection): OwedRow {
  const forwardsUsed = Number(stored.forward_count)
  const row: OwedRowWithStoredTime = {
    section,
    state: stored.state,
    key: stored.key,
    payer: stored.payer,
    amount: stored.amount,
    amount_usdc: formatUsdcAtomic(BigInt(stored.amount)),
    chain: stored.chain,
    product_id: stored.product_id,
    first_path: stored.first_path,
    tx_hash: stored.tx_hash,
    reserved_at: stored.reserved_at,
    settled_at: stored.settled_at,
    valid_before: Number(stored.valid_before),
    forwarding_started_at: stored.forwarding_started_at,
    failed_at: stored.failed_at,
    forwards_used: forwardsUsed,
    // Computed from the count, never read from `state`: a `failed` record at
    // the cap has no retry left although the store has not yet marked it `exhausted`.
    forwards_left: Math.max(0, MAX_FORWARDS_PER_PAYMENT - forwardsUsed),
    failure_reason: stored.failure_reason,
    merchant_reference: stored.merchant_reference,
    sale_reported: Number(stored.sale_reported) === 1,
  }
  // #5248: `Number('not-a-number')` is NaN, and the text output has to name the
  // value the store holds, not `NaN`. A symbol key, so `--json` does not print it.
  row[STORED_VALID_BEFORE] = String(stored.valid_before)
  return row
}

/** Oldest first by `settled_at` (by `reserved_at` in the unknown section), ties by `key`. */
function compareRows(a: OwedRow, b: OwedRow): number {
  const at = (row: OwedRow): string => (row.section === 'settled_not_delivered' ? (row.settled_at ?? '') : row.reserved_at)
  const left = at(a)
  const right = at(b)
  if (left !== right) return left < right ? -1 : 1
  if (a.key === b.key) return 0
  return a.key < b.key ? -1 : 1
}

/**
 * Read the listed payments from the store at `path`: the settled section
 * first, then the unknown one, each in its order. Opens the file read-only,
 * reads every row before it returns, and writes nothing. Throws `OwedError`
 * with the message to print when the file is missing, is not a store, is
 * locked by a running proxy or has an unfinished write.
 */
export function readOwedPayments(path: string): OwedRow[] {
  // A read-only open of a missing file fails on its own; this check is what
  // lets the message name the path as missing instead of as unopenable.
  if (!existsSync(path)) {
    throw new OwedError(`PAYMENTS_DB names ${path}, and there is no file there. Nothing was created.`)
  }
  // #5248: a directory is not a store, and the driver's answer for one differs
  // by platform (on macOS, `disk I/O error`). Checked here, before the open, so
  // the message says what is wrong instead of naming an error class.
  if (statSync(path).isDirectory()) {
    throw new OwedError(
      `PAYMENTS_DB names ${path}, and that is a directory, not a payment store file. Nothing was created.`,
    )
  }
  let db: InstanceType<typeof DatabaseSync> | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    // The first read. A running proxy's exclusive lock, and an unfinished
    // write, both answer here and not on the open above.
    const present = new Set(
      (db.prepare('PRAGMA table_info(payments)').all() as Array<{ name: string }>).map((column) => column.name),
    )
    if (present.size === 0) throw notAStore(path, 'it has no payments table')
    const missing = REQUIRED_COLUMNS.filter((column) => !present.has(column))
    if (missing.length > 0) throw notAStore(path, `its payments table has no ${missing.join(', ')} column`)
    const columns = [
      ...REQUIRED_COLUMNS,
      ...OPTIONAL_COLUMNS.map((column) => (present.has(column) ? column : `NULL AS ${column}`)),
    ]
    const states = Object.keys(SECTION_OF_STATE)
    const stored = db
      .prepare(`SELECT ${columns.join(', ')} FROM payments WHERE state IN (${states.map(() => '?').join(', ')})`)
      .all(...states) as unknown as StoredRow[]
    const rows = stored.map((row) => toRow(row, SECTION_OF_STATE[row.state]!))
    return [
      ...rows.filter((row) => row.section === 'settled_not_delivered').sort(compareRows),
      ...rows.filter((row) => row.section === 'outcome_unknown').sort(compareRows),
    ]
  } catch (err) {
    if (err instanceof OwedError) throw err
    if (isBusy(err)) throw new OwedError(LOCKED_MESSAGE)
    const errcode = errcodeOf(err)
    if (errcode === SQLITE_READONLY_ROLLBACK) throw new OwedError(UNFINISHED_WRITE_MESSAGE)
    if (errcode === SQLITE_NOTADB) throw notAStore(path, 'it is not a SQLite database')
    if (errcode === SQLITE_CANTOPEN) {
      throw new OwedError(`The file at PAYMENTS_DB (${path}) could not be opened for reading. Nothing was created.`)
    }
    throw err
  } finally {
    try {
      db?.close()
    } catch {
      // already unusable
    }
  }
}

export const RETRY_LEFT_LABEL = 'buyer can still retry'
export const NO_RETRY_LABEL = 'no retry left'
export const FORWARDING_LABEL =
  'forward did not finish: your API may have received and completed this call; check it before refunding'

/** What a settled row's retry state is, in words. A `forwarding` row has its own label. */
export function retryLabel(row: OwedRow): string {
  if (row.state === 'forwarding') return FORWARDING_LABEL
  return row.forwards_left > 0 ? RETRY_LEFT_LABEL : NO_RETRY_LABEL
}

/** The USDC total of the rows, per chain, chains in name order. */
function totalsByChain(rows: readonly OwedRow[]): string {
  const totals = new Map<string, bigint>()
  for (const row of rows) totals.set(row.chain, (totals.get(row.chain) ?? 0n) + BigInt(row.amount))
  return [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([chain, total]) => `${formatUsdcAtomic(total)} USDC on ${escapeText(chain)}`)
    .join(', ')
}

const count = (n: number): string => `${n} ${n === 1 ? 'payment' : 'payments'}`

export const NOTHING_OWED_LINE =
  'No payment is owed: the store has no payment that settled without a delivery, and none whose outcome is unknown.'

/**
 * The text output, one string per line. `productNames` maps a product id to
 * its name, for the products that have one; a product that is not in it is
 * shown by id only.
 *
 * #5248: every string that comes from the store or from `PRODUCTS_FILE` is
 * escaped before it is put on a line, so a store edited by hand cannot put a
 * control character on the terminal or start a line of its own. `--json` is
 * not escaped: it is the machine-readable form, and its bytes are the stored
 * bytes.
 */
export function formatOwedText(rows: readonly OwedRow[], productNames: ReadonlyMap<string, string> = new Map()): string[] {
  if (rows.length === 0) return [NOTHING_OWED_LINE]
  const settled = rows.filter((row) => row.section === 'settled_not_delivered')
  const unknown = rows.filter((row) => row.section === 'outcome_unknown')
  const lines: string[] = []
  const field = (label: string, value: string): void => {
    lines.push(`   ${`${label}:`.padEnd(22)}${value}`)
  }
  const product = (row: OwedRow): string => {
    const name = productNames.get(row.product_id)
    return escapeText(name === undefined ? row.product_id : `${row.product_id} (${name})`)
  }
  /** A stored string, or the words for a store that has none. */
  const stored = (value: string | null, absent: string): string => (value === null ? absent : escapeText(value))
  /**
   * #5248: a stored `valid_before` that is not a valid time is listed in words
   * instead of crashing the formatter. `new Date(valid_before * 1000)` is
   * invalid for a value that is not a number and for a whole number too large
   * for a date, so both are included.
   */
  const validBefore = (row: OwedRow): string => {
    const at = new Date(row.valid_before * 1000)
    if (Number.isNaN(at.getTime())) {
      const asStored = (row as OwedRowWithStoredTime)[STORED_VALID_BEFORE] ?? String(row.valid_before)
      return `not a valid time (stored: ${escapeText(asStored)})`
    }
    return at.toISOString()
  }

  lines.push(`Settled, not delivered: ${count(settled.length)}`)
  settled.forEach((row, index) => {
    lines.push('')
    lines.push(
      `${index + 1}. ${row.amount_usdc} USDC on ${escapeText(row.chain)}, settled ${stored(row.settled_at, 'at a time the store did not record')}`,
    )
    field('state', `${escapeText(row.state)} (${retryLabel(row)})`)
    field('forwards', `${row.forwards_used} of ${MAX_FORWARDS_PER_PAYMENT} used, ${row.forwards_left} left`)
    field('address that paid', escapeText(row.payer))
    field('product', product(row))
    field('path', stored(row.first_path, 'not recorded'))
    field('transaction', stored(row.tx_hash, 'not recorded'))
    field('key', escapeText(row.key))
    field('merchant reference', escapeText(row.merchant_reference))
    field('reserved', escapeText(row.reserved_at))
    field('valid until', validBefore(row))
    if (row.forwarding_started_at !== null) field('last forward started', escapeText(row.forwarding_started_at))
    if (row.failure_reason !== null || row.failed_at !== null) {
      // A `forwarding` row's failure is the attempt before the one that did not finish.
      field(
        row.state === 'forwarding' ? 'earlier failure' : 'last failure',
        `${stored(row.failure_reason, 'no reason recorded')}${row.failed_at !== null ? ` at ${escapeText(row.failed_at)}` : ''}`,
      )
    }
    field('sale reported', row.sale_reported ? 'yes' : 'no')
  })

  if (unknown.length > 0) {
    lines.push('')
    lines.push(`Outcome unknown: ${count(unknown.length)} (the store does not know whether ${unknown.length === 1 ? 'it' : 'they'} settled)`)
    unknown.forEach((row, index) => {
      lines.push('')
      lines.push(`${index + 1}. ${row.amount_usdc} USDC on ${escapeText(row.chain)}, reserved ${escapeText(row.reserved_at)}`)
      field('state', escapeText(row.state))
      field('expires', validBefore(row))
      field('address that paid', escapeText(row.payer))
      field('product', product(row))
      field('path', stored(row.first_path, 'not recorded'))
      field('key', escapeText(row.key))
      field('merchant reference', escapeText(row.merchant_reference))
    })
  }

  lines.push('')
  lines.push(
    settled.length === 0
      ? 'Settled, not delivered: 0 payments.'
      : `Settled, not delivered: ${count(settled.length)}, ${totalsByChain(settled)}.` +
          (unknown.length > 0 ? ' The outcome-unknown payments are not in this total.' : ''),
  )
  return lines
}

/** The `--json` output: one JSON object per listed payment, one per line. */
export function formatOwedJson(rows: readonly OwedRow[]): string[] {
  return rows.map((row) => JSON.stringify(row))
}

export interface OwedDeps {
  /** Standard output, one line per call. Default: `console.log`. */
  print?: (line: string) => void
  /** Standard error, one line per call. Default: `console.error`. */
  printError?: (line: string) => void
}

/**
 * The product names for the text output, from `PRODUCTS_FILE`. The file is
 * optional here: unset, there are no names; set and not loadable, there are no
 * names and one line on standard error says so. It never fails the list.
 */
function loadProductNames(path: string | undefined, printError: (line: string) => void): Map<string, string> {
  const names = new Map<string, string>()
  if (path === undefined || path.trim() === '') return names
  try {
    for (const product of loadProductsFile(path)) {
      if (product.name !== undefined) names.set(product.id, product.name)
    }
  } catch {
    printError('PRODUCTS_FILE could not be loaded, so products are listed by id only.')
  }
  return names
}

/**
 * `node dist/index.js owed [--json]`. Prints the list and returns the process
 * exit code: 0 when the store was read (an empty list included), 1 when it
 * could not be, 2 for an argument the command does not take.
 */
export async function runOwedCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  deps: OwedDeps = {},
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const printError = deps.printError ?? ((line: string) => console.error(line))
  // #5248: `owed --help`, as the only argument, writes `USAGE` byte for byte
  // what `haven-paywall-proxy --help` writes, and exits 0 before `PAYMENTS_DB`
  // is read. `print` adds one newline per line, so the trailing one is dropped
  // here and comes back from the last line.
  if (args.length === 1 && args[0] === '--help') {
    const usage = USAGE.endsWith('\n') ? USAGE.slice(0, -1) : USAGE
    for (const line of usage.split('\n')) print(line)
    return 0
  }
  const json = args.length === 1 && args[0] === '--json'
  if (args.length > 0 && !json) {
    printError('owed takes no arguments, or --json.')
    return 2
  }
  const path = env.PAYMENTS_DB
  if (path === undefined || path.trim() === '') {
    printError('PAYMENTS_DB is not set: set it to the payment store file to read, or to a copy of it.')
    return 1
  }
  let lines: string[]
  try {
    const rows = readOwedPayments(path)
    // The names are for the text output only; `--json` prints the stored fields and reads no products file.
    // #5248: the text formatting is inside this `try` too, so an error nobody
    // foresaw there prints the one line below instead of a stack trace.
    lines = json ? formatOwedJson(rows) : formatOwedText(rows, loadProductNames(env.PRODUCTS_FILE, printError))
  } catch (err) {
    // The class only for anything unforeseen: a driver message is not ours to print.
    printError(
      err instanceof OwedError
        ? err.message
        : `The payment store could not be read (${err instanceof Error && err.name ? err.name : 'UnknownError'}).`,
    )
    return 1
  }
  for (const line of lines) print(line)
  return 0
}
