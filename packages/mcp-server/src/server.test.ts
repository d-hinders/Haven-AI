import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { HavenClient, HavenSigningError } from '@haven_ai/sdk'
import { HOSTED_CONTRACT_FINGERPRINT } from './contract-fingerprint.js'
import {
  buildHostedMcpServer,
  createHostedHavenClient,
  HOSTED_INSTRUCTIONS,
  HOSTED_SERVER_VERSION,
} from './server.js'
import { toolSchemas } from './tools.js'

describe('createHostedHavenClient', () => {
  it('builds a keyless client (no delegate address, no signing path)', () => {
    const client = createHostedHavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    expect(client.delegateAddress).toBeUndefined()
  })

  it('cannot sign — api key alone is identity, not authority', () => {
    const client = createHostedHavenClient({ apiKey: 'sk_agent_test' })
    // No delegate key => the signing path throws, so an api-key-only caller
    // can never move funds without an edge signature.
    expect(() => client.sign('0x' + '11'.repeat(32))).toThrow(HavenSigningError)
  })
})

describe('buildHostedMcpServer', () => {
  it('connects over a transport and lists the keyless tool set', async () => {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name).sort()

    expect(names).toEqual(
      [
        'haven_discover_tools',
        'haven_get_agent',
        'haven_get_allowances',
        'haven_check_funds',
        'haven_get_payment_status',
        'haven_get_resume_state',
        'haven_list_receipts',
        'haven_verify_receipt',
        'haven_get_receipt',
        'haven_complete_mcp_tool',
        'haven_settle_mcp_tool',
        'haven_pay',
        'haven_pay_mcp_tool',
        'haven_quote_mcp_tool',
        'haven_prepare_catalog_purchase',
        'haven_quote_catalog_purchase',
        'haven_pay_x402_quote',
        'haven_quote_x402',
        'haven_report_x402_outcome',
        'haven_report_delivery_quality',
        'haven_report_settlement_evidence',
        'haven_resume_x402_payment',
        'haven_send',
        'haven_submit',
        'haven_submit_catalog_entry',
        'haven_sweep_delegate',
        'haven_open_task_budget',
        'haven_close_task_budget',
        'haven_get_task_budget',
      ].sort(),
    )

    await client.close()
    await server.close()
  })

  it('publishes allowance routing guidance for budget questions', async () => {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const { tools } = await client.listTools()
    const allowances = tools.find((tool) => tool.name === 'haven_get_allowances')
    const pay = tools.find((tool) => tool.name === 'haven_pay')
    const payX402Quote = tools.find((tool) => tool.name === 'haven_pay_x402_quote')
    const receipts = tools.find((tool) => tool.name === 'haven_list_receipts')

    expect(allowances?.description?.toLowerCase()).toContain('what can i spend')
    expect(allowances?.description?.toLowerCase()).toContain('remaining budget')
    expect(pay?.description?.toLowerCase()).toContain('use haven_get_allowances instead')
    expect(payX402Quote?.description?.toLowerCase()).toContain('haven_get_allowances')
    expect(receipts?.description?.toLowerCase()).toContain('use the allowance tool instead')

    await client.close()
    await server.close()
  })

  it('states the no-user-cap convention on every cap-taking surface (#1548)', async () => {
    // "Buy X" with no stated ceiling is the COMMON case, and the cap is
    // required — without a documented convention every agent improvises its
    // own number (a live run produced ~6x the price from a private
    // heuristic). The convention: quote first, cap at the live quoted amount;
    // a price rise then refuses safely and the agent re-confirms. This test
    // pins that the convention lives in FULL on the instructions (the single
    // home after the slim-descriptions pass), while each cap-taking tool's
    // description keeps a compact pointer to it, so an agent that reads
    // either surface behaves the same way.
    expect(HOSTED_INSTRUCTIONS).toContain('When the user stated NO cap')
    expect(HOSTED_INSTRUCTIONS).toContain('cap at the live quoted amount')
    expect(HOSTED_INSTRUCTIONS).toContain('Never invent headroom')
    // The failure mode is safe-by-construction, and the instructions say so.
    expect(HOSTED_INSTRUCTIONS).toMatch(/re-quote and confirm/i)
    expect(HOSTED_INSTRUCTIONS).not.toContain('moves nothing')
    expect(HOSTED_INSTRUCTIONS).toMatch(/haven_get_payment_status after the payment window and re-quote only if unsettled/)

    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const { tools } = await client.listTools()
    const byName = new Map(tools.map((tool) => [tool.name, tool.description ?? '']))

    for (const tool of ['haven_prepare_catalog_purchase', 'haven_pay_mcp_tool']) {
      const description = byName.get(tool) ?? ''
      expect(description).toContain('no user-stated cap')
      expect(description).toContain('cap at the quoted amount')
    }
    // The quote tool is the convention's first step, so it names its role.
    expect(byName.get('haven_quote_catalog_purchase')).toContain('the user stated no cap')

    await client.close()
    await server.close()
  })

  it('instructs the agent to branch on the signer version-mismatch refusal (#1155, #1547)', async () => {
    // The prompt half of payment skew detection. #1155 told agents to compare
    // the emitted version against the signer's initialize handshake — which
    // most agent harnesses cannot read (#1547): the observed behaviour was
    // agents "checking" by re-reading instruction prose. The signer already
    // refuses incompatible versions machine-readably (code / supported_versions
    // / received_version / fallback, #1309), so the documented protocol is now
    // sign-and-branch-on-refusal. After the slim-descriptions pass (#1591) the
    // protocol lives ONCE, on the hosted instructions — descriptions no longer
    // repeat it, and must never regress to the inspect-initialize advice.
    expect(HOSTED_INSTRUCTIONS).toContain('version-mismatch')
    expect(HOSTED_INSTRUCTIONS).toContain('supported_versions')
    expect(HOSTED_INSTRUCTIONS).toContain('npx -y @haven_ai/connect@latest --doctor')
    expect(HOSTED_INSTRUCTIONS).not.toMatch(/advertises at initialize/)

    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const { tools } = await client.listTools()
    const byName = new Map(tools.map((tool) => [tool.name, tool.description ?? '']))

    // #1547: no description tells the agent to inspect the signer's MCP
    // initialize result — most harnesses cannot see it. Scanned across ALL
    // descriptions so the advice cannot sneak back onto any surface.
    for (const [, description] of byName) {
      expect(description).not.toMatch(/advertises at initialize/)
    }

    // Resume re-enters signing and carries no version of its own — the signer
    // restart it already anticipates is exactly when the installed signer can
    // have changed, and the signing-time refusal is where that surfaces.
    const resume = byName.get('haven_resume_x402_payment') ?? ''
    expect(resume).toContain('an incompatible signer refuses at signing time')

    await client.close()
    await server.close()
  })

  it('names the routable fallback trigger for a direct-payment refusal, never the round-1 conflated text (#3495 review round 2, S1 pin)', () => {
    // The trigger is two distinct shapes: any refusal carrying fallback:
    // 'typed_data_b64' (a current signer's own transport failure, malformed
    // body, or a 404 on an older backend), or SIGN_CONTEXT_REFUSED with
    // sign_context_unavailable from a signer predating #3271. Round 1's text
    // conflated these into one wrong trigger ("a current signer's own
    // transport-failure fallback" attached to the sign_context_unavailable
    // case, which a current signer never actually answers with).
    expect(HOSTED_INSTRUCTIONS).toContain("fallback: 'typed_data_b64'")
    expect(HOSTED_INSTRUCTIONS).not.toMatch(/current signer.{0,2}s own transport-failure/)
  })

  it('the served haven_pay description names both direct-payment refusal triggers (#3495 review round 3)', async () => {
    const { toolDescriptions } = await import('./tools.js')
    expect(toolDescriptions.haven_pay).toContain("fallback: 'typed_data_b64'")
    expect(toolDescriptions.haven_pay).toContain('sign_context_unavailable')
  })

  it('puts the server-name and several-pairs rules where Claude Code still reads them (#3738)', () => {
    // Claude Code truncates server instructions at about 2,048 characters; a
    // rule past the cut is invisible to it. Both rules must START before 2,000
    // and the several-pairs rule must END before it, so the whole of it is read.
    const namedPair = HOSTED_INSTRUCTIONS.indexOf('If yours differ')
    const severalPairs = HOSTED_INSTRUCTIONS.indexOf('When more than one Haven pair is configured')
    const ruleEnd = HOSTED_INSTRUCTIONS.indexOf('switch to the signer whose identity matches.')
    expect(namedPair).toBeGreaterThan(-1)
    expect(namedPair).toBeLessThan(2000)
    expect(severalPairs).toBeGreaterThan(-1)
    expect(severalPairs).toBeLessThan(2000)
    expect(ruleEnd).toBeGreaterThan(severalPairs)
    expect(ruleEnd).toBeLessThan(2000)
    // (a) ask which agent, (b) the pair mapping, (c) identity by agent id.
    expect(HOSTED_INSTRUCTIONS).toContain('ask before any payment tool')
    expect(HOSTED_INSTRUCTIONS).toContain('haven-<slug>\nwith haven-signer-<slug>, bare haven with haven-signer, Codex haven with\nhaven_signer')
    expect(HOSTED_INSTRUCTIONS).toContain('haven_get_agent returns id and\ndelegateAddress')
    expect(HOSTED_INSTRUCTIONS).toContain('compare the delegate address alone\nwhen a signer has no recorded agent id')
  })

  it('keeps x402 next-tool guidance runtime-neutral (bare names in descriptions, naming note on instructions)', async () => {
    // The slim-descriptions pass (#1591) finished what the runtime-neutral
    // naming work (#1588) started: descriptions name next tools by their BARE
    // names (the signer tool comes from the response guidance at run time),
    // and the one place that explains Claude-family mcp__<server>__<tool>
    // namespacing — plus the next_tool_server/next_tool_name resolution for
    // other runtimes — is the hosted instructions.
    expect(HOSTED_INSTRUCTIONS).toContain('mcp__<server>__<tool>')
    expect(HOSTED_INSTRUCTIONS).toContain('next_tool_server')
    expect(HOSTED_INSTRUCTIONS).toContain('next_tool_name')
    // #2550: the field alone is inert — an agent only reaches for the role if
    // the instructions tell it to, and until this landed they told it to
    // resolve via next_tool_server, which is the field that is WRONG on a
    // `--name <slug>` install. Cheap literal guards; nothing interprets prose.
    expect(HOSTED_INSTRUCTIONS).toContain('next_tool_server_role')
    // #3738: a named pair is no longer attributed to `--name` alone (#3737
    // names every new pair by default), so the guard pins the pair shape.
    expect(HOSTED_INSTRUCTIONS).toContain('haven-<slug> + haven-signer-<slug>')
    expect(HOSTED_INSTRUCTIONS).not.toContain('--name <slug>')

    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const { tools } = await client.listTools()
    const byName = new Map(tools.map((tool) => [tool.name, tool.description ?? '']))

    // No description hardcodes a Claude-family namespace — that would be
    // wrong verbatim on every non-Claude runtime (the #1588 lesson).
    for (const [name, description] of byName) {
      expect(description, `description of ${name} hardcodes an mcp__ namespace`).not.toContain(
        'mcp__',
      )
    }

    // The chain itself still travels on the descriptions, by bare name.
    expect(byName.get('haven_quote_x402')).toContain('haven_pay_x402_quote')
    expect(byName.get('haven_pay_x402_quote')).toContain('expires_at')
    // #2291: this line used to read as "the quote path names its header tool".
    // It still passes on the substring, but the sentence around it now says the
    // OPPOSITE — do NOT call that tool on this path, because the one-shot
    // returns the header inline. Asserted as the negation it now is, so the
    // test cannot go on passing for a reason it no longer means.
    expect(byName.get('haven_pay_x402_quote')).toContain('do NOT call haven_x402_sign_header')
    expect(byName.get('haven_pay_x402_quote')).toContain('payment_header')
    expect(byName.get('haven_pay_mcp_tool')).toContain('haven_settle_mcp_tool')
    expect(byName.get('haven_pay_mcp_tool')).toContain('expires_at')
    expect(byName.get('haven_pay_mcp_tool')).toContain('signer_compatibility')
    expect(byName.get('haven_submit')).toContain('haven_x402_sign_header')
    // Same inversion on the resume path (#2290 wrote the contradictory order
    // here; #2291 corrects it): the header comes from the one-shot's result.
    expect(byName.get('haven_resume_x402_payment')).toContain(
      'Do NOT pass its x402_binding to',
    )
    expect(byName.get('haven_settle_mcp_tool')).toContain('no further Haven tool is needed')
    expect(byName.get('haven_complete_mcp_tool')).toContain('no further Haven tool is needed')
    // A refused erc7710 settle is verify-then-act: the merchant may already
    // have redeemed its single-use authorization, so "nothing moved,
    // re-quote" could pay twice. Complete has no erc7710 path at all.
    for (const name of ['haven_settle_mcp_tool', 'haven_complete_mcp_tool']) {
      expect(byName.get(name)).not.toMatch(/nothing moved|re-quote instead/)
      expect(byName.get(name)).toContain('haven_sweep_delegate')
    }
    expect(byName.get('haven_settle_mcp_tool')).toMatch(
      /erc7710: nothing to sweep — check haven_get_payment_status after the window; re-quote only if unsettled/,
    )
    expect(byName.get('haven_complete_mcp_tool')).toContain('erc7710 settles via haven_settle_mcp_tool')

    await client.close()
    await server.close()
  })

  it('advertises the hosted critical-path instructions at initialize', async () => {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const instructions = client.getInstructions()
    expect(instructions).toBe(HOSTED_INSTRUCTIONS)
    expect(instructions).toContain('haven_get_agent')
    expect(instructions).toContain('haven_prepare_catalog_purchase')
    expect(instructions).toContain('haven_quote_mcp_tool')
    expect(instructions).toContain('haven_quote_catalog_purchase')
    expect(instructions).toContain('max_amount')
    expect(instructions).toContain('next_action')
    expect(instructions).toContain('next_tool')
    expect(instructions).toContain('next_arguments')
    expect(instructions).toContain('payment_id')
    // #2101: the instructions must NOT tell a model to branch on
    // `pending_approval`. No live rail mints it (410 on the legacy rail per
    // #1986; 403/502 at prepare on the delegation rail; `approval_requests`
    // dropped by #2055), so the old line sent agents to wait for an approval
    // that never arrives. The replacement states the decline and the general
    // unrecognised-status stop rule instead.
    expect(instructions).not.toContain('pending_approval')
    expect(instructions).toContain('declined before any money moves')
    expect(instructions).toContain('holds no approval queue')
    expect(instructions).toContain('any status you do not recognise')
    expect(instructions).toContain('safe_to_continue')
    expect(instructions).toContain('never holds keys')

    await client.close()
    await server.close()
  })

  it('never carries a version literal in the hosted instructions (drift guard)', () => {
    // Nothing in HOSTED_INSTRUCTIONS should need a version bump to stay true —
    // if it does, that content belongs in a per-tool description instead.
    // A protocol name like x402 is allowed — it never drifts. A semver-shaped
    // literal or the package's own version constant would.
    expect(HOSTED_INSTRUCTIONS).not.toMatch(/\d+\.\d+\.\d+/)
    expect(HOSTED_INSTRUCTIONS).not.toContain(HOSTED_SERVER_VERSION)
  })

  // #3253: the plain-HTTP x402 path had header rules but no sequence, and an
  // agent spent most of a run working it out. Cheap literal and ordering
  // guards over the one paragraph that names it; nothing interprets prose.
  describe('plain-HTTP x402 happy path (#3253)', () => {
    const paragraph =
      HOSTED_INSTRUCTIONS.split('\n\n').find((p) => p.startsWith('For a plain-HTTP x402 merchant')) ?? ''
    const eip3009Start = paragraph.indexOf('EIP-3009 (funding leg):')
    const erc7710Start = paragraph.indexOf('erc7710: haven_sign,')
    const eip3009 = paragraph.slice(eip3009Start, erc7710Start)
    const erc7710 = paragraph.slice(erc7710Start)
    const order = (text: string, names: string[]) => names.map((name) => text.indexOf(name))

    it('names the quote → pay handoff with url: request_url, never resource_url', () => {
      expect(paragraph).not.toBe('')
      expect(paragraph).toContain('haven_quote_x402, then haven_pay_x402_quote')
      // #3739: the handoff is request mode now — the quote's next_arguments,
      // never a copied payment_required (changed on purpose, not weakened).
      expect(paragraph).toContain("next_arguments { url, method, headers, body, max_amount_human } and no")
      expect(paragraph).toContain('Haven fetches the challenge itself, so never copy it')
      expect(paragraph).not.toContain('{ payment_required, url: request_url')
      // #3097: passing the merchant's declared resource_url as url was the downgrade.
      expect(HOSTED_INSTRUCTIONS).not.toMatch(/url:\s*resource_url/)
    })

    it('EIP-3009 branch: haven_sign_x402 → haven_submit → retry → ends in haven_report_x402_outcome', () => {
      expect(eip3009Start).toBeGreaterThanOrEqual(0)
      expect(erc7710Start).toBeGreaterThan(eip3009Start)
      const idx = order(eip3009, ['haven_sign_x402', 'haven_submit', 'payment_header', 'haven_report_x402_outcome'])
      expect(idx.every((i) => i >= 0)).toBe(true)
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
      // The chain ENDS in the report: no other tool is named after it.
      const tools = eip3009.match(/haven_\w+/g) ?? []
      expect(tools.at(-1)).toBe('haven_report_x402_outcome')
    })

    it('erc7710 branch: haven_sign → haven_submit with settlement_scheme erc7710, PAYMENT-SIGNATURE only, no report', () => {
      expect(erc7710Start).toBeGreaterThanOrEqual(0)
      const idx = order(erc7710, ['haven_sign,', 'haven_submit', 'settlement_scheme "erc7710"', 'PAYMENT-SIGNATURE'])
      expect(idx.every((i) => i >= 0)).toBe(true)
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
      expect(erc7710).toContain('then record the merchant\'s settlement with')
      expect(erc7710).toContain('haven_report_settlement_evidence')
      expect(erc7710).not.toContain('haven_report_x402_outcome')
      expect(paragraph).toContain('The outcome report is EIP-3009-only.')
    })

    it('keeps the #2292 perimeter: the agent retries the merchant, not Haven', () => {
      expect(eip3009).toContain('retry the merchant yourself')
      expect(erc7710).toContain('retry the merchant yourself')
    })
  })

  it('states the session bootstrap without a serial "first, every session" requirement (#3253)', () => {
    expect(HOSTED_INSTRUCTIONS).not.toContain('first, every session')
    expect(HOSTED_INSTRUCTIONS).not.toMatch(/haven_get_agent\s+first/)
    expect(HOSTED_INSTRUCTIONS).toContain('Call haven_get_agent at the start of every session')
    expect(HOSTED_INSTRUCTIONS).toContain('When catalog discovery is needed, haven_discover_tools can run in')
  })

  it('names only tools that exist on the hosted registry or the local signer (#3253)', async () => {
    const { toolSchemas: signerSchemas } = await import('@haven_ai/signer')
    const known = new Set([...Object.keys(toolSchemas), ...Object.keys(signerSchemas)])
    // Two haven_* tokens are not tools: the npm scope (@haven_ai/…) and Codex's
    // signer config key (haven_signer).
    const notTools = new Set(['haven_ai', 'haven_signer'])
    const named = [...new Set(HOSTED_INSTRUCTIONS.match(/\bhaven_[a-z0-9_]+/g) ?? [])].filter(
      (name) => !notTools.has(name),
    )
    // Positive control: the instrument sees the tools the new paragraph names.
    expect(named).toEqual(expect.arrayContaining(['haven_quote_x402', 'haven_sign', 'haven_report_x402_outcome']))
    expect(named.filter((name) => !known.has(name))).toEqual([])
  })
})

// ── #2282: the mcp_transport case mismatch at the protocol boundary ──────────

describe('mcp_transport at the MCP protocol boundary (#2282)', () => {
  async function connectHosted() {
    const haven = new HavenClient({ apiKey: 'sk_agent_test', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    return { client, server }
  }

  it('advertises snake_case with additionalProperties: false on both settle-leg tools', async () => {
    const { client, server } = await connectHosted()
    const { tools } = await client.listTools()

    for (const name of ['haven_settle_mcp_tool', 'haven_complete_mcp_tool']) {
      const schema = tools.find((tool) => tool.name === name)!.inputSchema as {
        properties: Record<string, any>
      }
      const transport = schema.properties.mcp_transport
      expect(transport.required).toEqual(['handshake_required', 'source'])
      expect(transport.additionalProperties).toBe(false)
      expect(Object.keys(transport.properties)).toEqual(['handshake_required', 'source'])
    }

    await client.close()
    await server.close()
  })

  it('refuses the SDK camelCase shape with a message naming the mismatch', async () => {
    // #2282's second hazard: the caller's explicit-context retry must come back
    // as something they can act on. A refusal that only says "handshake_required:
    // Required" is true and useless to a caller holding `handshakeRequired`.
    const { client, server } = await connectHosted()

    const result = (await client.callTool({
      name: 'haven_settle_mcp_tool',
      arguments: {
        payment_id: 'pay_x402',
        signature: '0x' + '11'.repeat(65),
        merchant_url: 'https://merchant.test/mcp',
        tool_name: 'buy_vpn',
        arguments: { plan: 'legacy' },
        mcp_transport: { handshakeRequired: true, source: 'path' },
        payment_header: 'eyJ4IjoxfQ==',
      },
    })) as { isError?: boolean; content: { type: string; text: string }[] }

    expect(result.isError).toBe(true)
    const text = result.content.map((part) => part.text).join('\n')
    expect(text).toContain('handshake_required')
    expect(text).toContain('handshakeRequired')
    expect(text).toContain('snake_case')

    await client.close()
    await server.close()
  })
})

// ── #3816: stale-tool-list detection over the real MCP transport ─────────────

describe('contract fingerprint delivery (#3816)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      async () =>
        ({
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({}),
          text: async () => '{}',
        }) as unknown as Response,
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  async function connectHosted() {
    const haven = new HavenClient({ apiKey: '«reda...…»', baseUrl: 'http://haven.test' })
    const server = buildHostedMcpServer(haven)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'fingerprint-client', version: '0.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    return { client, server }
  }

  it('the stale-tool-list rule is in the instructions, with the hosted-only scope and the carve-out', () => {
    expect(HOSTED_INSTRUCTIONS).toContain('Reconnect or restart the session before continuing')
    expect(HOSTED_INSTRUCTIONS).toContain('never hand-build or reshape a payload')
    expect(HOSTED_INSTRUCTIONS).toContain('the HOSTED')
    // A signer misfit is NOT a stale list — it routes to the upgrade guidance.
    expect(HOSTED_INSTRUCTIONS).toContain('signer skew, not a stale list')
    // The in-flight carve-out: keep the payment, resume, never pay again.
    expect(HOSTED_INSTRUCTIONS).toContain('keep its')
    expect(HOSTED_INSTRUCTIONS).toContain('payment_id')
    expect(HOSTED_INSTRUCTIONS).toContain('haven_get_payment_status')
    expect(HOSTED_INSTRUCTIONS).toContain('haven_resume_x402_payment')
    expect(HOSTED_INSTRUCTIONS).toContain('haven_sweep_delegate')
    expect(HOSTED_INSTRUCTIONS).toContain('Never pay again')
    // Rolling-deploy alternation: reconnect once, then continue and report.
    expect(HOSTED_INSTRUCTIONS).toContain('reconnect once, and if it still')
  })

  it('the stale-list rule allows Haven\'s own next_arguments verbatim and names the remove-and-re-add remedy (#4530)', () => {
    // Owner decision, 2026-10-29 (option 2): a next_arguments Haven returned
    // is always sendable verbatim, even when a key in it is missing from the
    // schema the client loaded — that is not hand-building or reshaping. And
    // when a reconnect or restart does not change the tool list, the remedy
    // is to remove and re-add the hosted MCP server entry.
    //
    // The instructions are a line-wrapped array joined with '\n', so the
    // sentences are asserted on the whitespace-normalized text: a re-wrap is
    // not a wording change, a reworded sentence is.
    const flat = HOSTED_INSTRUCTIONS.replace(/\s+/g, ' ')
    expect(flat).toContain(
      'Sending a next_arguments Haven returned, verbatim, is always allowed, even when a key in it is missing from the schema your client loaded',
    )
    expect(flat).toContain("sending Haven's own arguments unchanged is not hand-building or reshaping")
    expect(flat).toContain(
      'When a reconnect or restart does not change the tool list, remove and re-add the hosted MCP server entry in your client',
    )
  })

  it('the fingerprint in the instructions equals the one on a tool result (transport-level)', async () => {
    const { client, server } = await connectHosted()

    const instructions = client.getInstructions() ?? ''
    const match = instructions.match(/Contract fingerprint ([0-9a-f]{16})/)
    expect(match?.[1]).toBe(HOSTED_CONTRACT_FINGERPRINT)

    // haven_get_agent passes validation with no arguments and is NOT
    // identity-gate-exempt: the 401-stubbed identity read refuses through
    // `toMcpResult`, so the payload is a hosted handler result.
    const result = (await client.callTool({ name: 'haven_get_agent', arguments: {} })) as {
      isError?: boolean
      content: { type: string; text: string }[]
    }
    const payload = JSON.parse(result.content.map((part) => part.text).join('\n')) as {
      success: boolean
      contract_fingerprint: string
      server_version: string
    }
    expect(result.isError).toBe(true)
    expect(payload.contract_fingerprint).toBe(HOSTED_CONTRACT_FINGERPRINT)
    expect(payload.server_version).toBe(HOSTED_SERVER_VERSION)

    await client.close()
    await server.close()
  })

  it('an SDK-generated unknown-tool refusal carries the fingerprint and the stale hint', async () => {
    const { client, server } = await connectHosted()

    const result = (await client.callTool({
      name: 'haven_does_not_exist',
      arguments: {},
    })) as { isError?: boolean; content: { type: string; text: string }[] }
    const text = result.content.map((part) => part.text).join('\n')

    expect(result.isError).toBe(true)
    expect(text).toContain('not found')
    expect(text).toContain(HOSTED_CONTRACT_FINGERPRINT)
    expect(text).toContain('your tool list may be stale')
    expect(text.toLowerCase()).toContain('reconnect or restart the session')

    await client.close()
    await server.close()
  })

  it('an SDK-generated strict-input refusal carries the fingerprint and the stale hint', async () => {
    const { client, server } = await connectHosted()

    const result = (await client.callTool({
      name: 'haven_get_payment_status',
      arguments: { payment_id: 'pay_x', tx_hash: 'stale schema' },
    })) as { isError?: boolean; content: { type: string; text: string }[] }
    const text = result.content.map((part) => part.text).join('\n')

    expect(result.isError).toBe(true)
    expect(text).toContain('tx_hash')
    expect(text).toContain(HOSTED_CONTRACT_FINGERPRINT)
    expect(text).toContain('your tool list may be stale')

    await client.close()
    await server.close()
  })
})
