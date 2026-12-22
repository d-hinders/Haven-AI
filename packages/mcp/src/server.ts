import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  HavenClient,
  havenClientIdentity,
  isSupportedNodeVersion,
  unsupportedNodeVersionMessage,
  type HavenClientUpdate,
} from '@haven_ai/sdk'
import { chainRpcsFromEnv, loadCredentials, type HavenCredentialFile } from './credentials.js'
import {
  createToolHandlers,
  toolDescriptions,
  toolSchemas,
  type HavenMcpToolName,
  type ToolPayload,
} from './tools.js'
import {
  consentInputFromClient,
  ensureConsent,
  registeredToolNames,
  type ConsentDecision,
} from './consent.js'

export interface HavenMcpServerOptions {
  credentialsPath?: string
  identityPath?: string
  signerPath?: string
  credentials?: HavenCredentialFile
  /**
   * When true, write the consent sidecar file (`<credentials>.ack.json`)
   * with the current consent hash and proceed. Surfaced via the `--ack`
   * CLI flag.
   */
  writeAck?: boolean
  /**
   * When true, skip the consent gate entirely. Reserved for tests and
   * controlled embedding — production CLIs should not set this.
   */
  skipConsent?: boolean
  /** Overridable so the Node-floor refusal is testable without spawning a Node. */
  nodeVersion?: string
}

export interface ResolvedHavenClient {
  client: HavenClient
  credentials: HavenCredentialFile
}

export async function createHavenClient(options: HavenMcpServerOptions = {}): Promise<HavenClient> {
  const { client } = await resolveHavenClient(options)
  return client
}

export async function resolveHavenClient(options: HavenMcpServerOptions = {}): Promise<ResolvedHavenClient> {
  // The choke point (#1161 review): `runStdioServer`, `createHavenClient` and
  // `createHavenMcpServer` all funnel through here, and the client built below
  // is delegate-key-bound — `pay()`, `sign()` and the x402 paths activate the
  // moment `delegateKey` is set. Guarding only the stdio entrypoint would leave
  // the embedding constructors reaching a signing-capable client on an
  // unsupported runtime, which is this issue's own bug one layer down.
  assertSupportedNodeVersion(options.nodeVersion)

  const credentialSource = options.credentialsPath || options.identityPath || options.signerPath
    ? {
        credentialsPath: options.credentialsPath,
        identityPath: options.identityPath,
        signerPath: options.signerPath,
      }
    : undefined
  const credentials = options.credentials ?? await loadCredentials(credentialSource)
  // #3996: per-chain read-only RPC endpoints from the environment — one flat
  // scalar per chain, `HAVEN_RPC_URL_<chainId>` (e.g. `HAVEN_RPC_URL_8453`,
  // `HAVEN_RPC_URL_84532`). With an entry for the payment's chain the SDK can
  // read the delegate's balance on an x402 idempotency collision and refuse on
  // the verifiable basis (`basis: 'settled'`) instead of `unverifiable`; a
  // funded delegate then resumes instead of refusing (the settled #3996 owner
  // decision). A malformed or unreachable URL degrades to `null` →
  // `unverifiable` inside the SDK — today's behaviour. No entries means no
  // key, and the client is constructed exactly as before. Read-only RPC: no
  // signing capability crosses this path.
  const chainRpcs = chainRpcsFromEnv(process.env)
  const client = new HavenClient({
    apiKey: credentials.apiKey,
    delegateKey: credentials.delegateKey,
    baseUrl: credentials.apiUrl,
    // Only added when non-empty so the unset-variable construction is byte-for-byte
    // today's: the SDK defaults `chainRpcs` to `{}` either way.
    ...(Object.keys(chainRpcs).length > 0 ? { chainRpcs } : {}),
    // #3303: name this package, not the SDK inside it, so the backend's
    // update hint and refusal speak about what the user actually installed.
    clientIdentity: havenClientIdentity(MCP_NAME, MCP_VERSION),
  })
  return { client, credentials }
}

export async function createHavenMcpServer(options: HavenMcpServerOptions = {}): Promise<McpServer> {
  const haven = await createHavenClient(options)
  return buildMcpServer(haven)
}

/**
 * Build an MCP server bound to the supplied Haven client.
 *
 * Each tool dispatch is wrapped in `haven.withRequestContext` so every
 * Haven API request the dispatch issues carries `X-Haven-MCP-Tool: <name>`
 * — and *only* that dispatch's requests see the header. The SDK uses an
 * `AsyncLocalStorage` for the context, so two tool calls running
 * concurrently cannot leak headers into each other and the backend
 * `agent_tool_invocations` rows are always attributed to the right tool.
 */
export const MCP_NAME = '@haven_ai/mcp'
export const MCP_VERSION = '0.16.0-alpha.0'

/**
 * MCP `instructions` — the critical path, surfaced to the model at
 * `initialize`. Shorter than the hosted server's: this runtime signs
 * in-process with the delegate key it holds, so there is no separate
 * haven-signer namespace or payment_id signing step to describe. Kept free
 * of any version literal; a guard test in `server.test.ts` pins that.
 */
export const MCP_INSTRUCTIONS = [
  'Haven local MCP server: signs in-process with the delegate key it holds on',
  'this machine — the key never leaves this process. Call haven_get_agent',
  'first, every session: identity, readiness, and live remaining budget in',
  'one call. Do not guess the wallet, network, or budget.',
  '',
  'To pay: haven_discover_tools to find a payable service, then',
  'haven_pay_mcp_tool for MCP merchants. For a plain-HTTP catalogue entry call',
  'haven_quote_x402, read the price, then haven_pay_x402_quote with the quote',
  'unchanged. Values named in example_arguments are the merchant\'s example: keep',
  'the fields and put in what the user asked for BEFORE you quote, because the',
  'body you quote is the one you pay for. haven_pay_x402 pays any other x402 paywall in one call. Tool responses carry next_action (nextAction is the same value, kept one more',
  'release) and, when no tool follows, next_tool_omitted_reason — follow them; description prose',
  'is fallback, not the source of truth.',
  '',
  'A payment outside the agent budget is declined before any money moves. Haven',
  'holds no approval queue, so there is nothing to poll and no approval will',
  'ever arrive for it. On a decline, or on any status you do not',
  'recognise, stop and tell the user: do not retry or re-sign, and ask them to',
  'grant or raise the budget in Haven. Spend authority is enforced on-chain by',
  'the user\'s account; Haven never holds keys and cannot override it.',
].join('\n')

export function buildMcpServer(haven: HavenClient): McpServer {
  const server = new McpServer(
    {
      name: MCP_NAME,
      version: MCP_VERSION,
    },
    { instructions: MCP_INSTRUCTIONS },
  )

  const handlers = createToolHandlers(haven)
  const registerTool = (server as any).tool.bind(server)
  for (const name of Object.keys(toolSchemas) as HavenMcpToolName[]) {
    registerTool(
      name,
      toolDescriptions[name],
      toolSchemas[name],
      async (args: unknown) =>
        haven.withRequestContext({ 'X-Haven-MCP-Tool': name }, async () =>
          toMcpResult(withClientUpdate(await handlers[name](args), haven.clientUpdate())),
        ),
    )
  }

  return server
}

/**
 * Refuse to start on an unsupported Node (#1161).
 *
 * Same reasoning as the signer's identical guard: install-time enforcement
 * cannot see a Node downgrade after setup, or a version manager handing the
 * agent runtime a different Node than the shell that connected. The local MCP
 * server drives payment construction against the signer, so it is held to the
 * package's declared floor rather than whatever happens to boot.
 */
export function assertSupportedNodeVersion(nodeVersion: string = process.versions.node): void {
  if (isSupportedNodeVersion(nodeVersion)) return
  const err: NodeJS.ErrnoException = new Error(
    unsupportedNodeVersionMessage({ subject: 'The Haven MCP server', nodeVersion }),
  )
  err.code = 'HAVEN_MCP_UNSUPPORTED_NODE'
  throw err
}

export async function runStdioServer(options: HavenMcpServerOptions = {}): Promise<void> {
  // Asserted inside resolveHavenClient — the choke point every key-bound path
  // shares — so it still runs here, before credentials are read.
  const { client: haven, credentials } = await resolveHavenClient(options)

  if (!options.skipConsent) {
    const decision = await runConsentGate(haven, credentials, options)
    if (!decision.ok) {
      // The consent block has already been printed by `ensureConsent`.
      const err: NodeJS.ErrnoException = new Error(
        decision.reason === 'env_var_mismatch'
          ? 'Haven MCP consent acknowledgement does not match the current configuration.'
          : 'Haven MCP server requires a one-time consent acknowledgement before starting.',
      )
      err.code = 'HAVEN_MCP_NO_CONSENT'
      throw err
    }
  }

  const server = buildMcpServer(haven)
  await server.connect(new StdioServerTransport())
}

export async function runConsentGate(
  haven: HavenClient,
  credentials: HavenCredentialFile,
  options: HavenMcpServerOptions,
): Promise<ConsentDecision> {
  const toolNames = registeredToolNames()
  const input = await consentInputFromClient(
    haven,
    {
      apiKey: credentials.apiKey,
      apiUrl: credentials.apiUrl,
      agentId: credentials.agentId,
      accountAddress: credentials.accountAddress,
      delegateAddress: credentials.delegateAddress,
      chainId: credentials.chainId,
      allowanceSummary: credentials.allowanceSummary,
    },
    toolNames,
  )
  // Prefer the path actually used to load credentials (covers
  // HAVEN_CREDENTIALS as well as --credentials). If neither file path is
  // available the operator must use HAVEN_MCP_ACK; --ack has nowhere to
  // write a sidecar in that case.
  const credentialsPath = options.identityPath ?? options.credentialsPath ?? credentials.sourcePath
  return ensureConsent(input, {
    credentialsPath,
    writeAck: options.writeAck,
  })
}

/**
 * #3303: attach the backend's `client_update` hint — the one THIS dispatch's
 * own requests received — to the tool result, so an agent on an outdated
 * runtime reads the update command on the call it made, success or failure.
 */
export function withClientUpdate(payload: ToolPayload, hint: HavenClientUpdate | undefined): ToolPayload {
  if (!hint || payload.client_update) return payload
  return { ...payload, client_update: hint }
}

function toMcpResult(payload: ToolPayload) {
  return {
    isError: !payload.success,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}
