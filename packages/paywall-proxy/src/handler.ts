/**
 * The proxy's request handling: docs/architecture/12-merchant-kit.md §6-§8.
 *
 * The order of checks on a paid request is the design's (§8): the body checks
 * (JSON, `model`, the cap, the size); the payment's key, looked up in the
 * store (a known key is answered from its record); the payment checks (an
 * unknown key only); the per-IP rate limit and the verify cap; reserve; the
 * chain read, verify, the upstream slot and settle; then forward. A forward
 * other than the reserving request's first needs a SIGN-IN-WITH-X proof from
 * the payer (§6). Nothing is forwarded, and the upstream key is never sent,
 * until settlement is confirmed. The proxy has no settlement key and never
 * submits a transaction: it asks Coinbase's facilitator through the shared
 * core, and reads the chain to learn what happened when the answer is lost.
 *
 * #5130: a route the merchant listed as free is forwarded without a payment.
 * It makes no verify, settle or chain call, writes nothing to the store, sends
 * no sale record and issues no receipt; it takes its own limits (a per-address
 * rate and concurrency, the route's rate across all callers, and a global cap
 * on free forwards in flight) and never the per-address allowance or the
 * upstream slots a payment uses. Its answer is the upstream's own status and
 * body, never the paid wrapper.
 *
 * #5184: a product may declare a `sell_check` — a route on its own upstream the
 * proxy calls with the request's path parameters, and nothing else, before it
 * asks for payment. The check decides wherever `input_schema` decides: on the
 * unpaid request, on a payment the proxy has not seen before it is verified,
 * and on a settled payment that is forwarded again. A refusal before settlement
 * is a 400 `sell_check_refused` with no challenge; a refusal on a settled
 * payment is a 200 with the same error, forwards nothing and uses no forward.
 * The invariant is that nothing settles and nothing is forwarded without a
 * `sell` from the check made for that request.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getAddress, isAddress, type Address, type Hex } from 'viem'
import { SettleError, VerifyError, type PaymentPayload, type PaymentRequired, type SettleResponse } from '@x402/core/types'
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http'
import {
  AuthorizationAlreadyUsedError,
  CDP_CALL_TIMEOUT_MS,
  MAX_FORWARDS_PER_PAYMENT,
  NONCE_RE,
  PaymentError,
  SETTLE_RESOLVE_MS,
  X_TAX_DECLARATION_HEADER,
  assertExtensionsEchoed,
  authorizationDigest,
  decodePayment,
  describeError,
  newMerchantReference,
  paymentStoreKey,
  parseExactEvmPayload,
  recoverUsedAuthorization,
  settleThroughCdp,
  verifyCdpAuthorization,
  type CdpFacilitator,
  type CdpSettlementConfig,
  type ConsumedPaymentRecord,
  type Eip3009Authorization,
  type InvoiceJson,
} from '@haven_ai/merchant-payments'
import { buildVersion } from './build.js'
import { buildChallenge, refusalWithChallenge } from './challenge.js'
import { encodeV1PaymentResponse, isV1Payment, normalizeV1Payment, refusalWithV1Challenge } from './x402-v1.js'
import { isLoopbackHost, secretValues, upstreamFor, type ProxyConfig } from './config.js'
import { DISCOVERY_PATH, buildDiscoveryDocument } from './discovery.js'
import { applyOutputTokenCap, callSellCheck, callUpstream, SELL_CHECK_TIMEOUT_MS, type PaymentHeaders, type SellCheckCode, type UpstreamFailureReason } from './forward.js'
import { DEFAULT_LIMITS, Gate, IpLimiter, RouteRateLimiter, type LimitSettings, type Permit } from './limits.js'
import { redactor, type LogFn } from './log.js'
import { inputValidatorFor, isJsonContentType, type InputSchemaError } from './input-schema.js'
import {
  assertFreeRoutesConfigured,
  assertUpstreamsConfigured,
  indexProducts,
  matchRoute,
  matchRoutesOnPath,
  refusedParameter,
  type FreeRoute,
  type Product,
  type RefusedParameter,
} from './products.js'
import { buildReceiptForPayment, encodeReceiptHeader } from './receipt.js'
import type { SalesReporter } from './sales.js'
import { SALES_KEY_STATE_TEXT, type SalesKeyTracker } from './sales-key.js'
import { buildSiwxChallenge, checkSiwxProof, siwxBinding, type SiwxChallenge } from './siwx.js'
import type { SqliteConsumedPaymentStore } from './sqlite-store.js'
import { createUnpaidTrace, type RateLimit, type UnpaidTrace } from './unpaid-trace.js'
import { createUpstreamHealth, upstreamNameFor, type TrialPermit, type UpstreamRefusalReason } from './upstream-health.js'

export const MAX_REQUEST_BODY_BYTES = 1024 * 1024
/** An oversized body is read and discarded up to this many bytes, so its 413 can be delivered; past it the connection is cut. */
const DRAIN_LIMIT_BYTES = 8 * MAX_REQUEST_BODY_BYTES
/** `Retry-After`, seconds, on a 503 `settlement_unknown`. */
const SETTLEMENT_RETRY_SECONDS = 5
/** `Retry-After`, seconds, on an `at_capacity` answer: the upstream slot wait. */
const AT_CAPACITY_RETRY_SECONDS = 10

export interface ProxyDeps {
  config: ProxyConfig
  products: readonly Product[]
  /** #5130: the routes the proxy forwards without a payment. */
  freeRoutes?: readonly FreeRoute[]
  /** The products file's last change, for the discovery document's `updated` (§4). */
  updated?: string
  store: SqliteConsumedPaymentStore
  /**
   * The facilitator and chain reader. Absent only in preview (#5160), where no
   * payment is ever verified or settled; `settlementConfig` refuses to hand out
   * a missing one, so a preview that reached a payment path would fail loudly
   * rather than settle.
   */
  cdp?: CdpSettlementConfig
  log: LogFn
  /** §5: the sales reporter, present only when reporting is on. */
  sales?: SalesReporter
  /** #5153: what Haven says about the Sales key, for `/healthz`. `not verified` when absent. */
  salesKey?: SalesKeyTracker
  /**
   * #5153: the trace of unpaid answers. `startProxy` passes one it flushes every
   * minute and on close; without one the handler keeps its own, which writes
   * only when flushed.
   */
  trace?: UnpaidTrace
  fetchImpl?: typeof fetch
  now?: () => Date
  /** How long a holder polls the chain for a lost settle answer. Default `SETTLE_RESOLVE_MS`. */
  settleResolveMs?: number
  settlePollMs?: number
  /** #5184: the check's own deadline. Default `SELL_CHECK_TIMEOUT_MS`. */
  sellCheckTimeoutMs?: number
  /** Tests only; the deployed proxy uses the config's (bounded) value. */
  reservationDeadlineMs?: number
  /** Tests only: the deployed proxy uses `DEFAULT_LIMITS` (§7). */
  limits?: Partial<LimitSettings>
}

interface Problem {
  status: number
  error: string
  message: string
  /** `invalid_request_body` only (#4988): where the body fails the product's schema, never a value from it. */
  errors?: InputSchemaError[]
  /** #4989: the field the body got wrong, as a JSON pointer (`/messages`). */
  field?: string
  /** #4989: what would be accepted. */
  expected?: unknown
  /** #4989: what to do next, in words. */
  next?: string
}

/**
 * #4989: the refusal code for a payment error. It reads the code the error
 * carries, never its message text: rewording a `PaymentError` message must not
 * change the answer. An error with no code is `payment_invalid`.
 */
export function refusalCodeFor(err: unknown): string {
  return err instanceof PaymentError && err.code !== undefined ? err.code : 'payment_invalid'
}

/** #4989: the machine-readable extras a `PaymentError` carries, for a refusal body. */
function paymentErrorDetails(err: PaymentError): Record<string, unknown> {
  return {
    ...(err.field !== undefined ? { field: err.field } : {}),
    ...(err.expected !== undefined ? { expected: err.expected } : {}),
    ...(err.next !== undefined ? { next: err.next } : {}),
  }
}

/** #4988: the body fails the product's `input_schema`. A 400 with no challenge: the request cannot be bought as it is. */
function invalidRequestBody(errors: InputSchemaError[]): Problem {
  const [first] = errors
  const message =
    first?.rule === 'content_type'
      ? 'This product takes a JSON request body: send it with Content-Type: application/json.'
      : first?.rule === 'json'
        ? "The request body is not JSON, and this product's input_schema needs a JSON body."
        : "The request body does not match this product's input_schema (listed at /.well-known/x402). Each entry in errors names a field as a JSON pointer and the schema rule it fails."
  return { status: 400, error: 'invalid_request_body', message, errors }
}

/** What the request's body allowed: the selected product and the body to forward, or why neither. */
interface BodyOutcome {
  product?: Product
  forwardBody?: Buffer
  problem?: Problem
}

/** Everything a request knows about its payment once the key is derived. */
interface PaymentContext {
  header: string
  payload: PaymentPayload
  authorization: Eip3009Authorization
  signature: Hex
  key: string
  digest: string
  payer: Address
}

type VerifiedCheck = Awaited<ReturnType<typeof verifyCdpAuthorization>>

interface RequestContext {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  subPath: string
  resourceUrl: string
  /** The client address the per-IP limits count against (§7). */
  ip: string
  /** #5184: the matched route's path parameters, raw (still percent-encoded), by name. */
  params: Readonly<Record<string, string>>
  body: BodyOutcome
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export function createProxyHandler(deps: ProxyDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { config, store, cdp, log } = deps
  /**
   * #5160: the facilitator and chain reader, or a loud failure. Preview has
   * none, and refuses every payment before this is reached; a preview that got
   * here would be a bug, and it must not settle.
   */
  function settlementConfig(): CdpSettlementConfig {
    if (cdp === undefined) throw new Error('no facilitator is configured: preview mode takes no payment')
    return cdp
  }
  const sales = deps.sales
  const trace = deps.trace ?? createUnpaidTrace({ log })
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? (() => new Date())
  const settleResolveMs = deps.settleResolveMs ?? SETTLE_RESOLVE_MS
  const settlePollMs = deps.settlePollMs ?? 2_000
  const sellCheckTimeoutMs = deps.sellCheckTimeoutMs ?? SELL_CHECK_TIMEOUT_MS
  const reservationDeadlineMs = deps.reservationDeadlineMs ?? config.reservationDeadlineMs
  const freeRoutes = deps.freeRoutes ?? []
  // #5126, #5130: a product or a free route on an upstream nobody configured
  // never reaches a settle or a forward.
  assertUpstreamsConfigured(deps.products, Object.keys(config.upstreams), freeRoutes)
  // #5130: a free route on a keyed upstream may not carry a path parameter.
  assertFreeRoutesConfigured(freeRoutes, config.upstreams)
  // #5129, #5130: literal routes by exact method and path, and template routes
  // matched segment by segment. A literal route wins over a template for one
  // method. Products and free routes are one set.
  const routes = indexProducts(deps.products, freeRoutes)
  /** §5: a settled payment's product, by the id the store recorded. */
  const productById = new Map(deps.products.map((product) => [product.id, product]))
  // §4: the document is built once, from the products file read at startup, so
  // a change to the file reaches readers when the proxy restarts.
  const discovery = buildDiscoveryDocument({
    config,
    products: deps.products,
    freeRoutes,
    ...(deps.updated !== undefined ? { updated: deps.updated } : {}),
  })
  const takeoverMs = config.upstreamTimeoutMs + 30_000
  // A secret that reached a response body by mistake is still never sent.
  const redact = redactor(secretValues(config))

  /** Reservation holders live in THIS process: key -> when the reservation was made (monotonic). */
  const holders = new Map<string, number>()
  /** Chain resolutions in flight, so a burst of replays costs one bounded resolve per key. */
  const resolving = new Set<string>()

  const limits: LimitSettings = { ...DEFAULT_LIMITS, ...deps.limits }
  const ipLimiter = new IpLimiter(limits)
  /** §7: concurrent verify calls, taken without waiting before `reserve`. */
  const verifyGate = new Gate(limits.verifyConcurrency)
  /** §7: concurrent upstream calls, taken after verify and before settle, or before a known key's forward. */
  const upstreamGate = new Gate(limits.upstreamConcurrency)
  // #5130: free routes have their own limits, so free traffic cannot take the
  // per-address allowance or the upstream slots a payment uses.
  const freeIpLimiter = new IpLimiter({
    unpaidPerMinute: limits.freePerMinute,
    unpaidBurst: limits.freeBurst,
    unpaidConcurrentPerIp: limits.freeConcurrentPerIp,
  })
  /** #5130: each free route's rate across all callers, in memory for this process. */
  const freeRouteRates = new RouteRateLimiter()
  /** #5130: free forwards in flight across all callers. Never queued with paid calls. */
  const freeGate = new Gate(limits.freeConcurrency)
  // #5184: a product's `sell_check` has its own bounds. An unpaid request's
  // check draws from a per-address allowance, and the check of a payment the
  // store already holds from a per-payment one of the same size. The
  // concurrency bound across callers is the gates below, never the 32 upstream
  // slots a paid forward uses.
  //
  // #5215 (owner decision 2026-12-20): a payment header the store does not know
  // is not yet a payment, and counts as unpaid. Its check draws from the SAME
  // per-address allowance as an unpaid request's, keyed by the client address,
  // never by the payer and nonce the caller wrote: those are free to change,
  // and a per-payment allowance keyed by them was a fresh allowance on every
  // request.
  const sellCheckAllowance = {
    unpaidPerMinute: limits.sellCheckPerMinute,
    unpaidBurst: limits.sellCheckBurst,
    unpaidConcurrentPerIp: limits.sellCheckConcurrency,
  }
  // #5215: on this limiter `enter()` is used too, for a header nothing has
  // verified: one address holds at most `unpaidConcurrentPerIp` such checks in
  // flight. It is a count of its own, not the address's unpaid request slots,
  // so a request with a payment header still does not count toward those
  // (§7: Haven's shared address is not limited to 10 payments in flight).
  const sellCheckUnpaidLimiter = new IpLimiter({ ...sellCheckAllowance, unpaidConcurrentPerIp: limits.unpaidConcurrentPerIp })
  const sellCheckPaidLimiter = new IpLimiter(sellCheckAllowance)
  /**
   * #5184: checks in flight across all callers, taken without waiting. Separate
   * gates: unpaid checks must not be able to stop a paid call's check (owner
   * decision 7), and no gate is the 32 upstream slots a paid forward uses.
   *
   * #5215: three, not two. A header nothing has verified never holds the paid
   * gate, which is now for payments the store holds. It has a gate of its own
   * and not the unpaid one, so that plain unpaid checks in flight still cannot
   * stop the check of a first payment. One address cannot fill that gate: it
   * holds at most `unpaidConcurrentPerIp` such checks in flight, which is fewer
   * than the gate's permits.
   */
  const sellCheckUnpaidGate = new Gate(limits.sellCheckConcurrency)
  const sellCheckUnverifiedGate = new Gate(limits.sellCheckConcurrency)
  const sellCheckPaidGate = new Gate(limits.sellCheckConcurrency)
  // #5154: whether an upstream is refusing the merchant's key. A paid call's
  // refusal stops new payments for that upstream's products; a free route's
  // refusal is logged and does not.
  const upstreamHealth = createUpstreamHealth({ upstreams: config.upstreams, log, fetchImpl, now })

  // ---- responses --------------------------------------------------------

  function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    if (res.headersSent) {
      res.end()
      return
    }
    const text = redact(JSON.stringify(body))
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(text),
      ...headers,
    })
    res.end(text)
  }

  function refuse(res: ServerResponse, status: number, error: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): void {
    send(res, status, { error, message, ...extra }, headers)
  }

  /** A body refusal, before any facilitator call; `errors` rides along when the schema named them. */
  function refuseProblem(res: ServerResponse, problem: Problem): void {
    refuse(res, problem.status, problem.error, problem.message, {
      ...(problem.errors ? { errors: problem.errors } : {}),
      ...(problem.field !== undefined ? { field: problem.field } : {}),
      ...(problem.expected !== undefined ? { expected: problem.expected } : {}),
      ...(problem.next !== undefined ? { next: problem.next } : {}),
    })
  }

  function challengeFor(ctx: RequestContext, product: Product): PaymentRequired {
    return buildChallenge({ chain: config.chain, payTo: config.payTo, product, resourceUrl: ctx.resourceUrl })
  }

  /**
   * #4989: one 402 shape. The unpaid 402 body carries `error: "payment_required"`
   * and `message` like every other 402; the `PAYMENT-REQUIRED` header is still
   * encoded from the challenge itself, so it is byte-identical to before.
   */
  function send402(ctx: RequestContext, product: Product | undefined, error: string | undefined, message: string, extra: Record<string, unknown> = {}): void {
    if (!product) return refuse(ctx.res, 402, error ?? 'payment_required', message, extra)
    const challenge = challengeFor(ctx, product)
    // #5161: with version 1 on, the body is the version 1 challenge, which is
    // where a version 1 client reads it. The header is the version 2 challenge
    // either way, encoded from the same object as before.
    const body = config.x402V1 ? refusalWithV1Challenge : refusalWithChallenge
    send(
      ctx.res,
      402,
      body(error ?? 'payment_required', message, challenge, extra),
      { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(challenge) },
    )
  }

  function settlementUnknown(res: ServerResponse): void {
    refuse(
      res,
      503,
      'settlement_unknown',
      'The payment has not been confirmed as settled yet. Nothing has been delivered. Retry the same payment header shortly; it is checked against the chain and settles at most once.',
      { retry_after_seconds: SETTLEMENT_RETRY_SECONDS },
      { 'Retry-After': String(SETTLEMENT_RETRY_SECONDS) },
    )
  }

  /** §7, #5130: a per-address 429. #5153: the trace records which limit answered it, never the address. */
  function rateLimited(res: ServerResponse, retryAfter: number, limit: Exclude<RateLimit, 'free_per_route'>): void {
    trace.rateLimited(limit)
    refuse(
      res,
      429,
      'rate_limited',
      'Too many unpaid or unverified requests from this address. Retry after the time given.',
      { retry_after_seconds: retryAfter },
      { 'Retry-After': String(retryAfter) },
    )
  }

  function atCapacity(res: ServerResponse): void {
    refuse(
      res,
      503,
      'at_capacity',
      'The merchant is at capacity. Nothing settled and nothing was reserved. Retry the same payment header shortly.',
      { retry_after_seconds: AT_CAPACITY_RETRY_SECONDS },
      { 'Retry-After': String(AT_CAPACITY_RETRY_SECONDS) },
    )
  }

  /**
   * #5130: a free route is at its rate across all callers. Its own code, not
   * `rate_limited` (whose message says "from this address"): this limit is the
   * route's, whatever address the caller has.
   */
  function freeRouteRateLimited(res: ServerResponse, retryAfter: number): void {
    trace.rateLimited('free_per_route')
    refuse(
      res,
      429,
      'free_route_rate_limited',
      'This free route is at its rate for all callers. Retry after the time given.',
      { retry_after_seconds: retryAfter },
      { 'Retry-After': String(retryAfter) },
    )
  }

  /** #5130: the free forwards in flight are at the cap. Nothing reached the upstream. */
  function freeAtCapacity(res: ServerResponse): void {
    refuse(
      res,
      503,
      'free_at_capacity',
      'The merchant is at capacity for free routes. Nothing reached the upstream. Retry shortly.',
      { retry_after_seconds: AT_CAPACITY_RETRY_SECONDS },
      { 'Retry-After': String(AT_CAPACITY_RETRY_SECONDS) },
    )
  }

  /**
   * #5154: the upstream refused the merchant's key, so the proxy stops asking
   * for payment for this upstream's products. Answered before any verify or
   * settle call, so nothing is charged. The body is the `merchant_not_ready`
   * shape Haven's MCP-merchant path reads (`error`, `reason_code`,
   * `retry_after_s`); the kit's other 503s send `retry_after_seconds`, and this
   * one carries `retry_after_s` because that is the name Haven reads. The
   * upstream's name is never in the body: `/healthz` and this answer are public,
   * and the README keeps upstream names private.
   */
  function merchantNotReady(res: ServerResponse, reason: UpstreamRefusalReason, retryAfterS: number): void {
    refuse(
      res,
      503,
      'merchant_not_ready',
      reason === 'upstream_payment_required'
        ? "The merchant cannot serve this product right now: its upstream is asking the merchant for payment. Nothing was verified, settled or charged."
        : "The merchant cannot serve this product right now: its upstream refused the merchant's key. Nothing was verified, settled or charged.",
      { reason_code: reason, retry_after_s: retryAfterS },
      { 'Retry-After': String(retryAfterS) },
    )
  }

  /**
   * #5160: preview takes no payment. Answered before the payment's key is
   * derived, before the store is read, and before any verify or settle call, so
   * nothing can settle and no sale record can be written. No challenge rides
   * along: the proxy is not asking for a payment it cannot take.
   */
  function refusePreviewPayment(res: ServerResponse): void {
    refuse(
      res,
      402,
      'preview_no_payment',
      'This proxy is in preview mode: it shows the payment request and takes no payment. Nothing was verified, settled or charged.',
    )
  }

  /**
   * #5160: preview is local only. A request whose `Host` is not a loopback name
   * is answered without a payment request, so a preview a Haven agent could
   * reach never asks it to pay: on the kit's EIP-3009 path the agent funds its
   * delegate address before it presents a payment, so every attempt would cost
   * it a funding leg. A tunnel that rewrites `Host` defeats this, and the README
   * says so.
   */
  function refusePreviewHost(res: ServerResponse): void {
    refuse(
      res,
      403,
      'preview_local_only',
      'This proxy is in preview mode and answers only on localhost. Nothing was verified, settled or charged.',
    )
  }

  // ---- the pre-payment check (#5184) ------------------------------------

  /**
   * #5184: the check route's path, with the request's path parameters filled
   * in. The values are the raw segments the request carried, which is what a
   * forward sends; a value the proxy refuses (`%2F`, `%5C`, undecodable) never
   * reaches here.
   */
  function sellCheckPath(check: NonNullable<Product['sellCheck']>, params: Readonly<Record<string, string>>): string {
    return `/${check.segments.map((segment) => ('param' in segment ? params[segment.param]! : segment.literal)).join('/')}`
  }

  type SellCheckOutcome =
    | { kind: 'sell' }
    | { kind: 'refuse'; code: SellCheckCode }
    /** The proxy's own bound answered: the check did not run, so the sale is refused. */
    | { kind: 'limited'; retryAfter: number }

  /** #5215: who a check is run for, which decides its allowance and its gate. */
  type SellCheckCaller = { kind: 'unpaid' } | { kind: 'unverified' } | { kind: 'held'; key: string }

  /**
   * #5184: run the product's check, if it declares one.
   *
   * #5215: who is asking decides the allowance and the gate.
   * - `unpaid`: a request with no payment header. The client address's unpaid
   *   check allowance and the unpaid gate. The caller already holds one of the
   *   address's unpaid request slots for the whole request.
   * - `unverified`: a payment header the store does not know. The SAME
   *   per-address allowance as `unpaid`, a per-address count of such checks in
   *   flight, and the unverified gate.
   * - `held`: a payment the store already holds. Its own allowance, keyed by
   *   the stored key, and the paid gate.
   *
   * A check that times out or errors refuses the sale (owner decision 3): the
   * invariant is that nothing settles and nothing is forwarded without a
   * `sell` from the check made for that request.
   */
  async function runSellCheck(
    ctx: RequestContext,
    product: Product,
    who: SellCheckCaller,
  ): Promise<SellCheckOutcome> {
    const check = product.sellCheck
    if (check === undefined) return { kind: 'sell' }
    // The address's count of checks in flight for headers nothing has verified.
    // Taken before the allowance, so a request that finds no slot spends no check.
    const slotIp = who.kind === 'unverified' ? ctx.ip : undefined
    if (slotIp !== undefined && !sellCheckUnpaidLimiter.enter(slotIp)) return { kind: 'limited', retryAfter: 1 }
    let permit: Permit | null = null
    try {
      const wait =
        who.kind === 'held' ? sellCheckPaidLimiter.take(who.key) : sellCheckUnpaidLimiter.take(ctx.ip)
      if (wait !== null) {
        // The 429 is counted once, by `sellCheckLimited`, which is the single
        // place that writes the answer: counting here as well would report twice
        // the rate the merchant actually answered.
        return { kind: 'limited', retryAfter: wait }
      }
      const gate =
        who.kind === 'held' ? sellCheckPaidGate : who.kind === 'unverified' ? sellCheckUnverifiedGate : sellCheckUnpaidGate
      permit = gate.tryAcquire()
      if (!permit) {
        // At capacity is "ask again later", never "the merchant cannot answer".
        return { kind: 'limited', retryAfter: 1 }
      }
      return await callProductCheck(ctx, product, check)
    } finally {
      permit?.release()
      if (slotIp !== undefined) sellCheckUnpaidLimiter.leave(slotIp)
    }
  }

  /** The check call itself, once the caller holds its allowance and its permit. */
  async function callProductCheck(
    ctx: RequestContext,
    product: Product,
    check: NonNullable<Product['sellCheck']>,
  ): Promise<SellCheckOutcome> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), sellCheckTimeoutMs)
    try {
      const answer = await callSellCheck({
        // The product's own upstream and no other: nothing from the request picks it.
        upstream: upstreamFor(config, product),
        path: sellCheckPath(check, ctx.params),
        signal: controller.signal,
        fetchImpl,
      })
      // The answer's code, never the upstream's words and never a value the
      // buyer sent. A 401 or 403 here does not feed the #5154 state: the check
      // is an unpaid-path call, and only a paid call's refusal closes an
      // upstream (owner decision 3, 2026-12-05).
      log('sell_check', { product_id: product.id, answer: answer.kind === 'sell' ? 'sell' : answer.code })
      return answer.kind === 'sell' ? { kind: 'sell' } : { kind: 'refuse', code: answer.code }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * #5184: what a refused caller is told. One code from the closed set (owner
   * decision 6), never a value the buyer sent and never the upstream's words.
   */
  function sellCheckMessage(code: SellCheckCode, settled: boolean): string {
    const what =
      code === 'not_found'
        ? "The merchant's check says this target does not exist"
        : code === 'not_allowed'
          ? "The merchant's check says this target may not buy this product"
          : "The merchant's check did not answer"
    return settled
      ? `${what}. The payment settled; nothing was forwarded and no forward was used. Present the same payment header again on the same path once the check accepts, with a SIGN-IN-WITH-X proof signed by the payer.`
      : `${what}, so nothing was sold. Nothing was verified, settled or charged.`
  }

  /**
   * #5184: a refusal before settlement. A 400 with no challenge: the request
   * cannot be bought as it is, so the proxy does not ask for a payment it would
   * refuse.
   */
  function refuseSellCheck(res: ServerResponse, code: SellCheckCode): void {
    refuse(res, 400, 'sell_check_refused', sellCheckMessage(code, false), { code })
  }

  /**
   * #5184: the proxy's own bound answered before settlement. A rate limit, as a
   * free route over its limit is, and never `unavailable`: a Haven buyer must be
   * able to tell "ask again later" from "the merchant cannot answer".
   */
  function sellCheckLimited(res: ServerResponse, retryAfter: number): void {
    // Both callers are unpaid traffic: a request with no payment header, and
    // (#5215) one whose header nothing has verified.
    trace.rateLimited('sell_check_per_address')
    refuse(
      res,
      429,
      'rate_limited',
      'Too many checks against the merchant for this request. Retry after the time given.',
      { retry_after_seconds: retryAfter },
      { 'Retry-After': String(retryAfter) },
    )
  }

  /** The SIGN-IN-WITH-X challenge for a key, issuing (or reusing) its live nonce (§6 "The challenge"). */
  function siwxChallengeFor(ctx: RequestContext, record: ConsumedPaymentRecord): SiwxChallenge {
    const nonce = store.siwxNonces.issue(record.key, now().getTime())
    return buildSiwxChallenge({ ...siwxBinding(ctx.resourceUrl), chainId: config.chain.chainId, nonce })
  }

  function retryInfo(record: ConsumedPaymentRecord): Record<string, unknown> {
    return {
      same_payment: true,
      proof: 'SIGN-IN-WITH-X',
      forwards_left: Math.max(0, MAX_FORWARDS_PER_PAYMENT - record.forwardCount),
    }
  }

  /**
   * #5161: the responses whose request presented a version 1 payment while the
   * setting is on. Their answer carries `X-PAYMENT-RESPONSE` beside
   * `PAYMENT-RESPONSE`; no other answer does.
   */
  const v1Answers = new WeakSet<ServerResponse>()

  function paymentResponseHeader(
    record: Pick<ConsumedPaymentRecord, 'txHash' | 'payer' | 'chain' | 'amount'>,
    res: ServerResponse,
  ): Record<string, string> {
    if (!record.txHash) return {}
    const settlement: SettleResponse = {
      success: true,
      payer: record.payer,
      transaction: record.txHash,
      network: record.chain as SettleResponse['network'],
      amount: record.amount,
    }
    return {
      'PAYMENT-RESPONSE': encodePaymentResponseHeader(settlement),
      ...(v1Answers.has(res)
        ? { 'X-PAYMENT-RESPONSE': encodeV1PaymentResponse({ transaction: record.txHash, network: record.chain, payer: record.payer }) }
        : {}),
    }
  }

  /** A 2xx answer about a settled payment: `error` in the body, never `isError`, a challenge or `success: false`. */
  function answerSettled(res: ServerResponse, record: ConsumedPaymentRecord, error: string, message: string, extra: Record<string, unknown> = {}): void {
    send(
      res,
      200,
      {
        error,
        message,
        ...(record.txHash ? { payment: { tx_hash: record.txHash, chain: record.chain } } : {}),
        ...extra,
      },
      paymentResponseHeader(record, res),
    )
  }

  // ---- body checks (§7, §8) ---------------------------------------------

  /**
   * Read the request body. Up to the limit it is buffered; past it the rest is
   * read and DISCARDED (so the client gets to read the 413 instead of a reset)
   * until `DRAIN_LIMIT_BYTES`, beyond which the request is paused and the
   * connection is closed after the answer. The request is never destroyed
   * before the refusal is written.
   */
  function readBody(req: IncomingMessage): Promise<{ body: Buffer } | { tooLarge: true }> {
    const declared = firstHeader(req.headers['content-length'])
    if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > DRAIN_LIMIT_BYTES) {
      return Promise.resolve({ tooLarge: true })
    }
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      const cleanup = (): void => {
        req.off('data', onData)
        req.off('end', onEnd)
        req.off('error', onError)
      }
      const onData = (chunk: Buffer | string): void => {
        const length = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
        total += length
        if (total > DRAIN_LIMIT_BYTES) {
          cleanup()
          req.pause()
          resolve({ tooLarge: true })
          return
        }
        if (total <= MAX_REQUEST_BODY_BYTES) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const onEnd = (): void => {
        cleanup()
        resolve(total > MAX_REQUEST_BODY_BYTES ? { tooLarge: true } : { body: Buffer.concat(chunks) })
      }
      const onError = (err: Error): void => {
        cleanup()
        reject(err)
      }
      req.on('data', onData)
      req.on('end', onEnd)
      req.on('error', onError)
    })
  }

  /**
   * Select the product and prepare the forwarded body; every failure is a
   * refusal that makes no facilitator call. Order (§8): size, JSON, the
   * product by `model`, the product's `input_schema` on the body as the buyer
   * sent it (#4988), then the output cap.
   */
  function checkBody(candidates: readonly Product[], raw: { body: Buffer } | { tooLarge: true }, contentType: string | undefined): BodyOutcome {
    if ('tooLarge' in raw) {
      return {
        ...(candidates.length === 1 ? { product: candidates[0] } : {}),
        problem: { status: 413, error: 'body_too_large', message: 'The request body is larger than 1 MiB.' },
      }
    }
    const hasSchema = (c: Product): boolean => c.inputSchema !== undefined
    const needsJson = candidates.some((c) => c.model !== undefined || c.outputTokenCap !== undefined || hasSchema(c))
    if (!needsJson) return { product: candidates[0], forwardBody: raw.body }

    let parsed: unknown
    let parses = true
    try {
      parsed = JSON.parse(raw.body.toString('utf8'))
    } catch {
      parses = false
    }
    const jsonContentType = isJsonContentType(contentType)
    // The product is not known yet: a body the route's every product would refuse for its schema is refused as one.
    const notJson = (allSchemas: boolean): BodyOutcome =>
      allSchemas
        ? { ...(candidates.length === 1 ? { product: candidates[0] } : {}), problem: invalidRequestBody([{ path: '', rule: jsonContentType ? 'json' : 'content_type' }]) }
        : { problem: { status: 400, error: 'bad_request', message: 'The request body must be JSON.' } }
    if (!parses) return notJson(candidates.every(hasSchema))

    let product: Product | undefined
    if (candidates.some((c) => c.model !== undefined)) {
      const model = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>).model : undefined
      product = candidates.find((c) => c.model === model)
      if (!product) {
        // #4989: "missing" and "not sold" are different answers, and both name
        // the models this route sells — already public in the discovery document.
        const sold = candidates.map((c) => c.model).filter((m): m is string => m !== undefined)
        const missing = model === undefined
        return {
          problem: {
            status: 400,
            error: missing ? 'model_required' : 'model_not_sold',
            message: missing
              ? 'The request body has no "model" field, and this route sells by model.'
              : 'The request body\'s "model" is not one this endpoint sells on this route.',
            field: '/model',
            expected: sold,
            next: 'Send "model" naming one of the models in expected; the same list is in the discovery document at /.well-known/x402.',
          },
        }
      }
    } else {
      product = candidates[0]!
    }

    const validate = inputValidatorFor(product)
    if (validate) {
      if (!jsonContentType) return { product, problem: invalidRequestBody([{ path: '', rule: 'content_type' }]) }
      const errors = validate(parsed)
      if (errors.length > 0) return { product, problem: invalidRequestBody(errors) }
    }

    if (product.outputTokenCap === undefined) return { product, forwardBody: raw.body }
    const capped = applyOutputTokenCap(parsed, product.outputTokenCap)
    if (!capped) {
      // #4989: a body with no `messages` field at all is missing the field the
      // cap is set on; a body that has one (or is not an object) is a body the
      // cap truly cannot be set on.
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && !Object.prototype.hasOwnProperty.call(parsed, 'messages')) {
        return {
          product,
          problem: {
            status: 400,
            error: 'messages_required',
            message: `This product caps output at ${product.outputTokenCap} tokens, and the request body has no "messages" field to set the cap on.`,
            field: '/messages',
            next: 'Send a chat-completions body with a "messages" array.',
          },
        }
      }
      return {
        product,
        problem: {
          status: 400,
          error: 'cap_not_settable',
          message: `This product caps output at ${product.outputTokenCap} tokens, and the request body is not a chat-completions request the cap can be set on.`,
        },
      }
    }
    return { product, forwardBody: capped }
  }

  // ---- the payment's identity -------------------------------------------

  function derivePayment(header: string, chainId: number): PaymentContext {
    const payload = decodePayment(header)
    const { authorization, signature } = parseExactEvmPayload(payload.payload)
    if (!isAddress(authorization.from)) throw new PaymentError('Payment payer address is invalid')
    if (!NONCE_RE.test(authorization.nonce)) throw new PaymentError('Payment nonce must be 32 bytes')
    const payer = getAddress(authorization.from)
    return {
      header,
      payload,
      authorization,
      signature,
      key: paymentStoreKey('eip3009', chainId, payer, authorization.nonce),
      digest: authorizationDigest(authorization, signature),
      payer,
    }
  }

  /** The merchant's own refusals before settlement: a mismatch with the challenge, or an invalid payment. */
  function localCheckError(err: unknown): string {
    // #4989: the code the error carries, never its message text.
    return refusalCodeFor(err)
  }

  // ---- chain resolution --------------------------------------------------

  type ChainOutcome =
    | { kind: 'settled'; txHash: Hex }
    /** #5132: `message` is the core's own refusal, which says what the search proved. */
    | { kind: 'refused'; message: string }
    | { kind: 'unused' }
    | { kind: 'unknown' }

  /** Read what the chain says about one authorization. Bounded by the core's read timeouts. */
  async function learnChainOutcome(authorization: Eip3009Authorization): Promise<ChainOutcome> {
    const payer = getAddress(authorization.from)
    const settlement = settlementConfig()
    let used: boolean
    try {
      used = await settlement.chain.authorizationUsed(payer, authorization.nonce as Hex)
    } catch {
      return { kind: 'unknown' }
    }
    if (!used) return { kind: 'unused' }
    try {
      await recoverUsedAuthorization({ cdp: settlement, authorization })
    } catch (err) {
      if (err instanceof AuthorizationAlreadyUsedError) {
        return err.txHash ? { kind: 'settled', txHash: err.txHash } : { kind: 'unknown' }
      }
      if (err instanceof PaymentError && err.reasonCode === 'facilitator_refused') {
        return { kind: 'refused', message: err.message }
      }
    }
    return { kind: 'unknown' }
  }

  const expiredAt = (authorization: Eip3009Authorization): boolean =>
    BigInt(Math.floor(now().getTime() / 1000)) >= BigInt(authorization.validBefore)

  // ---- known key (§6, §8 "For a known key") ------------------------------

  /**
   * Answer a request whose key the store knows. The digest is matched first:
   * a key alone authorizes nothing. Every forward here (`settled`, `failed`, a
   * stale `forwarding`) needs a SIGN-IN-WITH-X proof from the payer
   * (`forwardWithProof`). A request whose digest matches is never answered 429.
   */
  async function answerKnown(ctx: RequestContext, pay: PaymentContext, record: ConsumedPaymentRecord, depth = 0): Promise<void> {
    const { res } = ctx
    if (record.authorizationDigest !== pay.digest) {
      // Not this payment: a rebuilt or forged header counts against the address (§7).
      ipLimiter.charge(ctx.ip)
      return send402(ctx, ctx.body.product, 'payment_mismatch', 'This payment header does not match the payment recorded for it. Nothing was changed.')
    }
    if (depth > 3) return settlementUnknown(res)

    const product = ctx.body.product
    const settledStates = ['settled', 'forwarding', 'delivered', 'failed', 'exhausted']
    if (product && settledStates.includes(record.state) && record.productId !== product.id) {
      return answerSettled(res, record, 'payment_used_for_other_product', 'This payment settled for a different product and cannot buy this one.')
    }

    switch (record.state) {
      case 'delivered':
        return answerSettled(res, record, 'payment_already_delivered', 'This payment already bought its one call.')
      case 'exhausted':
        return answerExhausted(res, record)
      case 'settling': {
        const startedAt = holders.get(record.key)
        if (startedAt !== undefined) {
          if (performance.now() - startedAt < reservationDeadlineMs) return settlementUnknown(res)
          // The holder is past its deadline: void its token in one conditional update, then resolve from the chain.
          holders.delete(record.key)
          const cleared = await store.clearReservation(record.key, record.reservedAt)
          if (!cleared) {
            const again = await store.get(record.key)
            return again ? answerKnown(ctx, pay, again, depth + 1) : settlementUnknown(res)
          }
        }
        return resolveUnsettled(ctx, pay, record, depth)
      }
      case 'settlement_unknown':
        return resolveUnsettled(ctx, pay, record, depth)
      case 'forwarding': {
        const startedAt = record.forwardingStartedAt ? Date.parse(record.forwardingStartedAt) : NaN
        const remainingMs = startedAt + takeoverMs - now().getTime()
        if (Number.isFinite(startedAt) && remainingMs > 0) {
          return answerSettled(res, record, 'payment_in_flight', 'The call this payment bought is in flight. Retry the same payment shortly.', {
            retry_after_seconds: Math.ceil(remainingMs / 1000),
            sign_in_with_x: siwxChallengeFor(ctx, record),
          })
        }
        return forwardWithProof(ctx, pay, record, depth)
      }
      case 'failed':
        // Its forwards are used up: nothing a proof could buy, so none is asked for.
        if (record.forwardCount >= MAX_FORWARDS_PER_PAYMENT) return answerExhausted(res, record)
        return forwardWithProof(ctx, pay, record, depth)
      case 'settled':
        return forwardWithProof(ctx, pay, record, depth)
    }
  }

  function answerExhausted(res: ServerResponse, record: ConsumedPaymentRecord): void {
    answerSettled(res, record, 'payment_exhausted', `This payment was forwarded ${MAX_FORWARDS_PER_PAYMENT} times and each call failed. It buys no further call.`)
  }

  function answerNeedsProof(ctx: RequestContext, record: ConsumedPaymentRecord): void {
    answerSettled(
      ctx.res,
      record,
      'payment_retry_needs_proof',
      'This payment settled and its call has not been delivered. Present the same payment header again with a SIGN-IN-WITH-X header signed by the payer over the challenge under sign_in_with_x; nothing was forwarded and no forward was used.',
      { retry: retryInfo(record), sign_in_with_x: siwxChallengeFor(ctx, record) },
    )
  }

  /**
   * A forward other than the reserving request's first (§6, §7): the body
   * checks, then the payer's SIGN-IN-WITH-X proof over the key's live nonce,
   * then an upstream slot (waiting up to 10 s), then the nonce is retired (the
   * acceptance point, one conditional update), then `beginForwarding`. A
   * request that takes a slot and does not forward gives it back before it
   * answers.
   */
  async function forwardWithProof(ctx: RequestContext, pay: PaymentContext, record: ConsumedPaymentRecord, depth: number): Promise<void> {
    const { res, req } = ctx
    const product = ctx.body.product
    if (ctx.body.problem || !product) {
      const message = ctx.body.problem?.message ?? 'The request body could not be checked.'
      return answerSettled(res, record, 'bad_request_after_settlement', `${message} Nothing was forwarded and no forward was used.`, {
        ...(ctx.body.problem?.errors ? { errors: ctx.body.problem.errors } : {}),
        retry: retryInfo(record),
        sign_in_with_x: siwxChallengeFor(ctx, record),
      })
    }
    const header = firstHeader(req.headers['sign-in-with-x'])
    if (!header) return answerNeedsProof(ctx, record)

    const nowMs = now().getTime()
    const check = await checkSiwxProof({
      header,
      binding: siwxBinding(ctx.resourceUrl),
      chainId: config.chain.chainId,
      live: store.siwxNonces.current(record.key, nowMs),
      payer: getAddress(record.payer),
      nowMs,
    })
    if (!check.ok) {
      log('retry_proof_refused', { key: record.key, reason: check.reason })
      return answerNeedsProof(ctx, record)
    }

    // #5197: a settled payment is forwarded only on the path it was first
    // presented on. The path was written by the reservation and is compared as
    // the URL parser gives it, without the query string and with nothing
    // percent-decoded: the value the `payment_settled` line carries, and the
    // path that is forwarded. It is compared here, after the payer's proof and before
    // the product's check and the upstream slot, so that only the payer learns
    // that the path differs (someone holding the header and no proof is asked
    // for a proof on every path alike), no check call is made for a request
    // that will not forward, no forward is used and the nonce is not retired.
    // The answer never names the recorded path. A record with none was made
    // before the path was kept, and is forwarded on any path of its product,
    // as it was then (owner decision 2 on #5197).
    if (record.firstPath !== undefined && record.firstPath !== ctx.subPath) {
      // The line names the payment and neither path: the recorded one is in the
      // `payment_settled` line for the same key.
      log('payment_path_refused', { key: record.key, product_id: product.id })
      return answerSettled(
        res,
        record,
        'payment_bound_to_other_path',
        'This payment settled for another path of this product and is forwarded only there. Nothing was forwarded and no forward was used. Present the same payment header on the path it was first presented on, with a SIGN-IN-WITH-X proof signed by the payer for that path.',
        { retry: retryInfo(record), sign_in_with_x: siwxChallengeFor(ctx, record) },
      )
    }

    // #5184: the check runs on every forward of a settled payment, because its
    // answer can change between the sale and a retry (an account closed in
    // between), and because a payment recorded before #5197 has no path and can
    // arrive here on a path it was not checked for. It runs after the proof and
    // the path comparison and before the upstream slot: a request that will not
    // forward costs no check call, and the check never holds one of the 32
    // slots a paid forward uses. A refusal forwards nothing, uses no forward
    // and does not retire the nonce, so the same proof forwards once the check
    // accepts.
    const sellCheck = await runSellCheck(ctx, product, { kind: 'held', key: record.key })
    if (sellCheck.kind === 'limited') {
      return answerSettled(
        res,
        record,
        'sell_check_rate_limited',
        'The merchant is at its limit for checks. The payment settled; nothing was forwarded and no forward was used. Retry the same payment and proof shortly.',
        {
          retry_after_seconds: sellCheck.retryAfter,
          retry: retryInfo(record),
          sign_in_with_x: siwxChallengeFor(ctx, record),
        },
      )
    }
    if (sellCheck.kind === 'refuse') {
      return answerSettled(res, record, 'sell_check_refused', sellCheckMessage(sellCheck.code, true), {
        code: sellCheck.code,
        retry: retryInfo(record),
        sign_in_with_x: siwxChallengeFor(ctx, record),
      })
    }

    const slot = await upstreamGate.acquire(limits.upstreamSlotWaitMs)
    if (!slot) {
      // No forward used and the nonce not retired: the same proof can be presented again.
      return answerSettled(res, record, 'at_capacity_after_settlement', 'The merchant is at capacity. The payment settled; nothing was forwarded and no forward was used. Retry the same payment and proof shortly.', {
        retry_after_seconds: AT_CAPACITY_RETRY_SECONDS,
        retry: retryInfo(record),
        sign_in_with_x: siwxChallengeFor(ctx, record),
      })
    }
    try {
      if (!store.siwxNonces.retire(record.key, check.nonce, now().getTime())) {
        // Another request accepted this proof first, or its nonce lapsed while it waited.
        slot.release()
        return answerNeedsProof(ctx, record)
      }
      const begun = await store.beginForwarding(record.key, now().toISOString())
      const fresh = await store.get(record.key)
      if (begun === 'forward' && fresh) {
        log('payment_forward_with_proof', { key: record.key, forward_count: fresh.forwardCount })
        return await forwardAndAnswer(ctx, fresh, product)
      }
      slot.release()
      if (begun === 'delivered' && fresh) return answerSettled(res, fresh, 'payment_already_delivered', 'This payment already bought its one call.')
      if (begun === 'exhausted' && fresh) return answerExhausted(res, fresh)
      return fresh ? answerKnown(ctx, pay, fresh, depth + 1) : settlementUnknown(res)
    } finally {
      slot.release()
    }
  }

  /** `settling` without a live holder, or `settlement_unknown`: resolve from the chain; a payment found there becomes `settled`, never `forwarding`. */
  async function resolveUnsettled(ctx: RequestContext, pay: PaymentContext, record: ConsumedPaymentRecord, depth: number): Promise<void> {
    if (resolving.has(record.key)) return settlementUnknown(ctx.res)
    resolving.add(record.key)
    let outcome: ChainOutcome
    try {
      outcome = await learnChainOutcome(pay.authorization)
    } finally {
      resolving.delete(record.key)
    }
    switch (outcome.kind) {
      case 'settled': {
        const result = await store.markSettled(record.key, { txHash: outcome.txHash, settledAt: now().toISOString() })
        const fresh = await store.get(record.key)
        if (!fresh) return settlementUnknown(ctx.res)
        log('settlement_found_on_chain', { key: record.key, tx_hash: outcome.txHash, recorded: result })
        // §5: the payment settled, so it is reported — whatever happens to the
        // call, and without the buyer waiting on Haven.
        reportSaleFor(ctx, fresh)
        return answerKnown(ctx, pay, fresh, depth + 1)
      }
      case 'refused':
        await store.release(record.key)
        return send402(ctx, ctx.body.product, 'payment_mismatch', outcome.message)
      case 'unused':
        if (expiredAt(pay.authorization)) {
          await store.release(record.key)
          return send402(ctx, ctx.body.product, 'settle_failed', 'The payment was never settled and its authorization has expired, so nothing was paid.')
        }
        return settlementUnknown(ctx.res)
      case 'unknown':
        return settlementUnknown(ctx.res)
    }
  }

  // ---- unknown key: reserve, verify, settle, forward (§6, §8) -----------

  /**
   * The facilitator calls, watched, so the answer to a failure follows what was
   * actually sent. The verify permit is given back when verify returns; the
   * upstream slot is taken after verify and before the settle call is sent
   * (§7), so a header that has not verified never holds one, and nothing is
   * settled for a call that will not be served.
   */
  function watchSettlement(verifyPermit: Permit) {
    const settlement = settlementConfig()
    const seen = { verifyRefused: false, settleSent: false, settleRefused: false, chainSaidUsed: false, noSlot: false }
    const held: { slot: Permit | null; done: boolean } = { slot: null, done: false }
    // Review of #4893: the slot wait is its own step in the 110 s budget (§6),
    // not part of settle's 30 s. The core bounds each wrapped call at
    // `timeoutMs`, so that outer bound is widened by the wait (and a margin, so
    // it never fires first), and each facilitator call is bounded here at the
    // core's own per-call value.
    const callMs = settlement.timeoutMs ?? CDP_CALL_TIMEOUT_MS
    const config: CdpSettlementConfig = {
      timeoutMs: callMs + limits.upstreamSlotWaitMs + 1_000,
      facilitator: {
        async verify(payload, requirements) {
          try {
            const result = await within(callMs, 'verify', settlement.facilitator.verify(payload, requirements))
            if (!result.isValid) seen.verifyRefused = true
            return result
          } catch (err) {
            if (err instanceof VerifyError) seen.verifyRefused = true
            throw err
          } finally {
            verifyPermit.release()
          }
        },
        async settle(payload, requirements) {
          if (!held.slot) {
            held.slot = await upstreamGate.acquire(limits.upstreamSlotWaitMs)
            if (!held.slot) {
              seen.noSlot = true
              // Not sent: the core reads the chain, finds the authorization unused, and answers retryable.
              throw new Error('no upstream slot within the wait')
            }
            if (held.done) {
              // The request has already answered: never send a settle for a released reservation.
              held.slot.release()
              seen.noSlot = true
              throw new Error('the request finished before a slot came free')
            }
          }
          seen.settleSent = true
          try {
            const result = await within(callMs, 'settle', settlement.facilitator.settle(payload, requirements))
            if (!result.success) seen.settleRefused = true
            return result
          } catch (err) {
            if (err instanceof SettleError) seen.settleRefused = true
            throw err
          }
        },
      } satisfies CdpFacilitator,
      chain: {
        async authorizationUsed(authorizer, nonce) {
          const used = await settlement.chain.authorizationUsed(authorizer, nonce)
          if (used) seen.chainSaidUsed = true
          return used
        },
        findAuthorizationOutcome: (params) => settlement.chain.findAuthorizationOutcome(params),
      },
    }
    return { seen, held, config }
  }

  type HolderOutcome =
    /**
     * `bySelf`: this holder's own settle call moved the money (its answer, or
     * the chain after the holder sent it). Only then may the holder make the
     * proof-free first forward. A transfer the chain-first read found that this
     * holder never sent may be anyone's replay of a public authorization
     * (review of #4893): it is recorded `settled`, and a forward needs a proof.
     */
    | { kind: 'settled'; txHash: Hex; bySelf: boolean }
    | { kind: 'refused'; error: string; message: string; details?: Record<string, unknown> }
    | { kind: 'unknown' }
    | { kind: 'unavailable' }
    /** No upstream slot came free after verify: the settle call was never sent. */
    | { kind: 'at_capacity' }

  /** Settle as the reservation's holder, and decide what each failure leaves in the store. */
  async function settleAsHolder(
    pay: PaymentContext,
    verified: VerifiedCheck,
    watched: ReturnType<typeof watchSettlement>,
  ): Promise<HolderOutcome> {
    const { authorization } = pay
    try {
      const txHash = await settleThroughCdp({
        cdp: watched.config,
        payload: pay.payload,
        requirements: verified.quoted,
        authorization,
        expired: verified.expired,
      })
      return { kind: 'settled', txHash, bySelf: true }
    } catch (err) {
      if (err instanceof AuthorizationAlreadyUsedError) {
        // The chain says the money moved. A transaction found settles it; no
        // transaction found is "cannot tell yet". It is this holder's own
        // settlement only if this holder sent the settle call.
        return err.txHash
          ? { kind: 'settled', txHash: err.txHash, bySelf: watched.seen.settleSent }
          : { kind: 'unknown' }
      }
      if (err instanceof PaymentError && err.reasonCode === 'facilitator_refused') {
        return watched.seen.verifyRefused
          ? { kind: 'refused', error: 'payment_invalid', message: "Coinbase's facilitator refused this payment at verification. Nothing settled." }
          : { kind: 'refused', error: 'payment_mismatch', message: err.message }
      }
      if (err instanceof PaymentError && err.reasonCode === 'facilitator_retryable') {
        if (watched.seen.chainSaidUsed) return { kind: 'unknown' }
        if (watched.seen.noSlot && !watched.seen.settleSent) return { kind: 'at_capacity' }
        if (!watched.seen.settleSent) return { kind: 'unavailable' }
        return pollLostSettle(authorization, watched.seen.settleRefused)
      }
      if (err instanceof PaymentError) {
        return verified.expired
          ? { kind: 'refused', error: 'settle_failed', message: 'The payment authorization has expired and was never settled, so nothing was paid.' }
          : { kind: 'refused', error: localCheckError(err), message: err.message, details: paymentErrorDetails(err) }
      }
      log('settle_error', { key: pay.key, error: describeError(err) })
      return watched.seen.settleSent || watched.seen.chainSaidUsed ? { kind: 'unknown' } : { kind: 'unavailable' }
    }
  }

  /**
   * The settle call was sent and its answer is lost: poll the chain up to
   * `SETTLE_RESOLVE_MS`, on the monotonic clock. Each read is raced against
   * the time left, so no read runs past the bound (§6, review of #4893).
   */
  async function pollLostSettle(authorization: Eip3009Authorization, definiteFailure: boolean): Promise<HolderOutcome> {
    const deadline = performance.now() + settleResolveMs
    for (;;) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      let timer: ReturnType<typeof setTimeout> | undefined
      const outcome = await Promise.race([
        learnChainOutcome(authorization),
        new Promise<ChainOutcome>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'unknown' }), remaining)
        }),
      ]).finally(() => clearTimeout(timer))
      if (outcome.kind === 'settled') return { ...outcome, bySelf: true }
      if (outcome.kind === 'refused') {
        return { kind: 'refused', error: 'payment_mismatch', message: outcome.message }
      }
      if (outcome.kind === 'unused' && expiredAt(authorization)) {
        return { kind: 'refused', error: 'settle_failed', message: 'The payment was never settled and its authorization has expired, so nothing was paid.' }
      }
      if (performance.now() + settlePollMs >= deadline) break
      await new Promise((resolve) => setTimeout(resolve, settlePollMs))
    }
    if (definiteFailure) {
      // The facilitator said the settle failed, and no transfer was found on the chain within the window.
      return { kind: 'refused', error: 'settle_failed', message: "Coinbase's facilitator reported the settlement failed and no transfer was found on the chain. Nothing was paid." }
    }
    return { kind: 'unknown' }
  }

  async function handleUnknownKey(ctx: RequestContext, presented: PaymentContext, trial?: TrialPermit): Promise<void> {
    const { res } = ctx
    // #5161: the payment as the checks read it. For a version 1 payment it is
    // replaced below, once its envelope has been checked against the challenge.
    let pay = presented
    const product = ctx.body.product
    if (ctx.body.problem || !product) {
      return refuseProblem(res, ctx.body.problem!)
    }
    const challenge = challengeFor(ctx, product)

    // #5184: the check decides before the payment is verified, so a refusal
    // settles nothing and charges nothing.
    //
    // #5215: this header is not a payment yet. Its key is the payer and nonce
    // the caller wrote, so it is no basis for an allowance: the check counts
    // against the client address, as an unpaid request's does, and its rate
    // limit is counted with unpaid traffic. Accepted cost (owner decision
    // 2026-12-20): hosted Haven buyers reach a merchant from one shared address
    // and so share that address's allowance for the check on a first payment.
    const check = await runSellCheck(ctx, product, { kind: 'unverified' })
    if (check.kind === 'limited') return sellCheckLimited(res, check.retryAfter)
    if (check.kind === 'refuse') return refuseSellCheck(res, check.code)

    // The payment checks, before any facilitator call (§8 "Before settlement").
    let verified: VerifiedCheck
    try {
      // The payment must name the resource it was made for: the core skips the
      // resource check when a payload omits it. This refuses a client that
      // omits or mismatches it; it is not what binds a payment to its product
      // (the resource is not signed). A fresh payment is bound by the amount
      // and payee it signed, a known one by its recorded product. Haven's SDK
      // always sends it (packages/sdk/src/x402.ts).
      //
      // #5161: a version 1 payment echoes no option and names no resource. Its
      // envelope is checked against the version 1 option this request was
      // quoted, and it then carries the quoted option and resource through the
      // same checks, verify call and settle call as a version 2 payment. With
      // the setting off this branch is never taken, and a version 1 payment is
      // refused by the resource check below, as before.
      if (config.x402V1 && isV1Payment(pay.payload)) {
        pay = { ...pay, payload: normalizeV1Payment(pay.payload, challenge) }
      }
      if (!pay.payload.resource?.url) {
        throw new PaymentError('Payment resource does not match quoted resource: the payment names no resource', undefined, {
          code: 'payment_mismatch',
          field: 'resource.url',
          expected: ctx.resourceUrl,
          next: 'Send the challenge\'s resource.url in the payment payload.',
        })
      }
      assertExtensionsEchoed(pay.payload, challenge)
      verified = await verifyCdpAuthorization({
        payload: pay.payload,
        paymentRequired: challenge,
        merchantAddress: config.payTo,
        expectedAmount: product.price,
        asset: config.chain,
        // #5132: the kit bounds the recovery search from its acceptance bound,
        // so the window check measures that range. The reader carries the same
        // value; reading it here keeps the two from drifting apart.
        acceptanceBoundSeconds: settlementConfig().chain.acceptanceBoundSeconds,
      })
    } catch (err) {
      // A header that has not verified is not yet a payment: it counts against the address (§7).
      ipLimiter.charge(ctx.ip)
      return send402(
        ctx,
        product,
        localCheckError(err),
        err instanceof PaymentError ? err.message : 'The payment header could not be checked.',
        err instanceof PaymentError ? paymentErrorDetails(err) : {},
      )
    }

    // §7: an address over the limit gets 429 before its unknown key is reserved; then the global verify cap.
    const over = ipLimiter.over(ctx.ip)
    if (over !== null) return rateLimited(res, over, 'unpaid_per_address')
    const verifyPermit = verifyGate.tryAcquire()
    if (!verifyPermit) return atCapacity(res)

    let reserved: Awaited<ReturnType<typeof store.reserve>>
    try {
      reserved = await store.reserve({
      key: pay.key,
      productId: product.id,
      chain: config.chain.network,
      payer: pay.payer,
      amount: product.price.toString(),
      validBefore: Number(pay.authorization.validBefore),
      merchantReference: newMerchantReference(),
        authorizationDigest: pay.digest,
        now: now().toISOString(),
        // #5197: the path this payment is first presented on, as the URL
        // parser gives it, without the query string and not percent-decoded. Written here, by the one write the first
        // presenter always makes, and not at settlement: a settlement recorded
        // by a later request may have arrived on another path.
        path: ctx.subPath,
      })
    } catch (err) {
      verifyPermit.release()
      throw err
    }
    if (!reserved.reserved) {
      verifyPermit.release()
      return answerKnown(ctx, pay, reserved.record)
    }

    holders.set(pay.key, performance.now())
    const watched = watchSettlement(verifyPermit)
    const releaseSlot = (): void => watched.held.slot?.release()
    let outcome: HolderOutcome
    try {
      outcome = await settleAsHolder(pay, verified, watched)
    } catch (err) {
      // §6's `finally` rule: release only when the settle call was provably
      // never sent; once it may have been, the outcome is unknown, never released.
      log('settle_unexpected_error', { key: pay.key, error: describeError(err) })
      outcome = watched.seen.settleSent || watched.seen.chainSaidUsed ? { kind: 'unknown' } : { kind: 'unavailable' }
    } finally {
      // Every earlier exit gives the verify token back: a chain-first read that found the authorization used, or a read that failed.
      verifyPermit.release()
      // Before any await: a slot granted from here on is given back and sends no settle.
      watched.held.done = true
    }

    try {
      // Only this holder's own settlement forwards, so only then is its slot kept.
      if (!(outcome.kind === 'settled' && outcome.bySelf)) releaseSlot()
      switch (outcome.kind) {
        case 'refused':
          await store.release(pay.key)
          log('payment_refused', { key: pay.key, error: outcome.error })
          if (outcome.error === 'payment_invalid' || outcome.error === 'payment_mismatch') ipLimiter.charge(ctx.ip)
          return send402(ctx, product, outcome.error, outcome.message, outcome.details ?? {})
        case 'at_capacity':
          await store.release(pay.key)
          log('at_capacity', { key: pay.key })
          return atCapacity(res)
        case 'unavailable':
          await store.release(pay.key)
          return refuse(
            res,
            503,
            'facilitator_unavailable',
            "The payment could not be checked with Coinbase's facilitator. Nothing settled and nothing was reserved. Retry the same payment header.",
            { retry_after_seconds: SETTLEMENT_RETRY_SECONDS },
            { 'Retry-After': String(SETTLEMENT_RETRY_SECONDS) },
          )
        case 'unknown':
          await store.markSettlementUnknown(pay.key, now().toISOString())
          log('settlement_unknown', { key: pay.key })
          return settlementUnknown(res)
        case 'settled': {
          // The proof-free first forward is for this holder's own settlement
          // only. A transfer it did not send is recorded without the token:
          // the holder gives its reservation up first (settlement_unknown
          // clears the token hash), then records `settled`, so a forward needs
          // a SIGN-IN-WITH-X proof.
          if (!outcome.bySelf) await store.markSettlementUnknown(pay.key, now().toISOString())
          const result = await store.markSettled(pay.key, {
            txHash: outcome.txHash,
            settledAt: now().toISOString(),
            ...(outcome.bySelf ? { reservationToken: reserved.reservationToken } : {}),
          })
          if (result === 'forward') {
            log('payment_settled', { key: pay.key, tx_hash: outcome.txHash, product_id: product.id, path: ctx.subPath })
            const record = await store.get(pay.key)
            if (!record) return settlementUnknown(res)
            // §5: one record per payment, sent after settlement and before the
            // forward, so the buyer's answer never waits on Haven.
            reportSaleFor(ctx, record)
            return await forwardAndAnswer(ctx, record, product, trial)
          }
          // The token was voided (a restart, or this holder passed its deadline): answer by the record's state.
          releaseSlot()
          const record = await store.get(pay.key)
          return record ? answerKnown(ctx, pay, record) : settlementUnknown(res)
        }
      }
    } finally {
      releaseSlot()
      holders.delete(pay.key)
    }
  }

  // ---- forwarding (§6, §7, §8) -------------------------------------------

  /**
   * §11: the receipt document for a settled payment, or `undefined` when the
   * deployment issues none. A receipt that cannot be built never fails a settled
   * call: the failure is logged and the caller leaves the header out. The
   * merchant key and the buyer's declaration are never logged.
   */
  function receiptFor(ctx: RequestContext, record: ConsumedPaymentRecord, product: Product): InvoiceJson | undefined {
    const settings = config.receipt
    if (!settings || !record.txHash || !record.settledAt) return undefined
    const taxDeclarationHeader = firstHeader(ctx.req.headers[X_TAX_DECLARATION_HEADER.toLowerCase()])
    try {
      return buildReceiptForPayment({
        settings,
        product,
        settledAmountAtomic: BigInt(record.amount),
        chain: config.chain,
        payTo: config.payTo,
        payer: record.payer,
        txHash: record.txHash,
        settledAt: record.settledAt,
        ...(taxDeclarationHeader !== undefined ? { taxDeclarationHeader } : {}),
        now: now().getTime(),
      })
    } catch (err) {
      log('receipt_failed', { key: record.key, error: describeError(err) })
      return undefined
    }
  }

  function receiptHeadersFor(ctx: RequestContext, record: ConsumedPaymentRecord, product: Product): Record<string, string> {
    const json = receiptFor(ctx, record, product)
    if (!json) return {}
    try {
      return { 'x-receipt-json': encodeReceiptHeader(json) }
    } catch (err) {
      log('receipt_failed', { key: record.key, error: describeError(err) })
      return {}
    }
  }

  /**
   * §5: report a settled payment to Haven, once, without the buyer waiting on
   * it. `sales.report` returns at once and never throws. The product is the one
   * the store reserved the payment for — never the product the current request
   * asks for, which a replay of the same payment may name differently. The
   * record carries the receipt the buyer gets, when the deployment issues one;
   * a product the products file no longer has is reported by its id, with no
   * receipt, because the receipt cannot be rebuilt.
   */
  function reportSaleFor(ctx: RequestContext, record: ConsumedPaymentRecord): void {
    if (!sales) return
    const sold = productById.get(record.productId)
    sales.report(record, sold ?? { id: record.productId }, sold ? receiptFor(ctx, record, sold) : undefined)
  }

  /**
   * #5183: the payment's own reference, as the headers a forwarded paid call
   * carries (§7). Every value comes from the record, so it is the same on every
   * forward of one payment. A record that forwards always carries a settlement
   * hash — every state that forwards is reached through `markSettled`, which
   * sets it — so the guard is defensive, not a path a paid call takes.
   */
  function paymentHeadersFor(record: ConsumedPaymentRecord): PaymentHeaders | undefined {
    if (!record.txHash) {
      log('payment_reference_missing', { key: record.key })
      return undefined
    }
    return {
      reference: record.merchantReference,
      transaction: record.txHash,
      product: record.productId,
      network: record.chain,
    }
  }

  async function forwardAndAnswer(ctx: RequestContext, record: ConsumedPaymentRecord, product: Product, trial?: TrialPermit): Promise<void> {
    const { req, res } = ctx
    // #5154: the upstream this product is on, and its health state. A refusal
    // here stops new payments for that upstream's products; a delivery reopens it.
    const upstream = upstreamFor(config, product)
    const upstreamName = upstreamNameFor(product)
    const controller = new AbortController()
    let abortReason: 'timeout' | 'buyer_disconnected' | undefined
    const timer = setTimeout(() => {
      abortReason ??= 'timeout'
      controller.abort()
    }, config.upstreamTimeoutMs)
    const onClose = (): void => {
      if (!res.writableEnded) {
        abortReason ??= 'buyer_disconnected'
        // A disconnect aborts the upstream call, so it does not keep spending.
        controller.abort()
      }
    }
    res.on('close', onClose)

    let result: Awaited<ReturnType<typeof callUpstream>>
    try {
      result = await callUpstream({
        // The matched product's own upstream and no other: nothing from the request picks it (#5126).
        upstream,
        method: req.method ?? 'POST',
        subPath: ctx.subPath,
        search: ctx.url.search,
        incomingHeaders: req.headers,
        body: ctx.body.forwardBody,
        signal: controller.signal,
        abortReason: () => abortReason,
        fetchImpl,
        // #5183: the payment's own reference, on the paid forward only.
        payment: paymentHeadersFor(record),
      })
    } catch (err) {
      log('upstream_error', { key: record.key, error: describeError(err) })
      result = { kind: 'failed', reason: 'upstream_unreachable' }
    } finally {
      clearTimeout(timer)
      res.off('close', onClose)
    }

    if (result.kind === 'failed') {
      // #5154: a refusal on a paid call is evidence the merchant's key or
      // account is refused, so the proxy stops selling this upstream's products.
      if (result.reason === 'upstream_auth_refused' || result.reason === 'upstream_payment_required') {
        upstreamHealth.recordRefusal(upstreamName, { reason: result.reason, upstreamStatus: result.upstreamStatus ?? 0 })
      }
      trial?.finished(false)
      return failAfterSettlement(ctx, record, result.reason, result.upstreamStatus)
    }
    // #5130: a paid call never produces `auth_refused` (the paid rule keeps it a
    // failure), but the type carries it, so it is answered as the failure it is.
    if (result.kind === 'auth_refused') {
      upstreamHealth.recordRefusal(upstreamName, { reason: result.reason, upstreamStatus: result.upstreamStatus })
      trial?.finished(false)
      return failAfterSettlement(ctx, record, result.reason, result.upstreamStatus)
    }
    if (res.destroyed || res.closed) {
      trial?.finished(false)
      return failAfterSettlement(ctx, record, 'buyer_disconnected')
    }

    // #5154: the upstream delivered, so it is serving again.
    upstreamHealth.recordDelivery(upstreamName)
    trial?.finished(true)

    await store.markDelivered(record.key, { upstreamStatus: result.status, deliveredAt: now().toISOString() })
    log('payment_delivered', { key: record.key, tx_hash: record.txHash, product_id: product.id, upstream_status: result.status, path: ctx.subPath })
    logOverage(record, product, result)
    logEmptyAnswer(record, product, result)

    const paymentHeader = paymentResponseHeader(record, ctx.res)
    // §11: the receipt goes on the response headers of a delivered call — a
    // 2xx passed through, or a 3xx/4xx wrapped into a 200 (§6's definition of
    // delivered). The upstream's own receipt headers were stripped in
    // `callUpstream`, so an upstream cannot pass off its own receipt as the
    // kit's.
    const receiptHeader = receiptHeadersFor(ctx, record, product)
    if (result.status >= 200 && result.status < 300) {
      // A 2xx is passed through, headers and body unchanged except the stripped ones.
      const headers: Record<string, string | string[]> = {}
      // #5161: when the kit sends its own `X-PAYMENT-RESPONSE`, the upstream's
      // header of that name is dropped, so the buyer gets one value and it is
      // the kit's. Otherwise the upstream's passes through as it always did:
      // it is not in the strip list, and a deployment with version 1 off, or
      // a version 2 request, must answer as before.
      const kitSendsV1Header = 'X-PAYMENT-RESPONSE' in paymentHeader
      for (const [name, value] of result.headers) {
        if (kitSendsV1Header && name.toLowerCase() === 'x-payment-response') continue
        headers[name] = value
      }
      res.writeHead(result.status, { ...headers, 'Content-Length': result.body.length, ...paymentHeader, ...receiptHeader })
      res.end(result.body)
      return
    }
    // A 3xx or a buyer-side 4xx is wrapped into a 200 (§8).
    const contentType = result.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? ''
    const wrapped = wrapUpstreamBody(result.body)
    send(
      res,
      200,
      {
        error: 'upstream_answered',
        message: `The upstream answered ${result.status} to this request. The payment was used for this call.`,
        payment: { tx_hash: record.txHash, chain: record.chain },
        upstream_status: result.status,
        upstream_content_type: contentType,
        ...wrapped,
      },
      { ...paymentHeader, ...receiptHeader },
    )
  }

  function wrapUpstreamBody(body: Buffer): Record<string, unknown> {
    const text = body.toString('utf8')
    if (Buffer.from(text, 'utf8').equals(body)) {
      try {
        return { upstream_body: JSON.parse(text) }
      } catch {
        return { upstream_body: text }
      }
    }
    return { upstream_body: body.toString('base64'), upstream_body_encoding: 'base64' }
  }

  function logOverage(record: ConsumedPaymentRecord, product: Product, result: { status: number; body: Buffer; headers: [string, string][] }): void {
    if (product.outputTokenCap === undefined || result.status < 200 || result.status >= 300) return
    try {
      const usage = (JSON.parse(result.body.toString('utf8')) as { usage?: { completion_tokens?: unknown } }).usage
      const tokens = usage?.completion_tokens
      if (typeof tokens === 'number' && tokens > product.outputTokenCap) {
        log('overage', { key: record.key, product_id: product.id, overage_tokens: tokens - product.outputTokenCap })
      }
    } catch {
      // not JSON: nothing to report
    }
  }

  /**
   * #5108: a delivered chat completion whose answer is empty because the cap was
   * reached. On a reasoning model the hidden reasoning tokens count toward
   * `max_tokens`, so a capped call can spend the whole cap on reasoning and come
   * back with `content: ""` and `finish_reason: "length"`. `logOverage` cannot
   * see it — the completion is under the cap — so this is the only line that
   * makes the case visible.
   *
   * The first choice is the one inspected: it is the answer a buyer reads first,
   * and a body with no choices logs nothing. `content: null` or absent counts as
   * empty unless the choice carries a non-empty `tool_calls` array, which is an
   * answer of its own. A product with no cap logs nothing: the proxy did not
   * truncate that call. A streamed (SSE) answer is not JSON, so it logs nothing
   * either. The content is never logged, and this cannot throw: an unparseable
   * body still delivers.
   */
  function logEmptyAnswer(record: ConsumedPaymentRecord, product: Product, result: { status: number; body: Buffer; headers: [string, string][] }): void {
    if (product.outputTokenCap === undefined || result.status < 200 || result.status >= 300) return
    try {
      const body = JSON.parse(result.body.toString('utf8')) as {
        choices?: { finish_reason?: unknown; message?: { content?: unknown; tool_calls?: unknown } }[]
        usage?: { completion_tokens?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown } }
      }
      const choice = body.choices?.[0]
      if (choice?.finish_reason !== 'length') return
      const content = choice.message?.content
      if (typeof content === 'string' && content.length > 0) return
      const toolCalls = choice.message?.tool_calls
      if (Array.isArray(toolCalls) && toolCalls.length > 0) return
      const completion = body.usage?.completion_tokens
      const reasoning = body.usage?.completion_tokens_details?.reasoning_tokens
      log('empty_answer', {
        key: record.key,
        product_id: product.id,
        ...(typeof completion === 'number' ? { completion_tokens: completion } : {}),
        ...(typeof reasoning === 'number' ? { reasoning_tokens: reasoning } : {}),
      })
    } catch {
      // not JSON (an SSE stream, or a body that is not a chat completion): nothing to report
    }
  }

  async function failAfterSettlement(ctx: RequestContext, record: ConsumedPaymentRecord, reason: UpstreamFailureReason, upstreamStatus?: number): Promise<void> {
    await store.markFailed(record.key, { reason, failedAt: now().toISOString() })
    // #5154: a refusal gets its own line, and a 402 its own reason, so a
    // merchant can tell "the upstream wants payment from me" from "my key is wrong".
    const event =
      reason === 'upstream_auth_refused' || reason === 'upstream_payment_required' ? reason : 'upstream_failed_after_settlement'
    log(event, {
      key: record.key,
      tx_hash: record.txHash,
      reason,
      ...(upstreamStatus !== undefined ? { upstream_status: upstreamStatus } : {}),
    })
    if (ctx.res.destroyed || ctx.res.closed) return
    const failed = { ...record, state: 'failed' as const }
    answerSettled(
      ctx.res,
      record,
      'upstream_failed_after_settlement',
      'The payment settled and the upstream call failed. Present the same payment header again with a SIGN-IN-WITH-X proof signed by the payer and it will be served without a second charge.',
      {
        reason,
        retry: { ...retryInfo(failed), after_seconds: 0 },
        ...(failed.forwardCount < MAX_FORWARDS_PER_PAYMENT ? { sign_in_with_x: siwxChallengeFor(ctx, failed) } : {}),
      },
    )
  }

  // ---- free routes (#5130) ----------------------------------------------

  /**
   * #5130: answer a request on a route the merchant listed as free. The order
   * is the design's: the per-address free limits, then the route's rate across
   * all callers, then the free in-flight cap; a request refused by an earlier
   * limit takes nothing from a later one. A free request counts against them
   * whether or not it carries a payment header, and it makes no verify, settle
   * or chain call.
   */
  async function answerFree(req: IncomingMessage, res: ServerResponse, url: URL, subPath: string, free: FreeRoute): Promise<void> {
    const ip = clientIp(req)
    const wait = freeIpLimiter.take(ip)
    if (wait !== null) return rateLimited(res, wait, 'free_per_address')
    if (!freeIpLimiter.enter(ip)) return rateLimited(res, 1, 'free_per_address')
    try {
      const routeWait = freeRouteRates.take(free.route, free.ratePerMinute)
      if (routeWait !== null) return freeRouteRateLimited(res, routeWait)
      const permit = freeGate.tryAcquire()
      if (!permit) return freeAtCapacity(res)
      try {
        return await forwardFree(req, res, url, subPath, free)
      } finally {
        permit.release()
      }
    } finally {
      freeIpLimiter.leave(ip)
    }
  }

  /**
   * #5130: forward a free call and answer with the upstream's own status and
   * body. The headers are built by the paid call's builder (`buildUpstreamHeaders`),
   * so the same strip list applies and a header the caller sends under the
   * upstream's auth header name is replaced by the merchant's key. The body cap
   * and the deadline are the paid call's. A text body and the header values go
   * through the proxy's secret redaction. An upstream 401, 402 or 403 is
   * answered by the proxy itself: on a keyed upstream it means the merchant's
   * key was refused, and an anonymous caller is not told so in the upstream's
   * words. An upstream 407 is not observable through `fetch` (the Fetch
   * standard turns a 407 into a network error), so it is answered as a failed
   * call — still a 502 with no upstream body.
   */
  async function forwardFree(req: IncomingMessage, res: ServerResponse, url: URL, subPath: string, free: FreeRoute): Promise<void> {
    const rawBody = await readBody(req)
    if ('tooLarge' in rawBody) {
      // An oversized body is not drained: answer, then close the connection.
      res.setHeader('Connection', 'close')
      return refuse(res, 413, 'body_too_large', 'The request body is larger than 1 MiB.')
    }

    const controller = new AbortController()
    let abortReason: 'timeout' | 'buyer_disconnected' | undefined
    const timer = setTimeout(() => {
      abortReason ??= 'timeout'
      controller.abort()
    }, config.upstreamTimeoutMs)
    const onClose = (): void => {
      if (!res.writableEnded) {
        abortReason ??= 'buyer_disconnected'
        controller.abort()
      }
    }
    res.on('close', onClose)

    let result: Awaited<ReturnType<typeof callUpstream>>
    try {
      result = await callUpstream({
        // The free route's own upstream and no other: nothing from the request picks it.
        upstream: upstreamFor(config, free),
        method: req.method ?? 'GET',
        subPath,
        search: url.search,
        incomingHeaders: req.headers,
        body: rawBody.body,
        signal: controller.signal,
        abortReason: () => abortReason,
        fetchImpl,
        free: true,
      })
    } catch (err) {
      log('free_forward', { route: free.route, reason: 'upstream_unreachable', error: describeError(err) })
      result = { kind: 'failed', reason: 'upstream_unreachable' }
    } finally {
      clearTimeout(timer)
      res.off('close', onClose)
    }

    if (result.kind === 'auth_refused') {
      // #5154: the reason tells a 402 from a refused key. A free route's refusal
      // is logged and does NOT stop paid products (owner decision 3, 2026-12-05).
      log('free_forward', { route: free.route, upstream_status: result.upstreamStatus, reason: result.reason })
      if (res.destroyed || res.closed) return
      return refuse(
        res,
        502,
        'free_upstream_auth_refused',
        "The upstream refused the merchant's key for this free route. Nothing was delivered.",
      )
    }
    if (result.kind === 'failed') {
      log('free_forward', {
        route: free.route,
        reason: result.reason,
        ...(result.upstreamStatus !== undefined ? { upstream_status: result.upstreamStatus } : {}),
      })
      if (res.destroyed || res.closed) return
      return refuse(res, 502, 'free_upstream_failed', 'The upstream call failed. Nothing was delivered.')
    }

    // One line per free forward: the route as listed, never the query string,
    // and the upstream status or the reason there is none.
    log('free_forward', { route: free.route, upstream_status: result.status })
    if (res.destroyed || res.closed) return

    const headers: Record<string, string | string[]> = {}
    for (const [name, value] of result.headers) headers[name] = redact(value)
    const text = result.body.toString('utf8')
    const body = Buffer.from(text, 'utf8').equals(result.body) ? Buffer.from(redact(text), 'utf8') : result.body
    const bodyless = result.status === 204 || result.status === 304 || (result.status >= 100 && result.status < 200)
    res.writeHead(result.status, bodyless ? headers : { ...headers, 'Content-Length': body.length })
    res.end(bodyless ? undefined : body)
  }

  // ---- routing -----------------------------------------------------------

  /** The absolute origin the challenge's resource URL is built from (§4, §8). */
  function originFor(req: IncomingMessage): string {
    return config.publicBaseUrl ?? `http://${firstHeader(req.headers.host) ?? 'localhost'}`
  }

  /** #4989: the absolute discovery URL, the one place the products are listed. */
  function discoveryUrlFor(req: IncomingMessage): string {
    return `${originFor(req)}${DISCOVERY_PATH}`
  }

  /**
   * #4989: an unknown path is still a 404, but it says where the routes are
   * listed. `GET /` lands here unless the products file sells `GET /` or lists
   * it as free. #5130: a path that is neither a product nor a listed free route
   * is still answered 404.
   */
  function unknownRoute(req: IncomingMessage, res: ServerResponse): void {
    trace.unknownRoute()
    refuse(res, 404, 'unknown_route', 'This route is neither sold nor listed as free here. The routes this endpoint serves are listed at the discovery document.', {
      discovery_url: discoveryUrlFor(req),
    })
  }

  /**
   * #5129, #5155: a parameter value the proxy refuses, before any challenge and
   * with no upstream call. The refusal shape is #4989's: `field` names the path
   * and `next` says what to send. When the value is the route's own parameter in
   * braces, `next` names it, because an agent that calls the route as the
   * discovery document lists it is the caller this refusal exists for. When the
   * route declares what the value may be, the refusal says what is allowed.
   */
  function refuseInvalidPathParameter(res: ServerResponse, refused: RefusedParameter): void {
    const { param, reason } = refused
    let message: string
    let next: string
    const extra: Record<string, unknown> = {}
    switch (reason) {
      case 'unfilled':
        message = `The path carries the route's parameter "{${param}}" in braces, not a value.`
        next = `replace \`{${param}}\` in the path with a value`
        break
      case 'encoded_separator':
        message = `The path parameter "${param}" contains an encoded slash or backslash, which the proxy does not forward.`
        next = 'Send the value without %2F or %5C.'
        break
      case 'undecodable':
        message = `The path parameter "${param}" is not valid percent-encoding.`
        next = 'Send the value percent-encoded correctly.'
        break
      case 'not_allowed': {
        const allowed = refused.allowed ?? []
        message = `The path parameter "${param}" is not one of the values this route accepts.`
        next = `Send one of: ${allowed.map((value) => JSON.stringify(value)).join(', ')}.`
        extra.allowed = allowed
        break
      }
      case 'pattern_mismatch':
        message = `The path parameter "${param}" does not match the shape this route accepts.`
        next = `Send a value matching the pattern \`${refused.pattern ?? ''}\`.`
        extra.pattern = refused.pattern
        break
    }
    refuse(res, 400, 'invalid_path_parameter', message, { field: 'path', next, ...extra })
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'
    const url = new URL(req.url ?? '/', 'http://proxy.invalid')

    // #5160: preview is local only, so every request whose `Host` is not a
    // loopback name is answered without a payment request — health and the
    // discovery document included. A request with no `Host` at all fails closed.
    if (config.preview && !isLoopbackHost(firstHeader(req.headers.host) ?? '')) {
      return refusePreviewHost(res)
    }

    // Unpriced routes: health, and the public discovery document (§4). The
    // discovery document is served at the x402 well-known path and nowhere
    // else, outside BASE_PATH, and answering it makes no facilitator call.
    // #5149: both paths are `RESERVED_PATHS` in products.ts, and a route served
    // at either with `GET` is refused at startup and by `check`; keep the two in step.
    if (method === 'GET' && url.pathname === '/healthz') {
      const ready = store.isWritable()
      // §12: readiness includes the sales outbox's depth when reporting is on.
      // #5153: `reporting` is what Haven has said about the Sales key — never
      // "working" before Haven has answered.
      const salesBlock =
        sales !== undefined
          ? {
              sales: {
                reporting: SALES_KEY_STATE_TEXT[deps.salesKey?.state() ?? 'not_verified'],
                outbox_depth: sales.outboxDepth(),
              },
            }
          : {}
      // #5151: the commit this build was made from, the same value `--version`
      // prints and the `started` line carries. A commit of a public repository
      // is not a secret, and the body carries nothing else new.
      const commit = buildVersion()
      // #5154: how many upstreams are refusing the merchant's key. A count, never
      // their names: `/healthz` is public and the README keeps upstream names
      // private. Omitted when none is, so a healthy body is unchanged.
      const refusing = upstreamHealth.refusingCount()
      const upstreamBlock = refusing > 0 ? { upstreams_refusing: refusing } : {}
      // #5160: preview is on, so `/healthz` says so — in both the ready and the
      // not-ready body, because the mode is a fact about the process.
      const previewBlock = config.preview ? { preview: true } : {}
      return send(
        res,
        ready ? 200 : 503,
        ready
          ? { status: 'ok', commit, network: config.chain.network, ...salesBlock, ...upstreamBlock, ...previewBlock }
          : { status: 'not_ready', commit, ...previewBlock },
      )
    }
    if ((method === 'GET' || method === 'HEAD') && url.pathname === DISCOVERY_PATH) {
      return send(res, 200, discovery)
    }
    // #5263: Haven's domain-proof file. One exact path, outside BASE_PATH, and
    // only when the merchant set it; every other path falls through unchanged.
    const { listingProof } = config
    if (listingProof !== undefined && (method === 'GET' || method === 'HEAD') && url.pathname === listingProof.path) {
      const body = `${listingProof.line}\n`
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      })
      res.end(body)
      return
    }

    const { basePath } = config
    if (basePath && url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) {
      return unknownRoute(req, res)
    }
    const subPath = (basePath ? url.pathname.slice(basePath.length) : url.pathname) || '/'

    // #5129: a parameter value the proxy refuses is answered before the method
    // is looked at, so it is the same for every method, OPTIONS included.
    const refused = refusedParameter(routes, subPath)
    if (refused) return refuseInvalidPathParameter(res, refused)

    const match = matchRoute(routes, method, subPath)
    if (!match) {
      // #4989: a path that is served, but not with this method, is a 405 with
      // the methods it is served with — never an unknown route. OPTIONS answers
      // 204 with the same Allow and makes no facilitator call. #5129, #5130:
      // every route that matches the path counts, literal or not, paid or free.
      const onPath = matchRoutesOnPath(routes, subPath)
      if (onPath.length > 0) {
        const allow = [...new Set(onPath.map((onRoute) => onRoute.method))]
        if (method === 'OPTIONS') {
          res.writeHead(204, { Allow: allow.join(', ') })
          res.end()
          return
        }
        trace.methodNotAllowed()
        return refuse(
          res,
          405,
          'method_not_allowed',
          `This path is served, but not with ${method}. The methods it is served with are in the Allow header.`,
          { expected: allow },
          { Allow: allow.join(', ') },
        )
      }
      return unknownRoute(req, res)
    }
    // #5130: a free route is forwarded without a payment, whatever header it carries.
    if (match.free !== undefined) return answerFree(req, res, url, subPath, match.free)
    const candidates = match.products

    const ip = clientIp(req)
    const header = firstHeader(req.headers['payment-signature']) ?? firstHeader(req.headers['x-payment'])
    if (!header) {
      // §7: unpaid requests are limited per address, in rate and in concurrency.
      const wait = ipLimiter.take(ip)
      if (wait !== null) return rateLimited(res, wait, 'unpaid_per_address')
      if (!ipLimiter.enter(ip)) return rateLimited(res, 1, 'unpaid_per_address')
      try {
        return await answerPriced(req, res, url, subPath, candidates, ip, undefined, match.params)
      } finally {
        ipLimiter.leave(ip)
      }
    }
    return answerPriced(req, res, url, subPath, candidates, ip, header, match.params)
  }

  function clientIp(req: IncomingMessage): string {
    if (config.clientIpHeader) {
      const value = firstHeader(req.headers[config.clientIpHeader])
      // A list (X-Forwarded-For): the rightmost entry is the one the merchant's own proxy appended.
      const last = value?.split(',').pop()?.trim()
      if (last) return last
    }
    return req.socket.remoteAddress ?? 'unknown'
  }

  async function answerPriced(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    subPath: string,
    candidates: readonly Product[],
    ip: string,
    header: string | undefined,
    params: Readonly<Record<string, string>>,
  ): Promise<void> {
    const origin = originFor(req)
    const rawBody = await readBody(req)
    // An oversized body is not drained: answer, then close the connection.
    if ('tooLarge' in rawBody) res.setHeader('Connection', 'close')
    const body = checkBody(candidates, rawBody, firstHeader(req.headers['content-type']))
    const ctx: RequestContext = {
      req,
      res,
      url,
      subPath,
      resourceUrl: `${origin}${url.pathname}`,
      ip,
      params,
      body,
    }

    if (!header) {
      if (body.problem) return refuseProblem(res, body.problem)
      // #5154: an upstream that refused the merchant's key stops new payment
      // challenges for its products. An unpaid request never takes the trial a
      // cool-down grants: only a paid call can prove the upstream serves again.
      const gate = upstreamHealth.gate(upstreamNameFor(body.product!))
      if (gate.kind === 'closed') return merchantNotReady(res, gate.reason, gate.retryAfterS)
      // #5184: the product's check, before the challenge, so a buyer is not
      // asked to pay for a call the merchant would refuse. The unpaid allowance
      // is counted per client address.
      const check = await runSellCheck(ctx, body.product!, { kind: 'unpaid' })
      if (check.kind === 'limited') return sellCheckLimited(res, check.retryAfter)
      if (check.kind === 'refuse') return refuseSellCheck(res, check.code)
      // #5153: the challenge itself is not logged per request; the trace counts it by product.
      trace.challenge(body.product!.id)
      return send402(ctx, body.product!, undefined, 'Payment required')
    }

    // #5160: preview takes no payment. Refused here, before the key is derived,
    // before the store is read, and before any verify or settle call — so no
    // payment can settle and no sale record can be written.
    if (config.preview) return refusePreviewPayment(res)

    let pay: PaymentContext
    try {
      pay = derivePayment(header, config.chain.chainId)
    } catch (err) {
      // No key to look up: the body checks come first, then an invalid payment, which counts against the address.
      ipLimiter.charge(ip)
      if (body.problem) return refuseProblem(res, body.problem)
      return send402(
        ctx,
        body.product!,
        'payment_invalid',
        err instanceof PaymentError ? err.message : 'The payment header could not be read.',
        err instanceof PaymentError ? paymentErrorDetails(err) : {},
      )
    }

    // #5161: a version 1 payment, on a deployment that accepts them. Marked
    // here, once the header has decoded, so every answer about this payment —
    // a first delivery or a known payment presented again — carries the
    // version 1 settlement header too.
    if (config.x402V1 && isV1Payment(pay.payload)) v1Answers.add(res)

    const known = await store.get(pay.key)
    if (known) return answerKnown(ctx, pay, known)
    // #5154: a payment that has not settled yet is refused before verify or
    // settle while the upstream is refusing, so nothing is charged. A known key
    // above is untouched: a payment that already settled keeps today's answer.
    if (body.product && !body.problem) {
      const gate = upstreamHealth.gate(upstreamNameFor(body.product), { trial: true })
      if (gate.kind === 'closed') return merchantNotReady(res, gate.reason, gate.retryAfterS)
      if (gate.kind === 'trial') {
        // The trial is given back if the call never reaches the upstream (a
        // payment refused at verify, a settle that failed, no upstream slot).
        let consumed = false
        const permit: TrialPermit = {
          finished(delivered) {
            consumed = true
            gate.permit.finished(delivered)
          },
          release() {
            consumed = true
            gate.permit.release()
          },
        }
        try {
          return await handleUnknownKey(ctx, pay, permit)
        } finally {
          if (!consumed) gate.permit.release()
        }
      }
    }
    return handleUnknownKey(ctx, pay)
  }

  return async function handle(req, res) {
    try {
      await route(req, res)
    } catch (err) {
      log('internal_error', { error: describeError(err) })
      if (!res.headersSent) {
        refuse(res, 500, 'internal_error', 'The proxy hit an unexpected error. Nothing was forwarded.')
      } else {
        res.end()
      }
    }
  }
}

/** Race a facilitator call against its own bound; a call that does not answer in time is "did not answer". */
function within<T>(ms: number, label: string, call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    call,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms} ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}
