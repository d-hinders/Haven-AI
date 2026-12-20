/**
 * #5159: a test buyer for the merchant kit, so one person can see a first sale.
 *
 * Run by the merchant, from this repository, beside their own running proxy:
 *
 *   node --env-file=test-buyer.env packages/paywall-proxy/test-buyer/test-buyer.ts \
 *     http://localhost:8080/v1/chat --method POST --data '{"prompt":"hello"}'
 *
 * It pays ONE product ONCE on Base Sepolia with x402's own v2 exact EVM client
 * (`@x402/evm`, the version this repository pins), from a test wallet whose key
 * the merchant supplies in `TEST_BUYER_KEY`. The buyer is a wallet outside
 * Haven, so the payment is a sale and shows on the Sales page.
 *
 * What this file is NOT:
 * - It is not part of the kit's image. The Dockerfile copies `dist` only, the
 *   bundle's one entry is `src/index.ts`, and `Dockerfile.dockerignore` keeps
 *   this directory out of the build context.
 * - It is not a command of the proxy's CLI, and nothing under `src/` imports it.
 * - It never creates a key. It reads one setting and signs with it.
 *
 * The invariant (issue #5159, threat model): the script signs only for test
 * USDC on Base Sepolia. The network and the asset are constants below, not
 * settings. A challenge that names any other network or asset is refused before
 * anything is signed, and the client is registered for that one network.
 *
 * It imports nothing from `src/`, so Node 24 runs it as written (type
 * stripping); keep it to erasable TypeScript.
 */
import { x402Client } from '@x402/core/client'
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http'
import type { PaymentRequired, PaymentRequirements } from '@x402/core/types'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { createPublicClient, erc20Abi, formatUnits, http, parseUnits } from 'viem'
import type { Address, Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

/** Base Sepolia, and nothing else. Not a setting. */
export const TEST_NETWORK = 'eip155:84532'
export const TEST_CHAIN_ID = 84532
/** Circle's test USDC on Base Sepolia. Not a setting. */
export const TEST_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const USDC_DECIMALS = 6
/** The most one run pays unless `--max-usdc` says otherwise: 1 test USDC. */
export const DEFAULT_MAX_ATOMIC = 1_000_000n
const DEFAULT_RPC_URL = 'https://sepolia.base.org'
/** The longest validity window this script signs for, in seconds. */
export const MAX_TIMEOUT_SECONDS = 3600
const KEY_RE = /^0x[0-9a-fA-F]{64}$/
const TX_RE = /^0x[0-9a-fA-F]{64}$/
const KEY_FORMAT = 'TEST_BUYER_KEY must be 0x followed by 64 hexadecimal characters.'
const FAUCET_STEP =
  "Fund it by hand from a public Base Sepolia faucet, for example Circle's at https://faucet.circle.com " +
  '(choose USDC and Base Sepolia, and paste the address above). Haven funds nothing.'

/** A refusal the merchant can act on. Its message is printed as written. */
export class TestBuyerError extends Error {}

export interface TestBuyerArgs {
  url: string
  method: string
  data?: string
  maxAtomic: bigint
}

/** What the script reads from the chain: the network it is talking to, and one balance. */
export interface ChainRead {
  chainId(): Promise<number>
  usdcBalance(owner: Address): Promise<bigint>
}

export interface TestBuyerDeps {
  /** The value of `TEST_BUYER_KEY`. Never printed. */
  key: string | undefined
  fetchImpl: typeof fetch
  chain: ChainRead
  out: (line: string) => void
}

export interface TestBuyerResult {
  product: string
  amountAtomic: bigint
  payer: Address
  transaction: string | null
  status: number
}

const USAGE =
  'Usage: node --env-file=<file with TEST_BUYER_KEY> packages/paywall-proxy/test-buyer/test-buyer.ts ' +
  "<product url> [--method GET|POST|…] [--data '<json body>'] [--max-usdc <amount>]"

export function parseArgs(argv: string[]): TestBuyerArgs {
  let url: string | undefined
  let method: string | undefined
  let data: string | undefined
  let maxAtomic = DEFAULT_MAX_ATOMIC
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    const value = (): string => {
      const next = argv[i + 1]
      if (next === undefined) throw new TestBuyerError(`${arg} needs a value.\n${USAGE}`)
      i += 1
      return next
    }
    if (arg === '--method') method = value().toUpperCase()
    else if (arg === '--data') data = value()
    else if (arg === '--max-usdc') {
      const raw = value()
      if (!/^\d+(\.\d{1,6})?$/.test(raw)) {
        throw new TestBuyerError('--max-usdc is an amount of test USDC with at most six decimals, for example 0.5.')
      }
      maxAtomic = parseUnits(raw, USDC_DECIMALS)
    } else if (arg.startsWith('--')) throw new TestBuyerError(`Unknown option ${arg}.\n${USAGE}`)
    else if (url === undefined) url = arg
    else throw new TestBuyerError(`One product URL at a time: this script pays one product once.\n${USAGE}`)
  }
  if (url === undefined) throw new TestBuyerError(USAGE)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new TestBuyerError(`"${url}" is not a URL. Give the full address of one product route on your proxy.`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TestBuyerError('The product URL must start with http:// or https://.')
  }
  return { url: parsed.toString(), method: method ?? (data === undefined ? 'GET' : 'POST'), data, maxAtomic }
}

function usdc(atomic: bigint): string {
  return `${formatUnits(atomic, USDC_DECIMALS)} test USDC`
}

/**
 * The one option this script will sign, or a refusal. Every option of the
 * challenge must name Base Sepolia and its test USDC: a challenge that offers
 * anything else is not a Base Sepolia test deployment, and the script stops
 * rather than pick the option it likes.
 */
export function selectOption(challenge: PaymentRequired, maxAtomic: bigint): PaymentRequirements {
  if (challenge.x402Version !== 2) {
    throw new TestBuyerError(
      `The proxy's challenge is x402 version ${String(challenge.x402Version)}; this script pays version 2 only.`,
    )
  }
  const accepts = Array.isArray(challenge.accepts) ? challenge.accepts : []
  if (accepts.length === 0) throw new TestBuyerError("The proxy's challenge offers no payment option.")
  for (const option of accepts) {
    if (option.network !== TEST_NETWORK) {
      throw new TestBuyerError(
        `Refused: the proxy's challenge names the network ${String(option.network)}. ` +
          `This script pays on Base Sepolia (${TEST_NETWORK}) only, and no setting changes that.`,
      )
    }
    if (typeof option.asset !== 'string' || option.asset.toLowerCase() !== TEST_USDC.toLowerCase()) {
      throw new TestBuyerError(
        `Refused: the proxy's challenge names the asset ${String(option.asset)}. ` +
          `This script pays Base Sepolia test USDC (${TEST_USDC}) only, and no setting changes that.`,
      )
    }
  }
  const option = accepts.find((candidate) => candidate.scheme === 'exact')
  if (!option) throw new TestBuyerError("The proxy's challenge has no option with the scheme \"exact\".")
  if (!/^\d+$/.test(String(option.amount)) || BigInt(option.amount) <= 0n) {
    throw new TestBuyerError("The proxy's challenge carries no readable amount.")
  }
  // The x402 client picks how to sign from this field. Only the EIP-3009
  // authorization is signed here: it names one payee and one amount, and needs
  // no approval and no ETH.
  const method = (option.extra as Record<string, unknown> | undefined)?.assetTransferMethod
  if (method !== undefined && method !== 'eip3009') {
    throw new TestBuyerError(
      `Refused: the proxy's challenge asks for the transfer method ${String(method)}. ` +
        'This script signs an EIP-3009 authorization only.',
    )
  }
  if (
    !Number.isInteger(option.maxTimeoutSeconds) ||
    option.maxTimeoutSeconds <= 0 ||
    option.maxTimeoutSeconds > MAX_TIMEOUT_SECONDS
  ) {
    throw new TestBuyerError(
      `Refused: the proxy's challenge asks for a payment valid for ${String(option.maxTimeoutSeconds)} seconds. ` +
        `This script signs for at most ${MAX_TIMEOUT_SECONDS} seconds.`,
    )
  }
  const amount = BigInt(option.amount)
  if (amount > maxAtomic) {
    throw new TestBuyerError(
      `Refused: the price is ${usdc(amount)} and this run pays at most ${usdc(maxAtomic)}. ` +
        'Pass --max-usdc to raise the ceiling for one run.',
    )
  }
  return option
}

async function readChallenge(res: Response): Promise<PaymentRequired> {
  const header = res.headers.get('payment-required')
  let challenge: unknown
  try {
    challenge = header ? decodePaymentRequiredHeader(header) : await res.json()
  } catch {
    challenge = null
  }
  if (challenge === null || typeof challenge !== 'object' || Array.isArray(challenge)) {
    throw new TestBuyerError('The proxy answered 402, but not with an x402 challenge this script can read.')
  }
  return challenge as PaymentRequired
}

function requestInit(args: TestBuyerArgs, extra: Record<string, string> = {}): RequestInit {
  const headers: Record<string, string> = { ...extra }
  if (args.data !== undefined) headers['content-type'] = 'application/json'
  // Never follow a redirect: the challenge must come from the address given,
  // and the signed header goes to that address and no other.
  return { method: args.method, headers, body: args.data, redirect: 'manual' }
}

/** Pay one product once. Throws `TestBuyerError` for every refusal before or after the payment. */
export async function runTestBuyer(args: TestBuyerArgs, deps: TestBuyerDeps): Promise<TestBuyerResult> {
  const { fetchImpl, chain, out } = deps
  if (deps.key === undefined || deps.key === '') {
    throw new TestBuyerError(
      'TEST_BUYER_KEY is not set. Put the private key of a test wallet you made for this purpose in a file ' +
        'as TEST_BUYER_KEY=0x… and pass it with --env-file. This script never creates a key.',
    )
  }
  if (!KEY_RE.test(deps.key)) {
    // Never echo the value: a mistyped key is still a key.
    throw new TestBuyerError(KEY_FORMAT)
  }
  let account: ReturnType<typeof privateKeyToAccount>
  try {
    account = privateKeyToAccount(deps.key as Hex)
  } catch {
    // The library's own message repeats the value as a number.
    throw new TestBuyerError(`${KEY_FORMAT} This value is not a valid key.`)
  }

  let unpaid: Response
  try {
    unpaid = await fetchImpl(args.url, requestInit(args))
  } catch {
    throw new TestBuyerError(`Could not reach ${args.url}. Is the proxy running, and is this its address?`)
  }
  if (unpaid.status !== 402) {
    throw new TestBuyerError(
      `Expected the proxy to answer 402 to an unpaid request, and it answered ${unpaid.status}. ` +
        'Nothing was signed. Check that the URL is one of your product routes, with the method and body the ' +
        'product expects (--method, --data).',
    )
  }
  const challenge = await readChallenge(unpaid)
  const option = selectOption(challenge, args.maxAtomic)
  const amount = BigInt(option.amount)
  const product = challenge.resource?.description
    ? `${challenge.resource.description} (${challenge.resource.url})`
    : (challenge.resource?.url ?? args.url)

  let chainId: number
  let balance: bigint
  try {
    chainId = await chain.chainId()
    if (chainId !== TEST_CHAIN_ID) {
      throw new TestBuyerError(
        `Refused: the RPC endpoint is on chain ${chainId}, not Base Sepolia (${TEST_CHAIN_ID}). Nothing was signed.`,
      )
    }
    balance = await chain.usdcBalance(account.address)
  } catch (err) {
    if (err instanceof TestBuyerError) throw err
    throw new TestBuyerError(
      `Could not read the test wallet's balance on Base Sepolia, so nothing was signed. ` +
        'Try again, or set TEST_BUYER_RPC_URL to another Base Sepolia RPC endpoint.',
    )
  }
  if (balance < amount) {
    throw new TestBuyerError(
      `The test wallet ${account.address} holds ${usdc(balance)} and the price is ${usdc(amount)}, ` +
        `so it cannot pay. Nothing was signed. ${FAUCET_STEP}`,
    )
  }

  const client = new x402Client()
  registerExactEvmScheme(client, { signer: account, networks: [TEST_NETWORK] })
  // The client sees the one option that passed the checks above, and none of
  // the challenge's extensions.
  const payload = await client.createPaymentPayload({
    x402Version: challenge.x402Version,
    resource: challenge.resource,
    accepts: [option],
  })

  let paid: Response
  try {
    paid = await fetchImpl(args.url, requestInit(args, { 'payment-signature': encodePaymentSignatureHeader(payload) }))
  } catch {
    throw new TestBuyerError(
      'The paid request did not get an answer, so this script cannot tell whether the payment settled. ' +
        `Check the proxy's log and the balance of ${account.address} before running again.`,
    )
  }

  // A settlement counts only when the answer says so itself: success, on Base
  // Sepolia, with a transaction hash.
  let transaction: string | null = null
  let unsettled = ''
  // A redirect is never a settled answer, whatever headers it carries.
  const redirected = paid.status >= 300 && paid.status < 400
  const responseHeader = redirected ? null : paid.headers.get('payment-response')
  if (responseHeader) {
    try {
      const settled = decodePaymentResponseHeader(responseHeader)
      if (settled.success === true && settled.network === TEST_NETWORK && TX_RE.test(String(settled.transaction))) {
        transaction = settled.transaction
      } else {
        unsettled = ' Its payment response does not report a successful settlement on Base Sepolia.'
      }
    } catch {
      unsettled = ' Its payment response could not be read.'
    }
  }
  const text = await paid.text().catch(() => '')
  let answer: { error?: unknown; message?: unknown } = {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object') answer = parsed as { error?: unknown; message?: unknown }
  } catch {
    // not JSON: the upstream's own answer
  }

  if (transaction === null) {
    const error = typeof answer.error === 'string' ? answer.error : 'no error code'
    const message = typeof answer.message === 'string' ? ` ${answer.message}` : ''
    const outcome =
      redirected
        ? `It answered with a redirect, which this script does not follow. Check the proxy's log and the balance of ${account.address} before running again.`
        : // "No sale" is said only for a 4xx that carries an error code and no
          // payment response, which is taken as the proxy's own refusal. Anything else without a transaction (a 2xx or a bare
          // 4xx from something in front of the proxy, any 5xx) is not known.
          !(paid.status >= 400 && paid.status < 500 && typeof answer.error === 'string') || unsettled !== ''
          ? `It may not know yet whether the payment settled: check the proxy's log and the balance of ${account.address} before running again.`
          : 'No sale was made.'
    throw new TestBuyerError(
      `The proxy answered ${paid.status} (${error}) and named no settlement transaction.${unsettled}${message} ${outcome}`,
    )
  }

  out(`Product:      ${product}`)
  out(`Amount:       ${usdc(amount)} (${amount} atomic units), from ${account.address} to ${option.payTo}`)
  out(`Transaction:  ${transaction}`)
  out(`              https://sepolia.basescan.org/tx/${transaction}`)
  out(`Answer:       HTTP ${paid.status}`)
  if (typeof answer.error === 'string') {
    out(`              The payment settled, but the call was not delivered: the proxy answered "${answer.error}".`)
    out('              The proxy log says why.')
  }
  out('')
  out('This was your own test money, paid from a wallet outside Haven, and it counts as a sale:')
  out('it appears on your Sales page like a payment from any other buyer.')
  out('It did not come from a Haven agent. This run therefore did not check:')
  out('  - that your proxy is reachable at a public https address (a Haven agent pays only those);')
  out('  - that an agent with an open budget (no recipient pin) can pay you;')
  out("  - the funding leg from a Haven account to its agent's address.")
  out('See "A buyer for the first paid call" in the README before you announce the endpoint.')

  return { product, amountAtomic: amount, payer: account.address, transaction, status: paid.status }
}

/** Replace every spelling of the key in a line that is about to be printed. */
export function redactKey(line: string, key: string | undefined): string {
  if (!key) return line
  const bare = key.replace(/^0x/i, '')
  if (bare.length < 16) return line
  return line.replace(new RegExp(`(0x)?${bare.replace(/[^0-9a-zA-Z]/g, '')}`, 'gi'), '[key]')
}

function rpcChain(rpcUrl: string): ChainRead {
  const client = createPublicClient({ transport: http(rpcUrl) })
  return {
    chainId: () => client.getChainId(),
    usdcBalance: (owner) =>
      client.readContract({ address: TEST_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }),
  }
}

export interface MainIo {
  fetchImpl?: typeof fetch
  chain?: ChainRead
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, io: MainIo = {}): Promise<number> {
  const key = env.TEST_BUYER_KEY
  const stdout = io.stdout ?? ((text: string) => void process.stdout.write(text))
  const stderr = io.stderr ?? ((text: string) => void process.stderr.write(text))
  const print = (line: string): void => {
    stdout(`${redactKey(line, key)}\n`)
  }
  try {
    const args = parseArgs(argv)
    await runTestBuyer(args, {
      key,
      fetchImpl: io.fetchImpl ?? fetch,
      chain: io.chain ?? rpcChain(env.TEST_BUYER_RPC_URL || DEFAULT_RPC_URL),
      out: print,
    })
    return 0
  } catch (err) {
    const message =
      err instanceof TestBuyerError
        ? err.message
        : `Unexpected failure: ${err instanceof Error ? err.message : String(err)}`
    stderr(`${redactKey(`test-buyer: ${message}`, key)}\n`)
    return 1
  }
}

// True only when this file is the process's entry point, so importing it (the
// tests) never runs the CLI. Both paths are resolved before they are compared:
// Node resolves symlinks for a module's own URL and not for `process.argv[1]`,
// so an unresolved comparison is false through any symlink, and the script
// would exit 0 without running (#4776).
function isEntryPoint() {
  if (!process.argv[1]) return false
  try {
    const { realpathSync } = process.getBuiltinModule('node:fs')
    const { fileURLToPath } = process.getBuiltinModule('node:url')
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), process.env)
}
