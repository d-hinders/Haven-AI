/**
 * #2810 — the CATALOG / QUOTE / PREPARE capability of the hosted MCP surface,
 * carved out of `tools.ts` (which stays the compatibility facade `index.ts`,
 * `server.ts`, tests and embedders import).
 *
 * Six tools, one owner:
 *
 *   catalog    haven_discover_tools, haven_submit_catalog_entry
 *   quote      haven_quote_mcp_tool, haven_quote_catalog_purchase
 *   pay        haven_pay_mcp_tool
 *   prepare    haven_prepare_catalog_purchase
 *
 * The handler bodies moved VERBATIM: names, schemas (`tools/contracts.ts`),
 * success/failure shapes, request-context behaviour and agent guidance are
 * unchanged, and so is the distinction this slice exists to hold — an
 * INFORMATIONAL quote (`haven_quote_*`) reserves no price and creates no
 * intent, while a CAPPED preparation (`haven_prepare_catalog_purchase`,
 * `haven_pay_mcp_tool`) re-quotes live and checks the required cap against the
 * option it actually selected. Scheme preference and selected-option pricing
 * are not a way around the cap: `priceSelectedOption` prices the SELECTED
 * entry, and `readMaxAmountCap` refuses when it is absent.
 *
 * DEPENDENCY RULE (epic #2806): this module imports the #2807 contract and
 * parsing seams and the #2808 shared support, and NEVER another capability
 * module. Helpers it shares with a sibling slice — `runTool`, `parseStrict`,
 * `buildAgentGuidance`, `isPendingApproval`, `buildX402SigningContext`,
 * `serializeMcpTransport` — are imported from that shared ownership, never
 * copied here.
 *
 * Two helpers it calls are NOT shared, and stay in support anyway:
 * `quoteMcpToolCall` and `getUsableCatalogMcpEntry` have this capability as
 * their only consumer, which by the epic's own rule would make them ours. The
 * argument for leaving them is recorded per-export in
 * `tools/support/shared-helper-ownership.test.ts`, not hand-waved here — in
 * short, `quoteMcpToolCall` is the wrapper around the #1271/#1301 bounded
 * same-origin discovery perimeter and moving it forks a pattern
 * `packages/mcp` also implements, and `getUsableCatalogMcpEntry`'s refusal
 * shape is pinned by #2811's resume tests, which could not import it from
 * here without breaking the dependency rule above.
 */
import {
  AgentPaymentNextAction,
  AgentPaymentWarningCode,
  HavenApiError,
  HavenClient,
  catalogFundingLegExpected,
  HavenPaymentStateError,
  selectStandardPaymentOption,
  selectX402SettlementScheme,
  type AgentPaymentWarning,
  type X402PaymentRequired,
} from '@haven_ai/sdk'
import type { DiscoveryEntry, DiscoveryHint, HostedToolHandlers, HostedToolName } from './contracts.js'
import { parseStrict } from './parsing.js'
import { delegationAllowanceBlock } from './support/allowance-block.js'
import {
  priceSelectedOption,
  quoteOnAgentChain,
  quoteWarnings,
  readMaxAmountCap,
  requireSettleableSelection,
} from './support/cap-price.js'
import { getUsableCatalogMcpEntry } from './support/catalog-entry.js'
import { refuseUnshareableCheckoutDetails } from './support/checkout-details.js'
import { resolveCatalogCallArguments } from './support/catalog-arguments.js'
import { DELEGATION_EXPIRED_OMITTED_REASON, HostedToolError, runTool } from './support/errors.js'
import {
  buildAgentGuidance,
  catchSettledReplay,
  eip3009ConfirmedReplayResponse,
  paymentStatusHandoff,
  refusalNextStep,
} from './support/guidance.js'
import {
  buildX402SigningContext,
  quoteMcpToolCall,
  serializeMcpTransport,
} from './support/mcp-context.js'
import {
  budgetEndedWarningMessage,
  buildMcpToolQuoteResponse,
  isPendingApproval,
  runQuoteBudgetPrecheck,
} from './support/quote-response.js'

/**
 * The tools this capability owns, as a tuple so the set is data rather than a
 * comment. `satisfies` pins every entry to a real `HostedToolName`, and
 * `createToolHandlers`' `HostedToolHandlers` annotation refuses a surface
 * where a tool ends up with NO owner (TS2741 names the missing one).
 *
 * It does NOT refuse a tool owned TWICE — a key re-declared in the facade
 * literal after the spread shadows this module silently, and `tsc` exits 0 on
 * it (#2809 measured that). The disjointness of this tuple against the
 * facade's own literal is asserted in
 * `tools/support/shared-helper-ownership.test.ts`.
 */
export const CATALOG_PURCHASE_TOOLS = [
  'haven_discover_tools',
  'haven_submit_catalog_entry',
  'haven_quote_mcp_tool',
  'haven_pay_mcp_tool',
  'haven_quote_catalog_purchase',
  'haven_prepare_catalog_purchase',
] as const satisfies readonly HostedToolName[]

export type CatalogPurchaseToolName = (typeof CATALOG_PURCHASE_TOOLS)[number]

/** #3100: the structured hint for one catalog row, or the reason it has none. */
function discoveryHintFor(entry: {
  id: string
  protocol: string
  status: string
  toolName: string | null
  resourceUrl: string
  // #4823: provenance decides the MCP hint. A self-submitted (`ingestion`)
  // row is listed to agents but the agent detail read answers it 404, so
  // haven_quote_catalog_purchase { catalog_id } is a dead end for it; the
  // by-URL quote tool is the path that works on both runtimes.
  source?: string
  // #3769: the row's declared HTTP call shape, carried into a
  // haven_quote_x402 hint the tool accepts VERBATIM.
  httpMethod?: string | null
  bodyExample?: Record<string, unknown> | null
}): DiscoveryHint {
  if (entry.protocol !== 'mcp') {
    // #3769: a GET-only hint for a POST-declared resource described a call
    // the merchant cannot answer usefully (Anchor's token price answers a
    // GET 402 but its paid call is a POST with a {symbol} body). The hint
    // carries the declared shape; a row that declares none stays GET-only.
    const args: { url: string; method?: string; headers?: Record<string, string>; body?: string } = {
      url: entry.resourceUrl,
    }
    if (entry.httpMethod) args.method = entry.httpMethod
    if (entry.bodyExample) {
      // #5249: the body travels with its Content-Type. No tool infers one: a
      // merchant kit refuses a product with an `input_schema` without it, and
      // any other API would receive the paid call as plain text.
      args.headers = { 'Content-Type': 'application/json' }
      args.body = JSON.stringify(entry.bodyExample)
    }
    return { suggested_tool: 'haven_quote_x402', suggested_arguments: args }
  }
  if (entry.status === 'degraded') {
    return {
      suggested_tool_omitted_reason:
        'this catalog row is degraded (its live price could not be re-verified), so ' +
        'haven_quote_catalog_purchase refuses it; quote the merchant yourself with ' +
        'haven_quote_mcp_tool { merchant_url, tool_name, arguments }',
    }
  }
  if (!entry.toolName) {
    return {
      suggested_tool_omitted_reason:
        'this catalog row carries no tool_name, so haven_quote_catalog_purchase refuses it; ' +
        'read the merchant\'s tool list yourself, then haven_quote_mcp_tool { merchant_url, tool_name, arguments }',
    }
  }
  // #4823: a self-submitted row is listed to agents but the agent detail read
  // answers it 404 (`routes/catalog.ts` serves `source: 'ingestion'` rows only
  // to non-agents), so the catalog-id hint was a dead end on the hosted
  // runtime. Point at the by-URL quote tool instead — the same path the local
  // runtime already names, and the one that works for this row on both.
  if (entry.source === 'ingestion') {
    return {
      suggested_tool: 'haven_quote_mcp_tool',
      suggested_arguments: { merchant_url: entry.resourceUrl, tool_name: entry.toolName },
    }
  }
  return { suggested_tool: 'haven_quote_catalog_purchase', suggested_arguments: { catalog_id: entry.id } }
}

/**
 * This capability's handler contribution to `createToolHandlers`.
 *
 * The return type is keyed on the tuple above, so adding a name there without
 * a handler (or a handler without a name) is a compile error here rather than
 * a runtime registry issue discovered at server boot.
 */
export function createCatalogPurchaseHandlers(
  haven: HavenClient,
): HostedToolHandlers<CatalogPurchaseToolName> {
  return {
    haven_discover_tools: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_discover_tools', input)
        const entries = await haven.discoverTools({
          category: args.category,
          search: args.search,
          rail: args.rail,
          verified: args.verified,
        })
        return entries.map((entry): DiscoveryEntry => ({
          id: entry.id,
          name: entry.name,
          description: entry.description,
          category: entry.category,
          resource_url: entry.resourceUrl,
          rail: entry.rail,
          protocol: entry.protocol,
          tool_name: entry.toolName,
          tool_arguments: entry.toolArguments,
          // #3769: how a purchase calls this row. Wire-shaped snake_case,
          // absent when the backend predates #3769 (the SDK fields are
          // optional). `tool_arguments_schema` is what tells the agent a row
          // accepts caller `arguments` on haven_prepare_catalog_purchase —
          // and WHICH arguments it needs.
          ...(entry.toolArgumentsSchema !== undefined
            ? {
                tool_arguments_schema: entry.toolArgumentsSchema,
                http_method: entry.httpMethod ?? null,
                body_type: entry.bodyType ?? null,
                body_example: entry.bodyExample ?? null,
              }
            : {}),
          price_display: entry.priceDisplay,
          price_atomic: entry.priceAtomic,
          // Catalog price is a last-verified hint, NOT authoritative. Always
          // confirm the real price from the merchant's live 402 (returned as
          // payment_required / amount_atomic by haven_pay_mcp_tool) before
          // showing a price to the user or paying.
          price_is_indicative: true,
          asset: entry.asset,
          network: entry.network,
          // #3839: the transfer methods the merchant last advertised, and the
          // catalog-based funding-leg hint from them — information at CHOICE
          // time, before any quote. A hint, not a prediction: the live quote's
          // `expected_funding_leg` stays authoritative. `"unknown"`, never
          // null, when nothing is recorded (null means "agent read failed" on
          // the quote tools).
          asset_transfer_methods: entry.assetTransferMethods ?? null,
          funding_leg_expected: catalogFundingLegExpected(entry.assetTransferMethods),
          status: entry.status,
          verified_at: entry.verifiedAt,
          source: entry.source,
          domain_verified: entry.domainVerified,
          verified_payable: entry.verifiedPayable,
          // #3078: the merchant the entry belongs to — wire-shaped (snake_case)
          // like the rest of this map. `is_test_merchant` is the structural
          // signal for skipping Haven's own test content. Absent when the
          // backend predates the merchant layer (the SDK field is optional).
          ...(entry.merchant
            ? {
                merchant: {
                  id: entry.merchant.id,
                  slug: entry.merchant.slug,
                  name: entry.merchant.name,
                  listing_status: entry.merchant.listingStatus,
                  is_test_merchant: entry.merchant.isTestMerchant,
                },
              }
            : {}),
          // Hosted surface is keyless: x402 entries start with the quote half
          // of the split flow; MCP entries start with the read-only catalog
          // quote, which leads into the GUIDED preflight
          // (haven_prepare_catalog_purchase — live quote, cap, rail-aware
          // allowance check from the catalog_id, #1306). #1547: this field
          // once said haven_pay_mcp_tool while the prose said prepare, and
          // structured fields win over prose by this server's own
          // instructions. #3100 (epic #3105, decision 4): the hint now carries
          // `suggested_arguments` the suggested tool accepts VERBATIM — which
          // is why it points at the cap-free quote rather than prepare:
          // prepare REQUIRES a spending cap the server must never invent, so
          // a verbatim hint for it cannot exist; the quote's own guidance
          // takes the agent to prepare with the user's cap.
          // #1328: the 'mpp' rail's only-ever catalog row (the Haven MPP demo
          // resource) is delisted with the mpp_demo retirement, so this
          // fallback is unreachable today; it stays x402 rather than naming a
          // deleted tool in case a future non-demo 'mpp' rail entry appears.
          // A degraded row, or one without tool_name, is refused by the quote
          // tool itself (getUsableCatalogMcpEntry → CATALOG_ENTRY_UNUSABLE), so
          // it gets the REASON instead of a hint that 409s on the first hop
          // (haven-reviewer round 2 on #3113; same rule as the local runtime).
          ...discoveryHintFor(entry),
        }))
      }),

    haven_pay_mcp_tool: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_pay_mcp_tool', input)
        // #1351: shape-check the cap FIRST — a contradictory cap is refused
        // here, before the merchant is even contacted.
        const cap = readMaxAmountCap(args, { required: true })
        try {
          // #1271: a base merchant URL is accepted. The probe runs against the
          // URL as given first; only a non-402 miss triggers one bounded
          // same-origin discovery pass and ONE retry at the discovered endpoint.
          // #1306: shared with haven_prepare_catalog_purchase — see there.
          // #1348: prefetch the agent in parallel with the (slow) merchant
          // probe purely as a delegateAddress hint for createX402Intent. A
          // prefetch failure is IGNORED here — createX402Intent then runs its
          // own internal fetch and fails exactly as it always did, so error
          // shape and ordering are unchanged. One exception since #5205: a
          // challenge spanning two payable chains with the agent unread is
          // refused (X402_AGENT_CHAIN_UNKNOWN) instead of guessing an entry.
          // #1456: yields the AGENT, not just its delegate address — the
          // settlement-scheme rule needs the account's rail, and #1348 pins
          // this path to exactly ONE agent round-trip. A second GET for one
          // field would break that budget (its test caught precisely that).
          const agentPrefetch = haven.getAgent().then(
            (a) => a,
            () => undefined,
          )
          const { quote: fetchedQuote, merchantUrl } = await quoteMcpToolCall(haven, {
            merchantUrl: args.merchant_url as string,
            toolName: args.tool_name as string,
            toolArguments: (args.arguments as Record<string, unknown> | undefined) ?? {},
            idempotencyKey: args.idempotency_key as string | undefined,
          })
          const prefetchedAgent = await agentPrefetch
          // #5205: re-described for the agent's chain before anything reads it —
          // see `quoteOnAgentChain`.
          const quote = quoteOnAgentChain(fetchedQuote, prefetchedAgent)
          const prefetchedDelegate = prefetchedAgent?.delegateAddress

          // Both halves of the #1450 rule: the merchant must advertise erc7710
          // AND the account must be on the delegation rail. #1453's selector is
          // the single place that rule lives. A prefetch FAILURE deliberately
          // yields the 3009 path — guessing 'delegation' would build a request
          // the backend then refuses, and this tool's pre-#1456 behaviour was
          // 3009 anyway. (#2054: at an erc7710-ONLY merchant there is no 3009
          // path to yield to, so a failed prefetch — or a legacy rail — gets
          // the actionable refusal from `requireSettleableSelection` instead
          // of a "no compatible payment option" that names the wrong cause.)
          const paySelection = requireSettleableSelection(
            selectX402SettlementScheme(
              (quote.paymentRequired as X402PaymentRequired).accepts,
              { delegationRail: prefetchedAgent?.executionRail === 'delegation' },
            ),
            (quote.paymentRequired as X402PaymentRequired).accepts,
            { known: prefetchedAgent !== undefined, value: prefetchedAgent?.executionRail },
          )

          // Enforce the required price cap against the LIVE merchant price,
          // before creating any intent — funding or settlement child.
          // The catalog price is only a hint. #1351: a human cap binds to the
          // LIVE asset/decimals.
          //
          // #2051: this now runs AFTER scheme selection and prices the option
          // that will ACTUALLY be authorized, not whichever entry
          // `selectStandardPaymentOption` happened to return. See
          // `priceSelectedOption`. #2054 removed the `?? quote.accepted`
          // fallback: `requireSettleableSelection` above guarantees a non-null
          // selection, so quote, cap, and authorize all read ONE option — a
          // fallback that could name a different entry than the one authorized
          // is exactly the #2051 defect class.
          //
          // Moving it below the agent prefetch changes no error ordering: the
          // prefetch is `.then(a => a, () => undefined)`, so it cannot throw.
          const priced = priceSelectedOption(cap, paySelection.option)

          // #4872: a required checkout detail this agent cannot share refuses
          // HERE — after the quote, cap and scheme, before any funding intent
          // or settlement child exists — sized for the option actually paid.
          await refuseUnshareableCheckoutDetails(haven, quote.paymentRequired as X402PaymentRequired, paySelection.option, {
            idempotencyKey: args.idempotency_key as string | undefined,
          })

          if (paySelection.scheme === 'erc7710') {
            const prepared = await haven.prepareX402Erc7710(
              quote.paymentRequired as X402PaymentRequired,
              {
                resourceUrl: merchantUrl,
                delegationRail: true,
                // Persisted so haven_settle_mcp_tool can rehydrate the
                // merchant call by payment_id instead of the agent
                // re-threading merchant_url/tool_name/arguments/mcp_transport —
                // same contract as this tool's EIP-3009 branch below and the
                // catalog tool's erc7710 branch.
                mcpCallContext: {
                  merchantUrl,
                  toolName: args.tool_name as string,
                  arguments: (args.arguments as Record<string, unknown> | undefined) ?? {},
                  ...(quote.mcpTransport ? { mcpTransport: quote.mcpTransport } : {}),
                },
                // #3042 (scan B2, measured live on dev): this branch never
                // passed the key, so a retried call minted a SECOND
                // independently-signable settlement child — on this scheme
                // the signed artifact IS spend authority. The backend has
                // deduped on it all along (`findX402IntentByIdempotencyKey`
                // before the shape branch). EXPLICIT key only, as #2041 did in
                // plain-http-x402.ts — NOT the 3009 branch's
                // `?? quote.idempotencyKey`: on the MCP quote path that
                // fallback is never null (the SDK derives a 5-minute-bucket
                // key without the tool arguments), so it would silently
                // dedupe unkeyed calls too — a `submitted` child answering 409
                // for the rest of the bucket, two different `arguments` at one
                // price colliding. Auto-keys are scan F3, designed on purpose.
                ...(args.idempotency_key ? { idempotencyKey: args.idempotency_key } : {}),
              },
            ).catch(catchSettledReplay)
            // #3417: a replayed key whose payment already settled is a done state,
            // not the transient 500 it used to surface as — answer with the original.
            if ('settledReplay' in prepared) return prepared.settledReplay
            // #3497 item 4: the same visibility block #3476 gave
            // `haven_pay_x402_quote`, now on `haven_pay_mcp_tool`'s erc7710
            // branch too — built from the settlement child's own asset/amount
            // (the entry the selector chose), through the pure allowances read.
            // Visibility only: never refuses, and a failed read degrades to
            // `sufficient: null` with a warning, exactly as on the plain-HTTP
            // sibling.
            const allowance = await delegationAllowanceBlock(
              haven,
              prefetchedAgent,
              prepared.settlement.amountAtomic,
              prepared.settlement.asset,
            )
            return {
              payment_id: prepared.paymentId,
              settlement_scheme: 'erc7710',
              settlement: {
                scheme: 'erc7710',
                funding_leg: false,
                merchant_pay_to: prepared.settlement.merchantPayTo,
                facilitator_addresses: prepared.settlement.facilitatorAddresses,
              },
              // #2051: the amount ACTUALLY authorized, from the option this
              // branch selected — not the unselected standard entry's price.
              // Reporting the standard entry's number is what let a steered
              // cap bypass look like a 1 USDC purchase in the agent's own
              // logs.
              amount_atomic: prepared.settlement.amountAtomic,
              amount: priced.amount,
              token: priced.token,
              ...(allowance.allowance ? { allowance: allowance.allowance } : {}),
              merchant_url: merchantUrl,
              ...(merchantUrl !== args.merchant_url
                ? { merchant_url_discovered_from: args.merchant_url }
                : {}),
              tool_name: args.tool_name,
              arguments: args.arguments ?? {},
              ...(quote.mcpTransport
                ? { mcp_transport: serializeMcpTransport(quote.mcpTransport) }
                : {}),
              ...buildAgentGuidance({
                nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
                nextTool: 'haven_sign',
                nextArguments: { payment_id: prepared.paymentId },
                safeToContinue: true,
                reason:
                  'Sign locally: call next_tool with next_arguments EXACTLY as given — the signer ' +
                  "fetches the settlement child itself and verifies its caveats against Haven's " +
                  'signed context before signing. Then call haven_settle_mcp_tool with ' +
                  'payment_id and the returned signature — merchant_url/tool_name/arguments/' +
                  'mcp_transport are OPTIONAL there: Haven rehydrates them by payment_id. ' +
                  'Do NOT pass payment_header: on this scheme Haven assembles it at settle, so ' +
                  'there is nothing to build locally and no funding transaction to wait for.',
                summary: {
                  payment_id: prepared.paymentId,
                  status: 'pending_signature',
                  // #2051: same correction as the top-level fields — the
                  // summary is what an agent surfaces to the user.
                  amount: priced.amount,
                  amount_atomic: prepared.settlement.amountAtomic,
                  token: priced.token,
                  network: prepared.settlement.network,
                  expires_at: undefined,
                  product: args.tool_name,
                },
                warnings: [
                  ...allowance.warnings,
                  ...quoteWarnings({
                    capped: cap.kind !== 'none',
                    // The child's own short expiry is the binding window here,
                    // not the intent's — no quote-expiry warning applies.
                    expiresAt: undefined,
                    ...(merchantUrl !== args.merchant_url
                      ? { discoveredFrom: args.merchant_url }
                      : {}),
                  }),
                ],
              }),
            }
          }

          const intent = await haven.createX402Intent(
            quote.paymentRequired as X402PaymentRequired,
            {
              idempotencyKey: args.idempotency_key ?? quote.idempotencyKey,
              ...(prefetchedDelegate ? { delegateAddress: prefetchedDelegate } : {}),
              // #1307: persist the merchant call context so haven_settle_mcp_tool /
              // haven_complete_mcp_tool can rehydrate it by payment_id instead of
              // the agent re-threading merchant_url/tool_name/arguments/mcp_transport.
              mcpCallContext: {
                merchantUrl,
                toolName: args.tool_name as string,
                arguments: (args.arguments as Record<string, unknown> | undefined) ?? {},
                ...(quote.mcpTransport ? { mcpTransport: quote.mcpTransport } : {}),
              },
            },
          )
          // #3497 item 4: the block rides the 3009 shape too. The amount/token
          // compared are `createX402Intent`'s OWN authorization facts, so the
          // figure can never describe a different option than the one this
          // intent funds — same rule as the plain-HTTP sibling's comment.
          const allowance = await delegationAllowanceBlock(
            haven,
            prefetchedAgent,
            intent.amountAtomic,
            intent.asset,
          )
          return {
            ...buildX402SigningContext(intent, args.include_signing_payload === true),
            // #1549: the raw merchant 402 PaymentRequired is COMPACT-trimmed.
            // The fast path never reads it from here — #1355 persists it at
            // authorize and the signer fetches it by payment_id — so on every
            // purchase it was pure token cost (the largest block, repeating
            // the accepts[] the x402 block already summarises). It returns
            // under include_signing_payload=true (same #1272 escape as
            // typed_data: re-run with the SAME idempotency_key), which is what
            // an older signer/backend or the step-by-step
            // haven_x402_sign_header path uses.
            ...(args.include_signing_payload === true
              ? { payment_required: quote.paymentRequired }
              : {}),
            // Authorized amount for this call — a ceiling the merchant settles
            // at or below (maxAmountRequired ?? amount). Show THIS to the user
            // as the maximum, not any catalog price (which is indicative/stale).
            amount_atomic: quote.amountAtomic,
            amount: quote.amount,
            token: quote.token,
            ...(allowance.allowance ? { allowance: allowance.allowance } : {}),
            // Request details to pass back to haven_complete_mcp_tool after
            // signing. The RESOLVED endpoint (#1271), not the input as given —
            // settle/complete must hit the same URL the 402 came from.
            merchant_url: merchantUrl,
            ...(merchantUrl !== args.merchant_url
              ? { merchant_url_discovered_from: args.merchant_url }
              : {}),
            tool_name: args.tool_name,
            arguments: args.arguments ?? {},
            ...(quote.mcpTransport ? { mcp_transport: serializeMcpTransport(quote.mcpTransport) } : {}),
            // #1308: machine-readable next step — the agent follows this
            // before parsing any prose.
            ...buildAgentGuidance({
              nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
              nextTool: 'haven_sign_x402',
              nextArguments: { payment_id: intent.paymentId },
              safeToContinue: true,
              reason:
                'Sign locally: call next_tool with next_arguments EXACTLY as given — the ' +
                'signer fetches payment_required itself; only if it reports the context carried ' +
                'none, re-run this tool with the SAME idempotency_key plus ' +
                'include_signing_payload=true and re-call the signer with its payment_required ' +
                'added VERBATIM), then ' +
                'haven_settle_mcp_tool with the returned ' +
                'signature + payment_header and the merchant_url/tool_name/arguments/mcp_transport ' +
                'from this response.',
              summary: {
                payment_id: intent.paymentId,
                status: intent.status,
                amount: quote.amount,
                amount_atomic: quote.amountAtomic,
                token: quote.token,
                network: intent.network,
                expires_at: intent.expiresAt,
                product: args.tool_name,
              },
              warnings: [
                ...allowance.warnings,
                ...quoteWarnings({
                  capped: cap.kind !== 'none',
                  expiresAt: intent.expiresAt,
                  ...(merchantUrl !== args.merchant_url ? { discoveredFrom: args.merchant_url } : {}),
                }),
              ],
            }),
          }
        } catch (err) {
          if (err instanceof HavenPaymentStateError && isPendingApproval(err.status)) {
            return {
              payment_id: err.paymentId,
              status: 'pending_approval',
              payload_hash: null,
              // #1308: over-budget is a USER decision — never continue silently.
              // #2101: this is a DECLINE, not a queue. next_action is the field the
              // agent contract says to follow FIRST, so it must say stop — prose
              // saying "do not wait" beside a next_action of wait_for_user_approval
              // is a payload that contradicts itself, and the field wins.
              ...buildAgentGuidance({
                nextAction: AgentPaymentNextAction.StopAndTellUser,
                // #3101: omitted + reason when the id is unknown (decision 3).
                ...paymentStatusHandoff(err.paymentId),
                safeToContinue: false,
                reason:
                  'The amount exceeds the remaining budget, so the payment was declined. ' +
                  'Nothing is queued and no approval will arrive: tell the user, and ask the ' +
                  'wallet owner to raise the budget in Haven. Do NOT re-quote, re-pay, or poll.',
                summary: { payment_id: err.paymentId ?? 'unknown', status: 'pending_approval' },
              }),
            }
          }
          // #3527: a settled EIP-3009 replay (the funding leg already
          // confirmed — the backend's pre-check and `delegationReplay` both
          // treat it as replayable) used to surface here as a bare
          // HavenApiError/API_ERROR. Split by merchant-leg evidence instead
          // of rethrowing — never a fresh funding sign for an idempotency
          // key that already funded a payment.
          if (err instanceof HavenPaymentStateError && err.status === 'confirmed') {
            return eip3009ConfirmedReplayResponse(haven, err)
          }
          throw err
        }
      }),

    haven_quote_mcp_tool: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_quote_mcp_tool', input)
        const toolArguments = (args.arguments as Record<string, unknown> | undefined) ?? {}
        // #2991: prefetch the agent so the quote can PREDICT the settlement
        // scheme prepare/pay will actually select (expected_settlement_scheme
        // / expected_funding_leg). Started BEFORE quoteMcpToolCall so it
        // dedupes with quoteMcpX402's own internal getAgent() read
        // (AccountReads' in-flight cache — #1456's one-round-trip budget is
        // unaffected). Non-throwing, same `.then(a => a, () => undefined)`
        // convention as the pay/prepare prefetches: a failed read degrades
        // the prediction to null + a warning, never a quote-tool failure.
        const agentPrefetch = haven.getAgent().then(
          (a) => a,
          () => undefined,
        )
        const { quote: fetchedQuote, merchantUrl } = await quoteMcpToolCall(haven, {
          merchantUrl: args.merchant_url as string,
          toolName: args.tool_name as string,
          toolArguments,
        })
        const agent = await agentPrefetch
        // #5205: re-described for the agent's chain before anything reads it —
        // see `quoteOnAgentChain`.
        const quote = quoteOnAgentChain(fetchedQuote, agent)
        // #3967: the quote-time budget pre-check (record_refusal: false — a
        // quote never writes to the refusals ledger), on the option pay will
        // actually select. Degrades to sufficient: null + a warning, never a
        // refusal; the shared builder turns the outcome into the
        // budget_check block, the warning, and safe_to_continue.
        const budgetPrecheck = await runQuoteBudgetPrecheck(haven, quote, agent)
        return buildMcpToolQuoteResponse({
          quote,
          merchantUrl,
          toolName: args.tool_name as string,
          toolArguments,
          requestedMerchantUrl: args.merchant_url as string,
          agent,
          budgetPrecheck,
        })
      }),

    haven_prepare_catalog_purchase: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_prepare_catalog_purchase', input)
        // #1351: the cap is REQUIRED here and its shape is checked before the
        // catalog is even read — an uncapped or contradictory guided purchase
        // makes zero network calls.
        const cap = readMaxAmountCap(args, { required: true })
        try {
          // 1. Load a chain-scoped, usable MCP catalog row. The quote and
          // paid-preflight paths intentionally share this refusal contract.
          const entry = await getUsableCatalogMcpEntry(haven, args.catalog_id as string)

          // 1b. #3769: resolve the merchant call arguments. A row that
          // declares an argument schema accepts caller `arguments` (merged
          // over the row's pinned ones and validated against the schema); a
          // row without one is a fixed SKU and REFUSES caller arguments.
          // Either refusal happens HERE, before step 2's quote — the
          // pre-intent contract ("refused before any payment exists") holds
          // for invalid arguments exactly as for an over-budget cap.
          const callArguments = resolveCatalogCallArguments(
            entry,
            args.arguments as Record<string, unknown> | undefined,
          )

          // 2. Run the LIVE quote against the catalog entry's own merchant —
          // the SAME probe haven_pay_mcp_tool uses, shared rather than
          // duplicated (#1306 review requirement). #1348: the Haven reads this
          // preflight needs START here and overlap the probe's latency — the
          // slowest leg of this preflight. Failure semantics are unchanged by
          // design: the quote is AWAITED first, so its error still wins when
          // several legs fail; the agent read stays a hard pre-intent refusal
          // (#1319). #3054: the budget pre-check is NO LONGER overlapped
          // here — it is a single POST the tool can only issue once the
          // selected option's asset/amount are known (#2051), so it runs at
          // step 5b; the round-trip COUNT is unchanged (it replaced the
          // allowances GET), only its position moved after the quote.
          const agentPromise = haven.getAgent()
          agentPromise.catch(() => {}) // awaited at step 5; guard the gap
          const { quote: fetchedQuote, merchantUrl } = await quoteMcpToolCall(haven, {
            merchantUrl: entry.resourceUrl,
            toolName: entry.toolName,
            // #3769: the resolved call arguments (row preset merged with the
            // validated caller `arguments`), not the row preset alone.
            toolArguments: callArguments,
            idempotencyKey: args.idempotency_key as string | undefined,
            // #3774: the catalog tools take no URL argument to correct.
            egressTarget: 'catalog',
          })

          // 3. Resolve the account's RAIL. A hard pre-intent refusal (#1319):
          // every check below branches on it, so a failed read cannot be
          // degraded here the way the allowance read at step 5 can.
          const agent = await agentPromise
          // #5205: re-described for the agent's chain before anything reads it —
          // see `quoteOnAgentChain`.
          const quote = quoteOnAgentChain(fetchedQuote, agent)
          const rail = agent.executionRail

          // 4. Both halves of the #1450 rule: the merchant must advertise
          // erc7710 AND the account must be on the delegation rail. #1453's
          // selector is the single place that rule lives; #1547 wired it into
          // this guided path, which was hard-wired to the 3009 funding leg —
          // the recommended catalog route forced the fallback scheme while
          // haven_pay_mcp_tool got the preferred one. Unlike that tool's
          // prefetch, the agent read here is a hard pre-intent refusal
          // (#1319), so the rail is always known by this point.
          //
          // #2051 moved this ABOVE the cap and budget checks so both can be
          // asked about the option that will actually be authorized. Nothing
          // between here and the branch talks to the merchant or creates an
          // intent, so "refused before any funds move" is unchanged; the
          // reordering only means a failing agent read now surfaces ahead of a
          // cap violation, and that read was already a hard refusal one line
          // above.
          const catalogSelection = requireSettleableSelection(
            selectX402SettlementScheme(
              (quote.paymentRequired as X402PaymentRequired).accepts,
              { delegationRail: rail === 'delegation' },
            ),
            (quote.paymentRequired as X402PaymentRequired).accepts,
            // Unlike the pay tool's prefetch, the agent read here is a hard
            // pre-intent refusal (#1319) — the rail is always known.
            { known: true, value: rail },
          )

          // 5. A cap is REQUIRED on this guided path (readMaxAmountCap above,
          // before any network call) — no cap_warning softness. Enforced
          // BEFORE any intent is created, funding or settlement child
          // (mutation-tested: reordering this after createX402Intent below
          // must fail a test). #1351: a human cap resolves against the LIVE
          // asset/decimals, never the catalog's indicative price. #2051: and
          // against the SELECTED option's asset/decimals, never the
          // unselected standard entry's — see `priceSelectedOption`.
          // #2054: no `?? quote.accepted` fallback — `requireSettleableSelection`
          // above guarantees the selection, so the cap, the budget pre-check,
          // and the authorize all read ONE option.
          const priced = priceSelectedOption(cap, catalogSelection.option)
          const authorizedAsset = catalogSelection.option.asset

          // 5b. Rail-aware allowance/budget pre-check (#3054: the DECISION is
          // server-side now). One Haven round trip — POST
          // /machine-payments/budget-precheck — replaces the GET
          // /machine-payments/allowances read this block used to make, so
          // the preflight's Haven traffic is unchanged on every path (#1348
          // budget). The backend runs the SAME derived-budget compare this
          // tool used to run locally (#1090 derived budgets + the #1145
          // enforcer read, never agent_allowances), and an over-budget quote
          // is refused THERE — through refuse(), source 'hosted_prepare' —
          // so the payment_refusals ledger records what Haven's guardrail
          // decided. The refusal comes back as a decided 403 and step 6
          // relays it byte-identically. A failed pre-check NEVER fails the
          // preflight: any other outcome (transport error, a 410 from a
          // retired rail, a legacy-rail account, an older backend without
          // the route) degrades to sufficient: null with a warning, exactly
          // as the failed allowances read did — the on-chain policy remains
          // the actual gate either way.
          const warnings: AgentPaymentWarning[] = []
          // #3464: the preflight block is narrowed to the delegation rail —
          // proven by exhaustion, not declared: POST /x402 answers 410 for
          // every retired rail (#1986) and `budget-precheck` 410s them the
          // same way (`budget-precheck-guards.ts`), so no retired-rail
          // account can complete step 3's agent read and reach this block.
          // The guard below keeps that proof machine-checked: if a retired
          // rail ever reaches here on a stubbed or drifted backend, the
          // preflight degrades to `sufficient: null` with a warning — never a
          // fabricated 'legacy'/'allowance_module' row. `rail` above is read
          // from `HavenAgent.executionRail`, whose declared union is untouched.
          // On the settlement scheme this guard sits AFTER the selector
          // (#2054): a legacy agent at an erc7710-only merchant still gets
          // the selector's rail-named refusal, not a budget null.
          let allowanceBlock: {
            rail: 'delegation'
            sufficient: boolean | null
            remaining_atomic?: string
            source: 'active_delegations'
            /** #3464: canonical camelCase names — the SAME spelling `haven_get_agent`'s `allowances[]` rows report. */
            remainingAtomic?: string
            /** #4458: the backend's ISO 8601 `budget_ended_at` when the refusal was `delegation_expired`. */
            budgetEndedAt?: string
          } | null
          if (rail !== 'delegation') {
            allowanceBlock = null
            warnings.push({
              code: AgentPaymentWarningCode.AllowanceCheckUnavailable,
              message:
                `This agent's account is on the '${rail}' rail, which is retired and cannot purchase — ` +
                'no preflight budget figure is reported. The on-chain policy remains the actual spend gate; ' +
                're-onboard the account on the delegation rail to pay this merchant.',
            })
          } else {
            const source = 'active_delegations' as const
            try {
            // #2051: asked about the SELECTED option's asset and amount —
            // the option that will actually be authorized, not a cheap
            // standard entry sailing past a small budget while an expensive
            // erc7710 entry is what gets authorized. The compare runs
            // server-side now; this shape only carries the quote facts.
            // #1319: `remaining_is_from_chain` rides back on sufficiency,
            // and an OPTIMISTIC remaining still reports a real
            // sufficient: true — only the warning below distinguishes it.
            const precheck = await haven.precheckBudget({
              chainId: agent.chainId,
              token: authorizedAsset,
              amountAtomic: priced.amountAtomic,
              merchantTo: catalogSelection.option.payTo,
              // The merchant resource being bought — the ledger dedupe
              // window's discriminating column — never this request's URL.
              // #3527: the two settlement schemes persist a DIFFERENT value
              // into the stored x402 row's own resource column at authorize
              // time — erc7710 persists the caller's resourceUrl (merchantUrl,
              // step 8 below), eip3009's createX402Intent always persists
              // `paymentRequired.resource.url` (SDK client.ts) — so the
              // replay match at the backend (`isSettledX402Replay`) only ever
              // succeeds when THIS value equals what that scheme will store.
              // Sending merchantUrl unconditionally made a 3009 replay whose
              // resource.url differs from the discovered merchant URL a false
              // key-collision refusal. Falling back to merchantUrl when the
              // quote carries no resource object keeps erc7710 (and any 3009
              // quote with no declared resource) byte-identical to before.
              resourceUrl:
                catalogSelection.scheme === 'erc7710'
                  ? merchantUrl
                  : ((quote.paymentRequired as X402PaymentRequired).resource?.url ?? merchantUrl),
              // #3492/#3527: a replayed idempotency key whose erc7710 OR
              // eip3009 authorize already settled must not refuse here as
              // over-budget against the now-spent remaining figure — the
              // backend answers sufficient (replay: true) for that exact
              // shape and runs today's compare unchanged for every other one,
              // including a fresh key with no prior payment. #3527: the
              // EFFECTIVE key — the one step 9's `createX402Intent` actually
              // authorizes with (`args.idempotency_key ?? quote.idempotencyKey`,
              // never null on this path) — not just the explicit key, so an
              // agent that never passed one still has its auto-derived
              // 5-minute-bucket key checked against the same row step 9 will
              // replay. The erc7710 branch (step 8) still forwards the
              // EXPLICIT key only, unchanged: its own idempotency key is
              // never auto-derived on this path.
              idempotencyKey:
                catalogSelection.scheme === 'erc7710'
                  ? (args.idempotency_key as string | undefined)
                  : ((args.idempotency_key as string | undefined) ?? quote.idempotencyKey),
            })
            allowanceBlock = {
              rail,
              sufficient: precheck.sufficient,
              remaining_atomic: precheck.remaining_atomic,
              source,
              // The settle-time summary and this block share ONE spelling
              // (#3464): these are the same names `haven_get_agent`'s
              // allowances[] rows carry for the same figures.
              remainingAtomic: precheck.remaining_atomic,
            }
            // #1319: the pre-check above SUCCEEDED — distinct from the catch
            // below, which fires when it fails outright. On the delegation
            // rail, `remaining_atomic` can still be an OPTIMISTIC number:
            // #1145's on-chain enforcer read falls back to the full
            // configured budget (never throws) when the RPC read itself
            // times out, and the wire carries that provenance
            // (`remaining_is_from_chain`) exactly as the allowances read
            // does. `undefined` is not "optimistic", it is "not applicable"
            // (no budget row for the token), so this only warns when the
            // flag is explicitly false.
            if (
              rail === 'delegation' &&
              precheck.remaining_is_from_chain === false
            ) {
              warnings.push({
                code: AgentPaymentWarningCode.AllowanceReadOptimistic,
                message:
                  'The reported remaining delegation budget could not be read live from chain, so ' +
                  `${precheck.remaining_atomic} ${priced.token} atomic is the configured full budget, not a confirmed ` +
                  'live figure. The on-chain policy (the budget caveat enforcer) remains the actual ' +
                  'spend gate at redemption regardless of this report.',
              })
            }
          } catch (err) {
            // The decided over-budget refusal is the ONE failure that is not
            // a degrade: Haven decided the purchase does not fit the budget
            // and has already recorded it (refuse(), source
            // 'hosted_prepare'). It lands here as sufficient: false and step
            // 6 below throws the byte-identical DELEGATION_BUDGET_EXCEEDED
            // refusal the local compare used to produce. #4458 adds its
            // sibling: a typed 403 delegation_expired — the agent's only
            // budget for the token has ENDED — also a decision, also
            // sufficient: false, but with the owner-sets-a-new-budget remedy
            // (step 6 throws DELEGATION_EXPIRED for it). Every other failure
            // — transport down, a retired rail's 410, an older backend
            // without the route — degrades exactly as the failed allowances
            // read did: sufficient: null, a warning, never a refusal.
            const refusalBody =
              err instanceof HavenApiError
                ? (err.body as
                    | { error_code?: string; remaining_atomic?: string; budget_ended_at?: string }
                    | undefined)
                : undefined
            const decided =
              err instanceof HavenApiError &&
              err.statusCode === 403 &&
              refusalBody?.error_code === 'delegation_budget_exceeded'
            const expired =
              err instanceof HavenApiError &&
              err.statusCode === 403 &&
              refusalBody?.error_code === 'delegation_expired'
            if (decided) {
              allowanceBlock = {
                rail,
                sufficient: false,
                remaining_atomic: refusalBody?.remaining_atomic ?? '0',
                source,
                remainingAtomic: (refusalBody?.remaining_atomic ?? '0') as string,
              }
            } else if (expired) {
              // #4458: an ended budget has no remaining figure to report —
              // '0' is the honest one — and the warning carries the end date
              // and the owner's next step, the same words the quote surfaces
              // emit (budgetEndedWarningMessage).
              allowanceBlock = {
                rail,
                sufficient: false,
                remaining_atomic: '0',
                source,
                remainingAtomic: '0',
                budgetEndedAt: refusalBody?.budget_ended_at,
              }
              warnings.push({
                code: AgentPaymentWarningCode.QuoteBudgetEnded,
                message: budgetEndedWarningMessage(refusalBody?.budget_ended_at),
              })
            } else {
              allowanceBlock = { rail, sufficient: null, source }
              warnings.push({
                code: AgentPaymentWarningCode.AllowanceCheckUnavailable,
                message:
                  'Could not read the active delegation budget ' +
                  `for this agent (${err instanceof Error ? err.message : String(err)}). Proceeding without a pre-check — ` +
                  'the on-chain policy remains the actual spend gate; this only affects the guidance shown here.',
              })
            }
          }
          }

          // 6. Over-budget REVERTS at prepare and no approval queue exists
          // anywhere (#1090; the last one died with #2055) — refuse BEFORE any
          // funding intent (mutation-tested: reading agent_allowances here
          // instead of the derived budgets must fail a test).
          // #3054: the DECISION is Haven's now (the pre-check refused
          // server-side and the ledger row is already recorded); this shape
          // is the RELAY of that decision — byte-identical to the refusal
          // the local compare used to throw, characterized below.
          if (rail === 'delegation' && allowanceBlock?.sufficient === false) {
            // #4458: an ENDED budget is its own refusal. The over-budget
            // wording below ("grant or raise the budget") is wrong for it —
            // there is no period left to wait for — so the ended case names
            // the end date and the owner's next step, with its own code and
            // omitted reason (the backend's next_action is the same
            // fund_account_or_raise_allowance: the taxonomy has no renewal
            // action).
            if (allowanceBlock.budgetEndedAt !== undefined) {
              throw new HostedToolError({
                code: 'DELEGATION_EXPIRED',
                message: budgetEndedWarningMessage(allowanceBlock.budgetEndedAt),
                statusCode: 403,
                nextStep: refusalNextStep({
                  nextAction: AgentPaymentNextAction.FundAccountOrRaiseAllowance,
                  nextTool: null,
                  nextToolOmittedReason: DELEGATION_EXPIRED_OMITTED_REASON,
                }),
                suggestedTool: 'haven_get_allowances',
              })
            }
            throw new HostedToolError({
              code: 'DELEGATION_BUDGET_EXCEEDED',
              message:
                `The amount this purchase would authorize (${priced.amountAtomic} ${priced.token} atomic) ` +
                `exceeds the agent's remaining active delegation budget ` +
                `(${allowanceBlock.remaining_atomic} ${priced.token} atomic). ` +
                'There is no approval queue — an over-budget redemption would revert ' +
                'on-chain. Ask the wallet owner to grant or raise the budget in Haven before retrying.',
              statusCode: 403,
              nextStep: refusalNextStep({
                nextAction: AgentPaymentNextAction.FundAccountOrRaiseAllowance,
                nextTool: null,
                nextToolOmittedReason: 'the account needs funds or a higher allowance first; haven_get_allowances shows the numbers',
              }),
              suggestedTool: 'haven_get_allowances',
            })
          }

          // 7. Catalog price is indicative; the live quote above is
          // authoritative — warn (never refuse) when they disagree. Computed
          // BEFORE the scheme branch: both settlement shapes carry it.
          // #2051: compared against the amount that will ACTUALLY be
          // authorized — on erc7710 that is a different accepts[] entry than
          // the quote's, so comparing the quote's would describe a price the
          // user is not being asked to pay.
          if (entry.priceAtomic && entry.priceAtomic !== priced.amountAtomic) {
            warnings.push({
              code: AgentPaymentWarningCode.CatalogPriceDiffers,
              message:
                `The catalog's indicative price (${entry.priceAtomic} atomic) differs from the live ` +
                `merchant quote (${priced.amountAtomic} ${priced.token} atomic). The live quote is authoritative.`,
            })
          }

          // 8. The scheme was selected at step 4 (#2051), so the cap and the
          // budget pre-check could both be asked about the option that will
          // actually be authorized rather than a different accepts[] entry.
          // #4872: the same refusal as haven_pay_mcp_tool, before any intent.
          await refuseUnshareableCheckoutDetails(haven, quote.paymentRequired as X402PaymentRequired, catalogSelection.option, {
            idempotencyKey: args.idempotency_key as string | undefined,
          })

          const catalogCallContext = {
            merchantUrl,
            toolName: entry.toolName,
            arguments: callArguments,
            // #3781: Haven's own catalog row name rides the persisted context
            // so the settle leg can report the catalog tier of the purchase
            // label. Display only — never merchant content (#1349).
            catalogName: entry.name,
            ...(quote.mcpTransport ? { mcpTransport: quote.mcpTransport } : {}),
          }

          if (catalogSelection.scheme === 'erc7710') {
            const prepared = await haven.prepareX402Erc7710(
              quote.paymentRequired as X402PaymentRequired,
              {
                resourceUrl: merchantUrl,
                delegationRail: true,
                // #1307/#1547: persisted so settle rehydrates the merchant
                // call by payment_id — the guided path's no-state-threading
                // contract (#1305) holds on this scheme too.
                mcpCallContext: catalogCallContext,
                // #3042 (scan B2): the key was dropped here too — four live
                // prepares, two with the SAME explicit key, produced four
                // erc7710 intents. Explicit key only; see the
                // haven_pay_mcp_tool twin above for why not the 3009
                // fallback.
                ...(args.idempotency_key ? { idempotencyKey: args.idempotency_key } : {}),
              },
            ).catch(catchSettledReplay)
            // #3417: a replayed key whose payment already settled is a done state,
            // not the transient 500 it used to surface as — answer with the original.
            if ('settledReplay' in prepared) return prepared.settledReplay
            return {
              payment_id: prepared.paymentId,
              settlement_scheme: 'erc7710',
              settlement: {
                scheme: 'erc7710',
                funding_leg: false,
                merchant_pay_to: prepared.settlement.merchantPayTo,
                facilitator_addresses: prepared.settlement.facilitatorAddresses,
              },
              // #2051: the amount ACTUALLY authorized, from the option this
              // branch selected — not the unselected standard entry's price.
              amount_atomic: prepared.settlement.amountAtomic,
              amount: priced.amount,
              token: priced.token,
              merchant_url: merchantUrl,
              tool_name: entry.toolName,
              arguments: callArguments,
              ...(quote.mcpTransport
                ? { mcp_transport: serializeMcpTransport(quote.mcpTransport) }
                : {}),
              catalog_id: entry.id,
              catalog_name: entry.name,
              catalog_price_atomic: entry.priceAtomic,
              catalog_price_display: entry.priceDisplay,
              catalog_price_is_indicative: true,
              allowance: allowanceBlock,
              ...buildAgentGuidance({
                nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
                nextTool: 'haven_sign',
                nextArguments: { payment_id: prepared.paymentId },
                safeToContinue: true,
                reason:
                  'Sign locally: call next_tool with next_arguments EXACTLY as given — the signer ' +
                  "fetches the settlement child itself and verifies its caveats against Haven's " +
                  'signed context before signing. Then call haven_settle_mcp_tool with ' +
                  'payment_id and the returned signature — merchant_url/tool_name/arguments are ' +
                  'OPTIONAL there: Haven rehydrates them by payment_id. Do NOT pass ' +
                  'payment_header: on this scheme Haven assembles it at settle, so there is ' +
                  'nothing to build locally and no funding transaction to wait for.',
                summary: {
                  payment_id: prepared.paymentId,
                  status: 'pending_signature',
                  // #2051: same correction as the top-level fields.
                  amount: priced.amount,
                  amount_atomic: prepared.settlement.amountAtomic,
                  token: priced.token,
                  network: prepared.settlement.network,
                  // The child's own short expiry is the binding window here,
                  // not the intent's — no quote-expiry warning applies.
                  expires_at: undefined,
                  product: entry.name,
                },
                warnings: [
                  ...warnings,
                  ...quoteWarnings({
                    capped: cap.kind !== 'none',
                    expiresAt: undefined,
                  }),
                ],
              }),
            }
          }

          // 9. EIP-3009 bridge (the merchant does not advertise erc7710, or
          // the account is not on the delegation rail): create the funding
          // intent — IDENTICAL machinery to haven_pay_mcp_tool
          // (mcpCallContext persisted per #1307), so the signer flow from
          // here is IDENTICAL to today's: haven_sign_x402 with payment_id +
          // payment_required, then haven_settle_mcp_tool. #3527: the SAME
          // effective key step 5b's pre-check now checks
          // (`args.idempotency_key ?? quote.idempotencyKey`) — a settled
          // replay of this exact key reaches this call's own confirmed-replay
          // branch below (`catch (err)`), not a fresh funding intent.
          const intent = await haven.createX402Intent(quote.paymentRequired as X402PaymentRequired, {
            idempotencyKey: args.idempotency_key ?? quote.idempotencyKey,
            mcpCallContext: catalogCallContext,
            // #1348: the agent was already fetched at step 4 — skip the
            // intent call's internal duplicate fetch.
            delegateAddress: agent.delegateAddress,
          })

          return {
            ...buildX402SigningContext(intent, args.include_signing_payload === true),
            // #1318 review: both sourced from the INTENT (one source of truth —
            // the quote's copies could drift on multi-option 402s), and no
            // top-level rail key: allowance.rail is the policy rail, the
            // protocol is implicit like every other success shape.
            network: intent.network,
            asset: intent.asset,
            // #1549: payment_required is compact-trimmed here exactly as on
            // haven_pay_mcp_tool above — one contract, see that comment.
            ...(args.include_signing_payload === true
              ? { payment_required: quote.paymentRequired }
              : {}),
            amount_atomic: quote.amountAtomic,
            amount: quote.amount,
            token: quote.token,
            merchant_url: merchantUrl,
            tool_name: entry.toolName,
            arguments: callArguments,
            ...(quote.mcpTransport ? { mcp_transport: serializeMcpTransport(quote.mcpTransport) } : {}),
            catalog_id: entry.id,
            catalog_name: entry.name,
            // Catalog price is a last-verified hint, NEVER authoritative —
            // confirm the real price from amount_atomic above (#1306).
            catalog_price_atomic: entry.priceAtomic,
            catalog_price_display: entry.priceDisplay,
            catalog_price_is_indicative: true,
            allowance: allowanceBlock,
            // #1308: machine-readable next step — the agent follows this
            // before parsing any prose.
            ...buildAgentGuidance({
              nextAction: AgentPaymentNextAction.SignAndSubmitPayment,
              nextTool: 'haven_sign_x402',
              nextArguments: { payment_id: intent.paymentId },
              safeToContinue: true,
              reason:
                'Sign locally: call next_tool with next_arguments EXACTLY as given — the ' +
                'signer fetches payment_required itself; only if it reports the context carried ' +
                'none, re-run this tool with the SAME idempotency_key plus ' +
                'include_signing_payload=true and re-call the signer with its payment_required ' +
                'added VERBATIM), then ' +
                'haven_settle_mcp_tool with the returned ' +
                'signature + payment_header and the merchant_url/tool_name/arguments/mcp_transport ' +
                'from this response.',
              summary: {
                payment_id: intent.paymentId,
                status: intent.status,
                amount: quote.amount,
                amount_atomic: quote.amountAtomic,
                token: quote.token,
                network: intent.network,
                expires_at: intent.expiresAt,
                product: entry.name,
              },
              warnings: [
                ...warnings,
                ...quoteWarnings({
                  // Always true on this path — a cap is required — but derived
                  // rather than hardcoded so it stays honest if that changes.
                  capped: cap.kind !== 'none',
                  expiresAt: intent.expiresAt,
                }),
              ],
            }),
          }
        } catch (err) {
          if (err instanceof HavenPaymentStateError && isPendingApproval(err.status)) {
            return {
              payment_id: err.paymentId,
              status: 'pending_approval',
              payload_hash: null,
              // #1308: over-budget is a USER decision — never continue silently.
              // #2101: this is a DECLINE, not a queue. next_action is the field the
              // agent contract says to follow FIRST, so it must say stop — prose
              // saying "do not wait" beside a next_action of wait_for_user_approval
              // is a payload that contradicts itself, and the field wins.
              // Legacy rail only reaches here — the delegation rail refused
              // earlier, before any intent existed.
              ...buildAgentGuidance({
                nextAction: AgentPaymentNextAction.StopAndTellUser,
                // #3101: omitted + reason when the id is unknown (decision 3).
                ...paymentStatusHandoff(err.paymentId),
                safeToContinue: false,
                reason:
                  'The amount exceeds the remaining budget, so the payment was declined. ' +
                  'Nothing is queued and no approval will arrive: tell the user, and ask the ' +
                  'wallet owner to raise the budget in Haven. Do NOT re-quote, re-pay, or poll.',
                summary: { payment_id: err.paymentId ?? 'unknown', status: 'pending_approval' },
              }),
            }
          }
          // #3527: a settled EIP-3009 replay at step 9 (the budget pre-check
          // above now answers it sufficient, so this intent create reaches
          // the backend's own confirmed-replay branch) used to surface as a
          // bare HavenApiError/API_ERROR. Split by merchant-leg evidence
          // instead — never a fresh funding sign for an idempotency key that
          // already funded a payment.
          if (err instanceof HavenPaymentStateError && err.status === 'confirmed') {
            return eip3009ConfirmedReplayResponse(haven, err)
          }
          throw err
        }
      }),

    haven_quote_catalog_purchase: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_quote_catalog_purchase', input)
        const entry = await getUsableCatalogMcpEntry(haven, args.catalog_id as string)
        const toolArguments = entry.toolArguments ?? {}
        // #2991: same non-throwing prefetch as haven_quote_mcp_tool, started
        // BEFORE quoteMcpToolCall so it dedupes with its internal getAgent()
        // read — see that tool's comment for the full rationale.
        const agentPrefetch = haven.getAgent().then(
          (a) => a,
          () => undefined,
        )
        const { quote: fetchedQuote, merchantUrl } = await quoteMcpToolCall(haven, {
          merchantUrl: entry.resourceUrl,
          toolName: entry.toolName,
          toolArguments,
          // #3774: no URL argument to correct here
          egressTarget: 'catalog',
        })
        const agent = await agentPrefetch
        // #5205: re-described for the agent's chain before anything reads it —
        // see `quoteOnAgentChain`.
        const quote = quoteOnAgentChain(fetchedQuote, agent)
        // #3967: same quote-time budget pre-check as haven_quote_mcp_tool —
        // record_refusal: false, selected option, degrade-never-refuse.
        const budgetPrecheck = await runQuoteBudgetPrecheck(haven, quote, agent)
        return buildMcpToolQuoteResponse({
          quote,
          merchantUrl,
          toolName: entry.toolName,
          toolArguments,
          requestedMerchantUrl: entry.resourceUrl,
          catalog: entry,
          agent,
          budgetPrecheck,
        })
      }),

    haven_submit_catalog_entry: async (input) =>
      runTool(async () => {
        const args = parseStrict('haven_submit_catalog_entry', input)
        const submission = await haven.submitCatalogEntry(args.resource_url, {
          ...(args.website ? { website: args.website } : {}),
        })
        return {
          id: submission.id,
          verify_token: submission.verifyToken,
          status: submission.status,
        }
      }),
  }
}
