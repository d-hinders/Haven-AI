'use client'

/**
 * The contact dialog, extracted from the Contacts page (#5190) so the Sales
 * Payers tab can open the SAME dialog rather than a second copy of it. The
 * Contacts page is its first consumer and keeps its copy; the Payers tab is
 * the second and passes `copy="payer"` plus a `prefilledAddress`.
 *
 * Two things the extraction adds, both only reachable from the payer side:
 *
 * - **`prefilledAddress`** — the address the dialog opens with. It holds the
 *   FULL address (the payer row shows the short one) and is read-only, because
 *   the row it came from is a fact about a payment that already happened, not
 *   something the owner edits here. Focus starts in the name field, which is
 *   the only field left to fill.
 * - **`copy="payer"`** — the dialog's own copy is written for someone you are
 *   about to pay ("a recipient address … who you are paying"), which is wrong
 *   for someone who paid you. The payer variant says what the name does and
 *   nothing about Haven or about the payer using it (#4894, #5088).
 *
 * The dialog's title and its buttons are unchanged in both variants: the
 * Contacts page's unit tests and `e2e/modal-action-row-reachability.spec.ts`
 * key on "Add contact" / "Save changes", and a second set of labels for the
 * same dialog would be a second dialog in everything but markup.
 */

import { Info } from 'lucide-react'
import { useId, useRef, useState, type FormEvent } from 'react'
import { ApiRequestError } from '@/lib/api'
import { isValidAddress } from '@/lib/format'
import type { Contact } from '@/hooks/useContacts'
import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/Icon'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'

/**
 * Which copy the dialog speaks. `contacts` is the Contacts page's own wording
 * (unchanged); `payer` is for an address that paid the owner.
 */
export type ContactDialogCopy = 'contacts' | 'payer'

const COPY: Record<ContactDialogCopy, { intro: string; addressLabel: string }> = {
  contacts: {
    intro:
      'Save a name for a recipient address so payment reviews can show who you are paying. The payment network is chosen when you send from a Haven wallet.',
    addressLabel: 'Recipient address',
  },
  payer: {
    intro: 'Save a name for this address. Haven shows the name wherever the address appears.',
    addressLabel: 'Address',
  },
}

export interface ContactDialogProps {
  mode: 'add' | 'edit'
  initial?: { id: string; name: string; address: string }
  /**
   * The owner's saved contacts, for the add-mode duplicate hint. Omitted by the
   * Payers tab on purpose: it does not load the contact list, and a duplicate
   * there is answered by the backend's 409, shown as this dialog's error.
   */
  existingContacts?: Contact[]
  /**
   * A full address the dialog opens with. When given, the address field holds
   * it, is read-only, and focus starts in the name field.
   */
  prefilledAddress?: string
  /** Which copy the dialog speaks. Defaults to the Contacts page's. */
  copy?: ContactDialogCopy
  onSave: (name: string, address: string) => Promise<void>
  onClose: () => void
}

export function ContactDialog({
  mode,
  initial,
  existingContacts = [],
  prefilledAddress,
  copy = 'contacts',
  onSave,
  onClose,
}: ContactDialogProps) {
  const text = COPY[copy]
  const [name, setName] = useState(initial?.name ?? '')
  const [address, setAddress] = useState(prefilledAddress ?? initial?.address ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // Binds the footer's submit button to the form in the body (#1946). Two of
  // these dialogs never coexist, but a generated id costs nothing and cannot
  // collide with anything else on the page.
  const formId = useId()
  // The name field is the first focusable in the body, so this is the default
  // target anyway; passing it explicitly is what makes "focus starts in the
  // name field" a property of the dialog rather than of the field order.
  const nameRef = useRef<HTMLInputElement>(null)

  const trimmedAddress = address.trim()
  const duplicateContact =
    mode === 'add' && isValidAddress(trimmedAddress)
      ? existingContacts.find((contact) => contact.address.toLowerCase() === trimmedAddress.toLowerCase()) ?? null
      : null

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) {
      setError('Enter a contact name.')
      return
    }
    if (mode === 'add' && !isValidAddress(trimmedAddress)) {
      setError('Enter a valid recipient address.')
      return
    }
    if (duplicateContact) {
      setError(`This address is already saved as ${duplicateContact.name}.`)
      return
    }

    setSaving(true)
    setError('')
    try {
      await onSave(name.trim(), trimmedAddress)
      onClose()
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'We could not save this contact. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      onClose={saving ? () => {} : onClose}
      closeOnBackdrop={!saving}
      closeButtonDisabled={saving}
      initialFocusRef={nameRef}
      title={mode === 'add' ? 'Add contact' : 'Edit contact'}
      /*
        #1946: the actions live in the footer, which `ui/Modal` renders OUTSIDE
        the scrolling body. Measured before moving them, because an unmeasured
        fix is a change with no defect behind it: with the duplicate-address
        hint showing, this dialog's body overflows and the Save button sat 37px
        below the fold on a landscape phone (844x390) and 27px below at 200%
        browser zoom (640x400, which WCAG 1.4.4 requires to work). With the
        save-error box showing instead, both numbers go to ~98px and ~89px.
        Neither of #1946's other two candidates could be made to overflow at any
        supported viewport, so neither was touched.

        The submit button reaches the form below by `form={formId}` rather than
        by nesting, which is what keeps Enter-in-a-text-field submitting.
      */
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving || !!duplicateContact}>
            {saving ? 'Saving…' : mode === 'add' ? 'Add contact' : 'Save changes'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm leading-relaxed text-[var(--v2-ink-2)]">{text.intro}</p>

        <div>
          <label htmlFor="contact-name" className="mb-1.5 block text-xs font-medium text-[var(--v2-ink-2)]">
            Contact name
          </label>
          <Input
            id="contact-name"
            ref={nameRef}
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError('')
            }}
            placeholder="Acme Services"
          />
        </div>

        {mode === 'add' ? (
          <div>
            <label htmlFor="contact-address" className="mb-1.5 block text-xs font-medium text-[var(--v2-ink-2)]">
              {text.addressLabel}
            </label>
            <Input
              id="contact-address"
              type="text"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value)
                setError('')
              }}
              placeholder="0x…"
              className="font-mono"
              /*
                A prefilled address is the payer's, read off a payment that
                already happened: the owner names it, they do not retype it.
                `readOnly` (not `disabled`) keeps it focusable and copyable.
              */
              readOnly={prefilledAddress !== undefined}
              aria-readonly={prefilledAddress !== undefined ? true : undefined}
            />
          </div>
        ) : initial ? (
          <div>
            <p className="mb-1.5 text-xs font-medium text-[var(--v2-ink-2)]">{text.addressLabel}</p>
            <p className="break-all rounded-md border border-[var(--v2-border)] bg-[var(--v2-surface)] px-3 py-2 font-mono text-sm text-[var(--v2-ink-2)]">
              {initial.address}
            </p>
          </div>
        ) : null}

        {duplicateContact && !error && (
          <p
            role="status"
            className="flex items-start gap-2 text-xs leading-relaxed text-[var(--v2-ink-3)]"
          >
            <Icon icon={Info} className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            <span>
              This address is already saved as{' '}
              <span className="font-medium text-[var(--v2-ink-2)]">{duplicateContact.name}</span>.
            </span>
          </p>
        )}

        {error && (
          <div className="rounded-lg border border-danger/20 bg-[var(--v2-danger-soft)] px-3 py-2.5 text-sm text-[var(--v2-danger)]">
            {error}
          </div>
        )}

      </form>
    </Modal>
  )
}

export default ContactDialog
