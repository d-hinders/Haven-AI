/**
 * Visual regression for `/analytics` (#3038, epic #2944 closeout).
 *
 * The route shipped in slice C (#2947, PR #3014) and slice E (#2949, PR #3036)
 * without a Playwright visual spec, so the *Design visual regression* job never
 * rendered it: a regression in `MerchantsTable`/`AgentsTable` row geometry, in
 * the `BalanceSection` floor guard, or in the `StatTile` polarity chips under
 * the empty/error branches would reach `dev` invisible to the pixel gate. Both
 * releases recorded that exact gap as a residual ("`/analytics` ships with zero
 * visual baselines (visual job cannot see the page)"). This spec is the
 * printed-output check the vitest suites (`MerchantsTable.test.tsx`,
 * `AnalyticsClient.test.tsx`) cannot be: they pin structure and behaviour
 * headlessly, this one pins what the page actually paints.
 *
 * ── The capture matrix ───────────────────────────────────────────────────────
 *
 * Seven scenarios × two viewports × two colour schemes = twenty-eight baselines, all
 * named `<scenario>-<viewport>[-dark].png` under
 * `e2e/__screenshots__/analytics.visual.spec.ts/`.
 *
 *   - The scenarios ride the harness's OWN declared shapes — the populated and
 *     empty overviews and the 503 behind `analytics-populated` / `analytics-empty`
 *     / `analytics-error` (#2949). They are read off the e2e fixture layer
 *     (`fixtures/analytics-overview.ts`), whose values are generated from
 *     `scripts/screenshot.mjs`'s exported keys and pinned to them by
 *     `fixture-shape-parity.test.ts`; the harness itself is a CLI that
 *     Playwright's loader cannot collect (see that file for the measurement).
 *     So no parallel fixture set is introduced either: one declared shape, read
 *     by three surfaces. The revenue side (`revenue`, `revenue-subcent`) reads
 *     the Sales fixtures instead (`salesSummary`, `salesSummarySubCent` in
 *     `fixtures/haven-api.ts`), the same ones the Sales spec photographs.
 *   - The viewports are the single committed pair from
 *     `scripts/evidence-viewports.mjs` (1280×800 and 390×844), so the pixel
 *     gate and the #896 evidence captures render the same two widths.
 *   - The schemes are the two projects: `chromium-desktop` renders light,
 *     `chromium-desktop-dark` renders dark (#2929). Which one a capture belongs
 *     to is read from `testInfo.project.name`, never from a duplicated describe
 *     block — the #1863 failure shape is a spec that exists but nothing runs.
 *
 * ── Why whole-page, where the siblings are element-scoped ────────────────────
 *
 * `product-routes.visual.spec.ts` captures whole pages (`/dashboard`,
 * `/transactions`); `settings-accounting.visual.spec.ts` clips one card. This
 * page is the former's shape — the thing at risk is the composition of the
 * whole report (four tiles, the spend chart, the agents table, the merchants
 * table, the balance chart, in that order — the spend chart moved above the
 * table in #4481), not a card
 * isolated from its neighbours — so it is captured with `fullPage: true`,
 * un-clipped (#1738) and proven non-blank before it is allowed to stand as a
 * baseline (#1936/#1943).
 *
 * ── The structural half (#2827) ───────────────────────────────────────────────
 *
 * Every `toHaveCount` below is a locator proof that runs under
 * `VISUAL_STRUCTURE_ONLY=1` on any platform, where the pixels are not
 * compared. They close the two failure classes a screenshot cannot: a locator
 * that matches nothing, and one that matches several. This matters most on
 * this page because BOTH tables render twice — a `hidden lg:block` desktop
 * `<Table>` and a `lg:hidden` mobile row pair, one data set in two layouts —
 * so a page-wide text query resolves to two elements by DOM order and would
 * happily assert against the invisible half. Where that ambiguity exists it is
 * resolved by scoping to the owning `[data-testid]` section and/or filtering on
 * visibility, never by a bare `.first()`. The harness met the same trap on this
 * page and recorded why (#1999); these assertions are the version of that
 * lesson that runs in CI.
 *
 * ── Determinism ────────────────────────────────────────────────────────────────
 *
 *   - The clock is frozen before `goto`, the way `product-routes` does it
 *     (#2318). The Agents table's "Last payment" column is `lastPaymentCaption`
 *     → `timeAgo`, which reads `Date.now()`; the fixture's absolute
 *     `last_payment_at` values would otherwise re-bucket on a calendar
 *     boundary and change the baseline with the wall clock. The frozen instant
 *     is chosen one day and some hours past the fixture window's `to`, which
 *     puts the two agents' rows in two DIFFERENT `timeAgo` buckets ("2d ago",
 *     "1d ago" — the `COPY.frozenLastPayment*` strings below) — a frozen clock that freezes both rows onto the same string
 *     would pin the calendar and prove nothing about the column.
 *   - Everything else the page paints is absolute already, by the fixture's
 *     own contract (`ANALYTICS_RANGE` is a fixed window ending 2026-07-10T14:30Z, and
 *     every date on the response is an absolute ISO string), so no other cell
 *     moves with the date of the run.
 *   - Fonts settled, network idle, no skeleton left on screen: the three
 *     waits the whole-page captures in this suite perform before shooting.
 *
 * ── Budgets ────────────────────────────────────────────────────────────────────
 *
 * `threshold` 0.02 and the whole-page family's 150 differing pixels, both
 * taken from `product-routes.visual.spec.ts`, which is the same capture
 * family at the same two widths. The playbook's rule is that a budget of a new
 * size is re-derived, not copied (#1760/#1805, frontend playbook §4), and the
 * derivation is a mutation measured on Linux against Linux-rendered baselines
 * — which is exactly the reviewer's acceptance step for this issue: inverting
 * the `BalanceSection` floor guard must redden this spec in CI. If that
 * mutation measures over budget, the number belongs beside this line, not
 * beside the two borrowed from `/dashboard` and `/transactions`.
 *
 * ── Baselines ──────────────────────────────────────────────────────────────────
 *
 * Linux-rendered only, and never by hand: they are generated by the *Update
 * visual baselines* dispatch (`mode=changed`) on the Linux runner, per #2218.
 * Regenerating them locally is not a shortcut, it is a defect — macOS font
 * rendering differs, which is why the pixel comparison is skipped unless
 * `VISUAL_REGRESSION=1` and why `VISUAL_STRUCTURE_ONLY=1` exists at all
 * (#2827). See `docs/contributing/ship-playbooks/frontend.md` §4.
 */
import { expect, test, type Page } from '@playwright/test'
import { VISUAL_SKIP_REASON, VISUAL_SPECS_ENABLED } from './support/visual-mode'
import { expectFigureOnOneLine } from './support/money-figure'
import {
  dismissMobileSidebar,
  expectNoHorizontalOverflow,
  mockHavenApi,
  SALES_FROZEN_NOW,
  seedAuthenticatedSession,
  serveSales,
  serveSekUser,
  type SalesScenario,
} from './fixtures/haven-api'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs; the SINGLE source of evidence viewports, shared
// with the #896 captures, the /design-system gate (#897) and product-routes.
import { VIEWPORTS as SHARED_VIEWPORTS } from '../scripts/evidence-viewports.mjs'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs; the #1738 un-clip and the #1936 non-blank proof,
// the same two the whole-page product-route captures use, so both capture
// paths un-clip the shell the same way and are held to the same guard.
import { assertCaptureNotBlank, unclipScrollShell } from '../scripts/full-page-capture.mjs'
// The three scenario bodies come from the e2e fixture layer, not from the
// capture harness's own keys, even though those are the single declared shape.
// `screenshot.mjs` is a CLI that reads `import.meta.url` at module scope, and
// Playwright's own transform cannot load such an `.mjs` — the collected spec
// dies before its first test (`ReferenceError: exports is not defined in ES
// module scope`). `settings-accounting.visual.spec.ts` solves the identical
// problem by taking its bodies from `./fixtures/*` and letting
// `fixture-shape-parity.test.ts` pin them to the harness; this spec keeps the
// same discipline, so the two capture surfaces still read one declared shape.
// See `fixtures/analytics-overview.ts` for the measured diagnosis.
import {
  analyticsOverview,
  analyticsOverviewEmpty,
  analyticsOverviewFailure,
  analyticsOverviewSpendSubCent,
} from './fixtures/analytics-overview'
// The theme seed key is the APP'S OWN constant (#2929), the same contract
// `seedAuthenticatedSession` holds with `auth-storage.ts`: a storage-key
// rename has to fail this gate, not silently compare light renders against
// baselines that claim to be dark.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .ts constant with no default export shape to widen.
import { THEME_STORAGE_KEY } from '../src/lib/theme-bootstrap'

const VIEWPORTS = SHARED_VIEWPORTS as ReadonlyArray<{
  name: string
  width: number
  height: number
}>

const FULL_PAGE_MAX_DIFF_PIXELS = 150

/**
 * Playwright's default `threshold` of 0.2 hides a one-token recolour entirely
 * (measured in #1805: a `--v2-ink-3` → `--v2-ink-2` change counts ZERO
 * differing pixels at 0.2). The suite compares at 0.02 for that reason, and
 * this spec does not get to be the loose one.
 */
const PIXEL_THRESHOLD = 0.02

/**
 * The frozen instant. One day and eighteen-and-a-half hours past the fixture
 * window's `to` (2026-07-10T14:30:00Z; `timeAgo` reads `last_payment_at`, not
 * `range.to`, so the distance only has to keep the two agents' rows in
 * different `timeAgo` buckets — see the Determinism note in the header).
 */
const FROZEN_NOW = new Date('2026-07-12T09:00:00.000Z')

/**
 * The generous anchor timeout, for the measured reason recorded in
 * `product-routes.visual.spec.ts`: Playwright's 15 s default is fine against
 * CI's prebuilt standalone server and NOT fine against a locally compiled
 * route, and a too-short wait turns every real pixel finding into the #1943
 * failure class (a render problem masquerading as a selector problem).
 */
const ANCHOR_TIMEOUT_MS = 60_000

/**
 * The floor for the populated page's rendered-text poll, above
 * `full-page-capture.mjs`'s `MIN_RENDERED_CHARS` of 40 and below the lengths
 * measured on this harness in the #3038 structure run. Its ONLY role is the
 * one the poll in `product-routes` has: catch a page that never rendered at
 * all — a cold compile, a failed hydration, an error boundary — where the
 * fixtures and the copy assertions below are the stronger pins. It is
 * deliberately not set for the empty and error scenarios: for those two, a
 * short page IS the subject, and their own copy assertions are unambiguous.
 */
const POPULATED_MIN_TEXT_CHARS = 60

/** The five copy: the strings the page owns, quoted exactly as it renders them. */
const COPY = {
  heading: 'Analytics',
  /**
   * #4333 retarget: the header carries the Agent facet before the Period
   * trigger, and the bare window caption beside the picker is gone — the
   * trigger's own value span is the ONE element carrying the window words.
   */
  agentFacetTrigger: 'Agent: All agents',
  periodTrigger: 'Period: Last 30 days',
  rangeControlLegacyName: 'Analytics date range',
  /**
   * #4333: the Spent comparison is the previous window's booked total, as an
   * AMOUNT — the fixture's `totals.spent_previous` ('280.10') under
   * `$324.75`, formatted through the same money voice as the figure. No
   * delta pill and no "based on N payments" basis line any more: the
   * comparison is absolute and the Payments tile owns the count.
   */
  spentComparison: 'vs $280.10 the 30 days before',
  paymentsCaption: 'by 2 of 2 agents',
  /**
   * #4333: the Refused tile's caption is the attempts behind the count
   * ("3 attempts"); the attempted AMOUNT is no longer on the tile, and the
   * Review link exists only under a single-agent filter — this page is
   * unfiltered, so it is asserted absent.
   */
  refusedAttempts: '3 attempts',
  /**
   * #4333: the two recording caveats moved onto the label as an ⓘ hint (a
   * `StatTile` hint + `Tooltip`). The ledger floor is the fixture's
   * `refusals_recorded_from` ('2026-05-28') rendered by the client's
   * `formatFloorDate` — en-GB day + short month gives '28 May' — and the
   * price-cap clause is the same sentence the old footnote line printed.
   * Both are read off the hint trigger's aria-label, which names the content
   * for assistive tech whether or not the tooltip is open.
   */
  refusalsRecordedFrom: 'Refusals are recorded from 28 May',
  refusedUnrecorded: "Price-cap refusals in your agent's runtime are not recorded.",
  nearBudgetCount: '1/2',
  nearBudgetCaption: 'above 75% of a period budget',
  agentResearch: 'Research agent',
  agentRetired: 'Data-feed agent',
  merchantsHeading: 'Top merchants',
  balanceHeading: 'Balance over time',
  spendHeading: 'Spend over time',
  /** The fixture window ends at 14:30Z with `tz: UTC`, so the last bucket (10 Jul) is a partial day: one striped bar and this note (#3051). */
  spendPartialNote: 'The last bar is striped',
  nordshield: 'NordShield VPN',
  emptyTitle: 'No agent activity in this range',
  emptyBody: 'This window has no payments, refusals or fees to report.',
  errorTitle: 'Analytics could not load',
  errorBody: 'Nothing here moved or changed.',
  retry: 'Try again',
  frozenLastPaymentRecent: '1d ago',
  frozenLastPaymentOlder: '2d ago',
  /**
   * The two agents' budget figures as the fixture delegations would print
   * them if a half measured the read ('214.00 of 250.00 USDC' and
   * '5.00 of 500.00 USDC', USDC's 6 decimals at two fraction places). The
   * fixture's reads are stale or failed, so NEITHER half prints them: the
   * desktop cell and the phone row both render the shared `style: 'row'`
   * caption (#4426, #4432), which replaces a stale or failed read with the
   * unread caption. Kept as count-0 assertions on purpose — they are the
   * guard that a stale read's figures stay off the page (#4432 inverted the
   * count from 1: before it, the phone row's own `budgetLine` printed them
   * with a percentage).
   */
  budgetOf250: '214.00 of 250.00 USDC',
  budgetOf500: '5.00 of 500.00 USDC',
  /**
   * The #3806 `refilled-updating` caption, word for word what
   * `UNREAD_CAPTION` (lib/budget-caption.ts) prints: the fixture's read is
   * STALE — its `period_end` (2026-07-11) precedes `FROZEN_NOW`
   * (2026-07-12) — so the used amount belongs to a finished period and the
   * row says so in words instead of measuring it. Rendered once per
   * delegation in EACH half (#4432): 4 in the DOM, 2 on screen at any width.
   */
  unreadBudget: 'Usage this period couldn’t be read',
} as const

/** The four tile test ids of the #4333 grid. The fees tile is absent while
 *  the fixture's fee flag is off (the empty fixture too), asserted per
 *  scenario below. */
const TILE_IDS = [
  'stat-tile-spent',
  'stat-tile-payments',
  'stat-tile-refused',
  'stat-tile-agents-near-their-budget',
] as const

const OVERVIEW_PATH = '/analytics/overview'

/** The 503 the `analytics-error` capture scenario serves — the harness's own answer. */
const OVERVIEW_FAILURE = analyticsOverviewFailure

type OverviewBody = typeof analyticsOverview | typeof analyticsOverviewEmpty | typeof analyticsOverviewSpendSubCent

type Scenario = {
  name: 'populated' | 'empty' | 'error' | 'filtered' | 'revenue' | 'revenue-subcent' | 'spend-subcent'
  /**
   * The query the page is opened with. `filtered` (#4401) lands on
   * `?agentId=agent-research`, whose agent the `/agents` handler then names
   * with {@link LONG_AGENT_NAME}: the header state that ran 420 px wide at 390.
   * `revenue` (#4901) lands on `?view=revenue`, the switch's URL state.
   */
  query?: string
  /** What `GET /analytics/overview` answers with. `null` = the 503. */
  body: OverviewBody | null
  /**
   * #4901: turn merchant services ON and serve the Sales reads, so the
   * Spending / Revenue switch exists and the revenue side has its one answer.
   */
  sales?: boolean
  /**
   * #5105: which Sales scenario to serve when `sales` is on (default
   * `overview`), and whether the session is the SEK user. `revenue-subcent`
   * serves the rate-less sub-cent period to the SEK user, so the revenue side
   * is in USDC mode.
   */
  salesScenario?: SalesScenario
  sek?: boolean
  /**
   * The instant the page's clock is frozen to. The default is the analytics
   * fixture's own window; the revenue side reads the Sales fixture, whose days
   * sit inside the 30 days before `SALES_FROZEN_NOW`, so it freezes there.
   */
  now?: Date
  /**
   * The state the capture is of, pinned before the shutter: one assertion per
   * distinguishing feature, so a locator that drifts is a red test rather than
   * a baseline of the wrong thing.
   */
  assert: (page: Page, vp: { name: string; width: number }) => Promise<void>
}

/**
 * The section a page-level locator belongs to, located by its `data-testid`
 * rather than by a class string — the class string is the thing under test,
 * not something to locate by (the #1820 reasoning, applied to the tables).
 */
function section(page: Page, testId: string) {
  const locator = page.getByTestId(testId)
  return locator
}

/**
 * The visible half of a pair. Both tables render a desktop `<Table>` inside a
 * `hidden lg:block` wrapper and a mobile row pair inside a `lg:hidden` one, so
 * at either width exactly one of the two is on screen. Asserting the visible
 * count to 1 pins the collapse as well as the row; asserting the raw count to 2
 * pins that the pair is still a pair, which is what catches a change that makes
 * the page render NEITHER (count 0) or BOTH (count 4, a lost `lg:hidden`).
 */
async function expectExactlyOneVisible(row: ReturnType<Page['getByTestId']>, text: string) {
  await expect(row.getByText(text, { exact: true }).filter({ visible: true })).toHaveCount(1)
}

/**
 * A long agent name (#4401): at 390 it fills the facet's row and truncates, so
 * the Period picker wraps under it; from `sm` the facet's bound truncates it.
 */
const LONG_AGENT_NAME = 'Quarterly procurement research agent for the Nordic region'

const SCENARIOS: Scenario[] = [
  {
    name: 'populated',
    body: analyticsOverview,
    async assert(page, vp) {
      // ── The four tiles, and the basis each one quotes (#4333) ─────────────
      const tiles = section(page, 'analytics-tiles')
      await expect(tiles).toHaveCount(1)
      for (const testId of TILE_IDS) {
        await expect(page.getByTestId(testId)).toHaveCount(1)
      }
      // The fees tile is ABSENT while the fixture's fee flag is off (#4333):
      // a $0.00 there would report "nothing charged this period", which is
      // not the same fact as "the product is not charging fees" — and the
      // absence IS the saying now.
      await expect(page.getByTestId('stat-tile-fees-paid-to-haven')).toHaveCount(0)
      // The Spent comparison is absolute: the previous window's booked total
      // as an amount, never a percentage pill.
      await expect(section(page, 'stat-tile-spent').getByText(COPY.spentComparison)).toHaveCount(1)
      await expect(section(page, 'stat-tile-payments').getByText(COPY.paymentsCaption)).toHaveCount(1)
      await expect(section(page, 'stat-tile-refused').getByText(COPY.refusedAttempts)).toHaveCount(1)
      // Unfiltered page: no Review link — there is no page-level refused
      // list to review (#4333), and no attempted amount on the tile.
      await expect(section(page, 'stat-tile-refused').getByText('Review')).toHaveCount(0)
      await expect(section(page, 'stat-tile-refused').getByText(/\$3\.00 attempted/)).toHaveCount(0)
      // The two recording caveats ride the ⓘ hint on the label (#4333): the
      // ledger floor the response reports and the one class the ledger never
      // sees, named rather than silently absent from the count. Neither
      // renders as visible tile text — they are the hint's aria-label and
      // its tooltip — and no page-level caveat line exists any more.
      const refusedHint = section(page, 'stat-tile-refused').getByTestId('analytics-refused-hint')
      await expect(refusedHint).toHaveCount(1)
      await expect(refusedHint).toHaveAttribute('aria-label', new RegExp(COPY.refusalsRecordedFrom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      await expect(refusedHint).toHaveAttribute('aria-label', new RegExp(COPY.refusedUnrecorded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      await expect(refusedHint).not.toHaveAttribute('aria-label', /hosted tools|quote/i)
      await expect(page.getByTestId('analytics-refusal-caveats')).toHaveCount(0)
      await expect(
        section(page, 'stat-tile-agents-near-their-budget').getByText(COPY.nearBudgetCount),
      ).toHaveCount(1)
      await expect(
        section(page, 'stat-tile-agents-near-their-budget').getByText(COPY.nearBudgetCaption),
      ).toHaveCount(1)
      // No delta chips render anywhere on the grid (#4333): the comparison is
      // the footnote, and no StatusBadge percent chip rides the figures.
      await expect(tiles.getByText(/vs previous 30 days/)).toHaveCount(0)

      // ── Spend over time (#3051): the chart slice D built, on the page ────
      // One heading, the desktop/narrow chart pair with exactly one visible
      // at this viewport, and a grey refusal dash under the slot for each of
      // the fixture's two refusal days (two per rendering) — the marker is
      // drawn under the slot, not as a cap, and barless days included.
      const spend = section(page, 'analytics-spend-section')
      await expect(spend).toHaveCount(1)
      await expect(spend.getByRole('heading', { name: COPY.spendHeading })).toHaveCount(1)
      await expect(spend.getByTestId('stacked-bar-chart').filter({ visible: true })).toHaveCount(1)
      await expect(spend.getByTestId('chart-refusal-marker')).toHaveCount(4)
      // The partial-day treatment on the capture itself: under the
      // continuous axis (#4334) the section hands the chart every local
      // date the window touches, so BOTH cut edge days render per view —
      // the window's first day (June 10) is an empty partial slot (no
      // by_day row), the last (July 10) has a bar — 2 chart-days × 2
      // renderings = 4. The partial note still names the last end only:
      // it claims stripes for partial days that have a bar, while empty
      // partial slots are named in the tooltip and the table.
      await expect(spend.locator('[data-testid="chart-day"][data-partial="true"]')).toHaveCount(4)
      await expect(spend.getByText(COPY.spendPartialNote, { exact: false })).toHaveCount(1)

      // ── The period control, in its resting state ─────────────────────────
      // #4116: the header's control is the list-controls Period trigger — a
      // CLOSED menu button named "Period: Last 30 days"; the default window is
      // 30d (`DEFAULT_ANALYTICS_RANGE`) and the fixture's range is a 30-day
      // window, so the trigger and the caption agree without any interaction.
      // It is deliberately NOT opened here: an open panel is a mid-interaction
      // frame, and a click would leave the capture of a transition. The
      // SegmentedControl wrapper's radiogroup is asserted gone by name.
      const trigger = page.getByRole('button', { name: COPY.periodTrigger })
      await expect(trigger).toHaveCount(1)
      await expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
      await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByRole('radiogroup', { name: COPY.rangeControlLegacyName })).toHaveCount(0)
      // #4333: the header carries the Agent facet BEFORE the Period trigger,
      // and the bare window caption is gone — 'Last 30 days' now appears in
      // exactly ONE element, the trigger's own value span. A second copy
      // would be the retired caption back on the page.
      const facet = page.getByRole('button', { name: COPY.agentFacetTrigger })
      await expect(facet).toHaveCount(1)
      await expect(facet).toHaveAttribute('aria-haspopup', 'menu')
      await expect(facet).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByText('Last 30 days', { exact: true })).toHaveCount(1)

      // ── The agents table ───────────────────────────────────────────────────
      const agents = section(page, 'analytics-agents-section')
      await expect(agents).toHaveCount(1)
      // #4481: the spend chart sits ABOVE the table (owner decision
      // 2026-10-27). Asserted on the rendered DOM, not just in vitest — the
      // reorder is the whole point of the slice, and a baseline alone cannot
      // say which section is which.
      const spendBox = await spend.boundingBox()
      const agentsBox = await agents.boundingBox()
      expect(spendBox && agentsBox).toBeTruthy()
      expect(spendBox!.y).toBeLessThan(agentsBox!.y)
      await expect(agents.getByText(COPY.agentResearch)).toHaveCount(2)
      await expect(agents.getByText(COPY.agentRetired)).toHaveCount(2)
      await expectExactlyOneVisible(agents, COPY.agentResearch)
      await expectExactlyOneVisible(agents, COPY.agentRetired)
      // Both halves render each budget through the one shared `style: 'row'`
      // caption projection (#4426 desktop, #4432 phone), and neither measures
      // the fixture's budgets (#3806): the Research read is stale — its
      // `period_end` precedes `FROZEN_NOW`, the `refilled-updating` state —
      // and the Data-feed read failed (`unknown`). So no `role=progressbar`
      // renders, no figure is printed anywhere in the DOM, and every budget
      // says the period couldn't be read: once per delegation per half,
      // 4 in the DOM, and exactly the 2 of the half that is displayed on
      // screen at any width. (The role is an accessibility-tree role, so at
      // mobile, where the desktop half is `display:none`, a bar count reads
      // 0 on both halves for the same page.)
      await expect(agents.getByText(COPY.budgetOf250)).toHaveCount(0)
      await expect(agents.getByText(COPY.budgetOf500)).toHaveCount(0)
      await expect(agents.getByRole('progressbar')).toHaveCount(0)
      await expect(agents.getByText(COPY.unreadBudget)).toHaveCount(4)
      await expect(agents.getByText(COPY.unreadBudget).filter({ visible: true })).toHaveCount(2)

      // ── The merchants table ────────────────────────────────────────────────
      const merchants = section(page, 'analytics-merchants-section')
      await expect(merchants).toHaveCount(1)
      await expect(
        merchants.getByRole('heading', { name: COPY.merchantsHeading, exact: true }),
      ).toHaveCount(1)
      // Scoped to its own section, `NordShield VPN` is unambiguous here. The
      // capture harness needs a visibility filter for the same string because
      // the agents table's `revealAt="xl"` "Top merchant" cell carries it too
      // (#1999); scoping is the cheaper half of that lesson, and the filter is
      // kept anyway as the proof that the visible rendering is the one shown.
      await expect(merchants.getByText(COPY.nordshield, { exact: true })).toHaveCount(2)
      await expectExactlyOneVisible(merchants, COPY.nordshield)

      // ── The balance chart, and the floor under it ─────────────────────────
      // `BalanceSection` returns `null` below `MIN_CHARTABLE_DAYS`, so this
      // assertion is the one the reviewer's mutation flips: with the floor
      // guard inverted, the section is gone and the capture is red rather than
      // quietly a page without a chart.
      const balance = section(page, 'analytics-balance-section')
      await expect(balance).toHaveCount(1)
      await expect(
        balance.getByRole('heading', { name: COPY.balanceHeading, exact: true }),
      ).toHaveCount(1)
      await expect(balance.getByTestId('area-chart')).toHaveCount(2)
      await expect(balance.getByTestId('area-chart').filter({ visible: true })).toHaveCount(1)

      // #4480: the fixture's balance RISES (12,342.12 → 12,640.55), so the
      // visible "Net change" wears the success token. Asserted before the
      // pixels, so a capture that silently lost the tone fails by name rather
      // than as an unattributable diff.
      const delta = balance.getByTestId('area-delta').filter({ visible: true })
      await expect(delta).toHaveCount(1)
      await expect(delta).toHaveText(/^Net change \+/)
      await expect(delta).toHaveClass(/text-\[var\(--v2-success\)\]/)

      // ── The frozen clock, where it is on screen ───────────────────────────
      // Desktop only: on mobile the "Last payment" value lives in the row's
      // collapsed disclosure, which is closed, so the strings are not in the
      // tree at all. Asserting them there would be an assertion about nothing.
      if (vp.width >= 1024) {
        await expect(agents.getByText(COPY.frozenLastPaymentRecent, { exact: true })).toHaveCount(1)
        await expect(agents.getByText(COPY.frozenLastPaymentOlder, { exact: true })).toHaveCount(1)
      }

      // ── The states this page is NOT in ────────────────────────────────────
      // The new-user state and the two other states are mutually exclusive
      // with this one by what they report about the request, so their absence
      // is a fact about the render, not a hope. The sparse band is gone with
      // #4333 — its test id must not come back with it.
      await expect(page.getByTestId('analytics-sparse-line')).toHaveCount(0)
      await expect(page.getByTestId('analytics-agent-notice')).toHaveCount(0)
      await expect(page.getByText('No agent activity yet')).toHaveCount(0)
      await expect(page.getByText(COPY.emptyTitle)).toHaveCount(0)
      await expect(page.getByTestId('analytics-page').getByRole('alert')).toHaveCount(0)
    },
  },
  {
    name: 'empty',
    body: analyticsOverviewEmpty,
    async assert(page) {
      // The endpoint ANSWERED and found nothing, which is a different page from
      // the one that did not answer: the empty state names what was looked for,
      // and failure copy must be absent, asserted loudly — an outage must never
      // be allowed to photograph itself as an empty state. NOTE: this is the
      // QUIET-WINDOW state, not the new-user one — the shared fixture's
      // `/agents` handler names agents, so the page can report something and
      // simply has nothing in this range (#4333).
      await expect(
        page.getByRole('heading', { name: COPY.emptyTitle, exact: true }),
      ).toHaveCount(1)
      await expect(page.getByText(COPY.emptyBody)).toHaveCount(1)
      // Scoped to the page container, not the document: the app shell and the
      // route announcer carry alert/surface roles of their own (the structure
      // run measured 2 page-external alerts on every scenario), and the thing
      // this assertion governs is the report's own failure region.
      await expect(page.getByTestId('analytics-page').getByRole('alert')).toHaveCount(0)
      await expect(page.getByText(COPY.errorTitle)).toHaveCount(0)
      await expect(page.getByRole('button', { name: COPY.retry, exact: true })).toHaveCount(0)

      // One empty state, not four tiles each asserting "nothing" in the
      // confident layout of a working page — the screen-shape an outage passes
      // for free, which is why the tiles are asserted absent rather than zero.
      await expect(page.getByTestId('analytics-tiles')).toHaveCount(0)
      for (const testId of TILE_IDS) {
        await expect(page.getByTestId(testId)).toHaveCount(0)
      }
      await expect(page.getByTestId('stat-tile-fees-paid-to-haven')).toHaveCount(0)
      await expect(page.getByTestId('analytics-spend-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-agents-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-merchants-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-balance-section')).toHaveCount(0)
      await expect(page.getByTestId('area-chart')).toHaveCount(0)
      await expect(page.getByTestId('analytics-sparse-line')).toHaveCount(0)
      await expect(page.getByText('No agent activity yet')).toHaveCount(0)

      // The empty response's floor is `null` (#3013), so the ledger-floor
      // clause has no date to name — absence asserted, because a floor
      // invented here would report a coverage the ledger does not hold.
      await expect(page.getByText(COPY.refusalsRecordedFrom)).toHaveCount(0)

      // The header survives an empty report: the facet and the control are
      // still on the page to change it — an empty report is not an
      // unavailable one. ONE exact-text element carries the window words —
      // the trigger's value span (#4333; the bare caption is retired).
      await expect(page.getByText('Last 30 days', { exact: true })).toHaveCount(1)
      await expect(page.getByRole('button', { name: COPY.agentFacetTrigger })).toHaveCount(1)
      await expect(page.getByRole('button', { name: COPY.periodTrigger })).toHaveCount(1)
      await expect(page.getByRole('radiogroup', { name: COPY.rangeControlLegacyName })).toHaveCount(0)
    },
  },
  {
    name: 'filtered',
    query: '?agentId=agent-research',
    // The UNFILTERED body on purpose: this scenario pins the header (the
    // facet set to a long name), not a filtered report — the Agents table
    // below still lists both agents. A filtered body is not a fixture shape
    // the harness declares (#4401 design review, nit).
    body: analyticsOverview,
    async assert(page, vp) {
      // The filter landed: the facet names the long agent and tints.
      const facet = page.getByRole('button', { name: `Agent: ${LONG_AGENT_NAME}` })
      await expect(facet).toHaveCount(1)
      await expect(facet).toHaveAttribute('data-active', 'true')
      const period = page.getByRole('button', { name: COPY.periodTrigger })
      await expect(period).toHaveCount(1)
      await expect(page.getByTestId('analytics-tiles')).toHaveCount(1)
      // The header holds both controls inside its own box: at 390 Period
      // wraps to a second line rather than pushing the page (#4401).
      const facetBox = await facet.boundingBox()
      const periodBox = await period.boundingBox()
      const headerBox = await page.getByTestId('analytics-page').locator('header').boundingBox()
      expect(facetBox && periodBox && headerBox).toBeTruthy()
      expect(periodBox!.x + periodBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width + 1)
      expect(facetBox!.x + facetBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width + 1)
      if (vp.width < 640) expect(periodBox!.y).toBeGreaterThan(facetBox!.y)
      expect(await expectNoHorizontalOverflow(page)).toMatchObject({ hasOverflow: false })
    },
  },
  {
    // #4901: the Spending / Revenue switch, on the revenue side. Merchant
    // services are ON (the Sales reads are served) and the page opens on
    // `?view=revenue`, so the capture is the side the switch adds: the tiles,
    // the by-product chart and the by-product breakdown, with the Agent facet
    // gone and the link to Sales in its place.
    name: 'revenue',
    query: '?view=revenue',
    body: analyticsOverview,
    sales: true,
    now: SALES_FROZEN_NOW,
    async assert(page) {
      // The switch is on the page, Revenue selected — the URL state landed.
      const tabs = page.getByRole('tablist', { name: 'Analytics view' })
      await expect(tabs).toHaveCount(1)
      await expect(page.getByRole('tab', { name: 'Revenue' })).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByRole('tab', { name: 'Spending' })).toHaveAttribute('aria-selected', 'false')

      // The Agent facet is hidden on the revenue side; the link to Sales takes
      // its place, and the period control stays.
      await expect(page.getByRole('button', { name: COPY.agentFacetTrigger })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'View in Sales' })).toHaveCount(1)
      await expect(page.getByRole('button', { name: COPY.periodTrigger })).toHaveCount(1)

      // The tiles: the period's total, the count of sales, the average, and
      // what moved between the owner's own accounts (in no total).
      const tiles = page.getByTestId('analytics-revenue-tiles')
      await expect(tiles).toHaveCount(1)
      await expect(tiles.getByText('Revenue', { exact: true })).toHaveCount(1)
      await expect(tiles.getByText('$2.14', { exact: true })).toHaveCount(1)
      await expect(tiles.getByText('Sales', { exact: true })).toHaveCount(1)
      // Every revenue payment (3 sales + 1 without a product), and the total over them (#4981).
      await expect(tiles.getByText('4', { exact: true })).toHaveCount(1)
      await expect(tiles.getByText('per payment')).toHaveCount(1)
      await expect(tiles.getByText('Not counted', { exact: true })).toHaveCount(1)
      await expect(tiles.getByText('$0.50', { exact: true })).toHaveCount(1)
      await expect(tiles.getByText('1 transfer between your accounts')).toHaveCount(1)

      // The chart is the SHARED StackedBarChart, and its screen-reader table
      // carries no Refusals column (#4900's opt-in).
      const chart = page.getByTestId('analytics-revenue-by-day')
      await expect(chart).toHaveCount(1)
      await expect(chart.getByTestId('stacked-bar-chart').filter({ visible: true })).toHaveCount(1)
      await expect(chart.getByTestId('chart-data-table').getByText('Refusals')).toHaveCount(0)

      // By product is the shared breakdown card, fed by the same summary.
      const byProduct = page.getByTestId('analytics-revenue-by-product')
      await expect(byProduct).toHaveCount(1)
      await expect(byProduct.getByText('Chat completion').filter({ visible: true })).toHaveCount(1)

      // The spend side is gone with its request: no spend tiles, no spend
      // chart, no agents table.
      await expect(page.getByTestId('analytics-tiles')).toHaveCount(0)
      await expect(page.getByTestId('analytics-spend-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-agents-section')).toHaveCount(0)

      // The header holds the link and the period control inside its own box at
      // 390, and the page never scrolls sideways (#4401's rule, on the side
      // that adds a control).
      expect(await expectNoHorizontalOverflow(page)).toMatchObject({ hasOverflow: false })
    },
  },
  {
    // #5105: the revenue side on the rate-less sub-cent period, in USDC mode
    // (a SEK user, no rate served): Analytics' Revenue tile is the second copy
    // of the #5088 sum rule's widest figure, and it stays on one line (#4400).
    name: 'revenue-subcent',
    query: '?view=revenue',
    body: analyticsOverview,
    sales: true,
    salesScenario: 'overview-subcent',
    sek: true,
    now: SALES_FROZEN_NOW,
    async assert(page) {
      const tiles = page.getByTestId('analytics-revenue-tiles')
      await expect(tiles).toHaveCount(1)
      const revenue = tiles.getByTestId('stat-tile-revenue')
      // #5105 owner decision: in USDC mode the unit sits in the tile's unit
      // slot and a 4+ integer-digit figure is set one size down (compact).
      await expect(revenue.locator('p').nth(1)).toHaveText(/^12,345\.6789\s*USDC$/)
      await expect(revenue.locator('p').nth(1)).toHaveClass(/text-xl/)
      await expect(revenue).not.toContainText('\u2248')
      await expect(revenue).not.toContainText('kr')
      await expectFigureOnOneLine(revenue, 'Analytics Revenue')
      await expectFigureOnOneLine(tiles.getByTestId('stat-tile-average-sale'), 'Analytics Average sale')
      expect(await expectNoHorizontalOverflow(page)).toMatchObject({ hasOverflow: false })
    },
  },
  {
    // #5194: the spend side with one agent and one merchant under half a
    // cent. Both Spent columns print four decimals in every cell, each value
    // as booked; the phone cards and the tiles decide per value.
    name: 'spend-subcent',
    body: analyticsOverviewSpendSubCent,
    async assert(page, vp) {
      // ── The tiles: standalone figures, each on its own count ──────────────
      const tiles = section(page, 'analytics-tiles')
      await expect(tiles).toHaveCount(1)
      const spent = section(page, 'stat-tile-spent')
      await expect(spent.getByText('$312.50', { exact: true })).toHaveCount(1)
      await expect(spent.getByText('vs $0.0049 the 30 days before')).toHaveCount(1)
      const fees = section(page, 'stat-tile-fees-paid-to-haven')
      await expect(fees).toHaveCount(1)
      await expect(fees.getByText('$0.0031', { exact: true })).toHaveCount(1)
      // No tile prints a non-zero figure as zero.
      await expect(tiles.getByText('$0.00', { exact: true })).toHaveCount(0)

      const agents = section(page, 'analytics-agents-section')
      const merchants = section(page, 'analytics-merchants-section')
      await expect(agents).toHaveCount(1)
      await expect(merchants).toHaveCount(1)
      const shown = (scope: typeof agents, text: string, exact = true) =>
        scope.getByText(text, { exact }).filter({ visible: true })

      if (vp.width >= 1024) {
        // ── The desktop columns: four decimals in every cell ────────────────
        await expect(shown(agents, '$312.4983')).toHaveCount(1)
        await expect(shown(agents, '$0.0031')).toHaveCount(1)
        await expect(shown(agents, '$312.50')).toHaveCount(0)
        await expect(shown(merchants, '$225.2483')).toHaveCount(1)
        await expect(shown(merchants, '$87.2500')).toHaveCount(1)
        await expect(shown(merchants, '$0.0031')).toHaveCount(1)
      } else {
        // ── The phone cards: per value, compact above half a cent ───────────
        await expect(shown(agents, '$312.50 spent', false)).toHaveCount(1)
        await expect(shown(agents, '$0.0031 spent', false)).toHaveCount(1)
        await expect(shown(merchants, '$225.25 spent', false)).toHaveCount(1)
        await expect(shown(merchants, '$87.25 spent', false)).toHaveCount(1)
        await expect(shown(merchants, '$0.0031 spent', false)).toHaveCount(1)
      }

      await expectFigureOnOneLine(spent, 'Analytics Spent')
      await expectFigureOnOneLine(fees, 'Analytics Fees paid to Haven')
      expect(await expectNoHorizontalOverflow(page)).toMatchObject({ hasOverflow: false })
    },
  },
  {
    name: 'error',
    body: null,
    async assert(page) {
      // `role="alert"` is the primitive's own contract; the title is the page's
      // copy; the one remedy the page has evidence for is the button. Scoped
      // to the page container for the same reason the empty scenario's
      // absence assertion is: the shell contributes alerts of its own (the
      // structure run measured 3 document-wide where the page owns 1).
      await expect(page.getByTestId('analytics-page').getByRole('alert')).toHaveCount(1)
      await expect(
        page.getByRole('heading', { name: COPY.errorTitle, exact: true }),
      ).toHaveCount(1)
      await expect(page.getByText(COPY.errorBody)).toHaveCount(1)
      await expect(
        page.getByRole('button', { name: COPY.retry, exact: true }),
      ).toHaveCount(1)

      // A page of honest zeros is exactly what a failure is mistaken for, so
      // the figures must not be on screen while the request has failed.
      await expect(page.getByTestId('analytics-tiles')).toHaveCount(0)
      await expect(page.getByTestId('analytics-spend-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-agents-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-merchants-section')).toHaveCount(0)
      await expect(page.getByTestId('analytics-balance-section')).toHaveCount(0)
      await expect(page.getByTestId('area-chart')).toHaveCount(0)
      await expect(page.getByTestId('analytics-sparse-line')).toHaveCount(0)
      await expect(page.getByText(COPY.emptyTitle)).toHaveCount(0)
      await expect(page.getByText('No agent activity yet')).toHaveCount(0)

      // The error scenario serves no overview at all — no basis, no floor — so
      // the ledger-floor clause has nothing to be printed from, and its absence
      // is part of the "a failure is not a report" contract the tile absences
      // above pin.
      await expect(page.getByText(COPY.refusalsRecordedFrom)).toHaveCount(0)

      // The header survives its endpoint: the facet and the control are still
      // offered, because what failed was the reading, not the page. ONE
      // exact-text element carries the window words — the trigger's value
      // span (#4333).
      await expect(page.getByText('Last 30 days', { exact: true })).toHaveCount(1)
      await expect(page.getByRole('button', { name: COPY.agentFacetTrigger })).toHaveCount(1)
      await expect(page.getByRole('button', { name: COPY.periodTrigger })).toHaveCount(1)
      await expect(page.getByRole('radiogroup', { name: COPY.rangeControlLegacyName })).toHaveCount(0)
    },
  },
]

/**
 * Override the one route the scenario is about, after `mockHavenApi`, so
 * Playwright's LIFO route matching reaches this handler first; every other
 * request defers to the shared fixture with `route.fallback()`, the same
 * idiom `settings-accounting.visual.spec.ts` and `focus-visible.visual.spec.ts`
 * use. The shared fixture's own `/agents` and `/auth/*` handlers stay in
 * force, which is what keeps the shell (sidebar, user card) rendering
 * its committed content instead of erroring into a half-painted capture.
 *
 * The route glob is the fixture's api-prefix pattern (`**` + the api path +
 * `**`), and the match is on the path WITH THE /api PREFIX REMOVED, byte for
 * byte the shape every overlay in `fixtures/haven-api.ts` keeps
 * (`serveAccountingFeedStatus`, `serveAgentDetailResponses`). Two
 * independently fatal traps decide it, and each half of the idiom answers one:
 *   - `useAnalyticsOverview` builds the overview path with a range/currency
 *     query and `api.ts` prepends its api base, so the request that actually
 *     leaves the browser carries the api prefix. A glob anchored on the bare
 *     overview path matches NOTHING, all three scenarios fall through to the
 *     shared fixture, and the populated and empty captures silently photograph
 *     the error page (#3038 structure run, caught before a baseline existed).
 *   - Matching on the raw pathname instead of the stripped one is the second
 *     half of the same bug: the prefix is what distinguishes an app-API read
 *     from a same-named Next route or a static asset, so the house strips it
 *     before comparing and keeps the `GET` test.
 */
async function serveOverview(page: Page, body: OverviewBody | null, filtered = false) {
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api/, '')
    // #4333: the Agent facet reads the agents LIST (`useAgents`), and the
    // shared fixture names ONE agent — one option and `FacetMenu` hides
    // itself. Name the overview's own two here (names only are read: id,
    // name, status) so the header renders the facet the page ships with.
    if (request.method() === 'GET' && path === '/agents') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          agents: [
            { id: 'agent-research', name: filtered ? LONG_AGENT_NAME : 'Research agent', status: 'active' },
            { id: 'agent-retired', name: 'Data-feed agent', status: 'paused' },
          ],
        }),
      })
      return
    }
    if (request.method() !== 'GET' || path !== OVERVIEW_PATH) {
      await route.fallback()
      return
    }
    if (body === null) {
      await route.fulfill({
        status: OVERVIEW_FAILURE.status,
        contentType: 'application/json',
        body: JSON.stringify(OVERVIEW_FAILURE.body),
      })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
}

/**
 * The capture would bake a mid-load frame into the baseline and then match it
 * forever. Read from the page's own container, the way `product-routes` reads
 * it, so a skeleton outside the region cannot be mistaken for one inside it.
 */
async function expectNoSkeletons(page: Page, label: string) {
  await expect(
    page.locator('.animate-pulse'),
    `${label}: still rendering skeleton placeholders — the capture would bake in ` +
      `a mid-load frame and then match it forever`,
  ).toHaveCount(0)
  await expect(page.getByTestId('analytics-skeleton')).toHaveCount(0)
}

test.describe('analytics visual regression', () => {
  test.skip(!VISUAL_SPECS_ENABLED, VISUAL_SKIP_REASON)

  /**
   * Which palette this capture set renders in (#2929). Keyed on the PROJECT,
   * the same contract `design-system.visual.spec.ts` keeps: the project is
   * where `colorScheme` and the storage seed are decided, and a second copy of
   * the capture body per scheme is the #1863 failure shape.
   */
  const schemeOf = (testInfo: { project: { name: string } }): 'light' | 'dark' =>
    testInfo.project.name === 'chromium-desktop-dark' ? 'dark' : 'light'

  test.beforeEach(async ({ page }, testInfo) => {
    await mockHavenApi(page)
    await seedAuthenticatedSession(page)
    // The DETERMINISTIC half of the dark seed: the app's no-flash bootstrap
    // reads this key before the first paint and stamps `data-theme`, pinning
    // the token block regardless of the OS. The project's `colorScheme: 'dark'`
    // is the second half, so the media-query path and every OS-sensitive native
    // paint agree with the seed instead of fighting it. One payload object, no
    // destructuring of the outer scope — the function is serialised into the page.
    const scheme = schemeOf(testInfo)
    if (scheme === 'dark') {
      await page.addInitScript(
        (themeKey: string) => {
          window.localStorage.setItem(themeKey, 'dark')
        },
        THEME_STORAGE_KEY,
      )
    }
  })

  for (const scenario of SCENARIOS) {
    for (const vp of VIEWPORTS) {
      test(`${scenario.name} renders pixel-stable (${vp.name})`, async ({ page }, testInfo) => {
        const scheme = schemeOf(testInfo)
        // The suffix rides the BASELINE NAME, not the project path: the
        // snapshot template has no `{projectName}` segment, so the two schemes
        // must not be able to resolve to the same PNG (#2929).
        const schemeSuffix = scheme === 'dark' ? '-dark' : ''
        const label = `${scenario.name} · ${vp.name} · ${scheme}`

        // BEFORE `goto`: the page reads `Date.now()` during its first render.
        await page.clock.setFixedTime(scenario.now ?? FROZEN_NOW)
        await serveOverview(page, scenario.body, scenario.query?.includes('agentId=') ?? false)
        // #4901: the revenue side's switch exists only while merchant services
        // are on, and its one read is the Sales summary — served here, after
        // the overview override, so the merchant routes answer first.
        if (scenario.sales) await serveSales(page, scenario.salesScenario ?? 'overview')
        if (scenario.sek) await serveSekUser(page)

        await page.setViewportSize({ width: vp.width, height: vp.height })
        await page.goto(`/analytics${scenario.query ?? ''}`)

        // The route, not a redirect. `ProtectedRoute` renders `null` while auth
        // resolves and can send an unseeded session to /onboarding; a capture of
        // that page would be a baseline of the app shell with nothing in it.
        await expect(page.getByTestId('analytics-page')).toHaveCount(1)
        await expect(
          page.getByRole('heading', { name: COPY.heading, exact: true }),
        ).toBeVisible({ timeout: ANCHOR_TIMEOUT_MS })
        await dismissMobileSidebar(page)

        if (scenario.name === 'populated') {
          // The rendered-text floor: a page that produced almost no text has not
          // rendered (cold compile, failed hydration, an error boundary), and
          // the copy assertions below would only catch that by accident.
          const main = page.locator('#main-content')
          await expect(main).toHaveCount(1)
          await expect
            .poll(async () => (await main.innerText()).length, {
              message:
                '/analytics populated: rendered less text than the measured floor — ' +
                'the page never finished rendering (cold compile, failed hydration, ' +
                'or an error boundary), NOT a fixture problem',
            })
            .toBeGreaterThanOrEqual(POPULATED_MIN_TEXT_CHARS)
        }

        await scenario.assert(page, vp)

        // Determinism: fonts loaded, nothing in flight, no animation mid-frame.
        await page.evaluate(() => document.fonts.ready)
        await page.waitForLoadState('networkidle')
        await expectNoSkeletons(page, label)

        // The app shell clips at h-screen/overflow-hidden, so a `fullPage`
        // capture paints one viewport and a very long white tail (#1738).
        // Un-clip, then PROVE the capture is not blank before letting it stand
        // as a baseline: a pixel gate whose baseline is empty compares white to
        // white forever.
        await unclipScrollShell(page)
        const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio)
        await assertCaptureNotBlank(await page.screenshot({ fullPage: true }), {
          label,
          viewportDevicePx: vp.height * devicePixelRatio,
        })

        await expect(page).toHaveScreenshot(`analytics-${scenario.name}-${vp.name}${schemeSuffix}.png`, {
          fullPage: true,
          animations: 'disabled',
          caret: 'hide',
          maxDiffPixels: FULL_PAGE_MAX_DIFF_PIXELS,
          threshold: PIXEL_THRESHOLD,
        })
      })
    }
  }
})
