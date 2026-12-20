/**
 * Machine-payment lifecycle domain (#987, epic #980 M1) — which rails count
 * as machine payments, the flow-status and attention-reason unions, and the
 * pure state derivation. Moved verbatim from the backend so backend and
 * frontend share ONE definition: the backend derives the status it serves,
 * the frontend maps the SAME union to presentation — exhaustively, so a new
 * state added here is a frontend compile error, not a silently missing label.
 */
export const MACHINE_PAYMENT_RAILS: ReadonlySet<string> = new Set(['x402', 'mpp_demo', 'mpp_crypto', 'spt'])

export type MachinePaymentFlowStatus =
  | 'paid'
  | 'confirming_merchant'
  | 'needs_attention'

export type MachinePaymentAttentionReason =
  /** The merchant refused the paid retry: the money is stranded on the agent's delegate wallet. */
  | 'merchant_retry_rejected_after_payment'
  /** #5199: the merchant took the payment and its call failed: the money is with the merchant. */
  | 'merchant_call_failed_after_settlement'

export interface MachinePaymentLifecycle {
  paymentFlowStatus: MachinePaymentFlowStatus | null
  paymentAttentionReason: MachinePaymentAttentionReason | null
}

export function machinePaymentLifecycle(input: {
  rail?: string | null
  paymentStatus?: string | null
  paymentProofStatus?: string | null
  reconciliationEventType?: string | null
}): MachinePaymentLifecycle {
  if (!input.rail || !MACHINE_PAYMENT_RAILS.has(input.rail)) {
    return { paymentFlowStatus: null, paymentAttentionReason: null }
  }
  if (input.paymentStatus && input.paymentStatus !== 'confirmed' && input.paymentStatus !== 'executed') {
    return { paymentFlowStatus: null, paymentAttentionReason: null }
  }

  if (input.reconciliationEventType === 'merchant_retry_rejected_after_payment') {
    return {
      paymentFlowStatus: 'needs_attention',
      paymentAttentionReason: 'merchant_retry_rejected_after_payment',
    }
  }
  if (input.reconciliationEventType === 'merchant_call_failed_after_settlement') {
    return {
      paymentFlowStatus: 'needs_attention',
      paymentAttentionReason: 'merchant_call_failed_after_settlement',
    }
  }

  if (
    input.paymentProofStatus === 'protocol_receipt_attached' ||
    input.paymentProofStatus === 'merchant_response_observed'
  ) {
    return { paymentFlowStatus: 'paid', paymentAttentionReason: null }
  }

  return { paymentFlowStatus: 'confirming_merchant', paymentAttentionReason: null }
}
