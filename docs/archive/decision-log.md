---
owner: "@d-hinders"
status: archived
covers: []  # narrative — no direct code mirror
last-verified: "2026-09-25"
---

# Decision Log

Append-only record of the decisions that produced Haven's current rules, newest
first. It exists so [`CLAUDE.md`](../../CLAUDE.md) can state the rule and this
file can carry the chain of issue numbers, superseded owner decisions and
retirement closures behind it. When that file was cut down to an operating
manual (#2639), its history moved here rather than being deleted — with three
deliberate exceptions, named under *Judged obsolete rather than relocated*
below.

Read this for *why a rule is what it is*, or to find a paragraph by issue
number. Read `CLAUDE.md` for what the rule **is** today: where the two differ,
`CLAUDE.md` and the code win. Entries are historical records; a superseded
decision is kept, marked, and never silently rewritten.

Two caveats a reader should carry. Some entries describe code in the present
tense — the surviving `rails/allowance-module.ts` exports, the open routes — and
because this doc is `archived` with `covers: []` it is outside **both** the
coupling gate and the weekly staleness audit, so **nothing re-checks those
sentences when the code moves**. Each such claim now names the test that asserts
it or carries an as-of date (#2670); those pointers are a starting point, not a
control — the doc still sits outside both gates, so verify against the code
before relying on one. And the move out of `CLAUDE.md` was not perfectly
lossless: three passages were judged obsolete rather than relocated, and are
named where they belong below.

## Index

| Date | Decision | Refs |
|---|---|---|
| 2026-12-21 | Displayed token amounts (balances, budgets) follow the two-or-four rule: always two, balances and what is left rounded down, used rounded up and capped at the budget, `<0.0001` as the floor; typed, signed and priced amounts stay exact | #5195 (builds on #5192; answers d-hinders gave 2026-12-10) |
| 2026-12-10 | A booked or converted figure shows four decimals only under half a cent; in a four-decimal column each cell shows its booked figure | #5194 (answers question 4 of #5192) |
| 2026-12-09 | Amounts show two decimals by default and four when needed, app-wide; tables decide per column | #5192, #5193 (supersedes the 2026-10-22 "under a cent" and 2026-11-25 "revenue sums" decisions) |
| 2026-10-29 | Accounting enabled in production for every account; Accounted first, Fortnox later | #4497 (supersedes #2858's dev-only exposure, except Fortnox) |
| 2026-10-29 | A superseded agent keeps its tint until it is archived, and a replacement is never recoloured — reverses the inheritance half of #4428 (a) | #4448 (supersedes #4428's inheritance half) |
| 2026-10-26 | Agents carry a stored tint, unique among a user's first six; merchants and contacts keep the name hash | #4428 |
| 2026-10-21 | The pending-promotion digest issue is retired; pending work is the `main...dev` compare | #666 |
| 2026-10-17 | Phone navigation floats: the tab bar is a floating pill, and the More sheet a floating card that covers it with its own ✕; the bar labels `/transactions` "Activity" | #4058 (supersedes #4053's "stops at the bar's top edge") |
| 2026-10-17 | The phone More menu is a bottom sheet over the tab bar; its theme control is three-way (Light / Dark / System), superseding #2953 for the phone | #4053 (supersedes #2820's drawer) |
| 2026-10-09 | Any of the three maintainers merges a promotion; test a partner merge before changing any rule | #3798, PR #3794 |
| 2026-10-01 | Sub-agent budgets: the delegating agent submits its own sub-budget signatures; the owner relay is optional, not required | #3506, epic #3328 |
| 2026-09-27 | Sub-agent budgets: sub-budget issuance is owner-governed; the delegating agent's delegate key only signs within the owner-approved envelope | #3330, epic #3328 |
| 2026-09-26 | Promotions merge behind by the owner; the post-promotion sync-back is dropped | PR #3325 |
| 2026-09-25 | Request validation enforces by default; `off`/`shadow` are global kill switches, `enforcedModules` is the per-module rollback | #3032, #3028, #3223 |
| 2026-09-19 | The fix→review loop gets a fourth exit: a prose-only round cannot loop forever | #3158, PR #3156 |
| 2026-09-11 | Accounting connections: self-serve, provider-generic, dev-only; Fortnox hardened | #2858, #2872 |
| 2026-09-04 | `latest` dist-tag moves onto every release, prereleases included | #2536, #2647 |
| 2026-09-02 | Haven stops rendering legacy Safe accounts at all | #2413 |
| 2026-08-27 | Agent Passport is issued on the delegation rail only | #2138 |
| 2026-08-21 | The independent reviewer pass runs on every PR, full stop | — (rule lives in `CLAUDE.md`) |
| 2026-08-15 | Prefer erc7710 over the EIP-3009 bridge when the merchant advertises it | #1450 |
| 2026-08-14 | Retire the Safe rail entirely — deletion, not a freeze | #1440 |
| 2026-08-14 | Passkey removal aligned with the one-signer policy | #1199, PR #1420 |
| 2026-08-07 | Single-signer accounts are permitted; the ≥2 floor becomes a recommendation | #1153, #908 |
| 2026-07-15 | Recipient-pinned budgets are erc7710-only | — (recorded in `modules/x402/delegation-authorize.ts`) |
| 2026-07-12 | Session rail retired outright; AllowanceModule import-only | #834 (AllowanceModule half superseded) |
| — | Approval-queue history readability waived | #2021, #2055 |
| — | Historical: POC scope and phased roadmap | — |

---

## 2026-12-21 — displayed token amounts follow the two-or-four rule; typed, signed and priced amounts stay exact (#5195)

The last part of epic #5192: how a displayed **token** amount reads (a balance,
a budget figure), as opposed to the exact Sales amounts of #5193 and the booked
figures of #5194.

**What it is written from.** d-hinders, 2026-12-10, on #5192: two decimals by
default, four when the third or fourth is not zero, never three or five, and
more than four is rounded **down** to four; a balance never reads higher than
it is; displayed budget figures follow the same rule, rounded down; an amount
the user types, prefills or is about to sign stays exact; a non-zero amount
under 0.0001 never reads 0.0000.

**The decisions.** Antonio, 2026-12-21, on the seven readings the spec of #5195
left open:

1. **Always two.** Token balances and budgets are padded to two decimals
   everywhere: `250.00 USDC per day`, `187.50 USDC left`, a zero balance
   `0.00`.
2. **`<0.0001`.** A non-zero token amount that rounds down to 0.0000 reads
   `<0.0001` (as Holdings does), not its exact digits.
3. **Prices stay exact.** The marketplace card's price and the Sales product
   price are not rounded: a price rounded down would read lower than what is
   charged.
4. **Used up, left down.** In a budget line the remaining and the budget
   figures round down; a used or spent figure rounds **up** to four decimals,
   so no line shows more room than there is.
5. **Capped at the budget.** A used figure never prints higher than the budget
   printed beside it: used = budget = 1.239999 reads `1.2399 of 1.2399 USDC
   used`, not `1.24 of 1.2399`. The cap corrects rounding only (Antonio,
   2026-12-21, at step 1b): it applies only when the exact used amount is not
   above the exact budget, so a used amount truly above its budget, as after a
   budget is lowered mid-period, prints as it is (`3.00 of 2.00`): an
   overspend is never hidden.
6. **Just signed is exact.** The connect flow's done sentence ("… can now spend
   up to X …") shows the exact amount, as the approval step before it does.
7. **Naming an existing budget at a signature.** The Stop-budget confirm reads
   the same string as the budget row it belongs to (the signature carries no
   amount). The replaced budget inside the Fund review step is exact, like the
   old amount in the Edit review step.

The same day's reading that rounding down covers token amounts only (a fiat
valuation of a balance is a booked figure) is recorded in the entry below.

**Where it lives.** `formatTokenAmount` in
`packages/frontend/src/lib/token-amount.ts` is the one formatter, with a
rounding direction; `docs/product/design-system.md` ("Token amounts") states
the rule and the exemption list. #5195 lands in three steps: 1a (the
formatter, token balances, the fiat balance totals through `formatFiatDisplay`,
the Sales rounding fixes), 1b (every budget line, where decisions 4, 5 and 7
first have a caller) and 2 (a lint against hand-rolled amount formatting).

## 2026-12-10 — a booked or converted figure shows four decimals only under half a cent (#5194)

Question 4 of #5192, left open by the entry below: how "needs four" is judged
where only a booked or converted figure is known (Transactions, the dashboard,
Analytics spend, account pages). The choice was A, frontend only, the figure
under half a cent as before plus the column rule; or B, carry the exact token
amount on the reads, a backend change.

**The decisions.** d-hinders, 2026-12-10, verbatim: *"on the last question do
A"*. Antonio, 2026-12-21, on two readings the spec review of #5194 raised: in a
four-decimal column each cell shows its booked figure rounded to four decimals
(`$12.4983` beside `$0.0031`), not a two-decimal rounding padded with zeros;
and "a balance never reads higher than it is" covers token amounts only, so a
fiat valuation of a balance rounds to nearest like any other booked figure.

**Where it lives.** `fiatDecimals` in `packages/frontend/src/lib/format.ts`,
asked by `formatFiatDisplay`; `docs/product/design-system.md` states the rule
and lists which surfaces are columns, standalone figures and feeds. Fiat
balance totals, token figures and budgets are #5195.

## 2026-12-09 — amounts show two decimals by default and four when needed (#5192, #5193)

Owner decisions, 2026-12-04 in session and 2026-12-09 on scope. One rule for how
many decimals an amount shows, everywhere in the dashboard: **two by default,
four when needed, never three or five.** Haven's amounts are often under a cent,
so two decimals alone hides money; always four makes every ordinary figure read
like `$12.5000`.

**The decisions, verbatim.** 2026-12-04, in session: *"It is true that we need
to support more decimals, up to 4 makes sense. Can that be dynamic so we
sometimes keep 2 but use 4 when needed."* 2026-12-09, asked whether the change
was Sales-only or app-wide: *"App-wide"*. 2026-12-10, restating the rule: *"if
the amount has non 0 in the decimals so that 4 is required to show the actual
amount, then show 4. If decimal 3 and 4 are just 0s, then we can stick with 2.
yes round down if needed on the 4 decimals."*

**The rule.** Tables choose precision per **column** — two decimals unless any
value in the column needs four, then every value shows four so the decimal
points line up. Standalone figures (tiles, totals) decide on their own value.
Feeds (lists that load in pages or update live) decide per value, so an amount
already on screen never changes format when another row arrives. Averages show
two decimals unless the average is under a cent. "Needs four", where the exact
token amount is known (Sales and Analytics revenue, whose reads carry atomic
`*_raw` amounts): the amount rounded down to four decimals is not a whole cent —
unconverted that is the whole test, and in a converted currency only a remainder
under half a cent after conversion counts, so a figure struck at today's rate
never claims precision it lacks. The `<$0.0001` floor stays. "Needs four", where
only a booked or converted figure is known (Transactions, the dashboard,
Analytics spend, account pages), was **not settled** here — owner question 4;
answered 2026-12-10, see the entry above.

**Supersession.** This supersedes two owner decisions this log never recorded:
the 2026-10-22 "under a cent" rule (four decimals for a non-zero figure under
half a cent, superseding #3897's "<$0.01") and the 2026-11-25 "revenue sums"
exception (owner decision 3 on #5088, "Yes, make the exception"). Both are
replaced by the one rule above. `formatFiatDisplay` keeps its signature and
threshold, so the surfaces that know only a booked or converted figure keep the
2026-10-22 output until #5194.

**Where it lives.** `amountDecimals` in
`packages/frontend/src/lib/sales.ts` is the one decision, and
`docs/product/design-system.md` states the rule. #5193 is the first slice (the
rule, the shared decision, and the Sales and Analytics revenue surfaces); #5194
and #5195 build on it.

---

## 2026-10-29 — accounting enabled in production for every account; Accounted first, Fortnox later (#4497)

Owner decisions, 2026-10-27, revised 2026-10-29 in session. The accounting
feed is **on in production for every account**, with **Accounted as the only
connectable provider**. Fortnox stays off in production and is enabled later
under #2876. This is the production-exposure decision that #2876 item (6)
reserved, taken for Accounted and the demo; **#2876 stays open for Fortnox in
production** — the prod connect itself, a prod Fortnox app, service accounts,
consent webhooks and sysadmin copy.

**The decisions, as revised:**

1. **Every production account gets accounting.**
   `HAVEN_ACCOUNTING_ENTITLEMENT_MODE=all`, the same as dev, with no
   `account_entitlements` row written or read. This replaces an earlier
   same-day choice of "demo account only", which would have let every user
   *connect* anyway, because the connection routes check only
   `hosted && enabled` (`middleware/accountingFeed.ts`, #2861). "No paid tiers
   yet" (epic #2858) stands.
2. **Accounted first; Fortnox in production later** (revised 2026-10-29: the
   demo runs on Accounted). Fortnox is switched off on production by unsetting
   `FORTNOX_REDIRECT_URI`; enabling it later is #2876's work. Superseded:
   "both providers, Fortnox and Accounted" (2026-10-27).
3. **Fortnox app: deferred with Fortnox.** The 2026-10-27 plan was to reuse the
   dev Fortnox app for production rather than register a separate one. That
   choice is now made when Fortnox is enabled, under #2876. Production keeps
   the dev app's client id and secret as they are today, and they stay inert
   while the redirect URI is unset.
4. **The demo is this week.** Do not rotate `JWT_SECRET` (#4486 step 2) in the
   hour before it. The rotation ends every dashboard session.
5. **Paid tiers come later, once there are real users.** Until then accounting
   is free for every account. Entitlement mode `granted` and the
   `account_entitlements` table stay in the code for that later tier work;
   nothing here removes them.
6. **Promote `dev` → `main` first** (2026-10-29). Production deploys from
   `main`, which did not yet carry the Accounted webhook verification fix
   (#4440) or the Settings Business tab (#4382, #4367). The promotion ran in
   its own session, and the flag was switched on only after it was verified on
   production.

**Supersession.** This supersedes the 2026-09-11 entry *accounting connections:
self-serve, provider-generic, dev-only (#2858)* — both its "every dev user is
entitled" scope and its "prod shows the feature as *Coming soon*; exposing it
needs a new manual decision (#2876)" rule — for every provider except Fortnox,
which is still off in production. That entry stays as written.

**Measured on production, 2026-10-29.** `GET /accounting/feed/status` answers
`enabled: true, entitled: true, entitlementMode: "all"` for two different
accounts. `GET /accounting/providers` lists `accounted` `configured: true` and
`fortnox` `configured: false`, and
`POST /accounting/connections/fortnox/connect-url` answers 503
`PROVIDER_NOT_CONFIGURED`. One Accounted connection is `connected` and the
active destination, with `base_currency` null (it books in SEK by the default),
and its three webhook subscriptions are `verified`. The Bitrefill rehearsal
(step 8 of #4497) is still pending; its record lives on the issue, not here.

**Rollback.** Unset `HAVEN_ACCOUNTING_ENABLED` and redeploy: the feed, the
connection routes and the retry sweep all switch off. Never unset or change
`HAVEN_SECRETS_KEY` once a connection row exists — the stored secrets become
undecryptable.

The rules were restated in `docs/operations/accounting-feed.md` (the
Configuration table, the two off states, ledger currency and key rotation),
`docs/product/accounting-connections.md`, `docs/operations/dev-environment.md`
and `.env.dev.example`.

---

## 2026-10-29 — a superseded agent keeps its tint until it is archived (#4448)

Owner decision, 2026-10-29, on finding B1 of the second spec review on #4428.
It **reverses the inheritance half** of the 2026-10-26 decision above; the rest
of that decision stands.

The 2026-10-26 rule treated a superseded agent (`superseded_by_agent_id IS NOT
NULL`) as having released its tint, and handed that tint to the replacement.
Both halves rested on a premise that does not hold: **a superseded agent is not
hidden anywhere.** Outside migrations and tests the column is read in two
places only — the writer (`MARK_AGENTS_SUPERSEDED_SQL`) and
`FIND_AGENT_SUPERSESSION_SQL`, which serves the `superseded_by` warning to the
stale agent on its own agent-authenticated reads. No agent list read filters on
it: the dashboard preview filters by status only, `GET /agents` has no filter,
and the analytics overview filters by `user_id` only. The frontend never reads
it. Supersession is warning-only: `--replace` revokes nothing, and the
superseded agent keeps its key, status and on-chain budget until the owner
removes it.

So after `POST /agent-connection-setups/{setupId}/retired-agents` the
replacement and its still-visible predecessor wore the same colour side by
side — on the dashboard, on `/agents`, in the account Agents tab and in
analytics. That is exactly the collision epic #4428 exists to remove.

The rule now:

- **A superseded agent holds its tint.** Held means `archived_at IS NULL`;
  there is no supersession term. Only archiving releases a tint. Nothing is
  hidden, so the old agent stays easy to find and revoke.
- **No inheritance.** The replacement keeps the tint it got at creation and is
  never recoloured. Inheritance would recolour an agent while it is visible,
  which is the rule the whole decision rests on.
- **History exception, accepted.** An archived agent that still appears in a
  historical view (Analytics with activity in the range, `/agents` with
  Archived shown, the agent panel's removed list) may repeat a released tint
  next to the agent that took it. Documented in
  `docs/product/design-system.md`; no code changes for it.
- **Backfill.** Migration 122 removes the collisions 121 left behind — an
  inherited pair, and a predecessor whose released tint a later agent took —
  among the non-archived agents of every user with six or fewer such agents,
  recolouring the newer agent of each pair.
- **Unarchive.** If the agent's stored tint is now held by another
  non-archived agent of the same user, it gets a free tint on unarchive;
  otherwise it keeps its tint. Only an agent that was hidden is recoloured.

Direction (i) — hiding superseded agents — was not taken. One reason is the
installed CLI: `@haven_ai/cli` reads `GET /agents` for `haven agents list` and
for `secret-check`'s key-backed addresses, and hiding a superseded agent there
would be a silent false negative in a shipped security check.

---

## 2026-10-26 — agents carry a stored tint, unique among a user's first six (#4428)

Owner decision, 2026-10-26: an agent's colour is **assigned when the agent is
created and stored**, not hashed from its name. Until this, an agent's tint was
`avatarTint(name)` — djb2 mod 6 over the trimmed name — so two agents collided
with a 17% chance at two agents, 44% at three and 72% at four, and two agents
that shared a tint looked identical in the charts, the legend, the dashboard
spending bar and their monograms. The design system accepted that ("No
workaround is attempted in the colour"); this entry retires the acceptance.

The rule now:

- **Scope is per user.** The dashboard and Analytics show all of a user's
  agents together, across their accounts, so uniqueness is among the user's
  agents, not per account.
- **Assignment at creation.** The first of tints 1–6 that none of the user's
  tint-holding agents holds. It is done by a database trigger on insert
  (migration 121, #4429), so every insert path gets one. An agent's tint never
  changes once assigned.
- **Visible agents hold a tint; hidden ones release it.** Active, paused,
  needs-setup and revoked agents hold theirs; archived (`archived_at`) and
  superseded (`superseded_by_agent_id`) agents release theirs, so a new agent
  can take it. A replacement takes over its predecessor's tint when the
  supersession is recorded. *(Superseded 2026-10-29 by #4448 — see the entry
  above: a superseded agent holds its tint until it is archived, and there is
  no inheritance.)*
- **More than six agents.** The tint held by the fewest of the user's agents,
  lowest number on ties. Repeats are unavoidable past six, and the name stays
  in the legend and tooltip.
- **Backfill.** Existing agents are assigned once, per user, oldest first by
  `created_at`. Some existing monograms change colour once.
- **Merchants and contacts keep the name hash.** Only agents have a stored
  tint; `Monogram` takes an optional `tint` and falls back to the hash, and
  `seriesColorForAgent({ name, avatarTint })` prefers the stored tint.

Declined alternatives, compared in session: marking collisions (a stroke or a
legend marker), pattern fills, and adding more tints. Storing the assignment
was chosen because it removes the collision for the agents a user actually
sees rather than making it legible.

The rule was restated in several places and all of them were rewritten in the
design-system slice (#4430): `docs/product/design-system.md` (the series
palette paragraph, the avatar-tints section and its Collisions paragraph, the
`PageHeader` leading note, the shared agent row),
`docs/product/screen-recipes.md` § Agent Detail, `lib/avatar-tint.ts`,
`components/ui/Monogram.tsx`, `lib/analytics-series.ts`,
`components/ui/StackedBarChart.tsx`, `components/analytics/SpendSection.tsx`,
`dashboard/MoneyPanel.tsx`, `haven/AgentRow.tsx`,
`components/analytics/AgentsTable.tsx`, `packages/ui/src/tokens.css` and the
`/design-system` specimens. Two sentences flipped with it: "renaming an agent
changes its colour" is now false, and "two agents can hash to the same tint" is
true only past a user's first six.

---

## 2026-10-21 — retire the pending-promotion digest (#666)

Owner decision, 2026-10-21: the "📦 Pending promotion: dev → main" issue
(#666) was not being used, so it is closed and the workflow that kept it,
`promotion-digest.yml`, is deleted with its metrics script and tests.
Closing the issue alone would not have held — the workflow upserted on every
push to `dev` and would have opened a fresh one. What is awaiting promotion is
now the `main...dev` compare (or `git log --first-parent origin/main..origin/dev`);
`branch-and-release-flow.md` § *What's in prod vs. pending* holds the rule. The
two #2767 filing-bar figures it printed go with it: #3248 had already reverted
the rule they measured. `scripts/ci/standing-issue-upsert.mjs` stays — the
docs staleness audit still upserts through it — and the `promotion` label is
removed from `.github/labels.yml`.

---

## 2026-10-17 — phone navigation floats; the sheet covers the bar (#4058)

Owner decisions, 2026-10-17, on #4058, from two native-app references the
owner supplied (a floating tab bar; sheets that float over the menu) and a
prototype of both on the real app:

- The tab bar below `lg` is a **floating pill**, near-solid rather than glass
  (shipped solid: without a blur, 95% opacity let page text ghost through
  behind the labels). Its active tab uses the `SegmentedControl` selection
  idiom — a brand-soft fill with a 1px inset brand outline — in place of the
  top rail.
- The bar labels `/transactions` **"Activity"**; the rail, the route and the
  page keep "Transactions". The longer label truncated in the pill.
- The More sheet is a **floating card that covers the bar**, with its own ✕
  and a scrim shading to the viewport bottom. This supersedes the #4053 entry
  below on one point only — that the sheet "stops at the tab bar's top edge":
  with a floating pill that edge cut through the pill and left the strip
  around it undimmed, which the owner flagged. The sheet is now modal
  (`aria-modal`, the page `inert`). The three-way theme control stands.

## 2026-10-17 — the phone More menu is a bottom sheet; its theme choice is three-way (#4053)

Owner decisions, 2026-10-17, on #4053. Below `lg`, More opens a **bottom
sheet** that stops at the tab bar's top edge, replacing #2820's full-screen
drawer (the desktop rail stretched to the screen, which covered the tab bar
and left More floating over it as "Close"). The sheet carries the account with
a visible Log out, only the destinations the tab bar lacks, and the theme
control; the desktop rail is unchanged.

The sheet's theme control is a **three-way `SegmentedControl`** (Light / Dark /
System). That supersedes, for the phone sheet only, #2953's rule that the
quick theme control is a two-state flip and the three-way choice lives only in
Settings → Theme. The owner chose it over keeping the two-state row restyled.
The desktop rail keeps the two-state flip. `components/ui/ThemeToggle.tsx`'s
header states the current rule.

---

## 2026-10-09 — any of the three maintainers merges a promotion (#3798)

Owner decision, 2026-10-09: all three maintainers — @d-hinders,
@AntonioSaaranen, @PhilipEriksson — can merge a `dev → main` promotion, not
only the owner. **No ruleset change up front.** The owner merged #3794
(behind `main`) under the current rules with an ordinary **Merge pull
request** button and a merge-commit form, so the first step is to test
whether partners can already do the same: on the next promotion PR, a partner
clicks merge and the result (who, which PR, allowed or the exact refusal) is
recorded on #3798. A rule changes only if that test shows partners are
blocked, and then only by a new owner decision. Both partners hold the access
every post-merge step needs (Railway prod DB snapshot, deploy and migration
logs; Vercel; the funded prod wallet for the real-payment canary). The
2026-09-26 decision above stays as written. An authenticated ruleset read the
same day shows `Dev gate` (18134280) with **no bypass actors** and the
admin-role `always` bypass only on *Haven automerge rules* (18021461), so how
GitHub admits the behind merge at all is unconfirmed until the partner test
lands. `branch-and-release-flow.md` § *Promotion to production* holds the
rule.

---

## 2026-10-01 — sub-agent budgets: the agent submits its own signatures; the owner relay is optional (#3506)

The 2026-09-27 entry below stands: issuance is owner-governed, and A's delegate
key only signs within the owner-approved envelope. What it also said, that the
owner relays each signature (`POST /agents/:id/sub-budgets/:id/sign`), was the
transport, not the governance. The governance step is the owner's issuance: it
decodes A's own budget delegation and refuses a child wider than it in amount,
expiry or recipient before anything is signed, and the children are built
server-side, so A's key can only sign the bytes Haven built inside that
envelope. Making the owner carry the resulting signature added no check —
`POST /sub-budgets/:id/submit` (A's own route) already verifies the signature
recovers A's delegate key over those exact bytes before opening a row.

So the owner relay is dropped from the flow: the owner issues from the
dashboard (JWT only, no passkey — Haven builds the rows), agent A discovers its
pending sign targets, signs each row with `haven_sign { sub_budget_id }` and
submits it with `haven_submit { sub_budget_id, signature }`. The owner route
stays as an optional relay, not deleted: #3505's qa-dev leg relays through it,
and nothing it accepts is wider than what A's own route accepts. Threat model
confirmed by the owner on #3506 (2026-10-01): a compromised owner session can
grant a sub-budget, the same residual as granting any budget today.

No agent-side sub-budget close tool is added. A stale or unconfirmed close is
recovered inside `haven_submit { sub_budget_id }`: it re-prepares through
`POST /sub-budgets/:id/close`, which checks the chain first, and names
`haven_sign` for the fresh operation (or reports `closed`). An owner-initiated
close surfaces in `haven_get_agent`'s `pendingSubBudgetSignatures` as a row to
sign. That closes the agent's dead ends without new tool surface.

## 2026-09-27 — sub-agent budgets: issuance is owner-governed; the delegate key only signs (#3330)

Issue #3330's "Rule conflict to resolve first". CLAUDE.md § Agent Model makes an
agent editing its own authority owner-authorised (rekey is owner-only) and
treats an agent granting authority to another agent as the same class, while
the ERC-7710 mechanics want the child delegation signed by agent A's delegate
key. The conflict is resolved in favour of the SAFER of the two options the
issue offered: **owner co-signs each sub-budget** — sub-budget issuance is
owner-governed like budget grant/activation itself, and A's delegate key only
SIGNS the already-built child within the owner-approved envelope (`POST
/agents/:id/sub-budgets/:id/sign`, mirroring how the dashboard signs a budget
grant). The alternative — a standing, dashboard-granted "may re-delegate up to
X" right A could exercise without the owner each time — is deferred: it trades
an owner approval per sub-budget for a standing authority that itself needs
revocation machinery, expiry semantics and an audit surface of its own, none
of which exists today. No agent ever signs a delegation naming a different
delegator (A's key never produces authority for B's account directly); A's key
signs only the child whose `delegator` is A's own delegate account, exactly as
#3329's task-budget child already does — the owner-governed issuance step is
what makes that signature an agent acting within an owner-approved envelope
rather than an agent editing its own authority.

## 2026-09-26 — promotions merge behind; no sync-back (#3325)

Owner decision, 2026-09-26, after the 0.5.0-alpha.1 promotion (#3325) could not
merge through the ordinary button. `main`'s `Dev gate` ruleset requires the head
to be up to date; the prescribed cure, a merge-commit sync PR from `main` into
`dev` after each promotion (#1231), became impossible when `dev` went
squash-only (2026-09-07). Three options were put to the owner: drop the
sync-back, temporarily allow merge commits on `dev` for it, or relax `main`'s
up-to-date rule. The owner chose to drop it: both rulesets stay as they are,
and the owner merges each promotion behind from the web UI or API. A
`hotfix/*` merged to `main` now reaches `dev` by a back-port squash PR, which
the sync-back used to carry.
`branch-and-release-flow.md` § *Promotion to production* holds the rule.

---

## 2026-09-25 — request validation enforces by default; the kill switches are global (#3032)

The epic #3028 rollout ended where it began (#3029): the request gate runs
without an operator flag. `HAVEN_REQUEST_VALIDATION` unset (or empty) boots
`enforce`; `off` and `shadow` remain the operator kill switches and are
GLOBAL — an `enforcedModules` entry no longer escapes them. The pre-flip
override existed so slice 1's proof module could enforce under a shadow
default; once the default flipped, a list that silently re-enforced route
files behind an `off` switch would make the switch lie. `enforcedModules`
itself stays (decision 6) as the per-module ROLLBACK list: removing one file
returns exactly that module to shadow without a global switch in front of
every payment route.

Evidence per decision 8 and the #3223 ruling: operations a shadow reading
could prove (traffic in the 2026-09-22 window) flipped on that reading; the 33
of slice 4's 36 operations it could never prove flipped on per-route TEST
evidence — an off-spec body answers the 400 envelope before the handler, a
conformant one reaches it — the same instrument decision 8 allowed for slice
2. The two route modules that still authenticated after request validation
(`agent-passports.ts`, `agent-connection-setups.ts`) moved auth to `onRequest`
first (#3276), so an anonymous off-spec request answers 401 before any 400.
The "is a 400" refusal rule is stated once, in the request-validation
plugin's `schemaErrorFormatter` (`packages/backend/src/openapi/spec.ts`
carries the schema-side wording; no route file restates it).

---

## 2026-09-19 — a prose-only review round cannot loop forever (#3158)

Owner decision, 2026-09-19, prompted by PR #3156 (#3150) running **ten** review
rounds. The owner's words: *"10 review rounds is unacceptable. You need to be
better and work faster."*

Rounds 8, 9 and 10 each returned **0 blocking**, and each delta was made
entirely of comments, docs and commit-message prose. The session followed the
existing stopping rule and looped anyway, which is what makes this a rule
defect rather than one session's misjudgement. Two clauses combined:

- **`nits-only` is the only severity-keyed trigger, and the author may not
  relabel** ("the reviewer's label, never the author's re-reading of it"). That
  bar is right — it is what stops a session rationalising its way out — but it
  means a reviewer emitting `should-fix` indefinitely creates an exit the author
  cannot take.
- **`non-converging` resets to zero on "a different class", and the author judges
  what a class is.** A motivated author always finds a distinction, and the
  counter never forced an exit across either stretch of #3156 — rounds 1–7 on
  classifier escapes, rounds 8–10 on prose. That reading of the round history is
  #3158's diagnosis, taken from the session rather than from the repo: the
  branch was amended and then squashed, so the merged PR carries two commits and
  the per-round history is not recoverable from git.

Underneath both: **reviewing prose adversarially generates prose findings.** A
full pass over a comment-only delta reliably finds more wording to correct,
which is itself a prose delta earning another pass. That is the engine that
turned seven rounds into ten.

**The decision.** `ship-next`'s stopping rule gains a fourth trigger,
**prose-loop**, and a scoping sentence:

- Two consecutive rounds returning only `should-fix` **on prose**, with no
  `blocking` and no code change between them → fix, open, residue under
  **Not filed**.
- A prose-only re-review verifies **the changed claims against their
  instruments** — run each, do not read it — rather than reopening an
  adversarial pass over the whole diff.

It keys on **the delta**, never on the author re-reading a severity label, so
`nits-only`'s bar survives intact. It ranks above `nits-only` and below
`fix-traceable` and `non-converging`.

**What was deliberately NOT decided: a cap on review rounds.** Rounds 9 and 10
were *correct* — the session had written a wrong mechanism description three
times running, and the reviewer caught it each time. A cap would have shipped a
file whose comments misdescribe its own code, on a PR arguing that a second copy
always drifts. The loop's shape is the defect, not its existence. The closing
rule is unchanged: this ends the fix loop, never the review.

The durable half already shipped in #3150 — `preflight.test.mjs`'s
`every runnable claim the composite-action prose makes is true` executes each
sentence's assertion, so a prose edit that outruns the code reddens instead of
needing another round. The rule generalises what that test does.

---

## 2026-09-11 — accounting connections: self-serve, provider-generic, dev-only (#2858)

Planning session, owner + Claude, 2026-09-11; reviewed the same day by
@AntonioSaaranen and @PhilipEriksson, every finding fixed in the tickets. The
epic turned the Fortnox reporting feed — a demo that needed a hand-written SQL
grant — into an **accounting module** a user sets up alone from Settings. The
build was fourteen slices (#2859–#2872); this entry makes the owner decisions
durable, as #2872 was asked to. The rules as they stand today are in
[`docs/product/accounting-connections.md`](../product/accounting-connections.md)
and [`docs/operations/accounting-feed.md`](../operations/accounting-feed.md);
where those differ from this record, they and the code win.

**Owner decisions recorded 2026-09-11** (verbatim in substance from the epic):

- No paid tiers yet; every dev user is entitled (`HAVEN_ACCOUNTING_ENTITLEMENT_MODE=all`);
  the entitlement table stays for later tiers.
- Prod shows the feature as *Coming soon*; exposing it needs a new manual
  decision (#2876).
- No organisation entity above the user yet; do not build multi-user, but key
  the connection so an account id can replace the user id later.
- Make the module generic and rename backend and database as needed: a full
  rename from "reporting" to "accounting", not the connection table only.
- Connections live in Settings; the feed page stays at `/accounting`.
- Several connections allowed, exactly one active feed destination; switching
  is first-class; old payments are not re-fed.
- Backfill choice on connect: from now (default) or since a date.
- Disconnect revokes at the provider where possible and keeps history.
- Fortnox stays on user-consent OAuth for now; the service-account move is
  part of prod enablement.
- Accounted's paste-a-scoped-API-key auth is acceptable.
- Settings: suggested account hint (non-asserting) and auto-feed only; the
  supplier stays per merchant.
- Non-asserting per provider: use the platform's native unbooked object where
  one exists without asserting an account; otherwise document upload with
  metadata. Decided per connector in its own issue.
- SEK-only ledgers for now, with a follow-on for multi-currency (#2877)
  because most payments are USDC.
- Connection states, in-app status and sidebar badge; no email notifications
  yet.
- Background retry; encrypted secrets at rest.
- Transactions page gets a badge and a CSV export inside this epic;
  accounting-format exports are not free-tier.
- Agents and MCP get nothing new; mobile browser must work, no
  mobile-specific design.
- Signing up for the Accounted sandbox is part of its issue; Light and
  Igdrasil access is asked for separately by the owner.

**Rules the review added, also owner-adopted the same day:**

- **The feed-from rule binds every connector**: `feed_from = now` at connect
  and at activation; only the explicit backfill choice moves it earlier.
- **The epic's one data migration is schema-only and reads no environment**
  (Antonio's B1): rows copied with `secrets_key_version = 0`, encrypted by a
  boot-time job once `HAVEN_SECRETS_KEY` exists, new writes failing closed
  without it. Prod's key moves to #2876.
- **A post-push scope failure keeps the sync row `pushed`** and flips only the
  connection (B2); `skipped` is reserved for a refusal on the create call
  itself. Pinned in the connector conformance suite.
- **Rename, not drop** (Philip): the old connection table was renamed
  `fortnox_connections_retired` by #2860 and dropped by #2872 only after the
  product verification — which is what made #2872 money-path.
- Verify and reopen stay feed-scoped (`/accounting/feed/*`); no provider-scoped
  duplicate. `Retry-After` is a courtesy, never load-bearing. "Adding a scope
  forces re-consent" was overstated and corrected: existing grants keep
  working without the new scope.

**Kept unverified on purpose:** that the connecting Fortnox user must be a
system administrator with an integration licence. Stated only in the runbook's
*Provider notes*, labelled unverified; not in the product doc and not in
external copy (review on #2905 removed it from the product doc).

**Invariants preserved** (#491, `CLAUDE.md`): the feed never asserts VAT,
accounts or rows; never blocks settlement; is idempotent on
`(provider, payment_id, user_id)`; Haven never holds keys or moves funds
through it; copy never claims "audit-ready" or "your books are done" (both
banned by the copy lint since #2859).

## 2026-09-04 — `latest` follows every release, prerelease included (#2536)

A bare `npm install` / `npx` resolves the `latest` dist-tag and never the
highest version number, so a run of prereleases leaves `latest` behind: this is
how `npx @haven_ai/connect` came to install a build 34 releases old. The owner
decided on 2026-09-04 that a prerelease publish also points `latest` at itself.
The prerelease tag stays, so `@alpha` keeps resolving.

Mechanism and the canonical record:
[`docs/operations/agent-discovery-listings.md`](../operations/agent-discovery-listings.md)
§ *The `latest` dist-tag*.

**Why the release rule says "verify with `npm view`, not a green workflow"
(#2647).** The tag move is a separate `main`-only `promote-tags` job with its
own npm token, because Trusted Publishing authorises `npm publish` and nothing
else. A promotion can therefore be *half green* — published, `latest` unmoved.
The 0.1.35-alpha.0 release published all five packages and failed all five tag
moves with E401. Re-run that one job rather than cutting a new version.

## 2026-09-02 — retirement is deletion, not accommodation (#2413)

Epic #1440 originally promised that legacy Safe accounts and balances stay
**readable**: `GET /user/safes`, rename, re-default, unlink and balances
untouched, a legacy account rendering in full with an inert `RetiredRailNotice`
where the spend action used to be. Three later narrowings ended that, the last
effectively for good:

- **#2020** reversed the `GET /machine-payments/allowances` half — 410 on the
  retired rail.
- **#2055** removed the approval queue's history from transaction, x402 and
  activity reads (owner call on #2021). Evidence rows preserved; approval-executed
  legacy payments no longer appear in history responses.
- **#2413** stopped Haven rendering legacy accounts at all, on the owner
  decision of 2026-09-02. Six list queries — the three account lists, the agent
  list and the two dashboard lists — filter to `account_type =
  'delegator_hybrid'`, so `GET /user/safes` returns no legacy account and the
  agent list returns none of their agents. `RetiredRailNotice` is deleted along
  with every `account_type` branch behind it (the filter is asserted by `packages/backend/src/infra/repositories/__tests__/legacy-account-funnel.test.ts`).

Read the readability promise as history: the rows are untouched and a direct
database query still finds them, but no account, agent or dashboard surface
displays them and nothing on-chain changed. **`GET /transactions` is NOT among
the six** — neither `LIST_BASIC_SAFES_FOR_USER_SQL` nor
`LIST_AGENTS_FOR_TRANSACTION_FILTERS_SQL` carries a rail predicate, so
transaction history still spans every account and agent row (asserted by `packages/backend/src/routes/__tests__/transactions.test.ts`) and legacy names
still render in that screen's picklists (#2669, found by review after the first
sweep read "no Haven surface" as complete). Dropping the rows outright remains a separate, still-open
decision, blocked on `payment_intents`' RESTRICT foreign key.

## 2026-08-27 — the Agent Passport is delegation-rail only (#2138)

Passport issuance was never gated by rail, so a legacy-rail agent could hold
one — and a retired rail cannot transact, so there is no spending for a contract
to govern. The owner decided on 2026-08-27 that issuance is delegation-rail
only. Passports **already issued** on a legacy account are deliberately left
alone and report `policyEnforcedOnchain: false` (asserted by `packages/backend/src/modules/passport/__tests__/passport-controls-rail.test.ts`); no sweep was authorised.

## 2026-08-21 — the reviewer pass runs on every PR

The one piece of history that is also a live rule, so it is **not** moved here:
the verbatim owner decision stays in [`CLAUDE.md`](../../CLAUDE.md) §
*How shipping is governed*, beside the rule it produced. Recorded here only so
the index is complete.

## 2026-08-15 — prefer erc7710 over the EIP-3009 bridge (#1450)

> **Owner decision (#1450, recorded verbatim):** "Prefer erc7710 whenever the
> account is on the delegation rail and the merchant advertises
> `extra.assetTransferMethod: "erc7710"`; fall back to the EIP-3009 bridge
> otherwise. Decided by the owner in-session 2026-08-15."

The reason is structural, not aesthetic: erc7710 has **no funding leg**, so the
entire stranded-delegate-funds class — hot balances, sweeps, the
delegate-balance monitor, epic #713's reconciliation — is *absent* on the
preferred path rather than something Haven keeps reconciling. Recipient-pinned
budgets were already erc7710-only, so they stop being a special case and become
the ordinary one.

What it does **not** change: the backend still selects the scheme from the
authorize request's payTo shape and clients still say so explicitly with
`settlementScheme` (#1360, asserted by `packages/backend/src/modules/x402/__tests__/scheme-selection.test.ts`); and merchants have not caught up — facilitator-side
erc7710 support is still thin, which is why the 3009 bridge stays. What changes
is which scheme a *client* reaches for first when the merchant supports both.
Epic #1450 makes that reachable from the SDK, the local signer and the hosted
MCP tools.

## 2026-08-14 — retire the Safe rail entirely (#1440)

> **Owner decision (2026-08-14, #1440):** *we no longer build on Safe — the
> entire rail is to be retired, not just frozen.*

This superseded the AllowanceModule half of the #834 decision below. There is
no import-only path: import answers 410 like every other inflow, and the rail
cannot spend.

### The closures, in order

- **#1984 shut the INFLOW.** All four Safe inflows answer HTTP 410 —
  `POST /safe/deploy` (passkey-owned), `POST /user/safes/deploy`
  (wallet-owned), `POST /user/safes` (import) and the legacy `PUT /user/safe`
  link (asserted by `packages/backend/src/routes/__tests__/safe-inflow-retired.test.ts`). Signup provisions a passkey-owned Hybrid DeleGator unconditionally via
  `POST /accounts/hybrid`; the `NEXT_PUBLIC_DELEGATION_ONBOARDING` dark-launch
  flag of #886 is gone with the fork it used to choose.
- **#1986 shut the SPEND.** An account marked
  `execution_rail='allowance_module'` — or carrying no Safe row at all, which
  resolves the same way — gets HTTP 410 from `POST /payments`,
  `POST /payments/:id/sign`, `POST /x402/authorize`, `POST /x402` and
  `POST /machine-payments/send`, fail-closed with nothing written (asserted by `packages/backend/src/routes/__tests__/allowance-rail-retired.test.ts`). The refusal
  precedes the allowance read, so no chain call is made and no intent row is
  written.
- **#1987/#1988/#1989 deleted the machinery.** The AllowanceModule execution
  half and the allowance-nonce coordinator, the legacy x402/MPP orchestration
  and off-chain coverage arithmetic (#1987); the Safe-deploy implementation,
  both deployers, the owner-change builders and the five approver routes
  (#1988); and every legacy Safe screen — Send modal, approval queue,
  Approvers, `/approvals` (#1989).
- **#2259 closed the last activation path.** It deleted
  `POST /agent-connection-setups/:id/wallet-approval` and the status-GET
  reconciliation that also activated an agent from a live on-chain allowance, so
  no Haven path activates a retired-rail agent any more.
- **#2055 removed the approval queue outright.** `routes/approvals.ts` deleted
  and `/approvals` deregistered (404, superseding #1986's readable-and-rejectable
  410 interim); the INSERT helpers died with
  `infra/repositories/approval-requests.ts`; migration 070 dropped the
  `approval_requests` table itself.

Two later closures are recorded ABOVE this section rather than in this list,
because they were separate owner decisions and this log runs newest-first:
**#2020** made `GET /machine-payments/allowances` answer 410, reversing #1986's
left-readable half, and **#2413** stopped Haven rendering legacy accounts at all
— both under [retirement is deletion, not
accommodation](#2026-09-02--retirement-is-deletion-not-accommodation-2413). A
reader sent to this anchor for "the closure sequence" needs those two as well
(#2640).

### What deliberately survives, and why

This is the half a sweep gets wrong in the direction of overclaiming.

- **`rails/allowance-module.ts`, trimmed to reads-only.** Its three surviving
  exports are not AllowanceModule code at all and each has live consumers —
  the lists below are the ones the retirement enumerated, **not an exhaustive
  census**, and more have been added since (`haven-reviewer` found four on
  2026-09-07: `modules/x402/settlement-sweeper.ts`,
  `infra/chain/redeemed-delegation-scanner.ts`,
  `infra/chain/settlement-transfer-verifier.ts` and `routes/agents.ts`). The
  authoritative roster is the assertion in
  `packages/backend/src/testing/__tests__/mock-factory-exports.guard.test.ts`.
  `getRelayerWallet` → `rails/sweep.ts`; `getTokenBalance` →
  `infra/delegate-balance-monitor.ts`, `modules/mpp/sweep.ts`,
  `modules/mpp/evidence.ts` and `routes/agent-rekey.ts`'s residual-hot-balance
  check; `getProvider` → `infra/chain/ethers-client.ts`,
  `modules/accounts/portfolio.ts` and `safe-details.ts`. `lib/safe-tx.ts`
  survives the same way on the frontend.
- **Sweep machinery** (`POST /machine-payments/sweep/prepare` and `/submit`).
  Sweep moves stranded delegate balances *back* to the user's account; closing
  funds recovery alongside spending would strand exactly the money this
  retirement exists to make safe. It is also shared with the live #946
  EIP-3009 bridge, so it is not residue of the retired rail (the routes are asserted by `packages/backend/src/routes/__tests__/machine-payments-sweep.test.ts`).
- **`POST /safe/exec`**, owner-signed and relayed for gas only (asserted by `packages/backend/src/routes/__tests__/safe-exec.test.ts`).
- **The typed rail seam** (`rails/execution-rail.ts`), for reversibility (asserted by `packages/backend/src/rails/__tests__/execution-rail.test.ts`).

### Legacy passkey-Safe recovery (#1229) — narrowed by #1989

A passkey Safe is deployed single-owner, threshold 1, so its only recovery was
preventive: a second owner added while the first passkey still worked, via
**Approvers**. That surface is deleted with the rest of the Safe-creation
machinery — Haven neither signs nor now constructs an owner change.

What this does and does not mean. `POST /safe/exec` stays **open** (asserted by `packages/backend/src/routes/__tests__/safe-exec.test.ts`), so any
owner-signed Safe transaction — moving funds out included — still executes, and
a passkey already enrolled as an on-chain owner still authorises there against
the Safe's live owner list (the `credential_id` field migration 056 made
possible). **What #1989 removed is the SCREEN, not the route**, and that
distinction decides who is actually self-served: the legacy Send modal is
deleted, so nothing in the dashboard composes an arbitrary Safe transfer any
more. A **wallet-owned** Safe loses nothing real — its owner signs at Safe's own
interfaces. A **passkey-owned** Safe has no such fallback, because Haven's
passkey Safe signer is a custom WebAuthn scheme Safe's interfaces do not
understand: the signing plumbing survives in `lib/safe-tx.ts` and
`POST /safe/exec`, but no product surface drives it.

Accepted as a narrowing because the epic's census found **no passkey-owned
Safe** — stated here rather than glossed, because "the route is open" is not the
same as "the user can do it".

**What the census is, exactly:** an enumeration of the 15 Haven-deployed Safes
on **Base mainnet**, current as of the deletion merges — 13 distinct external
owner EOAs plus **one relayer-owned Safe** (`0xa0e9…0eb9`, wound down as its own
step, #1985). It is **not a proof** and it does **not** cover the dev, staging
or testnet populations (the epic separately counted 7 dust Safes on Base Sepolia
and 1 Gnosis pilot import). The population can only shrink, since
`POST /safe/deploy` has answered 410 since #1984 — but "can only shrink" is not
"is empty". Where a Safe *is* owned by an external EOA, that owner adds or
removes owners directly through Safe's own interfaces with their own key —
Haven must never be the only path to that, and is not. A lost passkey with no
backup remains unrecoverable **on-chain**, by the user and by Haven, exactly as
before. User-facing wording:
[`docs/product/account-recovery.md`](../product/account-recovery.md).

### Historical Safe references

Retained because they are where an EOA owner of a legacy Safe manages it
independently of Haven, and for reading the retired code:
[Safe docs](https://docs.safe.global),
[Safe modules](https://docs.safe.global/advanced/smart-account-modules),
[Safe guards](https://docs.safe.global/advanced/smart-account-guards).

## 2026-08-14 — passkey removal aligned with the one-signer policy (#1199)

#1153 relaxed the ≥2-signer floor on `remove_owner` but deliberately scoped
itself to that action, leaving `remove_passkey` with its own inline floor. The
asymmetry was recorded as an open question and closed by PR #1420 on
2026-08-14, taking option 1 on the issue: **match `remove_owner`**.

Both actions now refuse exactly one thing — the removal that would leave the
account with **no signer at all** (asserted by `packages/backend/src/routes/__tests__/hybrid-signers.test.ts`) — mirroring the `CannotRemoveLastSigner`
invariant the account enforces on-chain
(`packages/backend/src/rails/hybrid-signer-actions.ts`). There is no Haven-side
≥2 floor on either action, on any chain.

`CLAUDE.md` carried the pre-#1420 sentence ("`remove_passkey` still refuses to
drop below two, on every chain") for 24 days after this landed. It survived
because `hybrid-signer-actions.ts` was not in that file's `covers:` list; #2639
corrected the sentence and added the file.

## 2026-08-07 — single-signer accounts are permitted (#1153)

> **Owner decision (2026-08-07, recorded verbatim on #1153):** "convert this
> from a block to a warning instead, the user should be able to move to a one
> signer set up."

Haven's own ≥2-signer floor was a *gate* under #908 and became a **post-funding
recommendation**, because a wall at onboarding blocked the one-Face-ID flow at
the moment a user has nothing at risk. Nothing refuses a single-signer account
now: not provisioning, not grant activation, not `remove_owner`.
`modules/accounts/mainnet-gate.ts` classifies
(`needsBackupSignerRecommendation`, asserted by `packages/backend/src/modules/accounts/__tests__/mainnet-gate.test.ts`) rather than gates, and
`user_safes.single_signer_waiver_at` (migration 046) is recorded as history,
required for nothing (as of 2026-09-07).

The consequence is delivered where a human can read it: the dashboard requires
an explicit confirmation naming what is lost before it calls. An
`acknowledge_single_signer` flag was rejected on the issue — it is still a block
to any non-UI caller, which is the thing being removed.

The account itself still enforces ≥**1** signer on-chain
(`CannotRemoveLastSigner`); dropping to zero bricks the account rather than
merely making it unrecoverable, which is a different guard and was never
relaxed.

## 2026-07-15 — recipient-pinned budgets are erc7710-only

3009-mode structurally requires an **open (unpinned) budget**: a
recipient-pinned delegation cannot fund the agent EOA. Rather than special-case
it, pinned agents are erc7710-only
(`modules/x402/delegation-authorize.ts`). Owner decision, 2026-07-15.

## 2026-07-12 — session rail retired outright (#834)

> **Owner decision (#834, recorded verbatim) — SUPERSEDED for the
> AllowanceModule half:** "Legacy AllowanceModule stays as an IMPORT-ONLY path
> for existing Safes (dev-pilot); no new accounts get it. Sweep machinery and
> the delegate-balance monitor stay while any funding-leg rail lives. Session
> rail retired outright — zero external customers, retirement not migration.
> Decided by the owner in-session 2026-07-12."

**Superseded by the owner decision of 2026-08-14 (#1440)** for the
AllowanceModule half only. The sweep and delegate-balance-monitor clause
**still stands** and is why both survive — the #946 EIP-3009 bridge is a live
funding-leg rail. The session-rail clause is unchanged.

The Smart Sessions / ERC-7579 session-key rail is retired outright: its backend
modules are deleted, and accounts still marked `execution_rail='session_key'`
get HTTP 410 (fail-closed, nothing written) from `POST /payments` and the x402
machine-payment path (asserted by `packages/backend/src/routes/__tests__/payments-session-rail.test.ts`). The session-rail `agent_recipients` table and route were
dropped in #880, dead after this retirement.

Reference for the retired rail:
[Rhinestone Smart Sessions](https://docs.rhinestone.dev/home/concepts/session-keys).

## Judged obsolete rather than relocated (#2639)

Three passages of the pre-#2639 `CLAUDE.md` were **not** carried into either
file, recorded here so each omission is a decision rather than an accident.

1. *"Legacy AllowanceModule records remain readable only; Haven offers no
   re-onboard, pause/resume, re-key, or revoke controls for them. Owners manage
   any remaining Safe permission outside Haven where they have access;
   replacement agents use the live delegation flow."* Obsolete since #2413: no
   account, agent or dashboard surface renders a legacy account or its agents, so a list of
   controls Haven declines to offer for them describes a screen that does not
   exist. The surviving half — an EOA owner manages their Safe at Safe's own
   interfaces — is stated under #1440 above.
2. The `## Architecture — Five Components` section — the component diagram, the
   *Haven Control Layer* responsibility list and the *Protocol Adapters* list.
   An operating manual states the live architecture, which the delegation-rail
   paragraph does. The nearest live equivalent is
   [`docs/architecture/01-system-context.md`](../architecture/01-system-context.md),
   which `CLAUDE.md` now links — but read it knowing what it is and is not: it
   carries the **trust boundaries** well, its decomposition is by deployed
   component (web app / hosted MCP / backend / relayer / local signer) rather
   than by the *Haven Control Layer* / *Protocol Adapters* split this section
   used, and its primary diagram is flagged in that doc as the RETIRED
   baseline. Named by `haven-reviewer`, because "the component model is
   maintained there" was more than the target supports. Named here because haven-reviewer found it
   dropped rather than declared, which is a different thing from dropped.
3. The `private: true` workspace-pin rationale in full (the `mcp-server`
   misclassification narrative and the npm-version-dependent `npm ci`
   mechanism). The rule and its dividing line are in `CLAUDE.md`; the full
   reasoning is in [`scripts/README.md`](../../scripts/README.md), which
   `CLAUDE.md` links, and in `docs/regulatory/casp-changelog/2026-08-17-1526.md`.

## Approval-queue history readability waived (#2021 / #2055)

The #2021 owner decision waived queue-history readability, which is what let
#2055 delete the routes and drop the table. The no-DELETE-first foreign-key
discipline preserved every evidence row.

## The `agent_allowances` mirror is gone (#2020 / #2263)

The `allowances` array on an agent has been a derived **view** since #1090,
projected from the agent's active `agent_delegations` rows (asserted by `packages/backend/src/infra/repositories/__tests__/agents-allowances-retired.test.ts`). The
`agent_allowances` table was a mirror of it: #2020 deleted its last writer
(`copySetupAllowancesToAgent`) and #2263's migration 075 dropped the table
itself, so there is no mirror left to be out of step with the view.

**The two `allowance_amount` shapes.** The field on the derived view is
human-decimal (`rails/delegation-budget-view.ts` builds it with
`formatTokenValue`); the identically named field on the connect-setup schemas is
atomic. The OpenAPI spec names them apart as `allowanceHumanAmount` /
`allowanceAtomicAmount` (#2295) and, since #2408, **tells them apart**:
`formatTokenValue` emits only `"0"` or `<integer>.<2–6 fraction digits>`, so the
human pattern is `^(0|[0-9]+\.[0-9]{2,6})$` and rejects an atomic `"500"` (asserted by `packages/backend/src/openapi/spec.test.ts`). `"0"`
is the one value both shapes share, and it is genuinely the same number in both.

Two things this does **not** license: a consumer must never *sniff* the shape at
runtime — the discrimination is an assertion about one known emitter, not a
property of the string — and nothing on the wire changed. The pattern is a guard
that catches an emitter drifting to atomic, which is what #2392 measured
slipping through.

## Base became the runtime default, not only the documented one (#990)

`DEFAULT_CHAIN_ID` in `@haven_ai/core` is the single home for it (asserted by `packages/backend/src/__tests__/chain-default-guard.test.ts`). Migration
`034_base_default_chain` set the `user_safes`, `payment_intents` and
`approval_requests` column defaults to Base for future rows — existing rows keep
their stored chain, so a live Gnosis Safe stays on Gnosis. A guard test flags
new bare numeric chain fallbacks in the shapes it covers (`??` / `||` including
quoted, default bindings, ternaries, `if (!x) x =` conditional assignment, SQL
`COALESCE`, and trailing call/SQL args for the unambiguous Base ids), widened by
#1046, which also line-scoped the allowlist and extended the scan to
`packages/core`. It is a partial net whose limits are documented in the guard
itself, not a closed guarantee.

Two deliberate exceptions survive. `routes/hybrid-accounts.ts` still defaults to
Base **Sepolia** (`chain_id ?? 84532`, the sanctioned fallback the `packages/backend/src/__tests__/chain-default-guard.test.ts` allowlist permits) — a leftover of the #745 dark-launch
wiring, **not** a live dark launch: #1984 removed
`NEXT_PUBLIC_DELEGATION_ONBOARDING` and onboarding is unconditional, so callers
pass the chain explicitly and the fallback is vestigial. And
`HAVEN_DEPLOY_CHAIN_IDS` (#679) separately scopes which chains a deployment will
*serve* (as of 2026-09-07) — a default is what you get when you say nothing; the served set is what
you may ask for.

## The closing keyword reaches three surfaces (#2276 / #2320 / #2382)

Why `CLAUDE.md`'s branch-model callout says to write the closing keyword
**bare**, on the body, the title and the commit messages alike.

- **#2276** — PR #2272 merged with `Closes` in its body and closed
  [#2268](https://github.com/d-hinders/Haven-AI/issues/2268), the very issue
  three separate written promises said would stay open. `Closes` is a GitHub
  keyword, not prose.
- **#2320** — PR #2314, which introduced the close guard, had a blameless body
  (it closed only its own issue, #2276) and closed #2268 **again**, from a
  commit message that merely *described* the original incident. GitHub honours
  the keyword in every commit message that reaches the default branch, and via
  the squash subject in the pull-request title. The guard reads all three.
- **#2382** — the opposite failure: a code span suppresses the keyword in a
  rendered **body** but not in a raw **commit message**. PR #2364 carried a
  backticked keyword, `closingIssuesReferences` was empty, nothing linked at the
  merge, and the issue was closed by hand. So the two surfaces fail in opposite
  directions and **bare** is the only form that behaves the same everywhere.

Mechanism and the incidents in full:
[`docs/contributing/autonomous-pr-loop.md`](../contributing/autonomous-pr-loop.md).

## Design-quality workflow v2 — what each gate learned (#904)

- **Visual regression (#2318, #2635).** The clause once said "`/design-system`
  is pixel-compared", while the job had run every `e2e/**/*.visual.spec.ts`
  since #897/#1863 — the direction that matters, because it is the sentence a
  reader uses to decide what a green tick licenses. #2318 named the real set and
  made the job print the baselines it actually compared
  (`scripts/ci/visual-baseline-inventory.mjs`); a screen absent from that list
  has no baseline at all. #2635 then **removed** the whole-page `/design-system`
  capture: it dominated the job's failure history — 5 of a 12-failure sample as
  first counted, 7 of 12 when review re-derived it — and it failed on **diff
  magnitude**, stable diffs of 1% to 23% of the image on branches unrelated to
  the page, which is non-determinism no timeout closes.
- **Rendered review (#2636).** "A finding from either pass pauses auto-merge"
  was a blanket rule; it now pauses on `blocking` or `should-fix` and not on a
  `nit`, and the evidence capture narrowed to three triggers. Corrected in
  `CLAUDE.md` *before* #2639 rather than during it, on `haven-doc-reviewer`'s
  reasoning: #2639's acceptance criteria forbid changing any rule's meaning, so
  a stale sentence left standing would have been faithfully relocated into the
  new operating manual rather than corrected — locking the error in.
- **Design-system coupling (#898, #1023).** Blocking on every PR with a sticky
  comment explaining the finding.
- **Cold-agent QA (#2538).** The weekly `qa-explore-ui` cadence gained a second
  scenario pointing the other way — a fresh agent given only a dev URL, scored
  on whether it can get its user set up. Both are owner-armed Routines, never CI
  jobs; the cold one additionally *cannot* be a CI job, because an agent inside
  this repository's own runner is not cold and its discovery score would stop
  meaning what it says.

## Historical — the POC scope and success criteria

The original Safe-rail POC feature set, delivered and since re-based. Items 2,
6, 7 and 9 describe flows that are now retired (see #1440 above): Safe
import/linking answers 410, the legacy Send screen and the Safe
owner-management surface are deleted, and per-token AllowanceModule allowances
are no longer the policy primitive. Read it as what was proven, not as what to
build.

1. User account creation and authentication
2. Safe import / linking on Gnosis Chain (users bring an existing Safe)
3. Dashboard with linked Safes and consolidated balances
4. Inbound/outbound transaction history
5. Token balance view with main balance denomination
6. Manual transaction sending (connected wallet signing)
7. Agent creation with per-token on-chain allowances
8. Agent credential (API key) generation and management
9. Safe owner management (minimal in current UI)
10. Contact naming / address book
11. x402 payment authorization (agent encounters 402, Haven handles payment)

> **Success criterion, as written:** A developer can sign up, link a Safe, fund
> it, create an agent with on-chain allowances, and have that agent
> autonomously pay for an x402-enabled API call — all through a clean,
> intuitive interface.

## Historical — the phased roadmap

**Phase 1: Core wallet infrastructure (POC)** — delivered, then re-based.
Agent identity and credentials, and the API for agent auth and payments, stand.
Two items were retired by #1440 and replaced rather than completed: on-chain
allowance enforcement via the Safe AllowanceModule with an over-limit auto-queue
(enforcement is now the delegation's caveat enforcers, and over-budget reverts
rather than queueing), and Safe transaction construction and execution (the
account redeems a signed delegation via sponsored UserOps).

**Phase 2: Protocol integration** — x402 client support (shipped), Stripe MPP
integration, category-based policies, receipt/proof management, micropayment
batching.

**Phase 3: Platform and ecosystem** — multi-chain support, merchant-side payment
acceptance, third-party SDK, multi-agent coordination, fiat ↔ crypto bridging.

Category-based, protocol-based and per-hour-rate agent policies belong to Phase
2 and are not implemented today.
