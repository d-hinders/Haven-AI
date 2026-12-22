# @haven_ai/sdk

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

### Added

- **A settled payment is presented again when the merchant's call failed (#5199).** When a merchant kit proxy answers a paid request with "the payment settled and the call failed", the client sends the same request again with the same payment header and a `SIGN-IN-WITH-X` proof, so the buyer gets the call it paid for without paying twice. At most two retries per paid request, only for an EIP-3009 payment whose key the client holds, only to the https URL it just paid, and only once Haven has recorded the failed call. **The client now signs that sign-in message with the delegate key without being asked;** it moves no money and authorises no payment. New exports from `@haven_ai/sdk`: `retrySettledCall`, `merchantCallFailedAfterSettlementFor` and `merchantSettledAnswerFor`. New exports from `@haven_ai/sdk/edge` only: the sign-in helpers `validateSiwxChallenge`, `composeSiwxMessage`, `buildSiwxPayload` and `encodeSiwxHeader`, with their types.

- **A merchant kit check refusal has its own failure code (#5198).** `AgentPaymentFailureCode` and `AGENT_PAYMENT_FAILURE_CODE_VALUES` gain `"MERCHANT_CHECK_REFUSED"`: a merchant kit proxy answered `400 { error: 'sell_check_refused', code }` because the product's pre-payment check did not say sell. New exports `merchantCheckRefusalFor(status, body)` (the one classifier; it returns `not_found`, `not_allowed`, `unavailable` or `null`), `merchantCheckRefusalMeaning`, `merchantCheckRefusalBeforePayment`, `MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE` and the type `MerchantCheckRefusalCode`. `X402MerchantOutcomeReport` gains `merchantCheckRefusal` on a rejected report. The after-funding refusal `fetch` raises names the code in its message and carries `merchant_check_refusal` in its body when the merchant's answer is that shape; every other refusal is unchanged. No value was removed; no update needed.

- **The x402 chain decision and its typed refusal are exported (#5207).** New exports `challengeOnAgentChain`, `challengeOnFundedChain`, `quoteOnAgentChain`, `knownAgentChainId`, `AGENT_CHAIN_REFUSAL_CODES` and `X402AgentChainError`. The decision table and the refusal text used to live in the hosted server's `tools/support/cap-price.ts`, which neither `@haven_ai/mcp` nor this package can import; they now live once in `x402-chain.ts` and the hosted functions are thin wrappers. `X402AgentChainError` extends `HavenApiError` and carries the refusal code in `code`: `X402_NO_OPTION_ON_AGENT_CHAIN` (400 — the merchant offers nothing payable on the agent's chain) or `X402_AGENT_CHAIN_UNKNOWN` (503 — the challenge spans more than one payable chain and the agent could not be read; one retry is worth it). `AgentChainSource` is structural (`{ chainId?: number }`), so a caller passes whatever record it holds; an agent that was not read, or one whose record carries no numeric chain, is the same unknown case and is refused rather than guessed. `challengeOnFundedChain` narrows by a FUNDED payment's chain for a resume, where no agent read is allowed. No update needed.

- **Narrow an x402 challenge or quote to one chain (#5205).** New exports `narrowX402PaymentRequiredToChain`, `x402OptionsOnChain`, `x402PayableChainIds` and `x402QuoteForChain`. The option selectors are positional and take no chain, so a 402 that offers Base and Base Sepolia had its first payable entry selected whichever chain the paying agent is on; a caller that knows the agent's chain narrows `accepts` to it first. Network names are mapped to a chain id (`base` and `eip155:8453` are the same chain). A narrowed quote's idempotency key is derived from the narrowed challenge unless you pass your own as `x402QuoteForChain`'s third argument. The selectors themselves, `quoteX402`, `createX402Intent` and the client's own pay methods are unchanged, so a caller that narrows nothing gets exactly what it got before. The haven-pay skill's signing step now says the scheme is chosen among the merchant's options on the account's network, and its quote-stop list names the no-option-on-your-network stop. No update needed.

### Changed

- **A paid request the merchant took and then failed is no longer recorded as delivered (#5199, #5241).** Such an answer has HTTP status 200 and used to be reported as an accepted delivery. It is no longer reported as accepted; when Haven has verified the settlement, it is recorded as `merchant_call_failed_after_settlement`. `merchantAnswerNotADeliveryFor` is the new exported check, and `X402MerchantOutcome` gains `'call_failed'`: a consumer that switches exhaustively over it breaks at compile time. `reportX402MerchantOutcome` refuses an `accepted` report whose answer is not a delivery with a 400 `merchant_answer_not_a_delivery`.
- **Install and upgrade commands name `@latest` (#5138).** They named `@alpha`. Production versions are published to `latest` only, and the `alpha` tag no longer moves. The exported `HAVEN_CONNECTOR_CHANNEL` changes its literal type from `'alpha'` to `'latest'`, so a typed comparison against `'alpha'` breaks at compile time.

- **The catalogue text tells the agent to replace a merchant's example before quoting (#5256).** The shared `haven_discover_tools` description said to send `suggested_arguments` verbatim; it now excepts the values named in `example_arguments`. The skill's catalogue step says the same. Text only.
- **The skill's catalogue step says the hand-off carries the whole call (#5252).** When `haven_quote_catalog_purchase` or `haven_prepare_catalog_purchase` refuses a plain-HTTP row and names `haven_quote_x402`, the text now says the response carries the call the row declares. It is a text change in `skill-content.ts`; the arguments come from the hosted MCP server. No update needed.
- **The agent runbook sends every passkey step to the user's default browser (#5109).** § The sequence now says never to do a passkey step in your own or an embedded browser: open the link in the user's default browser (`open "<url>"` on macOS, `xdg-open "<url>"` on Linux, `start "" "<url>"` on Windows, quoted because the signup link carries `&`) when you have a shell on their machine, otherwise send them the link. It names the passkey steps — account creation, login, budget approval, later budget changes, key rotation — rather than every human step, because funding is not one. § If you cannot open a browser is now scoped to an agent with no browser at all. The haven-pay skill carries the same rule in one sentence. Wording only; no update needed.

### Fixed

- **The client's own pay methods select the merchant's option on the agent's chain (#5207).** `fetch`, `payX402Quote`, `authorizeX402`, `createX402Intent`, `prepareX402Erc7710` (and `settleX402Erc7710` through it), `resumeAuthorizedX402` and `resumeX402Payment` used to select the first payable `accepts` entry by position. On a 402 offering Base and Base Sepolia with the other chain's entry first, a fresh payment sent the other chain's entry and the backend refused it inline before any write; a resume selected the first entry, then `assertCanResumeX402` refused with 409 **after** the funding leg, leaving the delegate balance for the sweep. Each method now narrows the challenge or quote to the agent's chain before anything is selected, stored or passed on. The agent is read only when `x402PayableChainIds(accepts).length > 1`, so a single-network challenge makes no new request and behaves exactly as before, including the backend's own 400 for a single-network challenge on the other chain. The challenge sent to `POST /x402` and stored with the payment carries agent-chain entries only, so a signer installed before #5205 — which re-selects by position from that stored challenge — lands on the entry that was authorized instead of building a header for the other chain and refusing after the funding leg. A resume narrows by the FUNDED payment's chain (`status.chainId`), never by an agent read, and a cached receipt still makes no network call. `prepareX402Erc7710` no longer prefers another chain's erc7710 entry over a standard entry on the agent's own chain, and its refusal says there is no erc7710 option on the account's network rather than the false "the merchant does not advertise an erc7710 settlement option". `quoteX402` and `quoteMcpX402` stay chain-blind. No update needed.

## 0.15.0-alpha.0 — 2026-11-26

### Added

- **`quoteMcpX402` and `completeX402MerchantCall` accept a stateless MCP server (#5089).** A streamable-HTTP server that answers `initialize` with a valid JSON-RPC result (the request's `id` and a `result.protocolVersion`) but no `Mcp-Session-Id` is no longer refused with the 502 "The merchant did not establish an MCP session"; every later MCP request to it carries `Accept: application/json, text/event-stream`, and the quote's request snapshot keeps it. A 200 that is not an `initialize` result, a JSON-RPC error or a failed call is refused as before, with the same message. New on `McpMerchantTransport`: `handshake()` (an explicit `McpHandshake`: a session, or `{ stateless: true }`) and `withMcpHeaders()`; `initialize()` still answers no session for a stateless server, so `fetch()` keeps paying it as standard x402 (it now also sends that server `notifications/initialized`). A session-less answer that is not JSON or an event stream is left unread, so a web page at a base URL still falls through to endpoint discovery whatever its size. No update needed.
- **`completeX402MerchantCall` can bind delivery to a stored MCP endpoint (#5086).** A new optional `approvedEndpoint`: when given, the URL being called is compared with it (string for string) instead of with the payment's stored resource address, which on the EIP-3009 bridge holds the merchant's declared `resource.url` and may be `mcp://tool/<name>`. The reported `resourceUrl` (the funding evidence report) stays the stored address. Omitted, the comparison is unchanged. The hosted MCP server passes the endpoint it stored; pass only a value Haven stored, never the URL being called. No update needed.
- **The stored challenge for a keyless caller (#4872 part 2b).** `HavenClient.getX402StoredPaymentRequired(paymentId)` reads `GET /x402/:id/payment-required`: the merchant's challenge as Haven stored it at authorize, normalized, or `null` when none was stored. The hosted `haven_submit` reads the merchant's checkout-details request from it. The skill text's plain-HTTP retry step now names `haven_submit`'s `additional_retry_headers`. No update needed.
- **Checkout details for a keyless caller (#4872 part 2a).** `HavenClient.readCheckoutDetails()` reads the agent's own saved details and never throws: every failure is a named `CheckoutDetailsAvailability` state. `getX402MerchantCallContext` carries the merchant's stored request (`checkoutDetailsRequest`). `completeX402MerchantCall` takes `paidRequestHeaders`, applied only to the paid `tools/call` and never to the MCP handshake. `CheckoutDetailsUnavailableError` carries a `stage` (`before_payment`, `funded`, `unsent` or `state_unknown`), and a new reason, `merchant_mismatch`. `actualPaidHeaderBlockBytes` is exported. No update needed.
- **Checkout details on the paid x402 request (#4872, epic #4868).** When a merchant's challenge asks for checkout details under `extensions["haven-checkout-details"]` (a receipt email, a billing or a shipping address, each required or optional; `docs/architecture/13-checkout-details.md`), `fetch`, `payX402Quote` and `resumeX402Payment` read the agent's own saved details (`GET /agents/:id/checkout-details`, #4871) and attach only the fields asked for to the paid request as `X-Checkout-Details: <base64url(JSON)>`, unsigned, to the seller only, within a 1,536-byte budget and the 16 KB header block. A required field this agent cannot share — sharing off, nothing saved, over budget, the read failed, or a backend without the read — throws `CheckoutDetailsUnavailableError` (409, `CHECKOUT_DETAILS_UNAVAILABLE`, field names and a reason, never values) **before** `authorizeX402`, so no payment is created; on `resumeX402Payment` it is decided after the resume's own status checks and before the re-sign, so the funded payment is not delivered and can be resumed again. The pre-authorise block estimate counts the caller's own request headers, and the paid request re-measures the real header block and drops the answer rather than send a block over 16 KB. A challenge that asks for nothing, or asks in a shape Haven cannot read, gets exactly today's paid request and no read. The adapter tools `authorize_x402_payment` and `resume_x402_payment` rebuild the challenge without `extensions` and do not share checkout details; their descriptions say so. Values are never logged. No update needed.

### Fixed

- **`resumeX402Payment`'s checkout-details refusal names its payment (#5031).** The `CheckoutDetailsUnavailableError` thrown on a resume now carries `paymentId` (it already carried `stage: "funded"`), so a surface can tell the agent to resume that payment rather than start a new purchase. `checkoutDetailsHeaderFor` takes an optional `paymentId`. No update needed.

- **The SDK's own tool definitions name only tools the SDK agent can call, and `haven_sweep_delegate` runs (#4808).** `havenTools.claude()` and `havenTools.openai()` return six tools, but three descriptions named five `haven_…` names outside that set: `get_allowances` pointed at `haven_get_agent`, `authorize_x402_payment` at `haven_get_payment_status`, and `haven_sweep_delegate` at `haven_pay_x402` / `haven_get_allowances` / `haven_check_funds`. They now name the SDK's own tools where the capability exists (`get_payment_status`, `get_allowances`, `authorize_x402_payment`) and drop the pointer where it does not. Separately, `executeTool('haven_sweep_delegate')` used to throw `Unknown tool` for a tool the SDK advertised; it now calls `sweepDelegate()` and returns its result, reading nothing from the input, so a model cannot choose an amount, an asset or a destination. `executeTool('get_payment_status')` also replaces the backend's `message` in the two states whose text names `haven_report_settlement_evidence` (a hosted-only tool), keyed on `phase` / `next_action` and naming no reporting tool. No tool name, argument or schema changes, and both MCP goldens are byte-identical. No update needed.

## 0.14.0-alpha.0 — 2026-11-11

### Fixed

- **An x402 v2 payment goes out under `PAYMENT-SIGNATURE` alone, on either scheme (#4754).** `x402PaymentHeaderNamesFor` now decides by the payload's `x402Version`: v2 → `PAYMENT-SIGNATURE` only; v1 (and an unreadable header) → both `PAYMENT-SIGNATURE` and `X-PAYMENT`, as before. EIP-3009 used to get both names, but the #2361 extensions echo had grown that header to 5–6.5 KB, and a merchant answered HTTP 431 to a doubled one after the funding leg confirmed. `haven.fetch()`, `deliverPayment`, `x402RetryHeadersFor` and `x402PaymentHeaderNamesSent` all follow the rule, and the evidence record's `paymentProofHeaderName` reads `PAYMENT-SIGNATURE` for a v2 EIP-3009 payment. An internal helper now reads the scheme from the payload; the #3427 tax declaration and the paid-delivery refusal text use it instead of counting header names. Owner decision 2026-11-09: a merchant that issues a v2 challenge but reads only `X-PAYMENT` is the accepted residual. Release lever: this SDK release, and a `@haven_ai/connect` release that bumps `runtime-manifest.ts` so `--doctor` installs it. No update needed to keep paying, but the update removes the 431 on large-extension merchants.

### Added

- **Shared tool descriptions can be worded per MCP surface (#4796).** `composeDescription(description, surface?)` takes an optional `'local' | 'hosted'`, and a description may carry `selectionGuidanceFor` for a sentence that names a tool only one surface registers. The `McpSurface` type is exported. With no surface the shared text is unchanged, so `havenTools` and existing callers are unaffected. No update needed.
- **The delegate-key credential-file handling is shared, on `@haven_ai/sdk/edge`
  (#4792).** The local MCP and the edge signer each carried a copy of the code
  that reads the agent's credential file — the file that holds the delegate
  private key — and about half of the signer's copy matched the local MCP's line
  for line. The common part is now one module, exported from the edge entry
  only (the barrel does not re-export it): `stringField`,
  `readAccountAddressField`, `readAccountAddressEnv`, `permissiveMode`,
  `warnIfFilePermissiveWithPrefix`, and the types `RawAccountAddressFields`,
  `PermissiveFile` and `PermissionLog`. Behaviour is unchanged in both packages,
  including the exact warning text and the symlink handling: `permissiveMode`
  still defaults to `'nofollow'`, and both credential checks pass `'follow'`
  because a credential reached through a symlink is judged by its target. The
  module is on the money-path perimeter — it is how the key is read — so a later
  change to it owes a covering QA run. No update needed to keep paying.

- **A merchant can verify an agent's Agent Passport (#4723).** Two new
  merchant-side functions on the main entry: `verifyPassportReceipt(body,
  options)` — a pure verifier of a `GET /passport/verify` body against a
  **pinned** issuer — and `checkPassport(options)` — a fetch-and-verify wrapper
  with a 1500 ms timeout. Both return `{ ok, standing, reason, checked_at }`.
  The reasons are the backend's own `verifyReceipt` vocabulary
  (`not_signed_by_issuer`, `malformed_signature`, `expired`,
  `unsupported_version`), the verifier's `found: false` answers
  (`no_passport`, `unsupported_assurance_level`), `not_active`,
  `subject_mismatch`, and `unavailable` (503, 429, timeout, network, non-JSON).
  `checkPassport` never throws and never refuses anything.

  The lookup is by **payer address**, never by the UID the payment carried: a
  UID is public on EAS, so a UID-only lookup would let any payer present another
  active agent's passport. The reference's `attestation_uid` is a hint,
  cross-checked against the receipt's `evidenceUid`; the receipt's own `issuer`
  field is never trusted. `rail` selects which bound address the payer must
  match (`agentEoa` on EIP-3009, `smartAccount` on erc7710); omitted, either
  matches.

  New exports: `PASSPORT_RECEIPT_VERSION`, `PASSPORT_CHECK_TIMEOUT_MS`,
  `canonicalizePassportReceipt`, `verifyPassportReceiptSignature`,
  `verifyPassportReceipt`, `checkPassport`, and the types `PassportReceipt`,
  `SignedPassportReceipt`, `PassportStanding`, `PassportAnchorState`,
  `PassportControlSummary`, `PassportSignatureReason`,
  `PassportSignatureVerification`, `PassportCheckReason`, `PassportCheckResult`,
  `PassportVerifyBody`, `PassportReference`, `PassportVerifyOptions` and
  `CheckPassportOptions`. The names are deliberately distinct from the PAYMENT
  receipt's `RECEIPT_VERSION` / `ReceiptVerification`. The backend's
  `canonicalize` and `verifyReceipt` now delegate to these, so there is one
  canonicalizer rather than two that can drift.

- **A merchant can ask for the agent's Agent Passport in the payment (#4722).**
  When a merchant's x402 v2 402 advertises the `haven-passport` extension, the
  EIP-3009 envelope the SDK builds adds `attestation_uid` and `chain_id` to it
  (inside its `info` when present), never overwriting a field the merchant set.
  Merchants that do not advertise the key receive exactly today's bytes, and the
  agent's passport is read only for those that do, bounded to 1500 ms. New
  exports: `withHavenPassportExtension` (the merge rule), `advertisesHavenPassport`,
  `HAVEN_PASSPORT_EXTENSION` and the type `HavenPassportExtensionFields`.
  `x402V2PaymentEnvelope` takes an optional fourth argument; three-argument
  callers are unchanged. Reaching agents needs an `@haven_ai/sdk` +
  `@haven_ai/mcp` release (mcp pins the SDK exactly); the hosted erc7710 path
  gets it with the backend deploy, and the hosted + `@haven_ai/signer`
  EIP-3009 path does not carry it yet.

- **The agent can read its own Agent Passport reference (#4721). BREAKING only for TypeScript code that builds a `HavenAgent` literal.**
  `HavenAgent.passport` (raw `passport` on `GET /machine-payments/agent`) is
  `{ attestationUid, chainId, verifyUrl? }` for an agent with an anchored
  passport, and `null` otherwise: no passport, a pending or failed one, a
  failed lookup, or an older backend that sends nothing. `getAgentSummary()`
  and `haven_get_agent` carry it too. A malformed body maps to `null`, never to
  a reference an agent would present. The field is **required** on the
  `HavenAgent` type (`| null`), like `supersededBy`, so code that builds a
  `HavenAgent` literal, test doubles for example, must add `passport: null`.
  New type export: `HavenAgentPassport`.

- **The parent purchase receipt is named for what it holds (#4577).**
  `HavenPaymentReceipt.parentReceiptId` (raw `parent_receipt_id`) carries the
  parent purchase receipt's `id` — the `machine_payment_evidence` row id of the
  purchase leg a fee call paid for. It joins to the receipt's `id`, not to
  `paymentId`, which is why the old name was wrong: `parentPaymentId` sat beside
  a `paymentId` that is a payment-intent id, so a join on the two names found
  nothing. `parentPaymentId` still maps the same value and is now
  `@deprecated`; it is kept because 0.13.0-alpha.0 shipped it, and removing it
  is a breaking change that needs its own release decision. Both keys are
  per-row: a backend that does not send one leaves it absent, never a
  fabricated null. Additive and optional on a type that is only returned, so
  existing consumers keep compiling. No update needed.

- **The merchant's own reason for refusing a paid retry is recorded and
  echoed (#4552).** x402 merchants have started saying WHY they refused: a
  verify-stage refusal returns `{"error": "<reason>"}` in the 402 body, a
  stock settlement failure carries it only in the `PAYMENT-RESPONSE` header
  (`errorReason`), and merchants from before x402-foundation/x402#3795 carry
  it only in `PAYMENT-REQUIRED` (`error`). A new total parser
  (`merchantReportedError`) accepts only a code-shaped value
  (`^[a-z0-9_]{1,64}$`) from the untruncated body, then falls back to those
  two headers, and never throws — it runs inside `recordRetryRejected`'s
  swallowing `try`, where a throw would silently drop the stranded-funds
  event. Both writers now record `details.merchant_reported_error` (the code,
  or `null`, never absent), and `reportMerchantOutcome` returns it as the
  optional `merchantReportedError` on `X402MerchantOutcomeReport`, which
  `haven_report_x402_outcome` echoes as `merchant_reported_error`. The value
  is merchant-claimed, never something Haven verified, and the handoff stays
  `haven_sweep_delegate` for every reason. `retry_body` is unchanged.
  Additive and optional on a type that is only returned, so existing
  consumers keep compiling. No update needed.

### Changed

- **The agent runbook says signup is passkey-only (#4675).** The account step
  and the signup hand-off script said "a passkey or a wallet"; signup offers a
  passkey, and a wallet joins an existing account's signer set later. The
  later-signer wording ("signs with their passkey or wallet") is unchanged.
  Wording only; no update needed.

- **The agent runbook's "If something breaks" section starts with the
  release-record link (#4746).** It now opens "Client out of date? What
  changed: [/releases](/releases).", where the link used to end the paragraph.
  A summarising fetch that kept only the paragraph's opening dropped the link,
  and the agent never reached `/releases`. `AGENT_CLIENT_UPDATE_SENTENCE` is
  unchanged. Wording only; no update needed.

## 0.13.0-alpha.0 — 2026-10-30

### Added

- **`PaymentStatusResult.merchantSettlementTxHash` names the recorded
  settlement transaction (#4530).** `haven_get_payment_status` already
  reported `merchantSettlementRecorded: true` when an EIP-3009 payment's
  merchant settlement was recorded and verified on-chain, but not WHICH
  transaction it recorded — so an agent could not confirm on that read that
  the hash it held was the one Haven had (the settlement sweep records one the
  agent never reported). The status read now carries
  `merchant_settlement_tx_hash`, mapped to `merchantSettlementTxHash`, under
  the same presence rule as the flag: present only when recorded, absent
  otherwise, never `null` and never the merchant's unverified echo. Additive
  and optional on a type that is only returned, so existing consumers keep
  compiling. No update needed.

- **The purchase correlation key reaches the SDK (#4534).** `reportX402MerchantOutcome`
  gains two OPTIONAL inputs: `purchaseGroupId` (1–128 chars — the merchant's own
  invoice/order id, or a caller-chosen group key when the merchant supplies
  none) and `merchantResponse` (the merchant's paid response body, from which
  the backend derives the group id through a small explicit per-merchant map
  and never stores the body). `HavenPaymentReceipt` gains `purchaseGroupId` and
  `parentPaymentId` — the merchant's invoice/order id every payment of one
  purchase shares, and, for a fee call, the purchase payment it paid for. Both
  are descriptive metadata on a document the accounting feed already produces:
  they authorize nothing, produce or consume no signature, and no spend
  decision reads them. A caller that supplies neither sends a byte-identical
  body to before, and an ungrouped payment is fed exactly as before with both
  receipt fields null. Additive and optional throughout. No update needed.

## 0.12.0-alpha.0 — 2026-10-29

### Added

- **`haven_list_receipts` rows carry the delivery verdict, the settlement
  scheme and the budget hash (#4469).** `HavenPaymentReceipt` gains six
  optional fields the receipts wire already carried and the SDK mapper used to
  drop: `settlementScheme` (`string | null` — raw text on the wire, no enum, so
  an unknown value is kept rather than erased), `budgetDelegationHash`
  (`string | null`), `deliveryQuality` (`'ok' | 'unusable' | 'partial' | null`),
  `deliveryNote`, `deliveryReportedAt` and `deliveryReference`. Each is set
  only when the backend sends the key, so a row from an older backend maps
  without it — absent stays absent, and a stated `null` stays `null`. Additive
  on a type that is only returned, so existing consumers keep compiling. No
  update needed.

- **`HavenApiError.failureCause` says why, where the status cannot (#4470).**
  The transport's own timeout (408) and status-0 errors — `fetch` threw, or
  the body was not JSON — carry `{ kind: 'no_answer', method }`. Nine sites
  that refused an answer they cannot use (no delegate address, no `sign_hash`,
  no expected-context binding, no `payment_id`, not an erc7710 settlement
  child, settle returned no `payment_header`, and the three retry-receipt and
  funding-leg `sign_hash` guards) and two payment-state throws carry
  `{ kind: 'deterministic' }`, through the new `HavenApiError.deterministic()`.
  `name`, `code` and `statusCode` are unchanged, so existing `instanceof` and
  status checks behave as before. The type is exported as
  `HavenApiFailureCause`.
- **The funding wait's two outcomes are typed (#4470).** ethers 6's
  `waitForTransaction` rejects on its timeout instead of resolving null, so
  that rejection escaped as a plain `Error`. It is now
  `FundingConfirmationUnknownError` (504: funding may have moved), and a
  reverted funding transaction is `FundingRevertedError` (502). Both extend
  `HavenApiError`.

- **A warning code for a quote on an ENDED budget (#4458).** In this package,
  `AgentPaymentWarningCode` gains `QUOTE_BUDGET_ENDED`. The hosted server
  (`@haven_ai/mcp-server`, deployed rather than published) is what emits it, as
  follows. When the quote-time
  budget pre-check answers the typed 403 `delegation_expired` — the agent's
  only budget for the token has ENDED — the quote now reports
  `budget_check.sufficient: false` (so `safe_to_continue` is false on
  `haven_quote_x402`) with a warning naming the end date and the owner's next
  step, instead of failing open as an unavailable check. The catalog prepare
  preflight answers the same condition as `sufficient: false` with the same
  words, and the shared error normaliser maps it to `DELEGATION_EXPIRED` with
  the owner-sets-a-new-budget reason rather than the over-budget "wait for the
  period to reset" one. Additive: an older backend never emits the code, and
  the on-chain policy remains the actual gate. No update needed.

- **`getAgentSummary()` names the ENDED budget, not just the spent one (#4352).**
  The allowances read gains `budget_ended_at` (the latest ended budget's
  expiry, ISO 8601; `null` when no budget has ended or on an older backend)
  and the summary gains `budgetEndedAt`: set only when readiness is
  `needs_approval` because the agent's only budget(s) have ENDED — waiting
  will not help, the guidance says to ask the owner to set a new one. The
  readiness values are unchanged (`ready` / `needs_approval` / `revoked`), so
  nothing that switches over them breaks. The runbook, skill text and
  `haven_get_agent` description now give `needs_approval` its three causes.
  No update needed.

- **`getAgentSummary()` tells a spent budget from no budget (#4355).** Each
  allowance row gains `nextRefillAt` (ISO time of the next period refill;
  `null` when the budget ends before it would refill, or on an older backend),
  and the summary gains `budgetRefillsAt`: set only when readiness is
  `needs_approval` because every live budget is spent for its period. The
  readiness values are unchanged (`ready` / `needs_approval` / `revoked`), so
  nothing that switches over them breaks. The runbook, skill text and
  `haven_get_agent` description now give `needs_approval` its two causes
  instead of "nobody approved yet" for both. No update needed.

### Changed

- **A settlement report that got no answer is `retryable`, not `refused`
  (#4470).** `reportSettlementEvidence` (and the local retry's settlement
  report) classed a timeout, a `fetch` failure, a non-JSON body and any 408 as
  `refused` — which the hosted tools word as "the hash does not match this
  payment on-chain", a claim nothing checked. They are now
  `{ outcome: 'retryable', statusCode }`. Only the backend's own 503 is
  re-attempted inside the call; a non-answer is returned at once.

- **The skill text says which quote checks the budget (#4345).** It used to
  tell every agent that the quote checks its remaining budget; only the hosted
  `haven_quote_x402` does. The local `@haven_ai/mcp` quote checks only a price
  the agent states (`expected_amount`), and the budget is checked when the
  agent pays. Wording only; no API change. No update needed.

- **The agent runbook says a budget ends on a date (#4350).**
  `HAVEN_AGENT_RUNBOOK_MD` now tells the agent that its budget ends on a date the
  user chose (30, 90 by default, 180 or 365 days out), that the end is enforced
  on-chain, and that the agent should ask its user to renew the budget once it
  ends. Wording only; no update needed.

- **The skill text names the agent folder by its wiring slug (#4396).** The
  local-runtime paragraph of `HAVEN_SKILL_MD` now names
  `~/.haven/agents/<slug>/agent.json`, where `<slug>` is the wiring name of the
  `haven-<slug>` pair. Only a `--bare` run, or a `--replace` without `--name`,
  names the folder by the agent id. Wording only; no update needed.

- **Type-level changes for code that builds SDK objects by hand (#4352,
  #4355, #4458). BREAKING only for TypeScript code that constructs these types
  itself or switches exhaustively over the code union.** New required
  fields: `nextRefillAt` on `HavenAllowance` and `HavenAgentAllowanceSummary`;
  `budgetEndedAt` on `HavenAllowanceSummary` and `HavenAgentSummary`; and
  `budgetRefillsAt` on `HavenAgentSummary`. Also,
  `AgentPaymentWarningCode` gains `QUOTE_BUDGET_ENDED`. Code that only reads
  them is unaffected. A hand-built object (a test mock) adds the fields as
  `null`; an exhaustive `switch` adds the case. No update needed to keep
  paying.

## 0.11.0-alpha.0 — 2026-10-23

### Changed

- **Without `merchantEgress`, the transport follows redirects itself, and a hop to another origin keeps credentials and payment headers at the origin they were sent to (#4257).** The default path (the SDK, the local MCP, connect and embedders) left redirects to the platform, which on a cross-origin hop drops `Authorization`, `Proxy-Authorization` and `Cookie` (and, on a hop it rewrites to GET, the body headers) but forwards other caller headers. An `X-Api-Key`, a `PAYMENT-SIGNATURE` / `X-PAYMENT` header and other caller headers reached the new origin, and an `https` → `http` hop sent them in clear. A 307/308 also re-sent a POST body there, and an MCP `tools/call` body carries the payment in `_meta["x402/payment"]`. Now:
  - A cross-origin hop carries only the #4244 allow-list (`accept`, `accept-language`, `user-agent`, `x402-wallet`). Caller auth headers no longer follow a redirect to another origin.
  - A paid request is never re-sent to another origin: on the paid delivery (`deliverPayment`), or a body with an x402 payment in `_meta` (a string body, a UTF-8 `Uint8Array`/`ArrayBuffer` body, or a JSON-RPC batch with any element carrying it; an unreadable body is not treated as paid), a cross-origin redirect that keeps the body (a 307/308, or a 301/302 on a method other than POST) is refused mid-flight with `MerchantEgressRefusedError` (`refusal: 'redirect_cross_origin_body'`, `beforeRequest: false`, `redirectStatus`). Every other request, such as MCP `initialize`, quote probes or a plain `fetch` POST, follows that redirect with its body as before, with the headers reduced.
  - A refused paid delivery is the funded, undelivered state. `MerchantCompletion.retryRequest` records it as `merchant_retry_rejected_after_payment` (`retry_status` = the redirect status; `retry_body: null`; `details.refusal` plus `details.redirect_location` when the refusal names a redirect target, or `details.refused_url` when it stopped at the answering URL). The same applies to every refusal raised after the request was sent, including the policy refusals when an embedder sets `merchantEgress` on the local completion. `MerchantEgressRefusedError` gains three optional fields: `redirectStatus`, `redirectTarget` (set only when `url` is the redirect target) and `settlementScheme`; its inherited `paymentId` is now filled in. The completion re-throws the refusal with `paymentId` and `settlementScheme` set. Its message is worded for each refusal reason, says the payment header (and body, when there is one) reached the first URL, and says not to pay again.
  - Everything else keeps the platform's behaviour: 20 hops (`NO_POLICY_MAX_REDIRECTS`); the Fetch spec's rewrite (a 301/302 rewrites only a POST; a 303 rewrites everything but GET/HEAD); a 3xx without `Location` returned as the answer; a non-HTTP(S) `Location` failing with a `TypeError`; and a caller's `redirect: 'manual'` / `'error'` passed straight through.
  - For embedders with a custom `fetch`: it is now called once per hop with `redirect: 'manual'`, and must return the real 3xx response (with its `Location`) instead of following it itself. A followed response reports `redirected: false`.
  - No update needed: SDK and local-MCP callers get this by upgrading.

- **`HavenCatalogEntry.source` gains a third value, `'bazaar'` (#4245). BREAKING only for TypeScript code with an exhaustive `switch` over `source`.** It marks catalog rows the x402
  Bazaar discovery cron wrote (seller-asserted, no operator review). A consumer with an exhaustive
  `switch` over `source` must add the case; `discoverTools({ verified: 'operator' })` already excludes
  these rows, no update needed.
- **Under `merchantEgress`, a redirect to another origin no longer carries the caller's headers (#4244).** The manual GET-redirect follower re-sent the original request headers on every hop, so an `Authorization`, `Cookie`, API key or payment header supplied for one merchant reached any origin that merchant redirected to. A hop that changes origin (scheme, host or port) now carries only `accept`, `accept-language`, `user-agent` and `x402-wallet`; once dropped, headers are not restored on a later hop. Same-origin redirects are unchanged. No update needed for the hosted path, which takes the change on deploy. The path without a policy gets the same rule in #4257, above.

- **The local EIP-3009 settlement-evidence report is retried while Haven
  answers `retryable` (#4215).** On the local path (`fetch`,
  `payX402Quote`, `resumeX402Payment`), the merchant's settlement report in
  `MerchantCompletion.retryRequest` is re-posted — same body — while Haven
  answers 503 `settlement_unobservable`, on the existing
  `EVIDENCE_RETRY_DELAYS_MS` schedule: four attempts over ~7 s of backoff.
  This adds worst-case latency to a completed local purchase of up to 7 s of
  backoff plus 3 round trips, each bounded only by `requestTimeout` (30 s).
  Any refusal (a 409, the `settlement_proof_header_missing` refusal, a
  validation error, a transport failure with no HTTP status) is still one
  attempt, the outcome stays swallowed, and the caller-visible result of a
  completed purchase does not change. The hosted path keeps its one-attempt
  report (D2) and its retryable handoff (D1). Local `@haven_ai/mcp` and
  `@haven_ai/connect` runtimes pick this up only through their own releases
  (both pin `@haven_ai/sdk` exactly).

- **The agent runbook says "a passkey", never a platform name (#4168).** Step 1
  of the sequence and the signup hand-off script in `HAVEN_AGENT_RUNBOOK_MD`
  drop "(Face ID / Touch ID)" after "a passkey", following the copy rule that
  user-facing text names the passkey only. Wording only; no API change, no
  update needed.

- **Hosted paid calls now accept a merchant answer whose `PAYMENT-RESPONSE`
  header carries no transaction beside a `_meta` settlement that has one
  (#4120).** The post-funding merchant-answer decision is now one shared
  module (`merchant-answer.ts`) behind both `completeX402MerchantCall` and the
  local retry, and it uses the local hash rule on both paths: the header's
  transaction when it carries one, otherwise the
  `_meta["x402/payment-response"]` transaction. Hosted callers therefore get,
  on that input, what local callers always got: an `isError` answer beside a
  `_meta` settlement is delivered as evidence instead of
  `MERCHANT_REJECTED_AFTER_FUNDING`; without `isError` the result carries the
  `_meta` settlement hash, the merchant's settlement is reported to Haven
  (#3764), and an erc7710 completion anchors its evidence on it. Nothing here
  requires a client update to keep paying. A 200 `text/plain` `isError` answer
  is still rejected on the hosted path and accepted on the local path
  (unchanged, per caller).

- **EIP-3009 settlement reports carry the payment header again (#4061).** Since
  #3925 the backend records an agent-reported EIP-3009 merchant settlement only
  when the report carries the payment header that was sent to the merchant. The
  SDK posted that header with its funding report but not with its settlement
  report (#3764), so on a current backend those settlement reports were refused.
  Both paid-retry paths (`completeX402MerchantCall` and the local retry) now
  send it. `reportSettlementEvidence(paymentId, settlementTxHash, options)`
  takes an optional `options.paymentHeader` and forwards it as
  `paymentProofHeader` with the names `x402PaymentHeaderNamesSent` derives.
  `EvidenceReportOutcome`'s `refused` arm gains an optional `errorCode`, the
  backend's `error_code`. Today that is only `settlement_proof_header_missing`:
  report again with the header. The shared `reportSettlementEvidence`
  description and the haven-pay skill's plain-HTTP paragraph tell agents to
  pass `payment_header`. No update needed to keep paying. Until you update,
  your settlement reports are refused, so receipts show only the funding
  transaction.

- **`MerchantEgressRefusalReason` gains `'redirect_cross_origin_body'` (#4257).
  BREAKING only for TypeScript code with an exhaustive `switch` over it.** It is
  the refusal value the #4257 entry above describes; add the case. No update
  needed to keep paying.

- **A plain tool error after funding is a rejection, never a settlement
  (#4062).** When a merchant answers the paid retry with `isError: true` and
  carries neither a payment challenge nor a settlement transaction (no
  `PAYMENT-RESPONSE` hash, no `_meta` settlement transaction), both paid-retry
  paths (`completeX402MerchantCall` and `MerchantCompletion.retryRequest`) now
  treat it as the merchant rejecting after funding:
  `MERCHANT_REJECTED_AFTER_FUNDING`, never `settled: true`. On the local
  `retryRequest` path the rejection-after-funding message now adds that the
  merchant may still settle late, so check the payment status before sweeping
  the delegate. A tool error
  beside a settlement transaction is still delivered as evidence (#4120,
  above). No update needed.

- **Warning codes and skill text for quote-time stops (#3967). BREAKING only
  for TypeScript code with an exhaustive `switch` over
  `AgentPaymentWarningCode`.** The stops themselves run in the hosted quote
  and, for price only, the local `haven_quote_x402`. `AgentPaymentWarningCode`
  gains `QUOTE_EXCEEDS_REMAINING_BUDGET` (the quoted amount does not fit the
  agent's remaining budget) and `MERCHANT_REPORTED_DENIAL` (the merchant
  reported a denial on one of its payment options; informational).
  `precheckBudget()` takes an optional `recordRefusal` (default `true`; quote
  surfaces pass `false`, so a quote writes no refusal row). The
  haven-pay skill tells agents to pass `expected_amount` when the price is
  stated up front and to stop when a quote returns `safe_to_continue: false`.
  Additive; the on-chain policy stays the gate. No update needed.

- The `checkFunds` / `haven_check_funds` description says a `false` result means the
  account holds less than the checked amount ("short"), not that it is empty
  (#4079). Text only; no update needed.

- The `discoverTools` / `haven_discover_tools` description no longer calls
  every catalog row curated: rows come from any source, and Bazaar rows are
  seller-asserted (#4245). Text only; no update needed.

- Doc-only (#4023): `delegate-account.ts`'s salt comment now states precisely
  what the package derives — DELEGATE accounts, always at the literal zero
  salt. Haven's USER accounts gained per-account deploy salts
  (epic #4022 slice S1) on the backend's `smart_accounts.deploy_salt`; that
  salt never flows through this package, and no client update is needed.

- Against an older backend that sends no `is_live`, the agent summary's
  task-budget list now drops an expired `closing` task budget too (#3923), as
  the backend has since #3773. A current backend already omits it, so nothing
  visible changes there. No update needed.

- The agent summary's client-side task-budget filter follows the backend's new
  `is_live` flag (#3922) instead of restating the rule. Against a current
  backend nothing visible changes: `status=live` already returns only live
  rows. `HavenTaskBudget` (and `haven_get_task_budget`'s result) gains an
  optional `isLive`. Against an older backend that sends no `is_live`, the
  list is derived exactly as before. No update needed.

## 0.10.0-alpha.0 — 2026-10-14

### Changed

- EIP-3009 merchant headers minted by the SDK now carry an EIP-3009 nonce
  derived from the Haven payment id — `keccak256(utf8("haven-x402-payment-nonce:") || utf8(payment_id))`,
  the shared `deriveX402PaymentNonce` on the edge surface — instead of the x402
  library's random draw (#3888). That makes the merchant's settlement
  attributable by the payment itself: Haven's backend finds the token's
  `AuthorizationUsed(delegate, derived nonce)` log and records the verified
  settlement even when the agent never reports it. The signed typed data is
  still the library's own (the nonce is overwritten on the unsigned payload
  `preparePaymentHeader` built). A header minted without a payment id keeps
  the random nonce and today's behaviour, so no update is needed — but a
  signer without this change leaves its settlements as undetectable as
  before. A fixed nonce also closes the #3475 re-pay hazard: a resumed
  payment re-signs the SAME nonce, so a settled payment is refused as
  already used instead of paying twice.

### Added

- `getAgent()`, `getAgentSummary()` and `getAllowances()` carry `supersededBy`
  (#3772): `null`, or — when a Connect `--replace` on the agent's machine retired
  this agent and reported it — `{ replacementAgentId, supersededAt, warning,
  nextAction: "stop_and_tell_user", nextToolOmittedReason }`. The warning tells
  the agent that its session is still running as the replaced agent, to restart,
  and to have the user remove the old agent, which keeps any budget it still
  holds until then. Warning only: nothing is paused or revoked. An older backend
  that sends no `superseded_by` reads as `null`. The field is required on the
  two types, so code that builds `HavenAgent` / `HavenAllowanceSummary` objects
  by hand (test mocks) adds `supersededBy: null`.

- `HavenCatalogEntry.assetTransferMethods` (optional, additive): the x402 transfer methods a catalog merchant last advertised, as the catalog stores them (`"eip3009"`, `"eip3009,erc7710"`; `null` until probed; absent against a backend that does not send it). New `catalogFundingLegExpected(methods)` turns it into the discovery hint `true | false | "unknown"` (#3839). The `discoverTools` description gains one sentence on how to use that hint.

### Changed

- The haven-pay skill now prefers a merchant sign-in session over paying call
  by call (#3838): before a multi-call flow to a merchant that documents or
  offers a SIWX sign-in session, the agent signs in first (unsigned sign-in
  request → `haven_sign_siwx` on the 402's `sign-in-with-x` extension), makes
  the waived calls itself with the `SIGN-IN-WITH-X` header — never passing the
  merchant session token to `haven_quote_x402` / `haven_pay_x402_quote`, whose
  unpaid probe refuses a 200 — and pays only where the merchant still charges
  (Bitrefill: `invoice/pay`). The safety rules are unchanged (sign at the final
  URL after redirects; never forward the header or a session token across a
  redirect), and the fallback is pinned: a signer without `haven_sign_siwx`
  (older than 0.9.0-alpha.0) or a refused sign-in pays each call normally. The
  `haven_pay_x402_quote` tool description is rewritten in lockstep, byte-neutral
  against its ratchet. Text-only. No update needed.
- `MERCHANT_NOT_READY`'s code description (published as `x-enumDescriptions`) and the `haven-pay` skill say an out-of-gas refusal (`reason_code: settlement_wallet_out_of_gas`) needs the merchant's operator to top up its settlement wallet before any retry succeeds, rather than "often transient" alone (#3834). The code, its wire shape and `retry_with_new_quote` are unchanged.
- The published `haven-pay` skill carries the stale-tool-list reconnect rule
  (#3816): every hosted result now carries `contract_fingerprint` and
  `server_version` at the top level of its JSON, and when a result's
  fingerprint differs from the one in the server instructions the client
  loaded — or a `next_arguments` doesn't fit the loaded schema of the hosted
  tool it names — the tool list is stale: reconnect or restart the session,
  never hand-build or reshape a payload to fit. An in-flight payment keeps its
  `payment_id` and resumes through `haven_get_payment_status` /
  `haven_resume_x402_payment`; never pay again. Installed skill copies refresh
  only on reinstall. No update needed.

- `AGENT_CLIENT_UPDATE_SENTENCE` says a connector `upgrade_command` may name
  the agent's pair with `--name <slug>` (#3799, backend-sourced suffix): an
  agent on a multi-agent machine runs the update as one command. The runbook
  copies were regenerated in lockstep (cli + frontend step files).

## 0.9.0-alpha.0 — 2026-10-09

### Added

- **The SDK reports the merchant's EIP-3009 settlement hash it already holds (#3764).** On an ACCEPTED merchant answer to a payment WITH a funding leg — hosted `completeX402MerchantCall` and the local paid retry (`fetch`, `payX402Quote`, `resumeX402Payment`) — the settlement parsed from the `PAYMENT-RESPONSE` header (or the native MCP profile's `result._meta["x402/payment-response"]`) is now posted as a SECOND `/machine-payments/evidence` report right after the funding one, so Haven records the transaction the merchant shows (`machine_metadata.merchant_settlement_tx_hash`, #3475). Exactly ONE attempt, no backoff (D2): a retryable answer is the hosted tools' handoff problem, never a client-side wait. The post is gated on a well-formed (`0x` + 64 hex), non-zero hash DIFFERENT from the funding hash (case-insensitively) — a missing, malformed, zero, or equal hash posts nothing, and the #2117 no-invented-hash rule still holds. `completeX402MerchantCall`'s result gains an additive `settlementEvidenceOutcome`; `evidenceOutcome` keeps its meaning (the funding/anchor outcome). The outcome is swallowed on the local path by design — the local receipt already shows the settlement. No update needed.

- **`HavenClient.findX402IntentByIdempotencyKey(key)` (#3739).** A read-only lookup of the calling agent's x402 intent by idempotency key (`GET /x402/by-idempotency-key/{key}`), returning `{ paymentId, status, settlementScheme, resourceUrl, expiresAt, windowOpen, taskBudgetId, amountAtomic, asset, network }`, or `null` when there is none (404). The hosted pay tool's request mode uses it to answer a replay before re-probing a merchant. No update needed.
- **Optional `HavenClientConfig.merchantEgress` — a string-level merchant-egress policy for embedders that need one (#3747).** When set, every merchant request (and every redirect hop) is checked against `assertUrl` before it connects; GET redirects are followed `redirect: 'manual'` with every hop re-checked up to `maxGetRedirects` (a redirect on any other method is refused); response bodies are capped WHILE being read, never buffered past the cap (`maxResponseBytes`, or the per-use `responseByteCaps`); and `timeouts` set per-use budgets (`quote`, `mcpSession`, `discovery`, `delivery`). Absent — the SDK, local-MCP and embedder default — behaviour is unchanged byte for byte. `strictMerchantEgressPolicy()` ships the hosted policy (https-only public hosts — no IP literals, no `localhost`, no single-label or `.internal`/`.local`/`.localhost`/`.test`/`.invalid`/`.example` names — 15s probes, 5s discovery, 300s paid delivery, per-use while-reading byte caps (256 KiB quotes/session, 64 KiB discovery, 5 MiB paid delivery), 3 hops); `createHostedHavenClient` installs it. A refusal raises `MerchantEgressError` subclasses (`MERCHANT_EGRESS_REFUSED` / `MERCHANT_EGRESS_RESPONSE_CAP`) carrying `beforeRequest`, so a refusal during PAID delivery is recognisable as the verify-then-sweep state. This is network policy, never spend control — the on-chain allowance stays the real control. Accepted residual (owner, 2026-10-07): a public name whose DNS answer points at private space is not blocked (that is #3742–#3744).

- **`HavenAllowance.fundsCoverRemaining` — whether the account's balance can back that row's whole remaining budget (#3731).** Every `allowances[]` row on `getAllowances()`, `getAgentSummary()` and the `get_agent`/`get_allowances` tools now carries the field: `false` means the account cannot back that row's WHOLE remaining period budget — a heads-up to mention to the user, never a refusal and never proof the next payment fails (a budget above the balance is a normal setup; an owner may top up weekly); `null` means unverifiable (the chain read failed, or the remaining figure was not read live); the key is absent on the wire when the remaining is 0. Rows for one token are compared alone — two `true` rows do not mean both are backed at once. Never a balance figure. `spend_authority_readiness` keeps its value set: `ready` stays an authority signal, unchanged by coverage. Any non-boolean wire value (including an absent one on an older backend) maps to `null`, never `undefined`.

### Changed

- **The haven-pay skill splits the step after a plain-HTTP merchant retry by scheme (#3774).** On EIP-3009 the agent reports the outcome with `haven_report_x402_outcome`, as before; on erc7710 it records the merchant's settlement with `haven_report_settlement_evidence` (the `transaction` from `PAYMENT-RESPONSE`), and the text now says the outcome report does not apply there, and that a refused erc7710 retry is checked with `haven_get_payment_status` before any re-quote. Text-only. No update needed.
- **The haven-pay skill pays an arbitrary x402 paywall from the request (#3739).** On the hosted tools, the agent now calls `haven_pay_x402_quote` with the quote's `next_arguments` (`url`, `method`, `headers`, `body`, a cap and an `idempotency_key`) and no `payment_required`; Haven fetches the challenge itself, so nothing is copied. Copying `payment_required` verbatim stays as the rule for the other mode. Text-only. No update needed.
- **The haven-pay skill's leaked-credential guidance names the real remedies (#3722).** It used to tell the agent to have the user "pause or revoke" the agent; neither ends a leaked key's on-chain authority (pause blocks payments through Haven only, and revoke is a status flip). The section, now headed "If the credential may have leaked", says: Replace signing key (the old budget is revoked on-chain and a new one issued), or Stop budget / Remove agent… to stop all spending, and that the signing key also controls funds already in the agent wallet, which ending the budget does not recover. Text-only; no method or type changed. No update needed.
- **The `haven-pay` skill covers a harness with several Haven pairs (#3738).** Act as one agent per task, ask which when the user has not said, keep every signer call inside the pair of the hosted server called (`haven-<slug>` with `haven-signer-<slug>`, bare `haven` with `haven-signer`, Codex `haven` with `haven_signer`), and confirm by identity — `haven_get_agent`'s `id` and `delegateAddress` against the identity the signer states. No update needed.

### Fixed

- **`verifyPaymentReceipt` accepts the receipt endpoint's wrapped response as-is (#3723).** `GET /payments/{id}/receipt` (and `HavenClient.getReceipt`) return `{ receipt, verification }`, but the verifier looked for `authorization` at the top level, so passing that response unchanged answered `not_a_signed_receipt`. When the top level carries no `authorization` and `.receipt` is a non-null object, the bundle inside is verified — one level only, no recursion. The wrapper's `verification` is never read (it is Haven's own self-check, not offline evidence), and a `haven_list_receipts` row — bare or wrapped — still answers `not_a_signed_receipt`.
- **"ready means you can pay" copy corrected, and an underfunded prepare is no longer misdiagnosed as a caveat revert (#3731).** The bundled guidance (runbook § How to verify, the skill bundle, the setup prompt) now says readiness is authority: `ready` says a budget is live, not that money is there, and `funds_cover_remaining: false` is a heads-up to mention, not a refusal. The `PREPARE_REVERTED` guidance gains a funding branch: when the failure body carries `revert_cause: "insufficient_balance"` (the token's own `ERC20: transfer amount exceeds balance` revert — the wallet is short), tell the user the account needs funds and the payment can be re-made once funded; only for any other revert does the caveat text apply. Text-only; no API shape changes beyond the new field.

### Added

- **The haven-pay skill covers an x402 payment URL that another tool hands back (#3735).** When a merchant's own MCP or API returns a link to pay beside a deposit address, the skill now tells the agent to quote the exact request (`method`, `headers`, `body` as a JSON string, and `Content-Type: application/json` on a JSON POST), to repeat it on its own paid retry, to copy `payment_required` verbatim, to prefer the x402 URL, to pay exactly one route, and to check delivery in the merchant's tool. The skill's front-matter `description` names the case so it loads before any 402 is seen. The shared no-compatible-option refusal now says when the merchant offered only a non-`exact` scheme (for example `upto`) and that a missing body or `Content-Type` is the likely cause. Text-only: no method, type or selection behaviour changed. No update needed.
- **`x402RetryHeadersFor(paymentHeader)` — the ready-made retry headers beside the live name rule (#3727).** `{ <name>: <header> }` for every name `x402PaymentHeaderNamesFor` puts on the wire for that payload (both `PAYMENT-SIGNATURE` and `X-PAYMENT` on eip3009, `PAYMENT-SIGNATURE` only on erc7710), exported from the barrel and from `@haven_ai/sdk/edge` so the signer's one-shot results build them from the same rule. The hosted `haven_report_x402_outcome` schema also gained the optional settlement-evidence input (`settlement_tx_hash` / raw `payment_response` header) — additive tool-input fields behind the same `POST /machine-payments/evidence` verification seam; no SDK call signature changed. No update needed.

## 0.8.1-alpha.0 — 2026-10-07

### Added

- **The setup prompt's command-modification rule permits a third change: the re-run a `wiring_collision` refusal asks for (#3689).** `AGENT_COMMAND_MODIFICATION_SENTENCE` allowed only `--json` and one `--runtime` retry, so after a user answered a collision relay with "add alongside" or "replace", the prompt that authorised the command forbade the `--name` / `--replace` re-run the connector told the agent to make, and an agent harness could block it. The agent may now re-run once with the one flag its user chose, keeping any earlier change; a refused re-run is relayed, never retried. It never picks the flag itself. `AGENT_NETWORK_ACCESS_SENTENCE` now ends "not a command modification", and the bundled runbook calls the rule "the command-modification rule". Text-only change to the copies `haven guide` / `/for-agents.md` serve and the setup prompt; no SDK method, no API change. No update needed.
- **The bundled agent runbook's "If something breaks" section names `haven feedback submit "<text>"` (#3597).** It needs `haven login`, and the sentence repeats the rule never to put a credential in that text. Text-only addition to the copy `haven guide` / `/for-agents.md` serve; no SDK method, no API change. No update needed.

## 0.8.0-alpha.0 — 2026-10-05

### Fixed

- **`PostPurchaseAllowanceSummary` (the settled-x402 `allowance` block) spells its figures like `haven_get_agent` (#3464).** The block now also emits `remainingAtomic`, `remainingDisplay`, `resetPeriodMin`, `tokenSymbol` and `tokenAddress` — the same names and values `allowances[]` reports (optional on the exported type, always emitted at runtime). The snake_case keys (`remaining_atomic`, `remaining_display`, `token_symbol`, `token_address`, `reset_period`) stay, now marked `@deprecated`, for one deprecation window. `remaining_display` is now always present — it comes from the one shared `formatRemainingDisplay`, so an unknown-decimals token gets the explicit atomic label instead of the field being omitted. **BREAKING (#3464) only for TypeScript code that compares the block's `rail` to `'legacy'` or its `source` to `'allowance_module'`:** both unions narrowed to `'delegation'` / `'active_delegations'` because the other values were unreachable (retired-rail accounts are refused with 410 before the summary is built), so no payload changes at runtime; a retired-rail agent now yields the `unavailable` summary rather than a rail-labelled one.

- **Explorer links on Base Sepolia point at Base Sepolia (#3638).** The explorer link on payment, sweep and x402 receipt results used to fall back to mainnet `basescan.org` for any chain but 8453 and 100, so a Base Sepolia transaction linked to the wrong network. It now uses `sepolia.basescan.org` for 84532. A chain Haven does not run gets no link — including chain 100, which loses its gnosisscan link (Gnosis is not a Haven network, epic #3634) — and a `PaymentResult.explorerUrl` / `merchant.settlementExplorerUrl` without a link stays `null`. No update needed.
- **Chain 100 leaves the x402 helpers (#3638, epic #3634). BREAKING only for code that resolves chain-100 tokens or picks `eip155:100` through `selectPaymentOption`.** `selectPaymentOption` no longer selects an `eip155:100` option (the SDK's own payment paths already refused one, through `selectStandardPaymentOption`), and `resolveTokenFromAddress` / `resolveTokenBySymbol` no longer know xDAI, EURe or USDC.e. `resolveTokenFromAddress` with a `network` now resolves only in that network's table: an unregistered network gives `null` instead of another chain's decimals. Paying on Base and Base Sepolia is unaffected. No update needed.

- **A refused settlement-evidence report carries the backend's `reason` (#3529).** The `refused` arm of `EvidenceReportOutcome` (the result of reporting a settlement hash through `MerchantCompletion`) gains an optional `reason?: string` — the backend's own sentence from the evidence 409 body (a 503 goes to the `retryable` arm, never `refused`), present only on the eip3009 settlement-report refusal (a payment whose funding leg is already confirmed) and absent, never empty, on every other refusal and on a backend that predates the field. Read presence as the signal; do not infer it from `statusCode` or the payment's status. The `report_settlement` tool description now names the hosted `SETTLEMENT_NOT_RECORDED` code (refusal_reason present: funding confirmed, hash not accepted, do not retry). Additive; no update needed.
- **Tool descriptions and the `PaymentRequest.token` JSDoc no longer offer Gnosis Chain (#3632).** Gnosis Chain (chain 100) is not a Haven network. The `make_payment` and x402 tool descriptions now name USDC only, on Base (`eip155:8453`) and Base Sepolia (`eip155:84532`), and the README's networks table and examples follow. Description and JSDoc text only: no schema, field or enum changes, and no update needed.
- **The agent skill names `PREPARE_REVERTED` (#3609).** The backend's delegation-rail prepare 502 is now typed — `prepare_reverted` when the redemption reverted in execution (with `refusal_reason`, a decoded `revert_reason` and bounded `details`), `prepare_failed` otherwise, including an ERC-4337 `AA` validation failure that can clear on its own — and the hosted MCP maps the first to `PREPARE_REVERTED` with a stop step instead of "retry once". `HAVEN_SKILL_MD`'s failure-handling list gains the matching bullet. Read-only copy, no update needed.

- **Three agent-runbook cross-references reworded for the new step files (#3596).** `HAVEN_AGENT_RUNBOOK_MD` is now also served as small, linked step files at `/agent-skills/<step>.md`, byte-sliced at `## ` boundaries. Step 1's "run the connector command in that prompt (below)" assumed the "What you run" section was still adjacent once split, and now names it; "If you cannot open a browser"'s "Steps 1-3 are links" named step numbers defined in an earlier section with no gloss of what they are, and now carries one (account, funding, budget), dropping a trailing ", as above"; "Budget changes later"'s "the setup above" now names "The sequence". No sentence constant, tool, schema or hand-off shape changed — read-only copy, no update needed.

### Added

- **Task budgets report what the chain still allows (#3501).** `HavenTaskBudget` (and `RawTaskBudget`) gain optional `spentAtomic` / `remainingAtomic` (`string | null`) and `remainingIsFromChain` (`boolean`), preserved exactly as the backend sends them: present on reads of an open budget, `null` when the on-chain read failed (never the full cap), absent when the response did not read the chain. `HavenTaskBudgetSummary` rows in `getAgentSummary().taskBudgets` gain non-optional `spentAtomic`, `remainingAtomic`, `remainingIsFromChain` and `remainingDisplay` (`string | null`, e.g. `"0.001 USDC"`, null exactly when `remainingAtomic` is). Against an older backend the summary degrades to nulls and `remainingIsFromChain: false`. Additive; no update needed.

- **`PaymentStatusResult.submissionOutcomePending` (#3564).** `getPaymentStatus()` reports `true` while a payment's submit is receipt-unconfirmed and not yet reconciled from the chain (the backend now keeps such a payment `submitted` and resolves it in the background instead of booking it `failed`). Absent — never `false` — on every other status; an older backend omits it. No new phase. Additive; no update needed.

- **`createIntent()`'s `PaymentIntent` gains `recipient.class` (#3531).** `'previously_paid'` when this agent has any prior CONFIRMED payment (any rail, any token) to the exact recipient address on this chain, `'new_address'` otherwise — advisory only, history-only (this agent's own confirmed payments, nothing about the owner's accounts or contacts), never consulted by signing or policy. Absent against an older backend. Additive; no update needed.

- **`PaymentStatusResult.failureReason` (#3494).** `getPaymentStatus()` now additionally reports a bounded, redacted cause on a `failed` payment — present (possibly `null`, when no message was recorded) only when `status` is `'failed'`, absent on every other status. An older backend simply omits it. Additive; no update needed.

- **A direct payment's status now reports its own `idempotencyKey` (#3494, backend-only change — no SDK code change).** `getPaymentStatus()` on a direct (non-x402/non-mpp) payment previously answered `idempotencyKey: null` even when the send call passed one — the field is now populated from the stored `send_idempotency_key`. An older backend still answers `null`; `payment-mappers.ts` already read `idempotency_key` generically, so this applies automatically once the backend ships it, with no SDK release needed (unlike `failureReason` above, which DOES need this SDK's mapper). No update needed.

- **`submitSignature()` (`POST /payments/:id/sign`) can now fail with six typed `error_code` values on the thrown `HavenApiError.body.error_code` (#3494), instead of one untyped bundler failure: `submission_outcome_unknown` (the UserOp's receipt wait itself failed — it may have landed even though Haven recorded the payment as failed; do NOT call `getPaymentStatus()` as confirmation it did not settle, since this payment_id is already `failed` and will answer that forever — check the account's real activity or the `user_op_hash` on the body on a block explorer before paying again), `signature_rejected` (AA24 only — update the signer, then build a NEW payment), `account_validation_failed` (a different ERC-4337 AA2x validation failure, not a signer cause — build a new payment), `task_budget_exceeded` / `delegation_budget_exceeded` (the same shape the create-time 403 already carries — `asset` on `delegation_budget_exceeded` only), and `onchain_execution_failed` for everything else, including a submitted UserOp that executed and reverted on-chain (a confirmed, no-funds-moved outcome). `error.body.details` on the four non-budget codes is now bounded (300 characters plus an ellipsis, or `null`) rather than the full bundler/viem failure text. No method signature changed; this documents the body shape a caller catching `HavenApiError` can now branch on. No update needed.

- **Budget scope and the paying budget in account reads (#3518).** `HavenAllowance` rows gain `delegationHash`, `recipientAddress` (the recipient pin, or `null` for an open budget), `merchantId` and `reservedHavenAtomic`, so a merchant-locked budget can be told apart from an open one before paying. `HavenBalanceCoverage` gains `budgetRecipientAddresses` when `budgetRemainingAtomic` is "0" only because the agent's budgets for the token are all merchant-locked. `PaymentStatusResult.budgetDelegationHash` names the budget that paid. `getPostPurchaseAllowanceSummary()` now reports the figure of THAT budget, and answers unavailable (an `ALLOWANCE_CHECK_UNAVAILABLE` warning, `allowance: null`) when the paying budget is not one of the agent's own (a sub-budget payment, or a re-key between pay and settle) instead of reporting the first budget for the token. `precheckBudget()` scopes its compare to `merchantTo` the way the payment selects its budget; with no `merchantTo` and only merchant-locked budgets it now rejects with 409 `budget_requires_recipient` — repeat it with `merchantTo`. Additive fields; no update needed.

- **`getAgentSummary()` task budgets carry their lifecycle `status` and `isExpired`, and list only live rows (#3518).** Closing rows are always listed; unexpired pending and open rows are listed; closed and expired rows are omitted (read one by id with `getTaskBudget()`). The list is read with `GET /task-budgets?status=live`, falling back to `status=all` (filtered the same way) against an older backend. **BREAKING (#3518), for code that read closed or expired task budgets from `getAgentSummary().taskBudgets`:** those rows are no longer listed (the SDK filters them, even against an older backend). Read one by id with `getTaskBudget()` instead.

- **`submitSubBudget`, `closeSubBudget` and pending sub-budget signatures, so an agent can complete a sub-budget itself (#3506).** `submitSubBudget(subBudgetId, signature)` posts the delegating agent's signature to `POST /sub-budgets/:id/submit`, mirroring `submitTaskBudget`, and `closeSubBudget(subBudgetId)` prepares a close. `listPendingSubBudgetSignatures()` reads the rows this agent must sign (`GET /sub-budgets?status=awaiting_signature`). `getAgentSummary()` gains `pendingSubBudgetSignatures` (additive; fails soft to `[]` on an older backend). Before this, an owner-issued sub-budget could only reach `open` if the owner relayed each signature by hand.

- **`precheckBudget()` accepts an optional `idempotencyKey` (#3492, widened to EIP-3009 by #3527).** Pass the x402 idempotency key of the quote being pre-checked and, when it resolves to an already-settled erc7710 OR eip3009 payment for the exact same quote, the backend answers sufficient (with `replay: true`) instead of refusing a replay as over-budget against the now-lower remaining budget — fixing a false `delegation_budget_exceeded` refusal (and ledger row) that could land on a retried `haven_prepare_catalog_purchase` call whose payment had already settled (or, on eip3009, whose FUNDING leg had already confirmed — the same fact the backend's own x402 replay guard already treats as settled for every scheme). Omitting the field keeps today's behavior exactly. Against an OLDER backend (whose `budget-precheck` request schema does not declare this field and is enforced closed), sending it is refused with a 400 rather than ignored — the hosted tool degrades that to `sufficient: null` with a warning, the same safe fallback a transport failure gets. Deploy backend before hosted MCP. No update needed.

- **`PaymentStatusResult.settlementScheme` / `.merchantSettlementRecorded` (#3475 follow-up).** `getPaymentStatus()` now additionally reports which x402 settlement branch a payment runs (`'eip3009' | 'erc7710' | null`) and, on eip3009, whether a merchant settlement is already recorded and on-chain-verified (`true`, omitted otherwise). Both are read-only projections of `machine_metadata` the backend already held; an older backend simply omits them. Additive; no update needed.

- **The exported `toolDescriptions.reportSettlementEvidence` wording changed (#3475 follow-up, review round 1).** It now says `settlement_tx_hash` is optional and that omitting it succeeds as a no-op (nothing checked or recorded, no network call) rather than being refused — matching the hosted `haven_report_settlement_evidence` MCP tool's new behaviour. This is the SHARED description object only; it does not change `HavenClient.reportSettlementEvidence(paymentId, settlementTxHash)`, whose `settlementTxHash` parameter is still required and unchanged — the no-op is hosted-tool behaviour (an MCP-only schema/handler change), not an SDK method change. Text only otherwise; no update needed.

### Changed

- **haven-pay skill: what to do with `client_update`.** The skill, which loads every session, now carries the runbook's `client_update` rule — run the `upgrade_command` as given, then any repair line, then retry — so an agent past onboarding is not left without it. One shared sentence feeds both texts; `/for-agents.md` is byte-unchanged. No update needed.

- **`reportSettlementEvidence()` also takes an eip3009 merchant settlement (#3475).** After a plain-HTTP x402 purchase on the EIP-3009 funding leg, pass the merchant's `PAYMENT-RESPONSE.transaction`: the backend verifies the delegate → merchant transfer on-chain and records it, and receipts then show it as `settlementTxHash` beside the unchanged funding hash. The method's signature and outcomes are unchanged; an older backend refuses the report (`refused`, 409) and writes nothing. The shared `haven_report_settlement_evidence` description is now scheme-neutral, and the bundled skill's plain-HTTP paragraph tells the agent to make this report. No update needed.

- **The buyer-side x402 tax declaration (#3427).** On the paid EIP-3009 merchant retry — the one seam `fetch`, `payX402Quote` and `resumeX402Payment` all reach (`MerchantCompletion.retryRequest`) — the client now attaches `X-Tax-Declaration: <base64url(JSON)>` when the owner opted the agent in (`GET /agents/:id/tax-declaration`, #3426). The declaration is built and signed LOCALLY by the same delegate key that signs the EIP-3009 payment authorization (wg-tax #5 §2.2: the signer is the payer), through a new builder on the `@haven_ai/sdk/edge` entry (`buildSignedTaxDeclaration` beside the other signing guards): the EIP-712 typed data is assembled locally over exactly the §2.1 fields (`version`, `jurisdiction`, `taxableStatus`, `taxId`, `validUntil`), content arriving with `principalId`, `principalAttributionHash`, or any unknown field is REFUSED — never stripped and signed — `principalId` is `did:pkh:<CAIP-2 network of the accepted payment option>:<delegate EOA>` with the chain taken from the settlement's network, never configuration, and `principalAttributionHash` is `sha-256:<hex>` over the JCS bytes of `{ principalId }`. The provisional EIP-712 domain (`{ name: 'x402 Tax Declaration', version: '1' }`) and types are pinned by fixed-vector tests and recorded in the PR for the working group, since §2.2 leaves them "to be defined". The header rides the SELLER request only — never in `resource_url`, `description` or `reason`, never in the payment payload, never to Haven or any facilitator (census-tested) — and an erc7710 payment, the first unpaid request, a "not available" content answer, or a 404 from the content endpoint (older backend) proceeds without it. `deliverPayment` is untouched, so the hosted keyless path cannot attach a declaration. No update needed otherwise: without the opt-in the wire is unchanged.

## 0.7.0-alpha.0 — 2026-09-29

### Added

- **`listReceiptsPage({ compact: true })` (#3423).** Drops each row's `challengePayload`, `selectedPayment` and `protocolReceiptPayload`, which echo the merchant's 402 challenge, the selected option and the merchant's response verbatim. The keys are absent, not null. The default shape is unchanged, so no update needed.

- **Sub-agent budgets (#3330).** An agent can pay under a sub-budget another agent in the same account granted it. Pass `subBudgetId` on `send` and on the x402 pay paths; it is mutually exclusive with `taskBudgetId`, and the backend refuses a body naming both. The erc7710 settlement chain is built under the grant, `[settlement, grant, parent-child, budget]`. An idempotency key replayed under a different sub-budget is refused, as the task-budget pin already is. The edge entry exports the sub-budget guards the signer uses before signing: `assertOwnSubBudgetChild`, `assertOwnSubBudgetCloseUserOp`, `hashSubBudgetDelegation` and `ERC20_PERIOD_TRANSFER_ENFORCER`, with the child's typed-data and expectation types (`SubBudgetChildTypedData`, `SubBudgetChildExpectation`). Additive: nothing existing changed shape.

- **`TASK_SIGN_CONTEXT_VERSION` (#3419).** The version of the task-budget sign context (`GET /task-budgets/:id/sign-context`), exported from the edge entry beside `DIRECT_SIGN_CONTEXT_VERSION`. Single source for the number the backend emits, the signer's `SUPPORTED_TASK_SIGN_CONTEXT_VERSIONS` enforces, and the task-budget handoffs' `signer_compatibility.task_sign_context_version` reports. Additive; no behavior change.

### Fixed

- **A repeated settle of an erc7710 payment that already settled throws `X402Erc7710AlreadySettledError` (#3423).** `submitX402Erc7710()` maps the backend's typed 409 `payment_already_settled` to the class `prepareX402Erc7710()` already throws for the same fact (#3417), with `paymentId` and `txHash`. Any other settle refusal propagates unchanged. Code that matched this case as a `HavenApiError` 409 must switch to the new class; no update needed otherwise.

- **The bundled payment skill describes both erc7710 and EIP-3009 signing (#3423, #3465).** The skill catalog's signing and settle steps now follow the prepare response's `next_tool`. erc7710, chosen per merchant, signs with `haven_sign` and sends no payment header. EIP-3009 signs with `haven_sign_x402` and sends a payment header. A plain-HTTP catalog row hands off to `haven_quote_x402`. Text only.

- **The agent onboarding prompt no longer says "USDC on Base" (#3431, #3471).** One committed string is served from every deployment, and dev runs Base Sepolia, so the funding line now says "USDC" and leaves the chain to `/for-agents.md`. Text only.

- **The agent runbook and onboarding prompt run the CLI command the manifest serves (#3430, #3455).** The runbook told an agent to fill a `npx @haven_ai/cli@<channel>` template from `packages.cli.channel`. That field carries the full spec, so literal substitution produced `npx @haven_ai/cli@@haven_ai/cli@dev`. The runbook now runs `packages.cli.one_liner` as given. It is a text change only, with no wire change.

- **A replayed key whose erc7710 payment already settled is reported as settled, not as a 500 (#3417).** `prepareX402Erc7710()` now throws the new typed `X402Erc7710AlreadySettledError` (code `PAYMENT_ALREADY_SETTLED`, with `paymentId` and `txHash`) when `POST /x402` replays a key whose confirmed payment pays this request's merchant for its resource. A confirmed payment under the key that pays anyone else, such as an EIP-3009 funding leg, is refused with a 409 `HavenApiError` ("use a new idempotency key"). Before, both threw a `HavenApiError` 500 saying the backend "did not return an erc7710 settlement child". Nothing is signed on any of these answers. A confirmed answer without a transaction hash still gets the scheme refusal. (`settleX402Erc7710()` shares the check, but its typed options carry no idempotency key.) **BREAKING (#3417), for code that catches this case:** the new error extends `HavenError`, not `HavenApiError`, so code that matched this case by the old message, by `instanceof HavenApiError` or by status 500 must switch to the new class. No update needed otherwise.

- **`verifyPaymentReceipt` never throws, and erc7710 receipts verify over the digest the delegate actually signed (#3418).** Feeding it a `haven_list_receipts` row (which carries no signature), `null`, `undefined` or any non-object used to throw a raw `TypeError` (`receipt.authorization` undefined); it now returns `{ verified: false, reason: 'not_a_signed_receipt' }`. A signed bundle from `GET /payments/:id/receipt` for an erc7710 payment used to report `signer_mismatch` for every genuine payment — the verifier recovered over the settlement child's struct hash (`authorization.signHash`) instead of the EIP-712 delegation digest the delegate signed; it now rebuilds that digest from the pinned DelegationManager and the bundle's `onChain.chainId` and recovers over it (`verifiedOver: 'delegation_digest'`). Direct-payment and eip3009-funding bundles carry the new additive `authorization.signatureScheme: 'eip712_userop'` (emitted by the backend from #3418 on) and return `not_verifiable_offline` — never `signer_mismatch` — because the signed user operation is not in the bundle. `verified: true` means only that the delegate key signed the hash named by `verifiedOver`: the payment block stays Haven-asserted and settlement stays an on-chain check on `settlementTxHash` / `onChain.txHash`. **BREAKING (#3418), for exhaustive-switch consumers:** the `ReceiptVerification` `reason` union gained `'not_a_signed_receipt'` and `'not_verifiable_offline'`, so an exhaustive `switch` with a `never` check on `reason` stops compiling until the new members are handled. No update needed otherwise: retired-rail bundles (no scheme) verify exactly as before, reported as `verifiedOver: 'sign_hash'`.

- **`HavenAgentAllowanceSummary.configuredAmount` is human-decimal, not atomic (#3410).** The doc comment said "atomic", but the field is filled from the backend's human `configured_amount` (`allowanceHumanAmount` — whole token units, e.g. `"1.00"` through `haven_get_agent`); the atomic figure for the same budget is `onchain.amount`. Doc comment corrected; the value, the wire and the type shape are unchanged.

- **Upgrade hints name a command that works on an existing install (#3412).** New `connectorUpgradeCommand()` (exported from the root and `/edge`) renders `npx -y @haven_ai/connect@<channel> --doctor`; `signerUpdateFallback` (the `fallback` a stale-signer refusal carries) now names it instead of a bare `npx @haven_ai/connect@<channel>`, which is a setup command and stops at "Missing --setup" on an already-set-up machine. The doctor diagnoses the outdated signer and prints the exact repair line. `connectorRerunCommand()` is unchanged. Anything matching the old fallback text byte-for-byte must update.

- **Idempotent replay refuses a task-budget mismatch (#3392).** An idempotency key already pinned a payment's token, recipient and amount; the task budget the payment was charged to was not part of that pin. The x402 receipt cache and the in-flight map now record the `taskBudgetId` each entry was created under, and `authorizeX402()`, `fetch()`, `payX402Quote()` and `resumeAuthorizedX402()` throw the new typed `X402TaskBudgetMismatchError` (exported, `x402ErrorCode: 'task_budget_mismatch'`) BEFORE any network call instead of silently returning or joining a receipt paid under another budget. `resumeAuthorizedX402` pins the caller-supplied `taskBudgetId` option (absent when none is given). The backend answers the same refusal with a 409 on both payment routes. A caller that wants to pay again under a different budget passes a new `idempotencyKey`. The erc7710 path still has no receipt cache. No update needed: retries that never named a `taskBudgetId` replay exactly as before.

### Added

- **Terminal `delivered_unverified` phase and additive `delivered` on payment status (#3420).** `AgentPaymentPhase` gains `delivered_unverified`: an erc7710 x402 payment the merchant delivered but that past both its settlement window and the sweep's last attribution chance with no verified on-chain evidence. `getPaymentStatus` pairs it with the existing tool-less `next_action: 'stop_and_tell_user'` — polling can no longer change the outcome — replacing an `awaiting_settlement_evidence` answer whose "poll once more" guidance previously ran forever (its interim message is now expiry-bounded instead of a fixed "about two minutes"). The status result also gains an optional `delivered: true`, present only when the backend has recorded the merchant's response; absent, never false, otherwise. Additive enum member and additive field: exhaustive switches on `phase` must handle the new value; nothing else changes.

- **Additive `PaymentParties.buyer` (#3332).** `PaymentParties`/`RawPaymentParties` (`types.ts`) gain an optional `buyer` object — the paying agent's owner's company details (legal name, country, org number, VAT number, VIES status/checked-at) — mapped by `payment-mappers.ts`'s `mapParties` on `listReceipts`/`listReceiptsPage`. Present only when the backend has `HAVEN_OWNER_COMPANY_DETAILS` on and the owner has saved details; absent (never present-and-null) otherwise, so an older SDK reading a newer backend's mapped receipts simply never sees it. `HavenClient.getReceipt()` is unaffected in a different way: it already passed the backend's JSON bundle through un-remapped, so `payment.parties.buyer` there is the raw, snake_case shape on the wire, same as every other `parties` field on that surface.

- **Symbol+chain token resolution for addressless surfaces (#3410).** `resolveTokenBySymbol(chainId, symbol)` resolves `{ symbol, decimals }` from the SAME registry `resolveTokenFromAddress` reads (keyed by CAIP-2 network), for callers that hold a token symbol and chain but no contract address — the local MCP consent screen's setup-time seed path. Returns null outside the registry (unknown or custom tokens): callers must label the atomic string explicitly (`1000000 USDC (atomic units)`) rather than print an atomic number as whole tokens. Alongside it, `formatTokenAmount(atomic, decimals)` is the one atomic→human formatter consent-surface renders go through, the same role `formatRemainingDisplay` plays for allowance reads. The local MCP consent screen uses both to render budgets in whole tokens (display only — its hash still covers the atomic string).

## 0.6.0-alpha.0 — 2026-09-26

### Removed

- **BREAKING (#3306, epic #3130) — the four deprecated `HavenPaymentReceipt` twins are gone.** `mapPaymentReceipt` no longer emits `rail`, `proofStatus`, `resourceUrl` or `merchantAddress`, and `HavenPaymentReceipt` no longer declares them. Read the survivors #3134 added in `0.5.0-alpha.0`: `source`, `paymentProofStatus`, `x402ResourceUrl`, `x402MerchantAddress` (same columns, same values). Removed under the condition #3134 wrote on `mapPaymentReceipt`: `@haven_ai/sdk` `latest`, `@haven_ai/mcp` `latest` and the hosted mcp-server's `serverInfo.version` all read `0.5.0-alpha.1`, at or above the twin-bearing `0.5.0-alpha.0`. Breaking for any reader of an old key, so the release carrying this entry takes a **MINOR** bump under the 0.x convention (`docs/operations/mcp-runtime-compatibility.md`). A `.d.ts` diff shows the type change but is blind to the matching tool-output break: `haven_list_receipts` rows lose the same four keys on both MCP runtimes. The backend wire (`RawHavenPaymentReceipt`) is unchanged; no route, no migration.

### Added

- **Task budgets (#3329).** Six new `HavenClient` methods — `openTaskBudget`, `getTaskBudget`, `listTaskBudgets`, `getTaskBudgetSignContext`, `submitTaskBudget`, `closeTaskBudget` — reserve, inspect, sign and close a short-lived, self-delegated child of the agent's own budget delegation, scoped to one task. `PaymentRequest`, `X402AuthorizationOptions` and `prepareX402Erc7710`'s options all gain an optional `taskBudgetId`, spending against that open task budget's own child delegation instead of the agent's budget delegation directly; `authorizeX402()`, `fetch()` and `payX402Quote()` all carry it to `/x402` (`payX402Quote` dropped it on the `dev` channel until #3378). New exports from `task-budget-guards.ts`: `MAX_TASK_BUDGET_TTL_SECONDS`, `isTaskChildTypedData`, `assertOwnTaskChild`, `assertOwnTaskBudgetCloseUserOp`, `hashDelegation`, and the `TaskChildTypedData` / `TaskChildExpectation` / `TaskBudgetCloseExpectation` types. `getAgentSummary()` gains a third, fail-soft read (`listOpenTaskBudgetsSummary` — an older backend or a transport failure degrades to `[]`, never throws) alongside the agent and allowance reads it already ran in parallel.

### Changed

- **Behaviour change — the SDK's own x402 funding leg is pinned to where it pays (#3375, epic #3284).** When `HavenClient` funds its delegate for an EIP-3009 x402 payment (`fetch()`, `authorizeX402()`, `payX402Quote()`, `executeTool('authorize_x402_payment')`), `signForData` now also runs `assertFundingLegPaysDelegate`: the funding leg's single execution must be a `transfer` of the 402 option's amount of the 402 option's token into this key's own delegate EOA. The address comes from the local key and the token and amount from the option being paid, never from the `/x402` response, so a compromised Haven API can no longer redirect a funding leg to another recipient under an open budget. Anything else throws `HavenTypedDataRefusedError` (`TYPED_DATA_NOT_ALLOWED`) with no funding signature and nothing posted to `/payments/:id/sign`. The backend already builds exactly this shape, so no live funding leg changes. `pay()`'s direct payments are unaffected: their recipient is the caller's intent. Update to get the check; nothing else is needed.

- **Agent runbook: "If something breaks" (#3304, epic #3302).** `HAVEN_AGENT_RUNBOOK_MD` (served at `/for-agents.md`, mirrored into `@haven_ai/cli`'s `haven guide`) gains a short section: a `client_update` on a Haven result means run its `upgrade_command` and retry, `required: true` means payments are refused until you do, and the release notes live at `/releases`. Text only; no API change.

- **Shared `send` tool description (#3277).** The description `@haven_ai/mcp` serves for `haven_send` no longer claims every signer refuses a payload whose typed data does not match its hash — true only of a current signer. Copy only; no API change.

- **`signForData` / the redemption guard now accept a second chain shape (#3329).** Beyond a single budget-delegation grant made directly to the agent's own account, `assertRedeemsOwnBudgetDelegation` (and `assertBoundDirectPaymentUserOp`, which calls it) now also accepts the two-link `[task child, budget]` chain: a task-budget child self-delegated by the agent's own account, redeemed under its parent budget delegation. Any other multi-link chain, or a leaf delegated by a third party, is still refused. `HavenSigningError`'s refusal wording now names both accepted shapes instead of describing only the single-grant case.

## 0.5.0-alpha.1 — 2026-09-25

- **Client identity on Haven API requests (#3303, epic #3302).** Every Haven API request now carries `X-Haven-Client: <package>/<version>`, `@haven_ai/sdk/<version>` by default. An embedding package names itself with the new `HavenClientConfig.clientIdentity`. The transport writes the header last, so neither `defaultHeaders` nor a request context can override it. The backend may answer an outdated client with a `client_update` hint (`HavenClientUpdate`): read the one the current `withRequestContext` dispatch received with the new `HavenClient.clientUpdate()`. Below a minimum the deployment has explicitly set, the payment-initiating routes answer 426 `client_outdated`, surfaced as a `HavenApiError` with that body. New exports: `SDK_VERSION` (bump-managed, never hand-edit), `HAVEN_CLIENT_HEADER`, `SDK_CLIENT_IDENTITY`, `havenClientIdentity`, `readClientUpdate` and the `HavenClientUpdate` type. `HAVEN_CLIENT_HEADER`, `havenClientIdentity`, `readClientUpdate` and the type are also exported from `@haven_ai/sdk/edge`. No response is parsed differently, and nothing is refused client-side.

## 0.5.0-alpha.0 — 2026-09-25

- **`@haven_ai/sdk/edge` gains `assertFundingLegPaysDelegate` and `assertOwnSettlementChild` (#3281, epic #3284).** `assertFundingLegPaysDelegate(typedData, { delegateAddress, asset, amount })` refuses an x402 funding-leg UserOp whose single execution is not a `transfer` of `amount` of `asset` to `delegateAddress`, throwing `HavenTypedDataRefusedError`. `@haven_ai/signer`'s x402 arm runs it; `HavenClient.signForData` does not yet. `@haven_ai/sdk/test-support` gains `buildFundingLegUserOp`. One SDK client change: a malformed settlement child (caveat terms that do not parse) is now refused with `HavenTypedDataRefusedError` (`TYPED_DATA_NOT_ALLOWED`) instead of escaping as a raw parse error. It was already never signed.
- **Behaviour change — `signForData` refuses what a delegate key must never sign (#3283, epic #3284).** `HavenClient.signForData` (used by `pay()`, the x402 EIP-3009 funding leg and `settleX402Erc7710()`) no longer signs whatever the Haven API response hands it. An `eip712_userop` payload is signed only when, beyond the #3271 binding, it is this key's own derived delegate account redeeming exactly one budget delegation granted to it by another account, through a single `execute(DelegationManager, 0, redeemDelegations(...))` on Base or Base Sepolia (`assertBoundDirectPaymentUserOp`). Anything else throws the new `HavenTypedDataRefusedError` (code `TYPED_DATA_NOT_ALLOWED`) before signing, and nothing is submitted. An `eip712_delegation` settlement child is signed only after `verifySettlementChild` accepts it against the merchant's own 402 option: payee, amount, token, chain, advertised facilitators (redeemer caveat), and an expiry of at most 600 seconds. It must also be a re-delegation from this key's own account; a ROOT authority or a foreign delegator is refused. With no such expectation, `signForData` refuses. Every refusal these checks add is `HavenTypedDataRefusedError` (code `TYPED_DATA_NOT_ALLOWED`); the #3271 binding check keeps `HavenUserOpBindingError` and a missing `typed_data` keeps `HavenSigningError`. New exports: `HavenTypedDataRefusedError`, `TYPED_DATA_NOT_ALLOWED`, `assertBoundDirectPaymentUserOp`, `deriveDelegateAccountAddress`, `verifySettlementChild`, `ROOT_AUTHORITY` and the `SettlementChildExpectation` type from the barrel. The same guard modules, the ABIs and the enforcer pins are also available from `@haven_ai/sdk/edge`, which `@haven_ai/signer` now imports instead of its own copies. New `@haven_ai/sdk/test-support` subpath: the shared guard-valid UserOp fixture builders for sibling packages' tests (test fixtures only; nothing the SDK or signer runs imports it). `HavenClient.sign(hash)` and the exported signing primitives are unchanged, verbatim, for embedders.
- Docs only (#3279): JSDoc and README no longer name the retired Safe as a live destination or funding source. `sweepDelegate()`, `SweepAuthorization.to`, `SweepResult.toAddress`, `SweepConfirmation` and `AgentPaymentNextAction.SweepStrandedFunds` now say the agent's Haven account (the sweep sends to `accountAddress`); the x402 funding leg is described as account → delegate EOA, redeemed through the budget delegation; `AgentPaymentRail.Direct` is described as a budget-delegation redemption. No type, value or behaviour change; mentions of the retired Safe rail as history are kept.
- Direct-payment UserOp binding check (#3271): `HavenClient.pay()` now signs a delegation-rail direct payment's `sign_data` through the same `signForData()` path every other rail uses, instead of signing `signData.hash` directly. `signForData`'s `eip712_userop` branch — shared by direct payments (`POST /payments`, `haven_send` / `haven_pay`) and the EIP-3009 bridge's funding leg — now refuses to sign unless the typed data's own domain, types and message recompute to exactly `sign_data.hash` in the HybridDeleGator domain of the typed data's own sender, against the ERC-4337 v0.7 EntryPoint: new `HavenUserOpBindingError` (code `USEROP_BINDING_MISMATCH`) from a new `assertUserOpTypedDataBinding` (plus `packedUserOperationHash`, `isPackedUserOperationTypedData`, and the vendored `HYBRID_DELEGATOR_DOMAIN_NAME` / `HYBRID_DELEGATOR_DOMAIN_VERSION` / `PACKED_USER_OPERATION_FIELDS` / `ENTRY_POINT_V07` / `DIRECT_SIGN_CONTEXT_VERSION` constants), exported from the barrel (the check, `packedUserOperationHash`, `isPackedUserOperationTypedData`, `ENTRY_POINT_V07`, `DIRECT_SIGN_CONTEXT_VERSION` and the error also from `@haven_ai/sdk/edge`). The domain is pinned exactly: no extra keys such as `salt`, and a declared `types.EIP712Domain` must be the canonical four fields. A direct-payment typed-data payload that reached the signer corrupted by even one byte — the failure mode reproduced on dev 2026-09-24, an `AA24 signature error` from the bundler after the fact — is now refused before signing rather than producing a valid-looking signature over the wrong digest.
- `HavenPaymentReceipt` vocabulary convergence (#3134, epic #3130 slice 4/4): four new keys carry the transactions feed's names for values the receipt already reported — `source` (= `rail`), `paymentProofStatus` (= `proofStatus`), `x402ResourceUrl` (= `resourceUrl`), `x402MerchantAddress` (= `merchantAddress`). The four old names are **deprecated twins**, emitted beside the new ones for ONE full release; they are removed only when `npm view @haven_ai/sdk dist-tags` and `npm view @haven_ai/mcp dist-tags` both read a `latest` at or above the release carrying this entry AND the hosted mcp-server deploy reports a `serverInfo.version` on MCP `initialize` at or past it — mcp-server is not on npm, so the live handshake is that clock's instrument (the condition is written on `mapPaymentReceipt`). The backend wire (`RawHavenPaymentReceipt`) is unchanged; no route, no migration. `haven_list_receipts` on both MCP runtimes passes the mapped rows through, so both gain the keys with this SDK.
- `@haven_ai/sdk/edge` (#3173): a second, ethers-free entry for the local signer — the error classes, the refusal/next-action code enums and constants (`AgentPaymentFailureCode`, `AgentPaymentNextAction`, `SignerRefusalCode`, `SIGNER_UPDATE_FALLBACK`), `createNextStepBuilder`, `connectorRerunCommand` and `HAVEN_CONNECTOR_CHANNEL`, the Node-floor helpers, base64 helpers, the x402 message builders (`buildX402ExpectedMessage`, `selectStandardPaymentOption`, `toStandardPaymentRequirements`, `x402AuthorizationAmount`, `x402V2PaymentEnvelope`), the sweep builders, and `addressFromKey` / `signHash` / `verifySignature` re-implemented on viem + `@noble/curves` (new direct dependency, pinned `1.9.1` — exactly what viem pins, so a consumer install of sdk + viem hoists one copy; in this monorepo a newer copy is hoisted for other dependents, so the SDK resolves its own nested `1.9.1` beside viem's nested `1.9.1` — two instances of the same version, exchanging only hex strings, which the byte-equivalence test does not depend on) with byte-equivalence to the ethers forms pinned by test — stricter, never looser: a `0X` prefix on a signature and the 64-byte compact signature are refused where ethers accepts them; on a private key ethers is inconsistent — `ethers.Wallet` (the ethers `addressFromKey`) accepts an unprefixed key and refuses `0X`, `ethers.SigningKey` (the ethers `signHash`) does the reverse — and the edge helpers refuse both forms in both places (stated in the test, with ethers control assertions). `edge-imports.test.ts` fails if the subpath's import graph ever reaches ethers, `x402`, the client or its transports. The package barrel is unchanged. **Build:** tsup now emits a shared chunk (`dist/chunk-*.js` / `.cjs`) so a class imported from the barrel and from the subpath is the same class (`instanceof` across the two entries holds, verified in ESM and CJS).
- Unknown-session recovery on the paid retry (#3171): when the merchant answers the paid `tools/call` with HTTP 404 + JSON-RPC `-32001` carrying `error.data = { settled: false, next_action: 'reinitialize_then_retry_same_payment_header' }`, `fetch()`, `payX402Quote()`, `resumeX402Payment()` and `completeX402MerchantCall()` re-initialize once and resend the SAME payment header on the new session instead of surfacing `merchant_status=404` as a rejection after funding. Only that exact shape licenses the resend — a bare `-32001`, any other 404, a failed re-initialize or a second 404 is returned unchanged. Internal `mcp-merchant-transport` module: `deliverPaymentRecoveringSession`, `sessionNotFoundRecovery`, `SESSION_NOT_FOUND_NEXT_ACTION` (not on the package index); the `HavenClient` facade and public export list are unchanged.
- `HavenPaymentReceipt.scope` (#3132): each receipt row states its list scope as two values, `{ source: 'agent', filter: null }` — this agent's evidence rows, no query-time narrowing — so a receipt read is never mistaken for the wallet's transaction history (`GET /transactions`, `{ source: 'wallet', filter }`). Present when the backend states it; absent on an older backend, never invented. `haven_list_receipts`'s selection guidance says the same in words. New type export `HavenListScope`.
- Native x402 MCP transport profile (#3118): `fetch()`, `quoteX402()`, `quoteMcpX402()` and `completeX402MerchantCall()` now recognise a payment-required TOOL RESULT (`isError: true`, `PaymentRequired` as `structuredContent`, text fallback) answered with HTTP 200 and quote it like a 402; the paid retry adds the payment as `params._meta["x402/payment"]` beside the unchanged `PAYMENT-SIGNATURE` / `X-PAYMENT` headers whenever the body is a `tools/call` request; settlement is read from `result._meta["x402/payment-response"]` when there is no `PAYMENT-RESPONSE` header. An in-band refusal (an `isError` challenge on the paid retry, or `success: false`) is a rejection, never a success. The tool-result challenge is read only from a response declaring `application/json` or `text/event-stream`; any other content type passes through untouched. The helpers live in the internal `mcp-merchant-transport` module (not on the package index); the `HavenClient` facade and the public export list are unchanged.

## 0.4.0-alpha.0 — 2026-09-19

- #3128: `listReceiptsPage({ limit, cursor })` returns `{ receipts, total, hasMore, nextCursor }` (the three page fields are `null` against a backend older than #3128); `listReceipts()` keeps returning the first page's array. `HavenAllowance.remainingDisplay` (derived client-side) and `HavenAgentAllowanceSummary.id` / `.tokenAddress` added, so the compact and detailed allowance reads agree field for field. `haven_list_receipts` on both MCP runtimes accepts `cursor` and returns the page object instead of a bare array.

## 0.3.0-alpha.0 — 2026-09-17

### Removed

- **BREAKING (#2914, naming epic #2906 phase 5).** The Safe-vocabulary
  compatibility half promised by 0.2.0-alpha.0 is gone, one release later as
  stated there.
  - `safeAddress` leaves `HavenAgent` and `HavenAllowanceSummary`;
    `safe_address` / `safe_id` leave the raw server shapes.
  - `SignData.components.safe` is gone. `payer_account` is the account the
    payment is drawn from; `components.account` still means the DELEGATE
    account address — a different address, deliberately never merged.
  - `AgentPaymentNextAction.FundSafeOrRaiseAllowance` is now
    `FundAccountOrRaiseAllowance`, value `fund_account_or_raise_allowance`.
    `AgentPaymentNextActionAccountAlias`, `canonicalAgentPaymentNextAction`
    and `isFundAccountOrRaiseAllowance` are deleted — there is one spelling to
    switch on now.
  - The dual-name read helpers collapse to single-name reads.

## 0.2.1-alpha.0 — 2026-09-16

### Added

- `reportSettlementEvidence(paymentId, settlementTxHash)` on `MerchantCompletion` — an
  erc7710 agent hands Haven the merchant's settlement hash, which Haven verifies
  on-chain before the payment counts as settled (#2973).
- `HavenPaymentReceipt.fundingTxHash` and `.settlementTxHash` name the two legs the
  single unlabeled `txHash` conflated; `txHash` is now `@deprecated` but still emitted
  (#2998).
- `parties` on `HavenPaymentReceipt` and `AgentPaymentSummary` —
  `{ treasury_account, delegate, delegate_account, merchant }` (#2965). Optional.
- `EvidenceReportOutcome`, `HavenZeroSettlementHashError`, `isZeroSettlementTxHash`.

### Changed — read this before upgrading

- **`settled` now means verified.** An erc7710 payment where the merchant returned 200
  without an on-chain confirmation reports `settled: false` where it previously
  reported `true`, and a zero transaction hash never rides out (#2968, #2971). If you
  branch on `settled`, this is a behaviour change, not only a type change.
- **Two exported unions widened**, which is a compile-time break for consumers doing an
  exhaustive `switch` with a `never` check, or building their own
  `Record<AgentPaymentFailureCode, string>`:
  `AGENT_PAYMENT_NEXT_ACTION_VALUES` gains `"awaiting_settlement_evidence"`, and
  `AGENT_PAYMENT_FAILURE_CODE_VALUES` gains `"MERCHANT_NOT_READY"`. No value was
  removed; runtime behaviour for existing values is unchanged.
- `MERCHANT_UNRESPONSIVE_AFTER_FUNDING` on erc7710 no longer advises a sweep — there is
  no funding leg to sweep on that scheme — and says to check status instead (#3000).

### Known gap

- `PaymentParties` is declared but **not re-exported from the package barrel**, so the
  type named by the two `parties` fields above cannot be imported by name yet. The
  fields are structurally usable. Tracked for a follow-up; not fixed in this release,
  which is a version bump.

## 0.2.0-alpha.0 — 2026-09-14

### Breaking (public type shape) — naming epic #2906, phase 1 (#2908)

Under the 0.x convention this is a **minor** bump (`0.1.x → 0.2.0`). Every
renamed field is additive during the one-release window: the new name is
added, the old name is kept with the same value and a `@deprecated` JSDoc.
**Removal release: the release after the one carrying #2908 (#2914).**

| Old (deprecated, removed at #2914) | New | Where |
|---|---|---|
| `PaymentReceipt.payment.safe` | `PaymentReceipt.payment.account` (optional for the window) | `getReceipt()`/`verifyPaymentReceipt()` input — additive; verification reads only `authorization` |
| `HavenAgent.safeAddress` | `HavenAgent.accountAddress` | `getAgent()`, `getAgentSummary()` (also the hosted `haven_get_agent` output) |
| `HavenAllowanceSummary.safeAddress` | `HavenAllowanceSummary.accountAddress` | `getAllowances()` (also the hosted `haven_get_allowances` output) |
| `RawHavenAgent.safe_address` (now optional) | `RawHavenAgent.account_address` | `@internal` wire shape |
| `RawHavenAllowanceSummary.safe_address` (now optional) | `RawHavenAllowanceSummary.account_address` | `@internal` wire shape |
| `RawX402AuthorizeResponse.safe_address` | `RawX402AuthorizeResponse.account_address` | `@internal` wire shape |
| `SignData.components.safe` | `SignData.components.payer_account` | response metadata — NOT part of the signed expected-context payload; no version change |
| `AgentPaymentNextAction.FundSafeOrRaiseAllowance` (`fund_safe_or_raise_allowance`) | `AgentPaymentNextActionAccountAlias.FundAccountOrRaiseAllowance` (`fund_account_or_raise_allowance`) | accepted and documented now; the server keeps emitting the old value until #2914 |

Added: `AgentPaymentNextActionWire` (the `AgentNextStep.next_action` type,
widened by the alias), `canonicalAgentPaymentNextAction()`,
`isFundAccountOrRaiseAllowance()`, and the `account-naming` helpers
`readAccountAddress()`, `readAccountId()`, `accountAddressTwins()`,
`readX402ReceiptPayer()`.

Behaviour: the x402 receipt builder resolves `payer` as
`raw.payer ?? raw.account_address ?? raw.sign_data?.components.payer_account ?? raw.safe_address ?? raw.sign_data?.components.safe`
(never `components.account`, which is the delegate). `next_action` values are
canonicalised at the read boundary, so a `switch` on the taxonomy const keeps
matching after the server flips its emit. Tool descriptions document both
enum spellings, list `accountAddress` first with `safeAddress` as a deprecated
alias, and say "originating account" instead of "originating Safe".

`SUPPORTED_X402_EXPECTED_VERSIONS` is untouched (`[1, 2, 3]`).
