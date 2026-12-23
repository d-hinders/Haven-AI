/**
 * Catalogue ingestion lifecycle — the leader-locked tick that turns queued
 * claims into a bounded, self-healing directory (epic #1717, #1714).
 *
 * The submission slice (#1711) only writes rows, and the modules it depends
 * on are deliberately inert until someone drives them: `ownership.ts` takes a
 * claim and returns a verdict, `probe.ts` takes candidates and returns
 * outcomes. This module is the driver. One tick runs, in order:
 *
 *   1. **Ownership** — for every `submitted` row, ask `verifyDomainOwnership`.
 *      Success moves the row to `ownership_verified` and resets the failure
 *      streak; any non-expiry failure leaves it `submitted` to be retried on
 *      later ticks (verification is idempotent within the token lifetime,
 *      see ownership.ts). A token past its TTL is failed, which is what
 *      bounds how long a "submitted forever" row can occupy the pending cap.
 *   2. **Probe** — `ownership_verified` rows, plus `verified_payable` rows
 *      whose last success is older than the re-verification cadence, go
 *      through `runProbeBatch` under the per-hostname cooldown, which the
 *      monitor (`createCatalogIngestMonitor`) holds for its lifetime so it
 *      spans ticks (#4407): a host is probed at most once per 15-minute
 *      window, so a failing merchant waits that long between probes, not
 *      one 5-minute tick. A candidate whose MCP walk fails with `not_mcp`
 *      on the `initialize` leg, and only that one, is then tried as a
 *      plain-HTTP x402 merchant (`http-probe.ts`, #5249): its own
 *      `/.well-known/x402` document and one unpaid product call. The order
 *      is the same on a re-probe, so every row is asked "are you MCP?"
 *      first, every time. A row already listed is asked for its domain proof
 *      before any of that, and without it is not probed (#5262). Success
 *      persists the pointer metadata
 *      (`name`/`description`/`entrypoint`) and, for a plain-HTTP success,
 *      the call shape and the network. Failure increments the
 *      consecutive-failure streak; at the threshold the row degrades to
 *      `failed` — for a never-verified candidate that is the end of its
 *      life, for a previously-verified entry it is the "stale entries
 *      degrade to failed" acceptance criterion.
 *   3. **Purge** — terminal rows (`failed`, `delisted`) whose retention
 *      anchor predates the TTL are deleted. Together with the per-hostname
 *      pending uniqueness of migration 066 this is what makes table growth
 *      provably bounded under repeated failed submissions.
 *   4. **Alarm** — submitted rows that have not moved (`created_at` older
 *      than the stuck threshold) and mass-failure in one tick produce ops
 *      signals instead of silent churn. Edge-triggered per process so an
 *      ongoing condition alarms once, not every tick.
 *
 * ## Fail-closed posture
 *
 * If `CATALOG_OWNERSHIP_SECRET` is unset (config default `''`), the
 * ownership stage cannot verify anything. Rather than let rows churn toward
 * `failed` on a configuration error, the tick skips the ownership stage and
 * the stuck alarm fires on the accumulating `submitted` rows — the correct
 * operational signal for a misconfigured deployment, not a data-purging one.
 *
 * ## Money-path
 *
 * None. This module signs nothing, pays nothing, and touches no payment or
 * authority surface; both probes are quote-only by construction (probe.ts,
 * http-probe.ts) and ownership proof makes no outbound request for a
 * configuration failure. A verified row stores no price and no recipient.
 */
import { config } from '../../config.js'
import type { EnvAlertDelivery } from '../../infra/delegate-alert-webhook.js'
import { findOrCreateMerchantByHost } from '../../infra/repositories/merchants.js'
// dep-lint-exempt: pool appears only as the DEFAULT of the injectable Executor (index.ts and the real-DB tests inject their own); the lifecycle module otherwise runs against an injected db and makes no direct pool usage — same shape as the sibling merchant-catalog.ts exemption
import pool from '../../db.js'
import type { Executor } from '../../infra/transaction.js'
import * as repo from '../../infra/repositories/catalog-submissions.js'
import {
  expectedProofPayload,
  isTokenExpired,
  proofLineSha256,
  recheckDomainOwnership,
  verifyDomainOwnership,
  type OwnershipClaim,
  type OwnershipDeps,
  type ProofRecheck,
} from './ownership.js'
import { probeHttpSubmission, type GuardedSend, type HttpProbeResult } from './http-probe.js'
import {
  HostCooldown,
  runProbeBatch,
  type GuardedPost,
  type ProbeCandidate,
  type ProbeOutcome,
} from './probe.js'

/** Re-probe a verified entry when its last success is older than this. */
export const REVERIFY_CADENCE_MS = 24 * 60 * 60 * 1000
/**
 * How long a listed row may go without its proof being READ (#5262). An
 * unreadable proof counts as missing after this, so a resolver outage on our
 * side does not take rows down and a holder whose name servers only ever fail
 * is not listed for ever.
 */
export const PROOF_UNREADABLE_GRACE_MS = 72 * 60 * 60 * 1000
/** Consecutive probe failures before a row degrades to `failed`. */
export const FAIL_AFTER_CONSECUTIVE_FAILURES = 3
/** Terminal rows are purged after this long in `failed`/`delisted`. */
export const RETENTION_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** A `submitted` row that has not moved in this long is stuck (ops alarm). */
export const STUCK_AFTER_MS = 48 * 60 * 60 * 1000
/** Failures in a single tick this large enter the mass-failure alarm text. */
export const MASS_FAILURE_THRESHOLD = 20
/** Probes in flight across the whole tick (probe.ts default, kept visible). */
export const MAX_PROBE_CONCURRENCY = 4

export interface CatalogIngestTickResult {
  ownershipVerified: number
  ownershipExpired: number
  probedVerified: number
  probedFailed: number
  /** Previously-verified entries that degraded to `failed` this tick. */
  degraded: number
  skippedCooldown: number
  purged: number
  /** Submitted rows older than the stuck threshold (edges to an alarm). */
  stuckSubmitted: number
  /** Fresh ops signals from this tick — empty unless an edge fired. */
  alerts: string[]
  acted: boolean
}

export type { GuardedPost, GuardedSend }

export interface CatalogIngestDeps {
  /** Defaults to the app pool — inject a fake for module tests. */
  db?: Executor
  /** Defaults to `config.catalogOwnershipSecret`. */
  verifySecret?: string
  fetchText?: OwnershipDeps['fetchText']
  resolveTxt?: OwnershipDeps['resolveTxt']
  post?: GuardedPost
  /** Transport of the plain-HTTP path (#5249). Defaults to the SSRF guard's `safeRequest`. */
  request?: GuardedSend
  now?: () => Date
  ttlMs?: number
  /**
   * Per-hostname probe cooldown. Omitted, the tick builds a fresh one, which
   * spans nothing: production gets its lifetime instance from
   * `createCatalogIngestMonitor` (#4407), never by passing this directly.
   */
  cooldown?: HostCooldown
  maxConcurrency?: number
  cadenceMs?: number
  failAfter?: number
  retentionMs?: number
  stuckAfterMs?: number
  massFailureThreshold?: number
}

const zero = (): Omit<CatalogIngestTickResult, 'alerts' | 'acted'> => ({
  ownershipVerified: 0,
  ownershipExpired: 0,
  probedVerified: 0,
  probedFailed: 0,
  degraded: 0,
  skippedCooldown: 0,
  purged: 0,
  stuckSubmitted: 0,
})

export async function runCatalogIngestTick(deps: CatalogIngestDeps = {}): Promise<CatalogIngestTickResult> {
  const db = deps.db ?? pool
  const now = deps.now ?? (() => new Date())
  const report = { ...zero(), alerts: [] as string[], acted: false }
  const secret = deps.verifySecret ?? config.catalogOwnershipSecret

  const ownership = await runOwnershipStage(secret, { ...deps, db, now })
  report.ownershipVerified += ownership.verified
  report.ownershipExpired += ownership.expired

  const probe = await runProbeStage(secret, { ...deps, db, now })
  report.probedVerified += probe.verified
  report.probedFailed += probe.failed
  report.degraded += probe.degraded
  report.skippedCooldown += probe.skipped

  report.purged = await runPurgeStage({ ...deps, db, now })

  report.stuckSubmitted = await repo.countStuckCatalogSubmissions(
    new Date(now().getTime() - (deps.stuckAfterMs ?? STUCK_AFTER_MS)),
    db,
  )

  const failuresThisTick = report.probedFailed + report.ownershipExpired
  report.alerts = catalogAlerts({
    stuckSubmitted: report.stuckSubmitted,
    failuresThisTick,
    massFailureThreshold: deps.massFailureThreshold ?? MASS_FAILURE_THRESHOLD,
    now: now(),
  })

  report.acted =
    report.ownershipVerified > 0 ||
    report.ownershipExpired > 0 ||
    report.probedVerified > 0 ||
    report.probedFailed > 0 ||
    report.degraded > 0 ||
    report.skippedCooldown > 0 ||
    report.purged > 0 ||
    report.alerts.length > 0

  return report
}

export interface CatalogIngestMonitor {
  /** One ingestion tick, under the monitor's lifetime cooldown. */
  tick(): Promise<CatalogIngestTickResult>
}

/**
 * The entry point `index.ts` drives (#4407): it owns ONE `HostCooldown` for
 * the monitor's lifetime and threads it through every tick, so the 15-minute
 * per-host window spans ticks.
 *
 * Before #4407 index.ts called `runCatalogIngestTick()` with no cooldown, so
 * `runProbeBatch` built a fresh one per tick. Within a tick it could never
 * fire (migration 066 allows one pending row per host), so a failing
 * merchant was probed on every 5-minute tick and degraded after about 10
 * minutes instead of about 30. The cooldown is per process: a restart
 * starts it empty, and since the leader lock is taken per tick, each replica
 * that wins a tick consults its own. That is the replica-local bound
 * `probe.ts` already accepts for a politeness budget.
 */
export function createCatalogIngestMonitor(
  deps: Omit<CatalogIngestDeps, 'cooldown'> = {},
): CatalogIngestMonitor {
  const cooldown = new HostCooldown()
  return {
    tick: () => runCatalogIngestTick({ ...deps, cooldown }),
  }
}

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

async function runOwnershipStage(
  secret: string,
  deps: CatalogIngestDeps & { db: Executor; now: () => Date },
): Promise<{ verified: number; expired: number }> {
  const db = deps.db
  const ttlMs = deps.ttlMs

  // Fail closed on a missing secret: no verification is possible, and failing
  // rows for it would purge a misconfiguration's victims. The stuck alarm
  // names the condition instead.
  if (secret === '') return { verified: 0, expired: 0 }

  const rows = await repo.listSubmittedCatalogSubmissions(db)
  if (rows.length === 0) return { verified: 0, expired: 0 }

  let verified = 0
  let expired = 0
  for (const row of rows) {
    const claim: OwnershipClaim = {
      submissionId: row.id,
      hostname: row.hostname,
      verifyToken: row.verify_token,
      tokenIssuedAt: new Date(row.created_at),
    }
    const at = deps.now()
    if (isTokenExpired(claim, at, ttlMs)) {
      await repo.markCatalogSubmissionFailed(row.id, db)
      expired += 1
      continue
    }
    const result = await verifyDomainOwnership(claim, secret, {
      fetchText: deps.fetchText,
      resolveTxt: deps.resolveTxt,
      now: deps.now(),
      ttlMs,
    })
    if (result.ok) {
      const proven = proofLineSha256(expectedProofPayload(claim, secret))
      if (await repo.markCatalogSubmissionOwnershipVerified(row.id, proven, db)) verified += 1
    }
    // Any other outcome leaves the row `submitted` for the next tick. The
    // token TTL bounds retries; per-tick network blips must not kill a claim.
  }
  return { verified, expired }
}

async function runProbeStage(
  secret: string,
  deps: CatalogIngestDeps & { db: Executor; now: () => Date },
): Promise<{ verified: number; failed: number; degraded: number; skipped: number }> {
  const db = deps.db
  const failAfter = deps.failAfter ?? FAIL_AFTER_CONSECUTIVE_FAILURES
  const cadenceMs = deps.cadenceMs ?? REVERIFY_CADENCE_MS

  const listed = await repo.listVerifiedCatalogSubmissionsDueForRecheck(
    new Date(deps.now().getTime() - cadenceMs),
    db,
  )
  const rows = [...(await repo.listOwnershipVerifiedCatalogSubmissions(db)), ...listed]
  if (rows.length === 0) return { verified: 0, failed: 0, degraded: 0, skipped: 0 }
  const candidates: ProbeCandidate[] = rows.map((r) => ({ id: r.id, resourceUrl: r.resource_url }))
  const hostnameById = new Map(rows.map((r) => [r.id, r.hostname]))
  const maxConcurrency = deps.maxConcurrency ?? MAX_PROBE_CONCURRENCY

  // #5262: a listed row is visited only while its address still carries the
  // proof it was listed with. The look happens first: without the proof there is
  // nobody whose price is worth asking for, and nothing of the answer may be
  // written over the row. A row not listed yet proved its address just now.
  const listedById = new Map(listed.map((row) => [row.id, row]))
  const proofMissing = new Set<string>()
  if (secret === '' && listed.length > 0) {
    console.warn(
      `[catalog-ingest] CATALOG_OWNERSHIP_SECRET is not set: ${listed.length} listed row(s) due are probed without a proof check`,
    )
  }
  const admit = async (id: string): Promise<boolean> => {
    const row = listedById.get(id)
    if (row === undefined || secret === '') return true
    const claim: OwnershipClaim = {
      submissionId: row.id,
      hostname: row.hostname,
      verifyToken: row.verify_token,
      tokenIssuedAt: new Date(row.created_at),
    }
    // A stored claim the proof module refuses to build a URL from is this ROW's
    // failure; thrown, it would end the tick for every row after it.
    const found = await recheckDomainOwnership(claim, secret, row.proof_sha256, {
      fetchText: deps.fetchText,
      resolveTxt: deps.resolveTxt,
    }).catch((err: unknown): ProofRecheck => {
      console.warn(`[catalog-ingest] could not check the domain proof of submission ${id}: ${err instanceof Error ? err.message : String(err)}`)
      return { state: 'missing' }
    })
    if (found.state === 'confirmed') {
      await repo.recordCatalogSubmissionProofConfirmed(id, found.sha256, db)
      return true
    }
    const seenAt = row.proof_seen_at === null ? 0 : new Date(row.proof_seen_at).getTime()
    if (found.state === 'unreadable' && deps.now().getTime() - seenAt < PROOF_UNREADABLE_GRACE_MS) {
      console.warn(`[catalog-ingest] the domain proof of submission ${id} could not be read; not counted`)
      return false
    }
    proofMissing.add(id)
    await repo.recordCatalogSubmissionProofLost(id, db)
    return false
  }

  // The MCP walk first, for every candidate, first probe and re-probe alike.
  const outcomes = await runProbeBatch(candidates, {
    admit,
    cooldown: deps.cooldown,
    post: deps.post,
    now: deps.now,
    maxConcurrency,
  })

  // #5249: then the plain-HTTP path, for exactly the candidates the walk
  // called "not an MCP server" on its first leg. The host's cooldown was
  // already recorded by the batch, so this is the same visit, not a second.
  const httpResults = await runHttpFallback(
    outcomes.filter(triggersHttpPath),
    hostnameById,
    { request: deps.request, now: deps.now, maxConcurrency },
  )

  let verified = 0
  let failed = 0
  let degraded = 0
  let skipped = 0
  const countFailure = async (id: string): Promise<void> => {
    const tally = await repo.incrementCatalogSubmissionFailures(id, db)
    if (tally === null) return // row vanished between list and write
    if (tally.streak >= failAfter) {
      if (await repo.markCatalogSubmissionFailed(id, db)) {
        failed += 1
        if (tally.status === 'verified_payable') degraded += 1
      }
    }
  }
  for (const outcome of outcomes) {
    const http = httpResults.get(outcome.id)
    const success =
      outcome.status === 'verified_payable'
        ? {
            name: outcome.metadata.name,
            description: outcome.metadata.description,
            entrypoint: outcome.metadata.entrypoint,
            // What a merchant is founded from when the submitter named none.
            founderName: outcome.metadata.name,
          }
        : http?.ok
          ? {
              name: http.listing.name,
              description: http.listing.description,
              entrypoint: http.listing.entrypoint,
              http: {
                probedUrl: http.listing.probedUrl,
                httpMethod: http.listing.httpMethod,
                bodyExample: http.listing.bodyExample,
                network: http.listing.network,
              },
              // The document's own name; a document without one leaves the host.
              founderName: http.listing.merchantName ?? hostnameById.get(outcome.id) ?? http.listing.name,
            }
          : null
    if (success !== null) {
      const { founderName, ...metadata } = success
      try {
        const mark = await repo.markCatalogSubmissionVerifiedPayable(outcome.id, metadata, db)
        if (mark) {
          verified += 1
          // #3078: a verified offer belongs to a merchant. The host is the
          // find key — a submission on a curated merchant's host joins that
          // merchant; otherwise one is founded from what the submitter said
          // (or the probe's own name: the MCP schema's, or the plain-HTTP
          // document's). Attached once; a re-verification keeps the merchant
          // it has.
          if (!mark.merchant_id) {
            const merchant = await findOrCreateMerchantByHost(
              mark.hostname,
              {
                name: mark.submitted_merchant_name ?? founderName,
                description: metadata.description,
                website: mark.submitted_merchant_website,
              },
              db,
            )
            await repo.setCatalogSubmissionMerchant(mark.id, merchant.id, db)
          }
        }
      } catch (err) {
        // #5249: everything written here is merchant-chosen, so a value the
        // database refuses is this ROW's failure, not the tick's. Uncaught, it
        // ended the tick for every row after it, and the row itself never
        // counted a failure, so it did it again on every visit. A database
        // that is really down still ends the tick: the count below throws too.
        console.warn(
          `[catalog-ingest] could not save the listing of submission ${outcome.id}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        )
        await countFailure(outcome.id)
      }
      continue
    }
    if (outcome.status === 'skipped') {
      // #5262: one failure for the visit, the same streak the price probe counts in.
      if (proofMissing.has(outcome.id)) await countFailure(outcome.id)
      else skipped += 1
      continue
    }
    // failed: the MCP walk failed and the plain-HTTP path either was not
    // tried or failed too. One failure either way.
    await countFailure(outcome.id)
  }
  return { verified, failed, degraded, skipped }
}

/**
 * The ONE outcome of the MCP walk that leads to the plain-HTTP path (#5249):
 * `not_mcp` on the `initialize` leg, which is what a host that speaks HTTP
 * and not MCP answers. `unreachable` never does (a host the guard refused, or
 * that did not answer, gets no further request), and neither does an MCP
 * server that failed later in the walk (`not_mcp` on `tools/list`,
 * `no_payable_tool`, `malformed_challenge`): it IS an MCP server, and an
 * unpayable one.
 */
export function triggersHttpPath(outcome: ProbeOutcome): boolean {
  return outcome.status === 'failed' && outcome.reason === 'not_mcp' && outcome.leg === 'initialize'
}

/** The plain-HTTP probe for each given outcome, under the tick's concurrency cap. */
async function runHttpFallback(
  outcomes: ProbeOutcome[],
  hostnameById: Map<string, string>,
  options: { request?: GuardedSend; now: () => Date; maxConcurrency: number },
): Promise<Map<string, HttpProbeResult>> {
  const results = new Map<string, HttpProbeResult>()
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const outcome = outcomes[cursor]
      cursor += 1
      if (outcome === undefined) return
      const hostname = hostnameById.get(outcome.id)
      if (hostname === undefined) continue
      results.set(outcome.id, await probeHttpSubmission(hostname, { request: options.request, now: options.now }))
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, options.maxConcurrency), Math.max(outcomes.length, 1)) }, () => worker()),
  )
  return results
}

async function runPurgeStage(
  deps: CatalogIngestDeps & { db: Executor; now: () => Date },
): Promise<number> {
  const cutoff = new Date(deps.now().getTime() - (deps.retentionMs ?? RETENTION_TTL_MS))
  return repo.deleteTerminalCatalogSubmissionsBefore(cutoff, deps.db)
}

// ---------------------------------------------------------------------------
// Ops alarms — edge-triggered per process (#1714)
// ---------------------------------------------------------------------------

interface CatalogAlertInput {
  stuckSubmitted: number
  failuresThisTick: number
  massFailureThreshold: number
  now: Date
}

/**
 * Edge-triggered per process, mirroring the delegate/relayer monitors: an
 * ongoing condition fires an alert once (on the 0 -> N edge) instead of on
 * every tick. A leader replica holds steady state; the leader lock means one
 * replica owns the alert channel per tick.
 *
 * Since #3345 the edge also rolls BACK when the webhook delivery fails: the
 * caller (index.ts) checks the sender's verdict and clears this state, so a
 * rejected webhook re-fires on the next tick instead of being dropped. The
 * alert text is composed here; delivery happens up-stack where the URL lives.
 */
const catalogAlertState: { stuckActive: boolean; massFailureActive: boolean } = {
  stuckActive: false,
  massFailureActive: false,
}

export function resetCatalogAlertStateForTests(): void {
  catalogAlertState.stuckActive = false
  catalogAlertState.massFailureActive = false
}

export function catalogAlerts(input: CatalogAlertInput): string[] {
  const alerts: string[] = []
  if (input.stuckSubmitted > 0 && !catalogAlertState.stuckActive) {
    catalogAlertState.stuckActive = true
    alerts.push(
      `Catalog ingestion: ${input.stuckSubmitted} submission(s) stuck in 'submitted' past 48h — check CATALOG_OWNERSHIP_SECRET and the ownership-proof flow.`,
    )
  } else if (input.stuckSubmitted === 0) {
    catalogAlertState.stuckActive = false
  }
  if (input.failuresThisTick >= input.massFailureThreshold && !catalogAlertState.massFailureActive) {
    catalogAlertState.massFailureActive = true
    alerts.push(
      `Catalog ingestion: ${input.failuresThisTick} submission(s) failed this tick (mass-failure threshold ${input.massFailureThreshold}) — probe or ownership verification is likely misbehaving.`,
    )
  } else if (input.failuresThisTick < input.massFailureThreshold) {
    catalogAlertState.massFailureActive = false
  }
  return alerts
}

/**
 * Deliver composed alerts through the shared ops webhook and re-arm on a
 * FAILED send (#3345): a 4xx/5xx or network error (the sender's `'failed'`
 * verdict) must not consume the alarm — the edge rolls back so the next tick
 * re-fires while the condition persists. `'delivered'` commits the edge
 * (edge-triggered as before); `'no-webhook'` is log-only mode — nothing was
 * sent, so the episode counts as handled, exactly as before #3345. The
 * sender never throws, so neither does this.
 */
export async function deliverCatalogAlerts(
  alerts: string[],
  send: (text: string) => Promise<EnvAlertDelivery>,
): Promise<void> {
  for (const text of alerts) {
    if ((await send(text)) === 'failed') resetCatalogAlertStateForTests()
  }
}
