# Haven MCP server

`@haven_ai/mcp` exposes Haven payment primitives as local MCP tools. It is a
thin wrapper around `@haven_ai/sdk`.

For Codex CLI and Claude Code setup, the Haven app leads with this local stdio
server so a normal restart can load Haven tools without shell environment
setup. Hosted MCP plus a separate local edge signer remains a fallback shape for
other runtimes.

The server is intentionally local-only:

- It runs in the agent operator's environment, usually as a stdio subprocess.
- It reads `api_key` and `delegate_key` from a local credential file.
- It signs locally with the delegate key.
- Haven's backend receives API identity plus signed payloads. It never receives
  the delegate key.

## Are you an AI agent whose user has no Haven account yet?

Read **`/for-agents.md`** on the Haven host your user gave you — or
[the copy in this repository](https://github.com/d-hinders/Haven-AI/blob/dev/packages/frontend/public/for-agents.md)
if you do not have that host yet.

Your user creates the account and the passkey: those are theirs, they need a
human, and you should never ask for their password. You can do everything else
— including running the connector command from the setup prompt they paste you,
and managing the account from the shell with `@haven_ai/cli`.

## Credential file

Create a private JSON file from the values in the Haven agent handoff:

```json
{
  "api_key": "sk_agent_...",
  "delegate_key": "0x...",
  "agent_id": "agent-id",
  "account_address": "0xYourHavenWallet",
  "api_url": "https://havenbackend.example"
}
```

`delegate_key` is required. Without it the MCP server cannot sign locally.
`account_address` is the name the connector writes since #2908; a file that
still says `safe_address` (or `safeAddress`) is read the same way, permanently.
The environment is **not** the same: only `HAVEN_ACCOUNT_ADDRESS` is read.
`HAVEN_WALLET_ADDRESS` and `HAVEN_SAFE_ADDRESS` were accepted for one release
and #2914 removed them, so a machine still configured through either resolves
no account address at all. The credential-FILE fallback above is permanent —
a file on disk never rewrites itself — and the environment is not, which is
the whole difference between the two paragraphs.

The Haven connector may also write split credentials:

```sh
npx @haven_ai/mcp@latest --identity ~/.haven/agents/<slug>/identity.json --signer ~/.haven/agents/<slug>/signer.json
```

A default setup names that directory from the wiring slug (the `haven-<slug>`
pair, #3737); only a `--bare` run, or a `--replace` without `--name`, names it
by the agent id instead.

`identity.json` holds the local API key and setup metadata. `signer.json` holds
the delegate key. Both files stay on the user's machine.

### Credential file permissions

The credential file contains a private key. Restrict it to your user
immediately after downloading:

- macOS / Linux: `chmod 600 /path/to/haven-agent.json`
- Windows (PowerShell): `icacls "path\to\haven-agent.json" /inheritance:r /grant:r "$env:UserName:R"`

On POSIX systems the MCP server checks the file's mode bits at load time and
prints a warning to stderr if it's readable beyond the owner (e.g. world-
or group-readable). It does not refuse to start — some controlled
deployments intentionally widen access — but unattended warnings are a
strong signal something needs tightening. Avoid storing credentials in
cloud-synced folders (iCloud, Dropbox, OneDrive) or shared dotfile
repositories.

## Claude Desktop

```json
{
  "mcpServers": {
    "haven": {
      "command": "npx",
      "args": ["@haven_ai/mcp", "--credentials", "/absolute/path/to/haven-agent.json"]
    }
  }
}
```

Environment variable form:

```json
{
  "mcpServers": {
    "haven": {
      "command": "npx",
      "args": ["@haven_ai/mcp"],
      "env": {
        "HAVEN_CREDENTIALS": "/absolute/path/to/haven-agent.json"
      }
    }
  }
}
```

## Per-chain RPC endpoints

When an x402 payment hits an idempotency collision, the server can tell a
finished payment from a stuck one only by reading the agent delegate's balance
on chain. Without an RPC endpoint it cannot, so every collision is refused as
`unverifiable`, including the recoverable case where the delegate is still
funded and the payment could resume.

Give the server a read-only RPC endpoint per chain and it can check:

```json
{
  "mcpServers": {
    "haven": {
      "command": "npx",
      "args": ["@haven_ai/mcp"],
      "env": {
        "HAVEN_CREDENTIALS": "/absolute/path/to/haven-agent.json",
        "HAVEN_RPC_URL_8453": "https://your-rpc.example/v3/key",
        "HAVEN_RPC_URL_84532": "https://your-rpc.example/sepolia/v3/key"
      }
    }
  }
}
```

One variable per chain: the suffix is the chain id (`8453` is Base mainnet,
`84532` is Base Sepolia). An unset variable changes nothing: collisions are
refused exactly as before. A value whose suffix is not a positive integer is
ignored, and a malformed or unreachable URL degrades to the same refusal.
Nothing is written to stdout in any of these cases, because stdout is the
protocol channel.

With an endpoint wired for the payment's chain, a collision where the delegate
is still funded resumes: the balance says the merchant never pulled the
payment, so the server mints a fresh authorization. A drained delegate still
refuses, with a settled basis, because the payment already completed.

## Tools

- `haven_send` — send ETH or USDC directly from the agent's Haven wallet to a recipient address (a plain transfer, not an x402 purchase)
- `haven_quote_x402`
- `haven_pay_x402_quote`
- `haven_pay_x402` — fetch an x402 paid HTTP resource in one call (probe → pay → retry)
- `haven_pay_mcp_tool` — call a named tool on an MCP merchant that requires an x402 payment, handling the initialize → pay → retry round trip
- `haven_resume_x402_payment`
- `haven_get_payment_status`
- `haven_get_resume_state`
- `haven_get_agent`
- `haven_get_allowances`
- `haven_discover_tools`
- `haven_submit_catalog_entry`
- `haven_list_receipts`
- `haven_verify_receipt`
- `haven_get_receipt` (#3723 — the signed bundle: `{ receipt }` from one of this agent's own settled payments, which `haven_verify_receipt` reads unchanged)
- `haven_get_task_budget` (#3518)
- `haven_open_task_budget` (#3329 — **refuses on this runtime since #4825**: opening a task budget needs a signature from the Haven signer, and a `--local` install has no signer tool, so the call answers `TASK_BUDGET_SIGNING_UNAVAILABLE` and nothing is reserved)
- `haven_close_task_budget` (#3329 — a pending or expired budget still closes with `status: "closed"`; one that is open or closing needs a signature and refuses with `TASK_BUDGET_SIGNING_UNAVAILABLE` since #4825, leaving the budget unchanged)
- `haven_submit` (#3329 — relays a signature you already hold, by `task_budget_id`, or (#3506) by `sub_budget_id` for a sub-budget this agent delegates (listed in `haven_get_agent`'s `pendingSubBudgetSignatures[]`); a `payment_id` is refused on this runtime, which signs and submits payments inline. Since #4825 this runtime has no signer tool, so it cannot produce a task-budget or sub-budget signature: a pending row names no next tool and says the owner signs it from a hosted-plus-signer install)
- `haven_sweep_delegate` — sweep stranded USDC and/or ETH from the delegate wallet back to the originating account

### `idempotencyKey` is removed — send `idempotency_key`

The tools that take an idempotency key (`haven_send`, `haven_pay_mcp_tool`,
`haven_quote_x402`, `haven_pay_x402_quote`, `haven_pay_x402`) take
**`idempotency_key`**, the spelling the hosted Haven MCP surface uses.

The legacy `idempotencyKey` spelling is **refused**, not silently accepted or
dropped: any call that sets it — alone or alongside `idempotency_key` — fails
with `IDEMPOTENCY_KEY_RENAMED` before anything is contacted or spent. Send
`idempotency_key` instead.

## First-launch consent

The first time the MCP server runs against a credential file it refuses to
start until you've acknowledged what tools it exposes and what the agent can
actually spend.

On first launch you'll see something like this on stderr:

```
Haven MCP server — first-launch consent
────────────────────────────────────────────────────────────
Credential: sk_agent_ab…

Tools this server will expose to your agent runtime:
  • haven_pay_x402_quote
      Pay a previously inspected x402 quote …
  • haven_get_allowances
      Return configured and on-chain allowance state …
  …

On-chain budget (the real spend gate — enforced by the agent's
signed delegation, not by Haven):
  • up to 25 USDC per 1440 min

Anything above the on-chain budget is declined before any money
moves — it is not queued, and no one is asked to review it. If the
agent needs more room, the wallet owner grants or raises the budget
in Haven. Revoking the agent on-chain disables every MCP tool that
would spend.

Consent hash: 6f4b…d1a2
```

Acknowledge in one of two ways:

- **Sidecar file (recommended).** Re-run once with `--ack`:

  ```sh
  npx @haven_ai/mcp@latest --credentials /absolute/path/to/haven-agent.json --ack
  ```

  This writes `haven-agent.json.ack.json` next to your credential. Future
  launches pick it up automatically. When the tool set or your on-chain
  allowance changes, the hash changes and you'll be re-prompted.
  For split credentials, the sidecar is written next to `identity.json`.

- **Environment variable.** Copy the printed hash and set
  `HAVEN_MCP_ACK=<hash>` in the MCP client's `env` block. Useful for
  Claude Desktop configs that prefer environment over filesystem state.

For CI or scripted setups, `HAVEN_MCP_ACK=skip` bypasses the gate entirely.
Do not set this for human-operated installs — the consent block is the only
place a wallet owner is shown the real on-chain allowance before tools go
live.

## Audit log

Every MCP tool invocation tags the underlying Haven API call with
`X-Haven-MCP-Tool: <tool_name>`. The backend records an
`agent_tool_invocations` row (tool name, payment id when present, result
status, nextAction, error code, HTTP status, timestamp) for the tools on its
allowlist (`MCP_TOOL_NAMES` in the backend's `agentToolAudit.ts`):
`haven_quote_x402`, `haven_pay_x402_quote`, `haven_resume_x402_payment`,
`haven_get_payment_status`, `haven_get_resume_state`, `haven_get_agent`,
`haven_get_allowances` and `haven_list_receipts`. Every other tool, including
`haven_send`, `haven_pay_x402` and `haven_submit`, leaves no row. The agent's
activity feed in the Haven dashboard surfaces these rows alongside payments,
so the wallet owner can see which of those tools the agent called and what
happened — including the read-only calls that don't move money.

The audit log is informational. The agent's signed budget delegation — its
on-chain caveat enforcers — remains the only thing that can stop a spend;
revoking the agent on-chain disables every MCP tool that would settle,
regardless of audit state.

## Manual sanity test

1. Start Claude Desktop or another MCP client with the config above.
2. Call `haven_get_agent` and confirm it returns the expected Haven wallet and
   delegate address.
3. Call `haven_quote_x402` for a paid test URL.
4. Call `haven_pay_x402_quote` with the returned quote.
5. The pay tool performs the merchant retry itself, so a successful call needs
   no follow-up. If the call is declined for budget, raise the agent budget in
   Haven and repeat from step 4 — Haven holds no approval queue, so there is
   nothing to wait for. If the process crashes after payment, a later
   `haven_get_payment_status` call may report
   `nextAction: 'retry_original_x402_request'` — only then call
   `haven_resume_x402_payment` with the preserved resume state or payment id;
   do not call it speculatively.

The legacy MPP demo flow is retired (#1328) — pay through the x402 merchant
flow above instead.

## Non-custodial invariant

Do not run this as a hosted multi-tenant signer. The expected deployment is
`npx @haven_ai/mcp@latest` running beside the agent runtime that owns the credential
file. Revoking the agent on-chain disables spending even if this MCP server is
still running.
