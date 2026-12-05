/**
 * The capability manifest served at `/.well-known/haven.json` (#2531).
 *
 * Built here rather than in the route handler so the shape is unit-testable
 * without Next machinery, and so the ONE rule that matters is enforceable in
 * one place: every path this document names must be a surface that actually
 * answers.
 */

import {
  CHAIN_REGISTRY,
  RELEASE_NOTES_PATH,
  buildReleaseCompat,
  getChainData,
  resolveToken,
  type PackageReleaseCompat,
} from '@haven_ai/core'

import { havenEnvironment } from './env'

/**
 * Bumped when a key is REMOVED or changes meaning. Adding a key is not a
 * breaking change, which is what lets the omissions below land later without
 * a version bump.
 *
 * #3431 did NOT bump this. `chains.default` going from a bare
 * `DEFAULT_CHAIN_ID` to the deployment's effective default is a bug fix, not
 * a meaning change: `docs/operations/agent-discovery-listings.md`'s
 * capability-manifest row (#2710) already documented the field as "the
 * expected deployment chain only" before this fix, and the agent runbook
 * said the same (`for-agents.md` § funding, pinned byte-for-byte against
 * `HAVEN_AGENT_RUNBOOK_MD` by `for-agents-runbook.test.ts`) — the CODE was
 * wrong relative to the documented meaning, not the other way round. What
 * DID say "canonical" and was wrong were two descriptions, both corrected in
 * the same change: the OpenAPI `DiscoveryDocument.chains.default` schema
 * description, and `agent-discovery-listings.md`'s `discovery facts` row,
 * which called it "the canonical `chains.default`". A key's TYPE and
 * PRESENCE are unchanged, and production's value is unchanged (`8453` is
 * deployable there) — only a scoped deployment's number moves to one it can
 * actually back.
 */
export const MANIFEST_SCHEMA_VERSION = 1

/**
 * Paths deliberately ABSENT, with the issue that lands each one.
 *
 * The manifest's whole value is that an agent's code can follow it without
 * guessing. A key naming a 404 is worse than a missing key: the agent cannot
 * tell "not offered here" from "offered and broken", and this is exactly the
 * defect #2520 spent a pull request removing from the artifacts.
 *
 * Recorded as data, not as a comment, so the guard test can assert they are
 * still absent — and so adding one is a deliberate edit rather than something
 * that silently drifts back in.
 */
export const DEFERRED_MANIFEST_KEYS = {
  // Empty, and that is the mechanism finishing rather than an oversight.
  //
  // `docs.for_agents` waited on #2523 and left when `/for-agents.md` started
  // answering. `dashboard.device_approval` waited on #2526 and leaves with the
  // change that adds `/device`. A key appears exactly when the thing it names
  // starts answering — never because somebody remembered to check.
  //
  // The map stays, typed and asserted, so the next deferred key has a home and
  // a test rather than a comment.
} as const satisfies Record<string, { path: string; lands_in: number }>

/** What the backend's `GET /discovery` contributes. */
export interface DiscoveryFacts {
  hosted_mcp_url: string | null
  hosted_mcp_note?: string
  connector_package: string
  cli_package: string
  openapi_url: string
  chains: { default: number; deployable: number[]; supported: readonly number[] }
  /**
   * #3304: the backend's own release block. Its THRESHOLDS win when present —
   * they are what the deployed backend actually enforces, and the frontend and
   * backend deploy (and roll back) separately, so the frontend's bundled copy
   * of `CLIENT_COMPAT` can briefly differ. Optional because an older backend
   * does not send it; then the bundled copy is the best available answer.
   */
  client_releases?: {
    release_notes_url: string
    packages: Partial<Record<string, Pick<PackageReleaseCompat, 'min_version' | 'recommended_version'>>>
  }
}

/**
 * One published package as the manifest reports it. The descriptor half
 * (`name`, `channel`, `one_liner`) predates #3304; the release half is
 * `buildReleaseCompat`'s entry — the same builder `GET /discovery` uses — with
 * the thresholds taken from the backend's own answer when it is reachable
 * (see `DiscoveryFacts.client_releases`). `upgrade_command` is null when the
 * backend (the only source of the deployment's channel) was unreachable.
 */
export type ManifestPackageEntry = { name: string; channel?: string; one_liner?: string } & PackageReleaseCompat

/**
 * One supported chain as the manifest reports it (#2619).
 *
 * The runbook forbids the agent from assuming which chain it is on, and the
 * bare-id array it used to read made every agent guess anyway. Each entry now
 * carries the facts, read from `@haven_ai/core`'s CHAIN_REGISTRY — the same
 * source the backend's own chain configuration derives from, so the manifest
 * and the deployment cannot disagree.
 */
export interface ManifestChainEntry {
  /**
   * The bare chain id, FIRST. Compatibility decision: `supported` used to be
   * `number[]`, and every bare-id reader keeps working — bare ids remain
   * derivable as `supported.map((c) => c.id)`, and adding fields to an entry
   * is not a breaking change (MANIFEST_SCHEMA_VERSION bumps only on removals).
   */
  id: number
  name: string
  explorer_url: string
  /** The chain's USDC-family token contract (USDC on every supported chain). */
  usdc_address: string
  /**
   * Whether the chain is a testnet (#2709). Derived from the registry, never
   * asserted here: `@haven_ai/core` carries a faucet ONLY for testnets (#2534,
   * "a mainnet carries no entry"), so a faucet's presence is the registry's
   * own statement that the chain holds test funds. Production lists Base
   * Sepolia beside Base, and an agent reading `environment: production` must
   * not conclude that every listed chain carries real money — this is the
   * field that says which do.
   */
  testnet: boolean
}

export interface CapabilityManifest {
  schema_version: number
  name: string
  summary: string
  human_only_steps: readonly string[]
  dashboard: Record<string, string>
  api: { base: string | null; openapi: string | null; openapi_mirror: string | null; root: string | null }
  hosted_mcp: { url: string | null; note?: string; auth: string; signer: string }
  packages: Record<string, ManifestPackageEntry>
  /**
   * #3304: the human-readable "what changed / do I need to update" page.
   * Relative, like every own-origin path here.
   */
  release_notes_url: string
  /**
   * `default` is this deployment's EFFECTIVE default chain (#3431), a
   * pass-through of the backend's `GET /discovery` `chains.default` — not
   * necessarily the product-wide default: a deployment scoped to one chain
   * (dev: Base Sepolia only) reports that chain, never a chain it cannot
   * serve (except a misconfigured empty deployable list, which falls back to
   * `DEFAULT_CHAIN_ID` itself). Confirm the funding chain before sending
   * money; see `docs/operations/agent-discovery-listings.md`.
   */
  chains: {
    default: number
    deployable: number[]
    supported: readonly ManifestChainEntry[]
  } | null
  /** How an agent tags a hand-off link it drove, so the funnel can measure it. */
  attribution: { query: string; purpose: string }
  docs: Record<string, string>
  /**
   * Which deployment this is: `production`, or the deployment's own name
   * (`dev`). Never `unknown` (#2709): production leaves the build variable
   * unset by convention, and reporting that convention as ignorance told an
   * agent nothing on exactly the deployment where real money is at stake.
   * Read through `lib/env.ts`, the same helper the `DEV` badge uses.
   */
  environment: string
}

/**
 * The steps a human must perform, in order. Named because an agent that knows
 * WHICH steps it cannot do stops trying to do them — the owner constraint for
 * this epic is that the human keeps every signature.
 */
export const HUMAN_ONLY_STEPS = ['signup_and_passkey', 'fund', 'approve_budget'] as const

/**
 * The chain entries the manifest serves (#2619).
 *
 * ALL chain facts come from `@haven_ai/core`'s CHAIN_REGISTRY — no chain
 * literals here, so the manifest can never name a chain, explorer or token
 * address the registry does not. The USDC address is the chain's USDC-family
 * token from the registry: USDC on the Base chains. The `USDC.e` lookup
 * below is a defensive fallback for a backend that still lists a history-only
 * chain (Gnosis, #3634) as supported; it is not a live path.
 *
 * Returns null if the chain is not in the registry — the static `deployable`
 * half still reports the id, and a null is an honest answer rather than a
 * guessed fact.
 */
function manifestChainEntry(chainId: number): ManifestChainEntry | null {
  if (!(chainId in CHAIN_REGISTRY)) return null
  const chain = getChainData(chainId)
  const usdc = resolveToken(chainId, 'USDC') ?? resolveToken(chainId, 'USDC.e')
  if (!usdc?.address) return null
  return {
    id: chainId,
    name: chain.name,
    explorer_url: chain.explorerUrl,
    usdc_address: usdc.address,
    testnet: chain.faucetUrl !== undefined,
  }
}

/**
 * Own-origin fields are RELATIVE PATHS, not absolute URLs (#2531, review round).
 *
 * The manifest is a document an agent's code acts on, and `dashboard.signup`
 * is the field it would send a human to. Emitting an absolute URL built from
 * `x-forwarded-host` meant echoing a caller-supplied host into exactly the
 * actionable field — a thinner phishing primitive than the SSRF above, but a
 * real one, and the reviewer was right to name the difference from
 * `robots.txt`, whose reflected origin only ever names bare paths.
 *
 * A relative path removes the reflection instead of documenting it. An agent
 * resolves `/signup` against the URL it actually fetched this file from, which
 * is unspoofable by construction: it is the origin the agent chose to connect
 * to. This is also the same-origin rule the rest of the epic already follows
 * (#2520, #2521) — the artifacts link paths, not hosts.
 *
 * The two fields that stay ABSOLUTE name a DIFFERENT origin and come from
 * configuration rather than from a header: the API base and the hosted MCP.
 */
/**
 * The deployment's connector channel, read from the backend's own
 * `connector_package` (`@haven_ai/connect@<channel>`). Null when unknown —
 * never guessed (#2422: a hard-coded `@latest` is right on production by
 * coincidence and wrong on dev).
 */
export function channelFrom(facts: DiscoveryFacts | null): string | null {
  const match = facts?.connector_package.match(/^@haven_ai\/connect@([a-z][a-z0-9-]{0,31})$/)
  return match ? match[1] : null
}

/**
 * Overlay the thresholds the reachable backend reports onto the bundled
 * release data. The backend enforces its own copy of `CLIENT_COMPAT`, so when
 * it answers, its numbers are the true ones; the bundled copy is the fallback
 * for a backend that is down or predates #3304.
 */
function withEnforcedThresholds(
  releases: ReturnType<typeof buildReleaseCompat>,
  facts: DiscoveryFacts | null,
): ReturnType<typeof buildReleaseCompat> {
  const served = facts?.client_releases?.packages
  if (!served) return releases
  const out = { ...releases }
  for (const pkg of Object.keys(out) as (keyof typeof out)[]) {
    const s = served[pkg]
    const versionOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'
    if (s && versionOrNull(s.min_version) && versionOrNull(s.recommended_version)) {
      out[pkg] = { ...out[pkg], min_version: s.min_version, recommended_version: s.recommended_version }
    }
  }
  return out
}

export function buildManifestFrom(_origin: string, facts: DiscoveryFacts | null): CapabilityManifest {
  const apiBase = facts ? new URL(facts.openapi_url).origin : null
  const releases = withEnforcedThresholds(buildReleaseCompat(channelFrom(facts)), facts)
  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    name: 'haven',
    summary:
      'Give an agent a budget, not your wallet. Agents pay x402 merchants within owner-set, ' +
      'on-chain-enforced limits; Haven never holds funds and the agent never holds a key.',
    human_only_steps: HUMAN_ONLY_STEPS,
    // #2526 landed: the page where a human approves a CLI session an agent
    // asked for. The one step in the whole flow an agent cannot do for itself.
    // #2619: the funding card lives on /dashboard (DashboardClient renders it
    // there), so an agent can name the page instead of sending the human to a
    // root it must then navigate.
    dashboard: { signup: '/signup', login: '/login', device_approval: '/device', funding: '/dashboard' },
    api: {
      // Absolute: a different origin, and read from configuration — never from
      // a request header. Null when the backend could not be reached, which is
      // an honest answer rather than a guessed URL.
      base: apiBase,
      openapi: facts?.openapi_url ?? null,
      openapi_mirror: facts
        ? 'The dashboard-relative /api/openapi.json is the same document, proxied from this backend URL.'
        : null,
      root: apiBase,
    },
    hosted_mcp: {
      url: facts?.hosted_mcp_url ?? null,
      ...(facts?.hosted_mcp_note ? { note: facts.hosted_mcp_note } : {}),
      auth: 'bearer agent credential',
      signer: 'local @haven_ai/signer',
    },
    // #3304 extends each entry with its release record rather than adding a
    // parallel block, so an agent reading `packages.signer` finds the version,
    // the thresholds and the update command in one place.
    packages: {
      connect: {
        name: '@haven_ai/connect',
        ...(facts?.connector_package ? { channel: facts.connector_package } : {}),
        ...(facts?.connector_package ? { one_liner: `npx ${facts.connector_package}` } : {}),
        ...releases['@haven_ai/connect'],
      },
      cli: {
        name: '@haven_ai/cli',
        ...(facts?.cli_package ? { channel: facts.cli_package } : {}),
        ...(facts?.cli_package ? { one_liner: `npx ${facts.cli_package}` } : {}),
        ...releases['@haven_ai/cli'],
      },
      sdk: { name: '@haven_ai/sdk', ...releases['@haven_ai/sdk'] },
      mcp: { name: '@haven_ai/mcp', ...releases['@haven_ai/mcp'] },
      signer: { name: '@haven_ai/signer', ...releases['@haven_ai/signer'] },
    },
    release_notes_url: RELEASE_NOTES_PATH,
    // #2619: the runbook forbids the agent from assuming which chain it is on,
    // so the manifest carries the facts rather than bare ids. `deployable`
    // stays a bare-id array (the static half every served artifact quotes);
    // `supported` carries id first, so bare ids remain derivable. Unknown ids
    // are dropped rather than guessed — an entry naming facts we cannot source
    // is worse than a shorter list.
    chains: facts
      ? {
          default: facts.chains.default,
          deployable: facts.chains.deployable,
          supported: facts.chains.supported
            .map((id) => manifestChainEntry(id))
            .filter((entry): entry is ManifestChainEntry => entry !== null),
        }
      : null,
    // #2619: `via=agent` was documented in the runbook's scripts but not in the
    // data an agent's code reads. The marker is the hand-off link shape from
    // #2522, measured via the `handoff_via` funnel key.
    attribution: { query: 'via=agent', purpose: 'tells Haven an agent drove this step' },
    docs: {
      // #2523 landed: the runbook written for the agent rather than the owner,
      // and the first thing it should read.
      for_agents: '/for-agents.md',
      llms: '/llms.txt',
      llms_full: '/llms-full.txt',
      pay_402: '/402.md',
      exit: '/exit',
    },
    environment: havenEnvironment(),
  }
}

/**
 * Where the backend actually is, from CONFIGURATION — never from a request.
 *
 * This is a server-side fetch target, and deriving it from `x-forwarded-host`
 * was a server-side request forgery. Measured, not theorised: with the first
 * version of this file, `curl /.well-known/haven.json -H 'x-forwarded-host:
 * localhost:3154'` made the Next server issue `GET /api/discovery` to that
 * host, and the listener logged the request. A caller could have pointed it at
 * a cloud metadata endpoint or any internal service and read the reply back
 * out of the manifest.
 *
 * The displayed origin below is still request-derived — that is only a string
 * echoed to the caller who sent the header, the same posture `robots.txt` and
 * `sitemap.xml` already take. What must never be request-derived is a URL this
 * server FETCHES. The backend address is deployment configuration, and it is
 * read from the same variable the `/api` rewrite in `next.config.ts` uses, so
 * the two cannot point at different backends.
 */
function backendBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:3001'
}

/** How long to wait for the backend before serving the static half. */
const DISCOVERY_TIMEOUT_MS = 2000

/**
 * Fetch the backend facts, tolerating their absence.
 *
 * A manifest that 500s because the backend is down tells an agent nothing; one
 * that omits the environment-dependent half still tells it where to sign up
 * and which docs to read. `chains: null` and `hosted_mcp.url: null` are honest
 * answers, and are distinguishable from a wrong one.
 *
 * Bounded: an unbounded fetch inside a request handler lets a slow backend
 * hold this route's connections open. `redirect: 'error'` because a discovery
 * document should read its own backend, not follow it somewhere else.
 */
export async function buildManifest(origin: string): Promise<CapabilityManifest> {
  let facts: DiscoveryFacts | null = null
  try {
    const res = await fetch(`${backendBaseUrl()}/discovery`, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    })
    if (res.ok) facts = (await res.json()) as DiscoveryFacts
  } catch {
    // Backend unreachable, slow, or redirecting — the static half is still true.
  }
  return buildManifestFrom(origin, facts)
}

export { backendBaseUrl }
