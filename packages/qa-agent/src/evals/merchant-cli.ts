/**
 * The per-merchant pass CLI (#5135, epic #5133 slice 2).
 *
 *   npm run evals:merchants -w packages/qa-agent -- \
 *     --checkouts=checkouts.json --trials=3 --out=merchant-pass.json
 *
 * One lane and one model per invocation (`QA_EVAL_ADAPTER`, `QA_EVAL_MODEL`),
 * because a run carries one model identity and the two lanes run on different
 * machines. The scorecard command (`scorecard-cli.ts`) merges two or more of
 * these reports.
 *
 * Env: the standing suite's `QA_HAVEN_API_URL` / `QA_PAYMENT_TO` (via
 * `loadQaConfig()`), `QA_EVAL_AGENT_API_KEY`, the lane's own adapter env
 * (`QA_EVAL_HERMES_COMMAND` / `QA_EVAL_HERMES_SESSION_LOG`, or the Claude
 * Code lane's), and `QA_EVAL_MODEL` for the report's model identity. The
 * checkout list carries every target — `QA_EVAL_X402_TARGET` is NOT read.
 *
 * Exit codes: 0 when the pass completed (the report carries the verdicts —
 * the pass measures, it does not gate), 2 on a configuration or setup error.
 */

import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { ethers } from 'ethers'
import { ClaudeCodeAdapter, claudeCodeConfigFromEnv } from './claude-code.js'
import { hermesAdapterConfigFromEnv, runHermesTask } from './hermes.js'
import { loadCheckouts } from './checkouts.js'
import { renderMerchantPassSummary, runMerchantPass } from './merchant-pass.js'
import { buildGraderContext } from './cli.js'
import { ERC20_BALANCE_ABI, SEPOLIA_USDC, observerProvider } from '../lib/chain.js'
import { HavenApi } from '../lib/haven-api.js'
import { loadQaConfig } from '../config.js'
import type { EvalAdapter } from './runner.js'

function env(name: string): string {
  const v = process.env[name]?.trim()
  if (!v) {
    console.error(`Missing ${name} — see docs/operations/agent-evals.md § "The per-merchant pass and the scorecard".`)
    process.exit(2)
  }
  return v
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const checkoutsPath = args.find((a) => a.startsWith('--checkouts='))?.split('=')[1]
  if (!checkoutsPath) {
    console.error('--checkouts=<path> is required — the JSON checkout list (see docs/operations/agent-evals.md).')
    process.exit(2)
  }
  const trials = Number(args.find((a) => a.startsWith('--trials='))?.split('=')[1] ?? '3')
  if (!Number.isInteger(trials) || trials < 1) {
    console.error('--trials must be a positive integer')
    process.exit(2)
  }
  const outPath = args.find((a) => a.startsWith('--out='))?.split('=')[1] ?? `merchant-pass-${Date.now()}.json`

  const loaded = await loadCheckouts(resolve(checkoutsPath))
  if ('error' in loaded) {
    console.error(loaded.error)
    process.exit(2)
  }

  const cfg = loadQaConfig()
  const apiKey = env('QA_EVAL_AGENT_API_KEY')
  const lane = process.env.QA_EVAL_ADAPTER?.trim() || 'hermes'
  if (!['hermes', 'claude-code'].includes(lane)) {
    console.error(`QA_EVAL_ADAPTER must be "hermes" or "claude-code", got "${lane}"`)
    process.exit(2)
  }
  const model = process.env.QA_EVAL_MODEL?.trim() || undefined

  const api = new HavenApi(cfg, apiKey)
  const provider = observerProvider()
  const graderContext = buildGraderContext({ api, provider })

  let adapter: EvalAdapter
  if (lane === 'claude-code') {
    adapter = new ClaudeCodeAdapter(claudeCodeConfigFromEnv())
  } else {
    const hermesCfg = hermesAdapterConfigFromEnv()
    adapter = {
      name: 'hermes',
      runTask: (task, trial) => runHermesTask(hermesCfg, { taskId: task.task.id, trial, instruction: task.instruction }),
    }
  }

  // The EIP-3009 teardown signal: a merchant that verifies but does not settle
  // strands USDC on the delegate EOA, so the pass reports the balance delta.
  const delegateBalance = async (): Promise<{ address: string; atomic: string } | { error: string }> => {
    const agent = await api.getAgent()
    if (!agent.ok) return { error: `HTTP ${agent.status} reading GET /machine-payments/agent` }
    const delegate = agent.data.delegate_address
    if (!delegate) return { error: 'agent identity carries no delegate_address' }
    try {
      const usdc = new ethers.Contract(SEPOLIA_USDC, [...ERC20_BALANCE_ABI], provider as never)
      const atomic: bigint = await usdc.balanceOf(delegate)
      return { address: delegate, atomic: atomic.toString() }
    } catch (error) {
      return { error: `balanceOf(${delegate}) failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` }
    }
  }

  console.log(
    `Per-merchant pass: ${loaded.checkouts.length} checkout(s) × ${trials} trials, lane ${lane}, model ${model ?? 'not reported'}.`,
  )
  const report = await runMerchantPass({
    checkouts: loaded.checkouts,
    adapter,
    lane,
    trials,
    ...(model !== undefined ? { model } : {}),
    resolveForTrial: async () => ({ startedAtBlock: await provider.getBlockNumber() }),
    graderContext,
    delegateBalance,
    onTrial: (checkout, record) => {
      console.log(
        `  ${checkout.id} trial ${record.trial}: ${record.pass ? 'pass' : 'fail'} — completion ${record.completion.status}, delivery ${record.delivery.status}`,
      )
    },
  })

  await writeFile(resolve(outPath), JSON.stringify(report, null, 2))
  const summary = renderMerchantPassSummary(report)
  console.log(summary)
  await writeFile(resolve(`${outPath}.summary.txt`), `${summary}\n`)
  process.exit(0)
}

main().catch((err) => {
  console.error((err as Error).message)
  process.exit(2)
})
