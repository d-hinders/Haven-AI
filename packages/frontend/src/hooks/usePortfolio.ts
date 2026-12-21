'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { api } from '@/lib/api'
import { useVisiblePolling } from '@/hooks/useVisiblePolling'
import type { PortfolioResponse, PortfolioBreakdown } from '@/types/transactions'

interface UsePortfolioReturn {
  totalUsd: number
  totalEur: number
  totalSek: number
  breakdown: PortfolioBreakdown[]
  /**
   * #4021 — the account's most recent outgoing transfer (agent payment or
   * owner send), ISO-8601; null when it has never sent anything. The card
   * footer's "Last payment {relative}" reads this; `?? null` keeps an absent
   * key from reading as "loading" or crashing a render.
   */
  lastOutgoingAt: string | null
  loading: boolean
  error: string | null
  refetch: () => void
}

interface UsePortfolioOptions {
  chainId?: number
}

export function usePortfolio(
  accountAddress: string | null,
  { chainId }: UsePortfolioOptions = {},
): UsePortfolioReturn {
  const [totalUsd, setTotalUsd] = useState(0)
  const [totalEur, setTotalEur] = useState(0)
  const [totalSek, setTotalSek] = useState(0)
  const [breakdown, setBreakdown] = useState<PortfolioBreakdown[]>([])
  const [lastOutgoingAt, setLastOutgoingAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const generationRef = useRef(0)

  const fetchPortfolio = useCallback(async (silent = false) => {
    const generation = ++generationRef.current

    if (!accountAddress) {
      setTotalUsd(0)
      setTotalEur(0)
      setTotalSek(0)
      setBreakdown([])
      setLastOutgoingAt(null)
      setError(null)
      setLoading(false)
      return
    }

    try {
      // #2732: silent visible-poll ticks must not flash the skeleton, and
      // must not clear a visible error banner until they actually succeed.
      if (!silent) {
        setLoading(true)
        setError(null)
      }
      const chainQuery = chainId === undefined ? '' : `?chain_id=${encodeURIComponent(String(chainId))}`
      const data = await api.get<PortfolioResponse>(
        `/portfolio/${accountAddress}${chainQuery}`,
      )
      if (generationRef.current === generation) {
        // `?? 0` — `formatFiatDisplay` on the accounts overview calls
        // `.toLocaleString` on these; an absent key took `/accounts` down (#3093 review).
        setTotalUsd(data.totalUsd ?? 0)
        setTotalEur(data.totalEur ?? 0)
        setTotalSek(data.totalSek ?? 0)
        // `?? []` — an absent key must degrade, not crash the route (#3093).
        setBreakdown(data.breakdown ?? [])
        // `?? null` — an absent key (an older backend) means "never sent",
        // not a crash; the footer's copy rules handle null (#4021).
        setLastOutgoingAt(data.lastOutgoingAt ?? null)
        if (silent) setError(null)
      }
    } catch (err) {
      // A failed silent tick keeps the last good totals and any visible
      // error exactly as it was.
      if (generationRef.current === generation && !silent) {
        setError(err instanceof Error ? err.message : 'Failed to load portfolio')
      }
    } finally {
      if (generationRef.current === generation) {
        setLoading(false)
      }
    }
  }, [chainId, accountAddress])

  useEffect(() => {
    if (!accountAddress) {
      generationRef.current += 1
      setLoading(false)
      return
    }

    fetchPortfolio()

    return () => {
      generationRef.current += 1
    }
  }, [fetchPortfolio, accountAddress])

  // #2732: the 60s interval moved into the shared visible-only policy — 10s
  // while visible, immediate fetch on return-to-visible, zero fetches while
  // hidden. Silent ticks never flip `loading` back on.
  useVisiblePolling(() => {
    void fetchPortfolio(true)
  })

  return { totalUsd, totalEur, totalSek, breakdown, lastOutgoingAt, loading, error, refetch: fetchPortfolio }
}
