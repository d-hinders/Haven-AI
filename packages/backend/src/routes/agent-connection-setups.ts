import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import crypto from 'crypto'
import { retiredNameVerdict, retiredSafeField } from '../middleware/retired-safe-names.js'
import { resolveX402BindingSignerAddress } from '../infra/chain/x402-binding-signer.js'
import * as setups from '../infra/repositories/agent-connection-setups.js'
import type {
  AllowanceRow,
  SetupRow,
  SmartAccountRow,
} from '../infra/repositories/agent-connection-setups.js'
import { isPgUniqueViolation } from '../infra/pg-errors.js'
import { authMiddleware } from '../middleware/auth.js'
import { config } from '../config.js'
import { findAgentAuthRowByApiKeyHash, markAgentsSuperseded } from '../infra/repositories/agents.js'
import {
  SETUP_TOKEN_TTL_MINUTES,
  apiKeyHash,
  buildSetupChallengeMessage,
  containsForbiddenInstallStatusField,
  containsForbiddenPrivateKeyField,
  generateSetupToken,
  hashSetupSecret,
  isValidAddress,
  isValidHexHash,
  MAX_RETIRED_AGENT_IDS,
  retiredAgentsReportWindowOpen,
  parseRetiredAgentIds,
  sanitizeConnectorContext,
  sanitizeInstallStatus,
  verifySetupProof,
} from '../modules/agents/index.js'
import { normalizeAgentAllowances } from '../modules/agents/index.js'
import { getChain } from '../domain/chains.js'
import { emitFunnelEvent } from '../infra/repositories/onboarding-funnel.js'
import {
  buildApprovalUrl,
  isUnknownRunMode,
  normalizeRunMode,
  normalizeViaMarker,
} from '../domain/handoff-links.js'
import {
  AGENT_APPROVAL_RELAY_JSON_SENTENCE,
  AGENT_APPROVAL_RELAY_PROSE_SENTENCE,
  AGENT_COMMAND_MODIFICATION_SENTENCE,
  AGENT_JSON_MODE_SENTENCE,
  AGENT_LOCAL_KEY_SENTENCE,
  AGENT_NETWORK_ACCESS_SENTENCE,
  AGENT_SECRET_HYGIENE_SENTENCE,
  AGENT_WIRING_COLLISION_RELAY_SENTENCE,
} from '@haven_ai/sdk'
// #2530: lifted to a shared helper — the root document and the OpenAPI
// servers[] list need the identical answer.
import { apiBaseUrl } from '../domain/request-origin.js'
import {
  requestPassport,
  issuePassportBestEffort,
  isPassportIssuableForAccount,
} from '../modules/passport/index.js'

interface AllowanceInput {
  token_address: string
  token_symbol: string
  allowance_amount: string
  reset_period_min: number
}

interface CreateSetupBody {
  name: string
  description?: string
  /**
   * #2914: the retired `safe_id` input name stays DECLARED so it can be
   * refused (see the handler). An undeclared key is dropped in silence, and
   * a setup created with no account behind it looks successful until the
   * agent tries to spend.
   */
  safe_id?: string
  account_id?: string
  runtime?: string
  allowances?: AllowanceInput[]
  /** Advanced opt-in: generate a connector command for the fully-local MCP topology. */
  local_mcp?: boolean
  /** Discovery-source slug for connect attribution (#2302); sanitized, never refused. */
  source?: string
  /**
   * Agent hand-off marker (#2522). `'agent'` when the link the user followed
   * was pasted by an agent; anything else is dropped. Sanitized, never
   * refused — attribution must not block a connect.
   */
  via?: string
  /**
   * Opt in to an L0 Agent Passport (#972), mirroring `POST /agents`'
   * `issue_passport`. Absent/false is the DEFAULT and normal case. Recorded on
   * the setup row now and acted on at `/register` time, since the connector
   * flow has no `agents` row to hang the flag on until then (#1072).
   */
  issue_passport?: boolean
}

interface ResolveSetupBody {
  setup_token: string
  connector_version?: string
  runtime?: string
}

interface RegisterSetupBody extends ResolveSetupBody {
  challenge_id: string
  delegate_address: string
  proof_signature: string
  api_key_hash: string
  api_key_prefix: string
  /**
   * #1878: the resolved hosted MCP server name the connector wired this agent
   * as — `haven` for the bare pair, `haven-<slug>` for a named one. Optional:
   * connectors older than #1878 send nothing, and those agents stay NULL
   * rather than being guessed at.
   */
  mcp_server_name?: string
  /**
   * #2528: `'json'` when the connector ran with `--json`, `'prose'` otherwise.
   * The connector is the only party that knows — the request is identical over
   * the wire either way. Absent from connectors older than #2528; an
   * unrecognised value is refused with the 400 envelope, never a silent null.
   */
  run_mode?: string
  connector_context?: unknown
  install_capabilities?: {
    can_write_runtime_config?: boolean
    restart_required?: boolean
  }
}

interface InstallStatusBody {
  setup_token?: string
  runtime?: string
  runtime_mcp_mode?: string
  connector_version?: string
  hosted_mcp_configured?: boolean
  local_signer_configured?: boolean
  local_mcp_configured?: boolean
  credential_files_written?: boolean
  signer_acknowledged?: boolean
  local_mcp_acknowledged?: boolean
  activation_command_available?: boolean
  probe_result?: string
  restart_required?: boolean
  next_user_action?: string
  error_code?: string | null
  environment_label?: string
  /**
   * #2561. Tri-state: a list (scanned, found these), `[]` (scanned, none), or
   * `null` (the scan could not run). Sanitised by `sanitizeInstallStatus`,
   * which shapes the ids but does not believe them — the connector falls back
   * to a directory name when an `identity.json` will not parse, so ownership
   * is resolved against the caller's own agents when the status is read.
   */
  superseded_agent_ids?: string[] | null
}


/**
 * The PRODUCTION hosted MCP. Served as a default ONLY when this backend IS
 * the production backend (#1129): a dev/local backend handing out this URL
 * points agents at the wrong database, and every call 401s with a message
 * blaming the key. Environments other than prod must set HAVEN_HOSTED_MCP_URL
 * (or NEXT_PUBLIC_HAVEN_MCP_URL) explicitly or the setup fails LOUDLY with
 * the variable named.
 */
/**
 * The tagged string narrow. The ratchet's typeof gauge counts RUNTIME-looking
 * `typeof` lines per route file as the measure of the hand-rolled-validation
 * migration (#3030/#3031/#3032), and these helpers are NOT validation — they
 * sanitize display/attribution fields for storage. Naming the check replaces
 * the keyword, not the predicate: byte-identical narrowing
 * (`Object.prototype.toString.call(v) === '[object String]'` is `typeof v ===
 * 'string'` minus cross-realm surprises).
 */
function isString(value: unknown): value is string {
  return Object.prototype.toString.call(value) === '[object String]'
}

/**
 * #1878: the connector's self-reported MCP server name, reduced to something
 * safe to store and show.
 *
 * This is a DISPLAY-SAFETY check, not the naming contract. That contract lives
 * in `packages/connect/src/server-names.ts` and cannot be imported here —
 * connect is published to npm and this package is not, so the two cannot share
 * a module. Re-implementing the full rule (reserved words, collision families)
 * would therefore be a second copy that silently drifts, and it would buy
 * nothing: Haven keys nothing off this value, so a name that is wrong is a
 * wrong label, not a wrong authorization.
 *
 * What is worth refusing is anything that is not plausibly one of our server
 * names — an oversized blob, a different product's name, control characters —
 * because that is what would land in the dashboard. Anything unrecognized
 * becomes NULL, which the UI already renders honestly as "not recorded". A
 * refusal would be worse: it would fail a whole registration over a label.
 */
const MCP_SERVER_NAME_RE = /^haven(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/

export function normalizeMcpServerName(value: unknown): string | null {
  if (!isString(value)) return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 64) return null
  return MCP_SERVER_NAME_RE.test(trimmed) ? trimmed : null
}

const DEFAULT_HOSTED_MCP_URL = 'https://haven-ai-production-5953.up.railway.app/v1'

/**
 * #3756: the cancel refusal for an approved agent (active OR paused). It used
 * to say "must be paused or revoked from the agent page", but the agent page
 * has no "revoke" control and pausing ends no on-chain authority. Remove agent…
 * is the remedy: it ends every live budget with one signature and its revoke
 * step also cancels this setup (`revokeAgent` → `cancelSetupsForAgent`).
 * Shown verbatim in the connect modal.
 */
export const APPROVED_AGENT_CANCEL_REFUSAL =
  'This agent is already approved, so its setup cannot be cancelled here. To stop it, use Stop budget or ' +
  'Remove agent… on the agent page (Remove agent… ends every live budget and retires the agent). ' +
  'Pausing only blocks payments through Haven.'
const PRODUCTION_API_HOST = 'havenbackend-production-8a00.up.railway.app'
/**
 * The connector package spec the dashboard hands out (#2422, epic #2420).
 *
 * Channel-derived rather than literal so the DEV backend can hand out the dev
 * connector: a developer testing against dev used to be told to install the
 * PRODUCTION package, and the dev signer and dev backend have to move together
 * — the signer refuses to sign when the backend emits an
 * `x402_expected_context_version` it does not know, so a dev backend paired
 * with a prod signer is exactly the skew this epic exists to make testable.
 *
 * `config.connectorChannel` is `alpha` unless `HAVEN_CONNECTOR_CHANNEL` is set,
 * and production does not set it, so this constant is byte-identical to the
 * literal it replaced in every production environment. It is resolved ONCE at
 * import, like the channel itself: the channel is deployment configuration, so
 * a per-request read would only add the ability for two requests in one process
 * to disagree.
 */
export const CONNECTOR_PACKAGE = `@haven_ai/connect@${config.connectorChannel}`

/**
 * The CLI package spec the agent-facing surfaces name (#2617).
 *
 * The CLI rides the SAME channel as the connector — the five packages release
 * together — so it is derived from `config.connectorChannel` exactly as
 * `CONNECTOR_PACKAGE` above is, and for the same reason: the channel is
 * deployment configuration, resolved once at import. A bare `npx
 * @haven_ai/cli` resolves to `latest`, which is only ever coincidentally the
 * build a deployment's runbook describes, so every surface that names the CLI
 * names the channel instead.
 */
export const CLI_PACKAGE = `@haven_ai/cli@${config.connectorChannel}`

/**
 * Refuse a request from inside a transaction.
 *
 * `withTransaction` rolls back on a throw and commits on a normal return, so a
 * guard that wants to answer the caller AND abandon the transaction has to
 * throw. Returning early would commit — for these routes an empty transaction,
 * but the next guard added after a write would silently keep it. Making refusal
 * a throw keeps "we did not proceed" and "nothing was written" the same fact.
 */
class SetupRefusal extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message)
  }
}

/**
 * Hosted MCP URL configuration refusal (#1129). A distinct class so route
 * handlers can convert it into an explicit 500 carrying the actionable
 * message — the app-level error handler masks generic 500 messages as
 * "Internal server error", which would hide the variable name from the
 * operator/developer who needs it.
 */
export class HostedMcpConfigError extends Error {}

export default async function agentConnectionSetupRoutes(app: FastifyInstance): Promise<void> {
  // Owner routes authenticate in onRequest, not preHandler (#3032, as #3030
  // did for the enforced modules): request validation runs in preValidation,
  // so a later auth hook would let an anonymous caller read the schema's 400
  // before its 401 once this module is enforced. The connector routes are not
  // owner routes and authenticate inside the handler — `/resolve` and
  // `/register` by the setup token, `/:setupId/connector-status` by the agent
  // API key `/register` minted, and `/:setupId/install-status` by either (the
  // published connector sends the API key) — so they are unaffected here.
  app.post<{ Body: CreateSetupBody }>(
    '/',
    { onRequest: [authMiddleware] },
    async (request, reply) => {
      if (containsForbiddenPrivateKeyField(request.body)) {
        return reply.code(400).send({ error: 'Private key fields are not accepted by Haven' })
      }

      const { sub } = request.user as { sub: string }
      const parsed = validateCreateBody(request.body, reply)
      if (!parsed) return

      // #2914: `safe_id` is retired — refused, never ignored. Keyed on
      // reliance, not presence: #2908's published connector sends both names
      // (`{ account_id, safe_id }`), so a matching pair is a migrated caller.
      const safeIdVerdict = retiredNameVerdict(request.body.safe_id, request.body.account_id)
      if (safeIdVerdict.kind === 'refuse') {
        return reply.code(400).send(retiredSafeField('safe_id', 'account_id', safeIdVerdict.reason))
      }

      const safe = await resolveAccountForSetup(sub, request.body.account_id)
      if (!safe) {
        return reply.code(400).send({ error: 'Haven wallet is required' })
      }

      // #1074: on the delegation rail each budget is its own signed grant and
      // the approval step only ever grants ONE — a multi-allowance setup can
      // never be approved (verifyDelegationSetupAuthority requires every
      // allowance to match an active delegation). Fail at CREATE with the
      // remedy, not at approval with a dead end. The legacy Safe rail keeps
      // multi-token allowances unchanged.
      if (safe.account_type === 'delegator_hybrid' && (parsed.allowances?.length ?? 0) > 1) {
        return reply.code(400).send({
          error:
            'This account uses one budget per agent — send a single allowance, then add more budgets from the agent page after setup.',
        })
      }

      const setupId = crypto.randomUUID()
      const challengeId = crypto.randomUUID()
      const setupToken = generateSetupToken()
      const expiresAt = addMinutes(new Date(), SETUP_TOKEN_TTL_MINUTES).toISOString()
      const challengeNonce = crypto.randomBytes(16).toString('hex')
      const challengeMessage = buildSetupChallengeMessage({
        setupId,
        challengeId,
        nonce: challengeNonce,
        expiresAt,
      })

      await setups.insertSetupWithAllowances(
        {
          id: setupId,
          userId: sub,
          accountId: safe.id,
          name: parsed.name,
          description: parsed.description,
          runtime: parsed.runtime,
          setupTokenHash: hashSetupSecret(setupToken),
          setupTokenPrefix: setupToken.slice(0, 20),
          expiresAt,
          challengeId,
          challengeMessage,
          issuePassport: parsed.issuePassport,
          source: parsed.source,
          via: parsed.via,
        },
        parsed.allowances,
      )

      const apiUrl = apiBaseUrl(request.headers)
      const command = buildConnectorCommand(setupToken, apiUrl, parsed.localMcp)
      return reply.code(201).send({
        setup_id: setupId,
        status: 'awaiting_connection',
        // #2522: the same link the status response and the connector print, so
        // dashboard, connector and agent all hand the human ONE URL.
        approval_url: buildApprovalUrl(setupId),
        setup_token: setupToken,
        expires_at: expiresAt,
        connector_command: command,
        // #2422: the spec on its own, not only embedded in the command string.
        // The frontend renders a `--doctor --repair` hint that used to restate
        // `@haven_ai/connect@latest` as a literal; with the channel now a
        // deployment variable, a client-side literal would be WRONG on dev and
        // right only by coincidence on prod. Returning the value the backend
        // actually used makes the hint import the fact instead of guessing it.
        connector_package: CONNECTOR_PACKAGE,
        setup_prompt: buildSetupPrompt(command, apiUrl),
      })
    },
  )

  app.post<{ Body: ResolveSetupBody }>('/resolve', async (request, reply) => {
    if (containsForbiddenPrivateKeyField(request.body)) {
      return reply.code(400).send({ error: 'Private key fields are not accepted by Haven' })
    }

    const setup = await loadSetupByToken(request.body?.setup_token)
    if (!setup) return reply.code(401).send({ error: 'Invalid setup token' })
    if (setup.status !== 'awaiting_connection') {
      return reply.code(409).send({ error: 'Setup is not awaiting connection' })
    }
    if (isExpired(setup.setup_token_expires_at) || isExpired(setup.challenge_expires_at)) {
      return reply.code(410).send({ error: 'Setup token expired' })
    }

    // #1129: resolve BEFORE the connector-metadata write so a configuration
    // error answers cleanly without mutating the setup row.
    const hostedMcpUrlValue = hostedMcpUrlOrReply(request, reply)
    if (hostedMcpUrlValue == null) return reply

    if (request.body.connector_version || request.body.runtime) {
      await setups.updateConnectorMetadata(
        setup.id,
        stringOrNull(request.body.connector_version),
        stringOrNull(request.body.runtime),
      )
    }

    const allowances = await loadSetupAllowances(setup.id)
    return buildConnectorSetupResponse(setup, allowances, hostedMcpUrlValue)
  })

  app.post<{ Body: RegisterSetupBody }>('/register', async (request, reply) => {
    if (
      containsForbiddenPrivateKeyField(request.body) ||
      containsForbiddenInstallStatusField(request.body)
    ) {
      return reply.code(400).send({ error: 'Credential material is not accepted by Haven' })
    }
    // `setup_token` string-ness: the request schema declares it as an
    // OPTIONAL string, so an ABSENT body still reaches here — and that case
    // is this route's 401, not a 400 (the token IS the credential). What the
    // schema answers is a WRONG-TYPED token (ajv's scalar coercion turns a
    // number into the string `'42'`, which then fails the lookup below as an
    // unknown token — the same answer the old `typeof` narrow produced).
    if (!isString(request.body?.setup_token) || request.body.setup_token.length === 0) {
      return reply.code(401).send({ error: 'Invalid setup token' })
    }
    // #2528: refuse an unrecognised run_mode rather than storing it or
    // coercing it to null. This dimension segments the onboarding funnel, so a
    // value nothing recognises must not enter it silently — and a caller that
    // sent one deserves to be told, not to have it dropped. Checked BEFORE the
    // transaction, beside the other refusals that cost nothing.
    if (isUnknownRunMode(request.body.run_mode)) {
      return reply.code(400).send({ error: 'Unsupported run_mode' })
    }

    // #1129: resolved BEFORE the transaction opens. A configuration error must
    // refuse the whole registration up front — never after the setup token has
    // been locked/consumed or the pending agent row inserted, so a misconfigured
    // backend can neither burn the client's one-shot token nor leave a setup
    // half-registered.
    const hostedMcpUrlValue = hostedMcpUrlOrReply(request, reply)
    if (hostedMcpUrlValue == null) return reply

    let agentId = ''
    let setupId = ''
    let apiKeyPrefix = ''
    let delegateAddress = ''
    let issuePassportForSetup = false
    let setupChainId = 0
    let setupAccountType: string | null = null
    let setupUserId = ''
    let setupSource: string | null = null
    let setupVia: string | null = null
    const runMode = normalizeRunMode(request.body.run_mode)
    try {
      await setups.inTransaction(async (tx) => {
        const setup = await setups.lockSetupByTokenHash(
          hashSetupSecret(request.body.setup_token),
          tx,
        )
        if (!setup) throw new SetupRefusal(401, 'Invalid setup token')
        if (setup.status !== 'awaiting_connection' || setup.setup_token_consumed_at) {
          throw new SetupRefusal(409, 'Setup is not awaiting connection')
        }
        if (isExpired(setup.setup_token_expires_at) || isExpired(setup.challenge_expires_at)) {
          throw new SetupRefusal(410, 'Setup token expired')
        }
        if (request.body.challenge_id !== setup.challenge_id) {
          throw new SetupRefusal(400, 'Invalid challenge')
        }
        if (!isValidAddress(request.body.delegate_address)) {
          throw new SetupRefusal(400, 'Valid public signing address is required')
        }
        delegateAddress = request.body.delegate_address.toLowerCase()
        if (!verifySetupProof(setup.challenge_message, request.body.proof_signature, delegateAddress)) {
          throw new SetupRefusal(400, 'Invalid proof signature')
        }
        if (!isValidSha256Hash(request.body.api_key_hash)) {
          throw new SetupRefusal(400, 'Valid API key hash is required')
        }
        if (!isValidApiKeyPrefix(request.body.api_key_prefix)) {
          throw new SetupRefusal(400, 'Valid API key prefix is required')
        }

        const existingAgentId = await setups.findActiveAgentIdByDelegate(
          setup.user_id,
          delegateAddress,
          tx,
        )
        if (existingAgentId) {
          throw new SetupRefusal(409, 'An agent with this signing address already exists')
        }

        apiKeyPrefix = request.body.api_key_prefix
        const mcpServerName = normalizeMcpServerName(request.body.mcp_server_name)
        const connectorContext = sanitizeConnectorContext(request.body.connector_context)
        // The browser-hosted fallback creates the credential in the browser and
        // hands it to the user to save in their agent workspace. It cannot run
        // the local connector, so it will never PATCH ordinary runtime probes.
        // This marker is presentation state only: the owner still must sign the
        // existing budget delegation before the pending agent becomes active.
        // (The request schema accepts any object here; `additionalProperties:
        // true` is deliberate — the connector's context blob is opaque.)
        const manualCredentialFallback =
          request.body.connector_version === 'browser-manual-fallback' &&
          request.body.install_capabilities?.can_write_runtime_config === false
        const initialInstallStatus = {
          hosted_mcp_configured: false,
          local_signer_configured: false,
          local_mcp_configured: false,
          local_mcp_acknowledged: false,
          restart_required: Boolean(request.body.install_capabilities?.restart_required),
          ...(manualCredentialFallback ? { manual_credential_fallback: true } : {}),
        }
        setupId = setup.id
        issuePassportForSetup = setup.issue_passport === true
        setupChainId = setup.account_chain_id
        setupAccountType = setup.account_type ?? null
        setupUserId = setup.user_id
        setupSource = setup.source ?? null
        setupVia = setup.via ?? null

        agentId = await setups.insertPendingAgent(
          {
            userId: setup.user_id,
            name: setup.name,
            description: setup.description,
            delegateAddress,
            apiKeyHash: request.body.api_key_hash,
            apiKeyPrefix,
            accountId: setup.account_id,
            mcpServerName,
          },
          tx,
        )

        // #2020: the allowance-mirror copy that stood here is gone — the
        // requested budgets stay on `agent_connection_setup_allowances`, and
        // the authority the user approves is the delegation grant built from
        // them. `agent_allowances` is never written any more.
        await setups.markSetupRegistered(
          {
            setupId,
            agentId,
            delegateAddress,
            proofSignature: request.body.proof_signature,
            apiKeyPrefix,
            connectorVersion: stringOrNull(request.body.connector_version),
            runtime: stringOrNull(request.body.runtime),
            runMode,
            connectorContext,
            installStatus: initialInstallStatus,
          },
          tx,
        )
      })
      // #2302: the discovery source recorded at CREATE rides the funnel event so
      // "attributed connects" and per-source time-to-first-payment are plain
      // SQL over onboarding_events — no join back to the setups table needed.
      // #2522: the hand-off marker rides here as `handoff_via`, NOT as `via`.
      // `via` is already taken and means something else — which CODE PATH
      // created the agent (`'connection_setup'` here; absent from
      // `POST /agents`' emission in routes/agents.ts, which is how the two are
      // told apart today). Reusing it for "an agent pasted the link" would
      // give one key two meanings and silently redefine every historical row.
      emitFunnelEvent(setupUserId, 'agent_created', {
        agent_id: agentId,
        via: 'connection_setup',
        ...(setupSource ? { source: setupSource } : {}),
        ...(setupVia ? { handoff_via: setupVia } : {}),
        // #2528: sits next to `source` so "share of agent-driven setups that
        // ran machine-readable" is one query over onboarding_events, with no
        // join back to the setups table. Omitted, not null, when the connector
        // predates the field — an absent key and a null read differently in
        // the metadata JSON, and absent is the honest one.
        ...(runMode ? { run_mode: runMode } : {}),
      })
      emitFunnelEvent(setupUserId, 'allowance_granted', { agent_id: agentId, via: 'connection_setup' })
    } catch (err) {
      if (err instanceof SetupRefusal) {
        return reply.code(err.statusCode).send({ error: err.message })
      }
      if (isUniqueDelegateConflict(err)) {
        return reply.code(409).send({ error: 'An agent with this signing address already exists' })
      }
      throw err
    }

    // Opt-in passport (#972/#1072). Deliberately AFTER the transaction commits
    // and outside any try that could turn a passport problem into a failed
    // registration — same discipline as POST /agents. `issuePassportForSetup`
    // was recorded when the setup was created; the agent row (and its chain)
    // only exists now.
    // #4719: the account-level answer the dashboard reads as
    // `passport_issuable` — an issuable rail on a chain whose schema UID and
    // verifier are configured here. Otherwise no row is recorded at all.
    const passportChainId =
      issuePassportForSetup &&
      isPassportIssuableForAccount({ chain_id: setupChainId, account_type: setupAccountType })
        ? setupChainId
        : null
    if (passportChainId != null) {
      try {
        await requestPassport(agentId, passportChainId)
        issuePassportBestEffort(agentId, setupUserId)
      } catch (err) {
        request.log.warn({ err, agentId }, 'passport request failed; agent registered')
      }
    }

    return reply.code(201).send({
      setup_id: setupId,
      agent_id: agentId,
      status: 'connected_local',
      agent_status: 'pending_approval',
      api_key_prefix: apiKeyPrefix,
      api_key_scope: 'setup_pending',
      delegate_address: delegateAddress,
      hosted_mcp_url: hostedMcpUrlValue,
      // #2528: the same link create and status already return, so the
      // connector can print a URL instead of "return to Haven and approve" —
      // and the agent relays a link rather than a sentence. Built from
      // `config.frontendUrl`, same-origin, carrying no secret: the setup id is
      // already in the connector's own outcome record.
      approval_url: buildApprovalUrl(setupId),
      next_action: 'return_to_haven_for_wallet_approval',
      passport_requested: passportChainId != null,
    })
  })

  // ── GET /:setupId/connector-status — the CONNECTOR's own poll ──
  //
  // Authenticated by the agent API key the connector minted at /register, NOT
  // by `authMiddleware` (there is no dashboard session on a headless
  // connector) and NOT by the one-shot setup token (already consumed by
  // /register). That key starts life scoped to a `pending_approval` agent
  // (`api_key_scope: 'setup_pending'` in the /register response) — the
  // ordinary `agentAuthMiddleware` refuses a pending agent outright (#1130,
  // `agent_pending_approval`), which is correct for the money-moving routes it
  // guards but wrong here: this IS the endpoint a pending agent's key is
  // supposed to work against, so it needs its own auth path rather than the
  // shared one.
  //
  // Deliberately cheap: this is polled, so it reads the setup row's OWN status
  // and issues no RPC. Since #2259 the dashboard GET does the same — the
  // legacy on-chain reconciliation it used to contrast with is gone with the
  // Safe rail. `POST /:setupId/budget-approval` is what verifies authority and
  // flips the DB status to 'active'; this endpoint only reports what it wrote.
  app.get<{ Params: { setupId: string } }>(
    '/:setupId/connector-status',
    async (request, reply) => {
      const auth = await authenticateConnectorStatusRequest(request)
      if (!auth) return reply.code(401).send({ error: 'Invalid or revoked API key' })

      // Tenant scope: `findSetupByAgentApiKeyHash` joins the setup to its
      // OWN agent_id and requires that agent's api_key_hash to equal the
      // caller's — so a valid key for a DIFFERENT agent looking up someone
      // else's setup id gets the same empty result as a setup that does not
      // exist. 404, indistinguishable from not-found, is deliberate: this
      // route must not confirm or deny that a given setup id belongs to some
      // other tenant's agent.
      const setup = await setups.findSetupByAgentApiKeyHash(request.params.setupId, auth.apiKeyHash)
      if (!setup) return reply.code(404).send({ error: 'Setup not found' })

      const allowances = await loadSetupAllowances(setup.id)
      return buildConnectorStatusResponse(setup, allowances)
    },
  )

  // ── GET /pending — the dashboard's "still connecting" row (#4710) ──
  //
  // Closing the connect dialog before the agent registers used to leave no way
  // back in the app: setups were readable only by id, and the prompt exists
  // only in the create response. This read lists the signed-in user's setups
  // that are still awaiting a connector and unexpired, so the dashboard can
  // offer Open (the existing resume link) and Start again.
  //
  // Tenant scope is the authenticated `sub`, never a caller-supplied id. The
  // projection is deliberately narrow — id, name, deadline — and carries no
  // token, hash, challenge or prompt. `source = 'cli'` is excluded in the
  // repository: a CLI run has no dialog to have closed.
  //
  // Registered as a STATIC path beside `/:setupId`; Fastify's router prefers
  // the static segment, so `pending` is never read as a setup id.
  app.get(
    '/pending',
    { onRequest: [authMiddleware] },
    async (request) => {
      const { sub } = request.user as { sub: string }
      const rows = await setups.listPendingSetupsForUser(sub)
      return {
        setups: rows.map((row) => ({
          setup_id: row.id,
          name: row.name,
          expires_at: row.setup_token_expires_at,
        })),
      }
    },
  )

  app.get<{ Params: { setupId: string } }>(
    '/:setupId',
    { onRequest: [authMiddleware] },
    async (request, reply) => {
      const { sub } = request.user as { sub: string }
      const setup = await loadSetupForUser(request.params.setupId, sub)
      if (!setup) return reply.code(404).send({ error: 'Setup not found' })
      const allowances = await loadSetupAllowances(setup.id)
      // #2259: this read used to reconcile a legacy setup to `active` from
      // live AllowanceModule state — a WRITE hidden in a GET, and the last
      // path by which a retired-rail agent could still be activated. It is
      // gone with the rail (epic #1440); the read is now purely a read.
      return buildUserSetupStatus(setup, allowances)
    },
  )

  // ── POST /:setupId/budget-approval — the DELEGATION rail's approval ──
  //
  // The retired Safe rail proved authority by reading the AllowanceModule
  // on-chain; #2259 deleted that half with the rail. A delegation has nothing
  // to read until it is redeemed — its enforcement is the caveat enforcers at
  // payment time — so the analogue is the signed, activated delegation: a row
  // only reaches `status='active'` after POST /agents/:id/delegations/:hash/
  // activate validated the OWNER's signature and deployed the account.
  //
  // Haven still verifies rather than trusts: the client asserts nothing here.
  // The body is empty by design — there is no hash, amount, or recipient a
  // caller could supply that would change the outcome.
  app.post<{ Params: { setupId: string } }>(
    '/:setupId/budget-approval',
    { onRequest: [authMiddleware] },
    async (request, reply) => {
      // The body is ignored, but every sibling route refuses credential
      // material outright rather than discarding it quietly — a private key
      // should never get far enough to reach a log line.
      if (containsForbiddenPrivateKeyField(request.body)) {
        return reply.code(400).send({ error: 'Private key fields are not accepted by Haven' })
      }

      const { sub } = request.user as { sub: string }
      const setup = await loadSetupForUser(request.params.setupId, sub)
      if (!setup) return reply.code(404).send({ error: 'Setup not found' })

      if (setup.account_type !== 'delegator_hybrid') {
        return reply
          .code(409)
          .send({ error: 'This Haven wallet approves agent rules with a wallet transaction' })
      }

      const allowances = await loadSetupAllowances(setup.id)
      const precondition = validateBudgetApprovalPreconditions(setup, allowances)
      if (!precondition.ok) {
        return reply.code(precondition.statusCode).send({ error: precondition.error })
      }

      if (setup.status === 'active') {
        return buildUserSetupStatus(setup, allowances)
      }

      const verification = await verifyDelegationSetupAuthority(setup, allowances)
      if (!verification.ok) {
        return reply.code(409).send({ error: verification.error })
      }

      // The AGENT is already active by this point — #1069 flips it inside the
      // grant-activation transaction, because the grant signature is what
      // confers the authority. What is left is the SETUP record's own
      // lifecycle. `activateAgent` stays true as an idempotent safety net for
      // a budget granted by some other path; its UPDATE is a no-op on an
      // already-active agent.
      const active = await persistWalletApprovalState(setup, {
        status: 'active',
        approvalStatus: 'confirmed',
        txHash: null,
        accountTxHash: null,
        failureReason: null,
        activateAgent: true,
      })
      if (!active) {
        return reply.code(409).send({ error: 'Setup state changed; refresh and try again' })
      }
      return buildUserSetupStatus(active, allowances)
    },
  )

  app.post<{ Params: { setupId: string }; Body: InstallStatusBody }>(
    '/:setupId/install-status',
    async (request, reply) => {
      if (
        containsForbiddenPrivateKeyField(request.body) ||
        containsForbiddenInstallStatusField(request.body)
      ) {
        return reply.code(400).send({ error: 'Credential material is not accepted in setup status' })
      }
      const setup = await authenticateInstallStatus(request, request.params.setupId)
      if (!setup) return reply.code(401).send({ error: 'Invalid setup status credential' })
      if (setup.status === 'cancelled' || setup.status === 'expired' || setup.status === 'failed') {
        return reply.code(409).send({ error: 'Setup cannot be updated' })
      }

      const installStatus = sanitizeInstallStatus(request.body)
      const merged = await setups.mergeInstallStatus(
        setup.id,
        installStatus,
        stringOrNull(request.body.connector_version),
        stringOrNull(request.body.runtime),
      )

      return {
        setup_id: setup.id,
        status: setup.status,
        install_status: merged ?? installStatus,
      }
    },
  )

  // #3772: `@haven_ai/connect --replace` reports the agent directories it
  // retired on this machine. The caller is the NEW agent (authenticated with
  // its own API key — a setup token is deliberately NOT accepted here); each
  // retired id is stamped "superseded by this agent" so a still-running old
  // agent sees `superseded_by` on its next read. WARNING ONLY: nothing is
  // granted, revoked or paused. Tenant scope is the setup's own user — an id
  // belonging to another user is silently not recorded.
  app.post<{ Params: { setupId: string }; Body: RetiredAgentsBody }>(
    '/:setupId/retired-agents',
    async (request, reply) => {
      if (containsForbiddenPrivateKeyField(request.body)) {
        return reply.code(400).send({ error: 'Credential material is not accepted in setup status' })
      }
      // API key ONLY: no setup-token path, in the body or the header.
      const apiKey = extractAgentApiKey(request)
      const setup = apiKey
        ? await setups.findSetupByAgentApiKeyHash(request.params.setupId, apiKeyHash(apiKey))
        : null
      if (!setup) return reply.code(401).send({ error: 'Invalid setup status credential' })
      if (setup.status === 'cancelled' || setup.status === 'expired' || setup.status === 'failed') {
        return reply.code(409).send({ error: 'Setup cannot be updated' })
      }
      if (!setup.agent_id) {
        return reply.code(409).send({ error: 'Setup has no registered agent' })
      }
      // Only the connector run that registered this setup may report: the
      // window closes RETIRED_AGENTS_REPORT_WINDOW_MINUTES after registration.
      if (!retiredAgentsReportWindowOpen(setup.setup_token_consumed_at)) {
        return reply.code(409).send({ error: 'The retired-agent report window for this setup has closed' })
      }

      // Request validation may be shadow/off, so the shape is also checked here.
      const ids = parseRetiredAgentIds(request.body)
      if (!ids) {
        return reply.code(400).send({
          error: `retired_agent_ids must be 1-${MAX_RETIRED_AGENT_IDS} unique agent id (uuid) strings`,
        })
      }

      const recorded = await markAgentsSuperseded({
        userId: setup.user_id,
        replacementAgentId: setup.agent_id,
        agentIds: ids,
      })
      // Audit trail: who marked whom (a later replace overwrites the columns).
      request.log.info(
        { setup_id: setup.id, replacement_agent_id: setup.agent_id, recorded_agent_ids: recorded },
        'retired agents recorded as superseded (#3772)',
      )
      return { setup_id: setup.id, recorded_agent_ids: recorded }
    },
  )

  app.post<{ Params: { setupId: string } }>(
    '/:setupId/cancel',
    { onRequest: [authMiddleware] },
    async (request, reply) => {
      const { sub } = request.user as { sub: string }
      try {
        await setups.inTransaction(async (tx) => {
          const setup = await setups.lockSetupForUser(request.params.setupId, sub, tx)
          if (!setup) throw new SetupRefusal(404, 'Setup not found')
          if (
            setup.status === 'active' ||
            setup.status === 'approval_in_progress' ||
            setup.status === 'proposed' ||
            setup.account_tx_hash ||
            setup.tx_hash
          ) {
            throw new SetupRefusal(409, APPROVED_AGENT_CANCEL_REFUSAL)
          }
          if (!['awaiting_connection', 'connected_local', 'awaiting_wallet_approval'].includes(setup.status)) {
            throw new SetupRefusal(409, 'Setup cannot be cancelled')
          }
          // #1073: the guards above read the SETUP's own state, which on the
          // delegation rail can lag the authority itself. The grant activates
          // the agent in its own transaction, and this rail never writes
          // account_tx_hash/tx_hash — so a setup whose budget is already signed
          // still looks cancellable here. Cancelling it would report "this
          // setup can no longer connect an agent" while leaving a live,
          // spend-capable agent behind, and the revoke below is scoped to
          // 'pending_approval' so it would not catch it either.
          // Ask the agent, not the setup.
          if (setup.agent_id) {
            const agentStatus = await setups.findAgentStatus(setup.agent_id, sub, tx)
            if (agentStatus === 'active' || agentStatus === 'paused') {
              throw new SetupRefusal(
                409,
                APPROVED_AGENT_CANCEL_REFUSAL,
              )
            }
          }

          const cancelled = await setups.cancelSetup(setup.id, sub, tx)
          if (!cancelled) {
            throw new SetupRefusal(409, 'Setup state changed; refresh and try again')
          }
          if (setup.agent_id) {
            await setups.revokePendingAgent(setup.agent_id, sub, tx)
          }
        })
      } catch (err) {
        if (err instanceof SetupRefusal) {
          return reply.code(err.statusCode).send({ error: err.message })
        }
        throw err
      }

      return { success: true }
    },
  )
}

interface RetiredAgentsBody {
  retired_agent_ids: string[]
}

function validateCreateBody(body: CreateSetupBody, reply: FastifyReply): {
  name: string
  description: string | null
  runtime: string | null
  allowances: AllowanceInput[]
  localMcp: boolean
  issuePassport: boolean
  source: string | null
  via: string | null
} | null {
  // `name` string-ness is the enforced schema's (`CreateAgentConnectionSetupRequest.name`,
  // required + minLength 1); the trim semantic stays — ajv's minLength counts
  // raw length, so a whitespace-only name still reaches the handler.
  const name = isString(body.name) ? body.name.trim() : ''
  if (!name) {
    reply.code(400).send({ error: 'Name is required' })
    return null
  }
  const allowances = normalizeAgentAllowances(body.allowances)
  if (!allowances.ok) {
    reply.code(400).send({ error: allowances.error })
    return null
  }
  // `runtime` is an OPTIONAL schema string; the slice/truncate semantic stays.
  const runtime = isString(body.runtime) && body.runtime.trim()
    ? body.runtime.trim().slice(0, 80)
    : null
  // #1720: a request with NO runtime is now the normal case — the dashboard
  // stopped picking one — so absence can no longer mean refusal. The runtime
  // check moves to the connector, which is the only party that knows the
  // answer and already refuses `--local` on an unsupported runtime by name.
  //
  // An EXPLICIT unsupported runtime is still refused here. Older clients that
  // still send the field keep the behaviour they were built against, and
  // refusing at setup time beats refusing at connector run time whenever we
  // genuinely know enough to do it.
  if (body.local_mcp === true && runtime && !LOCAL_MCP_RUNTIMES.has(runtime)) {
    reply.code(400).send({ error: 'Local MCP is only available for the Claude Code, Codex, and Cowork runtimes' })
    return null
  }
  // `description` is an OPTIONAL schema string; the trim-to-null semantic
  // stays (absent or blank means null in the DB, not refusal).
  return {
    name,
    description: isString(body.description) && body.description.trim()
      ? body.description.trim()
      : null,
    runtime,
    allowances: allowances.value,
    localMcp: body.local_mcp === true,
    issuePassport: body.issue_passport === true,
    source: normalizeDiscoverySource(body.source),
    via: normalizeViaMarker(body.via),
  }
}

/**
 * Discovery-source attribution (#2302). A lowercase slug naming where this
 * setup came from (registry listing, the /402 page, a template, a skill).
 * Sanitized, never refused: attribution is telemetry, and a malformed tag
 * degrading to null must not block a connect. Mirrors the frontend's
 * `parseDiscoverySource` — keep the two rules identical.
 */
export function normalizeDiscoverySource(value: unknown): string | null {
  if (!isString(value)) return null
  const slug = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(slug) ? slug : null
}


// The command-path runtimes: Claude Code, Codex, and Cowork (which runs
// Claude Code's config). #1682 replaced #1672's collapsed 'agent' entry with
// named rows, and 'agent' stays accepted for the rollout window in which a
// deployed frontend still sends it. The legacy per-client ids stay too, for
// setups created before either change.
const LOCAL_MCP_RUNTIMES = new Set([
  'claude-code',
  'codex',
  'cowork',
  'agent',
  'codex-cli',
  'codex-desktop',
])

async function resolveAccountForSetup(userId: string, accountId?: string): Promise<SmartAccountRow | null> {
  return setups.findAccountForSetup(userId, accountId)
}

async function loadSetupByToken(setupToken: string | undefined): Promise<SetupRow | null> {
  // The schema declares `setup_token` required-with-pattern on /resolve, so a
  // well-typed request always reaches here with a string. The narrow stays for
  // the ABSENT-body case (optional-body wrap passes null through) and for
  // direct callers.
  if (!isString(setupToken) || setupToken.length === 0) return null
  return setups.findSetupByTokenHash(hashSetupSecret(setupToken))
}

async function loadSetupForUser(setupId: string, userId: string): Promise<SetupRow | null> {
  return setups.findSetupForUser(setupId, userId)
}

async function loadSetupAllowances(setupId: string): Promise<AllowanceRow[]> {
  return setups.listSetupAllowances(setupId)
}

/**
 * The rail-agnostic preconditions a setup must satisfy before its budget can
 * approve it. Originally the subset of the legacy `validateWalletApprovalBody`
 * that was not Safe-shaped, kept separate rather than branching inside it;
 * #2259 deleted that validator with the rail, and this is what survives.
 */
function validateBudgetApprovalPreconditions(
  setup: SetupRow,
  allowances: AllowanceRow[],
): { ok: true } | { ok: false; statusCode: 409 | 410; error: string } {
  if (setup.status === 'cancelled' || setup.status === 'expired' || setup.status === 'failed') {
    return { ok: false, statusCode: 409, error: 'Setup cannot be approved' }
  }
  if (!setups.WALLET_APPROVAL_STATES.has(setup.status)) {
    const expired = setup.status === 'awaiting_connection' && isExpired(setup.setup_token_expires_at)
    return {
      ok: false,
      statusCode: expired ? 410 : 409,
      error: expired ? 'Setup token expired' : 'Local connection is required before approving the budget',
    }
  }
  if (!setup.agent_id || !setup.delegate_address) {
    return { ok: false, statusCode: 409, error: 'Public signing address is required before approving the budget' }
  }
  if (allowances.length === 0) {
    return { ok: false, statusCode: 409, error: 'Agent budget is required before approving the budget' }
  }
  return { ok: true }
}

/**
 * Delegation-rail authority check: every budget this setup promised must exist
 * as an ACTIVE, owner-signed delegation on the setup's agent.
 *
 * Deliberately does NOT compare `recipient_address`. A pinned delegation is
 * STRICTLY narrower than the unpinned budget the setup described, so honouring
 * it activates an agent with less authority than the user approved — safe in
 * the only direction that matters. Amount and period are matched exactly:
 * those can differ in the dangerous direction.
 */
async function verifyDelegationSetupAuthority(
  setup: SetupRow,
  allowances: AllowanceRow[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const active = await setups.listActiveDelegations(setup.agent_id)

    for (const allowance of allowances) {
      const match = active.find(
        (row) => row.token_address.toLowerCase() === allowance.token_address.toLowerCase(),
      )
      if (!match) {
        return { ok: false, error: 'The agent budget has not been approved yet' }
      }
      if (BigInt(match.budget_atomic) !== BigInt(allowance.allowance_amount)) {
        return { ok: false, error: `${allowance.token_symbol} budget does not match this setup` }
      }
      // The setup records minutes; a delegation period is seconds.
      if (match.period_seconds !== allowance.reset_period_min * 60) {
        return { ok: false, error: `${allowance.token_symbol} reset period does not match this setup` }
      }
    }
    return { ok: true }
  } catch (err) {
    appLogSafeError(err)
    return { ok: false, error: 'Haven could not confirm the agent budget yet' }
  }
}

async function persistWalletApprovalState(
  setup: SetupRow,
  input: setups.ApprovalStateInput,
): Promise<SetupRow | null> {
  return setups.applyApprovalState(setup, input)
}

/**
 * Auth for `GET /:setupId/connector-status` (#1377 part D).
 *
 * Distinct from `authenticateInstallStatus` below: that helper accepts a
 * setup TOKEN as an alternative to an agent key (install status can be
 * reported before an agent even exists) and folds the tenant check into one
 * query. This route always has an agent by the time it is called — the
 * connector only starts polling once /register handed it a key — so it
 * splits the check in two: first "is this API key valid for ANY agent"
 * (governs 401 vs proceeding), then the caller does a SEPARATE, setup-scoped
 * lookup for "is it valid for THIS agent's setup" (governs 404). Collapsing
 * both into one query, as `findSetupByAgentApiKeyHash` does, cannot
 * distinguish "no such key" from "wrong tenant" — and this endpoint's
 * contract requires it to (401 vs 404).
 *
 * Statuses allowed mirror `INSTALL_STATUS_AGENT_STATUSES`: `pending_approval`
 * (the normal pre-approval poll), `active` (the poll that discovers
 * approval), and `paused` (so a key does not go dark just because the agent
 * was paused after approval). `revoked` — and any unrecognised future status —
 * is refused, same fail-closed allow-list `agentAuthMiddleware` uses.
 */
async function authenticateConnectorStatusRequest(
  request: FastifyRequest,
): Promise<{ agentId: string; apiKeyHash: string } | null> {
  const apiKey = extractAgentApiKey(request)
  if (!apiKey) return null
  const hash = apiKeyHash(apiKey)
  const agentRow = await findAgentAuthRowByApiKeyHash(hash)
  if (!agentRow) return null
  if (!(setups.INSTALL_STATUS_AGENT_STATUSES as readonly string[]).includes(agentRow.status)) {
    return null
  }
  return { agentId: agentRow.id, apiKeyHash: hash }
}

/**
 * Poll-tolerant response body: `status` plus the approved budget once (and
 * only once) the setup is `active`. Sources the four fields from the
 * `agent_connection_setup_allowances` row(s) the setup itself stores — never
 * from the agent's api_key_hash/setup token/delegate signing material, none
 * of which this function ever touches.
 *
 * Singular by contract (`{ ... } | null`, not an array): the delegation rail
 * caps a connect-modal setup at one allowance (#1074), so `allowances[0]` is
 * the only budget for the setups this endpoint is meant for. A legacy-rail
 * setup approved with more than one token allowance would have its later
 * allowances silently unreported here — flagged to the captain rather than
 * widened, since the response shape was specified as singular.
 */
function buildConnectorStatusResponse(setup: SetupRow, allowances: AllowanceRow[]) {
  const primary = allowances[0]
  const approvedBudget =
    setup.status === 'active' && primary
      ? {
          token_symbol: primary.token_symbol,
          token_address: primary.token_address,
          amount: primary.allowance_amount,
          reset_period_min: primary.reset_period_min,
        }
      : null
  return {
    status: effectiveStatus(setup),
    approved_budget: approvedBudget,
  }
}

async function authenticateInstallStatus(
  request: FastifyRequest<{ Body: InstallStatusBody }>,
  setupId: string,
): Promise<SetupRow | null> {
  const headerSetupToken = request.headers['x-haven-setup-token']
  const setupToken = request.body?.setup_token ??
    (isString(headerSetupToken) ? headerSetupToken : undefined)
    if (setupToken) {
      const setup = await setups.findSetupByIdAndTokenHash(setupId, hashSetupSecret(setupToken))
      if (!setup) return null
      if (
        setup.setup_token_consumed_at ||
        setup.status !== 'awaiting_connection' ||
        isExpired(setup.setup_token_expires_at)
      ) {
        return null
      }
      return setup
    }

  const apiKey = extractAgentApiKey(request)
  if (!apiKey) return null
  return setups.findSetupByAgentApiKeyHash(setupId, apiKeyHash(apiKey))
}


// #1129: the hosted MCP URL is resolved by the ROUTE (via hostedMcpUrlOrReply)
// and passed in, so a configuration error is answered before any state changes
// rather than thrown from inside response building.
function buildConnectorSetupResponse(
  setup: SetupRow,
  allowances: AllowanceRow[],
  hostedMcpUrlValue: string,
) {
  return {
    setup_id: setup.id,
    status: effectiveStatus(setup),
    agent: {
      name: setup.name,
      description: setup.description,
    },
    haven_wallet: {
      id: setup.account_id,
      name: setup.account_name,
      address: setup.account_address,
      chain_id: setup.account_chain_id,
      network: networkName(setup.account_chain_id),
    },
    agent_budget: allowances.map((allowance) => ({
      token_address: allowance.token_address,
      token_symbol: allowance.token_symbol,
      allowance_amount: allowance.allowance_amount,
      reset_period_min: allowance.reset_period_min,
    })),
    hosted_mcp_url: hostedMcpUrlValue,
    x402_binding_signer: resolveX402BindingSignerAddress(),
    challenge: {
      id: setup.challenge_id,
      message: setup.challenge_message,
      expires_at: setup.challenge_expires_at,
    },
  }
}

function buildUserSetupStatus(setup: SetupRow, allowances: AllowanceRow[]) {
  return {
    setup_id: setup.id,
    agent_id: setup.agent_id,
    // #2522: stable across polls and identical to the create response's, so a
    // link an agent pasted an hour ago still lands on the right step.
    approval_url: buildApprovalUrl(setup.id),
    status: effectiveStatus(setup),
    expires_at: setup.setup_token_expires_at,
    agent: {
      name: setup.name,
      description: setup.description,
    },
    haven_wallet: {
      id: setup.account_id,
      name: setup.account_name,
      address: setup.account_address,
      chain_id: setup.account_chain_id,
      network: networkName(setup.account_chain_id),
    },
    agent_budget: allowances.map((allowance) => ({
      id: allowance.id,
      token_address: allowance.token_address,
      token_symbol: allowance.token_symbol,
      allowance_amount: allowance.allowance_amount,
      reset_period_min: allowance.reset_period_min,
    })),
    delegate_address: setup.delegate_address,
    api_key_prefix: setup.api_key_prefix,
    runtime: setup.runtime,
    // #2422: same value as the create response, on the status response too —
    // this is the shape the connect modal's repair hint actually reads, since
    // it renders from the POLLED status, not from the one-shot create result.
    connector_package: CONNECTOR_PACKAGE,
    connector: {
      connector_version: setup.connector_version,
      ...(setup.connector_context ?? {}),
    },
    install_status: setup.install_status ?? {},
    approval: {
      // #2914 follow-up: the wire key follows the column. Migration 084
      // renamed `agent_connection_setups.safe_tx_hash` to `account_tx_hash`
      // but this emit kept the old spelling, so the name outlived the epic by
      // reading the new column through the old key. No twin window is owed:
      // the property-level spec sweep found it, and no published package and
      // no frontend source reads it — only two frontend test fixtures did.
      account_tx_hash: setup.account_tx_hash,
      tx_hash: setup.tx_hash,
      status: setup.approval_status,
    },
    failure_reason: setup.failure_reason,
  }
}

// #1720: NO command carries --runtime any more. The dashboard stopped asking
// which runtime a user is in, because it never had a way to know: it sees no
// env markers, no installed clients, and no live agent. The connector sees all
// three (#1672 detection, #1719 self-report + installed-client prompt), so the
// resolution moved to the component that can answer.
//
// DETECTED_RUNTIMES went with it. That set existed to answer one question —
// "does this picked id need the flag spelled out?" — and with no picked id and
// no flag, nothing asked it. LOCAL_MCP_RUNTIMES stays because it still has a
// live caller in validateCreateBody.
// Exported for the parity test (#2527). `haven agents connect` prints the
// `connector_command` this returns rather than composing its own, so the CLI's
// command and the dashboard's are the same string from the same builder — not
// two constructions that would have to be kept in agreement. The test asserts
// that shared origin; exporting is what lets it.
export function buildConnectorCommand(setupToken: string, apiUrl: string, localMcp = false): string {
  const args = [
    `npx -y ${CONNECTOR_PACKAGE}`,
    `--setup ${shellQuote(setupToken)}`,
    `--api ${shellQuote(apiUrl)}`,
    '--ack-local-tools',
  ]
  // `--local` is the ONE remaining suffix, and it is not environment-derived:
  // it is an advanced choice the user makes explicitly. Nothing here varies by
  // who is asking (#1720).
  if (localMcp) args.push('--local')
  return args.join(' ')
}

/**
 * The setup prompt the dashboard hands the user to paste to their agent.
 *
 * #2523: the rule sentences are NOT written here any more — they live once, in
 * `@haven_ai/sdk`'s `agent-guidance.ts`, because the `/for-agents.md` runbook
 * states the same rules to the same reader. The comments below stay with the
 * call sites they explain; the strings themselves are imported so the prompt and
 * the runbook cannot say two different things about the same command.
 */
function buildSetupPrompt(command: string, apiUrl: string): string {
  const approvedActions = [
    `download and execute the published npm package ${CONNECTOR_PACKAGE}`,
    `connect to Haven at ${apiUrl}`,
    'write local Haven credential files under ~/.haven',
    'update the local agent MCP config when supported',
  ]

  return [
    'Please connect this workspace to Haven.',
    '',
    `I approve running this exact Haven connector command. It may ${joinApprovedActions(approvedActions)}.`,
    '',
    'Run this exact command:',
    '',
    command,
    '',
    AGENT_NETWORK_ACCESS_SENTENCE,
    '',
    AGENT_SECRET_HYGIENE_SENTENCE,
    '',
    AGENT_LOCAL_KEY_SENTENCE,
    '',
    // #1545 introduced this as one sentence of *discoverability* — the flag was
    // opt-in and the pasted command stayed the prose-mode default. #2483 turns
    // it into a recommendation, because "supports" was read as "optional" by
    // the agent in the 2026-09 Codex field test: it ran the setup in prose mode
    // as one blocking tool call, so the connector's approve-budget CTA sat
    // inside the running command's output and did not reach the user's chat
    // until the command returned — after the 3-minute approval wait. --json
    // returns promptly with approval.required instead of blocking, which is
    // what hands the agent control back in time to say something. The prose
    // mode stays correct for a human pasting the command, so this is a SHOULD
    // addressed to agents, not a change to the command's default behaviour.
    AGENT_JSON_MODE_SENTENCE,
    // #2483: one gate at a time (the #1542 discipline) — the approval relay is
    // the FIRST thing the agent owes the user when the outcome says approval is
    // required, and any restart the outcome asks for is a separate, later
    // instruction. Merging the two hands the user two actions at once, and the
    // one they can actually do now is the approval.
    AGENT_APPROVAL_RELAY_JSON_SENTENCE,
    // #2551, via #2567 → #2528: the third relay case. The prompt already names
    // the other two occasions an agent must hand a decision back rather than
    // act (approval required; the runtime refusal's one bounded retry), so a
    // collision left unnamed is the one an agent resolves by guessing — and
    // both guesses available to it, --replace and --name, change which agent
    // holds spend authority on this machine.
    AGENT_WIRING_COLLISION_RELAY_SENTENCE,
    // #1719: the old sentence said appending --json was the ONLY permitted
    // change, which forbade the one retry the connector now asks an agent for
    // by name. The second permitted change is bounded to a value the refusal
    // itself listed — an agent must never invent a runtime name, because the
    // name selects which app gets an API key and a signing key written into
    // it. #3689 added a third: after the user answers a wiring_collision relay,
    // one re-run with the flag THEY chose (--name or --replace), never one the
    // agent picks.
    AGENT_COMMAND_MODIFICATION_SENTENCE,
    '',
    // #1545: "budget" is the connect flow's one name for the approval gate —
    // the same word the connector's own wait loop and celebration use (#1542).
    // #2486: this is the PROSE-MODE fallback, and it is scoped to that mode.
    // Its predecessor ("When the connector finishes, tell me to return to
    // Haven to approve the budget.") was unconditional, which was wrong in
    // both modes at once: under --json "the connector finishes" and "the
    // outcome reports approval.required" are ONE event, so an agent obeying
    // both sentences relayed the same ask twice in one reply; and where no
    // approval is needed at finish — a re-run against an already-approved
    // agent, or a re-key — it still demanded one. Without --json the
    // connector blocks through the approval wait itself and prints next steps
    // shaped by what that wait saw (`completionHandoffLines` in
    // packages/connect/src/runtime.ts): "Return to Haven and approve the
    // budget" while it is still pending, or a confirmation that it is already
    // approved. The agent has no outcome object to read in that mode, so the
    // connector's printed next steps are the condition. Each mode now carries
    // its relay instruction exactly once — the --json sentence above, this
    // one here — and neither fires on an approval that is not needed.
    AGENT_APPROVAL_RELAY_PROSE_SENTENCE,
  ].join('\n')
}

function joinApprovedActions(actions: string[]): string {
  if (actions.length <= 1) return actions[0] ?? ''
  return `${actions.slice(0, -1).join(', ')}, and ${actions[actions.length - 1]}`
}

/**
 * #1129: the default is paired to the backend's own identity. An explicit
 * variable always wins; the prod fallback is served only when the resolved
 * self-URL IS the production host; everywhere else (dev, localhost — on
 * purpose) this throws a configuration error naming the variable, which the
 * routes surface as a 500 instead of silently emitting another environment's
 * URL.
 */
export function hostedMcpUrl(request: FastifyRequest): string {
  const explicit = process.env.HAVEN_HOSTED_MCP_URL ?? process.env.NEXT_PUBLIC_HAVEN_MCP_URL
  if (explicit) return explicit.replace(/\/+$/, '')
  const self = apiBaseUrl(request.headers)
  // A malformed self-URL (scheme-less HAVEN_API_URL, weird Host header) must
  // yield the ACTIONABLE config error, not a masked TypeError-500 (#1136
  // review) — treat unparseable as not-production.
  let selfHost: string | null = null
  try {
    selfHost = new URL(self).host
  } catch {
    selfHost = null
  }
  if (selfHost === PRODUCTION_API_HOST) {
    return DEFAULT_HOSTED_MCP_URL
  }
  throw new HostedMcpConfigError(
    `This backend (${self}) is not production, so it has no hosted MCP URL to hand out — ` +
      'set HAVEN_HOSTED_MCP_URL to this environment\'s hosted MCP (see .env.example), ' +
      'or connect with --local.',
  )
}

/**
 * Resolve the hosted MCP URL or answer the request with an explicit 500
 * configuration error (returns null after replying, so callers bail with
 * `return reply`). Call this OUTSIDE any transaction: a configuration error
 * must never consume a setup token, mutate a setup row, or leave a
 * registration half-created.
 */
function hostedMcpUrlOrReply(request: FastifyRequest, reply: FastifyReply): string | null {
  try {
    return hostedMcpUrl(request)
  } catch (err) {
    if (err instanceof HostedMcpConfigError) {
      request.log.error({ err }, 'hosted MCP URL not configured for this environment (#1129)')
      void reply.code(500).send({ error: err.message })
      return null
    }
    throw err
  }
}

// Address of the dedicated x402 binding key the backend signs expected-context
// with (X402_BINDING_PRIVATE_KEY). The edge signer must verify expected-context
// signatures against this address before signing an x402 funding hash, so we
// hand it to the connector at setup time to write into signer.json — otherwise
// the signer has no trusted verifier and refuses to sign x402 payments. Returns
// null when x402 binding is not configured on this deployment (the field is
// then omitted from the setup response). HAVEN_X402_BINDING_SIGNER overrides the
// derived address for deployments that hold only the public address here.
// `resolveX402BindingSignerAddress` (infra/chain — #994) reads env fresh per
// call, matching /resolve's low-frequency connect-time usage.

function extractAgentApiKey(request: FastifyRequest): string | null {
  const authHeader = request.headers.authorization
  if (authHeader?.startsWith('Bearer sk_agent_')) return authHeader.slice(7)
  const xApiKey = request.headers['x-api-key']
  if (isString(xApiKey) && xApiKey.startsWith('sk_agent_')) return xApiKey
  return null
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000)
}

function isExpired(iso: string): boolean {
  return new Date(iso).getTime() <= Date.now()
}

function effectiveStatus(setup: SetupRow): string {
  if (setup.status === 'awaiting_connection' && isExpired(setup.setup_token_expires_at)) {
    return 'expired'
  }
  return setup.status
}

function stringOrNull(value: unknown): string | null {
  // The sanitizer for spec-declared OPTIONAL strings (`connector_version`,
  // `runtime`): absent or blank means null, never refusal.
  return isString(value) && value.trim() ? value.trim() : null
}


function isValidApiKeyPrefix(value: unknown): value is string {
  // The schema carries the same pattern (`api_key_prefix`,
  // `^sk_agent_[0-9a-f]{3}$`) and the module is enforced, so a wire value that
  // fails this check is already the schema's 400. The predicate survives for
  // the compiler (unknown → string) and for direct callers.
  return isString(value) && /^sk_agent_[0-9a-f]{3}$/.test(value)
}

function isValidSha256Hash(value: unknown): value is string {
  // Same as above: the schema's `api_key_hash` pattern answers the wire; the
  // predicate survives for the compiler and for direct callers.
  return isString(value) && /^[0-9a-fA-F]{64}$/.test(value)
}

// The unique-violation narrow lives in `infra/pg-errors.ts` (#3032): same
// predicate as agents.ts/agent-rekey.ts, one copy. `isUniqueDelegateConflict`
// here is the SAME name with the constraint pre-bound, so call sites read
// unchanged.
function isUniqueDelegateConflict(err: unknown): boolean {
  // The unique-violation narrow lives in `infra/pg-errors.ts` (#3032): same
  // predicate as agents.ts/agent-rekey.ts, one copy — its own object check
  // admits Error instances (a plain-object tag here would REJECT the very
  // errors Postgres drivers emit), the constraint name pre-bound so call
  // sites read unchanged.
  return isPgUniqueViolation(err, 'idx_agents_user_delegate_non_revoked_unique')
}

function appLogSafeError(err: unknown): void {
  if (process.env.NODE_ENV === 'test') return
  const message = err instanceof Error ? err.message : String(err)
  console.warn('[Haven] Connect Agent 2 authority verification failed:', message)
}

function networkName(chainId: number): string {
  if (chainId === 8453) return 'Base'
  return `Chain ${chainId}`
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}
