/**
 * The pre-flight check (#5008): `node dist/index.js check`.
 *
 * Before any real traffic, it tells a developer whether the deployment will
 * work. It prints one line per check — `ok`, `fail`, `skipped` or
 * `not verified`, and a reason in words — and exits non-zero when any check
 * fails. It never prints a secret, and it never prints an error's `message`:
 * viem errors embed the URL and x402 errors embed a response excerpt, so every
 * line is built from an error's class and a status code only.
 *
 * The checks, and the code each one reuses rather than reimplements:
 *
 * 1. **Settings** — `loadConfig` (`config.ts`), the same refusal startup makes,
 *    with its `ConfigError.problems` printed one line each. When settings are
 *    invalid, checks 3–6 print `skipped (settings invalid)`; the products check
 *    still runs when `PRODUCTS_FILE` is set.
 * 2. **Products file** — `readProductsFile` (`products.ts`), with
 *    `ProductsFileError.problems`. #5130: the free routes it lists are checked
 *    against the configured upstreams and the no-path-parameters rule, and each
 *    is printed with its rate and whether its upstream carries the key.
 * 3. **RPC** — `eth_chainId` on the configured (or #5006-defaulted) node,
 *    compared with `config.chain.chainId`. A wrong chain fails; an unreachable
 *    node fails naming the host only, because a provider URL can embed a key.
 * 4. **Upstream** (#5108) — one authenticated `GET` to `UPSTREAM_CHECK_PATH` on
 *    `UPSTREAM_BASE_URL`, with the header `buildUpstreamHeaders` builds for a
 *    paid call, and the status classified by `classifyUpstreamStatus` — the live
 *    path's own rule — so the check and the live path cannot disagree. It is the
 *    only check that exercises the upstream, so a wrong or revoked
 *    `UPSTREAM_API_KEY` is named here instead of after a buyer has paid. A `GET`
 *    is chosen so the check never buys an inference call, and the response body
 *    is never read, so it can never be printed. `skipped` when the path is unset.
 *    The default upstream's line is `upstream`; each named upstream (#5126) has
 *    its own, `upstream <name>`, whose reasons name its own prefixed variable.
 * 5. **Coinbase key** — a local signing dry run (`preflightCdpSecret`,
 *    `merchant-payments/src/cdp.ts`, #5060), then `createCdpFacilitator` and one
 *    `getSupported()`, which `@coinbase/x402` signs a CDP JWT for. The dry run
 *    builds the same auth header with no network call, so a secret that cannot
 *    sign — the `.env.example` placeholder, or well-formed junk — fails locally
 *    and is named for what it is. Builder check (#5008): CDP answers a
 *    well-formed but wrong key with 401 on `GET …/supported`, so a success here
 *    is an authenticated success. The check also confirms the facilitator lists
 *    `exact` on the configured network.
 * 6. **Sales key** — `POST {HAVEN_SALES_URL}/merchant/sales` with the key and
 *    the body `{}`. The route's auth runs as an `onRequest` hook, before
 *    Fastify's schema validation, so an invalid key answers 401 and a valid one
 *    answers 400 `invalid_request` — the key was accepted and nothing was
 *    written. `packages/backend/src/routes/__tests__/merchant-sales.db.test.ts` pins that
 *    ordering, so a future reordering turns red there and not on a merchant's
 *    machine.
 * 7. **Store and outbox** — `openSqliteConsumedPaymentStore` is not read-only
 *    (it creates the file and schema and clears reservation hashes), so `check`
 *    does not open the store with it. It checks that `PAYMENTS_DB`'s directory
 *    exists and is writable, and, when the file exists, that it can take and
 *    release the same exclusive lock. A held lock fails with the one-process
 *    rule `report-sale` follows. A missing file reports `ok (will be created at
 *    <path>)`, so a mistyped path is visible and no ledger is created there.
 *    The outbox gets the same directory check, and its depth is read when the
 *    file exists — never replayed, never changed.
 *
 * `check` makes no call that can move money or settle: no verify, no settle, no
 * sale record, and the upstream probe is a `GET` that buys nothing. It runs with
 * the proxy stopped and does not replace `/healthz`, which stays the running
 * proxy's readiness probe.
 */
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { createPublicClient, http } from 'viem'
import {
  CDP_SECRET_CANNOT_SIGN,
  CdpSecretError,
  createCdpFacilitator,
  preflightCdpSecret,
  type CdpFacilitator,
  type SaleReportOutcome,
} from '@haven_ai/merchant-payments'
import { ConfigError, DEFAULT_UPSTREAM, loadConfig, type ProxyConfig, type UpstreamConfig } from './config.js'
import { buildUpstreamHeaders, classifyUpstreamStatus, upstreamUrl } from './forward.js'
import {
  assertFreeRoutesConfigured,
  assertRoutesNotReserved,
  assertUpstreamsConfigured,
  readProductsFile,
  ProductsFileError,
} from './products.js'
import { probeSalesKey, SALES_KEY_PROBE_TIMEOUT_MS } from './sales-key.js'
import { openSalesOutbox } from './sales-outbox.js'
import type { SalesSettings } from './sales.js'
import { StoreLockedError } from './sqlite-store.js'

// Loaded through `require`, as `sqlite-store.ts` does: the bundler rewrites a
// bare `node:sqlite` import to `sqlite`, which does not exist.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

/** One check's answer: `ok`, `fail`, `skipped` or `not verified`, and why. */
export type CheckStatus = 'ok' | 'fail' | 'skipped' | 'not verified'

export interface CheckLine {
  /** The check's name, as the line prints it. */
  name: string
  status: CheckStatus
  /** The reason in words. Never a secret, never an error's message. */
  reason: string
  /** Extra lines printed under this one: a `ConfigError`'s or `ProductsFileError`'s problems. */
  details?: readonly string[]
}

export interface CheckReport {
  lines: readonly CheckLine[]
  /** 1 when any check failed, 0 otherwise. `skipped` and `not verified` do not fail. */
  exitCode: number
}

/** The names, in the order they print. */
export const CHECK_NAMES = ['settings', 'products', 'rpc', 'upstream', 'coinbase key', 'sales key', 'store', 'outbox'] as const

/** The checks that need a valid configuration, and so print `skipped (settings invalid)`. */
const NEEDS_SETTINGS = ['rpc', 'upstream', 'coinbase key', 'sales key', 'store', 'outbox'] as const

/** One RPC read's deadline. A node that cannot answer `eth_chainId` in this is unreachable. */
export const RPC_CHECK_TIMEOUT_MS = 10_000
/** One upstream probe's deadline. A `GET` that cannot answer in this is unreachable. */
export const UPSTREAM_CHECK_TIMEOUT_MS = 10_000
/** One facilitator call's deadline. `getSupported`'s own default is 90 s; `check` is a pre-flight. */
export const FACILITATOR_CHECK_TIMEOUT_MS = 15_000
/** One Sales probe's deadline: the running proxy's startup probe uses the same one (`sales-key.ts`). */
export const SALES_CHECK_TIMEOUT_MS = SALES_KEY_PROBE_TIMEOUT_MS

export interface CheckDeps {
  /** Builds the facilitator. Tests inject a fake; the real one is built from the credentials. */
  createFacilitator?: (credentials: { apiKeyId: string; apiKeySecret: string }) => Promise<CdpFacilitator>
  /**
   * #5060: the local signing dry run, before `getSupported`. Tests inject a
   * fake; the real one signs a CDP JWT with no network call.
   */
  preflight?: (credentials: { apiKeyId: string; apiKeySecret: string }) => Promise<void>
  /** Reads `eth_chainId`. Tests inject a fake; the real one is a viem client. */
  readChainId?: (rpcUrl: string) => Promise<number>
  /** The `fetch` both network probes use: the Sales probe and the upstream check. Tests inject a fake. */
  fetch?: typeof fetch
  /** Where the lines go. Default `console.log`. */
  print?: (line: string) => void
}

/** `name: status (reason)`, or `name: status` when there is no reason. */
export function formatCheckLine(line: CheckLine): string {
  return line.reason === '' ? `${line.name}: ${line.status}` : `${line.name}: ${line.status} (${line.reason})`
}

/** The lines `check` prints, in order: each check's line, then its details indented. */
export function formatCheckReport(report: CheckReport): string[] {
  const out: string[] = []
  for (const line of report.lines) {
    out.push(formatCheckLine(line))
    for (const detail of line.details ?? []) out.push(`  ${detail}`)
  }
  return out
}

/** The facilitator's host, named in the hint when it does not answer (`merchant-payments/src/cdp.ts`). */
const CDP_FACILITATOR_HOST_FOR_CHECK = 'api.cdp.coinbase.com'

/** An error's class only: a driver or transport message is not ours to print next to a key. */
function errorName(err: unknown): string {
  return err instanceof Error && err.name ? err.name : 'UnknownError'
}

/** The host of a URL, and nothing else: a provider URL can embed a key in its path or userinfo. */
function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    return parsed.host
  } catch {
    return undefined
  }
}

/**
 * The status a facilitator HTTP error carries in its message
 * (`Facilitator getSupported failed (401): …`). Only the number is read; the
 * message itself is never printed, because it embeds a response excerpt.
 */
function facilitatorStatus(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined
  const match = /failed \((\d{3})\)/.exec(err.message)
  return match ? Number(match[1]) : undefined
}

/** Why a directory cannot hold a file, or `undefined` when it can. */
function directoryProblem(dir: string): string | undefined {
  let stats
  try {
    stats = statSync(dir)
  } catch {
    return `the directory ${dir} does not exist`
  }
  if (!stats.isDirectory()) return `${dir} is not a directory`
  try {
    accessSync(dir, constants.W_OK)
  } catch {
    return `the directory ${dir} is not writable`
  }
  return undefined
}

/** `sqlite-store.ts`'s busy rule, kept here because `check` must not open the store with its opener. */
function isBusy(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { errcode?: number }).errcode
  return code === 5 || code === 6 || /database is locked|SQLITE_BUSY/i.test(err.message)
}

/**
 * Take and release the same exclusive lock `openSqliteConsumedPaymentStore`
 * takes at startup, without creating the file, the schema or clearing a
 * reservation hash. A running proxy holds the lock, so this fails with
 * `StoreLockedError` — the one-process rule `report-sale` follows.
 */
function probeExclusiveLock(path: string): void {
  let db: InstanceType<typeof DatabaseSync> | undefined
  try {
    db = new DatabaseSync(path)
    db.exec('PRAGMA locking_mode=EXCLUSIVE')
    // The startup write's lock, without the write: takes it now, or fails with SQLITE_BUSY.
    db.exec('BEGIN EXCLUSIVE')
    db.exec('COMMIT')
  } catch (err) {
    if (isBusy(err)) throw new StoreLockedError()
    throw err
  } finally {
    try {
      db?.close()
    } catch {
      // already unusable
    }
  }
}

/** The default `eth_chainId` read: one viem client, no retries, a short deadline. */
async function readChainId(rpcUrl: string): Promise<number> {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: RPC_CHECK_TIMEOUT_MS, retryCount: 0 }) })
  return client.getChainId()
}

/** Check 1: the same `loadConfig` startup calls, with its problems printed one line each. */
function checkSettings(env: Readonly<Record<string, string | undefined>>): {
  line: CheckLine
  config?: ProxyConfig
} {
  try {
    return { line: { name: 'settings', status: 'ok', reason: '' }, config: loadConfig(env) }
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err
    const count = err.problems.length
    return {
      line: {
        name: 'settings',
        status: 'fail',
        reason: `${count} problem${count === 1 ? '' : 's'}`,
        details: err.problems,
      },
    }
  }
}

/** Check 2: the same `readProductsFile` startup calls. Runs whenever `PRODUCTS_FILE` is set. */
function checkProducts(env: Readonly<Record<string, string | undefined>>, config?: ProxyConfig): CheckLine {
  const path = env.PRODUCTS_FILE?.trim()
  if (!path) return { name: 'products', status: 'skipped', reason: 'PRODUCTS_FILE is not set' }
  try {
    const file = readProductsFile(path)
    // #5126, #5130: the same refusals startup makes, when the settings are valid enough to know the upstreams.
    if (config !== undefined) {
      assertUpstreamsConfigured(file.products, Object.keys(config.upstreams), file.freeRoutes)
      assertFreeRoutesConfigured(file.freeRoutes, config.upstreams)
      // #5149: the same answer startup gives, on the served path (BASE_PATH + route).
      assertRoutesNotReserved(file.products, file.freeRoutes, config.basePath, config.listingProof?.path)
    }
    const ids = file.products.map((product) => product.id).join(', ')
    const freeCount = file.freeRoutes.length
    // #5130: each free route with its rate and whether its upstream carries the key.
    const details = file.freeRoutes.map((free) => {
      const name = free.upstream ?? 'default'
      const upstream = config?.upstreams[name]
      const auth = upstream === undefined ? 'is not configured' : upstream.auth === 'none' ? 'carries no key' : 'carries the key'
      return `free route "${free.route}": ${free.ratePerMinute} a minute, upstream "${name}" ${auth}`
    })
    return {
      name: 'products',
      status: 'ok',
      reason: `${file.products.length} product${file.products.length === 1 ? '' : 's'}: ${ids}${freeCount > 0 ? `; ${freeCount} free route${freeCount === 1 ? '' : 's'}` : ''}`,
      ...(details.length > 0 ? { details } : {}),
    }
  } catch (err) {
    if (!(err instanceof ProductsFileError)) throw err
    const count = err.problems.length
    return {
      name: 'products',
      status: 'fail',
      reason: `${count} problem${count === 1 ? '' : 's'}`,
      details: err.problems,
    }
  }
}

/** Check 3: `eth_chainId` against the configured chain. The host only, never the URL. */
async function checkRpc(config: ProxyConfig, read: (rpcUrl: string) => Promise<number>): Promise<CheckLine> {
  const host = hostOf(config.rpcUrl)
  if (host === undefined) return { name: 'rpc', status: 'fail', reason: 'RPC_URL is not an http(s) URL' }
  try {
    const chainId = await read(config.rpcUrl)
    if (chainId !== config.chain.chainId) {
      return {
        name: 'rpc',
        status: 'fail',
        reason: `the node at ${host} reports chain ${chainId}, not ${config.chain.chainId}; RPC_URL points at another network's node`,
      }
    }
    return { name: 'rpc', status: 'ok', reason: `${config.chain.network} at ${host}` }
  } catch (err) {
    // #5153: the class, then a sentence the kit wrote. The error's message is never printed.
    const next = config.rpcUrlDefault
      ? 'the public default node may be down or unreachable from this machine; set RPC_URL to your own Base Sepolia provider'
      : 'check that RPC_URL is reachable from this machine, or leave it unset to use the public default'
    return { name: 'rpc', status: 'fail', reason: `the node at ${host} did not answer (${errorName(err)}); ${next}` }
  }
}

/** The prefix an upstream's settings carry: `UPSTREAM_` for `default`, `UPSTREAM_<NAME>_` for a named one. */
function upstreamPrefix(name: string): string {
  return name === DEFAULT_UPSTREAM ? 'UPSTREAM_' : `UPSTREAM_${name.toUpperCase()}_`
}

/**
 * Check 4 (#5108): one authenticated `GET` to an upstream's check path. The
 * body is never read. The `default` upstream's line is named
 * `upstream`, as it always was; a named upstream's (#5126) is
 * `upstream <name>`, so a failure says which upstream and which variable.
 */
async function checkUpstream(name: string, upstream: UpstreamConfig, label: string, doFetch: typeof fetch): Promise<CheckLine> {
  const prefix = upstreamPrefix(name)
  const path = upstream.checkPath
  if (path === undefined) {
    return { name: label, status: 'skipped', reason: `${prefix}CHECK_PATH is not set` }
  }
  const host = hostOf(upstream.baseUrl.href) ?? `${prefix}BASE_URL`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_CHECK_TIMEOUT_MS)
  try {
    const response = await doFetch(upstreamUrl(upstream, path, ''), {
      method: 'GET',
      // The same header a paid call carries, built by the same function. With
      // `<prefix>AUTH=none` it carries none, and the line proves reachability.
      headers: buildUpstreamHeaders({}, upstream),
      // A 3xx is not followed, as on the live path: it is reported as the status it is.
      redirect: 'manual',
      signal: controller.signal,
    })
    const status = response.status
    // The body is never read, so it can never be printed.
    void response.body?.cancel().catch(() => undefined)
    const classification = classifyUpstreamStatus(status)
    if (classification === 'auth_refused' || classification === 'payment_required') {
      // #5154: a 402 is the upstream asking the merchant for payment, not a
      // wrong key, so the line says which.
      const what =
        classification === 'payment_required'
          ? 'asked for payment'
          : upstream.auth === 'none'
            ? 'refused a call without a key'
            : 'refused the key'
      return {
        name: label,
        status: 'fail',
        reason: `the upstream at ${host} ${what} (${status})`,
      }
    }
    if (classification === 'failed') {
      return { name: label, status: 'fail', reason: `the upstream at ${host} answered ${status}` }
    }
    if (status < 200 || status >= 300) {
      // `classifyUpstreamStatus` calls a 3xx or a buyer-side 4xx delivered, because
      // the live path wraps it for the buyer. For a pre-flight it means the path
      // is not the cheap endpoint the merchant named.
      return {
        name: label,
        status: 'fail',
        reason: `the upstream at ${host} answered ${status} to GET ${path}; check ${prefix}CHECK_PATH`,
      }
    }
    return { name: label, status: 'ok', reason: `GET ${path} at ${host} answered ${status}` }
  } catch (err) {
    return {
      name: label,
      status: 'fail',
      reason: `the upstream at ${host} did not answer (${errorName(err)}); check that ${prefix}BASE_URL is reachable from this machine and answers ${path} within ${UPSTREAM_CHECK_TIMEOUT_MS / 1000} s`,
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Check 5: the local signing dry run, then one authenticated `getSupported()`, and `exact` on the configured network. */
async function checkCoinbaseKey(
  config: ProxyConfig,
  build: (credentials: { apiKeyId: string; apiKeySecret: string }) => Promise<CdpFacilitator>,
  preflight: (credentials: { apiKeyId: string; apiKeySecret: string }) => Promise<void>,
): Promise<CheckLine> {
  // #5060: the dry run first. It makes no network call, and it catches both the
  // `.env.example` placeholder and well-formed junk, which a format check misses.
  try {
    await preflight(config.cdp)
  } catch (err) {
    return {
      name: 'coinbase key',
      status: 'fail',
      reason:
        err instanceof CdpSecretError
          ? err.message
          : `CDP_API_KEY_SECRET cannot sign a request (${errorName(err)}); paste the secret again from the Coinbase Developer Platform, whole`,
    }
  }
  let facilitator: CdpFacilitator
  try {
    facilitator = await build(config.cdp)
  } catch (err) {
    // A malformed secret fails here, during JWT signing, with no network call.
    return {
      name: 'coinbase key',
      status: 'fail',
      reason: `the Coinbase client could not be built (${errorName(err)}); check CDP_API_KEY_ID and CDP_API_KEY_SECRET against the key in the Coinbase Developer Platform`,
    }
  }
  if (typeof facilitator.getSupported !== 'function') {
    return {
      name: 'coinbase key',
      status: 'not verified',
      reason: 'the facilitator client has no getSupported, so the key was not exercised',
    }
  }
  try {
    const supported = await facilitator.getSupported()
    const exact = supported.kinds.some(
      (kind) => kind.scheme === 'exact' && kind.network === config.chain.network,
    )
    if (!exact) {
      return {
        name: 'coinbase key',
        status: 'fail',
        reason: `the facilitator does not list exact on ${config.chain.network}`,
      }
    }
    return { name: 'coinbase key', status: 'ok', reason: `exact on ${config.chain.network}` }
  } catch (err) {
    const status = facilitatorStatus(err)
    if (status === 401 || status === 403) {
      return { name: 'coinbase key', status: 'fail', reason: `the facilitator refused the key (${status})` }
    }
    if (status !== undefined) {
      return { name: 'coinbase key', status: 'fail', reason: `the facilitator answered ${status}` }
    }
    if (err instanceof Error && err.name === 'UserInputValidationError') {
      // #5060: the same case as the dry run's, for a client that signs lazily.
      return { name: 'coinbase key', status: 'fail', reason: CDP_SECRET_CANNOT_SIGN }
    }
    return {
      name: 'coinbase key',
      status: 'fail',
      reason: `the facilitator did not answer (${errorName(err)}); check that this machine can reach ${CDP_FACILITATOR_HOST_FOR_CHECK} over HTTPS`,
    }
  }
}

/**
 * Check 6: `POST {HAVEN_SALES_URL}/merchant/sales` with the key and the body
 * `{}`, through the probe the running proxy also makes at startup (#5153,
 * `sales-key.ts`). Auth runs before validation, so 401 is a refused key and 400
 * with Haven's `error_code` is an accepted key. Nothing is written either way.
 */
async function checkSalesKey(settings: SalesSettings, doFetch: typeof fetch): Promise<CheckLine> {
  const answer = await probeSalesKey(settings, doFetch, SALES_CHECK_TIMEOUT_MS)
  return { name: 'sales key', status: answer.checkStatus, reason: answer.reason }
}

/** Check 7a: the store's directory, and the exclusive lock when the file already exists. */
function checkStore(path: string): CheckLine {
  const problem = directoryProblem(dirname(path))
  if (problem !== undefined) return { name: 'store', status: 'fail', reason: problem }
  if (!existsSync(path)) return { name: 'store', status: 'ok', reason: `will be created at ${path}` }
  try {
    probeExclusiveLock(path)
    return { name: 'store', status: 'ok', reason: `the file at ${path} can take the exclusive lock` }
  } catch (err) {
    if (err instanceof StoreLockedError) {
      return { name: 'store', status: 'fail', reason: 'in use by a running proxy; stop it first' }
    }
    return {
      name: 'store',
      status: 'fail',
      reason: `the file at ${path} could not be opened (${errorName(err)}); it may not be a payments store, or this user may not be allowed to read and write it`,
    }
  }
}

/** Check 7b: the outbox's directory, and its depth when the file already exists. */
function checkOutbox(path: string): CheckLine {
  const problem = directoryProblem(dirname(path))
  if (problem !== undefined) return { name: 'outbox', status: 'fail', reason: problem }
  if (!existsSync(path)) return { name: 'outbox', status: 'ok', reason: `will be created at ${path}` }
  try {
    // #5153: the outbox treats a file it cannot read as empty, so `check` asks
    // first: a path that is not a file, or a file this user cannot read, is not
    // an empty outbox.
    if (!statSync(path).isFile()) return { name: 'outbox', status: 'fail', reason: `${path} is not a file` }
    accessSync(path, constants.R_OK)
    // Opening the outbox only reads it; `queue`, `release`, `remove` and
    // `replay` are what write, and `check` calls none of them. The `send` below
    // is never reached.
    const outbox = openSalesOutbox({
      path,
      send: async (): Promise<SaleReportOutcome> => ({ outcome: 'gave_up', status: null, code: null, attempts: 0 }),
      log: () => {},
    })
    const depth = outbox.depth()
    return {
      name: 'outbox',
      status: 'ok',
      reason: depth === 0 ? `empty at ${path}` : `${depth} record${depth === 1 ? '' : 's'} waiting at ${path}`,
    }
  } catch (err) {
    return {
      name: 'outbox',
      status: 'fail',
      reason: `the file at ${path} could not be read (${errorName(err)}); it may be damaged, or this user may not be allowed to read it`,
    }
  }
}

/** Every check, in order. Never throws: each check answers with its own line. */
export async function runChecks(
  env: Readonly<Record<string, string | undefined>>,
  deps: CheckDeps = {},
): Promise<CheckReport> {
  const lines: CheckLine[] = []
  const { line: settingsLine, config } = checkSettings(env)
  lines.push(settingsLine)
  lines.push(checkProducts(env, config))

  if (config === undefined) {
    for (const name of NEEDS_SETTINGS) {
      lines.push({ name, status: 'skipped', reason: 'settings invalid' })
    }
  } else {
    const read = deps.readChainId ?? readChainId
    const build =
      deps.createFacilitator ??
      ((credentials: { apiKeyId: string; apiKeySecret: string }) =>
        createCdpFacilitator(credentials, { timeoutMs: FACILITATOR_CHECK_TIMEOUT_MS }))
    const preflight = deps.preflight ?? preflightCdpSecret
    const doFetch = deps.fetch ?? fetch

    lines.push(await checkRpc(config, read))
    // #5126: one line per configured upstream, in config order.
    const upstreamNames = Object.keys(config.upstreams)
    for (const name of upstreamNames) {
      lines.push(await checkUpstream(name, config.upstreams[name]!, name === DEFAULT_UPSTREAM ? 'upstream' : `upstream ${name}`, doFetch))
    }
    lines.push(
      // #5160: preview takes no payment, so there is no Coinbase key to check.
      // The line is `skipped` with the reason, and every other check still runs
      // and still fails the command.
      config.preview
        ? { name: 'coinbase key', status: 'skipped', reason: 'PREVIEW=on: preview takes no payment, so it needs no Coinbase key' }
        : await checkCoinbaseKey(config, build, preflight),
    )
    // #5161: a line only when version 1 is on, so the report of a deployment
    // that never set it is unchanged. It checks nothing: it says what the
    // setting does, because it changes what every unpaid caller receives.
    if (config.x402V1) {
      lines.push({
        name: 'x402 version 1',
        status: 'ok',
        reason: 'X402_V1=on: version 1 clients can pay, and the JSON body of a 402 carries the version 1 challenge',
      })
    }
    lines.push(
      config.sales === undefined
        ? { name: 'sales key', status: 'skipped', reason: 'HAVEN_MERCHANT_KEY is not set' }
        : await checkSalesKey(config.sales, doFetch),
    )
    lines.push(checkStore(config.paymentsDb))
    lines.push(
      config.sales === undefined
        ? { name: 'outbox', status: 'skipped', reason: 'HAVEN_MERCHANT_KEY is not set' }
        : checkOutbox(config.sales.outboxPath),
    )
  }

  return { lines, exitCode: lines.some((line) => line.status === 'fail') ? 1 : 0 }
}

/**
 * #5156: `check --products` — the settings and products lines only. It opens no
 * store and makes no network call, so it runs beside a proxy that holds the
 * store, and answers whether an edited products file would be accepted with
 * these settings.
 */
export function runProductsCheck(env: Readonly<Record<string, string | undefined>>): CheckReport {
  const { line: settingsLine, config } = checkSettings(env)
  const lines = [settingsLine, checkProducts(env, config)]
  return { lines, exitCode: lines.some((line) => line.status === 'fail') ? 1 : 0 }
}

/**
 * `node dist/index.js check`. Prints one line per check and returns the process
 * exit code: 1 when any check failed, 0 otherwise, 2 for an argument it does
 * not take. `check --products` runs `runProductsCheck` instead.
 */
export async function runCheckCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  deps: CheckDeps = {},
): Promise<number> {
  const productsOnly = args.length === 1 && args[0] === '--products'
  if (args.length > 0 && !productsOnly) {
    console.error('check takes no arguments, or --products.')
    return 2
  }
  const print = deps.print ?? ((line: string) => console.log(line))
  const report = productsOnly ? runProductsCheck(env) : await runChecks(env, deps)
  for (const line of formatCheckReport(report)) print(line)
  return report.exitCode
}
