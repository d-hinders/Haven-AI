/**
 * English message catalog — the source of truth for the app's copy.
 *
 * Leaves are plain strings, or functions when a value needs interpolation
 * (e.g. a count). The shape of this object is the `Messages` type every other
 * locale must satisfy (see ../index.ts), so a missing or mistyped key in
 * another locale is a compile error, not a silent fallback.
 */

/**
 * What a seller is, in one shared constant (#4985, widened by the owner on
 * 2026-11-19: the merchant kit is one way to sell, not the only one).
 *
 * A merchant's own MCP server or API can be the seller; Haven's merchant kit
 * is one option, never the assumption. #4985 introduces the seller on the
 * Sales page's first-run helper and Setup tab; #4983's Settings description
 * uses the same sentences, so the two surfaces cannot drift. #4985 appends the
 * merchant kit's own sentence ("The merchant kit is a small program you run in
 * front of an API.") where it introduces the merchant kit — that sentence is
 * kit-specific and belongs with the merchant kit, not in the definition every
 * seller reads.
 *
 * Exported rather than nested in `en` because it is not a message key: it is
 * one paragraph two surfaces compose into their own sentences.
 */
export const SELLER_DEFINITION =
  'To sell through Haven, you run a seller: your own MCP server or API, or Haven’s merchant kit. It asks each buyer to pay into your Sales account and tells Haven what each payment was for, using a Sales key.'

/**
 * The merchant kit's own sentence (#4985). Appended where the merchant kit is
 * introduced, never folded into `SELLER_DEFINITION`: a merchant running its own
 * MCP server or API is a seller too, and the definition every seller reads must
 * not describe the merchant kit.
 */
export const MERCHANT_KIT_SENTENCE = 'The merchant kit is a small program you run in front of an API.'

/**
 * The pilot condition (#4985), stated wherever the merchant kit is offered so
 * the product UI never reads as a licence. The merchant kit's README says a
 * merchant in Haven's pilot may run and modify the kit to evaluate Haven, must
 * not redistribute it, and gets a licence before general availability; and
 * that this release runs on Base Sepolia only (`packages/paywall-proxy/README.md`
 * § Licence, § Quickstart). The permission is the pilot merchant's, with
 * no written step (#5009, owner decision (b) on #5005).
 */
export const MERCHANT_KIT_PILOT_LINE =
  'During the pilot the merchant kit runs on Base Sepolia only. A merchant in the pilot may run and modify it to evaluate Haven, but not redistribute it.'

/** The merchant kit's setup guide — the README the definition links to (#4985). */
export const MERCHANT_KIT_README_URL =
  'https://github.com/d-hinders/Haven-AI/blob/dev/packages/paywall-proxy/README.md'

/** The architecture doc's "Selling without the kit" section (#4985). */
export const SELLING_WITHOUT_KIT_URL =
  'https://github.com/d-hinders/Haven-AI/blob/dev/docs/architecture/12-merchant-kit.md#selling-without-the-kit'

/**
 * The merchant kit's container image (#5007). The setup prompt's first step
 * runs it, so a developer never clones or builds (#5009). Pin the newest
 * `pilot-<short-sha>` tag when the package page lists one, otherwise the newest
 * `dev-<short-sha>` (#5058). A `pilot-` image is older than the README on `dev`,
 * so its README and example files come from the repository at the commit in
 * the tag's name: the README's "Which tag to pin" and "The files that match
 * your image" say how (#5152).
 */
export const MERCHANT_KIT_IMAGE = 'ghcr.io/d-hinders/haven-paywall-proxy'

/**
 * The repository tree a pilot merchant reads at their image's commit (#5152):
 * the prompt appends `<short-sha>/packages/paywall-proxy`, the same link the
 * README's "The files that match your image" gives.
 */
export const MERCHANT_KIT_REPO_TREE_URL = 'https://github.com/d-hinders/Haven-AI/tree/'

/**
 * The package page that lists the merchant kit image's tags (#5058). The setup
 * prompt's first step sends a developer here to pick the tag to pin, so the
 * page is named once, beside the image, and the README names the same page.
 */
export const MERCHANT_KIT_TAGS_URL =
  'https://github.com/d-hinders/Haven-AI/pkgs/container/haven-paywall-proxy'

/**
 * The "Set up with your coding agent" prompt (#4985), in the style of the agent
 * connect flow's prompt: one block a merchant pastes to their coding agent.
 *
 * It carries the README URL, the container image to run, the pilot line, `PAY_TO`
 * (the Sales account's address), `NETWORK` in the CAIP-2 form the merchant kit
 * needs and `HAVEN_SALES_URL` (Haven's API origin). It NEVER carries a Sales key
 * secret or a key prefix: the agent is told to ask the merchant for a key they
 * create on Sales → Setup → Sales keys, and to paste it into
 * `HAVEN_MERCHANT_KEY`.
 *
 * Step 4 asks where the merchant hosts the kit (#5059), before the environment
 * step, so the agent knows the host before it writes variables. It stays silent
 * on the buyer: buying belongs to a different Haven user, and the README's
 * buyer section is where that lives.
 *
 * `salesUrl` must be an origin with no path — the merchant kit refuses a URL
 * with a path (`packages/paywall-proxy/src/config.ts`). `lib/sales.ts`
 * `havenApiOrigin()` is the one reading of it.
 */
export function merchantKitSetupPrompt(params: { accountAddress: string; salesUrl: string }): string {
  return [
    'Set up Haven’s merchant kit so my Sales account can take payments.',
    '',
    `1. Run the merchant kit from its container image, ${MERCHANT_KIT_IMAGE}, pinned to the newest pilot-<short-sha> tag if the package page lists one, otherwise the newest dev-<short-sha> tag. The tags are listed at ${MERCHANT_KIT_TAGS_URL}, but that page does not order them by date: the setup guide’s “Which tag to pin” section has a command that prints the tag to pin, and its quickstart shows the run command. The setup guide on dev can describe features a pilot- image does not have yet, so take the README and example files from the repository at the commit in the tag’s name: ${MERCHANT_KIT_REPO_TREE_URL}<short-sha>/packages/paywall-proxy`,
    `2. Read the merchant kit’s setup guide (for a pilot- tag, read the copy at the tag’s commit from step 1 for the products file, settings and commands, and keep the tag rule from step 1): ${MERCHANT_KIT_README_URL}`,
    `3. ${MERCHANT_KIT_PILOT_LINE}`,
    '4. Ask me where I host the merchant kit. Any host with HTTPS and a persistent disk works; the setup guide has Railway as a worked example.',
    '5. Set these in the merchant kit’s environment:',
    `   PAY_TO=${params.accountAddress}`,
    '   NETWORK=eip155:84532',
    `   HAVEN_SALES_URL=${params.salesUrl}`,
    '6. Ask me for a Sales key. I create it on Sales → Setup → Sales keys and paste it into HAVEN_MERCHANT_KEY. Never invent one.',
  ].join('\n')
}

/**
 * The worked example for a seller that runs its own MCP server or HTTP API
 * (#5010) — the doc the second setup prompt links to.
 */
export const OWN_SERVER_WORKED_EXAMPLE_URL =
  'https://github.com/d-hinders/Haven-AI/blob/dev/docs/product/selling-with-your-own-server.md'

/**
 * The second setup prompt's visible label (#5010). It lives here, not in the
 * component, so the label is copy-linted with the rest of the catalog and
 * `git grep "Set up your own server"` never matches a surface file.
 */
export const OWN_SERVER_SETUP_PROMPT_LABEL = 'Set up your own server with your coding agent'

/**
 * The second setup prompt's copy control (#5010). Its own accessible name, so
 * the kit prompt's "Copy setup prompt" queries stay unambiguous.
 */
export const OWN_SERVER_SETUP_PROMPT_COPY = 'Copy own-server prompt'

/**
 * The "Set up your own server with your coding agent" prompt (#5010), beside
 * `merchantKitSetupPrompt` and built the same way: one block a merchant pastes
 * to their coding agent.
 *
 * It carries the worked example's URL, `payTo` (the Sales account's address),
 * `NETWORK` in the CAIP-2 form the x402 challenge needs and `HAVEN_SALES_URL`
 * (Haven's API origin). It NEVER carries a Sales key secret or a key prefix:
 * the agent is told to ask the merchant for a key they create on Sales → Setup
 * → Sales keys, and never to invent one.
 *
 * `salesUrl` must be an origin with no path — `lib/sales.ts` `havenApiOrigin()`
 * is the one reading of it, as for the kit prompt.
 */
export function ownServerSetupPrompt(params: { accountAddress: string; salesUrl: string }): string {
  return [
    'Set up my own server to sell through Haven, so my Sales account can take payments.',
    '',
    `1. Read the worked example: ${OWN_SERVER_WORKED_EXAMPLE_URL}`,
    '2. Ask each buyer to pay into my Sales account with an x402 challenge:',
    `   payTo=${params.accountAddress}`,
    '   NETWORK=eip155:84532',
    `   HAVEN_SALES_URL=${params.salesUrl}`,
    "   If you sell MCP tools, follow the worked example's MCP section: your server must answer initialize as a streamable HTTP MCP server, with sessions or without.",
    '3. After each payment settles, report the sale to Haven:',
    `   POST ${params.salesUrl}/merchant/sales`,
    '4. Ask me for a Sales key. I create it on Sales → Setup → Sales keys and paste it into the Authorization header. Never invent one.',
  ].join('\n')
}

export const en = {
  common: {
    comingSoon: 'Coming soon',
  },
  /**
   * `Sidebar`'s three headed groups (#3024, owner decision 2026-09-15; the
   * Overview group was the issue's stated shape once Analytics shipped, and
   * #2947 landed first). Settings and Profile are the unlabeled bottom section.
   */
  sidebar: {
    overviewGroup: 'Overview',
    moneyGroup: 'Money',
    agentsGroup: 'Agents',
  },
  /** The per-transaction accounting badge (#2870). */
  accountingBadge: {
    /** `provider` is the display name, e.g. "Fortnox". */
    inProvider: (provider: string) => `In ${provider}`,
    /**
     * The pushed label for a connector whose delivered record IS a document
     * (#3018, Accounted): "in" reads as a ledger booking the provider made,
     * and this connector only archives evidence Haven pushed — the sentence
     * says what actually happened (#2870's naming rule).
     */
    evidenceArchived: 'Evidence archived',
    /**
     * A pushed row on a deployment whose live connector is not configured
     * (#4567): nothing left Haven, so the row may not claim delivery. SR:1583
     * — "Preview/local tracking must say `Tracked`".
     */
    tracked: 'Tracked',
    sending: 'Sending…',
    notSent: 'Not sent',
    /** Accessible name for the badge link — the label, then where it goes. */
    openAccounting: (label: string) => `${label}. Open accounting.`,
  },
  /** The `/accounting` feed page (#2868 pointer to Settings; #2869 rework). */
  accountingPage: {
    title: 'Accounting',
    subtitle:
      'Your agent spend appears in your accounting tool as draft transactions — your accountant codes and confirms them.',
    /**
     * The header line in the two OFF states (#2869 design review): the
     * product subtitle above says something happens, and it sat directly
     * above "Nothing can be connected yet." Neutral — names the area, claims
     * nothing.
     */
    subtitleOff: 'Accounting tool connections for agent spend.',
    manageInSettings: 'Manage your accounting connection in Settings.',
    openSettings: 'Open Settings',
    /**
     * The connection summary line at the top of the feed (#2869): one line
     * that says where payments are going, or what needs the user's hand.
     * The attention sentences are the Settings card's own
     * (`settings.accounting.detail`), so the two surfaces never disagree.
     */
    summary: {
      feeding: (provider: string) => `Feeding ${provider}`,
      /** `when` is a relative time, e.g. "2 minutes ago". */
      lastPush: (when: string) => `last push ${when}`,
      nothingPushedYet: 'nothing pushed yet',
      notConnected: 'Not connected',
      notConnectedDetail: 'Connect your accounting tool in Settings to start feeding settled payments.',
      fixInSettings: 'Fix in Settings',
    },
    /** The retry-state counts next to the list (#2866), over every row. */
    counts: {
      pending: 'In flight',
      failed: 'Will retry',
      exhausted: 'Stopped retrying',
      exhaustedHelp: 'Retried 8 times without success. Sync now tries again.',
    },
    /**
     * The live-delivery banner (#496), provider-neutral since #3018 — the
     * sentence names no provider, so a deployment whose only live connector
     * is not Fortnox still reads true.
     */
    previewBanner: {
      title: 'Preview — not yet delivering',
      body:
        'The accounting feed is built and your settled payments are tracked here, but the live connection isn’t wired up yet — transactions are not being sent to your accounting tool. We’ll enable delivery in a follow-up; nothing you do here posts anywhere in the meantime.',
    },
    /**
     * The row's identity line (#3018): the delivered record, named per
     * provider. Fortnox rows carry an invoice number; a record-only provider
     * (Accounted, Igdrasil) carries a document id from the namespaced ref —
     * the provider name is passed in, so the line never says "Accounted" for
     * an Igdrasil row (#4520).
     */
    rowIdentity: {
      invoice: (number: string) => `Fortnox invoice ${number}`,
      document: (provider: string, id: string) => `${provider} document ${id}`,
    },
    /**
     * The verify result sentences (#1362), provider-conditional since #3018:
     * a provider whose descriptor says `verify: false` answers from Haven's
     * own record, so its sentences must never read as a provider read-back
     * (the Fortnox sentences keep naming the provider — there the answer IS
     * a live read-back).
     */
    verify: {
      checkIn: (provider: string) => `Check in ${provider}`,
      checkFailed: 'Could not check right now. Try again in a moment.',
      /** Fortnox — a live read-back, so the provider is named. */
      fortnox: {
        deleted: (number: string) => `Not found in Fortnox — invoice ${number} no longer exists there.`,
        cancelled: (number: string) => `Registered in Fortnox as invoice ${number}, but cancelled there.`,
        booked: (number: string, voucher: string) => `Booked in Fortnox — invoice ${number}${voucher ? `, voucher ${voucher}` : ''}. Your accountant has accounted for it.`,
        registered: (number: string) => `Registered in Fortnox as invoice ${number} — awaiting booking by your accountant.`,
      },
      /**
       * A record-only provider — answered from Haven's own record (the
       * descriptor says `verify: false`): the sentence says what Haven knows,
       * not what the provider answered. `provider` is the display name
       * (Accounted, Igdrasil); `document` is the short document id. One
       * sentence for every record-only connector, so a new one needs no copy
       * (#4520).
       */
      recordOnly: {
        registered: (provider: string, document: string) =>
          `Evidence archived in ${provider} — document ${document}. Your accountant books from it.`,
      },
      /** The two verdicts the record-only connector can still surface — generic. */
      foreign: 'Not found under this payment — the record belongs to another one.',
      missing: 'The record was not found under this reference.',
    },
    /**
     * `hosted && !enabled` — the hosted Haven with the feed switched off
     * (owner decision 2026-09-11: visible in production as Coming soon).
     * Explains what the feed will do and which platforms are listed;
     * offers no connect or sync action, because none exists yet.
     */
    comingSoon: {
      title: 'Accounting feed',
      body:
        'Settled agent payments will appear in your accounting tool as drafts with the payment evidence attached — your accountant codes and books them. Haven does not decide accounts or VAT.',
      platformsTitle: 'Platforms being lined up',
      platformsBody: 'Which of these go live has not been decided.',
      notYet: 'Nothing can be connected yet.',
    },
    /**
     * `!hosted` — a self-hosted box. The feed is part of the hosted service,
     * so it is NOT available here, and this copy must never read as
     * "coming soon": nothing is scheduled for a self-hosted deployment.
     */
    selfHosted: {
      title: 'Not available on self-hosted',
      body:
        'The accounting feed is part of the hosted Haven service and is not available on a self-hosted deployment. Nothing is fed from this installation.',
    },
    /** The Money → Accounting nav item's markers (#2869; group per #3024). */
    nav: {
      /** Screen-reader text for the attention dot. */
      attention: 'needs attention',
      /**
       * The marker on the nav entry while the feed is off. Short on purpose:
       * the 240px rail cannot hold "Accounting" and "Coming soon" side by
       * side at 13px (the first #2869 capture truncated the label to
       * "Accoun…"). The full phrase (`common.comingSoon`) is the pill's
       * accessible name, and its visible text in the phone More sheet, which
       * has the room (#4053).
       */
      comingSoon: 'Soon',
    },
  },
  settings: {
    title: 'Settings',
    // Does not promise business details: the Business tab's visibility rule
    // is #4359's, and until that lands the tab simply always shows.
    subtitle: 'Your profile, preferences and security.',

    /** The `?tab=` values and their labels (General is the default). */
    tab: {
      general: 'General',
      security: 'Security',
      business: 'Business',
      ariaLabel: 'Settings sections',
    },

    /**
     * General → Profile (#4358): the name editor, the read-only email and
     * Member since — the rows `/profile` carried, moved into Settings.
     */
    profile: {
      title: 'Profile',
      description: 'The personal details shown on your Haven account.',
      nameLabel: 'Name',
      edit: 'Edit',
      cancel: 'Cancel',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Name updated.',
      helperText: 'Use the name you want shown in Haven.',
      errorEmpty: 'Enter a name for your Haven account.',
      errorControlChar: 'Remove unsupported characters before saving.',
      errorTooLong: 'Use 80 characters or fewer.',
      errorGeneric: 'We could not save your name. Please try again.',
      email: 'Email',
      emailDetail: 'Used to sign in and for account recovery support',
      memberSince: 'Member since',
      notAvailable: 'Not available',
    },

    preferences: {
      title: 'Preferences',
      description: 'Choose how Haven displays values.',
    },
    currency: {
      label: 'Preferred currency',
      detail: 'Used for balances, spending limits, and portfolio totals.',
    },
    theme: {
      label: 'Theme',
      detail: 'System follows your device. The toggle in the sidebar changes the same setting.',
      light: 'Light',
      dark: 'Dark',
      system: 'System',
    },
    /**
     * The quick toggle (#2928, epic #2925 slice 2; two-state flip per
     * #2953) — since #4029 the sidebar footer's row, the app's only quick
     * theme control. The accessible name states the palette on screen and
     * the one a click brings — "Theme: dark. Switch to light" — so a user
     * can predict the flip from the name alone. The values arrive
     * lower-case because the sentence reads them as values, not as button
     * labels.
     */
    themeToggle: {
      /** Visible label of the sidebar footer's theme row. */
      label: 'Theme',
      ariaLabel: (current: string, next: string) => `Theme: ${current}. Switch to ${next}`,
    },
    /**
     * Settings → Security → "Passkeys and wallets" (#4358, renamed from
     * plain "Signers"). A signer is its own object, not part of an
     * account (owner decision 2026-10-09): one passkey can approve accounts
     * on several networks. No address by default; "passkey", never a
     * platform brand (#1679).
     */
    signers: {
      title: 'Passkeys and wallets',
      description:
        'The passkeys and wallets that can approve actions on your accounts. One passkey or wallet can approve several accounts.',
      walletLabel: 'Browser wallet',
      walletLabelConnected: (connector: string) => `Browser wallet · ${connector}`,
      /**
       * #4472: the neutral badge beside a passkey whose credential this
       * device holds. The "Approves" prefix is gone — each approved account
       * is its own pill link now, so the row needs no verb.
       */
      thisDevice: 'This device',
      noAccounts: 'Approves no account yet.',
      accountFallbackName: 'Account',
      showAddress: 'Show address',
      loading: 'Loading your passkeys and wallets…',
      loadError: 'Haven could not load your passkeys and wallets.',
      retry: 'Try again',
      empty: 'No passkeys or wallets yet. Your first passkey is added when you create an account.',
      connectionConnected: (connector: string) => `${connector} is connected on this device.`,
      connectionNone: 'Approve with a browser wallet? Connect it on this device.',
      connect: 'Connect wallet',
      disconnect: 'Disconnect',
    },
    /**
     * Security → "If something goes wrong" (#4358): the exit path and what
     * Haven cannot recover. The backup line is part of the recovery note —
     * the one place outside the "Passkeys and wallets" section name where
     * "signer" would otherwise be tempting (`copy-guidelines.md`).
     */
    recovery: {
      title: 'If something goes wrong',
      description: 'Know what Haven can and cannot recover.',
      limitationsLabel: "What Haven can't recover",
      limitationsDetail:
        'Haven can help you find account details, but it cannot bypass your wallets or passkeys or recover funds sent on the wrong network. Keep a backup passkey or wallet on each funded account.',
      exitPathLabel: 'Your exit path',
      exitPathDetail: 'Inspect and revoke your agent budgets directly on-chain — without Haven. Opens the independent exit page.',
    },

    /**
     * The Accounting connections card (#2868, epic #2858). Copy follows the
     * accounting guardrail: a payment APPEARS in the ledger with its payment
     * evidence attached and the accountant books it — Haven never books,
     * codes or asserts anything.
     */
    accounting: {
      title: 'Accounting',
      description:
        'Connect the accounting tool your company uses. Settled agent payments appear there with payment evidence attached; your accountant books them.',
      /** The card's line in the two OFF states — neutral, above "Nothing can be connected yet." / "Not available on self-hosted" (#2869). */
      descriptionOff: "Your company's accounting tool.",
      /**
       * Carried over from the feed page's connect card, which this section
       * replaced: the responsibility line the accounting guardrail requires.
       */
      disclaimer:
        'Haven provides data tooling, not accounting or tax advice. Payments are fed as drafts — you and your accountant remain responsible for coding, correctness, and filing.',
      loadError: 'Accounting connections could not load.',
      // #4359: the card's footer link — the feed page keeps the sync rows;
      // the link is only rendered when at least one connector shows.
      // #4601 (N4): the link names the Accounting section, whose text now says
      // "sent" (the row chips already did, #4567). The identifier keeps its
      // name — it is not user-facing.
      seeSyncedPayments: 'See sent payments on Accounting',
      /**
       * One line per coming-soon provider — listed, never endorsed. The chip
       * and the disabled action already say it is not connectable, so the
       * line does not repeat that. A provider without a line gets none.
       */
      comingSoonDescription: {
        accounted: 'Swedish online accounting.',
        light: 'Accounting for small companies.',
        igdrasil: 'Bookkeeping and invoicing.',
      } as Record<string, string>,
      /**
       * Human labels for the provider scope identifiers `missingScopes`
       * carries. Fortnox's are bare names; Igdrasil's are `resource:action`
       * pairs (#4518). An identifier without a label is shown raw rather than
       * hidden — the sentence must still name what a reconnect adds.
       */
      scopeLabels: {
        companyinformation: 'company information',
        connectfile: 'file attachments',
        inbox: 'inbox',
        supplierinvoice: 'supplier invoices',
        supplier: 'suppliers',
        archive: 'archive',
        bookkeeping: 'bookkeeping',
        'companies:read': 'company information',
        'vouchers:write': 'voucher uploads',
      } as Record<string, string>,
      notConfigured: 'Not available on this deployment yet.',
      status: {
        connected: 'Connected',
        needs_reauthorisation: 'Sign-in expired',
        scope_missing: 'Needs more access',
        revoked_at_provider: 'Access revoked',
        needs_attention: 'Needs attention',
        disconnected: 'Not connected',
      },
      detail: {
        connectedTo: (company: string) => `Connected to ${company}`,
        connectedNoCompany: 'Connected',
        lastPush: (date: string) => `Last fed ${date}`,
        nothingFedYet: 'Nothing fed yet',
        needsReauthorisation: (provider: string) =>
          `Your ${provider} sign-in has expired. Reconnect to keep feeding payments.`,
        scopeMissing: (provider: string, scopes: string) =>
          `${provider} needs more access than it granted (${scopes}). Reconnect to grant it.`,
        scopeMissingUnnamed: (provider: string) =>
          `${provider} needs more access than it granted. Reconnect to grant it.`,
        revoked: (provider: string) => `Access was revoked in ${provider}. Reconnect to resume feeding.`,
        /** `scope` is the exact token from `accounted-copy.ts` (spelled there, nowhere else). */
        needsAttention: (provider: string, scope: string) =>
          `${provider} is connected and feeding, but Haven could not register its delivery confirmations. Paste the key again — one minted with ${scope} — to re-register them.`,
        /** Never connected: guide the action. */
        notConnected: (provider: string) => `Connect to feed settled payments to ${provider}.`,
        /** Disconnected after a connection: say what happened to the history. */
        disconnected: (provider: string) =>
          `Nothing is fed to ${provider}. What was fed earlier stays in Haven.`,
      },
      actions: {
        connect: 'Connect',
        reconnect: 'Reconnect',
        disconnect: 'Disconnect',
        settings: 'Settings',
        hideSettings: 'Hide settings',
        working: 'Working…',
      },
      connectError: (provider: string) => `We could not start the ${provider} connection. Try again in a moment.`,
      /**
       * The API-key paste flow (#3017). Every sentence lives here through
       * `useT()`; the provider-specific tokens inside them (the scope
       * identifiers, the test-key prefix, the dashboard path) are
       * interpolated from `accounting/accounted-copy.ts`, so the exact
       * spelling is written exactly once — the modal test pins the rendered
       * sentences to the tokens. #3019 widens the scope list to three:
       * connect also creates the event subscriptions.
       */
      apiKey: {
        connect: 'Connect with API key',
        title: (provider: string) => `Connect ${provider} with an API key`,
        intro: (provider: string) =>
          `Paste an API key from your ${provider} dashboard. Haven uses it to feed settled payments; the key never leaves this field except to ${provider}.`,
        stepsTitle: 'In your Accounted dashboard:',
        /** Step 1 — where the keys page is. */
        stepOpen: (path: string) => `Open ${path} and choose Create key.`,
        /** Step 2 — the three scopes to tick, interpolated from the copy module. */
        stepScopes: (scopes: string) =>
          `Tick exactly ${scopes}. Haven reads the company, feeds documents, and receives confirmations; it needs nothing else today.`,
        /** Step 3 — which key kind to paste (test today, live for production). */
        stepPaste: (testPrefix: string, livePrefix: string) =>
          `Copy the key shown after creation. Keys begin with ${testPrefix} for the sandbox used today, or ${livePrefix} for a production company. A key is shown only once.`,
        /** The key is revoked in the provider dashboard, not in Haven (#3017). */
        revokeNote: 'To stop the feed, revoke the key in your Accounted dashboard, then disconnect here.',
        keyLabel: 'API key',
        keyPlaceholder: 'gnubok_sk_…',
        submit: 'Connect',
        submitting: 'Connecting…',
        cancel: 'Cancel',
        genericError: 'We could not connect. Try again in a moment.',
        /** `API_KEY_REQUIRED` — the empty submit. */
        API_KEY_REQUIRED: 'Paste the API key from your Accounted dashboard first.',
        /** `INVALID_API_KEY` — the provider refused the key, or it can see no company. */
        INVALID_API_KEY: 'That key was not accepted. Check it and try again.',
        /** `MULTI_COMPANY_KEY` — a valid key with the wrong shape for the feed. */
        MULTI_COMPANY_KEY:
          'This key can see more than one company. Create a key for one company and paste that one.',
        /**
         * `UNSUPPORTED_BASE_CURRENCY` — inert for Accounted today (the read
         * path exposes no currency), kept so the table covers every code the
         * route can answer.
         */
        UNSUPPORTED_BASE_CURRENCY:
          'The company behind this key books in a currency Haven does not feed. Use a company that books in SEK, EUR, USD, DKK, NOK or GBP.',
      },
      disconnect: {
        title: (provider: string) => `Disconnect ${provider}?`,
        body: (provider: string) =>
          `Haven stops feeding payments to ${provider}. What was already fed stays in ${provider}, and the feed history stays in Haven. You can reconnect at any time.`,
        confirm: 'Disconnect',
        cancel: 'Keep connected',
        error: 'We could not disconnect. Try again in a moment.',
      },
      settings: {
        title: 'Feed settings',
        suggestedAccountLabel: 'Suggested account',
        suggestedAccountHelp:
          'A hint carried on each fed document, such as 6540. It only suggests — it never books, and your accountant still chooses the account.',
        suggestedAccountPlaceholder: 'e.g. 6540',
        autoFeedLabel: 'Feed settled payments automatically',
        autoFeedHelp:
          'Off means manual only: payments are fed when you press Sync now on the Accounting page.',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved.',
        invalidSuggestedAccount: 'Enter a four-digit account between 1000 and 8999, or leave it empty.',
        invalidSetting: (key: string) => `${key} was not accepted. Check the value and try again.`,
        error: 'We could not save these settings. Try again in a moment.',
      },
      backfill: {
        title: 'Include earlier payments?',
        intro: (provider: string) =>
          `${provider} is connected. From now on, settled agent payments appear there with payment evidence attached; your accountant books them.`,
        fromNow: 'Feed from now',
        fromNowHelp: 'Only payments settled from now on are fed.',
        since: 'Include payments since',
        sinceHelp:
          'Earlier payments are fed too, up to 200 at a time — press Sync now on the Accounting page for the rest.',
        sinceLabel: 'Date (YYYY-MM-DD)',
        confirm: 'Continue',
        /** The footer's way out — the same no-op as "Feed from now". */
        notNow: 'Not now',
        working: 'Sending…',
        /**
         * #2915: `fed` is what the sync actually pushed, `total` what it
         * enumerated — the sentence never claims a payment that did not land.
         */
        done: (fed: number, total: number) => `${fed} of ${total} earlier payment${total === 1 ? '' : 's'} fed.`,
        /** Under `done` when some enumerated payments were not pushed. */
        partial: 'Some of the earlier payments were not fed. Press Sync now on the Accounting page to try them again.',
        close: 'Done',
        errors: {
          SINCE_INVALID: 'Enter a past date as YYYY-MM-DD, not before 2020-01-01.',
          SINCE_NOT_EARLIER: 'That date is not earlier than what is already being fed.',
          NOT_ACTIVE: 'This connection is not where payments are fed, so no history can be included.',
          generic: 'We could not include earlier payments. Try again in a moment.',
        },
      },
      /** What the OAuth callback redirect says on return (`?provider=…&connect=…`). */
      outcome: {
        connected: (provider: string) => `${provider} is connected.`,
        denied: (provider: string) => `You declined the ${provider} consent. Nothing was connected.`,
        unsupportedCurrency:
          'Haven feeds ledgers that book in SEK, EUR, USD, DKK, NOK or GBP. Choose a company that books in one of those and try again.',
        featureOff: (provider: string) =>
          `Accounting connections are switched off on this deployment, so the ${provider} sign-in was not kept. Nothing was connected.`,
        /**
         * #4520: the consent let the person pick several companies, and the
         * feed has no per-push company choice — so the grant is refused at
         * connect (#4518's callback emits `reason=multi_company`). The advice
         * is the user's own action: reconnect and pick one.
         */
        multiCompany: (provider: string) =>
          `${provider} was given access to more than one company. Haven feeds one company per connection, so reconnect and choose a single company.`,
        error: (provider: string) => `We could not connect ${provider}. Try again in a moment.`,
      },
    },

    /**
     * Settings → Business → Sales (#4904, epic #4885; reshaped by #4983): the
     * third section, after Company details and Accounting connections (owner
     * decision 1 on #4894).
     *
     * #4983 (owner decision 2026-11-19: "The settings sales part should be a
     * separate section like Accounting with more context on the sales
     * product") made it one `SettingsSection` like Accounting: the title sits
     * above the card, the status and the switch are a `SettingsRow`, and the
     * heading's link slot carries only the way to the Sales page. `description`
     * is the product context shown while Sales is off or was never on — it
     * names the seller from `SELLER_DEFINITION` above, because the merchant kit
     * is one way to sell, not the only one.
     *
     * The dialog is the network choice, one passkey prompt and the result.
     * Turning Sales off keeps the account and its history and stops the keys
     * working (owner decision 5 on #4894), and turning it back on reuses the
     * account with no network choice and no passkey prompt.
     *
     * Every refusal sentence says what the user can do about it and never
     * shows a raw error code (the issue's acceptance criterion). The codes
     * themselves live in `lib/merchant-services.ts`.
     */
    sales: {
      title: 'Sales',
      description: `Sales takes payments from customers and their agents into a separate Sales account, and the Sales page shows what each payment was for. ${SELLER_DEFINITION}`,
      state: {
        on: 'On',
        off: 'Off',
      },
      detail: {
        on: 'Customers and their agents can pay you. Payments arrive in your Sales account.',
        off: 'Sales is off. The Sales account and its history are kept, and the Sales keys are not accepted.',
        neverOn: 'Turn Sales on to take payments from customers and their agents.',
      },
      statusLabel: 'Status',
      accountLabel: 'Sales account',
      networkLabel: 'Network',
      keysLabel: 'Sales keys',
      keysRefused: 'Keys not accepted while off',
      keysRefusedHelper: 'Sales reports from your seller are refused until Sales is on again.',
      turnOn: 'Turn on Sales',
      turnOff: 'Turn off Sales',
      /** The heading's trailing link — a link, never a button (design-system.md § Detail-page section rule). */
      openSalesPage: 'Open the Sales page',
      loading: 'Loading Sales…',
      loadError: 'Haven could not load Sales.',
      retry: 'Try again',

      /**
       * Stripe deposit addresses (#4954, epic #4886; dev and Stripe sandbox).
       * The address is the owner's word: Haven cannot check that a
       * Stripe-controlled address is theirs, so every registration says
       * "registered by you, not verified by Haven" (owner approval on #4902,
       * 2026-11-18). Nothing here describes a Stripe balance: Haven reads no
       * Stripe account, only payments on the chain. #5028: the section renders
       * only on a testnet Sales account, and `refusal.testnet_only` is the
       * route's 403 on any other chain.
       */
      depositAddresses: {
        title: 'Stripe deposit addresses',
        description:
          'Payments your seller reports as paid to one of these addresses show on the Sales page as received in Stripe. They are never in a Haven balance.',
        register: 'Register address',
        notice:
          'Registered by you, not verified by Haven. Haven cannot check that a Stripe address is yours, so only register an address Stripe gave you.',
        loading: 'Loading Stripe deposit addresses…',
        loadError: 'Haven could not load your Stripe deposit addresses.',
        empty: 'No address registered. Register one before your first Stripe payment: a payment made to an address before it is registered is not counted.',
        addressLabel: 'Address',
        notVerified: 'Not verified by Haven',
        retired: 'Retired',
        registeredHelper: (date: string) => `Registered by you on ${date}, not verified by Haven.`,
        retiredHelper: (registered: string, retired: string) =>
          `Registered by you on ${registered}, not verified by Haven. Retired on ${retired}.`,
        copy: 'Copy',
        copied: 'Address copied',
        retire: 'Retire',
        registerDialog: {
          title: 'Register a Stripe deposit address',
          subtitle: (network: string) =>
            `The address Stripe gave you to receive USDC on ${network}. Register it before the first payment to it.`,
          label: 'Deposit address',
          placeholder: '0x…',
          helper: 'Registered by you, not verified by Haven.',
          submit: 'Register address',
          working: 'Registering…',
          cancel: 'Cancel',
          doneTitle: 'Address registered',
          doneBody: 'Sales your seller reports as paid to it now show as received in Stripe.',
          done: 'Done',
        },
        retireDialog: {
          title: 'Retire this address?',
          body: 'New payments to it stop counting as sales. The sales already received there stay. You can register it again later.',
          confirm: 'Retire address',
          cancel: 'Cancel',
          working: 'Retiring…',
        },
        refusal: {
          invalid: 'This is not an address. An address starts with 0x, followed by 40 letters and numbers.',
          own_address:
            'This is one of your own accounts or agents. A Stripe deposit address is one Stripe gives you, not a Haven address.',
          already_registered: 'This address is already registered to a Sales account on this network.',
          already_retired: 'This address is already retired.',
          not_found: 'This address is no longer registered to your Sales account.',
          sales_off: 'Turn Sales on before changing your Stripe deposit addresses.',
          testnet_only:
            'Stripe deposit addresses are available on a test network only. This Sales account is on a live network.',
          rate_limited: 'Too many changes in a short time. Wait a minute, then try again.',
          refused: 'Haven refused this change. Nothing changed.',
          unknown_outcome: 'Haven did not answer. Close this dialog to see what is registered now, then try again if it is not listed.',
        },
      },

      /**
       * #5038: the Sales key and sale-record actions' failure sentences. The
       * backend commits before it answers, so a lost answer may still have
       * made the change: `unknownOutcome` says to check, never "nothing
       * changed". A 4xx did not commit and keeps its own sentence.
       */
      actions: {
        rateLimited: 'Too many attempts in a short time. Wait a minute, then try again.',
        unknownOutcome: {
          createKey:
            'Haven did not answer, so the key may have been created. Close this and check the list: if there is a key you did not copy, revoke it.',
          revokeKey:
            'Haven did not answer, so the key may have been revoked. Close this and check the list before you try again.',
          clearRecord:
            'Haven did not answer, so the sale record may have been cleared. Close this and check the payment.',
        },
      },

      dialog: {
        title: 'Turn on Sales',
        subtitle: 'A separate Haven account for the payments you take. It starts empty.',
        networkLabel: 'Network',
        networkHelp: 'The network cannot be changed later.',
        networkLocked: (network: string) =>
          `Sales is on ${network}. The network cannot be changed later.`,
        facts: {
          account: 'The account is named Sales. You can rename it later.',
          passkey: 'Secured by the passkey you use next: your device asks for it once.',
        },
        submit: 'Turn on Sales',
        waiting: 'Waiting for your passkey…',
        creating: 'Turning on Sales…',
        cancel: 'Cancel',
        close: 'Close',
        done: 'Done',
        doneTitle: 'Sales is on',
        doneBody: (network: string) =>
          `Payments from customers and their agents arrive in your Sales account on ${network}.`,
        openSales: 'Open Sales',
        openAccount: 'Open account',
        needsPasskeyTitle: 'Sales needs a passkey',
        needsPasskeyBody:
          'Sales is secured by a passkey from one of your accounts, and none of yours has one yet. Add a passkey from the Who can approve section on an account’s page, then come back here.',
        passkeysLoading: 'Loading your passkeys…',
        passkeysError:
          'Couldn’t load your passkeys, so Haven can’t tell which account can secure Sales.',
        refusals: {
          source_not_found:
            'Haven couldn’t find the account this passkey belongs to. Reload the page and try again.',
          source_has_no_passkey:
            'That account no longer has a passkey, so it can’t secure Sales. Reload the page to see your accounts as they are now.',
          key_not_on_source:
            'That passkey isn’t one of that account’s. Try again and pick a passkey saved for it.',
          passkey_unsupported:
            'This browser can’t use a passkey. Open Haven in your default browser, or on your phone, and try again.',
          passkey_failed: 'Your passkey couldn’t be read. Try again.',
          cap_reached: (cap: number | null, network: string) =>
            cap !== null
              ? `You already have ${cap} accounts on ${network}, the most Haven allows on one network. Choose another network, or remove an account you no longer use from its page.`
              : `You already have the most accounts Haven allows on ${network}. Choose another network, or remove an account you no longer use from its page.`,
          unsupported_network: (supported: string) =>
            supported === ''
              ? 'Sales is not available on that network yet. Choose another network.'
              : `Sales is not available on that network yet. Choose ${supported}.`,
          other_network: (network: string) =>
            `Sales is already on ${network}. The network cannot be changed later.`,
          setup_details_required:
            'Haven needs a network and a passkey to turn Sales on. Try again.',
          address_unavailable:
            'Haven couldn’t set up the Sales account just now. Try again in a moment.',
          already_registered:
            'The Sales account already exists. Reload the page to see it.',
          rate_limited: 'Too many attempts in a short time. Wait a minute, then try again.',
          could_not_turn_on: (detail: string | null) =>
            detail === null
              ? 'Haven couldn’t turn Sales on. Try again in a moment.'
              : `Haven couldn’t turn Sales on. ${detail}`,
          unknown_outcome:
            'Haven couldn’t confirm Sales was turned on. Try again — it won’t create a second account.',
        },
      },

      offDialog: {
        title: 'Turn off Sales?',
        body: 'The Sales account and its history are kept, and the Sales keys stop working. You can turn Sales back on at any time.',
        confirm: 'Turn off Sales',
        working: 'Turning off…',
        cancel: 'Keep Sales on',
        error: 'We could not turn Sales off. Try again in a moment.',
      },
    },

    /**
     * General → "Your data" (#4358): one row. The CSV itself lives on
     * `/transactions` (its Export CSV) — this row only links there.
     */
    data: {
      title: 'Your data',
      description: 'Where your records live and how to take them with you.',
      exportLabel: 'Export transactions',
      exportDetail: 'Download a CSV of account and agent activity from the transactions page.',
      openTransactions: 'Open Transactions',
    },

    /**
     * Owner company details + VIES (#3332). Behind `HAVEN_OWNER_COMPANY_DETAILS`
     * — the section itself only renders when the backend answers something
     * other than the flag-off 404 (`useCompanyDetails`'s `status !== 'off'`).
     *
     * Naming discipline (product doc, non-negotiable): the checked-VAT-number
     * copy says "checked against VIES", never "verified" — that word is
     * reserved for a passport tier that does not exist yet
     * (`docs/product/agent-passport.md:71`).
     */
    companyDetails: {
      title: 'Company details',
      description:
        'Add your legal name, country, organisation number and VAT number so they can appear on receipts your agents hand to merchants and feed the per-agent tax declaration an agent opts into. You can also save a receipt email and billing and shipping addresses.',
      // History: #3332's review rounds shaped a longer paragraph (VIES named,
      // the SE VAT encoding, a support-erasure sentence), and the "receipts"
      // sentence stays in `description` above.
      //
      // Owner copy review, 2026-09-30: trimmed to the essentials. What stays is
      // what the design depends on: that it is optional, the sole-trader
      // personal-identity-number disclosure (#3332 acceptance point 2, and the
      // consent basis in docs/product/owner-company-details.md), and that the
      // owner can remove the details here. Dropped: the SE VAT-number encoding
      // detail, the VIES explanation (the VAT field and its status name VIES
      // themselves) and the support sentence (the product doc keeps the
      // flag-off erasure path).
      purpose:
        'Optional. For a sole trader, the organisation number is your personal identity number. You can remove these details here at any time.',
      loadError: 'Your company details could not load.',
      retry: 'Try again',

      // #4359: the "Not added yet" state — one line, then the reveal.
      empty: {
        line: 'No company details',
        add: 'Add company details',
      },

      fields: {
        legalName: 'Legal name',
        legalNamePlaceholder: 'e.g. Ada Lovelace AB',
        country: 'Country',
        // #4359: the picker starts on a placeholder, not an example.
        countryPlaceholder: 'Choose a country',
        orgNumber: 'Organisation number',
        orgNumberPlaceholder: 'e.g. 556677-8899',
        orgNumberHelp: 'For a sole trader, this is your personal identity number.',
        vatNumber: 'VAT number (optional)',
        vatNumberPlaceholder: 'e.g. SE556677889901',
        vatNumberHelp: 'Include the two-letter country prefix, e.g. "SE556677889901".',
        // #4870. The sign-up email is a SUGGESTION here, never a stored
        // value: nothing is saved until the owner saves, and nothing is sent
        // to a merchant by this slice.
        receiptEmail: 'Receipt email (optional)',
        receiptEmailPlaceholder: 'e.g. name@example.com',
        receiptEmailHelp: 'Where a merchant should send the receipt. We suggest your sign-up email; it is saved only when you save.',
      },

      /**
       * #4870: the two structured addresses. The per-field labels are keyed
       * `<address>.<field>` because the card renders the same five inputs
       * twice and each label must be unique on the page — "Billing city" and
       * "Shipping city", never two "City" labels a screen reader cannot tell
       * apart.
       */
      addresses: {
        billingTitle: 'Billing address (optional)',
        shippingTitle: 'Shipping address (optional)',
        sameAsBilling: 'Shipping address is the same as billing',
        line1Placeholder: 'e.g. Sveavagen 1',
        line2Placeholder: 'e.g. 4 tr',
        postCodePlaceholder: 'e.g. 111 57',
        cityPlaceholder: 'e.g. Stockholm',
        countryPlaceholder: 'Choose a country',
        'billing.line1': 'Billing street address',
        'billing.line2': 'Billing street address line 2',
        'billing.postCode': 'Billing postal code',
        'billing.city': 'Billing city',
        'billing.country': 'Billing country',
        'shipping.line1': 'Shipping street address',
        'shipping.line2': 'Shipping street address line 2',
        'shipping.postCode': 'Shipping postal code',
        'shipping.city': 'Shipping city',
        'shipping.country': 'Shipping country',
      },

      validation: {
        legalNameRequired: 'Enter a legal name.',
        legalNameTooLong: 'Enter a legal name using 200 characters or fewer.',
        // Matches `CONTROL_CHAR_RE` in `modules/owner-profile/service.ts` —
        // client-side so the message names the actual cause instead of a
        // generic one (#3332 review m2).
        legalNameInvalidChars: 'Legal name cannot contain hidden or control characters.',
        countryInvalid: 'Country must be a two-letter code, e.g. "SE".',
        orgNumberRequired: 'Enter an organisation number.',
        orgNumberTooLong: 'Enter an organisation number using 32 characters or fewer.',
        // Matches `ORG_NUMBER_RE` (`^[A-Za-z0-9 .\-/]{1,32}$`) in the same file.
        orgNumberInvalidChars: 'Organisation number can only contain letters, numbers, spaces, and . - /',
        vatNumberTooLong: 'Enter a VAT number using 32 characters or fewer.',
        // #4870. Matches `EMAIL_RE` and `ADDRESS_MAX_LENGTHS` in the same file.
        receiptEmailInvalid: 'Enter a receipt email address, e.g. "name@example.com".',
        receiptEmailTooLong: 'Enter a receipt email address using 254 characters or fewer.',
        addressLine1Required: 'Enter a street address.',
        addressLine1TooLong: 'Enter a street address using 70 characters or fewer.',
        addressLine2TooLong: 'Enter a street address line using 70 characters or fewer.',
        addressPostCodeTooLong: 'Enter a postal code using 16 characters or fewer.',
        addressCityRequired: 'Enter a city.',
        addressCityTooLong: 'Enter a city using 50 characters or fewer.',
        addressCountryInvalid: 'Choose a country.',
      },

      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved.',
      // Design review 8: this is the NETWORK/5xx line — never "check the
      // fields", which blames the wrong thing when nothing about the input
      // was wrong. A 400 always surfaces the backend's own field-specific
      // message instead (see `save`'s `validation` result).
      saveError: 'We could not save your company details. Try again in a moment.',
      // #3332 review round 2, m-r2a: a save that is itself rate-limited is a
      // different event than the VIES check being rate-limited (`vies.rateLimited`
      // below) — naming VIES here would blame the wrong request.
      saveRateLimited: 'Too many requests just now — try again in a minute.',
      // #3332 review m2: a 404 on PUT/POST means the flag went off mid-
      // session (an operator action, or a stale tab) — distinct from both
      // the network line above and a field-specific validation message.
      featureOff: 'This setting is no longer available.',

      remove: {
        action: 'Remove company details',
        confirmTitle: 'Remove your company details?',
        confirmBody:
          'This deletes your saved legal name, country, organisation number, VAT number, receipt email and addresses. Receipts your agents hand to merchants after this will no longer state a buyer. Receipts Haven already keeps for your bookkeeping, and the copies attached in your accounting connections, keep what they show. You can add your details again at any time.',
        confirm: 'Remove',
        cancel: 'Keep details',
        // #4570: the confirm button's own verb while the delete is in flight,
        // instead of ConfirmDialog's generic "Working…".
        deleting: 'Removing…',
        error: 'We could not remove your company details. Try again in a moment.',
        // Design review 6: announced (role=status) after a successful delete.
        removed: 'Company details removed.',
      },

      /**
       * VIES states (product doc § "The VIES states, and why an outage is
       * never invalid"), rendered as a StatusBadge per state with the tone
       * table from #4359's spec review: valid = success, invalid =
       * warning, everything else neutral. `not_verifiable` covers every
       * failure to check — including a VAT prefix that is not a VIES
       * member country — and is NEUTRAL, never danger or warning: "VIES
       * couldn't check this" must never read as "the number is wrong".
       * The wire `CompanyDetails` shape carries no machine-readable reason
       * for `not_verifiable` (the backend's `reason` is log-only, see
       * `modules/owner-profile/service.ts`), so this stays one neutral
       * badge rather than a reason this screen cannot actually tell
       * apart. Only `valid` says "Checked against VIES" — never
       * "verified", that word is reserved for a passport tier that does
       * not exist yet (`docs/product/agent-passport.md:71`).
       */
      vies: {
        pending: 'Checking with VIES…',
        // #3332 review round 2, design 4: once the poll's bound has elapsed,
        // "Checking…" next to a "Check again" button read as still in
        // progress — this names the actual state (the check is still
        // pending) instead.
        pendingTimedOut: 'VIES check pending',
        valid: 'Checked against VIES',
        invalid: 'Not found in VIES',
        notVerifiable: "VIES couldn't check this",
        checkAgain: 'Check again',
        checking: 'Checking…',
        checkError: 'We could not check the VAT number with VIES. Try again in a moment.',
        rateLimited: "You've checked this VAT number too many times just now. Try again in a minute.",
        featureOff: 'This setting is no longer available.',
        // #3332 review round 2, n3: a 404 from vies-check can also mean the
        // VAT number was removed elsewhere (another tab, an operator) since
        // this screen last loaded — distinct from the feature flag going
        // off. Reload picks up the current row.
        noVatNumber: 'This VAT number is no longer saved. Reload to see the current details.',
      },
    },
  },
}
