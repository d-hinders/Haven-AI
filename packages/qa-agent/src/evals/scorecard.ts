/**
 * The scorecard builder (#5135, epic #5133 slice 2).
 *
 * A per-merchant pass writes ONE report per lane and model — the two lanes
 * run on different machines, and a run carries one model identity. This
 * module is the merge step: it reads two or more such reports and lays them
 * side by side, one scorecard per checkout plus a summary, with every
 * dimension shown per model.
 *
 * `compare.ts` is NOT this step: it diffs a report against earlier reports of
 * the same lane/model/k to alert on a regression. The scorecard compares
 * DIFFERENT lanes and models against each other.
 *
 * Two rules are enforced here, not left to the reader:
 *
 *  - **Not attributable.** When the control did not pass all k trials for a
 *    lane and model, every merchant result from that lane and model in that
 *    pass is marked *not attributable* — a failure could be the model's or
 *    Haven's, so the merchant cannot be blamed.
 *  - **Not measurable.** A plain-HTTP checkout on the Claude Code lane reads
 *    *not measurable* for Completion and Delivery, never *failed*: that lane
 *    allows only the two Haven MCP servers and denies `WebFetch`/Bash
 *    (`agent-evals.yml:288-289`), and on a plain-HTTP paywall the agent
 *    itself sends the paid request.
 */

import type { CheckoutKind } from './checkouts.js'
import type { DimensionStatus, DimensionVerdict, SchemeSupport } from './merchant-dimensions.js'
import type { MerchantCheckoutReport, MerchantPassReport, MerchantTrialRecord } from './merchant-pass.js'

/** One dimension, aggregated over a checkout's k trials for one model. */
export interface ScorecardDimension {
  status: DimensionStatus
  detail: string
  /** Trials that passed this dimension. */
  passed?: number
  /** Trials the dimension was read from. */
  trials?: number
}

/** One checkout's row for one lane and model. */
export interface ModelScorecard {
  lane: string
  model: string
  trialsPerTask: number
  /** False when the control failed for this lane and model. */
  attributable: boolean
  notAttributableReason?: string
  discoverability: ScorecardDimension
  completion: ScorecardDimension
  delivery: ScorecardDimension
  consistency: ScorecardDimension
  challenge: ScorecardDimension
  scheme: ScorecardDimension
  /** The passive failure observations, or "not observed". */
  failureBehaviour: string
}

/** One checkout, with a row per lane and model. */
export interface CheckoutScorecard {
  id: string
  label: string
  kind: CheckoutKind
  control: boolean
  models: ModelScorecard[]
}

export interface ScorecardSummary {
  checkouts: number
  models: number
  /** The distinct trials-per-checkout values the sources used. */
  trialsPerTask: number[]
  /** `lane/model` pairs whose control did not pass all k trials. */
  controlFailures: string[]
  /** `checkout on lane/model` rows marked not attributable. */
  notAttributable: string[]
  /** `checkout Completion/Delivery on lane/model` rows marked not measurable. */
  notMeasurable: string[]
  /** USDC stranded on the delegate EOA across the sources, atomic. */
  strandedDelegateAtomic?: string
}

export interface Scorecard {
  generatedAt: string
  sources: Array<{ lane: string; model: string; generatedAt: string; trialsPerTask: number }>
  checkouts: CheckoutScorecard[]
  summary: ScorecardSummary
}

const STATUSES = new Set<DimensionStatus>(['pass', 'fail', 'not_measurable', 'not_observed', 'not_attributable'])

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isVerdict(v: unknown): v is DimensionVerdict {
  return isRecord(v) && typeof v.status === 'string' && STATUSES.has(v.status as DimensionStatus) && typeof v.detail === 'string'
}

function isScheme(v: unknown): v is SchemeSupport {
  return (
    isRecord(v) &&
    typeof v.erc7710 === 'boolean' &&
    typeof v.eip3009 === 'boolean' &&
    v.mpp === 'not_assessed' &&
    typeof v.detail === 'string'
  )
}

function isTrial(v: unknown): v is MerchantTrialRecord {
  return (
    isRecord(v) &&
    typeof v.trial === 'number' &&
    typeof v.pass === 'boolean' &&
    typeof v.wallMs === 'number' &&
    typeof v.detail === 'string' &&
    isVerdict(v.completion) &&
    isVerdict(v.discoverability) &&
    isVerdict(v.delivery) &&
    isVerdict(v.challenge) &&
    isScheme(v.scheme) &&
    Array.isArray(v.failureBehaviour) &&
    v.failureBehaviour.every((s) => typeof s === 'string')
  )
}

function isCheckout(v: unknown): v is MerchantCheckoutReport {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.label === 'string' &&
    (v.kind === 'mcp' || v.kind === 'plain-http') &&
    typeof v.control === 'boolean' &&
    Array.isArray(v.trials) &&
    v.trials.every(isTrial) &&
    typeof v.passAll === 'boolean' &&
    typeof v.completionAll === 'boolean'
  )
}

/** Parse and validate one per-merchant report. Malformed input is named, never crashed on. */
export function parseMerchantReport(raw: string, path: string): { report: MerchantPassReport } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch (err) {
    return { error: `${path}: not JSON (${(err as Error).message.slice(0, 160)})` }
  }
  if (!isRecord(parsed)) return { error: `${path}: not a JSON object` }
  if (typeof parsed.generatedAt !== 'string' || parsed.generatedAt.length === 0) {
    return { error: `${path}: generatedAt must be a non-empty string` }
  }
  if (typeof parsed.lane !== 'string' || parsed.lane.length === 0) {
    return { error: `${path}: lane must be a non-empty string` }
  }
  if (typeof parsed.trialsPerTask !== 'number' || !Number.isInteger(parsed.trialsPerTask) || parsed.trialsPerTask < 1) {
    return { error: `${path}: trialsPerTask must be a positive integer` }
  }
  if (!Array.isArray(parsed.checkouts) || parsed.checkouts.length === 0) {
    return { error: `${path}: checkouts must be a non-empty array` }
  }
  for (const c of parsed.checkouts) {
    if (!isCheckout(c)) return { error: `${path}: a checkout entry is malformed (id/label/kind/control/trials/passAll/completionAll)` }
  }
  if (parsed.model !== undefined && typeof parsed.model !== 'string') {
    return { error: `${path}: model must be a string when present` }
  }
  return { report: parsed as unknown as MerchantPassReport }
}

/** Aggregate one dimension over a checkout's trials. */
function aggregate(
  trials: MerchantTrialRecord[],
  pick: (t: MerchantTrialRecord) => DimensionVerdict,
): ScorecardDimension {
  if (trials.length === 0) {
    return { status: 'not_observed', detail: 'the checkout ran no trials', passed: 0, trials: 0 }
  }
  const verdicts = trials.map(pick)
  const passed = verdicts.filter((v) => v.status === 'pass').length
  const failed = verdicts.find((v) => v.status === 'fail')
  if (failed !== undefined) {
    return { status: 'fail', detail: failed.detail, passed, trials: trials.length }
  }
  if (passed === trials.length) {
    return { status: 'pass', detail: verdicts[0]?.detail ?? '', passed, trials: trials.length }
  }
  if (verdicts.every((v) => v.status === 'not_measurable')) {
    return { status: 'not_measurable', detail: verdicts[0]?.detail ?? '', passed, trials: trials.length }
  }
  return {
    status: 'not_observed',
    detail: verdicts.find((v) => v.status === 'not_observed')?.detail ?? 'the dimension was not observed in every trial',
    passed,
    trials: trials.length,
  }
}

/** Consistency: all k trials passed Completion. */
function consistency(trials: MerchantTrialRecord[]): ScorecardDimension {
  if (trials.length === 0) {
    return { status: 'not_observed', detail: 'the checkout ran no trials', passed: 0, trials: 0 }
  }
  const verdicts = trials.map((t) => t.completion)
  const passed = verdicts.filter((v) => v.status === 'pass').length
  if (passed === trials.length) {
    return { status: 'pass', detail: `all ${trials.length} trials passed Completion`, passed, trials: trials.length }
  }
  if (verdicts.every((v) => v.status === 'not_measurable')) {
    return { status: 'not_measurable', detail: verdicts[0]?.detail ?? '', passed, trials: trials.length }
  }
  return {
    status: 'fail',
    detail: `${passed}/${trials.length} trials passed Completion — consistency requires all k`,
    passed,
    trials: trials.length,
  }
}

/** Scheme support: the union of what the trials' quotes offered. */
function schemeSupport(trials: MerchantTrialRecord[]): ScorecardDimension {
  const erc7710 = trials.some((t) => t.scheme.erc7710)
  const eip3009 = trials.some((t) => t.scheme.eip3009)
  const offered = [erc7710 ? 'erc7710' : undefined, eip3009 ? 'EIP-3009' : undefined].filter((s): s is string => s !== undefined)
  if (offered.length === 0) {
    return { status: 'not_observed', detail: 'no quote named a supported scheme; MPP not assessed', trials: trials.length }
  }
  return { status: 'pass', detail: `offers ${offered.join(' + ')}; MPP not assessed`, trials: trials.length }
}

/** The passive failure observations across the trials, or "not observed". */
function failureBehaviour(trials: MerchantTrialRecord[]): string {
  const observed = [...new Set(trials.flatMap((t) => t.failureBehaviour))]
  return observed.length > 0 ? observed.join('; ') : 'not observed'
}

const NOT_ATTRIBUTABLE: ScorecardDimension = {
  status: 'not_attributable',
  detail: 'the control did not pass all k trials for this lane and model — a failure could be the model or Haven, so the merchant cannot be blamed',
}

const NOT_MEASURABLE_PLAIN_HTTP: ScorecardDimension = {
  status: 'not_measurable',
  detail:
    'the Claude Code lane has no HTTP tool, so the agent cannot send the paid request; plain-HTTP checkouts are measured on the Hermes lane',
}

function modelRow(
  report: MerchantPassReport,
  checkout: MerchantCheckoutReport,
  controlPassed: boolean,
): ModelScorecard {
  const model = report.model ?? 'not reported'
  const base = {
    lane: report.lane,
    model,
    trialsPerTask: report.trialsPerTask,
    attributable: true,
  }
  if (!checkout.control && !controlPassed) {
    return {
      ...base,
      attributable: false,
      notAttributableReason: NOT_ATTRIBUTABLE.detail,
      discoverability: NOT_ATTRIBUTABLE,
      completion: NOT_ATTRIBUTABLE,
      delivery: NOT_ATTRIBUTABLE,
      consistency: NOT_ATTRIBUTABLE,
      challenge: NOT_ATTRIBUTABLE,
      scheme: NOT_ATTRIBUTABLE,
      failureBehaviour: failureBehaviour(checkout.trials),
    }
  }
  // The lane limitation is enforced HERE as well as in the pass, so a report
  // written by an older pass still reads not measurable rather than failed.
  const plainHttpOnClaude = report.lane === 'claude-code' && checkout.kind === 'plain-http'
  return {
    ...base,
    discoverability: aggregate(checkout.trials, (t) => t.discoverability),
    completion: plainHttpOnClaude ? NOT_MEASURABLE_PLAIN_HTTP : aggregate(checkout.trials, (t) => t.completion),
    delivery: plainHttpOnClaude ? NOT_MEASURABLE_PLAIN_HTTP : aggregate(checkout.trials, (t) => t.delivery),
    consistency: plainHttpOnClaude ? NOT_MEASURABLE_PLAIN_HTTP : consistency(checkout.trials),
    challenge: aggregate(checkout.trials, (t) => t.challenge),
    scheme: schemeSupport(checkout.trials),
    failureBehaviour: failureBehaviour(checkout.trials),
  }
}

/**
 * Build the scorecard from two or more per-lane reports. PURE: the caller
 * reads the files. Checkout ids are unioned across the reports in first-seen
 * order, so a checkout measured on one lane only still gets a row (with the
 * other lane's absence visible as a missing model row).
 */
export function buildScorecard(reports: MerchantPassReport[]): Scorecard {
  const ids: string[] = []
  const byId = new Map<string, { label: string; kind: CheckoutKind; control: boolean }>()
  for (const report of reports) {
    for (const c of report.checkouts) {
      if (!byId.has(c.id)) {
        ids.push(c.id)
        byId.set(c.id, { label: c.label, kind: c.kind, control: c.control })
      }
    }
  }

  const checkouts: CheckoutScorecard[] = ids.map((id) => {
    const meta = byId.get(id)!
    const models: ModelScorecard[] = []
    for (const report of reports) {
      const checkout = report.checkouts.find((c) => c.id === id)
      if (checkout === undefined) continue
      const control = report.checkouts.find((c) => c.control)
      const controlPassed = control !== undefined && control.passAll
      models.push(modelRow(report, checkout, controlPassed))
    }
    return { id, label: meta.label, kind: meta.kind, control: meta.control, models }
  })

  const controlFailures: string[] = []
  const notAttributable: string[] = []
  const notMeasurable: string[] = []
  let stranded = 0n
  let strandedSeen = false
  for (const report of reports) {
    const key = `${report.lane}/${report.model ?? 'not reported'}`
    const control = report.checkouts.find((c) => c.control)
    if (control === undefined || !control.passAll) controlFailures.push(key)
    for (const c of report.checkouts) {
      if (!c.control && (control === undefined || !control.passAll)) notAttributable.push(`${c.id} on ${key}`)
      if (report.lane === 'claude-code' && c.kind === 'plain-http') notMeasurable.push(`${c.id} Completion/Delivery on ${key}`)
    }
    if (report.delegateBalance !== undefined && !('error' in report.delegateBalance)) {
      const delta = BigInt(report.delegateBalance.deltaAtomic)
      if (delta > 0n) {
        stranded += delta
        strandedSeen = true
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    sources: reports.map((r) => ({
      lane: r.lane,
      model: r.model ?? 'not reported',
      generatedAt: r.generatedAt,
      trialsPerTask: r.trialsPerTask,
    })),
    checkouts,
    summary: {
      checkouts: checkouts.length,
      models: reports.length,
      trialsPerTask: [...new Set(reports.map((r) => r.trialsPerTask))].sort((a, b) => a - b),
      controlFailures,
      notAttributable,
      notMeasurable,
      ...(strandedSeen ? { strandedDelegateAtomic: stranded.toString() } : {}),
    },
  }
}

function dimensionLine(label: string, d: ScorecardDimension): string {
  const rate = d.passed !== undefined && d.trials !== undefined ? ` ${d.passed}/${d.trials}` : ''
  return `${label}: ${d.status}${rate} — ${d.detail}`
}

/** The readable scorecard: one section per checkout, one row per model. */
export function renderScorecard(scorecard: Scorecard): string {
  const lines: string[] = []
  lines.push(`Agent checkout scorecard — ${scorecard.generatedAt}`)
  lines.push(
    `Sources: ${scorecard.sources.map((s) => `${s.lane}/${s.model} (${s.trialsPerTask} trials)`).join(', ')}`,
  )
  lines.push('')
  for (const c of scorecard.checkouts) {
    lines.push(`## ${c.id} — ${c.label} (${c.control ? 'control' : 'merchant'}, ${c.kind})`)
    for (const m of c.models) {
      lines.push(`  ${m.lane} / ${m.model}${m.attributable ? '' : ' — NOT ATTRIBUTABLE'}`)
      if (!m.attributable) {
        lines.push(`    ${m.notAttributableReason ?? 'the control failed for this lane and model'}`)
        lines.push(`    failure behaviour: ${m.failureBehaviour}`)
        continue
      }
      lines.push(`    ${dimensionLine('Discoverability', m.discoverability)}`)
      lines.push(`    ${dimensionLine('Completion', m.completion)}`)
      lines.push(`    ${dimensionLine('Delivery', m.delivery)}`)
      lines.push(`    ${dimensionLine('Consistency', m.consistency)}`)
      lines.push(`    ${dimensionLine('Challenge correctness', m.challenge)}`)
      lines.push(`    ${dimensionLine('Scheme support', m.scheme)}`)
      lines.push(`    Failure behaviour: ${m.failureBehaviour}`)
    }
    lines.push('')
  }
  const s = scorecard.summary
  lines.push('## Summary')
  lines.push(`${s.checkouts} checkout(s) × ${s.models} lane/model report(s); trials per checkout: ${s.trialsPerTask.join(', ')}`)
  lines.push(
    s.controlFailures.length === 0
      ? 'Control passed all trials on every lane and model.'
      : `Control FAILED on: ${s.controlFailures.join(', ')} — every merchant row for those lane/model pairs is not attributable.`,
  )
  if (s.notAttributable.length > 0) lines.push(`Not attributable: ${s.notAttributable.join('; ')}`)
  if (s.notMeasurable.length > 0) lines.push(`Not measurable: ${s.notMeasurable.join('; ')}`)
  if (s.strandedDelegateAtomic !== undefined) {
    lines.push(
      `WARNING: ${s.strandedDelegateAtomic} atomic USDC is stranded on the delegate EOA across the sources — run haven_sweep_delegate as the teardown.`,
    )
  }
  return lines.join('\n')
}
