- **Circle Agent Marketplace as a second catalog discovery index** (no issue;
  owner decision in the requesting thread, 2026-12-02). Discovery, which read
  only the Coinbase x402 Bazaar, can now also read Circle's public, keyless
  Discovery API (`CATALOG_DISCOVERY_SOURCES`, default unchanged: the Bazaar
  only; `CATALOG_DISCOVERY_ENABLED` stays false by default). A listing from
  either index is still probed read-only before it is inserted and is still
  `source = 'bazaar'` (seller-asserted). Migration 136 adds
  `merchant_catalog.listed_on` (`x402_bazaar` | `circle` | NULL, closed CHECK;
  deterministic backfill of earlier Bazaar rows), served as an additive
  `listed_on` on `CatalogEntry` and `Merchant` so the marketplace can credit
  the index. A Circle listing whose host no merchant owns joins a
  Circle-founded merchant with the same provider website, only when the
  listing's host is that site or under it (an unbacked website claim is
  dropped), and never one holding an operator row or a self-submission.
  `Merchant.listed_on` is empty unless every counted offer is an index
  listing, so a curated merchant is never credited to an index.
  SDK selection fix found on the way. Circle Gateway's batched `accepts[]`
  entries are `scheme: 'exact'`, Base USDC, no `assetTransferMethod`, but are
  verified by the Gateway wallet (`extra.verifyingContract`). The standard
  selector read them as EIP-3009 options, so an agent paying a Gateway-only
  seller through the bridge would have funded its delegate EOA and then had
  its header refused: a stranded balance for the sweep. The selector now skips
  an entry whose `extra.verifyingContract` is present and is not its `asset`
  (non-string reads as foreign, fail closed), or whose `extra.name` is
  `GatewayWalletBatched`.
  `Merchant.listed_on` is decided over every catalog row and submission
  the merchant has, in any status and on any chain.
  Perimeter. No payment, signature, settlement, custody or authority change:
  discovery is read-only, the catalog is a discovery surface, and the SDK
  change only narrows which options are ever signed. Enforcement stays the
  caveat enforcers'; the bridge still requires an open budget.
  Tested: SDK selector unit tests (mutation: removing the check fails three);
  discovery unit tests for the Circle query, words, writer, Gateway-only skip
  at index and at probe (mutation: reverting the SDK check fails both); a
  real-Postgres suite for migration 136 (CHECK, backfill, idempotence,
  `down()`), Circle discovery end to end through `serialize` and
  `listMerchants`, the website grouping's four refusals including a host
  outside the claimed site (mutations on
  each SQL guard fail a test, the self-submission clause included).
