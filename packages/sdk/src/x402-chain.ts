import {
  HavenApiError,
  type X402PaymentOption,
  type X402PaymentRequired,
  type X402Quote,
} from './types.js'
import { selectErc7710PaymentOption, selectStandardPaymentOption } from './x402.js'
import { buildX402Quote, chainIdFromNetwork } from './x402-protocol.js'

/**
 * Chain-aware x402 option handling (#5205, #5207).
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
 *
 * #5207 moved the DECISION here from the hosted server's
 * `tools/support/cap-price.ts`, because three surfaces now make it — the
 * hosted tools, the published local `@haven_ai/mcp` tools and the SDK client's
 * own pay methods — and only the SDK is importable by all three. The hosted
 * functions are thin wrappers that re-shape the typed refusal into a
 * `HostedToolError`; the decision table and the refusal text exist once, here.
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

// ── #5205/#5207: the option on the AGENT'S chain ────────────────────────────

/** Haven's own names for the chains it settles on. Nothing else is ever echoed. */
const HAVEN_CHAIN_NAMES: Readonly<Record<number, string>> = {
  8453: 'Base (eip155:8453)',
  84532: 'Base Sepolia (eip155:84532)',
}

/**
 * What the merchant offers, in Haven's vocabulary only. A network string in a
 * 402 is merchant-controlled text and the refusal is read by an agent, so a
 * network Haven does not recognise is COUNTED, never quoted.
 */
function offeredNetworksPhrase(accepts: X402PaymentOption[]): string {
  const entries = Array.isArray(accepts) ? accepts : []
  const known = x402PayableChainIds(entries).filter((id) => HAVEN_CHAIN_NAMES[id] !== undefined)
  const onKnown = known.reduce((n, id) => n + x402OptionsOnChain(entries, id).length, 0)
  const other = entries.filter((opt) => opt !== null && typeof opt === 'object').length - onKnown
  const parts = [
    ...(known.length > 0 ? [known.map((id) => HAVEN_CHAIN_NAMES[id]).join(' and ')] : []),
    ...(other > 0 ? [`${other} other option${other === 1 ? '' : 's'} Haven cannot pay`] : []),
  ]
  return parts.length > 0 ? parts.join(', plus ') : 'no network Haven can pay on'
}

/**
 * The two refusal codes {@link challengeOnAgentChain} and
 * {@link quoteOnAgentChain} raise, carried on {@link X402AgentChainError}.
 * Exported so a surface whose result is a quote rather than a tool failure
 * (`haven_quote_x402`) can recognise them and answer in its own shape.
 */
export const AGENT_CHAIN_REFUSAL_CODES = {
  noOptionOnAgentChain: 'X402_NO_OPTION_ON_AGENT_CHAIN',
  agentChainUnknown: 'X402_AGENT_CHAIN_UNKNOWN',
} as const

export type AgentChainRefusalCode =
  (typeof AGENT_CHAIN_REFUSAL_CODES)[keyof typeof AGENT_CHAIN_REFUSAL_CODES]

/**
 * The typed refusal for a chain decision that cannot be made (#5207).
 *
 * A `HavenApiError` so every existing consumer of the SDK's error family
 * already handles it, with `code` carrying the refusal code rather than the
 * generic `API_ERROR` — the code is what a surface answers with, and a caller
 * that had to read a second field to find it would be one more place for the
 * two surfaces to disagree. `statusCode` is 400 for "no option on the agent's
 * chain" (the merchant's offer cannot be paid by this agent) and 503 for
 * "agent unreadable" (a read failed; one retry is worth it).
 *
 * The message names only Haven's own networks and echoes no merchant text.
 */
export class X402AgentChainError extends HavenApiError {
  override readonly code: AgentChainRefusalCode

  constructor(code: AgentChainRefusalCode, message: string, statusCode: number) {
    super(message, statusCode, { code })
    this.code = code
    this.name = 'X402AgentChainError'
  }
}

function noOptionOnAgentChain(
  accepts: X402PaymentOption[],
  agentChainId: number,
): X402AgentChainError {
  const agentChain = HAVEN_CHAIN_NAMES[agentChainId] ?? `chain ${agentChainId}`
  return new X402AgentChainError(
    AGENT_CHAIN_REFUSAL_CODES.noOptionOnAgentChain,
    `This merchant offers no payment option on the agent's network. The agent's account is on ` +
      `${agentChain}; the merchant offers ${offeredNetworksPhrase(accepts)}. ` +
      'An agent pays only on the network its account is on, so this purchase cannot be made by ' +
      'this agent. No payment intent was created and no funds moved. Tell the user; do not ' +
      're-quote or pay.',
    400,
  )
}

function agentChainUnknown(): X402AgentChainError {
  return new X402AgentChainError(
    AGENT_CHAIN_REFUSAL_CODES.agentChainUnknown,
    'This merchant offers payment options on more than one network, and the agent could not ' +
      'be read from Haven, so the network this agent pays on is unknown. Haven refuses rather ' +
      'than pick an option on a guess. No payment intent was created and no funds moved. ' +
      'Re-call this tool once with the same arguments; if it fails again, tell the user.',
    503,
  )
}

/**
 * The only thing the chain decision needs from an agent record: its chain.
 *
 * Structural rather than `HavenAgent` so every surface can pass what it
 * actually holds — the SDK's erc7710 path reads the account through a narrow
 * `RailReader`, and the hosted tools hold the full record. An agent that was
 * not read, or one whose record carries no numeric chain (an older backend),
 * is the same unknown case.
 */
export type AgentChainSource = { chainId?: number }

/**
 * The agent's chain when Haven actually knows it. An agent that was not read,
 * or one whose record carries no numeric chain (an older backend), is the
 * same case: the chain is unknown, and it is never compared as `undefined`.
 */
export function knownAgentChainId(agent: AgentChainSource | undefined): number | undefined {
  const chainId: unknown = agent?.chainId
  return typeof chainId === 'number' && Number.isInteger(chainId) ? chainId : undefined
}

/**
 * #5205 — the challenge narrowed to the AGENT'S chain, before anything is
 * selected, capped, stored or passed to the SDK.
 *
 * The SDK selectors are positional and chain-blind, and so are
 * `createX402Intent`, `prepareX402Erc7710` and the edge signer, each of which
 * re-selects from the challenge it is handed. Narrowing here is the one place
 * that makes all of them land on the same entry: a challenge that carries
 * only entries on the agent's chain cannot be mis-selected by position, by
 * this server or by a signer that was installed before the fix.
 *
 * - Agent known: entries on other chains are dropped. No payable entry left
 *   is a refusal that names the cause (`X402_NO_OPTION_ON_AGENT_CHAIN`) —
 *   never the generic "no compatible payment option", which blames the asset.
 * - Agent unknown (the read failed): a single-chain challenge passes through
 *   unchanged, as before. A challenge spanning more than one payable chain is
 *   refused (`X402_AGENT_CHAIN_UNKNOWN`) with one retry, never guessed — the
 *   first entry is right for one of the two networks only.
 */
export function challengeOnAgentChain(
  paymentRequired: X402PaymentRequired,
  agent: AgentChainSource | undefined,
): X402PaymentRequired {
  const payableChainIds = x402PayableChainIds(paymentRequired.accepts)
  const agentChainId = knownAgentChainId(agent)
  if (agentChainId === undefined) {
    if (payableChainIds.length > 1) throw agentChainUnknown()
    return paymentRequired
  }
  // Nothing payable on ANY chain is not a chain question: leave the challenge
  // as it is so the caller's own no-compatible-option refusal names the cause.
  if (payableChainIds.length === 0) return paymentRequired
  if (!payableChainIds.includes(agentChainId)) {
    throw noOptionOnAgentChain(paymentRequired.accepts, agentChainId)
  }
  return narrowX402PaymentRequiredToChain(paymentRequired, agentChainId)
}

/**
 * #5205 — the quote re-described for the AGENT'S chain: `accepted`, the
 * amounts, `network`, `chainId` and `paymentRequired.accepts` describe entries
 * on that chain only. Same two refusals as {@link challengeOnAgentChain}; the
 * quote-time budget pre-check, the prefilled cap and the settlement prediction
 * all read the quote this returns, which is why a chain mismatch can no
 * longer reach them as a silent skip.
 *
 * `idempotencyKey` (#5207) is passed through to {@link x402QuoteForChain} so a
 * caller that already resolved a key for this quote keeps it across the
 * rebuild — `payX402Quote` does, because the key it attaches to the resume
 * state must be the one the payment was created under.
 */
export function quoteOnAgentChain(
  quote: X402Quote,
  agent: AgentChainSource | undefined,
  idempotencyKey?: string,
): X402Quote {
  const payableChainIds = x402PayableChainIds(quote.paymentRequired.accepts)
  const agentChainId = knownAgentChainId(agent)
  if (agentChainId === undefined) {
    if (payableChainIds.length > 1) throw agentChainUnknown()
    return quote
  }
  // Nothing payable on ANY chain is not a chain question (see above).
  if (payableChainIds.length === 0) return quote
  const onChain = x402QuoteForChain(quote, agentChainId, idempotencyKey)
  if (!onChain) throw noOptionOnAgentChain(quote.paymentRequired.accepts, agentChainId)
  return onChain
}

/**
 * #5207 — the challenge narrowed to the chain a payment was FUNDED on, for a
 * resume. A resume must not read the agent: the money has already moved, and
 * the funded payment's own chain is the only authority on which entry its
 * header may be built from. `undefined` (an older backend that sends no
 * `chainId`) leaves the challenge as it is, so the caller's existing
 * `assertCanResumeX402` check still decides.
 */
export function challengeOnFundedChain(
  paymentRequired: X402PaymentRequired,
  fundedChainId: number | undefined,
): X402PaymentRequired {
  if (fundedChainId === undefined) return paymentRequired
  return narrowX402PaymentRequiredToChain(paymentRequired, fundedChainId)
}
