/**
 * One sentence for one reconciliation event (#5199): an open
 * `merchant_call_failed_after_settlement` event, i.e. a payment the merchant
 * took and whose call then failed, so nothing was delivered.
 *
 * It has its own module, beside `stranded-funds-copy.ts` and not inside it,
 * because the two events say opposite things about the money. A stranded
 * payment's money is in the agent's wallet and the owner can recover it. This
 * payment's money is with the merchant: there is nothing in the agent's wallet
 * to recover, and the sentence must not send the owner looking for it.
 *
 * What the sentence does not claim: that a refund is owed or will arrive.
 * Haven cannot know what the merchant will do; it says where the money is and
 * who to ask.
 */
export const MERCHANT_CALL_FAILED_REASON = 'merchant_call_failed_after_settlement'

/** What happened, where the money is, and who to ask. */
export function merchantCallFailedCause(): string {
  return 'This payment reached the merchant, but the merchant’s call failed and nothing was delivered. The money is with the merchant, so ask them for the call or a refund.'
}
