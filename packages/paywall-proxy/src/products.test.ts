import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ProductsFileError,
  RECEIPT_LINE_MAX,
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
 * #5149, characterization: what the load accepted before the refusals were
 * added. Pinned first, on unchanged code, so the change that follows is a
 * visible edit to these cases and not a silent one.
 */
describe('what the products file load accepts today (#5149 characterization)', () => {
  const lookup = { id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' }

  it('accepts a "*" in a route', () => {
    expect(problems(file([{ ...lookup, route: 'GET /v1/*' }]))).toEqual([])
    expect(fileProblems(file([lookup], { free_routes: [{ route: 'GET /docs/*' }] }))).toEqual([])
  })

  it("accepts a product or a free route on the proxy's own paths", () => {
    for (const route of ['GET /healthz', 'GET /.well-known/x402']) {
      expect(fileProblems(file([{ ...lookup, route }]))).toEqual([])
      expect(fileProblems(file([lookup], { free_routes: [{ route }] }))).toEqual([])
    }
  })

  it('the example file lists a free route', () => {
    const example = fileURLToPath(new URL('../products.example.json', import.meta.url))
    expect(readProductsFile(example).freeRoutes.map((free) => free.route)).toEqual(['GET /v1/status'])
  })
})
