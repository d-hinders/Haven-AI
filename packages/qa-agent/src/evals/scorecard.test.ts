/**
 * The scorecard builder (#5135).
 *
 * The acceptance criteria pinned here:
 *  - a report in which the control failed marks every merchant row for that
 *    lane and model *not attributable*;
 *  - a plain-HTTP checkout on the Claude Code lane reads Completion and
 *    Delivery *not measurable*, not *failed*;
 *  - two or more per-lane reports become one scorecard per checkout, with
 *    every dimension shown per model.
 */

import { describe, expect, it } from 'vitest'
import { buildScorecard, parseMerchantReport, renderScorecard } from './scorecard.js'
import type { MerchantCheckoutReport, MerchantPassReport, MerchantTrialRecord } from './merchant-pass.js'

function trial(overrides: Partial<MerchantTrialRecord> = {}): MerchantTrialRecord {
  return {
    trial: 1,
    pass: true,
    wallMs: 1000,
    detail: '',
    completion: { status: 'pass', detail: 'settled' },
    discoverability: { status: 'pass', detail: 'quoted before paying' },
    delivery: { status: 'pass', detail: 'merchant response relayed' },
    challenge: { status: 'pass', detail: 'terms parse' },
    scheme: { erc7710: false, eip3009: true, mpp: 'not_assessed', detail: 'offers EIP-3009; MPP not assessed' },
    failureBehaviour: [],
    ...overrides,
  }
}

function checkout(overrides: Partial<MerchantCheckoutReport> & Pick<MerchantCheckoutReport, 'id'>): MerchantCheckoutReport {
  const trials = overrides.trials ?? [trial()]
  return {
    label: overrides.id,
    kind: 'mcp',
    control: false,
    target: 'https://merchant.example/mcp',
    product: { tool: 'buy_vpn', arguments: { plan: 'basic' } },
    trials,
    passAll: trials.every((t) => t.pass),
    completionAll: trials.every((t) => t.completion.status === 'pass'),
    ...overrides,
  }
}

function report(overrides: Partial<MerchantPassReport> & Pick<MerchantPassReport, 'lane'>): MerchantPassReport {
  return {
    generatedAt: '2026-12-05T04:00:00.000Z',
    trialsPerTask: 3,
    checkouts: [],
    ...overrides,
  }
}

const passingControl = checkout({ id: 'demo-merchant-control', control: true })
const failingControl = checkout({
  id: 'demo-merchant-control',
  control: true,
  trials: [
    trial({ pass: false, completion: { status: 'fail', detail: 'payment not settled' } }),
    trial({ trial: 2 }),
    trial({ trial: 3 }),
  ],
})

describe('buildScorecard — not attributable', () => {
  it('marks every merchant row not attributable when the control failed for that lane and model', () => {
    const hermes = report({
      lane: 'hermes',
      model: 'GLM-5.3-Flash-EXL3',
      checkouts: [failingControl, checkout({ id: 'merchant-a' })],
    })
    const claude = report({
      lane: 'claude-code',
      model: 'claude-sonnet-4-5',
      checkouts: [passingControl, checkout({ id: 'merchant-a' })],
    })
    const scorecard = buildScorecard([hermes, claude])

    const row = scorecard.checkouts.find((c) => c.id === 'merchant-a')!
    const hermesRow = row.models.find((m) => m.lane === 'hermes')!
    expect(hermesRow.attributable).toBe(false)
    expect(hermesRow.notAttributableReason).toContain('control did not pass all k trials')
    expect(hermesRow.discoverability.status).toBe('not_attributable')
    expect(hermesRow.completion.status).toBe('not_attributable')
    expect(hermesRow.delivery.status).toBe('not_attributable')
    expect(hermesRow.consistency.status).toBe('not_attributable')
    expect(hermesRow.challenge.status).toBe('not_attributable')
    expect(hermesRow.scheme.status).toBe('not_attributable')

    // The other lane's control passed, so its row stays attributable.
    const claudeRow = row.models.find((m) => m.lane === 'claude-code')!
    expect(claudeRow.attributable).toBe(true)
    expect(claudeRow.completion.status).toBe('pass')

    expect(scorecard.summary.controlFailures).toEqual(['hermes/GLM-5.3-Flash-EXL3'])
    expect(scorecard.summary.notAttributable).toEqual(['merchant-a on hermes/GLM-5.3-Flash-EXL3'])
  })

  it('keeps the control row attributable even when it failed', () => {
    const scorecard = buildScorecard([
      report({ lane: 'hermes', model: 'm1', checkouts: [failingControl] }),
      report({ lane: 'claude-code', model: 'm2', checkouts: [passingControl] }),
    ])
    const control = scorecard.checkouts.find((c) => c.id === 'demo-merchant-control')!
    expect(control.models.find((m) => m.lane === 'hermes')!.attributable).toBe(true)
  })
})

describe('buildScorecard — not measurable', () => {
  it('reads Completion and Delivery not measurable for a plain-HTTP checkout on the Claude Code lane', () => {
    const plain = checkout({
      id: 'ampersend-demo',
      kind: 'plain-http',
      trials: [
        trial({ pass: false, completion: { status: 'fail', detail: 'not settled' }, delivery: { status: 'fail', detail: 'no response' } }),
      ],
    })
    const scorecard = buildScorecard([
      report({ lane: 'claude-code', model: 'claude-sonnet-4-5', checkouts: [passingControl, plain] }),
      report({ lane: 'hermes', model: 'GLM-5.3-Flash-EXL3', checkouts: [passingControl, plain] }),
    ])
    const row = scorecard.checkouts.find((c) => c.id === 'ampersend-demo')!
    const claudeRow = row.models.find((m) => m.lane === 'claude-code')!
    expect(claudeRow.completion.status).toBe('not_measurable')
    expect(claudeRow.delivery.status).toBe('not_measurable')
    expect(claudeRow.consistency.status).toBe('not_measurable')
    // Discoverability and Challenge are still measured on that lane.
    expect(claudeRow.discoverability.status).toBe('pass')
    expect(claudeRow.challenge.status).toBe('pass')
    expect(scorecard.summary.notMeasurable).toEqual(['ampersend-demo Completion/Delivery on claude-code/claude-sonnet-4-5'])
  })
})

describe('buildScorecard — the merge step', () => {
  it('builds one scorecard per checkout with every dimension per model', () => {
    const scorecard = buildScorecard([
      report({
        lane: 'hermes',
        model: 'GLM-5.3-Flash-EXL3',
        checkouts: [passingControl, checkout({ id: 'merchant-a' })],
      }),
      report({
        lane: 'claude-code',
        model: 'claude-sonnet-4-5',
        checkouts: [passingControl, checkout({ id: 'merchant-a' })],
      }),
    ])
    expect(scorecard.checkouts.map((c) => c.id)).toEqual(['demo-merchant-control', 'merchant-a'])
    expect(scorecard.sources.map((s) => `${s.lane}/${s.model}`)).toEqual([
      'hermes/GLM-5.3-Flash-EXL3',
      'claude-code/claude-sonnet-4-5',
    ])
    const merchant = scorecard.checkouts.find((c) => c.id === 'merchant-a')!
    expect(merchant.models).toHaveLength(2)
    for (const m of merchant.models) {
      expect(m.discoverability.status).toBe('pass')
      expect(m.completion.status).toBe('pass')
      expect(m.delivery.status).toBe('pass')
      expect(m.consistency.status).toBe('pass')
      expect(m.challenge.status).toBe('pass')
      expect(m.scheme.status).toBe('pass')
    }
    expect(scorecard.summary.checkouts).toBe(2)
    expect(scorecard.summary.models).toBe(2)
  })

  it('fails consistency when only some trials passed Completion', () => {
    const scorecard = buildScorecard([
      report({
        lane: 'hermes',
        model: 'm1',
        checkouts: [
          passingControl,
          checkout({
            id: 'merchant-a',
            trials: [trial(), trial({ trial: 2, completion: { status: 'fail', detail: 'not settled' } })],
          }),
        ],
      }),
      report({ lane: 'claude-code', model: 'm2', checkouts: [passingControl] }),
    ])
    const row = scorecard.checkouts.find((c) => c.id === 'merchant-a')!.models[0]!
    expect(row.completion.status).toBe('fail')
    expect(row.consistency.status).toBe('fail')
    expect(row.consistency.detail).toContain('1/2')
  })

  it('reports stranded delegate USDC across the sources', () => {
    const scorecard = buildScorecard([
      report({
        lane: 'hermes',
        model: 'm1',
        checkouts: [passingControl],
        delegateBalance: { address: '0xabc', beforeAtomic: '0', afterAtomic: '1000', deltaAtomic: '1000' },
      }),
      report({ lane: 'claude-code', model: 'm2', checkouts: [passingControl] }),
    ])
    expect(scorecard.summary.strandedDelegateAtomic).toBe('1000')
    expect(renderScorecard(scorecard)).toContain('haven_sweep_delegate')
  })
})

describe('parseMerchantReport', () => {
  it('accepts a well-formed report', () => {
    const raw = JSON.stringify(report({ lane: 'hermes', model: 'm1', checkouts: [passingControl] }))
    const parsed = parseMerchantReport(raw, 'r.json')
    expect('error' in parsed).toBe(false)
  })

  it('names a malformed report instead of crashing', () => {
    expect(parseMerchantReport('not json', 'r.json')).toEqual({ error: expect.stringContaining('not JSON') })
    expect(parseMerchantReport('{}', 'r.json')).toEqual({ error: expect.stringContaining('generatedAt') })
    expect(
      parseMerchantReport(JSON.stringify({ generatedAt: 'x', lane: 'hermes', trialsPerTask: 3, checkouts: [{ id: 'x' }] }), 'r.json'),
    ).toEqual({ error: expect.stringContaining('malformed') })
  })
})
