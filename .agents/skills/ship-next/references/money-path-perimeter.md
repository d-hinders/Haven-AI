# Money-path perimeter — annotated

Loaded by [`ship-next`](../SKILL.md) § *Merge Gate* when you need the reasoning
behind a money-path path. The authoritative answer is
[`.github/money-path-globs.json`](../../../../.github/money-path-globs.json) (#1030);
this file is its annotated twin, and `scripts/ci/money-path.test.mjs` holds the two
**equal** (#4177).

## How the test reads this file

Only a line of exactly the form ``- `<path>` `` counts as a perimeter entry: a
hyphen, one space, one backticked repo-root path, nothing after it. A backticked
path anywhere else (in a sentence, a heading or a parenthetical) is prose and is
not read. Every list item in this file must be such an entry, whatever its
marker (hyphen, star, plus, `1.` or `1)`), indent or `>` blockquote: a list item
that names a path and then explains it is a near miss, and the test fails on it
rather than skipping it, because a skipped near miss reads to a human as perimeter
while the machinery never sees it.

Code fences are not special. An entry inside a fence still counts, and a `## `
line inside a fence still switches the section. That fails closed: a fence can add
a finding, never hide one. So do not put example entries in a fence here.

Entries under the runtime heading must equal `globs` and entries under the control
heading must equal `controlGlobs`, as sets, in both directions. A missing path, an
extra path, a suffix such as `routes/payments.ts`, a concrete file that a pattern
already covers, or a runtime path moved into the control section each fails CI.
Write the glob string exactly as the JSON writes it. The `###` groups and the prose
under them are for the reader; the test ignores both.

Before #4177 this list was a bullet list in the Merge Gate, and the test matched
backticked prose tokens against the end of a glob. That matcher let `src/**` name
six of the eight SDK globs and a file that does not exist (#4122, fixed in PR #4131),
and let a suffix or a covered concrete file stand in for a glob. Exact equality has
no such class of blind spot.

## Runtime perimeter: `globs`

These are labelled money-path **and** counted by the `qa-freshness` promotion gate:
the money-flow harness exercises them, so a green run is evidence about them.

### Payment route files

All three are live route files. #996/#997 moved their *logic* into the modules
below and left thin validation and auth shells, which the old Merge Gate line
described for a year as the files having "dissolved". They had not; all three are
registered in `index.ts`. A parenthetical that reads as an exclusion is worse than
an omission, because nobody re-checks it (#1892).

- `packages/backend/src/routes/payments.ts`
- `packages/backend/src/routes/x402.ts`
- `packages/backend/src/routes/machine-payments.ts`

### x402, MPP and the payment domain

#1987 deleted the off-chain coverage-arithmetic module and the allowance-nonce
coordinator with the AllowanceModule rail, so both left this list: a glob naming a
file that no longer exists guards nothing, and the "no phantom globs" assertion in
`scripts/ci/money-path.test.mjs` fails CI on one. The reads-only survivor stays. It
was `rails/allowance-module.ts` until #2850 renamed it to `infra/chain/relayer-reads.ts`;
the AllowanceModule filename was the last false claim the retired rail left behind.
The `domain/machine-payment-lifecycle.ts` entry guards the backend re-export shim;
the code itself lives in `packages/core` (see below, #1905).
`domain/machine-metadata.ts` is the one reader for
`payment_intents.machine_metadata` (#4765): fifteen parse sites and eight
`settlement_scheme` reads across twelve `modules/` files now go through it, and
`settlement_scheme` selects erc7710 vs the EIP-3009 bridge. The decision moved
out of `modules/x402/**` and `modules/mpp/**` (both listed whole) into a pure
`domain/` file, so the glob follows it in the same PR — the #1892
accident-of-location rule.
The two `domain/x402-*` entries hold the settlement path's window constants:
`x402-settlement-timing.ts` (the 600 s settlement-child expiry clamp and the 120 s
clock skew, moved out of `modules/x402/` by #4379 so a payments file could read
them without a cycle) and `x402-sweep-window.ts` (the sweeper's window, #3514).
The glob follows moved code in the same PR; the sweep-window file was off the
list before #4379.

- `packages/backend/src/modules/x402/**`
- `packages/backend/src/modules/mpp/**`
- `packages/backend/src/domain/payment-token.ts`
- `packages/backend/src/domain/machine-metadata.ts`
- `packages/backend/src/domain/machine-payment-lifecycle.ts`
- `packages/backend/src/domain/x402-settlement-timing.ts`
- `packages/backend/src/domain/x402-sweep-window.ts`
- `packages/backend/src/infra/chain/relayer-reads.ts`

### Budget scope

#3649: the #2099 fail-open period pre-check, the task cap and the typed refusal.
The pre-check lived inline in `modules/x402/delegation-authorize.ts` until #3616
created this module and #3617 deleted the inline copy; both x402 authorize legs and
POST /payments now decide through it. The move took the decision off the perimeter,
which is #1892's accident of location again: where the comparison lives is not what
makes it a spend decision.

- `packages/backend/src/modules/budget-scope/**`

### Task budgets and sub-budgets

#3661: these build the task child and the sub-budget children, including the A→B
grant that hands spend authority to another agent, and run the pre-sign cap and
narrowing refusals. `agent-sub-budgets.ts` is where the owner issues a sub-budget,
the same reason `agent-connection-setups.ts` is listed. `agent-task-budgets.ts` is
not listed: it is GET only.

- `packages/backend/src/modules/task-budgets/**`
- `packages/backend/src/modules/sub-budgets/**`
- `packages/backend/src/routes/task-budgets.ts`
- `packages/backend/src/routes/sub-budgets.ts`
- `packages/backend/src/routes/agent-sub-budgets.ts`

### Payments decision files

`direct-sign-context.ts` builds the bytes the local signer signs for a direct
payment (#3271). `submission-reconciler.ts` settles the terminal state of a
submitted payment whose UserOp may have landed (#3564). `agent-payment-status.ts`
holds `isFundedX402AwaitingMerchantLeg`, which decides whether x402 sign-context
re-signs a confirmed payment; a wrong clause can pay a merchant twice.
`create-payment.ts` is the `POST /payments` create flow itself (#4760, epic
#4759 slice 1): the retired-rail gate, token and amount resolution, the
idempotent replay, the budget-scope resolution and its two fail-open
pre-checks, the delegation-rail prepare and the intent insert. It moved out of
`routes/payments.ts` verbatim, so the decision it makes is the same one the
route made — the #1892 accident-of-location rule again: where the create flow
lives is not what makes it a spend decision. `sign-payment.ts` is the
`POST /payments/:id/sign` submit state machine (#4761, slice 2): the
retired-rail gates, the expiry flip, the misdirected-erc7710 guard, the atomic
claim, the delegation-rail submit, the sponsored-gas recording on each outcome,
the confirm / fail / outcome-pending booking split and the classified failure
bodies. It moved out of the same route verbatim, and the order of the claim,
the submit and the terminal write — the money-path invariant — is untouched.
File-level on purpose: the rest of the module is the refusal record, receipts
and prepare-failure reporting, pinned as off-list in
`scripts/ci/money-path.test.mjs` (#3661).

- `packages/backend/src/modules/payments/direct-sign-context.ts`
- `packages/backend/src/modules/payments/submission-reconciler.ts`
- `packages/backend/src/modules/payments/agent-payment-status.ts`
- `packages/backend/src/modules/payments/create-payment.ts`
- `packages/backend/src/modules/payments/sign-payment.ts`

### The rail seam

- `packages/backend/src/rails/execution-rail.ts`

### The delegation rail, re-key and connection setup

Re-key revokes and re-issues an agent's on-chain spend authority. It was missing
here, in the JSON and in the labeler from #1698 until #1892, while
`infra/repositories/**` already covered its storage layer: a PR touching the re-key
repository was labelled and one touching only the route was not.
`agent-connection-setups.ts` joined on the same rationale (#2264): its
budget-approval route verifies the signed delegation against the setup and flips
setup and agent to `active`, so it is where an owner's approval becomes an agent's
on-chain spend authority. Since #1984 made connect the only onboarding path, that
job had moved into the list's blind spot.

- `packages/backend/src/rails/delegation-*.ts`
- `packages/backend/src/rails/hybrid-provisioning.ts`
- `packages/backend/src/rails/hybrid-account-config.ts`
- `packages/backend/src/rails/hybrid-signer-actions.ts`
- `packages/backend/src/rails/hybrid-transfers.ts`
- `packages/backend/src/routes/agent-delegations.ts`
- `packages/backend/src/routes/agent-connection-setups.ts`
- `packages/backend/src/routes/agent-rekey.ts`
- `packages/backend/src/modules/agents/rekey-*.ts`

### Funds recovery, gas, the outbound queue and persistence

Funds recovery, gas payment, the durable outbound-tx queue and its bump worker,
the relayer spend guard and monitor, the delegate exposure monitor, the
contract-call and persistence layers, and the mainnet authority floor. #1045 added
the relayer and mainnet entries after review found them missing while they move or
gate money. The outbound entries came after epic #1554 shipped files that
broadcast and replace real transactions without appearing here. `infra/delegate-*.ts`
came from #1892's own review, which found the delegate balance monitor unlisted
while its equally read-only sibling `infra/relayer-balance-monitor.ts` was matched
by prefix accident; the two share an alert channel. That sibling is covered by
`infra/relayer*.ts` and is not listed on its own line: an entry is the glob, not a
file it covers.

- `packages/backend/src/rails/sweep.ts`
- `packages/backend/src/infra/relayer*.ts`
- `packages/backend/src/infra/delegate-*.ts`
- `packages/backend/src/infra/outbound-*.ts`
- `packages/backend/src/infra/chain/**`
- `packages/backend/src/infra/repositories/**`
- `packages/backend/src/modules/accounts/mainnet-gate.ts`
- `packages/backend/src/modules/accounts/create-additional.ts`

### Request validation

#3029, epic #3028: the request-validation plugin. Runtime, not control: it sits in
front of every payment route, so a green money-flow run exercises it on every leg.
It refuses on the modules the backend's own `enforcedModules` install option names
and shadow-logs everywhere else; read that list in the source, never a count here.
It is a shape validator: it reads the request against the spec, refuses or logs,
and never authorizes or constructs spend intent. It does rewrite values where the
spec declares a type and ajv coerces: #3082 found a shadow-mode body reaching
handlers with `null` turned into `''`, which refused every open budget. Shadow
bodies are restored since then and the divergence is counted; querystring and
params coercion, and enforce-mode bodies, still rewrite by design.

- `packages/backend/src/openapi/request-validation.ts`

### Hybrid accounts

User-signed execution and account provisioning. The approval queue's route file
was deleted with its table by #2055, so its glob left the perimeter rather than
being repointed: the code is dead, not moved. The owner-signed relayed execution
route left the same way in #2847, deleted with the last of the Safe rail's live
behaviour.

#4895 extracted the create-additional logic out of `routes/hybrid-accounts.ts`
into `modules/accounts/create-additional.ts` so the merchant-services route can
reuse it inside its own transaction; the #1892 accident-of-location rule, and the
extraction would otherwise have taken the creation decision off the perimeter
while the route kept its label for the signup and signer handlers. It is listed
under *Funds recovery, gas, the outbound queue and persistence* above, beside
the other `modules/accounts/` entry, and stays on the runtime list because the
route it came out of is on it. The merchant-services route and its vocabulary
are on the control list: see *Merchant services* below.

- `packages/backend/src/routes/hybrid-accounts.ts`

### Signing schemes and the edge signer

Signing schemes are spend authority. The SDK entry point was listed; the
edge-signer package that holds the delegate key material was on no list at all,
and is the stronger case of the two (#1896).

- `packages/sdk/src/signer.ts`
- `packages/signer/**`

### SDK guards and the merchant-answer decision

The delegate key's signing-surface guard moved out of `packages/signer/` into the
SDK by #3283, with the #3271 binding check both packages import; their location is
not what makes them spend authority. The task and sub-budget guards join them on
the same rule (#3661): the signer's own checks on task and sub-budget children
before it signs. `merchant-completion.ts` joins as runtime (#4122):
`MerchantCompletion.retryRequest` makes the paid retry after the funding leg has
moved USDC, acts on the answer (the merchant accepted, or the payment is a
rejection after funding) and reports the settlement hash Haven records.
`merchant-answer.ts` joins as runtime too (#4120): the one post-funding merchant-answer decision shared by the hosted
`completeX402MerchantCall` and the local `MerchantCompletion.retryRequest`. The
decision moved out of `merchant-completion.ts` into this module in the same PR,
and the move would otherwise have taken it off the perimeter (the #3283
accident-of-location rule).

The SDK client stays off deliberately (#3283, re-taken by the owner on #4120): it
only wires these guards in, and listing it would put every SDK transport change on
the runtime list. `scripts/ci/money-path.test.mjs` pins `packages/sdk/src/client.ts`
off by name.

- `packages/sdk/src/delegate-account.ts`
- `packages/sdk/src/direct-payment-guard.ts`
- `packages/sdk/src/redemption-guard.ts`
- `packages/sdk/src/settlement-child.ts`
- `packages/sdk/src/userop-binding.ts`
- `packages/sdk/src/task-budget-guards.ts`
- `packages/sdk/src/sub-budget-guards.ts`
- `packages/sdk/src/merchant-completion.ts`
- `packages/sdk/src/merchant-answer.ts`

### The shared credential-file handling

#4792. The local MCP and the edge signer each carried a copy of the code that
reads the agent's credential file — the file that holds the delegate private
key. About half of the signer's `credentials.ts` matched the local MCP's line
for line. No defect was claimed: the two permission checks behaved identically.
The risk was that the next hardening of key-file handling would land in one
package and not the other, so the common part moved here: the account-address
readers (`account_address ?? safe_address ?? safeAddress`, and the refusal of
the retired env names) and the permission core that warns when the key file is
readable beyond its owner.

Runtime, not control, and for the same reason `packages/signer/**` is on this
list: it is how the key is read. The move would otherwise have taken the
permission core off the perimeter — `packages/signer/**` covered the signer's
copy, but the local MCP's copy was on no glob at all, and the shared module
lives in a package whose only listed files are the signing guards (the #1892
accident-of-location rule). `packages/sdk/src/edge.ts`, the re-export file,
stays off, as the #3283 note records.

- `packages/sdk/src/credential-file.ts`

### The machine-payment domain

The machine-payment domain lives here since #987; the backend
`domain/machine-payment-lifecycle.ts` entry above guards the re-export shim, not
the code (#1905).

- `packages/core/src/machine-payment-lifecycle.ts`

### Agent authentication

- `packages/backend/src/middleware/agentAuth.ts`
- `packages/backend/src/middleware/merchantAuth.ts`

### The hosted MCP tool surface

#2300. `tools.ts` decides *whether* a funding userop is relayed and *in what
order*, and four money defects lived in it with no money-path label by the file
half: #2282's funding-before-merchant-context relay, #2312's silently stripped
`tx_hash`, #2348's stripped `idempotencyKey` that made a retry a second spend, and
#2051's merchant-steerable cap bypass. Runtime, not control: the hosted MCP deploys
from `dev` and the money-flow harness drives it through `QA_HOSTED_MCP_URL`, so a
green run covers it, which the frontend decision surfaces could not claim. Scoped
to `src/**` on a measured 3-of-113-commits delta for the package's README,
Dockerfile and config files; the command and window are in the JSON note.

- `packages/mcp-server/src/**`

### The demo merchant's settlement surface

#3098. `x402.ts` verifies the buyer's authorization and submits it on-chain, and the
prod instance runs on Base mainnet. The CASP guardrails doc had covered the package
since #650 while the classifier never had, and two settlement-semantics changes
shipped through that gap: #2969 / PR #2977 unlabelled, and #2979 / PR #2982
labelled only because it also touched the hosted MCP package. Runtime, not
control: it deploys from `dev` on Railway and the money-flow harness pays it
through `QA_DEMO_MERCHANT_URL`. Scoped to `src/**` like the hosted MCP entry.

- `packages/demo-merchant-mcp/src/**`

### The shared merchant payment core

#4890. The package the demo merchant and the paywall proxy (#4893) both settle
through: the receipt builder and the buyer's tax-declaration check first, then the
Coinbase facilitator client, the pre-verification checks and the chain recovery.
The code was on this list as `packages/demo-merchant-mcp/src/**` before the move;
the #1892 accident-of-location rule keeps it on. Runtime, not control: the demo
merchant runs it on every paid request, and the money-flow harness pays the demo
merchant through `QA_DEMO_MERCHANT_URL`. Scoped to `src/**` like the demo merchant.

- `packages/merchant-payments/src/**`

### Migrations

- `packages/backend/src/db/migrations/**`

## Control surface: `controlGlobs`

The safeguard's own control surface. These are labelled money-path, so a PR
weakening the gate gets the [`money.md`](../../../../docs/contributing/ship-playbooks/money.md)
playbook and a human, but they are excluded from the freshness re-run: re-running
the money-flow harness proves nothing about a CI config change (#1903).

### Release and version rules

`release-version-order.mjs` is the forward-only version rule #2580 lifted out of
`release-bump.mjs`. A rule that decides which version may reach npm belongs on the
same footing as the script that applies it.

- `scripts/release-bump.mjs`
- `scripts/release-version-order.mjs`
- `.github/workflows/publish.yml`

### The merchant kit's image publishing

#5007. The workflow that builds and pushes the merchant kit's container image to
`ghcr.io/d-hinders/haven-paywall-proxy`. It decides **which image a merchant
runs**: a push to `dev` publishes `dev-<short-sha>` and moves `dev`, a push to
`main` publishes `pilot-<short-sha>` and moves `pilot`, and nothing publishes
`latest`. That is the same class as `publish.yml` above — a change to it decides
what reaches the channel users install from — and the money-flow harness cannot
exercise a CI config change, so a runtime entry would hold promotion on a QA run
that proves nothing about it. The tag rule itself lives in
`scripts/ci/paywall-proxy-image-tags.mjs`, with its test beside it, so the
refusal is pinned rather than described.

The Dockerfile does not join either list, following the mcp-server precedent
recorded in the JSON: it is build plumbing the harness cannot distinguish a
change to, and `packages/paywall-proxy/src/**` (already control) is what the
image runs. It is pinned to the README's run step through
`scripts/docs/package-docs.mjs`'s `covers:` instead.

The tag script joined the list in #5022. The workflow hands its stdout to
`docker/build-push-action` unchanged, so the script alone decides which image
references are pushed. It printed bare tags until #5022, and no image was ever
published.

- `.github/workflows/publish-paywall-proxy-image.yml`
- `scripts/ci/paywall-proxy-image-tags.mjs`

### The money-path gate itself

- `scripts/ci/qa-freshness.mjs`
- `scripts/ci/money-path.test.mjs`
- `scripts/ci/money-path-restatement-scan.mjs`
- `.github/money-path-globs.json`
- `.github/CODEOWNERS`
- `.github/workflows/dev-gate.yml`
- `.github/workflows/qa-dev.yml`

### The docs coupling gate

- `scripts/docs/coupling-gate.mjs`
- `scripts/docs/validate-frontmatter.mjs`
- `.github/workflows/docs-coupling.yml`

### Frontend spend-authority signing

The same call as the CI files: the harness exercises the deployed backend, not the
client, so a QA re-run proves nothing about a change to which signer signs a
spend-authority action, but a human should read it (#1903).

- `packages/frontend/src/lib/signer.ts`
- `packages/frontend/src/hooks/useAgentRekey.ts`

### The catalog `pay_to` writers

#4394, from haven-reviewer F7 on PR #4393. Two files in `modules/catalog/` write
`merchant_catalog.pay_to`, the value the server fills a merchant-locked budget's
`recipient_address` from (`routes/agent-delegations.ts:578`), and neither matched
any glob: #4389 assumed `modules/catalog/**` was on the list and it was not, and
PR #4393 — which changes which `accepts[]` option `pay_to` comes from —
classified 0 of 12 files at its head. The miss had already happened: #4348
changed both write paths and merged with `area:backend,area:docs` only.
`merchant-catalog.ts` is the hourly refresh's `persistVerified` (the UPDATE at
`:621-645`); `catalog-discovery.ts` is the Bazaar ingest INSERT (`:326-345`),
which records the same probe's `payTo` the refresh records (#3331).

Control, not runtime (owner decision 2026-10-26): a change to either is
money-path and owes this analysis and the CASP shard, but it must not count
toward `qa-freshness`. The refresh's output is exercised in qa-dev by the
`merchant-locked-budget` scenario, but discovery has no qa-dev scenario at all,
so the runtime claim is weak for one of the two and the pair is one decision;
and the churn is 13 and 10 first-parent commits in 90 days, so a runtime entry
would hold promotion on a real-payment QA run for a catalog metadata write.

`routes/merchants.ts` (`merchantPinStatus`, `:80-81`) is considered and
excluded: it reads the funding target to report a pin as `current`, `stale`,
`unverified` or `not_erc7710`, and it authorizes nothing. The value's own
derivation is already covered — `collectPayTo` sits in `merchant-catalog.ts`,
and `resolveFundingTarget` (`infra/repositories/merchants.ts:441-497`) is on the
runtime list through `infra/repositories/**`.

- `packages/backend/src/modules/catalog/catalog-discovery.ts`
- `packages/backend/src/modules/catalog/merchant-catalog.ts`

### The operator's lane cancel

#4786. `ops/cancel-stuck-lane.ts` is the file an operator starts in the deployed
container to burn the nonce of a stuck relayer broadcast; `ops/lane-cancel-command.ts`
is its code (the argument check, the call into `infra/outbound-lane-cancel.ts`
with production dependencies, and the exit codes the operator reads); the script
is the `tsx` wrapper for the same command on a developer machine. The
implementation they call is on the runtime list through `infra/outbound-*.ts`.
The command that triggers it matched no glob, so #4786, which changes how that
command starts, classified it as not money-path.

Control, not runtime (owner decision 2026-11-10, recorded on #4786): the
money-flow QA harness never runs an operator's lane cancel, so a green run says
nothing about these files, and a runtime entry would hold promotion on it anyway.
The entry gives the label, the `money.md` playbook with its characterization bar,
and the perimeter shard.

The directory is listed whole because it exists for operator commands that must
run in the deployed container; the next one belongs here for the same reason.
The wrapper is listed alone because `packages/backend/scripts` holds unrelated
smoke and check scripts.

- `packages/backend/src/ops/**`
- `packages/backend/scripts/cancel-stuck-attest-lane.ts`

### Merchant services

#4895. `routes/merchant-services.ts` turns merchant services on and off: turning
them on creates a spend-capable account and marks it as the account merchant
payments are received into. `domain/merchant-services.ts` holds the refusal
codes and the `merchant-service:` idempotency-key namespace the turn-on route
derives its keys in. That namespace is what stops a user pre-creating an account
under the derived key and having the merchant marker land on it.

Control, not runtime (owner decision 2026-11-17, recorded on #4895; the
same rule as the lane cancel and the paywall proxy): no QA scenario calls
`POST /merchant-services`, so a green run says nothing about these two files.
They move to the runtime list when a QA leg drives the route. The creation
logic the route calls, `modules/accounts/create-additional.ts`, is on the
runtime list.

- `packages/backend/src/domain/merchant-services.ts`
- `packages/backend/src/routes/merchant-services.ts`

#4896. `routes/merchant-keys.ts` is the Sales key's dashboard surface: it mints
the receive-only credential the merchant routes accept, lists the account's keys
by prefix, and revokes one. `domain/merchant-keys.ts` holds the fixed
`sk_merchant_` prefix (baked into two published packages' secret scrubbers), the
refusal codes and the one hashing rule. The check that ACCEPTS the key on the
merchant routes is `middleware/merchantAuth.ts`, which is on the runtime list
above beside `agentAuth.ts` — it decides whether a bearer credential
authenticates a request, which is the same job that file is listed for.

Control, not runtime (owner decision 2026-11-17, recorded on #4895 and applied
again here): no QA scenario calls `POST`/`GET`/`DELETE /merchant-keys`, so a
green run says nothing about these two files. They move to the runtime list when
a QA leg drives the routes.

- `packages/backend/src/domain/merchant-keys.ts`
- `packages/backend/src/routes/merchant-keys.ts`

### The merchant catalogue

#4899. `modules/catalog/merchant-products.ts` reads the merchant's kit discovery
document through the shared SSRF guard (`sameHostOnly`, so a redirect off the
host is refused) and keeps the product list in `merchant_products` — its own
table, never `merchant_catalog`, whose `pay_to` fills the recipient of a
merchant-locked budget. `routes/merchant-catalogue.ts` is where the owner saves
the deployment address and asks for a refresh; `domain/merchant-catalogue.ts`
holds the two refusal codes. The document's `pay_to` is COMPARED against the
account's own address and stored as a label; it is never used as a payment
destination, and nothing here charges a price, creates a sale or names a
recipient.

Control, not runtime, on the same rule as #4895/#4896/#4893: no QA scenario
calls `/merchant-catalogue`, so a green run says nothing about these three
files. They move to the runtime list when a QA leg drives the routes. The
migration is already covered by `db/migrations/**`, and the two sibling catalog
files are already control globs.

- `packages/backend/src/domain/merchant-catalogue.ts`
- `packages/backend/src/modules/catalog/merchant-products.ts`
- `packages/backend/src/routes/merchant-catalogue.ts`

### The merchant kit's paywall proxy

#4893. The proxy decides when a payment counts as made and releases a paid
upstream call on it: the challenge, the refusals before settlement, the
consumed-payment store with its one-call policy, and the forward carrying the
merchant's upstream key. It settles through the shared core, which is on the
runtime list (`packages/merchant-payments/src/**`).

Control, not runtime (owner decision 2026-11-16, recorded on #4893): no QA
scenario drives the proxy yet, so a green run says nothing about it. It moves to
the runtime list once #4892 deploys it with a harness address.

- `packages/paywall-proxy/src/**`

### The merchant kit's test buyer

#5159. A repository script, outside the image and the proxy, that signs and
sends one payment with a key the merchant supplies. The network (Base Sepolia)
and the asset (Circle's test USDC) are constants in it, and a challenge that
names any other is refused before anything is signed. A change to the script
could remove those constants or print the key.

Control, not runtime: no QA scenario runs it. It is not under
`packages/paywall-proxy/src/**`, so without its own entry a change to the script
alone would carry no label.

- `packages/paywall-proxy/test-buyer/**`

### The merchant inbound index

#4903. This slice makes the chain the truth for merchant sales.
`modules/transactions/chain-read.ts` reads one transaction by hash — the
primitive #4897 uses to check a sale record at once — and a block range for the
scheduled pass; both ask the chain, never a caller.
`modules/transactions/merchant-index.ts` is the scheduled pass over every
account marked as a merchant account, and `background-jobs.ts` carries the job
row that starts it.

Control, not runtime (the same rule as the lane cancel, the paywall proxy and
merchant services): no QA scenario drives the scheduled pass or the by-hash read
yet — #4897's route does not exist — so a green run says nothing about them.
They move to the runtime list when a QA leg drives the by-hash read. The
repository they write (`infra/repositories/inbound-transfers.ts`) and the
migration are already on the runtime list through `infra/repositories/**` and
`db/migrations/**`.

- `packages/backend/src/background-jobs.ts`
- `packages/backend/src/modules/transactions/chain-read.ts`
- `packages/backend/src/modules/transactions/merchant-index.ts`

### The sales ingest

#4897. `POST /merchant/sales` is the merchant key's one write. A sale record is
accepted only against a USDC transfer Haven read from the chain into the key's
account, through the by-hash read #4903 added: amount, payer, token and time are
copied from that read, never from the record and never from an existing
`inbound_transfers` row. `modules/transactions/merchant-sales.ts` is the whole
ingest — the answers, the confirmation count, the sum of the legs that count as
revenue — and `routes/merchant-sales.ts` is the auth door, the per-key rate
limit and the status mapping. The sale is its own table, not a match kind, so it
cannot block a receipt or x402 match and cannot move the receive balance.

Control, not runtime (the same rule as the Sales key and the inbound index): no
QA scenario posts a sale yet, so a green run says nothing about these two files.
They move to the runtime list when a QA leg drives the route. The repository
(`infra/repositories/merchant-sales.ts`) and migration `131_merchant_sales.ts`
are already on the runtime list through `infra/repositories/**` and
`db/migrations/**`.

- `packages/backend/src/modules/transactions/merchant-sales.ts`
- `packages/backend/src/routes/merchant-sales.ts`

### The owner's sales reads

#4897 (second PR). `GET /merchant-sales/summary`, `GET /merchant-sales/payments`,
`GET /merchant-sales/facets` (#4959), `GET /merchant-sales/payments/:txHash` and `DELETE
/merchant-sales/payments/:txHash/record` are the owner's side of the sales
ingest: dashboard JWT only, never the Sales key, and the clear route is on the
device-login census's must-refuse list. `modules/transactions/merchant-sales-reads.ts`
decides every revenue figure (indexed transfers into the account, zero-value
transfers and the owner's own addresses excluded, a sale counted once with its
own amount, a payment with no record counted as revenue without a product) and
classifies each payer as a contact, an own address or a wallet, which is the
rule that keeps a read from telling the merchant that a wallet belongs to
another Haven user or agent. `routes/merchant-sales-reads.ts` is the auth door,
the period and cursor validation, the money-path rate limit on the clear and the
status mapping. The one write deletes the merchant's statement, never a
transfer. The filters and the search (#4959) narrow the same scoped relation
and add `GET /merchant-sales/facets`. They are still reads only: the search
term is resolved against the caller's own names before the query runs, so it
widens nothing a read can reach.

Control, not runtime (the same rule as the ingest above): no QA scenario calls
`/merchant-sales`, so a green run says nothing about these two files. They move
to the runtime list when a QA leg reads the totals. The repository
(`infra/repositories/merchant-sales-reads.ts`) and migration
`132_inbound_transfers_account_time.ts` are already on the runtime list through
`infra/repositories/**` and `db/migrations/**`.

- `packages/backend/src/modules/transactions/merchant-sales-reads.ts`
- `packages/backend/src/routes/merchant-sales-reads.ts`

### The Stripe deposit-address registry

#4952 (dev and Stripe sandbox only, enforced per Sales account by #5028: the
registry is open only when the Sales account's chain is a testnet, and every
route answers 403 `DEPOSIT_ADDRESSES_TESTNET_ONLY` otherwise; the ingest treats
the registry as empty on any other chain). `GET`/`POST /merchant-deposit-addresses`
and `POST /merchant-deposit-addresses/:id/retire` are where the Sales account's
owner registers, lists and retires an address a payment processor receives on
their behalf: dashboard JWT only, never the Sales key (a key route would let a
leaked key attach any address's payments to the account), and register and
retire are on the device-login census's must-refuse list. The registry decides
which transfers `modules/transactions/merchant-sales.ts` attributes to the
account as Stripe-held sales (`held_by = 'stripe'`, the address from the
registry, no `inbound_transfers` row, never in a Haven balance), so it is a
money-path decision surface although it signs and moves nothing. Haven cannot
verify a registered address is the owner's: every registration is labelled
"registered by you, not verified by Haven", and a proof of ownership is required
before production. `modules/transactions/merchant-deposit-addresses.ts` holds
the refusals (an invalid address, one already registered on the chain, one of
the owner's own addresses) and the testnet predicate
(`depositAddressRegistryOpen`), and `routes/merchant-deposit-addresses.ts` is the
auth door, the money-path rate limit and the status mapping.

Control, not runtime (the same rule as the ingest and the reads): no QA scenario
drives the registry. The repository
(`infra/repositories/merchant-deposit-addresses.ts`) and migration
`134_merchant_deposit_addresses.ts` are on the runtime list through
`infra/repositories/**` and `db/migrations/**`.

- `packages/backend/src/modules/transactions/merchant-deposit-addresses.ts`
- `packages/backend/src/routes/merchant-deposit-addresses.ts`
