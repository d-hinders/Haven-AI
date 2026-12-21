/**
 * #5199: is this merchant answer "the payment settled, and the call it paid
 * for was not delivered"?
 *
 * A merchant kit proxy answers such a request with HTTP 200 and a JSON body
 * whose `error` names what happened and whose `payment.tx_hash` names the
 * settlement (`answerSettled` in `packages/paywall-proxy/src/handler.ts`; the
 * error table is `docs/architecture/12-merchant-kit.md` § 8). Before this, a
 * Haven buyer recorded that answer as an accepted delivery, because it is a
 * 2xx with no refusal signal the buyer knew.
 *
 * One classifier for every place a Haven buyer can meet the answer: the SDK's
 * own paid request and the agent-reported outcome. Narrow on purpose:
 *
 * - only status 200, and only an `error` in the closed set below. The set is
 *   the kit's answers that say the payment settled and no call was delivered
 *   for this request. Three settled answers are deliberately NOT in it:
 *   `payment_in_flight` (the call is running, not failed),
 *   `payment_already_delivered` (it was delivered) and
 *   `payment_used_for_other_product` (it settled for something else);
 * - `payment.tx_hash` must be a well-formed transaction hash, and when the
 *   caller holds the settlement hash from the `PAYMENT-RESPONSE` header the
 *   two must be the same transaction;
 * - nothing else decides. `retry.forwards_left` is read for the record only.
 *
 * The body is the merchant's (on the report path it is relayed by the agent)
 * and is untrusted. A match is what the merchant SAYS. Haven's record of it is
 * made only for a payment whose settlement Haven has itself verified; that
 * rule is the backend's, not this function's.
 *
 * `body` is the parsed JSON or the raw text. TOTAL: never throws.
 */
export const MERCHANT_CALL_FAILED_ERRORS = [
  'upstream_failed_after_settlement',
  'payment_retry_needs_proof',
  'bad_request_after_settlement',
  'at_capacity_after_settlement',
  'payment_exhausted',
  'sell_check_refused',
  'sell_check_rate_limited',
  'payment_bound_to_other_path',
] as const

export type MerchantCallFailedCode = (typeof MERCHANT_CALL_FAILED_ERRORS)[number]

/**
 * #5199 step 2: the three settled answers that are NOT a failed call for the
 * request. A buyer presenting a settled payment again can meet them, and has
 * to tell them from a delivery: each is a 200 with the same wrapper.
 */
export const MERCHANT_SETTLED_NOT_FAILED_ERRORS = [
  'payment_in_flight',
  'payment_already_delivered',
  'payment_used_for_other_product',
] as const

/** Every `error` a merchant kit proxy answers a settled payment with. */
export type MerchantSettledAnswerCode = MerchantCallFailedCode | (typeof MERCHANT_SETTLED_NOT_FAILED_ERRORS)[number]

const MERCHANT_SETTLED_ANSWER_ERRORS: readonly string[] = [...MERCHANT_CALL_FAILED_ERRORS, ...MERCHANT_SETTLED_NOT_FAILED_ERRORS]

export interface MerchantCallFailedAfterSettlement {
  /** The kit's `error`, from the closed set. */
  code: MerchantCallFailedCode
  /** The settlement transaction the answer names, lower-cased. */
  settlementTxHash: string
  /**
   * The answer's `retry.forwards_left`, when it is an integer from 0 to 3.
   * The merchant's claim, for the record: never a bound on anything.
   */
  forwardsLeft: number | null
}

/** The one status the kit gives a settled payment's answer. */
export const MERCHANT_CALL_FAILED_STATUS = 200

const TX_HASH = /^0x[0-9a-fA-F]{64}$/

export function merchantCallFailedAfterSettlementFor(
  status: number,
  body: unknown,
  /** The settlement hash from the `PAYMENT-RESPONSE` header, when the caller holds one. */
  receiptSettlementTxHash?: string | null,
): MerchantCallFailedAfterSettlement | null {
  return settledAnswerFor(status, body, receiptSettlementTxHash, MERCHANT_CALL_FAILED_ERRORS) as MerchantCallFailedAfterSettlement | null
}

/** #5199 step 2: any of the kit's settled answers, the three that are not a failed call included. */
export interface MerchantSettledAnswer {
  code: MerchantSettledAnswerCode
  settlementTxHash: string
  forwardsLeft: number | null
}

/**
 * #5199 step 2: is this a merchant kit proxy's answer about a settled payment,
 * of any kind? Same rules as `merchantCallFailedAfterSettlementFor`, over all
 * eleven `error` values. TOTAL: never throws.
 */
export function merchantSettledAnswerFor(
  status: number,
  body: unknown,
  receiptSettlementTxHash?: string | null,
): MerchantSettledAnswer | null {
  return settledAnswerFor(status, body, receiptSettlementTxHash, MERCHANT_SETTLED_ANSWER_ERRORS)
}

/**
 * #5199 step 2: a 200 that carries the settled wrapper (a string `error` and a
 * `payment.tx_hash`) under an `error` this SDK does not know. Not a delivery:
 * a proxy newer than this SDK is saying something about a settled payment that
 * this SDK cannot act on. Whatever transaction it names: an answer about
 * another payment is no more a delivery than one about this payment.
 */
export function isUnknownSettledAnswer(status: number, body: unknown): boolean {
  if (status !== MERCHANT_CALL_FAILED_STATUS) return false
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return false
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
  const { error, payment } = parsed as { error?: unknown; payment?: unknown }
  if (typeof error !== 'string' || MERCHANT_SETTLED_ANSWER_ERRORS.includes(error)) return false
  if (typeof payment !== 'object' || payment === null || Array.isArray(payment)) return false
  const txHash = (payment as { tx_hash?: unknown }).tx_hash
  return typeof txHash === 'string'
}

function settledAnswerFor(
  status: number,
  body: unknown,
  receiptSettlementTxHash: string | null | undefined,
  errors: readonly string[],
): MerchantSettledAnswer | null {
  if (status !== MERCHANT_CALL_FAILED_STATUS) return null
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return null
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const { error, payment, retry } = parsed as { error?: unknown; payment?: unknown; retry?: unknown }
  if (typeof error !== 'string' || !errors.includes(error)) return null
  if (typeof payment !== 'object' || payment === null || Array.isArray(payment)) return null
  const txHash = (payment as { tx_hash?: unknown }).tx_hash
  if (typeof txHash !== 'string' || !TX_HASH.test(txHash)) return null
  if (typeof receiptSettlementTxHash === 'string' && receiptSettlementTxHash.toLowerCase() !== txHash.toLowerCase()) {
    return null
  }
  const left =
    typeof retry === 'object' && retry !== null && !Array.isArray(retry)
      ? (retry as { forwards_left?: unknown }).forwards_left
      : undefined
  return {
    code: error as MerchantSettledAnswerCode,
    settlementTxHash: txHash.toLowerCase(),
    forwardsLeft: typeof left === 'number' && Number.isInteger(left) && left >= 0 && left <= 3 ? left : null,
  }
}

/** #5241: the `merchant_answer` of an answer that is not a delivery. */
export type MerchantAnswerNotADeliveryCode =
  | MerchantCallFailedCode
  | 'payment_in_flight'
  | 'payment_used_for_other_product'
  | 'unknown_settled_answer'

export interface MerchantAnswerNotADelivery {
  /**
   * The kit's `error`, or `unknown_settled_answer` for a settled wrapper in
   * the kit's shape under an `error` this SDK does not know.
   */
  answer: MerchantAnswerNotADeliveryCode
  /**
   * True only for the eight failed-call codes (`MERCHANT_CALL_FAILED_ERRORS`):
   * the answers a `call_failed` report can record.
   */
  callFailed: boolean
}

/**
 * #5241: is this merchant answer one that may NOT be reported as a delivery
 * (outcome `accepted`)? The one predicate the SDK's `reportMerchantOutcome`,
 * the hosted `haven_report_x402_outcome` and the backend evidence route use.
 *
 * It classifies the answer by itself, WITHOUT a receipt settlement hash: an
 * answer about a settled payment is no delivery whichever transaction it names.
 * Not a delivery:
 *
 * - any of the eight failed-call codes with a well-formed `payment.tx_hash`;
 * - `payment_in_flight` and `payment_used_for_other_product`, same rule;
 * - an unknown settled wrapper (`isUnknownSettledAnswer`) in the kit's shape:
 *   a non-empty `error` and a well-formed `payment.tx_hash`.
 *
 * NOT refused (returns `null`): `payment_already_delivered` (it was
 * delivered); a known code with a missing or malformed `payment.tx_hash` (no
 * classifier reads it, and the settled-call retry treats it as delivered); any
 * other status than 200; any other body.
 *
 * `body` is the parsed JSON or the raw text. TOTAL for JSON data (a
 * parsed body or its text): never throws; an object with accessors is not JSON.
 */
export function merchantAnswerNotADeliveryFor(status: number, body: unknown): MerchantAnswerNotADelivery | null {
  const settled = merchantSettledAnswerFor(status, body)
  if (settled) {
    if (settled.code === 'payment_already_delivered') return null
    return {
      answer: settled.code,
      callFailed: (MERCHANT_CALL_FAILED_ERRORS as readonly string[]).includes(settled.code),
    }
  }
  // An unknown wrapper is refused only when it has the kit's shape: a
  // non-empty `error` and a well-formed transaction hash (owner decision,
  // Antonio, 2026-12-21, at review). A body with an empty `error` or a
  // placeholder hash may be another merchant's real delivery, and refusing
  // it would lose the delivery record. `isUnknownSettledAnswer` itself stays
  // as it is: the settled-call retry reads it in the safe direction (stop).
  if (isUnknownSettledAnswer(status, body) && unknownWrapperHasKitShape(body)) {
    return { answer: 'unknown_settled_answer', callFailed: false }
  }
  return null
}

function unknownWrapperHasKitShape(body: unknown): boolean {
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return false
    }
  }
  const { error, payment } = parsed as { error: string; payment: { tx_hash: string } }
  return error.trim() !== '' && TX_HASH.test(payment.tx_hash)
}
