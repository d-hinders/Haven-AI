import { FastifyRequest, FastifyReply, FastifyInstance } from 'fastify'
import { createHash } from 'crypto'
import {
  AGENT_BY_API_KEY_SQL,
  LAST_SEEN_THROTTLE_SECONDS,
  findAgentAuthRowByApiKeyHash,
  touchAgentLastSeenRow,
  type Executor,
} from '../infra/repositories/agents.js'

// Re-exported for existing consumers (db-schema-smoke, tests): the query and
// its throttle constant moved into the agents repository (#999) so this
// middleware no longer reaches the pool directly.
export { AGENT_BY_API_KEY_SQL, LAST_SEEN_THROTTLE_SECONDS }

// ── Types ─────────────────────────────────────────────────────────

export interface AgentContext {
  id: string
  user_id: string
  name: string
  delegate_address: string
  account_address: string
  chain_id: number
  status: string
  /** Present for API-key lookups; older in-process fixtures may omit it. */
  archived_at?: string | null
  /** The account's execution rail (#821): 'delegation' routes to the new rail. */
  execution_rail?: string | null
  account_type?: string | null
  /**
   * The agent's recorded MCP pair name (migration 067) — a display aid, never
   * identity (#3799): it only ever personalises a `client_update` hint's
   * `--name <slug>` suffix. Absent in older in-process fixtures.
   */
  mcp_server_name?: string | null
  /** False when the agent's account row was removed; recovery must fail closed. */
  has_bound_account?: boolean
}

// Extend Fastify request
declare module 'fastify' {
  interface FastifyRequest {
    agent?: AgentContext
  }
}

/** Minimal queryable surface — matches `db.ts` and a fake for tests. */
export interface QueryableLike {
  query: (text: string, values?: unknown[]) => Promise<unknown>
}

/**
 * Record that an agent just talked to Haven. Best-effort and throttled: the
 * write only happens if the agent hasn't been seen in the last
 * `LAST_SEEN_THROTTLE_SECONDS` (enforced in the repository's SQL), and any
 * failure is swallowed — liveness tracking must never break or slow an
 * authenticated request.
 *
 * Exported for testing; called fire-and-forget from the middleware. The SQL
 * lives in `infra/repositories/agents.ts` (#999); omitting `db` uses the pool.
 */
export async function touchAgentLastSeen(agentId: string, db?: QueryableLike): Promise<void> {
  try {
    if (db === undefined) await touchAgentLastSeenRow(agentId)
    else await touchAgentLastSeenRow(agentId, db as unknown as Executor)
  } catch {
    // Best-effort: the response has its own path; never surface this.
  }
}

/**
 * Register an `onResponse` hook that records agent liveness after each
 * request. It runs *after* the route handler so it never interleaves with the
 * handler's own queries, and it only fires when `agentAuthMiddleware` set
 * `request.agent`. Mirrors the agent-tool-audit hook's lifecycle.
 */
export function registerAgentLastSeenHook(app: FastifyInstance, db?: QueryableLike): void {
  app.addHook('onResponse', async (request) => {
    const agent = request.agent
    if (!agent) return
    await touchAgentLastSeen(agent.id, db)
  })
}

/**
 * The sweep recovery routes, as `METHOD pattern` of the route that MATCHED
 * (mount prefix included). Recovery is the one agent-key operation that
 * remains valid after pause/revoke/archive, so this set is the whole of that
 * exemption.
 */
export const SWEEP_RECOVERY_ROUTES: ReadonlySet<string> = new Set([
  'POST /machine-payments/sweep/prepare',
  'POST /machine-payments/sweep/submit',
])

/**
 * Decided from the route the router matched — `request.routeOptions.url` is
 * the registered pattern — and the method, never from the request-target
 * string: `request.url` is what the client sent, which is not always the path
 * the router matched on, and only the matched route says which handler runs.
 *
 * The middleware runs as an `onRequest` hook of the route modules, i.e. after
 * routing, so the matched route is known here. A request that matched no
 * route has no pattern and is never recovery.
 */
function isSweepRecoveryRequest(request: FastifyRequest): boolean {
  const pattern = request.routeOptions.url
  if (pattern === undefined) return false
  return SWEEP_RECOVERY_ROUTES.has(`${request.method} ${pattern}`)
}

// ── Middleware ─────────────────────────────────────────────────────

/**
 * Authenticate requests using agent API keys (sk_agent_xxx).
 *
 * Accepts the key from:
 *   - Authorization: Bearer sk_agent_xxx
 *   - X-API-Key: sk_agent_xxx
 *
 * On success, decorates request.agent with the agent context
 * (including the owning user's account_address via JOIN).
 */
/**
 * Agent-credential refusal bodies (#2530).
 *
 * `error` strings are unchanged and asserted verbatim by existing tests; the
 * `hint` is additive and names which credential this door wants.
 *
 * TWO bodies, not five, and the split is the existing information boundary
 * rather than a new one. "Missing" and "invalid" are already distinguishable
 * to any caller — one presented no key at all — so a hint may differ there.
 * But `Invalid or revoked API key` is deliberately identical across an
 * archived agent, a revoked agent, a key that matches nothing, and an
 * unrecognised status: which of those it was is not something an
 * unauthenticated caller is told. The hint is shared by reference so it cannot
 * drift apart into four subtly different sentences that put that distinction
 * back.
 */
const AGENT_KEY_DOCS = 'Present it as `Authorization: Bearer sk_agent_…` or `X-API-Key`. Run `npx @haven_ai/connect@latest` to provision one; see /openapi.json.'

export const AGENT_MISSING_KEY_BODY = {
  error: 'Missing or invalid API key',
  hint: `This route needs an agent API key, not an owner session. ${AGENT_KEY_DOCS}`,
} as const

export const AGENT_INVALID_KEY_BODY = {
  error: 'Invalid or revoked API key',
  hint: `This agent API key is not usable. ${AGENT_KEY_DOCS}`,
} as const

export async function agentAuthMiddleware(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  // Extract API key from header
  let apiKey: string | null = null

  const authHeader = request.headers.authorization
  if (authHeader?.startsWith('Bearer sk_agent_')) {
    apiKey = authHeader.slice(7) // strip "Bearer "
  }

  if (!apiKey) {
    const xApiKey = request.headers['x-api-key']
    if (typeof xApiKey === 'string' && xApiKey.startsWith('sk_agent_')) {
      apiKey = xApiKey
    }
  }

  if (!apiKey) {
    return reply.code(401).send(AGENT_MISSING_KEY_BODY)
  }

  // Look up agent + its linked Safe address (multi-Safe via smart_accounts)
  const row = await findAgentAuthRowByApiKeyHash(
    createHash('sha256').update(apiKey).digest('hex'),
  )

  if (row === null) {
    return reply.code(401).send(AGENT_INVALID_KEY_BODY)
  }

  const sweepRecoveryRequest = isSweepRecoveryRequest(request)

  // #1130: pending_approval is the NORMAL starting state for every connect-
  // modal agent (the key is issued at /register; activation happens at the
  // first budget grant) — a valid key must not read as "invalid or revoked".
  // Named branch BEFORE the allow-list rejection, mirroring `paused` below;
  // it never authenticates the request.
  if (row.status === 'pending_approval' && !sweepRecoveryRequest) {
    return reply.code(403).send({
      error: 'agent_pending_approval',
      detail:
        'This agent is waiting for its first budget approval. Open Haven and complete the ' +
        'budget grant for this agent — its API key starts working the moment the budget is active.',
    })
  }

  // Archived records stay readable in the dashboard, and the exact sweep
  // recovery routes remain available while the original Safe binding exists.
  // No normal API operation passes this branch: archiving cannot silently
  // restore spending authority, but removal can honestly promise that a
  // stranded balance remains recoverable later.
  if (row.archived_at && !sweepRecoveryRequest) {
    return reply.code(401).send(AGENT_INVALID_KEY_BODY)
  }

  // Positive allow-list: active and paused agents are recognised for normal
  // agent requests; revoked agents are recognised only by the exact sweep
  // recovery routes above. Everything else (including future status strings)
  // is rejected, so an unknown status cannot silently authenticate as active.
  if (row.status === 'revoked' && !sweepRecoveryRequest) {
    return reply.code(401).send(AGENT_INVALID_KEY_BODY)
  }
  if (
    row.status !== 'active' &&
    row.status !== 'paused' &&
    row.status !== 'pending_approval' &&
    row.status !== 'revoked'
  ) {
    return reply.code(401).send(AGENT_INVALID_KEY_BODY)
  }

  if (row.status === 'paused' && !sweepRecoveryRequest) {
    return reply.code(403).send({
      error: 'agent_paused',
      detail:
        'New API-initiated transactions are blocked until you resume this agent. On-chain delegate access and allowances are still in place.',
    })
  }

  if (!row.delegate_address) {
    return reply.code(403).send({ error: 'Agent has no delegate address configured' })
  }

  // `account_address` intentionally falls back to the user's legacy mirror for
  // older agent endpoints. That fallback is unsafe for recovery after an
  // account unlink: the mirror may now point at a different wallet. Keep the
  // agent authenticated only when its original Safe binding still exists;
  // callers can reconnect or rebind through the supported account flow.
  if (row.has_bound_account === false) {
    return reply.code(403).send({ error: 'Agent is no longer linked to a Haven wallet' })
  }

  if (!row.account_address) {
    return reply.code(403).send({ error: 'No Safe deployed for this account' })
  }

  request.agent = {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    delegate_address: row.delegate_address,
    account_address: row.account_address,
    chain_id: row.chain_id,
    status: row.status,
    archived_at: row.archived_at ?? null,
    execution_rail: row.execution_rail ?? null,
    account_type: row.account_type ?? null,
    mcp_server_name: row.mcp_server_name ?? null,
    // Characterization fakes from before this field existed omit it; the
    // real query always returns a boolean. Treat an omitted value as bound so
    // those fakes keep exercising the legacy auth branches.
    has_bound_account: row.has_bound_account ?? true,
  }
}
