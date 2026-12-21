import {
  AgentPaymentNextAction,
  AgentPaymentNextActionDescriptions,
  AgentPaymentPhase,
  AgentPaymentPhaseDescriptions,
  AgentPaymentRail,
} from '../domain/agent-payment-taxonomy.js'
import { MERCHANT_IDEMPOTENCY_KEY_PREFIX } from '../domain/merchant-services.js'

/** The accounting period bounds: an ISO date prefix. The handlers always
 *  refused anything else (`ISO_DATE_RE` in routes/accounting.ts); since #3030
 *  the enforced module refuses it here, so the spec states it. */
const ISO_DATE_PREFIX = '^\\d{4}-\\d{2}-\\d{2}'
/** `/transactions` filters (#3030): `agentId` is an agent's uuid or the
 *  literal `user`; `tokenKey` is `<chainId>:<address|native>`. Both were
 *  handler refusals before the module was enforced. */
const UUID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const AGENT_FILTER_PATTERN = `^(user|${UUID_PATTERN})$`
const TOKEN_KEY_PATTERN = '^[1-9][0-9]*:(native|0x[0-9a-fA-F]{40})$'

const address = {
  type: 'string',
  pattern: '^0x[0-9a-fA-F]{40}$',
  examples: ['0x1111111111111111111111111111111111111111'],
} as const

const uuid = {
  type: 'string',
  format: 'uuid',
} as const

const tokenSymbol = {
  type: 'string',
  minLength: 1,
  maxLength: 20,
} as const

/**
 * #2914 (naming epic #2906, phase 5 — the CONTRACTION). #2907 gave every
 * Safe-named path, operationId, schema and property an `account` twin and
 * kept the old name for exactly one release as a documented deprecated alias.
 * That release (`0.2.0-alpha.0`) reached `main` on 2026-09-14 and a further
 * promotion landed 2026-09-16, so the aliases are gone: one name per path,
 * operation, schema and field.
 *
 * `deprecatedSafeAlias` and its 41 call sites went with them. What remains of
 * the old vocabulary in this file is the `/user/safes*` tombstone block, which
 * documents the 410 rather than a value.
 */

/**
 * Shared between `TransactionBase` and `Transaction` (#2885). The two used to
 * be `allOf`-composed (`Transaction: { allOf: [{ $ref: TransactionBase }, {...}] }`,
 * #984) so the 25-odd shared fields were written once. That composition met
 * `openapi/response-shape.ts` the wrong way round: `closeObjects` leaves
 * inline `allOf` members open, but every component schema is registered
 * ALREADY closed (`ajv.addSchema(closeObjects(definition))`), so the `$ref`'d
 * `TransactionBase` rejected the four fields its sibling declared —
 * `chainId`/`accountId`/`accountAddress`/`accountName` — on every feed row. The
 * composed schema could not be asserted at all: a correct payload was a
 * "must NOT have additional properties" failure, which is why the feed route
 * carried no `expectMatchesSpec` and why `fxRateSek`/`fxSource` (#2871) could
 * land undeclared. Spreading this object into two FLAT schemas keeps the
 * source DRY without composing — `closeObjects` closes each one truthfully,
 * so `expectMatchesSpec` passes on a correct row and fails on a drifted one.
 */
/**
 * #4882: the one recipient-naming order's output, shared by every row that
 * names its other side. Optional and additive: a client that ignores these
 * fields behaves as before.
 */
const recipientNameSource = {
  type: ['string', 'null'],
  enum: ['own_account', 'contact', 'catalog', 'receipt', 'x402', null],
  description: "Which step of the one recipient-naming order produced the name (#4882, epic #4879): own_account → contact → catalog (the agreed, verified receiving address of exactly one Haven-curated catalog merchant on this chain) → receipt (the merchant receipt's seller name, unless it borrows a catalog merchant's name) → x402 (the resource host). Null when nothing named the recipient.",
} as const
const recipientName = {
  type: ['string', 'null'],
  description:
    'The counterparty name in the one naming order (#4882): own account, contact, Haven-curated catalog merchant, receipt seller, resource host. On an incoming row it names the sender. Null when nothing named the counterparty — the client renders its own fallback.',
} as const

const transactionBaseProperties = {
  hash: { type: 'string' },
  type: { type: 'string', enum: ['native', 'erc20', 'internal'] },
  // Deliberately NOT the `address` helper: Safe Transaction Service
  // transfers with a null counterparty are emitted as '' (#984 spec
  // correction — the old pattern rejected real responses).
  from: { type: 'string', description: 'Counterparty address, or the empty string when the explorer reported none.' },
  to: { type: 'string', description: 'Counterparty address, or the empty string when the explorer reported none.' },
  value: { type: 'string' },
  valueFormatted: { type: 'string' },
  asset: { type: 'string', description: 'Token ticker where known; falls back to the raw contract address for unknown tokens.' },
  decimals: { type: 'integer' },
  direction: { type: 'string', enum: ['in', 'out'] },
  timestamp: { type: 'integer' },
  timestampSource: {
    type: 'string',
    enum: ['block', 'confirmed_at', 'created_at'],
    description:
      "#3132: which column produced `timestamp` — never a silent substitution. 'block' on explorer-derived rows; on an x402-synthesized row 'confirmed_at' when the intent carries one, else 'created_at' (the intent's creation time, NOT a settlement time). Read `confirmedAt` for the recorded confirmation time.",
  },
  confirmedAt: {
    // Inline (not the `isoDateTime` helper): this object is declared above it.
    type: ['string', 'null'],
    format: 'date-time',
    description:
      '#3132: the recorded confirmation time of an x402-synthesized row, null when the intent has none — the same nullable value `GET /receipts` reports as `confirmed_at`. Absent on explorer-derived rows.',
  },
  blockNumber: { type: ['integer', 'null'], description: 'On-chain block, or null when the row has none recorded. Null for x402-synthesized rows: they are built from a payment intent and no block number is stored (#3129). Was 0 for those rows until #3129 — a zero that meant "unknown" but read as block zero.' },
  isError: { type: 'boolean' },
  tokenAddress: address,
  tokenSymbol: { type: 'string' },
  source: { type: 'string', description: "Origin of the row. Known values: 'direct', 'x402', 'mpp_demo', 'mpp_crypto', 'spt', 'stripe_deposit'. Open set — new payment rails add values." },
  x402ResourceUrl: { type: ['string', 'null'] },
  x402MerchantAddress: { type: ['string', 'null'] },
  recipientName,
  recipientNameSource,
  paymentId: { type: 'string' },
  paymentProofStatus: { type: ['string', 'null'] },
  paymentFlowStatus: {
    type: ['string', 'null'],
    enum: ['paid', 'confirming_merchant', 'needs_attention', null],
  },
  paymentAttentionReason: {
    type: ['string', 'null'],
    enum: ['merchant_retry_rejected_after_payment', 'merchant_call_failed_after_settlement', null],
  },
  activityType: { type: 'string', enum: ['delegate_sweep'] },
  agentName: { type: 'string' },
  // #3763: the two EIP-3009 legs, named. `hash` keeps its FUNDING meaning —
  // repurposing it would split one payment into two rows and move the
  // CSV/CLI export key and the React keys — so the legs travel beside it.
  // `fundingTxHash` restates the funding hash explicitly (Haven's sponsored
  // UserOp, account → delegate); `settlementTxHash` is the merchant's own
  // delegate → merchant transaction, present when an agent reported it OR the
  // backend's settlement sweep detected it on-chain (#3888), and it verified
  // on-chain (#3475, `machine_metadata.merchant_settlement_tx_hash`).
  // Null is "not recorded", never "failed": the SDK's default evidence post
  // reports the funding hash, which the writer refuses, so many eip3009
  // payments legitimately never get one. Populated only on x402-synthesized
  // rows — explorer-derived rows carry null (they name no payment legs).
  fundingTxHash: {
    type: ['string', 'null'],
    description: '#3763: the EIP-3009 funding leg (same value as `hash`) — null on rows that are not synthesized x402 payments.',
  },
  settlementTxHash: {
    type: ['string', 'null'],
    description: '#3763: the merchant settlement transaction when one is recorded (#3475); null otherwise — "not recorded", never "failed". Null on non-x402 rows.',
  },
  settlementTracking: {
    type: ['string', 'null'],
    enum: ['verified', 'checking', 'untracked', null],
    description:
      '#4319: what Haven knows about the merchant settlement — `verified` (a hash is recorded), `checking` (a source can still produce one: the payment is inside the 24-hour sweep window with a derivable nonce or a stored header, or a receipt verdict is retryable), `untracked` (a refused verdict, outside the window, or nothing else possible). Computed from stored state only; null on non-x402 rows.',
  },
  settlementProof: {
    type: ['string', 'null'],
    enum: ['nonce', 'signed_header', 'receipt', 'legacy', null],
    description:
      '#4319: which proof the recorded settlement carries — `nonce` (derived from the payment id, the sweep standard), `signed_header` (the delegate-signed X-PAYMENT header, #3925), `receipt` (the owner-approved Tier 2 receipt-hash attribution, #4319), `legacy` (records from 2026-09-29 to 10-14, before the flags). Null when nothing is recorded.',
  },
  // #3778: the NON-SECRET delivery pointer an agent reported with an accepted
  // x402 outcome ("Bik Bok 5 SEK, order 6ac7…") — the owner's proof that a
  // deliverable EXISTS and where to recover it. Never the deliverable itself:
  // credential-shaped values are refused before the row is written.
  deliveryReference: {
    type: ['string', 'null'],
    description:
      '#3778: the non-secret delivery pointer reported with an accepted x402 outcome (merchant, product, value, order id); null when none was reported. Never a redemption code or other credential — those are refused at write.',
  },
  // #2097: backend-recorded initiator classification — never derived
  // in the frontend. `agent` = row carries agent attribution (confirmed
  // x402 intents, delegate sweeps, raw transfers matched to a
  // confirmed intent). `human` = an owner send recorded in
  // `owner_transfers` at submit (#4099). `unknown` = outbound raw
  // transfer with no matched intent or owner-send record, including
  // owner sends from before that record existed. Absent for
  // `direction: in` rows bar a delegate sweep (`agent`).
  initiatedBy: {
    type: 'string',
    enum: ['agent', 'human', 'unknown'],
    description: 'Who initiated the transaction, recorded by the backend. `agent`: agent-attributed rows (confirmed x402 intents, delegate sweeps, raw transfers matched to a confirmed intent). `human`: an outbound transfer the account owner sent from the dashboard, recorded when it was submitted (#4099). `unknown`: outbound raw transfer with no matched intent or owner-send record — including owner sends made before that record existed. Absent for inbound (`direction: in`) rows, except an agent\'s delegate sweep, which is `agent`.',
  },
  // #1705 (epic #1704). Read from the intent's `machine_metadata`
  // JSONB, which both delegation-rail branches already stamp
  // (`modules/x402/delegation-authorize.ts`).
  settlementScheme: {
    type: ['string', 'null'],
    enum: ['eip3009', 'erc7710', null],
    description:
      'Which settlement branch actually moved the money: `erc7710` (direct settlement, ' +
      'account → merchant, no funding leg) or `eip3009` (funded transfer — the budget ' +
      'delegation funds the delegate EOA, which then signs the standard EIP-3009 header). ' +
      'This is the settlement SCHEME and is three-way distinct from its neighbours: ' +
      '`source` is the payment PROTOCOL (x402, mpp_crypto, …), and the account\'s ' +
      '`execution_rail` is the ACCOUNT ARCHITECTURE (delegation vs the legacy ' +
      'AllowanceModule). Do not collapse them. Null when no scheme was recorded — ' +
      'non-machine transfers, and legacy-rail rows, which are structurally EIP-3009 but ' +
      'never stamp the key. Null-in-null-out: nothing is inferred or backfilled.',
  },
  // #984 spec correction: emitted on every enriched row (string | null),
  // was missing while additionalProperties:false claimed completeness.
  amountSek: { type: ['string', 'null'] },
  /**
   * The book-time FX rate `amountSek` was struck at, and where it came from
   * (#2885 spec correction — emitted on every enriched row, string | null,
   * same as `amountSek`, but was entirely absent from the contract).
   * `modules/transactions/types.ts`'s `fxRateSek` / `fxSource`, surfaced for
   * the CSV export (#2871). Null wherever `amountSek` is: they are written by
   * the same pricing step, so a row never carries an amount without its rate.
   */
  fxRateSek: { type: ['string', 'null'] },
  fxSource: { type: ['string', 'null'] },
  // #3127: the converted amount in the user's preferred currency, that
  // currency named as a FIELD, and the rate it was struck at — additive to
  // the SEK-named originals above, which stay on the wire unchanged. Struck
  // from the same stored book-time capture as `amountSek` (the SEK columns,
  // or the row's `fx_rates` map frozen at settlement), never a serve-time
  // price read, so provenance stays auditable. Null follows the currency:
  // SEK mirrors `amountSek`; USD/EUR additionally need a usable rate in the
  // row's book-time rate map (pre-082 rows and price-outage rows yield
  // null). Null is "not ready to convert", never another currency. The
  // currency enum is the offered set (`PUT /user/preferences`), whose SEK
  // entry is the no-preference default — the enum and the served currency
  // agree since #3127.
  convertedAmount: { type: ['string', 'null'] },
  convertedCurrency: {
    type: 'string',
    enum: ['SEK', 'USD', 'EUR'],
    description: 'The currency `convertedAmount` is denominated in — the user’s `currency_preference`, or SEK when none is set. SEK mirrors `amountSek`; USD/EUR are struck from the row’s book-time rate map (`machine_payment_evidence.fx_rates`, migration 082) and are null when no rate was captured there.',
  },
  convertedFxRate: { type: ['string', 'null'] },
  // #3824: the serve-time ("at today's rate") amount for rows WITHOUT
  // book-time fiat, struck NOW in the user's preferred currency — priced via
  // the CoinGecko read, never persisted. Additive and optional: a row that
  // already carries `convertedAmount` (the stored book-time capture) does
  // NOT carry these, so the two provenances never blur. Null — not 0 — when
  // the token has no usable quote (an inbound spam token must not read
  // "≈ 0"). Absent from the CSV export, which stays fixed-currency book-time.
  approxAmount: {
    type: ['string', 'null'],
    description: '#3824: the token amount at today’s rate in `approxCurrency`, for rows without book-time fiat. Null when no usable price exists — never "0".',
  },
  approxCurrency: {
    type: 'string',
    enum: ['SEK', 'USD', 'EUR'],
    description: '#3824: the currency `approxAmount` is denominated in — the user’s `currency_preference`, or SEK when none is set.',
  },
  // #3127: the row's own stored book-time rate map (migration 082), carried
  // for auditability — the same capture `convertedFxRate` names the one used
  // rate out of. Keys are the settlement-time supported ledger currencies;
  // null on pre-082 rows and raw transfers.
  fxRates: {
    type: ['object', 'null'],
    additionalProperties: { type: 'number' },
    description: 'Book-time token→currency rates frozen at settlement (`machine_payment_evidence.fx_rates`, migration 082), one per supported ledger currency with a usable quote. Null on rows settled before migration 082 and on rows with no evidence row.',
  },
  // #2870: accounting-feed state joined from the sync ledger by
  // `paymentId`. PRESENT only when the feed is available to the
  // account, the user has a provider connection, and a sync row exists
  // for the payment — otherwise the key is absent (never null). No
  // `booked` field: the ledger stores no verify result.
  accounting: { $ref: '#/components/schemas/TransactionAccounting' },
} as const

const transactionBaseRequired = [
  'hash', 'type', 'from', 'to', 'value', 'valueFormatted', 'asset', 'decimals',
  'direction', 'timestamp', 'blockNumber', 'isError',
] as const

/**
 * ── The two allowance amount shapes (#2295) ──────────────────────────────────
 *
 * `allowance_amount` carries TWO incompatible wire shapes under one field name,
 * and for a long time nothing in the contract chain said which one a consumer
 * was getting. #2283 was the cost: `formatConfiguredAllowance` discriminated
 * between them BY EXCEPTION (`BigInt('250.000000')` throws, a bare `catch`
 * returned the string unformatted), and `/agents` shipped
 * `"250.000000 USDC per week"` to production.
 *
 * Both shapes are named schemas below so the split is readable from the spec
 * alone. The shapes themselves are DELIBERATELY unchanged — the human-decimal
 * projection is the historical `allowances` element shape that `GET /agents`,
 * `GET /agents/{id}`, `PUT /agents/{id}`, `GET /dashboard/overview` and the CLI have
 * always returned, so unifying it is a breaking wire change and a versioning
 * decision, not a cleanup (recorded on #2295).
 *
 * Who produces which, measured rather than assumed:
 *
 *   ATOMIC  (`allowanceAtomicAmount`) — the connect-setup budget REQUEST.
 *     Written by `POST /agent-connection-setups` and read back verbatim from
 *     `agent_connection_setup_allowances` by `GET /agent-connection-setups/*`
 *     (`routes/agent-connection-setups.ts` → `agent_budget[]`). Validated
 *     `^[0-9]+$` and uint96-capped on the way in.
 *
 *   HUMAN   (`allowanceHumanAmount`) — the delegation-rail budget PROJECTION.
 *     Every one of its emitters goes through `rails/delegation-budget-view.ts`,
 *     which builds the string with `formatTokenValue(row.budget_atomic,
 *     decimals)`. Since #2020 that view is the ONLY source of an `allowances`
 *     array — the `agent_allowances` mirror is read nowhere.
 *
 * Because that emitter is sole AND its output set is narrow, the human schema's
 * pattern DISCRIMINATES the two shapes for every value except `'0'` (#2408).
 * The shapes on the wire are still unchanged — what changed is that the
 * contract can now REJECT an atomic value in a human field instead of only
 * naming the two apart.
 */
const allowanceAtomicAmount = {
  type: 'string',
  pattern: '^[0-9]+$',
  // #2105: the uint96 cap is LIVE — only its stated reason had drifted to the
  // retired rail. It is now the delegation rail's ERC20PeriodTransferEnforcer
  // word size (`periodAmount`, see `modules/agents/rekey-carry.ts`), which is
  // the same width the AllowanceModule used. Constraint kept, reason corrected.
  description: 'ATOMIC token amount — an integer string in the token\'s smallest unit (25 USDC is "25000000"). Leading zeroes are accepted and canonicalized; effective amount must be positive and capped at uint96 — the word size of the delegation rail\'s ERC20PeriodTransferEnforcer. NOT interchangeable with the human-decimal shape the delegation-rail budget projection returns for the same field name — see AgentAllowance.allowance_amount (#2295).',
} as const

/**
 * The human-decimal counterpart, and the pattern DISCRIMINATES (#2408).
 *
 * `domain/tokens.ts`'s `formatTokenValue(raw, decimals)` — lines 33-49 — is the
 * sole emitter of this shape, and its output set is narrower than a bare
 * integer. It returns `'0'` for `''`/`'0'` and otherwise
 * `` `${intPart}.${capped}` ``, where `capped` is the fraction trailing-zero-
 * trimmed, then `padEnd(2, '0')`, then `slice(0, 6)` — so exactly one `.`
 * followed by 2-6 digits, for any `decimals >= 0`. The produced set is
 * therefore `^(0|[0-9]+\.[0-9]{2,6})$`, which REJECTS `'500'`, `'1000000'` and
 * every other atomic value except `'0'`.
 *
 * `'0'` is the one genuinely shared value, and it is genuinely identical in
 * both shapes, so nothing is lost by admitting it.
 *
 * This comment previously said the opposite — "a bare integer is legal here" —
 * and its own regex was looser still. That conflated "`'0'` is legal" with "any
 * integer is legal", and it cost a real hole: #2392 measured a view emitting
 * the atomic `budget_atomic` passing the `GET /dashboard/overview` round trip,
 * caught only by a hand-asserted `'1.00'` literal. The schema now catches it.
 *
 * What has NOT changed: a consumer still must not sniff the shape at runtime.
 * The discrimination here is a contract assertion over what one emitter is
 * known to produce, not a property of the string — `'0'` remains ambiguous,
 * and a future emitter that bypassed `formatTokenValue` would be a spec
 * violation rather than a new legal shape. The schema name stays the
 * discriminator; the pattern is now a guard that can catch the violation.
 *
 * The producing set is pinned in `openapi/spec.test.ts` against
 * `formatTokenValue` itself, so this claim is measured on every run rather
 * than trusted.
 */
const allowanceHumanAmount = {
  type: 'string',
  pattern: '^(0|[0-9]+\\.[0-9]{2,6})$',
  description: 'HUMAN-DECIMAL token amount — whole token units, NOT the atomic integer (25 USDC is "25.00", a zero budget is "0"). Projected from the agent\'s active delegation by rails/delegation-budget-view.ts via formatTokenValue(budget_atomic, decimals), whose output is always "0" or <integer>.<2–6 fraction digits> — so this pattern REJECTS an atomic value such as "500" (#2408). "0" is the one value both shapes share. Do not BigInt() this value: it is the shape that made #2283 a production bug. To compare it against an atomic price, scale it by the token\'s decimals first (#2295).',
} as const

const allowanceResetPeriodMin = {
  type: 'integer',
  minimum: 0,
  maximum: 65535,
} as const

const isoDateTime = {
  type: 'string',
  format: 'date-time',
} as const

const agentAuthForbidden = {
  description:
    'Agent authenticated but not authorized to act (#1130): `agent_pending_approval` — the key is ' +
    'valid but the agent awaits its first budget grant in Haven; `agent_paused` — the owner paused ' +
    'API-initiated transactions. `detail` carries the operator action. Contrast 401, which means ' +
    'the key itself is unknown or revoked.',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['error'],
        properties: {
          // Not an enum: agentAuth also 403s configuration refusals
          // ('Agent has no delegate address configured', 'No Safe deployed
          // for this account') — an exhaustive-switch client must treat
          // unknown codes as generic refusals (#1132 review).
          error: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
  },
}


// ── Delegation-lifecycle building blocks (#1446) ─────────────────────────────

const delegationHash = {
  type: 'string',
  pattern: '^0x[0-9a-fA-F]{64}$',
  description: "The delegation's stable identity (#827) — keccak of the unsigned delegation.",
} as const

const delegationHashList = {
  type: 'array',
  minItems: 1,
  items: delegationHash,
} as const

/**
 * #3933: the edit flow's `replaces` — one hash (the original shape, still sent
 * by the qa-agent seed and lifecycle scenario) or a list (a re-key's carry and
 * steady rows share one slot, and an edit replaces both).
 */
const replacesDeclaration = {
  anyOf: [delegationHash, { ...delegationHashList, maxItems: 16 }, { type: 'null' }],
} as const

const delegationHashParam = {
  name: 'hash',
  in: 'path',
  required: true,
  schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
  description: 'Delegation hash from the build/list response.',
} as const

/** The re-key ledger row a step belongs to (#1698). Scoped by agent id. */
const rekeyIdParam = {
  name: 'rekeyId',
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
  description: 'Re-key id from the preflight response.',
} as const

/** #4897: a UTC calendar day, `YYYY-MM-DD`. */
const merchantSalesDay = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' } as const

/**
 * #4959: the filters of the sales summary and the sales list. Each may repeat
 * (`?kind=sale&kind=no_product`); a single value is read as a list of one.
 */
const merchantSalesFilterParams = [
  {
    name: 'kind',
    in: 'query',
    style: 'form',
    explode: true,
    schema: { type: 'array', maxItems: 3, items: { type: 'string', enum: ['sale', 'no_product', 'own_move'] } },
    description: 'Only payments of these kinds. `no_product` is a payment with no sale record.',
  },
  {
    name: 'product_id',
    in: 'query',
    style: 'form',
    explode: true,
    schema: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 200 } },
    description: 'Only sales of these products (a payment with no product never matches).',
  },
  {
    name: 'payer',
    in: 'query',
    style: 'form',
    explode: true,
    schema: { type: 'array', maxItems: 100, items: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' } },
    description: 'Only payments from these addresses (case-insensitive). A payment from several payers matches when any of its transfers is from one of them; it stays `unattributed` in `by_payer`.',
  },
  {
    name: 'q',
    in: 'query',
    schema: { type: 'string', minLength: 2, maxLength: 100, pattern: '\\S.*\\S' },
    description: "A search, case-insensitive, at least 2 characters besides surrounding spaces. It matches a payer by the name the read shows (one of the caller's own contacts, accounts or agents; never another Haven user's), a product by its label or id, the receipt number by substring, and a payer address by prefix when the term is `0x` and at least four hex digits. The merchant's reference is not searched.",
  },
] as const

/** #4897: the transaction hash of a sales-read path. */
const merchantSalesTxHashParam = {
  name: 'txHash',
  in: 'path',
  required: true,
  schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
  description: 'The settlement transaction hash.',
} as const

/** Arbitrary-length 0x-hex — an ECDSA signature or an ABI-encoded WebAuthn assertion. */
const hexBytes = {
  type: 'string',
  pattern: '^0x[0-9a-fA-F]+$',
} as const

/**
 * A prepared ERC-4337 UserOperation, echoed back verbatim on submit. Fields are
 * the bundler's concern, not this contract's — bigints travel as '<digits>n'
 * strings (the prepare step's JSON encoding, revived on submit).
 */
const preparedUserOperation = {
  type: 'object',
  additionalProperties: true,
} as const

/** EIP-712 typed data the owner key signs verbatim (domain/types/message). */
const eip712Payload = {
  type: 'object',
  additionalProperties: true,
} as const

/** A prepared treasury UserOp, branching on how the account signs it. */
const preparedTreasuryOp = {
  oneOf: [
    {
      type: 'object',
      required: ['signature_scheme', 'signing_payload', 'user_operation', 'treasury_address', 'instructions', 'revocation_url'],
      properties: {
        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
        signing_payload: eip712Payload,
        user_operation: preparedUserOperation,
        treasury_address: address,
        // #2539: the dashboard page the human signs from — built from
        // FRONTEND_URL by the same helper as build's signing_url.
        revocation_url: { type: 'string', format: 'uri' },
        instructions: { type: 'string' },
      },
    },
    {
      type: 'object',
      required: ['signature_scheme', 'user_op_hash', 'user_operation', 'treasury_address', 'instructions', 'revocation_url'],
      properties: {
        signature_scheme: { type: 'string', enum: ['webauthn_userop'] },
        user_op_hash: { type: 'string' },
        user_operation: preparedUserOperation,
        treasury_address: address,
        revocation_url: { type: 'string', format: 'uri' },
        instructions: { type: 'string' },
      },
    },
  ],
} as const

/** Optional per-request signature-scheme selector for multi-signer accounts. */
const signatureSchemeBody = {
  type: 'object',
  properties: {
    signature_scheme: {
      type: 'string',
      enum: ['eip712_userop', 'webauthn_userop'],
      description: 'Multi-signer accounts choose per request; omitted, an EOA owner defaults to eip712_userop.',
    },
  },
} as const

/** A signer-set change (rails/hybrid-signer-actions.ts SignerActionBody). */
const signerActionBody = {
  type: 'object',
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['add_passkey', 'remove_passkey', 'add_owner', 'remove_owner'] },
    passkey: {
      type: 'object',
      description: 'Required for add_passkey/remove_passkey.',
      properties: {
        key_id: { type: 'string' },
        x: { type: 'string' },
        y: { type: 'string' },
      },
    },
    owner_address: { ...address, description: 'Required for add_owner.' },
    signature_scheme: {
      type: 'string',
      enum: ['eip712_userop', 'webauthn_userop'],
    },
  },
} as const


// ── Agent Passport building blocks (#1446, epic #970) ────────────────────────

/** The passport row as the agent-scoped routes serialize it. */
const passportState = {
  type: 'object',
  required: [
    'status', 'assurance_level', 'attestation_uid', 'tx_hash', 'chain_id',
    'attempts', 'last_error', 'requested_at', 'anchored_at',
  ],
  properties: {
    status: {
      type: 'string',
      enum: ['pending', 'anchored', 'failed'],
      description:
        'Issuance progress. The enum is the table CHECK (migration 048), so a client can branch on it safely.',
    },
    assurance_level: {
      type: 'integer',
      description: 'L0 only. The table CHECK pins this to 0 — higher tiers are not issuable (#970).',
    },
    attestation_uid: { type: ['string', 'null'], description: 'EAS UID once anchored — the evidence pointer, never the decision.' },
    tx_hash: { type: ['string', 'null'] },
    chain_id: { type: ['integer', 'null'] },
    attempts: { type: 'integer' },
    last_error: { type: ['string', 'null'] },
    requested_at: { type: ['string', 'null'], format: 'date-time' },
    anchored_at: { type: ['string', 'null'], format: 'date-time' },
  },
} as const

/**
 * The signed receipt a merchant verifies OFFLINE. Field names are camelCase —
 * unlike the rest of this API — because the signature is over a canonical
 * JSON serialization of exactly these keys: renaming one breaks every
 * verifier. Documented as-is rather than normalized (#1446).
 */
const passportReceipt = {
  type: 'object',
  required: [
    'version', 'issuer', 'agentId', 'agentEoa', 'smartAccount', 'assuranceLevel',
    'standing', 'anchor', 'evidenceUid', 'chainId', 'controls', 'standingEpoch',
    'issuedAt', 'expiresAt',
  ],
  properties: {
    version: { type: 'string' },
    issuer: { ...address, description: 'The signing address a merchant pins — fetch it from GET /passport/issuer.' },
    agentId: { type: 'string', description: "Haven's opaque agent id. Not PII and not a wallet." },
    agentEoa: { type: ['string', 'null'], description: 'The delegate EOA a merchant sees on an EIP-3009 header.' },
    smartAccount: { type: ['string', 'null'], description: 'The Hybrid delegator a merchant sees in erc7710 redemption.' },
    assuranceLevel: { type: 'integer', enum: [0] },
    standing: {
      type: 'string',
      enum: ['active', 'suspended', 'revoked', 'unknown'],
      description: 'THE answer, sourced from the database — never derived from the chain.',
    },
    anchor: {
      type: 'string',
      enum: ['not_anchored', 'anchored', 're_anchoring', 'revocation_pending', 'revoked_onchain'],
      description: "The on-chain anchor's progress, for transparency. Never the authority. `re_anchoring` is the re-key window (#1699): the attestation on-chain is live but names the agent's RETIRED delegate key, because EAS attestations are immutable — the agent's standing is unaffected.",
    },
    evidenceUid: { type: ['string', 'null'] },
    chainId: { type: ['integer', 'null'] },
    controls: {
      oneOf: [
        {
          type: 'object',
          required: ['rail', 'policyEnforcedOnchain', 'treasuryBound'],
          properties: {
            rail: {
              type: 'string',
              enum: ['delegation', 'allowance_module', 'session_key'],
              description:
                "The account's execution rail, verbatim from smart_accounts. Only 'delegation' is live; " +
                "'allowance_module' (#1440) and 'session_key' (#834) are retired and cannot transact. " +
                'This field named a shorter, non-existent rail value until #2110 — one the column CHECK ' +
                'has never permitted.',
            },
            policyEnforcedOnchain: {
              type: 'boolean',
              description:
                'True only on the delegation rail, where the caveat enforcers revert an out-of-policy ' +
                'redemption on-chain. False on both retired rails: a legacy account may still hold a ' +
                'real on-chain allowance, but every agent payment entry point answers 410, so there is ' +
                'no spend for a contract to govern.',
            },
            treasuryBound: { type: 'boolean' },
          },
        },
        { type: 'null' },
      ],
    },
    standingEpoch: {
      type: 'integer',
      description:
        'Monotonic ORDERING marker (ms) over changes to the agent record, not a causation signal; 0 means no timestamp. Equal epochs do NOT imply equal receipts — anchor progress moves without it (#1015).',
    },
    issuedAt: { type: 'integer' },
    expiresAt: { type: 'integer', description: 'issuedAt + the TTL published by GET /passport/issuer.' },
  },
} as const


// ── Account management building blocks (#1446) ──────────────────────────────

/**
 * The linked-account properties — one flat properties object, not an `allOf`
 * $ref (#2885/#2888: `closeObjects` leaves an inlined `allOf` member open,
 * which false-fails `additionalProperties: false` on a component registered
 * CLOSED). #2914 removed the deprecated alias sibling that shared it —
 * see `infra/repositories/smart-accounts.ts`'s account
 * alias mapper, equality-tested old === new.
 */
const accountProperties = {
  id: { type: 'string', format: 'uuid' },
  account_address: address,
  chain_id: { type: 'integer' },
  name: { type: 'string', description: "Display label; defaults to 'My account' when none is given." },
  is_default: { type: 'boolean', description: 'The first account a user links becomes the default.' },
  created_at: { type: 'string', format: 'date-time' },
} as const

/** One account a signer approves — `GET /user/signers` (#3825). */
const userSignerAccount = {
  type: 'object',
  required: ['account_id', 'account_address', 'account_name', 'chain_id'],
  properties: {
    account_id: { type: 'string' },
    account_address: address,
    account_name: { type: 'string', nullable: true },
    chain_id: { type: 'integer' },
  },
}

/** A linked account as every `/user/accounts…` write and the list route return it. The deprecated alias schema went with #2914. */
const account = {
  type: 'object',
  required: ['id', 'account_address', 'chain_id', 'name', 'is_default', 'created_at'],
  properties: { ...accountProperties },
} as const


// ── Dashboard account building blocks (#1446) ────────────────────────────────

/** The FULL profile row — what the profile write returns. */
const userProfile = {
  type: 'object',
  required: ['id', 'name', 'email', 'wallet_address', 'account_address', 'currency_preference', 'created_at'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: ['string', 'null'] },
    email: { type: 'string' },
    wallet_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$' },
    account_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$' },
    currency_preference: { type: ['string', 'null'] },
    created_at: { type: 'string', format: 'date-time' },
  },
} as const

/**
 * The NARROWER projection the wallet and safe writes return — five fields, no
 * currency_preference and no created_at. Deliberately not the same shape as
 * the profile write, and documented as the difference it is.
 */
const userIdentity = {
  type: 'object',
  required: ['id', 'name', 'email', 'wallet_address', 'account_address'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: ['string', 'null'] },
    email: { type: 'string' },
    wallet_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$' },
    account_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$' },
  },
} as const


// ── Bookkeeping building blocks (#1446, epics #462/#491) ─────────────────────

/** One accounting-feed sync row, as the status route returns it. */
const feedSyncRow = {
  type: 'object',
  required: ['id', 'user_id', 'provider', 'payment_id', 'external_ref', 'status', 'error', 'attempts', 'created_at', 'updated_at'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    user_id: { type: 'string', format: 'uuid' },
    provider: { type: 'string', examples: ['fortnox'] },
    payment_id: { type: 'string' },
    external_ref: { type: ['string', 'null'], description: 'The provider-side reference once pushed.' },
    status: { type: 'string', enum: ['pending', 'pushed', 'failed', 'skipped'] },
    error: {
      type: ['string', 'null'],
      description:
        'The provider message on a failed row, the reason on a skipped row, a non-fatal note on a pushed row. A `failed` row the retry sweep (#2866) has given up on starts with `exhausted:`.',
    },
    attempts: { type: 'integer', description: 'Claims so far; the background sweep stops at 8.' },
    created_at: { type: 'string', format: 'date-time' },
    updated_at: { type: 'string', format: 'date-time' },
  },
} as const

/** An accounting provider descriptor, as the registry lists it (#2862). */
const accountingProvider = {
  type: 'object',
  required: ['id', 'displayName', 'authKind', 'capabilities', 'availability', 'requiredScopes', 'configured'],
  properties: {
    id: { type: 'string', examples: ['fortnox'] },
    displayName: { type: 'string', examples: ['Fortnox'] },
    authKind: { type: 'string', enum: ['oauth2', 'api_key'] },
    capabilities: {
      type: 'object',
      required: ['attachments', 'verify', 'revoke', 'companyInfo'],
      properties: {
        attachments: { type: 'boolean' },
        verify: { type: 'boolean' },
        revoke: { type: 'boolean' },
        companyInfo: { type: 'boolean' },
      },
    },
    availability: {
      type: 'string',
      enum: ['live', 'coming_soon'],
      description: 'Only a `live` provider accepts a connect; `coming_soon` ones are listed so the dashboard can show them.',
    },
    requiredScopes: { type: 'array', items: { type: 'string' } },
    configured: {
      type: 'boolean',
      description: 'Whether THIS deployment can connect the provider (its connector is registered). A live provider without credentials configured is listed but refuses connect with 503.',
    },
  },
} as const

/**
 * The user's per-connection settings (#2867), defaults applied — what
 * `PATCH /accounting/connections/{provider}/settings` writes, read back.
 */
const accountingConnectionSettings = {
  type: 'object',
  required: ['suggestedAccount', 'autoFeed'],
  properties: {
    suggestedAccount: {
      type: ['string', 'null'],
      description:
        'A hint for the accountant, carried on every pushed document ONLY in the connector\'s non-asserting hint field (Fortnox: `YourReference: "suggested account 6540"`) — never as an account field; the payload guard still bans `Account`. A per-merchant override, when one exists, wins over this. Fortnox: a four-digit BAS account. Null = no hint.',
    },
    autoFeed: {
      type: 'boolean',
      description:
        'Default true. False = "manual only": the settlement hook and the background retry sweep leave this user alone; `POST /accounting/feed/sync` and the backfill still push.',
    },
  },
} as const

/**
 * One accounting connection — SAFE METADATA ONLY (#2862). Never the secrets
 * blob, never a token or key; the route tests are written as redaction tests.
 */
const accountingConnection = {
  type: 'object',
  required: [
    'provider', 'displayName', 'authKind', 'status', 'statusReason', 'isActiveDestination', 'feedFrom',
    'grantedScope', 'missingScopes', 'tokenExpiresAt', 'externalCompanyId', 'externalCompanyName', 'baseCurrency', 'lastPushAt', 'lastError',
    'connectedAt', 'updatedAt', 'settings',
  ],
  properties: {
    provider: { type: 'string', examples: ['fortnox'] },
    displayName: { type: 'string' },
    authKind: { type: 'string', enum: ['oauth2', 'api_key'] },
    status: {
      type: 'string',
      enum: ['connected', 'needs_reauthorisation', 'revoked_at_provider', 'scope_missing', 'needs_attention', 'disconnected'],
      description: 'Disconnect keeps the row as `disconnected` (history stays); `scope_missing` is set by a post-push attachment failure that needs a re-consent, by a connect whose company read was refused for scope (#2864), by a callback whose granted scope falls short of the provider\'s required scopes, or by a push whose create call was refused for scope (#2865). `needs_attention` (#3019) is the webhook half failing independently of the feed — the key validates and pushes work, but the subscriptions could not be created (a `webhook subscription failed` registration) or the deployment states no public API origin (`no public API origin configured`); a reconnect after fixing the deployment state resolves it. A re-consent — the same connect-url + callback on the existing connection — restores `connected` and keeps settings, feedFrom, the active flag and the sync history.',
    },
    statusReason: { type: ['string', 'null'] },
    isActiveDestination: { type: 'boolean', description: 'Exactly one connection per user is where settled payments go.' },
    feedFrom: {
      type: ['string', 'null'],
      format: 'date-time',
      description: 'Nothing settled before this is fed. Set to now by activate (#2862) and by a company switch (#2864); moved EARLIER only by the backfill (#2867). Null on a pre-#2862 row that feeds everything.',
    },
    grantedScope: { type: ['string', 'null'] },
    missingScopes: {
      type: 'array',
      items: { type: 'string' },
      description:
        "#2865: the provider's required scopes the grant does not carry — derived from `grantedScope` against the descriptor's `requiredScopes`, plus the scopes a push-time refusal named while the row is `scope_missing`. Empty when nothing is missing. Non-empty on a `connected` row means the grant predates a scope widening and will degrade at the first call that needs it; a re-consent clears it.",
    },
    tokenExpiresAt: { type: ['string', 'null'], format: 'date-time', description: 'Access-token expiry (OAuth2 providers). Null for API-key providers.' },
    externalCompanyId: {
      type: ['string', 'null'],
      description: "The provider's own tenant id (Fortnox: `DatabaseNumber`), read at connect (#2864). A reconnect that comes back with a different id is a company switch: the row is kept, the company fields are replaced, `feedFrom` moves to now and `statusReason` names the switch. Null until a grant with the company scope read it.",
    },
    externalCompanyName: { type: ['string', 'null'], description: 'The company the connection points at, for "Connected to <Company AB>" (#2864).' },
    baseCurrency: { type: ['string', 'null'], description: 'ISO-4217 as the provider reported it at connect, and the currency the feed pushes in (#2877). A ledger outside the supported list — SEK, EUR, USD, DKK, NOK, GBP — is refused at connect with "Haven feeds SEK, EUR, USD, DKK, NOK and GBP ledgers" (#2864). Null when the provider cannot say; such a connection books in SEK.' },
    lastPushAt: { type: ['string', 'null'], format: 'date-time' },
    lastError: { type: ['string', 'null'] },
    connectedAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    settings: accountingConnectionSettings,
  },
} as const

const providerRefusal = {
  description: 'Refused: the provider is not live (`PROVIDER_NOT_LIVE`) or the flow does not match its auth kind (`WRONG_AUTH_KIND`).',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['error', 'error_code'],
        properties: { error: { type: 'string' }, error_code: { type: 'string' } },
      },
    },
  },
} as const

/**
 * The read-back verdict from the provider's OWN records (#1362). Strictly
 * read-only: it asserts nothing and cannot modify an invoice.
 */
const invoiceVerification = {
  type: 'object',
  required: ['registered', 'missing', 'booked', 'cancelled', 'invoice_number', 'document_ref', 'voucher', 'invoice_date', 'total', 'checked_at'],
  properties: {
    registered: { type: 'boolean', description: 'The invoice exists in Fortnox under our external_ref.' },
    missing: {
      type: ['string', 'null'],
      enum: ['deleted', 'foreign_invoice', null],
      description:
        "Why registered is false. 'deleted' = the number 404s; 'foreign_invoice' = an invoice exists at that number but carries someone else's ExternalInvoiceNumber (a company-switch collision). Null when registered. Both mean OUR record was never delivered under our ref — but an audit trail must not say \'no longer exists\' about an invoice that does.",
    },
    booked: { type: ['boolean', 'null'], description: 'A human has booked it. Null when not registered (or not knowable).' },
    cancelled: { type: ['boolean', 'null'], description: 'Registered but struck. Null when not registered.' },
    invoice_number: {
      type: ['integer', 'null'],
      description:
        "The provider's own number for the record (what its UI shows). Null when the delivered object carries no number (#3018: an Accounted document) — document_ref names it instead.",
    },
    document_ref: {
      type: ['string', 'null'],
      description:
        "The provider's id for the delivered document, when the record IS a document (Accounted: accounted:document:<id>). Null for invoice-shaped records (Fortnox).",
    },
    voucher: { type: ['string', 'null'], description: '`<series><number> <year>` once booked, e.g. "A123 2026". Null until then.' },
    invoice_date: { type: ['string', 'null'] },
    total: { type: ['number', 'null'] },
    checked_at: { type: 'string', format: 'date-time' },
  },
} as const


// ── Session building blocks (#1446) ──────────────────────────────────────────

/** The session projection's properties — same flat-duplicate rationale as `accountProperties` above. */
const sessionAccountProperties = {
  id: { type: 'string', format: 'uuid' },
  account_address: address,
  chain_id: { type: 'integer' },
  name: { type: 'string' },
  is_default: { type: 'boolean' },
  created_at: { type: 'string', format: 'date-time' },
  account_type: { type: ['string', 'null'] },
  value_bearing_chain: { type: 'boolean', description: 'Derived from the chain — is real value at stake here.' },
  needs_backup_recommendation: {
    type: ['boolean', 'null'],
    description:
      'Delegation-rail accounts only (null otherwise): whether to RECOMMEND a backup signer. A recommendation, never a gate (#1153) — nothing refuses a single-signer account.',
  },
  passport_issuable: {
    type: 'boolean',
    description:
      "Whether THIS deployment can issue this account's agents an Agent Passport a merchant can verify (#4719): an issuable rail, a passport chain, the chain's schema UID registered here, and the receipt verifier on. The dashboard offers the passport opt-in only when this is true.",
  },
} as const

/**
 * An account as the session payloads carry it. `sessionAccountPayload` STRIPS
 * owner_address and passkey_count — the raw signer inputs — and replaces them
 * with the derived answers the UI actually needs (#4719 added `passport_issuable`). The deprecated alias
 * schema went with #2914.
 */
const sessionAccount = {
  type: 'object',
  required: [
    'id', 'account_address', 'chain_id', 'name', 'is_default', 'created_at',
    'account_type', 'value_bearing_chain', 'needs_backup_recommendation', 'passport_issuable',
  ],
  properties: { ...sessionAccountProperties },
} as const

/** The user object every session response carries. */
const sessionUser = {
  type: 'object',
  required: ['id', 'name', 'email', 'wallet_address', 'account_address', 'currency_preference', 'accounts'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: ['string', 'null'] },
    email: { type: 'string' },
    wallet_address: { type: ['string', 'null'] },
    account_address: { type: ['string', 'null'] },
    currency_preference: { type: 'string' },
    accounts: { type: 'array', items: sessionAccount },
  },
} as const


// ── Activity-feed building blocks (#1446) ────────────────────────────────────

/**
 * One payment in an activity list. `explorer_url` and the two lifecycle
 * fields (payment_flow_status, payment_attention_reason) are DERIVED at read
 * time — the first from the chain registry, the others from the
 * machine-payment lifecycle helper — so a client never has to re-derive them.
 */
const activityPayment = {
  type: 'object',
  required: ['type', 'id', 'token', 'amount', 'to', 'status', 'created_at'],
  properties: {
    type: { type: 'string', enum: ['payment'] },
    id: { type: 'string' },
    token: { type: ['string', 'null'] },
    amount_raw: { type: ['string', 'null'] },
    amount: { type: ['string', 'null'] },
    // #3824: the serve-time amount at today's rate, in the user's preferred
    // currency (the preference this feed reads since #3824 — the
    // /transactions route and the dashboard have read it since #3127).
    // Optional and additive: absent until a row is priced, and `null` — not
    // 0 — when the token has no usable quote. The mcp_tool_call branch does
    // not carry these: it is not a transaction-shaped row.
    approx_amount: { type: ['string', 'null'], description: '#3824: the token amount at today’s rate in `approx_currency`; null when no usable price exists — never "0".' },
    approx_currency: { type: 'string', enum: ['SEK', 'USD', 'EUR'], description: '#3824: the currency `approx_amount` is denominated in (the user’s `currency_preference`).' },
    to: { type: ['string', 'null'] },
    status: { type: ['string', 'null'] },
    // #3763: `tx_hash` keeps its FUNDING meaning (Haven's sponsored UserOp,
    // account → delegate); the merchant's settlement travels beside it,
    // named.
    tx_hash: { type: ['string', 'null'], description: 'The FUNDING transaction on the eip3009 bridge — Haven’s sponsored UserOp (account → delegate).' },
    funding_tx_hash: { type: ['string', 'null'], description: '#3763: the EIP-3009 funding leg, named — same value as `tx_hash`.' },
    settlement_tx_hash: {
      type: ['string', 'null'],
      description: '#3763: the merchant’s settlement transaction (delegate → merchant) when an agent reported one, the backend’s settlement sweep detected it on-chain (#3888), or the #4319 proof ladder recorded it (Tier 1 signed header; Tier 2 receipt hash under the flag and its limits), and it verified on-chain (#3475, `machine_metadata.merchant_settlement_tx_hash`). Null is "not recorded", never "failed" — the SDK’s default evidence post reports the funding hash, which the writer refuses, so many eip3009 payments legitimately never get one. See `settlement_tracking` / `settlement_proof` for what Haven knows about it.',
    },
    settlement_scheme: {
      type: ['string', 'null'],
      description: '#3763: which settlement branch moved the money — `eip3009` or `erc7710` — read from the intent’s `machine_metadata`; null when none was recorded.',
    },
    settlement_tracking: {
      type: ['string', 'null'],
      enum: ['verified', 'checking', 'untracked', null],
      description:
        '#4319: what Haven knows about the merchant settlement — `verified`, `checking`, `untracked` (same derivation as the transactions feed\'s camelCase `settlementTracking`, hand-mapped snake_case here). Computed from stored state only.',
    },
    settlement_proof: {
      type: ['string', 'null'],
      enum: ['nonce', 'signed_header', 'receipt', 'legacy', null],
      description: '#4319: which proof the recorded settlement carries — same derivation as the feed\'s `settlementProof`.',
    },
    payment_id: { type: 'string' },
    payment_proof_status: { type: ['string', 'null'] },
    payment_flow_status: { type: ['string', 'null'], description: 'Derived from the payment lifecycle.' },
    payment_attention_reason: { type: ['string', 'null'], description: 'Derived: why this payment needs a human look, if it does.' },
    source: { type: 'string', description: "Falls back to 'direct'." },
    x402_resource_url: { type: ['string', 'null'] },
    x402_merchant_address: { type: ['string', 'null'] },
    counterparty_name: recipientName,
    counterparty_name_source: recipientNameSource,
    delivery_reference: {
      type: ['string', 'null'],
      description:
        '#3778: the non-secret delivery pointer reported with an accepted x402 outcome (merchant, product, value, order id); null when none was reported. Never a redemption code or other credential — those are refused at write.',
    },
    chain_id: { type: ['integer', 'null'] },
    token_address: { type: ['string', 'null'] },
    account_id: { type: ['string', 'null'] },
    account_address: { type: ['string', 'null'] },
    account_name: { type: ['string', 'null'] },
    explorer_url: { type: ['string', 'null'], description: '#3763: the merchant settlement transaction when one is recorded, else the funding transaction; null exactly when the payment has no transaction at all (`tx_hash` null and nothing recorded).' },
    execution_rail: { type: ['string', 'null'], description: 'Which on-chain mechanism moved the money (#799).' },
    delegation_hash: { type: ['string', 'null'], description: 'Which delegation authorized a delegation-rail payment (#829).' },
    confirmed_at: { type: ['string', 'null'] },
    created_at: { type: 'string' },
    agent_id: { type: 'string', description: 'Feed only — the per-agent list already knows the agent.' },
    agent_name: { type: 'string', description: "Feed only; 'Unknown' when the agent row is gone." },
  },
} as const

/** One MCP tool call — the agent-facing audit log entry. */
const activityToolCall = {
  type: 'object',
  required: ['type', 'id', 'tool_name', 'created_at'],
  properties: {
    type: { type: 'string', enum: ['mcp_tool_call'] },
    id: { type: 'string' },
    tool_name: { type: 'string' },
    payment_id: { type: ['string', 'null'], description: 'Set when the call created or advanced a payment.' },
    result_status: { type: ['string', 'null'] },
    next_action: { type: ['string', 'null'] },
    error_code: { type: ['string', 'null'] },
    status_code: { type: ['integer', 'null'] },
    created_at: { type: 'string' },
    agent_id: { type: 'string', description: 'Feed only.' },
    agent_name: { type: 'string', description: 'Feed only.' },
  },
} as const

/** The heterogeneous activity entry, discriminated by `type`. */
// #2055: `activityApproval` is REMOVED from this union, not deprecated in it.
// The approval-request feed entries died with the `approval_requests` table —
// `routes/agent-activity.ts` merges payments and MCP tool invocations and has
// no third source, so a documented `type: 'approval'` branch described a
// response shape the route cannot emit. #2120 already deleted the fabricated
// `type: 'approval'` FIXTURE for this reason; the schema it was fixed against
// was not touched then (#2262). Kept out of the union rather than tombstoned
// inside it: a `oneOf` member is a promise to a code generator, and
// `packages/core/src/api-types.ts` mirrors it into the frontend's
// `ApiSchema<>` imports.
const activityEntry = { oneOf: [activityPayment, activityToolCall] } as const

/**
 * One refused payment attempt (#4323) — the agent Activity tab's third
 * population, served ONLY under `kind=refusals`. Deliberately NOT a member of
 * `activityEntry` above: that union is shared with `/agent-activity/feed`,
 * which serves no refusals, and a `oneOf` member is a promise to a code
 * generator. The refusal read documents its own item schema — the route's
 * 200 response is an `anyOf` of the payment/tool-call shape and this one.
 */
const refusalActivityEntry = {
  type: 'object',
  required: [
    'type',
    'id',
    'created_at',
    'amount',
    'token_symbol',
    'chain_id',
    'merchant_to',
    'resource_url',
    'reason',
    'attempts',
    'approx_amount_usd',
    'approx_amount_eur',
    'approx_amount_sek',
  ],
  properties: {
    type: { type: 'string', enum: ['refusal'] },
    id: { type: 'string', format: 'uuid' },
    created_at: { type: 'string' },
    amount: {
      type: 'string',
      description:
        'ATOMIC token amount — never pre-scaled here. The renderer derives the human amount from the shared registry decimals (core/chains), the same source the refusal ledger books through; the fiat triple below is struck server-side from that same human conversion.',
    },
    token_symbol: { type: 'string' },
    chain_id: { type: 'integer' },
    merchant_to: { type: ['string', 'null'], description: 'The merchant/recipient the attempt named, when one was recorded.' },
    resource_url: { type: ['string', 'null'], description: 'The x402 resource the agent tried to pay, when the attempt was resource-scoped.' },
    counterparty_name: recipientName,
    counterparty_name_source: recipientNameSource,
    reason: {
      type: 'string',
      enum: ['delegation_budget_exceeded', 'delegation_expired', 'no_delegation_for_target', 'relayer_budget', 'onchain_revert'],
      description: 'The closed refusal vocabulary — mirrors the payment_refusals CHECK exactly. The plain words are the frontend\'s one reason-word map, not a wire field.',
    },
    attempts: {
      type: 'integer',
      description:
        'Folded attempts on this row: the 60-second (agent, reason, resource) dedupe increments `attempts` instead of inserting, so one row can stand for several tries. `delegation_budget_exceeded` also covers task-budget and sub-budget caps (the enforcer error codes share the classification).',
    },
    approx_amount_usd: { type: ['string', 'null'], description: 'Serve-time USD at request time; null when the token has no usable quote — never 0.' },
    approx_amount_eur: { type: ['string', 'null'], description: 'Serve-time EUR; same null-for-unknown rule.' },
    approx_amount_sek: {
      type: ['string', 'null'],
      description: 'Serve-time SEK. SEK is serve-time ONLY — `sek_value` is not stored on a refusal (the read shape keeps the write-only posture).',
    },
  },
  additionalProperties: false,
} as const

/** Per-token spend totals, as the stats route shapes them. */
const spendTotals = {
  type: 'array',
  items: {
    type: 'object',
    required: ['token', 'total_spent', 'tx_count'],
    properties: {
      token: { type: ['string', 'null'] },
      total_spent: { type: ['string', 'null'] },
      tx_count: { type: 'integer' },
    },
  },
} as const

/**
 * #3303 (epic #3302): the client-version refusal. Only below a minimum the
 * deployment has explicitly set, only at the payment-initiating routes and
 * (for the signer) sign-context, and always before anything is written.
 */
const clientOutdatedResponse = {
  description:
    'Client outdated (#3303): the `X-Haven-Client` package is below the minimum version this ' +
    'deployment accepts here. Nothing was written or signed. Run `client_update.upgrade_command` ' +
    '(for a connector-installed package it diagnoses the install and prints the exact repair ' +
    'line to run next), then retry the same request.',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['error', 'error_code', 'client_update', 'next_action', 'next_tool_omitted_reason'],
        properties: {
          error: { type: 'string' },
          error_code: { type: 'string', enum: ['client_outdated'] },
          client_update: { $ref: '#/components/schemas/ClientUpdate' },
          next_action: { type: 'string', enum: [AgentPaymentNextAction.StopAndTellUser] },
          next_tool_omitted_reason: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  },
} as const

const errorResponse = {
  description: 'Error response',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string' },
          statusCode: { type: 'integer' },
          details: { type: 'string' },
        },
        additionalProperties: true,
      },
    },
  },
} as const

/**
 * #4821: the 502 an OWNER-SIGNED submit answers with (signer change, single
 * and batch delegation revocation, the re-key's revoke).
 *
 * TWO shapes, told apart by `error_code`:
 * - `submission_outcome_unknown` — the operation was SENT and its answer or
 *   its receipt was lost, so it may have landed. `error` says so and
 *   `user_op_hash` names the operation the bundler received (a 4337 operation
 *   hash, NOT a transaction hash). Do not sign the same operation again:
 *   re-read the account's state first.
 * - `onchain_execution_failed` — a KNOWN failure (an explicit pre-send
 *   rejection, or an operation that landed and reverted, so nothing moved).
 *   `error` keeps the route's existing sentence and retrying is safe.
 */
const ownerSignedSubmitFailureResponse = {
  ...errorResponse,
  description:
    'The submit did not confirm. TWO shapes, told apart by `error_code` (#4821). ' +
    '`submission_outcome_unknown` — the operation was SENT and its answer or its receipt ' +
    'was lost, so it may have landed; `error` says so and `user_op_hash` names the operation ' +
    'the bundler received (a 4337 operation hash, NOT a transaction hash). Do not sign the ' +
    'same operation again: re-read the account state first. ' +
    '`onchain_execution_failed` — a KNOWN failure (an explicit pre-send rejection, or an ' +
    'operation that landed and reverted, so nothing moved); `error` keeps the route\'s ' +
    'existing sentence and retrying is safe.',
} as const

/**
 * #3416: this deployment has no delegation-rail bundler credential for the
 * agent's chain. A configuration state, not a transient failure — retrying
 * gets the same answer until an operator provisions the chain. Nothing was
 * signed, written or charged, and no refusal is booked.
 */
const railUnavailableResponse = {
  ...errorResponse,
  description:
    'This deployment has no delegation-rail bundler credential for the agent\'s chain (#3416). ' +
    'The body carries error_code "rail_unavailable_for_chain" and chain_id. Not transient: a ' +
    'retry gets the same answer until an operator provisions the chain. Nothing was signed, ' +
    'written or charged.',
} as const

/**
 * `POST /payments/{id}/sign`'s typed 502 — #3494's typed failure contract,
 * composed with #3564's booking split. One status, TWO mutually exclusive
 * shapes, split by what the route KNOWS about the submit:
 *
 * Outcome PENDING — `error_code: "submission_outcome_unknown"`: the
 * receipt-unconfirmed submit. `sendUserOperation` resolved but the receipt
 * wait itself errored or timed out, so the UserOp MAY have landed and the
 * funds may have moved. The intent is NOT failed: the row stays `submitted`
 * with the userOpHash recorded, and the submission reconciler resolves it
 * from the bundler's receipt (landed+succeeded → confirmed with its tx_hash;
 * landed+reverted or never seen within the bounded window → failed with the
 * cause). `haven_get_payment_status` is the source of truth: it answers
 * "outcome pending" (next_action check_status_later, do not create a new
 * payment) while unresolved, then the real terminal state. Body: `status:
 * "submitted"`, the `user_op_hash`, and bounded `details`.
 *
 * KNOWN failure — an already-`failed` intent (`failSubmittedIntent` books it
 * first): there is nothing left to retry on this `payment_id` whatever the
 * cause. Five `error_code` values, in the order the route checks them:
 * - `signature_rejected` — the account rejected the UserOperation signature
 *   during on-chain validation (ERC-4337 `AA24 signature error` only).
 *   Update the signer and sign a NEW payment; this `payment_id` cannot be
 *   resubmitted. A fixed remedy `message` and bounded `details`.
 * - `account_validation_failed` — a different ERC-4337 AA2x validation
 *   failure (AA20/AA21/AA22/AA23/AA25/AA26) — a real rejection, but not
 *   evidence the signature itself is wrong, so this code never names the
 *   signer. Create a new payment. A fixed remedy `message` and bounded
 *   `details`.
 * - `task_budget_exceeded` / `delegation_budget_exceeded` — a budget revert
 *   caught at submit (a payment that raced past the create-time pre-check,
 *   or whose pre-check read failed open), re-confirmed from the enforcer's
 *   own current figure. Same body shape the create-time 403 answers —
 *   `task_budget_id`/`remaining_atomic`/`max_atomic`, or
 *   `remaining_atomic`/`shortfall_atomic`/`phase`/`next_action`/`rail`/`asset`
 *   (`asset` on `delegation_budget_exceeded` only, matching create time —
 *   `task_budget_exceeded`'s create-time body never carried it either) — and
 *   like the create-time 403, neither carries a `message` field.
 * - `onchain_execution_failed` — any other on-chain/bundler failure this
 *   route cannot classify more precisely, INCLUDING a submitted UserOp that
 *   executed and reverted on-chain (a KNOWN, confirmed outcome — no funds
 *   moved). Create a new payment. `message` carries the bounded, redacted
 *   on-chain/bundler text when one was recorded, or the literal "On-chain
 *   execution failed" otherwise, and `details` carries the same bounded text
 *   (or `null`).
 *
 * `details` — the underlying bundler/viem failure text, already scrubbed of
 * vendor secrets and capped at 300 characters plus an ellipsis if longer,
 * never the full dump — `null` when nothing was recorded — rides the
 * outcome-pending body and three of the four known-failure non-budget codes
 * (`signature_rejected`, `account_validation_failed`,
 * `onchain_execution_failed`), the latter two with a fixed remedy `message`
 * independent of the on-chain text; `onchain_execution_failed`'s `message`
 * carries the bounded text itself (or the literal fallback).
 */
const signFailureResponse = {
  ...errorResponse,
  content: {
    'application/json': {
      schema: {
        ...errorResponse.content['application/json'].schema,
        properties: {
          ...errorResponse.content['application/json'].schema.properties,
          details: { type: ['string', 'null'] },
          user_op_hash: {
            type: 'string',
            pattern: '^0x[0-9a-fA-F]{64}$',
            description: 'Present only on `error_code: "submission_outcome_unknown"`.',
          },
        },
      },
    },
  },
  description:
    'On-chain submission failed or its outcome is not yet known. TWO mutually exclusive shapes: ' +
    '`error_code: "submission_outcome_unknown"` — the receipt-unconfirmed submit (#3564): the intent ' +
    'is NOT failed, it stays submitted with the user_op_hash recorded and Haven reconciles it from the ' +
    'chain; do not create a new payment — haven_get_payment_status answers the outcome-pending state ' +
    "(next_action check_status_later) and then the real terminal state. Otherwise the intent is already " +
    '`failed` (known cause): `signature_rejected` (AA24 only — update the signer, then pay again), ' +
    '`account_validation_failed` (a different AA2x code, not a signer cause — pay again), ' +
    '`task_budget_exceeded` / `delegation_budget_exceeded` (the same body shape the create-time 403 ' +
    'answers — `asset` on `delegation_budget_exceeded` only — neither carries a `message` field), or ' +
    '`onchain_execution_failed` (including a submitted UserOp that executed and reverted — a confirmed, ' +
    'no-funds-moved outcome — pay again). The non-budget codes carry bounded, redacted `details` ' +
    '(300 characters plus an ellipsis if longer, or `null`); two known-failure codes and the ' +
    'outcome-pending body carry a fixed remedy `message`, while `onchain_execution_failed`\'s `message` ' +
    'carries the bounded text itself (or the literal fallback "On-chain execution failed").',
} as const

/**
 * #3609: the 502 a delegation-rail PREPARE answers when its simulation fails
 * (`modules/payments/prepare-failure.ts`) — `POST /payments` and the x402
 * EIP-3009 funding leg. Two typed shapes, split by the refusal ledger's
 * classifier: `prepare_reverted` (deterministic, not retryable as made) and
 * `prepare_failed` (not a revert — may be transient). `details` is bounded
 * after vendor-secret redaction, the #3494 bound, never the raw viem dump.
 */
const prepareFailureSchemaProperties = {
  ...errorResponse.content['application/json'].schema.properties,
  error_code: { type: 'string', enum: ['prepare_reverted', 'prepare_failed'] },
  refusal_reason: {
    type: 'string',
    enum: ['delegation_expired', 'delegation_budget_exceeded', 'onchain_revert'],
    description: 'Present on `prepare_reverted` only: the refusal ledger\'s classification of the revert.',
  },
  revert_reason: {
    type: ['string', 'null'],
    description:
      'Present on `prepare_reverted` only: the short reason the revert named — a decoded enforcer ' +
      'error (e.g. "ERC20PeriodTransferEnforcer:transfer-amount-exceeded") — ' +
      'printable ASCII, at most 120 characters plus an ellipsis; `null` when it named none. Chain text: ' +
      'display it, never act on it.',
  },
  revert_cause: {
    type: 'string',
    enum: ['insufficient_balance'],
    description:
      '#3731: present on `prepare_reverted` only, and only when the revert was the token\'s own ' +
      'insufficient-balance error ("ERC20: transfer amount exceeds balance" — matched on the same ' +
      'value `revert_reason` reports, so the two cannot disagree): the account does not hold enough ' +
      'of the token. The remedy is FUNDING the account, not a caveat change — the wallet owner adds ' +
      'funds in Haven, then the payment can be re-made. Any other revert carries no `revert_cause`. ' +
      'The refusal ledger still books this as `onchain_revert`; nothing about enforcement changes.',
  },
  message: { type: 'string', description: 'Present on `prepare_reverted` only: the remedy.' },
  details: {
    type: ['string', 'null'],
    description:
      'The underlying bundler/viem failure text, scrubbed of vendor secrets and capped at 300 ' +
      'characters plus an ellipsis — never the full dump.',
  },
} as const

const PREPARE_FAILURE_DESCRIPTION =
  '#3609: the prepare simulation failed. `error_code: "prepare_reverted"` — the redemption REVERTED ' +
  'in execution (a decoded reason, a named caveat-enforcer error, the timestamp caveat\'s text, or a ' +
  'gas-estimation execution revert): nothing was signed or moved, and the same payment reverts again on every retry; ' +
  '`refusal_reason` and `revert_reason` name it, and the refusal is booked in the ledger. ' +
  '#3731: when the revert was the token\'s own insufficient-balance error the body also carries ' +
  '`revert_cause: "insufficient_balance"` and a funding-first `message` — the account needs funds, not a caveat change. ' +
  '`error_code: "prepare_failed"` — anything else: a bundler, RPC or transport failure (nothing ' +
  'booked); an ERC-4337 validation failure the bundler words as a revert (an AA code such as AA25 ' +
  'or AA31), which may clear on its own; or a revert with no nameable execution cause. A classified ' +
  'one is booked as the classifier says (usually onchain_revert), as before #3609. Both ' +
  'carry bounded, redacted `details` (for a viem error, its short message and cause, never the ' +
  'request dump). A task-budget revert a ' +
  'fresh read confirms is answered by the typed 403 instead on both routes (#3500), and on ' +
  'POST /payments a confirmed period-budget revert too (#3503); the funding leg has no period re-read.'

/**
 * #2918: the accounting connection routes gate on `config.hosted &&
 * config.accountingEnabled` — NOT the account entitlement, which stays the
 * feed's gate (#2861). Same 404 body shape as `requireAccountingFeed`
 * (`{ error: 'Not found' }`), so a deployment with the feature off does not
 * advertise it by answering differently. `/accounting/providers` is exempt
 * (it stays session-only so the Coming soon page, #2869, can still list
 * platforms), and the OAuth callback never answers this — it redirects with
 * `reason=feature_off` instead, documented on that route's 302.
 */
const accountingFeatureGate404 = {
  ...errorResponse,
  description: 'The deployment is not hosted, or the accounting feature flag is off.',
} as const

/**
 * The signing handoff on the 201 of `POST /payments` — and, through
 * `X402SignablePayment`, on the x402 authorize 200/201.
 *
 * #2105 (found by review): this described the RETIRED AllowanceModule signing
 * scheme, on the live rail's primary success response. It required
 * `components.{safe, payment_token, payment, nonce}` — the
 * `executeAllowanceTransfer` argument list — was `additionalProperties: false`,
 * and therefore actively FORBADE the `signature_scheme` and `typed_data` that
 * the live handlers emit (`routes/payments.ts` 201, and
 * `modules/x402/delegation-authorize.ts`). An integrator following it would
 * sign a bare hash with raw ECDSA and look for a nonce that is not there.
 *
 * What the two live emitters actually send: `hash` + `signature_scheme:
 * 'eip712_userop'` + `typed_data` (the payload the account validates verbatim —
 * NEVER the bare 4337 hash, the #829 lesson) + `components` + `instructions`.
 * `components` carries `account`/`token`/`to`/`amount` on the direct-payment
 * path and additionally `safe` on the x402 funding path, which is why the
 * required set is their intersection while both fields are declared.
 *
 * One shape this schema deliberately does NOT admit: `replayIntentBody`'s
 * legacy fall-through in `routes/payments.ts` still builds the old
 * `sign_hash` + `{safe, payment_token, payment, nonce}` body for an intent
 * whose `execution_rail` is not `delegation`. It is unreachable — the only
 * live insert (`insertDelegationIntent`, at the one call site in POST
 * /payments) pins `executionRail: 'delegation'` AND a `preparedUserOp`, the
 * retired-rail gate returns before the replay lookup, and the lookup itself
 * requires a still-`pending_signature`, unexpired row. Reaching it needs a
 * pre-#1986 row that outlived the intent TTL. Documenting the live shape
 * strictly is the right trade: the alternative is widening the contract of
 * the only rail that can pay to accommodate a row that cannot exist.
 */
const paymentSignData = {
  type: 'object',
  required: ['hash', 'signature_scheme', 'typed_data', 'components', 'instructions'],
  properties: {
    hash: {
      type: 'string',
      pattern: '^0x[0-9a-fA-F]{64}$',
      description:
        'The UserOperation hash. Present for reference and replay-matching — do NOT sign it ' +
        'directly; sign `typed_data`.',
    },
    signature_scheme: {
      type: 'string',
      enum: ['eip712_userop'],
      description:
        'The delegation rail\'s only scheme. The retired AllowanceModule rail\'s raw-ECDSA-over-' +
        '`hash` scheme died with it (#1986) and is not offered here.',
    },
    typed_data: {
      type: 'object',
      additionalProperties: true,
      description:
        'The EIP-712 payload to sign VERBATIM with the delegate key. The account validates this, ' +
        'not `hash`.',
    },
    components: {
      type: 'object',
      required: ['token', 'to', 'amount'],
      properties: {
        account: { ...address, description: 'The delegator account the UserOperation runs on.' },
        // #2914: `payer_account` replaced the deprecated `safe` key here. It
        // is deliberately NOT `account` above — `account` already means the
        // *delegate* account address on this funding shape, a different
        // address (owner review on #2906: merging the two would make the
        // SDK's receipt-payer read resolve to the wrong address).
        payer_account: { ...address, description: 'Present on the x402 funding shape only. Same value as the deprecated `safe`.' },
        token: address,
        to: address,
        amount: { type: 'string', description: 'Atomic token amount.' },
      },
      // CLOSED, and deliberately: both live emitters produce exactly the five
      // fields declared above, so `additionalProperties: true` bought nothing
      // and cost `expectMatchesSpec` its teeth on this object (a schema that
      // opts into `true` keeps it, and an undeclared field then passes).
      additionalProperties: false,
    },
    instructions: { type: 'string' },
  },
  additionalProperties: false,
} as const

/**
 * #2960 — one party vocabulary for "who paid", additive alongside every
 * existing lone `payer*` field (same discipline as #2907's dual-emit, but
 * these four are not same-value twins of a single old field — they are
 * DISTINCT addresses, so this is a new composite object, not an alias).
 * Flat and closed (#2888 — no `$ref` inside `allOf`): a plain object of four
 * nullable addresses.
 *
 *   treasury_account — the owner's smart account the funds actually left
 *     (`smart_accounts.account_address` / `machine_payment_evidence.payer_address`).
 *   delegate         — the agent's signing EOA (`agents.delegate_address`).
 *   delegate_account — the agent's delegate SMART account, the erc7710
 *     `delegator` / the merchant's `PAYMENT-RESPONSE.payer` and invoice buyer
 *     on that scheme. Persisted at authorize time on
 *     `payment_intents.machine_metadata.delegate_account_address` (both
 *     delegation-rail legs write it). Null for rows authorized before #2960
 *     and on the legacy rail, where no such account exists.
 *   merchant         — `payTo`.
 *
 * On an EIP-3009 payment `delegate` is what the merchant calls "payer"; on
 * an erc7710 payment it is `delegate_account` instead — the two schemes
 * disagree about which of THESE FOUR the merchant-visible payer is, which is
 * exactly the collision #2960 exists to name explicitly instead of leaving
 * implicit in a single ambiguous `payer` field.
 */
/**
 * #3332: the paying agent's owner's company details, additive alongside the
 * address quadruple above — present only when `HAVEN_OWNER_COMPANY_DETAILS`
 * is on AND the owner has saved company details; absent otherwise (never
 * `null` — a caller distinguishes "not on this deployment / not filled in"
 * from "filled in with a genuinely empty field", which none of these are,
 * since the row's own CHECK constraints refuse an empty legal name, country
 * or organisation number).
 *
 * `vies_status` here mirrors the settings copy's own naming discipline
 * (`docs/product/agent-passport.md:71`): Haven never renders a `valid` VIES
 * result as "verified" anywhere, and this field is named for what VIES
 * itself calls it, not for that word.
 */
const partiesBuyerSchema = {
  type: 'object',
  required: ['legal_name', 'country', 'org_number', 'vat_number', 'vies_status', 'vies_checked_at'],
  properties: {
    legal_name: { type: 'string' },
    country: { type: 'string', pattern: '^[A-Z]{2}$', description: 'ISO 3166-1 alpha-2.' },
    org_number: { type: 'string' },
    vat_number: { type: ['string', 'null'] },
    vies_status: {
      type: ['string', 'null'],
      enum: ['pending', 'valid', 'invalid', 'not_verifiable', null],
    },
    vies_checked_at: { type: ['string', 'null'], format: 'date-time' },
  },
  additionalProperties: false,
} as const

const partiesSchema = {
  type: 'object',
  required: ['treasury_account', 'delegate', 'delegate_account', 'merchant'],
  properties: {
    treasury_account: { anyOf: [address, { type: 'null' }], description: 'The owner smart account the funds left.' },
    delegate: { anyOf: [address, { type: 'null' }], description: "The agent's signing EOA." },
    delegate_account: {
      anyOf: [address, { type: 'null' }],
      description:
        "The agent's delegate smart account (erc7710 `delegator`), persisted at authorize time. Null for rows authorized before #2960 and on the legacy rail.",
    },
    merchant: { anyOf: [address, { type: 'null' }], description: '`payTo`.' },
    buyer: {
      $ref: '#/components/schemas/PartiesBuyer',
      description:
        "The paying agent's owner's company details, when the owner has saved them and the deployment has the feature on (#3332). Present only on `GET /payments/:id/receipt` and `GET /machine-payments/receipts` — never on `GET /machine-payments/:id/status` or the `POST /machine-payments/evidence` attach echo, even with the feature on (out of scope for #3332; see docs/product/owner-company-details.md). Absent otherwise.",
    },
  },
  additionalProperties: false,
} as const

const agentPaymentStatus = {
  type: 'object',
  required: [
    'payment_id',
    'kind',
    'rail',
    'status',
    'phase',
    'next_action',
    'amount',
    'token',
    'resource_url',
    'merchant_address',
    'tx_hash',
    'expires_at',
    'chain_id',
    'message',
  ],
  properties: {
    payment_id: uuid,
    kind: {
      type: 'string',
      enum: ['payment_intent', 'approval_request'],
      description:
        'Always `payment_intent` in practice. `approval_request` is kept for wire compatibility ' +
        'in the #2055 style: the approval queue died with the Safe rail and `approval_requests` ' +
        'was dropped (migration 070), so no payment can resolve to that kind any more — but the ' +
        'value stays declared because the backend\'s own status type still carries it and this ' +
        'route still serializes the field. Do not write a branch on it.',
    },
    rail: { $ref: '#/components/schemas/AgentPaymentRail' },
    status: { type: 'string' },
    phase: { $ref: '#/components/schemas/AgentPaymentPhase' },
    next_action: { $ref: '#/components/schemas/AgentPaymentNextAction' },
    amount: { type: 'string', description: 'Human-readable token amount.' },
    token: { type: 'string' },
    resource_url: { type: ['string', 'null'], format: 'uri' },
    merchant_address: { anyOf: [address, { type: 'null' }] },
    payer_address: {
      anyOf: [address, { type: 'null' }],
      deprecated: true,
      description: 'Delegate EOA captured on a payment intent. Deprecated: same value as `parties.delegate`; prefer `parties`.',
    },
    // #2960: additive alongside `payer_address` above — the party quadruple,
    // not a same-value twin of it (`payer_address` is `delegate` only).
    parties: { $ref: '#/components/schemas/Parties' },
    tx_hash: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{64}$' },
    expires_at: isoDateTime,
    chain_id: { type: 'integer' },
    message: { type: 'string' },
    // #3420: the delivered half of the settle vocabulary, additive alongside
    // `delivered: true` on the settle/complete tool answers. Present (true)
    // only when a machine_payment_evidence row records the merchant's
    // response; omitted — never false — when the backend does not know.
    delivered: { type: 'boolean', description: 'True when the merchant answered 2xx and the response is recorded (evidence row). Omitted when unknown.' },
    // #3564: additive outcome-pending visibility, the same honesty rule as
    // `delivered` — present (true) only while the payment's submit is
    // receipt-unconfirmed and not yet reconciled from the chain; omitted —
    // never false — on every other row.
    submission_outcome_pending: {
      type: 'boolean',
      description:
        'True while the payment was submitted but its on-chain outcome is not known yet (#3564): ' +
        'do not create a new payment — the status becomes the real outcome once Haven reconciles ' +
        'it from the chain. Omitted on every other row.',
    },
    // #3475 follow-up
    settlement_scheme: {
      anyOf: [
        { type: 'string', enum: ['eip3009', 'erc7710'] },
        { type: 'null' },
      ],
      description:
        'Which settlement branch this x402 payment runs (#946), from machine_metadata. Null on the ' +
        'legacy rail, on any x402 intent whose scheme metadata predates #946, or any stored value ' +
        'outside this enum.',
    },
    // #5030: the required checkout-details field names the merchant's challenge
    // carried, recorded at authorize. Present only when it asked for at least
    // one; absent otherwise (a challenge that asked for nothing, or a row
    // authorized before #5030). `haven_submit` reads it when the stored
    // challenge itself cannot be read, so a failed read still fails closed for
    // a payment whose challenge asked for a required detail.
    checkout_details_required_fields: {
      type: 'array',
      items: { type: 'string', enum: ['receipt_email', 'billing_address', 'shipping_address'] },
      description:
        'The required checkout-details field names the merchant challenge carried, recorded at ' +
        'authorize (#5030). Field names only, never the owner\'s values. Omitted when the challenge ' +
        'asked for no required field, and on rows authorized before #5030.',
    },
    merchant_settlement_recorded: {
      type: 'boolean',
      description:
        'True only when an eip3009 payment\'s merchant settlement transaction is already recorded and ' +
        'on-chain-verified (#3475). Always omitted on erc7710, whose one settlement transaction IS the ' +
        'confirmed intent rather than a separately recorded hash. Omitted — never false — when unknown.',
    },
    // #4530
    merchant_settlement_tx_hash: {
      type: 'string',
      pattern: '^0x[0-9a-fA-F]{64}$',
      description:
        'The merchant settlement transaction Haven recorded and verified on-chain (#4530) — the ' +
        'transaction `merchant_settlement_recorded` reports, named so a status read can confirm WHICH ' +
        'one was recorded (the settlement sweep records one the agent never reported). Present only ' +
        'when `merchant_settlement_recorded` is; omitted otherwise, and never the merchant\'s ' +
        'unverified echo. A public on-chain transaction id, not a secret.',
    },
    // #3494
    failure_reason: {
      type: ['string', 'null'],
      description:
        'A bounded, redacted cause for a `failed` payment — the stored error message (already scrubbed of ' +
        'vendor secrets before it was written), capped so a viem/bundler dump never rides this response. ' +
        'Present (possibly `null`, when no message was recorded) only when `status` is `failed`; omitted on ' +
        'every other status.',
    },
    // #3518: WHICH budget metered this payment — recorded at authorize
    // (migration 053), the settle summary's join key for its allowance
    // block. Omitted on the legacy rail and on rows predating migration
    // 053, matching the handler's omit-when-absent honesty rule.
    budget_delegation_hash: {
      type: 'string',
      pattern: '^0x[0-9a-fA-F]{64}$',
      description:
        'The budget delegation that metered this payment (#1059), recorded at authorize. The settle ' +
        'summary keys its allowance rows on this — the budget that PAID, never a re-derived ' +
        '(token, payee) first match. Omitted on the legacy rail and on intents predating migration 053.',
    },
    // Present when the fee module quotes a nonzero fee for this rail
    // (`modules/fee/index.ts` — dark today: amount "0", applied false).
    fee: {
      type: ['object', 'null'],
      properties: {
        amount: { type: 'string' },
        token: { type: 'string' },
        basis_points: { type: 'integer' },
        applied: { type: 'boolean' },
      },
      required: ['amount', 'token', 'basis_points', 'applied'],
      additionalProperties: false,
    },
    amount_atomic: { type: ['string', 'null'] },
    asset: { anyOf: [address, { type: 'null' }] },
    network: { type: ['string', 'null'] },
    description: {
      type: ['string', 'null'],
      description:
        "What the payment was for, in the merchant's own words — untrusted display text. On x402 it is the " +
        "402's `resource.description` (persisted at authorize since #3610; read from the stored 402 on older " +
        'rows), control and bidi characters stripped, trimmed and cut at 300 code points plus an ellipsis. ' +
        'Null when the merchant gave none.',
    },
    idempotency_key: { type: ['string', 'null'] },
    x402: { $ref: '#/components/schemas/RailContext' },
    // #2888: flat and closed, NOT `allOf: [RailContext, {...}]` — an allOf
    // member is validated independently, so a field this object needs
    // (`challenge_id`) that only the second member declares fails the FIRST
    // member's `additionalProperties: false` the moment both members close.
    // Duplicates `RailContext`'s fields rather than referencing it.
    mpp: {
      type: 'object',
      required: ['amount_atomic', 'asset', 'network', 'resource_url', 'merchant_address', 'description', 'idempotency_key'],
      properties: {
        amount_atomic: { type: ['string', 'null'] },
        asset: { anyOf: [address, { type: 'null' }] },
        network: { type: ['string', 'null'] },
        resource_url: { type: ['string', 'null'], format: 'uri' },
        merchant_address: { anyOf: [address, { type: 'null' }] },
        description: { type: ['string', 'null'] },
        idempotency_key: { type: ['string', 'null'] },
        challenge_id: { type: ['string', 'null'] },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const

// #2105: `X402PendingApproval` left this union with the 202 that carried it.
// A `oneOf` member is a branch an integrator writes code for, so an
// unreachable member is not a harmless leftover — it is an instruction.
const x402AuthorizeResponse = {
  oneOf: [
    { $ref: '#/components/schemas/X402SignablePayment' },
    { $ref: '#/components/schemas/X402ConfirmedPayment' },
    { $ref: '#/components/schemas/AgentPaymentStatus' },
  ],
} as const

// #2105: this string is attached to every AGENT-AUTHENTICATED operation — 26 of
// the document's 134 — so the primitive it names is the one an integrator
// building against the agent API reads first. It named "on-chain
// Safe module state" — the retired AllowanceModule (#1986). The live
// enforcement primitive is the agent's owner-signed budget delegation, enforced
// by the DelegationManager's audited caveat enforcers at redemption. The
// three-way identity/authority/enforcement split is unchanged; only the
// primitive holding the third term moved.
const bearerIdentityDescription =
  'Agent API keys identify the calling Haven agent only. API auth is identity; signature is authority; the on-chain budget delegation — its caveat enforcers, checked by the DelegationManager at redemption — is enforcement. API keys alone cannot move funds or authorize payment execution.'

export const openapiSpec = {
  openapi: '3.1.0',
  jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
  info: {
    title: 'Haven Agent Payment API',
    version: '0.1.0',
    summary: 'Machine-readable contract for Haven agent payments.',
    description:
      'Haven is non-custodial smart account software. These endpoints let authenticated agents create payment intents, fetch payment state, and relay independently signed payment payloads. Haven never receives the agent delegate private key and never treats an API key as payment authority.',
  },
  servers: [
    { url: 'https://havenbackend-production-8a00.up.railway.app', description: 'Production Railway backend' },
    { url: 'http://localhost:3001', description: 'Local development backend' },
  ],
  tags: [
    { name: 'Health' },
    { name: 'Agents' },
    { name: 'Organizations' },
    { name: 'Connect Agent 2' },
    { name: 'Payments' },
    {
      name: 'x402',
      description:
        'Agent-side x402 payment authorization for independently signed payment payloads. Haven never receives the agent delegate private key and never treats an API key as payment authority.',
    },
    { name: 'Machine payments' },
    {
      name: 'Merchant',
      description:
        'The receive-only merchant key\'s routes (#4897, epic #4885). Authenticated by a Sales key (`sk_merchant_...`), never a session or an agent key. Nothing here moves funds or signs.',
    },
    { name: 'Transactions' },
    { name: 'Delegations' },
    {
      name: 'SubBudgets',
      description:
        'Sub-budgets (#3330): a budget one agent re-delegates to another agent in the same account, as an ERC-7710 child of the delegating agent\'s own budget delegation. Payments authorized through one redeem the three-link chain [grant, parent child, budget].',
    },
    {
      name: 'Webhooks',
      description:
        'Inbound provider callbacks (#3019). Authenticated by a per-connection capability URL token plus the provider HMAC signature — never a session.',
    },
    {
      name: 'Ops',
      description:
        'The internal ops console (#3509, epic #3507): founders-only, read-only, GitHub sign-in. Every route answers 404 on a deployment that does not configure it. Nothing here moves funds, signs, or acts as a user.',
    },
  ],
  paths: {
    '/openapi.json': {
      get: {
        tags: ['Health'],
        operationId: 'getOpenApiSpec',
        summary: 'Fetch this OpenAPI document.',
        security: [],
        responses: {
          '200': {
            description: 'OpenAPI 3.1 document for the Haven Agent Payment API.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
        },
      },
    },
    '/': {
      get: {
        tags: ['Health'],
        operationId: 'getApiRoot',
        summary: 'What this service is, and where its machine-readable contract lives.',
        description:
          'Unauthenticated root document (#2530). An agent handed only a backend URL had ' +
          'nothing to read and had to guess the spec path. Deliberately thin and ' +
          'non-sensitive: names, paths, and which credential each door wants — no version ' +
          'or build identifier, which would fingerprint the deployment and buy an agent nothing.',
        security: [],
        responses: {
          '200': {
            description: 'The API root document.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ApiRootDocument' },
              },
            },
          },
        },
      },
    },
    '/discovery': {
      get: {
        tags: ['Health'],
        operationId: 'getDiscovery',
        summary: 'Public, read-only facts an agent client needs to configure itself.',
        description:
          'The environment as data (#2531): which connector package this deployment hands ' +
          'out, which hosted MCP it points at, which chains it serves, and where its spec ' +
          'is. Every value is already public elsewhere — this route re-serves them together ' +
          'so the frontend capability manifest does not restate the backend\'s env logic. ' +
          'Never per-user or per-agent data, no relayer address, nothing from /health.',
        security: [],
        responses: {
          '200': {
            description: 'Public deployment facts.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DiscoveryDocument' },
              },
            },
          },
        },
      },
    },
    '/auth/device/start': {
      post: {
        tags: ['Auth'],
        operationId: 'startDeviceAuthorization',
        summary: 'Begin a browser-approved CLI login (#2526).',
        description:
          'RFC 8628-shaped device authorization. Unauthenticated: this is where a CLI begins, ' +
          'so that an agent driving it never has to hold its user\'s password. Returns a user ' +
          'code the human types at `verification_url` and a device code the client polls with. ' +
          'Both are stored hashed; the grant expires in 10 minutes.',
        security: [],
        requestBody: {
          // Required since #3030: the plugin validates whatever arrives against
          // the object schema (an absent body is not an object), and the one
          // client — the CLI — always sends `{ client_label }`, so declaring
          // the body optional described a shape the enforced route could not
          // honour.
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  client_label: {
                    type: 'string',
                    description:
                      'What the client calls itself, shown on the approval screen. Free text ' +
                      'from an unauthenticated caller: TRUNCATED to 80 characters and stripped of control ' +
                      'characters server-side (never refused for length — a long hostname must not fail ' +
                      '`haven login`, #3030), and rendered as text, never as markup.',
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'A pending grant.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/DeviceAuthorizationStart' } },
            },
          },
        },
      },
    },
    '/auth/device/lookup': {
      post: {
        tags: ['Auth'],
        operationId: 'lookupDeviceAuthorization',
        summary: 'Read what a pending CLI login is asking for, before deciding.',
        description:
          'Requires an ordinary owner session, like `approve`, and is likewise absent from ' +
          'the owner-CLI allow-list. It exists so the approval screen can show the ' +
          'requester\'s own `client_label` BEFORE the button rather than after it: every ' +
          'code looks alike, so the label is the only thing that lets a human notice they ' +
          'are being asked to approve somebody else\'s login. The label is attacker-' +
          'controlled text — bounded and stripped of control characters on the way in, and ' +
          'rendered as text, never as markup, on the way out. Wrong, expired and ' +
          'already-decided codes all answer 404 alike, so this is not an enumeration oracle.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['user_code'],
                properties: {
                  user_code: { type: 'string', description: 'As shown to the human; case and dashes are ignored.' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The pending grant\'s label and expiry — deliberately nothing else.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    client_label: { type: 'string', nullable: true },
                    expires_at: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
          '404': { description: 'No pending approval for that code.' },
        },
      },
    },
    '/auth/device/approve': {
      post: {
        tags: ['Auth'],
        operationId: 'approveDeviceAuthorization',
        summary: 'Approve or deny a pending CLI login (dashboard session only).',
        description:
          'Requires an ordinary owner session. An `owner_cli` token is deliberately NOT ' +
          'accepted here — a CLI session approving further CLI sessions would turn one ' +
          'human approval into an unbounded grant. A wrong, expired or already-decided code ' +
          'all answer 404 alike, so codes cannot be enumerated by a signed-in caller.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['user_code'],
                properties: {
                  user_code: { type: 'string', description: 'As shown to the human; case and dashes are ignored.' },
                  deny: { type: 'boolean', description: 'Deny instead of approving.' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': { description: 'The grant\'s new state.' },
          '404': { description: 'No pending approval for that code.' },
        },
      },
    },
    '/auth/device/token': {
      post: {
        tags: ['Auth'],
        operationId: 'redeemDeviceAuthorization',
        summary: 'Poll for the session token once a human has approved.',
        description:
          'Unauthenticated by design: the device code IS the credential. Answers ' +
          '`authorization_pending` until approved, then the session token exactly once — ' +
          'redemption is a single-use claim, so a poll loop that fires twice mints one ' +
          'session, not two. The token carries `purpose: owner_cli`, which every ' +
          'authenticated route refuses unless it is on the owner-CLI allow-list ' +
          '(`middleware/owner-cli.ts`): agents (including building an unsigned budget ' +
          'delegation and preparing a revoke, both signed by the owner), connect setups, ' +
          'contacts, feedback and read-only account context — never signer changes, ' +
          're-keying, the user\'s own credentials, provisioning, transfers, or delegation ' +
          'activation/submit. The human keeps every signature.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['device_code'],
                properties: { device_code: { type: 'string' } },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': { description: 'The owner-CLI session token.' },
          '400': {
            description:
              'authorization_pending | slow_down | expired_token | access_denied. An unknown ' +
              'code and an expired one answer alike, so one cannot be used to probe the other.',
          },
        },
      },
    },
    '/health': {
      get: {
        tags: ['Health'],
        operationId: 'getHealth',
        summary: 'Check public backend and database health.',
        security: [],
        responses: {
          '200': {
            description: 'Backend is healthy.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HealthResponse' },
              },
            },
          },
          '503': {
            description: 'Backend is reachable but degraded.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HealthResponse' },
              },
            },
          },
        },
      },
    },
    '/health/ops': {
      get: {
        tags: ['Health'],
        operationId: 'getOperationsHealth',
        summary: 'Read operator-only backend diagnostics.',
        description:
          'Requires the deployment-configured `HAVEN_OPS_TOKEN` in `X-Haven-Ops-Token`. ' +
          'Returns 404 when the token is not configured, so deployments do not expose diagnostics by default.',
        security: [],
        parameters: [
          {
            name: 'X-Haven-Ops-Token',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': {
            description: 'Operator diagnostics.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/HealthOpsResponse' } },
            },
          },
          '401': { ...errorResponse, description: 'The operator token is missing or invalid.' },
          '404': { ...errorResponse, description: 'Operator diagnostics are not configured on this deployment.' },
        },
      },
    },
    // ── Ops console (#3509, epic #3507) ──────────────────────────────────
    // Founders-only and READ-ONLY. Every /ops/* route answers 404 unless the
    // deployment configures OPS_*, decided before validation runs.
    '/ops/auth/github/start': {
      get: {
        tags: ['Ops'],
        operationId: 'startOpsSignIn',
        summary: 'Begin an ops console sign-in with GitHub.',
        description:
          'Redirects the browser to GitHub (no scopes requested) with a signed, 10-minute `state` carrying `return_to` and `nonce`. ' +
          '`return_to` must exactly equal one of the deployment\'s `OPS_REDIRECT_ORIGINS` (scheme, host and port; no prefix, suffix or wildcard matching). ' +
          'Returns 404 when the ops console is not configured on this deployment.',
        security: [],
        parameters: [
          { name: 'return_to', in: 'query', required: true, schema: { type: 'string', maxLength: 2048 }, description: 'The ops app origin to return to.' },
          { name: 'nonce', in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,128}$' }, description: 'The ops app\'s nonce, echoed back in the redirect fragment.' },
        ],
        responses: {
          '302': { description: 'Redirect to GitHub\'s authorize page.' },
          '400': { ...errorResponse, description: '`return_to` is not an allowed ops origin.' },
          '404': { ...errorResponse, description: 'The ops console is not configured on this deployment.' },
          '429': errorResponse,
        },
      },
    },
    '/ops/auth/github/callback': {
      get: {
        tags: ['Ops'],
        operationId: 'finishOpsSignIn',
        summary: 'Finish an ops console sign-in (GitHub redirects here).',
        description:
          'Verifies the `state` this backend issued, re-checks its origin against `OPS_REDIRECT_ORIGINS`, exchanges the code, reads the GitHub user and discards GitHub\'s token. ' +
          'An allowlisted numeric GitHub id (with 2FA, when GitHub reports it) is redirected to `<origin>/#token=<ops token>&nonce=<nonce>`; every other outcome to `<origin>/#error=<code>&nonce=<nonce>` ' +
          '(`not_allowed`, `two_factor_required`, `github_denied`, `github_unavailable`, `missing_code`). Every sign-in that reaches a GitHub identity (allowed, `not_allowed` or `two_factor_required`) is audited first; a failed audit write answers 503 and issues nothing. `github_denied`, `github_unavailable` and `missing_code` have no identity to record.',
        security: [],
        parameters: [
          { name: 'code', in: 'query', schema: { type: 'string', maxLength: 512 }, description: 'Authorization code from GitHub.' },
          { name: 'state', in: 'query', schema: { type: 'string', maxLength: 4096 }, description: 'The signed state `start` issued.' },
          { name: 'error', in: 'query', schema: { type: 'string', maxLength: 256 }, description: 'Present when the user declined.' },
          { name: 'error_description', in: 'query', schema: { type: 'string', maxLength: 2048 } },
          { name: 'error_uri', in: 'query', schema: { type: 'string', maxLength: 2048 } },
        ],
        responses: {
          '302': { description: 'Redirect back to the ops app with a token or an error code in the fragment.' },
          '400': { ...errorResponse, description: 'The state is missing, forged, expired, or names an origin no longer allowed.' },
          '404': { ...errorResponse, description: 'The ops console is not configured on this deployment.' },
          '429': errorResponse,
          '503': { ...errorResponse, description: 'The sign-in could not be audited, so nothing was issued.' },
        },
      },
    },
    '/ops/me': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsSession',
        summary: 'Read the signed-in ops operator.',
        security: [{ OpsJwt: [] }],
        responses: {
          '200': {
            description: 'The operator the ops token belongs to.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsSession' } } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The ops console is not configured on this deployment.' },
        },
      },
    },
    '/ops/overview': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsOverview',
        summary: 'Platform-wide counts for the ops console.',
        description:
          'Counts only: users, smart accounts per chain split by account_type (retired legacy_safe rows stay visible apart), agents by status, active agent delegations, and payment intents and payment refusals in the last 24 h. ' +
          'Reads through the read-only ops database role and writes one audit row before answering; a failed audit write answers 503 with nothing returned. ' +
          'Returns 404 while the deployment has no read-only ops database configured.',
        security: [{ OpsJwt: [] }],
        responses: {
          '200': {
            description: 'The counts.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsOverview' } } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The ops console (or its read-only database) is not configured.' },
          '503': { ...errorResponse, description: 'The read could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/sponsored-gas': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsSponsoredGas',
        summary: 'Sponsored UserOp gas cost per merchant per day.',
        description:
          'What the delegation-rail gas sponsorship costs (#3837): every UserOp submitted through the payment path, ' +
          'tagged direct vs x402 funding leg, bucketed per UTC day — x402 funding legs by the merchant host from the ' +
          'joined payment intent (null when the intent has no resource URL), direct payments as their own null-host bucket. ' +
          'Gas is the EntryPoint receipt actualGasCost (includes preVerificationGas; the l1Fee is not added) and is priced ' +
          'at VIEW time — eth_priced_at says so. Value moved is the confirmed intents\' usd_value. Reads through the ' +
          'read-only ops database role and writes one audit row before answering.',
        security: [{ OpsJwt: [] }],
        responses: {
          '200': {
            description: 'The per-merchant-per-day buckets for the trailing window.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsSponsoredGas' } } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The ops console (or its read-only database) is not configured.' },
          '503': { ...errorResponse, description: 'The read could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/feedback': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsFeedback',
        summary: 'The last 7 days of CLI feedback, masked, one page.',
        description:
          'The console\u2019s Feedback page (#3602): messages sent with `haven feedback submit` (#3597), newest first, capped at 50. ' +
          'Only unexpired rows are listed (every feedback read filters expires_at > now(); retention is 7 days). The message text is masked to a character count — no content — and the submitter\u2019s email is masked; the unmasked text leaves only through POST /ops/reveal (target_type feedback, field text), audited. ' +
          'Reads through the read-only ops database role and writes one audit row before answering; a failed audit write answers 503 with nothing returned. ' +
          'Returns 404 while the deployment has no read-only ops database configured.',
        security: [{ OpsJwt: [] }],
        responses: {
          '200': {
            description: 'The masked feedback page.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsFeedbackList' } } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The ops console (or its read-only database) is not configured.' },
          '503': { ...errorResponse, description: 'The read could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/search': {
      get: {
        tags: ['Ops'],
        operationId: 'searchOps',
        summary: 'Find customer records by a pasted id, address, tx hash or email prefix.',
        description:
          'Detects the key type: a UUID matches users, agents and payment intents; an address (0x + 40 hex) matches smart accounts and agent delegate addresses; a tx hash (0x + 64 hex) matches payment intents and, as a typed system_tx hit with no user link, outbound system transactions; anything else is a case-insensitive email prefix of at least 3 characters. ' +
          'At most 20 hits per lookup. The lookups run one after another inside a 5 s total budget; lookups that did not complete are listed in timed_out and the hits found so far are returned. ' +
          'Emails are masked. The audit row stores the key type and the masked term, never the raw query. Returns 404 while the deployment has no read-only ops database configured.',
        security: [{ OpsJwt: [] }],
        parameters: [
          {
            name: 'q',
            in: 'query',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 320 },
            description: 'What to look up: a UUID, an address, a tx hash, or an email prefix.',
          },
        ],
        responses: {
          '200': {
            description: 'The hits, and any lookups that ran out of time.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsSearchResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The ops console (or its read-only database) is not configured.' },
          '429': errorResponse,
          '503': { ...errorResponse, description: 'The search could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/users/{id}': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsUser',
        summary: "One customer's record, masked, for support.",
        description:
          "The user (email and name masked), their smart accounts per chain with account_type, their agents with status, their agents' active delegations (budget shape, recipient pin, window), and their last 50 payment intents and last 50 payment refusals. " +
          'Payment-intent error messages are stored redacted of vendor secrets. Company details, machine metadata, hashes, signatures and delegation bodies are never returned. ' +
          'Reads through the read-only ops database role and writes one audit row before answering. Returns 404 for an unknown user, or while the deployment has no read-only ops database configured.',
        security: [{ OpsJwt: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'The masked record.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsUserDetail' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such user, or the ops console (or its read-only database) is not configured.' },
          '503': { ...errorResponse, description: 'The read could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/users/{id}/onchain': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsUserOnchain',
        summary: "The chain's view of one customer's accounts, next to the database's.",
        description:
          "Per smart account: whether code exists on-chain (deployed vs counterfactual, best-effort — a lagging RPC node can report a deployed account as having no code), and per ACTIVE stored delegation whether the DelegationManager reports it disabled on-chain and the period enforcer's remaining budget. A failed budget read renders 'unavailable', never a remaining figure. " +
          'Accounts that are not delegation-rail rows (legacy_safe), on a chain this environment does not serve, or on a chain without pinned delegation contracts are listed with their reason and are NEVER read on-chain — zero RPC calls for them. ' +
          'Addresses are masked; delegation hashes and bodies are never returned. Reads through the read-only ops database role; the chain reads are batched per chain and cached per (chain, user) for 60 s with single-flight. ' +
          'Writes one audit row before answering. The signer set is DB-only in v1 (no on-chain signer-set reader exists). ' +
          'Returns 404 for an unknown user, while the deployment has no read-only ops database or no chain readers configured.',
        security: [{ OpsJwt: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'The masked DB-vs-chain view.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsOnchainView' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': {
            ...errorResponse,
            description:
              'No such user, or the ops console (its read-only database or its chain readers) is not configured.',
          },
          '503': { ...errorResponse, description: 'The read could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/health': {
      get: {
        tags: ['Ops'],
        operationId: 'getOpsSystemHealth',
        summary: 'List the operational problems: sweepable intents, stuck revocations, stuck lanes, delegate balances.',
        description:
          'The ops console\u2019s system-health read (#3514). ERC-7710 payment intents the settlement sweeper works on (in its retry window, and past its horizon \u2014 the payments actually lost without an operator, 24 h to 30 days), confirmed payments whose evidence row never landed (#2213), revocations and re-anchors unreconciled past 1 h, broadcast outbound transactions unmined past the bump worker\u2019s stale threshold per served chain, the delegate balance monitor\u2019s last report, and the same payload GET /health/ops serves (built by the same function). ' +
          'READ-ONLY about the operational world: no RPC call on request, no claim, no receipt read \u2014 a listed lane MAY already be mined. Delegate balances are the monitor\u2019s in-memory last report, never a scan on request; a replica without the monitor leader lock answers not_available_on_this_replica. ' +
          'Atomic amounts are decimal strings. Every list is capped at 50. Reads through the read-only ops database role and writes one audit row before answering; a failed audit write answers 503 with nothing returned. ' +
          'Returns 404 while the deployment has no read-only ops database or no diagnostics builder configured.',
        security: [{ OpsJwt: [] }],
        responses: {
          '200': {
            description: 'The operational problems, and the backend\u2019s own diagnostics.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsSystemHealth' } } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The ops console (its read-only database or its diagnostics builder) is not configured.' },
          '503': { ...errorResponse, description: 'The read could not be audited, so nothing was returned.' },
        },
      },
    },
    '/ops/reveal': {
      post: {
        tags: ['Ops'],
        operationId: 'revealOpsField',
        summary: 'Reveal one masked field of one record, audited.',
        description:
          'Accepts only a closed set of `(target_type, field)` pairs and reads through the read-only ops database role. Every reveal writes an audit row before the value is returned; a failed audit write answers 503 with no value. ' +
          'Returns 404 while the deployment has no read-only ops database configured.',
        security: [{ OpsJwt: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsRevealRequest' } } },
        },
        responses: {
          '200': {
            description: 'The unmasked value.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OpsRevealResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such record, or the ops console (or its read-only database) is not configured.' },
          '429': errorResponse,
          '503': { ...errorResponse, description: 'The reveal could not be audited, so no value was returned.' },
        },
      },
    },
    // ── Agent organizations (#3164) ──────────────────────────────────────
    // The per-user folder tree agents file into. DISPLAY/CATEGORIZATION
    // ONLY: no path here changes delegation authority, budgets, or on-chain
    // enforcement, and nothing in the money path reads these tables.
    '/organizations': {
      get: {
        tags: ['Organizations'],
        operationId: 'listOrganizations',
        summary: "List the signed-in user's organizations.",
        description:
          'Flat rows with parent ids; the caller builds the tree. Multiple roots are allowed (one per company); a null parent is the top level. `agent_count` is the number of agents filed DIRECTLY under the folder — sub-organization members are not counted.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The user’s organizations, name-sorted.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/OrganizationListResponse' },
              },
            },
          },
          '401': errorResponse,
        },
      },
      post: {
        tags: ['Organizations'],
        operationId: 'createOrganization',
        summary: 'Create an organization, optionally inside another one.',
        description:
          'The name must be unique among siblings under the same parent (case-insensitively); a repeat is a 409. Omit `parent_organization_id` to create a top-level organization.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateOrganizationRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'The created organization. A new folder has no members yet.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Organization' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/organizations/{id}': {
      put: {
        tags: ['Organizations'],
        operationId: 'updateOrganization',
        summary: 'Rename an organization and/or move it inside another one.',
        description:
          'Rename changes the name everywhere it renders, never which agents file under it. The move is expressed by `parent_organization_id`: present means move (null = the top level), absent means keep. Moving into the organization’s own subtree is refused with 400 — it would make the folder its own ancestor. A rename or move onto a sibling name that already holds is a 409.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/OrganizationId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateOrganizationRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The updated organization.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Organization' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
      delete: {
        tags: ['Organizations'],
        operationId: 'deleteOrganization',
        summary: 'Delete an organization; its contents move up one level.',
        description:
          'Deleting never orphans anything: the folder’s sub-organizations and member agents take the deleted folder’s own parent (agents of a deleted root return to the top level). Agents are never deleted, hidden, or changed in any way beyond the placement. The response is `{ ok: true }`.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/OrganizationId' }],
        responses: {
          '200': {
            description: 'Deleted. The contents were promoted one level up.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DeleteOrganizationResponse' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/user/company-details': {
      get: {
        tags: ['User'],
        operationId: 'getCompanyDetails',
        summary: "Read the signed-in owner's company details.",
        description:
          'Behind `HAVEN_OWNER_COMPANY_DETAILS` — 404 when the feature is off, and ONLY then. When the feature is on and the owner has never saved details (or deleted them), 200 with a JSON `null` body, so a client can tell "feature off" from "nothing saved" by status alone. A row stuck `pending` for longer than a few minutes (a crash between the write and its VIES check completing, or a genuine DB failure recording the check\'s result) is re-checked asynchronously (an atomic claim, so concurrent reads start at most one check) as a side effect of this read; the response still reflects the row as read, `pending` included, not the re-check\'s eventual outcome.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: "The owner's saved company details, or `null` when none are saved.",
            content: { 'application/json': { schema: { anyOf: [{ $ref: '#/components/schemas/CompanyDetails' }, { type: 'null' }] } } },
          },
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
        },
      },
      put: {
        tags: ['User'],
        operationId: 'putCompanyDetails',
        summary: 'Create or replace the company details.',
        description:
          "Full replacement, not a patch. Behind `HAVEN_OWNER_COMPANY_DETAILS` — 404 when the feature is off. Setting a `vat_number` that is new or different from the stored one moves `vies_status` to `pending` and starts a VIES check asynchronously; the response returns before that check completes. Clearing `vat_number` (omit or null) clears both `vies_status` and `vies_checked_at`. Rate-limited per owner (`ownerProfileRateLimit`).",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/UpsertCompanyDetailsRequest' } } },
        },
        responses: {
          '200': {
            description: 'The saved company details.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CompanyDetails' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '429': { ...errorResponse, description: 'Rate limited: 20/min per owner (`ownerProfileRateLimit`, #3332 review M3; keyed on the verified session owner, #4955). The count is shared with every other rate-limited owner route keyed by the shared generator (not `/feedback`, which has its own), from any session.' },
        },
      },
      delete: {
        tags: ['User'],
        operationId: 'deleteCompanyDetails',
        summary: 'Delete the company details.',
        description:
          "The owner's erasure path — deliberately NOT gated by `HAVEN_OWNER_COMPANY_DETAILS` (every other route on this and the vies-check path answers 404 when the feature is off; this one does not), so an owner can always remove details they saved while the feature was on, even after an operator turns it back off. Deleting the Haven account itself would also remove these details (the table's `user_id` foreign key is `ON DELETE CASCADE`), but account deletion is an operator action today — there is no self-serve delete-my-account route — so this is the only erasure path that exists. The response is `{ ok: true }` whether or not a row existed.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Deleted (or there was nothing to delete).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DeleteCompanyDetailsResponse' } } },
          },
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    '/user/company-details/vies-check': {
      post: {
        tags: ['User'],
        operationId: 'recheckCompanyDetailsVies',
        summary: 'Re-run the VIES check for the saved VAT number.',
        description:
          "Behind `HAVEN_OWNER_COMPANY_DETAILS` — 404 when the feature is off, and 404 when no details (or no VAT number) are saved. Moves `vies_status` to `pending` (and clears `vies_checked_at`, since a check now in flight has no completion time yet) and starts a fresh check asynchronously; the response reflects `pending`, not the eventual outcome — poll `GET /user/company-details`. Rate-limited per owner (`ownerProfileRateLimit`).",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The details, with `vies_status` now `pending`.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CompanyDetails' } } },
          },
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '429': { ...errorResponse, description: 'Rate limited: 20/min per owner (`ownerProfileRateLimit`, #3332 review M3; keyed on the verified session owner, #4955). The count is shared with every other rate-limited owner route keyed by the shared generator (not `/feedback`, which has its own), from any session.' },
        },
      },
    },
    '/agents': {
      get: {
        tags: ['Agents'],
        operationId: 'listAgents',
        summary: 'List Haven agents for the signed-in user.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Agents owned by the user.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['agents'],
                  properties: {
                    agents: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/Agent' },
                    },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
      post: {
        tags: ['Agents'],
        operationId: 'createAgent',
        summary: 'Create a Haven agent identity and API key.',
        description:
          'Creates the API identity for an agent — identity and credential only. Payment authority arrives separately as an owner-signed budget delegation, enforced on-chain (#1440/#2020: the per-token allowance mirror is retired; the response’s `allowances` is always empty at creation).',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateAgentRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Agent created. The api_key is shown once and should be stored by the user or agent runtime.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateAgentResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agents/{id}': {
      get: {
        tags: ['Agents'],
        operationId: 'getAgent',
        summary: 'Fetch one Haven agent.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Agent details.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Agent' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
      put: {
        tags: ['Agents'],
        operationId: 'updateAgent',
        summary: "Rename an agent or change its description.",
        description: 'Display metadata only — it changes no authority, no allowance and no key. The response carries the agent with its current allowances so a client can re-render without a second call.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'Trimmed.' },
                  description: { type: 'string', description: 'Trimmed.' },
                  /**
                   * #3164: file the agent under one of the user's
                   * organizations, or null for the top level. Absent keeps
                   * the current placement. DISPLAY ONLY.
                   */
                  organization_id: {
                    anyOf: [uuid, { type: 'null' }],
                    description: 'The organization to file the agent under; null = the top level.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            // #2400: was `{ type: 'object', additionalProperties: true }`, an
            // open envelope a round trip could only prove "is an object"
            // against. The route returns `{ ...updated, allowances }` — the
            // same shape as GET /agents/{id} — so it gets the same schema.
            description: 'The updated agent, with allowances.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Agent' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
      delete: {
        tags: ['Agents'],
        operationId: 'deleteAgent',
        summary: 'RETIRED — always answers 410. Archive instead.',
        description:
          "Deleting an agent is retired (#1401) and this route is a tombstone: **it always answers 410 and writes nothing.** Hard deletion failed outright on any agent with payment history (a foreign-key violation surfacing as a 500) and, where it did succeed, cascaded away seven tables of money-path audit trail. Removal is now an ARCHIVE that keeps the history: end the agent's budgets (POST /agents/{id}/delegations/revoke-all, owner-signed), revoke the agent, then POST /agents/{id}/archive. The typed route survives for reversibility, in the same spirit as the session-rail retirement.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '410': { ...errorResponse, description: 'Always. The message names the archive route to use instead.' },
        },
      },
    },
    '/agents/{id}/tax-declaration': {
      put: {
        tags: ['Agents'],
        operationId: 'putAgentTaxDeclaration',
        summary: "Opt this agent in or out of the buyer-side x402 tax declaration.",
        description:
          "The OWNER's per-agent opt-in (#3426, wg-tax #5 §2.1). Opting IN is refused with a structured 409 unless the deployment has `HAVEN_OWNER_COMPANY_DETAILS` on and the owner's saved company details carry a VAT number whose VIES status is `valid` AT THE MOMENT of the write — the refusal names the reason (`feature_disabled`, `no_company_details` or `vies_not_valid`) and writes nothing. Opting OUT always succeeds: an owner whose VIES result dropped is exactly the owner who needs to withdraw the opt-in. The toggle changes only this agent's own opt-in bit — it grants no spending authority and sends nothing; the declaration itself is only ever carried on EIP-3009 payments (#3427). An agent API key is refused with a named 403: this is an owner-session surface, the same as the company-details routes.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpsertAgentTaxDeclarationRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The new state of the opt-in.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentTaxDeclarationState' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'The opt-in is not currently possible. The body carries `reason` (`feature_disabled`, `no_company_details` or `vies_not_valid`) and `available: false`; nothing was written.',
          },
        },
      },
      get: {
        tags: ['Agents'],
        operationId: 'getAgentTaxDeclaration',
        summary: 'Read the unsigned buyer-side tax declaration content for this agent.',
        description:
          "The AGENT's own read (#3426, wg-tax #5 §2.1) — authenticated by this agent's API key. Answers 200 with the UNSIGNED §2.1 content when the deployment flag is on, this agent is opted in, and the owner's VAT number is VIES `valid` AT READ TIME: `version` (`x402-tax-1`), `jurisdiction` (the owner's saved country — never derived from the VAT number's prefix; a `GR…` VAT number with country `GR` declares `GR`, and Northern Ireland's `XI…` prefix declares the saved country), `taxableStatus` (`TAXABLE_PERSON`), `taxId` (the saved VAT number) and `validUntil` (integer MILLISECONDS, the lesser of now + 24h and the VIES check's completion time + 24h — the check's own freshness caps the declaration). Answers 200 with `{ available: false, reason }` otherwise — `feature_disabled` (flag off), `disabled` (this agent not opted in, or a foreign agent id), `no_company_details` (no VAT number saved) or `vies_not_valid` (VIES anything-but-valid right now, `pending` included). Availability is the body, not the status code: a temporarily unavailable declaration is a state to poll, not an error. The response is NEVER signed and carries no `signature`, `principalId` or `principalAttributionHash` — the SDK computes those locally (#3427) — and none of the company-details fields the declaration does not state. This slice sends nothing; the declaration is only ever carried on EIP-3009 payments (#3427).",
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'The declaration content, or the structured not-available answer.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentTaxDeclarationContent' },
              },
            },
          },
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    '/agents/{id}/checkout-details-sharing': {
      put: {
        tags: ['Agents'],
        operationId: 'putAgentCheckoutDetailsSharing',
        summary: 'Turn this agent’s checkout-details sharing on or off.',
        description:
          "The OWNER's per-agent switch (#4871, epic #4868). When it is on, this agent may share the owner's saved checkout details — the receipt email, billing address and shipping address stored in business details (#4870) — with merchants that ask for them in their x402 payment challenge (`docs/architecture/13-checkout-details.md`). Switching ON is refused with a structured 409 (`reason: 'feature_disabled'`) when the deployment's `HAVEN_OWNER_COMPANY_DETAILS` is off; switching OFF always succeeds, so an owner can always withdraw sharing. Unlike the tax-declaration toggle there is NO requirement that details are stored: the switch may be on with nothing saved, and the agent's read then answers `no_details`. The switch is independent of `tax_declaration_enabled` — either can be on while the other is off. It grants no spending authority and sends nothing by itself; #4872 attaches the answer to the paid request. An agent API key is refused with a named 403: this is an owner-session surface.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpsertAgentCheckoutDetailsSharingRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The new state of the switch.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentCheckoutDetailsSharingState' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Switching ON is not currently possible. The body carries `reason` (`feature_disabled`) and `available: false`; nothing was written.',
          },
        },
      },
    },
    '/agents/{id}/checkout-details': {
      get: {
        tags: ['Agents'],
        operationId: 'getAgentCheckoutDetails',
        summary: 'Read the checkout details this agent may share with a merchant.',
        description:
          "The AGENT's own read (#4871, epic #4868) — authenticated by this agent's API key. Answers 200 with the stored details when the deployment flag is on, the owner has turned sharing on for THIS agent, and at least one of the three fields is saved: `receipt_email`, `billing_address` and `shipping_address`, under the names and address shape `docs/architecture/13-checkout-details.md` §2 decides (`line1`, `line2`, `line3`, `city`, `postCode`, `subdivision`, `country`). A field the owner has not saved is OMITTED, never `null` — in particular the read NEVER falls back to the sign-up email (owner decision 2026-11-17): with sharing on and no receipt email saved, the content has no `receipt_email`. Answers 200 with `{ available: false, reason }` otherwise — `feature_disabled` (flag off), `disabled` (sharing off for this agent, or a foreign agent id) or `no_details` (sharing on, nothing saved). Availability is the body, not the status code: a temporarily unavailable answer is a state to poll, not an error. This slice sends nothing to any merchant; #4872 attaches the answer to the paid request.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'The stored checkout details, or the structured not-available answer.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentCheckoutDetailsContent' },
              },
            },
          },
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    '/agents/{id}/delegate-balance': {
      get: {
        tags: ['Agents'],
        operationId: 'getDelegateBalance',
        summary: 'Get on-chain USDC and ETH balance of the agent delegate EOA.',
        description:
          'Reads on-chain balances for the delegate EOA linked to this agent. ' +
          'Used by the dashboard to surface stranded funds and by the sweep flow to show exact amounts. ' +
          'Haven never holds the delegate key; this endpoint only reads balances from the chain.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Delegate balance.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DelegateBalance' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '422': errorResponse,
        },
      },
    },
    '/agents/{id}/archive': {
      post: {
        tags: ['Agents'],
        operationId: 'archiveAgent',
        summary: 'Archive an agent (soft removal — history is kept).',
        description:
          'Replaces agent deletion (#1401). Delegation agents require status=revoked and no live budget delegations (pending, active or replaced — anything revoke-all would still target) because archiving is a filing action and never the thing that stops spending. Linked legacy Safe records may be archived at any status; that only removes the Haven-side record and leaves the old Safe permission untouched. An agent whose Safe was already unlinked is archivable when no live delegation remains. The agent row and every dependent audit row (payments, approvals, evidence, delegations, passports) remain; the agent leaves the primary list. Idempotent: re-archiving keeps the original archived_at.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Archived (or already archived).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'archived_at'],
                  properties: {
                    success: { type: 'boolean' },
                    archived_at: isoDateTime,
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agents/{id}/unarchive': {
      post: {
        tags: ['Agents'],
        operationId: 'unarchiveAgent',
        summary: 'Return an archived agent to the primary list.',
        description:
          'Clears archived_at and nothing else — the agent keeps the status it had when archived. For delegation agents, the archive contract requires revoked status and no live budgets; legacy Safe records can return with their prior active, paused, pending_approval, or revoked status. Un-archiving restores no authority of any kind. Idempotent on a non-archived agent.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'No longer archived (or was not archived).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success'],
                  properties: { success: { type: 'boolean' } },
                  additionalProperties: false,
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agents/{id}/revoke': {
      post: {
        tags: ['Agents'],
        operationId: 'revokeAgent',
        summary: 'Mark an agent as revoked in Haven.',
        description:
          'Blocks Haven API access for the agent. Revoking is permitted from `active`, `paused` and `pending_approval` — nothing re-activates a revoked agent, so the credential cannot return to life (on-chain revocation remains the authority boundary). Revoking also cancels the agent\'s open connection setup in the same transaction, so a connect flow that has not finished cannot approve a budget for an agent that no longer exists. The agent\'s `api_key_hash` is kept: sweep recovery for a stranded delegate balance stays available. Users can also revoke or change Safe module permissions outside Haven.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Agent revoked.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SuccessResponse' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          // #3544: an owned agent this route will not revoke is a distinct,
          // typed refusal — `already_revoked` is "done", anything else is a
          // real failure a caller must surface.
          '409': {
            description:
              'The agent exists and is owned by the caller but cannot be revoked: `error_code` `already_revoked` (nothing to do) or `not_revocable` (the status is outside the revocable set).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['error', 'error_code'],
                  properties: {
                    error: { type: 'string' },
                    error_code: { type: 'string', enum: ['already_revoked', 'not_revocable'] },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
        },
      },
    },
    // ── Agent labels (#3167) ────────────────────────────────────────────────
    // Display/categorization ONLY: nothing in the delegation, budget, or
    // on-chain enforcement path may read agent labels.
    '/agents/{id}/labels': {
      put: {
        tags: ['Agents'],
        operationId: 'replaceAgentLabels',
        summary: "Replace an agent's labels with the given set.",
        description:
          'Full replacement: the agent ends up carrying exactly the labels named, in any order, duplicates collapsed. Labels are the user\'s own display tags; deleting a label elsewhere removes it from every agent without touching the agents themselves. The response carries the agent\'s labels as they now are, so a client re-renders without a second call. Repeating an id is accepted and collapses to one (#3200) — the set is what the label_ids array names distinctly, and a duplicated id is not a missing label.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ReplaceAgentLabelsRequest' },
            },
          },
        },
        responses: {
          '400': errorResponse,
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '200': {
            description: 'The agent\'s labels after the replacement.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentLabelsResponse' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    // ── Label vocabulary (#3167) ────────────────────────────────────────────
    '/labels': {
      get: {
        tags: ['Agents'],
        operationId: 'listLabels',
        summary: "List the signed-in user's labels.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The label vocabulary, name-sorted.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LabelListResponse' },
              },
            },
          },
          '401': errorResponse,
        },
      },
      post: {
        tags: ['Agents'],
        operationId: 'createLabel',
        summary: 'Create a label (or re-use one of the same name).',
        description:
          "Names are one per user on the lowercased name: creating \"Prod\" when \"prod\" exists re-uses that label rather than failing. An omitted colour keeps the existing label's colour (#3200) — the fold onto an existing row recolours only when the request explicitly names a colour; a genuinely new label takes the palette's neutral entry.",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateLabelRequest' },
            },
          },
        },
        responses: {
          '400': errorResponse,
          '201': {
            description: 'The label as it now exists.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Label' },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/labels/{id}': {
      put: {
        tags: ['Agents'],
        operationId: 'updateLabel',
        summary: 'Rename and/or recolor a label.',
        description:
          "Agents carrying the label follow it — a rename changes the name everywhere it renders, never which agents carry it. A rename onto a name another of the user's labels already holds is a 409.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/LabelId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateLabelRequest' },
            },
          },
        },
        responses: {
          '400': errorResponse,
          '200': {
            description: 'The label as it now is.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Label' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
      delete: {
        tags: ['Agents'],
        operationId: 'deleteLabel',
        summary: 'Delete a label.',
        description:
          'Removes the label and its assignments (every agent loses the tag). Agents are never deleted or altered by this — only the label and the join rows go.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/LabelId' }],
        responses: {
          '400': errorResponse,
          '200': {
            description: 'Deleted. The agents that carried it keep everything else.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SuccessResponse' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    // ── Delegation lifecycle (#828, documented by #1446) ────────────────────
    // DESCRIPTIVE ONLY: these shapes document what the routes already return.
    // Spend authority lives in the signed delegation's on-chain caveat
    // enforcers, never in this spec — the backend prepares and relays but
    // signs nothing here (#824 invariants 5/12).
    '/agents/{id}/delegations': {
      get: {
        tags: ['Delegations'],
        operationId: 'listAgentDelegations',
        summary: "List an agent's budget delegations with lifecycle status.",
        description:
          "Every grant the agent has, newest first, including pending (built but not owner-signed), replaced and revoked rows — the dashboard renders exactly what is and isn't live (#802). Without the include parameter the response is the plain lifecycle list, byte-identical to the pre-#3693 shape. With include=remaining, LIVE rows (`is_live`: active and unexpired, #3923) additionally carry the on-chain remaining-this-period figure: remaining_atomic, remaining_from_chain and period_end (#3693); every other row (an expired active one included) carries null for all three. The route is polled every 10 s, so the chain reads behind those fields run only when asked for. The signed delegation object itself is deliberately NOT in the list: it is api_key_hash-class data returned only by the explicit flows that need it.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { $ref: '#/components/parameters/AgentId' },
          {
            name: 'include',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['remaining'] },
            description:
              'Opt-in enrichment. remaining: each LIVE delegation (`is_live`: active and unexpired, #3923) carries the on-chain remaining-this-period fields (remaining_atomic, remaining_from_chain, period_end); every other row — an expired active one included — carries them as null and costs no chain read. Anything outside the enum is refused with the 400 envelope before the handler runs.',
          },
        ],
        responses: {
          '200': {
            description: 'Delegations ordered by created_at DESC.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['delegations'],
                  properties: {
                    delegations: { type: 'array', items: { $ref: '#/components/schemas/Delegation' } },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agents/{id}/delegations/build': {
      post: {
        tags: ['Delegations'],
        operationId: 'buildAgentDelegation',
        summary: 'Grant step 1: build an unsigned budget delegation for the owner to sign.',
        description:
          'Builds the EIP-712 typed data for a period-budget delegation (token, atomic budget, refill period, optional recipient pin, expiry — defaulting to 90 days) and stores it as a pending row. Nothing is signed and nothing moves: the OWNER signs signing_payload client-side (one signature, zero transactions) and then calls activate. A rebuilt (token, recipient) slot gets a fresh version so replacements never collide (#827) — EXCEPT an identical (token, recipient, budget, period, merchant) slot whose build is still pending and unexpired: that returns the SAME row (same delegation_hash and version) with nothing inserted, so a retried grant or the #2539 CLI handing off a signing link converges instead of minting a competitor the owner never sees. The response also carries build_id and typed_data_hash (both the delegation_hash, named for API clarity) and signing_url — the dashboard grant form with ?grant= prefill, whose host comes from FRONTEND_URL.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token_address', 'budget_atomic', 'period_seconds'],
                properties: {
                  token_address: address,
                  recipient_address: {
                    ...address,
                    // `['string', 'null']`, not a bare `string` (#3082). The
                    // description below has always said null is how you ask
                    // for an open budget, and the dashboard always sent it —
                    // but the DECLARATION said otherwise, and the validation
                    // layer reads the declaration. Under `coerceTypes` an
                    // undeclared null is rewritten to `''`, which then fails
                    // this pattern, so every open budget was refused.
                    // `pattern` constrains strings only, so it still applies
                    // to a real address and ignores null.
                    type: ['string', 'null'],
                    description: "Optional recipient pin. Omit (or null) for an open budget — unless merchant_slug is set, in which case the server pins it to the merchant's verified payTo.",
                  },
                  budget_atomic: {
                    type: 'string',
                    pattern: '^[0-9]+$',
                    description: 'Positive atomic token amount; must fit uint96 (the enforcer word size).',
                  },
                  period_seconds: { type: 'integer', minimum: 60, description: 'Native refill period; ≥ 60.' },
                  expires_at: { type: 'integer', description: 'Unix seconds, must be in the future and no more than 365 days from now (#4351). Default: now + 90 days.' },
                  merchant_slug: {
                    // `['string', 'null']`, not a bare `string` (#3331 merge):
                    // the handler treats an explicit null as absent (a plain
                    // build, no lookup) — the same omit-or-null contract as
                    // `recipient_address` above (#3082). `pattern` constrains
                    // strings only, so it still refuses a malformed slug.
                    type: ['string', 'null'],
                    pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
                    description: "A merchant-locked budget (#3331): the server pins the recipient to this live merchant's verified payTo on the agent's chain and records the merchant on the row. recipient_address may be omitted; when sent it must equal that payTo (409 otherwise). 404 for an unknown or non-live merchant; 409 when the merchant has no verified payTo there, not every offer there advertises ERC-7710, or the payTo is one of this agent's own addresses (delegate key, delegate account or treasury).",
                  },
                  replaces: {
                    ...replacesDeclaration,
                    description: "#3933: the edit flow's declaration — one delegation hash, or a list of them. When the (token, recipient) slot already holds live budgets (active, unexpired; a re-key's dormant steady row counts), the build is allowed only when this names EXACTLY those budgets: every one of them, and no other hash. A build without it, naming only some of them (a re-key's carry and steady rows are two), or naming a hash that is not one of them, is refused with 409 BUDGET_SLOT_OCCUPIED, since activating it would leave an old delegation enabled on-chain. Ignored for an empty slot. The edit flow names the budgets it replaces here and in activate, then stops each one.",
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Pending delegation stored (or an identical still-pending build reused); the owner signs next.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['delegation_hash', 'version', 'delegate_account_address', 'signing_payload', 'build_id', 'typed_data_hash', 'signing_url'],
                  properties: {
                    delegation_hash: delegationHash,
                    version: { type: 'integer', description: 'Fresh per (agent, token, recipient) slot — replacement identity (#827). Repeated UNCHANGED when build reuses an identical still-pending row (#2539).' },
                    delegate_account_address: address,
                    signing_payload: {
                      type: 'object',
                      description: "EIP-712 typed data (primaryType 'Delegation') the owner signs verbatim.",
                      additionalProperties: true,
                    },
                    build_id: {
                      ...delegationHash,
                      description: 'The build identifier. It IS the delegation hash — there is no second id and no new column (#2539).',
                    },
                    typed_data_hash: {
                      ...delegationHash,
                      description: 'The hash of the EIP-712 typed data to sign — the delegation_hash, named for the issue\u2019s response shape (#2539).',
                    },
                    signing_url: {
                      type: 'string',
                      format: 'uri',
                      description: 'Dashboard grant form for this agent with the pending build prefilled (?grant=<delegation hash>). Host from the backend\u2019s FRONTEND_URL, the same source buildApprovalUrl uses (#2539).',
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'Revoked agents cannot receive a new budget delegation; other delegation-account conflicts also return 409, as do the merchant-locked refusals (#3331: no verified payTo, not ERC-7710, the payTo is one of the agent\u2019s own addresses, recipient_address differs from the current payTo), and a plain grant into an occupied slot (#3933: error_code BUDGET_SLOT_OCCUPIED, with existing_delegation_hash — the newest live budget there, the one to edit — and occupying_delegation_hashes, every live budget in the slot, which an edit\u2019s `replaces` must name).' },
          '502': errorResponse,
        },
      },
    },
    '/agents/{id}/delegations/{hash}/activate': {
      post: {
        tags: ['Delegations'],
        operationId: 'activateAgentDelegation',
        summary: 'Grant step 2: attach the owner signature and make the budget live.',
        description:
          "Stores the owner's signature on the pending delegation and flips it active, marking any previously active grant in the same (token, recipient) slot replaced — atomically, so the slot never ends up with zero live grants mid-replacement. Since #3933 that replacement is only for the edit flow: if the slot holds live (active, unexpired) budgets, the request must name every one of them as `replaces`, and no other hash, or it is refused with 409 BUDGET_SLOT_OCCUPIED — the database sweep alone would leave the old delegation enabled on-chain, and the edit flow is what stops it. Deploys the counterfactual delegator account via the relayer first when needed (#860; permissionless factory call, no owner signature). Activating an agent's FIRST budget also activates a pending_approval agent — on this rail the grant signature IS the approval (#1069). Signature validation is a shape check only (65-byte ECDSA or longer WebAuthn assertion); the real validator is EIP-1271 at redemption.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, delegationHashParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature'],
                properties: {
                  // #3031: the rung's TWO constraints, both expressible in
                  // one pattern. `{130,}` was already here; the rung also
                  // refused an ODD number of hex characters
                  // (`signature.length % 2 !== 0` — hex travels as byte
                  // pairs, so an odd tail cannot decode). `(?:[..]{2}){65,}`
                  // says exactly that: 65+ whole bytes, 130+ hex chars, even
                  // length. 65-byte ECDSA and longer WebAuthn assertions
                  // both still pass; the EIP-1271 redemption check stays the
                  // real validator.
                  signature: { type: 'string', pattern: '^0x(?:[0-9a-fA-F]{2}){65,}$' },
                  replaces: {
                    ...replacesDeclaration,
                    description: "#3933: the live budgets this grant replaces (the edit flow) — one delegation hash, or a list of them. Checked under the agent lock against the slot's live (active, unexpired) budgets: allowed into an occupied slot only when this names exactly those budgets, every one and no other hash, since the activation marks every active budget in the slot replaced and the edit flow stops what it named. Ignored for an empty slot.",
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Budget is live.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['activated', 'delegation_hash'],
                  properties: {
                    activated: { type: 'boolean' },
                    delegation_hash: delegationHash,
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Revoked agents cannot activate a new budget delegation; non-pending delegation and account conflicts also return 409. A row belonging to a re-key (`rekey_id` set) is refused with `error_code: "REKEY_DELEGATION_NOT_ACTIVATABLE"` — it is activated only by that re-key\'s own completion (#3439). A plain grant into a (token, recipient) slot that holds a live budget is refused with `error_code: "BUDGET_SLOT_OCCUPIED"`, `existing_delegation_hash` (the newest live budget there) and `occupying_delegation_hashes` (every live budget there) unless `replaces` names exactly those budgets (#3933); nothing is written.',
          },
          '429': { ...errorResponse, description: 'Relayer gas budget exhausted — retry later.' },
          '500': { ...errorResponse, description: 'Stored owner config no longer derives the stored account address.' },
          '502': { ...errorResponse, description: 'Account deploy failed; the grant stays pending and activate can be retried.' },
        },
      },
    },
    '/agents/{id}/delegations/{hash}/revoke': {
      post: {
        tags: ['Delegations'],
        operationId: 'prepareDelegationRevocation',
        summary: 'Revoke step 1: prepare the disableDelegation UserOp for the owner to sign.',
        description:
          'Prepares a sponsored treasury UserOp executing disableDelegation. The response branches on the signature scheme: an EOA owner signs EIP-712 typed data (signing_payload); a pure-passkey account signs the userOpHash via WebAuthn (user_op_hash). Multi-signer accounts pick per request with signature_scheme. A row already disabled on-chain is healed to revoked and answered 409 instead of preparing a doomed op (#1423).',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, delegationHashParam],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: signatureSchemeBody } },
        },
        responses: {
          '200': {
            description: 'Prepared revocation, shaped by the signature scheme.',
            content: { 'application/json': { schema: preparedTreasuryOp } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'Already revoked — the row is revoked, or it was disabled on-chain and the record has been healed to revoked. Both carry `error_code: "DELEGATION_ALREADY_REVOKED"` (#3933), so a client finishing a Stop can treat the goal as met.' },
          '502': errorResponse,
        },
      },
    },
    '/agents/{id}/delegations/{hash}/revoke/submit': {
      post: {
        tags: ['Delegations'],
        operationId: 'submitDelegationRevocation',
        summary: 'Revoke step 2: submit the signed UserOp; the row flips only after it lands.',
        description:
          'The submitted user_operation is BOUND to the delegation being revoked (#3343): its calldata must disable THAT delegation on the pinned DelegationManager (identity comparison, signature excluded), checked before submission. A userop that disables something else — or nothing — is refused 400 and nothing is recorded. On success the delegation is disabled on-chain and the row is marked revoked.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, delegationHashParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature', 'user_operation'],
                properties: {
                  signature: hexBytes,
                  user_operation: preparedUserOperation,
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description:
              'Delegation disabled on-chain and marked revoked. The recorded revocation was verified against the signed calldata (#3343).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['revoked', 'tx_hash'],
                  properties: {
                    revoked: { type: 'boolean' },
                    tx_hash: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': ownerSignedSubmitFailureResponse,
        },
      },
    },
    // ── Task budgets (#3329), owner-facing read ────────────────────────────
    '/agents/{id}/task-budgets': {
      get: {
        tags: ['Delegations'],
        operationId: 'listAgentTaskBudgets',
        summary: "List an agent's task budgets.",
        description:
          "Every task budget on this agent, newest first — the owner-facing twin of the agent-auth list at GET /task-budgets. Scoped by BOTH agent id and the caller's ownership of it. #3501: open rows carry spent_atomic and remaining_atomic, read live from the enforcer's spentMap for the child's delegation hash; a failed on-chain read reports null with remaining_is_from_chain: false — never the full cap as remaining.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'Task budgets ordered by created_at DESC.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budgets'],
                  properties: {
                    task_budgets: { type: 'array', items: { $ref: '#/components/schemas/TaskBudget' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    // ── Sub-budgets (owner-facing, #3330) ──────────────────────────────────
    // The owner governs issuance and revocation; the AGENT-facing half of
    // this surface (list/get/sign-context/submit/close with the agent API
    // key) is at /sub-budgets* further down. Responses reuse the SubBudget
    // component schema; the wire shape is `toWire` in routes/agent-sub-budgets.ts.
    '/agents/{id}/sub-budgets': {
      post: {
        tags: ['SubBudgets'],
        operationId: 'issueAgentSubBudget',
        summary: 'Issue a sub-budget: agent A re-delegates a narrower budget to agent B.',
        description:
          "Owner-authorised two-party flow (#3330): the owner picks the sub-agent, amount, expiry and optional recipient pin; the route refuses a child WIDER than the parent budget in amount, expiry or recipient BEFORE signing (400 sub_budget_wider_than_parent), and refuses 409 sub_budget_exceeds_remaining when the slice plus already-open slices under the same parent would exceed the parent's remaining budget. Creates TWO pending rows: A's self-delegated parent-child and B's grant chained under it. Both are signed by A's delegate key agent-side: the agent lists its rows (GET /sub-budgets?status=awaiting_signature), fetches each sign-context, and submits each signature itself (POST /sub-budgets/{id}/submit; next_action 'agent_signs_then_submits'). The owner relay via POST /agents/{id}/sub-budgets/{sub}/sign still works but is optional. A sub_budget_id naming the delegating agent itself is refused: that is a task budget (#3329). Lifecycle gate (#3553), checked before the handler's body checks and writing nothing: 409 issuer_retired when the issuing agent is revoked or archived (including a half-revoked agent whose budget delegation is still live), and 409 sub_agent_retired when the receiving sub-agent is revoked, archived or pending_approval (only active or paused agents may receive); paused agents pass the gate. Opening a grant later is also refused (409 sub_agent_retired, row stays pending) if its receiving agent was retired after issuance, on both the owner relay and the agent submit.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sub_agent_id', 'period_amount_atomic', 'expires_at'],
                properties: {
                  sub_agent_id: { ...uuid, description: 'The sub-agent B — a different agent in the same account.' },
                  token_address: { ...address, description: 'Defaults to the chain USDC when omitted.' },
                  period_amount_atomic: { type: 'string', pattern: '^[0-9]+$', description: 'Per-period atomic amount; must be <= the parent budget period amount (checked pre-sign).' },
                  expires_at: { type: 'integer', description: 'Unix seconds; must be in the future and <= the parent budget expiry.' },
                  recipient_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$', description: 'Optional recipient pin; may only NARROW the parent pin, never widen it.' },
                  label: { type: ['string', 'null'], maxLength: 120 },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Both rows of the tree created pending.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget', 'parent_child_sub_budget', 'next_action', 'sign_targets'],
                  properties: {
                    sub_budget: { $ref: '#/components/schemas/SubBudget' },
                    parent_child_sub_budget: { $ref: '#/components/schemas/SubBudget' },
                    next_action: { type: 'string' },
                    sign_targets: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['sub_budget_id', 'who', 'what'],
                        properties: {
                          sub_budget_id: uuid,
                          who: { type: 'string' },
                          what: { type: 'string' },
                        },
                        additionalProperties: false,
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': errorResponse,
        },
      },
      get: {
        tags: ['SubBudgets'],
        operationId: 'listAgentSubBudgets',
        summary: "List this agent's sub-budget rows, newest first.",
        description:
          "Every row of the trees THIS agent issued (its parent-child narrowings and the grants nested under them) — the owner-facing twin of the agent-auth list at GET /sub-budgets. Scoped by BOTH agent id and the caller's ownership of it.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'Sub-budget rows ordered by created_at DESC.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budgets'],
                  properties: {
                    sub_budgets: { type: 'array', items: { $ref: '#/components/schemas/SubBudget' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agents/{id}/sub-budgets/tree': {
      get: {
        tags: ['SubBudgets'],
        operationId: 'getAgentSubBudgetTree',
        summary: 'The parent→child sub-budget tree this agent issued.',
        description:
          "A's parent-child rows on top, each grant nested under the parent-child row its parent_sub_budget_id names (#3330 dashboard tree). Grants whose parent-child row is gone come back under `unattached` rather than being dropped.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'The tree.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['agent_id', 'trees', 'unattached'],
                  properties: {
                    agent_id: uuid,
                    trees: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['parent_child_sub_budget', 'grants'],
                        properties: {
                          parent_child_sub_budget: { $ref: '#/components/schemas/SubBudget' },
                          grants: { type: 'array', items: { $ref: '#/components/schemas/SubBudget' } },
                        },
                        additionalProperties: false,
                      },
                    },
                    unattached: { type: 'array', items: { $ref: '#/components/schemas/SubBudget' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agents/{id}/sub-budgets/received': {
      get: {
        tags: ['SubBudgets'],
        operationId: 'listReceivedAgentSubBudgets',
        summary: 'The sub-budget grants this agent RECEIVES and has not closed.',
        description:
          "#3988 — the holder's side of the sub-budget table: every non-closed grant the agent holds, with the parent agent's name, for the read-only Received budgets block on the holder's own page. Read-only by design — closing a grant stays the delegator's action (DELETE /agents/{id}/sub-budgets/{sub}). Whether a grant can actually pay is the server's chain verdict on the Agent payload (`receivedSubBudgets[].open`), not this list.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'The received grants, newest first. Closed grants are never listed.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['agent_id', 'received'],
                  properties: {
                    agent_id: uuid,
                    received: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/ReceivedSubBudgetGrant' },
                    },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agents/{id}/sub-budgets/{sub}/sign': {
      post: {
        tags: ['SubBudgets'],
        operationId: 'signAgentSubBudget',
        summary: "Relay the delegating agent's signature over one pending sub-budget child.",
        description:
          "OPTIONAL owner relay (#3330; since #3506 the agent submits its own signature via POST /sub-budgets/{id}/submit and this relay is not required): verifies the signature recovers A's OWN delegate key over the stored child typed data (recoverSubBudgetChildSigner), then flips the row open. Both rows of a tree are signed this way (one call per row). A signature by any other key answers 400 signature_mismatch. Refuses 409 issuer_retired (#3553) when the issuing agent is revoked or archived, leaving the pending row pending; paused agents pass. Also refuses 409 sub_agent_retired when the row is a grant whose receiving agent is revoked, archived or pending_approval; the row stays pending.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { $ref: '#/components/parameters/AgentId' },
          { name: 'sub', in: 'path', required: true, schema: uuid },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature'],
                properties: {
                  signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: "A's delegate-key signature over the row's sign-context typed data." },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The opened sub-budget.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget', 'status'],
                  properties: {
                    sub_budget: { $ref: '#/components/schemas/SubBudget' },
                    status: { type: 'string', enum: ['open'] },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agents/{id}/sub-budgets/{sub}': {
      delete: {
        tags: ['SubBudgets'],
        operationId: 'revokeAgentSubBudget',
        summary: 'Revoke one sub-budget row (the parent-child, or a single grant).',
        description:
          "Authority-reducing only (#3329-2's rule): the delegating agent's own delegate account prepares disableDelegation of THIS row's child. Revoking a PARENT-CHILD row strands every grant under it (their chain's middle link dies — revoking A's budget delegation closes this row too, which is what makes B's child unredeemable); revoking a GRANT row ends B's slice and leaves A intact. status=pending, or status=open past its expiry: closes immediately, nothing signed. status=closing: an EXPIRED closing row whose delegating agent is revoked or archived closes immediately, nothing signed, no chain read (owner decision, #3923: nobody is left to sign and the child can no longer spend); otherwise first checks the chain — a child already disabled answers status='closed'. status=open and live, or any other status=closing row (#3923): returns the prepared close operation for the agent to sign (then relay via the agent close endpoint).",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { $ref: '#/components/parameters/AgentId' },
          { name: 'sub', in: 'path', required: true, schema: uuid },
        ],
        responses: {
          '200': {
            description: 'The closed row, or the prepared close awaiting the agent signature.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget', 'status'],
                  properties: {
                    sub_budget: { $ref: '#/components/schemas/SubBudget' },
                    status: { type: 'string', enum: ['closed', 'closing'] },
                    next_action: { type: ['string', 'null'] },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': errorResponse,
        },
      },
    },
    // ── Re-key (#1698, epic #1694) ────────────────────────────────────────
    // Owner-authorised credential rotation. Ordering is a hard invariant:
    // revoke precedes issue, and the meter is read AFTER the revoke.
    '/agents/{id}/rekey': {
      post: {
        tags: ['Delegations'],
        operationId: 'startAgentRekey',
        summary: 'Re-key step 0: preflight — residual check, and open the re-key (#1698).',
        description:
          "Opens an owner-authorised re-key: same agent identity, new delegate key, new API key, old authority revoked. Delegation rail only — a legacy AllowanceModule account is refused 409 with re-onboarding named as the path. An agent API key is refused 403: an agent can never re-key itself. new_delegate_address is the PUBLIC address of a keypair generated on the target machine; Haven never receives the private half. Preflight reads the residual balance on the OLD delegate EOA and refuses 409 on a non-zero one until residual_disposition says what happened to it, because sweeping needs the old key's signature and after the rotation that balance is unrecoverable. A failed balance read is 503 rather than a shrug.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['new_delegate_address'],
                properties: {
                  new_delegate_address: {
                    ...address,
                    description:
                      'PUBLIC address of the new delegate keypair, generated locally. Must differ from the current delegate and must not collide with another live agent.',
                  },
                  residual_disposition: {
                    type: 'string',
                    enum: ['swept', 'acknowledged_unrecoverable'],
                    description:
                      'Required only when the old delegate EOA holds a non-zero balance. "swept" after sweeping it with the old key; "acknowledged_unrecoverable" to proceed knowing the key is lost and the balance is written off.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Re-key opened at stage preflight.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentRekeyPreflight' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': {
            ...errorResponse,
            description: 'An agent credential was presented — an agent can never re-key itself.',
          },
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Not on the delegation rail, a re-key already in flight (the body names its rekey_id, stage and the new_delegate_address it is bound to, #1868), a colliding delegate address, or an undispositioned residual balance.',
          },
          '503': {
            ...errorResponse,
            description:
              'The residual balance read failed; proceeding would retire the only key that could sweep it.',
          },
        },
      },
    },
    '/agents/{id}/rekey/{rekeyId}/revoke': {
      post: {
        tags: ['Delegations'],
        operationId: 'prepareRekeyRevocation',
        summary: 'Re-key step 1a: prepare the batched revoke of every live delegation (#1698).',
        description:
          'Revoke comes FIRST, always. If the revoke lands and the issue does not, the agent has no authority — recoverable, and the correct posture when a key is lost. The reverse ordering would leave two simultaneously live keys. The response branches on the signature scheme, exactly as the per-hash and batch delegation revokes do: an EOA owner signs EIP-712 typed data (signing_payload); a passkey signs the userOpHash via WebAuthn (user_op_hash). A multi-signer account (EOA owner AND enrolled passkeys) picks per request with signature_scheme — without it the server would infer the owner path and estimate verification gas for a 65-byte signature the device may not be able to produce (#1870). An agent with no live delegations short-circuits: nothing to revoke, so the re-key advances straight to the metered stage — inheriting an abandoned predecessor’s frozen carry when one qualifies (#1868), otherwise with an empty carry.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, rekeyIdParam],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: signatureSchemeBody } },
        },
        responses: {
          '200': {
            description: 'Prepared revocation, shaped by the signature scheme — or the no-authority short-circuit.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentRekeyRevokePrepare' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Wrong stage — this re-key is past the revoke; the account signer configuration is unknown; or the requested signature_scheme is one this account cannot sign. Every one of these lands BEFORE the revoke, so the re-key stays retryable (#1868).',
          },
          '502': errorResponse,
        },
      },
    },
    '/agents/{id}/rekey/{rekeyId}/revoke/submit': {
      post: {
        tags: ['Delegations'],
        operationId: 'submitRekeyRevocation',
        summary: 'Re-key steps 1b + 2: land the revoke, THEN read the now-frozen meter (#1698).',
        description:
          "Submits the owner-signed disableDelegation UserOp and, only once it has landed, reads each revoked delegation's remaining period budget and boundary into a frozen carry snapshot. The ordering is the point: reading before the revoke leaves a window in which a payment lands and the carried remainder over-counts it by that amount; after the revoke the on-chain state cannot move. It is safe because the revoke writes to the DelegationManager while the meter is read from the ERC20PeriodTransferEnforcer — two different contracts, and the read consults nothing the revoke writes. On a failed submit nothing is written and the old key is still live, so a retry is safe. The revoked set is derived SERVER-side (#3343): every delegation this agent still holds enabled on-chain (pending, active and replaced rows), and the signed calldata must disable exactly that set before anything is recorded — a subset or stale op answers 409 re-prepare, an unreadable one 400, and the stage stays preflight either way.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, rekeyIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature', 'user_operation', 'delegation_hashes'],
                properties: {
                  signature: hexBytes,
                  user_operation: preparedUserOperation,
                  delegation_hashes: { type: 'array', items: delegationHash },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description:
              'Revoked on-chain and metered. The agent now has NO authority until the issue step completes.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['revoked', 'stage', 'agent_has_no_authority'],
                  properties: {
                    revoked: { type: 'boolean' },
                    tx_hash: { type: 'string', nullable: true },
                    delegation_hashes: { type: 'array', items: delegationHash },
                    stage: { type: 'string', enum: ['metered'] },
                    carry: {
                      type: 'array',
                      description: 'The frozen measurement, one entry per revoked delegation.',
                      items: {
                        type: 'object',
                        properties: {
                          delegation_hash: delegationHash,
                          remaining_atomic: { type: 'string' },
                          from_chain: {
                            type: 'boolean',
                            description:
                              'False means the read fell back to the full budget. The carry REFUSES these rather than granting a fresh full period.',
                          },
                        },
                      },
                    },
                    agent_has_no_authority: { type: 'boolean' },
                    next_step: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': ownerSignedSubmitFailureResponse,
        },
      },
    },
    '/agents/{id}/rekey/{rekeyId}/issue': {
      post: {
        tags: ['Delegations'],
        operationId: 'issueRekeyDelegations',
        summary: 'Re-key step 3: build the carried delegations for the new delegate (#1698).',
        description:
          'Refuses unless the re-key is at stage "metered" — which is only reachable through the revoke, so issue-before-revoke is forbidden structurally rather than by convention. Each replaced budget yields up to two grants: a "carry" capped at the frozen remainder and EXPIRING at the old period boundary, and a paired "steady" carrying the original budget and cadence starting at that same instant. The two never overlap, so no re-key can shorten a period or grant more than the original budget within one. Returns EIP-712 payloads for the owner to sign.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, rekeyIdParam],
        responses: {
          '201': {
            description: 'Replacement delegations built, pending the owner signature.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentRekeyIssueResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Wrong stage (issue may never precede the revoke), or the carry was refused because the meter read did not come from the chain. Also returned if this re-key stopped being `metered` between the stage check and an individual delegation insert — an abandon, or another issue call for the same re-key that already reached `issued`, including one still in flight CONCURRENTLY: the whole piece-build loop and the stage flip to `issued` run in one transaction (#3450), so a second call on the same re-key either loses on the first insert or — for a re-key whose snapshot has no pieces — on the stage flip itself, and inserts nothing either way (#3439, #3450).',
          },
          '502': errorResponse,
        },
      },
    },
    '/agents/{id}/rekey/{rekeyId}/complete': {
      post: {
        tags: ['Delegations'],
        operationId: 'completeAgentRekey',
        summary:
          'Re-key steps 4 + 5: activate, rotate BOTH credentials, invalidate old-payer intents (#1698).',
        description:
          "Activates every signed replacement delegation and, in the same transaction, swaps the agent's delegate address AND mints a new API key — one operation retires the whole old credential set, because a stale API key is its own hazard (#1681 finding A). Every unexecuted intent stamped with the old payer is expired in that same transaction; #1690's signer-side payer guard is a backstop, not the primary defence. The new API key is returned ONCE, to the authenticated owner.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, rekeyIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signatures'],
                properties: {
                  signatures: {
                    type: 'array',
                    description:
                      'One entry per delegation from the issue step. Every one must be signed — a partial completion would rotate credentials while some replacement authority stayed unsigned.',
                    items: {
                      type: 'object',
                      required: ['delegation_hash', 'signature'],
                      properties: {
                        delegation_hash: delegationHash,
                        signature: hexBytes,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Re-key complete. The old API key stops authenticating immediately.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentRekeyCompleteResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agents/{id}/rekey/{rekeyId}/abandon': {
      post: {
        tags: ['Delegations'],
        operationId: 'abandonAgentRekey',
        summary:
          'Record a stopped re-key, and say plainly if it left the agent without authority (#1698).',
        description:
          'Recorded, not deleted: an abandoned re-key that got past the revoke left the agent with no authority, and the dashboard has to be able to say so rather than letting it read as a mysterious 403.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, rekeyIdParam],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { reason: { type: 'string' } } },
            },
          },
        },
        responses: {
          '200': {
            description: 'Re-key abandoned.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['abandoned', 'stage', 'agent_has_no_authority'],
                  properties: {
                    abandoned: { type: 'boolean' },
                    stage: { type: 'string', enum: ['abandoned'] },
                    agent_has_no_authority: { type: 'boolean' },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agents/{id}/delegations/revoke-all': {
      post: {
        tags: ['Delegations'],
        operationId: 'prepareRevokeAllDelegations',
        summary: 'Batch revoke step 1: ONE signature kills every non-revoked budget (#1400).',
        description:
          'Bundles one disableDelegation call per pending/active delegation into a single sponsored UserOp (capped at 25 per batch; a coarser 100-row ceiling refuses before any reconciliation reads). Rows already disabled on-chain are healed to revoked and dropped from the batch first (#1423). Response shape matches the per-hash prepare, plus the delegation_hashes the batch will kill.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: signatureSchemeBody } },
        },
        responses: {
          '200': {
            description: 'Prepared batch revocation, shaped by the signature scheme.',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      required: ['signature_scheme', 'signing_payload', 'user_operation', 'treasury_address', 'delegation_hashes', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
                        signing_payload: eip712Payload,
                        user_operation: preparedUserOperation,
                        treasury_address: address,
                        delegation_hashes: delegationHashList,
                        instructions: { type: 'string' },
                      },
                    },
                    {
                      type: 'object',
                      required: ['signature_scheme', 'user_op_hash', 'user_operation', 'treasury_address', 'delegation_hashes', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['webauthn_userop'] },
                        user_op_hash: { type: 'string' },
                        user_operation: preparedUserOperation,
                        treasury_address: address,
                        delegation_hashes: delegationHashList,
                        instructions: { type: 'string' },
                      },
                    },
                  ],
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '422': { ...errorResponse, description: 'Batch too large — revoke per hash, then retry.' },
          '502': errorResponse,
        },
      },
    },
    '/agents/{id}/delegations/revoke-all/submit': {
      post: {
        tags: ['Delegations'],
        operationId: 'submitRevokeAllDelegations',
        summary: 'Batch revoke step 2: submit the signed batch; rows flip only after the UserOp lands.',
        description:
          'The revoked set is derived SERVER-side (#3343) — every delegation this agent still holds enabled on-chain (pending, active and replaced rows); the request\'s delegation_hashes is accepted for compatibility but does not decide anything. The signed calldata must disable exactly that set (checked before submission): a subset or stale op answers 409 re-prepare, an unreadable op 400. The response reports the hashes that actually flipped (scoped to this agent), never an echo of the request.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature', 'user_operation', 'delegation_hashes'],
                properties: {
                  signature: hexBytes,
                  user_operation: preparedUserOperation,
                  delegation_hashes: delegationHashList,
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Batch disabled on-chain; the listed rows are marked revoked.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['revoked', 'tx_hash', 'delegation_hashes'],
                  properties: {
                    revoked: { type: 'boolean' },
                    tx_hash: { type: 'string' },
                    delegation_hashes: delegationHashList,
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': ownerSignedSubmitFailureResponse,
        },
      },
    },
    '/agents/{id}/account-signers': {
      get: {
        tags: ['Delegations'],
        operationId: 'getAccountSigners',
        summary: "Read the treasury account's signer set (public key material only).",
        description:
          "The exact owner configuration the account address was derived from (#887) — the dashboard rebuilds the WebAuthn signer from this. Nothing secret: an address and P256 public-key coordinates.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'The signer set. Same shape as the account-scoped read (#1679).',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HybridAccountSigners' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agents/{id}/account-signers/prepare': {
      post: {
        tags: ['Delegations'],
        operationId: 'prepareSignerChange',
        summary: 'Prepare a signer-set change (enroll a backup, remove a key) for an EXISTING signer to sign.',
        description:
          "Signer changes are ACCOUNT operations prepared here and signed by an existing signer — Haven prepares, never signs (#824). The chain's CannotRemoveLastSigner rule is mirrored as a clear 409 instead of an opaque revert; an informed two-to-one transition is permitted (#1199). Unlike the revocation prepares, this response carries no treasury_address.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: signerActionBody } },
        },
        responses: {
          '200': {
            description: 'Prepared signer change, shaped by the signature scheme.',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      required: ['signature_scheme', 'signing_payload', 'user_operation', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
                        signing_payload: eip712Payload,
                        user_operation: preparedUserOperation,
                        instructions: { type: 'string' },
                      },
                    },
                    {
                      type: 'object',
                      required: ['signature_scheme', 'user_op_hash', 'user_operation', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['webauthn_userop'] },
                        user_op_hash: { type: 'string' },
                        user_operation: preparedUserOperation,
                        instructions: { type: 'string' },
                      },
                    },
                  ],
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': errorResponse,
        },
      },
    },
    '/agents/{id}/account-signers/submit': {
      post: {
        tags: ['Delegations'],
        operationId: 'submitSignerChange',
        summary: 'Submit the signed signer-set change; storage syncs only after the on-chain op succeeds.',
        description:
          'Body precedence is envelope first, config second: a malformed body is a 400 regardless of account state. The DB sync is pinned to the SIGNED calldata — a user_operation that does not match the signed action is refused.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature', 'user_operation'],
                properties: {
                  ...signerActionBody.properties,
                  signature: hexBytes,
                  user_operation: preparedUserOperation,
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Signer set updated on-chain and in storage.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['updated', 'tx_hash'],
                  properties: {
                    updated: { type: 'boolean' },
                    tx_hash: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': ownerSignedSubmitFailureResponse,
        },
      },
    },
    // ── Agent Passport (epic #970, documented by #1446) ─────────────────────
    // GOVERNANCE METADATA, never spend authority: a passport attests that an
    // agent was issued by Haven, bound to a treasury, governed by
    // on-chain-enforced controls, and is revocable. It verifies no payment and
    // settles nothing. The word "verified" is reserved for the unissuable L2
    // tier — see docs/product/agent-passport.md.
    '/agents/{id}/passport': {
      get: {
        tags: ['Agents'],
        operationId: 'getAgentPassport',
        summary: "Read an agent's passport state and its authoritative standing.",
        description:
          "`passport: null` means the agent has none — the normal case for a basic agent, never an error (issuance is opt-in). The two fields answer different questions and are deliberately not collapsed into one badge: `standing` is the DATABASE's authoritative answer about the agent, while `passport.status`/the anchor describe how far the on-chain attestation has got. The chain lags; the database does not.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '200': {
            description: 'Passport state (or null) plus the agent\'s standing.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['passport', 'standing'],
                  properties: {
                    passport: { oneOf: [passportState, { type: 'null' }] },
                    standing: {
                      type: 'object',
                      description:
                        'The standing OBJECT (not a bare string): the database-authoritative answer plus the chain-lag transparency fields. Always present, even for an agent with no passport row.',
                      required: ['agentId', 'standing', 'anchor', 'attestationUid', 'chainLagging', 'revocationConfirmedAt'],
                      properties: {
                        agentId: { type: 'string' },
                        standing: {
                          type: 'string',
                          enum: ['active', 'suspended', 'revoked', 'unknown'],
                          description: 'THE answer, derived from agents.status alone — an agent revoked before its passport ever anchored is still revoked.',
                        },
                        anchor: {
                          type: 'string',
                          enum: ['not_anchored', 'anchored', 're_anchoring', 'revocation_pending', 'revoked_onchain'],
                          description: "Describes the chain, for transparency — not for deciding. `re_anchoring` means a re-key rotated the delegate key and the attestation naming the old one is being retired and reissued (#1699); standing is unaffected.",
                        },
                        attestationUid: { type: ['string', 'null'] },
                        chainLagging: {
                          type: 'boolean',
                          description: 'True when the database says revoked but the chain has not caught up — a merchant reading only the chain in this window would be WRONG.',
                        },
                        revocationConfirmedAt: { type: ['string', 'null'], format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
      post: {
        tags: ['Agents'],
        operationId: 'requestAgentPassport',
        summary: 'Opt an existing agent in to a passport.',
        description:
          "Owner action, never agent-authenticated: an agent must not be able to issue itself a credential. Records the request synchronously and returns **202** — the EAS write is fire-and-forget, so poll the GET (or the public verifier) for the anchored state. Idempotent: an already-anchored passport returns **200** with `already_issued: true` rather than minting a second attestation. Refusals are shaped by whose problem it is — a revoked agent is a 409 (terminal, and anchoring now would spend gas on an attestation that must be revoked immediately), an account on a RETIRED rail is also a 409 (#2138: passports are issued on the delegation rail only, because a rail that cannot transact has no spending for a contract to govern), an unbound or unsupported chain is a 400, and a deployment that has not configured issuance is a 503, because that is the operator's gap and not the caller's mistake. So is a deployment whose receipt verifier is off (#4719): a passport issued there could not be verified by any merchant. The rail refusal and the verifier refusal are ordered AFTER the idempotency check, so a passport already anchored on a legacy account still returns 200 — existing passports are left alone rather than revoked. A PAUSED agent is deliberately not blocked: pausing is reversible and `standing` already reports it as suspended.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '202': {
            description: 'Passport requested; the anchor is in progress.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['passport'],
                  properties: { passport: { oneOf: [passportState, { type: 'null' }] } },
                },
              },
            },
          },
          '200': {
            description: 'Already anchored — nothing was minted and no gas was spent.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['passport', 'already_issued'],
                  properties: {
                    passport: passportState,
                    already_issued: { type: 'boolean', enum: [true] },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'Agent has no bound account, or passports are not issued on its chain.' },
          '401': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Agent is revoked (terminal), or its account is on a retired rail — passports are issued on the delegation rail only (#2138).',
          },
          '503': { ...errorResponse, description: 'Passport issuance, or the receipt verifier (#4719), is not configured on this deployment.' },
        },
      },
    },
    '/passport/issuer': {
      get: {
        tags: ['Agents'],
        operationId: 'getPassportIssuer',
        summary: 'PUBLIC: the issuer address a merchant pins to verify receipts offline.',
        description:
          'Published so pinning is a one-time setup step rather than something a merchant extracts from a receipt it has not yet verified — trusting the issuer field of an unverified artifact is circular. Rate-limited.',
        security: [],
        responses: {
          '200': {
            description: 'The issuer and the receipt envelope parameters.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['issuer', 'version', 'receipt_ttl_seconds', 'signature_scheme'],
                  properties: {
                    issuer: address,
                    version: { type: 'string' },
                    receipt_ttl_seconds: { type: 'integer' },
                    signature_scheme: { type: 'string', examples: ['eip191-personal-sign-over-canonical-json'] },
                  },
                },
              },
            },
          },
          '429': { ...errorResponse, description: 'Rate limited.' },
          '503': { ...errorResponse, description: 'Verification is not configured on this deployment.' },
        },
      },
    },
    '/passport/verify': {
      get: {
        tags: ['Agents'],
        operationId: 'verifyPassport',
        summary: 'PUBLIC: fetch a signed governance receipt for an agent.',
        description:
          "Unauthenticated by design — the caller is a merchant deciding whether to serve an agent; it has no Haven account and cannot be asked to get one. That makes the disclosure boundary the only protection, so the receipt carries booleans and public on-chain addresses and nothing else: no budget, no balance, no owner, and no Safe/treasury identifier beyond the spend accounts a merchant already needs in order to recognise the payer (the delegate EOA on an EIP-3009 header, the smart account in erc7710 redemption). Query by EXACTLY ONE of `address` or `uid`; both or neither is a 400. **An agent with no passport is 200 with `found: false`, not a 404** — issuance is opt-in so most agents have none, and an error status invites integrations to treat a lookup failure as a pass. Only passports already public on-chain resolve; a pending or failed one is indistinguishable from having none. Caching follows the same logic: a negative answer is `no-store` (today's no can be tomorrow's yes), a receipt is cacheable for half its TTL so an HTTP cache can never outlive the signed envelope.",
        security: [],
        parameters: [
          { name: 'address', in: 'query', required: false, schema: address, description: "The agent's delegate EOA or smart account." },
          { name: 'uid', in: 'query', required: false, schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' }, description: 'EAS attestation UID.' },
        ],
        responses: {
          '200': {
            description: 'Either a signed receipt, or a clean `found: false` — both are normal answers.',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      required: ['found', 'receipt', 'signature'],
                      properties: {
                        found: { type: 'boolean', enum: [true] },
                        receipt: passportReceipt,
                        signature: { type: 'string', description: 'EIP-191 signature over the canonical JSON of `receipt`.' },
                      },
                    },
                    {
                      type: 'object',
                      required: ['found'],
                      properties: {
                        found: { type: 'boolean', enum: [false] },
                        reason: { type: 'string' },
                      },
                    },
                  ],
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'Not exactly one of address/uid, or a malformed value.' },
          '429': { ...errorResponse, description: 'Rate limited.' },
          '503': { ...errorResponse, description: 'Receipt signing is not configured — fail closed rather than serve an unsigned receipt.' },
        },
      },
    },
    // ── Account management (#1446) ──────────────────────────────────────────
    // CUSTODY BOUNDARY: Haven labels a linked account and nothing more. It
    // never signed an owner change and, since #1988, no longer constructs one
    // either. Membership truth was always on-chain (getOwners()). A user who
    // deletes an account from Haven still owns it on-chain, and manages its
    // owners with their own key wherever they like — which is the property
    // that makes removing Haven's owner-change builder a narrowing rather than
    // a loss.
    //
    // RETIRED SURFACE (#1440, owner decision 2026-08-14: the Safe rail goes
    // away entirely). Four plain-CRUD operations survive — list, rename,
    // set-default, unlink — because `smart_accounts` is shared with the
    // delegation rail. `deploy` and the import POST are TOMBSTONES:
    // registered, answering 410, with no implementation behind them since
    // #1988. Every approver route is deleted outright. Documented anyway,
    // deliberately: the spec describes the API that exists TODAY, and a 410 a
    // client can still reach is part of that API.
    //
    // #2914 (naming P5, the contraction): the `/user/safes*` paths and
    // `PUT /user/safe` are RETIRED and documented in the tombstone block
    // below. They are not deleted from this file, because a path that answers
    // 410 is part of the API a client can still reach — the same reason the
    // rail tombstones above are documented.
    // ── RETIRED Safe-vocabulary paths (#2914, naming epic #2906 phase 5) ─────
    //
    // #2907 served these and their `/user/accounts…` twins from ONE handler
    // module for exactly one release. That window is spent, so they answer
    // 410 with the replacement path instead of serving.
    //
    // Documented rather than deleted, for the same reason they are 410 rather
    // than dropped registrations: a path a client can still reach is part of
    // the API, and a bare 404 reads as a transient routing error that invites
    // a retry loop against a path that is never coming back (#834, #1328).
    // The path parameter is written `{id}` here because the retired mounts no
    // longer name it — nothing reads it before the refusal.
    '/user/safes': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listUserSafes',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `GET /user/accounts`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `GET /user/accounts`.' },
        },
      },
      post: {
        tags: ['Dashboard'],
        operationId: 'addUserSafe',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `POST /user/accounts`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `POST /user/accounts`.' },
        },
      },
    },
    '/user/safes/deploy': {
      post: {
        tags: ['Dashboard'],
        operationId: 'deployUserSafe',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `POST /user/accounts/deploy`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `POST /user/accounts/deploy`.' },
        },
      },
    },
    '/user/safes/{id}': {
      put: {
        tags: ['Dashboard'],
        operationId: 'renameUserSafe',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `PUT /user/accounts/{accountId}`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `PUT /user/accounts/{accountId}`.' },
        },
      },
      delete: {
        tags: ['Dashboard'],
        operationId: 'unlinkUserSafe',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `DELETE /user/accounts/{accountId}`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `DELETE /user/accounts/{accountId}`.' },
        },
      },
    },
    '/user/safes/{id}/default': {
      put: {
        tags: ['Dashboard'],
        operationId: 'setDefaultUserSafe',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `PUT /user/accounts/{accountId}/default`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `PUT /user/accounts/{accountId}/default`.' },
        },
      },
    },
    '/user/safes/{id}/funding': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getUserSafeFunding',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `GET /user/accounts/{accountId}/funding`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `GET /user/accounts/{accountId}/funding`.' },
        },
      },
    },
    '/user/safe': {
      put: {
        tags: ['Dashboard'],
        operationId: 'updateUserSafe',
        deprecated: true,
        summary: 'RETIRED (#2914) — always answers 410.',
        description:
          'The Safe-vocabulary paths are retired: Haven accounts are addressed as accounts. Use `PUT /user/account`, which takes the same request. **Read the replacement own schema before swapping the path** — the list envelope key moved from safes to accounts, and three of these replacements (POST /user/accounts, POST /user/accounts/deploy, PUT /user/account) are themselves 410 from the Safe-rail inflow closure (#1984), so the refusal body names the live alternative instead. The body carries replacement as a field so a client can route on it without parsing prose, and authMiddleware still runs FIRST — an anonymous caller gets 401 and never learns which paths this deployment used to serve.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The body names `PUT /user/account`.' },
        },
      },
    },
    '/user/accounts': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listUserAccounts',
        summary: "List the accounts linked to the caller's account, oldest first.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Linked accounts ordered by created_at ASC.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['accounts'],
                  properties: {
                    accounts: { type: 'array', items: account },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
      post: {
        tags: ['Dashboard'],
        operationId: 'addUserAccount',
        summary: 'RETIRED — always answers 410. Importing an account is closed.',
        description:
          '**RETIRED (#1984, epic #1440) — always answers 410 and writes nothing.** Importing was one of the four ways an account could enter Haven on the Safe rail; all four are closed. The refusal is a route preHandler, so it precedes every read and write. Kept as a compatibility tombstone rather than removed — a 410 tells an old client the flow is permanently gone, where a 404 reads as a transient routing error and invites retries (the #834 session-rail / #1328 mpp_demo pattern). Create a Haven account on the delegation rail instead (POST /accounts/hybrid). Existing linked accounts are unaffected: GET /user/accounts, rename, re-default, unlink and every read path behave exactly as before.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['account_address'],
                properties: {
                  account_address: address,
                  chain_id: { type: 'integer', description: 'Defaults to DEFAULT_CHAIN_ID (Base); must be a supported chain.' },
                  name: { type: 'string', description: "Trimmed; blank or absent becomes 'My account'." },
                },
              },
            },
          },
        },
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The Safe rail is retired; the message names POST /accounts/hybrid.' },
        },
      },
    },
    '/user/accounts/deploy': {
      post: {
        tags: ['Dashboard'],
        operationId: 'deployUserAccount',
        summary: 'RETIRED — always answers 410. Haven no longer deploys Safes.',
        description: '**RETIRED (#1984, epic #1440) — always answers 410 and spends no relayer gas.** The refusal is a route preHandler, so it precedes the relayer entirely. Historically the relayer sponsored the deployment and returned the deployed address plus the transaction hash, and owner_address was NOT checked against the caller — an unbounded-by-ownership relayer-gas surface that this retirement closes as a side effect. Create a Haven account on the delegation rail instead (POST /accounts/hybrid).',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['owner_address'],
                properties: {
                  owner_address: address,
                  chain_id: { type: 'integer', description: 'Defaults to DEFAULT_CHAIN_ID (Base); must be a supported chain.' },
                },
              },
            },
          },
        },
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The Safe rail is retired; the message names POST /accounts/hybrid.' },
        },
      },
    },
    '/user/accounts/{accountId}': {
      put: {
        tags: ['Dashboard'],
        operationId: 'renameUserAccount',
        summary: 'Rename a linked account.',
        description: 'Display metadata only — the name exists nowhere on-chain.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'accountId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Linked-account id.' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string', minLength: 1, description: 'Trimmed; blank after trimming is a 400.' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The renamed account.',
            content: { 'application/json': { schema: account } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
      delete: {
        tags: ['Dashboard'],
        operationId: 'unlinkUserAccount',
        summary: 'Unlink an account from the Haven account.',
        description:
          'Removes the link and its Haven-side metadata. **The account itself is untouched on-chain** — the user still owns it and can re-link it later. Unlinking the default account promotes the oldest remaining account that is not the merchant account; when none remains the user has no default account (#4895). Unlinking is refused while an agent has a live budget delegation (pending, active or replaced), an in-flight recovery, or an in-flight re-key, and for the merchant account (#4895).',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'accountId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Linked-account id.' }],
        responses: {
          '200': {
            description: 'Account unlinked.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'The account remains linked while a delegation, recovery, or re-key is in progress. Also (#4895) the account is the merchant account: error_code MERCHANT_ACCOUNT_UNLINK_REFUSED — unlinking deletes the account row and its indexed payments. Turning merchant services off stops receiving and keeps the account.',
          },
        },
      },
    },
    '/user/accounts/{accountId}/default': {
      put: {
        tags: ['Dashboard'],
        operationId: 'setDefaultUserAccount',
        summary: 'Make a linked account the default.',
        description: 'At most one account is default per user; setting one clears the previous. The merchant account cannot be made the default (#4895).',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'accountId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Linked-account id.' }],
        responses: {
          '200': {
            description: 'Default updated.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'The account is the merchant account (#4895): error_code MERCHANT_ACCOUNT_DEFAULT_REFUSED — the merchant account receives merchant payments and cannot also be the default spending account.',
          },
        },
      },
    },
    '/user/accounts/{accountId}/funding': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAccountFunding',
        summary: 'Machine-readable funding facts for one account: what to fund, with what, where, and how much.',
        description:
          'Read-only facts a human acts on (#2534). Funding is a human step — a transfer from the user\'s own wallet or exchange — and this is the single source an agent (or the dashboard\'s empty-state funding card) reads to hand that instruction over: the account address, the chain and its explorer, each token\'s balance and its documented `minimum_useful_human` constant, and whether the account already counts as funded (`funded`: any KNOWN token balance ≥ its minimum — a failed balance read serves the last-known figure marked stale (#3317), and a token never successfully read counts as unknown, never as unfunded). `native.needed` is always false: gas is relay-sponsored (UserOps), so no ETH is requested. `faucet_url` is present ONLY on testnets, taken from the chain registry — a link for the human; Haven never calls a faucet. Accepts the `owner_cli` device-code session in addition to the dashboard JWT. Constructs no transfer and grants no authority.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'accountId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Linked-account id (the delegation-rail account).' }],
        responses: {
          '200': {
            description: 'The funding picture for the linked account.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/FundingResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    // Four approver routes once lived under this prefix — a known-approvers
    // list, a per-account list and add, an owner-change transaction builder,
    // and a per-address removal. They are DELETED (#1988, epic #1440 slice 5),
    // exactly as the caveat above said they would be. They are gone from the
    // router too, so these are not tombstones: the paths 404.
    // ── Dashboard account + owner directory (#1446) ─────────────────────────
    // Profile/preference writes are the user's own record. The owner
    // directory reads owners LIVE from every linked account, so it is
    // Safe-rail-shaped and inherits the #1440 retirement caveat recorded on
    // the /user/accounts block: an alias is decoration over on-chain membership,
    // never a grant.
    '/user/profile': {
      put: {
        tags: ['Dashboard'],
        operationId: 'updateUserProfile',
        summary: "Rename the caller's own account.",
        description: 'Returns the FULL profile row (including currency_preference and created_at) — a wider shape than the wallet and safe writes below.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string', minLength: 1, maxLength: 80, description: 'Trimmed; blank or over 80 characters is a 400.' } },
              },
            },
          },
        },
        responses: {
          '200': { description: 'The updated profile.', content: { 'application/json': { schema: userProfile } } },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The account was deleted while a valid token for it was still in flight.' },
        },
      },
    },
    '/user/wallet': {
      put: {
        tags: ['Dashboard'],
        operationId: 'updateUserWallet',
        summary: "Record the caller's connected wallet address.",
        description: 'Bookkeeping only: recording an address grants Haven nothing and moves nothing. Returns the narrower five-field identity projection, not the full profile.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['wallet_address'],
                properties: { wallet_address: address },
              },
            },
          },
        },
        responses: {
          '200': { description: 'The updated identity projection.', content: { 'application/json': { schema: userIdentity } } },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/user/account': {
      put: {
        tags: ['Dashboard'],
        operationId: 'updateUserAccount',
        summary: 'RETIRED — always answers 410. This link is an import.',
        description: "**RETIRED (#1984, epic #1440) — always answers 410 and writes nothing.** This route linked an account as the user's default, emitting the `safe_imported` funnel event: it is an IMPORT, so it retires with the rail. Kept as a compatibility tombstone; create a Haven account on the delegation rail instead (POST /accounts/hybrid).",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['account_address'],
                properties: {
                  account_address: address,
                  chain_id: { type: 'integer', description: 'Defaults to DEFAULT_CHAIN_ID (Base).' },
                },
              },
            },
          },
        },
        responses: {
          '401': errorResponse,
          '410': { ...errorResponse, description: 'Always. The Safe rail is retired; the message names POST /accounts/hybrid.' },
        },
      },
    },
    '/user/signers': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listUserSigners',
        summary: "List the caller's signers across all of their accounts, each once.",
        description:
          "Every signer of the caller's live Hybrid DeleGator accounts on every chain, deduplicated: a passkey by `key_id` (one passkey sits on every chain's account), an owner wallet by address (always lowercase). Each lists the accounts it approves. Passkeys come first, ordered by `created_at` ascending (unknown last, then `key_id`); wallets follow, ordered by address. Each `accounts` list is ordered by chain then address. `created_at` is the earliest enrollment date known for the key, null when none is recorded. Public-key material only; an account whose signer configuration cannot be resolved is skipped.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The deduplicated signer list.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['signers'],
                  properties: {
                    signers: {
                      type: 'array',
                      items: {
                        oneOf: [
                          {
                            type: 'object',
                            required: ['kind', 'key_id', 'created_at', 'accounts'],
                            properties: {
                              kind: { type: 'string', enum: ['passkey'] },
                              key_id: { type: 'string' },
                              created_at: { type: 'string', format: 'date-time', nullable: true },
                              accounts: { type: 'array', items: userSignerAccount },
                            },
                          },
                          {
                            type: 'object',
                            required: ['kind', 'address', 'accounts'],
                            properties: {
                              kind: { type: 'string', enum: ['wallet'] },
                              address: address,
                              accounts: { type: 'array', items: userSignerAccount },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/user/preferences': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getUserPreferences',
        summary: "Read the caller's display-currency preference.",
        description: "Defaults to 'SEK' when the account has never set one — a value, not an absence.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The current preference.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['currency_preference'],
                  properties: { currency_preference: { type: 'string' } },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
      put: {
        tags: ['Dashboard'],
        operationId: 'updateUserPreferences',
        summary: 'Set the display-currency preference.',
        description: 'Names the currency a transaction’s converted amount (`convertedAmount`) is struck in. Display only — it changes no balance, no price and no settlement asset.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['currency_preference'],
                // #3127: SEK joins the set — the served default had no way to
                // be selected, so the enum and the served currency disagreed.
                // Kept in lockstep with `domain/transaction-currency.ts`'s
                // `TRANSACTION_CURRENCIES`, the same list the transaction
                // path converts against.
                properties: { currency_preference: { type: 'string', enum: ['SEK', 'USD', 'EUR'] } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The stored preference.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['currency_preference'],
                  properties: { currency_preference: { type: 'string' } },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/user/attention-dismissals': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listAttentionDismissals',
        summary: 'The caller\u2019s saved "Needs attention" dismissals and acknowledgements.',
        description:
          'Server-saved dismissals for the recurring "Needs attention" items (#3813), stored per account (backup) and per agent (needs setup) — permanent, and visible from every device of the same user — plus #4324\u2019s acknowledgements of the event-driven items, which return when something newer happens. Presentation-only: nothing here is on the payment path, and there is no undismiss — the backup recommendation stays visible on the account page and a budget-less agent on the agent page.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Every dismissal the caller has made, oldest first.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/AttentionDismissalsResponse' } },
            },
          },
          '401': errorResponse,
        },
      },
      post: {
        tags: ['Dashboard'],
        operationId: 'createAttentionDismissal',
        summary: 'Dismiss or acknowledge one "Needs attention" item.',
        description:
          'Idempotent for the permanent kinds: re-dismissing answers the same 201 as the first write. An acknowledgement (#4324) moves `acknowledged_at` to now. `item_kind` decides which ids the body must carry — `no-backup` requires `account_id` (the backup item is per account); `needs-setup`, `budget-reached`, `budget-scope` and an attributed `payments-failed` require `agent_id`; `budget-usage` requires `agent_id` and the firing budget\u2019s `period_end`; `haven-paused` and the unattributed `payments-failed` carry no id. A foreign or unknown id is a 404, never a 403 — the route does not confirm that an id exists.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/AttentionDismissalInput' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Dismissed. Returns the stored dismissal.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/AttentionDismissal' } },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The account or agent does not exist or belongs to another user.' },
        },
      },
    },
    // #4709 (epic #4701 decision 4): the "Since your last visit" marker. The
    // client generates `entry_id` and stores it BEFORE calling, so a retry
    // after a lost response returns the same window instead of erasing it.
    '/user/visits': {
      post: {
        tags: ['Dashboard'],
        operationId: 'openUserVisit',
        summary: 'Open (or re-open) one visit entry and return its window.',
        description:
          'One atomic write under the row lock. The window a "Since your last visit" line describes is `(previous, current]`: `previous` is the instant the PREVIOUS entry opened (null on the first ever visit) and `current` this one. The same `entry_id` returns the same bounds without moving the marker; a different id opens a new entry, and `current` never goes backwards. Two near-simultaneous entries get consecutive windows that do not overlap. Display-only: this marker is never read by a payment path.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UserVisitInput' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The entry’s window.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/UserVisitResponse' } },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The account no longer exists.' },
        },
      },
    },
    // #2847 (epic #1440): the /user/owners directory is deleted. It probed
    // each linked account's owners over the Safe ABI and answered
    // { owners: [], partialFailure: true } on every delegation account, and
    // the alias writes behind it served no surviving surface.
    // ── Bookkeeping: export, reconcile, categories (#1446, epic #462) ───────
    // Read-only over settled-payment data. No custody surface: nothing here
    // moves money, and the accounting feed below is deliberately NON-ASSERTING
    // (#491) — it hands the accounting tool a draft, never a booked verdict.
    '/accounting/export': {
      get: {
        tags: ['Dashboard'],
        operationId: 'exportAccounting',
        summary: 'Legacy SIE export — GATED OFF by default.',
        description:
          "Superseded by the non-asserting accounting feed (#491): agent spend now syncs into the accounting tool as draft transactions instead of being exported as an asserting SIE file. **410 is the normal answer on a default deployment**; the route only serves when the legacy flag is on. Responds with a FILE, not JSON — Content-Disposition attachment, plus the custom headers X-Export-Entry-Count and X-Export-Skipped reporting how many entries were written and how many could not be.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['sie'] }, description: "Defaults to 'sie'; anything else is a 400." },
          { name: 'from', in: 'query', schema: { type: 'string', pattern: ISO_DATE_PREFIX }, description: 'ISO date (YYYY-MM-DD…).' },
          { name: 'to', in: 'query', schema: { type: 'string', pattern: ISO_DATE_PREFIX }, description: 'ISO date (YYYY-MM-DD…).' },
          { name: 'company', in: 'query', schema: { type: 'string' }, description: "Company name in the file header; defaults to 'Haven'." },
        ],
        responses: {
          '200': {
            description: 'The SIE file.',
            headers: {
              'X-Export-Entry-Count': { schema: { type: 'string' }, description: 'Entries written.' },
              'X-Export-Skipped': { schema: { type: 'string' }, description: 'Entries that could not be written.' },
            },
            content: { 'application/octet-stream': { schema: { type: 'string' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '410': { ...errorResponse, description: 'The default: SIE export is retired in favour of the accounting feed.' },
        },
      },
    },
    '/accounting/reconcile': {
      get: {
        tags: ['Dashboard'],
        operationId: 'reconcileAccounting',
        summary: 'Surface the entries that cannot book cleanly over a period.',
        description:
          'Read-only diagnosis, never a fix: it classifies each entry and counts the classes, so a user can see WHY a period will not balance before trying to book it. Note the camelCase byStatus/paymentId/txHash/settledAt fields — this report comes from the accounting module, not from SQL rows.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', pattern: ISO_DATE_PREFIX }, description: 'ISO date.' },
          { name: 'to', in: 'query', schema: { type: 'string', pattern: ISO_DATE_PREFIX }, description: 'ISO date.' },
        ],
        responses: {
          '200': {
            description: 'The reconciliation report.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['total', 'ok', 'issues', 'byStatus', 'items'],
                  properties: {
                    total: { type: 'integer' },
                    ok: { type: 'integer' },
                    issues: { type: 'integer' },
                    byStatus: {
                      type: 'object',
                      required: ['ok', 'missing_fx', 'missing_tx', 'unbalanced'],
                      properties: {
                        ok: { type: 'integer' },
                        missing_fx: { type: 'integer', description: 'No SEK amount — the FX rate was unavailable.' },
                        missing_tx: { type: 'integer', description: 'No transaction hash to anchor the entry.' },
                        unbalanced: { type: 'integer', description: 'Debits and credits disagree.' },
                      },
                    },
                    items: {
                      type: 'array',
                      description:
                        'ONLY the entries that need attention — an entry classified ok is counted in byStatus but never listed here, so items.length is issues, not total.',
                      items: {
                        type: 'object',
                        required: ['paymentId', 'txHash', 'settledAt', 'status'],
                        properties: {
                          paymentId: { type: 'string' },
                          txHash: { type: 'string' },
                          settledAt: { type: 'string' },
                          status: { type: 'string', enum: ['ok', 'missing_fx', 'missing_tx', 'unbalanced'] },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/accounting/categories': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listAccountOverrides',
        summary: "The caller's per-merchant BAS account overrides.",
        description:
          'NOTE THE CASING: this read returns the SQL rows as-is (resource_url/bas_account, snake_case), while the write below echoes its own request fields (resourceUrl/account, camelCase). Same path, two conventions — documented rather than normalised, because a generated client must match what the routes actually emit.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Overrides ordered by resource_url.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['overrides'],
                  properties: {
                    overrides: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['resource_url', 'bas_account'],
                        properties: {
                          resource_url: { type: 'string' },
                          bas_account: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
      put: {
        tags: ['Dashboard'],
        operationId: 'setAccountOverride',
        summary: 'Map a merchant to a BAS account.',
        description:
          'Idempotent upsert keyed on (user, resourceUrl). A category is a bookkeeping label — it changes no payment and moves nothing. The response echoes the request fields in camelCase, unlike the snake_case read above.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['resourceUrl', 'account'],
                properties: {
                  resourceUrl: { type: 'string', minLength: 1 },
                  account: { type: 'string', pattern: '^[0-9]{3,6}$', description: 'A BAS account number.' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The stored override, echoed.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['resourceUrl', 'account'],
                  properties: { resourceUrl: { type: 'string' }, account: { type: 'string' } },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
      delete: {
        tags: ['Dashboard'],
        operationId: 'clearAccountOverride',
        summary: "Clear a merchant's BAS account override.",
        description: 'Answers **204 No Content**, not a success envelope. Idempotent: clearing an override that was never set still succeeds.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'resourceUrl', in: 'query', required: true, schema: { type: 'string' } }],
        responses: {
          '204': { description: 'Override cleared (or was never set).' },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/accounting/feed/status': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAccountingFeedStatus',
        summary: 'Whether the accounting feed is available, connected, and live — plus recent syncs.',
        description:
          'Deliberately NOT gated, unlike the actions below: the page must be able to tell whether to render the full UI, an upsell, or nothing at all, and a 404 here would make "not entitled" indistinguishable from "broken". `liveSyncReady` false means sync is a preview that delivers nowhere — the provider adapter is not configured on this deployment. When the feed is unavailable the answer is a complete, honest shape with available:false and an empty syncs list, not an error. #2869: it answers 200 in every off state — `hosted:false` is "not available on self-hosted", `hosted:true, enabled:false` is "Coming soon" (visible in production by owner decision), and `enabled:true, entitled:false` is the add-on state; the gated actions 404 in all three.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Feed status.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['hosted', 'enabled', 'flagEnabled', 'liveSyncReady', 'entitled', 'entitlementMode', 'available', 'connected', 'companyName', 'destination', 'missingScopes', 'syncs', 'counts'],
                  properties: {
                    hosted: { type: 'boolean', description: 'This deployment is the hosted Haven (`HAVEN_HOSTED`). False on a self-hosted box, where the feed is not available and never "coming soon" (#2869).' },
                    enabled: { type: 'boolean', description: '#2869: the `HAVEN_ACCOUNTING_ENABLED` flag. `hosted && !enabled` is the "Coming soon" state the dashboard shows in production.' },
                    flagEnabled: { type: 'boolean', deprecated: true, description: 'Deprecated — same value as `enabled`; removed one release after #2869.' },
                    liveSyncReady: { type: 'boolean', description: 'A real provider adapter is registered.' },
                    entitled: {
                      type: 'boolean',
                      description:
                        '#2861: whether THIS account passes the entitlement check — in mode `granted` it holds the row, in mode `all` every account does. Always false when `hosted` or `enabled` is false, so the UI can tell "feature off" from "not entitled" without a second call.',
                    },
                    entitlementMode: {
                      type: 'string',
                      enum: ['granted', 'all'],
                      description: 'How entitlement is decided on this deployment (`HAVEN_ACCOUNTING_ENTITLEMENT_MODE`). `granted` (the default): the account must hold an entitlement row. `all`: every account on this deployment is entitled.',
                    },
                    available: { type: 'boolean', description: 'hosted AND enabled AND entitled — the one field a caller needs to decide whether to render the feed.' },
                    connected: { type: 'boolean', description: 'The caller has a live provider connection.' },
                    companyName: {
                      type: ['string', 'null'],
                      description: 'The company the ACTIVE connection points at, as the provider reported it (#2864) — "Connected to <Company AB>". Null when not connected, when the grant could not read it (`scope_missing`), or when the feed is unavailable.',
                    },
                    destination: {
                      type: ['object', 'null'],
                      required: ['provider', 'displayName', 'status', 'companyName', 'lastPushAt'],
                      description:
                        '#2869: the connection flagged as the feed destination WHATEVER its status — the page summary line ("Feeding Fortnox · Company AB · last push …") and the sidebar attention badge read it. A `needs_reauthorisation` / `scope_missing` / `revoked_at_provider` destination is the attention state. Metadata only, never secrets. Null when there is no destination row or the feed is unavailable.',
                      properties: {
                        provider: { type: 'string', examples: ['fortnox'] },
                        displayName: { type: 'string' },
                        status: {
                          type: 'string',
                          enum: ['connected', 'needs_reauthorisation', 'revoked_at_provider', 'scope_missing', 'needs_attention', 'disconnected'],
                        },
                        companyName: { type: ['string', 'null'] },
                        lastPushAt: { type: ['string', 'null'], format: 'date-time' },
                      },
                    },
                    missingScopes: {
                      type: 'array',
                      items: { type: 'string' },
                      description:
                        '#2865: the scopes the DESTINATION connection lacks (the row flagged as destination, whatever its status — a `scope_missing` destination reports `connected:false` and names them here), so the UI can say which scope a reconnect adds. Empty when nothing is missing or there is no destination; always present.',
                    },
                    syncs: { type: 'array', items: feedSyncRow },
                    counts: {
                      type: 'object',
                      required: ['pending', 'failed', 'exhausted'],
                      description:
                        '#2866: sync rows by retry state, over ALL of the caller\'s rows (the `syncs` list is capped). `pending` is in flight (or a stale claim the sweep will release), `failed` is retryable — the background sweep re-feeds it with backoff — and `exhausted` is a `failed` row at the attempt cap (8) that the sweep has given up on; its `error` starts with `exhausted:` until a manual "Sync now" re-claims it (a later failure then carries the plain reason while `attempts` keeps it in this count). "Sync now" still retries exhausted rows. Zeros when the feed is unavailable.',
                      properties: {
                        pending: { type: 'integer' },
                        failed: { type: 'integer' },
                        exhausted: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/accounting/feed/sync': {
      post: {
        tags: ['Dashboard'],
        operationId: 'syncAccountingFeed',
        summary: 'Backfill and retry the feed for the caller.',
        description:
          'Pushes what has not been pushed and retries what failed. Gated: **404 when the feed is unavailable**, which is how an unentitled caller sees it. `fed` counts the payments this call actually pushed (#2915) — a candidate whose FX was not ready, that was skipped, or that failed is not counted even though it was enumerated; `total` is how many were enumerated. 0 fed is a normal answer, not a failure.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Payments pushed, and how many candidates the call enumerated.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['fed', 'total'],
                  properties: {
                    fed: { type: 'integer', description: 'Payments this call pushed (at most 200).' },
                    total: { type: 'integer', description: 'Payments this call enumerated as candidates — the ones not in `fed` were skipped, failed, or were not feedable (no book-time SEK, below the floor).' },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The accounting feed is not available for this caller.' },
        },
      },
    },
    '/accounting/feed/verify/{paymentId}': {
      get: {
        tags: ['Dashboard'],
        operationId: 'verifyAccountingFeedInvoice',
        summary: "Read back a pushed invoice from the provider's own records.",
        description:
          'Strictly read-only (#1362): it confirms whether the supplier invoice still exists and whether a human has booked it, and asserts nothing — the non-asserting principle is untouched. A payment that was never pushed, a disconnected provider, or a sync row with no invoice reference all answer 409 with a machine-readable error_code, because none of them is a verification result.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'paymentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Haven payment id (a uuid, as every other `paymentId` path parameter says — #3030).' }],
        responses: {
          '200': {
            description: "The provider's verdict.",
            content: { 'application/json': { schema: invoiceVerification } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The accounting feed is not available for this caller.' },
          '409': {
            description: 'Not verifiable — not pushed, not connected, or no invoice reference.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['error', 'error_code'],
                  properties: {
                    error: { type: 'string' },
                    error_code: { type: 'string', enum: ['not_pushed', 'not_connected', 'no_invoice_ref'] },
                    status: { type: ['string', 'null'] },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/accounting/feed/reopen/{paymentId}': {
      post: {
        tags: ['Dashboard'],
        operationId: 'reopenAccountingFeedPush',
        summary: 'Reopen a pushed row for retry — only when the provider confirms the invoice is gone.',
        description:
          "The ONLY path that flips a pushed row back to retryable, and it is conditional on the PROVIDER, not on the caller's say-so (#1365): the server re-runs the read-back and reopens only when the invoice is confirmed gone, or when a number collision proves the invoice at that number is not ours. **An invoice that still exists refuses with 409 and writes nothing** — that is the double-post guard, and reopening against a live invoice would duplicate it. A row that moved between the check and the flip (raced by a concurrent sync) also refuses rather than pretending. After a successful reopen, the next sync re-claims and re-pushes through the normal retry path.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'paymentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Haven payment id (a uuid, as every other `paymentId` path parameter says — #3030).' }],
        responses: {
          '200': {
            description: 'Row reopened for retry.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['reopened', 'payment_id', 'next'],
                  properties: {
                    reopened: { type: 'boolean', enum: [true] },
                    payment_id: { type: 'string' },
                    next: { type: 'string' },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The accounting feed is not available for this caller.' },
          '409': {
            description: 'Refused, nothing written — the invoice still exists, the row is not pushed, it moved under us, or (#2864, `previous_company`) the row was delivered into the company the connection pointed at BEFORE its latest company switch: its record lives in that company, "missing" in the current one is the correct verdict, and reopening would re-feed the previous company\'s history into the new one.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['error', 'error_code'],
                  properties: {
                    error: { type: 'string' },
                    error_code: { type: 'string', enum: ['not_pushed', 'not_connected', 'no_invoice_ref', 'invoice_exists', 'previous_company'] },
                    invoice_number: { type: 'integer' },
                    switched_at: { type: 'string', format: 'date-time', description: 'With `previous_company`: when the connection switched company.' },
                  },
                },
              },
            },
          },
        },
      },
    },
    // ── Accounting connections, provider-generic (#2862, epic #2858) ─────────
    // Replaces `/accounting/fortnox/*`. CREDENTIAL BOUNDARY: OAuth tokens and
    // API keys live server-side only, encrypted at rest. NOTHING in this
    // surface returns them — every connection answer is metadata, the API-key
    // route never echoes the key, and the callback redirects without echoing
    // anything it received. Pinned by the route tests, written as redaction
    // tests rather than shape tests.
    //
    // This router is registered WITHOUT the global auth hook, deliberately:
    // the callback is a browser redirect from the provider and carries no JWT,
    // so every other route opts into authentication per-route instead.
    //
    // Verify, reopen, sync and status keep their feed-scoped home under
    // `/accounting/feed/*` (review, 2026-09-11): they act on the ACTIVE
    // destination, so there is no provider-scoped duplicate of them here.
    '/accounting/webhooks/accounted/{token}': {
      post: {
        tags: ['Webhooks'],
        operationId: 'accountedWebhookCallback',
        summary: 'PUBLIC Accounted webhook callback — authenticated by the capability token + the HMAC signature, not by a session.',
        description:
          "Hit by Accounted's dispatcher (#3019). `<token>` is the per-connection capability token (32 random bytes base64url, generated at connect — the URL's first credential); the body is HMAC-verified against the connection's stored subscription secret (`X-Gnubok-Signature`, `t=<unix>,v1=<hex>`, over `${t}.${rawBody}` — the second credential, checked BEFORE any JSON parse on the raw bytes; `t` older than 5 minutes is refused). **400** on a bad signature or stale timestamp, **404** on an unknown token, **200** for everything else: feature off, `webhook.test`, unknown event types, duplicates (the `(provider, delivery_id)` row is written before the 2xx), and success — **never 410 and never any 3xx** (either would auto-disable the subscription or hand the provider a URL it did not register). Rate-limited at 600/min keyed per IP (the webhook route has no auth hook, #4955).",
        security: [],
        parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Acknowledged (or refused-with-a-counter — see the body). The provider stops retrying on 2xx.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status'],
                  properties: { status: { type: 'string' }, counted: { type: 'string' }, deliveryId: { type: 'string' } },
                },
              },
            },
          },
          '400': { description: 'Bad or malformed signature, or a stale timestamp.' },
          '404': { description: 'No connection carries this token.' },
        },
      },
    },
    // The trailing-slash twin of the callback path, registered so Fastify's
    // redirect never answers the provider with a 3xx (a 3xx or a 410
    // auto-disables the subscription). Same handler, same contract, own
    // operationId because the generator indexes by operation.
    '/accounting/webhooks/accounted/{token}/': {
      post: {
        tags: ['Webhooks'],
        operationId: 'accountedWebhookCallbackTrailingSlash',
        summary: 'PUBLIC Accounted webhook callback (trailing-slash twin — the same handler; never a redirect).',
        description:
          'Registered EXPLICITLY so the provider never meets Fastify\'s trailing-slash redirect: a 3xx would hand it a URL the subscription was not registered with, and a 410 would auto-disable the subscription without replay (#3019). Identical contract to `accountedWebhookCallback`.',
        security: [],
        parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Acknowledged (or refused-with-a-counter — see the body). The provider stops retrying on 2xx.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status'],
                  properties: { status: { type: 'string' }, counted: { type: 'string' }, deliveryId: { type: 'string' } },
                },
              },
            },
          },
          '400': { description: 'Bad or malformed signature, or a stale timestamp.' },
          '404': { description: 'No connection carries this token.' },
        },
      },
    },
    '/accounting/providers': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listAccountingProviders',
        summary: 'The accounting providers Haven knows about, live or coming soon.',
        description:
          'Four today: Fortnox and Accounted (`live` — Fortnox over OAuth2, Accounted over a pasted API key) and Light, Igdrasil (`coming_soon` — listed by product decision; Light has no connector yet, and Igdrasil\'s connector exists but is not yet live-verified). Only a `live` provider accepts a connect. `configured` says whether THIS deployment can connect it.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The registry.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['providers'],
                  properties: { providers: { type: 'array', items: accountingProvider } },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/accounting/connections': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listAccountingConnections',
        summary: "The caller's accounting connections — metadata only, never secrets.",
        description:
          'One entry per provider the caller has ever connected; a disconnected one stays as `status: disconnected` (history stays, secrets cleared). Exactly one carries `isActiveDestination: true` while any is connected.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Connections.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['connections'],
                  properties: { connections: { type: 'array', items: accountingConnection } },
                },
              },
            },
          },
          '401': errorResponse,
          '404': accountingFeatureGate404,
        },
      },
    },
    '/accounting/connections/{provider}/connect-url': {
      post: {
        tags: ['Dashboard'],
        operationId: 'getAccountingConnectUrl',
        summary: 'Get the consent URL for a live OAuth2 provider, as JSON.',
        description:
          "A single-page app cannot carry its Bearer token through a plain browser navigation, so it fetches the URL here and navigates itself. The URL embeds a signed `state` that expires in 10 minutes, carries a purpose claim `authMiddleware` rejects, is bound to the provider, and is SINGLE-USE (a `jti` the callback consumes) — see the callback.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' }, description: 'Provider id from /accounting/providers.' }],
        responses: {
          '200': {
            description: 'The consent URL. Carries no token material.',
            content: {
              'application/json': {
                schema: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } },
              },
            },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'Unknown provider, or the accounting feature is off (#2918, same body shape as `requireAccountingFeed`).' },
          '409': providerRefusal,
          '503': { ...errorResponse, description: 'The provider is live but not configured on this deployment.' },
        },
      },
    },
    '/accounting/connections/{provider}/callback': {
      get: {
        tags: ['Dashboard'],
        operationId: 'accountingOAuthCallback',
        summary: 'PUBLIC OAuth callback — authenticated by the signed state, not by a session.',
        description:
          "Hit by a browser redirect from the provider, which carries no JWT. The caller is authenticated by the `state` this flow issued: it must verify, carry the accounting_oauth PURPOSE claim (an ordinary session token is rejected), name THIS provider, and its `jti` must not have been seen before — the state is consumed before the code is exchanged, so a replay never reaches the provider. **Every outcome is a redirect to the accounting page, never JSON**, and every failure collapses to the same `connect=error` regardless of cause: a bad or replayed state, a failed code exchange, a missing secrets key and a failed save are indistinguishable to the browser by design. Two outcomes are named because the user can act on them: a user-declined consent is `connect=denied` (their own action, not a failure to hide), and a company that books in a currency Haven does not feed is `connect=error&reason=unsupported_currency` (#2864, widened by #2877: \"Haven feeds SEK, EUR, USD, DKK, NOK and GBP ledgers\" — nothing was stored; an existing connection is left as it was, and the user can pick another company). #2918: this route is NEVER the bare 404 the other connection routes answer when the feature is off — a consent can be mid-flight when the flag is flipped, so the off-path still redirects, named `connect=error&reason=feature_off`, and the `state`'s `jti` is consumed either way (a state cannot be banked while the flag is off and replayed after it comes back on).",
        security: [],
        parameters: [
          { name: 'provider', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'code', in: 'query', schema: { type: 'string' }, description: 'Authorization code from the provider.' },
          { name: 'state', in: 'query', schema: { type: 'string' }, description: 'The signed, purpose-scoped, single-use state this flow issued.' },
          { name: 'error', in: 'query', schema: { type: 'string' }, description: 'Present when the user declined consent.' },
        ],
        responses: {
          '302': {
            description: 'Always a redirect to `/accounting?provider=<id>&connect=connected|denied|error`, with `&reason=unsupported_currency` on the one named refusal, or `&reason=feature_off` (#2918) when the deployment is not hosted or the flag is off.',
          },
        },
      },
    },
    '/accounting/connections/{provider}/api-key': {
      post: {
        tags: ['Dashboard'],
        operationId: 'connectAccountingApiKey',
        summary: 'Connect a live API-key provider: validate the key at the provider, then store it encrypted.',
        description:
          'The key is validated by asking the provider who it belongs to; a key the provider rejects never lands (400). A company that books in a currency outside the supported list is refused (409 `UNSUPPORTED_BASE_CURRENCY`, "Haven feeds SEK, EUR, USD, DKK, NOK and GBP ledgers") BEFORE the key is stored — nothing lands, an existing connection is left as it was. A VALID key that can see MORE THAN ONE company is refused too (#3017: 409 `MULTI_COMPANY_KEY` — the feed has no per-push company choice, so create a key scoped to one company). Accounted is live today; Light is listed `coming_soon`. The key is never echoed.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['apiKey'], properties: { apiKey: { type: 'string' } } },
            },
          },
        },
        responses: {
          '201': {
            description: 'Connected. Metadata only.',
            content: {
              'application/json': {
                schema: { type: 'object', required: ['connection'], properties: { connection: accountingConnection } },
              },
            },
          },
          '400': { ...errorResponse, description: 'Missing key, or the provider rejected it.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'Unknown provider, or the accounting feature is off (#2918, same body shape as `requireAccountingFeed`).' },
          '409': {
            ...providerRefusal,
            description: 'Refused: the provider is not live (`PROVIDER_NOT_LIVE`), the flow does not match its auth kind (`WRONG_AUTH_KIND`), the company books in a currency outside the supported list (`UNSUPPORTED_BASE_CURRENCY`, #2864/#2877 — nothing stored), or the key can see more than one company (`MULTI_COMPANY_KEY`, #3017 — nothing stored; create a key scoped to one company).',
          },
          '503': { ...errorResponse, description: 'The provider is live but not configured on this deployment.' },
        },
      },
    },
    '/accounting/connections/{provider}': {
      delete: {
        tags: ['Dashboard'],
        operationId: 'disconnectAccountingProvider',
        summary: 'Disconnect a provider for the caller.',
        description:
          'Clears the stored secrets and marks the connection `disconnected` — the row stays because sync history references it (owner decision). When the provider declares the `revoke` capability the grant is revoked at the provider first. Answers **204 No Content** and returns no token material. Idempotent — disconnecting when nothing is connected still succeeds.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '204': { description: 'Disconnected (or was never connected).' },
          '401': errorResponse,
          '404': accountingFeatureGate404,
        },
      },
    },
    '/accounting/connections/{provider}/activate': {
      post: {
        tags: ['Dashboard'],
        operationId: 'activateAccountingConnection',
        summary: 'Make this connection the feed destination; feed_from = now.',
        description:
          "Exactly one connection is where settled payments go. Activating another sets its `feedFrom` to now, so switching destination never re-feeds history into the new ledger — the epic's feed-from rule. A user who wants history chooses a backfill (`POST /accounting/connections/{provider}/backfill`, #2867). Only a `connected` connection can be activated.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'The now-active connection.',
            content: {
              'application/json': {
                schema: { type: 'object', required: ['connection'], properties: { connection: accountingConnection } },
              },
            },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No connection for this provider, or the accounting feature is off (#2918, same body shape as `requireAccountingFeed`).' },
          '409': { ...errorResponse, description: 'The connection is not in the `connected` state.' },
        },
      },
    },
    '/accounting/connections/{provider}/backfill': {
      post: {
        tags: ['Dashboard'],
        operationId: 'backfillAccountingConnection',
        summary: 'Include history: move feed_from EARLIER to `since` and run one bounded sync.',
        description:
          "The user's explicit choice to feed payments settled before the connection became the destination (#2867). Every connection gets `feedFrom = now` at connect and at activate, so nothing is re-fed unasked; this is the ONE call that moves it earlier. `since` must be an ISO date in the past and not before 2020-01-01 (400 `SINCE_INVALID`), and EARLIER than the current `feedFrom` (400 `SINCE_NOT_EARLIER` — a backfill only ever includes more history; moving the floor forward is activate's job; a connection with no floor already feeds everything and is refused the same way). Only the active, `connected` destination can be backfilled (409 `NOT_ACTIVE`). The choice is recorded on the connection and one sync runs, bounded to 200 payments and resumable — press Sync now for the rest. Ignores `autoFeed: false`: this is a manual action.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['since'],
                properties: { since: { type: 'string', pattern: ISO_DATE_PREFIX, description: 'ISO date or date-time; the new feed-from floor. (#3030: was declared `format: date-time`, which refused the plain date the description — and the dashboard — send; the pattern states the prefix and the handler decides parseability, the 2020 floor and the future bound.)', examples: ['2026-01-01'] } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The new floor, how many payments this call pushed, and how many it enumerated (0 fed is normal when the history is already pushed or empty).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['feedFrom', 'fed', 'total'],
                  properties: {
                    feedFrom: { type: 'string', format: 'date-time', description: 'The connection\'s feed-from after the move — `since`, normalised.' },
                    fed: { type: 'integer', description: 'Payments this call pushed (at most 200).' },
                    total: { type: 'integer', description: 'Payments this call enumerated — the ones not in `fed` were skipped, failed, or were not feedable (no book-time SEK, below the floor).' },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: '`SINCE_INVALID` (not a date, in the future, before 2020-01-01) or `SINCE_NOT_EARLIER` (not earlier than the current feed-from, or the connection has no floor).' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No connection for this provider, or the accounting feature is off (#2918, same body shape as `requireAccountingFeed`).' },
          '409': { ...errorResponse, description: 'The connection is not the active `connected` destination (`NOT_ACTIVE`).' },
        },
      },
    },
    '/accounting/connections/{provider}/settings': {
      patch: {
        tags: ['Dashboard'],
        operationId: 'updateAccountingConnectionSettings',
        summary: 'Per-connection settings: suggested account and auto-feed.',
        description:
          'Exactly two keys, each optional (#2867). `suggested_account`: for Fortnox a four-digit BAS account (`^[1-8]\\d{3}$`), for other providers a non-empty string of at most 32 characters, `null` to clear; it reaches the ledger only as the connector\'s non-asserting hint, never as an account field. `auto_feed`: `false` makes the settlement hook and the retry sweep skip this user while Sync now and the backfill still push; absent = `true`. Any other key, or an invalid value, is a 400 that names the key. Other stored connection state (the company-switch log, the backfill record) is preserved — the write is a merge. Supplier strategy is not a setting (one supplier per merchant, fixed).',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  suggested_account: { type: ['string', 'null'], description: 'Fortnox: a four-digit BAS account. Null clears.', examples: ['6540'] },
                  auto_feed: { type: 'boolean', description: 'False = manual only.' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The connection with its settings after the merge.',
            content: {
              'application/json': {
                schema: { type: 'object', required: ['connection'], properties: { connection: accountingConnection } },
              },
            },
          },
          '400': {
            description: 'An unknown key or an invalid value; `key` names it.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['error', 'error_code', 'key'],
                  properties: {
                    error: { type: 'string' },
                    error_code: { type: 'string', enum: ['INVALID_SETTING'] },
                    key: { type: ['string', 'null'], description: 'The offending setting, or null when the body itself is not an object.' },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No connection for this provider, or the accounting feature is off (#2918, same body shape as `requireAccountingFeed`).' },
        },
      },
    },
    '/accounting/fortnox/push': {
      post: {
        tags: ['Dashboard'],
        operationId: 'pushFortnoxVouchers',
        summary: 'Legacy asserting voucher push — GATED OFF by default.',
        description:
          "The one Fortnox-shaped path left after #2862 replaced `/accounting/fortnox/*` with the provider-generic connections above: it is provider-specific by nature. The asserting counterpart to the accounting feed: it pushes FINISHED vouchers rather than drafts, which is exactly what #491/#492 moved away from. **410 is the normal answer on a default deployment.** When enabled, it reports per-entry outcomes rather than failing the batch: an entry with no book-time SEK amount is unbookable and counted as skipped, and a provider error is collected into failures with its payment id — so a partial push is visible as a partial push instead of an exception.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', pattern: ISO_DATE_PREFIX }, description: 'ISO date.' },
          { name: 'to', in: 'query', schema: { type: 'string', pattern: ISO_DATE_PREFIX }, description: 'ISO date.' },
        ],
        responses: {
          '200': {
            description: 'Per-entry outcome of the push.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['pushed', 'skipped', 'failed', 'failures'],
                  properties: {
                    pushed: { type: 'integer' },
                    skipped: { type: 'integer', description: 'Entries with no book-time SEK amount — unbookable, not errors.' },
                    failed: { type: 'integer' },
                    failures: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['paymentId', 'error'],
                        properties: {
                          paymentId: { type: 'string' },
                          error: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'Malformed date, or Fortnox is not connected.' },
          '401': errorResponse,
          '410': { ...errorResponse, description: 'The default: pushing finished vouchers is retired in favour of the draft feed.' },
        },
      },
    },
    // ── Hybrid DeleGator accounts (#1446, epic #821) ────────────────────────
    // CUSTODY: Haven PREPARES and RELAYS; the owner's own key signs. Every
    // write that reaches the CHAIN is a two-step prepare→submit where the
    // signature is made on the caller's device and the re-derived calldata
    // must match what was signed, so a compromised Haven cannot substitute a
    // different operation. (Provisioning is the exception and needs no
    // signature: it derives a counterfactual address and records a row —
    // nothing executes, so there is nothing to sign.) Ownership is the
    // user_safes row, so naming any address only ever reaches an account the
    // caller already owns.
    '/accounts/hybrid': {
      post: {
        tags: ['Dashboard'],
        operationId: 'createHybridAccount',
        summary: 'Provision a counterfactual Hybrid DeleGator account.',
        description:
          "Computes the deterministic account address for an owner configuration and records the row. **No transaction happens here** — the address is derived, not deployed, and `deployed: false` says so; the first sponsored operation (the budget grant) deploys the code. Two request shapes share this route: the historical SIGNUP (owner_address and/or passkeys from the client) and the #4023 CREATE-ADDITIONAL (source_account_id + key_id), which copies the named passkey's coordinates SERVER-SIDE from the source account's stored signer set — the new account's owner is that passkey alone and it never becomes the default. Each account is derived at its own per-account deploy salt (#4023), so one passkey can own several accounts on one chain; the salt is a monotonic per-(user, signer) counter that is never reused, and a user can hold any derived address only once per chain (UNIQUE(user_id, chain_id, LOWER(account_address))). Refusals guard the derivation's own traps: the zero address is rejected because it derives the SAME account as the pure-passkey configuration while counting as a second signer, and duplicate passkey key_ids are rejected because they collapse to one on-chain key. A single-signer account is permitted (#1153) — the backup recommendation reaches the user after funding instead of walling the first minute.",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                description:
                  'Signup: at least one owner is required (owner_address, passkeys, or both). Create-additional: source_account_id + key_id are required together and owner fields must be omitted.',
                properties: {
                  chain_id: {
                    type: 'integer',
                    description:
                      'The chain the account is created on. REQUIRED for a create-additional request (no fallback); defaults to Base Sepolia for a signup request while delegation onboarding is dark-launched.',
                  },
                  name: { type: 'string', description: "Display label; defaults to 'My account'." },
                  owner_address: { ...address, description: 'EOA owner. Must not be the zero address. Signup shape only.' },
                  passkeys: {
                    type: 'array',
                    description: 'Signup shape only.',
                    items: {
                      type: 'object',
                      required: ['key_id', 'x', 'y'],
                      properties: {
                        key_id: { type: 'string' },
                        x: { type: 'string', pattern: '^0x[0-9a-fA-F]{1,64}$', description: 'P256 public-key x coordinate.' },
                        y: { type: 'string', pattern: '^0x[0-9a-fA-F]{1,64}$', description: 'P256 public-key y coordinate.' },
                      },
                    },
                  },
                  source_account_id: {
                    type: 'string',
                    format: 'uuid',
                    description:
                      '#4023 create-additional: an account the caller owns whose stored signer set the new owner passkey is copied FROM. Required together with key_id; owner_address/passkeys must be omitted.',
                  },
                  key_id: {
                    type: 'string',
                    description:
                      '#4023 create-additional: the WebAuthn credential the user authenticated the dialog with. Must be a passkey on the source account; the new account derives from it alone (no backups, no EOA).',
                  },
                  idempotency_key: {
                    type: 'string',
                    // The column is VARCHAR(128) (migration 114): a longer key
                    // is a 400 here, not a 500 inside the transaction (#4024).
                    maxLength: 128,
                    // #4895: the `merchant-service:` namespace belongs to the
                    // merchant-services route, which derives its own keys
                    // there. A client-supplied key in that namespace is
                    // refused, so a user cannot pre-create an account under
                    // the key the turn-on route will derive and have the
                    // merchant marker land on it.
                    pattern: `^(?!${MERCHANT_IDEMPOTENCY_KEY_PREFIX})`,
                    description:
                      '#4023: retried-create dedup (the send_idempotency_key pattern). A retried create returns the FIRST account it created instead of minting a second — checked first, before the source, key and cap checks (#4024), and answered with the stored account\'s chain_id. A key reused with a different chain_id or key_id is refused with 409 IDEMPOTENCY_KEY_REUSED. Keys in the reserved `merchant-service:` namespace are refused (#4895).',
                  },
                  single_signer_waiver: {
                    type: 'object',
                    description:
                      'Accepted and recorded as history, but REQUIRED FOR NOTHING (#1153) — sending it changes no outcome and omitting it changes no outcome. Kept on the request shape so existing clients keep working.',
                    properties: { acknowledged: { type: 'boolean' } },
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description:
              'Account row recorded. Counterfactual — nothing was deployed. Also answers an idempotent retry (the first account) and the winner of a concurrent create at the same derived address.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id', 'account_address', 'chain_id', 'account_type', 'deployed', 'created_at'],
                  properties: {
                    id: { type: 'string', format: 'uuid' },
                    account_address: address,
                    chain_id: { type: 'integer' },
                    account_type: { type: 'string', enum: ['delegator_hybrid'] },
                    deployed: { type: 'boolean', enum: [false], description: 'Always false here — deployment rides the first sponsored operation.' },
                    created_at: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
          '400': {
            ...errorResponse,
            description:
              'Bad owner configuration, a chain the delegation rail does not serve (error_code UNSUPPORTED_NETWORK, with `supported` — #4895), a mixed/ambiguous request shape, or an idempotency_key in the reserved `merchant-service:` namespace (error_code RESERVED_IDEMPOTENCY_KEY when the handler refuses it — #4895).',
          },
          '401': errorResponse,
          '404': {
            ...errorResponse,
            description:
              'Create-additional: the named source_account_id is not an account the caller owns. error_code SOURCE_ACCOUNT_NOT_FOUND (#4024).',
          },
          '409': {
            ...errorResponse,
            description:
              'This account is already registered for the caller. Also (#4024) a create-additional idempotency_key that already belongs to an account with a different chain_id or key_id: error_code IDEMPOTENCY_KEY_REUSED, with the existing account id.',
          },
          '422': {
            ...errorResponse,
            description:
              'Create-additional (#4024 codes): the source account has no passkey to copy (error_code SOURCE_HAS_NO_PASSKEY); the key_id is not one of its passkeys (KEY_NOT_ON_SOURCE); or the per-user per-chain soft cap is reached (ACCOUNT_CAP_REACHED, with `cap` — 10 — and the request `chain_id`). An idempotent replay is answered BEFORE any of these checks, so a retried create whose first attempt succeeded gets that account (201), never one of these refusals.',
          },
          '502': { ...errorResponse, description: 'The account address could not be derived.' },
        },
      },
    },
    '/accounts/hybrid/{address}/signers': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getHybridAccountSigners',
        summary: "Read an account's signer set (public key material only).",
        description:
          "The account-scoped twin of the agent-scoped read, and it exists for two cases the agent route cannot serve: resolving a signer at LOGIN, before any agent exists, and giving account-level recovery a data source for an account with zero agents. Owner-scoped; nothing secret — an address and P256 public-key coordinates. The exact configuration the address was derived FROM, so a client can rebuild the same signer.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'address', in: 'path', required: true, schema: address, description: 'The hybrid account address.' }, { name: 'chain_id', in: 'query', schema: { type: 'string' }, description: 'Required — the (address, chain) pair identifies the account.' }],
        responses: {
          '200': {
            description: 'The signer set.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HybridAccountSigners' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'The account signer configuration is unknown.' },
        },
      },
    },
    '/accounts/hybrid/{address}/signers/prepare': {
      post: {
        tags: ['Dashboard'],
        operationId: 'prepareHybridSignerChange',
        summary: 'Prepare a signer-set change for an EXISTING signer to sign.',
        description:
          "Enroll a backup passkey or EOA, or remove one. Haven prepares; an existing signer signs — Haven never signs a signer change. The chain's own last-signer rule is mirrored as a clear 409 rather than an opaque revert. The response branches on the signature scheme the device can satisfy.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'address', in: 'path', required: true, schema: address, description: 'The hybrid account address.' }, { name: 'chain_id', in: 'query', schema: { type: 'string' }, description: 'Required — the (address, chain) pair identifies the account.' }],
        requestBody: { required: true, content: { 'application/json': { schema: signerActionBody } } },
        responses: {
          '200': {
            description: 'Prepared change, shaped by the signature scheme. Carries no treasury_address.',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      required: ['signature_scheme', 'signing_payload', 'user_operation', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
                        signing_payload: eip712Payload,
                        user_operation: preparedUserOperation,
                        instructions: { type: 'string' },
                      },
                    },
                    {
                      type: 'object',
                      required: ['signature_scheme', 'user_op_hash', 'user_operation', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['webauthn_userop'] },
                        user_op_hash: { type: 'string' },
                        user_operation: preparedUserOperation,
                        instructions: { type: 'string' },
                      },
                    },
                  ],
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': errorResponse,
        },
      },
    },
    '/accounts/hybrid/{address}/signers/submit': {
      post: {
        tags: ['Dashboard'],
        operationId: 'submitHybridSignerChange',
        summary: 'Submit the signed signer-set change.',
        description:
          'Envelope first, account second — a malformed body is a 400 regardless of account state. Storage syncs only after the on-chain operation succeeds, and the sync is pinned to the SIGNED calldata: a user_operation that does not match the signed action is refused rather than trusted.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'address', in: 'path', required: true, schema: address, description: 'The hybrid account address.' }, { name: 'chain_id', in: 'query', schema: { type: 'string' }, description: 'Required — the (address, chain) pair identifies the account.' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature', 'user_operation'],
                properties: {
                  ...signerActionBody.properties,
                  signature: hexBytes,
                  user_operation: preparedUserOperation,
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Signer set updated on-chain and in storage.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['updated', 'tx_hash'],
                  properties: { updated: { type: 'boolean' }, tx_hash: { type: 'string' } },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '502': ownerSignedSubmitFailureResponse,
        },
      },
    },
    '/accounts/hybrid/{address}/transfers/prepare': {
      post: {
        tags: ['Dashboard'],
        operationId: 'prepareHybridTransfer',
        summary: 'MONEY PATH: prepare an owner-signed ERC-20 transfer from the account.',
        description:
          "The rail's Send. The treasury executes the transfer as a sponsored account operation **the OWNER signs** — the same prepare/submit and calldata-pinning discipline as a signer change, and the same device-decides scheme. Haven constructs and relays; it never signs, so it cannot move these funds on its own. Works on a counterfactual account: deploy and transfer ride one sponsored operation. Rate-limited on the money-path limiter.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'address', in: 'path', required: true, schema: address, description: 'The hybrid account address.' }, { name: 'chain_id', in: 'query', schema: { type: 'string' }, description: 'Required — the (address, chain) pair identifies the account.' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token_address', 'to', 'amount_atomic'],
                properties: {
                  token_address: address,
                  to: { ...address, description: 'Recipient.' },
                  amount_atomic: { type: 'string', pattern: '^[0-9]+$', description: 'Atomic units.' },
                  signature_scheme: { type: 'string', enum: ['eip712_userop', 'webauthn_userop'] },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Prepared transfer, shaped by the signature scheme.',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      required: ['signature_scheme', 'signing_payload', 'user_operation', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
                        signing_payload: eip712Payload,
                        user_operation: preparedUserOperation,
                        instructions: { type: 'string' },
                      },
                    },
                    {
                      type: 'object',
                      required: ['signature_scheme', 'user_op_hash', 'user_operation', 'instructions'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['webauthn_userop'] },
                        user_op_hash: { type: 'string' },
                        user_operation: preparedUserOperation,
                        instructions: { type: 'string' },
                      },
                    },
                  ],
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': errorResponse,
        },
      },
    },
    '/accounts/hybrid/{address}/transfers/submit': {
      post: {
        tags: ['Dashboard'],
        operationId: 'submitHybridTransfer',
        summary: 'MONEY PATH: submit the owner-signed transfer.',
        description: 'Relays the signed operation. The calldata is pinned to what was signed, so the submitted transfer is the one the owner approved — a different recipient or amount is refused, not relayed. Rate-limited on the money-path limiter.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'address', in: 'path', required: true, schema: address, description: 'The hybrid account address.' }, { name: 'chain_id', in: 'query', schema: { type: 'string' }, description: 'Required — the (address, chain) pair identifies the account.' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature', 'user_operation'],
                properties: {
                  token_address: address,
                  to: address,
                  amount_atomic: { type: 'string', pattern: '^[0-9]+$' },
                  signature: hexBytes,
                  user_operation: preparedUserOperation,
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Transfer submitted on-chain.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['submitted', 'tx_hash'],
                  properties: { submitted: { type: 'boolean' }, tx_hash: { type: 'string' } },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': {
            ...errorResponse,
            description:
              'The submit did not confirm. TWO shapes, told apart by `error_code` (#4820). ' +
              '`submission_outcome_unknown` — the operation was SENT and its answer or its receipt ' +
              'was lost, so it may have moved the funds; `error` says so and `user_op_hash` names the ' +
              'operation the bundler received (a 4337 operation hash, NOT a transaction hash). Do not ' +
              'submit the transfer again: check Activity for the transfer. ' +
              '`onchain_execution_failed` — a KNOWN failure (an explicit pre-send rejection, or an ' +
              'operation that landed and reverted, so nothing moved); `error` is "Transfer failed" and ' +
              'retrying is safe.',
          },
        },
      },
    },
    // ── Approval queue (#1446) ──────────────────────────────────────────────
    // The human circuit breaker on the legacy AllowanceModule rail: a payment
    // that exceeds the on-chain allowance is queued here instead of executing.
    //
    // TWO PROPERTIES WORTH KNOWING BEFORE READING THE SHAPES.
    // First, every state flip is guarded INSIDE the UPDATE's WHERE clause —
    // ownership, current status and expiry are all conditions of the write, so
    // an expired, foreign or already-actioned request writes nothing and the
    // race is closed by the database rather than by a check-then-write.
    // Second, approving executes NOTHING. It records consent and hands back
    // the payment details; the user's own wallet executes the Safe
    // transaction and reports the hash to /executed. Haven never signs it.
    // #2055 (epic #1440): the /approvals surface is REMOVED, not tombstoned.
    // The queue belonged to the Safe rail; #1986 closed its actionable
    // transitions, the owner decision on #2021 waived queue-history
    // readability, and the `approval_requests` table is dropped (migration
    // 070) — so the five operations that stood here (list / approve /
    // proposed / reject / executed) are deregistered and now answer 404.
    // Unlike the payment-path tombstones (which stayed as 410s because a
    // retired SPEND flow must not read as retryable), a deleted dashboard
    // queue has no such ambiguity: #1989 removed its only UI, and nothing
    // programmatic ever called it.
    // ── Session + passkeys (#1446) ──────────────────────────────────────────
    // CREDENTIAL BOUNDARY: no response here returns a password, a hash, or a
    // passkey's private material. The passkey routes echo an id, the derived
    // signer address and the chain — never the public-key coordinates they
    // were derived from, and never the stored attestation.
    '/auth/signup': {
      post: {
        tags: ['Dashboard'],
        operationId: 'signup',
        summary: 'Create an account and return a session token.',
        description:
          "The email is NORMALISED before the uniqueness check, deliberately: an exact match on the raw input would let `ADA@Example.com` register alongside a stored `ada@example.com`, giving one person two accounts and two treasuries. Password bounds are 8-128 characters. The returned user is a fixed new-account shape — no wallet, no Safe, USD, an empty safes list — because none of those exist yet. **The 409 for a taken address is a deliberate, ACCEPTED disclosure (#1654):** one unauthenticated request tells the caller whether an email has a Haven account, which is stronger than the oracle #1646 closed on login. It stands because telling a returning user \"you already have an account — sign in instead\" is real product value, and because the standard mitigation is structurally unavailable here: a 201 carries the SESSION TOKEN, so answering 201 for a taken address would either mint a token for someone else's account or return a token-less 201 that is an equally strong oracle — genuine hardening needs an email-verification channel this API does not have. Bulk probing is additionally rate limited (#1670) — 10 requests/minute per client address, in deployments where TRUST_PROXY_HOPS is set so per-IP means the CLIENT rather than one shared proxy bucket; the tier deliberately disarms itself otherwise, since a shared-bucket limit on the front door is a denial-of-service, not a protection. Throttled is not closed: one request against one address still answers definitively, which is what the acceptance above is about. If an email channel is ever added, revisit this tradeoff in the same change. Timing is not equalised on this route because the status already discloses account existence — the clock has nothing to add beyond what the 409 already says.",
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 80, description: 'Trimmed; control characters are rejected.' },
                  email: { type: 'string', maxLength: 255 },
                  password: { type: 'string', minLength: 8, maxLength: 128 },
                  via: { type: 'string', description: 'Agent hand-off marker (#2522): the dashboard sends `agent` when the signup came from an agent-initiated link. Sanitised server-side to `agent` or nothing; any other value is ignored. Declared in #3030 — the dashboard had been sending it undeclared.' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Account created; the token is valid for 7 days.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['token', 'user'],
                  properties: { token: { type: 'string' }, user: sessionUser },
                },
              },
            },
          },
          '400': errorResponse,
          '409': { ...errorResponse, description: 'An account with this email already exists. A deliberate, documented enumeration disclosure — see this operation\'s description (#1654).' },
          '429': { ...errorResponse, description: 'Rate limited (10/min per client address, #1670) — only in deployments with a trusted proxy.' },
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Dashboard'],
        operationId: 'login',
        summary: 'Exchange credentials for a session token.',
        description:
          "**An unknown email and a wrong password return the SAME 401**, deliberately: distinguishing them would turn this endpoint into an account-enumeration oracle, letting anyone discover which addresses have Haven accounts. Do not make the error message more helpful. The protection covers timing as well as the status and body (#1646): the password comparison runs on BOTH paths — against an absent-user hash when there is no account — so the answer costs materially the same either way (the remaining difference is the sub-millisecond indexed lookup, far below bcrypt cost). The token is valid for 7 days, and the response carries the user's Safes so a client needs no second call to render a session.",
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: { email: { type: 'string' }, password: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Session established.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['token', 'user'],
                  properties: { token: { type: 'string' }, user: sessionUser },
                },
              },
            },
          },
          '400': errorResponse,
          '401': { ...errorResponse, description: 'Invalid email or password — one answer for both, on purpose.' },
          '429': { ...errorResponse, description: 'Rate limited (30/min per client address, #1670) — only in deployments with a trusted proxy.' },
        },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getSession',
        summary: 'Read the authenticated session: profile plus Safes.',
        description:
          'Both reads are scoped to the JWT subject, never to a client-supplied id. Returns the FULL profile row (including created_at, unlike the login and signup user object) plus the same Safe list. A 404 here means the account was deleted while a valid token for it was still in flight.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The session.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id', 'name', 'email', 'wallet_address', 'account_address', 'currency_preference', 'created_at', 'accounts'],
                  properties: {
                    ...userProfile.properties,
                    account_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$' },
                    accounts: { type: 'array', items: sessionAccount },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The account no longer exists.' },
        },
      },
    },
    '/passkeys': {
      // #2847 (epic #1440): POST — the Safe WebAuthn signer enrolment — is
      // deleted with the Safe rail. The list read stays: AuthContext reads it
      // every session.
      get: {
        tags: ['Dashboard'],
        operationId: 'listPasskeys',
        summary: "List the caller's enrolled passkeys.",
        description: 'Wider than the create response: it also carries the bound Safe address and the enrollment time. Still no key material.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Enrolled passkeys.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['passkeys'],
                  properties: {
                    passkeys: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'credential_id', 'signer_address', 'chain_id', 'account_address', 'created_at'],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          credential_id: { type: 'string' },
                          signer_address: { type: 'string' },
                          chain_id: { type: 'integer' },
                          account_address: { type: ['string', 'null'], description: 'Null until the passkey is bound to an account.' },
                          created_at: { type: 'string', format: 'date-time' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    // ── Activity + analytics (#1446) ────────────────────────────────────────
    // Read-only. Nothing here writes, signs, or moves anything — these are the
    // owner's window onto what an agent did, including the MCP tool-call audit
    // log, which is how a tool call that never became a payment stays visible.
    '/agent-activity/{id}/activity': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAgentActivity',
        summary: "One agent's payments and tool calls, newest first.",
        description:
          "A heterogeneous list discriminated by `type`: payment or mcp_tool_call. (#2262: the third branch, `approval`, is gone — #2055 dropped `approval_requests` and this handler merges `payment_intents` and the MCP tool-call audit log, with no third source.) **Read the pagination carefully — it is approximate by construction.** `limit` is applied to EACH of the two sources separately and the results are then merged and sorted, so this route can return up to twice `limit` entries, and `offset` walks each source independently rather than the merged sequence. (The combined feed below merges the same way but then truncates to `limit`, so the two routes do NOT paginate identically.) Treat the list as a recent-activity window, not as a stable paged sequence.\n\n**One population at a time (#4229).** When `kind` is given the route serves exactly that population — `payments` or `tool_calls` — filtered by `status`, `from`/`to`, `q` and `paymentId`, paged by `limit`/`offset` over the FILTERED sequence, and measured: the response adds `total` (the filtered population's size, ignoring `limit`/`offset`) and `hasMore` (`offset` + returned < `total`). `kind=tool_calls` also adds `counts.error` — the population's error count WITHOUT the `status` filter applied, so the summary line stays stable while the status selection flips. `from` is inclusive and `to` exclusive; `q` is a substring match — for payments over the merchant resource URL, the merchant/recipient address and the owner's contact name for the recipient, for tool calls over the tool name and error code; `paymentId` narrows to that one payment (a tool call links to its payment). `status` has one vocabulary per kind — `sent | pending | failed | needs_attention` for payments (`needs_attention` is the derived state: a machine-rail payment with an open merchant-retry-rejected reconciliation event) and `ok | error | denied` for tool calls; a value from the other kind's vocabulary is a 400. Omitting `kind` serves the legacy merged window described above and IGNORES every filter, so a legacy caller's response is unchanged and a new caller against an old backend (which does not reject unknown query parameters) simply gets the unfiltered merged shape.\n\n**Refused attempts (kind=refusals, #4323).** A THIRD population: the agent's rows in `payment_refusals` — what the agent tried to pay, for how much, and why Haven or its budget stopped it, including attempts that never became a payment. The response's `activity` items are `RefusalActivityEntry` (not the payment/tool-call union above): `amount` is ATOMIC (the renderer scales it through the shared registry's decimals), `reason` is the closed five-value refusal vocabulary, and `attempts` folds the 60-second (agent, reason, resource) dedupe — one row, not two, per window. There is no `reason_label` on the wire: the plain words are the frontend's single reason-word map. The fiat is SERVE-TIME, all three currencies at once (`approx_amount_usd`/`_eur`/`_sek`; `sek_value` is not stored, so SEK exists only at request time) — null, never 0, on a price outage. `q` searches the resource URL and the merchant/recipient value; `from`/`to` bound `created_at`; `status` takes only `refused`. Two honest overlaps: a `relayer_budget` refusal is written at redeem AFTER the intent exists and the claim is released to `pending_signature`, so the same attempt can show as a pending payment AND a refusal (they cannot be linked — the refusal carries no payment id); and one attempt can book two refusal rows (pre-check plus prepare-catch) — both show, and each is true. An old backend answers `kind=refusals` with a 400 under enforced validation; a caller should show its error state rather than mix populations.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Agent id.' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 30 }, description: 'Capped at 100.' },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 9007199254740991, default: 0 } },
          {
            name: 'kind',
            in: 'query',
            schema: { type: 'string', enum: ['payments', 'tool_calls', 'refusals'] },
            description: "Serve ONE population instead of the merged window. Adds total/hasMore to the response (plus counts.error for tool_calls). kind=refusals serves the agent's refused payment attempts — the payment_refusals ledger (#4323) — with its own item schema and no counts. Omitted: the legacy merged read, filters ignored.",
          },
          {
            name: 'status',
            in: 'query',
            schema: { type: 'string', enum: ['sent', 'pending', 'failed', 'needs_attention', 'ok', 'error', 'denied', 'refused'] },
            description: "Requires kind. Payments: sent (confirmed), pending (awaiting signature or submitted), failed, needs_attention (a machine-rail payment with an open reconciliation event: the merchant rejected the paid retry, or, since #5199, the merchant took the payment and its call failed). Tool calls: ok, error, denied. Refusals: refused — the only value, the population IS the refused attempts (#4323). A value from the other kind is a 400.",
          },
          {
            name: 'from',
            in: 'query',
            schema: { type: 'string' },
            description: 'Requires kind. Inclusive ISO lower bound on created_at — a date or a full date-time. A non-ISO value is a 400.',
          },
          {
            name: 'to',
            in: 'query',
            schema: { type: 'string' },
            description: 'Requires kind. EXCLUSIVE ISO upper bound on created_at — a date or a full date-time; pass the next period\'s start so adjacent windows tile. A non-ISO value is a 400.',
          },
          {
            name: 'q',
            in: 'query',
            schema: { type: 'string' },
            description: "Requires kind. Case-insensitive substring search. Payments: the merchant resource URL, the merchant/recipient address, and the owner's contact name for the recipient. Tool calls: the tool name and the error code. Refusals: the resource URL and the merchant/recipient value (#4323 — a refusal is not yet a payment, so it has no contact-name arm).",
          },
          {
            name: 'paymentId',
            in: 'query',
            schema: { type: 'string', format: 'uuid' },
            description: 'Requires kind. Narrows to that one payment (kind=payments) or to the calls recorded against it (kind=tool_calls).',
          },
          {
            name: 'token',
            in: 'query',
            schema: { type: 'string' },
            description: 'Requires kind=payments. The ERC-20 token contract address, matched case-insensitively against payment_intents.token_address (#4226 — the agent Activity tab\'s Token facet; the population is the agent\'s own payments, which the wallet-scoped transactions feed does not serve). Any other value matches nothing.',
          },
        ],
        responses: {
          '200': {
            description: 'Merged activity, newest first — or, with `kind`, one filtered population with its total and hasMore. With kind=refusals the items are RefusalActivityEntry (#4323); every other population serves the payment/tool-call union.',
            content: {
              'application/json': {
                schema: {
                  // `anyOf`, not `oneOf`, deliberately: an EMPTY page
                  // (`activity: []`, total 0) validates against BOTH shapes —
                  // the arrays' item schemas are disjoint, but an empty array
                  // satisfies either — and a `oneOf` would reject exactly the
                  // empty result the pager must serve. The shapes stay
                  // disjoint for every non-empty body.
                  anyOf: [
                    {
                      type: 'object',
                      required: ['activity'],
                      properties: {
                        activity: { type: 'array', items: activityEntry },
                        total: {
                          type: 'integer',
                          description: 'Present when `kind` is given: the filtered population\'s size, ignoring limit/offset.',
                        },
                        hasMore: {
                          type: 'boolean',
                          description: 'Present when `kind` is given: offset + returned rows < total.',
                        },
                        counts: {
                          type: 'object',
                          required: ['error'],
                          properties: {
                            error: {
                              type: 'integer',
                              description: 'The population\'s tool calls with result_status error, counted WITHOUT the status filter — the summary line stays stable while the status selection flips.',
                            },
                          },
                          description: 'Present when kind=tool_calls.',
                        },
                      },
                    },
                    {
                      // The refusal population's own response shape (#4323) —
                      // NOT the shared `activityEntry` union, which
                      // `/agent-activity/feed` also documents and which serves
                      // no refusals.
                      type: 'object',
                      required: ['activity'],
                      properties: {
                        activity: { type: 'array', items: { $ref: '#/components/schemas/RefusalActivityEntry' } },
                        total: {
                          type: 'integer',
                          description: 'The filtered refusal population\'s size, ignoring limit/offset.',
                        },
                        hasMore: {
                          type: 'boolean',
                          description: 'offset + returned rows < total.',
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'A query parameter is off-spec (kind/status enum, limit/offset bounds), or `status` belongs to the other kind, or `from`/`to` is not ISO.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such agent for this caller.' },
        },
      },
    },
    '/agent-activity/{id}/activity/export.csv': {
      get: {
        tags: ['Dashboard'],
        operationId: 'exportAgentActivityCsv',
        summary: "One agent's Activity ledger as a CSV file (#4327).",
        description:
          "The agent page's Activity tab AS SHOWN, as a file: the agent's own `payment_intents` — failed and pending included — under the tab's filters (`status`, `token`, `from`/`to`, `q`, with the same meaning as on `GET /agent-activity/{id}/activity?kind=payments`), or, with `status=refused`, the agent's refused attempts (the `kind=refusals` population; `token` is ignored there). Newest first, unpaged. This is NOT the wallet-scoped `/transactions/export.csv`, which writes the fixed-SEK accounting book and has no payment-status filter.\n\nColumns: `date` (ISO), `status` (the tab's words: Sent, Pending, Failed, Expired, Needs attention, Refused), `reason` (the refusal reason or the needs-attention reason code; empty otherwise), `counterparty_name` (Haven's one recipient-naming order, #4882: the user's own account, contact, Haven-curated catalog merchant, receipt seller name, then a machine payment's resource host; empty when none resolves), `counterparty_address`, `amount` (human units), `token`, `approx_value` and `approx_currency` (SERVE-TIME: re-priced at today's rate in the user's display currency; empty, never 0, when the token has no usable quote), `tx_hash` (the merchant settlement when recorded, else the funding leg; empty for a refusal or an unsent payment) and `payment_id` (empty for a refusal).\n\nCapped at 10,000 rows. The read takes one row more than the cap, so an export over it is refused with a 413 that says 'more than 10,000 rows' and names the tab's filters — a refusal, never a truncated file.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Agent id.' },
          {
            name: 'status',
            in: 'query',
            schema: { type: 'string', enum: ['sent', 'pending', 'failed', 'needs_attention', 'refused'] },
            description: "The tab's Status facet. sent (confirmed), pending (awaiting signature or submitted), failed, needs_attention (a machine-rail payment with an open reconciliation event: the merchant rejected the paid retry, or, since #5199, the merchant took the payment and its call failed), or refused — which exports the refused attempts instead of the payments.",
          },
          {
            name: 'from',
            in: 'query',
            schema: { type: 'string' },
            description: 'Inclusive ISO lower bound on created_at — a date or a full date-time. A non-ISO value is a 400.',
          },
          {
            name: 'to',
            in: 'query',
            schema: { type: 'string' },
            description: 'EXCLUSIVE ISO upper bound on created_at — a date or a full date-time. A non-ISO value is a 400.',
          },
          {
            name: 'q',
            in: 'query',
            schema: { type: 'string' },
            description: "Case-insensitive substring search, as on the tab's read: for payments the merchant resource URL, the merchant/recipient address and the owner's contact name for the recipient; for refusals the resource URL and the merchant/recipient value.",
          },
          {
            name: 'token',
            in: 'query',
            schema: { type: 'string' },
            description: "The ERC-20 token contract address, matched case-insensitively (the tab's Token facet). Ignored with status=refused. Any other value matches nothing.",
          },
        ],
        responses: {
          '200': {
            description: 'The CSV file.',
            headers: {
              'Content-Disposition': {
                schema: { type: 'string' },
                description: 'attachment; filename="haven-agent-payments-YYYYMMDD.csv"',
              },
              'X-Export-Row-Count': {
                schema: { type: 'string' },
                description: 'Rows written, excluding the header.',
              },
            },
            content: { 'text/csv': { schema: { type: 'string' } } },
          },
          '400': { ...errorResponse, description: 'A query parameter is off-spec (the status enum), or `from`/`to` is not ISO.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such agent for this caller.' },
          '413': { ...errorResponse, description: 'More than 10,000 rows match. The body names the filters to narrow by.' },
        },
      },
    },
    '/agent-activity/{id}/stats': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAgentStats',
        summary: "One agent's spend totals per token, plus its pending-approval count.",
        description:
          'Totals count CONFIRMED spend only, so an in-flight payment does not inflate them. Each window (all time, today) is a separate per-token list rather than one list with both numbers, because a token can appear in one window and not another. "Today" is the CALLER\'s local day: the `tz` query parameter names the IANA zone the day is cut in, and the window counts on `confirmed_at` — a payment created before local midnight and confirmed after belongs to the day it was confirmed in (#3977).',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Agent id.' },
          {
            name: 'tz',
            in: 'query',
            schema: { type: 'string' },
            description: 'IANA time-zone name (e.g. `Europe/Stockholm`) the "today" window cuts the caller\'s local day by. Defaults to UTC; an invalid zone is refused with 400.',
          },
        ],
        responses: {
          '200': {
            description: 'Spend totals and the pending count.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['all_time', 'today', 'pending_approvals'],
                  properties: {
                    all_time: spendTotals,
                    today: spendTotals,
                    pending_approvals: { type: 'integer', description: 'Always 0 since #2055 — the approval queue died with the Safe rail; kept for wire compatibility.' },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'Invalid `tz` — not an IANA zone name.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such agent for this caller.' },
        },
      },
    },
    '/agent-activity/feed': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getActivityFeed',
        summary: 'Combined activity across every agent the caller owns.',
        description:
          "The same two entry types as the per-agent list, each additionally carrying agent_id and agent_name so the feed can attribute a row without a second lookup ('Unknown' when the agent row is gone — the activity stays visible). Unlike the per-agent route, the merged list IS truncated to `limit`. A caller with no agents gets an empty list and a zero count rather than an error. `pending_approvals` is always 0 since #2055 (the approval queue died with the Safe rail); the field survives for wire compatibility.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 30 }, description: 'Capped at 100.' },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 9007199254740991, default: 0 } },
        ],
        responses: {
          '200': {
            description: 'Merged cross-agent activity plus the actionable-approval count.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['activity', 'pending_approvals'],
                  properties: {
                    activity: { type: 'array', items: activityEntry },
                    pending_approvals: { type: 'integer', description: 'Always 0 since #2055 — the approval queue died with the Safe rail; kept for wire compatibility.' },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/analytics/funnel': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getOnboardingFunnel',
        summary: 'Onboarding step conversion and median time-to-first-payment.',
        description:
          'Counts DISTINCT users per onboarding step over a date range, with the conversion from the previous step, plus the median time from signup to first settled payment. Defaults to the last 30 days. The window is echoed back as resolved ISO timestamps so a caller can tell exactly which range produced the numbers rather than re-deriving the default.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string' }, description: 'Date; defaults to 30 days before `to`.' },
          { name: 'to', in: 'query', schema: { type: 'string' }, description: 'Date; defaults to now.' },
          {
            name: 'segment',
            in: 'query',
            schema: { type: 'string', enum: ['via', 'run_mode'] },
            description:
              "Split the same steps by one dimension (#2529), added as `segments` alongside the unsegmented `steps`. `via` is the agent hand-off marker — it reads the funnel metadata key `handoff_via`, NOT the key literally named `via`, which predates it and records which CODE PATH created the record ('connection_setup' from the connect flow). Segmenting on that one would answer 'connection_setup' for every connect-modal agent and look like a working metric. `run_mode` is how the connector was invoked ('json' | 'prose', #2528). Attribution is resolved once PER USER from the earliest event in the window carrying the key, then carried across every step: only `signed_up` and `agent_created` write these keys, so a per-event split would report zero agent-driven first payments and read as 'agents never convert'. A user with no value for the key lands in the `unattributed` group — for `run_mode` that means a connector predating #2528, which is NOT the same fact as a `prose` run; the same definition is repeated on `segments.value` so a consumer reading only one of the two fields still learns it. Omitting the parameter returns the unsegmented body unchanged; an unrecognised value is a 400 rather than a silent fall-back to unsegmented.",
          },
        ],
        responses: {
          '200': {
            description: 'Funnel counts and median TTFP.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['steps', 'medianTtfpMs', 'from', 'to'],
                  properties: {
                    steps: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['event', 'users', 'conversionFromPrev'],
                        properties: {
                          event: {
                            type: 'string',
                            enum: ['signed_up', 'safe_deployed', 'safe_imported', 'agent_created', 'allowance_granted', 'safe_funded', 'first_payment_settled'],
                            description:
                              "Retained for wire compatibility with historical windows. THREE of these steps are permanently zero for any window after their retirement and a funnel built from them will show three dead stages: 'safe_deployed' and 'safe_imported' (410 since #1984 — Safe inflow is retired) and 'allowance_granted' (#2020 — the AllowanceModule rail no longer grants). Historical rows before those dates still count.",
                          },
                          users: { type: 'integer', description: 'DISTINCT users who reached this step.' },
                          conversionFromPrev: { type: ['number', 'null'], description: 'Null when there is nothing to convert from: the first step, or any step whose predecessor counted zero users.' },
                        },
                      },
                    },
                    medianTtfpMs: { type: ['integer', 'null'], description: 'Median signup→first-settled-payment in ms. Null when nobody has completed it in the window.' },
                    from: { type: 'string', format: 'date-time', description: 'The resolved window start.' },
                    to: { type: 'string', format: 'date-time', description: 'The resolved window end.' },
                    segment: { type: 'string', enum: ['via', 'run_mode'], description: 'Echoed back only when the request asked for a split. Absent otherwise, together with `segments`.' },
                    segments: {
                      type: 'array',
                      description:
                        "Present only when `segment` was requested. One entry per distinct value of that dimension, each carrying the SAME seven steps as the unsegmented `steps`, so a group reads exactly like a funnel. Sorted alphabetically with `unattributed` last — that bucket means the user has no value for the key at all, which for `run_mode` is a connector predating #2528 and is NOT the same fact as 'prose'. Summing a step across groups equals the unsegmented count for that step.",
                      items: {
                        type: 'object',
                        required: ['value', 'steps'],
                        properties: {
                          value: { type: 'string', description: "The dimension's value for this group, or 'unattributed' when the user carries none." },
                          steps: {
                            type: 'array',
                            items: {
                              type: 'object',
                              required: ['event', 'users', 'conversionFromPrev'],
                              properties: {
                                event: { type: 'string', enum: ['signed_up', 'safe_deployed', 'safe_imported', 'agent_created', 'allowance_granted', 'safe_funded', 'first_payment_settled'] },
                                users: { type: 'integer', description: 'DISTINCT users in this group who reached this step.' },
                                conversionFromPrev: { type: ['number', 'null'], description: 'Null when the predecessor step counted zero users in THIS group — which includes the three permanently-zero retired stages, so the step after each of them is null by construction rather than by absence of data.' },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'Unparseable dates, or from is not before to.' },
          '401': errorResponse,
        },
      },
    },
    '/analytics/overview': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAnalyticsOverview',
        summary: 'One range-scoped aggregate: spend, refusals, fees, gas, budgets and balance.',
        description:
          "Everything the `/analytics` page renders in one round trip, so the page has one loading state and one payment basis (`basis.payments_counted`, the figure the Payments tile shows) (#2946, epic #2944 slice B). Sums are over `payment_intents` rows with `status = 'confirmed'` ONLY — fiat values are booked by the confirm UPDATE, so `pending_signature`/`submitted`/`failed`/`expired` rows carry NULL and never count. Spend figures are additionally NET of `delegate_sweeps` clawbacks (#3755): per (agent, token, chain) group, gross × (1 − min(1, swept_atomic/confirmed_atomic)) over sweeps that actually returned funds (`status = 'submitted'` with a `tx_hash`, anchored on `submitted_at` in the same window) — a merchant-refused funding leg whose stranded amount was swept back to the treasury does not count as spent. `payments`/`payments_counted` and `last_payment_at` stay gross: they count funding legs made, not money kept. `basis.unsettled_submitted` separately counts `submitted` rows in range so the page can say how many payments are awaiting settlement evidence. Fees are Haven's own fee (`payment_fees.fee_amount_atomic`), valued with the intent's booked fiat, `0` honestly while the flag is off. Gas is a sponsored-operation COUNT on value-bearing chains only — never a fiat figure. Budget-used is read from the chain per active delegation, never summed from intents. `tz` (default UTC) buckets `by_day` server-side, using the same zone Postgres and this validator agree on (an IANA name only — `tz` rejects UTC offsets and fixed abbreviations, which Postgres and JavaScript can interpret with opposite sign conventions); `range.from`/`to` are UTC instants regardless of `tz`. Because `range.from`/`to` are fixed UTC instants, `by_day`'s FIRST and LAST buckets can be PARTIAL under a non-UTC `tz` (they cover less than a full local day) — this is expected, not a bug, and the page should treat the edge buckets as partial. `balance_by_day` is unaffected: `user_daily_portfolio_snapshots` is a UTC-dated daily snapshot, produced once per day regardless of the caller's `tz` — except under `currency=sek`, where days snapshotted before the `total_sek` column existed (#3127, migration 090) carry no SEK figure and are OMITTED from the series rather than zeroed. The same honesty applies to the SEK SUMS under `currency=sek` (#3127, round-2 review): the totals, per-agent, top-merchant and fees figures sum `sek_value`, which is NULL for a confirmed row whose book-time SEK could not be captured or backfilled — those rows are still counted in `basis.payments_counted` but contribute nothing to any SEK sum, so a SEK total can sit below the basis it is computed over. USD and EUR are unaffected (their booking predates the capture gate). Delegation-rail accounts only.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          {
            name: 'range',
            in: 'query',
            required: true,
            schema: { type: 'string', enum: ['7d', '30d', '90d'] },
            description: 'Window length ending now.',
          },
          {
            name: 'currency',
            in: 'query',
            schema: { type: 'string', enum: ['usd', 'eur', 'sek'], default: 'usd' },
            description:
              'Display currency — a sum of already-booked values, never re-converted. SEK reads the `sek_value` column booked beside usd/eur by the same confirm UPDATE (#3127); days snapshotted before that column existed carry no SEK figure in `balance_by_day` and are omitted rather than zeroed.',
          },
          {
            name: 'tz',
            in: 'query',
            schema: { type: 'string', default: 'UTC' },
            description: 'IANA time zone used to bucket `by_day`. Defaults to UTC; an unrecognized zone is a 400.',
          },
          {
            name: 'agentId',
            in: 'query',
            schema: { type: 'string', format: 'uuid' },
            description:
              'Scope every agent-dimensioned section (totals, previous-window totals, by-day buckets, agents, merchants, refusal counts, near-budget count, fees) to ONE agent of the user. A well-formed uuid that is not the user\'s is a 404 — the whole page is about that agent, so unlike a list filter there is no meaningful empty answer (`/transactions` answers a foreign filter id 400 instead). A revoked agent keeps its history. `balance_by_day` and `gas_sponsored_ops` are NOT scoped: history is stored per user (`user_daily_portfolio_snapshots`) and gas is genuinely mixed — the response carries `balance_scope: "all_accounts"` so the client can say so. A MALFORMED id is the standard 400 envelope, before the handler.',
          },
        ],
        responses: {
          '200': {
            description: 'The full analytics-overview aggregate for the requested window.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['range', 'currency', 'basis', 'totals', 'by_day', 'agents', 'merchants', 'balance_scope', 'balance_by_day'],
                  properties: {
                    range: {
                      type: 'object',
                      required: ['from', 'to', 'days', 'previous_from', 'previous_to'],
                      properties: {
                        from: { type: 'string', format: 'date-time' },
                        to: { type: 'string', format: 'date-time' },
                        days: { type: 'integer', enum: [7, 30, 90] },
                        previous_from: { type: 'string', format: 'date-time' },
                        previous_to: { type: 'string', format: 'date-time' },
                      },
                    },
                    currency: { type: 'string', enum: ['usd', 'eur', 'sek'] },
                    basis: {
                      type: 'object',
                      required: [
                        'payments_counted', 'unsettled_submitted', 'refusals_counted', 'refusal_attempts',
                        'fee_rows', 'gas_sponsored_ops', 'snapshot_days', 'tz', 'refusals_recorded_from',
                      ],
                      properties: {
                        payments_counted: { type: 'integer', description: 'CONFIRMED payments summed into `totals.spent`.' },
                        unsettled_submitted: { type: 'integer', description: '`submitted` rows in range, not counted as spend.' },
                        refusals_counted: { type: 'integer', description: 'Distinct `payment_refusals` rows (the dedupe makes rows != attempts).' },
                        refusal_attempts: { type: 'integer' },
                        fee_rows: { type: 'integer' },
                        gas_sponsored_ops: { type: 'integer' },
                        snapshot_days: { type: 'integer' },
                        tz: { type: 'string', description: 'The zone actually used to bucket `by_day` — UTC when the request gave none.' },
                        refusals_recorded_from: {
                          type: ['string', 'null'],
                          description:
                            'The ledger floor (#3013): the earliest `payment_refusals` day (UTC `YYYY-MM-DD`) with rows, inside NO window bound — a property of the ledger, not of the requested range. `null` only when the ledger has no rows at all, so a window behind the floor reads a coverage caveat ("nothing was recorded"), not a clean zero.',
                        },
                      },
                    },
                    totals: {
                      type: 'object',
                      required: [
                        'spent', 'spent_previous', 'refused_count', 'refused_attempts', 'refused_amount',
                        'refused_previous_count', 'budget_bands', 'fees', 'gas_sponsored_ops',
                      ],
                      properties: {
                        spent: { type: 'string', description: 'Booked fiat of CONFIRMED payments, NET of `delegate_sweeps` clawbacks (#3755): per (agent, token, chain) group, gross × (1 − min(1, swept_atomic/confirmed_atomic)) over submitted sweeps in the window — clawed-back funding legs do not count as spent.' },
                        spent_previous: { type: 'string', description: 'Same net-of-sweeps basis as `spent`, over the previous window.' },
                        refused_count: { type: 'integer' },
                        refused_attempts: { type: 'integer' },
                        refused_amount: { type: 'string', description: 'Attempted amount — never "saved". A numeric string like every other money field on this response.' },
                        refused_previous_count: { type: 'integer' },
                        budget_bands: {
                          type: 'object',
                          required: ['above_75', 'above_50', 'agents_with_budget'],
                          properties: {
                            above_75: { type: 'integer', description: "Agents whose worst active delegation's used/budget ratio exceeds 75%." },
                            above_50: { type: 'integer' },
                            agents_with_budget: { type: 'integer' },
                          },
                        },
                        fees: {
                          type: 'object',
                          required: ['amount', 'previous', 'flag_on'],
                          properties: {
                            amount: { type: 'string', description: '"0" while the fee flag is off — honest, not a placeholder.' },
                            previous: { type: 'string' },
                            flag_on: { type: 'boolean' },
                          },
                        },
                        gas_sponsored_ops: { type: 'integer', description: 'A COUNT on value-bearing chains only — never a fiat figure.' },
                      },
                    },
                    by_day: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['date', 'spent_by_agent', 'refusals'],
                        properties: {
                          date: { type: 'string', description: 'YYYY-MM-DD in the `tz` zone.' },
                          spent_by_agent: { type: 'object', additionalProperties: { type: 'string' } },
                          refusals: { type: 'integer' },
                        },
                      },
                    },
                    agents: {
                      type: 'array',
                      description:
                        "The tenant's delegation-rail agents, unordered. An agent is listed when it is not revoked (even with no activity in range), when it had a confirmed payment or a refusal in range, or when it is revoked but still holds an active budget delegation (revoking flips only the agent's status). A revoked agent with none of these is omitted (#3540).",
                      items: {
                        type: 'object',
                        required: [
                          'id', 'name', 'status', 'avatar_tint', 'spent', 'share', 'payments', 'refusals', 'refusal_attempts',
                          'budgets', 'top_merchant', 'last_payment_at',
                        ],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          name: { type: 'string' },
                          status: { type: 'string' },
                          /**
                           * #4429: the agent's stored display colour, 1..6.
                           * DISPLAY ONLY — the client keys the row's monogram
                           * off it instead of hashing the name.
                           */
                          avatar_tint: { type: 'integer', minimum: 1, maximum: 6 },
                          spent: { type: 'string', description: 'Net of `delegate_sweeps` clawbacks (#3755), same basis as `totals.spent`; `payments` and `last_payment_at` stay gross.' },
                          share: { type: 'number', description: 'This agent’s share of total spend across delegation-rail agents, in [0, 1].' },
                          payments: { type: 'integer' },
                          refusals: { type: 'integer' },
                          refusal_attempts: { type: 'integer' },
                          budgets: {
                            type: 'array',
                            items: {
                              type: 'object',
                              required: ['token', 'recipient', 'used_atomic', 'budget_atomic', 'remaining_from_chain', 'period_start', 'period_end'],
                              properties: {
                                token: { type: 'string' },
                                recipient: { type: ['string', 'null'] },
                                used_atomic: { type: 'string' },
                                budget_atomic: { type: 'string' },
                                remaining_from_chain: { type: 'boolean', description: 'False when the on-chain read fell back to the configured budget.' },
                                period_start: { type: 'string', format: 'date-time' },
                                period_end: { type: 'string', format: 'date-time' },
                                chain_id: { type: 'integer', description: 'The delegation\'s chain. Optional on the wire (#4332) — hardening for #4333\'s budget caption fix.' },
                              },
                            },
                          },
                          top_merchant: {
                            type: ['object', 'null'],
                            required: ['label', 'address'],
                            properties: {
                              label: { type: ['string', 'null'], description: 'The one recipient-naming order (#4882, replacing #4332\'s host-first order): own account → contact → Haven-curated catalog merchant (across chains only when every chain names the same merchant) → receipt seller name → x402 resource host → none; null when nothing resolved — the client renders "Unknown recipient".' },
                              address: address,
                            },
                          },
                          last_payment_at: { type: ['string', 'null'], format: 'date-time' },
                        },
                      },
                    },
                    merchants: {
                      type: 'array',
                      description: 'Top 10 by spend.',
                      items: {
                        type: 'object',
                        required: ['label', 'kind', 'filter_address', 'address', 'spent', 'payments', 'agent_ids', 'first_seen', 'last_seen'],
                        properties: {
                          label: {
                            type: ['string', 'null'],
                            description:
                              'The one recipient-naming order (#4882, epic #4879; replaces #4332\'s host-first order): one of the user\'s own accounts (the oldest account wins a shared address) → the contact name → the catalog merchant\'s name (the receiving address of exactly one Haven-curated catalog merchant; a merchant group spans chains, so only when every chain names the same merchant) → the receipt\'s seller name (top-level `saljare.name`, else the flat `merchant_name`; never one that borrows a catalog merchant\'s name at another address) → the x402 resource host of the merchant\'s most recent payment IN THE WINDOW → null. Null means the client renders "Unknown recipient".',
                          },
                          kind: {
                            type: 'string',
                            enum: ['own_account', 'contact', 'catalog', 'receipt', 'x402', 'unknown'],
                            description: 'Which naming step produced `label` (#4882 adds `catalog`: a Haven-curated catalog merchant\'s name).',
                          },
                          filter_address: {
                            type: 'string',
                            description:
                              'The address /transactions\' search matches (`x402MerchantAddress ?? to`) — the "View in Transactions" link target. One merchant group (keyed on `COALESCE(merchant_address, x402_merchant_address, to_address)`) can hold DIFFERENT filter addresses; this is the most FREQUENT one in the group, ties to the most recent payment.',
                          },
                          address: address,
                          spent: { type: 'string' },
                          payments: { type: 'integer' },
                          agent_ids: { type: 'array', items: { type: 'string', format: 'uuid' } },
                          first_seen: { type: 'string', format: 'date-time' },
                          last_seen: { type: 'string', format: 'date-time' },
                        },
                      },
                    },
                    balance_scope: {
                      type: 'string',
                      enum: ['all_accounts'],
                      description:
                        'What `balance_by_day` covers. Always `all_accounts` (#4332): history is stored per USER (`user_daily_portfolio_snapshots`), so the balance series is deliberately NOT scoped by `agentId` even when the rest of the response is.',
                    },
                    balance_by_day: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['date', 'value'],
                        properties: {
                          date: { type: 'string' },
                          value: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'range/currency outside the enum, or tz is not a recognized IANA zone. A malformed `agentId` (not a uuid) is this envelope too, answered before the handler.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'A well-formed `agentId` that is not an agent of the authenticated user — never another user\'s data.' },
        },
      },
    },
    // ── Routes previously excluded one by one (#1446, final slice) ──────────
    // These ten sat in KNOWN_UNDOCUMENTED_ROUTES rather than in a deferred
    // module. Two of their reasons no longer hold: GET /chains' own entry said
    // it SHOULD be in the spec and that documenting it belonged to this
    // backfill, and POST /x402/{id}/settle was excluded pending a sweep (#834)
    // that closed without doing it. The other eight were held back until "the
    // dashboard surface is folded into a separate dashboard spec" — a premise
    // this epic overtook, since the spec now carries the dashboard surface.
    '/chains': {
      get: {
        tags: ['Health'],
        operationId: 'getChains',
        summary: 'PUBLIC: which chains this deployment serves.',
        description:
          'Two different lists, and the difference matters: `supported` is every chain Haven runs on (Base and Base Sepolia; Gnosis is history-only and not listed), while `deployable` is the subset this environment will actually provision accounts on (#679). Onboarding pickers must offer `deployable`, not `supported`, or they will offer a chain the deployment refuses. No authentication — it is configuration, not data.',
        security: [],
        responses: {
          '200': {
            description: 'The chain registry for this deployment.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['deployable', 'supported'],
                  properties: {
                    deployable: { type: 'array', items: { type: 'integer' }, description: 'Chains this environment will provision on.' },
                    supported: { type: 'array', items: { type: 'integer' }, description: 'Chains Haven runs on (Base and Base Sepolia). History-only chains such as Gnosis are not listed.' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/x402/{id}/settle': {
      post: {
        tags: ['x402'],
        operationId: 'settleX402Payment',
        summary: 'MONEY PATH: settle a delegation-rail x402 payment with the delegate signature.',
        description:
          "The delegation rail's settlement step, and the reason the rail has no funding leg: the agent signs the settlement child delegation, Haven assembles the merchant X-PAYMENT header, and the merchant redeems the chain directly from the budget delegation — **money moves account→merchant, never through a delegate hot balance**. Retry the merchant with the returned `payment_header`; it is a signed, single-use, amount-and-merchant-bound authorization, not a key. Refusals are specific on purpose: a payment on the wrong rail is a 409 rather than a confusing 400; a stored 402 challenge that advertises no unique matching erc7710 option is also a 409 telling you to re-authorize, because that refusal is deterministic and retrying it can never succeed; and a lost settlement context is a 502 telling you to re-authorize rather than a silent failure. Agent-authenticated and rate-limited on the money-path limiter.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Payment intent id from authorize.' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature'],
                properties: { signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: 'The delegate EIP-712 signature over the settlement child.' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Settled; retry the merchant with payment_header.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payment_id', 'status', 'payment_header'],
                  properties: {
                    payment_id: { type: 'string' },
                    status: { type: 'string', enum: ['submitted'] },
                    payment_header: { type: 'string', description: 'The merchant X-PAYMENT header. Single-use and bound to this amount and merchant.' },
                    resource_url: { type: ['string', 'null'] },
                    passport: {
                      description: 'The paying agent\'s passport reference, or null when it has no anchored passport (#976).',
                      anyOf: [{ $ref: '#/components/schemas/AgentPassportReference' }, { type: 'null' }],
                    },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'A delegate signature is required.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'Payment not found.' },
          '409': { ...errorResponse, description: 'Not a delegation-rail settlement, not awaiting a signature, or the stored 402 challenge advertises no unique erc7710 option matching this authorization — re-authorize. Exception (#3423): an erc7710 payment that already settled answers code "payment_already_settled" with payment_id and tx_hash; nothing is signed, written or charged again.' },
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': { ...errorResponse, description: 'Settlement state was lost — re-authorize.' },
        },
      },
    },
    '/agents/{id}/pause': {
      post: {
        tags: ['Agents'],
        operationId: 'pauseAgent',
        summary: 'Pause an agent — reversible, unlike revoke.',
        description: "Pausing stops Haven serving the agent while leaving its on-chain authority intact; revoking is the terminal action. A paused agent's standing reports as suspended rather than revoked.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': { description: 'Paused.', content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' } } } },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such agent for this caller, or it cannot be paused from its current state.' },
        },
      },
    },
    '/agents/{id}/resume': {
      post: {
        tags: ['Agents'],
        operationId: 'resumeAgent',
        summary: 'Resume a paused agent.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': { description: 'Resumed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' } } } },
          '400': errorResponse,
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such agent for this caller, or it cannot be resumed from its current state.' },
        },
      },
    },
    '/agents/{id}/rotate-key': {
      post: {
        tags: ['Agents'],
        operationId: 'rotateAgentKey',
        summary: 'Issue a new API key for an active agent.',
        description:
          "**The plaintext key is returned ONCE, here, and is never retrievable again** — Haven stores only its hash. Rotation invalidates the previous key immediately, so a running agent must be given the new one before its next call. Only an ACTIVE agent can rotate: a revoked agent stays revoked (409), because handing out a fresh credential for it would undo the revocation.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        responses: {
          '200': {
            description: 'The new key. Store it now.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['api_key', 'api_key_prefix'],
                  properties: {
                    api_key: { type: 'string', description: 'Plaintext, shown once.' },
                    api_key_prefix: { type: 'string', description: 'The prefix Haven keeps for display.' },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'The agent is not active.' },
        },
      },
    },
    '/agents/{id}/allowances': {
      post: {
        tags: ['Agents'],
        operationId: 'setAgentAllowance',
        summary: 'RETIRED (410): per-token allowances died with the Safe rail.',
        description:
          'Retired with the Safe rail (#1440/#2020). Always answers 410 and writes nothing — spend authority on the delegation rail is a signed budget delegation (`POST /agents/{id}/delegations/prepare` → activate), never a per-token allowance row. The typed operation stays as a tombstone so older clients get a stable, explicit answer rather than a 404.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: true,
                description: 'Ignored — the endpoint refuses before reading the body.',
              },
            },
          },
        },
        responses: {
          '410': { ...errorResponse, description: 'Always. The Safe rail is retired; grant a budget delegation instead.' },
          '401': errorResponse,
        },
      },
    },
    '/agents/{id}/allowances/{tokenAddress}': {
      delete: {
        tags: ['Agents'],
        operationId: 'deleteAgentAllowance',
        summary: 'RETIRED (410): per-token allowances died with the Safe rail.',
        description:
          'Retired with the Safe rail (#1440/#2020). Always answers 410 and deletes nothing (a malformed token address still gets its 400). Revoke or change the agent’s budget delegation instead.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/AgentId' }, { name: 'tokenAddress', in: 'path', required: true, schema: address }],
        responses: {
          '410': { ...errorResponse, description: 'Always, for a well-formed token address.' },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/transactions/payment-intents/{paymentId}/evidence': {
      get: {
        tags: ['Transactions'],
        operationId: 'getPaymentEvidence',
        summary: 'Read the stored evidence for one payment or approval.',
        description:
          "The audit view behind a transaction row. `payment_id` is resolved for the caller — it carries whichever of the two source ids exists, so a client does not branch on payment-versus-approval to find its own identifier.",
        security: [{ DashboardJwt: [] }],
        parameters: [{ name: 'paymentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'The evidence record.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['evidence'],
                  properties: {
                    evidence: {
                      type: 'object',
                      additionalProperties: true,
                      required: ['payment_id'],
                      properties: {
                        payment_id: { type: ['string', 'null'], description: 'Resolved from the payment intent id, else the approval request id.' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'Malformed paymentId.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No evidence for this payment.' },
        },
      },
    },
    '/agent-connection-setups': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'createAgentConnectionSetup',
        summary: 'Create a pending Connect Agent 2 setup.',
        description:
          'Creates setup metadata and a short-lived setup token before any agent signing address exists. Haven stores only a setup-token hash and never receives an agent private key.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateAgentConnectionSetupRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Pending setup created. The setup_token is returned once and should be passed to the local connector.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateAgentConnectionSetupResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/agent-connection-setups/resolve': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'resolveAgentConnectionSetup',
        summary: 'Resolve setup details for the local connector.',
        description:
          'Uses the setup token from the request body to return public setup context and an exact challenge message. The response contains no API key or private key material.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ResolveAgentConnectionSetupRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Public setup details and proof-of-possession challenge.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ResolveAgentConnectionSetupResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
          '410': errorResponse,
        },
      },
    },
    '/agent-connection-setups/register': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'registerAgentConnectionSetup',
        summary: 'Register a locally generated public signing address.',
        description:
          'The local connector signs the Haven challenge with its locally generated key and sends only the public signing address, proof, and locally generated API-key hash. Haven creates a non-active pending agent and never receives the private key or plaintext API key.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/RegisterAgentConnectionSetupRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Public signing address registered. Payment tools remain unavailable until wallet approval activates the agent.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RegisterAgentConnectionSetupResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
          '410': errorResponse,
        },
      },
    },
    '/agent-connection-setups/pending': {
      get: {
        tags: ['Connect Agent 2'],
        operationId: 'listPendingAgentConnectionSetups',
        summary: "List the signed-in user's setups still awaiting a connector.",
        description:
          'Returns the setups that are still `awaiting_connection` and unexpired, newest first, so the dashboard can offer a way back into a connect dialog that was closed before the agent registered (#4710). Tenant-scoped to the authenticated user. The projection carries no setup token, token hash, challenge or prompt — the prompt exists only in the create response. Setups created by the CLI (`source: "cli"`) are excluded: a CLI run has no dialog to have closed.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The user’s unexpired setups still awaiting a connector.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PendingAgentConnectionSetupsResponse' },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/agent-connection-setups/{setupId}': {
      get: {
        tags: ['Connect Agent 2'],
        operationId: 'getAgentConnectionSetup',
        summary: 'Read pending setup status for the signed-in user.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/SetupId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Recoverable setup status for the Haven UI.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentConnectionSetupStatus' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agent-connection-setups/{setupId}/install-status': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'updateAgentConnectionInstallStatus',
        summary: 'Report local connector install readiness.',
        description:
          'Updates best-effort local install/probe metadata only. A setup token may be used only before registration and before expiry; after registration the connector uses the pending agent API key. This endpoint cannot change signing address, wallet, allowances, approval status, or payment authority.',
        security: [{ AgentApiKey: [] }, { SetupToken: [] }],
        parameters: [{ $ref: '#/components/parameters/SetupId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateConnectorInstallStatusRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Install status updated.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateConnectorInstallStatusResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agent-connection-setups/{setupId}/retired-agents': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'recordRetiredAgents',
        summary: 'Report agents this connector retired on replacement (#3772).',
        description:
          'Called by `@haven_ai/connect --replace` after it retires old agent directories on a machine: the NEW agent, authenticated with its own API key, names the retired agent ids. Each id that belongs to the same user is stamped superseded-by-this-agent, and that agent\'s later identity and allowances reads carry `superseded_by`. WARNING ONLY: nothing is granted, revoked or paused, and no payment path consults it. Agent API key only — a setup token is not accepted — and accepted only within 30 minutes of the setup\'s registration (409 after). Ids owned by another user, the caller itself, or unknown are silently omitted from `recorded_agent_ids`; a later replace overwrites an earlier stamp.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/SetupId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/RecordRetiredAgentsRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Retired agents recorded.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RecordRetiredAgentsResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/agent-connection-setups/{setupId}/connector-status': {
      get: {
        tags: ['Connect Agent 2'],
        operationId: 'getAgentConnectionConnectorStatus',
        summary: 'Narrow post-register status read for the local connector.',
        description:
          'Lets the connector wait for the user\'s budget approval after registering (#1377). Authenticated with the pending agent API key — deliberately usable while the key is still setup_pending-scoped. Read-only and narrow by design: it reveals only the setup status plus, once active, the approved budget summary; it grants no payment authority and returns 404 for setups not owned by the presented key.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/SetupId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Current setup status for the polling connector.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentConnectionConnectorStatus' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/agent-connection-setups/{setupId}/budget-approval': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'recordAgentConnectionBudgetApproval',
        summary: 'Complete a delegation-rail Connect Agent 2 setup.',
        description:
          'Activates the pending agent only after Haven confirms that every budget this setup promised exists as an active, owner-signed budget on the agent — the caller asserts nothing, so the request body is empty and the call is safe to retry. Rejected with 409 on a retired Safe / AllowanceModule account, which has no approval path in Haven since #2259 deleted the wallet-approval route.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/SetupId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'The budget was confirmed and the setup status was returned.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentConnectionSetupStatus' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '410': errorResponse,
        },
      },
    },
    '/agent-connection-setups/{setupId}/cancel': {
      post: {
        tags: ['Connect Agent 2'],
        operationId: 'cancelAgentConnectionSetup',
        summary: 'Cancel a pending Connect Agent 2 setup.',
        description:
          'Cancels setup state and revokes the pending agent API key when no on-chain authority has been activated. An approved agent is stopped by ending its budgets instead (POST /agents/{id}/delegations/revoke-all, owner-signed; in the dashboard, Stop budget or Remove agent…); pausing only blocks payments through Haven.',
        security: [{ DashboardJwt: [] }],
        parameters: [{ $ref: '#/components/parameters/SetupId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Setup cancelled.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SuccessResponse' },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    // ── Task budgets (#3329), agent-facing lifecycle ────────────────────────
    // A short-lived, self-delegated CHILD of the agent's own budget
    // delegation, scoped to one task. Haven never signs: build/open return
    // typed data for the agent to sign, close returns a userOp typed data
    // for a live child's revocation.
    '/task-budgets': {
      post: {
        tags: ['TaskBudgets'],
        operationId: 'openTaskBudget',
        summary: 'Open a task budget, step 1: build the budget to sign (nothing signed yet).',
        description:
          "Carves an unsigned, self-delegated child from the agent's active budget delegation for (token, recipient|open) — chain [taskChild, budget], delegate = the agent's own delegate account, never ANY_BENEFICIARY. Stored pending; the agent signs sign_data.typed_data and POSTs it to /task-budgets/{id}/submit to open it. Pre-sign refusal (409 task_budget_exceeds_remaining) when max_amount_atomic plus this agent's other OPEN task budgets under the same parent would exceed the parent's on-chain remaining budget — a convenience, never the real control: the enforcers still rule at redemption.",
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['max_amount_atomic', 'ttl_seconds'],
                properties: {
                  token_address: { ...address, description: 'Defaults to the chain\'s USDC.' },
                  max_amount_atomic: { type: 'string', pattern: '^[0-9]+$', description: 'Positive atomic amount; must fit uint96.' },
                  ttl_seconds: { type: 'integer', minimum: 60, maximum: 86400, description: 'This task budget\'s lifetime, 60 s to 24 h.' },
                  recipient_address: { ...address, description: 'Optional recipient pin.' },
                  label: { type: 'string', maxLength: 120 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Pending task budget stored; the agent signs sign_data.typed_data next.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budget', 'sign_data', 'next_action', 'instructions'],
                  properties: {
                    task_budget: { $ref: '#/components/schemas/TaskBudget' },
                    sign_data: {
                      type: 'object',
                      required: ['signature_scheme', 'typed_data'],
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_delegation'] },
                        typed_data: { type: 'object', additionalProperties: true, description: "EIP-712 typed data (primaryType 'Delegation') the agent signs verbatim." },
                      },
                    },
                    next_action: { type: 'string', enum: ['sign_then_submit'] },
                    instructions: { type: 'string' },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': { ...errorResponse, description: 'no_delegation_for_target — no active budget delegation authorizes this token/recipient.' },
          '409': {
            ...errorResponse,
            description: 'not_delegation_rail, or task_budget_exceeds_remaining (carries remaining_atomic, reserved_atomic, requested_atomic).',
          },
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': errorResponse,
        },
      },
      get: {
        tags: ['TaskBudgets'],
        operationId: 'listTaskBudgets',
        summary: 'List task budgets for the authenticated agent.',
        description:
          "Default status=open: OPEN and not expired. status=live (#3518): every row the agent can still act on — pending, open and closing rows while not expired (#3773); closed and expired rows are omitted, so the read (and its per-row chain reads) is bounded by live work rather than history. status=all: every row regardless of status or expiry. #3501: open rows carry spent_atomic and remaining_atomic, read live from the enforcer's spentMap for the child's delegation hash (the same authority the chain applies at redemption), so the agent can tell BEFORE paying whether its next payment will be refused. A failed on-chain read reports spent/remaining as null with remaining_is_from_chain: false — never the full cap as remaining.",
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['open', 'live', 'all'] },
          },
        ],
        responses: {
          '200': {
            description: 'Task budgets.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budgets'],
                  properties: {
                    task_budgets: { type: 'array', items: { $ref: '#/components/schemas/TaskBudget' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/task-budgets/{id}': {
      get: {
        tags: ['TaskBudgets'],
        operationId: 'getTaskBudget',
        summary: 'Fetch one task budget.',
        description:
          "#3501: an OPEN task budget carries spent_atomic and remaining_atomic, read live from the enforcer's spentMap for the child's delegation hash (the same authority the chain applies at redemption), so the agent can tell BEFORE paying whether its next payment will be refused. A failed on-chain read reports spent/remaining as null with remaining_is_from_chain: false — never the full cap as remaining.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'The task budget.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budget'],
                  properties: { task_budget: { $ref: '#/components/schemas/TaskBudget' } },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/task-budgets/{id}/sign-context': {
      get: {
        tags: ['TaskBudgets'],
        operationId: 'getTaskBudgetSignContext',
        summary: 'Re-servable, byte-free signing handoff for a pending or closing task budget.',
        description:
          "purpose='open' (status pending): typed_data is the EIP-712 Delegation payload for the task child. purpose='close' (status closing): typed_data is the userOp typed data for the disableDelegation call, plus user_operation and user_op_hash. Any other status answers 409 sign_context_unavailable.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'The sign context for whichever signature is currently pending.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budget_id', 'purpose', 'task_sign_context_version', 'typed_data', 'expected'],
                  properties: {
                    task_budget_id: uuid,
                    purpose: { type: 'string', enum: ['open', 'close'] },
                    task_sign_context_version: { type: 'integer', enum: [1] },
                    typed_data: { type: 'object', additionalProperties: true },
                    user_operation: { type: 'object', additionalProperties: true, description: 'purpose=close only.' },
                    user_op_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: 'purpose=close only.' },
                    expected: { type: 'object', additionalProperties: true },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'sign_context_unavailable — the task budget is open, closed, or has no signature currently pending.' },
        },
      },
    },
    '/task-budgets/{id}/submit': {
      post: {
        tags: ['TaskBudgets'],
        operationId: 'submitTaskBudget',
        summary: 'Submit the agent signature — opens a pending child, or relays the signed close operation.',
        description:
          "status=pending: verifies signature recovers the agent's delegate key over the stored child typed data, then flips to open. status=closing: relays the stored close operation with the signature and flips to closed; if the operation could not be sent (the account moved on since it was prepared) the answer is 409 close_needs_reprepare — call close again and re-sign; if it was sent but its outcome is unconfirmed, the answer is 200 status='closed' when the chain shows the child disabled, else 502 close_outcome_unconfirmed — call close again later: it reports closed once the disable has finalised, or returns new sign_data if the earlier operation did not land (sign and submit that one). Any other status is 409.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature'],
                properties: { signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Opened (from pending) or closed (from closing).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budget', 'status'],
                  properties: {
                    task_budget: { $ref: '#/components/schemas/TaskBudget' },
                    status: { type: 'string', enum: ['open', 'closed'] },
                    close_tx_hash: { type: 'string', description: 'Present when status=closed.' },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'signature_mismatch, or a malformed signature.' },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': { ...errorResponse, description: "The close was sent but its outcome is unconfirmed and the chain does not yet show the child disabled (error_code close_outcome_unconfirmed): call close again later — it reports closed once the disable has finalised, or returns new sign_data if the earlier operation did not land." },
        },
      },
    },
    '/task-budgets/{id}/close': {
      post: {
        tags: ['TaskBudgets'],
        operationId: 'closeTaskBudget',
        summary: 'Close a task budget — trivially if never signed or already expired, otherwise prepares the revocation.',
        description:
          "status=pending, or status=open/closing past its expiry: closes immediately, nothing signed, nothing on-chain (200, status='closed'). status=open and live: prepares disableDelegation(child) from the agent's own delegate account and returns sign_data for the agent to sign, then submit via POST /task-budgets/{id}/submit. status=closing: first checks the chain; if the child is already disabled, answers 200 status='closed' with nothing to sign; otherwise re-prepares a fresh close operation and replaces the stored one, so calling close again is always safe. status=closed: 409.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'Closed trivially, or a close signature is now pending.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['task_budget'],
                  properties: {
                    task_budget: { $ref: '#/components/schemas/TaskBudget' },
                    status: { type: 'string', enum: ['closed'], description: 'Present on a trivial close.' },
                    sign_data: {
                      type: 'object',
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
                        typed_data: { type: 'object', additionalProperties: true },
                        user_op_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]+$' },
                      },
                      description: 'Present when a live child needs a revocation signature.',
                    },
                    next_action: { type: 'string', enum: ['sign_then_submit'] },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'Already closed.' },
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': errorResponse,
        },
      },
    },
    '/sub-budgets': {
      get: {
        tags: ['SubBudgets'],
        operationId: 'listSubBudgets',
        summary: 'List sub-budgets this agent holds (it is the sub-agent), or owes a signature on (it is the delegating agent).',
        description:
          "Default status=open: OPEN, not expired grants where this agent is the HOLDER (sub-agent B). status=all: every row regardless of status or expiry. status=awaiting_signature (#3506): the DELEGATING side — the rows this agent must still sign, i.e. its own parent-child row and every grant it issued, while pending (an open signature is owed; a pending row past its expiry is omitted) or closing (a close signature is owed), parent-child row first. Each row's id is the sub_budget_id to pass to haven_sign, then haven_submit. The agent's own parent-child narrowings are otherwise read through the delegating side (sign-context/close below) — the default list is what a sub-agent spends through.",
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['open', 'all', 'awaiting_signature'] },
          },
        ],
        responses: {
          '200': {
            description: 'Sub-budgets held by this agent, or owed a signature by it.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budgets'],
                  properties: {
                    sub_budgets: { type: 'array', items: { $ref: '#/components/schemas/SubBudget' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
    },
    '/sub-budgets/{id}': {
      get: {
        tags: ['SubBudgets'],
        operationId: 'getSubBudget',
        summary: 'Fetch one sub-budget this agent holds.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'The sub-budget.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget'],
                  properties: { sub_budget: { $ref: '#/components/schemas/SubBudget' } },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/sub-budgets/{id}/sign-context': {
      get: {
        tags: ['SubBudgets'],
        operationId: 'getSubBudgetSignContext',
        summary: 'Re-servable, byte-free signing handoff for a pending or closing sub-budget row.',
        description:
          "DELEGATOR-scoped: both children of a tree (the parent-child narrowing AND the grant to the sub-agent) are signed by the DELEGATING agent's delegate key, so only the delegating agent authenticates here. purpose='open' (status pending): typed_data is the EIP-712 Delegation payload for that row's child. purpose='close' (status closing): typed_data is the userOp typed data for the disableDelegation call, plus user_operation and user_op_hash. Any other status answers 409 sign_context_unavailable.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'The sign context for whichever signature is currently pending.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget_id', 'purpose', 'sub_budget_sign_context_version', 'typed_data', 'expected'],
                  properties: {
                    sub_budget_id: uuid,
                    purpose: { type: 'string', enum: ['open', 'close'] },
                    sub_budget_sign_context_version: { type: 'integer', enum: [1] },
                    typed_data: { type: 'object', additionalProperties: true },
                    user_operation: { type: 'object', additionalProperties: true, description: 'purpose=close only.' },
                    user_op_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: 'purpose=close only.' },
                    expected: { type: 'object', additionalProperties: true },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'sign_context_unavailable — the sub-budget has no signature currently pending.' },
        },
      },
    },
    '/sub-budgets/{id}/submit': {
      post: {
        tags: ['SubBudgets'],
        operationId: 'submitSubBudget',
        summary: 'Submit the delegating agent signature — opens a pending child, or relays the signed close operation.',
        description:
          "status=pending: verifies the signature recovers the DELEGATING agent's delegate key over the stored child typed data, then flips to open. status=closing: relays the stored close operation with the signature and flips to closed. Any other status is 409. A pending grant whose receiving agent was revoked, archived or is pending_approval (retired after issuance, #3553) is refused 409 sub_agent_retired and stays pending; close submits are never gated.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature'],
                properties: { signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Opened (from pending) or closed (from closing).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget', 'status'],
                  properties: {
                    sub_budget: { $ref: '#/components/schemas/SubBudget' },
                    status: { type: 'string', enum: ['open', 'closed'] },
                    close_tx_hash: { type: 'string', description: 'Present when status=closed.' },
                  },
                },
              },
            },
          },
          '400': { ...errorResponse, description: 'signature_mismatch, or a malformed signature.' },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': errorResponse,
        },
      },
    },
    '/sub-budgets/{id}/close': {
      post: {
        tags: ['SubBudgets'],
        operationId: 'closeSubBudget',
        summary: 'Close a sub-budget row — trivially if never signed or open and already expired, otherwise prepares the revocation.',
        description:
          "DELEGATOR-scoped (the delegating agent closes either row of its tree). status=pending, or status=open past its expiry: closes immediately, nothing signed, nothing on-chain (200, status='closed'). status=open and live: prepares disableDelegation(child) from the delegating agent's own delegate account and returns sign_data to sign, then submit via POST /sub-budgets/{id}/submit. status=closing (expired or not — its disable signature is still owed, #3923): first checks the chain; if the child is already disabled, answers 200 status='closed'; otherwise re-prepares a fresh close operation (idempotent in EFFECT, never in bytes). Closing the parent-child row strands every grant under it; closing a grant row leaves the delegating agent intact. status=closed: 409.",
        security: [{ AgentApiKey: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: uuid }],
        responses: {
          '200': {
            description: 'Closed trivially, or a close signature is now pending.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['sub_budget'],
                  properties: {
                    sub_budget: { $ref: '#/components/schemas/SubBudget' },
                    status: { type: 'string', enum: ['closed'], description: 'Present on a trivial close.' },
                    sign_data: {
                      type: 'object',
                      properties: {
                        signature_scheme: { type: 'string', enum: ['eip712_userop'] },
                        typed_data: { type: 'object', additionalProperties: true },
                        user_op_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]+$' },
                      },
                      description: 'Present when a live child needs a revocation signature.',
                    },
                    next_action: { type: 'string', enum: ['sign_then_submit'] },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': { ...errorResponse, description: 'Already closed.' },
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '502': errorResponse,
        },
      },
    },
    '/payments': {
      get: {
        tags: ['Payments'],
        operationId: 'listAgentPayments',
        summary: 'List recent payment intents for the authenticated agent.',
        security: [{ AgentApiKey: [] }],
        responses: {
          '200': {
            description: 'Recent payment intents.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payments'],
                  properties: {
                    payments: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/PaymentListItem' },
                    },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
        },
      },
      post: {
        tags: ['Payments'],
        operationId: 'createPaymentIntent',
        summary: 'Create a direct Haven payment intent.',
        description:
          'Creates a signable payment intent on the delegation rail. The agent must sign the ' +
          'returned sign_data with its delegate key before Haven can relay execution; the budget ' +
          'delegation\'s caveat enforcers authorize it on-chain at redemption. ' +
          '#2105: there is no over-budget approval branch — the approval queue died with the Safe ' +
          'rail (#2055). Both retired rails are refused with 410 before anything is written. ' +
          '#3503: a payment the budget delegation\'s live remaining PERIOD budget cannot cover is ' +
          'refused with 403 error_code "delegation_budget_exceeded" (phase "insufficient_funds", ' +
          'next_action "fund_account_or_raise_allowance", remaining/remaining_atomic, ' +
          'shortfall/shortfall_atomic, amount/amount_atomic) before any UserOp is built — the same ' +
          'error_code and budget fields the x402 legs refuse with. It reads the delegation the payment redeems (a task ' +
          'budget\'s parent, else the (token, recipient) grant); for a sub-budget, every link of ' +
          'its three-link chain, the smallest remaining deciding. It is a fail-fast ' +
          'convenience, not the gate: an unreadable read fails OPEN and the ERC20PeriodTransferEnforcer ' +
          'still reverts on-chain; a period revert that a fresh read confirms gets the same 403. ' +
          '#3500: with task_budget_id, a payment the task budget\'s own cap cannot cover is refused ' +
          'with 403 error_code "task_budget_exceeded" (task_budget_id, remaining_atomic, max_atomic, ' +
          'amount_atomic) before anything is built, read from the task child\'s ' +
          'ERC20TransferAmountEnforcer; the enforcer still reverts on-chain when that read is unavailable.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreatePaymentRequest' },
            },
          },
        },
        // #2105: the 202 → PendingApproval branch documented here was removed
        // from `routes/payments.ts` with the approval_requests replay fallback
        // (#2055, the comment at its old site). The 409 below is the reachable
        // replay outcome that was never documented.
        parameters: [{ $ref: '#/components/parameters/HavenClient' }],
        responses: {
          '426': clientOutdatedResponse,
          '201': {
            description: 'Payment intent requires the agent signature.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SignablePaymentIntent' },
              },
            },
          },
          '200': {
            description:
              'Idempotent replay of a request whose intent has already progressed to a terminal, ' +
              'reportable state. Body is an `AgentPaymentStatus` plus `idempotent_replay: true`. ' +
              'Deliberately NOT a strict $ref: `AgentPaymentStatus` is ' +
              '`additionalProperties: false`, so the replay marker is not a member of it — the ' +
              'permissive shape is the accurate one here, and narrowing it would be a claim the ' +
              'route does not honour.',
            content: {
              'application/json': {
                schema: { type: 'object', additionalProperties: true },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': {
            ...errorResponse,
            description:
              'EITHER the agent-auth refusal (`agent_pending_approval` / `agent_paused`, #1130) OR ' +
              'spend authority the agent does not have: no active budget delegation for this token ' +
              'and recipient, or (#3503) error_code "delegation_budget_exceeded" — the period budget ' +
              'cannot cover the amount — or (#3500) error_code "task_budget_exceeded" — the task ' +
              'budget\'s cap cannot. Both budget refusals are decided before any UserOp is built.',
          },
          '409': {
            ...errorResponse,
            description:
              'Idempotency conflict: the key already belongs to a payment with a different token, ' +
              'recipient, amount or task budget (#3392), or it replays an intent that is mid-flight ' +
              '(pending_signature / submitted). Only `payment_intents` carry the key — the ' +
              'approval-queue replay fallback is gone with the table (#2055).',
          },
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
          '410': {
            ...errorResponse,
            description:
              'EITHER a retired rail — the Safe / AllowanceModule rail (#1986) or the session ' +
              'rail (#834), refused before anything is written and before any chain read, with a ' +
              'message naming POST /accounts/hybrid — OR an idempotent replay of a request whose ' +
              'intent has since expired. The two are distinguished by `idempotent_replay` on the ' +
              'body; only the first is a rail refusal.',
          },
          '502': {
            ...errorResponse,
            content: {
              'application/json': {
                schema: {
                  ...errorResponse.content['application/json'].schema,
                  properties: prepareFailureSchemaProperties,
                },
              },
            },
            description:
              `EITHER ${PREPARE_FAILURE_DESCRIPTION} OR an idempotent replay of a request whose payment ` +
              'has failed (no `error_code`).',
          },
          '503': railUnavailableResponse,
        },
      },
    },
    '/payments/{id}': {
      get: {
        tags: ['Payments'],
        operationId: 'getPaymentIntent',
        summary: 'Fetch direct payment intent status.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/PaymentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Payment intent status.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PaymentIntentStatus' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
        },
      },
    },
    '/payments/{id}/sign-context': {
      get: {
        tags: ['Payments'],
        operationId: 'getDirectPaymentSignContext',
        summary: 'Fetch the exact signing payload for a pending DIRECT delegation-rail payment.',
        description:
          'Read-only byte-free signing handoff (#3271, the direct sibling of GET /x402/{id}/' +
          'sign-context from #1263): re-serves the stored delegation-rail sign_data.typed_data for ' +
          'a plain POST /payments intent, rebuilt from the stored UserOperation exactly as the ' +
          'idempotent replay of the create rebuilds it, so a LOCAL SIGNER can fetch exact bytes by payment_id instead of an ' +
          'agent re-emitting a multi-KB EIP-712 payload. Constructs and signs nothing new. An ' +
          'x402/MPP intent id is refused here (fetch GET /x402/{id}/sign-context instead), and a ' +
          'direct intent id is refused there — each surface serves only its own rail\'s shape.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/PaymentId' }, { $ref: '#/components/parameters/HavenClient' }],
        responses: {
          '426': clientOutdatedResponse,
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'The rebuilt direct sign_data — identical to what the idempotent replay serves.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DirectSignContext' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
          '409': errorResponse,
          '410': {
            ...errorResponse,
            description:
              'The intent is pinned to a retired rail — the AllowanceModule rail (#1986) or the ' +
              'session rail (#834) — or it has expired (with the same lazy-expire GET /x402/{id}/' +
              'sign-context performs). A retired-rail intent is refused whatever its status.',
          },
        },
      },
    },
    '/payments/{id}/sign': {
      post: {
        tags: ['Payments'],
        operationId: 'submitPaymentSignature',
        summary: 'Submit a delegate signature and relay a payment intent.',
        description:
          'The signature must be produced outside Haven by the agent-held delegate key. ' +
          '#2105 (found by review): Haven does NOT verify it against the delegate address or an ' +
          'on-chain allowance, as this said — that was the retired AllowanceModule scheme ' +
          '(`sign_hash` + raw-ECDSA `recoverSigner`), which died with the rail (#1986). Haven ' +
          'now applies a SHAPE check only and relays; the real validator is the account itself ' +
          '(EIP-1271 / the 4337 signature check on the typed data) and the budget delegation\'s ' +
          'caveat enforcers on redemption. An intent pinned to a retired rail is refused 410 ' +
          'here rather than relayed.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/PaymentId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signature'],
                properties: {
                  // #3031: the handler's floor, stated as it behaves. The
                  // declared `{130}` was stricter than the route: 100–129 hex
                  // characters are shape-accepted (the rung that stood in
                  // `routes/payments.ts` was `^0x[0-9a-fA-F]{100,}$`) and the
                  // existing suite exercises a 97-BYTE signature through this
                  // route (`payments-session-rail.test.ts`), so enforcing the
                  // old declaration would have refused accepted shapes. The
                  // REAL validator is the account's own EIP-1271/4337 check at
                  // submit — this is a shape check only, so it states only
                  // what the shape check accepts.
                  signature: { type: 'string', pattern: '^0x[0-9a-fA-F]{100,}$' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Payment execution result.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PaymentExecutionResult' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '409': errorResponse,
          '410': {
            ...errorResponse,
            description:
              'The intent is pinned to a retired rail — the AllowanceModule rail (#1986) or the ' +
              'session rail (#834) — or it has expired. A retired-rail intent is refused before ' +
              'the expiry flip, so nothing is written.',
          },
          '502': signFailureResponse,
        },
      },
    },
    '/payments/{id}/receipt': {
      get: {
        tags: ['Payments'],
        operationId: 'getPaymentReceipt',
        summary: 'Fetch a verifiable receipt for a settled payment.',
        description:
          'Returns a self-contained proof bundle (payment facts, the delegate authorization signature, and the on-chain tx) plus a self-verification. verification checks the delegate signature over the hash named by its verifiedOver field: on erc7710 payments the EIP-712 delegation digest (verifiedOver delegation_digest), on retired-rail history the raw sign_hash. verification is NOT proof the payment settled and does not bind the payment block: amount and recipient are Haven-asserted, and settlement is proven only by the on-chain transaction (settlementTxHash / onChain.txHash, check on an explorer). Direct-payment and eip3009-funding bundles carry authorization.signatureScheme eip712_userop and their verification returns not_verifiable_offline — the signed user operation is not part of the bundle. ' +
          'Which leg each field names: on an eip3009 payment the intent row is the funding leg, so payment.recipient and onChain.txHash name the agent\'s own delegate and the funding transaction, while payment.parties.merchant names the merchant recorded at authorize and settlementTxHash names the merchant\'s settlement transaction — null until Haven has verified it on-chain. On erc7710 and direct payments the one transaction settles the payment, so settlementTxHash equals onChain.txHash.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/PaymentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Receipt bundle and verification result.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    receipt: { type: 'object', additionalProperties: true },
                    verification: { type: 'object', additionalProperties: true },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
        },
      },
    },
    '/payments/{id}/resume_state': {
      get: {
        tags: ['Payments'],
        operationId: 'getPaymentResumeState',
        summary: 'Rehydrate x402 or MPP resume state for a payment id.',
        description:
          'Returns stored protocol context only. This endpoint does not sign, execute, relay, or authorize a payment. The agent still signs locally when it resumes the x402 or MPP flow.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/PaymentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Serializable x402 or MPP resume state.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PaymentResumeState' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
          '409': errorResponse,
          '410': errorResponse,
        },
      },
    },
    '/x402/authorize': {
      post: {
        tags: ['x402'],
        operationId: 'authorizeX402Payment',
        summary: 'Authorize an x402 funding payment.',
        description:
          'Creates or executes the Haven side of an x402 merchant request. Haven relays only ' +
          'independently signed payloads; it does not sign on behalf of the agent. The scheme ' +
          'follows the payTo shape: a merchant payTo builds an erc7710 settlement child ' +
          'delegation and settles account→merchant directly with NO funding leg; the EIP-3009 ' +
          'bridge (agent-EOA payTo + merchantPayTo) is the fallback and is the only shape that ' +
          'still funds anything. #2105: there is no approval branch — spend authority is the ' +
          'agent\'s budget delegation, refused up front with 403 when the amount exceeds the live ' +
          'remaining budget (#2082, extended to this endpoint\'s EIP-3009 funding leg by #2706) and ' +
          'enforced on-chain by the caveat enforcers at redemption. ' +
          'Preserve the original merchant session and the x402 details. The client ' +
          'performs the merchant retry itself; nothing mid-flow waits for a resume ' +
          'signal. #2145: if the process dies after the funding leg confirms, a later ' +
          'GET /machine-payments/:id/status reports next_action ' +
          'retry_original_x402_request (funding confirmed, no merchant response ever ' +
          'recorded) — resume that payment instead of authorizing a new one.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/X402AuthorizeRequest' },
            },
          },
        },
        parameters: [{ $ref: '#/components/parameters/HavenClient' }],
        responses: {
          '426': clientOutdatedResponse,
          '200': {
            description: 'Existing or resumed x402 state.',
            content: {
              'application/json': { schema: x402AuthorizeResponse },
            },
          },
          '201': {
            description: 'Signable or confirmed x402 funding payment.',
            content: {
              'application/json': { schema: x402AuthorizeResponse },
            },
          },
          // #2105: the 202 → X402PendingApproval branch is gone. No code path in
          // `modules/x402/**` emits 202 — the module's whole status set is
          // 200/201/400/403/404/409/410/429/502 — because the delegation rail
          // enforces budget on-chain (403 pre-funding, #2082, then the caveat
          // enforcer at redemption) instead of queuing an approval.
          '400': errorResponse,
          '401': errorResponse,
          '403': { ...errorResponse, description: 'Spend authority the agent does not have. Either it holds no active budget delegation for this token/merchant, or (#2082, #2706) the amount exceeds that delegation\'s live remaining period budget — on BOTH settlement schemes now: the erc7710 direct-settlement branch and, since #2706, the EIP-3009 funding leg too. The over-budget refusal is PRE-FUNDING and PRE-PREPARE — no funding redemption is prepared, no settlement child is built, no intent row is written, no delegate account is deployed — and carries error_code "delegation_budget_exceeded", phase "insufficient_funds", next_action "fund_account_or_raise_allowance", plus remaining/remaining_atomic, amount/amount_atomic and shortfall/shortfall_atomic. On the funding leg merchant_address names merchantPayTo (the real merchant), while payTo was the funding target. It is a fail-fast convenience, not the gate: the budget delegation\'s ERC20PeriodTransferEnforcer still refuses an over-budget redemption on-chain, and a degraded budget read fails OPEN (the payment proceeds to prepare, where the enforcer rules). #3500: with taskBudgetId, a payment the task budget\'s own cap cannot cover is the same 403 with error_code "task_budget_exceeded" (task_budget_id, remaining_atomic, max_atomic, amount_atomic), decided from its ERC20TransferAmountEnforcer before anything is built (or, on the funding leg, after a transfer-cap revert the same read confirms). #4458: when the only budget row for the token has ENDED, BOTH legs answer this same 403 with the typed expired body — error_code "delegation_expired", phase "insufficient_funds", next_action "fund_account_or_raise_allowance", budget_ended_at (ISO 8601), remaining/remaining_atomic "0", amount/amount_atomic and shortfall/shortfall_atomic, plus rail "x402", network, resource_url and merchant_address (merchantPayTo on the funding leg, payTo on erc7710) — the same body the hosted pre-check answers, recorded in payment_refusals as reason "delegation_expired" with budget_ended_at in its detail. The two no-delegation 403s beside it stay prose-only.' },
          '409': {
            ...errorResponse,
            description:
              'The idempotency key already belongs to a payment. A `submitted` row (#4826) answers ' +
              '`error_code: "payment_already_submitted"` with `payment_id` and `status: "submitted"` — ' +
              'read that payment\'s status and do not authorize again; the answer is produced at the ' +
              'first replay lookup, before the hourly cap, scope resolution, the remaining-budget read ' +
              'and the funding prepare / deploy check. A replay naming a different resource, payee, ' +
              'amount, asset, network, facilitator set, task budget or sub-budget answers the ' +
              'key-collision 409 (`error` names the field, with `payment_id` and `status`). A conflict ' +
              'whose winner cannot be replayed answers the untyped "Idempotent replay in progress" 409.',
          },
          '410': { ...errorResponse, description: 'A retired rail: the Safe / AllowanceModule rail (#1986) or the session rail (#834). Fail-closed — nothing is written and no chain read is made. The message names POST /accounts/hybrid.' },
          '429': errorResponse,
          '502': {
            ...errorResponse,
            content: {
              'application/json': {
                schema: {
                  ...errorResponse.content['application/json'].schema,
                  properties: prepareFailureSchemaProperties,
                },
              },
            },
            description:
              `On the EIP-3009 funding leg: ${PREPARE_FAILURE_DESCRIPTION} On erc7710: the settlement ` +
              'delegation could not be built, or the delegate account could not be deployed — ' +
              'infrastructure, no `error_code`, bounded `details`.',
          },
          '503': railUnavailableResponse,
        },
      },
    },
    '/x402/by-idempotency-key/{key}': {
      get: {
        tags: ['x402'],
        operationId: 'getX402IntentByIdempotencyKey',
        summary: 'Look up the caller\'s x402 payment intent by idempotency key.',
        description:
          'Read-only, agent-scoped lookup (#3739). The hosted pay tool\'s request mode checks this BEFORE re-probing a merchant, so a replayed call returns the existing intent\'s state without depending on the merchant still answering. Writes nothing: a stale pending_signature row is reported with window_open false, never lazily expired here. Failed intents are not returned, and an expired one ranks below a live one with the same key. Not-found and not-yours are the same 404. The key is URL-encoded by the client.',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'key',
            in: 'path',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 128 },
            description: 'The idempotency key the intent was created with (URL-encoded).',
          },
        ],
        responses: {
          '200': {
            description: 'The intent\'s current state.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'payment_id',
                    'status',
                    'settlement_scheme',
                    'resource_url',
                    'expires_at',
                    'window_open',
                    'task_budget_id',
                    'amount_atomic',
                    'asset',
                    'network',
                  ],
                  properties: {
                    payment_id: { type: 'string' },
                    status: { type: 'string' },
                    settlement_scheme: { type: ['string', 'null'], enum: ['erc7710', 'eip3009', null] },
                    resource_url: { type: ['string', 'null'] },
                    expires_at: { type: ['string', 'null'], format: 'date-time' },
                    window_open: {
                      type: 'boolean',
                      description: 'True only when status is pending_signature and expires_at is in the future.',
                    },
                    task_budget_id: { type: ['string', 'null'] },
                    amount_atomic: { type: 'string', pattern: '^[0-9]+$' },
                    asset: {
                      type: ['string', 'null'],
                      description: 'Token contract of the stored amount, so a caller can convert a whole-token cap.',
                    },
                    network: { type: 'string' },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/x402/{id}/sign-context': {
      get: {
        tags: ['x402'],
        operationId: 'getX402SignContext',
        summary: 'Fetch the exact signing payload for a pending delegation-rail x402 intent.',
        description:
          'Read-only byte-free signing handoff (#1263): re-serves the stored delegation-rail signing payload (sign_data.typed_data) plus a freshly Haven-signed expected context committing to its digest, so a LOCAL SIGNER can fetch exact bytes by payment_id instead of an agent re-emitting them. Constructs and signs nothing new; the signer re-derives the digest and verifies the binding exactly as against an authorize response.',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'Payment intent id from the quote/authorize response.',
          },
          { $ref: '#/components/parameters/HavenClient' },
        ],
        responses: {
          '426': clientOutdatedResponse,
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description:
              'The rebuilt sign_data + complete snake_case x402_expected context (field-for-field as signed).',
            content: {
              'application/json': { schema: x402AuthorizeResponse },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '410': errorResponse,
        },
      },
    },
    '/x402/{id}/merchant-call-context': {
      get: {
        tags: ['x402'],
        operationId: 'getX402MerchantCallContext',
        summary: 'Fetch the stored MCP merchant-call context for an x402 intent.',
        description:
          'Read-only settle-leg handoff (#1307): re-serves the merchant_url, tool_name, arguments, and mcp_transport recorded on the intent at quote time (haven_pay_mcp_tool), so haven_settle_mcp_tool / haven_complete_mcp_tool can omit them and let Haven rehydrate by payment_id instead of the caller re-threading them. Convenience metadata for retrying the MERCHANT\'s own call — never payment authority.',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'Payment intent id from the quote/authorize response.',
          },
        ],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'The stored merchant call context.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/X402MerchantCallContext' } },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '410': errorResponse,
        },
      },
    },
    '/x402/{id}/payment-required': {
      get: {
        tags: ['x402'],
        operationId: 'getX402StoredPaymentRequired',
        summary: 'Fetch the merchant x402 challenge stored for an x402 intent.',
        description:
          'Read-only (#4872): re-serves the merchant\'s x402 PaymentRequired exactly as Haven stored it at authorize (#1355), for any x402 intent of the calling agent. The hosted haven_submit reads the merchant\'s checkout-details request from it before it relays a plain-HTTP payment, which stores no merchant call context. Merchant content, untrusted, never payment authority, and never the owner\'s details. payment_required is null on a row stored before #1355 and on a challenge too large to store. Writes nothing. Not-found and not-yours are the same 404; a non-x402 intent is a 409.',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'Payment intent id from the quote/authorize response.',
          },
        ],
        responses: {
          '400': errorResponse,
          '200': {
            description: 'The stored challenge, or null when none was stored.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payment_id', 'payment_required'],
                  properties: {
                    payment_id: { type: 'string' },
                    payment_required: {
                      type: 'object',
                      nullable: true,
                      additionalProperties: true,
                      description: 'The x402 PaymentRequired as Haven stored it at authorize: the merchant\'s challenge, on a hosted payment with only the accepts[] entries on the agent\'s chain (#5205). Untrusted merchant content.',
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/x402': {
      post: {
        tags: ['x402'],
        operationId: 'authorizeX402PaymentLegacy',
        summary: 'Legacy alias for POST /x402/authorize.',
        deprecated: true,
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/X402AuthorizeRequest' },
            },
          },
        },
        parameters: [{ $ref: '#/components/parameters/HavenClient' }],
        responses: {
          '426': clientOutdatedResponse,
          // #2105: this alias is registered to the SAME `authorizeX402Handler`
          // as POST /x402/authorize, so its status set is identical. The 202 it
          // documented is unreachable for the same reason (see the note there);
          // the 200 and 410 it was missing are reachable for the same reason.
          '200': {
            description: 'Same response as POST /x402/authorize.',
            content: {
              'application/json': { schema: x402AuthorizeResponse },
            },
          },
          '201': {
            description: 'Same response as POST /x402/authorize.',
            content: {
              'application/json': { schema: x402AuthorizeResponse },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'Same as POST /x402/authorize: a `submitted` row answers the typed ' +
              '`payment_already_submitted` 409 with `payment_id` and `status`, and a key collision ' +
              'answers the mismatch 409.',
          },
          '410': {
            ...errorResponse,
            description:
              'Same as POST /x402/authorize: a retired rail — Safe / AllowanceModule (#1986) or ' +
              'session (#834). Fail-closed, nothing written.',
          },
          '429': errorResponse,
          '502': errorResponse,
          '503': railUnavailableResponse,
        },
      },
    },
    '/machine-payments/agent': {
      get: {
        tags: ['Machine payments'],
        operationId: 'getMachinePaymentAgent',
        summary: 'Fetch the authenticated agent identity.',
        security: [{ AgentApiKey: [] }],
        responses: {
          '200': {
            description: 'Agent identity for machine-payment tools.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/MachinePaymentAgent' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
        },
      },
    },
    '/machine-payments/allowances': {
      get: {
        tags: ['Machine payments'],
        operationId: 'getMachinePaymentAllowances',
        summary: 'Fetch live spend-authority state for the authenticated agent.',
        description:
          'Rail-aware (#1135): on the delegation rail the response carries the agent\'s active, unexpired budget delegations (remaining = the period budget; AllowanceModule-only fields are zeroed placeholders). BOTH retired rails answer 410 — the session rail (#993) and, since #2020 reversed #1986’s left-readable decision, the Safe/AllowanceModule rail too. Reporting only — enforcement stays on-chain.',
        security: [{ AgentApiKey: [] }],
        responses: {
          '200': {
            description: 'Configured and remaining spend authority for the account\'s rail.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AllowanceSummary' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '410': {
            ...errorResponse,
            description:
              'The account is on a RETIRED rail — session (#993) or Safe/AllowanceModule ' +
              '(#2020, reversing #1986’s left-readable decision on the recorded owner call: ' +
              'the accounts are emptied and unsupported, so no state is read). Fail-closed; ' +
              'nothing is read or written.',
          },
          '502': errorResponse,
        },
      },
    },
    '/machine-payments/budget-precheck': {
      post: {
        tags: ['Machine payments'],
        operationId: 'precheckMachinePaymentBudget',
        summary: 'Decide server-side whether a quote amount fits the agent’s remaining budget.',
        description:
          '#3054: the guided prepare\'s budget compare moved server-side so an over-budget refusal ' +
          'is DECIDED by Haven — and reaches the payment_refusals ledger with source ' +
          '"hosted_prepare" through the refuse() choke point — instead of being computed in the ' +
          'agent\'s runtime where the ledger never saw it. The body carries the merchant quote ' +
          'facts (chainId/token/amountAtomic plus advisory merchantTo and the bought resourceUrl — ' +
          'the refusal dedupe window\'s discriminating column, never this endpoint\'s own URL); ' +
          'nothing about the caller\'s claim is trusted beyond which quote it asks about. ' +
          'Sufficiency answers { sufficient: true, remaining_atomic }. Insufficiency refuses 403 ' +
          'delegation_budget_exceeded with the same taxonomy body the x402 legs refuse with (phase, ' +
          'next_action, remaining/shortfall atomic+human). BOTH retired rails answer 410 like ' +
          'every rail-aware surface. Reporting-and-refusal only — enforcement stays on-chain: the ' +
          'budget delegation\'s ERC20PeriodTransferEnforcer still refuses an over-budget redemption. ' +
          '#3492/#3527: when the body also carries idempotencyKey and it resolves to an already-SETTLED ' +
          'erc7710 OR eip3009 payment for this exact quote, the answer is { sufficient: true, remaining_atomic, ' +
          'replay: true } instead — no refusal, no ledger write, because the money already moved. ' +
          'See BudgetPrecheckRequest.idempotencyKey for the exact match rule and scope.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/BudgetPrecheckRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The amount fits the remaining budget.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/BudgetPrecheckResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': {
            ...errorResponse,
            description:
              'The agent has no spend authority that can pay this. Since #4352 there are two shapes: ' +
              'the amount exceeds a LIVE budget\u2019s remaining period figure — error_code ' +
              '"delegation_budget_exceeded", recorded in the payment_refusals ledger (source ' +
              '"hosted_prepare") — or the only budget row for the token has ENDED — error_code ' +
              '"delegation_expired", with budget_ended_at and the end-date prose ("this budget ended ' +
              'on <date>; ask the owner to set a new one"). Both carry phase "insufficient_funds", ' +
              'next_action "fund_account_or_raise_allowance", plus remaining/remaining_atomic, ' +
              'amount/amount_atomic and shortfall/shortfall_atomic, and resource_url / ' +
              'merchant_address when the request carried them.',
          },
          '409': {
            ...errorResponse,
            description:
              '#3518: the request named no merchantTo, the agent has no open budget for the token, ' +
              'and it holds live merchant-locked budgets for it. Not a refusal — nothing is recorded ' +
              'in payment_refusals. Carries error_code "budget_requires_recipient", next_action ' +
              '"retry_with_explicit_context" and budget_recipient_addresses (the pins, lowercase); ' +
              'repeat the check with merchantTo set to the payee.',
          },
          '410': {
            ...errorResponse,
            description:
              'The account is on a RETIRED rail — session (#993) or Safe/AllowanceModule (#2020). ' +
              'Fail-closed; there is no budget concept left to pre-check.',
          },
          '429': errorResponse,
          '502': errorResponse,
        },
      },
    },
    '/machine-payments/balance-coverage': {
      get: {
        tags: ['Machine payments'],
        operationId: 'getMachinePaymentBalanceCoverage',
        summary: 'Report whether the account actually holds the amount behind the agent\'s budget (#3126).',
        description:
          'Answers the question no spend-authority read answers: is `amount_atomic` of `token` ' +
          'actually HELD on the authenticated agent\'s own account right now. The response is a ' +
          'sufficiency signal, never a balance: `covered` is true/false/null and the account\'s ' +
          'balance itself is deliberately not returned — a constrained agent has no business ' +
          'reading the treasury total, and the boolean answers the only decision an agent has ' +
          '(attempt the payment, or tell the user funds are missing). `covered: null` means the ' +
          'chain read FAILED — treat it as unverifiable, not as absence. Keep the two concepts ' +
          'apart: `budget_remaining_atomic` is spend AUTHORITY (the same figure ' +
          'GET /machine-payments/allowances reports as onchain.remaining); `covered` is about ' +
          'HELD funds. Rail-aware like every read: both retired rails answer 410. Reporting only — ' +
          'grants no authority, moves nothing; enforcement stays on-chain.',
        security: [{ AgentApiKey: [] }],
        // #3031: the two query parameters declared. The route has required
        // both since #3126 (`parseBalanceCoverageQuery` refuses their absence
        // with a 400 naming the field) and no client calls the route without
        // them — but the spec declared nothing, so enforcement would have
        // answered a spec refusal only where the handler meant to answer its
        // own 400. Declared as the handler parses them. `token` is an ADDRESS
        // because that is the route's contract: the hosted MCP tool resolves
        // a token SYMBOL against the agent's allowances FIRST (#3213,
        // `state-direct-recovery.ts`) and calls this route with the address
        // — the 2026-09-22 traffic drive's "symbol form" never reached this
        // route as a symbol. A non-address value reaches the chain read today
        // and is mislabelled `covered: null` (an RPC failure); under
        // enforcement the schema refuses it as the caller error it is.
        // `amount_atomic` is a decimal atomic string — the `^[0-9]+$` HALF of
        // the handler's check is here; the `> 0` half JSON Schema does not
        // express and the handler keeps (`must be a decimal atomic amount`).
        parameters: [
          {
            name: 'token',
            in: 'query',
            required: true,
            schema: address,
            description: 'The ERC-20 contract address to check holdings of.',
          },
          {
            name: 'amount_atomic',
            in: 'query',
            required: true,
            schema: { type: 'string', pattern: '^[0-9]+$' },
            description:
              'The amount the coverage question is asked about, in ATOMIC units, as a decimal string. Zero passes the schema and is refused by the handler (a sufficiency question about nothing has no honest answer).',
          },
        ],
        responses: {
          '200': {
            description: 'The coverage answer for the requested token and amount.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/BalanceCoverageResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
          '410': {
            ...errorResponse,
            description:
              'The account is on a RETIRED rail — session (#993) or Safe/AllowanceModule (#2020). ' +
              'Fail-closed; there is no account this surface can describe.',
          },
          '502': errorResponse,
        },
      },
    },
    '/machine-payments/authorize': {
      post: {
        tags: ['Machine payments'],
        operationId: 'authorizeMachinePayment',
        summary: 'Retired: the legacy MPP demo machine-payment authorize flow (#1328).',
        description:
          'The internal mpp_demo flow is retired outright — this endpoint now refuses unconditionally with HTTP 410, fail-closed, before the body is inspected (mirrors the #834 session-rail retirement pattern). DELIBERATE EXCEPTION (review decision on #1339): the route is retained as a compatibility tombstone rather than removed — a 410 tells an old client the flow is permanently gone, where a 404 reads as a transient routing error and invites retries. No new mpp_demo challenge can be authorized. Use the x402 merchant flow instead (POST /x402/authorize). Existing mpp_demo payment/receipt/evidence/status records remain readable through the other /machine-payments/* endpoints.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/MachinePaymentAuthorizeRequest' },
            },
          },
        },
        responses: {
          '401': errorResponse,
          '403': agentAuthForbidden,
          '410': {
            ...errorResponse,
            description: 'The mpp_demo flow is retired (#1328) — no new legacy MPP demo challenge can be authorized.',
          },
        },
      },
    },
    '/machine-payments/{id}/status': {
      get: {
        tags: ['Machine payments'],
        operationId: 'getMachinePaymentStatus',
        summary: 'Fetch x402 or MPP payment/approval state.',
        description:
          'Branch on next_action, never on message prose. #2145: a confirmed x402 EIP-3009 ' +
          'payment whose merchant leg was never reported (the agent died between the funding ' +
          'confirmation and the merchant retry) answers phase funded_but_unsettled with ' +
          'next_action retry_original_x402_request — resume that payment rather than starting a ' +
          'new one. A client-reported merchant rejection answers sweep_stranded_funds instead. '
          + '#5199: an x402 payment with an open merchant_call_failed_after_settlement event answers stop_and_tell_user with the confirmed phase, omits `delivered`, and is never offered that retry. An open merchant rejection on the same payment, with no verified merchant settlement, answers sweep_stranded_funds first.',
        security: [{ AgentApiKey: [] }],
        parameters: [{ $ref: '#/components/parameters/PaymentId' }],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Agent payment status.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AgentPaymentStatus' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
        },
      },
    },
    '/machine-payments/send': {
      post: {
        tags: ['Machine payments'],
        operationId: 'sendTransfer',
        summary: 'RETIRED: plain transfer. Validates the body, then always refuses.',
        description:
          'RETIRED (#1987, epic #1440). This route belonged to the Safe / AllowanceModule rail ' +
          'and no longer has a success path: `modules/mpp/send.ts` is three refusals and nothing ' +
          'else. After body validation (400) the account\'s rail decides which refusal you get — ' +
          '**410** on either retired rail (Safe / AllowanceModule, #1986; session, #834) and ' +
          '**422** `rail_not_supported` on the delegation rail, which MPP never supported ' +
          '(#1251). Those three cases exhaust the HANDLER, so 2xx is unreachable here; the route ' +
          'in front of it can still answer 400, 401, 403 or 429. ' +
          'Fail-closed: no intent row, no approval row, no sign_data, no chain read. ' +
          'To send from a delegation-rail account use POST /payments, which redeems the agent\'s ' +
          'budget delegation directly. The operation stays documented rather than deleted because ' +
          'it is still registered and still answers — an integrator needs the refusal contract, ' +
          'not a 404.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['asset', 'recipient', 'amount'],
                properties: {
                  asset: {
                    type: 'string',
                    enum: ['ETH', 'USDC'],
                    description: 'Asset to send.',
                  },
                  recipient: {
                    type: 'string',
                    pattern: '^0x[0-9a-fA-F]{40}$',
                    description: 'Recipient address (checksummed or lowercase).',
                  },
                  amount: {
                    type: 'string',
                    description: 'Human-readable amount, e.g. "1.5".',
                  },
                  idempotency_key: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 128,
                    description:
                      'Validated (1–128 characters) and then IGNORED — nothing is deduplicated, ' +
                      'because every call refuses. Accepted only so an existing client is ' +
                      'refused by the rail rather than by a body error (#2105).',
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        // #2105: the 201 / 202 / 200 / 409 branches documented here described a
        // send path that was deleted with the rail (#1987). They were not merely
        // stale prose — a documented 2xx shape tells an integrator to write a
        // branch that can never run, and the 422 that DOES happen was missing
        // entirely. `handleSend` returns exactly one of the three refusals below
        // and `resolveExecutionRail`'s union has no fourth member, so there is
        // no success response left to describe.
        parameters: [{ $ref: '#/components/parameters/HavenClient' }],
        responses: {
          '426': clientOutdatedResponse,
          '400': {
            ...errorResponse,
            description:
              'Body validation, in `routes/machine-payments.ts` and therefore BEFORE the rail ' +
              'refusal: unsupported asset, malformed recipient, non-positive amount, or an ' +
              'idempotency_key outside 1–128 characters.',
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '410': {
            ...errorResponse,
            description:
              'The account is on a retired rail — Safe / AllowanceModule (#1986) or session ' +
              '(#834). Fail-closed: nothing is written and no chain read is made. The message ' +
              'names POST /accounts/hybrid.',
          },
          '422': {
            ...errorResponse,
            description:
              'The account is on the delegation rail, which this MPP route never supported ' +
              '(#1251). `error_code` is `rail_not_supported` and the message names POST /payments ' +
              'and the x402 purchase flow. With both retired rails answering 410 above, this is ' +
              'the response every remaining account gets.',
          },
          // Reachable BEFORE the handler: the route carries `moneyPathRateLimit`.
          // The handler's three cases are exhaustive; the published response set
          // is not the handler's alone (#2105, review nit).
          '429': { ...errorResponse, description: 'Money-path rate limit.' },
        },
      },
    },
    '/machine-payments/receipts': {
      get: {
        tags: ['Machine payments'],
        operationId: 'listMachinePaymentReceipts',
        summary: 'List stored machine-payment receipts for the authenticated agent.',
        description:
          '#3128: a page, newest first. `total` is how many receipts Haven holds for the agent, so an empty `receipts` with `total: 0` means none exist — there is no indexing delay behind this list. `has_more` says the page was cut at `limit`; pass `next_cursor` back as `cursor` for the next page.',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description: 'The `next_cursor` of the previous page (a receipt id). Omit for the first page. A value that is not a uuid, or that names no receipt of this agent, is refused with 400.',
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'One page of machine-payment receipts.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['receipts', 'total', 'has_more', 'next_cursor'],
                  properties: {
                    receipts: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/MachinePaymentReceipt' },
                    },
                    total: { type: 'integer', minimum: 0, description: 'Receipts Haven holds for this agent, across all pages.' },
                    has_more: { type: 'boolean', description: 'True when receipts beyond this page exist.' },
                    next_cursor: { type: ['string', 'null'], description: 'Pass as `cursor` for the next page; null on the last page.' },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
        },
      },
    },
    '/machine-payments/evidence': {
      post: {
        tags: ['Machine payments'],
        operationId: 'attachMachinePaymentEvidence',
        summary: 'Attach merchant proof evidence for a settled machine payment.',
        description:
          'Records proof-loop evidence for a settled x402 or MPP payment owned by the authenticated agent. This does not authorize or execute payment. On most schemes the payment is already confirmed and this only attaches merchant/protocol evidence. On erc7710 direct settlement the merchant redeems the delegation chain and Haven submits nothing, so this call is also what COMPLETES the payment: it verifies the reported txHash on-chain against the intent (token, payer, merchant, exact amount, and the settlement window) and confirms the intent before recording evidence. On eip3009, a funded payment reported with a txHash other than its own funding transaction is the merchant\'s settlement: it is verified on-chain as a delegate → merchant transfer of the exact amount, mined after funding confirmed, and recorded on the payment (receipts then show it as settlement_tx_hash); the funding hash and the proof status do not change. That eip3009 settlement report must carry paymentProofHeader, the payment header sent to the merchant (#3925): its signed authorization proves the nonce the settlement burned is this payment\'s. A report without it is refused 409 with error_code "settlement_proof_header_missing" (#4061), the one refusal that a report repeated with the header can clear. It fails closed — 409 when the transaction does not settle this payment, cannot be attributed to it unambiguously, or is already recorded (on eip3009 the body carries a reason), 503 when the chain could not be read or the transaction is not mined yet; neither confirms or records anything. A merchantResponse that is a merchant kit answer about a settled payment that is not a delivery (a failed call, a call still in flight, a payment for another product, or an unknown settled answer), with merchantStatus 200 or absent, is refused 400 with error_code "merchant_answer_not_a_delivery" (#5241) before the payment is read: nothing is confirmed or recorded.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/MachinePaymentEvidenceRequest' },
            },
          },
        },
        responses: {
          '202': {
            description: 'Evidence accepted.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['evidence'],
                  properties: {
                    evidence: { $ref: '#/components/schemas/MachinePaymentReceipt' },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
          '409': errorResponse,
          // #2092: the erc7710 completion seam could not READ the chain (or the
          // reported settlement is not mined yet). Nothing was confirmed and
          // nothing was written — retry once the transaction is mined.
          '503': errorResponse,
        },
      },
    },
    '/machine-payments/{id}/delivery-quality': {
      post: {
        tags: ['Machine payments'],
        operationId: 'reportDeliveryQuality',
        summary: 'Record the agent’s evidence-only delivery verdict for a settled payment.',
        description:
          '#3770 — lets the agent that made a payment say what the merchant DELIVERED: "ok", "unusable" or "partial", with an optional bounded note (max 2000 characters). ' +
          'Evidence only: it moves no money, never alters any money field, and never changes the payment — `settled` stays the on-chain fact it already was. ' +
          'Only the paying agent can report (another agent’s payment is 404), and only once the payment is settled (409 otherwise). ' +
          'A re-report replaces the same agent’s earlier verdict; it never touches another agent’s report. ' +
          'The receipt reads (`GET /receipts` rows and the signed receipt bundle) carry the verdict beside the payment once recorded.',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'The payment id (intent) the verdict is about.',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/MachinePaymentDeliveryQualityRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Verdict recorded.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payment_id', 'quality', 'note', 'updated_at'],
                  properties: {
                    payment_id: uuid,
                    quality: { type: 'string', enum: ['ok', 'unusable', 'partial'] },
                    note: { type: ['string', 'null'] },
                    updated_at: isoDateTime,
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/machine-payments/{id}/merchant-receipt': {
      post: {
        tags: ['Machine payments'],
        operationId: 'reportMerchantReceipt',
        summary: "Report the merchant's own receipt for a settled payment.",
        description:
          "Captures the receipt document the merchant handed back in the paid response (invoice number, VAT breakdown — facts Haven's own payment evidence cannot assert). " +
          'The accounting feed attaches it verbatim next to the Haven-generated evidence document. Best-effort and idempotent: absence is the normal case, the first report wins, and nothing here affects the payment itself. ' +
          'Provide either `url` (https, fetched at feed time under strict guards) or `json` (the inline receipt document, max 64KB).',
        security: [{ AgentApiKey: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'The payment id (intent or approval) the receipt belongs to.',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  url: { type: 'string', description: 'https URL to the merchant receipt document (pdf/png/jpg).' },
                  json: { type: 'object', description: 'The inline receipt document as provided by the merchant.', additionalProperties: true },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Merchant receipt stored.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { stored: { type: 'boolean' } },
                  required: ['stored'],
                },
              },
            },
          },
          '200': {
            description: 'A merchant receipt was already recorded for this payment (first write wins).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { stored: { type: 'boolean' }, message: { type: 'string' } },
                  required: ['stored'],
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
          '429': errorResponse,
        },
      },
    },
    '/machine-payments/reconciliation-events': {
      post: {
        tags: ['Machine payments'],
        operationId: 'recordMachinePaymentReconciliationEvent',
        summary: 'Record a merchant retry reconciliation event.',
        description:
          'Records a post-payment reconciliation marker when the merchant/protocol retry rejects or needs follow-up after a confirmed payment. The event is audit context only; it does not move funds. '
          + 'The payment is resolved scoped to the calling agent, so another agent\'s payment answers 404 with nothing written. '
          + '#2292: an acceptance is terminal — a merchant_retry_rejected_after_payment on a payment that already carries a client-reported merchant response (machine_payment_evidence proof_status merchant_response_observed or protocol_receipt_attached) answers 409 rather than re-opening a stranded-funds flag on a delivered payment. '
          + '#5199: merchant_call_failed_after_settlement records that the merchant took the payment and then failed the call it paid for. The money is with the merchant, so the event is not a stranded-funds flag: a sweep does not close it and it does not offer one. It is refused with the same 409 when a merchant response is already recorded, with a 409 on any rail other than x402, and with a 409 carrying error_code merchant_settlement_not_verified unless Haven itself knows the merchant was paid: an erc7710 payment, or an EIP-3009 payment whose delegate-to-merchant transfer is verified on-chain and recorded (report the settlement hash to POST /machine-payments/evidence first). The failed call is the agent\'s report of the merchant\'s answer; the settlement is not.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/MachinePaymentReconciliationEventRequest' },
            },
          },
        },
        responses: {
          '202': {
            description: 'Reconciliation event recorded.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/MachinePaymentReconciliationEventResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/machine-payments/sweep/prepare': {
      post: {
        tags: ['Machine payments'],
        operationId: 'prepareDelegateSweep',
        summary: "Prepare a gasless USDC sweep from the delegate wallet to the agent's account (Haven wallet).",
        description:
          "Reads the delegate EOA's stranded USDC and returns an EIP-3009 TransferWithAuthorization (delegate → the agent's account (Haven wallet)) plus Haven's authorization binding. " +
          'The edge signer signs the authorization with haven_sign_sweep_delegate; POST /machine-payments/sweep/submit relays it. The delegate never needs ETH and Haven never holds the key. ' +
          'Returns { nothing_stranded: true } when the delegate is empty.',
        security: [{ AgentApiKey: [] }],
        responses: {
          '200': {
            description: 'Nothing stranded — no authorization to sign.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    nothing_stranded: { type: 'boolean', enum: [true] },
                    asset: { type: 'string', examples: ['USDC'] },
                    chain_id: { type: 'integer', examples: [8453] },
                    message: { type: 'string' },
                  },
                  required: ['nothing_stranded', 'chain_id'],
                },
              },
            },
          },
          '201': {
            description: 'Sweep authorization prepared; sign and submit it.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SweepPrepareResponse' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '422': errorResponse,
          '502': errorResponse,
        },
      },
    },
    '/machine-payments/sweep/submit': {
      post: {
        tags: ['Machine payments'],
        operationId: 'submitDelegateSweep',
        summary: 'Relay a delegate-signed gasless USDC sweep.',
        description:
          'Submits the delegate-signed EIP-3009 authorization from /machine-payments/sweep/prepare. Haven\'s relayer pays gas; the relayer is never a spender. ' +
          'The authorization is re-derived from server state, the delegate signature is verified, and the balance is re-read before relaying.',
        security: [{ AgentApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SweepSubmitRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Sweep relayed (or idempotent replay of a prior relay).',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SweepSubmitResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': {
            description:
              'The sweep is not in a state that can be relayed. `error_code: sweep_outcome_unknown` means the ' +
              'transaction was broadcast but its receipt was not confirmed within the synchronous wait (or the ' +
              'broadcast answer was lost): the body carries `tx_hash` and the sweep may still land. Do not prepare ' +
              'a new sweep — re-submit the SAME authorization and signature (or call /sweep/prepare with no ' +
              'authorization) to read the current state; a background confirmer resolves the row from the token\'s ' +
              'authorization state. `error_code: sweep_expired` means the authorization expired unused. Other 409s ' +
              'name the row\'s current status.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    error: { type: 'string' },
                    error_code: { type: 'string', examples: ['sweep_outcome_unknown', 'sweep_expired'] },
                    tx_hash: { type: 'string', description: 'Present on sweep_outcome_unknown: the hash the sweep was broadcast under.' },
                    asset: { type: 'string', examples: ['USDC'] },
                    amount: { type: 'string' },
                    amount_atomic: { type: 'string' },
                    from_address: address,
                    to_address: address,
                    chain_id: { type: 'integer', examples: [8453] },
                    explorer_url: { type: 'string' },
                    next_step: { type: 'string' },
                    status: { type: 'string' },
                  },
                  required: ['error'],
                },
              },
            },
          },
          '502': errorResponse,
        },
      },
    },
    '/transactions': {
      get: {
        tags: ['Transactions'],
        operationId: 'listTransactions',
        summary: 'List wallet transactions for the signed-in user.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountId', in: 'query', schema: uuid, description: 'Filter to one linked account. The retired `safeId` spelling is REFUSED with a 400 naming this parameter (#2914) rather than ignored — an ignored filter would return every row instead of none.' },
          { name: 'agentId', in: 'query', schema: { type: 'string', pattern: AGENT_FILTER_PATTERN }, description: "An agent id, or the literal `user` for payments the account holder made directly (#3030: the handler always refused anything else; the spec now says so)." },
          { name: 'tokenKey', in: 'query', schema: { type: 'string', pattern: TOKEN_KEY_PATTERN, examples: ['8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'] }, description: '`<chainId>:<token address>`, or `<chainId>:native`. Whether Haven serves that chain is checked by the handler.' },
          { name: 'direction', in: 'query', schema: { type: 'string', enum: ['in', 'out', 'sales'] }, description: '#4095: filter by transfer direction server-side (was a browser-side filter over the loaded page only). #5001: `sales` narrows Incoming to the rows carrying the sale marker — money from sales, including sales without a product; a row’s own direction stays `in` or `out`.' },
          { name: 'chainId', in: 'query', schema: { type: 'integer', minimum: 1, examples: [8453] }, description: '#4095: filter to one supported network server-side. Whether Haven serves the chain is checked by the handler.' },
          { name: 'search', in: 'query', schema: { type: 'string', maxLength: 200 }, description: "#4095: free text matched case- and accent-insensitively against what a row shows — the counterparty's resolved names (every name source of the one naming order, #4882: another of the user's accounts, a contact, the Haven-curated catalog merchant, the receipt seller name), the agent name, and the counterparty address (partial match)." },
          { name: 'period', in: 'query', schema: { type: 'string', enum: ['7d', '30d', '90d'] }, description: '#4095: a rolling window `[now − N×24h, now)` (owner rule, epic #3801: rolling days, no calendar month). Mutually exclusive with `from`/`to`.' },
          { name: 'from', in: 'query', schema: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, description: '#4095: custom-range start calendar date `YYYY-MM-DD`, inclusive of the whole day in `tz`. Sent together with `to`; mutually exclusive with `period`.' },
          { name: 'to', in: 'query', schema: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, description: '#4095: custom-range end calendar date `YYYY-MM-DD`, inclusive of the whole day in `tz`. A `from` after `to` is a structured 400.' },
          { name: 'tz', in: 'query', schema: { type: 'string' }, description: '#4095: IANA zone the custom `from`/`to` days are cut in, validated as `GET /dashboard/overview` validates its `tz` (invalid → 400). Defaults to UTC.' },
          { name: 'foldOwnTransfers', in: 'query', schema: { type: 'string' }, description: '#4265: the exact value `1` opts in to folding paired transfers between two of the signed-in user’s accounts into one outbound-compatible row with `ownTransfer`. Other values preserve the legacy response. Folding is also disabled when `accountId` narrows the request to one account.' },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 9007199254740991, default: 0 }, description: 'Bounded to a safe integer (#3030: the handler used to cap it; ajv reads `1e400` as an integer).' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
          { name: 'fresh', in: 'query', schema: { type: 'string', enum: ['1', 'true'] } },
        ],
        responses: {
          '200': {
            description: 'Paginated transactions.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/TransactionsResponse' },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/transactions/export.csv': {
      get: {
        tags: ['Transactions'],
        operationId: 'exportTransactionsCsv',
        summary: 'Download the filtered transaction list as a CSV file.',
        description:
          'Applies the same filters as `GET /transactions` over the whole ' +
          'result set rather than one page, and adds `direction` and ' +
          '`chainId` — and, since #4095, the same `search` term and Period ' +
          'window, so the file and the on-screen list cannot disagree. ' +
          'UTF-8 with a byte-order mark and RFC 4180 quoting. ' +
          'Bounded at 10 000 rows; above that the request is refused with 413 ' +
          'rather than truncated.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountId', in: 'query', schema: uuid, description: 'Filter to one linked account. The retired `safeId` spelling is REFUSED with a 400 naming this parameter (#2914) rather than ignored — an ignored filter would return every row instead of none.' },
          { name: 'agentId', in: 'query', schema: { type: 'string', pattern: AGENT_FILTER_PATTERN }, description: "An agent id, or the literal `user` for payments the account holder made directly (#3030: the handler always refused anything else; the spec now says so)." },
          { name: 'tokenKey', in: 'query', schema: { type: 'string', pattern: TOKEN_KEY_PATTERN, examples: ['8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'] }, description: '`<chainId>:<token address>`, or `<chainId>:native`. Whether Haven serves that chain is checked by the handler.' },
          { name: 'direction', in: 'query', schema: { type: 'string', enum: ['in', 'out', 'sales'] } },
          { name: 'chainId', in: 'query', schema: { type: 'integer', minimum: 1, examples: [8453] } },
          { name: 'search', in: 'query', schema: { type: 'string', maxLength: 200 }, description: "#4095: the same search term `GET /transactions` applies, matched against the resolved counterparty names." },
          { name: 'period', in: 'query', schema: { type: 'string', enum: ['7d', '30d', '90d'] }, description: '#4095: the same rolling window `GET /transactions` applies. Mutually exclusive with `from`/`to`.' },
          { name: 'from', in: 'query', schema: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, description: '#4095: custom-range start calendar date `YYYY-MM-DD`, inclusive of the whole day in `tz`.' },
          { name: 'to', in: 'query', schema: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, description: '#4095: custom-range end calendar date `YYYY-MM-DD`, inclusive of the whole day in `tz`.' },
          { name: 'tz', in: 'query', schema: { type: 'string' }, description: '#4095: IANA zone the custom `from`/`to` days are cut in. Defaults to UTC.' },
          { name: 'foldOwnTransfers', in: 'query', schema: { type: 'string' }, description: '#4265: the exact value `1` opts in to the same own-account transfer fold as `GET /transactions`; other values preserve the legacy response. The opt-in CSV appends `to_account_name`, writes `own_transfer` in the type cell, and keeps the JSON row\'s `out` direction. Folding is disabled with `accountId`.' },
          { name: 'fresh', in: 'query', schema: { type: 'string', enum: ['1', 'true'] } },
        ],
        responses: {
          '200': {
            description: 'The CSV file.',
            headers: {
              'Content-Disposition': {
                schema: { type: 'string' },
                description: 'attachment; filename="haven-transactions-YYYYMMDD.csv"',
              },
              'X-Export-Row-Count': {
                schema: { type: 'string' },
                description: 'Rows written, excluding the header.',
              },
            },
            content: { 'text/csv': { schema: { type: 'string' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '413': errorResponse,
        },
      },
    },
    '/transactions/filters': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getTransactionFilterOptions',
        summary: 'Filter metadata (accounts, agents, tokens) for the transactions view.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'fresh', in: 'query', schema: { type: 'string', enum: ['1', 'true'] } },
        ],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Available filter options.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/TransactionFilterOptionsResponse' } } },
          },
          '401': errorResponse,
        },
      },
    },
    // #2914: one documented spelling. A single dynamic path segment has no
    // wire-visible name, so the retired `{safeAddress}` spelling and this one
    // were always the SAME route — an old client's URL is byte-identical to a
    // new one's, which is why this path needs no tombstone.
    '/transactions/{accountAddress}': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listAccountTransactions',
        summary: 'Page-based transaction list for one account.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 9007199254740991, default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
          { name: 'fresh', in: 'query', schema: { type: 'string', enum: ['1', 'true'] } },
        ],
        responses: {
          '200': {
            description: 'Paginated per-account transactions.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/TransactionsPageResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    // ── The receive side (#3333, epic #3328) ────────────────────────────────
    //
    // The owner's persisted inbound index, the matching state, and the
    // owner-signed off-ramp hand-off. The receipt drop is deliberately
    // UNAUTHENTICATED (a payer has no Haven account): its authentication is
    // the ECDSA signature over the drop payload, recovered and checked
    // against the payer the inbound transfer names. It can only add a
    // receipt document and flip an inbound row's earned flag — never move
    // funds or authority.
    '/receive/{accountAddress}': {
      get: {
        tags: ['Transactions'],
        operationId: 'getReceiveLedger',
        summary: 'The receive ledger for one account: address, matched USDC balance, inbound rows.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        responses: {
          '200': {
            description: 'The account receive ledger. `earned: false` rows are unmatched = unearned; nothing is delivered on them.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ReceiveLedgerResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    '/receive/{accountAddress}/off-ramp-destination': {
      put: {
        tags: ['Transactions'],
        operationId: 'setOffRampDestination',
        summary: 'Save (or replace) the owner off-ramp destination for one account+chain.',
        description:
          'Owner-only by topology: the route sits behind the dashboard JWT and no agent route wraps it. ' +
          'One destination per account+chain; a PUT replaces it. This address is the ONLY recipient the ' +
          'off-ramp hand-off can prepare a transfer to.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/OffRampDestinationInput' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The saved destination.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OffRampDestination' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    '/receive/{accountAddress}/off-ramp/prepare': {
      post: {
        tags: ['Transactions'],
        operationId: 'prepareOffRampHandoff',
        summary: 'Prepare the owner-signed USDC transfer to the saved off-ramp destination.',
        description:
          'Builds the UserOperation through the same prepareTransfer the owner send uses (#1083): Haven ' +
          'prepares, the OWNER signs with the account own signer, Haven relays. The token is the chain ' +
          'registry USDC and the recipient is the SAVED destination — neither comes from the request ' +
          'body. Submit goes through `/hybrid/{accountAddress}/transfers/submit`, which re-derives the ' +
          'calldata and refuses a user_operation that does not contain it. Not a sweep: the sweep is ' +
          'the agent-keyed stranded-delegate machinery.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/OffRampPrepareInput' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The prepared UserOperation plus the submit instructions the owner signs into.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OffRampPrepareResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/receive/{accountAddress}/receipt-drop': {
      post: {
        tags: ['Transactions'],
        operationId: 'dropReceiptForTransfer',
        summary: 'A payer-signed receipt document for one inbound transfer (no authentication; signature IS the auth).',
        description:
          'A payer has no Haven account, so this route carries no auth middleware. The signer is ' +
          'RECOVERED from the EIP-191 signature over the exact drop payload ' +
          '(`haven:receipt-drop\\ntx:<hash>\\namount_raw:<atomic>`) and the drop is accepted only when ' +
          'the recovered address IS the payer the inbound transfer names, the amount matches the ' +
          'persisted transfer, and the transfer is still unmatched. The stored document is a reference ' +
          'that flips the row earned flag — it grants nothing and moves nothing.',
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ReceiptDropInput' },
            },
          },
        },
        responses: {
          '200': {
            description: 'The transfer is matched and now earned.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ReceiptDropResponse' } } },
          },
          '400': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/receive/{accountAddress}/ingest': {
      post: {
        tags: ['Transactions'],
        operationId: 'ingestInboundTransfer',
        summary: 'Index the USDC transfers one transaction actually carried to this account.',
        description:
          'Owner-scoped ingestion hook (tests and the eventual indexer tick; the merchant index ' +
          'pass, run while the owner views Sales since #5012, feeds the same repository). Since #4903 the route VERIFIES AGAINST THE CHAIN: it takes ' +
          'only `tx_hash`, reads the transaction receipt, and indexes the settlement-token transfers ' +
          'whose `to` is this account. A caller-supplied payer, amount, token or block time is refused ' +
          'with 400, so a row for a hash that did not pay the account cannot be created through any ' +
          'route. Idempotent per (chain, tx hash, log index): a re-ingest returns `ingested: false` ' +
          'rather than double-counting. 404 means the chain says the transaction carried no USDC ' +
          'transfer to this account; 503 means the chain could not be read and nothing was written.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/InboundIngestInput' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Recorded (`ingested: false` when every leg was already indexed).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InboundIngestResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/dashboard/overview': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getDashboardOverview',
        summary: 'Aggregated dashboard overview: totals, day change, spend windows, previews.',
        security: [{ DashboardJwt: [] }],
        // #3824: the grouped activity rows bucket by the USER's local day, so
        // the caller names the zone. Shape is a plain string; "a zone Intl
        // knows" is not a shape the spec can state — the handler validates it
        // against the IANA tzdata list exactly as `/analytics/overview` does
        // and 400s an invalid one.
        parameters: [
          {
            name: 'tz',
            in: 'query',
            schema: { type: 'string' },
            description: 'IANA time-zone name (e.g. `Europe/Stockholm`) the activity groups bucket local days by. Defaults to UTC; an invalid zone is refused with 400.',
          },
        ],
        responses: {
          '200': {
            description: 'Dashboard overview.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DashboardOverviewResponse' } } },
          },
          '400': { ...errorResponse, description: 'Invalid `tz` — not an IANA zone name.' },
          '401': errorResponse,
        },
      },
    },
    // #4709 (epic #4701 decision 4): the figures behind the "Since your last
    // visit" line. The window is `(after, through]` — the bounds
    // `POST /user/visits` returned — so a payment confirmed exactly on a
    // boundary is counted in exactly one of two consecutive windows.
    '/dashboard/since': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getDashboardSince',
        summary: 'Confirmed agent payments in one visit window, grouped by agent.',
        description:
          'The user’s confirmed agent payments with `confirmed_at` in `(after, through]`, grouped by agent, on the same NET definition and `spend.scope` as the 7-day figures, in the display currency — so the line cannot disagree with the sentence below it. A payment confirmed after `through` belongs to the next entry. Display-only: nothing here is read by a payment path.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          {
            name: 'after',
            in: 'query',
            required: true,
            schema: { type: 'string', format: 'date-time' },
            description: 'The PREVIOUS entry’s instant (exclusive lower bound), from `POST /user/visits`.',
          },
          {
            name: 'through',
            in: 'query',
            required: true,
            schema: { type: 'string', format: 'date-time' },
            description: 'This entry’s instant (inclusive upper bound), from `POST /user/visits`.',
          },
          {
            name: 'tz',
            in: 'query',
            schema: { type: 'string' },
            description: 'IANA time-zone name the client renders the time word in. Defaults to UTC; an invalid zone is refused with 400.',
          },
        ],
        responses: {
          '200': {
            description: 'The window’s figures.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/DashboardSinceResponse' } },
            },
          },
          '400': { ...errorResponse, description: 'Missing or malformed `after`/`through`, `after` not before `through`, or an invalid `tz`.' },
          '401': errorResponse,
        },
      },
    },
    '/dashboard/budget-remaining': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getDashboardBudgetRemaining',
        summary:
          'Cached on-chain budget-remaining for every budget the user can see, with sub-budget spend attribution.',
        description:
          'Display-only. The enforcer read is cached for up to 60 s (and never past the period end in force at the read); a failed or timed-out read returns remaining_from_chain false with remaining_atomic/used_atomic null — never "0", never the full budget. `read_at` carries the staleness bound. Sub-budget spend counts confirmed payment_intents through the parent budget\'s sub-budget tree for the parent\'s current period; it is a floor, not a ledger.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Per-budget remaining amounts with sub-budget spend attribution.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DashboardBudgetRemainingResponse' } } },
          },
          '401': errorResponse,
        },
      },
    },
    '/dashboard/first-agent-payment': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getDashboardFirstAgentPayment',
        summary: 'The first agent payment the dashboard names, or null.',
        description:
          'The earliest QUALIFYING agent payment for the user, or `payment: null`. Qualifying means: confirmed with a tx_hash, on the delegation rail, not funded-but-unsettled (no open merchant_retry_rejected_after_payment event), no open merchant_call_failed_after_settlement event (#5199: the merchant took the payment and its call failed, so nothing was delivered), and — for an EIP-3009 x402 row — the merchant leg is PROVEN (a recorded on-chain-verified settlement hash, or a recorded merchant answer). A confirmed EIP-3009 row whose merchant has not pulled yet is excluded, because the card claims a real event. The counterparty is named through the existing rules: contact name, else receipt-merchant name, else the x402 resource host; a raw address is never returned. Read-only: it moves no money and grants no authority.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The first qualifying agent payment, or null.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DashboardFirstAgentPaymentResponse' } } },
          },
          '401': errorResponse,
        },
      },
    },
    '/balances/{accountAddress}': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAccountBalances',
        summary: 'Token balances for one account.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'Required when the same address is linked on more than one chain. A chain id is positive (#3030: the handlers always refused 0 and negatives; the spec now says so).' },
        ],
        responses: {
          '200': {
            description: 'Balances, native token first.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/BalancesResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    '/portfolio/{accountAddress}': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getAccountPortfolio',
        summary: 'Fiat-valued portfolio breakdown for one account.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'accountAddress', in: 'path', required: true, schema: address },
          { name: 'chain_id', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'Required when the same address is linked on more than one chain. A chain id is positive (#3030: the handlers always refused 0 and negatives; the spec now says so).' },
        ],
        responses: {
          '200': {
            description: 'Portfolio totals and per-token breakdown.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/PortfolioResponse' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
        },
      },
    },
    // #2847 (epic #1440): /safe/{safeAddress}/details is deleted — it read
    // Safe getOwners/getThreshold and 409'd for every delegation account, so
    // no surviving account type could ever be answered by it.
    '/contacts': {
      get: {
        tags: ['Contacts'],
        operationId: 'listContacts',
        summary: "List the user's saved address-book entries.",
        description:
          'Dashboard address book: a name for an address, scoped to the user. Naming an address changes nothing on-chain and grants no authority — it is presentation only, so a transfer to a named contact is exactly as constrained as a transfer to a raw address.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Contacts, alphabetical by name (LIST_CONTACTS_FOR_USER_SQL orders by name ASC).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['contacts'],
                  properties: {
                    contacts: { type: 'array', items: { $ref: '#/components/schemas/Contact' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
        },
      },
      post: {
        tags: ['Contacts'],
        operationId: 'createContact',
        summary: 'Save a new address-book entry.',
        description:
          'The address must be a valid EVM address and unique per user — a second entry for the same address is a 409, not a silent overwrite, so an existing name is never replaced by accident.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'address'],
                properties: {
                  name: { type: 'string', minLength: 1, description: 'Trimmed before storage; blank after trimming is a 400.' },
                  address: address,
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Contact created.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Contact' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/feedback': {
      post: {
        tags: ['Feedback'],
        operationId: 'submitFeedback',
        summary: 'Submit feedback or a bug report from the CLI.',
        description:
          '`haven feedback submit "<text>"` (#3597). User JWT only — no agent API key, no anonymous caller. Retention is 7 days; there is no reader route yet (the founders-only ops console read is #3602). The backend re-runs the CLI\'s own secret-check layers 1 (labelled secrets), 3 (key-backed-address derivation, against this database) and 4 (recovery phrases) before writing, and refuses with `text_refused` + a `reason` when one matches — the CLI\'s own check already refuses before sending, so this is the backstop for a caller that bypasses it.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['text'],
                properties: {
                  text: { type: 'string', minLength: 1, maxLength: 4000 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Stored. The response never echoes the text back.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Feedback' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/contacts/{id}': {
      put: {
        tags: ['Contacts'],
        operationId: 'renameContact',
        summary: 'Rename an address-book entry.',
        description: 'Only the name is mutable; an address is never re-pointed under an existing name. To point a name at a different address, delete and re-create.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: uuid },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string', minLength: 1 } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Updated contact.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Contact' } } },
          },
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
      delete: {
        tags: ['Contacts'],
        operationId: 'deleteContact',
        summary: 'Delete an address-book entry.',
        description:
          'Hard delete of a label, not of history: transactions to that address remain, and simply stop rendering a name. A contact belonging to another user is a 404, never a 403 — the route does not confirm that an id exists.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: uuid },
        ],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Deleted.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success'],
                  properties: { success: { type: 'boolean' } },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/catalog': {
      get: {
        tags: ['Catalog'],
        operationId: 'listCatalog',
        summary: 'List payable services agents can discover and pay.',
        description:
          'Read-only discovery surface. One source of truth consumed by both the dashboard catalog page and the haven_discover_tools MCP tool. ' +
          'Each entry names its provenance in `source` (operator-curated `operator`, self-submitted `ingestion`, or seller-asserted `bazaar`) and is periodically re-verified against the live merchant 402 challenge. A self-submitted entry is an MCP endpoint (`protocol: "mcp"`) or, since #5249, a plain-HTTP x402 one (`protocol: "http"`): the latter carries the call Haven\'s probe made (`resource_url`, `http_method`, `body_example`) and the `network` the merchant is paid on, never a price, and is listed to an agent only on the agent\'s own chain and to any other reader only on the chains this deployment lists. Category matching is case-insensitive and every whitespace-separated search word must match the product name, description, or category. Blank search is rejected after trimming, non-empty search is capped at 120 characters, and searches with more than 8 words return 400; nothing here creates payments or signatures. **What `active` means, exactly (#1669):** verification exercises the 402 CHALLENGE only, so `active` says the merchant answers — it cannot say the merchant settles. One deliberate consequence is in the catalog on purpose: entries with `category: \'test-fixture\'` simulate failure modes (today, a stranded-funds simulator whose funding leg succeeds but which never settles); their name and description say so plainly. Since #3078 every entry carries its `merchant`, and `merchant.is_test_merchant` is the structural signal a pre-filtering client should use (the Haven demo store and the stranded-funds fixture both carry it); the `test-fixture` category remains as data but is no longer the documented signal.',
        security: [{ AgentApiKey: [] }, { DashboardJwt: [] }],
        parameters: [
          { name: 'category', in: 'query', schema: { type: 'string' } },
          {
            name: 'search',
            in: 'query',
            schema: { type: 'string', minLength: 1, maxLength: 120 },
            description:
              'Whitespace is trimmed/collapsed. Every word must match the product name, description, or category. Blank search after trimming returns 400; searches over 8 words also return 400.',
          },
          { name: 'rail', in: 'query', schema: { type: 'string', enum: ['x402', 'mpp'] } },
        ],
        responses: {
          '200': {
            description: 'Catalog entries.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['entries'],
                  properties: {
                    entries: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/CatalogEntry' },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '403': agentAuthForbidden,
        },
      },
    },
    '/catalog/submit': {
      post: {
        tags: ['Catalog'],
        operationId: 'submitCatalogEntry',
        summary: 'Submit a payable x402 endpoint (an MCP server or a plain-HTTP merchant) for verification and listing.',
        description:
          'Public, unauthenticated self-service submission (epic #1717). Writes a queue row only and returns a `verify_token`; the request path makes **no outbound request of any kind** — nothing here probes, signs, or pays. The seller proves domain control (well-known token / DNS TXT) and a leader-locked, SSRF-hardened, read-only probe watches a real 402 challenge before anything is listed. The probe first walks the endpoint as an MCP server; when the answer to `initialize` is not an MCP one (a non-200, or a 200 that is not a JSON-RPC result), it reads the merchant\'s own document at `https://<host>/.well-known/x402` (whatever path `resource_url` carries) and sends one unpaid request to the first product it can call from that document (#5249). Either way it sends no payment. Listed means domain-controlled AND verified-payable, and verification exercises the 402 challenge only, never settlement. Submitting a host that already has a pending/active submission is a no-op returning the same id. A flood is bound by a per-IP rate limit and a capped pending queue (429), and the request body is capped at 8 KB (413). `resource_url` must be https and must NOT carry embedded credentials (`https://user:pass@host/`) — those are refused (400) rather than stored, so nothing downstream can replay them. A queued row is inert: it confers no listing and no standing until domain control and a live 402 challenge have both been observed. Money-path: none; no payment, signature, or authority change.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CatalogSubmitRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Submission accepted (or an existing pending submission for the same host).',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CatalogSubmissionAccepted' },
              },
            },
          },
          '400': errorResponse,
          '413': errorResponse,
          '429': errorResponse,
        },
      },
    },
    '/catalog/submit/{id}': {
      get: {
        tags: ['Catalog'],
        operationId: 'getCatalogSubmissionStatus',
        summary: 'Public status of a catalogue submission (#1715).',
        description:
          'Coarse current state plus, while the domain-ownership proof is still valid, the exact well-known / DNS-TXT proof instructions. Deliberately minimal: the `verify_token` is never returned (it is a credential minted once at creation), and failures surface only as the coarse `failed` status — the granular SSRF/ownership reasons stay in server logs so this cannot become an internal-DNS oracle. 404 for an unknown id.',
        security: [],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'Submission status.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CatalogSubmissionStatus' },
              },
            },
          },
          '404': errorResponse,
        },
      },
    },
    '/catalog/{id}': {
      get: {
        tags: ['Catalog'],
        operationId: 'getCatalogEntry',
        summary: 'Fetch one catalog entry.',
        description:
          'One entry by id, under the same chain scope as the listing. An operator or Bazaar entry: an agent gets it on its own chain, any other reader on the chains this deployment lists. A self-submitted MCP entry: non-agent readers only. A self-submitted plain-HTTP entry (#5249): an agent on the entry\'s network, or a non-agent reader when this deployment lists that network. 404 otherwise.',
        security: [{ AgentApiKey: [] }, { DashboardJwt: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          // #1464: a malformed uuid in the path is a 400 (central 22P02
          // mapping in infra/http-error-handler.ts), not a 500.
          '400': errorResponse,
          '200': {
            description: 'Catalog entry.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CatalogEntry' },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
        },
      },
    },
    '/merchant-services': {
      post: {
        tags: ['Dashboard'],
        operationId: 'turnOnMerchantServices',
        summary: 'Turn merchant services on: record the setting and create the merchant account.',
        description:
          'One request, one transaction (#4895, epic #4885). Records the per-user setting, creates a dedicated account through the SAME create-additional path the New account dialog uses (the owner passkey is copied SERVER-SIDE from `source_account_id`; the server receives no passkey assertion and the session is the authentication), and marks that account as the merchant account. The request names NO account to mark — the account is the one this request creates, and a body carrying any other property is refused by this schema (`additionalProperties: false`). The account is created with the name "Sales", set on the server (the owner can rename it later), is never the default, has no agents or budgets, and counts toward the existing per-network account limit. There is ONE merchant account per user, enforced by a partial unique index on the marker; the network chosen when merchant services are first turned on is permanent for the pilot, so a turn-on naming a different chain is refused with `MERCHANT_ACCOUNT_ON_OTHER_NETWORK`. The three body fields are required the FIRST time, when the account is created (`MERCHANT_SETUP_DETAILS_REQUIRED` names the missing ones), and none is needed once the merchant account exists: turning merchant services back on sends no body, or an empty one. A repeat, a retry or a second tab answers the existing account (200) instead of creating a second one: the route derives its idempotency key in the `merchant-service:` namespace, which `POST /accounts/hybrid` refuses from clients.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          // Not required: turning merchant services back on, with the
          // merchant account already there, sends no body.
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                // No `required`: the three fields are required by the handler
                // only when there is no merchant account yet.
                additionalProperties: false,
                properties: {
                  chain_id: {
                    type: 'integer',
                    description:
                      'The network the merchant account is created on. Required the first time; permanent for the pilot once merchant services are on. Optional afterwards, and refused with MERCHANT_ACCOUNT_ON_OTHER_NETWORK when it differs from the merchant account\'s network.',
                  },
                  source_account_id: {
                    type: 'string',
                    format: 'uuid',
                    description:
                      'An account the caller owns. The merchant account\'s owner passkey is copied from this row\'s stored signer set. Required the first time; not read once the merchant account exists.',
                  },
                  key_id: {
                    type: 'string',
                    description:
                      'The WebAuthn credential the user authenticated with. Must be a passkey on the source account; the merchant account derives from it alone. Required the first time; not read once the merchant account exists.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Merchant services are on and this request created the merchant account.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantServicesState' } } },
          },
          '200': {
            description:
              'Merchant services are on and the caller already had a merchant account — turning merchant services back on, a repeat, a retry, or the second tab. `created` is false.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantServicesState' } } },
          },
          '400': {
            ...errorResponse,
            description:
              'There is no merchant account yet and the request left out a field it needs (error_code MERCHANT_SETUP_DETAILS_REQUIRED, with `missing`), or the network is not served by the delegation rail (error_code UNSUPPORTED_NETWORK, with `supported`).',
          },
          '401': errorResponse,
          '404': {
            ...errorResponse,
            description: 'The named source account is not an account the caller owns: error_code SOURCE_ACCOUNT_NOT_FOUND.',
          },
          '409': {
            ...errorResponse,
            description:
              'The caller already has a merchant account on a DIFFERENT network (error_code MERCHANT_ACCOUNT_ON_OTHER_NETWORK, with the existing `chain_id`), the derived idempotency key belongs to an account with a different chain or passkey (error_code IDEMPOTENCY_KEY_REUSED), or the derived address is already registered, or the account already under the derived key is the caller\'s default account and cannot be marked (error_code MERCHANT_ACCOUNT_ALREADY_REGISTERED).',
          },
          '422': {
            ...errorResponse,
            description:
              'The source account has no passkey to copy (SOURCE_HAS_NO_PASSKEY), the key_id is not one of its passkeys (KEY_NOT_ON_SOURCE), or the per-user per-chain account cap is reached (ACCOUNT_CAP_REACHED).',
          },
          '502': {
            ...errorResponse,
            description: 'The account address could not be derived: error_code MERCHANT_ACCOUNT_ADDRESS_UNAVAILABLE.',
          },
        },
      },
      delete: {
        tags: ['Dashboard'],
        operationId: 'turnOffMerchantServices',
        summary: 'Turn merchant services off.',
        description:
          'Records the setting as off and KEEPS the merchant account and its history (#4895). The account is not unlinked and the marker stays, so turning merchant services back on reuses the same account. Idempotent: turning off when it was never on answers the same body.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Merchant services are off. `merchant_account` is the account that will be reused, or null.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantServicesState' } } },
          },
          '401': errorResponse,
        },
      },
      get: {
        tags: ['Dashboard'],
        operationId: 'getMerchantServices',
        summary: 'Read the merchant-services setting and the merchant account.',
        description:
          'The dashboard read (#4895): the setting and the merchant account in one authenticated call. Both reads are scoped to the caller, so another user\'s setting is never returned. `enabled` is false and `merchant_account` is null for a user who never turned merchant services on.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The caller\'s merchant-services state.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantServicesState' } } },
          },
          '401': errorResponse,
        },
      },
    },
    '/merchant-keys': {
      post: {
        tags: ['Dashboard'],
        operationId: 'createMerchantKey',
        summary: 'Create a receive-only Sales key for the merchant account.',
        description:
          'Mints a merchant key (`sk_merchant_…`) bound to the caller\'s merchant account (#4896, epic #4885). The secret is returned by THIS call only: only its SHA-256 hash and its display prefix are stored, and no later read can produce it. The request carries no body — the account is the caller\'s merchant account, never one named by the caller, so a key cannot be minted for another account, including the same user\'s other accounts. With no merchant account yet the route refuses with `MERCHANT_ACCOUNT_REQUIRED` (409) rather than minting a credential that could never authenticate. The key authenticates only the merchant routes (sales ingest, #4897); it is refused at every agent, payment and dashboard route, and it cannot move funds, sign, or change signers, budgets or agents.',
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {},
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'The key was created. `secret` is returned here and never again.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CreatedMerchantKey' } } },
          },
          '401': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'The caller has no merchant account yet: error_code MERCHANT_ACCOUNT_REQUIRED. Turn merchant services on first.',
          },
        },
      },
      get: {
        tags: ['Dashboard'],
        operationId: 'listMerchantKeys',
        summary: 'List the merchant account\'s Sales keys by prefix.',
        description:
          'The caller\'s keys, newest first (#4896). Returns the display prefix only — never the secret, never the hash — plus who created each key and when, who revoked it and when, and when it was last used to make an accepted request. Revoked keys stay in the list with their revocation time.',
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The caller\'s Sales keys.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantKeyListResponse' } } },
          },
          '401': errorResponse,
        },
      },
    },
    '/merchant-keys/{id}': {
      delete: {
        tags: ['Dashboard'],
        operationId: 'revokeMerchantKey',
        summary: 'Revoke a Sales key.',
        description:
          'Records who revoked the key and when, and the key is refused on the next request (#4896). Idempotent: revoking an already-revoked key answers the row unchanged, so a retry cannot rewrite `revoked_by` / `revoked_at`. A key that is not the caller\'s answers 404 — never 403 — so the URL does not confirm another user\'s key exists.',
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'The key, revoked (or already revoked).',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantKey' } } },
          },
          '401': errorResponse,
          '404': {
            ...errorResponse,
            description: 'No such key of the caller\'s: error_code MERCHANT_KEY_NOT_FOUND.',
          },
        },
      },
    },
    '/merchant-catalogue': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getMerchantCatalogue',
        summary: "Read the merchant account's catalogue and the last read.",
        description:
          "The catalogue as the owner's screens read it (#4899, epic #4885): the deployment address, the outcome of the last read, a mismatch if the document is not this account's deployment, and the product list. Scoped to the caller's merchant account, so another user's catalogue is never returned. A user with no merchant account, or one who has not saved an address, gets `deployment_url: null`, `last_read_status: 'never'` and an empty list. Read-only: nothing here charges a price, creates a sale or names a recipient.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: "The caller's merchant catalogue.",
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantCatalogueState' } } },
          },
          '401': errorResponse,
        },
      },
    },
    '/merchant-catalogue/deployment': {
      put: {
        tags: ['Dashboard'],
        operationId: 'saveMerchantCatalogueDeployment',
        summary: "Save the kit deployment's address and read its discovery document.",
        description:
          "Stores the public address of the owner's kit deployment for the merchant account and reads `/.well-known/x402` from it immediately, so the answer to the save is the catalogue the document produced (#4899, epic #4885). The address is stored as the deployment's ORIGIN — path, query and fragment are dropped — because the kit serves the discovery document at `/.well-known/x402` and nowhere else, so the read is always `<origin>/.well-known/x402` and a pasted path cannot become the path Haven reads. The address is checked by the outbound guard's own policy before it is stored — https only, default port, no embedded credentials, no IP literal, no locally-bound name — and refused with `MERCHANT_CATALOGUE_URL_REFUSED` and the guard's `reason`; the read itself refuses a host that resolves into private or local space and a redirect that leaves the host. A read that fails does not fail the save: the address is stored, the outcome is recorded in `last_read_status`, and the last good product list stays in place. A CHANGED address retires the list the old one produced (its products are marked no longer offered, not deleted, so past sales keep their names). The product list is stored in its own table, never `merchant_catalog`.",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['deployment_url'],
                additionalProperties: false,
                properties: {
                  deployment_url: {
                    type: 'string',
                    format: 'uri',
                    description:
                      "The public address of the kit deployment, e.g. `https://api.example.com`. https only, default port, no credentials. Stored as the deployment's ORIGIN: a path, query or fragment is dropped, and the read is always `<origin>/.well-known/x402`.",
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The address is saved and the catalogue is the result of reading it.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantCatalogueState' } } },
          },
          '400': {
            ...errorResponse,
            description:
              'The address is not one Haven reads: error_code MERCHANT_CATALOGUE_URL_REFUSED, with the guard\'s `reason` (invalid_url, scheme_not_https, embedded_credentials, non_default_port, host_not_public).',
          },
          '401': errorResponse,
          '409': {
            ...errorResponse,
            description: 'The caller has no merchant account yet: error_code MERCHANT_ACCOUNT_REQUIRED. Turn merchant services on first.',
          },
        },
      },
    },
    '/merchant-catalogue/refresh': {
      post: {
        tags: ['Dashboard'],
        operationId: 'refreshMerchantCatalogue',
        summary: 'Read the deployment again, on request.',
        description:
          "Reads the saved deployment's discovery document again and answers the catalogue (#4899, epic #4885). The scheduled refresh reads every configured deployment every 15 minutes (`background-jobs.ts`), so this is the owner's \"read it now\". A failed read records its outcome and leaves the last good list in place; a document whose receiving address or network is not this account's is recorded as a mismatch and its products are not used. The request carries no body.",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { type: 'object', additionalProperties: false, properties: {} },
            },
          },
        },
        responses: {
          '200': {
            description: 'The catalogue after the read.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantCatalogueState' } } },
          },
          '401': errorResponse,
          '409': {
            ...errorResponse,
            description:
              'No merchant account (error_code MERCHANT_ACCOUNT_REQUIRED), or no deployment address saved yet (error_code MERCHANT_CATALOGUE_NOT_CONFIGURED).',
          },
        },
      },
    },
    '/merchant/sales': {
      post: {
        tags: ['Merchant'],
        operationId: 'ingestMerchantSale',
        summary: 'Report a sale: one record, accepted only against a transfer Haven read from the chain.',
        description:
          'The merchant key\'s one write (#4897, epic #4885). The body is the sale record of `docs/architecture/12-merchant-kit.md` section 5. Haven reads the transaction itself and stores the sale only when it finds a USDC transfer into the key\'s account; the account comes from the key and nowhere else. `amount` and `payer` are validated and stored nowhere: the sale\'s amount, payer, token and time are copied from the chain read, so a record that states a different amount changes nothing. When one transaction carries several USDC transfers into the account the record attaches to the transaction as a whole: its amount is the sum of the transfers that do not come from the owner\'s own addresses, and its payer is the single sender when all transfers share one, else "several payers". One record per transaction per account: an identical resend answers 200 with the stored sale and writes nothing, a different record for the same transaction answers 409 and the first stands. The retry answer (425 `transaction_not_visible`) is distinct from every refusal: the receipt is not found yet or has fewer than 3 confirmations, so the same record may be sent again after `Retry-After` seconds. A transaction that paid another Haven account and one that paid nobody get the same 422, so a key cannot test whether a hash paid another account. Every refusal carries `error` and `error_code` with the same machine-readable code, and `message` in words. Stripe-held sales (#4952, dev and Stripe sandbox only): when the transaction pays the key\'s account nothing, a USDC transfer to an address the owner registered to the account, active at the transfer\'s block time, is accepted as a sale with `held_by` `stripe` and `receiving_address` from the registry; no transfer is indexed and no balance moves. When legs go to several registered addresses, only the legs to the first one by log index count, so the row\'s address and amount agree.',
        security: [{ MerchantApiKey: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSaleRecord' } } },
        },
        responses: {
          '200': {
            description: 'An identical resend: the sale already stored for this transaction. Nothing was written.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSale' } } },
          },
          '201': {
            description: 'A new sale was stored.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSale' } } },
          },
          '400': {
            ...errorResponse,
            description: 'The record is malformed, or `version` is not 1: error `unsupported_record_version` (version 1 is the only version).',
          },
          '401': { ...errorResponse, description: 'Missing, invalid or revoked merchant key.' },
          '403': { ...errorResponse, description: 'Merchant services are turned off for the key\'s account: error_code MERCHANT_SERVICES_OFF.' },
          '409': {
            ...errorResponse,
            description: 'error `sale_record_conflict`: this transaction already has a different sale record on the account, and the first stands. Also answered, with a message saying so, when the account\'s record for the transaction changed while this one was being written.',
          },
          '422': {
            ...errorResponse,
            description: 'Refused, not retryable. error `chain_mismatch`: `chain` is not the key account\'s network. error `no_payment_to_account`: the transaction is confirmed and has no USDC transfer into the key\'s account or into a deposit address registered to it and active at the transfer\'s block time (the same answer whether it paid another Haven account, an address registered to another account, an unregistered address, or nobody). A transfer to a registered deposit address sent only from the owner\'s own addresses is the owner moving money into Stripe, not a sale, and gets the same answer.',
          },
          '425': {
            description: 'error `transaction_not_visible`: the retry answer. The receipt is not found yet, or has fewer than 3 confirmations. Send the same record again after `Retry-After` seconds. It is the only 4xx answer a reporter retries.',
            headers: {
              'Retry-After': { description: 'Seconds to wait before sending the record again.', schema: { type: 'integer' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['error', 'error_code', 'message', 'retry_after_seconds'],
                  properties: {
                    error: { type: 'string', enum: ['transaction_not_visible'] },
                    error_code: { type: 'string', enum: ['transaction_not_visible'] },
                    message: { type: 'string' },
                    retry_after_seconds: { type: 'integer' },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '429': { ...errorResponse, description: 'Rate limited: 120/min per merchant key.' },
          '503': { ...errorResponse, description: 'error `chain_unavailable`: the chain could not be read; nothing was stored. Retry.' },
        },
      },
    },
    '/merchant-sales/summary': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getMerchantSalesSummary',
        summary: "The merchant account's sales for one period: totals and breakdowns.",
        description:
          "The owner's totals for the Sales page (#4897, epic #4885). Day boundaries are UTC: `from` and `to` are calendar days, both inclusive, so `from=2026-11-01&to=2026-11-30` is [2026-11-01T00:00Z, 2026-12-01T00:00Z); either may be omitted. EVERY figure is computed from all indexed transfers into the account, never from the receive balance or a match kind, and excludes zero-value transfers and transfers from the owner's own addresses. A transaction with a sale record counts once, with the sale's amount (its transfers are not added on top); a payment with no sale record is revenue `without_product`; a transaction paid only from the owner's own addresses is an `own_move` and is in no revenue figure. `own_moves` counts those account-held TRANSACTIONS (not transfers) and sums what moved, so it matches the `own_move` rows of the list (an own-only transfer to a Stripe deposit address is refused at ingest); an own transfer inside a mixed transaction is left out of revenue and is not counted there. `revenue_raw` is the sum of the sales and the payments without a product; `sales` counts sales; `average_sale_raw` is `revenue_raw` divided by `sales` plus `without_product.count`, the total over every payment counted (rounded down; 0 with none). `by_product` lists sales only, `by_payer` and `unattributed` partition the revenue payments by payer (a payment from several payers is `unattributed`), so by_product + without_product and by_payer + by_payer_other + unattributed each add up to `revenue_raw`; `by_day` names only days with revenue. Sales received at a registered Stripe deposit address (#4952) count in `revenue_raw`, `sales`, `by_product`, `by_payer` and `by_day` like any other sale, wherever the money landed (#4981); they are in no Haven balance. The split stays on the wire: `revenue_in_account_raw` plus `received_in_stripe.amount_raw` is `revenue_raw`, and each `by_day` row carries `in_stripe_raw`. A Stripe-held sale from several payers stores no individual payers, so it is `unattributed`. `without_product` and `own_moves` are about payments into the account and are unchanged by it. Breakdowns name the top 100 by amount and fold the rest into `*_other`; `by_payer[].last_paid_at` is the newest of that payer's revenue payments in the period, and each `by_day` row splits its sales by the products `by_product` names (the rest in `other_products_raw`) beside its `without_product_raw`. The filters (`kind`, `product_id`, `payer`, `q`, #4959) cut the same relation the list reads, so for one filter set every figure here agrees with the rows of `GET /merchant-sales/payments`; `revenue_in_account_raw`, `received_in_stripe` and `by_day[].in_stripe_raw` honour them too. A payer is one of the caller's contacts, one of the caller's own addresses, or a wallet; nothing says whether a wallet belongs to another Haven user or agent. Amounts are atomic USDC units (strings). With merchant services off or no merchant account the answer is the zero summary. Read-only.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: merchantSalesDay, description: 'First UTC day of the period, inclusive.' },
          { name: 'to', in: 'query', schema: merchantSalesDay, description: 'Last UTC day of the period, inclusive.' },
          ...merchantSalesFilterParams,
        ],
        responses: {
          '200': {
            description: 'The summary for the period.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSalesSummary' } } },
          },
          '400': { ...errorResponse, description: 'The period is malformed or `from` is after `to` (error_code INVALID_PERIOD), or a filter is malformed (error_code invalid_request).' },
          '401': errorResponse,
        },
      },
    },
    '/merchant-sales/facets': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getMerchantSalesFacets',
        summary: "The period's products and payers, for the Sales filters.",
        description:
          "Every product with a sale and every payer of the period (#4959), unfiltered and not capped, for the option lists of the Sales page's filters. A payer is every address the `payer` filter can match: the payer of each payment from one payer, and each transfer's payer of a payment from several payers. Products carry the label the reads show; payers are classified as in the other reads. Period as in `GET /merchant-sales/summary`. With merchant services off or no merchant account both lists are empty. Read-only.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: merchantSalesDay, description: 'First UTC day of the period, inclusive.' },
          { name: 'to', in: 'query', schema: merchantSalesDay, description: 'Last UTC day of the period, inclusive.' },
        ],
        responses: {
          '200': {
            description: "The period's products and payers.",
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSalesFacets' } } },
          },
          '400': { ...errorResponse, description: 'The period is malformed or `from` is after `to`: error_code INVALID_PERIOD.' },
          '401': errorResponse,
        },
      },
    },
    '/merchant-sales/payments': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listMerchantSalesPayments',
        summary: "The merchant account's payments, newest first, one row per transaction.",
        description:
          "The paged list for the Sales page (#4897, epic #4885): one row per transaction into the account, or per sale received at a registered Stripe deposit address (#4952), in the period (UTC days, both inclusive), newest first, keyset-paged on (block time, transaction hash) with an opaque `cursor`, never an offset. Default 50 rows, at most 200. Each row is a `sale`, a payment with `no_product`, or an `own_move` (a transfer between the owner's own accounts, in no revenue figure; its amount is what moved). `amount_raw` is the sale's amount, or the sum of the transaction's transfers that are not the owner's own for a payment with no sale record. `product_label` is the catalogue's name when the product id is known there, else the name in the record, else the product id. `receipt_number` and `vat_treatment` are the merchant's own statement, unchecked. `held_by` is `account` for a payment into the account and `stripe` for a sale received at a registered Stripe deposit address (#4952), which carries `receiving_address`, has no transfers of its own, and counts in the summary's revenue figures (#4981) though it is in no Haven balance. A transfer to a registered deposit address from the owner's own addresses only is refused at ingest, so it is never stored and never listed. `payer` is a contact, one of the caller's own addresses, or a wallet, and null when `several_payers`. Nothing says whether a wallet belongs to another Haven user or agent. The filters (`kind`, `product_id`, `payer`, `q`, #4959) are those of `GET /merchant-sales/summary`, and `total` counts the payments the filter set has in the period, every page included. With merchant services off or no merchant account the list is empty. The answer is read-only, but the read also starts a background refresh of the caller's own Sales account's index (#5012): at most once per 30 s per account, never awaited, so it never delays or changes this answer. A transfer it finds appears on the next read.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: merchantSalesDay, description: 'First UTC day of the period, inclusive.' },
          { name: 'to', in: 'query', schema: merchantSalesDay, description: 'Last UTC day of the period, inclusive.' },
          { name: 'cursor', in: 'query', schema: { type: 'string', maxLength: 256 }, description: "The previous page's `next_cursor`." },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 }, description: 'Rows per page. 50 when omitted; capped at 200.' },
          ...merchantSalesFilterParams,
        ],
        responses: {
          '200': {
            description: 'One page of payments.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSalesPaymentsPage' } } },
          },
          '400': { ...errorResponse, description: 'The period is malformed (INVALID_PERIOD), the cursor is not one this list issued (INVALID_CURSOR), or a filter is malformed (invalid_request).' },
          '401': errorResponse,
        },
      },
    },
    '/merchant-sales/payments/{txHash}': {
      get: {
        tags: ['Dashboard'],
        operationId: 'getMerchantSalesPayment',
        summary: 'One payment: its sale record fields and its transfer legs.',
        description:
          "One payment into the merchant account (#4897, epic #4885): the list row's fields, the merchant's reference, and the indexed transfers of the transaction (`log_index`, payer, amount; zero-value transfers are not listed). A Stripe-held sale has no indexed transfers: its chain facts come from the sale row, as one leg with a null `log_index`. 404 PAYMENT_NOT_FOUND when the account has no such payment, the same answer for a transaction that paid another account. Read-only.",
        security: [{ DashboardJwt: [] }],
        parameters: [merchantSalesTxHashParam],
        responses: {
          '200': {
            description: 'The payment.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantSalesPaymentDetail' } } },
          },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'No such payment on the account: error_code PAYMENT_NOT_FOUND.' },
        },
      },
    },
    '/merchant-sales/payments/{txHash}/record': {
      delete: {
        tags: ['Dashboard'],
        operationId: 'clearMerchantSaleRecord',
        summary: "Clear a payment's sale record.",
        description:
          "The owner clears a wrong sale record (#4897, epic #4885). The merchant's record is deleted; the payment stays, shown with no product, and a new record for the transaction is then accepted by `POST /merchant/sales`. A cleared Stripe-held sale has no transfers to remain, so it leaves the list entirely. Owner session only: a Sales key cannot call it, and it is on the device-login must-refuse list. Rate limited as a money-path write.",
        security: [{ DashboardJwt: [] }],
        parameters: [merchantSalesTxHashParam],
        responses: {
          '204': { description: 'The record was deleted.' },
          '401': errorResponse,
          '404': { ...errorResponse, description: 'The transaction has no sale record on the account: error_code SALE_RECORD_NOT_FOUND.' },
          '409': { ...errorResponse, description: 'Merchant services are off or there is no merchant account: error_code MERCHANT_ACCOUNT_REQUIRED.' },
          '429': errorResponse,
        },
      },
    },
    '/merchant-deposit-addresses': {
      get: {
        tags: ['Dashboard'],
        operationId: 'listMerchantDepositAddresses',
        summary: "The Sales account's registered Stripe deposit addresses, active and retired.",
        description:
          "The owner's registry of Stripe deposit addresses (#4952, epic #4886; dev and Stripe sandbox only, enforced per Sales account by #5028: a Sales account whose chain is not a testnet answers 403 `DEPOSIT_ADDRESSES_TESTNET_ONLY`). Every registration, active and retired, newest first. Each carries `verified: false` and a `verification` note: the screens render it as \"registered by you, not verified by Haven\", because the address is Stripe-controlled and Haven cannot check it is the owner's. A sale paid to an active registered address is stored as a Stripe-held sale and never counts in a Haven balance. With merchant services off or no merchant account the list is empty. Owner session only: a Sales key cannot call it. Read-only.",
        security: [{ DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'The registrations.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantDepositAddressList' } } },
          },
          '401': errorResponse,
          '403': {
            ...errorResponse,
            description: 'error_code DEPOSIT_ADDRESSES_TESTNET_ONLY: the Sales account is not on a test network.',
          },
        },
      },
      post: {
        tags: ['Dashboard'],
        operationId: 'registerMerchantDepositAddress',
        summary: 'Register a Stripe deposit address for the Sales account.',
        description:
          "The owner registers the address a payment processor receives on their behalf (#4952, epic #4886; dev and Stripe sandbox only, enforced per Sales account by #5028: a Sales account whose chain is not a testnet answers 403 `DEPOSIT_ADDRESSES_TESTNET_ONLY` and writes nothing). The chain is the Sales account's own. The registration is the owner's word: it is labelled \"registered by you, not verified by Haven\" (`verified: false`), and a proof of address ownership is required before any production use. Refused: `INVALID_DEPOSIT_ADDRESS` (400, not a 0x-prefixed 20-byte hex address); `DEPOSIT_ADDRESS_IS_OWN` (409, one of the owner's own smart accounts on any network, or a current or past delegate address of one of their agents); `DEPOSIT_ADDRESS_ALREADY_REGISTERED` (409, an active registration on any account on this chain); `MERCHANT_ACCOUNT_REQUIRED` (409, merchant services are off or there is no merchant account). A retired address can be registered again. Owner session only: a Sales key cannot call it, and it is on the device-login must-refuse list. Rate limited as a money-path write.",
        security: [{ DashboardJwt: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['address'],
                additionalProperties: false,
                properties: {
                  address: {
                    type: 'string',
                    maxLength: 100,
                    description: 'The deposit address: a 0x-prefixed 20-byte hex EVM address. Checked by the handler so a bad one answers INVALID_DEPOSIT_ADDRESS.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'The address is registered.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantDepositAddress' } } },
          },
          '400': { ...errorResponse, description: 'error_code INVALID_DEPOSIT_ADDRESS: not a valid EVM address.' },
          '401': errorResponse,
          '403': {
            ...errorResponse,
            description: 'error_code DEPOSIT_ADDRESSES_TESTNET_ONLY: the Sales account is not on a test network.',
          },
          '409': {
            ...errorResponse,
            description: 'error_code DEPOSIT_ADDRESS_IS_OWN, DEPOSIT_ADDRESS_ALREADY_REGISTERED, or MERCHANT_ACCOUNT_REQUIRED (merchant services off).',
          },
          '429': errorResponse,
        },
      },
    },
    '/merchant-deposit-addresses/{id}/retire': {
      post: {
        tags: ['Dashboard'],
        operationId: 'retireMerchantDepositAddress',
        summary: 'Retire a registered Stripe deposit address.',
        description:
          "The owner retires a registration (#4952, epic #4886; dev and Stripe sandbox only, enforced per Sales account by #5028: a Sales account whose chain is not a testnet answers 403 `DEPOSIT_ADDRESSES_TESTNET_ONLY` and writes nothing). `retired_at` is set and nothing is deleted: new sales stop being attributed to the address, and the sales already attributed stay. The address can be registered again afterwards, by this account or another. Owner session only, on the device-login must-refuse list, rate limited as a money-path write.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: 'The registration id.' },
        ],
        responses: {
          '200': {
            description: 'The registration, now retired.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MerchantDepositAddress' } } },
          },
          '401': errorResponse,
          '403': {
            ...errorResponse,
            description: 'error_code DEPOSIT_ADDRESSES_TESTNET_ONLY: the Sales account is not on a test network.',
          },
          '404': { ...errorResponse, description: 'No such registration on the account: error_code DEPOSIT_ADDRESS_NOT_FOUND.' },
          '409': { ...errorResponse, description: 'error_code DEPOSIT_ADDRESS_RETIRED (already retired) or MERCHANT_ACCOUNT_REQUIRED (merchant services off).' },
          '429': errorResponse,
        },
      },
    },
    '/merchants': {
      get: {
        tags: ['Catalog'],
        operationId: 'listMerchants',
        summary: 'List the marketplace\'s merchants.',
        description:
          'The sell side of the catalog (#3078, epic #3077): every live merchant with at least one non-delisted offer on a chain this deployment lists (HAVEN_MARKETPLACE_CHAIN_IDS, else HAVEN_DEPLOY_CHAIN_IDS, else every chain) or a verified self-submitted offer (an MCP one on any chain; a plain-HTTP one, #5249, only on a listed chain, and for an agent only on its own), ordered real merchants first, then test merchants. Readable without a credential, like `GET /catalog`. `coming_soon` prospects appear only for an authenticated dashboard user when HAVEN_MARKETPLACE_PROSPECTS is on and HAVEN_MARKETPLACE_CHAIN_IDS itself names a testnet chain (epic #3077 decision 14; the HAVEN_DEPLOY_CHAIN_IDS fallback never counts, so prod, whose list is 8453, cannot show them). Read-only; nothing here creates payments or signatures.',
        security: [{ AgentApiKey: [] }, { DashboardJwt: [] }],
        responses: {
          '200': {
            description: 'Merchants.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['merchants'],
                  properties: {
                    merchants: { type: 'array', items: { $ref: '#/components/schemas/Merchant' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
        },
      },
    },
    '/merchants/{slug}': {
      get: {
        tags: ['Catalog'],
        operationId: 'getMerchant',
        summary: 'One merchant and its offers.',
        description:
          'The merchant and its non-delisted offers on the chains this deployment lists (an agent: its own chain), plus its verified self-submitted offers (a plain-HTTP one, #5249, under that same chain scope; an MCP one on any chain). A credential-less caller gets the offers in the public catalog shape. 404 — never 403 — for an unknown slug, a live merchant with nothing to show on these chains, or a prospect the caller may not see (the URL must not confirm a prospect exists).',
        security: [{ AgentApiKey: [] }, { DashboardJwt: [] }],
        parameters: [
          { name: 'slug', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' } },
        ],
        responses: {
          '200': {
            description: 'Merchant and offers.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['merchant', 'funding', 'offers'],
                  properties: {
                    merchant: { $ref: '#/components/schemas/Merchant' },
                    funding: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/MerchantFundingTarget' },
                      description: 'Where the merchant is paid on each listed chain that has an active, verified x402 offer (#3331). Empty when none does.',
                    },
                    offers: { type: 'array', items: { $ref: '#/components/schemas/CatalogEntry' } },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '403': agentAuthForbidden,
          '404': errorResponse,
        },
      },
    },
    '/merchants/{slug}/budgets': {
      get: {
        tags: ['Catalog'],
        operationId: 'listMerchantBudgets',
        summary: "The dashboard user's merchant-locked budgets for one merchant.",
        description:
          "Every ACTIVE, unexpired budget delegation the user issued for this merchant (#3331) on an agent that is not revoked, with what is left this period — read from the ERC20PeriodTransferEnforcer's storage, the same read GET /allowances makes (remaining_is_from_chain false = that read failed and remaining_atomic is the full budget) — and the pin against the merchant's current verified payTo. Dashboard session only: an agent key gets 403. 404 for an unknown or non-live merchant.",
        security: [{ DashboardJwt: [] }],
        parameters: [
          { name: 'slug', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' } },
        ],
        responses: {
          '200': {
            description: 'Budgets, by agent name.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['budgets'],
                  properties: {
                    budgets: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: [
                          'agent_id', 'agent_name', 'chain_id', 'token_address', 'recipient_address',
                          'delegation_hash', 'budget_atomic', 'period_seconds', 'expires_at',
                          'remaining_atomic', 'remaining_is_from_chain', 'pin_status',
                        ],
                        properties: {
                          agent_id: { type: 'string', format: 'uuid' },
                          agent_name: { type: 'string' },
                          chain_id: { type: 'integer' },
                          token_address: { type: 'string', pattern: '^0x[0-9a-f]{40}$' },
                          recipient_address: { type: 'string', pattern: '^0x[0-9a-f]{40}$' },
                          delegation_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
                          budget_atomic: { type: 'string', pattern: '^[0-9]+$' },
                          period_seconds: { type: 'integer' },
                          expires_at: { type: 'string', pattern: '^[0-9]+$', description: 'Unix seconds as a string (BIGINT).' },
                          remaining_atomic: { type: 'string', pattern: '^[0-9]+$' },
                          remaining_is_from_chain: { type: 'boolean' },
                          pin_status: {
                            type: 'string',
                            enum: ['current', 'stale', 'unverified', 'not_erc7710'],
                            description: '`stale`: the merchant now names a different payTo (a rotation) — this budget pays only the old address, and payments to the new one use the open budget, if the agent has one. `unverified`: the merchant names no single payTo on that chain now (including a `shared` one). `not_erc7710`: the payTo still matches but not every offer there advertises ERC-7710, and a pinned budget pays only through ERC-7710.',
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      AgentApiKey: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'sk_agent_*',
        description: bearerIdentityDescription,
      },
      OpsJwt: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Ops console session token (#3509), issued by the GitHub sign-in to an allowlisted founder. Signed with its own secret and refused by every customer route; it is read authority over the ops console only, never payment authority.',
      },
      MerchantApiKey: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'sk_merchant_*',
        description: 'Receive-only Sales key (#4896). Authenticates the merchant routes and nothing else; it cannot move funds, sign, or change signers, budgets or agents.',
      },
      DashboardJwt: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Dashboard user session token. This authenticates the user for account-management endpoints; it is not agent payment authority.',
      },
      SetupToken: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Haven-Setup-Token',
        description: 'Short-lived setup token used before connector registration. The same token can also be supplied as setup_token in the JSON request body. Setup tokens authenticate setup only and cannot authorize payment.',
      },
    },
    parameters: {
      // #3303 (epic #3302): the client-version signal.
      HavenClient: {
        name: 'X-Haven-Client',
        in: 'header',
        required: false,
        // Deliberately unconstrained: a missing, malformed or unknown value is
        // treated as "no header" and never refused, so the spec must not
        // refuse one either.
        schema: { type: 'string' },
        description:
          'The calling published client and its version, `<package>/<version>` (for example ' +
          '`@haven_ai/mcp/0.4.0-alpha.0`). Every published Haven client sends it (the connector\'s read-only identity ' +
          'probe excepted). When the client is ' +
          'below the version this deployment recommends, any JSON-object response carries a ' +
          '`client_update` (`ClientUpdate`, `required: false`). Only below a minimum the deployment ' +
          'has explicitly set is it refused — 426 `client_outdated`, nothing written — and only at ' +
          'the payment-initiating routes (the signer: at sign-context). A missing or unparseable ' +
          'value, a package outside the five published ones, or a `0.0.0-dev.*` snapshot is never ' +
          'refused.',
      },
      AgentId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: uuid,
      },
      LabelId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: uuid,
      },
      OrganizationId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: uuid,
      },
      PaymentId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: uuid,
      },
      SetupId: {
        name: 'setupId',
        in: 'path',
        required: true,
        schema: uuid,
      },
    },
    schemas: {
      RefusalActivityEntry: refusalActivityEntry,
      ClientUpdate: {
        type: 'object',
        description:
          '#3303: the backend\'s update hint for an outdated published client. `required: true` ' +
          'means the client is below a minimum this deployment set and will be refused at its ' +
          'refusal points; `upgrade_command` is the command that starts the update, on this ' +
          'deployment\'s channel. For the connector-installed packages (signer, mcp, connect) it is ' +
          'the connector doctor (#3412): it works as pasted on an existing install and prints the ' +
          'exact `--doctor --repair` line to run next — a bare connector re-run is a setup command ' +
          'that stops at "Missing --setup" on an already set-up machine. #3799: on those packages ' +
          'the backend may append ` --name <slug>` (normalised from the calling agent\'s recorded ' +
          'MCP pair — a display aid, never identity), so an agent on a multi-agent machine can run ' +
          'one command. `/discovery`, `/.well-known/haven.json` and `/releases` keep the bare form.',
        required: ['package', 'current', 'recommended', 'min_version', 'required', 'upgrade_command', 'notes_url'],
        properties: {
          package: { type: 'string', examples: ['@haven_ai/mcp'] },
          current: { type: 'string', examples: ['0.4.0-alpha.0'] },
          recommended: { type: ['string', 'null'] },
          min_version: { type: ['string', 'null'] },
          required: { type: 'boolean' },
          upgrade_command: { type: 'string', examples: ['npx -y @haven_ai/connect@latest --doctor'] },
          notes_url: {
            type: ['string', 'null'],
            description: '#3304: the public release notes page. Nullable for clients built before it existed.',
          },
        },
        additionalProperties: false,
      },
      HybridAccountSigners: {
        type: 'object',
        description:
          "A hybrid account's signer set — the exact configuration the account address was derived from. Public key material plus per-credential enrollment time (#1679); nothing secret.",
        required: ['account_address', 'chain_id', 'owner_address', 'passkeys'],
        properties: {
          account_address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
          chain_id: { type: 'integer' },
          owner_address: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{40}$', description: 'Null for a pure-passkey account.' },
          passkeys: {
            type: 'array',
            items: {
              type: 'object',
              required: ['key_id', 'x', 'y', 'created_at'],
              properties: {
                key_id: { type: 'string' },
                x: { type: 'string' },
                y: { type: 'string' },
                created_at: {
                  type: ['string', 'null'],
                  format: 'date-time',
                  description:
                    'When this credential was enrolled (#1679) — the UI labels the row "Passkey · added {date}". Null only if the stored row is missing; clients fall back to ordinal "Passkey N" labels, never a platform name.',
                },
              },
            },
          },
        },
      },
      Delegation: {
        type: 'object',
        description:
          "One budget-delegation row (#828). start_date and expires_at are unix-second BIGINTs and arrive as digit STRINGS (node-postgres decodes int8 as string). The signed delegation object is never included here — the list is lifecycle metadata only.",
        required: [
          'id', 'chain_id', 'token_address', 'recipient_address', 'delegation_hash',
          'version', 'status', 'budget_atomic', 'period_seconds', 'start_date',
          'expires_at', 'created_at', 'merchant_id', 'merchant_slug', 'merchant_name', 'is_live',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          chain_id: { type: 'integer' },
          token_address: { type: 'string', pattern: '^0x[0-9a-f]{40}$', description: 'Stored lowercase (table CHECK).' },
          recipient_address: {
            type: ['string', 'null'],
            pattern: '^0x[0-9a-f]{40}$',
            description: 'Lowercase recipient pin, or null for an open budget.',
          },
          delegation_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
          version: { type: 'integer' },
          status: { type: 'string', enum: ['pending', 'active', 'replaced', 'revoked'] },
          budget_atomic: { type: 'string', pattern: '^[0-9]+$' },
          period_seconds: { type: 'integer' },
          start_date: { type: 'string', pattern: '^[0-9]+$', description: 'Unix seconds as a string (BIGINT).' },
          expires_at: { type: 'string', pattern: '^[0-9]+$', description: 'Unix seconds as a string (BIGINT).' },
          created_at: { type: 'string', format: 'date-time' },
          merchant_id: {
            anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }],
            description: 'The merchant a merchant-locked budget was issued for (#3331); null for every other row, and after that merchant is deleted.',
          },
          merchant_slug: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'That merchant\u2019s slug, or null.' },
          merchant_name: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'That merchant\u2019s display name, or null.' },
          is_live: {
            type: 'boolean',
            description: 'Derived server-side (#3922) from the budget-VIEW predicate: status active and expires_at in the future (the start date is NOT consulted, so a dormant future-start re-key row is live, as the budget views show it). pending, replaced and revoked rows are false.',
          },
          remaining_atomic: {
            anyOf: [{ type: 'string', pattern: '^[0-9]+$' }, { type: 'null' }],
            description: 'Atomic units the on-chain caveat enforcer will still allow this period, read for LIVE rows (`is_live`, #3923) — present ONLY on GET /agents/{id}/delegations?include=remaining (#3693); the key is absent entirely without the parameter. When remaining_from_chain is false the read failed and this is the full budget. null for non-live rows (an expired active one included) when included.',
          },
          remaining_from_chain: {
            anyOf: [{ type: 'boolean' }, { type: 'null' }],
            description: 'Present ONLY on GET /agents/{id}/delegations?include=remaining (#3693); the key is absent entirely without the parameter. False means the on-chain read failed and remaining_atomic is the budget, exactly as readRemainingBudget reports it. null for non-live rows (an expired active one included) when included.',
          },
          period_end: {
            anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
            description: 'Present ONLY on GET /agents/{id}/delegations?include=remaining (#3693); the key is absent entirely without the parameter. When the current period refills (ISO 8601), computed the same way as the analytics budget views. Still the PERIOD boundary when the delegation expires earlier — the row expires_at then shows the earlier expiry. null for non-live rows (an expired active one included) when included.',
          },
        },
      },
      /**
       * #3331: where a merchant is paid on one chain.
       */
      MerchantFundingTarget: {
        type: 'object',
        required: ['network', 'chain_id', 'pay_to', 'pay_to_status', 'erc7710'],
        properties: {
          network: { type: 'string', description: 'CAIP-2, e.g. "eip155:84532".' },
          chain_id: { type: 'integer' },
          pay_to: {
            anyOf: [{ type: 'string', pattern: '^0x[0-9a-f]{40}$' }, { type: 'null' }],
            description: 'The lowercased payTo every active, verified x402 offer of the merchant on this network names — non-null only when pay_to_status is `verified`. A merchant-locked budget pins its recipient here.',
          },
          pay_to_status: {
            type: 'string',
            enum: ['verified', 'conflicting', 'unstated', 'shared'],
            description: '`conflicting`: two offers name different addresses. `unstated`: some offer names none (not yet probed, or its challenge carries none). `shared`: another merchant\u2019s non-delisted offer on this network names the same address, so a pin would pay that merchant too. Only `verified` can be pinned to.',
          },
          erc7710: {
            type: 'boolean',
            description: 'Every one of those offers advertises the ERC-7710 transfer method — the rail a pinned budget pays through. False: payments to this merchant use the open budget, so no merchant-locked budget is offered.',
          },
        },
      },
      /**
       * #3329: one task budget — a short-lived, self-delegated CHILD of an
       * agent's budget delegation, scoped to one task. `is_expired` is
       * DERIVED (`expires_at <= now`), never a stored status.
       */
      TaskBudget: {
        type: 'object',
        required: [
          'id', 'agent_id', 'chain_id', 'token_address', 'recipient_address',
          'parent_delegation_hash', 'delegation_hash', 'label', 'max_atomic',
          'status', 'expires_at', 'is_expired', 'is_live', 'created_at', 'opened_at',
          'closed_at', 'close_tx_hash',
        ],
        properties: {
          id: uuid,
          agent_id: uuid,
          chain_id: { type: 'integer' },
          token_address: { type: 'string', pattern: '^0x[0-9a-f]{40}$', description: 'Stored lowercase.' },
          recipient_address: {
            type: ['string', 'null'],
            pattern: '^0x[0-9a-f]{40}$',
            description: 'Lowercase recipient pin, or null when this task budget carries none.',
          },
          parent_delegation_hash: delegationHash,
          delegation_hash: { ...delegationHash, description: "This task budget's own child delegation hash." },
          label: { type: ['string', 'null'], maxLength: 120 },
          max_atomic: { type: 'string', pattern: '^[0-9]+$' },
          // #3501: present ONLY on GET reads (list + one) of an OPEN budget —
          // the budget-visibility surface an agent polls before its next
          // payment. Null on a failed chain read; the full cap is NEVER
          // reported as remaining.
          spent_atomic: {
            type: ['string', 'null'],
            pattern: '^[0-9]+$',
            description:
              "What has been transferred through this child so far, read live from the ERC20TransferAmountEnforcer's spentMap for this delegation hash — the same authority the chain applies at redemption. Present on GET reads of an open task budget only; null when the on-chain read failed (a warning is logged server-side). Absent on responses that did not read the chain.",
          },
          remaining_atomic: {
            type: ['string', 'null'],
            pattern: '^[0-9]+$',
            description:
              'max_atomic minus spent_atomic, clamped at zero — what the chain will still allow through this child. Never fabricated: a failed read reports null, never the full cap.',
          },
          spent_display: {
            type: ['string', 'null'],
            description:
              'Human form of spent_atomic ("0.001 USDC"), derived server-side from the chain registry. Null exactly when spent_atomic is null; an unknown token renders the atomic figure explicitly labelled.',
          },
          remaining_display: {
            type: ['string', 'null'],
            description: 'Human form of remaining_atomic. Null exactly when remaining_atomic is null.',
          },
          remaining_is_from_chain: {
            type: 'boolean',
            description:
              'Provenance of remaining_atomic (#1319-style honesty flag): true when it came from the live enforcer read, false when that read failed (spent_atomic and remaining_atomic are then null). Present only where the read was attempted.',
          },
          status: { type: 'string', enum: ['pending', 'open', 'closing', 'closed'] },
          expires_at: { type: 'integer', description: 'Unix seconds.' },
          is_expired: { type: 'boolean', description: 'Derived: expires_at <= now.' },
          is_live: { type: 'boolean', description: 'Derived server-side (#3922): the row passes the live filter — status pending/open/closing and not expired, exactly the rows `?status=live` returns. Clients read this instead of recomputing from status and expires_at.' },
          created_at: { type: 'string', format: 'date-time' },
          opened_at: { type: ['string', 'null'], format: 'date-time' },
          closed_at: { type: ['string', 'null'], format: 'date-time' },
          close_tx_hash: { type: ['string', 'null'] },
        },
      },
      /**
       * #3330: one row of a sub-budget tree — either A's self-delegated
       * PARENT-CHILD (`parent_sub_budget_id: null`) or B's GRANT nested under
       * one (`parent_sub_budget_id` naming it). `toWire` in
       * `routes/agent-sub-budgets.ts` selects exactly these columns.
       */
      SubBudget: {
        type: 'object',
        required: [
          'id', 'agent_id', 'parent_agent_id', 'parent_sub_budget_id', 'chain_id',
          'token_address', 'recipient_address', 'parent_delegation_hash',
          'delegation_hash', 'label', 'period_amount_atomic', 'status',
          'expires_at', 'is_expired', 'is_live', 'created_at', 'opened_at', 'closed_at',
          'close_tx_hash',
        ],
        properties: {
          id: uuid,
          agent_id: uuid,
          parent_agent_id: uuid,
          parent_sub_budget_id: { anyOf: [uuid, { type: 'null' }] },
          chain_id: { type: 'integer' },
          token_address: { type: 'string', pattern: '^0x[0-9a-f]{40}$', description: 'Stored lowercase.' },
          recipient_address: {
            type: ['string', 'null'],
            pattern: '^0x[0-9a-f]{40}$',
            description: 'Lowercase recipient pin, or null when this sub-budget carries none.',
          },
          parent_delegation_hash: delegationHash,
          delegation_hash: { ...delegationHash, description: "This sub-budget's own child delegation hash." },
          label: { type: ['string', 'null'], maxLength: 120 },
          period_amount_atomic: { type: 'string', pattern: '^[0-9]+$' },
          status: { type: 'string', enum: ['pending', 'open', 'closing', 'closed'] },
          expires_at: { type: 'integer', description: 'Unix seconds.' },
          is_expired: { type: 'boolean', description: 'Derived: expires_at <= now.' },
          is_live: { type: 'boolean', description: 'Derived server-side (#3922): the row is an OPEN sub-budget inside its spend window (status open and not expired). A pending, closing, closed or expired row is false.' },
          created_at: { type: 'string', format: 'date-time' },
          opened_at: { type: ['string', 'null'], format: 'date-time' },
          closed_at: { type: ['string', 'null'], format: 'date-time' },
          close_tx_hash: { type: ['string', 'null'] },
        },
      },
      /**
       * #3330: one parent→child tree from `GET /agents/{id}/sub-budgets/tree`
       * — A's parent-child narrowing with B's grants nested under it. Named
       * here (not hand-written in the hook) so the frontend imports the wire
       * shape instead of restating it (#1447 wire-type gauge).
       */
      SubBudgetTree: {
        type: 'object',
        description:
          "One parent→child tree (#3330): the delegating agent's parent-child narrowing with its grants nested.",
        required: ['parent_child_sub_budget', 'grants'],
        properties: {
          parent_child_sub_budget: { $ref: '#/components/schemas/SubBudget' },
          grants: { type: 'array', items: { $ref: '#/components/schemas/SubBudget' } },
        },
        additionalProperties: false,
      },
      /**
       * #1446: an address-book label. `LIST_CONTACTS_FOR_USER_SQL` and both
       * RETURNING clauses in `infra/repositories/contacts.ts` select exactly
       * these five columns, so every one is required.
       */
      Contact: {
        type: 'object',
        required: ['id', 'name', 'address', 'created_at', 'updated_at'],
        properties: {
          id: uuid,
          name: { type: 'string' },
          address: address,
          created_at: isoDateTime,
          updated_at: isoDateTime,
        },
        additionalProperties: false,
      },
      Feedback: {
        type: 'object',
        required: ['id', 'created_at', 'expires_at'],
        properties: {
          id: uuid,
          created_at: isoDateTime,
          expires_at: { ...isoDateTime, description: 'Retention is 7 days from `created_at` (#3597).' },
        },
        additionalProperties: false,
      },
      AttentionDismissal: {
        type: 'object',
        description:
          'One server-saved "Needs attention" dismissal or acknowledgement. Permanent dismissals (#3813): `no-backup` rows carry `account_id` (per account), `needs-setup` rows carry `agent_id` (per agent within its account). Acknowledgements (#4324): `budget-reached`, `budget-usage`, `budget-scope` and `payments-failed` carry `agent_id`; `haven-paused` and the unattributed `payments-failed` carry neither id. An acknowledged item comes back when an event of its kind is newer than `acknowledged_at` (`budget-usage`: when the budget\u2019s period has moved past `acknowledged_period_end`). There is no undismiss.',
        required: ['id', 'item_kind', 'account_id', 'agent_id', 'created_at', 'acknowledged_at', 'acknowledged_period_end'],
        properties: {
          id: uuid,
          item_kind: {
            type: 'string',
            enum: ['no-backup', 'needs-setup', 'budget-reached', 'budget-usage', 'budget-scope', 'haven-paused', 'payments-failed'],
          },
          account_id: { ...uuid, nullable: true, description: 'Set on `no-backup` rows; null otherwise.' },
          agent_id: { ...uuid, nullable: true, description: 'Set on per-agent rows (`needs-setup`, `budget-reached`, `budget-usage`, `budget-scope`, an attributed `payments-failed`); null otherwise.' },
          created_at: isoDateTime,
          acknowledged_at: { ...isoDateTime, description: '#4324 — when the user last dismissed or acknowledged the item. Re-acknowledging moves it forward; for the permanent kinds it is the first dismissal\u2019s time.' },
          acknowledged_period_end: { ...isoDateTime, nullable: true, description: '#4324 — `budget-usage` only: the firing budget\u2019s `period_end` when it was acknowledged. Null on every other kind.' },
        },
        additionalProperties: false,
      },
      AttentionDismissalsResponse: {
        type: 'object',
        required: ['dismissals'],
        properties: {
          dismissals: { type: 'array', items: { $ref: '#/components/schemas/AttentionDismissal' } },
        },
        additionalProperties: false,
      },
      AttentionDismissalInput: {
        description:
          'The kind decides which ids the body carries; any other pairing is refused before the handler.',
        oneOf: [
          {
            type: 'object',
            required: ['item_kind', 'account_id'],
            properties: {
              item_kind: { type: 'string', enum: ['no-backup'] },
              account_id: uuid,
            },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['item_kind', 'agent_id'],
            properties: {
              item_kind: { type: 'string', enum: ['needs-setup', 'budget-reached', 'budget-scope', 'payments-failed'] },
              agent_id: uuid,
            },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['item_kind', 'agent_id', 'period_end'],
            properties: {
              item_kind: { type: 'string', enum: ['budget-usage'] },
              agent_id: uuid,
              period_end: { ...isoDateTime, description: 'The firing budget\u2019s `period_end` (from `/dashboard/budget-remaining`); the item re-arms once that budget\u2019s period has moved past it.' },
            },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['item_kind'],
            properties: {
              item_kind: { type: 'string', enum: ['haven-paused', 'payments-failed'], description: 'User-level: `haven-paused`, or the unattributed `payments-failed` item.' },
            },
            additionalProperties: false,
          },
        ],
      },
      CatalogEntryMerchant: {
        type: 'object',
        required: ['id', 'slug', 'name', 'listing_status', 'is_test_merchant'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          slug: { type: 'string' },
          name: { type: 'string' },
          listing_status: {
            type: 'string',
            enum: ['live', 'coming_soon'],
            description:
              'Named apart from `CatalogEntry.status` (active|degraded|delisted) on purpose. A `coming_soon` merchant has no offers, so an entry never carries it in practice.',
          },
          is_test_merchant: {
            type: 'boolean',
            description:
              'True for Haven-run test content: the Haven demo store (real payments, demo goods) and the stranded-funds fixture. The structural signal for clients that pre-filter test content.',
          },
        },
      },
      Merchant: {
        type: 'object',
        required: [
          'id', 'slug', 'name', 'description', 'website', 'logo_url', 'category', 'country',
          'listing_status', 'is_test_merchant', 'offer_count', 'networks', 'verified_payable',
          'lowest_price_atomic',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          slug: { type: 'string', description: 'URL key: `/merchants/{slug}` and `/marketplace/<slug>`.' },
          name: { type: 'string' },
          description: { type: 'string' },
          website: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          logo_url: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: 'Only Haven-run and Ampersend rows carry one; prospects never do (monogram only).',
          },
          category: { type: 'string' },
          country: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'ISO 3166-1 alpha-2, when known.' },
          listing_status: {
            type: 'string',
            enum: ['live', 'coming_soon'],
            description:
              '`coming_soon` is a prospect Haven is talking to — shown only to an authenticated dashboard user on a deployment whose HAVEN_MARKETPLACE_CHAIN_IDS itself names a testnet chain and has HAVEN_MARKETPLACE_PROSPECTS on (epic #3077 decision 14); never an agreement, never payable, never in an agent read or the credential-less shape.',
          },
          is_test_merchant: { type: 'boolean' },
          offer_count: {
            type: 'integer',
            description:
              'Non-delisted offers on the chains this deployment lists (an agent: its own chain) plus verified self-submitted offers (a plain-HTTP one counts under that same chain scope, #5249). Zero for a prospect.',
          },
          networks: {
            type: 'array',
            items: { type: 'string' },
            description: 'Distinct CAIP-2 networks of the listed operator offers, e.g. ["eip155:84532"]. Ingestion offers carry none.',
          },
          verified_payable: {
            type: 'boolean',
            description: 'Any offer verified payable — the same observation `CatalogEntry.verified_payable` records, at merchant level.',
          },
          lowest_price_atomic: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description:
              'The lowest price among the merchant\'s counted offers, in USDC atomic units (6 decimals), null when no counted offer prices in USDC. ' +
              'Counted offers are the same set `offer_count` aggregates (non-delisted, on the listed chains); an offer counts when its `price_atomic` ' +
              'is a digit string and its `asset` is USDC — the symbol or Circle\'s canonical contract address (the seed data carries both). ' +
              'A client renders "From <price> USDC" (price scaled by 10^-6) with the offer count after it when there is more than one.',
          },
        },
      },
      CatalogEntry: {
        type: 'object',
        /**
         * #1445: `catalog.ts`'s `serialize()` emits every one of these keys on
         * every row — nullable ones as null, never absent. The old list named
         * only 8, so the generated type made the other 9 optional and the UI
         * had to defend against a shape the route does not produce.
         */
        required: [
          'id', 'name', 'description', 'category', 'resource_url', 'rail', 'protocol', 'status',
          'tool_name', 'tool_arguments', 'tool_arguments_schema', 'http_method', 'body_type',
          'body_example', 'price_display', 'price_atomic', 'asset', 'network',
          'asset_transfer_methods', 'verified_at', 'source', 'domain_verified', 'verified_payable',
          'merchant',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          description: { type: 'string' },
          category: { type: 'string' },
          resource_url: { type: 'string' },
          merchant: {
            anyOf: [{ $ref: '#/components/schemas/CatalogEntryMerchant' }, { type: 'null' }],
            description:
              'The merchant this entry belongs to (#3078, epic #3077): every operator row has one after migration 088; an ingestion row has one once it is verified payable. Null only for a row the merchant join could not resolve.',
          },
          rail: { type: 'string', enum: ['x402', 'mpp'] },
          protocol: { type: 'string', enum: ['http', 'mcp'] },
          tool_name: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          tool_arguments: {
            anyOf: [
              { type: 'object', additionalProperties: true },
              { type: 'null' },
            ],
            description:
              'Suggested MCP tool arguments for this catalog item, when the row represents a specific product variant. Agents should pass this object unchanged to the pay tool arguments field after confirming the live merchant quote.',
          },
          tool_arguments_schema: {
            anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
            description:
              '#3769: the JSON Schema a per-call MCP tool\'s caller arguments must satisfy — haven_prepare_catalog_purchase validates a caller `arguments` against it (and refuses arguments on a row that declares none, the fixed-SKU contract). Null on a fixed-SKU row or a row that declares no schema.',
          },
          http_method: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description:
              '#3769: the HTTP method a plain-HTTP x402 resource needs (e.g. "POST"). Null means GET. Only meaningful for `protocol: "http"` rows; the catalog verifier probes with the declared method and body. On a self-submitted plain-HTTP entry (#5249) it is the method of the one unpaid request Haven\'s probe sent: "GET" or "POST".',
          },
          body_type: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: '#3769: the body encoding of `body_example` — "json" today. Null when the row declares no body.',
          },
          body_example: {
            anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
            description:
              '#3769: an example request body the row\'s verifier probe and the discovery hint carry (the hint\'s `body` is its JSON string). Null when the row declares no body. On a self-submitted plain-HTTP entry (#5249) it is the product\'s own `input_example` from the merchant\'s document, the body the probe sent on a POST.',
          },
          price_display: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          price_atomic: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          asset: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          network: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          asset_transfer_methods: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description:
              'Comma-separated set of x402 assetTransferMethods the merchant advertises on the recorded network (e.g. "eip3009" or "eip3009,erc7710"). Null until the first successful x402 probe; MPP entries stay null.',
          },
          status: { type: 'string', enum: ['active', 'degraded', 'delisted'] },
          verified_at: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          source: {
            type: 'string',
            enum: ['operator', 'ingestion', 'bazaar'],
            description:
              'Where the entry came from. `operator` = curated in migrations/scripts (the operator vouches for the listing; no domain-ownership proof runs). `ingestion` = self-submitted through the Verified Payable Directory (epic #1717) and passed domain-ownership proof plus the read-only quote probe, over MCP or, since #5249, over plain HTTP; no operator reviewed it, Haven stores no price for it, and its `resource_url` is the merchant\'s own endpoint. `bazaar` = written by the x402 Bazaar discovery cron (#4245, only when the deployment enables discovery): the seller chose the name and description and no operator reviewed them; no domain-ownership proof runs.',
          },
          domain_verified: {
            type: 'boolean',
            description:
              'True only for `ingestion` entries whose seller proved control of the endpoint domain. Always false for operator-curated rows: no ownership proof ever runs for them, and this field must not claim one.',
          },
          verified_payable: {
            type: 'boolean',
            description:
              'True when Haven watched this endpoint answer a real x402 (or MPP) quote in its periodic probe: for `ingestion` rows that is the SSRF-hardened directory probe; for `operator` rows it is the catalog refresh probe (`status === active && verified_at` set) — same observation, no domain-ownership claim attached. False for a degraded row, or an operator row with no `verified_at` (migration 058 seeds its demo rows with one, so on a fresh database those carry the badge before the first refresh tick). Never treat this badge as proof of merchant honesty, quality, or settlement reliability.',
          },
        },
      },
      CatalogSubmitRequest: {
        type: 'object',
        required: ['resource_url'],
        properties: {
          merchant_name: {
            type: 'string',
            maxLength: 120,
            description:
              'Optional (#3078): the seller\'s display name. Used to name the merchant when the submission is verified payable and no merchant owns the host yet; ignored when one does (the host proves the seller). Distinct from `website`.',
          },
          merchant_website: {
            type: 'string',
            maxLength: 2048,
            description: 'Optional (#3078): the seller\'s public site, https. Same rules as `merchant_name`.',
          },
          resource_url: {
            type: 'string',
            description:
              'https URL of the payable x402/MCP endpoint the seller wants verified and listed. This endpoint makes no request to it: the submission is queue-only, and ownership proof plus the verification probe run later, asynchronously under the leader-locked catalog monitor.',
          },
          website: {
            type: 'string',
            description:
              'Honeypot. Bots that fill this plausible-looking field are dropped with a fake success and nothing is written; human submitters leave it empty.',
          },
        },
        additionalProperties: false,
      },
      CatalogSubmissionAccepted: {
        type: 'object',
        required: ['id', 'status'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          verify_token: {
            type: 'string',
            description:
              'Domain-ownership proof token. The seller proves control of the endpoint domain by serving the expected value at https://<host>/.well-known/haven-verify-<token>.txt (DNS TXT supported as fallback). Verification, and any public listing, waits for that proof; `submitted` alone guarantees nothing. PRESENT ONLY on the response to the request that created the submission — it is a credential minted for that one submitter. A request that de-duplicates onto an existing pending submission gets `id` and `status` only, so naming a hostname can never disclose another party\'s token.',
          },
          status: {
            type: 'string',
            // The de-duplicating response echoes the EXISTING row's state, which
            // by then may be further along than `submitted`.
            enum: ['submitted', 'ownership_verified', 'verified_payable'],
          },
        },
        additionalProperties: false,
      },
      CatalogOwnershipInstructions: {
        type: 'object',
        required: ['expires_at', 'well_known', 'dns_txt'],
        properties: {
          expires_at: { type: 'string', format: 'date-time' },
          well_known: {
            type: 'object',
            required: ['url', 'content', 'instruction'],
            properties: {
              url: { type: 'string' },
              content: { type: 'string' },
              instruction: { type: 'string' },
            },
            additionalProperties: false,
          },
          dns_txt: {
            type: 'object',
            required: ['name', 'value', 'instruction'],
            properties: {
              name: { type: 'string' },
              value: { type: 'string' },
              instruction: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      CatalogSubmissionStatus: {
        type: 'object',
        required: ['id', 'status', 'created_at', 'updated_at', 'last_verified_at', 'name', 'description', 'entrypoint'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['submitted', 'ownership_verified', 'verified_payable', 'failed', 'delisted'],
          },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          last_verified_at: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
          name: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          description: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          entrypoint: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          instructions: {
            anyOf: [{ $ref: '#/components/schemas/CatalogOwnershipInstructions' }, { type: 'null' }],
            description:
              'Present while the submission can still prove ownership (submitted / ownership_verified) and the deployment has CATALOG_OWNERSHIP_SECRET set. Absent once verified_payable, failed or delisted — the proof is no longer actionable.',
          },
        },
        additionalProperties: false,
      },
      // #2262: these two enums publish five values no live rail can produce —
      // `user_approval_required`, `user_execution_required`,
      // `waiting_for_additional_approvals`, `wait_for_user_approval`,
      // `wait_for_user_to_complete_payment`. They stay in the enum for wire
      // compatibility, but under a bare `description:` the spec told a raw-API
      // integrator only that the phase is "stable", while an SDK user reading
      // the same taxonomy has been warned since #2101 that these are retired.
      // `x-enumDescriptions` appeared ZERO times in the served spec before
      // this. The prose is the SDK's own, mirrored through
      // `domain/agent-payment-taxonomy.ts` and pinned verbatim by
      // `agent-payment-taxonomy.parity.test.ts` — not a second copy.
      AgentPaymentPhase: {
        type: 'string',
        enum: Object.values(AgentPaymentPhase),
        description: 'Stable Haven agent payment state phase.',
        'x-enumDescriptions': AgentPaymentPhaseDescriptions,
      },
      AgentPaymentNextAction: {
        type: 'string',
        // #2914 (naming P5): the flip. `fund_account_or_raise_allowance` is
        // the only spelling now — #2907 listed it additively while the server
        // kept emitting the old one, because one field cannot carry two
        // values at once and an mcp-server switching on the compiled literal
        // would have dropped the over-budget guidance it needs to act on
        // (owner review on #2906). The consumer release that reads both
        // spellings shipped in #2908, so the old value is gone from the enum.
        // No route takes this as request input — it is a response-only enum.
        enum: Object.values(AgentPaymentNextAction),
        description: 'Stable next action an agent should take for a Haven payment state.',
        'x-enumDescriptions': AgentPaymentNextActionDescriptions,
      },
      AgentPaymentRail: {
        type: 'string',
        enum: Object.values(AgentPaymentRail),
        description: 'Stable rail identifier for Haven agent payment states.',
      },
      ApiRootDocument: {
        type: 'object',
        required: ['name', 'openapi', 'auth', 'health', 'manifest'],
        properties: {
          name: { type: 'string', enum: ['haven-api'] },
          description: { type: 'string' },
          openapi: {
            type: 'string',
            format: 'uri',
            description:
              'Absolute URL of this document, derived from the request — so the dev backend ' +
              'names the dev backend and a request through the frontend proxy names the proxy.',
          },
          docs: { type: 'string', format: 'uri', description: 'Agent-readable product docs.' },
          manifest: {
            type: 'string',
            format: 'uri',
            description: 'Capability manifest on the configured dashboard origin.',
          },
          auth: {
            type: 'object',
            required: ['agent', 'owner'],
            properties: {
              agent: { type: 'string', description: 'How an agent credential is presented.' },
              owner: { type: 'string', description: 'How an owner session is obtained.' },
            },
            additionalProperties: false,
          },
          health: { type: 'string', format: 'uri' },
        },
        additionalProperties: false,
      },
      DiscoveryDocument: {
        type: 'object',
        required: ['hosted_mcp_url', 'connector_package', 'cli_package', 'openapi_url', 'chains', 'client_releases'],
        properties: {
          hosted_mcp_url: {
            anyOf: [{ type: 'string', format: 'uri' }, { type: 'null' }],
            description:
              'Null when this deployment has none configured — a discovery document that ' +
              'refuses is less useful than one that says so, so the connect handout\'s ' +
              'configuration error is reported here rather than propagated as a 500.',
          },
          hosted_mcp_note: { type: 'string', description: 'Why the URL is null, when it is.' },
          connector_package: { type: 'string', pattern: '^@haven_ai/connect@[a-z][a-z0-9-]{0,31}$' },
          cli_package: { type: 'string', pattern: '^@haven_ai/cli@[a-z][a-z0-9-]{0,31}$' },
          openapi_url: { type: 'string', format: 'uri' },
          chains: {
            type: 'object',
            required: ['default', 'deployable', 'supported'],
            properties: {
              default: {
                type: 'integer',
                description:
                  "This deployment's effective default chain id (#3431): the product default " +
                  "(`DEFAULT_CHAIN_ID`) when this deployment deploys on it, else the first chain " +
                  "it does deploy on, else the product default again if this deployment deploys " +
                  "on nothing (a misconfigured deployable set). Not necessarily the product-wide " +
                  "default — a deployment scoped to one chain (dev: Base Sepolia only) reports " +
                  "that chain here, not Base mainnet. Confirm the funding chain with " +
                  "`haven wallets funding` or the dashboard's Receive-funds screen before " +
                  "sending money.",
              },
              deployable: { type: 'array', items: { type: 'integer' } },
              supported: { type: 'array', items: { type: 'integer' } },
            },
            additionalProperties: false,
          },
          client_releases: {
            type: 'object',
            description:
              '#3304: per published client, the version released in source (not a claim about ' +
              "npm's `latest` dist-tag — npm publishes later, on promotion), the thresholds this " +
              'deployment enforces (the same table the `client_outdated` refusal reads), the ' +
              "update command on this deployment's channel, and short notes. `release_notes_url` " +
              'is the human-readable page on the dashboard origin.',
            required: ['release_notes_url', 'packages'],
            properties: {
              release_notes_url: { type: 'string', format: 'uri' },
              packages: {
                type: 'object',
                required: ['@haven_ai/sdk', '@haven_ai/signer', '@haven_ai/mcp', '@haven_ai/connect', '@haven_ai/cli'],
                properties: {
                  '@haven_ai/sdk': { $ref: '#/components/schemas/PackageReleaseCompat' },
                  '@haven_ai/signer': { $ref: '#/components/schemas/PackageReleaseCompat' },
                  '@haven_ai/mcp': { $ref: '#/components/schemas/PackageReleaseCompat' },
                  '@haven_ai/connect': { $ref: '#/components/schemas/PackageReleaseCompat' },
                  '@haven_ai/cli': { $ref: '#/components/schemas/PackageReleaseCompat' },
                },
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      PackageReleaseCompat: {
        type: 'object',
        description: '#3304: one published client in `DiscoveryDocument.client_releases`.',
        required: ['released_version', 'recommended_version', 'min_version', 'upgrade_command', 'notes'],
        properties: {
          released_version: {
            type: 'string',
            description: "The newest version released in source. Not npm's `latest` dist-tag.",
          },
          recommended_version: {
            type: ['string', 'null'],
            description: 'Below this, responses carry a non-blocking `client_update` hint. Null = no hint.',
          },
          min_version: {
            type: ['string', 'null'],
            description: "Below this, the package's refusal points answer `client_outdated`. Null = never refused.",
          },
          upgrade_command: { type: ['string', 'null'], examples: ['npx -y @haven_ai/connect@latest --doctor'] },
          notes: {
            type: 'array',
            description: 'Newest first. What changed, for deciding whether to update — not the full CHANGELOG.',
            items: {
              type: 'object',
              required: ['version', 'date', 'summary', 'summary_segments', 'action_required'],
              properties: {
                version: { type: 'string' },
                date: { type: 'string', format: 'date' },
                summary: { type: 'string', description: 'Plain text: code spans keep their content, without backticks.' },
                summary_segments: {
                  type: 'array',
                  description:
                    '#3393: `summary` split into parts, so a renderer can show code as code. The texts join to exactly `summary`.',
                  items: {
                    type: 'object',
                    required: ['text', 'code'],
                    properties: {
                      text: { type: 'string' },
                      code: { type: 'boolean', description: 'True when the part was a code span in the CHANGELOG.' },
                    },
                    additionalProperties: false,
                  },
                },
                action_required: {
                  type: 'boolean',
                  description: 'True when a client must update to keep paying. Not the same as a breaking change.',
                },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      DeviceAuthorizationStart: {
        type: 'object',
        required: ['device_code', 'user_code', 'verification_url', 'expires_in', 'interval'],
        properties: {
          device_code: { type: 'string', description: 'The client\'s bearer credential for polling. Stored hashed.' },
          user_code: { type: 'string', description: 'Typed by the human. 8 characters from an unambiguous alphabet.' },
          verification_url: { type: 'string', format: 'uri' },
          expires_in: { type: 'integer', description: 'Seconds. 600.' },
          interval: { type: 'integer', description: 'Seconds between polls. 5.' },
        },
        additionalProperties: false,
      },
      HealthResponse: {
        type: 'object',
        required: ['status', 'timestamp', 'db'],
        properties: {
          status: { type: 'string', enum: ['ok', 'degraded'] },
          timestamp: isoDateTime,
          db: {
            type: 'object',
            required: ['status'],
            properties: {
              status: { type: 'string', enum: ['ok', 'error'] },
              latencyMs: { type: 'integer' },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      /**
       * `GET /ops/health` (#3514): explicit positive projections only. The
       * raw `SweepableSettlementRow` carries `machine_metadata` and
       * `delegation_hash`; the ops projection names nothing like them — the
       * ops-data forbidden-key walk (`password_hash|_token$|_hash$|…`,
       * #3512) covers this payload too.
       */
      OpsSystemHealth: {
        type: 'object',
        required: [
          'sweepable_intents',
          'evidence_orphans',
          'stuck_revocations',
          'stuck_reanchors',
          'stuck_lanes',
          'delegate_balances',
          'ops_diagnostics',
          'generated_at',
        ],
        properties: {
          sweepable_intents: {
            type: 'array',
            description:
              'ERC-7710 payment intents the settlement sweeper works on, oldest first, at most 50. ' +
              'in_window: still inside the recovery window it retries. past_horizon: past 24 h up to 30 days — the sweeper no longer retries these, the payments actually lost without an operator.',
            items: {
              type: 'object',
              required: ['id', 'agent_id', 'chain_id', 'token_symbol', 'amount_human', 'status', 'window', 'age_seconds'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                agent_id: { type: 'string', format: 'uuid' },
                chain_id: { type: 'integer' },
                token_symbol: { type: 'string' },
                amount_human: { type: 'string' },
                status: { type: 'string' },
                window: { type: 'string', enum: ['in_window', 'past_horizon'] },
                age_seconds: { type: 'integer', minimum: 0 },
              },
              additionalProperties: false,
            },
          },
          evidence_orphans: {
            type: 'array',
            description:
              'Confirmed ERC-7710 payments no machine_payment_evidence row references (#2213): settled on-chain, booked nowhere, outside every automated retry path.',
            items: {
              type: 'object',
              required: ['id', 'agent_id', 'chain_id', 'token_symbol', 'amount_human', 'status', 'age_seconds'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                agent_id: { type: 'string', format: 'uuid' },
                chain_id: { type: 'integer' },
                token_symbol: { type: 'string' },
                amount_human: { type: 'string' },
                status: { type: 'string' },
                age_seconds: { type: 'integer', minimum: 0 },
              },
              additionalProperties: false,
            },
          },
          stuck_revocations: {
            type: 'array',
            description:
              "Revocations unreconciled past 1 h (#973): Haven's DB says the agent is revoked, the live attestation does not. A merchant reading only the chain still sees the agent as valid.",
            items: {
              type: 'object',
              required: ['agent_id', 'revocation_requested_at', 'revocation_attempts', 'age_seconds'],
              properties: {
                agent_id: { type: 'string', format: 'uuid' },
                revocation_requested_at: { type: ['string', 'null'], format: 'date-time' },
                revocation_attempts: { type: 'integer' },
                age_seconds: { type: 'integer', minimum: 0 },
              },
              additionalProperties: false,
            },
          },
          stuck_reanchors: {
            type: 'array',
            description: 'Re-anchors unreconciled past 1 h (#1699): the live attestation names the retired key.',
            items: {
              type: 'object',
              required: ['agent_id', 'agent_eoa', 'delegate_address', 'revocation_attempts'],
              properties: {
                agent_id: { type: 'string', format: 'uuid' },
                agent_eoa: { type: ['string', 'null'] },
                delegate_address: { type: ['string', 'null'] },
                revocation_attempts: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          stuck_lanes: {
            type: 'array',
            description:
              "Broadcast outbound transactions unmined past the bump worker's stale threshold, per served chain. No receipt is read on this path: a row listed here MAY ALREADY BE MINED — the worker's chain-first tick closes those. id is the unmasked outbound_txs id the operator pastes into ops:cancel-stuck-lane; it links to no user. capped_needs_operator: a rebroadcast-safe submitter's lane at the bump cap — the worker has stopped for good and the lane is the operator's.",
            items: {
              type: 'object',
              required: ['id', 'chain_id', 'submitter', 'nonce', 'age_seconds', 'reason'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                chain_id: { type: 'integer' },
                submitter: { type: 'string' },
                nonce: { type: 'string' },
                age_seconds: { type: 'integer', minimum: 0 },
                reason: { type: 'string', enum: ['stale_unmined', 'capped_needs_operator'] },
              },
              additionalProperties: false,
            },
          },
          delegate_balances: {
            oneOf: [
              {
                type: 'object',
                description: "The delegate balance monitor's last scan — kept in memory, never a scan on request.",
                required: ['available', 'scanned_at', 'report'],
                properties: {
                  available: { type: 'boolean', enum: [true] },
                  scanned_at: isoDateTime,
                  report: {
                    type: 'object',
                    required: ['scanned_delegates', 'unread', 'lingering', 'dust_total_atomic', 'dust_alert', 'chain_errors'],
                    properties: {
                      scanned_delegates: { type: 'integer', minimum: 0 },
                      unread: { type: 'integer', minimum: 0 },
                      lingering: {
                        type: 'array',
                        description: 'Balances at/above the sweep floor with no fresh pending payment — sweepable money on a hot EOA.',
                        items: {
                          type: 'object',
                          required: ['agent_id', 'agent_name', 'delegate_address', 'chain_id', 'balance_atomic'],
                          properties: {
                            agent_id: { type: 'string', format: 'uuid' },
                            agent_name: { type: 'string' },
                            delegate_address: { type: 'string' },
                            chain_id: { type: 'integer' },
                            balance_atomic: { type: 'string' },
                          },
                          additionalProperties: false,
                        },
                      },
                      dust_total_atomic: { type: 'string' },
                      dust_alert: { type: 'boolean' },
                      chain_errors: { type: 'object', additionalProperties: { type: 'string' } },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
              {
                type: 'object',
                description: 'This replica does not hold the monitor leader lock, so it has no last report. There is never a scan on request.',
                required: ['available', 'reason'],
                properties: {
                  available: { type: 'boolean', enum: [false] },
                  reason: { type: 'string', enum: ['not_available_on_this_replica'] },
                },
                additionalProperties: false,
              },
            ],
          },
          ops_diagnostics: { $ref: '#/components/schemas/HealthOpsResponse' },
          generated_at: isoDateTime,
        },
        additionalProperties: false,
      },
      OpsSession: {
        type: 'object',
        required: ['github_id', 'login', 'expires_at'],
        properties: {
          github_id: { type: 'string', description: 'Numeric GitHub user id (the allowlist key).' },
          login: { type: 'string', description: 'GitHub login at sign-in time; display only.' },
          expires_at: { type: 'string', format: 'date-time' },
        },
        additionalProperties: false,
      },
      OpsOverview: {
        type: 'object',
        required: ['users', 'smart_accounts', 'agents_by_status', 'active_delegations', 'payment_intents_24h', 'payment_refusals_24h', 'generated_at'],
        properties: {
          users: { type: 'integer' },
          smart_accounts: {
            type: 'array',
            items: {
              type: 'object',
              required: ['chain_id', 'account_type', 'count'],
              properties: { chain_id: { type: 'integer' }, account_type: { type: 'string' }, count: { type: 'integer' } },
              additionalProperties: false,
            },
          },
          agents_by_status: {
            type: 'array',
            items: {
              type: 'object',
              required: ['status', 'count'],
              properties: { status: { type: 'string' }, count: { type: 'integer' } },
              additionalProperties: false,
            },
          },
          active_delegations: { type: 'integer' },
          payment_intents_24h: {
            type: 'array',
            items: {
              type: 'object',
              required: ['status', 'count'],
              properties: { status: { type: 'string' }, count: { type: 'integer' } },
              additionalProperties: false,
            },
          },
          payment_refusals_24h: {
            type: 'array',
            items: {
              type: 'object',
              required: ['reason', 'count'],
              properties: { reason: { type: 'string' }, count: { type: 'integer' } },
              additionalProperties: false,
            },
          },
          generated_at: { type: 'string', format: 'date-time' },
        },
        additionalProperties: false,
      },
      OpsSearchResponse: {
        type: 'object',
        required: ['key_type', 'hits', 'timed_out'],
        properties: {
          key_type: { type: 'string', enum: ['uuid', 'address', 'tx_hash', 'email'] },
          hits: {
            type: 'array',
            description: 'Typed by kind: user (email masked), agent, payment_intent, smart_account, or system_tx (no user link).',
            items: {
              type: 'object',
              required: ['kind', 'id'],
              properties: {
                kind: { type: 'string', enum: ['user', 'agent', 'payment_intent', 'smart_account', 'system_tx'] },
                id: { type: 'string', format: 'uuid' },
                user_id: { type: 'string', format: 'uuid' },
                agent_id: { type: 'string', format: 'uuid' },
                email: { type: 'string', description: 'Masked.' },
                status: { type: 'string' },
                chain_id: { type: 'integer' },
                delegate_address: { type: ['string', 'null'] },
                account_address: { type: 'string' },
                account_type: { type: 'string' },
                submitter: { type: 'string' },
                created_at: { type: ['string', 'null'], format: 'date-time' },
              },
              additionalProperties: false,
            },
          },
          timed_out: {
            type: 'array',
            items: { type: 'string', enum: ['users', 'agents', 'payment_intents', 'smart_accounts', 'system_txs'] },
          },
        },
        additionalProperties: false,
      },
      OpsUserDetail: {
        type: 'object',
        required: ['user', 'smart_accounts', 'agents', 'active_delegations', 'payment_intents', 'payment_refusals'],
        properties: {
          user: {
            type: 'object',
            required: ['id', 'email', 'name', 'created_at'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              email: { type: 'string', description: 'Masked; reveal through POST /ops/reveal.' },
              name: { type: ['string', 'null'], description: 'Masked; reveal through POST /ops/reveal.' },
              created_at: { type: ['string', 'null'], format: 'date-time' },
            },
            additionalProperties: false,
          },
          smart_accounts: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'chain_id', 'account_address', 'account_type', 'execution_rail', 'name', 'created_at'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                chain_id: { type: 'integer' },
                account_address: { type: 'string' },
                account_type: { type: 'string' },
                execution_rail: { type: 'string' },
                name: { type: 'string' },
                created_at: { type: ['string', 'null'], format: 'date-time' },
              },
              additionalProperties: false,
            },
          },
          agents: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'account_id', 'name', 'status', 'delegate_address', 'created_at', 'archived_at'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                account_id: { type: ['string', 'null'], format: 'uuid' },
                name: { type: 'string' },
                status: { type: 'string' },
                delegate_address: { type: ['string', 'null'] },
                created_at: { type: ['string', 'null'], format: 'date-time' },
                archived_at: { type: ['string', 'null'], format: 'date-time' },
              },
              additionalProperties: false,
            },
          },
          active_delegations: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'agent_id', 'chain_id', 'token_address', 'recipient_address', 'merchant_id', 'budget_atomic', 'period_seconds', 'start_date', 'expires_at'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                agent_id: { type: 'string', format: 'uuid' },
                chain_id: { type: 'integer' },
                token_address: { type: 'string' },
                recipient_address: { type: ['string', 'null'], description: 'The recipient pin; null for an open budget.' },
                merchant_id: { type: ['string', 'null'], format: 'uuid' },
                budget_atomic: { type: 'string' },
                period_seconds: { type: 'integer' },
                start_date: { type: 'integer', description: 'Unix seconds.' },
                expires_at: { type: 'integer', description: 'Unix seconds.' },
              },
              additionalProperties: false,
            },
          },
          payment_intents: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'agent_id', 'status', 'chain_id', 'token_symbol', 'amount_human', 'to_address', 'error_message', 'created_at'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                agent_id: { type: 'string', format: 'uuid' },
                status: { type: 'string' },
                chain_id: { type: 'integer' },
                token_symbol: { type: 'string' },
                amount_human: { type: 'string' },
                to_address: { type: 'string' },
                error_message: { type: ['string', 'null'], description: 'Stored redacted of vendor secrets.' },
                created_at: { type: ['string', 'null'], format: 'date-time' },
              },
              additionalProperties: false,
            },
          },
          payment_refusals: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'agent_id', 'chain_id', 'token_symbol', 'amount_atomic', 'reason', 'source', 'created_at'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                agent_id: { type: 'string', format: 'uuid' },
                chain_id: { type: 'integer' },
                token_symbol: { type: 'string' },
                amount_atomic: { type: 'string' },
                reason: { type: 'string' },
                source: { type: 'string' },
                created_at: { type: ['string', 'null'], format: 'date-time' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      OpsOnchainDelegation: {
        type: 'object',
        required: ['budget_atomic', 'onchain', 'budget_status', 'budget_remaining_atomic'],
        properties: {
          budget_atomic: { type: 'string', description: 'The ACTIVE stored delegation period budget, atomic units.' },
          onchain: {
            type: 'string',
            enum: ['enabled', 'disabled', 'unknown', 'unavailable'],
            description:
              "Whether the DelegationManager reports the delegation disabled. 'unknown': the cached read-set does not cover it yet; 'unavailable': the read failed.",
          },
          budget_status: {
            type: 'string',
            enum: ['from_chain', 'unknown', 'unavailable'],
            description:
              "'from_chain': budget_remaining_atomic is the enforcer's answer. A failed read renders 'unavailable' — never the fallback figure.",
          },
          budget_remaining_atomic: {
            type: ['string', 'null'],
            description: "The enforcer's remaining period budget; null unless budget_status is 'from_chain'.",
          },
        },
        additionalProperties: false,
      },
      OpsOnchainAccount: {
        type: 'object',
        required: ['account_id', 'chain_id', 'account_address', 'account_type', 'execution_rail', 'name', 'db', 'chain', 'flags'],
        properties: {
          account_id: { type: 'string', format: 'uuid' },
          chain_id: { type: 'integer' },
          account_address: { type: 'string', description: 'Masked.' },
          account_type: { type: 'string', enum: ['delegator_hybrid'] },
          execution_rail: { type: 'string' },
          name: { type: 'string' },
          db: {
            type: 'object',
            required: ['active_delegations'],
            properties: {
              active_delegations: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['budget_atomic'],
                  properties: { budget_atomic: { type: 'string' } },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
          chain: {
            type: 'object',
            required: ['deploy_status', 'delegations'],
            properties: {
              deploy_status: {
                type: 'string',
                enum: ['deployed', 'counterfactual', 'unknown', 'unavailable'],
                description: 'Best-effort: a lagging RPC node can report a deployed account as having no code.',
              },
              delegations: {
                type: 'array',
                description: "Same order as db.active_delegations — position identifies the delegation.",
                items: { $ref: '#/components/schemas/OpsOnchainDelegation' },
              },
            },
            additionalProperties: false,
          },
          flags: {
            type: 'object',
            required: ['counterfactual_with_active_delegation', 'delegation_disabled_onchain_active_in_db'],
            properties: {
              counterfactual_with_active_delegation: {
                type: 'boolean',
                description: 'No on-chain code while an active delegation is stored. Best-effort; may be a lagging node.',
              },
              delegation_disabled_onchain_active_in_db: {
                type: 'boolean',
                description: 'The DelegationManager reports a delegation disabled that the DB still holds as active.',
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      OpsOnchainNotServedAccount: {
        type: 'object',
        required: ['account_id', 'chain_id', 'account_address', 'account_type', 'execution_rail', 'status', 'reason'],
        properties: {
          account_id: { type: 'string', format: 'uuid' },
          chain_id: { type: 'integer' },
          account_address: { type: 'string', description: 'Masked.' },
          account_type: { type: 'string' },
          execution_rail: { type: 'string' },
          status: { type: 'string', enum: ['not_served'] },
          reason: { type: 'string', enum: ['legacy_safe', 'chain_not_served', 'chain_not_pinned'] },
        },
        additionalProperties: false,
      },
      OpsOnchainView: {
        type: 'object',
        required: ['user_id', 'accounts', 'generated_at'],
        properties: {
          user_id: { type: 'string', format: 'uuid' },
          accounts: {
            type: 'array',
            items: {
              oneOf: [
                { $ref: '#/components/schemas/OpsOnchainAccount' },
                { $ref: '#/components/schemas/OpsOnchainNotServedAccount' },
              ],
            },
          },
          generated_at: isoDateTime,
        },
        additionalProperties: false,
      },
      OpsSponsoredGas: {
        type: 'object',
        required: ['days', 'eth_price_usd', 'eth_priced_at', 'gas_basis', 'rows', 'generated_at'],
        properties: {
          days: { type: 'integer' },
          eth_price_usd: { type: ['number', 'null'], description: 'The view-time ETH/USD quote; null when the price feed returned nothing usable.' },
          eth_priced_at: { type: 'string', enum: ['view_time'] },
          gas_basis: { type: 'string', description: 'Which on-chain figure the gas numbers are and how ETH is priced.' },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              required: ['day', 'merchant_host', 'leg', 'funding_legs', 'gas_cost_wei', 'gas_eth', 'gas_usd', 'value_moved_usd', 'gas_value_ratio'],
              properties: {
                day: { type: 'string', format: 'date', description: 'UTC day bucket.' },
                merchant_host: { type: ['string', 'null'], description: 'The merchant host from the intent resource URL; null for direct payments.' },
                leg: { type: 'string', enum: ['direct', 'x402_funding'] },
                funding_legs: { type: 'integer' },
                gas_cost_wei: { type: ['string', 'null'], description: 'Sum of actualGasCost in wei; null while no leg in the bucket has a known cost.' },
                gas_eth: { type: ['number', 'null'] },
                gas_usd: { type: ['number', 'null'], description: 'gas_eth priced at view time; null when no usable ETH quote.' },
                value_moved_usd: { type: 'number', description: 'The confirmed intents\' usd_value; reverted legs moved nothing.' },
                gas_value_ratio: { type: ['number', 'null'], description: 'gas_usd / value_moved_usd; null when gas was not priced or nothing moved.' },
              },
              additionalProperties: false,
            },
          },
          generated_at: { type: 'string', format: 'date-time' },
        },
        additionalProperties: false,
      },
      OpsFeedbackList: {
        type: 'object',
        required: ['feedback', 'generated_at'],
        properties: {
          feedback: {
            type: 'array',
            items: { $ref: '#/components/schemas/OpsFeedback' },
          },
          generated_at: isoDateTime,
        },
        additionalProperties: false,
      },
      OpsFeedback: {
        type: 'object',
        required: ['id', 'email', 'text', 'created_at', 'expires_at'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', description: 'The submitter, masked.' },
          text: {
            type: 'string',
            description: 'The masked message: a character count only. The unmasked text leaves only through POST /ops/reveal (target_type feedback, field text).',
          },
          created_at: isoDateTime,
          expires_at: isoDateTime,
        },
        additionalProperties: false,
      },
      OpsRevealRequest: {
        type: 'object',
        required: ['target_type', 'target_id', 'field'],
        properties: {
          target_type: { type: 'string', enum: ['user', 'feedback'] },
          target_id: { type: 'string', pattern: `^${UUID_PATTERN}$` },
          field: { type: 'string', enum: ['email', 'name', 'text'] },
        },
        additionalProperties: false,
      },
      OpsRevealResponse: {
        type: 'object',
        required: ['target_type', 'target_id', 'field', 'value'],
        properties: {
          target_type: { type: 'string' },
          target_id: { type: 'string' },
          field: { type: 'string' },
          value: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      HealthOpsResponse: {
        type: 'object',
        required: ['relayer', 'passport', 'trustProxy', 'accounting', 'request_validation'],
        properties: {
          relayer: {
            type: 'array',
            description:
              'Cached per-chain relayer gas balance from the hourly scan. Never a live RPC read.',
            items: {
              type: 'object',
              required: ['chainId', 'address', 'balanceWei', 'low', 'checkedAt'],
              properties: {
                chainId: { type: 'integer' },
                address,
                balanceWei: { type: 'string' },
                low: { type: 'boolean' },
                checkedAt: isoDateTime,
              },
              additionalProperties: false,
            },
          },
          passport: {
            type: 'object',
            description:
              'L0 Agent Passport configuration state (#1151). Booleans plus the published ' +
              'issuer address only — never key material, never the schema UID. A chain in ' +
              '`issuance_only` anchors passports no merchant can verify.',
            required: ['verification', 'chains', 'unverifiableChainIds'],
            properties: {
              verification: {
                type: 'object',
                required: ['configured', 'issuer'],
                properties: {
                  configured: { type: 'boolean' },
                  issuer: { anyOf: [address, { type: 'null' }] },
                },
                additionalProperties: false,
              },
              chains: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['chainId', 'issuanceConfigured', 'verificationConfigured', 'state'],
                  properties: {
                    chainId: { type: 'integer' },
                    issuanceConfigured: { type: 'boolean' },
                    verificationConfigured: { type: 'boolean' },
                    state: {
                      type: 'string',
                      enum: ['ready', 'issuance_only', 'verification_only', 'unconfigured'],
                    },
                  },
                  additionalProperties: false,
                },
              },
              unverifiableChainIds: { type: 'array', items: { type: 'integer' } },
            },
            additionalProperties: false,
          },
          trustProxy: {
            type: 'object',
            description:
              'Trust-proxy state (#1670): the hop count the process actually read, and ' +
              'whether the per-IP auth rate-limit tier is therefore armed. Exists because ' +
              'the armed/disarmed split is otherwise invisible from outside — the tier ' +
              'deliberately returns NO limit when the proxy is untrusted, which a probe ' +
              'cannot tell apart from a variable the process never saw.',
            required: ['hops', 'authRateLimitArmed'],
            properties: {
              hops: { type: 'integer' },
              authRateLimitArmed: { type: 'boolean' },
            },
            additionalProperties: false,
          },
          accounting: {
            type: 'object',
            description:
              'Accounting-feed on-call counters (#2872, widened by #3019). `exhaustedSyncs`: sync rows the retry sweep has given up on (`failed` at the ' +
              'attempt cap) — fix the cause, then the user presses Sync now. `connectionsNeedingAttention`: ' +
              'connections in `needs_reauthorisation`, `scope_missing`, `revoked_at_provider` or `needs_attention` — only the ' +
              "user's re-consent (or, for `needs_attention`, a reconnect after the deployment fix) resolves them. `webhookCounters`: " +
              'the Accounted webhook receiver\u2019s ten per-answer-class counters (received / bad_signature / stale / unknown_token / duplicate / ' +
              'processed / feature_off / unknown_type / confirmed / verification) — IN-PROCESS, process-lifetime, reset on restart; the durable facts are the ' +
              '`accounting_webhook_deliveries` rows, not these. Thresholds: docs/operations/accounting-feed.md. ' +
              'The two integer counters are the one database read on this payload: when the queries throw, both ' +
              'are `null` (and `webhookCounters` with them) and `unavailable` is `true` while the in-memory siblings still answer.',
            required: ['exhaustedSyncs', 'connectionsNeedingAttention', 'webhookCounters'],
            properties: {
              exhaustedSyncs: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] },
              connectionsNeedingAttention: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] },
              webhookCounters: {
                anyOf: [
                  {
                    type: 'object',
                    required: ['received', 'bad_signature', 'stale', 'unknown_token', 'duplicate', 'processed', 'feature_off', 'unknown_type', 'confirmed', 'verification'],
                    properties: {
                      received: { type: 'integer', minimum: 0 },
                      bad_signature: { type: 'integer', minimum: 0 },
                      stale: { type: 'integer', minimum: 0 },
                      unknown_token: { type: 'integer', minimum: 0 },
                      duplicate: { type: 'integer', minimum: 0 },
                      processed: { type: 'integer', minimum: 0 },
                      feature_off: { type: 'integer', minimum: 0 },
                      unknown_type: { type: 'integer', minimum: 0 },
                      confirmed: { type: 'integer', minimum: 0 },
                      verification: { type: 'integer', minimum: 0 },
                    },
                    additionalProperties: false,
                  },
                  { type: 'null' },
                ],
              },
              unavailable: {
                type: 'boolean',
                description: 'Present and `true` only when the counters could not be read; the two integers and `webhookCounters` are then `null`.',
              },
            },
            additionalProperties: false,
          },
          request_validation: {
            type: 'object',
            description:
              'The request-validation plugin\'s shadow counters (#3029, epic #3028) — served since the plugin shipped, declared here since #3208. ' +
              'IN-PROCESS: they start at `since` (the plugin install, one per process) and dev redeploys on every merge, so a reading is only as wide as that window. ' +
              '`seenByRoute` (#3208) is what makes a zero readable: a shadowed route with `seen: 0` in the window is NOT PROVEN, never clean. ' +
              'Enforced routes are absent from `seenByRoute` — they refuse for real. The same events ride the log stream (`request_validation.would_refuse`, `would_coerce`, `seen`), which survives deploys; `scripts/ci/shadow-reading.mjs` aggregates them.',
            required: ['mode', 'wouldRefuse', 'wouldCoerce', 'byRouteField', 'coerceByRouteField', 'since', 'seenByRoute'],
            properties: {
              mode: { type: 'string', enum: ['off', 'shadow', 'enforce'] },
              wouldRefuse: { type: 'integer', minimum: 0, description: 'Would-be refusals in the window; at most one per request.' },
              wouldCoerce: { type: 'integer', minimum: 0, description: 'Body FIELDS ajv rewrote and #3082 restored; one per field, never summed with `wouldRefuse`.' },
              byRouteField: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 }, description: 'Keyed `METHOD /path field`.' },
              coerceByRouteField: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 }, description: 'Keyed `METHOD /path field`.' },
              since: { type: 'string', format: 'date-time', description: 'When these counters started — the process\'s plugin install.' },
              seenByRoute: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 }, description: 'Requests that reached validation per SHADOWED route (`METHOD /path`), whatever the verdict.' },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      SuccessResponse: {
        type: 'object',
        required: ['success'],
        properties: { success: { type: 'boolean' } },
        additionalProperties: false,
      },
      /**
       * #4895: the merchant-services state — the per-user setting plus the
       * merchant account. Returned by all three `/merchant-services`
       * operations, so the dialog reads one shape whichever call it made.
       *
       * `created` is POST-only (true when that request created the account);
       * `enabled_at` / `disabled_at` are GET-only history. `merchant_account`
       * is null for a user who never turned merchant services on.
       */
      MerchantServicesState: {
        type: 'object',
        required: ['enabled', 'merchant_account'],
        properties: {
          enabled: { type: 'boolean' },
          created: {
            type: 'boolean',
            description: 'POST only: true when this request created the merchant account, false when it answered an existing one.',
          },
          enabled_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'GET only: when merchant services were FIRST turned on. Turning them off and on again does not move it.',
          },
          disabled_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'GET only: when merchant services were last turned off. Null when they were never on.',
          },
          merchant_account: {
            type: ['object', 'null'],
            required: ['id', 'account_address', 'chain_id', 'name', 'created_at'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              account_address: address,
              chain_id: { type: 'integer' },
              name: { type: 'string' },
              created_at: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
      /**
       * #4896: a receive-only Sales key. The wire shape NEVER carries the
       * secret or its hash — only the display prefix and the who/when columns.
       * `revoked_by` / `revoked_at` are both null or both set (the table's
       * CHECK), and `last_used_at` is written at most once a minute per key.
       */
      MerchantKey: {
        type: 'object',
        required: ['id', 'key_prefix', 'created_by', 'created_at', 'revoked_by', 'revoked_at', 'last_used_at'],
        properties: {
          id: uuid,
          key_prefix: {
            type: 'string',
            pattern: '^sk_merchant_[0-9a-f]{12}$',
            description:
              'The display prefix: `sk_merchant_` plus the first twelve hex characters of the secret. Never enough to authenticate.',
          },
          created_by: { ...uuid, description: 'The user who created the key.' },
          created_at: isoDateTime,
          revoked_by: {
            type: ['string', 'null'],
            format: 'uuid',
            description: 'The user who revoked the key, or null while it is live.',
          },
          revoked_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When the key was revoked, or null while it is live.',
          },
          last_used_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description:
              'When the key last made an ACCEPTED request, or null. Updated at most once a minute per key.',
          },
        },
        additionalProperties: false,
      },
      /**
       * #4897: the sale record (`12-merchant-kit.md` section 5), closed. `version`
       * is a bare integer here so an unknown one reaches the handler and is
       * answered `unsupported_record_version`, not a generic schema 400.
       */
      MerchantSaleRecord: {
        type: 'object',
        required: ['tx_hash', 'chain', 'product_id', 'amount', 'payer', 'merchant_reference'],
        properties: {
          version: { type: 'integer', description: 'The sale-record schema version. 1 is the only version; absent means 1.' },
          tx_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$', description: 'The settlement transaction hash.' },
          chain: { type: 'string', minLength: 1, maxLength: 64, description: 'CAIP-2 identifier. Must be `eip155:<the key account\'s chain id>`.' },
          product_id: { type: 'string', minLength: 1, maxLength: 200 },
          product_name: { type: 'string', maxLength: 500 },
          amount: { type: 'string', pattern: '^[0-9]+$', maxLength: 78, description: 'Validated and stored nowhere: the sale\'s amount is read from the chain.' },
          payer: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'Validated and stored nowhere: the sale\'s payer is read from the chain.' },
          merchant_reference: { type: 'string', minLength: 1, maxLength: 200 },
          receipt_number: { type: 'string', maxLength: 200 },
          vat_treatment: { type: 'string', enum: ['SE_25', 'REVERSE_CHARGE'] },
        },
        additionalProperties: false,
      },
      MerchantSale: {
        type: 'object',
        required: [
          'id', 'tx_hash', 'chain', 'record_version', 'product_id', 'product_name', 'merchant_reference',
          'receipt_number', 'vat_treatment', 'amount_raw', 'token_address', 'payer_address', 'several_payers',
          'sender_is_own_address', 'held_by', 'receiving_address', 'block_number', 'block_time', 'created_at',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          tx_hash: { type: 'string' },
          chain: { type: 'string' },
          record_version: { type: 'integer' },
          product_id: { type: 'string' },
          product_name: { type: 'string', nullable: true },
          merchant_reference: { type: 'string' },
          receipt_number: { type: 'string', nullable: true },
          vat_treatment: { type: 'string', nullable: true, enum: ['SE_25', 'REVERSE_CHARGE', null] },
          amount_raw: { type: 'string', description: 'Atomic USDC units: the sum of the chain transfers that count as revenue (not from the owner\'s own addresses). Read from the chain, never from the record.' },
          token_address: { type: 'string' },
          payer_address: { type: 'string', nullable: true, description: 'The single sender when every transfer shares one; null otherwise.' },
          several_payers: { type: 'boolean' },
          sender_is_own_address: { type: 'boolean', description: 'Every transfer in the transaction came from one of the owner\'s own addresses.' },
          held_by: { type: 'string', enum: ['account', 'stripe'], description: "`stripe` when the transaction paid a deposit address registered to the account and not the account itself (#4952); taken from the registry, never from the record." },
          receiving_address: { type: 'string', nullable: true, description: 'The registered deposit address a Stripe-held sale was received at; null for a sale into the account.' },
          block_number: { type: 'integer' },
          block_time: { type: 'string', format: 'date-time' },
          created_at: { type: 'string', format: 'date-time' },
        },
        additionalProperties: false,
      },
      MerchantDepositAddress: {
        type: 'object',
        required: ['id', 'address', 'chain', 'registered_at', 'retired_at', 'active', 'verified', 'verification'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          address: { type: 'string', description: 'Lower-case.' },
          chain: { type: 'string', description: "CAIP-2: the Sales account's network." },
          registered_at: { type: 'string', format: 'date-time' },
          retired_at: { type: 'string', format: 'date-time', nullable: true },
          active: { type: 'boolean' },
          verified: { type: 'boolean', enum: [false], description: 'Always false: Haven cannot verify a Stripe-controlled address is the owner\'s.' },
          verification: { type: 'string', description: 'The label the screens render: "Registered by you, not verified by Haven."' },
        },
        additionalProperties: false,
      },
      MerchantDepositAddressList: {
        type: 'object',
        required: ['verification', 'addresses'],
        properties: {
          verification: { type: 'string', description: 'The same label, once for the list.' },
          addresses: { type: 'array', items: { $ref: '#/components/schemas/MerchantDepositAddress' } },
        },
        additionalProperties: false,
      },
      MerchantSalesPayer: {
        type: 'object',
        required: ['kind', 'name', 'address'],
        properties: {
          kind: { type: 'string', enum: ['contact', 'own', 'wallet'], description: "`contact`: one of the caller's contacts; `own`: one of the caller's own accounts or agents (current or replaced delegate addresses); `wallet`: any other address, never labelled as a Haven user." },
          name: { type: 'string', nullable: true, description: 'The contact, account or agent name; null for a wallet.' },
          address: { type: 'string' },
        },
        additionalProperties: false,
      },
      MerchantSalesAmount: {
        type: 'object',
        required: ['count', 'amount_raw'],
        properties: { count: { type: 'integer' }, amount_raw: { type: 'string' } },
        additionalProperties: false,
      },
      /**
       * #4963: today's USDC rate in each display currency, so the Sales page
       * converts its USDC figures on the client with one rate per answer.
       * A single currency is null alone (a zero quote); the whole field is
       * null when the price read failed, and in the Sales-off empty answers.
       */
      MerchantSalesUsdcRates: {
        type: 'object',
        nullable: true,
        required: ['usd', 'eur', 'sek'],
        properties: {
          usd: { type: 'number', nullable: true },
          eur: { type: 'number', nullable: true },
          sek: { type: 'number', nullable: true },
        },
        additionalProperties: false,
        description: "Today's USDC price in each display currency (a display rate, not the rate at the time of sale). A currency is null when it has no usable quote; the whole field is null when the read failed or Sales is off.",
      },
      MerchantSalesSummary: {
        type: 'object',
        required: [
          'revenue_raw', 'revenue_in_account_raw', 'sales', 'average_sale_raw', 'without_product', 'own_moves', 'by_product',
          'by_product_other', 'by_payer', 'by_payer_other', 'unattributed', 'by_day', 'received_in_stripe',
          'usdc_rates',
        ],
        properties: {
          usdc_rates: { $ref: '#/components/schemas/MerchantSalesUsdcRates' },
          revenue_raw: { type: 'string', description: 'Atomic USDC units: sales plus payments without a product, wherever the money landed (Stripe-held sales included, #4981). Own moves are not in it.' },
          revenue_in_account_raw: { type: 'string', description: 'The part of `revenue_raw` received in the Haven account (#4981): `revenue_in_account_raw` plus `received_in_stripe.amount_raw` is `revenue_raw`. Under the active filters.' },
          sales: { type: 'integer' },
          average_sale_raw: { type: 'string', description: '`revenue_raw` divided by `sales` plus `without_product.count`, the total over every payment counted, rounded down; 0 when none (#4981).' },
          without_product: { $ref: '#/components/schemas/MerchantSalesAmount' },
          own_moves: { $ref: '#/components/schemas/MerchantSalesAmount' },
          by_product: {
            type: 'array',
            items: {
              type: 'object',
              required: ['product_id', 'label', 'sales', 'amount_raw'],
              properties: {
                product_id: { type: 'string' },
                label: { type: 'string' },
                sales: { type: 'integer' },
                amount_raw: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          by_product_other: {
            type: 'object',
            required: ['products', 'sales', 'amount_raw'],
            properties: { products: { type: 'integer' }, sales: { type: 'integer' }, amount_raw: { type: 'string' } },
            additionalProperties: false,
          },
          by_payer: {
            type: 'array',
            items: {
              type: 'object',
              required: ['payer', 'payments', 'amount_raw', 'last_paid_at'],
              properties: {
                payer: { $ref: '#/components/schemas/MerchantSalesPayer' },
                payments: { type: 'integer' },
                amount_raw: { type: 'string' },
                last_paid_at: { type: 'string', format: 'date-time', description: "The newest of this payer's revenue payments in the period (#4959)." },
              },
              additionalProperties: false,
            },
          },
          by_payer_other: {
            type: 'object',
            required: ['payers', 'payments', 'amount_raw'],
            properties: { payers: { type: 'integer' }, payments: { type: 'integer' }, amount_raw: { type: 'string' } },
            additionalProperties: false,
          },
          unattributed: {
            type: 'object',
            required: ['payments', 'amount_raw'],
            description: 'Revenue payments from several payers: not attributed in `by_payer`.',
            properties: { payments: { type: 'integer' }, amount_raw: { type: 'string' } },
            additionalProperties: false,
          },
          received_in_stripe: {
            allOf: [{ $ref: '#/components/schemas/MerchantSalesAmount' }],
            description: 'The Stripe-held part of `revenue_raw` (#4952, #4981): sales received at a registered Stripe deposit address, in no Haven balance. Own moves are left out. Counts transactions. Under the active filters.',
          },
          by_day: {
            type: 'array',
            items: {
              type: 'object',
              required: ['day', 'payments', 'sales', 'revenue_raw', 'without_product_raw', 'in_stripe_raw', 'by_product', 'other_products_raw'],
              properties: {
                day: { type: 'string', description: 'UTC calendar day, YYYY-MM-DD.' },
                payments: { type: 'integer' },
                sales: { type: 'integer' },
                revenue_raw: { type: 'string' },
                without_product_raw: { type: 'string', description: "The day's payments without a product (#4959)." },
                in_stripe_raw: { type: 'string', description: "The part of the day's `revenue_raw` received in Stripe (#4981); the rest was received in the Haven account." },
                by_product: {
                  type: 'array',
                  description: "The day's sales by product, for the products `by_product` names, largest first (#4959). With `other_products_raw` and `without_product_raw` it adds up to `revenue_raw`.",
                  items: {
                    type: 'object',
                    required: ['product_id', 'amount_raw'],
                    properties: { product_id: { type: 'string' }, amount_raw: { type: 'string' } },
                    additionalProperties: false,
                  },
                },
                other_products_raw: { type: 'string', description: "The day's sales of the products folded into `by_product_other`." },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      MerchantSalesPayment: {
        type: 'object',
        required: [
          'tx_hash', 'block_time', 'kind', 'amount_raw', 'product_id', 'product_label', 'payer', 'several_payers',
          'receipt_number', 'vat_treatment', 'held_by', 'receiving_address',
        ],
        properties: {
          tx_hash: { type: 'string' },
          block_time: { type: 'string', format: 'date-time' },
          kind: { type: 'string', enum: ['sale', 'no_product', 'own_move'] },
          amount_raw: { type: 'string', description: "The sale's amount, or the non-own transfers' sum; for an own move, what moved (no revenue)." },
          product_id: { type: 'string', nullable: true },
          product_label: { type: 'string', nullable: true, description: 'Catalogue name, else the record name, else the product id.' },
          payer: { allOf: [{ $ref: '#/components/schemas/MerchantSalesPayer' }], nullable: true },
          several_payers: { type: 'boolean' },
          receipt_number: { type: 'string', nullable: true },
          vat_treatment: { type: 'string', nullable: true, enum: ['SE_25', 'REVERSE_CHARGE', null] },
          held_by: { type: 'string', enum: ['account', 'stripe'], description: '`account` for a payment into the Sales account; `stripe` for a sale received at a registered Stripe deposit address (#4952): it counts in the summary revenue figures, split by where received (#4981), and never in a balance.' },
          receiving_address: { type: 'string', nullable: true, description: 'The registered deposit address of a Stripe-held sale; null for an account payment.' },
        },
        additionalProperties: false,
      },
      MerchantSalesPaymentsPage: {
        type: 'object',
        required: ['payments', 'next_cursor', 'total', 'usdc_rates'],
        properties: {
          usdc_rates: { $ref: '#/components/schemas/MerchantSalesUsdcRates' },
          payments: { type: 'array', items: { $ref: '#/components/schemas/MerchantSalesPayment' } },
          next_cursor: { type: 'string', nullable: true, description: 'Pass as `cursor` for the next page; null on the last page.' },
          total: { type: 'integer', description: 'How many payments the filter set has in the period, every page included (#4959).' },
        },
        additionalProperties: false,
      },
      MerchantSalesFacets: {
        type: 'object',
        required: ['products', 'payers'],
        properties: {
          products: {
            type: 'array',
            items: {
              type: 'object',
              required: ['product_id', 'label'],
              properties: { product_id: { type: 'string' }, label: { type: 'string' } },
              additionalProperties: false,
            },
          },
          payers: { type: 'array', items: { $ref: '#/components/schemas/MerchantSalesPayer' } },
        },
        additionalProperties: false,
      },
      MerchantSalesPaymentDetail: {
        allOf: [
          { $ref: '#/components/schemas/MerchantSalesPayment' },
          {
            type: 'object',
            required: ['merchant_reference', 'legs', 'usdc_rates'],
            properties: {
              usdc_rates: { $ref: '#/components/schemas/MerchantSalesUsdcRates' },
              merchant_reference: { type: 'string', nullable: true },
              legs: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['log_index', 'payer', 'amount_raw'],
                  properties: {
                    log_index: { type: 'integer', nullable: true },
                    payer: { $ref: '#/components/schemas/MerchantSalesPayer' },
                    amount_raw: { type: 'string' },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
        ],
      },
      MerchantKeyListResponse: {
        type: 'object',
        required: ['keys'],
        properties: {
          keys: { type: 'array', items: { $ref: '#/components/schemas/MerchantKey' } },
        },
        additionalProperties: false,
      },
      /**
       * #4896: the create answer — the key row plus the secret, which is
       * returned by this call only. A separate schema rather than an `allOf`
       * because `MerchantKey` is closed (`additionalProperties: false`), and
       * an `allOf` over a closed schema cannot add `secret`.
       */
      CreatedMerchantKey: {
        type: 'object',
        required: [
          'id',
          'key_prefix',
          'created_by',
          'created_at',
          'revoked_by',
          'revoked_at',
          'last_used_at',
          'secret',
        ],
        properties: {
          id: uuid,
          key_prefix: {
            type: 'string',
            pattern: '^sk_merchant_[0-9a-f]{12}$',
            description: 'The display prefix the list returns.',
          },
          created_by: { ...uuid, description: 'The user who created the key.' },
          created_at: isoDateTime,
          revoked_by: { type: ['string', 'null'], format: 'uuid' },
          revoked_at: { type: ['string', 'null'], format: 'date-time' },
          last_used_at: { type: ['string', 'null'], format: 'date-time' },
          secret: {
            type: 'string',
            pattern: '^sk_merchant_[0-9a-f]{48}$',
            description:
              'The secret. Returned by this call only; it is never stored and no later read can produce it.',
          },
        },
        additionalProperties: false,
      },
      /**
       * #4899: one product in the merchant's catalogue, as the kit's discovery
       * document lists it. `price_atomic` is the merchant's own atomic USDC
       * amount as a decimal string — a LABEL here, never charged by this slice.
       * `offered` is false for a product the document no longer lists; the row
       * stays so a past sale keeps its name.
       */
      MerchantCatalogueProduct: {
        type: 'object',
        required: [
          'product_id',
          'name',
          'description',
          'route',
          'model',
          'price_atomic',
          'network',
          'output_token_cap',
          'offered',
          'removed_at',
        ],
        properties: {
          product_id: {
            type: 'string',
            description: "The kit's stable product id (the products file's `id`), which a sale record also carries.",
          },
          name: { type: ['string', 'null'], description: 'The human name, or null when the document has none.' },
          description: { type: ['string', 'null'] },
          route: { type: ['string', 'null'], description: '`METHOD /path`, as the document spells it.' },
          model: { type: ['string', 'null'] },
          price_atomic: {
            type: 'string',
            pattern: '^[0-9]{1,78}$',
            description:
              'The price in whole atomic USDC units, as a decimal string. Display only: this slice never charges it.',
          },
          network: { type: 'string', description: "CAIP-2 identifier of the document's network." },
          output_token_cap: { type: ['integer', 'null'], minimum: 0 },
          offered: {
            type: 'boolean',
            description: 'False when the document no longer lists the product. The row is kept so a past sale keeps its name.',
          },
          removed_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When the product stopped being offered, or null while it is offered.',
          },
        },
        additionalProperties: false,
      },
      /**
       * #4899: the merchant catalogue — the deployment address, the outcome of
       * the last read, and the product list. `last_read_status` is the outcome
       * of the last ATTEMPT, so an unreachable kit shows `unreachable` with the
       * last good list still in `products`. `mismatch` is true when the
       * document's receiving address or network is not this account's; its
       * products are not in the list.
       */
      MerchantCatalogueState: {
        type: 'object',
        required: [
          'deployment_url',
          'last_read_at',
          'last_read_status',
          'last_read_detail',
          'mismatch',
          'mismatch_reason',
          'document_name',
          'document_operator_name',
          'document_network',
          'document_pay_to',
          'document_updated',
          'products',
        ],
        properties: {
          deployment_url: {
            type: ['string', 'null'],
            description: 'The public address of the kit deployment the owner saved, or null when none is saved.',
          },
          last_read_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When Haven last TRIED to read the document, or null when it never has.',
          },
          last_read_status: {
            type: 'string',
            enum: ['never', 'ok', 'unreachable', 'malformed', 'mismatch', 'refused'],
            description:
              'The outcome of the last read: `ok` (the list matches the document), `unreachable` (no answer), `malformed` (not a kit document), `mismatch` (not this account\'s deployment), `refused` (the address is not one Haven reads), `never` (no read yet).',
          },
          last_read_detail: {
            type: ['string', 'null'],
            description: 'The machine reason and detail of the last read, for the owner and for support.',
          },
          mismatch: {
            type: 'boolean',
            description: "True when the document's receiving address or network is not the merchant account's.",
          },
          mismatch_reason: { type: ['string', 'null'] },
          document_name: { type: ['string', 'null'], description: 'What the last GOOD document called the endpoint.' },
          document_operator_name: { type: ['string', 'null'] },
          document_network: { type: ['string', 'null'], description: 'The CAIP-2 network the last good document named.' },
          document_pay_to: {
            type: ['string', 'null'],
            description:
              'The receiving address the last good document named. A LABEL: it is compared against the account\'s own address and never used as a payment destination.',
          },
          document_updated: { type: ['string', 'null'] },
          products: {
            type: 'array',
            items: { $ref: '#/components/schemas/MerchantCatalogueProduct' },
            description: 'The product list, offered products first.',
          },
        },
        additionalProperties: false,
      },
      /**
       * Agent label (#3167). A tag in the user's own vocabulary, carried by
       * zero or more agents. DISPLAY/CATEGORIZATION ONLY — nothing in the
       * delegation, budget, or on-chain enforcement path may read it.
       * `color` is one of the shared palette's names (core's
       * `LABEL_COLORS`), never raw CSS: the frontend maps each name onto the
       * v2 token pair it belongs to, so chips follow the active theme.
       */
      Label: {
        type: 'object',
        required: ['id', 'name', 'color', 'created_at'],
        properties: {
          id: uuid,
          /**
           * The label's name, lowercased (one name per user on lower(name);
           * "Prod" and "prod" are the same label). Max 64 characters.
           */
          name: { type: 'string', minLength: 1, maxLength: 64 },
          color: { type: 'string', enum: ['neutral', 'brand', 'success', 'debit'] },
          created_at: isoDateTime,
        },
      },
      LabelListResponse: {
        type: 'object',
        required: ['labels'],
        properties: {
          labels: { type: 'array', items: { $ref: '#/components/schemas/Label' } },
        },
        additionalProperties: false,
      },
      CreateLabelRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 64 },
          color: { type: 'string', enum: ['neutral', 'brand', 'success', 'debit'] },
        },
        additionalProperties: false,
      },
      UpdateLabelRequest: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 64 },
          color: { type: 'string', enum: ['neutral', 'brand', 'success', 'debit'] },
        },
        additionalProperties: false,
      },
      /**
       * Agent organization (#3164) — one node of the user's folder tree.
       * DISPLAY/CATEGORIZATION ONLY: nothing in the delegation, budget, or
       * on-chain enforcement path may read it. `agent_count` counts agents
       * filed DIRECTLY under the folder (sub-organization members are not
       * folded in — the tree renders the count on the node the agents sit in).
       */
      Organization: {
        type: 'object',
        required: ['id', 'parent_organization_id', 'name', 'created_at', 'updated_at', 'agent_count'],
        properties: {
          id: uuid,
          /** The parent folder, or null for a top-level organization. */
          parent_organization_id: { anyOf: [uuid, { type: 'null' }] },
          /** Trimmed; unique among siblings under the same parent, case-insensitively. Max 64 characters. */
          name: { type: 'string', minLength: 1, maxLength: 64 },
          created_at: isoDateTime,
          updated_at: isoDateTime,
          agent_count: { type: 'integer', minimum: 0 },
        },
        additionalProperties: false,
      },
      OrganizationListResponse: {
        type: 'object',
        required: ['organizations'],
        properties: {
          organizations: {
            type: 'array',
            items: { $ref: '#/components/schemas/Organization' },
          },
        },
        additionalProperties: false,
      },
      CreateOrganizationRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 64 },
          /** Omit for a top-level organization. Must be an organization the caller owns. */
          parent_organization_id: uuid,
        },
        additionalProperties: false,
      },
      UpdateOrganizationRequest: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 64 },
          /**
           * Three-state by presence: the key present (null included) MOVES —
           * null is the top level; the key absent keeps the current parent.
           */
          parent_organization_id: { anyOf: [uuid, { type: 'null' }] },
        },
        additionalProperties: false,
        description: 'Rename and/or move. An empty object is accepted and changes nothing.',
      },
      DeleteOrganizationResponse: {
        type: 'object',
        required: ['ok'],
        properties: {
          ok: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      /**
       * Owner company details (#3332), behind `HAVEN_OWNER_COMPANY_DETAILS`.
       * Onboarding data about the SIGNED-IN OWNER, not an organization the
       * owner's agents belong to and not a passport tier — see
       * `docs/product/agent-passport.md`'s onboarding-data paragraph. VIES
       * `valid` is never rendered as "verified" anywhere this shape reaches.
       */
      CompanyDetails: {
        type: 'object',
        required: [
          'legal_name',
          'country',
          'org_number',
          'vat_number',
          'vies_status',
          'vies_checked_at',
          'receipt_email',
          'billing_address',
          'shipping_address',
          'created_at',
          'updated_at',
        ],
        properties: {
          legal_name: { type: 'string', minLength: 1, maxLength: 200 },
          country: { type: 'string', pattern: '^[A-Z]{2}$', description: 'ISO 3166-1 alpha-2.' },
          org_number: {
            type: 'string',
            minLength: 1,
            maxLength: 32,
            description: 'For a sole trader this is the personal identity number — see docs/product/owner-company-details.md.',
          },
          vat_number: { type: ['string', 'null'], description: 'Normalised: uppercase, no spaces.' },
          vies_status: {
            type: ['string', 'null'],
            enum: ['pending', 'valid', 'invalid', 'not_verifiable', null],
          },
          vies_checked_at: { type: ['string', 'null'], format: 'date-time' },
          /**
           * #4870. Always present, `null` when the owner has not saved one.
           * The sign-up email is never substituted here: the form suggests it
           * as a prefill, and nothing is stored until the owner saves.
           */
          receipt_email: {
            type: ['string', 'null'],
            maxLength: 254,
            description: 'Where a merchant should send the receipt. Null when not saved.',
          },
          billing_address: {
            anyOf: [{ $ref: '#/components/schemas/OwnerAddress' }, { type: 'null' }],
            description: 'Structured billing address. Null when not saved.',
          },
          shipping_address: {
            anyOf: [{ $ref: '#/components/schemas/OwnerAddress' }, { type: 'null' }],
            description: 'Structured shipping address. Null when not saved.',
          },
          created_at: isoDateTime,
          updated_at: isoDateTime,
        },
        additionalProperties: false,
      },
      /**
       * The structured address shape (#4870), owned by
       * `docs/architecture/13-checkout-details.md` § *The address shape* and
       * shared with the merchant-facing answer #4871 builds. `line1`, `city`
       * and `country` are required; an absent optional member is omitted from
       * the JSON, never sent as `null` or as an empty string. The lengths are
       * Haven's own bounds, not a validation that the address exists.
       */
      OwnerAddress: {
        type: 'object',
        required: ['line1', 'city', 'country'],
        properties: {
          line1: { type: 'string', minLength: 1, maxLength: 70 },
          line2: { type: 'string', maxLength: 70 },
          line3: { type: 'string', maxLength: 70 },
          city: { type: 'string', minLength: 1, maxLength: 50 },
          postCode: { type: 'string', maxLength: 16 },
          subdivision: { type: 'string', maxLength: 6, description: 'ISO 3166-2 subdivision code, e.g. "SE-AB".' },
          country: { type: 'string', minLength: 2, maxLength: 2, description: 'ISO 3166-1 alpha-2, uppercase.' },
        },
        additionalProperties: false,
      },
      UpsertCompanyDetailsRequest: {
        type: 'object',
        required: ['legal_name', 'country', 'org_number'],
        properties: {
          legal_name: { type: 'string', minLength: 1, maxLength: 200 },
          country: { type: 'string', minLength: 2, maxLength: 2 },
          org_number: { type: 'string', minLength: 1, maxLength: 32 },
          /** Omit or null clears it. Setting or changing it re-runs the VIES check asynchronously. */
          vat_number: { type: ['string', 'null'], maxLength: 32 },
          /**
           * #4870. OMITTED keeps the stored value; `null` clears it. The
           * email SHAPE is checked in the route's own validation (so a bad
           * address answers the route's `400 { error }`), while the length
           * bound lives here and is enforced by the request-validation
           * plugin — one schema, no hand-written second copy.
           */
          receipt_email: { type: ['string', 'null'], maxLength: 254 },
          /**
           * #4870. OMITTED keeps the stored value; `null` clears it. The
           * address's required members and lengths are the spec's; the
           * semantic checks (a two-letter country, control characters) are
           * the route's, so they answer its `400 { error }` shape.
           */
          billing_address: {
            anyOf: [{ $ref: '#/components/schemas/OwnerAddress' }, { type: 'null' }],
          },
          shipping_address: {
            anyOf: [{ $ref: '#/components/schemas/OwnerAddress' }, { type: 'null' }],
          },
        },
        additionalProperties: false,
      },
      DeleteCompanyDetailsResponse: {
        type: 'object',
        required: ['ok'],
        properties: {
          ok: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      /**
       * Per-agent x402 tax declaration opt-in (#3426, wg-tax #5 §2.1). The
       * toggle changes one agent's own opt-in bit and nothing else — it
       * grants no spending authority. The declaration content schema is the
       * UNSIGNED §2.1 subset, deliberately closed: no `signature` (this
       * slice signs nothing, #3427 signs), no `principalId` /
       * `principalAttributionHash` (the SDK computes those locally), and no
       * company-details fields the declaration does not state.
       */
      UpsertAgentTaxDeclarationRequest: {
        type: 'object',
        required: ['tax_declaration_enabled'],
        properties: {
          tax_declaration_enabled: {
            type: 'boolean',
            description: 'True opts THIS agent in; false withdraws the opt-in (never refused).',
          },
        },
        additionalProperties: false,
      },
      AgentTaxDeclarationState: {
        type: 'object',
        required: ['id', 'tax_declaration_enabled'],
        properties: {
          id: uuid,
          tax_declaration_enabled: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      AgentTaxDeclarationUnavailableReason: {
        type: 'string',
        enum: ['feature_disabled', 'disabled', 'no_company_details', 'vies_not_valid'],
        description:
          'Why no declaration content is available: the deployment flag is off, the agent is not opted in, no VAT number is saved, or VIES is anything-but-valid at read time.',
      },
      AgentTaxDeclaration: {
        type: 'object',
        required: ['version', 'jurisdiction', 'taxableStatus', 'taxId', 'validUntil'],
        properties: {
          version: {
            type: 'string',
            enum: ['x402-tax-1'],
            description: 'The §2.1 version discriminator of the first profile.',
          },
          jurisdiction: {
            type: 'string',
            pattern: '^[A-Z]{2}$',
            description:
              'ISO 3166-1 alpha-2 — the owner\'s saved country. Never derived from the VAT number\'s prefix.',
          },
          taxableStatus: {
            type: 'string',
            enum: ['TAXABLE_PERSON'],
          },
          taxId: {
            type: 'string',
            description: 'The owner\'s saved VAT number, normalised (uppercase, no spaces).',
          },
          validUntil: {
            type: 'integer',
            description:
              'Integer MILLISECONDS. The lesser of now + 24h and the VIES check\'s completion time + 24h — the check\'s own freshness caps the declaration.',
          },
        },
        additionalProperties: false,
      },
      AgentTaxDeclarationContent: {
        oneOf: [
          {
            type: 'object',
            required: ['available', 'declaration'],
            properties: {
              available: { type: 'boolean', enum: [true] },
              declaration: { $ref: '#/components/schemas/AgentTaxDeclaration' },
            },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['available', 'reason'],
            properties: {
              available: { type: 'boolean', enum: [false] },
              reason: { $ref: '#/components/schemas/AgentTaxDeclarationUnavailableReason' },
            },
            additionalProperties: false,
          },
        ],
      },
      /**
       * #4871: the owner's per-agent checkout-details sharing switch. One
       * boolean, the same shape as the tax-declaration toggle.
       */
      UpsertAgentCheckoutDetailsSharingRequest: {
        type: 'object',
        required: ['checkout_details_sharing_enabled'],
        properties: {
          checkout_details_sharing_enabled: {
            type: 'boolean',
            description:
              'True lets THIS agent share the owner’s saved checkout details; false withdraws sharing (never refused).',
          },
        },
        additionalProperties: false,
      },
      AgentCheckoutDetailsSharingState: {
        type: 'object',
        required: ['id', 'checkout_details_sharing_enabled'],
        properties: {
          id: uuid,
          checkout_details_sharing_enabled: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      AgentCheckoutDetailsUnavailableReason: {
        type: 'string',
        enum: ['feature_disabled', 'disabled', 'no_details'],
        description:
          'Why no checkout details are available: the deployment flag is off, sharing is off for this agent, or the owner has saved none of the three fields.',
      },
      /**
       * #4871: the details the agent may share, under the names and address
       * shape `docs/architecture/13-checkout-details.md` §2 decides. Every
       * member is optional because the owner may have saved only some of
       * them; an absent member is OMITTED, never `null`. In particular
       * `receipt_email` is present only when the owner saved one — the
       * sign-up email is never used as a fallback.
       */
      AgentCheckoutDetails: {
        type: 'object',
        properties: {
          receipt_email: {
            type: 'string',
            description:
              'The receipt email the owner saved. Absent when none is saved — never the sign-up email.',
          },
          billing_address: { $ref: '#/components/schemas/OwnerAddress' },
          shipping_address: { $ref: '#/components/schemas/OwnerAddress' },
        },
        additionalProperties: false,
      },
      AgentCheckoutDetailsContent: {
        oneOf: [
          {
            type: 'object',
            required: ['available', 'checkout_details'],
            properties: {
              available: { type: 'boolean', enum: [true] },
              checkout_details: { $ref: '#/components/schemas/AgentCheckoutDetails' },
            },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['available', 'reason'],
            properties: {
              available: { type: 'boolean', enum: [false] },
              reason: { $ref: '#/components/schemas/AgentCheckoutDetailsUnavailableReason' },
            },
            additionalProperties: false,
          },
        ],
      },
      /**
       * FULL REPLACEMENT is the mutation: the agent ends up carrying exactly
       * this set. An empty array clears the agent's labels — that is the
       * editor's "remove every chip", not a refused no-op.
       */
      ReplaceAgentLabelsRequest: {
        type: 'object',
        required: ['label_ids'],
        properties: {
          label_ids: {
            type: 'array',
            items: uuid,
            maxItems: 32,
          },
        },
        additionalProperties: false,
      },
      AgentLabelsResponse: {
        type: 'object',
        required: ['labels'],
        properties: {
          labels: { type: 'array', items: { $ref: '#/components/schemas/Label' } },
        },
        additionalProperties: false,
      },
      AgentConnectionSetupState: {
        type: 'string',
        enum: [
          'awaiting_connection',
          'connected_local',
          'awaiting_wallet_approval',
          'approval_in_progress',
          'proposed',
          'active',
          'expired',
          'cancelled',
          'failed',
        ],
        description: 'Connect Agent 2 setup state. Pending/proposed states are not payment authority.',
      },
      AgentConnectionAllowanceInput: {
        type: 'object',
        description:
          'One requested budget on a connect setup. Its `allowance_amount` is ATOMIC — the opposite shape to ' +
          'the identically named field on AgentAllowance, which is the human-decimal delegation projection (#2295).',
        required: ['token_address', 'token_symbol', 'allowance_amount', 'reset_period_min'],
        properties: {
          token_address: address,
          token_symbol: tokenSymbol,
          allowance_amount: allowanceAtomicAmount,
          reset_period_min: allowanceResetPeriodMin,
        },
        additionalProperties: false,
      },
      AgentConnectionAllowance: {
        allOf: [
          { $ref: '#/components/schemas/AgentConnectionAllowanceInput' },
          {
            type: 'object',
            properties: { id: uuid },
          },
        ],
      },
      AgentConnectionWallet: {
        type: 'object',
        required: ['id', 'name', 'address', 'chain_id', 'network'],
        properties: {
          id: uuid,
          name: { type: 'string' },
          address,
          chain_id: { type: 'integer' },
          network: { type: 'string' },
        },
        additionalProperties: false,
      },
      AgentConnectionConnector: {
        type: 'object',
        properties: {
          connector_version: { type: ['string', 'null'] },
          environment_label: { type: 'string' },
          runtime_version: { type: 'string' },
          config_target: { type: 'string' },
        },
        additionalProperties: false,
      },
      AgentConnectionInstallStatus: {
        type: 'object',
        properties: {
          runtime: { type: 'string' },
          runtime_mcp_mode: { type: 'string' },
          connector_version: { type: 'string' },
          hosted_mcp_configured: { type: 'boolean' },
          local_signer_configured: { type: 'boolean' },
          local_mcp_configured: { type: 'boolean' },
          credential_files_written: { type: 'boolean' },
          signer_acknowledged: { type: 'boolean' },
          local_mcp_acknowledged: { type: 'boolean' },
          activation_command_available: { type: 'boolean' },
          /**
           * True when the browser-hosted manual credential fallback created
           * this setup. The user must still save the one-time credential and
           * approve the normal owner-signed agent budget.
           */
          manual_credential_fallback: { type: 'boolean' },
          /**
           * #1445: the connector reports this and the backend persists it
           * (`agent-connection-setup.ts`), but the schema omitted it — and this
           * schema is `additionalProperties: false`, so the spec actively
           * FORBADE a field the API sends. A strict generated client would have
           * rejected a valid response.
           */
          skill_installed: { type: 'boolean' },
          probe_result: { type: 'string' },
          restart_required: { type: 'boolean' },
          next_user_action: { type: 'string' },
          error_code: { type: ['string', 'null'] },
          environment_label: { type: 'string' },
          /**
           * #2561. The other agent directories the connector found on the
           * machine, so the dashboard can offer the owner a one-click revoke
           * of what this setup superseded. The connector never revokes:
           * `POST /agents/:id/revoke` is owner-authenticated, and an agent
           * credential retiring a sibling agent is the "agent editing its own
           * authority" the re-key routes refuse.
           *
           * A TRI-STATE, and the null is the point. A list means the scan ran
           * and found these; `[]` means it ran and found none; `null` means it
           * could not run. Absent means this report said nothing about it and
           * the jsonb merge left whatever an earlier report wrote. Collapsing
           * null into `[]` would have the dashboard tell an owner "nothing to
           * revoke" about a machine nobody managed to read.
           *
           * The ids are shaped, not trusted: the connector falls back to the
           * directory name when an `identity.json` exists but will not parse,
           * so an entry here is not necessarily an agent id at all. Ownership
           * is resolved on read against the caller's own agents.
           */
          superseded_agent_ids: {
            type: ['array', 'null'],
            items: { type: 'string', maxLength: 120 },
            maxItems: 50,
          },
          last_probe_at: { anyOf: [isoDateTime, { type: 'string' }] },
        },
        additionalProperties: false,
      },
      CreateAgentConnectionSetupRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          account_id: {
            ...uuid,
            description:
              'The linked account the agent spends from. The retired `safe_id` spelling is REFUSED with a 400 naming this field (#2914) rather than ignored.',
          },
          safe_id: {
            ...uuid,
            deprecated: true,
            description:
              'RETIRED (#2914) and REFUSED, not accepted — declared here only so the request-validation layer agrees with the handler, which applies the same reliance rule as `POST /agents`: `safe_id` alone refuses, both-and-matching is accepted, both-and-disagreeing refuses. Undeclared under `additionalProperties: false` it would be rejected by ajv before the handler ever ran.',
          },
          runtime: { type: 'string' },
          local_mcp: {
            type: 'boolean',
            description:
              'Legacy local-MCP opt-in (#3032: sent by the dashboard, `useAgentConnectionSetup.ts`, whenever the owner picked local MCP). `true` with an explicit runtime outside Claude Code / Codex / Cowork is refused with 400; otherwise it records the preference.',
          },
          allowances: {
            type: 'array',
            items: { $ref: '#/components/schemas/AgentConnectionAllowanceInput' },
          },
          issue_passport: {
            type: 'boolean',
            description:
              'Opt in to an L0 Agent Passport for the agent this setup creates. Default false. Ignored, and no passport row is recorded, when the account is not `passport_issuable` (#4719).',
          },
          source: {
            type: 'string',
            maxLength: 64,
            description:
              'Discovery-source slug for connect attribution (#2302) — e.g. 402-page, registry, template, skill. Sanitized server-side; a malformed value is stored as null rather than refused.',
          },
          via: {
            type: 'string',
            enum: ['agent'],
            description:
              'Agent hand-off marker (#2522). Present when the link the user followed was pasted by an agent. An ENUM, not a slug like `source`: it answers one closed question and the agent-driven funnel is segmented on it, so a free-text field would let a link author write anything into that metric. Sanitized server-side; any other value is stored as null rather than refused.',
          },
        },
        additionalProperties: false,
      },
      CreateAgentConnectionSetupResponse: {
        type: 'object',
        required: [
          'setup_id',
          'status',
          'setup_token',
          'expires_at',
          'connector_command',
          'connector_package',
          'setup_prompt',
          'approval_url',
        ],
        properties: {
          setup_id: uuid,
          status: { $ref: '#/components/schemas/AgentConnectionSetupState' },
          setup_token: { type: 'string', pattern: '^hv_setup_' },
          expires_at: isoDateTime,
          connector_command: { type: 'string' },
          /**
           * #2422: the npm package spec named inside `connector_command`,
           * exposed on its own so a client never has to parse the command or
           * restate the literal. The dist-tag is deployment configuration
           * (`HAVEN_CONNECTOR_CHANNEL`, default `latest`), so a hard-coded
           * client-side `@latest` is wrong on the dev backend.
           *
           * REQUIRED, not optional, and deliberately so: the backend always
           * emits it, and making it optional would push a fallback literal
           * back into the client — the exact restatement this field removes.
           *
           * The generated type is therefore non-nullable `string`, while the
           * frontend still handles its ABSENCE (`setup-copy.ts`'s optional
           * `connectorPackage`). That mismatch is intentional and is not a
           * type to loosen: the contract says every backend that speaks this
           * spec sends the field, and the defensive branch exists only for the
           * minutes of a rolling deploy in which a NEW frontend polls an OLD
           * backend that predates it. Loosening the type would license a
           * permanent client-side fallback; deleting the branch would render
           * `undefined` into a command during that window.
           */
          connector_package: { type: 'string', pattern: '^@haven_ai/connect@[a-z][a-z0-9-]{0,31}$' },
          setup_prompt: { type: 'string' },
          /**
           * #2522: the link that lands a human on this setup's budget
           * approval. ABSOLUTE, against the same-origin rule the discovery
           * artifacts follow (#2520), because the connector prints it into a
           * terminal and an agent pastes it into a chat — a bare path resolves
           * against nothing there. The host is `FRONTEND_URL`, never a literal.
           *
           * REQUIRED for the same reason `connector_package` is: the backend
           * always emits it, and an optional field pushes a URL-assembling
           * fallback back into every client, which is the restatement this
           * field exists to remove.
           */
          approval_url: { type: 'string', format: 'uri' },
        },
        additionalProperties: false,
      },
      ResolveAgentConnectionSetupRequest: {
        type: 'object',
        required: ['setup_token'],
        properties: {
          setup_token: { type: 'string', pattern: '^hv_setup_' },
          connector_version: { type: 'string' },
          runtime: { type: 'string' },
        },
        additionalProperties: false,
      },
      ResolveAgentConnectionSetupResponse: {
        type: 'object',
        required: ['setup_id', 'status', 'agent', 'haven_wallet', 'agent_budget', 'hosted_mcp_url', 'challenge'],
        properties: {
          setup_id: uuid,
          status: { $ref: '#/components/schemas/AgentConnectionSetupState' },
          agent: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              description: { type: ['string', 'null'] },
            },
            additionalProperties: false,
          },
          haven_wallet: { $ref: '#/components/schemas/AgentConnectionWallet' },
          agent_budget: {
            type: 'array',
            items: { $ref: '#/components/schemas/AgentConnectionAllowance' },
          },
          hosted_mcp_url: { type: 'string', format: 'uri' },
          challenge: {
            type: 'object',
            required: ['id', 'message', 'expires_at'],
            properties: {
              id: uuid,
              message: { type: 'string' },
              expires_at: isoDateTime,
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      RegisterAgentConnectionSetupRequest: {
        type: 'object',
        required: [
          'setup_token',
          'challenge_id',
          'delegate_address',
          'proof_signature',
          'api_key_hash',
          'api_key_prefix',
        ],
        properties: {
          setup_token: { type: 'string', pattern: '^hv_setup_' },
          challenge_id: uuid,
          delegate_address: address,
          proof_signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$' },
          api_key_hash: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
          api_key_prefix: { type: 'string', pattern: '^sk_agent_[0-9a-f]{3}$' },
          runtime: { type: 'string' },
          run_mode: {
            type: 'string',
            enum: ['json', 'prose'],
            description:
              "#2528: how the connector was invoked — 'json' when `--json` was passed, 'prose' otherwise. The connector is the only party that can report this: the request is identical over the wire either way. Optional, because a connector older than #2528 sends nothing and registers unchanged; an unrecognised value is refused with 400 rather than stored, since this dimension segments the onboarding funnel and a value nothing recognises must not enter it silently. Case and surrounding whitespace are normalised before storage.",
          },
          connector_version: { type: 'string' },
          mcp_server_name: {
            type: 'string',
            description:
              'The MCP server name the connector wired this agent under (#3032: sent by `@haven_ai/connect`, `api.ts` `registerSetup`). Normalised server-side: trimmed, and an empty, over-64-character or otherwise malformed name is stored as null rather than refused.',
          },
          connector_context: { $ref: '#/components/schemas/AgentConnectionConnector' },
          install_capabilities: {
            type: 'object',
            properties: {
              can_write_runtime_config: { type: 'boolean' },
              restart_required: { type: 'boolean' },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      RegisterAgentConnectionSetupResponse: {
        type: 'object',
        required: ['setup_id', 'agent_id', 'status', 'agent_status', 'api_key_prefix', 'api_key_scope', 'delegate_address', 'hosted_mcp_url', 'next_action', 'approval_url'],
        properties: {
          setup_id: uuid,
          agent_id: uuid,
          status: { $ref: '#/components/schemas/AgentConnectionSetupState' },
          agent_status: { type: 'string', enum: ['pending_approval'] },
          api_key_prefix: { type: 'string', pattern: '^sk_agent_' },
          api_key_scope: { type: 'string', enum: ['setup_pending'] },
          delegate_address: address,
          hosted_mcp_url: { type: 'string', format: 'uri' },
          next_action: { type: 'string', enum: ['return_to_haven_for_wallet_approval'] },
          /**
           * #2528: the same absolute link the create (201) and status
           * responses already return for this setup, so the connector can
           * print a destination instead of "return to Haven and approve" and
           * an agent relays a link rather than a sentence. Carries no secret —
           * the setup id is already in the connector's own outcome record, and
           * the setup TOKEN never appears in it.
           */
          approval_url: { type: 'string', format: 'uri' },
          passport_requested: {
            type: 'boolean',
            description: 'True when the setup opted in and its account is `passport_issuable` on this deployment (#4719): an issuable rail on a passport chain whose schema UID and receipt verifier are both configured here.',
          },
        },
        additionalProperties: false,
      },
      PendingAgentConnectionSetup: {
        type: 'object',
        required: ['setup_id', 'name', 'expires_at'],
        properties: {
          setup_id: uuid,
          name: { type: 'string' },
          expires_at: isoDateTime,
        },
        additionalProperties: false,
      },
      PendingAgentConnectionSetupsResponse: {
        type: 'object',
        required: ['setups'],
        properties: {
          setups: {
            type: 'array',
            items: { $ref: '#/components/schemas/PendingAgentConnectionSetup' },
          },
        },
        additionalProperties: false,
      },
      AgentConnectionSetupStatus: {
        type: 'object',
        required: [
          'setup_id',
          'status',
          'agent',
          'haven_wallet',
          'agent_budget',
          'connector_package',
          'install_status',
          'approval',
          'approval_url',
        ],
        properties: {
          setup_id: uuid,
          agent_id: { anyOf: [uuid, { type: 'null' }] },
          /** #2522: identical to the create response's, and stable across polls. */
          approval_url: { type: 'string', format: 'uri' },
          status: { $ref: '#/components/schemas/AgentConnectionSetupState' },
          expires_at: isoDateTime,
          agent: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              description: { type: ['string', 'null'] },
            },
            additionalProperties: false,
          },
          haven_wallet: { $ref: '#/components/schemas/AgentConnectionWallet' },
          agent_budget: {
            type: 'array',
            items: { $ref: '#/components/schemas/AgentConnectionAllowance' },
          },
          delegate_address: { anyOf: [address, { type: 'null' }] },
          api_key_prefix: { type: ['string', 'null'] },
          runtime: { type: ['string', 'null'] },
          /** #2422 — see CreateAgentConnectionSetupResponse.connector_package. */
          connector_package: { type: 'string', pattern: '^@haven_ai/connect@[a-z][a-z0-9-]{0,31}$' },
          connector: { $ref: '#/components/schemas/AgentConnectionConnector' },
          install_status: { $ref: '#/components/schemas/AgentConnectionInstallStatus' },
          approval: {
            type: 'object',
            required: ['account_tx_hash', 'tx_hash', 'status'],
            properties: {
              account_tx_hash: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{64}$' },
              tx_hash: { type: ['string', 'null'], pattern: '^0x[0-9a-fA-F]{64}$' },
              status: { type: 'string' },
            },
            additionalProperties: false,
          },
          failure_reason: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      UpdateConnectorInstallStatusRequest: {
        type: 'object',
        properties: {
          setup_token: { type: 'string', pattern: '^hv_setup_' },
          runtime: { type: 'string' },
          runtime_mcp_mode: { type: 'string' },
          connector_version: { type: 'string' },
          hosted_mcp_configured: { type: 'boolean' },
          local_signer_configured: { type: 'boolean' },
          local_mcp_configured: { type: 'boolean' },
          credential_files_written: { type: 'boolean' },
          signer_acknowledged: { type: 'boolean' },
          local_mcp_acknowledged: { type: 'boolean' },
          activation_command_available: { type: 'boolean' },
          probe_result: { type: 'string' },
          restart_required: { type: 'boolean' },
          next_user_action: { type: 'string' },
          error_code: { type: ['string', 'null'] },
          environment_label: { type: 'string' },
          skill_installed: {
            type: 'boolean',
            description: 'Whether the connector installed the Haven agent skill for this runtime (#3032: sent by `@haven_ai/connect`, `api.ts`).',
          },
          superseded_agent_ids: {
            type: ['array', 'null'],
            items: { type: 'string' },
            description:
              'Other agent directories the connector found on this machine (#2561, #3032: sent by `@haven_ai/connect`, `api.ts` `updateInstallStatus`). A tri-state: a list (found these), `[]` (scanned, found none), `null` (the scan could not run). Not trusted beyond its shape: entries are trimmed, path- or secret-shaped strings dropped, and the list capped server-side rather than refused.',
          },
        },
        additionalProperties: false,
      },
      RecordRetiredAgentsRequest: {
        type: 'object',
        required: ['retired_agent_ids'],
        properties: {
          retired_agent_ids: {
            type: 'array',
            items: uuid,
            minItems: 1,
            maxItems: 32,
            uniqueItems: true,
            description: 'Ids of the agents `--replace` retired on this machine.',
          },
        },
        additionalProperties: false,
      },
      RecordRetiredAgentsResponse: {
        type: 'object',
        required: ['setup_id', 'recorded_agent_ids'],
        properties: {
          setup_id: uuid,
          recorded_agent_ids: {
            type: 'array',
            items: uuid,
            description: 'The subset of the reported ids that was stamped (same user, not the caller itself).',
          },
        },
        additionalProperties: false,
      },
      AgentSupersession: {
        type: ['object', 'null'],
        required: ['agent_id', 'superseded_at'],
        properties: {
          agent_id: { ...uuid, description: 'The agent that replaced this one (#3772).' },
          superseded_at: isoDateTime,
        },
        additionalProperties: false,
        description:
          '#3772: set when `@haven_ai/connect --replace` retired this agent in favour of a newer one — a stale-duplicate WARNING. Reporting metadata only: this agent\'s budget, status and credentials are unchanged. Null when never superseded, when the replacement has since been revoked or archived, or when the read failed.',
      },
      UpdateConnectorInstallStatusResponse: {
        type: 'object',
        required: ['setup_id', 'status', 'install_status'],
        properties: {
          setup_id: uuid,
          status: { $ref: '#/components/schemas/AgentConnectionSetupState' },
          install_status: { $ref: '#/components/schemas/AgentConnectionInstallStatus' },
        },
        additionalProperties: false,
      },
      AgentConnectionConnectorStatus: {
        type: 'object',
        required: ['status', 'approved_budget'],
        properties: {
          status: { $ref: '#/components/schemas/AgentConnectionSetupState' },
          approved_budget: {
            // Non-null only once the setup is active — the summary the
            // connector celebrates with. Never spend authority.
            oneOf: [
              {
                type: 'object',
                required: ['token_symbol', 'token_address', 'amount', 'reset_period_min'],
                properties: {
                  token_symbol: { type: 'string' },
                  token_address: address,
                  amount: { type: 'string' },
                  reset_period_min: { type: 'integer' },
                },
                additionalProperties: false,
              },
              { type: 'null' },
            ],
          },
        },
        additionalProperties: false,
      },
      AgentAllowance: {
        type: 'object',
        description:
          'One element of an agent\'s derived budget view (GET /agents, GET /agents/{id}, PUT /agents/{id}; POST /agents carries it as a literal empty array). ' +
          'Projected from the agent\'s active, unexpired delegations, never from stored allowance rows (#1090/#2020). ' +
          'Its `allowance_amount` is HUMAN-DECIMAL — the opposite shape to the identically named field on ' +
          'AgentConnectionAllowance, which is atomic (#2295).',
        required: ['id', 'agent_id', 'token_address', 'token_symbol', 'allowance_amount', 'reset_period_min'],
        properties: {
          id: uuid,
          agent_id: uuid,
          token_address: address,
          token_symbol: { type: 'string' },
          allowance_amount: allowanceHumanAmount,
          reset_period_min: { type: 'integer' },
        },
        additionalProperties: false,
      },
      Agent: {
        type: 'object',
        // #2914: the `safe_*` twins #2907 added and the dual-emit mapper that
        // fed them (`openapi/wire-aliases.ts`) are both deleted. `account_*`
        // is the only spelling on this schema.
        required: [
          'id', 'name', 'delegate_address',
          'account_id', 'account_address', 'account_name', 'account_chain_id',
          'api_key_prefix', 'status', 'created_at', 'allowances', 'labels',
          'organization_id', 'tax_declaration_enabled', 'avatar_tint',
          'checkout_details_sharing_enabled',
        ],
        properties: {
          id: uuid,
          name: { type: 'string' },
          description: { type: ['string', 'null'] },
          delegate_address: { anyOf: [address, { type: 'null' }] },
          account_id: { anyOf: [uuid, { type: 'null' }] },
          account_address: { anyOf: [address, { type: 'null' }] },
          account_name: { type: ['string', 'null'] },
          account_chain_id: { type: ['integer', 'null'] },
          /** 'delegator_hybrid' = delegation rail; frontends branch budget UX on it. */
          account_type: { type: ['string', 'null'] },
          api_key_prefix: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['active', 'paused', 'pending_approval', 'revoked'] },
          created_at: isoDateTime,
          /**
           * #1401: non-null when the agent is archived (soft removal — the row
           * and its full audit history remain; the agent leaves the primary
           * list client-side). Archiving requires status='revoked'.
           */
          archived_at: { anyOf: [isoDateTime, { type: 'null' }] },
          allowances: { type: 'array', items: { $ref: '#/components/schemas/AgentAllowance' } },
          /**
           * #3988: the sub-budget grants this agent RECEIVED, each carrying
           * the server's verdict on the WHOLE redemption chain — `open` is
           * true iff the grant is a real grant (never the delegator's own
           * parent-child row) that is open and unexpired, hangs from a live
           * parent-child row, and that row was carved from the parent
           * agent's currently spendable budget delegation: the same chain
           * the payment path accepts. Clients render it; they never
           * recompute it. Optional (absent on pre-#3988 cached reads); the
           * list, detail, PATCH and create responses all emit it.
           */
          receivedSubBudgets: {
            type: 'array',
            items: { $ref: '#/components/schemas/AgentReceivedSubBudget' },
          },
          /**
           * #3167: the labels this agent carries, name-sorted. Derived per
           * read (joined from agent_label_assignments), so it is never stale
           * and needs no second round trip. DISPLAY ONLY — categorization
           * for the list surface and the #3165 filter facet; nothing in the
           * delegation, budget, or on-chain enforcement path may read it.
           * Always present (an unlabelled agent carries `[]`).
           */
          labels: { type: 'array', items: { $ref: '#/components/schemas/Label' } },
          /**
           * #3164: the organization this agent files under (the user's
           * folder tree; null = the top level, outside every folder).
           * DISPLAY/CATEGORIZATION ONLY — the same boundary as `labels`:
           * nothing in the delegation, budget, or on-chain enforcement path
           * may read it.
           */
          organization_id: { anyOf: [uuid, { type: 'null' }] },
          /**
           * #3426: the owner's per-agent opt-in to the buyer-side x402 tax
           * declaration (wg-tax #5 §2.1). SETTINGS ONLY — the same boundary
           * as `labels`/`organization_id`: nothing in the delegation,
           * budget, or enforcement path may read it. The toggle that writes
           * it is PUT /agents/{id}/tax-declaration; the agent's own content
           * read is GET /agents/{id}/tax-declaration.
           */
          tax_declaration_enabled: { type: 'boolean' },
          /**
           * #4871: the owner's per-agent switch allowing THIS agent to share
           * the owner's saved checkout details (receipt email, billing
           * address, shipping address) with merchants that ask for them.
           * SETTINGS ONLY — the same boundary as `tax_declaration_enabled`:
           * nothing in the delegation, budget, or enforcement path may read
           * it. The toggle that writes it is
           * PUT /agents/{id}/checkout-details-sharing; the agent's own read
           * is GET /agents/{id}/checkout-details. Independent of
           * `tax_declaration_enabled`: either can be on while the other is
           * off.
           */
          checkout_details_sharing_enabled: { type: 'boolean' },
          /**
           * #4429: the agent's stored display colour, 1..6, assigned by the
           * database on insert (migration 121) and never changed by a rename.
           * DISPLAY ONLY — the same boundary as `labels`/`organization_id`:
           * nothing in the delegation, budget, or enforcement path reads it.
           * Always present: the column is NOT NULL and every read selects it.
           */
          avatar_tint: { type: 'integer', minimum: 1, maximum: 6 },
          /**
           * #4435: the payment client the agent's MOST RECENT connector setup
           * reported — `agent_connection_setups.install_status.runtime_mcp_mode`,
           * one of `local_stdio`, `hosted_plus_signer` or `manual` (the
           * connector's closed set). The agent Settings tab uses it to disable
           * the tax-declaration toggle for `hosted_plus_signer`: a hosted
           * server with a separate signer cannot attach a declaration to a
           * payment, so an opt-in there would do nothing.
           *
           * DISPLAY ONLY — the same boundary as `tax_declaration_enabled`:
           * nothing in the delegation, budget, enforcement or client-compat
           * path may read it.
           *
           * NOT required, and null/absent means "cannot tell" rather than
           * "cannot send": no setup row, an `agent_id` set to NULL by a
           * delete, or a setup whose `install_status` never carried the key.
           * The UI treats that as enabled — disabling every agent that
           * predates the signal would be a user-visible regression. Only the
           * LIST read selects it (the Settings tab reads the agent from the
           * list response); the single-agent read omits it.
           */
          runtime_mcp_mode: { type: ['string', 'null'] },
          /** Timestamp of the most recent MCP tool call from this agent. Null until first call. */
          mcp_last_seen_at: { anyOf: [isoDateTime, { type: 'null' }] },
          /**
           * #1878: the hosted MCP server name this agent is wired as, exactly
           * as it appears in the user's MCP config — `haven` for the unnamed
           * pair, `haven-<slug>` for one connected with `--name`. Its signer
           * counterpart is `haven-signer` / `haven-signer-<slug>`.
           *
           * SELF-REPORTED by the connector at registration and a DISPLAY AID
           * ONLY: nothing keys off it, it is not unique, and it is not
           * identity. Use `id` for that.
           *
           * Null means never reported — an agent created straight through
           * `POST /agents`, one that predates #1878, or one connected by an
           * older connector. Null must NOT be rendered as the bare `haven`
           * pair: `--name` shipped in #1696, so named agents exist with no
           * recorded name, and guessing would mislabel exactly them.
           */
          mcp_server_name: { type: ['string', 'null'] },
          /**
           * True when open reconciliation events indicate stranded delegate
           * funds (#1445). Derived by the list and detail reads, so it is NOT
           * required: the creation response is built from the freshly inserted
           * row and omits it — a brand-new agent cannot have stranded funds.
           */
          has_stranded_funds: { type: 'boolean' },
          /**
           * #3542: how many of this agent's delegations are LIVE — status
           * `pending`, `active` or `replaced`, the same set revoke-all targets
           * and the archive / account-delete guards refuse on. `replaced` rows
           * count because they stay enabled on-chain until their Stop userop
           * lands. Derived by the list and detail reads, so it is NOT
           * required: the creation response omits it (a brand-new agent holds
           * none). Zero means archive and account removal are not blocked by
           * delegations.
           */
          live_delegation_count: { type: 'integer', minimum: 0 },
        },
        additionalProperties: true,
      },
      CreateAgentRequest: {
        type: 'object',
        required: ['name', 'delegate_address'],
        properties: {
          name: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          delegate_address: address,
          account_id: {
            ...uuid,
            description:
              'The linked account the agent spends from. The retired `safe_id` spelling is REFUSED with a 400 naming this field (#2914) rather than ignored — an ignored account id would create an unlinked agent that looks successfully created.',
          },
          safe_id: {
            ...uuid,
            deprecated: true,
            description:
              'RETIRED (#2914) and REFUSED, not accepted — declared here only so the request-validation layer agrees with the handler. #2908 told every published client to send both names for the window, so the handler applies a RELIANCE rule: `safe_id` alone is refused with a 400 naming `account_id`, both-and-matching is accepted (the new name is read), both-and-disagreeing is refused. Were this field left undeclared under `additionalProperties: false`, a correctly dual-sending client would raise a `would_refuse` shadow counter today and be rejected outright the moment request validation is set to `enforce` — silently reversing the handler decision above.',
          },
          allowances: {
            type: 'array',
            maxItems: 0,
            description:
              'RETIRED (#1440/#2020): per-token allowances died with the Safe rail. A non-empty array is refused with 400 — grant the agent a budget delegation after creation instead. The field survives (empty-only) so older clients sending `allowances: []` keep working.',
            items: {
              type: 'object',
              additionalProperties: true,
            },
          },
        },
        additionalProperties: false,
      },
      /**
       * #1445: lifted out of the inline `/agents/{id}/delegate-balance`
       * response so consumers can name it. The frontend imports the generated
       * `ApiSchema<'DelegateBalance'>` type from this component; keep this
       * schema as the load-bearing source for the response shape.
       */
      DelegateBalance: {
        type: 'object',
        required: ['delegate_address', 'account_address', 'chain_id', 'eth', 'eth_atomic', 'usdc', 'usdc_atomic', 'usdc_address', 'sweep_min_usdc'],
        properties: {
          delegate_address: { type: 'string' },
          account_address: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          chain_id: { type: 'integer' },
          eth: { type: 'string' },
          eth_atomic: { type: 'string' },
          usdc: { type: 'string' },
          usdc_atomic: { type: 'string' },
          usdc_address: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          sweep_min_usdc: {
            type: 'string',
            description: 'Minimum USDC balance eligible for gasless delegate recovery in human token units.',
          },
        },
      },
      CreateAgentResponse: {
        allOf: [
          { $ref: '#/components/schemas/Agent' },
          {
            type: 'object',
            required: ['api_key', 'passport_requested'],
            properties: {
              api_key: { type: 'string', pattern: '^sk_agent_' },
              /**
               * #1445: whether an Agent Passport attestation was requested for
               * this agent (#970). Always present on creation — false when the
               * caller did not opt in, or this deployment cannot issue on the
               * account's chain (#4719: no schema UID or no receipt verifier
               * here counts too).
               * Governance metadata, never spend authority.
               */
              passport_requested: { type: 'boolean' },
            },
          },
        ],
      },
      CreatePaymentRequest: {
        type: 'object',
        required: ['token', 'amount', 'to'],
        properties: {
          token: { type: 'string', examples: ['USDC'] },
          amount: { type: 'string', description: 'Human-readable token amount.' },
          to: address,
          idempotency_key: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
            description:
              'Optional dedupe key (#1207): a retried request with the same key returns the first request\'s result (idempotent_replay: true) instead of minting a second transfer or approval. A key reused for a different transfer — token, recipient, amount or task budget (#3392) — is a 409.',
          },
          task_budget_id: {
            type: 'string',
            minLength: 1,
            description:
              '#3329: an OPEN task budget to authorize this payment through, instead of the budget delegation directly — the redemption chain becomes [taskChild, budget]. Refused with 404 task_budget_not_found, 409 task_budget_not_open/token_mismatch/recipient_mismatch/parent_mismatch, or (#3500) 403 task_budget_exceeded when the task child\'s ERC20TransferAmountEnforcer shows too little left of its cap (task_budget_id, remaining_atomic, max_atomic, amount_atomic; decided before anything is built, fails open on an unreadable chain). Part of the idempotency pin (#3392): a key replayed under a different task budget — or none, or from none to one — is a 409, not a replay charged to another budget.',
          },
          sub_budget_id: {
            type: 'string',
            minLength: 1,
            description:
              '#3330: an OPEN sub-budget another agent in the same account granted THIS agent — the redemption chain becomes [grant, parent-child, budget]. Mutually exclusive with task_budget_id (400 when both). Refused with 404 sub_budget_not_found, 409 sub_budget_not_open/sub_budget_parent_mismatch/sub_budget_token_mismatch/sub_budget_recipient_mismatch, or (#3519) 403 delegation_budget_exceeded when the smallest live remaining across the three links cannot cover the amount (fails open per link on an unreadable read). Part of the idempotency pin, like task_budget_id: a key replayed under a different sub-budget is a 409.',
          },
        },
        // #3031: CLOSED. The shipped SDK sends exactly the fields above (six since
        // #3329/#3330 added task_budget_id and sub_budget_id)
        // (`createIntent`), and every field the handler used to rung out is
        // declared. An undeclared field used to ride through to the handler,
        // which ignored it — on a route that mints a payment intent that is
        // silent-typo exposure (`idempotencyKey` instead of
        // `idempotency_key` deduplicates nothing). `removeAdditional: false`
        // means nothing is stripped either: an unknown field is REFUSED,
        // never rerouted.
        additionalProperties: false,
      },
      SignablePaymentIntent: {
        type: 'object',
        required: ['payment_id', 'status', 'expires_at', 'sign_data'],
        properties: {
          payment_id: uuid,
          status: { type: 'string', enum: ['pending_signature'] },
          expires_at: isoDateTime,
          sign_data: paymentSignData,
          // #3531: advisory, never part of sign_data and never checked by any
          // authorization path — history-only, from the CALLING agent's own
          // confirmed payments to this recipient address. Optional and
          // top-level so an existing integrator decoding this shape is
          // unaffected; owner decision (2026-10-01) scoped the enum to these
          // two values only — no own_account/contact/catalog_merchant class,
          // so an agent cannot learn anything about the owner's accounts or
          // contacts by probing addresses.
          recipient: {
            type: 'object',
            description:
              'Advisory, history-only recipient classification. Present only on a direct ' +
              '`POST /payments` response (fresh or idempotent-replay) and only when the ' +
              'underlying read succeeded — absent, never null, otherwise. `x402/authorize` ' +
              'never sets it, even though this schema is shared with its response shape.',
            required: ['class'],
            properties: {
              class: {
                type: 'string',
                enum: ['previously_paid', 'new_address'],
                description:
                  '`previously_paid`: this agent has a prior CONFIRMED payment (any rail, any ' +
                  'token) to this exact recipient address on this chain. `new_address`: it does ' +
                  'not. Never derived from another agent, another owner, or any ' +
                  'own_account/contact/catalog lookup.',
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      // #3271: the direct-payment byte-free sign-context response
      // (`GET /payments/{id}/sign-context`). Deliberately its own schema, not
      // a reuse of `paymentSignData` — that shape's `sign_data` also carries
      // `components`/`instructions`, fields the intent's ORIGINAL create/
      // replay response already gave the caller and this handoff does not
      // repeat.
      DirectSignContext: {
        type: 'object',
        required: [
          'payment_id',
          'status',
          'expires_at',
          'direct_sign_context_version',
          'sign_data',
        ],
        properties: {
          payment_id: uuid,
          status: { type: 'string', enum: ['pending_signature'] },
          expires_at: isoDateTime,
          direct_sign_context_version: {
            type: 'integer',
            enum: [1],
            description:
              'DIRECT_SIGN_CONTEXT_VERSION from @haven_ai/sdk (`userop-binding.ts`) — the version ' +
              'every client\'s assertUserOpTypedDataBinding pins against.',
          },
          sign_data: {
            type: 'object',
            required: ['hash', 'signature_scheme', 'typed_data'],
            properties: {
              hash: {
                type: 'string',
                pattern: '^0x[0-9a-fA-F]{64}$',
                description:
                  'The stored ERC-4337 v0.7 UserOperation hash. Present for the integrity check ' +
                  '(#3271) — do NOT sign it directly; sign typed_data.',
              },
              signature_scheme: { type: 'string', enum: ['eip712_userop'] },
              typed_data: {
                type: 'object',
                additionalProperties: true,
                description:
                  'The EIP-712 PackedUserOperation payload to sign VERBATIM, byte-identical to the ' +
                  'typed_data the original POST /payments (or its idempotent replay) returned for ' +
                  'this intent.',
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      // ── PendingApproval / X402PendingApproval (REMOVED, #2105) ──────────────
      //
      // Both schemas are deleted, not tombstoned, and the distinction is the
      // one #2055 drew for the /approvals paths. A tombstone earns its place
      // when something is still ON THE WIRE — a path that answers 410
      // (POST/DELETE /agents/{id}/allowances), or a field still serialized at a
      // fixed value (`pending_approvals`, `actionableApprovals`, both "always 0
      // since #2055"). Neither applies here: with the 202s on POST /payments,
      // POST /x402/authorize and POST /x402 gone, and with
      // `X402PendingApproval` dropped from the x402AuthorizeResponse oneOf, no
      // response in this document can carry either shape, so an integrator has
      // nothing left to decode. Keeping them would be worse than inert — a
      // named component schema reads as a shape you may receive.
      //
      // The removed comment on `PendingApproval` said direct approvals, x402
      // approvals "and future rail-specific approvals share this base shape",
      // which invited a builder to extend an approval taxonomy that epic #1440
      // retired. The delegation rail has no approval queue at all: budget is
      // enforced on-chain by the caveat enforcers, and an over-budget payment
      // is refused (a typed 403 pre-check since #3503, the enforcer's revert
      // behind it) rather than queuing.
      //
      // Note what is NOT removed for symmetry: `AgentPaymentStatus.kind` keeps
      // `approval_request` in its enum. That one is a live wire enum on a route
      // that still serializes it, unreachable in practice but still declared by
      // the backend's own types — the #2055 wire-compatibility case, not this
      // one.
      PaymentIntentStatus: {
        type: 'object',
        required: ['payment_id', 'status', 'token', 'amount', 'to', 'tx_hash', 'error_message', 'created_at', 'signed_at', 'submitted_at', 'confirmed_at', 'expires_at'],
        properties: {
          payment_id: uuid,
          status: { type: 'string' },
          chain_id: { type: 'integer' },
          token: { type: 'string' },
          amount: { type: 'string' },
          to: address,
          tx_hash: { type: ['string', 'null'] },
          explorer_url: { type: ['string', 'null'] },
          // #3494: bounded (length-capped) at this route's read, same cap as
          // the sign-route 502's `message` and `AgentPaymentStatus.failure_reason`
          // — never a raw viem/bundler dump. The underlying stored value is
          // already scrubbed of vendor secrets (`redactVendorSecrets`) before
          // this bound is applied.
          error_message: { type: ['string', 'null'] },
          created_at: isoDateTime,
          signed_at: { anyOf: [isoDateTime, { type: 'null' }] },
          submitted_at: { anyOf: [isoDateTime, { type: 'null' }] },
          confirmed_at: { anyOf: [isoDateTime, { type: 'null' }] },
          expires_at: isoDateTime,
        },
        additionalProperties: false,
      },
      PaymentExecutionResult: {
        type: 'object',
        required: ['payment_id', 'status'],
        properties: {
          payment_id: uuid,
          status: { type: 'string' },
          tx_hash: { type: 'string' },
          chain_id: { type: 'integer' },
          explorer_url: { type: 'string' },
          token: { type: 'string' },
          amount: { type: 'string' },
          to: address,
          error: { type: 'string' },
          details: { type: 'string' },
        },
        additionalProperties: true,
      },
      PaymentListItem: {
        type: 'object',
        required: ['payment_id', 'status', 'token', 'amount', 'to', 'tx_hash', 'created_at', 'confirmed_at'],
        properties: {
          payment_id: uuid,
          status: { type: 'string' },
          token: { type: 'string' },
          amount: { type: 'string' },
          to: address,
          tx_hash: { type: ['string', 'null'] },
          created_at: isoDateTime,
          confirmed_at: { anyOf: [isoDateTime, { type: 'null' }] },
        },
        additionalProperties: false,
      },
      RailContext: {
        type: 'object',
        required: ['amount_atomic', 'asset', 'network', 'resource_url', 'merchant_address', 'description', 'idempotency_key'],
        properties: {
          amount_atomic: { type: ['string', 'null'] },
          asset: { anyOf: [address, { type: 'null' }] },
          network: { type: ['string', 'null'] },
          resource_url: { type: ['string', 'null'], format: 'uri' },
          merchant_address: { anyOf: [address, { type: 'null' }] },
          description: {
            type: ['string', 'null'],
            description:
              'The same value as the status `description` (#3610): the merchant\'s resource description, ' +
              'untrusted display text, cut at 300 code points plus an ellipsis; null when the merchant gave none.',
          },
          idempotency_key: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      Parties: partiesSchema,
      PartiesBuyer: partiesBuyerSchema,
      AgentPaymentStatus: agentPaymentStatus,
      // #3031 note: this option's `maxTimeoutSeconds` stays `integer` while
      // `X402AuthorizeRequest`'s is `number, minimum: 1`. Not a contradiction —
      // this schema describes the MERCHANT's advertised option inside the
      // free-form `paymentRequired` blob and is never compiled against a
      // request body; the request rule is the other one.
      X402PaymentOption: {
        type: 'object',
        required: ['scheme', 'network', 'amount', 'asset', 'payTo', 'maxTimeoutSeconds'],
        properties: {
          scheme: { type: 'string', enum: ['exact'] },
          network: { type: 'string' },
          amount: { type: 'string' },
          maxAmountRequired: { type: 'string' },
          resource: { type: 'string' },
          description: { type: 'string' },
          mimeType: { type: 'string' },
          asset: address,
          payTo: address,
          maxTimeoutSeconds: { type: 'integer' },
          extra: { type: 'object', additionalProperties: true },
        },
        additionalProperties: true,
      },
      X402PaymentRequired: {
        type: 'object',
        required: ['x402Version', 'resource', 'accepts'],
        properties: {
          x402Version: { type: 'integer' },
          resource: {
            type: 'object',
            required: ['url'],
            properties: {
              url: { type: 'string', format: 'uri' },
              description: { type: 'string' },
              mimeType: { type: 'string' },
            },
            additionalProperties: true,
          },
          accepts: {
            type: 'array',
            items: { $ref: '#/components/schemas/X402PaymentOption' },
          },
          error: { type: 'string' },
        },
        additionalProperties: true,
      },
      X402AuthorizeRequest: {
        type: 'object',
        required: ['url', 'payTo', 'amount', 'asset', 'network'],
        properties: {
          url: { type: 'string', format: 'uri' },
          payTo: address,
          merchantPayTo: {
            ...address,
            description:
              'EIP-3009 funding leg only: the real merchant, when payTo is the agent delegate EOA (the funding target). On erc7710 direct settlement payTo IS the merchant; omit merchantPayTo, or send it equal to payTo. A different value is refused with 400 (#4243), since the settlement child pays payTo and the recorded merchant must be the address that is paid.',
          },
          amount: {
            type: 'string',
            pattern: '^[0-9]+$',
            description:
              'Atomic token amount from the x402 challenge. Digits only; the route additionally refuses zero (`isPositiveDecimalAtomicAmount`), which JSON Schema does not express.',
          },
          asset: address,
          network: { type: 'string', examples: ['base', 'eip155:8453'] },
          description: {
            type: 'string',
            description:
              "The 402's `resource.description` (untrusted merchant text). Persisted, with control and bidi characters " +
              'stripped, trimmed and cut at 300 code points plus an ellipsis, as the payment status `description` (#3610); when omitted, the stored `paymentRequired`\'s ' +
              '`resource.description` is used.',
          },
          // #3031: `integer` was the spec's claim, never the route's rule —
          // the handler accepted any finite number and clamped it. Stated as
          // it behaves. `minimum: 1` restores the HARMFUL half of the deleted
          // rung ('maxTimeoutSeconds must be a finite number'): with ajv
          // coercion on, `null` and `false` arrive as 0, and 0 SURVIVES the
          // `?? 300` default in `modules/x402/delegation-authorize.ts`, so the
          // settlement child would silently expire in 60 s (the clamp floor in
          // `x402-delegation.ts`) instead of 300 — and, with `paymentRequired`
          // alongside, trip #3117's option match with a message blaming the
          // merchant's challenge. The FINITENESS half is deliberately left to
          // the clamp: `1e400` parses to `Infinity`, passes `minimum: 1`
          // (measured) and `Math.min(…, MAX_SETTLEMENT_WINDOW_SECONDS)` turns
          // it into 600 — harmless, and a `maximum` that refused it would also
          // refuse a plain `900`, which is accepted and clamped today and
          // which no shadow reading covers. Two inputs the old rung passed and
          // this floor refuses: `-1` and `0.5` (both clamped to 60 before).
          maxTimeoutSeconds: { type: 'number', minimum: 1 },
          category: { type: 'string' },
          idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
          // #3031: both fields are SENT by the published SDK (`sdk/client.ts`
          // → `x402-erc7710.ts`) and READ by the handler, and neither was
          // declared. On a closed schema that is not a cosmetic gap: enforcing
          // without them refuses every erc7710 payment, and a compiler with
          // `removeAdditional: true` (which this plugin deliberately does not
          // set) would strip the facilitator pin and silently reroute to 3009.
          settlementScheme: { type: 'string', enum: ['erc7710', 'eip3009'] },
          facilitatorAddresses: {
            type: 'array',
            minItems: 1,
            maxItems: 16,
            items: address,
            description:
              "#1058: the erc7710 challenge entry's extra.facilitatorAddresses — the facilitator pin carried into the settlement child delegation.",
          },
          signature: { type: 'string', pattern: '^0x[0-9a-fA-F]{130}$' },
          mcpCallContext: {
            type: 'object',
            description:
              '#1307: the merchant MCP-tool call this quote was made against (haven_pay_mcp_tool / haven_prepare_catalog_purchase). Persisted so GET /x402/{id}/merchant-call-context can rehydrate it at settle/complete time. #3781: catalogName carries Haven\'s own catalog row name when the purchase came from a catalog entry — display only, never merchant content.',
            required: ['merchantUrl', 'toolName'],
            properties: {
              merchantUrl: { type: 'string', format: 'uri' },
              toolName: { type: 'string', minLength: 1 },
              arguments: { type: 'object', additionalProperties: true },
              catalogName: { type: 'string', minLength: 1 },
              mcpTransport: {
                type: 'object',
                required: ['handshakeRequired', 'source'],
                properties: {
                  handshakeRequired: { type: 'boolean' },
                  source: { type: 'string', enum: ['path', 'bazaar'] },
                },
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
          paymentRequired: {
            type: 'object',
            description:
              '#1355: the merchant\'s full parsed 402 PaymentRequired (max 64KB serialized). Persisted so GET /x402/{id}/sign-context can re-serve it and a local signer needs only payment_id. Reporting material, not payment authority — the signer verifies whichever copy it uses against the Haven-signed expected context.',
            additionalProperties: true,
          },
          taskBudgetId: {
            type: 'string',
            minLength: 1,
            description:
              '#3329: an OPEN task budget to authorize this settlement through, instead of the budget delegation directly. erc7710: the settlement child is carved from the task budget\'s signed child ([settlement, taskChild, budget]). EIP-3009: the funding leg redeems the same chain to fund the agent\'s delegate EOA. Refused with 404 task_budget_not_found, 409 task_budget_not_open/token_mismatch/recipient_mismatch/parent_mismatch, or (#3500) 403 task_budget_exceeded when the task child\'s ERC20TransferAmountEnforcer shows too little left of its cap (task_budget_id, remaining_atomic, max_atomic, amount_atomic; decided before anything is built, fails open on an unreadable chain). Part of the idempotency pin (#3392): a key replayed under a different task budget — or none, or from none to one — is a 409, not a replay charged to another budget.',
          },
          subBudgetId: {
            type: 'string',
            minLength: 1,
            description:
              '#3330: an OPEN sub-budget another agent in the same account granted THIS agent. erc7710: the settlement child is carved under the grant ([settlement, grant, parent-child, budget]). EIP-3009: the funding leg redeems [grant, parent-child, budget] to fund the agent\'s delegate EOA. Mutually exclusive with taskBudgetId (400 when both). Refused with 404 sub_budget_not_found, 409 sub_budget_not_open/sub_budget_parent_mismatch/sub_budget_token_mismatch/sub_budget_recipient_mismatch, or 403 delegation_budget_exceeded. Shared by POST /x402 and POST /x402/authorize.',
          },
        },
        additionalProperties: false,
      },
      X402MerchantCallContext: {
        type: 'object',
        required: ['payment_id', 'merchant_url', 'tool_name'],
        properties: {
          payment_id: uuid,
          merchant_url: { type: 'string', format: 'uri' },
          tool_name: { type: 'string' },
          arguments: { type: 'object', additionalProperties: true },
          // #3781: Haven's own catalog row name, when the purchase came from a
          // catalog entry — the settle leg's first-tier purchase label.
          // Absent on a direct haven_pay_mcp_tool purchase.
          catalog_name: { type: 'string', minLength: 1 },
          // #4872: the merchant's checkout-details request, verbatim from the
          // stored challenge's `extensions["haven-checkout-details"]`. Merchant
          // content, untrusted and unvalidated here: field names and required
          // flags (docs/architecture/13-checkout-details.md §2), never the
          // owner's values. Absent when the challenge asked for nothing.
          checkout_details_request: {
            description:
              "The merchant's checkout-details request from the stored payment challenge (`extensions[\"haven-checkout-details\"]`), verbatim and unvalidated; absent when it asked for nothing. Field names and required flags only, never the owner's values (#4872).",
          },
          mcp_transport: {
            type: 'object',
            properties: {
              handshake_required: { type: 'boolean' },
              source: { type: 'string', enum: ['path', 'bazaar'] },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      X402SignablePayment: {
        allOf: [
          { $ref: '#/components/schemas/SignablePaymentIntent' },
          {
            type: 'object',
            required: ['x402_expected_auth'],
            properties: {
              chain_id: { type: 'integer' },
              account_address: address,
              payer: address,
              token: { type: 'string' },
              amount: { type: 'string' },
              to: address,
              merchant_to: { anyOf: [address, { type: 'null' }] },
              resource_url: { type: 'string', format: 'uri' },
              x402_expected_auth: {
                type: 'object',
                required: ['version', 'message', 'signature', 'signer'],
                properties: {
                  version: {
                    type: 'integer',
                    enum: [2, 3],
                    description:
                      'Contents-derived, never chosen: 2 = commits to the EIP-712 typedDataHash (delegation rail, #1138); 3 = additionally binds the payer identity (#1690). Version 1 (hash-only, retired Safe rail) is never emitted since #3272 — signX402ExpectedContext requires typedDataHash — and the signer refuses it.',
                  },
                  message: {
                    type: 'string',
                    description: 'Haven-signed expected x402 context. Includes expiresAt when the funding window is time-bound.',
                  },
                  signature: { type: 'string', pattern: '^0x[0-9a-fA-F]{130}$' },
                  signer: address,
                },
                additionalProperties: false,
              },
              payer_delegate: {
                ...address,
                description:
                  "#1690: the delegate this quote was created FOR, bound inside the Haven-signed expected context (version 3). The edge signer refuses to sign when it is not its own delegate — the guard that turns a stale-host quote-as-A-sign-as-B into a named refusal instead of an on-chain revert. Emitted only when the deployment has flipped X402_EMIT_PAYER_CONTEXT (signer-first rollout).",
              },
              payer_agent_id: {
                type: 'string',
                description: "#1690: the paying agent's id, carried so the signer's refusal can name both sides. Same gate as payer_delegate.",
              },
              payment_required: {
                type: 'object',
                description:
                  '#1355: the stored 402 PaymentRequired, present on GET /x402/{id}/sign-context responses when it was persisted at authorize time. Lets the local signer build the merchant header from the context fetch alone.',
                additionalProperties: true,
              },
            },
          },
        ],
      },
      X402ConfirmedPayment: {
        type: 'object',
        required: ['success', 'payment_id', 'status', 'tx_hash'],
        properties: {
          success: { type: 'boolean' },
          payment_id: uuid,
          status: { type: 'string' },
          tx_hash: { type: 'string' },
          chain_id: { type: 'integer' },
          account_address: address,
          payer: address,
          token: { type: 'string' },
          amount: { type: 'string' },
          to: address,
          merchant_to: { anyOf: [address, { type: 'null' }] },
          resource_url: { type: 'string', format: 'uri' },
          explorer_url: { type: 'string' },
        },
        additionalProperties: false,
      },
      // X402PendingApproval removed with `PendingApproval` (#2105) — see the
      // note at that schema's old site for why these two are deleted rather
      // than tombstoned.
      X402ResumeState: {
        type: 'object',
        required: ['rail', 'paymentId', 'idempotencyKey', 'paymentRequired', 'accepted', 'url', 'resourceUrl', 'amountAtomic', 'amount', 'token', 'asset', 'network', 'chainId', 'merchantAddress'],
        properties: {
          rail: { type: 'string', enum: ['x402'] },
          paymentId: uuid,
          idempotencyKey: { type: 'string' },
          paymentRequired: { $ref: '#/components/schemas/X402PaymentRequired' },
          accepted: { $ref: '#/components/schemas/X402PaymentOption' },
          url: { type: 'string', format: 'uri' },
          request: { $ref: '#/components/schemas/SerializableRequest' },
          resourceUrl: { type: 'string', format: 'uri' },
          description: { type: ['string', 'null'] },
          amountAtomic: { type: 'string' },
          amount: { type: 'string' },
          token: { type: 'string' },
          asset: address,
          network: { type: 'string' },
          chainId: { type: ['integer', 'null'] },
          merchantAddress: address,
        },
        additionalProperties: false,
      },
      SerializableRequest: {
        type: 'object',
        required: ['url', 'method', 'headers'],
        properties: {
          url: { type: 'string', format: 'uri' },
          method: { type: 'string' },
          headers: {
            type: 'array',
            items: {
              type: 'array',
              prefixItems: [{ type: 'string' }, { type: 'string' }],
              minItems: 2,
              maxItems: 2,
            },
          },
          body: { type: 'string' },
        },
        additionalProperties: false,
      },
      MachinePaymentChallenge: {
        type: 'object',
        required: ['rail', 'version', 'challengeId', 'resource', 'description', 'network', 'asset', 'amount', 'recipient', 'expiresAt'],
        properties: {
          rail: { type: 'string', enum: ['mpp_demo', 'mpp_crypto', 'stripe_deposit', 'spt'] },
          version: { type: 'string' },
          challengeId: { type: 'string' },
          resource: { type: 'string', format: 'uri' },
          description: { type: 'string' },
          network: {
            type: 'object',
            required: ['chainId', 'name'],
            properties: {
              chainId: { type: 'integer' },
              name: { type: 'string', enum: ['base'] },
            },
            additionalProperties: false,
          },
          asset: {
            type: 'object',
            required: ['symbol', 'address', 'decimals'],
            properties: {
              symbol: { type: 'string', enum: ['USDC'] },
              address,
              decimals: { type: 'integer', enum: [6] },
            },
            additionalProperties: false,
          },
          amount: {
            type: 'object',
            required: ['display', 'atomic'],
            properties: {
              display: { type: 'string' },
              atomic: { type: 'string' },
            },
            additionalProperties: false,
          },
          recipient: address,
          expiresAt: isoDateTime,
          metadata: { type: 'object', additionalProperties: true },
        },
        additionalProperties: false,
      },
      MachinePaymentAuthorizeRequest: {
        type: 'object',
        required: ['challenge', 'idempotencyKey'],
        properties: {
          challenge: { $ref: '#/components/schemas/MachinePaymentChallenge' },
          idempotencyKey: { type: 'string' },
          signature: { type: 'string', pattern: '^0x[0-9a-fA-F]{130}$' },
        },
        additionalProperties: false,
        // #3031 round 2: the pre-#3031 declaration, RESTORED. Round 1 made
        // this schema permissive so the handler's 410 would win over any
        // body — but the owner decision (epic #3028, 2026-09-24T21:24:44Z,
        // closing #3223) ordered the retirement answer moved to `onRequest`
        // instead (the #3030 retired-tombstone pattern), and the move makes
        // the strict schema SAFE again: the tombstone hook refuses at
        // `onRequest`, which fastify runs BEFORE schema validation, so a
        // body that misses the declared shape gets the honest 410, not a
        // 400. What the schema then refuses (for a hypothetical future that
        // lets the hook's answer lapse) is a body the tombstone would have
        // refused anyway — no accepted shape narrows. `AuthorizeBody`
        // remains the route's request TYPE for documentation.
      },
      MachinePaymentAuthorizeResponse: {
        oneOf: [
          { $ref: '#/components/schemas/AgentPaymentStatus' },
          { $ref: '#/components/schemas/X402SignablePayment' },
          { $ref: '#/components/schemas/X402ConfirmedPayment' },
        ],
      },
      MppResumeState: {
        type: 'object',
        required: ['rail', 'paymentRail', 'paymentId', 'idempotencyKey', 'challenge', 'url', 'resourceUrl', 'amountAtomic', 'amount', 'token', 'asset', 'network', 'chainId', 'merchantAddress', 'expiresAt'],
        properties: {
          rail: { type: 'string', enum: ['mpp'] },
          paymentRail: { type: 'string' },
          paymentId: uuid,
          idempotencyKey: { type: 'string' },
          challenge: { $ref: '#/components/schemas/MachinePaymentChallenge' },
          url: { type: 'string', format: 'uri' },
          request: { $ref: '#/components/schemas/SerializableRequest' },
          resourceUrl: { type: 'string', format: 'uri' },
          description: { type: ['string', 'null'] },
          amountAtomic: { type: 'string' },
          amount: { type: 'string' },
          token: { type: 'string' },
          asset: address,
          network: { type: 'string' },
          chainId: { type: 'integer' },
          merchantAddress: address,
          expiresAt: isoDateTime,
        },
        additionalProperties: false,
      },
      PaymentResumeState: {
        oneOf: [
          { $ref: '#/components/schemas/X402ResumeState' },
          { $ref: '#/components/schemas/MppResumeState' },
        ],
      },
      AgentPassportReference: {
        type: 'object',
        required: ['attestation_uid', 'chain_id'],
        description:
          "An anchored passport's compact reference (#976, #4721). A merchant resolves the payer's standing against a Haven verifier it already pins (`GET /passport/verify?address=<payer>`); `attestation_uid` + `chain_id` are only a hint, because a UID is public on EAS and a UID alone cannot bind the passport to the payer. Never resolve against `verify_url`, which reaches the merchant through the agent and is a convenience, not a root of trust.",
        properties: {
          attestation_uid: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
          chain_id: { type: 'integer' },
          verify_url: {
            type: 'string',
            description: 'Present only when this deployment has a configured base URL AND a live verifier.',
          },
        },
      },
      MachinePaymentAgent: {
        type: 'object',
        required: ['id', 'name', 'status', 'account_address', 'delegate_address', 'delegate_account_address', 'chain_id', 'execution_rail', 'superseded_by', 'passport'],
        properties: {
          id: uuid,
          name: { type: 'string' },
          status: { type: 'string' },
          account_address: address,
          delegate_address: address,
          /**
           * #1472: the counterfactual Hybrid account the signing EOA owns —
           * what an erc7710 merchant sees as the X-PAYMENT header's delegator
           * and may print as "payer". Derived per request; null on the legacy
           * rail, and null when the derivation fails (reconciliation metadata,
           * never authority).
           */
          delegate_account_address: { anyOf: [address, { type: 'null' }] },
          superseded_by: { $ref: '#/components/schemas/AgentSupersession' },
          /**
           * #4721 (epic #4718): the agent's OWN passport reference, so it can
           * present it to a merchant that asks. Null when the agent has no
           * anchored passport (none, pending or failed) and when the bounded
           * lookup failed — metadata, never authority.
           */
          passport: {
            anyOf: [{ $ref: '#/components/schemas/AgentPassportReference' }, { type: 'null' }],
          },
          chain_id: { type: 'integer' },
          execution_rail: {
            type: 'string',
            enum: ['legacy', 'delegation'],
            description:
              'Which rail this agent\'s account is on (#1306). `delegation` means spend is gated ' +
              'by the agent\'s active budget delegations, enforced on-chain by the caveat ' +
              'enforcers. `legacy` is the RETIRED Safe / AllowanceModule rail (#1986) and gates ' +
              'nothing any more — every payment entry point answers 410 for such an account, so ' +
              'read it as "this account cannot pay until it re-onboards via POST /accounts/hybrid", ' +
              'not as a second live policy primitive. Reporting only; the enum keeps both values ' +
              'because a retired-rail account can still read its own identity here.',
          },
          /**
           * #3330 (additive only): the OPEN sub-budget grants this agent
           * holds — empty unless another agent re-delegated a narrower budget
           * to this one. Each entry names the parent agent and the effective
           * (narrower) limits; enforcement stays on-chain (the three-link
           * chain B redeems), so these fields are reporting only.
           */
          parent_sub_budgets: {
            type: 'array',
            items: {
              type: 'object',
              required: ['sub_budget_id', 'parent_agent_id', 'parent_agent_name', 'token_address', 'period_amount_atomic', 'expires_at', 'status', 'is_expired', 'is_live'],
              properties: {
                sub_budget_id: uuid,
                parent_agent_id: uuid,
                parent_agent_name: { type: 'string' },
                token_address: address,
                recipient_address: { anyOf: [address, { type: 'null' }] },
                period_amount_atomic: { type: 'string' },
                expires_at: { type: 'integer' },
                status: { type: 'string', enum: ['open', 'closing'] },
                is_expired: { type: 'boolean' },
                is_live: { type: 'boolean', description: 'Derived server-side (#3922): an OPEN grant inside its spend window. A `closing` grant (listed while its disable op may be owed) is false.' },
              },
              additionalProperties: false,
            },
            description:
              'Sub-budgets agent A granted this agent (B) (#3330): period-scoped ERC-7710 children ' +
              'of A\u2019s own budget delegation. `period_amount_atomic` and `expires_at` are the ' +
              'EFFECTIVE (narrower) limits; `is_expired` is derived. Enforcement stays on-chain ' +
              'through the [grant, parent-child, budget] redemption chain.',
          },
        },
        additionalProperties: false,
      },
      AllowanceSummary: {
        type: 'object',
        required: ['agent_id', 'account_address', 'delegate_address', 'chain_id', 'allowances', 'superseded_by'],
        properties: {
          agent_id: uuid,
          account_address: address,
          delegate_address: address,
          chain_id: { type: 'integer' },
          superseded_by: { $ref: '#/components/schemas/AgentSupersession' },
          budget_ended_at: {
            type: ['string', 'null'],
            format: 'date-time',
            description:
              '#4352 (decision 5, additive): when the agent\u2019s only budgets for this chain have ENDED, ' +
              'the latest ended budget\u2019s expiry (ISO 8601) — read by the same narrow expired-row query ' +
              'the refusal answers use. `null` whenever `allowances[]` has a row for this chain: a live ' +
              'or dormant budget is never reported as ended, even when an older ended row exists beside ' +
              'it. The date is answered only when `allowances[]` is empty and an expired row exists. ' +
              'Lets an agent whose `allowances[]` is empty tell \u201cnobody approved yet\u201d from ' +
              '\u201cthe budget ended on this date\u201d. Optional on the schema so an older backend that omits it stays valid.',
          },
          allowances: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'token_address', 'token_symbol', 'configured_amount', 'reset_period_min', 'onchain'],
              properties: {
                id: uuid,
                token_address: address,
                token_symbol: { type: 'string' },
                // #2295: same value as AgentAllowance.allowance_amount, same
                // producer (rails/delegation-budget-view.ts), renamed on this
                // wire. It sits one key above `onchain.amount`, which is the
                // ATOMIC form of the same budget — two representations of one
                // number, side by side, both previously bare strings.
                configured_amount: allowanceHumanAmount,
                reset_period_min: { type: 'integer' },
                // #3518: the budget's identity and SCOPE, so an agent can
                // name the merchant-locked budget before paying.
                delegation_hash: {
                  type: 'string',
                  pattern: '^0x[0-9a-fA-F]{64}$',
                  description:
                    '#3518: this budget delegation\'s hash — the identifier a payment authorization records as budget_delegation_hash and the key `reserved_haven_atomic` sums children under.',
                },
                recipient_address: {
                  type: ['string', 'null'],
                  pattern: '^0x[0-9a-f]{40}$',
                  description:
                    '#3518: the recipient pin — null for an open budget; a recipient-scoped budget pays ONLY this address (a payment\'s selection prefers the pin matching its payee).',
                },
                merchant_id: {
                  type: ['string', 'null'],
                  format: 'uuid',
                  description:
                    '#3518: the merchant this budget was issued for (#3331), null for every other budget. Never set without a recipient pin.',
                },
                is_live: {
                  type: 'boolean',
                  description:
                    '#3922: shape parity with the other budget wires — always true here (this read lists only active, unexpired budgets). Optional on the schema so an older backend that omits it stays valid.',
                },
                reserved_haven_atomic: {
                  type: 'string',
                  description:
                    '#3518: Haven-side reservation — the sum of this budget\'s OPEN, unexpired task- and sub-budget children\'s caps (`agent_task_budgets` + `agent_sub_budgets`, joined by delegation_hash), in ATOMIC units. Reported BESIDE `onchain.remaining` and never folded into it: the on-chain figure stays authoritative, a reservation releases on close/expire without any chain event, and "0" covers both no-reservation and a failed read (the sum is best-effort).',
                },
                funds_cover_remaining: {
                  type: ['boolean', 'null'],
                  description:
                    '#3731: whether the account\'s balance can back THIS row\'s whole remaining period budget. ' +
                    'One `balanceOf` read per distinct token; each row is compared ALONE (several rows for one token do not add up, so two `true` rows do not mean both are backed at once). ' +
                    '`false` means the account cannot back the whole remaining budget — a heads-up to mention to the user, NOT a refusal and NOT proof the next payment fails: a budget larger than the balance is a normal setup (an owner may top up weekly). ' +
                    '`null` means unverifiable: the chain read failed, or `onchain.remaining` was not read live (`remaining_is_from_chain` false — the fallback figure cannot answer a holdings question). ' +
                    'Absent when `onchain.remaining` is 0 (the compare would be vacuously true). Only the boolean rides the wire; the balance itself never does.',
                },
                next_refill_at: {
                  type: ['string', 'null'],
                  format: 'date-time',
                  description:
                    '#4355: when THIS budget next refills — the end of its current period, from its own start date and period (ISO 8601). ' +
                    '`null` when it never refills again: the period boundary falls at or after the budget\'s end date, so it ends first. ' +
                    'With `onchain.remaining` 0 it tells an agent its budget is spent for this period and when it refills, as opposed to never approved. ' +
                    'Optional on the schema so an older backend that omits it stays valid.',
                },
                budget_expires_at: {
                  type: ['string', 'null'],
                  format: 'date-time',
                  description:
                    '#4666: when THIS budget\'s validity ends (ISO 8601), after which it never refills and cannot pay. ' +
                    'Read-only reporting: the delegation\'s expiry caveat is what enforces it. ' +
                    '`null` when the stored expiry is not a representable timestamp. ' +
                    'Optional on the schema so an older backend that omits it stays valid.',
                },
                onchain: {
                  type: 'object',
                  required: ['amount', 'spent', 'remaining', 'effective_spent', 'reset_time_min', 'last_reset_min', 'nonce', 'is_reset_pending'],
                  properties: {
                    amount: {
                      type: 'string',
                      description:
                        'The configured period budget in ATOMIC units — the same budget as the sibling ' +
                        '`configured_amount`, which states it in whole token units. `spent`, `remaining` ' +
                        'and `effective_spent` are atomic too (#2295).',
                    },
                    spent: { type: 'string' },
                    remaining: { type: 'string' },
                    effective_spent: { type: 'string' },
                    reset_time_min: { type: 'integer' },
                    last_reset_min: { type: 'integer' },
                    nonce: { type: 'integer' },
                    is_reset_pending: { type: 'boolean' },
                    remaining_is_from_chain: {
                      type: 'boolean',
                      description:
                        'Delegation rail only (#1319, provenance for #1145\'s fallback): true when ' +
                        '`remaining` came from a live ERC20PeriodTransferEnforcer read, false when the ' +
                        'read failed and this is the fallback full configured budget. #2105: it is ' +
                        'now effectively always present, because this whole summary is a ' +
                        'delegation-rail response — since #2020 the retired Safe / AllowanceModule ' +
                        'rail answers 410 here rather than a summary, so there is no longer a ' +
                        'second rail for the field to be absent on. Reporting only — the on-chain ' +
                        'policy is the actual gate; this only says how fresh this number is.',
                    },
                  },
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      BudgetPrecheckRequest: {
        type: 'object',
        description:
          'The merchant quote facts the guided prepare asks Haven to pre-check (#3054). camelCase ' +
          'like the route family. `resourceUrl` is the merchant resource being bought — the ' +
          'refusal dedupe window\'s discriminating column — never this endpoint\'s own URL.',
        required: ['token', 'amountAtomic'],
        properties: {
          chainId: { type: 'integer', description: 'Advisory: the compare is scoped to the authenticated agent\'s own chain.' },
          token: { ...address, description: 'The quote\'s asset contract address — the SELECTED settlement option\'s asset.' },
          amountAtomic: {
            type: 'string',
            pattern: '^[0-9]+$',
            description: 'The amount that would be authorized, in ATOMIC units, as a non-negative integer string.',
          },
          merchantTo: {
            type: 'string',
            description:
              'The merchant payTo address from the selected option, carried onto the refusal row. ' +
              '#3518: it scopes the compare the way the payment selects its budget — a ' +
              'recipient-pinned budget for this payee wins, a pin to another payee is excluded, ' +
              'and the open budget covers the rest. Absent: only the open budget is eligible; when ' +
              'the agent holds only merchant-locked budgets for the token the answer is 409 ' +
              'budget_requires_recipient (nothing recorded), never a budget refusal. #3492/#3527: when `idempotencyKey` ' +
              'is also present, this field additionally scopes the settled-replay match below — a ' +
              'replay answer requires it to equal the stored row\'s payee.',
          },
          resourceUrl: {
            type: 'string',
            description:
              'The merchant resource being bought. Lands on the refusal row\'s dedupe key when the ' +
              'pre-check refuses. #3492/#3527: when `idempotencyKey` is also present, this field ' +
              'additionally scopes the settled-replay match below — required, and must equal the ' +
              'stored row\'s resource. The two settlement schemes persist a DIFFERENT value into ' +
              'that stored column at authorize time (erc7710: the caller\'s resourceUrl; eip3009: ' +
              'the merchant\'s own `paymentRequired.resource.url`), so the CALLER is responsible ' +
              'for sending the value that matches what was stored for the scheme it is replaying.',
          },
          idempotencyKey: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
            description:
              '#3492/#3527: the x402 idempotency key of the quote this pre-check describes. When it ' +
              'resolves to an already-SETTLED erc7710 OR eip3009 payment matching this same quote ' +
              '(confirmed, a tx_hash, settlement_scheme erc7710 or eip3009, and the SAME ' +
              'token/amountAtomic/merchantTo/resourceUrl this request names — both of the latter two ' +
              'are REQUIRED for a replay match, no task- or sub-budget pin), the pre-check answers ' +
              'sufficient — with `replay: true` — WITHOUT comparing against the now-lower remaining ' +
              'budget and WITHOUT recording a payment_refusals row: the money already moved (on ' +
              'eip3009, its funding leg did — the same fact the x402 replay guard already treats as ' +
              'replayable for every scheme), so re-refusing it as over-budget would be a false ' +
              'ledger row. Any other shape (no row, a pending child, a key collision on a different ' +
              'quote, or a task/sub-budget-scoped row) leaves today\'s compare unchanged. Omitted: ' +
              'unchanged behavior.',
          },
          recordRefusal: {
            type: 'boolean',
            description:
              '#3967: false answers the same decided 403 WITHOUT writing a payment_refusals row. ' +
              'The quote surfaces ask with this — a quote is not a payment attempt, and a later ' +
              'prepare records its own refusal if the agent goes ahead. Default true (omitted = ' +
              'record): every existing caller is unchanged.',
          },
        },
        additionalProperties: false,
      },
      BudgetPrecheckResponse: {
        type: 'object',
        description:
          'The sufficient branch of the server-side budget pre-check (#3054). The insufficient ' +
          'answer is not this schema — it is the 403 delegation_budget_exceeded refusal, which ' +
          'also lands a payment_refusals row with source "hosted_prepare".',
        required: ['sufficient', 'remaining_atomic'],
        properties: {
          sufficient: { type: 'boolean', description: 'Always true on this schema — insufficiency refuses 403 instead.' },
          remaining_atomic: {
            type: 'string',
            description: 'The remaining period budget for the requested token, in ATOMIC units, after deciding this quote fits.',
          },
          remaining_is_from_chain: {
            type: 'boolean',
            description:
              '#1319 provenance, same semantics as the allowances read\'s flag: true when the remaining figure came from a live ERC20PeriodTransferEnforcer read, false when it fell back to the configured budget. Absent when no budget row existed for the token (nothing was read).',
          },
          budget_id: {
            type: 'string',
            format: 'uuid',
            description:
              '#3518: the budget row the remaining figure describes — the payment-selection mirror\'s winner (recipient match for merchantTo, else the open budget), not the first per-token row. Absent when no row matched.',
          },
          budget_delegation_hash: {
            type: 'string',
            pattern: '^0x[0-9a-fA-F]{64}$',
            description:
              '#3518: the selected budget\'s delegation hash — the same identifier a payment authorization records as budget_delegation_hash, so a caller can verify report and payment name the same budget.',
          },
          budget_recipient_address: {
            type: ['string', 'null'],
            pattern: '^0x[0-9a-f]{40}$',
            description:
              '#3518: the selected budget\'s recipient pin — null for an open budget, the merchant payee for a pinned/merchant-locked one.',
          },
          budget_merchant_id: {
            type: ['string', 'null'],
            format: 'uuid',
            description:
              '#3518: the merchant the selected budget was issued for (#3331), null for every other budget.',
          },
          replay: {
            type: 'boolean',
            description:
              '#3492/#3527: present and true only when sufficiency was decided because `idempotencyKey` ' +
              'resolved to an already-settled erc7710 OR eip3009 replay of this exact quote — NOT ' +
              'because `remaining_atomic` covers `amountAtomic` (it may not, on this branch: the ' +
              'settlement already spent it). Absent on every other sufficient answer.',
          },
        },
        additionalProperties: false,
      },
      BalanceCoverageResponse: {
        type: 'object',
        description:
          'The #3126 sufficiency answer — whether HELD funds cover the checked amount. Deliberately ' +
          'NOT a balance: no field carries the account\'s balance, and nothing is named like the ' +
          'authority figures (remaining/available). `covered` speaks only of holdings; ' +
          '`budget_remaining_atomic` is the PERMITTED figure the allowances read reports.',
        required: ['covered', 'chain_id', 'token_address', 'token_symbol', 'checked_amount_atomic', 'budget_remaining_atomic'],
        properties: {
          covered: {
            anyOf: [
              { type: 'boolean' },
              { type: 'null' },
            ],
            description:
              'true: the chain says the agent\'s account holds at least checked_amount_atomic of ' +
              'token. false: the chain read succeeded and reports LESS — tell the user the funds ' +
              'are missing rather than retrying. null: the chain read FAILED — unverifiable, never ' +
              'treated as absence; coverage_error carries why.',
          },
          coverage_error: {
            type: 'string',
            description: 'Present only when covered is null: why the chain read could not answer.',
          },
          chain_id: { type: 'integer' },
          token_address: address,
          token_symbol: { type: 'string' },
          checked_amount_atomic: {
            type: 'string',
            description: 'The amount the coverage question was asked about, in ATOMIC units.',
          },
          budget_remaining_atomic: {
            type: 'string',
            description:
              'Context, AUTHORITY not holdings: the agent\'s remaining spend authority for the ' +
              'requested token, in ATOMIC units — the same derivation GET /machine-payments/allowances ' +
              'reports as onchain.remaining (#1090 derivation, #1145 enforcer read). Zero when no ' +
              'active budget row names the token. Compare it with covered, never instead of it.',
          },
          budget_remaining_is_from_chain: {
            type: 'boolean',
            description:
              '#1319 provenance, same semantics as the allowances read\'s flag: true when the budget figure came from a live ERC20PeriodTransferEnforcer read, false when it fell back to the configured budget. Absent when no budget row existed for the token (nothing was read).',
          },
          budget_recipient_addresses: {
            type: 'array',
            items: { type: 'string' },
            description:
              '#3518: present only when budget_remaining_atomic is "0" because the agent has no OPEN budget for the token but holds live merchant-locked budgets — their recipients, lowercase. Those budgets pay only these addresses; haven_get_allowances reports their remaining figures.',
          },
        },
        additionalProperties: false,
      },
      MachinePaymentReceipt: {
        type: 'object',
        required: ['id', 'payment_id', 'rail', 'proof_status', 'tx_hash', 'chain_id', 'resource_url', 'token_symbol', 'token_address', 'amount_raw', 'amount_human', 'created_at', 'updated_at'],
        properties: {
          id: uuid,
          payment_id: uuid,
          payment_intent_id: { anyOf: [uuid, { type: 'null' }] },
          approval_request_id: {
            anyOf: [uuid, { type: 'null' }],
            description:
              'Retained for wire compatibility; ALWAYS null. #2055 dropped `approval_requests`, so no receipt can be anchored to an approval any more.',
          },
          rail: { type: 'string' },
          settlement_scheme: {
            type: ['string', 'null'],
            description:
              'Which settlement branch ran (eip3009 | erc7710), from the intent (#946). Null on legacy-rail receipts.',
          },
          budget_delegation_hash: {
            type: ['string', 'null'],
            description:
              'The metering budget delegation, uniform across schemes (#1059). Null on the legacy rail and on intents predating migration 053.',
          },
          proof_status: {
            type: 'string',
            enum: ['payment_confirmed', 'merchant_response_observed', 'protocol_receipt_attached'],
          },
          tx_hash: {
            type: 'string',
            description:
              'Deprecated (#2998) — kept for wire compatibility. Meaning depends on `settlement_scheme`: ' +
              'the account → delegate funding transaction on eip3009, the (only) settlement transaction on erc7710. ' +
              'Prefer `funding_tx_hash` / `settlement_tx_hash`, which name which is which.',
          },
          funding_tx_hash: {
            type: ['string', 'null'],
            description:
              'The account → delegate funding transaction, relayed by Haven (#2998). Set on eip3009 and on ' +
              'scheme-less retired-x402-rail rows; null on erc7710 (no funding leg) and on scheme-less retired ' +
              'mpp-rail rows (one direct account → merchant transaction, which is the settlement).',
          },
          settlement_tx_hash: {
            type: ['string', 'null'],
            description:
              'The delegate → merchant settlement transaction (#2998). On erc7710 this is `tx_hash` itself ' +
              '(the one transaction). On eip3009 this is, first, a merchant settlement the agent reported and ' +
              'Haven verified on-chain (#3475); otherwise the merchant-reported ' +
              '`protocol_receipt_payload.transaction` when it is a non-zero 0x-prefixed 32-byte hash, else null ' +
              '— the merchant has not reported a settlement yet, or reported the zero-hash "delivered, not ' +
              'settled" marker. Trust level differs: on erc7710, and for the verified eip3009 report, Haven ' +
              'verified this hash on-chain; the eip3009 fallback is the merchant\'s claim as relayed ' +
              '(PAYMENT-RESPONSE), NOT verified on-chain by Haven. On scheme-less retired mpp-rail rows it is ' +
              '`tx_hash` itself.',
          },
          chain_id: { type: 'integer' },
          resource_url: { type: 'string', format: 'uri' },
          merchant_address: { anyOf: [address, { type: 'null' }] },
          payer_address: {
            ...address,
            description: 'The treasury account — same as `parties.treasury_account`; prefer `parties`.',
          },
          settlement_address: address,
          token_symbol: { type: 'string' },
          token_address: address,
          amount_raw: { type: 'string' },
          amount_human: { type: 'string' },
          challenge_id: { type: ['string', 'null'] },
          idempotency_key: { type: ['string', 'null'] },
          // #4579: the challenge the payment answered, stored as JSONB. The
          // database enforces no shape on the column, so the schema asserts
          // none — an open object or null.
          challenge_payload: {
            anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
            description:
              '#4579: the challenge the payment answered, stored as JSONB. The database enforces no shape on this column, so the schema states none.',
          },
          // #4579: the payment option the agent selected out of the challenge,
          // also JSONB with no database-enforced shape.
          selected_payment: {
            anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
            description:
              '#4579: the payment option the agent selected from the challenge, stored as JSONB. The database enforces no shape on this column, so the schema states none.',
          },
          // #4579: the header NAMES only. The header VALUES are the payment
          // proof and the merchant receipt — never returned on any read.
          payment_proof_header_name: {
            type: ['string', 'null'],
            description:
              '#4579: the header name the merchant expects the payment proof in; null when the challenge named none. The header VALUE is never returned.',
          },
          protocol_receipt_header_name: {
            type: ['string', 'null'],
            description:
              '#4579: the header name the merchant returns its protocol receipt in; null when the challenge named none. The header VALUE is never returned.',
          },
          // #4579: merchant-controlled and relayed VERBATIM (#3125) — the
          // merchant's PAYMENT-RESPONSE object. Nothing inside it is Haven's
          // record, and the schema must not assert a shape the merchant owns.
          protocol_receipt_payload: {
            anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
            description:
              "#4579: the merchant's PAYMENT-RESPONSE object, relayed verbatim (#3125) and merchant-controlled — nothing inside it is Haven's record. Stored as JSONB with no database-enforced shape, so the schema states none.",
          },
          merchant_status: { type: ['integer', 'null'] },
          // #3770: the paying agent's evidence-only delivery verdict, when
          // reported. Nullable = not reported; never gates anything and the
          // payment itself is unchanged.
          delivery_quality: { type: ['string', 'null'], enum: ['ok', 'unusable', 'partial', null] },
          delivery_note: { type: ['string', 'null'] },
          delivery_reported_at: { type: ['string', 'null'], format: 'date-time' },
          // #4579: the non-secret delivery pointer, echoed on the receipt
          // (#3778). Same semantics as the activity feed's field at the top of
          // this file; the 512-character cap is the evidence request's write
          // bound (`MachinePaymentEvidenceRequest.deliveryReference`).
          delivery_reference: {
            type: ['string', 'null'],
            maxLength: 512,
            description:
              '#3778: the non-secret delivery pointer reported with an accepted x402 outcome (merchant, product, value, order id); null when none was reported. Never a redemption code or other credential — those are refused at write.',
          },
          // #4534: the purchase correlation key. `purchase_group_id` is the
          // merchant's own invoice/order id (or an agent-supplied group key)
          // shared by every payment of one purchase; `parent_receipt_id` is the
          // purchase's receipt (evidence) id — the `id` of the parent purchase
          // receipt, NOT a payment id. Both null on an ungrouped payment — which
          // is fed exactly as before, never withheld.
          purchase_group_id: { type: ['string', 'null'] },
          parent_receipt_id: {
            anyOf: [uuid, { type: 'null' }],
            description:
              "The parent purchase receipt's `id` — the `machine_payment_evidence` row id of the purchase leg a fee call paid for. Null on the purchase itself and on every ungrouped payment. Joins to `id`, not to `payment_id`.",
          },
          // #4577: the same value under its old name, kept because the SDK
          // shipped `parentPaymentId` in 0.13.0-alpha.0. It holds a RECEIPT id,
          // not a payment id — prefer `parent_receipt_id`.
          parent_payment_id: {
            anyOf: [uuid, { type: 'null' }],
            deprecated: true,
            description:
              'Deprecated: same value as `parent_receipt_id`. The name is wrong — it holds a receipt (evidence) id, not a payment id. Prefer `parent_receipt_id`.',
          },
          confirmed_at: { anyOf: [isoDateTime, { type: 'null' }] },
          created_at: isoDateTime,
          updated_at: isoDateTime,
          // #2960: additive — `payer_address` above is `parties.treasury_account`
          // only; this carries the other three.
          parties: { $ref: '#/components/schemas/Parties' },
          // #3132: per row, because the SDK discards the envelope.
          scope: { $ref: '#/components/schemas/ListScope' },
        },
        additionalProperties: true,
      },
      MachinePaymentEvidenceRequest: {
        type: 'object',
        required: ['paymentId', 'rail', 'txHash'],
        properties: {
          paymentId: uuid,
          rail: { type: 'string' },
          txHash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
          // #3031: a plain string, not `format: uri`. The handler's guard was
          // string-ness only, and the SEMANTIC check — the value must equal
          // the settled payment's own resource URL — lives in
          // `modules/mpp/evidence.ts` and refuses 409 `resourceUrl does not
          // match payment intent`. The format would have refused any
          // syntactically-non-URI string the semantic check was already going
          // to answer 409, as a 400 naming a different rule; the shape check
          // states only the shape.
          resourceUrl: { type: 'string' },
          merchantStatus: { type: 'integer', minimum: 100, maximum: 599 },
          challengePayload: { type: 'object', additionalProperties: true },
          selectedPayment: { type: 'object', additionalProperties: true },
          paymentProofHeaderName: { type: 'string' },
          // #3925/#4061: on an eip3009 merchant-settlement report this is the
          // nonce proof, and it is required there (409
          // `settlement_proof_header_missing` without it).
          paymentProofHeader: { type: 'string' },
          protocolReceiptHeaderName: { type: 'string' },
          protocolReceiptHeader: { type: 'string' },
          protocolReceiptPayload: { type: 'object', additionalProperties: true },
          // #3778: the NON-SECRET delivery pointer. Bounded here; the
          // secret-shape refusal is semantic (`modules/mpp/evidence.ts`,
          // `@haven_ai/core`'s `deliveryReferenceError`) because "looks like
          // a credential" is not a JSON-Schema statement.
          deliveryReference: { type: 'string', maxLength: 512 },
          // #4534: the merchant's PAID response body, read by the explicit
          // per-merchant map in `modules/mpp/purchase-group.ts` to derive the
          // purchase correlation key. Never stored — only the derived id is.
          merchantResponse: { type: 'object', additionalProperties: true },
          // #4534: an agent-supplied purchase group key — its own field, never
          // overloaded onto `idempotencyKey`. Bounded at the evidence column's
          // width; the semantic normalization (trim, non-empty) is the module's.
          purchaseGroupId: { type: 'string', maxLength: 128 },
        },
        additionalProperties: false,
      },
      // #3770: the delivery-quality report body. `note` is a plain string —
      // the 2000-char bound is the MODULE's semantic refusal (400 with a
      // named reason), and the DB CHECK (migration 109) is the backstop; the
      // shape check states only the shape.
      MachinePaymentDeliveryQualityRequest: {
        type: 'object',
        required: ['quality'],
        properties: {
          quality: { type: 'string', enum: ['ok', 'unusable', 'partial'] },
          note: { type: 'string' },
        },
        additionalProperties: false,
      },
      MachinePaymentReconciliationEventRequest: {
        type: 'object',
        required: ['paymentId', 'rail', 'eventType'],
        properties: {
          paymentId: uuid,
          rail: { type: 'string' },
          eventType: { type: 'string', enum: ['merchant_retry_rejected_after_payment', 'merchant_call_failed_after_settlement'] },
          txHash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
          reason: { type: 'string' },
          details: { type: 'object', additionalProperties: true },
        },
        additionalProperties: false,
      },
      MachinePaymentReconciliationEventResponse: {
        type: 'object',
        required: ['event_id', 'status', 'payment_id', 'rail', 'event_type', 'created_at'],
        properties: {
          event_id: uuid,
          status: { type: 'string', enum: ['open', 'resolved'] },
          payment_id: uuid,
          rail: { type: 'string' },
          event_type: { type: 'string' },
          created_at: isoDateTime,
        },
        additionalProperties: false,
      },
      SweepAuthorization: {
        type: 'object',
        description: "EIP-3009 TransferWithAuthorization fields for a delegate → the agent's account (Haven wallet) USDC sweep.",
        required: ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce', 'token', 'chainId'],
        properties: {
          from: address,
          to: address,
          value: { type: 'string', description: 'Atomic USDC amount.' },
          validAfter: { type: 'string', description: 'Unix seconds the authorization becomes valid.' },
          validBefore: { type: 'string', description: 'Unix seconds the authorization expires.' },
          nonce: {
            type: 'string',
            description: '0x-prefixed 32-byte hex nonce.',
            pattern: '^0x[0-9a-fA-F]{64}$',
          },
          token: address,
          chainId: { type: 'integer', examples: [8453] },
        },
        additionalProperties: false,
      },
      SweepExpectedAuth: {
        type: 'object',
        description: 'Haven\'s binding over the sweep authorization context, verified by the edge signer.',
        required: ['version', 'message', 'signature', 'signer'],
        properties: {
          version: { type: 'integer', enum: [1] },
          message: { type: 'string' },
          signature: { type: 'string' },
          signer: address,
        },
        additionalProperties: false,
      },
      SweepPrepareResponse: {
        type: 'object',
        required: ['authorization', 'expected_auth', 'asset', 'amount', 'amount_atomic', 'chain_id'],
        properties: {
          authorization: { $ref: '#/components/schemas/SweepAuthorization' },
          expected_auth: { $ref: '#/components/schemas/SweepExpectedAuth' },
          asset: { type: 'string', examples: ['USDC'] },
          amount: { type: 'string' },
          amount_atomic: { type: 'string' },
          chain_id: { type: 'integer', examples: [8453] },
          sign_instructions: { type: 'string' },
        },
        additionalProperties: false,
      },
      SweepSubmitRequest: {
        type: 'object',
        required: ['authorization', 'signature'],
        properties: {
          authorization: { $ref: '#/components/schemas/SweepAuthorization' },
          // #3031: the handler's rung stated the same pattern — a 0x-prefixed
          // hex string of ANY length (the EIP-712 signature length is the
          // chain's problem at recovery, and `recoverSweepSigner` refuses a
          // bad one). Stated as the rung had it.
          signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: 'Delegate EIP-712 signature over the authorization.' },
        },
        additionalProperties: false,
      },
      SweepSubmitResponse: {
        type: 'object',
        required: ['tx_hash', 'asset', 'amount', 'amount_atomic', 'from_address', 'to_address', 'chain_id', 'explorer_url'],
        properties: {
          tx_hash: { type: 'string' },
          asset: { type: 'string', examples: ['USDC'] },
          amount: { type: 'string' },
          amount_atomic: { type: 'string' },
          from_address: address,
          to_address: address,
          chain_id: { type: 'integer', examples: [8453] },
          explorer_url: { type: 'string' },
          idempotent_replay: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      TransactionBase: {
        description: 'Fields shared by every transaction representation. The per-account page items (`GET /transactions/{accountAddress}`) are exactly this shape; the aggregated feed adds account scope on top (`Transaction`). Flat (not `allOf`-composed with `Transaction`, #2885) so `additionalProperties: false` closes properly — see `transactionBaseProperties` above.',
        type: 'object',
        required: [...transactionBaseRequired],
        properties: { ...transactionBaseProperties },
      },
      TransactionAccounting: {
        description:
          'Accounting-feed state for one transaction (#2870), read from the sync ledger — no live ' +
          'provider call. Present on a row only when the feed is available to the account, the ' +
          'user has a provider connection, and the payment has a sync row; absent otherwise.',
        type: 'object',
        required: ['provider', 'status', 'externalRef', 'error'],
        properties: {
          provider: { type: 'string', description: "Ledger provider key, e.g. 'fortnox'.", examples: ['fortnox'] },
          status: { type: 'string', enum: ['pending', 'pushed', 'failed', 'skipped'] },
          externalRef: {
            type: ['string', 'null'],
            description: "Provider-side reference once pushed ('fortnox:supplierinvoice:<n>'); null otherwise.",
          },
          error: {
            type: ['string', 'null'],
            description: 'Failure or skip reason; on a pushed row, a non-fatal note (#498). Null when clean.',
          },
        },
        additionalProperties: false,
      },
      Transaction: {
        description: 'Aggregated-feed transaction (`GET /transactions`): the shared base plus Safe/account scope. Flat, not `allOf`-composed (#2885) — see `transactionBaseProperties` above for why.',
        type: 'object',
        required: [...transactionBaseRequired, 'chainId', 'accountId', 'accountAddress', 'accountName'],
        properties: {
          ...transactionBaseProperties,
          chainId: { type: 'integer' },
          accountId: uuid,
          accountAddress: address,
          accountName: { type: 'string' },
          ownTransfer: {
            type: 'object',
            description: '#4265: present only when an opt-in aggregated feed folds the paired outbound and inbound legs of a move between two accounts owned by this user. The row retains the outbound account fields and direction for compatibility; these fields name the destination.',
            required: ['toAccountId', 'toAccountName', 'toAccountAddress'],
            properties: {
              toAccountId: uuid,
              toAccountName: { type: 'string' },
              toAccountAddress: address,
            },
            additionalProperties: false,
          },
          sale: {
            type: 'object',
            description: '#5000: present only on an inbound row into the user\'s Sales account that the Sales page counts as a sale (its own per-transaction rule, `account`-held sales only): a recorded sale, or a payment from anyone other than the owner\'s own accounts or agents without a product. Only while merchant services are on. Never on a folded move (`ownTransfer`) or on a transfer from another of the user\'s own accounts. A Stripe-held sale is never a feed row. Each field is null when not recorded.',
            required: ['productName', 'receiptNumber', 'merchantReference'],
            properties: {
              productName: { type: ['string', 'null'], description: 'The Sales page\'s product label: the catalogue name, else the recorded product name, else the product id. Null on a payment without a product.' },
              receiptNumber: { type: ['string', 'null'] },
              merchantReference: { type: ['string', 'null'] },
            },
            additionalProperties: false,
          },
          agentId: uuid,
          scope: { $ref: '#/components/schemas/ListScope' },
        },
      },
      ListScope: {
        description:
          "#3132 (owner decision 3 on #3130): what population a list row came from and what narrowed it, as two values — one value cannot say both. `source: 'wallet'` is the aggregated feed (every account's explorer window plus synthesized confirmed intents; sweeps and funding legs included); `'agent'` is the receipts view (this agent's evidence rows only). `filter` names the IDENTITY-axis narrowing applied on top (whose money / which wallet: agent, account, both), or null; token, direction and chain narrowing are deliberately not named here. `agentId=user` counts as agent-axis narrowing and selects outbound rows with NO agent attribution. `agentId` on the wallet feed NARROWS a wallet-scoped query; it does not make it the receipts view.",
        type: 'object',
        required: ['source', 'filter'],
        properties: {
          source: { type: 'string', enum: ['wallet', 'agent'] },
          filter: { type: ['string', 'null'], enum: ['agent', 'account', 'account+agent', null] },
        },
        additionalProperties: false,
      },
      TransactionsPageResponse: {
        description: 'Per-account paginated transaction list (`GET /transactions/{accountAddress}`). Items carry no account scope — the account is the path parameter.',
        type: 'object',
        required: ['transactions', 'total', 'page', 'limit', 'pages'],
        properties: {
          transactions: { type: 'array', items: { $ref: '#/components/schemas/TransactionBase' } },
          total: { type: 'integer' },
          page: { type: 'integer', minimum: 1 },
          limit: { type: 'integer' },
          pages: { type: 'integer', description: '0 when total is 0.' },
        },
        additionalProperties: false,
      },
      BalanceItem: {
        type: 'object',
        required: ['symbol', 'address', 'balance', 'formatted', 'decimals'],
        properties: {
          symbol: { type: 'string' },
          address: { type: ['string', 'null'], description: 'Token contract address; null for the chain-native token (exactly one entry).' },
          balance: { type: 'string', description: "Raw base units. On a failed read, the last successfully read balance is served instead, marked by balanceFreshness; '0' only when no balance has ever been read for this token." },
          formatted: { type: 'string' },
          decimals: { type: 'integer' },
          balanceFreshness: { $ref: '#/components/schemas/BalanceFreshness' },
        },
        additionalProperties: false,
      },
      BalanceFreshness: {
        type: 'object',
        description: 'Present only when this entry\'s balance read FAILED (#3295). Absent on a clean read. The balance string it marks is still additive: the last-known value when one exists (status stale), else the filler \'0\' (status unavailable).',
        oneOf: [
          {
            type: 'object',
            required: ['status', 'asOf'],
            properties: {
              status: { type: 'string', enum: ['stale'] },
              asOf: { type: 'string', format: 'date-time', description: 'When the served value was last successfully read from the chain.' },
            },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['status'],
            properties: {
              status: { type: 'string', enum: ['unavailable'] },
            },
            additionalProperties: false,
          },
        ],
      },
      BalancesResponse: {
        type: 'object',
        required: ['balances'],
        properties: {
          balances: { type: 'array', items: { $ref: '#/components/schemas/BalanceItem' }, description: 'Native token first, then ERC-20s in registry order. Never empty.' },
        },
        additionalProperties: false,
      },
      FundingToken: {
        type: 'object',
        required: ['symbol', 'address', 'decimals', 'balance_human', 'minimum_useful_human'],
        properties: {
          symbol: { type: 'string' },
          address: { ...address, description: "The token contract. (A funding token is always an ERC-20 — the chain-native asset is reported under `native`, not here.)" },
          decimals: { type: 'integer' },
          balance_human: { type: 'string', description: "Human-decimal balance via formatTokenValue — '0' or <int>.<2–6 fraction digits>. On a failed read (#3317), the last successfully read balance is served instead, marked by balanceFreshness; '0' only when no balance has ever been read for this token." },
          minimum_useful_human: {
            type: ['string', 'null'],
            description: "Documented per-token constant from @haven_ai/core — the smallest amount worth moving for this token (one small x402 payment plus headroom). A CONSTANT, not a policy: not a spend limit, not a minimum balance check. null when no constant is documented for the symbol; then `funded` ignores the token.",
          },
          balanceFreshness: { $ref: '#/components/schemas/BalanceFreshness' },
        },
        additionalProperties: false,
      },
      FundingResponse: {
        type: 'object',
        required: ['account_address', 'chain', 'tokens', 'native', 'funded'],
        properties: {
          account_address: { ...address, description: 'Where the human sends funds — the linked Safe address.' },
          chain: {
            type: 'object',
            required: ['id', 'name', 'explorer_url'],
            properties: {
              id: { type: 'integer' },
              name: { type: 'string' },
              explorer_url: { type: 'string' },
            },
            additionalProperties: false,
          },
          tokens: { type: 'array', items: { $ref: '#/components/schemas/FundingToken' }, description: 'The chain\'s ERC-20s in registry order (native excluded — see `native`).' },
          native: {
            type: 'object',
            required: ['symbol', 'balance_human', 'needed'],
            properties: {
              symbol: { type: 'string' },
              balance_human: { type: 'string', description: "On a failed read (#3317), the last successfully read native balance is served instead, marked by balanceFreshness; '0' only when no balance has ever been read." },
              needed: { type: 'boolean', description: 'Always false: gas is relay-sponsored (UserOps), so the funding instruction never asks for ETH.' },
              balanceFreshness: { $ref: '#/components/schemas/BalanceFreshness' },
            },
            additionalProperties: false,
          },
          faucet_url: { type: 'string', description: 'Present ONLY on testnets, from the chain registry — where a HUMAN gets dev funds. Haven never calls a faucet. Absent (not null) on mainnets.' },
          funded: { type: 'boolean', description: "True when ANY token's KNOWN balance ≥ its `minimum_useful_human` constant — a fresh read, or the stale last-known balance a failed read serves (#3317). A failed read with no last-known value can never make this true (or false): unknown is not unfunded. Native gas is not part of the question." },
          balanceFreshness: { $ref: '#/components/schemas/BalanceFreshness' },
        },
        additionalProperties: false,
      },
      PortfolioBreakdown: {
        type: 'object',
        required: ['symbol', 'balance', 'formatted', 'usdValue', 'eurValue'],
        properties: {
          symbol: { type: 'string' },
          balance: { type: 'string', description: "Raw base units. On a failed read, the last successfully read balance is served instead, marked by balanceFreshness; '0' only when no balance has ever been read for this token." },
          formatted: { type: 'string' },
          usdValue: {
            type: 'number',
            description:
              'When the price feed fails, valued at the last good price this server instance has seen for the token; 0 only if it has none (#3297).',
          },
          eurValue: { type: 'number' },
          sekValue: {
            type: 'number',
            description:
              'Same one price read as usd/eur (#3127 round 2). When the price feed fails, the last good price this server instance has seen; 0 only if it has none (#3297).',
          },
          balanceFreshness: { $ref: '#/components/schemas/BalanceFreshness' },
        },
        additionalProperties: false,
      },
      PortfolioResponse: {
        type: 'object',
        required: ['totalUsd', 'totalEur', 'breakdown'],
        properties: {
          totalUsd: { type: 'number' },
          totalEur: { type: 'number' },
          totalSek: { type: 'number' },
          breakdown: { type: 'array', items: { $ref: '#/components/schemas/PortfolioBreakdown' } },
          lastOutgoingAt: {
            type: 'string',
            format: 'date-time',
            nullable: true,
            description: '#4021 — the account\'s most recent OUTGOING transfer of any kind (agent payment or owner send; incoming transfers excluded), as the account card\'s "Last payment {relative}" footer reads it. Null when the account has never sent anything (or the probe could not see one — a failed chain read is not cached and is not reported as "no payments"). Absent from the dashboard aggregate, which prices balances only.',
          },
        },
        additionalProperties: false,
      },
      TransactionFilterOptionsResponse: {
        type: 'object',
        required: ['accounts', 'agents', 'tokens'],
        properties: {
          accounts: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'name', 'address', 'chainId'],
              properties: { id: uuid, name: { type: 'string' }, address, chainId: { type: 'integer' } },
              additionalProperties: false,
            },
          },
          agents: {
            type: 'array',
            description: 'ALL agents including revoked — unlike the dashboard preview.',
            items: {
              type: 'object',
              required: ['id', 'name', 'status'],
              properties: { id: uuid, name: { type: 'string' }, status: { type: 'string', enum: ['active', 'paused', 'pending_approval', 'revoked'] } },
              additionalProperties: false,
            },
          },
          tokens: {
            type: 'array',
            items: {
              type: 'object',
              required: ['key', 'symbol', 'address', 'chainId', 'isNative'],
              properties: {
                key: { type: 'string', description: "'<chainId>:native' or '<chainId>:<lowercased address>'." },
                symbol: { type: 'string' },
                address: { type: ['string', 'null'], description: 'null iff isNative.' },
                chainId: { type: 'integer' },
                isNative: { type: 'boolean' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      DashboardAgentAllowance: {
        type: 'object',
        required: ['tokenSymbol', 'allowanceAmount'],
        properties: {
          tokenSymbol: { type: 'string' },
          // #2400: was a bare `{ type: 'string' }`, while the identical value
          // one route over is the named `allowanceHumanAmount` (#2295). Both
          // come from the same `rails/delegation-budget-view.ts` projection, so
          // a reader of the contract alone could not tell this one was HUMAN.
          // This is about #2295's "readable from the OpenAPI spec alone"
          // holding for this emitter too.
          //
          // #2408 corrected the sentence that stood here. It said naming the
          // schema "does not DISCRIMINATE the shape — the pattern admits a bare
          // integer by design", which is why the hand literal in
          // `dashboard.test.ts` was the ONLY guard on this route's digits. The
          // pattern now discriminates: `formatTokenValue` cannot emit a bare
          // integer other than '0', so an atomic `budget_atomic` here fails the
          // round trip. The literal STAYS, now as belt-and-braces rather than
          // as the sole guard.
          allowanceAmount: allowanceHumanAmount,
        },
        additionalProperties: false,
      },
      DashboardAgentPreview: {
        type: 'object',
        required: ['id', 'name', 'status', 'avatarTint', 'accountId', 'accountName', 'accountChainId', 'allowances', 'budgets', 'budgetEndedAt', 'receivedSubBudgets', 'stats'],
        properties: {
          id: uuid,
          name: { type: 'string' },
          status: { type: 'string', enum: ['active', 'paused', 'pending_approval'], description: 'Revoked agents are excluded from the overview query. #3803: pending_approval joins — the redesigned overview must surface an agent still waiting for its connection.' },
          /**
           * #4429: the agent's stored display colour, 1..6. DISPLAY ONLY —
           * the dashboard's agent rows key their monogram off it instead of
           * hashing the name.
           */
          avatarTint: { type: 'integer', minimum: 1, maximum: 6 },
          accountId: { type: ['string', 'null'], format: 'uuid' },
          accountName: { type: ['string', 'null'] },
          accountChainId: { type: ['integer', 'null'] },
          // #3807 removed the allowances tile; this field stays because the
          // frontend still reads it (and `resetPeriodMin` is deprecated with
          // it).
          allowances: { type: 'array', items: { $ref: '#/components/schemas/DashboardAgentAllowance' }, deprecated: true },
          // #3803: the connection setup's own status, carried ONLY for a
          // `pending_approval` agent — the client shows "Remove" instead of
          // "Finish setup" when the setup expired or failed (owner decision 2).
          setupStatus: { type: 'string', description: "Present only when status is 'pending_approval': the agent's newest connection setup status (e.g. 'awaiting_connection', 'expired', 'failed')." },
          budgets: { type: 'array', items: { $ref: '#/components/schemas/DashboardAgentBudget' }, description: '#3803: every live budget from the active delegation set — expired rows follow the #3802 predicate and are absent.' },
          budgetEndedAt: { type: ['string', 'null'], format: 'date-time', description: "#4353 — when this agent's latest budget ENDED: the latest `expires_at` among its `active` delegation rows on its own account's chain whose window has closed (the rows the live `budgets` read drops, #3802). `null` when it has none; a revoked row never counts. Always sent. Display-only — it feeds the \"Budget ended\" Needs-attention item and authorises nothing." },
          receivedSubBudgets: { type: 'array', items: { $ref: '#/components/schemas/DashboardReceivedSubBudget' }, description: '#3803: sub-budget grants this agent RECEIVED, so an agent whose only authority is a received sub-budget does not read "No budget".' },
          stats: { $ref: '#/components/schemas/DashboardAgentStats' },
        },
        additionalProperties: false,
      },
      DashboardAgentBudget: {
        type: 'object',
        description: '#3803 — one delegation-rail budget with its identity and live window, for the caption the client renders in the user currency (see spotRates). budgetAtomic is the atomic integer; never parse the human `allowances[].allowanceAmount` for arithmetic.',
        required: ['id', 'delegationHash', 'chainId', 'tokenAddress', 'tokenSymbol', 'decimals', 'budgetAtomic', 'periodSeconds', 'startDate', 'expiresAt', 'periodEnd'],
        properties: {
          id: uuid,
          delegationHash: delegationHash,
          chainId: { type: 'integer' },
          tokenAddress: address,
          tokenSymbol: { type: 'string' },
          decimals: { type: 'integer' },
          budgetAtomic: { type: 'string', description: 'Base-10 atomic integer (VARCHAR(78) on the wire source).' },
          periodSeconds: { type: 'integer' },
          startDate: { type: 'string', format: 'date-time' },
          expiresAt: { type: 'string', format: 'date-time' },
          periodEnd: { type: 'string', format: 'date-time', description: 'End of the CURRENT budget period, computed from startDate + periodSeconds at read time.' },
        },
        additionalProperties: false,
      },
      AgentReceivedSubBudget: {
        type: 'object',
        description:
          '#3988 — a sub-budget grant the agent received from a parent agent, with the server-side qualifying-chain verdict. `open` follows the payment path: a grant whose chain the payment path would refuse (stopped parent budget, closed or expired parent-child row, expired grant, or the delegator\'s own self row) is `open: false`, so no surface presents it as spendable.',
        required: ['parent_agent_id', 'parent_agent_name', 'open'],
        properties: {
          parent_agent_id: uuid,
          parent_agent_name: { type: 'string' },
          open: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      ReceivedSubBudgetGrant: {
        type: 'object',
        description:
          '#3988 — one row of GET /agents/{id}/sub-budgets/received: the same wire shape as SubBudget (is_live is the server’s liveness answer) plus the parent agent’s display name. Deliberately WIDER than the chain verdict: a pending or closing grant is listed (the owner can still act on it) but only the Agent payload’s `receivedSubBudgets[].open` says whether it can pay.',
        allOf: [
          { $ref: '#/components/schemas/SubBudget' },
          {
            type: 'object',
            required: ['parent_agent_name'],
            properties: {
              parent_agent_name: { type: 'string' },
            },
            additionalProperties: false,
          },
        ],
      },
      DashboardReceivedSubBudget: {
        type: 'object',
        description: '#3803 — a sub-budget grant the agent received from a parent agent.',
        required: ['parentAgentId', 'parentAgentName', 'open'],
        properties: {
          parentAgentId: uuid,
          parentAgentName: { type: 'string' },
          open: {
            type: 'boolean',
            description:
              "#3988: true iff the WHOLE redemption chain is live by Haven's rows — the grant is open and unexpired, hangs from an open, unexpired parent-child row, and that row was carved from the parent agent's currently spendable budget delegation (the payment path would accept the chain). Not the grant's stored status alone, and never true for a self row.",
          },
        },
        additionalProperties: false,
      },
      DashboardSpendWindow: {
        type: 'object',
        description: '#3803 — one window of the 7/30-day block. gross is the booked (or re-priced) fiat; net is gross with the #3755 delegate_sweeps ratio netting applied. Both are USD/EUR/SEK triples.',
        required: ['gross', 'net', 'approx', 'payments', 'distinctMerchants', 'budgetStops'],
        properties: {
          gross: {
            type: 'object',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'number' }, eur: { type: 'number' }, sek: { type: 'number' } },
            additionalProperties: false,
          },
          net: {
            type: 'object',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'number' }, eur: { type: 'number' }, sek: { type: 'number' } },
            additionalProperties: false,
          },
          approx: { type: 'boolean', description: "Owner decision 1: true when any row's booked fiat was NULL and was priced (or needed pricing) at today's rate. Provenance only since #4165 — the display mark is `approxByCurrency`." },
          approxByCurrency: {
            type: 'object',
            description: '#4165 — the "≈" DECISION per display currency, from the one rule (`shouldMarkApprox` in @haven_ai/core): true when a row was priced at today\u2019s rate AND the conversion changes the number in that currency. USDC re-priced into USD is dollars and never sets `usd`. The client marks the figure in its display currency from this, not from `approx`. Always sent since #4165; optional so a client reading an older backend falls back to `approx`.',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'boolean' }, eur: { type: 'boolean' }, sek: { type: 'boolean' } },
            additionalProperties: false,
          },
          unpricedByCurrency: {
            type: 'object',
            description: '#4165 — true when a row needed today\u2019s rate in that currency and none was available, so it is NOT in the gross/net figure. The client says so in words rather than with a "≈".',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'boolean' }, eur: { type: 'boolean' }, sek: { type: 'boolean' } },
            additionalProperties: false,
          },
          payments: { type: 'integer', description: 'Confirmed payment rows in the window — activity, never netted.' },
          distinctMerchants: { type: 'integer', description: 'DISTINCT merchants over the window — merchant = the x402 resource host, else the recipient address. A user-level figure, never a sum of per-agent counts.' },
          budgetStops: { type: 'integer', description: 'Refusal rows whose reason was delegation_budget_exceeded or delegation_expired — a budget stopped a payment. Stays the COMBINED figure (#4353): the per-agent `refusals.budget` and `refusals.expired` buckets are separate, this is their sum.' },
        },
        additionalProperties: false,
      },
      DashboardAgentSpendWindow: {
        type: 'object',
        description: '#3803 — one window of a PER-AGENT stats block. Same gross/net/approx/payments definitions as the user-level DashboardSpendWindow; per-agent refusals instead of the user-level distinctMerchants/budgetStops rollups.',
        required: ['gross', 'net', 'approx', 'payments', 'refusals'],
        properties: {
          gross: {
            type: 'object',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'number' }, eur: { type: 'number' }, sek: { type: 'number' } },
            additionalProperties: false,
          },
          net: {
            type: 'object',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'number' }, eur: { type: 'number' }, sek: { type: 'number' } },
            additionalProperties: false,
          },
          approx: { type: 'boolean', description: "Owner decision 1: true when any row's booked fiat was NULL and was priced at today's rate." },
          approxByCurrency: {
            type: 'object',
            description: '#4165 — the "≈" DECISION per display currency, from the one rule (`shouldMarkApprox` in @haven_ai/core): true when a row was priced at today\u2019s rate AND the conversion changes the number in that currency. USDC re-priced into USD is dollars and never sets `usd`. The client marks the figure in its display currency from this, not from `approx`. Always sent since #4165; optional so a client reading an older backend falls back to `approx`.',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'boolean' }, eur: { type: 'boolean' }, sek: { type: 'boolean' } },
            additionalProperties: false,
          },
          unpricedByCurrency: {
            type: 'object',
            description: '#4165 — true when a row needed today\u2019s rate in that currency and none was available, so it is NOT in the gross/net figure. The client says so in words rather than with a "≈".',
            required: ['usd', 'eur', 'sek'],
            properties: { usd: { type: 'boolean' }, eur: { type: 'boolean' }, sek: { type: 'boolean' } },
            additionalProperties: false,
          },
          payments: { type: 'integer', description: 'Confirmed payment rows in the window — activity, never netted.' },
          refusals: { $ref: '#/components/schemas/DashboardRefusalBuckets' },
        },
        additionalProperties: false,
      },
      DashboardRefusalBuckets: {
        type: 'object',
        description: '#3803 — refusal ROW counts per bucket (not distinct reasons — #3815). relayer_budget is Haven\u2019s own cap and is never shown as the user\u2019s budget.',
        required: ['budget', 'expired', 'scope', 'failed', 'haven'],
        properties: {
          budget: { type: 'integer', description: 'delegation_budget_exceeded only (#4353 split delegation_expired out into `expired`).' },
          expired: { type: 'integer', description: '#4353 — delegation_expired: the agent tried to pay after its budget ended. Its own "Budget ended" Needs-attention item.' },
          scope: { type: 'integer', description: 'no_delegation_for_target.' },
          failed: { type: 'integer', description: 'onchain_revert.' },
          haven: { type: 'integer', description: 'relayer_budget.' },
          lastBudgetAt: { type: 'string', format: 'date-time', description: '#4324 — the latest `budget` refusal in the window. Sent on `d7` only, and only when the bucket has a row: the "Needs attention" items fire on the 7-day counts and re-arm an acknowledgement when this is after it. Absent never hides an item.' },
          lastExpiredAt: { type: 'string', format: 'date-time', description: '#4353 — the latest `expired` refusal in the window. `d7` only; absent when the bucket has no row (same rule as `lastBudgetAt`).' },
          lastScopeAt: { type: 'string', format: 'date-time', description: '#4324 — the latest `scope` refusal in the window. `d7` only; absent when the bucket is empty.' },
          lastFailedAt: { type: 'string', format: 'date-time', description: '#4324 — the latest `failed` (onchain_revert) refusal in the window. `d7` only; absent when the bucket is empty.' },
          lastHavenAt: { type: 'string', format: 'date-time', description: '#4324 — the latest `haven` (relayer_budget) refusal in the window. `d7` only; absent when the bucket is empty.' },
        },
        additionalProperties: false,
      },
      DashboardAgentStats: {
        type: 'object',
        description: '#3803 — per-agent 7/30-day figures. The spend windows carry the same definition as the user-level block; refusals are row counts per bucket over the same window.',
        required: ['d7', 'd30', 'lastPaymentAt', 'lastCounterparty'],
        properties: {
          d7: { $ref: '#/components/schemas/DashboardAgentSpendWindow' },
          d30: { $ref: '#/components/schemas/DashboardAgentSpendWindow' },
          lastPaymentAt: { type: ['string', 'null'], format: 'date-time', description: 'ALL-TIME latest confirmed payment (not windowed); null when the agent never paid.' },
          lastCounterparty: {
            type: ['object', 'null'],
            required: ['source', 'x402ResourceUrl', 'to', 'merchantName'],
            properties: {
              source: { type: ['string', 'null'] },
              x402ResourceUrl: { type: ['string', 'null'] },
              to: { type: ['string', 'null'] },
              merchantName: { type: ['string', 'null'] },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      DashboardAccountOverview: {
        type: 'object',
        description: '#3803 — per-account USDC, funding and pace. No new chain reads: the balance comes from the portfolio the overview already fetches.',
        required: ['accountId', 'chainId', 'isTestnet', 'usdcBalanceAtomic', 'usdcDecimals', 'funded', 'needs_backup_recommendation', 'usdcPace7dAtomic'],
        properties: {
          accountId: uuid,
          chainId: { type: 'integer' },
          isTestnet: { type: 'boolean', description: 'The chain registry\u2019s own testnet marker (faucet presence).' },
          usdcBalanceAtomic: { type: ['string', 'null'], description: 'The chain-registry USDC balance in base units. NULL when the balance read is unavailable — unknown, never 0.' },
          usdcDecimals: { type: ['integer', 'null'], description: 'The registry USDC decimals; null when the chain has no registry USDC.' },
          usdcBalanceFreshness: { $ref: '#/components/schemas/BalanceFreshness', description: 'Present only when the USDC balance read was stale or unavailable (#3295 marker).' },
          funded: { type: ['boolean', 'null'], description: "The account's own USDC > 0. Null when the balance is unknown — never derived from a 0." },
          needs_backup_recommendation: { type: 'boolean', description: 'Per account (the session payload answered only accounts[0] before #3803).' },
          usdcPace7dAtomic: { type: 'string', description: 'Σ confirmed − min(swept, confirmed) per (agent, token, chain) over the last 7 days, for this account\u2019s agents on this chain in the registry USDC. Swept = delegate_sweeps status submitted with a tx_hash.' },
        },
        additionalProperties: false,
      },
      // #4709 (epic #4701 decision 4): the "Since your last visit" marker and
      // the figures behind its line. Display-only — never read by a payment
      // path.
      UserVisitInput: {
        type: 'object',
        required: ['entry_id'],
        properties: {
          entry_id: { ...uuid, description: 'The client-generated entry id, stored in `sessionStorage` BEFORE the call so a retry re-opens the same entry.' },
        },
        additionalProperties: false,
      },
      UserVisitResponse: {
        type: 'object',
        required: ['previous', 'current'],
        properties: {
          previous: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'The PREVIOUS entry’s instant — the exclusive lower bound of the window. Null on the first ever visit.',
          },
          current: {
            ...isoDateTime,
            description: 'This entry’s instant — the inclusive upper bound of the window. Never goes backwards.',
          },
        },
        additionalProperties: false,
      },
      DashboardSinceAgent: {
        type: 'object',
        required: ['id', 'name', 'netSpend', 'payments'],
        properties: {
          id: uuid,
          name: { type: 'string' },
          netSpend: { type: 'number', description: 'The agent’s NET spend in the window, in the display currency (#3803’s definition with the #3755 netting).' },
          payments: { type: 'integer', description: 'Confirmed payments the agent made in the window.' },
        },
        additionalProperties: false,
      },
      DashboardSinceResponse: {
        type: 'object',
        required: ['after', 'through', 'timeWord', 'currency', 'payments', 'net', 'agents'],
        properties: {
          after: { ...isoDateTime, description: 'The window’s exclusive lower bound, echoed from the request.' },
          through: { ...isoDateTime, description: 'The window’s inclusive upper bound, echoed from the request.' },
          timeWord: {
            type: 'string',
            description: 'The fixed “Since …” word, spoken in the request’s `tz`: “Since earlier today”, “Since yesterday”, “Since Tuesday” (within six local days), or a date past six days (“Since 3 November”). The sentence around it is assembled from fixed templates in the frontend.',
          },
          currency: { type: 'string', enum: ['SEK', 'USD', 'EUR'], description: 'The display currency `net` and every agent’s `netSpend` are struck in.' },
          payments: { type: 'integer', description: 'Confirmed payments in the window, across every agent.' },
          net: { type: 'number', description: 'The window’s NET spend in the display currency.' },
          agents: {
            type: 'array',
            items: { $ref: '#/components/schemas/DashboardSinceAgent' },
            description: 'Agents with at least one confirmed payment in the window, largest net spend first.',
          },
        },
        additionalProperties: false,
      },
      DashboardOverviewResponse: {
        type: 'object',
        required: ['totals', 'change', 'actionableApprovals', 'pendingApprovals', 'onboardingProgress', 'agents', 'agentCount', 'accounts', 'spotRates', 'spend'],
        properties: {
          totals: {
            type: 'object',
            required: ['usd', 'eur'],
            properties: {
              usd: { type: 'number' },
              eur: { type: 'number' },
              // #3127 round 2: additive optional keys — the display path now
              // prices the default currency (SEK) beside the historical pair.
              // Optional, not required, so a pre-round-2 consumer reads the
              // same response unchanged (same compatibility posture as the
              // transaction feed's converted triple: additive, nothing to
              // dual-emit).
              sek: { type: 'number' },
            },
            additionalProperties: false,
          },
          change: {
            type: 'object',
            required: ['available', 'usdAmount', 'eurAmount', 'usdPercent', 'eurPercent'],
            properties: {
              available: { type: 'boolean', description: 'true iff a yesterday snapshot existed to diff against.' },
              usdAmount: { type: ['number', 'null'], description: 'Null when balanceFreshness below is unavailable: the totals are understated by an unknown amount, so no swing may be claimed.' },
              eurAmount: { type: ['number', 'null'], description: 'Null when balanceFreshness below is unavailable, as usdAmount.' },
              sekAmount: { type: ['number', 'null'], description: 'Null when yesterday’s snapshot predates migration 090 (no SEK baseline stored) or when balanceFreshness below is unavailable — the client reports the change as unavailable rather than reading a fabricated swing.' },
              usdPercent: { type: 'number', description: '0 when unavailable or the previous total was 0.' },
              eurPercent: { type: 'number' },
              sekPercent: { type: 'number', description: '0 when the SEK baseline is missing or the previous total was 0.' },
              balancesFreshness: { $ref: '#/components/schemas/BalanceFreshness', description: 'Present only when at least one of the totals\' balance reads failed (#3295): stale with the oldest served as-of time, or unavailable when some token has no known value. Absent on a clean read.' },
            },
            additionalProperties: false,
          },
          // #3807: the metrics block is gone with the four KPI tiles —
          // agentCount.active supersedes connectedAgents, spend.d30 supersedes
          // the monthly agent spend triple, and the "Successful transactions"
          // all-time count counted receives too (the issue's Method note) to
          // survive as a figure. activeAccounts was every linked Safe.
          actionableApprovals: { type: 'integer', description: 'Always 0 since #2055 — the approval queue died with the Safe rail and its table is dropped; the field survives for wire compatibility.' },
          pendingApprovals: { type: 'integer', description: 'Duplicate of actionableApprovals; always 0 since #2055, kept for compatibility.' },
          onboardingProgress: {
            type: 'object',
            required: ['hasFirstAgentPayment'],
            properties: { hasFirstAgentPayment: { type: 'boolean' } },
            additionalProperties: false,
          },
          agents: { type: 'array', items: { $ref: '#/components/schemas/DashboardAgentPreview' }, description: '#3803: EVERY delegation-rail agent in active/paused/pending_approval — the former at-most-6 cap moved to the client (#3809).' },
          // #3824: grouped dashboard activity — up to 8 groups over the
          // ROLLING last 7 days (`[now − 7×24h, now)` on the transaction
          // instant, the owner decision — #3975; the `tz` query parameter
          // buckets the day headings, default UTC), newest first, grouped
          // server-side in memory over the transaction feed. Optional so
          // pre-#3824 consumers read the same response unchanged.
          activity: {
            type: 'array',
            maxItems: 8,
            items: { $ref: '#/components/schemas/DashboardActivityGroup' },
            description: 'Grouped activity rows, newest first. Every count is a FLOOR (`countIsFloor`) when the explorer window was truncated.',
          },
          // #3944: the two empty-state facts. `hasOlderActivity` is true when
          // the feed the `activity` groups bucket over carries ANY
          // transaction outside the rolling window — activity exists, just
          // not in the window, so the card may not say "No activity yet".
          // Optional so a pre-#3944 response reads unchanged (the client
          // keeps today's copy when the signal is absent). `activityWindowDays`
          // is the rolling window's length in days (the backend's
          // `ACTIVITY_WINDOW_DAYS`), carried on the wire because the frontend
          // has no window constant and the empty-state copy may not hard-code
          // a 7 that can drift. `activityWindowStart` (#3975) is the window's
          // start instant — the same boundary the `spend.d7` SQL applies, so
          // the header's "last 7 days" and the Activity card are one window;
          // the client marks the oldest day heading partial when it cuts its
          // own local day. All three live at the ENVELOPE level — a per-row
          // `DashboardActivityGroup` field would say nothing about the rows
          // that are absent.
          hasOlderActivity: {
            type: 'boolean',
            description: 'True when the merged transaction feed carries any transaction outside the rolling `activityWindowDays` window — activity exists, just not in it. False (not absent) when an account read failed, the same degradation as the rows.',
          },
          activityWindowDays: {
            type: 'integer',
            description: 'The ROLLING window, in days — `[now − N×24h, now)`, the backend\u2019s `ACTIVITY_WINDOW_DAYS` (#3975: the same definition as `spend.d7`), carried on the wire so the client names the window without hard-coding it.',
          },
          activityWindowStart: {
            type: 'string',
            format: 'date-time',
            description: 'The rolling window\u2019s start instant, `now − 7×24h` — the same boundary the `spend.d7` SQL applies (#3975), so the header\u2019s "last 7 days" and the Activity card are one window. The client marks the oldest Activity day heading partial when this instant cuts its own local day.',
          },
          // #3858: the former 5-row `transactions` preview is removed from the
          // wire — no dashboard surface has read it since #3810.
          agentCount: {
            type: 'object',
            description: '#3803 — the overview\u2019s agents[] by status, so tiles do not derive counts from a client-side slice.',
            required: ['active', 'paused', 'pending_approval'],
            properties: {
              active: { type: 'integer' },
              paused: { type: 'integer' },
              pending_approval: { type: 'integer' },
            },
            additionalProperties: false,
          },
          accounts: { type: 'array', items: { $ref: '#/components/schemas/DashboardAccountOverview' }, description: '#3803 — one entry per delegation-rail account, in the accounts list order.' },
          spotRates: {
            type: 'object',
            description: '#3803 — today\u2019s rate per BUDGET token symbol in the user\u2019s preferred currency (see the transaction feed\u2019s resolution); null when the price read failed or quoted zero. The client has no rate of its own, so the budget captions are struck here.',
            additionalProperties: { type: ['number', 'null'] },
          },
          spend: {
            type: 'object',
            description: '#3803 — the 7/30-day block. Windows are [now − N×24h, now) on confirmed_at — the same definition as /analytics/overview. Rows are confirmed, delegation-rail agents only; revoked agents\u2019 in-window spend is included. Not counted: fees, deposits, other tokens.',
            required: ['scope', 'd7', 'd30', 'topMerchant7d', 'failedIntents7d', 'balance_by_day'],
            properties: {
              scope: { type: 'string', enum: ['mainnet', 'testnet'], description: "Owner decision 3: mainnet accounts only whenever the user has one; a testnet-only user sees test totals labelled 'Test network'." },
              d7: { $ref: '#/components/schemas/DashboardSpendWindow' },
              d30: { $ref: '#/components/schemas/DashboardSpendWindow' },
              topMerchant7d: {
                type: ['object', 'null'],
                description: 'The 7-day top merchant by USD booked sum, with RAW identity fields; null on a no-spend window.',
                required: ['key', 'x402ResourceUrl', 'to', 'merchantName'],
                properties: {
                  key: { type: 'string', description: 'The merchant identity: the x402 resource host, else the recipient address.' },
                  x402ResourceUrl: { type: ['string', 'null'], description: 'One representative x402 resource URL of this merchant\u2019s rows.' },
                  to: { type: ['string', 'null'], description: 'One representative recipient address.' },
                  merchantName: { type: ['string', 'null'], description: 'The merchant name in the one recipient-naming order without the host step (#4882): one of the user\'s own accounts, else the contact name, else the Haven-curated catalog merchant, else the receipt seller name, for the merchant address; null when none exists. The host rides beside it as `x402ResourceUrl`.' },
                },
                additionalProperties: false,
              },
              failedIntents7d: { type: 'integer', description: 'Payment intents with status failed in the 7-day window.' },
              lastFailedIntentAt: { type: 'string', format: 'date-time', description: '#4324/#4378 — the latest failure time of any failed intent in the window: `failed_at`, the time the intent became `failed` (stamped by the failure writers); rows with no stamp fall back to the latest recorded step (`created_at`, `signed_at` or `submitted_at`). Absent when the window has none. The unattributed "Payments failed" acknowledgement re-arms when this is after it.' },
              balance_by_day: {
                type: 'array',
                description: '30 days of portfolio totals, shared with analytics\u2019 BALANCE_BY_DAY_SQL. Days with no snapshot are ABSENT, not zero; totalSek is null on pre-migration-090 days.',
                items: {
                  type: 'object',
                  required: ['snapshotDate', 'totalUsd', 'totalEur', 'totalSek'],
                  properties: {
                    snapshotDate: { type: 'string', description: 'YYYY-MM-DD (UTC).' },
                    totalUsd: { type: 'number' },
                    totalEur: { type: 'number' },
                    totalSek: { type: ['number', 'null'] },
                  },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      // ── Grouped dashboard activity (#3824) ─────────────────────────────
      //
      // One row per agent + token + counterparty (+ the sending account on
      // outbound rows, #4117) + user-local day + outcome + activityType,
      // computed in memory over the dashboard's merged feed
      // (explorer window + synthesized x402 rows) — not a database table.
      // `status` is the DERIVED outcome (confirmed | pending | failed, from
      // `isError` / `paymentFlowStatus` / `paymentProofStatus`); the
      // accounting push `Transaction.status` is a different field and never
      // appears here. The fiat pair is EITHER book-time (`convertedAmount`,
      // when every member row carried a stored capture) OR serve-time
      // (`approxAmount`, today's rate via the CoinGecko read) — never both.
      // Null means "no usable price", never 0.
      DashboardActivityGroup: {
        type: 'object',
        required: [
          'count',
          'sumAtomic',
          'tokenSymbol',
          'decimals',
          'latestAt',
          'agentId',
          'agentName',
          'source',
          'x402ResourceUrl',
          'to',
          'merchantName',
          'activityType',
          'direction',
          'status',
        ],
        properties: {
          count: { type: 'integer', description: 'Rows in the group. A FLOOR, not a total, when `countIsFloor` is true — the client renders "×40+".' },
          countIsFloor: {
            type: 'boolean',
            description: 'Present ONLY when the explorer window that produced the feed was truncated: the count is a floor over an unknown total. A count is never presented as exact when it is not.',
          },
          sumAtomic: { type: 'string', description: 'Sum of the member rows\' atomic `value` strings. One token per group, so the units agree.' },
          tokenSymbol: { type: 'string', description: 'Ticker of the group’s token.' },
          decimals: { type: 'integer', description: 'Decimals of the group’s token.' },
          latestAt: { type: 'string', format: 'date-time', description: 'ISO 8601 instant of the newest member row.' },
          agentId: { type: ['string', 'null'], description: 'Agent attribution of the newest member; null when the row has no agent (deposits, unattributed transfers).' },
          agentName: { type: ['string', 'null'], description: 'Agent name of the newest member.' },
          source: { type: ['string', 'null'], description: "The newest member's source, e.g. `x402`." },
          x402ResourceUrl: { type: ['string', 'null'], description: 'The newest member’s x402 resource URL, when it is an x402 payment.' },
          to: { type: 'string', description: 'The newest member’s raw `to` field — the merchant address on outbound payments, the account’s own address on deposits, and the receiving own account’s address on a folded move (`ownTransfer`, #4268).' },
          merchantName: { type: ['string', 'null'], description: 'The counterparty name in the one recipient-naming order without the host step (#4882): one of the user\'s own accounts, else the contact name, else the Haven-curated catalog merchant, else the receipt seller name (it replaced #4099\'s contact-and-receipt-first order); null otherwise. On a deposit it is set only for a transfer from another of the user\'s own accounts, and that deposit is its own group. A folded move (`ownTransfer`, #4268) keeps the value an unfolded send would carry, so a client that predates `ownTransfer` still renders a readable out row.' },
          fromAccountName: { type: 'string', description: 'Outbound groups only (#4117): the label of the user\'s own account the money left — a contact name saved for it first, else the account\'s own name. Every member of the group left that one account. Absent on deposits and when no name resolves.' },
          ownTransfer: {
            type: 'object',
            required: ['fromAccountName', 'toAccountName'],
            properties: {
              fromAccountName: { type: 'string', description: 'The own Haven name of the account the money left; "Unnamed account" when it has none, never an address.' },
              toAccountName: { type: 'string', description: 'The own Haven name of the account the money reached; "Unnamed account" when it has none, never an address.' },
            },
            additionalProperties: false,
            description: '#4268: present only on a move between two of the user\'s own accounts, its two explorer legs folded into one group (#4265\'s fold, the same one `GET /transactions?foldOwnTransfers=1` applies). Same-day moves between the same two accounts form one group. The group keeps `direction: out`, `merchantName` and `fromAccountName` as an unfolded send would. Not set for an agent-initiated transfer, a self-send, an outbound row whose agent enrichment failed, or a leg whose partner leg was not read; each of those stays the row it was before.',
          },
          sale: {
            type: 'object',
            required: ['productName'],
            properties: {
              productName: { type: ['string', 'null'], description: 'The Sales page\'s product label when every member has the same recorded product; null when the members name different products or none.' },
            },
            additionalProperties: false,
            description: '#5000: present only on a group of sales into the user\'s Sales account (the rows `GET /transactions` marks with `sale`). Sales group apart from the day\'s other deposits, one group per day whichever products they name.',
          },
          activityType: { type: ['string', 'null'], description: "The activity class, e.g. `delegate_sweep`; null for plain transfers and x402 payments." },
          direction: { type: 'string', enum: ['in', 'out'] },
          status: { type: 'string', enum: ['confirmed', 'pending', 'failed'], description: 'The DERIVED outcome: isError → failed; a paymentFlowStatus of confirming_merchant/needs_attention or a non-terminal paymentProofStatus → pending; else confirmed.' },
          convertedAmount: { type: 'string', description: 'The book-time fiat sum — present ONLY when every member row carries a stored `convertedAmount` capture.' },
          convertedCurrency: { type: 'string', enum: ['SEK', 'USD', 'EUR'], description: 'The currency `convertedAmount` is denominated in (the user’s preference).' },
          approxAmount: { type: ['string', 'null'], description: 'The serve-time fiat sum at today’s rate — present INSTEAD of convertedAmount when any member lacked book-time fiat. Null when no usable price exists; never 0.' },
          approxCurrency: { type: 'string', enum: ['SEK', 'USD', 'EUR'], description: 'The currency `approxAmount` is denominated in (the user’s preference).' },
        },
        additionalProperties: false,
      },
      // ── Dashboard budget-remaining (#3804) ─────────────────────────────
      //
      // Display-only, cached enforcer reads. A failed or timed-out read is
      // `remaining_from_chain: false` with `remaining_atomic`/`used_atomic`
      // NULL — deliberately NOT the `?include=remaining` fallback (full
      // budget) and NOT `/analytics/overview`'s `used_atomic: "0"`: shipping
      // either would state a fact the chain did not give us. `read_at` is
      // the instant the cached read was made; the dashboard may be up to 60 s
      // behind a just-accepted payment (owner decision 1, #3804).
      DashboardBudgetRemainingEntry: {
        type: 'object',
        required: [
          'agent_id',
          'chain_id',
          'delegation_hash',
          'token_address',
          'token_symbol',
          'token_decimals',
          'budget_atomic',
          'read_at',
          'period_end',
          'remaining_atomic',
          'remaining_from_chain',
          'used_atomic',
          'sub_budget_spend',
        ],
        properties: {
          agent_id: { type: 'string', format: 'uuid' },
          chain_id: { type: 'integer' },
          delegation_hash: { type: 'string' },
          token_address: { type: 'string' },
          token_symbol: { type: 'string' },
          token_decimals: { type: 'integer' },
          budget_atomic: { type: 'string' },
          read_at: { type: ['string', 'null'], format: 'date-time', description: 'Null when the read is unknown.' },
          period_end: { type: 'string', format: 'date-time' },
          remaining_atomic: { type: ['string', 'null'], description: 'Null when the read is unknown — never "0", never the full budget.' },
          remaining_from_chain: { type: 'boolean' },
          used_atomic: { type: ['string', 'null'], description: 'Null when the read is unknown.' },
          recipient_address: {
            type: ['string', 'null'],
            pattern: '^0x[0-9a-fA-F]{40}$',
            description: '#4004 — the delegation\u2019s recipient pin; null = open budget. The display helper reads it to tell a budget locked to a merchant\u2019s verified pay-to from the open one, the same distinction the payment\u2019s own selection makes.',
          },
          start_date: {
            type: ['string', 'null'],
            format: 'date-time',
            description: '#4004 — the instant the budget\u2019s window opens. The future-dated re-key row is still returned beside its live carry row (#3802 owner decision stands); the display helper is what skips a row whose start_date is in the future.',
          },
          sub_budget_spend: {
            type: 'array',
            items: {
              type: 'object',
              required: ['agent_id', 'spent_atomic'],
              properties: {
                agent_id: { type: 'string', format: 'uuid' },
                spent_atomic: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      DashboardBudgetRemainingResponse: {
        type: 'object',
        required: ['budgets'],
        properties: {
          budgets: {
            type: 'array',
            items: { $ref: '#/components/schemas/DashboardBudgetRemainingEntry' },
          },
        },
        additionalProperties: false,
      },
      /**
       * #4707: the one payment the first-agent-payment card names.
       *
       * `payment` is `null` when the user has no QUALIFYING payment — not only
       * when they have never paid. A confirmed EIP-3009 row whose merchant leg
       * is not yet proven (no recorded settlement hash, no merchant answer) is
       * excluded, because the card claims a real event. The client renders
       * nothing for `null`, never a weaker claim.
       */
      DashboardFirstAgentPaymentResponse: {
        type: 'object',
        required: ['payment'],
        properties: {
          payment: {
            oneOf: [
              { $ref: '#/components/schemas/DashboardFirstAgentPayment' },
              { type: 'null' },
            ],
          },
        },
        additionalProperties: false,
      },
      DashboardFirstAgentPayment: {
        type: 'object',
        required: [
          'id',
          'agentName',
          'amountHuman',
          'amountRaw',
          'tokenSymbol',
          'chainId',
          'confirmedAt',
          'usdValue',
          'eurValue',
          'sekValue',
          'merchantName',
          'x402ResourceUrl',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          agentName: { type: 'string', description: 'The agent that made the payment — the card\'s heading.' },
          amountHuman: {
            type: 'string',
            description:
              'The token amount as stored. The card renders this (with `tokenSymbol`) whenever the booked fiat figure would read 0.00 — a sub-cent payment never reads "$0.00" (#3897 rule 3).',
          },
          amountRaw: { type: ['string', 'null'], description: 'The atomic amount, when the row carries one.' },
          tokenSymbol: { type: 'string' },
          chainId: { type: 'integer' },
          confirmedAt: {
            type: 'string',
            format: 'date-time',
            description: 'When the funding leg confirmed. The card says "just now" for a recent row and the date for an older one.',
          },
          usdValue: { type: ['number', 'null'], description: 'Booked USD at settle time; null when the row was never priced.' },
          eurValue: { type: ['number', 'null'], description: 'Booked EUR at settle time; null when the row was never priced.' },
          sekValue: { type: ['number', 'null'], description: 'Booked SEK at settle time; null when the row was never priced.' },
          merchantName: {
            type: ['string', 'null'],
            description:
              'The counterparty name in the one recipient-naming order without the host step (#4882): one of the user\'s own accounts, else the contact name, else the Haven-curated catalog merchant, else the receipt seller name. Null when none exists — the client then falls back to the x402 resource host, and renders no name at all rather than an address (#3810 rule 4).',
          },
          x402ResourceUrl: {
            type: ['string', 'null'],
            description: 'The x402 resource URL, whose HOST is the last displayable counterparty name. Null on a non-x402 payment.',
          },
        },
        additionalProperties: false,
      },
      // ── Agent re-key (#1698, epic #1694) ──────────────────────────────
      //
      // Named rather than inline because the dashboard renders them (#1701).
      // The wire-type ratchet (#1447) refuses a hand-written copy of a shape
      // the spec could provide, and it is right to: a generated type proves
      // nothing while the code that renders keeps its own restatement, and
      // this flow revokes and re-issues spend authority.
      AgentRekeyResidual: {
        type: 'object',
        description:
          'Reported whether or not it is recoverable — nothing about a stranded residual fails quietly.',
        required: ['atomic', 'recoverable_after_rekey'],
        properties: {
          atomic: { type: 'string' },
          token_address: { type: 'string', nullable: true },
          disposition: { type: 'string', nullable: true },
          recoverable_after_rekey: { type: 'boolean' },
          note: { type: 'string' },
        },
      },
      /**
       * The revoke-prepare 200, discriminated by `signature_scheme` (#1870).
       *
       * Named rather than inline for the reason #1701 established: a response
       * body a client renders belongs in `components/schemas`, so the
       * dashboard imports one definition instead of restating it. Only the
       * nested `user_operation` stays open — it is bundler-shaped and the
       * client relays it back verbatim.
       */
      AgentRekeyRevokePrepare: {
        oneOf: [
          {
            type: 'object',
            description: 'The treasury EOA owner signs signing_payload (EIP-712).',
            required: ['signature_scheme', 'signing_payload', 'user_operation', 'treasury_address', 'delegation_hashes', 'instructions'],
            properties: {
              signature_scheme: { type: 'string', enum: ['eip712_userop'] },
              signing_payload: eip712Payload,
              user_operation: preparedUserOperation,
              treasury_address: address,
              delegation_hashes: delegationHashList,
              instructions: { type: 'string' },
            },
          },
          {
            type: 'object',
            description: 'An account passkey signs user_op_hash via WebAuthn.',
            required: ['signature_scheme', 'user_op_hash', 'user_operation', 'treasury_address', 'delegation_hashes', 'instructions'],
            properties: {
              signature_scheme: { type: 'string', enum: ['webauthn_userop'] },
              user_op_hash: { type: 'string' },
              user_operation: preparedUserOperation,
              treasury_address: address,
              delegation_hashes: delegationHashList,
              instructions: { type: 'string' },
            },
          },
          {
            type: 'object',
            description:
              'Nothing to revoke on-chain — an agent that never held a budget, one already revoked, or one whose previous re-key was abandoned after its revoke landed (#1868). No signature is needed and the re-key advances straight to the metered stage. When an abandoned predecessor froze a carry after its own on-chain revoke and no grant has been made since, that measurement is INHERITED rather than forfeited: carry holds the frozen entries, tx_hash is the predecessor’s revoke transaction, and carry_inherited_from_rekey_id names the abandoned re-key. Otherwise the carry is empty.',
            required: ['revoked', 'stage', 'agent_has_no_authority', 'next_step'],
            properties: {
              revoked: { type: 'boolean', enum: [true] },
              tx_hash: {
                type: 'string',
                nullable: true,
                description:
                  'Null on the empty walk; the ABANDONED predecessor’s revoke transaction when its carry was inherited.',
              },
              // May be empty — the short-circuit revokes nothing on-chain.
              delegation_hashes: { type: 'array', items: delegationHash },
              stage: { type: 'string' },
              carry: {
                type: 'array',
                description:
                  'Empty on the plain short-circuit; the inherited frozen measurement when an abandoned predecessor’s carry was adopted (#1868).',
                items: {
                  type: 'object',
                  required: ['delegation_hash', 'remaining_atomic', 'from_chain'],
                  properties: {
                    delegation_hash: delegationHash,
                    remaining_atomic: { type: 'string' },
                    from_chain: { type: 'boolean' },
                  },
                },
              },
              carry_inherited_from_rekey_id: {
                type: 'string',
                format: 'uuid',
                description:
                  'Present only when the carry was inherited: the abandoned re-key whose frozen measurement this re-key adopted (#1868).',
              },
              agent_has_no_authority: { type: 'boolean' },
              next_step: { type: 'string' },
            },
          },
        ],
      },
      AgentRekeyPreflight: {
        type: 'object',
        required: [
          'rekey_id',
          'stage',
          'old_delegate_address',
          'new_delegate_address',
          'residual',
          'delegations_to_revoke',
          'next_step',
        ],
        properties: {
          rekey_id: { type: 'string', format: 'uuid' },
          stage: { type: 'string', enum: ['preflight'] },
          old_delegate_address: address,
          new_delegate_address: address,
          residual: { $ref: '#/components/schemas/AgentRekeyResidual' },
          delegations_to_revoke: { type: 'array', items: delegationHash },
          next_step: { type: 'string' },
          ordering_note: { type: 'string' },
        },
      },
      AgentRekeyIssuedDelegation: {
        type: 'object',
        required: ['delegation_hash', 'carry_role', 'token_address', 'budget_atomic', 'signing_payload'],
        properties: {
          delegation_hash: delegationHash,
          carry_role: { type: 'string', enum: ['carry', 'steady', 'reanchor'] },
          token_address: address,
          recipient_address: { type: 'string', nullable: true },
          budget_atomic: { type: 'string' },
          period_seconds: { type: 'integer' },
          start_date: { type: 'integer' },
          expires_at: { type: 'integer' },
          signing_payload: eip712Payload,
        },
      },
      AgentRekeyIssueResponse: {
        type: 'object',
        required: ['stage', 'delegate_account_address', 'delegations'],
        properties: {
          stage: { type: 'string', enum: ['issued'] },
          delegate_account_address: address,
          delegations: {
            type: 'array',
            items: { $ref: '#/components/schemas/AgentRekeyIssuedDelegation' },
          },
          skipped: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                delegation_hash: delegationHash,
                reason: { type: 'string' },
              },
            },
          },
          carry_note: { type: 'string' },
          next_step: { type: 'string' },
        },
      },
      AgentRekeyCompleteResponse: {
        type: 'object',
        required: [
          'completed',
          'stage',
          'agent_id',
          'new_delegate_address',
          'api_key',
          'api_key_prefix',
          'old_api_key_revoked',
        ],
        properties: {
          completed: { type: 'boolean' },
          stage: { type: 'string', enum: ['completed'] },
          agent_id: { type: 'string', format: 'uuid' },
          new_delegate_address: address,
          api_key: {
            type: 'string',
            description: 'Shown ONCE. Never stored in plaintext and never logged.',
          },
          api_key_prefix: { type: 'string' },
          old_api_key_revoked: { type: 'boolean' },
          invalidated_intents: { type: 'integer' },
          superseded_delegations: { type: 'integer' },
          residual_on_old_delegate: {
            type: 'object',
            properties: {
              atomic: { type: 'string' },
              recoverable: { type: 'boolean' },
              note: { type: 'string' },
            },
          },
        },
      },
      ReceiveLedgerResponse: {
        type: 'object',
        description: 'The account receive ledger (#3333): the persisted inbound index, the matched balance, and the saved off-ramp destination.',
        required: ['account_address', 'chain_id', 'usdc_address', 'balance_atomic', 'balance_formatted', 'off_ramp_destination', 'transfers'],
        properties: {
          account_address: { ...address, description: 'The receiving account address.' },
          chain_id: { type: 'integer' },
          usdc_address: { type: ['string', 'null'], description: 'The chain registry USDC contract, or null when the chain has none.' },
          balance_atomic: { type: 'string', description: 'SUM of matched (balance_consumed) inbound rows, atomic units, as a numeric string. Unmatched rows are unearned and never counted.' },
          balance_formatted: { type: 'string', description: 'The balance in USDC human decimals (6).' },
          off_ramp_destination: {
            oneOf: [{ $ref: '#/components/schemas/OffRampDestination' }, { type: 'null' }],
            description: 'The owner-saved off-ramp destination, or null when none is saved yet.',
          },
          transfers: { type: 'array', items: { $ref: '#/components/schemas/ReceiveLedgerTransfer' } },
        },
        additionalProperties: false,
      },
      ReceiveLedgerTransfer: {
        type: 'object',
        required: ['tx_hash', 'log_index', 'payer_address', 'amount_raw', 'amount_formatted', 'block_time', 'match_kind', 'matched_payment_intent_id', 'matched_receipt_id', 'balance_consumed', 'sender_is_own_address', 'earned'],
        properties: {
          tx_hash: { type: 'string' },
          log_index: {
            type: ['integer', 'null'],
            description:
              'The transfer log index in its transaction — the on-chain half of the row identity (#4903). Null when the source that wrote the row reported none.',
          },
          payer_address: { type: 'string' },
          amount_raw: { type: 'string', description: 'Atomic units, numeric string.' },
          amount_formatted: { type: 'string', description: 'USDC human decimals (6).' },
          block_time: { type: 'string', format: 'date-time' },
          match_kind: {
            oneOf: [{ type: 'string', enum: ['x402_payto', 'receipt'] }, { type: 'null' }],
            description: 'How the row is linked to evidence: an x402 settlement the account was payTo for, or a supplied receipt. Null = unmatched = unearned.',
          },
          matched_payment_intent_id: { type: ['string', 'null'], description: 'The x402 settlement intent id, present only for x402_payto. Stored for audit; never a grant.' },
          matched_receipt_id: { type: ['string', 'null'], description: 'The linked receipt document id, present only for the receipt kind.' },
          balance_consumed: { type: 'boolean', description: 'True once the row counts in balance_atomic.' },
          sender_is_own_address: {
            type: 'boolean',
            description:
              'Whether the payer is one of the owner own addresses, decided at INDEX time (#4903). Recorded, not derived at read time, so a later change to the account set cannot rewrite history.',
          },
          earned: { type: 'boolean', description: 'match_kind !== null. Unmatched = unearned; nothing is delivered on an unearned row.' },
        },
        additionalProperties: false,
      },
      OffRampDestination: {
        type: 'object',
        required: ['destination_address', 'destination_kind', 'label', 'updated_at'],
        properties: {
          destination_address: { ...address, description: 'The deposit address at the venue (Safello, Coinbase, or a custody account).' },
          destination_kind: { type: 'string', enum: ['safello', 'coinbase', 'custody_deposit'] },
          label: { type: ['string', 'null'] },
          updated_at: { type: 'string', format: 'date-time' },
        },
        additionalProperties: false,
      },
      OffRampDestinationInput: {
        type: 'object',
        required: ['destination_address'],
        properties: {
          destination_address: { ...address, description: 'The deposit address. The zero address is refused.' },
          // No schema-side default: a request-body default would let ajv
          // inject the value into payloads (shadow invariant, #3135 S5) and
          // read as a server-coerced field. The handler falls back to
          // custody_deposit when the field is absent.
          destination_kind: { type: 'string', enum: ['safello', 'coinbase', 'custody_deposit'], description: 'Defaults to custody_deposit when omitted (handler fallback).' },
        },
        additionalProperties: false,
      },
      OffRampPrepareInput: {
        type: 'object',
        required: ['amount_atomic'],
        properties: {
          amount_atomic: { type: 'string', pattern: '^[0-9]+$', description: 'The amount to move, atomic units. The recipient and token are NOT in the request: they are the saved destination and the chain registry USDC.' },
        },
        additionalProperties: false,
      },
      OffRampPrepareResponse: {
        type: 'object',
        required: ['prepared', 'submit'],
        properties: {
          prepared: {
            type: 'object',
            additionalProperties: true,
            description: 'The prepared UserOperation (same shape the owner send prepare returns) — what the OWNER signs with the account own signer.',
          },
          submit: { $ref: '#/components/schemas/OffRampSubmitInstructions' },
        },
        additionalProperties: false,
      },
      OffRampSubmitInstructions: {
        type: 'object',
        required: ['endpoint', 'token_address', 'to', 'destination_kind', 'amount_atomic', 'signature_required_from'],
        properties: {
          endpoint: { type: 'string', description: 'The submit route; it re-derives the calldata and refuses a user_operation that does not contain it.' },
          token_address: { ...address },
          to: { ...address, description: 'The saved destination — echoed so the owner signs what they verified.' },
          destination_kind: { type: 'string' },
          amount_atomic: { type: 'string', pattern: '^[0-9]+$' },
          signature_required_from: { type: 'string', enum: ['owner'], description: 'Only the account owner signs; no agent key can authorize this transfer.' },
        },
        additionalProperties: false,
      },
      ReceiptDropInput: {
        type: 'object',
        required: ['tx_hash', 'amount_raw', 'payer_address', 'signature'],
        properties: {
          tx_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$', description: 'The on-chain transfer the receipt is for — the match key.' },
          amount_raw: { type: 'string', pattern: '^[0-9]+$', description: 'Atomic units; must equal the persisted transfer amount.' },
          payer_address: { ...address, description: 'The payer the transfer names; the signature must recover to it.' },
          signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: 'EIP-191 personal signature over `haven:receipt-drop\\ntx:<tx_hash>\\namount_raw:<amount_raw>`.' },
        },
        additionalProperties: false,
      },
      ReceiptDropResponse: {
        type: 'object',
        required: ['matched', 'match_kind', 'transfer_id'],
        properties: {
          matched: { type: 'boolean', enum: [true] },
          match_kind: { type: 'string', enum: ['x402_payto', 'receipt'] },
          transfer_id: { type: 'string', format: 'uuid' },
        },
        additionalProperties: false,
      },
      InboundIngestInput: {
        type: 'object',
        required: ['tx_hash'],
        properties: {
          tx_hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
        },
        additionalProperties: false,
      },
      InboundIngestResponse: {
        type: 'object',
        required: ['ingested', 'legs_indexed', 'tx_hash'],
        properties: {
          ingested: {
            type: 'boolean',
            description:
              'false when every leg of the transaction was already indexed — idempotent re-ingest.',
          },
          legs_indexed: {
            type: 'integer',
            description: 'How many USDC legs to this account were newly indexed.',
          },
          tx_hash: { type: 'string' },
        },
        additionalProperties: false,
      },
      TransactionsResponse: {
        type: 'object',
        required: [
          'transactions',
          'total',
          'offset',
          'limit',
          'hasMore',
          'partialFailure',
          'failedAccountIds',
          'truncated',
        ],
        properties: {
          transactions: { type: 'array', items: { $ref: '#/components/schemas/Transaction' } },
          total: { type: 'integer' },
          offset: { type: 'integer' },
          limit: { type: 'integer' },
          hasMore: { type: 'boolean' },
          partialFailure: { type: 'boolean' },
          failedAccountIds: { type: 'array', items: uuid },
          truncated: {
            type: 'boolean',
            description:
              'At least one account\'s explorer read stopped at the pagination ' +
              'budget with the source still offering more, so these rows and ' +
              '`total` are a capped view rather than the full history (#2884). ' +
              'Independent of `partialFailure`.',
          },
        },
        additionalProperties: false,
      },
    },
  },
} as const

export type OpenApiSpec = typeof openapiSpec
