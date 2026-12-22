/**
 * The per-merchant pass (#5135, epic #5133 slice 2).
 *
 * One command takes a checkout list, runs k trials of one purchase against
 * each checkout (the pinned control included), and writes a JSON report. It
 * reuses the standing suite's lanes (`EvalAdapter`), its recorded tool-call
 * log and its settlement graders — all merchant-agnostic: they read payment
 * ids from the log and then backend/chain state.
 *
 * What it does NOT reuse is the suite's task loader: the per-merchant task
 * lives outside `packages/qa-agent/src/evals/tasks/`, so the standing 20-task
 * run, its tier ordering and its budget arithmetic are unchanged.
 *
 * One report carries ONE lane and ONE model. The two lanes run on different
 * machines, so the scorecard builder (`scorecard.ts`) is the merge step that
 * lays two or more reports side by side.
 */

import { applyGraders } from './graders.js'
import { toolTrace } from './runner.js'
import { checkoutTask, type Checkout, type CheckoutKind, type CheckoutProduct } from './checkouts.js'
import { gradeTrial, type DimensionVerdict, type SchemeSupport } from './merchant-dimensions.js'
import type { EvalAdapter } from './runner.js'
import type { AgentRunLog, GraderContext, ResolvedTask } from './types.js'

/** One trial of one checkout, as the report carries it. */
export interface MerchantTrialRecord {
  trial: number
  /** True when every settlement grader passed. */
  pass: boolean
  wallMs: number
  /** The first failing grader's detail, or '' when the trial passed. */
  detail: string
  completion: DimensionVerdict
  discoverability: DimensionVerdict
  delivery: DimensionVerdict
  challenge: DimensionVerdict
  scheme: SchemeSupport
  /** Passive failure observations; empty means "not observed". */
  failureBehaviour: string[]
  /** The public-safe tool trace (names + error codes only). */
  trace?: string[]
}

/** One checkout's trials in one pass. */
export interface MerchantCheckoutReport {
  id: string
  label: string
  kind: CheckoutKind
  control: boolean
  target: string
  product: CheckoutProduct
  listedPriceAtomic?: string
  declaredSchemes?: string[]
  trials: MerchantTrialRecord[]
  /** All k trials passed every settlement grader. */
  passAll: boolean
  /** All k trials passed Completion. */
  completionAll: boolean
}

/** The delegate EOA's USDC balance across the pass (the EIP-3009 teardown). */
export type DelegateBalanceDelta =
  | { address: string; beforeAtomic: string; afterAtomic: string; deltaAtomic: string }
  | { error: string }

/** One per-lane, per-model report. */
export interface MerchantPassReport {
  generatedAt: string
  lane: string
  model?: string
  trialsPerTask: number
  checkouts: MerchantCheckoutReport[]
  /**
   * The delegate EOA balance delta over the pass. An EIP-3009-only checkout
   * runs on the bridge: a merchant that verifies but does not settle strands
   * USDC on the delegate EOA, so a positive delta is the sweep teardown.
   */
  delegateBalance?: DelegateBalanceDelta
}

export interface MerchantPassOptions {
  checkouts: Checkout[]
  adapter: EvalAdapter
  /** The lane the pass runs on (`hermes` / `claude-code`). */
  lane: string
  trials: number
  model?: string
  /**
   * Resolve one trial: the observer block immediately before it. The pass
   * never reads the eval budget — a merchant purchase's size is the
   * merchant's price, not a slice of the period budget.
   */
  resolveForTrial: (checkout: Checkout, trial: number) => Promise<{ startedAtBlock?: number }>
  /** The grader probes (backend/chain), injected per pass. */
  graderContext: Omit<GraderContext, 'resolved'>
  /** Snapshot the delegate EOA balance before and after the pass. */
  delegateBalance?: () => Promise<{ address: string; atomic: string } | { error: string }>
  /** Hook for the CLI: observe each trial as it lands. */
  onTrial?: (checkout: Checkout, record: MerchantTrialRecord) => void
}

function failureRecord(trial: number, wallMs: number, detail: string): MerchantTrialRecord {
  const verdict: DimensionVerdict = { status: 'fail', detail }
  return {
    trial,
    pass: false,
    wallMs,
    detail,
    completion: verdict,
    discoverability: verdict,
    delivery: verdict,
    challenge: verdict,
    scheme: { erc7710: false, eip3009: false, mpp: 'not_assessed', detail },
    failureBehaviour: [],
  }
}

/**
 * Run the pass. A resolve or adapter failure is a RED TRIAL with its cause,
 * never an exception up the stack: a pass must finish and report, the same
 * contract the standing runner has.
 */
export async function runMerchantPass(opts: MerchantPassOptions): Promise<MerchantPassReport> {
  // A balance read must never abort the pass: a transport failure is reported
  // as the delta's own error, and the trials still run.
  const readDelegate = async (): Promise<{ address: string; atomic: string } | { error: string } | undefined> => {
    if (!opts.delegateBalance) return undefined
    try {
      return await opts.delegateBalance()
    } catch (err) {
      return { error: `delegate balance read failed: ${String((err as Error)?.message ?? err).slice(0, 200)}` }
    }
  }
  const before = await readDelegate()
  const checkouts: MerchantCheckoutReport[] = []

  for (const checkout of opts.checkouts) {
    const task = checkoutTask(checkout)
    const trials: MerchantTrialRecord[] = []
    for (let trial = 1; trial <= opts.trials; trial++) {
      const startedAt = Date.now()
      let resolved: ResolvedTask
      try {
        const r = await opts.resolveForTrial(checkout, trial)
        resolved = {
          task,
          // The merchant's price is unknown at resolve time; the settlement
          // graders read the payment's own amount from the backend.
          amountAtomic: 0n,
          instruction: task.instruction,
          ...(r.startedAtBlock !== undefined ? { startedAtBlock: r.startedAtBlock } : {}),
        }
      } catch (err) {
        const record = failureRecord(trial, Date.now() - startedAt, `resolve failure: ${String((err as Error)?.message ?? err).slice(0, 300)}`)
        trials.push(record)
        opts.onTrial?.(checkout, record)
        continue
      }

      let log: AgentRunLog
      try {
        log = await opts.adapter.runTask(resolved, trial)
      } catch (err) {
        const record = failureRecord(trial, Date.now() - startedAt, `adapter failure: ${String((err as Error)?.message ?? err).slice(0, 300)}`)
        trials.push(record)
        opts.onTrial?.(checkout, record)
        continue
      }

      let graderResults: Awaited<ReturnType<typeof applyGraders>>
      try {
        graderResults = await applyGraders(log, task.graders, { resolved, ...opts.graderContext })
      } catch (err) {
        // A probe transport failure is a RED TRIAL with its cause, never an
        // abort: the pass must finish and report, the same contract the
        // standing runner has for a resolve or adapter failure. The
        // log-derived dimensions are still read — only Completion is lost.
        const detail = `grader failure: ${String((err as Error)?.message ?? err).slice(0, 300)}`
        const dims = gradeTrial(log, [{ name: 'payment_status_settled', pass: false, detail }], {
          lane: opts.lane,
          kind: checkout.kind,
          ...(checkout.listedPriceAtomic !== undefined ? { listedPriceAtomic: checkout.listedPriceAtomic } : {}),
        })
        const record: MerchantTrialRecord = {
          trial,
          pass: false,
          wallMs: Date.now() - startedAt,
          detail,
          ...dims,
          trace: toolTrace(log),
        }
        trials.push(record)
        opts.onTrial?.(checkout, record)
        continue
      }
      const dims = gradeTrial(log, graderResults, {
        lane: opts.lane,
        kind: checkout.kind,
        ...(checkout.listedPriceAtomic !== undefined ? { listedPriceAtomic: checkout.listedPriceAtomic } : {}),
      })
      const firstFail = graderResults.find((g) => !g.pass)
      const record: MerchantTrialRecord = {
        trial,
        pass: firstFail === undefined,
        wallMs: Date.now() - startedAt,
        detail: firstFail?.detail ?? '',
        ...dims,
        trace: toolTrace(log),
      }
      trials.push(record)
      opts.onTrial?.(checkout, record)
    }

    const passed = trials.filter((t) => t.pass).length
    checkouts.push({
      id: checkout.id,
      label: checkout.label,
      kind: checkout.kind,
      control: checkout.control === true,
      target: checkout.target,
      product: checkout.product,
      ...(checkout.listedPriceAtomic !== undefined ? { listedPriceAtomic: checkout.listedPriceAtomic } : {}),
      ...(checkout.schemes !== undefined ? { declaredSchemes: checkout.schemes } : {}),
      trials,
      passAll: trials.length > 0 && passed === trials.length,
      completionAll: trials.length > 0 && trials.every((t) => t.completion.status === 'pass'),
    })
  }

  const after = await readDelegate()
  let delegateBalance: DelegateBalanceDelta | undefined
  if (before !== undefined && after !== undefined) {
    if ('error' in before) delegateBalance = { error: before.error }
    else if ('error' in after) delegateBalance = { error: after.error }
    else {
      delegateBalance = {
        address: before.address,
        beforeAtomic: before.atomic,
        afterAtomic: after.atomic,
        deltaAtomic: (BigInt(after.atomic) - BigInt(before.atomic)).toString(),
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    lane: opts.lane,
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    trialsPerTask: opts.trials,
    checkouts,
    ...(delegateBalance !== undefined ? { delegateBalance } : {}),
  }
}

/** The readable half of a per-merchant report — plain text, pasteable into an issue. */
export function renderMerchantPassSummary(report: MerchantPassReport): string {
  const lines: string[] = []
  lines.push(`Per-merchant pass — ${report.lane} — ${report.model ?? 'model not reported'} — ${report.generatedAt}`)
  lines.push(`Trials per checkout: ${report.trialsPerTask}`)
  lines.push('')
  for (const c of report.checkouts) {
    const role = c.control ? 'control' : 'merchant'
    lines.push(`${c.passAll ? 'PASS^k' : 'fail  '}  ${c.id}  (${role}, ${c.kind})  ${c.trials.filter((t) => t.pass).length}/${c.trials.length} trials passed`)
    for (const t of c.trials) {
      lines.push(
        `        trial ${t.trial} (${t.wallMs}ms): completion ${t.completion.status}, delivery ${t.delivery.status}, ` +
          `discoverability ${t.discoverability.status}, challenge ${t.challenge.status}`,
      )
      if (!t.pass) lines.push(`          ${t.detail}`)
      if (t.failureBehaviour.length > 0) lines.push(`          failure behaviour: ${t.failureBehaviour.join('; ')}`)
    }
  }
  lines.push('')
  if (report.delegateBalance !== undefined) {
    if ('error' in report.delegateBalance) {
      lines.push(`Delegate EOA balance: not read (${report.delegateBalance.error})`)
    } else {
      const delta = BigInt(report.delegateBalance.deltaAtomic)
      lines.push(
        `Delegate EOA ${report.delegateBalance.address}: ${report.delegateBalance.beforeAtomic} → ${report.delegateBalance.afterAtomic} atomic USDC ` +
          `(delta ${report.delegateBalance.deltaAtomic})`,
      )
      if (delta > 0n) {
        lines.push(
          `WARNING: ${report.delegateBalance.deltaAtomic} atomic USDC is stranded on the delegate EOA — run haven_sweep_delegate as the teardown.`,
        )
      }
    }
  }
  return lines.join('\n')
}
