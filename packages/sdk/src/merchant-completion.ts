import {
  actualPaidHeaderBlockBytes,
  HEADER_BLOCK_CEILING_BYTES,
  withCheckoutDetailsHeader,
  X_CHECKOUT_DETAILS_HEADER,
} from './checkout-details.js'
import {
  AgentPaymentNextAction,
  AgentPaymentPhase,
  HavenApiError,
  HavenPaymentStateError,
  HavenZeroSettlementHashError,
} from './types.js'
import type {
  PaymentStatusResult,
  X402PaymentRequired,
  X402Receipt,
} from './types.js'
import {
  captureMerchantResponse,
  McpMerchantTransport,
} from './mcp-merchant-transport.js'
import type { CapturedMerchantResponse } from './mcp-merchant-transport.js'
import {
  X402_RETRY_REJECTED_STATUS,
  mcpSettlementFromToolResult,
} from './mcp-merchant-transport.js'
import { x402PaymentHeaderNamesFor, x402PaymentHeaderNamesSent, x402PaymentHeaderSchemeOf } from './x402.js'
import { decidePostFundingMerchantAnswer, parseProtocolReceiptHeader } from './merchant-answer.js'
import {
  MERCHANT_CALL_FAILED_STATUS,
  merchantAnswerNotADeliveryFor,
  merchantCallFailedAfterSettlementFor,
  type MerchantCallFailedAfterSettlement,
  type MerchantCallFailedCode,
} from './merchant-call-failed.js'
import { SIGN_IN_WITH_X_HEADER, retrySettledCall, type SettledCallRetryResult } from './settled-call-retry.js'
import { privateKeyToAccount } from 'viem/accounts'
// #4763: the two receipt parsers live in merchant-answer.ts now — the leaf both
// sides can import — so this module's export surface is unchanged while the
// runtime cycle between the two files is gone.
export { parseMerchantSettlement, parseProtocolReceiptHeader } from './merchant-answer.js'
import { buildExplorerUrl, x402PayerAddress } from './x402-protocol.js'
import { paymentStateStatusCode } from './payment-state.js'
import { decodeBase64Json } from './base64.js'
import { MerchantEgressRefusedError } from './merchant-egress.js'
import { X_TAX_DECLARATION_HEADER, withTaxDeclarationHeader, type TaxDeclarationHeaderResolver } from './client-tax-declaration.js'

/**
 * Merchant delivery and the evidence trail behind it (#1620, epic #1613).
 *
 * Where `mcp-merchant-transport.ts` (#1616) owns the wire — timeouts,
 * sessions, SSE framing — this module owns what has to be TRUE around a
 * merchant call once a payment exists: which wallet the merchant should see,
 * what the payment's live state permits, and what gets written down
 * afterwards.
 *
 * The reporting is deliberately best-effort and deliberately asymmetric. A
 * merchant that REJECTS a retry after Haven already moved money is a
 * reconciliation event and is recorded as one; a merchant that accepts is
 * evidence, plus its own receipt when it offers one. Neither write may ever
 * change the caller-visible outcome — the resource is already paid for, and
 * an exception thrown from bookkeeping would turn a completed payment into a
 * reported failure. That is why every one of these swallows.
 *
 * Scheme-neutral by construction: it is handed a receipt or a payment id and
 * never asks how the money moved, which is what lets the #1508 no-funding-leg
 * path through the same door as the 3009 path.
 *
 * Internal to `HavenClient`. Exported for direct tests and composition only.
 */

/** #2292: what an agent says a merchant answered to a retry Haven did not make. */
export type X402MerchantOutcome =
  | 'accepted'
  | 'rejected'
  /**
   * #5199: the merchant took the payment and the call it paid for was not
   * delivered: a 200 whose body says so (`merchantCallFailedAfterSettlementFor`).
   */
  | 'call_failed'

/** #2292: what Haven wrote down for such a report. */
export interface X402MerchantOutcomeReport {
  paymentId: string
  outcome: X402MerchantOutcome
  /** Haven's own funding tx for this payment — the anchor, never caller-supplied. */
  txHash: string
  /** Haven's own recorded resource URL — likewise never caller-supplied. */
  resourceUrl: string
  recorded: 'reconciliation_event' | 'evidence'
  /**
   * #4552: the merchant's own reason for refusing, as a code — the parse
   * result, merchant-claimed and never something Haven verified. Present on a
   * rejected report only (the code, or `null` when the body carried none).
   */
  merchantReportedError?: string | null
  /**
   * #5198: the merchant's pre-payment check code, when the reported answer is
   * a merchant kit check refusal (`merchantCheckRefusalFor`), else `null`.
   * Present on a rejected report only. From the closed set, never other text
   * of the body the agent relayed.
   */
  merchantCheckRefusal?: MerchantCheckRefusalCode | null
  /**
   * #5199: the merchant's own code for why the paid call was not delivered.
   * Present on a `call_failed` report only. From the closed set, never other
   * text of the body the agent relayed.
   */
  merchantCallFailed?: MerchantCallFailedCode
}

const MERCHANT_BODY_SNIPPET_LIMIT = 1000

/** #5199: the reconciliation event for a payment the merchant took and whose call failed. */
export const MERCHANT_CALL_FAILED_EVENT_TYPE = 'merchant_call_failed_after_settlement'

/**
 * #5241: the `error_code` of the refusal of an `accepted` report whose answer
 * is not a delivery. The hosted report tool maps it by this code.
 */
const MERCHANT_ANSWER_NOT_A_DELIVERY_CODE = 'merchant_answer_not_a_delivery'

/**
 * #5199: what the event carries. Only values from the classifier's closed
 * result: the merchant's body itself is not stored, since it can carry a
 * sign-in challenge and other text Haven has no use for on this record.
 */
function merchantCallFailedDetails(
  resourceUrl: string,
  merchantStatus: number,
  callFailed: MerchantCallFailedAfterSettlement,
  reportedBy: 'sdk_paid_request' | 'agent_manual_retry',
): Record<string, unknown> {
  return {
    resource_url: resourceUrl,
    retry_status: merchantStatus,
    reported_by: reportedBy,
    merchant_reported_error: callFailed.code,
    merchant_settlement_tx_hash_claimed: callFailed.settlementTxHash,
    merchant_forwards_left_claimed: callFailed.forwardsLeft,
  }
}

/**
 * #4552: the shape of a merchant-reported reason CODE.
 *
 * x402 merchants have started saying WHY they refused a paid request. A
 * verify-stage refusal returns `{"error": "<reason>"}` in the 402 body
 * (x402-foundation/x402#3795 for the TypeScript core and express, #3882 for
 * Go), where the reason is the facilitator's `invalidReason` — a snake_case
 * code such as `invalid_exact_evm_non_canonical_signature`. A stock
 * settlement failure returns an EMPTY body and carries the reason only in the
 * `PAYMENT-RESPONSE` header (`errorReason`); merchants from before #3795
 * carry it only in `PAYMENT-REQUIRED` (`error`). The same `error` field
 * sometimes holds a sentence instead of a code ("No matching payment
 * requirements", a thrown message), so a value is accepted only when it looks
 * like one. The longest code in @x402/core and evm 2.29 is 63 characters.
 */
const MERCHANT_REASON_CODE = /^[a-z0-9_]{1,64}$/

function reasonCodeOf(value: unknown): string | null {
  return typeof value === 'string' && MERCHANT_REASON_CODE.test(value) ? value : null
}

/** The `error` of a JSON-object body, when it is a code. Never throws. */
function reasonCodeFromBody(body: string | null | undefined): string | null {
  if (!body) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    // Non-JSON, or a body cut off mid-object — the snippet limit truncates.
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  return reasonCodeOf((parsed as { error?: unknown }).error)
}

/** One base64-JSON merchant header's named field, when it is a code. Never throws. */
function reasonCodeFromHeader(
  headers: Record<string, string> | null | undefined,
  headerName: string,
  field: string,
): string | null {
  if (!headers) return null
  try {
    // Header names are case-insensitive. `captureMerchantResponse` lowercases
    // them, but a caller-built record need not.
    const key = Object.keys(headers).find((name) => name.toLowerCase() === headerName.toLowerCase())
    if (!key) return null
    const raw = headers[key]
    if (!raw) return null
    const decoded = decodeBase64Json<unknown>(raw)
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return null
    return reasonCodeOf((decoded as Record<string, unknown>)[field])
  } catch {
    // Undecodable base64 or JSON — a merchant header is untrusted input.
    return null
  }
}

/**
 * #4552: the merchant-reported reason code for a refusal, or `null`.
 *
 * The body is read FIRST and must be the UNTRUNCATED one (up to 4096
 * characters on the report path, the SDK's captured body on the retry paths):
 * a code cut at the snippet limit is not a code. When the caller holds the
 * merchant's headers, the reason falls back to `PAYMENT-RESPONSE.errorReason`
 * and then `PAYMENT-REQUIRED.error` — the two places a stock x402 merchant
 * puts it when the body is empty.
 *
 * TOTAL by contract: this runs inside `recordRetryRejected`'s swallowing
 * `try`, where a throw would silently drop the stranded-funds event. Every
 * failure path returns `null`.
 */
export function merchantReportedError(
  body: string | null | undefined,
  headers?: Record<string, string> | null,
): string | null {
  return (
    reasonCodeFromBody(body) ??
    reasonCodeFromHeader(headers, 'PAYMENT-RESPONSE', 'errorReason') ??
    reasonCodeFromHeader(headers, 'PAYMENT-REQUIRED', 'error')
  )
}

/**
 * #5198: the closed set of codes a merchant kit proxy gives when a product's
 * pre-payment check (#5184) refuses a request.
 */
export type MerchantCheckRefusalCode = 'not_found' | 'not_allowed' | 'unavailable'

const MERCHANT_CHECK_REFUSAL_CODES: readonly string[] = ['not_found', 'not_allowed', 'unavailable']

/** #5198: the status and the `error` the kit answers a check refusal with, before settlement. */
export const MERCHANT_CHECK_REFUSED_STATUS = 400
export const MERCHANT_CHECK_REFUSED_ERROR = 'sell_check_refused'

/**
 * #5198: is this merchant answer a pre-payment check refusal (#5184)? Returns
 * the merchant's code from the closed set, or `null` for every other answer.
 *
 * The shape is the kit's own, read from its error table (`docs/architecture/
 * 12-merchant-kit.md` § 8): `400 { error: 'sell_check_refused', code }`. One
 * classifier for every place a Haven buyer can meet it — the plain-HTTP quote,
 * the pay tool's probe, the agent-reported outcome and the SDK's own paid
 * retry — so they cannot drift.
 *
 * Narrow on purpose:
 *
 * - only status 400: a rate-limited check is `429 rate_limited` and is not a
 *   refusal of this target, and a settled payment's re-forward refusal is a
 *   200 under the paid wrapper, which is not a rejected purchase;
 * - only the exact `error`, and only a `code` in the closed set: an unknown
 *   code is not guessed at;
 * - nothing else is read. The body is the merchant's (on the report path it is
 *   relayed by the agent) and is untrusted, so the caller builds its message
 *   from the returned code alone.
 *
 * `body` is the parsed JSON or the raw text. TOTAL: never throws.
 */
export function merchantCheckRefusalFor(status: number, body: unknown): MerchantCheckRefusalCode | null {
  if (status !== MERCHANT_CHECK_REFUSED_STATUS) return null
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return null
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const { error, code } = parsed as { error?: unknown; code?: unknown }
  if (error !== MERCHANT_CHECK_REFUSED_ERROR) return null
  return typeof code === 'string' && MERCHANT_CHECK_REFUSAL_CODES.includes(code)
    ? (code as MerchantCheckRefusalCode)
    : null
}

/**
 * #5198: Haven's own words for each code. The merchant's message is never
 * repeated: these sentences are keyed on the closed-set code only.
 */
export function merchantCheckRefusalMeaning(code: MerchantCheckRefusalCode): string {
  return code === 'not_found'
    ? 'the target of this request does not exist at the merchant'
    : code === 'not_allowed'
      ? 'the target of this request may not buy this product'
      : "the merchant's own check did not answer"
}

/**
 * #5198: said beside a check refusal met on a PAID request. The answer is the
 * merchant's (on the report path, relayed by the agent) and Haven has not read
 * the chain, so this states what a kit does and says it is unverified: it never
 * asserts that nothing settled. The verify-then-sweep guidance follows it.
 */
export const MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE =
  'A merchant kit answers this before it verifies or settles a payment; Haven has not verified that.'

/**
 * #5198: what a Haven buyer's agent is told when the check refused BEFORE any
 * payment existed (the quote, or the pay tool's own unpaid request). One
 * source for the hosted tools and the local runtime, which do not import each
 * other, so the two answers cannot drift.
 *
 * `unavailable` is "try again later" and is the only code that is worth a new
 * quote; `not_found` and `not_allowed` are final for this target.
 */
export function merchantCheckRefusalBeforePayment(code: MerchantCheckRefusalCode): {
  message: string
  nextToolOmittedReason: string
  retryLater: boolean
} {
  const retryLater = code === 'unavailable'
  return {
    message:
      `The merchant refused this request before asking for payment (code: ${code}): ` +
      `${merchantCheckRefusalMeaning(code)}. ` +
      'This call created no payment and funded nothing, so it left nothing to recover. ' +
      (retryLater
        ? 'Try again later; tell the user if it keeps happening.'
        : 'This is final for this target: do not retry the same request. Tell the user which code the merchant gave.'),
    nextToolOmittedReason: retryLater
      ? "the merchant's own check did not answer; this call created nothing, so re-quote later"
      : "the merchant's own check refused this target; this call created nothing, and the same request would be refused again",
    retryLater,
  }
}

/**
 * Evidence-report retry policy for a RETRYABLE refusal (#2117).
 *
 * The backend already distinguishes two refusals on `POST
 * /machine-payments/evidence` and says so in the status code: `503`
 * (`settlement_unobservable`) means "the chain could not be read, or the
 * settlement is not mined yet — report it again", and `409` means "that is a
 * settled no". The SDK discarded that distinction in a bare `catch {}`,
 * treating both as best-effort silence — so on erc7710, where the reported hash
 * is the ONLY thing that produces an evidence row, a transaction that simply
 * had not been mined yet at report time meant the payment never reached the
 * user's books at all.
 *
 * Bounded, and terminal on anything that is not a 503: a retry loop against a
 * settled no is just noise, and the total wait has to stay far under any
 * caller's patience because the paid resource is already in hand. Four attempts
 * over ~7s of backoff covers the mine-latency case this exists for without ever
 * becoming a reason a completed payment feels slow.
 */
const EVIDENCE_RETRY_DELAYS_MS = [1_000, 2_000, 4_000]

/** The backend's retryable refusal — see `modules/mpp/evidence.ts`. */
const EVIDENCE_RETRYABLE_STATUS = 503

/**
 * #3764: the settlement shape the backend's eip3009 branch verifies — `0x` +
 * exactly 64 hex characters. `parseMerchantSettlement` returns whatever string
 * the receipt named, so a settlement report is gated on this before any post:
 * a malformed value would only ever come back refused, and the funding
 * report's anchor is never re-shaped to fit. Same recognizer the hosted
 * tools' strict schemas declare (`contracts.ts`) and `plain-http-x402.ts`
 * applies to a caller-supplied hash.
 */
export function isWellFormedSettlementTxHash(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hash)
}

export type PaymentPoster = <T>(path: string, body: Record<string, unknown>) => Promise<T>
export type PaymentStatusReader = (paymentId: string) => Promise<PaymentStatusResult>
export type AgentReader = () => Promise<{ delegateAddress?: string }>

export interface MerchantCompletionOptions {
  post: PaymentPoster
  merchantTransport: McpMerchantTransport
  getPaymentStatus: PaymentStatusReader
  getAgent: AgentReader
  delegateAddress: string | undefined
  x402Wallet: string | undefined
  /**
   * #3427: resolve the buyer-side `X-Tax-Declaration` header value for the
   * paid EIP-3009 retry, or `undefined` to proceed without it (content
   * unavailable, endpoint absent, erc7710 scheme). The CLIENT wires this
   * only when it holds a delegate key — the hosted, keyless
   * `completeX402MerchantCall` path never sets it, so the header cannot
   * reach the merchant from a process with no signing key.
   */
  getTaxDeclarationHeader?: TaxDeclarationHeaderResolver
  /**
   * The agent's local delegate key, present ONLY on the local client. The
   * hosted, keyless path leaves both this and the resolver unset, so no
   * declaration can be resolved, let alone signed, without the key that
   * signs the payment authorization itself.
   */
  delegateKey?: string | undefined
  /** Injectable only so tests do not spend the real backoff. */
  sleep?: (ms: number) => Promise<void>
}

export class MerchantCompletion {
  private readonly post: PaymentPoster
  private readonly merchantTransport: McpMerchantTransport
  private readonly getPaymentStatus: PaymentStatusReader
  private readonly getAgent: AgentReader
  private readonly delegateAddress: string | undefined
  private readonly x402Wallet: string | undefined
  private readonly getTaxDeclarationHeader: TaxDeclarationHeaderResolver | undefined
  private readonly delegateKey: string | undefined
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options: MerchantCompletionOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.post = options.post
    this.merchantTransport = options.merchantTransport
    this.getPaymentStatus = options.getPaymentStatus
    this.getAgent = options.getAgent
    this.delegateAddress = options.delegateAddress
    this.x402Wallet = options.x402Wallet
    this.getTaxDeclarationHeader = options.getTaxDeclarationHeader
    this.delegateKey = options.delegateKey
  }

  async retryRequest(
    url: string,
    initialInit: RequestInit | undefined,
    paymentRequired: X402PaymentRequired,
    receipt: X402Receipt,
    /**
     * #4872: the checkout-details answer the caller decided BEFORE the payment
     * was authorised (`resolveCheckoutDetails`), or `undefined` for none.
     * Attached here, after any captured-request snapshot, so it never lands in
     * a resume state, a Haven-API body or the payment payload.
     */
    checkoutDetailsHeader?: string,
  ): Promise<Response> {
    if (!receipt.accepted) {
      throw HavenApiError.deterministic('No accepted x402 option was recorded for payment retry', 500)
    }
    if (!receipt.paymentHeader) {
      throw HavenApiError.deterministic('No x402 payment header was returned for payment retry', 500)
    }

    // #3427: the buyer-side tax declaration rides the PAID retry only, and
    // only on the EIP-3009 scheme. The scheme is read from the payload
    // (`x402PaymentHeaderSchemeOf` → `isErc7710Option` on the decoded
    // `accepted` entry, the same predicate the header-name rule uses), never
    // from how many names the header goes out under: since #4754 a v2
    // EIP-3009 payload is sent under ONE name, and counting names would read
    // it as erc7710 and silently drop the declaration. Resolution happens here — the one
    // seam `fetch`, `payX402Quote` and `resumeX402Payment` all reach — with
    // a resolved `undefined` (not available / older backend / erc7710)
    // meaning the retry proceeds exactly as before. The header is attached
    // to the caller's `init` AFTER any captured-request snapshot was taken,
    // so it never lands in a resume state, a Haven-API body, or the payment
    // payload: `deliverPayment` forwards `init.headers` verbatim to the
    // merchant, and nothing else reads them.
    let retryInit = initialInit
    if (this.getTaxDeclarationHeader && this.delegateKey) {
      const isEip3009 = x402PaymentHeaderSchemeOf(receipt.paymentHeader) === 'eip3009'
      if (isEip3009) {
        // A refusal thrown by the builder (content not exactly the local
        // shape, an unnamable network, a bad key) propagates as the signing
        // error it is — the payment aborts loudly rather than proceeding
        // with a declaration that failed its guard.
        const resolved = await this.getTaxDeclarationHeader({
          accepted: receipt.accepted,
          delegateKey: this.delegateKey,
        })
        retryInit = withTaxDeclarationHeader(initialInit, resolved.header)
      } else {
        // Not EIP-3009 (erc7710): never resolve, and never leave a stale
        // header the caller's own init might already carry.
        retryInit = withTaxDeclarationHeader(initialInit, undefined)
      }
    }

    // #4872: the checkout-details answer, decided before authorisation. The
    // safety net re-checks the ACTUAL block now that the payment header is
    // known: one that would exceed the 16 KB header ceiling is not sent (the
    // merchant would answer 431 after funding). The answer is dropped, never
    // the payment header; a required field was already checked against the
    // conservative estimate before any money moved.
    if (checkoutDetailsHeader !== undefined) {
      const headers = new Headers(retryInit?.headers)
      for (const name of x402PaymentHeaderNamesFor(receipt.paymentHeader)) headers.delete(name)
      headers.delete(X_CHECKOUT_DETAILS_HEADER)
      const fits =
        actualPaidHeaderBlockBytes({
          headers,
          paymentHeader: receipt.paymentHeader,
          paymentHeaderNames: x402PaymentHeaderNamesFor(receipt.paymentHeader),
          answerHeader: checkoutDetailsHeader,
        }) <= HEADER_BLOCK_CEILING_BYTES
      if (!fits) {
        // Names and sizes only, never a value (§6).
        process.stderr.write(
          `[haven-sdk] checkout details: outcome=dropped_over_budget bytes=${checkoutDetailsHeader.length} at=paid_request\n`,
        )
      }
      retryInit = withCheckoutDetailsHeader(retryInit, fits ? checkoutDetailsHeader : undefined)
    }

    // 5. Retry with a merchant-verifiable x402 EIP-3009 payment header.
    // #3171: if the merchant's session is gone (expired, or it restarted
    // between the challenge and this retry) and it SAYS nothing was settled,
    // re-initialize and resend the same header once instead of reporting a
    // 404 as a rejection after funding.
    let retryResponse: Response
    try {
      retryResponse = await this.merchantTransport.deliverPaymentRecoveringSession(
        url,
        retryInit,
        receipt.paymentHeader,
        () => this.merchantTransport.initialize(url, initialInit),
      )
    } catch (err) {
      // #4257: a redirect refused AFTER the paid request was sent. The payment
      // reached the merchant at `url` and nothing came back: the funded,
      // undelivered state (#1300), recorded and re-thrown with the payment it
      // belongs to so the caller can never read it as "nothing happened".
      if (err instanceof MerchantEgressRefusedError && !err.beforeRequest) {
        throw await this.paidDeliveryInterrupted(err, url, receipt, receipt.paymentHeader, retryInit?.body != null)
      }
      throw err
    }

    return this.concludePaidAnswer(retryResponse, paymentRequired, receipt, { url, init: retryInit })
  }

  /**
   * What the merchant answered to a paid request, and what Haven records for
   * it. `resend`, when given, is how to send that same request again: it is
   * what allows ONE round of the #5199 retry for a settled payment whose call
   * failed. The answer of that retry is concluded without it, so a retry can
   * never start another.
   */
  private async concludePaidAnswer(
    retryResponse: Response,
    paymentRequired: X402PaymentRequired,
    receipt: X402Receipt,
    resend?: { url: string; init: RequestInit | undefined },
    /**
     * Set when `retryResponse` is the answer of a #5199 retry: the first
     * answer, the 200 that said the call failed. If the retry's answer turns
     * out not to be a delivery after all, THIS is what the caller gets, and
     * nothing more is recorded.
     */
    firstFailedAnswer?: Response,
  ): Promise<Response> {
    // `retryRequest` refused, before anything was sent, a receipt with no
    // payment header, so this cannot be reached without one. Restated for the
    // type only: no second error site, and nothing to record without a header.
    if (!receipt.paymentHeader) return retryResponse
    // #3118: a profile merchant refuses under HTTP 200 with an `isError: true`
    // payment-required tool result or a `_meta["x402/payment-response"]` of
    // `success: false` (#3155 review B2 — the same two signals the hosted
    // completion reads). Either is a rejection after funding exactly like a
    // non-2xx answer; the thrown status is 402 (what the merchant said
    // in-band) while the captured `merchant_status` keeps the real 200.
    // NOT gated on the request body (#3155 review r6): this read runs AFTER
    // the funding leg moved money, and a merchant that mixes dialects (HTTP-402
    // challenge, profile-style refusal on the paid answer) must still be seen.
    // The content-type gate inside readToolResult keeps binary/streaming paid
    // resources unbuffered — that gate stays HERE, per caller (#4120 D2).
    const toolResult = retryResponse.ok ? await this.merchantTransport.readToolResult(retryResponse) : undefined
    const metaSettlement = toolResult ? mcpSettlementFromToolResult(toolResult) : undefined
    const headerReceipt = retryResponse.headers.get('PAYMENT-RESPONSE')
    // #4120: the verdict, the settlement hash and the protocol receipt are the
    // ONE shared post-funding merchant-answer decision (`merchant-answer.ts`)
    // — the local hash rule (header transaction, falling back to the `_meta`
    // settlement's) is the rule both paths now use, per owner decision 1.
    const answer = decidePostFundingMerchantAnswer({
      toolResult,
      httpOk: retryResponse.ok,
      paymentResponseHeader: headerReceipt ?? undefined,
      metaSettlement,
    })
    const reportedSettlementTxHash = answer.settlementTxHash
    const inBandRejection = answer.inBandRejection
    // #5199: the answer of a retry that is a refusal after all (an in-band
    // tool error under a 2xx). The payment settled and its failed call is
    // already recorded, so this is NOT a rejection after funding: writing that
    // record would say the money is stranded on the delegate, beside a record
    // that says it is with the merchant. The caller gets the first answer.
    if (firstFailedAnswer && (!retryResponse.ok || inBandRejection)) return firstFailedAnswer
    if (!retryResponse.ok || inBandRejection) {
      const merchant = await captureMerchantResponse(retryResponse)
      await this.recordRetryRejected({
        rail: 'x402',
        paymentId: receipt.paymentId,
        txHash: receipt.txHash,
        resourceUrl: receipt.resourceUrl,
        merchant,
        details: {
          merchant_to: receipt.merchantTo,
          delegate_to: receipt.to,
        },
      })

      // #5198: a merchant kit check refusal (#5184) is named as itself, by its
      // closed-set code. The recovery guidance is unchanged, and the message
      // does not assert that nothing settled. Never an in-band rejection:
      // the kit answers a check refusal with HTTP 400.
      const checkRefusal = inBandRejection
        ? null
        : merchantCheckRefusalFor(merchant.merchant_status, merchant.merchant_body)
      throw new HavenApiError(
        'x402 retry failed after Haven funded the delegate wallet; reconciliation may be required. ' +
          (checkRefusal
            ? `The merchant's pre-payment check refused this request (code: ${checkRefusal}): ` +
              `${merchantCheckRefusalMeaning(checkRefusal)}. ${MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE} `
            : '') +
          // #4062: an answering merchant may still redeem its authorization
          // after refusing — verify-then-sweep, never a blind sweep.
          'The merchant may still settle late: check the payment status before sweeping the delegate.',
        inBandRejection ? X402_RETRY_REJECTED_STATUS : merchant.merchant_status,
        {
          marker: 'x402_retry_rejected_after_funding',
          ...(checkRefusal ? { merchant_check_refusal: checkRefusal } : {}),
          payment_id: receipt.paymentId,
          tx_hash: receipt.txHash,
          resource_url: receipt.resourceUrl,
          merchant_to: receipt.merchantTo,
          delegate_to: receipt.to,
          ...merchant,
        },
      )
    }

    // #5199: a 2xx that says "the payment settled and the call was not
    // delivered" is not an accepted delivery. It is recorded as its own state,
    // and the response is returned to the caller unchanged, as before: what
    // the caller sees does not change here, what Haven writes down does.
    //
    // Haven records the event only for a payment whose settlement it has
    // verified. When it does not record it (the node has not seen the
    // merchant's transaction yet, the event post failed, or the backend is
    // older), NOTHING is written in its place (owner decision 5 on #5199). The
    // accepted record would be the one false statement available here: it
    // says delivered, and once written it makes the event unrecordable. With
    // no record the payment reads as confirmed, with no `delivered`, while a
    // settlement gets recorded for it (the backend's settlement sweep), and
    // the event can still be recorded later. If none is recorded within the
    // grace window the status offers a retry; a resume cannot pay twice: it
    // re-signs the nonce derived from the payment id, which the merchant has
    // already used.
    //
    // This adds up to about 7 seconds to such a request: the settlement report
    // is retried while Haven answers that it cannot see the transaction yet.
    const callFailed = await this.merchantCallFailedIn(retryResponse, reportedSettlementTxHash)
    if (callFailed) {
      const recorded = await this.recordMerchantCallFailed({
        paymentId: receipt.paymentId,
        fundingTxHash: receipt.txHash,
        resourceUrl: receipt.resourceUrl,
        paymentHeader: receipt.paymentHeader,
        merchantStatus: retryResponse.status,
        callFailed,
      })
      // #5199 step 2: present the same payment again, with a proof, so the
      // buyer gets the call it paid for.
      //
      // - Only when Haven RECORDED the failed call, which it does only for a
      //   payment whose settlement it has verified. So the proof is signed for
      //   a payment Haven itself knows the merchant took, not on the merchant's
      //   word: a merchant that answers "settled, failed" without settling gets
      //   no signature.
      // - Only where this SDK holds the payer's key, and only once per paid
      //   request (`resend` is absent on the answer of a retry).
      // - A delivered retry is concluded like any delivered answer; the
      //   accepted record it writes closes the event recorded above.
      // - In every other case the caller gets THIS answer, the 200 that said
      //   the call failed, exactly as before the retry existed. Never the
      //   retry's own answer: a non-2xx handed out of here reads, to every
      //   caller, as "the paid request was refused", and the local tools act
      //   on that by paying again.
      const retried =
        resend && recorded ? await this.retrySettledCallFor(retryResponse, callFailed, receipt, resend) : null
      if (retried?.outcome === 'delivered') {
        return this.concludePaidAnswer(retried.response, paymentRequired, receipt, undefined, retryResponse)
      }
      return retryResponse
    }

    // The receipt the shared decision derived: the PAYMENT-RESPONSE header as
    // sent, or the `_meta` settlement re-encoded so the one existing decoder
    // reads both forms. Read before the rejection gate above (#4062) — reused
    // here, never re-read.
    const { protocolReceiptHeader, protocolReceiptHeaderName } = answer
    // The same settlement the gate saw: the header's parse, falling back to
    // the _meta transaction when the header carried none.
    const merchantSettlement = {
      settlementTxHash: reportedSettlementTxHash ?? null,
    }
    if (receipt.merchant && merchantSettlement.settlementTxHash) {
      receipt.merchant.settlementTxHash = merchantSettlement.settlementTxHash
      // #3638: an unknown chain has no explorer link — keep `null`, never `''`.
      receipt.merchant.settlementExplorerUrl =
        buildExplorerUrl(receipt.chainId, merchantSettlement.settlementTxHash) || null
    }

    await this.reportEvidence({
      paymentId: receipt.paymentId,
      rail: 'x402',
      txHash: receipt.txHash,
      resourceUrl: receipt.resourceUrl,
      merchantStatus: retryResponse.status,
      challengePayload: paymentRequired as unknown as Record<string, unknown>,
      selectedPayment: receipt.accepted as unknown as Record<string, unknown>,
      paymentProofHeaderName: x402PaymentHeaderNamesSent(receipt.paymentHeader),
      paymentProofHeader: receipt.paymentHeader,
      protocolReceiptHeaderName,
      protocolReceiptHeader,
    })

    // #3764: the funding report above anchors Haven's row on the FUNDING tx.
    // The merchant's OWN settlement transaction — parsed just above into the
    // local receipt — is a SECOND report through the same evidence endpoint,
    // so the backend's #3475 branch can verify the delegate → merchant
    // transfer and record it beside the funding hash. Gated like the hosted
    // path: well-formed, non-zero, and DIFFERENT from the funding hash in any
    // letter case (the backend compares case-insensitively — a checksummed
    // copy of the funding hash is not a settlement). The outcome is swallowed
    // by design (D1), exactly like the funding outcome on this path (#1620):
    // the local receipt already shows the settlement (above), and nothing
    // here may change the caller-visible result of a completed purchase.
    // #4215: unlike the hosted path (D2, one attempt), the LOCAL report is
    // retried while Haven answers `retryable` (503) — the qa-dev EIP-3009
    // legs showed the backend's node sees the merchant tx only seconds after
    // the funding confirm, and a swallowed one-shot 503 red the legs. The
    // reuse goes through `reportEvidence`, so the bounded
    // `EVIDENCE_RETRY_DELAYS_MS` schedule applies: four attempts over ~7 s,
    // well inside the legs' 45 s window. Any refusal — a 409, a proof-header
    // refusal, a validation error — ends the loop, exactly as everywhere else
    // this endpoint is called; so does a non-answer, which classes
    // `retryable` since #4470 but is not re-attempted inside the loop.
    const settlementCandidate = merchantSettlement.settlementTxHash
    if (
      settlementCandidate &&
      isWellFormedSettlementTxHash(settlementCandidate) &&
      !isZeroSettlementTxHash(settlementCandidate) &&
      settlementCandidate.toLowerCase() !== receipt.txHash.toLowerCase()
    ) {
      // #4061: WITH the header this retry sent — since #3925 it is the
      // nonce proof the backend records the settlement against, and a
      // settlement report without it is refused.
      // #4215: through `reportEvidence`, whose loop re-attempts while the
      // backend answers `retryable` (503) under the bounded
      // `EVIDENCE_RETRY_DELAYS_MS` schedule. The gate above already excluded
      // the zero marker, so — unlike the public `reportSettlementEvidence` —
      // this reuse adds NO throw path out of a completed purchase; every
      // failure answers an outcome that is swallowed (D1).
      await this.reportEvidence({
        paymentId: receipt.paymentId,
        rail: 'x402',
        txHash: settlementCandidate,
        ...settlementProofFields(receipt.paymentHeader),
      })
    }

    await this.reportMerchantReceipt(receipt.paymentId, retryResponse)

    return retryResponse
  }

  /**
   * #956: capture the merchant's OWN receipt when the paid response carries
   * one, and report it to Haven so the reporting feed can attach it next to
   * the Haven-generated payment evidence (#498). Two supported signals on the
   * paid response:
   *
   *   x-receipt-json: base64-encoded JSON receipt document (inline)
   *   x-receipt-url:  https URL to the receipt document (reference)
   *
   * Strictly best-effort: absence is the normal case, and no failure here may
   * ever affect the completed payment — the response is already paid for.
   */
  async reportMerchantReceipt(paymentId: string, response: Response): Promise<void> {
    try {
      const inlineB64 = response.headers.get('x-receipt-json')
      const url = response.headers.get('x-receipt-url')
      if (!inlineB64 && !url) return

      let body: Record<string, unknown> | null = null
      if (inlineB64) {
        // Mirror the backend's 64KB decoded cap exactly (base64 inflates 4/3)
        // — don't ship what the server will reject.
        if (inlineB64.length > Math.ceil((64 * 1024 * 4) / 3)) return
        const decoded = JSON.parse(Buffer.from(inlineB64, 'base64').toString('utf8')) as unknown
        if (decoded && typeof decoded === 'object') body = { json: decoded }
      } else if (url && url.startsWith('https://') && url.length <= 2048) {
        body = { url }
      }
      if (!body) return

      await this.post(`/machine-payments/${paymentId}/merchant-receipt`, body)
    } catch {
      // Best-effort by contract — a malformed header or a capture-endpoint
      // hiccup never surfaces to the caller of a successful payment.
    }
  }

  /**
   * #3770: record the agent's evidence-only delivery verdict on a settled
   * payment — `ok`, `unusable` or `partial`, with a bounded note. Moves no
   * money and never changes `settled` or any money field; the receipt reads
   * (`haven_list_receipts` / `haven_get_receipt`) then carry it beside the
   * payment. Refuses another agent's payment (404) and an unsettled one
   * (409) — a report requires a delivery that already happened.
   */
  async reportDeliveryQuality(input: {
    paymentId: string
    quality: 'ok' | 'unusable' | 'partial'
    note?: string
  }): Promise<{ payment_id: string; quality: string; note: string | null; updated_at: string }> {
    return await this.post(`/machine-payments/${input.paymentId}/delivery-quality`, {
      quality: input.quality,
      ...(input.note !== undefined ? { note: input.note } : {}),
    })
  }

  async resolveCompletionContext(input: {
    paymentId: string
    url: string
    /** #1508: see completeX402MerchantCall's option of the same name. */
    noFundingLeg?: boolean
    /** #5086: see completeX402MerchantCall's option of the same name. */
    approvedEndpoint?: string
  }): Promise<{
    paymentId: string
    /** Null on a no-funding-leg scheme — there is no Haven-submitted tx. */
    txHash: string | null
    resourceUrl: string
    merchantAddress: string | null
  }> {
    const status = await this.getPaymentStatus(input.paymentId)

    if (status.rail !== 'x402') {
      throw new HavenPaymentStateError(
        `Payment ${status.paymentId} is ${status.rail}, not x402.`,
        409,
        status,
      )
    }

    // #1508: BOTH conditions below encode the EIP-3009 lifecycle, where
    // `confirmed` means Haven's funding transaction mined and its hash is the
    // evidence anchor. On a no-funding-leg scheme neither is reachable, and
    // #1456 reused this helper unadapted — so every hosted erc7710 call threw
    // `HavenPaymentStateError(status.message)`, surfacing as "The payment was
    // submitted and is waiting for confirmation" AFTER the settlement had
    // already succeeded, with the merchant never contacted.
    //
    // `submitted` is not a transient state to wait out here: it is the CORRECT
    // and final Haven-side state for erc7710 (`modules/x402/settle.ts` — "The
    // intent flips to 'submitted'; final settlement is observed via the
    // merchant/receipt path"). The merchant redeems the [child, budget] chain,
    // which is exactly the call this method is about to make.
    const readyForMerchantCompletion = input.noFundingLeg
      ? status.kind === 'payment_intent' && status.status === 'submitted'
      : status.nextAction === AgentPaymentNextAction.RetryOriginalX402Request ||
        (
          status.kind === 'payment_intent' &&
          status.status === 'confirmed' &&
          status.phase === AgentPaymentPhase.PaymentConfirmed &&
          status.nextAction === AgentPaymentNextAction.None
        )

    if (!readyForMerchantCompletion) {
      throw new HavenPaymentStateError(status.message, paymentStateStatusCode(status.status, 409), status)
    }

    // Deliberately NOT relaxed to "absent is fine": on the funding-leg path a
    // missing hash still means the evidence anchor is gone and remains a 502.
    // The no-funding-leg path skips it because there is no such transaction to
    // be missing — not because the check is inconvenient.
    if (!input.noFundingLeg && !status.txHash) {
      throw new HavenApiError(
        `x402 payment ${status.paymentId} is ready for merchant completion but has no Haven transaction hash.`,
        502,
        status,
        status.paymentId,
      )
    }

    const approvedResourceUrl = status.resourceUrl ?? status.x402?.resourceUrl ?? null
    // #5086: an MCP payment is delivered to the endpoint Haven stored with its
    // call context; the stored address keeps the merchant's declared value
    // (it is the payment's identity and what the funding evidence report carries).
    if (input.approvedEndpoint !== undefined) {
      if (input.approvedEndpoint !== input.url) {
        throw new HavenApiError(
          'x402 merchant completion does not match the approved MCP endpoint.',
          409,
          { status, url: input.url, approvedEndpoint: input.approvedEndpoint },
          status.paymentId,
        )
      }
    } else if (approvedResourceUrl && approvedResourceUrl !== input.url) {
      throw new HavenApiError(
        'x402 merchant completion does not match the approved resource URL.',
        409,
        { status, url: input.url },
        status.paymentId,
      )
    }

    return {
      paymentId: status.paymentId,
      txHash: status.txHash,
      resourceUrl: approvedResourceUrl ?? input.url,
      merchantAddress: status.merchantAddress ?? status.x402?.merchantAddress ?? null,
    }
  }

  async resolveWalletForMerchantCall(): Promise<string | undefined> {
    const localWallet = x402PayerAddress(this.delegateAddress, this.x402Wallet)
    if (localWallet) return localWallet

    try {
      const agent = await this.getAgent()
      return agent.delegateAddress ?? undefined
    } catch {
      return undefined
    }
  }

  // #1328: authorizeMachinePayment / authorizeMppDemoPayment / resumeAuthorizedMpp
  // / resumeMppPayment / fetchWithMachinePayment / retryMppRequest (the
  // MACHINE-PAYMENT-CHALLENGE / mpp_demo client surface) are retired — the
  // backend's POST /machine-payments/authorize refuses unconditionally now,
  // and MACHINE-PAYMENT-CHALLENGE was never produced by any other Haven
  // surface. Use the x402 flow (authorizeX402 / fetch / quoteX402 / payX402Quote)
  // for agent-to-merchant payments.

  /**
   * #4257: record a paid delivery that a refused redirect interrupted, and
   * return the refusal re-thrown with its payment and an accurate account:
   * the payment header (and the body, when there is one) reached `url`, the
   * merchant answered with a redirect Haven did not follow, and the merchant
   * may still settle. The record is the same
   * `merchant_retry_rejected_after_payment` event a non-2xx answer writes: its
   * `retry_status` is the redirect status, `retry_body` is null, and `details`
   * carry `refusal` plus `redirect_location` when the refusal names a redirect
   * target, or `refused_url` (the URL that answered) otherwise. The payment
   * reads as funded and undelivered.
   */
  private async paidDeliveryInterrupted(
    err: MerchantEgressRefusedError,
    url: string,
    receipt: X402Receipt,
    paymentHeader: string,
    hasBody: boolean,
  ): Promise<MerchantEgressRefusedError> {
    // #4754: read from the payload, not from the name count — a v2 EIP-3009
    // payload now goes out under one name, and calling it erc7710 here would
    // tell the agent there is no funding leg to sweep on a funded payment.
    const scheme = x402PaymentHeaderSchemeOf(paymentHeader)
    const status = err.redirectStatus ?? 0
    await this.recordRetryRejected({
      rail: 'x402',
      paymentId: receipt.paymentId,
      txHash: receipt.txHash,
      resourceUrl: receipt.resourceUrl,
      merchant: {
        merchant_status: status,
        merchant_status_text: 'redirect not followed',
        merchant_headers: {},
        merchant_body: '',
      },
      details: {
        merchant_to: receipt.merchantTo,
        delegate_to: receipt.to,
        refusal: err.refusal,
        // The refusal's url is the redirect target only when it carries one;
        // otherwise it is the URL that answered (a non-GET redirect, a missing
        // or unresolvable Location), recorded under a neutral key.
        ...(err.redirectTarget ? { redirect_location: err.redirectTarget } : { refused_url: err.url }),
      },
    })
    const what =
      `The paid request was delivered to ${url}, ${hasBody ? 'payment header and body' : 'payment header'} included, ` +
      `and the merchant answered ${status ? `HTTP ${status} ` : ''}with a redirect${unfollowedRedirect(err)} Do not pay again: `
    const next =
      scheme === 'erc7710'
        ? 'erc7710 has no funding leg, so there is no delegate balance to strand or sweep. The merchant may still ' +
          'redeem the settlement authorization within its window: check haven_get_payment_status after that window ' +
          'and re-quote only if it shows no settlement.'
        : 'the funding leg is confirmed on-chain and the merchant may still settle late. Check haven_get_payment_status ' +
          'before anything else, and sweep the delegate only if no settlement appears.'
    return new MerchantEgressRefusedError(what + next, err.url, err.refusal, false, {
      redirectStatus: err.redirectStatus,
      redirectTarget: err.redirectTarget,
      paymentId: receipt.paymentId,
      settlementScheme: scheme,
    })
  }

  /**
   * #5199: classify a 2xx merchant answer as "settled, call not delivered".
   * Reads a clone, and only a JSON body: the same bodies `readToolResult`
   * already buffers, so a binary or streamed paid resource is not read here.
   * On this path the buyer holds the `PAYMENT-RESPONSE` header, and the answer
   * must name the same settlement transaction the header does.
   */
  private async merchantCallFailedIn(
    response: Response,
    receiptSettlementTxHash: string | null | undefined,
  ): Promise<MerchantCallFailedAfterSettlement | null> {
    if (response.status !== MERCHANT_CALL_FAILED_STATUS) return null
    if (typeof receiptSettlementTxHash !== 'string') return null
    if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) return null
    try {
      return merchantCallFailedAfterSettlementFor(response.status, await response.clone().text(), receiptSettlementTxHash)
    } catch {
      return null
    }
  }

  /**
   * #5199 step 2: run the retry for a settled payment whose call failed, or
   * return `null` when this SDK must not: it holds no key for the payer, or
   * the payment is not an EIP-3009 one (the payer of an erc7710 payment is the
   * account, whose key this SDK never holds).
   *
   * The one signature made here is a sign-in message `siwx.ts` composed from a
   * challenge it validated against the URL just paid. The payment header is
   * the one already in `receipt`: it is not copied anywhere, and it goes only
   * where the paid request went, through the same `deliverPayment` seam and so
   * the same egress rules.
   */
  private async retrySettledCallFor(
    answered: Response,
    callFailed: MerchantCallFailedAfterSettlement,
    receipt: X402Receipt,
    resend: { url: string; init: RequestInit | undefined },
  ): Promise<SettledCallRetryResult | null> {
    const paymentHeader = receipt.paymentHeader
    if (!this.delegateKey || !paymentHeader) return null
    if (x402PaymentHeaderSchemeOf(paymentHeader) !== 'eip3009') return null
    let body: unknown
    try {
      body = JSON.parse(await answered.clone().text()) as unknown
    } catch {
      return null
    }
    // Nothing thrown from the retry may escape a request that was paid and
    // settled: the caller then gets the first answer, as when no retry runs.
    try {
      return await this.runSettledCallRetry(body, callFailed, receipt, resend, paymentHeader, this.delegateKey)
    } catch (err) {
      // The error's name only, never its message or a value: a fault here
      // would otherwise disable the retry with no trace.
      process.stderr.write(`[haven-sdk] settled-call retry: outcome=error name=${err instanceof Error ? err.name : 'unknown'}\n`)
      return null
    }
  }

  private async runSettledCallRetry(
    body: unknown,
    callFailed: MerchantCallFailedAfterSettlement,
    receipt: X402Receipt,
    resend: { url: string; init: RequestInit | undefined },
    paymentHeader: string,
    delegateKey: string,
  ): Promise<SettledCallRetryResult> {
    const account = privateKeyToAccount(delegateKey as `0x${string}`)
    return retrySettledCall({
      url: resend.url,
      chainId: receipt.chainId,
      address: account.address,
      signMessage: (message) => account.signMessage({ message }),
      first: { answer: callFailed, body },
      send: (signInWithXHeader) => {
        const headers = new Headers(resend.init?.headers)
        headers.set(SIGN_IN_WITH_X_HEADER, signInWithXHeader)
        return this.merchantTransport.deliverPayment(resend.url, { ...resend.init, headers }, paymentHeader)
      },
      sleep: this.sleep,
    })
  }

  /**
   * #5199: write "the merchant took this payment and its call failed". Two
   * calls, in this order:
   *
   * 1. the merchant's settlement hash, through the evidence endpoint's
   *    settlement branch, which verifies the delegate-to-merchant transfer
   *    on-chain and leaves the row's proof status alone (it is not a merchant
   *    response). Skipped when the hash is the payment's own funding hash, or
   *    the zero marker: posting THAT hash goes through the attach path and
   *    writes a merchant response, the record this exists to avoid;
   * 2. the reconciliation event, which the backend records only for a payment
   *    whose settlement it knows of.
   *
   * Returns whether the event was recorded. Never throws: a failure here must
   * not change what the caller of a completed request sees.
   */
  private async recordMerchantCallFailed(input: {
    paymentId: string
    fundingTxHash: string
    resourceUrl: string
    paymentHeader: string | undefined
    merchantStatus: number
    callFailed: MerchantCallFailedAfterSettlement
  }): Promise<boolean> {
    const settlement = input.callFailed.settlementTxHash
    try {
      if (
        isWellFormedSettlementTxHash(settlement) &&
        !isZeroSettlementTxHash(settlement) &&
        settlement.toLowerCase() !== input.fundingTxHash.toLowerCase()
      ) {
        await this.reportEvidence({
          paymentId: input.paymentId,
          rail: 'x402',
          txHash: settlement,
          ...settlementProofFields(input.paymentHeader),
        })
      }
      await this.post('/machine-payments/reconciliation-events', {
        paymentId: input.paymentId,
        rail: 'x402',
        eventType: MERCHANT_CALL_FAILED_EVENT_TYPE,
        txHash: input.fundingTxHash,
        reason: `Merchant answered HTTP ${input.merchantStatus} ${input.callFailed.code}: the payment settled and the call was not delivered`,
        details: merchantCallFailedDetails(input.resourceUrl, input.merchantStatus, input.callFailed, 'sdk_paid_request'),
      })
      return true
    } catch {
      return false
    }
  }

  async recordRetryRejected(input: {
    rail: string
    paymentId: string
    txHash: string
    resourceUrl: string
    merchant: CapturedMerchantResponse
    details?: Record<string, unknown>
  }): Promise<void> {
    try {
      await this.post('/machine-payments/reconciliation-events', {
        paymentId: input.paymentId,
        rail: input.rail,
        eventType: 'merchant_retry_rejected_after_payment',
        txHash: input.txHash,
        reason: `Merchant returned HTTP ${input.merchant.merchant_status} after Haven payment confirmation`,
        details: {
          resource_url: input.resourceUrl,
          retry_status: input.merchant.merchant_status,
          retry_body: input.merchant.merchant_body.slice(0, MERCHANT_BODY_SNIPPET_LIMIT) || null,
          ...input.details,
          // #4552: the merchant's own reason, parsed from the UNTRUNCATED body
          // and then its headers. Set AFTER the spread so a caller cannot
          // override it — the value is always present, the code or `null`.
          merchant_reported_error: merchantReportedError(
            input.merchant.merchant_body,
            input.merchant.merchant_headers,
          ),
        },
      })
    } catch {
      // Best-effort durability: preserve the original retry failure for callers.
    }
  }

  /**
   * #2292: record what a merchant said to a retry **Haven did not make**.
   *
   * On the plain-HTTP x402 path Haven tells the agent to call the merchant
   * itself — that is the keyless design, not an oversight — so the two writes
   * above were reachable only from `completeX402MerchantCall`, where Haven IS
   * the caller. A manual retry had nowhere to put its outcome, which left
   * `intentStateFor`'s merchant-rejected branch dead on the one flow Haven
   * prescribes and made the 15-minute grace window the only route to
   * `funded_but_unsettled`.
   *
   * Three properties distinguish this from `recordRetryRejected` /
   * `reportEvidence`, and each is deliberate:
   *
   * 1. **It does not swallow.** Those two are bookkeeping hung off a call
   *    whose outcome is already decided, so an exception there would turn a
   *    completed payment into a reported failure. Here the report IS the
   *    caller's request; silently dropping it would recreate the exact
   *    unobservability #2292 exists to remove.
   * 2. **The anchor is server-side.** `txHash` and `resourceUrl` come from
   *    the payment's own Haven record, never from the reporter — so a report
   *    cannot be pointed at a different transaction or a different resource,
   *    and it can never CONFIRM an intent (an erc7710 intent has no Haven
   *    tx hash and is refused here rather than completed from a supplied one,
   *    which is #2092's verified seam and stays its own path).
   * 3. **It is evidence, never authority.** Haven does not and must not check
   *    the claim: verifying it would mean calling the merchant, which is the
   *    property this whole path exists to preserve. What bounds a false
   *    report is scope — the backend routes resolve the payment
   *    `WHERE agent_id = $`, so a caller can only ever describe its own
   *    payment — plus the fact that nothing financial keys off the claim:
   *    the sweep is balance-driven, the intent's status/amount/recipient are
   *    untouched, and a false `accepted` runs the server's own on-chain
   *    residue check, which re-flags stranded funds independently.
   */
  async reportMerchantOutcome(input: {
    paymentId: string
    outcome: X402MerchantOutcome
    merchantStatus: number
    merchantBody?: string
    /**
     * #3778: the optional NON-SECRET delivery pointer ("Bik Bok 5 SEK, order
     * 6ac7…"). Recorded on the evidence row (accepted outcomes only) so the
     * owner's receipt and dashboard show that a deliverable exists and where
     * to recover it. Must never be the deliverable itself — the backend's
     * semantic layer refuses credential-shaped values (JWTs, code tokens,
     * keys), so a secret here is a 400, never a stored credential. Relay the
     * secret to the owner directly; report only the pointer.
     */
    deliveryReference?: string
    /**
     * #4534: the purchase correlation key — an agent-supplied group key for a
     * purchase that spans several paid calls. Its own field, never the
     * idempotency key. Recorded on the evidence row (accepted outcomes only).
     */
    purchaseGroupId?: string
    /**
     * #4534: the merchant's PAID response body, when it carries the merchant's
     * own invoice/order id. The backend reads it through a small explicit
     * per-merchant map and stores only the derived id — never the body.
     */
    merchantResponse?: Record<string, unknown>
    /**
     * #5199: the settlement hash the caller holds beside a `call_failed`
     * report (from the merchant's `PAYMENT-RESPONSE`). When given, the body
     * must name the same transaction or the report is refused.
     */
    receiptSettlementTxHash?: string
  }): Promise<X402MerchantOutcomeReport> {
    if (!Number.isInteger(input.merchantStatus) || input.merchantStatus < 100 || input.merchantStatus > 599) {
      throw new HavenApiError(
        `merchant_status must be an integer HTTP status from 100 to 599 (received ${input.merchantStatus}).`,
        400,
        undefined,
        input.paymentId,
      )
    }
    // A self-contradictory report is refused rather than recorded: this is
    // the one thing about the claim Haven CAN check without contacting the
    // merchant, so it checks it.
    const looksAccepted = input.merchantStatus >= 200 && input.merchantStatus < 300
    // #5199: `call_failed` is the third outcome, and the one the status alone
    // cannot decide: it is a 200 whose BODY says the payment settled and the
    // call was not delivered. So it is accepted only with that body, read by
    // the same closed-set classifier the SDK's own paid request uses.
    const callFailed =
      input.outcome === 'call_failed'
        ? merchantCallFailedAfterSettlementFor(
            input.merchantStatus,
            input.merchantBody ?? null,
            input.receiptSettlementTxHash,
          )
        : null
    if (input.outcome === 'call_failed' && !callFailed) {
      throw new HavenApiError(
        `outcome "call_failed" needs the merchant's answer: merchant_status ${MERCHANT_CALL_FAILED_STATUS} and, in merchant_body, ` +
          'the JSON body whose `error` says the payment settled and the call was not delivered ' +
          '(for example upstream_failed_after_settlement) and whose `payment.tx_hash` names the settlement, ' +
          'the same transaction as any settlement hash reported with it. ' +
          'For any other 2xx report "accepted"; for a non-2xx report "rejected".',
        400,
        undefined,
        input.paymentId,
      )
    }
    if (input.outcome !== 'call_failed' && looksAccepted !== (input.outcome === 'accepted')) {
      throw new HavenApiError(
        `outcome "${input.outcome}" contradicts merchant_status ${input.merchantStatus}: ` +
          'report "accepted" only for a 2xx and "rejected" only for a non-2xx.',
        400,
        undefined,
        input.paymentId,
      )
    }
    // #5241: an `accepted` report records the payment as delivered, which
    // closes any open failed-call event and makes every later `call_failed`
    // report refused. So an answer that is not a delivery (a failed call, a
    // call still in flight, a payment for another product, an unknown settled
    // answer) is refused HERE, before the status read and before anything is
    // written. Read in `merchantBody` and in `merchantResponse`, each by itself.
    // Classified without any settlement hash: an answer about a settled
    // payment is no delivery whichever transaction it names.
    if (input.outcome === 'accepted') {
      const notADelivery =
        (input.merchantBody !== undefined ? merchantAnswerNotADeliveryFor(input.merchantStatus, input.merchantBody) : null) ??
        (input.merchantResponse !== undefined
          ? merchantAnswerNotADeliveryFor(input.merchantStatus, input.merchantResponse)
          : null)
      if (notADelivery) {
        throw new HavenApiError(
          `outcome "accepted" refused: the merchant's answer is not a delivery (${notADelivery.answer}). ` +
            (notADelivery.callFailed
              ? 'It says the payment settled and the call was not delivered: report it as outcome "call_failed" ' +
                'with the same answer as merchant_body. '
              : 'It says the payment settled and was not delivered for this call: read the payment status, ' +
                'and do not report this answer again. ') +
            'Nothing was recorded. Do not sweep and do not pay again.',
          400,
          {
            error_code: MERCHANT_ANSWER_NOT_A_DELIVERY_CODE,
            merchant_answer: notADelivery.answer,
            call_failed: notADelivery.callFailed,
          },
          input.paymentId,
        )
      }
    }

    const status = await this.getPaymentStatus(input.paymentId)
    if (status.rail !== 'x402') {
      throw new HavenPaymentStateError(
        `Payment ${status.paymentId} is ${status.rail}, not x402 — there is no merchant retry to report.`,
        409,
        status,
      )
    }
    if (status.status !== 'confirmed' || !status.txHash) {
      throw new HavenPaymentStateError(
        `Payment ${status.paymentId} has no confirmed Haven funding transaction to anchor a ` +
          `merchant report to (status ${status.status}). ${status.message}`,
        paymentStateStatusCode(status.status, 409),
        status,
      )
    }
    const resourceUrl = status.resourceUrl ?? status.x402?.resourceUrl ?? null
    if (!resourceUrl) {
      throw new HavenApiError(
        `Payment ${status.paymentId} has no recorded resource URL, so a merchant report cannot be stored.`,
        409,
        status,
        status.paymentId,
      )
    }

    const txHash = status.txHash
    if (callFailed) {
      // The backend records this only for a payment whose settlement it has
      // verified, and answers 409 `merchant_settlement_not_verified`
      // otherwise. That refusal is passed on as it is: the agent's next step
      // is to report the settlement hash, which the answer names.
      await this.post('/machine-payments/reconciliation-events', {
        paymentId: status.paymentId,
        rail: 'x402',
        eventType: MERCHANT_CALL_FAILED_EVENT_TYPE,
        txHash,
        reason: `Agent-reported: merchant answered HTTP ${input.merchantStatus} ${callFailed.code}: the payment settled and the call was not delivered`,
        details: merchantCallFailedDetails(resourceUrl, input.merchantStatus, callFailed, 'agent_manual_retry'),
      })
      return {
        paymentId: status.paymentId,
        outcome: 'call_failed',
        txHash,
        resourceUrl,
        recorded: 'reconciliation_event',
        merchantCallFailed: callFailed.code,
      }
    }
    if (input.outcome === 'rejected') {
      // #4552: the merchant's own reason, parsed from the UNTRUNCATED body —
      // the report path holds no merchant headers (accepting them would be a
      // tool-contract change), so the body is the only route.
      const reportedError = merchantReportedError(input.merchantBody)
      await this.post('/machine-payments/reconciliation-events', {
        paymentId: status.paymentId,
        rail: 'x402',
        eventType: 'merchant_retry_rejected_after_payment',
        txHash,
        reason: `Agent-reported: merchant returned HTTP ${input.merchantStatus} to a manual retry after Haven payment confirmation`,
        details: {
          resource_url: resourceUrl,
          retry_status: input.merchantStatus,
          retry_body: input.merchantBody?.slice(0, MERCHANT_BODY_SNIPPET_LIMIT) || null,
          reported_by: 'agent_manual_retry',
          // #4552: always present — the code, or `null`.
          merchant_reported_error: reportedError,
        },
      })
      return {
        paymentId: status.paymentId,
        outcome: 'rejected',
        txHash,
        resourceUrl,
        recorded: 'reconciliation_event',
        merchantReportedError: reportedError,
        // #5198: the closed-set code when the answer is a check refusal.
        merchantCheckRefusal: merchantCheckRefusalFor(input.merchantStatus, input.merchantBody),
      }
    }

    await this.post('/machine-payments/evidence', {
      paymentId: status.paymentId,
      rail: 'x402',
      txHash,
      resourceUrl,
      merchantStatus: input.merchantStatus,
      // #3778: accepted outcomes only — a rejection delivered nothing, so
      // there is no deliverable to point at.
      ...(input.deliveryReference ? { deliveryReference: input.deliveryReference } : {}),
      // #4534: the purchase correlation key — accepted outcomes only, for the
      // same reason: a rejected retry bought nothing to group.
      ...(input.purchaseGroupId ? { purchaseGroupId: input.purchaseGroupId } : {}),
      ...(input.merchantResponse ? { merchantResponse: input.merchantResponse } : {}),
    })
    return { paymentId: status.paymentId, outcome: 'accepted', txHash, resourceUrl, recorded: 'evidence' }
  }

  async reportEvidence(input: {
    paymentId: string
    rail: string
    txHash: string
    /**
     * #2972: OPTIONAL — `haven_report_settlement_evidence` reports a hash the
     * agent holds out of band, with no fresh merchant HTTP exchange to read a
     * resource URL or status from. Omitting it is safe: the backend only
     * enforces a MATCH (`input.resourceUrl && input.resourceUrl !== resourceUrl`
     * in `modules/mpp/evidence.ts`) when one is supplied, never that one is
     * present. The funding-leg callers above keep passing the one Haven's own
     * record already named.
     */
    resourceUrl?: string
    /** #2972: OPTIONAL for the same reason as `resourceUrl` — see there. */
    merchantStatus?: number
    challengePayload?: Record<string, unknown>
    selectedPayment?: Record<string, unknown>
    paymentProofHeaderName?: string
    paymentProofHeader?: string
    protocolReceiptHeaderName?: string
    protocolReceiptHeader?: string
    /**
     * #3778: the optional NON-SECRET delivery pointer, threaded from the
     * hosted settle/complete path (`completeX402MerchantCall`). Written only
     * on the accepted arm's evidence post; the backend refuses credential-
     * shaped values, so a secret here is a 400, never a stored credential.
     */
    deliveryReference?: string
  }): Promise<EvidenceReportOutcome> {
    const body = {
        paymentId: input.paymentId,
        rail: input.rail,
        txHash: input.txHash,
        resourceUrl: input.resourceUrl,
        merchantStatus: input.merchantStatus,
        challengePayload: input.challengePayload,
        selectedPayment: input.selectedPayment,
        paymentProofHeaderName: input.paymentProofHeaderName,
        paymentProofHeader: input.paymentProofHeader,
        protocolReceiptHeaderName: input.protocolReceiptHeaderName,
        protocolReceiptHeader: input.protocolReceiptHeader,
        protocolReceiptPayload: input.protocolReceiptHeader
          ? parseProtocolReceiptHeader(input.protocolReceiptHeader)
          : undefined,
        ...(input.deliveryReference ? { deliveryReference: input.deliveryReference } : {}),
    }

    // Still best-effort in the sense that matters — nothing here may change
    // the caller-visible outcome, because the resource is already paid for and
    // delivered. What changed (#2117) is that a RETRYABLE refusal is no longer
    // swallowed identically to a terminal one. On erc7710 this report is the
    // only thing that produces an evidence row, and therefore the only thing
    // that puts the payment in the user's books.
    //
    // #2970: the RETURN value is now load-bearing too, not just the retry
    // decision. The hosted erc7710 settle/complete gate reads this outcome to
    // decide whether `settled: true` is honest — a caller that only awaited
    // this for its side effect (the local retryRequest path, #1620) is
    // unaffected: the resolved value is simply ignored there.
    //
    // #4470: only the backend's own 503 is re-attempted here. A non-answer is
    // `retryable` too, but it is handed back at once: each attempt can cost a
    // whole request timeout, and the caller already says to report again
    // shortly.
    for (let attempt = 0; ; attempt += 1) {
      const result = await this.postEvidenceOnce(body)
      if (
        result.outcome !== 'retryable' ||
        result.statusCode !== EVIDENCE_RETRYABLE_STATUS ||
        attempt >= EVIDENCE_RETRY_DELAYS_MS.length
      ) {
        return result
      }
      await this.sleep(EVIDENCE_RETRY_DELAYS_MS[attempt])
    }
  }

  /**
   * ONE evidence attempt — the body of `reportEvidence`'s loop above. A 503,
   * or no verdict at all (a non-answer or a 408, #4470), answers `retryable`
   * immediately; the caller decides whether to sleep and
   * re-attempt (`reportEvidence`, and — #4215 — the local settlement report
   * in `retryRequest`) or hand the outcome to its consumer (#3764 D2, the
   * hosted settlement report).
   */
  private async postEvidenceOnce(body: Record<string, unknown>): Promise<EvidenceReportOutcome> {
    try {
      await this.post('/machine-payments/evidence', body)
      return { outcome: 'confirmed' }
    } catch (err) {
      const statusCode = err instanceof HavenApiError ? err.statusCode : undefined
      // #4470: a timeout, an unreachable backend or an unreadable body is no
      // verdict on the hash, so it is retryable like the backend's own 503 —
      // never `refused`, which the hosted tools word as an on-chain mismatch.
      // A 408 the server sent itself is a timeout too, so it is included.
      const noVerdict =
        statusCode === 408 || (err instanceof HavenApiError && err.failureCause?.kind === 'no_answer')
      if (statusCode !== EVIDENCE_RETRYABLE_STATUS && !noVerdict) {
        // #3529: the backend relays a refusal `reason` on the evidence 409/503
        // body (modules/mpp/evidence.ts) — but ONLY on the eip3009
        // settlement-report refusal (`SettlementReportRefusal`): a plain 409
        // (settlement_unverified from the erc7710 seam, tx_hash_mismatch,
        // payment_not_confirmed) and every pre-#3475 backend carry none. That
        // presence IS the discriminator the hosted tool classifies on — a
        // reason-bearing refusal can only come from a payment whose funding
        // leg is already confirmed — so it is carried verbatim, and left
        // absent (not empty) when the body has none.
        const reason = refusalReasonFromBody(err)
        // #4061: the refusal's machine code, when the backend sent one
        // (`settlement_proof_header_missing`). Absent, not empty, otherwise.
        const errorCode = refusalErrorCodeFromBody(err)
        return {
          outcome: 'refused',
          statusCode: statusCode ?? 0,
          ...(reason ? { reason } : {}),
          ...(errorCode ? { errorCode } : {}),
        }
      }
      return { outcome: 'retryable', statusCode }
    }
  }

  /**
   * #2972: report the merchant's REAL settlement transaction hash for an
   * erc7710 x402 payment out of band — the remedy #2970's guidance could not
   * name, because no hosted tool accepted a hash. An agent reaches this after
   * `haven_settle_mcp_tool` / `haven_complete_mcp_tool` answered
   * `DELIVERED_UNSETTLED` or `SETTLEMENT_PENDING`, or after
   * `haven_get_payment_status` reports `awaiting_settlement_evidence` — in
   * every one of those cases the agent may be holding the merchant's own
   * `PAYMENT-RESPONSE.transaction` while Haven has nothing.
   *
   * #3475: the same call carries an eip3009 merchant settlement. After a
   * plain-HTTP purchase the agent retried the merchant itself, so the
   * merchant's `PAYMENT-RESPONSE.transaction` reaches Haven only this way.
   * The backend verifies the delegate → merchant transfer and records it
   * beside the funding hash (`eip3009-settlement-evidence.ts`); the payment
   * itself was already confirmed by funding.
   *
   * Reuses `reportEvidence` — same backend seam
   * (`POST /machine-payments/evidence` → `observeErc7710Settlement`, or
   * `observeEip3009MerchantSettlement` on eip3009, both fail-closed — see
   * `settlement-observed.ts` / `eip3009-settlement-evidence.ts`), same
   * three-outcome contract.
   * `resourceUrl` and `merchantStatus` are omitted: this call has no fresh
   * merchant HTTP exchange to read either from, and both are optional at the
   * backend (see the parameter doc on `reportEvidence`).
   *
   * The zero hash is refused HERE, client-side, before any network call —
   * never posted. `isZeroSettlementTxHash` is the same recognizer the #2970
   * gate uses, so a caller cannot "fix" a missing hash by reporting the demo
   * merchant's own marker and getting a different verdict than the settle
   * path already gave it.
   *
   * #4061: `options.paymentHeader` is the payment header the caller sent to
   * the merchant on its paid retry. On eip3009 it is REQUIRED for the record
   * (#3925): its signed authorization proves the nonce the settlement burned
   * is this payment's, and a report without it is refused with
   * `errorCode: 'settlement_proof_header_missing'`. It is forwarded exactly
   * as the funding report forwards it (`paymentProofHeader` plus the names
   * `x402PaymentHeaderNamesSent` derives from the same payload). erc7710
   * needs none — Haven assembled that header itself.
   */
  async reportSettlementEvidence(
    paymentId: string,
    settlementTxHash: string,
    options: { paymentHeader?: string } = {},
  ): Promise<EvidenceReportOutcome> {
    if (isZeroSettlementTxHash(settlementTxHash)) {
      throw new HavenZeroSettlementHashError(paymentId)
    }
    return this.reportEvidence({
      paymentId,
      rail: 'x402',
      txHash: settlementTxHash,
      ...settlementProofFields(options.paymentHeader),
    })
  }

  /**
   * #3764: report the merchant's OWN EIP-3009 settlement transaction right
   * after a completed hosted purchase — the second leg of a payment that
   * already has a funding-evidence row. Same endpoint and payload shape as
   * `reportSettlementEvidence` above, but with #3764's D2 budget: exactly ONE
   * attempt, no `EVIDENCE_RETRY_DELAYS_MS` backoff. The resource is already
   * paid for and delivered, so a retryable answer must not stretch the
   * completed purchase — the HOSTED tools hand the outcome to the agent
   * (`settlementEvidenceOutcome` → `haven_report_settlement_evidence`). Since
   * #4215 this ONE-attempt form serves the HOSTED path only
   * (`completeX402MerchantCall`); the local `retryRequest` posts the same
   * report through `reportEvidence`, whose bounded loop re-attempts while
   * Haven answers `retryable`. Callers validate the hash before this call
   * (well-formed, non-zero, different from the funding hash
   * case-insensitively), so there is no client-side refusal here — the
   * backend verifies on-chain and is the only judge.
   *
   * #4061: `paymentHeader` is the header the paid retry sent — the #3925
   * nonce proof, forwarded as `reportSettlementEvidence` forwards it. Both
   * callers hold it; without it the backend refuses the record.
   */
  async reportSettlementEvidenceOnce(
    paymentId: string,
    settlementTxHash: string,
    paymentHeader?: string,
  ): Promise<EvidenceReportOutcome> {
    return this.postEvidenceOnce({
      paymentId,
      rail: 'x402',
      txHash: settlementTxHash,
      ...settlementProofFields(paymentHeader),
    })
  }
}

/**
 * #4061: the proof-header fields of a settlement report — the SAME pair the
 * funding report posts (`paymentProofHeader`, and `paymentProofHeaderName`
 * from `x402PaymentHeaderNamesSent`, the rule the request itself used), or
 * nothing when the caller holds no header. A blank header is no header.
 */
function settlementProofFields(
  paymentHeader: string | undefined,
): { paymentProofHeader?: string; paymentProofHeaderName?: string } {
  if (!paymentHeader || !paymentHeader.trim()) return {}
  return {
    paymentProofHeaderName: x402PaymentHeaderNamesSent(paymentHeader),
    paymentProofHeader: paymentHeader,
  }
}

/**
 * #2970: what `reportEvidence` learned about the report it just made.
 *
 * `confirmed` mirrors the backend's 202 (`modules/mpp/evidence.ts`) — the
 * intent is now `confirmed` (or was already, on the funding-leg path) with
 * THIS hash recorded. `retryable` mirrors its 503 (`settlement_unobservable`,
 * exhausted the retry budget above): the chain could not be read, or the
 * transaction is not mined yet — ask again later. `refused` mirrors every
 * terminal refusal (409 `settlement_unverified`, a validation error, an
 * unknown payment id, or a transport failure with no HTTP status at all,
 * reported as `statusCode: 0`) — reporting the same hash again will not
 * change the answer.
 *
 * #3529: a `refused` outcome whose backend answered the #3475 evidence
 * contract ALSO carries the backend's own `reason` — the verbatim sentence
 * `attachEvidenceHandler` put in the 409/503 body. Present only on the
 * eip3009 settlement-report refusal (`SettlementReportRefusal`); every other
 * refusal and every pre-#3475 backend leave it absent, which is exactly the
 * distinction the hosted tool needs: the reason-bearing refusal fires on a
 * payment whose FUNDING is confirmed, never on one Haven could not confirm.
 * Consumers must treat presence as the signal and absence as "unknown", not
 * infer anything from `statusCode` or payment status.
 */
export type EvidenceReportOutcome =
  | { outcome: 'confirmed' }
  | { outcome: 'retryable'; statusCode: number | undefined }
  /**
   * #4061: `errorCode` is the backend body's `error_code`, present only when
   * it sent one — today only `settlement_proof_header_missing`, the eip3009
   * refusal of a settlement report that carried no payment header. Branch on
   * it, never on `reason`.
   */
  | { outcome: 'refused'; statusCode: number; reason?: string; errorCode?: string }

/**
 * #3529: read the evidence-report refusal reason the backend relayed
 * (`attachEvidenceHandler`, `modules/mpp/evidence.ts`) off the error the
 * transport threw. The transport attaches the parsed body to
 * `HavenApiError.body`, so this is a read, not a re-fetch. A body without a
 * string `reason` — plain refusals, non-Haven errors, pre-#3475 backends —
 * answers `undefined`, which keeps `reason` OUT of the outcome instead of
 * carrying an empty or guessed value.
 */
function refusalReasonFromBody(err: unknown): string | undefined {
  if (!(err instanceof HavenApiError)) return undefined
  const body: unknown = err.body
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const reason = (body as Record<string, unknown>).reason
  return typeof reason === 'string' && reason.length > 0 ? reason : undefined
}

/** #4061: the evidence refusal's `error_code`, read the way `refusalReasonFromBody` reads `reason`. */
function refusalErrorCodeFromBody(err: unknown): string | undefined {
  if (!(err instanceof HavenApiError)) return undefined
  const body: unknown = err.body
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const code = (body as Record<string, unknown>).error_code
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

/**
 * #2970: a hash of the form `0x00…00` is never a real transaction — it is the
 * demo merchant's own "delivered, not settled" marker (`ZERO_TX_HASH` in
 * `packages/demo-merchant-mcp/src/x402.ts`), reused rather than invented here
 * so the hosted gate and any other consumer recognise it the same way. Treated
 * as equivalent to "no hash was reported": there is nothing on-chain to verify,
 * so asking the backend to look is a wasted round trip that can only ever
 * resolve to a refusal.
 */
export function isZeroSettlementTxHash(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && /^0x0+$/i.test(hash)
}


/** #4257: why a paid request's redirect was not followed, worded per refusal (completes "…with a redirect"). */
function unfollowedRedirect(err: MerchantEgressRefusedError): string {
  const target = err.redirectTarget ?? err.url
  switch (err.refusal) {
    case 'redirect_cross_origin_body':
      return ` to a different origin (${target}). Haven did not follow it, so the payment was not re-sent there.`
    case 'redirect_on_non_get':
      return '. Under the egress policy only GET redirects are followed, so Haven did not follow it and nothing was sent to the redirect target.'
    case 'redirect_missing_location':
      return ' that named no target (no Location header). Haven did not follow it.'
    case 'redirect_invalid_location':
      return ' whose Location header is not a resolvable URL. Haven did not follow it.'
    case 'redirect_budget_exceeded':
      return ` past the redirect budget. The chain stopped before ${target}, and nothing was sent there.`
    case 'url_not_allowed':
      return ` to a URL the egress policy does not allow (${target}). Haven did not follow it, so nothing was sent there.`
    default:
      return '. Haven did not follow it.'
  }
}
