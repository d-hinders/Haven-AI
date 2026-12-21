/**
 * #5199: `merchant_call_failed_after_settlement`, the reconciliation event for
 * a payment the merchant took and whose call then failed.
 *
 * ## Why a real database
 *
 * Every claim here is about what a SQL join derives, or about which UPDATE
 * touches which row: properties of the SQL, which the testing strategy puts on
 * real Postgres. Zero mocks.
 *
 * ## What the tests encode
 *
 * The existing event type, `merchant_retry_rejected_after_payment`, means the
 * merchant refused the paid retry, so the money is stranded on the agent's
 * delegate wallet and a sweep recovers it. The new type means the opposite
 * about the money: it is with the merchant. So the new type
 *
 * - shows the payment as needing attention, in every read that shows the old
 *   type that way, and never doubles a row when a payment carries both;
 * - is absent from every stranded-funds read, and is closed neither by a sweep
 *   nor by a settlement proof;
 * - stops the agent-facing status from offering a fresh, re-signed payment,
 *   which would pay the merchant twice.
 */
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'

// #5241: the erc7710 completion seam, stubbed so a test can see whether the
// attach reached it. By default it is the real function (a no-op for every
// payment that is not a pending erc7710 one); a test may make it confirm.
const observeErc7710 = vi.hoisted(() => ({ override: null as null | ((...args: unknown[]) => Promise<unknown>), calls: 0 }))
vi.mock('../../x402/settlement-observed.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../x402/settlement-observed.js')>()
  return {
    ...actual,
    observeErc7710Settlement: async (...args: Parameters<typeof actual.observeErc7710Settlement>) => {
      observeErc7710.calls += 1
      return observeErc7710.override ? observeErc7710.override(...args) : actual.observeErc7710Settlement(...args)
    },
  }
})
// The evidence write captures book-time FX over the live network; this file
// asserts nothing about FX (same stub as delivery-reference.test.ts).
vi.mock('../../../infra/fiat-values.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../infra/fiat-values.js')>()),
  getBookTimeCapture: async () => null,
}))

import db from '../../../db.js'
import { describeDb, initDbHarness, resetDb } from '../../../infra/__tests__/helpers/db-harness.js'
import {
  countAgentPaymentsFiltered,
  listAgentPayments,
  listAgentPaymentsFiltered,
  listFeedPayments,
  type AgentPaymentActivityFilter,
} from '../../../infra/repositories/agent-activity.js'
import { findAgentForUserAllStatuses, listAgentsForUserAllStatuses } from '../../../infra/repositories/agents.js'
import { findFirstAgentPayment } from '../../../infra/repositories/dashboard.js'
import {
  findReconciliationEvent,
  resolveReconciliationForPayment,
  resolveStrandedEventsForAgent,
} from '../../../infra/repositories/machine-payments.js'
import { findIntentStatusRow } from '../../../infra/repositories/payment-intents.js'
import {
  findConfirmedX402PaymentIntents,
  findPaymentIntentAgentMatches,
} from '../../../infra/repositories/transaction-history.js'
import { type AgentContext } from '../../../middleware/agentAuth.js'
import { getAgentPaymentStatus, isFundedX402AwaitingMerchantLeg } from '../../payments/agent-payment-status.js'
import { handleReconciliationEvent, RECONCILIATION_EVENT_TYPES } from '../reconciliation.js'
import { attachEvidenceHandler } from '../evidence.js'

const CALL_FAILED = 'merchant_call_failed_after_settlement'
const REJECTED = 'merchant_retry_rejected_after_payment'
const ACCOUNT = '0x00000000000000000000000000000000000000f1'
const DELEGATE = '0x00000000000000000000000000000000000000d1'
const CHAIN_ID = 84532

let seq = 0

interface Seeded {
  agent: AgentContext
  userId: string
  accountId: string
  paymentId: string
  txHash: string
}

interface SeedOptions {
  /** The payment's rail and source; `x402` unless given. */
  rail?: string
  /** `machine_metadata.settlement_scheme`; `eip3009` unless given, `null` for none recorded. */
  scheme?: 'eip3009' | 'erc7710' | null
  /** A merchant settlement Haven verified on-chain and recorded on the payment. */
  verifiedSettlement?: boolean
  events?: string[]
  evidenceProofStatus?: 'payment_confirmed' | 'merchant_response_observed' | 'protocol_receipt_attached'
  confirmedMinutesAgo?: number
  /** #5241: an unconfirmed intent (`submitted`, no tx hash), as an erc7710 payment sits before its settlement is reported. */
  submitted?: boolean
}

/** A confirmed x402 EIP-3009 payment, with the open events and the evidence row asked for. */
async function seed(opts: SeedOptions = {}): Promise<Seeded> {
  const n = ++seq
  const user = await db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`,
    [`call-failed-${n}-${Date.now()}@test.example`],
  )
  const userId = user.rows[0].id
  const account = await db.query<{ id: string }>(
    `INSERT INTO smart_accounts (user_id, account_address, chain_id, execution_rail, account_type, name)
     VALUES ($1, $2, $3, 'delegation', 'delegator_hybrid', 'Main') RETURNING id`,
    [userId, ACCOUNT, CHAIN_ID],
  )
  // Linked to the account: the agent reads join the agent to its smart account.
  const agentRow = await db.query<{ id: string }>(
    `INSERT INTO agents (user_id, name, account_id) VALUES ($1, 'call failed agent', $2) RETURNING id`,
    [userId, account.rows[0].id],
  )
  const agentId = agentRow.rows[0].id
  const txHash = `0x${n.toString(16).padStart(64, 'a')}`
  const intent = await db.query<{ id: string }>(
    `INSERT INTO payment_intents
       (agent_id, user_id, account_address, chain_id, token_symbol, token_address, to_address,
        amount_raw, amount_human, delegate_address, allowance_nonce, sign_hash,
        status, tx_hash, confirmed_at, expires_at, source, payment_rail,
        x402_resource_url, x402_merchant_address, machine_metadata)
     VALUES ($1, $2, $3, $4, 'USDC',
             '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
             '0x00000000000000000000000000000000000000c1',
             '100000', '0.10', $5, 0, '0xsign', $10::TEXT, $6,
             CASE WHEN $10::TEXT = 'confirmed' THEN NOW() - ($7 || ' minutes')::interval END,
             NOW() + interval '10 minutes', $8, $8,
             'https://merchant.example/v1/items/1',
             '0x00000000000000000000000000000000000000c1', $9::jsonb)
     RETURNING id`,
    [
      agentId,
      userId,
      ACCOUNT,
      CHAIN_ID,
      DELEGATE,
      opts.submitted ? null : txHash,
      String(opts.confirmedMinutesAgo ?? 60),
      opts.rail ?? 'x402',
      JSON.stringify({
        ...(opts.scheme === null ? {} : { settlement_scheme: opts.scheme ?? 'eip3009' }),
        ...(opts.verifiedSettlement ? { merchant_settlement_tx_hash: `0x${'5e'.repeat(32)}` } : {}),
      }),
      opts.submitted ? 'submitted' : 'confirmed',
    ],
  )
  const paymentId = intent.rows[0].id
  if (opts.evidenceProofStatus) {
    await db.query(
      `INSERT INTO machine_payment_evidence
         (payment_intent_id, agent_id, user_id, rail, proof_status, tx_hash, chain_id,
          resource_url, payer_address, settlement_address, token_symbol, token_address,
          amount_raw, amount_human)
       VALUES ($1, $2, $3, 'x402', $4, $5, $6, 'https://merchant.example/v1/items/1',
               $7, $8, 'USDC', '0x036cbd53842c5426634e7929541ec2318f3dcf7e', '100000', '0.10')`,
      [paymentId, agentId, userId, opts.evidenceProofStatus, txHash, CHAIN_ID, ACCOUNT, DELEGATE],
    )
  }
  for (const eventType of opts.events ?? []) {
    await db.query(
      `INSERT INTO machine_payment_reconciliation_events
         (payment_intent_id, agent_id, user_id, rail, event_type, status, reason)
       VALUES ($1, $2, $3, $5, $4, 'open', 'seeded')`,
      [paymentId, agentId, userId, eventType, opts.rail ?? 'x402'],
    )
  }
  return {
    agent: {
      id: agentId,
      user_id: userId,
      name: 'call failed agent',
      delegate_address: DELEGATE,
      account_address: ACCOUNT,
      chain_id: CHAIN_ID,
      status: 'active',
    } as AgentContext,
    userId,
    accountId: account.rows[0].id,
    paymentId,
    txHash,
  }
}

const NEEDS_ATTENTION: AgentPaymentActivityFilter = {
  status: 'needs_attention',
  rails: ['x402'],
  from: null,
  to: null,
  q: null,
  paymentId: null,
  token: null,
}

async function eventStatus(paymentId: string, eventType: string): Promise<string | undefined> {
  const result = await db.query<{ status: string }>(
    `SELECT status FROM machine_payment_reconciliation_events WHERE payment_intent_id = $1 AND event_type = $2`,
    [paymentId, eventType],
  )
  return result.rows[0]?.status
}

describeDb('#5199: a payment the merchant took and whose call failed', () => {
  beforeAll(initDbHarness)
  beforeEach(resetDb)

  // ── the report ─────────────────────────────────────────────────────────────

  it('the event type is one an agent may report, and the report is stored open', async () => {
    expect(RECONCILIATION_EVENT_TYPES.has(CALL_FAILED)).toBe(true)
    const s = await seed({ verifiedSettlement: true })
    const result = await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'the call failed', {
      merchant_reported_error: 'upstream_failed_after_settlement',
    })
    expect(result.statusCode).toBeLessThan(300)
    expect(await findReconciliationEvent(s.paymentId, s.agent.id, CALL_FAILED)).toMatchObject({ status: 'open' })
    expect(await findReconciliationEvent(s.paymentId, s.agent.id, REJECTED)).toBeNull()
    // Reported again, it is one row, still open.
    await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'again', undefined)
    const rows = await db.query(`SELECT 1 FROM machine_payment_reconciliation_events WHERE payment_intent_id = $1`, [s.paymentId])
    expect(rows.rows).toHaveLength(1)
  })

  it.each(['merchant_response_observed', 'protocol_receipt_attached'] as const)(
    'is refused with 409 when a merchant response is already recorded (%s): a delivered call did not fail',
    async (proof) => {
      const s = await seed({ verifiedSettlement: true, evidenceProofStatus: proof })
      const result = await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'late', undefined)
      expect(result.statusCode).toBe(409)
      // Refused for the response, not for the settlement: this payment's settlement is verified.
      expect((result.body as { error_code?: string }).error_code).toBeUndefined()
      expect(await findReconciliationEvent(s.paymentId, s.agent.id, CALL_FAILED)).toBeNull()
    },
  )

  it('is recorded beside the server-written base evidence row, which is not a merchant response', async () => {
    const s = await seed({ verifiedSettlement: true, evidenceProofStatus: 'payment_confirmed' })
    const result = await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'failed', undefined)
    expect(result.statusCode).toBeLessThan(300)
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('open')
  })

  // ── the report rests on what Haven knows, not on the merchant's word ───────

  it('is refused for an EIP-3009 payment whose merchant settlement Haven has not verified, and nothing is written', async () => {
    const s = await seed({ scheme: 'eip3009' })
    const result = await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'the merchant says so', undefined)
    expect(result.statusCode).toBe(409)
    expect(result.body).toMatchObject({ error_code: 'merchant_settlement_not_verified', event_type: CALL_FAILED })
    expect(await findReconciliationEvent(s.paymentId, s.agent.id, CALL_FAILED)).toBeNull()
    // The stranded type on the same payment is not held to that rule.
    const other = await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', REJECTED, s.txHash, 'refused', undefined)
    expect(other.statusCode).toBeLessThan(300)
  })

  it('is accepted for that payment once the settlement is verified and recorded', async () => {
    const s = await seed({ scheme: 'eip3009' })
    expect((await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'early', undefined)).statusCode).toBe(409)
    await db.query(
      `UPDATE payment_intents SET machine_metadata = machine_metadata || '{"merchant_settlement_tx_hash":"0x5e"}'::jsonb WHERE id = $1`,
      [s.paymentId],
    )
    expect((await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'now', undefined)).statusCode).toBeLessThan(300)
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('open')
  })

  it('is accepted for an erc7710 payment, where a confirmed payment is the merchant settlement', async () => {
    const s = await seed({ scheme: 'erc7710' })
    expect((await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'failed', undefined)).statusCode).toBeLessThan(300)
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('open')
  })

  it('is refused for a payment with no recorded settlement scheme, even with a hash on it', async () => {
    const s = await seed({ scheme: null, verifiedSettlement: true })
    const result = await handleReconciliationEvent(s.agent.id, s.paymentId, 'x402', CALL_FAILED, s.txHash, 'failed', undefined)
    expect(result.statusCode).toBe(409)
    expect((result.body as { error_code?: string }).error_code).toBe('merchant_settlement_not_verified')
  })

  it('reads the settlement of the calling agent\'s own payment only', async () => {
    const mine = await seed({ scheme: 'eip3009' })
    const theirs = await seed({ verifiedSettlement: true })
    // Another agent's verified payment does not vouch for mine, and I cannot report on theirs.
    expect((await handleReconciliationEvent(mine.agent.id, mine.paymentId, 'x402', CALL_FAILED, mine.txHash, 'x', undefined)).statusCode).toBe(409)
    expect((await handleReconciliationEvent(mine.agent.id, theirs.paymentId, 'x402', CALL_FAILED, theirs.txHash, 'x', undefined)).statusCode).toBe(404)
    expect(await findReconciliationEvent(theirs.paymentId, theirs.agent.id, CALL_FAILED)).toBeNull()
  })

  it('is refused on a rail other than x402, and the stranded type is not', async () => {
    const s = await seed({ rail: 'mpp_demo', verifiedSettlement: true })
    const refused = await handleReconciliationEvent(s.agent.id, s.paymentId, 'mpp_demo', CALL_FAILED, s.txHash, 'no', undefined)
    expect(refused.statusCode).toBe(409)
    expect(await findReconciliationEvent(s.paymentId, s.agent.id, CALL_FAILED)).toBeNull()
    const other = await handleReconciliationEvent(s.agent.id, s.paymentId, 'mpp_demo', REJECTED, s.txHash, 'yes', undefined)
    expect(other.statusCode).toBeLessThan(300)
  })

  // ── what the owner's views read ────────────────────────────────────────────

  it('shows as the attention reason in the agent activity list, the filtered list, its count, and the feed', async () => {
    const s = await seed({ events: [CALL_FAILED] })
    const plain = await listAgentPayments(s.agent.id, 50, 0)
    expect(plain.map((row) => row.payment_reconciliation_event_type)).toEqual([CALL_FAILED])
    const filtered = await listAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION, 50, 0)
    expect(filtered.map((row) => row.payment_reconciliation_event_type)).toEqual([CALL_FAILED])
    expect(await countAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION)).toBe(1)
    const feed = await listFeedPayments([s.agent.id], 50, 0)
    expect(feed.map((row) => row.payment_reconciliation_event_type)).toEqual([CALL_FAILED])
  })

  it('shows as the attention reason in both transaction-history reads', async () => {
    const s = await seed({ events: [CALL_FAILED] })
    const matches = await findPaymentIntentAgentMatches([s.txHash.toLowerCase()], s.userId, [s.accountId])
    expect(matches.map((row) => row.payment_reconciliation_event_type)).toEqual([CALL_FAILED])
    const synthesized = await findConfirmedX402PaymentIntents(s.userId, [s.accountId])
    expect(synthesized.map((row) => row.payment_reconciliation_event_type)).toEqual([CALL_FAILED])
  })

  it('a payment with no event is not in the needs-attention filter', async () => {
    const s = await seed()
    expect(await countAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION)).toBe(0)
    expect((await listAgentPayments(s.agent.id, 50, 0))[0]?.payment_reconciliation_event_type).toBeNull()
  })

  it('a payment that carries both open events is one row in every read, and reads as stranded', async () => {
    const s = await seed({ events: [REJECTED, CALL_FAILED] })
    for (const rows of [
      await listAgentPayments(s.agent.id, 50, 0),
      await listAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION, 50, 0),
      await listFeedPayments([s.agent.id], 50, 0),
      await findPaymentIntentAgentMatches([s.txHash.toLowerCase()], s.userId, [s.accountId]),
      await findConfirmedX402PaymentIntents(s.userId, [s.accountId]),
    ]) {
      expect(rows).toHaveLength(1)
      expect((rows[0] as { payment_reconciliation_event_type: string | null }).payment_reconciliation_event_type).toBe(REJECTED)
    }
    expect(await countAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION)).toBe(1)
    expect(await findIntentStatusRow(s.paymentId, s.agent.id)).toMatchObject({
      funded_but_unsettled: true,
      call_failed_after_settlement: true,
    })
  })

  it('a resolved event no longer shows', async () => {
    const s = await seed({ events: [CALL_FAILED] })
    await db.query(`UPDATE machine_payment_reconciliation_events SET status = 'resolved' WHERE payment_intent_id = $1`, [s.paymentId])
    expect(await countAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION)).toBe(0)
    expect(await listAgentPaymentsFiltered(s.agent.id, NEEDS_ATTENTION, 50, 0)).toEqual([])
    // Every read still returns the payment, once, with no attention reason.
    const everything: AgentPaymentActivityFilter = { ...NEEDS_ATTENTION, status: null }
    for (const rows of [
      await listAgentPayments(s.agent.id, 50, 0),
      await listAgentPaymentsFiltered(s.agent.id, everything, 50, 0),
      await listFeedPayments([s.agent.id], 50, 0),
      await findPaymentIntentAgentMatches([s.txHash.toLowerCase()], s.userId, [s.accountId]),
      await findConfirmedX402PaymentIntents(s.userId, [s.accountId]),
    ]) {
      expect(rows).toHaveLength(1)
      expect((rows[0] as { payment_reconciliation_event_type: string | null }).payment_reconciliation_event_type).toBeNull()
    }
    expect((await findIntentStatusRow(s.paymentId, s.agent.id))?.call_failed_after_settlement).toBe(false)
  })

  // ── what must NOT read it: the money is not on the delegate ────────────────

  it('is not stranded funds: the agent reads show no recoverable money, and the status row is not funded-but-unsettled', async () => {
    const s = await seed({ events: [CALL_FAILED] })
    expect((await findAgentForUserAllStatuses(s.agent.id, s.userId))?.has_stranded_funds).toBe(false)
    expect((await listAgentsForUserAllStatuses(s.userId)).map((agent) => agent.has_stranded_funds)).toEqual([false])
    expect(await findIntentStatusRow(s.paymentId, s.agent.id)).toMatchObject({
      funded_but_unsettled: false,
      call_failed_after_settlement: true,
    })
    // The control: the existing type does read as stranded, so `false` above is not a blind read.
    const stranded = await seed({ events: [REJECTED] })
    expect((await findAgentForUserAllStatuses(stranded.agent.id, stranded.userId))?.has_stranded_funds).toBe(true)
  })

  it('is closed neither by a sweep nor by a settlement proof, which close the stranded event beside it', async () => {
    const s = await seed({ events: [REJECTED, CALL_FAILED] })
    await resolveStrandedEventsForAgent(s.agent.id)
    expect(await eventStatus(s.paymentId, REJECTED)).toBe('resolved')
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('open')

    const t = await seed({ events: [REJECTED, CALL_FAILED] })
    await resolveReconciliationForPayment(t.paymentId, t.agent.id)
    expect(await eventStatus(t.paymentId, REJECTED)).toBe('resolved')
    expect(await eventStatus(t.paymentId, CALL_FAILED)).toBe('open')
  })

  it('is not the payment the first-payment card shows', async () => {
    // A settlement receipt can be attached to such a payment, and a receipt is
    // what otherwise qualifies an x402 payment for the card.
    const s = await seed({ events: [CALL_FAILED], evidenceProofStatus: 'protocol_receipt_attached' })
    expect(await findFirstAgentPayment(s.userId)).toBeNull()
    // The control: the same payment without the event IS the card's payment.
    const control = await seed({ evidenceProofStatus: 'protocol_receipt_attached' })
    expect((await findFirstAgentPayment(control.userId))?.id).toBe(control.paymentId)
  })

  // ── what the agent is told ─────────────────────────────────────────────────

  it('the agent-facing status says stop and tell the user, and never offers a re-signed retry', async () => {
    // A row with no verified settlement: one that reached the table without the report route.
    const s = await seed({ events: [CALL_FAILED], confirmedMinutesAgo: 600 })
    const row = await findIntentStatusRow(s.paymentId, s.agent.id)
    expect(row).not.toBeNull()
    expect(isFundedX402AwaitingMerchantLeg(row!)).toBe(false)
    const status = await getAgentPaymentStatus(s.agent, s.paymentId)
    expect(status?.phase).toBe('payment_confirmed')
    expect(status?.next_action).toBe('stop_and_tell_user')
    expect(status?.message).toMatch(/its call then failed/)
    expect(status?.message).toMatch(/Do not pay again/)
    // It says whose word this is, and does not tell the agent there is nothing to sweep.
    expect(status?.message).toMatch(/Haven has not verified it/)
    expect(status?.message).not.toMatch(/sweep/)
    expect(status).not.toHaveProperty('delivered')

    // The control: the same payment with no event IS offered the retry, so the guard above is what withholds it.
    const control = await seed({ confirmedMinutesAgo: 600 })
    expect(isFundedX402AwaitingMerchantLeg((await findIntentStatusRow(control.paymentId, control.agent.id))!)).toBe(true)
    expect((await getAgentPaymentStatus(control.agent, control.paymentId))?.next_action).toBe('retry_original_x402_request')
  })

  it.each([
    ['a verified EIP-3009 settlement', { verifiedSettlement: true } as SeedOptions],
    ['an erc7710 payment', { scheme: 'erc7710' } as SeedOptions],
  ])('with %s the message says the merchant was paid as Haven\'s own fact, and the failed call as the merchant\'s answer', async (_name, opts) => {
    const s = await seed({ ...opts, events: [CALL_FAILED] })
    const status = await getAgentPaymentStatus(s.agent, s.paymentId)
    expect(status?.next_action).toBe('stop_and_tell_user')
    expect(status?.message).toMatch(/Haven has this payment's settlement with the merchant on record/)
    expect(status?.message).toMatch(/merchant's answer as the agent reported it/)
    expect(status?.message).toMatch(/nothing to sweep/)
    expect(status?.message).toMatch(/Do not pay again/)
    expect(status?.message).not.toMatch(/has not verified/)
    expect(status).not.toHaveProperty('delivered')
  })

  it('never says delivered beside it, even with a settlement receipt attached, which alone does say delivered', async () => {
    // The order a client must use: the event first, then the receipt.
    const s = await seed({ events: [CALL_FAILED], evidenceProofStatus: 'protocol_receipt_attached' })
    const status = await getAgentPaymentStatus(s.agent, s.paymentId)
    expect(status?.next_action).toBe('stop_and_tell_user')
    expect(status).not.toHaveProperty('delivered')
    // The control: the same receipt with no event is a delivered payment.
    const control = await seed({ evidenceProofStatus: 'protocol_receipt_attached' })
    expect(await getAgentPaymentStatus(control.agent, control.paymentId)).toMatchObject({ next_action: 'none', delivered: true })
  })

  it('an event of this type on a payment that is not x402 changes nothing in the status answer', async () => {
    // The route refuses such a report; this is the answer if a row existed anyway.
    const s = await seed({ rail: 'mpp_demo', events: [CALL_FAILED], evidenceProofStatus: 'protocol_receipt_attached' })
    const plain = await seed({ rail: 'mpp_demo', evidenceProofStatus: 'protocol_receipt_attached' })
    const withEvent = await getAgentPaymentStatus(s.agent, s.paymentId)
    const without = await getAgentPaymentStatus(plain.agent, plain.paymentId)
    expect(withEvent?.next_action).toBe(without?.next_action)
    expect(withEvent?.message).toBe(without?.message)
    expect(withEvent?.delivered).toBe(without?.delivered)
  })

  it('a stranded-funds event on the same payment still answers sweep', async () => {
    const s = await seed({ events: [REJECTED, CALL_FAILED] })
    expect((await getAgentPaymentStatus(s.agent, s.paymentId))?.next_action).toBe('sweep_stranded_funds')
  })
})

// ── #5241: the evidence route refuses a merchant response that is not a delivery ──

const SETTLEMENT_TX = `0x${'cd'.repeat(32)}`
const RESOURCE = 'https://merchant.example/v1/items/1'
/** The merchant kit's 200 answer about a settled payment. */
const kitAnswer = (error: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  error,
  message: 'The payment settled and the upstream call failed.',
  payment: { tx_hash: SETTLEMENT_TX, chain: 'eip155:84532' },
  retry: { forwards_left: 2 },
  ...over,
})

async function evidenceRows(paymentId: string): Promise<Array<{ proof_status: string }>> {
  const result = await db.query<{ proof_status: string }>(
    `SELECT proof_status FROM machine_payment_evidence WHERE payment_intent_id = $1 ORDER BY created_at`,
    [paymentId],
  )
  return result.rows
}

async function intentRow(paymentId: string): Promise<{ status: string; tx_hash: string | null; merchant_settlement_tx_hash: string | null }> {
  const result = await db.query<{ status: string; tx_hash: string | null; merchant_settlement_tx_hash: string | null }>(
    `SELECT status, tx_hash, machine_metadata->>'merchant_settlement_tx_hash' AS merchant_settlement_tx_hash
       FROM payment_intents WHERE id = $1`,
    [paymentId],
  )
  return result.rows[0]
}

describeDb('#5241: the evidence route never records a merchant answer that is not a delivery', () => {
  beforeAll(initDbHarness)
  beforeEach(async () => {
    await resetDb()
    observeErc7710.override = null
    observeErc7710.calls = 0
  })

  const notADelivery: Array<[string, Record<string, unknown>]> = [
    ['a failed call', kitAnswer('upstream_failed_after_settlement')],
    ['a call still in flight', kitAnswer('payment_in_flight')],
    ['a payment used for another product', kitAnswer('payment_used_for_other_product')],
    ['an unknown settled answer', kitAnswer('payment_reversed')],
  ]

  it.each(notADelivery)('%s: 400 with a typed code, no evidence row, proof status unchanged, the open failed-call event still open', async (_name, answer) => {
    const s = await seed({ verifiedSettlement: true, evidenceProofStatus: 'payment_confirmed', events: [CALL_FAILED] })
    const result = await attachEvidenceHandler(s.agent.id, {
      paymentId: s.paymentId,
      rail: 'x402',
      txHash: s.txHash,
      resourceUrl: RESOURCE,
      merchantStatus: 200,
      merchantResponse: answer,
    })
    expect(result.statusCode).toBe(400)
    expect(result.body).toMatchObject({ error_code: 'merchant_answer_not_a_delivery' })
    expect(await evidenceRows(s.paymentId)).toEqual([{ proof_status: 'payment_confirmed' }])
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('open')
  })

  it('with no merchantStatus at all, the answer is still refused', async () => {
    const s = await seed({ verifiedSettlement: true, events: [CALL_FAILED] })
    const result = await attachEvidenceHandler(s.agent.id, {
      paymentId: s.paymentId,
      rail: 'x402',
      txHash: s.txHash,
      merchantResponse: kitAnswer('sell_check_refused'),
    })
    expect(result.statusCode).toBe(400)
    expect(result.body).toMatchObject({ error_code: 'merchant_answer_not_a_delivery' })
    expect(await evidenceRows(s.paymentId)).toEqual([])
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('open')
  })

  it('reported with the merchant\'s settlement hash on an eip3009 payment: refused, and no settlement hash is written', async () => {
    const s = await seed({ scheme: 'eip3009' })
    const result = await attachEvidenceHandler(s.agent.id, {
      paymentId: s.paymentId,
      rail: 'x402',
      txHash: SETTLEMENT_TX,
      merchantStatus: 200,
      merchantResponse: kitAnswer('upstream_failed_after_settlement'),
      paymentProofHeader: 'aGVhZGVy',
    })
    expect(result.statusCode).toBe(400)
    expect(await intentRow(s.paymentId)).toMatchObject({ status: 'confirmed', tx_hash: s.txHash, merchant_settlement_tx_hash: null })
    expect(await evidenceRows(s.paymentId)).toEqual([])
  })

  it('on an erc7710 payment still `submitted`: refused before the completion seam, so the intent is left unconfirmed', async () => {
    const s = await seed({ scheme: 'erc7710', submitted: true })
    // Were the seam reached, it would confirm the intent from the reported hash.
    observeErc7710.override = async () => {
      await db.query(`UPDATE payment_intents SET status = 'confirmed', tx_hash = $2, confirmed_at = NOW() WHERE id = $1`, [
        s.paymentId,
        SETTLEMENT_TX,
      ])
      return { outcome: 'confirmed' }
    }
    const result = await attachEvidenceHandler(s.agent.id, {
      paymentId: s.paymentId,
      rail: 'x402',
      txHash: SETTLEMENT_TX,
      resourceUrl: RESOURCE,
      merchantStatus: 200,
      merchantResponse: kitAnswer('upstream_failed_after_settlement'),
    })
    expect(result.statusCode).toBe(400)
    expect(result.body).toMatchObject({ error_code: 'merchant_answer_not_a_delivery' })
    expect(observeErc7710.calls).toBe(0)
    expect(await intentRow(s.paymentId)).toMatchObject({ status: 'submitted', tx_hash: null })
    expect(await evidenceRows(s.paymentId)).toEqual([])
  })

  it('is refused before the payment is read: an unknown payment answers 400, not 404', async () => {
    const s = await seed()
    const result = await attachEvidenceHandler(s.agent.id, {
      paymentId: '00000000-0000-4000-8000-000000005241',
      rail: 'x402',
      txHash: s.txHash,
      merchantStatus: 200,
      merchantResponse: kitAnswer('payment_in_flight'),
    })
    expect(result.statusCode).toBe(400)
    expect(result.body).toMatchObject({ error_code: 'merchant_answer_not_a_delivery' })
  })

  it.each([
    ['no merchantResponse', undefined, 200],
    ['an ordinary merchantResponse', { invoice_id: 'inv_5241', status: 'paid' }, 200],
    ['a delivered answer', kitAnswer('payment_already_delivered'), 200],
    ['a failed-call code with a malformed tx_hash', kitAnswer('upstream_failed_after_settlement', { payment: { tx_hash: '0x12' } }), 200],
    ['the failure answer under another status than 200', kitAnswer('upstream_failed_after_settlement'), 201],
    ['an unknown wrapper with an empty error (another merchant\'s delivery)', { error: '', payment: { tx_hash: '' } }, 200],
    ['an unknown wrapper with a placeholder hash', { error: 'none', payment: { tx_hash: 'n/a' }, result: 'delivered' }, 200],
  ])('an attach with %s is unchanged: 202, the merchant response recorded, the open event closed', async (_name, merchantResponse, merchantStatus) => {
    const s = await seed({ verifiedSettlement: true, evidenceProofStatus: 'payment_confirmed', events: [CALL_FAILED] })
    const result = await attachEvidenceHandler(s.agent.id, {
      paymentId: s.paymentId,
      rail: 'x402',
      txHash: s.txHash,
      resourceUrl: RESOURCE,
      merchantStatus,
      ...(merchantResponse ? { merchantResponse } : {}),
    })
    expect(result.statusCode).toBe(202)
    expect((await evidenceRows(s.paymentId)).map((row) => row.proof_status)).toContain('merchant_response_observed')
    expect(await eventStatus(s.paymentId, CALL_FAILED)).toBe('resolved')
  })
})
