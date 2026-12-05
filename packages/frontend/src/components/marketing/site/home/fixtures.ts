/**
 * Fixture data for the home page's product frames (#3574, epic #3572).
 *
 * Every figure is fixture data taken from the app's own test screens, exactly
 * as the mockup's notes state: agents Atlas and Iris, a 250 USDC monthly
 * budget, Ada Lovelace AB, Fortnox invoices 1041/1042. Nothing here is
 * presented as a customer's numbers, and the frames that render them are
 * decorative (their call sites wrap them in `aria-hidden`).
 */

/** The hero frame's two agent budget rows (mockup `index.html:40-57`). */
export const AGENT_BUDGETS = [
  {
    name: 'Atlas',
    role: 'Research agent',
    used: '201.50',
    total: '250.00',
    percent: 81,
    meta: 'Monthly budget · resets 11 Jul · any recipient',
  },
  {
    name: 'Iris',
    role: 'Data-feed agent',
    used: '5.00',
    total: '500.00',
    percent: 1,
    meta: 'Monthly budget · resets 11 Jul · pinned to Klara Data AB',
  },
] as const

/** The hero frame's recent-activity rows (mockup `index.html:60-74`). */
export const RECENT_ACTIVITY = [
  {
    agent: 'Atlas',
    detail: 'Paid data.example over x402',
    status: 'In Fortnox',
    amount: '−6.20 USDC',
    when: '1 h ago',
  },
  {
    agent: 'Iris',
    detail: 'Paid Klara Data AB over x402',
    status: 'In Fortnox',
    amount: '−5.00 USDC',
    when: '1 d ago',
  },
  {
    agent: 'Atlas',
    detail: 'Paid api.example over x402',
    status: 'In Fortnox',
    amount: '−8.25 USDC',
    when: '2 d ago',
  },
] as const

/** The accounting frame's feed rows (mockup `index.html:203-206`). */
export const ACCOUNTING_FEED = [
  {
    id: 'pay_01…3Y5A',
    detail: 'Fortnox invoice 1042 · payment evidence and merchant receipt attached',
    status: 'Synced',
    ok: true,
  },
  {
    id: 'pay_01…E0G2',
    detail: 'Fortnox answered 503 · will retry',
    status: 'Failed',
    ok: false,
  },
  {
    id: 'pay_01…9K1D',
    detail: 'Fortnox invoice 1041 · payment evidence attached',
    status: 'Synced',
    ok: true,
  },
] as const

/**
 * Step 3's terminal: a short storytelling script, not a transcript (owner
 * decision, 2026-10-05, #3644 — "It doesn't have to use the actual prompt,
 * this is more for story telling and showing how easy it is to set up").
 *
 * It replaced slice 2's full working command and verbatim connector stdout,
 * which could not fit a third of the page and scrolled sideways. What still
 * holds:
 *
 * - The command keeps the published prefix verbatim
 *   (`docs/product/copy-guidelines.md`: `npx -y @haven_ai/connect@<channel>`
 *   "stays verbatim wherever it appears"), with the `@latest` dist-tag; the
 *   trailing `…` marks the flags left out. The mockup's bare
 *   `npx @haven_ai/connect` stays out: it throws "Missing --setup" before
 *   anything runs (`packages/connect/src/args.ts:285`).
 * - The output lines are illustrative and tell the real order: the key is
 *   made on the agent's machine, the agent connects, the user approves the
 *   budget in Haven. "Key", never "signing key" (copy-guidelines vocabulary).
 * - The first line points an agent at `/llms.txt` (#4713, owner answers of
 *   2026-11-09,
 *   https://github.com/d-hinders/Haven-AI/issues/4713#issuecomment-6734961163)
 *   rather than inviting it to run the command: a summary that drops the `…`
 *   hands an agent a command that stops at "Missing --setup".
 * - Every line, comments included, is at most 38 characters, so none wraps
 *   at 1280 (a column holds about 41 at 12.5px mono); narrower, the
 *   terminal wraps rather than scrolls.
 */
export const CONNECTOR_TERMINAL = {
  comment: '# agents: start at /llms.txt',
  command: 'npx -y @haven_ai/connect@latest …',
  output: [
    '✓ Key created on this machine',
    '✓ Agent connected to Haven',
    '→ Approve the budget in Haven',
    '✓ Setup complete',
  ],
  tailComment: ['# or paste the setup prompt from', '# your dashboard into your agent'],
} as const

/**
 * The developers band's 402-session transcript (mockup V19, artifact version
 * `1791288451-c24e`, `index.html:212-227`): the live session the mockup
 * plays, whose settled state is the full transcript the band has shown since
 * #3574 (#3684; owner decision of 2026-10-06 — a line-by-line transcript,
 * not character typing, not a scrolling log, not a glowing border). V19 was
 * never in `docs/product/site-mockup/`, so comments cite the artifact
 * version rather than the repo convention (`design-system.md:1486`).
 *
 * `steps` are the twelve reveal steps in reveal order; a step's lines appear
 * together (one step, one cursor, on the step's last line). Tones:
 *
 * - Comments keep the half-white the band already used, and the three
 *   `haven_*` calls keep the brand-soft tool colour.
 * - The 402 lands in the warning tone and the 200 OK in the success tone —
 *   hard-coded, because the navy band is fixed in both themes and
 *   `--v2-warning` / `--v2-success` resolve to dark orange and green on navy
 *   in the light theme (`SiteSection.tsx` pins the navy ground).
 *
 * `blankAfter` marks the two blank lines (after the 402 and after "settled
 * on Base"), which the component renders as margins so the settled pixels
 * are the band's. The band's #3579 constraint still holds: every line is at
 * most 27 characters, so the block fits a 320px phone without a sideways
 * scroller.
 */
export type DevTone = 'comment' | 'tool' | 'warning' | 'success'

export type DevStep = {
  /** The step's line(s); a multi-line step reveals them together. */
  lines: string[]
  tone?: DevTone
  /** A blank line follows this step, kept as a margin, not a text line. */
  blankAfter?: boolean
}

export const DEV_TERMINAL: { steps: DevStep[] } = {
  steps: [
    { lines: ['# An agent hits a paywall'], tone: 'comment' },
    { lines: ['GET api.example/v1/enrich'] },
    { lines: ['← 402 · pay 0.30 USDC'], tone: 'warning', blankAfter: true },
    { lines: ['# Haven checks the budget,', '# the agent signs locally'], tone: 'comment' },
    { lines: ['haven_quote_x402'], tone: 'tool' },
    { lines: ['  → within budget'] },
    { lines: ['haven_sign_x402'], tone: 'tool' },
    { lines: ['  → signed on its machine'] },
    { lines: ['haven_pay_x402'], tone: 'tool' },
    { lines: ['  → settled on Base'], blankAfter: true },
    { lines: ['← 200 OK'], tone: 'success' },
    { lines: ['# Receipt: agent, purchase,', '# policy, on-chain proof'], tone: 'comment' },
  ],
}
