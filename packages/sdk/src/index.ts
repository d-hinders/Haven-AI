export { HavenClient } from './client.js'
export { havenTools } from './tools.js'
export { signHash,
  signUserOpTypedDataForDelegation, addressFromKey, verifySignature } from './signer.js'

export { verifyPaymentReceipt, RECEIPT_VERSION } from './receipt.js'
export type { PaymentReceipt, ReceiptVerification } from './receipt.js'

// #4723 (epic #4718): the merchant-side Agent Passport verifier. Named apart
// from the PAYMENT receipt exports above (`RECEIPT_VERSION` is
// `haven-receipt-1`; `ReceiptVerification` is the payment receipt's) so the two
// vocabularies cannot be confused at a call site.
export {
  PASSPORT_RECEIPT_VERSION,
  PASSPORT_CHECK_TIMEOUT_MS,
  canonicalizePassportReceipt,
  verifyPassportReceiptSignature,
  verifyPassportReceipt,
  checkPassport,
} from './passport.js'
export type {
  PassportReceipt,
  SignedPassportReceipt,
  PassportStanding,
  PassportAnchorState,
  PassportControlSummary,
  PassportSignatureReason,
  PassportSignatureVerification,
  PassportCheckReason,
  PassportCheckResult,
  PassportVerifyBody,
  PassportReference,
  PassportVerifyOptions,
  CheckPassportOptions,
} from './passport.js'

export { toolDescriptions, composeDescription } from './tool-descriptions.js'
export { replaceSettlementEvidenceMessage } from './payment-status-message.js'
export { catalogFundingLegExpected, type CatalogFundingLegHint } from './catalog-funding-leg.js'
export type { ToolDescription, SharedToolKey, McpSurface } from './tool-descriptions.js'

export { HAVEN_SKILL_MD, HAVEN_SKILL_BODY_MD, SKILL_FOLDER_NAME } from './skill-content.js'
export {
  HAVEN_AGENT_RUNBOOK_MD,
  AGENT_SECRET_HYGIENE_SENTENCE,
  AGENT_LOCAL_KEY_SENTENCE,
  AGENT_NETWORK_ACCESS_SENTENCE,
  AGENT_JSON_MODE_SENTENCE,
  AGENT_APPROVAL_RELAY_JSON_SENTENCE,
  AGENT_APPROVAL_RELAY_PROSE_SENTENCE,
  AGENT_README_SECTION_MD,
  AGENT_WIRING_COLLISION_RELAY_SENTENCE,
  AGENT_COMMAND_MODIFICATION_SENTENCE,
  AGENT_ONBOARDING_PROMPT,
} from './agent-guidance.js'
export {
  NEXT_TOOL_SERVER_NAMES,
  NEXT_TOOL_SERVER_ROLES,
  DEFAULT_NEXT_TOOL_BY_ACTION,
  renderNextTool,
  parseNextTool,
  defaultNextToolFor,
  createNextStepBuilder,
  type NextToolServerRole,
  type NextStepTarget,
  type NextStepTargets,
  type NextStepArguments,
  type NextStepHandoff,
  type NextStepInput,
  type NextStep,
} from './next-step.js'

// The npm dist-tag every published package's "re-run the connector" hint names
// (#2423). One build-time constant, written by `scripts/release-bump.mjs` from
// the release version with the same rule `publish.yml` uses to pick the
// `--tag`, so a `@dev` snapshot tells its tester to re-run `@dev`.
export {
  HAVEN_CONNECTOR_CHANNEL,
  CONNECTOR_PACKAGE_NAME,
  connectorSpec,
  connectorRerunCommand,
  connectorUpgradeCommand,
  resolveConnectorChannel,
  isConnectorChannel,
} from './connector-channel.js'

// Client identity on Haven API requests (#3303, epic #3302): the
// `X-Haven-Client` header every published package sends, and the
// `client_update` hint the backend answers with when that package is behind.
export {
  SDK_VERSION,
  HAVEN_CLIENT_HEADER,
  SDK_CLIENT_IDENTITY,
  havenClientIdentity,
  readClientUpdate,
  type HavenClientUpdate,
} from './client-identity.js'

// The Node.js floor every published Haven package enforces (#1161). Shared here
// because connect (at setup), signer and mcp (at startup) all need the same
// number, and a copy per package is how it drifted to begin with.
export {
  HAVEN_MINIMUM_NODE_VERSION,
  compareNodeVersions,
  isSupportedNodeVersion,
  unsupportedNodeVersionMessage,
  type UnsupportedNodeVersionMessageOptions,
} from './node-version.js'

export { readX402ReceiptPayer } from './account-naming.js'

export {
  AgentPaymentPhase,
  AgentPaymentNextAction,
  AgentPaymentFailureCode,
  AgentPaymentRail,
  AGENT_PAYMENT_PHASE_VALUES,
  AGENT_PAYMENT_NEXT_ACTION_VALUES,
  AGENT_PAYMENT_FAILURE_CODE_VALUES,
  AGENT_PAYMENT_RAIL_VALUES,
  AgentPaymentPhaseDescriptions,
  AgentPaymentNextActionDescriptions,
  AgentPaymentFailureCodeDescriptions,
  AgentPaymentRailDescriptions,
  AgentPaymentPhaseSchema,
  AgentPaymentNextActionSchema,
  AgentPaymentFailureCodeSchema,
  AgentPaymentRailSchema,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
} from './types.js'

export type {
  AgentPaymentEnumSchema,
  HavenClientConfig,
  PaymentRequest,
  PaymentIntent,
  PaymentResult,
  PaymentFee,
  PaymentStatus,
  PaymentStatusResult,
  PaymentNextAction,
  PaymentPhase,
  SignData,
  X402PaymentRequired,
  X402PaymentOption,
  X402McpTransport,
  X402McpCallContext,
  X402MerchantCallContext,
  X402IntentByKey,
  X402Receipt,
  X402AuthorizationOptions,
  X402Intent,
  X402ExpectedAuth,
  X402ExpectedContext,
  X402RequestSnapshot,
  X402Quote,
  AgentNextStep,
  AgentPurchaseSummary,
  AgentPaymentSummary,
  AgentPaymentWarning,
  X402ResumeState,
  PaymentResumeState,
  ResumeAuthorizedX402Input,
  ResumeX402PaymentInput,
  MachinePaymentRail,
  HavenAgent,
  HavenAgentSupersession,
  HavenAgentPassport,
  HavenAgentSummary,
  HavenAgentAllowanceSummary,
  HavenAgentReadiness,
  HavenAllowance,
  HavenAllowanceSummary,
  HavenBalanceCoverage,
  BudgetPrecheckResult,
  PostPurchaseAllowanceSummary,
  HavenPaymentReceipt,
  HavenListScope,
  HavenPaymentReceiptsPage,
  SweepResult,
  SweepEntry,
  SweepConfirmation,
  HavenCatalogEntry,
  HavenCatalogMerchant,
  HavenCatalogSubmission,
  CatalogSubmissionAccepted,
} from './types.js'

export type { ClaudeTool, OpenAITool } from './tools.js'
export type { HavenApiFailureCause } from './types.js'
export type { CheckoutDetailsRefusalStage } from './types.js'

export {
  HavenError,
  HavenApiError,
  AgentPaymentWarningCode,
  MerchantTimeoutError,
  FundingConfirmationUnknownError,
  FundingRevertedError,
  CheckoutDetailsUnavailableError,
  X402Erc7710AlreadySettledError,
  X402UnexpectedStatusError,
  X402AlreadySettledError,
  X402TaskBudgetMismatchError,
  HavenPaymentStateError,
  HavenSigningError,
  HavenZeroSettlementHashError,
  HavenTimeoutError,
  HavenUnsupportedSignerVersionError,
  SignerRefusalCode,
  SIGNER_UPDATE_FALLBACK,
  signerUpdateFallback,
} from './types.js'

// #4872: checkout details on the paid x402 request
// (`docs/architecture/13-checkout-details.md`). The hosted MCP server builds
// the same answer from the same functions.
export {
  CHECKOUT_DETAILS_EXTENSION,
  CHECKOUT_DETAILS_BUDGET_BYTES,
  CHECKOUT_DETAIL_FIELDS,
  HEADER_BLOCK_CEILING_BYTES,
  actualPaidHeaderBlockBytes,
  X_CHECKOUT_DETAILS_HEADER,
  checkoutDetailsRequestOf,
  decideCheckoutDetails,
  estimatePaidHeaderBlockBytes,
  parseCheckoutDetailsRequest,
  withCheckoutDetailsHeader,
  withinHeaderBlock,
} from './checkout-details.js'
export type {
  CheckoutAddress,
  CheckoutDetailField,
  CheckoutDetailsAvailability,
  CheckoutDetailsDecision,
  CheckoutDetailsRefusalReason,
  CheckoutDetailsRequest,
  CheckoutDetailsValues,
} from './checkout-details.js'
export {
  checkoutDetailsChallengeUnreadableError,
  checkoutDetailsRefusalError,
  readCheckoutDetailsAvailability,
  resolveCheckoutDetails,
} from './client-checkout-details.js'

export {
  parsePaymentRequired,
  normalizePaymentRequired,
  parsePaymentRequiredResponse,
  selectPaymentOption,
  selectStandardPaymentOption,
  selectErc7710PaymentOption,
  selectX402SettlementScheme,
  isErc7710Option,
  x402AssetTransferMethod,
  x402FacilitatorAddresses,
  ERC7710_ASSET_TRANSFER_METHOD,
  toStandardPaymentRequirements,
  x402AuthorizationAmount,
  x402V2PaymentEnvelope,
  HAVEN_PASSPORT_EXTENSION,
  advertisesHavenPassport,
  withHavenPassportExtension,
  type HavenPassportExtensionFields,
  // #3727: the live header-name rule and the ready-made retry headers built
  // from it.
  x402PaymentHeaderNamesFor,
  x402RetryHeadersFor,
  validateStandardX402PaymentHeader,
  X402PaymentHeaderValidationError,
  X402_MAX_AUTHORIZATION_WINDOW_SECONDS,
  X402_SETTLEMENT_FORWARD_MARGIN_SECONDS,
  X402_PAYMENT_HEADER_NAME,
  X402_LEGACY_PAYMENT_HEADER_NAME,
  X402_PAYMENT_REQUIRED_HEADER_NAME,
  X402_PAYMENT_RESPONSE_HEADER_NAME,
  X402_PAYMENT_HEADER_NAMES_SENT,
  buildX402ExpectedMessage,
  encodePaymentProof,
  // #1351: the address→{symbol,decimals} binding behind X402Quote.decimals.
  // Exported so a consumer holding only a payment OPTION (not a built quote)
  // resolves decimals through exactly the same table the quote used.
  resolveTokenFromAddress,
  // #3410: symbol+chain decimals from the SAME registry, for the surfaces
  // that carry no token address (the consent seed path). Null outside the
  // registry — callers fall back to an explicit atomic label.
  resolveTokenBySymbol,
} from './x402.js'

export {
  // #3410: the one atomic→human formatter for consent-surface renders, so
  // the consent block and the allowance reads cannot disagree.
  formatTokenAmount,
} from './account-reads.js'

export type { X402PaymentHeaderContext, X402SchemeSelection } from './x402.js'
// #5205: narrow a challenge or a quote to the paying agent's chain before
// anything is selected, stored or passed on.
// #5207: the DECISION (and its typed refusal) lives here too, so the hosted
// tools, the published local @haven_ai/mcp tools and the SDK client's own pay
// methods all make it once.
export {
  narrowX402PaymentRequiredToChain,
  x402OptionsOnChain,
  x402PayableChainIds,
  x402QuoteForChain,
  AGENT_CHAIN_REFUSAL_CODES,
  X402AgentChainError,
  challengeOnAgentChain,
  challengeOnFundedChain,
  knownAgentChainId,
  quoteOnAgentChain,
} from './x402-chain.js'
export type { X402Erc7710Settlement } from './types.js'

// #2292: the plain-HTTP merchant-outcome report (HavenClient.reportX402MerchantOutcome).
export type { X402MerchantOutcome, X402MerchantOutcomeReport } from './merchant-completion.js'
// #2970: the hosted erc7710 settle/complete gate's inputs — what an evidence
// report learned, and the zero-hash recognizer shared with the demo merchant's
// own marker.
export type { EvidenceReportOutcome } from './merchant-completion.js'
export { isZeroSettlementTxHash } from './merchant-completion.js'
// #5198: the one classifier for a merchant kit pre-payment check refusal
// (#5184), shared by the SDK, the hosted tools and the local runtime.
export {
  MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE,
  merchantCheckRefusalBeforePayment,
  merchantCheckRefusalFor,
  merchantCheckRefusalMeaning,
} from './merchant-completion.js'
export type { MerchantCheckRefusalCode } from './merchant-completion.js'
// #5199: the one classifier for a merchant kit answer that says the payment
// settled and the call was not delivered, shared by the SDK's own paid request
// and the agent-reported outcome.
export {
  MERCHANT_CALL_FAILED_ERRORS,
  MERCHANT_CALL_FAILED_STATUS,
  merchantCallFailedAfterSettlementFor,
} from './merchant-call-failed.js'
export type { MerchantCallFailedAfterSettlement, MerchantCallFailedCode } from './merchant-call-failed.js'
// #5199 step 2: the retry of a settled payment whose call failed, and the
// classifier of every settled answer it can meet.
export { MERCHANT_SETTLED_NOT_FAILED_ERRORS, merchantSettledAnswerFor } from './merchant-call-failed.js'
export type { MerchantSettledAnswer, MerchantSettledAnswerCode } from './merchant-call-failed.js'
// #5241: the one predicate for an answer that may not be reported as a
// delivery, shared by the SDK, the hosted report tool and the backend.
export { merchantAnswerNotADeliveryFor } from './merchant-call-failed.js'
export type { MerchantAnswerNotADelivery, MerchantAnswerNotADeliveryCode } from './merchant-call-failed.js'
export {
  MAX_SETTLED_CALL_RETRIES,
  MAX_SETTLED_CALL_WAIT_SECONDS,
  SIGN_IN_WITH_X_HEADER,
  retrySettledCall,
} from './settled-call-retry.js'
export type { SettledCallRetryInput, SettledCallRetryResult, SettledCallRetryStop } from './settled-call-retry.js'
// #3727: the PAYMENT-RESPONSE decoder the hosted outcome report reuses —
// it takes `transaction` (or its aliases) only and never surfaces `payer`.
// #4763: it lives in merchant-answer.ts, the leaf both sides can import.
export { parseMerchantSettlement } from './merchant-answer.js'
// #3888: the shared EIP-3009 nonce derivation (also on the edge surface).
export { deriveX402PaymentNonce, X402_PAYMENT_NONCE_TAG } from './x402-nonce.js'
export {
  resolveX402RetryTarget,
  isSecureX402RetryTarget,
  assertSecureX402RetryTarget,
  HavenInsecureRetryTargetError,
  INSECURE_RETRY_TARGET_CODE,
} from './x402-retry-target.js'
export type { X402RetryTarget } from './x402-retry-target.js'

export {
  MERCHANT_EGRESS_REFUSED_CODE,
  MERCHANT_EGRESS_RESPONSE_CAP_CODE,
  HOSTED_DISCOVERY_TIMEOUT_MS,
  HOSTED_EGRESS_TIMEOUTS,
  HOSTED_RESPONSE_BYTE_CAPS,
  HOSTED_MAX_GET_REDIRECTS,
  MerchantEgressRefusedError,
  MerchantEgressResponseCapError,
  assertPublicHttpsMerchantUrl,
  isPublicHttpsMerchantUrl,
  publicHttpsMerchantUrlRefusal,
  readBodyCapped,
  strictMerchantEgressPolicy,
} from './merchant-egress.js'
export type {
  MerchantEgressPolicy,
  MerchantEgressRefusalReason,
  MerchantEgressTimeouts,
  MerchantEgressUse,
} from './merchant-egress.js'

export {
  SWEEP_BASE_CHAIN_ID,
  SWEEP_BASE_USDC_ADDRESS,
  SWEEP_BASE_SEPOLIA_CHAIN_ID,
  SWEEP_BASE_SEPOLIA_USDC_ADDRESS,
  TRANSFER_WITH_AUTHORIZATION_TYPES,
  sweepUsdcAddress,
  sweepUsdcDomain,
  isSweepableChain,
  buildSweepTypedData,
  buildSweepAuthorizationMessage,
} from './sweep.js'

export type {
  SweepEip712Domain,
  SweepAuthorization,
  SweepExpectedAuth,
  SweepPreparation,
  SweepPrepareResponse,
  SweepSubmitResponse,
  SweepSubmitResult,
  SweepTypedData,
} from './sweep.js'
export {
  DIRECT_SIGN_CONTEXT_VERSION,
  TASK_SIGN_CONTEXT_VERSION,
  ENTRY_POINT_V07,
  HYBRID_DELEGATOR_DOMAIN_NAME,
  HYBRID_DELEGATOR_DOMAIN_VERSION,
  PACKED_USER_OPERATION_FIELDS,
  HavenUserOpBindingError,
  assertUserOpTypedDataBinding,
  isPackedUserOperationTypedData,
  packedUserOperationHash,
} from './userop-binding.js'

// #3283 (epic #3284): the signing-surface guard `signForData` and the signer share.
export { deriveDelegateAccountAddress } from './delegate-account.js'
export {
  HavenTypedDataRefusedError,
  TYPED_DATA_NOT_ALLOWED,
  assertBoundDirectPaymentUserOp,
} from './direct-payment-guard.js'
export { ROOT_AUTHORITY, verifySettlementChild, type SettlementChildExpectation } from './settlement-child.js'
export {
  MAX_TASK_BUDGET_TTL_SECONDS,
  isTaskChildTypedData,
  assertOwnTaskChild,
  assertOwnTaskBudgetCloseUserOp,
  hashDelegation,
  type TaskChildTypedData,
  type TaskChildExpectation,
  type TaskBudgetCloseExpectation,
} from './task-budget-guards.js'

// #1328: mpp.ts's demo challenge/proof helpers (parseMachinePaymentChallenge,
// parseMachinePaymentChallengeResponse, buildMachinePaymentIdempotencyKey,
// encodeMachinePaymentProof) are retired with the mpp_demo client surface.

export {
  encodeBase64Utf8,
  decodeBase64Utf8,
  encodeBase64Json,
  decodeBase64Json,
} from './base64.js'

export {
  MERCHANT_DISCOVERY_PATHS,
  DISCOVERY_MAX_BYTES,
  discoverMerchantMcpUrl,
  sameUrl,
} from './merchant-discovery.js'
