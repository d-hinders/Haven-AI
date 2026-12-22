# @haven_ai/connect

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

- **The commands this connector prints follow the `latest` channel (#5138).** Re-run, repair and re-key commands named the `alpha` tag, which no longer moves.
- **The installed skill covers a paid call the merchant failed to serve (#5199, #5241).** An agent on the hosted tools signs the merchant's sign-in challenge with `haven_sign_siwx` and sends the same paid request again, at most twice and never as a new payment, then reports `call_failed` if no retry delivered. It never reports such an answer as `accepted`.
- **The installed skill also says** what `MERCHANT_CHECK_REFUSED` means (#5198), to replace a merchant's example before quoting a catalogue entry (#5252, #5256), and to open a passkey step in the user's own default browser (#5109).
- **The installed skill says the settlement scheme is chosen among the merchant's options on your account's network (#5205).** One sentence in the signing step, and the quote-stop list names the stop for a merchant with no payment option on your account's network. Wording only; no update needed.

## 0.15.0-alpha.0 — 2026-11-26

### Changed

- **The runtime this connector installs moves to `0.15.0-alpha.0`.** A setup, a re-run or a `--doctor` repair now wires the `@haven_ai/sdk`, `@haven_ai/mcp` and `@haven_ai/signer` releases that answer a merchant's checkout-details request (#4872), refuse task budgets on a `--local` install instead of naming a removed signer (#4825), and report a gateway 502 or a 429 on the sign-context fetch as unreachable rather than refused (#4829). No update needed.

- **The connector redacts the Sales key (#4896).** `redactSecrets` now replaces
  a `sk_merchant_…` credential — the receive-only key a merchant's server uses
  to report sales to Haven — with `sk_merchant_[redacted]`, the same way it
  already redacts an agent key. Log lines and `--json` records cannot carry one.
  No update needed.

## 0.14.0-alpha.0 — 2026-11-11

### Changed

- **The runtime this connector installs moves to `0.14.0-alpha.0`.** A setup, a re-run or a `--doctor` repair now wires the `@haven_ai/sdk` and `@haven_ai/signer` releases that send an x402 v2 payment under `PAYMENT-SIGNATURE` alone (#4754). Nothing in connect itself changes. No update needed.

## 0.13.0-alpha.0 — 2026-10-30

## 0.12.0-alpha.0 — 2026-10-29

- **The installed skill names the ended budget (#4352).** `needs_approval`
  with no `allowances[]` rows and `budgetEndedAt` set means the budget ENDED
  on that date — waiting will not help, ask the owner to set a new one; with
  no rows and no `budgetEndedAt`, nobody approved a budget yet. An already
  installed `SKILL.md` stays stale until reinstalled. No update needed.

- **The installed skill tells a spent budget from no budget (#4355).**
  `needs_approval` with no `allowances[]` rows means nobody approved a budget
  yet; with rows, the budget is spent for this period and `budgetRefillsAt`
  says when it refills. An already installed `SKILL.md` stays stale until
  reinstalled. No update needed.

- **The installed skill says which quote checks the budget (#4345).** Only
  the hosted quote checks the agent's remaining budget; on the local runtime
  (`@haven_ai/mcp`) the quote checks only a stated price, and the budget is
  checked at pay time. An already installed `SKILL.md` stays stale until
  reinstalled. No update needed.

- **The installed skill names the agent folder by its wiring slug (#4396).**
  It points a local agent at `~/.haven/agents/<slug>/agent.json` rather than a
  folder named by the agent id, which only `--bare` or a `--replace` without
  `--name` produces. An already installed `SKILL.md` stays stale until
  reinstalled. No update needed.

## 0.11.0-alpha.0 — 2026-10-23

### Changed

- **The installed skill passes the payment header with the settlement report
  (#4061).** On the EIP-3009 plain-HTTP path, the skill now tells the agent to
  pass `payment_header` (the exact header it retried the merchant with) on
  `haven_report_x402_outcome` and on `haven_report_settlement_evidence`. Haven
  records the merchant's settlement only with that header. An already
  installed `SKILL.md` stays stale until reinstalled. No update needed.

- **The installed skill names the quote's stop signals (#3967).** It tells the
  agent to pass `expected_amount` when the price is stated up front, and to
  stop and tell the user when a quote returns `safe_to_continue: false`.
  Same reinstall note as above. No update needed.

## 0.10.0-alpha.0 — 2026-10-14

### Added

- After a `--replace` whose install completed, the connector tells Haven which
  agents the run retired on this machine (#3772), using the NEW agent's key.
  Only the retired directories are reported — never the coexisting agents
  `superseded_agent_ids` lists. Haven then warns the retired agent's own reads
  (`haven_get_agent` / `haven_get_allowances`), so a session still running as
  it learns to restart. Best-effort: an older backend's 404 is ignored silently, any other
  failure is one log line, and the outcome is unchanged. Nothing is paused or revoked.

- `--doctor` and `--repair` accept `--name <slug>` and select the agent
  directory by its RECORDED MCP pair — one rule shared with `--rekey --name`
  and `--unwire --name` (#3799). An unknown slug is refused listing the slugs
  that exist; two live directories claiming one pair are refused listing both;
  tombstoned directories never match; `--name` with `--credentials-dir` must
  agree or is refused.

### Changed

- The multi-agent `--repair` refusal names, per directory, the agent id AND the
  MCP pair it owns (`haven-<slug>` / `haven-signer-<slug>`, or the bare
  `haven` / `haven-signer` pair), and offers the `--name <slug>` command for
  named pairs (#3799).
- `--repair` on a runtime whose config the connector does not write (Claude
  Code) now says what it actually changed — the wrapper re-point at the pinned
  signer runtime — instead of claiming to rewrite MCP entries it does not own;
  `--doctor --runtime claude-code` names the recorded pair and how to confirm
  it (`claude mcp get haven-signer-<slug>`) (#3799).
- `--repair --ack-local-tools` re-acknowledges local-tools consent for the
  signer the repair installs — produced by the installed signer (the recorded
  wrapper's `--ack`), no setup token, consent block printed. Without the flag,
  a repair whose installed signer would refuse to start stops before writing
  anything and names the token-free re-consent command. Owner decision
  2026-10-09: explicit flag, never automatic re-consent. The doctor's
  consent-missing check offers the same token-free path instead of
  `--ack-local-tools --setup <token>` (#3799).
- `--ack-local-tools` with a bare `--doctor` is refused at parse time instead
  of silently dropped (#3799); `--name` with `--doctor`/`--repair` is honoured.

## 0.9.0-alpha.0 — 2026-10-09

### Changed

- **A rebind or `--replace` now warns that an open session keeps acting as the previous agent (#3772).** The connector re-points the MCP server name on disk, but a client that is already running keeps the entries it loaded at start-up, and Connect revokes nothing in Haven. When a run re-points wiring another agent held (a `--replace`, including pre-0.4.0 wiring with no binding record, or a rebind) and the install completed, the outcome's `activation.instruction` now says so, names every previous agent, and points at **Remove agent…** on the Haven agent page. An install that ended with an error code gets no such sentence: its wiring may not have been written, and on `--replace` the old agent's wiring is left as possibly the only working one. Text only; no field, flag or behaviour changes. No update needed.

- **The installed skill splits the step after a plain-HTTP merchant retry by scheme (#3774).** EIP-3009 reports with `haven_report_x402_outcome`; erc7710 records the merchant's settlement with `haven_report_settlement_evidence`, and a refused erc7710 retry is checked with `haven_get_payment_status` before any re-quote. An already installed `SKILL.md` stays stale until reinstalled. No update needed.

- **The skill's plain-HTTP settlement guidance is corrected (#3764).** The skill now tells plain-HTTP agents to pass the merchant's raw `PAYMENT-RESPONSE` header as `payment_response` on the SAME `haven_report_x402_outcome` call (#3727) — Haven decodes it, verifies the settlement on-chain, and the receipt shows the merchant's settlement — and to call `haven_report_settlement_evidence` only when the outcome answer names it as the next step. The SDK's own paid retry reports the merchant settlement itself (#3764). An already installed `SKILL.md` stays stale until reinstalled. No update needed.

- **A default setup names every new agent's MCP pair by default (#3737, owner decisions 2026-10-07).** Without `--name`, `--bare` or `--replace`, the connector now derives the wiring slug from the agent's display name and installs a `haven-<slug>` / `haven-signer-<slug>` pair — de-collided against every directory under the credential root (so a slug freed by `--unwire` is never reused), and marked `-dev` on a non-production backend. Adding an agent no longer targets the bare pair, so `wiring_collision` (and the replace-vs-alongside question) is reached only through the new explicit `--bare` flag or `--replace`; `--bare --name` is a usage error, and agents are not permitted to append `--bare` themselves. `--rekey` without `--name` auto-selects when exactly one live agent is on the machine and refuses with a list when there are several. The connect outcome and `--json` gain an additive `server_name` carrying the resolved hosted name. Existing bare installs are left exactly as they are — no migration. No update needed.
- **Superseded-agent and collision messages name the agent page's real control (#3756).** The `--doctor` superseded-agents repair, the replace and "new agent" heads-ups after setup, the `wiring_collision` refusal, the collision prompt and the `--replace` help told the user to "revoke" the old agent on the Haven agent page. That page has no revoke control; they now name **Remove agent…**, which ends the agent's live budgets and retires it. Text-only; no flag, exit code or `--json` field changed. No update needed.
- **Teardown output names the agent page's real control (#3722).** `--tombstone` and `--unwire` told the user to "revoke the agent on the Haven agent page"; the page's control is **Remove agent…** (it ends every live budget on-chain), with **Stop budget** for the budget alone. Text-only. No update needed.
- **The agent skill bundle's readiness and `PREPARE_REVERTED` copy is honest about funding (#3731).** The auto-installed skill now says readiness is authority — `ready` does not mean money is there, and `funds_cover_remaining: false` on an allowances row is a heads-up to mention to the user, not a refusal — and gains a funding branch for `revert_cause: "insufficient_balance"` failures. Copy-only; the connector's behaviour is unchanged. No update needed.
- **The runtime picker never defaults (#3732, owner decision 2026-10-07).** When the connector cannot detect the runtime and prompts (plain terminal, interactive), pressing Enter no longer accepts the first listed client: an empty answer re-asks and, after three attempts, aborts with `runtime_prompt_aborted` having written nothing — the setup token stays unused. The list may mark the suggested client, but only a typed number selects. Two corrections ride with it: a `~/.claude.json` carrying an `mcpServers` key is now config-file evidence for Claude Code, so a machine with both a Claude Code MCP config and a Codex config produces NO suggestion instead of suggesting Codex by construction (`--json` `suggested_runtime` follows the same rule); and the chat app's row reads "Claude Desktop (chat app)". No update needed. See the CASP record `docs/regulatory/casp-changelog/2026-10-07-3732.md`.

## 0.8.1-alpha.0 — 2026-10-07

### Changed

- **README: the `wiring_collision` relay names the re-run the setup prompt now permits (#3689).** After the user answers the relay, the dashboard's setup prompt lets an agent re-run once with the flag the user chose (`--name` or `--replace`). The README said the prompt allowed only `--json` and `--runtime`. Documentation only; the connector's behaviour and its refusal text are unchanged. No update needed.

## 0.8.0-alpha.0 — 2026-10-05

### Fixed

- **`--doctor` never picks a retired credential directory as the primary (#3496).** The `TOMBSTONE.json` tell is now checked before `identity.json`, so a retired directory that kept its identity file (the `--replace`-era shape) can no longer be selected as the primary when that identity is the newest on disk — which made the doctor report the live agent as superseded and prescribe a full re-setup. A retired directory is still listed as retired; the doctor stays read-only. No update needed.

## 0.7.0-alpha.0 — 2026-09-29

### Fixed

- **`--repair` cannot land on a different agent (#3412).** With more than one agent credential directory under `~/.haven/agents`, every repair line `--doctor` prints now names its agent with `--credentials-dir <dir>` (also whenever `--doctor` itself was given `--credentials-dir`), and a `--repair` without `--credentials-dir` is refused — nothing changed — with one exact command per live agent and its agent id; a retired directory (tombstoned, or its key stripped) is listed as "retired — not a repair target" and never offered. Previously it repaired the newest directory by mtime, which is not necessarily the agent the doctor described, and re-wired the runtime to that agent's credentials. **Behaviour change:** scripts that ran a flagless `--repair` on a multi-agent machine must now pass `--credentials-dir`. A single-agent install is unchanged.

## 0.6.0-alpha.0 — 2026-09-26

- **The runtime this connector installs moves to `0.6.0-alpha.0` (no connector source change).** A setup or re-run now wires `@haven_ai/mcp`, `@haven_ai/sdk` and `@haven_ai/signer` `0.6.0-alpha.0`. Two things reach you through them: **BREAKING (#3306)** — `haven_list_receipts` rows no longer carry the deprecated `rail`, `proofStatus`, `resourceUrl` and `merchantAddress` keys (read `source`, `paymentProofStatus`, `x402ResourceUrl`, `x402MerchantAddress`); and three new task-budget tools (#3329), so the consent hash changes and the operator is asked to consent once more on the next launch. The connector's own flags, output and exit codes are unchanged; see the mcp, sdk and signer CHANGELOGs for the full notes.

## 0.5.0-alpha.1 — 2026-09-25

- **Client identity (#3303, epic #3302).** Every request the connector's API client makes (setup resolve/register, status reports, the agent identity read) carries `X-Haven-Client: @haven_ai/connect/<version>` (`CONNECTOR_CLIENT_IDENTITY`), so the backend can tell an outdated connector what to run. `createConnectApiClient` takes it as an optional third argument. The read-only hosted-identity probe behind `--doctor` / `--unwire` (`probeHostedAgentIdentity`) does not send it: it can never be refused and reads no hint. No flag, output or exit code changes.

## 0.5.0-alpha.0 — 2026-09-25

- `--doctor` no longer needs `--runtime` (#3210): the argument parser used to refuse a flagless `--doctor` before the doctor ran, which left #3120's record resolution reachable only by library callers. A flagless `--doctor` now checks the runtime recorded in `last-connect-outcome.json`, and with no resolvable record reports the existing `failed` "Runtime is unknown — the runtime config was NOT checked" verdict (exit 1). `--repair` still requires `--runtime` — it rewrites that config, so the runtime is named, never inherited — and its refusal message now says so (a whitespace-only value counts as absent). On the newly reachable path, a record-resolved runtime is named with its source on the `runtime_config` verdict, `--repair` hints carry `--runtime <runtime>` plus the allowed values instead of a bare `--doctor --repair` the parser would refuse, and the `restart` check no longer env-detects a runtime nobody named. The report schema (`version: 1`), check ids and exit-code semantics are unchanged; a flagless `--doctor --json` now emits a `DoctorReport` where it emitted the parse-failure record.

- **A retired agent directory can no longer keep a spendable key (#3259).** `writeAgentTombstone` mirrors each retirement into the tombstone ledger after writing the wrapper and `TOMBSTONE.json`. When that mirror failed it threw, and `--replace` caught the throw and skipped `teardownLocalKeyMaterial` — so a directory that read `retired` still held a usable key, and wiring-collision never retried it. The mirror is now best-effort: `--replace` warns, names the ledger, and tears the key down regardless. `--tombstone` still exits 0 and reports the mirror failure; `--unwire --json` gains an additive `mirror_error`, and the `--replace` setup outcome gains an additive `retirement_mirror_errors`. Errors carry the errno code only, never the OS message, so no local path leaks.
- **The tombstone ledger follows the credential root (#3251).** `--tombstone`, `--unwire` and `--replace` previously wrote every retirement into the ambient `~/.haven/tombstones` whatever root held the retired directory; a custom root now keeps its ledger inside itself, at `<root>/.tombstones` (never beside it, since a named root's parent may be `/`, home, or read-only). The default root still maps to `~/.haven/tombstones`, so an install that never passed `--credentials-dir` sees no change. `--doctor` reads the ledger of the root it scans.

## 0.4.0-alpha.0 — 2026-09-19

- Setup names every other credential directory that still holds a stored key — with the account it can spend from — BEFORE the key is minted or anything is written, and still succeeds (#3122, owner decision: warn, not refuse); `--json` gains `existing_agents_before_write`. Each setup records what it bound in a non-secret `mcp-server-binding.json` (server name → agent id, backend URL, bound-at); a name taken over from another directory's record is named before the write, with a DIFFERENT-backend flag, as `server_name_rebound_from`; `--unwire` releases the record (its `--json` gains `binding_released`), and so does a `--replace` retirement (the setup outcome carries no such field); `--tombstone` leaves it and `--doctor` ignores a retired directory's record; `--doctor` reports two records claiming one name as the `mcp_server_name_rebound` advisory. No network call added.

- `--unwire` refuses to destroy a directory's key material unless the identity probe says there is nothing to preserve (#3123, owner option c): `ok` (active), `unauthorized` (a stranded balance may exist and the connector cannot check) and `network_error`/`bad_response` all retain the signer key, parked re-key and stored API key (the config and Hermes-env copies are scrubbed first; a config the run could not clean is reported, not silent) and exit 1 with the wiring removed; `--destroy-key-material` proceeds and states that local sweep recovery ends. `--json` gains an additive `teardown` object. New `--prune-signer-runtimes [--dry-run]` reclaims `~/.haven/signer-runtime` directories no credential directory references (override-keyed ones included); `--doctor` surfaces them as the `signer_runtime_unused` advisory.

- `--doctor` verdicts have three levels (#3121): every check and the report carry `level: ok | advisory | failed`; only `failed` reaches the exit code (advisories print `!` and exit 0); `ok` is now `level !== 'failed'` (was "every check passed"). Intact-but-outdated `signer_runtime` and `superseded_agents` on a runtime with no connector-owned config (claude-code, other) are advisories. Report stays `version: 1`; `level` is additive.

## 0.3.0-alpha.0 — 2026-09-17

### Fixed

- **`AgentIdentity` declared the wrong wire shape (#2914).** `safe_address` was
  required and `account_address` optional — exactly backwards from what the
  server emits after the naming contraction. It is a hand-written wire shape,
  so nothing validated it against the spec and typecheck stayed green while
  the type was simply wrong. `rekey.ts` had the same bug on a live identity
  read, with no test reaching the fallback; both are fixed and the fallback
  now has one.

### Unchanged, and deliberately

- Connect's own `identity.json` / `agent.json` `safe_address` fallback is
  **permanent**, the same class as a credential file.

## 0.2.1-alpha.0 — 2026-09-16

### Fixed

- `--doctor` reports an outdated-but-intact signer runtime as version drift rather than
  "stale or empty", which sent operators to reinstall a working runtime (#2974).
- Superseded doctor probes are authenticated (#2964).

## 0.2.0-alpha.0 — 2026-09-14

### Naming epic #2906, phase 1 (#2908) — writes the new name only

- `identity.json`, `signer.json` and `agent.json` are written with
  `account_address` and **no** `safe_address`. Every runtime this connector
  installs reads the old key permanently, so credential sets from either era
  load.
- `WriteCredentialInput.safeAddress` → `accountAddress` (programmatic API).
- Stored-credential read (re-key): `account_address` (identity, agent) then
  `safe_address` (identity, agent); the old fallback is permanent.
  `StoredCredentialSnapshot.accountAddressKey` says which was found.
- Re-key rewrite chain: `stored.accountAddress ?? identity.account_address ?? identity.safe_address`.
- `--doctor`'s `credentials` check now reports which name the credential set
  carries: `stored as account_address`, or `stored under the pre-#2908 name
  safe_address — still read; the next --rekey or setup rewrites it as
  account_address`.
- `AgentIdentity.account_address` added; `safe_address` deprecated (server
  drops it at #2914).
