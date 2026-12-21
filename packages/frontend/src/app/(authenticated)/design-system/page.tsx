'use client'

import { ArrowDown, ArrowLeftRight, ArrowUp, Bot, Check, ChevronDown, Circle, Clipboard, CreditCard, Download, EllipsisVertical, ExternalLink, Info, OctagonAlert, Plus, Sparkles, TriangleAlert, X } from 'lucide-react'
import { MobileTabBar } from '@/components/sidebar/MobileTabBar'
import { baseNavItems } from '@/components/sidebar/Sidebar'
import { Icon } from '@/components/ui/Icon'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { SettingsSection, SettingsRow } from '@/components/ui/SettingsSection'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { DetailList } from '@/components/ui/DetailList'
import Link from 'next/link'
import { Card } from '@/components/ui/Card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuIconTrigger,
} from '@/components/ui/DropdownMenu'
import { EmptyState } from '@/components/ui/EmptyState'
import { DialogResult } from '@/components/ui/DialogResult'
import { Milestone } from '@/components/ui/Milestone'
import { FilterPill } from '@/components/ui/FilterPill'
import { LinkChip } from '@/components/ui/LinkChip'
import { FacetMenu, type ListFacet } from '@/components/ui/FacetMenu'
import { ListNoMatch, ListShowMore, ListToolbar } from '@/components/ui/ListToolbar'
import { ListDisclosureRow } from '@/components/ui/ListDisclosureRow'
import { ListExportAction, ListExportNotice } from '@/components/ui/ListExportAction'
import { PeriodPicker } from '@/components/ui/PeriodPicker'
import { clearedListState, type ListState, type PeriodValue } from '@/components/ui/list-url-codec'
import { Monogram } from '@/components/ui/Monogram'
import { AgentAvatarStack, type StackedAgent } from '@/components/ui/AgentAvatarStack'
import { MerchantCard } from '@/components/marketplace/MerchantCard'
import { ComingSoonMerchants } from '@/components/marketplace/ComingSoonMerchants'
import { Input, MaxButton, PasteButton } from '@/components/ui/Input'
import { InlineAlert } from '@/components/ui/InlineAlert'
import { Modal } from '@/components/ui/Modal'
import { Checkbox } from '@/components/ui/Checkbox'
import { Select } from '@/components/ui/Select'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Tabs } from '@/components/ui/Tabs'
import { ThemeToggle } from '@/components/ui/ThemeToggle'
import { Textarea } from '@/components/ui/Textarea'
import { Table } from '@/components/ui/Table'
import { SidePanel } from '@/components/ui/SidePanel'
import TransactionDetailPanel from '@/components/transactions/TransactionDetailPanel'
import type { AggregatedTransaction } from '@/types/transactions'
import { StepProgress } from '@/components/ui/StepProgress'
import { ConnectSteps } from '@/components/connect-agent/ConnectSteps'
import { StepChecklist } from '@/components/ui/StepChecklist'
import { ConnectAgentRow } from '@/components/connect-agent/ConnectAgentRow'
import { DialogActions } from '@/components/ui/DialogActions'
import { SeriesSwatch, StackedBarChart } from '@/components/ui/StackedBarChart'
import { seriesColorForAgent } from '@/lib/avatar-tint'
import { agentFacetOptions } from '@/lib/agent-facet'
import type { StackedBarDay } from '@/components/ui/StackedBarChart'
import { AreaChart } from '@/components/ui/AreaChart'
import type { AreaPoint, SparklinePoint } from '@/components/ui/AreaChart'
import { AttentionList } from '@/components/haven/AttentionList'
import { NoticeRow } from '@/components/haven/NoticeRow'
import type { AttentionListItem } from '@/components/haven/AttentionList'
import { CodeBlock } from '@/components/ui/CodeBlock'
import { AccountingBadge } from '@/components/accounting/AccountingBadge'
import ConfirmDialog from '@/components/ConfirmDialog'
import QRCode from 'qrcode'
import ComingSoonModal from '@/components/ComingSoonModal'
import ReceiveDialog from '@/components/ReceiveDialog'
import type { SmartAccount } from '@/context/AuthContext'
import InfoModal, { type InfoPage } from '@/components/InfoModal'
import { PageHeader } from '@/components/ui/PageHeader'
import { BackLink } from '@haven_ai/ui/BackLink'
import { CopyButton } from '@/components/ui/CopyButton'
import { ShowOnceCredentialBlock } from '@/components/ui/ShowOnceCredentialBlock'
import { Row } from '@/components/ui/Row'
import { Skeleton } from '@/components/ui/Skeleton'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { Spinner } from '@haven_ai/ui/Spinner'
import { StatTile } from '@/components/ui/StatTile'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Tooltip } from '@/components/ui/Tooltip'
import { useToast } from '@/components/ui/Toast'
import { THEME_TOKENS, contrastTable } from '@/lib/theme-tokens'
import { AGENT_STATUS, SALES_STATUS, type AgentStatus } from '@/lib/payment-status'
import { formatAnalyticsTick } from '@/lib/analytics-format'
import { budgetCaption, type BudgetCaptionRow } from '@/lib/budget-caption'
import type { DashboardBudgetRemaining, DashboardOverview } from '@/lib/dashboard-attention'
import { fiatDecimals, formatClockTime, timeAgo, truncate } from '@/lib/format'
import type { DashboardAgentPreview } from '@/types/dashboard'
import { AgentCard, type AgentCardDashboard } from '@/components/agent-panel/AgentCard'
import type { Agent } from '@/hooks/useAgents'
import { Combobox, type ComboboxGroup } from '@/components/ui/Combobox'
import { RecipientField, type Recipient } from '@/components/RecipientField'
import type { Contact } from '@/hooks/useContacts'
import DashboardOnboardingGuide from '@/components/DashboardOnboardingGuide'
import NeedsYou from '@/app/(authenticated)/dashboard/NeedsYou'
import FirstAgentPaymentCard from '@/components/FirstAgentPaymentCard'

import { WalletPopover } from '@/components/WalletButton'
import {
  AgentBudget,
  AgentBudgetCard,
  AgentRow,
  Address,
  AgentRulesSummary,
  Amount,
  ApprovalRequiredBanner,
  CredentialHandoffCard,
  DirectionMark,
  RiskExplainer,
  TransactionActivityDayHeader,
  TransactionActivityRow,
  TransactionActivityRowSkeleton,
  transactionDayGroups,
  TransactionMovement,
  WalletIdentityBlock,
  LabelChip,
  LabelChipRow,
  LabelOptionRow,
  BalanceFreshnessIndicator,
  WhenBalanceDegraded,
  BudgetAmountRow,
  BudgetEndDateSelect,
  BudgetMeter,
} from '@/components/haven'

/**
 * One-line use notes for the dual-palette swatch table (#2927). Tokens not
 * listed here render an em dash — the table is the contract, the note is a
 * courtesy; the semantic rules live in the section prose and in
 * docs/product/design-system.md.
 */
const TOKEN_USE: Record<string, string> = {
  bg: 'App ground.',
  surface: 'Card fills; the first elevation step.',
  'surface-2': 'Second elevation step — raised fills, control tracks.',
  'surface-hover': 'Hover fill on list rows and menu items.',
  'surface-anchor': 'Anchor cards — the second focal point on a page.',
  'surface-code': 'Code blocks — deliberately NOT inverted in dark.',
  ink: 'Primary text.',
  'ink-2': 'Secondary text.',
  'ink-3': 'Quiet metadata text (AA on every surface).',
  'ink-on-brand': 'Text on brand fills.',
  border: 'Hairline borders.',
  'border-strong': 'Emphasised borders and control outlines.',
  'border-subtle': 'Inset hairline between same-day ledger rows (#4165); day groups keep border.',
  'border-anchor': 'Anchor-card brand-tinted hairline.',
  brand: 'Primary actions, links, brand identity.',
  'brand-strong': 'Brand hover / pressed fill.',
  'brand-soft': 'Brand-tinted fills (chips, selection).',
  success: 'Incoming payments, completed states.',
  'success-soft': 'Success fill.',
  debit: 'Outgoing payments — sibling to success, never a warning.',
  'debit-soft': 'Debit fill.',
  warning: 'Needs attention, soft caution.',
  'warning-soft': 'Warning fill.',
  danger: 'Errors, destructive confirmations.',
  'danger-soft': 'Danger fill.',
  'avatar-1': 'Monogram initials ink on tint 1 (terracotta).',
  'avatar-1-soft': 'Monogram initials ground 1 (terracotta).',
  'avatar-2': 'Monogram initials ink on tint 2 (teal).',
  'avatar-2-soft': 'Monogram initials ground 2 (teal).',
  'avatar-3': 'Monogram initials ink on tint 3 (violet).',
  'avatar-3-soft': 'Monogram initials ground 3 (violet).',
  'avatar-4': 'Monogram initials ink on tint 4 (moss).',
  'avatar-4-soft': 'Monogram initials ground 4 (moss).',
  'avatar-5': 'Monogram initials ink on tint 5 (rose).',
  'avatar-5-soft': 'Monogram initials ground 5 (rose).',
  'avatar-6': 'Monogram initials ink on tint 6 (steel).',
  'avatar-6-soft': 'Monogram initials ground 6 (steel).',
  'series-1': 'Chart series 1: the first agent, and the balance line.',
  'series-2': 'Chart series 2: the second agent.',
  'series-3': 'Chart series 3: the third agent.',
  'series-4': 'Chart series 4: the fourth agent.',
  'series-5': 'Chart series 5: the fifth agent.',
  'series-6': 'Chart series 6: the sixth agent; a seventh wraps to 1.',
  'modal-backdrop': 'Modal scrim.',
  'chain-base': 'Base identity dot.',
  'chain-testnet': 'Testnet flag colour.',
  'chain-base-dot': 'NetworkPill Base dot (sky family).',
  'chain-base-fg': 'NetworkPill Base text.',
  'chain-base-border': 'NetworkPill Base border.',
  'chain-base-bg': 'NetworkPill Base fill.',
  'chain-testnet-fg': 'NetworkPill testnet text.',
  'chain-testnet-border': 'NetworkPill testnet border.',
  'chain-testnet-bg': 'NetworkPill testnet fill.',
  'table-header-bg': 'Table header band.',
  'table-header-ink': 'Table header text.',
  'table-row-border': 'Table row divider.',
  'table-row-hover': 'Table row hover fill.',
}

/**
 * Six names, one per avatar tint (#4066). Pinned so the showcase always
 * displays the whole family: `avatarTint` is a pure hash of the name, and
 * `src/lib/__tests__/avatar-tint.test.ts` holds these six to the
 * covers-all-six-tints property (it reads them out of this file as text —
 * a Next.js page may not carry arbitrary named exports). Assignment is by
 * NAME, never by index — the order here is display order, not an assignment
 * contract.
 */
const MONOGRAM_TINT_EXAMPLES = [
  'Meridian Labs', // tint 1 — terracotta
  'Acme Services', // tint 2 — teal
  'Kaffe & Kod', // tint 3 — violet
  'Haven Demo Store', // tint 4 — moss
  'Berget AI', // tint 5 — rose
  'Ampersend Demo API', // tint 6 — steel
]

/** The acceptance pairs, measured once per theme for the page's table. */
const CONTRAST_ROWS_BY_PAIR = (() => {
  const rows = contrastTable()
  return rows
    .filter((row) => row.theme === 'light')
    .map((light) => {
      const dark = rows.find(
        (r) => r.pair === light.pair && r.theme === 'dark',
      )!
      return {
        fg: light.pair.fg,
        bg: light.pair.bg,
        min: light.pair.min,
        light: light.ratio,
        dark: dark.ratio,
      }
    })
})()

const sampleAddress = '0x8f4F0f6d712C5c5C9Bb02F4a5B5c0D7F462A6f4C'

const modalInfoPages: InfoPage[] = [
  {
    title: 'Modal patterns',
    subtitle: 'Consistent dialog behavior',
    content: (
      <p className="text-sm leading-relaxed text-[var(--v2-ink-2)]">
        Dialogs keep their title and actions available while long content scrolls within the panel.
      </p>
    ),
  },
  {
    title: 'Paged explainers',
    subtitle: 'Guide one idea at a time',
    content: (
      <p className="text-sm leading-relaxed text-[var(--v2-ink-2)]">
        Use the page controls for short, optional explainers. They stay accessible by keyboard and reset when the dialog closes.
      </p>
    ),
  },
]

/** Deterministic demo values for the wallet-menu signing-credential states (#1952). */
const DS_HYBRID_ACCOUNT = '0x8f2a55949038a9610f50fb23b5883af3b4ecb3c3'
const DS_PASSKEY_KEY_ID = '0x1111111111111111111111111111111111111111111111111111111111111111'

/**
 * The Receive dialog's demo account (#4094): a Base Sepolia account, so the
 * opened dialog shows the "Get test USDC" faucet card — the testnet half of
 * the chain-gated "Other ways to add money" pair (#3478).
 */
const DS_RECEIVE_ACCOUNT: SmartAccount = {
  id: 'ds-receive-account',
  account_address: '0x8f4F0f6d712C5c5C9Bb02F4a5B5c0D7F462A6f4C',
  chain_id: 84532,
  name: 'Demo account',
  is_default: true,
  created_at: '2026-10-19T00:00:00Z',
}
const NOOP = () => {}

/**
 * The chart samples (#2948). Deterministic demo data formatted through one
 * caller-owned formatter, the division of labour the primitives fix: the
 * chart never formats money itself, the page (or the analytics screen) does.
 * The summary sentences are COMPUTED from the same arrays the charts draw, so
 * the accessible name cannot drift from the pixels.
 */
const dsMoney = (n: number) =>
  // amount-format: the design-system page demo formatter for sample chart data, not account data
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * The two showcase agents' fills (#4331, #4428): their own STORED tints, read
 * through the same `seriesColorForAgent` the charts use — so the swatch list
 * under the chart and the `Monogram` section show the SAME colour for the
 * SAME name, by construction. The pair is chosen to show the rule the epic
 * changed: 'Research agent' and 'Data-feed agent' both hash to tint 6 under
 * djb2 mod 6, and wear different colours because each carries its own stored
 * tint (6 and 2). Before #4428 they were indistinguishable in a chart.
 */
const DS_RESEARCH_TINT = 6
const DS_DATAFEED_TINT = 2
const DS_RESEARCH_COLOR = seriesColorForAgent({ name: 'Research agent', avatarTint: DS_RESEARCH_TINT })
const DS_DATAFEED_COLOR = seriesColorForAgent({ name: 'Data-feed agent', avatarTint: DS_DATAFEED_TINT })

/**
 * The stored tint per showcase agent, so the swatch list's `Monogram` wears
 * the same colour as the chart fill beside it — the pairing the specimen
 * exists to show. A merchant or a contact would pass no tint at all.
 */
const DS_AGENT_TINTS: Record<string, number> = {
  'Research agent': DS_RESEARCH_TINT,
  'Data-feed agent': DS_DATAFEED_TINT,
}

/**
 * The avatar stack's showcase agents (#4480): the same two showcase agents,
 * carrying their STORED tints, so the stack and the chart beside it agree by
 * construction — plus a third for the cap and two more for the overflow case.
 */
const DS_STACK_AGENTS: StackedAgent[] = [
  { id: 'research', name: 'Research agent', avatarTint: DS_RESEARCH_TINT },
  { id: 'data-feed', name: 'Data-feed agent', avatarTint: DS_DATAFEED_TINT },
  { id: 'ops', name: 'Ops agent', avatarTint: 4 },
]
const DS_STACK_AGENTS_OVERFLOW: StackedAgent[] = [
  ...DS_STACK_AGENTS,
  { id: 'shopping', name: 'Shopping bot', avatarTint: 1 },
  { id: 'treasury', name: 'Treasury agent', avatarTint: 5 },
]

const DS_CHART_DAYS: StackedBarDay[] = [
  {
    label: 'Mon 1',
    refusals: 0,
    series: [
      { id: 'research', name: 'Research agent', amount: 140, color: DS_RESEARCH_COLOR, tokens: [['USDC', 140]] },
      { id: 'data-feed', name: 'Data-feed agent', amount: 60, color: DS_DATAFEED_COLOR },
    ],
  },
  {
    label: 'Tue 2',
    refusals: 1,
    series: [
      {
        id: 'research',
        name: 'Research agent',
        amount: 220,
        color: DS_RESEARCH_COLOR,
        tokens: [
          ['USDC', 160.4],
          ['PYUSD', 59.6],
        ],
      },
      { id: 'data-feed', name: 'Data-feed agent', amount: 45, color: DS_DATAFEED_COLOR },
    ],
  },
  {
    label: 'Wed 3',
    refusals: 0,
    series: [
      { id: 'research', name: 'Research agent', amount: 95, color: DS_RESEARCH_COLOR },
      { id: 'data-feed', name: 'Data-feed agent', amount: 310, color: DS_DATAFEED_COLOR },
    ],
  },
  {
    label: 'Thu 4',
    refusals: 2,
    // The continuous axis (#4334), shown not described: a day with NO spend
    // is an empty slot — no segments at all — and its refusals still draw,
    // as the grey dash under the slot that a cap-on-the-bar could never
    // have shown on a barless day.
    series: [],
  },
  {
    label: 'Fri 5',
    refusals: 0,
    series: [
      { id: 'research', name: 'Research agent', amount: 260, color: DS_RESEARCH_COLOR },
      { id: 'data-feed', name: 'Data-feed agent', amount: 55, color: DS_DATAFEED_COLOR },
    ],
  },
  {
    label: 'Sat 6',
    refusals: 0,
    series: [
      { id: 'research', name: 'Research agent', amount: 60, color: DS_RESEARCH_COLOR },
      { id: 'data-feed', name: 'Data-feed agent', amount: 40, color: DS_DATAFEED_COLOR },
    ],
  },
  {
    label: 'Sun 7',
    refusals: 0,
    series: [
      { id: 'research', name: 'Research agent', amount: 150, color: DS_RESEARCH_COLOR },
      { id: 'data-feed', name: 'Data-feed agent', amount: 90, color: DS_DATAFEED_COLOR },
    ],
  },
]
const DS_CHART_TOTAL = DS_CHART_DAYS.reduce(
  (sum, day) => sum + day.series.reduce((s, x) => s + x.amount, 0),
  0,
)
const DS_CHART_REFUSALS = DS_CHART_DAYS.reduce((sum, day) => sum + (day.refusals ?? 0), 0)
// #4908: the revenue use of StackedBarChart — one series per PRODUCT, not per
// agent, so the fill is `--v2-series-*` by index (`seriesIndex`), held stable.
// Each product keeps its caller-assigned index; five take stops 1–5, anything past five folds into one "Other"
// series (`DS_REVENUE_OTHER`), never a repeated stop. No refusal marker: a
// refused payment is not a sale.
const DS_REVENUE_PRODUCTS = [
  { id: 'chat', name: 'Chat completion', seriesIndex: 0 },
  { id: 'embed', name: 'Embeddings', seriesIndex: 1 },
  { id: 'rerank', name: 'Rerank', seriesIndex: 2 },
  { id: 'vision', name: 'Vision', seriesIndex: 3 },
  { id: 'tts', name: 'Speech', seriesIndex: 4 },
] as const
// A showcase value, not a key: the prefix #4896 fixes, then filler.
const DS_SAMPLE_SALES_KEY = 'sk_merchant_3f9a-showcase-sample-not-a-real-key'
const DS_REVENUE_OTHER_COLOR = 'var(--v2-ink-3)'
const DS_REVENUE_DAYS: StackedBarDay[] = [
  [42, 18, 9, 6, 4, 3],
  [55, 21, 12, 8, 5, 2],
  [38, 16, 10, 0, 6, 4],
  [61, 25, 14, 9, 7, 5],
  [47, 19, 11, 7, 3, 2],
].map((amounts, day) => ({
  label: ['Mon 1', 'Tue 2', 'Wed 3', 'Thu 4', 'Fri 5'][day],
  series: [
    ...DS_REVENUE_PRODUCTS.map((product, i) => ({
      id: product.id,
      name: product.name,
      seriesIndex: product.seriesIndex,
      amount: amounts[i],
    })),
    { id: 'other', name: 'Other', color: DS_REVENUE_OTHER_COLOR, amount: amounts[5] },
  ],
}))
const DS_REVENUE_SUMMARY = `Revenue over 5 days: ${dsMoney(
  DS_REVENUE_DAYS.reduce((sum, day) => sum + day.series.reduce((s, x) => s + x.amount, 0), 0),
)} USD across 5 products and Other`

// #4981: the Sales By-day chart when the period has Stripe-held sales: two
// non-agent series by where the money was received, "In Haven" (index 0) and
// "In Stripe" (index 1). A zero segment is dropped, so a Stripe-only day (Thu)
// draws one.
const DS_RECEIVED_DAYS: StackedBarDay[] = [
  [24, 6],
  [31, 9],
  [18, 0],
  [0, 12],
  [27, 5],
].map(([haven, stripe], day) => ({
  label: ['Mon 1', 'Tue 2', 'Wed 3', 'Thu 4', 'Fri 5'][day],
  series: [
    ...(haven > 0 ? [{ id: 'in-haven', name: 'In Haven', seriesIndex: 0, amount: haven }] : []),
    ...(stripe > 0 ? [{ id: 'in-stripe', name: 'In Stripe', seriesIndex: 1, amount: stripe }] : []),
  ],
}))
const DS_RECEIVED_SUMMARY = `Revenue over 5 days: ${dsMoney(
  DS_RECEIVED_DAYS.reduce((sum, day) => sum + day.series.reduce((s, x) => s + x.amount, 0), 0),
)} USD, in Haven and in Stripe`

const DS_CHART_SUMMARY = `Spend over 7 days: ${dsMoney(DS_CHART_TOTAL)} USD across 2 agents, ${DS_CHART_REFUSALS} refusals`

const DS_BALANCE_POINTS: AreaPoint[] = [
  { label: 'Mon 1', value: 1240 },
  { label: 'Tue 2', value: 1100 },
  { label: 'Wed 3', value: 1180 },
  { label: 'Thu 4', value: 1050 },
  { label: 'Fri 5', value: 1130 },
  { label: 'Sat 6', value: 1090 },
  { label: 'Sun 7', value: 1120 },
]
const DS_BALANCE_START = DS_BALANCE_POINTS[0].value
const DS_BALANCE_END = DS_BALANCE_POINTS[DS_BALANCE_POINTS.length - 1].value
const DS_BALANCE_DELTA = DS_BALANCE_END - DS_BALANCE_START
/** The summary sentence the chart's `ariaLabel` carries, in the same words the
 *  analytics page's `balanceSummary` uses (#4333): the signed NET CHANGE, not
 *  "spent across the range". */
const DS_BALANCE_SUMMARY = `Balance over 7 days: started at ${dsMoney(DS_BALANCE_START)} USD and ended at ${dsMoney(DS_BALANCE_END)} USD, Net change ${DS_BALANCE_DELTA > 0 ? '+' : '-'}${dsMoney(Math.abs(DS_BALANCE_DELTA))} across the range.`

/** The rising sample (#4480): the same shape, ending higher than it started,
 *  so the specimen shows the success-green "Net change" as well as the neutral
 *  one. The delta is +$180.00. */
/** The Amount `decimals` sample (#5194): one value under half a cent, so the column prints four. */
const DS_AMOUNT_COLUMN = [
  { name: 'Research agent', value: 12.4983 },
  { name: 'Data-feed agent', value: 0.0031 },
]

const DS_BALANCE_RISING_POINTS: AreaPoint[] = [
  { label: 'Mon 1', value: 1120 },
  { label: 'Tue 2', value: 1180 },
  { label: 'Wed 3', value: 1150 },
  { label: 'Thu 4', value: 1240 },
  { label: 'Fri 5', value: 1210 },
  { label: 'Sat 6', value: 1270 },
  { label: 'Sun 7', value: 1300 },
]
const DS_BALANCE_RISING_START = DS_BALANCE_RISING_POINTS[0].value
const DS_BALANCE_RISING_END = DS_BALANCE_RISING_POINTS[DS_BALANCE_RISING_POINTS.length - 1].value
const DS_BALANCE_RISING_DELTA = DS_BALANCE_RISING_END - DS_BALANCE_RISING_START
const DS_BALANCE_RISING_SUMMARY = `Balance over 7 days: started at ${dsMoney(DS_BALANCE_RISING_START)} USD and ended at ${dsMoney(DS_BALANCE_RISING_END)} USD, Net change +${dsMoney(DS_BALANCE_RISING_DELTA)} across the range.`

/**
 * Sparkline sample data (#3805). Two of the fourteen days carry no snapshot —
 * `null`, a missing day the sparkline skips and connects across (#3897)
 * rather than drawing a zero, because a zero would state a balance nobody
 * measured.
 */
const DS_SPARKLINE_POINTS: SparklinePoint[] = [
  { label: 'Sep 24', value: 1180 },
  { label: 'Sep 25', value: 1220 },
  { label: 'Sep 26', value: null },
  { label: 'Sep 27', value: 1105 },
  { label: 'Sep 28', value: 1060 },
  { label: 'Sep 29', value: null },
  { label: 'Sep 30', value: 1140 },
  { label: 'Oct 1', value: 1190 },
  { label: 'Oct 2', value: 1150 },
  { label: 'Oct 3', value: 1210 },
  { label: 'Oct 4', value: 1255 },
  { label: 'Oct 5', value: 1230 },
  { label: 'Oct 6', value: 1275 },
  { label: 'Oct 7', value: 1240 },
]
const DS_SPARKLINE_SUMMARY =
  'Balance over the last 14 days: ends at 1,240 USDC, up 60 USDC across the range, with 2 days without a snapshot.'

/**
 * The AttentionList sample's items — one per tone, one of them without a badge
 * label, and one without the dismiss, so the reserved slot and the one
 * trailing column are on show. The row without a dismiss is the low-balance
 * shape: low balance and zero USDC are the product kinds that stay
 * non-dismissible (#4324 — money is at stake, and "Add funds" is the action).
 * The failure row is dismissible, as in the product since #4324 (failures are
 * acknowledged until the next one). The badge-less item carries an action:
 * a badge-less dismiss-only row would put a lone × on its own line below `sm`
 * (#4033), so the sample does not draw one. The last row has nothing visible
 * to align — no badge, no action, no dismiss — so it renders no trailing slot
 * at all and its tone word rides in the body; it keeps #4033's guard on that
 * path.
 */
const DS_ATTENTION_ITEMS: AttentionListItem[] = [
  {
    id: 'budget-reached',
    title: 'Travel budget reached',
    subtitle:
      'Travel planner has spent its 75 USDC total budget. It approves nothing further until you raise or clear it.',
    tone: 'neutral',
    badge: 'Budget reached',
    icon: Info,
  },
  {
    id: 'low-balance',
    title: "Main account's USDC is running low",
    subtitle: 'At the current pace, its USDC lasts under 7 days.',
    tone: 'warning',
    badge: 'Low balance',
    icon: TriangleAlert,
    // As on the dashboard: low balance is resolved by adding funds, not
    // dismissed — so this row shows the reserved dismiss slot that keeps the
    // trailing column aligned.
    dismissible: false,
    action: (
      <Button size="sm" variant="ghost">
        Add funds
      </Button>
    ),
  },
  {
    id: 'summary',
    title: 'Weekly summary ready',
    subtitle: 'The spending summary for the week ending Sunday is ready to read.',
    tone: 'brand',
    icon: Sparkles,
    action: (
      <Button size="sm" variant="ghost">
        Read summary
      </Button>
    ),
  },
  {
    id: 'payment-failed',
    title: 'Travel planner had 3 failed payments',
    subtitle: 'Payments keep failing — check the agent.',
    tone: 'danger',
    badge: 'Failed',
    icon: OctagonAlert,
    action: (
      <Button size="sm" variant="ghost">
        Review
      </Button>
    ),
  },
  {
    // Nothing visible to align (#4033): no badge, no action, not dismissible —
    // the row renders no trailing slot and the sr-only tone word rides in the
    // body. Equal space above and below the body at every width.
    id: 'nothing-to-align',
    title: 'No summary this week',
    subtitle: 'There were no payments in the week ending Sunday, so there is nothing to summarise.',
    tone: 'neutral',
    icon: Info,
    dismissible: false,
  },
]

/**
 * The AttentionList showcase owns the dismissal state the list itself refuses
 * to hold (#3813 owns persistence) — the sample is a caller like any other.
 */
function AttentionListShowcase() {
  const [dismissed, setDismissed] = useState<string[]>([])
  const items = DS_ATTENTION_ITEMS.filter((item) => !dismissed.includes(item.id))
  return (
    <AttentionList
      items={items}
      fullBleed
      onDismiss={(id) => setDismissed((prev) => [...prev, id])}
      headingId="ds-attention-list-heading"
    />
  )
}

// #3806: the budget examples' captions are the caption helper's OUTPUT,
// computed at one frozen instant (UTC) so the page renders the same words on
// every machine and in every capture — the helper never reads the clock.
const DS_BUDGET_NOW = Date.parse('2026-07-12T09:00:00Z')
const dsMeterCaption = (row: BudgetCaptionRow): string => {
  const caption = budgetCaption(row, { nowMs: DS_BUDGET_NOW, timeZone: 'UTC' })
  return caption.kind === 'meter' ? caption.caption : ''
}
// 250 USDC per week, 62.50 used — the refill lands 2026-07-18T00:00Z.
const DS_SPENDING_ROW: BudgetCaptionRow = {
  token: 'USDC',
  recipient: null,
  startSec: 1_783_728_000,
  periodSeconds: 604_800,
  expiresSec: null,
  budgetAtomic: '250000000',
  usedAtomic: '62500000',
  readFromChain: true,
  periodEndMs: null,
  symbol: 'USDC',
  chainId: null,
}
// 1.20 of 3.00 USDC over a 14-day period anchored 2026-06-26T09:00Z — the
// next boundary (2026-07-24T09:00Z) is 12 days out, the day-and-month branch.
const DS_METER_ROW: BudgetCaptionRow = {
  token: 'USDC',
  recipient: null,
  startSec: 1_782_464_400,
  periodSeconds: 1_209_600,
  expiresSec: null,
  budgetAtomic: '3000000',
  usedAtomic: '1200000',
  readFromChain: true,
  periodEndMs: null,
  symbol: 'USDC',
  chainId: null,
}
// Untouched: zero used on the same period — the caption still names the refill.
const DS_METER_UNTOUCHED_ROW: BudgetCaptionRow = { ...DS_METER_ROW, usedAtomic: '0' }

// ── #4096: the shared agent row and the activity ledger's fixtures ──────────

// The agent row's clock and budget dates are RELATIVE TO NOW, unlike the
// frozen meter instants above: the row reads the LIVE clock (the dashboard
// passes `Date.now()`), so the fixture anchors its period end 22h out and the
// caption renders "refills in 22h" on every machine.
const DS_AGENT_NOW = Date.now()
const DS_AGENT_TOKEN = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
// 300 USDC per week, 120 used (40%), period end 22h from now.
const DS_AGENT: DashboardAgentPreview = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Research agent',
  status: 'active',
  // #4431: the specimen's stored tint is the SAME one the Monogram and chart
  // sections above give 'Research agent' (6), so the row, the header mark and
  // the swatch list cannot disagree about the colour.
  avatarTint: DS_RESEARCH_TINT,
  accountId: 'acct-1',
  accountName: 'Main account',
  accountChainId: 8453, budgetEndedAt: null,
  allowances: [],
  budgets: [
    {
      id: 'budget-1',
      delegationHash: `0x${'11'.repeat(32)}`,
      chainId: 8453,
      tokenAddress: DS_AGENT_TOKEN,
      tokenSymbol: 'USDC',
      decimals: 6,
      budgetAtomic: '300000000',
      periodSeconds: 604_800,
      startDate: new Date(DS_AGENT_NOW - 2 * 86_400_000).toISOString(),
      expiresAt: new Date(DS_AGENT_NOW + 160 * 86_400_000).toISOString(),
      periodEnd: new Date(DS_AGENT_NOW + 22 * 3_600_000).toISOString(),
    },
  ],
  receivedSubBudgets: [],
  stats: {
    d7: { gross: { usd: 12, eur: 0, sek: 0 }, net: { usd: 12, eur: 0, sek: 0 }, approx: false, payments: 1, refusals: { budget: 0, expired: 0, scope: 0, failed: 0, haven: 0 } },
    d30: { gross: { usd: 120, eur: 0, sek: 0 }, net: { usd: 120, eur: 0, sek: 0 }, approx: false, payments: 6, refusals: { budget: 0, expired: 0, scope: 0, failed: 0, haven: 0 } },
    lastPaymentAt: new Date(DS_AGENT_NOW - 6 * 3_600_000).toISOString(),
    lastCounterparty: { source: 'api.vendor.com', x402ResourceUrl: null, to: null, merchantName: null },
  },
}
// The chain read that matches the budget above — 180 USDC remaining, so the
// meter paints 40% and the caption names the 22h refill.
const DS_AGENT_BUDGET_REMAINING: DashboardBudgetRemaining = {
  budgets: [
    {
      agent_id: DS_AGENT.id,
      chain_id: 8453,
      delegation_hash: `0x${'11'.repeat(32)}`,
      token_address: DS_AGENT_TOKEN,
      token_symbol: 'USDC',
      token_decimals: 6,
      budget_atomic: '300000000',
      read_at: new Date(DS_AGENT_NOW - 3_600_000).toISOString(),
      period_end: new Date(DS_AGENT_NOW + 22 * 3_600_000).toISOString(),
      remaining_atomic: '180000000',
      remaining_from_chain: true,
      used_atomic: '120000000',
      sub_budget_spend: [],
    },
  ],
}
// A second agent with NO budget and no payments — the "No budget" + "No
// payments yet" arms of the row, exactly as the dashboard draws them. It is
// the OTHER half of the collision pair (#4431): 'Data-feed agent' hashes to
// the same tint as 'Research agent' (6), and wears tint 2 because that is
// what it stores — the rule the epic changed, visible in one card.
const DS_AGENT_NO_BUDGET: DashboardAgentPreview = {
  ...DS_AGENT,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Data-feed agent',
  avatarTint: DS_DATAFEED_TINT,
  budgets: [],
  stats: {
    d7: { gross: { usd: 0, eur: 0, sek: 0 }, net: { usd: 0, eur: 0, sek: 0 }, approx: false, payments: 0, refusals: { budget: 0, expired: 0, scope: 0, failed: 0, haven: 0 } },
    d30: { gross: { usd: 0, eur: 0, sek: 0 }, net: { usd: 0, eur: 0, sek: 0 }, approx: false, payments: 0, refusals: { budget: 0, expired: 0, scope: 0, failed: 0, haven: 0 } },
    lastPaymentAt: null,
    lastCounterparty: null,
  },
}

// #4209: the `/agents` card, from the SAME dashboard fixtures the agent row
// reads — the card joins the overview by agent id, as `AgentPanel` does.
const DS_CARD_AGENT = {
  id: DS_AGENT.id,
  name: DS_AGENT.name,
  description: null,
  delegate_address: '0x2222222222222222222222222222222222222222',
  account_id: 'acct-1',
  account_address: '0x1111111111111111111111111111111111111111',
  account_name: 'Main account',
  account_chain_id: 8453,
  account_type: 'delegator_hybrid',
  status: 'active',
  created_at: new Date(DS_AGENT_NOW - 60 * 86_400_000).toISOString(),
  allowances: [],
  labels: [{ id: 'ds-label-research', name: 'research', color: 'blue' }],
  organization_id: null,
  tax_declaration_enabled: false,
  // #4871: the checkout-details sharing switch, OFF by default.
  checkout_details_sharing_enabled: false,
  // #4431: the card's mark reads the agent's STORED tint, the same one the
  // row and the chart give it.
  avatar_tint: DS_RESEARCH_TINT,
} as unknown as Agent
const DS_CARD_ARCHIVED = {
  ...DS_CARD_AGENT,
  id: '33333333-3333-4333-8333-333333333333',
  // The collision pair's other half (#4431): same name hash, different
  // stored tint, so the two cards are told apart by colour.
  name: 'Data-feed agent',
  avatar_tint: DS_DATAFEED_TINT,
  status: 'revoked',
  archived_at: new Date(DS_AGENT_NOW - 30 * 86_400_000).toISOString(),
  labels: [],
} as unknown as Agent
const DS_CARD_DASHBOARD: AgentCardDashboard = {
  ready: true,
  agent: DS_AGENT,
  budgetRemaining: DS_AGENT_BUDGET_REMAINING,
  attentionItems: [],
  nowMs: DS_AGENT_NOW,
}
const DS_CARD_NOOP = () => {}
const DS_CARD_NOOP_ASYNC = async () => {}

// The ledger showcase's rows — timestamps RELATIVE TO NOW so the day helpers
// bucket them under live "Today" / "Yesterday" headings, exactly as the
// account page's ledger will. Same agent, same merchant, same day: the
// dashboard's preview MERGES these into one "×2" row; the ledger keeps one
// row per transaction.
//
// #4266 adds the two `/transactions` shapes: a payment carrying the
// accounting feed's badge as a plain pill (`extraBadges`, `interactive=
// {false}` — the row is the button), and one folded move between the user's
// own accounts (`direction="move"`, the bare `TransactionMovement`, no sign).
const DS_LEDGER_ROWS: Array<{
  id: string
  at: string
  title: string
  description: ReactNode
  value: string
  direction?: 'out' | 'move'
  accounting?: boolean
}> = [
  { id: 'l1', at: new Date(Date.now() - 5 * 60_000).toISOString(), title: 'api.vendor.com', description: 'Research assistant', value: '12.00', accounting: true },
  {
    id: 'l4',
    at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    title: 'Moved between your accounts',
    // The `/transactions` row's own subline markup (TransactionsLedgerRow).
    description: (
      <span className="flex min-w-0 max-w-full items-center gap-x-1">
        <span className="shrink-0">You ·{' '}</span>
        <TransactionMovement bare from="Operations" to="Reserve" />
      </span>
    ),
    value: '200.00',
    direction: 'move',
  },
  { id: 'l2', at: new Date(Date.now() - 3 * 3_600_000).toISOString(), title: 'storage.provider.io', description: 'Data agent', value: '4.50' },
  { id: 'l3', at: new Date(Date.now() - 26 * 3_600_000).toISOString(), title: 'api.vendor.com', description: 'Research assistant', value: '36.00' },
]

const DS_LEDGER_ACCOUNTING = {
  provider: 'fortnox',
  status: 'pushed' as const,
  externalRef: 'fortnox:supplierinvoice:11',
  error: null,
}

/**
 * #4572: the phone row's acceptance cases, rendered at 375px. The first row is
 * the 40-character title (the amount stays on the title line, the title
 * truncates); the second is the crowded worst case — long title, amount, a
 * payment-status badge and an accounting badge; the third is a grouped `×N`
 * row. Timestamps are `Date.now()`-relative like `DS_LEDGER_ROWS`, so the
 * capture freezes the clock and pins the zone.
 */
const DS_PHONE_LEDGER_ROWS: Array<{
  id: string
  at: string
  title: string
  description: string
  value: string
  countLabel?: string
  status?: string
  statusTone?: 'warning'
  accounting?: boolean
  fiat?: { amount: number; currency: 'SEK' }
}> = [
  {
    id: 'p1',
    at: new Date(Date.now() - 5 * 60_000).toISOString(),
    // Exactly 40 characters — the acceptance case's title.
    title: 'Merchant settlement for September charge',
    description: 'Research assistant',
    value: '12.00',
  },
  {
    id: 'p2',
    at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    title: 'Merchant settlement for September charge',
    description: 'Research assistant',
    value: '320.00',
    status: 'Pending',
    statusTone: 'warning',
    accounting: true,
  },
  {
    id: 'p3',
    at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    title: 'api.vendor.com',
    description: 'Research assistant',
    value: '36.00',
    countLabel: '×3',
    fiat: { amount: 134.5, currency: 'SEK' },
  },
]

// ── The transaction detail panel's settlement states (#4320) ───────────────
// The REAL shared panel (the SidePanel section above shows the primitive's
// slots with specimen content; this shows the product's own drawer) mounted
// over three production-shaped eip3009 settlement rows, one per
// `settlementTracking` state — settled (verified), checking and not tracked.
// The wording lives in `TransactionDetailPanel.tsx`; nothing here re-states it.
const DS_SETTLEMENT_HASH = `0x${'ef'.repeat(32)}`
const DS_SETTLEMENT_BASE = {
  hash: `0x${'ab'.repeat(32)}`,
  type: 'erc20',
  from: '0x4444444444444444444444444444444444444444',
  to: '0x5555555555555555555555555555555555555555',
  value: '12500000',
  valueFormatted: '12.50',
  asset: 'USDC',
  decimals: 6,
  direction: 'out',
  timestamp: 1_779_000_000,
  blockNumber: null,
  isError: false,
  chainId: 8453,
  accountId: 'acc-operations',
  accountAddress: '0x4444444444444444444444444444444444444444',
  accountName: 'Operations',
  agentName: 'Research agent',
  initiatedBy: 'agent',
  source: 'x402',
  x402ResourceUrl: 'https://api.vendor.com/search?q=1',
  x402MerchantAddress: '0x5555555555555555555555555555555555555555',
  paymentId: 'pay_ds_settlement',
  settlementScheme: 'eip3009',
  fundingTxHash: `0x${'ab'.repeat(32)}`,
  deliveryReference: null,
} satisfies Partial<AggregatedTransaction>

const DS_SETTLEMENT_ROWS: Record<'verified' | 'checking' | 'untracked', AggregatedTransaction> = {
  verified: {
    ...DS_SETTLEMENT_BASE,
    settlementTxHash: DS_SETTLEMENT_HASH,
    settlementTracking: 'verified',
    settlementProof: 'nonce',
  },
  // Still looking: inside the 24-hour sweep window with a derivable nonce.
  checking: {
    ...DS_SETTLEMENT_BASE,
    hash: `0x${'cd'.repeat(32)}`,
    fundingTxHash: `0x${'cd'.repeat(32)}`,
    settlementTxHash: null,
    settlementTracking: 'checking',
    settlementProof: null,
  },
  // No hash and no source can produce one — outside the window.
  untracked: {
    ...DS_SETTLEMENT_BASE,
    hash: `0x${'cd'.repeat(32)}`,
    fundingTxHash: `0x${'cd'.repeat(32)}`,
    settlementTxHash: null,
    settlementTracking: 'untracked',
    settlementProof: null,
  },
}

type DsSettlementState = keyof typeof DS_SETTLEMENT_ROWS

// ── List controls (#4110, epic #4108) ─────────────────────────────────────
// Sample data for the ListToolbar showcase. Rows are filtered in memory, so
// the count is the applied result exactly as a browser-filtered page wires it.

const DS_LIST_NOUN = { one: 'agent', other: 'agents' }

// #4601 (N9): `status` is typed as `AgentStatus` so the demo's badge can be
// rendered from `AGENT_STATUS` — the same map the product's agent rows use.
// The demo used to build its label from the raw status (`Active`) and its tone
// from `active ? success : neutral`, so an active agent read "Active" instead
// of **Connected**, and paused and revoked both got `neutral` where the table
// gives them warning and danger.
const DS_LIST_AGENTS: Array<{
  id: string
  name: string
  status: AgentStatus
  budget: string
  seen: number
}> = [
  { id: 'a1', name: 'Agent naming', status: 'active', budget: 'recurring', seen: 3 },
  { id: 'a2', name: 'Atlas', status: 'active', budget: 'recurring', seen: 1 },
  { id: 'a3', name: 'Demo agent', status: 'paused', budget: 'none', seen: 5 },
  { id: 'a4', name: 'Lovable Dev', status: 'active', budget: 'one_time', seen: 2 },
  // `a5`'s long name + revoked status is the meta-slot fixture (#4150): the
  // Initiator row shows the status even where the name loses its tail, and
  // the sheet row wraps.
  { id: 'a5', name: 'Lovable Dev preview deployment helper', status: 'revoked', budget: 'none', seen: 4 },
]

const DS_LIST_SORT = {
  options: [
    { value: 'name', label: 'Name' },
    { value: 'seen', label: 'Recently seen' },
  ],
}

function dsListFacets(rows: typeof DS_LIST_AGENTS): ListFacet[] {
  const count = (key: 'status' | 'budget', value: string) => rows.filter((r) => r[key] === value).length
  return [
    {
      id: 'status',
      label: 'Status',
      selection: 'multi',
      values: ['active', 'paused', 'revoked'],
      options: [
        { value: 'active', label: 'Active', count: count('status', 'active') },
        { value: 'paused', label: 'Paused', count: count('status', 'paused') },
        { value: 'revoked', label: 'Revoked', count: count('status', 'revoked') },
      ],
    },
    {
      id: 'budget',
      label: 'Budget',
      values: ['recurring', 'one_time', 'none'],
      options: [
        { value: 'recurring', label: 'Recurring budget' },
        { value: 'one_time', label: 'One-time budget' },
        { value: 'none', label: 'No budget' },
      ],
    },
    // The meta slot (#4150) and the inactive group (#4452), through the same
    // builder the three product pages call (#4453): a non-active agent's
    // status rides in `meta`, and the unusable ones collapse behind one row.
    {
      id: 'initiator',
      label: 'Initiator',
      options: agentFacetOptions(rows, [{ value: 'user', label: 'User (manual)' }]),
    },
    // One account: a single possible value, so the facet is hidden.
    { id: 'account', label: 'Account', options: [{ value: 'acc-1', label: 'My account' }] },
  ]
}

const DS_LIST_EMPTY: ListState = { q: '', facets: { status: [], budget: [], initiator: [], account: [] }, sort: 'name' }

function dsApplyListState(state: ListState) {
  const q = state.q.trim().toLowerCase()
  const initiator = state.facets.initiator ?? []
  return DS_LIST_AGENTS.filter(
    (r) =>
      (!q || r.name.toLowerCase().includes(q)) &&
      (state.facets.status.length === 0 || state.facets.status.includes(r.status)) &&
      (state.facets.budget.length === 0 || state.facets.budget.includes(r.budget)) &&
      (initiator.length === 0 || initiator.includes(r.id)),
  ).sort((a, b) => (state.sort === 'seen' ? a.seen - b.seen : a.name.localeCompare(b.name)))
}

/** One live, browser-filtered list: toolbar, rows, and the shared no-match. */
function ListControlsExample({
  initial = DS_LIST_EMPTY,
  layout,
  loading = false,
  testId,
  actions,
}: {
  initial?: ListState
  layout?: 'responsive' | 'phone'
  loading?: boolean
  testId: string
  /** Showcase only: the phone instance draws the actions slot's phone row. */
  actions?: ReactNode
}) {
  const [state, setState] = useState<ListState>(initial)
  // The clear generation (#4150): the no-match Clear filters bumps it so a
  // pending search draft never commits after the clear.
  const [searchEpoch, setSearchEpoch] = useState(0)
  const bumpSearchEpoch = () => setSearchEpoch((n) => n + 1)
  const rows = dsApplyListState(state)
  const facets = dsListFacets(DS_LIST_AGENTS)
  return (
    <div className="space-y-3" data-testid={testId}>
      <ListToolbar
        noun={DS_LIST_NOUN}
        state={state}
        onChange={setState}
        filtering="browser"
        facets={facets}
        sort={DS_LIST_SORT}
        searchDescription="by name or address"
        searchEpoch={searchEpoch}
        actions={actions}
        count={loading ? null : { shown: rows.length, total: DS_LIST_AGENTS.length }}
        layout={layout}
      />
      {/* ListNoMatch sits where the rows were — in place of the list card, not inside it. */}
      {!loading && rows.length === 0 ? (
        <ListNoMatch
          noun={DS_LIST_NOUN}
          onClear={() => {
            bumpSearchEpoch()
            setState(clearedListState(state, { facets }))
          }}
        />
      ) : (
        <Card hover={false} className="overflow-hidden">
          <div className="divide-y divide-[var(--v2-border)]" aria-busy={loading || undefined}>
            {loading
              ? [0, 1, 2].map((i) => (
                  <div key={i} className="flex items-center gap-3 px-4 py-3">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="ml-auto h-5 w-14" />
                  </div>
                ))
              : rows.map((row) => (
                  <Row
                    key={row.id}
                    title={row.name}
                    subtitle={row.budget === 'none' ? 'No budget' : 'Has a budget'}
                    trailing={
                      // #4601 (N9): the demo's badge comes from `AGENT_STATUS`,
                      // the map the product's agent rows use — Connected /
                      // success, Paused / warning, Revoked / danger.
                      <StatusBadge tone={AGENT_STATUS[row.status].tone}>
                        {AGENT_STATUS[row.status].label}
                      </StatusBadge>
                    }
                  />
                ))}
          </div>
        </Card>
      )}
    </div>
  )
}

/** The phone actions slot's drawing (#4150): the shared export action — the real `ListExportAction`, demo state, not wired to a request here. */
function ExportCsvDrawing() {
  const { toast } = useToast()
  return (
    <ListExportAction
      state={{ exporting: false, exportable: true, onExport: () => toast.info('Exports the filtered list') }}
    />
  )
}

/**
 * A server-filtered list: the search commits once per 300 ms pause, so the
 * request counter moves once per pause, never per keystroke. Transactions-
 * shaped: Export CSV in the actions slot, a Period with a custom range.
 */
function ServerListControlsExample() {
  // #5001: the demo opens on Direction: Incoming, because that is the state
  // where the summary line splits In into its sales part. The facet offers
  // Sales between Incoming and Outgoing, as the Transactions page does for a
  // user with a Sales account.
  const [state, setState] = useState<ListState>({ q: '', facets: { chainId: [], direction: ['in'] }, period: { preset: '30d' } })
  const [requests, setRequests] = useState(1)
  const { toast } = useToast()
  return (
    <div className="space-y-2" data-testid="ds-list-controls-server">
      <ListToolbar
        noun={{ one: 'transaction', other: 'transactions' }}
        state={state}
        onChange={(next) => {
          setState(next)
          setRequests((n) => n + 1)
        }}
        filtering="server"
        facets={[
          {
            id: 'chainId',
            label: 'Network',
            options: [
              { value: '8453', label: 'Base' },
              { value: '84532', label: 'Base Sepolia' },
            ],
          },
          {
            id: 'direction',
            label: 'Direction',
            options: [
              { value: 'in', label: 'Incoming' },
              { value: 'sales', label: 'Sales' },
              { value: 'out', label: 'Outgoing' },
            ],
          },
        ]}
        period={{ allowCustom: true }}
        actions={
          <ListExportAction
            state={{ exporting: false, exportable: true, onExport: () => toast.info('Exports the filtered list') }}
          />
        }
        count={{ shown: 12, total: 60 }}
        // The page's totals join the list summary line, right of the count
        // (#4196, sides swapped #4473) — the account Activity tab's shape.
        // #5001: under Direction: Incoming the line splits In into its sales
        // part; under Direction: Sales it is one "Sales <amount>" figure.
        summary={
          <>
            {/* The account Activity tab's markup (`TotalFigure`): short visible
                label, full name for screen readers before the figure. */}
            <span aria-hidden="true">In</span>
            <span className="sr-only">Money in</span> <Amount amount={1240} currency="USD" /> ·{' '}
            of which sales <Amount amount={860} currency="USD" />
          </>
        }
      />
      <p className="text-xs text-[var(--v2-ink-3)]" data-testid="ds-list-controls-requests">
        Requests sent: {requests}
      </p>
    </div>
  )
}

/**
 * The export action's states (#4328): the real components with demo state —
 * nothing here is wired to a request. Idle, preparing (`aria-busy`),
 * disabled, and the two notice tones the flow can report.
 */
function ExportActionStatesExample() {
  const { toast } = useToast()
  return (
    <div className="flex flex-col items-start gap-2" data-testid="ds-list-export-states">
      <div className="flex items-center gap-4">
        <span className="w-24 shrink-0 text-xs text-[var(--v2-ink-3)]">Idle</span>
        <ListExportAction state={{ exporting: false, exportable: true, onExport: () => toast.info('Exports the filtered list') }} />
      </div>
      <div className="flex items-center gap-4">
        <span className="w-24 shrink-0 text-xs text-[var(--v2-ink-3)]">Preparing</span>
        <ListExportAction state={{ exporting: true, exportable: true, onExport: () => undefined }} />
      </div>
      <div className="flex items-center gap-4">
        <span className="w-24 shrink-0 text-xs text-[var(--v2-ink-3)]">Disabled</span>
        <ListExportAction state={{ exporting: false, exportable: false, onExport: () => undefined }} />
      </div>
      <ListExportNotice
        notice={{ tone: 'info', headline: 'Nothing to export.', detail: 'No transactions match these filters. Widen them and try again.' }}
        className="w-full"
      />
      <ListExportNotice
        notice={{ tone: 'info', headline: 'Nothing to export yet.', detail: 'Some account history failed to load, so there was nothing to write. Reload the page and try again.' }}
        className="w-full"
      />
      <ListExportNotice
        notice={{ tone: 'error', headline: 'Export too large.', detail: 'This export would contain 10,001 rows; the limit is 10,000. Narrow the filters — by account, agent, token, network or direction — and export again.' }}
        className="w-full"
      />
    </div>
  )
}

/**
 * The paging rule (#4196, restyled 2026-10-27): the card ends with its footer
 * row — a hairline, then a centred "Show N more" — while pages remain, and
 * with its last row once every page is loaded. Drawn with three rows standing
 * in for a page of 25.
 */
function PagedListExample() {
  const total = 49
  const [loaded, setLoaded] = useState(25)
  const [loading, setLoading] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  return (
    <div data-testid="ds-list-controls-paging">
      <Card hover={false} className="overflow-hidden">
        <div className="divide-y divide-[var(--v2-border)]">
          {['Research agent', 'Invoice agent', 'Travel agent'].map((name) => (
            <Row key={name} title={name} subtitle="Has a budget" />
          ))}
        </div>
        <ListShowMore
          loaded={loaded}
          total={total}
          pageSize={25}
          hasMore={loaded < total}
          loading={loading}
          onShowMore={() => {
            setLoading(true)
            timer.current = setTimeout(() => {
              setLoaded((n) => Math.min(total, n + 25))
              setLoading(false)
            }, 600)
          }}
        />
      </Card>
      <p className="mt-3 text-xs text-[var(--v2-ink-3)]">
        Loaded {loaded} of {total}.{' '}
        {loaded >= total ? (
          <button type="button" className="text-[var(--v2-brand)] underline-offset-2 hover:underline" onClick={() => setLoaded(25)}>
            Reset the example
          </button>
        ) : null}
      </p>
    </div>
  )
}

/**
 * The list disclosure row (#5203): a named group of a list's rows behind one
 * button, closed by default, naming the group and its size in both states —
 * "Show 2 revoked" / "Hide 2 revoked". Drawn closed and open over a
 * `DetailList`: the group's rows are a SECOND `DetailList`, because a
 * `DetailList` is a `<dl>` and the button cannot sit inside one. The open
 * instance is `defaultOpen` — interactive, so the page still renders at rest
 * for the pixel gate and the reader can close it.
 */
function ListDisclosureRowExample() {
  const visible = [
    { label: 'Agent name', value: 'Borealis' },
    { label: 'Status', value: 'Active' },
  ]
  const revoked = [
    { label: 'Agent name', value: 'Atlas' },
    { label: 'Revoked', value: '2 Sept 2026' },
  ]
  return (
    <div className="grid gap-5 lg:grid-cols-2" data-testid="ds-list-disclosure-row">
      <div>
        <p className="mb-2 text-xs text-[var(--v2-ink-3)]">Closed — the group is hidden</p>
        <Card hover={false} className="p-5">
          <DetailList items={visible} />
          <ListDisclosureRow count={2} label="revoked" divided>
            <DetailList className="pt-3" items={revoked} />
          </ListDisclosureRow>
        </Card>
      </div>
      <div>
        <p className="mb-2 text-xs text-[var(--v2-ink-3)]">Open — the same row, its rows below it</p>
        <Card hover={false} className="p-5">
          <DetailList items={visible} />
          <ListDisclosureRow count={2} label="revoked" divided defaultOpen>
            <DetailList className="pt-3" items={revoked} />
          </ListDisclosureRow>
        </Card>
      </div>
    </div>
  )
}

/** FacetMenu and PeriodPicker on their own: pills, and the Analytics period. */
function FacetPrimitivesExample() {
  const [category, setCategory] = useState<string[]>([])
  const [network, setNetwork] = useState<string[]>(['8453'])
  const [period, setPeriod] = useState<PeriodValue>({ preset: '30d' })
  return (
    <div className="flex flex-col gap-4" data-testid="ds-list-controls-primitives">
      <FacetMenu
        facet={{
          id: 'category',
          label: 'Category',
          rendering: 'pills',
          options: [
            { value: 'ai', label: 'AI' },
            { value: 'api', label: 'API' },
            { value: 'data', label: 'Data' },
            { value: 'storage', label: 'Storage' },
          ],
        }}
        value={category}
        onChange={setCategory}
      />
      <div className="flex flex-wrap items-center gap-2">
        <FacetMenu
          facet={{
            id: 'chainId',
            label: 'Network',
            defaultValue: ['8453'],
            options: [
              { value: '8453', label: 'Base' },
              { value: '84532', label: 'Base Sepolia' },
            ],
          }}
          value={network}
          onChange={setNetwork}
        />
        <PeriodPicker value={period} onChange={setPeriod} allowAllTime={false} defaultValue={{ preset: '30d' }} align="left" />
      </div>
    </div>
  )
}

/**
 * A collapsed option group (#4452, #4512): a long facet whose inactive tail
 * hides behind one disclosure row. The row's text carries the group's state —
 * "Show 4 inactive" collapsed, "Hide 4 inactive" open, "4 inactive" locked —
 * and the locked variant (a group open because it holds the selected value)
 * carries `aria-disabled`, never `disabled`. Ungrouped rows come first; the
 * toggle is a `menuitem` with `aria-expanded`, so arrows, Home and End reach
 * it, and it stays mounted when the group expands. Expanding scrolls the first
 * revealed row into view.
 */
function GroupedFacetExample() {
  const [agent, setAgent] = useState<string[]>([])
  // The locked state (#4512): the selected value sits in the group, so the
  // group is open on every render and its toggle names no action.
  const [lockedAgent, setLockedAgent] = useState<string[]>(['a4'])
  const options = [
    { value: 'a1', label: 'Agent naming' },
    { value: 'a2', label: 'Atlas' },
    { value: 'a3', label: 'Demo agent', group: { id: 'inactive', label: 'inactive' } },
    { value: 'a4', label: 'Lovable Dev', group: { id: 'inactive', label: 'inactive' } },
    {
      value: 'a5',
      label: 'Lovable Dev preview deployment helper',
      meta: 'Revoked',
      group: { id: 'inactive', label: 'inactive' },
    },
    {
      value: 'a6',
      label: 'Quarterly procurement research agent',
      meta: 'Paused',
      group: { id: 'inactive', label: 'inactive' },
    },
  ]
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="ds-list-controls-grouped">
      <FacetMenu facet={{ id: 'agent', label: 'Initiator', options }} value={agent} onChange={setAgent} />
      {/* The locked render: the group holds the selection, so its toggle reads
          "4 inactive" and is `aria-disabled` — reachable, but not an action. */}
      <FacetMenu
        facet={{ id: 'agentLocked', label: 'Initiator (locked)', options }}
        value={lockedAgent}
        onChange={setLockedAgent}
      />
    </div>
  )
}

/**
 * A single-select facet with no "All" row (`allLabel: null`, #4113): every
 * value is a real choice, and the default is the unfiltered view: Agents'
 * Archived facet.
 */
function NoAllFacetExample() {
  const [archived, setArchived] = useState<string[]>(['hidden'])
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="ds-list-controls-no-all">
      <FacetMenu
        facet={{
          id: 'archived',
          label: 'Archived',
          allLabel: null,
          defaultValue: ['hidden'],
          options: [
            { value: 'hidden', label: 'Hidden' },
            { value: 'shown', label: 'Shown' },
          ],
        }}
        value={archived}
        onChange={setArchived}
      />
    </div>
  )
}

function ListControlsState({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="max-w-3xl text-xs leading-relaxed text-[var(--v2-ink-3)]">{label}</p>
      {children}
    </div>
  )
}

/**
 * One Milestone strength, with its own Replay control (#4702). The specimen is
 * static on load — `play` is false until Replay — so the page never animates on
 * first paint (§ 4 Motion) and a capture is deterministic. Replay bumps the
 * key, which remounts the pattern and replays the motion.
 */
function MilestoneSpecimen({
  strength,
  label,
  children,
}: {
  strength: 'peak' | 'step' | 'live'
  label: string
  children: ReactNode
}) {
  const [plays, setPlays] = useState(0)
  return (
    <Card hover={false} className="p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-[var(--v2-ink)]">{label}</h3>
        <Button variant="ghost" size="sm" onClick={() => setPlays((n) => n + 1)}>
          Replay
        </Button>
      </div>
      <div className="mt-6 flex min-h-24 w-full items-center justify-center">
        <Milestone key={plays} strength={strength} play={plays > 0} className={strength === 'live' ? 'w-full' : ''}>
          {children}
        </Milestone>
      </div>
    </Card>
  )
}

/**
 * The three DialogResult states, with a Replay for the one that moves (#4702).
 * Success plays Milestone Step; busy and error are static. `play` is false
 * until Replay, so the specimen is static on load.
 */
function DialogResultShowcase() {
  const [plays, setPlays] = useState(0)
  return (
    <>
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => setPlays((n) => n + 1)}>
          Replay success
        </Button>
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <Card hover={false} className="p-5">
          <DialogResult
            state="busy"
            title="Waiting for your approval…"
            description="Approve in your wallet or with your passkey. The budget changes only after you approve."
          />
        </Card>
        <Card hover={false} className="p-5">
          <DialogResult
            key={plays}
            state="success"
            play={plays > 0}
            title="Budget updated"
            description="The new limits are live and the previous budget is stopped."
          />
        </Card>
        <Card hover={false} className="p-5">
          <DialogResult
            state="error"
            title="Budget update failed"
            description="Nothing changed — your current budget still works. Try again."
          />
        </Card>
      </div>
    </>
  )
}

function Section({
  title,
  description,
  testId,
  children,
}: {
  title: string
  description: string
  /** Optional stable hook for the visual-regression spec to clip the section (#3064). */
  testId?: string
  children: ReactNode
}) {
  return (
    <section data-testid={testId} className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-[var(--v2-ink)]">{title}</h2>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[var(--v2-ink-2)]">{description}</p>
      </div>
      {children}
    </section>
  )
}

function LoadingCard() {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <Card hover={false} className="p-5">
        <Skeleton variant="text" className="h-4 w-28" />
        <Skeleton className="mt-5 h-8 w-40" />
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Skeleton className="h-12 rounded-[10px] bg-[var(--v2-surface)]" />
          <Skeleton className="h-12 rounded-[10px] bg-[var(--v2-surface)]" />
        </div>
        <span className="sr-only">Loading example content</span>
      </Card>
    </div>
  )
}

function MovementExample({ from, to }: { from: string; to: string }) {
  return <TransactionMovement from={from} to={to} />
}

/** Generic placeholder icon for demos — the shared Icon convention. */
function DotIcon() {
  return <Icon icon={Circle} className="h-full w-full" />
}

/**
 * The labelled CopyButton as its real caller uses it (#3998): the value is
 * NOT printed, so a refused copy reveals it — the showcase models the rule
 * its description states, rather than a no-op callback.
 */
function LabelledCopyDemo() {
  const value = 'Pay https://services.ampersend.ai/api/fact and return the result'
  const [revealed, setRevealed] = useState(false)
  return (
    <div className="mt-4">
      <CopyButton
        value={value}
        label="prompt for Ampersend — fact"
        text="Copy prompt"
        onCopyFailed={() => setRevealed(true)}
      />
      {revealed ? (
        <p className="mt-2 text-xs text-[var(--v2-ink-3)]" role="status">
          <code className="select-all [overflow-wrap:anywhere] text-[var(--v2-ink-2)]">{value}</code> — copying was
          blocked, so the value is shown instead.
        </p>
      ) : null}
    </div>
  )
}

// ── Combobox and recipient field (#4640) ────────────────────────────────────
// Fixture data through the props, so every state on the page is deterministic:
// no hook, no fetch, no clock. The two components own no data by design, which
// is exactly what makes a specimen this cheap.
const DS_SENDING_ACCOUNT = '0x1111111111111111111111111111111111111111'
const DS_SAVINGS = '0x7A58f0D1c9B4e2A6837F5C1d0E9b4a2C6d8191C2'
const DS_ACME = '0x2c9D0000000000000000000000000000000077ab'
const DS_RESEARCH = '0x31bc000000000000000000000000000000008d04'
const DS_UNKNOWN = '0x3b7E00000000000000000000000000000000D09a'

const DS_RECIPIENT_ACCOUNTS: SmartAccount[] = [
  {
    id: 'ds-account-1',
    account_address: DS_SENDING_ACCOUNT,
    chain_id: 8453,
    name: 'Operating wallet',
    is_default: true,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'ds-account-2',
    account_address: DS_SAVINGS,
    chain_id: 8453,
    name: 'Savings',
    is_default: false,
    created_at: '2026-01-01T00:00:00Z',
  },
]

const DS_RECIPIENT_CONTACTS: Contact[] = [
  {
    id: 'ds-contact-1',
    name: 'Acme Services',
    address: DS_ACME,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'ds-contact-2',
    name: 'Research API',
    address: DS_RESEARCH,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
]

const DS_COMBOBOX_GROUPS: ComboboxGroup[] = [
  {
    id: 'accounts',
    label: 'Your accounts',
    options: [
      {
        id: 'account:savings',
        title: 'Savings',
        subtitle: `Your account · ${truncate(DS_SAVINGS)}`,
        leading: <Monogram name="Savings" size="xs" decorative />,
      },
    ],
  },
  {
    id: 'contacts',
    label: 'Contacts',
    options: [
      {
        id: 'contact:acme',
        title: 'Acme Services',
        subtitle: `Saved contact · ${truncate(DS_ACME)}`,
        leading: <Monogram name="Acme Services" size="xs" decorative />,
      },
      {
        id: 'contact:research',
        title: 'Research API',
        subtitle: `Saved contact · ${truncate(DS_RESEARCH)}`,
        leading: <Monogram name="Research API" size="xs" decorative />,
      },
    ],
  },
]

/** The Combobox specimen. The list opens from the real trigger — a click — so the
 * pixel gate drives it rather than photographing a permanently-open copy. */
function DsComboboxSpecimen({ initialQuery = '' }: { initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery)
  return (
    <Combobox
      label="Recipient"
      placeholder="Name or address"
      query={query}
      onQueryChange={setQuery}
      groups={DS_COMBOBOX_GROUPS}
      onPick={() => {}}
      footer="Or paste a wallet address"
    />
  )
}

/** The RecipientField specimen — controlled, fed fixture data through the props. */
function DsRecipientSpecimen({
  caption,
  initialQuery = '',
  value = null,
  contacts = DS_RECIPIENT_CONTACTS,
  contactsLoading = false,
  contactsError = null,
}: {
  caption: string
  initialQuery?: string
  value?: Recipient | null
  contacts?: Contact[]
  contactsLoading?: boolean
  contactsError?: string | null
}) {
  const [current, setCurrent] = useState<Recipient | null>(value)
  return (
    <div className="space-y-2">
      <p className="text-xs leading-relaxed text-[var(--v2-ink-3)]">{caption}</p>
      <RecipientField
        value={current}
        onChange={setCurrent}
        initialQuery={initialQuery}
        chainId={8453}
        excludeAddress={DS_SENDING_ACCOUNT}
        accounts={DS_RECIPIENT_ACCOUNTS}
        contacts={contacts}
        contactsLoading={contactsLoading}
        contactsError={contactsError}
      />
    </div>
  )
}

export default function DesignSystemPage() {
  const [modalOpen, setModalOpen] = useState(false)
  const [dsFilterPillActive, setDsFilterPillActive] = useState<string | null>(null)
  const [infoModalOpen, setInfoModalOpen] = useState(false)
  const [comingSoonOpen, setComingSoonOpen] = useState(false)
  const [receiveDialogOpen, setReceiveDialogOpen] = useState(false)
  // #4167: the Receive example's inline QR, generated the same way the dialog
  // generates its own (`ReceiveDialog.tsx`) — the showcase documents the real
  // pattern, not a stand-in box.
  const [dsReceiveQr, setDsReceiveQr] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    QRCode.toDataURL(sampleAddress, {
      margin: 1,
      width: 220,
      color: { dark: '#1A2140', light: '#FFFFFF' }, // QR encoder needs literal hex for module colours — design-lint-disable-line
    })
      .then((url) => {
        if (!cancelled) setDsReceiveQr(url)
      })
      .catch(() => {
        if (!cancelled) setDsReceiveQr(null)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const [panelOpen, setPanelOpen] = useState(false)
  // #4320: which settlement state the REAL detail panel (below the primitive's
  // slot demo) is mounted over — null while closed.
  const [dsSettlement, setDsSettlement] = useState<DsSettlementState | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [topModalOpen, setTopModalOpen] = useState(false)
  const [topModalTall, setTopModalTall] = useState(false)
  // #4562: the two footer shapes, side by side so the owner can pick one on the
  // PR. `singleScreenFooterOpen` is the shipped rule (right-aligned,
  // content-width); `multiScreenFooterOpen` is the alternative (DialogActions
  // everywhere).
  const [singleScreenFooterOpen, setSingleScreenFooterOpen] = useState(false)
  const [multiScreenFooterOpen, setMultiScreenFooterOpen] = useState(false)
  const [checkboxOn, setCheckboxOn] = useState(true)
  const [sampleAmount, setSampleAmount] = useState('')
  const [dsBudgetAmount, setDsBudgetAmount] = useState('')
  const [dsBudgetEndDays, setDsBudgetEndDays] = useState<number | null>(90)
  const [segmented, setSegmented] = useState<'light' | 'dark' | 'system'>('system')
  // #4096: the Tabs showcase is a controlled primitive (the caller owns the
  // value), and a ledger row's click stands in for the account page opening
  // TransactionDetailPanel — the section names which row "opened".
  const [dsTab, setDsTab] = useState<'overview' | 'agents' | 'activity'>('agents')
  const [dsLedgerOpened, setDsLedgerOpened] = useState<string | null>(null)
  const [dsSalesView, setDsSalesView] = useState<'spending' | 'revenue'>('revenue')
  // #4908: the freshness line's sample instant — four minutes before mount.
  const [dsReadAt] = useState(() => Date.now() - 4 * 60_000)
  const { toast } = useToast()

  return (
    <div className="mx-auto max-w-6xl space-y-10">
      <PageHeader
        eyebrow="Internal reference"
        title="Haven design system"
        subtitle="The source of truth for Haven UI. Compose what's here before inventing new visual treatments. A new pattern lands here first, in its own owner-approved slice; extracting a shape the product already ships lands here in the same PR."
        actions={
          <Button variant="ghost" size="sm" onClick={() => toast.info('Use shared primitives before adding a new pattern.')}>
            Show toast
          </Button>
        }
      />

      <Section
        title="How to use this page"
        description="Treat this as the contract for what a Haven screen looks and feels like. The workflow keeps the design language tight as the product grows."
      >
        <Card hover={false} className="p-5">
          <ol className="space-y-3 text-sm leading-relaxed text-[var(--v2-ink-2)]">
            <li>
              <span className="font-medium text-[var(--v2-ink)]">1. Look here first.</span> Before building a
              new screen or polishing an existing one, scan this page for the primitive, pattern, or domain
              component that fits. Most needs are covered.
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">2. Compose, don&apos;t reinvent.</span> Build
              your surface from <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">@/components/ui</code>
              {' '}and <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">@/components/haven</code>{' '}
              exports. If you find yourself duplicating markup that already exists, refactor toward the
              shared primitive.
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">3. New patterns first, extractions in the same PR.</span>{' '}
              A composition with no shipped instance and no entry here is a new pattern: it lands on this
              page first, in its own owner-approved design-system slice, before any page uses it. Extracting
              a shape the product already ships, on the diff that writes its second copy, stays in that same
              PR (Pattern Absorption). Reviewers gate this: a PR that introduces a new UI shape without an
              entry here should be sent back.
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">4. Mind the copy conventions.</span> See the
              Copy section near the bottom for the user-facing language rules (we say <em>account</em>, not
              <em> Safe</em>; sentence case for modal titles, etc.).
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">5. CI enforces this.</span> The design-lint
              gate (<code className="rounded bg-[var(--v2-surface)] px-1 text-xs">npm run design:lint -w packages/frontend</code>)
              {' '}fails a PR across two rule families. <em>Token rules</em> catch a bypassed token: raw Tailwind
              palette classes, hardcoded hex colours, or new{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">text-[10px]</code>/<code className="rounded bg-[var(--v2-surface)] px-1 text-xs">text-[11px]</code>. {/* prose mention, not a use — design-lint-disable-line */}
              {' '}<em>Structural rules</em> catch a re-hand-rolled component: a hand-rolled grey header band
              (use <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">Card.Header</code>), a raw table
              element (use the <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">Table</code> primitive),
              an inline SVG element (use <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">Icon</code>{' '}
              + a lucide glyph), or a hand-rolled address slice (use{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">&lt;Address&gt;</code>) — each exempts
              its own primitive's home file. Marketing/landing surfaces (brand, marketing, the landing page,
              how-it-works, developers and for-agents) are intentionally bespoke and exempt; the
              product app and this page stay fully gated. Existing debt lives in a shrink-only baseline
              (<code className="rounded bg-[var(--v2-surface)] px-1 text-xs">design-lint-baseline.json</code>) —
              counts may only go down. Route colours through{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">var(--v2-…)</code> tokens and reach
              for the shared primitive instead.
            </li>
          </ol>
        </Card>
      </Section>

      <Section
        title="Colour tokens"
        description="Semantic colours, defined in `globals.css` as CSS custom properties. Always reference via `var(--v2-…)` — never hardcode hex. Each base colour ships a `-soft` variant for fills."
      >
        <Card hover={false} className="p-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                name: '--v2-brand',
                soft: '--v2-brand-soft',
                use: 'Primary actions, links, brand identity.',
                swatch: 'border-brand/30 bg-[var(--v2-brand-soft)] text-[var(--v2-brand)]',
              },
              {
                name: '--v2-success',
                soft: '--v2-success-soft',
                use: 'Incoming payments, completed states, positive money movement.',
                swatch: 'border-success/30 bg-[var(--v2-success-soft)] text-[var(--v2-success)]',
              },
              {
                name: '--v2-debit',
                soft: '--v2-debit-soft',
                use: 'Outgoing payments, sent money. Sibling to success — never use for warnings.',
                swatch: 'border-debit/30 bg-[var(--v2-debit-soft)] text-[var(--v2-debit)]',
              },
              {
                name: '--v2-warning',
                soft: '--v2-warning-soft',
                use: 'Needs attention, paused states, soft caution. Not for irreversible actions.',
                swatch: 'border-warning/30 bg-[var(--v2-warning-soft)] text-[var(--v2-warning)]',
              },
              {
                name: '--v2-danger',
                soft: '--v2-danger-soft',
                use: 'Errors, failures, destructive confirmations (revoke / delete).',
                swatch: 'border-danger/30 bg-[var(--v2-danger-soft)] text-[var(--v2-danger)]',
              },
              {
                name: '--v2-ink / -2 / -3',
                soft: '—',
                use: 'Text hierarchy. -ink is primary, -ink-2 secondary, -ink-3 quietest.',
                swatch: 'border-[var(--v2-border)] bg-[var(--v2-bg)] text-[var(--v2-ink)]',
              },
            ].map((token) => (
              <div
                key={token.name}
                className="flex gap-3 rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-bg)] p-3"
              >
                <span
                  aria-hidden="true"
                  className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-[10px] border ${token.swatch}`}
                >
                  <Icon icon={Circle} className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="font-mono text-xs font-medium text-[var(--v2-ink)]">{token.name}</p>
                  <p className="font-mono text-xs text-[var(--v2-ink-3)]">{token.soft}</p>
                  <p className="mt-1 text-xs leading-snug text-[var(--v2-ink-2)]">{token.use}</p>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-4 text-xs leading-relaxed text-[var(--v2-ink-3)]">
            <span className="font-medium text-[var(--v2-ink-2)]">Money colour rule:</span>{' '}
            <span className="text-[var(--v2-success)]">incoming = success green</span>,{' '}
            <span className="text-[var(--v2-debit)]">outgoing = debit sky</span>,{' '}
            <span className="text-[var(--v2-danger)]">failed = danger red</span>. The direction icon carries
            the colour. Outgoing amount text stays neutral ink so the row reads calm — only the icon
            carries the signal.
          </p>
          <p className="mt-2 text-xs leading-relaxed text-[var(--v2-ink-3)]">
            <span className="font-medium text-[var(--v2-ink-2)]">Contrast guarantee:</span> every ink and
            semantic text token meets WCAG AA (≥4.5:1) on white, its own soft fill, and the tinted
            surfaces. Guarded by <code className="rounded bg-[var(--v2-surface)] px-1">token-contrast.test.ts</code> —
            change a token and the test tells you if it still clears the bar.
          </p>
          <div className="mt-4 border-t border-[var(--v2-border)] pt-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">
              Chain identity
            </p>
            <p className="mt-2 text-xs leading-relaxed text-[var(--v2-ink-2)]">
              <code className="rounded bg-[var(--v2-surface)] px-1">--v2-chain-*</code> tells networks
              apart (Base, testnet) in <code className="rounded bg-[var(--v2-surface)] px-1">NetworkPill</code>. These are{' '}
              <span className="font-medium text-[var(--v2-ink)]">identity</span> colours, deliberately outside the
              semantic rules — never reuse a chain colour for success/warning meaning, and never route money
              tone through them.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              {[
                { label: 'Base', dot: 'var(--v2-chain-base)' },
                { label: 'Testnet', dot: 'var(--v2-chain-testnet)' },
              ].map((chain) => (
                <span key={chain.label} className="inline-flex items-center gap-1.5 text-xs text-[var(--v2-ink-2)]">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: chain.dot }}
                  />
                  {chain.label}
                </span>
              ))}
            </div>
          </div>

          {/*
            Both palettes side by side (#2927). The swatch values come from
            lib/theme-tokens.ts, which is pinned to globals.css by test — the
            page renders the contract, it does not restate it.
          */}
          <div className="mt-6 border-t border-[var(--v2-border)] pt-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">
              Both palettes — light and dark (#2927)
            </p>
            <p className="mt-2 text-xs leading-relaxed text-[var(--v2-ink-2)]">
              Every colour token carries a light and a dark value in
              <code className="mx-1 rounded bg-[var(--v2-surface)] px-1">globals.css</code>
              — one <code className="rounded bg-[var(--v2-surface)] px-1">:root</code> light
              palette and two byte-identical dark re-declaration blocks (see the Dark mode
              rules below). The table is the whole colour contract; a designer checks a pair,
              the coupling gate checks that this table exists.
            </p>
            <div className="mt-4 overflow-x-auto">
              <Table className="min-w-[640px]">
                <Table.Head collapseWhenNarrow={false}>
                  <tr>
                    <Table.HeaderCell align="left">Token</Table.HeaderCell>
                    <Table.HeaderCell align="left">Light</Table.HeaderCell>
                    <Table.HeaderCell align="left">Dark</Table.HeaderCell>
                    <Table.HeaderCell align="left">Use</Table.HeaderCell>
                  </tr>
                </Table.Head>
                <Table.Body>
                  {THEME_TOKENS.map((token) => (
                    <tr key={token.name}>
                      <td className="px-4 py-2.5 align-top font-mono text-xs text-[var(--v2-ink)]">
                        --v2-{token.name}
                      </td>
                      <td className="px-4 py-2.5 align-top">
                        <span className="inline-flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="inline-block h-4 w-4 rounded border border-[var(--v2-border)]"
                            style={{ backgroundColor: token.light }}
                          />
                          <span className="v2-tabular text-xs text-[var(--v2-ink-3)]">{token.light}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5 align-top">
                        <span className="inline-flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="inline-block h-4 w-4 rounded border border-[var(--v2-border)]"
                            style={{ backgroundColor: token.dark }}
                          />
                          <span className="v2-tabular text-xs text-[var(--v2-ink-3)]">{token.dark}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5 align-top text-xs text-[var(--v2-ink-2)]">
                        {TOKEN_USE[token.name] ?? '—'}
                      </td>
                    </tr>
                  ))}
                </Table.Body>
              </Table>
            </div>

            <p className="mt-6 text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">
              Measured contrast — ink on ground, both themes
            </p>
            <div className="mt-3 overflow-x-auto">
              <Table className="min-w-[520px]">
                <Table.Head collapseWhenNarrow={false}>
                  <tr>
                    <Table.HeaderCell align="left">Pair</Table.HeaderCell>
                    <Table.HeaderCell align="left">Light</Table.HeaderCell>
                    <Table.HeaderCell align="left">Dark</Table.HeaderCell>
                    <Table.HeaderCell align="left">Minimum</Table.HeaderCell>
                  </tr>
                </Table.Head>
                <Table.Body>
                  {CONTRAST_ROWS_BY_PAIR.map(({ fg, bg, min, light, dark }) => (
                    <tr key={`${fg}-${bg}`}>
                      <td className="px-4 py-2.5 align-top font-mono text-xs text-[var(--v2-ink)]">
                        {fg} on {bg}
                      </td>
                      {/* amount-format: a WCAG contrast ratio (light theme), not money */}
                      <td className="px-4 py-2.5 align-top v2-tabular text-xs text-[var(--v2-ink-2)]">{light.toFixed(2)}:1</td>
                      {/* amount-format: a WCAG contrast ratio (dark theme), not money */}
                      <td className="px-4 py-2.5 align-top v2-tabular text-xs text-[var(--v2-ink-2)]">{dark.toFixed(2)}:1</td>
                      <td className="px-4 py-2.5 align-top v2-tabular text-xs text-[var(--v2-ink-3)]">≥ {min}:1</td>
                    </tr>
                  ))}
                </Table.Body>
              </Table>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-[var(--v2-ink-3)]">
              Ratios are computed from the same token table
              (<code className="rounded bg-[var(--v2-surface)] px-1">lib/theme-tokens.ts</code>) by{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">scripts/contrast-check.mjs</code>, which the unit
              suite runs against the real CSS — change a token and the suite tells you what moved.
            </p>
          </div>

          {/*
            The dark-mode rules (#2925 epic), stated once here so a designer
            reads the WHY beside the palettes that follow them.
          */}
          <div className="mt-6 border-t border-[var(--v2-border)] pt-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">
              Dark mode
            </p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-[var(--v2-ink-2)]">
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Not pure black.</span> The dark
                {/* design-lint-disable-line — the epic's literal band values, quoted on purpose */}
                ground is a deep, slightly cool neutral (in the <code className="rounded bg-[var(--v2-surface)] px-1">#0f1219–#14171c</code> band,
                hue-biased toward brand indigo).
              </li>
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Elevation lightens.</span> Surfaces
                step lighter as they rise (bg, then surface, then surface-2);
                dark UIs elevate by lightening, not by shadow, and borders sit lighter than the
                surface they divide.
              </li>
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Contrast is measured.</span> Every
                ink-on-ground pair ≥ 4.5:1 and every soft-tint pair ≥ 3:1 in BOTH themes —
                enforced by <code className="rounded bg-[var(--v2-surface)] px-1">scripts/contrast-check.mjs</code>, not eyeballed.
              </li>
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Brand is re-tuned, not inverted.</span>{' '}
                {/* design-lint-disable-line — the failing light value, quoted on purpose */}
                <code className="rounded bg-[var(--v2-surface)] px-1">#4f46e5</code> is ~3.9:1 on a dark ground, so dark
                brand is lightened and desaturated — and <code className="rounded bg-[var(--v2-surface)] px-1">ink-on-brand</code> flips
                to the deep ink. The <code className="rounded bg-[var(--v2-surface)] px-1">-soft</code> tints are redefined as deep
                washes, never inverted (an inverted light tint goes muddy).
              </li>
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Content keeps its own colours.</span>{' '}
                Code blocks are not inverted; images and receipts stay as authored.
              </li>
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Native controls follow.</span>{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">color-scheme</code> is declared in all three palette blocks
                so form controls, scrollbars and the date picker match the active palette.
              </li>
              <li>
                <span className="font-medium text-[var(--v2-ink)]">Three states, one storage key.</span>{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">haven.theme</code> carries{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">light | dark | system</code> device-local. <code className="rounded bg-[var(--v2-surface)] px-1">system</code>{' '}
                stamps nothing and the OS decides; explicit choices set{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">data-theme</code>, which beats the OS in both directions.
                A no-flash inline script stamps the attribute before first paint.
              </li>
            </ul>
          </div>
        </Card>
      </Section>

      <Section
        title="Typography"
        description="The type ramp lives in @haven_ai/ui/type.css as v2-text-* utility classes (size + leading + weight + tracking in one class). Rule: page and section headings go through the ramp; within components, body copy uses Tailwind's text-sm and metadata uses text-xs — those two map to the ramp's body and meta steps. Ad-hoc pixel sizes (text-[Npx]) are off-system; the design-lint gate blocks new ones."
      >
        <Card hover={false} className="space-y-4 p-5">
          {[
            { cls: 'v2-text-display', label: 'v2-text-display · 40/48 — hero numbers (dashboard balance)' },
            { cls: 'v2-text-h1', label: 'v2-text-h1 · 28/34 — page titles (PageHeader)' },
            { cls: 'v2-text-h2', label: 'v2-text-h2 · 20/28 — section titles' },
            { cls: 'v2-text-h3', label: 'v2-text-h3 · 16/24 — card titles' },
            { cls: 'v2-text-body', label: 'v2-text-body · 14/22 — body copy (= text-sm)' },
            { cls: 'v2-text-meta', label: 'v2-text-meta · 12/18 — metadata, captions (= text-xs)' },
          ].map((t) => (
            <div key={t.cls} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <span className={`${t.cls} text-[var(--v2-ink)]`}>Pay 50 USDC</span>
              <span className="text-xs text-[var(--v2-ink-3)]">{t.label}</span>
            </div>
          ))}
        </Card>
      </Section>

      <Section
        title="Spacing & radius"
        description="The implicit scale, made explicit. Radius: cards and inner tiles are 10px (rounded-[10px]); marketing heroes 24px; buttons, inputs and selects rounded-md; badges/pills rounded-full. Card padding: p-5 default, p-6 for page-level section cards (Card.Header uses px-5 py-4 / spacious px-6 py-5). Vertical rhythm: space-y-10 between page sections, gap-4/gap-5 inside grids, mt-2 title to body, mt-4/mt-5 body to action."
      >
        <Card hover={false} className="p-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-surface)] p-5 text-center">
              <p className="text-sm font-medium text-[var(--v2-ink)]">rounded-[10px]</p>
              <p className="mt-1 text-xs text-[var(--v2-ink-3)]">cards, tiles, tables</p>
            </div>
            <div className="rounded-md border border-[var(--v2-border)] bg-[var(--v2-surface)] p-5 text-center">
              <p className="text-sm font-medium text-[var(--v2-ink)]">rounded-md</p>
              <p className="mt-1 text-xs text-[var(--v2-ink-3)]">buttons, inputs, selects</p>
            </div>
            <div className="rounded-full border border-[var(--v2-border)] bg-[var(--v2-surface)] p-5 text-center">
              <p className="text-sm font-medium text-[var(--v2-ink)]">rounded-full</p>
              <p className="mt-1 text-xs text-[var(--v2-ink-3)]">badges, pills, icon halos</p>
            </div>
          </div>
        </Card>
      </Section>

      <Section
        title="Icons"
        description="One icon family, one weight. Every UI icon is a lucide-react glyph rendered through the shared `Icon` wrapper (`@/components/ui/Icon`) — stroke 1.5, decorative by default (`aria-hidden`), sized via className. Never inline a raw SVG element; the only exemptions are brand marks in `components/brand` and marketing pages."
      >
        <Card hover={false} className="p-5">
          <div className="flex flex-wrap items-center gap-5">
            {[
              { icon: Bot, name: 'Bot' },
              { icon: ArrowDown, name: 'ArrowDown' },
              { icon: ArrowUp, name: 'ArrowUp' },
              { icon: Check, name: 'Check' },
              { icon: X, name: 'X' },
              { icon: Info, name: 'Info' },
              { icon: TriangleAlert, name: 'TriangleAlert' },
              { icon: EllipsisVertical, name: 'EllipsisVertical' },
            ].map((entry) => (
              <div key={entry.name} className="flex flex-col items-center gap-1.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-bg)] text-[var(--v2-ink-2)]">
                  <Icon icon={entry.icon} className="h-4 w-4" />
                </span>
                <p className="font-mono text-xs text-[var(--v2-ink-3)]">{entry.name}</p>
              </div>
            ))}
          </div>
          <ul className="mt-4 space-y-1.5 text-xs leading-relaxed text-[var(--v2-ink-2)]">
            <li>
              <span className="font-medium text-[var(--v2-ink)]">Usage:</span>{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">{'<Icon icon={Check} className="h-4 w-4" />'}</code>{' '}
              — size with className (or the numeric <code className="rounded bg-[var(--v2-surface)] px-1">size</code> prop
              where a pixel value is passed through), colour with a text token on the icon or its parent.
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">Stroke:</span> 1.5 everywhere. Overriding{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">strokeWidth</code> requires a comment at the call
              site explaining why (e.g. a large empty-state hero that reads too heavy at 1.5).
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">Accessibility:</span> icons are decorative by default.
              Pass <code className="rounded bg-[var(--v2-surface)] px-1">label</code> only when the icon is the sole
              carrier of meaning and the surrounding control has no <code className="rounded bg-[var(--v2-surface)] px-1">aria-label</code>.
            </li>
            <li>
              <span className="font-medium text-[var(--v2-ink)]">Adding a glyph:</span> pick the closest lucide icon —
              do not draw a custom SVG. If a concept genuinely has no lucide glyph, raise it in the PR rather than
              inlining markup.
            </li>
          </ul>
        </Card>
      </Section>

      <Section
        title="Primitives"
        description="Core controls use the v2 token system from globals.css and the shared UI components."
      >
        <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Buttons and badges</h3>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button>Primary</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="tertiary">Tertiary</Button>
              <Button variant="danger">Danger</Button>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button size="sm" variant="ghost">Small</Button>
              <Button size="md" variant="ghost">Medium</Button>
              <Button size="lg" variant="ghost">Large</Button>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              Sizes paint at 36 / 40 / 44px. Small and medium carry an invisible
              44px-tall tap target that reaches past their painted edge, so a compact
              button in a row list stays comfortable to hit on a phone without
              loosening the layout around it. The target grows vertically only —
              widening it would let a button steal taps from its neighbour in a tight
              toolbar.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button variant="tertiary" disabled aria-busy>
                Preparing…
              </Button>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              There is no spinner and no <code className="rounded bg-[var(--v2-surface)] px-1">loading</code> prop. An action in
              flight disables its button and swaps the label to{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">Verbing…</code> — Preparing, Sending, Pausing — with{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">aria-busy</code> set so the state is exposed, not merely
              painted. <code className="rounded bg-[var(--v2-surface)] px-1">aria-busy</code> exposes; it does not announce: a
              disabled button is not focusable, so anything the user must be
              told goes in a <code className="rounded bg-[var(--v2-surface)] px-1">role=&quot;alert&quot;</code> or{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">role=&quot;status&quot;</code> node instead.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">Received</StatusBadge>
              <StatusBadge tone="warning">Needs attention</StatusBadge>
              <StatusBadge tone="danger">Failed</StatusBadge>
              <StatusBadge tone="brand">Connected</StatusBadge>
              <StatusBadge>Draft</StatusBadge>
            </div>
          </Card>

          <Card hover={false} className="p-5" data-testid="ds-label-chips">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Agent label chips</h3>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              <code className="rounded bg-[var(--v2-surface)] px-1">LabelChip</code> is the pill
              an agent renders for each label the user has given it (#3167) —{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">LabelChipRow</code> caps the
              row at three chips and folds the rest into a +N counter. Colours are the four
              palette names the label API accepts, each mapped to a v2 soft-tint pair so the
              chips flip with dark mode like every other tinted surface. A label is
              categorisation the user owns: it never borrows the warning or danger tints,
              and it never reads as a status.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'l1', name: 'prod', color: 'brand', created_at: '2026-01-01T00:00:00Z' },
                  { id: 'l2', name: 'finance', color: 'debit', created_at: '2026-01-01T00:00:00Z' },
                  { id: 'l3', name: 'experimental', color: 'success', created_at: '2026-01-01T00:00:00Z' },
                  { id: 'l4', name: 'test-agents', color: 'neutral', created_at: '2026-01-01T00:00:00Z' },
                ] as const
              ).map((l) => (
                <LabelChip key={l.id} label={l} />
              ))}
            </div>
            <div className="mt-3" data-testid="ds-label-chip-row">
              <LabelChipRow labels={[
                { id: 'l1', name: 'prod', color: 'brand', created_at: '2026-01-01T00:00:00Z' },
                { id: 'l2', name: 'finance', color: 'debit', created_at: '2026-01-01T00:00:00Z' },
                { id: 'l3', name: 'experimental', color: 'success', created_at: '2026-01-01T00:00:00Z' },
                { id: 'l4', name: 'test-agents', color: 'neutral', created_at: '2026-01-01T00:00:00Z' },
                { id: 'l5', name: 'recurring', color: 'neutral', created_at: '2026-01-01T00:00:00Z' },
              ]} />
            </div>
            <div className="mt-4" data-testid="ds-label-option-row">
              <p className="mb-2 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
                <code className="rounded bg-[var(--v2-surface)] px-1">LabelOptionRow</code> is the
                picker line the tag editor and the label manager render — the shared{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">Checkbox</code> owns the row,
                the chip rides in as its label node, so a picker row reads exactly like the chip
                the agent will carry.
              </p>
              <LabelOptionRow
                label={{ id: 'l1', name: 'prod', color: 'brand', created_at: '2026-01-01T00:00:00Z' }}
                checked
                onToggle={() => {}}
              />
            </div>
          </Card>

          <Card hover={false} className="p-5" data-testid="ds-balance-freshness">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Balance freshness</h3>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              <code className="rounded bg-[var(--v2-surface)] px-1">BalanceFreshnessIndicator</code>{' '}
              marks a balance that could not be read from the chain right now (#3295). Haven shows
              the last figure it actually saw, quietly labelled with how old it is — a timestamp,
              not an alarm — and says &ldquo;Unavailable&rdquo; only when no balance has ever been
              read. A fresh balance renders no indicator at all. The amber is the same caution tint
              as every other &ldquo;worth knowing, not urgent&rdquo; surface; the figure it sits
              beside stays in the normal ink so the value itself never reads as broken.
            </p>
            <div className="mt-4 space-y-2">
              <div className="flex items-center gap-3">
                <span className="v2-tabular text-lg font-semibold text-[var(--v2-ink)]">1 337,00 kr</span>
                <BalanceFreshnessIndicator
                  freshness={{ status: 'stale', asOf: new Date(Date.now() - 5 * 60_000).toISOString() }}
                />
              </div>
              <div className="flex items-center gap-3">
                <span className="text-sm text-[var(--v2-ink-2)]">USDC 2.50</span>
                <BalanceFreshnessIndicator freshness={{ status: 'unavailable' }} size="compact" />
              </div>
            </div>
            <p className="mt-4 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              <code className="rounded bg-[var(--v2-surface)] px-1">WhenBalanceDegraded</code>{' '}
              attaches extra content to a degraded figure without each call site
              branching on the marker — its children render only when a freshness
              marker is present.
            </p>
            <div className="mt-3">
              <WhenBalanceDegraded
                freshness={{ status: 'stale', asOf: new Date(Date.now() - 45 * 60_000).toISOString() }}
              >
                <p className="text-xs text-[var(--v2-ink-3)]">
                  Shown only while the balance is degraded.
                </p>
              </WhenBalanceDegraded>
            </div>
          </Card>

          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Segmented control</h3>
            <div data-testid="ds-segmented-control" className="mt-4 flex flex-wrap items-center gap-3">
              <SegmentedControl
                ariaLabel="Theme"
                value={segmented}
                onChange={setSegmented}
                options={[
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                  { value: 'system', label: 'System' },
                ]}
              />
              <SegmentedControl
                ariaLabel="Disabled example"
                value="usd"
                onChange={() => {}}
                disabled
                options={[
                  { value: 'usd', label: '$ USD' },
                  { value: 'eur', label: '€ EUR' },
                ]}
              />
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              The canonical choose-one-of-two-or-three toggle
              (<code className="rounded bg-[var(--v2-surface)] px-1">ui/SegmentedControl</code>, promoted
              in #2927 from its second and third call sites — Settings currency and theme, and
              connect-agent&apos;s credential format). Semantics are RADIO, not buttons:{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">role=&quot;radiogroup&quot;</code> with{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">aria-checked</code> options, because the
              choices are mutually exclusive. The group carries <code className="rounded bg-[var(--v2-surface)] px-1">aria-label</code>{' '}
              so a screen reader names the question first; options are real buttons, so keyboard
              works without extra wiring. The group is an outlined, divided control — a 1px border
              around content-width segments with hairline dividers, no tinted track. The selected
              option is brand ink on brand-soft at semibold with no outline (5.62:1 light / 6.63:1
              dark, text), so selection rides on the fill, the ink, the weight step and
              <code className="rounded bg-[var(--v2-surface)] px-1">aria-checked</code>; every
              option&rsquo;s hit area is 44px tall while it paints 32px (#4056, the same mechanism as
              Button). Never hand-roll a second control of this shape.
            </p>
          </Card>

          {/* #4096: the Tabs primitive — the first tab shape the design system
              owns, shown controlled exactly as the account page drives it. */}
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Tabs</h3>
            <div className="mt-4">
              <Tabs
                ariaLabel="Account"
                value={dsTab}
                onChange={setDsTab}
                tabs={[
                  { value: 'overview', label: 'Overview' },
                  { value: 'agents', label: 'Agents', count: 2 },
                  { value: 'activity', label: 'Activity', warningDot: true },
                ]}
              />
              <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
                Selected: {dsTab} — the caller owns the value; the primitive re-renders nothing on
                its own.
              </p>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              The switch between views of one surface
              (<code className="rounded bg-[var(--v2-surface)] px-1">ui/Tabs</code>, in{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">@haven_ai/ui</code> since #4096).
              Semantics follow the WAI-ARIA tabs pattern:
              <code className="rounded bg-[var(--v2-surface)] px-1">role=&quot;tablist&quot;</code> of
              real buttons with <code className="rounded bg-[var(--v2-surface)] px-1">aria-selected</code>;
              a roving tabindex leaves only the selected tab in the Tab order, so Tab leaves the
              list, and the arrow keys move selection WITH focus, wrapping at both ends (Home and
              End jump). The primitive is CONTROLLED — <code className="rounded bg-[var(--v2-surface)] px-1">value</code> /{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">onChange</code> — and knows
              nothing about URLs: the ops console consumes the same package, so the page owns its{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">?tab=</code> param. The selected
              tab carries a 2px brand underline that overlaps the list&rsquo;s 1px border, reading as
              one continuous rule; every tab&rsquo;s hit area extends to 44px vertically (the same
              transparent-pseudo-element mechanism as SegmentedControl) while it paints 36px. An
              optional muted <code className="rounded bg-[var(--v2-surface)] px-1">count</code> rides
              beside the label, and an optional amber warning dot marks a view that needs the user —
              decorative to the eye, named to the ear through its screen-reader text. The account
              page&rsquo;s Overview / Agents / Activity sections (#4093) are the first consumer.
            </p>
          </Card>

          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Stat tile</h3>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <StatTile
                label="Spent"
                value="$324.75"
                polarity="neutral"
                delta={15.9}
                deltaCaption="vs previous 30 days"
                footnote="based on 5 payments"
              />
              <StatTile
                label="Refused"
                value="2"
                polarity="higher-is-bad"
                delta={100}
                deltaCaption="vs previous 30 days"
                footnote="2 refused payments · across 3 attempts · $3.00 attempted"
                hint={
                  <Tooltip label="Price-cap refusals in your agent's runtime are not recorded." side="bottom">
                    <span tabIndex={0} role="button" aria-label="What the refused count records">
                      <Icon icon={Info} className="h-3.5 w-3.5" />
                    </span>
                  </Tooltip>
                }
              />
              <StatTile
                label="Budget used"
                value="1/2"
                polarity="higher-is-warning"
                footnote="1 of 2 agents above 75% of their period budget"
              />
              <StatTile label="Fees paid to Haven" value="No fees yet" polarity="neutral" footnote="Haven is not charging fees. Haven sponsored 7 operations' gas." />
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              The figure with the sentence under it (<code className="rounded bg-[var(--v2-surface)] px-1">ui/StatTile</code>,
              #2947): the four numbers the Analytics page answers with, so the fourth cannot drift from the first in
              size, rhythm, or what its colour MEANS. A delta chip is a judgement, and the caller does not hand the
              tile a tone — it declares what a <em>rising</em> value of that figure means via{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">polarity</code>: more refusals is worse
              (<code className="rounded bg-[var(--v2-surface)] px-1">higher-is-bad</code>, so an increase is the danger
              tone), spend and fees are activity rather than loss (<code className="rounded bg-[var(--v2-surface)] px-1">neutral</code>,
              so neither direction is news), and a nearly-spent budget is the condition worth warning about
              (<code className="rounded bg-[var(--v2-surface)] px-1">higher-is-warning</code>). A flat delta is neutral
              under every reading. The rule that makes the whole thing checkable is that <em>the value never carries
              colour</em>: the figure is ink in every state, because a reading that goes red with volume stops being a
              reading. The judgement belongs to the chip alone. A delta without a{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">polarity</code> throws — there is no safe default
              for a judgement. Values arrive already formatted, from the endpoint's own numeric strings; the tile does
              not convert money.
            </p>
          </Card>

          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Theme toggle</h3>
            <div className="mt-3 rounded-lg border border-[var(--v2-border)] p-2">
              <ThemeToggle />
              <span className="sr-only">The row shown outside the sidebar footer it lives in</span>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              The one-gesture theme control, the quick half
              (<code className="rounded bg-[var(--v2-surface)] px-1">ui/ThemeToggle</code>,
              shown here outside the desktop rail&rsquo;s footer it lives in —
              Settings and, below lg, the More sheet keep the three explicit choices). The glyph
              answers what you are
              (<code className="rounded bg-[var(--v2-surface)] px-1">Sun</code> in light,{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">Moon</code> in dark;
              the quick toggle has no system step — that choice lives in Settings and the
              phone More sheet); the
              name answers where you are going
              (&quot;Theme: dark. Switch to light&quot;), because a control whose label is only
              its current state cannot be predicted. The swap cross-fades under{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">prefers-reduced-motion:
              no-preference</code> and snaps otherwise, and the visible label is a prefix
              of the name, so the label sits in the name. There is one rendering since
              #4029: the icon variant that lived in the top bar's right cluster was
              deleted with the bar, so the rail footer&rsquo;s row is the desktop&rsquo;s only
              theme control (below lg the More sheet carries the three-way one, #4053)
              and the primitive takes no variant prop at all. Never hand-roll a second
              control of this shape.
            </p>
          </Card>

          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Inputs, feedback, and modal</h3>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-[var(--v2-ink-3)]">
                Amount
                <Input
                  className="mt-1 v2-tabular"
                  placeholder="0.00"
                  value={sampleAmount}
                  onChange={(event) => setSampleAmount(event.target.value)}
                  rightAction={<MaxButton onClick={() => setSampleAmount('250.00')} />}
                  helperText="Use Max when the full balance should be sent."
                />
              </label>
              <label className="block text-xs font-medium text-[var(--v2-ink-3)]">
                Recipient address
                <Input
                  className="mt-1 font-mono"
                  defaultValue=""
                  placeholder="0x..."
                  rightAction={<PasteButton onPaste={() => toast.success('Address pasted')} />}
                  invalid
                  helperText="Paste a valid wallet address."
                />
              </label>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Tooltip label={sampleAddress} mono>
                <button
                  type="button"
                  className="rounded font-mono text-xs text-[var(--v2-ink-2)] underline decoration-[var(--v2-border-strong)] underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80"
                >
                  0x8f4F...a6f4
                </button>
              </Tooltip>
              <Button variant="ghost" size="sm" onClick={() => setModalOpen(true)}>
                Open modal
              </Button>
              <Button size="sm" onClick={() => toast.success('Address copied')}>
                Copy feedback
              </Button>
            </div>
            <div className="mt-4 space-y-1.5">
              <Input invalid aria-describedby="sample-inline-alert" placeholder="https://your-service.example/pay" />
              <InlineAlert id="sample-inline-alert">
                Enter a valid https URL for your service.
              </InlineAlert>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--v2-ink-3)]">
              Use <code className="rounded bg-[var(--v2-surface)] px-1">InlineAlert</code> for a short
              field- or dialog-level failure. It owns the alert role and danger text; the surrounding
              field or content stack owns spacing. Use a dedicated panel or toast for larger failed states.
            </p>
          </Card>

          <Card hover={false} className="p-5" data-testid="ds-link-chips">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Account link pills</h3>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              <code className="rounded bg-[var(--v2-surface)] px-1">LinkChip</code> is an outline
              navigation pill (#4472): a <code className="rounded bg-[var(--v2-surface)] px-1">rounded-full</code>{' '}
              link with a trailing lucide arrow, used where a row points at an object. It is the one
              pill that navigates — <code className="rounded bg-[var(--v2-surface)] px-1">LabelChip</code>{' '}
              is a filled categorisation pill and never a control,{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">FilterPill</code> and the
              ListToolbar chips are filter toggles, and{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">AccountingBadge</code> wraps a
              filled <em>status</em> badge. It takes only{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">href</code> and its label, so the
              accessible name is exactly the visible text.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <LinkChip href="/accounts/ds-1?tab=security">My account</LinkChip>
              <LinkChip href="/accounts/ds-2?tab=security">Reserve (4024)</LinkChip>
              <LinkChip href="/accounts/ds-3?tab=security">Operations (Base Sepolia)</LinkChip>
            </div>
            <p className="mt-4 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              In Settings, on the Security tab, the pills sit in a wrapping row
              under the signer&rsquo;s label, and a passkey whose credential this device holds carries
              a neutral <code className="rounded bg-[var(--v2-surface)] px-1">StatusBadge</code> beside
              that label:
            </p>
            <div className="mt-3 rounded-md border border-[var(--v2-border)] px-4 py-3">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-[var(--v2-ink)]">
                <span>Passkey · added 9 October 2026</span>
                <StatusBadge tone="neutral">This device</StatusBadge>
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <LinkChip href="/accounts/ds-1?tab=security">My account</LinkChip>
                <LinkChip href="/accounts/ds-2?tab=security">Reserve (4024)</LinkChip>
              </div>
            </div>
          </Card>
          {/* #4639: its own card, last in the grid, so adding it moves no
              earlier sample (the /design-system clips are fold-positioned).
              `self-start`: it does not stretch to its grid row's height. */}
          <Card hover={false} className="self-start p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Icons on buttons</h3>
            <div className="mt-4 flex flex-wrap items-center gap-3" data-testid="ds-button-icons">
              <Button leadingIcon={Plus}>New account</Button>
              <Button leadingIcon={ArrowUp}>Send</Button>
              <Button variant="ghost" leadingIcon={ArrowDown}>Receive</Button>
              <Button variant="ghost" size="sm" leadingIcon={Clipboard}>Copy setup prompt</Button>
              <Button variant="ghost" size="sm" leadingIcon={Download}>Export CSV</Button>
              <Button variant="tertiary" size="sm" href="https://sepolia.basescan.org" target="_blank" rel="noopener noreferrer" trailingIcon={ExternalLink}>View on explorer</Button>
              <Button variant="ghost" trailingIcon>Continue</Button>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              An icon names the kind of action: Plus to create, the direction marks
              for money out and in, Clipboard to copy, Download to export, and a
              trailing ExternalLink or forward arrow. One icon per button, never on
              Cancel, Back, Close, Save, Approve or a dialog&apos;s confirm.
            </p>
          </Card>
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <Card hover={false} className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">Flat (default)</p>
            <p className="mt-2 text-sm font-semibold text-[var(--v2-ink)]">Standard card</p>
            <p className="mt-1 text-xs text-[var(--v2-ink-3)]">
              The default. One page can have many flat cards. Hover lift on interactive variants.
            </p>
          </Card>

          <Card hover={false} elevation="anchor" className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-brand)]">Anchor</p>
            <p className="mt-2 text-sm font-semibold text-[var(--v2-ink)]">Secondary focal point</p>
            <p className="mt-1 text-xs text-[var(--v2-ink-3)]">
              Use for the second-most-important surface on a page (the sweep page&rsquo;s How to recover card). Cooler off-white background, brand-tinted hairline.
            </p>
          </Card>

          <Card hover={false} elevation="raised" className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">Raised</p>
            <p className="mt-2 text-3xl font-semibold tracking-tight text-[var(--v2-ink)] v2-tabular">
              $4,280.35
            </p>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              The single page hero (balance, total). Hover lift suppressed — it's already prominent.
            </p>
          </Card>
        </div>
      </Section>

      <Section
        title="Surface hierarchy — no nested filled cards"
        description="One tinted surface per surface tier. Don't reach for a grey inner wrapper to 'group' siblings inside a Card — use Card.Section (white-on-white hairline) or Card.Section divided (row list). Tinted surfaces are reserved for callouts, table headers, day bands on day-grouped lists, anchor cards, chips, code blocks, and overlay surfaces."
      >
        <div className="grid gap-5 lg:grid-cols-2">
          {/* ❌ Anti-pattern */}
          <div>
            <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--v2-danger)]">
              <span aria-hidden="true">❌</span> Avoid — grey card inside white card
            </p>
            <Card hover={false} className="p-5">
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Agent access</h3>
              <p className="mt-1 text-xs text-[var(--v2-ink-3)]">
                Connected agents can request payments from this wallet.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {[
                  { name: 'Research assistant', budget: '250 USDC per day' },
                  { name: 'Travel planner', budget: '0.10 ETH per day' },
                ].map((agent) => (
                  <div
                    key={agent.name}
                    className="rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-surface)] px-4 py-3"
                  >
                    <p className="text-sm font-medium text-[var(--v2-ink)]">{agent.name}</p>
                    <p className="mt-1 text-xs text-[var(--v2-ink-3)]">{agent.budget}</p>
                  </div>
                ))}
              </div>
            </Card>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              Two competing surface tiers, repeated boilerplate, and the inner tiles fight the card's lift. Replace with a row list.
            </p>
          </div>

          {/* ✅ Recommended */}
          <div>
            <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--v2-success)]">
              <span aria-hidden="true">✅</span> Use — Card.Section divided + Row
            </p>
            <Card hover={false}>
              <div className="px-5 pt-5">
                <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Agent access</h3>
                <p className="mt-1 pb-5 text-xs text-[var(--v2-ink-3)]">
                  Connected agents can request payments from this wallet.
                </p>
              </div>
              <Card.Section divided>
                <Row
                  title="Research assistant"
                  subtitle="250 USDC per day"
                  trailing={<StatusBadge tone="brand">Connected</StatusBadge>}
                  href="#"
                />
                <Row
                  title="Travel planner"
                  subtitle="0.10 ETH per day"
                  trailing={<StatusBadge tone="warning">Paused</StatusBadge>}
                  href="#"
                />
              </Card.Section>
            </Card>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              One surface tier. Dividers do the grouping work, chips and pills stay tinted as inline tokens.
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="Layering — the z-index scale"
        description="Every stacking layer has a named token in globals.css. Reach for a token, never a fresh number: two independently chosen values (a z-[100] top bar over a z-[60] navigation toggle) left the mobile sidebar toggle painted and hit-tested under the top bar on every authenticated route, and a third ad-hoc number is how that recurs. Tiers are spaced by 10 so a genuinely new layer lands between two without renumbering."
      >
        {/* `collapseWhenNarrow={false}` + `overflow-x-auto`: Table.Head hides
            the header while the container is narrow on the assumption that
            those rows carry their own labels. These rows are a bare token, a bare integer and a
            description — nothing self-labelling — so at 390px the table would
            otherwise open on "--v2-z-content / 10 / …" with no way to tell
            which column is which. This is exactly the case the primitive's own
            docstring names, and it is paired with the horizontal scroll that
            docstring asks for. The primitive's inline-size container sits
            between the wrapper and this deliberately `min-w-[560px]` table
            and does NOT defeat the scroll — measured at 390px: the table
            still lays out at 560px, the wrapper still reports scrollWidth
            560 / clientWidth 340, and scrollLeft reaches 220 (#1999). */}
        <Card hover={false} className="overflow-hidden">
          <div className="overflow-x-auto">
          <Table className="min-w-[560px]">
            <Table.Head collapseWhenNarrow={false}>
              <tr>
                <Table.HeaderCell align="left">Token</Table.HeaderCell>
                <Table.HeaderCell align="left">Value</Table.HeaderCell>
                <Table.HeaderCell align="left">What lives here</Table.HeaderCell>
              </tr>
            </Table.Head>
            <Table.Body>
              {[
                ['--v2-z-content', '10', 'In-flow overlaps: badges, gradient washes'],
                ['--v2-z-sticky', '20', 'Sticky table headers'],
                ['--v2-z-chrome', '100', 'App chrome — no consumer; the anchor the nav tiers are ordered against'],
                ['--v2-z-tab-bar', '105', 'The bottom tab bar (#2731) — the shell’s only bar'],
                ['--v2-z-chrome-popover', '110', 'Popovers anchored in the chrome (notifications, wallet, user menu)'],
                ['--v2-z-nav-scrim', '130', 'The phone More sheet’s scrim'],
                ['--v2-z-nav-drawer', '140', 'The phone More sheet itself'],
                ['--v2-z-nav-toggle', '150', 'No consumer since More moved into the tab bar — ordering anchor'],
                ['--v2-z-modal', '200', 'Modal, SidePanel'],
                ['--v2-z-tooltip', '210', 'Tooltip'],
                ['--v2-z-panel', '250', 'AgentPanel'],
                ['--v2-z-toast', '9999', 'Toast, and the skip-to-content link'],
              ].map(([token, value, what]) => (
                <tr key={token}>
                  <td className="px-4 py-2.5 align-top">
                    <code className="rounded bg-[var(--v2-surface)] px-1 text-xs text-[var(--v2-ink)]">{token}</code>
                  </td>
                  <td className="px-4 py-2.5 align-top text-sm text-[var(--v2-ink-2)] v2-tabular">{value}</td>
                  <td className="px-4 py-2.5 align-top text-sm text-[var(--v2-ink-2)]">{what}</td>
                </tr>
              ))}
            </Table.Body>
          </Table>
          </div>
        </Card>
        <Card hover={false} className="p-5">
          <h3 className="text-sm font-semibold text-[var(--v2-ink)]">
            The rule the numbers encode
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-[var(--v2-ink-2)]">
            The mobile navigation overlay outranks the app chrome, and modals outrank the
            navigation. That direction is not arbitrary: let the chrome win and the navigation is
            covered and its control cannot be tapped at all — #1749, a header and a toggle given
            numbers independently. The open More sheet covers the floating tab bar by rank: its
            scrim and card out-rank the bar, the scrim shades to the viewport bottom, and the
            sheet closes itself with its own ✕ (#4058). Modals sit above both, because a dialog
            opened from a nav link has to cover the sheet.
          </p>
          <p className="mt-3 text-sm leading-relaxed text-[var(--v2-ink-2)]">
            Adding a layer means picking the tier it belongs to, not picking a number. If none of
            the tiers fits, add one to the scale here first — a raw{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">z-[…]</code> in a shell
            component is the failure this table exists to prevent.
          </p>
        </Card>
      </Section>

      <Section
        title="Safe areas — the notch and the home indicator"
        description="The four --v2-safe-* tokens carry the iOS insets. What matters on this page is the one structural rule they imply: nothing that spans a safe-area band may carry a backdrop-filter."
      >
        <Card hover={false} className="p-5">
          <h3 className="text-sm font-semibold text-[var(--v2-ink)]">
            Safe areas — <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">SafeAreaBand</code>
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-[var(--v2-ink-2)]">
            The strip behind the iOS status bar is its own element, never padding inside a
            bar.{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">ui/SafeAreaBand</code> renders
            it: unblurred, and opaque by default, sized by{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">--v2-safe-top</code>. The
            authenticated shell renders it directly above the scroll region (#4029 — there
            is no top bar for it to sit inside any more), and the marketing
            <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">Header</code> takes it
            with <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">bg-transparent</code>.
            It has no rendered sample here because it is a zero-height
            box at every viewport this page can show — the inset is 0 without a notch. Keep{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">backdrop-filter</code> off
            anything that spans a safe-area band: blur is for content scrolling under a bar, and
            nothing scrolls under the status bar. Opaque is the default, not the rule: a surface
            whose own background is translucent by design passes{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">bg-transparent</code> so its
            colour shows through — an exception to <em>opaque</em>, never to <em>unfiltered</em>.
          </p>
        </Card>
      </Section>

      <Section
        title="Bottom tab bar — primary navigation below lg"
        description="Below `lg` the primary navigation: a floating pill of four tabs (Home — the bar's label for /dashboard — Agents, Activity — the bar's label for /transactions — and Accounts) plus More, which opens a floating card with everything the tabs do not carry. The active tab is ink + semibold on a neutral CONCENTRIC CAPSULE: a rounded-full indicator set in from the pill by the same 5px on every side, no outline — the bar's own idiom (#4237, Revolut-style), deliberately not SegmentedControl's. Tabs are selected from the sidebar's own list BY ROUTE, never by index — the bar's order differs from the rail's, so a positional read would reorder it the next time an entry is inserted. Active state follows the route including detail pages, so /agents/agent-research lights Agents."
      >
        <Card hover={false} className="max-w-sm p-4">
          {/*
            The REAL component, in `presentational` mode — not a hand-rolled
            copy of it. A hand-built showcase mirror of a screen taught this
            the expensive way: it kept teaching the pre-#2734 amount column for
            a merge, and #2792 was the issue that noticed. `presentational`
            swaps the fixed viewport placement for in-flow layout and drops the
            landmark role, so this illustration cannot drift from the bar the
            shell renders and cannot compete with it for the `Primary`
            navigation name.

            No `open` prop here, so the #2680 permanently-open census is
            untouched — it counts bare `open` inside inert wrappers, and this is
            neither.
          */}
          <MobileTabBar items={baseNavItems} presentational activeHref="/agents" />
        </Card>
        <p className="mt-3 text-sm leading-relaxed text-[var(--v2-ink-2)]">
          The pill floats{' '}
          <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">--v2-tab-bar-bottom</code>{' '}
          above the bottom edge — 12px, or the home-indicator inset on a notched phone — and is{' '}
          <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">--v2-tab-bar-h</code>{' '}
          tall. Two other surfaces clear it with the same sum:{' '}
          <code className="rounded bg-[var(--v2-surface)] px-1 text-xs">&lt;main&gt;</code> adds it
          to its bottom padding so the last row does not sit under the pill, and the toast container
          lifts by it so the payoff notification is not hidden behind the navigation everyone is
          looking at.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-[var(--v2-ink-2)]">
          <strong>More is the fifth cell, and only opens.</strong> The card it opens floats over
          the bar with a scrim to the bottom edge, so the sheet carries its own ✕. The cell is
          always <em>Open sidebar</em> and the ✕ is <em>Close sidebar</em> — names that are
          load-bearing: the capture harness and the e2e fixtures click them.
        </p>
      </Section>

      <Section
        title="Card.Header — the titled grey band"
        description="Give a Card a titled header with Card.Header — never hand-roll the border-b + bg-surface band. Slots: `title` (heading level via `as`, default h3), optional `description`, optional right-aligned `actions`. Pass `children` instead for bespoke content (badges, balances). Padding: default (px-5 py-4), `spacious` (px-6 py-5) for page-level section cards, `none` when the caller owns padding. The band's corners clip to the card radius when the parent Card sets `overflow-hidden` — but a Card that hosts a ⋯ menu must NOT clip (the menu is in flow, not portalled): leave the Card's overflow visible and add `rounded-t-[10px]` to the header instead (design-system.md § Cards)."
      >
        <Card hover={false} className="max-w-xl overflow-hidden">
          <Card.Header
            title="Connected agents"
            description="Agents that can request payments from this account."
            actions={<Button variant="ghost" size="sm">View all</Button>}
          />
          <Card.Section divided>
            <Row title="Research assistant" subtitle="250 USDC per day" trailing={<StatusBadge tone="brand">Connected</StatusBadge>} />
            <Row title="Travel planner" subtitle="0.10 ETH per day" trailing={<StatusBadge tone="warning">Paused</StatusBadge>} />
          </Card.Section>
        </Card>
      </Section>

      <Section
        title="Amount & Address — the two core display objects"
        description="Render money through <Amount> and on-chain addresses through <Address> — never hand-roll signs, tone classes, or slice(0, 6) truncation. Amount encodes the calm-money rule structurally: neutral ink by default, success only for incoming, danger only for failed; callers pass facts (direction, failed), never colours. Address applies the one truncation rule (0x1234…abcd), monospace, the full value in a tooltip, and optional copy / explorer-link affordances. Where a person must compare the whole address before money moves, use grouped: the full value in two lines of five groups."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card hover={false} className="p-5">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">Amount</p>
            <div className="mt-3 space-y-2 text-sm">
              <p><Amount value="250.00" symbol="USDC" /> <span className="text-xs text-[var(--v2-ink-3)]">— signless figure (budgets, balances)</span></p>
              <p><Amount value="12.00" symbol="USDC" direction="in" /> <span className="text-xs text-[var(--v2-ink-3)]">— incoming: the quiet success green</span></p>
              <p><Amount value="12.00" symbol="USDC" direction="out" /> <span className="text-xs text-[var(--v2-ink-3)]">— outgoing stays neutral; direction colour lives in DirectionMark</span></p>
              <p><Amount value="80.00" symbol="USDC" direction="out" failed /> <span className="text-xs text-[var(--v2-ink-3)]">— failed: the only red money gets</span></p>
              <p className="flex items-center gap-2">
                <DirectionMark direction="out" density="figure" />
                <Amount value="42.00" symbol="USDC" direction="out" size="md" />{' '}
                <span className="text-xs text-[var(--v2-ink-3)]">— size=&quot;md&quot; (20px) for a secondary figure, beside a DirectionMark figure</span>
              </p>
              <p><Amount value="320.00" symbol="USDC" direction="out" size="lg" /> <span className="text-xs text-[var(--v2-ink-3)]">— size=&quot;lg&quot; for detail-panel headlines</span></p>
            </div>
          </Card>
          <Card hover={false} className="p-5">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">Address</p>
            <div className="mt-3 space-y-2 text-sm text-[var(--v2-ink-2)]">
              <p><Address value={sampleAddress} /> <span className="text-xs text-[var(--v2-ink-3)]">— hover for the full address</span></p>
              <p><Address value={sampleAddress} copy /> <span className="text-xs text-[var(--v2-ink-3)]">— with check-pop copy</span></p>
              <p><Address value={sampleAddress} href="https://basescan.org" /> <span className="text-xs text-[var(--v2-ink-3)]">— explorer link, opens in a new tab</span></p>
              <p className="break-all text-xs"><Address value={sampleAddress} truncate={false} /> <span className="text-[var(--v2-ink-3)]">— full form for receive surfaces</span></p>
              <div className="text-xs" data-testid="ds-address-grouped"><Address value={sampleAddress} grouped /><span className="mt-1 block text-[var(--v2-ink-3)]">— grouped, for comparing before money moves; copies unbroken</span></div>
            </div>
          </Card>
        </div>
      </Section>

      <Section
        title="CopyButton — the one copy affordance"
        description="The inline check-pop copy button, extracted from <Address> on its second call site (#1878). Any value a user is expected to paste elsewhere gets this, never a hand-rolled button: it owns the hit area, the focus ring, the 1.5s confirmation, and the catch around navigator.clipboard — which rejects on insecure origins, denied permissions, and in most headless captures. Where the value is printed beside the button, failing quietly is correct: the value stays on screen and selectable. Pass `label` lowercase and name the thing, not the widget — it reads as “Copy address”, then “Address copied”. Three additions (#3998, #4005): `text` renders the labelled ghost-button shape for a value that is NOT printed (the marketplace’s “Copy prompt”) — keep the visible words at the start of the accessible name (“Copy prompt for Fact”); `onCopyFailed`, which such a caller must pass to reveal the value when the clipboard refuses it; and `copiedText`, which replaces the confirmation when “Copied” alone would drop the caller’s next step (“Copied — paste it to Atlas”, #4005) — the longer label wraps instead of truncating."
      >
        <Card hover={false} className="p-5">
          <div className="flex flex-wrap items-center gap-6 text-sm text-[var(--v2-ink-2)]">
            <span className="inline-flex items-center gap-1">
              <span className="v2-tabular rounded bg-[var(--v2-surface-2)] px-1.5 py-0.5 font-mono text-xs">haven-research</span>
              <CopyButton value="haven-research" label="MCP server name" />
            </span>
            <span className="inline-flex items-center gap-1">
              ***
              <CopyButton value="***" label="API key prefix" />
            </span>
          </div>
          <LabelledCopyDemo />
          <div className="mt-3">
            <CopyButton
              value="Pay https://services.ampersend.ai/api/joke and return the result"
              label="prompt for Ampersand — joke"
              text="Copy prompt"
              copiedText="Copied — paste it to Research agent"
            />
            <span className="ml-2 text-xs text-[var(--v2-ink-3)]">— `copiedText` (#4005): the confirmation names the next step.</span>
          </div>
          <p className="mt-3 text-xs text-[var(--v2-ink-3)]">
            Click one — the icon swaps to a success check for 1.5s, then reverts; the labelled shape also reads “Copied”, or the caller’s `copiedText`.
          </p>
        </Card>
      </Section>

      <Section
        title="Card.Section — nested content without grey-on-white"
        description="When you need to group content inside a card, use Card.Section instead of a grey inner wrapper. Renders a hairline top border that bleeds to the card's edges — the canonical way to subsection a card. Pass `divided` for a row list (auto row dividers, no horizontal padding so child rows own theirs)."
        testId="card-section-default"
      >
        <Card hover={false} className="p-5 md:p-6">
          <div>
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Operating wallet</h3>
            <p className="mt-1 text-xs text-[var(--v2-ink-3)]">Base · 0x8f4F…6f4C</p>
          </div>
          <Card.Section className="mt-5 pt-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">Holdings</p>
            <dl className="mt-2 grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-[var(--v2-ink-2)]">USDC</dt>
              <dd className="text-right v2-tabular text-[var(--v2-ink)]">4,280.35</dd>
              <dt className="text-[var(--v2-ink-2)]">ETH</dt>
              <dd className="text-right v2-tabular text-[var(--v2-ink)]">0.482</dd>
            </dl>
          </Card.Section>
          <Card.Section className="mt-5 pt-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--v2-ink-3)]">Approval methods</p>
            <p className="mt-2 text-sm text-[var(--v2-ink-2)]">2 passkeys can approve actions</p>
          </Card.Section>
        </Card>
        <p className="text-xs text-[var(--v2-ink-3)]">
          Reserve <code className="font-mono">inset</code> only for code blocks or quote-style content — the default hairline style is the standard. Use <code className="font-mono">divided</code> for any in-card list of rows.
        </p>
      </Section>

      <Section
        title="Row — the canonical list item"
        description="One primitive for every list row in the app. Slots: leading icon (with optional tinted circle), title, subtitle, trailing. Hover and focus styles are baked in for interactive variants. Density toggles between comfortable lists, compact panels and flush (a row inside a caller-padded box)."
      >
        <Card hover={false} className="overflow-hidden">
          <Row
            leading={<DotIcon />}
            leadingTone="brand"
            title="Operating wallet"
            subtitle="Base · 0x8f4F…6f4C"
            trailing={<StatusBadge tone="brand">Default</StatusBadge>}
            href="#"
          />
          <Row
            leading={<DotIcon />}
            leadingTone="success"
            title="Trip wallet"
            subtitle="Base · 0x31bc…8d04"
            trailing={<span className="v2-tabular text-sm font-semibold text-[var(--v2-ink)]">75.00 USDC</span>}
            href="#"
          />
          <Row
            leading={<DotIcon />}
            leadingTone="warning"
            title="Research assistant"
            subtitle="No budget left · resets tomorrow"
            trailing={<StatusBadge tone="warning">Review</StatusBadge>}
            accent
            href="#"
          />
        </Card>
        <Card hover={false} className="overflow-hidden">
          <Row
            density="compact"
            leading={<DotIcon />}
            title="Compact row"
            subtitle="Tighter padding for dense panels"
            trailing={<span className="text-xs text-[var(--v2-ink-3)]">12m ago</span>}
          />
          <Row
            density="compact"
            leading={<DotIcon />}
            title="Static row"
            subtitle="No href / onClick — renders as a div, no hover"
          />
        </Card>
      </Section>

      <Section
        title="Dropdown menu (kebab)"
        description="Overflow menu used for account-, agent-, or row-level settings that shouldn't compete with the page's primary CTAs. The trigger is always DropdownMenuIconTrigger: the three dots with no frame, tinted on hover, with a 44px tap target that draws nothing so it never reads as a different size beside a Button. As the last control on a line, pass edge='end' so the dots line up with the content's right edge. Items support a `tone='danger'` for destructive actions and a `<DropdownMenuSeparator />` between groups. The panel is in flow, not portalled — a container that hosts it must not clip (`overflow-hidden`/`clip`/`auto`/`scroll`, `truncate`, `line-clamp-*`); round its children instead (design-system.md § Cards)."
      >
        <Card hover={false} className="p-5">
          <div className="flex flex-wrap items-center gap-6">
            <DropdownMenu>
              <DropdownMenuIconTrigger
                aria-label="Account options"
              />
              <DropdownMenuContent>
                <DropdownMenuItem onSelect={() => toast.info('Edit agent')}>Edit agent</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => toast.info('Manage labels')}>Manage labels</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => toast.info('Payment credentials')}>
                  Payment credentials
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => toast.info('Replace signing key')}>
                  Replace signing key
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem tone="danger" onSelect={() => toast.error('Remove (demo only)')}>
                  Remove agent…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <p className="max-w-md text-xs leading-relaxed text-[var(--v2-ink-3)]">
              Used on `/agents/[id]` and `/accounts/[id]` page headers. Click-outside + Escape dismiss,
              arrow-key roving focus, ARIA roles wired. Use sparingly — visible CTAs are still preferred
              when there are only one or two actions.
            </p>
          </div>
        </Card>
      </Section>

      <Section
        title="Select"
        description="The styled native <select>. Same height, radius, border and focus ring as Input so mixed form rows align, plus a lucide ChevronDown inside the right edge — the browser's own arrow is off (appearance-none) and pr-9 reserves the room, so never add padding or an arrow of your own. className lands on the wrapper, not the select. Passes through all native select attributes."
      >
        <Card hover={false} className="max-w-sm p-5">
          <div className="space-y-3">
            <Select defaultValue="week" aria-label="Budget period">
              <option value="day">per day</option>
              <option value="week">per week</option>
              <option value="month">per month</option>
            </Select>
            <Select disabled defaultValue="usdc" aria-label="Token (disabled)">
              <option value="usdc">USDC</option>
            </Select>
          </div>
        </Card>
      </Section>

      <Section
        title="Textarea"
        description="The multi-line half of the Input family — same radius, surface, padding, focus ring and invalid/disabled treatment, so a description field under a name field belongs to the same form. resize-none by default. Reach for it instead of a raw <textarea>."
      >
        <Card hover={false} className="max-w-sm p-5">
          <div className="space-y-3">
            <Textarea rows={2} placeholder="What does this agent do?" aria-label="Description" />
            <Textarea
              rows={2}
              invalid
              defaultValue="Too long…"
              helperText="Keep it under 200 characters."
              aria-label="Description (invalid)"
            />
            <Textarea rows={2} disabled defaultValue="Read-only" aria-label="Description (disabled)" />
          </div>
        </Card>
      </Section>

      <Section
        title="Checkbox"
        description="The styled native checkbox with its label row built in — every use in Haven is a box plus an explanation, so the flex row is part of the primitive. Native + accent-color on purpose: keyboard behaviour, focus ring and screen-reader semantics come from the platform. Wrapping <label> makes the text a click target with no id/htmlFor wiring."
      >
        <Card hover={false} className="max-w-sm p-5">
          <div className="space-y-3 text-xs leading-relaxed text-[var(--v2-ink-2)]">
            <Checkbox
              checked={checkboxOn}
              onChange={(event) => setCheckboxOn(event.target.checked)}
              label="Issue an Agent Passport — a signed, revocable record that this agent was issued by Haven."
            />
            <Checkbox
              defaultChecked={false}
              label="With helper text"
              helperText="A second line for the consequence, not the choice."
            />
            <Checkbox disabled label="Disabled — the label dims with the box." />
          </div>
        </Card>
      </Section>

      <Section
        title="SidePanel"
        description="Right-hand detail drawer — used for transaction details. Title + optional subtitle header, Escape/backdrop dismiss, focus trapped while open. Reach for it when a Row click needs more detail than a modal question. The specimen below is the primitive with its two optional slots filled; the REAL shared drawer — the transaction routes' own TransactionDetailPanel — is mounted under it, one button per settlementTracking state of an eip3009 settlement row (#4320)."
      >
        <Card hover={false} className="p-5">
          <Button variant="ghost" onClick={() => setPanelOpen(true)}>Open side panel</Button>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {/* Each opens the shared `TransactionDetailPanel` over a
                production-shaped row in that `settlementTracking` state. */}
            <Button variant="ghost" size="sm" onClick={() => setDsSettlement('verified')}>
              Detail panel — Settled (verified)
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDsSettlement('checking')}>
              Detail panel — Checking
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDsSettlement('untracked')}>
              Detail panel — Not tracked
            </Button>
          </div>
        </Card>
      </Section>

      <Section
        title="StepProgress"
        description="Full-width step indicator for multi-step flows (connect agent, replace signing key): discs at the ends, connectors stretch between them, an optional short label under each disc. 0-indexed currentStep; pass totalSteps as currentStep to render everything completed."
      >
        {/* The testid rides a plain wrapper: `Card` forwards no extra props,
            and the visual spec clips this sample by it. */}
        <div className="max-w-sm" data-testid="ds-step-progress">
          <Card hover={false} className="space-y-4 p-5">
            <StepProgress totalSteps={3} currentStep={0} labels={['Name', 'Budget', 'Connect']} />
            <StepProgress totalSteps={3} currentStep={1} labels={['Name', 'Budget', 'Connect']} />
            <StepProgress totalSteps={3} currentStep={3} labels={['Name', 'Budget', 'Connect']} />
            {/* `halted`: the flow stopped on Connect (expired / cancelled / failed). */}
            <StepProgress totalSteps={3} currentStep={2} labels={['Name', 'Budget', 'Connect']} halted />
          </Card>
        </div>
      </Section>

      <Section
        title="ConnectSteps"
        description="Connect-agent step-status checklist (StepChecklist, #4744): done, your turn, working, and not started. One marker column joined by a 2px static connector — success-tinted below a done marker, the pending ring's border colour otherwise — beside heading-only rows and rows with a body. No numerals: the dialog's StepProgress band is the counter. The showcase stays static; the active halo belongs only to a live dialog."
      >
        {/* Plain testid wrapper, for the same reason as the StepProgress sample. */}
        <div className="max-w-sm" data-testid="ds-connect-steps">
          <Card hover={false} className="p-5">
            <ConnectSteps
              rows={[
                { id: 'done', state: 'done', title: 'Setup prompt copied' },
                {
                  id: 'active',
                  state: 'active',
                  title: 'Run the connector',
                  children: (
                    <p className="text-sm text-[var(--v2-ink-2)]">Paste the prompt into your agent. This updates when it connects.</p>
                  ),
                },
                { id: 'working', state: 'working', title: 'Preparing the approval' },
                { id: 'pending', state: 'pending', title: 'Review and approve' },
              ]}
            />
          </Card>
        </div>
      </Section>

      <Section
        title="StepChecklist"
        description="The Step status checklist primitive both lists render through (#4744). Numbered where the list is the counter — the dashboard's Get started steps — and unnumbered under a StepProgress band. The row action sits at the row's right from sm up, and under the text below sm; a locked step is quiet by token (ink-2 heading, ink-3 copy), never by opacity."
        testId="ds-step-checklist"
      >
        <div className="max-w-2xl">
          <Card hover={false} className="p-5">
            <StepChecklist
              aria-label="Example steps"
              headingAs="p"
              numbered
              rows={[
                { id: 'one', state: 'done', number: 1, title: 'Add USDC to your account', description: 'Your account holds USDC.' },
                {
                  id: 'two',
                  state: 'active',
                  number: 2,
                  title: 'Finish setting up Research agent',
                  description: 'Approve its budget so it can pay.',
                  action: (
                    <Button size="sm" className="w-full sm:w-auto">
                      Finish setup
                    </Button>
                  ),
                },
                { id: 'three', state: 'pending', number: 3, title: 'Make your first agent payment', description: 'Unlocks when an agent has a budget.' },
              ]}
            />
          </Card>
        </div>
      </Section>

      <Section
        title="Connect agent row"
        description="Who you are waiting for, above the connect checklist (#4702). The row names the agent and its state — 'Listening for it…' while the connector runs, 'Connected just now' once it lands. It never restates a step: the checklist below owns progress."
        testId="ds-connect-agent-row"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <Card hover={false} className="p-5">
            <ConnectAgentRow name="Research agent" state="waiting" />
          </Card>
          <Card hover={false} className="p-5">
            <ConnectAgentRow name="Research agent" state="connected" />
          </Card>
        </div>
      </Section>

      <Section
        title="DialogActions"
        description="A dialog screen's action pair: secondary then primary, equal halves on the body edges at 40px. Below sm (640px) the pair stacks, primary on top, both full width — resize to see it. A screen with a single action uses one full-width primary instead."
      >
        <Card hover={false} className="max-w-xl p-5" data-testid="ds-dialog-actions">
          <DialogActions>
            <Button variant="ghost" className="flex-1">
              Back
            </Button>
            <Button className="flex-1">Create setup prompt</Button>
          </DialogActions>
        </Card>
      </Section>

      <Section
        title="ConfirmDialog"
        description="Styled replacement for window.confirm. Defaults to tone danger (destructive actions: revoke, delete, disconnect); tone primary for consequential-but-safe confirmations. Supports confirmDisabled while the action runs and confirmButtonWrapper for guards like network switching."
      >
        <Card hover={false} className="p-5">
          <Button variant="ghost" onClick={() => setConfirmOpen(true)}>Open confirm dialog</Button>
        </Card>
      </Section>

      <Section
        title="Toast"
        description="Transient feedback via useToast() — success for completed user actions, error for failures the user must know about, info for neutral notices. One line, no actions inside the toast; anything requiring a decision belongs in a dialog. Toaster mounts once in the app shell."
      >
        <Card hover={false} className="p-5">
          <div className="flex flex-wrap gap-3">
            <Button variant="ghost" size="sm" onClick={() => toast.success('Budget set — it refills itself every period.')}>toast.success</Button>
            <Button variant="ghost" size="sm" onClick={() => toast.error('Could not stop the budget. Try again.')}>toast.error</Button>
            <Button variant="ghost" size="sm" onClick={() => toast.info('Agent reconnected.')}>toast.info</Button>
          </div>
        </Card>
      </Section>

      <Section
        title="CodeBlock"
        description="Dark monospace block for terminal commands and credential snippets. Optional filename header row with a check-pop copy button; onCopy fires only when the clipboard write succeeded (used for handoff telemetry). Long lines scroll sideways by default; pass wrap for a single-line copy command whose tail matters, so it wraps at phone width instead of hiding it (the /releases update command). Never wrap multi-line code: it breaks the indentation."
      >
        <div className="max-w-xl space-y-4">
          <CodeBlock filename="Terminal" onCopy={() => toast.success('Command copied')}>
            npx @haven_ai/connect@latest
          </CodeBlock>
          {/* Card width on a phone: the tail wraps instead of scrolling out of view. */}
          <div className="max-w-[300px]">
            <CodeBlock filename="Update command" onCopy={() => toast.success('Command copied')} wrap>
              npx -y @haven_ai/connect@latest --doctor
            </CodeBlock>
          </div>
        </div>
      </Section>

      <Section
        title="Direction marks (in / out / pending / move)"
        description="One shared `<DirectionMark>` for every transaction row in the app. Incoming uses success green, outgoing uses debit sky, pending uses neutral grey, and a move between your own accounts uses the two-way arrow on the same neutral grey ground (#4264) — neither income nor spend, so like pending it passes no sign to `Amount`. Density `compact` (32px) for dashboard rows, `comfortable` (36px, default) for the roomier row, `figure` (24px mark, 14px icon) beside a 20px secondary figure (Amount `md`, #4259), `inline` (18px mark, 11px icon) for a mark in dense inline text."
      >
        <Card hover={false} className="p-5">
          <div className="flex flex-wrap items-center gap-5">
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="in" />
              <p className="text-xs text-[var(--v2-ink-3)]">in · comfortable</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="out" />
              <p className="text-xs text-[var(--v2-ink-3)]">out · comfortable</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="neutral" />
              <p className="text-xs text-[var(--v2-ink-3)]">pending · comfortable</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="move" />
              <p className="text-xs text-[var(--v2-ink-3)]">move · comfortable</p>
            </div>
            <div className="ml-4 flex flex-col items-center gap-1">
              <DirectionMark direction="in" density="compact" />
              <p className="text-xs text-[var(--v2-ink-3)]">in · compact</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="out" density="compact" />
              <p className="text-xs text-[var(--v2-ink-3)]">out · compact</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="move" density="compact" />
              <p className="text-xs text-[var(--v2-ink-3)]">move · compact</p>
            </div>
            <div className="ml-4 flex flex-col items-center gap-1">
              <DirectionMark direction="in" density="figure" />
              <p className="text-xs text-[var(--v2-ink-3)]">in · figure</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="out" density="figure" />
              <p className="text-xs text-[var(--v2-ink-3)]">out · figure</p>
            </div>
            <div className="ml-4 flex flex-col items-center gap-1">
              <DirectionMark direction="in" density="inline" />
              <p className="text-xs text-[var(--v2-ink-3)]">in · inline</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="out" density="inline" />
              <p className="text-xs text-[var(--v2-ink-3)]">out · inline</p>
            </div>
            <div className="flex flex-col items-center gap-1">
              <DirectionMark direction="move" density="inline" />
              <p className="text-xs text-[var(--v2-ink-3)]">move · inline</p>
            </div>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-[var(--v2-ink-3)]">
            Don&apos;t reinline this markup. If you need a new direction state, add it to{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1">DirectionMark</code> and document it here.
          </p>
        </Card>
      </Section>

      <Section
        title="Technical details disclosure"
        description="A markup pattern, not a component (#4264): a native <details>/<summary>, closed by default, for the technical disclosure surfaces (§ Vocabulary, voice, accessibility). The summary is a full-width row — label leading, a lucide ChevronDown trailing, rotating 180° on open via group-open:rotate-180, the same group-open rotation rule as § Arrows — and the default marker is suppressed. The content uses the panel's own detail rows (ink-3 dt label, ink-2 dd value), so the opened block reads as part of the panel. The hand-rolled <details> uses that predate the pattern (ErrorBoundary, SignersSection, OffersTable, connect-agent/*, the signers card's text-only Show address toggle) are not migrated; a new technical disclosure is written this way. Specimen content — the module address, the relayer hash, the token standard — is exactly the vocabulary this pattern exists to keep behind a deliberate fold. The plain-language variant (#4478) keeps the same markup, the same closed-by-default state and the same ChevronDown rotation, but its label names the content in plain words (never a bare Show/Hide), its content is a text-sm text-[var(--v2-ink-2)] prose paragraph, and it may sit inside a settings row — for a long explanation a row's one-line description cannot hold. It does not license technical terms: the § Vocabulary exception covers technical disclosure surfaces only."
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <Card hover={false} className="p-5">
            <p className="mb-3 text-xs text-[var(--v2-ink-3)]">Closed by default</p>
            <details className="group">
              <summary className="flex w-full cursor-pointer select-none list-none items-center justify-between rounded text-sm text-[var(--v2-ink)] [&::-webkit-details-marker]:hidden">
                Technical details
                <Icon
                  icon={ChevronDown}
                  className="h-4 w-4 flex-shrink-0 text-[var(--v2-ink-3)] transition-transform group-open:rotate-180"
                />
              </summary>
              <dl className="mt-3 space-y-1.5 border-t border-[var(--v2-border)] pt-3 text-xs">
                <div className="flex items-center gap-2">
                  <dt className="flex-shrink-0 text-[var(--v2-ink-3)]">Module:</dt>
                  <dd className="min-w-0 truncate font-mono text-[var(--v2-ink-2)]">0x3fab…8c21</dd>
                </div>
                <div className="flex items-center gap-2">
                  <dt className="flex-shrink-0 text-[var(--v2-ink-3)]">Token standard:</dt>
                  <dd className="min-w-0 text-[var(--v2-ink-2)]">ERC-3009</dd>
                </div>
              </dl>
            </details>
          </Card>
          <Card hover={false} className="p-5">
            <p className="mb-3 text-xs text-[var(--v2-ink-3)]">Open (the `open` attribute, for the specimen only)</p>
            {/*
              `inert` + `aria-hidden`: this specimen is held open by a literal
              `open` attribute, so the #2002 permanently-open rule applies — the
              wrapper is what keeps the static illustration out of the
              accessibility tree and the tab order.
            */}
            <div inert aria-hidden="true">
              <details className="group" open>
                <summary className="flex w-full cursor-pointer select-none list-none items-center justify-between rounded text-sm text-[var(--v2-ink)] [&::-webkit-details-marker]:hidden">
                  Technical details
                  <Icon
                    icon={ChevronDown}
                    className="h-4 w-4 flex-shrink-0 text-[var(--v2-ink-3)] transition-transform group-open:rotate-180"
                  />
                </summary>
                <dl className="mt-3 space-y-1.5 border-t border-[var(--v2-border)] pt-3 text-xs">
                  <div className="flex items-center gap-2">
                    <dt className="flex-shrink-0 text-[var(--v2-ink-3)]">Module:</dt>
                    <dd className="min-w-0 truncate font-mono text-[var(--v2-ink-2)]">0x3fab…8c21</dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <dt className="flex-shrink-0 text-[var(--v2-ink-3)]">Token standard:</dt>
                    <dd className="min-w-0 text-[var(--v2-ink-2)]">ERC-3009</dd>
                  </div>
                </dl>
              </details>
            </div>
          </Card>
          <Card hover={false} className="p-5 lg:col-span-2">
            <p className="mb-3 text-xs text-[var(--v2-ink-3)]">
              Plain-language variant — the label names the content, the content is prose
            </p>
            <details className="group">
              <summary className="flex w-full cursor-pointer select-none list-none items-center justify-between rounded text-sm text-[var(--v2-ink)] [&::-webkit-details-marker]:hidden">
                What gets sent
                <Icon
                  icon={ChevronDown}
                  className="h-4 w-4 flex-shrink-0 text-[var(--v2-ink-3)] transition-transform group-open:rotate-180"
                />
              </summary>
              <p className="mt-3 border-t border-[var(--v2-border)] pt-3 text-sm text-[var(--v2-ink-2)]">
                Haven sends your agent&apos;s name, its spending limit and the payments it made to your tax
                software. It does not send your passkeys, your wallet keys or your balance.
              </p>
            </details>
          </Card>
        </div>
      </Section>

      <Section
        title="Empty states"
        description="One component, three sizes — never hand-roll a dashed tile. `default` for page/section-level empties (icon halo, roomy). `compact` for in-card previews and side columns. `inline` for a one-line placeholder inside dense content (title only). Pick a tone that matches the meaning (brand for default, warning for attention, success after a completed flow). Dashed borders on non-empty content (draft forms, status callouts) are a different pattern and stay hand-rolled."
      >
        <div className="grid gap-5 lg:grid-cols-3">
          <EmptyState
            icon={<DotIcon />}
            tone="brand"
            title="No agents yet"
            body="Create an agent to give it a budget and rules. The budget is enforced on-chain, so the agent cannot spend past it."
            action={<Button size="sm">Create agent</Button>}
          />
          <EmptyState
            icon={<DotIcon />}
            tone="warning"
            title="One agent needs attention"
            body="This agent has spent its whole budget. Raise the budget, or its requests stay declined until the period resets."
            action={<Button size="sm" variant="ghost">Open agent</Button>}
          />
          <EmptyState
            icon={<DotIcon />}
            tone="success"
            title="Setup complete"
            body="Your account is funded and your first agent has a budget it can spend from."
          />
        </div>
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">size=&quot;compact&quot; — in-card previews</p>
            <EmptyState
              size="compact"
              title="Activity preview unavailable"
              body="Haven could not refresh recent payments right now."
              action={<Button variant="ghost" size="sm">Try again</Button>}
            />
          </div>
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">size=&quot;inline&quot; — dense content</p>
            <EmptyState size="inline" title="No budget set yet" />
          </div>
        </div>
      </Section>

      <Section
        title="First-run setup"
        description="While setup is in progress the guide IS the Needs attention card (titled Get started), with the rule items that still apply listed below it. Step 1 completes on any USDC on an account — other tokens never count — and reads as unknown, with no funding action, when the USDC read is unavailable; its action keeps its task wording, Add funds (owner decision on #4094), and opens the one Receive dialog, which carries the test-network faucet. Step 2 completes only on an agent that can pay (active or paused, with a usable budget) and names the newest agent still waiting for setup; it can be done before funding, at secondary weight. Step 3 unlocks on the same rule. Hide for now survives a reload until another step completes. The guide never shows an address. The steps own the card only until the first agent payment; from then on they never return, and the first payment gets its own card (#4707) — the agent, the amount, the counterparty and when, with Peak once per device — while the Needs attention rules speak for anything that changes later."
      >
        <div className="max-w-3xl space-y-4">
          {/* A new account: no USDC yet, nothing connected. */}
          <div className="rounded-[14px] border border-[var(--v2-border)] bg-[var(--v2-bg)] p-5">
            <DashboardOnboardingGuide
              usdcFunded={false}
              hasSetUpAgent={false}
              hasFirstAgentPayment={false}
              onAddFunds={() => undefined}
              onAddAgent={() => undefined}
              onShowAgentUsage={() => undefined}
            />
          </div>
          {/* Funded, an agent connected but waiting for its budget approval —
              in the card itself, with a rule item below the steps, so the
              "Also needs you" caption shows (#4744). Another waiting agent's
              row names it, so step 2 says no "and 1 more". */}
          <div data-testid="ds-first-run-card">
            <NeedsYou
              headingId="ds-first-run-heading"
              title="Get started"
              showCount={false}
              titleMeta={<span className="text-xs text-[var(--v2-ink-3)] v2-tabular">1 of 3 done</span>}
              titleAction={
                <Button variant="tertiary" size="sm">
                  Hide for now
                </Button>
              }
              items={[
                {
                  id: 'budget-reached:agent-delegate',
                  kind: 'budget-ended',
                  tone: 'neutral',
                  badge: 'Budget ended',
                  title: "Delegate's budget ended 2 Nov 2026",
                  subtitle: "It can't spend until you set a new budget.",
                  actionLabel: 'Set budget',
                  href: '#',
                  agentId: 'agent-delegate',
                },
              ]}
              hasOverviewError={false}
              onRetry={() => undefined}
              onDismiss={() => undefined}
              guide={
                <DashboardOnboardingGuide
                  usdcFunded
                  hasSetUpAgent={false}
                  pendingAgent={{ id: 'agent-research', name: 'Research agent', moreCount: 0, awaiting: 'approval' }}
                  hasFirstAgentPayment={false}
                  onAddFunds={() => undefined}
                  onAddAgent={() => undefined}
                  onShowAgentUsage={() => undefined}
                />
              }
            />
          </div>
          {/* The USDC read is unavailable: step 1 says so, no funding action. */}
          <div className="rounded-[14px] border border-[var(--v2-border)] bg-[var(--v2-bg)] p-5">
            <DashboardOnboardingGuide
              usdcFunded={null}
              hasSetUpAgent={false}
              hasFirstAgentPayment={false}
              onAddFunds={() => undefined}
              onAddAgent={() => undefined}
              onShowAgentUsage={() => undefined}
            />
          </div>
          {/* All three done: the milestone is its OWN card (#4707), not a line
              inside Needs attention. */}
          <FirstAgentPaymentCard
            payment={{
              id: '00000000-0000-4000-8000-000000000001',
              agentName: 'Research agent',
              amountHuman: '0.05',
              amountRaw: '50000',
              tokenSymbol: 'USDC',
              chainId: 8453,
              confirmedAt: '2026-11-08T12:00:00.000Z',
              usdValue: 0.05,
              eurValue: 0.046,
              sekValue: 0.54,
              merchantName: null,
              x402ResourceUrl: 'https://research.example/paper',
            }}
            currency="USD"
            userId="design-system"
            onDismiss={() => undefined}
          />
        </div>
      </Section>

      <Section
        title="Agent budget flow"
        description="These examples anchor the first Haven-domain component layer. They explain what the agent can spend without exposing implementation details."
      >
        <div className="grid gap-5 lg:grid-cols-[0.95fr_1.05fr]">
          <AgentBudgetCard
            agentName="Research assistant"
            walletName="Operating wallet"
            budgets={[{ tokenSymbol: 'USDC', amount: '250', period: 'per day' }]}
            status="Ready to review"
          >
            <p className="text-sm leading-relaxed text-[var(--v2-ink-2)]">
              Requests above the remaining daily budget are declined before any money moves.
            </p>
          </AgentBudgetCard>

          <AgentBudgetCard
            agentName="Travel planner"
            walletName="Trip wallet"
            budgets={[
              { tokenSymbol: 'USDC', amount: '1', period: 'per day' },
              { tokenSymbol: 'ETH', amount: '1', period: 'per day' },
            ]}
            status="Budget draft"
            onRemoveBudget={() => {}}
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-[0.95fr_1.05fr]">
          <AgentRulesSummary
            items={[
              {
                label: 'Agent name',
                value: 'Research assistant',
                helper: 'This agent can request payments using its Haven credential.',
              },
              {
                label: 'Spend from',
                value: 'Operating wallet',
                helper: 'Payments come from this Haven wallet only.',
              },
              {
                label: 'Budget',
                value: '250 USDC per day',
                helper: 'Requests above the remaining budget are declined on-chain.',
              },
            ]}
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <ApprovalRequiredBanner title="The budget is the rule" tone="neutral">
            Payments above the remaining budget are declined before any money moves. Raise the
            budget if the agent needs more room.
          </ApprovalRequiredBanner>
          <RiskExplainer
            items={[
              'The agent can make payments automatically while it stays within the budget.',
              'You can stop its budget or remove the agent from its detail page.',
              'Requests above the remaining budget are declined — nothing is paid past the rules you set.',
            ]}
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
          {/* #3398: the budget modals' amount row, absorbed here on its second
              use. The token symbol rides INSIDE the amount input as a suffix,
              so below `sm` it stays attached to the amount it qualifies — no
              line holds only the token label — and at `sm`+ it shares the
              input's box, keeping the text baseline aligned. The period wraps
              to its own line below `sm`; a multi-token caller (not shown)
              renders a token Select beside the amount instead of a suffix. */}
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">
              BudgetAmountRow
            </p>
            <div className="rounded-[10px] border border-[var(--v2-border)] p-4">
              <BudgetAmountRow
                amount={dsBudgetAmount}
                onAmountChange={setDsBudgetAmount}
                tokens={[{ address: '0xusdc', symbol: 'USDC', decimals: 6 }]}
                selectedTokenAddress="0xusdc"
                onTokenChange={() => undefined}
                period={2_592_000}
                onPeriodChange={() => undefined}
                periods={[
                  { label: 'per day', seconds: 86_400 },
                  { label: 'per week', seconds: 604_800 },
                  { label: 'per month', seconds: 2_592_000 },
                ]}
                inputClassName="sm:w-40"
                periodSelectClassName="sm:w-36"
              />
            </div>
            <p className="text-xs text-[var(--v2-ink-3)]">
              EditBudgetModal and FundMerchantModal share this row. Resize below 640 px: the
              symbol stays inside the amount field and the period drops to its own line.
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">
              Labelled + invalid
            </p>
            <div className="rounded-[10px] border border-[var(--v2-border)] p-4">
              <BudgetAmountRow
                amount=""
                onAmountChange={() => undefined}
                tokens={[{ address: '0xusdc', symbol: 'USDC', decimals: 6 }]}
                selectedTokenAddress="0xusdc"
                onTokenChange={() => undefined}
                period={604_800}
                onPeriodChange={() => undefined}
                periods={[
                  { label: 'per day', seconds: 86_400 },
                  { label: 'per week', seconds: 604_800 },
                  { label: 'per month', seconds: 2_592_000 },
                ]}
                amountLabel="Amount"
                inputId="ds-budget-amount-labelled"
                amountAriaLabel="Budget amount"
                amountInvalid
                inputClassName="sm:w-40"
                periodSelectClassName="sm:w-36"
              />
            </div>
            <p className="text-xs text-[var(--v2-ink-3)]">
              The labelled variant (FundMerchantModal&apos;s form) with the invalid state shown —
              the error paragraph itself belongs to the caller, announced via role=&quot;alert&quot;.
            </p>
          </div>
        </div>
        {/* #4350: the budget end-date choice, absorbed here on its second
            use (grant form, connect approval step, EditBudgetModal). The
            presets are the owner decision on #4349; the day under the select
            is the chosen term, computed through the sub-budget conversion. */}
        <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_1fr]">
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">
              BudgetEndDateSelect
            </p>
            <div className="rounded-[10px] border border-[var(--v2-border)] p-4">
              {/* The frozen DS clock (#3806): a capture must always render the
                  same day, never the machine's today. */}
              <BudgetEndDateSelect
                id="ds-budget-end"
                days={dsBudgetEndDays}
                onDaysChange={setDsBudgetEndDays}
                nowSec={Math.floor(DS_BUDGET_NOW / 1000)}
              />
            </div>
            <p className="text-xs text-[var(--v2-ink-3)]">
              The grant form, the connect approval step and EditBudgetModal share this control. A
              null day (the edit&apos;s &quot;Keep current end&quot;) is offered by the caller via
              keepUntilSec.
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--v2-ink-3)]">
              BudgetEndDateSelect — edit variant
            </p>
            <div className="rounded-[10px] border border-[var(--v2-border)] p-4">
              <BudgetEndDateSelect
                id="ds-budget-end-edit"
                days={null}
                onDaysChange={() => undefined}
                nowSec={Math.floor(DS_BUDGET_NOW / 1000)}
                keepUntilSec={Math.floor(DS_BUDGET_NOW / 1000) + 90 * 86_400}
              />
            </div>
            <p className="text-xs text-[var(--v2-ink-3)]">
              The edit modal&apos;s default: keep the budget&apos;s current end — an untouched select
              never moves the date an approval would set.
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="Credential handoff"
        description="Use an action-required card for post-setup credentials. The full credential file should be the default because it includes the context an agent needs."
      >
        <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
          <CredentialHandoffCard
            title="Save the credential file"
            description="Download or copy this file before closing. Your agent needs it to make payments within the rules you set."
            primaryAction={<Button className="w-full">Download file</Button>}
            secondaryAction={<Button className="w-full" variant="ghost">Copy file</Button>}
            note="This credential is shown once. Haven cannot show it again after the window closes."
          />
          <AgentBudgetCard
            agentName="Research assistant"
            walletName="Operating wallet"
            budgets={[{ tokenSymbol: 'USDC', amount: '250', period: 'per day' }]}
            status="Connected"
            statusTone="success"
            density="compact"
          />
        </div>
      </Section>

      {/*
        There is deliberately NO "Approvals and pending actions" section here
        (#1947). It showcased the approve/reject queue screen that #1989
        deleted from the product: on the delegation rail — the only live rail
        (rails/execution-rail.ts) — budget, recipient and expiry are enforced
        on-chain by caveat enforcers during prepare, so an out-of-policy
        payment is declined before any state is written (routes/payments.ts).
        Nothing queues, so there is nothing to approve. The retired screen's
        money-first structure survives as prior art in
        docs/product/screen-recipes.md ("Approve Payment — RETIRED").
      */}

      <Section
        title="ApprovalRequiredBanner — the tone ladder"
        description="Three steps, and the step itself is part of the message. Read them together: a ladder can only be judged side by side, which is why all three live here rather than one per screen. Warning is the default, so picking a tone is a deliberate act — reach down to neutral when nothing is at stake, and up to danger only when the next action cannot be undone."
      >
        <div className="max-w-2xl space-y-5">
          <div>
            <ApprovalRequiredBanner title="You stay in control" tone="neutral">
              Anything above the remaining budget is declined before it is paid. Nothing waits on
              you.
            </ApprovalRequiredBanner>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              <span className="font-semibold text-[var(--v2-ink-2)]">neutral</span> — states a fact the
              user should have, and asks nothing of them. Nothing is wrong and nothing is pending.
            </p>
          </div>

          <div>
            <ApprovalRequiredBanner title="This agent has no budget left" tone="warning">
              Its next request will be declined until you raise the budget or the period resets.
            </ApprovalRequiredBanner>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              <span className="font-semibold text-[var(--v2-ink-2)]">warning</span> — the default. Something
              needs attention and the user can still act on it. This is the tone you get by saying nothing,
              which is why the other two have to be asked for.
            </p>
          </div>

          <div>
            <ApprovalRequiredBanner title="The next step cannot be undone" tone="danger">
              Replacing the signing key revokes the old one on-chain. Haven cannot give it back.
            </ApprovalRequiredBanner>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              <span className="font-semibold text-[var(--v2-ink-2)]">danger</span> — the action is
              irreversible, not merely important. Its treatment is a structural break rather than a hue
              swap — doubled border and a solid left rule — because pale pink and pale yellow at the same
              border weight read as two shades of “notice” to a skimming reader, and as one shade to a
              red/green-colour-blind one.
            </p>
          </div>

          <ApprovalRequiredBanner title="Do not close this" tone="danger" density="compact">
            The compact density is the same ladder in a tighter box. Use it inside a dialog or a card that
            is already dense — never to soften a step you were not entitled to take.
          </ApprovalRequiredBanner>
        </div>
      </Section>

      <Section
        title="Manual send"
        description="Two screens in one dialog since #4641: Details collects the recipient and the amount, Review is the confirmation the user reads before the passkey prompt. The Review screen is not an approval hold — nothing queues, and the payment still executes, or reverts on-chain, exactly as before. Actions live in the dialog footer through DialogActions."
      >
        <div className="grid gap-5 xl:grid-cols-2">
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Details</h3>
            <div className="mt-4 space-y-4">
              <p className="text-sm text-[var(--v2-ink-2)]">From Operating wallet</p>
              <DsRecipientSpecimen
                caption="To — your accounts, then your contacts, then a pasted address"
                value={{ address: DS_ACME, name: 'Acme Services', kind: 'contact' }}
              />
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--v2-ink-3)]" htmlFor="ds-send-amount">
                  Amount
                </label>
                <Input
                  id="ds-send-amount"
                  className="v2-tabular"
                  placeholder="0.00"
                  defaultValue="125.00"
                  inputMode="decimal"
                  rightAction={<span className="text-xs font-medium text-[var(--v2-ink-3)]">USDC</span>}
                />
              </div>
              <p className="text-xs leading-relaxed text-[var(--v2-ink-3)]">
                No network fee. You review the payment before you approve it.
              </p>
              <DialogActions>
                <Button variant="ghost">Cancel</Button>
                <Button>Review</Button>
              </DialogActions>
            </div>
          </Card>

          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Review</h3>
            <div className="mt-4 space-y-5">
              <div className="space-y-1">
                <p className="text-xs font-medium text-[var(--v2-ink-3)]">You&apos;re sending</p>
                <p className="v2-tabular text-2xl font-semibold text-[var(--v2-ink)]">125.00 USDC</p>
              </div>
              <DetailList
                items={[
                  {
                    label: 'To',
                    value: (
                      <span className="flex items-start gap-2">
                        <Monogram name="Acme Services" size="xs" decorative />
                        <span className="min-w-0">
                          <span className="block">Acme Services</span>
                          <span className="mt-0.5 block text-xs font-normal text-[var(--v2-ink-3)]">
                            <Address value={DS_ACME} grouped />
                          </span>
                        </span>
                      </span>
                    ),
                  },
                  // The rows are built from a tuple list rather than inline
                  // label literals: `rules-summary-labels.test.tsx` scans this
                  // file wholesale for the retired AgentRulesSummary spelling
                  // of the From row (#1431), and this is a DetailList row, not
                  // that one.
                  ...(
                    [
                      ['From', 'Operating wallet'],
                      ['Network', 'Base'],
                      ['Network fee', 'None. Haven covers it.'],
                    ] as Array<[string, string]>
                  ).map(([label, value]) => ({ label, value })),
                ]}
              />
              <p className="text-xs leading-relaxed text-[var(--v2-ink-2)]">
                A sent payment can&apos;t be reversed. You approve it on the next step.
              </p>
              <DialogActions>
                <Button variant="ghost">Back</Button>
                <Button>Send 125.00 USDC</Button>
              </DialogActions>
            </div>
          </Card>

          {/*
            #4820: the unconfirmed state is a specimen for the same reason the
            sent screen is — reaching it in a browser needs a completed passkey
            ceremony, and the visual gate cannot drive WebAuthn. The markup is
            the dialog's own Review screen with its InlineAlert and its
            single-action footer, so the clip still pins what ships.
          */}
          <div data-testid="ds-send-unconfirmed" className="xl:col-span-2">
            <Card hover={false} className="p-5">
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Unconfirmed</h3>
              <div className="mt-4 space-y-5">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-[var(--v2-ink-3)]">You&apos;re sending</p>
                  <p className="v2-tabular text-2xl font-semibold text-[var(--v2-ink)]">125.00 USDC</p>
                </div>
                <DetailList
                  items={[
                    {
                      label: 'To',
                      value: (
                        <span className="flex items-start gap-2">
                          <Monogram name="Acme Services" size="xs" decorative />
                          <span className="min-w-0">
                            <span className="block">Acme Services</span>
                            <span className="mt-0.5 block text-xs font-normal text-[var(--v2-ink-3)]">
                              <Address value={DS_ACME} grouped />
                            </span>
                          </span>
                        </span>
                      ),
                    },
                    ...(
                      [
                        ['From', 'Operating wallet'],
                        ['Network', 'Base'],
                        ['Network fee', 'None. Haven covers it.'],
                      ] as Array<[string, string]>
                    ).map(([label, value]) => ({ label, value })),
                  ]}
                />
                <InlineAlert>
                  We could not confirm this transfer. It may have gone through. Activity shows it if it
                  landed, which can take a few minutes. Check Activity again before sending again.
                </InlineAlert>
                <Button variant="ghost" className="w-full">
                  Close
                </Button>
              </div>
            </Card>
          </div>

          {/*
            The sent screen is a specimen rather than a live capture: reaching
            it in a browser needs a completed passkey ceremony, which the visual
            gate cannot drive. The markup is the dialog's own — `DialogResult`
            plus the "Save as contact" row — so the clip still pins what ships.
          */}
          <div data-testid="ds-send-sent" className="xl:col-span-2">
            <Card hover={false} className="p-5">
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Sent</h3>
            <div className="mt-4 space-y-4">
              <DialogResult
                state="success"
                play={false}
                title="125.00 USDC sent"
                description="To Acme Services on Base."
              >
                <p>
                  <span className="font-medium text-[var(--v2-brand)]">View transaction</span>
                </p>
              </DialogResult>
              <div className="space-y-2 rounded-lg border border-[var(--v2-border)] bg-[var(--v2-surface)] p-3">
                <p className="text-xs font-medium text-[var(--v2-ink-2)]">Save this address as a contact?</p>
                <label className="sr-only" htmlFor="ds-send-contact-name">
                  Contact name
                </label>
                <Input id="ds-send-contact-name" placeholder="Name" defaultValue="Acme Services" />
                <Button size="sm">Save</Button>
              </div>
              <Button variant="ghost" className="w-full">
                Done
              </Button>
            </div>
            </Card>
          </div>
        </div>
      </Section>

      <Section
        title="Contacts and recipients"
        description="Recipient surfaces show names first, keep wallet addresses subordinate, and preserve direct address entry for one-off payments. A saved recipient is a Row: Monogram, name, the short address with its networks, then a visible Send and a ⋯ menu holding Copy address, Edit and Delete (#4642)."
      >
        <Card hover={false} className="max-w-xl p-0">
          <Card.Header
            title="Saved recipients"
            description="Use names for people and services you pay often. Confirm the network in Send."
            actions={
              <Button size="sm" leadingIcon={Plus} className="flex-shrink-0 whitespace-nowrap">
                Add contact
              </Button>
            }
          />
          <div className="divide-y divide-[var(--v2-border)]">
            {[
              ['Acme Services', '0x7a58...91c2'],
              ['Research API', '0x31bc...8d04'],
            ].map(([name, address]) => (
              <Row
                key={name}
                leading={<Monogram name={name} />}
                leadingClassName="h-9 w-9"
                title={name}
                subtitle={<span className="font-mono">{address}</span>}
                trailing={
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={ArrowUp}
                      aria-label={`Send to ${name}`}
                    >
                      Send
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuIconTrigger
                        aria-label={`More actions for ${name}`}
                      />
                      <DropdownMenuContent>
                        <DropdownMenuItem onSelect={() => undefined}>Copy address</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => undefined}>Edit</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => undefined} tone="danger">
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                }
              />
            ))}
          </div>
        </Card>
      </Section>

      <Section
        title="Combobox and recipient field"
        description="The searchable picker the design system did not have. Combobox is the primitive — an editable combobox over caller-supplied groups, owning no data. RecipientField is the Send dialog's field built on it: your accounts, then your contacts, then a pasted address, with the caller owning the one useContacts() and one useAccounts() so a contact saved in the dialog shows up here. Click a field to open its list; the pixel gate drives that trigger for the clips below."
      >
        <div data-testid="ds-combobox" className="min-h-[560px]">
          <Card hover={false} className="h-full p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Combobox</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-3)]">
              Groups named by their visible label, options shaped like Row, the active option on
              <code className="mx-1 font-mono">--v2-surface-hover</code>. From <code className="font-mono">sm</code> up
              the list is a portaled popover; below it, inline under the field.
            </p>
            <div className="mt-4">
              <DsComboboxSpecimen />
            </div>
          </Card>
        </div>

        <div data-testid="ds-recipient-field" className="min-h-[560px]">
          <Card hover={false} className="h-full p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Recipient field</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-3)]">
              Your accounts, then your contacts, then a pasted address. Typing filters by name or
              address prefix; a pasted address collapses the list to one entry.
            </p>
            <div className="mt-4">
              <DsRecipientSpecimen caption="Empty query — every group" />
            </div>
          </Card>
        </div>

        <div data-testid="ds-recipient-paste" className="min-h-[560px]">
          <Card hover={false} className="h-full p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Pasted address</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-3)]">
              A known address collapses to its entry, with the kind it resolved to. Precedence is
              own account, then contact, then new.
            </p>
            <div className="mt-4">
              <DsRecipientSpecimen caption="Pasted known address" initialQuery={DS_ACME} />
            </div>
          </Card>
        </div>

        <div data-testid="ds-recipient-status" className="min-h-[560px]">
          <Card hover={false} className="h-full p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Contacts unavailable</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-3)]">
              Your accounts and paste keep working. The failure line is the one
              <code className="mx-1 font-mono">docs/product/screen-recipes.md</code> requires.
            </p>
            <div className="mt-4">
              <DsRecipientSpecimen
                caption="Contacts failed to load"
                contacts={[]}
                contactsError="We could not load your contacts."
              />
            </div>
          </Card>
        </div>

        <div data-testid="ds-recipient-chips" className="grid gap-4 sm:grid-cols-3">
          <DsRecipientSpecimen
            caption="Chosen — your account"
            value={{ address: DS_SAVINGS, name: 'Savings', kind: 'account' }}
          />
          <DsRecipientSpecimen
            caption="Chosen — saved contact"
            value={{ address: DS_ACME, name: 'Acme Services', kind: 'contact' }}
          />
          <DsRecipientSpecimen
            caption="Chosen — new address"
            value={{ address: DS_UNKNOWN, kind: 'new' }}
          />
        </div>

        {/* The remaining states, deterministic through the props and covered by
            the vitest suites rather than by a clip: a filtered Combobox, a
            pasted new address, no match, and contacts still loading. */}
        <div className="grid gap-5 lg:grid-cols-2">
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Filtered</h3>
            <div className="mt-4">
              <DsComboboxSpecimen initialQuery="ac" />
            </div>
          </Card>
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Pasted new address</h3>
            <div className="mt-4">
              <DsRecipientSpecimen caption="Not saved anywhere" initialQuery={DS_UNKNOWN} />
            </div>
          </Card>
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">No match</h3>
            <div className="mt-4">
              <DsRecipientSpecimen caption="Nothing saved matches" initialQuery="zzz" />
            </div>
          </Card>
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Contacts loading</h3>
            <div className="mt-4">
              <DsRecipientSpecimen caption="One-line skeleton" contacts={[]} contactsLoading />
            </div>
          </Card>
        </div>
      </Section>

      <Section
        title="Receive funds"
        description="The one Receive dialog: the address with an inline QR and Copy, one network rule, and the other ways to add money — nothing else asks to be read before the user sends."
      >
        <Card hover={false} className="max-w-xl p-5">
          <div className="rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-surface)] p-4">
            <p className="text-xs font-medium text-[var(--v2-ink-3)]">Haven wallet address</p>
            <p className="mt-2 break-all font-mono text-sm text-[var(--v2-ink)]">{sampleAddress}</p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button size="sm">Copy address</Button>
            </div>
          </div>
          {/* #2929: the QR is authored against white and a scanner reads its
              module contrast — the box stays fixed-white in both themes via
              `.v2-light-surface` (globals.css), as the dialog's does.
              #4307: one frame, and no visible caption — the alt text names
              the code and the address and Copy button above say what it
              holds, exactly as the dialog renders. */}
          <div className="v2-light-surface mt-4 rounded-[10px] border p-4">
            <div className="flex flex-col items-center">
              {dsReceiveQr ? (
                <img
                  src={dsReceiveQr}
                  alt="QR code for Operating wallet on Base"
                  className="h-[220px] w-[220px] rounded-lg"
                />
              ) : (
                <div className="h-[220px] w-[220px] animate-pulse rounded-lg bg-[var(--v2-surface-2)]" />
              )}
            </div>
          </div>
          {/* #4094 mockup note 9 (#4167): ONE network rule, one line. */}
          <p className="mt-4 text-xs leading-relaxed text-[var(--v2-ink-2)]">
            Send USDC on Base only. It arrives in about a minute and shows in Activity.
          </p>
          <div className="mt-4 rounded-[10px] border border-[var(--v2-border)] bg-[var(--v2-bg)] p-4">
            <p className="text-sm font-semibold text-[var(--v2-ink)]">Other ways to add money</p>
            <div className="mt-3 flex items-start gap-3">
              <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-[var(--v2-border)] bg-[var(--v2-surface)]">
                <Icon icon={CreditCard} className="h-4 w-4 text-[var(--v2-ink-2)]" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--v2-ink)]">Buy with card</p>
                <p className="mt-0.5 text-xs text-[var(--v2-ink-3)]">
                  Purchase USDC directly to your account via Coinbase. KYC is handled by Coinbase;
                  Haven never holds your funds.
                </p>
              </div>
            </div>
            <Button className="mt-3 w-full" trailingIcon>
              Buy with card
            </Button>
          </div>
        </Card>
      </Section>

      <Section
        title="Wallet and activity"
        description="Wallet identity and activity rows should make account context readable without making raw addresses the primary object."
      >
        <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
          <WalletIdentityBlock
            name="Operating wallet"
            network="Base"
            address={sampleAddress}
            balance="$4,280.35 available"
          />

          {/* #3810: the grouped dashboard row — `countLabel` renders the muted
                ×N beside the title, and `fiat` switches the amount to Amount's
                currency mode (a row never carries ≈, #3950/#4165). The dashboard's
                merchant-first activity list is this shape. The testid anchors
                the design-system clip (#3064 pattern); `Card` does not spread
                extra props, so the div carries it. */}
          <div data-testid="ds-activity-row">
            <Card hover={false} className="overflow-hidden">
              <Card.Header title="Recent agent activity" />
            <TransactionActivityRow
              direction="out"
              title="Agent payment"
              description={<MovementExample from="Research assistant" to="API provider" />}
              value="12.00"
              asset="USDC"
              status="Sent"
              statusTone="neutral"
            />
            {/* #3810: the grouped dashboard row — `countLabel` renders the
                muted ×N beside the title, and `fiat` switches the amount to
                Amount's currency mode, plain: a list row never carries ≈ —
                the mark is for totals and the detail panel (#4165). The
                dashboard's merchant-first activity list is this shape, and a
                confirmed row there carries no badge (#3897) — only pending
                and failed name their state. */}
            <TransactionActivityRow
              direction="out"
              title="api.vendor.com"
              description="Research assistant"
              value="36.00"
              countLabel="×3"
              fiat={{ amount: 134.5, currency: 'SEK' }}
            />
            <TransactionActivityRow
              direction="out"
              title="Agent payment"
              description={<MovementExample from="Research assistant" to="Cloud vendor" />}
              value="320.00"
              asset="USDC"
              status="Needs attention"
              statusTone="warning"
            />
            <TransactionActivityRow
              direction="out"
              title="Payment rejected"
              description={<MovementExample from="Research assistant" to="Unknown vendor" />}
              value="80.00"
              asset="USDC"
              failed
              status="Failed"
              statusTone="danger"
            />
            </Card>
          </div>
        </div>
      </Section>

      {/* #4096: the ledger mode — one row per transaction under day headers,
          where the dashboard preview above merges same agent / merchant / day
          into a "×N" row. */}
      <Section
        title="Activity ledger (day-grouped)"
        description="TransactionActivityRow's ledger mode (#4096, epic #4093): one row per transaction, grouped under the tinted TransactionActivityDayHeader day bands (“Today”, “Yesterday”, then short dates) — the second sanctioned band after Card.Header, on the table-header tokens with a full-width --v2-border hairline below (#4225). Rows within one day are separated by an inset --v2-border-subtle hairline that starts at the text column (insetDivider on every row after a day's first, #4165) — the un-merged counterpart of the dashboard's merged preview, which folds same agent / same merchant / same day into one ×N row. A ledger row with onOpen becomes a button: click or Enter/Space opens the shared TransactionDetailPanel, exactly as the account page's Activity tab will. Nothing inside a ledger row may be a control, so the accounting feed's badge rides extraBadges as a plain pill (#4266). A move between the user's own accounts is one row (the /transactions fold, #4265): the neutral two-way mark, an unsigned amount, and the bare TransactionMovement — the actor, then the two account names joined by the movement arrow, without From/To words."
      >
        <div className="max-w-xl">
          {/* #4288: the testid anchors the ledger clip — the day-grouped
              card with its same-day inset divider, which no other baseline
              pins. `Card` does not spread extra props, so the div carries it
              (the ds-activity-row pattern). */}
          <div data-testid="ds-activity-ledger">
            <Card hover={false} className="overflow-hidden">
              <div className="divide-y divide-[var(--v2-border)]">
                {transactionDayGroups(DS_LEDGER_ROWS, (row) => row.at).map((group) => (
                  <div key={group.dayKey}>
                    <TransactionActivityDayHeader label={group.label} />
                    {group.items.map((row, index) => (
                      <TransactionActivityRow
                        key={row.id}
                        insetDivider={index > 0}
                        direction={row.direction ?? 'out'}
                        title={row.title}
                        description={row.description}
                        value={row.value}
                        extraBadges={
                          row.accounting ? (
                            <AccountingBadge accounting={DS_LEDGER_ACCOUNTING} interactive={false} />
                          ) : undefined
                        }
                        asset="USDC"
                        timestamp={formatClockTime(row.at)}
                        onOpen={() => setDsLedgerOpened(row.title)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <p className="mt-3 text-xs text-[var(--v2-ink-3)]">
            {dsLedgerOpened
              ? `Opened "${dsLedgerOpened}" — the account page opens the shared TransactionDetailPanel from this row.`
              : 'Click a row (or press Enter) — the account page opens the shared TransactionDetailPanel from the row.'}
          </p>
        </div>
      </Section>

      {/* #4572: the phone row at 375px — the two acceptance cases the
          desktop-width ledger clip above cannot show. */}
      <Section
        title="Activity ledger on a phone"
        description="TransactionActivityRow below 640px (#4572): two bands, not three. The title line carries the title (truncating) and the amount, right-aligned; the description line carries the description and the clock time. Badges ride a subordinate line, so they can never squeeze the amount. The first row is a 40-character title; the second is the crowded worst case — long title, amount, a payment-status badge and an accounting badge; the third is a grouped ×N row. Rows under a day band show the clock time, never “29d ago”: the band already states the day."
      >
        <div className="max-w-[375px]">
          <div data-testid="ds-activity-ledger-phone">
            <Card hover={false} className="overflow-hidden">
              <div className="divide-y divide-[var(--v2-border)]">
                {transactionDayGroups(DS_PHONE_LEDGER_ROWS, (row) => row.at).map((group) => (
                  <div key={group.dayKey}>
                    <TransactionActivityDayHeader label={group.label} />
                    {group.items.map((row, index) => (
                      <TransactionActivityRow
                        key={row.id}
                        insetDivider={index > 0}
                        direction="out"
                        title={row.title}
                        description={row.description}
                        value={row.value}
                        countLabel={row.countLabel}
                        status={row.status}
                        statusTone={row.statusTone}
                        extraBadges={
                          row.accounting ? (
                            <AccountingBadge accounting={DS_LEDGER_ACCOUNTING} interactive={false} />
                          ) : undefined
                        }
                        fiat={row.fiat}
                        asset="USDC"
                        timestamp={formatClockTime(row.at)}
                        density="compact"
                        onOpen={() => setDsLedgerOpened(row.title)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <p className="mt-3 text-xs text-[var(--v2-ink-3)]">
            {dsLedgerOpened
              ? `Opened "${dsLedgerOpened}" — the account page opens the shared TransactionDetailPanel from this row.`
              : 'Click a row (or press Enter) — the account page opens the shared TransactionDetailPanel from the row.'}
          </p>
        </div>
      </Section>

      {/* #4908: the pieces the Sales mockup marked NEW (#4894, approved
          2026-11-16), added before any page consumes them. No screen uses
          them yet — #4900, #4901, #4904 and #4905 do. */}
      <Section
        title="Sales patterns"
        testId="ds-sales-patterns"
        description="The pieces the Sales mockup marked NEW, approved on #4894 (2026-11-16) and documented in design-system.md (#4908). Sale rows are product-first — the product is the title, the payer the subline — and a payment with no sale record titles “No product recorded” in ink-3 (mutedTitle); a sale row carries no badge, like a confirmed payment. The Sales StatusBadge family is Received (success, detail panel only), Not counted (neutral, a move from the owner's own agent or account), No longer offered (neutral, a product the seller no longer lists) and Not in your list (neutral, a product that sold but the seller's list never held). The Products card's header carries a routine freshness line in its actions slot — “Read from <host> · 4m ago” from timeAgo, then Read now — which is not BalanceFreshnessIndicator, the amber stale-read warning. Spending / Revenue on Analytics is Tabs as a page data-source switch, held in ?view= beside ?period=; Revenue hides the Agent facet. Revenue stacks products from --v2-series-* by index: five products, then one neutral “Other”, no refusal marker. The Sales By-day chart splits by where the money was received when a period has Stripe-held sales: “In Haven” (index 0) and “In Stripe” (index 1), a zero segment dropped. Off, the Settings Sales section says “Keys not accepted while off” on a `SettingsRow`, with the status row above it carrying the switch. The show-once credential block is the copy-a-string shape, extracted in #4905 as ShowOnceCredentialBlock and used by PaymentCredentialsModal, ReplaceSigningKeyModal and the Sales key dialog. A payer row on the Payers tab and a product row in the Products table open the Overview filtered to them: the row's NAME is the link, never the row, carrying the page's period as the list codec writes it, and Analytics' By product card passes no href so it stays unlinked."
      >
        <div className="grid items-start gap-5 lg:grid-cols-2" data-testid="ds-sales-specimens">
          {/* #4981: first in the grid, so its clip test can isolate it (a multi-track
              grid keeps the cells above a sample, which would push it under the fold). */}
          <div className="lg:col-span-2" data-testid="ds-sales-received-chart">
            <Card hover={false} className="p-5">
              <h3 className="mb-3 text-sm font-semibold text-[var(--v2-ink)]">Revenue by where received</h3>
              <StackedBarChart
                days={DS_RECEIVED_DAYS}
                currency="USD"
                ariaLabel={DS_RECEIVED_SUMMARY}
                formatValue={dsMoney}
                formatTick={(n, step) => formatAnalyticsTick(n, step, 'USD')}
                hideRefusals
              />
            </Card>
          </div>

          <div data-testid="ds-sales-ledger">
            <Card hover={false} className="overflow-hidden">
              <TransactionActivityDayHeader label="Today" />
              <TransactionActivityRow
                direction="in"
                title="Chat completion"
                description={
                  <>
                    Wallet <Address value={sampleAddress} />
                  </>
                }
                value="0.42"
                asset="USDC"
                timestamp="14:05"
                density="compact"
              />
              <TransactionActivityRow
                insetDivider
                direction="in"
                title="No product recorded"
                mutedTitle
                description="Acme Research"
                value="1.00"
                asset="USDC"
                timestamp="13:48"
                density="compact"
              />
            </Card>
          </div>

          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Sales status</h3>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {Object.values(SALES_STATUS).map((presentation) => (
                <StatusBadge key={presentation.label} tone={presentation.tone}>
                  {presentation.label}
                </StatusBadge>
              ))}
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              Read from <code className="rounded bg-[var(--v2-surface)] px-1">SALES_STATUS</code>,
              the map the vocabulary test walks against the Sales table under § StatusBadge. Received is the
              detail panel&rsquo;s status for a sale; a ledger row carries none.
            </p>
          </Card>

          <div data-testid="ds-sales-freshness">
            <Card hover={false} className="overflow-hidden">
              <Card.Header
                title="Products"
                actions={
                  <>
                    <span className="text-xs text-[var(--v2-ink-3)]">
                      Read from api.example.com · {timeAgo(dsReadAt)}
                    </span>
                    <Button size="sm" variant="ghost">
                      Read now
                    </Button>
                  </>
                }
              />
              <div className="px-5 py-4">
                <p className="text-sm text-[var(--v2-ink-2)]">
                  A routine timestamp, not a warning: a failed read is an InlineAlert below the
                  header instead.
                </p>
              </div>
            </Card>
          </div>

          <Card hover={false} className="p-5">
            <Tabs
              ariaLabel="Analytics"
              value={dsSalesView}
              onChange={setDsSalesView}
              tabs={[
                { value: 'spending', label: 'Spending' },
                { value: 'revenue', label: 'Revenue' },
              ]}
            />
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              ?view={dsSalesView}&amp;period=30d —{' '}
              {dsSalesView === 'revenue'
                ? 'the page reads sales; the Agent facet is hidden.'
                : 'the page reads spend; the Agent facet shows.'}
            </p>
          </Card>

          <Card hover={false} className="p-5 lg:col-span-2">
            <h3 className="mb-3 text-sm font-semibold text-[var(--v2-ink)]">Revenue by product</h3>
            <StackedBarChart
              days={DS_REVENUE_DAYS}
              currency="USD"
              ariaLabel={DS_REVENUE_SUMMARY}
              formatValue={dsMoney}
              formatTick={(n, step) => formatAnalyticsTick(n, step, 'USD')}
            />
          </Card>

          {/* #4983: the Settings → Business Sales section, one `SettingsSection`
              like Accounting — the status row carries the switch, and the
              keys-off row states what off means. */}
          <SettingsSection
            title="Sales"
            description="The status row carries the switch; the keys-off row says what off means."
          >
            <SettingsRow
              label="Status"
              value={<StatusBadge tone="neutral">Off</StatusBadge>}
              action={
                <Button size="sm" variant="ghost">
                  Turn on Sales
                </Button>
              }
            />
            <SettingsRow
              label="Sales keys"
              value="Keys not accepted while off"
              detail="Sales reports from your seller are refused until Sales is on again."
            />
          </SettingsSection>

          <Card hover={false} className="p-5">
            <h4 className="text-sm font-medium text-[var(--v2-ink)]">Sales key</h4>
            <p className="mt-1 text-sm leading-relaxed text-[var(--v2-ink-2)]">
              Shown once. Copy it now; afterwards only its prefix is shown.
            </p>
            <div className="mt-2">
              {/* #4905: the extracted ShowOnceCredentialBlock in its creating
                  state, which opens on the value (`revealable` is the optional
                  masked Show / Hide shape a later view may use). */}
              <ShowOnceCredentialBlock
                value={DS_SAMPLE_SALES_KEY}
                maskedValue="sk_merchant_3f9a••••••••••••"
                label="Sales key"
              />
            </div>
          </Card>
        </div>
      </Section>

      <Section
        testId="ds-list-controls"
        title="List controls — ListToolbar, FacetMenu, PeriodPicker"
        description="The one pattern for search, filters, sort, period, count and no-match on every list (#4110, epic #4108). A page declares its noun, facets, optional Sort and Period, and an actions slot; the toolbar owns layout, keyboard, the phone sheet, chips, count and copy. State lives in the URL through list-url-codec + useListUrlState. Full rules: the List controls section of design-system.md."
      >
        <div className="grid gap-6">
          <ListControlsState label="Default — browser-filtered, every keystroke re-renders the rows; Status is multi-select, Budget single-select, Sort is a chip (this list has no sortable headers). Account has one value, so it is hidden. No filter is active, so there is no status row: the count sits on the list summary line below the card.">
            <ListControlsExample testId="ds-list-controls-default" />
          </ListControlsState>
          <ListControlsState label="Filtered — the status row appears to hold a removable chip per filter and Clear filters; the count stays on the summary line and reads “{shown} of {total}”, announced politely.">
            <ListControlsExample
              testId="ds-list-controls-filtered"
              initial={{ ...DS_LIST_EMPTY, q: 'at', facets: { ...DS_LIST_EMPTY.facets, status: ['active'] } }}
            />
          </ListControlsState>
          <ListControlsState label="No match — the shared ListNoMatch state sits where the rows were; the toolbar stays so the user can edit what caused it.">
            <ListControlsExample testId="ds-list-controls-no-match" initial={{ ...DS_LIST_EMPTY, q: 'zzz' }} />
          </ListControlsState>
          <ListControlsState label="Loading — the count is a placeholder until the list answers.">
            <ListControlsExample testId="ds-list-controls-loading" loading />
          </ListControlsState>
          <ListControlsState label="Phone — below 640px (forced here with layout=&quot;phone&quot;) the facets collapse into “Filters (n)”. The bottom sheet applies each tap live; its footer only closes and names the applied count. The actions slot keeps its own row after search and Filters, hugging its content (#4150) — the shared export action in demo state.">
            <div className="max-w-[375px]">
              <ListControlsExample
                testId="ds-list-controls-phone"
                layout="phone"
                initial={{ ...DS_LIST_EMPTY, facets: { ...DS_LIST_EMPTY.facets, status: ['active'] } }}
                actions={<ExportCsvDrawing />}
              />
            </div>
          </ListControlsState>
          <ListControlsState label="Server-filtered, with totals — the search commits once per 300ms pause (Enter at once, Escape clears), so one request per pause. Export CSV sits in the actions slot; Period offers a custom range. The count sits on the left of the summary line, the page's totals (summary) on the right.">
            <ServerListControlsExample />
          </ListControlsState>
          <ListControlsState label="The export action (#4328) — the actions slot's Export CSV is one shared piece (ListExportAction + useListExport): the page supplies the request, the enabled gate, the empty copy and the filename prefix; the action owns busy, fetch, download and notices. Drawn here in its states — idle, preparing (aria-busy), disabled, the two empty notices and a refusal. Demo state; nothing is wired to a request. Export on any list page goes through it.">
            <ExportActionStatesExample />
          </ListControlsState>
          <ListControlsState label="Paging — a paged list's card ends with its footer row while pages remain: a hairline, then a centred “Show N more” (N = what the next page adds, at most the page size) in ink-2, “Loading…” while it fetches. Once every page is loaded the footer is gone and the card ends with its last row.">
            <PagedListExample />
          </ListControlsState>
          <ListControlsState label="A list disclosure row (#5203) — a secondary, named group of a list's rows behind one button, closed by default, naming the group and its size in both states: “Show 2 revoked” collapsed, “Hide 2 revoked” open. It is a plain button reached by Tab, with the filter group row's chevron and focus ring, and it carries its own top hairline in a page list. The group's rows render below it, in a region the component owns — a second DetailList, because a DetailList is a dl and the button cannot sit inside one. The row stays mounted and does not move when it opens; only its text and chevron change. It is not paging (that is ListShowMore) and not the desktop menus' option-group row (a menuitem). The open instance here is interactive.">
            <ListDisclosureRowExample />
          </ListControlsState>
          <ListControlsState label="FacetMenu and PeriodPicker on their own — a pill facet (toggle buttons, aria-pressed) for a short category list, a single-select menu whose page default is not All (untinted at its default; tinted once changed), and the Analytics period: presets only, no All time, untinted at its 30-day default. Menu rows draw RadioMark (menuitemradio) or CheckboxMark (menuitemcheckbox).">
            <FacetPrimitivesExample />
          </ListControlsState>
          <ListControlsState label="No All row — a single-select facet whose every value is a real choice (allLabel: null): Agents' Archived, Hidden by default. The default is untinted and raises no chip; Shown is a filter, and removing its chip returns to Hidden. A string allLabel renames the All row instead.">
            <NoAllFacetExample />
          </ListControlsState>
          <ListControlsState label="A collapsed option group (#4452, #4512) — a facet's long tail hides behind one disclosure row whose text carries the group's state: “Show 4 inactive” collapsed, “Hide 4 inactive” open, “4 inactive” locked. Ungrouped rows come first, then one toggle per group. The toggle is a menuitem with aria-expanded, so arrows, Home and End reach it, and it stays mounted when the group expands: focus is not lost and the next arrow continues from it. Expanding scrolls the first revealed row into view. A group holding the selected value is open on every render and cannot be collapsed: it reads as a state, carries aria-disabled (never disabled, which would drop it out of the arrow walk) and keeps its focus ring. The second menu is that locked render. The phone sheet draws the same split as a Tab-reachable disclosure button.">
            <GroupedFacetExample />
          </ListControlsState>
        </div>
      </Section>

      <Section
        title="Section with row actions in ⋯ (manage pattern)"
        description="How a detail-page section manages a list (#3695; owner decision 4 on #4258, 2026-10-22, landed in the design system by #4259 and to be adopted by the agent page's Spending section in #4261). The heading sits ABOVE the card; a description is optional and appears only when it tells the reader something the heading and the card don't (#4476) — this specimen has none, and the heading carries the gap to the card. Each row's ⋯ menu holds that row's actions (Edit budget, then Stop budget… under a separator, danger tone) AND the section's add (Add budget) — no visible Edit, Stop or Add buttons compete with the rows, and the row's identity rides on the trigger's aria-label. Choosing Add opens the form in place. A section with no rows has no menu to hold the add, so it keeps a visible add (Set budget, a ghost button). This replaced the action-footer pattern, and then the visible row buttons it gave way to."
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="v2-text-h3 mb-3 text-[var(--v2-ink)]">Spending</h3>
            <Card hover={false} className="p-5 md:p-6">
              <div className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[var(--v2-ink)]">250 USDC per week</p>
                  <p className="truncate text-xs text-[var(--v2-ink-3)]">to any recipient</p>
                  <div className="mt-2">
                    <BudgetMeter
                      usedPercent={25}
                      label="USDC budget used"
                      caption={dsMeterCaption(DS_SPENDING_ROW)}
                    />
                  </div>
                </div>
                <DropdownMenu>
                  <DropdownMenuIconTrigger
                    aria-label="Budget options 250 USDC per week"
                  />
                  <DropdownMenuContent align="right">
                    <DropdownMenuItem onSelect={() => toast.info('Edit budget')}>Edit budget</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => toast.info('Add budget')}>Add budget</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem tone="danger" onSelect={() => toast.error('Stop budget (demo only)')}>
                      Stop budget…
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </Card>
          </div>
          <div>
            <h3 className="v2-text-h3 mb-3 text-[var(--v2-ink)]">Spending</h3>
            <Card hover={false} className="p-5 md:p-6">
              <p className="text-sm text-[var(--v2-ink-2)]">No budget yet.</p>
              <Button size="sm" variant="ghost" className="mt-2">Set budget</Button>
            </Card>
          </div>
        </div>
      </Section>

      <Section
        title="Settings section (heading above the card)"
        description="Settings pages follow the detail-page section rule (#4357, owner decision 2026-10-23): the shared `SettingsSection` (`components/ui/SettingsSection.tsx`) renders the sentence-case `v2-text-h3` heading ABOVE the card, with an optional description and any note under it; the card holds only the hairline-divided rows. The description is optional (#4476) — it appears only when it tells the reader something the heading and the card don't, and the heading keeps its gap to the card when neither a description nor a note is present (the Data specimen on the right). Unlike the Manage pattern above — which does NOT extend to settings — a settings row keeps its visible actions (Connect / Settings), not a ⋯ menu. Callers never hand-write the shape; the component's props (title, description, note, action, children) stay identical wherever the section is used — `action` is the optional trailing link added by #4475, shown in the next section. A row can also carry content under its label/action line through the optional `below` slot (#4478): a disclosure, an inline alert or a state note that belongs to the whole row. The slot is full-bleed, so a divided section can meet the card edge; content that should align with the row's text wraps itself in `px-6`. The Agent specimen shows the plain-language disclosure variant inside it."
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <SettingsSection
            title="Accounting"
            description="Connect your accounting provider."
            note="Fortnox and Accounted are live today."
          >
            <SettingsRow
              label="Fortnox"
              detail="Connected to ACME AB."
              action={<Button size="sm" variant="ghost">Settings</Button>}
            />
            <SettingsRow label="Visma eAccounting" detail="Coming soon." />
          </SettingsSection>
          <SettingsSection title="Data">
            <SettingsRow label="Export data" detail="Download everything as CSV." />
          </SettingsSection>
          <SettingsSection
            title="Agent"
            description="The agent Settings tab's Tax declaration row (#4477) is the first consumer of the row's full-width slot."
          >
            <SettingsRow
              label="Tax declaration"
              detail="Required before your agent can pay for tax software."
              action={<Button size="sm" variant="ghost">Edit</Button>}
              below={
                <div className="px-6 pb-4">
                  <details className="group">
                    <summary className="flex w-full cursor-pointer select-none list-none items-center justify-between rounded text-sm text-[var(--v2-ink)] [&::-webkit-details-marker]:hidden">
                      What gets sent
                      <Icon
                        icon={ChevronDown}
                        className="h-4 w-4 flex-shrink-0 text-[var(--v2-ink-3)] transition-transform group-open:rotate-180"
                      />
                    </summary>
                    <p className="mt-3 border-t border-[var(--v2-border)] pt-3 text-sm text-[var(--v2-ink-2)]">
                      Haven sends your agent&apos;s name, its spending limit and the payments it made to your
                      tax software. It does not send your passkeys, your wallet keys or your balance.
                    </p>
                  </details>
                </div>
              }
            />
          </SettingsSection>
        </div>
      </Section>

      <Section
        title="Section heading with a trailing link"
        description="The detail-page section rule's heading, with one optional trailing link (#4475, owner-approved 2026-10-27). The heading and the link share one baseline-aligned row: the heading leads, the link trails, and the link is a LINK — a Next Link styled as a text link (brand ink, underline on hover, the one focus ring) that navigates to the fuller surface. It is never a button, because it never acts on the section's content; a row action stays in the row, and a section-level action that changes state stays a Button in the card. Below sm — or whenever the heading fills the row — the link wraps onto its own line under the heading, left aligned, so a phone never squeezes the heading to make room. The heading keeps its gap to the card when there is no description (right), and the description supplies it when there is one (left). SettingsSection composes the same heading block, so a settings section gets the slot without a second shape; every existing settings caller passes no action and is unchanged."
      >
        <div data-testid="ds-section-heading-action" className="grid gap-5 lg:grid-cols-2">
          {/* The detail-page shape: SectionHeading above a Card, no SettingsSection. */}
          <div>
            <SectionHeading
              title="Signers"
              description="Accounts that can approve payments from this Haven account."
              action={
                <Link
                  href="/accounts"
                  className="rounded-sm text-sm font-medium text-[var(--v2-brand)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80"
                >
                  View all
                </Link>
              }
            />
            <Card hover={false}>
              <Card.Section divided>
                <Row title="Operating account" subtitle="Approved 12 Oct 2026" />
                <Row title="Treasury account" subtitle="Approved 3 Nov 2026" />
              </Card.Section>
            </Card>
          </div>
          {/* The settings shape: the same heading block through SettingsSection. */}
          <SettingsSection
            title="Passkeys and wallets"
            action={
              <Link
                href="/settings"
                className="rounded-sm text-sm font-medium text-[var(--v2-brand)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80"
              >
                View all
              </Link>
            }
          >
            <SettingsRow label="MacBook Pro" detail="Added 2 Sept 2026." />
            <SettingsRow label="Ledger Nano X" detail="Added 14 Oct 2026." />
          </SettingsSection>
        </div>
      </Section>

      <Section
        title="Detail list"
        description="The divided label/value list (#4475): rows of label, value and optional trailing actions, hairline-divided, with the label column stacking over the value below sm. It is an EXTRACTION, not a new pattern — AgentRulesSummary already shipped exactly this dl (160px label track, 120px when compact, ink-3 label over an ink value with an optional ink-3 helper), and the account Security tab needs the same list with a trailing-actions column. AgentRulesSummary now renders through it, so the connect flow's approval step and the agent-rules specimen below are the same component. The trailing-actions column is the one addition: a third auto track at sm and up, right aligned, so a Remove or Edit sits on the value's line; below sm the row is one column and the actions stack under the value. The list owns no outer margin — the caller spaces it."
      >
        <div data-testid="ds-detail-list" className="grid gap-5 lg:grid-cols-2">
          <Card hover={false} className="p-5">
            <DetailList
              items={[
                {
                  label: 'Account',
                  value: 'Operating account',
                  helper: 'The Haven account this passkey approves.',
                  actions: (
                    <Button size="sm" variant="ghost">
                      Remove
                    </Button>
                  ),
                },
                {
                  label: 'Added',
                  value: '2 Sept 2026',
                  actions: (
                    <Button size="sm" variant="ghost">
                      Remove
                    </Button>
                  ),
                },
                { label: 'Last used', value: 'Yesterday, 14:02' },
              ]}
            />
          </Card>
          <Card hover={false} className="p-4">
            <DetailList
              density="compact"
              items={[
                { label: 'Agent name', value: 'Research assistant', helper: 'This agent can request payments using its Haven credential.' },
                { label: 'Spend from', value: 'Operating wallet' },
                { label: 'Budget', value: '250 USDC per day' },
              ]}
            />
          </Card>
        </div>
      </Section>

      <Section
        title="Wallet-gate captions"
        description="When an action is gated on a connected / correctly-networked wallet, render a quiet info-icon caption above the (disabled) primary button — NEVER a yellow alert block beside or instead of the button. The yellow background reads as interactive. Helpers live in `OnchainActionGate` / `NetworkGate` and apply everywhere automatically."
      >
        <Card hover={false} className="p-5">
          <div className="space-y-4">
            <div>
              <p
                role="status"
                className="mb-2 flex items-start gap-2 text-xs text-[var(--v2-ink-3)]"
              >
                <Icon icon={Info} className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                <span>Connect your account owner wallet to update this agent budget.</span>
              </p>
              <div className="flex gap-3">
                <Button variant="ghost" className="flex-1">Back</Button>
                <Button disabled className="flex-1">Update budget</Button>
              </div>
            </div>
            <div>
              <p
                role="status"
                className="mb-2 flex items-start gap-2 text-xs text-[var(--v2-ink-3)]"
              >
                <Icon icon={Info} className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                <span>
                  Connected wallet 0x9999…9999 is not this account&apos;s owner. Switch to the
                  owner wallet 0xeeee…eeee to continue.
                </span>
              </p>
              <div className="flex gap-3">
                <Button variant="ghost" className="flex-1">Back</Button>
                <Button disabled className="flex-1">Update budget</Button>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-[var(--v2-ink-3)]">
              <span className="font-medium text-[var(--v2-ink-2)]">Pattern:</span> caption above, disabled
              primary button below. For a network-mismatch the same caption sits above a ghost{' '}
              <code className="rounded bg-[var(--v2-surface)] px-1">Switch wallet to {'{chain}'}</code>{' '}
              button (white background, brand focus ring) instead of the primary action. A wallet
              that is connected but is not the account&apos;s owner gets the second caption
              (`wrong_wallet` in `useAccountOperationGate`, #2073): it names both addresses, because
              &quot;connect a wallet&quot; would send the user back to the wallet they already
              connected. In-flow, the connect control reads &quot;Switch wallet&quot; in the
              same case (the header wallet pill left the top bar in #3825).
            </p>
          </div>
        </Card>
      </Section>

      <Section
        title="Copy conventions"
        description="The words we use are part of the design system. Follow these rules so the product reads as one voice."
      >
        <Card hover={false} className="p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Account, not Safe</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Users see <span className="font-medium">account</span>. The Safe contract
                abstraction stays behind this vocabulary — the code now names it{' '}
                <code className="text-xs">accountId</code>,{' '}
                <code className="text-xs">SmartAccount</code> and friends (renamed
                in #2913). The word{' '}
                <em>Safe</em> should not appear in any rendered string.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Sentence case</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Modal titles, section headings, button labels — all sentence case. <em>"Edit agent"</em>,
                not <em>"Edit Agent"</em>. <em>"Update budget"</em>, not <em>"Update Budget"</em>.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Money is calm</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Amount text stays neutral ink — even for outgoing payments. The direction icon carries the
                colour signal (green / sky / red). Don&apos;t tint amounts unless they failed.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Action verbs match the noun</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Pause the <em>agent</em>, not <em>requests</em>. Revoke the <em>budget</em>, not{' '}
                <em>access</em>. The label should describe the user&apos;s mental model, not the
                implementation detail.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Confirm destructive actions</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Anything that can&apos;t be reversed (revoke, remove account, remove token budget, delete
                agent) opens a <code className="text-xs">ConfirmDialog</code> with a clear destructive
                button label. Reversible actions (pause / resume) don&apos;t need confirmation.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Quiet for hints, loud for failures</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Wallet gates, summary captions, "loaded results" — caption-grey. Errors and failed states
                — danger red. Don&apos;t mix the two.
              </p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button variant="ghost" size="sm" onClick={() => setInfoModalOpen(true)}>
              Open paged explainer
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setComingSoonOpen(true)}>
              Open compact dialog
            </Button>
          </div>
        </Card>
      </Section>

      <Section
        title="Info modals (InfoStep + InfoNote)"
        description="Multi-step explainer modals (Using your agent) use the paged InfoModal primitive. Inside each page, compose with `InfoStep` for numbered explanations and `InfoNote` for footnotes / tinted asides — both export from `@/components/InfoModal`."
      >
        <Card hover={false} className="p-5">
          <p className="text-xs leading-relaxed text-[var(--v2-ink-3)]">
            Open <code className="rounded bg-[var(--v2-surface)] px-1">UsingYourAgentInfo</code> from the
            dashboard to see it in flight. Helpers in <code className="rounded bg-[var(--v2-surface)] px-1">InfoModal.tsx</code>:
          </p>
          <ul className="mt-3 space-y-1.5 text-xs leading-relaxed text-[var(--v2-ink-2)]">
            <li>
              <code className="rounded bg-[var(--v2-surface)] px-1">&lt;InfoStep number={1} title="..."&gt;</code>{' '}
              — numbered brand-soft circle + 14px title + 13px body. Use 1–3 per page.
            </li>
            <li>
              <code className="rounded bg-[var(--v2-surface)] px-1">&lt;InfoNote label="..."&gt;</code>{' '}
              — tinted footnote box for caveats / "where do I find this?" asides.
            </li>
          </ul>
          <p className="mt-3 text-xs leading-relaxed text-[var(--v2-ink-3)]">
            <span className="font-medium text-[var(--v2-ink-2)]">Don&apos;t inline 11px helper text</span> —
            grep the codebase: if you see <code className="text-xs">text-[10px]</code> or{' '}{/* literal examples shown to the reader — design-lint-disable-line */}
            <code className="text-xs">text-[11px]</code>{/* design-lint-disable-line */} inside a modal, it&apos;s probably a missed
            migration. Bump to <code className="text-xs">text-xs</code> or compose with the helpers.
          </p>
        </Card>
      </Section>

      <Section
        title="Modal"
        description="Use the shared Modal for every dialog shell. It keeps focus, Escape, focus return, backdrop treatment, and short-viewport scrolling consistent while callers compose the content."
      >
        <Card hover={false} className="p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Anatomy</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Title, an optional subtitle, a close button, the body, and an optional footer. Every
                dialog reads the same, top to bottom.
              </p>
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => setSingleScreenFooterOpen(true)}>
                Open a single-screen dialog
              </Button>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Close button</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                On by default. Opt out only when another control is the dismiss — a confirmation&apos;s
                Cancel. A dialog that guards closing while busy passes{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">closeButtonDisabled</code> so the ✕
                is guarded too.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Field labels</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Sentence case, <code className="rounded bg-[var(--v2-surface)] px-1">text-sm font-medium</code>{' '}
                in ink. Uppercase, letter-spaced labels are retired.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Open-time focus</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                The body&apos;s first focusable element, never the ✕. The ✕ is the fallback only when the
                body has nothing focusable in it.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Widths</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                <code className="rounded bg-[var(--v2-surface)] px-1">sm</code> for one question,{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">md</code> (default) for a one- or
                two-field form, <code className="rounded bg-[var(--v2-surface)] px-1">lg</code> for a list
                manager, <code className="rounded bg-[var(--v2-surface)] px-1">xl</code> for a multi-screen
                flow. Width follows the content, not the page.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Long content</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                The panel caps at the viewport and only its body scrolls, keeping the header and actions available.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Placement</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Centred by default. A flow whose screens change height in one dialog passes{' '}
                <code className="rounded bg-[var(--v2-surface)] px-1">placement=&quot;top&quot;</code> so the header holds
                still and the body grows downward.
              </p>
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => setTopModalOpen(true)}>
                Open top-anchored modal
              </Button>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Close behavior</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Backdrop, Escape, and the close button dismiss ordinary dialogs. Disable only the affordances an active execution step must protect.
              </p>
            </div>
          </div>
        </Card>

        <Card hover={false} className="mt-4 p-5">
          <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Footer — the owner&apos;s choice</h3>
          <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
            Two dialog kinds, two footer rules. A <em>multi-screen</em> dialog uses{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1">DialogActions</code>: equal halves, stacking
            below <code className="rounded bg-[var(--v2-surface)] px-1">sm</code>. A <em>single-screen</em>{' '}
            dialog uses right-aligned, content-width buttons. The alternative — one footer shape everywhere —
            is shown beside it; the owner picks on the PR that introduced this section.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSingleScreenFooterOpen(true)}>
              Single-screen footer (shipped rule)
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMultiScreenFooterOpen(true)}>
              Single-screen with DialogActions (alternative)
            </Button>
          </div>
        </Card>
      </Section>

      <Section
        title="Milestone"
        description="One pattern for a moment worth noticing (#4702), at three strengths. Peak plays check-pop plus the bloom, once, for a first in your Haven life. Step plays check-pop only, on a change you watch happen. Live fades a row in from a soft brand-soft wash, on a row that arrives while the page is open. It wraps its child, so the size stays the caller's; each specimen is static until Replay."
        testId="ds-milestone"
      >
        <div className="grid gap-5 lg:grid-cols-3">
          <MilestoneSpecimen strength="peak" label="Peak — check-pop + bloom">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--v2-success-soft)] ring-1 ring-inset ring-success/25 shadow-button">
              <Icon icon={Check} className="h-7 w-7 text-[var(--v2-success)]" strokeWidth={2.4} />
            </span>
          </MilestoneSpecimen>
          <MilestoneSpecimen strength="step" label="Step — check-pop only">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--v2-success-soft)]">
              <Icon icon={Check} className="h-6 w-6 text-[var(--v2-success)]" />
            </span>
          </MilestoneSpecimen>
          <MilestoneSpecimen strength="live" label="Live — a row that arrives">
            <Row
              leading={<Icon icon={ArrowDown} className="h-4 w-4" />}
              leadingTone="success"
              title="125.00 USDC received"
              subtitle="From Acme Services · just now"
            />
          </MilestoneSpecimen>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-[var(--v2-ink-3)]">
          Under <code className="rounded bg-[var(--v2-surface)] px-1">prefers-reduced-motion: reduce</code> the
          component does not opt in to the class at all, so the final state is there straight away and the
          screen-reader announcement is kept. It owns no live region: the caller announces.
        </p>
      </Section>

      <Section
        title="DialogResult"
        description="A dialog's outcome screen, in one place (#4564). Three states — busy, success, error — with the same icon circle, title and description rhythm, so Edit budget, Edit agent and Fund merchant cannot drift. It owns the centred block only; the action row stays the caller's, in Modal's footer. Success plays Milestone Step (#4702); busy and error do not animate."
        testId="ds-dialog-result"
      >
        <DialogResultShowcase />
        <p className="mt-4 text-xs leading-relaxed text-[var(--v2-ink-3)]">
          The busy state uses the shared <code className="rounded bg-[var(--v2-surface)] px-1">Spinner</code>{' '}
          (#4563), whose rotation is gated behind <code className="rounded bg-[var(--v2-surface)] px-1">motion-safe:</code>.
          Tone is the state&apos;s, never the caller&apos;s.
        </p>
      </Section>

      <Section
        title="Receive dialog"
        description="The ONE receive dialog (#4094) — every funding entry point opens it: the dashboard money card's Receive, the first-run guide's Add funds step, the low-balance attention item, the accounts overview's Add funds link, and account detail's Receive button. The caller picks the account (the dashboard's account picker when there is more than one). In order: the account card; the Haven wallet address with a QR code, Copy, and an explorer link; ONE network rule — 'Send USDC on <network> only' (one token, never ETH — agents spend USDC, and a receive screen that lists tokens the product never spends invites the wrong deposit); then 'Other ways to add money', gated on the SELECTED account's chain (#3478): 'Get test USDC' on a test network, 'Buy with card' on Base when the Coinbase Onramp app id is configured. An unresolved chain gets no network instruction and no default (#1844): a warning banner and a Refresh page action instead of a guessed network — no address, no QR, no faucet, no onramp."
      >
        <Card hover={false} className="p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">One token, one network</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                The network rule sits on the address — the one sentence a person must read before they
                act on it. One token, one network, no second list to reconcile.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--v2-ink)]">A refusal, not a guess</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
                Without a resolved chain the dialog names no network and shows nothing network-addressed —
                funds sent on the wrong network are usually unrecoverable, so the next action is an
                honest <em>Refresh page</em>, not a default.
              </p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button variant="ghost" size="sm" onClick={() => setReceiveDialogOpen(true)}>
              Open the Receive dialog
            </Button>
          </div>
        </Card>
      </Section>

      <Section
        title="States"
        description="Important Haven screens need stable loading, empty, and error states because AI-generated UX often only covers the happy path."
      >
        <div className="grid gap-5 lg:grid-cols-3">
          <LoadingCard />
          <EmptyState
            title="No agent budgets yet"
            body="Create a budget to let an agent make payments within rules you control."
            action={<Button size="sm">Create agent budget</Button>}
          />
          <EmptyState
            title="We could not load this wallet"
            body="Check your network connection, then try again. Existing agent budgets are unchanged."
            action={<Button size="sm" variant="ghost">Try again</Button>}
          />
        </div>
      </Section>

      <Section
        title="Loading states — RouteLoading and the activity-row skeleton"
        description="Two shapes that already shipped ten and four times over, now one each. RouteLoading is the route and auth fallback: one brand dot, one ink tone, and a visible Loading… label that is also the element's accessible name (role=status, aria-busy, aria-live=polite). TransactionActivityRowSkeleton stands in for a ledger row at the row's own density — comfortable for the ledgers, compact for the dashboard preview, where it keeps the amount placeholder and the 72px desktop height."
        testId="ds-loading-states"
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <Card hover={false} className="p-5">
            <p className="text-sm font-medium text-[var(--v2-ink-2)]">RouteLoading</p>
            <div className="mt-4">
              <RouteLoading />
            </div>
            <div className="mt-4">
              <RouteLoading label="Loading account…" />
            </div>
          </Card>
          <Card hover={false} className="overflow-hidden">
            <Card.Header title="TransactionActivityRowSkeleton" />
            <div
              className="divide-y divide-[var(--v2-border)]"
              role="status"
              aria-busy="true"
              aria-live="polite"
              aria-label="Loading activity"
            >
              <TransactionActivityRowSkeleton />
              <TransactionActivityRowSkeleton density="compact" />
            </div>
          </Card>
        </div>
      </Section>

      <Section
        title="EmptyState — sizes, the in-card form, and the load-error shape"
        description="One primitive for every absence. The dashed shell is a filled surface, so inside a Card it must be dropped with `bare` — otherwise the card holds a second filled surface, which the surface-hierarchy rule forbids."
        testId="ds-empty-state"
      >
        <div className="grid gap-5 lg:grid-cols-3">
          <EmptyState
            title="No agents yet"
            body="Connect an agent to let it make payments within rules you control."
            action={<Button size="sm">Connect an agent</Button>}
          />
          <EmptyState
            size="compact"
            title="No payments yet"
            body="Payments your agents make appear here."
          />
          <EmptyState size="inline" title="No budget set yet" />
        </div>
        <div className="grid gap-5 lg:grid-cols-2">
          <Card hover={false} className="p-5" data-testid="ds-empty-state-in-card">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">In-card form — `bare`</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
              The same state inside a Card, with no shell of its own. This is the dashboard
              Transactions card&apos;s shape.
            </p>
            <div className="mt-4">
              <EmptyState
                bare
                size="compact"
                title="No payments yet"
                body="Payments your agents make appear here."
              />
            </div>
          </Card>
          <Card hover={false} className="p-5" data-testid="ds-empty-state-load-error">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Load-error shape</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
              &quot;&lt;Thing&gt; could not load&quot;, what is still true, and a <strong>Try again</strong> button
              (screen-recipes SR:676).
            </p>
            <div className="mt-4">
              <EmptyState
                bare
                tone="danger"
                icon={<Icon icon={OctagonAlert} className="h-full w-full" />}
                title="Agent budgets could not load"
                body="Existing agent budgets are unchanged."
                action={<Button size="sm" variant="ghost">Try again</Button>}
              />
            </div>
          </Card>
          <Card hover={false} className="p-5" data-testid="ds-empty-state-align-start">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">In left-aligned content — `align=&quot;start&quot;`</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--v2-ink-2)]">
              Where the state sits in a left-aligned column and must line up with it. This is the agent
              page&apos;s Spending card with no budget: the line and the button share the left edge.
            </p>
            <div className="mt-4">
              <p className="text-sm font-medium text-[var(--v2-ink-2)]">Budget</p>
              <div className="mt-3">
                <EmptyState size="inline" bare align="start" title="No budget yet." />
                <Button size="sm" variant="ghost" className="mt-2">
                  Set budget
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </Section>

      <Section
        title="StatusBadge — one label and one tone per state"
        description="Five tones, and a vocabulary table in design-system.md § StatusBadge that names one label and one tone per state for agents, payments, accounting sync, merchant budgets, the agent passport and the network chip."
        testId="ds-status-badge"
      >
        <Card hover={false} className="p-5">
          <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Every tone</h3>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <StatusBadge tone="success">Sent</StatusBadge>
            <StatusBadge tone="warning">Needs attention</StatusBadge>
            <StatusBadge tone="danger">Failed</StatusBadge>
            <StatusBadge tone="neutral">Archived</StatusBadge>
            <StatusBadge tone="brand">Needs setup</StatusBadge>
          </div>
          <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
            <code className="rounded bg-[var(--v2-surface)] px-1">brand</code> is a next step for the
            owner, not a problem — which is why <strong>Needs setup</strong> is brand and not warning.
            <code className="rounded bg-[var(--v2-surface)] px-1">warning</code> is earned by a change
            in posture: Paused, Suspended, Revoking….
          </p>
        </Card>
        <div className="grid gap-5 lg:grid-cols-2">
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Agents and payments</h3>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">Connected</StatusBadge>
              <StatusBadge tone="warning">Paused</StatusBadge>
              <StatusBadge tone="brand">Needs setup</StatusBadge>
              <StatusBadge tone="danger">Revoked</StatusBadge>
              <StatusBadge tone="neutral">Archived</StatusBadge>
              <StatusBadge tone="neutral">Budget ended</StatusBadge>
              <StatusBadge tone="neutral">92% used</StatusBadge>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusBadge tone="brand">Awaiting signature</StatusBadge>
              <StatusBadge tone="brand">Submitted</StatusBadge>
              <StatusBadge tone="success">Sent</StatusBadge>
              <StatusBadge tone="danger">Failed</StatusBadge>
              <StatusBadge tone="neutral">Expired</StatusBadge>
              <StatusBadge tone="success">Recovered</StatusBadge>
              <StatusBadge tone="warning">Confirming</StatusBadge>
              <StatusBadge tone="warning">Needs attention</StatusBadge>
            </div>
          </Card>
          <Card hover={false} className="p-5">
            <h3 className="text-sm font-semibold text-[var(--v2-ink)]">Accounting, merchants, passport, network</h3>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">In Fortnox</StatusBadge>
              <StatusBadge tone="success">Evidence archived</StatusBadge>
              <StatusBadge tone="neutral">Tracked</StatusBadge>
              <StatusBadge tone="neutral">Sending…</StatusBadge>
              <StatusBadge tone="warning">Not sent</StatusBadge>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">Current</StatusBadge>
              <StatusBadge tone="warning">Old address</StatusBadge>
              <StatusBadge tone="warning">Address unconfirmed</StatusBadge>
              <StatusBadge tone="warning">Not every offer</StatusBadge>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">Issued</StatusBadge>
              <StatusBadge tone="neutral">Issuing…</StatusBadge>
              <StatusBadge tone="danger">Issuance failed</StatusBadge>
              <StatusBadge tone="warning">Revoking…</StatusBadge>
              <StatusBadge tone="danger">Revoked on-chain</StatusBadge>
              <StatusBadge tone="success">Active</StatusBadge>
              <StatusBadge tone="warning">Suspended</StatusBadge>
              <StatusBadge tone="neutral">Unknown</StatusBadge>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusBadge>Test network</StatusBadge>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
              Contextual tags — tool-call results, connect-setup steps, the credential handoff,
              VIES and &quot;This device&quot; — are outside the vocabulary table by name.
            </p>
          </Card>
        </div>
      </Section>

      <Section
        title="Spinner — the one busy indicator"
        description="Two sizes on the icon scale, and the rotation is gated with motion-safe so a reduced-motion user gets a still glyph. Decorative by default; pass a label when the spinner is the only thing saying the surface is busy."
        testId="ds-spinner"
      >
        <Card hover={false} className="p-5">
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <Spinner />
              <span className="text-sm text-[var(--v2-ink-2)]">sm — 16px, beside text</span>
            </div>
            <div className="flex items-center gap-2">
              <Spinner size="md" />
              <span className="text-sm text-[var(--v2-ink-2)]">md — 20px, standalone</span>
            </div>
            <div className="flex items-center gap-2">
              <Spinner label="Loading payments" />
              <span className="text-sm text-[var(--v2-ink-2)]">labelled — role=&quot;status&quot;</span>
            </div>
          </div>
          <p className="mt-4 text-[13px] leading-relaxed text-[var(--v2-ink-2)]">
            A spinner never replaces the words that say what is happening: a button in flight still
            swaps its label to <code className="rounded bg-[var(--v2-surface)] px-1">Verbing…</code> with{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1">aria-busy</code>, and a loading
            container still carries <code className="rounded bg-[var(--v2-surface)] px-1">aria-busy</code> and{' '}
            <code className="rounded bg-[var(--v2-surface)] px-1">aria-live</code> around its skeletons.
          </p>
        </Card>
      </Section>

      <Section
        title="Mobile density"
        description="Cards should stack cleanly and keep the money and budget boundary visible on narrow screens."
      >
        <div className="max-w-sm rounded-[14px] border border-[var(--v2-border)] bg-[var(--v2-surface)] p-3">
          <div className="space-y-3">
            <AgentBudgetCard
              agentName="Travel planner"
              walletName="Trip wallet"
              budgets={[{ tokenSymbol: 'USDC', amount: '75', period: 'total budget' }]}
              status="Connected"
              statusTone="success"
            />
            <ApprovalRequiredBanner title="You stay in control" tone="neutral">
              Anything above 75 USDC is declined before it is paid, and you can stop this agent's
              budget at any time.
            </ApprovalRequiredBanner>
          </div>
        </div>
      </Section>

      <Section
        title="StackedBarChart"
        testId="ds-stacked-bar-chart"
        description="Daily bars stacked by agent for a spend range. Since #4334 the axis is CONTINUOUS — the caller hands it every calendar day in the window, and a day with no spend is an empty slot (Thu 4 below), not a skipped column; refusals are the marker series, a small grey dash UNDER the day's slot (never a second axis, never a cap on the bar — a barless day's refusals would be undrawable as a cap), named 'Refused' in the legend. A tick label's fraction digits come from the tick STEP (#4334): whole steps print none, a sub-cent step prints 4, so '$0.0010 … $0.0040' reads instead of '$0, $0'. Since #4331 an agent's fill is its own avatar tint (seriesColorForAgent), and since #4428 that tint is STORED on the agent rather than hashed from its name: the chart, the legend, the tooltip and the agent's monogram all wear one colour, in every period and on every page, no matter how its spend ranks. The two agents below are the proof — 'Research agent' and 'Data-feed agent' both hash to tint 6, and wear different colours because each carries its own stored tint. Past a user's first six agents a tint repeats, and the legend and tooltip tell same-tint agents apart by name. A partial day — the window's cut first or last day — is striped with the series fill at full strength (not faded: an opacity blend would read lighter on the light ground and darker on the dark one, and drop under 3:1). Below three days it renders nothing; the page shows tiles instead (#2948). Focus the figure and use the arrow keys for a day's detail: a two-line callout (day, refusal count and total, then the agents as wrapping swatch·name·amount chips, capped at 24rem so a token breakdown wraps inside its chip instead of stretching the callout — #3067, so it fits above or below almost any bar) anchored over the day, clamped inside the plot by its own measured width, and dropped below the described bar's top when the bar would otherwise hide under it — bottom just above the axis when the bar can hold it, else just above the legend over the date labels beneath it — whichever of the two hides the fewest neighbouring tops or refusal marks (#3076) — and not at all for a bar the drop would swallow (#3063 — the bar's top stays visible; on this sample the days whose bars reach under the resting callout drop, the rest keep it). The callout takes no pointer: hover the next bar through it and the detail moves on; a tap pins a day, a second tap or Escape releases it (#3066). On a narrow screen the tooltip becomes a panel pinned below the plot."
      >
        <Card hover={false} className="p-5">
          <StackedBarChart
            days={DS_CHART_DAYS.map((d, i) => (i === DS_CHART_DAYS.length - 1 ? { ...d, partial: true } : d))}
            currency="USD"
            ariaLabel={DS_CHART_SUMMARY}
            formatValue={dsMoney}
            formatTick={(n, step) => formatAnalyticsTick(n, step, 'USD')}
          />
          {/* The narrow treatment, as the page mounts it below `lg`: wider
              tick gutter, dot legend, tap-to-pin panel. */}
          <div className="mt-4 max-w-[320px]">
            <StackedBarChart
              days={DS_CHART_DAYS.map((d, i) => (i === DS_CHART_DAYS.length - 1 ? { ...d, partial: true } : d))}
              currency="USD"
              ariaLabel={DS_CHART_SUMMARY}
              formatValue={dsMoney}
              formatTick={(n, step) => formatAnalyticsTick(n, step, 'USD')}
              narrow
            />
          </div>
          {/* One colour per agent (#4331, #4428): the monogram and the chart
              swatch read the same STORED tint for the same agent —
              `seriesColorForAgent` — so this list is the pairing the rule
              promises, not a mock-up. The two names hash alike (both tint 6)
              and still read as two colours. (The agents table no longer
              carries a swatch; the monogram in its row IS the colour key.) */}
          <ul
            data-testid="ds-stacked-bar-swatch-list"
            className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-[var(--v2-ink-2)]"
          >
            {DS_CHART_DAYS[0]?.series.map((s) => (
              <li key={s.id} className="inline-flex items-center gap-1.5">
                <Monogram name={s.name} tint={DS_AGENT_TINTS[s.name]} size="xs" decorative />
                <SeriesSwatch color={s.color} />
                <span>{s.name} — one colour: monogram and chart fill</span>
              </li>
            ))}
          </ul>
        </Card>
      </Section>

      <Section
        title="AreaChart"
        testId="ds-area-chart"
        description="Balance over time (#2948): one line on the first series token with a faint area beneath it, and the range's net change annotated as the signed endpoint delta — 'Net change +$X' (#4333). Since #4480 the annotation's TONE follows the direction (owner decision 2026-10-27, reversing #4333's all-neutral choice): a rise wears the quiet success green the Amount incoming tone uses, a fall or an unchanged range stays neutral ink, and a fall is never red. The sign stays the carrier — colour only agrees with it, so nothing depends on seeing the colour. The first sample falls (neutral), the second rises (green). The y-scale runs from the data with headroom rather than from zero, so a quiet range still reads as a range. The point dots are HTML spans positioned like the labels — a `<circle>` in the stretched svg would render as an oval wherever the box's aspect differs from the viewBox's (#3903). Below three points it renders nothing. Same keyboard treatment and narrow-screen panel as StackedBarChart, and the same pointer treatment too: the callout takes no pointer, a tap pins a day, and a second tap on the pinned day or Escape releases it (#3070)."
      >
        <Card hover={false} className="p-5">
          <AreaChart
            points={DS_BALANCE_POINTS}
            currency="USD"
            ariaLabel={DS_BALANCE_SUMMARY}
            formatValue={dsMoney}
          />
        </Card>
        {/* The rising case (#4480): the same chart ending higher than it
            started, so the success-green "Net change" is shown rather than
            only described. Its own clip in the visual spec. */}
        <div data-testid="ds-area-chart-rising">
          <Card hover={false} className="p-5">
            <AreaChart
              points={DS_BALANCE_RISING_POINTS}
              currency="USD"
              ariaLabel={DS_BALANCE_RISING_SUMMARY}
              formatValue={dsMoney}
            />
          </Card>
        </div>
      </Section>

      <Section
        title="Amount: currency mode"
        description="The other half of the Amount contract (#3805): for a figure that is already a fiat valuation server-side, pass the unsigned magnitude (amount) and the currency it is in — never a symbol string, never a conversion done here. It formats through formatFiatDisplay — formatFiat's output, plus exactly 4 decimals for a non-zero figure under a cent, and <$0.0001 when even 4 decimals would still show 0.0000 (zero stays $0.00; owner decision 2026-10-22, superseding #3897's <$0.01) — the one formatter, so a SEK figure reads the same on every screen; the sign comes only from direction, and a negative magnitude can never double-sign it. ≈ marks a figure converted at today's rate where the conversion changes the number, and it goes before the sign; the caller decides it with the one rule, shouldMarkApprox (@haven_ai/core, #4165) — never on a list row, never on a booked figure, never for USDC shown in USD, otherwise on totals and the detail panel. Unknown — null, or a non-finite value — renders an em dash in secondary ink, never 0,00 kr: an unknown valuation is not a zero. A currency figure is a valuation of a token amount, not a fiat balance Haven holds."
      >
        {/* The testid rides a plain wrapper: `Card` forwards no extra props,
            and the visual spec clips this sample by it. */}
        <div data-testid="ds-amount-currency">
          <Card hover={false} className="p-5">
            <div className="space-y-2 text-sm">
              <p><Amount amount={9.09} currency="SEK" direction="out" /> <span className="text-xs text-[var(--v2-ink-3)]">— SEK valuation, signed by direction</span></p>
              <p><Amount amount={0.96} currency="USD" direction="in" /> <span className="text-xs text-[var(--v2-ink-3)]">— incoming: the quiet success green</span></p>
              <p><Amount amount={0.88} currency="EUR" /> <span className="text-xs text-[var(--v2-ink-3)]">— signless figure (budgets, balances)</span></p>
              <p><Amount amount={9.09} currency="SEK" direction="out" approx /> <span className="text-xs text-[var(--v2-ink-3)]">— approx: a SEK total converted at today&apos;s rate, ≈ before the sign (never on a row, never USDC in USD)</span></p>
              <p><Amount amount={null} currency="SEK" direction="out" /> <span className="text-xs text-[var(--v2-ink-3)]">— unknown renders an em dash, never 0,00 kr</span></p>
              <p><Amount amount={0} currency="SEK" /> <span className="text-xs text-[var(--v2-ink-3)]">— zero is a real valuation and renders as one</span></p>
              <p><Amount amount={0.0049} currency="USD" direction="out" /> <span className="text-xs text-[var(--v2-ink-3)]">— under a cent: exactly 4 decimals in the currency&apos;s own format (2026-10-22, superseding #3897&apos;s &lt;$0.01)</span></p>
              <p><Amount amount={0.00003} currency="SEK" /> <span className="text-xs text-[var(--v2-ink-3)]">— under 0.00005: &quot;&lt;&quot; against the smallest figure the format can show</span></p>
            </div>
            {/* #5194: a COLUMN of figures decides its decimals once. One
                value under half a cent, so both rows print four. */}
            <dl className="mt-4 max-w-xs space-y-1.5 border-t border-[var(--v2-border)] pt-4 text-sm">
              {DS_AMOUNT_COLUMN.map((row) => (
                <div key={row.name} className="flex items-baseline justify-between gap-4">
                  <dt className="text-[var(--v2-ink-2)]">{row.name}</dt>
                  <dd className="v2-tabular">
                    <Amount amount={row.value} currency="USD" decimals={fiatDecimals(DS_AMOUNT_COLUMN.map((r) => r.value))} />
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              — a column: pass decimals from fiatDecimals over every value, and one figure under half a cent gives every row four
            </p>
          </Card>
        </div>
      </Section>

      <Section
        title="AttentionList"
        description="The list of things that need your eye (#3805), built from Row, StatusBadge and Icon. The rows are static — the action and the dismiss live in trailing, never on the row itself, so an action is never nested inside another control. The tone always rides text as well as colour (Row's leading icon is aria-hidden): a StatusBadge label, or an sr-only tone word when the item has no badge. Budget reached is neutral — the budget did its job; danger is for real failures only. Dismiss is labelled Dismiss: {title} and calls onDismiss(id); the list holds no dismissal state, and after a dismiss focus moves to the next item, or to the list heading when the list empties. The title and subtitle each line-clamp to two lines at every width; the icon (and, from sm up, the trailing controls) are centred vertically in the row, with Row's symmetric padding; the trailing controls form one column — a row with a badge or action but no dismiss keeps an empty slot in its place whenever another row has one, and actions share a 7rem minimum width (a wider label grows past it); below sm the trailing slot wraps under the body — except on a row with nothing visible to align (no badge, no action, not dismissible), which renders no trailing slot at all and carries its sr-only tone word in the body instead (#4033). fullBleed is for a list that is the card's body, as on the dashboard: rows run edge to edge with hairline dividers and the card's 20px side inset, and this sample renders it so the centring and clamp measurements cover the dashboard's shape. Zero items renders nothing — the caller shows the empty state."
      >
        <div data-testid="ds-attention-list">
          <Card hover={false} className="overflow-hidden">
            <h3
              id="ds-attention-list-heading"
              tabIndex={-1}
              className="border-b border-[var(--v2-border)] px-5 py-3 text-sm font-medium text-[var(--v2-ink)]"
            >
              Needs attention
            </h3>
            <AttentionListShowcase />
          </Card>
        </div>
      </Section>

      <Section
        title="AreaChart — sparkline"
        description="The sparkline variant of AreaChart (#3805): the balance line over a faint area of the same colour (#3902), in a box the caller sizes (height, default 40px) or, with fill, grows to its container with height as the minimum (#3908). No gridlines, ticks, x labels, delta annotation, tooltip or caret — one dot on the last point, drawn in HTML rather than as an SVG circle so it stays round at every box width; the box keeps an inset on every side in CSS px, at least the dot's radius plus stroke, and the line draws edge to edge inside it, so the dot's centre stays on the line's endpoint without the dot ever leaving the box (#3903). It is role=img with the required ariaLabel summary sentence and is not a tab stop: there is no hidden data table, the sentence is the data access. A day with no snapshot is skipped, never zero: the line connects across it at the measured days' true positions (#3897), and the area's top edge is the line itself, so it never dips to the baseline there either. Below three points it renders a flat placeholder line of the same height instead of nothing, so the layout does not jump, and there is no draw animation on data refresh."
      >
        <div data-testid="ds-area-chart-sparkline">
          <Card hover={false} className="p-5">
            <div className="space-y-5">
              <div>
                <p className="text-xs text-[var(--v2-ink-3)]">Balance, last 14 days (2 days without a snapshot)</p>
                <div className="mt-2">
                  <AreaChart variant="sparkline" points={DS_SPARKLINE_POINTS} ariaLabel={DS_SPARKLINE_SUMMARY} />
                </div>
              </div>
              <div>
                <p className="text-xs text-[var(--v2-ink-3)]">Below three points: a flat placeholder line of the same height</p>
                <div className="mt-2 max-w-[320px]">
                  <AreaChart
                    variant="sparkline"
                    height={28}
                    points={[
                      { label: 'Mon', value: null },
                      { label: 'Tue', value: 5 },
                    ]}
                    ariaLabel="Balance: not enough days with a snapshot yet."
                  />
                </div>
              </div>
              <div>
                <p className="text-xs text-[var(--v2-ink-3)]">height=64, for a row that has the room</p>
                <div className="mt-2">
                  <AreaChart
                    variant="sparkline"
                    height={64}
                    points={DS_SPARKLINE_POINTS}
                    ariaLabel={DS_SPARKLINE_SUMMARY}
                  />
                </div>
              </div>
            </div>
          </Card>
        </div>
      </Section>

      <Section
        title="StatTile — inline"
        description="The inline variant of StatTile (#3805): no card border, ground or shadow, and the figure at text-base — the tile a larger card sets beside peers. Tiles carrying money-length values (13 000,50 kr) row up from sm and stack below it; tiles carrying only short counts, like the dashboard money card's payments / merchants / stopped by budget (#3897), stay three across at every width. It shows no delta chip: passing polarity or delta with inline throws, because a judgement colour smuggled into a plain-reading tile is the defect the polarity rule exists to prevent. The figure still carries no colour in any state — the value is ink, the label secondary, exactly the card tile's contract at a smaller scale."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3" data-testid="ds-stat-tile-inline">
          <StatTile variant="inline" label="Spent today" value="13 000,50 kr" />
          <StatTile variant="inline" label="Refused" value="3" />
          <StatTile variant="inline" label="Fees paid to Haven" value="No fees yet" />
        </div>
      </Section>

      <Section
        title="NoticeRow"
        description="One tinted notice line inside a card or modal (#3845): a sentence and, optionally, the one action that resolves it — a retry, or the owner-wallet connect. The tint is a callout, one of the reserved uses of --v2-surface, not a grouping wrapper. Below sm the action sits on its own line under the text; from sm up they share one line, the action at the end. The caller sets the outer margin. Not AttentionList: that is a dismissable list of things that need your eye; a NoticeRow is a single line that stays until its cause is gone."
      >
        <div data-testid="ds-notice-row">
          <Card hover={false} className="p-5">
            <NoticeRow
              className="mb-4"
              action={<Button size="sm" variant="ghost">Try again</Button>}
            >
              Haven could not load how this account is approved.
            </NoticeRow>
            <NoticeRow action={<Button size="sm" variant="ghost">Connect wallet</Button>}>
              Connect your account owner wallet to change or stop a budget.
            </NoticeRow>
          </Card>
        </div>
      </Section>

      <Section
        title="Approving credential (wallet menu)"
        description="Which passkey you are about to approve with, as the wallet menu states it. Two states, because they are two different facts: a credential this device's marker matched, and the passkeys[0] fallback used when no enrolled passkey carries this device's marker. The fallback is deliberate and load-bearing — see delegation-rail-security-model.md §6 — and until #1952 the menu rendered NOTHING in that case, going silent in exactly the case where the credential was chosen by array position."
      >
        {/*
          Rendered with props forced, as every gallery state is. Since #3825
          the wallet pill renders only in the connect flow's approval step,
          and only while not ready, so neither state is reachable from an app
          route any more — this page is where they live (proof:
          `e2e/wallet-signing-credential-states.spec.ts`). The marker-less
          user sees the `PasskeyElsewhereHint` line on each signing flow
          instead. Both states stay side by side under the blocking pixel
          gate so their designed difference stays photographed.
        */}
        {/*
          Each cell is `min-h-[290px]` wrapping a `relative h-0` positioning
          parent, and that is load-bearing rather than arbitrary: the popover is
          `absolute right-0 top-full`, so it hangs BELOW its parent — under the
          trigger button, in the real call site. A parent WITH a height pushes it
          that far down again, out of this Section and over the next one.

          Stated precisely, because an earlier version of this note overstated
          it: at `h-[260px]` the popovers still PAINTED, so a full-page capture
          showed two plausible-looking cards and no gate failed — they were
          simply 260px from the heading that describes them, sitting in someone
          else's section. `h-0` puts them back under their own heading; the outer
          `min-h` reserves the space they no longer take in flow.
        */}
        <div className="grid gap-5 lg:grid-cols-2">
          {/*
            `inert` + `aria-hidden`: these are static ILLUSTRATIONS of a
            popover, not live overlays. THIS wrapper is what keeps them out
            of the accessibility tree and out of the tab order. The
            `presentational` prop below is a SEPARATE mechanism doing a
            SEPARATE job — keep both; neither is redundant because the other
            exists.

            Which does what, and the measurements behind that claim, are
            recorded ONCE — on the `presentational` prop's doc-comment in
            `components/WalletButton.tsx` (#1982). Read it there. It is not
            restated here on purpose: four synchronised copies of the same
            paragraph is the rot surface #1982 existed to remove.
          */}
          <div className="min-h-[290px]">
            <div inert aria-hidden="true" className="relative h-0 w-72">
            <WalletPopover
              primary={{ label: 'Haven account', address: DS_HYBRID_ACCOUNT, chainName: 'Base Sepolia' }}
              // #3719: the live menu names the account its status refers to;
              // shown on this illustration so the line has a rendered state.
              accountName="Operating wallet"
              signingWith={{
                label: 'Passkey \u00b7 added 3 March 2026',
                keyId: DS_PASSKEY_KEY_ID,
                onThisDevice: true,
              }}
              presentational
              open
              onClose={NOOP}
              onSwitchWallet={NOOP}
              onConnectWallet={NOOP}
              hasConnectedWallet={false}
              switching={false}
              anchorRef={{ current: null }}
            />
            </div>
          </div>
          {/*
            `inert` + `aria-hidden`: these are static ILLUSTRATIONS of a
            popover, not live overlays. THIS wrapper is what keeps them out
            of the accessibility tree and out of the tab order. The
            `presentational` prop below is a SEPARATE mechanism doing a
            SEPARATE job — keep both; neither is redundant because the other
            exists.

            Which does what, and the measurements behind that claim, are
            recorded ONCE — on the `presentational` prop's doc-comment in
            `components/WalletButton.tsx` (#1982). Read it there. It is not
            restated here on purpose: four synchronised copies of the same
            paragraph is the rot surface #1982 existed to remove.
          */}
          <div className="min-h-[290px]">
            <div inert aria-hidden="true" className="relative h-0 w-72">
            <WalletPopover
              primary={{ label: 'Haven account', address: DS_HYBRID_ACCOUNT, chainName: 'Base Sepolia' }}
              signingWith={{
                label: 'Passkey \u00b7 added 3 March 2026',
                keyId: DS_PASSKEY_KEY_ID,
                onThisDevice: false,
              }}
              presentational
              open
              onClose={NOOP}
              onSwitchWallet={NOOP}
              onConnectWallet={NOOP}
              hasConnectedWallet={false}
              switching={false}
              anchorRef={{ current: null }}
            />
            </div>
          </div>
        </div>
      </Section>

      <Section
        title="FilterPill"
        description="Segment pill for a filter row — active/inactive toggle, shared across every list surface that filters by a small set of options (category, verification source, network). Moved to components/ui on its second surface (#3079, epic #3077): CatalogPanel.tsx had it module-local, and the marketplace grid needed the identical pill."
      >
        <div className="flex flex-wrap gap-2" role="group" aria-label="Design-system FilterPill example">
          <FilterPill active={dsFilterPillActive === null} onClick={() => setDsFilterPillActive(null)}>
            All
          </FilterPill>
          {['media', 'data', 'api'].map((c) => (
            <FilterPill key={c} active={dsFilterPillActive === c} onClick={() => setDsFilterPillActive(c)}>
              <span className="capitalize">{c}</span>
            </FilterPill>
          ))}
        </div>
      </Section>

      <Section
        title="Monogram"
        testId="ds-monogram"
        description="Initials-in-a-circle avatar, or the entity's logo when it has one (#3079). Sizes: xxs (24px) for the overlapping agent avatar stack (#4480), xs (32px) for the agent row's 2rem mark track (#4208), sm (36px) for lists and cards, md (48px) for a page header; the initials stay text-xs below md. `decorative` sets aria-hidden for a caller that prints the name beside the mark; an emoji name shows that emoji alone. The initials wear one of six muted avatar tints, never a status colour and never by index: an AGENT passes its STORED tint (`tint`, 1..6 — `agents.avatar_tint`, unique among the user's first six agents, #4428), so names that hash alike still differ; a MERCHANT or CONTACT keeps the hash of its trimmed name. Since #4331 that tint is also the agent's chart fill."
      >
        <div className="flex flex-wrap items-center gap-4">
          {MONOGRAM_TINT_EXAMPLES.map((name) => (
            <Monogram key={name} name={name} />
          ))}
          <Monogram name="Haven Demo Store" size="md" />
        </div>
        {/* The 24px step (#4480): the size the avatar stack's marks wear. */}
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <Monogram name="Research agent" tint={DS_RESEARCH_TINT} size="xxs" decorative />
          <Monogram name="Data-feed agent" tint={DS_DATAFEED_TINT} size="xxs" decorative />
          <Monogram name="Haven Demo Store" size="xxs" decorative />
          <span className="text-xs text-[var(--v2-ink-3)]">xxs — 24px, the stack&apos;s mark</span>
        </div>
        {/* The last two are the rule #4428 changed, shown rather than
            described: 'Research agent' and 'Data-feed agent' hash to the SAME
            tint (6 under djb2 mod 6) and wear different colours because each
            agent carries its own stored tint. Before the epic they were
            indistinguishable circles. */}
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <span className="flex items-center gap-2">
            <Monogram name="Research agent" tint={DS_RESEARCH_TINT} size="xs" decorative />
            <span className="v2-text-body text-[var(--v2-ink)]">Research agent</span>
          </span>
          <span className="flex items-center gap-2">
            <Monogram name="Data-feed agent" tint={DS_DATAFEED_TINT} size="xs" decorative />
            <span className="v2-text-body text-[var(--v2-ink)]">Data-feed agent</span>
          </span>
          <span className="flex items-center gap-2">
            <Monogram name="🤖 Shopping bot" size="xs" decorative />
            <span className="v2-text-body text-[var(--v2-ink)]">🤖 Shopping bot</span>
          </span>
        </div>
      </Section>

      <Section
        title="Agent avatar stack"
        testId="ds-agent-avatar-stack"
        description="The overlapping agent monograms (#4480, owner-approved) — the 'Paid by' column's marks. Each mark is a 24px Monogram wearing the agent's STORED tint, the same colour its chart series fills with. The cap defaults to three; past it there is ONE +N overflow mark in neutral ink, never a tint. The marks overlap by a negative inline margin with a ring in the ground they sit on, so two marks stay separable in both themes: the supported ground is the default Card (--v2-bg). NOT supported: the anchor card and table header bands, where the ring would read as a light halo. Assistive tech: the stack is ONE focus stop, not one per mark — every mark is decorative, the stack carries one accessible name in the roster's words ('Research agent, Data-feed agent, Ops agent and 2 more'), and ONE shared Tooltip shows the same names on hover or focus. Zero agents renders nothing; the caller keeps its own text."
      >
        <Card hover={false} className="p-5">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <AgentAvatarStack agents={DS_STACK_AGENTS} />
              <span className="text-sm text-[var(--v2-ink-2)]">Three agents — the cap</span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <AgentAvatarStack agents={DS_STACK_AGENTS_OVERFLOW} />
              <span className="text-sm text-[var(--v2-ink-2)]">
                Five agents — three marks, +2 overflow
              </span>
            </div>
          </div>
        </Card>
      </Section>

      <Section
        title="Merchant card (marketplace)"
        description="The /marketplace grid's card (#3079, epic #3077; footer and markers per #3980): monogram or logo, name, the category as plain ink-3 text (not a chip — the network chips keep their surface-2 pills), description clamped to two lines, network chips, and a bottom-pinned footer: 'From <price> USDC' on the ONE frontend price format (#4008) — the backend's two-decimal rule, trailing zeros trimmed to at least two decimals ('0.10', '1.00'; '0.001' stays) — the price in ink and semibold, the offer count after it in ink-3 when there is more than one (#4052), the count alone when no counted offer prices in USDC. A test merchant carries a neutral 'Test' StatusBadge in the badge slot — the full 'payments are real, goods are demo' note is the merchant page's (#4052). Only payable merchants get a card: coming-soon ones list below the grid (next entry). Verified is a quiet check after the name — title = the meaning, sr-only 'Verified' — following verified_payable, the wire's own proof (#3078)."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <MerchantCard
            merchant={{
              id: 'ds-merchant-live',
              slug: 'ds-merchant-live',
              name: 'Ampersend Demo API',
              description: 'Fact, joke and quote endpoints — a live x402 sandbox on Base and Base Sepolia.',
              website: 'https://app.ampersend.ai',
              logo_url: null,
              category: 'api',
              country: null,
              listing_status: 'live',
              is_test_merchant: false,
              offer_count: 3,
              networks: ['eip155:84532', 'eip155:8453'],
              verified_payable: true,
              lowest_price_atomic: '1000',
            }}
          />
          <MerchantCard
            merchant={{
              id: 'ds-merchant-test',
              slug: 'ds-merchant-test',
              name: 'Haven Demo Store',
              description: 'CloudNest and NordShield — Haven-run fixtures for real payments against demo goods.',
              website: null,
              logo_url: null,
              category: 'infrastructure',
              country: null,
              listing_status: 'live',
              is_test_merchant: true,
              offer_count: 1,
              networks: ['eip155:84532'],
              verified_payable: true,
              lowest_price_atomic: '50000',
            }}
          />
        </div>
      </Section>

      <Section
        title="Coming-soon merchants (marketplace)"
        description="The /marketplace section below the card grid (#4052): merchants not payable yet, as one Card — a Card.Header band titled 'Coming soon' (h2), then a Card.Section divided list of linked Rows (Monogram, name, one-line description, an ink-3 chevron trailing — the row's one affordance; a trailing category read as stray on a full-width row). Rows sit on the header's px-5 inset; the toneless leading box is sized to the 36px Monogram via leadingClassName. Renders nothing when the list is empty, so no heading stands over nothing."
      >
        <ComingSoonMerchants
          merchants={[
            {
              id: 'ds-merchant-coming-soon',
              slug: 'ds-merchant-coming-soon',
              name: 'Berget AI',
              description: 'Sovereign Swedish inference — OpenAI-compatible API on Swedish data centres.',
              website: 'https://berget.ai',
              logo_url: null,
              category: 'ai',
              country: 'SE',
              listing_status: 'coming_soon',
              is_test_merchant: false,
              offer_count: 0,
              networks: [],
              verified_payable: false,
              lowest_price_atomic: null,
            },
            {
              id: 'ds-merchant-coming-soon-2',
              slug: 'ds-merchant-coming-soon-2',
              name: 'Redpine',
              description: 'Retrieval and search APIs, metered per query.',
              website: null,
              logo_url: null,
              category: 'search',
              country: null,
              listing_status: 'coming_soon',
              is_test_merchant: false,
              offer_count: 0,
              networks: [],
              verified_payable: false,
              lowest_price_atomic: null,
            },
          ]}
        />
      </Section>

      <Section
        title="BudgetMeter"
        description="How much of a delegation's own period is spent — the ONE progress bar for a budget measurement (#3692). An h-1.5 `--v2-surface-2` track with a `--v2-brand` fill and a progressbar ARIA contract. `usedPercent` is clamped to 0–100, `label` is the accessible name, and an optional `caption` slot carries the “1.20 of 3.00 USDC used · refills …” line. An optional `trailing` node (#3989) rides on that same line, right-aligned: it is a SIBLING of the caption `<p>`, never inside it, and when the two do not fit it wraps to its own right-aligned line — the caption is never squeezed. The label row above the bar belongs to the caller — it is the caller's tabular typography, not part of the measurement."
      >
        <div className="max-w-md space-y-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="v2-tabular text-xs font-medium text-[var(--v2-ink)]">
                1.20 of 3.00 USDC
              </span>
              <span className="v2-tabular text-xs text-[var(--v2-ink-3)]">40%</span>
            </div>
            <BudgetMeter usedPercent={40} label="USDC budget used" caption={dsMeterCaption(DS_METER_ROW)} />
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              The analytics agents table renders exactly this shape — the helper's next-refill line is the
              caption slot.
            </p>
          </div>
          <div>
            <BudgetMeter
              usedPercent={40}
              label="USDC budget used"
              caption={dsMeterCaption(DS_METER_ROW)}
              trailing={<p className="ml-auto whitespace-nowrap text-xs text-[var(--v2-ink-3)]">Last paid 6d ago</p>}
            />
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              With a `trailing` node — the dashboard agent row's labelled “Last paid” time (#3989), a
              sibling of the caption on one wrapping line.
            </p>
          </div>
          <div>
            <BudgetMeter usedPercent={100} label="ETH budget used" />
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">
              Exhausted — clamped at 100. A malformed or overdrawn read can never push the fill
              past the track or the ARIA value outside its own declared range.
            </p>
          </div>
          <div>
            <BudgetMeter usedPercent={0} label="USDC budget used" caption={dsMeterCaption(DS_METER_UNTOUCHED_ROW)} />
            <p className="mt-2 text-xs text-[var(--v2-ink-3)]">Untouched — clamped at 0.</p>
          </div>
        </div>
      </Section>

      {/* #4096: the shared agent row — lifted out of the dashboard's
          AgentsSection, drawn here with the dashboard wire shapes the
          account page will pass from the same overview. */}
      <Section
        title="Agent row (shared)"
        description="The dashboard's agent row (#4096, epic #4093), lifted out of AgentsSection into haven/AgentRow: a `Monogram` (`xs`, decorative) as the leading mark — an agent's mark wears its STORED tint (#4428), the same colour its chart series fills with, so two agents whose names hash alike are still told apart — the BudgetMeter with its caption, the labelled “Last paid” time on the caption line (#3989), the badge (agentBadge: Needs setup / Paused / N% used), and the received-sub-budget or “No budget” line (#3803). Its props are the dashboard wire shapes (DashboardAgent, DashboardBudgetRemaining) and the budget caption reads in the budget's own token, “1.20 of 3.00 USDC” (#4165: no rate, no “≈”) — the account page reads the SAME overview (it lists all agents) and passes its slices straight through, so both surfaces draw the identical row. AgentBudget is exported beside it for a caller that wants the budget block without the row chrome."
      >
        <div className="max-w-xl space-y-4">
          <Card hover={false} className="overflow-hidden">
            <Card.Header title="Agents" />
            <AgentRow
              agent={DS_AGENT}
              budgetRemaining={DS_AGENT_BUDGET_REMAINING}
              attentionItems={[]}
              accountNames={{}}
              accountCount={1}
              nowMs={DS_AGENT_NOW}
            />
            <AgentRow
              agent={DS_AGENT_NO_BUDGET}
              budgetRemaining={DS_AGENT_BUDGET_REMAINING}
              attentionItems={[]}
              accountNames={{}}
              accountCount={1}
              nowMs={DS_AGENT_NOW}
            />
          </Card>
          <p className="text-xs text-[var(--v2-ink-3)]">
            Above: a live budget with a chain read — the meter, the refill caption, and the labelled
            “Last paid” time right-aligned on the caption line — and a no-budget agent (“No budget” +
            “No payments yet”). The dashboard renders the same rows unchanged: its Agents section
            imports this component since #4096.
          </p>
        </div>
      </Section>

      {/* #4209: the `/agents` card, rebuilt on the agent row's pieces. */}
      <Section
        title="Agent card (/agents)"
        description="The Agents page card (#4209, epic #4207) on the entity-card shell (entityCardClassName, a stretched name link): an sm decorative Monogram, the name, ONE StatusBadge only when the agent needs attention (agentBadge, plus Archived and Revoked), label chips, and a ⋯ DropdownMenu — a sibling control raised above the stretched link (§ Cards). The body is the agent row's own AgentBudget, joined from the dashboard overview by agent id, so an agent's meter reads identically on both surfaces; a skeleton while the reads load, never “No budget”. At most one call to action (Finish setup, Set budget, Recover funds, Finish revoking), and one footer line pinned with mt-auto: “Last paid … · merchant” (never an address), “Connected …”, or “No payments yet”. Revoked and archived cards draw no meter. Open the ⋯ to see the actions."
      >
        <div className="grid max-w-3xl gap-4 lg:grid-cols-2">
          {[DS_CARD_AGENT, DS_CARD_ARCHIVED].map((agent) => (
            <AgentCard
              key={agent.id}
              agent={agent}
              dashboard={{ ...DS_CARD_DASHBOARD, agent: agent.archived_at ? null : DS_AGENT }}
              onPause={DS_CARD_NOOP}
              onResume={DS_CARD_NOOP}
              onRevokeCredential={DS_CARD_NOOP_ASYNC}
              onArchive={DS_CARD_NOOP_ASYNC}
              onRestore={DS_CARD_NOOP}
              onMoveToOrganization={DS_CARD_NOOP}
              busyAction={null}
            />
          ))}
        </div>
      </Section>

      <Section
        title="PageHeader meta"
        description="The quiet metadata line under the subtitle (#3692): `v2-text-meta` in ink-3, for the “My account · Base · Created … · Last activity …” register on detail pages. Shown here WITH actions, because the constraint it is designed against is the #2821 phone-width header: at 390 px the meta line wraps as text while the actions keep their row. Optional and additive — a PageHeader without `meta` renders exactly as before."
      >
        <div className="max-w-2xl">
          <PageHeader
            title="Ampersand"
            subtitle="Research agent connected through the Haven credential."
            meta="My account · Base · Created 2 months ago · Last activity 3 minutes ago"
            actions={
              <>
                <Button variant="ghost">Pause payments</Button>
                <DropdownMenu>
                  <DropdownMenuIconTrigger aria-label="Agent options" edge="end" />
                  <DropdownMenuContent>
                    <DropdownMenuItem onSelect={() => undefined}>Edit</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            }
          />
        </div>
      </Section>

      <Section
        title="PageHeader leading"
        testId="ds-pageheader-leading"
        description="A mark before the title, centred on it (#4210, epic #4207). Agent detail passes the same `Monogram` as the shared agent row — the agent's STORED tint (#4428), so the header mark and the row mark are one colour. The title prints beside it, so the mark is passed `decorative`. Optional and additive — a PageHeader without `leading` renders exactly as before."
      >
        <div className="max-w-2xl">
          <PageHeader
            back={{ href: '/agents', label: 'Agents' }}
            leading={<Monogram name="Research agent" tint={DS_RESEARCH_TINT} size="md" decorative />}
            title="Research agent"
            meta="My account · Created 3 weeks ago · Active 2h ago"
            inlineActions
            actions={
              <DropdownMenu>
                <DropdownMenuIconTrigger aria-label="Agent options" edge="end" />
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => undefined}>Edit</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
          />
        </div>
      </Section>

      <Section
        title="BackLink and PageHeader back"
        description="The one way back from a detail page (#4028): above the title, named by the parent alone (“Agents”, never “Back to …”). Drawn at text height so it costs the title almost no room on a phone; a transparent ::after extends the target to 44 px, Button’s mechanism (#1726). Pass `back` to PageHeader; a branch without a PageHeader (a loading skeleton, a not-found card, the merchant page’s own header) renders BackLink directly with the same values, so every state of the page has the same way back."
      >
        <div className="max-w-2xl space-y-8">
          <PageHeader
            back={{ href: '/agents', label: 'Agents' }}
            title="Research agent"
            meta="My account · Created 3 weeks ago · Active 2h ago"
            inlineActions
            actions={
              <DropdownMenu>
                <DropdownMenuIconTrigger aria-label="Agent options" edge="end" />
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => undefined}>Edit</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
          />
          <div>
            <BackLink href="/accounts" label="Accounts" />
            <p className="mt-4 text-sm text-[var(--v2-ink-3)]">Account not found</p>
          </div>
        </div>
      </Section>

      <Modal
        open={topModalOpen}
        onClose={() => {
          setTopModalOpen(false)
          setTopModalTall(false)
        }}
        title="Top-anchored modal"
        subtitle="Change the body height — the header stays where it is."
        showCloseButton
        width="xl"
        placement="top"
      >
        <div className="flex flex-col gap-5">
          <p>
            {topModalTall
              ? 'A taller screen. In a centred dialog the title would have moved up by half the difference; here only the bottom edge moves.'
              : 'A short screen.'}
          </p>
          {topModalTall && (
            <div className="space-y-3">
              <p>The budget refills at the end of each period. Nothing carries over.</p>
              <p>The agent can spend up to the budget you set, from this Haven wallet only.</p>
              <p>It cannot move funds anywhere else, and it never holds a key of its own.</p>
            </div>
          )}
          <DialogActions>
            <Button variant="ghost" className="flex-1" onClick={() => setTopModalOpen(false)}>
              Close
            </Button>
            <Button className="flex-1" onClick={() => setTopModalTall((tall) => !tall)}>
              {topModalTall ? 'Show short screen' : 'Show tall screen'}
            </Button>
          </DialogActions>
        </div>
      </Modal>

      {/* #4562: the two footer shapes for a SINGLE-SCREEN dialog, side by side
          so the owner can pick one on the PR. Both carry the same body — a
          title, a subtitle, one labelled field — so the only difference on
          screen is the footer. */}
      <Modal
        open={singleScreenFooterOpen}
        onClose={() => setSingleScreenFooterOpen(false)}
        title="Set agent budget"
        subtitle="Set the budget this agent may spend."
        width="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSingleScreenFooterOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => setSingleScreenFooterOpen(false)}>Save budget</Button>
          </>
        }
      >
        <div>
          <label htmlFor="ds-single-screen-budget" className="mb-1.5 block text-sm font-medium text-[var(--v2-ink)]">
            Budget per day
          </label>
          <Input id="ds-single-screen-budget" placeholder="5.00" inputMode="decimal" />
        </div>
      </Modal>

      <Modal
        open={multiScreenFooterOpen}
        onClose={() => setMultiScreenFooterOpen(false)}
        title="Set agent budget"
        subtitle="Set the budget this agent may spend."
        width="md"
        footer={
          <DialogActions>
            <Button variant="ghost" className="flex-1" onClick={() => setMultiScreenFooterOpen(false)}>
              Cancel
            </Button>
            <Button className="flex-1" onClick={() => setMultiScreenFooterOpen(false)}>
              Save budget
            </Button>
          </DialogActions>
        }
      >
        <div>
          <label htmlFor="ds-multi-screen-budget" className="mb-1.5 block text-sm font-medium text-[var(--v2-ink)]">
            Budget per day
          </label>
          <Input id="ds-multi-screen-budget" placeholder="5.00" inputMode="decimal" />
        </div>
      </Modal>

      {/* #4094: the one Receive dialog, opened by its showcase section above. */}
      <ReceiveDialog
        open={receiveDialogOpen}
        account={DS_RECEIVE_ACCOUNT}
        onClose={() => setReceiveDialogOpen(false)}
      />

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Set agent budget"
        subtitle="Set the budget this agent may spend."
        showCloseButton
        width="lg"
        headerAccessory={<StepProgress totalSteps={3} currentStep={1} labels={['Name', 'Budget', 'Connect']} halo />}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => setModalOpen(false)}>Save budget</Button>
          </>
        }
      >
        {/*
          Long enough to overflow the body at ordinary viewport heights, on
          purpose (#1893). The section above already claims "the panel caps at
          the viewport and only its body scrolls" — until this demo could
          actually overflow, that claim had nothing behind it, and the scroll
          continuation cue had nowhere on `/design-system` to be seen.

          This does NOT move the committed visual baselines: `Modal` returns
          `null` while closed, and the page is captured with this dialog shut.
        */}
        <div className="space-y-3">
          <p>
            Confirm the agent budget before connecting your agent. Requests above the remaining
            budget are declined automatically.
          </p>
          <p>
            The agent can spend up to the budget you set here, from this Haven wallet only. It
            cannot move funds anywhere else, and it never holds a key of its own.
          </p>
          <p>
            The budget refills at the end of each period. Nothing carries over, so an unspent
            budget does not stack up into a larger one next period.
          </p>
          <p>
            You can stop this agent's budget at any time. Stopping it takes effect on-chain, so it
            ends the budget whether or not Haven is reachable.
          </p>
          <p>
            Anything the agent pays for shows up in your transaction history with the merchant, the
            amount, and the rule that allowed it.
          </p>
          <p>
            Requests above the remaining budget are declined outright — the budget you approve
            here is enforced on-chain, and nothing above it can be paid.
          </p>
        </div>
      </Modal>

      <InfoModal
        open={infoModalOpen}
        onClose={() => setInfoModalOpen(false)}
        pages={modalInfoPages}
      />

      <ComingSoonModal
        open={comingSoonOpen}
        onClose={() => setComingSoonOpen(false)}
      />

      {/* `leading` and `footer` are the two optional slots
          `TransactionDetailPanel` fills (#4267): the counterparty's mark
          before the title, and the explorer link. */}
      <SidePanel
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        leading={<Monogram name="api.vendor.com" decorative />}
        title="api.vendor.com"
        subtitle="Paid request"
        footer={
          <Button variant="tertiary" size="sm" onClick={() => setPanelOpen(false)}>
            View on explorer
          </Button>
        }
      >
        <p className="text-sm text-[var(--v2-ink-2)]">
          Detail content goes here — the transactions route uses this panel for per-transaction
          breakdowns: a header summary, plain-word details and a closed Technical details
          disclosure.
        </p>
      </SidePanel>

      {/* #4320: the REAL shared drawer, one mount per open — the transaction
          routes mount exactly this component; the three buttons above feed it
          a production-shaped row per `settlementTracking` state. Closed
          renders null, so nothing here enters the resting page. */}
      <TransactionDetailPanel
        transaction={dsSettlement ? DS_SETTLEMENT_ROWS[dsSettlement] : null}
        open={dsSettlement !== null}
        onClose={() => setDsSettlement(null)}
      />

      {confirmOpen ? (
        <ConfirmDialog
          open
          title="Stop this budget?"
          body="Ampersand can no longer spend from this 250 USDC/week budget. This can't be undone, but you can set a new budget for the agent at any time."
          confirmLabel="Stop budget"
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => setConfirmOpen(false)}
        />
      ) : null}
    </div>
  )
}
