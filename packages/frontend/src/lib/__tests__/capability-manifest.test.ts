import { describe, expect, it, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  backendBaseUrl,
  buildManifestFrom,
  channelFrom,
  MANIFEST_SCHEMA_VERSION,
  DEFERRED_MANIFEST_KEYS,
  HUMAN_ONLY_STEPS,
  type DiscoveryFacts,
} from '../capability-manifest'
import { AUTH_MARKED_PREFIXES, PUBLIC_SURFACES } from '../discovery-surfaces'
import {
  CHAIN_REGISTRY,
  CLIENT_COMPAT,
  CLIENT_RELEASES,
  DEFAULT_CHAIN_ID,
  PUBLISHED_CLIENT_PACKAGES,
  getChainData,
} from '@haven_ai/core'

/**
 * The capability manifest at `/.well-known/haven.json` (#2531).
 *
 * `llms.txt` is prose for a model; this is the same environment as data, for
 * an agent's code. Its whole value is that the code can follow it without
 * guessing — so the rule this file exists to enforce is that every path it
 * names is a surface that actually answers.
 */

const ORIGIN = 'https://preview.test'

// `default: DEFAULT_CHAIN_ID` beside `deployable: [84532]` is a shape the
// backend itself never sends after #3431 (`/discovery` reports the
// deployment's EFFECTIVE default, which would be 84532 here) — deliberately
// kept anyway, because most of this file exercises OTHER fields against this
// fixture and DEFAULT_CHAIN_ID is a convenient constant to assert against.
// The impossible shape is also useful: a manifest that RECOMPUTED `default`
// from `deployable` would give 84532 and fail the "takes the
// environment-dependent values from the backend" test. What this fixture
// cannot catch is a hard-coded `default: 8453`, because it equals
// DEFAULT_CHAIN_ID. The relay test below ("relays chains.default exactly as
// the backend sent it") catches that one.
// The backend's own derivation is `effectiveDefaultChainId` in
// `@haven_ai/core`, covered by `packages/core/src/chains.test.ts`.
const FACTS: DiscoveryFacts = {
  hosted_mcp_url: 'https://mcp.test',
  connector_package: '@haven_ai/connect@dev',
  cli_package: '@haven_ai/cli@dev',
  openapi_url: 'https://api.test/openapi.json',
  chains: { default: DEFAULT_CHAIN_ID, deployable: [84532], supported: [8453, 84532, 100] },
}

/** Every own-origin path the manifest names. They are relative by design. */
function manifestPaths(manifest: unknown): string[] {
  const out: string[] = []
  const walk = (value: unknown): void => {
    if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) out.push(value)
    else if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(manifest)
  return out
}

describe('capability manifest', () => {
  it('every same-origin path it names is a surface that actually answers', () => {
    // The rule. A key naming a 404 is worse than a missing key: an agent
    // cannot tell "not offered here" from "offered and broken", which is the
    // defect #2520 spent a pull request removing from the artifacts.
    //
    // "Answers" is not the same as "is public", and #2526 is what forced the
    // distinction: `/device` is behind the auth wall, because a human has to
    // be signed in to approve a CLI session. The manifest may legitimately
    // name it — that IS where the human goes. What it must never name is a
    // path that is in NEITHER list, which is exactly a 404.
    const paths = manifestPaths(buildManifestFrom(ORIGIN, FACTS))
    expect(paths.length).toBeGreaterThan(3)
    const answers = (path: string) =>
      (PUBLIC_SURFACES as readonly string[]).includes(path) ||
      (AUTH_MARKED_PREFIXES as readonly string[]).includes(path)
    for (const path of paths) {
      expect(answers(path), `${path} is advertised but answers nowhere`).toBe(true)
    }
  })

  it('positive control: the check would catch a path that is not served', () => {
    // Without this, the assertion above passes just as well on an empty list
    // or a broken extractor.
    const paths = manifestPaths({ docs: { bogus: '/not-a-real-surface' } })
    expect(paths).toEqual(['/not-a-real-surface'])
    // In NEITHER list — which is what the widened rule must still refuse.
    expect(PUBLIC_SURFACES).not.toContain('/not-a-real-surface')
    expect(AUTH_MARKED_PREFIXES).not.toContain('/not-a-real-surface')
  })

  it('REFLECTION: own-origin fields are paths, so no caller-supplied host reaches them', () => {
    // The residual the reviewer named. `dashboard.signup` is the field an
    // agent would send a human to, and building it from `x-forwarded-host`
    // echoed a caller-chosen host into exactly the actionable place. A path is
    // resolved by the agent against the URL it actually fetched — unspoofable
    // by construction — and is the same-origin rule the rest of the epic
    // already follows (#2520, #2521).
    const manifest = buildManifestFrom('https://attacker.example', FACTS)
    expect(JSON.stringify(manifest)).not.toContain('attacker.example')
    expect(manifest.dashboard.signup).toBe('/signup')
    expect(manifest.docs.llms).toBe('/llms.txt')
  })

  it('the two absolute fields name a different origin, from configuration', () => {
    // Positive control for the case above: if EVERY field were relative, the
    // no-reflection assertion would prove nothing about the fields that must
    // stay absolute because they name another host.
    const manifest = buildManifestFrom('https://attacker.example', FACTS)
    expect(manifest.api.base).toBe('https://api.test')
    expect(manifest.hosted_mcp.url).toBe('https://mcp.test')
    expect(manifest.api.openapi_mirror).toContain('/api/openapi.json')
    expect(manifest.api.openapi_mirror).toContain('same document')
  })

  it('omits the keys whose targets do not exist yet, and names what lands them', () => {
    // Recorded as data rather than as a comment so this is assertable: the
    // omissions are deliberate, and adding one is an edit somebody makes.
    const manifest = buildManifestFrom(ORIGIN, FACTS) as unknown as Record<string, Record<string, unknown>>
    // Both deferred keys have now landed with the changes that added their
    // surfaces — `docs.for_agents` with #2523, `dashboard.device_approval`
    // with #2526 — so the map is EMPTY and both keys are present. A key
    // appears exactly when the thing it names starts answering, never because
    // somebody remembered to check.
    expect(Object.keys(DEFERRED_MANIFEST_KEYS)).toEqual([])
    expect(manifest.docs.for_agents).toBe('/for-agents.md')
    expect(manifest.dashboard.device_approval).toBe('/device')
    for (const entry of Object.values(DEFERRED_MANIFEST_KEYS) as Array<{ lands_in: number }>) {
      expect(entry.lands_in).toBeGreaterThan(0)
    }
  })

  it('a deferred key would still be enforced if one existed', () => {
    // The map is empty now, so the case above cannot fail for the right
    // reason any more. This is the positive control: the RULE it encodes —
    // a key must not name a path that is not a public surface — still holds
    // against the manifest as built.
    const paths = manifestPaths(buildManifestFrom(ORIGIN, FACTS))
    expect(paths).toContain('/for-agents.md')
    expect(PUBLIC_SURFACES).toContain('/for-agents.md')
    // `/device` is deliberately NOT a public surface — it is behind the auth
    // wall — so the manifest names it without claiming it is public.
    expect(PUBLIC_SURFACES).not.toContain('/device')
  })

  it('names the human-only steps, in order', () => {
    // An agent that knows WHICH steps it cannot perform stops trying to.
    expect(buildManifestFrom(ORIGIN, FACTS).human_only_steps).toEqual([
      'signup_and_passkey',
      'fund',
      'approve_budget',
    ])
    expect(HUMAN_ONLY_STEPS).toContain('approve_budget')
  })

  it('relays chains.default exactly as the backend sent it, never a literal (#3431 review F2)', () => {
    // FACTS.chains.default happens to equal DEFAULT_CHAIN_ID, so a
    // `default: 8453` hard-coded straight into `buildManifestFrom` would pass
    // every other assertion in this file. A default other than 8453 catches
    // that literal. (84532 also equals FACTS.chains.deployable[0], so this
    // test cannot catch a recompute-from-deployable; the "takes the
    // environment-dependent values" test below does.)
    const facts = { ...FACTS, chains: { ...FACTS.chains, default: 84532 } }
    expect(buildManifestFrom(ORIGIN, facts).chains?.default).toBe(84532)
  })

  it('takes the environment-dependent values from the backend, never a literal', () => {
    const manifest = buildManifestFrom(ORIGIN, FACTS)
    expect(manifest.chains?.default).toBe(DEFAULT_CHAIN_ID)
    expect(manifest.packages.connect.channel).toBe('@haven_ai/connect@dev')
    expect(manifest.packages.connect.one_liner).toBe('npx @haven_ai/connect@dev')
    // #2617: the CLI mirrors the connector's channel shape — the runbook and
    // this manifest name a channel the deployment actually serves, so a bare
    // `npx @haven_ai/cli` (which resolves to `latest`) is never what an agent
    // following either surface runs.
    expect(manifest.packages.cli.channel).toBe('@haven_ai/cli@dev')
    expect(manifest.packages.cli.one_liner).toBe('npx @haven_ai/cli@dev')
    expect(manifest.hosted_mcp.url).toBe('https://mcp.test')
    // #2619: `supported` is now entries, not bare ids — asserted below against
    // the core registry. `deployable` stays the bare-id array the backend sent.
    expect(manifest.chains?.deployable).toEqual(FACTS.chains.deployable)
    expect(manifest.api.openapi).toBe('https://api.test/openapi.json')
  })

  it('chains.supported carries the registry facts for every supported id (#2619)', () => {
    // The runbook forbids the agent from assuming which chain it is on; bare
    // ids made it guess anyway. Every entry must be read FROM the registry —
    // no literals in this test either, so the manifest and the chain facts
    // cannot drift apart in one place while the other stays green.
    const manifest = buildManifestFrom(ORIGIN, FACTS)
    const supported = manifest.chains?.supported ?? []
    expect(supported.map((entry) => entry.id)).toEqual(FACTS.chains.supported)
    for (const entry of supported) {
      const chain = CHAIN_REGISTRY[entry.id]
      expect(chain, `${entry.id} must be a registered chain`).toBeDefined()
      expect(entry.name).toBe(chain.name)
      expect(entry.explorer_url).toBe(chain.explorerUrl)
      // The chain's USDC-family token: USDC, or USDC.e (bridged) on Gnosis.
      const usdc = chain.tokens.find((t) => t.symbol === 'USDC') ?? chain.tokens.find((t) => t.symbol === 'USDC.e')
      expect(usdc?.address).toBeTruthy()
      expect(entry.usdc_address).toBe(usdc!.address)
    }
    // The registry covers the three chains Haven serves; each carries all
    // four facts. No literal ids here either — whatever the registry holds is
    // what the manifest must report.
    expect(Object.keys(CHAIN_REGISTRY).map(Number)).toEqual(
      expect.arrayContaining([...FACTS.chains.supported]),
    )
  })

  it('drops a supported id the registry does not know, rather than guessing facts (#2619)', () => {
    // The backend is the source of `supported`, and the registry is the source
    // of the FACTS. If they ever disagree, an entry naming unsourced facts is
    // worse than a shorter list — and the static `deployable` half still
    // reports the id.
    const unknown = { ...FACTS, chains: { default: DEFAULT_CHAIN_ID, deployable: [999999], supported: [8453, 999999] } }
    const manifest = buildManifestFrom(ORIGIN, unknown)
    expect(manifest.chains?.deployable).toEqual([999999])
    expect(manifest.chains?.supported.map((entry) => entry.id)).toEqual([8453])
  })

  it('dashboard.funding names the page the funding card answers on (#2619)', () => {
    // The funding card (DashboardClient's onboarding card, #2534) lives on
    // /dashboard — an authenticated surface, which the manifest may name
    // because that IS where the human goes. The rule it must keep: a named
    // path is a surface that actually answers, so /dashboard must stay in the
    // authenticated list the guard pins to the route group.
    const manifest = buildManifestFrom(ORIGIN, FACTS)
    expect(manifest.dashboard.funding).toBe('/dashboard')
    expect(AUTH_MARKED_PREFIXES).toContain('/dashboard')
  })

  it('attribution names the via=agent marker the runbook documents (#2619)', () => {
    // The runbook's hand-off scripts append via=agent to the signup link; the
    // manifest is the machine-readable half and never carried it. One query,
    // one line of purpose — the #2522 hand-off shape, now readable in data.
    const manifest = buildManifestFrom(ORIGIN, FACTS)
    expect(manifest.attribution).toEqual({
      query: 'via=agent',
      purpose: 'tells Haven an agent drove this step',
    })
    // The runbook's own scripts are where the marker is used; both documents
    // must name it (asserted over there by for-agents-runbook.test.ts).
    expect(buildManifestFrom(ORIGIN, null).attribution).toEqual(manifest.attribution)
  })

  it('SSRF: the backend fetch target comes from configuration, never a request header', () => {
    // Measured before it was fixed, not theorised: the first version fetched
    // `${origin}/api/discovery`, and `curl -H 'x-forwarded-host: localhost:3154'`
    // made the Next server issue a server-side request to that host — the
    // listener logged it. A caller could have aimed it at a cloud metadata
    // endpoint and read the reply back out of the manifest.
    //
    // The DISPLAYED origin is still request-derived; that is a string echoed
    // to the caller who sent the header, the posture robots.txt and
    // sitemap.xml already take. What must never be request-derived is a URL
    // this server FETCHES.
    process.env.NEXT_PUBLIC_API_URL = 'https://backend.configured.test'
    try {
      expect(backendBaseUrl()).toBe('https://backend.configured.test')
      // The attacker-controlled origin does not appear in the fetch target.
      expect(backendBaseUrl()).not.toContain('preview.test')
      expect(backendBaseUrl()).not.toContain('169.254')
    } finally {
      delete process.env.NEXT_PUBLIC_API_URL
    }
  })

  it('falls back to the local backend, and strips a trailing slash', () => {
    // Same variable the `/api` rewrite in next.config.ts reads, so the manifest
    // and the proxy cannot point at different backends.
    delete process.env.NEXT_PUBLIC_API_URL
    expect(backendBaseUrl()).toBe('http://localhost:3001')
    process.env.NEXT_PUBLIC_API_URL = 'https://b.test/'
    try {
      expect(backendBaseUrl()).toBe('https://b.test')
    } finally {
      delete process.env.NEXT_PUBLIC_API_URL
    }
  })

  describe('environment (#2709)', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('reports production when the build variable is unset — the production convention', () => {
      // Production leaves NEXT_PUBLIC_HAVEN_ENV unset (dev-environment.md,
      // EnvBadge). The manifest used to read the raw variable and answer
      // `unknown` on exactly the deployment where an agent most needs the
      // answer.
      vi.stubEnv('NEXT_PUBLIC_HAVEN_ENV', '')
      expect(buildManifestFrom(ORIGIN, FACTS).environment).toBe('production')
    })

    it('reports the deployment name on a non-production build', () => {
      vi.stubEnv('NEXT_PUBLIC_HAVEN_ENV', 'dev')
      expect(buildManifestFrom(ORIGIN, FACTS).environment).toBe('dev')
    })

    it('marks each supported chain as testnet or not, from the registry rather than a literal', () => {
      // The registry carries a faucet ONLY for testnets (#2534); the manifest
      // derives `testnet` from that so production — which lists Base Sepolia
      // beside Base — never lets an agent read "production" as "real money on
      // every chain listed".
      const manifest = buildManifestFrom(ORIGIN, FACTS)
      for (const entry of manifest.chains?.supported ?? []) {
        expect(entry.testnet).toBe(getChainData(entry.id).faucetUrl !== undefined)
      }
      const byId = Object.fromEntries((manifest.chains?.supported ?? []).map((c) => [c.id, c.testnet]))
      expect(byId[84532]).toBe(true)
      expect(byId[8453]).toBe(false)
      expect(byId[100]).toBe(false)
    })

    it('never answers unknown, even without backend facts', () => {
      vi.stubEnv('NEXT_PUBLIC_HAVEN_ENV', '')
      expect(buildManifestFrom(ORIGIN, null).environment).toBe('production')
    })
  })

  it('degrades honestly when the backend is unreachable', () => {
    // A manifest that fails because the backend is down tells an agent
    // nothing; one that omits the environment-dependent half still says where
    // to sign up and which docs to read. `null` is distinguishable from wrong.
    const manifest = buildManifestFrom(ORIGIN, null)
    expect(manifest.hosted_mcp.url).toBeNull()
    expect(manifest.chains).toBeNull()
    expect(manifest.packages.connect).not.toHaveProperty('channel')
    expect(manifest.packages.cli).not.toHaveProperty('channel')
    expect(manifest.packages.cli).not.toHaveProperty('one_liner')
    expect(manifest.dashboard.signup).toBe('/signup')
    expect(manifest.docs.llms).toBe('/llms.txt')
  })

  it('never guesses a connector channel when it does not know one', () => {
    // The failure this prevents: a hard-coded `@latest` that is right on
    // production by coincidence and wrong on dev (#2422).
    const manifest = buildManifestFrom(ORIGIN, null)
    expect(JSON.stringify(manifest)).not.toContain('@latest')
  })

  it('carries a schema version, so adding a deferred key later is not breaking', () => {
    expect(buildManifestFrom(ORIGIN, FACTS).schema_version).toBe(MANIFEST_SCHEMA_VERSION)
    expect(MANIFEST_SCHEMA_VERSION).toBeGreaterThan(0)
  })

  it('is advertised in llms.txt and observed by the middleware', () => {
    const frontend = join(__dirname, '../../..')
    expect(readFileSync(join(frontend, 'public/llms.txt'), 'utf8')).toContain('/.well-known/haven.json')
    expect(readFileSync(join(frontend, 'src/middleware.ts'), 'utf8')).toContain("'/.well-known/haven.json'")
  })

  describe('release data (#3304)', () => {
    const saved = structuredClone(CLIENT_COMPAT)
    afterEach(() => {
      for (const pkg of PUBLISHED_CLIENT_PACKAGES) Object.assign(CLIENT_COMPAT[pkg], saved[pkg])
    })
    const SHORT = { '@haven_ai/sdk': 'sdk', '@haven_ai/signer': 'signer', '@haven_ai/mcp': 'mcp', '@haven_ai/connect': 'connect', '@haven_ai/cli': 'cli' } as const

    it('extends every existing packages entry with its release record, and links the page relatively', () => {
      const manifest = buildManifestFrom(ORIGIN, FACTS)
      for (const pkg of PUBLISHED_CLIENT_PACKAGES) {
        const entry = manifest.packages[SHORT[pkg]]
        expect(entry.name).toBe(pkg)
        expect(entry.released_version).toBe(CLIENT_RELEASES[pkg].released_version)
        expect(entry.notes).toEqual(CLIENT_RELEASES[pkg].notes)
        // #3412: the connector-installed packages carry the doctor suffix; the
        // SDK and CLI update themselves and do not.
        const viaConnector = ['@haven_ai/signer', '@haven_ai/mcp', '@haven_ai/connect'].includes(pkg)
        expect(entry.upgrade_command).toMatch(viaConnector ? /@dev --doctor$/ : /@dev$/)
      }
      expect(manifest.packages.connect.channel).toBe('@haven_ai/connect@dev')
      expect(manifest.release_notes_url).toBe('/releases')
    })

    it('omits every update command, rather than guessing, when the channel is unknown', () => {
      const manifest = buildManifestFrom(ORIGIN, null)
      for (const entry of Object.values(manifest.packages)) expect(entry.upgrade_command).toBeNull()
      expect(channelFrom({ ...FACTS, connector_package: 'not-a-package' })).toBeNull()
      expect(channelFrom(FACTS)).toBe('dev')
    })

    // The backend enforces its OWN copy of CLIENT_COMPAT and deploys separately,
    // so when it answers, its thresholds are the true ones (#3304 review).
    it('prefers the thresholds the reachable backend reports over the bundled copy', () => {
      const facts: DiscoveryFacts = {
        ...FACTS,
        client_releases: {
          release_notes_url: 'https://app.test/releases',
          packages: { '@haven_ai/signer': { min_version: '0.5.0-alpha.1', recommended_version: '0.5.0-alpha.1' } },
        },
      }
      const manifest = buildManifestFrom(ORIGIN, facts)
      expect(manifest.packages.signer.min_version).toBe('0.5.0-alpha.1')
      expect(manifest.packages.signer.recommended_version).toBe('0.5.0-alpha.1')
      // A package the backend did not report keeps the bundled values.
      expect(manifest.packages.sdk.min_version).toBe(CLIENT_COMPAT['@haven_ai/sdk'].min_version)
    })

    // Mutates the SOURCE table the backend enforces (client-compat.ts), not a
    // copy, so this fails if the manifest ever stops reading it.
    it('follows a min_version change in CLIENT_COMPAT', () => {
      // Starts at the live decision (#3302: 0.6.0-alpha.0); the mutation below differs from it.
      expect(buildManifestFrom(ORIGIN, FACTS).packages.signer.min_version).toBe(CLIENT_COMPAT['@haven_ai/signer'].min_version)
      expect(CLIENT_COMPAT['@haven_ai/signer'].min_version).not.toBe('0.5.0-alpha.1')
      ;(CLIENT_COMPAT['@haven_ai/signer'] as { min_version: string | null }).min_version = '0.5.0-alpha.1'
      expect(buildManifestFrom(ORIGIN, FACTS).packages.signer.min_version).toBe('0.5.0-alpha.1')
    })
  })
})
