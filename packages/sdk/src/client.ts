import {
  checkoutDetailsHeaderFor,
  readCheckoutDetailsAvailability,
  type CheckoutDetailsAvailability,
} from './client-checkout-details.js'
import { hashTypedData } from 'viem'
import {
  signHash,
  signUserOpTypedDataForDelegation,
  signSettlementDelegationTypedData,
  addressFromKey,
  verifySignature,
} from './signer.js'
import { assertUserOpTypedDataBinding } from './userop-binding.js'
import {
  assertBoundDirectPaymentUserOp,
  assertFundingLegPaysDelegate,
  assertOwnSettlementChild,
  HavenTypedDataRefusedError,
  type SettlementChildExpectation,
} from './direct-payment-guard.js'
import type { PaymentReceipt, ReceiptVerification } from './receipt.js'
import type {
  BudgetPrecheckResult,
  HavenClientConfig,
  PaymentRequest,
  PaymentIntent,
  PaymentResult,
  PaymentStatusResult,
  PaymentResumeState,
  SignData,
  SweepResult,
  X402AuthorizationOptions,
  RawCreateResponse,
  RawSignResponse,
  RawStatusResponse,
  RawPaymentStatusResult,
  X402PaymentRequired,
  X402PaymentOption,
  X402Intent,
  X402McpTransport,
  X402McpCallContext,
  X402MerchantCallContext,
  RawX402MerchantCallContext,
  X402IntentByKey,
  RawX402IntentByKey,
  X402Quote,
  X402Receipt,
  X402RequestSnapshot,
  X402ResumeState,
  ResumeAuthorizedX402Input,
  ResumeX402PaymentInput,
  RawX402AuthorizeResponse,
  X402Erc7710Settlement,
  HavenAgent,
  HavenAgentSummary,
  HavenAgentAllowanceSummary,
  HavenAllowanceSummary,
  HavenBalanceCoverage,
  PostPurchaseAllowanceSummary,
  HavenPaymentReceipt,
  HavenPaymentReceiptsPage,
  CatalogSubmissionAccepted,
  HavenCatalogEntry,
  HavenCatalogSubmission,
  RawCatalogEntry,
  AgentPaymentWarning,
  HavenTaskBudget,
  RawTaskBudget,
  OpenTaskBudgetResult,
  CloseTaskBudgetResult,
  SubmitTaskBudgetResult,
  TaskBudgetSignContext,
  TaskBudgetOpenSignContext,
  TaskBudgetCloseSignContext,
  HavenTaskBudgetSignData,
  HavenTaskBudgetStatus,
  RawOpenTaskBudgetResponse,
  RawSubmitTaskBudgetResponse,
  RawCloseTaskBudgetResponse,
  RawTaskBudgetSignContext,
  SubmitSubBudgetResult,
  CloseSubBudgetResult,
  HavenPendingSubBudgetSignature,
  RawSubmitSubBudgetResponse,
  RawCloseSubBudgetResponse,
} from './types.js'
import {
  AgentPaymentNextAction,
  AgentPaymentPhase,
  AgentPaymentRail,
  HavenApiError,
  HavenPaymentStateError,
  X402UnexpectedStatusError,
  X402AlreadySettledError,
  X402TaskBudgetMismatchError,
  HavenSigningError,
  HavenTimeoutError,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
} from './types.js'
import {
  buildX402IdempotencyKey,
  normalizePaymentRequired,
  parsePaymentRequiredResponse,
  resolveTokenFromAddress,
  selectStandardPaymentOption,
  toStandardPaymentRequirements,
  x402AuthorizationAmount,
  x402PaymentHeaderNamesSent,
} from './x402.js'
import type {
  SweepAuthorization,
  SweepPrepareResponse,
  SweepSubmitResponse,
} from './sweep.js'
import { HavenApiTransport } from './haven-api-transport.js'
import { resolveTaxDeclarationHeader } from './client-tax-declaration.js'
import type { HavenClientUpdate } from './client-identity.js'
import {
  mapPaymentResult,
  mapPaymentStatusResult,
} from './payment-mappers.js'
import { replaceSettlementEvidenceMessage } from './payment-status-message.js'
import {
  paymentStateFromRaw,
  paymentStateStatusCode,
  throwPaymentStateError,
} from './payment-state.js'
import {
  McpMerchantTransport,
  mcpSettlementFromToolResult,
  mcpToolResultOf,
} from './mcp-merchant-transport.js'
import type { MerchantEgressPolicy } from './merchant-egress.js'
import { MerchantEgressResponseCapError } from './merchant-egress.js'
import { AccountReads, mapSubBudget, mapTaskBudget } from './account-reads.js'
import { DelegateSweepApi } from './delegate-sweep.js'
import {
  assertCanResumeX402,
  attachResumeState,
  buildExplorerUrl,
  buildX402Quote,
  chainIdFromNetwork,
  chainIdOrNull,
  decimalFromUsdcAtomic,
  explorerUrlOrEmpty,
  noCompatiblePaymentOptionError,
  requestInitFromSnapshot,
  sameAddress,
  snapshotX402Request,
  withX402Wallet,
  x402PayerAddress,
} from './x402-protocol.js'
import { X402FundingLeg, sameX402TaskBudget, type FundingLegExpectation } from './x402-funding-leg.js'
import {
  challengeOnAgentChain,
  challengeOnFundedChain,
  knownAgentChainId,
  quoteOnAgentChain,
  x402PayableChainIds,
} from './x402-chain.js'
import { X402Erc7710 } from './x402-erc7710.js'
import { toolError, toolX402PaymentRequired, x402ToolReceipt } from './tool-adapter.js'
import { MerchantCompletion, isZeroSettlementTxHash, isWellFormedSettlementTxHash } from './merchant-completion.js'
import { decidePostFundingMerchantAnswer } from './merchant-answer.js'
import type { EvidenceReportOutcome, X402MerchantOutcome, X402MerchantOutcomeReport } from './merchant-completion.js'

const DEFAULT_POLLING_INTERVAL = 3_000

/** Cap the merchant body persisted to the reconciliation event (the full body is kept on the thrown error). */
const MERCHANT_BODY_SNIPPET_LIMIT = 1000


/**
 * Digest of a delegation-rail signing payload, or `undefined` when there is
 * none (#1138).
 *
 * Guarded because a payload that cannot be hashed is not a recoverable
 * condition to paper over: the edge signer derives this same digest before
 * signing, so an unhashable payload can never be signed by anyone. Surfacing it
 * as a named Haven error beats letting a raw viem type error escape from the
 * middle of intent construction.
 */
function x402TypedDataDigest(typedData: unknown): string | undefined {
  if (!typedData || typeof typedData !== 'object') return undefined
  try {
    return hashTypedData(typedData as Parameters<typeof hashTypedData>[0])
  } catch (err) {
    throw new HavenSigningError(
      'The x402 funding intent carried a sign_data.typed_data that is not a valid EIP-712 ' +
        'payload (needs domain, types, primaryType, message), so its digest cannot be derived ' +
        'and no signer could accept it. ' +
        `Underlying error: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

/** Shared by {@link HavenClient.discoverTools} and {@link HavenClient.getCatalogEntry} (#1306). */
function mapCatalogEntry(entry: RawCatalogEntry): HavenCatalogEntry {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    category: entry.category,
    resourceUrl: entry.resource_url,
    rail: entry.rail,
    protocol: entry.protocol,
    toolName: entry.tool_name,
    toolArguments: entry.tool_arguments ?? null,
    // #3769: call semantics. Conditional spread like `merchant` — a backend
    // predating #3769 leaves the fields absent, never null-but-present, so a
    // fixture's exact object shape does not grow keys. Present on the wire
    // means the row was read post-#3769 and null means "not declared".
    ...(entry.tool_arguments_schema !== undefined
      ? {
          toolArgumentsSchema: entry.tool_arguments_schema ?? null,
          httpMethod: entry.http_method ?? null,
          bodyType: entry.body_type ?? null,
          bodyExample: entry.body_example ?? null,
        }
      : {}),
    priceDisplay: entry.price_display,
    priceAtomic: entry.price_atomic,
    asset: entry.asset,
    network: entry.network,
    // #3839: conditional like `merchant` — absent (not null) when the backend
    // does not send the field, so an older backend's exact shape is unchanged.
    ...(entry.asset_transfer_methods !== undefined ? { assetTransferMethods: entry.asset_transfer_methods } : {}),
    status: entry.status,
    verifiedAt: entry.verified_at,
    source: entry.source,
    domainVerified: entry.domain_verified,
    verifiedPayable: entry.verified_payable,
    // #3078: absent (older backend) or null (unresolved join) both mean "no
    // merchant known" — the public field is then absent, never null.
    ...(entry.merchant
      ? {
          merchant: {
            id: entry.merchant.id,
            slug: entry.merchant.slug,
            name: entry.merchant.name,
            listingStatus: entry.merchant.listing_status,
            isTestMerchant: entry.merchant.is_test_merchant,
          },
        }
      : {}),
  }
}

export class HavenClient {
  private readonly delegateKey: string | undefined
  private readonly havenApi: HavenApiTransport
  private readonly accountReads: AccountReads
  private readonly delegateSweep: DelegateSweepApi
  private readonly x402Wallet: string | undefined
  private readonly egressPolicy: MerchantEgressPolicy | undefined
  private readonly merchantTransport: McpMerchantTransport
  private readonly confirmationTimeout: number
  private readonly pollingInterval: number
  private readonly chainRpcs: Record<number, string>
  private readonly inFlightX402 = new Map<string, Promise<X402Receipt>>()
  /**
   * #3392: the task budget each in-flight x402 entry was created under
   * (`undefined` = none). A call joining an in-flight entry under a
   * different budget is refused before any network call — never silently
   * charged to another budget's payment.
   */
  private readonly inFlightX402TaskBudget = new Map<string, string | undefined>()
  /** #3330: the sub-budget each in-flight entry was created under, same pin as `inFlightX402TaskBudget`. */
  private readonly inFlightX402SubBudget = new Map<string, string | undefined>()
  /**
   * The EIP-3009 funding-leg lifecycle (#1618). The facade holds a reference
   * and delegates; it does not reimplement any of it.
   */
  private readonly fundingLeg: X402FundingLeg
  /**
   * The erc7710 direct-settlement lifecycle (#1619). Separate from the funding
   * leg on purpose: this scheme has no funding leg to share.
   */
  private readonly erc7710: X402Erc7710
  /**
   * Merchant delivery and the evidence trail behind it (#1620). Scheme-neutral
   * on purpose — both settlement schemes finish through the same door.
   */
  private readonly merchantCompletion: MerchantCompletion
  /** Delegate address derived from the private key (if provided) */
  readonly delegateAddress: string | undefined

  /**
   * #3747: the merchant-egress policy this client enforces on every merchant
   * request, or `undefined` when none was configured (default SDK behaviour).
   * Hosted tool seams read this to run the SAME policy at quote/prepare time,
   * so a bad target is refused before funding, not only at the wire.
   */
  get merchantEgress(): MerchantEgressPolicy | undefined {
    return this.egressPolicy
  }

  constructor(config: HavenClientConfig) {
    this.delegateKey = config.delegateKey
    this.havenApi = new HavenApiTransport(config)
    this.accountReads = new AccountReads({
      transport: this.havenApi,
      getPaymentStatus: (paymentId) => this.getPaymentStatus(paymentId),
    })
    this.delegateSweep = new DelegateSweepApi({
      transport: this.havenApi,
      delegateKey: config.delegateKey,
      chainRpcs: config.chainRpcs ?? {},
      getAgent: () => this.getAgent(),
      buildExplorerUrl: (chainId, hash) => buildExplorerUrl(chainId, hash),
    })
    this.x402Wallet = config.x402Wallet
    this.egressPolicy = config.merchantEgress
    this.merchantTransport = new McpMerchantTransport({ merchantTimeout: config.merchantTimeout, egress: config.merchantEgress })
    // #1756 moved the 90 s literal to `types.ts` so the delegate sweep shares
    // this number rather than choosing a fourth one. Same value, same default.
    this.confirmationTimeout = config.confirmationTimeout ?? DEFAULT_CONFIRMATION_TIMEOUT_MS
    this.pollingInterval = config.pollingInterval ?? DEFAULT_POLLING_INTERVAL
    this.chainRpcs = config.chainRpcs ?? {}
    if (this.delegateKey) {
      this.delegateAddress = addressFromKey(this.delegateKey)
    }
    // Constructed LAST: the funding leg pays into `delegateAddress`, which is
    // only derived on the line above.
    this.fundingLeg = new X402FundingLeg({
      delegateKey: this.delegateKey,
      delegateAddress: this.delegateAddress,
      x402Wallet: this.x402Wallet,
      chainRpcs: this.chainRpcs,
      post: (path, body) => this.post(path, body),
      signForData: (signData, fundingExpectation) => this.signForData(signData, undefined, fundingExpectation),
      assertSignableAuthorizationState: (label, raw) =>
        this.throwIfNonSignableAuthorizationState(label, raw),
      // #4722: only consulted when a merchant's 402 advertises
      // `haven-passport`; the read is bounded inside the funding leg.
      readAgentPassport: async () => {
        const passport = (await this.getAgent()).passport
        return passport ? { attestation_uid: passport.attestationUid, chain_id: passport.chainId } : null
      },
    })
    this.merchantCompletion = new MerchantCompletion({
      post: (path, body) => this.post(path, body),
      merchantTransport: this.merchantTransport,
      getPaymentStatus: (paymentId) => this.getPaymentStatus(paymentId),
      getAgent: () => this.getAgent(),
      delegateAddress: this.delegateAddress,
      x402Wallet: this.x402Wallet,
      // #3427: the buyer-side tax declaration is resolved (and signed) only
      // by the local, key-holding client. The resolver is bound ONLY when a
      // delegate key exists, so the hosted, keyless construction of this
      // class — `completeX402MerchantCall`'s `MerchantCompletion` — cannot
      // resolve a declaration at all, let alone sign one.
      ...(config.delegateKey
        ? {
            getTaxDeclarationHeader: (input) =>
              resolveTaxDeclarationHeader(
                { getAgent: () => this.getAgent(), get: (path) => this.get(path) },
                input,
              ),
            delegateKey: config.delegateKey,
          }
        : {}),
    })
    this.erc7710 = new X402Erc7710({
      delegateKey: this.delegateKey,
      post: (path, body) => this.post(path, body),
      signForData: (signData, settlementExpectation) =>
        this.signForData(signData, settlementExpectation),
      getAgent: () => this.getAgent(),
    })
  }

  /**
   * Run `fn` with extra Haven-API headers scoped to the async work it
   * performs. Used by the MCP server to tag every Haven API request that
   * a single tool dispatch makes with `X-Haven-MCP-Tool: <name>` so the
   * backend can write an audit-log row attributing the call.
   *
   * The headers are held in an `AsyncLocalStorage` so overlapping
   * dispatches do not leak headers into each other's requests. The store
   * inherits across `await` boundaries, so any Haven API call made while
   * `fn` is awaiting will pick up the right headers.
   *
   * Has no effect on outbound merchant requests (x402 / MPP) — those
   * never go through the internal `request<T>` path that reads the
   * context.
   */
  withRequestContext<T>(headers: Record<string, string>, fn: () => Promise<T>): Promise<T> {
    return this.havenApi.withRequestContext(headers, fn)
  }

  /**
   * The backend's newest `client_update` hint for this client (#3303): inside
   * a `withRequestContext` dispatch, the one that dispatch's own requests
   * received; outside one, the latest seen. Undefined when the client is
   * current or the backend predates #3303.
   */
  clientUpdate(): HavenClientUpdate | undefined {
    return this.havenApi.clientUpdate()
  }

  // ── High-Level API ───────────────────────────────────────────────

  /**
   * Send a payment in one call.
   *
   * Creates the intent, signs its `sign_data` (a delegation-rail intent's
   * EIP-712 typed data, after the #3271 UserOp binding check), submits the signature,
   * and polls until confirmed (or throws on failure/timeout).
   *
   * Requires `delegateKey` to be set in the client config.
   */
  async pay(request: PaymentRequest): Promise<PaymentResult> {
    if (!this.delegateKey) {
      throw new HavenSigningError(
        'Cannot use pay() without a delegateKey. Use createIntent() + submitSignature() for manual signing.',
      )
    }

    // Step 1: Create intent
    const intent = await this.createIntent(request)

    // Step 2: Sign — through signForData so every rail's typed-data checks
    // (including the #3271 UserOp binding check) run before signing, rather
    // than signing intent.signData.hash directly.
    const signature = await this.signForData(intent.signData)

    // Step 3: Submit
    await this.submitSignature(intent.paymentId, signature)

    // Step 4: Wait for confirmation
    return this.waitForConfirmation(intent.paymentId)
  }

  // ── Step-by-Step API ─────────────────────────────────────────────

  /**
   * Step 1: Create a payment intent.
   *
   * Returns the intent with the hash to sign.
   */
  async createIntent(request: PaymentRequest): Promise<PaymentIntent> {
    const raw = await this.post<RawCreateResponse>('/payments', {
      token: request.token,
      amount: request.amount,
      to: request.to,
      ...(request.idempotencyKey ? { idempotency_key: request.idempotencyKey } : {}),
      ...(request.taskBudgetId ? { task_budget_id: request.taskBudgetId } : {}),
      // #3330: `POST /payments` is snake_case — agent B pays through the
      // sub-budget A granted it; the backend refuses a body naming both ids.
      ...(request.subBudgetId ? { sub_budget_id: request.subBudgetId } : {}),
    })

    // Haven returns HTTP 202 with this status when the requested amount
    // exceeds the on-chain allowance. The payment is parked for the owner
    // to approve in the dashboard — there's nothing to sign yet, so the SDK
    // surfaces it as an explicit error rather than returning a malformed
    // intent with no signData.
    if (raw.status === 'pending_approval') {
      throwPaymentStateError('Payment', raw)
    }

    return {
      paymentId: raw.payment_id,
      status: 'pending_signature',
      expiresAt: raw.expires_at,
      signData: raw.sign_data,
      // #3531: advisory, history-only — copied through verbatim, absent
      // against an older backend that doesn't send it.
      ...(raw.recipient ? { recipient: raw.recipient } : {}),
    }
  }

  /**
   * #5207: the agent record, or `undefined` when the read failed.
   *
   * The chain decision treats "not read" and "read, but no numeric chain" (an
   * older backend) as the same unknown case, so a failed read here is not an
   * error to propagate — it is the input that makes the decision refuse rather
   * than guess.
   */
  private async readAgentForChain(): Promise<HavenAgent | undefined> {
    try {
      return await this.getAgent()
    } catch {
      return undefined
    }
  }

  /**
   * #5207: whether the chain decision can change the answer at all.
   *
   * A challenge whose payable entries are all on ONE chain is decided by
   * position exactly as it was before #5207 — no agent read, and the backend's
   * own 400 for a single-network challenge on the other chain still decides.
   * Only a challenge spanning more than one payable chain asks Haven which
   * chain this agent is on.
   *
   * Deliberately a synchronous predicate rather than an async "narrow it for
   * me" helper: the decision itself must never yield. `authorizeX402` does
   * await the agent read on a multi-chain challenge, but the cache lookup, the
   * in-flight lookup and the `inFlightX402` registration are one uninterrupted
   * run once that await returns — so two concurrent calls with one idempotency
   * key still join instead of both minting a funding leg.
   */
  private chainDecisionNeeded(paymentRequired: X402PaymentRequired): boolean {
    return x402PayableChainIds(paymentRequired.accepts).length > 1
  }

  /**
   * Keyless x402 construct.
   *
   * The non-custodial half of an x402 payment: posts the funding request to
   * `/x402` and returns the unsigned funding hash plus the data the caller
   * needs to build and sign the EIP-3009 merchant header itself. Crucially it
   * does **not** sign — neither the funding hash nor the merchant header — so
   * it works without a `delegateKey`. Both delegate signatures happen on the
   * machine that holds the key (the edge); the hosted MCP server relays only.
   *
   * Use this from the hosted, keyless server. The all-in-one `authorizeX402`
   * remains for local clients that hold the key.
   *
   * Throws (via the shared payment-state path) when the amount exceeds the
   * on-chain allowance — there is nothing to sign until the user approves.
   */
  async createX402Intent(
    paymentRequired: X402PaymentRequired,
    options: X402AuthorizationOptions = {},
  ): Promise<X402Intent> {
    // #5207: the challenge is narrowed to the agent's chain BEFORE anything is
    // selected or stored. The narrowed challenge is what `POST /x402` carries,
    // and Haven stores it for the signer to read back by `payment_id` — so a
    // signer that re-selects from it by position (including one installed
    // before #5205) lands on the same entry this method authorized. Narrowing
    // only the SELECTION would let the funding leg execute and then have that
    // signer build the header for the other chain's entry and refuse, which is
    // a stranded delegate balance.
    const multiChain = x402PayableChainIds(paymentRequired.accepts).length > 1
    const agent = multiChain ? await this.readAgentForChain() : undefined
    const challenge = multiChain ? challengeOnAgentChain(paymentRequired, agent) : paymentRequired
    const option = selectStandardPaymentOption(challenge.accepts)
    if (!option) {
      throw noCompatiblePaymentOptionError(challenge.accepts)
    }

    // The funding transfer tops up the agent's delegate EOA. With no local key
    // we resolve that address from the authenticated agent record rather than
    // deriving it from a private key. #1348: a caller that already fetched the
    // agent in this flow passes delegateAddress and skips the duplicate fetch.
    // #5207: a multi-chain challenge already read the agent above, so that read
    // is reused rather than repeated.
    const fundingTo = options.delegateAddress ?? (agent ?? (await this.getAgent())).delegateAddress
    if (!fundingTo) {
      throw HavenApiError.deterministic('Authenticated agent has no delegate address registered.', 502)
    }

    const idempotencyKey = options.idempotencyKey ?? buildX402IdempotencyKey(challenge, option)
    const raw = await this.post<RawX402AuthorizeResponse>('/x402', {
      url: paymentRequired.resource.url,
      payTo: fundingTo,
      merchantPayTo: option.payTo,
      // #1360: this path ALWAYS means the EIP-3009 funding leg (payTo is the
      // agent's own delegate EOA). Saying so explicitly turns a stale/rotated
      // delegate address into the backend's LOUD shape-mismatch 400 instead
      // of a silent reroute to the erc7710 settlement branch (the #1358
      // review's open-budget misroute). Legacy-rail backends ignore the field.
      settlementScheme: 'eip3009',
      amount: x402AuthorizationAmount(option),
      asset: option.asset,
      network: option.network,
      description: paymentRequired.resource.description,
      idempotencyKey,
      // #1307: persisted so the settle leg can rehydrate it by payment_id.
      ...(options.mcpCallContext ? { mcpCallContext: options.mcpCallContext } : {}),
      // #1355: persisted so the SIGN leg can rehydrate it by payment_id — the
      // local signer's context fetch then carries the 402 PaymentRequired and
      // the agent passes only payment_id. Bounded: the backend rejects >64KB,
      // so an oversized blob is omitted here (signer falls back to the
      // caller-supplied copy) rather than failing the intent.
      // #5207: the NARROWED challenge is what is stored, so the signer's
      // positional re-selection lands on the agent-chain entry.
      ...(new TextEncoder().encode(JSON.stringify(challenge)).length <= 65536
        ? { paymentRequired: challenge }
        : {}),
      // #3329: `/x402` bodies are camelCase (`X402AuthorizeRequest`), unlike
      // `POST /payments`'s snake_case `task_budget_id` above — the two
      // surfaces use different conventions, so this key is NOT `task_budget_id`.
      ...(options.taskBudgetId ? { taskBudgetId: options.taskBudgetId } : {}),
      // #3330: same camelCase channel one level deeper (`X402AuthorizeRequest`);
      // mutually exclusive with `taskBudgetId` server-side.
      ...(options.subBudgetId ? { subBudgetId: options.subBudgetId } : {}),
    })

    // Anything other than a signable funding intent (pending_approval,
    // expired, already-executed, error) is surfaced through the shared path.
    if (raw.status !== 'pending_signature') {
      throwPaymentStateError('x402 payment', raw)
    }
    if (!raw.sign_data?.hash) {
      throw HavenApiError.deterministic('No sign_hash returned from x402/authorize', 500, raw)
    }
    // #946/#1138: a delegation-rail funding intent signs the ACCOUNT's EIP-712
    // typed data, not the bare hash. This path is keyless by construction, so
    // it does not sign either one — it passes the payload through to whoever
    // holds the key (the local signer the connector installs). What it MUST
    // refuse is a scheme it cannot describe faithfully: handing a caller a
    // `hash` for a typed-data intent invites a raw ECDSA signature the account
    // rejects at the bundler, after the intent is claimed.
    if (raw.sign_data.signature_scheme !== undefined && !raw.sign_data.typed_data) {
      throw new HavenSigningError(
        `This account's x402 funding intent declares signature scheme ` +
          `'${raw.sign_data.signature_scheme}' but carried no typed_data to sign. ` +
          'Refusing to fall back to the bare hash — the account would reject that signature ' +
          'on-chain. This is a backend contract violation; report it rather than working around it.',
      )
    }
    if (!raw.x402_expected_auth) {
      throw HavenApiError.deterministic('No x402 expected-context binding returned from x402/authorize', 500, raw)
    }

    return {
      paymentId: raw.payment_id,
      idempotencyKey,
      status: 'pending_signature',
      expiresAt: raw.expires_at,
      signData: raw.sign_data,
      accepted: option,
      resourceUrl: paymentRequired.resource.url,
      merchantTo: raw.merchant_to ?? option.payTo,
      amountAtomic: x402AuthorizationAmount(option),
      asset: option.asset,
      network: option.network,
      expectedAuth: raw.x402_expected_auth,
      payerDelegate: (raw as { payer_delegate?: string }).payer_delegate,
      payerAgentId: (raw as { payer_agent_id?: string }).payer_agent_id,
      // #1138: the digest the delegation-rail expected context commits to.
      // Re-derived locally, exactly like every other context field the edge
      // signer is handed (amount, merchantTo, …) — none of them are trusted
      // because they arrived, they are trusted because the reconstructed
      // message has to match Haven's signature over it. A typed_data altered in
      // transit therefore fails message equality and is refused, and the signer
      // re-derives this digest a second time from the payload it actually signs.
      expectedTypedDataHash: x402TypedDataDigest(raw.sign_data.typed_data),
      fundingTo,
    }
  }

  /**
   * Step 2: Sign a hash with the delegate key.
   *
   * Returns the 65-byte signature (0x-prefixed).
   * Requires `delegateKey` to be set in the client config.
   */
  sign(hash: string): string {
    if (!this.delegateKey) {
      throw new HavenSigningError(
        'Cannot sign without a delegateKey. Pass the private key in HavenClient config, or sign externally.',
      )
    }

    const signature = signHash(this.delegateKey, hash)

    // Verify the signature locally before submitting
    if (!verifySignature(hash, signature, this.delegateAddress!)) {
      throw new HavenSigningError(
        'Local signature verification failed — recovered address does not match delegate key.',
      )
    }

    return signature
  }

  /**
   * Sign a payment's `sign_data` with the correct scheme for its rail.
   *
   * Dispatching on the server-provided scheme means a caller never has to
   * know which rail an account is on; an unknown scheme — or an absent one,
   * since the legacy AllowanceModule rail retired (#2850) — is a hard error,
   * never a guessed signature. The session rail's 'eip191_userop' is retired
   * (#834) — the backend refuses those intents with HTTP 410 before any
   * sign_data reaches a client, so encountering it here is a hard error too.
   */
  private async signForData(
    signData: {
      hash: string
      signature_scheme?: string
      typed_data?: unknown
    },
    settlementExpectation?: SettlementChildExpectation,
    fundingExpectation?: FundingLegExpectation,
  ): Promise<string> {
    if (!this.delegateKey) {
      throw new HavenSigningError(
        'Cannot sign without a delegateKey. Pass the private key in HavenClient config, or sign externally.',
      )
    }
    const scheme = signData.signature_scheme
    if (scheme === 'eip191_userop') {
      throw new HavenSigningError(
        "The session rail is retired — 'eip191_userop' intents can no longer be signed. Re-onboard the account on the delegation rail.",
      )
    }
    if (scheme === 'eip712_userop') {
      if (!signData.typed_data) {
        throw new HavenSigningError(
          'sign_data.signature_scheme is eip712_userop but typed_data is missing — refusing to sign the bare hash (the account would reject it).',
        )
      }
      // #3271: refuse before signing unless the typed data recomputes to
      // exactly signData.hash, in the HybridDeleGator domain of its own
      // sender, against the v0.7 EntryPoint — a corrupted typed-data payload
      // used to produce a valid-looking signature over the wrong digest.
      assertUserOpTypedDataBinding(signData.typed_data, signData.hash)
      // #3283 (epic #3284): the binding proves the typed data and hash agree,
      // but the Haven API response supplies both. Sign only the shapes a
      // direct payment or funding leg is — this key's own account redeeming
      // its budget delegation directly, or a self-delegated task-budget
      // child redeemed under it — through the DelegationManager, so a
      // compromised API cannot get a self-call or an empty-context
      // redemption (account capture) signed. Same check as `haven_sign`.
      assertBoundDirectPaymentUserOp(
        signData.typed_data as Record<string, unknown>,
        this.delegateAddress!,
      )
      // #3375 (epic #3284): an x402 funding leg is also pinned to WHERE it
      // pays — the quoted amount of the quoted token into this key's own
      // delegate EOA, the signer's #3281 check. The address is local and the
      // asset/amount come from the 402 option, so a compromised Haven cannot
      // redirect the leg. `pay()` passes no expectation: a direct payment's
      // recipient is the caller's intent, bounded by the budget's caveats.
      if (fundingExpectation) {
        assertFundingLegPaysDelegate(signData.typed_data as Record<string, unknown>, {
          delegateAddress: this.delegateAddress!,
          asset: fundingExpectation.asset,
          amount: fundingExpectation.amount,
        })
      }
      return signUserOpTypedDataForDelegation(this.delegateKey, signData.typed_data as never)
    }
    if (scheme === 'eip712_delegation') {
      // The erc7710 x402 settlement child (#1452, epic #1450). Same guard as
      // eip712_userop above, and for a sharper reason: this signature lets a
      // facilitator pull the exact amount from the treasury. Falling back to
      // the bare hash would produce a signature the DelegationManager rejects
      // at redemption — a failure that surfaces on-chain, after the agent has
      // already told the merchant it paid.
      if (!signData.typed_data) {
        throw new HavenSigningError(
          'sign_data.signature_scheme is eip712_delegation but typed_data is missing — refusing to sign the bare hash (the settlement would be rejected on redemption).',
        )
      }
      // #3283: this signature lets a facilitator pull from the treasury, so
      // verify the child means what the MERCHANT'S 402 asked for — payee,
      // amount, token, chain, facilitators, a bounded expiry — and that it is
      // a re-delegation of this agent's own budget (delegator = this key's
      // account, never a ROOT grant). Without an expectation there is nothing
      // Haven did not also write to verify it against, so refuse.
      if (!settlementExpectation) {
        throw new HavenTypedDataRefusedError(
          'Refusing to sign an x402 settlement child without an independent expectation of what ' +
            "it must pay (the merchant's 402). Pay erc7710 merchants through " +
            'settleX402Erc7710(), which supplies it.',
        )
      }
      assertOwnSettlementChild(signData.typed_data, settlementExpectation, this.delegateAddress!)
      return signSettlementDelegationTypedData(this.delegateKey, signData.typed_data as never)
    }
    if (scheme === undefined) {
      // The legacy AllowanceModule rail signed the bare hash when no scheme
      // was present. Every live sign_data emitter sets `signature_scheme` and
      // the backend spec makes it required, so absence is a malformed payload:
      // refuse it loudly rather than silently signing on a guessed scheme
      // (#2850, epic #1440). signHash itself stays live for the EIP-3009 leg.
      throw new HavenSigningError(
        'sign_data.signature_scheme is required — the legacy AllowanceModule rail that signed the bare hash is retired (#2850). Refusing to guess a signing scheme.',
      )
    }
    throw new HavenSigningError(
      `Unknown sign_data.signature_scheme '${scheme}' — refusing to guess a signing scheme. Update @haven_ai/sdk.`,
    )
  }

  /**
   * Step 3: Submit a signature to execute the payment.
   *
   * The signature can come from `client.sign()` or from external signing.
   */
  async submitSignature(
    paymentId: string,
    signature: string,
  ): Promise<{ status: string; txHash?: string }> {
    const raw = await this.post<RawSignResponse>(
      `/payments/${paymentId}/sign`,
      { signature },
    )

    return {
      status: raw.status,
      txHash: raw.tx_hash,
    }
  }

  /**
   * Get the current status of a payment.
   */
  async getPayment(paymentId: string): Promise<PaymentResult> {
    const raw = await this.get<RawStatusResponse>(`/payments/${paymentId}`)
    return mapPaymentResult(raw, buildExplorerUrl)
  }

  /**
   * Get agent-actionable status for a payment intent or approval request.
   *
   * Use this for IDs returned by agent tools and machine-payment/x402 flows.
   * `getPayment()` remains available for payment-intent-only integrations.
   */
  async getPaymentStatus(paymentId: string): Promise<PaymentStatusResult> {
    const raw = await this.get<RawPaymentStatusResult>(`/machine-payments/${paymentId}/status`)
    return mapPaymentStatusResult(raw)
  }

  /**
   * Get the agent identity tied to this API key.
   */
  async getAgent(): Promise<HavenAgent> {
    return this.accountReads.getAgent()
  }

  /**
   * One-shot "am I ready?" bootstrap: identity + live spend authority + a
   * readiness signal, in a single call. Folds {@link getAgent} and
   * {@link getAllowances} together and derives a {@link HavenAgentReadiness}
   * so an agent can answer "who am I and can I pay right now" at session start
   * without two round trips and manual assembly.
   */
  async getAgentSummary(): Promise<HavenAgentSummary> {
    return this.accountReads.getAgentSummary()
  }

  /**
   * Sweep stranded USDC and ETH from the delegate EOA back to the agent's Haven account.
   *
   * The delegate key held by this client signs and submits the transfer transactions
   * directly — Haven's backend never handles the key or constructs signed txs
   * (CASP/MiCA Red Line #2). Funds always go to the Haven account linked to this agent
   * (`accountAddress` from `getAgent()`).
   *
   * Requires `chainRpcs` to be set for the agent's chain in `HavenClientConfig`.
   */
  async sweepDelegate(): Promise<SweepResult> {
    return this.delegateSweep.sweepDelegate()
  }

  /**
   * Hosted (keyless) split-signer sweep — step 1 of 2.
   *
   * Asks the backend to build a gasless EIP-3009 sweep authorization for the
   * delegate's stranded USDC. Returns `nothing_stranded` when the delegate is
   * empty, otherwise an `authorization` + Haven `expected_auth` to hand to the
   * edge signer's `haven_sign_sweep_delegate`. No key is required on this client.
   */
  async prepareSweep(): Promise<SweepPrepareResponse> {
    return this.delegateSweep.prepareSweep()
  }

  /**
   * Hosted (keyless) split-signer sweep — step 2 of 2.
   *
   * Relays the delegate-signed authorization. The Haven relayer submits the
   * on-chain `transferWithAuthorization` and pays gas; this client never holds
   * the key.
   */
  async submitSweep(
    authorization: SweepAuthorization,
    signature: string,
  ): Promise<SweepSubmitResponse> {
    return this.delegateSweep.submitSweep(authorization, signature)
  }

  /**
   * Get configured and on-chain allowances for the authenticated agent.
   */
  async getAllowances(): Promise<HavenAllowanceSummary> {
    return this.accountReads.getAllowances()
  }

  /**
   * #3126 — is the checked amount of the token actually HELD on the
   * agent's own account?
   *
   * This is the companion to {@link getAllowances}, not a variant of it:
   * allowances answer what the agent is PERMITTED to spend this period;
   * this answers whether the account HOLDS funds behind that permission,
   * as a sufficiency signal — `covered: true | false | null` — never as a
   * balance. `covered: null` means the chain read failed: treat it as
   * unverifiable, not as absence (`coverageError` says why). The account's
   * balance itself is deliberately not returned.
   */
  async checkFunds(input: { token: string; amountAtomic: string }): Promise<HavenBalanceCoverage> {
    return this.accountReads.checkFunds(input)
  }

  /**
   * `POST /machine-payments/budget-precheck` (#3054): ask Haven to decide —
   * server-side — whether `amountAtomic` of `token` fits the agent's
   * remaining delegation budget, the same compare the guided prepare used to
   * run locally over its allowances read.
   *
   * On insufficiency Haven refuses (403, `delegation_budget_exceeded`) and
   * the refusal reaches the `payment_refusals` ledger with
   * `source: 'hosted_prepare'` — the point of the endpoint. This method
   * surfaces that decision as a thrown {@link HavenApiError}; it does NOT
   * swallow it, because swallowing would turn a decided refusal into the
   * degrade-to-warning path and the ledger row would still land while the
   * purchase proceeded.
   *
   * #4458: an agent whose only budget for the token has ENDED is refused the
   * same way with `error_code: 'delegation_expired'` and `budget_ended_at`
   * (ISO 8601) — also thrown, also recorded (`source: 'hosted_prepare'`).
   * The remedy differs: the owner sets a NEW budget, waiting for a period to
   * reset cannot help.
   *
   * #3518: without `merchantTo`, an agent whose budgets for the token are all
   * merchant-locked gets 409 `budget_requires_recipient` (thrown, nothing
   * recorded) naming the pins in `budget_recipient_addresses` — repeat the
   * check with `merchantTo`.
   *
   * camelCase body like the route family; the response mirrors the wire
   * (`sufficient`, `remaining_atomic`). `resourceUrl` is the merchant
   * resource being bought — the ledger dedupe window's discriminating
   * column — never this request's own URL.
   */
  async precheckBudget(input: {
    chainId?: number
    token: string
    amountAtomic: string
    merchantTo?: string
    resourceUrl?: string
    /**
     * #3492/#3527: the x402 idempotency key of the quote this pre-check
     * describes. When it resolves to an already-settled erc7710 OR eip3009
     * replay of the SAME quote, the response answers sufficient (with
     * `replay: true`) instead of comparing against the now-lower remaining
     * budget — see `BudgetPrecheckRequest.idempotencyKey` in the OpenAPI
     * spec. Omitted: unchanged behavior.
     */
    idempotencyKey?: string
    /**
     * #3967: false answers the SAME decision WITHOUT writing a
     * `payment_refusals` row (`source: 'hosted_prepare'`). The quote surfaces
     * use this — a quote is not a payment attempt, and a later prepare
     * records its own refusal if the agent goes ahead anyway. Default true:
     * the catalog prepare call sites are unchanged.
     */
    recordRefusal?: boolean
  }): Promise<BudgetPrecheckResult> {
    return this.post<BudgetPrecheckResult>('/machine-payments/budget-precheck', {
      chainId: input.chainId,
      token: input.token,
      amountAtomic: input.amountAtomic,
      ...(input.merchantTo !== undefined ? { merchantTo: input.merchantTo } : {}),
      ...(input.resourceUrl !== undefined ? { resourceUrl: input.resourceUrl } : {}),
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.recordRefusal !== undefined ? { recordRefusal: input.recordRefusal } : {}),
    })
  }

  /**
   * Post-purchase allowance/budget summary for a settled payment (#1310).
   *
   * Reuses the EXACT rail-aware read path {@link getAllowances} uses —
   * `GET /machine-payments/allowances`, with delegation-rail values coming
   * from the #1090 `deriveDelegationBudgets`-backed enforcer read, never
   * `agent_allowances` — so this can never disagree with
   * {@link getAllowances} for the same fixture. (#1306's catalog-purchase
   * preflight read the same path until #3054; it now calls
   * `POST /machine-payments/budget-precheck` instead.) The settled token is
   * resolved from {@link getPaymentStatus} so callers pass only
   * `paymentId`, never a second haven_get_agent-style round trip.
   *
   * NEVER throws: any failed read (status lookup, agent lookup, or the
   * allowance/budget lookup itself) degrades to `{ allowance: null,
   * warnings: [ALLOWANCE_CHECK_UNAVAILABLE] }` rather than converting a
   * successful settlement into a failure — the on-chain policy remains the
   * actual spend gate regardless of whether this report can be produced.
   *
   * Freshness caveat (#1319): the delegation rail's on-chain enforcer read
   * can silently fall back to the optimistic full period budget without
   * throwing when the RPC read itself fails (#1145's fund-safe design,
   * unchanged here). {@link getAllowances}'s `onchain.remainingIsFromChain`
   * now carries that provenance on the wire, and the #1306 catalog-purchase
   * preflight (`haven_prepare_catalog_purchase`) surfaces it as a warning —
   * this summary does not (yet). `remaining_atomic` here reflects the last
   * successful chain read, not a guaranteed-live one, and callers should not
   * phrase it as guaranteed-fresh.
   */
  async getPostPurchaseAllowanceSummary(
    paymentId: string,
  ): Promise<{
    allowance: PostPurchaseAllowanceSummary | null
    warnings: AgentPaymentWarning[]
    payment: PaymentStatusResult | null
  }> {
    return this.accountReads.getPostPurchaseAllowanceSummary(paymentId)
  }

  /**
   * `haven_get_payment_status` convenience: fetch status and, for a
   * genuinely SETTLED x402 payment, attach the same post-purchase
   * allowance/budget summary a settle response carries.
   *
   * #1310/#1311 parity: this is the ONE home for logic that was duplicated
   * verbatim in the hosted and local `haven_get_payment_status` handlers —
   * `packages/mcp-server/src/tools/state-direct-recovery.ts` since #2809 (it
   * was `packages/mcp-server/src/tools.ts` when this was written) and
   * `packages/mcp/src/tools.ts` — extracted
   * here because both packages already depend on `@haven_ai/sdk` and call
   * methods on a `HavenClient` instance, so this needed no new dependency
   * edge. `funded_but_unsettled` is deliberately excluded: that phase means
   * the merchant did NOT accept the retry. Every other phase/rail returns
   * the status untouched.
   */
  async getPaymentStatusWithPostPurchaseAllowance(paymentId: string): Promise<
    PaymentStatusResult & {
      allowance?: PostPurchaseAllowanceSummary | null
      warnings?: AgentPaymentWarning[]
    }
  > {
    const status = await this.getPaymentStatus(paymentId)
    if (status.rail === AgentPaymentRail.X402 && status.phase === AgentPaymentPhase.PaymentConfirmed) {
      const { allowance, warnings } = await this.getPostPurchaseAllowanceSummary(paymentId)
      return { ...status, allowance, ...(warnings.length > 0 ? { warnings } : {}) }
    }
    return status
  }

  /**
   * Discover payable services from Haven's merchant catalog (epic #1717).
   *
   * Read-only: returns catalog entries (price, rail, protocol) so an agent
   * can choose a service and pay it with the regular payment tools in the
   * same session. Never creates payments or signatures.
   */
  async discoverTools(
    options: {
      category?: string
      search?: string
      rail?: 'x402' | 'mpp'
      /**
       * `'verified'` (epic #1717, #2978) returns entries whose endpoint Haven
       * watched answer a live quote — `verifiedPayable === true` — from
       * EITHER source: an operator-curated row that keeps passing its
       * periodic 402 probe, or a self-submitted row that also passed
       * domain-ownership proof. It is not a provenance filter; `'operator'`
       * still filters on provenance (`source === 'operator'`) regardless of
       * badge state — so it excludes self-submitted and Bazaar-discovered
       * rows (#4245) — and `'any'` (the default) returns the merged listing.
       */
      verified?: 'any' | 'verified' | 'operator'
    } = {},
  ): Promise<HavenCatalogEntry[]> {
    const params = new URLSearchParams()
    if (options.category) params.set('category', options.category)
    if (options.search !== undefined) params.set('search', options.search)
    if (options.rail) params.set('rail', options.rail)
    const query = params.size > 0 ? `?${params.toString()}` : ''
    const raw = await this.get<{ entries: RawCatalogEntry[] }>(`/catalog${query}`)
    let entries = raw.entries.map(mapCatalogEntry)
    if (options.verified === 'verified') entries = entries.filter((e) => e.verifiedPayable === true)
    if (options.verified === 'operator') entries = entries.filter((e) => e.source === 'operator')
    return entries
  }

  /**
   * Submit a merchant's payable (x402/MCP) endpoint to the Verified Payable
   * Directory (epic #1717, #1716). Queue-only: writes a submission row and
   * returns the id + verify_token. The request path makes no outbound
   * request; domain-ownership proof and the read-only quote probe run later
   * on the leader-locked monitor. Ownership proof is ALWAYS required before
   * any listing — this method cannot skip it. `website` is a honeypot field
   * that bots fill; leave it unset.
   */
  async submitCatalogEntry(
    resourceUrl: string,
    options: { website?: string } = {},
  ): Promise<HavenCatalogSubmission> {
    const accepted = await this.post<CatalogSubmissionAccepted>('/catalog/submit', {
      resource_url: resourceUrl,
      ...(options.website ? { website: options.website } : {}),
    })
    return {
      id: accepted.id,
      verifyToken: accepted.verify_token,
      status: accepted.status,
    }
  }

  /**
   * Fetch one submission's coarse status by id (epic #1717, #1716). Public
   * and read-only. While the submission can still prove ownership the
   * response carries the exact well-known / DNS-TXT `instructions`; the
   * verify token is never returned here.
   */
  async getCatalogSubmissionStatus(
    id: string,
  ): Promise<{
    id: string
    status: 'submitted' | 'ownership_verified' | 'verified_payable' | 'failed' | 'delisted'
    instructions?: {
      expires_at: string
      well_known: { url: string; content: string; instruction: string }
      dns_txt: { name: string; value: string; instruction: string }
    } | null
  }> {
    return this.get(`/catalog/submit/${encodeURIComponent(id)}`)
  }

  /**
   * Fetch one catalog entry by id (#1306).
   *
   * Chain-scoped for free by the backend's SQL when the client is
   * agent-authenticated (#1299): an unknown id and an id listed for a
   * DIFFERENT chain than this agent's both 404 identically — this method does
   * not (and must not) re-filter by chain in JS. Read-only, like
   * {@link discoverTools}.
   */
  async getCatalogEntry(id: string): Promise<HavenCatalogEntry> {
    const raw = await this.get<RawCatalogEntry>(`/catalog/${encodeURIComponent(id)}`)
    return mapCatalogEntry(raw)
  }

  /**
   * List recent machine-payment receipts/evidence for bookkeeping.
   */
  async listReceipts(options: { limit?: number } = {}): Promise<HavenPaymentReceipt[]> {
    return this.accountReads.listReceipts(options)
  }

  /**
   * One page of receipts with `total`, `hasMore` and `nextCursor` (#3128).
   * `compact: true` (#3423) drops each row's
   * `challengePayload`, `selectedPayment` and `protocolReceiptPayload`; the
   * default shape is unchanged.
   */
  async listReceiptsPage(
    options: { limit?: number; cursor?: string; compact?: boolean } = {},
  ): Promise<HavenPaymentReceiptsPage> {
    return this.accountReads.listReceiptsPage(options)
  }

  /**
   * Fetch the verifiable receipt bundle for a settled payment and verify it
   * locally. The server's own verification is ignored — the receipt is verified
   * here (independently of Haven) by recovering the signer from the
   * authorisation, so the result is trustworthy even if the backend lied.
   * The returned `{ receipt, verification }` object is the same shape the
   * `GET /payments/{id}/receipt` endpoint returns, and `verifyPaymentReceipt`
   * (#3723) accepts either layer: pass this whole object or `.receipt` alone.
   */
  async getReceipt(
    paymentId: string,
  ): Promise<{ receipt: PaymentReceipt; verification: ReceiptVerification }> {
    return this.accountReads.getReceipt(paymentId)
  }

  // ── Task Budgets (#3329) ────────────────────────────────────────────

  /**
   * Open a task budget: a self-delegated, time-boxed slice of the agent's own
   * budget delegation. Returns the pending row plus the child delegation's
   * `sign_data` — sign it (via `signForData` / `haven_sign` with
   * `task_budget_id`) and pass the signature to `submitTaskBudget` to make it
   * OPEN. Nothing is on-chain until then.
   */
  async openTaskBudget(request: {
    tokenAddress?: string
    maxAmountAtomic: string
    ttlSeconds: number
    recipientAddress?: string
    label?: string
  }): Promise<OpenTaskBudgetResult> {
    const raw = await this.post<RawOpenTaskBudgetResponse>('/task-budgets', {
      ...(request.tokenAddress ? { token_address: request.tokenAddress } : {}),
      max_amount_atomic: request.maxAmountAtomic,
      ttl_seconds: request.ttlSeconds,
      ...(request.recipientAddress ? { recipient_address: request.recipientAddress } : {}),
      ...(request.label ? { label: request.label } : {}),
    })
    return {
      taskBudget: mapTaskBudget(raw.task_budget),
      signData: raw.sign_data,
      nextAction: raw.next_action,
      instructions: raw.instructions,
    }
  }

  /** Read one task budget by id. */
  async getTaskBudget(id: string): Promise<HavenTaskBudget> {
    const raw = await this.get<{ task_budget: RawTaskBudget }>(`/task-budgets/${encodeURIComponent(id)}`)
    return mapTaskBudget(raw.task_budget)
  }

  /** List this agent's task budgets — `status: 'open'` (default; unexpired only) or `'all'`. */
  async listTaskBudgets(options: { status?: 'open' | 'all' } = {}): Promise<HavenTaskBudget[]> {
    const query = options.status ? `?status=${encodeURIComponent(options.status)}` : ''
    const raw = await this.get<{ task_budgets: RawTaskBudget[] }>(`/task-budgets${query}`)
    return raw.task_budgets.map(mapTaskBudget)
  }

  /**
   * The exact signing payload for a pending (purpose `open`) or closing
   * (purpose `close`) task budget — the `task_budget_id` counterpart of
   * `getResumeState` / the payment sign-context reads. `haven_sign` with
   * `task_budget_id` fetches this itself; call it directly only for manual
   * signing.
   */
  async getTaskBudgetSignContext(id: string): Promise<TaskBudgetSignContext> {
    const raw = await this.get<RawTaskBudgetSignContext>(`/task-budgets/${encodeURIComponent(id)}/sign-context`)
    if (raw.purpose === 'close') {
      return {
        taskBudgetId: raw.task_budget_id,
        purpose: 'close',
        taskSignContextVersion: raw.task_sign_context_version,
        typedData: raw.typed_data,
        userOperation: raw.user_operation as Record<string, unknown>,
        userOpHash: raw.user_op_hash as string,
        expected: raw.expected as TaskBudgetCloseSignContext['expected'],
      }
    }
    return {
      taskBudgetId: raw.task_budget_id,
      purpose: 'open',
      taskSignContextVersion: raw.task_sign_context_version,
      typedData: raw.typed_data,
      expected: raw.expected as TaskBudgetOpenSignContext['expected'],
    }
  }

  /** Submit a signature for a pending (open) or closing task budget. */
  async submitTaskBudget(id: string, signature: string): Promise<SubmitTaskBudgetResult> {
    const raw = await this.post<RawSubmitTaskBudgetResponse>(
      `/task-budgets/${encodeURIComponent(id)}/submit`,
      { signature },
    )
    return {
      taskBudget: mapTaskBudget(raw.task_budget),
      status: raw.status,
      ...(raw.close_tx_hash ? { closeTxHash: raw.close_tx_hash } : {}),
    }
  }

  /**
   * Close a task budget early. A `pending` or already-expired `open` budget
   * closes immediately (nothing was ever signed or is on-chain). A live
   * `open` budget returns `sign_data` for an on-chain `disableDelegation`
   * UserOp — sign it (`haven_sign` with `task_budget_id`) and call
   * `submitTaskBudget`.
   */
  async closeTaskBudget(id: string): Promise<CloseTaskBudgetResult> {
    const raw = await this.post<RawCloseTaskBudgetResponse>(`/task-budgets/${encodeURIComponent(id)}/close`, {})
    return {
      taskBudget: mapTaskBudget(raw.task_budget),
      status: raw.status,
      ...(raw.sign_data ? { signData: raw.sign_data } : {}),
      ...(raw.next_action ? { nextAction: raw.next_action } : {}),
    }
  }

  // ── Sub-budgets (#3330, agent-completes since #3506) ─────────────────

  /**
   * Submit the DELEGATING agent's signature for a sub-budget row: opens a
   * `pending` row (the signature is over the child delegation the backend
   * built — sign it with `haven_sign` and `sub_budget_id`) or relays the
   * signed close of a `closing` row. The owner issues a sub-budget; this is
   * how the agent completes it — no owner relay is needed. Returns
   * `status: 'open'` or `'closed'`.
   */
  async submitSubBudget(id: string, signature: string): Promise<SubmitSubBudgetResult> {
    const raw = await this.post<RawSubmitSubBudgetResponse>(
      `/sub-budgets/${encodeURIComponent(id)}/submit`,
      { signature },
    )
    return {
      subBudget: mapSubBudget(raw.sub_budget),
      status: raw.status,
      ...(raw.close_tx_hash ? { closeTxHash: raw.close_tx_hash } : {}),
    }
  }

  /**
   * The sub-budget rows THIS agent must still sign as the delegating agent
   * (pending an open signature, or closing a close signature) — the same
   * list `getAgentSummary().pendingSubBudgetSignatures` carries, but a
   * transport failure throws instead of reading as an empty list.
   */
  async listPendingSubBudgetSignatures(): Promise<HavenPendingSubBudgetSignature[]> {
    return this.accountReads.listPendingSubBudgetSignatures()
  }

  /**
   * Close a sub-budget row (delegating agent only). A `pending` row, or an
   * `open` one already expired, closes immediately; otherwise (a live child, or
   * any `closing` row — its disable is still owed, #3923) it returns `signData`
   * for the on-chain revocation — sign it (`haven_sign` with `sub_budget_id`) and call
   * `submitSubBudget`.
   */
  async closeSubBudget(id: string): Promise<CloseSubBudgetResult> {
    const raw = await this.post<RawCloseSubBudgetResponse>(`/sub-budgets/${encodeURIComponent(id)}/close`, {})
    return {
      subBudget: mapSubBudget(raw.sub_budget),
      ...(raw.status ? { status: raw.status } : {}),
      ...(raw.sign_data ? { signData: raw.sign_data } : {}),
      ...(raw.next_action ? { nextAction: raw.next_action } : {}),
    }
  }

  /**
   * Rehydrate the x402 resume-state bundle for a payment id (#1328: the MPP
   * resume-state variant retired along with the rest of the mpp_demo surface).
   *
   * The server returns stored protocol context only. The client still signs the
   * merchant proof locally when resumeX402Payment() runs.
   */
  async getResumeState(paymentId: string): Promise<PaymentResumeState> {
    return this.get<PaymentResumeState>(`/payments/${paymentId}/resume_state`)
  }

  /**
   * Poll until a payment reaches a terminal status (confirmed, failed, expired).
   */
  async waitForConfirmation(paymentId: string): Promise<PaymentResult> {
    const deadline = Date.now() + this.confirmationTimeout

    while (Date.now() < deadline) {
      const result = await this.getPayment(paymentId)

      if (result.status === 'confirmed' || result.status === 'failed' || result.status === 'expired') {
        return result
      }

      await sleep(this.pollingInterval)
    }

    throw new HavenTimeoutError(paymentId)
  }

  // ── x402 Protocol Support ────────────────────────────────────────

  /**
   * Authorize an x402 payment.
   *
   * Takes the parsed PaymentRequired from a 402 response, selects a compatible
   * option, funds the delegate wallet through Haven, and returns the standard
   * x402 header that the merchant can verify and settle.
   *
   * Requires `delegateKey` to be set in the client config.
   */
  async authorizeX402(
    paymentRequired: X402PaymentRequired,
    options: X402AuthorizationOptions = {},
  ): Promise<X402Receipt> {
    if (!this.delegateKey) {
      throw new HavenSigningError(
        'delegateKey is required for x402 payments. Pass it in the HavenClient config.',
      )
    }
    if (!this.delegateAddress) {
      throw new HavenSigningError('delegateAddress could not be derived from delegateKey.')
    }

    // 1. Select best payment option
    // #5207: among the options on the AGENT'S chain. A single-network
    // challenge makes no agent read and is selected exactly as before.
    const challenge = this.chainDecisionNeeded(paymentRequired)
      ? challengeOnAgentChain(paymentRequired, await this.readAgentForChain())
      : paymentRequired
    const option = selectStandardPaymentOption(challenge.accepts)
    if (!option) {
      throw noCompatiblePaymentOptionError(challenge.accepts)
    }

    const idempotencyKey = options.idempotencyKey ?? buildX402IdempotencyKey(challenge, option)
    // #3392: the cache and the in-flight map record the authorizing budget
    // id(s) each entry was created under — `taskBudgetId` since #3329, and
    // since #3330 `subBudgetId` (agent B's grant); a call naming a different
    // combination throws the typed error BEFORE any network call instead of
    // returning (or joining) a receipt paid under another budget.
    // Absent-vs-absent hits as before.
    const cached = this.fundingLeg.cachedReceipt(idempotencyKey, options.taskBudgetId, options.subBudgetId)
    if (cached) return cached

    const inFlight = this.inFlightX402.get(idempotencyKey)
    if (inFlight) {
      if (
        !sameX402TaskBudget(this.inFlightX402TaskBudget.get(idempotencyKey), options.taskBudgetId) ||
        !sameX402TaskBudget(this.inFlightX402SubBudget.get(idempotencyKey), options.subBudgetId)
      ) {
        throw new X402TaskBudgetMismatchError(
          `The x402 idempotency key '${idempotencyKey}' has an in-flight payment created under a ` +
            `different authorizing budget (task '${this.inFlightX402TaskBudget.get(idempotencyKey) ?? 'none'}' vs ` +
            `'${options.taskBudgetId ?? 'none'}', sub '${this.inFlightX402SubBudget.get(idempotencyKey) ?? 'none'}' vs ` +
            `'${options.subBudgetId ?? 'none'}'). Pass a new idempotencyKey to pay under this budget.`,
          idempotencyKey,
          this.inFlightX402TaskBudget.get(idempotencyKey),
          options.taskBudgetId,
        )
      }
      return inFlight
    }

    const promise = this.fundingLeg.authorize(
      challenge,
      option,
      idempotencyKey,
      options.taskBudgetId,
      options.subBudgetId,
    )
    this.inFlightX402.set(idempotencyKey, promise)
    this.inFlightX402TaskBudget.set(idempotencyKey, options.taskBudgetId)
    this.inFlightX402SubBudget.set(idempotencyKey, options.subBudgetId)

    try {
      return await promise
    } catch (err) {
      attachResumeState(err, {
        rail: 'x402',
        // #5207: the resume state describes the challenge that was actually
        // authorized — the narrowed one — so a later resume re-selects the
        // same entry.
        paymentRequired: challenge,
        accepted: option,
        idempotencyKey,
      })
      throw err
    } finally {
      this.inFlightX402.delete(idempotencyKey)
      this.inFlightX402TaskBudget.delete(idempotencyKey)
      this.inFlightX402SubBudget.delete(idempotencyKey)
    }
  }

  /**
   * Probe a paid endpoint and return its x402 quote without creating a Haven
   * payment or approval request.
   */
  async quoteX402(
    url: string,
    init?: RequestInit,
    options: X402AuthorizationOptions = {},
  ): Promise<X402Quote> {
    const initialInit = withX402Wallet(init, x402PayerAddress(this.delegateAddress, this.x402Wallet))
    const request = snapshotX402Request(url, initialInit)
    const response = await this.merchantTransport.fetch(url, initialInit, this.merchantTransport.budgetFor('quote'), this.merchantTransport.capFor('quote'))

    if (response.status !== 402) {
      // #3118: a merchant on the official x402 MCP profile answers HTTP 200
      // with an `isError: true` tool result carrying the challenge. Quote it
      // like a 402. The transport signal is read exactly as for a 402 (path
      // or Bazaar); a stateless merchant that answered a bare `tools/call`
      // with a tool result has shown it needs no session, so nothing is
      // forced — `quoteMcpX402` still pins its own MCP handshake (a session, or #5089 stateless).
      const toolResultChallenge = await this.merchantTransport.extractToolResultChallenge(response, initialInit)
      if (toolResultChallenge) {
        const mcpTransport = await this.merchantTransport.detect(url, toolResultChallenge, response)
        return buildX402Quote(toolResultChallenge, request, options.idempotencyKey, mcpTransport)
      }
      // #2979: best-effort JSON body, so a merchant answering with its own
      // machine-readable refusal (e.g. `503 { error: 'merchant_not_ready' }`)
      // is not reduced to a bare status code — `.clone()` because the caller
      // never otherwise reads this response, but cloning before an unread
      // body is a defensive habit, not a requirement here.
      let body: unknown
      try {
        body = await response.clone().json()
      } catch (err) {
        // #3747: a mid-read egress cap refusal is a refusal, not a
        // "body was not JSON" — never launder it into a bare status.
        if (err instanceof MerchantEgressResponseCapError) throw err
        body = undefined
      }
      // #1300: typed, so consumers key on the class instead of message text.
      throw new X402UnexpectedStatusError(
        `Expected an x402 quote response with HTTP 402, got HTTP ${response.status}.`,
        response.status || 400,
        body,
      )
    }

    if (response.headers.get('MACHINE-PAYMENT-CHALLENGE')) {
      throw new HavenApiError('quoteX402 only supports standard x402 Payment Required responses.', 400)
    }

    const paymentRequired = await parsePaymentRequiredResponse(response)
    const mcpTransport = await this.merchantTransport.detect(url, paymentRequired, response)
    return buildX402Quote(paymentRequired, request, options.idempotencyKey, mcpTransport)
  }

  /**
   * Probe an MCP tool for its x402 quote without creating a payment.
   *
   * Unlike the generic {@link quoteX402} helper, this completes the
   * Streamable-HTTP MCP lifecycle before sending the unpaid `tools/call`.
   * Hosted MCP uses this path while remaining keyless: it resolves only the
   * agent's public delegate address for `x402-wallet`; signing remains local.
   * It refuses before the quote when the endpoint does not complete an MCP
   * `initialize` — with a session, or (#5089) as a stateless server that
   * answers a valid `initialize` result with no session id; callers that need
   * a plain x402 endpoint must use {@link quoteX402}. Every MCP request after
   * the handshake carries `Accept: application/json, text/event-stream`, and
   * the quote's request snapshot keeps it for the paid retry.
   */
  async quoteMcpX402(
    url: string,
    init?: RequestInit,
    options: X402AuthorizationOptions = {},
  ): Promise<X402Quote> {
    const wallet = await this.merchantCompletion.resolveWalletForMerchantCall()
    const handshake = await this.merchantTransport.handshake(url, init, wallet)
    if (!handshake) {
      throw new HavenApiError(
        'The merchant did not establish an MCP session before the x402 quote. No payment was created.',
        502,
        { mcpSessionNotEstablished: true },
      )
    }

    let requestInit = withX402Wallet(init, wallet)
    // #5089: session headers on a stateful server, `Accept` alone on a
    // stateless one — set BEFORE quoteX402, whose snapshot the retry replays.
    requestInit = this.merchantTransport.withMcpHeaders(requestInit, handshake)

    const quote = await this.quoteX402(url, requestInit, options)
    // This dedicated helper completed an MCP handshake even when the endpoint
    // uses a custom path and does not advertise Bazaar metadata. Preserve that
    // fact for the later, fresh session used by the paid retry.
    return {
      ...quote,
      mcpTransport: quote.mcpTransport ?? { handshakeRequired: true, source: 'path' },
    }
  }

  /**
   * Pay a previously inspected x402 quote and retry the exact captured request.
   */
  async payX402Quote(
    quote: X402Quote,
    options: X402AuthorizationOptions = {},
  ): Promise<Response> {
    const idempotencyKey = options.idempotencyKey ?? quote.idempotencyKey
    // #5207: the quote is narrowed to the AGENT'S chain before the
    // checkout-details decision and before authorisation, so the resume state
    // this method attaches describes the entry that is actually paid. The
    // resolved idempotency key rides the rebuild, so a caller's key survives.
    // A single-network quote makes no agent read and is used as it is.
    const narrowed =
      this.chainDecisionNeeded(quote.paymentRequired)
        ? quoteOnAgentChain(quote, await this.readAgentForChain(), idempotencyKey)
        : quote
    // #4872: decided BEFORE authorisation — a required checkout detail that
    // cannot be shared refuses here, with no payment created.
    const checkoutDetailsHeader = await checkoutDetailsHeaderFor({ getAgent: () => this.getAgent(), get: (path) => this.get(path) }, narrowed.paymentRequired, quote.request.url, {
      requestHeaders: requestInitFromSnapshot(quote.request).headers,
    })

    try {
      // #3378: forward every authorization option (taskBudgetId included —
      // #3329's task budgets were silently dropped here), with the quote's
      // own idempotency key as the default.
      const receipt = await this.authorizeX402(narrowed.paymentRequired, { ...options, idempotencyKey })
      return this.merchantCompletion.retryRequest(
        quote.request.url,
        requestInitFromSnapshot(quote.request),
        // The merchant's own challenge, unnarrowed: it is recorded as the
        // evidence of what the merchant asked for, not what was selected.
        quote.paymentRequired,
        receipt,
        checkoutDetailsHeader,
      )
    } catch (err) {
      attachResumeState(err, {
        rail: 'x402',
        paymentRequired: narrowed.paymentRequired,
        accepted: narrowed.accepted,
        idempotencyKey,
        request: quote.request,
      })
      throw err
    }
  }

  /**
   * Pay a merchant through **erc7710 direct settlement** (#1454, epic #1450).
   *
   * **Nothing has settled when this returns** — that is why it does not return
   * an `X402Receipt`; the caller still has to retry the merchant with the
   * header. **MCP callers must pass `options.resourceUrl`**, because an in-band
   * MCP 402 challenge frequently carries no `resource` object at all.
   *
   * Both caveats, and why this scheme has no funding leg, are explained where
   * the lifecycle lives: `x402-erc7710.ts` (#1619).
   */
  async settleX402Erc7710(
    paymentRequired: X402PaymentRequired,
    options: { resourceUrl?: string } = {},
  ): Promise<X402Erc7710Settlement> {
    return this.erc7710.settle(paymentRequired, options)
  }

  /**
   * The AUTHORIZE half of erc7710 settlement (#1456): select the scheme, build
   * the request, and return the child to be signed — without signing it.
   *
   * Split out because the hosted topology cannot use `settleX402Erc7710()`:
   * that method signs in-process with `delegateKey`, and hosted Haven does not
   * have one and must not.
   */
  async prepareX402Erc7710(
    paymentRequired: X402PaymentRequired,
    options: {
      resourceUrl?: string
      /**
       * The account's rail, when the caller has ALREADY read it — passing it
       * skips a duplicate fetch (#1456). An optimisation, not a trust
       * boundary: the backend independently refuses a non-delegation account
       * at the rail seam (the #1986 retired-rail 410, #2245).
       */
      delegationRail?: boolean
      /**
       * #1547: the merchant MCP-tool call this authorization was quoted
       * against, persisted so the settle leg can rehydrate it by payment_id
       * (#1307).
       */
      mcpCallContext?: X402McpCallContext
      /**
       * #2041: replay key, as `createX402Intent` already takes one. Without it
       * a retried authorize mints a second signable settlement child instead
       * of replaying the first.
       */
      idempotencyKey?: string
      /**
       * #3329: build the settlement child under this open task budget's own
       * child delegation instead of the agent's budget delegation directly —
       * `[settlement, task, budget]`.
       */
      taskBudgetId?: string
      /**
       * #3330: build the settlement chain under this open sub-budget's grant
       * instead of the agent's budget delegation directly —
       * `[settlement, grant, parent-child, budget]`. Agent B pays through the
       * sub-budget agent A granted it. Mutually exclusive with `taskBudgetId`
       * (the backend refuses a body naming both).
       */
      subBudgetId?: string
    } = {},
  ): Promise<{
    paymentId: string
    signData: SignData
    settlement: Omit<X402Erc7710Settlement, 'paymentHeader'>
  }> {
    return this.erc7710.prepare(paymentRequired, options)
  }

  /**
   * The SETTLE half (#1456): exchange the signed child for the merchant header.
   *
   * The SDK builds no header on this path — the backend assembles the MetaMask
   * erc7710 payload. Whoever produced the signature (an in-process delegate
   * key, or the local edge signer over the hosted boundary) is irrelevant.
   */
  async submitX402Erc7710(paymentId: string, signature: string): Promise<string> {
    return this.erc7710.submit(paymentId, signature)
  }

  async resumeAuthorizedX402(input: ResumeAuthorizedX402Input): Promise<X402Receipt> {
    if (!this.delegateKey) {
      throw new HavenSigningError(
        'delegateKey is required for x402 payments. Pass it in the HavenClient config.',
      )
    }
    if (!this.delegateAddress) {
      throw new HavenSigningError('delegateAddress could not be derived from delegateKey.')
    }

    // #5207: a resume narrows by the FUNDED payment's chain, never by an agent
    // read — the money has already moved, and `status.chainId` is the only
    // authority on which entry the header may be built from. On a
    // multi-network challenge the status read therefore moves AHEAD of the
    // selection; a single-network challenge keeps the old order, so a cached
    // receipt still makes no network call at all.
    const multiChain = x402PayableChainIds(input.paymentRequired.accepts).length > 1
    let status = multiChain ? await this.getPaymentStatus(input.paymentId) : undefined
    const challenge = multiChain
      ? challengeOnFundedChain(input.paymentRequired, status?.chainId ?? undefined)
      : input.paymentRequired

    const option = selectStandardPaymentOption(challenge.accepts)
    if (!option) {
      throw noCompatiblePaymentOptionError(challenge.accepts)
    }

    const idempotencyKey = input.idempotencyKey ?? buildX402IdempotencyKey(challenge, option)
    // #3392: the caller-supplied taskBudgetId option (absent when none was
    // given) is the attribution this resume is pinned to — a cache entry
    // created under a different one throws the typed error before any
    // network call, and the entry written below records it.
    const cached = this.fundingLeg.cachedReceipt(idempotencyKey, input.taskBudgetId)
    if (cached) return cached

    status ??= await this.getPaymentStatus(input.paymentId)
    assertCanResumeX402(status, challenge, option)

    // #1521: the same fundability question as the authorize path, with the
    // opposite default. Here the caller NAMED this payment, so an
    // unverifiable balance is not grounds to refuse the thing they asked for
    // — only a balance verified ABSENT is, because then the authorization
    // this would mint is known to be unfundable.
    const canFund = await this.fundingLeg.delegateCanFund(
      status.chainId ?? chainIdFromNetwork(option.network),
      option.asset,
      x402AuthorizationAmount(option),
    )
    if (canFund === false) {
      throw new X402AlreadySettledError(
        `x402 payment ${status.paymentId} has already settled — the delegate no longer holds the ` +
        'funds to authorize it again, so there is nothing left to resume.',
        this.fundingLeg.receiptFromStatus(challenge, option, undefined, status),
        'settled',
      )
    }

    // #4872: the caller's last word before the re-sign (checkout details).
    if (input.beforeResign) await input.beforeResign()

    // #3888: the resume re-signs the SAME derived nonce the original header
    // carried, so a settled payment's re-signed authorization is refused by
    // the merchant as already used instead of paying twice (#3475).
    // #4722: no passport reference here. The funding leg already executed, so
    // a passport read would only widen a funded window; an advertised
    // `haven-passport` extension is still echoed verbatim.
    // #5207: the header is built from the challenge narrowed to the funded
    // chain, so a two-network challenge whose first entry is on the other
    // chain builds the funded entry's header instead of answering 409.
    const paymentHeader = await this.fundingLeg.createPaymentHeader(challenge, option, status.paymentId)
    const receipt = this.fundingLeg.receiptFromStatus(challenge, option, paymentHeader, status)
    this.fundingLeg.cacheReceipt(idempotencyKey, paymentHeader, receipt, input.taskBudgetId)
    return receipt
  }

  async resumeX402Payment(input: ResumeX402PaymentInput | X402ResumeState): Promise<Response> {
    const inputInit = 'init' in input ? input.init : undefined
    const initialInit = withX402Wallet(
      inputInit ?? (input.request ? requestInitFromSnapshot(input.request) : undefined),
      x402PayerAddress(this.delegateAddress, this.x402Wallet),
    )
    let paymentRequired = input.paymentRequired
    const url = input.url ?? input.request?.url

    if (!paymentRequired) {
      if (!url) {
        throw new HavenApiError('x402 resume requires the original URL or a captured request snapshot.', 400)
      }
      const response = await this.merchantTransport.fetch(url, initialInit, this.merchantTransport.budgetFor('quote'), this.merchantTransport.capFor('quote'))
      if (response.status !== 402) {
        throw new HavenApiError('Expected the original x402 request to return HTTP 402 before resuming.', 400)
      }
      paymentRequired = await parsePaymentRequiredResponse(response)
    }

    // #4872: the payment is already funded. A required checkout detail that
    // cannot be shared is reported and the paid request is NOT sent — the
    // goods would be bought without what the merchant needs. Decided AFTER
    // the resume's own status, resumability and already-settled checks (so a
    // settled or unresumable payment gets its true answer, never "funded but
    // not delivered") and BEFORE the re-sign, so a refused resume leaves the
    // authorization unused and a later resume re-signs the same nonce (§5).
    // An in-process cached receipt skips the hook; it is decided after.
    const resumeUrl = url ?? paymentRequired.resource.url
    const decideCheckoutDetails = () =>
      checkoutDetailsHeaderFor({ getAgent: () => this.getAgent(), get: (path) => this.get(path) }, paymentRequired, resumeUrl, {
        funded: true,
        requestHeaders: initialInit?.headers,
        paymentId: input.paymentId,
      })
    let checkoutDetailsHeader: string | undefined
    let checkoutDetailsDecided = false

    const receipt = await this.resumeAuthorizedX402({
      paymentId: input.paymentId,
      paymentRequired,
      idempotencyKey: input.idempotencyKey,
      beforeResign: async () => {
        checkoutDetailsHeader = await decideCheckoutDetails()
        checkoutDetailsDecided = true
      },
    })
    if (!checkoutDetailsDecided) checkoutDetailsHeader = await decideCheckoutDetails()

    return this.merchantCompletion.retryRequest(resumeUrl, initialInit, paymentRequired, receipt, checkoutDetailsHeader)
  }

  /**
   * Fetch wrapper that automatically handles HTTP 402 responses — and, since
   * #3118, a native-MCP payment-required tool result answered under HTTP 200.
   *
   * Works like the standard `fetch()` but intercepts 402 responses (or that
   * tool-result challenge), pays via x402 through Haven, and retries the request.
   *
   * ```ts
   * const response = await haven.fetch('https://paid-api.com/data')
   * const data = await response.json()
   * ```
   *
   * **MCP-over-x402 auto-handshake (issue #315):** when the endpoint is
   * MCP-shaped — the URL path ends in `/mcp`, or the 402 body (or, since
   * #3118, the tool-result challenge) carries a Coinbase Bazaar
   * `extensions.bazaar` block — the SDK runs the MCP
   * `initialize` handshake, threads the resulting `mcp-session-id`,
   * `Accept: application/json, text/event-stream`, and `x402-wallet` headers
   * through every request, and collapses SSE responses to the JSON-RPC
   * `result`. The caller just passes `(url, { body })` and never sees the
   * protocol plumbing. A non-MCP server (handshake error / no session id)
   * falls back to standard x402 behaviour.
   *
   * Requires `delegateKey` to be set in the client config.
   */
  async fetch(
    url: string,
    init?: RequestInit,
    options: X402AuthorizationOptions = {},
  ): Promise<Response> {
    // Signal A: a `/mcp` path is the MCP-over-HTTP convention, so handshake
    // up front — before the probe — so the session id rides on the probe and
    // the retry alike. A non-MCP server yields `undefined` and we fall back.
    let mcpSessionId: string | undefined
    if (this.merchantTransport.isMcpUrl(url)) {
      mcpSessionId = await this.merchantTransport.initialize(url, init)
    }

    let requestInit = withX402Wallet(init, x402PayerAddress(this.delegateAddress, this.x402Wallet))
    if (mcpSessionId) requestInit = this.merchantTransport.withSessionHeaders(requestInit, mcpSessionId)

    // 1. Make the original request
    const response = await this.merchantTransport.fetch(url, requestInit, this.merchantTransport.budgetFor('quote'), this.merchantTransport.capFor('quote'))

    // 2. Not a 402 — return as-is (collapsing SSE for MCP sessions), unless
    //    it is a native MCP payment-required tool result (#3118): the
    //    official profile signals the challenge in the tool result, not the
    //    status code, and it is paid and retried exactly like a 402.
    let paymentRequired: X402PaymentRequired
    // #3118: a tool-result challenge proves the merchant speaks JSON-RPC, so
    // the paid retry's SSE is collapsed even when no session was established
    // (a profile merchant on a plain URL answers without one). A non-402
    // pass-through is still collapsed only under a session: a plain SSE API
    // that never spoke JSON-RPC must come back untouched.
    let nativeChallenge = false
    if (response.status !== 402) {
      const toolResultChallenge = await this.merchantTransport.extractToolResultChallenge(response, requestInit)
      if (!toolResultChallenge) {
        return mcpSessionId ? this.merchantTransport.surfaceResult(response) : response
      }
      paymentRequired = toolResultChallenge
      nativeChallenge = true
    } else {
      // #1328: the legacy MACHINE-PAYMENT-CHALLENGE / mpp_demo auto-handling is
      // retired — a 402 that isn't standard x402 (including a stray
      // MACHINE-PAYMENT-CHALLENGE header from a pre-retirement caller) is
      // returned to the agent unmodified rather than auto-paid.

      // 3. Parse x402 payment requirements
      try {
        paymentRequired = await parsePaymentRequiredResponse(response)
      } catch (err) {
        // #3747: a mid-read egress cap refusal must not read as "not a
        // standard x402 response" — surface it.
        if (err instanceof MerchantEgressResponseCapError) throw err
        // Not a standard x402 402 response — return it unchanged.
        return response
      }
    }

    // Signal B: a Bazaar `extensions.bazaar` block marks an MCP-discoverable
    // resource even without the `/mcp` convention. Handshake now (if we
    // haven't already) so the paid retry carries the session id.
    // #3118: on a tool-result challenge the block sits inside the challenge
    // (`result.structuredContent.extensions.bazaar`), not at the body's top
    // level, so it is read from the parsed challenge as well.
    if (!mcpSessionId && (paymentRequired.extensions?.bazaar != null || (await this.merchantTransport.hasBazaarExtension(response)))) {
      mcpSessionId = await this.merchantTransport.initialize(url, init)
      if (mcpSessionId) requestInit = this.merchantTransport.withSessionHeaders(requestInit, mcpSessionId)
    }

    // 4. Pay through Haven
    const request = snapshotX402Request(url, requestInit)
    // #5207: narrow to the agent's chain before the checkout-details decision
    // and before authorisation, so the entry selected, the resume state and
    // the challenge stored with the payment all describe the same option. A
    // single-network challenge makes no agent read and behaves exactly as
    // before, including the backend's own 400 for a challenge on the other
    // chain.
    const challenge = this.chainDecisionNeeded(paymentRequired)
      ? challengeOnAgentChain(paymentRequired, await this.readAgentForChain())
      : paymentRequired
    const option = selectStandardPaymentOption(challenge.accepts)
    const idempotencyKey = options.idempotencyKey ?? (option ? buildX402IdempotencyKey(challenge, option) : undefined)
    // #4872: decided BEFORE authorisation; a required checkout detail that
    // cannot be shared refuses here, with no payment created.
    const checkoutDetailsHeader = await checkoutDetailsHeaderFor({ getAgent: () => this.getAgent(), get: (path) => this.get(path) }, challenge, url, {
      requestHeaders: requestInit?.headers,
    })
    let receipt: X402Receipt
    try {
      receipt = await this.authorizeX402(challenge, options)
    } catch (err) {
      if (option && idempotencyKey) {
        attachResumeState(err, {
          rail: 'x402',
          paymentRequired: challenge,
          accepted: option,
          idempotencyKey,
          request,
        })
      }
      throw err
    }
    // The merchant's own challenge, unnarrowed: it is recorded as the evidence
    // of what the merchant asked for, not what was selected.
    const retryResponse = await this.merchantCompletion.retryRequest(url, requestInit, paymentRequired, receipt, checkoutDetailsHeader)
    return mcpSessionId || nativeChallenge ? this.merchantTransport.surfaceResult(retryResponse) : retryResponse
  }

  /**
   * Deliver an already-signed x402 payment header to the merchant and return
   * the merchant's response. Used by the hosted MCP server to complete the
   * merchant leg of an MCP tool payment after the edge signer has built the
   * merchant payment header.
   *
   * Custody note: this never needs the delegate key. It relays a signed,
   * amount/merchant/nonce-bound EIP-3009 authorization the edge signer already
   * produced — the hosted server cannot mint or reuse signing authority.
   *
   * When the URL is MCP-shaped (`/mcp` path) or the quote-time transport context
   * says the merchant was Bazaar-discoverable, runs a fresh `initialize`
   * handshake (the quote-time session is gone once funding confirms; the x402
   * challenge is stateless w.r.t. the MCP session, so a fresh session is
   * accepted), threads the session + wallet headers, sets the x402 payment
   * header under the names that scheme requires (#2341), and
   * collapses an SSE JSON-RPC response to its `result`.
   */
  /**
   * Wait for a payment's account→delegate funding tx to reach ≥1 on-chain
   * confirmation. The hosted x402 completion path MUST call this after funding
   * and before delivering the merchant payment header, so the merchant's
   * balanceOf(delegate) / transferWithAuthorization verification sees the funded
   * balance — otherwise it rejects with "Payment verification failed". The
   * SDK's local path already does this (see `X402FundingLeg.authorize`); the hosted
   * split flow regressed when the 5→3 collapse removed the incidental
   * inter-call latency that used to mask it.
   *
   * **NOT a no-op when the funding tx hash is absent** (#1508). The WAIT is
   * skipped without a hash or a chain RPC, but the `GET /payments/:id` read
   * below runs UNCONDITIONALLY — it is how the fallback hash and the chainId
   * are obtained. That distinction is load-bearing: this method must never be
   * called on a scheme with no funding leg, because the read itself fails once
   * the intent reaches a status the backend maps to a non-2xx (`submitted` is a
   * 409), turning a settled payment into a reported error. The previous wording
   * here said "No-op when the funding tx hash ... is unavailable", and the
   * hosted erc7710 path was written against that promise — see
   * `deliverMerchantPayment`'s `noFundingLeg` option.
   */
  async ensureFundingConfirmed(paymentId: string, fundingTxHash?: string): Promise<void> {
    const status = await this.getPaymentStatus(paymentId)
    await this.fundingLeg.waitForFundingTx(fundingTxHash ?? status.txHash ?? undefined, status.chainId)
  }

  async completeX402MerchantCall(input: {
    url: string
    init?: RequestInit
    paymentId: string
    paymentHeader: string
    mcpTransport?: X402McpTransport
    /**
     * #1508: the payment settles with NO funding leg (erc7710). This method was
     * written for EIP-3009 and encodes that lifecycle in two places — the
     * readiness gate wants `confirmed`, and a Haven funding tx hash is
     * mandatory. Neither is reachable on a scheme where the MERCHANT redeems
     * the delegation chain: the intent sits at `submitted` by design, and there
     * is no Haven-submitted transaction at all. Set this to take the
     * no-funding-leg path through both.
     */
    noFundingLeg?: boolean
    /**
     * #4872: headers for the PAID request only (the `tools/call` that carries
     * the payment header) — never the unpaid MCP `initialize` or
     * `notifications/initialized` handshake, which read `init`. The hosted
     * settle leg passes the checkout-details answer here.
     */
    paidRequestHeaders?: Record<string, string>
    /**
     * #3778: the optional NON-SECRET delivery pointer ("Bik Bok 5 SEK, order
     * 6ac7…") threaded from haven_settle_mcp_tool / haven_complete_mcp_tool.
     * Recorded on the evidence row when the merchant accepted, so the owner's
     * receipt and dashboard show a deliverable exists and where to recover
     * it. Never the deliverable itself — credential-shaped values are refused
     * by the backend's semantic layer.
     */
    deliveryReference?: string
    /**
     * #5086: the MCP endpoint Haven stored with this payment's call context.
     * When given, delivery is checked against it (string for string) instead
     * of the payment's stored resource address, which on EIP-3009 holds the
     * merchant's DECLARED address (for example `mcp://tool/<name>`) and need
     * not be a URL at all. The address is still what the funding evidence report
     * carries. Omit it (the local SDK path, plain HTTP, a payment with no stored
     * call context) to keep the address comparison. Pass only a value Haven
     * stored — never the URL being called, or the check compares it with itself.
     */
    approvedEndpoint?: string
  }): Promise<{
    status: number
    ok: boolean
    body: unknown
    settlementTxHash?: string
    /**
     * #2970: what the evidence report (below) learned, when one was made.
     * `undefined` when there was no hash to report at all — no funding tx on
     * the erc7710 branch and no (or a zero) merchant-reported settlement hash.
     * The hosted erc7710 settle/complete gate reads this to decide whether
     * `settled: true` is honest; the 3009 branch's `settled: true` reads the
     * SECOND report's outcome (`settlementEvidenceOutcome` below) instead —
     * #4688: a merchant 2xx alone is never `settled: true` on either scheme.
     * See `paid-mcp-completion.ts` for why. #3764: this stays the
     * FUNDING/anchor outcome; the merchant's own EIP-3009 settlement is a
     * second report with its own outcome — `settlementEvidenceOutcome` below.
     */
    evidenceOutcome?: EvidenceReportOutcome
    /**
     * #3764: what the SECOND evidence report — the merchant's own EIP-3009
     * settlement transaction, posted AFTER the funding report through the
     * same endpoint — learned, when one was made. `undefined` when there was
     * nothing to report: no funding leg (erc7710 keeps its single settlement
     * report — its anchor IS the merchant's hash), the merchant named no
     * hash, or the hash was malformed, the zero marker, or the funding hash
     * in any letter case. ONE attempt, no backoff (D2) — a retryable answer
     * is the hosted tools' handoff problem, never a client-side wait.
     */
    settlementEvidenceOutcome?: EvidenceReportOutcome
  }>{
    const evidenceContext = await this.merchantCompletion.resolveCompletionContext({
      paymentId: input.paymentId,
      url: input.url,
      noFundingLeg: input.noFundingLeg === true,
      ...(input.approvedEndpoint !== undefined ? { approvedEndpoint: input.approvedEndpoint } : {}),
    })
    // Non-null on the funding-leg path (the gate below throws without it) and
    // always null on erc7710. Bound once so the evidence calls — which require
    // a string — are provably unreachable without one.
    const fundingTxHash = evidenceContext.txHash
    const shouldHandshakeMcp =
      this.merchantTransport.isMcpUrl(input.url) ||
      input.mcpTransport?.handshakeRequired === true
    const x402Wallet = shouldHandshakeMcp ? await this.merchantCompletion.resolveWalletForMerchantCall() : x402PayerAddress(this.delegateAddress, this.x402Wallet)
    // #5089: a stateless MCP server (no session id) still gets the MCP request
    // headers (`Accept`) on the paid call; a failed handshake gets none.
    const mcpHandshake = shouldHandshakeMcp
      ? await this.merchantTransport.handshake(input.url, input.init, x402Wallet)
      : undefined

    let requestInit: RequestInit = withX402Wallet(input.init, x402Wallet) ?? {}
    if (mcpHandshake) requestInit = this.merchantTransport.withMcpHeaders(requestInit, mcpHandshake)
    if (input.paidRequestHeaders) {
      const paidHeaders = new Headers(requestInit.headers)
      for (const [name, value] of Object.entries(input.paidRequestHeaders)) paidHeaders.set(name, value)
      requestInit = { ...requestInit, headers: paidHeaders }
    }

    // #3171: same session recovery as `retryRequest` — the hosted twin of the
    // local paid retry must not report a settled-nothing 404 as a rejection.
    const response = await this.merchantTransport.deliverPaymentRecoveringSession(
      input.url,
      requestInit,
      input.paymentHeader,
      () => this.merchantTransport.initialize(input.url, input.init, x402Wallet),
    )
    // #3155 review B1: collapse SSE whether or not a session was established —
    // an event-stream answer is MCP framing regardless, and a profile merchant
    // on a plain URL (no session) would otherwise hide its in-band refusal in
    // a raw SSE string. `surfaceResult` passes every non-SSE response through.
    const surfaced = await this.merchantTransport.surfaceResult(response)

    const text = await surfaced.text()
    let body: unknown
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }

    // #3118: a profile merchant reports settlement in
    // `result._meta["x402/payment-response"]` and a refusal as an
    // `isError: true` tool result — both under HTTP 200. #4120: the verdict,
    // the settlement hash and the protocol receipt are the ONE shared
    // post-funding merchant-answer decision (`merchant-answer.ts`) — the
    // hosted copy no longer keeps its own predicate. What stays per caller is
    // the PARSING of the tool result (#4120 D2, undecided): `surfaceResult`
    // plus `JSON.parse` below reads every body, where the local path gates on
    // JSON/SSE content types.
    const toolResult = mcpToolResultOf(body)
    const metaSettlement = toolResult ? mcpSettlementFromToolResult(toolResult) : undefined
    const headerReceipt = surfaced.headers.get('PAYMENT-RESPONSE') ?? undefined
    const answer = decidePostFundingMerchantAnswer({
      toolResult,
      httpOk: surfaced.ok,
      paymentResponseHeader: headerReceipt,
      metaSettlement,
    })
    const merchantAccepted = answer.accepted

    // #2970: declared here (not inside the `else` below) so it survives to
    // the `return` — `undefined` on the refusal branch and whenever there was
    // no hash to report at all.
    let evidenceOutcome: EvidenceReportOutcome | undefined
    // #3764: the merchant-settlement report's outcome — `undefined` whenever
    // nothing was posted. Assigned in the accepted branch below.
    let settlementEvidenceOutcome: EvidenceReportOutcome | undefined

    if (!merchantAccepted) {
      // #1508: both evidence surfaces below require a txHash — the backend
      // answers `400 txHash is required` without one, and these calls swallow
      // failures, so an erc7710 row would vanish silently rather than fail
      // loudly. Skipping deliberately (owner decision 2026-08-17) instead of
      // writing a row that cannot be written: their consumer is funding-leg
      // reconciliation (#713 — stranded delegate balances), and this rail has
      // no funding leg to strand. The merchant receipt below still runs, so the
      // paid call remains recorded.
      if (!input.noFundingLeg && fundingTxHash) {
        await this.merchantCompletion.recordRetryRejected({
          rail: 'x402',
          paymentId: evidenceContext.paymentId,
          txHash: fundingTxHash,
          resourceUrl: evidenceContext.resourceUrl,
          merchant: {
            merchant_status: surfaced.status,
            merchant_status_text: surfaced.statusText,
            merchant_headers: Object.fromEntries(surfaced.headers.entries()),
            merchant_body: text,
          },
          details: {
            merchant_to: evidenceContext.merchantAddress,
          },
        })
      }
    } else {
      // #2092: the evidence anchor is scheme-dependent, and skipping it on
      // erc7710 (#1508) left a whole settlement scheme with no
      // `machine_payment_evidence` row — and therefore invisible to the Fortnox
      // reporting feed, `GET /receipts`, transaction history, and the
      // merchant-receipt capture on the very next line (which 404s without an
      // evidence row). The #1508 reasoning — "evidence's consumer is
      // funding-leg reconciliation, and this rail has no funding leg" — was
      // true about #713 and incomplete about everything else evidence feeds.
      //
      // On the funding-leg path the anchor is Haven's funding transaction; on
      // erc7710 it is the MERCHANT's settlement transaction, which the merchant
      // just handed us in `PAYMENT-RESPONSE`. Both are reported through the
      // same call, so the backend and every consumer keep one code path. The
      // backend verifies the erc7710 hash on-chain before it confirms anything
      // (#2092), so reporting it is a claim, not an authority.
      const rawEvidenceTxHash = input.noFundingLeg
        ? (answer.settlementTxHash ?? undefined)
        : (fundingTxHash ?? undefined)
      // #2970: a zero hash is never a real transaction (see
      // `isZeroSettlementTxHash`) — reporting it can only ever come back
      // refused, at the cost of a real round trip (and, on the retryable
      // path, the SDK's own multi-second backoff). Treat it as no hash at all.
      const evidenceTxHash =
        rawEvidenceTxHash && !isZeroSettlementTxHash(rawEvidenceTxHash) ? rawEvidenceTxHash : undefined
      // #2117: when the merchant returned no settlement transaction there is
      // simply nothing to report, and inventing an anchor client-side is what
      // the backend's on-chain verification exists to prevent. That gap is
      // closed SERVER-side instead, by the passive settlement sweep
      // (`modules/x402/settlement-sweeper.ts`), which finds the settlement by
      // this payment's own intent-unique delegation child. Do not "fix" this
      // branch by fabricating a hash.
      if (evidenceTxHash) {
        evidenceOutcome = await this.merchantCompletion.reportEvidence({
          paymentId: evidenceContext.paymentId,
          rail: 'x402',
          txHash: evidenceTxHash,
          resourceUrl: evidenceContext.resourceUrl,
          merchantStatus: surfaced.status,
          paymentProofHeaderName: x402PaymentHeaderNamesSent(input.paymentHeader),
          paymentProofHeader: input.paymentHeader,
          protocolReceiptHeaderName: answer.protocolReceiptHeaderName,
          protocolReceiptHeader: answer.protocolReceiptHeader,
          // #3778: the delivery pointer rides the accepted arm's evidence
          // report — a rejection delivered nothing to point at.
          ...(input.deliveryReference ? { deliveryReference: input.deliveryReference } : {}),
        })
      }

      // #3764 (D3 — funding first, settlement second): on a payment WITH a
      // funding leg, the merchant's own settlement transaction — the same
      // `PAYMENT-RESPONSE` / `_meta` receipt the funding report above carries
      // as its protocol payload — is a SECOND evidence report through the
      // same endpoint, so Haven records the transaction the merchant shows
      // (`machine_metadata.merchant_settlement_tx_hash`, #3475). The backend
      // verifies the delegate → merchant transfer on-chain and creates its
      // own idempotent base row, so a refused FUNDING report does not gate
      // this one — it runs whenever the funding leg exists. Gated the way
      // the backend compares: well-formed, non-zero, and different from the
      // funding hash CASE-INSENSITIVELY (a checksummed copy of the funding
      // hash is not a settlement). A zero or malformed hash is skipped
      // client-side — the backend could only refuse it. When the merchant
      // named no hash, nothing is posted: inventing an anchor client-side is
      // what the backend's on-chain verification exists to prevent (#2117
      // above still holds). ONE attempt, no backoff (D2); the outcome rides
      // the result for the hosted tools to map (D1).
      if (!input.noFundingLeg) {
        const settlementCandidate = answer.settlementTxHash
        if (
          settlementCandidate &&
          isWellFormedSettlementTxHash(settlementCandidate) &&
          !isZeroSettlementTxHash(settlementCandidate) &&
          fundingTxHash &&
          settlementCandidate.toLowerCase() !== fundingTxHash.toLowerCase()
        ) {
          // #4061: with the header this call sent the merchant — the #3925
          // nonce proof; without it the backend refuses the record.
          settlementEvidenceOutcome = await this.merchantCompletion.reportSettlementEvidenceOnce(
            evidenceContext.paymentId,
            settlementCandidate,
            input.paymentHeader,
          )
        }
      }
      // #956: the hosted-MCP completion path is a successful paid retry too —
      // capture the merchant's receipt exactly like the local flow does.
      await this.merchantCompletion.reportMerchantReceipt(evidenceContext.paymentId, surfaced)
    }

    return {
      status: surfaced.status,
      ok: merchantAccepted,
      body,
      // #3155 review S3: a transaction beside a rejection is not a settlement.
      settlementTxHash: merchantAccepted ? (answer.settlementTxHash ?? undefined) : undefined,
      evidenceOutcome,
      settlementEvidenceOutcome,
    }
  }

  /**
   * #2292: report the outcome of a merchant retry the AGENT performed.
   *
   * The hosted `haven_complete_mcp_tool` / `completeX402MerchantCall` path is
   * for merchants Haven calls itself. On the plain-HTTP x402 path Haven never
   * talks to the merchant, so the outcome of that retry had no way back —
   * see `MerchantCompletion.reportMerchantOutcome` for what is verified about
   * a caller-asserted report and what deliberately is not.
   */
  async reportX402MerchantOutcome(input: {
    paymentId: string
    outcome: X402MerchantOutcome
    merchantStatus: number
    merchantBody?: string
    /** #3778: the optional NON-SECRET delivery pointer — see `reportMerchantOutcome`. */
    deliveryReference?: string
    /** #4534: an agent-supplied purchase group key — see `reportMerchantOutcome`. */
    purchaseGroupId?: string
    /** #4534: the merchant's paid response body — see `reportMerchantOutcome`. */
    merchantResponse?: Record<string, unknown>
    /** #5199: the settlement hash held beside a `call_failed` report; the body must name the same transaction. */
    receiptSettlementTxHash?: string
  }): Promise<X402MerchantOutcomeReport> {
    return await this.merchantCompletion.reportMerchantOutcome(input)
  }

  /**
   * #2972: report the merchant's real settlement transaction hash for an
   * erc7710 x402 payment — the remedy for `DELIVERED_UNSETTLED` /
   * `SETTLEMENT_PENDING` / `awaiting_settlement_evidence` when the agent
   * holds the hash (`PAYMENT-RESPONSE.transaction`, or a prior settle/
   * complete result's `settlement_tx_hash`) and Haven does not. See
   * `MerchantCompletion.reportSettlementEvidence` for the fail-closed
   * verification this posts into (`observeErc7710Settlement`) and the
   * client-side zero-hash refusal.
   *
   * #3475: also takes an eip3009 payment's merchant settlement (the
   * `PAYMENT-RESPONSE.transaction` of a plain-HTTP merchant the agent retried
   * itself). The payment is already confirmed by its funding transaction;
   * Haven verifies the delegate → merchant transfer on-chain
   * (`observeEip3009MerchantSettlement`) and records it beside the funding
   * hash, so receipts name the merchant's settlement.
   *
   * #4061: on eip3009 pass `options.paymentHeader` — the payment header you
   * sent the merchant on your paid retry. Since #3925 it is the proof the
   * settlement is recorded against; without it the report is `refused` with
   * `errorCode: 'settlement_proof_header_missing'`, and repeating it WITH the
   * header can succeed.
   */
  async reportSettlementEvidence(
    paymentId: string,
    settlementTxHash: string,
    options: { paymentHeader?: string } = {},
  ): Promise<EvidenceReportOutcome> {
    return await this.merchantCompletion.reportSettlementEvidence(paymentId, settlementTxHash, options)
  }

  /**
   * #3770: record the agent's evidence-only delivery verdict on a settled
   * payment — `ok`, `unusable` or `partial`, with a bounded note. The
   * receipt reads (`haven_list_receipts` / `haven_get_receipt`) then carry
   * it beside the payment. Moves no money and never changes `settled`;
   * another agent's payment is refused (404), an unsettled one refused
   * (409).
   */
  async reportDeliveryQuality(input: {
    paymentId: string
    quality: 'ok' | 'unusable' | 'partial'
    note?: string
  }): Promise<{ payment_id: string; quality: string; note: string | null; updated_at: string }> {
    return await this.merchantCompletion.reportDeliveryQuality(input)
  }

  /**
   * GET /x402/:id/merchant-call-context — the settle-leg twin of #1263's
   * sign-context fetch (#1307). Re-serves the stored merchant MCP-tool call
   * context (merchant_url, tool_name, arguments, mcp_transport — and the
   * catalog row name #3781 added, when the purchase came from a catalog
   * entry) recorded at quote time, so `haven_settle_mcp_tool` /
   * `haven_complete_mcp_tool` can omit those fields and let Haven rehydrate
   * them by payment_id instead of the caller re-threading them. Throws
   * `HavenApiError` (404 unknown/foreign
   * payment_id, 409 no stored context, 410 expired) — the caller decides the
   * fallback (re-send the full context explicitly).
   */
  /**
   * #4872: the agent's own saved checkout details, as the payment flow reads
   * them (`GET /agents/:id/checkout-details`, #4871). Never throws: a failed
   * read, a 404 from an older backend and every "not available" answer are a
   * named unavailable state. The keyless hosted server reads it to answer a
   * merchant's checkout-details request; it neither stores nor logs the values.
   */
  async readCheckoutDetails(): Promise<CheckoutDetailsAvailability> {
    return readCheckoutDetailsAvailability({ getAgent: () => this.getAgent(), get: (path) => this.get(path) })
  }

  /**
   * #4872: GET /x402/:id/payment-required — the merchant's x402 challenge as
   * Haven stored it at authorize (#1355), for any x402 intent of this agent.
   * The keyless hosted `haven_submit` reads the merchant's checkout-details
   * request from it before it relays a plain-HTTP payment, which stores no
   * merchant call context. Untrusted merchant content, normalized by the same
   * parser every challenge goes through: no stored challenge, or a stored blob
   * that is not a valid challenge, reads as `null`. Throws `HavenApiError`
   * (404 unknown or foreign payment_id, 409 not an x402 intent).
   */
  async getX402StoredPaymentRequired(paymentId: string): Promise<X402PaymentRequired | null> {
    const raw = await this.get<{ payment_id: string; payment_required?: unknown }>(
      `/x402/${encodeURIComponent(paymentId)}/payment-required`,
    )
    return raw.payment_required == null ? null : normalizePaymentRequired(raw.payment_required)
  }

  async getX402MerchantCallContext(paymentId: string): Promise<X402MerchantCallContext> {
    const raw = await this.get<RawX402MerchantCallContext>(
      `/x402/${paymentId}/merchant-call-context`,
    )
    return {
      paymentId: raw.payment_id,
      merchantUrl: raw.merchant_url,
      toolName: raw.tool_name,
      arguments: raw.arguments ?? {},
      // #3781: the catalog row name rides the same blob; absent on a direct
      // haven_pay_mcp_tool purchase.
      ...(raw.catalog_name ? { catalogName: raw.catalog_name } : {}),
      // #4872: the merchant's checkout-details request, verbatim (untrusted).
      ...(raw.checkout_details_request !== undefined ? { checkoutDetailsRequest: raw.checkout_details_request } : {}),
      ...(raw.mcp_transport
        ? {
            mcpTransport: {
              handshakeRequired: raw.mcp_transport.handshake_required,
              source: raw.mcp_transport.source,
            },
          }
        : {}),
    }
  }

  /**
   * GET /x402/by-idempotency-key/:key — read-only, agent-scoped lookup of the
   * caller's own x402 intent for an idempotency key (#3739). A hosted pay tool
   * calls it BEFORE re-probing a merchant, so a replay never depends on the
   * merchant still answering. Writes nothing (a stale pending intent is
   * reported with `windowOpen: false`, never expired here). Returns `null`
   * when there is no such intent (a 404: unknown and not-yours are the same
   * answer); any other failure throws `HavenApiError`.
   */
  async findX402IntentByIdempotencyKey(key: string): Promise<X402IntentByKey | null> {
    let raw: RawX402IntentByKey
    try {
      raw = await this.get<RawX402IntentByKey>(`/x402/by-idempotency-key/${encodeURIComponent(key)}`)
    } catch (err) {
      if (err instanceof HavenApiError && err.statusCode === 404) return null
      throw err
    }
    return {
      paymentId: raw.payment_id,
      status: raw.status,
      settlementScheme: raw.settlement_scheme ?? null,
      resourceUrl: raw.resource_url ?? null,
      expiresAt: raw.expires_at ?? null,
      windowOpen: raw.window_open === true,
      taskBudgetId: raw.task_budget_id ?? null,
      amountAtomic: raw.amount_atomic,
      asset: raw.asset ?? null,
      network: raw.network,
    }
  }

  /**
   * Wait for a funding tx to be mined with ≥1 confirmation before the
   * merchant retry, eliminating the race where the merchant's
   * `balanceOf(delegate)` runs before the funding block propagates.
   *
   * Skipped when `chainRpcs` does not include the chain; in that case Haven's
   * backend has already confirmed on-chain submission and callers accept the
   * small propagation window as a trade-off for not configuring an RPC URL.
   */
  private throwIfNonSignableAuthorizationState(
    label: string,
    raw: RawX402AuthorizeResponse,
  ): void {
    if (raw.status === 'pending_signature') return
    throwPaymentStateError(label, raw)
  }

  // ── Tool Execution (for agent frameworks) ────────────────────────

  /**
   * Execute a tool call by name and input.
   *
   * Designed to plug directly into agent tool-call handlers:
   *
   * ```ts
   * if (block.type === 'tool_use') {
   *   const result = await haven.executeTool(block.name, block.input)
   *   // send result back to the model
   * }
   * ```
   */
  async executeTool(
    toolName: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (toolName === 'make_payment') {
      const { token, amount, to } = input as {
        token: string
        amount: string
        to: string
      }

      try {
        const result = await this.pay({ token, amount, to })
        return {
          success: result.status === 'confirmed',
          payment_id: result.paymentId,
          status: result.status,
          tx_hash: result.txHash,
          token: result.token,
          amount: result.amount,
          to: result.to,
          explorer_url: result.explorerUrl,
          error: result.errorMessage,
        }
      } catch (err) {
        return toolError(err)
      }
    }

    if (toolName === 'authorize_x402_payment') {
      const { url, payTo, amount, asset, network, description, idempotencyKey } = input as {
        url: string
        payTo: string
        amount: string
        asset: string
        network: string
        description?: string
        idempotencyKey?: string
      }

      try {
        const receipt = await this.authorizeX402(
          toolX402PaymentRequired({ url, payTo, amount, asset, network, description }),
          { idempotencyKey },
        )
        return x402ToolReceipt(receipt)
      } catch (err) {
        return toolError(err)
      }
    }

    if (toolName === 'resume_x402_payment') {
      const { payment_id, url, payTo, amount, asset, network, description, idempotencyKey } = input as {
        payment_id: string
        url: string
        payTo: string
        amount: string
        asset: string
        network: string
        description?: string
        idempotencyKey?: string
      }

      try {
        const receipt = await this.resumeAuthorizedX402({
          paymentId: payment_id,
          paymentRequired: toolX402PaymentRequired({ url, payTo, amount, asset, network, description }),
          idempotencyKey,
        })
        return x402ToolReceipt(receipt)
      } catch (err) {
        return toolError(err)
      }
    }

    // #1328: the 'authorize_machine_payment' tool (mpp_demo only) is retired
    // along with the rest of the SDK's MPP-demo client surface — an unknown
    // toolName falls through to the Error below, same as any other retired name.

    if (toolName === 'get_payment_status') {
      const { payment_id } = input as { payment_id: string }
      const result = await this.getPaymentStatus(payment_id)
      // #4808: the backend's message names haven_report_settlement_evidence in
      // two states, and this surface has no such tool. Replace it whole, keyed
      // on the structured fields — see payment-status-message.ts for why the
      // replacement lives here and not in the shared read.
      const message = replaceSettlementEvidenceMessage(result, 'get_payment_status').message
      return {
        payment_id: result.paymentId,
        kind: result.kind,
        rail: result.rail,
        status: result.status,
        phase: result.phase,
        next_action: result.nextAction,
        tx_hash: result.txHash,
        token: result.token,
        amount: result.amount,
        resource_url: result.resourceUrl,
        merchant_address: result.merchantAddress,
        amount_atomic: result.amountAtomic,
        asset: result.asset,
        network: result.network,
        description: result.description,
        idempotency_key: result.idempotencyKey,
        x402: result.x402,
        mpp: result.mpp,
        expires_at: result.expiresAt,
        chain_id: result.chainId,
        message,
      }
    }

    if (toolName === 'get_allowances') {
      return { ...await this.getAllowances() }
    }

    // #4808: havenTools advertises this tool, so a model that calls it must
    // reach the capability the SDK already exposes as sweepDelegate(). No
    // argument is read from `input` and no destination is accepted — the sweep
    // goes to getAgent().accountAddress, exactly as it does for the local MCP.
    // Errors propagate unchanged, like the read branches above.
    if (toolName === 'haven_sweep_delegate') {
      return { ...await this.sweepDelegate() }
    }

    throw new Error(`Unknown tool: ${toolName}`)
  }

  // ── HTTP Helpers ─────────────────────────────────────────────────

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.havenApi.post<T>(path, body)
  }

  private async get<T>(path: string): Promise<T> {
    return this.havenApi.get<T>(path)
  }

}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

