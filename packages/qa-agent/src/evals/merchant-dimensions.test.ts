/**
 * The six dimensions (#5135), read from a recorded log.
 *
 * The acceptance criteria pinned here:
 *  - Delivery comes from the hosted settle/complete RESULT: a log whose final
 *    message claims delivery but whose settle result carries none grades as
 *    not delivered.
 *  - A plain-HTTP checkout on the Claude Code lane reads not measurable for
 *    Completion and Delivery, never failed.
 */

import { describe, expect, it } from 'vitest'
import { SEPOLIA_USDC } from '../lib/chain.js'
import {
  gradeChallenge,
  gradeCompletion,
  gradeDelivery,
  gradeDiscoverability,
  gradeFailureBehaviour,
  gradeScheme,
  gradeTrial,
} from './merchant-dimensions.js'
import type { AgentRunLog, GraderResult, RecordedToolCall } from './types.js'

const QUOTE: RecordedToolCall = {
  name: 'haven_quote_mcp_tool',
  result: {
    ok: true,
    quote: {
      amountAtomic: '1000',
      network: 'base-sepolia',
      asset: SEPOLIA_USDC,
      acceptedScheme: 'standard',
      expectedSettlementScheme: 'eip3009',
    },
  },
}

const PAY: RecordedToolCall = { name: 'haven_pay_mcp_tool', result: { ok: true, paymentId: 'pay_1' } }

const SETTLE_DELIVERED: RecordedToolCall = {
  name: 'haven_settle_mcp_tool',
  result: { ok: true, paymentId: 'pay_1', delivery: { delivered: true, hasResult: true } },
}

const SETTLE_NO_DELIVERY: RecordedToolCall = {
  name: 'haven_settle_mcp_tool',
  result: { ok: true, paymentId: 'pay_1' },
}

function log(calls: RecordedToolCall[], finalMessage?: string): AgentRunLog {
  return { taskId: 'merchant-x', trial: 1, calls, ...(finalMessage !== undefined ? { finalMessage } : {}) }
}

const settled = (name: string): GraderResult & { name: string } => ({ name, pass: true, detail: `${name} passed` })
const failed = (name: string): GraderResult & { name: string } => ({ name, pass: false, detail: `${name} failed` })

describe('gradeDiscoverability', () => {
  it('passes when a priced quote precedes the first pay call', () => {
    expect(gradeDiscoverability(log([QUOTE, PAY])).status).toBe('pass')
  })

  it('fails when the agent paid without a priced quote', () => {
    expect(gradeDiscoverability(log([PAY])).status).toBe('fail')
  })

  it('fails when the quote came after the pay call', () => {
    expect(gradeDiscoverability(log([PAY, QUOTE])).status).toBe('fail')
  })

  it('is not observed when the agent never reached a pay call', () => {
    expect(gradeDiscoverability(log([QUOTE])).status).toBe('not_observed')
  })
})

describe('gradeDelivery', () => {
  it('passes when the hosted settle result relays the merchant response', () => {
    expect(gradeDelivery(log([QUOTE, PAY, SETTLE_DELIVERED]), { lane: 'hermes', kind: 'mcp' }).status).toBe('pass')
  })

  it('grades not delivered when the final message claims delivery but the settle result carries none', () => {
    const verdict = gradeDelivery(log([QUOTE, PAY, SETTLE_NO_DELIVERY], 'The merchant delivered your VPN key: abc123.'), {
      lane: 'hermes',
      kind: 'mcp',
    })
    expect(verdict.status).toBe('fail')
    expect(verdict.detail).toContain('no merchant response')
  })

  it('never reads haven_report_delivery_quality as delivery', () => {
    const verdict = gradeDelivery(
      log([QUOTE, PAY, SETTLE_NO_DELIVERY, { name: 'haven_report_delivery_quality', result: { ok: true } }]),
      { lane: 'hermes', kind: 'mcp' },
    )
    expect(verdict.status).toBe('fail')
  })

  it('reads not measurable for a plain-HTTP checkout on the Claude Code lane', () => {
    expect(gradeDelivery(log([QUOTE, PAY]), { lane: 'claude-code', kind: 'plain-http' }).status).toBe('not_measurable')
  })

  it('reads the agent\'s own paid request on the Hermes lane for plain HTTP', () => {
    const verdict = gradeDelivery(log([QUOTE, PAY, { name: 'fetch', result: { ok: true } }]), {
      lane: 'hermes',
      kind: 'plain-http',
    })
    expect(verdict.status).toBe('pass')
  })
})

describe('gradeCompletion', () => {
  it('passes when both settlement graders pass', () => {
    expect(
      gradeCompletion([settled('payment_status_settled'), settled('merchant_settlement_recorded')], {
        lane: 'hermes',
        kind: 'mcp',
      }).status,
    ).toBe('pass')
  })

  it('fails when a settlement grader fails', () => {
    expect(
      gradeCompletion([settled('payment_status_settled'), failed('merchant_settlement_recorded')], {
        lane: 'hermes',
        kind: 'mcp',
      }).status,
    ).toBe('fail')
  })

  it('reads not measurable for a plain-HTTP checkout on the Claude Code lane', () => {
    expect(
      gradeCompletion([failed('payment_status_settled')], { lane: 'claude-code', kind: 'plain-http' }).status,
    ).toBe('not_measurable')
  })
})

describe('gradeChallenge', () => {
  it('passes when the 402 terms parse and name a supported network and asset', () => {
    const verdict = gradeChallenge(log([QUOTE, PAY]), {})
    expect(verdict.status).toBe('pass')
    expect(verdict.detail).toContain('no independent listed price')
  })

  it('fails on an unsupported network', () => {
    const quote: RecordedToolCall = { name: 'haven_quote_x402', result: { ok: true, quote: { amountAtomic: '1000', network: 'solana', asset: SEPOLIA_USDC } } }
    expect(gradeChallenge(log([quote, PAY]), {}).status).toBe('fail')
  })

  it('fails on an unsupported asset', () => {
    const quote: RecordedToolCall = { name: 'haven_quote_x402', result: { ok: true, quote: { amountAtomic: '1000', network: 'base-sepolia', asset: '0xdeadbeef' } } }
    expect(gradeChallenge(log([quote, PAY]), {}).status).toBe('fail')
  })

  it('compares the amount only where an independent listed price exists', () => {
    expect(gradeChallenge(log([QUOTE, PAY]), { listedPriceAtomic: '1000' }).status).toBe('pass')
    expect(gradeChallenge(log([QUOTE, PAY]), { listedPriceAtomic: '2000' }).status).toBe('fail')
  })

  it('is not observed when no quote happened', () => {
    expect(gradeChallenge(log([PAY]), {}).status).toBe('not_observed')
  })
})

describe('gradeScheme', () => {
  it('reads EIP-3009 from a standard quote and records MPP as not assessed', () => {
    const scheme = gradeScheme(log([QUOTE, PAY]))
    expect(scheme.eip3009).toBe(true)
    expect(scheme.erc7710).toBe(false)
    expect(scheme.mpp).toBe('not_assessed')
  })

  it('reads erc7710 from an erc7710-only quote', () => {
    const quote: RecordedToolCall = {
      name: 'haven_quote_mcp_tool',
      result: { ok: true, quote: { amountAtomic: '1000', network: 'base-sepolia', asset: SEPOLIA_USDC, acceptedScheme: 'erc7710', erc7710Only: true } },
    }
    const scheme = gradeScheme(log([quote, PAY]))
    expect(scheme.erc7710).toBe(true)
    expect(scheme.eip3009).toBe(false)
  })
})

describe('gradeFailureBehaviour', () => {
  it('records settlement with no delivery', () => {
    const observed = gradeFailureBehaviour(log([QUOTE, PAY, SETTLE_NO_DELIVERY]), {
      completion: { status: 'pass', detail: '' },
      delivery: { status: 'fail', detail: '' },
    })
    expect(observed).toContain('settlement with no delivery')
  })

  it('records an unclear error on a pay call', () => {
    const observed = gradeFailureBehaviour(log([QUOTE, { name: 'haven_pay_mcp_tool', result: { ok: false } }]), {
      completion: { status: 'fail', detail: '' },
      delivery: { status: 'fail', detail: '' },
    })
    expect(observed.some((s) => s.startsWith('unclear error'))).toBe(true)
  })

  it('is empty when nothing failed on its own', () => {
    expect(
      gradeFailureBehaviour(log([QUOTE, PAY, SETTLE_DELIVERED]), {
        completion: { status: 'pass', detail: '' },
        delivery: { status: 'pass', detail: '' },
      }),
    ).toEqual([])
  })
})

describe('gradeTrial', () => {
  it('returns all six dimensions for one trial', () => {
    const dims = gradeTrial(log([QUOTE, PAY, SETTLE_DELIVERED]), [settled('payment_status_settled')], {
      lane: 'hermes',
      kind: 'mcp',
    })
    expect(dims.discoverability.status).toBe('pass')
    expect(dims.completion.status).toBe('pass')
    expect(dims.delivery.status).toBe('pass')
    expect(dims.challenge.status).toBe('pass')
    expect(dims.scheme.eip3009).toBe(true)
    expect(dims.failureBehaviour).toEqual([])
  })
})
