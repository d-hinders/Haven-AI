---
owner: "@d-hinders"
status: current
covers:
  - packages/backend/src/modules/catalog/lifecycle.ts
  - packages/backend/src/infra/repositories/catalog-submissions.ts
  - packages/backend/src/infra/repositories/merchants.ts
  - packages/backend/src/index.ts
  - packages/backend/src/background-jobs.ts
  - packages/backend/src/db/migrations/068_catalog_lifecycle.ts
  - packages/backend/src/db/migrations/088_merchants.ts
  - packages/backend/src/db/migrations/066_catalog_submissions.ts
  - packages/backend/src/modules/catalog/probe.ts
  - packages/backend/src/modules/catalog/http-probe.ts
  - packages/backend/src/modules/catalog/ingestion-listing.ts
  - packages/backend/src/db/migrations/136_catalog_submissions_http.ts
  - packages/backend/src/modules/catalog/ownership.ts
  - packages/backend/src/modules/catalog/merchant-catalog.ts
  - packages/backend/src/modules/catalog/catalog-discovery.ts
  - packages/backend/src/routes/catalog.ts
last-verified: "2026-12-21"
---

# Operations Runbook — Verified Payable Directory ingestion (#1714)

How the self-service catalogue submission pipeline behaves in production, and
what an operator does when it misbehaves. Part of epic #1717; this document
covers the lifecycle slice (#1714) — ownership verification, the verification
probe, re-verification cadence, retention, and the ops alarms.

## The pipeline in one paragraph

A merchant `POST /catalog/submit`s a payable x402 endpoint: an MCP server
(x402 over MCP) or, since #5249, a plain-HTTP x402 merchant such as a merchant
kit proxy. The request
writes ONE inert `catalog_submissions` row (`submitted`) and nothing else —
no outbound traffic on the request path (Pinned by #1711's route tests). A
leader-locked monitor (every 5 minutes, lock key `catalogIngest`) then walks
every row through: domain-ownership proof (`submitted →
ownership_verified`, #1712), then the SSRF-hardened read-only quote probe
(`ownership_verified → verified_payable`, #1713), degrading sustained
failures to `failed`, and finally purging terminal rows after a retention
period.

## Lifecycle states

| State | Meaning | Entered by | Leaves via |
|---|---|---|---|
| `submitted` | Queued claim; seller controls nothing yet | `POST /catalog/submit` | ownership proof ok → `ownership_verified`; token TTL (7d) elapsed → `failed` |
| `ownership_verified` | Seller proved control of the domain | ownership stage | probe ok → `verified_payable`; N consecutive probe failures → `failed` |
| `verified_payable` | MCP: the probe's unpaid tool call was answered with a `payment_required` block carrying `extensions.bazaar.schema`. Plain HTTP (#5249): the probe's one unpaid product call was answered with a 402 whose challenge is payable and names the document's network and recipient. Since #5262 also: the address still carried the proof the row was listed with, at the last visit | probe success | N visits in a row without the proof or without a payable price → `failed`; operator SQL → `delisted` |
| `failed` | Could not prove or maintain the claim | TTL / N failures / operator | retention purge (30d) |
| `delisted` | Operator action (SQL; no route or code path sets it) | operator | retention purge (30d) |

Only `submitted`, `ownership_verified` and `verified_payable` are "pending"
for the per-hostname uniqueness index: one active row per hostname at a time,
guaranteed by Postgres (migration 066). A terminal state releases the host
for a fresh submission.

### What the ingestion probe checks

The probe (`modules/catalog/probe.ts`) walks `initialize`, then `tools/list`,
then an unpaid `tools/call` of the first named tool, through the SSRF guard. It
passes when that call answers with a `payment_required` block (top level,
`error.data` or `result`) that carries `extensions.bazaar.schema`. It keeps
only the schema's `name`, `description` and `entrypoint`. It reads no price
and selects no payment option. An MCP ingestion row is
served with `price_atomic`, `asset`, `network` and `asset_transfer_methods`
all `null` (`serializeIngestion` in `modules/catalog/ingestion-listing.ts`,
served by `routes/catalog.ts`).

### The plain-HTTP path (#5249)

A plain-HTTP x402 merchant is not an MCP server. A merchant kit proxy answers
the walk's `initialize` with a non-200, and `probe.ts` reports that as
`not_mcp` on the `initialize` leg (as it does a 200 that is not a JSON-RPC
result, such as an HTML page). For exactly that outcome the lifecycle then
calls `modules/catalog/http-probe.ts`, in the same tick and under the same
per-host cooldown visit. No other outcome leads there: `unreachable`, `not_mcp`
on a later leg, `no_payable_tool` and `malformed_challenge` each count one
failure, as before. A re-probe runs the same order, so every row is walked as
MCP first, every time, from the `resource_url` it was submitted with.

The HTTP probe makes two calls, both to the submission's own hostname, each
through the SSRF guard's `safeRequest` with `sameHostOnly`, 5 s and 256 KiB.
The first may follow up to 3 same-host redirects; the second follows none:

1. `GET https://<hostname>/.well-known/x402`, whatever path `resource_url`
   carries. It must answer 200 with a JSON object that has `version` exactly
   `1`, a CAIP-2 `network`, an address `pay_to`, a boolean `testnet` and a
   `products` array. The probe has its own reader for this; it does not use
   the Sales catalogue's.
2. One unpaid request to **the first probe-able product**, in document order
   among the first 20. A product is probe-able when its route's method is GET
   or POST, its path has no `{param}` segment and, for a POST, it carries an
   `input_example` that is a JSON object of at most 16 KiB and 32 levels, with
   no NUL or unpaired surrogate in it, which is sent as the JSON body. An entry with no `id` or no `route` string is passed over.
   The URL is `https://<hostname>` plus the route's path.

It passes when the second answer is a 402 whose challenge (the
`PAYMENT-REQUIRED` header first, then the body) gives
`selectCatalogPaymentOption` (below) an option, and that option's network and
`payTo` are the document's `network` and `pay_to`. The 402's own
`resource.url` is not compared. Nothing is paid: there is no paid retry,
and the probe sets no request header of its own.

**The product shown is the one probed.** A listing is one row per merchant
host, and that row is the first probe-able product of the document, not the
merchant's whole product list. A merchant that reorders its document changes
which product its row shows at the next re-probe.

The probe returns one of these reasons when it does not verify. Nothing
persists them: as before, a failure is a count on the row and the reason is in
the probe's return value and its tests.

| Reason | Meaning |
|---|---|
| `unreachable` | The SSRF guard refused a request or nothing answered (either request). A redirect of the document to another host lands here, and any redirect of the product call |
| `no_discovery_document` | The document URL answered anything other than 200 |
| `malformed_document` | Not a JSON object, a `version` other than 1, or a missing or malformed `network`, `pay_to`, `testnet` or `products` |
| `preview_document` | The document says `preview.takes_payment: false` (the kit's preview mode) |
| `no_probeable_product` | None of the first 20 products can be called from the document alone |
| `invalid_route` | A product's route is not `METHOD /path`, or it resolves to a host other than the submission's (for example `//other.example/x`) or to a URL over 2,048 characters. Nothing is sent, and no later product is tried |
| `not_payment_required` | The product call answered anything other than 402. A 429 from the merchant's own limit on unpaid calls is one of these |
| `unpayable_challenge` | The 402 carries no option the pay path could pay |
| `challenge_mismatch` | The payable option is on another network, or names another `payTo`, than the document |

A success writes `protocol = 'http'`, `probed_url`, `http_method`,
`body_example` and `network` on the row (migration 136), with `name` = the
product's `name` (else its `id`), `description` = the product's, and
`entrypoint` = the product id, each capped at 300 characters. Text with a NUL
or an unpaired surrogate, which Postgres refuses, is not kept: the name falls
back to the id, and a product whose id has one is passed over. `resource_url`
stays as submitted. Every success overwrites all of these, so an MCP success
on a row that was once an HTTP listing writes `protocol = 'mcp'` and clears
the other four. No price, asset or recipient is written: the table has no
column for one.

`GET /catalog` serves such a row as `protocol: 'http'`, `source: 'ingestion'`,
`domain_verified: true`, with `resource_url` = `probed_url`, `http_method`,
`body_type: 'json'` and `body_example` when there is a body, `tool_name` null,
its `network`, and every price field `null`.

**Chain scope.** An MCP ingestion row carries no network and is listed on
every chain, as before. A plain-HTTP row names one network and is listed like
an operator row: to an agent only when that network is the agent's own chain,
and to any other reader only on the chains `marketplaceChainIds()` lists
(`HAVEN_MARKETPLACE_CHAIN_IDS`, else `HAVEN_DEPLOY_CHAIN_IDS`, else every
chain). That holds in `GET /catalog`, `GET /catalog/{id}`, `GET /merchants`
and `GET /merchants/{slug}`, and the row's network is in its merchant's
`networks`. A Base Sepolia listing is therefore not shown to a Base mainnet
agent, nor on a deployment that lists 8453 only.

**One row cannot stop the tick.** If a success cannot be saved, the monitor logs
`[catalog-ingest] could not save the listing of submission <id>`, counts one
failure on that row and goes on to the next. Two cases differ:

- The database refuses the row itself. Three in a row fail it, as for a failed
  probe.
- The row is saved but its merchant cannot be founded (no free slug). The row is
  already listed: it stays listed without a merchant, is missing from
  `GET /merchants`, and is tried again at each re-probe. It does not fail out,
  because each saved success resets the count. The log line is the signal.

A database that is down still ends the tick.

**Rolling back.** Code from before #5249 does not read `protocol`. If it runs
against a database that holds verified plain-HTTP rows (a code rollback, with or
without migration 136's `down()`), it serves them as MCP rows, on every chain,
with the product id as the tool name. Before such a rollback, take them out of
the catalogue; a merchant can submit again afterwards:

```sql
UPDATE catalog_submissions SET status = 'delisted', updated_at = now()
WHERE protocol = 'http' AND status = 'verified_payable';
```

**What an operator should know.** The unpaid product call is a real request to
the merchant: a kit with a sell check calls the merchant's own check route
before it answers 402, and a server that is not a kit can do anything on a
POST. The bound is one probe visit per host per 15 minutes and one re-probe
per 24 hours while the row verifies.

A kit merchant can prove any address, a platform address such as
`*.up.railway.app` included: the kit serves the well-known proof file when the
merchant sets the two values from the status answer (#5263).

### The recurring proof check (#5262)

An address can change hands: a domain expires, a platform address is released.
So the daily visit to a listed row looks for the domain proof first
(`recheckDomainOwnership`, `modules/catalog/ownership.ts`), for MCP and
plain-HTTP rows alike. Requests per visit: one `GET` of the well-known file,
through the same guarded reader as the first proof (5 s, 64 KiB, up to 3
redirects, to another host too), and one TXT lookup only when the file did not
have the line.

| What the look finds | What happens |
|---|---|
| The line, in the file or the DNS record | The price probe runs as before. Only a visit where both pass refreshes the row and resets its failure streak |
| No line, and DNS answers that there is no such record or has another value | One failure in the row's streak. No price probe runs and nothing is written over the row's listing. A file that times out or answers an error is this too: whoever serves the address decides that, so it excuses nothing |
| No line in the file, and the TXT lookup ends in a resolver error | Nothing is counted and no price probe runs, for up to 72 hours since the proof was last seen (`PROOF_UNREADABLE_GRACE_MS`). After that it counts as missing. A resolver outage on our side therefore does not take rows down, and a holder whose name servers only fail is not listed for ever |

The comparison is against `proof_sha256`, a hash of the line the row was proven
with (migration 137), so it does not depend on the current secret. The line
itself is never stored, and the status route stops showing it once a row is
listed: the id of a listed row is public, and the line would let whoever holds
the address next keep the listing. The seven-day limit is for proving an address
the first time and does not apply here.

**A row proven before migration 137** has no hash. It is compared with the line
the current secret gives, and the hash is filled in the first time that passes.
See *Required configuration* before rotating the secret.

**What it does not catch.** About a day passes between losing an address and the
row coming down. A line that can be read elsewhere can be published again: a DNS
TXT record is world-readable and may sit in historical DNS data, and the status
route shows the line while a submission is pending. A DNS record left behind on a
domain keeps proving it.

**Haven's own outages.** A resolver outage is covered above. An outage of
Haven's outbound HTTP while DNS still answers is not: a file that cannot be
fetched counts as missing, so file-proven rows due in that window lose their
listing, as they already did for the price probe, and now also their merchant.
The mass-failure alarm fires only at 20 failures in one tick. If it was our
outage, clear the loss before those merchants submit again, and they get their
page back. Look at the rows first: a row whose loss began before the outage, or
that failed after it, really had no proof, and clearing it can hand the merchant
to whoever has the address now. End the window one tick (5 minutes) after the
outage did:

```sql
SELECT id, hostname, proof_lost_at, failed_at FROM catalog_submissions
WHERE status = 'failed' AND proof_lost_at >= '<outage start>'
  AND failed_at BETWEEN '<outage start>' AND '<outage end + 5 minutes>';

UPDATE catalog_submissions SET proof_lost_at = NULL
WHERE status = 'failed' AND proof_lost_at >= '<outage start>'
  AND failed_at BETWEEN '<outage start>' AND '<outage end + 5 minutes>';
```

## The merchant step (#3078)

When a submission reaches `verified_payable` the lifecycle attaches it to a
merchant (`merchants` table, migration 088) through the one writer every
catalog path shares, `findOrCreateMerchantByHost` in
`infra/repositories/merchants.ts`. The **hostname is the find key**: a
submission on a host that already has offers in the catalog (a curated
merchant's host, say `services.ampersend.ai`) or an earlier attached
submission joins that live merchant, unless that earlier submission left the
catalogue without its domain proof in place (below) (a `coming_soon` prospect never
matches), and the submitter's `merchant_name` / `merchant_website` are ignored (the host proves
the seller; `verified_payable` proves the offer). On a host nobody owns, a
merchant is founded from `merchant_name` (else the probe's own name for the
endpoint: the MCP schema's name, or for a plain-HTTP listing the document's
own `name`, else the hostname) and `merchant_website`, with a slug from the name and a numeric
suffix if that slug is taken by a different merchant. The attachment happens
once (`merchant_id IS NULL` guard): a re-verification never re-homes an offer.

**An address that lost its proof starts as a new merchant (#5262, owner decision
2026-12-23).** Haven cannot tell a returning merchant from someone who took the
address over. So once a row has `proof_lost_at` set, nothing on that address joins
the merchant of that row, of any submission made before it, or of a discovered
(`source = 'bazaar'`) offer, which whoever holds the address can create. A
submission made after the loss counts again. An operator's own offer always does.
This lasts until the proof is seen again on that row, or for as long as the lost
row is kept, 30 days after it failed.

Three cases still hand the merchant on, because no loss was seen:

- A row that failed on its **price**, its proof in place at the last visit. If the
  address changes hands within the 30 days that row is kept, the next submission
  joins its merchant.
- A row that failed while `CATALOG_OWNERSHIP_SECRET` was **unset**, when no proof
  is checked.
- A row an operator **delisted**. When you delist because an address changed hands,
  set the loss too: `SET status = 'delisted', proof_lost_at = now(), updated_at = now()`.

With `CATALOG_DISCOVERY_ENABLED` on, two more things follow. An offer discovered
after an address changed hands, but before the first visit that missed the proof,
joins the first merchant and stays on its page after the takedown. And every offer
discovered while a loss stands gets a merchant of its own, also when the honest
merchant only missed a visit; those pages stay. Settle both before discovery and
self-service listing are on at the same time.

A submitter names itself, so the new page can carry any `merchant_name`, the old
one included. It is a separate page with its own slug. To give a returning
merchant its page back, see *A returning merchant asks for its old page* below.

A verified submission therefore renders on its merchant's page with the
Verified badge and `source: 'ingestion'` — an operator did not curate it, and
the page does not pretend otherwise. A merchant founded this way is a live
merchant and is not marked a test merchant; nothing in the lifecycle sets
`is_test_merchant`. A self-submitted row never gives its merchant a funding
target: the `pay_to` pin behind merchant-locked budgets is read from
`merchant_catalog` only. The Bazaar discovery cron
(`catalog-discovery.ts`) goes through the same writer before its insert, so
`merchant_catalog.merchant_id NOT NULL` holds by construction. Its rows carry
`merchant_catalog.source = 'bazaar'` (migration 117, #4245) and are served as
`source: 'bazaar'`: a third party's own name and description, which no
operator reviewed and which have no ownership proof. `GET /catalog` sorts them
after operator and ingestion rows. Every other writer gets the column's `'operator'` default.

Since #4389, the hourly refresh and discovery judge a `merchant_catalog`
row's 402 the way the pay path does (`selectCatalogPaymentOption` in
`modules/catalog/merchant-catalog.ts`). Since #5249 the plain-HTTP ingestion
probe uses the same verdict. The verdict keeps the `accepts[]`
options that the SDK's `normalizePaymentRequired` keeps, then runs the SDK's
`selectX402SettlementScheme` over all of them with `delegationRail: true`, so
a payable erc7710 option is preferred over the EIP-3009 bridge. The asset's
symbol and decimals come from the `@haven_ai/core` chain registry, on the
selected option's own chain only; an asset the registry does not know there
is not payable. The row's `network` is that option's network as CAIP-2
(`base-sepolia` is stored as `eip155:84532`), and `pay_to` and
`asset_transfer_methods` are scoped to it. No payable option is a miss on
refresh. Discovery applies the same verdict to the index entry's `accepts[]`
before it spends a probe, and counts an entry with none as
`skippedUnsupported`.

Since #4281, those URLs are probed under the same SSRF guard as a
submission (`infra/http/ssrf-guard.ts`). That holds for discovery's probe of
a candidate and for the hourly refresh of every listed row, whatever its
`source`. The guard requires https on the default port and refuses IP literals
and locally-bound names. It resolves the host and refuses any address outside
public unicast. It pins the socket to an address it checked. If that address
cannot complete a TLS handshake, it tries the next checked address (#4300);
it never tries one the policy refused, and never retries once the request
may have reached a server. It caps the response at 256 KiB. The total
deadline, name resolution included, is 15 s for a refresh probe, enough for
a sleeping merchant's cold start, and 5 s for a discovery candidate, the
ingestion probe's budget. It follows at most 3 redirects on a GET or HEAD, and
refuses any redirect on a method that carries a body. A refusal counts as a
failed probe: discovery skips the candidate, and the refresh adds one to the
row's failure streak.

Each run also has a wall-clock budget (#4300). Without one, a run's length
grew with the number of rows, while it held the leader lock, which has no
TTL.
- **Refresh:** 10 min (`CATALOG_REFRESH_RUN_BUDGET_MS`). It takes rows least
  recently updated first and starts a probe only while that probe's whole
  15 s budget still fits. A row it does not reach is left untouched. That
  means no miss and no step toward `degraded`. The row comes first next run,
  and the run logs how many rows it deferred.
- **Discovery:** 2 min for candidate probes (`DISCOVERY_RUN_BUDGET_MS`). A
  candidate it does not reach is not inserted, so the next run considers it
  again.
- **Bazaar index read:** keeps the caller's `fetch` (its URL is the
  operator's `CATALOG_DISCOVERY_URL`). It reads at most 5 pages a run, each
  within 15 s and 2 MiB.

## Cadences and thresholds (module constants)

All in `packages/backend/src/modules/catalog/lifecycle.ts` (and the probe's
`DEFAULT_HOST_COOLDOWN_MS` in `probe.ts`):

| Knob | Value | Effect |
|---|---|---|
| Monitor tick | 5 min (`CATALOG_INGEST_INTERVAL_MS`, `background-jobs.ts`) | How often the leader scans the queue |
| Probe cooldown | 15 min / host (`DEFAULT_HOST_COOLDOWN_MS`) | The cooldown is per process: the monitor (`createCatalogIngestMonitor`) holds one for the process lifetime, so the window spans that process's ticks (#4407), and a restart starts it empty. The leader lock is taken per tick, so with more than one replica the tick can land on a different replica, and each replica holds its own window: a host is probed at most once per window per replica, off by at most the replica count |
| Re-verification cadence | 24 h (`REVERIFY_CADENCE_MS`) | `verified_payable` entries are re-probed when `last_verified_at` is older. A failed re-probe does not move `last_verified_at`, so the row stays due and is probed again as soon as the per-host cooldown allows, until it passes or degrades |
| Failure threshold | 3 (`FAIL_AFTER_CONSECUTIVE_FAILURES`) | Consecutive failed visits, for the proof or the price, before a row degrades to `failed` |
| Unreadable proof | 72 h (`PROOF_UNREADABLE_GRACE_MS`) | How long after the proof was last seen a DNS resolver error is not counted as a missing proof (#5262) |
| Ownership token TTL | 7 d (`TOKEN_TTL_MS`, ownership.ts) | A proof is only accepted inside this window; expiry fails the row |
| Retention TTL | 30 d (`RETENTION_TTL_MS`) | Terminal rows are deleted after this long |
| Stuck alarm | 48 h (`STUCK_AFTER_MS`) | A row still `submitted` more than this long after `created_at` fires the stuck alarm |
| Mass-failure alarm | 20 failures/tick (`MASS_FAILURE_THRESHOLD`) | Fires when a single tick fails that many rows |

## Required configuration

- `CATALOG_OWNERSHIP_SECRET` — HMAC key for the domain-ownership proof.
  **Fail-closed:** if unset, the ownership stage does not run, rows accumulate
  in `submitted`, and the stuck alarm fires after 48 h. That is the designed
  signal for a misconfiguration — do not silence it by lowering the threshold.
  **Unset, listed rows are not checked for their proof either** (#5262): they are
  only probed, and the log says so on each tick that has rows due. Do not run a
  deployment with listed rows and no secret for long.
  Rotate it only with a plan for live claims. Proofs embed an HMAC of the claim,
  so rotating invalidates the ones not yet verified: those merchants read a new
  value from the status route. Listed rows are compared with a stored hash and
  are not affected, except a row proven before migration 137 whose proof has not
  been checked since. This must return 0 before you rotate:

  ```sql
  SELECT count(*) FROM catalog_submissions
  WHERE status IN ('ownership_verified', 'verified_payable') AND proof_sha256 IS NULL;
  ```
- `DELEGATE_ALERT_WEBHOOK_URL` — optional; where alerts POST (Slack-shaped
  `{ text }`). No webhook configured = alerts still log as `warn`.

## Alarms

Edge-triggered per process — an ongoing condition fires once, not every tick.
Delivery-gated since #3345: when a webhook POST fails (4xx/5xx or network
error, logged with the status — never the URL), both alarms re-arm and fire
again on the next tick while their condition persists. With no webhook configured the
backend log warning is the whole alert, as before.

1. **Stuck submissions**: N rows in `submitted` past 48 h. Causes to check:
   `CATALOG_OWNERSHIP_SECRET` unset, or merchants never publishing their proof
   (see below). Rows self-resolve at the 7-day token TTL (→ `failed`).
2. **Mass failure**: 20+ rows failed in one tick, counting rows that reached
   the failure threshold and `submitted` rows whose token expired. Causes to
   check: the probe transport (either probe's) or verification DNS resolver misbehaving, or a
   network-wide outage at a cluster of merchants. The global concurrency cap
   (4 in flight) and the per-host cooldown (one probe per host per 15
   minutes, held across ticks) bound the blast radius either way.

Both appear in the backend log as `Catalog ingestion alert` (warn) and, when
`DELEGATE_ALERT_WEBHOOK_URL` is set, as a webhook message.

## Bounded table size (the invariant)

The table cannot grow without bound under sustained abuse or failure:

- The pending set is capped (queue cap + per-hostname unique index, #1711).
- Every non-terminal row eventually becomes terminal: `submitted` rows hit
  the 7-day token TTL, ownership/probe candidates hit the failure threshold.
- Terminal rows are purged after 30 days.

A repeated-failures loop therefore keeps exactly one row per host until its
terminal state, then at most one replacement cycle until the TTL. This is
characterization-tested against real Postgres in
`packages/backend/src/infra/repositories/__tests__/catalog-lifecycle.test.ts`
("repeated failed probes do not grow the table").

## Operator playbook

### A merchant's submission never leaves `submitted`

1. Check `CATALOG_OWNERSHIP_SECRET` is set on the deployment the leader runs.
2. Ask the merchant to serve the exact well-known line or DNS TXT payload the
   status endpoint (`GET /catalog/submit/:id`) returns; verification is idempotent within the 7-day TTL,
   so a corrected proof is picked up by the next tick without resubmitting.
3. If the merchant's host resolves into a private/metadata range, the SSRF
   guard refuses the proof fetch (`unreachable`) — that is the designed
   behaviour; a public IP/pinned DNS is required.

### A listed entry stops verifying (`verified_payable` → `failed`)

Normal: the merchant endpoint changed or went down, or its domain proof is gone
(#5262). `proof_lost_at` says which: set, the last visits did not find the proof.
The first failure comes on
the first tick after the 24 h cadence, at T. A failed re-probe leaves
`last_verified_at` unchanged, so the row stays due and is probed again as soon
as the per-host cooldown allows: probes at T, ≥T+15 min and ≥T+30 min on the
5-minute ticks. The third consecutive failure degrades the row, about 30
minutes after the first failure (up to about 40, depending on where the ticks
fall). It is purged 30 days after that. The merchant can resubmit, and publishes
the new proof. No action required unless the mass-failure alarm fires (above).

### A returning merchant asks for its old page (#5262)

A merchant whose proof was gone for a while is listed as a new merchant when it
submits again. Before you attach the new row to the old page, make sure it is the
same party, by something other than the address: the contact you already had with
them, or an account in Haven. Holding the address proves nothing here; that is
the whole question. The old submission row is deleted 30 days after it failed, and
the merchant stays. Find it by name or by the old row:

```sql
SELECT id, slug, name, created_at FROM merchants WHERE name ILIKE '%<name>%' ORDER BY created_at;
SELECT id, status, merchant_id, proof_lost_at FROM catalog_submissions
WHERE lower(hostname) = '<host>' ORDER BY created_at;
```

Then attach the new row:

```sql
-- the new, listed row, and the old merchant's id
UPDATE catalog_submissions SET merchant_id = '<old merchant id>', updated_at = now()
WHERE id = '<new submission id>' AND status = 'verified_payable';
```

The merchant that was founded for the new row is left with no offer and is not
shown.

### Turning the pipeline off for an incident

There is no kill switch and no runtime knob. `CATALOG_INGEST_INTERVAL_MS` is a
constant in `background-jobs.ts`, not an environment variable, so a different
cadence is a code change and a deploy. `SELECT pg_advisory_unlock` from another
session is not a lever either: the lock is session-scoped and held by the
leader's own connection. Unsetting `CATALOG_OWNERSHIP_SECRET` stops rows leaving
`submitted` (fail-closed, above), but the probe stage still runs for
`ownership_verified` and due `verified_payable` rows. For a genuine emergency,
stop the backend and gate `POST /catalog/submit` via WAF until the incident is
understood.

## Data notes

- Rows are pointer-shaped: URL + normalized hostname + verification state +
  pointer metadata (name/description/entrypoint) + the submitter's
  `merchant_name` / `merchant_website` and the attached `merchant_id` (#3078).
  A plain-HTTP listing (#5249) adds how it is called and where: `protocol`,
  `probed_url`, `http_method`, `body_example` (the product's own example
  body) and `network`. The domain proof (#5262) adds `proof_sha256`,
  `proof_confirmed_at` and `proof_lost_at`: a hash and two times, never the line.
  No 402 bodies, no probe history, no prices, no recipient.
- `submitter_ip` is stored as anti-abuse metadata on the row (the one
  personal-data point, previously named in the SI1 CASP shard) and is purged
  with the row at retention — no separate retention for it.
- Delisting is `status = 'delisted'`, set by operator SQL. It revokes the proof by
  making the ownership transition unreachable, and the row purges after 30d.
