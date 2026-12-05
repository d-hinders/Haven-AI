/**
 * #5153: what Haven says about the Sales key, in one place for `check` and for
 * the running proxy.
 *
 * The probe is `check`'s Sales-key line (#5008): `POST {HAVEN_SALES_URL}/merchant/sales`
 * with the key and the body `{}`. The route's auth runs before its schema
 * validation, so 401 is a refused key, 403 is Sales off for the account, and 400
 * with Haven's `error_code` is an accepted key — and nothing is written either
 * way: no sale record, no payment data.
 * `packages/backend/src/routes/__tests__/merchant-sales.db.test.ts` pins that
 * ordering.
 *
 * The running proxy keeps one of four states, the same four `check` can answer:
 *
 * - `accepted` — Haven accepted the key;
 * - `refused` — Haven refused the key (401);
 * - `sales_off` — the key is valid but Sales is off for the account (403);
 * - `not_verified` — Haven has not answered for the key yet: unreachable, rate
 *   limited, or an origin that is not Haven's API.
 *
 * It starts at `not_verified`, is set by one probe after startup, and then by
 * each sale report Haven answers about the key (`stateFromReport`). There is no
 * timer and no second probe: a report carries Haven's answer without a call of
 * its own.
 */
import type { SaleReportOutcome } from '@haven_ai/merchant-payments'
import type { LogFn } from './log.js'
import type { SalesSettings } from './sales.js'

/** One Sales probe's deadline. */
export const SALES_KEY_PROBE_TIMEOUT_MS = 15_000

/** The two `error_code`s that mean Haven's route accepted the key and refused the empty body. */
const ACCEPTED_KEY_CODES: ReadonlySet<string> = new Set(['invalid_request', 'invalid_record'])

/** What Haven says about the key. */
export type SalesKeyState = 'accepted' | 'refused' | 'sales_off' | 'not_verified'

/** The words the `started` line, the `sales_key` line and `/healthz` print for a state. */
export const SALES_KEY_STATE_TEXT: Readonly<Record<SalesKeyState, string>> = {
  accepted: 'accepted',
  refused: 'refused',
  sales_off: 'Sales off for the account',
  not_verified: 'not verified',
}

/** One probe's answer: the state, how `check` prints it, and the reason in words. */
export interface SalesKeyAnswer {
  state: SalesKeyState
  /** `check`'s status for this answer. A wrong origin is `fail` there and `not_verified` for the running proxy. */
  checkStatus: 'ok' | 'fail' | 'not verified'
  /** The reason in words. Never the key, never an error's message. */
  reason: string
}

/** An error's class only: a driver or transport message is not ours to print next to a key. */
function errorName(err: unknown): string {
  return err instanceof Error && err.name ? err.name : 'UnknownError'
}

/** The host of a URL, and nothing else. */
function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    return parsed.host
  } catch {
    return undefined
  }
}

/** The `error_code` (or `error`) of a JSON answer, or `undefined` when the body is not JSON. */
async function errorCodeOf(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as Record<string, unknown>
    if (typeof body.error_code === 'string') return body.error_code
    if (typeof body.error === 'string') return body.error
    return undefined
  } catch {
    return undefined
  }
}

/** The sentence a refused key carries, in `check` and in the proxy's log. */
export const SALES_KEY_REFUSED_REASON =
  'the key is missing, wrong or revoked, or its account is no longer a merchant account'

/**
 * One probe. Never throws: an unreachable Haven is `not_verified`, with the
 * error's class and a sentence the kit wrote.
 */
export async function probeSalesKey(
  settings: SalesSettings,
  doFetch: typeof fetch,
  timeoutMs: number = SALES_KEY_PROBE_TIMEOUT_MS,
  /** The running proxy aborts a probe still in flight when it stops. */
  stop?: AbortSignal,
): Promise<SalesKeyAnswer> {
  const host = hostOf(settings.havenBaseUrl) ?? 'HAVEN_SALES_URL'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  stop?.addEventListener('abort', () => controller.abort(), { once: true })
  try {
    const response = await doFetch(`${settings.havenBaseUrl.replace(/\/+$/, '')}/merchant/sales`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.merchantKey}`, 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    })
    const status = response.status
    if (status === 401) return { state: 'refused', checkStatus: 'fail', reason: SALES_KEY_REFUSED_REASON }
    if (status === 403) return { state: 'sales_off', checkStatus: 'fail', reason: 'Sales is off for the account' }
    if (status === 429) return { state: 'not_verified', checkStatus: 'not verified', reason: 'rate limited' }
    if (status === 400) {
      const code = await errorCodeOf(response)
      if (code !== undefined && ACCEPTED_KEY_CODES.has(code)) {
        return { state: 'accepted', checkStatus: 'ok', reason: 'the key was accepted' }
      }
      return {
        state: 'not_verified',
        checkStatus: 'fail',
        reason: "HAVEN_SALES_URL is not Haven's API origin (400 without Haven's error_code)",
      }
    }
    if (status >= 200 && status < 300) {
      return { state: 'not_verified', checkStatus: 'fail', reason: 'the route accepted an empty record, which it should refuse' }
    }
    return { state: 'not_verified', checkStatus: 'fail', reason: `HAVEN_SALES_URL is not Haven's API origin (${status})` }
  } catch (err) {
    return {
      state: 'not_verified',
      checkStatus: 'fail',
      reason: `Haven at ${host} did not answer (${errorName(err)}); check that HAVEN_SALES_URL is Haven's API origin and that this machine can reach it over HTTPS`,
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The refusals of a record, after the key was accepted, that this kit can get
 * from Haven's ingest route
 * (`packages/backend/src/modules/transactions/merchant-sales.ts` and the
 * route's schema validation): the status and its `error_code`. Not every such
 * refusal is listed — `unsupported_record_version` is left out, because the
 * kit sends version 1 only — so a refusal with any other pair leaves the state
 * as it is, as does a 404 `not_found` from an origin that is not Haven's API.
 */
const REFUSALS_AFTER_AUTH: Readonly<Record<number, ReadonlySet<string>>> = {
  400: ACCEPTED_KEY_CODES,
  409: new Set(['sale_record_conflict']),
  422: new Set(['no_payment_to_account', 'chain_mismatch']),
}

/**
 * The state a sale report's answer settles, or `undefined` when the report got
 * no answer that says anything about the key. A 401 or 403 is Haven's auth
 * door (#5128); an accepted record, or one of the route's own refusals of the
 * record (`REFUSALS_AFTER_AUTH`), means the key was accepted.
 */
export function stateFromReport(outcome: SaleReportOutcome): SalesKeyState | undefined {
  if (outcome.outcome === 'accepted') return 'accepted'
  if (outcome.outcome === 'refused') {
    if (outcome.status === 401) return 'refused'
    if (outcome.status === 403) return 'sales_off'
    // Haven's route refused the record with its own error_code: the key got past auth.
    const codes = REFUSALS_AFTER_AUTH[outcome.status]
    if (codes !== undefined && outcome.code !== null && codes.has(outcome.code)) return 'accepted'
  }
  return undefined
}

/** The running proxy's view of the key. */
export interface SalesKeyTracker {
  state(): SalesKeyState
  /** Settles the state from the startup probe. */
  fromProbe(answer: SalesKeyAnswer): void
  /** Moves the state to a sale report's answer about the key, when it has one. */
  fromReport(outcome: SaleReportOutcome): void
}

/**
 * The tracker. Every change of state is logged once as `sales_key`, naming
 * `HAVEN_MERCHANT_KEY` when Haven refused it. After the probe, each sale report
 * Haven answers about the key moves the state to that answer, so a key revoked
 * while the proxy runs shows as `refused` at the next report rather than
 * staying `accepted`. A report that says nothing about the key (a 429, no
 * answer) leaves it as it is, and an answer equal to the current state writes
 * no line, so a run of refused reports writes one.
 */
export function createSalesKeyTracker(log: LogFn): SalesKeyTracker {
  let current: SalesKeyState = 'not_verified'

  function set(next: SalesKeyState, source: 'startup_probe' | 'sale_report', reason: string | undefined): void {
    current = next
    log('sales_key', {
      state: SALES_KEY_STATE_TEXT[next],
      source,
      ...(reason !== undefined ? { reason } : {}),
      ...(next === 'refused' ? { setting: 'HAVEN_MERCHANT_KEY' } : {}),
    })
  }

  return {
    state: () => current,
    fromProbe(answer) {
      // A report that answered while the probe was in flight (an outbox replay
      // on a restart) is newer than a probe that got no answer about the key.
      if (answer.state === 'not_verified' && current !== 'not_verified') return
      set(answer.state, 'startup_probe', answer.reason)
    },
    fromReport(outcome) {
      const next = stateFromReport(outcome)
      if (next === undefined || next === current) return
      set(next, 'sale_report', next === 'refused' ? SALES_KEY_REFUSED_REASON : next === 'sales_off' ? 'Sales is off for the account' : undefined)
    },
  }
}
