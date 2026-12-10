/**
 * Environment configuration with validation.
 * Import this module early — it throws on missing required vars.
 * Dotenv is loaded here so env vars are available before validation.
 */
import dotenv from 'dotenv'
import { parseBooleanFlag } from './config/boolean-flag.js'
import { parseDiscoveryMaxItems, parseDiscoverySources } from './config/discovery-sources.js'
import { parseOpsConfig, parseOpsDatabaseUrl } from './config/ops.js'
import path from 'path'

const envPaths = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(import.meta.dirname ?? '.', '../../..', '.env'),
]
for (const p of envPaths) {
  const result = dotenv.config({ path: p })
  if (!result.error) break
}

function requireEnv(key: string): string {
  const value = process.env[key]
  if (!value) {
    throw new Error(
      `Missing required environment variable: ${key}. ` +
      `Check your .env file or environment configuration.`,
    )
  }
  return value
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key] || fallback
}

/**
 * Parse TRUST_PROXY_HOPS defensively (#1670, boot-unset warning added #2630).
 * The failure mode this guards is SILENT disarming: the auth rate-limit tier
 * deliberately returns no limit at 0 hops, so a value that fails to parse —
 * pasted with quotes, a stray word, "true" — would leave the front door
 * unthrottled while the operator believes it is protected, and nothing would
 * say so. Quotes and whitespace are stripped (dashboard paste artefacts);
 * anything else non-numeric warns LOUDLY at boot and disarms, because
 * guessing a hop count is worse than refusing one — `true` in particular is
 * the spoofable Fastify mode this setting exists to avoid, and must never be
 * coerced into a count.
 *
 * ## The unset case also warns now (#2630)
 *
 * #2630 found `TRUST_PROXY_HOPS` unset on the production backend: every other
 * required piece of payment infrastructure is fail-closed
 * (`DELEGATION_RAIL_BUNDLER_URL` throws at startup when unset), but this
 * variable was fail-open AND silent — production had booted without it for an
 * unknown length of time with nothing anywhere saying so. The owner decision
 * (folded into #2630 rather than filed separately) is: stay fail-open, but
 * stop being silent — the same `warnPublicRpc` shape #2615 established for an
 * unset RPC endpoint, applied here. It branched on the RAW value, not the
 * resolved one, following the #2615 convention that a variable which is SET is
 * a deliberate configuration: unset/empty and garbage warn, each with its own
 * message, and a deliberately-set value stays quiet.
 *
 * ## The explicit 0 warns too now (#2667)
 *
 * That convention is right for `RPC_URL_BASE`, where a set value can name a
 * real choice (a public endpoint someone picked on purpose). It is a weaker
 * fit here, and #2667 says why: `0` is not a configuration of the rate-limit
 * tier, it is the ABSENCE of one — the tier returns no limit at all at 0 hops
 * (`middleware/rate-limit.ts`), so the only thing an operator can select with
 * `TRUST_PROXY_HOPS=0` is "no front-door throttling, and no signal saying so".
 * There is no deployment where that is the intended posture: behind Railway
 * there is at least one edge hop, and in front of no proxy the variable is
 * moot. So a fat-fingered `0` for `1`, or a `0` left behind while debugging,
 * reproduced the exact state #2630's warning exists to flag — through a
 * spelling that warning was blind to.
 *
 * It gets its OWN message, not the unset one: "not set" and "you set 0" are
 * different operator situations with different remedies (the first may be
 * nobody's intent at all; the second is a decision that needs reconsidering),
 * and collapsing them would let a `0` paste masquerade as a missing variable
 * in the logs. Three disarmed spellings, three distinct messages — pinned by
 * the pairwise-distinctness mutation proof in
 * `__tests__/config-trust-proxy.test.ts`.
 *
 * Boot behaviour is UNCHANGED: every path below still returns 0 and nothing
 * throws. Refusing to boot on `0` in production was the stronger option on
 * #2667 and is deliberately NOT taken here, for the same reason #2615 item 3
 * answered its own fail-open/fail-closed question as fail-open: an operator
 * decision, not a warning PR.
 */
export function parseTrustProxyHops(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    // eslint-disable-next-line no-console
    console.warn(
      'TRUST_PROXY_HOPS is not set — treating it as 0: the proxy stays UNTRUSTED and the ' +
      'per-IP auth rate limits (signup, login, device_start, device_lookup, device_token, ops_auth) stay ' +
      'DISARMED. Set TRUST_PROXY_HOPS to the number of trusted proxy hops in front of this ' +
      'process (Railway terminates in exactly one edge proxy, so that is usually 1) to arm them.',
    )
    return 0
  }
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, '').trim()
  const hops = Number(cleaned)
  if (!Number.isFinite(hops) || !Number.isInteger(hops) || hops < 0) {
    // eslint-disable-next-line no-console
    console.warn(
      `TRUST_PROXY_HOPS is set to ${JSON.stringify(raw)}, which is not a non-negative integer — ` +
      'treating it as 0: the proxy stays UNTRUSTED and the per-IP auth rate limits stay DISARMED. ' +
      'Set a plain hop count (e.g. 1), never "true".',
    )
    return 0
  }
  if (hops === 0) {
    // eslint-disable-next-line no-console
    console.warn(
      `TRUST_PROXY_HOPS is explicitly set to ${JSON.stringify(raw)}, which resolves to 0 — the proxy ` +
      'stays UNTRUSTED and the per-IP auth rate limits (signup, login, device_start, device_lookup, ' +
      'device_token, ops_auth) stay DISARMED, exactly as if the variable were unset. There is no deployment ' +
      'where 0 is the intended posture (#2667): set the real hop count (Railway terminates in exactly ' +
      'one edge proxy, so that is usually 1) to arm them, or remove the variable if no proxy fronts ' +
      'this process.',
    )
    return 0
  }
  return hops
}

/**
 * Boot warning for a public RPC default (#2511 for Base Sepolia, generalised
 * per-chain by #2615).
 *
 * When the variable is unset — or empty; Railway can store an empty string,
 * and "the operator cleared it" must land on the same signal as "never
 * configured" — this process writes on-chain legs through a SHARED public
 * endpoint, so a provider-side outage there surfaces as Haven failures even
 * though no Haven code changed. Logging ONCE at boot makes the default
 * distinguishable from a configured value in the logs, the same way
 * `parseTrustProxyHops` refuses to disarm silently.
 *
 * Branches on the RAW value, not the resolved one: a variable that is SET is a
 * deliberate configuration even when it names the same public endpoint, and
 * must stay silent. This function also owns the resolution, replacing the
 * plain `optionalEnv` call, so each default literal exists in exactly one
 * place.
 *
 * ## Why this is one function and not two (#2615)
 *
 * #2511 shipped this shape for Base Sepolia alone. Base MAINNET — the chain
 * that moves real user funds — kept a bare `optionalEnv` and fell through to
 * the public node with no signal of any kind, which is how production ran on
 * it unnoticed. The obvious fix is a second near-identical function; this repo
 * has paid for that kind of second copy repeatedly, so the parameterised form
 * is the fix instead. `consequence` is the only per-chain prose, because it is
 * the only part that genuinely differs: on testnet a public-node outage costs
 * a red QA run, on mainnet it costs a paying user their payment.
 *
 * ## It TRIMS, and `optionalEnv` did not (#2615, found by review)
 *
 * This is a real behaviour change on the mainnet path, so it is written down
 * rather than left to be rediscovered. `optionalEnv` is `process.env[k] ||
 * fallback` — no trimming, ever. Two inputs therefore resolve differently than
 * they did before `rpcUrlBase` moved onto this function:
 *
 * - `"   "` (whitespace only) used to resolve to that literal whitespace
 *   string; it now counts as UNSET — public endpoint, with the warning.
 * - `"  https://provider.example/rpc  "` used to keep its padding; it is now
 *   trimmed, and stays silent because the raw value is set.
 *
 * Both are kept deliberately. A padded URL is a dashboard paste artefact and
 * trimming it makes a correctly-intended configuration work instead of
 * constructing a provider from a string with spaces in it. Whitespace-only is
 * the same case `parseConnectorChannel` below already decides the same way:
 * "the operator cleared it" must land on the same signal as "never
 * configured", not on a third state. Sepolia has behaved this way since #2511;
 * this makes mainnet agree with it rather than with `optionalEnv`.
 *
 * The edge cases are pinned by tests, so the change stays deliberate.
 *
 * What it deliberately does NOT do is refuse to boot. Whether a missing
 * mainnet RPC should be fail-closed the way `DELEGATION_RAIL_BUNDLER_URL` is
 * (`rails/delegation-rail.ts`) is an OWNER decision — answered on #2615 item 3
 * on 2026-09-07 as FAIL-OPEN, and taking it silently inside a warning change
 * is exactly what that item forbade.
 */
export function warnPublicRpc(input: {
  envVar: string
  publicUrl: string
  raw: string | undefined
  consequence: string
}): string {
  const resolved = input.raw?.trim() || input.publicUrl
  if (input.raw?.trim()) return resolved
  // eslint-disable-next-line no-console
  console.warn(
    `${input.envVar} is not set — using the PUBLIC endpoint ${input.publicUrl}. ` +
    `${input.consequence} Set ${input.envVar} to a dedicated provider endpoint to ` +
    'decouple this deployment from those outages.',
  )
  return resolved
}

/**
 * The shared public Base nodes, one literal each (#2511/#2615). They are the
 * default when the dedicated variable is unset, and the last leg of the
 * failover transport when it is set (#3255, `infra/chain/rpc-transport.ts`).
 */
export const PUBLIC_RPC_BASE = 'https://mainnet.base.org'
export const PUBLIC_RPC_BASE_SEPOLIA = 'https://sepolia.base.org'

/**
 * #3255: an optional SECOND dedicated endpoint per chain (a second provider
 * account), tried after `RPC_URL_BASE*` fails and before the public node.
 * Unset, blank or whitespace-only is "no secondary", with no warning: the
 * public node still stands behind the primary. Trimmed for the same
 * dashboard-paste reason `warnPublicRpc` trims.
 */
export function parseRpcFallbackUrl(raw: string | undefined): string {
  return raw?.trim() ?? ''
}

/**
 * #4012: ETH_GETLOGS_MAX_BLOCK_RANGE — the widest `eth_getLogs` block range the
 * RPC provider serves (Alchemy's free plan: 10). The settlement sweepers never
 * ask for more. Unset, blank, zero, negative or non-integer is "no cap": the
 * sweepers keep their own default span and still learn a provider's limit from
 * its refusal (`infra/chain/log-range-limit.ts`), so this only saves the one
 * refused call that learning costs.
 */
export function parseGetLogsMaxBlockRange(raw: string | undefined | null): number | null {
  const n = Number(raw?.trim())
  if (!raw?.trim() || !Number.isInteger(n) || n <= 0) return null
  return n
}

/** #2511, kept as a named call site so the Sepolia consequence has one home. */
export function warnPublicBaseSepoliaRpc(raw: string | undefined): string {
  return warnPublicRpc({
    envVar: 'RPC_URL_BASE_SEPOLIA',
    publicUrl: PUBLIC_RPC_BASE_SEPOLIA,
    raw,
    consequence:
      'When that shared endpoint has an outage, qa-dev fails on it (502 bodies carrying ' +
      '`URL: https://sepolia.base.org`) instead of on a Haven defect.',
  })
}

/**
 * #2615: the same signal for Base MAINNET, where the consequence is not a red
 * CI job. Production has no money-flow harness pointed at it, so a degraded
 * public node surfaces first as a user complaint — a 502 to a paying agent, a
 * counterfactual deploy failing in `ensureHybridDeployed`, or a budget read
 * falling back to the optimistic full budget on real money.
 */
export function warnPublicBaseMainnetRpc(raw: string | undefined): string {
  return warnPublicRpc({
    envVar: 'RPC_URL_BASE',
    publicUrl: PUBLIC_RPC_BASE,
    raw,
    consequence:
      'This is the node every Base MAINNET settlement, account deploy and caveat-enforcer read ' +
      'goes through, and production has no money-flow harness watching it — a degraded shared ' +
      'node surfaces as a paying user\'s failed payment, not as a red workflow.',
  })
}

/**
 * npm dist-tag the dashboard hands out in the connector command (#2422,
 * epic #2420; default moved to `latest` by #5138).
 *
 * Unset means `latest`, and that default is the whole safety story here: the
 * PRODUCTION service will never set this variable, so anything that changes
 * what an unset environment returns changes what every real user is told to
 * run. `connector-channel-characterization.test.ts` pins the resulting literal
 * `@haven_ai/connect@latest` rather than re-deriving it, so a drifted default
 * reddens instead of shipping.
 *
 * Empty/whitespace is treated as unset. Railway (and every dashboard like it)
 * can store a variable as the empty string, and "the operator cleared it"
 * should land on the production-safe value, not on a refusal to boot.
 *
 * An invalid NON-empty value THROWS, which — because this module is imported
 * for its side effects at startup — refuses the boot rather than the request.
 * That direction was chosen deliberately over a silent fallback to `latest`:
 * a typo (`HAVEN_CONNECTOR_CHANNEL=dve`) would fall back to the production
 * channel, the dev dashboard would keep handing out the prod connector, and
 * the environment would look FIXED while reproducing the exact defect #2422
 * exists to remove. A refusal at boot is loud, is attributable to one
 * variable, and cannot be mistaken for success. It also cannot half-serve
 * traffic: the process never accepts a request.
 *
 * The pattern is npm's dist-tag shape, narrowed: lowercase start, then
 * lowercase alphanumerics and hyphens, 32 chars max. It deliberately excludes
 * anything that could turn `@haven_ai/connect@<channel>` into a different
 * argument once it reaches a shell — whitespace, quotes, `;`, `&`, `$`,
 * backticks, `/`, `@`. The connector command is copied and pasted into a terminal
 * by a human or executed by an agent, so a channel is an injection surface,
 * not just a label. `shellQuote` in the route quotes the token and the API
 * URL; the package spec is NOT quoted, so this validation is what stands in
 * for it. A value that is merely a nonexistent-but-well-formed tag is left to
 * fail at `npx`, where the error names the package.
 */
export const CONNECTOR_CHANNEL_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
export const DEFAULT_CONNECTOR_CHANNEL = 'latest'

// `null` is accepted alongside `undefined` (#2423). a raw environment read is only ever
// `string | undefined`, so this is unreachable from the sole call site below —
// but `resolveConnectorChannel` in `@haven_ai/sdk` reads the same variable and
// DOES accept `null`, and on `null` this function used to throw a raw
// `TypeError: Cannot read properties of null (reading 'trim')` instead of the
// designed refusal message. Two readers of one variable that disagree on an
// input is the divergence the cross-package agreement test in
// `__tests__/connector-channel.test.ts` exists to prevent, so the gap is closed
// rather than documented: found by review, and that test now covers `null`.
export function parseConnectorChannel(raw: string | undefined | null): string {
  if (raw === undefined || raw === null) return DEFAULT_CONNECTOR_CHANNEL
  const value = raw.trim()
  if (value === '') return DEFAULT_CONNECTOR_CHANNEL
  if (!CONNECTOR_CHANNEL_PATTERN.test(value)) {
    throw new Error(
      `HAVEN_CONNECTOR_CHANNEL is set to ${JSON.stringify(raw)}, which is not a valid npm ` +
      'dist-tag: it must match /^[a-z][a-z0-9-]{0,31}$/ (e.g. "latest", "dev"). ' +
      'Refusing to start rather than falling back to "latest", because a silent fallback ' +
      'would hand out the PRODUCTION connector from a non-production environment and look ' +
      'like success. Unset the variable to get "latest" deliberately.',
    )
  }
  return value
}

// #3046: defined in a dependency-free module so the binding signer can
// import it without evaluating `config` below; re-exported for the callers.
export { parseBooleanFlag }

// Validate on import — fail fast at startup
export const RETRY_SWEEP_INTERVAL_DEFAULT_MS = 5 * 60 * 1000
export const RETRY_SWEEP_INTERVAL_FLOOR_MS = 10_000

export const config = {
  // Required
  databaseUrl: requireEnv('DATABASE_URL'),
  jwtSecret: requireEnv('JWT_SECRET'),

  // Optional with defaults
  port: Number(process.env.PORT) || 3001,
  frontendUrl: optionalEnv('FRONTEND_URL', 'http://localhost:3000'),
  logLevel: optionalEnv('LOG_LEVEL', 'info'),

  // #2422 (epic #2420): the npm dist-tag in the connector command the
  // dashboard hands out. The dev Railway service is INTENDED to be set to
  // `dev`, so a developer testing against the dev backend installs the dev
  // package set — but that is an OPERATOR action, never an agent's, and it has
  // NOT been performed: until it is, dev resolves to `latest` like everywhere
  // else. PRODUCTION LEAVES IT UNSET permanently and gets `latest`, the one
  // production channel since #5138. See parseConnectorChannel above for why an
  // invalid value refuses the boot instead of falling back.
  connectorChannel: parseConnectorChannel(process.env.HAVEN_CONNECTOR_CHANNEL),

  // #1670: how many proxy hops in front of this process are TRUSTED to have
  // appended the real client address to X-Forwarded-For. 0 (the default)
  // means "trust nothing": request.ip is the socket peer, which behind a
  // deployment proxy is the proxy itself — every external caller collapses
  // into one address. Railway terminates in exactly one edge proxy, so the
  // operator sets TRUST_PROXY_HOPS=1 there. A HOP COUNT rather than `true`
  // on purpose: Fastify's `trustProxy: true` takes the LEFTMOST
  // X-Forwarded-For entry, which is whatever the client typed — with a
  // count, proxy-addr walks from the right through exactly that many trusted
  // hops, so a client-supplied header cannot spoof its own bucket.
  // Per-IP rate limiting (routes/auth.ts) keys on request.ip ONLY when this
  // is > 0; ungated it would be one shared bucket and a cheap global
  // signup/login denial-of-service. Flipping this in an environment is an
  // OPERATOR action, never an agent's.
  trustProxyHops: parseTrustProxyHops(process.env.TRUST_PROXY_HOPS),

  // Optional operator-only health diagnostics. Unset keeps GET /health/ops
  // indistinguishable from a route that does not exist.
  opsToken: process.env.HAVEN_OPS_TOKEN ?? '',

  // Ops console (#3509, epic #3507): founders-only, read-only, GitHub sign-in.
  // Off unless every variable is set (`isOpsConfigured`); a malformed value, or
  // an OPS_JWT_SECRET equal to JWT_SECRET or shorter than 32 characters,
  // refuses the boot. See config/ops.ts.
  ops: parseOpsConfig(
    {
      OPS_GITHUB_CLIENT_ID: process.env.OPS_GITHUB_CLIENT_ID,
      OPS_GITHUB_CLIENT_SECRET: process.env.OPS_GITHUB_CLIENT_SECRET,
      OPS_JWT_SECRET: process.env.OPS_JWT_SECRET,
      OPS_ALLOWED_GITHUB_IDS: process.env.OPS_ALLOWED_GITHUB_IDS,
      OPS_REDIRECT_ORIGINS: process.env.OPS_REDIRECT_ORIGINS,
      OPS_PUBLIC_ORIGIN: process.env.OPS_PUBLIC_ORIGIN,
    },
    process.env.JWT_SECRET ?? '',
  ),
  // #3510: the ops console's read-only role login. Unset → ops data routes 404
  // (no fallback); a URL naming no user, or the DATABASE_URL user, refuses the boot.
  opsDatabaseUrl: parseOpsDatabaseUrl(process.env.OPS_DATABASE_URL, process.env.DATABASE_URL ?? ''),

  // Chain-specific RPC URLs
  rpcUrlBase: warnPublicBaseMainnetRpc(process.env.RPC_URL_BASE),
  rpcUrlBaseSepolia: warnPublicBaseSepoliaRpc(process.env.RPC_URL_BASE_SEPOLIA),
  // #3255: optional second provider per chain, behind the dedicated URL and
  // ahead of the public node in the failover transport. Never logged.
  rpcUrlBaseFallback: parseRpcFallbackUrl(process.env.RPC_URL_BASE_FALLBACK),
  rpcUrlBaseSepoliaFallback: parseRpcFallbackUrl(process.env.RPC_URL_BASE_SEPOLIA_FALLBACK),
  // #4012: provider's `eth_getLogs` range cap, when known. Null = learn it.
  getLogsMaxBlockRange: parseGetLogsMaxBlockRange(process.env.ETH_GETLOGS_MAX_BLOCK_RANGE),

  // Optional (features degrade gracefully without these)
  gnosisscanApiKey: process.env.GNOSISSCAN_API_KEY ?? '',
  basescanApiKey: process.env.BASESCAN_API_KEY ?? '',
  // Sent as `apikey` on the Base / Base Sepolia Blockscout v2 history reads.
  // Unset → anonymous requests, which Blockscout may refuse (403) from a
  // datacenter IP; the dashboard then shows a partial-history banner.
  blockscoutApiKey: process.env.BLOCKSCOUT_API_KEY ?? '',
  // When set, Base and Base Sepolia transaction history is read through
  // Alchemy's transfers API (`alchemy_getAssetTransfers`) instead of
  // Blockscout, whose public API answers Railway with a Cloudflare challenge
  // (HTTP 403). Use a key from its own Alchemy app, apart from the RPC one,
  // so history reads are visible (and capped) separately. Unset → Blockscout.
  alchemyHistoryApiKey: process.env.ALCHEMY_HISTORY_API_KEY ?? '',
  coingeckoApiKey: process.env.COINGECKO_API_KEY ?? '',
  relayerPrivateKey: process.env.RELAYER_PRIVATE_KEY ?? '',

  // Sweep recovery floor in USDC (#700, recalibrated #2293). The delegate sweep
  // is a relayer-paid, gasless EIP-3009 transfer on Base, so ordinary 0.01 USDC
  // x402 micropayments remain recoverable. Human USDC string (6 decimals).
  // Dev sets SWEEP_MIN_USDC=0 so QA's tiniest stranded amounts still sweep.
  sweepMinUsdc: process.env.SWEEP_MIN_USDC ?? '0.01',

  // Chains this environment actually serves account deploys on (#679). Comma-
  // separated chain ids; **unset = all supported** (backward-compatible). Dev
  // sets `84532` (Base Sepolia); prod sets `8453,84532`. A chain not listed is
  // rejected up front with a clear message instead of failing on an empty relayer.
  deployChainIds: (process.env.HAVEN_DEPLOY_CHAIN_IDS ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0),

  // Chains the MARKETPLACE lists for dashboard and credential-less readers
  // (#3078, epic #3077 decision 4). Prod serves Sepolia deploys but must not
  // show testnet merchants, so this is its own list: unset → `deployChainIds`;
  // both unset → every supported chain (no environment or test returns zero
  // rows by accident). An agent read never consults it — an agent on a chain
  // is entitled to that chain's offers (its own clause, routes/catalog.ts).
  // Prod sets `8453`; dev sets `84532,8453` (decision 11: the demo grid shows
  // the mainnet merchants next to the Sepolia sandbox).
  marketplaceChainIds: (process.env.HAVEN_MARKETPLACE_CHAIN_IDS ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0),

  // Prospects — merchants we are talking to, `listing_status: coming_soon`,
  // seeded by #3080 — are listed only when this is on AND
  // `HAVEN_MARKETPLACE_CHAIN_IDS` itself names a testnet (decision 14,
  // `modules/catalog/marketplace-scope.ts`; the deploy-chain fallback never
  // counts, so a copied flag cannot publish them on prod, whose list is
  // `8453`). Dev runs it on standing beside the mainnet merchants. Default off.
  marketplaceProspectsEnabled: parseBooleanFlag(
    'HAVEN_MARKETPLACE_PROSPECTS',
    process.env.HAVEN_MARKETPLACE_PROSPECTS,
  ),

  // Fortnox bookkeeping integration (P2 #465). Disabled unless all three are
  // set. Secrets — env only, never commit.
  fortnoxClientId: process.env.FORTNOX_CLIENT_ID ?? '',
  fortnoxClientSecret: process.env.FORTNOX_CLIENT_SECRET ?? '',
  fortnoxRedirectUri: process.env.FORTNOX_REDIRECT_URI ?? '',

  // Igdrasil accounting integration (#4518, epic #2875): Haven's OAuth app,
  // registered by Igdrasil. Disabled unless all three are set; the redirect
  // URI is `<backend>/accounting/connections/igdrasil/callback`, exactly as
  // registered. Secrets — env only, never commit.
  igdrasilClientId: process.env.IGDRASIL_CLIENT_ID ?? '',
  igdrasilClientSecret: process.env.IGDRASIL_CLIENT_SECRET ?? '',
  igdrasilRedirectUri: process.env.IGDRASIL_REDIRECT_URI ?? '',

  // The merchant inbound index (#4903) is ON unless this is "true". A kill
  // switch, not a feature flag: since #5012 the index refreshes a merchant
  // account while its owner views Sales (at most once per 30 s per account),
  // reading Alchemy's transfer index or eth_getLogs. Turning it off stops that
  // refresh. It does not stop the dashboard feed's own ingest of transfers it
  // reads (`aggregate.ts`), nor a merchant's reported sales (#4897).
  merchantInboundIndexDisabled: parseBooleanFlag(
    'MERCHANT_INBOUND_INDEX_DISABLED',
    process.env.MERCHANT_INBOUND_INDEX_DISABLED,
  ),

  // Merchant-catalog auto-discovery from the x402 Bazaar (#473). Off by
  // default — it calls an external catalog API and inserts rows, so it's
  // opt-in. The URL is overridable for testing/self-hosted facilitators.
  catalogDiscoveryEnabled: parseBooleanFlag('CATALOG_DISCOVERY_ENABLED', process.env.CATALOG_DISCOVERY_ENABLED),
  catalogDiscoveryUrl: optionalEnv(
    'CATALOG_DISCOVERY_URL',
    'https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources',
  ),
  // Which indexes a discovery run reads: the Bazaar (default) and/or Circle's
  // Agent Marketplace Discovery API. Unknown values refuse the boot.
  catalogDiscoverySources: parseDiscoverySources(process.env.CATALOG_DISCOVERY_SOURCES),
  catalogDiscoveryCircleUrl: optionalEnv(
    'CATALOG_DISCOVERY_CIRCLE_URL',
    'https://api.circle.com/v2/x402/discovery/resources',
  ),
  // Resources one run reads from EACH index (1–500, default 50).
  catalogDiscoveryMaxItems: parseDiscoveryMaxItems(process.env.CATALOG_DISCOVERY_MAX_ITEMS),

  // HMAC key behind the catalogue domain-ownership proof (epic #1717, #1712).
  // Deliberately NOT `requireEnv`: an existing deployment must not fail to
  // boot for a feature it has not enabled. It is deliberately NOT given a
  // fallback value either — an empty secret makes `verifyDomainOwnership`
  // refuse everything with `not_configured`, so ingestion fails CLOSED and no
  // domain can ever reach `ownership_verified` on an unconfigured host. A
  // derived-from-something-else default would be worse than no default: it
  // would let a deployment believe it was verifying domains while producing
  // proofs an attacker who knows the derivation could compute.
  catalogOwnershipSecret: process.env.CATALOG_OWNERSHIP_SECRET ?? '',

  // Platform fee module (#386). Dark by default — when false the fee is always
  // zero and no funds move. Real pricing + on-chain collection are deferred.
  feeEnabled: parseBooleanFlag('HAVEN_FEE_ENABLED', process.env.HAVEN_FEE_ENABLED),

  // Legacy asserting bookkeeping (epic #462). Dark by default — superseded by
  // the non-asserting reporting feed (#491). Code retained; surfaces gated:
  // SIE export, finished voucher push, and any asserted-VAT output.
  legacyBookkeepingEnabled: parseBooleanFlag('HAVEN_LEGACY_BOOKKEEPING_ENABLED', process.env.HAVEN_LEGACY_BOOKKEEPING_ENABLED),

  // Owner company details + VIES validation (#3332). Dark by default:
  // GET/PUT/POST-vies-check on `/user/company-details*` answer 404 when off
  // (DELETE is the deliberate exception — erasure always works), and the
  // evidence `parties.buyer` block (`openapi/party-model.ts`) is omitted
  // regardless of what the table holds — the flag gates the FEATURE, not the
  // Company details card on the Settings → Business tab built on top of it
  // (the #3332 frontend slice; the card moved to the Business tab in #4359).
  ownerCompanyDetailsEnabled: parseBooleanFlag(
    'HAVEN_OWNER_COMPANY_DETAILS',
    process.env.HAVEN_OWNER_COMPANY_DETAILS,
  ),

  // Managed-deployment marker — true only on Haven's hosted backend. The
  // accounting feed (#491) is a hosted-only add-on and never runs elsewhere.
  hosted: parseBooleanFlag('HAVEN_HOSTED', process.env.HAVEN_HOSTED),
  // Global kill-switch for the accounting feed; dark by default.
  //
  // #2859 renamed this from HAVEN_REPORTING_FEED_ENABLED. The old name is still
  // honoured so a deployed backend keeps working across the deploy that carries
  // this rename — the operator step that sets the new one lands after merge.
  // The NEW name wins when both are set, so flipping the variable is safe in
  // either order. `readAccountingEnabled` warns once on the deprecated name.
  accountingEnabled: readAccountingEnabled(),
  // Who is entitled to the accounting feed once it is on (#2861):
  //   granted — the account must hold the entitlement row (today's behaviour;
  //             the default, so prod is unchanged by this variable's absence)
  //   all     — every account on this deployment is entitled; no row is read
  //             or written. The entitlement table stays for the tiers that
  //             come later. Which deployment runs which mode is in the
  //             Configuration table of docs/operations/accounting-feed.md.
  // An invalid non-empty value refuses the boot, on the same reasoning as
  // HAVEN_CONNECTOR_CHANNEL above: a typo must not silently fall back to
  // "granted" and look like the feature is off when it is merely misspelled.
  accountingEntitlementMode: parseAccountingEntitlementMode(process.env.HAVEN_ACCOUNTING_ENTITLEMENT_MODE),
  // The request-validation plugin's mode (#3029, epic #3028). Default
  // `enforce` SINCE SLICE 4's FLIP (#3032): the epic's rollout is complete —
  // every constrained module is listed in index.ts's `enforcedModules`, the
  // ratchet sits at zeros, and the connector/CLI/dashboard request shapes
  // were corrected and proven against the published clients. `off` and
  // `shadow` remain the operator kill switches, both GLOBAL (a listed module
  // does not escape them). Boot-read on purpose: the injected schemas and
  // attachValidation are fixed at route registration, so a mode change is a
  // restart, not a live kill switch (documented in .env.example and the
  // runbook). Per-module rollback is a LIST edit, not a mode change (epic
  // decision 6).
  requestValidationMode: parseRequestValidationMode(process.env.HAVEN_REQUEST_VALIDATION),
  // Cadence of the background retry sweep (#2866): every tick re-feeds the
  // failed / skipped / stale-pending sync rows whose backoff has elapsed. A
  // few minutes is the intended shape — the per-row backoff (1 min doubling
  // to 1 h) does the spacing, the tick only bounds how soon a due row is
  // seen. Inert with the flag off regardless of this value.
  accountingRetrySweepIntervalMs: parseRetrySweepIntervalMs(process.env.HAVEN_ACCOUNTING_RETRY_SWEEP_INTERVAL_MS),

  // Database pool
  dbPoolMax: Number(process.env.DB_POOL_MAX) || 20,
  dbPoolIdleTimeout: Number(process.env.DB_POOL_IDLE_TIMEOUT) || 30000,
  dbPoolConnectionTimeout: Number(process.env.DB_POOL_CONNECTION_TIMEOUT) || 5000,

  // #4319 Tier 2: receipt-hash attribution for the EIP-3009 merchant
  // settlement (the `observeEip3009ReceiptSettlement` path — evidence
  // arrival and the backfill; NEVER the sweep tick). Off by default: the
  // operator turns it on per the issue's rollout order (merge → dev dry run
  // → dev write → dev flag → prod). Tier 1 (the stored signed header) is
  // today's #3925 standard and is not gated.
  eip3009ReceiptAttribution: parseBooleanFlag(
    'HAVEN_EIP3009_RECEIPT_ATTRIBUTION',
    process.env.HAVEN_EIP3009_RECEIPT_ATTRIBUTION,
  ),
} as const

/**
 * The relayer key to use for a given chain (#640, epic #625).
 *
 * Lets a single backend serve multiple chains while keeping relayers **isolated
 * per chain**: a `RELAYER_PRIVATE_KEY_<chainId>` (e.g. `RELAYER_PRIVATE_KEY_84532`)
 * overrides the global `RELAYER_PRIVATE_KEY` for that chain. Prod uses this to run
 * a dedicated, testnet-only Base Sepolia relayer that can never touch the mainnet
 * relayer's funds (mirrors the dev/prod isolation, #613). Falls back to the global
 * key, so existing single-chain deployments are unchanged.
 */
export function relayerPrivateKeyForChain(chainId: number): string {
  return process.env[`RELAYER_PRIVATE_KEY_${chainId}`] || config.relayerPrivateKey
}

/**
 * `HAVEN_ACCOUNTING_ENABLED`, falling back to the pre-#2859
 * `HAVEN_REPORTING_FEED_ENABLED` with one warning.
 *
 * The new name wins whenever it is SET — not merely when it is `'true'`. An
 * operator who sets it to `false` to turn the feed off would otherwise be
 * overridden by a stale `HAVEN_REPORTING_FEED_ENABLED=true` still sitting in
 * the environment, which is the opposite of what they asked for.
 */
function readAccountingEnabled(): boolean {
  const current = process.env.HAVEN_ACCOUNTING_ENABLED
  const deprecated = process.env.HAVEN_REPORTING_FEED_ENABLED
  if (current !== undefined) return parseBooleanFlag('HAVEN_ACCOUNTING_ENABLED', current)
  if (deprecated !== undefined) {
    console.warn(
      '[config] HAVEN_REPORTING_FEED_ENABLED is deprecated (#2859) — rename it to ' +
        'HAVEN_ACCOUNTING_ENABLED. The old name is still honoured for now.',
    )
    return parseBooleanFlag('HAVEN_REPORTING_FEED_ENABLED', deprecated)
  }
  return false
}

export type AccountingEntitlementMode = 'granted' | 'all'
export const ACCOUNTING_ENTITLEMENT_MODES: readonly AccountingEntitlementMode[] = ['granted', 'all']

/**
 * `HAVEN_ACCOUNTING_ENTITLEMENT_MODE` (#2861). Unset or empty → `granted`, so a
 * deployment that never heard of this variable keeps today's gate. Any other
 * non-empty value that is not one of the two modes throws at import time and
 * refuses the boot — the `parseConnectorChannel` precedent.
 */
/**
 * HAVEN_ACCOUNTING_RETRY_SWEEP_INTERVAL_MS (#2866). Unset, empty, 0 or NaN
 * take the default; anything below the floor is raised to it — a negative
 * value would otherwise make setInterval spin (Node clamps negatives to
 * 1 ms) and hammer the leader lock on every replica (review on #2899).
 */
export function parseRetrySweepIntervalMs(raw: string | undefined | null): number {
  const n = Number(raw)
  if (!raw || !Number.isFinite(n) || n === 0) return RETRY_SWEEP_INTERVAL_DEFAULT_MS
  return Math.max(RETRY_SWEEP_INTERVAL_FLOOR_MS, n)
}

export function parseAccountingEntitlementMode(raw: string | undefined | null): AccountingEntitlementMode {
  if (raw === undefined || raw === null) return 'granted'
  const value = raw.trim()
  if (value === '') return 'granted'
  if (value === 'granted' || value === 'all') return value
  throw new Error(
    `HAVEN_ACCOUNTING_ENTITLEMENT_MODE is set to ${JSON.stringify(raw)}; it must be "granted" ` +
      '(the account holds an entitlement row) or "all" (every account on this deployment). ' +
      'Refusing to start rather than falling back, because a misspelled "all" would ' +
      'silently mean "granted" and look like the feed is off for everyone.',
  )
}

/**
 * The request-validation plugin's mode (#3029, epic #3028).
 *
 *   off     — no schema is injected and no route is observed, EXCEPT a module
 *             in the plugin's `enforcedModules` (`index.ts` lists every
 *             enforced module — every non-money module since #3030), which stays
 *             enforced whatever the mode is. Keyed on the route FILE since
 *             #3135 — a mount prefix could not flip the four modules sharing
 *             `/agents` independently.
 *   shadow  — every route's request is validated against the spec, a refusal
 *             is logged and counted, and the request CONTINUES. That last
 *             clause was ASPIRATIONAL until #3082: ajv coerces in place, so
 *             shadow was rewriting the body the handler then read. The body
 *             is restored since then; querystring and params are still
 *             coerced, deliberately
 *   enforce — a refused request gets the 400 envelope instead of the route
 *
 * Default `shadow` until slice 4 flips it (owner decision, epic #3028): the
 * deployment that never heard of this variable gets the observation harness,
 * not refusals — the spec was backfilled (#1446) and shadow-first is the
 * owner's decision #2. Unset or empty → `shadow`; any other non-empty value
 * that is not one of the three modes throws at import time and refuses the
 * boot, on the `parseAccountingEntitlementMode` precedent above: a typo must
 * not silently fall back and look like the gate is off when it is merely
 * misspelled.
 *
 * RESTART-SCOPED (the runbook says so): `attachValidation` and the injected
 * schema are fixed at route registration, so flipping this env is a redeploy,
 * not a live kill switch.
 */
export type RequestValidationMode = 'off' | 'shadow' | 'enforce'

export function parseRequestValidationMode(raw: string | undefined | null): RequestValidationMode {
  if (raw === undefined || raw === null) return 'enforce'
  const value = raw.trim()
  if (value === '') return 'enforce'
  if (value === 'off' || value === 'shadow' || value === 'enforce') return value
  throw new Error(
    `HAVEN_REQUEST_VALIDATION is set to ${JSON.stringify(raw)}; it must be "off" ` +
      '(the GLOBAL kill switch: nothing runs, `enforcedModules` included — set it ' +
      'back to "enforce" to restore the gate), "shadow" (the GLOBAL observation ' +
      'switch: log and count would-be refusals on every constrained route; the ' +
      'body is restored, so the handler reads what the client sent) ' +
      'or "enforce" (the DEFAULT since epic #3028 slice 4: refuse with the 400 ' +
      "envelope on the modules index.ts's `enforcedModules` lists — the per-module " +
      'rollback list; one misbehaving module returns to shadow by a LIST edit, ' +
      'not a global switch). Refusing to start rather than falling back, because ' +
      'a misspelled "enforce" on prod would silently mean "shadow" and look like ' +
      "the gate is on when it is merely misspelled. A mode change is a RESTART: " +
      'the schemas are fixed at route registration.',
  )
}
