/**
 * #5159: the test buyer pays the kit once through the kit's ordinary path, and
 * refuses everything that is not test USDC on Base Sepolia.
 *
 * The proxy here is the kit's own harness: its real handler, a fake Coinbase
 * facilitator the test can count calls on, a fake upstream, and the stand-in
 * chain the #5132 acceptance test uses (a real viem client over a stub node),
 * because x402's v2 client signs `validAfter: "0"`. The chain read the script
 * itself makes (chain id and one balance) is a stub the test controls.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http'
import type { PaymentRequired } from '@x402/core/types'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  CHAT_BODY,
  CHAT_PATH,
  FakeFacilitator,
  PAY_TO,
  SEPOLIA_USDC,
  startHarness,
  type Harness,
} from '../src/test-harness.js'
import { standInChain } from '../src/x402-v2-stand-in-chain.js'
import {
  DEFAULT_MAX_ATOMIC,
  MAX_TIMEOUT_SECONDS,
  TEST_NETWORK,
  TEST_USDC,
  TestBuyerError,
  main,
  parseArgs,
  redactKey,
  runTestBuyer,
  selectOption,
  type ChainRead,
  type TestBuyerArgs,
} from './test-buyer.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE = join(HERE, '..')
const MAINNET_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'

let h: Harness | undefined
afterEach(async () => {
  await h?.stop()
  h = undefined
})

function chainWith(balance: bigint, chainId = 84532): ChainRead & { reads: number } {
  const chain = {
    reads: 0,
    chainId: async () => chainId,
    usdcBalance: async () => {
      chain.reads += 1
      return balance
    },
  }
  return chain
}

function argsFor(url: string, extra: Partial<TestBuyerArgs> = {}): TestBuyerArgs {
  return { url, method: 'POST', data: CHAT_BODY, maxAtomic: DEFAULT_MAX_ATOMIC, ...extra }
}

function challengeWith(accepts: Array<Record<string, unknown>>, x402Version = 2): PaymentRequired {
  return {
    x402Version,
    resource: { url: 'https://kit.example/paid', description: 'A product', mimeType: 'application/json' },
    accepts,
  } as unknown as PaymentRequired
}

const SEPOLIA_OPTION = {
  scheme: 'exact',
  network: TEST_NETWORK,
  asset: TEST_USDC,
  amount: '10000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
}

/** A stand-in for a proxy: answers the unpaid request with `challenge` and records every call. */
function fakeProxy(challenge: unknown, status = 402): { fetchImpl: typeof fetch; calls: RequestInit[] } {
  const calls: RequestInit[] = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    calls.push(init ?? {})
    return new Response(JSON.stringify(challenge), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetchImpl, calls }
}

async function refusal(run: Promise<unknown>): Promise<string> {
  const err = await run.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(TestBuyerError)
  return (err as Error).message
}

describe('#5159: the test buyer against the kit', () => {
  it('pays one product once through verify and settle, and prints the product, amount, transaction and answer status', async () => {
    const facilitator = new FakeFacilitator()
    h = await startHarness({ overrides: { cdp: { facilitator, chain: standInChain().reader } } })
    const key = generatePrivateKey()
    const payer = privateKeyToAccount(key).address
    const lines: string[] = []
    const result = await runTestBuyer(argsFor(`${h.base}${CHAT_PATH}`), {
      key,
      fetchImpl: fetch,
      chain: chainWith(10_000n),
      out: (line) => lines.push(line),
    })

    // The kit's ordinary path: one verify, one settle, one forward. No test-only branch took it.
    expect(facilitator.verifyCalls).toBe(1)
    expect(facilitator.settleCalls).toBe(1)
    expect(h.upstream.seen).toHaveLength(1)

    expect(result.status).toBe(200)
    expect(result.amountAtomic).toBe(10_000n)
    expect(result.payer).toBe(payer)
    expect(result.transaction).toMatch(/^0x[0-9a-f]{64}$/)

    const output = lines.join('\n')
    expect(output).toContain('Product:')
    expect(output).toContain(CHAT_PATH)
    expect(output).toContain('Amount:       0.01 test USDC (10000 atomic units)')
    expect(output).toContain(`from ${payer} to ${PAY_TO}`)
    expect(output).toContain(`Transaction:  ${result.transaction}`)
    expect(output).toContain('Answer:       HTTP 200')
    // What the run is, and what it leaves unchecked (owner decision 4).
    expect(output).toContain('your own test money')
    expect(output).toContain('it counts as a sale')
    expect(output).toContain('It did not come from a Haven agent.')
    expect(output).toContain('a public https address')
    expect(output).toContain('an agent with an open budget')
    expect(output).toContain('the funding leg')
    // The key is never printed.
    expect(output).not.toContain(key)
    expect(output.toLowerCase()).not.toContain(key.slice(2).toLowerCase())
    expect(JSON.stringify(h.logs).toLowerCase()).not.toContain(key.slice(2).toLowerCase())
  })

  it('says so in words when the wallet cannot cover the price, and signs nothing', async () => {
    const facilitator = new FakeFacilitator()
    h = await startHarness({ overrides: { cdp: { facilitator, chain: standInChain().reader } } })
    const key = generatePrivateKey()
    const message = await refusal(
      runTestBuyer(argsFor(`${h.base}${CHAT_PATH}`), { key, fetchImpl: fetch, chain: chainWith(9_999n), out: () => {} }),
    )
    expect(message).toContain(`The test wallet ${privateKeyToAccount(key).address} holds 0.009999 test USDC`)
    expect(message).toContain('the price is 0.01 test USDC')
    expect(message).toContain('Nothing was signed.')
    expect(message).toContain('Fund it by hand from a public Base Sepolia faucet')
    expect(message).toContain('Haven funds nothing.')
    expect(facilitator.verifyCalls).toBe(0)
    expect(facilitator.settleCalls).toBe(0)
    expect(h.upstream.seen).toHaveLength(0)
  })
})

describe('#5159: what the test buyer refuses before it signs', () => {
  const cases: Array<[string, Array<Record<string, unknown>>, string]> = [
    ['Base mainnet', [{ ...SEPOLIA_OPTION, network: 'eip155:8453', asset: MAINNET_USDC }], 'names the network eip155:8453'],
    ['another asset on Base Sepolia', [{ ...SEPOLIA_OPTION, asset: MAINNET_USDC }], `names the asset ${MAINNET_USDC}`],
    [
      'a Base Sepolia option beside a mainnet one',
      [SEPOLIA_OPTION, { ...SEPOLIA_OPTION, network: 'eip155:8453', asset: MAINNET_USDC }],
      'names the network eip155:8453',
    ],
    ['a Solana option', [{ ...SEPOLIA_OPTION, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }], 'names the network solana:'],
  ]
  for (const [label, accepts, expected] of cases) {
    it(`a challenge that names ${label} is refused with one request sent and no chain read`, async () => {
      const proxy = fakeProxy(challengeWith(accepts))
      const chain = chainWith(1_000_000n)
      const message = await refusal(
        runTestBuyer(argsFor('http://kit.test/paid'), {
          key: generatePrivateKey(),
          fetchImpl: proxy.fetchImpl,
          chain,
          out: () => {},
        }),
      )
      expect(message).toContain('Refused:')
      expect(message).toContain(expected)
      expect(message).toContain('no setting changes that')
      // Only the unpaid request went out: nothing carried a payment header.
      expect(proxy.calls).toHaveLength(1)
      expect(JSON.stringify(proxy.calls[0]!.headers ?? {})).not.toContain('payment-signature')
      expect(chain.reads).toBe(0)
    })
  }

  it('an RPC endpoint on another chain is refused before the balance is read or anything is signed', async () => {
    const proxy = fakeProxy(challengeWith([SEPOLIA_OPTION]))
    const chain = chainWith(1_000_000n, 8453)
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/paid'), {
        key: generatePrivateKey(),
        fetchImpl: proxy.fetchImpl,
        chain,
        out: () => {},
      }),
    )
    expect(message).toContain('the RPC endpoint is on chain 8453, not Base Sepolia (84532)')
    expect(proxy.calls).toHaveLength(1)
    expect(chain.reads).toBe(0)
  })

  it('a balance that cannot be read stops the run with nothing signed', async () => {
    const proxy = fakeProxy(challengeWith([SEPOLIA_OPTION]))
    const chain: ChainRead = {
      chainId: async () => 84532,
      usdcBalance: async () => {
        throw new Error('rpc down')
      },
    }
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/paid'), {
        key: generatePrivateKey(),
        fetchImpl: proxy.fetchImpl,
        chain,
        out: () => {},
      }),
    )
    expect(message).toContain("Could not read the test wallet's balance")
    expect(message).toContain('nothing was signed')
    expect(proxy.calls).toHaveLength(1)
  })

  it('a price above the ceiling is refused; --max-usdc raises it for one run', () => {
    const challenge = challengeWith([{ ...SEPOLIA_OPTION, amount: '1000001' }])
    expect(() => selectOption(challenge, DEFAULT_MAX_ATOMIC)).toThrow(/the price is 1\.000001 test USDC and this run pays at most 1 test USDC/)
    expect(selectOption(challenge, parseArgs(['http://kit.test/paid', '--max-usdc', '2']).maxAtomic).amount).toBe('1000001')
  })

  it('an x402 version 1 challenge, an empty one and one with no exact option are refused', () => {
    expect(() => selectOption(challengeWith([SEPOLIA_OPTION], 1), DEFAULT_MAX_ATOMIC)).toThrow(/pays version 2 only/)
    expect(() => selectOption(challengeWith([]), DEFAULT_MAX_ATOMIC)).toThrow(/offers no payment option/)
    expect(() => selectOption(challengeWith([{ ...SEPOLIA_OPTION, scheme: 'upto' }]), DEFAULT_MAX_ATOMIC)).toThrow(
      /no option with the scheme "exact"/,
    )
  })

  it('an answer that is not 402 is refused with nothing signed', async () => {
    const proxy = fakeProxy({ ok: true }, 200)
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/free'), {
        key: generatePrivateKey(),
        fetchImpl: proxy.fetchImpl,
        chain: chainWith(1_000_000n),
        out: () => {},
      }),
    )
    expect(message).toContain('it answered 200')
    expect(message).toContain('Nothing was signed.')
    expect(proxy.calls).toHaveLength(1)
  })

  it('the payment it signs is for Base Sepolia test USDC, the challenge amount and the challenge payee', async () => {
    const seen: string[] = []
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const header = (init?.headers as Record<string, string> | undefined)?.['payment-signature']
      if (header === undefined) {
        return new Response(JSON.stringify(challengeWith([SEPOLIA_OPTION])), { status: 402 })
      }
      seen.push(header)
      return new Response(JSON.stringify({ error: 'payment_invalid', message: 'stand-in' }), { status: 402 })
    }) as typeof fetch
    const key = generatePrivateKey()
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/paid'), { key, fetchImpl, chain: chainWith(1_000_000n), out: () => {} }),
    )
    expect(message).toContain('answered 402 (payment_invalid) and named no settlement transaction')
    expect(message).toContain('No sale was made.')
    expect(seen).toHaveLength(1)
    const payload = decodePaymentSignatureHeader(seen[0]!)
    expect(payload.x402Version).toBe(2)
    expect(payload.accepted.network).toBe(TEST_NETWORK)
    expect(payload.accepted.asset).toBe(SEPOLIA_USDC)
    const authorization = payload.payload.authorization as { from: string; to: string; value: string }
    expect(authorization.from).toBe(privateKeyToAccount(key).address)
    expect(authorization.to).toBe(PAY_TO)
    expect(authorization.value).toBe('10000')
  })
})

const TX = `0x${'ab'.repeat(32)}`

/** A stand-in proxy that answers the paid request with `paid`. */
function settlingProxy(paid: () => Response, challenge: unknown = challengeWith([SEPOLIA_OPTION])) {
  const calls: RequestInit[] = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    calls.push(init ?? {})
    const header = (init?.headers as Record<string, string> | undefined)?.['payment-signature']
    if (header === undefined) return new Response(JSON.stringify(challenge), { status: 402 })
    return paid()
  }) as typeof fetch
  return { fetchImpl, calls }
}

function settledHeader(overrides: Record<string, unknown> = {}): Record<string, string> {
  const settlement = { success: true, payer: PAY_TO, transaction: TX, network: TEST_NETWORK, amount: '10000', ...overrides }
  return { 'payment-response': encodePaymentResponseHeader(settlement as never) }
}

describe('#5159: what counts as a settled answer', () => {
  const notSettled: Array<[string, Record<string, unknown>]> = [
    ['success is false', { success: false, errorReason: 'insufficient_funds' }],
    ['the network is Base mainnet', { network: 'eip155:8453' }],
    ['the transaction is not a hash', { transaction: 'pending' }],
  ]
  for (const [label, overrides] of notSettled) {
    it(`a 200 whose payment response says ${label} is not printed as a sale`, async () => {
      const proxy = settlingProxy(() => new Response('{}', { status: 200, headers: settledHeader(overrides) }))
      const lines: string[] = []
      const message = await refusal(
        runTestBuyer(argsFor('http://kit.test/paid'), {
          key: generatePrivateKey(),
          fetchImpl: proxy.fetchImpl,
          chain: chainWith(1_000_000n),
          out: (line) => lines.push(line),
        }),
      )
      expect(message).toContain('named no settlement transaction')
      expect(message).toContain('does not report a successful settlement on Base Sepolia')
      expect(message).toContain('It may not know yet whether the payment settled')
      expect(lines).toEqual([])
    })
  }

  it('neither request follows a redirect, and a redirect on the paid request is not a sale', async () => {
    const proxy = settlingProxy(
      () => new Response(null, { status: 307, headers: { location: 'http://elsewhere.test/x', ...settledHeader() } }),
    )
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/paid'), {
        key: generatePrivateKey(),
        fetchImpl: proxy.fetchImpl,
        chain: chainWith(1_000_000n),
        out: () => {},
      }),
    )
    expect(proxy.calls).toHaveLength(2)
    expect(proxy.calls.map((init) => init.redirect)).toEqual(['manual', 'manual'])
    expect(message).toContain('It answered with a redirect, which this script does not follow.')
  })

  it('without a transaction, only a 4xx that carries an error code says no sale was made', async () => {
    const unknown = 'It may not know yet whether the payment settled'
    for (const [status, body, expected] of [
      [500, '{"error":"x"}', unknown],
      [502, '{"error":"x"}', unknown],
      [200, '{"ok":true}', unknown],
      [200, '{"error":"x"}', unknown],
      [204, null, unknown],
      [408, 'gateway timeout', unknown],
      [400, '{"message":"no code"}', unknown],
      [400, '{"error":"x"}', 'No sale was made.'],
      [402, '{"error":"payment_invalid"}', 'No sale was made.'],
    ] as const) {
      const proxy = settlingProxy(() => new Response(body, { status }))
      const message = await refusal(
        runTestBuyer(argsFor('http://kit.test/paid'), {
          key: generatePrivateKey(),
          fetchImpl: proxy.fetchImpl,
          chain: chainWith(1_000_000n),
          out: () => {},
        }),
      )
      expect(message, `${status} ${String(body)}`).toContain(expected)
      expect(message.includes('No sale was made.'), `${status} ${String(body)}`).toBe(expected === 'No sale was made.')
    }
  })

  it('a 4xx with an error code and a payment response that reports no success says the outcome is unknown', async () => {
    const proxy = settlingProxy(
      () => new Response('{"error":"x"}', { status: 402, headers: settledHeader({ success: false }) }),
    )
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/paid'), {
        key: generatePrivateKey(),
        fetchImpl: proxy.fetchImpl,
        chain: chainWith(1_000_000n),
        out: () => {},
      }),
    )
    expect(message).toContain('It may not know yet whether the payment settled')
    expect(message).not.toContain('No sale was made.')
  })

  it('a settled answer that carries an error prints the error beside the status', async () => {
    const proxy = settlingProxy(
      () => new Response('{"error":"at_capacity_after_settlement"}', { status: 200, headers: settledHeader() }),
    )
    const lines: string[] = []
    await runTestBuyer(argsFor('http://kit.test/paid'), {
      key: generatePrivateKey(),
      fetchImpl: proxy.fetchImpl,
      chain: chainWith(1_000_000n),
      out: (line) => lines.push(line),
    })
    expect(lines.join('\n')).toContain('the call was not delivered: the proxy answered "at_capacity_after_settlement"')
  })
})

describe('#5159: how the payment is signed', () => {
  it('a transfer method other than eip3009 is refused; eip3009 and none are accepted', () => {
    for (const method of ['permit2', 'erc7710', '']) {
      const challenge = challengeWith([{ ...SEPOLIA_OPTION, extra: { ...SEPOLIA_OPTION.extra, assetTransferMethod: method } }])
      expect(() => selectOption(challenge, DEFAULT_MAX_ATOMIC), method).toThrow(/signs an EIP-3009 authorization only/)
    }
    const named = challengeWith([{ ...SEPOLIA_OPTION, extra: { ...SEPOLIA_OPTION.extra, assetTransferMethod: 'eip3009' } }])
    expect(selectOption(named, DEFAULT_MAX_ATOMIC).amount).toBe('10000')
    expect(selectOption(challengeWith([SEPOLIA_OPTION]), DEFAULT_MAX_ATOMIC).amount).toBe('10000')
  })

  it('a validity window above the bound, zero or not a number is refused', () => {
    for (const seconds of [MAX_TIMEOUT_SECONDS + 1, 0, -1, '300', undefined]) {
      const challenge = challengeWith([{ ...SEPOLIA_OPTION, maxTimeoutSeconds: seconds }])
      expect(() => selectOption(challenge, DEFAULT_MAX_ATOMIC), String(seconds)).toThrow(/signs for at most 3600 seconds/)
    }
    const atBound = challengeWith([{ ...SEPOLIA_OPTION, maxTimeoutSeconds: MAX_TIMEOUT_SECONDS }])
    expect(selectOption(atBound, DEFAULT_MAX_ATOMIC).amount).toBe('10000')
  })

  it('an amount that is not a positive whole number is refused', () => {
    for (const amount of ['0', '-1', '1.5', 'abc', '']) {
      expect(() => selectOption(challengeWith([{ ...SEPOLIA_OPTION, amount }]), DEFAULT_MAX_ATOMIC), amount).toThrow(
        /carries no readable amount/,
      )
    }
  })

  it('the asset is compared without regard to case', () => {
    const lower = challengeWith([{ ...SEPOLIA_OPTION, asset: TEST_USDC.toLowerCase() }])
    expect(selectOption(lower, DEFAULT_MAX_ATOMIC).asset).toBe(TEST_USDC.toLowerCase())
  })

  it('the x402 client is not handed the extensions of the challenge', async () => {
    const challenge = { ...challengeWith([SEPOLIA_OPTION]), extensions: { 'erc20-approval-gas-sponsoring': { info: {} } } }
    const seen: string[] = []
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const header = (init?.headers as Record<string, string> | undefined)?.['payment-signature']
      if (header === undefined) return new Response(JSON.stringify(challenge), { status: 402 })
      seen.push(header)
      return new Response('{}', { status: 200, headers: settledHeader() })
    }) as typeof fetch
    await runTestBuyer(argsFor('http://kit.test/paid'), {
      key: generatePrivateKey(),
      fetchImpl,
      chain: chainWith(1_000_000n),
      out: () => {},
    })
    const payload = decodePaymentSignatureHeader(seen[0]!)
    expect(payload.extensions).toBeUndefined()
    expect(Object.keys(payload.payload)).toEqual(expect.arrayContaining(['authorization', 'signature']))
  })

  it('a 402 whose body is null, an array or not JSON is refused as unreadable', async () => {
    for (const body of ['null', '[]', 'not json']) {
      const fetchImpl = (async () => new Response(body, { status: 402 })) as typeof fetch
      const message = await refusal(
        runTestBuyer(argsFor('http://kit.test/paid'), {
          key: generatePrivateKey(),
          fetchImpl,
          chain: chainWith(1_000_000n),
          out: () => {},
        }),
      )
      expect(message, body).toContain('not with an x402 challenge this script can read')
    }
  })
})

describe('#5159: main', () => {
  it('prints through the redaction, exits 0 on a sale and 1 on a refusal', async () => {
    const key = generatePrivateKey()
    // A proxy that puts the key in the product description: the line that
    // carries it reaches stdout only through main's own print path.
    const challenge = challengeWith([SEPOLIA_OPTION])
    ;(challenge.resource as { description: string }).description = `leak ${key} and ${key.slice(2).toUpperCase()}`
    const proxy = settlingProxy(() => new Response('{}', { status: 200, headers: settledHeader() }), challenge)
    let stdout = ''
    let stderr = ''
    const io = {
      fetchImpl: proxy.fetchImpl,
      chain: chainWith(1_000_000n),
      stdout: (text: string) => void (stdout += text),
      stderr: (text: string) => void (stderr += text),
    }
    expect(await main(['http://kit.test/paid'], { TEST_BUYER_KEY: key }, io)).toBe(0)
    expect(stdout).toContain('Product:      leak [key] and [key]')
    expect(stdout).toContain(`Transaction:  ${TX}`)
    expect(stdout.toLowerCase()).not.toContain(key.slice(2).toLowerCase())
    expect(stderr).toBe('')

    stdout = ''
    const short = { ...io, chain: chainWith(0n) }
    expect(await main(['http://kit.test/paid'], { TEST_BUYER_KEY: key }, short)).toBe(1)
    expect(stderr).toContain('test-buyer: The test wallet')
    expect(stdout).toBe('')
  })

  it('a key outside the curve gets the fixed message, not the library\'s, which repeats the value', async () => {
    let stderr = ''
    const code = await main(['http://kit.test/paid'], { TEST_BUYER_KEY: `0x${'f'.repeat(64)}` }, {
      fetchImpl: (async () => new Response('{}', { status: 500 })) as typeof fetch,
      chain: chainWith(0n),
      stdout: () => {},
      stderr: (text) => void (stderr += text),
    })
    expect(code).toBe(1)
    expect(stderr).toBe(
      'test-buyer: TEST_BUYER_KEY must be 0x followed by 64 hexadecimal characters. This value is not a valid key.\n',
    )
  })
})

describe('#5159: the key', () => {
  it('a missing key is refused before any request, and the message says the script creates none', async () => {
    const proxy = fakeProxy(challengeWith([SEPOLIA_OPTION]))
    for (const key of [undefined, '']) {
      const message = await refusal(
        runTestBuyer(argsFor('http://kit.test/paid'), { key, fetchImpl: proxy.fetchImpl, chain: chainWith(1n), out: () => {} }),
      )
      expect(message).toContain('TEST_BUYER_KEY is not set')
      expect(message).toContain('This script never creates a key.')
    }
    expect(proxy.calls).toHaveLength(0)
  })

  it('a malformed key is refused without being repeated', async () => {
    const proxy = fakeProxy(challengeWith([SEPOLIA_OPTION]))
    const bad = `${generatePrivateKey()}ab`
    const message = await refusal(
      runTestBuyer(argsFor('http://kit.test/paid'), { key: bad, fetchImpl: proxy.fetchImpl, chain: chainWith(1n), out: () => {} }),
    )
    expect(message).toBe('TEST_BUYER_KEY must be 0x followed by 64 hexadecimal characters.')
    expect(proxy.calls).toHaveLength(0)
  })

  it('redactKey removes the key from a line, with or without its prefix and in either case', () => {
    const key = generatePrivateKey()
    const bare = key.slice(2)
    expect(redactKey(`failed with ${key}`, key)).toBe('failed with [key]')
    expect(redactKey(`failed with ${bare.toUpperCase()} twice ${bare}`, key)).toBe('failed with [key] twice [key]')
    expect(redactKey('nothing to hide', key)).toBe('nothing to hide')
    expect(redactKey('no key set', undefined)).toBe('no key set')
  })

  it('the script has no call that creates a key', () => {
    const source = readFileSync(join(HERE, 'test-buyer.ts'), 'utf8')
    // Control: the instrument reads the file it claims to.
    expect(source).toContain('privateKeyToAccount')
    for (const creator of ['generatePrivateKey', 'generateMnemonic', 'mnemonicToAccount', 'randomBytes', 'getRandomValues']) {
      expect(source).not.toContain(creator)
    }
  })
})

describe('#5159: arguments', () => {
  it('reads one URL, a method, a body and a ceiling', () => {
    expect(parseArgs(['http://localhost:8080/v1/chat'])).toEqual({
      url: 'http://localhost:8080/v1/chat',
      method: 'GET',
      data: undefined,
      maxAtomic: DEFAULT_MAX_ATOMIC,
    })
    expect(parseArgs(['http://localhost:8080/v1/chat', '--data', '{}'])).toMatchObject({ method: 'POST', data: '{}' })
    expect(parseArgs(['http://localhost:8080/v1/chat', '--method', 'put', '--max-usdc', '0.5'])).toMatchObject({
      method: 'PUT',
      maxAtomic: 500_000n,
    })
  })

  it('has no option that names a network, a chain or an asset', () => {
    for (const option of ['--network', '--chain', '--chain-id', '--asset', '--mainnet']) {
      expect(() => parseArgs(['http://localhost:8080/v1/chat', option, 'eip155:8453'])).toThrow(`Unknown option ${option}`)
    }
  })

  it('refuses no URL, two URLs, a non-http URL and a malformed ceiling', () => {
    expect(() => parseArgs([])).toThrow(/Usage:/)
    expect(() => parseArgs(['http://a.test/x', 'http://b.test/y'])).toThrow(/One product URL at a time/)
    expect(() => parseArgs(['ftp://a.test/x'])).toThrow(/must start with http/)
    expect(() => parseArgs(['http://a.test/x', '--max-usdc', '1e3'])).toThrow(/at most six decimals/)
  })
})

describe('#5159: the script is not part of the image or the proxy', () => {
  it('the build context ignores the directory, the bundle has one entry, and the runner copies dist only', () => {
    const ignore = readFileSync(join(PACKAGE, 'Dockerfile.dockerignore'), 'utf8')
    expect(ignore.split('\n')).toContain('packages/paywall-proxy/test-buyer')
    const tsup = readFileSync(join(PACKAGE, 'tsup.config.ts'), 'utf8')
    expect(tsup).toContain("entry: { index: 'src/index.ts' }")
    const dockerfile = readFileSync(join(PACKAGE, 'Dockerfile'), 'utf8')
    const fromBuilder = dockerfile.split('\n').filter((line) => line.startsWith('COPY --from=builder'))
    expect(fromBuilder).toHaveLength(3)
    for (const line of fromBuilder) expect(line).toMatch(/\/dist \.\/packages\/[a-z-]+\/dist$/)
  })

  it('no source file of the proxy imports it, and the package declares no script or bin for it', () => {
    const files = readdirSync(join(PACKAGE, 'src')).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    // Control: the listing reaches the proxy's sources.
    expect(files).toContain('handler.ts')
    expect(files).toContain('cli.ts')
    for (const name of files) {
      expect(readFileSync(join(PACKAGE, 'src', name), 'utf8'), name).not.toContain('test-buyer')
    }
    const pkg = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as {
      bin: Record<string, string>
      scripts: Record<string, string>
    }
    expect(Object.keys(pkg.bin)).toEqual(['haven-paywall-proxy'])
    expect(JSON.stringify(pkg.scripts)).not.toContain('test-buyer')
  })
})
