#!/usr/bin/env node
// The `packages/**/*.md` boundary, made explicit (#2088).
//
// ## The gap this closes
//
// `validate-frontmatter.mjs` and `coupling-gate.mjs` enumerate `docs/**` plus
// the four root gravity files — 89 files. Every other Markdown file in the repo
// was outside the docs-quality system ENTIRELY: no `owner`, no `covers`, no
// `last-verified`, never implicated by the coupling gate, skipped by the
// staleness audit, and pointed at by no gate. That is the same shape as the
// `covers: []` blind spot #1993 closed — a system reporting success about the
// part it can see — except one bucket further out, and it has already bitten:
// `packages/qa-agent/README.md` described three legacy-rail QA legs as live
// long after #1986 made all three impossible, and a human found it (#1992).
//
// ## Why this is a manifest and not front-matter in the files
//
// Five of these files are the npm landing pages for `@haven_ai/sdk`, `signer`,
// `mcp`, `connect` and `cli`. A `---` YAML block at the top of a published
// README renders — as a metadata table on GitHub, and as loose text under a
// horizontal rule wherever the renderer has no front-matter plugin. Defacing a
// user-facing artifact to satisfy an internal hygiene gate is the wrong trade,
// so the governance metadata lives here instead: one reviewable place, which is
// what #2088 proposed. The schema is deliberately the SAME four keys as
// front-matter, so a reader who knows one knows the other.
//
// ## The two sets, and why both must be explicit
//
// Every `packages/**/*.md` must appear in exactly one of `GOVERNED_PACKAGE_DOCS`
// or `EXEMPT_PACKAGE_DOCS` — except a path under `GENERATED_MARKDOWN_PREFIXES`
// (#2532), which is excluded from the enumeration before this check runs
// because a generated file has no decision for anyone to make.
// A file in neither is a HARD ERROR naming the file —
// that is the whole point. Making the enforced set bigger was never the fix;
// making the BOUNDARY visible is, so that a new package README cannot land
// silently outside both sets the way these thirteen did.
//
// Scope, stated so a green run is not over-read: this covers `packages/**` only.
// See `boundaryScopeNotes()` for what is deliberately left out and why.

import { globToRegExp } from './validate-frontmatter.mjs'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const STATUSES = new Set(['current', 'research', 'archived', 'record'])

/**
 * Package Markdown brought INTO the docs-quality system.
 *
 * The line drawn: a **package-root README** is a contract. For the five
 * published packages it is literally the npm landing page — the artifact a user
 * reads before installing — and for the three private ones it describes a
 * deployed service, a demo merchant, or the QA harness whose claims about the
 * live rails already went stale once. All eight describe code whose behaviour
 * can drift out from under the prose, so all eight get real `covers:` and become
 * implicable by the coupling gate.
 *
 * ⚠️ `last-verified` here is SEEDED from each file's last commit date, not from
 * a verification pass performed in #2088. Registering a doc is not verifying it,
 * and a rubber-stamped date is worse than a stale one because the weekly
 * staleness audit ranks on it. The first PR the coupling gate implicates is the
 * one that re-reads the body and bumps the date.
 */
export const GOVERNED_PACKAGE_DOCS = [
  {
    doc: 'packages/sdk/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: ['packages/sdk/src/**', 'packages/sdk/package.json', 'packages/sdk/tsup.config.ts'],
    // #4372 part E (2026-10-24, at dev `ee7fdd27`): a FULL re-read, EDITED.
    // The x402 scheme sentence covers both payloads (EIP-3009 on the bridge,
    // erc7710 by `extra.assetTransferMethod`, x402.ts); the manual-retry rule
    // and the MCP/SSE paragraph name `x402RetryHeadersFor` (#3727) — the
    // MCP/SSE paragraph still said BOTH names on every scheme, the #2341
    // defect one site later; the decline paragraph no longer says "before
    // anything is written" (the payment_refusals row, ledger #2945 /
    // migration 086, written through refuse() since #3053);
    // the phase table gained `insufficient_funds` / `funded_but_unsettled` and
    // the nextAction table `retry_with_explicit_context` /
    // `fund_account_or_raise_allowance`, from types.ts and their emitters
    // (budget-scope/refusal-body.ts, agent-payment-status.ts). Re-checked
    // without change: entries, edge exports, idempotency bucket (300 s),
    // tools, config defaults, OpenAPI, resume, error classes. Prior:
    // #2341: re-verified and EDITED (every merchant-retry header instruction,
    // six sites). #2330 made them all say "both names" — correct then, and
    // wrong on erc7710 the moment #2341 scoped the send by scheme. This is the
    // npm landing page, so two of the six are copy-pasteable `fetch` samples a
    // developer would apply verbatim to an erc7710 payment and get HTTP 431.
    // The bridged (EIP-3009) samples keep both names, which is right for them,
    // and now SAY they are bridge-only rather than reading as the general
    // rule. Caught by re-reading a doc the coupling gate listed as advisory —
    // the blocking half only covers contract docs, so nothing would have
    // stopped this shipping. Nothing else re-verified in this pass. Prior:
    // #2330: re-verified and EDITED (the two remaining manual-retry mentions
    // only). #2292 corrected the header example in the resume section; two
    // other spots still told the reader the agent "retries with X-PAYMENT" —
    // the same v1-only instruction #2330 removed from the tool descriptions,
    // and the same defect the epic opened on. Both now name the pair. Nothing
    // else re-verified in this pass. Prior:
    // #2292: re-verified and EDITED (the "Resuming an x402 payment" section
    // only). The manual-retry examples showed the caller making the merchant
    // call and then nothing — which was accurate before this PR and is a
    // silent gap after it, since HavenClient.reportX402MerchantOutcome is now
    // the only way Haven learns that outcome. The header example there also
    // still sent X-PAYMENT alone; corrected to both names, matching the #2289
    // paragraph this same doc already carries two sections below. The rest of
    // the README was NOT re-verified in this pass.
    // #2966 (weekly staleness audit): re-verified, NOT edited — the drift
    // candidates since 2026-09-01 all checked out. The #2933 naming-P1 window
    // and #2908 credential readers are described in the sdk.md playbook, not
    // here; #2965's `parties` is additive beside the documented state fields
    // (types.ts #2960 comments); #2973's `haven_report_settlement_evidence` is
    // in HavenClient and the hosted MCP surface, while this page's five-tool
    // Claude/OpenAI table still matches `havenTools` in src/tools.ts (its
    // sixth entry, `haven_sweep_delegate`, is deliberately absent from the
    // table — the sweep is native, not a tool schema). Exports, header-name
    // rule, idempotency and resume sections re-read against src/client.ts.
    // #3171: the MCP/SSE paragraph gained the unknown-session recovery rule
    // (re-initialize once + same header, only on the merchant's stated
    // settled-nothing guarantee), verified against mcp-merchant-transport.ts
    // deliverPaymentRecoveringSession and its two callers. Nothing else in
    // the README re-verified in this pass.
    // #3173: § Install gained the two-entry paragraph (`@haven_ai/sdk/edge`),
    // verified against package.json exports, tsup.config.ts and edge.ts.
    // #3503: the decline paragraph re-read against `routes/payments.ts` —
    // over-budget is now a 403 delegation_budget_exceeded on POST /payments too.
    // Scope: that paragraph.
    // #3632: the networks table and the four EURe/gnosisscan examples (two
    // pay() samples, the Claude tool sample, the error-handling sample)
    // re-read against core chains.ts and src/tools.ts. Scope: those lines.
    // #4754: the header-name rule re-read against src/x402.ts
    // `x402PaymentHeaderNamesFor` (an x402 v2 payload → PAYMENT-SIGNATURE
    // alone; v1 → both): the x402 scheme paragraph, the authorizeX402 comment,
    // the bridged-leg bullet, the funding_sent paragraph, the MCP/SSE
    // paragraph, and the two resume samples (now `x402RetryHeadersFor`, with
    // its import). Scope: those lines; the rest of the README was NOT re-verified.
    // #5178 (weekly staleness audit, 2026-12-07, at dev `80af7ce70`):
    // re-verified, NOT edited. The tool table still matches `havenTools` in
    // src/tools.ts — six entries, `haven_sweep_delegate` included since #4808,
    // which supersedes the #2966 note above that called it deliberately absent.
    // The v2 header rule (#4754), the resume section, the phase/nextAction
    // tables and the error classes were re-read against src/client.ts,
    // src/tools.ts and src/payment-state.ts; the week's SDK landings (#5086
    // hosted-delivery binding, #5089 stateless-MCP Accept, #5030/#5031
    // stored-challenge and checkout-details refusals) add no claim this page
    // makes. Nothing else re-verified.
    'last-verified': '2026-12-07',
  },
  {
    doc: 'packages/signer/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: ['packages/signer/src/**', 'packages/sdk/src/edge.ts', 'packages/sdk/src/edge-imports.test.ts'],
    // #4372 part I: the WHOLE README re-read at dev 6a0486711 and EDITED. The
    // haven_sign row and the unbound-branch allowlist name the third
    // redemption shape, the three-link [sub grant, parent child, budget]
    // chain (#3330, sdk redemption-guard.ts refuse()); the library has five
    // methods, not six (EdgeSigner in core.ts); the --help pin no longer says
    // "a fifth tool" (five are registered); the direct-payment diagram shows
    // the #3495 compact haven_pay result and the payment_id sign; the
    // trust-model note credits the local allowlist and #3271 binding with
    // what they prove (shape and integrity, not amount or recipient); the
    // Connect Agent 2 paragraph lists the register body field by field
    // (connect api.ts registerSetup) instead of "only" four items, and names
    // the connector's other calls in that file (review round 1, A2).
    // Re-checked unchanged: the five SignerToolName tools, the five version
    // constants and the capability key, SIGN_CONTEXT_TIMEOUT_MS 15 s, the four
    // sign-context routes, RETIRED_BINDING_MEMORY 64, MAX_SETTLEMENT_WINDOW
    // 600 s, the SIWX limits (300 s + 30 s skew, version 1, https, nonce),
    // AUDIT_ROTATE_BYTES 8 MiB, the sidecar paths, the CLI flags and exit 2,
    // the Node >= 22 floor, the consent-hash inputs, HAVEN_X402_BINDING_SIGNER
    // and the account-address keys. The startup timings are #3173's measured
    // numbers, not re-measured. Prior:
    // #3645: EDITED, scope = the network-call paragraph (the task- and
    // sub-budget sign-context reads and the X-Haven-Client header), verified
    // against src/sign-context.ts. Nothing else re-verified. Prior:
    // #3506: EDITED, scope = the haven_sign table row ({ sub_budget_id } form,
    // its result shape, and the "Signs only" list now naming the task-budget
    // child, the sub-budget child and the task/sub-budget close UserOps) and the handshake-derivation sentence (task + sub-budget
    // sign-context constants), verified against consent.ts, capabilities.ts and
    // tools.ts. Nothing else re-verified. Prior:
    // #2515: EDITED, scope = the one connector command example. `@alpha` became
    // `<channel>`, with the sentence beside it still naming `@alpha` as what
    // production hands out. Same reason as the connect README: this file ships in
    // every channel's tarball. Nothing else re-verified. Prior:
    // #2330: re-verified and EDITED (every merchant-header mention). This was
    // the most out-of-date surface found: six spots named X-PAYMENT alone,
    // including two "agent: retry merchant with X-PAYMENT" lines in the
    // orchestration blocks — the literal instruction #2330 exists to remove.
    // The artifact is now "merchant payment header" and the two retry lines
    // name both wire names, matching the tool descriptions this change fixed
    // in packages/signer/src/tools.ts. Nothing else re-verified. Prior:
    // #2243: first real verification pass since #2088 seeded this date. Every
    // claim in the body re-read against `packages/signer/src/**` and rewritten
    // where it had drifted: the tool table (two tools -> the four in
    // `SignerToolName`), the hosted tool name the README used for the x402
    // quote (at the time a never-registered alias for `haven_pay_x402_quote`
    // in `mcp-server/src/tools.ts`; #2394 has since deleted the alias, so
    // only the real name exists — #2395), the
    // `{ payment_id }`-only preferred call (#1263/#1355), the retired
    // `funds Safe -> delegate EOA` leg (#1440/#1986), the entirely absent
    // erc7710 scheme and its local caveat verification (#1455/#1476/#2041),
    // the payer-delegate guard (#1690), the version-compatibility handshake
    // (#1155 — referenced, deliberately NOT restated as numbers, since the
    // constants in `core.ts` are the single source), the Node >= 22 floor and
    // the `npx @haven_ai/connect@alpha` install path. A FALSE SECURITY CLAIM
    // was corrected here and filed as #2242: "the signer makes no network
    // calls", untrue since #1263's authenticated read-only sign-context fetch;
    // #2242 stays open for the same claim's copy in `credentials.ts` JSDoc.
    // The new "What the signer refuses to sign" list is written to the
    // asymmetry the code actually has, not the one the code's own comment
    // claims: the sweep `from` check is unconditional, the `to` check fires
    // only when the local credential carries `safe_address` (`core.ts`,
    // `signSweepAuthorization`). Raised as a blocking `haven-doc-reviewer`
    // finding on this branch and corrected before merge; the same
    // overstatement in that function’s step-2 comment is filed as #2247.
    // NOT re-verified in this pass, and deliberately carried forward
    // unchanged: the "Connect Agent 2 may create the signer credential file
    // locally during setup" paragraph under Custody — it describes
    // `packages/connect`, which is outside this doc's `covers:` and was not
    // read.
    // #2341: re-verified and EDITED (the two flow diagrams only). The erc7710
    // diagram told the agent to retry "setting BOTH PAYMENT-SIGNATURE +
    // X-PAYMENT" — the instruction that produces HTTP 431 on that scheme,
    // sitting directly under the erc7710 haven_submit line. The EIP-3009
    // diagram says the same thing and is CORRECT there, so it is annotated
    // rather than changed, making the pair read as a deliberate contrast.
    // Nothing flagged this file: the coupling gate did not list it, because
    // the commit that broke it did not touch packages/signer/src. Found by
    // sweeping, not by tooling. Rest of the README NOT re-verified.
    // #2423: EDITED, two spots. The install block's `npx @haven_ai/connect@alpha`
    // and the Custody paragraph's second copy of it both stated one channel as
    // THE answer. Since #2423 every "rerun the connector" hint this package
    // prints renders from `HAVEN_CONNECTOR_CHANNEL` (the channel the build was
    // published under), so a snapshot build's README saying `@alpha` would
    // contradict the package's own output. The install block keeps `@alpha` —
    // it IS the production channel and this README is read on npm — and now
    // says to run the command your dashboard shows you and what the package's
    // own hints do; the Custody sentence points at that block instead of
    // repeating the tag. No custody, network or signing claim moved. Rest of
    // the README NOT re-verified.
    // #2908: EDITED, scope = the sweep-destination bullet's credential-key
    // names (account_address first; safe_address/safeAddress read
    // permanently; env HAVEN_ACCOUNT_ADDRESS then the two pre-#2908 names).
    // Rest of the README NOT re-verified.
    // #3172: § "Local audit" re-verified and EDITED (sidecar mode 0600, tighten-before-rotate,
    // in-place tighten, 8 MiB rotation to <path>.1, payload_hash bounded to a
    // 32-byte hash on the schema, a failed audit write never fails a produced
    // signature) against audit.ts, file-mode.ts and tools.ts.
    // Nothing else in the README re-verified in this pass.
    // #3173: new § "Startup, CLI options and the consent screen" verified
    // against cli-args.ts, consent.ts, server.ts, core.ts (lazy x402) and the
    // measured numbers in the PR; nothing else re-verified.
    // #4449: EDITED, scope = the settlement-child paragraph (both settle routes
    // now named) and a new "Every success result names its next step" paragraph,
    // verified against tools.ts, next-step.ts and no-funding-leg.ts. Nothing
    // else in the README re-verified.
    // #4754: the EIP-3009 bridge sequence's retry line re-read against
    // src/tools.ts `retry_headers` (built by the SDK's
    // `x402PaymentHeaderNamesFor`: v2 → PAYMENT-SIGNATURE alone). Scope: that
    // line; the rest of the README was NOT re-verified.
    'last-verified': '2026-11-09',
  },
  {
    doc: 'packages/mcp/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: ['packages/mcp/src/**'],
    // #3996: EDITED, scope = the new § "Per-chain RPC endpoints" (the
    // HAVEN_RPC_URL_<chainId> env map read by resolveHavenClient in
    // src/server.ts, and what wiring one changes on an x402 idempotency
    // collision: a funded delegate resumes, a drained one refuses settled).
    // Nothing else re-verified. Prior:
    // #3645: EDITED, scope = § Audit log (rows only for the backend's
    // MCP_TOOL_NAMES allowlist, named in full), verified against
    // packages/backend/src/middleware/agentToolAudit.ts. Nothing else
    // re-verified. Prior:
    // #3506: EDITED, scope = the haven_submit bullet (sub_budget_id and
    // pendingSubBudgetSignatures[]), verified against src/tools.ts. Nothing else
    // re-verified. Prior:
    // #2366 (part 1): EDITED — one new subsection under § Tools recording the
    // `idempotencyKey` -> `idempotency_key` deprecation window. This is a
    // published package's landing page and the argument is the replay contract
    // on a payment, so the page has to say three things rather than one: the
    // new spelling, that the old one still works and warns, and that sending
    // both with DIFFERENT values is refused with nothing spent. The refusal is
    // the part worth the space — Haven will not guess which replay scope a
    // caller meant, because a wrong guess is a second spend. Written against
    // `packages/mcp/src/tools.ts` on this branch. Scope: that subsection. NOT
    // re-verified: the credential-file section, the Claude Desktop wiring, the
    // consent flow, the audit log, the manual sanity test, or the
    // non-custodial invariant.
    // #2908: EDITED, scope = the credential-file example (`account_address`,
    // with the permanent `safe_address`/`safeAddress` read and the env-name
    // window stated beneath it). Rest of the README NOT re-verified.
    // #3411: EDITED, scope = the same idempotency-key subsection, closing the
    // window it opened: `idempotencyKey` is now refused, not accepted-and-warned,
    // and the "every other Haven wire contract" claim is removed as false (the
    // SDK's own LLM tool schemas and REST /x402/authorize still spell it
    // `idempotencyKey`). Written against `packages/mcp/src/tools.ts` on this
    // branch. Rest of the README NOT re-verified.
    // #5178 (weekly staleness audit, 2026-12-07, at dev `80af7ce70`): EDITED,
    // scope = the § Tools list, which named 16 of the 20 tools the local
    // server registers (`packages/mcp/src/local-tool-contract.golden.json`).
    // Added `haven_send`, `haven_pay_x402`, `haven_pay_mcp_tool` and
    // `haven_sweep_delegate`; the audit-log allowlist paragraph was re-read
    // against `MCP_TOOL_NAMES` in the backend's agentToolAudit.ts and still
    // matches its eight names. The credential-file, consent, RPC-endpoint and
    // idempotency sections were re-read and unchanged. Nothing else re-verified.
    'last-verified': '2026-12-07',
  },
  {
    doc: 'packages/connect/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: ['packages/connect/src/**'],
    // #4372 part G: the WHOLE README re-read at dev b79b112ec (14 commits
    // edited it after 2026-09-21 without moving this date; only #3210 and
    // #3542 left a note) and EDITED.
    // The credential paths are `~/.haven/agents/<slug>/` by default since
    // #3737 (`<agent-id>` only for --bare/--replace without --name); the
    // intro now names every field of the register body (api_key_prefix,
    // setup token, challenge_id, the labels, install_capabilities) and the
    // X-Haven-Client header (createConnectApiClient requests only, not the hosted probes), per api.ts; the doctor table gains `parked` (#1915); the runtime-unknown
    // detail is quoted as the code writes it; the #3412 refusal accepts
    // --name (#3799) and names each pair; "the superseded-agents revoke on
    // the setup screen" is gone (#3830 removed it); the default slug comes
    // from deriveServerSlug; `haven-signer` is a refused slug too. Re-checked
    // unchanged: the backticked identifiers, each searched for in
    // packages/connect/src with `git grep -F` (those not found there are
    // file names, backend/SDK fields or placeholders), the runtime
    // registry, doctor levels and check ids, teardown and prune JSON, the binding record, run_mode,
    // the retired-agents report and its 404 tolerance, slug rules,
    // DEFAULT_CONNECTOR_CHANNEL 'alpha', the override markers, publish.yml's
    // five-package dev channel, and the dashboard labels the page names.
    // Prior:
    // #3542: EDITED, scope = the "dashboard offers the revoke" paragraph (the
    // dashboard revoke now also ends the budget with one owner signature).
    // Nothing else re-verified. Prior:
    // #3210: EDITED, scope = the `--doctor` / `--repair` section's runtime-flag
    // paragraph and the added flagless `--doctor` example (`--runtime` optional
    // for `--doctor`, required for `--repair`). Nothing else re-verified. Prior:
    // #2515: EDITED, scope = the command examples only. Every
    // `npx @haven_ai/connect@alpha` became `@haven_ai/connect@<channel>`, and the
    // paragraph under the first example now defines `<channel>` as a placeholder
    // like the `hv_setup_...` token beside it. This file is in the package's
    // `files` array, so it is the npm landing page for EVERY channel's tarball —
    // a `@dev` snapshot was telling its tester to install production. Behaviour,
    // the doctor/repair text and the override section unchanged. Prior:
    // #2425: EDITED, scope = one closing paragraph appended to the #2424 section,
    // linking the repository runbook docs/operations/package-dev-channel.md (the
    // merged-to-dev `@dev` loop and its owner steps) as the counterpart to the
    // no-merge override loop. Absolute GitHub URL because this file ships to
    // npm, where a relative repo path resolves to nothing. Nothing else
    // re-verified. Prior:
    // #2424: EDITED, scope = two places. (a) A new closing section, "Installing
    // an unpublished signer / SDK / MCP build", written against the
    // runtime-spec override this branch adds (the three variables, the
    // hash-keyed directory, the loud setup line, the sidecar/wrapper records,
    // the `runtime_spec_override` doctor finding, the malformed-value refusal,
    // and the no-override byte-for-byte guarantee); (b) one parenthetical in
    // the `--doctor` paragraph pointing at it. Nothing else re-verified.
    // Prior: #2423: re-verified and EDITED (the `--rekey` phase-two instruction only).
    // The page showed `npx @haven_ai/connect@alpha --rekey-finish` as the line
    // to run, which is right for a production install and wrong for any other
    // channel; since #2423 the connector derives that command from the npm
    // dist-tag it was published under, so phase one prints the correct one and
    // the page now says to prefer what the tool printed. The `--doctor` and
    // `--setup` examples were left alone deliberately: they are entry points
    // with no prior phase to quote, so they rely on the general caveat already
    // stated once at the top of the file. Nothing else re-verified. Prior:
    // '2026-09-01' carried no provenance note.
    'last-verified': '2026-10-24',
  },
  {
    doc: 'packages/cli/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: ['packages/cli/src/**'],
    // #2525: re-verified and EDITED — a new § *For agents and scripts* records
    // the `--json` contract (one JSON value on stdout, prose on stderr, on every
    // command including refusals), the six exit codes with what a caller should
    // do about each, why a 401 resolves to 3 rather than 4, and `haven guide`.
    // Install, Config and Custody were re-read against the code and are
    // unchanged. Usage was EDITED — two lines: `haven guide`, and a trailing
    // comment on `haven whoami` naming what it now returns. (The first draft of
    // this note said Usage was "re-read and unchanged", which was false of the
    // one section it had edited — haven-doc-reviewer @ 514a2cc5.) The opening
    // "companion to the dashboard" framing is #2536's to rewrite, not this
    // issue's. Scope: those sections and this date.
    // #2590: re-verified, NOT edited — and the re-verification IS the finding.
    // This README already documents both things `--help` got wrong: `agents
    // connect` with its four flags and `--run` (§ *`haven agents connect`*),
    // and the browser-approved default login (§ *Signing in without a password
    // (#2526)*, which states plainly that `haven login` starts a browser flow
    // by default and never asks for a password). So #2526 and #2527 each
    // updated this file and neither updated `helpText()` in
    // `packages/cli/src/args.ts` — one surface of the same package, in the same
    // PRs, silently left behind, and an agent found it before we did (#2538's
    // cold run). Nothing here needed changing; the guard added under #2590 pins
    // `helpText()` against `COMMANDS` so the two cannot diverge again. Scope:
    // the login and `agents connect` sections, re-read against `commands.ts` on
    // this branch. NOT re-verified: Install, Config, Custody, the `--json`
    // contract, the exit-code table, or the SIE export section. Prior:
    // '2026-09-04' — see the #2525 note above.
    // #2536: EDITED — the opening framing and the section order. It said "a
    // terminal-native, scriptable companion to the Haven dashboard — used
    // alongside the web app, not instead of it", which stopped being true when
    // C1/#2526 and C2/#2527 landed: an agent drives the setup end to end up to
    // the steps needing a human signature. Restructured agent-first (a new
    // § *Setting Haven up as an agent*; § *Usage* retitled as the full command
    // surface), with the `--json` contract and exit codes POINTED AT rather
    // than restated — § *For agents and scripts* owns them and a second copy is
    // what drifts. Two corrections while there: the usage block showed
    // `haven login --email` as the only form (bare `login` has been the device
    // flow since #2526 — the same defect #2590 fixed in `--help`), and the
    // `--api` note now says the default is Haven's hosted PRODUCTION backend,
    // so an omitted flag connects somewhere real and wrong rather than failing.
    // The npx path is recorded as measured, not asserted (clean directory,
    // 2026-09-06): @alpha and the bare form both 0.1.34-alpha.0, @dev the
    // snapshot — the bare form matching is the owner's `latest` decision
    // working end to end. The byte-pinned agent-facing section (#2533) is
    // untouched. Scope: the opening, § Install's npx paragraph, the new section
    // and § Usage's title and auth block. NOT re-verified: § For agents and
    // scripts' contract, the exit-code table, the SIE export section, Config or
    // Custody.
    //
    // Follow-up in the same PR, on a haven-doc-reviewer finding: the CLI's own
    // `--help` banner (`args.ts:117`) STILL said "terminal-native companion to
    // the Haven dashboard" — the exact framing this entry calls retired. So the
    // README was corrected and the line a user or agent actually sees first was
    // left behind, which is the #2590 defect class reopening in the same file
    // two edits later. Rewritten, and `commands.test.ts` now asserts the
    // retired phrase is ABSENT as well as asserting the new one, so it cannot
    // return quietly. `args.ts` is inside this doc's own `covers:` glob, which
    // is how the gate reached it.
    //
    // Named rather than hidden: the `--api` default now has FOUR prose homes —
    // `helpText()` (#2590), the SDK runbook (#2591), this README's new section,
    // and § Config. All four agree today; a change to the real default would
    // need all four. That is the shape #2590/#2591 exist to prevent, and it is
    // recorded here rather than claimed solved. Prior: '2026-09-06' — see the
    // #2590 note above.
    //
    // 2026-10-10 pass (#3645): the WHOLE README was re-measured at dev
    // `22f49edd`, the exit-code table included, so the "NOT re-verified" list
    // above no longer applies. Follow-up in the same PR: exit-code row 4's
    // lead was false for a device login the human denied (exit 4, no session
    // yet), and its list of CLI-side refusals read as complete; both fixed.
    //
    // #4372 part K: the WHOLE README re-read at dev fb2da6b92 against
    // `haven --help` (built from this tree) and `src/commands.ts`, and EDITED.
    // `haven whoami` prints the email and name only; session expiry and the
    // API URL come only under `--json` (run against a local stub backend).
    // "A failure is always { ok: false, error }" had one exception: an
    // `agents connect --run` refusal exits 4 with the run object, the
    // connector's error under `outcome.error`. A device-code session also
    // cannot run `wallets rename` or `activity export --format sie`: their
    // routes are not in `OWNER_CLI_ALLOWED_ROUTES`, and the 401 exits 3.
    // `HAVEN_EMAIL` alone switches `haven login` to the password path. The
    // usage block gains `--expires`. Prior: '2026-10-10' (see above).
    // #5269 (weekly staleness audit, 2026-12-28, at dev `a9cfa051c`):
    // re-verified, no edit. The usage block's commands match `COMMANDS` in
    // src/commands.ts — `contacts list` is the only contacts verb (#4662 makes
    // `contacts add`/`remove` refuse with exit 4, errors.ts); #5116 reworded
    // the printed approval links to name the user's browser, and changed no
    // documented flag or exit code.
    'last-verified': '2026-12-28',
  },
  {
    doc: 'packages/mcp-server/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: ['packages/mcp-server/src/**'],
    // #4372 part E (2026-10-24, at dev `ee7fdd27`): a FULL re-read, EDITED.
    // The signer list gained `haven_sign_siwx` (signer/src/tools.ts); a line
    // after the table names the 29-tool snapshot and the nine tools the
    // table omits; the `haven_pay` paragraph states the #3495 compact result
    // and its `haven_sign` next step (state-direct-recovery.ts); a paragraph
    // after the paid-MCP steps scopes the diagram to the EIP-3009 bridge and
    // states the erc7710 shape (catalog-purchase.ts: `haven_sign`, no
    // `payment_header`) and the optional merchant context (contracts.ts,
    // #1307); Run no longer says `npx @haven_ai/mcp-server` — the package is
    // private (package.json; `npm view` answers E404). Review round 1: Run
    // builds `packages/core` first (on a fresh `npm ci` the mcp-server build
    // cannot resolve `@haven_ai/core` until core's dist/ exists) — build,
    // start and `GET /healthz` 200 run by hand; the erc7710 sentence says the
    // signer fetches the settlement child by payment_id and signs it. Prior:
    // #3506: EDITED, scope = the haven_submit table row (POST /sub-budgets/:id/submit
    // with sub_budget_id, exactly one id), verified against
    // tools/state-direct-recovery.ts. Nothing else re-verified. Prior:
    // #2330: re-verified and EDITED (the two merchant-header mentions only).
    // The sequence diagram and the signer paragraph both named X-PAYMENT alone
    // while the hosted server has relayed both wire names since #2289. Scope:
    // those two lines; the rest of the README was NOT re-verified.
    // #2966 (weekly staleness audit): re-verified and EDITED — the x402 paid
    // MCP tool flow (sequence diagram + step 3) now records the #2971
    // fail-closed settlement-evidence gate ("settled" means verified on
    // erc7710) and the #2972 `haven_report_settlement_evidence` remedy, which
    // the tool table already listed. Tool names checked against the registered
    // set in src/tools/**; Run env names and endpoints checked against
    // src/cli.ts and src/http.ts. Rest of the README re-read, unchanged.
    // #3413 (weekly staleness audit, 2026-09-30, at dev `5b5bd059`):
    // re-verified, no edit. The tool table's 18 rows match the registered set
    // composed in src/tools.ts (state-direct-recovery, catalog-purchase,
    // plain-http-x402, paid-mcp-completion, task-budgets); the six tools the
    // table omits (`haven_send`, `haven_quote_mcp_tool`,
    // `haven_quote_catalog_purchase`, `haven_prepare_catalog_purchase`,
    // `haven_resume_x402_payment`, `haven_verify_receipt`) all predate the
    // last verification — an editorial selection, not staleness. The #3423
    // compact-receipts row, the #3475 eip3009 settlement row and the settle
    // semantics (`DELIVERED_UNSETTLED` / `SETTLEMENT_PENDING` /
    // `next_action: check_status_later`, paid-mcp-completion.ts) match HEAD;
    // `createHostedHavenClient` still throws on a delegate key; the Run
    // endpoints are as written (`POST /v1` Bearer-authenticated, `GET
    // /healthz` unauthenticated per http.ts).
    // #4754: the paid-MCP sequence's tools/call line re-read against the SDK's
    // `deliverPayment` → `x402PaymentHeaderNamesFor` (v2 → PAYMENT-SIGNATURE
    // alone; v1 → both). Scope: that line; the rest of the README was NOT re-verified.
    // #5111 (weekly staleness audit, 2026-11-30, at dev `842ac5a3e`):
    // re-verified, no edit. The table's 20 rows plus the nine named omissions
    // still add up to the 29 tools pinned in src/tools-list.snapshot.json; the
    // #5096 X-PAYMENT-as-v1-only wording matches the sequence diagram's
    // "PAYMENT-SIGNATURE; X-PAYMENT too only for an x402 v1 payload"; the
    // #5089 Accept-on-every-MCP-request and #5086 stored-endpoint binding
    // changed the transport, not a claim here; `createHostedHavenClient` still
    // throws on a delegate key; Run's endpoints are as written (POST /v1
    // Bearer-authenticated, GET /healthz unauthenticated, http.ts).
    // #5269 (weekly staleness audit, 2026-12-28, at dev `a9cfa051c`):
    // re-verified, no edit. The table's 20 rows plus the nine named omissions
    // still add up to the 29 tools in src/tools-list.snapshot.json. #5199's
    // `call_failed` outcome and #5241's `ACCEPTED_OUTCOME_IS_CALL_FAILED` /
    // `ACCEPTED_OUTCOME_NOT_A_DELIVERY` refusals are as the plain-HTTP section
    // says (tools/plain-http-x402.ts); #5249/#5252/#5256 changed the catalog
    // quote hand-off, not a claim here.
    'last-verified': '2026-12-28',
  },
  {
    // The private operations console (#3515). Its README documents the env
    // registry, the sign-in handoff contract and the token-storage rules —
    // prose whose claims the source can drift out from under, so it is a
    // contract like the other private-package READMEs.
    doc: 'packages/ops/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: [
      'packages/ops/src/**',
      'packages/ops/next.config.ts',
      'packages/ops/package.json',
      'packages/ops/scripts/render-smoke.mjs',
    ],
    // Registered at the scaffold's own build (#3515); the coupling gate's
    // first implicated PR re-reads the body and bumps this date.
    // #4372 part K: the WHOLE README re-read at dev fb2da6b92 and EDITED.
    // Doc health reads a build-time JSON, not `/ops/*`; "everything visual
    // comes from @haven_ai/ui" was false (the sign-in card's backend picker
    // is a native <select>); http is allowed for every loopback host, not
    // only `localhost` (`LOCAL_HOSTNAMES`); the CSP's font-src is
    // `'self' data:`; the fragment scrub runs in an effect while the client
    // root renders nothing, not "before the first render"; the prod banner
    // is the shell's, on signed-in pages. Checked unchanged: the error codes
    // (`SIGN_IN_ERRORS`), origin-keyed tokens, the 401 drop in `opsFetch`,
    // sign-out clearing every token, `VERCEL_ENV=preview` stripping prod,
    // `OPS_REDIRECT_ORIGINS`, audit rows on every `dataRead` and on reveal,
    // and the render smoke's steps, `OPS_SMOKE_CHROMIUM` and its blind spot.
    // Prior: '2026-10-02' (the scaffold registration above).
    'last-verified': '2026-10-25',
  },
  {
    // The #1992 file. Its prose is mostly about BACKEND behaviour — which
    // payment routes refuse what, on which rail — so pinning it to its own
    // `src/**` alone would have missed the exact drift that motivated #2088.
    doc: 'packages/qa-agent/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: [
      'packages/qa-agent/src/**',
      'packages/backend/src/routes/payments.ts',
      'packages/backend/src/rails/execution-rail.ts',
      '.github/workflows/qa-dev.yml',
    ],
    // #2756: the over-budget discriminator paragraph re-read against
    // `delegation-authorize.ts` and corrected — both x402 legs refuse at a
    // pre-check before the REDEMPTION, not "before any chain call" (the
    // pre-check is itself an `eth_call` against the enforcer's storage), and
    // the revert-reason discriminator applies to `over-budget-refused` alone.
    // The body was also edited substantively by #2753 while this date said
    // 2026-08-27; a manifest entry is this file's equivalent of a chain, so it
    // drifts the same way a `last-verified` does. Scope: that paragraph and
    // the scenario-table rows it names. Nothing else in that README re-read.
    // #3503: the over-budget rows and discriminator paragraph re-read against
    // `routes/payments.ts` — `over-budget-refused` is now refused at the period
    // pre-check (typed 403), so no live leg watches the enforcer revert. Scope:
    // those rows, that paragraph and the "Still uncovered" note.
    // #3655: the balances-check paragraphs re-read against the automatic CDP
    // Base Sepolia faucet exception, including the API-key-only/no-wallet-secret
    // credential boundary. Other QA scenario prose was not re-read.
    // #3836: the balances-check paragraph re-read against the merchant
    // settlement-wallet faucet top-up (below-target trigger, 0.002 ETH target).
    // Other QA scenario prose was not re-read.
    // #3896: the balances-check paragraph re-read against the raised 0.004 ETH
    // merchant target. Other QA scenario prose was not re-read.
    // #4372 part G: the WHOLE README re-read at dev b79b112ec and EDITED. The
    // evals runner has two lanes (QA_EVAL_ADAPTER, #3959); qa-dev.yml runs
    // post-deploy, nightly and on dispatch, not on dispatch alone; the local
    // recipe builds the signer too, as the workflow does (the hosted-MCP leg
    // imports its dist); loadQaConfig requires two vars and the rest skip
    // their legs; the scenario list names the erc7710 sibling and the
    // budget-authority legs. Re-checked unchanged: SCENARIOS order, the
    // over-budget legs' 403/remaining/control assertions, revert-reason.ts
    // deleted, the seed's routes, reuse statuses, SEED_* defaults and output
    // block, the 410 on POST /user/safes, the balances faucet and cron.
    // #5111 (weekly staleness audit, 2026-11-30, at dev `842ac5a3e`):
    // re-verified, no edit. SCENARIOS still opens with the three direct legs
    // plus the erc7710 sibling and then the delegation-rail legs (src/run.ts);
    // the three budget-authority legs still exist by name
    // (src/scenarios/{task-budget-lifecycle,sub-budget-redemption,merchant-locked-budget}.ts);
    // loadQaConfig still requires exactly QA_HAVEN_API_URL and QA_PAYMENT_TO;
    // qa-dev.yml still passes QA_REQUIRE_ALL_LEGS from the repo variable;
    // qa:balances, src/balances-cli.ts and the 0.004 ETH merchant target are
    // unchanged; the seed's SEED_* table and the 410 on POST /user/safes hold.
    'last-verified': '2026-11-30',
  },
  {
    doc: 'packages/demo-merchant-mcp/README.md',
    owner: '@d-hinders',
    status: 'current',
    // #3170: the README states the hosted relay's 500-character window, so a
    // change to that slice must re-implicate it.
    covers: [
      'packages/demo-merchant-mcp/src/**',
      // #4890: the receipt the README describes is built in the shared core.
      'packages/merchant-payments/src/**',
      'packages/mcp-server/src/tools/paid-mcp-completion.ts',
      'packages/sdk/src/x402.ts',
    ],
    // #2403: the § "Extensions echo" fixture paragraph re-verified and EDITED.
    // It enumerated the echo-rule tests as a fixed list of four; #2401 made it
    // five and #2403 adds more, so the sentence now names the BRANCHES pinned
    // and points at the two describe blocks instead of carrying a count that
    // goes stale on the next added test. The three refusal strings and the
    // 402 shape the section quotes are now pinned by tests at the HTTP
    // boundary (src/http.test.ts), so the section's claims are test-backed
    // rather than capture-backed. Scope: that paragraph only; the rest of the
    // section was re-read against assertExtensionsEchoed and is accurate.
    // Same-day as #2383, so the date below does not move.
    // #2383: re-verified and EDITED (new § "Extensions echo" plus one bullet
    // under "What It Demonstrates"). #2361/#2364 made the merchant advertise a
    // `haven-demo` extensions object in every 402 and refuse any payment that
    // fails the x402 v2 echo rule (version cross-check first, then subset
    // containment: append allowed, delete/overwrite refused) — and this README
    // said nothing about it, so a fixture author learned the rule from the
    // refusal. The section is written from `assertExtensionsEchoed` and
    // `DEMO_MERCHANT_EXTENSIONS` in src/x402.ts, and the three refusal strings
    // it quotes were captured from the running merchant, not transcribed from
    // the issue. Nothing else in the README re-verified in this pass (the
    // Products table, hosted URLs and Run sections were read only far enough
    // to place the section).
    // #3170: the paragraph after the reason-code catalog (erc7710 submit
    // revert = payer-side decision; the wrapper-is-not-proof rule) added and
    // verified against x402.ts isContractRevert and its tests; the #2979
    // catalog paragraph re-read, not edited. Nothing else re-verified.
    // #3171: new § "Sessions: unknown-session 404, idle TTL, and what a
    // redeploy does" verified against http.ts (SESSION_NOT_FOUND_RECOVERY,
    // SESSION_NOT_FOUND_MESSAGE, DEFAULT_SESSION_IDLE_TTL_MS, sweepIdleSessions)
    // and http-session-restart.test.ts. Nothing else re-verified.
    // #4372 part G: the WHOLE README re-read at dev b79b112ec and EDITED. The
    // product table gains vpn_legacy (EIP-3009 only, #1441); the list_products
    // metadata list names the fields the tool emits (no resource_url there;
    // hosted_urls is the discovery document's); settlement_method orders the
    // 402's accepts rather than choosing one option, and Haven's clients DO
    // read extra.assetTransferMethod (the #1450 rule,
    // selector from #1453); the invoice text
    // is English by default (#1550); backend /demo/mpp/* is retired (#1328);
    // the echo-helper list names skip-settle-guard.test.ts. Re-checked
    // unchanged against src and the live dev/prod discovery documents and
    // /healthz: prices, the extensions echo rule and its three strings, the
    // session 404 and 30-minute TTL, the readiness gate's 503 body and 15 s
    // cache, the #3170 revert split and its 120/500-character caps, the
    // DelegationManager pin, the skip-settle guard and migration 102.
    // #4853: new § "Stripe recording" verified against src/stripe.ts,
    // src/stripe-reconcile.ts, src/reconcile-cli.ts, src/products.ts
    // (`stripeRecording`, `productReceivingAddress`) and src/http.ts (the
    // /healthz `stripe` block, the fire-and-forget recording), plus
    // stripe.test.ts / stripe-recording.test.ts / stripe-reconcile.test.ts.
    // EDITED: the settlement-paths table's "Receives the USDC" row, the
    // "no product's does today" sentence (one does now), the /healthz endpoint
    // description, and a "What It Demonstrates" bullet. The Stripe parameters
    // and the two API versions were re-read from
    // docs.stripe.com/payments/machine/x402 on 2026-11-16. The optional
    // STRIPE_PREVIOUS_DEPOSIT_ADDRESS and its operator note were verified
    // against src/stripe.ts and src/x402.ts. Nothing else re-verified in this
    // pass.
    // #4854: ADDED § "What we learned from Stripe sandbox (#4854)" and one
    // sentence in § "Reconciliation". Stripe and RPC behaviour there is what a
    // sandbox run on 2026-11-16 observed, not a repository measurement; its
    // code claims (the recorder, `findRecorded`, the single `getLogs`, the
    // previous-address recovery path) were verified against src/stripe.ts,
    // src/stripe-reconcile.ts, src/x402.ts and src/http.ts at c7a779d59.
    // #4866: EDITED § "Stripe recording" (the verdict, the new log lines and
    // /healthz counters, the current-address rule), § "Reconciliation" (the
    // windows, the report arrays, the exit-code table), the /healthz paragraph,
    // a § "Coinbase facilitator" bullet (the recovery search's windows), and
    // the #4854 section's "Not yet handled" paragraph and 200-block note,
    // rewritten to say what #4866 changed. Verified against src/stripe.ts,
    // src/stripe-reconcile.ts, src/reconcile-cli.ts, src/log-range.ts,
    // src/cdp.ts and src/http.ts. Nothing else re-verified in this pass.
    // #4880: ADDED "What the record carries" and "The receipt number is
    // derived from the transaction" to § "Stripe recording", a
    // § "Reconciliation" bullet, and the `description` / `receipt_url` rows in
    // the #4854 sandbox table. The two rows are a sandbox probe on 2026-11-17,
    // not a repository measurement; the rest was verified against
    // src/stripe.ts, src/invoice.ts, src/stripe-reconcile.ts and src/http.ts.
    // Nothing else re-verified in this pass.
    // #5111 (weekly staleness audit, 2026-11-30, at dev `842ac5a3e`):
    // re-verified, no edit. The Sales-account section's three states, the
    // half-set table and the report/retry rules match src/sales.ts and
    // src/http.ts; #5093 moved the "appears on the Sales account" decision
    // into `salesAccountRoute` (src/products.ts) without changing which
    // products the committed fixture offers, so the "Field Notes and, with
    // Stripe recording on, the joke" sentence still holds; #5101's
    // buyer-other-than-the-owner paragraph matches the same rule; the
    // #5069/#5075 payment-gate section matches src/http.ts and
    // src/products.ts; the discovery document at /.well-known/x402 is
    // src/kit-discovery.ts as written.
    'last-verified': '2026-11-30',
  },
  {
    // The merchant kit's paywall proxy (#4891). Its README is the merchant's
    // path from clone to a first paid call, so its claims about the settings,
    // the discovery document and the answers the proxy gives are pinned to the
    // code that produces them.
    doc: 'packages/paywall-proxy/README.md',
    owner: '@d-hinders',
    status: 'current',
    covers: [
      'packages/paywall-proxy/src/**',
      'packages/paywall-proxy/package.json',
      'packages/paywall-proxy/products.example.json',
      'packages/paywall-proxy/.env.example',
      // #5007: the container image. The README's run step is the image's
      // `docker run`, so a Dockerfile change re-checks the prose that tells a
      // merchant how to run it — the paths it sets, the volume, the non-root
      // user and the one-process-per-store rule.
      'packages/paywall-proxy/Dockerfile',
      'packages/paywall-proxy/Dockerfile.dockerignore',
      // #5159: the test buyer. The README's section on it quotes the script's
      // output and lists what it refuses, so a change to the script re-checks
      // that prose.
      'packages/paywall-proxy/test-buyer/**',
    ],
    // Registered with the README's first version (#4891): the settings table,
    // the discovery document's fields and the answer table were written against
    // src/config.ts, src/discovery.ts and src/handler.ts in the same PR.
    // Re-verified 2026-11-20 (#4985): Step 1 now turns Sales on and takes the
    // Sales account's receiving address, the key row names Sales → Setup →
    // Sales keys, Step 6 says a payment from the merchant's own agent is not a
    // sale, and .env.example carries the same corrections.
    // Re-verified 2026-11-20 (#5006): the Step 4 tables, the discovery-field
    // table and the demo table say which settings now have defaults
    // (`RPC_URL` on Base Sepolia, `ENDPOINT_NAME`, `ENDPOINT_DESCRIPTION`,
    // `SALES_OUTBOX`) and what they are, and the `started` line's `rpc` field
    // is documented.
    // Re-verified 2026-11-20 (#5007): § "Run it as a container" is new and was
    // written against packages/paywall-proxy/Dockerfile and
    // Dockerfile.dockerignore — the two paths the image sets, the `/data`
    // volume, the non-root user, the one-process-per-store rule and the backup
    // rule. The rest of the README was not re-read in this pass; #5009
    // restructures it.
    // Re-verified 2026-11-20 (#5008): the README gains the `check` section
    // (one line per check, what each line means, and that it runs with the
    // proxy stopped), and Step 5 points at it before the proxy starts.
    // Re-verified 2026-11-20 (#5009, licence paragraph only): § Licence gives
    // a pilot merchant permission to run and modify the kit to evaluate Haven,
    // with no written step; `package.json` still says "UNLICENSED".
    // Re-verified 2026-11-21 (#5009): the README opens with an eight-step
    // Quickstart that runs the #5007 container image; the old Steps 1-6 became
    // reference sections below it ("Running from source" keeps the Node path),
    // and the optional, receipt and sales-reporting tables moved under
    // Reference → All settings. Every earlier sentence survives or is listed
    // as corrected in the PR.
    // Re-verified 2026-11-23 (#5058): the Quickstart's `docker run` examples
    // and § "Run it as a container" pin `dev-<short-sha>` (no `pilot*` tag
    // exists until the first `dev → main` promotion), name the package page
    // where the tags are listed, and state the pilot-if-listed-else-dev rule;
    // the Apple Silicon sentence adds `--platform linux/amd64`; prerequisite 1
    // drops the "On Base, both use production" clause and names the dev
    // backend origin for `HAVEN_SALES_URL`, as does `.env.example`. The tag
    // rule itself (scripts/ci/paywall-proxy-image-tags.mjs) is unchanged.
    // Re-verified 2026-11-23 (#5059): § "Coinbase developer keys" gains the
    // portal link, the key type, the settings Haven's key was created with in
    // #4852, which value is the id and which the secret, and the env-file and
    // Railway-variable notes; § "Host it on Railway" is new and was checked on
    // a Railway service on 2026-11-23 (the two-line Dockerfile and the
    // inherited `VOLUME`, the injected `PORT`, the volume's root ownership and
    // `RAILWAY_RUN_UID=0`, the redeploy rule, the multi-line variable);
    // § "A buyer for the first paid call" is new; Quickstart steps 2, 7 and 8,
    // the `PRODUCTS_FILE` row, the `CDP_*` rows, the `coinbase key` check row
    // and the demo table point at them. The Coinbase portal itself was not
    // opened in this pass: the settings are #4852's record, and the section
    // tells the merchant to check each on the page.
    // Re-verified 2026-11-24 (#5073, the cold run of this README): the
    // Quickstart names the dev dashboard and warns off production, step 7 forks
    // into a quick tunnel (test only), your own host and Railway, and step 8
    // lists the buyer's four prerequisites; § "Which tag to pin" is new, and its
    // newest-tag command was run against the registry on 2026-11-24;
    // § "How a paid call reaches your API" is read from `forward.ts`
    // (`upstreamUrl`, `STRIPPED_REQUEST_HEADERS`, `buildUpstreamHeaders`) and
    // `handler.ts` (`subPath`); § "Log output" from `log.ts`, the core's
    // `console.error` / `console.warn` calls and `@x402/core` 2.29.0's
    // `logExtensionResponsesHeader`; the `sales key` row quotes `check.ts`'s
    // 401, 400 and 429 texts. The Railway trial message and the UUID key id
    // are the cold run's observations, not re-run here.
    // Re-verified 2026-11-26 (#5097, the Railway cold run of this README): the
    // recipe was followed end to end on a Railway service with image
    // dev-21cff2c (paid call, sale report 201, Products tab filled).
    // § "Host it on Railway" gains numbered steps (project, volume, domain
    // before `PUBLIC_BASE_URL`, variables with the staged-change note, `check`
    // as a one-off `CMD ["check"]` deploy, then the proxy, then the healthcheck,
    // replica and sleep settings), and the volume and redeploy notes say what
    // that run checked; Quickstart step 5 sends a Railway merchant there rather
    // than to a local `.env`; § "The Sales account and its receiving address"
    // gains the Products tab and the product list address (read from
    // merchant-catalogue.ts `RETIRE_ALL_PRODUCTS_SQL` and the Setup tab);
    // prerequisite 3 names a no-key echo upstream for a first call. The Railway
    // dashboard wording is from Railway's docs pages on 2026-11-26, not from
    // the dashboard itself.
    // Re-verified 2026-11-28 (#5108, the first paid inference run): the `check`
    // table gains the `upstream` row and its example output line, *All settings*
    // gains `UPSTREAM_CHECK_PATH`, *You monitor* gains `empty_answer`, the
    // reasoning-model caveat is general (hidden reasoning counts toward the cap,
    // and a streamed answer is not inspected), and the Railway recipe's step 1
    // says `railway init` links the folder and every later `railway up` must run
    // from it. The `upstream` row's texts are read from `check.ts`'s
    // `checkUpstream`; the event's fields from `handler.ts`'s `logEmptyAnswer`.
    // Re-verified 2026-12-05 (#5129): § "Path parameters" is new and was read
    // from `products.ts` (`readRoutePath`, `routeIdentity`, `routesOverlap`,
    // `refusedParameter`), `handler.ts` (`refuseInvalidPathParameter`, the
    // literal-first match and the 405/`OPTIONS` answer) and `discovery.ts`
    // (`listedRoute`); the `products[].route` row, the discovery `products[]`
    // row, Quickstart step 5 and the answer table's `invalid_path_parameter`
    // row point at it.
    // Re-verified 2026-12-05 (#5130): § "Free routes" is new and was read from
    // `products.ts` (`parseFreeRoutes`, `assertFreeRoutesConfigured`,
    // `indexProducts`), `handler.ts` (`answerFree`, `forwardFree`,
    // `freeRouteRateLimited`, `freeAtCapacity`), `limits.ts`
    // (`RouteRateLimiter`, the `free*` defaults), `discovery.ts`
    // (`free_routes`) and `main.ts` (`startupFreeRouteFields`); the
    // `free_routes[]` rows, the discovery `free_routes` row, the answer table's
    // free-route rows, the `started`/`free_forward` log lines and the `check`
    // output point at it.
    // Re-verified 2026-12-05 (#5150): § "Running from source" now starts with
    // `npm ci` and names Node 24 (`engines.node`), loads `.env` with
    // `node --env-file` instead of a shell `source`, and says `PRODUCTS_FILE`
    // and `PAYMENTS_DB` stay set; Quickstart step 5 says its "delete two lines"
    // applies to the image and gains the `OPERATOR_CONTACT` row; § Settings
    // names the same loader; `.env.example`'s header says it is not a shell
    // file. The loader was measured: `node --env-file` and
    // `docker run --env-file` read every variable in the shipped file to the
    // same value, and the section's commands were run from a fresh clone to
    // `/healthz`.
    // #5218 (weekly staleness audit, 2026-12-15, at dev `44214ab02`):
    // re-verified, no edit. The answer table's codes were read back out of the
    // code that emits them — `sell_check_refused`, `sell_check_rate_limited`,
    // `preview_no_payment`, `preview_local_only`, `stopping`,
    // `merchant_not_ready`, `free_route_rate_limited`, `free_at_capacity`,
    // `invalid_path_parameter`, `payment_in_flight`,
    // `payment_already_delivered` (src/handler.ts, src/main.ts) and
    // `settlement_unknown` (src/sqlite-store.ts) — and every row's status
    // matches. The optional-settings table was read against src/config.ts:
    // `PREVIEW`, `UPSTREAMS` and the per-name `UPSTREAM_<NAME>_CHECK_PATH`
    // (`${prefix}CHECK_PATH`), `RESERVATION_DEADLINE_MS`,
    // `DIRECTORY_LISTING`, `SALES_OUTBOX`, `HAVEN_SALES_URL`, `BASE_PATH` and
    // `CLIENT_IP_HEADER` all exist with the defaults the table states. The
    // sections the 2026-12-05..12-13 commits added (#5129 path parameters,
    // #5130 free routes, #5151 --help/--version, #5153 the Sales key,
    // #5154 the upstream refusal, #5156 stopping, #5160 preview, #5183 the
    // payment reference, #5184 sell_check, #5185 the credits example, #5198
    // MERCHANT_CHECK_REFUSED, #5206 the retry note) are those commits' own doc
    // passes and were re-read against src/ rather than re-derived here.
    'last-verified': '2026-12-15',
  },
  {
    doc: 'packages/backend/src/modules/accounting/README.md',
    owner: '@AntonioSaaranen',
    status: 'current',
    // #2862: the recipe for adding an accounting provider — descriptor,
    // connector, generic flows, conformance runner. Couples to the contract
    // files it describes, not to the Fortnox adapter (the runbook covers
    // `modules/accounting/**` for operations).
    covers: [
      'packages/backend/src/modules/accounting/provider.ts',
      'packages/backend/src/modules/accounting/registry.ts',
      'packages/backend/src/modules/accounting/connector.ts',
      'packages/backend/src/modules/accounting/connections.ts',
      'packages/backend/src/modules/accounting/oauth-flow.ts',
      'packages/backend/src/modules/accounting/oauth-state.ts',
      'packages/backend/src/modules/accounting/api-key-flow.ts',
      'packages/backend/src/modules/accounting/__tests__/connector-conformance.ts',
      'packages/backend/src/routes/accounting-connections.ts',
      // #2877: the README spells out the supported ledger currencies and
      // tells connector authors to push `tx.amountLedger` in
      // `tx.ledgerCurrency`, so both files are claims this doc makes.
      'packages/backend/src/domain/ledger-currency.ts',
      'packages/backend/src/modules/accounting/feed-transaction.ts',
    ],
    // #4372 part I: the WHOLE README re-read at dev 6a0486711 (16 commits
    // touched its covers after 2026-09-12; PRs #3110, #3196, #3783, #3893, #3936 and
    // #4337 edited the body without moving this date) and EDITED. Accounted
    // is `live` since #3017, so only Light and Igdrasil are `coming_soon`
    // (registry.ts); webhooks are wired by `registerAccountedWebhooksAdapter`,
    // not a descriptor field (api-key-flow.ts header); the active destination
    // is AT MOST one per user (migration 080's partial unique index); a
    // verify:false is Accounted's connector answering from Haven's own record
    // (accounted-connector.ts), not a generic path; the conformance runner's
    // skips are named (capabilities plus harness.declares.baseCurrency,
    // connector-conformance.ts:165)
    // (connector-conformance-skips.test.ts); the grace window's override is
    // allowed only when HAVEN_DEPLOY_CHAIN_IDS=84532 (merchant-report-grace.ts). Re-checked unchanged:
    // the descriptor and connector fields (provider.ts, connector.ts), the six
    // ledger currencies, the retry constants (8 attempts, 1 min doubling to
    // 1 h, 25 requests / 5 s), NEEDS_ATTENTION_STATUSES, pinAccountingBookedTx,
    // the OAuth state (accounting_oauth, 10 min, jti consumed via
    // rate_limit_counters, UNLOGGED), the legacy Fortnox push flag and the
    // Accounted webhook route, and every named function and file.
    'last-verified': '2026-10-25',
  },
]

/**
 * Package Markdown deliberately OUTSIDE the system, each with a stated reason.
 *
 * The shared shape: a note to the next maintainer of one directory, describing
 * why the files beside it are the way they are. There is no code mirror worth
 * coupling — the code IS the neighbouring directory, and a `covers:` glob
 * pointing at it would fire on every edit and be dismissed every time, which is
 * how a gate teaches people to ignore it. Being explicitly outside is the
 * outcome #1993 chose for `covers: []`, and it is the right one here too.
 */
export const EXEMPT_PACKAGE_DOCS = {
  'packages/backend/src/infra/repositories/README.md':
    'Maintainer note for one directory. Its rule is ENFORCED by `pg-only-in-infra` in ' +
    '`.dependency-cruiser.cjs` and its prose lives in `docs/architecture/10-module-boundaries.md`, ' +
    'which is already governed — a `covers:` here would duplicate that doc\'s coupling.',
  'packages/connect/tests/install-smoke/README.md':
    'Explains why one CI job exists. It names its own test file and workflow inline; the ' +
    'thing that catches its drift is the job going red, not a doc gate.',
  'packages/frontend/public/402.md':
    'Agent-readable public artifact, served verbatim at /402.md on whatever host it is '+
    'deployed to (GTM Agent Discovery ' +
    'track). It mirrors packages/frontend/public/402/index.html, which carries the sync note; ' +
    'its audience is a model mid-task, so front-matter would be noise it pays tokens for.',
  'packages/frontend/public/for-agents.md':
    'Agent-readable public artifact, served verbatim at /for-agents.md (#2523, epic #2519). It is '+
    'a hand-kept byte copy of `HAVEN_AGENT_RUNBOOK_MD` in `packages/sdk/src/agent-guidance.ts`, '+
    'never edited on its own: `for-agents-runbook.test.ts` and `sync-agent-guidance.mjs --check` '+
    'both pin it byte for byte, so the thing that catches drift is those checks rather than a doc '+
    'gate. Its audience is a model '+
    'mid-task, so front-matter would be tokens it pays for and cannot use.',
  ...Object.fromEntries(
    [
      'what-haven-is',
      'the-sequence',
      'budget-changes-later',
      'hand-off-scripts',
      'what-you-run',
      'how-to-verify',
      'if-you-cannot-open-a-browser',
      'if-something-breaks',
      'vocabulary',
    ].map((slug) => [
      `packages/frontend/public/agent-skills/${slug}.md`,
      'Agent-readable public artifact, served verbatim at /agent-skills/' +
        slug +
        '.md and listed in /.well-known/agent-skills/index.json (#3596). Same reasoning as the ' +
        'for-agents.md entry above, one level finer: it is a byte-SLICE of the canonical ' +
        '`HAVEN_AGENT_RUNBOOK_MD` at a `## ` boundary plus one generated "Next" link, pinned by ' +
        '`agent-skill-steps.test.ts` and by `lint:runbook-parity` (`GENERATED_COPIES` in ' +
        'sync-agent-guidance.mjs), not hand-maintained.',
    ]),
  ),
  'packages/qa-agent/src/pilot/README.md':
    'Index of hand-run testnet proof scripts, each of which documents itself in its own header. ' +
    'Governed one level up: `packages/qa-agent/README.md` carries the QA harness contract.',
  'packages/sdk/src/__fixtures__/README.md':
    'Provenance record for one generated test fixture — a regeneration recipe, not a description ' +
    'of behaviour. It is correct or it is not; there is no state it can drift out of sync with.',
  'packages/backend/src/modules/accounting/__tests__/fixtures/fortnox/README.md':
    'Provenance index for the recorded Fortnox HTTP fixtures the conformance runner serves ' +
    '(#2862): a file-to-request table, not a description of behaviour. The runner that reads ' +
    'them is what catches drift — a renamed fixture fails the suite, not a doc gate.',
  ...Object.fromEntries(
    ['sdk', 'signer', 'mcp', 'connect', 'cli'].map((pkg) => [
      `packages/${pkg}/CHANGELOG.md`,
      'Per-release change record for a published package (#2908): an append-only log whose ' +
        'entries describe what a RELEASE changed, dated by the release bump, not a description ' +
        'of current behaviour that can drift. `npm pack` does not ship it (`release-scope.mjs`), ' +
        'and the contract it feeds is the release shard under `docs/regulatory/casp-changelog/`.',
    ]),
  ),
}

/**
 * What this boundary deliberately does NOT reach, and why.
 *
 * Enumerated in code rather than only in prose so a green run cannot be
 * over-read as "all repo Markdown is now governed". It is not; 322 Markdown
 * files exist and this reaches the 13 under `packages/**`.
 */
export function boundaryScopeNotes() {
  return [
    '`.agents/**` and `.claude/**` (32 files) — already enumerated by a different gate, ' +
      '`validate-agent-skills.mjs`, which checks the structure these files actually have ' +
      '(skills, roles, command→skill targets). Front-matter would be a second, weaker system.',
    '`.github/**` and `scripts/README.md` (4 files) — process notes for the files beside them, ' +
      'the same class as the exempt entries here. Left out to keep this change one population wide; ' +
      'the mechanism generalizes if that is ever wanted.',
    'Behaviour. Registering a doc makes it IMPLICABLE by the coupling gate — it does not read ' +
      'the prose. Nothing here would have caught #1992 on its own; it would have put the file in ' +
      'front of a reviewer, which is the whole claim.',
    '`contract: true`. No package doc is promoted to a BLOCKING contract doc, deliberately: ' +
      'that would fail every PR touching `packages/sdk/src/**` until someone edited the README.',
  ]
}

/**
 * Build output that happens to be Markdown, excluded from the boundary (#2532).
 *
 * The boundary asks a person to decide which side of the docs-quality system a
 * file sits on. A GENERATED file has no such decision to make: it is not in
 * git, it does not exist in a fresh checkout, and its SOURCE is already
 * governed — so registering it would mean naming files that a clean tree does
 * not contain, which the exemption map itself refuses (it errors on a path
 * that does not exist).
 *
 * Only add a prefix here when the output is both generated on every build AND
 * gitignored. Anything a human can edit belongs in the boundary.
 */
export const GENERATED_MARKDOWN_PREFIXES = [
  // Product docs served to agents; regenerated by
  // packages/frontend/scripts/serve-docs.mjs, from next.config.ts (#2532).
  'packages/frontend/public/docs/',
]

/** Every `packages/**` Markdown path in a walked file list, sorted. */
export function enumeratePackageDocs(allFiles) {
  // De-duplicated: a caller may hand in a list built from several sources, and
  // reporting the same file twice turns one decision into two error lines.
  return [
    ...new Set(
      allFiles.filter(
        (p) =>
          p.startsWith('packages/') &&
          p.endsWith('.md') &&
          !GENERATED_MARKDOWN_PREFIXES.some((prefix) => p.startsWith(prefix)),
      ),
    ),
  ].sort()
}

/**
 * Validate the boundary against the real tree. Returns an array of error
 * strings; empty means the boundary holds.
 *
 * Five failure modes, and the fifth is the one that makes the other four
 * trustworthy:
 *   1. a `packages/**` doc in NEITHER set — the gap #2088 is about;
 *   2. a path in BOTH sets — an ambiguous decision is not a decision;
 *   3. a manifest entry naming a file that does not exist — a manifest that
 *      keeps stale rows is how an inventory rots into decoration;
 *   4. a governed entry or exempt reason that is malformed/empty;
 *   5. an EMPTY enumeration — a boundary check with nothing to check passes
 *      everything, which is precisely the defect this file exists to close.
 */
export function checkPackageDocBoundary(allFiles) {
  const errors = []
  const present = new Set(allFiles)
  const found = enumeratePackageDocs(allFiles)

  // (5) Positive control, first: a scan that sees nothing must not report a
  // perfect pass. If a future refactor points the walker at the wrong root, or
  // an ignore rule swallows `packages/`, this is the line that says so.
  if (found.length === 0) {
    errors.push(
      'package-docs boundary: enumerated ZERO `packages/**/*.md` files. The repo has at least ' +
        'one (every published package ships a README), so the scan is broken, not the tree — ' +
        'a boundary check that sees nothing passes everything (#2088).',
    )
    return errors
  }

  const governedByPath = new Map(GOVERNED_PACKAGE_DOCS.map((e) => [e.doc, e]))
  if (governedByPath.size !== GOVERNED_PACKAGE_DOCS.length) {
    errors.push('package-docs boundary: GOVERNED_PACKAGE_DOCS contains a duplicate `doc` path.')
  }

  // (3) No stale rows in either set.
  for (const entry of GOVERNED_PACKAGE_DOCS) {
    if (!present.has(entry.doc)) {
      errors.push(
        `package-docs boundary: GOVERNED_PACKAGE_DOCS names "${entry.doc}", which does not exist. ` +
          'Remove the row or fix the path.',
      )
    }
  }
  for (const path of Object.keys(EXEMPT_PACKAGE_DOCS)) {
    if (!present.has(path)) {
      errors.push(
        `package-docs boundary: EXEMPT_PACKAGE_DOCS names "${path}", which does not exist. ` +
          'Remove the row or fix the path.',
      )
    }
  }

  // (4) Governed rows carry the same four keys front-matter demands, and their
  // globs must resolve — a `covers:` pointing at nothing is not coupling.
  for (const entry of GOVERNED_PACKAGE_DOCS) {
    const label = `package-docs boundary: ${entry.doc}`
    if (!entry.owner) errors.push(`${label}: missing \`owner\`.`)
    if (!STATUSES.has(entry.status)) {
      errors.push(`${label}: invalid status "${entry.status}" (expected ${[...STATUSES].join(' | ')}).`)
    }
    if (!DATE_RE.test(String(entry['last-verified']))) {
      errors.push(`${label}: \`last-verified\` must be YYYY-MM-DD, got "${entry['last-verified']}".`)
    }
    if (!Array.isArray(entry.covers) || entry.covers.length === 0) {
      // Governed means coupled. A package doc with nothing to couple to belongs
      // in EXEMPT_PACKAGE_DOCS with a reason, not in here with an empty list —
      // that is the `covers: []` shape #1993 closed, and it must not grow back
      // through a side door.
      errors.push(
        `${label}: governed entries need a non-empty \`covers\`. A package doc with no code ` +
          'mirror belongs in EXEMPT_PACKAGE_DOCS with a stated reason (#1993, #2088).',
      )
      continue
    }
    for (const glob of entry.covers) {
      const re = globToRegExp(glob)
      if (!allFiles.some((f) => re.test(f))) {
        errors.push(`${label}: \`covers\` glob "${glob}" resolves to no files.`)
      }
    }
  }

  // (4b) Exempt rows must state a real reason — the #1993 rule, one bucket out.
  for (const [path, reason] of Object.entries(EXEMPT_PACKAGE_DOCS)) {
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      errors.push(
        `package-docs boundary: EXEMPT_PACKAGE_DOCS["${path}"] needs a written reason. ` +
          'An unexplained exemption is indistinguishable from a file nobody decided about.',
      )
    }
  }

  // (1) and (2): every file lands in exactly one set.
  for (const path of found) {
    const isGoverned = governedByPath.has(path)
    const isExempt = Object.prototype.hasOwnProperty.call(EXEMPT_PACKAGE_DOCS, path)
    if (isGoverned && isExempt) {
      errors.push(
        `package-docs boundary: "${path}" is in BOTH GOVERNED_PACKAGE_DOCS and ` +
          'EXEMPT_PACKAGE_DOCS. Pick one.',
      )
    } else if (!isGoverned && !isExempt) {
      errors.push(
        `package-docs boundary: "${path}" is registered in neither GOVERNED_PACKAGE_DOCS nor ` +
          'EXEMPT_PACKAGE_DOCS in `scripts/docs/package-docs.mjs`. Every `packages/**/*.md` must ' +
          'declare which side of the docs-quality boundary it is on: give it `owner`/`status`/' +
          '`covers`/`last-verified` to bring it in, or add it to the exempt map with a reason ' +
          'for leaving it out (#2088).',
      )
    }
  }

  return errors
}

/** Governed package docs as coupling-gate doc records. */
export function packageDocRecords() {
  return GOVERNED_PACKAGE_DOCS.map((e) => ({
    doc: e.doc,
    covers: e.covers,
    lastVerified: e['last-verified'],
    // Never blocking — see boundaryScopeNotes().
    contract: false,
    satisfiedBy: [],
    owner: e.owner,
    status: e.status,
  }))
}
