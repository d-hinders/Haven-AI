import {
  HavenSigningError,
  HavenSiwxChallengeError,
  AgentPaymentNextAction,
  SIWX_REFUSED,
  validateSiwxChallenge as validateSiwxChallengeCore,
  type NextStep,
  type ValidatedSiwxChallenge,
} from '@haven_ai/sdk/edge'
import { signerRefusalStep } from './next-step.js'

/**
 * #3728: x402 Sign-In-With-X (SIWX) for the delegate EOA — phase 1.
 *
 * The signer answers a merchant's `sign-in-with-x` challenge (CAIP-122, the
 * EVM message format is EIP-4361) with a signature from the delegate key. The
 * invariant that makes this safe on a key that also authorises payments:
 *
 * 1. The signer composes the EIP-4361 message ITSELF, from challenge fields
 *    that have passed the grammar validation below — it never signs a
 *    caller-supplied message, hash or byte string. The address in the message
 *    is read from the key, never from the challenge.
 * 2. Every relayed field is checked against EIP-4361 grammar (single line, a
 *    valid authority / absolute URI, an alphanumeric nonce), so no line break
 *    can be smuggled through a relayed field into the composed message. A
 *    composed message therefore always begins with
 *    `<domain> wants you to sign in with your Ethereum account:` and can
 *    neither equal nor parse as Haven's other EIP-191 message formats (the
 *    connect setup proof `Haven Connect Agent 2…`, the receipt-drop
 *    `haven:receipt-drop…`) — no cross-protocol replay into Haven.
 * 3. The signed domain and URI are pinned to the URL the agent is actually
 *    calling, so a signature minted for one merchant is worthless at another.
 *
 * Composition is a byte-exact template of the reference client's message
 * builder — `@x402/extensions/sign-in-with-x` `createSIWxMessage`, which goes
 * through `@signinwithethereum/siwe`'s `SiweMessage.prepareMessage()` — pinned
 * byte-for-byte by `siwx.test.ts` against `@x402/extensions` at the pinned
 * devDependency version. viem's `createSiweMessage` was rejected as the
 * composer: it routes `issuedAt`/`expirationTime` through `Date.toISOString()`,
 * which rewrites the challenge's exact string (e.g. `…T11:00:00Z` becomes
 * `…T11:00:00.000Z`) and breaks byte-identity with what the verifier rebuilds.
 */


/**
 * Structured refusal for a `haven_sign_siwx` call whose challenge fails any
 * check below. Modelled on `HavenBareHashRefusedError` (#3169): a named code,
 * a `next_action`, a typed next step. No signature is produced and no audit
 * entry is written — the tool refuses before anything is signed.
 */
export class HavenSiwxRefusedError extends HavenSigningError {
  declare readonly code: typeof SIWX_REFUSED
  readonly next_action = AgentPaymentNextAction.StopAndTellUser
  readonly step: NextStep

  constructor(message: string) {
    super(message)
    ;(this as { code: string }).code = SIWX_REFUSED
    this.name = 'HavenSiwxRefusedError'
    this.step = signerRefusalStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason:
        'check the 402 sign-in-with-x challenge and the URL against the refusal above, then call haven_sign_siwx again with corrected inputs — a challenge that fails validation is never signed',
    })
  }
}

// #5199: the validator and the composer live in the SDK now
// (`packages/sdk/src/siwx.ts`), moved there unchanged so the SDK's own paid
// request and this signer share ONE of each. What stays here is what is the
// signer's: its refusal class, with the tool's next step.
export {
  SIWX_CLOCK_SKEW_SECONDS,
  SIWX_MAX_AGE_SECONDS,
  SIWX_REFUSED,
  buildSiwxPayload,
  composeSiwxMessage,
  encodeSiwxHeader,
} from '@haven_ai/sdk/edge'
export type { SiwxChainEntry, ValidatedSiwxChallenge } from '@haven_ai/sdk/edge'

/**
 * Validate the merchant's `sign-in-with-x` challenge against the URL being
 * called and this signer's credential chain. The checks are the SDK's
 * (`validateSiwxChallenge` there); a refusal is rethrown as this package's
 * `HavenSiwxRefusedError`, with the same message.
 */
export function validateSiwxChallenge(input: {
  url: string
  challenge: unknown
  /** The credential chain id (Base 8453 prod, Base Sepolia 84532 dev/QA); undefined when the credential carries none. */
  chainId: number | undefined
  now?: Date
}): ValidatedSiwxChallenge {
  try {
    return validateSiwxChallengeCore(input)
  } catch (err) {
    if (err instanceof HavenSiwxChallengeError) throw new HavenSiwxRefusedError(err.message)
    throw err
  }
}
