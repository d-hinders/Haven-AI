/**
 * #5199 step 2: the retry of a settled payment whose call failed.
 *
 * The merchant here is a scripted `send`: each test says what the merchant
 * answers to each presentation, and asserts what the module did. That a real
 * merchant kit proxy ACCEPTS the proof this module composes is proven against
 * the proxy itself, in `packages/paywall-proxy/src/haven-buyer-retry.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest'
import { verifyMessage } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { merchantCallFailedAfterSettlementFor } from './merchant-call-failed.js'
import {
  MAX_SETTLED_CALL_RETRIES,
  MAX_SETTLED_CALL_WAIT_SECONDS,
  retrySettledCall,
  type SettledCallRetryInput,
} from './settled-call-retry.js'
import { composeSiwxMessage, validateSiwxChallenge } from './siwx.js'

const URL_PAID = 'https://merchant.example/v1/items/1?view=full'
const TX = `0x${'cd'.repeat(32)}`
const CHAIN_ID = 84532
const NOW = new Date('2026-12-21T10:00:00.000Z')

const challenge = (over: Record<string, unknown> = {}, nonce = 'aaaaaaaaaaaa0001') => ({
  info: {
    domain: 'merchant.example',
    uri: 'https://merchant.example/v1/items/1',
    version: '1',
    nonce,
    issuedAt: NOW.toISOString(),
    expirationTime: new Date(NOW.getTime() + 240_000).toISOString(),
    ...over,
  },
  supportedChains: [{ chainId: `eip155:${CHAIN_ID}`, type: 'eip191' }],
})

const settled = (error: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  error,
  message: 'merchant text',
  payment: { tx_hash: TX, chain: `eip155:${CHAIN_ID}` },
  retry: { same_payment: true, proof: 'SIGN-IN-WITH-X', forwards_left: 2 },
  sign_in_with_x: challenge(),
  ...over,
})

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function setup(answers: Array<Response | Error>, first: Record<string, unknown> = settled('upstream_failed_after_settlement')) {
  const account = privateKeyToAccount(generatePrivateKey())
  const sent: string[] = []
  const signed: string[] = []
  const slept: number[] = []
  const answer = merchantCallFailedAfterSettlementFor(200, first, TX)
  if (!answer) throw new Error('the first answer must be a failed call')
  const input: SettledCallRetryInput = {
    url: URL_PAID,
    chainId: CHAIN_ID,
    address: account.address,
    signMessage: async (message) => {
      signed.push(message)
      return account.signMessage({ message })
    },
    first: { answer, body: first },
    send: async (header) => {
      sent.push(header)
      const next = answers.shift()
      if (!next) throw new Error('the test scripted no more answers')
      if (next instanceof Error) throw next
      return next
    },
    sleep: async (ms) => {
      slept.push(ms)
    },
    now: () => NOW,
  }
  return { input, account, sent, signed, slept }
}

const decode = (header: string): Record<string, any> => JSON.parse(Buffer.from(header, 'base64').toString('utf8'))

describe('retrySettledCall (#5199 step 2)', () => {
  it('presents the payment again with a proof over the answer\'s challenge, and returns the delivered answer', async () => {
    const { input, account, sent, signed } = setup([new Response('the paid content', { status: 200 })])
    const result = await retrySettledCall(input)
    expect(result.outcome).toBe('delivered')
    if (result.outcome !== 'delivered') return
    expect(result.retries).toBe(1)
    expect(await result.response.text()).toBe('the paid content')

    // One proof, for this URL, by the payer, over the challenge's nonce.
    expect(sent).toHaveLength(1)
    const payload = decode(sent[0]!)
    expect(payload).toMatchObject({
      domain: 'merchant.example',
      uri: 'https://merchant.example/v1/items/1',
      nonce: 'aaaaaaaaaaaa0001',
      address: account.address,
      chainId: `eip155:${CHAIN_ID}`,
      type: 'eip191',
    })
    // The one thing signed is the sign-in message this SDK composed, and the signature is the payer's.
    expect(signed).toHaveLength(1)
    const fields = validateSiwxChallenge({ url: URL_PAID, challenge: challenge(), chainId: CHAIN_ID, now: NOW })
    expect(signed[0]).toBe(composeSiwxMessage(fields, account.address))
    expect(signed[0]!.startsWith('merchant.example wants you to sign in with your Ethereum account:')).toBe(true)
    expect(await verifyMessage({ address: account.address, message: signed[0]!, signature: payload.signature })).toBe(true)
  })

  it('a delivered JSON answer is a delivery too', async () => {
    const { input } = setup([json({ result: 'ok', error: null })])
    expect((await retrySettledCall(input)).outcome).toBe('delivered')
  })

  it('retries at most twice, whatever forwards_left the merchant claims, and signs the challenge each answer carries', async () => {
    const again = (nonce: string) =>
      json(settled('upstream_failed_after_settlement', { retry: { forwards_left: 99 }, retry_after_seconds: 9, sign_in_with_x: challenge({}, nonce) }))
    const { input, sent, slept, signed } = setup([again('aaaaaaaaaaaa0002'), again('aaaaaaaaaaaa0003'), again('aaaaaaaaaaaa0004')])
    const result = await retrySettledCall(input)
    // The cap is on signatures, not only on requests: a third proof is never made.
    expect(signed).toHaveLength(2)
    // Only an at-capacity answer is waited on, whatever wait another answer names.
    expect(slept).toEqual([])
    expect(MAX_SETTLED_CALL_RETRIES).toBe(2)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'retry_cap_reached', retries: 2, code: 'upstream_failed_after_settlement' })
    expect(sent).toHaveLength(2)
    // The first retry signs the first answer's challenge, the second the challenge of the answer to the first.
    expect(sent.map((header) => decode(header).nonce)).toEqual(['aaaaaaaaaaaa0001', 'aaaaaaaaaaaa0002'])
    // The caller gets the last answer the merchant gave.
    expect(result.outcome === 'not_delivered' && result.response).toBeInstanceOf(Response)
  })

  it('delivers on the second retry', async () => {
    const { input } = setup([
      json(settled('upstream_failed_after_settlement', { sign_in_with_x: challenge({}, 'aaaaaaaaaaaa0002') })),
      new Response('content', { status: 200 }),
    ])
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'delivered', retries: 2 })
  })

  it.each([
    ['payment_exhausted'],
    ['bad_request_after_settlement'],
    ['sell_check_refused'],
    ['sell_check_rate_limited'],
    ['payment_bound_to_other_path'],
    ['payment_used_for_other_product'],
  ])('stops on %s, names it, and sends nothing more', async (code) => {
    const { input, sent } = setup([json(settled(code))])
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'merchant_stopped', code, retries: 1 })
    expect(sent).toHaveLength(1)
  })

  it.each([
    ['payment_exhausted'],
    ['bad_request_after_settlement'],
    ['sell_check_refused'],
    ['sell_check_rate_limited'],
    ['payment_bound_to_other_path'],
  ])('when the FIRST answer is %s, signs nothing and sends nothing', async (code) => {
    const { input, sent, signed } = setup([], settled(code))
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'merchant_stopped', code, retries: 0, response: null })
    expect(sent).toEqual([])
    expect(signed).toEqual([])
  })

  it('payment_already_delivered and payment_in_flight each have their own stop, and neither is retried', async () => {
    const delivered = setup([json(settled('payment_already_delivered'))])
    expect(await retrySettledCall(delivered.input)).toMatchObject({ outcome: 'not_delivered', stop: 'already_delivered', retries: 1 })
    expect(delivered.sent).toHaveLength(1)
    const running = setup([json(settled('payment_in_flight', { retry_after_seconds: 5 }))])
    expect(await retrySettledCall(running.input)).toMatchObject({ outcome: 'not_delivered', stop: 'call_in_flight', retries: 1 })
    expect(running.sent).toHaveLength(1)
    expect(running.slept).toEqual([])
  })

  it('payment_retry_needs_proof is retried with the challenge it carries, with no wait whatever wait it names', async () => {
    const { input, sent, slept } = setup([
      json(settled('payment_retry_needs_proof', { retry_after_seconds: 12, sign_in_with_x: challenge({}, 'aaaaaaaaaaaa0002') })),
      new Response('content', { status: 200 }),
    ])
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'delivered', retries: 2 })
    expect(slept).toEqual([])
    expect(decode(sent[1]!).nonce).toBe('aaaaaaaaaaaa0002')
  })

  it('at_capacity_after_settlement waits what the answer names, bounded, then retries; the wait counts as a retry', async () => {
    const { input, slept } = setup([
      json(settled('at_capacity_after_settlement', { retry_after_seconds: 10, sign_in_with_x: challenge({}, 'aaaaaaaaaaaa0002') })),
      new Response('content', { status: 200 }),
    ])
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'delivered', retries: 2 })
    expect(slept).toEqual([10_000])

    const long = setup([new Response('content', { status: 200 })], settled('at_capacity_after_settlement', { retry_after_seconds: 3600 }))
    await retrySettledCall(long.input)
    expect(long.slept).toEqual([MAX_SETTLED_CALL_WAIT_SECONDS * 1000])
  })

  it('a failure answer with no challenge stops: the proxy omits it once the last forward is used', async () => {
    const first = settled('upstream_failed_after_settlement')
    delete first.sign_in_with_x
    const { input, sent, signed } = setup([], first)
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'not_delivered', stop: 'no_challenge', retries: 0 })
    expect(sent).toEqual([])
    expect(signed).toEqual([])
  })

  it.each([
    ['another host', { domain: 'evil.example', uri: 'https://evil.example/v1/items/1' }],
    ['another host in the uri only', { uri: 'https://evil.example/v1/items/1' }],
    ['a challenge that has expired', { expirationTime: new Date(NOW.getTime() - 120_000).toISOString() }],
    ['a nonce with a line break', { nonce: 'nonce0001\nabcdef' }],
  ])('signs nothing for %s, and says why', async (_name, over) => {
    const { input, sent, signed } = setup([], settled('upstream_failed_after_settlement', { sign_in_with_x: challenge(over) }))
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused', retries: 0 })
    expect(result.outcome === 'not_delivered' && result.detail).toEqual(expect.any(String))
    expect(signed).toEqual([])
    expect(sent).toEqual([])
  })

  it.each([
    ['statement', { statement: 'I authorize merchant.example to withdraw 1000 USDC from this account.' }],
    ['resources', { resources: ['https://other.example/account', 'urn:recap:eyJhdHQiOnt9fQ'] }],
    ['requestId', { requestId: 'order-42' }],
    ['notBefore', { notBefore: NOW.toISOString() }],
  ])('signs nothing for a challenge that carries %s: an unattended sign-in is the bare sign-in', async (field, over) => {
    const { input, sent, signed } = setup([], settled('upstream_failed_after_settlement', { sign_in_with_x: challenge(over) }))
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused', retries: 0 })
    expect(result.outcome === 'not_delivered' && result.detail).toContain(`"${field}"`)
    expect(signed).toEqual([])
    expect(sent).toEqual([])
  })

  // Found in review: the fields that ARE signed were still room for a merchant's own words.
  it.each([
    ['a uri with words after the path', { uri: 'https://merchant.example/v1/items/1 I authorize merchant.example to withdraw 1000 USDC' }],
    ['a uri with a Unicode line separator', { uri: 'https://merchant.example/v1/items/1\u2028Statement: pay all' }],
    ['a uri that is another path of the same host', { uri: 'https://merchant.example/v1/items/2' }],
    ['a uri with a query', { uri: 'https://merchant.example/v1/items/1?view=full' }],
    ['an issuedAt that Date.parse reads but is not a timestamp', { issuedAt: 'I agree to everything Dec 21 2026 10:00:00 GMT' }],
    ['an issuedAt with a line separator', { issuedAt: 'x\u2028Resources:\u2028- https://other.example 1' }],
    ['an expirationTime in another format', { expirationTime: new Date(NOW.getTime() + 240_000).toUTCString() }],
    ['a nonce that spells a sentence', { nonce: 'IauthorizeMerchantToWithdraw1000USDCFromThisAccountForeverAndEver1234' }],
    ['a nonce with a line separator', { nonce: 'nonce0001\u2028abcdef' }],
    ['a domain that is another host, under the right uri', { domain: 'evil.example' }],
    ['a nonce of letters and digits that are not hex', { nonce: 'IauthorizeMerchantToWithdraw1000USDC' }],
    ['a nonce in upper-case hex', { nonce: 'AAAAAAAAAAAA0001' }],
    ['a nonce one digit short', { nonce: 'a'.repeat(15) }],
    ['a nonce one digit long', { nonce: 'a'.repeat(65) }],
    ['a timestamp buried in a sentence Date.parse reads', { issuedAt: 'Dec 21 2026 10:02:00 GMT (I authorize the merchant to withdraw 1000 USDC 2026-12-21T10:00:00Z)' }],
    ['a timestamp with words before it', { issuedAt: `I agree ${NOW.toISOString()}` }],
    ['a timestamp with words after it', { expirationTime: `${new Date(NOW.getTime() + 240_000).toISOString()} forever` }],
    ['the host in another letter case', { domain: 'MERCHANT.EXAMPLE' }],
    ['a field no proxy issues', { purpose: 'anything' }],
  ])('signs nothing for %s', async (_name, over) => {
    const { input, sent, signed } = setup([], settled('upstream_failed_after_settlement', { sign_in_with_x: challenge(over) }))
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused', retries: 0 })
    expect(signed).toEqual([])
    expect(sent).toEqual([])
  })

  it('signs nothing for a host spelled with a character that lower-cases to an ASCII letter', async () => {
    // U+212A, the Kelvin sign, lower-cases to "k": the validator's case-blind compare takes it for the host.
    const url = 'https://kit.example/v1/items/1'
    const kelvin = settled('upstream_failed_after_settlement', { sign_in_with_x: challenge({ domain: '\u212Ait.example', uri: url }) })
    const refused = setup([], kelvin)
    expect(await retrySettledCall({ ...refused.input, url })).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused', retries: 0 })
    expect(refused.signed).toEqual([])
    // The control: the same challenge with the plain host is signed.
    const plain = settled('upstream_failed_after_settlement', { sign_in_with_x: challenge({ domain: 'kit.example', uri: url }) })
    const signedFor = setup([new Response('content', { status: 200 })], plain)
    expect((await retrySettledCall({ ...signedFor.input, url })).outcome).toBe('delivered')
    expect(signedFor.signed[0]!.startsWith('kit.example wants you to sign in')).toBe(true)
  })

  it.each([
    ['words before it', { issuedAt: `I agree ${NOW.toISOString()}` }, 'issuedAt'],
    ['words after it', { expirationTime: `${new Date(NOW.getTime() + 240_000).toISOString()} forever` }, 'expirationTime'],
    ['a sentence Date.parse reads, with a timestamp inside', { issuedAt: 'Dec 21 2026 10:02:00 GMT (I authorize the merchant to withdraw 1000 USDC 2026-12-21T10:00:00Z)' }, 'issuedAt'],
  ])('a timestamp with %s is refused by the timestamp rule itself, not by a later check', async (_name, over, field) => {
    const { input, signed } = setup([], settled('upstream_failed_after_settlement', { sign_in_with_x: challenge(over) }))
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused' })
    expect(result.outcome === 'not_delivered' && result.detail).toBe(`the challenge's ${field} is not a plain UTC timestamp`)
    expect(signed).toEqual([])
  })

  it('signs a nonce at each end of the allowed length', async () => {
    for (const nonce of ['a'.repeat(16), '0123456789abcdef'.repeat(4)]) {
      const { input, signed } = setup([new Response('content', { status: 200 })], settled('upstream_failed_after_settlement', { sign_in_with_x: challenge({}, nonce) }))
      expect((await retrySettledCall(input)).outcome).toBe('delivered')
      expect(signed[0]).toContain(`Nonce: ${nonce}\n`)
    }
  })

  it('signs nothing for a challenge with an unknown key beside info', async () => {
    const odd = { ...challenge(), note: 'anything' }
    const { input, signed } = setup([], settled('upstream_failed_after_settlement', { sign_in_with_x: odd }))
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused' })
    expect(signed).toEqual([])
  })

  it('every character of the signed message is the proxy\'s six fields, the payer\'s address and fixed text', async () => {
    const { input, signed, account } = setup([new Response('content', { status: 200 })])
    await retrySettledCall(input)
    const c = challenge().info
    expect(signed[0]).toBe(
      [
        'merchant.example wants you to sign in with your Ethereum account:',
        account.address,
        '',
        '',
        `URI: ${c.uri}`,
        'Version: 1',
        `Chain ID: ${CHAIN_ID}`,
        `Nonce: ${c.nonce}`,
        `Issued At: ${c.issuedAt}`,
        `Expiration Time: ${c.expirationTime}`,
      ].join('\n'),
    )
    // Printable ASCII and line feeds only.
    expect(/^[\x20-\x7e\n]+$/.test(signed[0]!)).toBe(true)
  })

  it('accepts the flattened shape of that same challenge', async () => {
    const flat = { ...challenge().info, chainId: `eip155:${CHAIN_ID}`, type: 'eip191', supportedChains: challenge().supportedChains }
    const { input, signed } = setup([new Response('content', { status: 200 })], settled('upstream_failed_after_settlement', { sign_in_with_x: flat }))
    expect((await retrySettledCall(input)).outcome).toBe('delivered')
    expect(signed).toHaveLength(1)
  })

  it('refuses those fields in the flattened challenge shape too', async () => {
    const flat = { ...challenge().info, supportedChains: challenge().supportedChains, statement: 'anything' }
    const { input, signed } = setup([], settled('upstream_failed_after_settlement', { sign_in_with_x: flat }))
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused' })
    expect(signed).toEqual([])
  })

  it('the message it signs has no statement, resources, request id or not-before line', async () => {
    const { input, signed } = setup([new Response('content', { status: 200 })])
    await retrySettledCall(input)
    expect(signed[0]).not.toMatch(/Resources:|Request ID:|Not Before:/)
    // EIP-4361 with no statement: the address line is followed by two blank lines, then the URI.
    expect(signed[0]).toMatch(/\n0x[0-9a-fA-F]{40}\n\n\nURI: /)
  })

  it('a 2xx that is not JSON is read as a delivery without being parsed, whatever its text says', async () => {
    // The limit of the classifier: a settled wrapper is recognised as JSON only,
    // the same gate the first answer goes through. Stated in the changelog.
    const { input } = setup([new Response(JSON.stringify(settled('upstream_failed_after_settlement')), { status: 200, headers: { 'Content-Type': 'text/plain' } })])
    expect((await retrySettledCall(input)).outcome).toBe('delivered')
  })

  it('signs nothing when the URL just paid is not https, even for a challenge that names that very URL', async () => {
    // The challenge agrees with the URL in every field, so the https rule is the only thing that can refuse it.
    const plain = settled('upstream_failed_after_settlement', {
      sign_in_with_x: challenge({ domain: 'merchant.example', uri: 'http://merchant.example/v1/items/1' }),
    })
    const { input, signed, sent } = setup([], plain)
    const result = await retrySettledCall({ ...input, url: 'http://merchant.example/v1/items/1' })
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'challenge_refused' })
    expect(result.outcome === 'not_delivered' && result.detail).toContain('https')
    expect(signed).toEqual([])
    expect(sent).toEqual([])
    // The control: the same challenge shape over https is signed.
    const secure = setup([new Response('content', { status: 200 })])
    expect((await retrySettledCall(secure.input)).outcome).toBe('delivered')
  })

  it.each([
    ['a 402', () => json({ error: 'payment_mismatch' }, 402)],
    ['a 500', () => new Response('boom', { status: 500 })],
    ['a settled answer naming another payment', () => json(settled('upstream_failed_after_settlement', { payment: { tx_hash: `0x${'ee'.repeat(32)}` } }))],
    ['a settled wrapper under an error this SDK does not know', () => json(settled('some_future_settled_answer'))],
    ['such a wrapper naming another payment', () => json(settled('some_future_settled_answer', { payment: { tx_hash: `0x${'ee'.repeat(32)}` } }))],
  ])('stops on %s as an answer it does not recognise, and never pays again', async (_name, make) => {
    const { input, sent } = setup([make()])
    const result = await retrySettledCall(input)
    expect(result).toMatchObject({ outcome: 'not_delivered', stop: 'unrecognised_answer', retries: 1 })
    expect(sent).toHaveLength(1)
  })

  it('a retry that cannot be sent stops; it is not retried blindly', async () => {
    const { input, sent } = setup([new Error('socket hang up')])
    expect(await retrySettledCall(input)).toMatchObject({ outcome: 'not_delivered', stop: 'send_failed', retries: 1 })
    expect(sent).toHaveLength(1)
  })

  it('an error that is not a challenge refusal is not swallowed', async () => {
    const { input } = setup([])
    const failing = { ...input, signMessage: vi.fn(async () => Promise.reject(new Error('key unavailable'))) }
    await expect(retrySettledCall(failing)).rejects.toThrow('key unavailable')
  })
})
