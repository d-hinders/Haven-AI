# @haven_ai/cli

Release headers are written by the release bump (`npm run release:bump`), never by
hand — true since the changelog-heading gap, and stated here only because it was asserted for a long
time while being false. The bump rewrites the `## Unreleased` heading below into
`## <version> — <date>`; add entries under `## Unreleased` and leave the heading
alone.

Mark a bullet `**Update required**` when a client must update to keep paying.
The bump then flags that release `action_required` in the public release data
(`/releases`, `GET /discovery`, `/.well-known/haven.json`; #3305). It is not
`**BREAKING**`, which means updating may break you, not that you must update.
Write it exactly: "update required" in any other form (including "no update
required") is refused — reword to "no update needed", or quote it in a code span.

## Unreleased

## 0.16.0-alpha.0 — 2026-12-22

### Changed

- **The approval lines say to open the link in the user's own default browser (#5109).** `haven budget grant`, `haven budget revoke` and `haven agents connect` print the same URLs; the sentence above each now says to open it in the user's own default browser, because a browser an agent drives may not support a passkey. `haven guide`'s runbook copy is regenerated from the SDK runbook. Wording only; no update needed.

## 0.15.0-alpha.0 — 2026-11-26

### Changed

- **The feedback secret check recognises the Sales key (#4896).** A
  `sk_merchant_…` credential — the receive-only key a merchant's server uses to
  report sales to Haven — is refused by `haven feedback submit` before any
  request carrying it is sent, with the reason `merchant_api_key`. It is a live
  credential until the owner revokes it, so it belongs in the same layer as an
  agent key. No update needed.

## 0.14.0-alpha.0 — 2026-11-11

### Changed

- **`haven guide`'s runbook says signup is passkey-only (#4675).** Its copy of
  the agent runbook drops "or a wallet" from the account step and the signup
  hand-off script, regenerated from the SDK runbook: signup offers a passkey,
  and a wallet joins an existing account's signer set later. Wording only; no
  update needed.

- **`haven guide`'s runbook puts the release-record link first under "If
  something breaks" (#4746).** Its copy of the agent runbook, regenerated from
  the SDK runbook, opens that section with "Client out of date? What changed:
  [/releases](/releases).", where the link used to end the paragraph. Wording
  only; no update needed.

- **`haven contacts add` and `haven contacts remove` now refuse under any session
  (exit 4).** Add and remove saved contacts in the dashboard: a contact is a name the
  owner trusts when paying, and an agent drives this CLI. `haven contacts list` still
  works. The backend also refuses these writes from a device-code session, so an older
  CLI on one gets a 401 (exit 3), and logging in through the device code again does not change that.

## 0.13.0-alpha.0 — 2026-10-30

## 0.12.0-alpha.0 — 2026-10-29

### Changed

- **`haven guide`'s runbook gives `needs_approval` its three causes (#4352).**
  No `allowances[]` rows with `budgetEndedAt` set: the budget ENDED on that
  date — waiting will not help, ask the owner to set a new one. No rows
  without it: nobody approved a budget yet. Rows, all spent: the budget
  refills at `budgetRefillsAt`. Wording only. No update needed.

- **`haven guide`'s runbook gives `needs_approval` its two causes (#4355).**
  No `allowances[]` rows: nobody approved a budget yet. Rows, all spent: the
  budget refills at `budgetRefillsAt`. Wording only. No update needed.

- **`haven budget grant --expires` refuses a date more than 365 days out
  (#4351).** The backend's build route refuses the same bound, so the CLI now
  says why before the request is sent. An expiry within 365 days is unchanged.
  No update needed.

- **`haven guide`'s runbook says a budget ends on a date (#4350).** Its copy of
  the agent runbook gains the end-date paragraph, regenerated from the SDK
  runbook. Wording only; no update needed.

## 0.11.0-alpha.0 — 2026-10-23

### Changed

- `haven budget grant` into an agent's occupied (token, recipient) slot is
  refused instead of silently replacing the live budget (#3933): exit 4,
  `error_code: BUDGET_SLOT_OCCUPIED` and `existing_delegation_hash` under
  `--json`, and a hint to edit that budget on the agent's page, which
  replaces it and stops the old one on-chain. A grant into an empty slot is
  unchanged. No update needed.
- `haven guide` says "a passkey", never a platform name (#4168). Its copy of
  the agent runbook drops "(Face ID / Touch ID)" from the account step and
  the signup hand-off script, regenerated from the SDK runbook. Wording only;
  no update needed.
- `haven budget grant` and `haven budget revoke` now say "approve" instead of
  "sign" in what they print: "Open this link and approve", "Waiting for your
  approval", "Approved and active", "one approval, sponsored", "The budget
  keeps working until you approve", and the `--wait` timeout and refusal
  messages; `haven --help` reads "the human approves in the dashboard".
  Wording only; the link, the `--json` output, exit codes and `--wait` are
  unchanged. No update needed.
- Waiting for a budget grant now reads the backend's `is_live` flag (#3922),
  so an expired `active` row no longer counts as the grant landing. It falls
  back to the row's status against an older backend. The revoke refusal is
  unchanged: it still checks every status still enabled on-chain, not
  `is_live`. No update needed.

## 0.10.0-alpha.0 — 2026-10-14

### Changed

- Agent runbook text: the revoke hash is read from `haven budget show <agentId> --hashes`
  (#3892), and a connector `upgrade_command` may name the pair with `--name <slug>`
  (#3799). Text only; no update needed.

## 0.9.0-alpha.0 — 2026-10-09

### Changed

- **`agents pause`, `resume` and `revoke` say what they do not do (#3722).** The help said pause would "Stop the agent spending" and revoke would "Permanently revoke an agent"; all three are backend-only status changes, and the budget stays live on-chain. The help now says so and points to `haven budget revoke`. The `--yes` refusal says revoke retires the agent in Haven and ends no budget on-chain, `agents pause` says the budget stays live on-chain, and a revoke with no live budget no longer points at an "on-chain allowance" in the dashboard. Text-only; no exit code or flag changed. No update needed.
- **`haven agents revoke` refuses while a budget is still live, unless `--keep-budget` (#3729).** The revoke route is a status flip: it changes no delegation row and makes no on-chain call, so a live budget delegation stayed redeemable by the delegate key. The command now reads the agent's `live_delegation_count` first and, with any live budget (pending, active or replaced), exits 4 (refused) printing the exact `haven budget revoke <agentId> <hash>` command for each live row, and names **Remove agent…** in the dashboard — the one-signature route that ends every live budget before revoking. Scripts that relied on `agents revoke --yes` exiting 0 with a live budget will now see exit 4; pass `--keep-budget` to revoke anyway, which revokes and then warns that the budget is still live on-chain, followed by the same per-row commands. Under `--json` the refusal carries `error.live_delegations: [{ delegation_hash, status }]`, and the `--keep-budget` success payload carries the same `live_delegations`. A failed budget check keeps the read's own exit code and adds a "couldn't check budgets" note. The backend is unchanged; this is a client-side guard, not an authority control — older installed CLIs, direct API calls and the superseded-agent path can still leave a budget live.

### Fixed

- **`haven budget revoke` accepts a `replaced` delegation (#3542, #3729).** A replaced row is still live (#3542) and the backend's prepare route already accepts one — it rejects only `revoked` — so the old "already replaced — nothing to revoke" refusal was a dead end for an agent whose only live row had been replaced. A `replaced` row is now prepared for revocation like any other live row.

## 0.8.1-alpha.0 — 2026-10-07

### Added

- **`haven feedback submit "<text>"` (#3597).** A one-way feedback/bug-report channel to Haven for a signed-in user and the agent working in their terminal — needs `haven login`, 4000 characters (code points) or fewer, several unquoted words are joined into one text like `contacts add`'s own free-text argument. A local secret check refuses to send text that looks like a secret — a labelled credential, a secret this machine itself holds (read with `node:fs`, never `@haven_ai/connect`), a 64-hex token whose derived address is one of your own agents' or accounts', or a BIP-39 recovery phrase — before any request carrying the text is made, and the backend re-runs the labelled, address and recovery-phrase checks as a backstop. Retention is 7 days; there is no reader yet (that is a separate, founders-only console issue). `@noble/hashes` and `@scure/bip39` join as devDependencies, bundled into `dist/*` — the `dependencies: {}` guard is unchanged.

## 0.8.0-alpha.0 — 2026-10-05

### Fixed

- **`haven wallets list` and `haven wallets balances` name Base Sepolia, and no longer name Gnosis (#3638, epic #3634).** The chain-name table held Gnosis (100) and Base (8453) only, so a Base Sepolia account printed `chain 84532`. It now prints `Base Sepolia`; a legacy chain-100 account prints `chain 100`, the existing fallback for an unknown chain. No update needed.
- **`haven guide`'s bundled runbook reworded three cross-references for the new agent-skills step files (#3596).** The canonical runbook (`packages/sdk/src/agent-guidance.ts`) is now also served, split into small linked files, at `/agent-skills/<step>.md` — one `## ` section's cross-reference to another ("in that prompt (below)") assumed proximity it no longer has once split, a "Steps 1-3" reference gained a short gloss of what those steps are (and lost a trailing ", as above"), and "the setup above" now names "The sequence". Regenerated with `sync-agent-guidance.mjs`; no command, flag or output shape changed. No update needed.

## 0.7.0-alpha.0 — 2026-09-29

### Fixed

- **The bundled agent runbook runs the CLI command the manifest serves (#3430, #3455).** It had told an agent to build `npx @haven_ai/cli@<channel>` from `packages.cli.channel`, which serves the full spec, so the command came out as `npx @haven_ai/cli@@haven_ai/cli@dev`. It now runs `packages.cli.one_liner` as given. The README's two quick-start lines say the same.

- **The bundled agent runbook's `client_update` line promises `upgrade_command` runs as given (#3412).** It now says to run `upgrade_command` as given, then any repair line it prints, then retry — the connector-installed packages' command became the connector doctor, which works on an existing install. Text only; no command or flag changed.

## 0.6.0-alpha.0 — 2026-09-26

- **`haven guide`: "If something breaks" (#3304, epic #3302).** The bundled agent runbook (a copy of `@haven_ai/sdk`'s) gains the section that sends an agent to a result's `client_update.upgrade_command` and to the `/releases` page. Text only; no command changes.

- **`wallets balances` renders the balance-freshness marker (#3318).** Since
  the backend started serving last-known balances marked `stale` on a failed
  read (#3295), and `'0'` marked `unavailable` only when nothing was ever
  read (#3317), the CLI printed those entries as if they were current. A
  stale entry now prints with a hint — `≈ 25 ETH (as of 45m ago)` — because
  the figure is real but not fresh; an unavailable entry prints
  `unavailable` instead of the filler zero. A clean entry prints exactly as
  before, and `--json` is unchanged: the marker passes through verbatim
  where the server sent it and stays absent where it did not. The registry
  reads (budget grants, connect) are untouched — address, decimals and
  symbol are byte-identical either way.

## 0.5.0-alpha.1 — 2026-09-25

- **Client identity (#3303, epic #3302).** Every Haven API request the CLI makes carries `X-Haven-Client: @haven_ai/cli/<version>` (`CLI_CLIENT_IDENTITY`), so the backend can tell an outdated CLI what to run. No command output changes.

## 0.5.0-alpha.0 — 2026-09-25

- `activity list` rows carry `scope` (`{ source: 'wallet', filter }` — `--agent` / `--safe` narrow the wallet feed, they do not make it the receipts view), `timestampSource` (which column produced `timestamp`) and, on x402-synthesized rows, the recorded nullable `confirmedAt`; a confirmed payment with no evidence row reports `paymentProofStatus: null` instead of a placeholder (#3132) — the dashboard's transaction detail "Proof" row, which renders only a present value, disappears for such a payment rather than reading `payment_confirmed`; that is the fabricated field going away, not a regression. The usage line says the feed is wallet-scoped.

## 0.4.0-alpha.0 — 2026-09-19

## 0.3.0-alpha.0 — 2026-09-17

### Fixed

- **BREAKING for older backends, and a fix against current ones (#2914).**
  `GET /user/accounts` returns an `accounts` envelope; this package still read
  `safes`, which broke `wallets list`, `wallets balances`, `wallets funding`,
  `activity list --safe`, `activity export --safe` and `agents connect` with a
  `TypeError`. The envelope is now read through one function that fails with a
  sentence naming the cause instead of a stack trace.

### Removed

- The dual-name emission promised by 0.2.0-alpha.0 is gone, one release later
  as stated there: `--json` and the CSV header carry `account_id` /
  `account_address` only (the `safe_address` CSV column is dropped, shifting
  column indexes for an importer keyed on position), `/transactions` is
  queried with `?accountId=` only, and the connection-setup body sends
  `account_id` only.

### Compatibility note

- **Requests.** The server accepts `safeId` / `safe_id` **beside** the new name
  when both agree, so the dual-sending 0.2.x CLI keeps working against a
  contracted backend; sending only the retired name is refused with a typed
  400.
- **Responses.** A published client cannot dual-READ, so two names it depends
  on are not contracted in this release: the `safes` envelope key on
  `GET /user/accounts` (0.2.1-alpha.0 destructures it at five call sites and
  would throw) and `safeName` on the `GET /transactions` feed (it renders the
  ACCOUNT column from that name and would print every row blank). Both are
  emitted alongside `accounts` / `accountName` for one more release and are
  removed in the release after this one, by which time `latest` reads the new
  names.
- Together those mean **there is no release-ordering constraint** — neither
  side has to ship first. An earlier draft of this entry claimed that on the
  strength of the request half alone; review caught that the response half
  imposed exactly such a constraint, and the fix was to remove the constraint
  rather than to document it.

## 0.2.1-alpha.0 — 2026-09-16

- **No source change in this release.** `@haven_ai/cli` is republished so its version and
  its internal `@haven_ai/*` pins stay in lockstep with the other four packages; the CLI
  behaves identically to 0.2.0-alpha.0.

## 0.2.0-alpha.0 — 2026-09-14

### Naming epic #2906, phase 1 (#2908) — new paths, dual-emit on stdout

- Calls the account-vocabulary paths: `GET /user/accounts`,
  `GET /user/accounts/:id/funding`, `PUT /user/accounts/:id`
  (`/balances/{address}` is a single dynamic segment and needs no twin).
  **Release-ordering constraint:** the CLI does NOT fall back to `/user/safes*`
  on a 404 — a backend carrying #2907 (PR #2930, the `/user/accounts*` twin)
  must be LIVE on the environment the CLI targets before the release carrying
  this CLI is promoted to `latest`; otherwise `wallets list|balances|funding|
  rename`, `activity --safe`, `agents connect` and wallet resolution in
  `send`/`pay` 404 at once. (The query key and the request body are dual-sent
  and have no such constraint.)
- `activity list` / `activity export` send `?accountId=` AND `?safeId=` (same
  value; `accountId` wins on the server; the old key keeps a pre-#2907 server
  filtering, because an unknown query key is silently ignored).
- `agents connect` sends `account_id` AND `safe_id` (same value) in the
  setup request body.
- Reads the account address from either `account_address` or `safe_address`
  on every server response it consumes (new first).
- `--json` dual-emit for the window (no negotiation exists for stdout):
  `wallets rename` → `account_id` + `safe_id`; `wallets balances` →
  `account` + `safe` (wallet name). **`safe_id` / `safe` removed at #2914.**
- CSV export: `account_address` column **appended** after `chain_id` (same
  value as `safe_address`; append-only, never reorder). **`safe_address`
  column removed at #2914.**
- The `--safe <id|address>` flag is unchanged in this release.
