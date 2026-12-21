---
owner: "@d-hinders"
status: current
covers:
  - packages/frontend/scripts/screenshot.mjs
  - packages/frontend/src/__tests__/screenshot-fixture.test.ts
  - packages/frontend/src/app/(authenticated)/analytics/AnalyticsClient.tsx
  - packages/frontend/src/components/analytics/RevenueSection.tsx
  - packages/frontend/src/lib/analytics-view.ts
  - packages/frontend/src/lib/analytics-revenue.ts
  - packages/frontend/src/components/analytics/EmptyStates.tsx
  - packages/frontend/src/hooks/useAnalyticsOverview.ts
  - packages/frontend/src/components/analytics/MerchantsTable.tsx
  - packages/frontend/src/components/analytics/SpendSection.tsx
  - packages/frontend/src/components/ui/StackedBarChart.tsx
  - packages/frontend/src/components/ui/AreaChart.tsx
  - packages/frontend/src/components/charts/chart-scale.ts
  - packages/frontend/src/components/ui/StatTile.tsx
  - packages/ui/src/StatTile.tsx
  - packages/frontend/src/components/analytics/AgentsTable.tsx
  - packages/frontend/src/lib/analytics-format.ts
  - packages/frontend/src/lib/analytics-series.ts
  - packages/frontend/src/lib/analytics-range.ts
  - packages/frontend/src/components/ui/FacetMenu.tsx
  - packages/frontend/src/components/ui/PeriodPicker.tsx
  - packages/frontend/src/components/analytics/BalanceSection.tsx
  - packages/backend/src/routes/analytics-overview.ts
  - packages/backend/src/infra/repositories/analytics.ts
  - packages/backend/src/modules/mpp/budget-precheck.ts
  - packages/backend/src/routes/machine-payments.ts
last-verified: "2026-11-26"
---

# Analytics

The Analytics screen is the single place that answers "what did my agents
spend, where did it go, and what did it cost me" over a chosen range. It is a
read-only mirror of what other screens control: nothing here moves money or
changes what an agent may do — those live on the agent screens and in agent
rules. This doc says what each figure means, where it comes from, and what the
page deliberately does not do, so a reader can tell an honest zero from a
missing number.

The page renders from one endpoint per side. The **Spending** side reads
`GET /analytics/overview` (`range=7d|30d|90d`, `currency=usd|eur|sek`,
`tz=<IANA zone>`, and `agentId` when the Agent facet is set), so every tile on
that side describes the same range, the same currency and the same set of
payments — one loading state, one payment basis (`basis.payments_counted`, the
figure the Payments tile shows). The **Revenue** side (#4901) reads the Sales
reads from #4897 (`GET /merchant-sales/summary`) over the same period, and has
its own one request and one loading state. The endpoint
(#2946), the page shell (#2947), the chart primitives (#2948) and their wiring
(#2949, #3051) have all shipped; this doc describes what renders.

## Spending / Revenue (#4901)

For a user with merchant services on, the page carries a **Spending / Revenue**
switch — the design system's `Tabs`, used as a page data-source switch
(`design-system.md` § Tabs) — between what the agents spent and what the
merchant account received. It sits under the header, and its selection is held
in `?view=` beside `?period=`, so it survives a reload and a period change; a
shared `/analytics?view=revenue&period=7d` link opens on the revenue side for
the window it names. The side is not persisted to the device: the period is a
device preference (`haven.analytics.range`), the side is linkable state, like
the Agent facet.

With merchant services off — or while the setting is still loading, or after
its read failed — the switch is absent and the page renders exactly as it
shipped. A `?view=revenue` in the address loses to the setting: there is no
revenue side to show.

Each side keeps the page's one-request rule: the side that is not on screen
issues nothing. Switching back re-reads the side that comes back rather than
painting a response that may be minutes old.

**Why the revenue side reads the Sales endpoint rather than a second aggregate
on `/analytics/overview`.** Three reasons, and the first is an acceptance
criterion: the revenue total for a period equals the Sales page's total for the
same period *by construction*, because both surfaces read the same endpoint
over the same day range (`salesDayRange`, the Sales page's own period helper);
the revenue definition from #4897 (no zero-value transfers, no transfers from
the owner's own accounts or own agents' delegate addresses) is the read's own
rule, not a rule this page re-applies; and it adds no SQL under
`infra/repositories/`, so the slice stays off the money path.

The period control is shared, and the two sides read it in their own terms: the
spend side takes a rolling window ending now, the revenue side the last N UTC
calendar days including today — the Sales page's own mapping, which is what
makes the two totals comparable.

**The revenue figures.** *Revenue* is the period's total in the display
currency: sales plus payments that carry no sale record, wherever the money was
received (a sale received in Stripe counts, #4981). *Sales* is every revenue
payment, sales plus payments with no product, as the Sales page counts them,
captioned with the payers behind them. *Average sale* is the total over every
payment counted ("per payment"), the read's own `average_sale_raw`. *Not
counted* is what moved between the owner's own accounts and agents — it is in no
total, and the tile says so rather than leaving the reader to wonder where the
money went; it renders at zero too, because "$0.00 / No transfers between your
accounts" is a fact about the period and a tile that came and went would move
the grid under the reader. A period whose only money moved between the owner's
accounts is not empty: it renders the tiles, with Revenue at zero and the Not
counted tile carrying the figure. Every figure here follows the one decimals
rule (epic #5192, #5193): two decimals by default, four when the amount needs
them — the Revenue tile, the Not counted tile, the chart's spoken total and the
By product rows, whose Revenue column is decided once for the whole column so
the decimal points line up. The average sale is the one exception: two decimals
unless it is under a cent. The full rule, converted currencies included, is in
[`design-system.md`](design-system.md). The spending view follows the same rule
in its booked form (#5194): its figures have no exact token amount behind them,
so a figure shows four decimals only when it is under half a cent (`$0.0031`,
`<$0.0001` below the floor) and two otherwise. The Spent column of the agents
table and of the merchants table decides once for the whole column, so one row
under half a cent puts four decimals in every cell, each its booked figure
(`$12.4983`); the tiles, the comparison caption, the phone cards, the chart's
tooltip, data table and spoken summary, and the Balance over time chart decide
per value. In USDC mode the Revenue tile carries "USDC" in its
unit slot and, from 1,000 USDC, the compact value size, so a five-digit total
stays on one line (#5105).

**Revenue over time** is the shared `StackedBarChart`, one slot per calendar day
of the period, stacked by product: the five products with the most revenue take
the five categorical stops, the rest fold into one "Other" series in neutral
ink, and payments with no sale record take the second neutral ink — so the stack
adds up to the Revenue tile instead of quietly leaving a class of money out. The
chart passes `hideRefusals`: a refused payment is not a sale, and a Refusals
column would read "Refusals 0" on every day. **By product** is the shared
breakdown card; the Sales page's Products table builds its Revenue and Sales
cells from the same `productLines` and the same summary (#5188), so the two
pages cannot disagree about what a product line says. The card can carry
a per-line action — the Sales Payers tab's *Add to contacts* is its only
consumer — and this side passes none, so the Analytics card renders no action
column (#5190). It can also carry a per-line link (#5189), and this side passes
none of those either: a row here is a figure, not a way into another page.

**A row on Sales opens its payments** (#5189). On the Sales page's Payers tab
and in its Products table the row's NAME is a link — the row itself is not, so
a row action is never nested inside one — and it opens the Overview filtered to
that one facet, keeping the page's period: a payer row goes to
`/sales?payer=<address, lowercased>` (the value the Overview's Payer facet
writes), a product row to `/sales?product=<productFacetValue(product_id)>`, and
"No product" to `/sales?recorded=no_product`, which selects exactly the
payments the summary counts as `without_product` (both read `kind =
'no_product'` from the same relation). The URL is built by one helper in
`lib/sales.ts` with `URLSearchParams`, the way this page's
`merchantsLinkTarget` builds its Transactions link: no `tab` (the Overview is
the default and is written without one), the period as the codec writes it (a
rolling preset stays a preset, the default 30 days is omitted, a custom range
carries `from` and `to`), and no search or other facet. "Other payers",
"Several payers", "Other" and a row with no sales in the period carry no link:
none of them has a filter value.

**A payer's total can be larger after the click.** The Payer filter also
matches a payment made by several payers at once in which that payer had a
part, while the By payer row leaves those under "Several payers". The Overview
then shows more than the row did. That is what the filter means, and it is
stated here rather than changed.

The revenue side hides the Agent facet: the Sales reads are the merchant
account's, not an agent's, so an agent filter there would name a control that
changes nothing. A **View in Sales** link takes its place, opening the Sales
page's Products tab (`/sales?tab=products`), where one table carries each
product's revenue beside its price, network and status; every sale is on that page's Overview tab and its payers on Payers.

The revenue side's states are its own: one skeleton in the settled layout's
shape while the read is in flight, the page's one error state with one retry if
it fails, and one empty state ("No sales in this period") when the period holds
nothing — never four tiles asserting zeros.

## Choosing the window

The header carries the one `PeriodPicker` the list controls ship (#4110,
#4116) — presets only, **Last 7 days / Last 30 days / Last 90 days** (the same
wording the `PeriodPicker` trigger shows, from `periodPresetLabels`), no All time and no
custom range, because the endpoint takes a rolling `range`, not dates. The
choice lives in two places, read once in that order on every mount:

- **The URL is the source when it carries `?period=`.** A shared link opens on
  the window it names, on any device.
- **Otherwise the device's stored choice applies** (`haven.analytics.range`),
  which is a returning reader's default. A value the endpoint would answer 400
  to is ignored on either surface — one bad string in a link or a store falls
  back to the default without an error, never a page of failure copy.

Picking a period writes both: the stored key for this device (as since #2947)
and the URL, with a `replaceState` — no history entry per change — so a reload
or a shared link reopens the window on screen. The values on the wire stay the
endpoint's `7d` / `30d` / `90d` (`analytics-range.test.ts` rejects a bare `7`).

## The Agent facet (#4333)

Beside the `PeriodPicker` sits an **Agent** facet — the list-controls
`FacetMenu`, single-select, "All agents" first — writing `?agentId=`, the same
key `/transactions` reads, so an agent page can link `/analytics?agentId=<id>`
and the filter lands already set. The facet is a URL state, not a device
preference: the range keeps `haven.analytics.range`, the agent does not. Its
options come from the agents LIST (`useAgents`), never the overview's filtered
response, so the facet cannot vanish the moment an agent is picked. A stale or
foreign id — the endpoint's 404 (#4332) — clears the filter with a one-line
notice ("That agent isn't available"), never the page error: a page that
showed the unfiltered report without saying so would look like the link
worked. With an agent set, every agent-scoped section narrows; the Payments
tile names the agent instead of counting agents, the Refused tile gains a
Review link to that agent's refused attempts, and the balance section says
"Balance isn't filtered by agent" (the series is per-user; see the epic). The
facet is hidden on the Revenue side (#4901): the Sales reads are the merchant
account's, not an agent's, so an agent filter there would name a control that
changes nothing.

## What each figure means

**Spent.** The total booked value of confirmed agent payments in the range, in
the display currency, net of funds swept back from an agent's delegate
address in the same window (a funding leg the merchant refused and the
sweep returned is not spend, #3755). Under the figure sits the previous window's spent, as an
AMOUNT: "vs $280.10 the 30 days before" — an absolute comparison the endpoint
already reported (`totals.spent_previous`), not a percentage pill
(`percentChange` is gone with the delta chips; a ratio of two booked totals is
a derivation the response did not make).

**Payments.** The count of confirmed payments in the range, captioned "by N of
M agents" — the agents the window's payments came from, out of the agents the
response lists — or the agent's own name when the facet narrows the page.

**Refused.** How many payment attempts agents tried to make that were refused
in the range, with the attempts those refusals represent under the count
(`N attempts` on the tile, always shown). When the page is filtered to one agent,
the tile adds a **Review** link to that agent's refused attempts
(`/agents/<id>?tab=activity&status=refused`, #4323); with all agents shown the
link is absent, because there is no page-level refused list to review. The
page never says "saved": a refusal is a payment that did not happen. The two
recording caveats — the day the refusal ledger starts recording, and the
price-cap refusals the ledger never sees — moved into an ⓘ hint on the tile's
label (#4333): a tooltip elaborating on the count the reader is already
looking at, not a footnote line making the tile twice its neighbours' height.

**Agents near their budget.** "N/M" — of the agents WITH budgets, how many
are above 75% of a period budget (the band count the endpoint reports); with
no budget in the window the tile reads "—" and says so. The
old "Budget used 0/5" headline is retired: a band count without its
denominator's context read as a budget figure. Per-agent detail lives in the
agents table.

**Agents table.** It lists every agent that is not revoked, even one with no
activity in the range, since its budget column still informs. A revoked agent
is listed only when it had a confirmed payment or a refusal in the range, or
still holds an active budget (revoking flips only the agent's status, so that
budget can still be spent and the Agents-near-their-budget tile counts it)
(#3540). Its columns (#4333): the agent's Monogram and name (a revoked agent
gets the shared "Revoked" badge, not a truncated row), **Spent** with "N% of
spend" under it (the former Share column merged into the figure it was a share
of; a share that is not zero never reads 0% and one that is not the whole never
reads 100%, so the caption reads "<1% of spend" or ">99% of spend" there, and
it stays on one line in every row, #5233), Payments, **Refused** as a link to that agent's refused attempts
("1 · 2 attempts" when the attempts differ, on one line, the same string the
phone row prints — #4426), **Budget** through the shared caption helper's
compact `style: 'row'` caption, the one the dashboard agent row uses, with no
figure line above the meter, so the figures are stated once (#4426); its
symbol-decimals fallback (#4333) fixes the "0.00 of 0.00" caption a
symbol-only row used to read —
**Top merchant** by name with a merchant monogram (an unresolved one reads
"Unknown recipient", the full address in its tooltip — no cell renders a
`0x…` address AS a label), and **Last paid**. The whole row links to the
agent. Below `lg` each agent renders as a phone row instead, with spend,
refusals and the budget on its face and the other columns in a disclosure. Its
budget line is one line per budget, and each line is the desktop cell's caption
text from the same projection (#4432): the figures and the period for a
readable read, "Usage this period couldn't be read" for a failed or stale one,
"Starts …" for a budget that has not started, "No budget" for an agent with none. It is text
only, with no meter and no percentage.

**Fees paid to Haven.** What Haven has charged, in the display currency. The
tile EXISTS only while the fee flag is on — a fifth tile beside the four. While fee
charging is switched off the tile is absent rather than rendering "No fees
yet": its one job (saying the product charges nothing) is done by the absence,
and a $0.00 would report "nothing charged this period", a different fact. The
gas-sponsored count rides the tile when there is one to carry it.

**Spend over time.** One slot for EVERY local calendar date the window
touches — empty days included (#4334), so the axis reads as time rather than
as a scatter of the days that happened to carry a figure; a 7-day window
draws 8 or 7 slots (N+1 unless the window ends exactly at local midnight),
a 30-day one 31 or 30, a 90-day one 91 or 90 — stacked by agent, in the
display currency; a small grey mark UNDER a day's slot means the guardrails
refused at least one payment that day, and a day with refusals and no spend
still shows it (the tooltip and the data table say how many; the legend
names the mark "Refused" beside the agent rows whenever a day in the range
has one). The bars are the same
booked values the Spent tile sums, bucketed server-side in the page's time
zone; the y-ticks take their fraction digits from the tick step (#4334) —
four decimals when the step is under a cent, so a sub-cent peak reads
"$0.0010 … $0.0040" instead of "$0, $0", none for whole-unit steps. X labels
sit at fixed intervals (weekly on 30 days), on one line, and never overlap;
the last day's label is pinned to its bar's right edge so it stays inside the
plot, and the label before it drops when it would crowd it — a 31-day window
labels days 1, 15 and 31 rather than printing "8 Jul" against "10 Jul"
(#4426); on 90 days the
bars are thin, and that is accepted — the chart never scrolls horizontally.
Agents are ordered by spend, then id, and an agent's fill is its own
avatar tint — the colour of its monogram in the agents table below the
chart — so it holds across ranges and ranks (#4331). The window starts and ends at the
moment the page loads, not at midnight, so a bar on the window's first or
last local day covers part of a day: it is striped and named as partial (the
note under the chart says which end, and only claims stripes that are
drawn — a partial day with no spend is an empty slot, named partial in the
tooltip and the table), never dropped or stretched. On a wide
screen a day's detail opens as a two-line callout — the day, its refusal
count and its total, then each agent's share as a chip — anchored over that
bar, kept inside
the plot at either edge; when the bar is tall enough to
reach under the callout, the callout drops below the bar's top instead — its
bottom just above the axis when the bar can hold it, otherwise just above
the legend, over the date labels beneath it; between the two, the slot that
hides the fewest neighbouring bars' tops or refusal marks wins — so the bar's
top, its height against its neighbours and the marks under the slots stay
visible while it is
open. The callout takes no pointer, so hovering the next bar through it
moves the detail on; a tap pins a day, and a second tap on it, or Escape,
releases it — on touch too, where no pointer ever leaves. A bar too short
for either drop (it would cover the whole bar to save a sliver) keeps the
resting callout and loses its top instead. On a narrow screen the detail
is a panel below the plot.
A period with NO activity renders the section's empty state, and the
balance chart's floor (`MIN_CHARTABLE_DAYS`) still applies to it alone —
since #4333 the sections render whenever the window has any activity, each
keeping its own guard, and
the tiles and tables stay (a line through one point agrees with every trend,
but a total over one day is still the total over that day).

**Top merchants.** The recipients your agents paid most, ranked by spent.
A merchant's label is resolved by the API in Haven's one naming order (#4882,
[`recipient-names.md`](recipient-names.md)): one of your own accounts at that
address (the oldest account wins a shared address), else your contact's name,
else the Haven catalog's merchant for that receiving address (only when every
network it appears on names the same curated merchant), else the seller name
on the merchant's receipt (its `saljare.name`, since #4881; a receipt's flat
`merchant_name` when that yields no usable name; never a name borrowed from a
catalog merchant), else the host of the x402 resource its most recent payment
in the range called, else
nothing — the row
shows "Unknown recipient" where the transaction history says "New
recipient", with the naming step as a KIND line under the name: "Your
account" (own account), "Paid API" (x402 host or catalog merchant, #4883), or the short address for an
unknown recipient (#4333). The Address COLUMN is gone — the address is
metadata, carried in the unknown recipient's tooltip and the mobile row's
disclosure, never as a label. Each row also carries `filter_address`, the
address the transaction history's search matches: the "View in Transactions"
link targets `/transactions?search=<filter_address>&direction=out&period=<
current>` — plus `&agentId=<id>` when the Agent facet is set (#4333) — so the
history opens already narrowed to that recipient. Each row also shows
payments, paying agents as the shared avatar stack (overlapping monograms in
each agent's stored tint, up to three, then a "+N" mark; the phone disclosure
keeps the text roster — up to three names, then "and N more"), and **Last paid**
in the same relative voice the agents table uses.

**Balance over time.** The total value of the tokens in all your accounts,
as Haven's daily snapshots recorded it at each day's end, in the display
currency — the subtitle says "all your accounts", and when the Agent facet is
set it adds "Balance isn't filtered by agent": the series is per-user and is
deliberately not narrowed (#4333). This is a record of what was held, not a
live portfolio valuation. The endpoint's delta annotation reads "**Net
change**" with a SIGNED amount ("Net change +298,43 kr") — a fall is not a
spend; the balance moves for reasons the spend chart does not draw (#4333).
Its tone follows the direction (#4480, owner decision 2026-10-27): a rise is
the quiet success green, a fall or an unchanged range stays neutral ink, and a
fall is never red. The sign carries the direction, so the colour is never the
only cue.
Under the SEK display currency, days snapshotted before the SEK column
existed (migration 090) are omitted from the series rather than drawn as
zero — the page distinguishes a day with no SEK figure from a day that was
actually worth nothing. The chart does not start at zero: its floor is
padded just under the range's lowest day (6 % of the range, never a share
of the balance itself) and its ticks are computed over that range
(`chartScaleRange`), so a 300 kr movement on a 12 000 kr balance spans most
of the plot's height and the gridline labels bracket the data — 12 300 /
12 400 / 12 500 / 12 600 for a 12 342–12 641 series — rather than sitting
below the floor (#3204: the ticks came from the zero-based bar-chart scale,
so no gridline reached the plot, the labels were positioned under the card,
and the line read as flat). Tick labels are compact (no öre/cents) and the
phone treatment widens the label gutter to 128 of the drawing's 640 units
(≈56 px of label room at 390 — the gutter less its 6-unit inset, on the
300 px drawing — measured against `12 600 kr` at 53 px; the spend chart's
78 gave ≈34 px and the label's end spilled into the plot), so the widest
supported tick sits clear of the line. A tick the gutter cannot hold (a
320 px phone) is anchored by its right edge, so any overflow grows left
into the card padding, never into the plot. The narrower plot also moved
the first two date labels to a word-space apart at 390 ("11 Jun 18 Jun" read
as one run): the balance chart anchors its start label at its left edge,
so the shared label rule gives that chart's first pair two label-widths —
a 30-day range at 390 labels days 1, 15, 22 and 30, a 90-day range days
1, 37, 55 and 90. The spend chart centres its start label on its bar and
keeps its weekly labels; the product's 7/30/90-day ranges are unchanged on
desktop. Both charts pin their last label at its right edge, and the same
rule gives that end pair one and a half label-widths (#4426), which leaves
the 7/30/90-day lists as they were and thins a 31-day window's day 29. A flat series pads by ±2 so every
integer tick stays distinct (±1 stepped by 0,5 and printed one label twice
without the öre). The annotation and
the tooltip print the amount once, in the display currency's own format
("Net change +298,43 kr", signed, #4333), never with the currency code appended again.

## Which payments count, and why

A payment is counted exactly when its status is `confirmed`. The reason is
mechanical, not editorial: the fiat value on a payment row is booked once, by
the step that confirms the payment. Rows in earlier statuses
(`pending_signature`, `submitted`, `failed`, `expired`) carry no booked value,
so summing them would either report money that has not moved or force a
conversion the product has deliberately not performed.

`submitted` rows are not counted. An erc7710 payment whose hash was never
reported back stays `submitted` — settlement recording is fail-closed. The
endpoint still reports how many there are (`basis.unsettled_submitted`), and
a window that holds only such payments is not drawn as the no-activity empty
state. The page no longer prints a sentence naming them: #4333 dropped the
"N payments awaiting settlement evidence are not counted" footnote with the
tile rework, and its PR noted the owner may want it back.

## Where the numbers come from

- **Currency basis.** Figures are shown in the currency preference from
  Settings. Values are booked at confirmation and never re-converted at
  display time: the EUR, USD and SEK pages are three sums over three booked
  columns, not one sum and an exchange rate. A payment's booked value does
  not move after confirmation. Under the SEK display currency, a payment
  whose book-time SEK value could not be captured or backfilled is counted
  in the payment basis but contributes nothing to the SEK sums — the page's
  basis line can therefore exceed what the SEK figures sum to, and that is
  the honest reading, not a defect.
- **Day buckets.** Days are bucketed server-side in the time zone the page
  sends (the browser's zone, validated as a real IANA zone; `UTC` on any
  failure to send one), so a payment at 00:30 Stockholm time lands in the
  30th's bucket for a Stockholm user, not in the 29th's. The response echoes
  the zone it used, and the page renders dates in the user's zone.
- **Previous-period figures.** Computed server-side over the previous period
  of the same length, on exactly the same definitions — the Spent tile's
  comparison is never taken against a differently-scoped number.
- **Refusals.** Recorded in the `payment_refusals` ledger, which exists from
  migration 086 (14 September 2026). A range reaching before that date simply
  has no refusal rows for the days before it. The API reports the ledger's
  floor — the earliest day with refusal rows (`basis.refusals_recorded_from`,
  #3013) — and the Refused tile's ⓘ hint names that date, so an early window
  reads as a coverage caveat, not a clean zero.
  Refusals are recorded with attempts. One kind of refusal never reaches the
  ledger, and the page says so rather than letting the count imply it: a
  price cap. Your agent's own runtime may apply one before asking Haven (no
  request, so no row), and the hosted prepare step applies the agent's stated
  cap against the live quote too — that refusal is by policy not written
  either. A budget refusal the hosted MCP raises while preparing a purchase
  IS recorded and counted (the hosted prepare step writes its own refusal
  row for the budget branch, not for the cap branch). A payment a rate limit
  holds back is throttling, not a refusal, and it is not counted as one.
- **Sponsored gas.** Haven relays agent payments, and the relay's network fee
  is paid by Haven. The page shows this as a count — "Haven sponsored N
  operations' gas" — of relayed operations on value-bearing chains, as the
  footnote of the Fees tile, so it is not shown while fee charging is off. It is
  deliberately a count, not a fiat figure: gas is not booked per payment in
  the display currency, and an invented conversion would disagree with every
  other number on the page.

## What the page deliberately does not do

- It does not move money, approve anything, or change agent authority. It is
  a reading surface; its only actions are navigation.
- It does not re-value. Every figure is a booked value or a snapshot value;
  the page never applies a live exchange rate or a token price.
- It does not count unsettled payments — see the status rule above.
- It does not attribute gas to individual agents. Sponsored gas is counted
  for the whole account, because the relay ledger attributes some operations
  to the account itself (deploys, user-level operations) rather than to any
  agent, and a per-agent split would silently drop those rows.
- It is not an accounting record. The accounting feed and your accountant own
  the books; Analytics is a spending overview, and its numbers are not
  bookings.
- It does not show the refusal the ledger never sees — a price cap your
  agent's own runtime applies. Its count is only ever refusals the ledger
  recorded, which since the hosted prepare step gained its writer includes the
  budget refusals raised there — not the cap refusals raised at the same step.

## In the demo

After a purchase lands, the Analytics screen is the "so what did that cost?"
beat: open it, show the payment in Spent and the merchant in Top merchants,
and narrate that the same screen shows refusals and budget use without any
action taken. The demo choreography lives in
[mobile-demo.md](./mobile-demo.md); the screen needs the route (#2947) and
the endpoint (#2946) before it can appear in a demo run.

## Capturing and testing this screen

Four screenshot-harness scenarios are registered for this screen in
`packages/frontend/scripts/screenshot.mjs`:

- `analytics-populated` — the endpoint answers a populated overview whose
  merchants include a contact-labelled row, a receipt-named row and an
  unresolved row (`kind: 'unknown'`, shown as "Unknown recipient"), so the
  capture shows names and the unknown case side by side.
- `analytics-empty` — the endpoint answers the all-zero overview (no
  payments, agents, merchants or balance rows in range) while the agents list
  still names the harness's agents, so the capture is the no-activity empty
  state ("No agent activity in this range") — not an error. The new-user
  state ("No agent activity yet") needs an empty agents list, which no
  scenario serves; `AnalyticsClient.test.tsx` covers it.
- `analytics-error` — the endpoint answers `503` via the harness's
  `ScenarioHttpError`, so the capture shows the page's failure path.
- `analytics-revenue` (#4901) — merchant services on, `?view=revenue`, and the
  Sales summary served (`FIXTURE_SALES_SUMMARY`): the Revenue side's tiles, its
  by-product chart and its by-product breakdown, with the Agent facet hidden
  and the link to Sales in its place.

The fixture keys they serve are pinned by
`packages/frontend/src/__tests__/screenshot-fixture.test.ts`, which fails if
the harness and the test fixture drift apart — including the wire types: the
fixture's fiat fields are the numeric strings slice B's endpoint books, and a
revert to JS numbers goes red. The `/analytics` route (#2947) and the
merchants and balance sections (#2949) have both landed, so all three
scenarios capture against the real page:
`npm run screenshot -- --scenario=analytics-populated,analytics-empty,analytics-error`
produces the desktop and 390px captures, both themes.

Historical verification records for this document are kept in the [archive](../archive/re-verification-notes-2026-11.md).
