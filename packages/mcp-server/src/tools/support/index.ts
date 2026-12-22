/**
 * Shared hosted-MCP support — public surface for the #2807 facade and the
 * later capability slices (#2809–#2812).
 *
 * Import from HERE, never deep: `capability modules import shared support`
 * is a one-direction rule policed by `shared-helper-ownership.test.ts`, and a
 * barrel keeps that rule checkable against one path.
 */
export {
  atomicToDisplay,
  assertWithinMaxAmount,
  CAP_WARNING_TEXT,
  humanToAtomic,
  priceSelectedOption,
  QUOTE_EXPIRES_SOON_MS,
  quoteWarnings,
  readMaxAmountCap,
  requireSettleableSelection,
  resolveCapAtomic,
  type MaxAmountCap,
} from './cap-price.js'
export { getUsableCatalogMcpEntry, exampleArgumentsOf, plainHttpCatalogCall } from './catalog-entry.js'
export { delegationAllowanceBlock, type DelegationAllowanceBlock } from './allowance-block.js'
export {
  HostedToolError,
  isX402PaymentWindowExpired,
  normalizeError,
  paymentWindowExpiredError,
  paymentWindowExpiredErrorFor,
  runTool,
} from './errors.js'
export { buildAgentGuidance, buildPurchaseSummary, catchSettledReplay } from './guidance.js'
export {
  buildX402SigningContext,
  coerceJsonField,
  delegationSignFields,
  generateDirectIdempotencyKey,
  isMerchantEndpointMiss,
  parseMcpTransport,
  quoteMcpToolCall,
  serializeMcpTransport,
  submitErc7710WithExpiryMapping,
  submitSignatureWithExpiryMapping,
  withDiscoveryGuidance,
} from './mcp-context.js'
export {
  buildMcpToolQuoteResponse,
  isPendingApproval,
  resolveResumeState,
  wrongTool,
} from './quote-response.js'
export {
  SIGNER_CAPABILITY_KEY,
  TASK_BUDGET_MIN_SIGNER_VERSION,
  signerCompatibilityNotice,
  taskSignerCompatibilityNotice,
} from './signer-compat.js'

// #4872 part 2: checkout details on the hosted paid paths (pay tools, settle,
// and the plain-HTTP haven_submit).
export {
  checkoutDetailsAfterSubmit,
  checkoutDetailsBeforeSpend,
  checkoutDetailsBeforeSubmit,
  checkoutDetailsForFundedDelivery,
  checkoutDetailsWhilePending,
  refuseUnshareableCheckoutDetails,
  storedChallengeForSubmit,
  type SettleCheckoutDetails,
  type StoredCheckoutRequest,
} from './checkout-details.js'
