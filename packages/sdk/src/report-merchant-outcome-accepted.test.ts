/**
 * #5241: `reportMerchantOutcome` refuses an `accepted` report whose answer is
 * not a delivery, before the status read and before anything is written.
 *
 * Driven through `HavenClient.reportX402MerchantOutcome` with `fetch` spied,
 * so "nothing was read or written" is a count of real fetch calls.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HavenClient } from './client.js'
import { HavenApiError } from './types.js'

const SETTLEMENT_TX = `0x${'cd'.repeat(32)}`
const FUNDING_TX = `0x${'ab'.repeat(32)}`
const OTHER_TX = `0x${'ee'.repeat(32)}`

/** The merchant kit's 200 answer about a settled payment, as its `answerSettled` writes it. */
const kitAnswer = (error: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  error,
  message: 'The payment settled and the upstream call failed.',
  payment: { tx_hash: SETTLEMENT_TX, chain: 'eip155:8453' },
  retry: { forwards_left: 2 },
  ...over,
})

function client(): HavenClient {
  return new HavenClient({ apiKey: 'test' as never, baseUrl: 'https://haven.example' })
}

/** A backend that answers the status read and the evidence post as for a confirmed x402 payment. */
function backend() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.endsWith('/machine-payments/pay_5241/status')) {
      return new Response(
        JSON.stringify({
          payment_id: 'pay_5241',
          kind: 'payment_intent',
          rail: 'x402',
          status: 'confirmed',
          phase: 'payment_confirmed',
          next_action: 'none',
          amount: '0.10',
          token: 'USDC',
          resource_url: 'https://merchant.example/paid',
          tx_hash: FUNDING_TX,
          chain_id: 8453,
          message: 'The payment is confirmed.',
        }),
        { status: 200 },
      )
    }
    if (url.endsWith('/machine-payments/evidence')) {
      return new Response(JSON.stringify({ evidence: { id: 'ev_1' } }), { status: 202 })
    }
    return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 })
  })
}

const evidencePosts = (fetchMock: ReturnType<typeof backend>) =>
  fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/machine-payments/evidence'))

async function refusal(promise: Promise<unknown>): Promise<HavenApiError> {
  const err = await promise.then(
    () => {
      throw new Error('expected a refusal, got a report')
    },
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(HavenApiError)
  return err as HavenApiError
}

describe('#5241 reportMerchantOutcome: an accepted report whose answer is not a delivery', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const refused: Array<[string, Record<string, unknown>, string, boolean]> = [
    ['a failed call', kitAnswer('upstream_failed_after_settlement'), 'upstream_failed_after_settlement', true],
    ['another failed-call code', kitAnswer('sell_check_refused'), 'sell_check_refused', true],
    ['a call still in flight', kitAnswer('payment_in_flight'), 'payment_in_flight', false],
    ['a payment for another product', kitAnswer('payment_used_for_other_product'), 'payment_used_for_other_product', false],
    ['an unknown settled answer', kitAnswer('payment_reversed'), 'unknown_settled_answer', false],
  ]

  it.each(refused)('in merchantBody: %s is refused with zero fetch calls', async (_name, answer, code, callFailed) => {
    const fetchMock = backend()
    const err = await refusal(
      client().reportX402MerchantOutcome({
        paymentId: 'pay_5241',
        outcome: 'accepted',
        merchantStatus: 200,
        merchantBody: JSON.stringify(answer),
      }),
    )
    expect(err.statusCode).toBe(400)
    expect(err.paymentId).toBe('pay_5241')
    expect(err.body).toEqual({ error_code: 'merchant_answer_not_a_delivery', merchant_answer: code, call_failed: callFailed })
    expect(err.message).toContain('Nothing was recorded')
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  it.each(refused)('in merchantResponse alone: %s is refused with zero fetch calls', async (_name, answer, code, callFailed) => {
    const fetchMock = backend()
    const err = await refusal(
      client().reportX402MerchantOutcome({
        paymentId: 'pay_5241',
        outcome: 'accepted',
        merchantStatus: 200,
        merchantResponse: answer,
      }),
    )
    expect(err.body).toEqual({ error_code: 'merchant_answer_not_a_delivery', merchant_answer: code, call_failed: callFailed })
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  it('in merchantResponse beside a delivered merchantBody, is still refused', async () => {
    const fetchMock = backend()
    const err = await refusal(
      client().reportX402MerchantOutcome({
        paymentId: 'pay_5241',
        outcome: 'accepted',
        merchantStatus: 200,
        merchantBody: JSON.stringify({ result: 'ok' }),
        merchantResponse: kitAnswer('payment_exhausted'),
      }),
    )
    expect(err.body).toMatchObject({ merchant_answer: 'payment_exhausted', call_failed: true })
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  it('is refused whatever settlement hash the caller holds: one that differs from the answer\'s does not let it through', async () => {
    const fetchMock = backend()
    const err = await refusal(
      client().reportX402MerchantOutcome({
        paymentId: 'pay_5241',
        outcome: 'accepted',
        merchantStatus: 200,
        merchantBody: JSON.stringify(kitAnswer('upstream_failed_after_settlement')),
        receiptSettlementTxHash: OTHER_TX,
      }),
    )
    expect(err.body).toMatchObject({ merchant_answer: 'upstream_failed_after_settlement', call_failed: true })
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  it('a non-2xx status beside an accepted outcome keeps its own refusal, which comes first', async () => {
    const fetchMock = backend()
    const err = await refusal(
      client().reportX402MerchantOutcome({
        paymentId: 'pay_5241',
        outcome: 'accepted',
        merchantStatus: 502,
        merchantBody: JSON.stringify(kitAnswer('upstream_failed_after_settlement')),
      }),
    )
    expect(err.message).toContain('contradicts merchant_status 502')
    expect(err.body).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  it.each([
    ['a delivered answer', { merchantBody: JSON.stringify(kitAnswer('payment_already_delivered')) }],
    ['a delivered answer as merchantResponse', { merchantResponse: kitAnswer('payment_already_delivered') }],
    ['a failed-call code with no tx_hash', { merchantBody: JSON.stringify(kitAnswer('upstream_failed_after_settlement', { payment: {} })) }],
    ['a failed-call code with a malformed tx_hash', { merchantResponse: kitAnswer('upstream_failed_after_settlement', { payment: { tx_hash: '0x12' } }) }],
    ['a plain 2xx body', { merchantBody: JSON.stringify({ result: 'ok' }), merchantResponse: { result: 'ok' } }],
    ['an empty body', { merchantBody: '' }],
    ['a body that merely contains the word error', { merchantBody: 'no error here, your item is attached' }],
    ['no body at all', {}],
  ])('%s is not refused: the evidence is posted as before', async (_name, body) => {
    const fetchMock = backend()
    const report = await client().reportX402MerchantOutcome({
      paymentId: 'pay_5241',
      outcome: 'accepted',
      merchantStatus: 200,
      ...body,
    })
    expect(report).toMatchObject({ outcome: 'accepted', recorded: 'evidence', txHash: FUNDING_TX })
    expect(evidencePosts(fetchMock)).toHaveLength(1)
  })

  it('call_failed with the same answer is unchanged: the refusal is for accepted only', async () => {
    // Without a verified-settlement backend the event post is answered by the
    // stub's 500; what is pinned is that the accepted refusal does not fire.
    const fetchMock = backend()
    const err = await client()
      .reportX402MerchantOutcome({
        paymentId: 'pay_5241',
        outcome: 'call_failed',
        merchantStatus: 200,
        merchantBody: JSON.stringify(kitAnswer('upstream_failed_after_settlement')),
      })
      .then(() => null, (e: unknown) => e as HavenApiError)
    expect((err?.body as { error_code?: string } | undefined)?.error_code).not.toBe('merchant_answer_not_a_delivery')
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/machine-payments/reconciliation-events'))).toBe(true)
  })
})
