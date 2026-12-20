/**
 * x402 version 1 beside version 2 (#5161). A deployment setting, `X402_V1`,
 * off by default; nothing in this file runs for a deployment that does not
 * turn it on.
 *
 * What a version 1 exchange is, where it differs from version 2. Read from
 * x402's version 1 specification (sections 5.1 to 5.3,
 * https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v1.md,
 * read 2026-12-20; it gives the body, the option and the payload, and does not
 * name the two headers) and from the packages the lockfile pins: `@x402/core` 2.29.0 (`PaymentRequiredV1`,
 * `PaymentRequirementsV1`, `PaymentPayloadV1`, and the HTTP client's
 * `getPaymentRequiredResponse`) and the legacy `x402` 1.2.0
 * (`PaymentRequirementsSchema`, `createPaymentHeader`).
 *
 * - The challenge is the 402's JSON body, `{ x402Version: 1, accepts: [...] }`.
 *   Version 2 carries it in the `PAYMENT-REQUIRED` header.
 * - An option carries `maxAmountRequired` where version 2 has `amount`, the
 *   resource inside the option (`resource`, `description`, `mimeType`), and a
 *   network NAME (`base-sepolia`) where version 2 has a CAIP-2 id.
 * - The payment arrives in `X-PAYMENT` as
 *   `{ x402Version: 1, scheme, network, payload }`. It echoes no `accepted`
 *   option and names no resource.
 * - The settlement goes back in `X-PAYMENT-RESPONSE`, with the network name.
 *
 * One body cannot hold both challenges: the legacy `x402` package's schema
 * refuses a version 2 entry of `accepts`, and its fetch wrapper parses every
 * entry (`x402-fetch` 1.1.0, read from its published source, not run here). So with the setting on, the
 * body of a 402 is the version 1 challenge, and the `PAYMENT-REQUIRED` header
 * keeps the version 2 challenge unchanged.
 *
 * How a version 1 payment is checked. Its envelope is compared with the
 * version 1 option this deployment issues for the same request (scheme and
 * network name, and no other field allowed). It is then given the one option
 * the kit quoted and handed to the SAME checks a version 2 payment passes:
 * the signature over the authorization on this deployment's chain and USDC
 * contract, the receiver, the amount, the validity window, the nonce, and
 * every facilitator and chain step after them. Nothing a version 2 payment
 * must pass is skipped. Two version 2 checks compare what the client echoed
 * (`accepted`, `resource.url`) with what was quoted; a version 1 client echoes
 * neither, and neither is signed in either version, so there is nothing of the
 * client's to compare and the quoted values are used.
 */
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from '@x402/core/types'
import { PaymentError } from '@haven_ai/merchant-payments'

/** The version 1 name of each network the kit knows, by CAIP-2 id. */
const V1_NETWORK_NAMES: Readonly<Record<string, string>> = {
  'eip155:8453': 'base',
  'eip155:84532': 'base-sepolia',
}

/** The version 1 name of a network, or undefined when version 1 has none for it. */
export function v1NetworkName(network: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(V1_NETWORK_NAMES, network) ? V1_NETWORK_NAMES[network] : undefined
}

/** One option of a version 1 challenge (`PaymentRequirementsV1`). */
export interface V1Option {
  scheme: string
  network: string
  maxAmountRequired: string
  resource: string
  description: string
  mimeType: string
  payTo: string
  maxTimeoutSeconds: number
  asset: string
  extra: Record<string, unknown>
}

function v1Option(option: PaymentRequirements, challenge: PaymentRequired): V1Option {
  const network = v1NetworkName(option.network)
  if (network === undefined) throw new Error(`x402 version 1 has no name for the network ${option.network}`)
  return {
    scheme: option.scheme,
    network,
    maxAmountRequired: option.amount,
    resource: challenge.resource.url,
    description: challenge.resource.description ?? '',
    mimeType: challenge.resource.mimeType ?? 'application/json',
    payTo: option.payTo,
    maxTimeoutSeconds: option.maxTimeoutSeconds,
    asset: option.asset,
    extra: { ...(option.extra ?? {}) },
  }
}

/** The version 1 challenge that says what the version 2 challenge says. */
export function buildV1Challenge(challenge: PaymentRequired): { x402Version: 1; accepts: V1Option[] } {
  return { x402Version: 1, accepts: challenge.accepts.map((option) => v1Option(option, challenge)) }
}

/**
 * A 402 body for a deployment with version 1 on: `error` and `message` first,
 * like every other 402 of the kit, then the version 1 challenge.
 */
export function refusalWithV1Challenge(
  error: string,
  message: string,
  challenge: PaymentRequired,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { error, message, ...extra, ...buildV1Challenge(challenge) }
}

/** Whether a decoded payment header declares version 1. */
export function isV1Payment(payload: unknown): boolean {
  return typeof payload === 'object' && payload !== null && (payload as { x402Version?: unknown }).x402Version === 1
}

const V1_ENVELOPE_KEYS = ['x402Version', 'scheme', 'network', 'payload']

/**
 * Check a version 1 payment's envelope against the version 1 option this
 * deployment issues, and return it in the shape the payment checks read: the
 * quoted option as `accepted`, the quoted resource, and the client's own
 * signed payload untouched. Throws a `PaymentError` the handler answers 402
 * with; nothing is verified or settled before it returns.
 */
export function normalizeV1Payment(payload: unknown, challenge: PaymentRequired): PaymentPayload {
  const envelope = payload as Record<string, unknown>
  const unknown = Object.keys(envelope).filter((key) => !V1_ENVELOPE_KEYS.includes(key))
  if (unknown.length > 0) {
    throw new PaymentError(
      `Invalid payment header: a version 1 payment carries x402Version, scheme, network and payload only (also found: ${unknown.slice(0, 5).join(', ')})`,
      undefined,
      {
        code: 'payment_invalid',
        field: unknown[0],
        next: 'Send a version 1 payment with x402Version, scheme, network and payload, or a version 2 payment in PAYMENT-SIGNATURE.',
      },
    )
  }
  // The kit issues one option per product. More than one would make "the option
  // the client was given" ambiguous for a payment that echoes none.
  if (challenge.accepts.length !== 1) throw new Error('a version 1 payment needs exactly one quoted option')
  const quoted = challenge.accepts[0]!
  const offered = v1Option(quoted, challenge)
  if (envelope.scheme !== offered.scheme) {
    throw new PaymentError(`Unsupported x402 scheme: ${String(envelope.scheme)}`, undefined, {
      code: 'payment_mismatch',
      field: 'scheme',
      expected: offered.scheme,
      next: 'Send the scheme of the option in the challenge.',
    })
  }
  if (envelope.network !== offered.network) {
    throw new PaymentError(`Unsupported x402 network: ${String(envelope.network)}`, undefined, {
      code: 'payment_mismatch',
      field: 'network',
      expected: offered.network,
      next: 'Send the network of the option in the challenge.',
    })
  }
  return {
    x402Version: 2,
    resource: challenge.resource,
    accepted: quoted,
    payload: envelope.payload as PaymentPayload['payload'],
  }
}

/**
 * The `X-PAYMENT-RESPONSE` value for a settled version 1 payment: base64 JSON
 * with the network's version 1 name, which the legacy package's
 * `SettleResponseSchema` requires (it refuses a CAIP-2 id).
 */
export function encodeV1PaymentResponse(settlement: { transaction: string; network: string; payer: string }): string {
  const network = v1NetworkName(settlement.network)
  if (network === undefined) throw new Error(`x402 version 1 has no name for the network ${settlement.network}`)
  return Buffer.from(
    JSON.stringify({ success: true, transaction: settlement.transaction, network, payer: settlement.payer }),
    'utf8',
  ).toString('base64')
}
