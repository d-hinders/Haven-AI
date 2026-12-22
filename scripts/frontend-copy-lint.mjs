#!/usr/bin/env node
// Frontend-copy lint: flag banned technical terms from
// docs/product/copy-guidelines.md in user-facing frontend source, so the copy
// guidelines reach the UI code (not just docs/product, where Vale stops).
//
// Deliberately CONSERVATIVE: only unambiguous **multi-word** phrases, never bare
// words like "safe"/"owner"/"deploy", so false positives stay ~zero. Add
// `// copy-lint-ignore` on the offending line (or the line above) for a
// legitimate advanced/developer-facing surface.
//
// BLOCKING, ratcheting baseline (#902, epic #904): existing debt is captured in
// packages/frontend/copy-lint-baseline.json (file → phrase → count); counts may
// only SHRINK. A NEW banned term — or growth of an existing count — fails the
// build with file:line:col. This is the same treatment design-lint got in #855.
//
// ── WHAT IS SCANNED, AND WHY IT IS NOT EVERYTHING (#2317) ────────────────────
//
// Two inputs: whole directories (SCAN_DIRS) and an explicit file allowlist
// (SCAN_FILES). Read both before adding copy anywhere else.
//
// `src/lib` is scanned by DIRECTORY not at all, on purpose: it is where the
// banned phrases are legitimate CODE rather than copy
// (`delegationPasskeySigner.ts` genuinely refers to a "passkey signer";
// `allowance-module.ts` genuinely refers to the allowance module). Widening
// SCAN_DIRS to all of `src/lib` would bury a high-signal blocking check in
// false positives from real identifiers, so the exclusion stays. `src/hooks`
// WAS excluded on the same reasoning until #3884 measured it: two code-only
// hits across 49 files, now held by reviewed baseline entries (see the note
// on SCAN_DIRS), so it is scanned as a directory.
//
// The exclusion's premise — "lib is utilities" — is FALSE for a growing
// handful of files that hold nothing but user-facing prose, and for those the
// gate went green while looking at nothing in them (#2317, found on PR #2311,
// which added six lines of new downloadable prose to `agent-skill-bundle.ts`).
// SCAN_FILES is the narrow answer: name the prose-bearing files individually
// instead of widening the directory rule.
//
// **If you add a prose file under `src/lib` (or any other unscanned path), this
// gate will not see it until you add it to SCAN_FILES.** A green
// "Banned product-copy terms" on a PR that only touched such a file says
// nothing about that file. Entries must resolve to real files: a path that
// matches nothing FAILS the run loudly rather than passing quietly — an
// allowlist entry pointing at a moved or deleted file is the same silent-hole
// defect one level up.
//
// A hand-maintained list nobody is prompted to extend is a slower version of
// the same hole, so since #2333 a NAMING CONVENTION is enforced under it:
// `*-copy.ts` / `*-labels.ts` / `*Labels.ts` / any `.tsx` under `src/lib`, and
// (#3347) any `.ts` in `src/lib/i18n/messages/`, must be in SCAN_FILES or in CONVENTION_EXEMPT with a reason. See the block above
// CONVENTION_EXEMPT for what that check can and cannot do.
//
//   node scripts/frontend-copy-lint.mjs            # check against the baseline
//   node scripts/frontend-copy-lint.mjs --update   # tighten, or create an empty baseline
//   node scripts/frontend-copy-lint.mjs --update --accept-new
//                                                  # reviewed non-empty first write only

import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  newViolations,
  hasShrunk,
  writeBaseline,
  loadBaseline,
  updateRefusals,
  ACCEPT_NEW_BASELINE_FLAG,
  firstRunRefusalMessage,
  runGate,
} from './lib/ratchet.mjs'
import { isEscaped } from './lib/lint-escapes.mjs'

// Re-exported so tests and any future consumer use the SHARED ratchet engine
// (scripts/lib/ratchet.mjs) — the same implementation design-lint uses.
export { newViolations }

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE_PATH = join(REPO_ROOT, 'packages', 'frontend', 'copy-lint-baseline.json')
// Whole directories where user-facing copy lives — pages, components, the
// design system and hooks. NOT lib, where these technical terms are legitimate
// code; see the header's "WHAT IS SCANNED" note for that exclusion and for
// SCAN_FILES, the escape hatch for prose that lives outside these trees.
const SCAN_DIRS = [
  join(REPO_ROOT, 'packages', 'frontend', 'src', 'app'),
  join(REPO_ROOT, 'packages', 'frontend', 'src', 'components'),
  // The shared design system (#3508): the primitives moved here still render
  // product copy, so their strings stay linted after the move.
  join(REPO_ROOT, 'packages', 'ui', 'src'),
  // Hooks return rendered prose — step headings, `setError` messages (#3884).
  // Measured before adding: 49 files, two hits, both code rather than copy,
  // held in copy-lint-baseline.json as PERMANENT entries, not debt to shrink:
  //   - useAgentRekey.ts "allowance module": a regex matching the backend's
  //     legacy-rail refusal prose. The file is a money-path control surface
  //     (.github/money-path-globs.json `controlGlobs`), so it is not edited
  //     for a lint.
  //   - useAccountSigners.ts "webauthn credential": a JSDoc comment; editing
  //     it would re-open a contract doc (delegation-rail-security-model.md).
  // Each is held at 1 for its phrase, so a new occurrence still fails.
  join(REPO_ROOT, 'packages', 'frontend', 'src', 'hooks'),
]

// Individual prose-bearing files OUTSIDE those directories (#2317). The bar is
// "a human reads or downloads this text as product copy", not "this file
// contains strings" — a utility with user-visible identifiers stays out.
// Repo-root-relative POSIX paths; each MUST exist (see missingTargets below).
export const SCAN_FILES = [
  // #3347: the app's message catalog — "the source of truth for the app's
  // copy" (its own header). Every namespace in it renders as product copy,
  // including the accounting page and Settings card the #2859 phrases were
  // banned for; outside SCAN_DIRS, that ban guarded nothing. A locale added
  // next to it must be listed too — `matchesCopyConvention` makes the
  // catalog directory part of the naming convention, so an unlisted one fails.
  'packages/frontend/src/lib/i18n/messages/en.ts',
  // Downloaded verbatim from the connect-agent success screen's "Download the
  // skill" button (SetupStates.tsx) as `haven-pay/SKILL.md`, then read by an
  // agent as instructions. The originating case for this allowlist.
  'packages/frontend/src/lib/agent-skill-bundle.ts',
  // The other artifact of that same download flow: `buildHandoff` /
  // `buildDotenv` become README.md and .env.example inside the SDK-starter zip.
  'packages/frontend/src/lib/agent-handoff.ts',
  // Single-sentence UI copy modules, extracted out of `components/` so two
  // surfaces say one fact identically (#2195, #2230). The extraction is what
  // moved them out of the scanned tree; the copy is as user-facing as it was.
  'packages/frontend/src/lib/agent-pause-copy.ts',
  'packages/frontend/src/lib/stranded-funds-copy.ts',
  // #5199: the sentence for a payment the merchant took and whose call failed.
  'packages/frontend/src/lib/merchant-call-failed-copy.ts',
  // #3167: the label UI's shared sentences — the manager's delete confirm,
  // the editor's helper lines. Extracted from the modals the same way #2195
  // extracted the pause/stranded copy, so the same gate must read it.
  'packages/frontend/src/lib/label-copy.ts',
  // #3164: the organization UI's shared sentences — the picker's label and
  // note, the delete confirm's promotion promise. Extracted from the modals
  // the same way #2195/#3167 extracted theirs, so the same gate must read it.
  'packages/frontend/src/lib/organization-copy.ts',
  // #3988: the budget-authority helper — owns the "Spends from <parent>'s
  // budget(s)" line and the "No budget" decision shared by the dashboard row,
  // the /agents card, the Budget facet, the Largest-budget sort and the
  // account detail page. User-facing prose living outside SCAN_DIRS, exactly
  // like the copy modules above.
  'packages/frontend/src/lib/agent-budget.ts',
  // Credential-row labels ("Passkey · added {date}", "Passkey N") rendered by
  // WalletButton.tsx and AccountSignersCard.tsx. copy-guidelines.md § "Name
  // credentials 'passkey'" (#1679) specifies this string by name (#2333).
  'packages/frontend/src/lib/passkeyLabels.ts',
  // Transaction-row copy — titles, initiator, status and the settlement-scheme
  // label ("Agent payment", "Returned from <agent>",
  // "Recovered", "EIP-3009"). Extracted out of the row components so the table, the
  // detail drawer and the CSV agree (#2333). `transaction-presentation.tsx`
  // renders JSX: it is a file the DIRECTORY scan would already have caught had
  // it lived one level up in `components/`.
  'packages/frontend/src/lib/transaction-labels.ts',
  'packages/frontend/src/lib/transaction-presentation.tsx',
  // #4227: the Tool calls tab's row labels ("Checked a payment", "Quoted a
  // paid API") and the error-code words — extracted UI copy living outside
  // SCAN_DIRS, exactly like the label modules above.
  'packages/frontend/src/lib/tool-call-labels.ts',
  // The dashboard's 7-day summary sentences (#3807) — fixed templates built
  // from the overview's own figures; every branch's exact output is pinned by
  // its unit test. Lives in lib/ so the pure function is testable, so it is
  // here and not under the directory scan.
  'packages/frontend/src/lib/dashboard-summary.ts',
  // #3882 — six more lib/ files whose strings reach a person or an agent, none
  // of which the naming convention below catches. The dashboard's "Needs
  // attention" titles, subtitles and empty-state lines (#3808, #3880, #3902).
  'packages/frontend/src/lib/dashboard-attention.ts',
  // The agent-skills index served at /.well-known/agent-skills/index.json
  // (#3596): each step's `description` and the index's own first entry and
  // `mcp.note` are agent-read prose that appears nowhere else (the step
  // TITLES duplicate runbook headings, harmlessly scanned twice). Reverses the
  // 2026-10-02 "metadata, not copy" call recorded in copy-guidelines.md.
  'packages/frontend/src/lib/agent-skill-steps.ts',
  'packages/frontend/src/lib/agent-skill-index.ts',
  // The agents page's filter and sort labels.
  'packages/frontend/src/lib/agent-list-filters.ts',
  // The `notes` prose written into the downloaded agent credential file —
  // the same delivery shape as agent-handoff.ts above (#2106 fixed a
  // CASP-relevant wording in exactly this block).
  'packages/frontend/src/lib/agent-credential.ts',
  // Sub-budget form validation and error messages, returned as strings.
  'packages/frontend/src/lib/sub-budget.ts',
  // The CANONICAL copy of the skill above, byte-pinned to the frontend inline
  // copy by a parity test. It is not a frontend file, but it is the copy the
  // connector auto-installs — i.e. the PRIMARY delivery path, of which the
  // frontend download is the fallback. Covering only the fallback would be
  // this issue's own defect one package over.
  'packages/sdk/src/skill-content.ts',
  // The agent onboarding runbook (#2523): canonical string in the SDK, served
  // byte-identically as `packages/frontend/public/for-agents.md`. Both are
  // named — the served file because it is what an agent actually fetches, the
  // source because that is where a change is made. Scanning only one would be
  // this allowlist's own defect: a copy the gate cannot see.
  'packages/sdk/src/agent-guidance.ts',
  'packages/frontend/public/for-agents.md',
  // `/demo.md`'s body (#3477): served verbatim by
  // `src/app/demo.md/route.ts`, a Route Handler under `src/app` that the
  // directory scan DOES cover — but the route handler only imports this
  // constant, so the actual prose lives here, one level outside SCAN_DIRS,
  // exactly like the skill bundle above.
  'packages/frontend/src/lib/demo-md-content.ts',
]

// ── The naming convention behind the allowlist (#2333) ───────────────────────
//
// A hand-maintained list nobody is prompted to extend is a slower version of
// the hole it closes. The #2195/#2230 extraction pattern — pull a shared
// sentence out of `components/` into `lib/` so two surfaces say one fact
// identically — removes copy from this gate EVERY time it is applied, and each
// individual extraction is good practice. #2317 added four such files; #2333
// found three more by hand a fortnight later. The next one will not announce
// itself either.
//
// So the allowlist gets a NORMATIVE naming convention with a check under it:
// extracted UI copy under `src/lib` is named `*-copy.ts`, `*-labels.ts` or
// `*Labels.ts`, and any `.tsx` there renders by definition; and (#3347) every
// `.ts` in the message catalog directory `src/lib/i18n/messages/` is copy — a
// directory rule, not a name rule. A file matching those MUST be named in SCAN_FILES (or exempted below with a reason) —
// otherwise the run fails, at the moment the file is added, naming it.
//
// **Read its ceiling honestly.** It matches NAMES, not content: call the next
// extraction `transactionText.ts` and it stays invisible, exactly as today.
// What it buys is that the documented convention now has teeth — following it
// is enforced, and evading it is a deliberate act rather than the default. It
// is not, and cannot be, a content classifier for `src/lib`; that was
// considered and rejected as #2317 rejected widening SCAN_DIRS, and #2332 is
// the standing counter-example (`passkey.ts` carries a banned phrase in a
// developer-facing throw and deliberately stays OUT).
//
// It is also not a substitute for reading the copy. The very first pass over
// the newly-scanned files found a real one this cannot see — bare "delegate"
// rendered on the primary transaction row (#2356) — because the matcher is
// multi-word-literal by design and "delegate" is a legitimate identifier
// everywhere else in the frontend. Human/design review is the control there.
const LIB_DIR = join(REPO_ROOT, 'packages', 'frontend', 'src', 'lib')

/**
 * True when `rel` follows the extracted-copy convention: a basename shape
 * (`*-copy.ts`, `*-labels.ts`, `*Labels.ts`, any `.tsx`), or a `.ts` file in
 * the i18n message catalog directory (#3347).
 */
export function matchesCopyConvention(rel) {
  const base = rel.split('/').pop() ?? ''
  // #3347: every file in the message catalog directory is copy by definition.
  if (/\/lib\/i18n\/messages\/[^/]+\.ts$/.test(rel)) return true
  return /(-copy\.ts|-labels\.ts|Labels\.ts|\.tsx)$/.test(base)
}

// Convention matches that are genuinely NOT product copy. Each needs a reason,
// and each must resolve to a real file — an exemption pointing at a deleted
// file is the same silent-hole defect as a dangling allowlist entry. Empty on
// purpose today: every current match is real copy and is allowlisted above.
export const CONVENTION_EXEMPT = {}

/**
 * Every non-test source file under `packages/frontend/src/lib`, as
 * repo-root-relative POSIX paths. Exported so the sibling test job checks the
 * REAL tree against the same list `scanAll` does — a second walk implementation
 * in the test could drift from this one and quietly agree with nothing.
 */
export async function libSourceFiles() {
  return (await walk(LIB_DIR, []))
    .map((f) => relative(REPO_ROOT, f).split(sep).join('/'))
    .filter((f) => !f.includes('/__tests__/'))
    .sort()
}

/**
 * Pure core: which convention-matching files under `src/lib` are neither
 * allowlisted nor exempted. `libFiles` are repo-root-relative POSIX paths.
 */
export function conventionGaps(libFiles, allowlist, exempt) {
  const known = new Set([...allowlist, ...Object.keys(exempt)])
  return libFiles.filter((f) => matchesCopyConvention(f) && !known.has(f))
}

/**
 * Pure core of the allowlist self-check: which of `entries` does `exists` say
 * is not there. An entry resolving to no file makes the gate silently narrower
 * than it reads, so the caller fails the run on a non-empty result.
 */
export function missingTargets(entries, exists) {
  return entries.filter((e) => !exists(e))
}

// Multi-word banned phrases (from copy-guidelines.md's terminology mapping +
// the Vale Haven.Terminology list). Each maps to the preferred user-facing term.
export const BANNED = [
  // Owner money actions say approve, not sign (copy-guidelines.md, owner decision 2026-10-16).
  ['waiting for your signature', "'Waiting for your approval…'"],
  ['signature was cancelled', "'Approval was cancelled.'"],
  ['no signature yet', "'No approval yet'"],
  ['sign new budget', "'Approve new budget'"],
  ['you sign once', "'You approve once'"],
  // Say passkey, never a platform name (copy-guidelines.md, owner decision
  // 2026-10-20, #4168). Measured before adding: every hit in the scanned set
  // was reworded in the same change, so no baseline entry. A biometric
  // ("your face or fingerprint") has no unambiguous literal and is left to
  // review.
  ['face id', "'passkey' ('one passkey prompt')"],
  ['touch id', "'passkey' ('one passkey prompt')"],
  ['windows hello', "'passkey' ('usually your device's screen lock')"],
  ['spending policies', 'agent rules'],
  ['spending policy', 'agent rule'],
  ['policy engine', 'agent rules'],
  ['allowance module', 'rules / budget controls'],
  ['session keys', 'agent credentials'],
  ['session key', 'agent credential'],
  ['smart contract wallet', 'Haven account'],
  ['smart account', 'Haven account'],
  ['smart wallet', 'Haven wallet'],
  ['transaction hash', "context-specific copy (e.g. 'Setup transaction', or a 'View on explorer' link)"],
  ['passkey-backed signer', 'secure passkey'],
  ['passkey signer', 'secure passkey'],
  ['enroll signer', 'save your sign-in method'],
  ['webauthn credential', 'secure passkey'],
  // ── The agent-facing vocabulary (#2533, swept by #2576) ────────────────────
  // `copy-guidelines.md` § Agent-facing vocabulary names one term for the
  // `npx -y @haven_ai/connect@…` line: **connector command**. #2533 swept the
  // eleven agent-readable artifacts, #2576 the rest of the class — the connect
  // modal, the connector's own printed strings, the setup prompt's consent line
  // and the operations docs.
  //
  // Measured before adding, at the head that added them: ZERO occurrences of
  // either phrase across the whole scanned set (SCAN_DIRS + SCAN_FILES), so no
  // baseline entry and no false-positive cost. Both fire on the pre-sweep files.
  //
  // **Read the coverage honestly, because it is narrower than the rule.** This
  // gate scans `src/app`, `src/components`, `src/hooks` (since #3884) and the
  // SCAN_FILES prose list, so it holds the connect modal and both copies of
  // the downloadable skill. It does NOT hold `packages/connect/src` or
  // `packages/backend/src`
  // (outside its trees), nor any `*.test.ts` (`walk` skips them by name) — the
  // sweep reached those by hand and nothing re-checks them. The other two rows
  // of that table (`setup prompt`, `agent credential`) get no entry at all: a
  // literal matcher cannot catch a term's ABSENCE, and their retired spellings
  // ("agent key", "signing key") have legitimate uses in the same files.
  ['setup command', 'connector command'],
  ['connect command', 'connector command'],
  // ── Attribution phrases (#2334) ────────────────────────────────────────────
  // Not terminology: these are CASP attribution inversions — copy that makes
  // Haven the party granting spend authority, when the authority is the
  // owner-signed budget delegation enforced on-chain and Haven only constructs
  // and relays (`docs/regulatory/casp-risk-guardrails.md` § Product Copy Rules;
  // `docs/product/copy-guidelines.md` § Core principle). #2334 shipped exactly
  // one of these, in the downloadable SKILL.md, where a human reads it after
  // "Download the skill" and an agent reads it as instructions.
  //
  // **What this can and cannot do.** It is a literal, single-line phrase match,
  // so it catches the RECURRENCE of these specific formulations and nothing
  // more: reword the same inversion ("authorization for that call comes from
  // Haven") and it goes green, and a reflow that puts "Haven" and "authorizes"
  // on different lines evades it too, because `findCopyIssues` scans line by
  // line. Attribution is a human-review control (`copy-guidelines.md` § Core
  // principle, and the design-review pass); this is the cheap literal floor
  // under it, not a substitute. Measured before adding: zero occurrences of any
  // of these across the whole scanned set other than the #2334 defect itself,
  // so the false-positive cost is nil.
  ['haven authorizes', "the owner-signed budget: 'the on-chain budget the user signed'"],
  ['haven authorises', "the owner-signed budget: 'the on-chain budget the user signed'"],
  ['haven approves', "the owner-signed budget: 'the on-chain budget the user signed'"],
  ['haven grants', 'the user approves; Haven constructs and relays'],
  ['haven permits', 'the user approves; Haven constructs and relays'],
  // ── The accounting feed's non-asserting invariant (#2859, epic #2858) ─────
  // `CLAUDE.md` and epic #491 state it as an invariant: the feed never asserts
  // VAT, accounts or rows, and copy never claims "audit-ready" or "your books
  // are done". Until now that was remembered, not enforced — this gate had
  // neither phrase, so nothing would have caught the claim reappearing in the
  // Settings card or the feed page that epic #2858 is about to build.
  //
  // Measured before adding, the way the two entries below were: ZERO
  // occurrences across the scanned set (166 files). The phrases DO occur in
  // `docs/research/*` and `docs/security/*`, but those are prose stating the
  // rule, and docs are not in SCAN_DIRS — the gate reads product copy.
  //
  // `books are done` rather than the doc's "we do your books": the claim to
  // catch is the outcome promise, and it survives the pronoun ("your books are
  // done", "their books are done", "books are done for you"). The verb form is
  // what makes it unambiguous enough for this deliberately conservative list.
  ['audit-ready', 'what the feed actually does — the payment appears with its evidence attached'],
  ['audit ready', 'what the feed actually does — the payment appears with its evidence attached'],
  ['books are done', "the accountant books it; Haven is the data source"],
  // ── The two CASP avoid-list phrases themselves (#2246) ─────────────────────
  // #2334 added five phrases DERIVED from the § Core principle attribution
  // rule. These two are different: they are avoid-list entries of
  // `casp-risk-guardrails.md` § Product Copy Rules verbatim, and both were live
  // in `components/UsingYourAgentInfo.tsx` — a file this gate has scanned by
  // DIRECTORY the whole time, with no baseline entry, going green because
  // nothing in `BANNED` described them. Two trackers (#2063, then #2347's
  // repo-wide sweep) found the same copy by hand because no instrument could.
  //
  // The literals are SHORTER than the doc's sentences on purpose, and that is
  // the measured part rather than a stylistic call. "Haven gave you the private
  // key" as written matches nothing: the live defect said "Haven gave you a
  // credential — a private key", split across a JSX interpolation and a line
  // break. `haven gave you` catches it and the doc's own wording both. Both
  // additions were measured across the full scanned set (149 files + the
  // 8-entry SCAN_FILES allowlist) before landing: ZERO occurrences of either,
  // and each fires on the pre-fix file. Two nearby generalisations were
  // REJECTED on the same measurement rather than on taste, because each has a
  // true-sentence false positive: `signs and settles` hit the x402 protocol
  // page then on the site ("Client signs and settles on-chain" — the client
  // does; the page was retired in #3579), and `haven signs` hits `components/AccountSignersCard.tsx`
  // ("Haven signs nothing." — the correct non-custody claim, which this gate
  // must never penalise).
  //
  // Same ceiling as the block above, and it is not hypothetical here: this is
  // a single-line literal match. Reword the claim ("the key we issued you") and
  // it goes green. The claim is what the avoid list bans; the phrase is only
  // what a matcher can hold.
  ['haven signs and settles', "the real actor: 'signed by your agent's key and constrained by the budget you approved'"],
  ['haven gave you', 'the credential is generated on the user’s device; Haven never receives the signing key'],
  // ── The 2026-10-30 copy rules (#4563) ─────────────────────────────────────
  // Two of the five rules added that day have an unambiguous multi-word
  // phrase, so they get a literal here; the rest (British spellings, the
  // destructive-verb table, "…" vs "...", the "Try again" retry label) are
  // bare tokens and stay documentation-only — see `copy-guidelines.md`
  // § Enforcement, "Bare tokens are out of reach, by design (CG:688)".
  //
  // Measured before adding, at `31c07cd49`: one occurrence of each, both
  // reworded in this same change, so no baseline entry and no false-positive
  // cost. `all signers in settings` is the link text the owner's 2026-10-30
  // decision overrides (the Settings section is "Passkeys and wallets");
  // `unspent allowance` is the jargon the mapping table already replaces with
  // "budget" (Allowance module → Rules / budget controls).
  ['all signers in settings', "'Passkeys and wallets'"],
  ['unspent allowance', "'unused budget'"],
]

const IGNORE = 'copy-lint-ignore'

/**
 * Pure core: find banned phrases in `text`. Returns
 * [{ line, col, phrase, suggestion }]. A line carrying `copy-lint-ignore`
 * (itself or the line above) is skipped.
 */
export function findCopyIssues(text) {
  const lines = text.split(/\r?\n/)
  const out = []
  // Longest phrases first so a longer match claims its span before a shorter
  // substring can re-report it (e.g. "session keys" must not also fire
  // "session key" at the same column).
  const ordered = [...BANNED].sort((a, b) => b[0].length - a[0].length)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (isEscaped(lines, i, IGNORE)) continue
    const lower = line.toLowerCase()
    const claimed = [] // [start, end) spans already reported on this line
    for (const [phrase, suggestion] of ordered) {
      let from = 0
      let col
      while ((col = lower.indexOf(phrase, from)) !== -1) {
        const start = col
        const end = col + phrase.length
        if (!claimed.some(([s, e]) => start < e && end > s)) {
          out.push({ line: i + 1, col: start + 1, phrase, suggestion })
          claimed.push([start, end])
        }
        from = end
      }
    }
  }
  out.sort((a, b) => a.line - b.line || a.col - b.col)
  return out
}

async function walk(dir, out = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      await walk(join(dir, e.name), out)
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec|stories)\./.test(e.name)) {
      out.push(join(dir, e.name))
    }
  }
  return out
}

// Scan the tree → { counts: {file: {phrase: n}}, details: [{file,line,col,phrase,suggestion}] }.
async function scanAll() {
  const files = []
  for (const dir of SCAN_DIRS) {
    const before = files.length
    await walk(dir, files)
    // `walk` swallows a missing directory and returns []. A SCAN_DIR that
    // contributes nothing means the gate is scanning less than it claims —
    // say so instead of reporting a clean run over a smaller tree.
    if (files.length === before) {
      throw new Error(
        `copy-lint: SCAN_DIRS entry matched no source files: ${relative(REPO_ROOT, dir)}\n` +
          'The directory moved or is empty — repoint it, do not leave it matching nothing.',
      )
    }
  }

  // An emptied allowlist reads as "nothing to allowlist" and scans strictly
  // less than yesterday. There IS prose outside SCAN_DIRS, so zero is wrong by
  // construction — fail here rather than leaning on the sibling test job.
  if (SCAN_FILES.length === 0) {
    throw new Error(
      'copy-lint: SCAN_FILES is empty. Prose-bearing files outside SCAN_DIRS exist ' +
        '(see the header note) — an empty allowlist silently narrows the gate.',
    )
  }

  const missing = missingTargets(SCAN_FILES, (rel) => existsSync(join(REPO_ROOT, rel)))
  if (missing.length > 0) {
    throw new Error(
      `copy-lint: SCAN_FILES allowlist entries do not exist:\n${missing.map((m) => `  ${m}`).join('\n')}\n` +
        'A prose file that moved leaves the gate silently narrower than it reads — ' +
        'repoint the entry (or remove it if the prose is gone).',
    )
  }
  const exemptMissing = missingTargets(Object.keys(CONVENTION_EXEMPT), (rel) =>
    existsSync(join(REPO_ROOT, rel)),
  )
  if (exemptMissing.length > 0) {
    throw new Error(
      `copy-lint: CONVENTION_EXEMPT entries do not exist:\n${exemptMissing.map((m) => `  ${m}`).join('\n')}\n` +
        'A stale exemption silently excuses a file that is no longer there — remove it.',
    )
  }

  // The naming-convention check (#2333): a newly extracted copy module that
  // follows the documented naming must be named in SCAN_FILES, or the gate goes
  // narrower the moment it lands. Fail here, naming the file.
  const gaps = conventionGaps(await libSourceFiles(), SCAN_FILES, CONVENTION_EXEMPT)
  if (gaps.length > 0) {
    throw new Error(
      `copy-lint: prose-shaped files under src/lib are not scanned:\n${gaps.map((g) => `  ${g}`).join('\n')}\n` +
        'They follow the extracted-UI-copy convention (*-copy.ts, *-labels.ts,\n' +
        '*Labels.ts, any .tsx — which renders — or any .ts in src/lib/i18n/messages/,\n' +
        'the message catalog, #3347), so the copy lint must read them.\n' +
        'Add each to SCAN_FILES. If a file genuinely is not product copy, add it to\n' +
        'CONVENTION_EXEMPT with a reason (see #2332 for what that looks like).',
    )
  }

  for (const rel of SCAN_FILES) files.push(join(REPO_ROOT, rel))

  const counts = {}
  const details = []
  for (const file of [...new Set(files)].sort()) {
    const rel = relative(REPO_ROOT, file).split(sep).join('/')
    for (const x of findCopyIssues(await readFile(file, 'utf8'))) {
      counts[rel] ??= {}
      counts[rel][x.phrase] = (counts[rel][x.phrase] ?? 0) + 1
      details.push({ file: rel, ...x })
    }
  }
  return { counts, details, fileCount: new Set(files).size }
}

async function main() {
  const update = process.argv.includes('--update')
  const acceptNew = process.argv.includes(ACCEPT_NEW_BASELINE_FLAG)
  const { counts, details, fileCount } = await scanAll()

  const { baseline, firstRun } = loadBaseline(BASELINE_PATH)

  if (update) {
    // #2728: this branch used to write unconditionally, with no comparison at
    // all -- so `npm run lint:copy:update`, the command the failure message
    // below sends you to, absorbed ANY amount of new banned copy silently. Its
    // sibling ratchets on `lib/ratchet.mjs` had refused to raise since they
    // were written; this one never did -- and neither did `design-lint`, the
    // fifth consumer, which review found by reading the importer list rather
    // than the issue text. Both are closed here. That matters more here than
    // what this gate protects is user-facing product copy: #2246 removed two
    // phrases from the frontend precisely because they were a disclosed
    // compliance gap, and this lint is what stops them coming back.
    const violations = updateRefusals(counts, baseline, { firstRun, acceptNew })
    if (violations.length > 0) {
      console.error('✗ --update refuses to RAISE the baseline. Grown:')
      for (const v of violations) console.error(`  ${v.file} [${v.key}]: ${v.allowed} → ${v.count}`)
      if (firstRun) console.error(firstRunRefusalMessage(firstRun))
      console.error(
        `\nGrowth is a reviewed decision, not a ratchet step. Rewrite the copy ` +
          `(see docs/product/copy-guidelines.md), or add \`// ${IGNORE}\` on a ` +
          `legitimate advanced surface. If the new phrasing is genuinely correct, ` +
          `the baseline change belongs in a reviewed commit of its own.`,
      )
      process.exit(1)
    }
    writeBaseline(BASELINE_PATH, counts)
    console.log(`copy-lint: baseline written (${details.length} existing occurrence(s) ratcheted).`)
    return
  }

  const failures = newViolations(counts, baseline)

  if (failures.length > 0) {
    console.log('✗ NEW banned product-copy terms (beyond the ratcheting baseline):\n')
    for (const f of failures) {
      const suggestion = BANNED.find(([p]) => p === f.key)?.[1] ?? ''
      console.log(
        `  ${f.file} — "${f.key}": ${f.count} found, baseline allows ${f.allowed}` +
          (suggestion ? ` → prefer "${suggestion}"` : ''),
      )
      for (const d of details.filter((d) => d.file === f.file && d.phrase === f.key)) {
        console.log(`    ${f.file}:${d.line}:${d.col}`)
      }
    }
    console.log(
      `\nSee docs/product/copy-guidelines.md; add \`// ${IGNORE}\` for a legitimate advanced ` +
        `surface, or rewrite the copy. Since #2728 \`npm run lint:copy:update\` REFUSES to ` +
        `raise the baseline, so it is not a way past this message: run it after a genuine ` +
        `reduction to tighten the ratchet. A reviewed, intentional addition is an edit to ` +
        `the baseline file in its own commit, where a reviewer sees the number change.`,
    )
    process.exit(1)
  }

  console.log(
    `✓ No new banned product-copy terms in ${fileCount} source files ` +
      `(${SCAN_DIRS.length} scanned dirs + ${SCAN_FILES.length} allowlisted prose files) ` +
      `(${details.length} baselined occurrence(s) remain).` +
      (hasShrunk(counts, baseline)
        ? ' Debt shrank — run `npm run lint:copy:update` to tighten the ratchet.'
        : ''),
  )
}

// True only when this file is the process's entry point, so importing it (a
// self-test, a build config) never runs the CLI. Both paths are resolved
// before they are compared: Node resolves symlinks for a module's own URL and
// not for `process.argv[1]`, so an unresolved comparison is false through any
// symlink, and the script would exit 0 without running (#4776).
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
  runGate('frontend-copy-lint', main)
}
