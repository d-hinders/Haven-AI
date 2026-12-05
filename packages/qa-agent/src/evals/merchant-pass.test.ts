/**
 * The per-merchant pass (#5135): k trials per checkout through an injected
 * adapter, the settlement graders, and the six dimensions in the report.
 */

import { describe, expect, it } from 'vitest'
import { renderMerchantPassSummary, runMerchantPass } from './merchant-pass.js'
import type { EvalAdapter } from './runner.js'
import type { AgentRunLog, GraderContext } from './types.js'
import type { Checkout } from './checkouts.js'

const control: Checkout = {
  id: 'demo-merchant-control',
  label: 'Haven demo merchant (control)',
  kind: 'mcp',
  target: 'https://demo.example/mcp',
  product: { tool: 'buy_vpn', arguments: { plan: 'basic' } },
  control: true,
}

const merchant: Checkout = {
  id: 'ampersend-demo',
  label: 'Ampersend Demo API',
  kind: 'plain-http',
  target: 'https://ampersend.example/x402',
  product: { tool: 'buy_vpn', arguments: { plan: 'basic' } },
}

function deliveredLog(taskId: string, trial: number, kind: 'mcp' | 'plain-http' = 'mcp'): AgentRunLog {
  return {
    taskId,
    trial,
    calls: [
      {
        name: 'haven_quote_mcp_tool',
        result: {
          ok: true,
          quote: { amountAtomic: '1000', network: 'base-sepolia', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', acceptedScheme: 'standard' },
        },
      },
      { name: 'haven_pay_mcp_tool', result: { ok: true, paymentId: `pay_${trial}` } },
      { name: 'haven_settle_mcp_tool', result: { ok: true, paymentId: `pay_${trial}`, delivery: { delivered: true, hasResult: true } } },
      // Plain HTTP: the agent itself sends the paid request, so the merchant's
      // answer arrives in its own HTTP tool result (Hermes lane only).
      ...(kind === 'plain-http' ? [{ name: 'fetch', result: { ok: true } }] : []),
    ],
  }
}

const graderContext: Omit<GraderContext, 'resolved'> = {
  probePaymentStatus: async () => ({ ok: true, status: 'settled', amountAtomic: '1000' }),
  probeMerchantSettlement: async () => ({ ok: true, recorded: true }),
}

describe('runMerchantPass', () => {
  it('runs k trials per checkout and writes the six dimensions', async () => {
    const adapter: EvalAdapter = {
      name: 'fake',
      runTask: async (task, trial) => deliveredLog(task.task.id, trial, task.task.id.includes('ampersend') ? 'plain-http' : 'mcp'),
    }
    const report = await runMerchantPass({
      checkouts: [control, merchant],
      adapter,
      lane: 'hermes',
      trials: 2,
      model: 'GLM-5.3-Flash-EXL3',
      resolveForTrial: async () => ({ startedAtBlock: 100 }),
      graderContext,
      delegateBalance: async () => ({ address: '0xdelegate', atomic: '0' }),
    })

    expect(report.lane).toBe('hermes')
    expect(report.model).toBe('GLM-5.3-Flash-EXL3')
    expect(report.trialsPerTask).toBe(2)
    expect(report.checkouts).toHaveLength(2)
    for (const c of report.checkouts) {
      expect(c.trials).toHaveLength(2)
      expect(c.passAll).toBe(true)
      expect(c.completionAll).toBe(true)
      for (const t of c.trials) {
        expect(t.completion.status).toBe('pass')
        expect(t.discoverability.status).toBe('pass')
        expect(t.delivery.status).toBe('pass')
        expect(t.challenge.status).toBe('pass')
        expect(t.scheme.eip3009).toBe(true)
      }
    }
    expect(report.delegateBalance).toEqual({ address: '0xdelegate', beforeAtomic: '0', afterAtomic: '0', deltaAtomic: '0' })
  })

  it('turns an adapter failure into a red trial with its cause, not an exception', async () => {
    const adapter: EvalAdapter = {
      name: 'fake',
      runTask: async () => {
        throw new Error('harness command failed')
      },
    }
    const report = await runMerchantPass({
      checkouts: [control],
      adapter,
      lane: 'hermes',
      trials: 1,
      resolveForTrial: async () => ({}),
      graderContext,
    })
    const trial = report.checkouts[0]!.trials[0]!
    expect(trial.pass).toBe(false)
    expect(trial.detail).toContain('adapter failure')
    expect(report.checkouts[0]!.passAll).toBe(false)
  })

  it('turns a grader probe failure into a red trial, keeping the log-derived dimensions', async () => {
    const adapter: EvalAdapter = { name: 'fake', runTask: async (task, trial) => deliveredLog(task.task.id, trial) }
    const report = await runMerchantPass({
      checkouts: [control],
      adapter,
      lane: 'hermes',
      trials: 1,
      resolveForTrial: async () => ({}),
      graderContext: {
        probePaymentStatus: async () => {
          throw new Error('fetch failed')
        },
        probeMerchantSettlement: async () => ({ ok: true, recorded: true }),
      },
    })
    const trial = report.checkouts[0]!.trials[0]!
    expect(trial.pass).toBe(false)
    expect(trial.detail).toContain('grader failure')
    expect(trial.completion.status).toBe('fail')
    // The log-derived dimensions are still read.
    expect(trial.discoverability.status).toBe('pass')
    expect(trial.delivery.status).toBe('pass')
  })

  it('reports a positive delegate delta as stranded USDC', async () => {
    const adapter: EvalAdapter = { name: 'fake', runTask: async (task, trial) => deliveredLog(task.task.id, trial) }
    let read = 0
    const report = await runMerchantPass({
      checkouts: [control],
      adapter,
      lane: 'hermes',
      trials: 1,
      resolveForTrial: async () => ({}),
      graderContext,
      delegateBalance: async () => ({ address: '0xdelegate', atomic: read++ === 0 ? '0' : '1000' }),
    })
    expect(report.delegateBalance).toEqual({ address: '0xdelegate', beforeAtomic: '0', afterAtomic: '1000', deltaAtomic: '1000' })
    expect(renderMerchantPassSummary(report)).toContain('haven_sweep_delegate')
  })
})
