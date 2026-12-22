#!/usr/bin/env node
// Shrink-only ratchet on hand-rolled amount formatting in the frontend
// (#5195, step 2).
//
// Steps 1a and 1b of #5195 routed the dashboard's token and budget figures
// through the shared formatters (`lib/token-amount.ts`, `lib/budget-figure.ts`,
// `lib/format.ts`): one rounding rule per direction, padded to two decimals,
// `<0.0001` for a non-zero dust amount. A formatter only holds while new code
// calls it, so this freezes the remaining hand-rolled formatting and fails
// when a file gains more.
//
// SCOPE. `.ts`/`.tsx` files under `packages/frontend/src`. Test files are
// excluded by the same predicate `lint-wire-types.mjs` uses (a `.test.ts(x)`
// name, or a `__tests__` directory). `packages/ops` and `packages/ui` are OUT
// of scope: neither went through #5195's formatter migration.
//
// KEYS, counted per file as the number of CODE lines carrying each (a line
// with two `.toFixed(` counts once for that key):
//   formatUnits(            viem's raw decimal string, no rounding or padding
//   .toFixed(               float rounding to a fixed width
//   toLocaleString(         locale grouping, the platform's default rounding
//   Intl.NumberFormat       a hand-built number formatter
//   minimumFractionDigits:  a fraction-digit option KEY — the key at the start
//   maximumFractionDigits:  of a line or after `{`, `,` or `(`, followed by `:`
//                           (optionally quoted). Not counted: a type member
//                           (`minimumFractionDigits?: number`, or `: number`,
//                           `: string` and the other primitive type names), a
//                           property read (`options.maximumFractionDigits`), a
//                           variable of that name (`const …`, a ternary arm).
//
// COMMENT LINES are not scanned, so prose about these calls never counts:
//   - a line whose trimmed text starts with `//`;
//   - every line of a block comment that OPENS a line (`/*`, `/**`, or JSX's
//     `{/*`), through the line that closes it — so each JSDoc ` * ` line. Code
//     after the closing `*/` (and a JSX `}`) on that line IS scanned.
// Not handled, and counted as code: a block comment opened after code on the
// same line (`foo() /* … */`'s following lines), and the text of a trailing
// `// …` comment after code. Neither shape occurs in the scanned tree today.
//
// ESCAPE. A reviewed exception carries
//   // amount-format: <reason of at least 20 characters>
// (or `{/* amount-format: … */}` in JSX) on the offending line or the line
// directly above it. The marker must directly follow its comment opener
// (`//`, `/*` or `/**`, only whitespace between, #5243): text such as
// `'http://x amount-format: …'` is not a marker. The placement is the one
// rule of `lib/lint-escapes.mjs`. The reason says why the site is not
// routed through a formatter (an exact amount the user signs or types, a
// non-money number). A marker whose reason
// is shorter than 20 characters (trimmed) does not escape anything and FAILS
// the run on its own, before the ratchet is consulted, as a malformed marker:
// a label is not a reason.
//
// ENGINE (`lib/ratchet.mjs`, shared with the other gates). A new key in a
// file, or growth of a file's count, fails. A count below the baseline passes
// with a note to tighten. `--update` writes the baseline and refuses to raise
// any count; a missing baseline is initialized only with `--update
// --accept-new`. A scan that reads no files refuses (#3230).
//
// KNOWN LIMIT. These are text patterns. Formatting by string slicing
// (`fraction.slice(0, 2)`, `padEnd`) or by float division (`n / 1e6`) is NOT
// seen, nor is a helper that wraps one of the keys under another name in a
// file the ratchet already baselines. A string literal whose text is an
// opener directly followed by the marker (`'// amount-format: …'`) still
// counts as a marker: the rule narrows the heuristic, it does not parse
// strings. Review is the backstop for those.
//
//   node scripts/lint-amount-format.mjs            # check against the baseline
//   node scripts/lint-amount-format.mjs --update   # tighten after a reduction
//                                                  # (refuses to ratchet upward)
import { readFile, readdir } from 'node:fs/promises'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  newViolations,
  hasShrunk,
  writeBaseline,
  loadBaseline,
  updateRefusals,
  zeroScanEntries,
  ACCEPT_NEW_BASELINE_FLAG,
  firstRunRefusalMessage,
  runGate,
} from './lib/ratchet.mjs'
import { isEscaped } from './lib/lint-escapes.mjs'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const BASELINE_PATH = join(REPO_ROOT, 'packages', 'frontend', 'amount-format-baseline.json')
/** Exported so the self-test reads the same list the gate scans. */
export const SCAN_DIRS = [join(REPO_ROOT, 'packages', 'frontend', 'src')]

/** The marker text; placement is `isEscaped`'s (this line or the one above). */
export const MARKER = 'amount-format:'
export const MIN_REASON_LENGTH = 20

const PRIMITIVE_TYPE = '(?:number|string|boolean|bigint|undefined|null|any|unknown|never)'
const optionKey = (name) =>
  new RegExp(`(?:^|[{,(])\\s*['"]?${name}['"]?\\s*:(?!\\s*${PRIMITIVE_TYPE}\\b)`)

/** Key id (as written to the baseline) → the pattern that finds it on a code line. */
export const KEYS = [
  ['formatUnits(', /\bformatUnits\(/],
  ['.toFixed(', /\.toFixed\(/],
  ['toLocaleString(', /\btoLocaleString\(/],
  ['Intl.NumberFormat', /\bIntl\.NumberFormat\b/],
  ['minimumFractionDigits:', optionKey('minimumFractionDigits')],
  ['maximumFractionDigits:', optionKey('maximumFractionDigits')],
]

/** Same test-file predicate as `lint-wire-types.mjs`'s walker. */
export function isTestFile(relPath) {
  return /\.test\.tsx?$/.test(relPath) || relPath.split(/[\\/]/).includes('__tests__')
}

/**
 * Split a source into the CODE text of each line ('' for a comment line), per
 * the header's definition. Returned array is index-aligned with the lines.
 */
export function codeLines(source) {
  const lines = source.split('\n')
  const out = []
  let inBlock = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (inBlock) {
      const close = line.indexOf('*/')
      if (close === -1) {
        out.push('')
        continue
      }
      inBlock = false
      out.push(line.slice(close + 2).replace(/^\s*\}/, ''))
      continue
    }
    if (trimmed.startsWith('//')) {
      out.push('')
      continue
    }
    if (trimmed.startsWith('/*') || trimmed.startsWith('{/*')) {
      const open = line.indexOf('/*')
      const close = line.indexOf('*/', open + 2)
      if (close === -1) {
        inBlock = true
        out.push('')
        continue
      }
      out.push(line.slice(close + 2).replace(/^\s*\}/, ''))
      continue
    }
    out.push(line)
  }
  return out
}

/**
 * A marker directly after its comment opener: `//`, `/*` or `/**` (JSX's
 * `{/*` included), then only whitespace, then `amount-format:` (#5243).
 */
const MARKER_AFTER_OPENER = /(?:\/\/|\/\*\*?)\s*amount-format:/

/** The reason text of a marker on `line`, or null when the line has none. */
export function markerReason(line) {
  // The opener must come directly before the marker, so text such as
  // `'http://x amount-format: …'` in a string is not a marker (#5243). The
  // reason is read after the first such match, so a fake marker in a string
  // before a real trailing one does not hide it.
  const match = MARKER_AFTER_OPENER.exec(line)
  if (!match) return null
  return line
    .slice(match.index + match[0].length)
    .replace(/\*\/\s*\}?\s*$/, '')
    .trim()
}

/**
 * Scan one file's source. Returns `{ counts, malformed }`: `counts` is
 * `{ key: lines }` for keys present on unescaped code lines; `malformed` is
 * `[{ line, reason }]` (1-based line) for each marker whose reason is too short.
 */
export function scanSource(source) {
  const lines = source.split('\n')
  const code = codeLines(source)
  const malformed = []
  const valid = lines.map((line, i) => {
    const reason = markerReason(line)
    if (reason === null) return false
    if (reason.length < MIN_REASON_LENGTH) {
      malformed.push({ line: i + 1, reason })
      return false
    }
    return true
  })
  // `isEscaped` reads `includes(marker)`; feed it only the lines whose marker
  // is VALID, so a short-reason marker escapes nothing.
  const validMarkerLines = lines.map((_, i) => (valid[i] ? MARKER : ''))
  const counts = {}
  for (let i = 0; i < code.length; i++) {
    if (!code[i]) continue
    if (isEscaped(validMarkerLines, i, MARKER)) continue
    for (const [key, re] of KEYS) {
      if (re.test(code[i])) counts[key] = (counts[key] ?? 0) + 1
    }
  }
  return { counts, malformed }
}

async function* walk(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return // an unreadable dir yields nothing; the census fails the run
  }
  for (const entry of entries) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue
      yield* walk(p)
    } else if (/\.tsx?$/.test(entry.name) && !isTestFile(entry.name)) {
      yield p
    }
  }
}

/** Scan SCAN_DIRS; returns `{ counts, malformed, fileCount, readByDir }`. */
export async function scanAll() {
  const counts = {}
  const malformed = []
  const readByDir = new Map()
  let fileCount = 0
  for (const dir of SCAN_DIRS) {
    let readHere = 0
    for await (const file of walk(dir)) {
      const rel = relative(REPO_ROOT, file).split(sep).join('/')
      const result = scanSource(await readFile(file, 'utf8'))
      if (Object.keys(result.counts).length > 0) counts[rel] = result.counts
      for (const m of result.malformed) malformed.push({ file: rel, ...m })
      readHere += 1
      fileCount += 1
    }
    readByDir.set(dir, readHere)
  }
  return { counts, malformed, fileCount, readByDir }
}

function total(counts) {
  let n = 0
  for (const keys of Object.values(counts)) n += Object.values(keys).reduce((a, b) => a + b, 0)
  return { lines: n, files: Object.keys(counts).length }
}

const REMEDY =
  'Route a displayed amount through the shared formatters instead of formatting\n' +
  'it by hand: lib/token-amount.ts (token amounts), lib/budget-figure.ts (budget\n' +
  'lines), lib/format.ts (fiat). If the site must stay exact (an amount the user\n' +
  'types, signs or reviews) or is not money at all, mark it on the line above:\n' +
  `  // ${MARKER} <why this is not routed through a formatter, at least ${MIN_REASON_LENGTH} chars>\n` +
  `  {/* ${MARKER} <reason> */}   (inside JSX)`

async function main() {
  const { counts, malformed, fileCount, readByDir } = await scanAll()
  const zeroDirs = zeroScanEntries(SCAN_DIRS, readByDir)
  if (zeroDirs.length > 0) {
    console.error(
      `✗ lint-amount-format — ${zeroDirs.length} of ${SCAN_DIRS.length} scan dir(s) matched no source files:`,
    )
    for (const d of zeroDirs) console.error(`  ${relative(REPO_ROOT, d) || d}`)
    console.error(
      '\nThe gate read no files there — a moved or deleted directory is a defect, ' +
        'and the verdict (or --update write) over an empty scan would hide it. Repoint SCAN_DIRS.',
    )
    process.exit(1)
  }
  if (malformed.length > 0) {
    console.error(
      `✗ ${malformed.length} amount-format marker(s) with a reason under ${MIN_REASON_LENGTH} characters — a label is not a reason:`,
    )
    for (const m of malformed) console.error(`  ${m.file}:${m.line}: "${m.reason}"`)
    process.exit(1)
  }
  const { baseline, firstRun } = loadBaseline(BASELINE_PATH)
  const acceptNew = process.argv.includes(ACCEPT_NEW_BASELINE_FLAG)
  const t = total(counts)
  console.log(
    `amount-format gauge: ${t.lines} hand-formatted line-key(s) across ${t.files} file(s), ${fileCount} file(s) read.`,
  )

  if (process.argv.includes('--update')) {
    const violations = updateRefusals(counts, baseline, { firstRun, acceptNew })
    if (violations.length > 0) {
      console.error('✗ --update refuses to RAISE the baseline. Grown:')
      for (const v of violations) console.error(`  ${v.file} [${v.key}]: ${v.allowed} → ${v.count}`)
      if (firstRun) console.error(firstRunRefusalMessage(firstRun))
      console.error(`\n${REMEDY}`)
      process.exit(1)
    }
    writeBaseline(BASELINE_PATH, counts)
    console.log(`✓ baseline written (${BASELINE_PATH}) from ${fileCount} file(s).`)
    return
  }

  const violations = newViolations(counts, baseline)
  if (violations.length > 0) {
    console.error('\n✗ hand-rolled amount formatting grew (shrink-only baseline, #5195):\n')
    for (const v of violations) {
      console.error(`  ${v.file} [${v.key}]: baseline ${v.allowed}, now ${v.count}`)
    }
    console.error(`\n${REMEDY}`)
    console.error(
      '\nIf you legitimately REDUCED counts elsewhere, run:\n' +
        '  node scripts/lint-amount-format.mjs --update',
    )
    process.exit(1)
  }

  if (hasShrunk(counts, baseline)) {
    console.log(
      '  (counts are below the baseline — lock in the progress: node scripts/lint-amount-format.mjs --update)',
    )
  }
  console.log('✓ no new hand-rolled amount formatting.')
}

// True only when this file is the process's entry point (see lint-wire-types,
// #4776: both paths resolved before comparing, or a symlink skips main()).
function isEntryPoint() {
  if (!process.argv[1]) return false
  try {
    const { realpathSync } = process.getBuiltinModule('node:fs')
    const { fileURLToPath } = process.getBuiltinModule('node:url')
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  runGate('lint-amount-format', main)
}
