---
owner: "@d-hinders"
status: current
covers:
  - packages/frontend/public/llms.txt
  - packages/frontend/public/llms-full.txt
  - packages/frontend/public/402/index.html
  - packages/frontend/public/402.md
  - packages/frontend/public/for-agents.md
  - packages/frontend/public/agent-skills/*.md
  - packages/frontend/src/lib/agent-skill-steps.ts
  - packages/frontend/src/lib/agent-skill-index.ts
  - packages/frontend/src/app/.well-known/agent-skills/index.json/route.ts
  - packages/cli/scripts/sync-agent-guidance.mjs
  - packages/sdk/src/agent-guidance.ts
  - packages/frontend/src/middleware.ts
  - packages/frontend/src/lib/discovery.ts
  - packages/frontend/src/lib/__tests__/discovery-artifacts.test.ts
  - packages/frontend/src/lib/discovery-surfaces.ts
  - packages/frontend/src/app/robots.txt/route.ts
  - packages/frontend/src/app/sitemap.xml/route.ts
  - packages/frontend/src/app/layout.tsx
  - packages/backend/src/domain/handoff-links.ts
  - packages/backend/src/routes/auth.ts
  - packages/frontend/src/lib/__tests__/handoff-links.test.ts
  - packages/backend/src/infra/repositories/onboarding-funnel.ts
  - packages/backend/src/routes/analytics.ts
  - packages/frontend/src/lib/__tests__/middleware-funnel-matcher.test.ts
  - packages/backend/src/infra/repositories/__tests__/handoff-attribution.test.ts
  - packages/frontend/src/lib/capability-manifest.ts
  - .github/workflows/publish.yml
  - packages/frontend/src/app/.well-known/haven.json/route.ts
  - packages/frontend/src/lib/env.ts
  - packages/backend/src/routes/discovery.ts
  - packages/backend/src/routes/root-document.ts
  - scripts/release-bump.mjs
  - scripts/release-version-order.mjs
  - packages/core/src/client-releases.ts
  - packages/core/src/chains.ts
  - packages/frontend/src/app/demo/page.tsx
  - packages/frontend/src/app/demo.md/route.ts
  - packages/frontend/src/lib/demo-gate.ts
  - packages/frontend/src/lib/demo-md-content.ts
  - packages/frontend/src/app/demo/__tests__/not-listed.test.ts
last-verified: "2026-10-25"
---

# Agent discovery listings — registry audit & cadence

Operational home of the **Agent Discovery (AEO) GTM track**, Phase 0 (strategy doc: "GTM Track: Agent Discovery" in the GTM Drive folder). Two jobs: (1) keep the agent-readable artifacts this doc `covers:` in sync with the product, and (2) keep Haven listed — accurately — on every surface agents consult when they need payment capability.

## The artifacts (this repo)

| Artifact | URL | Sync rule |
|---|---|---|
| `llms.txt` | `/llms.txt` | Curated manifest. Update when a top-level surface (402 page, exit tool, packages, docs) is added/renamed. |
| `llms-full.txt` | `/llms-full.txt` | Single-file overview. Update on product-model changes (rails, settlement schemes, onboarding flow). |
| 402 page | `/402` | Human landing for the 402 moment. Mirror of `402.md` — **edit both together** (sync note in the HTML header). |
| `402.md` | `/402.md` | Agent-readable mirror; token-cheap, answer-first. |
| `for-agents.md` | `/for-agents.md` | The onboarding runbook written to an agent whose user has no account (#2523). **A byte-identical copy** of `HAVEN_AGENT_RUNBOOK_MD` in `packages/sdk/src/agent-guidance.ts`, which is also where the setup prompt's rule sentences live. Edit there first, then copy the evaluated runbook into `packages/frontend/public/for-agents.md` with `node packages/cli/scripts/sync-agent-guidance.mjs --print-runbook > packages/frontend/public/for-agents.md`. The script's write mode regenerates the CLI copy and the step files but not this one; its `--check` verifies this one too and prints that command when it drifts, and a parity test (`for-agents-runbook.test.ts`) fails if the served file drifts. |
| agent-skills step files | `/agent-skills/<step>.md` (9 files) | The runbook above, split into small linked step files — one skill per step, the pattern `https://agents.circle.com/.well-known/agent-skills/index.json` uses (#3596). **Not hand-edited**: each is a byte-SLICE of `HAVEN_AGENT_RUNBOOK_MD` at a `## ` boundary (`AGENT_SKILL_STEPS` in `packages/frontend/src/lib/agent-skill-steps.ts` names the 9 headings) plus one generated "Next: [...]" link; every step but the last carries one. `lint:runbook-parity` (`GENERATED_COPIES` in `packages/cli/scripts/sync-agent-guidance.mjs`) and `agent-skill-steps.test.ts` both fail on drift. Outside `/for-agents/` on purpose — that path is the For agents page (#3577). |
| agent-skills index | `/.well-known/agent-skills/index.json` | **Generated, never hand-edited** (`packages/frontend/src/lib/agent-skill-index.ts`), beside `haven.json`. Lists `/for-agents.md` and the 9 step files above with absolute URLs built from the request origin — relative paths here would resolve against `/.well-known/agent-skills/`, which is wrong for every entry — plus pointers to `/.well-known/haven.json`, `/api/openapi.json` and the hosted MCP URL (from the SAME discovery facts `buildManifestFrom` reads: `hosted_mcp_url`, `connector_package`). When the backend is unreachable the MCP URL is null with a `note` and the OpenAPI pointer is null; neither is invented. Deliberately kept OUT of `PUBLIC_SURFACES`, matching `haven.json` and the OpenAPI spec: a machine artifact an agent was told the convention for, not a crawlable page. **No registry listing, no submission anywhere** — served on this host only. |
| capability manifest | `/.well-known/haven.json` | **Generated, never hand-edited.** The same environment as JSON for an agent's code. Its environment-dependent half comes from the backend's `GET /discovery`, so a connector-channel or hosted-MCP change propagates instead of being restated. Adding a key is non-breaking; removing one or changing its meaning bumps `schema_version`. `environment` is `production` or the deployment's own name (`dev`), read through `packages/frontend/src/lib/env.ts` — the same helper the `DEV` badge uses — never `unknown` (#2709): production leaves `NEXT_PUBLIC_HAVEN_ENV` unset by convention, and the manifest reports the convention, not the raw variable. Each `chains.supported` entry carries `testnet`, derived from the registry's faucet rule (#2534), because production lists a testnet beside its mainnets and `environment` alone cannot say which chain carries real money. `chains.default` is the expected deployment chain only (this row already documented that meaning; #3431 fixed the backend's implementation to match it — see the `discovery facts` row below); after login, confirm the funding chain with `haven wallets funding`. `api.openapi_mirror` says the dashboard-relative `/api/openapi.json` alternate is the same OpenAPI document as `api.openapi`. Since #3304 each `packages` entry also carries its release record (`released_version`, `recommended_version`, `min_version`, `upgrade_command`, `notes`), built from `@haven_ai/core` so it still answers when the backend is down, with `min_version` / `recommended_version` taken from the backend's `client_releases` when it is reachable (the two deploy separately), and `release_notes_url` names `/releases`. |
| releases page | `/releases` | **Generated per request** (`src/app/releases/page.tsx`) from the same `buildReleaseCompat` data the capability manifest (above) and `GET /discovery` (below) serve, with the thresholds taken from the reachable backend: per published package, the version released in source, the minimum and recommended versions from `CLIENT_COMPAT` (the table the backend enforces), the update command on this deployment's channel, and short notes (#3304). Every `client_update` hint names it as `notes_url`, and so do both documents (`release_notes_url`). An update command is omitted, never guessed, when the backend is unreachable. The notes are generated by `npm run release:bump` from the five package CHANGELOGs into the client release data in `@haven_ai/core` (#3305); change a note in its CHANGELOG, never in the file. |
| discovery facts | `GET /discovery` (backend) | Public, read-only, unauthenticated. Re-serves values that are already public elsewhere — never per-user or per-agent data, no relayer address, nothing from `/health`. It carries `chains.default` — this deployment's EFFECTIVE default (`DEFAULT_CHAIN_ID` when this deployment deploys on it, else the first chain it does, else `DEFAULT_CHAIN_ID` again if the deployable set is empty — a misconfigured deployment; #3431 fixed dev naming Base mainnet while deploying Base Sepolia only) — alongside supported/deployable sets; the backend root document points to the configured frontend manifest for callers handed only the API host. Since #3304 it also carries `client_releases`, the per-package release record plus an absolute `release_notes_url`. That is public elsewhere too: the notes are the published CHANGELOGs, and the thresholds are what every `client_update` hint already tells the client it names. Tests pin the response shape and configured-origin rule. |
| npm metadata | package.json of sdk / signer / mcp / connect / cli | Keywords + descriptions carry the category phrases (x402, agent-payments, budget, non-custodial); the signer's carry the first two and non-custodial, not budget. Ships on next `release:bump`; do not hand-edit versions (see `scripts/README.md`). |
| `robots.txt` | `/robots.txt` | **Generated**, not a static file (`src/app/robots.txt/route.ts`). Names the agent-readable artifacts and `Disallow`s the authenticated prefixes. Update when a public artifact is added (edit the artifact comment block in the `buildRobotsTxt` template, `src/lib/discovery-surfaces.ts`) or an authenticated prefix appears. The `Disallow` lines are generated from `AUTHENTICATED_PREFIXES` in the same file (`AUTH_MARKED_PREFIXES` plus `AUTH_MARKED_STANDALONE`): for those, edit the lists, never a `Disallow` line in the template. |
| `sitemap.xml` | `/sitemap.xml` | **Generated** (`src/app/sitemap.xml/route.ts`) from `PUBLIC_SURFACES` in `src/lib/discovery-surfaces.ts`. Add a public page → add it there. The guard test fails if an entry resolves to no route or file, or if an authenticated prefix reaches the list. |
| `demo.md` | `/demo.md` | **Deliberate exception (#3477) — NOT added to `PUBLIC_SURFACES`.** The investor demo (`/demo`, `packages/frontend/src/app/demo/page.tsx`) is semi-private: not advertised — the team hands the link to invited investors — never listed in the sitemap, `robots.txt`, `llms.txt`, `for-agents.md` or the site header/footer — `src/app/demo/__tests__/not-listed.test.ts` pins the absence. `/demo.md` is served from a **gated route handler** (`src/app/demo.md/route.ts`), not a static `public/` file: both it and `/demo` 404 on production (`src/lib/demo-gate.ts`), which no static artifact in this table can do. It links `/for-agents.md` for setup rather than duplicating it, but overrides that runbook's "25 USDC per day" budget example — a budget that large would clear the demo's over-budget refusal step instead of triggering it. |
| Auth-wall marker | `<meta name="haven:auth" content="required">` | Emitted by `src/app/(authenticated)/layout.tsx` on every page in that route group, plus a `<noscript>` sentence; `/onboarding`, outside the group, emits the meta tag from its own `layout.tsx` (`AUTH_MARKED_STANDALONE`). Lets a non-browser client tell a wall from a page — they all answer 200 with an SSR shell. Never add it to a public route; never remove it from an authenticated one. |

**Own-product links in these artifacts are same-origin paths, never absolute hosts (#2520).**
The URL column above is written that way for the same reason: the dev preview,
production and any custom domain mapped later all resolve the same file, so a
host change never needs a sweep. Until #2520 these files pointed at `haven.xyz`,
`app.haven.xyz` and `docs.haven.xyz` — three domains nobody owns — and every one
of those links answered `Could not resolve host`. Off-site links are allow-listed
in `packages/frontend/src/lib/__tests__/discovery-artifacts.test.ts`, which fails
on a reintroduced dead host or an unlisted one; adding a host is a decision, not
an edit. `llms.txt` and `llms-full.txt` also state in one line that their links
are paths on the serving host, since an agent may have been handed the text
rather than the URL it came from.

One allow-list entry WAS temporary and said so: the product docs had no served
home, so `account-recovery` pointed at the public repository meanwhile, and the
entry leaving the allow-list was named as the test that
[#2532](https://github.com/d-hinders/Haven-AI/issues/2532) had finished.
It has. #2532 serves the allowlisted docs (`serve-docs.mjs`'s `ALLOWLIST`:
three product docs and the security model) from this origin under `/docs/`,
`llms.txt` links the path instead of the repository, and `ALLOWED_HOSTS` in the
guard test carries only `www.npmjs.com`. The artifacts are back to the rule
with no exception: own-product links are same-origin paths.

One in-app link is a deliberate exception and is NOT the same case:
`AccountSignersCard` still sends a signed-in human to the
rendered document on GitHub. `/docs/account-recovery.md` is raw Markdown — the
right answer for an agent and a worse one for a person, who would get an
unrendered file. The same-origin rule governs the agent-readable artifacts;
this one is product UI pointing a human at a rendered page. (#3808 deleted
`RecoveryNudge`, the other one; its backup prompt lives in the dashboard's
"Needs attention" card now, which links to the account page rather than the document.)

**A manifest key must never name a surface that 404s (#2531).** The manifest's
whole value is that an agent's *code* can follow it without guessing, and a key
pointing at a missing page is worse than a missing key: the agent cannot tell
"not offered here" from "offered and broken". Keys the issue specified are
therefore **absent on purpose** until the surfaces exist, recorded as data in
`DEFERRED_MANIFEST_KEYS` rather than as a comment, so a guard test asserts
their absence and adding one is a deliberate edit.

The mechanism has run for both keys: `docs.for_agents` waited on
[#2523](https://github.com/d-hinders/Haven-AI/issues/2523), and
`dashboard.device_approval` (`/device`, the device-code flow) waited on #2526.
Both surfaces answer now, both keys are present, and the map is empty — kept,
typed and asserted, so the next deferred key has a home and a test.
`schema_version` is what makes adding a key a non-breaking change.

The same rule is enforced mechanically: every same-origin path the manifest
names must be in `PUBLIC_SURFACES` or `AUTH_MARKED_PREFIXES` (`/device` answers
behind the auth wall, so it is named without being public), with a positive
control proving the check can still fail.

**A URL the server FETCHES is never request-derived.** The manifest reads the
backend at `NEXT_PUBLIC_API_URL`, the same variable the `/api` rewrite uses.
The first version fetched `${origin}/api/discovery` with the origin taken from
`x-forwarded-host`, which is a server-side request forgery: a caller could
choose the host, and the reply came back inside the manifest. Caught before
merge by testing it — a listener on the injected host logged the request. The
**Own-origin fields are relative PATHS, not absolute URLs**, which closes the
reflection rather than documenting it. `dashboard.signup` is the field an agent
would send a human to; building it from `x-forwarded-host` echoed a
caller-supplied host into exactly the actionable place — a thinner phishing
primitive than the forgery above, but a real one, and different from
`robots.txt`, whose reflected origin only ever names bare paths. An agent
resolves `/signup` against the URL it actually fetched the manifest from, which
is unspoofable by construction. It is also the same-origin rule the artifacts
already follow. The only absolute fields name a DIFFERENT origin and come from
configuration: the API base and the hosted MCP.

**The manifest degrades rather than refuses.** If the backend is unreachable,
`hosted_mcp.url`, `chains` and the `api` fields are `null`, and the connector
and CLI `channel` and `one_liner` are absent
— the static half (where to sign up, which docs to read, which steps are the
human's) is still true. `null` is distinguishable from wrong; a 500 is not.
And the manifest never guesses a connector channel it does not know, because a
hard-coded `@latest` is right on production by coincidence and wrong on dev
(#2422).

The connect one-liner is `npx @haven_ai/connect@latest` **verbatim in every artifact that prints the bare command** (`llms-full.txt`, `402.md`, the 402 page) — agents copy exact strings. The runbook (`for-agents.md` and its step files) prints the full connector command with a `@<channel>` placeholder instead, because a published package must not hard-code a dist-tag. If the dist-tag ever changes, sweep every artifact above in one PR.

## Discovery hooks (#2521)

The artifacts above are only worth having if an agent can *find* them. The 2026-09-04 cold test ([`agent-first-cold-test-2026-09-04.md`](../bug-reports/agent-first-cold-test-2026-09-04.md) §2 step 1, §3.2) found them by guessing the convention — nothing in the served HTML pointed anywhere. Four hooks now do:

1. **`<link rel="alternate">` in the root layout** — `/llms.txt` (`text/plain`) and `/api/openapi.json` (`application/json`). Written as literal tags rather than Next `Metadata.alternates`, because Next resolves metadata URLs against `metadataBase` and would emit an absolute host; a **relative** href is correct on the dev preview, on production and on a future custom domain alike.
2. **`/robots.txt`** — allows crawling, names the artifacts in a comment block, `Disallow`s the authenticated prefixes, and carries an absolute `Sitemap:` URL.
3. **`/sitemap.xml`** — the public surfaces, absolute.
4. **One server-rendered sentence on the landing page**, plus a **"For agents"** footer link. Real content in the HTML a `curl` sees, not a hidden element.

**Why `robots.txt` and `sitemap.xml` are route handlers and not files in `public/`.** Both specs require *absolute* URLs — a relative `Sitemap:` line is silently ignored by crawlers, which is the same defect class as the dead hosts #2520 removed. Epic #2519's invariant forbids hardcoding a host. Taking the origin off the request satisfies both, with no env var to set per deployment and nothing to sweep if a custom domain is ever mapped.

Guard test: `packages/frontend/src/lib/__tests__/discovery-surfaces.test.ts`.

## Registry & directory checklist

Status legend: `listed` / `submitted` / `todo`. Re-audit **monthly** (rank + freshness), full sweep **quarterly** (new registries appear constantly).

### MCP registries

| Surface | Status | Notes |
|---|---|---|
| Official MCP Registry | todo | Tool names are indexed — they already read as capabilities (`haven_pay`, `haven_quote_x402`). |
| Anthropic connector directory | todo | Keyless story up front. |
| Smithery | todo | |
| PulseMCP | todo | |
| Glama | todo | |
| mcp.so | todo | |
| Cursor directory | todo | |

### x402 ecosystem

| Surface | Status | Notes |
|---|---|---|
| x402scan | todo | List client-side tooling AND Haven-wired merchants (demo merchant; partners when live). |
| x402 Bazaar (CDP discovery API) | todo | Demo merchant + partner endpoints. |
| x402 Foundation ecosystem page | todo | Working-group participation earns the listing. |
| awesome-x402 lists | todo | PR with genuinely useful entry. |

### Package & template surfaces

| Surface | Status | Notes |
|---|---|---|
| npm (5 packages) | listed | Metadata pass done (#2301); verify rendering after next publish. |
| Starter template repo | todo | Phase 1. |
| PyPI | todo | **Open roadmap decision** — flagged in the track doc; decide, don't inherit the gap. |

#### The `latest` dist-tag ([#2536](https://github.com/d-hinders/Haven-AI/issues/2536))

> **Owner decision (2026-09-04, recorded verbatim):** "We should build it so the
> latest version of the packages is used. Not sure if we need a tag saying
> latest or if it will default to it. But we should not have users run old
> versions."

**How npm actually resolves it, because the decision turns on a mechanism that
is easy to get backwards.** `npm install @haven_ai/x` and `npx @haven_ai/x` with
no tag resolve the **`latest` dist-tag** — never the highest version number. A
prerelease published under `alpha` therefore leaves `latest` wherever it last
was. That is how a bare `npx @haven_ai/connect` came to install `0.1.0-alpha`
while `@alpha` was current: nothing was broken, the tag was simply never moved.

**The mechanism half is merged, and #5138 finished it.** `publish.yml`'s prod
channel publishes every version straight to `latest` — prerelease or stable —
so there is no second tag to keep in sync and no second mutation. Both existing
walls stand: a `0.0.0-dev.*` snapshot may still reach only the `dev` tag, and
the prod guard refuses any tag other than `latest`. Because the tag is set by
the publish itself, re-running an old workflow run (which publishes nothing,
every version being on npm already) cannot drag `latest` backwards. It does not
compare against the live `latest`; #2580 put the forward-only rule in the bump
script instead.

**The road there is worth knowing, because two earlier mechanisms failed.** #2536
put `npm dist-tag add` inline in the publish job, which authenticates by npm
Trusted Publishing (OIDC) — a credential that authorises `npm publish` and
nothing else. The 0.1.35-alpha.0 release was its first real execution: all five
packages published under `alpha`, all five tag moves failed E401, and `latest`
sat at 0.1.34-alpha.0 — the very state this decision exists to end, produced by
the mechanism meant to end it. [#2647](https://github.com/d-hinders/Haven-AI/issues/2647)
then split the move into a separate `main`-only job holding a granular npm token
in a GitHub Environment. That worked, but the token was a long-lived credential
npm caps at 90 days and revokes outright for bypass-2FA granular tokens in
January 2027 — so
[#5138](https://github.com/d-hinders/Haven-AI/issues/5138) removed the need for
it: publish under `latest` directly, which needs no second mutation and no
credential. Three things a reader of this section needs from that:

- **The decision is unchanged**; only the plumbing under it moved.
- **A promotion is one job again.** There is no half-green state to read for:
  a package that published is a package whose `latest` moved, and `npm view` is
  the evidence either way.
- **There is no long-lived npm credential left.** The publish job's OIDC token
  is the only one, and it can publish and nothing else. The `alpha` dist-tag
  stops moving; installed `0.15.0-alpha.0` packages have `@alpha` baked into
  their doctor/repair hints, which the owner accepted as a residual and repairs
  by hand for Haven's own agents.

**#2580 closed that gap one step earlier, and the decision is option C.** Rather
than compare against the registry at publish time, `scripts/release-bump.mjs`
now refuses a bump that does not move the version **forward**
(`release-version-order.mjs`). It fails at the release PR, where a human is
already looking and the remedy is to type a different number — instead of after
publication, where the remedy is a manual dist-tag repair.

Two things about that choice, both deliberate:

- **The baseline is the repo's current version, not the published `latest`**,
  which is a narrowing of how #2580 worded the option. This script is offline,
  and a registry read would make a deterministic release tool fail on a flaky
  network or an air-gapped run. Haven has one release line and `hotfix/*`
  branches from `main`, so the repo version IS the newest version and #2580's
  scenario is caught without a network call. **What it does not catch, and the
  trigger is more ordinary than "a different release line" suggests:** any state
  where `package.json` sits below the live `latest`. `haven-reviewer` supplied
  the realistic path — release 4.0.0, publish it, then `git revert` the merge
  when a bug turns up, and `package.json` reads 3.0.9 again while `latest` is
  4.0.0; the next patch bump to 3.0.10 is forward *locally* and drags `latest`
  down when published. The operational answer is a rule, not a check:
  [`branch-and-release-flow.md`](../contributing/branch-and-release-flow.md)
  now says do not revert a published release bump — cut forward with the revert
  included.
- **Dev-channel snapshots are exempt.** `0.0.0-dev.*` sorts below every real
  version by construction, so a forward-only rule applied to it would close the
  dev channel. That exact conflation was shipped once in #2536's own workflow
  guard and caught by execution; it has its own test here.

Option A (a `semver` comparison inside `publish.yml`) stays rejected on the
measurements in #2580: `sort -V` is not semver — it orders `1.0.0` *before*
`1.0.0-alpha.1`, so it would refuse the 1.0 release this repo is heading toward
— and `semver` is not a direct dependency. Option C sidesteps both: the bump
script already resolves `semver`, and a failure there is a loud local error
rather than a silent registry state.

**One consequence worth stating rather than discovering.** While the train is
on prereleases, `latest` points at a prerelease, so a bare `npm install` writes
a prerelease into the consumer's `package.json`. That is the decision working as
intended — the alternative is what it replaces, users on a build from months
ago — but it means `^` ranges over a stable version will not pick these up, since
npm excludes prereleases from ranges. Revisit at 1.0.

**The operator half was not done by that merge**, because the workflow only
moves `latest` on a *future* publish. The owner moved the five packages' stale
`latest` once by hand, and #2536 recorded it on 2026-09-06 (all five on
`0.1.34-alpha.0`), removed its `operator-verify` label and closed. It was a
dist-tag move, not a publish, so the "never run `npm publish` by hand" rule
did not apply, but it was an owner action, not an agent one. On 2026-10-25
`npm view <package> dist-tags` shows `latest` equal to `alpha` on all five.

## Listing copy (canonical)

> **Haven — budgeted payments for AI agents.** Give your agent a budget, not your wallet: pay x402/HTTP-402 APIs in USDC within on-chain-enforced spending limits. Non-custodial (the agent never holds funds or keys), hosted MCP + local signer, receipts for every payment. `npx @haven_ai/connect@latest` — details: <host>/402

**This copy is not submittable yet, and the `<host>` placeholder is why (#2520).** It carried `haven.xyz/402` — a domain nobody owns, so any registry that accepted this text would publish a dead link on our behalf. Unlike the artifacts, a registry submission cannot take a same-origin path: the copy is pasted somewhere else and needs an absolute URL that resolves. No production host is recorded in this repository today, so the placeholder stays until one is — which fits the epic's own decision (#2519) not to submit listings for now. Fill it in the same PR that decides the domain; do not fill it from memory.

Adapt length per registry; never change the one-liner or invent capability claims (no "MPP support" until it ships — the track's credibility rule is that every listing is verifiably true).

## Measurement (#2302 — live)

**Agent-crawler trend — a LOWER BOUND, never the headline number (#2529).** `packages/frontend/src/middleware.ts` logs one structured line per fetch of a discovery surface *or a funnel page* (`/signup`, `/login`, `/onboarding`, `/for-agents.md`, `/device` — added by #2529) when the User-Agent classifies as a known AI-agent family (classifier: `src/lib/discovery.ts`).

**Read this series as crawler traffic only.** `classifyAgentUserAgent` matches 23 crawler and AI-fetcher UA needles (`AGENT_UA_FAMILIES`), among them `gptbot`, `claudebot`, `claude-user`, `perplexitybot` and `ccbot`. A coding agent driving onboarding for its user fetches with an ordinary browser User-Agent and does **not** classify, so this series misses the exact scenario epic #2519 exists for. The agent-driven share comes from `via=agent` (#2522) and `run_mode` (#2528), below — what the agent PASTED, not what a client claimed to be. `packages/frontend/src/lib/__tests__/middleware-funnel-matcher.test.ts` pins the limit with a real browser UA string so it cannot be quietly reinterpreted. `/device` was matched ahead of the route existing (C1, #2526): a matcher observes, it does not advertise, so until the route shipped it logged probes; it now logs fetches of the real page. Query in Vercel logs:

```
evt=agent_discovery_fetch
```

Each line carries `surface` (`/llms.txt`, `/402`, …), `agent` (family: openai, anthropic, perplexity, …) and `ts`. Trend = weekly count per surface × family. Deliberately log-based: an unauthenticated ingest endpoint on the money-path backend would be an abuse surface. Upgrade path if Vercel log retention becomes the bottleneck: a log drain, not a public write endpoint.

**Attributed connects.** Tag any inbound link with `?src=<slug>` (lowercase, ≤32 chars: `402-page`, `registry`, `template`, `skill`, per-registry slugs like `smithery`). The app captures it to localStorage at first touch (root-layout capture — the query string alone does not survive the login hop) and reads it at setup creation, URL param winning over stored; the backend sanitizes and stores it on `agent_connection_setups.source` (migration 074) and echoes it into the `agent_created` funnel event's metadata. KPI queries:

```sql
-- Attributed connects (share of setups that reached connected, by source)
SELECT COALESCE(source, 'organic') AS source, COUNT(*) AS connects
FROM agent_connection_setups
WHERE status <> 'awaiting_connection'
GROUP BY 1 ORDER BY connects DESC;

-- Time-to-first-payment segmented by source (via onboarding_events metadata)
-- DISTINCT user_id: agent_created is repeatable (one row per agent), while
-- first_payment_settled is one-time — plain COUNT(*) would double-count
-- multi-agent users (same reason queryFunnel counts DISTINCT).
SELECT COALESCE(ac.metadata->>'source', 'organic') AS source,
       COUNT(DISTINCT fp.user_id) AS users_reached_first_payment,
       COUNT(DISTINCT ac.user_id) AS users_with_agents
FROM onboarding_events ac
LEFT JOIN onboarding_events fp
  ON fp.user_id = ac.user_id AND fp.event = 'first_payment_settled'
WHERE ac.event = 'agent_created'
GROUP BY 1;
```

**Run mode — how the connector was invoked (#2528).** The connector reports
`run_mode` (`json` | `prose`) on `POST /agent-connection-setups/register`;
the backend sanitises it to that two-value enum (400 on anything else, so the
dimension cannot absorb junk), stores it on `agent_connection_setups.run_mode`
(migration 077) and echoes it into the `agent_created` funnel metadata beside
`source` and `handoff_via`. `runtime` has been on the same row since migration
017 and needed no schema change. Together with `via` (#2522) this answers
whether the machine-readable path converts differently from the narrated one —
which D1 (#2529) builds on.

```sql
-- Share of setups by run_mode × runtime × via × source.
-- NULL run_mode = a connector older than #2528, NOT a prose run: the two are
-- different facts and collapsing them would silently inflate `prose`.
SELECT COALESCE(run_mode, 'unreported') AS run_mode,
       COALESCE(runtime, 'unknown')     AS runtime,
       COALESCE(via, 'direct')          AS via,
       COALESCE(source, 'organic')      AS source,
       COUNT(*)                         AS setups,
       COUNT(*) FILTER (WHERE status <> 'awaiting_connection') AS connected
FROM agent_connection_setups
GROUP BY 1, 2, 3, 4
ORDER BY setups DESC;
```

**What writes `first_payment_settled` (#4354).** One row per user, for the
first payment that settles on any rail. Three transitions settle a payment, and
each writes the step after its own confirm wins, through
`emitFirstPaymentSettled`, the fire-and-forget form of
`recordFirstPaymentSettled` (`infra/repositories/onboarding-funnel.ts`):

- `POST /payments/:id/sign`, which serves the direct rail and the x402
  EIP-3009 funding leg. For EIP-3009, "settled" is this funding leg's
  confirm, not the merchant's settlement, so a purchase the merchant refuses
  after funding still counts. That was already the behaviour before #4354;
- the erc7710 settlement seam (`modules/x402/settlement-observed.ts`), where
  the merchant redeems and Haven submits nothing;
- the outcome reconciler (`modules/payments/submission-reconciler.ts`), for a
  submit whose receipt the sign route never saw.

The metadata is `payment_id`, `rail` and `settlement_scheme` when the payment
has one. `rail` is the payment's `payment_rail`, which every machine payment
sets (`x402`), or `manual` for the direct rail, where it is NULL. Before #4354
only the sign route wrote the step, with `rail: 'manual'` on every row,
including x402 funding legs. A user whose first settled payments were erc7710
or reconciled has no row from that period, because nothing backfills it.

**The agent-driven funnel (#2529 — D1).** The two queries below are the ones
the epic's definition of done names. Both answer from `onboarding_events`, and
both depend on one rule that is easy to get wrong: **attribute the USER, then
count them at every step.** `handoff_via` and `run_mode` are written by exactly
two emissions (`signed_up`, `agent_created`); `first_payment_settled` carries
neither. A `GROUP BY metadata->>'handoff_via', event` therefore reports
agent-driven signups and then **zero** agent-driven first payments, which reads
as "agents never convert" and means only that the later event does not restate
the marker. `GET /analytics/funnel?segment=via` serves exactly these semantics
over the API (`queryFunnelSegments`), so a dashboard and a psql session give
the same answer rather than two plausible ones.

```sql
-- Agent-driven signups and their conversion through the funnel.
-- First touch wins; DISTINCT users throughout, because agent_created is
-- repeatable and COUNT(*) would put a multi-agent user's conversion over 100%.
WITH attribution AS (
  SELECT DISTINCT ON (user_id) user_id, metadata ->> 'handoff_via' AS via
  FROM onboarding_events
  WHERE metadata ->> 'handoff_via' IS NOT NULL
  ORDER BY user_id, created_at ASC, id ASC
)
SELECT COALESCE(a.via, 'unattributed')                                   AS via,
       COUNT(DISTINCT e.user_id) FILTER (WHERE e.event = 'signed_up')            AS signed_up,
       COUNT(DISTINCT e.user_id) FILTER (WHERE e.event = 'agent_created')        AS created_agent,
       COUNT(DISTINCT e.user_id) FILTER (WHERE e.event = 'safe_funded')          AS funded,
       COUNT(DISTINCT e.user_id) FILTER (WHERE e.event = 'first_payment_settled') AS paid
FROM onboarding_events e
LEFT JOIN attribution a ON a.user_id = e.user_id
GROUP BY 1 ORDER BY signed_up DESC;

-- Stall points for agent-driven setups: where they stop, and how long they sit.
-- `approved` is the terminal success; an expired row that never connected is
-- the agent hand-off failing before the human ever saw the link.
SELECT COALESCE(via, 'direct')                                      AS via,
       status,
       COUNT(*)                                                     AS setups,
       ROUND(AVG(EXTRACT(EPOCH FROM (updated_at - created_at))))    AS avg_seconds_in_status,
       COUNT(*) FILTER (WHERE setup_token_expires_at < NOW()
                          AND status = 'awaiting_connection')       AS expired_unconnected
FROM agent_connection_setups
GROUP BY 1, 2 ORDER BY via, setups DESC;
```

`avg_seconds_in_status` is an approximation, and it is worth being exact about
which one, because the honest version is weaker than it first looks.
`agent_connection_setups` carries two timestamps and no history table, so
`updated_at - created_at` is **time since the row was created** — the
cumulative elapsed time across every status the row has passed through, not
time spent in the status it is grouped by. A setup that reached `active` after
several retries reports a large figure against `active` even though almost none
of that time was spent there. Read it as "how long these setups have been
alive", never as "how long they sit in this step". A real per-step series needs
a status-history table, which #2529 deliberately did not add — no schema
change, per its own scope.

**Both queries above are unwindowed on purpose, and that is an asymmetry worth
knowing.** They answer over all time, while `GET /analytics/funnel` takes
`from`/`to` and `queryFunnelSegments` resolves attribution only from events
INSIDE that window. Pasting one of these into psql therefore gives an all-time
number, not a recent one. Add `WHERE created_at >= now() - interval '30 days'`
to the outer query (and to the `attribution` CTE, or first touch is resolved
from events the count then excludes) to match the API's default window.

The sanitization rule lives in TWO places by design — `normalizeDiscoverySource` (backend route) and `parseDiscoverySource` (frontend `lib/discovery.ts`) — keep them identical.

### Hand-off links and the `via=agent` marker (#2522)

An agent cannot approve a budget, sign up, or complete onboarding — a human
must. So every human-only step is a link the agent can paste, and each one
carries `via=agent` so the funnel it drives is measurable rather than inferred.

| Link | Shape | Sync rule |
|---|---|---|
| Signup with a return target | `/signup?next=<same-origin path>&via=agent` | `next` SURVIVES onboarding — that is the contract. Adding a new post-auth redirect means routing it through `postAuthDestination`, never a bare `/dashboard`. |
| Login with a return target | `/login?next=<same-origin path>` | Same sanitiser, same helper. **No `via` here, deliberately** — see below. |
| Onboarding resume | `/onboarding?next=<same-origin path>` | Carried in the URL by `postAuthDestination`; onboarding's completion and its already-has-an-account redirect both honour it. |
| Budget approval for a setup | `/agents?setup=<setupId>` | Opens the connect modal on the step that setup's live status calls for. The canonical form is `approval_url` from setup create, status **and — since #2528 — the connector's `/register` response**, which is what puts it in the connector's `--json` outcome as `approval.url` and in its printed next steps. Print that, never a hand-assembled URL: the outcome carries no setup id, so an agent has the whole link or none. A stale or foreign id renders a not-found state **inside** the modal (deviation from the issue's "no modal", so someone who followed a link is told what happened). |

**`next` is an open-redirect boundary, and an origin check alone does not close
it.** Two cases, measured with the real URL parser rather than reasoned about,
and both live in `packages/frontend/src/lib/__tests__/handoff-links.test.ts`:

- `/..//evil.com` resolves to the **same** origin — the origin check passes —
  but its pathname is `//evil.com`, which a browser reads as a
  protocol-relative URL. `sanitizeNextPath` therefore tests the leading slashes
  of the RESULT, not only of the input.
- `/foo<TAB>bar` is silently stripped to `/foobar` while parsing, so the string
  that was checked is not the string that gets resolved. Control characters are
  **refused**, never stripped: a stripper has to be right about every character
  a parser removes, and being wrong once reopens the redirect.

**`via` is carried on signup, not on login, and that asymmetry is deliberate.**
`POST /auth/signup` accepts the marker; `login()` does not, and nothing on the
login path reads it. Two reasons, and neither is an oversight: a returning user
never re-fires `signed_up`, so there is no funnel event for the marker to ride;
and `users.via` records first touch — writing it at every login would let the
most recent link overwrite how the account was actually acquired, which is the
opposite of what the measurement is for. A `via=agent` on a login URL is
therefore inert, and the shape column above omits it rather than implying
parity with the signup row.

**`via` is an ENUM (`agent` or absent), not a slug like `source`.** It answers
one closed question — did an agent produce this link — and the agent-driven
funnel is segmented on it, so a free-text field would let whoever writes a link
write anything into that metric. Sanitised in TWO places by design, the same as
`source`: `normalizeViaMarker` (`packages/backend/src/domain/handoff-links.ts`)
and `parseViaMarker` (frontend `lib/discovery.ts`) — keep them identical.

It is stored on `users.via` and `agent_connection_setups.via` (migration 076)
and rides the `signed_up` and `agent_created` funnel events as **`handoff_via`**.

> **Not `via`, and this is the trap to avoid re-stepping in.** That metadata key
> already exists and means something else — which CODE PATH created the record
> (`'connection_setup'` from the connect flow; absent from `POST /agents`,
> which is how the two are told apart today). Reusing it would give one key two
> meanings and silently redefine every historical row. A real-DB test
> (`handoff-attribution.test.ts`) pins both keys surviving one emission.

```sql
-- Agent-driven share of signups
SELECT COALESCE(via, 'human') AS origin, COUNT(*) AS signups
FROM users GROUP BY 1 ORDER BY signups DESC;

-- Agent-driven share of the funnel, from what the agent PASTED —
-- never from a user agent, which says what the client claimed to be and is
-- wrong by construction here: the human arrives in an ordinary browser.
SELECT event,
       COUNT(DISTINCT user_id) FILTER (WHERE metadata->>'handoff_via' = 'agent') AS agent_driven,
       COUNT(DISTINCT user_id) AS total
FROM onboarding_events
WHERE event IN ('signed_up', 'agent_created')
GROUP BY 1;
```

## Follow-ups

- Share-of-answer weekly probe (20 canonical questions vs major models) — Phase 1.
