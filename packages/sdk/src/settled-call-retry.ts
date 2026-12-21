/**
 * #5199 step 2: present a settled payment again when the merchant's call
 * failed, so the buyer gets the call it paid for.
 *
 * A merchant kit proxy keeps a settled payment whose upstream call failed and
 * forwards it again, up to three times in all, to a request that carries the
 * SAME payment header and a `SIGN-IN-WITH-X` proof signed by the payer over the
 * challenge in its answer. This module is that retry, and nothing else: it
 * creates no payment, funds nothing, and signs one kind of thing, a sign-in
 * message composed by `siwx.ts`.
 *
 * Owner decision 2 on the issue (2026-12-20) sets its limits, and each is a
 * line of code here, not a convention:
 *
 * - **Only for the host just paid, only for this payment.** The proof is
 *   validated against the URL of the request that was just paid: `siwx.ts`
 *   refuses a challenge whose domain or URI is not that URL's, and refuses a
 *   URL that is not https. And every answer acted on must name the same
 *   settlement transaction as the first one.
 * - **At most two retries**, counted here. The answer's `retry.forwards_left`
 *   is the merchant's claim and bounds nothing.
 * - **The same URL.** The retry goes through the caller's own `send`, which
 *   re-sends the request that was paid; since #5197 the proxy forwards a
 *   settled payment only on the path it was first presented on.
 *
 * It never falls back to paying again. Every way out other than a delivery is
 * a named stop.
 *
 * Pure of Haven: no backend call is made here. The caller records the outcome.
 */
import {
  isUnknownSettledAnswer,
  merchantSettledAnswerFor,
  type MerchantCallFailedAfterSettlement,
  type MerchantSettledAnswerCode,
} from './merchant-call-failed.js'
import { HavenSiwxChallengeError, buildSiwxPayload, composeSiwxMessage, encodeSiwxHeader, validateSiwxChallenge } from './siwx.js'

/** The buyer's own cap on retries (owner decision 2). Never raised by anything a merchant says. */
export const MAX_SETTLED_CALL_RETRIES = 2

/** The longest this module waits because an answer asked it to (`at_capacity_after_settlement`). */
export const MAX_SETTLED_CALL_WAIT_SECONDS = 15

/** The header a proof is presented in. */
export const SIGN_IN_WITH_X_HEADER = 'SIGN-IN-WITH-X'

/** Why a retry ended without a delivery. */
export type SettledCallRetryStop =
  /** Two retries were made and the call is still not delivered. */
  | 'retry_cap_reached'
  /** The answer carries no proof challenge: the proxy omits it once the last forward is used. */
  | 'no_challenge'
  /** The challenge failed validation (another host, not https, expired, malformed). Nothing was signed. */
  | 'challenge_refused'
  /** The merchant answered a settled answer that a retry cannot change. `code` says which. */
  | 'merchant_stopped'
  /** The call is running at the merchant for an earlier request. Not a failure, and not retried here. */
  | 'call_in_flight'
  /** The merchant says the call was already delivered, to an earlier request. */
  | 'already_delivered'
  /** An answer this SDK does not recognise: a non-2xx, another payment's settlement, or an unknown settled error. */
  | 'unrecognised_answer'
  /** The retry request itself failed (network, a refused redirect). */
  | 'send_failed'

export type SettledCallRetryResult =
  | { outcome: 'delivered'; response: Response; retries: number }
  | {
      outcome: 'not_delivered'
      stop: SettledCallRetryStop
      /** The merchant's code on the answer that ended it, when it was a settled answer. */
      code?: MerchantSettledAnswerCode
      /** The last answer received, or `null` when no retry was sent. */
      response: Response | null
      retries: number
      /** Why a challenge was refused, in this SDK's words. */
      detail?: string
    }

export interface SettledCallRetryInput {
  /** The URL of the request that was just paid. The proof is bound to it. */
  url: string
  /** The credential chain id; the challenge must offer it. */
  chainId: number | undefined
  /** The payer's address, read from the key by the caller. */
  address: string
  /** Sign an EIP-191 message with the payer's key. Called only with a message `siwx.ts` composed. */
  signMessage: (message: string) => Promise<string>
  /** The first answer, already classified as a failed call, and its parsed body. */
  first: { answer: MerchantCallFailedAfterSettlement; body: unknown }
  /** Re-send the request that was paid, unchanged, with this proof header added. */
  send: (signInWithXHeader: string) => Promise<Response>
  sleep: (ms: number) => Promise<void>
  now?: () => Date
}

/** The settled answers after which presenting the payment again, with a proof, can deliver the call. */
const RETRYABLE: readonly MerchantSettledAnswerCode[] = [
  'upstream_failed_after_settlement',
  'payment_retry_needs_proof',
  'at_capacity_after_settlement',
]

function challengeOf(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  return (body as { sign_in_with_x?: unknown }).sign_in_with_x
}

/** The fields of a challenge the unattended path refuses to sign, wherever the challenge keeps its info. */
const UNATTENDED_REFUSED_FIELDS = ['statement', 'resources', 'requestId', 'notBefore'] as const

function unattendedExtrasOf(challenge: unknown): string | null {
  if (typeof challenge !== 'object' || challenge === null || Array.isArray(challenge)) return null
  const outer = challenge as Record<string, unknown>
  const info = typeof outer.info === 'object' && outer.info !== null && !Array.isArray(outer.info) ? (outer.info as Record<string, unknown>) : {}
  for (const field of UNATTENDED_REFUSED_FIELDS) {
    if (outer[field] !== undefined || info[field] !== undefined) return field
  }
  return null
}

function waitSecondsOf(body: unknown): number {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 0
  const value = (body as { retry_after_seconds?: unknown }).retry_after_seconds
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.min(value, MAX_SETTLED_CALL_WAIT_SECONDS)
}

async function readJson(response: Response): Promise<unknown> {
  if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) return undefined
  try {
    return JSON.parse(await response.clone().text()) as unknown
  } catch {
    return undefined
  }
}

export async function retrySettledCall(input: SettledCallRetryInput): Promise<SettledCallRetryResult> {
  const settlementTxHash = input.first.answer.settlementTxHash
  let code: MerchantSettledAnswerCode = input.first.answer.code
  let body: unknown = input.first.body
  let last: Response | null = null
  let retries = 0

  for (;;) {
    if (code === 'payment_in_flight') return { outcome: 'not_delivered', stop: 'call_in_flight', code, response: last, retries }
    if (code === 'payment_already_delivered') {
      return { outcome: 'not_delivered', stop: 'already_delivered', code, response: last, retries }
    }
    if (!RETRYABLE.includes(code)) return { outcome: 'not_delivered', stop: 'merchant_stopped', code, response: last, retries }
    if (retries >= MAX_SETTLED_CALL_RETRIES) {
      return { outcome: 'not_delivered', stop: 'retry_cap_reached', code, response: last, retries }
    }
    const challenge = challengeOf(body)
    if (challenge === undefined) return { outcome: 'not_delivered', stop: 'no_challenge', code, response: last, retries }
    // This path signs unattended, so it signs the bare sign-in and nothing a
    // merchant can add to it: free text (`statement`), other sites
    // (`resources`), an opaque id (`requestId`) or a start time (`notBefore`).
    // A merchant kit proxy's challenge carries none of them, and its proof
    // check refuses a proof that names one. The signer's tool, where an agent
    // asks for the signature, keeps accepting them.
    const extra = unattendedExtrasOf(challenge)
    if (extra !== null) {
      return {
        outcome: 'not_delivered',
        stop: 'challenge_refused',
        code,
        response: last,
        retries,
        detail: `the challenge carries "${extra}", which an unattended sign-in never signs`,
      }
    }

    // Validated against the URL just paid, before anything is signed.
    let header: string
    try {
      const fields = validateSiwxChallenge({ url: input.url, challenge, chainId: input.chainId, now: input.now?.() })
      const signature = await input.signMessage(composeSiwxMessage(fields, input.address))
      header = encodeSiwxHeader(buildSiwxPayload(fields, input.address, signature))
    } catch (err) {
      if (!(err instanceof HavenSiwxChallengeError)) throw err
      return { outcome: 'not_delivered', stop: 'challenge_refused', code, response: last, retries, detail: err.message }
    }

    const wait = code === 'at_capacity_after_settlement' ? waitSecondsOf(body) : 0
    if (wait > 0) await input.sleep(wait * 1000)

    retries += 1
    try {
      last = await input.send(header)
    } catch {
      return { outcome: 'not_delivered', stop: 'send_failed', code, response: last, retries }
    }

    if (last.status < 200 || last.status >= 300) {
      return { outcome: 'not_delivered', stop: 'unrecognised_answer', response: last, retries }
    }
    body = await readJson(last)
    const answer = merchantSettledAnswerFor(last.status, body, settlementTxHash)
    if (answer === null) {
      // A 2xx that is not a settled answer for THIS payment. Either the call
      // was delivered, or the body wears the settled wrapper in a way this
      // SDK cannot read: another payment's settlement, or an unknown error.
      if (merchantSettledAnswerFor(last.status, body) !== null || isUnknownSettledAnswer(last.status, body)) {
        return { outcome: 'not_delivered', stop: 'unrecognised_answer', response: last, retries }
      }
      return { outcome: 'delivered', response: last, retries }
    }
    code = answer.code
  }
}
