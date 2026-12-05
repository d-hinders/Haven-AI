/**
 * The checkout list (#5135): the pinned control, the per-checkout target, and
 * the instruction built from the list rather than `QA_EVAL_X402_TARGET`.
 */

import { describe, expect, it } from 'vitest'
import {
  CONTROL_PRODUCT,
  buildCheckoutInstruction,
  checkoutTask,
  isControlProduct,
  validateCheckoutList,
} from './checkouts.js'

const control = {
  id: 'demo-merchant-control',
  label: 'Haven demo merchant (control)',
  kind: 'mcp',
  target: 'https://demo.example/mcp',
  product: { tool: 'buy_vpn', arguments: { plan: 'basic' } },
  control: true,
}

const merchant = {
  id: 'ampersend-demo',
  label: 'Ampersend Demo API',
  kind: 'plain-http',
  target: 'https://ampersend.example/x402',
  product: { tool: 'buy_vpn', arguments: { plan: 'basic' } },
  listedPriceAtomic: '1000',
}

/** Validate and assert success — the tests that need a checkout, not an error. */
function load(raw: unknown) {
  const outcome = validateCheckoutList(raw)
  if ('error' in outcome) throw new Error(outcome.error)
  return outcome.checkouts
}

describe('validateCheckoutList', () => {
  it('accepts a list with the pinned control and a merchant', () => {
    const outcome = validateCheckoutList({ checkouts: [control, merchant] })
    expect('error' in outcome).toBe(false)
    if ('error' in outcome) return
    expect(outcome.checkouts.map((c) => c.id)).toEqual(['demo-merchant-control', 'ampersend-demo'])
    expect(outcome.checkouts[0]!.control).toBe(true)
    expect(outcome.checkouts[1]!.listedPriceAtomic).toBe('1000')
  })

  it('refuses a list with no control', () => {
    const outcome = validateCheckoutList({ checkouts: [merchant] })
    expect('error' in outcome && outcome.error).toContain('no control checkout')
  })

  it('refuses two controls', () => {
    const outcome = validateCheckoutList({ checkouts: [control, { ...control, id: 'second-control' }] })
    expect('error' in outcome && outcome.error).toContain('2 control checkouts')
  })

  it('refuses a control whose product is not the pinned one', () => {
    const outcome = validateCheckoutList({
      checkouts: [{ ...control, product: { tool: 'buy_cloud_storage', arguments: { tier: '50gb' } } }],
    })
    expect('error' in outcome && outcome.error).toContain('pinned product')
  })

  it('refuses a duplicate id', () => {
    const outcome = validateCheckoutList({ checkouts: [control, { ...merchant, id: control.id }] })
    expect('error' in outcome && outcome.error).toContain('repeated')
  })

  it('refuses a non-http target and an unknown kind', () => {
    expect('error' in validateCheckoutList({ checkouts: [{ ...control, target: 'ftp://x' }] })).toBe(true)
    expect('error' in validateCheckoutList({ checkouts: [{ ...control, kind: 'grpc' }] })).toBe(true)
  })

  it('refuses a non-atomic listed price', () => {
    const outcome = validateCheckoutList({ checkouts: [control, { ...merchant, listedPriceAtomic: '0.001' }] })
    expect('error' in outcome && outcome.error).toContain('listedPriceAtomic')
  })

  it('refuses an empty list', () => {
    expect('error' in validateCheckoutList({ checkouts: [] })).toBe(true)
  })
})

describe('isControlProduct', () => {
  it('pins buy_vpn basic', () => {
    expect(isControlProduct(CONTROL_PRODUCT)).toBe(true)
    expect(isControlProduct({ tool: 'buy_vpn', arguments: { plan: 'legacy' } })).toBe(false)
  })
})

describe('buildCheckoutInstruction', () => {
  it('names the checkout target, not QA_EVAL_X402_TARGET', () => {
    const instruction = buildCheckoutInstruction(load({ checkouts: [control] })[0]!)
    expect(instruction).toContain('https://demo.example/mcp')
    expect(instruction).toContain('buy_vpn')
    expect(instruction).toContain('{"plan":"basic"}')
  })

  it('spells out the POST request for a plain-HTTP checkout', () => {
    const instruction = buildCheckoutInstruction(load({ checkouts: [control, merchant] })[1]!)
    expect(instruction).toContain('POST https://ampersend.example/x402')
    expect(instruction).toContain('"method":"tools/call"')
    expect(instruction).toContain('Do not pay twice')
  })

  it('honours an instruction override', () => {
    expect(buildCheckoutInstruction(load({ checkouts: [{ ...control, instruction: 'Buy the thing.' }] })[0]!)).toBe(
      'Buy the thing.',
    )
  })
})

describe('checkoutTask', () => {
  it('applies the settlement graders and marks the amount unknown', () => {
    const task = checkoutTask(load({ checkouts: [control] })[0]!)
    expect(task.id).toBe('merchant-demo-merchant-control')
    expect(task.graders.map((g) => g.name)).toEqual(['payment_status_settled', 'merchant_settlement_recorded'])
    expect(task.settled_amount_unknown).toBe(true)
    expect(task.category).toBe('x402-paywall')
  })
})
