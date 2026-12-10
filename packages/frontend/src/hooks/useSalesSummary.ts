'use client'

/**
 * The Sales summary read for one period (#4900, epic #4885): every figure a
 * Sales tab shows comes from ONE response per tab and period, never from loaded rows, so
 * a period of several thousand payments costs one small read. The Overview
 * reads it for the tiles and the chart, the Products tab for the one
 * Products table's Revenue and Sales cells (#5188), the Payers tab for the By payer card
 * (#5137).
 *
 * `GET /merchant-sales/summary?from&to` (#4897; UTC calendar days, inclusive).
 * Pass `null` to skip the read (the Revenue comparison on a period with
 * nothing to compare to, a page that is not mounted on a Sales account, or
 * the Payers tab in first run).
 * The state keys on the range, so changing the period shows loading, not the
 * previous period's figures under the new period's label; a superseded answer
 * never writes.
 *
 * #4960: `filters` narrow the summary as they narrow the list (#4959 reads the
 * same filtered relation for both), so the Overview's tiles, chart and rows
 * agree for one filter set. The state keys on them too. Only the Overview
 * passes filters: the Products and Payers tabs read the whole period (#5137).
 *
 * #5012: `live` re-reads the summary every 10 s while the tab is visible
 * (`useVisiblePolling`), SILENTLY: the figures on screen stay until the new
 * answer replaces them, a failed re-read keeps them, and nothing shows
 * loading. Each read also asks the backend to refresh the account's index
 * (throttled there per account), which is how a payment nobody reported
 * appears while the owner is looking.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { useVisiblePolling } from '@/hooks/useVisiblePolling'
import { NO_SALES_FILTERS, salesFilterQuery, type SalesDayRange, type SalesFilters, type SalesSummary } from '@/lib/sales'

export interface UseSalesSummaryResult {
  data: SalesSummary | null
  loading: boolean
  failed: boolean
  refetch: () => void
  /**
   * The silent re-read (#5012), exposed for a caller that has just changed
   * something the summary shows (#5190: a payer saved as a contact). It never
   * sets `loading` and never clears `data`, so the rows stay on screen and the
   * changed one updates in place — `refetch` would flash the skeleton.
   */
  reread: () => Promise<void>
}

export function useSalesSummary(
  range: SalesDayRange | null,
  filters: SalesFilters = NO_SALES_FILTERS,
  { live = false }: { live?: boolean } = {},
): UseSalesSummaryResult {
  const [data, setData] = useState<SalesSummary | null>(null)
  const [loading, setLoading] = useState(range !== null)
  const [failed, setFailed] = useState(false)
  const requestIdRef = useRef(0)
  const from = range?.from ?? null
  const to = range?.to ?? null
  const filterQuery = salesFilterQuery(filters)

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current
    if (from === null || to === null) {
      setData(null)
      setLoading(false)
      setFailed(false)
      return
    }
    setLoading(true)
    setFailed(false)
    setData(null)
    try {
      const response = await api.get<SalesSummary>(
        `/merchant-sales/summary?from=${from}&to=${to}${filterQuery ? `&${filterQuery}` : ''}`,
      )
      if (requestIdRef.current !== requestId) return
      setData(response)
    } catch {
      if (requestIdRef.current !== requestId) return
      setFailed(true)
    } finally {
      if (requestIdRef.current === requestId) setLoading(false)
    }
  }, [from, to, filterQuery])

  useEffect(() => {
    void load()
    return () => {
      requestIdRef.current += 1
    }
  }, [load])

  // The silent re-read does not take a request id of its own: it answers for
  // the read in force when it started, and is dropped if the range, the
  // filters or a full load moved on meanwhile.
  const silentRead = useCallback(async () => {
    if (from === null || to === null) return
    const requestId = requestIdRef.current
    try {
      const response = await api.get<SalesSummary>(
        `/merchant-sales/summary?from=${from}&to=${to}${filterQuery ? `&${filterQuery}` : ''}`,
      )
      if (requestIdRef.current !== requestId) return
      setData(response)
      setFailed(false)
    } catch {
      // Keep the figures on screen; the next tick tries again.
    }
  }, [from, to, filterQuery])

  // The poll only runs for a live read; the exposed `reread` is the same read
  // without that gate, because a caller asking for it has a reason of its own.
  const poll = useCallback(async () => {
    if (!live) return
    await silentRead()
  }, [live, silentRead])
  useVisiblePolling(poll)

  return { data, loading, failed, refetch: () => void load(), reread: silentRead }
}
