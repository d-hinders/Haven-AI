/**
 * #5198 — a merchant kit proxy's pre-payment check refusal (#5184), as a Haven
 * buyer reads it.
 *
 * The input is the proxy's own output: `packages/paywall-proxy/src/__fixtures__/
 * sell-check-refusals.json`, which the proxy's `sell-check.test.ts` holds equal
 * to what the proxy really answers. If the proxy renames the error or a code,
 * that test fails there and these fail here.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  merchantCheckRefusalBeforePayment,
  merchantCheckRefusalFor,
  merchantCheckRefusalMeaning,
  type MerchantCheckRefusalCode,
} from './merchant-completion.js'
import { AgentPaymentFailureCode, AgentPaymentFailureCodeDescriptions, AGENT_PAYMENT_FAILURE_CODE_VALUES } from './types.js'

type Answer = { status: number; body: Record<string, unknown> }
const fixture = JSON.parse(
  readFileSync(new URL('../../paywall-proxy/src/__fixtures__/sell-check-refusals.json', import.meta.url), 'utf8'),
) as Record<MerchantCheckRefusalCode | 'rate_limited', Answer>

const CODES: MerchantCheckRefusalCode[] = ['not_found', 'not_allowed', 'unavailable']

describe('merchantCheckRefusalFor (#5198)', () => {
  it('returns the merchant code for each refusal the proxy answers, from the parsed body and from the raw text', () => {
    for (const code of CODES) {
      const { status, body } = fixture[code]
      expect(merchantCheckRefusalFor(status, body), code).toBe(code)
      expect(merchantCheckRefusalFor(status, JSON.stringify(body)), code).toBe(code)
    }
  })

  it('does not report a rate-limited check as a check refusal', () => {
    const { status, body } = fixture.rate_limited
    expect(merchantCheckRefusalFor(status, body)).toBeNull()
    // Nor the same body under the refusal's status, nor a refusal body under the rate limit's.
    expect(merchantCheckRefusalFor(400, body)).toBeNull()
    expect(merchantCheckRefusalFor(429, fixture.not_found.body)).toBeNull()
  })

  it('returns null for every other status, error and code', () => {
    const body = fixture.not_found.body
    // A settled payment's re-forward refusal is a 200 under the paid wrapper: not a rejected purchase.
    for (const status of [200, 401, 402, 403, 404, 409, 422, 500, 503]) {
      expect(merchantCheckRefusalFor(status, body), String(status)).toBeNull()
    }
    expect(merchantCheckRefusalFor(400, { ...body, error: 'invalid_request' })).toBeNull()
    expect(merchantCheckRefusalFor(400, { ...body, error: 'SELL_CHECK_REFUSED' })).toBeNull()
    // A code outside the closed set is not guessed at.
    expect(merchantCheckRefusalFor(400, { ...body, code: 'banned' })).toBeNull()
    expect(merchantCheckRefusalFor(400, { ...body, code: 'Not_Found' })).toBeNull()
    expect(merchantCheckRefusalFor(400, { ...body, code: 42 })).toBeNull()
    expect(merchantCheckRefusalFor(400, { error: 'sell_check_refused' })).toBeNull()
    // The code is read from `code` only, never from other text.
    expect(merchantCheckRefusalFor(400, { error: 'sell_check_refused', message: 'not_found' })).toBeNull()
  })

  it('never throws on a body that is not a JSON object', () => {
    for (const body of [undefined, null, '', 'not json', '{"error":', '[]', '"sell_check_refused"', 42, true, []]) {
      expect(merchantCheckRefusalFor(400, body), String(body)).toBeNull()
    }
  })
})

describe('what the agent is told before any payment (#5198)', () => {
  it('builds the message from the code alone: nothing else from the merchant body can reach it', () => {
    for (const code of CODES) {
      const answer = merchantCheckRefusalBeforePayment(code)
      expect(answer.message).toContain(`code: ${code}`)
      expect(answer.message).toContain(merchantCheckRefusalMeaning(code))
      expect(answer.message).toContain('This call created no payment and funded nothing, so it left nothing to recover.')
      // The merchant's own sentence is never repeated.
      expect(answer.message).not.toContain(String(fixture[code].body.message))
    }
  })

  it('pins the two sentences and the two reasons word for word (both runtimes answer with these)', () => {
    expect(merchantCheckRefusalBeforePayment('not_found')).toEqual({
      message:
        'The merchant refused this request before asking for payment (code: not_found): ' +
        'the target of this request does not exist at the merchant. ' +
        'This call created no payment and funded nothing, so it left nothing to recover. ' +
        'This is final for this target: do not retry the same request. Tell the user which code the merchant gave.',
      nextToolOmittedReason:
        "the merchant's own check refused this target; this call created nothing, and the same request would be refused again",
      retryLater: false,
    })
    expect(merchantCheckRefusalBeforePayment('unavailable')).toEqual({
      message:
        'The merchant refused this request before asking for payment (code: unavailable): ' +
        "the merchant's own check did not answer. " +
        'This call created no payment and funded nothing, so it left nothing to recover. ' +
        'Try again later; tell the user if it keeps happening.',
      nextToolOmittedReason: "the merchant's own check did not answer; this call created nothing, so re-quote later",
      retryLater: true,
    })
    expect(merchantCheckRefusalMeaning('not_allowed')).toBe('the target of this request may not buy this product')
  })

  it('presents unavailable as try again later, and not_found and not_allowed as final for this target', () => {
    expect(merchantCheckRefusalBeforePayment('unavailable')).toMatchObject({ retryLater: true })
    expect(merchantCheckRefusalBeforePayment('unavailable').message).toContain('Try again later')
    for (const code of ['not_found', 'not_allowed'] as const) {
      const answer = merchantCheckRefusalBeforePayment(code)
      expect(answer.retryLater).toBe(false)
      expect(answer.message).toContain('final for this target')
      expect(answer.message).not.toContain('Try again later')
    }
  })
})

describe('the published failure code (#5198)', () => {
  it('MERCHANT_CHECK_REFUSED is a value of the enum and has a description', () => {
    expect(AgentPaymentFailureCode.MerchantCheckRefused).toBe('MERCHANT_CHECK_REFUSED')
    expect(AGENT_PAYMENT_FAILURE_CODE_VALUES).toContain('MERCHANT_CHECK_REFUSED')
    const description = AgentPaymentFailureCodeDescriptions[AgentPaymentFailureCode.MerchantCheckRefused]
    for (const code of CODES) expect(description).toContain(code)
    expect(description).toContain('created no payment and funded nothing')
  })
})
