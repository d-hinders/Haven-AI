/**
 * #2807 — the typed hosted-MCP tool CONTRACTS, extracted verbatim from
 * `tools.ts` (now the compatibility facade).
 *
 * This module owns the data of the hosted tool surface: the `HostedToolName`
 * union, every tool's advertised JSON schema (`toolSchemas`), the
 * strict/permissive input-policy decisions (`STRICT_INPUT_TOOLS` /
 * `PERMISSIVE_INPUT_TOOLS`, with their compile-time exhaustiveness sentinels),
 * the agent-facing descriptions (`toolDescriptions`), and the response payload
 * types (`ToolSuccess` / `ToolFailure` / `ToolPayload`).
 *
 * NOTHING here executes a tool. Handlers live in the capability modules under
 * `tools/` and in `tools.ts` itself, which composes them and stays the facade
 * every embedder imports; the registration seam lives in `tools/registry.ts`;
 * argument parsing lives in `tools/parsing.ts`. #2809 moved the first set out
 * — the state, direct-payment and recovery handlers, to
 * `tools/state-direct-recovery.ts` — and #2810–#2812 take the rest against
 * this same seam. Two things deliberately absent from that sentence: it used
 * to read "handlers stay in `tools.ts`", which #2809 made false — the
 * load-bearing kind of module comment no gate names, so it is corrected in
 * the slice that invalidated it rather than left for a later sweep — and it
 * carries no count of how many have moved, because that would go stale on the
 * next slice while each capability module's own tuple states what it owns in
 * a form the tests can check. `HostedToolError` moved to
 * `tools/support/errors.ts` in #2808 — deliberately NOT here: locating the
 * class in the contract seam would fork the class `normalizeError`
 * instanceof-checks. Shared support (errors, guidance, cap/price, transport/
 * context, quote responses) also landed under `tools/support/` in #2808.
 */
import { z } from 'zod/v3'
import { composeDescription, toolDescriptions as sharedDescriptions } from '@haven_ai/sdk'
import { DELIVERY_REFERENCE_MAX_LENGTH } from '@haven_ai/core'

/**
 * #4061: the settlement reports' optional `payment_header` — the base64
 * payment header the agent sent the merchant on its own paid retry, verbatim.
 * On the EIP-3009 funding leg it is the nonce proof the backend records a
 * merchant settlement against (#3925); without it that record is refused.
 * It is a signed payment authorization, not a credential: it is forwarded
 * only to Haven, and only on the report it proves — an eip3009 payment's
 * merchant settlement, i.e. a hash other than the funding hash — where the
 * backend reads it and never stores it (on any other shape it would reach
 * the evidence attach path and overwrite the stored header, so it is
 * dropped). It is never shape-checked as a secret (`delivery_reference`'s
 * credential check reads only `delivery_reference`). Bounded at the backend's
 * own stored-header cap (`cleanHeaderValue`, 16 KiB). A live EIP-3009 header is
 * about 4.5 KB — the merchant's `extensions` are echoed into it — so the cap
 * leaves headroom without admitting an unbounded value.
 * The SDK posts the header it holds unbounded; there is no SDK limit to
 * mirror, so the bound is the backend's.
 */
export const SETTLEMENT_PROOF_HEADER_MAX_LENGTH = 16_384
const settlementProofHeaderArg = z
  .string()
  .min(1)
  .max(
    SETTLEMENT_PROOF_HEADER_MAX_LENGTH,
    `payment_header is the base64 payment header you sent the merchant; at most ${SETTLEMENT_PROOF_HEADER_MAX_LENGTH} characters.`,
  )

/**
 * Hosted MCP tool set — keyless.
 *
 * Every tool here either reads agent state or performs the construct/relay
 * half of a payment. None of them sign: quote/pay tools return the unsigned
 * hash for the edge signer to sign, and haven_submit relays a signature the
 * edge produced. The bound `HavenClient` is constructed without a
 * `delegateKey`, so the signing methods are unavailable by construction.
 *
 * The tool surface mirrors the local MCP (`@haven_ai/mcp`) where semantics
 * map cleanly. Tools that require local signing in the local MCP return
 * signing context (payload_hash + x402/mpp context) instead so the agent can
 * route to the local edge signer.
 *
 * Contract: docs/architecture/06-hosted-mcp-connect-flow.md.
 */
export type HostedToolName =
  | 'haven_get_agent'
  | 'haven_get_allowances'
  | 'haven_check_funds'
  | 'haven_send'
  | 'haven_pay'
  | 'haven_submit'
  | 'haven_pay_mcp_tool'
  | 'haven_quote_mcp_tool'
  | 'haven_prepare_catalog_purchase'
  | 'haven_quote_catalog_purchase'
  | 'haven_complete_mcp_tool'
  | 'haven_settle_mcp_tool'
  | 'haven_quote_x402'
  | 'haven_pay_x402_quote'
  | 'haven_resume_x402_payment'
  | 'haven_report_x402_outcome'
  | 'haven_report_delivery_quality'
  | 'haven_report_settlement_evidence'
  | 'haven_get_payment_status'
  | 'haven_get_resume_state'
  | 'haven_list_receipts'
  | 'haven_verify_receipt'
  // #3723: the signed bundle's MCP home — `haven_get_receipt { payment_id }`
  // returns `{ receipt }`, and `haven_verify_receipt` accepts that response
  // (or the endpoint's `{ receipt, verification }`) unchanged.
  | 'haven_get_receipt'
  | 'haven_sweep_delegate'
  | 'haven_discover_tools'
  | 'haven_submit_catalog_entry'
  | 'haven_open_task_budget'
  | 'haven_close_task_budget'
  | 'haven_get_task_budget'

/**
 * #2282: the hosted MCP tool boundary spells arguments in **snake_case**
 * (`payment_id`, `merchant_url`, `tool_name`), and `mcp_transport` is no
 * exception. The SDK / HTTP API spells the same value in camelCase
 * (`X402McpTransport.handshakeRequired`, `POST /x402/authorize`'s
 * `mcpCallContext.mcpTransport`) — both spellings are authoritative, each at
 * its own boundary, and `serializeMcpTransport` / `parseMcpTransport` bridge
 * them.
 *
 * The failure #2282 reports is a caller reaching this boundary with the SDK's
 * camelCase shape. Two things make that refusal worth spelling out here rather
 * than leaving to zod's default:
 *
 *   1. `.strict()` — the JSON Schema this shape advertises to agents already
 *      says `additionalProperties: false`, but a bare `z.object` STRIPS unknown
 *      keys instead of refusing them. Advertising strict and behaving
 *      permissive is precisely the "the caller cannot tell their argument was
 *      dropped" shape; strict makes the behaviour match the advertisement.
 *   2. `required_error` — the default message is `handshake_required: Required`,
 *      which is true but does not tell a caller holding `handshakeRequired`
 *      what is wrong with it. A rejection a caller can act on is worth more
 *      than a permissive parse, so the message names the mismatch.
 */
export const MCP_TRANSPORT_CASE_HINT =
  'mcp_transport uses snake_case at the hosted tool boundary: ' +
  '{ handshake_required: boolean, source: "path" | "bazaar" }. The SDK and the HTTP API ' +
  'spell the same value camelCase ({ handshakeRequired, source }) — that shape is REFUSED ' +
  'here rather than ignored, so rename the key. Echo the mcp_transport a Haven quote tool ' +
  'returned and it is already correct.'

const mcpTransportArg = z
  .object({
    handshake_required: z.boolean({ required_error: MCP_TRANSPORT_CASE_HINT }),
    source: z.enum(['path', 'bazaar'], { required_error: MCP_TRANSPORT_CASE_HINT }),
  })
  .strict(MCP_TRANSPORT_CASE_HINT)

/**
 * #3100 (epic #3105, decision 4): the structured hint on a discovery entry.
 * Either a tool the entry can be handed to with arguments that tool accepts
 * VERBATIM — the argument shapes are the declared input of the named tool,
 * and the discovery parity test parses each under that tool's strict schema —
 * or, when no verbatim hint exists for the row, the REASON (decision 3's
 * omitted-plus-reason shape; never a null hint). Slice #3101 turns the
 * argument shapes into derived types once `toolSchemas` keeps its keys.
 */
export type DiscoveryHint =
  | { suggested_tool: 'haven_quote_catalog_purchase'; suggested_arguments: { catalog_id: string } }
  // #4823: a self-submitted (`source: 'ingestion'`) MCP row is listed to
  // agents but the agent detail read answers it 404, so the catalog-id hint
  // was a dead end on the hosted runtime. It gets the same by-URL hint the
  // local runtime already emits — haven_quote_mcp_tool takes merchant_url and
  // tool_name, both of which the row carries.
  | { suggested_tool: 'haven_quote_mcp_tool'; suggested_arguments: { merchant_url: string; tool_name: string } }
  // #3769: a plain-HTTP row that declares a method/body carries them in the
  // hint — the arguments must remain VERBATIM-acceptable by
  // haven_quote_x402's schema (url, method, headers, body), which already
  // takes all three; a GET-only hint for a POST-declared resource is what
  // made the Anchor rows unbuyable as listed.
  // #5256: `example_arguments` names the arguments whose values are the
  // merchant's example, beside the arguments and never inside them.
  | {
      suggested_tool: 'haven_quote_x402'
      suggested_arguments: { url: string; method?: string; headers?: Record<string, string>; body?: string }
      example_arguments?: ['body']
    }
  | { suggested_tool_omitted_reason: string }

/** One `haven_discover_tools` entry on the hosted surface (wire-shaped). */
export type DiscoveryEntry = {
  id: string
  name: string
  description: string | null
  category: string | null
  resource_url: string
  rail: string
  protocol: string
  tool_name: string | null
  tool_arguments: Record<string, unknown> | null
  // #3769: how a purchase calls this row. `tool_arguments_schema` present
  // means haven_prepare_catalog_purchase accepts a validated `arguments`;
  // null/absent means fixed-SKU. The HTTP shape feeds the quote hint above.
  // Absent (not merely null) when the backend predates #3769.
  tool_arguments_schema?: Record<string, unknown> | null
  http_method?: string | null
  body_type?: string | null
  body_example?: Record<string, unknown> | null
  price_display: string | null
  price_atomic: string | null
  price_is_indicative: true
  asset: string | null
  network: string | null
  /** #3839: comma-separated x402 assetTransferMethods last advertised; null when none recorded. */
  asset_transfer_methods: string | null
  /** #3839: catalog-based hint — false when erc7710 is advertised, true when not, "unknown" when nothing is recorded. */
  funding_leg_expected: boolean | 'unknown'
  status: string
  verified_at: string | null
  source?: string
  domain_verified?: boolean
  verified_payable?: boolean
  merchant?: { id: string; slug: string; name: string; listing_status: string; is_test_merchant: boolean }
} & DiscoveryHint

export const toolSchemas = {
  haven_get_agent: {},
  haven_get_allowances: {},
  // #3126: the amount arrives in the pay tools' cap spelling (#1351) —
  // max_amount_human in whole tokens ("1" = 1 USDC, preferred) or max_amount
  // in atomic units — so a figure learned from a quote flows in unchanged.
  // Exactly one is REQUIRED (readMaxAmountCap refuses both-or-neither): this
  // tool answers a coverage question about a stated amount, never an
  // open-ended balance read.
  haven_check_funds: {
    token: z.string().min(1).describe('ERC-20 contract address (0x…) or the symbol of one of this agent\'s allowances'),
    max_amount: z
      .string()
      .regex(/^[0-9]+$/, 'max_amount must be a decimal atomic amount')
      .optional(),
    max_amount_human: z
      .string()
      .regex(
        /^[0-9]+(\.[0-9]+)?$/,
        'max_amount_human must be a plain decimal amount in whole tokens, e.g. "1" or "0.25"',
      )
      .optional(),
  },
  haven_sweep_delegate: {
    // Phase 2 only: the authorization returned by phase 1 and the signature from
    // the local signer. Omit both to run phase 1 (prepare). Passed through to the
    // backend, which re-derives and re-verifies everything before relaying.
    authorization: z
      .object({
        from: z.string(),
        to: z.string(),
        value: z.string(),
        validAfter: z.string(),
        validBefore: z.string(),
        nonce: z.string(),
        token: z.string(),
        chainId: z.number(),
      })
      .optional(),
    signature: z.string().optional(),
  },
  haven_discover_tools: {
    category: z.string().optional(),
    search: z.string().optional(),
    rail: z.enum(['x402', 'mpp']).optional(),
    verified: z.enum(['any', 'verified', 'operator']).optional(),
  },
  haven_submit_catalog_entry: {
    resource_url: z.string().min(1),
    website: z.string().optional(),
  },
  haven_send: {
    asset: z.enum(['ETH', 'USDC']),
    recipient: z.string().min(1),
    amount: z.string().min(1),
    idempotency_key: z.string().optional(),
    // #3329: spend against an open task budget instead of the agent's
    // period budget.
    task_budget_id: z.string().min(1).optional(),
    // #3330: spend against an open sub-budget this agent HOLDS (it is the
    // sub-agent B). Mutually exclusive with task_budget_id — the backend
    // refuses a body naming both.
    sub_budget_id: z.string().min(1).optional(),
    // #3495: the result is compact by default (no typed_data / typed_data_b64
    // — #1272's contract). Set true on a re-run naming the SAME idempotency_key
    // (generated and echoed when omitted) to get the relay pair back: the
    // backend replays the stored payment, it never creates a second one.
    include_signing_payload: z.boolean().optional(),
  },
  haven_pay: {
    token: z.string().min(1),
    amount: z.string().min(1),
    to: z.string().min(1),
    idempotency_key: z.string().min(1).max(128).optional(),
    // #3329: spend against an open task budget instead of the agent's
    // period budget.
    task_budget_id: z.string().min(1).optional(),
    // #3330: spend against an open sub-budget this agent holds (it is
    // sub-agent B). Mutually exclusive with task_budget_id.
    sub_budget_id: z.string().min(1).optional(),
    // #3495: same contract as haven_send — see there.
    include_signing_payload: z.boolean().optional(),
  },
  haven_submit: {
    // #3329 / #3506: exactly one of payment_id / task_budget_id /
    // sub_budget_id — never two, never none. Amount, recipient, expiry and
    // (for a task or sub-budget) the parent budget it draws from all come from
    // the stored record either way.
    payment_id: z.string().min(1).optional(),
    task_budget_id: z.string().min(1).optional(),
    // #3506: the delegating agent's signature for a sub-budget row (the
    // signer's haven_sign names this key in next_arguments).
    sub_budget_id: z.string().min(1).optional(),
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/, 'signature must be a 0x-prefixed hex string'),
    // #2041: which scheme this signature belongs to, stated EXPLICITLY rather
    // than inferred — the same #1360 property the authorize leg has. On
    // erc7710 there is no funding leg: the signature IS the settlement child,
    // so it goes to POST /x402/:id/settle and Haven returns the assembled
    // merchant header. Omitted (or 'eip3009') relays the funding signature
    // exactly as before, so every existing caller is untouched. Not
    // applicable to a task_budget_id submission.
    settlement_scheme: z.enum(['erc7710', 'eip3009']).optional(),
  },
  // #3329: a budget for one task that ends by itself — a short-lived child of
  // the agent's own budget, capped and time-boxed independently of the
  // period reset.
  haven_open_task_budget: {
    max_amount_human: z.string().min(1),
    ttl_minutes: z.number().int().min(1).max(1440),
    recipient: z.string().optional(),
    label: z.string().max(120).optional(),
    token: z.string().optional(),
  },
  haven_close_task_budget: {
    task_budget_id: z.string().min(1),
  },
  // #3518: read ONE task budget by id — the status check a close refusal's
  // "re-check the budget's status" points at, including pending/closing
  // rows the agent summary now lists with `status`.
  haven_get_task_budget: {
    task_budget_id: z.string().min(1),
  },
  haven_pay_mcp_tool: {
    // #1271: the exact MCP endpoint OR a base merchant URL — a non-402 probe
    // miss triggers one bounded same-origin discovery pass
    // (/.well-known/haven-demo-merchant, then /) and one retry at the
    // document's mcp_url. The response's merchant_url is the RESOLVED one.
    merchant_url: z.string().url(),
    tool_name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional(),
    // Required pre-funding price cap, atomic units of the merchant's asset
    // (same unit as payment_required.accepts[].amount). If the live merchant
    // price exceeds this, the call is rejected before any funding transfer.
    max_amount: z
      .string()
      .regex(/^[0-9]+$/, 'max_amount must be a decimal atomic amount')
      .optional(),
    // #1351: the SAME cap written in whole tokens — "1" means 1 USDC, not one
    // atomic unit. Preferred when the user stated a cap in tokens (they always
    // do); decimals come from the live quote's asset. Mutually exclusive with
    // max_amount: sending both is rejected before the merchant probe.
    max_amount_human: z
      .string()
      .regex(
        /^[0-9]+(\.[0-9]+)?$/,
        'max_amount_human must be a plain decimal amount in whole tokens, e.g. "1" or "0.25"',
      )
      .optional(),
    idempotency_key: z.string().optional(),
    // #1272: the bulky delegation-rail signing payload (typed_data /
    // typed_data_b64) is omitted by default — the signer fetches the exact
    // bytes itself from payment_id (#1263). Set true for diagnostics or an
    // older signer, re-running with the SAME idempotency_key: the replay
    // contract returns the ORIGINAL sign_data, so the bytes never change.
    include_signing_payload: z.boolean().optional(),
  },
  haven_quote_mcp_tool: {
    // The read-only counterpart to haven_pay_mcp_tool. It completes the
    // merchant's MCP handshake and obtains its live 402, but deliberately takes
    // no cap/idempotency argument: a quote is informational only, never a
    // reservation or a payment input.
    merchant_url: z.string().url(),
    tool_name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional(),
  },
  haven_prepare_catalog_purchase: {
    // #1306: the guided path — starts from a catalog row instead of a
    // hand-copied merchant_url/tool_name. Chain-scoped to this agent for free
    // by the backend's /catalog/:id SQL (#1299).
    catalog_id: z.string().min(1),
    // #3769: per-call arguments, accepted ONLY on a row that declares an
    // argument schema (validated against it before the merchant is
    // contacted — an invalid call is refused before any payment exists).
    // A row without a schema is a fixed SKU and REFUSES arguments; the
    // merchant_url and tool_name still always come from the row.
    arguments: z.record(z.string(), z.unknown()).optional(),
    // A cap is REQUIRED on this tool, as on haven_pay_mcp_tool — this is the
    // guided path, so there is no cap_warning softness
    // here. Give it in EITHER spelling; both are enforced against the LIVE
    // quote before any funding intent is created. #1351: the requirement moved
    // out of the schema into readMaxAmountCap (which accepts either field and
    // still refuses, INVALID_INPUT, before any network call) because zod's raw
    // shape cannot express "exactly one of these two".
    max_amount: z
      .string()
      .regex(/^[0-9]+$/, 'max_amount must be a decimal atomic amount')
      .optional(),
    // #1351: preferred spelling — whole tokens, so "1" is 1 USDC. Mutually
    // exclusive with max_amount.
    max_amount_human: z
      .string()
      .regex(
        /^[0-9]+(\.[0-9]+)?$/,
        'max_amount_human must be a plain decimal amount in whole tokens, e.g. "1" or "0.25"',
      )
      .optional(),
    idempotency_key: z.string().min(1).max(128).optional(),
    // #1272: same contract as haven_pay_mcp_tool — see there.
    include_signing_payload: z.boolean().optional(),
  },
  haven_quote_catalog_purchase: {
    // The catalog convenience wrapper over haven_quote_mcp_tool. Unlike the
    // guided purchase, it must never inspect allowance, construct an intent,
    // or ask the local signer for anything.
    catalog_id: z.string().min(1),
  },
  haven_complete_mcp_tool: {
    payment_id: z.string().min(1),
    // #1307: OPTIONAL — omit merchant_url/tool_name and Haven rehydrates the
    // stored MCP call context (recorded by haven_pay_mcp_tool) from
    // payment_id. Pass all four explicitly only as the version-skew fallback
    // (older signer/backend, or a context Haven never stored).
    merchant_url: z.string().url().optional(),
    tool_name: z.string().min(1).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    mcp_transport: mcpTransportArg.optional(),
    // The X-PAYMENT header built by the local signer (haven_x402_sign_header).
    // #1456: OPTIONAL — its absence selects erc7710, where Haven assembles the
    // header at settle instead of the signer building it locally.
    payment_header: z.string().min(1).optional(),
    // #3768: merchant-issued credentials (JWTs, *_token/*_link/session fields)
    // are withheld from the returned `result` unless this is true. The agent's
    // context is untrusted; receiving a bearer credential is an explicit act.
    include_merchant_credentials: z.boolean().optional(),
    // #3778: same contract as haven_report_x402_outcome's delivery_reference —
    // the NON-SECRET pointer to a delivered good, recorded on the receipt
    // when the merchant call succeeds. Refused before anything moves when it
    // is shaped like a credential.
    delivery_reference: z
      .string()
      .min(1)
      .max(DELIVERY_REFERENCE_MAX_LENGTH, `delivery_reference must be at most ${DELIVERY_REFERENCE_MAX_LENGTH} characters`)
      .optional(),
  },
  haven_settle_mcp_tool: {
    // Fast-path settle: fund (relay signature) AND deliver the merchant header
    // in one hosted call. Combines haven_submit + haven_complete_mcp_tool.
    payment_id: z.string().min(1),
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/, 'signature must be a 0x-prefixed hex string'),
    // #1307: OPTIONAL — same rehydration-by-payment_id contract as
    // haven_complete_mcp_tool above.
    merchant_url: z.string().url().optional(),
    tool_name: z.string().min(1).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    mcp_transport: mcpTransportArg.optional(),
    // The X-PAYMENT header built by the local signer (haven_sign_x402).
    // #1456: OPTIONAL — its absence selects erc7710, where Haven assembles the
    // header at settle instead of the signer building it locally.
    payment_header: z.string().min(1).optional(),
    // #3768: same contract as haven_complete_mcp_tool above.
    include_merchant_credentials: z.boolean().optional(),
    // #3778: same contract as haven_complete_mcp_tool above — refused
    // pre-funding when shaped like a credential, so a bad value can never
    // reach the row OR the funding relay.
    delivery_reference: z
      .string()
      .min(1)
      .max(DELIVERY_REFERENCE_MAX_LENGTH, `delivery_reference must be at most ${DELIVERY_REFERENCE_MAX_LENGTH} characters`)
      .optional(),
  },
  haven_quote_x402: {
    url: z.string().url(),
    method: z.string().optional(),
    headers: z.record(z.string()).optional(),
    /**
     * #2366. The one divergence #2348's refusal REMOVED a capability to close:
     * the hosted quote had no field to route a payload to, so a body-bearing
     * POST paywall was probed with an EMPTY body and the quote described a
     * request the caller never made (measured over the real transport:
     * `POST /paid :: `). Refusing was strictly better than lying; this makes
     * it answerable. Same shape and same name as the local surface's, so this
     * argument is now spelled once across both.
     */
    body: z.string().optional(),
    /**
     * #3967: the price the agent EXPECTS, in whole tokens ("0.10" = 0.1 USDC),
     * compared against the amount of the option pay will actually select. A
     * mismatch stops the agent (`safe_to_continue: false`,
     * `next_action: stop_and_tell_user`, no prefilled cap) — the plain-HTTP
     * analogue of the MCP quote tools' `catalog_price_differs`. Absent:
     * nothing changes. Same shape and name as the local surface's.
     */
    expected_amount: z
      .string()
      .regex(
        /^[0-9]+(\.[0-9]+)?$/,
        'expected_amount must be a plain decimal amount in whole tokens, e.g. "0.10"',
      )
      .optional(),
  },
  haven_pay_x402_quote: {
    // #3097: the URL the agent QUOTED — where the paid retry goes. The
    // merchant's `payment_required.resource.url` is its declaration about
    // itself, not the retry target: a challenge may declare `http://` for a
    // resource served over https (the Ampersend sandbox does), and a public
    // http:// retry target is refused. haven_quote_x402 returns this as
    // `request_url`; pass it back verbatim.
    url: z.string().url().optional(),
    // #3739: REQUEST MODE — selected by `payment_required` being ABSENT. The
    // hosted server then makes the unpaid request itself (url + these three,
    // exactly as on haven_quote_x402) and builds the payment from the 402 it
    // fetched, so the challenge never passes through the agent. `url` and a
    // cap are required in that mode; the handler refuses without them.
    method: z.string().optional(),
    headers: z.record(z.string()).optional(),
    body: z.string().optional(),
    // The parsed HTTP 402 PaymentRequired the agent received from the merchant
    // (or the paymentRequired field from a haven_quote_x402 result).
    // Validated downstream by the SDK; typed as an object (not z.unknown()) so
    // MCP clients embed it as JSON rather than serialising it to a string.
    // #3739: OPTIONAL — present selects payment_required mode (unchanged),
    // absent selects request mode above.
    payment_required: z.record(z.string(), z.unknown()).optional(),
    // Optional pre-funding price cap, atomic units (same unit as
    // payment_required.accepts[].amount). Rejected before funding if exceeded.
    max_amount: z
      .string()
      .regex(/^[0-9]+$/, 'max_amount must be a decimal atomic amount')
      .optional(),
    // #1351: the same cap in whole tokens ("1" = 1 USDC), converted with the
    // decimals of the asset in the selected payment option. Mutually exclusive
    // with max_amount.
    max_amount_human: z
      .string()
      .regex(
        /^[0-9]+(\.[0-9]+)?$/,
        'max_amount_human must be a plain decimal amount in whole tokens, e.g. "1" or "0.25"',
      )
      .optional(),
    idempotency_key: z.string().optional(),
    // #1272: same contract as haven_pay_mcp_tool — see there.
    include_signing_payload: z.boolean().optional(),
    // #3329: spend against an open task budget instead of the agent's
    // period budget.
    task_budget_id: z.string().min(1).optional(),
  },
  haven_resume_x402_payment: {
    payment_id: z.string().optional(),
    resume_state: z.record(z.string(), z.unknown()).optional(),
    // #3097: same as haven_pay_x402_quote — the https URL originally quoted.
    url: z.string().url().optional(),
  },
  haven_report_x402_outcome: {
    // #2292: the plain-HTTP twin of haven_complete_mcp_tool's bookkeeping —
    // see REPORT_X402_OUTCOME_DESCRIPTION for why it is a separate tool.
    //
    // Note what is NOT here: no merchant_url, no resource_url, no amount.
    // Everything Haven writes down is read from the payment's own record, so
    // the report says what the merchant ANSWERED and cannot say what it was
    // answering about.
    //
    // #3727: the ONE caller-supplied hash this tool accepts is the optional
    // settlement evidence below, and it is safe because nothing is trusted:
    // Haven decodes the PAYMENT-RESPONSE (taking `transaction` only, never
    // `payer`) or takes `settlement_tx_hash` verbatim, then verifies the
    // delegate → merchant transfer on-chain through the same
    // `reportSettlementEvidence` seam `haven_report_settlement_evidence`
    // uses, BEFORE recording. A hash that does not match the payment
    // on-chain is refused exactly as that tool refuses it, so the report
    // still cannot say anything Haven has not checked itself.
    payment_id: z.string().min(1),
    // #5199: `call_failed` is a 200 whose body says the payment settled and
    // the call was not delivered. It is recorded only for a payment whose
    // settlement Haven has verified, so the call carries the same folded
    // evidence an accepted outcome may carry, and it is verified FIRST.
    outcome: z.enum(['accepted', 'rejected', 'call_failed'], {
      required_error:
        'outcome is required: "accepted" if the merchant served the resource (2xx), ' +
        '"rejected" if it refused (non-2xx), "call_failed" if it answered 200 with a body saying ' +
        'the payment settled and the call was not delivered.',
    }),
    merchant_status: z
      .number()
      .int()
      .min(100)
      .max(599)
      .describe('The HTTP status the merchant returned to your retry.'),
    // Truncated server-side; kept short because it is a diagnostic snippet,
    // not a receipt.
    merchant_body: z.string().max(4096).optional(),
    // #3727: optional settlement evidence, folded in so an accepted plain-HTTP
    // purchase needs no second tool call. Supply settlement_tx_hash and/or
    // payment_response; supplying both with DIFFERENT hashes is refused
    // before anything is written. Evidence is only recorded on an `accepted`
    // outcome.
    settlement_tx_hash: z
      .string()
      .regex(
        /^0x[0-9a-fA-F]{64}$/,
        'settlement_tx_hash must be a 0x-prefixed transaction hash: 0x followed by exactly 64 hex characters (case-insensitive).',
      )
      .optional(),
    // The merchant's raw PAYMENT-RESPONSE header value, base64, verbatim as
    // the merchant returned it. Decoded for its `transaction` field only —
    // a `payer` inside is merchant-claimed data and is never written (#3125).
    payment_response: z
      .string()
      .min(1)
      .max(131072, 'payment_response is the raw base64 PAYMENT-RESPONSE header value; 128KB is far beyond any real header.')
      .optional(),
    // #3778: the optional NON-SECRET delivery pointer ("Bik Bok 5 SEK, order
    // 6ac7…"). Bounded here; a value shaped like a credential (code, token,
    // key) is refused by the handler BEFORE anything is written — the
    // deliverable itself must be relayed to the owner, never stored by Haven.
    delivery_reference: z
      .string()
      .min(1)
      .max(DELIVERY_REFERENCE_MAX_LENGTH, `delivery_reference must be at most ${DELIVERY_REFERENCE_MAX_LENGTH} characters`)
      .optional(),
    // #4061: the payment header you retried the merchant with (the signer's
    // payment_header), forwarded with the folded settlement evidence as its
    // #3925 nonce proof. Read only with settlement evidence on an accepted
    // outcome; see `settlementProofHeaderArg`.
    payment_header: settlementProofHeaderArg.optional(),
    // #4534: the purchase correlation key. `purchase_group_id` is the group a
    // payment belongs to — the merchant's own invoice/order id when you have
    // it, or a key you choose for a purchase that spans several paid calls.
    // It is its OWN field, never the idempotency key: a retry key answers "is
    // this the same attempt?", a purchase group answers "is this the same
    // purchase?". Optional; an ungrouped payment is fed exactly as before.
    purchase_group_id: z
      .string()
      .min(1)
      .max(128, 'purchase_group_id must be at most 128 characters')
      .optional(),
    // #4534: the merchant's PAID response body, when it carries the merchant's
    // own invoice/order id. Haven reads it through a small explicit
    // per-merchant map (Bitrefill: `invoice_id`) — never a generic scrape —
    // and stores only the derived id, never the body. Optional.
    merchant_response: z.record(z.string(), z.unknown()).optional(),
  },
  haven_report_delivery_quality: {
    // #3770: the delivery-quality report — the agent's evidence-only verdict
    // on what a settled payment DELIVERED. Everything else about the payment
    // (rail, amount, merchant, settled state) is read from Haven's own
    // record, scoped to this agent, exactly like haven_report_x402_outcome;
    // the report cannot say what it was about, only what came back. It
    // moves no money and never changes `settled`.
    payment_id: z.string().min(1),
    quality: z.enum(['ok', 'unusable', 'partial'], {
      required_error:
        'quality is required: "ok" if the delivered output served its purpose, ' +
        '"unusable" if it was paid but could not be used, "partial" if only part of it was usable.',
    }),
    // Bounded server-side (2000 chars) — a diagnostic note, not a receipt.
    note: z.string().max(2000).optional(),
  },
  haven_report_settlement_evidence: {
    // #2972: the remedy #2970's guidance could not name — an erc7710 agent
    // holding the merchant's real settlement transaction hash
    // (PAYMENT-RESPONSE.transaction, or a prior settle/complete result's
    // settlement_tx_hash) while Haven holds none. #3475: equally an eip3009
    // agent holding the PAYMENT-RESPONSE.transaction of a plain-HTTP merchant
    // it retried itself. Nothing else is taken: the
    // payment's rail, amount, and merchant are read from Haven's own record,
    // scoped to this agent, exactly like haven_report_x402_outcome.
    //
    // #3475 follow-up: `settlement_tx_hash` is OPTIONAL — `haven_report_x402_outcome`
    // now names this tool as the next step for an eip3009 acceptance before it
    // knows whether the merchant returned a settlement hash at all, prefilling
    // only `payment_id`. Calling with no hash is a well-formed call that
    // SUCCEEDS as a no-op (review round 1, S3) — `recorded: false`, zero
    // backend calls, `next_action: none` — rather than a refusal: an agent
    // following next_tool / next_arguments verbatim must never get an error
    // for doing exactly that. It never reports anything without a real hash.
    payment_id: z.string().min(1),
    settlement_tx_hash: z
      .string()
      .regex(
        /^0x[0-9a-fA-F]{64}$/,
        'settlement_tx_hash must be a 0x-prefixed transaction hash: 0x followed by exactly 64 hex characters (case-insensitive).',
      )
      .optional(),
    // #4061: on an EIP-3009 payment, the payment header you retried the
    // merchant with — the #3925 nonce proof; see `settlementProofHeaderArg`.
    // erc7710 needs none (Haven assembled that header).
    payment_header: settlementProofHeaderArg.optional(),
  },
  haven_get_payment_status: {
    payment_id: z.string().min(1),
  },
  haven_get_resume_state: {
    payment_id: z.string().min(1),
  },
  haven_list_receipts: {
    limit: z.number().int().min(1).max(100).optional(),
    /** #3128: the previous page's next_cursor (a receipt id). */
    cursor: z.string().min(1).optional(),
    /** #3423: drop each row's payload echoes; the default shape is unchanged. */
    compact: z
      .boolean()
      .optional()
      .describe('true drops challengePayload, selectedPayment and protocolReceiptPayload from each row; omit for the full row.'),
  },
  haven_verify_receipt: {
    receipt: z.unknown(),
    // #3723: the spread form — the endpoint's `{ receipt, verification }`
    // spread as top-level arguments — verifies: `verification` is declared
    // ACCEPTED-AND-IGNORED (Haven's own self-check, never read; the stdio
    // runtime strips the same key, so the two runtimes agree). Strictness is
    // not dropped: every other undeclared key is still refused by name.
    verification: z.unknown().optional(),
  },
  // #3723: the signed bundle's read — `{ receipt }` only, settled payments
  // only. The endpoint's server-side `verification` is deliberately NOT
  // returned: it is computed on Haven's server, not offline, and an agent
  // that trusted it would skip haven_verify_receipt.
  haven_get_receipt: {
    payment_id: z.string().min(1),
  },
// #3101: `as const satisfies` keeps every key on the type — under a plain
// `Record<HostedToolName, z.ZodRawShape>` annotation a probe assigning
// `{ totally_not_a_key: 1 }` to a tool's inferred argument type compiled clean.
} as const satisfies Record<HostedToolName, z.ZodRawShape>

// ── Strict input (#2312) ─────────────────────────────────────────────────────

/**
 * #2312: which hosted tools REFUSE an undeclared argument, and why each one is
 * on this list rather than the list being "all of them".
 *
 * ## What was actually broken, measured
 *
 * #2292 added `parseStrict` below and pointed it at `haven_report_x402_outcome`.
 * That guard **could not fire over the wire.** The MCP SDK validates a tool call
 * against the registered input schema and hands the handler `parseResult.data`
 * — the STRIPPED object — before our handler runs
 * (`@modelcontextprotocol/sdk`'s `McpServer.validateToolInput`). So an undeclared
 * `tx_hash` was gone by the time `parseStrict` looked for it: measured on
 * 2026-09-01 by driving a real `InMemoryTransport` client against
 * `buildHostedMcpServer`, where that exact call returned `success: true` and
 * WROTE its reconciliation event. `parseStrict`'s own test calls the handler
 * directly, which is the only place the property held.
 *
 * That is the same defect the guard was written to prevent, one layer up: a
 * check that returns cleanly while being about a different question than its
 * author thinks. So strictness has to be declared where the SDK enforces it —
 * at registration (`toolInputSchema` below, consumed by `server.ts`) — and
 * `parseStrict` stays as the second line for an embedder that imports
 * `createToolHandlers` directly, which `index.ts` exports.
 *
 * ## Why this does NOT re-prompt operators
 *
 * Measured, not assumed. Two independent reasons, either one sufficient:
 *
 *   1. The advertised JSON Schema does not move. `zod-to-json-schema` already
 *      emits `additionalProperties: false` for a strip-mode `z.object`, so the
 *      loose and strict advertisements are BYTE-IDENTICAL for all 22 hosted
 *      schemas (surface hash `cf41c32a83b10c54` both ways, against a control
 *      mutation at `3c8ea4a1f4bc564b`). The advertisement was already strict;
 *      only the behaviour was permissive.
 *   2. `computeConsentHash` (`packages/mcp/src/consent.ts`) hashes identity +
 *      tool NAMES + the allowance summary. It takes no schema argument at all,
 *      and the hosted server has no consent gate in the first place — the gate
 *      lives in `packages/mcp` and `packages/signer`.
 *
 * ## Which tools, and which deliberately not
 *
 * On the list, batch 1 (#2312): the money-path tools that read something from
 * the payment's own RECORD rather than from arguments. Those have #2292's exact
 * failure mode — a stripped key lets a caller believe it pinned a value it did
 * not — and they are where a silent strip costs money.
 *
 * On the list, batch 2 (#2348): the four tools the LOCAL MCP
 * (`packages/mcp/src/tools.ts`) reaches under the same name with a DIFFERENT
 * argument spelling. Measured over the transport on 2026-09-01 against
 * `origin/dev` `c259d9ca`, not inferred from the schemas:
 *
 *   - `haven_send` — `idempotencyKey` stripped, and `POST /payments` then goes
 *     out as `{token, amount, to}` with NO `idempotency_key` field at all
 *     (`client.ts` spreads it conditionally). Total loss: the backend's replay
 *     contract never engages, so a retry is a second spend. The strongest case
 *     here.
 *   - `haven_pay_mcp_tool` — `idempotencyKey` stripped, and the SDK then falls
 *     back to `buildX402IdempotencyKey(paymentRequired, option)`: a hash of the
 *     merchant quote over a 300_000 ms bucket. Not a total loss — a REPLACED
 *     replay scope, which is the worse shape to reason about, because it
 *     de-dupes two genuinely distinct purchases of the same item inside one
 *     bucket and fails to de-dupe a retry that crosses a bucket boundary.
 *   - `haven_quote_x402` — the local-only `body` is stripped and the hosted
 *     probe fires with an EMPTY body (measured: `POST /paid :: `), so the quote
 *     describes a request the caller never made. `idempotencyKey` is stripped
 *     too, but a quote creates no payment, so that half costs nothing directly.
 *   - `haven_pay_x402_quote` — the headline crossover, `quote` for
 *     `payment_required`, ALREADY failed loudly and always has: `payment_required`
 *     is a required field, so the SDK's own validation refuses with
 *     `-32602 … "payment_required" Required` and makes zero Haven calls. Only
 *     `idempotencyKey` was silent here. Stated because the divergence table in
 *     #2348 reads as though both keys were equally silent, and they were not.
 *
 * On the list, batch 3 (#2349): the remaining twelve, which closes the list.
 * Each is either record-reading in #2312's sense (`haven_prepare_catalog_purchase`,
 * `haven_quote_catalog_purchase`, `haven_resume_x402_payment`,
 * `haven_sweep_delegate`, the two by-id status reads), a filter or a list where
 * a stripped key returns the UNFILTERED answer looking filtered
 * (`haven_discover_tools`, `haven_list_receipts`), or an argument-driven call
 * where the dropped key is the replay key or a cap that nothing then enforces
 * (`haven_pay`, `haven_quote_mcp_tool`, `haven_submit_catalog_entry`,
 * `haven_verify_receipt`). The principle that decides it is the one #2312
 * started from: every one of these advertises `additionalProperties: false`,
 * so permissive behaviour was a contract mismatch on each of them, and the
 * only reason to leave one permissive is a LIVE caller that would break. The
 * enumeration (SDK, `packages/mcp`, `packages/connect`, the shipped skill text
 * and its byte-pinned twin, the QA legs, e2e fixtures, docs, `.agents`) found
 * none for these twelve; the one undeclared caller it found was test-side
 * (`tools.test.ts` sending `max_amount` to `haven_quote_mcp_tool`, which has
 * never taken a cap — the #2312 `tools.test.ts:2399` shape again), fixed in the
 * same change. Measured over the transport on 2026-09-02 against `origin/dev`
 * `d09a6cf5`: `haven_pay` with `idempotencyKey` reached `POST /payments` with
 * NO `idempotency_key` field at all — the identical total loss #2348 measured
 * on `haven_send`.
 *
 * Two things the issue asked to be checked, and what was found:
 *
 *   - The `max_amount` / `max_amount_human` cap pair is NOT on `haven_pay`
 *     (its schema is `token`, `amount`, `to`, `idempotency_key`); it is on
 *     `haven_prepare_catalog_purchase` in this batch. Strictness does not
 *     change which refusal a caller meets: both cap fields are DECLARED, so a
 *     strict parse passes them through untouched and `readMaxAmountCap` still
 *     raises its `AmbiguousMaxAmount` / cap-required refusals, before any
 *     network call. Only a call carrying an UNDECLARED key alongside meets the
 *     strict refusal first — and that call has to be repaired anyway. Pinned
 *     over the transport in `strict-tool-input.test.ts`.
 *   - `haven_resume_x402_payment` parsed OUTSIDE its `runTool`, the #2348
 *     embedder-path defect on a third tool: a validation error escaped
 *     `createToolHandlers` as a raw throw instead of a `ToolFailure`. Moved
 *     inside, same as the other two.
 *
 * ## Refuse loudly, or CONVERGE on one spelling? (#2348)
 *
 * Convergence is the destination and a hard refusal is the on-ramp, not a
 * substitute: refusing loudly and diverging forever is a worse end state than
 * refusing loudly on the way to one spelling. Convergence is deliberately NOT
 * taken here, for a reason that is about release mechanics rather than taste —
 * `@haven_ai/mcp` is PUBLISHED, so renaming `idempotencyKey` → `idempotency_key`
 * on the local surface is a breaking change to an installed package's argument
 * contract, and that is a release-train decision with a deprecation window,
 * not a parse decision. Filed as #2366. Two things this refusal does in the
 * meantime that a silent strip did not: it tells a caller which spelling to
 * use, and it makes the divergence countable instead of invisible.
 *
 * `haven_quote_x402`'s `body` is the one case where refusing REMOVES a
 * capability the silent strip was faking: the hosted surface has no field to
 * route a request payload to, so a body-bearing paywall is now honestly
 * unquotable here rather than dishonestly quotable. That is the right way
 * round — a wrong quote is worse than no quote — but it is a gap, and #2366
 * carries it.
 *
 * Deliberately NOT on the list, with the reason kept here rather than in a
 * commit message:
 *
 *   - `haven_complete_mcp_tool` — it was IN this batch until the final base
 *     re-check found a live caller for it, which is the whole reason that
 *     re-check exists. Haven's own agent-facing skill text — downloaded as
 *     `SKILL.md` from the connect success screen and auto-installed by
 *     `@haven_ai/connect` — SAID of this tool: "Pass `payment_required`,
 *     `arguments`, and `mcp_transport` verbatim from the quote/prepare
 *     result." This tool has never declared `payment_required`; the 402 is
 *     read from the stored record. So an agent following Haven's own
 *     instructions passed it, had it silently dropped, and succeeded — this
 *     issue's exact defect, live, in our own guidance.
 *
 *     **That guidance is FIXED, and the blocker has MOVED (#2363).** #2353's
 *     PR #2359 rewrote the paragraph in both byte-pinned copies
 *     (`packages/sdk/src/skill-content.ts` and its frontend twin
 *     `packages/frontend/src/lib/agent-skill-bundle.ts`): the skill now says
 *     to call this tool with `payment_id` and the signer's `payment_header`
 *     ONLY, and names `payment_required` as a field it does not take. #2359
 *     shipped the copies and deliberately did NOT ship this tool's switch, so
 *     do not read the paragraph above as "the guidance is still wrong, so we
 *     still cannot" — that premise is spent.
 *
 *     What gated the switch was ROLLOUT, and #2353's switch PR (2026-09-03)
 *     resolved it: the corrected skill shipped to npm in
 *     `@haven_ai/sdk@0.1.34-alpha.0` (2026-09-01T19:21Z, the `alpha` dist-tag
 *     that `npx @haven_ai/connect` resolves by default), which carries #2359's
 *     corrected auto-installed copy. The tool now REFUSES `payment_required`
 *     — see STRICT_INPUT_TOOLS below for the reasoning that moved it, and
 *     note the refusal covers the direct `createToolHandlers` path too,
 *     because `parseStrict` reads the same list. The residual risk — agents
 *     still carrying a pre-0.1.34 installed copy on disk — is recorded in the
 *     STRICT_INPUT_TOOLS entry and the #2353 PR. The tests that used to pin
 *     the two halves apart have been flipped to pin the switch itself:
 *     `strict-tool-input.test.ts`'s former `#2353` strip block now asserts
 *     the refusal over the same transport, and #2363's block pins the
 *     corrected skill literals the refusal presumes. Related: #2366 (converge
 *     the local and hosted argument spellings) and #2349 (batch 3).
 *
 *     Both halves of that premise are pinned, not merely written down.
 *     `packages/sdk/src/skill-content.test.ts` asserts the deleted imperative
 *     stays deleted and the correction stays present; the `#2363` block in
 *     `strict-tool-input.test.ts` re-asserts the same two literals HERE, so a
 *     revert of the skill text goes red in the suite of the file that carries
 *     this tool's input decision rather than only in the SDK's.
 *
 *     This bullet no longer argues for an exclusion — the switch landed in
 *     the same PR that resolved the rollout question, recorded below in
 *     STRICT_INPUT_TOOLS. It is kept under this heading rather than deleted
 *     so a reader reaching it from the #2312 story finds the reversal where
 *     they would look for the exclusion.
 *
 *   - `haven_get_agent`, `haven_get_allowances` — schema `{}`, decided in
 *     #2349 rather than deferred by it. Their entries in
 *     `PERMISSIVE_INPUT_TOOLS` below carry the reasoning; the short form is
 *     that a `.strict()` on `{}` changes exactly ONE observable case (a
 *     decorated no-argument call), protects nothing (the handlers take no
 *     input at all), and a supported runtime is documented decorating exactly
 *     that call.
 *
 * Every hosted tool is now on one list or the other — `STRICT_INPUT_TOOLS` or
 * `PERMISSIVE_INPUT_TOOLS` — and a tool on neither fails to compile
 * (`_everyHostedToolCarriesAnInputDecision` below) and fails
 * `strict-tool-input.test.ts`. Being permissive is a legitimate answer; not
 * having decided is not (#2349, the same rule as the `packages/**` Markdown
 * manifest, #2088).
 *
 * `haven_x402_authorize` / `haven_list_transactions` — the "one release
 * cycle" legacy aliases — are GONE rather than decided. They were defined in
 * #314 (`d0ed60a0`) and never registered: `server.ts` has iterated
 * `toolSchemas` only since that commit, `index.ts` never exported them, and
 * nothing in the repository imported them. A caller using either name has
 * received "tool not found" since #314; deleting the dead export changes no
 * observable behaviour and stops the guard below having to reason about a
 * surface that does not exist.
 *
 * The value is the `.strict()` message: a refusal a caller can act on beats a
 * bare "unrecognized key". It is also what `parseStrict` reuses, so the two
 * layers cannot drift into saying different things about the same tool.
 */
export const STRICT_INPUT_TOOLS = {
  // #2292's originating tool. Every field a reporter reaches for and this tool
  // does not declare — tx_hash, resource_url, amount, merchant_url — is one
  // Haven reads from the payment's own record. Stripping it lets a caller
  // believe it pinned the anchor when it did not.
  haven_report_x402_outcome:
    'The funding transaction, resource URL and amount are read from the payment record, ' +
    'so a report cannot be pointed at a different payment.',
  // #2972: takes exactly payment_id and settlement_tx_hash — the rail, amount
  // and merchant are read from the payment's own record (scoped to this
  // agent), the same reason haven_report_x402_outcome is on this list.
  haven_report_settlement_evidence:
    'The rail, amount and merchant are read from the payment record, scoped to this agent, ' +
    'so a report cannot be pointed at a different payment or a different agent\'s payment.',
  // #3770: takes exactly which payment and what the agent judged about its
  // delivery — the payment's own facts are read from the record, scoped to
  // this agent, the same reason the two report tools above are strict.
  haven_report_delivery_quality:
    'The rail, amount and merchant are read from the payment record, scoped to this agent, ' +
    'so a report cannot be pointed at a different payment or a different agent\'s payment.',
  // The relay leg. Everything except which payment and which signature — the
  // amount, the recipient, the rail, the typed data that was signed — comes
  // from the stored intent. A stripped key here means relaying a signature for
  // a different question than the caller asked.
  haven_submit:
    'Amount, recipient and rail come from the stored payment intent (or, for a task or sub-budget, ' +
    'from the stored budget record); this tool takes only which payment, task budget or sub-budget, ' +
    'which signature, and (optionally) which settlement scheme that signature is for.',
  // #1307: merchant_url / tool_name / arguments / mcp_transport are OPTIONAL
  // because Haven rehydrates the stored MCP call context from payment_id, and
  // it relays the funding signature: this one moves money before it delivers.
  // A stripped key is invisible twice over — the call still succeeds, against
  // the recorded context rather than the one the caller passed.
  haven_settle_mcp_tool:
    'The MCP call context is rehydrated from payment_id when you omit it, and this tool funds before ' +
    'it delivers — an unrecognised key must not be dropped on the way to a transfer.',
  // #2353's switch (2026-09-03). The clearest rehydration case on the hosted
  // surface: payment_id, merchant_url, tool_name, arguments, mcp_transport,
  // payment_header — and since #1307 the 402 itself is rehydrated from the
  // payment record. The shipped SKILL.md USED to tell agents to pass
  // `payment_required` here (fixed by #2359, shipped to npm in
  // @haven_ai/sdk@0.1.34-alpha.0 on 2026-09-01), which is why this tool was
  // the last money-path tool left permissive: a refusal would have been a
  // hard 400 on Haven's own documented flow for every agent still carrying
  // the old auto-installed copy. That rollout window has closed; what remains
  // is agents on pre-0.1.34 copies, who now get a refusal that NAMES the key
  // and says where the value actually comes from, instead of a silent strip
  // that let them believe they had pinned the 402 they quoted.
  haven_complete_mcp_tool:
    'The merchant call context AND the 402 are rehydrated from the payment record by payment_id; ' +
    'this tool does not take payment_required — an unrecognised key must not be dropped on the way ' +
    'to a merchant call that spends against a 402 the caller never saw.',
  // ── #2348, the camelCase crossover ──────────────────────────────────────
  // Each message NAMES the local spelling, the way MCP_TRANSPORT_CASE_HINT
  // does for mcp_transport (#2282): the value of refusing here is telling a
  // caller holding `idempotencyKey` what is wrong with it, not that a key was
  // unrecognised.
  haven_send:
    'This is the HOSTED surface, which spells the key idempotency_key (snake_case). ' +
    'The local MCP (@haven_ai/mcp) used to spell it idempotencyKey — carrying that spelling ' +
    'here used to be dropped in silence, and the payment then reached POST /payments with no ' +
    'idempotency_key at all, so the replay contract never engaged and a retry spent twice. ' +
    '@haven_ai/mcp now refuses idempotencyKey itself; it takes idempotency_key.',
  haven_pay_mcp_tool:
    'This is the HOSTED surface, which spells the key idempotency_key (snake_case). ' +
    'The local MCP (@haven_ai/mcp) used to spell it idempotencyKey — carrying that spelling ' +
    'here used to be dropped in silence, and the SDK then fell back to a key DERIVED from the ' +
    "merchant quote inside a 5-minute bucket, so the caller's own replay scope was " +
    'silently replaced by a different one rather than merely lost. @haven_ai/mcp now refuses ' +
    'idempotencyKey itself; it takes idempotency_key.',
  haven_quote_x402:
    'This is the HOSTED surface. It takes url, method, headers, body and expected_amount (body was ' +
    'added so a body-bearing POST paywall is quoted with the body the caller means to pay for; ' +
    'expected_amount is the price the agent expects, and a mismatch stops the agent). The ' +
    'local MCP (@haven_ai/mcp) additionally takes idempotency_key, which the hosted quote ' +
    'has no use for — carrying it here used to be dropped in silence. haven_discover_tools ' +
    'hands you resource_url; this tool spells that argument url.',
  haven_pay_x402_quote:
    'This is the HOSTED surface, which takes url (with optional method, headers and body) or ' +
    'payment_required, plus idempotency_key (snake_case). The local MCP (@haven_ai/mcp) takes ' +
    'quote and idempotency_key — it used to take idempotencyKey, but now refuses that spelling ' +
    'itself. A quote object has no meaning here: pass the request you quoted (url, method, ' +
    'headers, body) and Haven fetches the challenge itself. idempotencyKey used to be dropped ' +
    'in silence, replacing the caller\'s replay scope with a key derived from the quote; ' +
    'spell it idempotency_key.',
  // ── #2349, batch 3 — the remainder ──────────────────────────────────────
  // Same discipline as above: each message says what the tool DOES read the
  // value from, so a caller holding the refused key learns where it belongs.
  haven_sweep_delegate:
    'A sweep moves the whole stranded delegate balance back to the account it came from; ' +
    'destination and amount are re-derived by Haven from the prepared authorization, never ' +
    'read from arguments. Phase 1 takes nothing; phase 2 takes { authorization, signature } ' +
    'only — expected_auth belongs to the signer call (haven_sign_sweep_delegate), not here.',
  haven_pay:
    'This is the HOSTED surface, which takes token, amount, to and idempotency_key ' +
    '(snake_case). The SDK spells the replay key idempotencyKey — carrying that spelling here ' +
    'used to be dropped in silence, and the payment then reached POST /payments with no ' +
    'idempotency_key at all, so the replay contract never engaged and a retry spent twice. ' +
    'haven_send (asset / recipient) is a different tool, not another spelling of this one.',
  haven_quote_mcp_tool:
    'A quote is informational only and takes no cap: max_amount and max_amount_human are ' +
    'enforced by haven_pay_mcp_tool and haven_prepare_catalog_purchase against the live ' +
    'price. A cap sent here used to be dropped in silence, so the quote came back looking ' +
    'capped when nothing had checked it.',
  haven_prepare_catalog_purchase:
    'The merchant URL and tool name come from the catalog row that catalog_id names, never from ' +
    'arguments. A row that DECLARES an argument schema also accepts `arguments` for its per-call ' +
    'tool — they are validated against the row schema and refused, before any contact or payment, ' +
    'when they do not satisfy it. A row without a schema is a fixed SKU: its arguments are the ' +
    "row's own and `arguments` sent here is REFUSED, not dropped. The cap is max_amount_human or " +
    'max_amount (exactly one), and the replay key is idempotency_key (snake_case), not idempotencyKey.',
  haven_quote_catalog_purchase:
    'Everything about the merchant call comes from the catalog row that catalog_id names, ' +
    'and a quote takes no cap — a max_amount, tool_name or arguments sent here used to be ' +
    'dropped in silence while the quote was taken against the row.',
  haven_resume_x402_payment:
    'A resume rebuilds the merchant retry from the STORED payment (by payment_id) or from ' +
    'the resume_state you hand back verbatim — resource, amount, payee and the signed ' +
    'header are read from there, never from arguments; the one argument it does read is ' +
    'url, the https retry target you quoted. A payment_header, payment_required ' +
    'or merchant_url sent alongside used to be dropped in silence while the retry proceeded ' +
    'against the stored one.',
  haven_get_payment_status:
    'The status is read by payment_id alone; nothing else selects or filters it. A tx_hash, ' +
    'idempotency_key or merchant_url sent alongside used to be dropped in silence, so a ' +
    'caller could not tell the lookup had ignored it.',
  haven_get_resume_state:
    'The resume state is rehydrated by payment_id alone; nothing else selects it. Any other ' +
    'key used to be dropped in silence.',
  haven_list_receipts:
    'This list takes limit, cursor (the previous page\'s next_cursor) and compact only. An offset, page, ' +
    'status or token filter sent here used to be dropped in silence and the first page came ' +
    'back looking filtered.',
  haven_verify_receipt:
    'Verification is offline and reads only the receipt object itself: the signer is ' +
    'recovered from receipt.authorization and compared with the delegate the receipt names. ' +
    'The input is the signed bundle from haven_get_receipt or GET /payments/{id}/receipt — ' +
    'the whole response, its .receipt, or the spread { receipt, verification } form (that ' +
    'verification is accepted and IGNORED: it is Haven\'s own self-check, never offline ' +
    'evidence) — while a haven_list_receipts history row carries no signature and answers ' +
    'not_a_signed_receipt. Any other undeclared key is refused: an expected signer, delegate ' +
    'or payment_id cannot pin what the receipt must say, only ask what it does say.',
  haven_get_receipt:
    'The bundle is read by payment_id alone; nothing else selects it. The payment must be ' +
    'this agent\'s own and settled — an unknown id, another agent\'s id or an unsettled ' +
    'payment is the structured 404. The response is { receipt } only: the endpoint\'s ' +
    'server-side verification is not offline evidence, so it is never returned — ' +
    'haven_verify_receipt reads the returned bundle unchanged.',
  haven_discover_tools:
    'The catalog filters are category, search, rail and verified. A query, name, merchant, ' +
    'chain or limit sent here used to be dropped in silence and the FULL catalog came back ' +
    'looking filtered.',
  haven_submit_catalog_entry:
    'A submission takes resource_url (and the website honeypot, which must stay unset). A ' +
    'name, description, price, tool_name or contact sent here used to be dropped in silence ' +
    '— the directory learns everything else from the live merchant probe and the ownership ' +
    'proof, never from this call.',
  // #3126: the amount argument arrives in the pay tools' cap spelling, and the
  // cap convention's both-or-neither refusal (readMaxAmountCap) is the strict
  // refusal's own refusal — declaring the tool strict makes a decorated call
  // meet THAT documented error instead of a silent strip. No live caller
  // predates strictness here: the tool ships new.
  haven_check_funds:
    'Exactly one of max_amount_human or max_amount selects the amount the coverage question is ' +
    'asked about — both or neither is refused before anything is read. An undeclared key ' +
    'cannot select or filter what the chain is asked, so it is refused rather than dropped.',
  // #3329: both task-budget tools ship new — no live caller predates
  // strictness here, the same reasoning as haven_check_funds.
  haven_open_task_budget:
    'This tool declares max_amount_human, ttl_minutes, recipient, label and token only — an ' +
    'undeclared key cannot silently widen or narrow what gets reserved, so it is refused ' +
    'rather than dropped.',
  haven_close_task_budget:
    'This tool declares task_budget_id only; which budget closes is never inferred from ' +
    'anything else, so an undeclared key is refused rather than dropped.',
  haven_get_task_budget:
    'This tool declares task_budget_id only; which budget is read is never inferred from ' +
    'anything else, so an undeclared key is refused rather than dropped.',
} as const satisfies Partial<Record<HostedToolName, string>>

export type StrictInputToolName = keyof typeof STRICT_INPUT_TOOLS

/**
 * #2349: the hosted tools that deliberately STRIP an undeclared argument, each
 * with the reason it is here rather than above. This is the other half of the
 * decision, not an escape hatch: a tool is on exactly one of the two lists, and
 * `_everyHostedToolCarriesAnInputDecision` below refuses to compile when a new
 * `HostedToolName` is on neither. The values are documentation, not refusal
 * text — nothing on this list refuses.
 */
export const PERMISSIVE_INPUT_TOOLS = {
  // What strictness would MEAN on a `{}` schema, measured over the real
  // transport on 2026-09-02 (SDK 1.29.0, `validateToolInput`): absent
  // `arguments` is refused TODAY under both the raw shape and `.strict()`
  // (`expected object, received undefined`); `arguments: {}` passes under
  // both; only a DECORATED call — `{ random_string: "dummy" }` — differs, and
  // there strict refuses where raw strips. So `.strict()` on `{}` changes one
  // observable case, and that case cannot be a mis-pinned value: these
  // handlers are `async () =>` and read no input at all, so a stripped key
  // changes neither what is read nor what the caller can believe it pinned.
  // Meanwhile Cursor — a runtime `packages/connect` supports by name, and one
  // whose connect verification step (`runtimeVerificationInstruction`) sends
  // the user to exactly these two tools — is documented decorating
  // parameterless tools with a `random_string: "Dummy parameter for
  // no-parameter tools"` (forum.cursor.com/t/…/109840, Cursor 1.1.6, June
  // 2025; no fix recorded). A refusal here would land on the read that could
  // not have been wrong, on the first call a new user is told to make.
  haven_get_agent:
    'Schema {}: the handler reads no input, so strictness can protect nothing, and a ' +
    'supported runtime (Cursor) decorates no-argument calls with a dummy key.',
  haven_get_allowances:
    'Schema {}: the handler reads no input, so strictness can protect nothing, and a ' +
    'supported runtime (Cursor) decorates no-argument calls with a dummy key.',
} as const satisfies Partial<Record<HostedToolName, string>>

export type PermissiveInputToolName = keyof typeof PERMISSIVE_INPUT_TOOLS

/**
 * #3100 (epic #3105, decision 5): the DECLARED aliases a strict refusal names.
 *
 * A rejected key matches a declared key when, after case-folding and
 * stripping `_` / `-`, the two are equal (`merchantUrl` → `merchant_url`) —
 * that half is computed, not listed. This table carries the pairs no
 * normalisation can see: the field another Haven response hands the agent
 * under one name and this tool declares under another. `haven_discover_tools`
 * returns `resource_url` and `id`; the tools it points at take `url` and
 * `catalog_id`. No containment, no similarity — an entry here is the
 * mutation target of the test that pins the hint.
 */
export const TOOL_ARGUMENT_ALIASES: Partial<Record<HostedToolName, Readonly<Record<string, string>>>> = {
  haven_quote_x402: { resource_url: 'url' },
  haven_quote_catalog_purchase: { id: 'catalog_id' },
  haven_prepare_catalog_purchase: { id: 'catalog_id' },
  haven_quote_mcp_tool: { resource_url: 'merchant_url' },
  haven_pay_mcp_tool: { resource_url: 'merchant_url' },
}

/**
 * #2349: every hosted tool carries an input decision, enforced at compile time.
 *
 * Add a tool to `HostedToolName` without adding it to `STRICT_INPUT_TOOLS` or
 * `PERMISSIVE_INPUT_TOOLS` and this binding stops type-checking — its type
 * becomes `{ undecided: 'haven_new_tool' }`, which `true` is not assignable
 * to, and the error names the tool. Put it on both lists and
 * `_noHostedToolIsDecidedTwice` fails the same way. The runtime twin lives in
 * `strict-tool-input.test.ts`, because `vitest` does not type-check and a
 * guard that only one of the two instruments can see is half a guard.
 */
type UndecidedInputTool = Exclude<HostedToolName, StrictInputToolName | PermissiveInputToolName>
type DoublyDecidedInputTool = StrictInputToolName & PermissiveInputToolName
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _everyHostedToolCarriesAnInputDecision: [UndecidedInputTool] extends [never]
  ? true
  : { undecided: UndecidedInputTool } = true
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _noHostedToolIsDecidedTwice: [DoublyDecidedInputTool] extends [never]
  ? true
  : { decidedTwice: DoublyDecidedInputTool } = true

// #1547: the prose that pointed agents at the signer's initialize result
// (`capabilities.experimental[SIGNER_CAPABILITY_KEY]`) is gone — most agent
// harnesses cannot read an MCP initialize handshake, so the documented check
// is now "sign; branch on the signer's machine-readable version-mismatch
// refusal". The capability key itself stays advertised by the signer and
// echoed in signer_compatibility.signer_capability for harnesses that CAN
// read it.

// #1591: descriptions are SLIM on purpose — purpose, siblings, inputs, output
// shape, exceptional states. The shared flow guidance (structured-fields-
// first, the payment_id-only signing litany, erc7710-vs-3009 settle shapes,
// cap conventions, expiry/idempotency re-runs, signer-enforced version
// compatibility, the runtime tool-naming note from #1588, stranded-funds
// recovery) lives ONCE in the server-level instructions (server.ts) — the
// 2026-08-18 external tester measured the old repetition as "a very large
// amount of repeated text" on every tools/list. Issue archaeology stays in
// comments here, never in agent-visible strings (both properties are
// test-enforced in description-size.test.ts).

// History for maintainers: #1254/#1255 (delegation-rail typed_data_b64 pass-
// through, opaque, never re-typed), #1263/#1355 (payment_id-only signing),
// #1272/#1549 (compact responses; include_signing_payload replay), #1275/
// #1351/#1548 (cap conventions), #1307 (settle rehydrates by payment_id),
// #1308 (structured guidance fields), #1547 (signer-enforced version compat).
const PAY_DESCRIPTION = [
  'Construct a direct wallet payment inside the agent budget and return the unsigned payload for the local signer.',
  'For read-only allowance/budget questions use haven_get_allowances instead.',
  'Returns { payment_id, status, idempotency_key, payload_hash, expires_at, next_tool, next_arguments, signer_compatibility } —',
  'compact by default, no typed_data / typed_data_b64; idempotency_key is generated when you pass none, and echoed here.',
  'Sign by payment_id; if haven_sign refuses that call — carrying fallback: \'typed_data_b64\' (any code),',
  'or SIGN_CONTEXT_REFUSED / sign_context_unavailable from an older signer (it signed nothing either way)',
  '— re-run this tool with the SAME idempotency_key plus include_signing_payload=true — repeating token,',
  'amount, recipient, task_budget_id and sub_budget_id, or it answers 409 — then re-sign with',
  '{ payload_hash, typed_data_b64 } from that result, UNCHANGED, then haven_submit.',
  'A payment outside the budget, recipient or expiry is declined at prepare — nothing to sign, nothing queued:',
  'ask the user to raise the budget in Haven. Haven never receives the signing key.',
].join(' ')

const SUBMIT_DESCRIPTION = [
  'Relay a delegate signature from the local signer to execute a constructed payment.',
  'Pass payment_id (from haven_pay, haven_pay_x402_quote, or a resume tool) and the signature over its',
  'payload_hash. Returns { status, tx_hash }. In decomposed x402 flows, follow with',
  'haven_x402_sign_header on the signer once funding confirms.',
  'When the quote reported settlement_scheme "erc7710", pass settlement_scheme: "erc7710" here:',
  'the signature is the settlement child, not a funding authorization, and the response returns',
  'payment_header for you to retry the merchant with — no funding tx, no header to build locally.',
  'For a task budget pass task_budget_id, for a sub-budget (haven_get_agent pendingSubBudgetSignatures[])',
  'sub_budget_id, INSTEAD of payment_id — exactly one id. Returns { task_budget | sub_budget, status }.',
].join(' ')

const PAY_MCP_TOOL_DESCRIPTION = composeDescription({
  ...sharedDescriptions.payMcpTool,
  summary:
    'Step 1 of the x402 MCP purchase flow: call a named tool on an MCP merchant that requires payment, probe the live price, and create the funding intent for the local signer to sign.',
  behavior:
    'Inputs: merchant_url (exact MCP endpoint or base URL — a non-402 miss gets one bounded same-origin discovery pass; the response echoes the resolved endpoint to reuse downstream), tool_name, arguments, and exactly ONE cap: max_amount_human (whole tokens, preferred — "no more than 1 USDC" is "1") or max_amount (atomic units). Both or neither is refused before the merchant is contacted; with no user-stated cap, quote first (haven_quote_mcp_tool) and cap at the quoted amount. ' +
    'Returns the compact quote { payment_id, payload_hash, expires_at, x402, signer_compatibility, merchant_url, tool_name, arguments, mcp_transport }; the returned amount is the authorized CEILING the merchant settles at or below — present it as the maximum. ' +
    'Sign per the response guidance (payment_id-only), then settle with haven_settle_mcp_tool. ' +
    'Exceptional states: on expiry re-run with the SAME idempotency_key; include_signing_payload=true on a re-run returns the inline signing payload for an older signer — and a merchant that repriced in between makes the signer refuse the stale copy: re-quote fresh.',
  nextActionGuidance: 'Next: the signer tool named by the response guidance, then haven_settle_mcp_tool.',
}, 'hosted')

const QUOTE_MCP_TOOL_DESCRIPTION = composeDescription({
  summary:
    'Read the live x402 price for a named MCP merchant tool without creating any payment, approval, signature, or funding.',
  behavior:
    'Informational only — reserves nothing. Use it to tell the user the current price before choosing a cap. ' +
    'merchant_url may be exact or a base URL (one bounded same-origin discovery attempt; the response echoes the resolved endpoint).',
  nextActionGuidance:
    'Next: choose a cap (or cap at this quote) and call haven_pay_mcp_tool.',
})

// #1299 (chain-scoped catalog 404s), #1306 (guided path), #1450/#1547
// (erc7710 preference + scheme-aware response) — see git history.
const PREPARE_CATALOG_PURCHASE_DESCRIPTION = composeDescription({
  summary:
    'Step 1 of the guided catalog purchase: load one Haven catalog entry by catalog_id, run the LIVE merchant quote, verify chain/cap/rail-aware allowance, and return a ready-to-sign x402 payment.',
  selectionGuidance:
    'Prefer this over haven_pay_mcp_tool when you hold a catalog_id from haven_discover_tools. A degraded catalog row refuses and names haven_pay_mcp_tool as the manual fallback. Read-only budget questions: haven_get_allowances.',
  behavior:
    'Exactly ONE cap is REQUIRED — max_amount_human (whole tokens, preferred) or max_amount (atomic); both or neither refuses before any network call, and with no user-stated cap, quote first (haven_quote_catalog_purchase) and cap at the quoted amount. The cap is enforced against the LIVE quote before any funding intent exists. ' +
    'Returns the same compact quote shape as haven_pay_mcp_tool plus catalog fields and an allowance block { rail, sufficient, remainingAtomic (deprecated alias remaining_atomic — the name haven_get_agent reports; the snake_case key is kept for a deprecation window), source }: an over-budget quote REFUSES here, before any payment exists and with no approval queue to fall back on. sufficient can be null with a warning when the read itself failed — the on-chain policy remains the real gate. ' +
    'The response guidance says which settlement shape you are on (erc7710 direct settlement has no funding leg and no payment_header). Catalog prices are indicative; the live quote in this response is authoritative (CATALOG_PRICE_DIFFERS warns on mismatch). An unknown catalog_id, or one listed for a different chain, refuses with 404.',
  nextActionGuidance:
    'Next: the signer tool named by the response guidance, then haven_settle_mcp_tool. On a refusal, tell the user the budget was exceeded and ask them to raise it in Haven — never re-quote, re-pay, or poll: nothing is queued.',
})

const QUOTE_CATALOG_PURCHASE_DESCRIPTION = composeDescription({
  summary:
    'Read the live x402 price for one catalog entry without creating any payment, approval, signature, or funding.',
  behavior:
    'Informational only. Use before haven_prepare_catalog_purchase to choose a cap — and always when the user stated no cap (cap at this quoted amount, never an invented number). Catalog prices are indicative; amount/amount_atomic here are the live merchant quote. A degraded row without MCP metadata: use haven_pay_mcp_tool manually instead.',
  nextActionGuidance:
    'Next: haven_prepare_catalog_purchase with catalog_id and exactly one cap.',
})

const COMPLETE_MCP_TOOL_DESCRIPTION = composeDescription({
  summary:
    'Final step of the x402 MCP purchase: deliver the signed payment header (PAYMENT-SIGNATURE; X-PAYMENT too only for x402 v1) and return the tool result.',
  behavior:
    'Pass payment_id and payment_header (from haven_x402_sign_header); merchant_url/tool_name/arguments/mcp_transport are optional — rehydrated by payment_id. Call only after haven_submit confirmed funding. The header is a signed, single-use, amount/merchant/nonce-bound authorization — not a key. ' +
    'Merchant-issued credentials in `result` (JWTs, *_token/*_link/session fields) are withheld unless include_merchant_credentials=true — if you receive one, use it with the merchant it came from and never echo or log it. ' +
    'Optionally pass delivery_reference — a NON-SECRET pointer to what the merchant delivered (product, order id) shown on the owner\'s receipt; a credential-shaped value is refused before the call. ' +
    'On a settled payment the allowance block reports remainingAtomic / remainingDisplay / resetPeriodMin / tokenSymbol / tokenAddress (same names/values as haven_get_agent) beside deprecated snake_case spellings. ' +
    'settled:true only after on-chain verification, never a merchant 2xx; unverified: settled:false, delivered:true, code SETTLEMENT_PENDING or DELIVERED_UNSETTLED, SETTLEMENT_UNCONFIRMED warning, null settlement_tx_hash, no purchase_summary — poll haven_get_payment_status after ~3 minutes; sweep only if merchant_settlement_recorded is still not true. ' +
    'Exceptional states: PAYMENT_WINDOW_EXPIRED (retry_with_new_quote=true); MERCHANT_REJECTED_AFTER_FUNDING on eip3009 means stranded funds — verify with haven_get_payment_status before haven_sweep_delegate. erc7710 settles via haven_settle_mcp_tool.',
  nextActionGuidance:
    'On success no further Haven tool is needed — return the merchant result to the user. If the output was unusable or partly usable, say so with haven_report_delivery_quality (evidence only; moves no money).',
})

const SETTLE_MCP_TOOL_DESCRIPTION = composeDescription({
  summary:
    'Fast-path final step of the x402 MCP purchase: fund and settle in one call — relay the funding signature, deliver the merchant payment header, return the merchant tool result.',
  behavior:
    'Pass payment_id, signature, and (EIP-3009 shape only) payment_header; merchant/tool fields are optional — rehydrated by payment_id. If funding does not confirm it returns { payment_id, settled: false, funding_status } without contacting the merchant. Echoes payment_id on every outcome. ' +
    'Merchant-issued credentials in `result` (JWTs, *_token/*_link/session fields) are withheld unless include_merchant_credentials=true — if you receive one, use it with the merchant it came from and never echo or log it. ' +
    'Optionally pass delivery_reference — a NON-SECRET pointer to what the merchant delivered (product, order id) shown on the owner\'s receipt; a credential-shaped value is refused before funding, so relay the secret to the owner yourself. ' +
    'On a settled x402 payment the allowance block reports remainingAtomic / remainingDisplay / resetPeriodMin / tokenSymbol / tokenAddress (same names/values as haven_get_agent) beside the deprecated snake_case spellings. ' +
    'settled:true only after on-chain verification, never a merchant 2xx; unverified (eip3009 or erc7710): settled:false, delivered:true, code SETTLEMENT_PENDING or DELIVERED_UNSETTLED, SETTLEMENT_UNCONFIRMED warning, null settlement_tx_hash, no purchase_summary — poll haven_get_payment_status after ~3 minutes; sweep only if merchant_settlement_recorded is still not true. ' +
    'Exceptional states: PAYMENT_WINDOW_EXPIRED (retry_with_new_quote=true); MERCHANT_REJECTED_AFTER_FUNDING on eip3009 — stranded funds: verify with haven_get_payment_status before haven_sweep_delegate; erc7710: nothing to sweep — check haven_get_payment_status after the window; re-quote only if unsettled.',
  nextActionGuidance:
    'On success no further Haven tool is needed — return the merchant result to the user. If the output was unusable or partly usable, say so with haven_report_delivery_quality (evidence only; moves no money).',
})

// #3739: the shared nextActionGuidance ("Haven re-uses the captured request
// when paying") is true of the LOCAL runtime only; on the hosted path the pay
// tool's request mode re-sends the request itself, so the hosted override
// says that instead. Added to #3727 after it merged and never built (#3739).
const QUOTE_X402_DESCRIPTION = composeDescription({
  ...sharedDescriptions.quoteX402,
  behavior:
    'Probes the merchant from the hosted server, parses the 402. Haven is read for the agent and budget. Returns the quote and a next step naming haven_pay_x402_quote with this request.',
  nextActionGuidance:
    'Next: haven_pay_x402_quote with the next_arguments given (url, method, headers, body, and the cap). It fetches the challenge again itself, unpaid, so never copy payment_required across.',
})

const PAY_X402_QUOTE_DESCRIPTION = [
  'Step 1 of a direct x402 purchase (plain HTTP, non-MCP): build the funding step for the local signer.',
  // #3739: request mode is the default route and is named first.
  'Request mode (preferred): pass url, method, headers and body as quoted (haven_quote_x402\'s',
  'next_arguments) and no payment_required; Haven re-sends that unpaid request itself (https, no',
  'redirects) and pays the 402 it got, so nothing is copied. A cap is REQUIRED.',
  'Or pass payment_required from the merchant 402 UNCHANGED plus url. The paid retry goes to url,',
  'never the declared resource_url; public http:// is refused.',
  'Cap: max_amount_human (preferred) or max_amount, never both; with payment_required, neither',
  'accepts the quoted price and adds cap_warning.',
  'Returns { payment_id, payload_hash, expires_at, x402, signer_compatibility } — compact by default;',
  'include_signing_payload=true on a same-idempotency_key re-run returns the inline payload for an',
  'older signer. Over-budget is declined at prepare; nothing is held for later approval.',
  'On the delegation rail a successful result also carries allowance { rail, sufficient,',
  'remaining_atomic, source }: budget left before signing (sufficient null + warning if the read',
  'failed). Budget questions: haven_get_allowances.',
  'haven_sign_x402 (named in the guidance) returns payment_header INLINE with the',
  'signature — do NOT call haven_x402_sign_header afterwards; it can only refuse. Relay the',
  'signature via haven_submit, then retry the merchant YOURSELF with that payment_header,',
  'setting exactly its retry_headers (PAYMENT-SIGNATURE; X-PAYMENT too only for x402 v1).',
  'Haven never sends the paid request or holds the key. The header is built before funding',
  'confirms, so its validity window starts at signing: retry promptly, and on',
  'PAYMENT_WINDOW_EXPIRED re-run this tool with the same arguments (request mode: the same',
  'request, cap and idempotency_key).',
  'When the merchant advertises extra.assetTransferMethod "erc7710" and the account is on the',
  'delegation rail, this returns settlement_scheme "erc7710" instead: sign, then haven_submit with',
  'settlement_scheme "erc7710" returns the payment_header directly. No funding leg on that path.',
  // #2292, placed AFTER the erc7710 sentence and scoped explicitly (haven-reviewer NIT): sitting
  // between the 3009 retry and the erc7710 branch it read as though it applied to both. It does
  // not — an erc7710 intent has no Haven funding transaction, so the report is refused there —
  // and prose that has to be disambiguated by a downstream refusal is prose worth fixing.
  // Re-attached to #2291's corrected chain: the retry moved from haven_x402_sign_header to
  // haven_sign_x402's inline header, but it is still the AGENT's retry, which is exactly why its
  // outcome has nowhere to go without this call.
  'On the funding-leg (EIP-3009) shape ONLY, report what the merchant answered to your retry with',
  'haven_report_x402_outcome, passing that same payment_header. On erc7710 use',
  'haven_report_settlement_evidence instead.',
  // #3617: the owner chose to delete the dead sub_budget_id forwarding rather
  // than declare the argument, so say where a sub-budget pays instead.
  'Sub-budgets (sub_budget_id) pay only through the local MCP\'s haven_pay_x402 tools.',
  // #3728: a 402 may carry a sign-in-with-x extension — the route where the
  // signer's SIWX tool is the right answer, so the agent holding such a 402
  // learns it here, at the moment it is looking at the extension.
  'Several calls to this merchant? If a 402 or its docs offer a sign-in-with-x session, sign in FIRST: haven_sign_siwx { url, challenge }, then the waived calls YOURSELF with the SIGN-IN-WITH-X header — never pass a session token to haven_quote_x402 or this tool (probe refuses a 200); the delegate wallet signs in, no funds move. url is the FINAL URL after redirects; never follow a redirect with SIGN-IN-WITH-X (or a token) attached.',
].join(' ')

// #2145: the backend now emits nextAction=retry_original_x402_request from
// GET /payments/:id when the funding leg confirmed but no merchant response
// was ever recorded (crash recovery, 15-minute grace window;
// agent-payment-status.ts). The gate in the handler below requires that exact
// nextAction, so this tool is reachable again on purpose — the description
// tells an agent to gate on the structured field, not call this speculatively.
// #2290: the last two lines used to end at haven_x402_sign_header, with
// haven_sign as an optional aside "to re-derive a binding lost across a signer
// restart". A binding is not optional — haven_x402_sign_header requires one —
// and for a funded payment the fetch behind haven_sign was refused outright
// (409 already_executed), so the sequence this tool pointed at could not be
// completed at all. #2290 opened that gate.
// #2291: but #2290's replacement wording named the OTHER impossible order —
// haven_sign_x402, then its binding into haven_x402_sign_header. The one-shot
// spends its own binding building the header inline, so that second call can
// only refuse. Corrected here to the one-shot contract: use the inline
// payment_header. Recorded rather than silently reflowed because the same
// contradiction has now been written into this file twice.
const RESUME_X402_DESCRIPTION = [
  'Resume an authorized x402 payment: retrieve the signing context so the signer can rebuild the',
  'merchant payment header and the agent can retry the merchant.',
  'Only call this after haven_get_payment_status reports nextAction=retry_original_x402_request —',
  'Haven funding confirmed but no merchant response was recorded (a crash between funding and',
  'the retry). Any other nextAction reports a conflict; never call this speculatively or pay again.',
  'Optional url: the https URL you quoted, used as x402.retry_url over the merchant\'s declaration.',
  'Returns { payment_id, payment_required, x402 } in the haven_pay_x402_quote shape. Then call',
  'haven_sign_x402 with this payment_id — the funding leg is already spent, so this signs nothing',
  'new on-chain and its signature must not be re-submitted. Take payment_header from ITS result',
  'and retry x402.retry_url with it. Do NOT pass its x402_binding to haven_x402_sign_header:',
  'it can only refuse.',
  // #2292: same obligation as the first-attempt path — a resumed retry Haven did not make is
  // just as unobservable as the original one.
  'Then report the outcome with haven_report_x402_outcome, passing that same payment_header.',
  'Carries no signer_compatibility of its own; an incompatible signer refuses at signing time.',
].join(' ')

// #2292: a NEW tool rather than a mode on haven_complete_mcp_tool.
//
// The two look adjacent — both end an x402 purchase and both write the same
// two records — but they differ in the one place that matters: WHO called the
// merchant. haven_complete_mcp_tool makes the call itself, so what it writes
// is observed; this tool writes what the caller ASSERTS about a call Haven
// deliberately did not make, because on the plain-HTTP path Haven never sends
// the merchant the PAID request (it sends only unpaid probes: haven_quote_x402's
// and, since #3739, request mode's) and never holds the key. Folding them together would put an
// observed fact and an asserted one behind one name, with a flag deciding
// which — and their arguments barely intersect (merchant_url / tool_name /
// payment_header versus outcome / merchant_status). That is the mode flag
// whose branches a caller has to learn, wearing the hat of deduplication.
// Kept terse on purpose: the "why a separate tool" reasoning above is for
// maintainers and does not belong in the served payload (#1591's per-tool
// budget, which this description sits comfortably under). What an agent needs
// is what it does, what to pass, what changes, and what it cannot do.
const REPORT_X402_OUTCOME_DESCRIPTION = [
  'Report what a plain-HTTP x402 merchant answered to a retry YOU made; Haven never sends it the',
  'paid request, so nothing else can. Pass payment_id, outcome ("accepted" for a 2xx, else "rejected"),',
  "merchant_status, optional merchant_body — on a rejection pass the merchant's body so its reason is recorded. A rejection surfaces stranded funds on your next",
  'haven_get_payment_status, not after 15 minutes. On an accepted outcome you may fold the',
  'settlement evidence into this call: pass the raw base64 PAYMENT-RESPONSE header as',
  'payment_response and/or settlement_tx_hash, plus payment_header (the header you retried',
  'with; a reported settlement is recorded only with it). Haven reads only the transaction',
  'from payment_response, verifies the hash on-chain BEFORE recording (a mismatch is refused), and the',
  'purchase is complete with no further tool. A rejection records no evidence.',
  'A 200 whose body says the payment settled but the call failed (error upstream_failed_after_settlement',
  'or alike, with payment.tx_hash) is outcome "call_failed": pass that body as merchant_body and the same',
  'evidence fields; Haven verifies the settlement first. Never sweep for it.',
  'Optionally pass delivery_reference — a NON-SECRET pointer to what the merchant',
  "delivered (product, order id) on the owner's receipt; code/token/key shapes are refused,",
  'so relay the secret to the owner.',
  'Evidence only, your own payments: moves no money. Not for merchants Haven',
  'called for you — haven_complete_mcp_tool and haven_settle_mcp_tool record what they saw.',
].join(' ')

// #3770: the delivery-quality report. A settled payment's `settled: true` is
// an on-chain fact and cannot be revisited — but nothing else recorded what
// the payment DELIVERED, so a paid call returning junk read as a success on
// the receipt (the 2026-10-08 Soundside run: 0.01 USDC, `":**\n"` back).
// This tool is the missing verdict: evidence-only, agent-scoped, and
// deliberately NOT folded into haven_report_x402_outcome — that tool records
// what a merchant ANSWERED to a retry (observed HTTP fact); this records
// what the agent judged about what it GOT. Different claims, different
// callers, near-disjoint arguments — same reasoning as #2292's split.
const REPORT_DELIVERY_QUALITY_DESCRIPTION = [
  'Record what a settled payment actually DELIVERED, when you are the agent that paid: quality',
  '"ok" (the output served its purpose), "unusable" (paid but the output could not be used) or',
  '"partial" (only part of it usable), plus an optional note (max 2000 chars) saying what was',
  'wrong. Use it after a Haven-completed MCP purchase (haven_settle_mcp_tool /',
  'haven_complete_mcp_tool) or a plain-HTTP retry whose output disappointed — especially when',
  'a paid call returned an error body, empty content or gibberish, so the receipt does not read',
  'as a success. Evidence only: it moves no money, never changes settled or any',
  'money field, and works only on your OWN settled payments (another agent\'s payment is',
  'refused). A re-report replaces your earlier verdict; the receipt carries it beside the',
  'payment.',
].join(' ')

const SWEEP_DELEGATE_DESCRIPTION = [
  'Recover stranded USDC from the delegate wallet back to the Haven wallet, gaslessly. Use when a',
  'payment failed or expired after funding, or on nextAction=sweep_stranded_funds. Two keyless phases:',
  '(1) call with no arguments — returns { status: "signature_required", authorization, expected_auth }',
  'or { status: "nothing_stranded" }; (2) sign via the signer tool haven_sign_sweep_delegate, then call',
  'again with { authorization, signature }. Returns { status: "swept", tx_hash, amount }.',
  'If the relay was broadcast but its outcome is not confirmed yet, the answer is SWEEP_OUTCOME_UNKNOWN',
  'with the tx_hash: do NOT prepare a new sweep — call this tool again with no arguments (or re-submit the',
  'SAME authorization and signature) to read its current state.',
  'USDC only — stranded native ETH is not recoverable through this path.',
].join(' ')

// #3126 — the hosted sufficiency check, deliberately NOT a balance tool: the
// constrained actor reads a boolean (covered true/false/null), never the
// treasury total. Kept lean by hand (not the full composed fragment) because
// the #1591 mean budget is a per-tool property measured at the cap; the
// shared fragment's summary leads verbatim so the drift test holds.
// #3329: outcome language only — never "delegation", "caveat" or "UserOp".
const OPEN_TASK_BUDGET_DESCRIPTION = [
  'Open a one-task budget that ends by itself: a cap good for at most ttl_minutes, reserved',
  'from the agent\'s own budget, apart from its period reset.',
  'Pass max_amount_human (whole tokens), ttl_minutes (1-1440), optional recipient (pins',
  'every payment to one address; x402 then only by direct settlement), label, token (default',
  'USDC). Returns { task_budget, sign_data, next_action } — sign, then relay with haven_submit',
  '(task_budget_id); signer_compatibility carries the recovery route if the signer predates',
  'task budgets. Over-cap, late or wrong-recipient spend is declined; nothing is queued.',
].join(' ')

const CLOSE_TASK_BUDGET_DESCRIPTION = [
  'End a task budget early, releasing its unspent cap back to the agent\'s own budget.',
  'Pass task_budget_id. A never-signed or already-expired budget ends immediately with',
  '{ task_budget, status: "closed" }; otherwise returns { task_budget, sign_data, next_action } —',
  'sign, then relay with haven_submit (task_budget_id); signer_compatibility carries the',
  'recovery route if the signer predates task budgets.',
].join(' ')

// #3518: the status check a close refusal's "re-check the budget's status"
// names — reads ONE task budget by id, any status (pending/closing rows
// included; haven_get_agent lists them with their status too).
const GET_TASK_BUDGET_DESCRIPTION = [
  'Read one task budget by id, any status.',
  'Returns { task_budget } with status (pending | open | closing | closed), isExpired, maxDisplay, recipientAddress, label and expiresAt —',
  'the check to run after a close or submit refusal says to re-check the budget\'s status.',
  'haven_get_agent lists live task budgets only.',
].join(' ')

const CHECK_FUNDS_DESCRIPTION = [
  sharedDescriptions.checkFunds.summary + '.',
  'Pass the token address or allowance symbol and ONE amount spelling: max_amount_human (whole tokens, preferred) or max_amount (atomic).',
  'Returns covered: true (holds at least the amount), false (a live chain read reports less — stop and tell the user the account is short), or null (the read failed — unverifiable, never absence; coverage_error says why).',
  'The balance itself is deliberately not returned — a sufficiency signal, not a balance read; budget_remaining_atomic is the PERMITTED figure (haven_get_allowances).',
  'Read-only: grants no authority, moves nothing; both retired rails answer 410.',
].join(' ')

const DISCOVER_TOOLS_DESCRIPTION = composeDescription({
  ...sharedDescriptions.discoverTools,
  nextActionGuidance:
    sharedDescriptions.discoverTools.nextActionGuidance +
    ' For an MCP entry with a spending cap in mind, prefer haven_prepare_catalog_purchase with its catalog_id.',
})

/**
 * #4872 part 2: checkout details on the hosted MCP-merchant paths
 * (`docs/architecture/13-checkout-details.md`). The pay tools refuse before
 * any intent; the settle and complete legs answer on the paid request this
 * server sends; on plain HTTP `haven_submit` hands the answer back for the
 * agent's own retry (part 2b). Hosted-only sentences: the shared fragments stay
 * surface-neutral, as the local runtime appends its own.
 */
const HOSTED_CHECKOUT_DETAILS_PAY_SENTENCE =
  'A required checkout detail this agent cannot share refuses with CHECKOUT_DETAILS_UNAVAILABLE before any payment: tell the user.'
const HOSTED_CHECKOUT_DETAILS_SETTLE_SENTENCE =
  'Requested checkout details ride the paid request (X-Checkout-Details, seller only, never stored); if a required one can no longer be shared, delivery refuses with CHECKOUT_DETAILS_UNAVAILABLE.'
/** #4872 part 2b: the plain-HTTP state-direct path, where the agent sends the paid request itself. */
const HOSTED_CHECKOUT_DETAILS_SUBMIT_SENTENCE =
  'A required x402 checkout detail this agent cannot share refuses with CHECKOUT_DETAILS_UNAVAILABLE before anything is relayed; an answer rides retry_headers or additional_retry_headers: send it unchanged.'

export const toolDescriptions: Record<HostedToolName, string> = {
  haven_get_agent: composeDescription(sharedDescriptions.getAgent),
  haven_get_allowances: composeDescription(sharedDescriptions.getAllowances),
  haven_check_funds: CHECK_FUNDS_DESCRIPTION,
  haven_sweep_delegate: SWEEP_DELEGATE_DESCRIPTION,
  haven_discover_tools: DISCOVER_TOOLS_DESCRIPTION,
  haven_submit_catalog_entry: composeDescription(sharedDescriptions.submitCatalogEntry),
  haven_send: composeDescription(sharedDescriptions.send, 'hosted'),
  haven_pay: PAY_DESCRIPTION,
  haven_submit: `${SUBMIT_DESCRIPTION} ${HOSTED_CHECKOUT_DETAILS_SUBMIT_SENTENCE}`,
  haven_pay_mcp_tool: `${PAY_MCP_TOOL_DESCRIPTION} ${HOSTED_CHECKOUT_DETAILS_PAY_SENTENCE}`,
  haven_quote_mcp_tool: QUOTE_MCP_TOOL_DESCRIPTION,
  haven_prepare_catalog_purchase: `${PREPARE_CATALOG_PURCHASE_DESCRIPTION} ${HOSTED_CHECKOUT_DETAILS_PAY_SENTENCE}`,
  haven_quote_catalog_purchase: QUOTE_CATALOG_PURCHASE_DESCRIPTION,
  haven_complete_mcp_tool: `${COMPLETE_MCP_TOOL_DESCRIPTION} ${HOSTED_CHECKOUT_DETAILS_SETTLE_SENTENCE}`,
  haven_settle_mcp_tool: `${SETTLE_MCP_TOOL_DESCRIPTION} ${HOSTED_CHECKOUT_DETAILS_SETTLE_SENTENCE}`,
  haven_quote_x402: QUOTE_X402_DESCRIPTION,
  haven_pay_x402_quote: `${PAY_X402_QUOTE_DESCRIPTION} ${HOSTED_CHECKOUT_DETAILS_PAY_SENTENCE}`,
  // #4872 part 2b: not a supported checkout-details path (the resume state carries no merchant extensions).
  haven_resume_x402_payment: `${RESUME_X402_DESCRIPTION} A resume sends no checkout-details answer.`,
  haven_report_x402_outcome: REPORT_X402_OUTCOME_DESCRIPTION,
  haven_report_delivery_quality: REPORT_DELIVERY_QUALITY_DESCRIPTION,
  haven_report_settlement_evidence: composeDescription(sharedDescriptions.reportSettlementEvidence),
  haven_get_payment_status: composeDescription(sharedDescriptions.getPaymentStatus),
  haven_get_resume_state: composeDescription(sharedDescriptions.getResumeState),
  haven_list_receipts: composeDescription(sharedDescriptions.listReceipts),
  haven_verify_receipt: composeDescription(sharedDescriptions.verifyReceipt),
  // #3723: the signed bundle's read, described from the shared fragment.
  haven_get_receipt: composeDescription(sharedDescriptions.getReceipt),
  haven_open_task_budget: OPEN_TASK_BUDGET_DESCRIPTION,
  haven_close_task_budget: CLOSE_TASK_BUDGET_DESCRIPTION,
  haven_get_task_budget: GET_TASK_BUDGET_DESCRIPTION,
}

export interface ToolSuccess<T> {
  success: true
  data: T
}

export interface ToolFailure {
  success: false
  code: string
  message: string
  /** Structured hint pointing the agent at the correct tool for this operation. */
  suggested_tool?: string
  statusCode?: number
  /**
   * #4468: the backend's own `error_code`, relayed verbatim on the branches
   * that answer a typed backend refusal with a typed hosted `code`. Before it,
   * the machine-readable reason survived only as English in `message`. Absent
   * on every other branch — the generic `HavenApiError` branch deliberately
   * does not relay it (that decision belongs to #4470, which edits the same
   * branch).
   */
  error_code?: string
  paymentId?: string
  status?: string
  phase?: string
  next_action?: string
  rail?: string
  idempotency_key?: string | null
  /**
   * Any retry of this payment needs a FRESH quote — the one behind this
   * failure is stale (`PAYMENT_WINDOW_EXPIRED`) or was refused against the
   * cap (`PRICE_EXCEEDS_MAX`, #2975). WHETHER to retry is `next_action`'s
   * call, not this field's: `check_status_later`/re-run for an expired
   * window, `stop_and_tell_user` (confirm the higher amount first) for a
   * cap refusal.
   */
  retry_with_new_quote?: boolean
  /**
   * #5256: the names of the `next_arguments` whose values are the merchant's
   * EXAMPLE, to be replaced with what the user asked for before the call.
   * Absent when there is none.
   */
  example_arguments?: string[]
  /**
   * #3609: on `PREPARE_REVERTED`, the short reason the simulation revert
   * named (a decoded enforcer error; never an AA code — those answer
   * `prepare_failed`) and the
   * backend's refusal classification. Chain text — display it, never act
   * on it.
   */
  revert_reason?: string | null
  refusal_reason?: string
  /**
   * #3731: on `PREPARE_REVERTED`, `insufficient_balance` when the revert was
   * the token's own insufficient-balance error — the account does not hold
   * enough of the token, and the remedy is funding (the next step is
   * `fund_account_or_raise_allowance` with a funding reason). Any other
   * revert carries no `revert_cause`.
   */
  revert_cause?: string
  /** #4872: the checkout-detail field NAMES a merchant requires and this agent cannot share (never values). */
  missing_fields?: string[]
  /** #4872: why they cannot be shared (`not_shared`, `not_stored`, `over_budget`, `unreadable`, …). */
  reason?: string
  /**
   * #3101 (epic #3105, decision 7): a refusal that carries a next step emits
   * the same `next_tool` family a success does, built by the SDK's typed
   * builder. Additive; `next_tool` is never null — an absent tool says why in
   * `next_tool_omitted_reason`.
   */
  next_tool?: string
  next_tool_server?: string
  next_tool_name?: string
  next_tool_server_role?: 'hosted' | 'signer'
  next_arguments?: Record<string, unknown>
  next_tool_omitted_reason?: string
  /**
   * #4828: the wait a rate limiter stated, in seconds, when its 429 body
   * carried one (the hourly x402 cap sends `retry_after_seconds: 60`). Present
   * only on that answer; the step's text says to wait for it before the one
   * re-call. Additive — no existing field changes meaning.
   */
  retry_after_seconds?: number
}

export type ToolPayload<T = unknown> = ToolSuccess<T> | ToolFailure

/**
 * A registered hosted-MCP handler: one tool's `(input) => ToolPayload`.
 *
 * Named here rather than inline in `tools.ts` because the capability modules
 * of epic #2806 each contribute a slice of the same map and must all describe
 * it in the same words. The `unknown` input is deliberate: every handler
 * parses its own arguments through `tools/parsing.ts` INSIDE its failure
 * envelope, so a validation error leaves as a `ToolFailure` rather than as a
 * raw throw (#2349).
 */
export type HostedToolHandler = (input: unknown) => Promise<ToolPayload>

/**
 * A handler map over some subset of the hosted tool surface.
 *
 * `HostedToolHandlers` (no argument) is the whole surface — what
 * `createToolHandlers` returns. `HostedToolHandlers<'haven_pay' | …>` is one
 * capability module's contribution, which is what makes a slice's ownership
 * checkable at compile time instead of only at registry-assert time.
 */
export type HostedToolHandlers<N extends HostedToolName = HostedToolName> = Record<
  N,
  HostedToolHandler
>
