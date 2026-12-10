/**
 * Shared hosted-MCP support — selected-option cap and price selection.
 *
 * Extracted VERBATIM from `tools.ts` by #2808 (behavior-preserving move; the
 * doc comments are the load-bearing record of why this shape exists, so they
 * moved with the code). Three callers across planned capability slices
 * (#2809–#2812) read these: the cap contract spans multiple slices, so it
 * belongs in shared support, never copied per-capability.
 *
 * One-direction dependencies: this module imports only the SDK and
 * `../errors.js` (HostedToolError). It never imports a capability module.
 */
import {
  AgentPaymentFailureCode,
  AgentPaymentNextAction,
  AgentPaymentWarningCode,
  HavenApiError,
  resolveTokenFromAddress,
  selectErc7710PaymentOption,
  selectX402SettlementScheme,
  narrowX402PaymentRequiredToChain,
  x402AuthorizationAmount,
  x402OptionsOnChain,
  x402PayableChainIds,
  x402QuoteForChain,
  type AgentPaymentWarning,
  type HavenAgent,
  type X402PaymentOption,
  type X402PaymentRequired,
  type X402Quote,
} from '@haven_ai/sdk'
import { HostedToolError } from './errors.js'
import { refusalNextStep } from './guidance.js'

/**
 * #1351: how the caller expressed this purchase's pre-funding cap.
 *
 * `max_amount` is atomic units of the merchant's asset; `max_amount_human` is
 * the same cap written the way a user says it ("1" = 1 USDC). They differ by
 * 10^decimals, so an agent that means "no more than 1 USDC" and writes
 * `max_amount: "1"` has asked for a cap of 0.000001 USDC — the schema accepted
 * it, and #1275's guard compared it faithfully. Nothing overspends from that
 * mistake (it fails closed, too tight), but the agent cannot buy anything and
 * has no signal why. The fix is a field whose NAME carries the unit.
 */
export type MaxAmountCap =
  | { kind: 'none' }
  | { kind: 'atomic'; value: string }
  | { kind: 'human'; value: string }

/**
 * #3423 item 3 (review round 1, D5): moved above the JSDoc it was separated
 * from — this helper's only caller is `assertWithinMaxAmount` immediately
 * below. The PRICE_EXCEEDS_MAX message used to mix units — the authorized
 * side was atomic-only, the cap side was half human (the cap label), and a
 * single trailing "(TOKEN, atomic units)" was stapled onto a sentence that
 * was not atomic-only. When `decimals` is known (the asset is in Haven's
 * token registry — `resolveTokenFromAddress` in `priceSelectedOption` below
 * resolves it from the merchant's 402 `accepts[]` entry; an asset Haven does
 * not recognise leaves it `null`, so "known" is not "always"), state BOTH
 * sides in whole tokens, with the atomic figure in parentheses, and never say
 * "atomic units" at all. When `decimals` is unknown, fall back to the old
 * atomic-only phrasing, with "atomic units" appearing exactly once.
 */
function priceExceedsMaxMessage(input: {
  authorizedAtomic: string
  maxAmount: string
  token: string | undefined
  capLabel: string | undefined
  decimals: number | null
}): string {
  const { authorizedAtomic, maxAmount, token, capLabel, decimals } = input
  if (decimals === null) {
    const unit = token ? `${token}, atomic units` : 'atomic units'
    const capText = capLabel ? `${capLabel} (= ${maxAmount} atomic)` : `max_amount ${maxAmount}`
    return (
      `Authorized amount ${authorizedAtomic} exceeds ${capText} (${unit}); ` +
      `this is the ceiling the merchant can settle at. No funds were moved. ` +
      `Confirm the higher amount with the user before retrying with a larger cap.`
    )
  }
  const tokenLabel = token ?? 'the merchant asset'
  const priceHuman = atomicToDisplay(authorizedAtomic, decimals)
  const capHuman = atomicToDisplay(maxAmount, decimals)
  // A human-spelled cap (max_amount_human) states the cap in tokens first,
  // with the atomic figure as the parenthetical; a bare max_amount (atomic)
  // cap states the atomic figure the caller actually sent first instead.
  const capText = capLabel
    ? `your cap ${capHuman} ${tokenLabel} (${maxAmount} atomic)`
    : `your cap max_amount ${maxAmount} (${capHuman} ${tokenLabel})`
  return (
    `Price ${priceHuman} ${tokenLabel} (${authorizedAtomic} atomic) exceeds ${capText}; ` +
    `this is the ceiling the merchant can settle at. No funds were moved. ` +
    `Confirm the higher amount with the user before retrying with a larger cap.`
  )
}

/**
 * Pre-funding price guard. `authorizedAtomic` is the MERCHANT's own quoted
 * ceiling for the call — `maxAmountRequired ?? amount`, read straight off the
 * merchant's 402 response by the SDK's `x402AuthorizationAmount`
 * (`packages/sdk/src/x402.ts`). **Haven authorizes nothing here** (#2334,
 * #2347): the figure is what the merchant may settle up to, i.e. the user's
 * worst-case spend, which is the right figure to cap. "Authorization" in this
 * function's names is the x402/EIP-3009 FUNDING LEG the amount travels into,
 * never a grant of spend authority — that comes only from the owner-signed
 * `erc20PeriodTransfer` delegation (`rails/delegation-policy.ts`, built
 * unsigned and signed by the account owner) and the on-chain
 * `ERC20PeriodTransferEnforcer` caveat it is redeemed under.
 * Throws a typed PRICE_EXCEEDS_MAX (preserved by
 * normalizeError) when it exceeds the agent's cap, so the call fails
 * BEFORE any funding transfer. The on-chain allowance is still the hard gate;
 * this is an extra agent affordance against surprise overcharges within budget.
 * Compared in atomic BigInt units.
 */
export function assertWithinMaxAmount(
  authorizedAtomic: string,
  maxAmount: string | undefined,
  token: string | undefined,
  // #1351: how the CALLER expressed the cap, for the message only. The
  // comparison is always atomic-vs-atomic; echoing "1 USDC" back at an agent
  // that wrote `max_amount_human: "1"` beats echoing 1000000 it never typed.
  capLabel?: string,
  // #3423 item 3: the selected option's decimals, so the message can state
  // both sides in whole tokens. Undefined/null keeps the atomic-only
  // fallback — callers that have not resolved an asset cannot convert.
  decimals?: number | null,
): void {
  if (maxAmount === undefined) return
  let authorized: bigint
  let cap: bigint
  try {
    authorized = BigInt(authorizedAtomic)
    cap = BigInt(maxAmount)
  } catch {
    // #2975: HostedToolError, not HavenError — normalizeError only serialises
    // next_action for the former, and the cap contract promises every refusal
    // carries it.
    throw new HostedToolError({
      code: 'INVALID_MAX_AMOUNT',
      message: 'max_amount and the authorized amount must be decimal atomic amounts.',
      statusCode: 400,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again' }),
    })
  }
  if (authorized > cap) {
    // #2975: the documented remedy is re-quote → confirm with the user →
    // retry with a larger cap, so say so in the machine-readable fields too.
    throw new HostedToolError({
      code: AgentPaymentFailureCode.PriceExceedsMax,
      message: priceExceedsMaxMessage({ authorizedAtomic, maxAmount, token, capLabel, decimals: decimals ?? null }),
      statusCode: 400,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again' }),
      retryWithNewQuote: true,
    })
  }
}

/** The opening sentence of the no-cap refusal on a tool that would spend. */
const UNCAPPED_PAID_CALL_REFUSAL = 'A spending cap is REQUIRED before a paid merchant call.'

/**
 * Phase 1 of the cap contract: validate the SHAPE of the caller's cap fields
 * with no network access at all, so a contradictory request is refused before
 * the merchant probe — let alone before a funding intent, a signature, or any
 * money movement. Phase 2 (`resolveCapAtomic`) needs the live quote and runs
 * after it.
 */
export function readMaxAmountCap(
  args: Record<string, unknown>,
  opts: {
    required: boolean
    /**
     * #3213: the sentence the no-cap refusal opens with. The default is the
     * paid-call copy every purchase tool shares; a READ-ONLY caller
     * (haven_check_funds) passes its own, because "before a paid merchant
     * call … No merchant was contacted" on a sufficiency check told the
     * agent it had just tried to buy something.
     */
    uncappedRefusal?: string
  },
): MaxAmountCap {
  const atomic = args.max_amount as string | undefined
  const human = args.max_amount_human as string | undefined

  if (atomic !== undefined && human !== undefined) {
    throw new HostedToolError({
      code: AgentPaymentFailureCode.AmbiguousMaxAmount,
      message:
        `Both max_amount ("${atomic}", atomic units) and max_amount_human ("${human}", ` +
        `whole tokens) were supplied for one purchase. These are different caps — they ` +
        `differ by a factor of 10^decimals — and Haven will not guess which one the user ` +
        `meant. No merchant was contacted and no funds were moved. Send exactly ONE: ` +
        `max_amount_human for a cap the user stated in tokens ("no more than 1 USDC" → ` +
        `max_amount_human: "1"), or max_amount when you already hold an exact atomic figure.`,
      statusCode: 400,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again' }),
    })
  }
  if (atomic !== undefined) return { kind: 'atomic', value: atomic }
  if (human !== undefined) return { kind: 'human', value: human }
  if (opts.required) {
    // Same INVALID_INPUT code the schema itself would have produced when
    // max_amount was unconditionally required on this tool — the guided path
    // still refuses to run uncapped, it now accepts either spelling.
    throw new HostedToolError({
      code: 'INVALID_INPUT',
      message:
        (opts.uncappedRefusal ?? UNCAPPED_PAID_CALL_REFUSAL) +
        ' Pass max_amount_human (whole tokens, e.g. "1" for 1 USDC — recommended) or ' +
        'max_amount (atomic units).' +
        (opts.uncappedRefusal ? '' : ' No merchant was contacted and no funds were moved.'),
      statusCode: 400,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again' }),
    })
  }
  return { kind: 'none' }
}

/**
 * Exact decimal-string → atomic conversion. No floats anywhere: `Number("0.1")`
 * cannot represent a tenth, and this figure is a spending limit. Returns null
 * when the value carries more fraction digits than the asset can hold, because
 * the only alternatives there are rounding the user's cap up (unsafe) or down
 * (silently different) — the caller turns null into a refusal.
 */
export function humanToAtomic(human: string, decimals: number): bigint | null {
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(human)
  if (!match) return null
  const whole = match[1]
  const fraction = match[2] ?? ''
  if (fraction.length > decimals) return null
  return BigInt(whole + fraction.padEnd(decimals, '0'))
}

/**
 * Phase 2 of the cap contract: bind the cap to THIS quote. The quote's asset,
 * decimals and network stay authoritative — a human cap is only ever
 * interpreted through the decimals the live quote resolved for the asset the
 * merchant actually asked to be paid in, never through a caller-supplied token
 * name or an assumed 6. Returns the atomic cap to compare, plus the label to
 * quote back at the agent if it is exceeded.
 *
 * This NARROWS spend and can never widen it: the result feeds
 * `assertWithinMaxAmount`, which only ever throws. The on-chain allowance (or
 * delegation budget) remains the hard gate regardless of what is passed here.
 */
export function resolveCapAtomic(
  cap: MaxAmountCap,
  quote: { decimals: number | null; token: string; asset: string; network: string },
): { atomic: string | undefined; label?: string } {
  if (cap.kind === 'none') return { atomic: undefined }
  if (cap.kind === 'atomic') return { atomic: cap.value }

  if (quote.decimals === null) {
    throw new HostedToolError({
      code: AgentPaymentFailureCode.MaxAmountUnconvertible,
      message:
        `max_amount_human ("${cap.value}") cannot be applied to this quote: Haven does not ` +
        `recognise the merchant's asset ${quote.asset} on ${quote.network}, so the number of ` +
        `atomic units in one token is unknown and any conversion would be a guess. No funding ` +
        `intent was created and no funds were moved. Re-send the cap as max_amount in atomic ` +
        `units of that asset, or ask the user to confirm this merchant is expected.`,
      statusCode: 400,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again' }),
    })
  }

  const atomic = humanToAtomic(cap.value, quote.decimals)
  if (atomic === null) {
    throw new HostedToolError({
      code: AgentPaymentFailureCode.MaxAmountUnconvertible,
      message:
        `max_amount_human ("${cap.value}") carries more decimal places than ${quote.token} ` +
        `supports (${quote.decimals}). Truncating it would silently change the user's cap, so ` +
        `Haven refuses instead. No funding intent was created and no funds were moved. Round ` +
        `the cap to ${quote.decimals} decimal places, or send an exact max_amount in atomic units.`,
      statusCode: 400,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again' }),
    })
  }
  return { atomic: atomic.toString(), label: `max_amount_human ${cap.value} ${quote.token}` }
}

/**
 * Atomic → human display for an amount whose decimals were resolved from the
 * asset itself. The SDK's `decimalFromUsdcAtomic` hardcodes 6, which is right
 * for every asset Haven can settle today and wrong the moment that changes;
 * this one is handed the decimals the same `resolveTokenFromAddress` lookup
 * produced the cap conversion from, so the display and the cap can never
 * disagree about what a token is worth.
 */
export function atomicToDisplay(atomic: string, decimals: number): string {
  const value = BigInt(atomic)
  const unit = 10n ** BigInt(decimals)
  const whole = value / unit
  const fraction = (value % unit).toString().padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

/**
 * #2051 — price the SELECTED payment option and bind the user's cap to it.
 *
 * The defect this exists to close: #1453 made `selectStandardPaymentOption`
 * and `selectErc7710PaymentOption` mutually exclusive by construction, so a
 * cap checked against the standard entry constrained a DIFFERENT `accepts[]`
 * entry than `prepareX402Erc7710` goes on to authorize — and nothing tied
 * their amounts together. Because `payment_required` is merchant-controlled,
 * the merchant got to choose which entry the cap was compared against: that
 * is a guard an attacker can STEER, not one that merely fails to bind.
 * Measured live on the shipped tools at 900 USDC authorized against a stated
 * 1 USDC cap, with the response reporting 1 USDC (#2051).
 *
 * Two properties, and both matter:
 *
 * 1. **Checked ONCE, against whichever option the selector actually
 *    returned.** Leaving the standard-entry check in place ahead of scheme
 *    selection leaves the mirror-image bug — an expensive standard entry
 *    beside a cheap erc7710 entry gets refused citing an amount that was
 *    never going to be authorized. Fail-safe, but it makes stating a
 *    spending limit the thing that breaks a payable purchase, which defeats
 *    the point of the cap working. (Proved live on #2052 at 3 USDC standard /
 *    0.50 USDC erc7710 against a 1 USDC cap.)
 *
 * 2. **Converted with the selected option's OWN asset and decimals.** A human
 *    cap ("1" = 1 USDC) is meaningless without them, and borrowing the other
 *    entry's is the same class of mistake one level down.
 *
 * The returned amounts are then what the response REPORTS, so the receipt an
 * agent logs is the amount that was actually authorized. The misreport shares
 * this root cause and is not fixed by fixing the cap alone.
 *
 * All THREE hosted call sites go through this one function —
 * `haven_pay_x402_quote` (#2041/#2052, which established the shape inline),
 * `haven_pay_mcp_tool` and `haven_prepare_catalog_purchase` — so the rule
 * cannot drift into three shapes of the same check. It got fixed in one place
 * and left standing in two exactly once already; that is what this extraction
 * is for.
 *
 * There is deliberately NO backend backstop for this: `runDelegationAuthorize`
 * takes `amountRaw` as given, so the client is the only place `max_amount`
 * exists at all. What still binds is the on-chain BUDGET at merchant
 * redemption, via the caveat enforcer — a different mechanism, and the reason
 * the blast radius is bounded rather than unbounded.
 */
/**
 * #2054 — a null scheme selection on the two MCP purchase tools is refused
 * HERE, with the real reason, before any pricing or intent construction.
 *
 * `selectX402SettlementScheme` returns null in exactly two situations:
 *
 *   1. The merchant advertises ONLY an erc7710-tagged entry and the account's
 *      rail did not qualify — it is legacy, or (pay tool only) the agent
 *      prefetch failed so the rail could not be read. The old behaviour fell
 *      through to a path that told the agent "no compatible payment option"
 *      (or, worse, priced the erc7710 entry it was never going to authorize).
 *      The option is there; the ACCOUNT cannot use it — say that.
 *
 *   2. Nothing payable of either kind exists. Unreachable from the two MCP
 *      tools (`buildX402Quote` already refused the quote), but kept as the
 *      byte-identical SDK refusal so this helper cannot mask a genuine
 *      no-option 402 if a future caller reaches it first.
 *
 * Returning the non-null selection (rather than asserting) is what lets the
 * call sites read `selection.option` with no `?? quote.accepted` fallback —
 * any fallback that can name a DIFFERENT entry than the one authorized is the
 * #2051 defect class again.
 */
export function requireSettleableSelection(
  selection: ReturnType<typeof selectX402SettlementScheme>,
  accepts: X402PaymentOption[],
  rail: { known: boolean; value: string | undefined },
): NonNullable<ReturnType<typeof selectX402SettlementScheme>> {
  if (selection) return selection

  if (selectErc7710PaymentOption(accepts)) {
    throw new HostedToolError({
      code: 'ERC7710_RAIL_REQUIRED',
      message:
        'The only payment option Haven can settle at this merchant is tagged ' +
        "extra.assetTransferMethod: 'erc7710' (direct settlement), which can only be redeemed " +
        'from a delegation-rail account. ' +
        (rail.known
          ? `This agent's account is on the '${rail.value ?? 'legacy'}' rail, which cannot ` +
            'settle erc7710. No payment intent was created and no funds moved. Tell the user: ' +
            'paying this merchant needs the agent re-onboarded on the delegation rail.'
          : "This agent's account rail could not be read from Haven, so Haven refuses rather " +
            'than proceed on a guess. No payment intent was created and no funds moved. ' +
            'Retry when haven_get_agent succeeds.'),
      statusCode: 403,
      nextStep: refusalNextStep({ nextAction: AgentPaymentNextAction.StopAndTellUser, nextTool: null, nextToolOmittedReason: 'the user has to decide before anything is called again; suggested_tool names the tool for after that' }),
      suggestedTool: 'haven_get_agent',
    })
  }

  // Unreachable when the caller holds a successful quote (see above) — a
  // successful buildX402Quote proves at least one selector matches. Kept as
  // the SDK's base refusal so a future caller that reaches it first gets the
  // familiar message. (The SDK's tag-aware `noCompatiblePaymentOptionError`
  // is deliberately NOT published from the package entrypoint — the #1618
  // module boundary — and the erc7710 branch above already covers the only
  // case where the tag would be the reason.)
  throw new HavenApiError(
    'No compatible payment option found in x402 requirements. ' +
      'Haven supports standard x402 exact payments on Base USDC.',
    400,
  )
}

export function priceSelectedOption(
  cap: MaxAmountCap,
  option: X402PaymentOption,
): { amountAtomic: string; amount: string; token: string; decimals: number | null } {
  const amountAtomic = x402AuthorizationAmount(option)
  const token = resolveTokenFromAddress(option.asset, option.network)
  const decimals = token?.decimals ?? null
  const capAtomic = resolveCapAtomic(cap, {
    decimals,
    token: token?.symbol ?? 'the merchant asset',
    asset: option.asset,
    network: option.network,
  })
  assertWithinMaxAmount(amountAtomic, capAtomic.atomic, token?.symbol, capAtomic.label, decimals)
  return {
    amountAtomic,
    // `decimals === null` means Haven does not recognise the asset. A human
    // cap already refused above (`resolveCapAtomic` fails closed there); an
    // ATOMIC cap can still be enforced, so fall back to echoing the atomic
    // figure rather than converting against a guess.
    amount: decimals === null ? amountAtomic : atomicToDisplay(amountAtomic, decimals),
    token: token?.symbol ?? 'USDC',
    decimals,
  }
}

/**
 * The legacy `cap_warning` string and the structured MissingMaxAmount warning
 * say the same thing; #1351 keeps them on one constant so the two spellings of
 * the cap stay described identically in both.
 */
export const CAP_WARNING_TEXT =
  'No spending cap was set — the live quoted price was accepted as-is. Pass ' +
  'max_amount_human (whole tokens, e.g. "1" for 1 USDC) or max_amount (atomic units) ' +
  'on paid merchant calls so a changed quote cannot exceed what the user intended to spend.'

/**
 * #1308: quote-expiry warning horizon.
 */
export const QUOTE_EXPIRES_SOON_MS = 120_000

export function quoteWarnings(args: {
  // #1351: whether this purchase carried a cap AT ALL, in either spelling —
  // not which field expressed it.
  capped: boolean
  expiresAt: string | undefined
  discoveredFrom?: string
}): AgentPaymentWarning[] {
  const warnings: AgentPaymentWarning[] = []
  if (!args.capped) {
    warnings.push({
      code: AgentPaymentWarningCode.MissingMaxAmount,
      // Same substance as the legacy cap_warning field, which stays for compat.
      message: CAP_WARNING_TEXT,
    })
  }
  if (args.expiresAt) {
    const msLeft = Date.parse(args.expiresAt) - Date.now()
    if (Number.isFinite(msLeft) && msLeft > 0 && msLeft < QUOTE_EXPIRES_SOON_MS) {
      warnings.push({
        code: AgentPaymentWarningCode.QuoteExpiresSoon,
        message: `The signing window closes in ${Math.round(msLeft / 1000)}s — sign promptly or re-quote with the same idempotency_key.`,
      })
    }
  }
  if (args.discoveredFrom) {
    warnings.push({
      code: AgentPaymentWarningCode.MerchantUrlDiscovered,
      message: `merchant_url was resolved via the merchant discovery document (from ${args.discoveredFrom}) — pass the RESOLVED merchant_url forward.`,
    })
  }
  return warnings
}

// ── #5205: the option on the AGENT'S chain ──────────────────────────────────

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
 * {@link quoteOnAgentChain} raise. Exported so `haven_quote_x402`, whose
 * result is a quote and whose stops are `safe_to_continue: false` answers
 * rather than tool failures, can recognise them and answer in its own shape.
 */
export const AGENT_CHAIN_REFUSAL_CODES = {
  noOptionOnAgentChain: 'X402_NO_OPTION_ON_AGENT_CHAIN',
  agentChainUnknown: 'X402_AGENT_CHAIN_UNKNOWN',
} as const

function noOptionOnAgentChain(accepts: X402PaymentOption[], agentChainId: number): HostedToolError {
  const agentChain = HAVEN_CHAIN_NAMES[agentChainId] ?? `chain ${agentChainId}`
  return new HostedToolError({
    code: AGENT_CHAIN_REFUSAL_CODES.noOptionOnAgentChain,
    message:
      `This merchant offers no payment option on the agent's network. The agent's account is on ` +
      `${agentChain}; the merchant offers ${offeredNetworksPhrase(accepts)}. ` +
      'An agent pays only on the network its account is on, so this purchase cannot be made by ' +
      'this agent. No payment intent was created and no funds moved. Tell the user; do not ' +
      're-quote or pay.',
    statusCode: 400,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.StopAndTellUser,
      nextTool: null,
      nextToolOmittedReason:
        "no Haven tool follows: the merchant offers no payment option on the agent's network, " +
        'so no call can pay it — tell the user',
    }),
  })
}

function agentChainUnknown(): HostedToolError {
  return new HostedToolError({
    code: AGENT_CHAIN_REFUSAL_CODES.agentChainUnknown,
    message:
      'This merchant offers payment options on more than one network, and the agent could not ' +
      'be read from Haven, so the network this agent pays on is unknown. Haven refuses rather ' +
      'than pick an option on a guess. No payment intent was created and no funds moved. ' +
      'Re-call this tool once with the same arguments; if it fails again, tell the user.',
    statusCode: 503,
    nextStep: refusalNextStep({
      nextAction: AgentPaymentNextAction.RetryWithExplicitContext,
      nextTool: null,
      nextToolOmittedReason:
        'no other Haven tool follows: the agent read failed, so the option on the agent\'s ' +
        'network could not be chosen — re-call this same tool once with the same arguments ' +
        'before telling the user',
    }),
  })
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
  agent: HavenAgent | undefined,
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
 * The agent's chain when Haven actually knows it. An agent that was not read,
 * or one whose record carries no numeric chain (an older backend), is the
 * same case: the chain is unknown, and it is never compared as `undefined`.
 */
function knownAgentChainId(agent: HavenAgent | undefined): number | undefined {
  const chainId: unknown = agent?.chainId
  return typeof chainId === 'number' && Number.isInteger(chainId) ? chainId : undefined
}

/**
 * #5205 — the quote re-described for the AGENT'S chain: `accepted`, the
 * amounts, `network`, `chainId` and `paymentRequired.accepts` describe entries
 * on that chain only. Same two refusals as {@link challengeOnAgentChain}; the
 * quote-time budget pre-check, the prefilled cap and the settlement prediction
 * all read the quote this returns, which is why a chain mismatch can no
 * longer reach them as a silent skip.
 */
export function quoteOnAgentChain(quote: X402Quote, agent: HavenAgent | undefined): X402Quote {
  const payableChainIds = x402PayableChainIds(quote.paymentRequired.accepts)
  const agentChainId = knownAgentChainId(agent)
  if (agentChainId === undefined) {
    if (payableChainIds.length > 1) throw agentChainUnknown()
    return quote
  }
  // Nothing payable on ANY chain is not a chain question (see above).
  if (payableChainIds.length === 0) return quote
  const onChain = x402QuoteForChain(quote, agentChainId)
  if (!onChain) throw noOptionOnAgentChain(quote.paymentRequired.accepts, agentChainId)
  return onChain
}
