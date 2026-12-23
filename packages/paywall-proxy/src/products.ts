/**
 * The products file (docs/architecture/12-merchant-kit.md §3): JSON, validated
 * at start; any problem refuses startup and names the product. The price is an
 * atomic USDC integer string, never a number, and the network is a deployment
 * setting, never a field of the file.
 *
 * #5130: the file also lists free routes — routes the proxy forwards without a
 * payment, each naming its upstream. A free route is not a product: it has no
 * price, no model and no schema, and it is matched as one set with the products
 * under #5129's rules.
 */
import { readFileSync } from 'node:fs'
import { DISCOVERY_PATH } from './discovery.js'
import { InputSchemaCompileError, inputValidatorFor } from './input-schema.js'
import { PathPatternError, compilePathPattern, type CompiledPathPattern } from './path-pattern.js'

/** The receipt reader accepts at most this many characters in a line and refuses these characters. */
export const RECEIPT_LINE_MAX = 300
// #5248: exported so `owed.ts` escapes exactly the set the kit refuses here, instead of keeping a second copy.
// eslint-disable-next-line no-control-regex
export const FORBIDDEN_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]
/** Methods whose requests carry no body, so a product on one cannot carry an `input_schema` (#4988). */
const BODYLESS_METHODS: ReadonlySet<HttpMethod> = new Set(['GET', 'DELETE'])

/**
 * #5155: what a path parameter's value may be. Either a list of allowed values
 * or a pattern; the value is checked after percent-decoding, which is what the
 * upstream receives.
 */
export type PathParameterRule = { readonly allowed: readonly string[] } | { readonly pattern: string }

/** #5155: the declarations of one route, by parameter name. */
export type PathParameterDeclarations = Readonly<Record<string, PathParameterRule>>

/**
 * #5184: a route on the product's own upstream that the proxy calls before it
 * asks for payment, with the request's path parameters and nothing else, and
 * which answers `sell` or refuses. A `GET`: the proxy sends no body, and a
 * check must not have a side effect.
 *
 * It is distinct from `UPSTREAM_CHECK_PATH` (#5154, the merchant's key probe)
 * and from the `check` command (the pre-flight). It is the merchant's private
 * wiring, like `upstream`, and is never served in the discovery document.
 */
export interface SellCheck {
  /** `GET /path`, the products-file spelling, template included. */
  route: string
  method: HttpMethod
  /** The path after the proxy's base path, as the products file wrote it. */
  path: string
  segments: readonly RouteSegment[]
  /** The parameter names, in order. Each is one the product's own route has. */
  paramNames: readonly string[]
}

export interface Product {
  id: string
  name?: string
  method: HttpMethod
  /**
   * The path after the proxy's base path, as the products file wrote it: a
   * `{name}` segment is a path parameter (#5129).
   */
  path: string
  /** `METHOD /path`, the products-file spelling, template included. */
  route: string
  model?: string
  /** Atomic USDC units. */
  price: bigint
  outputTokenCap?: number
  description: string
  inputExample?: unknown
  inputSchema?: unknown
  outputExample?: unknown
  /** The shape of the answer, served in the discovery document only, never enforced (#4990). */
  outputSchema?: unknown
  /**
   * #5155: what each path parameter's value may be, by parameter name. Absent:
   * every value that decodes is forwarded, as before.
   */
  pathParameters?: PathParameterDeclarations
  /**
   * #5184: a route on this product's own upstream the proxy calls before it
   * asks for payment, with the request's path parameters, and which answers
   * `sell` or refuses. Absent: the proxy asks for payment without asking the
   * merchant about the request.
   */
  sellCheck?: SellCheck
  /**
   * The upstream this product is forwarded to, by the name `UPSTREAMS` gave it
   * (#5126). Absent: the `default` upstream, the unprefixed `UPSTREAM_*`
   * settings. Never served in the discovery document: it is the merchant's
   * private wiring.
   */
  upstream?: string
}

/**
 * #5130: a route the proxy forwards without a payment. The merchant lists it
 * explicitly; there is no wildcard and no "forward everything else" setting.
 * The upstream is the merchant's own wiring and is never served in the
 * discovery document.
 */
export interface FreeRoute {
  /** `METHOD /path`, the products-file spelling, template included. */
  route: string
  method: HttpMethod
  /** The path after the proxy's base path, as the products file wrote it. */
  path: string
  /** The parameter names, in order (#5129's grammar). */
  paramNames: readonly string[]
  /** #5155: what each path parameter's value may be, by parameter name. */
  pathParameters?: PathParameterDeclarations
  /** The upstream this free route is forwarded to, by name. Absent: `default`. */
  upstream?: string
  /**
   * At most this many forwards to the upstream in any 60 seconds for this
   * route, across all callers, with no burst above it. The one number that
   * bounds what anonymous callers can spend on the merchant's upstream.
   */
  ratePerMinute: number
}

/** #5130: the rate a free route gets when the products file sets none. */
export const DEFAULT_FREE_ROUTE_RATE_PER_MINUTE = 60
/**
 * #5130: the largest rate a free route may set. The count is kept in memory,
 * one timestamp per forward in the last 60 seconds, so the ceiling bounds what
 * one route can hold.
 */
export const MAX_FREE_ROUTE_RATE_PER_MINUTE = 100_000

/** The whole products file: the products it sells and the routes it forwards free (#5130). */
export interface ProductsFile {
  products: Product[]
  freeRoutes: FreeRoute[]
}

export class ProductsFileError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The products file is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    this.name = 'ProductsFileError'
  }
}

const TOP_LEVEL_FIELDS = new Set(['version', 'products', 'free_routes'])
const PRODUCT_FIELDS = new Set([
  'id',
  'name',
  'route',
  'model',
  'price',
  'output_token_cap',
  'description',
  'input_example',
  'input_schema',
  'output_example',
  'output_schema',
  'path_parameters',
  'sell_check',
  'upstream',
])
const FREE_ROUTE_FIELDS = new Set(['route', 'upstream', 'rate_per_minute', 'path_parameters'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// ---- route templates (#5129) ---------------------------------------------

/**
 * One segment of a route path: a literal, or a `{name}` parameter. A parameter
 * is a whole segment, so there is no way to write a literal brace.
 */
export type RouteSegment = { literal: string } | { param: string }

/** A route with at least one parameter, as the products file wrote it. */
export interface TemplateRoute {
  method: HttpMethod
  /** `METHOD /path`, the products-file spelling, template included. */
  route: string
  segments: readonly RouteSegment[]
  /** The parameter names, in order. */
  paramNames: readonly string[]
  products: Product[]
}

/**
 * One route the proxy serves, indexed for matching (#5129, #5130): a paid route
 * carries its products, a free route carries its `FreeRoute`. A route is one or
 * the other, never both — startup refuses a route that is both.
 */
export interface IndexedRoute {
  method: HttpMethod
  /** `METHOD /path`, the products-file spelling, template included. */
  route: string
  segments: readonly RouteSegment[]
  paramNames: readonly string[]
  /** The products that sell this route; empty for a free route. */
  products: readonly Product[]
  /** #5130: the free route, when this route is free. */
  free?: FreeRoute
  /** #5155: what each parameter's value may be; empty when the route declares nothing. */
  pathParameters: PathParameterDeclarations
  /** #5155: the compiled matcher for each declared pattern, by parameter name. */
  pathParameterMatchers: ReadonlyMap<string, CompiledPathPattern>
}

/** The products file, indexed for matching. */
export interface RouteIndex {
  /** Routes by the literal `METHOD /path` spelling: routes with no parameter. */
  literal: ReadonlyMap<string, IndexedRoute>
  /** Routes by the literal path, whatever their method: the 405 and `OPTIONS` answer. */
  literalByPath: ReadonlyMap<string, readonly IndexedRoute[]>
  /** Routes with parameters, in file order. */
  templates: readonly IndexedRoute[]
}

/** A route that matched a concrete path: its products or its free route, and the raw parameter values. */
export interface RouteMatch {
  method: HttpMethod
  /** The products that sell this route; empty for a free route (#5130). */
  products: readonly Product[]
  /** #5130: the free route that matched, when the route is free. */
  free?: FreeRoute
  /** The raw, still percent-encoded value of each parameter, by name. */
  params: Readonly<Record<string, string>>
}

/** Why a parameter value is refused before any challenge. */
export interface RefusedParameter {
  param: string
  value: string
  reason: 'encoded_separator' | 'undecodable' | 'unfilled' | 'not_allowed' | 'pattern_mismatch'
  /** #5155: the values the route allows, when the reason is `not_allowed`. */
  allowed?: readonly string[]
  /** #5155: the pattern the route requires, when the reason is `pattern_mismatch`. */
  pattern?: string
}

/** A path's segments: `/a/b` is `['a', 'b']`, `/` is `['']`, `/a/` is `['a', '']`. */
export function pathSegments(path: string): string[] {
  return path.split('/').slice(1)
}

const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const BRACED_SEGMENT = /^\{([^}]*)\}$/

/**
 * Read a route path into segments. A parameter is a whole segment written
 * `{name}`, where `name` matches `[A-Za-z_][A-Za-z0-9_]*`; a brace anywhere
 * else is a products-file mistake, because there is no way to write a literal
 * brace.
 */
function readRoutePath(path: string): { segments: RouteSegment[]; paramNames: string[] } | { problem: string } {
  const segments: RouteSegment[] = []
  const paramNames: string[] = []
  for (const segment of pathSegments(path)) {
    if (!segment.includes('{') && !segment.includes('}')) {
      segments.push({ literal: segment })
      continue
    }
    const braced = BRACED_SEGMENT.exec(segment)
    if (!braced) {
      return {
        problem:
          '"route" has a brace outside a whole-segment parameter: a parameter is a whole segment written "{name}", and there is no way to write a literal brace',
      }
    }
    const name = braced[1]!
    if (name === '') {
      return { problem: '"route" has a parameter with an empty name: a parameter is a whole segment written "{name}"' }
    }
    if (!PARAMETER_NAME.test(name)) {
      return {
        problem: `"route" has a parameter name "${name}" that is not a letter, digit or "_", starting with a letter or "_"`,
      }
    }
    if (paramNames.includes(name)) return { problem: `"route" names the parameter "{${name}}" twice` }
    paramNames.push(name)
    segments.push({ param: name })
  }
  return { segments, paramNames }
}

/**
 * The route's identity: `METHOD /path` with every parameter written `{}`, so
 * two routes that differ only in parameter names are one route.
 */
export function routeIdentity(method: string, segments: readonly RouteSegment[]): string {
  return `${method} /${segments.map((segment) => ('param' in segment ? '{}' : segment.literal)).join('/')}`
}

/** The literal text of a segment, or `undefined` when it is a parameter. */
function literalOf(segment: RouteSegment): string | undefined {
  return 'param' in segment ? undefined : segment.literal
}

/** Whether two routes can match the same path: same length, and every segment compatible. */
function routesOverlap(left: readonly RouteSegment[], right: readonly RouteSegment[]): boolean {
  if (left.length !== right.length) return false
  return left.every((segment, index) => {
    const mine = literalOf(segment)
    const theirs = literalOf(right[index]!)
    if (mine === undefined && theirs === undefined) return true
    // A parameter matches one non-empty segment, so an empty literal is no overlap.
    if (mine === undefined) return theirs !== ''
    if (theirs === undefined) return mine !== ''
    return mine === theirs
  })
}

/** The parameter values when the path fits the route in every segment, or `undefined` when it does not. */
function matchSegments(segments: readonly RouteSegment[], path: readonly string[]): Record<string, string> | undefined {
  if (segments.length !== path.length) return undefined
  const params: Record<string, string> = {}
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!
    const value = path[index]!
    if ('param' in segment) {
      // A parameter matches exactly one non-empty segment.
      if (value === '') return undefined
      params[segment.param] = value
    } else if (segment.literal !== value) {
      return undefined
    }
  }
  return params
}

/** Read a `METHOD /path` route string, or the problem with it. */
function readRoute(route: unknown): { method: HttpMethod; path: string; segments: RouteSegment[]; paramNames: string[] } | { problem: string } {
  if (typeof route !== 'string') return { problem: '"route" is required: "METHOD /path"' }
  const match = /^([A-Z]+) (\/\S*)$/.exec(route)
  if (!match || !(HTTP_METHODS as readonly string[]).includes(match[1]!)) {
    return { problem: `"route" must be "METHOD /path" with a method of ${HTTP_METHODS.join(', ')}` }
  }
  if (match[2]!.includes('?') || match[2]!.includes('#')) {
    return { problem: '"route" must be a path with no query or fragment' }
  }
  const method = match[1] as HttpMethod
  const path = match[2]!
  // #5149: a "*" is matched as the literal character, so `GET /v1/*` would
  // load and then answer on the one path `/v1/*`. Refused, naming the route.
  if (path.includes('*')) {
    return {
      problem: `"route" "${route}" has a "*": there is no wildcard, so a route is one exact path and "*" would match only itself; list each path, or use a whole-segment parameter written "{name}"`,
    }
  }
  // #5129: a `{name}` segment is a path parameter; a brace anywhere else is refused.
  const read = readRoutePath(path)
  if ('problem' in read) return { problem: read.problem }
  return { method, path, segments: read.segments, paramNames: read.paramNames }
}

/**
 * #5155: read one route's `path_parameters`, or the problems with it. A
 * declaration names a parameter the route has, and says either the values it
 * allows or a pattern the value must match. A pattern is compiled here, so a
 * pattern the language does not support refuses startup rather than the first
 * request.
 */
function parsePathParameters(
  raw: unknown,
  paramNames: readonly string[],
  problem: (message: string) => void,
): PathParameterDeclarations | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    problem('"path_parameters" must be an object keyed by parameter name')
    return undefined
  }
  const declarations: Record<string, PathParameterRule> = {}
  for (const [name, value] of Object.entries(raw)) {
    const where = `"path_parameters"."${name}"`
    if (!paramNames.includes(name)) {
      const known = paramNames.length === 0 ? 'the route has no parameter' : `the route's parameters are ${paramNames.map((one) => `"${one}"`).join(', ')}`
      problem(`${where} names a parameter the route does not have: ${known}`)
      continue
    }
    if (!isRecord(value)) {
      problem(`${where} must be an object with either "allowed" or "pattern"`)
      continue
    }
    for (const key of Object.keys(value)) {
      if (key !== 'allowed' && key !== 'pattern') problem(`${where} has an unknown field "${key}"`)
    }
    const hasAllowed = value.allowed !== undefined
    const hasPattern = value.pattern !== undefined
    if (hasAllowed === hasPattern) {
      problem(`${where} must have exactly one of "allowed" and "pattern"`)
      continue
    }
    if (hasAllowed) {
      const allowed = value.allowed
      if (!Array.isArray(allowed) || allowed.length === 0) {
        problem(`${where}."allowed" must be a non-empty array of values`)
        continue
      }
      const seen = new Set<string>()
      let ok = true
      for (const entry of allowed) {
        if (typeof entry !== 'string' || entry === '') {
          problem(`${where}."allowed" must hold non-empty text values`)
          ok = false
          break
        }
        if (entry.includes('/')) {
          problem(`${where}."allowed" holds "${entry}", which contains a slash: a path parameter is one segment, so it can never match`)
          ok = false
          break
        }
        if (seen.has(entry)) {
          problem(`${where}."allowed" repeats "${entry}"`)
          ok = false
          break
        }
        seen.add(entry)
      }
      if (ok) declarations[name] = { allowed: [...(allowed as string[])] }
      continue
    }
    const pattern = value.pattern
    if (typeof pattern !== 'string') {
      problem(`${where}."pattern" must be text`)
      continue
    }
    try {
      compilePathPattern(pattern)
    } catch (err) {
      if (!(err instanceof PathPatternError)) throw err
      problem(`${where}."pattern" is not supported: ${err.message}`)
      continue
    }
    declarations[name] = { pattern }
  }
  return declarations
}

/**
 * #5184: read a product's `sell_check`, or the problems with it. The check is a
 * `GET` route on the product's own upstream, and every parameter it names must
 * be one the product's route has: the check is called with the request's path
 * parameters and nothing else, so a parameter the request does not carry could
 * never be filled.
 */
function parseSellCheck(
  raw: unknown,
  paramNames: readonly string[],
  problem: (message: string) => void,
): SellCheck | undefined {
  if (raw === undefined) return undefined
  const read = readRoute(raw)
  if ('problem' in read) {
    problem(read.problem.replaceAll('"route"', '"sell_check"'))
    return undefined
  }
  if (read.method !== 'GET') {
    problem(
      `"sell_check" must be a GET route, not ${read.method}: the proxy sends the check no body, and a check must not have a side effect`,
    )
    return undefined
  }
  for (const name of read.paramNames) {
    if (paramNames.includes(name)) continue
    const known =
      paramNames.length === 0
        ? 'the route has no parameter'
        : `the route's parameters are ${paramNames.map((one) => `"${one}"`).join(', ')}`
    problem(
      `"sell_check" names the parameter "{${name}}", which the product's route does not have: the check is called with the request's path parameters and nothing else, so ${known}`,
    )
    return undefined
  }
  return {
    route: `${read.method} ${read.path}`,
    method: read.method,
    path: read.path,
    segments: read.segments,
    paramNames: read.paramNames,
  }
}

/** #5130: the free routes the file lists, or the problems with them. */
function parseFreeRoutes(raw: unknown, problems: string[]): FreeRoute[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    problems.push('"free_routes" must be an array of routes')
    return []
  }
  const freeRoutes: FreeRoute[] = []
  raw.forEach((entry: unknown, index: number) => {
    const where = isRecord(entry) && typeof entry.route === 'string' ? `free route "${entry.route}"` : `free route #${index + 1}`
    const problem = (message: string): void => {
      problems.push(`${where}: ${message}`)
    }
    if (!isRecord(entry)) return problem('must be an object')
    for (const key of Object.keys(entry)) {
      if (!FREE_ROUTE_FIELDS.has(key)) problem(`unknown field "${key}"`)
    }

    let method: HttpMethod = 'GET'
    let path = '/'
    let paramNames: string[] = []
    const read = readRoute(entry.route)
    if ('problem' in read) problem(read.problem)
    else {
      method = read.method
      path = read.path
      paramNames = read.paramNames
    }

    const upstream = entry.upstream
    if (upstream !== undefined && (typeof upstream !== 'string' || !/^[a-z][a-z0-9_]*$/.test(upstream))) {
      problem('"upstream" must be an upstream name: lower-case letters, digits and "_", starting with a letter')
    }

    let ratePerMinute = DEFAULT_FREE_ROUTE_RATE_PER_MINUTE
    const rate = entry.rate_per_minute
    if (rate !== undefined) {
      if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate < 1 || rate > MAX_FREE_ROUTE_RATE_PER_MINUTE) {
        problem(`"rate_per_minute" must be a whole number from 1 to ${MAX_FREE_ROUTE_RATE_PER_MINUTE}`)
      } else {
        ratePerMinute = rate
      }
    }

    // #5155: a free route's parameter may carry the same declaration as a product's.
    const pathParameters = parsePathParameters(entry.path_parameters, paramNames, problem)

    freeRoutes.push({
      route: `${method} ${path}`,
      method,
      path,
      paramNames,
      ...(pathParameters !== undefined ? { pathParameters } : {}),
      ...(typeof upstream === 'string' ? { upstream } : {}),
      ratePerMinute,
    })
  })
  return freeRoutes
}

/** One route's products and free route, so the route rules below do not re-read the path. */
interface RouteGroup {
  route: string
  method: HttpMethod
  segments: RouteSegment[]
  products: Product[]
  free?: FreeRoute
}

/** How a route group is named in a refusal: `product "x"`, `products "x" and "y"`, or `free route "GET /p"`. */
function describeGroup(group: RouteGroup): string {
  if (group.free !== undefined) return `free route "${group.route}"`
  return group.products.length === 1
    ? `product "${group.products[0]!.id}"`
    : `products ${group.products.map((p) => `"${p.id}"`).join(' and ')}`
}

/** How two overlapping route groups are named in one refusal: `products "x" and "y"`, or `product "x" and free route "GET /p"`. */
function describeOverlap(left: RouteGroup, right: RouteGroup): string {
  const parts: string[] = []
  const products = [...left.products, ...right.products]
  if (products.length > 0) {
    parts.push(`${products.length === 1 ? 'product' : 'products'} ${products.map((p) => `"${p.id}"`).join(' and ')}`)
  }
  for (const group of [left, right]) {
    if (group.free !== undefined) parts.push(`free route "${group.route}"`)
  }
  return parts.join(' and ')
}

/** The path with every parameter written `{}`, whatever the method: two routes on one path share it (#5155). */
function pathIdentity(segments: readonly RouteSegment[]): string {
  return `/${segments.map((segment) => ('param' in segment ? '{}' : segment.literal)).join('/')}`
}

/** The route's segments, re-read from the product's own path (#5155 compares products that spell a parameter differently). */
function segmentsOf(product: Product): RouteSegment[] {
  const read = readRoutePath(product.path)
  return 'segments' in read ? read.segments : [{ literal: product.path }]
}

/**
 * #5155: one route's declarations, keyed by segment position rather than by
 * parameter name, so two routes on one path that spell the parameter
 * differently compare equal.
 */
function declarationKey(segments: readonly RouteSegment[], declarations: PathParameterDeclarations | undefined): string {
  return segments
    .map((segment) => {
      if (!('param' in segment)) return ''
      const rule = declarations?.[segment.param]
      if (rule === undefined) return '-'
      return 'allowed' in rule ? `a:${JSON.stringify(rule.allowed)}` : `p:${rule.pattern}`
    })
    .join('\u0000')
}

/**
 * The whole products file: the products it sells and the free routes it
 * forwards without a payment (#5130). Every problem is collected and thrown as
 * one `ProductsFileError`, so a merchant sees the whole list at once.
 */
export function parseProductsFile(raw: unknown): ProductsFile {
  const problems: string[] = []
  if (!isRecord(raw)) throw new ProductsFileError(['the file must be a JSON object'])
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.has(key)) {
      problems.push(
        key === 'network'
          ? '"network" is not a products-file field: the network is the NETWORK setting of the deployment'
          : `unknown field "${key}"`,
      )
    }
  }
  if (raw.version !== 1) problems.push('"version" must be 1')
  if (!Array.isArray(raw.products) || raw.products.length === 0) {
    problems.push('"products" must be a non-empty array')
    throw new ProductsFileError(problems)
  }

  const products: Product[] = []
  /** Each product's route segments, so the route rules below do not re-read the path. */
  const routes: { product: Product; segments: RouteSegment[] }[] = []
  const ids = new Set<string>()
  raw.products.forEach((entry: unknown, index: number) => {
    const where = isRecord(entry) && typeof entry.id === 'string' ? `product "${entry.id}"` : `product #${index + 1}`
    const problem = (message: string): void => {
      problems.push(`${where}: ${message}`)
    }
    if (!isRecord(entry)) return problem('must be an object')
    for (const key of Object.keys(entry)) {
      if (!PRODUCT_FIELDS.has(key)) problem(key === 'network' ? '"network" is a deployment setting, not a product field' : `unknown field "${key}"`)
    }

    const id = entry.id
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
      problem('"id" must be a lower-case identifier (a-z, 0-9, ".", "_", "-")')
    } else if (ids.has(id)) {
      problem('"id" is used by another product')
    } else {
      ids.add(id)
    }

    const name = entry.name
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) problem('"name" must be non-empty text')

    let method: HttpMethod = 'POST'
    let path = '/'
    let segments: RouteSegment[] = [{ literal: '' }]
    let paramNames: string[] = []
    const read = readRoute(entry.route)
    if ('problem' in read) problem(read.problem)
    else {
      method = read.method
      path = read.path
      segments = read.segments
      paramNames = read.paramNames
    }

    const model = entry.model
    if (model !== undefined && (typeof model !== 'string' || model.trim() === '')) problem('"model" must be non-empty text')

    let price = 0n
    if (typeof entry.price === 'number') {
      problem('"price" must be a decimal string of atomic USDC units, not a JSON number')
    } else if (typeof entry.price !== 'string' || !/^[1-9][0-9]*$/.test(entry.price)) {
      problem('"price" must be a decimal string of atomic USDC units, greater than zero (for example "10000" for $0.01)')
    } else {
      price = BigInt(entry.price)
    }

    const cap = entry.output_token_cap
    if (cap !== undefined && (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 1)) {
      problem('"output_token_cap" must be a positive whole number')
    }

    const description = entry.description
    if (typeof description !== 'string' || description.trim() === '') {
      problem('"description" is required')
    } else {
      const display = typeof name === 'string' && name.trim() !== '' ? name : typeof id === 'string' ? id : ''
      const line = `${display} — ${description}`
      if (FORBIDDEN_TEXT.test(display) || FORBIDDEN_TEXT.test(description)) {
        problem('"name" and "description" must not contain control, line-break or invisible formatting characters')
      }
      if ([...line].length > RECEIPT_LINE_MAX) {
        problem(`the receipt line "<name> — <description>" is ${[...line].length} characters; the limit is ${RECEIPT_LINE_MAX}`)
      }
    }

    // #4990: `output_schema` is served in the discovery document, never
    // enforced, but it must be a JSON object: a string or an array there is a
    // products-file mistake, not a schema.
    if (entry.output_schema !== undefined && !isRecord(entry.output_schema)) {
      problem('"output_schema" must be a JSON object')
    }

    // #5126: the name is checked against the configured upstreams after
    // loading (`assertUpstreamsConfigured`), because the file does not see the environment.
    const upstream = entry.upstream
    if (upstream !== undefined && (typeof upstream !== 'string' || !/^[a-z][a-z0-9_]*$/.test(upstream))) {
      problem('"upstream" must be an upstream name: lower-case letters, digits and "_", starting with a letter')
    }

    // #5155: what each path parameter's value may be.
    const pathParameters = parsePathParameters(entry.path_parameters, paramNames, problem)

    // #5184: the check the proxy calls before it asks for payment.
    const sellCheck = parseSellCheck(entry.sell_check, paramNames, problem)

    const product: Product = {
      id: typeof id === 'string' ? id : '',
      ...(typeof name === 'string' ? { name } : {}),
      method,
      path,
      route: `${method} ${path}`,
      ...(typeof model === 'string' ? { model } : {}),
      price,
      ...(typeof cap === 'number' ? { outputTokenCap: cap } : {}),
      description: typeof description === 'string' ? description : '',
      ...(entry.input_example !== undefined ? { inputExample: entry.input_example } : {}),
      ...(entry.input_schema !== undefined ? { inputSchema: entry.input_schema } : {}),
      ...(entry.output_example !== undefined ? { outputExample: entry.output_example } : {}),
      ...(entry.output_schema !== undefined ? { outputSchema: entry.output_schema } : {}),
      ...(pathParameters !== undefined ? { pathParameters } : {}),
      ...(sellCheck !== undefined ? { sellCheck } : {}),
      ...(typeof upstream === 'string' ? { upstream } : {}),
    }

    // #4988: the schema is compiled here, so a schema the proxy cannot enforce fails startup.
    if (entry.input_schema !== undefined) {
      if (BODYLESS_METHODS.has(method)) {
        problem(`"input_schema" is for a request body, and a ${method} request has none: remove it or sell the route with a method that carries a body`)
      } else {
        try {
          const validate = inputValidatorFor(product)!
          const failed = entry.input_example !== undefined ? validate(entry.input_example) : []
          if (failed.length > 0) {
            problem(`"input_example" does not pass "input_schema": ${failed.map((e) => `${e.path || '(the body)'} fails "${e.rule}"`).join(', ')}`)
          }
        } catch (err) {
          if (!(err instanceof InputSchemaCompileError)) throw err
          problem(err.message)
        }
      }
    }
    products.push(product)
    routes.push({ product, segments })
  })

  const freeRoutes = parseFreeRoutes(raw.free_routes, problems)

  // #5129, #5130: products and free routes are matched as one set. Two routes
  // that differ only in parameter names are one route, so they share a group.
  const groups = new Map<string, RouteGroup>()
  const groupFor = (method: HttpMethod, segments: RouteSegment[], route: string): RouteGroup => {
    const key = routeIdentity(method, segments)
    let group = groups.get(key)
    if (!group) {
      group = { route, method, segments, products: [] }
      groups.set(key, group)
    }
    return group
  }
  for (const { product, segments } of routes) groupFor(product.method, segments, product.route).products.push(product)
  for (const free of freeRoutes) {
    const read = readRoutePath(free.path)
    const segments = 'segments' in read ? read.segments : [{ literal: free.path }]
    const group = groupFor(free.method, segments, free.route)
    if (group.free !== undefined) {
      problems.push(`route "${free.route}" is listed as a free route twice`)
    } else {
      group.free = free
    }
  }

  // #5184: a check route that a sold or free route can match would be answered
  // by the proxy as that route, so the check could never be called. "Also" is
  // judged by the proxy's own route matching, parameters included, not by
  // comparing the two strings: a check route a sold or free template can match
  // is refused.
  for (const { product, segments } of routes) {
    const check = product.sellCheck
    if (check === undefined) continue
    for (const group of groups.values()) {
      if (group.method !== check.method || !routesOverlap(check.segments, group.segments)) continue
      problems.push(
        `product "${product.id}": "sell_check" route "${check.route}" is also a route the proxy serves (${describeGroup(group)}): a check route must not be a sold or free route, because the proxy would answer it instead of calling it`,
      )
      break
    }
  }

  for (const group of groups.values()) {
    // #5130: a route is either sold or free, never both. The refusal names both
    // spellings, because two routes that differ only in parameter names are one
    // route and the merchant wrote both.
    if (group.free !== undefined && group.products.length > 0) {
      const soldRoutes = [...new Set(group.products.map((product) => product.route))]
      const sold = soldRoutes.length === 1 ? `route "${soldRoutes[0]}"` : `routes ${soldRoutes.map((route) => `"${route}"`).join(', ')}`
      problems.push(
        `free route "${group.free.route}" and ${describeGroup({ ...group, free: undefined })} (${sold}) are the same route: a route is either sold or free`,
      )
    }
    // Two products may share a route only when each pins a different model.
    if (group.products.length < 2) continue
    const models = group.products.map((p) => p.model)
    if (models.some((m) => m === undefined)) {
      problems.push(`route "${group.route}" is shared by ${group.products.map((p) => `"${p.id}"`).join(', ')}: products on one route must each name a "model"`)
    } else if (new Set(models).size !== models.length) {
      problems.push(`route "${group.route}" has two products with the same model: the price would be ambiguous`)
    }
  }

  // #5129, #5130: two different routes with parameters that can match the same
  // path with the same method would answer one request two ways. A literal
  // route is not compared: it wins over a template whichever of the two is free.
  const templates = [...groups.values()].filter((group) => group.segments.some((segment) => 'param' in segment))
  for (let left = 0; left < templates.length; left++) {
    for (let right = left + 1; right < templates.length; right++) {
      const a = templates[left]!
      const b = templates[right]!
      if (a.method !== b.method || !routesOverlap(a.segments, b.segments)) continue
      problems.push(
        `routes "${a.route}" and "${b.route}" can match the same path with ${a.method}: one request would match two routes (${describeOverlap(a, b)})`,
      )
    }
  }

  // #5155: two products on one route (they differ by `model`) must carry the
  // same declaration, because the route has one answer for a refused value.
  const groupDeclarations = new Map<RouteGroup, PathParameterDeclarations | undefined>()
  for (const group of groups.values()) {
    if (group.products.length < 2) {
      groupDeclarations.set(group, group.products[0]?.pathParameters ?? group.free?.pathParameters)
      continue
    }
    const first = group.products[0]!.pathParameters
    const key = declarationKey(segmentsOf(group.products[0]!), first)
    if (group.products.slice(1).every((product) => declarationKey(segmentsOf(product), product.pathParameters) === key)) {
      groupDeclarations.set(group, first)
      continue
    }
    problems.push(
      `route "${group.route}" is shared by ${group.products.map((p) => `"${p.id}"`).join(', ')}: their "path_parameters" must be the same, because the route has one answer for a refused value`,
    )
    groupDeclarations.set(group, undefined)
  }

  // #5155: every route on one path must carry the same declaration, because a
  // refused parameter is answered before the method is looked at, `OPTIONS`
  // included. The comparison is by segment position, so two routes that spell
  // the parameter differently still compare.
  const byPath = new Map<string, RouteGroup[]>()
  for (const group of groups.values()) {
    const key = pathIdentity(group.segments)
    byPath.set(key, [...(byPath.get(key) ?? []), group])
  }
  for (const onPath of byPath.values()) {
    if (onPath.length < 2) continue
    const first = onPath[0]!
    const firstKey = declarationKey(first.segments, groupDeclarations.get(first))
    for (const other of onPath.slice(1)) {
      if (declarationKey(other.segments, groupDeclarations.get(other)) === firstKey) continue
      problems.push(
        `routes "${first.route}" and "${other.route}" are on one path: their "path_parameters" must be the same, because a refused parameter is answered before the method is looked at`,
      )
    }
  }

  if (problems.length > 0) throw new ProductsFileError(problems)
  return { products, freeRoutes }
}

/** The products only, for a caller that does not serve free routes. */
export function parseProducts(raw: unknown): Product[] {
  return parseProductsFile(raw).products
}

/**
 * #5153: why `PRODUCTS_FILE` could not be read, naming the path that was tried
 * and which of missing, not a file or unreadable it was. Only the error's code
 * is read; its message is never printed.
 */
export function productsFileReadProblem(path: string, err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  if (code === 'ENOENT') return `PRODUCTS_FILE: no file at ${path}; check the path, and that the file is mounted into the container`
  if (code === 'EISDIR') return `PRODUCTS_FILE: ${path} is a directory, not a file`
  if (code === 'EACCES' || code === 'EPERM') return `PRODUCTS_FILE: the file at ${path} is not readable by this user`
  const name = err instanceof Error && err.name ? err.name : 'UnknownError'
  return `PRODUCTS_FILE: the file at ${path} could not be read (${typeof code === 'string' ? code : name})`
}

/** The whole products file, read from disk (#5130). */
export function readProductsFile(path: string): ProductsFile {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    throw new ProductsFileError([productsFileReadProblem(path, err)])
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ProductsFileError(['the file is not valid JSON'])
  }
  return parseProductsFile(raw)
}

/** The products only, read from disk. */
export function loadProductsFile(path: string): Product[] {
  return readProductsFile(path).products
}

/**
 * #5126, #5130: refuse a product or a free route that names an upstream the
 * deployment does not configure, naming it and the upstream. `configured` is
 * the names in `config.upstreams`. A route that names none uses `default`,
 * which exists when `UPSTREAMS` is unset or `UPSTREAM_BASE_URL` is set.
 */
export function assertUpstreamsConfigured(
  products: readonly Product[],
  configured: Iterable<string>,
  freeRoutes: readonly FreeRoute[] = [],
): void {
  const known = new Set(configured)
  const problems: string[] = []
  const missing = (name: string, what: string): string =>
    name === 'default'
      ? `${what}: it names no upstream, so it uses the default upstream, which is not configured: set UPSTREAM_BASE_URL and UPSTREAM_API_KEY (or UPSTREAM_AUTH=none), or give it an "upstream"`
      : `${what}: upstream "${name}" is not configured: add it to UPSTREAMS and set UPSTREAM_${name.toUpperCase()}_BASE_URL`
  for (const product of products) {
    const name = product.upstream ?? 'default'
    if (!known.has(name)) problems.push(missing(name, `product "${product.id}"`))
  }
  for (const free of freeRoutes) {
    const name = free.upstream ?? 'default'
    if (!known.has(name)) problems.push(missing(name, `free route "${free.route}"`))
  }
  if (problems.length > 0) throw new ProductsFileError(problems)
}

/**
 * #5130: a free route whose upstream carries the merchant's key may not have a
 * path parameter. Otherwise anyone could walk through ids in the path with the
 * merchant's key and pay nothing. Ids in the query string or the body are not
 * covered (the README says so). A free route on an upstream whose auth is
 * `none` may carry parameters, with #5129's rules for refused values.
 */
export function assertFreeRoutesConfigured(
  freeRoutes: readonly FreeRoute[],
  upstreams: Readonly<Record<string, { auth: 'key' | 'none' }>>,
): void {
  const problems: string[] = []
  for (const free of freeRoutes) {
    const name = free.upstream ?? 'default'
    const upstream = Object.hasOwn(upstreams, name) ? upstreams[name] : undefined
    // An unknown upstream is `assertUpstreamsConfigured`'s problem, reported there.
    if (upstream === undefined || upstream.auth === 'none') continue
    if (free.paramNames.length === 0) continue
    problems.push(
      `free route "${free.route}" has a path parameter and its upstream "${name}" carries the merchant's key: a free route on a keyed upstream may not have a path parameter, because anyone could walk through ids in the path with the merchant's key and pay nothing`,
    )
  }
  if (problems.length > 0) throw new ProductsFileError(problems)
}

/**
 * What the proxy answers itself, before any route is matched (#5149): the
 * health check and the discovery document. Both sit outside `BASE_PATH`. The
 * handler answers them for `GET` (and `HEAD` on the discovery path, which is
 * not a method a route can have); any other method there reaches the routes.
 */
export const RESERVED_PATHS: ReadonlyArray<{ method: HttpMethod; path: string; what: string }> = [
  { method: 'GET', path: '/healthz', what: 'its health check' },
  { method: 'GET', path: DISCOVERY_PATH, what: 'the discovery document' },
]

/**
 * The paths a route is served at: `BASE_PATH` + the route's path. The route
 * `/` under a `BASE_PATH` is also served at the bare `BASE_PATH`, because the
 * handler reads an empty remainder as `/`.
 */
function servedPaths(routePath: string, basePath: string): string[] {
  const served = [`${basePath}${routePath}`]
  if (basePath !== '' && routePath === '/') served.push(basePath)
  return served
}

/**
 * #5149: refuse a product or a free route that is served at one of the proxy's
 * own paths with the method the proxy answers there, naming the route and the
 * path. The handler answers those before it matches a route, so such a route
 * would load and not be served there. A route there with another method is
 * reached, and is not refused. Under a bare `BASE_PATH` the route `/` is also
 * served at `BASE_PATH/`, which the handler does reach; it is refused all the
 * same, because a `GET` request for the bare `BASE_PATH` gets the proxy's own
 * answer and not the route.
 * The comparison is on the SERVED path, which needs `BASE_PATH` as well as the
 * file: `BASE_PATH=/.well-known` with the route `/x402` collides, and the file
 * alone cannot show it. A route with a parameter is not refused: it serves
 * every other value of that segment.
 */
export function assertRoutesNotReserved(
  products: readonly Product[],
  freeRoutes: readonly FreeRoute[],
  basePath: string,
  listingProofPath?: string,
): void {
  const problems: string[] = []
  // #5263: the domain-proof file's path is a setting, so it joins the constant ones here.
  const reservedPaths =
    listingProofPath === undefined
      ? RESERVED_PATHS
      : [...RESERVED_PATHS, { method: 'GET' as const, path: listingProofPath, what: "Haven's domain-proof file" }]
  const check = (what: string, route: string, method: HttpMethod, routePath: string): void => {
    for (const served of servedPaths(routePath, basePath)) {
      const reserved = reservedPaths.find((entry) => entry.method === method && entry.path === served)
      if (reserved === undefined) continue
      const under =
        basePath === '' ? '' : served === basePath ? ` (the bare BASE_PATH "${basePath}")` : ` (BASE_PATH "${basePath}" + the route's path)`
      problems.push(
        `${what}: route "${route}" is served at ${served}${under}, a path the proxy answers itself (${reserved.what}): a ${method} request for ${served} would never reach this route; use another path`,
      )
      return
    }
  }
  for (const product of products) check(`product "${product.id}"`, product.route, product.method, product.path)
  for (const free of freeRoutes) check(`free route "${free.route}"`, free.route, free.method, free.path)
  if (problems.length > 0) throw new ProductsFileError(problems)
}

/**
 * The products file, indexed for matching (#5129, #5130). A route with no
 * parameter is looked up by its literal `METHOD /path`; a route with parameters
 * is matched segment by segment, and a literal route wins over a template for
 * one method. Products and free routes are one set: startup refuses a route
 * that is both, and two templates that can match the same path with one method.
 */
export function indexProducts(products: readonly Product[], freeRoutes: readonly FreeRoute[] = []): RouteIndex {
  const groups = new Map<string, RouteGroup>()
  const groupFor = (method: HttpMethod, segments: RouteSegment[], route: string): RouteGroup => {
    const key = routeIdentity(method, segments)
    let group = groups.get(key)
    if (!group) {
      group = { route, method, segments, products: [] }
      groups.set(key, group)
    }
    return group
  }
  for (const product of products) {
    const read = readRoutePath(product.path)
    // A product that reached here came through `parseProductsFile`, so its path is valid.
    const segments = 'segments' in read ? read.segments : [{ literal: product.path }]
    groupFor(product.method, segments, product.route).products.push(product)
  }
  for (const free of freeRoutes) {
    const read = readRoutePath(free.path)
    const segments = 'segments' in read ? read.segments : [{ literal: free.path }]
    groupFor(free.method, segments, free.route).free = free
  }

  const literal = new Map<string, IndexedRoute>()
  const literalByPath = new Map<string, IndexedRoute[]>()
  const templates = new Map<string, IndexedRoute>()
  for (const group of groups.values()) {
    // #5155: the route's declaration is the products' shared one (startup
    // refuses products on one route whose declarations differ) or the free
    // route's. Patterns are compiled once here, not per request.
    const pathParameters = group.products[0]?.pathParameters ?? group.free?.pathParameters ?? {}
    const pathParameterMatchers = new Map<string, CompiledPathPattern>()
    for (const [name, rule] of Object.entries(pathParameters)) {
      if (!('pattern' in rule)) continue
      try {
        pathParameterMatchers.set(name, compilePathPattern(rule.pattern))
      } catch (err) {
        if (!(err instanceof PathPatternError)) throw err
        throw new ProductsFileError([`route "${group.route}": "path_parameters"."${name}"."pattern" is not supported: ${err.message}`])
      }
    }
    const entry: IndexedRoute = {
      method: group.method,
      route: group.route,
      segments: group.segments,
      paramNames: group.segments.flatMap((segment) => ('param' in segment ? [segment.param] : [])),
      products: group.products,
      ...(group.free !== undefined ? { free: group.free } : {}),
      pathParameters,
      pathParameterMatchers,
    }
    if (entry.paramNames.length === 0) {
      literal.set(entry.route, entry)
      literalByPath.set(entry.route.slice(entry.method.length + 1), [...(literalByPath.get(entry.route.slice(entry.method.length + 1)) ?? []), entry])
      continue
    }
    templates.set(routeIdentity(entry.method, entry.segments), entry)
  }
  return { literal, literalByPath, templates: [...templates.values()] }
}

/** The route that serves this method and path: a literal route first, then the one template that fits (#5129). */
export function matchRoute(index: RouteIndex, method: string, subPath: string): RouteMatch | undefined {
  const literal = index.literal.get(`${method} ${subPath}`)
  if (literal) return matchOf(literal, {})
  const path = pathSegments(subPath)
  for (const template of index.templates) {
    if (template.method !== method) continue
    const params = matchSegments(template.segments, path)
    if (params) return matchOf(template, params)
  }
  return undefined
}

function matchOf(entry: IndexedRoute, params: Readonly<Record<string, string>>): RouteMatch {
  return {
    method: entry.method,
    products: entry.products,
    ...(entry.free !== undefined ? { free: entry.free } : {}),
    params,
  }
}

/** Every route that matches the path, whatever its method: the 405 and `OPTIONS` answer (#5129, #5130). */
export function matchRoutesOnPath(index: RouteIndex, subPath: string): RouteMatch[] {
  const matches: RouteMatch[] = []
  const literal = index.literalByPath.get(subPath)
  if (literal) for (const entry of literal) matches.push(matchOf(entry, {}))
  const path = pathSegments(subPath)
  for (const template of index.templates) {
    const params = matchSegments(template.segments, path)
    if (params) matches.push(matchOf(template, params))
  }
  return matches
}

/**
 * #5129, #5155: the parameter value the proxy refuses, when no literal route
 * matches the path and a template fits it in every other segment. Answered
 * before the method is looked at, so it is the same for every method, `OPTIONS`
 * included.
 *
 * The refused values are a list, not a promise about the upstream: an upstream
 * that decodes a path twice or strips `;` parameters can still be steered by a
 * value the proxy accepts.
 *
 * #5155: a route may declare what a parameter's value may be — a list of
 * allowed values or a pattern. The declaration is checked against the decoded
 * value, which is what the upstream receives, after the three checks above.
 */
export function refusedParameter(index: RouteIndex, subPath: string): RefusedParameter | undefined {
  if (index.literalByPath.has(subPath)) return undefined
  const path = pathSegments(subPath)
  for (const template of index.templates) {
    const params = matchSegments(template.segments, path)
    if (!params) continue
    for (const name of template.paramNames) {
      const value = params[name]!
      // `new URL` leaves `%2F` and `%5C` in a segment as they are, so an upstream
      // that decodes them would serve another path.
      if (/%2f|%5c/i.test(value)) return { param: name, value, reason: 'encoded_separator' }
      let decoded: string
      try {
        decoded = decodeURIComponent(value)
      } catch {
        return { param: name, value, reason: 'undecodable' }
      }
      // The template sent unfilled: the caller used the route as the discovery document lists it.
      if (decoded === `{${name}}`) return { param: name, value, reason: 'unfilled' }
      // #5155: the merchant's declaration, checked on the decoded value.
      const rule = template.pathParameters[name]
      if (rule === undefined) continue
      if ('allowed' in rule) {
        if (!rule.allowed.includes(decoded)) return { param: name, value, reason: 'not_allowed', allowed: rule.allowed }
        continue
      }
      const matcher = template.pathParameterMatchers.get(name)
      if (matcher !== undefined && !matcher.test(decoded)) {
        return { param: name, value, reason: 'pattern_mismatch', pattern: rule.pattern }
      }
    }
  }
  return undefined
}
