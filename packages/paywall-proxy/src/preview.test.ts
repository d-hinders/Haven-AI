/**
 * #5160: preview mode — the 402 without a Coinbase account, and no payment.
 *
 * The characterization tests come first: without `PREVIEW`, startup refuses a
 * missing or unusable Coinbase secret with today's message, word for word. Then
 * the mode itself: it starts with no Coinbase settings, serves `/healthz`, the
 * discovery document and the 402 challenge from the same products file and
 * settings as a real run, refuses every payment before any verify or settle
 * call, writes no sale record, and is local only.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { paymentStoreKey } from '@haven_ai/merchant-payments'
import { runChecks } from './check.js'
import { ConfigError, isLoopbackHost, loadConfig } from './config.js'
import { startProxy } from './main.js'
import {
  CDP_SECRET,
  PAY_TO,
  UPSTREAM_KEY,
  chatRequest,
  newBuyer,
  rawRequest,
  startHarness,
  type Harness,
} from './test-harness.js'

const base = {
  NETWORK: 'eip155:84532',
  PAY_TO,
  OPERATOR_NAME: 'Acme',
  PRODUCTS_FILE: '/tmp/products.json',
  PAYMENTS_DB: '/tmp/payments.sqlite',
  UPSTREAM_BASE_URL: 'https://api.example.com/v3',
  UPSTREAM_API_KEY: UPSTREAM_KEY,
  CDP_API_KEY_ID: 'id',
  CDP_API_KEY_SECRET: CDP_SECRET,
  RPC_URL: 'https://rpc.example.com',
}

/** Today's refusal, pinned word for word (#5060). */
const CANNOT_SIGN = 'CDP_API_KEY_SECRET cannot sign a request (not a usable Ed25519 or EC key)'

function problems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env)
  } catch (err) {
    if (err instanceof ConfigError) return [...err.problems]
    throw err
  }
  return []
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A directory with a products file and a payments path, for a proxy started directly. */
function kitDir(): { dir: string; products: string; payments: string } {
  const dir = mkdtempSync(join(tmpdir(), 'paywall-preview-'))
  dirs.push(dir)
  const products = join(dir, 'products.json')
  writeFileSync(
    products,
    JSON.stringify({
      version: 1,
      products: [
        { id: 'lookup', route: 'GET /v1/lookup', price: '20000', description: 'One lookup.' },
        { id: 'chat', route: 'POST /v1/chat/completions', price: '10000', description: 'One chat.' },
      ],
    }),
  )
  return { dir, products, payments: join(dir, 'payments.sqlite') }
}

/** The preview environment: one explicit setting, and no Coinbase settings at all. */
function previewEnv(products: string, payments: string): Record<string, string> {
  const env: Record<string, string> = {
    ...base,
    PRODUCTS_FILE: products,
    PAYMENTS_DB: payments,
    PORT: '0',
    HOST: '127.0.0.1',
    PREVIEW: 'on',
  }
  delete (env as Record<string, string | undefined>).CDP_API_KEY_ID
  delete (env as Record<string, string | undefined>).CDP_API_KEY_SECRET
  return env
}

describe('without PREVIEW, startup is exactly as before (#5160 characterization)', () => {
  it('refuses a missing Coinbase secret with today\'s message', () => {
    const env: Record<string, string | undefined> = { ...base }
    delete env.CDP_API_KEY_SECRET
    expect(problems(env)).toContain('CDP_API_KEY_SECRET is required')
  })

  it('refuses a secret that cannot sign with today\'s message, and never prints the value', async () => {
    const { products, payments } = kitDir()
    for (const secret of ['your-cdp-api-key-secret', randomBytes(64).toString('base64')]) {
      const env = { ...base, PRODUCTS_FILE: products, PAYMENTS_DB: payments, PORT: '0', HOST: '127.0.0.1', CDP_API_KEY_SECRET: secret }
      const failure = await startProxy(env).then(
        () => undefined,
        (err: unknown) => err,
      )
      expect(failure).toBeInstanceOf(ConfigError)
      expect((failure as Error).message).toContain(CANNOT_SIGN)
      expect((failure as Error).message).not.toContain(secret)
    }
  })

  it('is off by default: the config says so, and a real run\'s /healthz carries no preview field', async () => {
    expect(loadConfig(base).preview).toBe(false)
    const h = await startHarness()
    try {
      const health = (await (await fetch(`${h.base}/healthz`)).json()) as Record<string, unknown>
      expect(health.preview).toBeUndefined()
      const started = h.logs.find((line) => line.event === 'started')!
      expect(started.preview).toBeUndefined()
    } finally {
      await h.stop()
    }
  })
})

describe('preview mode (#5160)', () => {
  it('starts with no Coinbase settings and no facilitator at all, and serves /healthz, the discovery document and the 402', async () => {
    const { products, payments } = kitDir()
    const logs: Record<string, unknown>[] = []
    // No `cdp` override: the real startup path builds no facilitator in preview.
    const proxy = await startProxy(previewEnv(products, payments), { log: (event, fields) => logs.push({ event, ...fields }) })
    try {
      expect(proxy.config.preview).toBe(true)
      expect(proxy.config.cdp).toEqual({ apiKeyId: '', apiKeySecret: '' })

      const health = await fetch(`http://127.0.0.1:${proxy.port}/healthz`)
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({ status: 'ok', preview: true })

      const discovery = (await (await fetch(`http://127.0.0.1:${proxy.port}/.well-known/x402`)).json()) as Record<string, unknown>
      expect(discovery.preview).toEqual({
        takes_payment: false,
        statement: 'This endpoint is in preview: it shows the payment request and takes no payment.',
      })
      expect((discovery.products as unknown[]).length).toBe(2)

      // Every product answers its own 402, with the challenge header.
      for (const [path, amount] of [
        ['/v1/lookup', '20000'],
        ['/v1/chat/completions', '10000'],
      ] as const) {
        const res = await fetch(`http://127.0.0.1:${proxy.port}${path}`, path === '/v1/lookup' ? {} : chatRequest())
        expect(res.status).toBe(402)
        expect(res.headers.get('payment-required')).not.toBeNull()
        const body = (await res.json()) as { accepts: { amount: string; payTo: string }[] }
        expect(body.accepts[0]).toMatchObject({ amount, payTo: PAY_TO })
      }

      const started = logs.find((line) => line.event === 'started')!
      expect(started.preview).toBe(true)
    } finally {
      await proxy.close()
    }
  })

  it('builds the challenge from the same products file and settings as a real run', async () => {
    const real = await startHarness()
    const preview = await startHarness({
      env: { PREVIEW: 'on', CDP_API_KEY_ID: undefined, CDP_API_KEY_SECRET: undefined },
    })
    try {
      const realBody = (await (await fetch(`${real.base}/v1/lookup`)).json()) as { accepts: unknown[] }
      const previewBody = (await (await fetch(`${preview.base}/v1/lookup`)).json()) as { accepts: unknown[] }
      expect(previewBody.accepts).toEqual(realBody.accepts)

      const realDoc = (await (await fetch(`${real.base}/.well-known/x402`)).json()) as Record<string, unknown>
      const previewDoc = (await (await fetch(`${preview.base}/.well-known/x402`)).json()) as Record<string, unknown>
      expect(previewDoc.products).toEqual(realDoc.products)
      expect(previewDoc.settlement).toEqual(realDoc.settlement)
      expect(previewDoc.pay_to).toEqual(realDoc.pay_to)
      expect(realDoc.preview).toBeUndefined()
    } finally {
      await real.stop()
      await preview.stop()
    }
  })

  it('refuses a valid signed payment before any verify or settle call, and writes no sale record', async () => {
    const h: Harness = await startHarness({
      env: { PREVIEW: 'on', CDP_API_KEY_ID: undefined, CDP_API_KEY_SECRET: undefined },
    })
    try {
      const buyer = newBuyer()
      const paid = await buyer.pay(h, '/v1/lookup', { method: 'GET' })
      const res = await fetch(`${h.base}/v1/lookup`, { headers: { 'payment-signature': paid.header } })
      expect(res.status).toBe(402)
      const body = (await res.json()) as { error: string; message: string }
      expect(body.error).toBe('preview_no_payment')
      expect(body.message).toContain('preview')
      expect(body.message).toContain('takes no payment')
      // No challenge rides along: the proxy is not asking for a payment it cannot take.
      expect(res.headers.get('payment-required')).toBeNull()

      // The store holds no record of it.
      const authorization = (paid.payload.payload as { authorization: { nonce: string } }).authorization
      const key = paymentStoreKey('eip3009', 84532, buyer.address, authorization.nonce)
      expect(await h.proxy.store.get(key)).toBeNull()

      // No facilitator call, no chain read, no upstream call.
      expect(h.facilitator.verifyCalls).toBe(0)
      expect(h.facilitator.settleCalls).toBe(0)
      expect(h.chain.reads).toBe(0)
      expect(h.chain.searches).toBe(0)
      expect(h.upstream.seen).toHaveLength(0)
    } finally {
      await h.stop()
    }
  })

  it('answers a request whose Host is not a loopback name without a payment request', async () => {
    const h = await startHarness({
      env: { PREVIEW: 'on', CDP_API_KEY_ID: undefined, CDP_API_KEY_SECRET: undefined },
    })
    try {
      const { done } = rawRequest(h.base, '/v1/lookup', { method: 'GET', headers: { host: 'pay.example.com' } })
      const answer = await done
      expect(answer.status).toBe(403)
      expect(JSON.parse(answer.text)).toMatchObject({ error: 'preview_local_only' })
      expect(answer.text).not.toContain('accepts')

      // The same request on a loopback Host still gets its 402.
      const loopback = await fetch(`${h.base}/v1/lookup`)
      expect(loopback.status).toBe(402)
      expect(loopback.headers.get('payment-required')).not.toBeNull()
    } finally {
      await h.stop()
    }
  })

  it('refuses to start with Coinbase keys set, so the mode cannot be on by accident', () => {
    const env = { ...base, PREVIEW: 'on' }
    const found = problems(env)
    expect(found).toContain('CDP_API_KEY_ID must not be set with PREVIEW=on: preview takes no payment, so it needs no Coinbase key')
    expect(found).toContain('CDP_API_KEY_SECRET must not be set with PREVIEW=on: preview takes no payment, so it needs no Coinbase key')
  })

  it('refuses to start with a PUBLIC_BASE_URL that is not a loopback origin, and says why', () => {
    const env: Record<string, string | undefined> = { ...base, PREVIEW: 'on', PUBLIC_BASE_URL: 'https://pay.example.com' }
    delete env.CDP_API_KEY_ID
    delete env.CDP_API_KEY_SECRET
    const found = problems(env)
    expect(found).toContain(
      'PUBLIC_BASE_URL must be a loopback origin with PREVIEW=on (localhost, 127.0.0.1 or [::1]): preview answers only on the reader\'s own machine',
    )
    // A loopback origin is accepted.
    expect(problems({ ...env, PUBLIC_BASE_URL: 'http://localhost:8080' })).toEqual([])
    expect(problems({ ...env, PUBLIC_BASE_URL: 'http://127.0.0.1:8080' })).toEqual([])
    expect(problems({ ...env, PUBLIC_BASE_URL: 'http://[::1]:8080' })).toEqual([])
  })

  it('refuses a PREVIEW value that is neither on nor off', () => {
    expect(problems({ ...base, PREVIEW: 'yes' })).toContain('PREVIEW must be "on" or "off"')
    expect(problems({ ...base, PREVIEW: 'off' })).toEqual([])
  })

  it('check reports the Coinbase line as skipped with the reason, and still exits non-zero when another check fails', async () => {
    const { products, payments } = kitDir()
    const env = previewEnv(products, payments)
    const ok = await runChecks(env, { readChainId: async () => 84532 })
    const coinbase = ok.lines.find((line) => line.name === 'coinbase key')!
    expect(coinbase.status).toBe('skipped')
    expect(coinbase.reason).toBe('PREVIEW=on: preview takes no payment, so it needs no Coinbase key')
    expect(ok.exitCode).toBe(0)

    const red = await runChecks(env, { readChainId: async () => 1 })
    expect(red.lines.find((line) => line.name === 'rpc')!.status).toBe('fail')
    expect(red.exitCode).toBe(1)
  })
})

describe('isLoopbackHost (#5160)', () => {
  it('accepts localhost, *.localhost, 127.0.0.0/8 and ::1, with or without a port', () => {
    for (const host of ['localhost', 'localhost:8080', 'LOCALHOST:8080', 'app.localhost', '127.0.0.1', '127.0.0.1:8080', '127.1.2.3', '[::1]', '[::1]:8080', '::1']) {
      expect(isLoopbackHost(host), host).toBe(true)
    }
  })

  it('refuses every other name, an empty Host, and a malformed IPv6 literal', () => {
    for (const host of ['', 'pay.example.com', 'example.com:443', '10.0.0.1', '192.168.1.1', '128.0.0.1', '127.0.0.256', '[::1', '0.0.0.0']) {
      expect(isLoopbackHost(host), host).toBe(false)
    }
  })
})
