/**
 * Direct unit tests for the connect-agent flow logic (#989) — no modal render.
 *
 * The rail-awareness branch (#1069/#1070: `account_type` decides delegation
 * vs legacy approval) broke live with ZERO coverage because it could only be
 * exercised by rendering a 2000-line component. These tests pin it at the
 * hook level.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  SAFE,
  mockUseAuth,
  mockUseSafeDetails,
  mockUseAccountOperationGate,
  mockUseAgentConnectionSetupStatus,
  mockUsePublicClient,
  mockUseActiveSigner,
  mockApiPost,
  mockUseAccount,
  mockSwitchChain,
} = vi.hoisted(() => ({
  SAFE: {
    id: 'safe-1',
    name: 'Operating wallet',
    account_address: '0x1111111111111111111111111111111111111111',
    chain_id: 100,
    is_default: true,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  mockUseAuth: vi.fn(),
  mockUseSafeDetails: vi.fn(),
  mockUseAccountOperationGate: vi.fn(),
  mockUseAgentConnectionSetupStatus: vi.fn(),
  mockUsePublicClient: vi.fn(),
  mockUseActiveSigner: vi.fn(),
  mockApiPost: vi.fn(),
  mockUseAccount: vi.fn(),
  mockSwitchChain: vi.fn(),
}))

vi.mock('wagmi', () => ({
  usePublicClient: (args: unknown) => mockUsePublicClient(args),
  useAccount: () => mockUseAccount(),
  useSwitchChain: () => ({ switchChain: mockSwitchChain, isPending: false }),
}))

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}))

vi.mock('@/hooks/useSafeDetails', () => ({
  useSafeDetails: (accountAddress: string | null, options: unknown) => mockUseSafeDetails(accountAddress, options),
}))

vi.mock('@/hooks/useAccountOperationGate', () => ({
  useAccountOperationGate: (args: unknown) => mockUseAccountOperationGate(args),
}))

vi.mock('@/hooks/useAgentConnectionSetupStatus', () => ({
  useAgentConnectionSetupStatus: (setupId: string | null, options: unknown) =>
    mockUseAgentConnectionSetupStatus(setupId, options),
}))

vi.mock('@/lib/api', () => ({
  api: {
    post: (...args: unknown[]) => mockApiPost(...args),
    get: vi.fn(),
  },
  getResolvedApiBaseUrl: () => 'https://api.haven.example',
}))

vi.mock('@/lib/signer', () => ({
  useActiveSigner: (args: unknown) => mockUseActiveSigner(args),
}))

vi.mock('@/hooks/useEscapeToClose', () => ({
  useEscapeToClose: vi.fn(),
}))

import {
  headerSubtitle,
  installIsReadyForApproval,
  railBudgetRules,
  resolveConnectStepView,
  runtimeIsConfigured,
  useAgentConnectionSetup,
  buildManualCredentialEnv,
  buildManualCredentialPrompt,
} from '@/hooks/useAgentConnectionSetup'

const CONFIGURED_INSTALL = {
  runtime_mcp_mode: 'local_stdio',
  hosted_mcp_configured: false,
  local_signer_configured: true,
  local_mcp_configured: true,
  credential_files_written: true,
  local_mcp_acknowledged: true,
  activation_command_available: false,
  restart_required: true,
  probe_result: 'local_stdio_mcp_ready',
}

function connectedSetupStatus(overrides: Record<string, unknown> = {}) {
  return {
    setup_id: 'setup-1',
    agent_id: 'agent-1',
    status: 'connected_local',
    expires_at: '2099-01-01T00:00:00.000Z',
    agent: { name: 'Research Agent', description: null },
    haven_wallet: {
      id: SAFE.id,
      name: SAFE.name,
      address: SAFE.account_address,
      chain_id: 100,
      network: 'Gnosis',
    },
    agent_budget: [],
    delegate_address: '0x3333333333333333333333333333333333333333',
    install_status: CONFIGURED_INSTALL,
    approval: { status: 'pending_approval', account_tx_hash: null, tx_hash: null },
    ...overrides,
  }
}

describe('railBudgetRules (#1073)', () => {
  // #2413 dropped this helper's rail parameter: no legacy account reaches the
  // connect modal, so the "legacy never fills its slots" half had no reachable
  // input and its two cases went with it.
  it('setup takes exactly ONE budget', () => {
    expect(railBudgetRules(0).budgetSlotsFull).toBe(false)
    expect(railBudgetRules(1).budgetSlotsFull).toBe(true)
  })

  it('does not offer a One-time (0) reset period', () => {
    const { resetPeriodOptions } = railBudgetRules(0)
    expect(resetPeriodOptions.some((period) => period.value === 0)).toBe(false)
    expect(resetPeriodOptions.length).toBeGreaterThan(0)
  })
})

describe('resolveConnectStepView (#2413: no rail branch left)', () => {
  const readyStatuses = ['connected_local', 'awaiting_wallet_approval'] as const

  it.each(readyStatuses)(
    'a DELEGATION account gets the in-modal budget approval on %s — never the legacy wallet step',
    (status) => {
      const view = resolveConnectStepView({
        visibleStatus: status,
        installStatus: CONFIGURED_INSTALL,
        agentId: 'agent-1',
      })
      expect(view).toEqual({ kind: 'delegation_approval', agentId: 'agent-1' })
    },
  )

  it('a delegation account without agent_id yet keeps finalizing — never routed away (#1073)', () => {
    const view = resolveConnectStepView({
      visibleStatus: 'connected_local',
      installStatus: CONFIGURED_INSTALL,
      agentId: null,
    })
    expect(view).toEqual({ kind: 'finalizing_local' })
  })

  it('an install error still reaches the approval step', () => {
    const erroredInstall = {
      ...CONFIGURED_INSTALL,
      local_mcp_configured: false,
      local_mcp_acknowledged: false,
      error_code: 'local_mcp_runtime_install_failed',
    }
    expect(
      resolveConnectStepView({
        visibleStatus: 'connected_local',
        installStatus: erroredInstall,
        agentId: 'agent-1',
      }),
    ).toEqual({ kind: 'delegation_approval', agentId: 'agent-1' })
  })

  it('a manual credential fallback reaches the approval step without pretending its runtime was configured (#2472)', () => {
    const manualFallbackInstall = {
      ...CONFIGURED_INSTALL,
      hosted_mcp_configured: false,
      local_signer_configured: false,
      local_mcp_configured: false,
      local_mcp_acknowledged: false,
      manual_credential_fallback: true,
    }

    expect(runtimeIsConfigured(manualFallbackInstall)).toBe(false)
    expect(installIsReadyForApproval(manualFallbackInstall)).toBe(true)
    expect(
      resolveConnectStepView({
        visibleStatus: 'connected_local',
        installStatus: manualFallbackInstall,
        agentId: 'agent-1',
      }),
    ).toEqual({ kind: 'delegation_approval', agentId: 'agent-1' })
  })

  it('connected_local without a configured runtime or error stays finalizing', () => {
    const view = resolveConnectStepView({
      visibleStatus: 'connected_local',
      installStatus: { ...CONFIGURED_INSTALL, local_mcp_configured: false, local_mcp_acknowledged: false },
      agentId: 'agent-1',
    })
    expect(view).toEqual({ kind: 'finalizing_local' })
  })

  it('maps the simple statuses one-to-one', () => {
    const base = {
      installStatus: CONFIGURED_INSTALL,
      agentId: 'agent-1',
    }
    expect(resolveConnectStepView({ ...base, visibleStatus: 'awaiting_connection' })).toEqual({ kind: 'waiting_for_connector' })
    // `approval_in_progress` and `proposed` were the legacy wallet-approval
    // states; #2413 removed their mapping with the rail that produced them.
    expect(resolveConnectStepView({ ...base, visibleStatus: 'active' })).toEqual({ kind: 'active' })
    expect(resolveConnectStepView({ ...base, visibleStatus: 'expired' })).toEqual({ kind: 'expired' })
    expect(resolveConnectStepView({ ...base, visibleStatus: 'cancelled' })).toEqual({ kind: 'cancelled' })
    expect(resolveConnectStepView({ ...base, visibleStatus: 'failed' })).toEqual({ kind: 'failed' })
    expect(resolveConnectStepView({ ...base, visibleStatus: 'something_new' })).toEqual({ kind: 'unknown_status' })
    expect(resolveConnectStepView({ ...base, visibleStatus: undefined })).toBeNull()
  })
})

describe('manual credential renderings (#2482)', () => {
  const input = {
    apiKey: 'sk_agent_render_test',
    delegatePrivateKey: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    delegateAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    apiBaseUrl: 'https://api.haven.example',
    hostedMcpUrl: 'https://mcp.haven.example',
  }

  it('builds the .env block as the five HAVEN_* lines the SDK reads, values verbatim', () => {
    const env = buildManualCredentialEnv(input)
    expect(env.split('\n')).toEqual([
      'HAVEN_API_KEY=sk_agent_render_test',
      'HAVEN_DELEGATE_KEY=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'HAVEN_DELEGATE_ADDRESS=0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      'HAVEN_API_URL=https://api.haven.example',
      'HAVEN_MCP_URL=https://mcp.haven.example',
    ])
  })

  it('carries the SAME five values in the prose prompt — no information is dropped (#2482)', () => {
    const prompt = buildManualCredentialPrompt({
      agentName: 'Research Agent',
      havenWallet: 'Operating wallet on Gnosis',
      budgets: ['10 USDC every day'],
      ...input,
    })
    for (const line of buildManualCredentialEnv(input).split('\n')) {
      expect(prompt).toContain(line)
    }
    expect(prompt).toContain('Manual Haven credential for Research Agent')
  })
})

describe('resume from a hand-off link (#2522)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ user: { accounts: [SAFE] } })
    mockUseSafeDetails.mockReturnValue({ details: null, loading: false, error: null })
    mockUseAccountOperationGate.mockReturnValue({ kind: 'ready' })
    mockUsePublicClient.mockReturnValue({})
    mockUseAccount.mockReturnValue({ address: undefined, chain: undefined })
    mockUseActiveSigner.mockReturnValue({ type: 'eoa', address: '0x2222222222222222222222222222222222222222', walletClient: {} })
    mockUseAgentConnectionSetupStatus.mockReturnValue({
      data: connectedSetupStatus(),
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
  })

  const RESUME_ID = '11111111-2222-3333-4444-555555555555'

  function renderResumed(resumeSetupId: string | null) {
    return renderHook(() =>
      useAgentConnectionSetup({
        open: true,
        onClose: vi.fn(),
        accountAddress: SAFE.account_address,
        accountId: SAFE.id,
        resumeSetupId,
      }),
    )
  }

  it('opens ON the connect step, not at "name your agent"', () => {
    // The whole point of the link: the human arrives at the step that needs
    // them, not at the top of a wizard for a setup that already exists.
    const { result } = renderResumed(RESUME_ID)
    expect(result.current.step).toBe('connect')
    expect(result.current.resumed).toBe(true)
  })

  it('still opens at details with no resume id — the ordinary flow is unchanged', () => {
    const { result } = renderResumed(null)
    expect(result.current.step).toBe('details')
    expect(result.current.resumed).toBe(false)
  })

  it('polls the resumed setup id', () => {
    renderResumed(RESUME_ID)
    expect(mockUseAgentConnectionSetupStatus).toHaveBeenCalledWith(
      RESUME_ID,
      expect.objectContaining({ enabled: true }),
    )
  })

  it('does not poll, and stays at details, when no id was handed over', () => {
    // Positive control for the assertion above: if the hook polled regardless,
    // the `enabled: true` expectation would pass on a broken wiring too.
    renderResumed(null)
    expect(mockUseAgentConnectionSetupStatus).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ enabled: false }),
    )
  })

  it('renders the step each setup status calls for', () => {
    // The three the issue names, resolved through the real mapper.
    expect(
      resolveConnectStepView({ visibleStatus: 'awaiting_connection', installStatus: undefined, agentId: null }),
    ).toEqual({ kind: 'waiting_for_connector' })
    expect(
      resolveConnectStepView({ visibleStatus: 'awaiting_wallet_approval', installStatus: CONFIGURED_INSTALL, agentId: 'agent-1' }),
    ).toEqual({ kind: 'delegation_approval', agentId: 'agent-1' })
    expect(
      resolveConnectStepView({ visibleStatus: 'active', installStatus: CONFIGURED_INSTALL, agentId: 'agent-1' }),
    ).toEqual({ kind: 'active' })
  })

  it('surfaces a foreign or unknown id as an error rather than an empty wait', () => {
    mockUseAgentConnectionSetupStatus.mockReturnValue({
      data: null,
      loading: false,
      error: 'Setup not found',
      refetch: vi.fn(),
    })
    const { result } = renderResumed(RESUME_ID)
    expect(result.current.statusError).toBe('Setup not found')
    // No status means no view to render — never a waiting screen that waits
    // for a setup this owner does not have.
    expect(result.current.connectView).toBeNull()
  })
})

describe('useAgentConnectionSetup — rail awareness without rendering the modal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ user: { accounts: [SAFE] } })
    mockUseSafeDetails.mockReturnValue({
      details: { address: SAFE.account_address, threshold: 1, owners: ['0x2222222222222222222222222222222222222222'] },
      loading: false,
      error: null,
    })
    mockUseAccountOperationGate.mockReturnValue({ kind: 'ready' })
    mockUsePublicClient.mockReturnValue({})
    mockUseAccount.mockReturnValue({ address: undefined, chain: undefined })
    mockUseActiveSigner.mockReturnValue({ type: 'eoa', address: '0x2222222222222222222222222222222222222222', walletClient: {} })
    mockUseAgentConnectionSetupStatus.mockReturnValue({
      data: connectedSetupStatus(),
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
    mockApiPost.mockResolvedValue({
      setup_id: 'setup-1',
      status: 'awaiting_connection',
      setup_token: 'hv_setup_abc',
      expires_at: '2099-01-01T00:00:00.000Z',
      connector_command: 'npx -y @haven_ai/connect@latest --setup hv_setup_abc',
      setup_prompt: 'prompt',
    })
  })

  function renderFlow() {
    return renderHook(() =>
      useAgentConnectionSetup({
        open: true,
        onClose: vi.fn(),
        accountAddress: SAFE.account_address,
        accountId: SAFE.id,
      }),
    )
  }

  // #2413 removed `isDelegationAccount` from the flow: every account the API
  // returns is on the delegation rail, so the flag had one value. What this
  // case pins is the outcome it was a proxy for — setup reaches the in-modal
  // budget approval — which is still falsifiable.
  it('drives the delegation approval view (#1070)', async () => {
    mockUseAuth.mockReturnValue({
      user: { accounts: [{ ...SAFE, account_type: 'delegator_hybrid' }] },
    })
    const { result } = renderFlow()

    await act(async () => {
      await result.current.handleCreateSetup()
    })

    expect(result.current.step).toBe('connect')
    expect(result.current.connectView).toEqual({ kind: 'delegation_approval', agentId: 'agent-1' })
  })

  describe('the latched prompt-copied flag (#3832)', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    beforeEach(() => {
      writeText.mockClear()
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    })

    it('stays set when a later copy of something else overwrites `copied`', async () => {
      const { result } = renderFlow()
      await act(async () => {
        await result.current.handleCreateSetup()
      })
      expect(result.current.promptCopied).toBe(false)
      await act(async () => {
        await result.current.copyText('prompt', 'prompt')
      })
      expect(result.current.promptCopied).toBe(true)
      await act(async () => {
        await result.current.copyText('command', 'npx …')
      })
      expect(result.current.copied).toBe('command')
      expect(result.current.promptCopied).toBe(true)
    })

    it('is cleared by "Create a new setup": the new prompt starts uncopied', async () => {
      // The clipboard still holds the OLD prompt, with a dead setup token —
      // the new setup's row 1 must ask for a fresh copy.
      const { result } = renderFlow()
      await act(async () => {
        await result.current.handleCreateSetup()
      })
      await act(async () => {
        await result.current.copyText('prompt', 'prompt')
      })
      expect(result.current.promptCopied).toBe(true)
      act(() => result.current.restartFromPolicy({ clearCancelled: true }))
      expect(result.current.promptCopied).toBe(false)
      expect(result.current.copied).toBeNull()
      mockApiPost.mockResolvedValueOnce({
        setup_id: 'setup-2',
        status: 'awaiting_connection',
        setup_token: 'hv_setup_def',
        expires_at: '2099-01-01T00:00:00.000Z',
        connector_command: 'npx -y @haven_ai/connect@latest --setup hv_setup_def',
        setup_prompt: 'prompt 2',
      })
      await act(async () => {
        await result.current.handleCreateSetup()
      })
      expect(result.current.setup?.setup_id).toBe('setup-2')
      expect(result.current.promptCopied).toBe(false)
    })

    it('does not latch when there is no clipboard API — nothing was copied', async () => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      const { result } = renderFlow()
      await act(async () => {
        await result.current.handleCreateSetup()
      })
      await act(async () => {
        await result.current.copyText('prompt', 'prompt')
      })
      expect(result.current.promptCopied).toBe(false)
    })

    it('does not latch when the clipboard write rejects — nothing was copied (#4573)', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
        configurable: true,
      })
      const { result } = renderFlow()
      await act(async () => {
        await result.current.handleCreateSetup()
      })
      await act(async () => {
        await result.current.copyText('prompt', 'prompt')
      })
      // The step advances only on a copy that actually happened.
      expect(result.current.promptCopied).toBe(false)
      expect(result.current.copied).toBeNull()
    })
  })

  it('flags a connected-but-wrong-chain wallet instead of treating it as absent (#1070)', () => {
    // Connected to Base (8453) while the approval needs Gnosis (100):
    // useActiveSigner returns null, so without the explicit detection the gate
    // would read as "no wallet" and offer a dead connect button.
    mockUseAccount.mockReturnValue({ address: '0x2222222222222222222222222222222222222222', chain: { id: 8453 } })
    mockUseActiveSigner.mockReturnValue(null)
    const { result } = renderFlow()

    expect(result.current.isWrongChain).toBe(true)
    expect(result.current.approvalChainName).not.toBe('the required network')
  })

  it('a generated manual credential keeps the budget-approval step reachable when acknowledged (#2482/#2472/#2475)', async () => {
    // The #2472/#2475 wiring: registering with connector_version
    // 'browser-manual-fallback' is what the backend turns into
    // install_status.manual_credential_fallback — the marker that lets this
    // path reach the same owner-signed budget approval as every other.
    mockUseAgentConnectionSetupStatus.mockReturnValue({
      data: connectedSetupStatus({
        install_status: {
          ...CONFIGURED_INSTALL,
          hosted_mcp_configured: false,
          local_signer_configured: false,
          local_mcp_configured: false,
          local_mcp_acknowledged: false,
          manual_credential_fallback: true,
        },
      }),
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
    mockApiPost.mockImplementation(async (path: string) => {
      if (path === '/agent-connection-setups/resolve') {
        return {
          agent: { name: 'Research Agent', description: null },
          haven_wallet: {
            id: SAFE.id,
            name: SAFE.name,
            address: SAFE.account_address,
            chain_id: 100,
            network: 'Gnosis',
          },
          agent_budget: [],
          challenge: { id: 'challenge-1', message: 'Sign to prove control of this delegate address' },
          hosted_mcp_url: 'https://mcp.haven.example',
        }
      }
      if (path === '/agent-connection-setups/register') {
        return {
          setup_id: 'setup-1',
          agent_id: 'agent-1',
          status: 'connected_local',
          delegate_address: '0x3333333333333333333333333333333333333333',
          hosted_mcp_url: 'https://mcp.haven.example',
        }
      }
      return {
        setup_id: 'setup-1',
        status: 'awaiting_connection',
        setup_token: 'hv_setup_abc',
        expires_at: '2099-01-01T00:00:00.000Z',
        connector_command: 'npx -y @haven_ai/connect@latest --setup hv_setup_abc',
        setup_prompt: 'prompt',
      }
    })
    const { result } = renderFlow()

    await act(async () => {
      await result.current.handleCreateSetup()
    })
    await act(async () => {
      await result.current.handleCreateManualCredential()
    })

    expect(result.current.manualCredential).not.toBeNull()
    // The generate action still registers with the fallback connector version —
    // removing this line would strand the path before budget approval.
    const registerCall = mockApiPost.mock.calls.find(
      ([path]) => path === '/agent-connection-setups/register',
    )
    expect(registerCall?.[1]).toMatchObject({
      connector_version: 'browser-manual-fallback',
    })
    // While the credential is unacknowledged the screen stays on the waiting
    // view so the user can copy it; acknowledging advances to budget approval.
    expect(result.current.connectView).toEqual({ kind: 'waiting_for_connector' })

    await act(async () => {
      await result.current.handleContinueAfterManualCredential()
    })
    expect(result.current.manualCredentialAcknowledged).toBe(true)
    expect(result.current.connectView).toEqual({ kind: 'delegation_approval', agentId: 'agent-1' })
  })

  it('EXACT, unchanged: the credential prompt handed to the agent states each budget in full (#5195 step 1b)', async () => {
    // The #2472/#2475 wiring: registering with connector_version
    // 'browser-manual-fallback' is what the backend turns into
    // install_status.manual_credential_fallback — the marker that lets this
    // path reach the same owner-signed budget approval as every other.
    mockUseAgentConnectionSetupStatus.mockReturnValue({
      data: connectedSetupStatus({
        install_status: {
          ...CONFIGURED_INSTALL,
          hosted_mcp_configured: false,
          local_signer_configured: false,
          local_mcp_configured: false,
          local_mcp_acknowledged: false,
          manual_credential_fallback: true,
        },
      }),
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
    mockApiPost.mockImplementation(async (path: string) => {
      if (path === '/agent-connection-setups/resolve') {
        return {
          agent: { name: 'Research Agent', description: null },
          haven_wallet: {
            id: SAFE.id,
            name: SAFE.name,
            address: SAFE.account_address,
            chain_id: 100,
            network: 'Gnosis',
          },
          agent_budget: [
            { token_address: '0x' + 'aa'.repeat(20), token_symbol: 'USDC', allowance_amount: '1239999', reset_period_min: 1440 },
            { token_address: '0x' + 'aa'.repeat(20), token_symbol: 'USDC', allowance_amount: '250000000', reset_period_min: 10080 },
          ],
          challenge: { id: 'challenge-1', message: 'Sign to prove control of this delegate address' },
          hosted_mcp_url: 'https://mcp.haven.example',
        }
      }
      if (path === '/agent-connection-setups/register') {
        return {
          setup_id: 'setup-1',
          agent_id: 'agent-1',
          status: 'connected_local',
          delegate_address: '0x3333333333333333333333333333333333333333',
          hosted_mcp_url: 'https://mcp.haven.example',
        }
      }
      return {
        setup_id: 'setup-1',
        status: 'awaiting_connection',
        setup_token: 'hv_setup_abc',
        expires_at: '2099-01-01T00:00:00.000Z',
        connector_command: 'npx -y @haven_ai/connect@latest --setup hv_setup_abc',
        setup_prompt: 'prompt',
      }
    })
    const { result } = renderFlow()

    await act(async () => {
      await result.current.handleCreateSetup()
    })
    await act(async () => {
      await result.current.handleCreateManualCredential()
    })

    // The prompt is read by an agent, not shown as a budget line: the amounts
    // are the allowance helper's exact strings, never the rounded display
    // figures (which would read 1.2399 and pad nothing differently here).
    const prompt = result.current.manualCredential?.prompt ?? ''
    expect(prompt).toContain('1.239999 USDC per day')
    expect(prompt).toContain('250.00 USDC per week')
    expect(prompt).not.toContain('1.2399 USDC')
  })
})

describe('manual credential prompt leak guidance (#3722)', () => {
  // Pause is a Haven-side block and API revoke is a status flip: neither ends
  // a leaked key's on-chain authority, so neither may be offered as the remedy.
  const prompt = buildManualCredentialPrompt({
    agentName: 'Research Agent',
    havenWallet: 'Operating wallet',
    budgets: ['10 USDC every day'],
    apiKey: 'sk_agent_render_test',
    delegatePrivateKey: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    delegateAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    apiBaseUrl: 'https://api.haven.example',
    hostedMcpUrl: 'https://mcp.haven.example',
  })

  it('names the owner-ruled remedies with the real control names', () => {
    expect(prompt).toContain('If this credential may have leaked, open the agent in Haven and choose Replace signing key')
    expect(prompt).toContain('use Stop budget on the agent’s budget, or Remove agent… to end every budget')
    expect(prompt).toContain('Pausing only blocks payments through Haven; the budget stays live on-chain.')
  })

  it('discloses that ending the budget does not recover funds already in the agent wallet', () => {
    expect(prompt).toContain('also controls any funds already in the agent wallet; ending the budget does not recover them')
  })

  it('never offers pause or revoke as the leak remedy', () => {
    expect(prompt).not.toMatch(/pause or revoke/i)
  })
})

describe('headerSubtitle on terminal states', () => {
  it('gives expired, cancelled and failed setups their own line, never the in-progress one', () => {
    const inProgress = headerSubtitle('connect', 'waiting_for_connector')
    for (const status of ['expired', 'cancelled', 'failed']) {
      expect(headerSubtitle('connect', status)).not.toBe(inProgress)
    }
    expect(headerSubtitle('connect', 'failed')).toBe('This setup could not finish')
  })
})

/**
 * #4710: "Start again" reopens the flow on step 1 with the old setup's name,
 * budget and wallet. Both opt-in checkboxes start false — `GET /:setupId`
 * does not return them, and both are opt-in on any new connect — and the flow
 * opens at the first step, not the waiting screen, so both are on screen
 * before a new prompt exists.
 */
describe('prefill for "Start again" (#4710)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ user: { accounts: [SAFE] } })
    mockUseSafeDetails.mockReturnValue({ details: null, loading: false, error: null })
    mockUseAccountOperationGate.mockReturnValue({ kind: 'ready' })
    mockUsePublicClient.mockReturnValue({})
    mockUseAccount.mockReturnValue({ address: undefined, chain: undefined })
    mockUseActiveSigner.mockReturnValue({
      type: 'eoa',
      address: '0x2222222222222222222222222222222222222222',
      walletClient: {},
    })
    mockUseAgentConnectionSetupStatus.mockReturnValue({
      data: null,
      loading: false,
      error: null,
      awaitingConnectionStage: 'starting',
      refetch: vi.fn(),
    })
  })

  const PREFILL = {
    name: 'Research agent',
    description: 'Pays for research APIs',
    accountId: SAFE.id,
    amount: '10',
    resetPeriodMin: 1440,
  }

  function renderPrefilled() {
    return renderHook(() =>
      useAgentConnectionSetup({
        open: true,
        onClose: vi.fn(),
        prefill: PREFILL,
      }),
    )
  }

  it('seeds the name, description, wallet and budget and opens on step 1', () => {
    const { result } = renderPrefilled()
    expect(result.current.step).toBe('details')
    expect(result.current.name).toBe('Research agent')
    expect(result.current.description).toBe('Pays for research APIs')
    expect(result.current.selectedAccountId).toBe(SAFE.id)
    expect(result.current.addAmount).toBe('10')
    expect(result.current.addReset).toBe(1440)
  })

  it('leaves both opt-in checkboxes off', () => {
    const { result } = renderPrefilled()
    expect(result.current.issuePassport).toBe(false)
    expect(result.current.localMcp).toBe(false)
  })

  it('does not seed anything without a prefill — the ordinary flow is unchanged', () => {
    const { result } = renderHook(() =>
      useAgentConnectionSetup({ open: true, onClose: vi.fn() }),
    )
    expect(result.current.step).toBe('details')
    expect(result.current.name).toBe('')
    expect(result.current.addAmount).toBe('')
  })
})
