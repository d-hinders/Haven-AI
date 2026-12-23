#!/usr/bin/env node
// CI change classifier (#1622, epic #1621).
//
// Decides which CI jobs a diff needs to run. This program used to be 164 lines
// of inline `bash` in the `changes` job of .github/workflows/ci.yml, where it
// had zero direct tests: the only way to exercise a routing rule was to push a
// commit touching the right file and read the job graph. #1206 records a test
// suite that consequently ran NOWHERE for months, and #1030 records a
// money-path safeguard that was simply wrong without anyone noticing. Routing
// logic that decides whether a guard runs is exactly the logic that must not
// be untestable.
//
// The contract with ci.yml is the EIGHTEEN output names below, emitted as
// `name=value` lines. Nothing here decides what a job does with a flag; this
// only answers "was this surface touched, or does something it depends on
// force it true".
//
// Deliberately dependency-free (no npm ci, no YAML parser) so the `changes`
// job stays a bare checkout, and so its self-test can run in the
// `ci_config_checks` job alongside the other repo-config guards. Since #3346
// there is exactly one cross-tree import — the serve-docs ALLOWLIST, which
// uses node: builtins only and has no import-time side effects, so the bare
// checkout still works; see DOC_EXCEPTIONS below for why it is worth it.
//
//   node scripts/ci/change-classifier.mjs                      # git-derived, from BASE_SHA/HEAD_SHA
//   node scripts/ci/change-classifier.mjs --files-from list.txt
//   git diff --name-only dev | node scripts/ci/change-classifier.mjs --files-from -

import { readFileSync, appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The served-docs allowlist lives in the frontend because the generator and
// its pin test live there — but a doc on that list is SERVED CONTENT, not
// documentation, and routing it is this file's job (#3346). Importing the
// array itself, rather than restating it, is the acceptance criterion: a
// fifth allowlisted source then routes the moment it is added, with nothing
// here to forget. The module is import-safe for the bare-checkout `changes`
// job: node: builtins only, no side effects at import time (the `generate()`
// entry point runs only when the script is invoked directly).
import { ALLOWLIST as SERVED_DOC_SOURCES } from '../../packages/frontend/scripts/serve-docs.mjs'

/**
 * The output contract with ci.yml, in emission order.
 *
 * These names are consumed as `needs.changes.outputs.<name>` by downstream
 * jobs and as required-check gating. Renaming one silently disables whatever
 * job reads it, so change-classifier.test.mjs pins this list against the
 * `outputs:` block of the workflow itself.
 */
export const OUTPUT_NAMES = Object.freeze([
  'code',
  'frontend',
  'ui',
  'ops',
  'backend',
  'sdk',
  'connect',
  'mcp',
  'mcp_server',
  'signer',
  'cli',
  'demo_merchant',
  'merchant_payments',
  'paywall_proxy',
  'core',
  'qa_agent',
  'packages',
  'full',
])

/** git reports an absent base (a branch's first push) as the all-zero SHA. */
export const ZERO_SHA = '0'.repeat(40)

/**
 * Events whose BASE_SHA is a base BRANCH tip rather than this branch's previous
 * tip, and which therefore need a three-dot diff (#2727). `pull_request_target`
 * carries the same `pull_request` payload shape, so it belongs here even though
 * ci.yml does not currently use it — a workflow that adopts it later would
 * otherwise silently get the wrong diff form.
 */
export const PULL_REQUEST_EVENTS = Object.freeze(new Set(['pull_request', 'pull_request_target']))

/**
 * Translate one POSIX `case` pattern to a RegExp.
 *
 * The patterns below came from a shell `case`, and shell `case` globs are NOT
 * path-aware: `*` matches `/` like any other character, which is why
 * `packages/frontend/*` matches the whole subtree rather than one level of it.
 * Reproducing that exactly matters more than reproducing a prettier glob
 * dialect — the point of this extraction is that routing does not change.
 *
 * Only `*` and `?` are supported. Bracket expressions are rejected rather than
 * mis-handled: the epic asks for exact paths before glob semantics, so a
 * pattern needing more than this should be spelled out instead.
 *
 * The `s` (dotAll) flag is required, not cosmetic (#1638). A filename may
 * contain a newline, and without dotAll neither `.*` nor `.` matches one — so
 * `packages/mcp/*` would fail against `packages/mcp/src/new\nline.ts` and the
 * file would route NOWHERE. Shell `case` has no such carve-out: its `*` matches
 * any byte. This only became reachable once `-z` stopped git quoting such paths
 * out of existence, which is why the two land together.
 *
 * The anchors stay `^`/`$` and MUST stay flagless in the `m` sense. Unlike
 * Perl and Python, a JavaScript `$` without `m` matches only at end of input,
 * so `scripts/dep-lint.mjs\n` does not match the exact pattern for
 * `scripts/dep-lint.mjs`. Adding `m` would break that, and the guard-ownership
 * manifest is built entirely on exact paths meaning exact — hence the test.
 */
export function globToRegExp(pattern) {
  if (pattern.includes('[') || pattern.includes(']')) {
    throw new Error(`unsupported bracket expression in pattern: ${pattern}`)
  }
  let source = ''
  for (const ch of pattern) {
    if (ch === '*') source += '.*'
    else if (ch === '?') source += '.'
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`, 's')
}

const matchesAny = (patterns, file) => patterns.some((p) => globToRegExp(p).test(file))

/**
 * Paths that are documentation-only and route nowhere.
 *
 * Checked BEFORE the surface rules and skipping the file entirely, mirroring
 * the shell's `continue`.
 */
export const DOC_ONLY_PATTERNS = Object.freeze(['*.md', 'docs/*', 'AGENTS.md', 'LICENSE', 'LICENSE.*'])

/**
 * Markdown that is NOT documentation-only.
 *
 * FOUR arms as of #3346, on two distinct rationales, and each arm's reasoning
 * lives beside it rather than up here — this header used to explain CLAUDE.md
 * alone and then outlived that, which is the enumeration-drift shape #2743's
 * review kept finding in exactly this kind of sentence.
 *
 *   - CLAUDE.md mirrors backend contracts (the API surface table and the chain
 *     registry) that packages/backend/src/docs-drift pins, so a CLAUDE.md-only
 *     edit must run the backend suite even though it is Markdown — otherwise
 *     the drift test never guards it.
 *   - The two packages/frontend/public/ arms are SERVED CONTENT: Markdown an
 *     agent fetches over HTTP, not documentation. See their inline comment.
 *   - The docs/ arm (#3346) is the third rationale, SERVED from the frontend:
 *     Markdown generated into an HTTP response from docs/, read by tests in
 *     packages/frontend that only frontend_checks runs. Its patterns are
 *     DERIVED from serve-docs.mjs's ALLOWLIST rather than hand-listed.
 *
 * Every arm wins over `*.md` because this list is consulted first, and within
 * it the FIRST matching arm decides — the shell `case` these came from behaved
 * the same way, which is why the specific public/ arm precedes the general one.
 */
export const DOC_EXCEPTIONS = Object.freeze([
  { patterns: ['CLAUDE.md'], surfaces: ['code', 'backend'] },
  // packages/frontend/public/ is SERVED CONTENT, not documentation. Every
  // tracked .md there is a committed file an agent fetches over HTTP, but
  // `*.md` above crosses `/` (see globToRegExp), so it swallowed the whole directory: an
  // edit to a served .md routed NOTHING, not even `code`, while every
  // non-Markdown sibling in the same directory routed `frontend`. Both arms
  // below exist because that was measured, not assumed (#2743):
  //
  //   for-agents.md  routed []  — byte-pinned to packages/sdk/src/agent-guidance.ts
  //                               by for-agents-runbook.test.ts AND compared by
  //                               lint:runbook-parity, so it needs the three jobs
  //                               that run that lint, not just frontend.
  //   402.md         routed []  — authored, not generated, and asserted by
  //                               discovery-artifacts.test.ts, which is
  //                               frontend-only. Found while correcting a claim
  //                               that the first arm alone had closed the
  //                               directory; it had closed one file.
  //
  // Ordered specific-then-general, since DOC_EXCEPTIONS is first-match-wins.
  // The general arm is what makes this the DIRECTORY's rule rather than a list
  // of the two files that happen to exist today.
  {
    patterns: ['packages/frontend/public/for-agents.md'],
    surfaces: ['code', 'sdk', 'cli', 'frontend'],
  },
  { patterns: ['packages/frontend/public/*.md'], surfaces: ['code', 'frontend'] },
  // The docs/ sources the frontend SERVES at /docs/*.md (#3346). A doc an
  // agent fetches over HTTP from this origin is served content, not
  // documentation — the same category as the public/ arms above, and the same
  // shape #3287 measured: #3287 edited docs/security/delegation-rail-security-model.md
  // without touching packages/frontend/, routed NOTHING, and
  // served-docs.test.ts went red on dev (#3288). The arm is DERIVED from the
  // generator's ALLOWLIST rather than restated, so a fifth served source
  // routes the moment it is allowlisted; scripts/ci/routing-matrix.test.mjs
  // is the divergence guard — its per-pattern coverage test fails until a
  // source that has never been a fixture gets one, and it runs in the
  // unconditional ci_config_checks job. `code` is set with `frontend`
  // deliberately: the ci.yml gate job exits 0 when code != true BEFORE it
  // reads frontend_checks.result, so an arm naming only `frontend` would
  // still skip the job the served-docs pin test runs in. Like every
  // DOC_EXCEPTIONS arm, its surfaces are SET and the file then falls through
  // to the surface rules, which match nothing under docs/ — so the arm is the
  // whole answer.
  {
    patterns: SERVED_DOC_SOURCES.map((entry) => entry.source),
    surfaces: ['code', 'frontend'],
  },
  // The exit story docs/exit/README.md. Served nowhere, but read by
  // packages/frontend/src/lib/__tests__/non-custody-no-lockin.test.ts — a
  // frontend-only test, so the reasoning is the CLAUDE.md arm's: the file
  // mirrors a contract the frontend suite pins, and an edit that breaks the
  // wording must run the suite that pins it.
  { patterns: ['docs/exit/README.md'], surfaces: ['code', 'frontend'] },
])

/**
 * The root-guard ownership manifest: which job owns each guard that lives
 * outside the tree it polices (#1624).
 *
 * Read from .github/ rather than declared here because it is repo-governance
 * data, like money-path-globs.json and CODEOWNERS beside it — the question
 * "who owns this guard" outlives whichever program is currently asking it.
 * Parsed with JSON.parse to keep this file dependency-free.
 */
export const ROOT_GUARD_MANIFEST_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '.github',
  'root-guard-ownership.json',
)

/** @type {{path: string, jobs: string[], runsVia: string[], reason: string}[]} */
export const ROOT_GUARDS = Object.freeze(
  JSON.parse(readFileSync(ROOT_GUARD_MANIFEST_PATH, 'utf8')).guards,
)

/**
 * One routing rule per manifest entry.
 *
 * `code` is added to every entry's jobs because it is not a job — it is the
 * "some code changed at all" flag every surface rule sets. Keeping it out of
 * the manifest keeps that file about ownership.
 */
export const ROOT_GUARD_RULES = Object.freeze(
  ROOT_GUARDS.map((guard) => ({
    patterns: [guard.path],
    // A manifest path under packages/ is ALSO a package source change, so it
    // keeps routing the workspace-wide runtime-cycle pass (#4763). This rule
    // wins over the packages/* arm below, so a rule that named fewer surfaces
    // than the arm it shadows would NARROW routing — the #2727 failure shape.
    surfaces: [
      'code',
      ...guard.jobs,
      ...(guard.path.startsWith('packages/') ? ['packages'] : []),
    ],
  })),
)

/**
 * Surface rules, first match wins (shell `case` semantics).
 *
 * The cross-surface arms are the interesting ones: a guard that lives outside
 * packages/ but polices a package must trigger that package's job, or a PR
 * that only weakens the guard goes green with the guard never running. Those
 * arms are now generated from the manifest above.
 *
 * `packages` (#4763) is the one flag that is not a package: it means "some
 * workspace source changed", and every `packages/*` arm sets it. It gates the
 * runtime import-cycle pass (`npm run lint:dep-cycles`), which polices all
 * eleven non-backend/core packages at once — so no per-package flag can stand
 * in for it. A PR touching only `packages/frontend/src` must run that pass,
 * and before this flag existed nothing did: `lint:deps` lives in
 * backend_checks, which such a PR never triggers.
 */
export const SURFACE_RULES = Object.freeze([
  {
    // Workflow and root build config can change any job's behaviour, so they
    // force the full matrix rather than a surface.
    patterns: [
      '.github/workflows/*.yml',
      '.github/workflows/*.yaml',
      'package.json',
      'package-lock.json',
      'tsconfig*.json',
    ],
    surfaces: ['code', 'full'],
  },
  // The guards that live outside the tree they police, one rule per entry in
  // .github/root-guard-ownership.json (#1624). These were four hand-written
  // arms; the ownership is data now, and the manifest is the only place it is
  // decided. Position MATTERS, since #2727 registered the first manifest paths
  // that live under packages/<pkg>/: such a path is also matched by the
  // packages/<pkg>/* arm below, so the manifest rule has to come first AND has
  // to name every job it needs — a rule placed here that named fewer jobs than
  // the generic arm would quietly NARROW routing rather than widen it.
  ...ROOT_GUARD_RULES,
  {
    // The shared design system (#3508). Above the packages/* catch-all and
    // beside its siblings: a ui-only change runs the ui job alone (the
    // frontend fans back in through the dependency table).
    patterns: ['packages/ui/*'],
    surfaces: ['code', 'ui', 'packages'],
  },
  {
    // The private ops console (#3515). Above the packages/* catch-all and
    // beside its siblings: an ops-only change runs the ops job alone (frontend
    // and ui fan back in through the dependency table — ops consumes both).
    patterns: ['packages/ops/*'],
    surfaces: ['code', 'ops', 'packages'],
  },
  { patterns: ['packages/frontend/*'], surfaces: ['code', 'frontend', 'packages'] },
  {
    // Haven's domain-proof file (#5263). The backend's test passes these bytes
    // through its own ownership check, and a paywall-proxy test holds them equal
    // to what a running proxy serves. The two packages do not depend on each
    // other, so without this arm a change to the proof format that updates the
    // fixture would never run the proxy's half. Above the generic backend arm.
    patterns: ['packages/backend/src/modules/catalog/__tests__/fixtures/kit-domain-proof.json'],
    surfaces: ['code', 'backend', 'paywall_proxy', 'packages'],
  },
  { patterns: ['packages/backend/*'], surfaces: ['code', 'backend', 'packages'] },
  { patterns: ['packages/sdk/*'], surfaces: ['code', 'sdk', 'packages'] },
  { patterns: ['packages/connect/*'], surfaces: ['code', 'connect', 'packages'] },
  { patterns: ['packages/mcp/*'], surfaces: ['code', 'mcp', 'packages'] },
  {
    // The hosted tools/list snapshot (#4121). qa-agent's eval graders keep a
    // copy of its tool names, and tools.test.ts holds that copy equal to this
    // file. qa-agent does not depend on mcp-server, so the dependency table
    // cannot route it: a snapshot-only change would never run the test that
    // exists to catch it. A file arm, above the generic packages/mcp-server/*
    // arm (first match wins), names both jobs.
    patterns: ['packages/mcp-server/src/tools-list.snapshot.json'],
    surfaces: ['code', 'mcp_server', 'qa_agent', 'packages'],
  },
  { patterns: ['packages/mcp-server/*'], surfaces: ['code', 'mcp_server', 'packages'] },
  { patterns: ['packages/signer/*'], surfaces: ['code', 'signer', 'packages'] },
  { patterns: ['packages/cli/*'], surfaces: ['code', 'cli', 'packages'] },
  { patterns: ['packages/demo-merchant-mcp/*'], surfaces: ['code', 'demo_merchant', 'packages'] },
  {
    // The shared merchant payment core (#4890). The demo merchant consumes it,
    // so the dependency table fans a change here out to demo_merchant too.
    patterns: ['packages/merchant-payments/*'],
    surfaces: ['code', 'merchant_payments', 'packages'],
  },
  {
    // The proxy's check-refusal bodies (#5198). The buyer-side tests in sdk,
    // mcp and mcp-server read this file as their input, and a proxy test holds
    // it equal to what the proxy answers. None of the three depends on
    // paywall-proxy, so the dependency table cannot route it: a proxy change
    // that renames the error and updates this file would go green without any
    // buyer-side test running. A file arm, above the generic
    // packages/paywall-proxy/* arm (first match wins), names all four jobs.
    patterns: ['packages/paywall-proxy/src/__fixtures__/sell-check-refusals.json'],
    surfaces: ['code', 'paywall_proxy', 'sdk', 'mcp', 'mcp_server', 'packages'],
  },
  {
    // The merchant kit's paywall proxy (#4893). It consumes merchant-payments,
    // so the dependency table fans a core change out to this job too.
    patterns: ['packages/paywall-proxy/*'],
    surfaces: ['code', 'paywall_proxy', 'packages'],
  },
  {
    // The shared kernel (#3005). It has its own job now, so it no longer falls
    // to the catch-all below; frontend and backend fan out to it in reverse
    // through the dependency table, which is what runs THEIR suites on a core
    // change.
    patterns: ['packages/core/*'],
    surfaces: ['code', 'core', 'packages'],
  },
  {
    // The private QA harness (#3005). Its job runs the unit tests, not the
    // qa-dev.yml money-flow runner; sdk and signer fan out to it through the
    // table because the tests import both.
    patterns: ['packages/qa-agent/*'],
    surfaces: ['code', 'qa_agent', 'packages'],
  },
  {
    // Any other workspace is not individually routed, so it forces the full
    // matrix. With #3005's two entries this is a residual arm again — every
    // packages/* workspace is named above it.
    patterns: ['packages/*'],
    surfaces: ['code', 'full', 'packages'],
  },
])

/**
 * The package dependency table: which workspace packages consume which
 * (#1625). Read from .github/ for the same reason as the guard manifest —
 * repo-governance data, dependency-free to parse.
 */
export const PACKAGE_DEPENDENCY_TABLE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '.github',
  'package-dependencies.json',
)

/** @type {Record<string, {dependsOn: string[], note?: string}>} */
export const PACKAGE_DEPENDENCIES = Object.freeze(
  JSON.parse(readFileSync(PACKAGE_DEPENDENCY_TABLE_PATH, 'utf8')).packages,
)

/** Job flags that name a package with a CI job of its own, in table order. */
export const PACKAGE_JOBS = Object.freeze(Object.keys(PACKAGE_DEPENDENCIES))

/**
 * Every job that must re-run when `pkg` changes — its dependents, transitively.
 *
 * The table records only DIRECT dependencies, because that is what package.json
 * declares and therefore the only thing that can be checked against reality.
 * The closure is computed here so a chain (a -> b -> c) can never be half
 * expanded in the data, which is the failure mode of pre-expanded fan-out
 * lists: they look right until someone inserts a link in the middle.
 *
 * Exported for tests; cycles are impossible in a package graph and would hang
 * a naive walk, so this one tracks what it has seen.
 */
export function dependentsOf(pkg, table = PACKAGE_DEPENDENCIES) {
  const found = new Set()
  const queue = [pkg]
  while (queue.length) {
    const current = queue.shift()
    for (const [name, entry] of Object.entries(table)) {
      if (!entry.dependsOn.includes(current)) continue
      if (found.has(name)) continue
      found.add(name)
      queue.push(name)
    }
  }
  found.delete(pkg)
  return [...found]
}

/**
 * Fan-out applied after every file has been classified, in order.
 *
 * Derived from the dependency table rather than hand-written. `full` is not a
 * package and not a dependency — it is the directive "run everything", so it
 * fans out to every job the table names, and stays a separate concept from the
 * per-package rules that follow.
 *
 * Order is still part of the contract: `full` first, so the package rules that
 * follow see the flags it set.
 */
export const PROPAGATION_RULES = Object.freeze([
  // `packages` rides along with `full`: "run everything" includes the pass
  // that polices every workspace at once (#4763).
  { when: ['full'], then: [...PACKAGE_JOBS, 'packages'] },
  ...PACKAGE_JOBS.map((pkg) => ({ when: [pkg], then: dependentsOf(pkg) })).filter(
    (rule) => rule.then.length > 0,
  ),
])

/** All eighteen flags false. */
const noSurfaces = () => Object.fromEntries(OUTPUT_NAMES.map((name) => [name, false]))

/** All eighteen flags true — what `workflow_dispatch` forces. */
export function allSurfaces() {
  return Object.fromEntries(OUTPUT_NAMES.map((name) => [name, true]))
}

/**
 * Classify an explicit list of changed paths into the eighteen output flags.
 *
 * `propagationRules` is a seam for tests, not a runtime knob — CI always uses
 * the default. It exists so the characterization matrix can ask "would any
 * fixture actually notice if this propagation rule were deleted?", which is a
 * question you cannot answer from outside without re-implementing the fan-out
 * and thereby testing the copy instead of the original (#1623).
 *
 * @param {string[]} files repo-root-relative paths, as `git diff --name-only` emits them
 * @param {{propagationRules?: typeof PROPAGATION_RULES}} [options]
 * @returns {Record<string, boolean>} every name in OUTPUT_NAMES, always present
 */
export function classifyChangedFiles(files, { propagationRules = PROPAGATION_RULES } = {}) {
  const outputs = noSurfaces()
  const set = (surfaces) => {
    for (const surface of surfaces) {
      if (!(surface in outputs)) throw new Error(`rule names unknown surface: ${surface}`)
      outputs[surface] = true
    }
  }

  for (const raw of files) {
    // Skip blank entries, but match the path EXACTLY as given. Trimming the
    // value used for matching would corrupt a legitimate name with leading or
    // trailing whitespace — harmless when the input was newline-delimited and
    // such a name could not survive the round trip anyway, but wrong now that
    // `-z` delivers paths verbatim (#1638).
    if (!raw.trim()) continue
    const file = raw

    const exception = DOC_EXCEPTIONS.find((rule) => matchesAny(rule.patterns, file))
    if (exception) {
      // Sets its surfaces and then falls through to the surface rules, exactly
      // as the shell arm did by not calling `continue`.
      set(exception.surfaces)
    } else if (matchesAny(DOC_ONLY_PATTERNS, file)) {
      continue
    }

    const rule = SURFACE_RULES.find((r) => matchesAny(r.patterns, file))
    if (rule) set(rule.surfaces)
  }

  for (const { when, then } of propagationRules) {
    if (when.some((name) => outputs[name])) set(then)
  }

  return outputs
}

/**
 * The git command that produces the changed-file list.
 *
 * An absent or all-zero base SHA means there is nothing to diff against — a
 * branch's first push, or a workflow event that carries no `before` — so the
 * whole tree at HEAD counts as changed. That is the conservative direction:
 * everything runs.
 *
 * `-z` is load-bearing, not a flourish (#1638). Without it `core.quotepath`
 * defaults to true and git emits any path containing non-ASCII or control
 * characters in quoted, escaped form — `"packages/frontend/caf\303\251.ts"`,
 * quotes and backslashes included. That string matches no rule, so the file
 * routed NOWHERE and its jobs silently did not run. `-z` turns the output into
 * a NUL-separated list of raw paths, which is also the only separator a path
 * cannot itself contain: a filename may hold a newline, so newline-delimited
 * output is ambiguous even when nothing is quoted.
 *
 * ## Two-dot or three-dot depends on the EVENT (#2727)
 *
 * `BASE_SHA` means two different things depending on what fired the workflow,
 * so one diff form cannot serve both:
 *
 * - **`pull_request`** — `github.event.pull_request.base.sha` is the base
 *   BRANCH TIP, which moves independently of this branch. `git diff A B`
 *   reports every difference between the two trees, so once anything lands on
 *   the base the list includes files this pull request never touched. Measured
 *   on PR #2718: its own diff is 2 files, but the two-dot list was 16, and two
 *   of the inherited files were root `package.json` and
 *   `.github/workflows/ci.yml` — the first SURFACE_RULES arm — so every surface
 *   routed and `CLI checks` ran on a pull request touching no CLI file. The
 *   three-dot form asks the question routing actually wants: what did this
 *   branch change SINCE IT DIVERGED. It needs the merge base to be reachable,
 *   which the `changes` job's existing `fetch-depth: 0` checkout already
 *   provides.
 * - **`push`** — `github.event.before` is the previous tip of THIS branch, and
 *   `A...B` against it would diff from a merge base that is not what happened.
 *   Two-dot is correct there and stays.
 *
 * The direction of the old bug was over-routing, so it cost CI minutes and put
 * unrelated red on pull requests rather than skipping a job. That is the safe
 * direction to have been wrong in, and the reason it survived: nothing failed
 * that should have passed, so nobody looked.
 *
 * ## `--no-renames` is load-bearing in the safe direction (#3346)
 *
 * Without it git rename-detects, and a RENAMED file reports only its new path
 * — the old path disappears from the list. Measured: a tree where
 * `docs/product/account-recovery.md` moves to `docs/security/moved.md` emits
 * one line without the flag and two with it. A served source that is renamed
 * then routes ONLY its new spelling; if the new spelling is not itself
 * allowlisted, the change routes nowhere and the served copy goes stale green
 * — the #3288 shape again. `--no-renames` widens the list (old AND new path),
 * which can only add surfaces, never remove one, so the over-routing cost is
 * minutes and the alternative cost is a silently skipped guard.
 */
export function changedFilesCommand({ baseSha, headSha, eventName }) {
  if (!baseSha || baseSha === ZERO_SHA) return ['ls-tree', '-r', '-z', '--name-only', headSha]
  if (PULL_REQUEST_EVENTS.has(eventName)) {
    return ['diff', '-z', '--no-renames', '--name-only', `${baseSha}...${headSha}`]
  }
  return ['diff', '-z', '--no-renames', '--name-only', baseSha, headSha]
}

/**
 * Render the flags as GITHUB_OUTPUT lines.
 *
 * The value domain is closed to booleans, which is what makes this injection-proof:
 * GITHUB_OUTPUT is parsed line by line, so a value carrying a newline could
 * forge additional outputs. Nothing here is caller-controlled text, and this
 * throws rather than emitting anything that is not `true`/`false` so it cannot
 * quietly become caller-controlled later.
 */
export function formatGithubOutput(outputs) {
  return (
    OUTPUT_NAMES.map((name) => {
      const value = outputs[name]
      if (typeof value !== 'boolean') {
        throw new Error(`output ${name} must be a boolean, got ${JSON.stringify(value)}`)
      }
      return `${name}=${value}`
    }).join('\n') + '\n'
  )
}

function readFileList(source) {
  const raw = source === '-' ? readFileSync(0, 'utf8') : readFileSync(source, 'utf8')
  // Newline-delimited, unlike the git path: this is a human and test
  // affordance, and a NUL-separated list is miserable to hand-produce. That
  // makes it the one input where a line ending can still cling to the path, so
  // strip a trailing CR. Since #1638 stopped trimming the matched value, a CRLF
  // list would otherwise leave `\r` on every entry and route NOTHING — the same
  // silent, unsafe failure this fix exists to remove, relocated.
  return raw.split('\n').map((line) => line.replace(/\r$/, ''))
}

function main(argv) {
  const filesFrom = argv.indexOf('--files-from')

  let outputs
  if (process.env.EVENT_NAME === 'workflow_dispatch') {
    // A manual run is an explicit "test everything" request.
    outputs = allSurfaces()
    console.error('change-classifier: workflow_dispatch — forcing every surface true')
  } else {
    const files =
      filesFrom !== -1
        ? readFileList(argv[filesFrom + 1])
        : execFileSync(
            'git',
            changedFilesCommand({
              baseSha: process.env.BASE_SHA,
              headSha: process.env.HEAD_SHA,
              eventName: process.env.EVENT_NAME,
            }),
            {
              encoding: 'utf8',
              // Roughly three orders of magnitude above the whole tree's worth
              // of path text, so a legitimate diff cannot hit it; a list that
              // did would be a bug worth failing on rather than truncating.
              maxBuffer: 64 * 1024 * 1024,
              // Let git's own warnings reach the job log. The inline shell this
              // replaced streamed them for free; the default 'pipe' would
              // swallow them on the success path.
              stdio: ['ignore', 'pipe', 'inherit'],
            },
            // `-z` output is NUL-SEPARATED and NUL-TERMINATED, so the final
            // element is always empty; classifyChangedFiles skips blanks.
          ).split('\0')
    outputs = classifyChangedFiles(files)
    console.error(`change-classifier: ${files.filter((f) => f.trim()).length} changed path(s)`)
  }

  const rendered = formatGithubOutput(outputs)
  console.error(rendered.trimEnd())

  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, rendered)
  else process.stdout.write(rendered)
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
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`change-classifier: ${error.message}`)
    process.exit(1)
  }
}
