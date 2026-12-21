/**
 * Catalogue verification probe for a plain-HTTP x402 merchant (#5249, second
 * slice of epic #4887).
 *
 * ## What this is for
 *
 * `probe.ts` verifies an MCP endpoint. A plain-HTTP x402 merchant, with a
 * merchant kit proxy as the first case, is not one: it answers the MCP
 * `initialize` with a non-200, which `probe.ts` records as `not_mcp` on the
 * `initialize` leg. For exactly that outcome the lifecycle calls this module
 * instead of counting a failure.
 *
 * It makes two calls through the guard, both to the submission's own hostname:
 *
 *   1. `GET https://<hostname>/.well-known/x402`, the merchant's own
 *      discovery document, whatever path the submitted `resource_url` carries;
 *   2. ONE unpaid request to the first probe-able product route of that
 *      document, with the product's own `input_example` as the body on a POST.
 *
 * The first follows the guard's same-host redirects (at most 3), so a
 * deployment that canonicalises a path still verifies. The second follows
 * none: the URL that is listed is the URL that answered 402.
 *
 * It passes when the second answer is a `402` whose challenge gives the
 * catalogue's own payability verdict (`selectCatalogPaymentOption`) an option,
 * and that option's network and recipient are the ones the document names.
 *
 * The badge means what this module observed and nothing more: the merchant
 * controls the domain (the ownership proof, before this), and this endpoint
 * answered a real x402 quote on this network. Not that the merchant is honest
 * or will deliver.
 *
 * ## Read-only, structurally
 *
 * This module sends no payment. The `402` is the result it wants; there is no
 * second, paid request. It builds no request header at all: both requests go
 * through the guard's `safeRequest`, which composes the headers itself and
 * takes only a method, a body and an `accept` value from its caller. A test
 * pins this module's import specifiers to an exact list and reads the headers
 * that reach the transport.
 *
 * ## Every input here is merchant-chosen
 *
 * The submitter is anonymous, and the document and the `402` are the
 * merchant's. So:
 *
 * - both requests go through the shared SSRF guard with `sameHostOnly`, 5 s
 *   and 256 KiB each, GET or POST only;
 * - the document is read from the submission hostname only, and a product
 *   route whose resolved URL names any other host fails as `invalid_route`
 *   before anything is sent;
 * - what is kept from the document is a name, a description, a product id, a
 *   route and an example body, each capped in size, and the body in nesting
 *   too. No price and no recipient is kept: the recipient is compared and
 *   dropped;
 * - text or a body that Postgres cannot store (a NUL, an unpaired surrogate)
 *   is not kept, so a document cannot make the update of its own row throw.
 *
 * ## Its own reader
 *
 * The Sales catalogue's reader (`parseDiscoveryDocument` in
 * `merchant-products.ts`) is not reused. It accepts any version at or above 1,
 * drops `testnet`, `preview` and each product's `input_example`, and sits in a
 * file that imports a repository. This probe needs those fields and a strict
 * version, so it reads the document itself.
 *
 * ## Detail is server-side only
 *
 * As in `probe.ts`: `reason` is coarse and public-safe, `detail` carries the
 * guard's granular verdict and must never reach an untrusted caller.
 */
import {
  safeRequest,
  type GuardedRequest,
  type SafeFetchOptions,
  type SafeFetchResult,
} from '../../infra/http/ssrf-guard.js'
import { selectCatalogPaymentOption } from './merchant-catalog.js'
import type { ProbeLeg } from './probe.js'

/** Wall-clock budget for ONE guard call, its redirects included. Two calls, so ~2x worst case. */
export const HTTP_PROBE_TIMEOUT_MS = 5_000
/** Response cap per request. The kit's largest example document is a few KiB. */
export const HTTP_PROBE_MAX_BYTES = 256 * 1024
/** The x402 well-known path (RFC 8615), the only place the document is read from. */
export const HTTP_PROBE_DISCOVERY_PATH = '/.well-known/x402'
/** The document version this reader understands. Any other is malformed. */
export const HTTP_PROBE_DOCUMENT_VERSION = 1
/** Products considered, in document order. A later one is never probed. */
export const HTTP_PROBE_MAX_PRODUCTS = 20
/** Cap on the JSON body a POST product's `input_example` may serialise to. */
export const HTTP_PROBE_MAX_BODY_BYTES = 16 * 1024
/**
 * Cap on how deep that JSON may nest. 16 KiB of `[[[[` is about 8,000 levels,
 * which overflows the stack of whatever serialises it next: the probe, or the
 * route that serves the row to every reader.
 */
export const HTTP_PROBE_MAX_BODY_DEPTH = 32
/** Cap on every text kept from the document. */
export const HTTP_PROBE_MAX_TEXT_LENGTH = 300
/** Cap on the resolved product URL: what a submitted `resource_url` may be. */
export const HTTP_PROBE_MAX_URL_LENGTH = 2048

/**
 * Public-safe failure reasons. `unreachable` is `probe.ts`'s: every refusal
 * the SSRF guard can produce collapses into it, on either leg, so the value
 * carries no information about Haven's network view.
 */
export type HttpProbeFailureReason =
  | 'unreachable'
  | 'no_discovery_document'
  | 'malformed_document'
  | 'preview_document'
  | 'no_probeable_product'
  | 'invalid_route'
  | 'not_payment_required'
  | 'unpayable_challenge'
  | 'challenge_mismatch'

/** What a verified HTTP listing keeps. Pointer-shaped: no price, no recipient. */
export interface HttpProbeListing {
  /** The product's `name`, else its `id`. */
  name: string
  description: string | null
  /** The product id. */
  entrypoint: string
  /** `https://<hostname>` plus the product route's path: the URL that answered. */
  probedUrl: string
  httpMethod: 'GET' | 'POST'
  /** The product's `input_example`, sent as the JSON body of a POST. Null on a GET. */
  bodyExample: Record<string, unknown> | null
  /** CAIP-2, as the document names it and the 402 confirmed it. */
  network: string
  /** The document's own `name`, for founding a merchant. Null when it has none. */
  merchantName: string | null
}

export interface HttpProbeSuccess {
  ok: true
  listing: HttpProbeListing
  verifiedAt: Date
}

export interface HttpProbeFailure {
  ok: false
  reason: HttpProbeFailureReason
  /** **SERVER-SIDE ONLY.** See the module note. */
  detail: string
  leg: ProbeLeg
}

export type HttpProbeResult = HttpProbeSuccess | HttpProbeFailure

/** Transport seam, so the probe is testable without a network. */
export type GuardedSend = (
  url: string,
  request: GuardedRequest,
  options?: SafeFetchOptions,
) => Promise<SafeFetchResult>

export interface HttpProbeDeps {
  request?: GuardedSend
  now?: () => Date
}

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/
const CAIP2_NETWORK_PATTERN = /^eip155:\d+$/
/** `METHOD /path` as a kit document spells a route: one word, one space, one target. */
const ROUTE_PATTERN = /^([A-Za-z]+) (\S+)$/

interface ProbeDocument {
  network: string
  payTo: string
  name: string | null
  products: unknown[]
}

type DocumentRead =
  | { ok: true; document: ProbeDocument }
  | { ok: false; reason: 'malformed_document' | 'preview_document'; detail: string }

function fail(reason: HttpProbeFailureReason, leg: ProbeLeg, detail: string): HttpProbeFailure {
  return { ok: false, reason, detail, leg }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A NUL, or half of a surrogate pair: legal in a JSON string, refused by Postgres. */
const UNSTORABLE_TEXT = /\0|\p{Surrogate}/u

/** The trimmed, capped text; null when it is absent, empty or cannot be stored. */
function cappedText(value: unknown): string | null {
  if (typeof value !== 'string' || UNSTORABLE_TEXT.test(value)) return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  // The cap counts UTF-16 units and may cut a pair in half; drop the half.
  return trimmed.slice(0, HTTP_PROBE_MAX_TEXT_LENGTH).replace(/\p{Surrogate}$/u, '')
}

/**
 * Whether a parsed JSON value can be stored, serialised and served: no string
 * or key Postgres refuses, and at most `HTTP_PROBE_MAX_BODY_DEPTH` levels.
 * Iterative on purpose: a recursive check would overflow on the input it is
 * there to refuse.
 */
function isStorableJson(root: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { value, depth } = next
    if (typeof value === 'string' && UNSTORABLE_TEXT.test(value)) return false
    if (value === null || typeof value !== 'object') continue
    if (depth > HTTP_PROBE_MAX_BODY_DEPTH) return false
    for (const [key, child] of Object.entries(value)) {
      if (UNSTORABLE_TEXT.test(key)) return false
      pending.push({ value: child, depth: depth + 1 })
    }
  }
  return true
}

/**
 * Read the fields this probe needs. Strict where the Sales reader is lenient:
 * `version` must be exactly 1, `testnet` must be a boolean, and a document
 * that says it takes no payment (`preview.takes_payment: false`, the kit's
 * preview mode) is not a payable endpoint however well-formed it is.
 */
export function readProbeDocument(body: string): DocumentRead {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return { ok: false, reason: 'malformed_document', detail: 'the document is not valid JSON' }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, reason: 'malformed_document', detail: 'the document is not a JSON object' }
  }
  if (parsed.version !== HTTP_PROBE_DOCUMENT_VERSION) {
    return { ok: false, reason: 'malformed_document', detail: 'the document version is not 1' }
  }
  const network = parsed.network
  if (typeof network !== 'string' || !CAIP2_NETWORK_PATTERN.test(network)) {
    return { ok: false, reason: 'malformed_document', detail: 'the document names no CAIP-2 network' }
  }
  const payTo = parsed.pay_to
  if (typeof payTo !== 'string' || !ADDRESS_PATTERN.test(payTo)) {
    return { ok: false, reason: 'malformed_document', detail: 'the document names no receiving address' }
  }
  if (typeof parsed.testnet !== 'boolean') {
    return { ok: false, reason: 'malformed_document', detail: 'the document carries no boolean testnet flag' }
  }
  if (!Array.isArray(parsed.products)) {
    return { ok: false, reason: 'malformed_document', detail: 'the document lists no products array' }
  }
  const preview = parsed.preview
  if (isPlainObject(preview) && preview.takes_payment === false) {
    return { ok: false, reason: 'preview_document', detail: 'the document says the endpoint takes no payment' }
  }
  return {
    ok: true,
    document: { network, payTo, name: cappedText(parsed.name), products: parsed.products },
  }
}

interface ProbeTarget {
  productId: string
  name: string
  description: string | null
  method: 'GET' | 'POST'
  /** The route's target as the document spells it; resolved by the caller. */
  target: string
  bodyExample: Record<string, unknown> | null
}

type TargetPick =
  | { ok: true; target: ProbeTarget }
  | { ok: false; reason: 'no_probeable_product' | 'invalid_route'; detail: string }

/**
 * The first product, in document order among the first 20, that this probe
 * can call from the document alone:
 *
 * - its method is GET or POST;
 * - its path has no `{param}` segment (the document does not say what to put
 *   there);
 * - on a POST, it carries an `input_example` that is a JSON object of at most
 *   16 KiB and 32 levels, with no text Postgres cannot store, which becomes
 *   the body.
 *
 * A product that fails one of those is passed over. A product whose `route`
 * is a string but not `METHOD target` at all stops the walk as
 * `invalid_route`: that is a document this reader does not understand, not a
 * product it merely cannot call. An entry with no id or no route string is
 * not a product and is passed over.
 */
export function pickProbeTarget(products: unknown[]): TargetPick {
  for (const raw of products.slice(0, HTTP_PROBE_MAX_PRODUCTS)) {
    if (!isPlainObject(raw)) continue
    const productId = cappedText(raw.id)
    if (productId === null || typeof raw.route !== 'string') continue

    const match = ROUTE_PATTERN.exec(raw.route.trim())
    if (match === null) {
      return { ok: false, reason: 'invalid_route', detail: 'a product route is not METHOD /path' }
    }
    const method = match[1]!.toUpperCase()
    const target = match[2]!
    if (method !== 'GET' && method !== 'POST') continue
    if (target.includes('{') || target.includes('}')) continue

    let bodyExample: Record<string, unknown> | null = null
    if (method === 'POST') {
      const example = raw.input_example
      if (!isPlainObject(example) || !isStorableJson(example)) continue
      if (Buffer.byteLength(JSON.stringify(example), 'utf8') > HTTP_PROBE_MAX_BODY_BYTES) continue
      bodyExample = example
    }

    return {
      ok: true,
      target: {
        productId,
        name: cappedText(raw.name) ?? productId,
        description: cappedText(raw.description),
        method,
        target,
        bodyExample,
      },
    }
  }
  return { ok: false, reason: 'no_probeable_product', detail: 'no product can be called from the document alone' }
}

/**
 * The product URL: `https://<hostname>` plus the route's path, or null when
 * the route does not resolve to that host. The route must start with `/`, and
 * the RESOLVED url must still name the submission hostname over https on the
 * default port with no credentials: `//other.example/x` starts with `/` and
 * resolves to another host, so the shape check alone is not the control. A
 * URL over 2,048 characters is refused: it is stored and served to every
 * reader of the listing.
 */
export function resolveProductUrl(hostname: string, target: string): string | null {
  if (!target.startsWith('/')) return null
  let url: URL
  try {
    url = new URL(target, `https://${hostname}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.hostname.toLowerCase() !== hostname.toLowerCase()) return null
  if (url.port !== '' || url.username !== '' || url.password !== '') return null
  url.hash = ''
  const resolved = url.toString()
  return resolved.length > HTTP_PROBE_MAX_URL_LENGTH ? null : resolved
}

/**
 * The x402 challenge of a 402: the `PAYMENT-REQUIRED` header (base64 JSON)
 * first, then the JSON body. Null when neither parses.
 */
function readChallenge(response: { body: string; headers: Record<string, string> }): unknown {
  const header = response.headers['payment-required']
  if (typeof header === 'string' && header !== '') {
    try {
      const decoded: unknown = JSON.parse(Buffer.from(header, 'base64').toString('utf8'))
      if (decoded !== null && typeof decoded === 'object') return decoded
    } catch {
      /* fall back to the body */
    }
  }
  try {
    const parsed: unknown = JSON.parse(response.body)
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Probe one plain-HTTP submission: the document, then one unpaid product call.
 *
 * `hostname` is the submission's own, the one the ownership proof was for.
 * Returns a value, never throws: the caller persists the verdict.
 */
export async function probeHttpSubmission(
  hostname: string,
  deps: HttpProbeDeps = {},
): Promise<HttpProbeResult> {
  const send = deps.request ?? safeRequest
  const now = deps.now ?? (() => new Date())
  const guard: SafeFetchOptions = {
    timeoutMs: HTTP_PROBE_TIMEOUT_MS,
    maxBytes: HTTP_PROBE_MAX_BYTES,
    sameHostOnly: true,
  }

  let leg: ProbeLeg = 'discovery'
  try {
    // ---- Leg 1: the discovery document ------------------------------------
    const discovery = await send(
      `https://${hostname}${HTTP_PROBE_DISCOVERY_PATH}`,
      { method: 'GET', body: null, accept: 'application/json' },
      guard,
    )
    if (!discovery.ok) return fail('unreachable', 'discovery', `${discovery.reason}: ${discovery.detail}`)
    if (discovery.status !== 200) {
      return fail('no_discovery_document', 'discovery', `HTTP ${discovery.status} to the discovery document`)
    }
    const read = readProbeDocument(discovery.body)
    if (!read.ok) return fail(read.reason, 'discovery', read.detail)
    const document = read.document

    const pick = pickProbeTarget(document.products)
    if (!pick.ok) return fail(pick.reason, 'discovery', pick.detail)
    const target = pick.target

    const probedUrl = resolveProductUrl(hostname, target.target)
    if (probedUrl === null) {
      return fail('invalid_route', 'discovery', 'the product route does not resolve to a listable URL on the submission host')
    }

    // ---- Leg 2: the UNPAID product call -----------------------------------
    // No payment header, no retry, no redirect. The 402 IS the result, and it
    // has to come from the URL that will be listed.
    leg = 'product'
    const called = await send(
      probedUrl,
      {
        method: target.method,
        body: target.bodyExample === null ? null : JSON.stringify(target.bodyExample),
        accept: 'application/json',
      },
      { ...guard, maxRedirects: 0 },
    )
    if (!called.ok) return fail('unreachable', 'product', `${called.reason}: ${called.detail}`)
    if (called.status !== 402) {
      return fail('not_payment_required', 'product', `HTTP ${called.status} to the unpaid product call`)
    }

    const selected = selectCatalogPaymentOption(readChallenge(called))
    if (selected === null) {
      return fail('unpayable_challenge', 'product', 'the 402 carries no option the pay path can pay')
    }
    if (selected.network !== document.network) {
      return fail('challenge_mismatch', 'product', 'the 402 option is on another network than the document')
    }
    if (selected.option.payTo.toLowerCase() !== document.payTo.toLowerCase()) {
      return fail('challenge_mismatch', 'product', 'the 402 option names another recipient than the document')
    }

    return {
      ok: true,
      listing: {
        name: target.name,
        description: target.description,
        entrypoint: target.productId,
        probedUrl,
        httpMethod: target.method,
        bodyExample: target.bodyExample,
        network: document.network,
        merchantName: document.name,
      },
      verifiedAt: now(),
    }
  } catch (err) {
    // Merchant-controlled shape all the way down. Anything that still throws
    // reads as a miss on the leg it happened in, never as an exception
    // escaping into the tick.
    return fail('unreachable', leg, `probe threw: ${err instanceof Error ? err.message : String(err)}`)
  }
}
