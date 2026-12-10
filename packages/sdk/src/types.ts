import { HAVEN_CONNECTOR_CHANNEL, connectorUpgradeCommand } from './connector-channel.js'
// Type-only on purpose: merchant-egress.ts extends HavenError at module eval,
// and a runtime import here would make the two modules circular.
import type { MerchantEgressPolicy } from './merchant-egress.js'

// ── Client Configuration ─────────────────────────────────────────

export interface HavenClientConfig {
  /** Haven API key (sk_agent_xxx) */
  apiKey: string

  /** Agent's delegate EOA private key. If provided, the SDK handles signing automatically. */
  delegateKey?: string

  /** Haven API base URL (default: http://localhost:3001) */
  baseUrl?: string

  /** Optional wallet identity to send as the x402-wallet header. */
  x402Wallet?: string

  /** Timeout in ms for individual HTTP requests (default: 30000) */
  requestTimeout?: number
  /** Timeout (ms) for MERCHANT-facing requests — x402/MPP probes, MCP
   *  handshakes, paid retries. Separate from requestTimeout (Haven API):
   *  merchants may settle on-chain synchronously, so the default is
   *  deliberately generous. #1300. */
  merchantTimeout?: number

  /**
   * #3747: optional string-level merchant-egress policy. When set, EVERY
   * merchant request (and every redirect hop) is checked against it before
   * connecting; GET redirects are followed `manual` with re-checked hops;
   * response bodies are capped WHILE being read; per-use timeouts apply.
   * Absent — the SDK, local-MCP and embedder default — behaviour is
   * unchanged. This is network policy, never spend control: the on-chain
   * allowance remains the real control. See `merchant-egress.ts`.
   */
  merchantEgress?: MerchantEgressPolicy

  /** Timeout in ms when polling for tx confirmation (default: 90000) */
  confirmationTimeout?: number

  /** Polling interval in ms when waiting for confirmation (default: 3000) */
  pollingInterval?: number

  /**
   * Extra headers to attach to every request to the Haven API.
   *
   * Used by the MCP server to tag requests with `X-Haven-MCP-Tool: <name>`
   * so the backend can record an audit-log entry per tool invocation. Has
   * no effect on outbound merchant requests (x402 / MPP) — those are
   * standard HTTP and never carry Haven-internal headers.
   */
  defaultHeaders?: Record<string, string>

  /**
   * `<package>/<version>` naming the published package that embeds this
   * client, sent on every Haven API request as `X-Haven-Client` (#3303) so the
   * backend can tell an outdated client what to run. Defaults to
   * `@haven_ai/sdk/<this SDK's version>`. It cannot be set through
   * `defaultHeaders` — the transport writes it last.
   */
  clientIdentity?: string

  /**
   * JSON-RPC RPC URLs keyed by EIP-155 chain ID.
   *
   * When provided for a chain, the SDK waits for ≥1 on-chain confirmation of
   * the funding tx (account → delegate EOA) before retrying the merchant. This prevents
   * the race where the merchant's `balanceOf(delegate)` call runs before the
   * funding block has propagated to the merchant's RPC node.
   *
   * Without this option the SDK proceeds as soon as Haven's backend confirms
   * submission (backward-compatible default). Set it to a reliable RPC
   * endpoint (e.g. Alchemy / Infura) for production usage.
   *
   * @example { 8453: 'https://mainnet.base.org' }
   */
  chainRpcs?: Record<number, string>
}

// ── Payment Types ────────────────────────────────────────────────

export interface PaymentRequest {
  /** Token symbol: "USDC" (agent budgets are USDC on Base and Base Sepolia) */
  token: string

  /** Amount as a decimal string, e.g. "5.00" */
  amount: string

  /** Recipient Ethereum address (0x...) */
  to: string

  /**
   * Optional dedupe key (#1207): a retried request with the same key returns
   * the FIRST request's result instead of minting a second transfer or a
   * second approval. Same contract as /machine-payments/send. Max 128 chars.
   */
  idempotencyKey?: string

  /**
   * #3329: redeem against this open task budget's child delegation instead
   * of the agent's budget delegation directly — `[task child, budget]`. The
   * backend refuses (404/409) when the id is unknown, not open, or its
   * token/recipient/parent disagree with this request.
   */
  taskBudgetId?: string
  /**
   * #3330: redeem against this open sub-budget's grant (this agent is the
   * sub-agent B) instead of the agent's budget delegation directly —
   * `[grant, parent-child, budget]`. The backend refuses (404/409) when the
   * id is unknown, not open, or its token/recipient/parent disagree with
   * this request. Mutually exclusive with `taskBudgetId`.
   */
  subBudgetId?: string
}

export interface SignData {
  /** The hash to sign (keccak256, 0x-prefixed) */
  hash: string

  /**
   * Delegation rail: 'eip712_userop' (funding redemption) or
   * 'eip712_delegation' (erc7710 settlement child). The backend spec makes it
   * required; the legacy AllowanceModule reading — absent = raw ECDSA over
   * `hash` — is retired (#2850), and the SDK client refuses an absent scheme.
   * The session rail's 'eip191_userop' is retired (#834).
   *
   * When present, `hash` is NOT what gets signed — `typed_data` is (#1138).
   */
  signature_scheme?: 'eip712_userop' | 'eip712_delegation'

  /**
   * EIP-712 payload the account validates, signed VERBATIM (#829). Present
   * whenever `signature_scheme` is — never reconstruct it from `components`.
   */
  typed_data?: {
    domain: Record<string, unknown>
    types: Record<string, unknown>
    primaryType: string
    message: Record<string, unknown>
  }

  /** Breakdown of values that were hashed — useful for debugging */
  components: {
    /**
     * The PAYER account (the user's smart account). Not to be confused with
     * `account`, which on the funding shapes holds the DELEGATE account
     * address.
     */
    payer_account?: string
    token: string
    to: string
    amount: string
    payment_token: string
    payment: string
    nonce: number
  }

  /** Human-readable signing instructions */
  instructions: string
}

export interface PaymentIntent {
  /** Unique payment ID */
  paymentId: string

  /** Current status */
  status: 'pending_signature'

  /** ISO 8601 expiry timestamp */
  expiresAt: string

  /** Data needed to sign the payment */
  signData: SignData

  /**
   * #3531: advisory, history-only recipient classification — `previously_paid`
   * when this agent has a prior confirmed payment to this recipient,
   * `new_address` otherwise. Never affects signing or policy. Absent against
   * an older backend, and when the backend's history read fails.
   */
  recipient?: {
    class: 'previously_paid' | 'new_address'
  }
}

export type PaymentStatus =
  | 'pending_signature'
  | 'submitted'
  | 'confirmed'
  | 'pending_approval'
  | 'approved'
  | 'proposed'
  | 'executed'
  | 'rejected'
  | 'expired'
  | 'failed'

export interface PaymentResult {
  /** Unique payment ID */
  paymentId: string

  /** Final status */
  status: PaymentStatus

  /** Token that was sent */
  token: string

  /** Amount that was sent (human-readable) */
  amount: string

  /** Recipient address */
  to: string

  /** On-chain transaction hash (present when confirmed) */
  txHash: string | null

  /** Error message (present when failed) */
  errorMessage: string | null

  /** Block explorer URL for the transaction (chain-dependent) */
  explorerUrl: string | null

  /** ISO 8601 timestamps */
  createdAt: string
  signedAt: string | null
  submittedAt: string | null
  confirmedAt: string | null
  expiresAt: string

  /**
   * Platform fee surfaced on the result so it's never silently collected. Dark
   * today (`amount` "0", `applied` false); always present so it's visible the
   * moment fees go live.
   */
  fee?: PaymentFee | null
}

/** The Haven platform fee applied to a payment (#386). */
export interface PaymentFee {
  /** Human-readable fee amount ("0" while the fee module is dark). */
  amount: string
  /** Token the fee is denominated in. */
  token: string
  /** Fee as basis points of gross (0 while dark). */
  basisPoints: number
  /** True when a non-zero fee was actually applied. */
  applied: boolean
}

// ── x402 Types ──────────────────────────────────────────────────

/** Payment requirements from an HTTP 402 response (x402 protocol). */
export interface X402PaymentRequired {
  x402Version: number
  resource: {
    url: string
    description?: string
    mimeType?: string
    // #2361: merchants may carry additional resource fields (the demo
    // merchant's `serviceName`, for one). The v2 payment envelope echoes
    // `resource` back VERBATIM, so unknown keys must survive normalization
    // rather than being stripped into a shape the merchant never sent.
    [key: string]: unknown
  }
  accepts: X402PaymentOption[]
  error?: string
  extensions?: Record<string, unknown>
}

/** A single payment option from x402 PaymentRequired. */
export interface X402PaymentOption {
  scheme: string             // "exact"
  network: string            // CAIP-2 chain ID or x402 network, e.g. "eip155:8453" or "base"
  amount: string             // Atomic units
  maxAmountRequired?: string // Atomic units (official x402 field)
  resource?: string
  description?: string
  mimeType?: string
  asset: string              // Token contract address
  payTo: string              // Recipient address
  maxTimeoutSeconds: number
  /**
   * Merchant-supplied scheme metadata. Two keys are load-bearing for Haven
   * (#1453), both from MetaMask's erc7710 x402 shape:
   *
   *   assetTransferMethod  — 'erc7710' marks this entry as settleable by
   *                          redeeming a delegation chain. Absent/other means
   *                          the standard EIP-3009 authorization.
   *   facilitatorAddresses — who may redeem it, pinned into the settlement
   *                          child's redeemer caveat (#1058).
   *
   * Left as an open record on purpose: the field is the merchant's, and
   * narrowing it to Haven's two keys would silently drop everything else a
   * merchant sends. Read it through `x402AssetTransferMethod` /
   * `x402FacilitatorAddresses` rather than indexing it raw.
   */
  extra?: Record<string, unknown>
}

/** Receipt returned after a successful x402 payment. */
export interface X402Receipt {
  success: boolean
  paymentId: string
  txHash: string
  token: string
  amount: string
  to: string
  resourceUrl: string
  explorerUrl: string
  accepted?: X402PaymentOption
  paymentHeader?: string
  merchantTo?: string | null
  payer?: string
  chainId?: number
  haven?: {
    paymentId: string
    fundingTxHash: string
    fundingExplorerUrl: string
  }
  merchant?: {
    payTo: string | null
    settlementTxHash?: string | null
    settlementExplorerUrl?: string | null
  }
  x402?: {
    amount: string
    token: string
    network: string
    asset: string
    resource: string
  }
}

export interface X402AuthorizationOptions {
  /** Stable caller-supplied key for this user intent. Prevents duplicate approvals across fresh 402 quotes. */
  idempotencyKey?: string
  /**
   * #1307: the merchant MCP-tool call context this quote was made against
   * (merchant_url, tool_name, arguments, mcp_transport). Persisted on the
   * intent so `getX402MerchantCallContext` can rehydrate it by payment_id at
   * settle/complete time instead of the caller re-threading it. Optional —
   * omit for a non-MCP-tool x402 merchant (plain HTTP resource).
   */
  mcpCallContext?: X402McpCallContext
  /**
   * #1348: the agent's delegate address, when the caller already resolved it
   * from `getAgent()` in this same flow — skips `createX402Intent`'s internal
   * agent fetch (one full round trip on every guided purchase). Staleness
   * caveat (#1358 review): the backend derives the funding shape by comparing
   * `payTo` to the CURRENT delegate address, so a value made stale by a
   * delegate rotation mid-flow is not always a clean failure — a pinned-budget
   * agent gets a 403, but an open-budget delegation agent would route to the
   * settlement shape with the stale address. The window is one tool call
   * (previously sub-millisecond, now the merchant-quote duration), never
   * externally suppliable; server-truth hardening is tracked in #1360. Only
   * pass an address fetched in THIS flow; omit to keep the self-contained
   * fetch.
   */
  delegateAddress?: string
  /**
   * #3329: redeem against this open task budget's child delegation for the
   * funding leg / erc7710 settlement child instead of the agent's budget
   * delegation directly. Same refusal contract as `PaymentRequest.taskBudgetId`.
   * On the EIP-3009 funding leg (`authorizeX402`, `fetch()`, `payX402Quote()`)
   * a task budget's recipient pin is compared with the agent's own delegate
   * wallet, so a merchant-pinned task budget is refused there
   * (`task_budget_recipient_mismatch`); it pays through erc7710 only (#3378).
   * #3392: the receipt cache and in-flight map record this id per entry —
   * reusing an idempotency key under a DIFFERENT budget throws
   * `X402TaskBudgetMismatchError` before any network call; pay again under a
   * new key instead.
   */
  taskBudgetId?: string
  /**
   * #3330: redeem against this open sub-budget's grant (this agent is the
   * sub-agent B) for the funding leg / erc7710 settlement instead of the
   * agent's budget delegation directly. Same refusal contract as
   * `PaymentRequest.subBudgetId`; mutually exclusive with `taskBudgetId`.
   * The receipt cache and in-flight map pin this id per entry exactly as
   * they pin `taskBudgetId` (#3392) — a key reused under a different
   * authorizing child throws the typed mismatch error before any network
   * call.
   */
  subBudgetId?: string
}

/**
 * Keyless x402 construct result.
 *
 * Returned by `createX402Intent` — the non-custodial half of an x402 payment.
 * It carries the unsigned funding payload (`signData`, account → delegate EOA)
 * plus everything the *edge* needs to build and sign the EIP-3009 merchant
 * header itself. The construct path never signs; both delegate signatures
 * (funding payload + merchant header) happen on the machine that holds the key.
 */
export interface X402Intent {
  /** Haven payment id for the funding transfer. */
  paymentId: string
  /** Stable key used to create or refresh this x402 funding intent. */
  idempotencyKey: string
  status: 'pending_signature'
  /** ISO 8601 expiry of the funding intent, if returned. */
  expiresAt?: string
  /** The unsigned funding payload to sign with the delegate key (account → delegate EOA). */
  signData: SignData
  /** The selected x402 option — the edge needs this to build the EIP-3009 header. */
  accepted: X402PaymentOption
  /** Resource URL the 402 came from. */
  resourceUrl: string
  /** Merchant payTo address (the final recipient of the EIP-3009 transfer). */
  merchantTo: string
  /** Atomic amount the edge signer must authorize in the merchant header. */
  amountAtomic: string
  /** Token contract the merchant header must pay. */
  asset: string
  /** x402 network the merchant header must use. */
  network: string
  /** Haven-authenticated binding over the x402 expected context. */
  expectedAuth: X402ExpectedAuth
  /**
   * #1690: the payer identity Haven bound into the expected context (v3),
   * relayed VERBATIM to the signer's wire shape. Absent until the backend
   * flips X402_EMIT_PAYER_CONTEXT.
   */
  payerDelegate?: string
  payerAgentId?: string
  /**
   * EIP-712 digest of `signData.typed_data`, present on the delegation rail
   * (#1138). The edge signer needs it to reconstruct the v2 expected-context
   * message that Haven signed.
   */
  expectedTypedDataHash?: string
  /** Delegate EOA the funding transfer tops up (the x402 payer). */
  fundingTo: string
}

export interface X402ExpectedContext {
  paymentId: string
  payloadHash: string
  resourceUrl: string
  merchantTo: string
  amount: string
  asset: string
  network: string
  /** Optional ISO expiry for the funding/quote window. When present, it is bound into the Haven-authenticated context. */
  expiresAt?: string
  /**
   * EIP-712 digest of the typed data the account actually validates
   * (delegation rail, #1138). Present ⇒ the context is **version 2** and the
   * signer must sign that typed data, never `payloadHash`.
   *
   * On the delegation rail `payloadHash` is the bare ERC-4337 UserOp hash,
   * which is NOT what the account validates — binding it alone would leave the
   * edge signer unable to verify the payload it is being asked to sign. Binding
   * this digest makes Haven's declaration cover the real payload.
   *
   * Absent ⇒ the retired version-1 bare-hash context. Since #3272 the backend
   * never emits one (`signX402ExpectedContext` requires this field) and
   * `@haven_ai/signer` refuses it with its version-mismatch refusal; the field
   * stays optional here only because the type also describes older payloads.
   */
  typedDataHash?: string
  /**
   * The DELEGATE ADDRESS this quote was created for (#1690). Present ⇒ the
   * context is **version 3** and the signer refuses to sign when this is not
   * its own delegate — the guard that turns "quote as agent A, sign as agent
   * B" from an on-chain revert three layers later into a named refusal.
   * Inside the Haven-signed message on purpose: outside it, it is forgeable.
   */
  payerDelegate?: string
  /** The paying agent's id, for the refusal message's diagnosis (#1690). */
  payerAgentId?: string
}

export interface X402ExpectedAuth {
  /**
   * 2 = carries `typedDataHash` (delegation rail, #1138). 3 = additionally binds
   * the payer identity (#1690). 1 (hash-only, retired Safe rail) is never
   * emitted since #3272 and the signer refuses it.
   *
   * Deliberately `number`, not a literal union (#1143). This is an **inbound**
   * value: a signer parses a context Haven produced, and a signer older than the
   * backend will legitimately receive a version it does not know. A closed union
   * makes that state unrepresentable, which pushed the rejection down to the
   * schema boundary and produced a raw validation error naming neither the cause
   * nor the fix. The supported set lives in the signer
   * (`SUPPORTED_X402_EXPECTED_VERSIONS`), which fails closed on anything outside
   * it with an actionable message.
   */
  version: number
  message: string
  signature: string
  signer: string
}

/** Serializable HTTP request state for retrying the same x402 merchant request. */
export interface X402RequestSnapshot {
  url: string
  method: string
  headers: [string, string][]
  body?: string
}

export interface X402McpTransport {
  handshakeRequired: boolean
  source: 'path' | 'bazaar'
}

/**
 * #1307: the merchant MCP-tool call an x402 quote was made against — carried
 * through `createX402Intent`'s options so Haven can persist it for the
 * settle-leg rehydration handoff (`getX402MerchantCallContext`). Convenience
 * metadata for retrying the merchant's OWN JSON-RPC call, never payment
 * authority.
 */
export interface X402McpCallContext {
  merchantUrl: string
  toolName: string
  arguments?: Record<string, unknown>
  mcpTransport?: X402McpTransport
  /**
   * #3781: Haven's own catalog row name, when the purchase came from a
   * catalog entry — persisted with the context so a settle can report the
   * catalog row's name as the display product. Optional — omit for a direct
   * `haven_pay_mcp_tool` call. Haven-derived, never merchant content (#1349).
   */
  catalogName?: string
}

/**
 * Response shape of `getX402MerchantCallContext` — the stored merchant call
 * context for a payment_id, rehydrated instead of re-threaded (#1307).
 */
export interface X402MerchantCallContext {
  paymentId: string
  merchantUrl: string
  toolName: string
  arguments: Record<string, unknown>
  mcpTransport?: X402McpTransport
  /** #3781: the catalog row's name, when the purchase came from a catalog entry. */
  catalogName?: string
  /**
   * #4872: the merchant's checkout-details request, verbatim from the challenge
   * stored at authorize (`extensions["haven-checkout-details"]`). Untrusted
   * merchant content: read it with `parseCheckoutDetailsRequest` (wrap it as
   * `{ "haven-checkout-details": value }`), which treats anything malformed as
   * no request. Absent when the challenge asked for nothing.
   */
  checkoutDetailsRequest?: unknown
}

/** @internal */
export interface RawX402MerchantCallContext {
  payment_id: string
  merchant_url: string
  tool_name: string
  arguments?: Record<string, unknown>
  mcp_transport?: { handshake_required: boolean; source: 'path' | 'bazaar' }
  catalog_name?: string
  /** #4872: the merchant's checkout-details request from the stored challenge, verbatim and untrusted. */
  checkout_details_request?: unknown
  error?: string
  error_code?: string
  status?: string
}

/**
 * Response shape of `findX402IntentByIdempotencyKey` — the read-only state of
 * the caller's own x402 intent for an idempotency key (#3739).
 */
export interface X402IntentByKey {
  paymentId: string
  status: string
  /** `null` when the stored row does not say (never guessed). */
  settlementScheme: 'erc7710' | 'eip3009' | null
  resourceUrl: string | null
  expiresAt: string | null
  /** True only for a `pending_signature` intent whose `expiresAt` is still in the future. */
  windowOpen: boolean
  taskBudgetId: string | null
  /** Atomic amount, as a string. */
  amountAtomic: string
  /** #3739 review: token contract of `amountAtomic`, so a whole-token cap can be converted. */
  asset: string | null
  network: string
}

/** @internal */
export interface RawX402IntentByKey {
  payment_id: string
  status: string
  settlement_scheme: 'erc7710' | 'eip3009' | null
  resource_url: string | null
  expires_at: string | null
  window_open: boolean
  task_budget_id: string | null
  amount_atomic: string
  asset?: string | null
  network: string
}

/** Quote parsed from an HTTP 402 response without creating a Haven payment. */
export interface X402Quote {
  rail: 'x402'
  idempotencyKey: string
  paymentRequired: X402PaymentRequired
  accepted: X402PaymentOption
  /**
   * #2054: which selector produced `accepted`, and therefore which entry every
   * amount on this quote describes. `'standard'` is the untagged,
   * EIP-3009-settleable entry; `'erc7710'` means the merchant advertises NO
   * standard entry, so the quote describes its erc7710 one — settleable only
   * from a delegation-rail account, a fact the quote layer cannot see (the
   * rail is a property of the ACCOUNT, not of the 402). This field is
   * descriptive: the actual settlement scheme is still chosen later, with the
   * rail in hand, by `selectX402SettlementScheme`.
   */
  acceptedScheme: 'standard' | 'erc7710'
  request: X402RequestSnapshot
  mcpTransport?: X402McpTransport
  resourceUrl: string
  /** #3097: `resourceUrl` (the merchant's declaration) is not `request.url` (what was quoted). */
  resourceUrlDiffersFromRequest: boolean
  description: string | null
  mimeType: string | null
  amountAtomic: string
  amount: string
  token: string
  /**
   * #1351: decimals for `asset` on `network`, resolved from the SAME
   * address→token binding that produced `token` — the quote's own authority on
   * how many atomic units one human unit is. `null` when the merchant's asset
   * is not a token Haven recognises on that network, in which case `token` is
   * an unverified fallback label and NO human→atomic conversion is safe.
   * Consumers converting a human-denominated figure (a user-intent spending
   * cap) MUST fail closed on `null` rather than assume 6.
   */
  decimals: number | null
  asset: string
  network: string
  chainId: number | null
  merchantAddress: string
  maxTimeoutSeconds: number
}

/** State bundle an agent can persist while waiting for manual x402 approval. */
export interface X402ResumeState {
  rail: 'x402'
  paymentId: string
  idempotencyKey: string
  paymentRequired: X402PaymentRequired
  accepted: X402PaymentOption
  url: string
  request?: X402RequestSnapshot
  resourceUrl: string
  description: string | null
  amountAtomic: string
  amount: string
  token: string
  asset: string
  network: string
  chainId: number | null
  merchantAddress: string
}

// #1328: MppAuthorizationOptions / MppQuote / MppResumeState / ResumeAuthorizedMppInput
// / ResumeMppPaymentInput / MachinePaymentChallenge / MachinePaymentReceipt were
// the wire types for the retired mpp_demo challenge/quote/resume client surface
// (`quoteMpp` / `payMppChallenge` / `resumeMppPayment` / `authorizeMachinePayment`,
// all removed from client.ts). `MachinePaymentRail` stays — it is still the read-path
// vocabulary for historical payment/evidence/status rows (mpp_demo, mpp_crypto,
// stripe_deposit, spt all remain valid values there).

export type PaymentResumeState = X402ResumeState

export interface ResumeAuthorizedX402Input extends X402AuthorizationOptions {
  /** Payment or approval request ID returned by authorizeX402 / haven.fetch. */
  paymentId: string

  /** Original or freshly parsed x402 requirements for the merchant retry. */
  paymentRequired: X402PaymentRequired

  /**
   * @internal #4872: run after the resume's own checks (the status read, the
   * resumability check and the already-settled check) and BEFORE the payment
   * header is re-signed. `resumeX402Payment` decides checkout details here,
   * so a refusal reports a payment that really is funded and resumable, and
   * leaves the authorization unused. Not called on an in-process cached
   * receipt.
   */
  beforeResign?: () => Promise<void>
}

export interface ResumeX402PaymentInput extends X402AuthorizationOptions {
  /** Payment or approval request ID returned by authorizeX402 / haven.fetch. */
  paymentId: string

  /** Original paid URL. If paymentRequired is omitted, Haven will call it once to re-read the 402 challenge. */
  url: string

  /** Original fetch options. Reused for the 402 probe and final merchant retry. */
  init?: RequestInit

  /** Serializable original request captured by quoteX402() / pending approval errors. */
  request?: X402RequestSnapshot

  /** Original or freshly parsed x402 requirements. Supplying this avoids an extra merchant 402 probe. */
  paymentRequired?: X402PaymentRequired
}

// ── Machine Payment Types ───────────────────────────────────────
//
// The wire-shape TYPES for the retired mpp_demo challenge/quote/resume
// client surface (MachinePaymentChallenge, MachinePaymentReceipt,
// MppAuthorizationOptions, ResumeAuthorizedMppInput, ResumeMppPaymentInput)
// were removed with it (#1328). MachinePaymentRail stays: it is still the
// read-path vocabulary on historical payment/evidence/status responses.

export type MachinePaymentRail =
  | 'x402'
  | 'mpp_demo'
  | 'mpp_crypto'
  | 'stripe_deposit'
  | 'spt'

export interface HavenAgent {
  id: string
  name: string
  status: string
  /** The agent's Haven account (smart account) address. */
  accountAddress: string
  delegateAddress: string
  chainId: number
  /**
   * Which on-chain policy primitive gates this agent's spend (#1306): the
   * legacy Safe AllowanceModule (retired — no account can enter it since
   * #1984, and it cannot spend since #1986) or the delegation
   * rail's active budget delegations (#1090). Read-only reporting — the
   * on-chain state is the actual gate either way, this only says which
   * mechanism a caller should read/derive from.
   */
  executionRail: 'legacy' | 'delegation'
  /**
   * #3772: non-null when a later `connect --replace` on this machine retired
   * this agent's directory and installed a replacement — the session reading
   * this is still running as the OLD agent. Warning only: nothing is paused or
   * revoked, and the old agent keeps any budget it still holds until the user
   * removes it. Null when not superseded, and on an older backend that sends nothing.
   */
  supersededBy: HavenAgentSupersession | null
  /**
   * #4721: this agent's own Agent Passport reference, or null when it has no
   * anchored passport (none, pending or failed), when the read failed, and on
   * an older backend that sends nothing. Present `attestationUid` + `chainId`
   * to a merchant that asks for them; never treat `verifyUrl` as authority —
   * a merchant resolves the UID against a Haven verifier it already pins.
   */
  passport: HavenAgentPassport | null
}

/** #4721: an anchored passport's compact reference. */
export interface HavenAgentPassport {
  attestationUid: string
  chainId: number
  /** A convenience link to Haven's verifier; absent when the deployment cannot honestly emit one. */
  verifyUrl?: string
}

/** #3772: the "this agent was replaced" notice carried by agent reads. */
export interface HavenAgentSupersession {
  replacementAgentId: string
  supersededAt: string
  warning: string
  nextAction: typeof AgentPaymentNextAction.StopAndTellUser
  /** Why no Haven tool follows: the next step is the user's. */
  nextToolOmittedReason: string
}

export interface HavenAllowance {
  id: string
  tokenAddress: string
  tokenSymbol: string
  configuredAmount: string
  resetPeriodMin: number
  /**
   * #3731: whether the account's balance can back THIS row's WHOLE remaining
   * period budget. `false` is a heads-up to mention to the user, never a
   * refusal — a budget larger than the balance is a normal setup (an owner
   * may top up weekly) and says nothing certain about the next payment;
   * `null` when unverifiable (the chain read failed, or `remaining` was not
   * read live — `onchain.remainingIsFromChain` false). Always present: any
   * non-boolean wire value, including an absent one, maps to `null` rather
   * than `undefined`. The key is absent on the WIRE when the remaining is 0
   * (`balance >= 0` would be a vacuous true). Rows for one token are each
   * compared alone — they do not add up. Never a balance figure.
   */
  fundsCoverRemaining: boolean | null
  /**
   * #4355: when THIS budget next refills — the end of its current period
   * (ISO 8601), or its start for a budget not yet started. `null` when it
   * never refills again (it ends first), and on a backend that predates the
   * field. With a remaining of 0 it says the budget is spent for this period
   * and when it comes back — not that nobody approved one.
   */
  nextRefillAt: string | null
  /**
   * #3518: this budget's SCOPE, so an agent holding more than one budget
   * for a token can name the merchant-locked one before paying. The
   * recipient pin is null for an open budget; `merchantId` is set only on a
   * #3331 merchant-locked budget (which always carries a pin). Additive —
   * undefined on an older backend that does not send them.
   */
  delegationHash?: string
  recipientAddress?: string | null
  merchantId?: string | null
  /**
   * #3518: the Haven-side reservation against this budget — the sum of its
   * open, unexpired task- and sub-budget children's caps, in ATOMIC units.
   * Reported beside `onchain.remaining` and never folded into it (the
   * on-chain figure stays authoritative; a reservation releases on
   * close/expire without any chain event). `'0'` also covers a failed
   * read — the sum is best-effort server-side. Additive; undefined on an
   * older backend.
   */
  reservedHavenAtomic?: string
  /**
   * #3128: human-readable `onchain.remaining`, e.g. "4.96 USDC" — the SAME
   * string {@link HavenAgentAllowanceSummary.remainingDisplay} carries for
   * this allowance, computed by one function from `onchain.remaining` and
   * the token's decimals, so the two reads cannot disagree. Additive; the
   * wire carries no display form (it is derived client-side).
   */
  remainingDisplay: string
  onchain: {
    amount: string
    spent: string
    remaining: string
    effectiveSpent: string
    resetTimeMin: number
    lastResetMin: number
    nonce: number
    isResetPending: boolean
    /**
     * Delegation rail only (#1319, provenance for #1145's fallback): true
     * when `remaining` came from a live on-chain enforcer read, false when
     * the read failed and `remaining` is the fallback full configured
     * budget. Undefined on the legacy AllowanceModule rail, which has no
     * fallback concept. Reporting only — the on-chain policy remains the
     * actual spend gate either way.
     */
    remainingIsFromChain?: boolean
  }
}

export interface HavenAllowanceSummary {
  agentId: string
  accountAddress: string
  delegateAddress: string
  chainId: number
  allowances: HavenAllowance[]
  /**
   * #4352 (additive, decision 5): when the agent's only budgets for this
   * chain have ENDED, the latest ended budget's expiry (ISO 8601) — read by
   * the same narrow expired-row query the refusal answers use. `null`
   * whenever `allowances` has a row for this chain: a live or dormant budget
   * is never reported as ended, even when an older ended row exists beside
   * it. The date is answered only when `allowances` is empty and an expired
   * row exists. `null` on a backend that predates the field.
   */
  budgetEndedAt: string | null
  /** #3772: see {@link HavenAgent.supersededBy}. */
  supersededBy: HavenAgentSupersession | null
}

/**
 * Post-purchase allowance/budget summary attached to a settled x402 payment
 * (#1310). Read-only reporting — the on-chain policy remains the actual
 * spend gate either way, this only says what is left after the purchase.
 *
 * #3464: the canonical key spelling is the ONE `haven_get_agent`'s
 * `allowances[]` rows use — the read the server tells an agent to make
 * first — with the figures named `remainingAtomic`, `remainingDisplay`,
 * `resetPeriodMin`, `tokenSymbol`, `tokenAddress`. Deliberately the SAME
 * spelling as #1306's catalog-purchase preflight `allowance` block (never a
 * new spelling; the hosted result types carry the same names),
 * minus the preflight-only `sufficient` field: post-purchase reporting
 * answers "what is left", not "was this purchase covered". Read through the
 * exact same source as {@link HavenAllowanceSummary} / `haven_get_allowances`
 * (`GET /machine-payments/allowances`; delegation-rail values are the #1090
 * `deriveDelegationBudgets`-backed enforcer read, never `agent_allowances`),
 * so this can never disagree with `haven_get_allowances` for the same
 * fixture.
 *
 * The snake_case keys below are DEPRECATED since #3464 and kept for one
 * deprecation window so existing readers keep working; every value is also
 * emitted under the camelCase name above. Removal condition: once
 * `packages/qa-agent` reads the camelCase keys on a released qa-agent build,
 * the snake_case keys go — tracked as the additive-window close, not a
 * separate decision. The new keys stay OPTIONAL on this exported type so
 * existing constructors keep type-checking unchanged.
 */
export interface PostPurchaseAllowanceSummary {
  /**
   * Which on-chain policy primitive gates this agent's spend (#1306
   * labeling). #3464: `'legacy'` removed — unreachable since #1986/#2020
   * (`GET /machine-payments/allowances` answers 410 before this summary is
   * built), superseding #2265's keep-as-declared rationale; the public
   * {@link HavenAgent.executionRail} keeps its declared union.
   */
  rail: 'delegation'
  /** Remaining atomic units, read through the same source as {@link HavenAllowance.onchain.remaining}. */
  remaining_atomic: string
  /**
   * @deprecated #3464 — use `remainingAtomic` (same value). Kept for the
   * deprecation window; removed once `packages/qa-agent` reads the camelCase
   * keys.
   */
  remaining_display?: string
  /** @deprecated #3464 — use `tokenSymbol` (same value). Same removal condition. */
  token_symbol?: string
  /** @deprecated #3464 — use `tokenAddress` (same value). Same removal condition. */
  token_address?: string
  /** @deprecated #3464 — use `resetPeriodMin` (same value). Same removal condition. */
  reset_period?: number
  /**
   * Which source produced the figures. #3464: `'allowance_module'` removed
   * for the same unreachability as `rail: 'legacy'` above.
   */
  source: 'active_delegations'
  /** Remaining atomic units — the same figure `remaining_atomic` carries. Optional on the type, always emitted at runtime. */
  remainingAtomic?: string
  /**
   * Human-readable remaining, formatted by the ONE shared formatter
   * (`formatRemainingDisplay`) — always emitted at runtime, never omitted:
   * an unknown-decimals token gets the same explicit atomic label
   * `haven_get_agent`'s `allowances[]` rows carry. Optional on the type so
   * existing constructors stay valid.
   */
  remainingDisplay?: string
  /** Minutes — mirrors {@link HavenAllowance.resetPeriodMin} / the delegation's period. */
  resetPeriodMin?: number
  tokenSymbol?: string
  tokenAddress?: string
}

/**
 * #3126 — the answer to "is there money actually HELD behind my budget?",
 * asked as a sufficiency signal rather than a balance.
 *
 * Every other agent-readable figure in this package describes SPEND
 * AUTHORITY — what the agent is PERMITTED to move this period
 * ({@link HavenAllowanceSummary}). This shape answers the different question
 * of whether the account HOLDS funds behind that authority, and deliberately
 * answers it as `covered: boolean | null`, never as a figure: a constrained
 * actor has no business reading the treasury total, and the boolean answers
 * the only decision an agent has (attempt the payment, or tell the user
 * funds are missing).
 *
 * The naming keeps the two concepts apart (the #3126 binding constraint):
 * `budgetRemainingAtomic` is AUTHORITY — the same value
 * {@link HavenAllowanceSummary} reports per token as `onchain.remaining` —
 * while `covered` speaks only of HELD funds. Nothing here is named like the
 * authority fields (`remaining`, `available`); nothing here returns a
 * balance.
 *
 * `covered: null` means the chain read FAILED — unverifiable, never a
 * guess. The same honesty rule `x402-funding-leg.ts`'s `delegateCanFund`
 * established (#1521): treat null as "we do not know", not as "funded" or
 * as absence; `coverageError` carries why.
 */
export interface HavenBalanceCoverage {
  /**
   * true: the chain reports the agent's account holds at least
   * `checkedAmountAtomic` of the token. false: the chain read succeeded and
   * reports LESS — tell the user funds are missing rather than retrying.
   * null: the chain read failed — unverifiable, never treated as absence.
   */
  covered: boolean | null
  /** Present only when `covered` is null: why the chain read could not answer. */
  coverageError?: string
  chainId: number
  tokenAddress: string
  tokenSymbol: string
  /** The amount the coverage question was asked about, in atomic units. */
  checkedAmountAtomic: string
  /**
   * Context, AUTHORITY not holdings: the agent's remaining spend authority
   * for the requested token, in atomic units — the same derivation
   * {@link HavenAllowanceSummary} reports (`onchain.remaining`; the #1090
   * derivation, the #1145 enforcer read). Zero when no active budget row
   * names the token. Compare it with `covered`, never instead of it.
   */
  budgetRemainingAtomic: string
  /**
   * Provenance of `budgetRemainingAtomic` (#1319, same semantics as
   * {@link HavenAllowance.onchain.remainingIsFromChain}): true when the
   * budget figure came from a live enforcer read, false when it fell back
   * to the configured budget. Absent when no budget row existed for the
   * token (nothing was read).
   */
  budgetRemainingIsFromChain?: boolean
  /**
   * #3518: present only when `budgetRemainingAtomic` is "0" because the
   * agent has no OPEN budget for the token but holds live merchant-locked
   * budgets — their recipients (lowercase). Those budgets pay only these
   * addresses; `getAllowances()` reports their remaining figures.
   */
  budgetRecipientAddresses?: string[]
}

/** @internal wire shape of {@link HavenBalanceCoverage}. */
export interface RawHavenBalanceCoverage {
  covered: boolean | null
  coverage_error?: string
  chain_id: number
  token_address: string
  token_symbol: string
  checked_amount_atomic: string
  budget_remaining_atomic: string
  budget_remaining_is_from_chain?: boolean
  budget_recipient_addresses?: string[]
}

/**
 * Affirmative spend-readiness for the authenticated agent, derived from the raw
 * agent status plus the remaining spend authority the backend reports per rail
 * (the active budget delegation on the delegation rail — #1135; the retired
 * AllowanceModule rail used an on-chain allowance instead):
 * - `ready`         — active and at least one token has remaining spend authority.
 * - `needs_approval`— active but no remaining spend authority to auto-spend.
 *                     The over-budget outcome differs by rail: on the retired
 *                     AllowanceModule rail the payment was queued for the wallet
 *                     owner to approve in Haven; on the delegation rail there is
 *                     NO approval queue — an over-budget redemption reverts
 *                     on-chain, so the owner must grant or raise the budget in
 *                     Haven before the agent can pay.
 * - `revoked`       — the agent's status is not `active`; nothing auto-executes.
 *
 * Note: a hard-paused/disabled credential is rejected by the API before this
 * call returns, so it surfaces as an API error rather than `revoked`. `revoked`
 * is reached when the request authenticates but the agent status is non-active.
 *
 * Wallet token balance is intentionally NOT folded into the readiness value
 * itself — `ready` stays an AUTHORITY signal (installed consumers switch on
 * its value set) — but the account's ability to back it is reported beside
 * it: the allowances rows carry `fundsCoverRemaining` (#3731), null when
 * unverifiable, and an underfunded prepare surfaces at pay time as
 * `PREPARE_REVERTED` with `revert_cause: "insufficient_balance"`, never
 * `INSUFFICIENT_FUNDS`.
 */
export type HavenAgentReadiness = 'ready' | 'needs_approval' | 'revoked'

/**
 * Compact, agent-facing per-token spend authority for the bootstrap summary.
 *
 * #3128: a deliberately DIFFERENT view of the same allowance as
 * {@link HavenAllowance} — flat, no `onchain` block, no spent/nonce/reset-time
 * detail — but never a disjoint one: every field here is present on or
 * derived from the {@link HavenAllowance} with the same `id`, and
 * `remainingAtomic` / `remainingDisplay` equal that allowance's
 * `onchain.remaining` / `remainingDisplay` byte for byte (pinned by test). A
 * client that wants the id AND a display amount can therefore use either
 * read alone.
 */
export interface HavenAgentAllowanceSummary {
  /** #3128: the {@link HavenAllowance.id} this row summarises. */
  id: string
  tokenSymbol: string
  /** #3128: the {@link HavenAllowance.tokenAddress}. */
  tokenAddress: string
  /** Live on-chain remaining allowance in atomic units. */
  remainingAtomic: string
  /** Human-readable remaining, e.g. "4.96 USDC". */
  remainingDisplay: string
  /** Configured allowance amount in whole token units (human decimal, e.g. "1.00" — NOT atomic; on-chain.amount is the atomic figure). */
  configuredAmount: string
  resetPeriodMin: number
  isResetPending: boolean
  /**
   * #3731: the {@link HavenAllowance.fundsCoverRemaining} projection —
   * whether the account's balance can back this row's whole remaining
   * period budget. `false` is a heads-up to mention to the user, not a
   * refusal; `null` when unverifiable. Same provenance rule as the detailed
   * read: any non-boolean wire value maps to `null`, never `undefined`.
   */
  fundsCoverRemaining: boolean | null
  /** #4355: the {@link HavenAllowance.nextRefillAt} projection. */
  nextRefillAt: string | null
}

/**
 * One-shot "am I ready?" bootstrap: identity + live spend authority + a
 * readiness signal, so an agent can answer "who am I and can I pay right now"
 * from a single call at session start. Superset of {@link HavenAgent}.
 */
export interface HavenAgentSummary extends HavenAgent {
  /**
   * @deprecated Use {@link HavenAgentSummary.spend_authority_readiness} —
   * same value, honest name. This signal covers hosted identity + on-chain
   * spend authority ONLY; it says nothing about the LOCAL signer, which the
   * hosted side cannot see (verify via a signer tool or connect --doctor).
   * Kept as an alias; removal earliest after the next release train (#1590).
   */
  readiness: HavenAgentReadiness
  /**
   * Spend-authority readiness: hosted identity + on-chain remaining spend
   * authority. Deliberately named for what it covers — the LOCAL signer's
   * availability is NOT included and must be verified separately (a signer
   * tool call, or the connector's `--doctor`, whose exact command this build
   * renders from `HAVEN_CONNECTOR_CHANNEL` — see `connector-channel.ts`).
   */
  spend_authority_readiness: HavenAgentReadiness
  /**
   * #4355 (additive; the readiness values are unchanged — #4349 decision 5):
   * set only when readiness is `needs_approval` BECAUSE every live budget is
   * spent for its period — `allowances[]` has rows, all at remaining 0. It is
   * the earliest {@link HavenAgentAllowanceSummary.nextRefillAt} among them:
   * wait until then, or ask the owner to raise the budget. `null` otherwise:
   * ready, revoked, no budget approved (`allowances[]` empty), or a spent
   * budget that ends before it would refill.
   */
  budgetRefillsAt: string | null
  /**
   * #4352 (additive; the readiness values are unchanged — #4349 decision 5):
   * set only when readiness is `needs_approval` BECAUSE the agent's only
   * budget(s) have ENDED — `allowances[]` is empty and the server's
   * expired-row read found one. The ended budget's expiry (ISO 8601): waiting
   * will not help; ask the owner to set a new one. `null` otherwise — ready,
   * revoked, no budget approved at all, live rows present (whether spendable
   * or all spent — the latter is {@link HavenAgentSummary.budgetRefillsAt}'s
   * case), or a backend that predates the field.
   */
  budgetEndedAt: string | null
  allowances: HavenAgentAllowanceSummary[]
  /**
   * #3329: open, unexpired task budgets — a derived VIEW, same discipline as
   * {@link HavenAgentSummary.allowances}. Populated from
   * `GET /task-budgets?status=open`; empty (never throws) against a backend
   * that predates #3329's route (a 404 there is treated as "no task
   * budgets", not a fetch failure).
   */
  taskBudgets: HavenTaskBudgetSummary[]
  /**
   * #3506: the sub-budget rows THIS agent must still sign as the DELEGATING
   * agent — the owner issued a sub-budget (a parent-child row for this agent
   * plus a grant to the sub-agent), and each row is `pending` until this
   * agent's delegate key signs it (or `closing` until it signs the close).
   * A derived VIEW, populated from `GET /sub-budgets?status=awaiting_signature`;
   * empty (never throws) against a backend that predates the filter.
   */
  pendingSubBudgetSignatures: HavenPendingSubBudgetSignature[]
}

/**
 * #3506: one sub-budget row awaiting THIS agent's signature — what
 * `haven_get_agent` carries per row so the agent can call
 * `haven_sign { sub_budget_id }` then `haven_submit { sub_budget_id, signature }`.
 */
export interface HavenPendingSubBudgetSignature {
  subBudgetId: string
  /** The parent-child row a grant hangs under; null on the parent-child row itself (they share a tree). */
  parentSubBudgetId: string | null
  /** `open`: sign the child delegation (row is pending). `close`: sign the revocation (row is closing). */
  purpose: 'open' | 'close'
  /** `parent-child`: this agent's own narrowing of its budget. `grant`: the slice delegated to the sub-agent. */
  what: 'parent-child' | 'grant'
  /** The sub-agent that holds the grant; null on this agent's own parent-child row. */
  subAgentId: string | null
  tokenAddress: string
  recipientAddress: string | null
  periodAmountAtomic: string
  expiresAt: number
  isExpired: boolean
}

/** #3506: sub-budget lifecycle status, as the wire names it. */
export type HavenSubBudgetStatus = 'pending' | 'open' | 'closing' | 'closed'

/** #3330: the wire shape of `components.schemas.SubBudget` (snake_case). */
export interface RawSubBudget {
  id: string
  agent_id: string
  parent_agent_id: string
  parent_sub_budget_id: string | null
  chain_id: number
  token_address: string
  recipient_address: string | null
  parent_delegation_hash: string
  delegation_hash: string
  label: string | null
  period_amount_atomic: string
  status: HavenSubBudgetStatus
  expires_at: number
  is_expired: boolean
  created_at: string
  opened_at: string | null
  closed_at: string | null
  close_tx_hash: string | null
}

/** #3506: `RawSubBudget`, camelCased — what the SDK sub-budget methods return. */
export interface HavenSubBudget {
  id: string
  agentId: string
  parentAgentId: string
  parentSubBudgetId: string | null
  chainId: number
  tokenAddress: string
  recipientAddress: string | null
  parentDelegationHash: string
  delegationHash: string
  label: string | null
  periodAmountAtomic: string
  status: HavenSubBudgetStatus
  expiresAt: number
  isExpired: boolean
  createdAt: string
  openedAt: string | null
  closedAt: string | null
  closeTxHash: string | null
}

/** #3506: `POST /sub-budgets/:id/submit` — opened (from pending) or closed (from closing). */
export interface SubmitSubBudgetResult {
  subBudget: HavenSubBudget
  status: 'open' | 'closed'
  /** Present only once the close UserOp lands (`status === 'closed'` from `closing`). */
  closeTxHash?: string
}

/** #3506: the sign data a live-child close returns (the revocation UserOp's typed data). */
export interface HavenSubBudgetCloseSignData {
  signature_scheme: 'eip712_userop'
  typed_data: Record<string, unknown>
  user_op_hash: string
}

/** #3506: `POST /sub-budgets/:id/close`. */
export interface CloseSubBudgetResult {
  subBudget: HavenSubBudget
  /** `closed` on a trivial close (never signed, or `open` and already expired) or when the chain already shows it disabled; absent when a close signature is pending. */
  status?: 'closed'
  /** Present only when the close needed a signature (a live child, or any `closing` row — #3923). */
  signData?: HavenSubBudgetCloseSignData
  nextAction?: string
}

export interface RawSubmitSubBudgetResponse {
  sub_budget: RawSubBudget
  status: 'open' | 'closed'
  close_tx_hash?: string
}

export interface RawCloseSubBudgetResponse {
  sub_budget: RawSubBudget
  status?: 'closed'
  sign_data?: HavenSubBudgetCloseSignData
  next_action?: string
}

/** #3329: task-budget lifecycle status, as the wire names it. */
export type HavenTaskBudgetStatus = 'pending' | 'open' | 'closing' | 'closed'

/** #3329: the wire shape of `components.schemas.TaskBudget` (snake_case). */
export interface RawTaskBudget {
  id: string
  agent_id: string
  chain_id: number
  token_address: string
  recipient_address: string | null
  parent_delegation_hash: string
  delegation_hash: string
  label: string | null
  max_atomic: string
  /**
   * #3501: what the child has spent so far, read live from the enforcer's
   * `spentMap` for the delegation hash. Present on GET reads of an OPEN task
   * budget only; null when the on-chain read failed; absent on responses
   * that did not read the chain.
   */
  spent_atomic?: string | null
  /**
   * #3501: `max_atomic` minus `spent_atomic`, clamped at zero — what the
   * chain will still allow. Never fabricated: a failed read is null, never
   * the full cap.
   */
  remaining_atomic?: string | null
  /**
   * #3501: provenance of `remaining_atomic`, the same honesty flag the
   * parent allowance carries (`onchain.remaining_is_from_chain`, #1319):
   * true when it came from the live enforcer read, false when that read
   * failed (spent/remaining are then null). Present only where the read was
   * attempted.
   */
  remaining_is_from_chain?: boolean
  status: HavenTaskBudgetStatus
  expires_at: number
  is_expired: boolean
  /**
   * #3922: the backend's single liveness answer (pending/open/closing and not
   * expired — the `status=live` set). Optional: an older backend omits it, and
   * a missing value means "derive from `status` + `is_expired`", never false.
   */
  is_live?: boolean
  created_at: string
  opened_at: string | null
  closed_at: string | null
  close_tx_hash: string | null
}

/** #3329: `RawTaskBudget`, camelCased — what every SDK task-budget method returns. */
export interface HavenTaskBudget {
  id: string
  agentId: string
  chainId: number
  tokenAddress: string
  recipientAddress: string | null
  parentDelegationHash: string
  delegationHash: string
  label: string | null
  maxAtomic: string
  /**
   * #3501: camelCase form of `spent_atomic` — the live enforcer figure.
   * Present on GET reads of an open task budget; null when the read failed;
   * absent when the response did not read the chain.
   */
  spentAtomic?: string | null
  /**
   * #3501: what the chain will still allow through this child (cap minus
   * spent, clamped at zero). A failed read is null — never the full cap.
   */
  remainingAtomic?: string | null
  /**
   * #3501: provenance of `remainingAtomic`, the parent allowance's honesty
   * flag (`onchain.remainingIsFromChain`, #1319) on the task-budget surface.
   */
  remainingIsFromChain?: boolean
  status: HavenTaskBudgetStatus
  expiresAt: number
  isExpired: boolean
  /** #3922: camelCase `is_live`; absent when the backend predates it (presence preserved). */
  isLive?: boolean
  createdAt: string
  openedAt: string | null
  closedAt: string | null
  closeTxHash: string | null
}

/**
 * #3329: the condensed row `getAgentSummary()` carries per open, unexpired
 * task budget — enough to render a "reserved by open task budgets" line and
 * a task-budget list without a second read.
 *
 * #3501: each row also carries the budget-visibility figure the issue asks
 * for — what the chain will still allow through this child — so an agent
 * reading `haven_get_agent` can tell BEFORE its next payment whether the
 * task budget will refuse it. `remainingAtomic` is null when the on-chain
 * read failed (never the full cap as remaining), and
 * `remainingIsFromChain` is the same honesty flag the parent allowance's
 * `onchain.remainingIsFromChain` carries (#1319): true = live enforcer
 * read, false = the read failed and the figures are null.
 */
export interface HavenTaskBudgetSummary {
  id: string
  label: string | null
  tokenAddress: string
  maxAtomic: string
  maxDisplay: string
  /**
   * #3501: spent so far through this child, from the enforcer's `spentMap`.
   * Null when the on-chain read failed; also null for a budget whose
   * delegation the read could not speak for.
   */
  spentAtomic: string | null
  /**
   * #3501: `maxAtomic` minus spent, clamped at zero. Null — never the full
   * cap — when the on-chain read failed.
   */
  remainingAtomic: string | null
  /**
   * #3501: true when `remainingAtomic` came from the live enforcer read,
   * false when that read failed (spent/remaining are then null).
   */
  remainingIsFromChain: boolean
  /**
   * #3501: human form of `remainingAtomic` ("0.001 USDC"), derived by the
   * same formatter as `maxDisplay`. Null exactly when `remainingAtomic` is
   * null — a failed read never renders as an amount.
   */
  remainingDisplay: string | null
  recipientAddress: string | null
  expiresAt: number
  /**
   * #3518: the budget's lifecycle status (`pending` | `open` | `closing` |
   * `closed`) — `haven_get_agent` lists closing and pending budgets too (a
   * close refusal says "re-check the budget's status", so the status must
   * be readable there), and an agent that only ever saw open rows could
   * not. Additive; undefined on a stale cached read from an older client
   * build.
   */
  status?: HavenTaskBudgetStatus
  isExpired?: boolean
}

/**
 * `precheckBudget()`'s 200 answer. #3518: the `budget_*` fields name the
 * budget the compare ran against — the one the payment would draw on
 * (absent when no budget row matched the token).
 */
export interface BudgetPrecheckResult {
  sufficient: boolean
  remaining_atomic: string
  remaining_is_from_chain?: boolean
  replay?: boolean
  budget_id?: string
  budget_delegation_hash?: string
  budget_recipient_address?: string | null
  budget_merchant_id?: string | null
}

/** #3329: `POST /task-budgets` and `POST /task-budgets/:id/close` — the sign-then-submit envelope. */
export interface HavenTaskBudgetSignData {
  signature_scheme: 'eip712_delegation' | 'eip712_userop'
  typed_data: Record<string, unknown>
}

export interface OpenTaskBudgetResult {
  taskBudget: HavenTaskBudget
  signData: HavenTaskBudgetSignData
  nextAction: string
  instructions: string
}

export interface CloseTaskBudgetResult {
  taskBudget: HavenTaskBudget
  status: HavenTaskBudgetStatus
  /** Present only when the close needed a signature (an OPEN, unexpired budget). */
  signData?: HavenTaskBudgetSignData
  nextAction?: string
}

export interface SubmitTaskBudgetResult {
  taskBudget: HavenTaskBudget
  status: HavenTaskBudgetStatus
  /** Present only once the close UserOp lands (`status === 'closed'` from `closing`). */
  closeTxHash?: string
}

/** #3329: `GET /task-budgets/:id/sign-context` — `purpose: 'open'` shape. */
export interface TaskBudgetOpenSignContext {
  taskBudgetId: string
  purpose: 'open'
  taskSignContextVersion: number
  typedData: Record<string, unknown>
  expected: {
    delegateAccount: string
    chainId: number
    tokenAddress: string
    maxAmountAtomic: string
    recipientAddress: string | null
    expiresAt: number
    parentDelegationHash: string
  }
}

/** #3329: `GET /task-budgets/:id/sign-context` — `purpose: 'close'` shape. */
export interface TaskBudgetCloseSignContext {
  taskBudgetId: string
  purpose: 'close'
  taskSignContextVersion: number
  typedData: Record<string, unknown>
  userOperation: Record<string, unknown>
  userOpHash: string
  expected: {
    delegateAccount: string
    chainId: number
    delegationHash: string
  }
}

export type TaskBudgetSignContext = TaskBudgetOpenSignContext | TaskBudgetCloseSignContext

// ── Task-budget wire responses ──────────────────────────────────────────

export interface RawOpenTaskBudgetResponse {
  task_budget: RawTaskBudget
  sign_data: HavenTaskBudgetSignData
  next_action: string
  instructions: string
}

export interface RawSubmitTaskBudgetResponse {
  task_budget: RawTaskBudget
  status: HavenTaskBudgetStatus
  close_tx_hash?: string
}

export interface RawCloseTaskBudgetResponse {
  task_budget: RawTaskBudget
  status: HavenTaskBudgetStatus
  sign_data?: HavenTaskBudgetSignData
  next_action?: string
}

export interface RawTaskBudgetSignContext {
  task_budget_id: string
  purpose: 'open' | 'close'
  task_sign_context_version: number
  typed_data: Record<string, unknown>
  user_operation?: Record<string, unknown>
  user_op_hash?: string
  expected: Record<string, unknown>
}

/**
 * #2960 — one party vocabulary for "who paid" a Haven payment, additive
 * alongside every existing lone `payer*`/`*Address` field (same discipline
 * as the #2907 `safe`/`account` dual-emit, except these four are DISTINCT
 * addresses, not same-value twins of one old field).
 */
export interface PaymentParties {
  treasuryAccount: string | null
  delegate: string | null
  delegateAccount: string | null
  merchant: string | null
  /**
   * #3332: the paying agent's owner's company details — additive, present
   * only when the backend has `HAVEN_OWNER_COMPANY_DETAILS` on AND the owner
   * saved details; absent (not `undefined`-valued, the KEY is absent)
   * otherwise. `viesStatus: 'valid'` means VIES accepted the VAT number —
   * never render that as "verified" (see Haven's agent-passport docs on the
   * same naming discipline).
   *
   * Present only on the receipt surfaces — `GET /payments/:id/receipt` and
   * `GET /machine-payments/receipts` (`HavenClient.getReceipt()`,
   * `listReceipts()`/`listReceiptsPage()`) — never on `GET
   * /machine-payments/:id/status` (`getPaymentStatus`) or the evidence-attach echo,
   * even with the feature on: those report payment/settlement state, not the
   * buyer's company details (out of scope for #3332, see
   * docs/product/owner-company-details.md).
   */
  buyer?: PaymentPartiesBuyer
}

export interface PaymentPartiesBuyer {
  legalName: string
  /** ISO 3166-1 alpha-2. */
  country: string
  /** For a sole trader this IS the personal identity number. */
  orgNumber: string
  vatNumber: string | null
  viesStatus: 'pending' | 'valid' | 'invalid' | 'not_verifiable' | null
  viesCheckedAt: string | null
}

/** @internal wire shape of {@link PaymentParties}. */
export interface RawPaymentParties {
  treasury_account: string | null
  delegate: string | null
  delegate_account: string | null
  merchant: string | null
  buyer?: RawPaymentPartiesBuyer
}

/** @internal wire shape of {@link PaymentPartiesBuyer}. */
export interface RawPaymentPartiesBuyer {
  legal_name: string
  country: string
  org_number: string
  vat_number: string | null
  vies_status: 'pending' | 'valid' | 'invalid' | 'not_verifiable' | null
  vies_checked_at: string | null
}

/**
 * #3132 (owner decision 3 on #3130): what population a list row came from and
 * what narrowed it, as two values. Receipts are `{ source: 'agent', filter:
 * null }` — this agent's evidence rows only, no query-time narrowing. The
 * wallet feed (`GET /transactions`, the CLI's `activity list`) is
 * `source: 'wallet'` with `filter: 'agent'` when `agentId` narrows it, and it
 * is a DIFFERENT population (explorer window plus synthesized intents; sweeps
 * and funding legs included), never this view. A receipt read is not a
 * transaction-history read.
 */
export interface HavenListScope {
  source: 'wallet' | 'agent'
  filter: 'agent' | 'account' | 'account+agent' | null
}

export interface HavenPaymentReceipt {
  id: string
  /** #3132: present when the backend states it (absent on an older backend). */
  scope?: HavenListScope
  paymentId: string
  paymentIntentId?: string | null
  approvalRequestId?: string | null
  /**
   * #4469: which settlement branch moved the money (`eip3009` | `erc7710`),
   * from the intent (#946). The receipts wire declares this as raw text with
   * no enum (`packages/backend/src/openapi/spec.ts`), so it is typed
   * `string | null` here rather than narrowed: a value this SDK does not know
   * is still the backend's record, and narrowing it to `null` would erase it.
   * Absent on an older backend; `null` when the backend states no scheme
   * (legacy-rail receipts).
   */
  settlementScheme?: string | null
  /**
   * #4469: the budget delegation that METERED this payment (#3518), uniform
   * across schemes. `string | null` on receipts — the backend sends
   * `?? null` — unlike {@link PaymentStatusResult.budgetDelegationHash}, which
   * is `string` and absent when unknown. Absent on an older backend.
   */
  budgetDelegationHash?: string | null
  /**
   * #3134: the payment protocol this receipt settled on — one of the
   * evidence-eligible rails (`x402`, `mpp_demo`, `mpp_crypto`, `spt`) — under the
   * name the transactions feed uses for the same concept. Distinct from
   * `scope.source`, which names the LIST population (#3132) — the transaction
   * row carries the same two. Same name, narrower domain: never `'direct'`
   * here — the feed's SQL default for an intent that names no protocol has no
   * receipt analogue, because no protocol means no evidence row.
   */
  source: string
  /**
   * #3134: the evidence row's recorded proof status, under the transactions
   * feed's name. Same name, different nullability: `string` here because a
   * receipt IS the evidence row, `string | null` on the feed, where a row may
   * LEFT JOIN to none (#3132) — do not share a non-null-asserting helper.
   */
  paymentProofStatus: string
  /**
   * @deprecated (#2998) meaning depends on the settlement scheme — the
   * account → delegate funding transaction on eip3009, the (only) settlement
   * transaction on erc7710. Prefer {@link fundingTxHash} / {@link settlementTxHash}, which
   * name which is which.
   */
  txHash: string
  /** The account → delegate funding transaction, relayed by Haven (#2998); null on erc7710 (no funding leg) and on retired mpp-rail rows. */
  fundingTxHash: string | null
  /**
   * The delegate → merchant settlement transaction (#2998). Trust level differs
   * by scheme: on erc7710 it is `txHash` itself and Haven VERIFIED it on-chain
   * before the receipt existed. On eip3009 it is the settlement the agent
   * reported through `reportSettlementEvidence()` when there is one, which Haven
   * also VERIFIED on-chain (#3475); otherwise the merchant's claim as relayed
   * (PAYMENT-RESPONSE), NOT verified on-chain by Haven — cite that as such.
   */
  settlementTxHash: string | null
  chainId: number
  /** #3134: the paid resource, under the transactions feed's protocol-prefixed name (`string | null` there; a receipt always has one). */
  x402ResourceUrl: string
  /** #3134: the merchant paid, under the transactions feed's protocol-prefixed name. */
  x402MerchantAddress: string | null
  payerAddress: string
  /** #2960: additive alongside `payerAddress` above (`parties.treasury_account` only). */
  parties?: PaymentParties
  settlementAddress: string
  tokenSymbol: string
  tokenAddress: string
  amountRaw: string
  amount: string
  challengeId: string | null
  idempotencyKey: string | null
  challengePayload?: Record<string, unknown> | null
  selectedPayment?: Record<string, unknown> | null
  paymentProofHeaderName: string | null
  protocolReceiptHeaderName: string | null
  /**
   * #3125 — the merchant's `PAYMENT-RESPONSE` object relayed VERBATIM:
   * opaque, unvalidated, unverified, MERCHANT-CONTROLLED third-party data.
   * Haven neither authors nor verifies anything inside it, including
   * `protocolReceiptPayload.payer` —
   * that `payer` is the merchant's claim, NOT Haven's record, and is not
   * {@link payerAddress} (Haven's own, authoritative; field observation
   * 2026-09-18: the two held different addresses on every row read). For who
   * paid, read `parties` ({@link PaymentParties}) — `treasuryAccount`,
   * `delegate`, `delegateAccount`, `merchant` are Haven-derived and
   * authoritative; anything inside this object is not.
   *
   * Deliberately NOT namespaced or key-prefixed on the wire (#3125): the
   * relay must stay the merchant's object verbatim (its `transaction` key
   * feeds `settlementTxHash`), and prefixing the envelope could not prefix
   * the merchant-controlled keys inside it — the `payer` collision lives
   * there, so provenance is made legible at the read surfaces instead (this
   * comment and the tool descriptions).
   */
  protocolReceiptPayload?: Record<string, unknown> | null
  merchantStatus: number | null
  /**
   * #4469: the paying agent's own delivery verdict (#3770), when it reported
   * one — `ok` | `unusable` | `partial`. Evidence only: it never gates
   * anything and the payment itself is unchanged. Absent on an older backend;
   * `null` when the backend states "not reported".
   */
  deliveryQuality?: 'ok' | 'unusable' | 'partial' | null
  /** #4469: the agent's optional note (max 2000 chars) saying what was wrong. Absent on an older backend. */
  deliveryNote?: string | null
  /** #4469: when the agent reported the verdict (ISO 8601). Absent on an older backend. */
  deliveryReportedAt?: string | null
  /**
   * #4469: the NON-SECRET pointer to a delivered good (#3778) — merchant,
   * product, value, order id. Never a redemption code or other credential:
   * those are refused at write. Absent on an older backend.
   */
  deliveryReference?: string | null
  /**
   * #4534: the purchase correlation key. `purchaseGroupId` is the merchant's
   * own invoice/order id (or an agent-supplied group key) shared by every
   * payment of one purchase; `parentReceiptId` is the purchase's receipt
   * (evidence) id — the `id` of the parent purchase receipt, NOT a payment id.
   * Both null on an ungrouped payment. Absent on an older backend.
   *
   * #4577: joins to `id`, not to `paymentId`.
   */
  purchaseGroupId?: string | null
  parentReceiptId?: string | null
  /**
   * @deprecated #4577: same value as `parentReceiptId`, under a name that says
   * the wrong thing — it holds a receipt (evidence) id, not a payment id. Kept
   * because 0.13.0-alpha.0 shipped it. Use `parentReceiptId`.
   */
  parentPaymentId?: string | null
  confirmedAt: string | null
  createdAt: string
  updatedAt: string
}

// ── Delegate Sweep Types ─────────────────────────────────────────

/**
 * How long this SDK waits for an on-chain confirmation before it stops
 * waiting (#1756).
 *
 * Lives here rather than in `client.ts` so the payment-confirmation poller
 * and the delegate sweep share ONE number instead of forking it. The SDK's
 * other chain waits are already bounded (`waitForFundingTx` at 30 s), so a
 * fourth independently chosen literal is exactly the drift this constant
 * exists to prevent.
 */
export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 90_000

/**
 * Whether a sweep transfer was observed to confirm (#1756).
 *
 * The distinction is the point: `unconfirmed` means the transfer was
 * BROADCAST and may still land, which is neither success nor failure. It must
 * never be collapsed into either — reporting a still-pending transaction as
 * done, or as failed, are the same defect in opposite directions.
 */
export type SweepConfirmation =
  /** A receipt was observed. The funds are in the agent's Haven account. */
  | 'confirmed'
  /**
   * Broadcast, but no receipt within `DEFAULT_CONFIRMATION_TIMEOUT_MS` (or the
   * node returned no receipt). The transaction is still in the mempool and may
   * mine at any time. `txHash` is the broadcast hash — check it on the
   * explorer before re-running the sweep, and expect a re-run to find nothing
   * stranded if it has since landed.
   */
  | 'unconfirmed'

/** One transferred asset in a delegate sweep. */
export interface SweepEntry {
  /** 'USDC' or 'ETH' */
  asset: string
  /** Human-readable amount swept (e.g. "0.12") */
  amount: string
  /** Atomic amount swept */
  amountAtomic: string
  /**
   * Transaction hash of the sweep transfer.
   *
   * The RECEIPT hash when `confirmation` is `confirmed`; the BROADCAST hash
   * when it is `unconfirmed` — which is the whole reason the sweep returns
   * instead of throwing on a deadline, since this hash is the only thing that
   * lets a user recover the transfer by hand (#1756).
   */
  txHash: string
  /** Block explorer URL for the tx */
  explorerUrl: string
  /**
   * Did this transfer confirm on-chain within the deadline? (#1756)
   *
   * `unconfirmed` entries have MOVED NOTHING YET and may still move. Do not
   * report a sweep as complete without checking this on every entry.
   */
  confirmation: SweepConfirmation
}

/** Result of a `sweepDelegate()` call. */
export interface SweepResult {
  /** Address funds were swept FROM */
  fromAddress: string
  /** Address funds were swept TO (always the agent's Haven account) */
  toAddress: string
  /** Chain the sweep occurred on */
  chainId: number
  /** One entry per transferred asset. Empty when nothing was stranded. */
  transfers: SweepEntry[]
  /**
   * True when ANY entry is `unconfirmed` — i.e. the sweep broadcast something
   * it could not confirm within the deadline (#1756).
   *
   * Derived from `transfers`, and present anyway because the consumer most
   * likely to misread this result is an LLM reading the JSON of the
   * `haven_sweep_delegate` tool, which will otherwise see a populated
   * `transfers` array and report the money as recovered.
   */
  unconfirmed: boolean
}

// ── Agent Payment State Types ────────────────────────────────────

export type PaymentStateKind = 'payment_intent' | 'approval_request'

export interface AgentPaymentEnumSchema {
  type: 'string'
  enum: readonly string[]
  description: string
  'x-enumDescriptions': Record<string, string>
}

export const AgentPaymentPhase = {
  /** The agent must sign and submit the prepared payment before Haven can relay it. */
  AgentSignatureRequired: 'agent_signature_required',
  /** Haven has received the signed payment and the agent should poll for confirmation. */
  PaymentSubmitted: 'payment_submitted',
  /** The direct payment is confirmed; the agent does not need to do more for this payment id. */
  PaymentConfirmed: 'payment_confirmed',
  /**
   * #2115: RETIRED wire value — no live rail produces it. It described the
   * Safe rail's approval queue, which no longer exists. Kept so a stored value
   * still typechecks; see `AgentPaymentPhaseDescriptions` below for the
   * agent-visible wording, which this comment used to contradict.
   */
  UserApprovalRequired: 'user_approval_required',
  /** #2115: RETIRED wire value — no live rail produces it. Stop and tell the user. */
  UserExecutionRequired: 'user_execution_required',
  /** #2115: RETIRED wire value — no live rail produces it. Stop and tell the user. */
  WaitingForAdditionalApprovals: 'waiting_for_additional_approvals',
  /** The Haven funding leg was sent; the agent can continue the merchant/protocol leg. */
  FundingSent: 'funding_sent',
  /** The payment was rejected and cannot proceed; the agent should stop and tell the user. */
  Rejected: 'rejected',
  /** The payment expired before completion. */
  Expired: 'expired',
  /** Haven could not complete the payment; the agent should stop and surface the failure. */
  Failed: 'failed',
  /**
   * Pre-flight check determined the delegate's existing balance plus the
   * remaining on-chain budget cannot cover the requested amount, so no
   * payment intent was created. The account must be funded or the agent's
   * budget raised before retrying — #2115: the old wording contrasted this
   * with `UserApprovalRequired` as if that were a live alternative, and named
   * the retired rail's Safe and per-token allowance as the fix.
   */
  InsufficientFunds: 'insufficient_funds',
  /**
   * Haven's funding leg (account → delegate, the #946 EIP-3009 bridge)
   * confirmed on-chain, but the merchant rejected the x402 retry. The delegate
   * wallet may hold stranded USDC that was never settled to the merchant. The
   * agent should stop, tell the user, and wait for the sweep flow to reclaim
   * the funds.
   */
  FundedButUnsettled: 'funded_but_unsettled',
  /**
   * #3420: TERMINAL — a `submitted` erc7710 x402 intent whose settlement
   * window AND the sweep's last attribution chance have both passed with no
   * verified evidence. The sweep's tick (120s) only ever confirms a
   * transaction mined inside the payment's own settlement window (the child
   * delegation's on-chain `timestamp` caveat, plus the verifier's 120s
   * clock-skew allowance), so once authorize + window + skew is behind the
   * payment, no poll — and no sweep tick — can ever change the answer.
   * The paired `next_action` is `stop_and_tell_user`: tell the user the goods
   * were delivered but Haven holds no verified settlement evidence; reporting
   * a real settlement hash (`haven_report_settlement_evidence`) still works
   * at any age.
   */
  DeliveredUnverified: 'delivered_unverified',
} as const

export type AgentPaymentPhase = (typeof AgentPaymentPhase)[keyof typeof AgentPaymentPhase]

export const AgentPaymentNextAction = {
  /** Sign with the delegate key and submit the payment to Haven. */
  SignAndSubmitPayment: 'sign_and_submit_payment',
  /** Poll getPaymentStatus later using this payment id. */
  CheckStatusLater: 'check_status_later',
  /** No further agent action is required for this payment id. */
  None: 'none',
  /**
   * #2115: RETIRED wire value — no live rail produces it and nothing maps to
   * it. Stop and tell the user rather than polling; no approval will arrive.
   */
  WaitForUserApproval: 'wait_for_user_approval',
  /** #2115: RETIRED wire value — no live rail produces it. Stop and tell the user rather than polling. */
  WaitForUserToCompletePayment: 'wait_for_user_to_complete_payment',
  /** Resume this payment id and retry the original x402 request with the merchant payment header. */
  RetryOriginalX402Request: 'retry_original_x402_request',
  /** Stop retrying this payment and tell the user what happened. */
  StopAndTellUser: 'stop_and_tell_user',
  /** Ask again only if the user still wants the payment after expiry. */
  RequestAgainIfUserStillWantsIt: 'request_again_if_user_still_wants_it',
  /** #1307: retry the SAME tool call, supplying the explicit context fields the server could not rehydrate. */
  RetryWithExplicitContext: 'retry_with_explicit_context',
  /**
   * The x402 funding/quote window expired. Re-quote the same logical merchant
   * operation with the same idempotency key to stay double-charge-safe.
   */
  PaymentWindowExpired: 'payment_window_expired',
  /**
   * Stop and tell the user that the originating account needs to be funded or
   * the agent's per-token allowance needs to be raised before the payment
   * can succeed. A user approval will not fix this state on its own.
   *
   * #2914: the account-vocabulary spelling, and the only one — the
   * pre-#2907 `fund_safe_or_raise_allowance` wire value (and the
   * `AgentPaymentNextActionAccountAlias` seam #2908 added to bridge it) are
   * retired along with the rest of the #2908 compatibility window.
   */
  FundAccountOrRaiseAllowance: 'fund_account_or_raise_allowance',
  /**
   * The delegate wallet may hold funds that were sent from the agent's Haven
   * account but never settled to the merchant. The wallet owner should initiate
   * a sweep to return those funds to that account.
   */
  SweepStrandedFunds: 'sweep_stranded_funds',
  /**
   * #2970: a `submitted` erc7710 x402 intent whose settlement window has
   * passed with no on-chain settlement evidence Haven could verify. Distinct
   * from {@link CheckStatusLater}, which this REPLACES once the window is
   * past — but it is not futile: Haven's settlement sweep (120s tick) scans
   * each candidate over its own window plus a 120s clock-skew allowance, so
   * it can still attribute the settlement for a short while after this value
   * first appears. Poll {@link CheckStatusLater}'s tool
   * (`haven_get_payment_status`) once more, roughly two minutes later; if it
   * still shows no evidence, tell the user the goods were delivered but
   * Haven holds no verified settlement evidence for this payment. If the
   * agent holds the merchant's real settlement transaction hash (from
   * `PAYMENT-RESPONSE`'s `transaction` field, or a prior settle/complete
   * result's `settlement_tx_hash`), report it with the hosted
   * `haven_report_settlement_evidence` tool instead of waiting —
   * `haven_report_x402_outcome` takes no hash and refuses a non-`confirmed`
   * intent.
   */
  AwaitingSettlementEvidence: 'awaiting_settlement_evidence',
} as const

export type AgentPaymentNextAction = (typeof AgentPaymentNextAction)[keyof typeof AgentPaymentNextAction]

export const AgentPaymentFailureCode = {
  /** A merchant-authoritative x402 price exceeds the caller's pre-funding max_amount cap. */
  PriceExceedsMax: 'PRICE_EXCEEDS_MAX',
  /** The x402 funding/quote window expired before the signer or hosted settle step could finish. */
  PaymentWindowExpired: 'PAYMENT_WINDOW_EXPIRED',
  /** The merchant rejected the paid retry. On eip3009 the funding leg had succeeded (sweep);
   *  on erc7710 there is no funding leg — nothing to sweep, follow the message (#2983). */
  MerchantRejectedAfterFunding: 'MERCHANT_REJECTED_AFTER_FUNDING',
  /** #1300 review: funding is on-chain but the merchant never ANSWERED the
   *  paid retry within the timeout. NOT proof of rejection — the merchant
   *  may still settle late, so the guidance is verify-then-act. On eip3009
   *  the funding leg had succeeded (verify-then-sweep); on erc7710 there is
   *  no funding leg — nothing to sweep, follow the message (#3000). */
  MerchantUnresponsiveAfterFunding: 'MERCHANT_UNRESPONSIVE_AFTER_FUNDING',
  /**
   * #1307: the caller omitted merchant_url/tool_name (asking Haven to
   * rehydrate the stored MCP merchant-call context by payment_id), but no
   * usable context was stored for this intent — either it was never an
   * MCP-tool quote, or the stored context is incomplete. The fallback is
   * mechanical: re-send merchant_url, tool_name, arguments, and
   * mcp_transport explicitly (the version-skew path).
   */
  MerchantCallContextUnavailable: 'MERCHANT_CALL_CONTEXT_UNAVAILABLE',
  /**
   * #1351: the caller supplied BOTH the atomic `max_amount` and the
   * human-denominated `max_amount_human` cap for one purchase. Haven refuses
   * to guess which the user meant — the two differ by a factor of 10^decimals,
   * so picking wrong is exactly the silent-overspend this cap exists to
   * prevent. Rejected before any merchant probe, funding intent, or signature.
   */
  AmbiguousMaxAmount: 'AMBIGUOUS_MAX_AMOUNT',
  /**
   * #1351: a human-denominated cap was supplied, but it cannot be converted to
   * atomic units against THIS quote — either the quote's asset has no known
   * decimals on its network, or the cap carries more fraction digits than the
   * asset can represent (truncating it would silently change the user's cap).
   * The fallback is the exact atomic `max_amount`.
   */
  MaxAmountUnconvertible: 'MAX_AMOUNT_UNCONVERTIBLE',
  /**
   * #2979: the merchant answered a `tools/call` probe with its own
   * machine-readable "cannot settle right now" refusal (HTTP 503,
   * `{ error: 'merchant_not_ready', reason_code, ... }`) instead of a 402
   * challenge — e.g. its settlement wallet is out of gas. No 402 was ever
   * issued and no payment was created; this is honest and (per
   * `retry_after_s`, when present) usually transient, unlike a permanent
   * endpoint miss — except out of gas (`reason_code:
   * settlement_wallet_out_of_gas`), which needs the merchant's operator to
   * top up its settlement wallet first (#3834).
   */
  MerchantNotReady: 'MERCHANT_NOT_READY',
  /**
   * #4872: the merchant's challenge marks a checkout detail (receipt email,
   * billing or shipping address) as REQUIRED and this agent cannot share it —
   * sharing is off, the owner has not saved it, it would not fit, or Haven's
   * read of it failed. Refused BEFORE the payment is authorised: no payment
   * is created and no funds move (on resume, the funded payment is not
   * delivered). The owner can fix it; the agent cannot. The refusal names the
   * missing fields, never their values.
   */
  CheckoutDetailsUnavailable: 'CHECKOUT_DETAILS_UNAVAILABLE',
  /**
   * #5198: a merchant kit proxy refused the unpaid request because the
   * product's own pre-payment check (#5184) did not say "sell". The merchant
   * answers `400 { error: 'sell_check_refused', code }` with one code from a
   * closed set — `not_found` (the target does not exist), `not_allowed` (the
   * target may not buy this product) or `unavailable` (the merchant's check
   * did not answer). No 402 was issued and no payment was created, so nothing
   * was funded and there is nothing to recover. `not_found` and `not_allowed`
   * are final for this target; `unavailable` is "try again later". Only the
   * code is carried, never other text from the merchant's body.
   */
  MerchantCheckRefused: 'MERCHANT_CHECK_REFUSED',
} as const

export type AgentPaymentFailureCode = (typeof AgentPaymentFailureCode)[keyof typeof AgentPaymentFailureCode]

/**
 * Stable rail identifier carried on Haven agent payment responses and resume
 * state.
 *
 * Two layers of vocabulary share this enum because both reach the wire:
 *
 *   - **Categorical rails** identify the rail family and are used as the
 *     `PaymentResumeState` discriminator: `direct`, `x402` (`mpp` remains a
 *     valid categorical VALUE on historical status reads, but #1328 retired
 *     the `MppResumeState` variant that used to carry it — the mpp_demo
 *     client resume flow no longer exists).
 *   - **Granular rails** identify the specific protocol the backend persists
 *     and returns on response bodies: `mpp_demo`, `mpp_crypto`,
 *     `stripe_deposit`, `spt`. `x402` doubles as both categorical and
 *     granular.
 *
 * Consumers reading the top-level `rail` field on a payment status response
 * should treat any `mpp*` value as the MPP family — this still applies to
 * historical `mpp_demo` rows, which remain readable.
 */
export const AgentPaymentRail = {
  /** Standard Haven payment from the user's account, redeemed through the agent's budget delegation. */
  Direct: 'direct',
  /** x402 HTTP 402 payment flow with a Haven funding leg and merchant retry leg. */
  X402: 'x402',
  /** Machine Payment Protocol family — categorical value used as a resume-state discriminator. */
  Mpp: 'mpp',
  /** Haven internal MPP demo rail. Not for production traffic. */
  MppDemo: 'mpp_demo',
  /** Crypto-settled MPP rail. */
  MppCrypto: 'mpp_crypto',
  /** Stripe-deposit-backed MPP rail. */
  StripeDeposit: 'stripe_deposit',
  /** Stripe Payment Token MPP rail. */
  Spt: 'spt',
} as const

export type AgentPaymentRail = (typeof AgentPaymentRail)[keyof typeof AgentPaymentRail]

export type PaymentPhase = AgentPaymentPhase

export type PaymentNextAction = AgentPaymentNextAction

export const AGENT_PAYMENT_PHASE_VALUES = Object.values(AgentPaymentPhase)

export const AGENT_PAYMENT_NEXT_ACTION_VALUES = Object.values(AgentPaymentNextAction)

export const AGENT_PAYMENT_FAILURE_CODE_VALUES = Object.values(AgentPaymentFailureCode)

export const AGENT_PAYMENT_RAIL_VALUES = Object.values(AgentPaymentRail)

export const AgentPaymentPhaseDescriptions: Record<AgentPaymentPhase, string> = {
  [AgentPaymentPhase.AgentSignatureRequired]: 'The agent must sign and submit the prepared payment before Haven can relay it.',
  [AgentPaymentPhase.PaymentSubmitted]: 'Haven has received the signed payment and the agent should poll for confirmation.',
  [AgentPaymentPhase.PaymentConfirmed]: 'The direct payment is confirmed; the agent does not need to do more for this payment id.',
  [AgentPaymentPhase.UserApprovalRequired]: 'Retired wire value: no live rail produces it. It described the Safe rail\'s approval queue, which no longer exists — an out-of-policy payment is declined before any money moves. If it is ever seen, stop and tell the user; no approval is pending.',
  [AgentPaymentPhase.UserExecutionRequired]: 'Retired wire value: no live rail produces it. Stop and tell the user.',
  [AgentPaymentPhase.WaitingForAdditionalApprovals]: 'Retired wire value: no live rail produces it. Stop and tell the user.',
  [AgentPaymentPhase.FundingSent]: 'The Haven funding leg was sent; the agent can continue the merchant/protocol leg.',
  [AgentPaymentPhase.Rejected]: 'The payment was rejected and cannot proceed; the agent should stop and tell the user.',
  [AgentPaymentPhase.Expired]: 'The payment expired before completion.',
  [AgentPaymentPhase.Failed]: 'Haven could not complete the payment; the agent should stop and surface the failure.',
  [AgentPaymentPhase.InsufficientFunds]:
    'Pre-flight check determined the delegate balance plus the remaining on-chain budget cannot cover the requested amount, so no payment was created. The account must be funded or the agent budget raised before retrying.',
  [AgentPaymentPhase.FundedButUnsettled]:
    "Haven's funding leg confirmed on-chain but the merchant rejected the x402 retry. The delegate wallet may hold stranded funds. The agent should stop and wait for the wallet owner to sweep the stranded funds back to the account.",
  [AgentPaymentPhase.DeliveredUnverified]:
    "Terminal: the merchant delivered the goods and the settlement window plus the sweep's last attribution chance have both passed with no verified on-chain evidence. The payment can no longer resolve by polling. Tell the user the goods were delivered but Haven holds no verified settlement evidence for this payment.",
}

export const AgentPaymentNextActionDescriptions: Record<AgentPaymentNextAction, string> = {
  [AgentPaymentNextAction.SignAndSubmitPayment]: 'Sign with the delegate key and submit the payment to Haven.',
  [AgentPaymentNextAction.CheckStatusLater]: 'Poll getPaymentStatus later using this payment id.',
  [AgentPaymentNextAction.None]: 'No further agent action is required for this payment id.',
  [AgentPaymentNextAction.WaitForUserApproval]: 'Retired wire value: no live rail produces it, and nothing maps to it. It described a per-payment approval queue that no longer exists. If it is ever seen, stop and tell the user rather than polling — no approval will arrive.',
  [AgentPaymentNextAction.WaitForUserToCompletePayment]: 'Retired wire value: no live rail produces it. Stop and tell the user rather than polling.',
  [AgentPaymentNextAction.RetryOriginalX402Request]: 'Resume this payment id and retry the original x402 request with the merchant payment header.',
  [AgentPaymentNextAction.StopAndTellUser]: 'Stop retrying this payment and tell the user what happened.',
  [AgentPaymentNextAction.RequestAgainIfUserStillWantsIt]: 'Ask again only if the user still wants the payment after expiry.',
  [AgentPaymentNextAction.PaymentWindowExpired]:
    'The x402 funding/quote window expired. Re-quote with the same idempotency key before asking the signer to build a merchant payment header again.',
  [AgentPaymentNextAction.FundAccountOrRaiseAllowance]:
    'Stop and tell the user that the account needs to be funded or the agent budget raised before the payment can succeed.',
  [AgentPaymentNextAction.RetryWithExplicitContext]:
    'Retry the same tool call, this time passing merchant_url, tool_name, arguments, and mcp_transport explicitly — the server had no stored context to rehydrate for this payment id.',
  [AgentPaymentNextAction.SweepStrandedFunds]:
    'Tell the user that funds may be stranded in the delegate wallet and prompt them to initiate a sweep in Haven to return them to the originating account.',
  [AgentPaymentNextAction.AwaitingSettlementEvidence]:
    "The settlement window passed with no verified on-chain evidence yet. If you hold the merchant's real settlement transaction hash, report it with haven_report_settlement_evidence. Otherwise, Haven's settlement sweep may still attribute it within about two minutes — poll getPaymentStatus once more, then tell the user the goods were delivered but unverified if it still shows nothing.",
}

export const AgentPaymentFailureCodeDescriptions: Record<AgentPaymentFailureCode, string> = {
  [AgentPaymentFailureCode.PriceExceedsMax]:
    "The merchant-authoritative x402 amount exceeds the caller's max_amount cap. No funding transfer was created; ask the user before retrying with a larger cap.",
  [AgentPaymentFailureCode.PaymentWindowExpired]:
    'The x402 funding/quote window expired before the signer or hosted settle step could finish. Re-quote via haven_pay_mcp_tool with the same idempotency key to avoid duplicate funding.',
  [AgentPaymentFailureCode.MerchantRejectedAfterFunding]:
    'The merchant rejected the paid retry. eip3009: the funding leg succeeded — stop retrying the merchant and reconcile stranded delegate funds with haven_sweep_delegate. erc7710: no funding leg, nothing to sweep — follow the message (re-quote later, or check haven_get_payment_status after the window first).',
  [AgentPaymentFailureCode.MerchantUnresponsiveAfterFunding]:
    'The merchant did not answer the paid retry before the timeout. The merchant may still settle late. eip3009: the funding leg succeeded — check haven_get_payment_status, retry haven_complete_mcp_tool once, sweep only if no settlement appears. erc7710: no funding leg, nothing to sweep, and haven_complete_mcp_tool has no erc7710 branch — do not retry it; check haven_get_payment_status after the payment window and re-quote only if it shows no settlement.',
  [AgentPaymentFailureCode.MerchantCallContextUnavailable]:
    'merchant_url/tool_name were omitted and no stored merchant call context is available for this payment_id. Re-send merchant_url, tool_name, arguments, and mcp_transport explicitly.',
  [AgentPaymentFailureCode.AmbiguousMaxAmount]:
    'Both max_amount (atomic units) and max_amount_human (whole tokens) were supplied for one purchase. Nothing was contacted and nothing was spent. Re-send with exactly ONE: max_amount_human for a cap the user stated in tokens, max_amount for an exact atomic figure.',
  [AgentPaymentFailureCode.MaxAmountUnconvertible]:
    "max_amount_human could not be converted to atomic units against this quote's asset — either its decimals are unknown to Haven or the cap has more decimal places than the asset supports. Nothing was spent. Round the cap, or re-send it as an exact atomic max_amount.",
  [AgentPaymentFailureCode.MerchantNotReady]:
    'The merchant refused the probe with its own "cannot settle right now" signal instead of a 402 challenge. No payment was created. Often transient — retry later (see retry_after_s in the message, if given) rather than treating this as a broken or wrong endpoint — except an out-of-gas refusal (reason_code settlement_wallet_out_of_gas), which needs the merchant\'s operator to top up its settlement wallet before any retry can succeed.',
  [AgentPaymentFailureCode.CheckoutDetailsUnavailable]:
    'The merchant requires a checkout detail (receipt email, billing or shipping address) that this agent cannot share: the owner has not turned sharing on for this agent, has not saved the field, it does not fit, or Haven could not read it. Refused before the payment is authorised, so nothing is paid for this request; on a resume, the funded payment is not delivered and can be resumed again. Stop and tell the user which field the merchant needs and that the owner can save it in business details and turn on sharing for this agent.',
  [AgentPaymentFailureCode.MerchantCheckRefused]:
    "The merchant refused the unpaid request because its own pre-payment check for this target did not say sell, instead of answering with a 402 challenge. No payment was created, nothing was funded and there is nothing to recover. The message carries the merchant's code: not_found (the target does not exist) and not_allowed (the target may not buy this product) are final for this target — stop and tell the user; unavailable means the merchant's check did not answer — try again later.",
}

/**
 * #1308: machine-readable warning codes carried in the `warnings` array on
 * x402 MCP tool responses. Warnings are ADVISORY — they never replace a
 * refusal, and existing failure codes stay authoritative for errors. The
 * legacy `cap_warning` string field is kept for compatibility; the structured
 * entry carries the same message under MISSING_MAX_AMOUNT.
 */
export const AgentPaymentWarningCode = {
  /** No max_amount cap was supplied — the live quoted price was accepted as-is. */
  MissingMaxAmount: 'MISSING_MAX_AMOUNT',
  /** The signing window closes soon; sign promptly or re-quote with the same idempotency key. */
  QuoteExpiresSoon: 'QUOTE_EXPIRES_SOON',
  /** The merchant URL was resolved via discovery — pass the RESOLVED url forward. */
  MerchantUrlDiscovered: 'MERCHANT_URL_DISCOVERED',
  /**
   * #1306: the catalog's last-verified price_atomic differs from the LIVE
   * merchant quote for a guided catalog purchase. The catalog price is only
   * ever indicative; the live quote in the same response is authoritative.
   */
  CatalogPriceDiffers: 'CATALOG_PRICE_DIFFERS',
  /**
   * #1306: the rail-aware allowance/budget pre-check could not be read (RPC
   * failure, etc). `sufficient` is reported as null rather than a fabricated
   * true/false — the on-chain policy remains the actual gate either way.
   */
  AllowanceCheckUnavailable: 'ALLOWANCE_CHECK_UNAVAILABLE',
  /**
   * #1319: the delegation-rail read itself SUCCEEDED, but the remaining
   * figure it returned is the #1145 fallback (the full configured budget)
   * rather than a live ERC20PeriodTransferEnforcer read — `sufficient` is a
   * real true/false, just computed from an optimistic number. Distinct from
   * {@link AgentPaymentWarningCode.AllowanceCheckUnavailable}, which fires
   * when the read failed outright and `sufficient` degrades to null. The
   * on-chain policy re-checks at redemption either way; this only says the
   * guidance shown here may be optimistic.
   */
  AllowanceReadOptimistic: 'ALLOWANCE_READ_OPTIMISTIC',
  /**
   * #2991: the quote tools' `expected_settlement_scheme` prediction of what
   * `haven_prepare_catalog_purchase` / `haven_pay_mcp_tool` will actually
   * select could not be computed — the agent's execution rail could not be
   * read from Haven, so `expected_settlement_scheme` is `null` rather than a
   * guess. `accepted_scheme` (the merchant's offer) is unaffected.
   */
  X402SchemeUnknown: 'X402_SCHEME_UNKNOWN',
  /**
   * #2968: the merchant answered 200 and handed over goods, but Haven holds NO
   * on-chain evidence that the payment moved. `settled: false` beside this code
   * is not a failure — it is the absence of proof, and the two must travel
   * together so an agent can tell "the user has the goods" apart from "the
   * money moved". Carries the intent's `expires_at`: after that instant the
   * settlement can no longer land at all.
   */
  SettlementUnconfirmed: 'SETTLEMENT_UNCONFIRMED',
  /**
   * #3967: the quote-time budget pre-check decided the quoted amount does NOT
   * fit the agent's remaining delegation budget — the same server-side compare
   * the payment path runs before funding. Travels beside
   * `budget_check.sufficient: false` and, on `haven_quote_x402`,
   * `safe_to_continue: false` with no prefilled cap. The on-chain policy
   * remains the actual gate either way.
   */
  QuoteExceedsRemainingBudget: 'QUOTE_EXCEEDS_REMAINING_BUDGET',
  /**
   * #4458: the agent's only budget for the token has ENDED — the quote-time
   * pre-check answered the typed 403 `delegation_expired`, not an over-budget
   * compare. Travels beside `budget_check.sufficient: false` and, on
   * `haven_quote_x402`, `safe_to_continue: false` with no prefilled cap. The
   * remedy is the owner setting a NEW budget: waiting for a period to reset
   * cannot help, which is why this is its own code rather than
   * {@link AgentPaymentWarningCode.QuoteExceedsRemainingBudget}. Additive: an
   * older backend never emits it, and the on-chain policy remains the actual
   * gate either way.
   */
  QuoteBudgetEnded: 'QUOTE_BUDGET_ENDED',
  /**
   * #3967: the MERCHANT reported a denial on one of its x402 payment options —
   * a known denial key (starting with `issuanceDenied`) in `accepts[].extra`.
   * Strictly informational: it flips neither `safe_to_continue` nor
   * `expected_settleable`; the agent should surface it to the user.
   */
  MerchantReportedDenial: 'MERCHANT_REPORTED_DENIAL',
} as const

export type AgentPaymentWarningCode =
  (typeof AgentPaymentWarningCode)[keyof typeof AgentPaymentWarningCode]

export interface AgentPaymentWarning {
  code: AgentPaymentWarningCode
  message: string
}

/**
 * #1308: the structured next-step contract on x402 MCP tool responses. It
 * EXTENDS the existing taxonomy — `next_action` values come from
 * AgentPaymentNextAction, never a parallel vocabulary. `next_arguments`
 * carries the small, literally-usable arguments; bulky pass-through fields
 * (payment_required) are named in `reason` and taken from the SAME response.
 */
export interface AgentNextStep {
  /** From `AgentPaymentNextAction`. */
  next_action: AgentPaymentNextAction
  /**
   * Claude-family namespaced tool name for the next call
   * (`mcp__<server>__<tool>`), when one exists.
   *
   * **Namespaced with the DEFAULT server names**, which is the most the hosted
   * server can know: local server names are the client's own config and never
   * reach Haven. Two runtimes are already not the default — Codex names servers
   * by config key (`haven`, `haven_signer`), and a connector run with
   * `--name <slug>` wires `haven-<slug>` / `haven-signer-<slug>` (#1694). On
   * either, this field and `next_tool_server` name a server the client does not
   * have. Prefer {@link AgentNextStep.next_tool_server_role} plus
   * {@link AgentNextStep.next_tool_name} whenever your servers are not the
   * default pair; see #2550.
   */
  next_tool?: string
  /**
   * The server half of `next_tool`, unprefixed — `haven` or `haven-signer`.
   * Carries the same default-name caveat as `next_tool` (#1588, #2550).
   */
  next_tool_server?: string
  /** The bare tool name, callable on whichever server plays the role below. */
  next_tool_name?: string
  /**
   * Which of the CLIENT'S OWN servers to call (#2550). Runtime-neutral, and
   * the field to resolve against when your server names are not the defaults —
   * it names a role rather than a name the hosted server had to guess.
   */
  next_tool_server_role?: 'hosted' | 'signer'
  /** Small literal arguments for next_tool. Bulky fields are referenced by reason. */
  next_arguments?: Record<string, unknown>
  /**
   * #3101 (epic #3105, decision 3): present exactly when `next_tool` is
   * absent — why no tool is named (the payment id is unknown, nothing is left
   * to do, the arguments could not be built). `next_tool` is never null.
   */
  next_tool_omitted_reason?: string
  /** False when the agent should stop and involve the user before continuing. */
  safe_to_continue: boolean
  reason: string
}

/**
 * #1349: compact, Haven-generated reporting evidence for a completed x402
 * merchant purchase. `status`, money fields, merchant endpoint/address, and
 * funding transaction come from Haven payment state; `product` and
 * `invoice_id` are optional merchant-supplied display metadata. The raw
 * merchant result remains separate evidence and MUST NOT be used to infer
 * settlement status.
 */
export interface AgentPurchaseSummary {
  /** Set only after Haven has completed the funding and merchant-settlement flow. */
  status: 'settled'
  product: string | null
  amount: string | null
  amount_atomic: string | null
  asset: string | null
  network: string | null
  merchant: {
    address: string | null
    resource_url: string | null
  }
  /** Merchant-supplied identifier, or null when the merchant did not supply one. */
  invoice_id: string | null
  funding_tx_hash: string | null
  /** Optional merchant receipt reference parsed from PAYMENT-RESPONSE; not Haven settlement proof. */
  settlement_tx_hash: string | null
  /** Same read-only allowance block returned at the top level, or null when unavailable. */
  allowance: PostPurchaseAllowanceSummary | null
}

/** #1308: compact reporting summary — what the agent tells the user. */
export interface AgentPaymentSummary {
  payment_id: string
  status: string
  amount?: string
  amount_atomic?: string
  token?: string
  network?: string
  expires_at?: string
  product?: string
  /**
   * Default reporting contract for a successful `haven_settle_mcp_tool` call.
   * The merchant's raw `result` remains available separately as advanced
   * evidence; do not parse it to determine whether a payment settled.
   */
  purchase_summary?: AgentPurchaseSummary
}

export const AgentPaymentRailDescriptions: Record<AgentPaymentRail, string> = {
  [AgentPaymentRail.Direct]: 'Standard Haven payment from the user-controlled account, redeeming the agent\'s on-chain budget delegation.',
  [AgentPaymentRail.X402]: 'x402 HTTP 402 payment flow with a Haven funding leg and merchant retry leg.',
  [AgentPaymentRail.Mpp]: 'Categorical MPP rail value used as a resume-state discriminator. Response bodies carry a granular mpp_* value instead.',
  [AgentPaymentRail.MppDemo]: 'Haven internal MPP demo rail. Not for production traffic.',
  [AgentPaymentRail.MppCrypto]: 'Crypto-settled MPP rail.',
  [AgentPaymentRail.StripeDeposit]: 'Stripe-deposit-backed MPP rail.',
  [AgentPaymentRail.Spt]: 'Stripe Payment Token MPP rail.',
}

export const AgentPaymentPhaseSchema: AgentPaymentEnumSchema = {
  type: 'string',
  enum: AGENT_PAYMENT_PHASE_VALUES,
  description: 'Stable Haven agent payment state phase.',
  'x-enumDescriptions': AgentPaymentPhaseDescriptions,
}

export const AgentPaymentNextActionSchema: AgentPaymentEnumSchema = {
  type: 'string',
  enum: AGENT_PAYMENT_NEXT_ACTION_VALUES,
  description: 'Stable next action an agent should take for a Haven payment state.',
  'x-enumDescriptions': AgentPaymentNextActionDescriptions,
}

export const AgentPaymentFailureCodeSchema: AgentPaymentEnumSchema = {
  type: 'string',
  enum: AGENT_PAYMENT_FAILURE_CODE_VALUES,
  description: 'Stable machine-readable failure codes for Haven agent payment recovery paths.',
  'x-enumDescriptions': AgentPaymentFailureCodeDescriptions,
}

export const AgentPaymentRailSchema: AgentPaymentEnumSchema = {
  type: 'string',
  enum: AGENT_PAYMENT_RAIL_VALUES,
  description: 'Stable rail identifier for Haven agent payment states.',
  'x-enumDescriptions': AgentPaymentRailDescriptions,
}

export interface PaymentStatusResult {
  paymentId: string
  kind: PaymentStateKind
  rail: string
  status: PaymentStatus | string
  phase: PaymentPhase
  nextAction: PaymentNextAction
  amount: string
  token: string
  resourceUrl: string | null
  merchantAddress: string | null
  /** Delegate EOA captured on the payment intent when it was created. */
  payerAddress?: string | null
  /** #2960: additive alongside `payerAddress` above (`parties.delegate` only). */
  parties?: PaymentParties
  txHash: string | null
  expiresAt: string
  chainId: number
  message: string
  /**
   * #3420: `true` = the merchant answered 2xx (a `machine_payment_evidence`
   * row records its response); absent = unknown. See the raw field's doc.
   */
  delivered?: boolean
  /**
   * #3475 follow-up: which settlement branch this x402 payment runs (#946).
   * `null` on the legacy rail, on any x402 intent whose scheme metadata
   * predates #946, or any stored value outside this enum.
   */
  settlementScheme?: 'eip3009' | 'erc7710' | null
  /**
   * #5030: the required checkout-details field names the merchant's challenge
   * carried, recorded at authorize. Present only when it asked for at least
   * one; absent otherwise (a challenge that asked for nothing, or a row
   * authorized before #5030). Field names only, never the owner's values.
   * `haven_submit` reads it when the stored challenge itself cannot be read.
   */
  checkoutDetailsRequiredFields?: string[]
  /**
   * #3475 follow-up: `true` only when an eip3009 payment's merchant
   * settlement transaction is already recorded and on-chain-verified.
   * Absent — never `false` — when unknown or on erc7710, matching
   * `delivered`'s own honesty rule.
   */
  merchantSettlementRecorded?: boolean
  /**
   * #4530: the merchant settlement transaction Haven recorded and verified
   * on-chain — the transaction `merchantSettlementRecorded` reports, named so
   * a status read can confirm WHICH one was recorded (the settlement sweep
   * records one the agent never reported). Present only when
   * `merchantSettlementRecorded` is; absent otherwise, and never the
   * merchant's unverified echo. A public on-chain transaction id, not a
   * secret.
   */
  merchantSettlementTxHash?: string
  /**
   * #3494: a bounded, redacted cause for a `failed` payment — present
   * (possibly `null`, when no message was recorded) only when `status` is
   * `'failed'`; absent on every other status.
   */
  failureReason?: string | null
  /**
   * #3518: the budget delegation that METERED this payment, recorded at
   * authorize (migration 053) — the settle summary's authoritative answer
   * to "which budget paid". Absent on the legacy rail and on rows
   * predating migration 053.
   */
  budgetDelegationHash?: string
  /**
   * #3564: `true` only while a payment's submit is receipt-unconfirmed and
   * not yet reconciled from the chain. Absent — never `false` — on every
   * other row, matching `delivered`'s own honesty rule.
   */
  submissionOutcomePending?: true
  /** Platform fee surfaced so it's never silently collected (#386). */
  fee?: PaymentFee | null
  amountAtomic?: string | null
  asset?: string | null
  network?: string | null
  description?: string | null
  idempotencyKey?: string | null
  x402?: {
    amountAtomic: string | null
    asset: string | null
    network: string | null
    resourceUrl: string | null
    merchantAddress: string | null
    description: string | null
    idempotencyKey: string | null
  }
  mpp?: {
    amountAtomic: string | null
    asset: string | null
    network: string | null
    resourceUrl: string | null
    merchantAddress: string | null
    description: string | null
    idempotencyKey: string | null
    challengeId: string | null
  }
}

// ── PendingApproval (REMOVED, #2115) ────────────────────────────────────────
//
// `export interface PendingApproval extends PaymentStatusResult` stood here
// with `nextAction: typeof AgentPaymentNextAction.WaitForUserApproval`. It is
// REMOVED rather than retained-with-a-note, and the distinction from #2113's
// retention decision is the point:
//
// - #2113 retained the `isPendingApproval` BRANCHES in both MCP runtimes and
//   the `pending` / `pending_approval` arms of `nextActionForStatus` here in
//   the SDK. Those are runtime code that still does useful work if a
//   pre-retirement row is ever read back — it answers `stop_and_tell_user`.
//   Retaining them is fail-closed.
// - This was not runtime code. It was a TYPE asserting that a result with
//   `nextAction === 'wait_for_user_approval'` exists to be narrowed to. After
//   #2113 nothing in the SDK maps any status to `WaitForUserApproval`
//   (`nextActionForStatus` in `payment-state.ts`; zero non-test emissions
//   repo-wide), so no value the SDK produces can inhabit it. A consumer who
//   writes against it has written unreachable code with no runtime signal —
//   retaining it is not fail-closed, it is a promise the type system repeats.
//
// Its wire twin is already gone: #2105/PR #2112 deleted the `PendingApproval`
// and `X402PendingApproval` schemas from `packages/backend/src/openapi/spec.ts`
// outright (pinned by `spec.test.ts`), so the contract of record no longer
// describes this shape on any response. This hand-written twin was what was
// left, flagged on #1289 by that session.
//
// `PaymentStateKind` keeps `'approval_request'` and `AgentPaymentNextAction`
// keeps `WaitForUserApproval` — both are retained wire values carrying the
// #2055-style "Retired wire value" descriptions, and both are still reachable
// from raw server data. What is gone is the interface that promised a
// well-formed result of that shape.


/** @internal */
export interface RawX402AuthorizeResponse {
  success?: boolean
  payment_id: string
  kind?: string
  rail?: string
  status: string
  phase?: string
  next_action?: string
  message?: string
  remaining?: string | null
  requested?: string
  tx_hash?: string
  chain_id?: number
  account_address?: string
  payer?: string
  token?: string
  amount?: string
  amount_atomic?: string | null
  asset?: string | null
  network?: string | null
  description?: string | null
  idempotency_key?: string | null
  to?: string
  merchant_to?: string | null
  merchant_address?: string | null
  x402_expected_auth?: X402ExpectedAuth
  resource_url?: string
  explorer_url?: string
  x402?: RawX402StateContext
  mpp?: RawMppStateContext
  challenge_id?: string
  expires_at?: string
  sign_data?: SignData
  error?: string
}

/** @internal Response of `POST /x402/:id/settle` (erc7710 direct settlement). */
export interface RawX402SettleResponse {
  success?: boolean
  payment_id?: string
  /** The backend-assembled MetaMask erc7710 X-PAYMENT header. */
  payment_header?: string
  status?: string
  error?: string
}

/**
 * Result of an erc7710 direct settlement (#1454).
 *
 * Deliberately NOT an `X402Receipt`. A 3009 receipt describes a completed
 * two-leg payment — funding tx included — whereas here nothing has settled yet
 * when this returns: the merchant redeems the delegation chain when the caller
 * retries with the header. Reusing the receipt type would let a caller read
 * `txHash` as "paid" on a payment that has not moved a cent.
 */
export interface X402Erc7710Settlement {
  paymentId: string
  /**
   * Pass verbatim as the `PAYMENT-SIGNATURE` header on the merchant retry —
   * that name ALONE. erc7710 is always x402 v2, and this header carries the
   * delegation chain, so also sending the legacy `X-PAYMENT` overflows the
   * merchant's header limit (HTTP 431, #2341). Since #4754 every x402 v2
   * payload follows the same one-name rule.
   */
  paymentHeader: string
  /** The merchant address the child delegation is pinned to. */
  merchantPayTo: string
  amountAtomic: string
  asset: string
  network: string
  /** Facilitators the child is redeemable by, when the merchant advertised any. */
  facilitatorAddresses: string[] | null
}

// ── API Response Shapes (raw, snake_case from server) ────────────

/** @internal */
export interface RawCreateResponse {
  payment_id: string
  kind?: string
  status: string
  phase?: string
  next_action?: string
  message?: string
  remaining?: string | null
  requested?: string
  expires_at: string
  sign_data: {
    hash: string
    /** 'eip712_userop' = delegation rail; absent = legacy AllowanceModule (raw ECDSA). The session rail's 'eip191_userop' is retired (#834). */
    signature_scheme?: 'eip712_userop'
    components: {
      /** The payer account — NOT the delegate `account`. */
      payer_account?: string
      token: string
      to: string
      amount: string
      payment_token: string
      payment: string
      nonce: number
    }
    instructions: string
  }
  /**
   * #3531: advisory, history-only — `previously_paid` when this agent has a
   * prior confirmed payment to this recipient, `new_address` otherwise.
   * Optional: older backends omit it, and `createIntent` must not require it.
   */
  recipient?: {
    class: 'previously_paid' | 'new_address'
  }
  error?: string
  supported?: string[]
}

/** @internal */
export interface RawSignResponse {
  payment_id: string
  kind?: string
  status: string
  phase?: string
  next_action?: string
  message?: string
  remaining?: string | null
  requested?: string
  tx_hash?: string
  token?: string
  amount?: string
  amount_atomic?: string | null
  asset?: string | null
  network?: string | null
  description?: string | null
  idempotency_key?: string | null
  to?: string
  merchant_to?: string | null
  merchant_address?: string | null
  resource_url?: string
  rail?: string
  x402?: RawX402StateContext
  mpp?: RawMppStateContext
  challenge_id?: string
  explorer_url?: string
  chain_id?: number
  expires_at?: string
  error?: string
  details?: string
}

/** @internal */
export interface RawStatusResponse {
  payment_id: string
  status: string
  token: string
  amount: string
  to: string
  tx_hash: string | null
  explorer_url?: string | null
  chain_id?: number
  fee?: { amount: string; token: string; basis_points: number; applied: boolean } | null
  error_message: string | null
  created_at: string
  signed_at: string | null
  submitted_at: string | null
  confirmed_at: string | null
  expires_at: string
}

/** @internal */
export interface RawPaymentStatusResult {
  payment_id: string
  kind: PaymentStateKind
  rail: string
  status: string
  phase: PaymentPhase
  next_action: PaymentNextAction
  amount: string
  token: string
  resource_url: string | null
  merchant_address: string | null
  payer_address?: string | null
  /** #2960: additive alongside `payer_address` above (`parties.delegate` only). */
  parties?: RawPaymentParties
  tx_hash: string | null
  expires_at: string
  chain_id: number
  message: string
  /**
   * #3420: the delivered half of the settle vocabulary, on the status read.
   * `true` = a `machine_payment_evidence` row records the merchant's response
   * (the receipt capture `completeX402MerchantCall` runs on every accepted
   * merchant reply) — the merchant answered 2xx; settlement may still be
   * unverified. Absent = the backend does not know (older payloads, or no
   * evidence row either way). Never `false`-as-claim: absence is the honest
   * default, matching the settle call's own `delivered: true` on the
   * DELIVERED_UNSETTLED branches.
   */
  delivered?: boolean
  /**
   * #3475 follow-up: `machine_metadata.settlement_scheme`, additive
   * alongside `delivered`. `null` on the legacy rail, on any x402 intent
   * whose scheme metadata predates #946, or any stored value outside this
   * enum.
   */
  settlement_scheme?: 'eip3009' | 'erc7710' | null
  /**
   * #5030: the required checkout-details field names the merchant's challenge
   * carried, recorded at authorize. Present only when it asked for at least
   * one; absent otherwise (a challenge that asked for nothing, or a row
   * authorized before #5030). Field names only, never the owner's values.
   */
  checkout_details_required_fields?: string[]
  /**
   * #3475 follow-up: `true` only when an eip3009 payment's merchant
   * settlement transaction is already recorded and on-chain-verified.
   * Absent — never `false` — when unknown or on erc7710, matching
   * `delivered`'s own honesty rule.
   */
  merchant_settlement_recorded?: boolean
  /**
   * #4530: the merchant settlement transaction Haven recorded and verified
   * on-chain — the transaction `merchant_settlement_recorded` reports, named
   * so a status read can confirm WHICH one was recorded (the settlement sweep
   * records one the agent never reported). Present only when
   * `merchant_settlement_recorded` is; absent otherwise, and never the
   * merchant's unverified echo. A public on-chain transaction id, not a
   * secret.
   */
  merchant_settlement_tx_hash?: string
  /** #3494: see `PaymentStatusResult.failureReason`'s doc. */
  failure_reason?: string | null
  /**
   * #3518: the budget delegation that METERED this payment, recorded at
   * authorize (migration 053). The settle summary keys its allowance rows
   * on this — the budget that PAID, never a re-derived first match.
   * Absent on the legacy rail and pre-053 rows.
   */
  budget_delegation_hash?: string
  /**
   * #3564: `true` only while a payment's submit is receipt-unconfirmed and
   * not yet reconciled from the chain. Absent on every other row — never
   * `false` — matching `delivered`'s own honesty rule.
   */
  submission_outcome_pending?: true
  fee?: { amount: string; token: string; basis_points: number; applied: boolean } | null
  amount_atomic?: string | null
  asset?: string | null
  network?: string | null
  description?: string | null
  idempotency_key?: string | null
  x402?: RawX402StateContext
  mpp?: RawMppStateContext
}

/** @internal */
export interface RawHavenAgent {
  id: string
  name: string
  status: string
  account_address?: string
  delegate_address: string
  chain_id: number
  execution_rail: string
  /** #3772: absent on an older backend. */
  superseded_by?: { agent_id: string; superseded_at: string } | null
  /** #4721: absent on an older backend. */
  passport?: { attestation_uid: string; chain_id: number; verify_url?: string } | null
}

/** @internal */
export interface RawHavenAllowance {
  id: string
  token_address: string
  token_symbol: string
  configured_amount: string
  reset_period_min: number
  /**
   * #3518: scope + Haven-side reservation, additive/optional — an older
   * backend's rows omit all four and the mapping keeps them absent.
   */
  delegation_hash?: string
  recipient_address?: string | null
  merchant_id?: string | null
  reserved_haven_atomic?: string
  /**
   * #3731: whether the account's balance can back this row's whole remaining
   * period budget — true/false/null per the
   * {@link HavenAllowance.fundsCoverRemaining} contract. Absent on the wire
   * when `onchain.remaining` is 0, and on backends that predate the field;
   * the mapping turns any non-boolean into `null`.
   */
  funds_cover_remaining?: boolean | null
  /** #4355: see {@link HavenAllowance.nextRefillAt}; absent on an older backend. */
  next_refill_at?: string | null
  onchain: {
    amount: string
    spent: string
    remaining: string
    effective_spent: string
    reset_time_min: number
    last_reset_min: number
    nonce: number
    is_reset_pending: boolean
    /** #1319 — see {@link HavenAllowance.onchain.remainingIsFromChain}. */
    remaining_is_from_chain?: boolean
  }
}

/** @internal */
export interface RawHavenAllowanceSummary {
  agent_id: string
  account_address?: string
  delegate_address: string
  chain_id: number
  allowances: RawHavenAllowance[]
  /** #3772: absent on an older backend. */
  superseded_by?: { agent_id: string; superseded_at: string } | null
  /** #4352: see {@link HavenAllowanceSummary.budgetEndedAt}; absent on an older backend. */
  budget_ended_at?: string | null
}

/** @internal */
export interface RawHavenPaymentReceipt {
  id: string
  /** #3132: present on a backend that states list scope per row; absent on older backends. */
  scope?: { source: 'wallet' | 'agent'; filter: 'agent' | 'account' | 'account+agent' | null }
  payment_id: string
  payment_intent_id?: string | null
  approval_request_id?: string | null
  rail: string
  /** #4469: raw text with no enum on the receipts wire; absent on an older backend. */
  settlement_scheme?: string | null
  /** #4469: the metering budget delegation (#3518); the backend sends `?? null`. Absent on an older backend. */
  budget_delegation_hash?: string | null
  proof_status: string
  /** @deprecated (#2998) — see `funding_tx_hash` / `settlement_tx_hash`. */
  tx_hash: string
  funding_tx_hash?: string | null
  settlement_tx_hash?: string | null
  chain_id: number
  resource_url: string
  merchant_address: string | null
  payer_address: string
  /** #2960: additive alongside `payer_address` above (`parties.treasury_account` only). */
  parties?: RawPaymentParties
  settlement_address: string
  token_symbol: string
  token_address: string
  amount_raw: string
  amount_human: string
  challenge_id: string | null
  idempotency_key: string | null
  challenge_payload?: Record<string, unknown> | null
  selected_payment?: Record<string, unknown> | null
  payment_proof_header_name: string | null
  protocol_receipt_header_name: string | null
  protocol_receipt_payload?: Record<string, unknown> | null
  merchant_status: number | null
  /** #4469: the agent's delivery verdict (#3770); absent on an older backend. */
  delivery_quality?: 'ok' | 'unusable' | 'partial' | null
  /** #4469: the agent's note on the verdict; absent on an older backend. */
  delivery_note?: string | null
  /** #4469: when the verdict was reported; absent on an older backend. */
  delivery_reported_at?: string | null
  /** #4469: the NON-SECRET delivery pointer (#3778); absent on an older backend. */
  delivery_reference?: string | null
  /**
   * #4534: the purchase correlation key; absent on an older backend.
   * #4577: `parent_receipt_id` is the parent purchase receipt's `id`;
   * `parent_payment_id` carries the same value as a deprecated alias.
   */
  purchase_group_id?: string | null
  parent_receipt_id?: string | null
  parent_payment_id?: string | null
  confirmed_at: string | null
  created_at: string
  updated_at: string
}

/** @internal */
/** One payable service in Haven's merchant catalog (epic #1717). */
export interface HavenCatalogEntry {
  id: string
  name: string
  description: string
  category: string
  resourceUrl: string
  rail: 'x402' | 'mpp'
  protocol: 'http' | 'mcp'
  toolName: string | null
  toolArguments: Record<string, unknown> | null
  /**
   * #3769: the row's declared JSON Schema for a per-call MCP tool's caller
   * arguments — `haven_prepare_catalog_purchase` validates an `arguments`
   * input against it. NULL/absent on a fixed-SKU row, which refuses caller
   * arguments. OPTIONAL on purpose: an installed SDK may face a backend
   * predating #3769.
   */
  toolArgumentsSchema?: Record<string, unknown> | null
  /** #3769: the HTTP method a plain-HTTP resource needs (null = GET). OPTIONAL like the schema above. */
  httpMethod?: string | null
  /** #3769: the body encoding of `bodyExample` — 'json' today. OPTIONAL like the schema above. */
  bodyType?: string | null
  /** #3769: an example body the row's discovery hint carries. OPTIONAL like the schema above. */
  bodyExample?: Record<string, unknown> | null
  priceDisplay: string | null
  priceAtomic: string | null
  asset: string | null
  network: string | null
  /**
   * #3839: the x402 `assetTransferMethods` the merchant advertised on its last
   * probe, comma-separated as the catalog stores them (`"eip3009"`,
   * `"eip3009,erc7710"`); null until the first successful x402 probe and for
   * ingestion/MPP rows. OPTIONAL on purpose: absent against a backend that does
   * not send it. Feed it to `catalogFundingLegExpected` for the funding-leg hint.
   */
  assetTransferMethods?: string | null
  status: 'active' | 'degraded' | 'delisted'
  verifiedAt: string | null
  /**
   * Where the entry came from. `operator` = curated in migrations/scripts
   * (the operator vouches for the listing; the catalog refresh probe still
   * checks the endpoint, see `verifiedPayable`). `ingestion` = submitted
   * through the Verified Payable Directory and passed domain-ownership proof
   * plus the read-only quote probe. `bazaar` = written by the x402 Bazaar
   * discovery cron (#4245): seller-chosen name and description, no operator
   * review, no ownership proof.
   */
  source: 'operator' | 'ingestion' | 'bazaar'
  /** True only for `ingestion` entries — the one ownership claim. See the epic's trust claim (never merchant honesty or quality). */
  domainVerified: boolean
  /**
   * True when Haven watched this endpoint answer a live quote (#2978): the
   * directory probe for `ingestion` rows, the periodic catalog refresh probe
   * for `operator` rows (`status === 'active'` with `verifiedAt` set). False
   * for a degraded row of either source. `discoverTools({ verified:
   * 'verified' })` filters on this field, not on `source`.
   */
  verifiedPayable: boolean
  /**
   * The merchant this entry belongs to (#3078). OPTIONAL on purpose: an
   * installed SDK may face a backend that predates the merchant layer, and
   * `discoverTools` must keep working against it — the field is absent, not
   * null, in that case.
   */
  merchant?: HavenCatalogMerchant
}

/** A catalog entry's merchant as the wire carries it (#3078). */
export interface HavenCatalogMerchant {
  id: string
  slug: string
  name: string
  /** `coming_soon` never reaches an entry in practice (a prospect has no offers). */
  listingStatus: 'live' | 'coming_soon'
  /** Haven-run test content: the demo store and the stranded-funds fixture. */
  isTestMerchant: boolean
}

/** @internal */
export interface RawCatalogEntryMerchant {
  id: string
  slug: string
  name: string
  listing_status: 'live' | 'coming_soon'
  is_test_merchant: boolean
}

/** @internal */
export interface RawCatalogEntry {
  id: string
  name: string
  description: string
  category: string
  resource_url: string
  rail: 'x402' | 'mpp'
  protocol: 'http' | 'mcp'
  tool_name: string | null
  tool_arguments: Record<string, unknown> | null
  /** #3769: absent from a backend predating it; null when the row declares none. */
  tool_arguments_schema?: Record<string, unknown> | null
  http_method?: string | null
  body_type?: string | null
  body_example?: Record<string, unknown> | null
  price_display: string | null
  price_atomic: string | null
  asset: string | null
  network: string | null
  /** #3839: comma-separated x402 assetTransferMethods; null until probed. Absent from an older backend. */
  asset_transfer_methods?: string | null
  status: 'active' | 'degraded' | 'delisted'
  verified_at: string | null
  source: 'operator' | 'ingestion' | 'bazaar'
  domain_verified: boolean
  verified_payable: boolean
  /** Absent from a backend older than #3078; null when the join resolved nothing. */
  merchant?: RawCatalogEntryMerchant | null
}

export interface RawHavenPaymentReceiptsResponse {
  receipts: RawHavenPaymentReceipt[]
  /** #3128 — optional on the wire so an older backend still maps. */
  total?: number
  has_more?: boolean
  next_cursor?: string | null
}

/**
 * #3128: one page of receipts. `total` is the count Haven holds for the
 * agent (an empty page with `total: 0` means no receipt exists — there is no
 * indexing delay behind this list); `hasMore` says the page was cut at the
 * limit; `nextCursor` is fed back as `cursor` for the next page. Against a
 * backend older than #3128 the three are `null` — "unknown", never a
 * fabricated 0 / false.
 */
export interface HavenPaymentReceiptsPage {
  receipts: HavenPaymentReceipt[]
  total: number | null
  hasMore: boolean | null
  nextCursor: string | null
}

/** @internal */
/** Wire shape of POST /catalog/submit (#1717, #1716). */
export interface CatalogSubmissionAccepted {
  id: string
  verify_token: string
  status: 'submitted' | 'ownership_verified' | 'verified_payable'
}

/** @internal Client-facing submission handle. */
export interface HavenCatalogSubmission {
  id: string
  verifyToken: string
  status: 'submitted' | 'ownership_verified' | 'verified_payable'
}

export interface RawX402StateContext {
  amount_atomic?: string | null
  asset?: string | null
  network?: string | null
  resource_url?: string | null
  merchant_address?: string | null
  description?: string | null
  idempotency_key?: string | null
}

/** @internal */
export interface RawMppStateContext {
  amount_atomic?: string | null
  asset?: string | null
  network?: string | null
  resource_url?: string | null
  merchant_address?: string | null
  description?: string | null
  idempotency_key?: string | null
  challenge_id?: string | null
}

// ── Error Types ──────────────────────────────────────────────────

export class HavenError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode?: number,
    public readonly paymentId?: string,
  ) {
    super(message)
    this.name = 'HavenError'
  }
}

/**
 * #4470: why a `HavenApiError` happened, where its status alone cannot say.
 *
 * - `no_answer` — the transport got no usable answer: the request timed out
 *   (status 408), `fetch` threw, or the body was not JSON (status 0). Whether
 *   the call took effect is unknown, so a `GET` may be retried and a `POST`
 *   must not be; `method` says which it was.
 * - `deterministic` — the SDK refused an answer it cannot use (a missing
 *   field, the wrong shape). Repeating the same call gets the same answer,
 *   whatever the status says.
 *
 * Absent on every other error, which keeps the status rule. A readonly field
 * rather than a subclass, so `name`, `code` and `statusCode` stay what
 * consumers already match on.
 */
export type HavenApiFailureCause =
  | { readonly kind: 'no_answer'; readonly method: 'GET' | 'POST' }
  | { readonly kind: 'deterministic' }

export class HavenApiError extends HavenError {
  constructor(
    message: string,
    statusCode: number,
    public readonly body?: unknown,
    paymentId?: string,
    public readonly failureCause?: HavenApiFailureCause,
  ) {
    super(message, 'API_ERROR', statusCode, paymentId)
    this.name = 'HavenApiError'
  }

  /**
   * #4470: an error a retry cannot change. The census in
   * `haven-api-error-census.test.ts` requires every literal 5xx site to use
   * this or be allowlisted there with a reason.
   */
  static deterministic(message: string, statusCode: number, body?: unknown, paymentId?: string): HavenApiError {
    return new HavenApiError(message, statusCode, body, paymentId, { kind: 'deterministic' })
  }
}

/**
 * #4470: the funding transaction's confirmation could not be read — ethers'
 * `waitForTransaction` rejected (its `TIMEOUT`, or an RPC failure). Haven had
 * already submitted the funding leg, so funds may have reached the delegate:
 * the answer is check-status, never "tell the user it failed" and never a new
 * payment. The merchant was not called.
 *
 * Deliberately carries no `failureCause`: it is not a transport non-answer
 * (no Haven request went unanswered) and not deterministic (a later read may
 * see the receipt). Callers answer the class itself — the hosted delivery
 * step does in `ensureFundingConfirmedOrRefuse`; unwrapped, its 504 reads
 * "re-call once", which re-runs the same wait.
 */
export class FundingConfirmationUnknownError extends HavenApiError {
  readonly fundingErrorCode = 'funding_confirmation_unknown' as const
  constructor(
    public readonly txHash: string,
    public readonly chainId: number,
    reason: string,
  ) {
    super(
      `Funding tx ${txHash} was submitted, but its on-chain confirmation could not be read (${reason}).`,
      504,
      { txHash, chainId },
    )
    this.name = 'FundingConfirmationUnknownError'
  }
}

/**
 * #4470: the funding transaction was mined and reverted, so nothing reached
 * the delegate. Repeating the wait gets the same receipt.
 */
export class FundingRevertedError extends HavenApiError {
  readonly fundingErrorCode = 'funding_reverted' as const
  constructor(
    public readonly txHash: string,
    public readonly chainId: number,
  ) {
    super(`Funding tx ${txHash} reverted on-chain; nothing reached the delegate.`, 502, { txHash, chainId }, undefined, {
      kind: 'deterministic',
    })
    this.name = 'FundingRevertedError'
  }
}

/**
 * #1300: quoteX402 hit a URL that answered something other than 402 — the
 * typed form of "this is not the x402 endpoint". Exists so consumers (the
 * hosted MCP's #1271 discovery trigger) can key on a class instead of
 * message text.
 */
/**
 * #1300: a merchant-facing fetch hit the client-side merchantTimeout. Typed
 * so consumers can distinguish "merchant never answered" from a real HTTP
 * error response — the funded-retry path routes this to verify-then-sweep
 * guidance instead of a bare 504.
 */
export class MerchantTimeoutError extends HavenApiError {
  readonly merchantErrorCode = 'merchant_timeout' as const
  constructor(message: string) {
    super(message, 504)
    this.name = 'MerchantTimeoutError'
  }
}

/**
 * #4872: a merchant's challenge requires a checkout detail this agent cannot
 * share (`docs/architecture/13-checkout-details.md` §5). Thrown BEFORE
 * `authorizeX402`, so no payment exists and no funds moved — except on
 * `resumeX402Payment`, where the payment is already funded and the paid
 * request is simply not sent (resume again once the owner has fixed it).
 *
 * Status 409: the request conflicts with the owner's current sharing state,
 * and repeating it unchanged gets the same answer. The body carries the code,
 * the missing field NAMES (never values), the reason and the next action.
 */
/** #4872: why a checkout detail could not be shared (mirrors `CheckoutDetailsRefusalReason`). */
export type CheckoutDetailsRefusalReasonName =
  | 'not_shared'
  | 'feature_disabled'
  | 'not_stored'
  | 'over_budget'
  | 'unreadable'
  | 'backend_unsupported'
  /** Hosted settle: the explicit merchant_url is not the one the payment was quoted for, so the owner's data is not sent. */
  | 'merchant_mismatch'
  /**
   * #5030: the stored merchant challenge could not be read, and the intent
   * recorded that it asked for a required checkout detail. The submit cannot
   * tell which fields the challenge named, so it fails closed before spending
   * (owner decision 2026-11-22, option b).
   */
  | 'challenge_unreadable'

/**
 * #4872: where in the purchase the refusal landed, which decides what the
 * agent may do next:
 * - `before_payment`: nothing was authorised, funded or sent — call again once
 *   the owner has fixed it;
 * - `funded`: an EIP-3009 payment is funded but not delivered — finish it once
 *   fixed (resume / complete), or verify then sweep;
 * - `unsent`: an erc7710 settlement was prepared but never sent to the
 *   merchant, so nothing can be redeemed — start a new purchase once fixed;
 * - `state_unknown`: a settle-time refusal whose payment state could not be
 *   read — this call spent nothing, but an earlier settle may already have
 *   funded or settled it, so check its status before anything else.
 */
export type CheckoutDetailsRefusalStage = 'before_payment' | 'funded' | 'unsent' | 'state_unknown'

export class CheckoutDetailsUnavailableError extends HavenApiError {
  readonly checkoutDetailsErrorCode = 'checkout_details_unavailable' as const
  constructor(
    public readonly missingFields: string[],
    public readonly reason: CheckoutDetailsRefusalReasonName,
    message: string,
    public readonly stage: CheckoutDetailsRefusalStage = 'before_payment',
    paymentId?: string,
  ) {
    super(
      message,
      409,
      {
        code: 'CHECKOUT_DETAILS_UNAVAILABLE',
        missing_fields: missingFields,
        reason,
        stage,
        next_action: 'stop_and_tell_user',
      },
      paymentId,
      { kind: 'deterministic' },
    )
    this.name = 'CheckoutDetailsUnavailableError'
  }
}

/**
 * #3417: an erc7710 `POST /x402` authorize replayed a key whose payment to THIS
 * merchant for THIS resource has already settled. The backend returns
 * `200 { status: 'confirmed', tx_hash, to, resource_url }` and, correctly, no
 * `sign_data`, because nothing is left to sign
 * (`packages/backend/src/modules/x402/replay.ts`). Before this class the
 * erc7710 path read that answer as a scheme mismatch and threw a 500, which
 * hosted callers relayed as "transient, retry". Typed so a caller can report
 * the original settlement instead of retrying, and never signs anything.
 *
 * Only thrown when the confirmed row pays the merchant this request names, for
 * the resource it asked for. The backend's replay lookup is keyed on the
 * idempotency key alone, so a key reused for another payee or resource — or
 * first spent on an EIP-3009 funding leg, whose confirmed `tx_hash` proves only
 * that the delegate was funded — is refused as a 409 collision instead of read
 * as this settlement. Amount and the MCP tool call are not compared: on an MCP
 * merchant the resource is its endpoint, so a key reused for another tool
 * there is answered as that merchant's earlier payment. A `HavenError`, not a `HavenApiError`: nothing failed upstream.
 */
export class X402Erc7710AlreadySettledError extends HavenError {
  readonly x402ErrorCode = 'payment_already_settled' as const
  constructor(
    public override readonly paymentId: string,
    public readonly txHash: string,
    public readonly body?: unknown,
  ) {
    super(
      `Payment ${paymentId} already settled on-chain (tx ${txHash}). ` +
        'Nothing was signed and nothing new was charged.',
      'PAYMENT_ALREADY_SETTLED',
      undefined,
      paymentId,
    )
    this.name = 'X402Erc7710AlreadySettledError'
  }
}

export class X402UnexpectedStatusError extends HavenApiError {
  readonly x402ErrorCode = 'unexpected_non_402_status' as const
  /**
   * #2979: `body` is the merchant's own JSON, when the non-402 response
   * carried one — e.g. the demo merchant's `/mcp` readiness gate answers
   * `503 { error: 'merchant_not_ready', reason_code, ... }`. Optional and
   * best-effort: a non-JSON or unreadable body leaves this `undefined`, same
   * as before this field existed. Consumers key on it (not on the message
   * string) to distinguish an honest, machine-readable merchant refusal from
   * a genuine "this is not the x402 endpoint" miss, which otherwise look
   * identical — both are just "some non-402 status".
   */
  constructor(message: string, statusCode: number, body?: unknown) {
    super(message, statusCode, body)
    this.name = 'X402UnexpectedStatusError'
  }
}

/**
 * #1521: the idempotency key resolved to a payment that has already settled,
 * and the delegate can no longer fund a fresh authorization for it.
 *
 * This is the typed form of "you already bought this". It exists because the
 * alternative was indefensible: the SDK used to mint a new EIP-3009
 * authorization against the spent delegate and hand it back paired with the
 * ORIGINAL payment's `txHash`, so the caller learned what had happened only
 * from a merchant-side balance error that reads identically to a broken
 * payment rail.
 *
 * `receipt` is the ORIGINAL payment — a real receipt for real settled funds,
 * deliberately carrying no `paymentHeader`, because any header minted here
 * would be exactly the unfundable artifact this error replaces.
 */
export class X402AlreadySettledError extends HavenApiError {
  readonly x402ErrorCode = 'already_settled' as const
  constructor(
    message: string,
    public readonly receipt: X402Receipt,
    /**
     * `settled` — the delegate was checked on-chain and cannot fund a fresh
     * authorization, so this payment demonstrably completed.
     * `unverifiable` — no `chainRpcs` entry for the chain, so fundability
     * could not be established either way. Same refusal, weaker claim; say
     * which, rather than assert what was not checked.
     */
    public readonly basis: 'settled' | 'unverifiable',
  ) {
    super(message, 409, undefined, receipt.paymentId)
    this.name = 'X402AlreadySettledError'
  }
}

export class HavenPaymentStateError extends HavenApiError {
  resumeState?: X402ResumeState

  constructor(
    message: string,
    statusCode: number,
    public readonly state: PaymentStatusResult,
    body?: unknown,
  ) {
    super(message, statusCode, body, state.paymentId)
    this.name = 'HavenPaymentStateError'
  }

  get status(): string {
    return this.state.status
  }

  get phase(): PaymentPhase {
    return this.state.phase
  }

  get nextAction(): PaymentNextAction {
    return this.state.nextAction
  }
}

/**
 * #3392: the SDK's x402 receipt cache and in-flight map record the
 * `taskBudgetId` each entry was created under. A call reusing an idempotency
 * key whose cached/in-flight entry was created under a DIFFERENT task budget
 * is refused with this typed error BEFORE any network call — the alternative
 * was silently returning (or joining) a payment charged to another budget.
 * Typed rather than `HavenApiError`-shaped: no request was attempted, so
 * there is no HTTP status or response body to carry (the
 * `HavenZeroSettlementHashError` precedent). A caller that genuinely wants to
 * pay again under a different budget passes a new `idempotencyKey`.
 */
export class X402TaskBudgetMismatchError extends HavenError {
  readonly x402ErrorCode = 'task_budget_mismatch' as const
  constructor(
    message: string,
    /** The idempotency key whose cached entry was created under another budget. */
    public readonly idempotencyKey: string,
    /** The budget the cached/in-flight entry was created under (undefined = none). */
    public readonly entryTaskBudgetId: string | undefined,
    /** The budget this call named (undefined = none). */
    public readonly requestedTaskBudgetId: string | undefined,
  ) {
    super(message, 'X402_TASK_BUDGET_MISMATCH')
    this.name = 'X402TaskBudgetMismatchError'
  }
}

export class HavenSigningError extends HavenError {
  constructor(message: string) {
    super(message, 'SIGNING_ERROR')
    this.name = 'HavenSigningError'
  }
}

/**
 * #2972: `MerchantCompletion.reportSettlementEvidence` /
 * `HavenClient.reportSettlementEvidence` refuse a `0x00…00` settlement hash
 * BEFORE any network call — see `isZeroSettlementTxHash`. That marker is
 * never a real transaction (the demo merchant's own "delivered, not settled"
 * value), so posting it to `POST /machine-payments/evidence` could only ever
 * come back refused, at the cost of a real round trip. A typed error rather
 * than a `HavenApiError`-shaped 400: no request was ever attempted, so there
 * is no HTTP status or response body to carry.
 */
export class HavenZeroSettlementHashError extends HavenError {
  constructor(paymentId: string) {
    super(
      'settlement_tx_hash is the zero hash (0x00…00), which is never a real settlement ' +
        'transaction — refused before any report was sent.',
      'ZERO_SETTLEMENT_HASH',
      400,
      paymentId,
    )
    this.name = 'HavenZeroSettlementHashError'
  }
}

/**
 * Refusal codes the local signer returns when it does not recognise the
 * VERSION of a Haven-signed binding it was asked to sign (#1309). Distinct
 * from `AgentPaymentFailureCode`: these describe a **signer capability**
 * problem (this install cannot evaluate what Haven sent), not a payment-domain
 * outcome, and they never reach the backend's REST/OpenAPI surface — only the
 * local signer's own MCP tool responses (`haven_sign` / `haven_sign_x402` /
 * `haven_sign_sweep_delegate`). That is also why this pair does not go through
 * the `AgentPaymentFailureCode` four-gate (sdk → backend mirror → spec →
 * api-types): there is no backend mirror to keep in sync with.
 */
export const SignerRefusalCode = {
  /** `SUPPORTED_X402_EXPECTED_VERSIONS` in `@haven_ai/signer` does not include the received version. */
  UnsupportedExpectedContextVersion: 'UNSUPPORTED_EXPECTED_CONTEXT_VERSION',
  /** `SUPPORTED_SWEEP_BINDING_VERSIONS` in `@haven_ai/signer` does not include the received version. */
  UnsupportedSweepBindingVersion: 'UNSUPPORTED_SWEEP_BINDING_VERSION',
} as const

export type SignerRefusalCode = (typeof SignerRefusalCode)[keyof typeof SignerRefusalCode]

/**
 * Canonical recovery guidance for a stale local signer (#1309) — the ONE
 * string both the signer's structured refusal (`fallback` field, carried by
 * `HavenUnsupportedSignerVersionError`) and the hosted quote's advisory
 * `signer_compatibility.fallback` (#1155) render, so an agent that meets
 * either surface is told the identical fix. A second hand-maintained copy of
 * this sentence is exactly how the two surfaces could start disagreeing about
 * what to do.
 */
export function signerUpdateFallback(channel: string = HAVEN_CONNECTOR_CHANNEL): string {
  return (
    `Update @haven_ai/signer: run \`${connectorUpgradeCommand({ channel })}\` and then the repair line it prints, ` +
    'which reinstalls the pinned MCP runtime, then retry the same signing call. Nothing was signed or spent — the ' +
    'quote or payment this version came from is unaffected and does not need to be re-quoted.'
  )
}

/**
 * The same sentence rendered for THIS build's channel (#2423). Every existing
 * consumer keeps importing this constant and keeps getting a string; the only
 * thing that moved is that `alpha` is no longer typed into it.
 *
 * The hosted MCP server is the one caller that does NOT use this constant: it
 * is deployed rather than published, so it renders `signerUpdateFallback()`
 * with the channel its own environment names.
 */
export const SIGNER_UPDATE_FALLBACK = signerUpdateFallback()

/**
 * Thrown by the local signer when a Haven-signed binding (x402 expected
 * context or sweep authorization) carries a version outside what this signer
 * install enforces (#1143, structured as #1309). Machine-readable: `code`,
 * `supportedVersions`, and `receivedVersion` are DERIVED from the signer's own
 * `SUPPORTED_X402_EXPECTED_VERSIONS` / `SUPPORTED_SWEEP_BINDING_VERSIONS`
 * constants at the throw site, never a second literal — see
 * `assertSupportedBindingVersion` in `@haven_ai/signer`.
 *
 * This narrows HOW the refusal is reported. It does not weaken it: nothing is
 * signed either way, and the version stays inside the Haven-signed binding
 * message (callers must not "fix" a mismatch by rewriting it).
 */
export class HavenUnsupportedSignerVersionError extends HavenError {
  constructor(
    message: string,
    code: SignerRefusalCode,
    public readonly supportedVersions: readonly number[],
    public readonly receivedVersion: number,
    public readonly fallback: string,
  ) {
    super(message, code)
    this.name = 'HavenUnsupportedSignerVersionError'
  }
}

export class HavenTimeoutError extends HavenError {
  constructor(paymentId: string) {
    super(
      `Timed out waiting for payment ${paymentId} to confirm`,
      'TIMEOUT',
      undefined,
      paymentId,
    )
    this.name = 'HavenTimeoutError'
  }
}
