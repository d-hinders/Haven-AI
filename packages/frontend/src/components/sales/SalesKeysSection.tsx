'use client'

import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import ConfirmDialog from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/Button'
import { DetailList, type DetailListItem } from '@/components/ui/DetailList'
import { InlineAlert } from '@/components/ui/InlineAlert'
import { ListDisclosureRow } from '@/components/ui/ListDisclosureRow'
import { Skeleton } from '@/components/ui/Skeleton'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { useToast } from '@/components/ui/Toast'
import { useOptionalAuth } from '@/context/AuthContext'
import { useT } from '@/context/LocaleContext'
import { salesKeyLabel, useMerchantKeys } from '@/hooks/useMerchantKeys'
import { timeAgo } from '@/lib/format'
import { classifySalesActionError } from '@/lib/merchant-services'
import { SALES_KEY_CANT_SENTENCE, type SalesKey } from '@/lib/sales'
import { CreateSalesKeyDialog } from './CreateSalesKeyDialog'

/** The documented limits of a Sales key (docs/security/merchant-key-limits.md). */
const LIMITS_HREF = 'https://github.com/d-hinders/Haven-AI/blob/dev/docs/security/merchant-key-limits.md'

const shortDate = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(iso))

/**
 * The Sales keys section of the Setup tab (#4905, approved on #4894): the
 * account's keys by prefix, **Create Sales key**, and a revoke per live key.
 *
 * - **List**: a `DetailList` (trailing actions) — prefix, who created it and
 *   when, last used, a `Revoked` badge once revoked. The secret is never here:
 *   the API returns the prefix only.
 * - **Active first, revoked folded away (#5191)**: the backend lists newest
 *   first with revoked keys in place, so on an account with a few rotations the
 *   revoked ones take half the list. The list is a **stable partition** of that
 *   order — `filter` keeps the backend's order inside each group, so nothing is
 *   re-sorted — with the active keys rendered and the revoked ones behind a
 *   `ListDisclosureRow` ("Show 3 revoked" / "Hide 3 revoked", closed by
 *   default; owner decision 2026-12-10, answer A). With no revoked keys the row
 *   renders nothing; with only revoked keys the section says there is no active
 *   key above the row.
 * - **Create**: `CreateSalesKeyDialog`, mounted only while open so closing
 *   drops the secret with it.
 * - **Revoke**: `ConfirmDialog`, then a toast and a re-read. The revoked key
 *   moves behind the disclosure, so focus follows it there once the re-read
 *   shows it revoked.
 */
export function SalesKeysSection() {
  const { keys, loading, failed, create, revoke } = useMerchantKeys()
  const userId = useOptionalAuth()?.user?.id ?? null
  const { toast } = useToast()
  const copy = useT().settings.sales.actions
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<SalesKey | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)
  // #5191: the id of the key just revoked, while the re-read that moves it
  // behind the disclosure is still in flight.
  const [focusAfterRevoke, setFocusAfterRevoke] = useState<string | null>(null)
  const disclosureRef = useRef<HTMLButtonElement>(null)

  // A stable partition of the backend's order: `filter` preserves it inside
  // each group, so each group stays newest first and nothing is re-sorted.
  const activeKeys = keys.filter((key) => key.revoked_at === null)
  const revokedKeys = keys.filter((key) => key.revoked_at !== null)

  // #5191: focus moves to the disclosure once the re-read shows the revoked
  // key there — the row does not exist before that, and focusing a row that is
  // about to change its count would be a lie about where the key went.
  useEffect(() => {
    if (focusAfterRevoke === null) return
    const landed = keys.some((key) => key.id === focusAfterRevoke && key.revoked_at !== null)
    if (!landed) return
    setFocusAfterRevoke(null)
    disclosureRef.current?.focus()
  }, [focusAfterRevoke, keys])

  // The list is the caller's own keys (the route lists by the session's user), so an
  // unknown user id (auth not read yet) reads as "you", never "someone else".
  const by = (id: string | null) => (userId === null || id === null || id === userId ? 'you' : 'someone else')

  const confirmRevoke = async () => {
    if (revoking === null) return
    setRevokeBusy(true)
    setRevokeError(null)
    try {
      await revoke(revoking.id)
      toast.success('Key revoked.')
      setFocusAfterRevoke(revoking.id)
      setRevoking(null)
    } catch (caught) {
      // The revoke may have committed before the answer was lost (#5038): that
      // case says to check the list, never "It still works".
      const outcome = classifySalesActionError(caught)
      if (outcome.kind === 'unknown_outcome') setRevokeError(copy.unknownOutcome.revokeKey)
      else if (outcome.kind === 'rate_limited') setRevokeError(copy.rateLimited)
      else setRevokeError('Haven could not revoke the key. It still works. Try again.')
    } finally {
      setRevokeBusy(false)
    }
  }

  const rowFor = (key: SalesKey): DetailListItem => {
    const revoked = key.revoked_at !== null
    return {
      id: key.id,
      label: salesKeyLabel(key.key_prefix),
      value: (
        <span className="flex flex-wrap items-center gap-2">
          <span>
            Created by {by(key.created_by)}, {shortDate(key.created_at)}
          </span>
          {revoked ? <StatusBadge tone="danger">Revoked</StatusBadge> : null}
        </span>
      ),
      helper: revoked
        ? `Revoked by ${by(key.revoked_by)}, ${shortDate(key.revoked_at as string)}`
        : key.last_used_at
          ? `Last used ${timeAgo(key.last_used_at)}`
          : 'Never used',
      actions: revoked ? undefined : (
        <Button variant="ghost" size="sm" onClick={() => {
            setRevokeError(null)
            setRevoking(key)
          }}>
          Revoke
        </Button>
      ),
    }
  }

  return (
    <div id="sales-keys" data-testid="sales-keys-section">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h2 className="text-sm font-semibold text-[var(--v2-ink)]">Sales keys</h2>
          <p className="mt-1 text-xs text-[var(--v2-ink-3)]">
            Your seller uses a Sales key to report what each payment was for. {SALES_KEY_CANT_SENTENCE}{' '}
            <a
              href={LIMITS_HREF}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[var(--v2-brand)] hover:text-[var(--v2-brand-strong)]"
            >
              What a key can do
            </a>
          </p>
        </div>
        <Button size="sm" variant="ghost" leadingIcon={Plus} className="shrink-0" onClick={() => setCreating(true)}>
          Create Sales key
        </Button>
      </div>

      <div className="mt-3" data-testid="sales-keys-list">
        {loading && keys.length === 0 ? (
          <Skeleton variant="text" className="h-4 w-48" />
        ) : failed && keys.length === 0 ? (
          <p className="text-sm text-[var(--v2-ink-2)]">Your Sales keys could not load. Your payments are unchanged.</p>
        ) : keys.length === 0 ? (
          <p className="text-sm text-[var(--v2-ink-2)]">
            No Sales keys yet. Your seller needs one to report what each payment was for.
          </p>
        ) : (
          <>
            {activeKeys.length === 0 ? (
              <p className="text-sm text-[var(--v2-ink-2)]">No active Sales key. Create one for your seller.</p>
            ) : (
              <DetailList items={activeKeys.map(rowFor)} />
            )}
            <ListDisclosureRow
              ref={disclosureRef}
              count={revokedKeys.length}
              label="revoked"
              divided={activeKeys.length > 0}
              className={activeKeys.length === 0 ? 'mt-2' : ''}
            >
              <DetailList className="pt-3" items={revokedKeys.map(rowFor)} />
            </ListDisclosureRow>
          </>
        )}
      </div>

      {creating ? <CreateSalesKeyDialog create={create} onClose={() => setCreating(false)} /> : null}

      <ConfirmDialog
        open={revoking !== null}
        onCancel={() => {
          if (revokeBusy) return
          setRevokeError(null)
          setRevoking(null)
        }}
        onConfirm={confirmRevoke}
        title={`Revoke ${revoking ? salesKeyLabel(revoking.key_prefix) : ''}?`}
        body="Your seller stops being able to report sales with this key straight away. Payments still arrive and count; they show with no product until your seller has a new key."
        confirmLabel="Revoke key"
        busyLabel="Revoking…"
        loading={revokeBusy}
        error={revokeError ? <InlineAlert>{revokeError}</InlineAlert> : undefined}
      />
    </div>
  )
}

export default SalesKeysSection
