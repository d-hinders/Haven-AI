---
owner: "@d-hinders"
status: current
covers:
  - packages/frontend/src/components/AccountSignersCard.tsx
  - packages/frontend/src/hooks/useAccountSigners.ts
  - packages/frontend/src/lib/dashboard-attention.ts
  - packages/frontend/src/app/(authenticated)/dashboard/NeedsYou.tsx
  - packages/backend/src/routes/agent-delegations.ts
  - packages/backend/src/routes/hybrid-accounts.ts
  - packages/backend/src/rails/hybrid-signer-actions.ts
  - packages/frontend/src/app/(authenticated)/accounts/[accountId]/AccountDetailClient.tsx
  - packages/backend/src/routes/passkeys.ts
  - packages/frontend/src/components/NewAccountDialog.tsx
last-verified: "2026-11-30"
---

# Account recovery (delegation-rail accounts)

How a delegation-rail account is protected against a lost device — and the
honest limits of that protection. This is the product-facing companion to the
[delegation-rail security model](../security/delegation-rail-security-model.md)
and stays inside the [copy guidelines](copy-guidelines.md) and
[CASP guardrails](../regulatory/casp-risk-guardrails.md): **Haven can never
recover an account for you.** Recovery is something the account's own signers
do; Haven only prepares the on-chain operations.

## The model in one line

An account has one or more **ways to approve** it — a passkey and/or a
connected wallet. Any enrolled signer can add or remove other signers. So a
**backup** signer is the whole recovery story: if you lose the device holding
your primary passkey, the backup can remove the lost one and enroll a
replacement.

## Not the same thing: replacing an agent's key

This page is about the signers that control your **account**. It is routinely
confused with replacing an **agent's** signing key, and the two have opposite
answers, so it is worth thirty seconds:

|  | Account signer | Agent delegate key |
|---|---|---|
| What it can do | Approve anything the account can do | Only *request* payments, inside a budget you granted |
| Lost, with no backup | **Unrecoverable.** Nothing brings it back | **Recoverable.** You replace it |
| Who fixes it | Your other signer, if you have one | You, from the dashboard |

The asymmetry is not a policy choice, it is the structure. An agent's delegate
never held authority over the account, so you are still there to revoke it and
issue a new one — that is [replacing an agent's signing key](agent-key-rotation.md).
Your account's last signer *is* the authority, so there is nobody above it to
appeal to. **Replacing an agent's key does nothing for a lost account signer**,
and it is the wrong page to be reading if that is what happened.

## The one thing you must do: keep at least two

- **Two or more ways to approve → you can recover.** Lose one, use the other to
  add a replacement.
- **Exactly one way → there is no recovery.** Lose it and the account, and any
  funds in it, are unreachable — by you *and* by Haven. This is not a policy we
  can override; it is how self-custody works.

Removing either a **backup passkey** or a **wallet** down to one remaining way
to approve is allowed only after Haven clearly shows what it costs: the account
will have no recovery if that remaining device or wallet is lost. The account
itself still refuses on-chain to remove its *last* signer, so that floor holds
even outside Haven.

Because a fresh single-passkey account starts with exactly one way to approve,
**A backup is strongly recommended — and it is your choice.** Haven used to
require two ways to approve before a real-money account could be created or
give an agent a budget. It no longer does: you can create an account, fund it,
and run it with a single device. Nothing about the risk changed — with one
device there is **no recovery**, and losing it loses the account and everything
in it. What changed is that Haven tells you rather than stopping you.

**You'll be asked to add a backup once the account holds funds — not during
signup.** Signup is one screen and one passkey prompt (#1162). The prompt to add
a backup appears on the dashboard after money arrives on a mainnet account,
because before that there is nothing to protect and no reason for the question;
a test-network account never shows it. It is dismissible (a dismissal is for
good, per account), it stops appearing once you add a backup, and you can add
one at any time under **Who can approve**, in the **Security & details** tab on
your account page (#4097).

## Add a backup (do this early)

On your account page, open the **Security & details** tab and choose one,
under **Who can approve**:

- **Add a backup passkey** — creates a second passkey (usually approved with
  your device's screen lock). On the same device it's a second credential; on a
  *different* device (your phone as well as your laptop) it's true device
  redundancy. One prompt, no transaction
  you pay for.
- **Add a wallet** (shown while the account has no wallet) — enrols a browser
  wallet address as an owner. Useful if you already keep a hardware or browser
  wallet. Adding a wallet is reversible:
  **Remove** next to it takes the account back to passkey-only. You can't
  remove it while it's your *only* way to approve — that would leave nothing
  able to approve anything, and the account refuses it on-chain, so **Remove**
  is not shown at all while one signer remains. Removing it
  when it's your *last backup* is allowed: Haven first shows you what you are
  giving up, and you decide.

Each takes one approval from a passkey or wallet you already have.

## Several accounts: a backup protects one account

You can hold more than one Haven account: **New account** on the Accounts
screen creates another one, secured by a passkey one of your accounts
already has (#4024). Ways to approve belong to **one account each**:

- **A backup on one account does not protect another.** The new account gets
  only the passkey you used in the New account dialog. A backup passkey or
  wallet you added to another account is not copied, so the new account
  starts with exactly one way to approve, and with no recovery until you add
  a backup on **its own** page.
- **Losing a shared passkey affects every account it approves.** Accounts
  created from the same passkey share it. Recover each one from its own
  **Security & details** tab, with a backup enrolled on that account.
- **Turning on Sales creates one more account, with the same single passkey.**
  Settings → Business → Sales provisions a dedicated **Sales account** through
  the same create-additional path the New account dialog uses: its owner is the
  passkey you approved with, alone — no backup, no wallet (#4895). It appears on
  your Accounts screen like any other account (it cannot be made your default,
  and it cannot be unlinked while it holds the Sales marker), so it needs its
  own backup like any other, and losing that passkey affects it too.
- **Settings → Passkeys and wallets** (the Security tab, #4358) lists each
  passkey and wallet once, with every account it approves, so you can check
  which accounts a backup actually covers.

## Recover after a lost device

1. Open Haven on a device that still has a working signer (your backup passkey,
   or the wallet you enrolled).
2. Go to **Who can approve**, in the **Security & details** tab on your
   account page. (**Lost a device?** there summarises these steps.)
3. **Add a replacement** for the device you lost (a new passkey on the device
   you're on now), so you're back to two ways to approve.
4. **Remove** the lost signer from the list.

That's the whole flow — no support ticket, no seed phrase, no waiting period.
The account never trusts Haven to do any of it: each step is signed by a signer
you hold.

## What Haven cannot do (by design)

- **Recover a single-signer account.** If the only signer is gone, so is the
  account. Add a backup before that can happen.
- **Add, remove, or use a signer on your behalf.** Every signer change is signed
  by an existing signer of yours. Haven prepares the operation and relays gas;
  it holds no key that can approve anything.
- **Freeze, seize, or move your funds.** The delegation rail's whole point is
  that authority lives in your passkeys and wallets, not our servers.

If Haven disappeared entirely, an account with a **wallet** signer stays fully
recoverable through the public contracts — see the
[independent exit path](../exit/README.md). A passkey works only on the site it
was created on (Haven's), so an account whose only signers are passkeys could
no longer sign anything without Haven's site: one more reason to add a wallet.

## Legacy passkey Safes

Accounts created through the Safe onboarding path — closed since
[#1984](https://github.com/d-hinders/Haven-AI/issues/1984); no new account can
be created on it — differ from the delegation rail in two ways worth stating
plainly.

**The exposure is identical, and the wording is not softer for being older.**
That Safe is deployed with your passkey signer as its **sole owner**, threshold
1. Lose that passkey with nothing else on the account and the Safe — and
anything in it — is unreachable, by you and by Haven. There is no server-side
reset that changes this: Haven can clear the database row so you can onboard a
*new* account, but the old Safe stays exactly where it is, owned by a key
nobody holds. Restoring access is not something a support ticket can do.

**Haven no longer offers a way to add a backup owner.** Settings → Approvers
built the owner-change transaction for you to sign; that surface is removed
with the rest of the Safe rail
([#1988](https://github.com/d-hinders/Haven-AI/issues/1988)). Haven never
signed an owner change and now does not construct one either.

What you can still do, and it is the whole of it:

- **Move the funds out — but not from inside Haven any more, and the answer
  differs by owner type.** Haven neither composes nor relays a Safe transaction
  any more. The **screen** that composed one went first:
  [#1989](https://github.com/d-hinders/Haven-AI/issues/1989) deleted the Send
  modal for legacy Safe accounts along with the rest of the Safe rail. The
  route that relayed one you signed as an owner, `POST /safe/exec`, followed in
  [#2847](https://github.com/d-hinders/Haven-AI/issues/2847), and since
  [#2413](https://github.com/d-hinders/Haven-AI/issues/2413) a legacy Safe no
  longer appears on any account screen.
  - If your Safe is owned by a **wallet address**, this costs you nothing real
    — sign the transfer at [app.safe.global](https://app.safe.global) with that
    wallet, exactly as the next bullet describes for owner changes.
  - If your Safe is owned only by a **passkey**, there is currently **no
    self-serve way to move the funds out**. Haven's passkey Safe
    signer is a custom WebAuthn scheme that Safe's own interfaces do not
    understand, and Haven no longer offers a screen that builds the transfer.
    Since #2847 there is no API path for it either: the route that relayed
    an owner-signed Safe transaction is deleted. If this is your situation, contact Haven rather than assuming the
    funds are stuck — and note that the on-chain census taken for
    [#1440](https://github.com/d-hinders/Haven-AI/issues/1440) found no
    passkey-owned Safe on Base mainnet, which is why this was accepted as a
    narrowing rather than treated as a blocker.
- **Manage owners yourself.** A Safe owned by a wallet address is managed at
  [app.safe.global](https://app.safe.global) with that wallet, independently of
  Haven. This was always true; it is the point of a non-custodial account, and
  it is why removing Haven's builder takes away a convenience rather than your
  control.
- **A backup owner you already added is still an owner on-chain.** A wallet
  owner signs at [app.safe.global](https://app.safe.global), as above. A second
  passkey owner has the same limit as the first: Haven no longer relays a Safe
  transaction (#2847), and Safe's own interfaces do not understand Haven's
  passkey signer.

If your Safe's only owner is a passkey and you never added a backup, treat the
account as move-the-funds-out-and-close rather than as something to keep.

> Until [#1229](https://github.com/d-hinders/Haven-AI/issues/1229) a second
> passkey could not be added to a legacy Safe at all — enrolment refused a
> second credential on the same network, so the only backup available was a
> wallet. Since [#1988](https://github.com/d-hinders/Haven-AI/issues/1988)
> Haven offers no way to add any backup owner to a Safe, so for a Safe with no
> wallet owner, the steps above are what remains.
