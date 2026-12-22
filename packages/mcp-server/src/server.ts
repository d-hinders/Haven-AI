import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CallToolRequestSchema, type ServerResult } from '@modelcontextprotocol/sdk/types.js'
import { HavenClient, havenClientIdentity, strictMerchantEgressPolicy, type MerchantEgressPolicy } from '@haven_ai/sdk'
import { HOSTED_CONTRACT_FINGERPRINT } from './contract-fingerprint.js'
import { hostedConnectorUpgradeCommand } from './connector-channel.js'
import {
  assertHostedToolRegistry,
  createToolHandlers,
  toolDescriptions,
  toolInputSchema,
  toolSchemas,
  type HostedToolName,
  type ToolPayload,
} from './tools.js'
import { runTool } from './tools/support/index.js'
import { IDENTITY_GATE_EXEMPT, requireAgentIdentity } from './tools/identity-gate.js'

export { AGENT_IDENTITY_UNVERIFIED, IDENTITY_GATE_EXEMPT } from './tools/identity-gate.js'
export { HOSTED_CONTRACT_FINGERPRINT } from './contract-fingerprint.js'

export const HOSTED_SERVER_NAME = '@haven_ai/mcp-server'
export const HOSTED_SERVER_VERSION = '0.15.0-alpha.0'

/**
 * MCP `instructions` — the critical path, surfaced to the model at
 * `initialize` (some clients show this even when they never render individual
 * tool descriptions). Kept deliberately free of any version literal: nothing
 * here should ever need a version bump to stay true, so a guard test in
 * `server.test.ts` pins that. Full per-tool detail lives in `toolDescriptions`
 * below; this is the orientation a model reads before picking a tool at all.
 */
export const HOSTED_INSTRUCTIONS = [
  'Haven hosted MCP server: keyless. It constructs and relays payments and never',
  'holds or receives a signing key — signing happens only in the local',
  'haven-signer MCP server. Call haven_get_agent at the start of every session:',
  'identity, spend_authority_readiness, and live remaining budget in one call.',
  'That signal covers hosted identity + on-chain spend authority ONLY — it cannot',
  'see the local signer; a signer tool call (tools/list suffices) is the signer',
  'check. When catalog discovery is needed, haven_discover_tools can run in',
  'parallel with haven_get_agent — neither waits on the other.',
  '',
  'Server names: next_tool is Claude-family namespaced (mcp__<server>__<tool>)',
  'and names the DEFAULT server names, which is all this server can know: your',
  'local server names are your config, not ours. If yours differ — a named pair',
  'is haven-<slug> + haven-signer-<slug>, and Codex uses config keys haven /',
  'haven_signer — then next_tool and next_tool_server name a server you do not',
  'have. Use next_tool_server_role (hosted | signer) with next_tool_name, and',
  'resolve the role against your OWN configured servers.',
  'When more than one Haven pair is configured, you act as ONE agent per task:',
  'if the user has not said which (in the request, or a project-level choice',
  'they stated), ask before any payment tool. Keep every call inside that pair —',
  'a signer call goes to the signer of the hosted server you called: haven-<slug>',
  'with haven-signer-<slug>, bare haven with haven-signer, Codex haven with',
  'haven_signer. Confirm by identity, not name: haven_get_agent returns id and',
  'delegateAddress, and each signer states the agent id and delegate address',
  'it is bound to in its own instructions (compare the delegate address alone',
  'when a signer has no recorded agent id). If they differ, stop and sign',
  'nothing — switch to the signer whose identity matches.',
  '',
  'For a catalogued MCP merchant, use haven_discover_tools to find a catalog_id,',
  'then haven_quote_catalog_purchase when you need its live price before choosing',
  'a cap. Quotes are informational only: they never reserve a price or create',
  'a payment. Use haven_quote_mcp_tool for an arbitrary MCP merchant. When ready',
  'to buy, call haven_prepare_catalog_purchase with { catalog_id, max_amount_human } —',
  'a spending cap is required. Give it in whole tokens as the user said it:',
  'max_amount_human "1" is 1 USDC. (max_amount is the atomic-unit form, where',
  '"1" is 0.000001 USDC; send one or the other, never both.)',
  'When the user stated NO cap (the common "buy X" case): quote first,',
  'then cap at the live quoted amount. Never invent headroom and never ask the',
  'user for a number they did not volunteer. If the price then rises before',
  'prepare, the cap check refuses safely — re-quote and confirm the new price',
  'with the user. A cap the user DID state always wins over this convention.',
  'Every quote now also checks the agent\'s remaining budget at quote time and',
  'carries the answer in budget_check. When a quote returns safe_to_continue',
  'false — the quoted amount exceeds the budget, the agent\'s budget for the',
  'token has ENDED (waiting will not help; the owner must set a new one), it',
  'does not match an expected_amount you stated, the price could not be',
  'compared at all (price_comparison_made: false), or the merchant offers no',
  'payment option on the agent\'s network (haven_quote_x402: quote_stop_cause;',
  'the MCP and catalog quotes refuse with X402_NO_OPTION_ON_AGENT_CHAIN;',
  'X402_AGENT_CHAIN_UNKNOWN means re-call the same tool once) — do NOT proceed to pay: no',
  'cap is prefilled, and the price or the budget needs the user first. (This is',
  'advisory only: the on-chain policy still gates the actual payment.)',
  'Every payment tool response carries next_action,',
  'next_tool, and next_arguments — follow those fields first; description prose',
  'is fallback, not the source of truth. When no tool follows, next_tool is absent and',
  'next_tool_omitted_reason says why — that is a complete answer, not a gap to fill from',
  'prose. Resolve next_tool against your own server names (Server names, above).',
  '',
  'For a plain-HTTP x402 merchant (a catalog row with protocol: http, or any',
  'https paywall), call haven_quote_x402, then haven_pay_x402_quote with the',
  "quote's next_arguments { url, method, headers, body, max_amount_human } and no",
  'payment_required: Haven fetches the challenge itself, so never copy it.',
  'When a catalog hint or refusal carries example_arguments, the values it names',
  'are the merchant\'s example: keep the fields and put in what the user asked for',
  'BEFORE you quote, because the body you quote is the one you pay for.',
  'When the price is stated up front (an invoice total, for example), pass it',
  'as expected_amount on the quote: if the challenge quotes anything else, the',
  'quote returns safe_to_continue false with no cap and no next tool — stop',
  'and tell the user. If the quote says price_comparison_made: false, nobody',
  'compared the price: follow its next_action (re-quote once when the agent',
  'read failed, otherwise stop) and never read it as a match. Paying the invoice\'s own deposit address is an option',
  'only with the user\'s explicit go-ahead, and never once anything has been',
  'paid via x402.',
  "url is the quote's request_url, never its resource_url, which is the",
  "merchant's own declaration and may differ. Then follow the pay response's",
  'signer and scheme-specific guidance. EIP-3009 (funding leg): haven_sign_x402,',
  'then haven_submit, then retry the merchant yourself with the returned',
  'payment_header (the header names below), then haven_report_x402_outcome',
  'with that same payment_header (a reported settlement is recorded only with it).',
  "On a rejection, pass the merchant's body as merchant_body so its reason is recorded.",
  'erc7710: haven_sign, then haven_submit with settlement_scheme "erc7710", then',
  'retry the merchant yourself with the payment_header haven_submit returns',
  '(PAYMENT-SIGNATURE only), then record the merchant\'s settlement with',
  'haven_report_settlement_evidence (payment_id, settlement_tx_hash = the',
  '`transaction` in the merchant\'s PAYMENT-RESPONSE). The outcome report is EIP-3009-only.',
  '',
  'When YOU retry a merchant yourself (the plain-HTTP x402 path), always set',
  'PAYMENT-SIGNATURE (x402 v2) to the payment_header. A strict v2 merchant reads',
  'only that name, so sending the legacy X-PAYMENT alone is indistinguishable',
  'from sending no header at all — while on the EIP-3009 bridge the funding leg',
  'has already moved the money.',
  '',
  'Set exactly the headers the signer result names in retry_headers. Where you',
  'pick names yourself: PAYMENT-SIGNATURE ONLY, and add the legacy X-PAYMENT (v1)',
  "only when the merchant's 402 is x402Version 1. A v2 payment header echoes the",
  "merchant's own extensions and can run to several KB on either scheme (on",
  'erc7710 it carries the whole delegation chain), so sending it twice overflows',
  "the merchant's header limit and the request is refused with HTTP 431 — after",
  'the EIP-3009 funding leg has already moved the money.',
  '',
  'Signing and settling, every x402 payment tool: the response guidance names',
  'the signer tool — pass JUST { payment_id }; the signer fetches the exact',
  'bytes itself, so never copy or re-type typed_data. Direct payments',
  '(haven_send / haven_pay) name the same handoff and are compact by default',
  '(no typed_data / typed_data_b64; idempotency_key is generated when you',
  'pass none, and echoed on the result): sign by payment_id per their',
  'response guidance. If haven_sign refuses that call — carrying fallback: \'typed_data_b64\'',
  '(any code: a transport failure, a malformed body, a 5xx or 429 from Haven, or a',
  '404 on an older backend), or code SIGN_CONTEXT_REFUSED with',
  'backend_error_code sign_context_unavailable from an older signer with no',
  'such fallback (it signed nothing either way) — re-run the same direct-payment tool with',
  'the SAME idempotency_key plus include_signing_payload=true (repeating',
  'token/amount/recipient/task_budget_id/sub_budget_id, or it answers 409),',
  'then re-sign with { payload_hash, typed_data_b64 } from THAT result,',
  'passed through unchanged. Never send a payload_hash-only call. Then',
  'update the connector. On the EIP-3009 shape, settle',
  'with payment_id + signature + payment_header. On the erc7710 shape there is',
  'no funding leg and NO payment_header — settle with payment_id + signature',
  'only. The guidance says which shape you are on.',
  'A quote expires at expires_at: re-run the same tool with the SAME',
  'idempotency_key before signing again. An out-of-date signer refuses to sign',
  'with a machine-readable version-mismatch error (code, supported_versions,',
  'received_version) — stop, tell the user to run',
  `${hostedConnectorUpgradeCommand()} and the repair line it prints; nothing has been spent at that point.`,
  'If a merchant rejects AFTER funding, the delegate holds stranded funds —',
  'recover them with haven_sweep_delegate. (erc7710 has no funding leg, so',
  'nothing to sweep — but the merchant may already have settled: check',
  'haven_get_payment_status after the payment window and re-quote only if unsettled.)',
  '',
  'What settled means, every settle/complete response: true ONLY after Haven',
  'verified the settlement on-chain — a merchant answering 2xx is delivery,',
  'not money. On an unverified settlement (eip3009 or erc7710): settled false,',
  'delivered true (the goods are real), code DELIVERED_UNSETTLED or',
  'SETTLEMENT_PENDING, a SETTLEMENT_UNCONFIRMED warning, and',
  'settlement_tx_hash null when no transaction is known (a zero/placeholder',
  'hash is never emitted). Report the goods to the user but not a settled',
  'payment; follow next_tool — poll haven_get_payment_status, or hand a held',
  'settlement hash to haven_report_settlement_evidence for verification. On',
  'eip3009 the funding evidence makes the status read answer delivered with no',
  'next action, so poll it after about 3 minutes (the settlement sweep window)',
  'and use haven_sweep_delegate only if merchant_settlement_recorded is still',
  'not true then — a merchant that settled without sending a hash is recorded',
  'by the sweep and must not be swept.',
  '',
  'A payment outside the agent budget is declined before any money moves. Haven',
  'holds no approval queue, so there is nothing to poll and no approval will ever',
  'arrive for it. On a decline, on a guidance block with safe_to_continue',
  'false, or on any status you do not recognise, stop and tell the user — do not',
  'retry, re-sign, or re-pay — and ask them to grant or raise the budget in Haven.',
  'Spend authority is enforced on-chain by the user\'s account; Haven',
  'never holds keys and cannot override it.',
  '',
  'Contract fingerprint ' + HOSTED_CONTRACT_FINGERPRINT + ': every result from this',
  'server carries contract_fingerprint and server_version at the top level of',
  'its JSON. If a result contract_fingerprint differs from the fingerprint',
  'above, your tool list is STALE — the server moved on after you loaded it.',
  'Reconnect or restart the session before continuing (during a rolling deploy',
  'the fingerprint may alternate once: reconnect once, and if it still',
  'alternates, continue and report it). The list is stale in the same way when',
  'a next_arguments does not fit the schema YOUR client loaded for the HOSTED',
  'tool it names: never hand-build or reshape a payload to make it fit — defer',
  'to the live schema and the next_arguments Haven returns. Sending a',
  'next_arguments Haven returned, verbatim, is always allowed, even when a key',
  'in it is missing from the schema your client loaded: sending Haven\'s own',
  'arguments unchanged is not hand-building or reshaping. When a reconnect or',
  'restart does not change the tool list, remove and re-add the hosted MCP',
  'server entry in your client. A misfit on a',
  'SIGNER tool is signer skew, not a stale list: use the connector-upgrade',
  'guidance above. If a payment is already prepared or funded, keep its',
  'payment_id: after reconnecting, resume through haven_get_payment_status or',
  'haven_resume_x402_payment (haven_sweep_delegate for a stranded bridge',
  'balance). Never pay again.',
].join('\n')

export interface HostedClientOptions {
  /** Agent API key (identity) extracted from the request Bearer token. */
  apiKey: string
  /** Haven backend base URL the server relays through. */
  baseUrl?: string
  /**
   * #3747: override the strict hosted merchant-egress policy. Production
   * callers OMIT this — `createHostedHavenClient` then installs
   * `strictMerchantEgressPolicy()` (https-only public hosts, re-checked GET
   * redirects, while-reading byte caps, short probe budgets, finite paid
   * delivery). The override exists as the EXPLICIT test seam so tests reach
   * local fixture servers without carving an exemption into the production
   * policy, and for a deployment that must adjust budgets deliberately. It is
   * never read from request input.
   */
  merchantEgress?: MerchantEgressPolicy
}

/**
 * Build a **keyless** Haven client for one tenant (one request/session).
 *
 * The client is constructed without a `delegateKey`, so it can construct
 * intents (`createIntent`) and relay signatures (`submitSignature`) but cannot
 * sign. This is the non-custodial guarantee in code: the hosted server has no
 * key material and no signing path.
 *
 * @throws if a delegate key ever leaks into this path — a defensive guard so a
 * future refactor can't silently make the hosted server custodial.
 */
export function createHostedHavenClient(options: HostedClientOptions): HavenClient {
  // Base mainnet RPC, so the server can wait for ≥1 on-chain confirmation of
  // the Safe→delegate funding tx before delivering the X-PAYMENT header to the
  // merchant (ensureFundingConfirmed). Read-only RPC — no signing capability.
  const chainRpcs: Record<number, string> = {}
  const baseRpc = process.env.BASE_RPC_URL?.trim()
  if (baseRpc) chainRpcs[8453] = baseRpc

  const client = new HavenClient({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    chainRpcs,
    // #3747: the hosted server constrains every merchant request — quote,
    // MCP session, tool call, paid delivery, discovery — to public https
    // hosts, with re-checked redirects and while-reading body caps. The
    // per-request test seam is `options.merchantEgress`; production never
    // passes it. Without a policy the SDK would ship requests to any host
    // the agent names, including IP literals and *.railway.internal.
    merchantEgress: options.merchantEgress ?? strictMerchantEgressPolicy(),
    // #3303: the hosted server is Haven-deployed and outside the five
    // published packages, so the backend's compat table never hints or refuses
    // it; naming it keeps its requests from reading as a bare SDK embedder's.
    clientIdentity: havenClientIdentity('@haven_ai/mcp-server', HOSTED_SERVER_VERSION),
    // Intentionally NO delegateKey. See custody invariant in
    // docs/architecture/06-hosted-mcp-connect-flow.md.
  })

  if (client.delegateAddress !== undefined) {
    throw new Error(
      'Hosted Haven MCP server must be keyless: a delegate key was present on the client. ' +
        'The hosted server constructs and relays only — the edge signs.',
    )
  }

  return client
}

/**
 * Build an MCP server bound to a keyless Haven client.
 *
 * Each tool dispatch is wrapped in `haven.withRequestContext` so every Haven
 * API request that dispatch issues carries `X-Haven-MCP-Tool: <name>` and the
 * backend can attribute the audit-log row. The async-local store keeps
 * concurrent tenants' headers from leaking into each other.
 */
export function buildHostedMcpServer(haven: HavenClient): McpServer {
  const server = new McpServer(
    {
      name: HOSTED_SERVER_NAME,
      version: HOSTED_SERVER_VERSION,
    },
    { instructions: HOSTED_INSTRUCTIONS },
  )

  const handlers = createToolHandlers(haven)
  // #2807: fail loud BEFORE registration if the contract registry is
  // incomplete — a tool without a schema, description, input-policy decision
  // or handler cannot boot. Compile-time exhaustiveness (the Record
  // annotations and the input-policy sentinels) is the first instrument; this
  // runtime twin is the second, because vitest does not type-check and tsc
  // does not see a registry assembled at import time (#2349's rule).
  assertHostedToolRegistry(handlers)
  // #2312: `registerTool`, NOT the fluent `.tool(name, description, schema,
  // handler)` overload it replaced. The difference is load-bearing rather than
  // stylistic: `.tool`'s schema position accepts only a raw shape and throws
  // "received an unrecognized object" on the `ZodObject` that a strict tool
  // needs, so a `.strict()` schema is unregisterable through it. `registerTool`
  // passes a Zod schema through intact, and the SDK then enforces it in
  // `validateToolInput` — which is the ONLY layer that sees an undeclared key,
  // because the handler is called with the already-parsed arguments.
  // Both forms advertise the identical JSON Schema; see `STRICT_INPUT_TOOLS`.
  const registerTool = (server as unknown as {
    registerTool: (
      name: string,
      config: { description: string; inputSchema: unknown },
      handler: (args: unknown) => Promise<unknown>,
    ) => void
  }).registerTool.bind(server)

  for (const name of Object.keys(toolSchemas) as HostedToolName[]) {
    registerTool(
      name,
      { description: toolDescriptions[name], inputSchema: toolInputSchema(name) },
      async (args: unknown) =>
        haven.withRequestContext({ 'X-Haven-MCP-Tool': name }, async () => {
          if (!IDENTITY_GATE_EXEMPT.has(name)) {
            const identity = await runTool(() => requireAgentIdentity(haven))
            if (!identity.success) return toMcpResult(identity)
          }
          return toMcpResult(await handlers[name](args))
        }),
    )
  }

  // #3816: the strict-input and unknown-tool refusals a STALE client actually
  // hits are answered by the SDK's own CallTool handler (its
  // `validateToolInput` and the `_registeredTools` miss) BEFORE our handler
  // runs, so they never pass through `toMcpResult` and would carry neither the
  // fingerprint nor the version. Wrap that handler: re-register the CallTool
  // route with an annotating pass-through. The SDK's handler is read back out
  // of the request-handler map it was installed into (the same private map
  // `assertCanSetRequestHandler` guards) and remains the sole dispatcher —
  // the wrapper only post-processes the result it returns. Results our own
  // handlers produced are recognised by their JSON payload and left verbatim;
  // every remaining error text is an SDK-generated refusal and gains the
  // fingerprint plus the reconnect hint.
  const sdkCallTool = (
    server.server as unknown as {
      _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<unknown>>
    }
  )._requestHandlers.get('tools/call')
  if (sdkCallTool) {
    server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
      annotateStaleToolList(
        (await sdkCallTool(request, extra)) as CallToolResult,
      ) as unknown as ServerResult,
    )
  }

  return server
}

/** The shape of the CallTool result the SDK returns (only what we read). */
interface CallToolResult {
  isError?: boolean
  content?: { type: string; text?: string }[]
}

/**
 * True when the text is a JSON payload `toMcpResult` serialised — our handlers
 * already embed the fingerprint and version at its top level.
 */
function isHostedPayloadText(text: string): boolean {
  if (!text.startsWith('{')) return false
  try {
    const parsed: unknown = JSON.parse(text)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { success?: unknown }).success === 'boolean' &&
      typeof (parsed as { contract_fingerprint?: unknown }).contract_fingerprint === 'string'
    )
  } catch {
    return false
  }
}

const STALE_TOOL_LIST_SUFFIX =
  `\n\ncontract_fingerprint ${HOSTED_CONTRACT_FINGERPRINT} — your tool list may be stale. ` +
  'Reconnect or restart the session before continuing; if a payment is already ' +
  'prepared or funded, keep its payment_id and resume via haven_get_payment_status ' +
  'or haven_resume_x402_payment — never pay again.'

/**
 * Append the fingerprint and the stale-list hint to an SDK-generated refusal
 * (unknown tool, strict-input refusal). Hosted handler results are returned
 * unchanged: their payload already carries both fields inside its JSON.
 */
function annotateStaleToolList(result: CallToolResult): CallToolResult {
  if (!result?.isError) return result
  const first = result.content?.[0]
  if (first?.type !== 'text' || typeof first.text !== 'string') return result
  if (isHostedPayloadText(first.text)) return result
  return {
    ...result,
    content: [
      { ...first, text: first.text + STALE_TOOL_LIST_SUFFIX },
      ...(result.content?.slice(1) ?? []),
    ],
  }
}

function toMcpResult(payload: ToolPayload) {
  return {
    isError: !payload.success,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          {
            contract_fingerprint: HOSTED_CONTRACT_FINGERPRINT,
            server_version: HOSTED_SERVER_VERSION,
            ...payload,
          },
          null,
          2,
        ),
      },
    ],
  }
}
