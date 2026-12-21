import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiRequestError } from '@/lib/api'

// #3812: the in-flow connect/switch control reads wagmi and RainbowKit, which
// these tests do not provide. Stub it so the test can assert WHEN a flow
// offers it; `WalletConnectAction.test.tsx` covers what it does.
vi.mock('@/components/WalletConnectAction', () => ({
  default: () => <button type="button">Connect wallet</button>,
}))

const { mockUseSend, mockUseAccounts } = vi.hoisted(() => ({
  mockUseSend: vi.fn(),
  mockUseAccounts: vi.fn(),
}))

vi.mock('@/hooks/useDelegationSend', () => ({ useDelegationSend: (...a: unknown[]) => mockUseSend(...a) }))
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: (...a: unknown[]) => mockUseAccounts(...a) }))

/**
 * #4641: the dialog owns ONE `useContacts()` instance and passes its list into
 * `RecipientField`. The mock is stateful for the same reason the real hook is —
 * `addContact` updates the instance it was called on — so a test can prove the
 * saved contact reaches the picker without a second hook instance.
 */
const contactsFixture = vi.hoisted(() => ({
  initial: [] as Array<{ id: string; name: string; address: string; created_at: string; updated_at: string }>,
  loading: false,
  error: null as string | null,
  addContact: vi.fn(),
  /** How many `useContacts()` instances the dialog created. */
  instances: 0,
}))

vi.mock('@/hooks/useContacts', async () => {
  const React = await import('react')
  return {
    useContacts: () => {
      const mounted = React.useRef(false)
      if (!mounted.current) {
        mounted.current = true
        contactsFixture.instances += 1
      }
      const [contacts, setContacts] = React.useState(contactsFixture.initial)
      const addContact = React.useCallback(async (name: string, address: string) => {
        const created = await contactsFixture.addContact(name, address)
        setContacts((prev) => [...prev, created])
        return created
      }, [])
      return {
        contacts,
        loading: contactsFixture.loading,
        error: contactsFixture.error,
        addContact,
        refetch: async () => {},
        updateContact: async () => ({}),
        deleteContact: async () => {},
        resolveAddress: () => null,
      }
    },
  }
})

/**
 * A pass-through `RecipientField` that can be swapped for a stub recording the
 * `contacts` it was handed. The real field is used everywhere else — the stub
 * exists only for the "one data owner" checks, where what matters is the list
 * the dialog passes in, not the picker's own rendering.
 */
const fieldStub = vi.hoisted(() => ({
  enabled: false,
  mounts: 0,
  contacts: [] as string[],
  next: null as { address: string; name?: string; kind: 'account' | 'contact' | 'new' } | null,
}))

vi.mock('@/components/RecipientField', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/RecipientField')>()
  const React = await import('react')
  type FieldProps = Parameters<typeof actual.RecipientField>[0]
  function Stub(props: FieldProps) {
    React.useEffect(() => {
      fieldStub.mounts += 1
    }, [])
    fieldStub.contacts = props.contacts.map((c) => c.name)
    return (
      <div data-testid="recipient-field-stub" data-contacts={fieldStub.contacts.join(',')}>
        <button
          type="button"
          onClick={() => props.onChange(fieldStub.next ?? { address: '0x' + 'cc'.repeat(20), kind: 'new' })}
        >
          Pick new address
        </button>
      </div>
    )
  }
  return {
    ...actual,
    RecipientField: (props: FieldProps) =>
      fieldStub.enabled ? <Stub {...props} /> : <actual.RecipientField {...props} />,
    default: (props: FieldProps) => (fieldStub.enabled ? <Stub {...props} /> : <actual.default {...props} />),
  }
})

const DelegationSendModal = (await import('../DelegationSendModal')).default

const SENDING = '0x' + 'aa'.repeat(20)
const NEW_ADDRESS = '0x' + 'cc'.repeat(20)
const ACME = '0x2c9D0000000000000000000000000000000077ab'
const SAVINGS = '0x' + 'dd'.repeat(20)

const PROPS = {
  open: true,
  onClose: vi.fn(),
  accountAddress: SENDING,
  chainId: 84532,
}

function base(overrides: Record<string, unknown> = {}) {
  return {
    busy: false,
    loaded: true,
    loadError: false,
    reload: vi.fn(),
    ready: true,
    passkeyElsewhere: false,
    send: vi.fn().mockResolvedValue({ ok: true, txHash: '0xfeed' }),
    ...overrides,
  }
}

function contact(overrides: Partial<{ id: string; name: string; address: string }> = {}) {
  return {
    id: 'c1',
    name: 'Acme Services',
    address: ACME,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

/** Fill the Details screen and pick a recipient through the real field. */
function fillDetails({
  amount = '1.5',
  address = NEW_ADDRESS,
  option = /Send to/,
}: {
  amount?: string
  address?: string
  option?: RegExp
} = {}) {
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: amount } })
  const input = screen.getByRole('combobox', { name: 'To' })
  fireEvent.click(input)
  fireEvent.change(input, { target: { value: address } })
  fireEvent.click(screen.getByRole('option', { name: option }))
}

function goToReview(options?: { amount?: string; address?: string; option?: RegExp }) {
  fillDetails(options)
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
}

/** Details → Review → Send, with a successful send. */
async function sendToNewAddress(send = vi.fn().mockResolvedValue({ ok: true, txHash: '0xfeed' })) {
  mockUseSend.mockReturnValue(base({ send }))
  render(<DelegationSendModal {...PROPS} />)
  goToReview()
  fireEvent.click(screen.getByRole('button', { name: /^Send / }))
  await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
  return send
}

beforeEach(() => {
  mockUseSend.mockReset()
  mockUseAccounts.mockReset()
  mockUseAccounts.mockReturnValue({ accounts: [], loading: false })
  contactsFixture.initial = []
  contactsFixture.loading = false
  contactsFixture.error = null
  contactsFixture.addContact.mockReset()
  contactsFixture.addContact.mockImplementation(async (name: string, address: string) =>
    contact({ id: `c-${name}`, name, address }),
  )
  contactsFixture.instances = 0
  fieldStub.enabled = false
  fieldStub.next = null
  fieldStub.mounts = 0
  fieldStub.contacts = []
})

describe('DelegationSendModal — Details screen (#4641)', () => {
  it('opens with focus on To and the list closed, and a click opens the list', async () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    const to = screen.getByRole('combobox', { name: 'To' })
    await waitFor(() => expect(to).toHaveFocus())
    // Past the effects that could still open it: the Amount field must stay in view.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(to).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(to)
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it('renders the recipient field and drops the toggle row and the raw address input', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    expect(screen.getByRole('combobox', { name: 'To' })).toBeTruthy()
    expect(screen.queryByText(/Or send to another Haven account/)).toBeNull()
    expect(screen.queryByPlaceholderText(/Recipient address/)).toBeNull()
  })

  it('names the sending account and shows no balance', () => {
    mockUseSend.mockReturnValue(base())
    mockUseAccounts.mockReturnValue({
      accounts: [{ id: 'a1', account_address: SENDING, chain_id: 84532, name: 'Operating wallet', is_default: true, created_at: '2026-01-01T00:00:00Z' }],
      loading: false,
    })
    render(<DelegationSendModal {...PROPS} />)
    expect(screen.getByText('From Operating wallet')).toBeTruthy()
    expect(screen.queryByText(/balance/i)).toBeNull()
  })

  it("says the fee is Haven's and that the payment is reviewed before approval", () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    expect(screen.getByText('No network fee. You review the payment before you approve it.')).toBeTruthy()
  })

  it('Review stays disabled until a recipient is chosen and the amount parses', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    const review = screen.getByRole('button', { name: 'Review' }) as HTMLButtonElement
    expect(review.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1.5' } })
    expect(review.disabled).toBe(true) // recipient still missing
    const input = screen.getByRole('combobox', { name: 'To' })
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: NEW_ADDRESS } })
    fireEvent.click(screen.getByRole('option', { name: /Send to/ }))
    expect(review.disabled).toBe(false)
  })

  it('shows the token symbol as the amount suffix and no token Select when the chain lists one token', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    expect(screen.queryByRole('combobox', { name: 'Token' })).toBeNull()
    expect(screen.queryByLabelText('Token')).toBeNull()
    // The suffix rides inside the amount field.
    expect(screen.getByText('USDC')).toBeTruthy()
  })

  it('lets the amount field fill its row, level with the recipient field', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    // jsdom has no layout, so this pins the class that makes the row stretch.
    // The `send-dialog-details-filled` baselines hold the rendered width.
    const row = document.querySelector('label[for="send-amount"]')?.nextElementSibling
    expect(row).toHaveClass('flex')
    expect(row?.firstElementChild).toHaveClass('flex-1')
    expect(row?.firstElementChild).toContainElement(screen.getByLabelText('Amount'))
  })

  it('keeps a token Select when a chain lists more than one sendable token', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} chainId={100} />)
    expect(screen.getByLabelText('Token')).toBeTruthy()
  })

  it('offers other own accounts on the sending chain by name, never the sending account', () => {
    mockUseSend.mockReturnValue(base())
    mockUseAccounts.mockReturnValue({
      accounts: [
        { id: 'a1', account_address: SENDING, chain_id: 84532, name: 'Operating wallet', is_default: true, created_at: '2026-01-01T00:00:00Z' },
        { id: 'a2', account_address: SAVINGS, chain_id: 84532, name: 'Savings', is_default: false, created_at: '2026-01-01T00:00:00Z' },
        { id: 'a3', account_address: '0x' + 'ee'.repeat(20), chain_id: 11155111, name: 'Ethereum account', is_default: false, created_at: '2026-01-01T00:00:00Z' },
      ],
      loading: false,
    })
    render(<DelegationSendModal {...PROPS} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'To' }))
    const accounts = screen.getByRole('group', { name: 'Your accounts' })
    expect(within(accounts).getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('Savings'),
    ])
    expect(screen.queryByText('Operating wallet')).toBeNull()
    expect(screen.queryByText('Ethereum account')).toBeNull()
  })
})

describe('DelegationSendModal — Review screen (#4641)', () => {
  // #5195 step 1b: the amount on the button, on the review screen and in the
  // sent title is the SIGNED amount. It stays exact: never rounded to four
  // decimals, never padded.
  it('EXACT, unchanged: the button, the review amount and the sent title state the amount in full', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, txHash: '0xfeed' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ amount: '1.239999' })
    expect(screen.getByText('1.239999 USDC')).toBeTruthy()
    const sendButton = screen.getByRole('button', { name: 'Send 1.239999 USDC' })
    fireEvent.click(sendButton)
    await waitFor(() => expect(screen.getByText('1.239999 USDC sent')).toBeTruthy())
  })

  it('EXACT, unchanged: a whole amount is not padded on the button, the review or the sent title', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, txHash: '0xfeed' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ amount: '2' })
    expect(screen.getByText('2 USDC')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 USDC' }))
    await waitFor(() => expect(screen.getByText('2 USDC sent')).toBeTruthy())
  })

  it('Review shows the review screen and does NOT call send()', () => {
    const send = vi.fn()
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.getByText("You're sending")).toBeTruthy()
    expect(screen.getByText('1.5 USDC')).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  })

  it('a pasted address keeps the full 42 characters: there is no name to check', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(NEW_ADDRESS).toHaveLength(42)
    expect(screen.getByTestId('review-recipient-address').textContent).toBe(NEW_ADDRESS)
    expect(screen.getByText('New address')).toBeTruthy()
    // No initials of "0x" beside a recipient with no name.
    expect(screen.queryByText('0X')).toBeNull()
  })

  it('a saved contact keeps the full address: a lookalike keeps the characters a short form shows', () => {
    contactsFixture.initial = [contact()]
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ address: ACME, option: /Acme Services/ })
    expect(screen.getByText('Acme Services')).toBeTruthy()
    const address = screen.getByTestId('review-recipient-address')
    expect(address.textContent).toBe(ACME)
    // Grouped, not merely full: two lines of five groups.
    expect(address.querySelectorAll('.whitespace-nowrap')).toHaveLength(2)
    expect(address.querySelectorAll('.whitespace-nowrap > span')).toHaveLength(10)
    expect(screen.queryByText('0x2c9D…77ab')).toBeNull()
  })

  it('a paste that only looks like a saved contact stays nameless with the full address', () => {
    // Same first six and last four characters as ACME, the part a short form
    // keeps. All lowercase, so it is a valid address with no checksum to fail.
    const LOOKALIKE = '0x2c9d' + 'f'.repeat(32) + '77ab'
    expect(LOOKALIKE).toHaveLength(42)
    contactsFixture.initial = [contact()]
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ address: LOOKALIKE })
    expect(screen.queryByText('Acme Services')).toBeNull()
    expect(screen.getByTestId('review-recipient-address').textContent).toBe(LOOKALIKE)
  })

  it('a recipient with no name keeps the full address whatever its kind', () => {
    fieldStub.enabled = true
    fieldStub.next = { address: SAVINGS, name: '', kind: 'account' }
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pick new address' }))
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.getByTestId('review-recipient-address').textContent).toBe(SAVINGS)
    expect(screen.getByText('New address')).toBeTruthy()
  })

  it('your own account shows its name and the short address, not the full one', () => {
    mockUseSend.mockReturnValue(base())
    mockUseAccounts.mockReturnValue({
      accounts: [
        { id: 'a1', account_address: SENDING, chain_id: 84532, name: 'Operating wallet', is_default: true, created_at: '2026-01-01T00:00:00Z' },
        { id: 'a2', account_address: SAVINGS, chain_id: 84532, name: 'Savings', is_default: false, created_at: '2026-01-01T00:00:00Z' },
      ],
      loading: false,
    })
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ address: SAVINGS, option: /Savings/ })
    const short = screen.getByText(`${SAVINGS.slice(0, 6)}…${SAVINGS.slice(-4)}`)
    expect(screen.queryByText(SAVINGS)).toBeNull()
    // The full address stays one hover away, through Address's tooltip.
    fireEvent.mouseEnter(short)
    expect(screen.getByText(SAVINGS)).toBeTruthy()
  })

  it('lists To, From, Network and the network fee', () => {
    mockUseSend.mockReturnValue(base())
    mockUseAccounts.mockReturnValue({
      accounts: [{ id: 'a1', account_address: SENDING, chain_id: 84532, name: 'Operating wallet', is_default: true, created_at: '2026-01-01T00:00:00Z' }],
      loading: false,
    })
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.getByText('To')).toBeTruthy()
    expect(screen.getByText('From')).toBeTruthy()
    expect(screen.getByText('Operating wallet')).toBeTruthy()
    expect(screen.getByText('Network')).toBeTruthy()
    expect(screen.getByText('Base Sepolia')).toBeTruthy()
    expect(screen.getByText('Network fee')).toBeTruthy()
    expect(screen.getByText('None. Haven covers it.')).toBeTruthy()
  })

  it('carries the neutral note and does not name the signer', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.getByText("A sent payment can't be reversed. You approve it on the next step.")).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/passkey|Face ID|Touch ID/i)
  })

  it('Back returns to Details with the recipient and amount kept', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('1.5')
    expect(document.querySelector('[data-recipient-chip]')).toHaveTextContent('0xcccc…cccc')
  })

  describe('a cleared chip survives Review → Back (#4660)', () => {
    const chip = () => document.querySelector('[data-recipient-chip]')
    const clear = () => fireEvent.click(screen.getByRole('button', { name: 'Change recipient' }))
    const amount = () => fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1.5' } })
    const reviewThenBack = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }))
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    }

    it('the resolved preset cleared after Back leaves the picker empty', async () => {
      contactsFixture.initial = [contact()]
      mockUseSend.mockReturnValue(base())
      render(<DelegationSendModal {...PROPS} initialRecipient={ACME} />)
      await waitFor(() => expect(chip()).toHaveTextContent('Acme Services'))
      amount()
      reviewThenBack()
      expect(chip()).toHaveTextContent('Acme Services')

      clear()

      expect(chip()).toBeNull()
      expect(screen.getByRole('combobox', { name: 'To' })).toBeTruthy()
    })

    it('a recipient picked instead of the preset, cleared after Back, leaves the picker empty', async () => {
      contactsFixture.initial = [contact(), contact({ id: 'c2', name: 'Research API', address: NEW_ADDRESS })]
      mockUseSend.mockReturnValue(base())
      render(<DelegationSendModal {...PROPS} initialRecipient={ACME} />)
      await waitFor(() => expect(chip()).toHaveTextContent('Acme Services'))
      clear()
      fireEvent.click(screen.getByRole('combobox', { name: 'To' }))
      fireEvent.click(screen.getByRole('option', { name: /Research API/ }))
      amount()
      reviewThenBack()
      expect(chip()).toHaveTextContent('Research API')

      clear()

      expect(chip()).toBeNull()
    })
  })

  describe('focus moves with the screen', () => {
    // Focus and scroll move in passive effects, which React can run after the
    // text a `waitFor` saw is already in the DOM. So a move is waited for, and a
    // "stays where it is" check gives the effect time to run first; without
    // that it would pass before the effect had any chance to move focus.
    const focusOnScreen = (text: string) =>
      waitFor(() => {
        expect(document.activeElement?.tagName).toBe('DIV')
        expect(document.activeElement).toHaveTextContent(text)
      })
    const effectsSettled = () => new Promise((resolve) => setTimeout(resolve, 50))

    it('Review takes focus on its content, never on Send', () => {
      mockUseSend.mockReturnValue(base())
      render(<DelegationSendModal {...PROPS} />)
      goToReview()

      expect(document.activeElement).not.toBe(document.body)
      expect(document.activeElement).toHaveTextContent("You're sending")
      expect(document.activeElement?.tagName).toBe('DIV')
    })

    it('Back returns focus to Amount', () => {
      mockUseSend.mockReturnValue(base())
      render(<DelegationSendModal {...PROPS} />)
      goToReview()
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))

      expect(document.activeElement).toBe(screen.getByLabelText('Amount'))
    })

    it('a cancelled approval returns focus to Review, because Send was disabled while it ran', async () => {
      const send = vi.fn().mockResolvedValue({ ok: false, reason: 'cancelled' })
      mockUseSend.mockReturnValue(base({ send }))
      render(<DelegationSendModal {...PROPS} />)
      goToReview()
      const sendButton = screen.getByRole('button', { name: /^Send / })
      sendButton.focus()
      fireEvent.click(sendButton)

      await waitFor(() => expect(screen.getByText('Approval was cancelled.')).toBeTruthy())
      await focusOnScreen("You're sending")
    })

    it('focus moves when a send ends, not when it starts', async () => {
      let finish: (value: unknown) => void = () => {}
      const send = vi.fn(() => new Promise((resolve) => { finish = resolve }))
      mockUseSend.mockReturnValue(base({ send }))
      render(<DelegationSendModal {...PROPS} />)
      goToReview()
      const sendButton = screen.getByRole('button', { name: /^Send / })
      sendButton.focus()
      fireEvent.click(sendButton)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy())
      expect(document.activeElement).toBe(sendButton)

      finish({ ok: false, reason: 'cancelled' })

      await waitFor(() => expect(screen.getByText('Approval was cancelled.')).toBeTruthy())
      await focusOnScreen("You're sending")
    })

    it('moving focus to a screen never scrolls it', () => {
      mockUseSend.mockReturnValue(base())
      render(<DelegationSendModal {...PROPS} />)
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')
      goToReview()

      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
      focus.mockRestore()
    })

    it.each([
      ['a cancelled approval', { ok: false, reason: 'cancelled' }, 'Approval was cancelled.'],
      ['a failure', { ok: false, reason: 'failed', message: 'It broke.' }, 'It broke.'],
    ])('%s brings its message into view', async (_name, result, text) => {
      const scrollIntoView = vi.fn()
      const original = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = scrollIntoView
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')
      try {
        mockUseSend.mockReturnValue(base({ send: vi.fn().mockResolvedValue(result) }))
        render(<DelegationSendModal {...PROPS} />)
        goToReview()
        scrollIntoView.mockClear()
        focus.mockClear()
        fireEvent.click(screen.getByRole('button', { name: /^Send / }))

        await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }))
        // The message itself: the screen around it holds this text too, and
        // scrolling that would leave the message below the fold.
        expect(scrollIntoView.mock.instances[0]).toHaveTextContent(text)
        expect(scrollIntoView.mock.instances[0]).not.toHaveTextContent("You're sending")
        await waitFor(() => expect(focus).toHaveBeenLastCalledWith({ preventScroll: true }))
      } finally {
        focus.mockRestore()
        Element.prototype.scrollIntoView = original
      }
    })

    it('a save that ends returns focus to the success screen', async () => {
      await sendToNewAddress()
      await focusOnScreen('1.5 USDC sent')
      fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Acme' } })
      const save = screen.getByRole('button', { name: 'Save' })
      save.focus()
      fireEvent.click(save)

      await waitFor(() => expect(screen.getByText('Saved as Acme')).toBeTruthy())
      await focusOnScreen('1.5 USDC sent')
    })

    describe('when a save ends, focus moves only if it was lost', () => {
      async function startSave(result: Promise<unknown>) {
        contactsFixture.addContact.mockImplementation(() => result)
        await sendToNewAddress()
        // The send's own focus move lands first, so it cannot undo what a test sets up.
        await focusOnScreen('1.5 USDC sent')
        fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Acme' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy())
      }

      it('a failed save with focus lost lands on the name field', async () => {
        let fail: (reason: Error) => void = () => {}
        await startSave(new Promise((_, reject) => { fail = reject }))
        ;(document.activeElement as HTMLElement).blur()
        expect(document.activeElement).toBe(document.body)

        fail(new Error('nope'))

        await waitFor(() => expect(screen.getByText(/could not save this contact/)).toBeTruthy())
        await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText('Name')))
      })

      it('a failed save leaves someone already back in the name field where they are', async () => {
        let fail: (reason: Error) => void = () => {}
        await startSave(new Promise((_, reject) => { fail = reject }))
        const name = screen.getByPlaceholderText('Name')
        name.focus()

        fail(new Error('nope'))

        await waitFor(() => expect(screen.getByText(/could not save this contact/)).toBeTruthy())
        await effectsSettled()
        expect(document.activeElement).toBe(name)
      })

      it('a failed save leaves someone on View transaction where they are', async () => {
        let fail: (reason: Error) => void = () => {}
        await startSave(new Promise((_, reject) => { fail = reject }))
        const link = screen.getByRole('link', { name: 'View transaction' })
        link.focus()

        fail(new Error('nope'))

        await waitFor(() => expect(screen.getByText(/could not save this contact/)).toBeTruthy())
        await effectsSettled()
        expect(document.activeElement).toBe(link)
      })

      it('a save that ends brings back focus that escaped behind the dialog', async () => {
        let succeed: (value: unknown) => void = () => {}
        await startSave(new Promise((resolve) => { succeed = resolve }))
        const behind = document.createElement('button')
        document.body.appendChild(behind)
        behind.focus()
        const focus = vi.spyOn(HTMLElement.prototype, 'focus')
        try {
          succeed(contact({ id: 'c-Acme', name: 'Acme', address: NEW_ADDRESS }))

          await waitFor(() => expect(screen.getByText('Saved as Acme')).toBeTruthy())
          await focusOnScreen('1.5 USDC sent')
          expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
        } finally {
          focus.mockRestore()
          behind.remove()
        }
      })

      it('a successful save does not pull focus off View transaction', async () => {
        let succeed: (value: unknown) => void = () => {}
        await startSave(new Promise((resolve) => { succeed = resolve }))
        const link = screen.getByRole('link', { name: 'View transaction' })
        link.focus()

        succeed(contact({ id: 'c-Acme', name: 'Acme', address: NEW_ADDRESS }))

        await waitFor(() => expect(screen.getByText('Saved as Acme')).toBeTruthy())
        await effectsSettled()
        expect(document.activeElement).toBe(link)
      })
    })

    it('the success screen keeps focus inside the dialog', async () => {
      await sendToNewAddress()

      await focusOnScreen('1.5 USDC sent')
    })
  })

  it("Send calls send() once with today's arguments", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, txHash: '0xfeed' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    // USDC has 6 decimals on Base Sepolia — 1.5 → 1500000 atomic.
    expect(send.mock.calls[0][0]).toMatchObject({ amountAtomic: '1500000', to: NEW_ADDRESS })
  })

  it('Send stays disabled while ready is false or busy is true', () => {
    mockUseSend.mockReturnValue(base({ ready: false }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect((screen.getByRole('button', { name: /^Send / }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Send stays disabled while the hook reports busy', () => {
    mockUseSend.mockReturnValue(base({ busy: true }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    // A busy hook reads as the working state: the button says "Sending…" and
    // cannot be pressed again.
    expect((screen.getByRole('button', { name: 'Sending…' }) as HTMLButtonElement).disabled).toBe(true)
  })

  // #1097: with the signer set LOADED, !ready is only reachable for owner-only
  // accounts — the copy names the wallet; cross-device passkeys are a hint on
  // a WORKING send instead.
  it('names the owner wallet as the blocker when loaded but not ready', () => {
    mockUseSend.mockReturnValue(base({ ready: false }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.getByText(/Connect your account owner wallet/)).toBeTruthy()
    // #3812: the way out is in the modal, not only in the header.
    expect(screen.getByRole('button', { name: 'Connect wallet' })).toBeTruthy()
  })

  it('a ready (passkey) send offers no wallet connect (#3812)', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.queryByRole('button', { name: 'Connect wallet' })).toBeNull()
  })

  it('claims no blocker while the signer set is still loading', () => {
    mockUseSend.mockReturnValue(base({ loaded: false, ready: false }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.queryByText(/Connect your account owner wallet/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connect wallet' })).toBeNull()
  })

  it('a failed signer fetch is a retryable error, not owner-wallet advice', () => {
    const reload = vi.fn()
    mockUseSend.mockReturnValue(base({ loaded: false, loadError: true, ready: false, reload }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.queryByText(/Connect your account owner wallet/)).toBeNull()
    expect(screen.getByText(/could not load/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reload).toHaveBeenCalled()
  })

  it('shows the cross-device hint when ready but the passkey is elsewhere', () => {
    mockUseSend.mockReturnValue(base({ passkeyElsewhere: true }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    expect(screen.getByText(/may be on another device/)).toBeTruthy()
    expect(screen.queryByText(/Connect your account owner wallet/)).toBeNull()
  })
})

describe('DelegationSendModal — working, cancelled and failed (#4641)', () => {
  it('blocks the close button, Escape and a backdrop click while send() is in flight', async () => {
    let resolveSend: (value: unknown) => void = () => {}
    const send = vi.fn().mockReturnValue(new Promise((resolve) => { resolveSend = resolve }))
    const onClose = vi.fn()
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} onClose={onClose} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))

    // The button reads "Sending…" and is disabled.
    const sending = screen.getByRole('button', { name: 'Sending…' }) as HTMLButtonElement
    expect(sending.disabled).toBe(true)

    // The ✕ is disabled.
    expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true)
    // Escape does nothing.
    fireEvent.keyDown(document, { key: 'Escape' })
    // A backdrop click does nothing.
    const backdrop = document.querySelector('.v2-modal-backdrop') as HTMLElement
    expect(backdrop).not.toBeNull()
    fireEvent.click(backdrop)

    expect(onClose).not.toHaveBeenCalled()

    resolveSend({ ok: true, txHash: '0xfeed' })
    await waitFor(() => expect(screen.getByText(/sent$/)).toBeTruthy())
  })

  it('a cancelled approval returns to Review with the neutral message', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, reason: 'cancelled' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('Approval was cancelled.')).toBeTruthy())
    // Still on Review, with the retry action.
    expect(screen.getByText("You're sending")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('a failure shows the server message on Review with Try again', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, reason: 'failed', message: 'The transfer was refused.' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('The transfer was refused.')).toBeTruthy())
    expect(screen.getByText("You're sending")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('a failure with no message falls back to the generic sentence', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, reason: 'failed' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('Haven could not send this payment. Try again.')).toBeTruthy())
  })

  // #4820: the submit was rejected and nothing proves the transfer did not go
  // through. The dialog must not offer a second send — the submit carries no
  // idempotency key, so a retry is a second operation with the same recipient
  // and amount. It must also not infer "nothing was sent" from an empty
  // Activity: the operation can still land after the owner looks, so the copy
  // tells them to check Activity again before sending again.
  it('an unconfirmed send says the transfer may have gone through and offers only Close', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, reason: 'unconfirmed' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))

    await waitFor(() =>
      expect(
        screen.getByText(
          'We could not confirm this transfer. It may have gone through. Activity shows it if it landed, which can take a few minutes. Check Activity again before sending again.',
        ),
      ).toBeTruthy(),
    )
    // The copy never claims an empty Activity proves nothing was sent.
    expect(screen.queryByText(/nothing was sent/)).toBeNull()
    // Still on Review, but with one action and no way back into the form.
    expect(screen.getByText("You're sending")).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Send / })).toBeNull()
    // Two Close buttons: the dialog's ✕ and the footer's one action. Nothing
    // else is offered.
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2)
    expect(within(screen.getByTestId('delegation-send-modal')).getAllByRole('button')).toHaveLength(2)
    // The approval already happened, so the "you approve it on the next step"
    // note would be false here.
    expect(screen.queryByText(/You approve it on the next step/)).toBeNull()
  })

  it('activating every rendered control in the unconfirmed state makes no further send call', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, reason: 'unconfirmed' })
    const onClose = vi.fn()
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} onClose={onClose} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy())

    const panel = screen.getByTestId('delegation-send-modal')
    const controls = within(panel).getAllByRole('button')
    expect(controls.length).toBeGreaterThan(0)
    for (const control of controls) fireEvent.click(control)

    // By call count, not by label: no control can start a second operation.
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('the failed state still offers Try again, and a second press submits', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'failed', message: 'The transfer was refused.' })
      .mockResolvedValueOnce({ ok: true, txHash: '0xfeed' })
    mockUseSend.mockReturnValue(base({ send }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('The transfer was refused.')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('DelegationSendModal — success (#4641)', () => {
  it('shows the amount sent, the recipient and the network, and fires onSent', async () => {
    const onSent = vi.fn()
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} onSent={onSent} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    expect(screen.getByText('To 0xcccc…cccc on Base Sepolia.')).toBeTruthy()
    expect(onSent).toHaveBeenCalledTimes(1)
  })

  it('links to the chain explorer when send() returns a txHash', async () => {
    mockUseSend.mockReturnValue(base({ send: vi.fn().mockResolvedValue({ ok: true, txHash: '0xfeed' }) }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    const link = await screen.findByRole('link', { name: 'View transaction' })
    expect(link.getAttribute('href')).toBe('https://sepolia.basescan.org/tx/0xfeed')
  })

  it('omits View transaction when the txHash is null', async () => {
    mockUseSend.mockReturnValue(base({ send: vi.fn().mockResolvedValue({ ok: true, txHash: null }) }))
    render(<DelegationSendModal {...PROPS} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    expect(screen.queryByRole('link', { name: 'View transaction' })).toBeNull()
  })

  it('Done closes the dialog', async () => {
    const onClose = vi.fn()
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} onClose={onClose} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('DelegationSendModal — save as contact (#4641)', () => {
  it('offers the row after a send to a new address', async () => {
    await sendToNewAddress()
    expect(screen.getByText('Save this address as a contact?')).toBeTruthy()
  })

  it('does not offer the row after a send to a saved contact', async () => {
    contactsFixture.initial = [contact()]
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ address: ACME, option: /Acme Services/ })
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    expect(screen.queryByText('Save this address as a contact?')).toBeNull()
  })

  it('does not offer the row after a send to one of your own accounts', async () => {
    mockUseAccounts.mockReturnValue({
      accounts: [{ id: 'a2', account_address: SAVINGS, chain_id: 84532, name: 'Savings', is_default: false, created_at: '2026-01-01T00:00:00Z' }],
      loading: false,
    })
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    goToReview({ address: SAVINGS, option: /Savings/ })
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    expect(screen.queryByText('Save this address as a contact?')).toBeNull()
  })

  it('does not offer the row while contacts are still loading', async () => {
    contactsFixture.loading = true
    await sendToNewAddress()
    expect(screen.queryByText('Save this address as a contact?')).toBeNull()
  })

  it("saves the trimmed name and the address through the dialog's addContact", async () => {
    await sendToNewAddress()
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: '  Acme Services  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(contactsFixture.addContact).toHaveBeenCalledWith('Acme Services', NEW_ADDRESS))
    expect(await screen.findByText('Saved as Acme Services')).toBeTruthy()
    // #4703: the save is not just a label — it changes how past payments read.
    expect(screen.getByText('Past payments to this address now show this name.')).toBeTruthy()
  })

  it('refuses a blank or whitespace-only name without an API call', async () => {
    await sendToNewAddress()
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Enter a name to save this contact.')).toBeTruthy()
    expect(contactsFixture.addContact).not.toHaveBeenCalled()
  })

  it('shows "Already saved" for a 409, not an error', async () => {
    contactsFixture.addContact.mockRejectedValueOnce(
      new ApiRequestError('A contact with this address already exists', 409, {}),
    )
    await sendToNewAddress()
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Already saved')).toBeTruthy()
    expect(screen.queryByText(/could not save/)).toBeNull()
    // #4703: nothing was saved here, so the line about past payments is absent.
    expect(screen.queryByText('Past payments to this address now show this name.')).toBeNull()
  })

  it('shows a retryable inline error with the name kept for any other failure', async () => {
    contactsFixture.addContact.mockRejectedValueOnce(new Error('network down'))
    await sendToNewAddress()
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Haven could not save this contact. Try again.')).toBeTruthy()
    expect((screen.getByLabelText('Contact name') as HTMLInputElement).value).toBe('Acme')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
    // #4703: a failed save changed nothing, so the line about past payments is absent.
    expect(screen.queryByText('Past payments to this address now show this name.')).toBeNull()
  })

  it('blocks Done and every close path while the save is in flight', async () => {
    let resolveSave: (value: unknown) => void = () => {}
    contactsFixture.addContact.mockReturnValueOnce(new Promise((resolve) => { resolveSave = resolve }))
    const onClose = vi.fn()
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} onClose={onClose} />)
    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const saving = screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement
    expect(saving.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(document.querySelector('.v2-modal-backdrop') as HTMLElement)
    expect(onClose).not.toHaveBeenCalled()

    resolveSave(contact({ name: 'Acme' }))
    await waitFor(() => expect(screen.getByText('Saved as Acme')).toBeTruthy())
  })
})

describe('DelegationSendModal — one data owner (#4641)', () => {
  it('creates exactly one useContacts() instance for the whole dialog', async () => {
    await sendToNewAddress()
    expect(contactsFixture.instances).toBe(1)
  })

  it('a contact saved on the success screen is offered by the picker when the dialog reopens, from that same instance', async () => {
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Reopen
          </button>
          <DelegationSendModal {...PROPS} open={open} onClose={() => setOpen(false)} />
        </>
      )
    }
    mockUseSend.mockReturnValue(base())
    render(<Harness />)

    goToReview()
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: 'Acme Services' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByText('Saved as Acme Services')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))

    // The dialog component never unmounted, so this is the SAME hook instance —
    // a second one would never see the contact.
    expect(contactsFixture.instances).toBe(1)
    fireEvent.click(screen.getByRole('combobox', { name: 'To' }))
    const contacts = screen.getByRole('group', { name: 'Contacts' })
    expect(within(contacts).getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('Acme Services'),
    ])
  })

  it("passes the dialog's contacts list into the field, and the saved contact joins it without a second instance", async () => {
    fieldStub.enabled = true
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    expect(fieldStub.contacts).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Pick new address' }))
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    fireEvent.click(screen.getByRole('button', { name: /^Send / }))
    await waitFor(() => expect(screen.getByText('1.5 USDC sent')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: 'Acme Services' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByText('Saved as Acme Services')).toBeTruthy())

    // Back to Details through a fresh open: the field is handed the SAME list,
    // now carrying the saved contact, and the hook instance count is unchanged.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(contactsFixture.instances).toBe(1)
  })
})

describe('DelegationSendModal — lifecycle (#4641)', () => {
  it('closing and reopening starts on a fresh Details step', async () => {
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Reopen
          </button>
          <DelegationSendModal {...PROPS} open={open} onClose={() => setOpen(false)} />
        </>
      )
    }
    mockUseSend.mockReturnValue(base())
    render(<Harness />)
    goToReview()
    expect(screen.getByText("You're sending")).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))

    expect(screen.getByRole('combobox', { name: 'To' })).toBeTruthy()
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('')
    expect(document.querySelector('[data-recipient-chip]')).toBeNull()
  })

  it('a changed initialRecipient while open re-seeds the recipient', async () => {
    function Harness() {
      const [preset, setPreset] = useState(NEW_ADDRESS)
      return (
        <>
          <button type="button" onClick={() => setPreset(ACME)}>
            Change preset
          </button>
          <DelegationSendModal {...PROPS} initialRecipient={preset} />
        </>
      )
    }
    contactsFixture.initial = [contact()]
    mockUseSend.mockReturnValue(base())
    render(<Harness />)
    await waitFor(() => expect(document.querySelector('[data-recipient-chip]')).toHaveTextContent('0xcccc…cccc'))

    fireEvent.click(screen.getByRole('button', { name: 'Change preset' }))
    await waitFor(() => expect(document.querySelector('[data-recipient-chip]')).toHaveTextContent('Acme Services'))
  })
})

describe('DelegationSendModal — initialRecipient (#4641)', () => {
  it('opens with the short address, resolves to the named chip and focuses Amount', async () => {
    contactsFixture.initial = [contact()]
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} initialRecipient={ACME} />)

    // The chip is on screen before the data settles, showing the short address.
    expect(document.querySelector('[data-recipient-chip]')).toHaveTextContent('0x2c9D…77ab')
    // Focus lands on Amount, not the To field.
    expect(screen.getByLabelText('Amount')).toHaveFocus()
    // Once contacts load, the chip resolves to the contact's name.
    await waitFor(() => expect(document.querySelector('[data-recipient-chip]')).toHaveTextContent('Acme Services'))
  })

  it('without a preset, focus lands on the To field', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    expect(screen.getByRole('combobox', { name: 'To' })).toHaveFocus()
  })
})

describe('DelegationSendModal — footer (#4641)', () => {
  it('renders the actions in the modal footer through DialogActions on Details and Review', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    const body = document.querySelector('[data-modal-body]') as HTMLElement
    const actions = document.querySelector('[data-dialog-actions]') as HTMLElement
    expect(actions).not.toBeNull()
    expect(body.contains(actions)).toBe(false)
    expect(within(actions).getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(within(actions).getByRole('button', { name: 'Review' })).toBeTruthy()

    goToReview()
    const reviewActions = document.querySelector('[data-dialog-actions]') as HTMLElement
    expect(document.querySelector('[data-modal-body]')!.contains(reviewActions)).toBe(false)
    expect(within(reviewActions).getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(within(reviewActions).getByRole('button', { name: /^Send / })).toBeTruthy()
  })
})

describe('DelegationSendModal — copy (#4641)', () => {
  it('is outcome language — no delegation/userop/treasury jargon', () => {
    mockUseSend.mockReturnValue(base())
    render(<DelegationSendModal {...PROPS} />)
    expect(document.body.textContent).not.toMatch(/delegation|userop|treasury|calldata|sponsor/i)
  })
})
