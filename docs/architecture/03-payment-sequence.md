---
owner: "@d-hinders"
status: current
covers:
  - packages/backend/src/routes/payments.ts
  - packages/backend/src/modules/payments/sign-payment.ts
  - packages/backend/src/infra/chain/relayer-reads.ts
  - packages/backend/src/routes/x402.ts
  - packages/backend/src/routes/agent-delegations.ts
  - packages/backend/src/modules/mpp/**
  - packages/backend/src/domain/payment-token.ts
  - packages/backend/src/rails/delegation-rail.ts
  - packages/backend/src/modules/x402/x402-delegation.ts
  - packages/backend/src/rails/delegation-policy.ts
  - packages/backend/src/rails/delegation-authorization.ts
  - packages/backend/src/middleware/agentAuth.ts
  - packages/backend/src/domain/chains.ts
  - packages/backend/src/routes/receive.ts
  - packages/backend/src/modules/transactions/receive.ts
  - packages/backend/src/modules/transactions/chain-read.ts
  - packages/backend/src/modules/transactions/merchant-index.ts
  - packages/backend/src/modules/transactions/off-ramp.ts
  - packages/backend/src/infra/repositories/inbound-transfers.ts
  - packages/backend/src/routes/merchant-catalogue.ts
  - packages/backend/src/modules/catalog/merchant-products.ts
  - packages/backend/src/infra/repositories/merchant-catalogue.ts
last-verified: "2026-11-20"
---

# Haven — Payment Execution Sequence

How an agent payment actually flows through the system, from intent to
on-chain settlement. The legacy rail had two branches — **within allowance**
(agent signature required, no user approval) and **over allowance** (queued
for user approval and user-authorized Safe execution) — and **neither is
reachable any more**; see the banner below and jump to the
[delegation-rail branch](#delegation-rail-new-accounts) for the live flow.

Source of truth: [packages/backend/src/routes/payments.ts](../../packages/backend/src/routes/payments.ts),
[packages/backend/src/modules/payments/sign-payment.ts](../../packages/backend/src/modules/payments/sign-payment.ts)
(the `POST /payments/:id/sign` submit state machine since #4761) and
[packages/backend/src/infra/chain/relayer-reads.ts](../../packages/backend/src/infra/chain/relayer-reads.ts)
(the reads-only shared chain module — `rails/allowance-module.ts` before #2850 renamed it).

> ⚠️ **THE SEQUENCE BELOW NO LONGER RUNS.** It is the legacy AllowanceModule
> rail, retired under epic #1440 — sequence in the [decision log](../archive/decision-log.md#2026-08-14--retire-the-safe-rail-entirely-1440).
> `POST /payments` and
> `POST /payments/:id/sign` now answer **HTTP 410 before the allowance read**
> for any account whose `execution_rail` is not `delegation` and not
> `session_key` — nothing written, no chain call, no transfer. Step 1 of the
> diagram is where it stops. The over-allowance branch is gone at the other
> end too: the approval queue's routes answer 404 and its table is dropped.
> The diagram is kept as the record of what the rail DID, because the code
> implementing it **has now been deleted** — what went and what deliberately
> survives is enumerated once in the [decision log](../archive/decision-log.md#2026-08-14--retire-the-safe-rail-entirely-1440),
> not here. Read the diagram as history: it is not behaviour you can invoke,
> and it is no longer behaviour you could find in the tree.
>
> **What still works for one of these accounts**, because it bears on reading
> this diagram: nothing inside Haven. `POST /safe/exec`, which relayed an
> owner-signed execution for gas, was the last live path, and #2847 deleted it
> (it answers 404). A known wallet owner may use Safe's own owner-capable
> interface, while passkey-only and unknown-owner states receive no promise
> that Safe's interface can move funds for them.
> **Approver management is gone as of #1988**: Haven no longer constructs
> owner-change transactions, so the preventive half of #1229's recovery is no
> longer offered. Where a legacy Safe has a known wallet owner, that owner can
> manage it through Safe's own interfaces with their own key. A Safe owned only
> by a Haven passkey currently has no self-serve exit there, and unknown owner
> access must not be presented as recoverable through Safe's interface.
>
> **The live rail is the delegation rail.** New accounts
> (`account_type='delegator_hybrid'`, `execution_rail='delegation'`) take the
> [delegation-rail branch](#delegation-rail-new-accounts) at the bottom of this
> doc; `POST /payments` resolves the rail from agent auth and builds a
> redeeming UserOp. The Smart Sessions **session rail is retired** too (#834)
> and answers its own, distinct HTTP 410; both tombstones coexist on the rail
> seam (`rails/execution-rail.ts`).

```mermaid
sequenceDiagram
  autonumber
  participant Agent as Agent runtime
  participant Owner as Wallet owner
  participant API as Haven backend
  participant DB as Postgres
  participant RPC as Chain RPC
  participant AM as AllowanceModule
  participant Safe
  participant Service as Safe Transaction Service

  Agent->>API: POST /payments<br/>{ token, amount, to }<br/>Authorization: Bearer sk_agent_*
  API->>DB: Authenticate API-key hash<br/>load agent, Haven wallet, and chain
  API->>DB: Require configured DB token allowance
  API->>RPC: AllowanceModule.getTokenAllowance(safe, delegate, token)
  API->>RPC: Read latest block timestamp
  RPC-->>API: Allowance state + chain time
  API->>API: Compute effective remaining allowance

  alt amount ≤ remaining (signature-ready)
    API->>RPC: AllowanceModule.generateTransferHash(safe, token, to, amount, 0x0, 0, nonce)
    RPC-->>API: payload hash (bytes32)
    API->>DB: INSERT payment_intents<br/>status = pending_signature<br/>expires_at = NOW()+10m
    API-->>Agent: 201 { payment_id, status,<br/>expires_at, sign_data: { hash, ... } }

    Note over Agent: Sign sign_data.hash with the local delegate key
    Agent->>API: POST /payments/:id/sign { signature }
    API->>API: ecrecover(sign_hash, signature) == delegate_address ?
    API->>DB: Atomically claim pending_signature → submitted
    API->>RPC: relayer.executeAllowanceTransfer(<br/>safe, token, to, amount,<br/>0x0, 0, delegate, signature)
    RPC->>AM: tx (signed by relayer wallet)
    AM->>Safe: transfer within allowance
    Safe-->>AM: ok
    alt execution succeeds
      RPC-->>API: tx hash
      API->>DB: UPDATE status = confirmed, tx_hash, confirmed_at
      API-->>Agent: 200 { tx_hash, status: confirmed, explorer_url }
    else execution fails
      API->>DB: UPDATE status = failed, error_message
      API-->>Agent: execution error
    end

  else amount > remaining (pending approval)
    API->>DB: INSERT approval_requests<br/>status = pending<br/>expires_at = NOW()+24h
    API-->>Agent: 202 { payment_id, kind: approval_request,<br/>status: pending_approval, expires_at }
    Owner->>API: POST /approvals/:id/approve
    API->>DB: UPDATE status = approved
    alt threshold-one Haven wallet
      Note over Owner,Safe: Owner signs and executes the Safe transaction
      Owner->>Safe: user-authorized payment
      Owner->>API: POST /approvals/:id/executed { tx_hash }
      API->>DB: UPDATE status = executed
    else multisig Haven wallet
      Owner->>Service: propose Safe transaction for more signatures
      Owner->>API: POST /approvals/:id/proposed
      API->>DB: UPDATE status = proposed
    end
    Note over Agent,Owner: Rejected or expired approvals move no funds
  end
```

## Key invariants in this flow — RETIRED RAIL, kept as history

> ⚠️ **This section describes the retired AllowanceModule rail, exactly like
> the diagram above.** The banner earlier in this document scoped only the
> *diagram*, so this section read as current until #2265. Nothing here is
> live: the AllowanceModule signature path was deleted by #1987 and the
> BACKEND's `computeEffectiveAllowance` by #2020 — the frontend's same-named helper and
> its `AllowanceBar` consumer are gone too since #2848 (epic #1440) — and the owner
> approval state machine went with `approval_requests` (#2055 / migration 070
> — the routes now answer **404**). For the live rail see
> [Delegation rail](#delegation-rail-new-accounts) below and
> [04-x402-payment-sequence.md](04-x402-payment-sequence.md).

- **The DB config is an eligibility gate; on-chain state is the spend
  envelope.** Haven requires a configured token allowance row, then reads the
  AllowanceModule state and latest chain timestamp. `computeEffectiveAllowance`
  applies the module's reset semantics, so out-of-band AllowanceModule transfers
  under the same delegate/token allowance are already reflected and reset
  decisions use chain time (it lived in `rails/allowance-module.ts`, which
  #2850 renamed to
  [packages/backend/src/infra/chain/relayer-reads.ts](../../packages/backend/src/infra/chain/relayer-reads.ts);
  the function itself was deleted by #2020).
- **The delegate signature is independently re-verified by the
  AllowanceModule.** Even if the backend skipped its own `ecrecover` check,
  the on-chain module would reject a bad signature.
- **The relayer pays gas for the within-allowance delegate path.** The relayer
  wallet is the `msg.sender`; the delegate signature lives in calldata. The
  owner-approval path instead uses the Haven wallet's configured owner or
  multisig approval/execution method.

## State Lifecycles

- Direct intent: `pending_signature` (10-minute signing window) → `submitted` →
  `confirmed` or `failed`. An unsigned expired intent becomes `expired` and
  cannot execute.
- ~~Owner approval~~ — **RETIRED, kept as history (#2265).** This state machine
  (`pending` → `approved` → `executed`, or `proposed` while a multisig waited)
  belonged to the Safe rail's approval queue. `approval_requests` was dropped by
  #2055 (migration 070) and `/approvals` deregistered, so none of these states is
  constructible and no payment on any rail waits for an owner. The direct-intent
  lifecycle above **is** live and is the only payment lifecycle Haven has.

## Delegation rail (new accounts)

For `execution_rail='delegation'` accounts, `POST /payments` does not touch the
AllowanceModule, compute a coverage envelope, or ever queue an approval. The
policy is the agent's signed budget delegation, and it is enforced **on-chain** by
audited caveat enforcers. The branch is a tight variant of the signature-ready
path above:

1. `POST /payments` authenticates the agent and selects its active budget
   delegation for the requested token **and recipient** (native-token transfers
   are not supported on this rail). With no matching delegation, it returns an
   error — there is no approval-queue fallback. A task budget's or sub-budget's
   parent is selected by hash instead, and the selected row is the one
   redeemed.
2. **Period-budget pre-check (#3503).** Haven reads that delegation's live
   remaining period budget — for a sub-budget, every link of its three-link
   chain, the smallest deciding. When it cannot cover the amount, the payment
   is refused with a typed `403 delegation_budget_exceeded` (remaining,
   shortfall, `next_action: fund_account_or_raise_allowance`) before any UserOp
   is built — the error code and budget fields the x402 legs answer. An
   unreadable read fails open: this is a fail-fast convenience, and the
   enforcer below stays the gate.
3. Haven prepares a redeeming sponsored UserOp; **budget (with native period
   refill), recipient, and expiry are enforced on-chain during gas estimation**,
   so an over-budget or wrong-recipient intent reverts here rather than being
   queued. A period revert that a fresh budget read confirms is answered with
   the same 403, and a task-budget cap revert its own confirmed
   `403 task_budget_exceeded` (#3500); any other revert is a `502`. The
   response is `201` with `status`, `expires_at`, and
   `sign_data: { signature_scheme: 'eip712_userop', typed_data }`.
4. The agent signs the account's **exact EIP-712 `typed_data` VERBATIM** with its
   delegate key — never a bare 4337 UserOp hash (the #829 lesson; the account
   validates the typed data, not the raw hash). It submits `{ signature }` to
   `POST /payments/:id/sign`, which Haven relays as the sponsored UserOp.
5. Funds move **account→recipient directly** — no funding leg, no delegate EOA to
   strand. The intent settles to `confirmed`, or reverts if it breached the
   on-chain policy.

### Reconciled confirms (#4819)

A delegation-rail submit whose answer is lost is booked outcome-pending
(`submitted`, `machine_metadata.user_op_hash` recorded, `submission_outcome:
'unknown'`) and resolved later by the submission reconciler from the bundler's
receipt index. A reconciler confirm runs the SAME booking the sign route runs
(`modules/payments/confirm-booking.ts`): the three fiat values in the confirm
write, the machine-payment evidence hook, the accounting underlag feed and the
first-payment event. The confirm write is one compare-and-set
(`status = 'submitted' AND tx_hash IS NULL`), so exactly one writer books a
payment and the loser runs no side effect; it also resolves the
`submission_outcome` marker, so a confirmed row never reads "unknown". The
sponsored-gas row is written on the submit seam and is not backfilled by the
reconciler ([sponsored gas](../operations/sponsored-gas.md)).

Agent-facing intent shape and the `/payments/:id/sign` contract are identical to
the legacy AllowanceModule rail's; only the `sign_data` scheme (`eip712_userop`
vs the AllowanceModule transfer hash) and the enforcement mechanism differ. Delegation
lifecycle (build/activate/revoke) is managed out of band via
`/agents/:id/delegations/*`
([agent delegations](../../packages/backend/src/routes/agent-delegations.ts)).
Full security model and exit story:
[`docs/security/delegation-rail-security-model.md`](../security/delegation-rail-security-model.md)
([delegation authorization](../../packages/backend/src/rails/delegation-authorization.ts)).

## Related: x402 path

`POST /x402/authorize` ([packages/backend/src/routes/x402.ts](../../packages/backend/src/routes/x402.ts))
branches on the agent's execution rail.

**Legacy AllowanceModule rail — RETIRED (#1986); the funding leg below no
longer executes.** `POST /x402/authorize` and `POST /x402` answer HTTP 410
before the legacy authorize path could run, so the Safe→delegate funding
transfer never runs and the delegate never takes a hot balance for this rail.
The path itself — `runLegacyAuthorize` in `modules/x402/legacy-authorize.ts` —
was **deleted by #1987**; the 410 above it remains. Kept as the record of what
it did: it shared the payment/approval writers and
the AllowanceModule execution primitive, but its funding semantics differed:

- Token and chain come from the merchant challenge and must match the agent's
  Haven wallet.
- Coverage is balance-aware. Above `delegate balance + remaining allowance`
  returns 422 without creating payment state; above remaining allowance but
  within total coverage queues for user approval.
- Within allowance, Haven creates a Safe-to-`payTo` funding intent. The merchant
  settlement remains a separate, locally signed x402 step.
- Unsigned mode returns a 10-minute funding intent that can be submitted through
  `/payments/:id/sign`. One-shot mode accepts the funding signature on
  `/x402/authorize` and records confirmation atomically after execution.
- The shared writers persist rail, resource, merchant, idempotency, and resume
  context.

**Delegation rail** never touches the AllowanceModule or the approval queue,
and selects a settlement scheme **per payment** from the request's `payTo`
shape (#946); an explicit `settlementScheme`, when present, is validated
against that shape:

- **erc7710 direct settlement** (`payTo` = the merchant): Haven builds a
  settlement CHILD delegation (exact amount, payee pin, expiry capped at 600s)
  re-delegated from the agent's budget delegation
  ([packages/backend/src/modules/x402/x402-delegation.ts](../../packages/backend/src/modules/x402/x402-delegation.ts)).
  The agent signs its EIP-712 typed data (`signature_scheme:
  'eip712_delegation'`) and POSTs `/x402/:id/settle`, which returns the
  merchant payment header. The merchant redeems the `[child, budget]`
  chain and settles account→merchant directly — the period budget is metered
  by the settlement itself; no funding leg.
- **EIP-3009 fallback** (`payTo` = the agent's own delegate EOA, with
  `merchantPayTo` required): the budget delegation is redeemed as a funding
  UserOp to the delegate EOA (signed exactly like a delegation-rail payment:
  `eip712_userop` typed data via `/payments/:id/sign`), and the EOA then signs
  the standard EIP-3009 header client-side for the merchant retry.
  `settlement_scheme: 'eip3009'` is recorded in the intent metadata. The
  bridge structurally requires an **open (unpinned) budget** — recipient-pinned
  budgets cannot fund the EOA and are erc7710-only.
- One-shot authorize+execute is refused on this rail (400) — the signature is
  typed data over prepared state that does not exist yet (#961). An idempotent
  replay **resumes** instead of dead-ending: `sign_data` is reconstructed from
  the stored intent (scheme detected from the stored state), and a stale
  pending row is lazily expired so the key frees up for a fresh create.

A per-agent hourly limit (`max_x402_per_hour`, default 100) applies on every
rail — on the delegation rail it runs before any sponsored bundler prepare
(replays are exempt). After a successful settlement retry the agent can report
the merchant's own receipt via `POST /machine-payments/:id/merchant-receipt`
(#956) — best-effort, first write wins, attached as a second file in the
reporting feed.

## The Receive Side (#3333, epic #3328)

Everything above describes money LEAVING a Haven account. The receive side is
the mirror: the owner's account as `payTo` for THEIR OWN sales — a merchant
receiving USDC into their own self-custody smart account. Three pieces, none
of which moves a key or grants an agent authority:

### 1. The persisted inbound index

`GET /transactions` rows are read LIVE from the explorers (`aggregate.ts`)
and stay that way — the wire shape (`direction: 'in' | 'out'`) is unchanged
for the CLI and dashboard. What is NEW is that the same explorer read feeds a
persisted index (`inbound_transfers`, migration 097): every USDC transfer
inbound to the account's address is upserted idempotently with payer, raw
amount and block time — one row per RECEIVING ACCOUNT, so one transaction
paying two Haven accounts credits each account's ledger instead of collapsing
into one. The live read remains the feed's source; the index is the matching
substrate — and it costs no second explorer call.

**Row identity (#4903).** A transfer's on-chain identity is its LOG, so the
dedupe key is `(chain, tx hash, account, log index)` (migration 128). A
transaction carrying several USDC transfers to the same account therefore
lands one row per leg instead of one row per transaction. `log_index` is
nullable — not every source reports it — so the unknown case keeps its own
partial unique index on `(chain, tx hash, account, payer, amount)`: a re-read
of the same leg still conflicts, while a second leg is a distinct row.

**The cross-source rule, in both directions (#4903).** The two partial indexes
are disjoint, so the same leg can arrive from the chain pass (log index known)
and from the explorer read (Alchemy reports none) in either order, and both
orders land ONE row. Explorer first, chain afterwards: the known-index leg
ADOPTS the unknown row written from it (same payer and amount) by filling in
the index, keeping the row's amount, match and `balance_consumed` flag. Chain
first, explorer afterwards: the unknown-index leg is SKIPPED when a
known-index row already exists for the same `(chain, tx hash, account, payer,
amount)` — an explicit `WHERE NOT EXISTS` in the insert, because a partial
index cannot span both cases. The receive balance of an account whose rows
were collapsed before migration 128 does not move in either direction, while
every leg is indexed. The match path carries the same rule: a row whose
`(chain, tx hash, account, payer, amount)` leg is already matched is never
matched again, so a replayed receipt drop cannot count one on-chain transfer
twice. Zero-value transfers are left out for every account.

**The merchant index pass (#4903, read on view since #5012).** One merchant
account that received more payments between reads than the explorer's page cap
lost the older ones. `modules/transactions/merchant-index.ts` reads every USDC
transfer into an account marked `is_merchant_account` since its last indexed
block, with no page cap. Where Alchemy's transfer index is configured for the
chain (`ALCHEMY_HISTORY_API_KEY`), the index names the transactions, oldest
first and paged to the end, and each one is read from the chain by hash
(`readInboundTransfersViaIndex`, `chain-read.ts`), so the payer, amount, block
time and exact log index of each leg come from the receipt. Otherwise the range
is read with `eth_getLogs` (`readInboundTransfersInBlockRange`). A per-account
cursor (`inbound_index_cursors`) records the highest fully indexed block; the
first pass seeds it at the block carrying the account's creation time.

**When it runs.** Only while the owner is looking: there is no scheduled pass
since #5012 (it scanned on a clock and, on a 10-block `eth_getLogs` plan, held
dev at ~1M Alchemy compute units an hour). The Sales payments read, which
every Sales screen makes and nothing outside Sales does, asks for a background refresh of the owner's own account
(`refreshMerchantAccountIndex`), at most once per 30 s per account across
replicas (`claimInboundIndexRefresh`, one conditional UPDATE on the cursor
row), and the Sales page re-reads every 10 s while visible. A payment nobody
reported therefore shows on an open Sales page within about a minute when the
transfer index is configured. On the `eth_getLogs` fallback a refresh walks at
most 10,000 blocks (about 5.5 hours of Base), so after a longer quiet spell
the page catches up over several refreshes. With nobody looking, a payment is
indexed the next time the owner opens Sales. A sale the merchant reports is
recorded at once by its own by-hash read (#4897) either way. The writes are
idempotent and converge under concurrent refreshes (the row identity dedupes,
the cursor only moves forward). While merchant services are off the Sales
reads answer nothing, so no refresh runs; the next view continues from the
cursor.
Each row records `sender_is_own_address`, decided at index time against the
owner's own addresses (the set #4897 defines).

**The by-hash read (#4903).** `readInboundTransferByTxHash` reads ONE
transaction from the chain and returns the USDC transfers to the account, or
says there is none. It is the primitive #4897 uses to check a sale record at
once, and it never returns a caller-supplied value. An unreadable chain is
reported as such, never as "there is none".

**The caller-supplied ingest route (#4903 decision).** `POST
/receive/{accountAddress}/ingest` used to insert an inbound row from values the
caller sent, with no chain check — a row planted through it would block the
real one and could then be matched as a sale. It now VERIFIES AGAINST THE
CHAIN: it takes only `tx_hash`, reads the receipt, and indexes the
settlement-token transfers whose `to` is the account. A body naming a payer,
amount, token or block time is refused with 400, so no row for a hash that did
not pay the account can be created through any route.

The receive-ledger read (`GET /receive/{accountAddress}`) reads the index
directly: the receiving address per chain, the running USDC balance (sum of
MATCHED rows only), and the inbound rows with their match state. Its #3333
frontend panel was removed with the account page rebuild (#4097): the route
and the index stay, and cash-out returns later as a saved destination inside
Send, when a merchant partner needs it.

### 2. Matching — the row is unearned until it is linked

An inbound row starts UNMATCHED, which the ledger serves as `earned: false`.
Nothing is delivered on an unmatched row. Exactly two things can link it,
both keyed on the transaction hash:

- **x402 payTo** (`match_kind: 'x402_payto'`): a CONFIRMED x402 settlement
  intent whose `payTo`/merchant address is THIS account and whose tx hash is
  the row's. The intent belongs to the PAYER — the match is cross-user by
  construction and deliberately read-only: the matched intent id is stored on
  the row for audit, and the owner's ledger read returns it as
  `matched_payment_intent_id` — null unless `match_kind` is `x402_payto`
  (`routes/receive.ts`; the OpenAPI `ReceiveLedgerTransfer` schema lists the
  field). The repository comment on `findX402PaytoSettlementIntent` that says
  it is never served is stale.
- **A supplied receipt** (`match_kind: 'receipt'`): a merchant receipt
  document the paying agent captured (#956), or a receipt the PAYER drops on
  `POST /receive/{accountAddress}/receipt-drop`.

The receipt-drop route is **unauthenticated but payer-signed** — the slice's
recorded decision between the two mechanisms the issue named. A receipt URL
carried in the 402/response would put a merchant-graded fetch obligation on
the paying agent and widen the #956 endpoint's agent-auth contract; instead
the payer signs the exact drop payload with the key that made the transfer,
the route recovers the signer, and the drop is accepted only when the
recovered address IS the payer the transfer names and the amount matches the
persisted row. A payer has no Haven account, so the route carries no auth
middleware; its authority is nil — it can only flip an inbound row's earned
flag, never move funds.

The match is one-way and set exactly once (repository WHERE
`match_kind IS NULL`); the balance counts a row only from the moment its
match lands (`balance_consumed`).

### 3. The off-ramp hand-off — the OWNER's own transfer

This is deliberately NOT called a sweep: "sweep" is the stranded-delegate-
funds machinery (`modules/mpp/sweep.ts`), agent-keyed. The off-ramp hand-off
is the owner moving their OWN USDC from their OWN self-custody account to
their OWN saved deposit address at an off-ramp venue (Safello, Coinbase):

- the destination is saved once per account+chain by the OWNER
  (`PUT /receive/{accountAddress}/off-ramp-destination`, dashboard JWT only —
  no agent route exists for it, and no agent can set or change it);
- `POST /receive/{accountAddress}/off-ramp/prepare` builds the UserOperation
  through the same `prepareTransfer` the owner send uses (#1083): the token
  is the chain registry's USDC and the recipient is the SAVED destination —
  neither comes from the request body. The OWNER signs with the account's
  own signer; Haven relays. Submission goes through the existing
  `/hybrid/{accountAddress}/transfers/submit`, which re-derives the calldata
  and refuses a user_operation that does not contain it — what lands on-chain
  is what the owner signed.

Haven never holds the settlement key, never off-ramps, and never settles for
third parties — the position recorded in the receive-side note of
[docs/regulatory/casp-risk-guardrails.md](../regulatory/casp-risk-guardrails.md).
The owner confirmed its receiving half on 2026-12-21 (#4888); no counsel
sign-off is recorded.

### 4. The catalogue — what the account sells (#4899, epic #4885)

A merchant that runs the kit (`docs/architecture/12-merchant-kit.md`) serves a
public discovery document at `/.well-known/x402`. The owner gives Haven the
address of that deployment for the merchant account, and Haven reads the
document, keeps the product list, and uses it to name products on the account's
sales.

- **The address is the owner's, and it is checked before it is stored.**
  `PUT /merchant-catalogue/deployment` runs the outbound guard's own pure policy
  (`assertSafeUrl`: https only, default port, no embedded credentials, no IP
  literal, no locally-bound name) and refuses with the guard's `reason`. The
  address is stored as the deployment's ORIGIN — path, query and fragment are
  dropped — and the read is always `<origin>/.well-known/x402`, because the
  proxy serves the document at that path and nowhere else. The read itself is
  `safeGetText` with `sameHostOnly`, so a host that resolves into
  private or local space is refused at resolution time and a redirect that
  leaves the host is refused before it is resolved — the guard follows
  cross-host redirects by default, and a merchant must not be able to point
  Haven's read at a document it does not serve.
- **The list is its own table.** `merchant_products`, keyed
  `(merchant_account_id, product_id)`, never `merchant_catalog`: that table's
  `pay_to` fills the recipient of a merchant-locked budget and feeds the public
  catalogue, and neither may be reachable from merchant-supplied data. The
  document's `pay_to` is COMPARED against the account's own address and stored
  as a label on `merchant_catalogue_sources`; it is never used as a payment
  destination.
- **A mismatch is not a catalogue.** A document whose `pay_to` or `network` is
  not the merchant account's is recorded as a mismatch and its products are not
  written, so a document that is not this account's deployment cannot label this
  account's sales. An unreachable, refused or malformed document records the
  outcome and leaves the last good list in place; `last_read_at` is what the
  owner's screen shows as "last read".
- **A removed product is kept.** A product that disappears from the document is
  marked `offered = false` with `removed_at` set and stays in the table, so a
  past sale still names it. The sales reads (#4897) name a product from the
  catalogue when its product id is known there — offered or not — and otherwise
  fall back to the name the sale record carried (`labelSaleProduct`).
- **It refreshes on a schedule and on request.** A leader-locked background job
  reads every configured deployment every 15 minutes (the approved mockup's
  cadence for an unreachable kit, and the schedule for a reachable one);
  `POST /merchant-catalogue/refresh` is the owner's "read it now".

Nothing in this piece moves money: it stores a merchant-supplied address and a
product list, and labels products. It changes no amount, creates no sale, signs
nothing and calls no facilitator.

Historical verification records for this document are kept in the [archive](../archive/re-verification-notes-2026-11.md).
