'use client'

import { useEffect, useMemo, useState } from 'react'
import { notFound } from 'next/navigation'
import { QrCode } from 'lucide-react'
import { useMerchantServicesContext } from '@/context/MerchantServicesContext'
import type { SmartAccount } from '@/context/AuthContext'
import { useMerchantCatalogue } from '@/hooks/useMerchantCatalogue'
import { usePreferences } from '@/hooks/usePreferences'
import { useSalesPayments } from '@/hooks/useSalesPayments'
import { resolveChainOrNull } from '@/lib/chains'
import { SALES_DEFAULT_PERIOD, SALES_FACET_KEYS, SALES_KINDS, catalogueNeedsAttention, salesDayRange } from '@/lib/sales'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { PageHeader } from '@/components/ui/PageHeader'
import { PeriodPicker } from '@/components/ui/PeriodPicker'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { Tabs } from '@/components/ui/Tabs'
import { useListUrlState } from '@/components/ui/useListUrlState'
import { useTabUrlState } from '@/components/ui/useTabUrlState'
import type { ListState, ListUrlSchema, PeriodValue } from '@/components/ui/list-url-codec'
import ReceiveDialog from '@/components/ReceiveDialog'
import { SalesFirstRun } from '@/components/sales/SalesFirstRun'
import { SalesOverviewTab } from '@/components/sales/SalesOverviewTab'
import { SalesPayersTab } from '@/components/sales/SalesPayersTab'
import { SalesPaymentPanel } from '@/components/sales/SalesPaymentPanel'
import { SalesProductsTab } from '@/components/sales/SalesProductsTab'
import { SalesSetupTab } from '@/components/sales/SalesSetupTab'

/**
 * The Sales page (#4900, epic #4885; approved on #4894).
 *
 * Four tabs — Overview, Products, Payers, Setup — held in `?tab=`, and for
 * the first three one period held in `?period=` (or `?from=&to=`), the
 * list-controls codec's own keys, beside the Overview payments list's search
 * (`?q=`) and its Product, Payer and Recorded facets (`?product=`, `?payer=`,
 * `?recorded=`; #4960). Those filters narrow the Overview only: they stay in
 * the URL across a tab switch and Products and Payers show the whole period
 * (#5137). The page exists only while merchant services are on:
 *
 * - the setting is the shell's one read (`MerchantServicesContext`, #4904);
 *   this page never reads it again;
 * - while it loads: the route's loading pattern, never a 404;
 * - off (or no Sales account): the address answers as not found, the same
 *   `notFound()` an unknown route gets — the entry is already absent from the
 *   menu;
 * - a failed read is not "off": it says so and offers a retry.
 */

const TABS = ['overview', 'products', 'payers', 'setup'] as const
type SalesTab = (typeof TABS)[number]

/**
 * The page's default period (#5189): presets and custom days, no All time —
 * the reads take days and the Revenue tile compares against the period before
 * this one, so the period must be bounded. The value lives in `lib/sales.ts`
 * because the row links carry it and must omit it exactly when the codec does.
 */
const DEFAULT_PERIOD: PeriodValue = SALES_DEFAULT_PERIOD

/**
 * A module constant: `useListUrlState` re-parses on a new schema identity.
 */
const SALES_URL_SCHEMA: ListUrlSchema = {
  period: { allowAllTime: false, allowCustom: true, defaultValue: DEFAULT_PERIOD },
  // #4960: product and payer options load with the facets read, so they list
  // no `values` (a value read before the options arrive must survive).
  facets: [
    { id: SALES_FACET_KEYS.product, selection: 'multi' },
    { id: SALES_FACET_KEYS.payer, selection: 'multi' },
    { id: SALES_FACET_KEYS.kind, selection: 'multi', values: SALES_KINDS },
  ],
}

export default function SalesClient() {
  const { status, enabled, merchantAccount, refresh } = useMerchantServicesContext()

  if (status === 'loading') return <RouteLoading className="p-8" />
  if (status === 'error') {
    return (
      <div className="max-w-6xl" data-testid="sales-setting-error">
        <EmptyState
          title="Sales could not load"
          body="Your payments are unchanged."
          action={
            <Button variant="ghost" size="sm" onClick={() => void refresh()}>
              Try again
            </Button>
          }
        />
      </div>
    )
  }
  if (!enabled || merchantAccount === null) notFound()

  return <SalesPage account={merchantAccount} />
}

function SalesPage({ account }: { account: NonNullable<ReturnType<typeof useMerchantServicesContext>['merchantAccount']> }) {
  const { currency } = usePreferences()
  // `server`: the filters and the search are sent to the reads, so the search
  // commits once typing pauses, not on every keystroke (#4960).
  const [listState, setListState, { searchEpoch, bumpSearchEpoch }] = useListUrlState(SALES_URL_SCHEMA, {
    filtering: 'server',
  })
  const { tab, setTab } = useTabUrlState<SalesTab>({
    tabs: TABS,
    defaultTab: 'overview',
    basePath: '/sales',
    keepOtherParams: true,
  })
  const [receiveOpen, setReceiveOpen] = useState(false)
  const [openPayment, setOpenPayment] = useState<string | null>(null)
  // Bumped when a sale record is cleared: the Overview reads again, so the
  // list row and the tiles follow the panel. (Products and Payers read the
  // period afresh each time they are opened.)
  const [refreshKey, setRefreshKey] = useState(0)
  // One catalogue read for the page: the Products tab's table, its count and
  // warning dot, and the Setup tab's kit-address field describe the same answer.
  const catalogue = useMerchantCatalogue()

  const period = listState.period ?? DEFAULT_PERIOD
  const range = useMemo(() => salesDayRange(period), [period])

  // First run: has the account EVER been paid? One payment of the whole
  // history answers it, whatever period the page is on (a quiet period is not a
  // first run).
  // #5012: live until the account has been paid, so the first payment turns
  // the first-run screen into the overview without a reload. Once paid, the
  // answer cannot change back, so it stops polling.
  const [awaitingFirstPayment, setAwaitingFirstPayment] = useState(true)
  const ever = useSalesPayments(null, { limit: 1, live: awaitingFirstPayment })
  const everPaid = ever.payments.length > 0
  useEffect(() => {
    if (everPaid) setAwaitingFirstPayment(false)
  }, [everPaid])
  const firstRun = !ever.loading && !ever.failed && ever.payments.length === 0

  // The Receive dialog wants an account object. The Sales account is a real
  // Haven account the setting already named, so it is shaped from that, not
  // looked up in the user's account list.
  const receiveAccount: SmartAccount = useMemo(
    () => ({
      id: account.id,
      account_address: account.account_address,
      chain_id: account.chain_id,
      name: account.name,
      is_default: false,
      created_at: account.created_at,
    }),
    [account],
  )

  const network = resolveChainOrNull(account.chain_id)?.name
  const meta = network ? `${account.name} · ${network}` : account.name

  const productCount = catalogue.data?.products.length ?? 0
  const attention = catalogueNeedsAttention(catalogue.data)

  const openSetup = () => {
    setOpenPayment(null)
    setTab('setup')
  }

  const changePeriod = (next: PeriodValue) => {
    const nextState: ListState = { ...listState, period: next }
    setListState(nextState)
  }

  return (
    <div className="max-w-6xl" data-testid="sales-page">
      <PageHeader
        title="Sales"
        subtitle="What your Sales account received, and what each payment was for."
        meta={meta}
        actions={
          <>
            <Button variant="ghost" leadingIcon={QrCode} onClick={() => setReceiveOpen(true)}>
              Receive
            </Button>
            {tab !== 'setup' && !firstRun ? (
              <PeriodPicker
                value={period}
                onChange={changePeriod}
                allowAllTime={false}
                allowCustom
                defaultValue={DEFAULT_PERIOD}
              />
            ) : null}
          </>
        }
      />

      <div className="mt-6">
        <Tabs
          ariaLabel="Sales"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'overview', label: 'Overview' },
            {
              value: 'products',
              label: 'Products',
              ...(productCount > 0 ? { count: productCount } : {}),
              ...(attention ? { warningDot: true } : {}),
            },
            { value: 'payers', label: 'Payers' },
            { value: 'setup', label: 'Setup', ...(attention ? { warningDot: true } : {}) },
          ]}
        />
      </div>

      {tab === 'overview' ? (
        ever.loading ? (
          <div className="mt-6">
            <RouteLoading />
          </div>
        ) : firstRun ? (
          <SalesFirstRun
            catalogue={catalogue}
            account={account}
            onShowAddress={() => setReceiveOpen(true)}
            setupHref="/sales?tab=setup"
          />
        ) : (
          <SalesOverviewTab
            range={range}
            currency={currency}
            chainId={account.chain_id}
            merchantName={account.name}
            onOpenPayment={setOpenPayment}
            refreshKey={refreshKey}
            controls={{ state: listState, onChange: setListState, searchEpoch, bumpSearchEpoch }}
          />
        )
      ) : tab === 'products' ? (
        <SalesProductsTab
          catalogue={catalogue}
          range={range}
          period={period}
          currency={currency}
          chainId={account.chain_id}
          byProduct={!ever.loading && !firstRun}
          pending={ever.loading}
          onOpenSetup={() => setTab('setup')}
        />
      ) : tab === 'payers' ? (
        ever.loading ? (
          <div className="mt-6">
            <RouteLoading />
          </div>
        ) : (
          <SalesPayersTab
            range={range}
            period={period}
            currency={currency}
            chainId={account.chain_id}
            firstRun={firstRun}
            onOpenSetup={() => setTab('setup')}
          />
        )
      ) : (
        <SalesSetupTab account={account} catalogue={catalogue} onShowAddress={() => setReceiveOpen(true)} />
      )}

      <SalesPaymentPanel
        txHash={openPayment}
        onClose={() => setOpenPayment(null)}
        onCleared={() => setRefreshKey((key) => key + 1)}
        onOpenSetup={openSetup}
      />
      <ReceiveDialog open={receiveOpen} account={receiveAccount} onClose={() => setReceiveOpen(false)} />
    </div>
  )
}
