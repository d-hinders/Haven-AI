# @haven_ai/mcp-server

Hosted, **keyless** Haven MCP server. It speaks the MCP Streamable HTTP
transport, authenticates each agent by its API key (identity), and exposes
tools that **construct** and **relay** payments. It never holds a delegate key
and has no signing path — the edge signs.

This is the counterpart to the local `@haven_ai/mcp` package. That one runs on
the agent's machine and signs locally; this one is hosted and keyless. The
split exists for one reason: a hosted server that held the delegate key would
be a custodial agent wallet. See
[`docs/architecture/06-hosted-mcp-connect-flow.md`](../../docs/architecture/06-hosted-mcp-connect-flow.md)
and [`docs/regulatory/casp-risk-guardrails.md`](../../docs/regulatory/casp-risk-guardrails.md)
(Red Line #2).

## Connect-agent role

The Haven dashboard's **Connect your agent** flow points agent runtimes at the
hosted MCP URL and sends the agent API key as a Bearer token. That token is
identity only. The delegate private key stays with the agent runtime, usually
through `@haven_ai/signer` or a runtime-local secret store.

Hosted MCP tools are deliberately split:

- read state: agent info, live allowances, payment status, transactions
- construct: return unsigned direct-payment or x402 funding hashes
- relay: submit `{ payment_id, signature }` after the edge signs funding
- complete paid MCP tools: relay an already signed, merchant-bound `payment_header`
  together with the funding `payment_id` so evidence can be attached

It does not expose local signing tools. Those live in `@haven_ai/signer`
(`haven_sign`, `haven_sign_x402`, `haven_x402_sign_header`,
`haven_sign_sweep_delegate`, `haven_sign_siwx`).

## Custody invariant

> The delegate private key never crosses the wire to this server. Funding relay
> sends only `{ payment_id, signature }`; paid MCP completion may additionally
> send a signed, single-use `payment_header` that is already bound to the
> merchant, amount, and nonce.

The bound `HavenClient` is constructed without a `delegateKey`, so the signing
methods (`pay()`, `sign()`, `authorizeX402()`) are unavailable by construction.
`createHostedHavenClient` throws if a key is ever present.

## Tools

Every hosted result carries `contract_fingerprint` and `server_version` at the
top level of its JSON; a fingerprint that differs from the one in the server's
instructions means the agent's tool list is stale — reconnect. See
[the contract fingerprint and the reconnect rule](../../docs/operations/mcp-runtime-compatibility.md#hosted-tool-lists--the-contract-fingerprint-and-the-reconnect-rule-3816).

| Tool | Maps to | Signs? |
|---|---|---|
| `haven_get_agent` | `GET /machine-payments/agent` | no |
| `haven_get_allowances` | `GET /machine-payments/allowances` | no |
| `haven_pay` | `POST /payments` (returns `payload_hash`) | no — edge signs |
| `haven_submit` | `POST /payments/:id/sign` (relays signature), or (#3329) `POST /task-budgets/:id/submit` with `task_budget_id`, or (#3506) `POST /sub-budgets/:id/submit` with `sub_budget_id` — exactly one id | no |
| `haven_open_task_budget` | `POST /task-budgets` (#3329: reserves a budget for one task; returns the budget to sign) | no — edge signs |
| `haven_close_task_budget` | `POST /task-budgets/:id/close` (#3329: ends one early, releasing whatever of its cap went unspent; returns the close operation to sign) | no — edge signs |
| `haven_quote_x402` | merchant x402 quote probe | no |
| `haven_pay_x402_quote` | `POST /x402` (returns funding `payload_hash` + x402 context); in request mode (#3739) first `GET /x402/by-idempotency-key/{key}` when a key is passed, then one unpaid merchant probe | no — edge signs |
| `haven_pay_mcp_tool` | merchant MCP quote probe + `POST /x402` | no — edge signs |
| `haven_settle_mcp_tool` | `POST /payments/:id/sign`, then merchant MCP endpoint + evidence/reconciliation APIs | no — relays signed artifacts |
| `haven_complete_mcp_tool` | merchant MCP endpoint + evidence/reconciliation APIs | no — relays signed header |
| `haven_discover_tools` | `GET /catalog` (badge fields + `verified` filter, epic #1717) | no |
| `haven_submit_catalog_entry` | `POST /catalog/submit` (queue-only; ownership proof + quote probe required before listing) | no |
| `haven_get_payment_status` | `GET /machine-payments/:id/status` | no |
| `haven_get_resume_state` | `GET /machine-payments/:id/status` as resume state | no |
| `haven_list_receipts` | `GET /machine-payments/receipts` (paged, #3128: `limit` + `cursor`, plus `compact` (#3423) which strips payload echoes client-side → `{ receipts, total, hasMore, nextCursor }`) | no |
| `haven_get_receipt` | `GET /payments/:id/receipt` via `HavenClient.getReceipt` (#3723: the signed bundle — `{ receipt }` only, settled payments only; `haven_verify_receipt` reads it unchanged) | no |
| `haven_sweep_delegate` | gasless stranded-funds sweep prepare/submit | no — relays signed sweep |
| `haven_report_x402_outcome` | `POST /machine-payments/reconciliation-events` (rejected, and call_failed after its settlement evidence) or `POST /machine-payments/evidence` (accepted) | no — records a caller-asserted outcome; contacts no merchant |
| `haven_report_settlement_evidence` | `POST /machine-payments/evidence` (fail-closed on-chain verification of a settlement hash the agent holds: an erc7710 settlement, #2972, or an eip3009 merchant settlement from a plain-HTTP retry, #3475) | no — hands over a hash; contacts no merchant |

The table covers 20 tools. The full hosted list is 29,
pinned in [`src/tools-list.snapshot.json`](src/tools-list.snapshot.json); the
others are `haven_check_funds`, `haven_get_task_budget`,
`haven_prepare_catalog_purchase`, `haven_quote_catalog_purchase`,
`haven_quote_mcp_tool`, `haven_report_delivery_quality`,
`haven_resume_x402_payment`, `haven_send` and `haven_verify_receipt`.

`haven_pay` returns `payment_id`, `payload_hash` and `expires_at` in-budget,
with `next_tool: haven_sign` and `next_arguments: { payment_id }` — the signer
fetches the bytes itself. Since #3495 the result is compact: the typed-data
relay pair comes back only on a re-run with the same `idempotency_key` and
`include_signing_payload: true`. A payment outside the agent's on-chain budget, recipient pin or expiry is declined
during prepare — before any money moves and before there is anything to sign.
Haven holds no approval queue, so nothing is held back for a human to sign off
later.

### x402 paid MCP tool flow

The happy path is three agent-visible tool calls across two MCP namespaces:

```mermaid
sequenceDiagram
    participant Agent
    participant Hosted as "mcp__haven__ (hosted, keyless)"
    participant Signer as "mcp__haven-signer__ (local signer)"
    participant Merchant as "Paid MCP merchant"

    Agent->>Hosted: haven_pay_mcp_tool { merchant_url, tool_name, arguments, max_amount_human? }
    Hosted->>Merchant: unpaid tools/call probe
    Merchant-->>Hosted: 402 payment_required
    Note over Merchant,Hosted: or, since #3118, an isError tool result under HTTP 200 (native MCP profile)
    Hosted-->>Agent: payment_id, payload_hash, expires_at, payment_required, x402.expected, merchant context
    Agent->>Signer: haven_sign_x402 { payment_id }
    Signer-->>Agent: signature, payment_header
    Agent->>Hosted: haven_settle_mcp_tool { payment_id, signature, payment_header, merchant context }
    Hosted->>Hosted: relay funding signature and wait for confirmation
    Hosted->>Merchant: tools/call with signed payment header (PAYMENT-SIGNATURE; X-PAYMENT too only for an x402 v1 payload) and params._meta["x402/payment"]
    Merchant-->>Hosted: tool result
    Hosted->>Hosted: verify the merchant's reported settlement on-chain (fail-closed, #2971)
    Hosted-->>Agent: settled result + evidence/reconciliation status
```

Use these fully-qualified next steps when an agent discovers tools at runtime:

1. `mcp__haven__haven_pay_mcp_tool` returns the live merchant price, the
   unsigned funding `payload_hash`, `expires_at`, `payment_required`,
   `x402.expected`, and merchant context. `expires_at` is the funding/quote
   signing window; if it passes, re-run this same tool with the same
   `idempotency_key`.
2. `mcp__haven-signer__haven_sign_x402` signs the funding hash and builds the
   merchant payment header locally. The delegate key never leaves this
   process.
3. `mcp__haven__haven_settle_mcp_tool` relays the signed funding artifact, waits
   for confirmation, then relays the already-signed merchant header and records
   evidence or reconciliation against the funding payment. Since #2971,
   "settled" means verified: on erc7710 the tool answers `settled: true` only
   after the backend has confirmed the merchant's reported settlement hash
   on-chain, and otherwise returns `DELIVERED_UNSETTLED` or
   `SETTLEMENT_PENDING` with `next_action: check_status_later` — an agent
   holding the merchant's settlement hash can hand it to
   `mcp__haven__haven_report_settlement_evidence` (#2972) for fail-closed
   verification.

The diagram and steps above are the EIP-3009 bridge. On erc7710 (#1456) there
is no funding leg: `haven_pay_mcp_tool` names `haven_sign` with the
`payment_id`, the signer fetches the settlement child delegation by that
`payment_id` and signs it, and
`haven_settle_mcp_tool` takes `{ payment_id, signature }` with no
`payment_header` — Haven assembles the header at settle. On both schemes the
merchant context (`merchant_url`, `tool_name`, `arguments`, `mcp_transport`) is
optional on settle: Haven rehydrates it from the `payment_id` (#1307).

The five-call decomposed path remains available for debugging and advanced
agents:

```text
mcp__haven__haven_pay_mcp_tool
  -> mcp__haven-signer__haven_sign
  -> mcp__haven__haven_submit
  -> mcp__haven-signer__haven_x402_sign_header
  -> mcp__haven__haven_complete_mcp_tool
```

### Reporting a plain-HTTP merchant retry (#2292)

On the plain-HTTP x402 path Haven never sends the merchant the paid request —
the agent retries it with the header the edge signer built. (In request mode,
#3739, `haven_pay_x402_quote` makes one unpaid probe to fetch the challenge; it
never sends a paid request.) That is the keyless design
working, and it means the outcome of that retry has to come back through a
tool: `haven_report_x402_outcome`.

```text
mcp__haven__haven_pay_x402_quote
  -> mcp__haven-signer__haven_sign_x402
  -> (the agent's OWN retry of the merchant)
  -> mcp__haven__haven_report_x402_outcome
       (pass the merchant's raw PAYMENT-RESPONSE header as payment_response on
        the SAME call when it names a transaction — Haven decodes and verifies
        the settlement itself, #3727 — plus payment_header, the header you
        retried with: a reported settlement is recorded only with it, #4061)
  (the SDK's own paid retry reports the merchant settlement itself, #3764;
   haven_report_settlement_evidence only when an outcome answer names it)
```

One 2xx is not an acceptance (#5199). When the merchant answers 200 with a body
that says the payment settled and the call it paid for was not delivered (a
merchant kit proxy's `upstream_failed_after_settlement` and its siblings, each
with `payment.tx_hash`), the outcome is `call_failed`. Pass that body as
`merchant_body`, with `payment_response` or `settlement_tx_hash` and
`payment_header` on the same call. The tool verifies the settlement first and
reports the failed call second, because Haven records it only for a payment
whose settlement it has verified; without verifiable evidence the answer is
the refusal `CALL_FAILED_SETTLEMENT_NOT_VERIFIED`, which says why (no evidence,
not visible on-chain yet, no `payment_header`, or evidence Haven refused, with its reason)
and records nothing. A body that is not such an answer, or that names another
transaction than the evidence, is refused before anything is posted.
The recorded answer names no tool and next action `stop_and_tell_user`: the
money is with the merchant, so there is nothing to sweep, and paying again
would pay twice.

Such an answer is never `accepted` (#5241). An `accepted` report whose
`merchant_body` or `merchant_response` is a settled answer that is not a
delivery (a failed call, `payment_in_flight`, `payment_used_for_other_product`,
or a settled wrapper under an unknown, non-empty `error` with a well-formed
`payment.tx_hash`) is refused before anything is
written, its folded evidence included. A failed call it can hand back is
`ACCEPTED_OUTCOME_IS_CALL_FAILED`: `next_arguments` are the same call with
`outcome: "call_failed"`, the answer as `merchant_body`, the evidence as sent
and `payment_header`, so re-sending them records the failed call. Anything
else is `ACCEPTED_OUTCOME_NOT_A_DELIVERY`, naming `haven_get_payment_status`.
Neither names a payment tool or the sweep. `payment_already_delivered` is
still reported `accepted`.

`outcome: "rejected"` writes the same open
`merchant_retry_rejected_after_payment` reconciliation event the SDK's own
retry path writes, so `haven_get_payment_status` answers
`funded_but_unsettled` / `sweep_stranded_funds` on the **next** call instead
of after the 15-minute merchant-report grace window. `outcome: "accepted"`
writes the merchant-response evidence row, so a delivered purchase stops
reading as undelivered and never enters that window. On the eip3009 funding
leg specifically, an accepted outcome with no settlement recorded yet
(#3475 follow-up) names `haven_report_settlement_evidence` as the next step,
`payment_id` prefilled — supply the settlement transaction there as
`settlement_tx_hash` (the `transaction` field of the merchant's base64
`PAYMENT-RESPONSE`; that tool takes no `payment_response` — fold the raw
header into `haven_report_x402_outcome` instead); calling with no hash is a
well-formed no-op, since the purchase may already be complete.
Either way pass `payment_header` too (#4061): since #3925 an EIP-3009 merchant
settlement is recorded only with the header the agent retried the merchant
with. A report without it answers `SETTLEMENT_PROOF_HEADER_MISSING`, which
names `haven_report_settlement_evidence` again with the hash prefilled. Add
`payment_header` to that call; the hash was not judged.

The report is **evidence, not authority**. Haven does not verify the claim —
verifying it would mean calling the merchant. What bounds it instead: the
funding transaction and resource URL are read from the payment's own record
rather than taken from the caller (so a report cannot be aimed elsewhere, and
cannot confirm an intent), both backend routes resolve the payment scoped to
the calling agent, the intent's status, amount and recipient are untouched,
and the sweep is driven by the delegate's on-chain balance, not by this claim.

The header-builder is intentionally at the edge: the EIP-3009 header is a
delegate-key signature, so it cannot run on the keyless hosted server. Hosted
MCP may relay that already signed, merchant-bound header for paid MCP tool
completion, but it never builds or signs it. The signer validates
`x402.expected.auth`, resource, merchant, amount, asset, network, and `expires_at`
before signing the merchant header; mismatches or expired payment windows fail
before the delegate hot wallet signs anything.

## Run

The package is private (not published to npm), so run it from the workspace
after `npm ci`. Build `@haven_ai/core` first: its package entry points at its
built `dist/`, so on a fresh install the mcp-server build cannot resolve
`@haven_ai/core` until core is built.

```sh
npm run build -w packages/core
npm run build -w packages/mcp-server
PORT=8788 HAVEN_API_URL=https://havenbackend-production-8a00.up.railway.app \
  npm run start -w packages/mcp-server
```

`HAVEN_MCP_PATH` overrides the MCP path (default `/v1`).

Endpoints: `POST /v1` (MCP, requires `Authorization: Bearer sk_agent_*`),
`GET /healthz` (liveness). The server is stateless and multi-tenant — each
request is handled by a fresh server bound to that request's token.
