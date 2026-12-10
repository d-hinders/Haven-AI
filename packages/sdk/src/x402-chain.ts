import type { X402PaymentOption, X402PaymentRequired, X402Quote } from './types.js'
import { selectErc7710PaymentOption, selectStandardPaymentOption } from './x402.js'
import { buildX402Quote, chainIdFromNetwork } from './x402-protocol.js'

/**
 * Chain-aware x402 option handling (#5205).
 *
 * The option selectors in `x402.ts` are positional and take no chain: they
 * return the first payable entry, and a payable entry is one on EITHER Base
 * network. A merchant that offers Base and Base Sepolia in one 402 therefore
 * had its first entry selected whichever chain the paying agent is on, and
 * the backend then refused the mismatch at authorize.
 *
 * The fix is to NARROW the challenge to the agent's chain before anything is
 * selected, stored or passed on, rather than to teach each selector a chain.
 * Narrowing is what protects a signer that is already installed: the signer
 * re-selects by position from the challenge stored with the payment, so a
 * stored challenge that carries only entries on the agent's chain is the one
 * form every signer version reads correctly.
 *
 * The network name is mapped to a chain id (`chainIdFromNetwork`), never
 * compared as text: `base` and `eip155:8453` are the same chain.
 */

/** The entries of `accepts` that are on `chainId`. Non-object holes are dropped. */
export function x402OptionsOnChain(
  accepts: X402PaymentOption[],
  chainId: number,
): X402PaymentOption[] {
  if (!Array.isArray(accepts)) return []
  return accepts.filter(
    (opt) =>
      opt !== null &&
      typeof opt === 'object' &&
      typeof opt.network === 'string' &&
      chainIdFromNetwork(opt.network) === chainId,
  )
}

/**
 * The challenge with `accepts` narrowed to `chainId`. Everything else —
 * `resource`, `extensions`, `x402Version` — is the merchant's own object,
 * unchanged. The result can have an empty `accepts`; the caller decides what
 * that means.
 */
export function narrowX402PaymentRequiredToChain(
  paymentRequired: X402PaymentRequired,
  chainId: number,
): X402PaymentRequired {
  return { ...paymentRequired, accepts: x402OptionsOnChain(paymentRequired.accepts, chainId) }
}

function isPayableOption(option: X402PaymentOption): boolean {
  return (
    selectStandardPaymentOption([option]) !== null || selectErc7710PaymentOption([option]) !== null
  )
}

/**
 * The distinct chains on which `accepts` holds an entry Haven could pay, in
 * offer order. More than one means the choice of entry depends on the agent's
 * chain.
 */
export function x402PayableChainIds(accepts: X402PaymentOption[]): number[] {
  const chainIds: number[] = []
  if (!Array.isArray(accepts)) return chainIds
  for (const opt of accepts) {
    if (opt === null || typeof opt !== 'object' || typeof opt.network !== 'string') continue
    const chainId = chainIdFromNetwork(opt.network)
    if (chainId === undefined || chainIds.includes(chainId)) continue
    if (isPayableOption(opt)) chainIds.push(chainId)
  }
  return chainIds
}

/**
 * The quote re-described for an agent on `chainId`: `accepted`, the amounts,
 * `network`, `chainId` and `paymentRequired.accepts` all describe entries on
 * that chain only. `null` when the merchant offers no payable entry there.
 *
 * A quote whose entries are all on `chainId` already is returned as it is,
 * idempotency key included. A narrowed one is rebuilt through
 * `buildX402Quote`, so its key is derived from the narrowed challenge — pass
 * `idempotencyKey` to keep a key the caller chose for the quote. The helper
 * does not infer that from the quote: a derived key carries a time bucket, so
 * comparing keys to tell the two apart can be wrong at a bucket boundary.
 */
export function x402QuoteForChain(
  quote: X402Quote,
  chainId: number,
  idempotencyKey?: string,
): X402Quote | null {
  const narrowed = narrowX402PaymentRequiredToChain(quote.paymentRequired, chainId)
  if (!narrowed.accepts.some(isPayableOption)) return null
  if (narrowed.accepts.length === quote.paymentRequired.accepts.length) return quote
  return buildX402Quote(narrowed, quote.request, idempotencyKey, quote.mcpTransport)
}
