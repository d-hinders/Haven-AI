/**
 * The products file (docs/architecture/12-merchant-kit.md §3): JSON, validated
 * at start; any problem refuses startup and names the product. The price is an
 * atomic USDC integer string, never a number, and the network is a deployment
 * setting, never a field of the file.
 */
import { readFileSync } from 'node:fs'
import { InputSchemaCompileError, inputValidatorFor } from './input-schema.js'

/** The receipt reader accepts at most this many characters in a line and refuses these characters. */
export const RECEIPT_LINE_MAX = 300
// eslint-disable-next-line no-control-regex
const FORBIDDEN_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]
/** Methods whose requests carry no body, so a product on one cannot carry an `input_schema` (#4988). */
const BODYLESS_METHODS: ReadonlySet<HttpMethod> = new Set(['GET', 'DELETE'])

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
   * The upstream this product is forwarded to, by the name `UPSTREAMS` gave it
   * (#5126). Absent: the `default` upstream, the unprefixed `UPSTREAM_*`
   * settings. Never served in the discovery document: it is the merchant's
   * private wiring.
   */
  upstream?: string
}

export class ProductsFileError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The products file is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    this.name = 'ProductsFileError'
  }
}

const TOP_LEVEL_FIELDS = new Set(['version', 'products'])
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
  'upstream',
])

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

/** The products file, indexed for matching. */
export interface RouteIndex {
  /** Products by the literal `METHOD /path` spelling: routes with no parameter. */
  literal: ReadonlyMap<string, readonly Product[]>
  /** Products by the literal path, whatever their method: the 405 and `OPTIONS` answer. */
  literalByPath: ReadonlyMap<string, readonly Product[]>
  /** Routes with parameters, in file order. */
  templates: readonly TemplateRoute[]
}

/** A route that matched a concrete path: its products and the raw parameter values. */
export interface RouteMatch {
  products: readonly Product[]
  /** The raw, still percent-encoded value of each parameter, by name. */
  params: Readonly<Record<string, string>>
}

/** Why a parameter value is refused before any challenge. */
export interface RefusedParameter {
  param: string
  value: string
  reason: 'encoded_separator' | 'undecodable' | 'unfilled'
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

export function parseProducts(raw: unknown): Product[] {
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
    if (typeof entry.route !== 'string') {
      problem('"route" is required: "METHOD /path"')
    } else {
      const match = /^([A-Z]+) (\/\S*)$/.exec(entry.route)
      if (!match || !(HTTP_METHODS as readonly string[]).includes(match[1]!)) {
        problem(`"route" must be "METHOD /path" with a method of ${HTTP_METHODS.join(', ')}`)
      } else if (match[2]!.includes('?') || match[2]!.includes('#')) {
        problem('"route" must be a path with no query or fragment')
      } else {
        method = match[1] as HttpMethod
        path = match[2]!
        // #5129: a `{name}` segment is a path parameter; a brace anywhere else is refused.
        const read = readRoutePath(path)
        if ('problem' in read) {
          problem(read.problem)
        } else {
          segments = read.segments
          paramNames = read.paramNames
        }
      }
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

  // Two products may share a route only when each pins a different model.
  // #5129: two routes that differ only in parameter names are one route.
  const byRoute = new Map<string, { route: string; method: HttpMethod; segments: RouteSegment[]; products: Product[] }>()
  for (const { product, segments } of routes) {
    const key = routeIdentity(product.method, segments)
    const group = byRoute.get(key)
    if (group) group.products.push(product)
    else byRoute.set(key, { route: product.route, method: product.method, segments, products: [product] })
  }
  for (const { route, products: sharing } of byRoute.values()) {
    if (sharing.length < 2) continue
    const models = sharing.map((p) => p.model)
    if (models.some((m) => m === undefined)) {
      problems.push(`route "${route}" is shared by ${sharing.map((p) => `"${p.id}"`).join(', ')}: products on one route must each name a "model"`)
    } else if (new Set(models).size !== models.length) {
      problems.push(`route "${route}" has two products with the same model: the price would be ambiguous`)
    }
  }

  // #5129: two different routes with parameters that can match the same path
  // with the same method would quote two prices for one request.
  const templates = [...byRoute.values()].filter((group) => group.segments.some((segment) => 'param' in segment))
  for (let left = 0; left < templates.length; left++) {
    for (let right = left + 1; right < templates.length; right++) {
      const a = templates[left]!
      const b = templates[right]!
      if (a.method !== b.method || !routesOverlap(a.segments, b.segments)) continue
      problems.push(
        `routes "${a.route}" and "${b.route}" can match the same path with ${a.method}: the price would be ambiguous (products ${a.products.map((p) => `"${p.id}"`).join(', ')} and ${b.products.map((p) => `"${p.id}"`).join(', ')})`,
      )
    }
  }

  if (problems.length > 0) throw new ProductsFileError(problems)
  return products
}

export function loadProductsFile(path: string): Product[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new ProductsFileError([`the file at PRODUCTS_FILE could not be read`])
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ProductsFileError(['the file is not valid JSON'])
  }
  return parseProducts(raw)
}

/**
 * #5126: refuse a product that names an upstream the deployment does not
 * configure, naming the product and the upstream. `configured` is the names in
 * `config.upstreams`. A product that names none uses `default`, which
 * exists when `UPSTREAMS` is unset or `UPSTREAM_BASE_URL` is set.
 */
export function assertUpstreamsConfigured(products: readonly Product[], configured: Iterable<string>): void {
  const known = new Set(configured)
  const problems: string[] = []
  for (const product of products) {
    const name = product.upstream ?? 'default'
    if (known.has(name)) continue
    problems.push(
      name === 'default'
        ? `product "${product.id}": it names no upstream, so it uses the default upstream, which is not configured: set UPSTREAM_BASE_URL and UPSTREAM_API_KEY (or UPSTREAM_AUTH=none), or give the product an "upstream"`
        : `product "${product.id}": upstream "${name}" is not configured: add it to UPSTREAMS and set UPSTREAM_${name.toUpperCase()}_BASE_URL`,
    )
  }
  if (problems.length > 0) throw new ProductsFileError(problems)
}

/**
 * The products file, indexed for matching (#5129). A route with no parameter is
 * looked up by its literal `METHOD /path`; a route with parameters is matched
 * segment by segment, and a literal route wins over a template for one method.
 */
export function indexProducts(products: readonly Product[]): RouteIndex {
  const literal = new Map<string, Product[]>()
  const literalByPath = new Map<string, Product[]>()
  const templates = new Map<string, TemplateRoute>()
  for (const product of products) {
    const read = readRoutePath(product.path)
    // A product that reached here came through `parseProducts`, so its path is valid.
    const segments = 'segments' in read ? read.segments : [{ literal: product.path }]
    const paramNames = 'paramNames' in read ? read.paramNames : []
    if (paramNames.length === 0) {
      literal.set(product.route, [...(literal.get(product.route) ?? []), product])
      literalByPath.set(product.path, [...(literalByPath.get(product.path) ?? []), product])
      continue
    }
    const key = routeIdentity(product.method, segments)
    const template = templates.get(key)
    if (template) template.products.push(product)
    else templates.set(key, { method: product.method, route: product.route, segments, paramNames, products: [product] })
  }
  return { literal, literalByPath, templates: [...templates.values()] }
}

/**
 * The route that sells this method and path: a literal route first, then the
 * one template that fits (#5129). Startup refuses two templates that can match
 * the same path with one method, so at most one template fits.
 */
export function matchRoute(index: RouteIndex, method: string, subPath: string): RouteMatch | undefined {
  const literal = index.literal.get(`${method} ${subPath}`)
  if (literal) return { products: literal, params: {} }
  const path = pathSegments(subPath)
  for (const template of index.templates) {
    if (template.method !== method) continue
    const params = matchSegments(template.segments, path)
    if (params) return { products: template.products, params }
  }
  return undefined
}

/** Every route that matches the path, whatever its method: the 405 and `OPTIONS` answer (#5129). */
export function matchRoutesOnPath(index: RouteIndex, subPath: string): RouteMatch[] {
  const matches: RouteMatch[] = []
  const literal = index.literalByPath.get(subPath)
  if (literal) matches.push({ products: literal, params: {} })
  const path = pathSegments(subPath)
  for (const template of index.templates) {
    const params = matchSegments(template.segments, path)
    if (params) matches.push({ products: template.products, params })
  }
  return matches
}

/**
 * #5129: the parameter value the proxy refuses, when no literal route matches
 * the path and a template fits it in every other segment. Answered before the
 * method is looked at, so it is the same for every method, `OPTIONS` included.
 *
 * The refused values are a list, not a promise about the upstream: an upstream
 * that decodes a path twice or strips `;` parameters can still be steered by a
 * value the proxy accepts.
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
    }
  }
  return undefined
}
