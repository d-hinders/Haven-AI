/**
 * Starting the proxy: read the environment once, validate everything, open the
 * payments database (refusing to start when another process holds it), build
 * the Coinbase facilitator client and the chain reader, then listen. Any
 * problem is reported by name, never by secret value, and the process does not
 * come up half-configured.
 */
import { statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import {
  CDP_ACCEPTANCE_BOUND_SECONDS,
  CdpSecretError,
  createCdpChainReader,
  createCdpFacilitator,
  createViemChainReadClient,
  preflightCdpSecret,
  reportSale,
  type CdpSettlementConfig,
  type SaleRecord,
  type SaleReportOutcome,
} from '@haven_ai/merchant-payments'
import { buildVersion } from './build.js'
import { ConfigError, loadConfig, secretValues, upstreamFor, type ProxyConfig } from './config.js'
import { createProxyHandler } from './handler.js'
import type { LimitSettings } from './limits.js'
import { createLogger, installConsoleRedaction, type LogFn } from './log.js'
import { assertFreeRoutesConfigured, assertRoutesNotReserved, assertUpstreamsConfigured, readProductsFile, type FreeRoute, type Product } from './products.js'
import { createSalesReporter, type SalesReporter } from './sales.js'
import { createSalesKeyTracker, probeSalesKey, SALES_KEY_STATE_TEXT, type SalesKeyTracker } from './sales-key.js'
import { openSalesOutbox, type SalesOutbox } from './sales-outbox.js'
import { openSqliteConsumedPaymentStore, type SqliteConsumedPaymentStore } from './sqlite-store.js'
import { createUnpaidTrace, UNPAID_TRACE_WINDOW_MS } from './unpaid-trace.js'

export interface RunningProxy {
  server: Server
  config: ProxyConfig
  products: readonly Product[]
  /** #5130: the routes the proxy forwards without a payment. */
  freeRoutes: readonly FreeRoute[]
  store: SqliteConsumedPaymentStore
  /** The sales reporter, present only when reporting is on (§5). */
  sales?: SalesReporter
  /** #5153: what Haven has said about the Sales key, present only when reporting is on. */
  salesKey?: SalesKeyTracker
  /** #5153: resolves when the startup Sales-key probe has answered (tests). */
  salesKeyProbed?: Promise<void>
  port: number
  close(): Promise<void>
}

export interface StartOverrides {
  /** Tests inject the facilitator and the chain reader; the real ones are built from the credentials and RPC URL. */
  cdp?: CdpSettlementConfig
  fetchImpl?: typeof fetch
  log?: LogFn
  settleResolveMs?: number
  settlePollMs?: number
  /** Tests only: a holder deadline shorter than the config allows. */
  reservationDeadlineMs?: number
  /** Tests only: the deployed proxy uses the design's limits (§7). */
  limits?: Partial<LimitSettings>
  now?: () => Date
  /** Tests only: the reporter's resend waits (§5's 1 s, 4 s and 16 s in the deployment). */
  salesRetryDelaysMs?: readonly number[]
  /** Tests only: one attempt's limit before it counts as a timeout. */
  salesAttemptTimeoutMs?: number
  /** Tests only: the outbox's replay base interval (§5's 60 s in the deployment; the wait doubles from it, capped at one hour). */
  salesOutboxReplayMs?: number
  /** Tests only: the unpaid trace's window (one minute in the deployment). */
  unpaidTraceWindowMs?: number
  /** Tests only: the Sales-key probe's `fetch`. The deployment uses the global one, as the reporter does. */
  salesFetch?: typeof fetch
}

/**
 * The startup line's upstream fields. `upstream_auth` is the default upstream's
 * auth mode, as it always was, and is omitted when `UPSTREAMS` is set and no
 * default is configured. `upstreams` is the list of `UPSTREAMS` names, only when
 * `UPSTREAMS` is set: never a key, a host or a path (#5126).
 */
export function startupUpstreamFields(config: Pick<ProxyConfig, 'upstreams'>): Record<string, unknown> {
  const names = Object.keys(config.upstreams).filter((name) => name !== 'default')
  return {
    ...(config.upstreams.default !== undefined ? { upstream_auth: config.upstreams.default.auth } : {}),
    ...(names.length > 0 ? { upstreams: names } : {}),
  }
}

/**
 * #5130: the startup line's free-route fields: each route as listed, its rate,
 * and whether its upstream carries the merchant's key. Never a key, a host or a
 * path. Omitted when the products file lists no free route.
 */
export function startupFreeRouteFields(
  config: Pick<ProxyConfig, 'upstreams'>,
  freeRoutes: readonly FreeRoute[],
): Record<string, unknown> {
  if (freeRoutes.length === 0) return {}
  return {
    free_routes: freeRoutes.map((free) => ({
      route: free.route,
      rate_per_minute: free.ratePerMinute,
      upstream_auth: upstreamFor(config, free).auth,
    })),
  }
}

export async function startProxy(env: Readonly<Record<string, string | undefined>>, overrides: StartOverrides = {}): Promise<RunningProxy> {
  const config = loadConfig(env)
  // #5060: a Coinbase secret that cannot sign refuses startup, before the store
  // is opened or the port is bound. The dry run builds one auth header locally,
  // with no network call, and its problem joins the same refusal message.
  try {
    await preflightCdpSecret(config.cdp)
  } catch (err) {
    if (err instanceof CdpSecretError) throw new ConfigError([err.message])
    throw err
  }
  const productsFile = readProductsFile(config.productsFile)
  const products = productsFile.products
  const freeRoutes = productsFile.freeRoutes
  // #5126, #5130: every product's and free route's upstream must be configured,
  // or startup refuses.
  assertUpstreamsConfigured(products, Object.keys(config.upstreams), freeRoutes)
  // #5130: a free route on a keyed upstream may not carry a path parameter.
  assertFreeRoutesConfigured(freeRoutes, config.upstreams)
  // #5149: a GET route served at /healthz or the discovery path would never
  // be reached. Refused here, before the store is opened, so a refused start
  // leaves no payments file behind.
  assertRoutesNotReserved(products, freeRoutes, config.basePath)
  const updated = productsFileUpdatedAt(config.productsFile)
  const log = overrides.log ?? createLogger(secretValues(config))
  const restoreConsole = installConsoleRedaction(secretValues(config))

  let store: SqliteConsumedPaymentStore
  try {
    store = openSqliteConsumedPaymentStore(config.paymentsDb, { takeoverAfterMs: config.upstreamTimeoutMs + 30_000 })
  } catch (err) {
    restoreConsole()
    throw err
  }
  let outbox: SalesOutbox | undefined
  let traceTimer: ReturnType<typeof setInterval> | undefined
  try {
    const cdp: CdpSettlementConfig = overrides.cdp ?? {
      facilitator: await createCdpFacilitator(config.cdp),
      chain: createCdpChainReader(createViemChainReadClient(config.rpcUrl, config.chain.chainId), {
        usdcAddress: config.chain.usdcAddress,
        // #5132: the kit accepts a signed window longer than the demo
        // merchant's, because it bounds the recovery search from the same
        // forward-validity bound it enforces at acceptance.
        acceptanceBoundSeconds: CDP_ACCEPTANCE_BOUND_SECONDS,
      }),
    }
    // §5, §12: the sales reporter and its outbox, only when a merchant key is
    // configured. The outbox's own attempt is the core reporter with no inline
    // resends, so the outbox's cadence is the retry: it replays every 60 s at
    // first, then at growing intervals capped at one hour, and keeps a record
    // until it is 24 hours old (#5128).
    let sales: SalesReporter | undefined
    // #5153: what Haven says about the key. It starts at `not verified`, is set
    // by one probe after startup, and then follows each sale report Haven
    // answers about the key (first deliveries and outbox replays alike).
    const salesKey = config.sales !== undefined ? createSalesKeyTracker(log) : undefined
    if (config.sales !== undefined) {
      const settings = config.sales
      outbox = openSalesOutbox({
        path: settings.outboxPath,
        log,
        ...(overrides.salesOutboxReplayMs !== undefined ? { replayIntervalMs: overrides.salesOutboxReplayMs } : {}),
        send: async (record: SaleRecord, key: string): Promise<SaleReportOutcome> => {
          const outcome = await reportSale({
            havenBaseUrl: settings.havenBaseUrl,
            salesKey: settings.merchantKey,
            record,
            retryDelaysMs: [],
            ...(overrides.salesAttemptTimeoutMs !== undefined
              ? { attemptTimeoutMs: overrides.salesAttemptTimeoutMs }
              : {}),
            log: (event, fields) => log(event, fields),
          })
          salesKey?.fromReport(outcome)
          // §5: the store's flag records that the sale reached Haven, however it got there.
          if (outcome.outcome === 'accepted') await store.markSaleReported(key)
          return outcome
        },
      })
      sales = createSalesReporter({
        settings,
        chainId: config.chain.chainId,
        store,
        outbox,
        log,
        ...(overrides.salesRetryDelaysMs !== undefined ? { retryDelaysMs: overrides.salesRetryDelaysMs } : {}),
        ...(overrides.salesAttemptTimeoutMs !== undefined
          ? { attemptTimeoutMs: overrides.salesAttemptTimeoutMs }
          : {}),
        onOutcome: (outcome) => salesKey?.fromReport(outcome),
      })
      outbox.start()
    }
    // #5153: unpaid answers are counted in memory and written as one line a
    // window, so a flood of unpaid requests cannot grow the log without bound.
    const trace = createUnpaidTrace({ log })
    traceTimer = setInterval(() => trace.flush(), overrides.unpaidTraceWindowMs ?? UNPAID_TRACE_WINDOW_MS)
    traceTimer.unref()
    const handler = createProxyHandler({
      config,
      products,
      freeRoutes,
      ...(updated !== undefined ? { updated } : {}),
      store,
      cdp,
      log,
      ...(sales !== undefined ? { sales } : {}),
      ...(salesKey !== undefined ? { salesKey } : {}),
      trace,
      ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
      ...(overrides.settleResolveMs !== undefined ? { settleResolveMs: overrides.settleResolveMs } : {}),
      ...(overrides.settlePollMs !== undefined ? { settlePollMs: overrides.settlePollMs } : {}),
      ...(overrides.reservationDeadlineMs !== undefined ? { reservationDeadlineMs: overrides.reservationDeadlineMs } : {}),
      ...(overrides.limits ? { limits: overrides.limits } : {}),
      ...(overrides.now ? { now: overrides.now } : {}),
    })
    const server = createServer((req, res) => {
      void handler(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, config.host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : config.port
    // §11: a test network with a VAT rule and no seller details starts and
    // sends no receipt; the warning says so, and names no secret.
    for (const warning of config.warnings) log('warning', { message: warning })
    log('started', {
      port,
      // #5151: the commit this build was made from — the same value `--version`
      // prints and `/healthz` carries, so a merchant reporting a problem can
      // name the build without `docker inspect`.
      commit: buildVersion(),
      network: config.chain.network,
      network_label: config.chain.label,
      pay_to: config.payTo,
      operator: config.operatorName,
      products: products.map((p) => p.id),
      base_path: config.basePath,
      // §12: the public default is named; a configured URL is never printed,
      // because a provider URL can embed a key (#5006).
      rpc: config.rpcUrlDefault ? 'default (public Base Sepolia)' : 'configured',
      // #5060: `none` when the upstream needs no key, so the line says what the
      // proxy actually sends.
      ...startupUpstreamFields(config),
      // #5130: each free route with its rate and whether its upstream carries the key.
      ...startupFreeRouteFields(config, freeRoutes),
      // #5153: what Haven has said about the key — `not verified` here, because
      // the probe has not answered yet; its answer follows as a `sales_key` line.
      sales_reporting: salesKey !== undefined ? SALES_KEY_STATE_TEXT[salesKey.state()] : config.salesStatus,
      ...(sales !== undefined ? { sales_outbox_depth: sales.outboxDepth() } : {}),
      receipt: config.receiptStatus,
    })
    // #5153: one probe per start, never on a timer, and never blocking startup:
    // the proxy is already listening. It is `check`'s Sales-key call — no sale
    // record, no payment data.
    const probeStop = new AbortController()
    const salesKeyProbed =
      salesKey !== undefined && config.sales !== undefined
        ? probeSalesKey(config.sales, overrides.salesFetch ?? fetch, undefined, probeStop.signal).then((answer) => {
            if (!probeStop.signal.aborted) salesKey.fromProbe(answer)
          })
        : undefined
    return {
      server,
      config,
      products,
      freeRoutes,
      store,
      ...(sales !== undefined ? { sales } : {}),
      ...(salesKey !== undefined ? { salesKey } : {}),
      ...(salesKeyProbed !== undefined ? { salesKeyProbed } : {}),
      port,
      close: () =>
        new Promise<void>((resolve) => {
          const finish = (): void => {
            // #5153: the probe still in flight is dropped, and the last window's
            // unpaid answers are written before the proxy stops.
            probeStop.abort()
            clearInterval(traceTimer)
            trace.flush()
            // #5032: the reporter stops writing first. The record it was
            // delivering is already in the outbox, and the next proxy replays it.
            sales?.stop()
            outbox?.stop()
            store.close()
            restoreConsole()
            resolve()
          }
          if (!server.listening) return finish()
          server.close(finish)
          server.closeAllConnections()
        }),
    }
  } catch (err) {
    clearInterval(traceTimer)
    outbox?.stop()
    store.close()
    restoreConsole()
    throw err
  }
}

/**
 * §4: the discovery document's `updated`, the products file's last change. The
 * file was read a moment ago, so a failure here only drops an optional field.
 */
function productsFileUpdatedAt(path: string): string | undefined {
  try {
    return statSync(path).mtime.toISOString()
  } catch {
    return undefined
  }
}
