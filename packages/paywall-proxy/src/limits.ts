/**
 * The proxy's request limits (docs/architecture/12-merchant-kit.md §7,
 * "Limiting unpaid requests"):
 *
 * - per client IP, a token bucket for unpaid requests and for payment headers
 *   that fail verification (60 a minute, a burst of 10), and at most 10
 *   concurrent unpaid requests;
 * - two global caps on the merchant's own cost: 16 concurrent verify calls
 *   (taken without waiting, before `reserve`) and 32 concurrent upstream calls
 *   (waited for up to 10 s, after verify and before settle).
 *
 * #5130: free routes have their own limits, separate from the per-address
 * unpaid limit and from the 32 upstream slots — a per-address rate and
 * concurrency, a global cap on free forwards in flight that never queues with
 * paid calls, and a per-route rate across all callers (`RouteRateLimiter`).
 * Free traffic therefore cannot take the per-address allowance or the upstream
 * slots that payments use.
 *
 * A header that verifies is never counted against an IP by the limits above
 * (#5215: a product's check does count it, per address, before it is verified;
 * see the last paragraph), and a request whose
 * header matches a known key's digest is never answered 429: every hosted
 * Haven buyer reaches the merchant from one shared address.
 *
 * #5184: a product's `sell_check` has its own bounds, separate from every limit
 * above. An unpaid request's check draws from a per-address allowance (60 a
 * minute, a burst of 10). #5215: so does the check of a payment header the
 * store does not know, which is not yet a payment; one address holds at most
 * `unpaidConcurrentPerIp` of those in flight. A payment the store holds draws
 * from a per-payment allowance of the same size. Each of the three draws from
 * its own cap on checks in flight (16 each, taken without waiting), and none is
 * the 32 upstream slots a paid forward uses.
 */

export interface LimitSettings {
  unpaidPerMinute: number
  unpaidBurst: number
  unpaidConcurrentPerIp: number
  verifyConcurrency: number
  upstreamConcurrency: number
  upstreamSlotWaitMs: number
  /** #5130: free forwards per client address a minute. */
  freePerMinute: number
  /** #5130: free forwards per client address, burst. */
  freeBurst: number
  /** #5130: free forwards in flight per client address. */
  freeConcurrentPerIp: number
  /** #5130: free forwards in flight across all callers, never queued with paid calls. */
  freeConcurrency: number
  /** #5184, #5215: checks a minute, per client address for an unpaid request or a payment header the store does not know, and per payment for one the store holds. */
  sellCheckPerMinute: number
  /** #5184: the same allowance's burst. */
  sellCheckBurst: number
  /** #5184: checks in flight across all callers, never queued with paid forwards. */
  sellCheckConcurrency: number
}

export const DEFAULT_LIMITS: LimitSettings = {
  unpaidPerMinute: 60,
  unpaidBurst: 10,
  unpaidConcurrentPerIp: 10,
  verifyConcurrency: 16,
  upstreamConcurrency: 32,
  upstreamSlotWaitMs: 10_000,
  freePerMinute: 60,
  freeBurst: 10,
  freeConcurrentPerIp: 10,
  freeConcurrency: 16,
  sellCheckPerMinute: 60,
  sellCheckBurst: 10,
  sellCheckConcurrency: 16,
}

/** Above this many tracked addresses, idle ones with a full bucket are dropped. */
const PRUNE_ABOVE = 10_000

interface Bucket {
  tokens: number
  at: number
  active: number
}

export class IpLimiter {
  private readonly buckets = new Map<string, Bucket>()
  private readonly perMs: number

  constructor(
    private readonly settings: Pick<LimitSettings, 'unpaidPerMinute' | 'unpaidBurst' | 'unpaidConcurrentPerIp'>,
    private readonly clock: () => number = () => performance.now(),
  ) {
    this.perMs = settings.unpaidPerMinute / 60_000
  }

  private bucket(ip: string): Bucket {
    const t = this.clock()
    let b = this.buckets.get(ip)
    if (!b) {
      if (this.buckets.size >= PRUNE_ABOVE) this.prune(t)
      b = { tokens: this.settings.unpaidBurst, at: t, active: 0 }
      this.buckets.set(ip, b)
      return b
    }
    b.tokens = Math.min(this.settings.unpaidBurst, b.tokens + (t - b.at) * this.perMs)
    b.at = t
    return b
  }

  private prune(t: number): void {
    for (const [ip, b] of this.buckets) {
      const tokens = Math.min(this.settings.unpaidBurst, b.tokens + (t - b.at) * this.perMs)
      if (b.active === 0 && tokens >= this.settings.unpaidBurst) this.buckets.delete(ip)
    }
  }

  private retryAfter(b: Bucket): number {
    return Math.max(1, Math.ceil((1 - b.tokens) / this.perMs / 1000))
  }

  /** Take one token for an unpaid request. Returns the seconds to wait when the IP is over the limit, else null. */
  take(ip: string): number | null {
    const b = this.bucket(ip)
    if (b.tokens < 1) return this.retryAfter(b)
    b.tokens -= 1
    return null
  }

  /** Whether the IP is over the limit, without taking a token (an unknown-key payment header, before it is reserved). */
  over(ip: string): number | null {
    const b = this.bucket(ip)
    return b.tokens < 1 ? this.retryAfter(b) : null
  }

  /** Count a payment header that failed verification against the IP. */
  charge(ip: string): void {
    const b = this.bucket(ip)
    b.tokens = Math.max(0, b.tokens - 1)
  }

  /** Enter an unpaid request; false when the IP already has the maximum in flight. */
  enter(ip: string): boolean {
    const b = this.bucket(ip)
    if (b.active >= this.settings.unpaidConcurrentPerIp) return false
    b.active += 1
    return true
  }

  leave(ip: string): void {
    const b = this.buckets.get(ip)
    if (b && b.active > 0) b.active -= 1
  }

  /** Tests only. */
  size(): number {
    return this.buckets.size
  }
}

/** One held unit of a gate. Releasing it twice gives back one unit. */
export interface Permit {
  release(): void
}

/** A counting gate: at most `capacity` permits held at once. */
export class Gate {
  private held = 0
  private readonly waiting: { grant: (permit: Permit) => void }[] = []

  constructor(private readonly capacity: number) {}

  private permit(): Permit {
    this.held += 1
    let released = false
    return {
      release: () => {
        if (released) return
        released = true
        const next = this.waiting.shift()
        if (next) {
          // Hand the unit straight to the next waiter: `held` is unchanged.
          this.held -= 1
          next.grant(this.permit())
          return
        }
        this.held -= 1
      },
    }
  }

  /** A permit now, or null when the gate is full. */
  tryAcquire(): Permit | null {
    if (this.held >= this.capacity) return null
    return this.permit()
  }

  /** A permit within `waitMs`, or null when none came free in time. */
  acquire(waitMs: number): Promise<Permit | null> {
    const now = this.tryAcquire()
    if (now) return Promise.resolve(now)
    return new Promise((resolve) => {
      const entry = {
        grant: (permit: Permit) => {
          clearTimeout(timer)
          resolve(permit)
        },
      }
      const timer = setTimeout(() => {
        const index = this.waiting.indexOf(entry)
        if (index >= 0) this.waiting.splice(index, 1)
        resolve(null)
      }, waitMs)
      this.waiting.push(entry)
    })
  }

  /** Tests and logs. */
  inUse(): number {
    return this.held
  }
}

/**
 * #5130: a free route's rate across all callers — at most `perMinute` forwards
 * to the upstream in any 60 seconds, whatever address they come from, with no
 * burst above it. A sliding window, not a token bucket: the count is exact, so
 * the number the merchant sets is the number the upstream can see.
 *
 * The count is in memory, for the one process the kit runs as; a restart
 * resets it. One timestamp per forward in the last 60 seconds is kept, so a
 * route's memory is bounded by its rate.
 */
export class RouteRateLimiter {
  private readonly windows = new Map<string, number[]>()

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /**
   * Take one forward for the route. Returns the seconds to wait when the route
   * is at its rate, else null. A refused call takes nothing.
   */
  take(route: string, perMinute: number): number | null {
    const now = this.clock()
    const window = this.windows.get(route) ?? []
    // Drop the forwards that are now more than 60 seconds old.
    let drop = 0
    while (drop < window.length && now - window[drop]! >= 60_000) drop += 1
    if (drop > 0) window.splice(0, drop)
    if (window.length >= perMinute) {
      const oldest = window[0]!
      return Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000))
    }
    window.push(now)
    this.windows.set(route, window)
    return null
  }

  /** Tests only: how many forwards the route has counted in the last 60 seconds. */
  count(route: string): number {
    return this.windows.get(route)?.length ?? 0
  }
}
