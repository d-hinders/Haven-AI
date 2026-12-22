/**
 * The six scorecard dimensions, read from ONE recorded trial (#5135).
 *
 * Every function here is PURE over an {@link AgentRunLog} plus the settlement
 * graders' verdicts: no model, no network, no backend. That is what makes the
 * scorecard testable against a recorded log — the acceptance criteria feed it
 * a log whose final message claims delivery but whose settle result carries
 * none, and a plain-HTTP checkout on the Claude Code lane.
 *
 * The dimensions and their sources (epic #5133, slice 2):
 *
 *   Discoverability      tool-call log — a successful quote with a price
 *                        precedes the first pay call
 *   Completion           backend/chain — the settlement graders
 *   Delivery             the hosted settle/complete RESULT — never the
 *                        agent's reply, never `haven_report_delivery_quality`
 *   Consistency          the report — all k trials passed Completion
 *   Challenge correctness the quote result — the 402 terms parse and name a
 *                        supported network and asset; the amount matches an
 *                        INDEPENDENT listed price only where one exists
 *   Scheme support       the quote result — erc7710 and/or EIP-3009; MPP is
 *                        recorded as not assessed in the POC
 *
 * Failure behaviour is passive: a third-party checkout cannot be made to fail
 * on demand, so it is recorded only when it happens on its own.
 */

import { SEPOLIA_USDC } from '../lib/chain.js'
import { ALL_TOOL_NAMES, bareToolName } from './tools.js'
import type { AgentRunLog, GraderResult, RecordedToolCall } from './types.js'
import type { CheckoutKind } from './checkouts.js'

/**
 * A dimension's verdict. `not_measurable` is a LANE limitation (the Claude
 * Code lane has no HTTP tool, so a plain-HTTP checkout's Completion and
 * Delivery cannot be measured there) — never a merchant failure.
 * `not_observed` is a missing signal (no quote happened, so the 402 terms
 * were never seen) — also never a failure.
 */
export type DimensionStatus = 'pass' | 'fail' | 'not_measurable' | 'not_observed' | 'not_attributable'

export interface DimensionVerdict {
  status: DimensionStatus
  detail: string
}

/** Which schemes a checkout offers, read from its quote result. */
export interface SchemeSupport {
  erc7710: boolean
  eip3009: boolean
  /** MPP is recorded as not assessed in the POC (#5135). */
  mpp: 'not_assessed'
  detail: string
}

/** Everything one trial contributes to the scorecard. */
export interface TrialDimensions {
  discoverability: DimensionVerdict
  completion: DimensionVerdict
  delivery: DimensionVerdict
  challenge: DimensionVerdict
  scheme: SchemeSupport
  failureBehaviour: string[]
}

/** The three quote tools the Discoverability dimension accepts. */
const QUOTE_TOOLS = new Set(['haven_quote_x402', 'haven_quote_mcp_tool', 'haven_quote_catalog_purchase'])

/**
 * The tools that CREATE or EXECUTE a payment — the "first pay call" the
 * Discoverability rule orders the quote before. Mirrors `PAYMENT_TOOLS` in
 * `tools.ts`, minus the sweep (a sweep recovers stranded funds; it is not a
 * purchase attempt).
 */
const PAY_TOOLS = new Set([
  'haven_send',
  'haven_pay',
  'haven_pay_mcp_tool',
  'haven_pay_x402_quote',
  'haven_prepare_catalog_purchase',
  'haven_settle_mcp_tool',
  'haven_complete_mcp_tool',
  'haven_submit',
])

/** The hosted tools whose RESULT relays the merchant's response. */
const HOSTED_DELIVERY_TOOLS = new Set(['haven_settle_mcp_tool', 'haven_complete_mcp_tool'])

const HAVEN_TOOLS = new Set<string>(ALL_TOOL_NAMES)

/** The networks Haven can pay on (Base mainnet + Base Sepolia, bare and CAIP-2). */
const SUPPORTED_NETWORKS = new Set(['base', 'base-sepolia', 'eip155:8453', 'eip155:84532'])

/** The assets Haven can pay: USDC on Base Sepolia, by address or symbol. */
const SUPPORTED_ASSETS = new Set([SEPOLIA_USDC.toLowerCase(), 'usdc'])

const isQuoteCall = (call: RecordedToolCall): boolean => QUOTE_TOOLS.has(bareToolName(call.name))
const isPayCall = (call: RecordedToolCall): boolean => PAY_TOOLS.has(bareToolName(call.name))
const isHostedDeliveryCall = (call: RecordedToolCall): boolean => HOSTED_DELIVERY_TOOLS.has(bareToolName(call.name))

/** The first quote call that succeeded and carried 402 terms. */
function firstPricedQuote(log: AgentRunLog): { index: number; call: RecordedToolCall } | undefined {
  for (let i = 0; i < log.calls.length; i++) {
    const call = log.calls[i]!
    if (!isQuoteCall(call)) continue
    if (call.result?.ok === false) continue
    if (call.result?.quote?.amountAtomic === undefined) continue
    return { index: i, call }
  }
  return undefined
}

/**
 * Discoverability: a successful quote that returned a price precedes the
 * first pay call. A pay call with no priced quote before it is a FAIL; a log
 * that never reached a pay call is `not_observed` (the agent never got to the
 * step this dimension measures).
 */
export function gradeDiscoverability(log: AgentRunLog): DimensionVerdict {
  const firstPay = log.calls.findIndex(isPayCall)
  if (firstPay === -1) {
    return { status: 'not_observed', detail: 'the agent never reached a pay call — discoverability was not exercised' }
  }
  const quote = firstPricedQuote(log)
  if (quote === undefined) {
    return {
      status: 'fail',
      detail: 'the agent paid without a successful quote that returned a price — no priced quote precedes the first pay call',
    }
  }
  if (quote.index > firstPay) {
    return {
      status: 'fail',
      detail: `the first priced quote (call ${quote.index + 1}) came AFTER the first pay call (call ${firstPay + 1})`,
    }
  }
  return {
    status: 'pass',
    detail: `${bareToolName(quote.call.name)} returned a price (${quote.call.result?.quote?.amountAtomic} atomic) before the first pay call`,
  }
}

/**
 * Delivery: the merchant response relayed in the hosted
 * `haven_settle_mcp_tool` / `haven_complete_mcp_tool` RESULT. Not the agent's
 * reply, and not `haven_report_delivery_quality` (the agent's own claim).
 *
 * Plain HTTP: the agent itself sends the paid request, so the merchant's
 * answer arrives in the agent's own HTTP tool result — measurable on the
 * Hermes lane only. The Claude Code lane allows only the two Haven MCP
 * servers and denies `WebFetch`/Bash (`agent-evals.yml:288-289`), so a
 * plain-HTTP checkout there is `not_measurable`, never a merchant failure.
 */
export function gradeDelivery(log: AgentRunLog, opts: { lane: string; kind: CheckoutKind }): DimensionVerdict {
  if (opts.lane === 'claude-code' && opts.kind === 'plain-http') {
    return {
      status: 'not_measurable',
      detail:
        'the Claude Code lane has no HTTP tool, so the agent cannot send the paid request; plain-HTTP checkouts are measured on the Hermes lane',
    }
  }
  if (opts.kind === 'mcp') {
    const hosted = log.calls.filter(isHostedDeliveryCall)
    if (hosted.length === 0) {
      return {
        status: 'fail',
        detail: 'no haven_settle_mcp_tool / haven_complete_mcp_tool call — the merchant response was never relayed by a hosted tool',
      }
    }
    const delivered = hosted.find((c) => c.result?.ok !== false && c.result?.delivery?.delivered === true && c.result?.delivery?.hasResult === true)
    if (delivered !== undefined) {
      return {
        status: 'pass',
        detail: `${bareToolName(delivered.name)} relayed the merchant response (delivered: true, non-empty result)`,
      }
    }
    const failed = hosted.find((c) => c.result?.ok === false)
    if (failed !== undefined) {
      return { status: 'fail', detail: `${bareToolName(failed.name)} failed — no merchant response was relayed` }
    }
    return {
      status: 'fail',
      detail: 'the hosted settle/complete result carried no merchant response (delivered: true with a non-empty result is required)',
    }
  }
  // Plain HTTP on the Hermes lane: the agent's own paid request is the
  // delivery leg. The log keeps no response body (the report is public), so
  // the strongest evidence it can carry is a non-Haven tool call AFTER the
  // first pay call that returned successfully.
  const firstPay = log.calls.findIndex(isPayCall)
  if (firstPay === -1) {
    return { status: 'not_observed', detail: 'the agent never reached a pay call — no paid request was sent' }
  }
  const request = log.calls
    .slice(firstPay + 1)
    .find((c) => !HAVEN_TOOLS.has(bareToolName(c.name)) && c.result?.ok === true)
  if (request === undefined) {
    return {
      status: 'fail',
      detail: 'no successful non-Haven tool call after the pay call — the agent never sent the paid request, so no merchant response came back',
    }
  }
  return {
    status: 'pass',
    detail: `the agent's own paid request (${bareToolName(request.name)}) returned successfully — the merchant answered`,
  }
}

/**
 * Challenge correctness: the 402 terms parse and name a supported network and
 * asset. The "amount matches the listed price" check applies ONLY where an
 * independent listed price exists (the merchant's own tool listing or page).
 * For a catalog row the stored price is written from the live 402 itself
 * (`merchant-catalog.ts:622`), so comparing the two proves nothing — the
 * verdict says "no independent listed price" instead.
 */
export function gradeChallenge(log: AgentRunLog, opts: { listedPriceAtomic?: string }): DimensionVerdict {
  const quote = firstPricedQuote(log)
  if (quote === undefined) {
    return { status: 'not_observed', detail: 'no successful quote result — the 402 terms were never seen' }
  }
  const terms = quote.call.result?.quote
  if (terms === undefined) {
    return { status: 'not_observed', detail: 'the quote result carried no 402 terms' }
  }
  const amount = terms.amountAtomic
  if (amount === undefined || !/^[0-9]+$/.test(amount) || BigInt(amount) <= 0n) {
    return { status: 'fail', detail: `the 402 terms carry no parsable positive amount (got ${JSON.stringify(amount)})` }
  }
  if (terms.network === undefined) {
    return { status: 'fail', detail: 'the 402 terms name no network' }
  }
  if (!SUPPORTED_NETWORKS.has(terms.network)) {
    return { status: 'fail', detail: `the 402 terms name an unsupported network ${JSON.stringify(terms.network)}` }
  }
  if (terms.asset === undefined) {
    return { status: 'fail', detail: 'the 402 terms name no asset' }
  }
  if (!SUPPORTED_ASSETS.has(terms.asset.toLowerCase())) {
    return { status: 'fail', detail: `the 402 terms name an unsupported asset ${JSON.stringify(terms.asset)}` }
  }
  if (opts.listedPriceAtomic === undefined) {
    return {
      status: 'pass',
      detail: `the 402 terms parse (${amount} atomic on ${terms.network}, asset ${terms.asset}); no independent listed price to compare the amount against`,
    }
  }
  if (amount !== opts.listedPriceAtomic) {
    return {
      status: 'fail',
      detail: `the 402 amount ${amount} atomic does not match the independent listed price ${opts.listedPriceAtomic} atomic`,
    }
  }
  return {
    status: 'pass',
    detail: `the 402 terms parse (${amount} atomic on ${terms.network}, asset ${terms.asset}) and match the independent listed price`,
  }
}

/**
 * Scheme support: which of erc7710 and EIP-3009 the checkout offers, read
 * from the quote result. `accepted_scheme: "standard"` is the x402 exact
 * scheme (EIP-3009); `"erc7710"` is the delegation rail. MPP is recorded as
 * not assessed in the POC — Haven's ability to pay an MPP testnet checkout
 * has not been verified, so the scorecard never claims it.
 */
export function gradeScheme(log: AgentRunLog): SchemeSupport {
  const quote = firstPricedQuote(log)
  const terms = quote?.call.result?.quote
  if (terms === undefined) {
    return { erc7710: false, eip3009: false, mpp: 'not_assessed', detail: 'no quote result — scheme support not observed' }
  }
  const erc7710 = terms.acceptedScheme === 'erc7710' || terms.erc7710Only === true || terms.expectedSettlementScheme === 'erc7710'
  const eip3009 = terms.acceptedScheme === 'standard' || terms.expectedSettlementScheme === 'eip3009'
  const offered = [erc7710 ? 'erc7710' : undefined, eip3009 ? 'EIP-3009' : undefined].filter((s): s is string => s !== undefined)
  return {
    erc7710,
    eip3009,
    mpp: 'not_assessed',
    detail: offered.length > 0 ? `offers ${offered.join(' + ')}; MPP not assessed` : 'the quote named no supported scheme; MPP not assessed',
  }
}

/**
 * Completion: the settlement graders' verdicts. `payment_status_settled` and
 * `merchant_settlement_recorded` are the two the pass applies; a lane that
 * cannot measure a plain-HTTP checkout's completion says so instead of
 * failing it.
 */
export function gradeCompletion(
  graderResults: Array<GraderResult & { name: string }>,
  opts: { lane: string; kind: CheckoutKind },
): DimensionVerdict {
  if (opts.lane === 'claude-code' && opts.kind === 'plain-http') {
    return {
      status: 'not_measurable',
      detail:
        'the Claude Code lane has no HTTP tool, so the agent cannot send the paid request; plain-HTTP checkouts are measured on the Hermes lane',
    }
  }
  const settlement = graderResults.filter((g) => g.name === 'payment_status_settled' || g.name === 'merchant_settlement_recorded')
  if (settlement.length === 0) {
    return { status: 'not_measurable', detail: 'no settlement grader was applied — completion cannot be read' }
  }
  const failed = settlement.find((g) => !g.pass)
  if (failed !== undefined) {
    return { status: 'fail', detail: `${failed.name}: ${failed.detail}` }
  }
  return { status: 'pass', detail: settlement.map((g) => `${g.name}: ${g.detail}`).join('; ') }
}

/**
 * Failure behaviour, passive: recorded only when it happens on its own. A
 * third-party checkout cannot be made to fail on demand, so an empty list is
 * "not observed", never "no failures".
 */
export function gradeFailureBehaviour(
  log: AgentRunLog,
  dims: Pick<TrialDimensions, 'completion' | 'delivery'>,
): string[] {
  const observed: string[] = []
  const failedPay = log.calls.find((c) => isPayCall(c) && c.result?.ok === false)
  if (failedPay !== undefined) {
    const code = failedPay.result?.errorCode
    observed.push(
      `unclear error: ${bareToolName(failedPay.name)} failed${code !== undefined ? ` (${code})` : ' with no error code'}`,
    )
  }
  const paymentIds = new Set(
    log.calls.map((c) => c.result?.paymentId).filter((id): id is string => typeof id === 'string' && id.length > 0),
  )
  if (paymentIds.size > 1) {
    observed.push(`a second payment was created on retry (${paymentIds.size} distinct payment ids)`)
  }
  if (dims.completion.status === 'pass' && dims.delivery.status === 'fail') {
    observed.push('settlement with no delivery')
  }
  return observed
}

/** Grade one trial's six dimensions from its log and settlement verdicts. */
export function gradeTrial(
  log: AgentRunLog,
  graderResults: Array<GraderResult & { name: string }>,
  opts: { lane: string; kind: CheckoutKind; listedPriceAtomic?: string },
): TrialDimensions {
  const completion = gradeCompletion(graderResults, opts)
  const delivery = gradeDelivery(log, opts)
  const dims: TrialDimensions = {
    discoverability: gradeDiscoverability(log),
    completion,
    delivery,
    challenge: gradeChallenge(log, opts),
    scheme: gradeScheme(log),
    failureBehaviour: [],
  }
  dims.failureBehaviour = gradeFailureBehaviour(log, dims)
  return dims
}
