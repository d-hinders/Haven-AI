/**
 * #5154: whether an upstream is refusing the merchant's key, and when the proxy
 * may sell again (docs/architecture/12-merchant-kit.md §7, *An upstream that
 * refuses the merchant's key*).
 *
 * A paid call whose upstream answers 401, 402, 403 or 407 is evidence that the
 * merchant's own key or account is refused. The buyer has already paid for that
 * call, so the proxy stops issuing payment challenges for the products on that
 * upstream: an unpaid request is answered 503 `merchant_not_ready` before any
 * verify or settle call, and a payment header presented in that state is not
 * settled. A refusal seen on a free route is logged and does not stop paid
 * products (owner decision 3, 2026-12-05).
 *
 * The state is per upstream, so one upstream's refusal stops only the products
 * on it (#5126). It lives in this process: a restart starts selling again, and
 * the first paid call after it is the evidence that decides.
 *
 * Selling resumes in one of two ways, by whether the upstream has a
 * `UPSTREAM_CHECK_PATH`:
 *
 * - **With a check path**, the proxy probes it every
 *   `UPSTREAM_PROBE_INTERVAL_MS` and reopens only when the probe answers 2xx, so
 *   no buyer pays for the test. The probe is started by the first request that
 *   arrives at or after the interval; a proxy with no traffic probes nothing.
 * - **Without one**, after `UPSTREAM_COOL_DOWN_MS` the proxy lets one paid call
 *   through. If that call is delivered the upstream reopens; if it is refused
 *   the proxy stays closed for another cool-down. A call that never reaches the
 *   upstream (a payment refused at verify, a settle that failed, no upstream
 *   slot) gives the trial back, so the next paid call may be the trial.
 *
 * Both the stop and the resume are logged, naming the upstream and never the
 * key. `/healthz` carries the count of refusing upstreams, never their names:
 * `/healthz` is public and the README keeps upstream names private.
 */
import { DEFAULT_UPSTREAM, type UpstreamConfig } from './config.js'
import { buildUpstreamHeaders, upstreamUrl } from './forward.js'
import type { LogFn } from './log.js'

/** How often the proxy probes `UPSTREAM_CHECK_PATH` while an upstream is closed. */
export const UPSTREAM_PROBE_INTERVAL_MS = 30_000
/** How long the proxy waits before letting one paid call through, when no check path is set. */
export const UPSTREAM_COOL_DOWN_MS = 60_000
/** The probe's own deadline: a probe that does not answer in this time did not succeed. */
export const UPSTREAM_PROBE_TIMEOUT_MS = 10_000

/**
 * #5154: why the upstream refused. `upstream_auth_refused` is 401, 403 and 407
 * (the key or account is refused); `upstream_payment_required` is 402, which
 * several APIs answer for their own billing state (an account out of credit).
 * The merchant can tell "the upstream wants payment from me" from "my key is
 * wrong" by the reason alone.
 */
export type UpstreamRefusalReason = 'upstream_auth_refused' | 'upstream_payment_required'

export interface UpstreamRefusal {
  reason: UpstreamRefusalReason
  upstreamStatus: number
}

/**
 * #5154: the trial a closed upstream without a check path grants to one paid
 * call. `finished` is called once the call reached the upstream; `release` when
 * it never did, so the next paid call may be the trial.
 */
export interface TrialPermit {
  /** The trial call reached the upstream. A delivered call reopens it; anything else keeps it closed. */
  finished(delivered: boolean): void
  /** The trial call never reached the upstream: the next paid call may be the trial. */
  release(): void
}

export type UpstreamGate =
  | { kind: 'open' }
  | { kind: 'closed'; reason: UpstreamRefusalReason; retryAfterS: number }
  /**
   * The cool-down has elapsed and no trial is in flight: an unpaid request may
   * be given a challenge again, so a buyer can make the one paid call that
   * decides. The trial itself is granted to the first paid call.
   */
  | { kind: 'trial_open' }
  | { kind: 'trial'; permit: TrialPermit }

export interface UpstreamHealth {
  /**
   * Whether a request for a product on this upstream may go on. `trial` asks
   * for the one paid call a cool-down grants; an unpaid request never does.
   */
  gate(name: string, options?: { trial?: boolean }): UpstreamGate
  /** A paid call's upstream refused the merchant's key. */
  recordRefusal(name: string, refusal: UpstreamRefusal): void
  /** A paid call's upstream delivered: the upstream is serving again. */
  recordDelivery(name: string): void
  /** How many upstreams are refusing, for `/healthz`. Never their names. */
  refusingCount(): number
}

interface ClosedState {
  reason: UpstreamRefusalReason
  upstreamStatus: number
  /** When the cool-down or the probe interval started (ms). */
  closedAt: number
  probeInFlight: boolean
  trialInFlight: boolean
}

export function createUpstreamHealth(params: {
  upstreams: Readonly<Record<string, UpstreamConfig>>
  log: LogFn
  fetchImpl: typeof fetch
  now: () => Date
}): UpstreamHealth {
  const { upstreams, log, fetchImpl, now } = params
  const closedByUpstream = new Map<string, ClosedState>()

  /** Seconds until the next probe or trial, at least 1. */
  function retryAfterS(closed: ClosedState, intervalMs: number): number {
    const elapsed = now().getTime() - closed.closedAt
    return Math.max(1, Math.ceil((intervalMs - elapsed) / 1000))
  }

  function reopen(name: string, via: 'probe' | 'paid_call'): void {
    if (!closedByUpstream.delete(name)) return
    log('upstream_resumed', { upstream: name, via })
  }

  /**
   * One authenticated `GET` to the upstream's check path, with the same header
   * a paid call carries. A 2xx reopens the upstream; anything else — a refusal,
   * a 5xx, a 3xx, a timeout — keeps it closed and restarts the interval. The
   * body is never read, so it can never be logged.
   */
  async function probe(name: string, upstream: UpstreamConfig, closed: ClosedState): Promise<void> {
    let ok = false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), UPSTREAM_PROBE_TIMEOUT_MS)
    try {
      const response = await fetchImpl(upstreamUrl(upstream, upstream.checkPath!, ''), {
        method: 'GET',
        headers: buildUpstreamHeaders({}, upstream),
        // A 3xx is not followed, as on the live path: it is not a success.
        redirect: 'manual',
        signal: controller.signal,
      })
      void response.body?.cancel().catch(() => undefined)
      ok = response.status >= 200 && response.status < 300
    } catch {
      ok = false
    } finally {
      clearTimeout(timer)
    }
    closed.probeInFlight = false
    if (ok) {
      reopen(name, 'probe')
      return
    }
    // Still refusing (or not answering): another interval before the next probe.
    closed.closedAt = now().getTime()
  }

  return {
    gate(name, options = {}) {
      const closed = closedByUpstream.get(name)
      if (closed === undefined) return { kind: 'open' }
      const upstream = upstreams[name]
      if (upstream?.checkPath !== undefined) {
        const elapsed = now().getTime() - closed.closedAt
        if (elapsed >= UPSTREAM_PROBE_INTERVAL_MS && !closed.probeInFlight) {
          closed.probeInFlight = true
          void probe(name, upstream, closed)
        }
        return { kind: 'closed', reason: closed.reason, retryAfterS: retryAfterS(closed, UPSTREAM_PROBE_INTERVAL_MS) }
      }
      const elapsed = now().getTime() - closed.closedAt
      if (options.trial === true && elapsed >= UPSTREAM_COOL_DOWN_MS && !closed.trialInFlight) {
        closed.trialInFlight = true
        const previousClosedAt = closed.closedAt
        // The cool-down restarts from the trial, so a trial that is not
        // delivered leaves the upstream closed for another full cool-down.
        closed.closedAt = now().getTime()
        let done = false
        return {
          kind: 'trial',
          permit: {
            finished(delivered) {
              if (done) return
              done = true
              closed.trialInFlight = false
              if (delivered) reopen(name, 'paid_call')
            },
            release() {
              if (done) return
              done = true
              closed.trialInFlight = false
              closed.closedAt = previousClosedAt
            },
          },
        }
      }
      // An unpaid request may be given a challenge again once the cool-down has
      // elapsed, so a buyer can make the one paid call that decides. It never
      // takes the trial itself: only a paid call can prove the upstream serves.
      if (options.trial !== true && elapsed >= UPSTREAM_COOL_DOWN_MS && !closed.trialInFlight) {
        return { kind: 'trial_open' }
      }
      return { kind: 'closed', reason: closed.reason, retryAfterS: retryAfterS(closed, UPSTREAM_COOL_DOWN_MS) }
    },

    recordRefusal(name, refusal) {
      const closed = closedByUpstream.get(name)
      if (closed === undefined) {
        const upstream = upstreams[name]
        const resume = upstream?.checkPath !== undefined ? 'probe' : 'cool_down'
        const interval = resume === 'probe' ? UPSTREAM_PROBE_INTERVAL_MS : UPSTREAM_COOL_DOWN_MS
        closedByUpstream.set(name, {
          reason: refusal.reason,
          upstreamStatus: refusal.upstreamStatus,
          closedAt: now().getTime(),
          probeInFlight: false,
          trialInFlight: false,
        })
        log('upstream_refused_stop', {
          upstream: name,
          reason: refusal.reason,
          upstream_status: refusal.upstreamStatus,
          resume,
          retry_after_s: Math.ceil(interval / 1000),
        })
        return
      }
      // Already closed: fresh evidence of the same state. The cool-down restarts
      // from this refusal, and a trial that was refused says so.
      closed.reason = refusal.reason
      closed.upstreamStatus = refusal.upstreamStatus
      closed.closedAt = now().getTime()
      if (closed.trialInFlight) {
        const upstream = upstreams[name]
        const interval = upstream?.checkPath !== undefined ? UPSTREAM_PROBE_INTERVAL_MS : UPSTREAM_COOL_DOWN_MS
        log('upstream_refused_stay_closed', {
          upstream: name,
          reason: refusal.reason,
          upstream_status: refusal.upstreamStatus,
          retry_after_s: Math.ceil(interval / 1000),
        })
      }
    },

    recordDelivery(name) {
      reopen(name, 'paid_call')
    },

    refusingCount() {
      return closedByUpstream.size
    },
  }
}

/** The name of the upstream a product is forwarded to, for the health state. */
export function upstreamNameFor(product: { upstream?: string }): string {
  return product.upstream ?? DEFAULT_UPSTREAM
}
