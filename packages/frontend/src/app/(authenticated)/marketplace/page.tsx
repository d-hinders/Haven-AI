'use client'

import { Suspense, useMemo, useState } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { MerchantGrid } from '@/components/marketplace/MerchantGrid'
import CatalogSubmitModal from '@/components/CatalogSubmitModal'
import { useMerchants } from '@/hooks/useCatalog'
import { useAuth } from '@/context/AuthContext'
import { resolveDefaultAccount } from '@/lib/default-account'
import { listingIndexNames, marketplaceSelectionSummary } from '@/lib/marketplace'

/**
 * The grid half of `/marketplace` (#3079, epic #3077). Rendered inside
 * `Suspense` because the grid's list-controls URL state reads
 * `useSearchParams` (`useListUrlState`, #4114) and needs a boundary under
 * static rendering: the old `/catalog?category=ai` links redirect here with
 * their query intact (`next.config.ts`), and the codec honours it rather
 * than dropping the filter. The page header sits above the boundary so the
 * static shell paints something.
 */
function MarketplaceContent() {
  const { merchants, loading, error, refetch } = useMerchants()
  const [submitOpen, setSubmitOpen] = useState(false)
  // #3979: the grid's network facet starts on the user's own network.
  const { user } = useAuth()
  const defaultChainId = resolveDefaultAccount(user?.accounts)?.chain_id ?? null
  const summary = useMemo(() => marketplaceSelectionSummary(merchants), [merchants])

  return (
    <>
      {!loading && !error && summary && (
        <p className="mb-4 v2-text-meta text-[var(--v2-ink-3)]" data-testid="marketplace-summary">
          <span className="font-semibold text-[var(--v2-ink)]">
            {summary.providers === 1 ? '1 provider' : `${summary.providers} providers`} ·{' '}
            {summary.services === 1 ? '1 service' : `${summary.services} services`}
          </span>{' '}
          your agents can pay for.
          {summary.indexes.length > 0 &&
            ` Includes services listed on ${listingIndexNames(summary.indexes)}, each checked by Haven before it is shown here.`}
        </p>
      )}
      <MerchantGrid
        merchants={merchants}
        loading={loading}
        error={error}
        onSubmit={() => setSubmitOpen(true)}
        onRetry={() => void refetch()}
        defaultChainId={defaultChainId}
      />

      <CatalogSubmitModal
        open={submitOpen}
        onClose={() => setSubmitOpen(false)}
        onVerifiedPayable={() => void refetch()}
      />
    </>
  )
}

export default function MarketplacePage() {
  return (
    <div className="max-w-5xl" data-testid="marketplace-page">
      <PageHeader
        title="Marketplace"
        subtitle="Paid APIs and tools your agents can use. Copy a prompt and give it to an agent."
      />
      {/* The grid's own measured skeleton, so a capture between shell paint
          and boundary resolve is not an empty page that clears the content floor. */}
      <Suspense fallback={<MerchantGrid merchants={[]} loading error={null} onSubmit={() => {}} />}>
        <MarketplaceContent />
      </Suspense>
    </div>
  )
}
