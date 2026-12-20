/**
 * #5199: the sentence for a payment the merchant took and whose call failed.
 *
 * The words are RESTATED here rather than imported into the assertion, for the
 * reason `stranded-funds-copy.test.ts` gives: a test that reads the string it
 * is checking asserts nothing about it.
 */
import { describe, expect, it } from 'vitest'
import { MERCHANT_CALL_FAILED_REASON, merchantCallFailedCause } from '../merchant-call-failed-copy'
import { strandedFundsCause, strandedFundsCauseWithLocation } from '../stranded-funds-copy'

describe('merchant-call-failed copy (#5199)', () => {
  it('says what happened, where the money is, and who to ask', () => {
    expect(merchantCallFailedCause()).toBe(
      'This payment reached the merchant, but the merchant’s call failed and nothing was delivered. The money is with the merchant, so ask them for the call or a refund.',
    )
  })

  it('names the reason the backend sends', () => {
    expect(MERCHANT_CALL_FAILED_REASON).toBe('merchant_call_failed_after_settlement')
  })

  it('never borrows the stranded-funds words: this money is not in the agent’s wallet', () => {
    const sentence = merchantCallFailedCause()
    expect(sentence).not.toContain('agent’s wallet')
    expect(sentence).not.toContain('didn’t reach the merchant')
    expect(sentence).not.toBe(strandedFundsCause(1))
    expect(sentence).not.toBe(strandedFundsCauseWithLocation(1))
  })
})
