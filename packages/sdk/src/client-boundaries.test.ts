import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import * as sdk from './index.js'

type ClientShape = {
  publicMethods: string[]
  publicMembers: string[]
  privateMethods: string[]
  localImports: string[]
}

type ClientBoundary = {
  publicMethods: readonly string[]
  publicMembers: readonly string[]
  privateOwnership: Readonly<Record<string, readonly string[]>>
  privateCeilings: Readonly<Record<string, number>>
  privateTotalCeiling: number
  localImports: readonly string[]
}

const boundary: ClientBoundary = {
  publicMethods: [
    'authorizeX402',
    'clientUpdate', // #3303
    'closeSubBudget', // #3506
    'closeTaskBudget', // #3329
    'completeX402MerchantCall',
    'createIntent',
    'createX402Intent',
    'discoverTools',
    'ensureFundingConfirmed',
    'executeTool',
    'fetch',
    'findX402IntentByIdempotencyKey', // #3739
    'getAgent',
    'getAgentSummary',
    'getAllowances',
    'checkFunds',
    'getCatalogEntry',
    'getCatalogSubmissionStatus',
    'getPayment',
    'getPaymentStatus',
    'getPaymentStatusWithPostPurchaseAllowance',
    'getPostPurchaseAllowanceSummary',
    'getReceipt',
    'getResumeState',
    'getTaskBudget', // #3329
    'getTaskBudgetSignContext', // #3329
    'getX402MerchantCallContext',
    'getX402StoredPaymentRequired', // #4872
    'listPendingSubBudgetSignatures', // #3506
    'listReceipts',
    'listReceiptsPage', // #3128
    'listTaskBudgets', // #3329
    'merchantEgress', // #3747
    'openTaskBudget', // #3329
    'pay',
    'payX402Quote',
    'prepareSweep',
    'prepareX402Erc7710',
    'precheckBudget',
    'quoteMcpX402',
    'quoteX402',
    'readCheckoutDetails', // #4872
    'reportDeliveryQuality', // #3770
    'reportSettlementEvidence',
    'reportX402MerchantOutcome',
    'resumeAuthorizedX402',
    'resumeX402Payment',
    'settleX402Erc7710',
    'sign',
    'submitCatalogEntry',
    'submitSignature',
    'submitSweep',
    'submitSubBudget', // #3506
    'submitTaskBudget', // #3329
    'submitX402Erc7710',
    'sweepDelegate',
    'waitForConfirmation',
    'withRequestContext',
  ],
  publicMembers: [
    "async authorizeX402(paymentRequired: X402PaymentRequired, options: X402AuthorizationOptions = {}): Promise<X402Receipt>",
    "async closeSubBudget(id: string): Promise<CloseSubBudgetResult>",
    "async closeTaskBudget(id: string): Promise<CloseTaskBudgetResult>",
    "async completeX402MerchantCall(input: { url: string; init?: RequestInit; paymentId: string; paymentHeader: string; mcpTransport?: X402McpTransport; noFundingLeg?: boolean; paidRequestHeaders?: Record<string, string>; deliveryReference?: string; approvedEndpoint?: string; }): Promise<{ status: number; ok: boolean; body: unknown; settlementTxHash?: string; evidenceOutcome?: EvidenceReportOutcome; settlementEvidenceOutcome?: EvidenceReportOutcome; }>",
    "async createIntent(request: PaymentRequest): Promise<PaymentIntent>",
    "async createX402Intent(paymentRequired: X402PaymentRequired, options: X402AuthorizationOptions = {}): Promise<X402Intent>",
    "async discoverTools(options: { category?: string; search?: string; rail?: 'x402' | 'mpp'; verified?: 'any' | 'verified' | 'operator'; } = {}): Promise<HavenCatalogEntry[]>",
    "async ensureFundingConfirmed(paymentId: string, fundingTxHash?: string): Promise<void>",
    "async executeTool(toolName: string, input: Record<string, unknown>): Promise<Record<string, unknown>>",
    "async fetch(url: string, init?: RequestInit, options: X402AuthorizationOptions = {}): Promise<Response>",
    "async findX402IntentByIdempotencyKey(key: string): Promise<X402IntentByKey | null>", // #3739
    "async getAgent(): Promise<HavenAgent>",
    "async getAgentSummary(): Promise<HavenAgentSummary>",
    "async getAllowances(): Promise<HavenAllowanceSummary>",
    "async checkFunds(input: { token: string; amountAtomic: string; }): Promise<HavenBalanceCoverage>",
    "async getCatalogEntry(id: string): Promise<HavenCatalogEntry>",
    "async getCatalogSubmissionStatus(id: string): Promise<{ id: string; status: 'submitted' | 'ownership_verified' | 'verified_payable' | 'failed' | 'delisted'; instructions?: { expires_at: string; well_known: { url: string; content: string; instruction: string; }; dns_txt: { name: string; value: string; instruction: string; }; } | null; }>",
    "async getPayment(paymentId: string): Promise<PaymentResult>",
    "async getPaymentStatus(paymentId: string): Promise<PaymentStatusResult>",
    "async getPaymentStatusWithPostPurchaseAllowance(paymentId: string): Promise<PaymentStatusResult & { allowance?: PostPurchaseAllowanceSummary | null; warnings?: AgentPaymentWarning[]; }>",
    "async getPostPurchaseAllowanceSummary(paymentId: string): Promise<{ allowance: PostPurchaseAllowanceSummary | null; warnings: AgentPaymentWarning[]; payment: PaymentStatusResult | null; }>",
    "async getReceipt(paymentId: string): Promise<{ receipt: PaymentReceipt; verification: ReceiptVerification; }>",
    "async getResumeState(paymentId: string): Promise<PaymentResumeState>",
    "async getTaskBudget(id: string): Promise<HavenTaskBudget>",
    "async getTaskBudgetSignContext(id: string): Promise<TaskBudgetSignContext>",
    "async getX402MerchantCallContext(paymentId: string): Promise<X402MerchantCallContext>",
    "async getX402StoredPaymentRequired(paymentId: string): Promise<X402PaymentRequired | null>", // #4872: the hosted haven_submit reads the stored checkout-details request
    "async readCheckoutDetails(): Promise<CheckoutDetailsAvailability>", // #4872: the keyless hosted server's read of the agent's own checkout details
    "async listPendingSubBudgetSignatures(): Promise<HavenPendingSubBudgetSignature[]>",
    "async listReceipts(options: { limit?: number; } = {}): Promise<HavenPaymentReceipt[]>",
    "async listReceiptsPage(options: { limit?: number; cursor?: string; compact?: boolean; } = {}): Promise<HavenPaymentReceiptsPage>", // #3423 compact
    "async listTaskBudgets(options: { status?: 'open' | 'all'; } = {}): Promise<HavenTaskBudget[]>",
    "async openTaskBudget(request: { tokenAddress?: string; maxAmountAtomic: string; ttlSeconds: number; recipientAddress?: string; label?: string; }): Promise<OpenTaskBudgetResult>",
    "async pay(request: PaymentRequest): Promise<PaymentResult>",
    "async payX402Quote(quote: X402Quote, options: X402AuthorizationOptions = {}): Promise<Response>",
    "async precheckBudget(input: { chainId?: number; token: string; amountAtomic: string; merchantTo?: string; resourceUrl?: string; idempotencyKey?: string; recordRefusal?: boolean; }): Promise<BudgetPrecheckResult>", // #3492, #3518, #3967
    "async prepareSweep(): Promise<SweepPrepareResponse>",
    // #3329: taskBudgetId added — build the settlement child under an open task budget's own
    // child delegation ([settlement, task, budget]) instead of the agent's budget delegation
    // directly. Forwarded to X402Erc7710.prepare unchanged; the erc7710 authorize body carries it
    // as the same camelCase `taskBudgetId` wire key `/x402` uses everywhere else.
    "async prepareX402Erc7710(paymentRequired: X402PaymentRequired, options: { resourceUrl?: string; delegationRail?: boolean; mcpCallContext?: X402McpCallContext; idempotencyKey?: string; taskBudgetId?: string; subBudgetId?: string; } = {}): Promise<{ paymentId: string; signData: SignData; settlement: Omit<X402Erc7710Settlement, 'paymentHeader'>; }>",
    "async quoteMcpX402(url: string, init?: RequestInit, options: X402AuthorizationOptions = {}): Promise<X402Quote>",
    "async quoteX402(url: string, init?: RequestInit, options: X402AuthorizationOptions = {}): Promise<X402Quote>",
    // #3770: the delivery-quality report — evidence-only, moves no money.
    "async reportDeliveryQuality(input: { paymentId: string; quality: 'ok' | 'unusable' | 'partial'; note?: string; }): Promise<{ payment_id: string; quality: string; note: string | null; updated_at: string; }>",
    "async resumeAuthorizedX402(input: ResumeAuthorizedX402Input): Promise<X402Receipt>",
    "async resumeX402Payment(input: ResumeX402PaymentInput | X402ResumeState): Promise<Response>",
    "async reportX402MerchantOutcome(input: { paymentId: string; outcome: X402MerchantOutcome; merchantStatus: number; merchantBody?: string; deliveryReference?: string; purchaseGroupId?: string; merchantResponse?: Record<string, unknown>; receiptSettlementTxHash?: string; }): Promise<X402MerchantOutcomeReport>",
    "async reportSettlementEvidence(paymentId: string, settlementTxHash: string, options: { paymentHeader?: string; } = {}): Promise<EvidenceReportOutcome>", // #4061 paymentHeader
    "async settleX402Erc7710(paymentRequired: X402PaymentRequired, options: { resourceUrl?: string; } = {}): Promise<X402Erc7710Settlement>",
    "async submitCatalogEntry(resourceUrl: string, options: { website?: string; } = {}): Promise<HavenCatalogSubmission>",
    "async submitSignature(paymentId: string, signature: string): Promise<{ status: string; txHash?: string; }>",
    "async submitSweep(authorization: SweepAuthorization, signature: string): Promise<SweepSubmitResponse>",
    "async submitSubBudget(id: string, signature: string): Promise<SubmitSubBudgetResult>",
    "async submitTaskBudget(id: string, signature: string): Promise<SubmitTaskBudgetResult>",
    "async submitX402Erc7710(paymentId: string, signature: string): Promise<string>",
    "async sweepDelegate(): Promise<SweepResult>",
    "async waitForConfirmation(paymentId: string): Promise<PaymentResult>",
    "clientUpdate(): HavenClientUpdate | undefined",
    "constructor(config: HavenClientConfig)",
    "get merchantEgress(): MerchantEgressPolicy | undefined", // #3747
    "readonly delegateAddress: string | undefined",
    "sign(hash: string): string",
    "withRequestContext<T>(headers: Record<string, string>, fn: () => Promise<T>): Promise<T>",
  ],
  privateOwnership: {
    'haven-http-status': [
      'get',
      'post',
      'throwIfNonSignableAuthorizationState',
    ],
    'local-signing': ['signForData'],
    // #5207: the chain decision the pay methods make before selecting — the
    // gate that keeps a single-network challenge free of an agent read, and
    // the read itself (which swallows a failure into the unknown case).
    'x402-chain-decision': ['chainDecisionNeeded', 'readAgentForChain'],
  },
  // These are ratchets, not targets. When an extraction removes ownership
  // from HavenClient, lower the matching ceiling in the same change. Never
  // raise one to accommodate a new responsibility on the facade.
  privateCeilings: {
    'haven-http-status': 3,
    'local-signing': 1,
    'x402-chain-decision': 2,
  },
  privateTotalCeiling: 6,
  localImports: [
    './account-reads.js',
    './client-checkout-details.js', // #4872: the checkout-details answer decided before authorisation and attached to the paid retry
    './client-identity.js', // #3303: the HavenClientUpdate type clientUpdate() returns
    './client-tax-declaration.js', // #3427: the buyer tax declaration resolution the paid EIP-3009 retry attaches
    './delegate-sweep.js',
    './direct-payment-guard.js', // #3283: the signing-surface allowlist signForData runs
    './haven-api-transport.js',
    './mcp-merchant-transport.js',
    './merchant-answer.js', // #4120: the shared post-funding merchant-answer decision both paths consume
    './merchant-completion.js',
    './merchant-egress.js', // #3747
    './payment-mappers.js',
    './payment-state.js',
    './payment-status-message.js', // #4808: the settlement-evidence message replacement executeTool applies
    './receipt.js',
    './signer.js',
    './sweep.js',
    './tool-adapter.js',
    './types.js',
    './userop-binding.js',
    './x402-chain.js', // #5207: the chain decision the pay methods make before selecting
    './x402-erc7710.js',
    './x402-funding-leg.js',
    './x402-protocol.js',
    './x402.js',
  ],
}

const printer = ts.createPrinter({ removeComments: true })

function printNode(node: ts.Node, sourceFile: ts.SourceFile): string {
  return printer
    .printNode(ts.EmitHint.Unspecified, node, sourceFile)
    .replace(/\s+/g, ' ')
    .trim()
}

function memberName(member: ts.NamedDeclaration, sourceFile: ts.SourceFile): string {
  if (!member.name || !ts.isIdentifier(member.name)) {
    throw new Error(
      `HavenClient has an unsupported computed member: ${member.name?.getText(sourceFile) ?? '<unnamed>'}`,
    )
  }
  return member.name.text
}

function parameterContract(parameter: ts.ParameterDeclaration, sourceFile: ts.SourceFile): string {
  return [
    parameter.dotDotDotToken ? '...' : '',
    printNode(parameter.name, sourceFile),
    parameter.questionToken ? '?' : '',
    parameter.type ? `: ${printNode(parameter.type, sourceFile)}` : '',
    parameter.initializer ? ` = ${printNode(parameter.initializer, sourceFile)}` : '',
  ].join('')
}

function publicMemberContract(
  member: ts.ClassElement,
  sourceFile: ts.SourceFile,
): string | undefined {
  if (ts.isConstructorDeclaration(member)) {
    return `constructor(${member.parameters.map((parameter) => parameterContract(parameter, sourceFile)).join(', ')})`
  }
  if (ts.isMethodDeclaration(member)) {
    const staticModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
    ) ? 'static ' : ''
    const asyncModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
    ) ? 'async ' : ''
    const typeParameters = member.typeParameters?.length
      ? `<${member.typeParameters.map((parameter) => printNode(parameter, sourceFile)).join(', ')}>`
      : ''
    const parameters = member.parameters
      .map((parameter) => parameterContract(parameter, sourceFile))
      .join(', ')
    const returnType = member.type ? `: ${printNode(member.type, sourceFile)}` : ''
    return `${staticModifier}${asyncModifier}${memberName(member, sourceFile)}${typeParameters}(${parameters})${returnType}`
  }
  if (ts.isPropertyDeclaration(member)) {
    const staticModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
    ) ? 'static ' : ''
    const readonlyModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword,
    ) ? 'readonly ' : ''
    const optional = member.questionToken ? '?' : ''
    const type = member.type ? `: ${printNode(member.type, sourceFile)}` : ': <inferred>'
    return `${staticModifier}${readonlyModifier}${memberName(member, sourceFile)}${optional}${type}`
  }
  if (ts.isGetAccessorDeclaration(member)) {
    const staticModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
    ) ? 'static ' : ''
    const returnType = member.type ? `: ${printNode(member.type, sourceFile)}` : ': <inferred>'
    return `${staticModifier}get ${memberName(member, sourceFile)}()${returnType}`
  }
  if (ts.isSetAccessorDeclaration(member)) {
    const staticModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
    ) ? 'static ' : ''
    return `${staticModifier}set ${memberName(member, sourceFile)}(${member.parameters
      .map((parameter) => parameterContract(parameter, sourceFile))
      .join(', ')})`
  }
  return undefined
}

function analyzeClientSource(source: string): ClientShape {
  const sourceFile = ts.createSourceFile(
    'client.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const clients = sourceFile.statements.filter(
    (statement): statement is ts.ClassDeclaration =>
      ts.isClassDeclaration(statement) && statement.name?.text === 'HavenClient',
  )
  if (clients.length !== 1) {
    throw new Error(`Expected exactly one HavenClient class, found ${clients.length}`)
  }
  const client = clients[0]
  const exported = client.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  if (!exported) throw new Error('HavenClient must remain exported')

  const publicMethods: string[] = []
  const publicMembers: string[] = []
  const privateMethods: string[] = []
  for (const member of client.members) {
    const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined
    const isPrivate = modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword,
    )
    const isProtected = modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ProtectedKeyword,
    )
    if (isProtected) {
      throw new Error(`HavenClient must not declare protected member ${memberName(member as ts.NamedDeclaration, sourceFile)}`)
    }
    const callableProperty = ts.isPropertyDeclaration(member) && (
      (member.initializer != null && ts.isArrowFunction(member.initializer)) ||
      (member.initializer != null && ts.isFunctionExpression(member.initializer)) ||
      (member.type != null && ts.isFunctionTypeNode(member.type))
    )
    const owned = ts.isMethodDeclaration(member) ||
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member) ||
      callableProperty
    if (owned && !ts.isConstructorDeclaration(member)) {
      const name = memberName(member as ts.NamedDeclaration, sourceFile)
      ;(isPrivate ? privateMethods : publicMethods).push(name)
    }
    if (!isPrivate) {
      const contract = publicMemberContract(member, sourceFile)
      if (contract) publicMembers.push(contract)
    }
  }

  const localImports = sourceFile.statements
    .filter(ts.isImportDeclaration)
    .map((declaration) => declaration.moduleSpecifier)
    .filter(ts.isStringLiteral)
    .map((specifier) => specifier.text)
    .filter((specifier) => specifier.startsWith('.'))

  return {
    publicMethods: [...new Set(publicMethods)].sort(),
    publicMembers: [...new Set(publicMembers)].sort(),
    privateMethods: [...new Set(privateMethods)].sort(),
    localImports: [...new Set(localImports)].sort(),
  }
}

function interfaceContracts(source: string, interfaceName: string): string[] {
  const sourceFile = ts.createSourceFile(
    'types.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const declarations = sourceFile.statements.filter(
    (statement): statement is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(statement) && statement.name.text === interfaceName,
  )
  if (declarations.length !== 1) {
    throw new Error(`Expected exactly one ${interfaceName} interface, found ${declarations.length}`)
  }
  return declarations[0].members.map((member) => {
    if (!ts.isPropertySignature(member) || !member.name || !ts.isIdentifier(member.name)) {
      throw new Error(`${interfaceName} must contain only named property signatures`)
    }
    const readonlyModifier = member.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword,
    ) ? 'readonly ' : ''
    const optional = member.questionToken ? '?' : ''
    const type = member.type ? printNode(member.type, sourceFile) : '<inferred>'
    return `${readonlyModifier}${member.name.text}${optional}: ${type}`
  }).sort()
}

function typeOnlyExportNames(source: string): string[] {
  const sourceFile = ts.createSourceFile(
    'index.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  return sourceFile.statements
    .filter(ts.isExportDeclaration)
    .flatMap((declaration) => {
      if (!declaration.exportClause || !ts.isNamedExports(declaration.exportClause)) return []
      return declaration.exportClause.elements
        .filter((specifier) => declaration.isTypeOnly || specifier.isTypeOnly)
        .map((specifier) => specifier.name.text)
    })
    .sort()
}

function validateBoundary(shape: ClientShape, contract: ClientBoundary): void {
  expect(shape.publicMethods, 'public HavenClient method surface changed').toEqual(
    [...contract.publicMethods].sort(),
  )
  expect(shape.publicMembers, 'public HavenClient declaration contract changed').toEqual(
    [...contract.publicMembers].sort(),
  )
  expect(shape.localImports, 'HavenClient local dependency fan-in changed').toEqual(
    [...contract.localImports].sort(),
  )

  const ownership = Object.entries(contract.privateOwnership)
  const ownedMethods = ownership.flatMap(([, methods]) => methods)
  expect(new Set(ownedMethods).size, 'a private method has more than one owner').toBe(
    ownedMethods.length,
  )
  expect([...ownedMethods].sort(), 'private HavenClient ownership manifest changed').toEqual(
    shape.privateMethods,
  )
  expect(Object.keys(contract.privateCeilings).sort(), 'every ownership bucket needs a ratchet').toEqual(
    ownership.map(([owner]) => owner).sort(),
  )

  for (const [owner, methods] of ownership) {
    expect(
      methods.length,
      `${owner} grew; extract the responsibility instead of raising its ceiling`,
    ).toBe(contract.privateCeilings[owner])
  }
  expect(
    ownedMethods.length,
    'HavenClient private responsibility total grew; extract instead of raising the ceiling',
  ).toBe(contract.privateTotalCeiling)
}

describe('HavenClient structural boundary', () => {
  it('pins the package runtime export surface', () => {
    expect(Object.keys(sdk).sort()).toEqual([
      // #2523: the agent-onboarding guidance. These eight sentences (#2528
      // added the wiring-collision relay) are the
      // rules the backend's setup prompt states to an agent AND the ones the
      // `/for-agents.md` runbook repeats; exported so both read one string
      // rather than two copies that can disagree in front of an agent.
      // #2533 adds a ninth member of the same family for a different audience:
      // AGENT_README_SECTION_MD is not a rule stated TO a connected agent but
      // the entry that redirects one which has no account yet, carried
      // verbatim by all five published READMEs and the repo README.
      // #2535 adds AGENT_ONBOARDING_PROMPT: not a sentence but a whole prompt,
      // and a THIRD audience again — the signed-in user's agent, before any
      // setup exists. It reuses two of the sentences above verbatim rather than
      // restating them, which is why it belongs in this family and not beside
      // the runbook: same rules, different reader, one source.
      'AGENT_APPROVAL_RELAY_JSON_SENTENCE',
      'AGENT_APPROVAL_RELAY_PROSE_SENTENCE',
      // #5207: the two chain-refusal codes, now published from the SDK so the
      // hosted tools, the local @haven_ai/mcp tools and the SDK client answer
      // with the same strings.
      'AGENT_CHAIN_REFUSAL_CODES',
      'AGENT_COMMAND_MODIFICATION_SENTENCE',
      'AGENT_JSON_MODE_SENTENCE',
      'AGENT_LOCAL_KEY_SENTENCE',
      'AGENT_NETWORK_ACCESS_SENTENCE',
      'AGENT_ONBOARDING_PROMPT',
      'AGENT_PAYMENT_FAILURE_CODE_VALUES',
      'AGENT_PAYMENT_NEXT_ACTION_VALUES',
      'AGENT_PAYMENT_PHASE_VALUES',
      'AGENT_PAYMENT_RAIL_VALUES',
      'AGENT_README_SECTION_MD',
      'AGENT_SECRET_HYGIENE_SENTENCE',
      'AGENT_WIRING_COLLISION_RELAY_SENTENCE',
      'AgentPaymentFailureCode',
      'AgentPaymentFailureCodeDescriptions',
      'AgentPaymentFailureCodeSchema',
      'AgentPaymentNextAction',
      'AgentPaymentNextActionDescriptions',
      'AgentPaymentNextActionSchema',
      'AgentPaymentPhase',
      'AgentPaymentPhaseDescriptions',
      'AgentPaymentPhaseSchema',
      'AgentPaymentRail',
      'AgentPaymentRailDescriptions',
      'AgentPaymentRailSchema',
      'AgentPaymentWarningCode',
      'CHECKOUT_DETAILS_BUDGET_BYTES', // #4872
      'CHECKOUT_DETAILS_EXTENSION', // #4872
      'CHECKOUT_DETAIL_FIELDS', // #4872
      'CONNECTOR_PACKAGE_NAME',
      // #1756: the ONE confirmation deadline the payment poller and the
      // delegate sweep share. Public so a consumer reading `unconfirmed` can
      // see how long the SDK waited before saying so.
      'CheckoutDetailsUnavailableError', // #4872
      'DEFAULT_CONFIRMATION_TIMEOUT_MS',
      'DEFAULT_NEXT_TOOL_BY_ACTION', // #3101
      'DIRECT_SIGN_CONTEXT_VERSION', // #3271
      'DISCOVERY_MAX_BYTES',
      'ENTRY_POINT_V07', // #3271
      'ERC7710_ASSET_TRANSFER_METHOD',
      'FundingConfirmationUnknownError', // #4470
      'FundingRevertedError', // #4470
      'HAVEN_AGENT_RUNBOOK_MD',
      'HAVEN_CLIENT_HEADER', // #3303
      'HAVEN_CONNECTOR_CHANNEL',
      'HAVEN_MINIMUM_NODE_VERSION',
      'HAVEN_PASSPORT_EXTENSION', // #4722
      'HAVEN_SKILL_BODY_MD',
      'HAVEN_SKILL_MD',
      'HEADER_BLOCK_CEILING_BYTES', // #4872
      'HOSTED_DISCOVERY_TIMEOUT_MS', // #3747
      'HOSTED_EGRESS_TIMEOUTS', // #3747
      'HOSTED_MAX_GET_REDIRECTS', // #3747
      'HOSTED_RESPONSE_BYTE_CAPS', // #3747
      'HYBRID_DELEGATOR_DOMAIN_NAME', // #3271
      'HYBRID_DELEGATOR_DOMAIN_VERSION', // #3271
      'HavenApiError',
      'HavenClient',
      'HavenError',
      'HavenInsecureRetryTargetError', // #3097
      'HavenPaymentStateError',
      'HavenSigningError',
      'HavenTimeoutError',
      'HavenTypedDataRefusedError', // #3283
      'HavenUnsupportedSignerVersionError',
      'HavenUserOpBindingError', // #3271
      'HavenZeroSettlementHashError',
      'INSECURE_RETRY_TARGET_CODE', // #3097
      'MAX_SETTLED_CALL_RETRIES', // #5199
      'MAX_SETTLED_CALL_WAIT_SECONDS', // #5199
      'MAX_TASK_BUDGET_TTL_SECONDS', // #3329
      'MERCHANT_CALL_FAILED_ERRORS', // #5199
      'MERCHANT_CALL_FAILED_STATUS', // #5199
      'MERCHANT_CHECK_REFUSED_AFTER_FUNDING_NOTE', // #5198
      'MERCHANT_DISCOVERY_PATHS',
      'MERCHANT_EGRESS_REFUSED_CODE', // #3747
      'MERCHANT_EGRESS_RESPONSE_CAP_CODE', // #3747
      'MERCHANT_SETTLED_NOT_FAILED_ERRORS', // #5199
      'MerchantEgressRefusedError', // #3747
      'MerchantEgressResponseCapError', // #3747
      'MerchantTimeoutError',
      'NEXT_TOOL_SERVER_NAMES', // #3101
      'NEXT_TOOL_SERVER_ROLES', // #3101
      'PACKED_USER_OPERATION_FIELDS', // #3271
      'PASSPORT_CHECK_TIMEOUT_MS', // #4723
      'PASSPORT_RECEIPT_VERSION', // #4723
      'RECEIPT_VERSION',
      'ROOT_AUTHORITY', // #3283
      'SDK_CLIENT_IDENTITY', // #3303
      'SDK_VERSION', // #3303
      'SIGNER_UPDATE_FALLBACK',
      'SIGN_IN_WITH_X_HEADER', // #5199
      'SKILL_FOLDER_NAME',
      'SWEEP_BASE_CHAIN_ID',
      'SWEEP_BASE_SEPOLIA_CHAIN_ID',
      'SWEEP_BASE_SEPOLIA_USDC_ADDRESS',
      'SWEEP_BASE_USDC_ADDRESS',
      'SignerRefusalCode',
      // #3419: the task-budget sign-context version — the same single source
      // the signer derives SUPPORTED_TASK_SIGN_CONTEXT_VERSIONS from and the
      // task-budget handoffs report in signer_compatibility.
      'TASK_SIGN_CONTEXT_VERSION',
      'TRANSFER_WITH_AUTHORIZATION_TYPES',
      'TYPED_DATA_NOT_ALLOWED',
      // #5207: the typed chain refusal (extends HavenApiError, `code` carries
      // X402_NO_OPTION_ON_AGENT_CHAIN / X402_AGENT_CHAIN_UNKNOWN).
      'X402AgentChainError',
      'X402AlreadySettledError',
      'X402Erc7710AlreadySettledError', // #3417
      'X402PaymentHeaderValidationError',
      'X402TaskBudgetMismatchError', // #3392
      'X402UnexpectedStatusError',
      'X402_LEGACY_PAYMENT_HEADER_NAME',
      'X402_MAX_AUTHORIZATION_WINDOW_SECONDS',
      'X402_PAYMENT_HEADER_NAME',
      'X402_PAYMENT_HEADER_NAMES_SENT',
      'X402_PAYMENT_NONCE_TAG', // #3888: the derivation's fixed domain tag
      'X402_PAYMENT_REQUIRED_HEADER_NAME',
      'X402_PAYMENT_RESPONSE_HEADER_NAME',
      'X402_SETTLEMENT_FORWARD_MARGIN_SECONDS',
      'X_CHECKOUT_DETAILS_HEADER', // #4872
      'actualPaidHeaderBlockBytes', // #4872
      'addressFromKey',
      'advertisesHavenPassport', // #4722
      'assertBoundDirectPaymentUserOp', // #3283
      'assertOwnTaskBudgetCloseUserOp', // #3329
      'assertOwnTaskChild', // #3329
      'assertPublicHttpsMerchantUrl', // #3747
      'assertSecureX402RetryTarget', // #3097
      'assertUserOpTypedDataBinding', // #3271
      'buildSweepAuthorizationMessage',
      'buildSweepTypedData',
      'buildX402ExpectedMessage',
      'canonicalizePassportReceipt', // #4723: the ONE canonicalizer (SDK + backend)
      'catalogFundingLegExpected', // #3839
      // #5207: the chain decision itself, published so all three surfaces make
      // it once.
      'challengeOnAgentChain',
      'challengeOnFundedChain',
      'checkPassport', // #4723: fetch-and-verify wrapper
      'checkoutDetailsChallengeUnreadableError', // #5030
      'checkoutDetailsRefusalError', // #4872
      'checkoutDetailsRequestOf', // #4872
      'compareNodeVersions',
      'composeDescription',
      'connectorRerunCommand',
      'connectorSpec',
      'connectorUpgradeCommand', // #3412
      'createNextStepBuilder', // #3101
      'decideCheckoutDetails', // #4872
      'decodeBase64Json',
      'decodeBase64Utf8',
      'defaultNextToolFor', // #3101
      'deriveDelegateAccountAddress', // #3283
      'deriveX402PaymentNonce', // #3888: the settlement-attribution derivation
      'discoverMerchantMcpUrl',
      'encodeBase64Json',
      'encodeBase64Utf8',
      'encodePaymentProof',
      'estimatePaidHeaderBlockBytes', // #4872
      'formatTokenAmount', // #3410
      'hashDelegation', // #3329
      'havenClientIdentity', // #3303
      'havenTools',
      'isConnectorChannel',
      'isErc7710Option',
      'isPackedUserOperationTypedData', // #3271
      'isPublicHttpsMerchantUrl', // #3747
      'isSecureX402RetryTarget', // #3097
      'isSupportedNodeVersion',
      'isSweepableChain',
      'isTaskChildTypedData', // #3329
      'isZeroSettlementTxHash', // #2970
      // #5207: the agent's chain, read the one way every surface reads it.
      'knownAgentChainId',
      'merchantAnswerNotADeliveryFor', // #5241
      'merchantCallFailedAfterSettlementFor', // #5199
      // #5198: the one classifier for a merchant kit check refusal (#5184).
      'merchantCheckRefusalBeforePayment',
      'merchantCheckRefusalFor',
      'merchantCheckRefusalMeaning',
      'merchantSettledAnswerFor', // #5199
      'narrowX402PaymentRequiredToChain', // #5205
      'normalizePaymentRequired',
      'packedUserOperationHash', // #3271
      // #3727: the PAYMENT-RESPONSE decoder the hosted outcome report reuses
      // (transaction only, never payer).
      'parseCheckoutDetailsRequest', // #4872
      'parseMerchantSettlement',
      'parseNextTool', // #3101
      'parsePaymentRequired',
      'parsePaymentRequiredResponse',
      'publicHttpsMerchantUrlRefusal', // #3747
      // #5207: the quote form of the chain decision.
      'quoteOnAgentChain',
      'readBodyCapped', // #3747
      'readCheckoutDetailsAvailability', // #4872
      'readClientUpdate', // #3303
      'readX402ReceiptPayer',
      'renderNextTool', // #3101
      'replaceSettlementEvidenceMessage', // #4808
      'resolveCheckoutDetails', // #4872
      'resolveConnectorChannel',
      'resolveTokenBySymbol', // #3410
      'resolveTokenFromAddress',
      'resolveX402RetryTarget', // #3097
      'retrySettledCall', // #5199
      'sameUrl',
      'selectErc7710PaymentOption',
      'selectPaymentOption',
      'selectStandardPaymentOption',
      'selectX402SettlementScheme',
      'signHash',
      'signUserOpTypedDataForDelegation',
      'signerUpdateFallback',
      'strictMerchantEgressPolicy', // #3747
      'sweepUsdcAddress',
      'sweepUsdcDomain',
      'toStandardPaymentRequirements',
      'toolDescriptions',
      'unsupportedNodeVersionMessage',
      'validateStandardX402PaymentHeader',
      'verifyPassportReceipt', // #4723: the merchant-side pure verifier
      'verifyPassportReceiptSignature', // #4723: the offline signature check
      'verifyPaymentReceipt',
      'verifySettlementChild', // #3283
      'verifySignature',
      'withCheckoutDetailsHeader', // #4872
      'withHavenPassportExtension', // #4722: the one haven-passport merge rule (SDK + backend)
      'withinHeaderBlock', // #4872
      'x402AssetTransferMethod',
      'x402AuthorizationAmount',
      'x402FacilitatorAddresses',
      'x402OptionsOnChain', // #5205
      'x402PayableChainIds', // #5205
      // #3727: the live header-name rule and the ready-made retry headers
      // built from it (barrel and edge).
      'x402PaymentHeaderNamesFor',
      'x402QuoteForChain', // #5205
      'x402RetryHeadersFor',
      // #2361: the shared v2 payment envelope (resource/extensions echoes) —
      // exported so the edge signer builds the same envelope as the SDK's
      // own funding leg instead of a drifting copy.
      'x402V2PaymentEnvelope',
    ])
  })

  it('pins the public constructor option names from the package type contract', () => {
    const source = readFileSync(new URL('./types.ts', import.meta.url), 'utf8')
    expect(interfaceContracts(source, 'HavenClientConfig')).toEqual([
      'apiKey: string',
      'baseUrl?: string',
      'chainRpcs?: Record<number, string>',
      'clientIdentity?: string', // #3303
      'confirmationTimeout?: number',
      'defaultHeaders?: Record<string, string>',
      'delegateKey?: string',
      'merchantEgress?: MerchantEgressPolicy', // #3747
      'merchantTimeout?: number',
      'pollingInterval?: number',
      'requestTimeout?: number',
      'x402Wallet?: string',
    ])
  })

  it('pins type-only exports that are invisible at runtime', () => {
    const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    expect(typeOnlyExportNames(source)).toEqual([
      'AgentNextStep',
      'AgentPaymentEnumSchema',
      'AgentPaymentSummary',
      'AgentPaymentWarning',
      'AgentPurchaseSummary',
      'BudgetPrecheckResult',
      'CatalogFundingLegHint', // #3839
      'CatalogSubmissionAccepted',
      'CheckPassportOptions', // #4723
      'CheckoutAddress', // #4872
      'CheckoutDetailField', // #4872
      'CheckoutDetailsAvailability', // #4872
      'CheckoutDetailsDecision', // #4872
      'CheckoutDetailsRefusalReason', // #4872
      'CheckoutDetailsRefusalStage', // #4872
      'CheckoutDetailsRequest', // #4872
      'CheckoutDetailsValues', // #4872
      'ClaudeTool',
      'EvidenceReportOutcome', // #2970
      'HavenAgent',
      'HavenAgentAllowanceSummary',
      'HavenAgentPassport', // #4721
      'HavenAgentReadiness',
      'HavenAgentSummary',
      'HavenAgentSupersession', // #3772
      'HavenAllowance',
      'HavenAllowanceSummary',
      'HavenApiFailureCause', // #4470
      'HavenBalanceCoverage', // #3126
      'HavenCatalogEntry',
      'HavenCatalogMerchant', // #3078
      'HavenCatalogSubmission',
      'HavenClientConfig',
      'HavenClientUpdate', // #3303
      'HavenListScope',
      'HavenPassportExtensionFields', // #4722
      'HavenPaymentReceipt',
      'HavenPaymentReceiptsPage', // #3128
      'MachinePaymentRail',
      'McpSurface', // #4796
      'MerchantAnswerNotADelivery', // #5241
      'MerchantAnswerNotADeliveryCode', // #5241
      'MerchantCallFailedAfterSettlement', // #5199
      'MerchantCallFailedCode', // #5199
      'MerchantCheckRefusalCode', // #5198
      'MerchantEgressPolicy', // #3747
      'MerchantEgressRefusalReason', // #3747
      'MerchantEgressTimeouts', // #3747
      'MerchantEgressUse', // #3747
      'MerchantSettledAnswer', // #5199
      'MerchantSettledAnswerCode', // #5199
      'NextStep', // #3101
      'NextStepArguments', // #3101
      'NextStepHandoff', // #3101
      'NextStepInput', // #3101
      'NextStepTarget', // #3101
      'NextStepTargets', // #3101
      'NextToolServerRole', // #3101
      'OpenAITool',
      'PassportAnchorState', // #4723
      'PassportCheckReason', // #4723
      'PassportCheckResult', // #4723
      'PassportControlSummary', // #4723
      'PassportReceipt', // #4723
      'PassportReference', // #4723
      'PassportSignatureReason', // #4723
      'PassportSignatureVerification', // #4723
      'PassportStanding', // #4723
      'PassportVerifyBody', // #4723
      'PassportVerifyOptions', // #4723
      'PaymentFee',
      'PaymentIntent',
      'PaymentNextAction',
      'PaymentPhase',
      'PaymentReceipt',
      'PaymentRequest',
      'PaymentResult',
      'PaymentResumeState',
      'PaymentStatus',
      'PaymentStatusResult',
      'PostPurchaseAllowanceSummary',
      'ReceiptVerification',
      'ResumeAuthorizedX402Input',
      'ResumeX402PaymentInput',
      'SettledCallRetryInput', // #5199
      'SettledCallRetryResult', // #5199
      'SettledCallRetryStop', // #5199
      'SettlementChildExpectation', // #3283
      'SharedToolKey',
      'SignData',
      'SignedPassportReceipt', // #4723
      'SweepAuthorization',
      'SweepConfirmation', // #1756
      'SweepEip712Domain',
      'SweepEntry',
      'SweepExpectedAuth',
      'SweepPreparation',
      'SweepPrepareResponse',
      'SweepResult',
      'SweepSubmitResponse',
      'SweepSubmitResult',
      'SweepTypedData',
      'TaskBudgetCloseExpectation', // #3329
      'TaskChildExpectation', // #3329
      'TaskChildTypedData', // #3329
      'ToolDescription',
      'UnsupportedNodeVersionMessageOptions',
      'X402AuthorizationOptions',
      'X402Erc7710Settlement',
      'X402ExpectedAuth',
      'X402ExpectedContext',
      'X402Intent',
      'X402IntentByKey', // #3739
      'X402McpCallContext',
      'X402McpTransport',
      'X402MerchantCallContext',
      'X402MerchantOutcome', // #2292
      'X402MerchantOutcomeReport', // #2292
      'X402PaymentHeaderContext',
      'X402PaymentOption',
      'X402PaymentRequired',
      'X402Quote',
      'X402Receipt',
      'X402RequestSnapshot',
      'X402ResumeState',
      'X402RetryTarget', // #3097
      'X402SchemeSelection',
    ])
  })

  it('pins its public facade, private ownership, and local dependency fan-in', () => {
    const source = readFileSync(new URL('./client.ts', import.meta.url), 'utf8')
    validateBoundary(analyzeClientSource(source), boundary)
  })

  it('parses async, generic, and multiline methods without reading comments or strings', () => {
    const shape = analyzeClientSource(`
      export class HavenClient {
        public async multiline<T>(
          value: T,
        ): Promise<T> { return value }
        private helper() { return 'notAMethod()' }
        // public commentedOut() {}
      }
    `)
    expect(shape).toMatchObject({ publicMethods: ['multiline'], privateMethods: ['helper'] })
  })

  it('refuses a missing or ambiguous class instead of passing vacuously', () => {
    expect(() => analyzeClientSource('export class SomethingElse {}')).toThrow(
      'Expected exactly one HavenClient class, found 0',
    )
    expect(() => analyzeClientSource('class HavenClient {}\nclass HavenClient {}')).toThrow(
      'Expected exactly one HavenClient class, found 2',
    )
  })

  it('counts callable properties and accessors as owned members', () => {
    const shape = analyzeClientSource(`
      export class HavenClient {
        private retry = async (): Promise<void> => {}
        get state(): string { return 'ready' }
      }
    `)
    expect(shape.privateMethods).toEqual(['retry'])
    expect(shape.publicMethods).toEqual(['state'])
    expect(shape.publicMembers).toEqual(['get state(): string'])
  })

  it('refuses protected facade members instead of treating them as public', () => {
    expect(() => analyzeClientSource(`
      export class HavenClient {
        protected pay(): void {}
      }
    `)).toThrow('HavenClient must not declare protected member pay')
  })

  it('detects public, ownership, ceiling, import, and stale-manifest mutations', () => {
    const base: ClientShape = {
      publicMethods: ['pay'],
      publicMembers: ['pay(): void'],
      privateMethods: ['request'],
      localImports: ['./types.js'],
    }
    const small: ClientBoundary = {
      publicMethods: ['pay'],
      publicMembers: ['pay(): void'],
      privateOwnership: { transport: ['request'] },
      privateCeilings: { transport: 1 },
      privateTotalCeiling: 1,
      localImports: ['./types.js'],
    }

    expect(() => validateBoundary(base, small)).not.toThrow()
    expect(() => validateBoundary({ ...base, publicMethods: ['pay', 'send'] }, small)).toThrow()
    expect(() => validateBoundary({ ...base, privateMethods: ['request', 'retry'] }, small)).toThrow()
    expect(() => validateBoundary(base, {
      ...small,
      privateOwnership: { transport: ['request'], retry: ['request'] },
      privateCeilings: { transport: 1, retry: 1 },
    })).toThrow()
    expect(() => validateBoundary(base, { ...small, privateCeilings: { transport: 0 } })).toThrow()
    expect(() => validateBoundary({ ...base, localImports: ['./new-module.js', './types.js'] }, small)).toThrow()
    expect(() => validateBoundary({ ...base, privateMethods: [] }, small)).toThrow()
  })
})
