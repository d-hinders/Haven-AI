/**
 * Test harness: a mocked upstream (a local node:http server), a fake Coinbase
 * facilitator and chain reader, a buyer that signs real EIP-3009
 * authorizations, and a proxy started over a temp payments database. No vendor
 * access: nothing here reaches Coinbase or a chain.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodePaymentSignatureHeader } from '@x402/core/http'
import { createSIWxPayload, encodeSIWxHeader, type CompleteSIWxInfo } from '@x402/extensions/sign-in-with-x'
import { buildSignedTaxDeclaration, encodeTaxDeclarationHeader } from '@haven_ai/sdk/edge'
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { Address, Hex } from 'viem'
import type { AuthorizationOutcome, CdpChainReader, CdpFacilitator } from '@haven_ai/merchant-payments'
import { startProxy, type RunningProxy, type StartOverrides } from './main.js'
import type { SiwxChallenge } from './siwx.js'

export const PAY_TO = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' as Address
export const UPSTREAM_KEY = 'sk-upstream-SECRET-0123456789'
/**
 * #5060: a valid Ed25519 CDP secret, generated per test run — the 32-byte seed
 * followed by its derived 32-byte public key, base64, which is the shape
 * `@coinbase/cdp-sdk` signs with. Never a real key. The startup preflight
 * refuses anything that cannot sign, so every fixture that starts the proxy
 * uses this.
 */
export function generateCdpSecret(): string {
  const { privateKey } = generateKeyPairSync('ed25519')
  const jwk = privateKey.export({ format: 'jwk' }) as { d: string; x: string }
  return Buffer.concat([Buffer.from(jwk.d, 'base64url'), Buffer.from(jwk.x, 'base64url')]).toString('base64')
}

export const CDP_SECRET = generateCdpSecret()
export const SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Address
/** #4898: a Sales key (#4896's prefix), long enough for the log redactor to hold it. */
export const SALES_KEY = 'sk_merchant_test_0123456789abcdef'

export interface SeenRequest {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

export interface UpstreamBehaviour {
  status: number
  headers: Record<string, string>
  body: string | Buffer
  /** Never answer: the request hangs until the client goes away. */
  hang?: boolean
  /** #5156: answer after this many ms, as a slow upstream would. */
  delayMs?: number
  /** Send these headers and `declared` as Content-Length, then end early. */
  truncateAfter?: number
}

export interface MockUpstream {
  url: string
  seen: SeenRequest[]
  behaviour: UpstreamBehaviour
  /**
   * #5184: per-path answers, by exact pathname. A path not listed uses
   * `behaviour`. A product's check route needs a different answer from the
   * route it guards, so one behaviour for the whole upstream is not enough.
   */
  routes: Record<string, Partial<UpstreamBehaviour>>
  closedByClient: () => number
  close(): Promise<void>
}

export async function startUpstream(
  initial?: Partial<UpstreamBehaviour>,
  routes?: Record<string, Partial<UpstreamBehaviour>>,
): Promise<MockUpstream> {
  const seen: SeenRequest[] = []
  let closed = 0
  const mock: MockUpstream = {
    url: '',
    seen,
    routes: routes ?? {},
    behaviour: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'cmpl-1', choices: [{ message: { content: 'hello' } }], usage: { completion_tokens: 5 } }),
      ...initial,
    },
    closedByClient: () => closed,
    close: () => new Promise((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') })
      res.on('close', () => {
        if (!res.writableEnded) closed += 1
      })
      const pathname = new URL(req.url ?? '/', 'http://upstream.invalid').pathname
      const b: UpstreamBehaviour = { ...mock.behaviour, ...(mock.routes[pathname] ?? {}) }
      if (b.hang) return
      if (b.delayMs !== undefined) {
        const answerLater = { ...b, delayMs: undefined }
        setTimeout(() => {
          if (res.destroyed) return
          const later = typeof answerLater.body === 'string' ? Buffer.from(answerLater.body) : answerLater.body
          res.writeHead(answerLater.status, { ...answerLater.headers, 'content-length': String(later.length) })
          res.end(later)
        }, b.delayMs)
        return
      }
      const body = typeof b.body === 'string' ? Buffer.from(b.body) : b.body
      if (b.truncateAfter !== undefined) {
        res.writeHead(b.status, { ...b.headers, 'content-length': String(body.length) })
        res.write(body.subarray(0, b.truncateAfter))
        setTimeout(() => res.destroy(), 5)
        return
      }
      res.writeHead(b.status, { ...b.headers, 'content-length': String(body.length) })
      res.end(body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return mock
}

export interface HavenRequest {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

export interface HavenBehaviour {
  status: number
  body?: unknown
  headers?: Record<string, string>
  /** Never answer: the reporter's attempt times out. */
  hang?: boolean
  /** Answer after this many ms. */
  delayMs?: number
}

export interface MockHaven {
  url: string
  /** The sale records the proxy sent: every request except the Sales-key probe. */
  seen: HavenRequest[]
  behaviour: HavenBehaviour
  /** When set, the nth sale record gets `answers[n]` (the last one repeats). */
  answers?: HavenBehaviour[]
  /**
   * #5153: the proxy's Sales-key probes — `POST /merchant/sales` with the body
   * `{}`, which no sale record is — kept apart from `seen`, so a test that
   * counts sale records is not moved by the probe startup makes.
   */
  probes: HavenRequest[]
  /** #5153: the probe's answer. Default: 400 `invalid_request`, an accepted key. */
  probeBehaviour: HavenBehaviour
  close(): Promise<void>
}

/**
 * #4898: a mocked Haven, the `POST /merchant/sales` route (#4897). It records
 * every request and answers with `behaviour` — or, when `answers` is given, with
 * the nth answer — so a test can make Haven accept, refuse, hang or be
 * unreachable without reaching the real API.
 */
export async function startHaven(
  initial?: Partial<HavenBehaviour>,
  answers?: HavenBehaviour[],
): Promise<MockHaven> {
  const seen: HavenRequest[] = []
  const probes: HavenRequest[] = []
  const mock: MockHaven = {
    url: '',
    seen,
    probes,
    probeBehaviour: { status: 400, body: { error_code: 'invalid_request' } },
    behaviour: { status: 201, body: { sale: { id: 'sale-1' } }, ...initial },
    ...(answers !== undefined ? { answers } : {}),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const request: HavenRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      const probe = request.body.trim() === '{}'
      if (probe) probes.push(request)
      else seen.push(request)
      const behaviour = probe
        ? mock.probeBehaviour
        : mock.answers !== undefined
          ? mock.answers[Math.min(seen.length - 1, mock.answers.length - 1)]!
          : mock.behaviour
      if (behaviour.hang) return
      const answer = (): void => {
        const text = JSON.stringify(behaviour.body ?? {})
        res.writeHead(behaviour.status, {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(text)),
          ...behaviour.headers,
        })
        res.end(text)
      }
      if (behaviour.delayMs !== undefined) setTimeout(answer, behaviour.delayMs)
      else answer()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return mock
}

/** One facilitator call's arguments, as the proxy passed them. */
export interface FacilitatorCall {
  payload: PaymentPayload
  requirements: PaymentRequirements
}

export class FakeFacilitator implements CdpFacilitator {
  verifyCalls = 0
  settleCalls = 0
  /**
   * #5033: what the proxy asked the facilitator to verify and settle. The
   * counts alone could not see a wrong `payTo` or amount — a settle with
   * `payTo: 0x…dEaD, amount: '1'` left every kit test green.
   */
  verifyArgs: FacilitatorCall[] = []
  settleArgs: FacilitatorCall[] = []
  events: string[] = []
  verifyResult: VerifyResponse | Error = { isValid: true }
  settleResult: SettleResponse | Error | (() => Promise<SettleResponse>) = {
    success: true,
    transaction: `0x${'1'.repeat(64)}`,
    network: 'eip155:84532',
  }

  async verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse> {
    this.verifyCalls += 1
    this.verifyArgs.push({ payload, requirements })
    this.events.push('verify')
    if (this.verifyResult instanceof Error) throw this.verifyResult
    return this.verifyResult
  }

  async settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse> {
    this.settleCalls += 1
    this.settleArgs.push({ payload, requirements })
    this.events.push('settle')
    const result = this.settleResult
    if (result instanceof Error) throw result
    if (typeof result === 'function') return result()
    return result
  }
}

export class FakeChain implements CdpChainReader {
  used = new Set<string>()
  outcome: AuthorizationOutcome | null = null
  readError = false
  reads = 0
  searches = 0

  async authorizationUsed(authorizer: Address, nonce: Hex): Promise<boolean> {
    this.reads += 1
    if (this.readError) throw new Error('rpc down')
    return this.used.has(`${authorizer.toLowerCase()}:${nonce.toLowerCase()}`)
  }

  async findAuthorizationOutcome(): Promise<AuthorizationOutcome | null> {
    this.searches += 1
    return this.outcome
  }

  markUsed(payer: Address, nonce: Hex): void {
    this.used.add(`${payer.toLowerCase()}:${nonce.toLowerCase()}`)
  }
}

export interface ProductFixture {
  id: string
  route: string
  price: string
  description: string
  model?: string
  output_token_cap?: number
  name?: string
  input_example?: unknown
  input_schema?: unknown
  output_example?: unknown
  output_schema?: unknown
  /** #5155: what each path parameter's value may be, by parameter name. */
  path_parameters?: Record<string, { allowed?: string[]; pattern?: string }>
  /** #5184: a route on the product's own upstream the proxy calls before it asks for payment. */
  sell_check?: string
  /** #5126: the named upstream this product is forwarded to. */
  upstream?: string
}

/** #5130: a free route, as the products file writes it. */
export interface FreeRouteFixture {
  route: string
  upstream?: string
  rate_per_minute?: number
  /** #5155: what each path parameter's value may be, by parameter name. */
  path_parameters?: Record<string, { allowed?: string[]; pattern?: string }>
}

export const CHAT_PRODUCT: ProductFixture = {
  id: 'chat-sol-1k',
  name: 'Chat, 1,000 output tokens',
  route: 'POST /v3/compat/chat/completions',
  model: 'openai/gpt-6-sol',
  price: '10000',
  output_token_cap: 1000,
  description: 'One chat completion on openai/gpt-6-sol, up to 1,000 output tokens.',
}
export const PLAIN_PRODUCT: ProductFixture = {
  id: 'lookup',
  route: 'GET /v1/lookup',
  price: '20000',
  description: 'One lookup.',
}
export const OTHER_PRODUCT: ProductFixture = {
  id: 'other',
  route: 'GET /v1/other',
  // The SAME price as PLAIN_PRODUCT, so only the payment's resource tells the two apart.
  price: '20000',
  description: 'Another lookup at the same price.',
}

export interface Harness {
  dir: string
  upstream: MockUpstream
  /** #5126: the second fake upstream, when `second` was asked for. */
  second?: MockUpstream
  facilitator: FakeFacilitator
  chain: FakeChain
  env: Record<string, string>
  proxy: RunningProxy
  logs: Record<string, unknown>[]
  base: string
  restart(overrides?: StartOverrides, envChanges?: Record<string, string>): Promise<void>
  stop(): Promise<void>
}

export async function startHarness(options: {
  products?: ProductFixture[]
  /** #5130: the routes the products file lists as free. */
  freeRoutes?: FreeRouteFixture[]
  /** A value of `undefined` removes the variable, so a test can unset one the harness sets. */
  env?: Record<string, string | undefined>
  upstream?: Partial<UpstreamBehaviour>
  /** #5184: per-path upstream answers, by exact pathname. */
  upstreamRoutes?: Record<string, Partial<UpstreamBehaviour>>
  /**
   * #5126: a second fake upstream, configured as the named upstream `name`
   * (`UPSTREAMS`, `UPSTREAM_<NAME>_BASE_URL`, `UPSTREAM_<NAME>_API_KEY`). The
   * default upstream stays configured; `env` can change any of it.
   */
  second?: { name: string; key: string; behaviour?: Partial<UpstreamBehaviour> }
  overrides?: StartOverrides
  dir?: string
} = {}): Promise<Harness> {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'paywall-proxy-'))
  const upstream = await startUpstream(options.upstream, options.upstreamRoutes)
  const second = options.second ? await startUpstream(options.second.behaviour) : undefined
  const facilitator = new FakeFacilitator()
  const chain = new FakeChain()
  const productsFile = join(dir, 'products.json')
  writeFileSync(
    productsFile,
    JSON.stringify({
      version: 1,
      products: options.products ?? [CHAT_PRODUCT, PLAIN_PRODUCT, OTHER_PRODUCT],
      ...(options.freeRoutes !== undefined ? { free_routes: options.freeRoutes } : {}),
    }),
  )
  const env: Record<string, string> = {
    NETWORK: 'eip155:84532',
    PAY_TO,
    OPERATOR_NAME: 'Test operator',
    ENDPOINT_NAME: 'Test endpoint',
    ENDPOINT_DESCRIPTION: 'A test endpoint that sells calls.',
    PRODUCTS_FILE: productsFile,
    PAYMENTS_DB: join(dir, 'payments.sqlite'),
    UPSTREAM_BASE_URL: upstream.url,
    UPSTREAM_API_KEY: UPSTREAM_KEY,
    CDP_API_KEY_ID: 'cdp-key-id',
    CDP_API_KEY_SECRET: CDP_SECRET,
    RPC_URL: 'http://127.0.0.1:1',
    PORT: '0',
    HOST: '127.0.0.1',
    ...(options.second && second
      ? {
          UPSTREAMS: options.second.name,
          [`UPSTREAM_${options.second.name.toUpperCase()}_BASE_URL`]: second.url,
          [`UPSTREAM_${options.second.name.toUpperCase()}_API_KEY`]: options.second.key,
        }
      : {}),
  }
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  const logs: Record<string, unknown>[] = []
  const harness = {
    dir,
    upstream,
    ...(second ? { second } : {}),
    facilitator,
    chain,
    env,
    logs,
  } as Harness
  const overridesFor = (overrides?: StartOverrides): StartOverrides => ({
    cdp: { facilitator, chain },
    log: (event, fields) => {
      logs.push({ event, ...fields })
    },
    settleResolveMs: 40,
    settlePollMs: 5,
    // Every test calls from 127.0.0.1: the per-IP limits are raised here and driven at their real values in limits tests.
    limits: { unpaidBurst: 10_000, unpaidPerMinute: 600_000, unpaidConcurrentPerIp: 10_000, upstreamSlotWaitMs: 200 },
    ...options.overrides,
    ...overrides,
  })
  harness.proxy = await startProxy(env, overridesFor())
  harness.base = `http://127.0.0.1:${harness.proxy.port}`
  harness.restart = async (overrides, envChanges) => {
    await harness.proxy.close()
    Object.assign(env, envChanges)
    harness.proxy = await startProxy(env, overridesFor(overrides))
    harness.base = `http://127.0.0.1:${harness.proxy.port}`
  }
  harness.stop = async () => {
    await harness.proxy.close().catch(() => undefined)
    await upstream.close()
    await second?.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return harness
}

// ---- the buyer -----------------------------------------------------------

export interface Buyer {
  address: Address
  /** Fetch a challenge, then sign a payment for it. */
  pay(h: Pick<Harness, 'base'>, path: string, init: RequestInit & { amountOverride?: string; validBeforeOffset?: number; resourceUrl?: string; omitResource?: boolean }): Promise<{ header: string; payload: PaymentPayload; challenge: PaymentRequired }>
  /**
   * Answer the proxy's SIGN-IN-WITH-X challenge with the payer key, through the
   * reference client (`@x402/extensions`), which Haven's signer matches byte
   * for byte.
   */
  signIn(challenge: SiwxChallenge, url: string): Promise<string>
  /** #5199: sign an EIP-191 message with the payer key, for a client that composes the sign-in message itself. */
  signMessage(message: string): Promise<`0x${string}`>
  /**
   * #4913: a buyer's signed tax declaration, base64url in the
   * `X-Tax-Declaration` header, signed by the same key that signs the payment.
   */
  signTaxDeclaration(content: { jurisdiction: string; taxId: string; taxableStatus?: string; validUntil?: number }): string
}

export async function signInAs(account: ReturnType<typeof privateKeyToAccount>, challenge: SiwxChallenge, url: string): Promise<string> {
  const info = { ...challenge.info, chainId: challenge.supportedChains[0]!.chainId, type: 'eip191' } as CompleteSIWxInfo
  return encodeSIWxHeader(await createSIWxPayload(info, account, url))
}

export function newBuyer(): Buyer {
  const privateKey = generatePrivateKey()
  const account = privateKeyToAccount(privateKey)
  return {
    address: account.address,
    signIn: (challenge, url) => signInAs(account, challenge, url),
    signMessage: (message) => account.signMessage({ message }),
    signTaxDeclaration: (content) =>
      encodeTaxDeclarationHeader(
        buildSignedTaxDeclaration({
          content: {
            version: 'x402-tax-1',
            jurisdiction: content.jurisdiction,
            taxableStatus: content.taxableStatus ?? 'TAXABLE_PERSON',
            taxId: content.taxId,
            validUntil: content.validUntil ?? Date.now() + 30 * 24 * 60 * 60 * 1000,
          },
          network: 'eip155:84532',
          delegateKey: privateKey,
        }),
      ),
    async pay(h, path, init) {
      const { amountOverride, validBeforeOffset, resourceUrl, omitResource, ...fetchInit } = init
      const unpaid = await fetch(`${h.base}${path}`, fetchInit)
      const challenge = (await unpaid.json()) as PaymentRequired
      const accepted: PaymentRequirements = challenge.accepts[0]!
      const now = Math.floor(Date.now() / 1000)
      const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex
      const authorization = {
        from: account.address,
        to: accepted.payTo as Address,
        value: amountOverride ?? accepted.amount,
        validAfter: String(now - 60),
        validBefore: String(now + (validBeforeOffset ?? 300)),
        nonce,
      }
      const signature = await account.signTypedData({
        domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: SEPOLIA_USDC },
        types: {
          TransferWithAuthorization: [
            { name: 'from', type: 'address' },
            { name: 'to', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'validAfter', type: 'uint256' },
            { name: 'validBefore', type: 'uint256' },
            { name: 'nonce', type: 'bytes32' },
          ],
        },
        primaryType: 'TransferWithAuthorization',
        message: {
          from: authorization.from,
          to: authorization.to,
          value: BigInt(authorization.value),
          validAfter: BigInt(authorization.validAfter),
          validBefore: BigInt(authorization.validBefore),
          nonce,
        },
      })
      const payload: PaymentPayload = {
        x402Version: 2,
        ...(omitResource ? {} : { resource: { ...challenge.resource, url: resourceUrl ?? challenge.resource.url } }),
        accepted,
        payload: { authorization, signature },
      }
      return { header: encodePaymentSignatureHeader(payload), payload, challenge }
    },
  }
}

export const CHAT_BODY = JSON.stringify({ model: 'openai/gpt-6-sol', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5000 })
export const CHAT_PATH = '/v3/compat/chat/completions'

export function chatRequest(extra: Record<string, string> = {}, body: string = CHAT_BODY): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json', ...extra }, body }
}

/** Send a request with a raw node:http client, so the test can abort it mid-flight. */
export function rawRequest(
  base: string,
  path: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): { req: ReturnType<typeof httpRequest>; done: Promise<{ status: number; text: string }> } {
  const url = new URL(path, base)
  let resolveDone: (value: { status: number; text: string }) => void
  let rejectDone: (reason: unknown) => void
  const done = new Promise<{ status: number; text: string }>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })
  const req = httpRequest(url, { method: init.method, headers: init.headers }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c))
    res.on('end', () => resolveDone({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
  })
  req.on('error', (err) => rejectDone(err))
  if (init.body) req.write(init.body)
  req.end()
  return { req, done }
}

export async function until(check: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting for a condition')
    await new Promise((r) => setTimeout(r, 5))
  }
}

// ---- the worked example's stand-in (#5185) -------------------------------

/** One grant the stand-in applied, as `GET /__control/grants` reports it. */
export interface CreditsGrant {
  reference: string
  account: string
  pack: string
  credits: number
  balance: number
  status: number
  /** The `Payment-Transaction` the stand-in received, or null when it got none. */
  transaction: string | null
  product: string | null
  network: string | null
}

export interface CreditsStandIn {
  /** The stand-in's base URL, which the proxy's upstreams are pointed at. */
  url: string
  /** The merchant's key the stand-in requires on its grant route. */
  key: string
  /** Turn the stand-in's fail-after-granting switch on or off. */
  setFailAfterGrant(on: boolean): Promise<void>
  /** The grants the stand-in has applied, one per `Payment-Reference`. */
  grants(): Promise<CreditsGrant[]>
  close(): Promise<void>
}

/**
 * #5185: start `demo/credits-api.mjs` as a process, the way a merchant runs its
 * own API beside the proxy. The stand-in is plain JavaScript outside `src/`, so
 * the package's build never compiles it; the test starts it with the same Node
 * that runs the test, on port 0, and reads the port it got from its first line.
 */
export async function startCreditsStandIn(options: { key?: string } = {}): Promise<CreditsStandIn> {
  const key = options.key ?? 'credits-stand-in-key'
  const script = fileURLToPath(new URL('../demo/credits-api.mjs', import.meta.url))
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, PORT: '0', CREDITS_API_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  const port = await new Promise<number>((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`the stand-in did not start: ${stderr || 'no output'}`)), 10_000)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
      const line = out.split('\n')[0]
      if (!line) return
      try {
        const parsed = JSON.parse(line) as { port?: unknown }
        if (typeof parsed.port === 'number') {
          clearTimeout(timer)
          resolve(parsed.port)
        }
      } catch {
        // not the line yet
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`the stand-in exited (${code}): ${stderr}`))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const control = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await fetch(`${url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(init?.headers as Record<string, string> | undefined) },
    })
    if (!res.ok) throw new Error(`the stand-in answered ${res.status} to ${path}`)
    return res.json()
  }
  return {
    url,
    key,
    setFailAfterGrant: async (on) => {
      await control('/__control/fail-after-grant', { method: 'POST', body: JSON.stringify({ on }) })
    },
    grants: async () => ((await control('/__control/grants')) as { grants: CreditsGrant[] }).grants,
    close: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve()
        child.once('exit', () => resolve())
        child.kill('SIGTERM')
      }),
  }
}
