/**
 * #4989: the shared payment checks name the field a payment got wrong, and
 * carry the refusal code as structured data. The messages stay byte-identical,
 * so the demo merchant's answers do not change.
 */
import { describe, expect, it } from 'vitest'
import type { PaymentRequired, PaymentRequirements } from '@x402/core/types'
import {
  PaymentError,
  MAX_TIMEOUT_SECONDS,
  MAX_WINDOW_SLACK_SECONDS,
  assertCdpWindowSearchable,
  assertPaymentOptionMatches,
  parseExactEvmPayload,
  selectQuotedPaymentOption,
  type PaymentAsset,
} from './payment-checks.js'
import { CDP_ACCEPTANCE_BOUND_SECONDS, CDP_MAX_AUTHORIZATION_WINDOW_SECONDS } from './cdp.js'

const SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const PAY_TO = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const OTHER_ADDRESS = '0x0000000000000000000000000000000000000001'

const ASSET: PaymentAsset = {
  chainId: 84532,
  network: 'eip155:84532',
  usdcAddress: SEPOLIA_USDC,
  usdcDomainName: 'USDC',
  usdcDomainVersion: '2',
}

function option(over: Record<string, unknown> = {}): PaymentRequirements {
  return {
    scheme: 'exact',
    network: 'eip155:84532',
    amount: '10000',
    payTo: PAY_TO,
    maxTimeoutSeconds: 300,
    asset: SEPOLIA_USDC,
    extra: { name: 'USDC', version: '2' },
    ...over,
  } as PaymentRequirements
}

function challenge(accepts: PaymentRequirements[]): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url: 'https://merchant.example/v1/chat', description: 'One call.', mimeType: 'application/json' },
    accepts,
  } as PaymentRequired
}

/** The shared sentence, pinned: #4989 adds fields, never words. */
const MISMATCH_MESSAGE = 'Payment accepted option does not match a quoted settlement method'

describe('#4989: selectQuotedPaymentOption names the differing field', () => {
  it('names accepted.amount on a single-option challenge, and keeps the message byte-identical', () => {
    const quoted = option()
    const accepted = option({ amount: '1' })
    let thrown: unknown
    try {
      selectQuotedPaymentOption(accepted, challenge([quoted]))
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(PaymentError)
    const err = thrown as PaymentError
    expect(err.message).toBe(MISMATCH_MESSAGE)
    expect(err.code).toBe('payment_mismatch')
    expect(err.field).toBe('accepted.amount')
    expect(err.expected).toBe('10000')
    expect(err.next).toContain('accepted.amount')
  })

  it('names accepted.payTo, accepted.asset and accepted.maxTimeoutSeconds on a single-option challenge', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ payTo: OTHER_ADDRESS }, 'accepted.payTo'],
      [{ asset: OTHER_ADDRESS }, 'accepted.asset'],
      [{ maxTimeoutSeconds: 299 }, 'accepted.maxTimeoutSeconds'],
    ]
    for (const [over, field] of cases) {
      const err = (() => {
        try {
          selectQuotedPaymentOption(option(over), challenge([option()]))
        } catch (e) {
          return e as PaymentError
        }
        throw new Error('expected a refusal')
      })()
      expect(err.field, field).toBe(field)
      expect(err.code).toBe('payment_mismatch')
    }
  })

  it('names accepted.network and accepted.extra.assetTransferMethod on a single-option challenge', () => {
    const network = (() => {
      try {
        selectQuotedPaymentOption(option({ network: 'eip155:8453' }), challenge([option()]))
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(network.field).toBe('accepted.network')
    expect(network.expected).toBe('eip155:84532')

    const method = (() => {
      try {
        selectQuotedPaymentOption(option({ extra: { name: 'USDC', version: '2', assetTransferMethod: 'erc7710' } }), challenge([option()]))
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(method.field).toBe('accepted.extra.assetTransferMethod')
    expect(method.expected).toBe('eip3009')
  })

  it('names a field when exactly one of several options shares the payment\'s method, scheme and network', () => {
    const eip3009 = option()
    const erc7710 = option({ extra: { name: 'USDC', version: '2', assetTransferMethod: 'erc7710' } })
    const err = (() => {
      try {
        selectQuotedPaymentOption(option({ amount: '1' }), challenge([eip3009, erc7710]))
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.field).toBe('accepted.amount')
    expect(err.expected).toBe('10000')
  })

  it('names no field when several options exist and none shares the payment\'s method, scheme and network', () => {
    const eip3009 = option()
    const erc7710 = option({ extra: { name: 'USDC', version: '2', assetTransferMethod: 'erc7710' } })
    const err = (() => {
      try {
        selectQuotedPaymentOption(option({ network: 'eip155:8453' }), challenge([eip3009, erc7710]))
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.message).toBe(MISMATCH_MESSAGE)
    expect(err.code).toBe('payment_mismatch')
    expect(err.field).toBeUndefined()
  })

  it('names no field when two options share the payment\'s method, scheme and network', () => {
    const first = option({ amount: '10000' })
    const second = option({ amount: '20000' })
    const err = (() => {
      try {
        selectQuotedPaymentOption(option({ amount: '1' }), challenge([first, second]))
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.field).toBeUndefined()
  })
})

describe('#4989: parseExactEvmPayload names the missing field', () => {
  it('a payload that is not an object is a PaymentError naming payload, not a TypeError', () => {
    const err = (() => {
      try {
        parseExactEvmPayload(undefined)
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err).toBeInstanceOf(PaymentError)
    expect(err.message).toBe('Invalid payment header: missing the payload object')
    expect(err.code).toBe('payment_invalid')
    expect(err.field).toBe('payload')
  })

  it('a payload without an authorization names payload.authorization', () => {
    const err = (() => {
      try {
        parseExactEvmPayload({ signature: `0x${'ab'.repeat(65)}` })
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.message).toBe('Invalid payment header: missing EIP-3009 authorization')
    expect(err.field).toBe('payload.authorization')
  })

  it('a payload without a signature names payload.signature', () => {
    const err = (() => {
      try {
        parseExactEvmPayload({ authorization: { from: PAY_TO, to: PAY_TO, value: '1', validAfter: '0', validBefore: '1', nonce: `0x${'0'.repeat(64)}` } })
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.message).toBe('Invalid payment header: missing EIP-3009 signature')
    expect(err.field).toBe('payload.signature')
  })
})

describe('#4989: assertPaymentOptionMatches carries the code and the field', () => {
  it('a wrong recipient is payment_mismatch naming accepted.payTo, with the message unchanged', () => {
    const err = (() => {
      try {
        assertPaymentOptionMatches(option({ payTo: OTHER_ADDRESS }), option(), PAY_TO as `0x${string}`, 10000n, 'eip3009', ASSET)
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.message).toBe('Payment accepted option does not match merchant recipient')
    expect(err.code).toBe('payment_mismatch')
    expect(err.field).toBe('accepted.payTo')
    expect(err.expected).toBe(PAY_TO)
  })

  it('a wrong amount is payment_mismatch naming accepted.amount', () => {
    const err = (() => {
      try {
        assertPaymentOptionMatches(option({ amount: '1' }), option(), PAY_TO as `0x${string}`, 10000n, 'eip3009', ASSET)
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.message).toBe('Payment amount does not match: expected 10000, got 1')
    expect(err.code).toBe('payment_mismatch')
    expect(err.field).toBe('accepted.amount')
  })

  it('missing USDC domain metadata keeps payment_invalid, its code before #4989, and still names accepted.extra', () => {
    // The pre-#4989 `localCheckError` regex did not match this message, so the
    // refusal answered `payment_invalid`. #4989 scopes the code migration to
    // the sites that regex matched; this one keeps its code.
    const err = (() => {
      try {
        assertPaymentOptionMatches(
          option({ extra: { name: 'USDC', version: '1' } }),
          option(),
          PAY_TO as `0x${string}`,
          10000n,
          'eip3009',
          ASSET,
        )
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    expect(err.message).toBe('Payment accepted option is missing the expected USDC domain metadata')
    expect(err.code).toBe('payment_invalid')
    expect(err.field).toBe('accepted.extra')
    expect(err.expected).toEqual({ name: 'USDC', version: '2' })
  })
})

describe('#5131: the window refusal names the field, the limit and the fix', () => {
  it('a window longer than the search can cover carries field, expected and next, and no code', () => {
    const err = (() => {
      try {
        // x402's v2 EVM client signs `validAfter: "0"`, so the window is the
        // whole unix epoch up to `validBefore`.
        assertCdpWindowSearchable({ validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 300) })
      } catch (e) {
        return e as PaymentError
      }
      throw new Error('expected a refusal')
    })()
    // The message is unchanged: the demo merchant builds its body from it.
    expect(err.message).toBe(
      `Payment authorization validity window is longer than ${CDP_MAX_AUTHORIZATION_WINDOW_SECONDS} s ` +
        '(validBefore - validAfter); sign it with a validAfter close to now.',
    )
    expect(err.field).toBe('payload.authorization.validAfter')
    expect(err.expected).toBe(CDP_MAX_AUTHORIZATION_WINDOW_SECONDS)
    expect(err.next).toBe(
      `Sign the authorization with a validAfter close to now, so validBefore - validAfter is at most ${CDP_MAX_AUTHORIZATION_WINDOW_SECONDS} s.`,
    )
    // No code: the proxy's answer stays `payment_invalid`.
    expect(err.code).toBeUndefined()
  })

  it('a window exactly at the limit is accepted, and one second longer is refused', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(() =>
      assertCdpWindowSearchable({ validAfter: String(now), validBefore: String(now + CDP_MAX_AUTHORIZATION_WINDOW_SECONDS) }),
    ).not.toThrow()
    expect(() =>
      assertCdpWindowSearchable({ validAfter: String(now), validBefore: String(now + CDP_MAX_AUTHORIZATION_WINDOW_SECONDS + 1) }),
    ).toThrow(PaymentError)
  })
})

describe('#5132: the window check measures the range the search will cover', () => {
  it('the acceptance bound is the forward validity the core already enforces', () => {
    expect(CDP_ACCEPTANCE_BOUND_SECONDS).toBe(BigInt(MAX_TIMEOUT_SECONDS + MAX_WINDOW_SLACK_SECONDS))
  })

  it("x402's v2 client window (validAfter 0) passes when the merchant bounds the search", () => {
    const now = Math.floor(Date.now() / 1000)
    const authorization = { validAfter: '0', validBefore: String(now + MAX_TIMEOUT_SECONDS) }
    // The demo merchant's rule still refuses it.
    expect(() => assertCdpWindowSearchable(authorization)).toThrow(PaymentError)
    // The kit's rule does not: the range it searches is the bound.
    expect(() => assertCdpWindowSearchable(authorization, { acceptanceBoundSeconds: CDP_ACCEPTANCE_BOUND_SECONDS })).not.toThrow()
  })

  it('a validAfter later than validBefore - bound is checked exactly as before', () => {
    const now = Math.floor(Date.now() / 1000)
    const authorization = { validAfter: String(now - 60), validBefore: String(now + MAX_TIMEOUT_SECONDS) }
    expect(() => assertCdpWindowSearchable(authorization, { acceptanceBoundSeconds: CDP_ACCEPTANCE_BOUND_SECONDS })).not.toThrow()
    // The bound is the later start, so the range is the bound whatever validAfter says.
    const long = { validAfter: String(now - CDP_MAX_AUTHORIZATION_WINDOW_SECONDS - 1), validBefore: String(now) }
    expect(() => assertCdpWindowSearchable(long, { acceptanceBoundSeconds: CDP_ACCEPTANCE_BOUND_SECONDS })).not.toThrow()
    expect(() => assertCdpWindowSearchable(long)).toThrow(PaymentError)
  })
})
