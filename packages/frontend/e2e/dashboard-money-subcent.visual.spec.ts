/**
 * The dashboard money card's agent rows with one agent under half a cent
 * (#5194): the rows are one column, so both print four decimals, each value
 * as booked (`$12.4983` above `$0.0031`), while the 30-day headline above
 * them is a standalone figure and stays at two (`$12.50`).
 *
 * A route override, not the shared default fixture: changing
 * `dashboardOverview`'s spend figures would move every dashboard baseline
 * that photographs the card (`dashboard-*`, `currency-sek-dashboard-*`,
 * `balance-freshness-dashboard-desktop`, `first-run-set-up-*`). Here the
 * override moves only the 30-day net figures, and the capture is clipped to
 * the Spending half of the card, so nothing else on the page can drift this
 * baseline.
 *
 * The clock is frozen and the zone and locale are pinned, as in the other
 * dashboard visual specs: the page reads `Date.now()` during its first render.
 *
 * BASELINES ARE LINUX-RENDERED: compared only under `VISUAL_REGRESSION=1`.
 * `VISUAL_STRUCTURE_ONLY=1` runs every assertion here without the pixels.
 * Regenerate through the *Update visual baselines* dispatch, naming the
 * baselines in `expected` (docs/contributing/ship-playbooks/frontend.md §4).
 */
import { expect, test, type Page } from '@playwright/test'
import { VISUAL_SKIP_REASON, VISUAL_SPECS_ENABLED } from './support/visual-mode'
import { dashboardOverview, mockHavenApi, seedAuthenticatedSession } from './fixtures/haven-api'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs; the SINGLE source of evidence viewports.
import { VIEWPORTS as SHARED_VIEWPORTS } from '../scripts/evidence-viewports.mjs'

const VIEWPORTS = SHARED_VIEWPORTS as ReadonlyArray<{ name: 'desktop' | 'mobile'; width: number; height: number }>

const SNAPSHOT_OPTIONS = {
  animations: 'disabled',
  caret: 'hide',
  maxDiffPixels: 50,
  threshold: 0.02,
} as const

/** The same frozen clock the other dashboard visual specs use. */
const FROZEN_NOW = new Date('2026-09-01T12:00:00.000Z')

/**
 * The 30-day net spend per listed agent, in order: one ordinary figure with
 * booked third and fourth decimals, one under half a cent, the rest nothing.
 * They add up to the headline, so no "Agents since removed" row renders.
 */
const AGENT_NET_USD = [12.4983, 0.0031]
const TOTAL_NET_USD = 12.5014

const SUB_CENT_OVERVIEW = {
  ...dashboardOverview,
  spend: {
    ...dashboardOverview.spend,
    d30: {
      ...dashboardOverview.spend.d30,
      net: { ...dashboardOverview.spend.d30.net, usd: TOTAL_NET_USD },
    },
  },
  agents: dashboardOverview.agents.map((agent, index) => ({
    ...agent,
    stats: {
      ...agent.stats,
      d30: {
        ...agent.stats.d30,
        net: { ...agent.stats.d30.net, usd: AGENT_NET_USD[index] ?? 0 },
      },
    },
  })),
}

async function serveSubCentSpend(page: Page) {
  await page.route('**/api/dashboard/overview*', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(SUB_CENT_OVERVIEW),
    })
  })
}

test.describe('the dashboard money card prints its agent rows as one column (#5194)', () => {
  test.skip(!VISUAL_SPECS_ENABLED, VISUAL_SKIP_REASON)
  test.use({ timezoneId: 'UTC', locale: 'en-US' })

  for (const viewport of VIEWPORTS) {
    test(`${viewport.name}: one agent under half a cent, both rows at four decimals`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      // BEFORE `goto`: the page reads `Date.now()` during its first render.
      await page.clock.setFixedTime(FROZEN_NOW)
      await mockHavenApi(page)
      await serveSubCentSpend(page)
      await seedAuthenticatedSession(page)

      await page.goto('/dashboard')
      const spending = page.getByRole('region', { name: 'Spending' })
      await expect(spending.getByText('Agent spending, last 30 days')).toBeVisible({ timeout: 60_000 })

      // The two rows, in spend order, each at four decimals as booked.
      const rows = spending.locator('dl > div')
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(0).locator('dd')).toHaveText('$12.4983')
      await expect(rows.nth(1).locator('dd')).toHaveText('$0.0031')
      await expect(rows.nth(0).locator('dt')).toHaveText(dashboardOverview.agents[0].name)
      await expect(rows.nth(1).locator('dt')).toHaveText(dashboardOverview.agents[1].name)
      // The headline is standalone: two decimals, and the rows add up to it.
      await expect(spending.getByText('$12.50', { exact: true })).toHaveCount(1)
      await expect(spending.getByText('Agents since removed')).toHaveCount(0)
      // No figure in the half reads as a zero.
      await expect(spending.getByText('$0.00', { exact: true })).toHaveCount(0)

      await expect(spending.locator('.animate-pulse')).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready)
      await expect(spending).toHaveScreenshot(`dashboard-money-subcent-${viewport.name}.png`, SNAPSHOT_OPTIONS)
    })
  }
})
