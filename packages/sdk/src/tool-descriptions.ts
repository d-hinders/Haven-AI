/**
 * Shared semantic descriptions for Haven agent payment tools.
 *
 * Two surfaces in this repo expose Haven as a tool: the Claude / OpenAI
 * function-calling tool definitions in `tools.ts` (used for direct SDK
 * integrations) and the MCP server in `packages/mcp` (used by any MCP-speaking
 * agent runtime). The two surfaces use different tool *names* — the SDK's
 * tools are tuned for tool-calling conventions (`make_payment`,
 * `authorize_x402_payment`); the MCP tools follow the MCP `haven_*` naming
 * (`haven_pay_x402_quote`).
 *
 * The underlying *operations* are the same, so the descriptive prose should
 * live in one place. Both surfaces import from this module and compose their
 * own tool descriptions from these semantic fragments. Drift is caught by
 * tests asserting each consumer's description string contains the shared
 * `summary` from this module.
 */

export interface ToolDescription {
  /** One-line summary of the operation. Used as the first sentence of every
   * downstream description and as a stable substring for drift tests. */
  summary: string
  /** Natural-language user intents that should make an agent prefer this
   * tool over adjacent tools. Empty or omitted when the summary is enough. */
  selectionGuidance?: string
  /**
   * #4796: the same guidance for ONE MCP surface, where the shared sentence
   * names a tool that surface does not register. The local MCP
   * (`@haven_ai/mcp`) and the hosted MCP do not have the same tools — local
   * has no `haven_check_funds`, hosted has no `haven_pay_x402` — so a sentence
   * that says "use <tool>" has to name a tool the agent reading it can call.
   * `composeDescription(d, surface)` uses this in place of
   * `selectionGuidance` when the surface has an entry; with no surface (the
   * SDK's own direct tool definitions) the shared text is used unchanged.
   */
  selectionGuidanceFor?: Partial<Record<McpSurface, string>>
  /** Concrete behaviour the tool performs end-to-end, including which
   * non-custodial guarantee applies. */
  behavior: string
  /**
   * #4825: the same behaviour text for ONE MCP surface, where the shared
   * sentence names a step that surface cannot take. The local MCP has no
   * signer tool, so the shared `haven_get_agent` sentence about a signer step
   * is false there. `composeDescription(d, surface)` uses this in place of
   * `behavior` when the surface has an entry; with no surface (the SDK's own
   * direct tool definitions, and the hosted MCP) the shared text is used
   * unchanged.
   */
  behaviorFor?: Partial<Record<McpSurface, string>>
  /** What the agent should do next on error / declined states.
   * Empty string if not applicable. */
  nextActionGuidance: string
}

/** The two MCP surfaces that register `haven_*` tools (#4796). */
export type McpSurface = 'local' | 'hosted'

/**
 * Build a single description string from the three fragments. Joined with
 * spaces so consumers can split on the summary substring if they need to.
 *
 * Pass the MCP `surface` the description is served on, so a fragment that
 * names a surface-specific tool resolves to that surface's wording (#4796).
 */
export function composeDescription(d: ToolDescription, surface?: McpSurface): string {
  const selection = (surface && d.selectionGuidanceFor?.[surface]) ?? d.selectionGuidance
  const behavior = (surface && d.behaviorFor?.[surface]) ?? d.behavior
  return [d.summary, selection, behavior, d.nextActionGuidance].filter(Boolean).join(' ')
}

/**
 * #3839: how an agent uses a discovery entry's `funding_leg_expected` hint.
 * Exported so a test pins the sentence: prefer entries with no funding leg,
 * no preference on "unknown", never hide eip3009-only merchants, and the one
 * hard constraint — a recipient-pinned budget can pay erc7710 merchants only.
 */
export const FUNDING_LEG_DISCOVERY_GUIDANCE =
  'funding_leg_expected is a catalog hint: among equivalent entries prefer false (erc7710, no funding leg); "unknown" is no preference; never hide true entries. ' +
  'A recipient-pinned budget can pay erc7710 merchants only. The quote\'s expected_funding_leg is authoritative.'

/**
 * #4825: the one sentence in the shared `haven_get_agent` behavior that names a
 * signer step. The hosted surface hands signing to the signer; the local MCP
 * (`@haven_ai/mcp`) has no signer tool at all — the connector's `--local` mode
 * removes the signer server on every runtime that supports local mode — so it
 * says what is true there instead. Composed through `behaviorFor` below, so the
 * hosted text is unchanged.
 */
const GET_AGENT_SUB_BUDGET_SENTENCE: Record<McpSurface, string> = {
  hosted: 'pendingSubBudgetSignatures[] lists sub-budget rows awaiting YOUR signature, with the haven_sign step.',
  local:
    'pendingSubBudgetSignatures[] lists sub-budget rows awaiting YOUR signature; this runtime has no signer ' +
    'tool, so it cannot sign one — the owner signs it from a hosted-plus-signer install.',
}

/**
 * #4825: the shared `haven_get_agent` behavior, composed per surface. The one
 * sentence that names a signer step is per-surface (`GET_AGENT_SUB_BUDGET_SENTENCE`):
 * the hosted surface hands signing to the signer, the local MCP has no signer
 * tool at all. Everything else is shared, so the hosted text is unchanged.
 */
const GET_AGENT_BEHAVIOR_HEAD =
  'Reads identity plus the live spend-authority snapshot — the active on-chain budget delegation. spend_authority_readiness (readiness is a deprecated alias, same value) is "ready" when at least one token has remaining spend authority, "needs_approval" when the agent is active but has none, and "revoked" when the credential is not active. needs_approval with no allowances[] rows and budgetEndedAt set: the budget ENDED on that date — ask the owner to set a new one, waiting will not help; with no rows and no budgetEndedAt: nothing approved yet; with rows: spent for this period, refilling at budgetRefillsAt (null: it ends first). Readiness is AUTHORITY — a budget is live, not that funds are held. Each allowances[] row carries fundsCoverRemaining: false when the account\'s balance cannot back that row\'s whole remaining budget — a heads-up to mention, not a refusal (budgets above the balance are normal; an owner may top up weekly) — and null when the coverage read failed or the remaining was not read live; the key is absent at remaining 0, and rows for one token are compared alone. Covers hosted identity + on-chain spend authority ONLY — the hosted server cannot see the LOCAL signer, so "ready" does not mean the signer can start; verify it with a signer tool call or connect --doctor. An over-budget payment is declined before any money moves; there is no approval queue — ask the owner to grant or raise the budget. allowances[] carries id, tokenAddress, remainingAtomic, remainingDisplay, nextRefillAt per token. taskBudgets[] rows carry maxAtomic/maxDisplay plus spentAtomic/remainingAtomic/remainingDisplay — what the chain still allows that budget — and remainingIsFromChain: false marks a failed read (figures null, never the cap); only live rows are listed, each with its status (pending | open | closing) and isExpired. '
const GET_AGENT_BEHAVIOR_TAIL =
  ' Identity fields: id, name, status, accountAddress, delegateAddress, chainId.'
const getAgentBehavior = (surface: McpSurface): string =>
  GET_AGENT_BEHAVIOR_HEAD + GET_AGENT_SUB_BUDGET_SENTENCE[surface] + GET_AGENT_BEHAVIOR_TAIL

export const toolDescriptions = {
  quoteX402: {
    summary:
      'Inspect an HTTP 402 x402 paid resource without creating a Haven payment, signature, approval, or on-chain transaction.',
    behavior:
      'Probes the merchant directly and parses the 402 response. Pure read-only client behavior — Haven is read only for the agent when expected_amount is stated, or when the merchant offers payment options on more than one network (the quote then describes the option on the agent\'s own network).',
    nextActionGuidance:
      'On success the returned quote is the input to haven_pay_x402_quote. Do not call the merchant again — Haven re-uses the captured request when paying.',
  },
  payX402: {
    summary:
      'Pay an inspected x402 quote. The delegate key signs locally; Haven only validates and relays signed, on-chain-constrained payment transactions.',
    selectionGuidance:
      'Do not use this for read-only allowance, budget, spend-limit, remaining-amount, reset-period, or what-can-I-spend questions; use the allowance lookup tool instead.',
    behavior:
      'Signs the payment locally and returns the merchant response. Settlement is either direct account-to-merchant with no funding leg, or a bridge that first redeems the agent\'s budget delegation to fund the delegate wallet for an EIP-3009 authorization. A payment outside the on-chain budget is declined before any money moves; nothing is queued for a human to approve later.',
    nextActionGuidance:
      'Preserve the returned resume_state — it identifies this payment if you need to ask about it later. ' +
      'This tool performs the merchant retry itself, so do not wait on a signal while the call is in flight. ' +
      'If the process crashes after this call and a later haven_get_payment_status reports nextAction=retry_original_x402_request, Haven\'s funding leg confirmed but no merchant response was ever recorded — call the resume tool with the preserved resume_state or payment_id instead of paying again. ' +
      'If the response carries phase=insufficient_funds and nextAction=fund_account_or_raise_allowance, the payment cannot be retried until the account is funded or the agent budget raised — stop and tell the user the shortfall reported on the response.',
  },
  payX402OneShot: {
    summary:
      'Fetch an x402 paid HTTP resource in a single call. Handles the full probe -> pay -> retry round trip and returns the merchant response.',
    selectionGuidance:
      'Prefer this over the quote+pay split when the agent just wants the paid resource and does not need to inspect the price first. If you already have a quote from haven_quote_x402, use haven_pay_x402_quote instead. Do not use for read-only allowance, budget, spend-limit, remaining-amount, reset-period, or what-can-I-spend questions; use the allowance lookup tool instead.',
    behavior:
      'Calls the URL, parses any HTTP 402 x402 challenge (or, since #3118, a native-MCP payment-required tool result under HTTP 200), signs the payment locally, then retries the original request with the signed payment header (sent under PAYMENT-SIGNATURE, plus the legacy X-PAYMENT only for an x402 v1 challenge) and returns the merchant response. On the EIP-3009 path, when the owner opted this agent in, the same retry also carries the agent-signed buyer tax declaration in X-Tax-Declaration — signed by the same local delegate key, sent to the seller only, and omitted when the declaration is not available or on the direct-settlement (erc7710) scheme. Settlement is either direct account-to-merchant with no funding leg, or a bridge that first redeems the agent\'s budget delegation to fund the delegate wallet for an EIP-3009 authorization. A payment outside the on-chain budget is declined before any money moves; nothing is queued for a human to approve later. If the resource returns a non-402 status with no payment-required tool result, returns it unchanged without contacting Haven.',
    nextActionGuidance:
      'Preserve the returned resume_state or paymentId — either identifies this payment if you need to ask about it later. ' +
      'This tool performs the merchant retry itself, so do not wait on a signal while the call is in flight. ' +
      'If the process crashes after this call and a later haven_get_payment_status reports nextAction=retry_original_x402_request, Haven\'s funding leg confirmed but no merchant response was ever recorded — call the resume tool with the preserved resume_state or payment_id instead of paying again. ' +
      'If the response carries phase=insufficient_funds and nextAction=fund_account_or_raise_allowance, the payment cannot be retried until the account is funded or the agent budget raised — stop and tell the user the shortfall reported on the response.',
  },
  resumeX402: {
    summary:
      'Resume an x402 payment whose Haven-side authorization already succeeded but whose merchant retry did not complete.',
    behavior:
      'Accepts either resume_state or payment_id, validates the x402 details against the authorized funding, and retries the merchant request with the signed payment header (PAYMENT-SIGNATURE, plus legacy X-PAYMENT only for an x402 v1 challenge; also params._meta on an MCP tools/call body). On the EIP-3009 scheme the retry also carries the agent-signed buyer tax declaration in X-Tax-Declaration when the owner opted this agent in and the declaration is available — signed locally by the same delegate key, sent to the seller only. No new Haven payment is created.',
    nextActionGuidance:
      'Only call this after haven_get_payment_status reports nextAction=retry_original_x402_request — that means Haven\'s funding leg confirmed but no merchant response was ever recorded, most often because the process crashed between funding and the merchant retry. ' +
      'Any other nextAction reports a conflict instead of retrying, so do not call this speculatively. ' +
      'Do not start a new merchant session and do not pay again — that would pay twice for one resource.',
  },
  // #1328: quoteMpp / payMpp / resumeMpp (the mpp_demo challenge/quote/resume
  // fragments) are retired along with the client surface they described —
  // MACHINE-PAYMENT-CHALLENGE was never produced by anything besides the now
  // deleted `/demo/mpp/*` route. Use the x402 fragments above instead.
  getPaymentStatus: {
    summary:
      'Fetch structured Haven payment status for agent recovery.',
    behavior:
      'State: phase, nextAction, rail, amount, merchant, resource, idempotency, message; delivered when the merchant answered; parties: treasury/delegate/delegateAccount/merchant. awaiting_settlement_evidence: poll once, else unverified. delivered_unverified: terminal, stop. For a settled x402 payment the allowance block reports remainingAtomic / remainingDisplay / resetPeriodMin / tokenSymbol / tokenAddress (the SAME names and values haven_get_agent reports) beside the deprecated snake_case spellings (remaining_atomic, remaining_display, token_symbol, token_address, reset_period), kept for a deprecation window.',
    nextActionGuidance: '',
  },
  getResumeState: {
    summary:
      'Rehydrate stored x402 resume_state by payment_id.',
    behavior:
      'Returns the x402 context the agent originally received when the payment was authorized, reconstructed from Haven\'s database. This is context only; signing still happens locally when a resume tool is called.',
    nextActionGuidance: '',
  },
  getAgent: {
    summary:
      'Return the authenticated agent identity AND its live spend authority in one call: Haven wallet, delegate, chain, raw status, spend_authority_readiness, per-token remaining allowance (atomic + human-readable). The recommended first call in a new session.',
    selectionGuidance:
      'Use this as the session bootstrap, or to confirm identity together with whether the agent has spend authority right now. For per-token detail (configured vs spent vs reset window) use haven_get_allowances.',
    behavior: getAgentBehavior('hosted'),
    behaviorFor: { local: getAgentBehavior('local') },
    nextActionGuidance: '',
  },
  getAllowances: {
    summary:
      'Return configured and on-chain allowance state for the authenticated agent. On-chain allowance is the real spend gate.',
    selectionGuidance:
      'Use this when the user asks about allowance, budget, spend limit, remaining amount, remaining allowance, remaining budget, daily limit, reset period, what can I spend, or what the agent can still spend.',
    behavior:
      'Returns the per-token spend authority for the account: the active budget delegation (remaining = the period budget, which re-arms natively at the period boundary), each with id, onchain.remaining, remainingDisplay, delegationHash, recipientAddress (null = open; a pinned budget pays only that recipient), merchantId (set only on a merchant-locked budget), reservedHavenAtomic — Haven-side task- and sub-budget reservations summed beside, never folded into, the on-chain figure — and fundsCoverRemaining: false when the account\'s balance cannot back that row\'s whole remaining budget (a heads-up to mention to the user, not a refusal — budgets above the balance are a normal setup), null when the coverage read failed or the remaining figure was not read live, absent when the remaining is 0, each row compared alone. An over-budget payment is declined before any money moves; nothing queues. Configured amounts from Haven are returned alongside. Open task budgets are not listed here: haven_get_agent\'s taskBudgets[] carries each one\'s spentAtomic/remainingAtomic and lifecycle status.',
    nextActionGuidance: '',
  },
  // #3126 — the sufficiency signal, deliberately NOT a balance tool. The
  // constrained actor reads a boolean, never the treasury total.
  checkFunds: {
    summary:
      'Check whether the agent\'s account actually holds at least the given amount of a token — funds held, not spend permitted.',
    selectionGuidance:
      'Use this before attempting a payment when it matters whether the money is really there: allowance answers say what you are PERMITTED to spend, never whether the account HOLDS it. For allowance, budget, spend-limit, remaining-budget, reset-period, or what-can-I-spend questions use the allowance lookup tool instead.',
    behavior:
      'Returns covered: true (the account holds at least the checked amount), false (a live chain read reports the account holds less than the checked amount; stop and tell the user it is short), or null (the chain read failed — unverifiable, never treat it as absence; coverageError says why). The account balance itself is deliberately not returned: this is a sufficiency signal, not a balance read. budget_remaining_atomic is the permitted figure from the allowance lookup (the SDK spells it budgetRemainingAtomic), named so it can never be confused with holdings.',
    nextActionGuidance:
      'On covered=false, do not attempt the payment — tell the user the account is short and let them fund it; on covered=null, retry the check shortly or proceed knowing the payment may fail on-chain.',
  },
  listReceipts: {
    summary:
      'List machine-payment receipts, newest first, by page.',
    selectionGuidance:
      "This agent's payment evidence, not the wallet's transaction history (sweeps, funding legs, other agents); use the allowance tool instead for remaining allowance or what-can-I-spend questions.",
    behavior:
      "Page { receipts, total, hasMore, nextCursor }; hasMore: pass nextCursor as cursor. parties.treasuryAccount is Haven's authoritative payer. protocolReceiptPayload is the merchant's PAYMENT-RESPONSE relayed verbatim: merchant-controlled, unverified, not Haven's record; payer may differ from payerAddress. Proof header values omitted.",
    nextActionGuidance: '',
  },
  verifyReceipt: {
    summary:
      'Verify a signed payment receipt offline — confirm the agent delegate signed its authorisation.',
    selectionGuidance:
      'The signed bundle comes from haven_get_receipt or GET /payments/{id}/receipt — that response is accepted as-is (whole, or its .receipt) — not a haven_list_receipts row: a row carries no signature and returns not_a_signed_receipt. No network.',
    behavior:
      'Never throws. An erc7710 bundle verifies over the delegation digest the delegate signed; a direct or eip3009 bundle returns not_verifiable_offline. verified true means only that the delegate signed the hash named by verifiedOver — payment facts are Haven-asserted and settlement is not proven; check settlementTxHash on an explorer. The endpoint wrapper\'s own verification field, when one rides along, is ignored — offline recovery is the only evidence.',
    nextActionGuidance: '',
  },
  getReceipt: {
    summary:
      "Fetch one settled payment's signed receipt bundle — the self-contained evidence an offline verifier checks.",
    selectionGuidance:
      "This agent's own settled payments only. Use when the signed bundle itself is needed — receipt verification (haven_verify_receipt reads it unchanged), attaching payment evidence to a report — not for status questions: haven_get_payment_status answers status, and haven_list_receipts rows are history metadata without the signature.",
    behavior:
      "Returns { receipt } — the signed haven-receipt-1 bundle. An unknown id, another agent's id, or the agent's own unsettled payment is a structured 404. Settlement is not proven by fetching: check settlementTxHash on an explorer.",
    nextActionGuidance: '',
  },
  payMcpTool: {
    summary:
      'Call a named tool on an MCP merchant that requires an x402 payment, handling the full initialize → pay → retry round trip in one call.',
    selectionGuidance:
      'Use this when the agent wants to call a specific tool on an MCP merchant (e.g. Soundside, Coinbase Bazaar) and payment is required. ' +
      'Prefer this over haven_pay_x402 when you know the merchant_url and tool_name — it builds the JSON-RPC envelope internally. ' +
      'Use haven_pay_x402 for arbitrary HTTP resources. ' +
      'Do NOT use for read-only allowance or budget questions — use haven_get_allowances.',
    selectionGuidanceFor: {
      // The hosted surface has no one-shot haven_pay_x402: an arbitrary HTTP
      // resource starts at haven_quote_x402 there.
      hosted:
        'Use this when the agent wants to call a specific tool on an MCP merchant (e.g. Soundside, Coinbase Bazaar) and payment is required. ' +
        'Prefer this over haven_quote_x402 when you know the merchant_url and tool_name — it builds the JSON-RPC envelope internally. ' +
        'Use haven_quote_x402 for arbitrary HTTP resources. ' +
        'Do NOT use for read-only allowance or budget questions — use haven_get_allowances.',
    },
    behavior:
      'Builds the JSON-RPC tools/call envelope, runs the MCP Streamable-HTTP initialize handshake automatically (if the endpoint is MCP-shaped), ' +
      'pays any HTTP 402 x402 challenge against the agent\'s on-chain budget delegation, and retries the request, returning the JSON-RPC result (the actual merchant output) on success. ' +
      'Amounts within the remaining on-chain budget execute automatically; anything outside it is declined before any money moves — follow the response\'s nextAction when present.',
    nextActionGuidance:
      'On a decline, report the reason to the user and ask them to raise the budget in Haven — there is no approval queue to wait on. ' +
      'This tool retries the merchant itself while it runs, so do not wait on a signal mid-call. ' +
      'If the process crashes after payment, a later haven_get_payment_status call may report nextAction=retry_original_x402_request — resume via haven_resume_x402_payment instead of paying again.',
  },
  discoverTools: {
    summary:
      'Step 1 of a purchase: discover payable services from Haven\'s merchant catalog — names, prices, the next call.',
    selectionGuidance:
      'Use this when the user asks what the agent can buy, pay for, or which paid services exist — or when you need a resource URL for a service the user described. ' +
      'Use verified=verified for entries Haven watched pass a live quote probe (any source; bazaar seller-asserted) — domain_verified is the only ownership claim; never treat these badges as proof of merchant honesty, quality, or reliability. ' +
      'Do NOT use for balance, budget, or spend-limit questions — use haven_get_allowances. ' +
      'Do NOT use to pay — each returned entry names the next tool to call.',
    behavior:
      'Use each entry\'s suggested_tool + suggested_arguments first; an entry without them says why. ' +
      'Read-only lookup against Haven\'s catalog; entries are periodically re-verified against the live merchant and degraded entries are flagged. ' +
      'Use category for a case-insensitive category filter (for example, VPN or vpn), or search for a product name, category, or description term. ' +
      'Returns name, description, price, rail, resource URL, tool_name, tool_arguments, the hint, and the provenance badges source/domain_verified/verified_payable. ' +
      FUNDING_LEG_DISCOVERY_GUIDANCE +
      ' ' +
      'The catalog price (price_display/price_atomic, marked price_is_indicative) is a last-verified hint, NOT authoritative — the real price comes from the merchant\'s live 402 at pay time. ' +
      'Never creates a payment, signature, or approval.',
    nextActionGuidance:
      'Call suggested_tool with suggested_arguments VERBATIM (no hint: read suggested_tool_omitted_reason), except values named in example_arguments: those are the merchant\'s example — keep the fields, put in what the user asked for BEFORE quoting; the quoted body is the one you pay for. Confirm the price from the live quote or pay result, not the catalog; if the next tool takes a cap, pass the user\'s cap as max_amount_human in whole tokens ("no more than 1 USDC" → max_amount_human: "1"), never atomic units by hand.',
  },
  submitCatalogEntry: {
    summary:
      'Submit a merchant\'s payable (x402/MCP) endpoint to Haven\'s Verified Payable Directory for verification and listing.',
    selectionGuidance:
      'Use this when a merchant or seller asks to be listed in the directory, or when you have discovered a payable endpoint and want it registered. ' +
      'The submission is queue-only: it books a spot and returns a verify_token. The seller must then prove control of the domain (a well-known line or DNS TXT record); only after that plus a live quote probe does the entry become listed. ' +
      'Do NOT use to pay — check the returned status with getCatalogSubmissionStatus instead.',
    behavior:
      'Sends the https resource_url to Haven\'s public submission endpoint. The request path makes no outbound request to the merchant. ' +
      'Returns id + verify_token + status; the verify_token is shown exactly once. Ownership proof is always required later and cannot be skipped from the agent side. ' +
      'The website field is a honeypot for bots — leave it unset.',
    nextActionGuidance:
      'Give the verify_token and the well-known instructions (from getCatalogSubmissionStatus) to the merchant so they can publish the proof line, then poll the submission status until it reaches verified_payable or failed.',
  },
  sweep_delegate: {
    summary:
      'Sweep stranded USDC and/or ETH from the delegate wallet back to the originating account.',
    // #4808: the no-surface text is the SDK's own direct tool definitions
    // (`havenTools`), whose six tools are `make_payment`, `get_payment_status`,
    // `get_allowances`, `authorize_x402_payment`, `resume_x402_payment` and
    // `haven_sweep_delegate` — no `haven_pay_x402`, no `haven_check_funds`.
    // Nobody else composes this fragment: the local MCP passes `'local'` and
    // the hosted MCP uses its own SWEEP_DELEGATE_DESCRIPTION, so this text can
    // change without moving either MCP golden.
    selectionGuidance:
      'Use this when the user instructs you to recover stranded funds on the delegate wallet, or when a payment status returns nextAction=sweep_stranded_funds. ' +
      'Do NOT use for normal payments — use authorize_x402_payment. ' +
      'Do NOT use to read balances only — use get_allowances; it reports the budget, and its fundsCoverRemaining: false flags an account balance that cannot back it.',
    selectionGuidanceFor: {
      // The local surface has no check of funds against an amount, and a live
      // budget is not proof that funds are held — so haven_get_allowances is
      // named for the one signal it does carry (fundsCoverRemaining), no more.
      local:
        'Use this when the user instructs you to recover stranded funds on the delegate wallet, or when a payment status returns nextAction=sweep_stranded_funds. ' +
        'Do NOT use for normal payments — use haven_pay_x402. ' +
        'Do NOT use to read balances only: haven_get_allowances reports the budget, and its fundsCoverRemaining: false flags an account balance that cannot back it — no tool on this surface checks funds against an amount.',
    },
    behavior:
      'Reads the delegate EOA\'s on-chain USDC and ETH balances. For each non-zero balance, signs and submits a transfer from the delegate EOA to the originating account (hardcoded destination). ' +
      'The delegate key signs locally — Haven never sees it and the backend never constructs signed transactions (CASP/MiCA Red Line #2). ' +
      'Returns tx hashes and recovered amounts. Returns an empty transfers list when nothing is stranded. ' +
      'Each transfer carries confirmation: "confirmed" (a receipt was seen — the funds are in the account) or "unconfirmed" ' +
      '(broadcast but not confirmed within 90 seconds — still in the mempool, may still land). The top-level unconfirmed flag is true when any transfer is unconfirmed.',
    nextActionGuidance:
      'If transfers is non-empty, confirm the amounts with the user. ' +
      'Report a transfer as recovered ONLY when its confirmation is "confirmed". ' +
      'For an "unconfirmed" transfer, tell the user it was submitted but not yet confirmed, give them its txHash and explorerUrl to check, and do not re-run the sweep immediately — a re-run after it lands will simply find nothing stranded.',
  },
  send: {
    summary:
      'Send ETH or USDC directly from the agent\'s Haven wallet to a recipient address.',
    selectionGuidance:
      'Use this for plain transfers — refunding a user, paying a freelancer, topping up a co-agent\'s wallet, or moving funds between addresses. ' +
      'Do NOT use for x402 paid endpoints — use haven_pay_x402 instead. ' +
      'Do NOT use for read-only allowance, budget, or what-can-I-spend questions — use haven_get_allowances. ' +
      'Do NOT use to check whether funds are held before sending — use haven_check_funds.',
    selectionGuidanceFor: {
      // The local surface has no check of funds against an amount, and a live
      // budget is not proof that funds are held — so haven_get_allowances is
      // named for the one signal it does carry (fundsCoverRemaining), no more.
      local:
        'Use this for plain transfers — refunding a user, paying a freelancer, topping up a co-agent\'s wallet, or moving funds between addresses. ' +
        'Do NOT use for x402 paid endpoints — use haven_pay_x402 instead. ' +
        'Do NOT use for read-only allowance, budget, or what-can-I-spend questions — use haven_get_allowances. ' +
        'No tool on this surface checks funds against an amount before sending: a live budget is spend authority, not proof of a balance — haven_get_allowances\' fundsCoverRemaining: false flags a balance that cannot back the remaining budget.',
      // The hosted surface has no one-shot haven_pay_x402: an x402 endpoint
      // starts at haven_quote_x402 there.
      hosted:
        'Use this for plain transfers — refunding a user, paying a freelancer, topping up a co-agent\'s wallet, or moving funds between addresses. ' +
        'Do NOT use for x402 paid endpoints — use haven_quote_x402 instead. ' +
        'Do NOT use for read-only allowance, budget, or what-can-I-spend questions — use haven_get_allowances. ' +
        'Do NOT use to check whether funds are held before sending — use haven_check_funds.',
    },
    behavior:
      'Sends the amount by redeeming the agent\'s on-chain budget delegation, account to recipient with no funding leg. ' +
      'Budget, recipient and expiry are enforced on-chain while the transfer is prepared, so a request outside them is declined before any money moves or any signing — never queued for a human to approve. ' +
      'The agent\'s signing key signs the account\'s typed data; a current signer refuses any that does not match the payment\'s hash (USEROP_BINDING_MISMATCH), an older signer signs it and the account rejects it on-chain. Haven never receives the key.',
    nextActionGuidance:
      'On a decline, report the reason to the user and ask them to grant or raise the budget in Haven — there is nothing to poll and no approval will arrive. ' +
      'After a successful send, poll haven_get_payment_status until nextAction=none.',
  },
  reportSettlementEvidence: {
    summary:
      'Report a payment\'s real merchant settlement transaction hash so Haven can verify it on-chain and record it.',
    behavior:
      'Pass payment_id and, when you hold one, settlement_tx_hash (0x + 64 hex chars) — from PAYMENT-RESPONSE or a prior settlement_tx_hash. On EIP-3009 also pass payment_header (the header you retried the merchant with) or the report is refused. Omitting settlement_tx_hash succeeds as a no-op — nothing is checked or recorded, and no network call is made. Haven verifies on-chain before recording a hash; a zero, mismatched, or reverted hash is refused. Your own payments only.',
    nextActionGuidance:
      'code SETTLEMENT_PROOF_HEADER_MISSING: call again adding payment_header. ' +
      'code SETTLEMENT_NOT_RECORDED (refusal_reason present): the payment\'s funding is confirmed and this hash was not accepted for it — do not retry it; refusal_reason carries why, verbatim. ' +
      'code DELIVERED_UNSETTLED: not verified, do not retry — poll haven_get_payment_status. code SETTLEMENT_PENDING (retryable:true): not mined or RPC unreachable — report the same hash again shortly.',
  },
} as const satisfies Record<string, ToolDescription>

export type SharedToolKey = keyof typeof toolDescriptions
