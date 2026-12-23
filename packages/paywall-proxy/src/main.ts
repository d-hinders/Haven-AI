/**
 * Starting the proxy: read the environment once, validate everything, open the
 * payments database (refusing to start when another process holds it), build
 * the Coinbase facilitator client and the chain reader, then listen. Any
 * problem is reported by name, never by secret value, and the process does not
 * come up half-configured.
 */
import { statSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { Server as NetServer, type Socket } from 'node:net'
import {
  CDP_ACCEPTANCE_BOUND_SECONDS,
  CDP_CALL_TIMEOUT_MS,
  CHAIN_READ_TIMEOUT_MS,
  CdpSecretError,
  createCdpChainReader,
  createCdpFacilitator,
  createViemChainReadClient,
  preflightCdpSecret,
  reportSale,
  SETTLE_RESOLVE_MS,
  type CdpSettlementConfig,
  type SaleRecord,
  type SaleReportOutcome,
} from '@haven_ai/merchant-payments'
import { buildVersion } from './build.js'
import { ConfigError, loadConfig, secretValues, upstreamFor, type ProxyConfig } from './config.js'
import { createProxyHandler } from './handler.js'
import { DEFAULT_LIMITS, type LimitSettings } from './limits.js'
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
  /** #5156: how long a stop lets calls in flight finish before it cuts them. */
  drainLimitMs: number
  /**
   * #5156: stop accepting connections, let calls in flight finish for up to
   * `drainLimitMs`, then cut what is left and close. A second call while the
   * first is still draining cuts at once (a second Ctrl-C). `signal` names what
   * asked for the stop, for the log.
   */
  close(options?: { signal?: string }): Promise<void>
}

/**
 * #5156: the longest a paid call can take from its first byte to its answer —
 * the budget before the upstream call (the chain read, verify, the wait for an
 * upstream slot, settle and the settle search: 110 s with the design's
 * constants, docs/architecture/12-merchant-kit.md "What the upstream call
 * failed means") plus the call itself. A stop that waits this long lets every
 * call that had started finish with its own answer.
 */
export function drainLimitMs(upstreamTimeoutMs: number, upstreamSlotWaitMs: number = DEFAULT_LIMITS.upstreamSlotWaitMs): number {
  return CHAIN_READ_TIMEOUT_MS + CDP_CALL_TIMEOUT_MS + upstreamSlotWaitMs + CDP_CALL_TIMEOUT_MS + SETTLE_RESOLVE_MS + upstreamTimeoutMs
}

/** #5156: after the drain limit, how long cut calls get to write their failure before the store closes. */
const CUT_GRACE_MS = 2_000

export interface StartOverrides {
  /** Tests inject the facilitator and the chain reader; the real ones are built from the credentials and RPC URL. */
  cdp?: CdpSettlementConfig
  fetchImpl?: typeof fetch
  log?: LogFn
  settleResolveMs?: number
  settlePollMs?: number
  /** #5184: the check's own deadline. Tests shorten it. */
  sellCheckTimeoutMs?: number
  /** Tests only: a holder deadline shorter than the config allows. */
  reservationDeadlineMs?: number
  /** Tests only: the deployed proxy uses the design's limits (§7). */
  limits?: Partial<LimitSettings>
  now?: () => Date
  /** Tests only: the reporter's resend waits (§5's 1 s, 4 s and 16 s in the deployment). */
  salesRetryDelaysMs?: readonly number[]
  /** Tests only: the deployed proxy drains for `drainLimitMs(UPSTREAM_TIMEOUT_MS)`. */
  drainLimitMs?: number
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
  // #5160: preview takes no payment, so it has no secret to check and builds no
  // facilitator at all.
  if (!config.preview) {
    try {
      await preflightCdpSecret(config.cdp)
    } catch (err) {
      if (err instanceof CdpSecretError) throw new ConfigError([err.message])
      throw err
    }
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
  assertRoutesNotReserved(products, freeRoutes, config.basePath, config.listingProof?.path)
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
    // #5160: preview builds no facilitator and no chain reader — it takes no
    // payment, so it has nothing to verify or settle with. Tests may still
    // inject one, which is how a test proves the handler never calls it.
    const cdp: CdpSettlementConfig | undefined = config.preview
      ? overrides.cdp
      : (overrides.cdp ?? {
          facilitator: await createCdpFacilitator(config.cdp),
          chain: createCdpChainReader(createViemChainReadClient(config.rpcUrl, config.chain.chainId), {
            usdcAddress: config.chain.usdcAddress,
            // #5132: the kit accepts a signed window longer than the demo
            // merchant's, because it bounds the recovery search from the same
            // forward-validity bound it enforces at acceptance.
            acceptanceBoundSeconds: CDP_ACCEPTANCE_BOUND_SECONDS,
          }),
        })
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
      ...(overrides.sellCheckTimeoutMs !== undefined ? { sellCheckTimeoutMs: overrides.sellCheckTimeoutMs } : {}),
      ...(overrides.reservationDeadlineMs !== undefined ? { reservationDeadlineMs: overrides.reservationDeadlineMs } : {}),
      ...(overrides.limits ? { limits: overrides.limits } : {}),
      ...(overrides.now ? { now: overrides.now } : {}),
    })
    // #5156: every request, until its handler has settled (its record written)
    // AND its answer has left the process (`finish`: the last byte handed to the
    // operating system). A stop waits for both: a handler that has returned may
    // still have megabytes of a paid answer queued for a slow reader, and a cut
    // buyer's handler still has a failure to record.
    const inFlight = new Set<Promise<void>>()
    // The connections, and which of them is answering a request now, so a stop
    // can end the idle ones and leave the busy ones until their answer is out.
    const sockets = new Set<Socket>()
    const answering = new Map<Socket, ServerResponse>()
    let stopping = false
    let closing: Promise<void> | undefined
    let cutNow: (() => void) | undefined
    const drainMs = overrides.drainLimitMs ?? drainLimitMs(config.upstreamTimeoutMs, overrides.limits?.upstreamSlotWaitMs)
    const server = createServer((req, res) => {
      if (stopping) {
        // A new request on a kept-alive connection that was still answering
        // when the stop began: it has paid nothing here yet, so it is told to
        // come back, and the connection is closed after the answer.
        const socket = req.socket
        answering.set(socket, res)
        res.once('finish', () => {
          if (answering.get(socket) === res) answering.delete(socket)
        })
        res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '5', connection: 'close' })
        res.end(JSON.stringify({ error: 'stopping', message: 'The proxy is stopping. Try again in a moment.' }))
        return
      }
      const socket = req.socket
      answering.set(socket, res)
      const answered = new Promise<void>((resolveAnswered) => {
        res.once('finish', () => resolveAnswered())
        res.once('close', () => resolveAnswered())
      }).then(() => {
        if (answering.get(socket) === res) answering.delete(socket)
        // During a stop, a kept-alive connection is ended once its answer is
        // out and it has no next request to answer: `end()` sends what is
        // queued, then closes.
        if (stopping && !answering.has(socket)) socket.end()
      })
      const handled = handler(req, res).catch((err: unknown) => {
        // Outside a stop a handler that throws still takes the process down,
        // as before #5156. During a stop the drain is waiting on it, so it is
        // logged instead of lost.
        if (!stopping) throw err
        log('stop_handler_error', { error: err instanceof Error ? err.name : 'UnknownError' })
      })
      const call: Promise<void> = Promise.all([handled, answered])
        .then(() => undefined)
        .finally(() => inFlight.delete(call))
      inFlight.add(call)
    })
    server.on('connection', (socket: Socket) => {
      sockets.add(socket)
      socket.once('close', () => {
        sockets.delete(socket)
        answering.delete(socket)
      })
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
      // #5160: preview is on, so the line says so. Omitted otherwise, so a real
      // run's line is unchanged.
      ...(config.preview ? { preview: true } : {}),
      // #5263: that the domain-proof file is served, never what it says.
      ...(config.listingProof !== undefined ? { listing_proof: 'served' } : {}),
      // #5161: version 1 is on, so the line says so. Omitted when it is off, so
      // a deployment that never set it prints the line it always did.
      ...(config.x402V1 ? { x402_v1: true } : {}),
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
      drainLimitMs: drainMs,
      close: (options) => {
        if (closing !== undefined) {
          // A second stop while draining: cut now.
          cutNow?.()
          return closing
        }
        closing = new Promise<void>((resolve) => {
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
          stopping = true
          const open = inFlight.size
          log('stopping', { ...(options?.signal !== undefined ? { signal: options.signal } : {}), in_flight: open, drain_limit_s: Math.ceil(drainMs / 1000) })
          // Stop listening. Not `server.close()`: in Node 24 it also destroys
          // the connections it judges idle, and a connection whose handler has
          // returned can still be writing a paid answer (#5156 review). The
          // idle ones are ended here instead, and each busy one when its
          // answer is out (above).
          NetServer.prototype.close.call(server)
          for (const socket of sockets) if (!answering.has(socket)) socket.end()
          const drained = Promise.allSettled([...inFlight]).then(() => 'drained' as const)
          let timer: NodeJS.Timeout | undefined
          const limit = new Promise<'limit'>((resolveLimit) => {
            timer = setTimeout(() => resolveLimit('limit'), drainMs)
            timer.unref()
            cutNow = () => resolveLimit('limit')
          })
          void Promise.race([drained, limit]).then(async (how) => {
            clearTimeout(timer)
            let cut = 0
            if (how === 'limit' && inFlight.size > 0) {
              // Every request not yet fully answered: still waiting on its
              // upstream, or still sending its answer.
              cut = inFlight.size
              // Cutting the buyer's connection aborts its upstream call; the
              // handler then records the payment failed (buyer_disconnected),
              // so it gets a moment before the store closes.
              for (const socket of sockets) socket.destroy()
              await Promise.race([
                Promise.allSettled([...inFlight]),
                new Promise((r) => setTimeout(r, CUT_GRACE_MS).unref()),
              ])
            }
            // Every answer is out (or was cut): end what is left, gracefully.
            for (const socket of sockets) socket.end()
            log('stopped', { cut_at_limit: cut, ...(cut > 0 ? { still_open: inFlight.size } : {}) })
            finish()
          })
        })
        return closing
      },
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
