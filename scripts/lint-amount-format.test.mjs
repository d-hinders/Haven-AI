// Guards for the amount-format ratchet (#5195, step 2).
//
// Both halves: what the gate must catch, and what it must leave alone. The
// ratchet's three verdicts (growth fails, a shrink passes with the tighten
// note, `--update` refuses to raise) are driven through the real script as a
// process against a fixture tree, because they live in `main()`.
// Run with: node --test scripts/lint-amount-format.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  scanSource,
  codeLines,
  isTestFile,
  scanAll,
  KEYS,
  BASELINE_PATH,
  SCAN_DIRS,
} from './lint-amount-format.mjs'
import { runGuard } from './test-support/guard-cli.mjs'

const REASON = 'an exact amount the owner signs, never rounded'
const counts = (src) => scanSource(src).counts

// — the keys —
test('counts every key, each on its own code line', () => {
  const src = [
    'const a = formatUnits(x, 6)',
    'const b = n.toFixed(2)',
    'const c = n.toLocaleString()',
    'const d = new Intl.NumberFormat("en-US")',
    'const e = { minimumFractionDigits: 2 }',
    'const f = { maximumFractionDigits: 4 }',
  ].join('\n')
  assert.deepEqual(counts(src), {
    'formatUnits(': 1,
    '.toFixed(': 1,
    'toLocaleString(': 1,
    'Intl.NumberFormat': 1,
    'minimumFractionDigits:': 1,
    'maximumFractionDigits:': 1,
  })
  // Every key in KEYS is exercised above; a key added without a case here
  // would make this fail rather than go untested.
  assert.equal(Object.keys(counts(src)).length, KEYS.length)
})

test('counts lines, not occurrences: two of one key on a line count once', () => {
  assert.deepEqual(counts('const p = `${x.toFixed(2)} ${y.toFixed(2)}`'), { '.toFixed(': 1 })
  assert.deepEqual(counts('a.toFixed(2)\nb.toFixed(2)'), { '.toFixed(': 2 })
})

test('an option key counts at line start, after `{`, `,` or `(`, and quoted', () => {
  assert.deepEqual(counts('  minimumFractionDigits: digits,'), { 'minimumFractionDigits:': 1 })
  assert.deepEqual(counts('f(n, {minimumFractionDigits: 2, maximumFractionDigits: 2})'), {
    'minimumFractionDigits:': 1,
    'maximumFractionDigits:': 1,
  })
  assert.deepEqual(counts("x({ 'maximumFractionDigits': 2 })"), { 'maximumFractionDigits:': 1 })
  // Directly after `(`, with no brace between (a call written across lines).
  assert.deepEqual(counts('fmt(minimumFractionDigits: 2)'), { 'minimumFractionDigits:': 1 })
})

test('a marker is a comment: the marker text inside a string escapes nothing', () => {
  const reason = 'a reason that is long enough to count'
  assert.deepEqual(counts(`const s = 'amount-format: ${reason}'\nb.toFixed(2)`), { '.toFixed(': 1 })
})

test('#5243: a marker must directly follow its comment opener', () => {
  const reason = 'a reason that is long enough to count'
  // A URL in a string, or in a comment, before the marker text: not a marker.
  assert.deepEqual(counts(`const u = 'http://x amount-format: ${reason}'\nb.toFixed(2)`), { '.toFixed(': 1 })
  assert.deepEqual(counts(`// see http://x amount-format: ${reason}\nb.toFixed(2)`), { '.toFixed(': 1 })
  // A JSDoc continuation line is not an opener.
  assert.deepEqual(counts(`/**\n * amount-format: ${reason}\n */\nb.toFixed(2)`), { '.toFixed(': 1 })
  // The same string with a short reason is no longer a malformed marker.
  assert.deepEqual(scanSource(`const u = 'http://x amount-format: short'\nb.toFixed(2)`).malformed, [])
  // The accepted forms still escape the next line.
  for (const marker of [
    `// amount-format: ${reason}`,
    `//amount-format: ${reason}`,
    `/* amount-format: ${reason} */`,
    `/** amount-format: ${reason} */`,
    `{/* amount-format: ${reason} */}`,
  ]) {
    assert.deepEqual(counts(`${marker}\nb.toFixed(2)`), {}, marker)
  }
  // A trailing marker after code escapes its own line and the next.
  assert.deepEqual(counts(`a.toFixed(2) // amount-format: ${reason}\nb.toFixed(2)`), {})
  // A fake marker in a string before a real trailing one does not hide it.
  assert.deepEqual(counts(`f('amount-format: x').toFixed(2) // amount-format: ${reason}`), {})
  // The reason is read after the FIRST opener-plus-marker match, never after
  // the first bare marker text: a long fake reason in a string must not lend
  // its length to a short real marker, which is still malformed.
  const shortReal = scanSource(`f('amount-format: a long fake reason inside a string').toFixed(2) // amount-format: short`)
  assert.deepEqual(shortReal.malformed, [{ line: 1, reason: 'short' }])
  assert.deepEqual(shortReal.counts, { '.toFixed(': 1 })
})

test('an option key is NOT counted as a type member, a property read or a variable', () => {
  // Type declarations: optional, and required with a primitive type.
  assert.deepEqual(counts('interface O {\n  minimumFractionDigits?: number\n  maximumFractionDigits: number\n}'), {})
  // A property read, including inside a ternary whose `:` follows it.
  assert.deepEqual(counts('const m = options.maximumFractionDigits ?? 2'), {})
  assert.deepEqual(counts('const m = ok ? options.maximumFractionDigits : 2'), {})
  // A variable of that name: its declaration and a bare ternary arm.
  assert.deepEqual(counts('const minimumFractionDigits: number = 2'), {})
  assert.deepEqual(counts('const m = ok ? maximumFractionDigits : 2'), {})
  // A look-alike identifier.
  assert.deepEqual(counts('const x = { maxFractionDigits: 2, minFractionDigits: 0 }'), {})
})

// — comment lines —
test('comment lines are not counted: //, a block comment, JSDoc and a JSX comment', () => {
  const src = [
    '// formatUnits(x) is what this replaced',
    '/* n.toFixed(2) on one line */',
    '/**',
    ' * Twelve sites rendered `toLocaleString()` with no locale.',
    ' * new Intl.NumberFormat(…)',
    ' */',
    '{/* the same `formatUnits(atomic)` read',
    '    the review step shows */}',
  ].join('\n')
  assert.deepEqual(counts(src), {})
})

test('code after a block comment closes on the same line IS counted', () => {
  assert.deepEqual(counts('/* note */ const a = n.toFixed(2)'), { '.toFixed(': 1 })
  assert.deepEqual(counts('{/* note */}{n.toFixed(2)}'), { '.toFixed(': 1 })
  assert.deepEqual(counts('/*\n  multi\n*/ const a = n.toFixed(2)'), { '.toFixed(': 1 })
})

test('a line after a block comment closes is code again', () => {
  const src = '/**\n * formatUnits(x)\n */\nconst a = formatUnits(x, 6)'
  assert.deepEqual(counts(src), { 'formatUnits(': 1 })
  assert.deepEqual(codeLines(src), ['', '', '', 'const a = formatUnits(x, 6)'])
})

// — escape markers —
test('a marker on the line above suppresses that line', () => {
  assert.deepEqual(counts(`// amount-format: ${REASON}\nconst a = formatUnits(x, 6)`), {})
  // JSX form.
  assert.deepEqual(counts(`{/* amount-format: ${REASON} */}\n{formatUnits(x, 6)}`), {})
})

test('a marker on the same line suppresses it', () => {
  assert.deepEqual(counts(`const a = formatUnits(x, 6) // amount-format: ${REASON}`), {})
})

test('a marker on its own line covers ONE line: the next unmarked line still counts', () => {
  const src = `// amount-format: ${REASON}\nconst a = formatUnits(x, 6)\nconst b = formatUnits(y, 6)`
  assert.deepEqual(counts(src), { 'formatUnits(': 1 })
})

test('a marker with a short reason suppresses nothing and is reported as malformed', () => {
  const { counts: c, malformed } = scanSource('// amount-format: exact\nconst a = formatUnits(x, 6)')
  assert.deepEqual(c, { 'formatUnits(': 1 })
  assert.deepEqual(malformed, [{ line: 1, reason: 'exact' }])
  // A bare marker too.
  assert.equal(scanSource('// amount-format:\nconst a = 1').malformed.length, 1)
  // The control: a reason of 20 characters is enough.
  assert.deepEqual(scanSource('// amount-format: 12345678901234567890\nconst a = formatUnits(x, 6)'), {
    counts: {},
    malformed: [],
  })
})

// — scope —
test('test files are not in scope', () => {
  assert.equal(isTestFile('src/lib/format.test.ts'), true)
  assert.equal(isTestFile('src/components/Card.test.tsx'), true)
  assert.equal(isTestFile('src/__tests__/setup.ts'), true)
  assert.equal(isTestFile('src/lib/format.ts'), false)
  assert.equal(isTestFile('src/lib/testing-helpers.tsx'), false)
})

test('the baseline is committed and non-empty — an empty baseline would pass nothing', async () => {
  const baseline = JSON.parse(await readFile(BASELINE_PATH, 'utf8'))
  assert.ok(Object.keys(baseline).length > 0)
})

test('scanAll() reads the real tree: no malformed marker, no test file counted', async () => {
  const { counts: real, malformed, fileCount, readByDir } = await scanAll()
  assert.ok(fileCount > 0)
  for (const dir of SCAN_DIRS) assert.ok((readByDir.get(dir) ?? 0) > 0, `${dir} matched no files`)
  assert.deepEqual(malformed, [])
  // No test file reached the counts.
  for (const file of Object.keys(real)) assert.equal(isTestFile(file), false, file)
})

// — the CLI: the ratchet's three verdicts, on a fixture tree —
const FILE = 'packages/frontend/src/lib/thing.ts'
const BASE = 'packages/frontend/amount-format-baseline.json'
const run = (files, args = [], readBack = []) =>
  runGuard('lint-amount-format.mjs', {
    also: ['lib/ratchet.mjs', 'lib/lint-escapes.mjs'],
    files,
    args,
    readBack,
  })
const fixed = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = n.toFixed(2)`).join('\n') + '\n'

test('CLI: a tree at its baseline exits 0 (the control)', () => {
  const { status, out } = run({ [FILE]: fixed(2), [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 2 } }) })
  assert.equal(status, 0, out)
  assert.match(out, /no new hand-rolled amount formatting/)
  assert.doesNotMatch(out, /below the baseline/)
})

test('CLI: growth of a baselined count fails and names the file', () => {
  const { status, out } = run({ [FILE]: fixed(3), [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 2 } }) })
  assert.equal(status, 1)
  assert.match(out, /hand-rolled amount formatting grew/)
  assert.match(out, /thing\.ts \[\.toFixed\(\]: baseline 2, now 3/)
})

test('CLI: a new occurrence in an unbaselined file fails', () => {
  const { status, out } = run({
    [FILE]: fixed(2),
    'packages/frontend/src/components/New.tsx': 'export const x = <p>{formatUnits(a, 6)}</p>\n',
    [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 2 } }),
  })
  assert.equal(status, 1)
  assert.match(out, /New\.tsx \[formatUnits\(\]: baseline 0, now 1/)
})

test('CLI: a count below the baseline passes with the tighten note', () => {
  const { status, out } = run({ [FILE]: fixed(1), [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 2 } }) })
  assert.equal(status, 0, out)
  assert.match(out, /below the baseline — lock in the progress/)
})

test('CLI: `--update` refuses to raise a count, and leaves the baseline untouched', () => {
  const before = JSON.stringify({ [FILE]: { '.toFixed(': 2 } })
  const { status, out, wrote } = run({ [FILE]: fixed(3), [BASE]: before }, ['--update'], [BASE])
  assert.equal(status, 1)
  assert.match(out, /--update refuses to RAISE the baseline/)
  assert.equal(wrote[BASE], before)
})

test('CLI: `--update` after a reduction tightens the baseline', () => {
  const { status, wrote } = run(
    { [FILE]: fixed(1), [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 2 } }) },
    ['--update'],
    [BASE],
  )
  assert.equal(status, 0)
  assert.deepEqual(JSON.parse(wrote[BASE]), { [FILE]: { '.toFixed(': 1 } })
})

test('CLI: a test file in the tree is not counted', () => {
  const { status, out } = run({
    [FILE]: fixed(1),
    'packages/frontend/src/lib/thing.test.ts': fixed(5),
    'packages/frontend/src/__tests__/helper.ts': fixed(5),
    [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 1 } }),
  })
  assert.equal(status, 0, out)
})

test('CLI: a marker with a short reason fails the run even with no growth', () => {
  const { status, out } = run({
    [FILE]: '// amount-format: exact\nexport const v = n.toFixed(2)\n',
    [BASE]: JSON.stringify({ [FILE]: { '.toFixed(': 1 } }),
  })
  assert.equal(status, 1)
  assert.match(out, /reason under 20 characters/)
  assert.match(out, /thing\.ts:1: "exact"/)
})

test('CLI: a MISSING baseline refuses debt unless --accept-new is explicit', () => {
  const refused = run({ [FILE]: fixed(1) }, ['--update'], [BASE])
  assert.equal(refused.status, 1)
  assert.match(refused.out, /--update --accept-new/)
  assert.equal(refused.wrote[BASE], null)
  const accepted = run({ [FILE]: fixed(1) }, ['--update', '--accept-new'], [BASE])
  assert.equal(accepted.status, 0)
  assert.deepEqual(JSON.parse(accepted.wrote[BASE]), { [FILE]: { '.toFixed(': 1 } })
})

test('CLI: an empty scan dir refuses (#3230)', () => {
  const { status, out } = run({ 'packages/frontend/src/README.md': 'no source\n', [BASE]: '{}' })
  assert.equal(status, 1)
  assert.match(out, /matched no source files/)
})
