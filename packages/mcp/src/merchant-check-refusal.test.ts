/**
 * #5198 — the local runtime's answer to a merchant kit proxy's pre-payment
 * check refusal (#5184), on the unpaid request of `haven_quote_x402` and
 * `haven_pay_x402`. The hosted counterpart is mcp-server's
 * `merchantCheckRefusedErrorFor`; both read the SDK's classifier and wording.
 *
 * The input is the proxy's own output (`packages/paywall-proxy/src/__fixtures__/
 * sell-check-refusals.json`), which the proxy's tests hold equal to what it
 * really answers.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HavenClient, merchantCheckRefusalBeforePayment } from '@haven_ai/sdk'
import { createToolHandlers } from './tools.js'

const KIT = JSON.parse(
  readFileSync(new URL('../../paywall-proxy/src/__fixtures__/sell-check-refusals.json', import.meta.url), 'utf8'),
) as Record<'not_found' | 'not_allowed' | 'unavailable' | 'rate_limited', { status: number; body: Record<string, unknown> }>

const URL_PAID = 'https://merchant.test/v1/accounts/acme/credits/small'

function handlers() {
  return createToolHandlers(
    new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test', delegateKey: '0x' + 'd'.repeat(64) }),
  )
}

/** The merchant answers every request with `answer`; every call is recorded. */
function merchantAnswers(answer: { status: number; body: unknown }): string[] {
  const calls: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: unknown, init: RequestInit = {}) => {
    calls.push(`${(init.method ?? 'GET').toUpperCase()} ${String(url)}`)
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  return calls
}

afterEach(() => {
  vi.restoreAllMocks()
})

for (const tool of ['haven_quote_x402', 'haven_pay_x402'] as const) {
  describe(`${tool}: a merchant kit check refusal (#5198)`, () => {
    for (const code of ['not_found', 'not_allowed', 'unavailable'] as const) {
      it(`reports ${code} as MERCHANT_CHECK_REFUSED, with the hosted runtime's wording and no payment`, async () => {
        const calls = merchantAnswers(KIT[code])
        const result = (await handlers()[tool]({ url: URL_PAID, method: 'POST' })) as unknown as Record<string, unknown>
        expect(result.success).toBe(false)
        expect(result.code).toBe('MERCHANT_CHECK_REFUSED')
        expect(result.statusCode).toBe(400)
        // The SDK's sentence, the same one the hosted tools answer with. Its
        // words are pinned in the SDK's own test; this holds the two equal.
        const shared = merchantCheckRefusalBeforePayment(code)
        expect(result.message).toBe(shared.message)
        expect(result.message).toContain(`code: ${code}`)
        expect(result.message).toContain('This call created no payment and funded nothing')
        expect(result.next_tool_omitted_reason).toBe(shared.nextToolOmittedReason)
        expect(result.next_action).toBe('stop_and_tell_user')
        expect(result.retry_with_new_quote).toBe(code === 'unavailable' ? true : undefined)
        // Nothing from the merchant's body but the code, and nothing sent to Haven.
        expect(JSON.stringify(result)).not.toContain(String(KIT[code].body.message))
        expect(calls.every((call) => call.includes('merchant.test'))).toBe(true)
      })
    }

    // What each tool answered before this change, and still answers for
    // anything that is not a check refusal: the quote fails with API_ERROR and
    // the merchant's status; the pay tool returns the unpaid answer as it is.
    for (const [label, answer] of [
      ['a rate-limited check', KIT.rate_limited],
      ['an unrelated 400', { status: 400, body: { error: 'invalid_request', code: 'not_found' } }],
    ] as const) {
      it(`control: ${label} keeps its previous answer`, async () => {
        merchantAnswers(answer)
        const result = (await handlers()[tool]({ url: URL_PAID, method: 'POST' })) as unknown as Record<string, any>
        if (tool === 'haven_quote_x402') {
          expect(result.success).toBe(false)
          expect(result.code).toBe('API_ERROR')
          expect(result.statusCode).toBe(answer.status)
        } else {
          expect(result.success).toBe(true)
          expect(result.data.status).toBe(answer.status)
          expect(result.data.body).toEqual(answer.body)
        }
      })
    }
  })
}
