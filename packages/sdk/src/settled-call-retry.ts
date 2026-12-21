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

/**
 * The whole of what an unattended sign-in may carry: the six fields of
 * `buildSiwxChallenge` in `packages/paywall-proxy/src/siwx.ts`, plus the two a
 * flattened challenge adds for its chain.
 */
const UNATTENDED_INFO_FIELDS: readonly string[] = ['domain', 'uri', 'version', 'nonce', 'issuedAt', 'expirationTime', 'chainId', 'type']
const UNATTENDED_WRAPPER_FIELDS: readonly string[] = ['info', 'supportedChains', 'schema']
/**
 * The proxy's nonce is 32 lower-case hex characters. Hex only, of a bounded
 * length: letters and digits at large would let a nonce spell a sentence, and
 * sixteen hex digits cannot.
 */
const UNATTENDED_NONCE = /^[0-9a-f]{16,64}$/
/** A UTC timestamp as `Date.prototype.toISOString` writes it, with or without milliseconds. Nothing else parses as one. */
const UNATTENDED_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

/**
 * Why this challenge is not one the unattended path signs, or `null` when it
 * is. Stricter than `siwx.ts` on purpose: that validator accepts any single-line
 * URI of the right origin, any string `Date.parse` reads and a nonce of any
 * length, each of which is room for a merchant's own words in a message signed
 * with no one looking.
 */
function unattendedChallengeProblem(challenge: unknown, url: string): string | null {
  if (typeof challenge !== 'object' || challenge === null || Array.isArray(challenge)) return 'the challenge is not an object'
  const outer = challenge as Record<string, unknown>
  const wrapped = typeof outer.info === 'object' && outer.info !== null && !Array.isArray(outer.info)
  if ('info' in outer && !wrapped) return 'the challenge\'s info is not an object'
  const info = wrapped ? (outer.info as Record<string, unknown>) : outer
  const allowedOuter = wrapped ? UNATTENDED_WRAPPER_FIELDS : [...UNATTENDED_INFO_FIELDS, 'supportedChains', 'schema']
  for (const key of Object.keys(outer)) {
    if (!allowedOuter.includes(key)) return `the challenge carries "${key}", which an unattended sign-in never signs`
  }
  if (wrapped) {
    for (const key of Object.keys(info)) {
      if (!UNATTENDED_INFO_FIELDS.includes(key)) return `the challenge carries "${key}", which an unattended sign-in never signs`
    }
  }
  let paid: URL
  try {
    paid = new URL(url)
  } catch {
    return 'the URL just paid is not a valid absolute URL'
  }
  // The validator compares the domain to the host without regard to case and
  // then writes it into the message as given, so a merchant could choose its
  // casing, and a character that lower-cases to an ASCII letter. The proxy
  // issues the host as the URL parser gives it; that and nothing else is signed.
  if (info.domain !== paid.host) {
    return 'the challenge\'s domain is not exactly the host of the URL just paid'
  }
  if (info.uri !== `${paid.origin}${paid.pathname}`) {
    return 'the challenge\'s uri is not exactly the origin and path of the URL just paid'
  }
  if (typeof info.nonce !== 'string' || !UNATTENDED_NONCE.test(info.nonce)) {
    return 'the challenge\'s nonce is not 16 to 64 lower-case hex digits'
  }
  for (const field of ['issuedAt', 'expirationTime'] as const) {
    const value = info[field]
    if (typeof value !== 'string' || !UNATTENDED_TIMESTAMP.test(value)) {
      return `the challenge\'s ${field} is not a plain UTC timestamp`
    }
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
    // This path signs unattended, so it signs exactly the challenge a merchant
    // kit proxy issues and nothing a merchant can add to or hide in one. That
    // is an allow-list of fields with a strict shape each, checked here before
    // `siwx.ts` validates and composes. The signer's tool, where an agent asks
    // for the signature, keeps `siwx.ts`'s wider grammar.
    const problem = unattendedChallengeProblem(challenge, input.url)
    if (problem !== null) {
      return { outcome: 'not_delivered', stop: 'challenge_refused', code, response: last, retries, detail: problem }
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
