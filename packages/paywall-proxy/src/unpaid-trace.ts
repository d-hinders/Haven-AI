/**
 * #5153: a trace of the requests the proxy answered without a payment, so a
 * merchant can see from the proxy alone that buyers were asked to pay.
 *
 * It is a log line, not a counter on `/healthz`: `/healthz` is public, and a
 * count per product there would publish the merchant's demand. The log is the
 * merchant's own.
 *
 * One line per window, never one per request. Each answer adds to a count in
 * memory, and the counts are written as one `unpaid_traffic` line when the
 * window closes (every minute in the deployment) and when the proxy stops. A
 * window with no unpaid answer writes nothing. However many unpaid requests
 * arrive, the log grows by at most one line a minute, and the line's size is
 * bounded by the products file: it holds one count per product id and a fixed
 * set of other counts.
 *
 * It counts:
 *
 * - `challenges` — a 402 that asked for a payment (no payment header was sent),
 *   by product id. A 402 that refuses a payment header the buyer sent is not
 *   counted here (one refused at verify or settle is its own
 *   `payment_refused` line);
 * - `unknown_route` — a 404;
 * - `method_not_allowed` — a 405;
 * - `rate_limited` — a 429, by the limit that answered it: `unpaid_per_address`
 *   (§7's per-address limit on unpaid and unverified requests),
 *   `free_per_address` and `free_per_route` (#5130's free-route limits), and
 *   `sell_check_per_address` (#5184's per-address allowance for the check of
 *   an unpaid request and, since #5215, of a payment header the store does not
 *   know).
 *
 * It never records a request body, a payment header, a path the caller chose or
 * a client address. Every hosted Haven buyer reaches the merchant from one
 * shared address, so a run of `unpaid_per_address` counts is what the design
 * document's shared-throttle question (#5148) looks like in the log, and since
 * #5215 a run of `sell_check_per_address` counts on a product with a check.
 */
import type { LogFn } from './log.js'

/** §7 and #5130: the limits that can answer an unpaid request with 429. */
export type RateLimit = 'unpaid_per_address' | 'free_per_address' | 'free_per_route' | 'sell_check_per_address'

/** The deployment's window: one `unpaid_traffic` line a minute at most. */
export const UNPAID_TRACE_WINDOW_MS = 60_000

export interface UnpaidTrace {
  /** A 402 that asked for a payment for this product. */
  challenge(productId: string): void
  /** A 404. */
  unknownRoute(): void
  /** A 405. */
  methodNotAllowed(): void
  /** A 429, and the limit that answered it. */
  rateLimited(limit: RateLimit): void
  /** Writes the window's counts as one line, when there are any, and starts a new window. */
  flush(): void
}

export interface UnpaidTraceDeps {
  log: LogFn
  /** Milliseconds, for the window's length on the line. Tests inject a clock. */
  nowMs?: () => number
}

export function createUnpaidTrace(deps: UnpaidTraceDeps): UnpaidTrace {
  const nowMs = deps.nowMs ?? (() => Date.now())
  let windowStart = nowMs()
  let challenges = new Map<string, number>()
  let unknownRoute = 0
  let methodNotAllowed = 0
  let rateLimited: Record<RateLimit, number> = {
    unpaid_per_address: 0,
    free_per_address: 0,
    free_per_route: 0,
    sell_check_per_address: 0,
  }

  function reset(): void {
    windowStart = nowMs()
    challenges = new Map()
    unknownRoute = 0
    methodNotAllowed = 0
    rateLimited = { unpaid_per_address: 0, free_per_address: 0, free_per_route: 0, sell_check_per_address: 0 }
  }

  return {
    challenge(productId) {
      challenges.set(productId, (challenges.get(productId) ?? 0) + 1)
    },
    unknownRoute() {
      unknownRoute += 1
    },
    methodNotAllowed() {
      methodNotAllowed += 1
    },
    rateLimited(limit) {
      rateLimited[limit] += 1
    },
    flush() {
      const limited = Object.fromEntries(Object.entries(rateLimited).filter(([, count]) => count > 0))
      const empty = challenges.size === 0 && unknownRoute === 0 && methodNotAllowed === 0 && Object.keys(limited).length === 0
      if (!empty) {
        deps.log('unpaid_traffic', {
          window_seconds: Math.max(0, Math.round((nowMs() - windowStart) / 1000)),
          ...(challenges.size > 0 ? { challenges: Object.fromEntries(challenges) } : {}),
          ...(unknownRoute > 0 ? { unknown_route: unknownRoute } : {}),
          ...(methodNotAllowed > 0 ? { method_not_allowed: methodNotAllowed } : {}),
          ...(Object.keys(limited).length > 0 ? { rate_limited: limited } : {}),
        })
      }
      reset()
    },
  }
}
