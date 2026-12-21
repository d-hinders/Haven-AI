# @haven_ai/sdk

TypeScript SDK for [Haven](https://github.com/d-hinders/Haven-AI) — agent wallet infrastructure for the autonomous economy.

Haven lets AI agents request and sign payments within strict, user-approved on-chain guardrails. This SDK makes it straightforward to integrate Haven payment requests into any agent without giving Haven custody of user or agent keys.

## Are you an AI agent whose user has no Haven account yet?

Read **`/for-agents.md`** on the Haven host your user gave you — or
[the copy in this repository](https://github.com/d-hinders/Haven-AI/blob/dev/packages/frontend/public/for-agents.md)
if you do not have that host yet.

Your user creates the account and the passkey: those are theirs, they need a
human, and you should never ask for their password. You can do everything else
— including running the connector command from the setup prompt they paste you,
and managing the account from the shell with `@haven_ai/cli`.

## Install

```bash
npm install @haven_ai/sdk@latest
```

The package has three entries. `@haven_ai/sdk` is the full client. `@haven_ai/sdk/edge`
(#3173) is the ethers-free subset the local signer imports — error classes, the
typed-next-step builder, the x402 message builders, viem-based key helpers, and
(#3283) the signing-surface guard: `assertBoundDirectPaymentUserOp`, the
redemption guard, `deriveDelegateAccountAddress`, `verifySettlementChild` and
(#3281) the funding-leg recipient pin `assertFundingLegPaysDelegate` —
and loads in about a third of the time; use it when you need those helpers
without the HTTP client. A class imported from either entry is the same class.
`@haven_ai/sdk/test-support` (#3283) holds test fixture builders shared by
Haven's own packages; it is not a signing API, nothing at runtime imports it,
and it carries no semver guarantee.

## Quick Start

```typescript
import { HavenClient } from '@haven_ai/sdk'

const haven = new HavenClient({
  apiKey: 'sk_agent_xxx',          // from Haven dashboard
  delegateKey: '0x...',             // agent's delegate EOA private key
  baseUrl: 'http://localhost:3001', // Haven API URL
})

// One-liner payment — handles intent, signing, submission, and confirmation
const result = await haven.pay({
  token: 'USDC',
  amount: '5.00',
  to: '0xabc...',
})

console.log(result.txHash)      // 0x...
console.log(result.explorerUrl) // https://basescan.org/tx/0x... (sepolia.basescan.org on Base Sepolia)
```

## Pay for an x402 resource

Point `haven.fetch` at any HTTP resource gated behind `402 Payment Required` —
the SDK detects the 402, pays through Haven, and retries automatically:

```typescript
import { HavenClient } from '@haven_ai/sdk'

const haven = new HavenClient({
  apiKey: process.env.HAVEN_API_KEY!,       // from Haven dashboard
  delegateKey: process.env.DELEGATE_KEY!,   // agent's delegate private key
  baseUrl: 'https://havenbackend-production-8a00.up.railway.app', // hosted Haven, or your self-hosted URL
})

// haven.fetch handles 402 → pay → retry automatically
const response = await haven.fetch('https://your-x402-endpoint.example/resource')
const data = await response.json()
```

The payment fits within the agent's on-chain budget — anything outside it is
declined before any money moves, never queued for you to approve later — and it
shows up in your Haven dashboard activity feed.

## Supported Networks & Tokens

| Network | CAIP-2 | Tokens |
|---------|--------|--------|
| Base | `eip155:8453` | USDC |
| Base Sepolia (dev/QA) | `eip155:84532` | USDC |

## Credential Lifecycle

- The Haven API key identifies the agent. It is not payment authority.
- The delegate key signs payment payloads locally. Haven's backend never receives it.
- The agent's on-chain budget delegation enforces the agent budget: budget, recipient and expiry are checked by audited caveat enforcers at redemption, not by an off-chain rules engine.
- `getAllowances()` / `get_allowances` is the right path for budget, remaining amount, reset period, or "what can I spend?" questions.
- `checkFunds()` / `haven_check_funds` answers the different question of whether the account actually holds funds behind the budget — as a sufficiency signal (`covered` true/false/null), never as a balance.
- If an API key is exposed or lost, rotate it from the Haven agent detail page. The new key is shown once and the old key stops working.
- If a delegate key is exposed or lost, a delegation-rail agent is **re-keyed** rather than replaced — same agent, new signing key, budget remainder carried. See [Replacing an agent's signing key](../../docs/product/agent-key-rotation.md).

## Step-by-Step API

Discovery and listing: `discoverTools({ verified?: 'any' | 'verified' | 'operator' })` returns the merged
catalog from three sources, each entry with `source`, `domainVerified` and `verifiedPayable`:
operator-curated rows (`source: 'operator'`), self-submitted directory entries (`'ingestion'`, epic
#1717), and rows the x402 Bazaar discovery cron wrote (`'bazaar'`, #4245; seller-asserted name and
description, only where a deployment enables discovery). `verified: 'verified'` (#2978) filters on the
badge, not the source: it returns any entry, from any source, whose endpoint Haven watched answer a
live quote probe (`verifiedPayable === true`); `domainVerified` stays true only for directory entries,
which also proved domain ownership. `verified: 'operator'` filters on provenance alone and returns
operator-curated rows only. `submitCatalogEntry(resourceUrl)`
submits a merchant endpoint to the Verified Payable Directory (queue-only; the seller still must prove
domain ownership before listing),
and `getCatalogSubmissionStatus(id)` returns coarse status plus the ownership-proof instructions while
the submission can still prove ownership.

For agents that need control over each step (e.g., external signing):

```typescript
// Step 1: Create a payment intent
const intent = await haven.createIntent({
  token: 'USDC',
  amount: '5.00',
  to: '0xabc...',
})

// Step 2: Sign externally. On the delegation rail (the only rail that pays)
// the account validates the EIP-712 typed data in intent.signData.typed_data,
// never the bare hash — a signature over signData.hash is rejected on-chain
// (AA24). Sign that typed data with your delegate key (viem signTypedData),
// after checking it with assertUserOpTypedDataBinding(typed_data, hash) AND
// assertBoundDirectPaymentUserOp(typed_data, yourDelegateAddress) — the
// first proves the typed data matches the hash, the second that it is your
// own account redeeming your budget delegation, not a self-call (#3283).
// There is no public HavenClient method for this step yet; pay() does both
// for you. HavenClient.sign(hash) and signUserOpTypedDataForDelegation are
// verbatim primitives: they check nothing.
const signature = await signTypedDataWithYourDelegateKey(intent.signData.typed_data)

// Step 3: Submit the signature
await haven.submitSignature(intent.paymentId, signature)

// Step 4: Wait for on-chain confirmation
const result = await haven.waitForConfirmation(intent.paymentId)
```

## x402 Protocol Support

Production merchant acceptance, facilitator, settlement, fiat, or acquiring functionality needs separate product and legal review under the repo's [CASP / MiCA guardrails](../../docs/regulatory/casp-risk-guardrails.md). The hosted x402 endpoint is an internal technical demo, not a merchant settlement product.

The SDK supports [x402](https://x402.org) client flows. When an API returns HTTP 402, the SDK evaluates the challenge against the agent's on-chain budget, uses the configured delegate key for the required signature, and retries automatically:

```typescript
// Automatic — fetch() intercepts 402, pays, and retries.
// Use a stable idempotencyKey so one user intent stays one Haven payment.
const response = await haven.fetch(
  'https://paid-api.example.com/data',
  undefined,
  { idempotencyKey: 'paid-api-data-2026-05-22' },
)
const data = await response.json()

// Manual — parse and authorize the 402 yourself
import { parsePaymentRequiredResponse } from '@haven_ai/sdk'

const apiResponse = await fetch('https://paid-api.example.com/data')
if (apiResponse.status === 402) {
  const paymentRequired = await parsePaymentRequiredResponse(apiResponse)
  const receipt = await haven.authorizeX402(paymentRequired, {
    idempotencyKey: 'paid-api-data-2026-05-22',
  })
  // Retry with x402RetryHeadersFor(receipt.paymentHeader): PAYMENT-SIGNATURE
  // alone for an x402 v2 payload, 'X-PAYMENT' too only for a v1 one (#4754).
  console.log(receipt.explorerUrl)
}
```

**MCP merchants, both dialects (#3118).** A merchant may serve x402 over MCP
in Haven's HTTP layering (HTTP 402 with the `PAYMENT-REQUIRED` header or JSON
body, payment in `PAYMENT-SIGNATURE` / `X-PAYMENT`, settlement in
`PAYMENT-RESPONSE`) or in the official x402 MCP transport profile (a tool
result with `isError: true` and the `PaymentRequired` as `structuredContent`,
payment in `params._meta["x402/payment"]`, settlement in
`result._meta["x402/payment-response"]`). `fetch()`, `quoteX402()`,
`quoteMcpX402()` and `completeX402MerchantCall()` handle both: a payment-
required tool result quotes like a 402, the paid retry carries the header and
— for a `tools/call` body — the `_meta` object, and settlement is read from the
header first, the `_meta` second. An in-band refusal (an `isError` challenge on
the paid retry, or `success: false`) is a rejection even under HTTP 200. An
ordinary tool error, or a successful result that merely resembles a challenge,
is never paid for. The tool-result challenge is read only from a response
declaring `application/json` or `text/event-stream`; any other content type is
passed through untouched rather than buffered.

### Idempotency: what the key guarantees, and what it costs

**Omit `idempotencyKey` and the SDK synthesises one** from the merchant's
resource URL and description, the payee, asset, amount, network, and a
**5-minute time bucket**. Every one of those inputs except the bucket
describes *the product*, so the guarantee is:

> Repeated calls for the same product, at the same price, within the same
> 5-minute bucket are **one payment**.

That is what makes a retried HTTP request safe by default — a dropped
connection or a re-run tool call cannot pay twice.

**The cost is the flip side of the same rule.** The SDK cannot tell a retry
from a *deliberate* second purchase of the same item: both re-fetch the 402
and produce identical key material. So a genuine second purchase inside the
window collapses onto the first payment. When that happens the SDK does not
hand you a fresh authorization — the funds are already spent, and any
authorization it minted would be unfundable. It throws
`X402AlreadySettledError`, carrying the original receipt:

```typescript
import { X402AlreadySettledError } from '@haven_ai/sdk'

try {
  await haven.fetch('https://paid-api.example.com/data')
} catch (err) {
  if (err instanceof X402AlreadySettledError) {
    // The FIRST payment's receipt — real, settled funds.
    console.log(err.receipt.paymentId, err.receipt.txHash)
    // 'settled'      — the delegate was checked on-chain and cannot fund again.
    // 'unverifiable' — no chainRpcs entry for the chain, so it was not checked.
    console.log(err.basis)
  }
}
```

**To buy the same item twice, pass distinct keys** — that is the supported
way to say "this is a new purchase, not a retry":

```typescript
await haven.fetch(url, init, { idempotencyKey: `vpn-renewal:${orderId}` })
```

Configure `chainRpcs` for your chain. Without it the SDK cannot check the
delegate's balance, so an accidental key collision refuses on the weaker
`unverifiable` basis rather than risk issuing an authorization it cannot vouch
for.

**Resuming is not affected by that.** When you are following the documented
resume flow — re-calling after a funding leg confirms, or calling
`resumeAuthorizedX402({ paymentId })` — you named the payment, so an
unverifiable balance lets the resume proceed as before. Only a balance
verified *absent* refuses there. The stricter default applies solely to the
case where two purchases collided on a key you did not choose.

This applies to the **EIP-3009 funding-leg** scheme, which routes money
through the delegate EOA. **erc7710 direct settlement is unaffected**: it has
no funding leg and no delegate balance to exhaust. On erc7710, a key whose
payment to the same merchant for the same resource already settled makes
`prepareX402Erc7710()` throw `X402Erc7710AlreadySettledError` (`paymentId`,
`txHash`) instead of minting a settlement child. A key already used for a
payment to a different payee or resource is refused with a 409
`HavenApiError`; amount and MCP tool call are not compared (#3417).

For agents that need to inspect the price before paying, use the quote-first
path. `quoteX402()` probes the merchant and parses the HTTP 402 response, but it
does not create a Haven payment, signature, or on-chain transaction.

```typescript
const quote = await haven.quoteX402(
  'https://paid-api.example.com/data',
  undefined,
  { idempotencyKey: 'paid-api-data-2026-05-22' },
)

if (Number(quote.amount) > 0.05) {
  throw new Error(`Price ${quote.amount} ${quote.token} is above the user cap`)
}

const response = await haven.payX402Quote(quote)
const data = await response.json()
```

Merchant-verified x402 retries use the x402 `exact` scheme on Base USDC (`base` / `eip155:8453`, or Base Sepolia `eip155:84532`): the EIP-3009 `authorization` payload on the bridge, or a delegation when the merchant's entry carries `extra.assetTransferMethod: 'erc7710'`. `haven.fetch()` sends an x402 v2 payment under `PAYMENT-SIGNATURE` (the v2 name) **alone**, on either scheme, and a v1 payment under both `PAYMENT-SIGNATURE` and `X-PAYMENT` (#4754). A v2 header echoes the merchant's own `extensions` (#2361), and on erc7710 it carries a whole delegation chain, so a duplicated one overflows the merchant's header limit and the request is refused with HTTP 431 — on EIP-3009 after the funding leg has already moved money. If you build the retry yourself, follow the same rule: `x402RetryHeadersFor(paymentHeader)` returns exactly those headers (#3727). Haven's older tx-hash proof helper remains exported for Haven-native integrations; it is a different payload that happens to have shared the v2 name, and it is not what `haven.fetch()` sends.

For standard x402, the `x402-wallet` identity is the agent delegate wallet, because that is the wallet that signs and settles the merchant payment. Integrations that scope access by Haven wallet address should use a Haven-native flow instead of standard merchant x402.

## AI Agent Integration

### Pre-built Tool Definitions

The SDK ships with ready-made tool schemas for Claude and OpenAI:

```typescript
import { HavenClient, havenTools } from '@haven_ai/sdk'
import Anthropic from '@anthropic-ai/sdk'

const haven = new HavenClient({ apiKey, delegateKey })
const anthropic = new Anthropic()

const response = await anthropic.messages.create({
  model: 'claude-opus-4-7',
  tools: havenTools.claude(),  // or havenTools.openai() for OpenAI
  messages: [{ role: 'user', content: 'Pay 5 USDC to 0xabc for API access' }],
})

// Handle tool calls
for (const block of response.content) {
  if (block.type === 'tool_use') {
    const result = await haven.executeTool(block.name, block.input)
    // send result back to the model
  }
}
```

### Available Tools

| Tool | Description |
|------|-------------|
| `make_payment` | Request and sign a payment from the user-controlled account within its on-chain budget |
| `get_payment_status` | Check the status of a payment intent |
| `get_allowances` | Read configured and on-chain budget state, including spent and remaining budget |
| `authorize_x402_payment` | Authorize a policy-limited x402 payment and return a payment header for an HTTP 402 resource |
| `resume_x402_payment` | Resume an authorized x402 payment and return a merchant payment header without creating a duplicate payment |
| `haven_sweep_delegate` | Sweep stranded USDC and ETH from the delegate wallet back to the agent's Haven account. Needs `delegateKey` and a `chainRpcs` entry for the agent's chain |

Use `get_allowances` for allowance, budget, spend-limit, remaining amount, reset-period, or "what can I spend?" questions. Payment tools still require the agent-held delegate key and the on-chain budget delegation; the Haven API key identifies the agent but does not authorize spending by itself.

## Configuration

```typescript
const haven = new HavenClient({
  apiKey: 'sk_agent_xxx',          // required — Haven agent API key
  delegateKey: '0x...',             // optional — enables .pay() and .sign()
  baseUrl: 'http://localhost:3001', // default
  x402Wallet: '0x...',              // optional fallback when no delegate key is configured
  requestTimeout: 30000,           // per-request timeout (ms)
  confirmationTimeout: 90000,      // polling timeout (ms)
  pollingInterval: 3000,           // polling interval (ms)
})
```

## OpenAPI

The backend serves an OpenAPI 3.1 contract at:

- Production: `https://havenbackend-production-8a00.up.railway.app/openapi.json`
- Local development: `http://localhost:3001/openapi.json`

The spec covers the agent-facing payment surface: agents, direct payments,
payment status, x402 authorization, resume-state rehydration, machine-payment
receipts, and transactions. `POST /machine-payments/authorize` (the legacy
internal MPP demo challenge flow) is retired — it now refuses unconditionally
with HTTP 410; use the x402 flow for agent-to-merchant payments. Its security
scheme is deliberate: the Haven API key identifies the agent, but payment
authority still requires an agent-held delegate signature and an on-chain
budget delegation.

## Agent payment state machine

Every payment state returned by Haven includes:

- `phase`: where the Haven-side payment currently is.
- `nextAction`: the stable action an agent should take next.
- `rail`: which payment rail produced the state. Categorical values (`direct`, `x402`, `mpp`) appear on resume-state discriminators; granular values (`mpp_demo`, `mpp_crypto`, `stripe_deposit`, `spt`) appear on response bodies. The `mpp` resume-state shape is a historical read only — the SDK no longer exposes a client method that acts on it (`mpp_demo` is retired, #1328).
- `message`: human-readable guidance for the same state.

The enum values and JSON Schema fragments are exported from `@haven_ai/sdk`:

```typescript
import {
  AgentPaymentNextAction,
  AgentPaymentNextActionSchema,
  AgentPaymentFailureCode,
  AgentPaymentFailureCodeSchema,
  AgentPaymentPhase,
  AgentPaymentPhaseSchema,
  AgentPaymentRail,
  AgentPaymentRailSchema,
} from '@haven_ai/sdk'
```

### Flow diagram

```text
                                ┌─────────────────────────┐
                                │ agent_signature_required│
                                └──────────┬──────────────┘
                                           │  sign_and_submit_payment
                                           ▼
                                ┌─────────────────────────┐
                                │ payment_submitted       │
                                └──────────┬──────────────┘
                                           │  check_status_later
                                           ▼
                                ┌─────────────────────────┐
                                │ payment_confirmed (✔)   │
                                └─────────────────────────┘

  (EIP-3009 bridge only. `funding_sent` is Haven's funding leg confirming —
   value left the treasury and sits on the delegate EOA. `executed` is the
   agent's own merchant retry succeeding; Haven has no phase for the merchant
   leg itself. See the `retry_original_x402_request` row below.)
                                ┌───────────────────────┐
                                │ funding_sent          │
                                └──────────┬────────────┘
                                                     │ retry_original_x402_request (x402, after the
                                                     │   merchant-report grace window — #2145)
                                                     │ none (direct / erc7710)
                                                     ▼
                                          ┌───────────────────────┐
                                          │ executed (✔)          │
                                          └───────────────────────┘

Terminal from any non-confirmed phase:
   rejected → stop_and_tell_user
   failed   → stop_and_tell_user
   expired  → request_again_if_user_still_wants_it

x402 tool-window failures:
   expired funding/quote window → PAYMENT_WINDOW_EXPIRED → re-quote with same idempotency_key
   merchant rejection after funding → MERCHANT_REJECTED_AFTER_FUNDING → haven_sweep_delegate (eip3009 only; erc7710: nothing to sweep, follow the message)
   merchant timeout after funding → MERCHANT_UNRESPONSIVE_AFTER_FUNDING → check_status_later; eip3009: retry once, then haven_sweep_delegate; erc7710: no retry, check status after the window, re-quote only if unsettled
   funding confirmation unreadable (eip3009, hosted) → FUNDING_CONFIRMATION_UNKNOWN → check_status_later; merchant not called; once funding shows confirmed, complete ONCE (#4470)
   funding transaction reverted (eip3009, hosted) → FUNDING_REVERTED → stop_and_tell_user; nothing reached the delegate (#4470)
   no answer to a submit (hosted haven_submit, and haven_settle_mcp_tool's erc7710 settle) → NO_ANSWER_OUTCOME_UNKNOWN → check_status_later; never re-submit, never a new payment (#4470)
```

### `phase` reference

| `phase` | Meaning | Terminal? |
|---------|---------|-----------|
| `agent_signature_required` | Haven prepared a payment intent; the agent must sign and submit. | no |
| `payment_submitted` | Haven received the signed payment; the agent should poll for confirmation. | no |
| `payment_confirmed` | Direct payment is confirmed on chain. | yes |
| `user_approval_required` | **No live rail produces it.** Described the retired Safe rail's approval queue; kept in the exported enum for wire compatibility only. A payment outside the budget is now declined outright — see [Payments outside the agent's budget](#payments-outside-the-agents-budget). | n/a |
| `user_execution_required` | **No live rail produces it.** Same retirement as above. | n/a |
| `waiting_for_additional_approvals` | **No live rail produces it.** Same retirement as above. | n/a |
| `funding_sent` | Haven funding leg landed; the agent can continue the merchant/protocol leg. Only the EIP-3009 bridge has a funding leg; erc7710 direct settlement has none. | no |
| `rejected` | The payment was rejected and cannot proceed. | yes |
| `expired` | Payment expired before completion. | yes |
| `failed` | Haven could not complete the payment. | yes |
| `insufficient_funds` | Carried by the `delegation_budget_exceeded` refusal — `403` at prepare, or `502` when the budget ran out by the time the payment was signed — with `nextAction: fund_account_or_raise_allowance`. The budget must be raised, or the period reset, before a new payment can succeed. | yes |
| `funded_but_unsettled` | The EIP-3009 bridge's funding leg confirmed, but the merchant leg has not settled: either the merchant rejected the retry (`nextAction: sweep_stranded_funds`) or no merchant response was ever recorded (`nextAction: retry_original_x402_request`). Follow `nextAction`. | no |
| `delivered_unverified` | **#3420: terminal.** The merchant delivered, but the settlement window and the sweep's last attribution chance have both passed with no verified on-chain evidence. Polling cannot change this; the only remedy is reporting a real settlement hash (`haven_report_settlement_evidence`). | yes |

The merchant settlement leg of x402 (and the MPP retry) is the agent's own request to the merchant — it does not have a Haven `phase`. The payment is `funding_sent` until the agent retries with the payment header (`PAYMENT-SIGNATURE`, plus `X-PAYMENT` only for an x402 v1 payload) (x402) or the MPP proof header; from Haven's perspective the payment becomes `executed` only after the agent successfully resumes.

### `nextAction` reference

| `nextAction` | What the agent should do |
|--------------|--------------------------|
| `sign_and_submit_payment` | Sign with the delegate key and submit the payment to Haven. |
| `check_status_later` | Poll `getPaymentStatus(payment_id)` later. |
| `none` | Stop polling; no more action is needed for this payment id. |
| `awaiting_settlement_evidence` | #2970/#3420: the erc7710 settlement window passed with no verified evidence. Poll `getPaymentStatus(payment_id)` once more shortly after the payment's expiry; if it still shows nothing (or already answers the terminal `delivered_unverified` phase), tell the user the goods were delivered but unverified. |
| `wait_for_user_approval` | **No longer produced — nothing maps to it.** Retired with the Safe rail's approval queue; kept in the exported enum for wire compatibility. The SDK's own status mapping now answers `stop_and_tell_user` for the statuses that used to yield this. |
| `wait_for_user_to_complete_payment` | **No longer produced — nothing maps to it.** Same retirement as above. |
| `retry_original_x402_request` | Haven's funding leg confirmed but no merchant response was ever recorded — most often because the process crashed between the funding confirmation and the merchant retry (a 15-minute grace window applies before this fires; a client-reported merchant rejection instead yields `sweep_stranded_funds`). Call `resumeX402Payment()` with the preserved `resumeState`, or rehydrate it first with `getResumeState(payment_id)`. Do not start a new payment for the same purchase. |
| `stop_and_tell_user` | Stop retrying and tell the user what happened — the payment failed, was rejected, or (#3420) was delivered but its settlement can no longer be verified. |
| `request_again_if_user_still_wants_it` | The request expired; ask again only if the user still wants the payment. |
| `retry_with_explicit_context` | #1307: retry the same tool call, passing `merchant_url`, `tool_name`, `arguments` and `mcp_transport` explicitly — the server had no stored context to rehydrate for this payment id. |
| `fund_account_or_raise_allowance` | Stop and tell the user the agent's budget must be raised (or its period reset) before a new payment can succeed; it rides on the `delegation_budget_exceeded` refusal. An approval will not fix it. |
| `payment_window_expired` | The x402 funding/quote window expired. Re-quote the same paid MCP tool call with the same `idempotency_key`, then sign the fresh `payload_hash`. |
| `sweep_stranded_funds` | A funding leg succeeded but the merchant/protocol leg did not settle. Stop retrying and use `haven_sweep_delegate` to recover stranded delegate funds. |

### Machine-readable recovery codes

Hosted MCP and signer tools also return stable `code` values on recoverable x402 failures:

| `code` | Meaning | Agent recovery |
|--------|---------|----------------|
| `PRICE_EXCEEDS_MAX` | The merchant-authoritative x402 price is above the caller's spending cap. No funding transfer was created. | Tell the user the live price exceeded the cap and retry only after they confirm a higher one. Payloads carry `next_action: stop_and_tell_user` and `retry_with_new_quote: true` — the latter means any retry needs a fresh quote, not that one should be attempted unattended. |
| `AMBIGUOUS_MAX_AMOUNT` | Both `max_amount` (atomic units) and `max_amount_human` (whole tokens) were sent for one purchase. Nothing was contacted and nothing was spent. | Re-send with exactly one — `max_amount_human` for a cap the user stated in tokens, `max_amount` for an exact atomic figure. |
| `MAX_AMOUNT_UNCONVERTIBLE` | `max_amount_human` could not be converted against this quote's asset — its decimals are unknown to Haven, or the cap has more decimal places than the asset supports. Nothing was spent. | Round the cap to the asset's decimals, or re-send it as an exact atomic `max_amount`. |
| `MERCHANT_NOT_READY` | The merchant answered the quote probe — the MCP `tools/call` probe or the plain-HTTP quote (`haven_quote_x402`) — with its own `503 { error: 'merchant_not_ready', reason_code, retry_after_s }` instead of a 402: it cannot settle right now (e.g. its settlement wallet is out of gas, or its upstream refuses its key). No payment was created. | Tell the user and retry later (`retry_after_s` in the message when given); do not treat it as a wrong endpoint. An out-of-gas refusal (`reason_code: settlement_wallet_out_of_gas`) needs the merchant's operator to top up its settlement wallet first; retrying before then is refused again. Payloads carry `next_action: stop_and_tell_user` and `retry_with_new_quote: true`. |
| `MERCHANT_CHECK_REFUSED` | A merchant kit proxy refused the unpaid request because the product's own pre-payment check did not say sell: `400 { error: 'sell_check_refused', code }` instead of a 402 (#5198). That call created no payment and funded nothing. | Tell the user which code the merchant gave. `not_found` (the target does not exist) and `not_allowed` (the target may not buy this product) are final for this target; `unavailable` means the merchant's check did not answer, so try again later (`retry_with_new_quote: true`). |
| `PAYMENT_WINDOW_EXPIRED` | The funding/quote window closed before `haven_x402_sign_header`, `haven_submit`, or `haven_complete_mcp_tool` could finish. | Re-run `haven_pay_mcp_tool` with the same `idempotency_key`, then sign and complete the fresh quote. Payloads include `retry_with_new_quote: true`. |
| `MERCHANT_REJECTED_AFTER_FUNDING` | The merchant rejected the paid retry. On eip3009 Haven's funding leg had succeeded; on erc7710 there is no funding leg (#2983). | eip3009: stop retrying the merchant and call `haven_sweep_delegate` so the user can recover stranded delegate USDC. erc7710: nothing to sweep — follow the message (re-quote later if the merchant declined to settle; otherwise check `haven_get_payment_status` after the payment window before re-quoting). |
| `MERCHANT_UNRESPONSIVE_AFTER_FUNDING` | The merchant did not answer the paid retry before the timeout — NOT proof of rejection, the merchant may still settle late. On eip3009 Haven's funding leg had succeeded; on erc7710 there is no funding leg (#3000). | eip3009: check `haven_get_payment_status`, retry `haven_complete_mcp_tool` once, and only then call `haven_sweep_delegate` if no settlement appears. erc7710: nothing to sweep and `haven_complete_mcp_tool` has no erc7710 branch — do not retry it; check `haven_get_payment_status` after the payment window and re-quote only if it shows no settlement. |

## Payments outside the agent's budget

Haven's policy is the agent's on-chain budget delegation — a period budget, an
optional recipient pin, and an expiry, each enforced by an audited caveat
enforcer at redemption. There is no off-chain rules engine and **no approval
queue**: the queue-and-approve path belonged to the retired Safe rail, which now
answers HTTP 410 at every agent-payment entry point.

If an agent requests a payment outside that policy, Haven **declines it before
any money moves** — during prepare, before any payment intent is created and
before the agent is asked to sign. The one row written is the refusal itself,
in the `payment_refusals` ledger (#2945, migration 086; written through the
`refuse()` choke point since #3053). `POST /payments` answers `403` when no active delegation
authorizes that token and recipient, `403 delegation_budget_exceeded` when the
remaining period budget cannot cover the amount (#3503; the x402 authorize path
answers the same), and `502` when the on-chain caveat check rejects a
redemption anyway (a recipient outside a pin or an expired grant already gets
the first `403`, since no active delegation matches). In every case the SDK raises `HavenApiError` and no
`payment_id` exists to poll.

Surface that to the user as a decline, not a wait: **nothing will arrive later.**
The fix is for the wallet owner to grant or raise the budget in Haven, after
which the agent can request the payment again. Do not retry in a loop, and do
not poll `getPaymentStatus()` hoping for an approval.

### Resuming an x402 payment

Resume was triggered by *funding confirmation*, not by an approval, and applied
only to the EIP-3009 bridge — erc7710 direct settlement has no funding leg and
nothing to resume.

> **Resume is reachable again (#2145).** If the agent process crashes after
> Haven's funding leg confirms but before the merchant retry is recorded, a
> later `getPaymentStatus(payment_id)` reports
> `nextAction: 'retry_original_x402_request'` — Haven's funding confirmed but
> the merchant has likely not been paid. Gate on that structured field, not on
> message prose: call `resumeX402Payment()` with the preserved `resumeState`, or
> rehydrate it first via `getResumeState(payment_id)`. Any other `nextAction`
> means the payment is not ready to resume — do not call it speculatively.
>
> Meanwhile: the `payX402*` helpers perform the merchant retry themselves, so
> the ordinary in-flight path never needs resume. Only reach for
> `resumeX402Payment()` after seeing the trigger on a later status check —
> never speculatively, and never as a substitute for a fresh payment.

When the agent used `quoteX402()` / `payX402Quote()`, the thrown
`HavenPaymentStateError` includes a serializable `resumeState`. Persist it with
the MCP session details and pass it back to `resumeX402Payment()`.

If the agent process restarts and only kept the `payment_id`, call
`getResumeState(payment_id)` to rehydrate the stored x402/MPP context from
Haven, then pass that state to the matching resume helper. For POST-based
merchant or MCP calls, rebuild the live request details before retrying; Haven
stores payment context, not the agent's local request stream.

```typescript
let resumeState
try {
  await haven.payX402Quote(quote)
} catch (err) {
  if (err instanceof HavenPaymentStateError && err.resumeState) {
    resumeState = err.resumeState
    console.log(err.paymentId, err.phase, err.nextAction)
    console.log('Funding has not confirmed yet. Save resumeState and poll.')
  }
}

const status = await haven.getPaymentStatus('payment-id')
if (status.nextAction === AgentPaymentNextAction.RetryOriginalX402Request) {
  resumeState ??= await haven.getResumeState(status.paymentId)
  const response = await haven.resumeX402Payment(resumeState)
  const data = await response.json()
}
```

Think of bridged x402 as two separate legs:

- Haven funding leg: the account funds the agent delegate wallet by redeeming
  the budget delegation. Status fields such as `phase`, `nextAction`, and
  `txHash` describe this leg. It is automatic and bounded by the budget — no
  human step.
- Merchant x402 leg: after the funding leg is complete, the agent resumes the
  same payment id and retries the original merchant request with the payment
  header, under exactly the names `x402RetryHeadersFor(paymentHeader)` returns
  (`PAYMENT-SIGNATURE`; `X-PAYMENT` too only for an x402 v1 payload).
  Do not treat a new 402 probe or a new MCP session as a resume.

For manual HTTP stacks, use `resumeAuthorizedX402()` to get the merchant header
without retrying the request for you:

```typescript
import { x402RetryHeadersFor } from '@haven_ai/sdk'

const receipt = await haven.resumeAuthorizedX402({
  paymentId: status.paymentId,
  paymentRequired,
  idempotencyKey: 'paid-api-data-2026-05-22',
})

await fetch('https://paid-api.example.com/data', {
  // PAYMENT-SIGNATURE alone for an x402 v2 payload; X-PAYMENT too only for a
  // v1 one. Never hand-write both: a v2 header echoes the merchant's
  // extensions, and a doubled one was refused with HTTP 431 after funding.
  headers: x402RetryHeadersFor(receipt.paymentHeader!),
})
```

**When YOU make the retry, report the outcome (#2292).** `haven.fetch()` and
the `payX402*` helpers call the merchant themselves and write the evidence or
reconciliation record from what they observed. `resumeAuthorizedX402()` and the
raw MCP/SSE flow below deliberately do not — you hold the header and make the
call — so Haven cannot learn what happened unless you tell it:

```typescript
const response = await fetch('https://paid-api.example.com/data', {
  headers: x402RetryHeadersFor(receipt.paymentHeader!), // see the note above
})
const merchantBody = await response.text()

await haven.reportX402MerchantOutcome({
  paymentId: status.paymentId,
  outcome: response.ok ? 'accepted' : 'rejected',
  merchantStatus: response.status,
  // On a rejection, pass the merchant's body: its `error` reason is recorded
  // as `merchant_reported_error` (merchant-claimed, never verified by Haven).
  ...(response.ok ? {} : { merchantBody }),
})
```

There is a third outcome, `call_failed`, for one answer the status alone cannot
decide: a `200` whose body says the payment settled and the call it paid for
was not delivered (a merchant kit proxy's `upstream_failed_after_settlement`
and its siblings). Classify the answer FIRST, before the `accepted` report in
the snippet above: once a merchant response is recorded for a payment, Haven
refuses `call_failed` for it. Then report the settlement hash, and then the
outcome with the merchant's body:

```ts
import { merchantCallFailedAfterSettlementFor } from '@haven_ai/sdk'

const failed = merchantCallFailedAfterSettlementFor(response.status, merchantBody)
if (failed) {
  // Haven verifies the settlement on-chain; the header is its proof. Never
  // report the payment's OWN transaction this way: that post records a
  // merchant response, and Haven then refuses `call_failed` for good.
  // A payment with no transaction yet (a pending erc7710 payment) is not
  // reported either: the post would confirm it and record a response.
  if (status.txHash && failed.settlementTxHash !== status.txHash.toLowerCase()) {
    await haven.reportSettlementEvidence(status.paymentId, failed.settlementTxHash, {
      paymentHeader: receipt.paymentHeader!,
    })
  }
  await haven.reportX402MerchantOutcome({
    paymentId: status.paymentId,
    outcome: 'call_failed',
    merchantStatus: response.status,
    merchantBody,
  })
}
```

Haven records it only for a payment whose settlement it has verified, and
answers 409 `merchant_settlement_not_verified` otherwise. The payment then
shows as needing attention, the money being with the merchant, and
`getPaymentStatus()` answers `nextAction: stop_and_tell_user`: there is nothing
to sweep, and paying again would pay twice. `HavenClient.fetch()` and
`payX402Quote()` do this themselves for a request they pay, and it can add up
to about 7 seconds to such a request while Haven is asked again for a
settlement it cannot see yet. When Haven still does not record the event they
write nothing in its place. The payment then reads as confirmed, with no
`delivered`. Haven's backend has a settlement check on a two-minute tick that
records such a settlement, and once it has, the payment stays that way. If no
settlement is recorded after fifteen minutes the status reads
`funded_but_unsettled` with `retry_original_x402_request`. A resume then cannot
pay twice. With the delegate's funds gone the SDK refuses before contacting the
merchant (`X402AlreadySettledError`). Otherwise it re-signs the same nonce,
which a merchant kit proxy refuses with 402 `payment_mismatch`, and the SDK
records that as a rejected retry.

**What `accepted` may not carry (#5241).** `reportX402MerchantOutcome` refuses
outcome `accepted` when `merchantBody` or `merchantResponse` (each read by
itself) is a merchant kit answer about a settled payment that is not a
delivery: one of the eight failed-call answers with a well-formed
`payment.tx_hash`, `payment_in_flight`, `payment_used_for_other_product`, or a
settled wrapper in the kit's shape under an `error` this SDK does not know (a
non-empty `error` and a well-formed `payment.tx_hash`). It throws
`HavenApiError` 400, before any request, with body
`{ error_code: 'merchant_answer_not_a_delivery', merchant_answer, call_failed }`;
when `call_failed` is `true`, report the same answer as outcome `call_failed`
as above. The classification needs no settlement hash, so a hash that differs
from the answer's does not let it through. `payment_already_delivered`, a
known code with no well-formed `payment.tx_hash`, any other status and any
other body are reported as before. The predicate is exported as
`merchantAnswerNotADeliveryFor(status, body)`, and Haven's evidence route
refuses such a `merchantResponse` too (400, same `error_code`).

**The SDK retries such a call itself (#5199).** When `HavenClient.fetch()` or
`payX402Quote()` gets that answer and it carries a `sign_in_with_x` challenge,
the SDK presents the same payment again, in the same call: the same request,
the same payment header, plus a `SIGN-IN-WITH-X` proof it signs with the
delegate key. A merchant kit proxy then serves the call once more without a
second charge. The limits are the SDK's own: at most two retries, whatever the
answer says; a proof only for the https URL it just paid; only for the payment
that answer names; and only once Haven has recorded the failed call, which it
does only for a payment whose settlement it has verified. It never creates a
second payment. You get the delivered answer when a retry delivers. Otherwise
you get the FIRST answer, the `200` that said the call failed, which
`merchantCallFailedAfterSettlementFor` classifies: the answer of a retry that
did not deliver is never returned, so a non-2xx can never come back from a
request that was paid. `retrySettledCall` is exported for a caller that sends
its own paid request and holds the key.

The sign-in it signs has the shape a merchant kit proxy's challenge has, and
nothing more. The challenge may carry six fields (`domain`, `uri`, `version`,
`nonce`, `issuedAt`, `expirationTime`) and its chain; anything more is
refused. The `domain` must be exactly the host of the URL just paid and the
`uri` exactly its origin and path. The nonce must be 16 to 64 lower-case hex
digits, and the two times plain UTC timestamps. So what the merchant still
chooses in the signed message is the nonce's hex digits and the digits of the
two timestamps: no letters beyond a to f, and no words.

It does not retry a payment whose settle outcome was unknown (a `503`). It
does not go looking for failed calls later. A second call with the same
idempotency key presents the cached payment again, and is treated like the
first: up to two more retries. The signature is a sign-in message and moves no
money.

A `rejected` report writes the same open `merchant_retry_rejected_after_payment`
reconciliation event the built-in retry writes, so the next
`getPaymentStatus()` answers `phase: funded_but_unsettled` /
`nextAction: sweep_stranded_funds` instead of reading as complete for the
fifteen-minute merchant-report grace window. An `accepted` report records the
merchant response so a delivered payment never enters that window at all.

It is evidence, not authority. The funding transaction hash and resource URL are
read from the payment's own record rather than taken from you — they are not
parameters — the call is scoped to your own agent's payments, and it changes no
amount, recipient or status. `outcome` must agree with `merchantStatus`
(`accepted` only for a 2xx), and an acceptance is terminal: a rejection reported
after a recorded merchant response is refused rather than re-flagging a
delivered payment as stranded.

For MCP/SSE x402 tools, keep the same MCP session and JSON-RPC payload where the
merchant requires it: initialize, retain `mcp-session-id`, send the original
`tools/call`, parse the 402 challenge, wait for the funding leg to confirm if
the payment is bridged, then resume with the same `payment_id` and retry the
original `tools/call` with the headers `x402RetryHeadersFor(paymentHeader)`
returns — `PAYMENT-SIGNATURE` alone for an x402 v2 payload (either scheme),
plus `X-PAYMENT` only for a v1 one. Use a stable `idempotencyKey` for the
user intent so fresh merchant quotes or sessions do not become duplicate Haven
payments.

If the merchant's session is gone by the time the paid retry arrives (it
expired, or the merchant restarted), a merchant that answers HTTP 404 with
JSON-RPC `-32001` **and** `error.data = { settled: false, next_action:
'reinitialize_then_retry_same_payment_header' }` is stating its own guarantee
that nothing was settled; since #3171 `fetch()`, `payX402Quote()`,
`resumeX402Payment()` and `completeX402MerchantCall()` act on exactly that
shape — re-initialize once and resend the SAME payment header on the new
session. A bare `-32001` without the data, any other 404, a failed
re-initialize, or a second 404 is returned to you unchanged and, after
funding, recorded as a rejection as before: the SDK never resends on an
inference, only on the merchant's stated guarantee.

See [`examples/mcp-x402-sse.ts`](./examples/mcp-x402-sse.ts) for a complete
MCP flow with initialize, `mcp-session-id`, JSON-RPC `tools/call`, quote
inspection, saved resume state, and final retry.

## Error Handling

```typescript
import { HavenApiError, HavenPaymentStateError, HavenSigningError, HavenTimeoutError } from '@haven_ai/sdk'

try {
  await haven.pay({ token: 'USDC', amount: '5.00', to: '0xabc...' })
} catch (err) {
  if (err instanceof HavenPaymentStateError) {
    console.log(err.paymentId, err.phase, err.nextAction)
  }
  if (err instanceof HavenApiError) {
    console.log(err.statusCode, err.message) // API returned an error
  }
  if (err instanceof HavenSigningError) {
    console.log(err.message)                 // Signing failed
  }
  if (err instanceof HavenTimeoutError) {
    console.log(err.paymentId)               // Confirmation timed out
  }
}
```

Two errors are **not** a failure to pay; each reports that the payment it
describes *succeeded*, earlier. Handle both before the generic branches, and
treat them as proof of purchase rather than retrying:

- `X402AlreadySettledError` extends `HavenApiError` (status 409; EIP-3009
  path) and carries `err.receipt`.
- `X402Erc7710AlreadySettledError` extends `HavenError`, **not**
  `HavenApiError` (no status; code `PAYMENT_ALREADY_SETTLED`; erc7710
  `prepareX402Erc7710()`, and since #3423 `submitX402Erc7710()` on a repeated
  settle), and carries `err.paymentId` and `err.txHash`. An
  `instanceof HavenApiError` branch does not catch it.

See [Idempotency](#idempotency-what-the-key-guarantees-and-what-it-costs).

**Why a `HavenApiError` happened is `err.failureCause`, not only its status
(#4470).** The status alone misleads in two ways, so two causes are marked
where the SDK creates the error, and every other error leaves the field
`undefined`:

- `{ kind: 'no_answer', method }` — the transport got no usable answer: the
  request timed out (`statusCode` 408), `fetch` threw, or the body was not
  JSON (`statusCode` 0; a gateway's HTML 502 arrives this way). Whether the
  call took effect is unknown. A `GET` may be retried; a `POST` should not
  be — read the payment's status first. A server that answers 408 with a
  JSON body is an answer and carries no cause.
- `{ kind: 'deterministic' }` — the SDK refused an answer it cannot use (a
  missing field, the wrong shape). A retry gets the same answer, whatever the
  5xx status says. Built with `HavenApiError.deterministic(...)`.

The funding wait before a merchant retry has two typed outcomes, both
`HavenApiError` subclasses: `FundingConfirmationUnknownError` (status 504;
the confirmation could not be read in time, so funding may have moved — check
the payment's status) and `FundingRevertedError` (status 502; the funding
transaction reverted, nothing reached the delegate). Each carries `txHash`,
`chainId` and a `fundingErrorCode`.

## License

MIT
