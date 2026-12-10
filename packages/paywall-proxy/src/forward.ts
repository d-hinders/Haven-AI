/**
 * Forwarding a settled payment's request to the upstream
 * (docs/architecture/12-merchant-kit.md §7, §6 "What the upstream call failed
 * means"). Called only after settlement is confirmed; it is the only place the
 * upstream key is ever put on a request.
 *
 * #5130: a free route's call goes through the same builder and the same body
 * limits, but the upstream's own status and body are passed through — only
 * 401, 402, 403 and 407 are refused, because on a keyed upstream they mean the
 * merchant's key was refused and an anonymous caller is not told so in the
 * upstream's words.
 */
import type { UpstreamConfig } from './config.js'

/**
 * #5183: the payment's own reference, as request headers on a forwarded paid
 * call (§7). The names are the owner's (2026-12-09); the payer's address is
 * deliberately not among them (owner decision 3).
 */
export const PAYMENT_HEADERS = {
  reference: 'Payment-Reference',
  transaction: 'Payment-Transaction',
  product: 'Payment-Product',
  network: 'Payment-Network',
} as const

/**
 * What a forwarded paid call says about the payment that bought it (#5183).
 * Every value comes from the payment's own record, so it is the same on every
 * forward of one payment — after a restart, and on a forward served on a
 * SIGN-IN-WITH-X proof.
 */
export interface PaymentHeaders {
  /** The `merchantReference` the store reserved for the payment. */
  reference: string
  /** The settlement transaction hash — never the funding transaction a Haven buyer may see first. */
  transaction: string
  /** The product `id` the payment was reserved for. */
  product: string
  /** The chain the payment settled on, as the record carries it (`eip155:84532`). */
  network: string
}

/** Request headers removed before forwarding (§7). Compared lower-case. */
export const STRIPPED_REQUEST_HEADERS: ReadonlySet<string> = new Set(
  [
    'PAYMENT-SIGNATURE',
    'X-PAYMENT',
    'X-Tax-Declaration',
    'SIGN-IN-WITH-X',
    'Authorization',
    'Cookie',
    'Proxy-Authorization',
    'Host',
    'Content-Length',
    'Transfer-Encoding',
    'Connection',
    'Keep-Alive',
    'TE',
    'Trailer',
    'Upgrade',
    // #5183: the payment's own reference is the proxy's to set, never the
    // caller's. `Payment-Payer` is stripped too, though the proxy never sets
    // it (owner decision 3), so a caller cannot make the upstream believe the
    // proxy named a payer.
    'Payment-Reference',
    'Payment-Transaction',
    'Payment-Product',
    'Payment-Network',
    'Payment-Payer',
    // Review of #4893: Node's fetch refuses an `Expect` header ("expect header
    // not supported"), so forwarding a buyer's `Expect: 100-continue` failed
    // every settled call before it reached the upstream.
    'Expect',
    'X-Forwarded-For',
    'X-Forwarded-Host',
    'X-Forwarded-Proto',
    'Forwarded',
    'X-Real-IP',
    'x402-wallet',
    'mcp-session-id',
  ].map((h) => h.toLowerCase()),
)

/** Response headers never passed to the buyer: the upstream's payment and receipt headers (§7), and framing the proxy re-does. */
export const STRIPPED_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'payment-required',
  'payment-response',
  'x-receipt-json',
  'x-receipt-url',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'trailer',
  'upgrade',
])

export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024

export type UpstreamFailureReason =
  | 'upstream_timeout'
  | 'upstream_unreachable'
  | 'upstream_status'
  | 'upstream_auth_refused'
  /** #5154: an upstream 402, which several APIs answer for their own billing state. */
  | 'upstream_payment_required'
  | 'response_too_large'
  | 'buyer_disconnected'

export type UpstreamResult =
  | { kind: 'delivered'; status: number; headers: [string, string][]; body: Buffer }
  | { kind: 'failed'; reason: UpstreamFailureReason; upstreamStatus?: number }
  /**
   * #5130: a free call whose upstream answered 401, 402, 403 or 407. The body is
   * dropped. #5154: `reason` tells a 402 (the upstream wants payment from the
   * merchant) from a refused key.
   */
  | { kind: 'auth_refused'; upstreamStatus: number; reason: 'upstream_auth_refused' | 'upstream_payment_required' }

/**
 * The headers the upstream call carries: the buyer's, minus the stripped ones,
 * plus the merchant's key, plus — on a paid call — the payment's own reference
 * (#5183). A free call passes no `payment` and carries none of the payment
 * headers.
 */
export function buildUpstreamHeaders(
  incoming: Readonly<Record<string, string | string[] | undefined>>,
  upstream: UpstreamConfig,
  payment?: PaymentHeaders,
): Headers {
  const headers = new Headers()
  // Hop-by-hop headers the buyer named in `Connection` are not forwarded either.
  const connection = incoming.connection ?? incoming.Connection
  const hopByHop = new Set(
    (Array.isArray(connection) ? connection.join(',') : connection ?? '')
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  )
  for (const [name, value] of Object.entries(incoming)) {
    const lower = name.toLowerCase()
    if (value === undefined || STRIPPED_REQUEST_HEADERS.has(lower) || hopByHop.has(lower)) continue
    headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  // `set` replaces whatever the buyer sent under this name, case-insensitively.
  // #5060: with `UPSTREAM_AUTH=none` the upstream gets no auth header at all;
  // the buyer's own `Authorization` was already stripped above.
  if (upstream.auth !== 'none') {
    headers.set(upstream.authHeader, upstream.authScheme ? `${upstream.authScheme} ${upstream.apiKey}` : upstream.apiKey)
  }
  // #5183: the payment's own reference, set after the caller's headers so a
  // caller's value under any of these names is replaced, never forwarded. The
  // four names are in the strip list above, so this is the only way they reach
  // the upstream.
  if (payment) {
    headers.set(PAYMENT_HEADERS.reference, payment.reference)
    headers.set(PAYMENT_HEADERS.transaction, payment.transaction)
    headers.set(PAYMENT_HEADERS.product, payment.product)
    headers.set(PAYMENT_HEADERS.network, payment.network)
  }
  return headers
}

export function upstreamUrl(upstream: UpstreamConfig, subPath: string, search: string): URL {
  const url = new URL(upstream.baseUrl.href)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${subPath === '/' ? '' : subPath}` || '/'
  url.search = search
  return url
}

/**
 * 5xx, 408 and 429 failed; 401, 403 and 407 mean the merchant's own key was
 * refused; 402 is its own case (#5154), because several APIs answer it for
 * their own billing state rather than for a wrong key.
 */
export function classifyUpstreamStatus(status: number): 'delivered' | 'failed' | 'auth_refused' | 'payment_required' {
  if (status >= 500 || status === 408 || status === 429) return 'failed'
  if (status === 402) return 'payment_required'
  if (status === 401 || status === 403 || status === 407) return 'auth_refused'
  return 'delivered'
}

export async function callUpstream(params: {
  /** The matched product's or free route's upstream (`upstreamFor`), never one chosen by the request (#5126). */
  upstream: UpstreamConfig
  method: string
  subPath: string
  search: string
  incomingHeaders: Readonly<Record<string, string | string[] | undefined>>
  body: Buffer | undefined
  signal: AbortSignal
  /** Why the signal fired, when it did. */
  abortReason: () => 'timeout' | 'buyer_disconnected' | undefined
  fetchImpl: typeof fetch
  /**
   * #5130: a free call passes the upstream's own status and body through, so
   * only 401, 402, 403 and 407 are refused. A paid call keeps the paid rule:
   * 5xx, 408 and 429 are failures and their bodies are dropped.
   */
  free?: boolean
  /**
   * #5183: the payment's own reference, sent as request headers on a paid
   * call. A free call passes none.
   */
  payment?: PaymentHeaders
}): Promise<UpstreamResult> {
  const failedByAbort = (): UpstreamResult => ({
    kind: 'failed',
    reason: params.abortReason() === 'buyer_disconnected' ? 'buyer_disconnected' : 'upstream_timeout',
  })
  let response: Response
  try {
    response = await params.fetchImpl(upstreamUrl(params.upstream, params.subPath, params.search), {
      method: params.method,
      headers: buildUpstreamHeaders(params.incomingHeaders, params.upstream, params.payment),
      ...(params.body && params.method !== 'GET' && params.method !== 'HEAD' ? { body: new Uint8Array(params.body) } : {}),
      // A 3xx is not followed (§6).
      redirect: 'manual',
      signal: params.signal,
    })
  } catch {
    return params.signal.aborted ? failedByAbort() : { kind: 'failed', reason: 'upstream_unreachable' }
  }

  const status = response.status
  const classification = classifyUpstreamStatus(status)
  if (classification === 'auth_refused' || classification === 'payment_required') {
    // The body is not needed: release the connection.
    void response.body?.cancel().catch(() => undefined)
    // #5154: a 402 is its own reason, so a merchant can tell "the upstream
    // wants payment from me" from "my key is wrong".
    const reason = classification === 'payment_required' ? 'upstream_payment_required' : 'upstream_auth_refused'
    // #5130: on a free call the proxy answers this itself, with no upstream body or headers.
    if (params.free) return { kind: 'auth_refused', upstreamStatus: status, reason }
    return { kind: 'failed', reason, upstreamStatus: status }
  }
  if (classification === 'failed' && !params.free) {
    // The body is not needed: release the connection.
    void response.body?.cancel().catch(() => undefined)
    return { kind: 'failed', reason: 'upstream_status', upstreamStatus: status }
  }

  // Buffer the body up to the cap; the whole call, headers and body, is under the one deadline (the signal).
  const chunks: Buffer[] = []
  let total = 0
  try {
    const reader = response.body?.getReader()
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_RESPONSE_BYTES) {
          void reader.cancel().catch(() => undefined)
          return { kind: 'failed', reason: 'response_too_large', upstreamStatus: status }
        }
        chunks.push(Buffer.from(value))
      }
    }
  } catch {
    return params.signal.aborted ? failedByAbort() : { kind: 'failed', reason: 'upstream_unreachable', upstreamStatus: status }
  }
  const body = Buffer.concat(chunks)

  // A body shorter than the upstream's own Content-Length is truncated.
  const declared = response.headers.get('content-length')
  if (declared !== null && /^\d+$/.test(declared) && !response.headers.get('content-encoding') && Number(declared) !== body.length) {
    return { kind: 'failed', reason: 'upstream_unreachable', upstreamStatus: status }
  }
  // An SSE stream without the terminal event is truncated (§6).
  if ((response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream') && !body.toString('utf8').includes('data: [DONE]')) {
    return { kind: 'failed', reason: 'upstream_unreachable', upstreamStatus: status }
  }

  const headers: [string, string][] = []
  response.headers.forEach((value, name) => {
    if (!STRIPPED_RESPONSE_HEADERS.has(name.toLowerCase())) headers.push([name, value])
  })
  return { kind: 'delivered', status, headers, body }
}

/**
 * Set or lower the output-token cap on a chat-completions body (§7). The cap
 * is carried by `max_tokens`; `max_completion_tokens` is set too when the
 * buyer sent it. A value the buyer set lower is never raised. Returns
 * undefined when the cap cannot be set (the body is not a chat completion).
 */
export function applyOutputTokenCap(body: unknown, cap: number): Buffer | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  if (!Array.isArray(record.messages)) return undefined
  const lowered = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 1 && value < cap ? value : cap
  record.max_tokens = lowered(record.max_tokens)
  if ('max_completion_tokens' in record) record.max_completion_tokens = lowered(record.max_completion_tokens)
  return Buffer.from(JSON.stringify(record), 'utf8')
}

// ---- the pre-payment check (#5184) ---------------------------------------

/**
 * #5184: the closed set of codes a refused caller is told (owner decision 6).
 * The upstream's own words never reach the caller, and neither does a value the
 * buyer sent.
 */
export type SellCheckCode = 'not_found' | 'not_allowed' | 'unavailable'

/** #5184: what the product's check said. */
export type SellCheckAnswer = { kind: 'sell' } | { kind: 'refuse'; code: SellCheckCode }

/**
 * #5184: the check's own deadline. It runs before the buyer pays, on the unpaid
 * path, so it is short: the upstream call's own deadline (`UPSTREAM_TIMEOUT_MS`,
 * up to 180 s) is far too long to hold a buyer who has not been charged yet.
 */
export const SELL_CHECK_TIMEOUT_MS = 5_000

/** #5184: the most of the check's answer the proxy reads. The answer is one word. */
export const SELL_CHECK_MAX_BYTES = 4_096

/**
 * #5184: call the product's check — a `GET` on the product's own upstream,
 * carrying the merchant's key as a forward does and the request's path
 * parameters, and nothing else: no body, no query, no buyer header.
 *
 * The answer is `sell` or a refusal, and the mapping is the proxy's own:
 *
 * - a 200 whose body, trimmed, is exactly `sell` sells;
 * - a 200 with any other body — `refuse`, an unknown value, or one that does
 *   not parse — is `not_allowed`: the merchant answered and did not say sell;
 * - a 404 is `not_found`: the check route's own answer for a target that does
 *   not exist;
 * - any other status, a timeout, a network error, or an answer over
 *   `SELL_CHECK_MAX_BYTES` is `unavailable`: the merchant could not answer.
 *
 * The body is never logged and never returned.
 */
export async function callSellCheck(params: {
  /** The product's own upstream (`upstreamFor`), never one chosen by the request. */
  upstream: UpstreamConfig
  /** The check route's path, with the request's path parameters filled in. */
  path: string
  signal: AbortSignal
  fetchImpl: typeof fetch
}): Promise<SellCheckAnswer> {
  let response: Response
  try {
    response = await params.fetchImpl(upstreamUrl(params.upstream, params.path, ''), {
      method: 'GET',
      // The merchant's key, built by the same function a forward uses. No
      // buyer header at all: the check sees the path parameters and nothing else.
      headers: buildUpstreamHeaders({}, params.upstream),
      // A 3xx is not followed, as on the live path.
      redirect: 'manual',
      signal: params.signal,
    })
  } catch {
    return { kind: 'refuse', code: 'unavailable' }
  }

  const status = response.status
  if (status === 404) {
    void response.body?.cancel().catch(() => undefined)
    return { kind: 'refuse', code: 'not_found' }
  }
  if (status !== 200) {
    void response.body?.cancel().catch(() => undefined)
    return { kind: 'refuse', code: 'unavailable' }
  }

  const chunks: Buffer[] = []
  let total = 0
  try {
    const reader = response.body?.getReader()
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > SELL_CHECK_MAX_BYTES) {
          void reader.cancel().catch(() => undefined)
          return { kind: 'refuse', code: 'unavailable' }
        }
        chunks.push(Buffer.from(value))
      }
    }
  } catch {
    return { kind: 'refuse', code: 'unavailable' }
  }

  // Exactly `sell`, trimmed, is the only answer that sells. Anything else on a
  // 200 refuses: never a sale.
  return Buffer.concat(chunks).toString('utf8').trim() === 'sell'
    ? { kind: 'sell' }
    : { kind: 'refuse', code: 'not_allowed' }
}
