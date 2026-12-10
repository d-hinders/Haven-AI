import { randomUUID } from 'node:crypto'
import { hashMessage, hashTypedData, recoverTypedDataAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  addressFromKey,
  assertBoundDirectPaymentUserOp,
  assertOwnSettlementChild,
  assertFundingLegPaysDelegate,
  assertUserOpTypedDataBinding,
  chainIdForNetwork,
  HavenTypedDataRefusedError,
  isPackedUserOperationTypedData,
  isSettlementChildTypedData,
  buildX402ExpectedMessage,
  buildSweepAuthorizationMessage,
  buildSweepTypedData,
  verifySignature,
  selectStandardPaymentOption,
  toStandardPaymentRequirements,
  x402AuthorizationAmount,
  x402V2PaymentEnvelope,
  decodeBase64Json,
  encodeBase64Json,
  deriveX402PaymentNonce,
  AgentPaymentFailureCode,
  HavenError,
  HavenSigningError,
  HavenApiError,
  HavenUnsupportedSignerVersionError,
  SignerRefusalCode,
  SIGNER_UPDATE_FALLBACK,
  connectorUpgradeCommand,
  type SweepAuthorization,
  type SweepExpectedAuth,
  type X402ExpectedAuth,
  type X402PaymentRequired,
  type X402PaymentOption,
} from '@haven_ai/sdk/edge'
import { HavenNoFundingLegRefusedError } from './no-funding-leg.js'

/**
 * The edge signer core.
 *
 * Holds the delegate key in this process and exposes the signing operations a
 * hosted-MCP flow needs — six, none of them a raw-hash primitive (#3169): each
 * takes a payload something can check — a Haven binding verified here, typed
 * data the account validates on-chain, a sweep authorization, or (since
 * #3728) an EIP-4361 SIWX message composed in-package from grammar-validated
 * challenge fields. It performs no network I/O and never
 * returns the key — only signatures and the standard x402 header. See
 * docs/architecture/07-edge-signer.md.
 */
export interface EdgeSigner {
  /** Address derived from the delegate key. */
  readonly delegateAddress: string
  /**
   * Sign a DIRECT delegation-rail payment's EIP-712 typed data (#1254) — the
   * non-x402 counterpart of `signX402FundingTypedData`. The Hybrid account
   * validates the typed data, not the bare ERC-4337 hash; raw-signing the
   * hash produced AA24 on-chain (found live, #908 mainnet canary). Signed
   * VERBATIM (#829): the exact structure the hosted result carried — and,
   * unlike a blind hash, a structure whose recipient/amount/account are
   * visible to this process's audit log.
   */
  signDelegationTypedData(typedData: Record<string, unknown>): Promise<string>
  /**
   * Sign a delegation-rail x402 funding intent's EIP-712 typed data (#1138) and
   * remember the funded merchant-header context — every x402 funding intent
   * now takes this path (#3272 criterion 8: the bare-hash v1 rail is
   * retired).
   *
   * The account validates this typed data, NOT a bare hash, so the expected
   * context must be v2/v3 and commit to its digest — see
   * `assertExpectedBinding`. `typedData` is `undefined` when the caller had
   * none to supply; that is itself refused (a v1 context that needed no typed
   * data is refused earlier, by the version check).
   */
  signX402FundingTypedData(
    typedData: X402FundingTypedData | undefined,
    expected: X402ExpectedPayment,
  ): Promise<X402FundingSignatureResult>
  /** Build + sign the EIP-3009 X-PAYMENT header for the merchant leg of x402. */
  buildX402PaymentHeader(
    paymentRequired: X402PaymentRequired,
    x402Binding: string,
  ): Promise<X402HeaderResult>
  /**
   * Sign a Haven-prepared EIP-3009 sweep authorization (gasless USDC recovery
   * delegate → the agent's account (Haven wallet)). Verifies the authorization
   * came from Haven and pays out to the agent's account (Haven wallet) — the
   * account belongs to the agent, not the delegate — before signing; the
   * relayer broadcasts it and pays gas. Never broadcasts — pure signing.
   */
  signSweepAuthorization(input: SweepSignatureInput): Promise<SweepSignatureResult>
  /**
   * Sign an EIP-4361 (SIWE) message with EIP-191 `personal_sign` (#3728) —
   * the x402 Sign-In-With-X extension. The message ALWAYS reaches this method
   * composed in-package by the tool layer (`siwx.ts`) from grammar-validated
   * challenge fields, with the address taken from this key — never a
   * caller-supplied string, hash or byte payload. The name is deliberately
   * SIWX-scoped, not a generic `signMessage`: the delegate key's EIP-191
   * surface on this interface stays single-purpose. Breaking for
   * out-of-package `EdgeSigner` implementers (open question in #3728,
   * decided: acceptable — the only implementation is `createEdgeSigner`).
   */
  signSiwxMessage(message: string): Promise<string>
}

export interface SweepSignatureInput {
  /** The authorization fields prepared by the backend. */
  authorization: SweepAuthorization
  /** Haven's signature over the authorization context (binding). */
  expectedAuth: SweepExpectedAuth
  /** Optional account (Haven wallet) address from the local credential, cross-checked against `to` when present. */
  expectedSafe?: string
}

export interface SweepSignatureResult {
  /** EIP-712 signature over the TransferWithAuthorization, by the delegate key. */
  signature: string
}

/** EIP-712 payload the delegation-rail account validates (#1138). */
export interface X402FundingTypedData {
  domain: Record<string, unknown>
  types: Record<string, unknown>
  primaryType: string
  message: Record<string, unknown>
}

export interface X402ExpectedPayment {
  /** Haven payment id for the funding transfer. */
  paymentId: string
  /** Funding hash this expected context authenticates. */
  payloadHash: string
  /**
   * EIP-712 digest of the typed data the account validates (#1138). Present ⇒
   * the binding is v2 and the delegation-rail typed-data path is the ONLY
   * signing path allowed for this intent.
   */
  typedDataHash?: string
  /**
   * Resource URL of the x402 payment Haven prepared. On the hosted surface
   * that is `haven_pay_x402_quote` — `buildX402SigningContext` in
   * `mcp-server/src/tools/support/mcp-context.ts` (called from the
   * `haven_pay_x402_quote` handler, which is still in `tools.ts`) relays
   * `intent.resourceUrl` here, and
   * `haven_resume_x402_payment` re-emits the same context. Checked against
   * the merchant header's resource in `assertX402MatchesExpected`.
   */
  resourceUrl: string
  /**
   * Merchant recipient of that same prepared payment (`intent.merchantTo`,
   * same source). Checked against the header's `payTo` in
   * `assertX402MatchesExpected` and, for an erc7710 settlement child,
   * against the child's payee caveat in `verifySettlementChild`.
   */
  merchantTo: string
  /** Atomic amount funded for the merchant header. */
  amount: string
  /** Token contract funded for the merchant header. */
  asset: string
  /** x402 network funded for the merchant header. */
  network: string
  /** ISO expiry for the funding/quote window. When present, the signer refuses stale merchant headers. */
  expiresAt?: string
  /**
   * The delegate address this quote was created FOR (#1690). Present ⇒ the
   * context is **version 3**, and the signer refuses to sign when it is not
   * its own delegate. Inside the Haven-signed message, so it cannot be
   * stripped or forged without breaking the binding signature.
   */
  payerDelegate?: string
  /** The paying agent's id — carried for the refusal's diagnosis (#1690). */
  payerAgentId?: string
  /** Haven signature over the expected funding context. */
  auth: X402ExpectedAuth
}

export interface X402HeaderResult {
  /** The merchant-verifiable X-PAYMENT header value. */
  paymentHeader: string
  /** The x402 option this header pays. */
  accepted: X402PaymentOption
}

export interface X402FundingSignatureResult {
  /** EIP-712 signature over the Haven-committed funding typed data. */
  signature: string
  /** Opaque process-local binding for the later merchant header signing step. */
  x402Binding: string
}

export interface EdgeSignerOptions {
  /** Address allowed to authenticate x402 expected-context messages from Haven. */
  x402BindingSigner?: string
  /**
   * This signer's OWN agent id, from the local credential (#1690). Used only
   * to make the payer-mismatch refusal name both sides; the guard itself
   * compares delegate addresses and works without it.
   */
  agentId?: string
}

// #4242: re-exported from its own module (#4248) so existing imports keep working.
export { NO_FUNDING_LEG_MESSAGE } from './no-funding-leg.js'

export function createEdgeSigner(
  delegateKey: string,
  options: EdgeSignerOptions = {},
): EdgeSigner {
  let delegateAddress: string
  try {
    delegateAddress = addressFromKey(delegateKey)
  } catch (err) {
    throw new HavenSigningError(
      `Invalid delegate key: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  /**
   * #4242: the x402 arm signs two shapes, and only one of them has a funding
   * leg: a funding-leg UserOp moves the quoted amount to this signer's
   * delegate EOA, which an EIP-3009 merchant header then spends. An erc7710
   * settlement child has no funding leg — the treasury pays the merchant
   * through the child itself — so nothing backs a delegate-EOA header for it.
   * The expected context alone cannot tell the two apart (it carries no
   * scheme), so the signing branch records the shape it verified.
   *
   * #4248: this map holds FUNDING LEGS ONLY. A settlement-child binding is
   * retired as `no_funding_leg` the moment it is minted and never stored, so
   * no payment context outlives the call that signed the child (#4242 kept it
   * until a header attempt that the supported erc7710 flow never makes). Every
   * entry here is therefore one `buildX402PaymentHeader` may build from, and
   * holding a child here would be exactly the #4242 defect — which is what the
   * header-time tests catch. Kept out of `X402ExpectedPayment` on purpose: that
   * type is the Haven-signed binding message, and the shape is a local fact
   * about what this signer just signed.
   */
  type X402BindingRail = 'funding_leg' | 'settlement_child'
  const x402Bindings = new Map<string, X402ExpectedPayment>()
  /**
   * #2291: why a binding this process once held is gone. A binding is
   * single-use by design and `buildX402PaymentHeader` deletes it on every exit
   * path, so a re-use and a typo previously produced the SAME refusal — and
   * they need opposite remedies: a spent binding means the header was already
   * built (use it, or re-quote), while an unknown one means the signer never
   * held it (sign first, or the signer restarted).
   *
   * The reason is recorded, not just the fact, because the exit paths are not
   * equivalent: a binding retired by the WINDOW check produced no header at
   * all, so telling that caller to "retry with the header you already have"
   * would be a confident lie (review finding). Each outcome has its own remedy;
   * #4242 adds the settlement-child refusal, which also built no header. Since
   * #4248 a settlement child is retired here at mint time, so this map — not a
   * stored binding — is what keeps `haven_x402_sign_header` answering the
   * erc7710 misuse with the no-funding-leg remedy. Past the bound below it
   * degrades to the unknown-binding refusal, which still builds nothing.
   * Settlement children now share that bound with `header_built` and
   * `window_expired`, so under erc7710 volume a stale re-use of those falls
   * back to the unknown-binding remedy sooner; nothing is built either way.
   *
   * Ids only. The payment context is still deleted with the map entry, so this
   * changes nothing about what the signer retains — a retired id is an opaque
   * UUID, not payment data. Bounded so a long-lived signer cannot grow it
   * without limit; the oldest ids fall off, which degrades a stale re-use back
   * to the unknown-binding message rather than to a wrong one.
   */
  type RetiredBindingReason = 'header_built' | 'window_expired' | 'no_funding_leg'
  const retiredX402Bindings = new Map<string, RetiredBindingReason>()
  const RETIRED_BINDING_MEMORY = 64
  function retireX402Binding(id: string, reason: RetiredBindingReason): void {
    retiredX402Bindings.set(id, reason)
    if (retiredX402Bindings.size > RETIRED_BINDING_MEMORY) {
      const oldest = retiredX402Bindings.keys().next()
      if (!oldest.done) retiredX402Bindings.delete(oldest.value)
    }
  }

  return {
    delegateAddress,

    async signDelegationTypedData(typedData: Record<string, unknown>): Promise<string> {
      const account = privateKeyToAccount(delegateKey as `0x${string}`)
      // Signed VERBATIM (#829/#1254): the exact structure Haven sent, never
      // one reconstructed from components — a re-derived payload is a
      // different payload, and the account validates the original.
      return account.signTypedData(typedData as Parameters<typeof account.signTypedData>[0])
    },

    async signX402FundingTypedData(
      typedData: X402FundingTypedData | undefined,
      expected: X402ExpectedPayment,
    ): Promise<X402FundingSignatureResult> {
      // Version skew first (#1143), independent of whether typedData was
      // supplied: a v1 context (auth.version 1, retired #3272 criterion 8)
      // must produce the STRUCTURED version-mismatch refusal, not a generic
      // "typed data required" message that would fire first if this ran
      // after the presence check below.
      if (expected?.auth) {
        assertSupportedBindingVersion(
          expected.auth.version,
          SUPPORTED_X402_EXPECTED_VERSIONS,
          'x402 expected context',
        )
      }
      if (!typedData) {
        throw new HavenSigningError(
          'This x402 funding intent is on the delegation rail: it commits to EIP-712 typed data, ' +
            'which was not supplied. Pass typed_data_b64 from haven_pay_mcp_tool / ' +
            'haven_pay_x402_quote through unchanged (or typed_data verbatim) — a bare ' +
            'payload_hash is not what the account validates.',
        )
      }
      // Recompute the digest from the typed data actually in hand — everything
      // upstream is untrusted input. `assertExpectedBinding` requires this
      // EXACT digest to equal Haven's `typedDataHash` commitment. (#3272 moved
      // the digest-equality check that used to follow this call into
      // `assertExpectedBinding`, and dropped a redundant comparison of
      // `expected.payloadHash` with itself; what gets signed is unchanged.)
      const digest = hashTypedData(typedData as Parameters<typeof hashTypedData>[0])
      assertExpectedBinding(digest, expected, options.x402BindingSigner)
      assertPayerMatchesDelegate(expected, delegateAddress, options.agentId)
      // #1455: the digest check above proves Haven DECLARED these bytes. It
      // says nothing about what they mean. When the payload is a delegation —
      // the erc7710 settlement child, whose signature lets a merchant pull from
      // the treasury — re-derive the meaning from the caveats and refuse if it
      // disagrees with the declaration. A backend could otherwise declare one
      // payee and pin another, and the pair would bind perfectly.
      let rail: X402BindingRail
      if (isSettlementChildTypedData(typedData)) {
        rail = 'settlement_child'
        // A network this signer cannot map is its OWN failure, not a chain
        // mismatch. Folding it into the comparison (as `?? -1` did) refused
        // correctly but reported "expected chain -1", sending a reader after a
        // phantom mismatch instead of the mapping gap (#1455 second review).
        const settlementChainId = chainIdForNetwork(expected.network)
        if (settlementChainId === undefined) {
          throw new HavenSigningError(
            `Refusing to sign the x402 settlement child: this signer cannot map the network ` +
              `'${expected.network}' to a chain id, so it cannot check which chain the child is ` +
              'scoped to. Update @haven_ai/signer.',
          )
        }
        // #3281: through the shared SDK wrapper, so every child refusal is
        // TYPED_DATA_NOT_ALLOWED (structured at the tool layer), like the
        // funding-leg refusals below — not a bare SIGNING_ERROR.
        assertOwnSettlementChild(typedData, {
          merchantTo: expected.merchantTo,
          amount: expected.amount,
          asset: expected.asset,
          // From the SIGNED network, not the payload's own claim. Passing
          // Number(typedData.domain.chainId) here made the check compare a
          // value to itself — vacuous, and precisely the "declared one thing,
          // signed another" class this file exists to catch (#1455 review).
          chainId: settlementChainId,
          expiresAt: expected.expiresAt,
        }, delegateAddress)
        // #3281 criterion 8: the wrapper also requires the child to be
        // re-delegated FROM this signer's own account, and the verifier refuses
        // a ROOT authority. The exact budget-delegation hash is not checked: it
        // is knowable here only by trusting Haven for it, and the invariant
        // does not need it — a non-ROOT authority must resolve on-chain to a
        // delegation made TO this account, which only its owner can sign.
      } else if (isPackedUserOperationTypedData(typedData)) {
        rail = 'funding_leg'
        // #3281 (epic #3284): the binding above proves Haven DECLARED these
        // bytes — but a compromised binding key can declare anything. So the
        // funding leg must also be the ONE shape a funding leg is: the #3271
        // UserOp binding against the declared UserOp hash, the #3272
        // direct-payment allowlist (own account, pinned chain, a single
        // redemption of one budget delegation granted by another account),
        // and a single transfer of the quoted token and amount to THIS
        // signer's own delegate EOA — a local value no binding can rewrite.
        assertUserOpTypedDataBinding(typedData, expected.payloadHash)
        assertBoundDirectPaymentUserOp(typedData as unknown as Record<string, unknown>, delegateAddress)
        assertFundingLegPaysDelegate(typedData as unknown as Record<string, unknown>, {
          delegateAddress,
          asset: expected.asset,
          amount: expected.amount,
        })
      } else {
        // #3281 criterion 1: the x402 arm signs exactly two shapes. Anything
        // else — a TransferWithAuthorization, a Permit, an invented type —
        // is refused however validly Haven's binding key declared it.
        throw new HavenTypedDataRefusedError(
          `This signer's x402 arm signs only a funding-leg PackedUserOperation or an erc7710 ` +
            `settlement Delegation; this typed data is '${String(
              (typedData as { primaryType?: unknown }).primaryType,
            )}'. Refusing, even though its digest is bound by the expected context.`,
        )
      }
      const account = privateKeyToAccount(delegateKey as `0x${string}`)
      // Signed VERBATIM (#829): the exact structure Haven sent, never one
      // reconstructed from components — a re-derived payload is a different
      // payload, and the account validates the original.
      const signature = await account.signTypedData(
        typedData as Parameters<typeof account.signTypedData>[0],
      )
      const x402Binding = randomUUID()
      if (rail === 'funding_leg') {
        x402Bindings.set(x402Binding, { ...expected })
      } else {
        // #4248: nothing to hold — no header is ever built for a child.
        retireX402Binding(x402Binding, 'no_funding_leg')
      }
      return { signature, x402Binding }
    },

    async buildX402PaymentHeader(
      paymentRequired: X402PaymentRequired,
      x402Binding: string,
    ): Promise<X402HeaderResult> {
      const binding = x402Bindings.get(x402Binding)
      if (!binding) {
        // #2291: two different situations, two different remedies. Conflating
        // them sent a reporter hunting a binding-lookup bug that did not
        // exist — the caller HAD signed, seconds earlier, with a one-shot that
        // spends its own binding building the header inline.
        const retired = retiredX402Bindings.get(x402Binding)
        if (retired === 'header_built') {
          throw new HavenSigningError(
            'This x402 binding was already used to build a merchant header. Bindings are ' +
              'single-use. If you called haven_sign_x402, it already returned the ' +
              'payment_header — retry the merchant with THAT header instead of building ' +
              'another; haven_x402_sign_header is the follow-up to haven_sign, not to ' +
              'haven_sign_x402. If you no longer have the header, re-run the quote tool with ' +
              'the same idempotency_key.',
          )
        }
        if (retired === 'no_funding_leg') {
          throw new HavenNoFundingLegRefusedError('header')
        }
        if (retired === 'window_expired') {
          throw new HavenSigningError(
            'This x402 binding was retired because its payment window closed before a merchant ' +
              'header could be built — no header exists to retry with. Re-run the quote tool ' +
              'with the same idempotency_key to get a fresh window, then sign again.',
          )
        }
        throw new HavenSigningError(
          'x402 funding binding is required before signing a merchant header. Sign the ' +
            'hosted funding payload with x402_expected first (haven_sign returns a binding this ' +
            'tool can use). A binding is also lost when the signer process restarts, since ' +
            'bindings live in memory only — re-sign to mint a fresh one.',
        )
      }
      // #4242: only a funding leg backs a delegate-EOA EIP-3009 header, and
      // since #4248 only funding legs are ever stored (see `x402Bindings`), so
      // a settlement child is answered by the retired branch above.
      const expected = binding
      // No header is built on either window path — the window closed first —
      // so the binding is retired with the precise remedy (#3173 review: the
      // post-load re-check must retire too, or the binding dangles in memory
      // holding user payment context).
      const assertWindowOpenOrRetire = (): void => {
        try {
          assertX402PaymentWindowOpen(expected)
        } catch (err) {
          x402Bindings.delete(x402Binding)
          retireX402Binding(x402Binding, 'window_expired')
          throw err
        }
      }
      assertWindowOpenOrRetire()
      // #5205: the entry on the FUNDED INTENT'S network, not the first entry.
      // A merchant can offer Base and Base Sepolia in one 402; selecting by
      // position picked the other network's entry and the binding check below
      // then refused, after the funding leg had already moved funds on the
      // decomposed path. When no entry names the funded network the whole list
      // is selected from as before, so the refusals below keep their meaning.
      // `accepts` is read defensively: the tool schema admits any object, and a
      // challenge without the array must reach the refusal below, not throw.
      const offered = Array.isArray(paymentRequired.accepts) ? paymentRequired.accepts : []
      const onFundedNetwork = offered.filter(
        (candidate) =>
          candidate !== null && typeof candidate === 'object' && candidate.network === expected.network,
      )
      const option = selectStandardPaymentOption(
        onFundedNetwork.length > 0 ? onFundedNetwork : offered,
      )
      if (!option) {
        throw new HavenApiError(
          'No compatible payment option found in x402 requirements. ' +
            'Haven supports standard x402 exact payments on Base USDC.',
          400,
        )
      }
      assertX402MatchesExpected(paymentRequired, option, expected)

      const account = privateKeyToAccount(delegateKey as `0x${string}`)
      const requirements = toStandardPaymentRequirements(paymentRequired, option)
      // #3173: `x402/schemes` costs ~750 ms of module init on top of viem and
      // is needed only here, on the merchant-header leg — never at startup,
      // never for `haven_sign`'s typed-data path. Loaded on first use. A load
      // failure is a structured refusal, not UNKNOWN_ERROR: before #3173 a
      // broken x402 install failed at process start where the connector doctor
      // sees it; now it would surface here, after the funding leg was signed.
      const { exact } = await loadX402Schemes()
      // The first load in a process costs real time; re-check the window it
      // was asserted open against before building the header — retiring the
      // binding on expiry exactly as the first check does.
      assertWindowOpenOrRetire()
      // #3888: the nonce is no longer the library's random draw. It is
      // derived from the Haven payment id the binding already commits to, so
      // the backend can attribute the merchant's `AuthorizationUsed(delegate,
      // nonce)` log to this payment even when the agent never reports the
      // settlement. The signed typed data stays the library's own: the
      // derived nonce only OVERWRITES the field on the unsigned payload
      // `preparePaymentHeader` built — nothing is hand-signed here.
      const unsigned = exact.evm.preparePaymentHeader(
        account.address,
        paymentRequired.x402Version,
        requirements,
      )
      unsigned.payload.authorization.nonce = deriveX402PaymentNonce(expected.paymentId)
      const signed = await exact.evm.signPaymentHeader(account, requirements, unsigned)
      const header = exact.evm.encodePayment(signed)

      if (paymentRequired.x402Version < 2) {
        x402Bindings.delete(x402Binding)
        retireX402Binding(x402Binding, 'header_built')
        return { paymentHeader: header, accepted: option }
      }

      // Always delete the binding — even if encode/decode throws — to prevent the
      // in-process Map from accumulating stale X402ExpectedPayment entries (memory
      // leak + data-retention violation for user payment context).
      try {
        const payment = decodeBase64Json<{ payload: unknown }>(header)
        // #2361: the shared v2 envelope echoes the challenge's `resource` and
        // `extensions` verbatim when present — the extensions echo is a spec
        // MUST, and its absence was live-bisected as the CoinGecko rejection
        // cause (#2360). `paymentRequired` here is the caller's raw 402 JSON
        // (the tools layer passes it through unnormalized), so the echo is
        // byte-faithful to what the merchant advertised.
        const wrapped = encodeBase64Json(
          x402V2PaymentEnvelope(paymentRequired, option, payment.payload),
        )
        return { paymentHeader: wrapped, accepted: option }
      } finally {
        x402Bindings.delete(x402Binding)
        retireX402Binding(x402Binding, 'header_built')
      }
    },

    async signSweepAuthorization({
      authorization,
      expectedAuth,
      expectedSafe,
    }: SweepSignatureInput): Promise<SweepSignatureResult> {
      // 1. The authorization must have come from Haven (binding), so a malicious
      //    hosted server can't get the delegate to sign a transfer to an attacker.
      assertSweepBinding(authorization, expectedAuth, options.x402BindingSigner)

      // 2. Funds can only leave the delegate's OWN key — that half is
      //    unconditional. The DESTINATION half is not, and the difference
      //    matters here more than anywhere else in this file (#2247):
      //    `expectedSafe` is threaded from the local credential's account
      //    address, so it is absent whenever no such address reaches this
      //    process. Three ways that happens, all supported: `HAVEN_DELEGATE_KEY`
      //    set without `HAVEN_ACCOUNT_ADDRESS` (the README quickstart — the
      //    credential IS loaded here, it just carries no account address); a
      //    credential file whose `account_address` (or the permanent
      //    `safe_address` fallback) is null; or an embedder calling
      //    `resolveEdgeSigner({ delegateKey })`, whose fast path returns before
      //    credentials are read at all. With no local value there is nothing to
      //    re-derive `to` against, so the destination rests entirely on Haven's
      //    binding signature (step 1) plus the canonical-USDC token/chain
      //    assertion (step 3): AUTHENTICATED, but not independently verified by
      //    this signer. Supply the account address to get the local check.
      if (!sameAddress(authorization.from, delegateAddress)) {
        throw new HavenSigningError(
          'Sweep authorization `from` does not match this delegate address.',
        )
      }
      if (expectedSafe && !sameAddress(authorization.to, expectedSafe)) {
        throw new HavenSigningError(
          "Sweep authorization `to` does not match the agent's account (Haven wallet) in the local credential.",
        )
      }

      // 3. Build the EIP-712 typed data (asserts token/chain are canonical USDC),
      //    sign it locally, and verify the recovered signer is the delegate.
      const typedData = buildSweepTypedData(authorization)
      // The SDK keeps addresses framework-neutral (`string`); viem wants its
      // `0x`-branded template type. Narrow at the call boundary only.
      const viemTypedData = {
        domain: {
          ...typedData.domain,
          verifyingContract: typedData.domain.verifyingContract as `0x${string}`,
        },
        types: typedData.types,
        primaryType: typedData.primaryType,
        message: {
          ...typedData.message,
          from: typedData.message.from as `0x${string}`,
          to: typedData.message.to as `0x${string}`,
          nonce: typedData.message.nonce as `0x${string}`,
        },
      } as const
      const account = privateKeyToAccount(delegateKey as `0x${string}`)
      const signature = await account.signTypedData(viemTypedData)
      const recovered = await recoverTypedDataAddress({ ...viemTypedData, signature })
      if (!sameAddress(recovered, delegateAddress)) {
        throw new HavenSigningError(
          'Local sweep signature verification failed — recovered address does not match the delegate key.',
        )
      }
      return { signature }
    },

    async signSiwxMessage(message: string): Promise<string> {
      // EIP-191 `personal_sign` over the exact composed string (viem hashes
      // it with the EIP-191 prefix internally). The caller (tools.ts, via
      // siwx.ts) has validated and composed the message; this signs those
      // bytes and nothing else — there is no path here that signs caller
      // bytes directly.
      const account = privateKeyToAccount(delegateKey as `0x${string}`)
      return account.signMessage({ message })
    },
  }
}

/**
 * Verify Haven signed the sweep authorization context. Mirrors
 * `assertExpectedBinding` for x402: re-derive the canonical message from the
 * authorization fields, require it match the binding, require the binding signer
 * be the trusted Haven address, and verify the signature. Reuses the x402
 * binding signer — the message namespace differs so the two can't cross-replay.
 */
function assertSweepBinding(
  authorization: SweepAuthorization,
  expectedAuth: SweepExpectedAuth,
  trustedSigner: string | undefined,
): void {
  if (!expectedAuth || typeof expectedAuth !== 'object') {
    throw new HavenSigningError('Sweep authorization binding is required before signing.')
  }
  if (!trustedSigner) {
    throw new HavenSigningError(
      'Sweep binding verifier is not configured. Set HAVEN_X402_BINDING_SIGNER before signing sweep authorizations.',
    )
  }
  // Before any content comparison: an unrecognised version means we cannot
  // reason about this binding at all, so a mismatch below would be a symptom
  // reported as a cause (#1143).
  assertSupportedBindingVersion(
    expectedAuth.version,
    SUPPORTED_SWEEP_BINDING_VERSIONS,
    'sweep authorization binding',
  )
  const message = buildSweepAuthorizationMessage(authorization)
  if (expectedAuth.message !== message) {
    throw new HavenSigningError('Sweep authorization binding does not match the authorization being signed.')
  }
  if (!sameAddress(expectedAuth.signer, trustedSigner)) {
    throw new HavenSigningError('Sweep authorization binding was not signed by the configured Haven signer.')
  }
  if (!verifySignature(hashMessage(message), expectedAuth.signature, trustedSigner)) {
    throw new HavenSigningError('Sweep authorization binding signature could not be verified.')
  }
}

export function assertX402MatchesExpected(
  paymentRequired: X402PaymentRequired,
  option: X402PaymentOption,
  expected: X402ExpectedPayment,
): void {
  assertExpectedShape(expected)
  const headerResource = option.resource ?? paymentRequired.resource.url
  if (headerResource !== expected.resourceUrl) {
    throw new HavenSigningError('x402 payment_required resource does not match the funded intent.')
  }
  if (!sameAddress(option.payTo, expected.merchantTo)) {
    throw new HavenSigningError('x402 merchant recipient does not match the funded intent.')
  }
  if (x402AuthorizationAmount(option) !== expected.amount) {
    throw new HavenSigningError('x402 amount does not match the funded intent.')
  }
  if (!sameAddress(option.asset, expected.asset)) {
    throw new HavenSigningError('x402 asset does not match the funded intent.')
  }
  if (option.network !== expected.network) {
    throw new HavenSigningError('x402 network does not match the funded intent.')
  }
}

function assertExpectedShape(expected: X402ExpectedPayment): void {
  if (!expected || typeof expected !== 'object') {
    throw new HavenSigningError('x402 expected funding context is required before signing a merchant header.')
  }
}

/**
 * Expected-context binding versions THIS signer understands (#1143).
 *
 * The backend deploys continuously from `dev`; a signer reaches users only on a
 * merge to `main` (the publish workflow). So a signer that is one release behind
 * a context bump is a structural state, not an accident, and it needs to report
 * itself as one. These sets are the signer's authority on what it will sign —
 * the tool schemas deliberately accept any positive integer so an unknown
 * version arrives *here* instead of dying at the schema boundary with a raw
 * validation string.
 *
 * **Adding a version here is not sufficient to support it.** The rules in
 * `assertExpectedBinding` derive the expected version from the context's
 * *contents* (`payerDelegate` present ⇒ 3, else 2 — `typedDataHash` is
 * required unconditionally, #3272), not from `auth.version`, so a v4 that
 * carries anything new needs that derivation extended in the same change.
 * Widening this array alone would admit a v4 context to the v2/v3 rule set:
 * the array announces what this signer can evaluate, it does not define it.
 */
export const SUPPORTED_X402_EXPECTED_VERSIONS: readonly number[] = [2, 3]
export const SUPPORTED_SWEEP_BINDING_VERSIONS: readonly number[] = [1]

/**
 * Fail closed on a binding version this signer does not understand, with an
 * error that names the received version, the ceiling this signer supports, and
 * the fix — both as PROSE (`message`, unchanged since #1143) and, since #1309,
 * as MACHINE-READABLE fields on the thrown error itself
 * (`HavenUnsupportedSignerVersionError`): `code`, `supportedVersions`,
 * `receivedVersion`, `fallback`. The tool boundary (`normalizeError` in
 * `tools.ts`) relays those fields verbatim instead of leaving an agent to
 * regex-parse this prose, which is the diagnosability gap
 * `docs/operations/mcp-runtime-compatibility.md` documents.
 *
 * `supportedVersions`/`receivedVersion` are DERIVED from this call's own
 * arguments — never a second literal — so they cannot drift from
 * `SUPPORTED_X402_EXPECTED_VERSIONS` / `SUPPORTED_SWEEP_BINDING_VERSIONS`,
 * which is what the signing path always passes in.
 *
 * The version travels inside the Haven-signed binding message, so the message
 * also tells the caller not to "fix" it by rewriting the field — an agent that
 * does would invalidate the signature and misrepresent what Haven declared.
 * That instruction is NOT weakened by structuring the refusal: this function
 * still throws before any content check runs, and nothing is ever signed.
 *
 * #2347: that word was "authorised" until this change, and the reading was
 * always the correct one — Haven does sign this message. It is now "declared",
 * the word the settlement-child verifier (`@haven_ai/sdk`'s `settlement-child.ts`) already uses for this exact binding ("proves
 * Haven *declared* a payload … it says nothing about what the payload MEANS"),
 * because on an agent-facing refusal inside a payment flow the broader word
 * invites the #2334 misreading that Haven is what authorises the spend. It is
 * not; the owner-signed delegation and its on-chain caveat are. The property
 * claimed is unchanged — only the verb naming it. Full argument in
 * `docs/regulatory/casp-changelog/2026-09-01-2347.md`.
 *
 * Exported so a test can pin the historical case (a v2 context against a signer
 * whose set was `{1}`) that this signer can no longer produce on its own. The
 * signing path always passes the module constants above.
 */
export function assertSupportedBindingVersion(
  received: number,
  supported: readonly number[],
  context: 'x402 expected context' | 'sweep authorization binding',
): void {
  if (supported.includes(received)) return
  const highest = Math.max(...supported)
  // The else-branch ("updating will not restore it") assumes versions retire
  // MONOTONICALLY from the oldest end — true for how SUPPORTED_* is maintained
  // (append new, drop old). If a future change ever makes the supported set
  // non-contiguous, a gap version would hit that branch and the wording needs
  // revisiting (#1322 review).
  const outOfDate = received > highest
  const code =
    context === 'x402 expected context'
      ? SignerRefusalCode.UnsupportedExpectedContextVersion
      : SignerRefusalCode.UnsupportedSweepBindingVersion
  const ceiling = outOfDate
    ? `This signer is out of date: it supports ${context} versions up to ${highest}, ` +
      `and Haven sent version ${received}. Update @haven_ai/signer — run ` +
      `\`${connectorUpgradeCommand()}\`, then the repair line it prints, which reinstalls the pinned MCP runtime.`
    : `Unsupported ${context} version ${received}: this signer supports ` +
      `${supported.join(', ')}.`
  // Below-floor is the opposite skew (this signer is NEWER than what sent the
  // context, e.g. a retired version) — updating cannot fix it, so the shared
  // "update the signer" fallback would be actively wrong here. Only the
  // out-of-date branch, which is the case seen in the field (#1143), uses the
  // canonical single-source fallback shared with the hosted quote's advisory
  // signer_compatibility.fallback (#1155, #1309).
  const fallback = outOfDate
    ? SIGNER_UPDATE_FALLBACK
    : `This ${context} version (${received}) is older than what this signer enforces ` +
      `(${supported.join(', ')}) — updating @haven_ai/signer will not restore it. Nothing ` +
      'was signed or spent; stop and tell the user rather than retrying.'
  throw new HavenUnsupportedSignerVersionError(
    `${ceiling} Nothing was signed. Do not rewrite the version field to a supported ` +
      'value: it is part of the Haven-signed binding message, so changing it invalidates ' +
      'the signature and would misrepresent what Haven declared.',
    code,
    supported,
    received,
    fallback,
  )
}

/**
 * Verify Haven's expected-context binding before signing x402 funding typed
 * data. Every x402 funding intent is now delegation-rail (#3272, criterion
 * 8): the bare-hash v1 context and its raw-ECDSA signing path are retired —
 * `SUPPORTED_X402_EXPECTED_VERSIONS` no longer admits version 1, so a v1
 * context (no `typedDataHash`) is refused below by the version-skew check,
 * exactly like any other version this signer no longer understands.
 *
 * `typedDataDigest` is the EIP-712 digest of the typed data ABOUT TO BE
 * SIGNED, recomputed by the caller from the actual bytes in hand — never a
 * value taken from `expected` itself. That equality is what makes the
 * binding cover the bytes being signed, rather than a hash that merely
 * travels alongside them. (#3272: this parameter used to be
 * `expected.payloadHash`, compared with itself — redundant, because the
 * digest-equality check that bound the typed data ran separately in
 * `signX402FundingTypedData`; that check now lives here.)
 *
 * The version is derived from the context inside `buildX402ExpectedMessage`, so
 * a tampered `auth.version` cannot select a different rule than the signed
 * message encodes: the recomputed message simply stops matching.
 */
function assertExpectedBinding(
  typedDataDigest: string,
  expected: X402ExpectedPayment,
  trustedSigner: string | undefined,
): void {
  assertExpectedShape(expected)
  if (!trustedSigner) {
    throw new HavenSigningError(
      'x402 expected-context verifier is not configured. Set HAVEN_X402_BINDING_SIGNER before signing x402 funding payloads.',
    )
  }
  // Skew check first (#1143). Every content check below — the digest
  // comparison, the recomputed message — assumes we understand the context's
  // shape. Under an unknown version they are symptoms, and reporting one as the
  // cause is what sent a live debugging session after the wrong string. A missing
  // `auth` is left to the message check below, which already fails closed on it.
  // A v1 context (no `typedDataHash`, `auth.version` 1) is refused HERE, not by
  // a separate check: 1 is no longer in `SUPPORTED_X402_EXPECTED_VERSIONS`.
  if (expected.auth) {
    assertSupportedBindingVersion(
      expected.auth.version,
      SUPPORTED_X402_EXPECTED_VERSIONS,
      'x402 expected context',
    )
  }
  if (!expected.typedDataHash) {
    throw new HavenSigningError(
      'Refusing to sign typed data under an expected context that does not commit to it. ' +
        'Haven must return a v2/v3 x402 expected context (with typedDataHash) for a ' +
        'delegation-rail intent.',
    )
  }
  if (expected.typedDataHash.toLowerCase() !== typedDataDigest.toLowerCase()) {
    throw new HavenSigningError(
      'x402 typed data does not match the digest Haven committed to in the expected context. ' +
        'Refusing to sign — the payload was altered in transit or Haven declared a different one. ' +
        'The most common cause is the typed data being truncated or reshaped while being copied ' +
        'between tool calls (#1255): re-run the hosted quote and pass its typed_data_b64 string ' +
        'through UNCHANGED instead of re-emitting the nested JSON.',
    )
  }
  const message = buildX402ExpectedMessage({
    paymentId: expected.paymentId,
    payloadHash: expected.payloadHash,
    resourceUrl: expected.resourceUrl,
    merchantTo: expected.merchantTo,
    amount: expected.amount,
    asset: expected.asset,
    network: expected.network,
    expiresAt: expected.expiresAt,
    typedDataHash: expected.typedDataHash,
    payerDelegate: expected.payerDelegate,
    payerAgentId: expected.payerAgentId,
  })
  // Contents-derived, mirroring the builder (#1138, #1690): a tampered
  // auth.version cannot select a different rule than the signed message
  // encodes — the recomputed message simply stops matching. No `: 1` branch:
  // `expected.typedDataHash` is unconditionally required above (#3272 —
  // v1 is retired), so it is always truthy by this line.
  const expectedVersion = expected.payerDelegate ? 3 : 2
  if (expected.auth?.version !== expectedVersion || expected.auth.message !== message) {
    throw new HavenSigningError('x402 expected context authentication message is invalid.')
  }
  if (!sameAddress(expected.auth.signer, trustedSigner)) {
    throw new HavenSigningError('x402 expected context was not signed by the configured Haven signer.')
  }
  if (!verifySignature(hashMessage(message), expected.auth.signature, trustedSigner)) {
    throw new HavenSigningError('x402 expected context signature could not be verified.')
  }
}

/**
 * Refuse to sign another agent's quote (#1690), mirroring the sweep guard's
 * `authorization.from` check.
 *
 * Runs only AFTER `assertExpectedBinding` has verified the Haven signature —
 * an unverified payer claim is attacker input, and refusing on it would let a
 * forged context turn the guard into a denial-of-service. And only when the
 * context CARRIES a payer claim: a v1/v2 context claims nothing, so there is
 * nothing to mismatch (the characterization suite pins that).
 *
 * The message is the point. A payer mismatch in the field means a long-lived
 * host cached one agent's wiring while the disk holds another's (#1681), and
 * before this guard the operator discovered that as an on-chain revert three
 * layers later. Naming both identities IS the diagnosis.
 */
function assertPayerMatchesDelegate(
  expected: X402ExpectedPayment,
  delegateAddress: string,
  localAgentId: string | undefined,
): void {
  if (!expected.payerDelegate) return
  if (sameAddress(expected.payerDelegate, delegateAddress)) return
  const quoteAgent = expected.payerAgentId ?? 'unknown'
  const localAgent = localAgentId ?? 'unknown'
  throw new HavenSigningError(
    `This quote belongs to a DIFFERENT agent: the quote was created for agent ${quoteAgent} ` +
      `(delegate ${expected.payerDelegate}), but this signer holds agent ${localAgent} ` +
      `(delegate ${delegateAddress}). A long-lived host is holding stale credentials — its ` +
      'session authenticates as the old agent while the signer on disk belongs to the new ' +
      'one. Nothing was signed. Restart the host so it re-reads its wiring, then re-quote.',
  )
}

/** #3173: lazy, and a load failure is a HavenSigningError with the connector-doctor remedy. */
export async function loadX402Schemes(): Promise<typeof import('x402/schemes')> {
  try {
    return await import('x402/schemes')
  } catch (err) {
    throw new HavenSigningError(
      'The x402 scheme module could not be loaded, so no merchant header was built (nothing was ' +
        `sent to the merchant): ${err instanceof Error ? err.message : String(err)}. The signer's ` +
        'runtime install is incomplete — run: npx @haven_ai/connect --doctor',
    )
  }
}

function assertX402PaymentWindowOpen(expected: X402ExpectedPayment): void {
  if (!expected.expiresAt) return
  const expiresAtMs = Date.parse(expected.expiresAt)
  if (Number.isNaN(expiresAtMs)) {
    throw new HavenSigningError('x402 expected context expiresAt is not a valid ISO timestamp.')
  }
  if (expiresAtMs <= Date.now()) {
    throw new HavenError(
      'The x402 payment window expired before the merchant header could be signed. Re-quote with haven_pay_mcp_tool using the same idempotency_key before trying again.',
      AgentPaymentFailureCode.PaymentWindowExpired,
      410,
      expected.paymentId,
    )
  }
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}
