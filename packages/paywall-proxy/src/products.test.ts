import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ProductsFileError,
  RECEIPT_LINE_MAX,
  assertRoutesNotReserved,
  loadProductsFile,
  parseProducts,
  parseProductsFile,
  readProductsFile,
} from './products.js'

const product = {
  id: 'opper-gpt-6-sol-1k',
  name: 'Opper GPT-6 Sol, 1,000 output tokens',
  route: 'POST /v3/compat/chat/completions',
  model: 'openai/gpt-6-sol',
  price: '10000',
  output_token_cap: 1000,
  description: 'One chat completion on openai/gpt-6-sol, up to 1,000 output tokens.',
}
const file = (products: unknown[], extra: Record<string, unknown> = {}) => ({ version: 1, products, ...extra })

function problems(raw: unknown): string[] {
  try {
    parseProducts(raw)
  } catch (err) {
    if (err instanceof ProductsFileError) return [...err.problems]
    throw err
  }
  return []
}

/** The problems with a whole products file, free routes included. */
function fileProblems(raw: unknown): string[] {
  try {
    parseProductsFile(raw)
  } catch (err) {
    if (err instanceof ProductsFileError) return [...err.problems]
    throw err
  }
  return []
}

describe('products file (design 12 section 3)', () => {
  it('accepts the documented shape', () => {
    const [p] = parseProducts(file([product]))
    expect(p).toMatchObject({ id: product.id, method: 'POST', path: '/v3/compat/chat/completions', price: 10000n, outputTokenCap: 1000, model: 'openai/gpt-6-sol' })
  })

  it('keeps the optional directory fields', () => {
    const [p] = parseProducts(file([{ ...product, input_example: { a: 1 }, input_schema: { type: 'object' }, output_example: { b: 2 }, output_schema: { type: 'object' } }]))
    expect(p).toMatchObject({ inputExample: { a: 1 }, inputSchema: { type: 'object' }, outputExample: { b: 2 }, outputSchema: { type: 'object' } })
  })

  it('refuses an output_schema that is not a JSON object, naming the product (#4990)', () => {
    for (const bad of ['{"type":"object"}', ['type', 'object'], null, 3]) {
      expect(problems(file([{ ...product, output_schema: bad }]))).toEqual([
        `product "${product.id}": "output_schema" must be a JSON object`,
      ])
    }
  })

  it('refuses an unknown version, a missing or empty product list and a non-object file', () => {
    expect(problems({ version: 2, products: [product] })).toContain('"version" must be 1')
    expect(problems({ version: 1 })[0]).toContain('"products" must be a non-empty array')
    expect(problems({ version: 1, products: [] })[0]).toContain('"products" must be a non-empty array')
    expect(problems([])).toEqual(['the file must be a JSON object'])
  })

  it('refuses a file or product that names a network: it is a deployment setting', () => {
    expect(problems(file([product], { network: 'eip155:84532' }))[0]).toContain('NETWORK setting')
    expect(problems(file([{ ...product, network: 'eip155:84532' }]))[0]).toContain('deployment setting')
  })

  it('refuses a price that is a number, a float, a dollar string, zero or negative, naming the product', () => {
    expect(problems(file([{ ...product, price: 10000 }]))[0]).toBe(`product "${product.id}": "price" must be a decimal string of atomic USDC units, not a JSON number`)
    for (const price of ['0.01', '$0.01', '0', '-5', '', '1e4', ' 10', '010']) {
      expect(problems(file([{ ...product, price }]))[0], price).toContain('"price" must be a decimal string')
    }
    expect(problems(file([{ ...product, price: undefined }]))[0]).toContain('"price"')
  })

  it('refuses a bad route, id, cap, name and missing description', () => {
    expect(problems(file([{ ...product, route: '/no-method' }]))[0]).toContain('"route" must be "METHOD /path"')
    expect(problems(file([{ ...product, route: 'FETCH /x' }]))[0]).toContain('"route" must be "METHOD /path"')
    expect(problems(file([{ ...product, route: 'GET /x?y=1' }]))[0]).toContain('no query')
    expect(problems(file([{ ...product, id: 'Upper Case' }]))[0]).toContain('"id" must be a lower-case identifier')
    expect(problems(file([{ ...product, output_token_cap: 0 }]))[0]).toContain('"output_token_cap"')
    expect(problems(file([{ ...product, output_token_cap: 1.5 }]))[0]).toContain('"output_token_cap"')
    expect(problems(file([{ ...product, description: '' }]))[0]).toContain('"description" is required')
    expect(problems(file([{ ...product, name: '  ' }]))[0]).toContain('"name"')
    expect(problems(file([{ ...product, typo_field: 1 }]))[0]).toContain('unknown field "typo_field"')
  })

  it('refuses a duplicate id, and two products on one route unless each names a distinct model', () => {
    expect(problems(file([product, { ...product, route: 'GET /other' }]))[0]).toContain('"id" is used by another product')
    expect(problems(file([product, { ...product, id: 'b', model: 'other' }]))).toEqual([])
    expect(problems(file([product, { ...product, id: 'b' }]))[0]).toContain('same model')
    const { model: _m, ...noModel } = product
    expect(problems(file([product, { ...noModel, id: 'b' }]))[0]).toContain('must each name a "model"')
  })

  it(`refuses a receipt line over ${RECEIPT_LINE_MAX} characters or with a forbidden character, naming the product`, () => {
    const long = 'x'.repeat(RECEIPT_LINE_MAX)
    expect(problems(file([{ ...product, description: long }]))[0]).toContain(`product "${product.id}": the receipt line`)
    // exactly at the limit is fine
    const name = 'n'
    const description = 'd'.repeat(RECEIPT_LINE_MAX - `${name} — `.length)
    expect(problems(file([{ ...product, name, description }]))).toEqual([])
    expect(problems(file([{ ...product, description: `${description}d` , name}]))[0]).toContain('receipt line')
    expect(problems(file([{ ...product, description: 'line one\nline two' }]))[0]).toContain('control')
    expect(problems(file([{ ...product, description: 'zero​width' }]))[0]).toContain('control')
  })

  it('the example products file shipped with the package is valid', () => {
    const example = fileURLToPath(new URL('../products.example.json', import.meta.url))
    expect(loadProductsFile(example).map((p) => p.id)).toEqual(['chat-1k', 'lookup'])
  })

  it('loads from a path and refuses a missing file or invalid JSON', () => {
    const dir = mkdtempSync(join(tmpdir(), 'paywall-products-'))
    try {
      const path = join(dir, 'products.json')
      writeFileSync(path, JSON.stringify(file([product])))
      expect(loadProductsFile(path)).toHaveLength(1)
      expect(() => loadProductsFile(join(dir, 'missing.json'))).toThrow(ProductsFileError)
      writeFileSync(path, '{not json')
      expect(() => loadProductsFile(path)).toThrow('not valid JSON')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('path parameters in a route (#5129)', () => {
  const item = { id: 'item', route: 'GET /v1/items/{id}', price: '30000', description: 'One item.' }

  it('accepts a whole-segment parameter and keeps the path and route as written', () => {
    const [p] = parseProducts(file([item]))
    expect(p).toMatchObject({ method: 'GET', path: '/v1/items/{id}', route: 'GET /v1/items/{id}' })
  })

  it('accepts several parameters, and a name of letters, digits and "_" starting with a letter or "_"', () => {
    expect(problems(file([{ ...item, route: 'GET /v1/{_a}/b/{c2}' }]))).toEqual([])
  })

  it('refuses a brace anywhere but a whole-segment parameter, naming the product', () => {
    for (const route of ['GET /v1/items/{id', 'GET /v1/items/id}', 'GET /v1/items/x{id}', 'GET /v1/items/{id}x']) {
      expect(problems(file([{ ...item, route }])), route).toEqual([
        expect.stringContaining(`product "item": "route" has a brace outside a whole-segment parameter`),
      ])
    }
  })

  it('refuses an empty parameter name and a name outside the grammar, naming the product', () => {
    expect(problems(file([{ ...item, route: 'GET /v1/items/{}' }]))).toEqual([
      expect.stringContaining('"route" has a parameter with an empty name'),
    ])
    expect(problems(file([{ ...item, route: 'GET /v1/items/{1id}' }]))).toEqual([
      expect.stringContaining('"route" has a parameter name "1id"'),
    ])
  })

  it('refuses the same parameter name twice in one route, naming the product', () => {
    expect(problems(file([{ ...item, route: 'GET /v1/{id}/b/{id}' }]))).toEqual([
      expect.stringContaining('"route" names the parameter "{id}" twice'),
    ])
  })

  it('treats two routes that differ only in parameter names as one route, with the existing rule and messages', () => {
    const x = { ...item, id: 'a', route: 'POST /a/{x}', model: 'm1' }
    const y = { ...item, id: 'b', route: 'POST /a/{y}', model: 'm2' }
    expect(problems(file([x, y]))).toEqual([])
    expect(problems(file([x, { ...y, model: 'm1' }]))[0]).toContain('has two products with the same model')
    const { model: _m, ...noModel } = y
    expect(problems(file([x, noModel]))[0]).toContain('must each name a "model"')
  })

  it('refuses two different routes with parameters that can match the same path with one method, naming both products', () => {
    const left = { ...item, id: 'left', route: 'GET /a/{x}/b' }
    const right = { ...item, id: 'right', route: 'GET /a/c/{y}' }
    const [problem] = problems(file([left, right]))
    expect(problem).toContain('routes "GET /a/{x}/b" and "GET /a/c/{y}" can match the same path with GET')
    expect(problem).toContain('products "left" and "right"')
  })

  it('allows a literal route beside a template that can match it: the literal route wins', () => {
    expect(problems(file([{ ...item, id: 'latest', route: 'GET /v1/items/latest' }, item]))).toEqual([])
  })

  it('allows two templates that cannot match the same path: a different method, or a different segment count', () => {
    expect(problems(file([{ ...item, id: 'a', route: 'GET /a/{x}' }, { ...item, id: 'b', route: 'POST /a/{y}' }]))).toEqual([])
    expect(problems(file([{ ...item, id: 'a', route: 'GET /a/{x}' }, { ...item, id: 'b', route: 'GET /a/{y}/b' }]))).toEqual([])
  })
})

describe('a path parameter declaration (#5155)', () => {
  const item = { id: 'item', route: 'GET /v1/items/{id}', price: '30000', description: 'One item.' }

  it('accepts a list of allowed values and a pattern, and keeps them on the product', () => {
    const [allowed] = parseProducts(file([{ ...item, path_parameters: { id: { allowed: ['a', 'b'] } } }]))
    expect(allowed!.pathParameters).toEqual({ id: { allowed: ['a', 'b'] } })
    const [pattern] = parseProducts(file([{ ...item, path_parameters: { id: { pattern: '[0-9]{6}-[0-9]{4}' } } }]))
    expect(pattern!.pathParameters).toEqual({ id: { pattern: '[0-9]{6}-[0-9]{4}' } })
  })

  it('leaves a product without a declaration exactly as it was', () => {
    const [p] = parseProducts(file([item]))
    expect(p!.pathParameters).toBeUndefined()
  })

  it('refuses a declaration for a parameter the route does not have, naming the product', () => {
    expect(problems(file([{ ...item, path_parameters: { other: { allowed: ['a'] } } }]))).toEqual([
      expect.stringContaining('product "item": "path_parameters"."other" names a parameter the route does not have'),
    ])
    expect(problems(file([{ ...item, route: 'GET /v1/items', path_parameters: { id: { allowed: ['a'] } } }]))[0]).toContain(
      'the route has no parameter',
    )
  })

  it('refuses an empty list, a repeated value, a non-text value and a value with a slash', () => {
    expect(problems(file([{ ...item, path_parameters: { id: { allowed: [] } } }]))[0]).toContain('must be a non-empty array')
    expect(problems(file([{ ...item, path_parameters: { id: { allowed: ['a', 'a'] } } }]))[0]).toContain('repeats "a"')
    expect(problems(file([{ ...item, path_parameters: { id: { allowed: ['a', 3] } } }]))[0]).toContain('non-empty text values')
    expect(problems(file([{ ...item, path_parameters: { id: { allowed: ['a/b'] } } }]))[0]).toContain('contains a slash')
  })

  it('refuses a declaration with both fields, neither field, or an unknown field', () => {
    expect(problems(file([{ ...item, path_parameters: { id: { allowed: ['a'], pattern: 'a' } } }]))[0]).toContain(
      'exactly one of "allowed" and "pattern"',
    )
    expect(problems(file([{ ...item, path_parameters: { id: {} } }]))[0]).toContain('exactly one of "allowed" and "pattern"')
    expect(problems(file([{ ...item, path_parameters: { id: { allowed: ['a'], typo: 1 } } }]))[0]).toContain('unknown field "typo"')
    expect(problems(file([{ ...item, path_parameters: { id: 'a' } }]))[0]).toContain('must be an object with either')
    expect(problems(file([{ ...item, path_parameters: ['a'] }]))[0]).toContain('must be an object keyed by parameter name')
  })

  it('refuses a pattern the language does not support when the file is loaded, naming the product', () => {
    const [problem] = problems(file([{ ...item, path_parameters: { id: { pattern: '^(a+)+$' } } }]))
    expect(problem).toContain('product "item": "path_parameters"."id"."pattern" is not supported')
    expect(problem).toContain('anchors are not needed')
  })

  it('refuses two products on one route whose declarations differ, naming both', () => {
    const left = { ...item, id: 'a', route: 'POST /a/{x}', model: 'm1', path_parameters: { x: { allowed: ['1'] } } }
    const right = { ...item, id: 'b', route: 'POST /a/{y}', model: 'm2', path_parameters: { y: { allowed: ['2'] } } }
    expect(problems(file([left, right]))[0]).toContain('route "POST /a/{x}" is shared by "a", "b"')
    expect(problems(file([left, right]))[0]).toContain('their "path_parameters" must be the same')
    // The same declaration, spelled with the route's own parameter name, is shared.
    expect(problems(file([left, { ...right, path_parameters: { y: { allowed: ['1'] } } }]))).toEqual([])
  })

  it('refuses two routes on one path whose declarations differ, because a refused parameter is answered before the method', () => {
    const get = { ...item, id: 'get', route: 'GET /v1/items/{id}', path_parameters: { id: { allowed: ['a'] } } }
    const del = { ...item, id: 'del', route: 'DELETE /v1/items/{id}' }
    const [problem] = problems(file([get, del]))
    expect(problem).toContain('routes "GET /v1/items/{id}" and "DELETE /v1/items/{id}" are on one path')
    expect(problem).toContain('answered before the method is looked at')
    // The same declaration on both methods is allowed.
    expect(problems(file([get, { ...del, path_parameters: { id: { allowed: ['a'] } } }]))).toEqual([])
    // Two routes on one path that spell the parameter differently still compare by position.
    expect(problems(file([get, { ...del, route: 'DELETE /v1/items/{item_id}', path_parameters: { item_id: { allowed: ['a'] } } }]))).toEqual([])
  })

  it("a free route's parameter may carry the same declaration", () => {
    const parsed = parseProductsFile(
      file([item], { free_routes: [{ route: 'GET /v1/docs/{page}', path_parameters: { page: { pattern: '[a-z]+' } } }] }),
    )
    expect(parsed.freeRoutes[0]!.pathParameters).toEqual({ page: { pattern: '[a-z]+' } })
    expect(problems(file([item], { free_routes: [{ route: 'GET /v1/docs/{page}', path_parameters: { page: { allowed: [] } } }] }))[0]).toContain(
      'free route "GET /v1/docs/{page}"',
    )
  })
})

describe('the Haven-run Opper demo products file (#4892)', () => {
  const demo = fileURLToPath(new URL('../demo/opper-products.json', import.meta.url))

  it('loads, sells two models on the one upstream route, each with its own cap, and says on every product that it is an internal demo run by Haven', () => {
    const products = loadProductsFile(demo)
    expect(products.map((p) => [p.id, p.model, p.outputTokenCap, p.price])).toEqual([
      ['gpt-5-mini-1k', 'azure/gpt-5-mini', 1000, 10_000n],
      ['ministral-3b-2k', 'aws/ministral-3b', 2000, 5_000n],
    ])
    for (const product of products) {
      expect(product.route).toBe('POST /v3/compat/chat/completions')
      expect(product.description).toMatch(/^Internal technical demo run by Haven on Base Sepolia/)
      expect(product.price > 0n).toBe(true)
    }
  })
})

/**
 * #5149: the load refuses a "*" in a route and a route served at one of the
 * proxy's own paths. These cases replaced the characterization block that
 * pinned the old behaviour (the commit before this one): each of them loaded
 * before, on purpose changed here.
 */
describe('a "*" in a route is refused, naming the route (#5149)', () => {
  const lookup = { id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }
  const refusal = (route: string): string =>
    `"route" "${route}" has a "*": there is no wildcard, so a route is one exact path and "*" would match only itself; list each path, or use a whole-segment parameter written "{name}"`

  it('refuses a product whose path contains "*"', () => {
    expect(problems(file([{ ...lookup, route: 'GET /v1/*' }]))).toEqual([`product "lookup": ${refusal('GET /v1/*')}`])
    expect(problems(file([{ ...lookup, route: 'GET /v1/items/a*b' }]))).toEqual([
      `product "lookup": ${refusal('GET /v1/items/a*b')}`,
    ])
  })

  it('refuses a free route whose path contains "*"', () => {
    expect(fileProblems(file([lookup], { free_routes: [{ route: 'GET /docs/*' }] }))).toEqual([
      `free route "GET /docs/*": ${refusal('GET /docs/*')}`,
    ])
  })

  it('still accepts a route with no "*", parameters included', () => {
    expect(fileProblems(file([{ ...lookup, route: 'GET /v1/items/{id}' }], { free_routes: [{ route: 'GET /docs' }] }))).toEqual([])
  })
})

describe("a route served at one of the proxy's own paths is refused (#5149)", () => {
  const lookup = { id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }

  /** The problems `assertRoutesNotReserved` reports for a file under a BASE_PATH. */
  function reserved(raw: unknown, basePath = ''): string[] {
    const parsed = parseProductsFile(raw)
    try {
      assertRoutesNotReserved(parsed.products, parsed.freeRoutes, basePath)
    } catch (err) {
      if (err instanceof ProductsFileError) return [...err.problems]
      throw err
    }
    return []
  }

  it('the file alone still parses: the refusal needs BASE_PATH, so it is made where both are known', () => {
    expect(fileProblems(file([{ ...lookup, route: 'GET /healthz' }]))).toEqual([])
  })

  it('refuses a product on /healthz and on the discovery path, naming the route and the path', () => {
    expect(reserved(file([{ ...lookup, route: 'GET /healthz' }]))).toEqual([
      'product "lookup": route "GET /healthz" is served at /healthz, a path the proxy answers itself (its health check): a GET request for /healthz would never reach this route; use another path',
    ])
    expect(reserved(file([{ ...lookup, route: 'GET /.well-known/x402' }]))).toEqual([
      'product "lookup": route "GET /.well-known/x402" is served at /.well-known/x402, a path the proxy answers itself (the discovery document): a GET request for /.well-known/x402 would never reach this route; use another path',
    ])
  })

  it('refuses a free route on /healthz', () => {
    expect(reserved(file([lookup], { free_routes: [{ route: 'GET /healthz' }] }))).toEqual([
      'free route "GET /healthz": route "GET /healthz" is served at /healthz, a path the proxy answers itself (its health check): a GET request for /healthz would never reach this route; use another path',
    ])
  })

  it('compares the served path: BASE_PATH=/.well-known with the route /x402 collides', () => {
    expect(reserved(file([{ ...lookup, route: 'GET /x402' }]), '/.well-known')).toEqual([
      'product "lookup": route "GET /x402" is served at /.well-known/x402 (BASE_PATH "/.well-known" + the route\'s path), a path the proxy answers itself (the discovery document): a GET request for /.well-known/x402 would never reach this route; use another path',
    ])
    // The same route with no BASE_PATH is an ordinary path.
    expect(reserved(file([{ ...lookup, route: 'GET /x402' }]))).toEqual([])
  })

  it('BASE_PATH=/healthz with the route / collides, because the bare BASE_PATH serves it', () => {
    expect(reserved(file([{ ...lookup, route: 'GET /' }]), '/healthz')).toEqual([
      'product "lookup": route "GET /" is served at /healthz (the bare BASE_PATH "/healthz"), a path the proxy answers itself (its health check): a GET request for /healthz would never reach this route; use another path',
    ])
  })

  it('refuses only the method the proxy answers there: another method on the path reaches the route', () => {
    expect(reserved(file([{ ...lookup, route: 'POST /healthz' }]))).toEqual([])
    expect(reserved(file([{ ...lookup, route: 'POST /.well-known/x402' }]))).toEqual([])
    expect(reserved(file([{ ...lookup, route: 'DELETE /x402' }]), '/.well-known')).toEqual([])
    expect(reserved(file([lookup], { free_routes: [{ route: 'POST /healthz' }] }))).toEqual([])
  })

  it('does not refuse a route that is only near a reserved path', () => {
    // Under a BASE_PATH, /healthz is served at /api/healthz, which is reachable.
    expect(reserved(file([{ ...lookup, route: 'GET /healthz' }]), '/api')).toEqual([])
    expect(reserved(file([{ ...lookup, route: 'GET /healthz/deep' }]))).toEqual([])
    expect(reserved(file([{ ...lookup, route: 'GET /v1/healthz' }]))).toEqual([])
    // A parameter serves every other value of the segment.
    expect(reserved(file([{ ...lookup, route: 'GET /{page}' }]))).toEqual([])
  })
})

describe('the example products file gives nothing away (#5149)', () => {
  it('lists no free route', () => {
    const example = fileURLToPath(new URL('../products.example.json', import.meta.url))
    expect(readProductsFile(example).freeRoutes).toEqual([])
  })
})

/**
 * #5153: a products file that cannot be read is named — the path that was
 * tried, and which of missing, not a file or unreadable it was. Before #5153 all
 * three were "the file at PRODUCTS_FILE could not be read".
 */
describe('a products file that cannot be read (#5153)', () => {
  function problemsFor(path: string): readonly string[] {
    try {
      readProductsFile(path)
    } catch (err) {
      if (err instanceof ProductsFileError) return err.problems
      throw err
    }
    throw new Error('readProductsFile accepted a file it cannot read')
  }

  it('names the path when there is no file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'products-read-'))
    const path = join(dir, 'missing.json')
    expect(problemsFor(path)).toEqual([
      `PRODUCTS_FILE: no file at ${path}; check the path, and that the file is mounted into the container`,
    ])
    rmSync(dir, { recursive: true, force: true })
  })

  it('says the path is a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'products-read-'))
    expect(problemsFor(dir)).toEqual([`PRODUCTS_FILE: ${dir} is a directory, not a file`])
    rmSync(dir, { recursive: true, force: true })
  })

  it.skipIf(process.getuid?.() === 0)('says the file is not readable by this user', () => {
    const dir = mkdtempSync(join(tmpdir(), 'products-read-'))
    const path = join(dir, 'products.json')
    writeFileSync(path, '{}')
    chmodSync(path, 0o000)
    try {
      expect(problemsFor(path)).toEqual([`PRODUCTS_FILE: the file at ${path} is not readable by this user`])
    } finally {
      chmodSync(path, 0o600)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
