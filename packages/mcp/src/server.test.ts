import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { HavenClient } from '@haven_ai/sdk'
import { buildMcpServer, createHavenMcpServer, MCP_INSTRUCTIONS, MCP_VERSION, resolveHavenClient } from './server.js'

// Pinned so the #1161 Node floor cannot make these host-dependent: the
// guard lives at the credential/client choke point, which these exercise.
const SUPPORTED_NODE = '22.0.0'

const baseUrl = 'https://haven.example'

interface CapturedRequest {
  url: string
  headers: Record<string, string>
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function readToolByName(server: any, name: string): { handler: (args: unknown) => Promise<unknown> } {
  // The MCP server keeps its registered tools in an internal map. We pull
  // the registered callback out so we can dispatch through the same wrapper
  // the StdioServerTransport would.
  const tools = server._registeredTools ?? server.tools ?? server._tools
  // McpServer in @modelcontextprotocol/sdk exposes a `request` helper, but
  // for unit-testing the header wrapper it's enough to invoke the callback
  // we registered via the public `tool(...)` API. We grab it from the
  // server's own bookkeeping.
  if (tools instanceof Map) {
    const entry = tools.get(name)
    if (entry) {
      return { handler: entry.callback ?? entry.handler ?? entry }
    }
  }
  if (tools && typeof tools === 'object') {
    const entry = (tools as Record<string, any>)[name]
    if (entry) {
      return { handler: entry.callback ?? entry.handler ?? entry }
    }
  }
  throw new Error(`Tool ${name} not registered on this server instance`)
}

describe('Haven MCP server dispatch', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('tags Haven API calls with X-Haven-MCP-Tool for the dispatched tool', async () => {
    const captured: CapturedRequest[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const headers: Record<string, string> = {}
      const raw = init?.headers
      if (raw instanceof Headers) {
        raw.forEach((value, key) => { headers[key.toLowerCase()] = value })
      } else if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw as Record<string, string>)) {
          headers[k.toLowerCase()] = v
        }
      }
      captured.push({ url: String(url), headers })

      if (String(url).endsWith('/agents/me')) {
        return jsonResponse({
          id: 'agt_1',
          name: 'Test',
          delegate_address: '0xdeadbeef',
          safe_address: '0xsafe',
          chain_id: 100,
          status: 'active',
        })
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl })
    const server = buildMcpServer(haven)

    const tool = readToolByName(server as any, 'haven_get_agent')
    await tool.handler({})

    expect(captured.length).toBeGreaterThan(0)
    const havenCall = captured.find((c) => c.url.startsWith(baseUrl))
    expect(havenCall).toBeDefined()
    expect(havenCall?.headers['x-haven-mcp-tool']).toBe('haven_get_agent')
  })

  it('builds from split identity and signer credentials without env vars', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'haven-mcp-split-server-'))
    const identityPath = join(dir, 'identity.json')
    const signerPath = join(dir, 'signer.json')
    await writeFile(identityPath, JSON.stringify({
      api_key: 'sk_agent_split',
      api_url: baseUrl,
      agent_id: 'agent-1',
      safe_address: '0xSafe',
      chain_id: 100,
    }))
    await writeFile(signerPath, JSON.stringify({
      delegate_key: `0x${'11'.repeat(32)}`,
      delegate_address: '0x1111111111111111111111111111111111111111',
    }))
    await chmod(identityPath, 0o600)
    await chmod(signerPath, 0o600)

    const server = await createHavenMcpServer({ identityPath, signerPath, skipConsent: true, nodeVersion: SUPPORTED_NODE })

    expect(readToolByName(server as any, 'haven_get_agent')).toBeDefined()
  })

  it('keeps HAVEN_CREDENTIALS support through the server entrypoint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'haven-mcp-env-server-'))
    const credentialsPath = join(dir, 'agent.json')
    const originalCredentials = process.env.HAVEN_CREDENTIALS
    await writeFile(credentialsPath, JSON.stringify({
      api_key: 'sk_agent_env',
      api_url: baseUrl,
      delegate_key: `0x${'22'.repeat(32)}`,
    }))
    await chmod(credentialsPath, 0o600)

    try {
      process.env.HAVEN_CREDENTIALS = credentialsPath
      const server = await createHavenMcpServer({ skipConsent: true, nodeVersion: SUPPORTED_NODE })

      expect(readToolByName(server as any, 'haven_get_agent')).toBeDefined()
    } finally {
      if (originalCredentials === undefined) {
        delete process.env.HAVEN_CREDENTIALS
      } else {
        process.env.HAVEN_CREDENTIALS = originalCredentials
      }
    }
  })

  it('clears the X-Haven-MCP-Tool header after dispatch so later calls are not mis-attributed', async () => {
    const captured: CapturedRequest[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const headers: Record<string, string> = {}
      const raw = init?.headers
      if (raw && typeof raw === 'object' && !(raw instanceof Headers)) {
        for (const [k, v] of Object.entries(raw as Record<string, string>)) {
          headers[k.toLowerCase()] = v
        }
      }
      captured.push({ url: String(url), headers })
      return jsonResponse({})
    })

    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl })
    const server = buildMcpServer(haven)
    const tool = readToolByName(server as any, 'haven_get_agent')
    await tool.handler({})

    // Direct call outside the dispatch wrapper must not carry the header.
    await haven.getAgent()

    const havenCalls = captured.filter((c) => c.url.startsWith(baseUrl))
    expect(havenCalls.length).toBeGreaterThanOrEqual(2)
    expect(havenCalls[0].headers['x-haven-mcp-tool']).toBe('haven_get_agent')
    expect(havenCalls[havenCalls.length - 1].headers['x-haven-mcp-tool']).toBeUndefined()
  })

  it('attributes concurrent tool dispatches to the correct tool name without cross-talk', async () => {
    // Regression for PR #176 review P1: a previous implementation mutated
    // shared client state to set the header, so two overlapping dispatches
    // could overwrite each other and produce mis-attributed audit rows.
    // The current implementation uses AsyncLocalStorage; this test exercises
    // two dispatches whose fetch calls *interleave* to prove the contexts
    // stay isolated.
    let release1: () => void = () => {}
    const gate1 = new Promise<void>((r) => { release1 = r })

    const captured: Array<{ tool: string | undefined; gate: 'first' | 'second' }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const headers: Record<string, string> = {}
      const raw = init?.headers
      if (raw && typeof raw === 'object' && !(raw instanceof Headers)) {
        for (const [k, v] of Object.entries(raw as Record<string, string>)) {
          headers[k.toLowerCase()] = v
        }
      }
      const tool = headers['x-haven-mcp-tool']
      if (tool === 'haven_get_agent') {
        // Park this request until the second dispatch has started.
        await gate1
        captured.push({ tool, gate: 'first' })
      } else if (tool === 'haven_get_allowances') {
        captured.push({ tool, gate: 'second' })
        // Let the first request proceed only after we've recorded the second.
        release1()
      }
      return jsonResponse({})
    })

    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl })
    const server = buildMcpServer(haven)
    const first = readToolByName(server as any, 'haven_get_agent')
    const second = readToolByName(server as any, 'haven_get_allowances')

    const firstP = first.handler({})
    // Let the first dispatch reach the gated fetch before we kick off the second.
    await Promise.resolve()
    const secondP = second.handler({})
    await Promise.all([firstP, secondP])

    expect(captured).toContainEqual({ tool: 'haven_get_agent', gate: 'first' })
    expect(captured).toContainEqual({ tool: 'haven_get_allowances', gate: 'second' })
    // Each captured row's tool name matches the dispatch — no cross-talk.
    for (const row of captured) {
      expect(row.tool).toBe(row.gate === 'first' ? 'haven_get_agent' : 'haven_get_allowances')
    }
  })
})

describe('local MCP instructions', () => {
  it('advertises the local critical-path instructions at initialize', async () => {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl })
    const server = buildMcpServer(haven)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const instructions = client.getInstructions()
    expect(instructions).toBe(MCP_INSTRUCTIONS)
    expect(instructions).toContain('haven_get_agent')
    expect(instructions).toContain('haven_discover_tools')
    expect(instructions).toContain('haven_pay_mcp_tool')
    expect(instructions).toContain('haven_pay_x402')
    // #5256: a plain-HTTP catalogue entry is quoted, then paid from the quote,
    // and an example body is replaced before the quote.
    const flat = String(instructions).replace(/\s+/g, ' ')
    expect(flat).toContain(
      'For a plain-HTTP catalogue entry call haven_quote_x402, read the price, then haven_pay_x402_quote with the quote unchanged.',
    )
    expect(flat).toContain('Values named in example_arguments are the merchant\'s example: keep the fields and put in what the user asked for BEFORE you quote')
    expect(flat).toContain('haven_pay_x402 pays any other x402 paywall in one call.')
    // #2101: the instructions must NOT tell a model to branch on
    // `pending_approval`. No live rail mints it (410 on the legacy rail per
    // #1986; 403/502 at prepare on the delegation rail; `approval_requests`
    // dropped by #2055), so the old line sent agents to wait for an approval
    // that never arrives. The replacement states the decline and the general
    // unrecognised-status stop rule instead.
    expect(instructions).not.toContain('pending_approval')
    expect(instructions).toContain('declined before any money moves')
    expect(instructions).toContain('holds no approval queue')
    expect(instructions).toContain('any status you do not')
    // Local: signs in-process, no separate signer namespace to describe.
    expect(instructions).not.toContain('mcp__haven-signer__')
    expect(instructions).not.toContain('payment_id')

    await client.close()
    await server.close()
  })

  it('never carries a version literal in the local instructions (drift guard)', () => {
    // A protocol name like x402 is allowed — it never drifts. A semver-shaped
    // literal or the package's own version constant would.
    expect(MCP_INSTRUCTIONS).not.toMatch(/\d+\.\d+\.\d+/)
    expect(MCP_INSTRUCTIONS).not.toContain(MCP_VERSION)
  })
})

describe('resolveHavenClient chainRpcs — HAVEN_RPC_URL_<chainId> (#3996)', () => {
  // Same fixture key node-version.test.ts uses: a well-formed delegate key, so
  // the constructor derives a delegate address without any network.
  const DELEGATE_KEY = '0x59c6995e998f97a5a0044966f094538eac3f95e63a6c4ed67f298b7c89c86d38'

  const savedRpcEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (/^HAVEN_RPC_URL_/.test(key)) {
        savedRpcEnv[key] = process.env[key]
        delete process.env[key]
      }
    }
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(savedRpcEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  const resolveChainRpcs = async (): Promise<Record<number, string>> => {
    const { client } = await resolveHavenClient({
      credentials: { apiKey: 'sk_test', delegateKey: DELEGATE_KEY },
      nodeVersion: SUPPORTED_NODE,
    })
    // `chainRpcs` is private readonly on HavenClient (client.ts:248). The
    // #3996 acceptance criteria offer a cast or a narrow SDK accessor; the
    // cast, because #3996 forbids touching the SDK.
    return (client as unknown as { chainRpcs: Record<number, string> }).chainRpcs
  }

  it('puts an entry in chainRpcs for every HAVEN_RPC_URL_<chainId> set, trimmed', async () => {
    process.env.HAVEN_RPC_URL_8453 = 'https://mainnet.base.example'
    process.env.HAVEN_RPC_URL_84532 = '  https://sepolia.base.example  '

    await expect(resolveChainRpcs()).resolves.toEqual({
      8453: 'https://mainnet.base.example',
      84532: 'https://sepolia.base.example',
    })
  })

  it('ignores a suffix that is not a positive integer and an empty value', async () => {
    process.env.HAVEN_RPC_URL_NOT_A_CHAIN = 'https://ignored.example'
    process.env.HAVEN_RPC_URL_0 = 'https://zero.example'
    process.env.HAVEN_RPC_URL_1e2 = 'https://exponent.example'
    process.env.HAVEN_RPC_URL_8453 = '   '

    await expect(resolveChainRpcs()).resolves.toEqual({})
  })

  it('constructs the client with no chainRpcs key when the variable is unset (today)', async () => {
    // No HAVEN_RPC_URL_* in the environment. The spread omits `chainRpcs`
    // entirely, so the SDK default (`?? {}`) applies exactly as before #3996.
    await expect(resolveChainRpcs()).resolves.toEqual({})
  })
})
