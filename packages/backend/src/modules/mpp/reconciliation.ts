/**
 * `POST /reconciliation-events` orchestration (#997). Records a merchant-
 * retry rejection AFTER a payment already settled — a signal that the
 * merchant accepted funding but never delivered the resource — so it shows
 * up as `needs_attention` (`lib/machine-payment-lifecycle.ts`) instead of
 * silently reading as a normal success. Extracted verbatim from
 * `routes/machine-payments.ts`; the route keeps request-shape validation
 * (`paymentId`/`rail`/`eventType`/`txHash`/`reason`/`details` presence and
 * type checks).
 */
import {
  findMerchantSettlementFacts,
  findReconciliationEvent,
  hasMerchantResponseEvidence,
  findReconciliationIntent,
  upsertReconciliationEvent,
  type ReconciliationPaymentRow,
} from '../../infra/repositories/machine-payments.js'
import type { MppHandlerResult } from './types.js'
/**
 * The event types an agent may report.
 *
 * - `merchant_retry_rejected_after_payment`: the merchant refused the paid
 *   retry, so the funding leg's money is stranded on the agent's delegate
 *   wallet and a sweep recovers it.
 * - `merchant_call_failed_after_settlement` (#5199): the merchant took the
 *   payment and then failed to deliver the call it paid for. The money is with
 *   the merchant, not on the delegate, so nothing here is swept: this type is
 *   deliberately absent from every stranded-funds read (`has_stranded_funds`,
 *   `funded_but_unsettled`) and is not closed by a sweep or by a settlement
 *   proof. Both types show as `needs_attention`.
 */
export const MERCHANT_CALL_FAILED_AFTER_SETTLEMENT = 'merchant_call_failed_after_settlement'
export const RECONCILIATION_EVENT_TYPES = new Set([
  'merchant_retry_rejected_after_payment',
  MERCHANT_CALL_FAILED_AFTER_SETTLEMENT,
])

export async function handleReconciliationEvent(
  agentId: string,
  paymentId: string,
  rail: string,
  eventType: string,
  txHash: string | undefined,
  reason: string | undefined,
  details: Record<string, unknown> | undefined,
): Promise<MppHandlerResult> {
  // #2055: the approval_requests fallback is gone with the table — a payment
  // id either resolves as an intent or is unknown.
  const payment: ReconciliationPaymentRow | null = await findReconciliationIntent(
    paymentId,
    agentId,
  )
  if (!payment) {
    return { statusCode: 404, body: { error: 'Payment not found' } }
  }

  if (payment.status !== 'confirmed' || !payment.tx_hash) {
    return {
      statusCode: 409,
      body: {
        error: 'Reconciliation events require a confirmed payment',
        status: payment.status,
      },
    }
  }

  if (txHash && payment.tx_hash.toLowerCase() !== txHash.toLowerCase()) {
    return { statusCode: 409, body: { error: 'txHash does not match payment intent' } }
  }

  const paymentRail = payment.payment_rail ?? payment.source
  if (paymentRail !== rail) {
    return { statusCode: 409, body: { error: 'rail does not match payment intent' } }
  }

  // ── #2292: an acceptance is TERMINAL for this payment ────────────────────
  //
  // Precedence between contradictory merchant reports, decided once and here
  // rather than left to fall out of the upsert's guard. Before this, the
  // observable rule was incoherent: `reject → accept` resolved (the accept
  // resolves the open event), `accept → reject` opened a stranded flag on a
  // DELIVERED payment (nothing existed to resolve, so the INSERT simply
  // won), and `reject → accept → reject` stayed resolved (the guard refuses
  // to re-open). Three sequences, three different answers, none of them
  // chosen.
  //
  // The chosen rule is that a recorded merchant RESPONSE outranks a later
  // claim of rejection, in every order. Delivery is the stronger fact: an
  // x402 merchant answers a re-request of a settled purchase idempotently
  // (#1519), so a second retry that 402s after a first that delivered says
  // something about the retry, not about whether the user got what they paid
  // for. Raising `funded_but_unsettled` there would point the owner at a
  // sweep for funds that are not stranded.
  //
  // Not scoped to the new reporting tool: `POST /reconciliation-events` is
  // one route with one meaning, and a rule that held only for the client
  // that happened to call it would be the divergence this is removing. The
  // SDK's own `recordRetryRejected` swallows failures, so nothing on that
  // path changes behaviour — it simply stops writing a flag that contradicts
  // the evidence row it wrote a moment earlier.
  // #5199: the type describes a merchant's answer to a paid x402 request, so
  // it is refused on any other rail.
  if (eventType === MERCHANT_CALL_FAILED_AFTER_SETTLEMENT && rail !== 'x402') {
    return {
      statusCode: 409,
      body: {
        error: 'merchant_call_failed_after_settlement is recorded for x402 payments only',
        payment_id: payment.id,
        event_type: eventType,
      },
    }
  }

  // #5199: the event says the merchant took the payment, and the owner's views
  // then say the money is with the merchant. The report is the agent's account
  // of the merchant's own answer, which is untrusted, so it is recorded only
  // when Haven itself knows the merchant was paid: on erc7710 a confirmed
  // payment IS the merchant's settlement; on eip3009 the delegate-to-merchant
  // transfer must have been verified on-chain and recorded. A payment with no
  // recorded scheme fails closed. The client reports the merchant's settlement
  // hash first (`POST /machine-payments/evidence` with that hash, which verifies
  // it and leaves the proof status alone), then this event.
  if (eventType === MERCHANT_CALL_FAILED_AFTER_SETTLEMENT) {
    const facts = await findMerchantSettlementFacts(payment.id, agentId)
    const settled =
      facts?.settlement_scheme === 'erc7710' ||
      (facts?.settlement_scheme === 'eip3009' && typeof facts.verified_merchant_settlement_tx_hash === 'string')
    if (!settled) {
      return {
        statusCode: 409,
        body: {
          error:
            'merchant_call_failed_after_settlement is recorded only for a payment whose merchant settlement ' +
            'Haven has verified. Report the merchant\'s settlement transaction hash first, then this event.',
          error_code: 'merchant_settlement_not_verified',
          payment_id: payment.id,
          event_type: eventType,
        },
      }
    }
  }

  // #5199: the same holds for `merchant_call_failed_after_settlement`. A
  // recorded merchant response says the call was delivered; "the call failed"
  // reported after it contradicts that record and is refused the same way.
  if (
    (eventType === 'merchant_retry_rejected_after_payment' ||
      eventType === MERCHANT_CALL_FAILED_AFTER_SETTLEMENT) &&
    (await hasMerchantResponseEvidence(payment.id, agentId))
  ) {
    return {
      statusCode: 409,
      body: {
        error:
          'A merchant response is already recorded for this payment, so a rejection or a failed call is not ' +
          'recorded over it. If the resource was genuinely not delivered, review the payment in ' +
          'Haven rather than reporting again.',
        payment_id: payment.id,
        event_type: eventType,
      },
    }
  }

  // #2085: a NEW reconciliation event is always anchored to a payment intent.
  // The repository still accepts `approvalRequestId` and the column still
  // exists — migration 070 dropped the `approval_requests` TABLE with CASCADE
  // and deliberately left historical evidence and reconciliation rows holding
  // their `approval_request_id` values, so the READ side stays. Only the write
  // branch is gone, because it could not be taken.
  let event = await upsertReconciliationEvent({
    agentId,
    userId: payment.user_id,
    paymentIntentId: payment.id,
    approvalRequestId: null,
    rail,
    eventType,
    txHash: payment.tx_hash.toLowerCase(),
    resourceUrl: payment.payment_resource_url ?? payment.x402_resource_url,
    merchantAddress: payment.merchant_address ?? payment.x402_merchant_address,
    machineChallengeId: payment.machine_challenge_id,
    machineIdempotencyKey: payment.machine_idempotency_key ?? payment.x402_idempotency_key,
    reason: reason ?? null,
    details: details ? JSON.stringify(details) : null,
  })
  if (!event) {
    event = await findReconciliationEvent(payment.id, agentId, eventType)
  }
  if (!event) throw new Error('reconciliation_event_conflict_not_found')

  return {
    statusCode: 202,
    body: {
      event_id: event.id,
      status: event.status,
      payment_id: payment.id,
      rail,
      event_type: eventType,
      created_at: event.created_at,
    },
  }
}
