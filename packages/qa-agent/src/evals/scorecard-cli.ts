/**
 * The scorecard CLI (#5135, epic #5133 slice 2).
 *
 *   npm run evals:scorecard -w packages/qa-agent -- \
 *     --reports=hermes.json,claude-code.json --out=scorecard.json
 *
 * Reads TWO or more per-lane reports (one lane and model each) and writes one
 * scorecard per checkout plus a summary, with every dimension shown per
 * model. No agent, no chain, no eval env — pure report reading, like
 * `--compare-with`.
 *
 * Exit codes: 0 when the scorecard was written, 2 on a malformed report or a
 * missing argument.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buildScorecard, parseMerchantReport, renderScorecard } from './scorecard.js'
import type { MerchantPassReport } from './merchant-pass.js'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const reportsArg = args.find((a) => a.startsWith('--reports='))?.split('=')[1]
  if (!reportsArg) {
    console.error('--reports=<a.json,b.json,…> is required — two or more per-lane reports.')
    process.exit(2)
  }
  const paths = reportsArg
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (paths.length < 2) {
    console.error('--reports needs TWO or more per-lane reports — one scorecard compares lanes and models.')
    process.exit(2)
  }
  const outPath = args.find((a) => a.startsWith('--out='))?.split('=')[1] ?? `scorecard-${Date.now()}.json`

  const reports: MerchantPassReport[] = []
  for (const p of paths) {
    let raw: string
    try {
      raw = await readFile(resolve(p), 'utf8')
    } catch (err) {
      console.error(`could not read ${p}: ${(err as Error).message}`)
      process.exit(2)
    }
    const parsed = parseMerchantReport(raw, p)
    if ('error' in parsed) {
      console.error(parsed.error)
      process.exit(2)
    }
    reports.push(parsed.report)
  }

  const scorecard = buildScorecard(reports)
  await writeFile(resolve(outPath), JSON.stringify(scorecard, null, 2))
  const rendered = renderScorecard(scorecard)
  console.log(rendered)
  await writeFile(resolve(`${outPath}.summary.txt`), `${rendered}\n`)
  process.exit(0)
}

main().catch((err) => {
  console.error((err as Error).message)
  process.exit(2)
})
