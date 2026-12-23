---
owner: "@d-hinders"
status: current
covers:
  - packages/demo-merchant-mcp/src/x402.ts
  - packages/demo-merchant-mcp/src/http.ts
  - packages/demo-merchant-mcp/src/products.ts
  - packages/demo-merchant-mcp/src/cdp.ts
  - packages/merchant-payments/src/cdp.ts
  - packages/paywall-proxy/test-buyer/test-buyer.ts
  - packages/merchant-payments/src/payment-checks.ts
  - packages/merchant-payments/src/cdp-settlement.ts
  - packages/merchant-payments/src/consumed-payment-store.ts
  - packages/merchant-payments/src/settle-once.ts
  - packages/merchant-payments/src/sale-report.ts
  - packages/merchant-payments/src/merchant-reference.ts
  - packages/demo-merchant-mcp/src/sales.ts
  - packages/demo-merchant-mcp/src/kit-discovery.ts
  - packages/sdk/src/merchant-discovery.ts
  - packages/sdk/src/merchant-egress.ts
  - packages/sdk/src/merchant-completion.ts
  - packages/sdk/src/merchant-answer.ts
  - packages/sdk/src/merchant-call-failed.ts
  - packages/sdk/src/settled-call-retry.ts
  - packages/sdk/src/siwx.ts
  - packages/sdk/src/mcp-merchant-transport.ts
  - packages/connect/src/runtime-manifest.ts
  - scripts/release-bump.mjs
  - .github/workflows/publish.yml
  - packages/backend/src/routes/machine-payments.ts
  - packages/backend/src/modules/catalog/http-probe.ts
  - packages/backend/src/routes/merchant-sales.ts
  - packages/backend/src/routes/merchant-sales-reads.ts
  - packages/backend/src/routes/merchant-deposit-addresses.ts
  - packages/demo-merchant-mcp/src/invoice.ts
  - packages/merchant-payments/src/receipt.ts
  - packages/merchant-payments/src/tax-declaration.ts
  - packages/merchant-payments/src/authorization-digest.ts
  - packages/paywall-proxy/src/**
  - packages/paywall-proxy/demo/credits-products.json
  - packages/paywall-proxy/demo/credits-api.mjs
  - packages/backend/src/modules/accounting/receipt-statement.ts
  - packages/backend/src/modules/accounting/receipt-underlag.ts
  - packages/backend/src/modules/mpp/merchant-receipt.ts
  - packages/sdk/src/x402.ts
  - packages/signer/src/siwx.ts
  - packages/mcp-server/src/tools/support/mcp-context.ts
  - packages/mcp-server/src/tools/plain-http-x402.ts
last-verified: "2026-12-21"
---

# Merchant kit: design

This is the design the paywall proxy (#4893) and Haven's sales ingest (#4897)
are both built from, so the two sides agree before either is coded. It is part
of epic [#4884](https://github.com/d-hinders/Haven-AI/issues/4884). It settles
every decision the proxy's builder would otherwise have to guess, and it names
the two new workspace packages.

The kit lets a merchant that sells an HTTP API accept x402 payments by taking
this repository, filling in a products file and a few settings, without
changing their own code and without a Stripe account. The money lands in the
merchant's own Haven account. Haven is never in the payment path and never
holds the merchant's upstream API key.

## 1. The four parts, and which are required

| Part | What it is | Required | Built in |
|---|---|---|---|
| Paywall proxy | A standalone reverse proxy. It answers an unpaid call with an x402 challenge, has the payment verified and settled by a facilitator, then forwards the call upstream with the merchant's API key. | Yes | #4893 |
| Products file | One file mapping a route or model to a fixed price (x402 `exact`), with an optional output-token cap and a description. | Yes | #4893 |
| Discovery document | A public, machine-readable list of the products, served by the proxy, which agents, directories and Haven read. | Yes | #4891 |
| Sales reporter | After each settled call the proxy sends a small record to Haven. The reporter itself is the shared core's (`sale-report`, #4950); #4898 wires it into the proxy. | Yes for the pilot; optional for a merchant that only wants to accept payments | #4950 (core), #4898 (proxy) |

Three parts are required to accept a payment: the proxy, the products file and
the discovery document. The sales reporter is required for the pilot, because
the pilot's point is Haven's sales ingest, and for any merchant that wants the
sale to appear on Haven's Sales page. A merchant that only wants to accept
payments can run the proxy without the sales settings; the proxy then logs
`sales_reporting: "off (no HAVEN_MERCHANT_KEY)"` at startup and sends nothing.
With the key set the `started` line says `not verified`, and what Haven says
about the key follows as a `sales_key` line (section 12, #5153).

The shared payment core (#4890) is not a part the merchant fills in. It is a
dependency of the proxy, and the demo merchant uses the same core.

### Selling without the kit

The merchant kit is one way to sell through Haven, not the only one. A **seller**
is whatever asks buyers to pay into the Sales account and reports each sale to
Haven: the merchant kit, or the merchant's own MCP server or HTTP API. A seller
that is not the kit does two things.

**1. Post the sale record (§5) with a Sales key.** The record is built by hand,
because the reporter in `@haven_ai/merchant-payments` is private and not
published. It is JSON, `POST`ed to `POST /merchant/sales` with
`Authorization: Bearer <Sales key>` and `Content-Type: application/json`. The
required fields are `tx_hash`, `chain`, `product_id`, `amount`, `payer` and
`merchant_reference`; `version` is optional and absent means `1` (the spec's
`MerchantSaleRecord`), so a record sends `1` explicitly; `product_name` is
optional. `product_id` is the
seller's own product id — Haven stores it and does not interpret it. When a VAT
rule applies, the record also carries `receipt_number` and `vat_treatment`.
`merchant_reference` is the seller's own reference, a `sale_<ULID>` generated
once per payment and kept, so a retried call or a resent record carries the same
one. The Sales key is created on Sales → Setup → Sales keys; it is receive-only
and cannot move money, sign, or change signers, budgets or agents
([`docs/security/merchant-key-limits.md`](../security/merchant-key-limits.md)).

**2. Optionally serve the reduced version 1 product list (§4).** A seller that
wants the Sales page's Products tab to name its products serves a version 1
discovery document at `/.well-known/x402` on its public address, as the demo
merchant does since #4987. The document names the Sales account as `pay_to` and
the network, and lists the products with atomic USDC prices. Haven reads it on a
schedule and never sends anything to it; a seller that serves nothing keeps
working, and its sales show the product name the record carries.

Neither step needs the kit, and neither is a public developer page: this section
is the architecture's account of what any seller does.

A worked example of both steps — the `402` answer and the `POST /merchant/sales`
request, with the answers to expect, and for an MCP server the tool-result
challenge and a runnable paid server — is
[`docs/product/selling-with-your-own-server.md`](../product/selling-with-your-own-server.md).

## 2. The two new packages

Both are workspace-private packages in this repository. Neither is published
to npm for the pilot (owner decision of 2026-11-16, recorded under *Owner decisions*
on epic [#4884](https://github.com/d-hinders/Haven-AI/issues/4884): licence and distribution are decided after the first pilot). The
paywall proxy is also published as a container image,
`ghcr.io/d-hinders/haven-paywall-proxy` (#5007): that is how a merchant runs
it, with no clone or build. Its README's Quickstart is the merchant's path
(#5009).

| Package | Directory | What it holds |
|---|---|---|
| `@haven_ai/merchant-payments` | `packages/merchant-payments/` | The shared payment core from #4890: the receipt builder and the buyer's tax-declaration check (section 11), the Coinbase facilitator client and its timeout and credentials handling, the checks made before a payment is sent for verification, the chain recovery that reads the chain when the facilitator's answer is lost, the settle-exactly-once coordinator, the consumed-payment store interface in section 6 with an in-memory implementation (the demo merchant's), and the sale reporter and the `merchant_reference` generator of section 5 (#4950). |
| `@haven_ai/paywall-proxy` | `packages/paywall-proxy/` | The proxy from #4893: the products file reader, the challenge, the settlement call into the core, the persistent consumed-payment store, the upstream forwarder, and the sales outbox that wires in the core's reporter (#4898). |

Both are `private: true` and pin internal dependencies as `"*"`, as
`lint:workspace-pins` requires. The core is the code that lived in
`packages/demo-merchant-mcp/src/cdp.ts` and the Coinbase path in
`packages/demo-merchant-mcp/src/x402.ts`, moved without changing the demo
merchant's behaviour (#4890); the demo merchant now calls it. It takes the chain id, the USDC address
and the USDC signing domain as parameters; it reads no environment variable and
has no default chain (#4890). The proxy's chain table supplies those values
from its one network setting.

The core does not live in the SDK. The SDK ships to buyers, and merchant-side
code in it would ship merchant code to buyers. The demo merchant imports the
core from `packages/merchant-payments/` and keeps its own chain table, its own
products and its own self-settlement path.

### What publishing would involve, later

The repository publishes five packages today: `@haven_ai/sdk`,
`@haven_ai/signer`, `@haven_ai/mcp`, `@haven_ai/connect` and `@haven_ai/cli`.
Publishing the two new packages would mean, at minimum:

- adding them to `PUBLISHED_PACKAGES` in `scripts/release-bump.mjs`, so the
  lockstep version bump, the cross-package pins and the ordered rebuild cover
  them;
- adding them to the package list and the build order in
  `.github/workflows/publish.yml`, and to the dev-channel snapshot job that
  publishes `0.0.0-dev.*` versions under the `dev` dist-tag;
- deciding whether `packages/connect/src/runtime-manifest.ts` needs to name
  them (it pins `sdkVersion` and `signerVersion`; connect does not depend on
  either new package, so it would not);
- a licence decision for the kit. The repository is public with no root
  `LICENSE` file (the five published packages declare `MIT` in their own
  `package.json`), so the kit packages would need a licence, a `repository`
  block and a distribution decision, which epic #4884 defers to after the
  pilot.

None of that is in scope for the pilot. The document records it so the
decision is not rediscovered later.

## 3. The products file

The products file is JSON, read from the path in `PRODUCTS_FILE`. JSON rather
than YAML because the proxy already runs on Node and needs no new parser, and
because a JSON Schema can validate it at startup. The proxy refuses to start
when the file is missing, is not valid JSON, or fails validation.

A sale may also be received at a **registered Stripe deposit address** (#4952;
dev and Stripe sandbox only, enforced per Sales account by #5028: the registry
is open only when the Sales account's chain is a testnet, and every registry
route answers 403 `DEPOSIT_ADDRESSES_TESTNET_ONLY` otherwise). The owner
registers the address on the dashboard
(`/merchant-deposit-addresses`, owner session, never the key) and Haven labels
it "registered by you, not verified by Haven". The record does not change: it
gains no field and no version. When the transaction pays the key's account
nothing, Haven reads its USDC legs to the account's registered addresses, and
accepts the sale only when a leg went to an address registered to the account
and active at the leg's block time (when legs go to several registered
addresses, only those to the first one by log index count, so the row's address
and amount agree). On a Sales account whose chain is not a testnet the registry
is treated as empty, so a transfer into a registered address is answered
exactly as a hash that paid nobody. The sale is stored with `held_by: stripe`
and the address from the registry, never from the record; it writes no
`inbound_transfers` row, counts in no Haven balance, and the reads mark it
("Received in Stripe"). It counts in revenue (#4981): a sale is a sale wherever
the money landed, and the summary splits the figure by where it was received. Every other case, including an address registered
to another account, answers `no_payment_to_account` exactly as a hash that paid
nobody.

### Shape

```json
{
  "version": 1,
  "products": [
    {
      "id": "opper-gpt-6-sol-1k",
      "name": "Opper GPT-6 Sol, 1,000 output tokens",
      "route": "POST /v3/compat/chat/completions",
      "model": "openai/gpt-6-sol",
      "price": "10000",
      "output_token_cap": 1000,
      "description": "One chat completion on openai/gpt-6-sol, up to 1,000 output tokens."
    }
  ],
  "free_routes": [
    { "route": "GET /v1/status" },
    { "route": "GET /v1/docs", "upstream": "public", "rate_per_minute": 30 }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `version` | Yes | The products-file schema version. `1` is the only version. An unknown version refuses startup. |
| `products[].id` | Yes | Stable, unique, lower-case identifier. It is the `product_id` in the sale record and the key the discovery document lists. |
| `products[].name` | No | Human name. When present it is the sale record's `product_name`; when absent the proxy sends the `id`. Part of the receipt line (section 11), so it is under the same character rule as `description`. |
| `products[].route` | Yes | `METHOD /path`, matched against the request's method and path after the proxy's base path. A product is selected by its route. A whole segment written `{name}` is a path parameter, so one product can sell a family of paths such as `GET /v1/items/{id}` (section 3, *Path parameters*, #5129); a route with no brace is matched exactly, as before. A `*` in the path is refused when the file is loaded, and a `GET` route served at one of the proxy's own paths is refused when the file and the base path are both known (*Refused routes*, #5149). The discovery document lists it with the base path in front, so the listed route is the one a buyer calls (#5034). |
| `products[].model` | No | When present, the request body's `model` must equal it, or the request is refused before settlement. This is how an inference product is pinned to one model. |
| `products[].price` | Yes | The price in whole atomic USDC units, as a decimal string. USDC has 6 decimals, so `"10000"` is $0.01. Never a float and never a dollar string: a JSON number is refused, because a float cannot represent every atomic amount exactly. |
| `products[].output_token_cap` | No | The maximum output tokens one purchase buys. Required for an inference product; absent for a product that is not token-priced. |
| `products[].description` | Yes | Shown in the 402 challenge and in the discovery document. The receipt line is composed from it and the name (section 11), and **the composed line is at most 300 characters** with no character Haven's receipt reader refuses: the reader reads at most 300 and refuses the whole receipt otherwise. The description alone is therefore well inside the 500 Coinbase's facilitator allows at verify and settle (section 4). The proxy refuses a products file that breaks either rule at startup, naming the product. |
| `products[].input_example` | No | An example request body for this product, carried into the challenge's directory block when listing is on (section 4). It must pass the proxy's own checks (the route, `model`, a settable cap, and its `input_schema`, checked at startup), because a directory probes the route with it. Without it a directory can list the product but an agent cannot build a valid call from the listing. |
| `products[].input_schema` | No | A JSON Schema (draft 2020-12) the request body must pass before the proxy quotes or settles (#4988), also carried into the same block. See *The input schema* below. |
| `products[].output_example` | No | An example response body, for the same block. |
| `products[].output_schema` | No | A JSON object describing the shape of the answer (#4990). Carried into the discovery document only: it is served, never enforced. A value that is not a JSON object is refused at startup, naming the product. |
| `products[].path_parameters` | No | What each path parameter's value may be, by parameter name (#5155, section 3, *Path parameters*). Each entry is either `{ "allowed": ["…"] }` or `{ "pattern": "…" }`. A declaration for a parameter the route does not have, an empty list, and a pattern the language does not support refuse startup, naming the product. |
| `products[].upstream` | No | The name of the upstream this product is forwarded to (section 7, *Named upstreams*, #5126). Absent: `default`, the unprefixed `UPSTREAM_*` settings. A name the deployment does not configure refuses startup, `check` and `report-sale` alike, naming the product and the upstream. It is the merchant's private wiring and is never served in the discovery document. |
| `products[].sell_check` | No | A `GET` route on this product's own upstream that the proxy calls before it asks for payment, with the request's path parameters and nothing else, and which answers `sell` or refuses (#5184, section 3, *The pre-payment check*). Every parameter it names must be one the product's route has. A route that is not a `GET`, a parameter the route does not have, and a check route that a sold or free route can match refuse startup, naming the product. It is the merchant's private wiring and is never served in the discovery document. |
| `free_routes[]` | No | Routes the proxy forwards **without** a payment (#5130, section 3, *Free routes*). Each entry names its `route` and, optionally, its `upstream`, `rate_per_minute` and `path_parameters`. A route that is neither a product nor a listed free route is still answered 404. |
| `free_routes[].route` | Yes | `METHOD /path`, with the same grammar and the same `{name}` path parameters as a product's route. Matched as one set with the products: a route that is both, or two templates that can match the same path with one method, refuse startup and name both. |
| `free_routes[].upstream` | No | The name of the upstream this free route is forwarded to. Absent: `default`. A name the deployment does not configure refuses startup and `check`, naming the route. A free route with a `{name}` parameter may not name an upstream whose auth is not `none`. Never served in the discovery document. |
| `free_routes[].rate_per_minute` | No | At most this many forwards to the upstream in any 60 seconds for this route, across all callers, with no burst above it. A whole number from 1 to 100000. Default `60`. |
| `free_routes[].path_parameters` | No | The same declaration as `products[].path_parameters`, for a free route's parameter (#5155). |

### The input schema

When a product has an `input_schema`, the proxy checks every request body
against it **before** it answers with a challenge and again on a paid request
before any facilitator call, so a body the product cannot serve is never
settled (#4988). The check is on the body as the buyer sent it: after the
product is picked by `model`, and before the output-token cap is set on it.

- **What is checked.** The body must parse as JSON and pass the schema. The
  Content-Type must be `application/json` or an `application/…+json` type, or absent: a body
  that parses is accepted with no Content-Type, because agents often omit it.
  Any other Content-Type, `text/plain` included, is refused. A failure is a 400
  `invalid_request_body` (section 8) with no challenge, paid or not, unless
  the payment is already recorded: then section 8's *For a known key* answers
  (a settled payment gets 200 `bad_request_after_settlement`).
- **The dialect.** JSON Schema draft 2020-12, through Ajv. A `$schema` naming
  another dialect is refused. `format` is an annotation, not a check, as
  2020-12 has it by default. An unknown keyword is refused rather than
  ignored, so a misspelt rule cannot pass silently.
- **Checked at load.** A schema the validator cannot compile fails startup
  with the product named, like every other products-file error. So does a
  `$ref` or `$dynamicRef` that does not start with `#`: loading a schema never
  makes a network call. A product on a `GET` or `DELETE` route cannot carry
  `input_schema`, because those requests have no body. An `input_example`, when
  present, must pass the product's `input_schema`.
- **Without a schema** nothing changes: the `model` and cap checks run where
  they apply, and otherwise the body is forwarded as it is. The proxy cannot
  refuse a body it has no schema for, so without one a buyer can pay for a call
  the upstream then refuses.

The network is one setting of the deployment, not a field per product. The
proxy reads `NETWORK` as a CAIP-2 identifier (`eip155:84532` for Base Sepolia)
and derives the USDC address and the EIP-712 domain from its chain table.
`eip155:8453` (Base mainnet) stays in that table — its chain id and USDC
address are pinned to core's registry — but the kit refuses it at startup (#5061).
The regulatory review in #4888 was decided on 2026-12-21 and does not lift the
refusal; removing it is a separate go-live step by the owner. A products file that names a network is refused at
startup, so a product cannot be priced on one chain and settled on another.
The proxy also refuses to start when `NETWORK`, `PAY_TO` or `OPERATOR_NAME` is
missing, so a deployment cannot come up without a network, a receiving address
or an operator.

Two products may share a route when they differ by `model`; the proxy selects
the product whose `model` matches the body. Two products with the same route
and the same model are refused at startup, because the price would be
ambiguous.

### The pre-payment check (#5184)

A product may name a check the proxy makes against the product's own upstream
**before** it asks for payment, so a buyer is not charged for a call the
merchant would refuse: a target that does not exist, or a product this target
may not buy. It is the field `sell_check`, distinct from `UPSTREAM_CHECK_PATH`
(#5154, the merchant's key probe) and from the `check` command (the pre-flight).

```json
{
  "id": "credits-small",
  "route": "POST /v1/accounts/{account}/credits/small",
  "price": "10000",
  "description": "One top-up of 100 credits on the account named in the path.",
  "sell_check": "GET /v1/accounts/{account}/check"
}
```

**What the check sees.** The request's path parameters and nothing else: not the
body and not the query. The proxy sends a `GET` to the check route on the
product's own upstream, with each `{name}` filled from the request's path, the
merchant's key as a forward carries it, and no buyer header at all. A product
whose target is named in the body or the query cannot use the check: it keeps
`input_schema` as its only guard.

**What the check answers.** The body, with surrounding whitespace removed, must
be exactly `sell`. Anything else refuses, and the mapping to the closed set of
codes (owner decision 6) is the proxy's own:

| The check's answer | Code | Meaning |
|---|---|---|
| `200`, body exactly `sell` | — | the sale proceeds |
| `200`, any other body (`refuse`, an unknown value, one that does not parse) | `not_allowed` | the merchant answered and did not say sell |
| `404` | `not_found` | the check route's own answer for a target that does not exist |
| any other status, a timeout, a network error, a body over 4 KiB | `unavailable` | the merchant could not answer |

The upstream's own words never reach the caller, and neither does a value the
buyer sent: the answer carries one code from that set.

**Where it decides.** Wherever `input_schema` decides: on the unpaid request,
before the challenge; on a payment the proxy has not seen before it is verified;
and on a settled payment that is forwarded again. The last matters because the
check's answer can change between the sale and the retry, and because a payment
recorded before the path was kept (#5197; section 3, *Path parameters*) has no
path and can arrive on a path it was not checked for. On the re-forward it runs
after the payer's proof and the path comparison and before the upstream slot,
so a request that will not forward costs no check call and the check never
holds one of the 32 slots a paid forward uses; a refusal does not retire the
nonce, so the same proof forwards once the check accepts. A check that times out
or errors refuses the sale (owner decision 3), so nothing settles and nothing is
forwarded without a `sell` from the check made for that request.

**The invariant, and the residual.** No settlement, and no forward, without a
`sell` from the check made for that request. The target can change between the
check and the forward, and that is accepted. So is the fact that an unpaid
caller learns from the code whether a target exists and whether it may buy,
without paying (owner decision 8): the rate limit is the only bound, and a
merchant must not declare a check on a product where the existence of a target
is itself private.

**Startup rules.** The check route is a `GET` (the proxy sends it no body, and a
check must not have a side effect); every parameter it names must be one the
product's route has; and it must not be a route the proxy serves. "Also" is
judged by the proxy's own route matching, parameters included, not by comparing
the two strings: a check route that a sold or free template can match refuses
startup, naming the product, because the proxy would answer it instead of
calling it.

**The bounds.** Section 7, *The check's limits*.

### Path parameters (#5129)

A route can sell a family of paths instead of one. A parameter is a whole
segment written `{name}`, where `name` matches `[A-Za-z_][A-Za-z0-9_]*`, so
`GET /v1/items/{id}` sells `GET /v1/items/123`. A brace anywhere else refuses
startup, naming the product: an unclosed or stray brace, an empty name, a
parameter that is only part of a segment (`/items/x{id}`), and the same name
twice in one route. There is no way to write a literal brace. The check lives in
the products-file load, so `haven-paywall-proxy check` refuses the same file.

A parameter matches exactly one non-empty path segment, so `GET /v1/items`,
`GET /v1/items/` and `GET /v1/items/1/extra` are 404 `unknown_route` for
`GET /v1/items/{id}`. For one method, a route without parameters wins over a
route with them: with `GET /v1/items/latest` and `GET /v1/items/{id}` both in
the file, `GET /v1/items/latest` is quoted the literal product's price. The 405
and `OPTIONS` answers count every route that matches the path, literal or not,
so `Allow` lists every method the path is sold with.

Two routes that are the same up to parameter names (`POST /a/{x}` and
`POST /a/{y}`) are one route, so the rule above applies: each product must name
a different `model`. Two different routes with parameters that can match the
same path with the same method (`GET /a/{x}/b` and `GET /a/c/{y}`) refuse
startup and name both products, because the price would be ambiguous.

The proxy refuses, before any challenge and with no upstream call, a parameter
segment that contains an encoded slash or backslash (`%2F`, `%5C`, any case),
does not decode, or decodes to exactly the route's own parameter in braces
(`%7Bid%7D` on `/v1/items/{id}`: the template sent unfilled). Any other value in
braces, such as a GUID written `{…}`, is an ordinary value. The refusal is 400
`invalid_path_parameter` (section 8), with `field: "path"` and a `next`; when the
value is the unfilled parameter, `next` names it. It is answered when no route
without parameters matches the path and the path fits a template in every other
segment, before the method is looked at, so it is the same for every method,
`OPTIONS` included. A segment that is `.` or `..`, encoded or not, never reaches
the matcher: URL parsing removes it, so `/v1/items/%2e%2e/other` arrives as
`/v1/other` and is matched, quoted and forwarded as that path.

**A declaration (#5155).** A route may declare, per parameter, either the values
it allows or a pattern the value must match, under `path_parameters`, keyed by
the parameter's name: `{ "orgnr": { "pattern": "[0-9]{6}-[0-9]{4}" } }` or
`{ "symbol": { "allowed": ["AAPL", "MSFT"] } }`. The declaration is checked
against the value after percent-decoding, which is what the upstream receives,
after the three refusals above. A value that is not allowed is answered 400
`invalid_path_parameter` before any challenge, verify or settle call and with no
upstream call, with `field: "path"`, a `next` that names the parameter and says
what is allowed, and `allowed` or `pattern` carrying the declaration. It is not
answered 402.

The pattern language is a small regular-expression subset: literals, `.`,
`[...]` classes with ranges and `^` negation, `\d \D \w \W \s \S`, `\` escaping,
`*`, `+`, `?`, `{n}`, `{n,m}`, `{n,}`, `(...)` groups and `|` alternation, with
the whole value required to match. The value comes from an unpaid caller, so the
matcher must not backtrack: the pattern is compiled to a Thompson NFA and
simulated as a set of states, so matching is O(len(value) × states), linear in
the value for a fixed pattern, and `states` is bounded at load. A pattern the
language does not support (`^`, `$`, a backreference, lookaround, an unbalanced
bracket, a quantifier with nothing before it, or one above the state limit) is
refused when the products file is loaded, naming the product. The state count is
checked as the pattern is compiled, so a nested repetition is refused rather
than expanded; a pattern whose expansion visits more nodes than the compiler
will visit is refused too.

Startup refuses, naming the product: a declaration for a parameter the route
does not have; an empty `allowed` list; a repeated or slash-containing allowed
value; a pattern the language does not support. Two products on one route (they
differ by `model`) must carry the same declaration, and so must two routes on
one path that differ by method (`GET /items/{id}` and `DELETE /items/{id}`),
because a refused parameter is answered before the method is looked at, so the
declaration has to be the same for every method, `OPTIONS` included. The
comparison is by segment position, so two routes that spell the parameter
differently still compare. A free route's parameter may carry the same
declaration (section 3, *Free routes*).

`path_parameters` is a new field under `version: 1`, so an older image given a
file that carries it refuses startup (it refuses an unknown field); the README
says to upgrade the image first, as it does for `free_routes`.

The refused values are a list, not a promise about the upstream: an upstream
that decodes a path twice or strips `;` parameters can still be steered by a
value the proxy accepts.

An upstream 3xx, or a 4xx other than 401, 402, 403, 407, 408 and 429, is a
delivered call and the payment is used (section 6). With a literal route a 404
from the upstream meant the merchant listed a wrong path; with a parameter it is
the ordinary answer to an unknown id, and the buyer has paid for it. A merchant
whose identifier has a known shape declares it under `path_parameters`, so a
value that cannot be right is refused before the buyer is asked to pay; and a
merchant whose API can say whether a target exists and may buy declares a
`sell_check`, so that answer is asked before the buyer pays too (#5184,
*The pre-payment check*, below).

The buyer's receipt and the sale record name the product, not the concrete path,
and wherever either shows a route it is the route as listed, template included.
The `payment_settled` and `payment_delivered` log lines carry the concrete path,
without the query, so the merchant can see which path a payment bought.

**A settled payment is bound to the path it was first presented on (#5197).**
Owner decisions of 2026-12-20 on the issue. Before this, a payment that settled
on `/v1/items/1` and whose upstream call failed could be presented again with
its proof on `/v1/items/2` and was forwarded there once.

- **What is kept.** `reserve` takes an optional `path` and the record carries it
  as `firstPath`. The proxy passes the request's path after `BASE_PATH`, without
  the query string and with nothing percent-decoded: the value the
  `payment_settled` line logs, and the path that is forwarded. It is written by the reservation because that is the one write the first
  presenter always makes; a settlement can be recorded by a later request (found
  on the chain), which may be on another path. No transition changes it, and a
  second `reserve` for a known key does not rewrite it.
- **Where it is compared.** In the forward with proof only, which is every
  forward other than the reserving request's first. The order there is: the body
  checks, the payer's proof, **the path**, the product's `sell_check`, the
  upstream slot, the nonce's retirement, `beginForwarding`. After the proof, so
  that a request without a valid proof gets `payment_retry_needs_proof` on every
  path alike and only the payer learns that the path differs. Before the check
  and the slot, so that a request that will not forward costs no check call and
  holds no slot.
- **The refusal.** 200 `payment_bound_to_other_path`, with `retry` and the
  challenge. Nothing is forwarded, no forward is used and the nonce is not
  retired, so a proof for the right path over the same nonce still forwards.
  The answer does not carry the recorded path. The log gets a
  `payment_path_refused` line with the key and the product, and neither path.
- **Exact comparison.** Two strings, each the path the URL parser gives for its
  request (dot segments resolved, nothing percent-decoded), compared exactly,
  case included; a path that only extends the recorded one is another path. A different
  percent-encoding of the same value is another path: a buyer retries on the
  URL it paid on. The query string is not part of
  it, since a product is priced by its route and the query is not in the route.
- **A record with no path** is forwarded on any path of its product, as before
  (owner decision 2). That is every payment recorded by an image before this
  one, and every payment recorded while an operator has gone back to such an
  image.
- **"First" is first to this store.** A payment the store does not know (README,
  *What a restore loses*) is reserved by the request that presents it. For a
  version 2 payment that request is on the path the payment's payload names: an
  older check answers a payment the store does not know 402 `payment_mismatch`
  (`field: resource.url`) on any other path, before anything is reserved. The
  payload's resource is not covered by the payer's signature, and a version 1
  payment names none, so that check does not fix the path to anything the payer
  signed; it need not, since where a payment is first presented is the payer's
  choice. The path binding is what holds from the reservation on.
- **The demo merchant is unchanged.** `path` is optional in the core's contract
  and the demo merchant does not pass it; its products have no path parameters.

The states `delivered`, `exhausted` and `forwarding` within its window answer
as before on every path: none of them forwards.

### Refused routes (#5149)

Two things a route may not be, for a product and for a free route alike. Both
were accepted before #5149 and then did something other than what the merchant
wrote.

- **A `*` in the path.** The matcher has no wildcard, so `GET /v1/*` was the
  one literal path `/v1/*`. `readRoute` refuses it, naming the route.
- **A path the proxy answers itself.** The handler answers `GET /healthz` and
  `GET` (and `HEAD`, which no route can have) on `/.well-known/x402` before it
  matches a route, so a `GET` route served there is never reached. With the two
  `HAVEN_LISTING_PROOF` settings it does the same for Haven's domain-proof file
  (#5263), at a path the setting names. A route
  there with another method is reached and is not refused.
  `assertRoutesNotReserved` compares the route's method, and the path it is
  served at, the base path followed by the route's path (and the bare base
  path for the route `/`), with those paths. That needs the settings as well as
  the file: `BASE_PATH=/.well-known` with the route `/x402` collides and the
  file alone cannot show it. So the refusal is made where both are known, in
  `startProxy` (before the store is opened) and `check`'s products line, beside
  the upstream refusals. The route `GET /` under a reserved base path was still
  served at the base path with a trailing slash; it is refused all the same.
  A route with a parameter in that position is not refused,
  because it serves every other value.

### Free routes (#5130)

A merchant whose API has both paid and unpaid routes — a status route, a list
endpoint, documentation — lists the unpaid ones under `free_routes`, so one
proxy can stand in front of the whole API instead of the merchant putting its
own ingress in front of the proxy to split the traffic. The owners decided on
2026-12-04 that the kit forwards unpaid requests on routes the merchant lists
(Daniel: "it should be up to the merchant to decide what should get routed
directly to them without payment"; Antonio: yes), and that a free route may name
an upstream that carries the merchant's key, with three limits (Antonio, after
Daniel accepted the risk and asked for a rate limit or a similar mitigation):
each free route has its own rate across all callers, a free route whose upstream
carries the key has no path parameters, and the README says what the merchant
accepts.

**The shape.** `free_routes` is a new top-level key under `version: 1`, not a
version 2: the file's other keys are unchanged, and an older image given a file
that carries it refuses startup (it refuses an unknown top-level field). Each
entry is `{ "route": "METHOD /path", "upstream"?: name, "rate_per_minute"?: n }`.
There is no wildcard and no "forward everything else" setting: a path that is
neither a product nor a listed free route is still answered 404. A free route
goes through the same two refusals as a product's route (*Refused routes*,
#5149). The example products file lists no free route, so a merchant who copies
it and edits only the products forwards nothing unpaid.

**Matching as one set.** Free routes and products go through the same matcher
(section 3, *Path parameters*). A free route and a product on the same method and
path, or that are the same route up to parameter names, or two templates that can
match the same path with the same method, refuse startup and name both. A literal
wins over a template whichever of the two is free: a free `GET /v1/items/latest`
beside a paid `GET /v1/items/{id}` is allowed, and it is the merchant's choice
(owner decision 1). A free `GET /v1/items` beside a paid `POST /v1/items` is
allowed, and the 405 answer's `Allow` header lists both methods.

**The upstream.** A free route's upstream is resolved and checked like a
product's: an unknown name refuses startup and fails `check`, never the first
request. A free route with a `{name}` parameter may not name an upstream whose
auth is not `none`: startup refuses it and `check` fails, naming the route.
Otherwise anyone could walk through ids in the path with the merchant's key and
pay nothing. Ids carried in the query string or the request body are not covered
(the README says so). A free route on an upstream whose auth is `none` may carry
parameters, with the same rules for refused values as a product.

**The limits.** Free forwards have their own limits, separate from the
per-address unpaid limit and from the 32 upstream slots (section 7): a
per-address rate and concurrency, a global cap on free forwards in flight that
never queues with paid calls, and a per-route rate across all callers. A free
request counts against them whether or not it carries a payment header. The
order is the per-address limits, then the route's rate, then the in-flight cap;
a request refused by an earlier limit takes nothing from a later one. The
route's rate is the one number that bounds what anonymous callers can spend on
the merchant's upstream: the per-address rate does not bound a caller with many
addresses, and the in-flight cap bounds concurrency, not volume. The count is in
memory, for the one process the kit runs as; a restart resets it.

**What a free call does.** It makes no verify, settle or chain call, writes
nothing to the consumed-payment store, sends no sale record and issues no
receipt. Its answer is the upstream's own status and body, with the same
response-header strip, 5 MiB cap and deadline as a paid call, and never the paid
wrapper. A text body and the header values go through the proxy's secret
redaction. One exception: an upstream 401, 402 or 403 on a free call is answered
by the proxy itself, with 502 `free_upstream_auth_refused`, no upstream body or
headers, and a log line — on a keyed upstream those statuses mean the merchant's
key was refused, and an anonymous caller is not told so in the upstream's words.
An upstream 402 is never passed on as a payment challenge. An upstream 407 is
not observable through the proxy's HTTP client (the Fetch standard turns a 407
into a network error), so it is answered as a failed call, 502
`free_upstream_failed`, with no upstream body either.

**What the merchant accepts.** Anyone who finds the route gets whatever the
upstream returns to the merchant's own key, up to the limits; an upstream route
that echoes request headers can hand the key to the caller (the redaction
replaces only the key written out in full, not an encoded or partial copy); and
a call that is free at the proxy can still be billed to the merchant's account
by the upstream. Anyone can keep a free route at its rate and so deny it to
every other caller, and with it any paid flow that depends on the free call. The
merchant chooses which routes to expose; the proxy does not judge whether a
route is safe to give away. The README states all of this in a section a
merchant reads before listing a free route, and names the alternative that needs
no free route: a product at a small price (the products file accepts a price as
low as 1 atomic unit; no payment that small has been settled in a test).

**The discovery document** lists free routes apart from the products, with the
base path in front, and omits the field when there are none (section 4). There
is no switch to leave a free route out of the document.

**Haven's own tools.** `haven_quote_x402` and `haven_pay_x402_quote` expect a
402 challenge. A free route answers 200 with the upstream's body, so a quote or
pay call on it fails with `API_ERROR` (the SDK's `X402UnexpectedStatusError`,
carrying the status). A buyer's agent calls a free route directly, as a plain
HTTP request, and not through the payment tools; the README says so.

## 4. The discovery document

The proxy serves the discovery document at `/.well-known/x402`, the x402
well-known path (RFC 8615), and nowhere else. It does not serve it at
`/.well-known/haven-demo-merchant` and it does not carry an `mcp_url` field.
The SDK probes exactly `/.well-known/haven-demo-merchant` and `/`
(`MERCHANT_DISCOVERY_PATHS` in `packages/sdk/src/merchant-discovery.ts`) and
acts on `mcp_url` for MCP merchants; a kit document at the demo path, or
one carrying `mcp_url`, would be read as an MCP merchant and the SDK would try
to open an MCP session against a plain HTTP proxy. The kit's document is for
agents, directories and Haven to read the products; it carries no MCP endpoint.

`/` is not the discovery document. It is proxied to the upstream like any other
route, or refused when it is not a product route.

### Shape

```json
{
  "version": 1,
  "operator": {
    "name": "Haven",
    "contact": "https://haven.example/merchant-kit"
  },
  "name": "Haven inference demo",
  "description": "Opper inference paid per call on Base Sepolia.",
  "network": "eip155:84532",
  "network_name": "Base Sepolia testnet",
  "testnet": true,
  "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  "asset_symbol": "USDC",
  "asset_decimals": 6,
  "pay_to": "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
  "settlement": {
    "scheme": "exact",
    "facilitator": "coinbase-cdp",
    "methods": ["eip3009"]
  },
  "terms": {
    "one_payment_one_call": true,
    "replay": {
      "code": "payment_already_delivered",
      "statement": "The same payment header does not buy a second call: once the call is delivered, presenting it again answers payment_already_delivered."
    },
    "payment_response": {
      "header": "PAYMENT-RESPONSE",
      "statement": "Every answer after settlement carries a PAYMENT-RESPONSE header with the settlement transaction hash."
    },
    "upstream_answered": {
      "code": "upstream_answered",
      "statement": "A 3xx or 4xx from the upstream is wrapped into a 200 upstream_answered and the payment is used for that call; 401, 402, 403 and 407 are upstream_auth_refused, and 408, 429 and 5xx are failures."
    },
    "on_failure_after_settlement": {
      "code": "upstream_failed_after_settlement",
      "statement": "The payment settled and the call failed: the answer is a 200 upstream_failed_after_settlement with the transaction hash, and the merchant's contact for what happens next is https://haven.example/merchant-kit.",
      "contact": "https://haven.example/merchant-kit"
    }
  },
  "payment": {
    "headers": ["PAYMENT-SIGNATURE", "X-PAYMENT"],
    "preferred_header": "PAYMENT-SIGNATURE",
    "x402_version": 2,
    "spec": "https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md"
  },
  "products": [
    {
      "id": "opper-gpt-6-sol-1k",
      "name": "Opper GPT-6 Sol, 1,000 output tokens",
      "route": "POST /v3/compat/chat/completions",
      "model": "openai/gpt-6-sol",
      "price": "10000",
      "price_usdc": "0.01",
      "output_token_cap": 1000,
      "description": "One chat completion on openai/gpt-6-sol, up to 1,000 output tokens."
    }
  ],
  "free_routes": [{ "route": "GET /v1/status" }],
  "updated": "2026-11-17T00:00:00Z"
}
```

| Field | Required | Meaning |
|---|---|---|
| `version` | Yes | The kit document version. `1` is the only version. |
| `operator.name` | Yes | Who operates the endpoint. A Haven-run demo says `Haven`; a third-party merchant says its own name. The proxy refuses to start without `OPERATOR_NAME` (#4893). |
| `operator.contact` | No | A URL or address a reader can use to reach the operator: `OPERATOR_CONTACT`. |
| `name`, `description` | Yes | Human identification of the endpoint: `ENDPOINT_NAME` and `ENDPOINT_DESCRIPTION`. Both have a default (#5006): the name is `OPERATOR_NAME`, and the description is a sentence built from the products file and the network, for example "Pay-per-call API by `<OPERATOR_NAME>`: 2 products, paid in USDC on Base Sepolia testnet." A set value always wins. |
| `network` | Yes | CAIP-2 identifier. The same value the challenge advertises. |
| `network_name` | Yes | The chain's display name from `chains.ts`: `Base mainnet` or `Base Sepolia testnet`. For a reader that does not know CAIP-2 ids. |
| `testnet` | Yes | Whether that chain is a test network, from `chains.ts`. |
| `asset` | Yes | The USDC contract address on that network. |
| `asset_symbol` | Yes | `USDC`. |
| `asset_decimals` | Yes | `6`. |
| `pay_to` | Yes | The receiving address. One setting of the deployment; every product is paid to it. |
| `settlement.scheme` | Yes | `exact`. The kit does not offer `upto` or `batch-settlement`. |
| `settlement.facilitator` | Yes | `coinbase-cdp`, the only value for the pilot: the #4890 core is Coinbase's client. |
| `settlement.methods` | Yes | `["eip3009"]`. The kit advertises EIP-3009 only; ERC-7710 is later work (#5254). |
| `terms` | Yes | The rules of the sale, stated by the kit and true for every product. See *The rules of the sale* below. |
| `payment` | Yes | How to pay: the accepted headers, the x402 version and the specification. See *How to pay* below. |
| `products[]` | Yes | The products-file objects, with one change: `route` carries the deployment's `BASE_PATH` in front of the path, so it is the absolute path a buyer calls (#5034). A path parameter is listed as the file writes it, `{name}`, and the buyer replaces it with a value (#5129). The other fields are as the products file spells them: `id`, `name`, `model`, `price`, `price_usdc`, `output_token_cap`, `description`, and the optional `input_example`, `input_schema`, `output_example` and `output_schema`. |
| `products[].price_usdc` | Yes | The same price as a decimal USDC string with no trailing zeros: `"0.01"` for `"10000"`, `"0.018"` for `"18000"`, `"0.0001"` for `"100"`. `price` stays the atomic string, unchanged. |
| `products[].output_schema` | No | The shape of the answer, when the products file carries one beside `output_example`. Served only, never enforced. |
| `products[].path_parameters` | No | What each path parameter's value may be, by parameter name (#5155), so an agent can check a value before it calls: `{ "allowed": ["…"] }` or `{ "pattern": "…" }` per parameter. Omitted when the route declares nothing, so a document for a route without a declaration is unchanged. |
| `products[].sell_check` | No | Never listed: the check route is the merchant's private wiring, like `upstream` (#5184). A buyer learns a product has a check only by calling it and being refused. |
| `free_routes[]` | No | The routes the proxy forwards without a payment (#5130), listed apart from the products. Each entry is `{ "route": "METHOD /path" }`, with `BASE_PATH` in front, so it is the absolute path a buyer calls. The field is omitted when the products file lists no free route, so a document for a deployment with no free route is unchanged. The upstream is never listed: it is the merchant's private wiring. |
| `free_routes[].path_parameters` | No | The same declaration as `products[].path_parameters`, for a free route's parameter (#5155). Omitted when the route declares nothing. |
| `updated` | No | RFC 3339 timestamp of the last change, for caches. |

Every field #4990 adds is optional for readers: a reader that knows version 1
reads the fields it knows and ignores the rest, and `price` is byte-identical to
what it was.

### The rules of the sale

`terms` is the merchant's own plain statement about its own endpoint, true for
every product (owner decision 1, 2026-11-19). Each entry is a short
machine-readable code plus one sentence, and says only what the handler does:

- `one_payment_one_call: true`.
- `replay.code` is `payment_already_delivered`: the same payment header does not
  buy a second call, and once the call is delivered it answers that code
  (`handler.ts`).
- `payment_response.header` is `PAYMENT-RESPONSE`: every answer after settlement
  carries it with the settlement transaction hash, not only a success
  (`answerSettled`).
- `upstream_answered.code` is `upstream_answered`: a 3xx or 4xx from the upstream
  is wrapped into a 200 and the payment is used. 401, 402, 403 and 407 are
  `upstream_auth_refused`; 408, 429 and 5xx are failures (`forward.ts`).
- `on_failure_after_settlement.code` is `upstream_failed_after_settlement`: the
  payment settled and the call failed, answered as a 200 with the transaction
  hash and the merchant's contact (`operator.contact`, when the merchant set
  one; the statement says the merchant published none when it did not).

`terms` says nothing about retries or the payer-signed `SIGN-IN-WITH-X` proof:
they stayed out until the recourse policy was decided (#4884, owner decision
2, 2026-11-19). A test asserts the absence. The policy was decided for the
pilot on 2026-12-03 (section 13): the merchant refunds by hand, from the list
the kit's `owed` command prints (section 12, #5245). Whether
`terms` should now state it has not been decided.

### How to pay

`payment` tells a wallet that is not Haven's which header to send and where the
payload's shape is specified:

- `headers`: `["PAYMENT-SIGNATURE", "X-PAYMENT"]`, the two the proxy accepts
  (`handler.ts`), with `preferred_header: "PAYMENT-SIGNATURE"`.
- `x402_version: 2`.
- `x402_versions: [2, 1]`, only on a deployment that has turned x402 version 1
  on (#5161, section 8): every version a payment may be made in, preferred
  first. Without the setting the field is absent and the document is unchanged.
- `spec`: the x402 v2 specification,
  <https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md>.
  The payload is x402 v2 `exact`, an EIP-3009 `transferWithAuthorization` signed
  over the `extra` domain in the challenge.

The challenge is unchanged: `extra` carries the USDC signing domain a buyer's
signature is made over, and adding keys there is a compatibility risk for every
x402 client. The discovery document is where the rules live.

### What the document is built from

The document is built from the products file, the deployment's settings, and the
kit's own constants. `terms` and `payment` are constants: they describe what the
handler does for every product and are not products-file content. Everything
else is either a field of the products file or a setting of the deployment —
there is no field the kit invents per product. The one field the deployment
changes is `route`: it carries `BASE_PATH` in front of the products-file path,
so the document lists the path the handler serves (#5034). A path parameter is
listed as the file writes it, `{name}`, and the buyer replaces it with a value
(#5129).

The document starts from the one the demo merchant serves today
(`packages/demo-merchant-mcp/src/http.ts`, built from
`packages/demo-merchant-mcp/src/products.ts`) but is a different shape, not a
superset. It drops the demo's MCP and environment fields (`mcp_url`,
`current_base_url`, `hosted_urls`, `routing`, `environment`, `chain_id`,
`settlement_methods`, `default_settlement_method`, and per product `category`,
`tools`, `settlement_methods`, `default_settlement_method` and the conditional
`qa_fixture`). It keeps the demo's human-decimal `price_usdc` — the same
no-trailing-zero form, `formatUsdc` in the demo's `products.ts` — beside the
atomic `price`, keeps `network`, and adds `version`, `operator`, `asset`,
`pay_to`, `settlement`, `network_name`, `testnet`, `asset_symbol`,
`asset_decimals`, `terms`, `payment`, and per product `route`, `description` and
the optional `output_schema`. The demo merchant keeps serving its own document,
unchanged, at its own paths.

### The demo merchant's reduced kit document (#4987)

The demo merchant also serves a kit document at `/.well-known/x402`
(`packages/demo-merchant-mcp/src/kit-discovery.ts`), so the merchant-services
demo can fill a Sales account's Products tab: Haven reads a seller's products
from that path and no other (#4899). It is a **reduced** version 1 document:
`version`, `operator.name`, `name`, `network`, `asset`, `pay_to`, and per
product `id`, `name`, `description` and atomic `price`. It leaves out the
top-level `description`, `settlement` and each product's `route`, which this
table marks required: its products are MCP tools rather than HTTP routes and
do not share one settlement method or facilitator, so `settlement` and `route`
could not be filled truthfully, and Haven's reader does not read the top-level
`description`. Haven's
reader needs only `version`, `network`, `pay_to` and `products`, and a missing
`route` means nothing to it. It carries no `mcp_url`.

It is served only when the demo merchant has a Sales account
(`MERCHANT_SALES_ADDRESS`), which is its `pay_to`; otherwise the path is a 404.
It lists only the products whose sales appear on that Sales account, decided by
the same function the sale reporter uses (`salesAccountRoute` in the demo
merchant's `products.ts`, #5091): every product paid into the Sales account (by
default only Field Notes), and the joke when Stripe recording is on. The joke is paid to the Stripe deposit
address, not to `pay_to`: a kit document has one `pay_to`, and nothing pays
from this document (the SDK never reads this path).

The fields #4990 adds (`price_usdc`, `network_name`, `testnet`, `asset_symbol`,
`asset_decimals`, `terms`, `payment`, per-product `output_schema`) are optional
for readers, so this reduced document does not adopt them. There is no name
clash: the demo's own `/` document already serves a decimal `price_usdc` in the
same no-trailing-zero form (`formatUsdc` in its `products.ts`), so `price_usdc`
here keeps that meaning and format.

### Haven's catalogue reads it too (#5249)

A merchant can list its proxy in Haven's catalogue itself. After the domain
proof, Haven's catalogue probe
(`packages/backend/src/modules/catalog/http-probe.ts`) reads this document from
the submitted hostname and sends one unpaid request to the first product it can
call from the document alone: a `GET` or `POST` route with no path parameter,
and for a `POST` an `input_example` to send as the body. The listing passes
when the answer is a payable 402 on the document's `network` and to its
`pay_to`.

This reader is stricter than the one behind the Products tab. It needs
`version` exactly `1`, `network`, `pay_to`, the boolean `testnet` and
`products`, and refuses a document whose `preview.takes_payment` is `false`. A
listing keeps the product's `id`, `name`, `description`, URL, method and
`input_example`, and the network. It stores no price and no recipient. The
demo merchant's reduced document above has no `testnet` and no `route`, so it
cannot be listed this way.

The kit's part is the domain proof (#5263). Given the URL and the line Haven
hands the merchant (`HAVEN_LISTING_PROOF_URL`, `HAVEN_LISTING_PROOF`), the proxy
serves that line at that path (`packages/paywall-proxy/src/listing-proof.ts`), so
a platform address such as `*.up.railway.app` can be proven without DNS. The
proxy computes and checks nothing: the line is Haven's MAC over one submission
and one hostname. It refuses to start on a malformed value, on one setting
without the other, and on a URL for another host than `PUBLIC_BASE_URL`. A
merchant with its own domain can publish the DNS TXT record instead. Haven looks
for the proof again on every daily visit to a listed address (#5262), so the
settings stay set for as long as the merchant is listed. The rules are in
`docs/operations/catalog-ingestion.md`.

### Fields for Coinbase's directory

Read from Coinbase's pages on 2026-11-17 (neither page shows a last-updated
date):

- <https://docs.cdp.coinbase.com/x402/bazaar> — "Discover services (Bazaar)",
  the buyer-side overview.
- <https://docs.cdp.coinbase.com/x402/seller/get-discovered.md> — "Get
  discovered (Bazaar)", the seller guide.

What those pages say decides where the directory fields go:

- **The directory does not read this document.** Neither page mentions
  `/.well-known/x402` or any other file on the seller's domain. The Bazaar
  reads the endpoint itself: a 402 challenge carrying an `extensions.bazaar`
  block, and a settled paid call through Coinbase's facilitator whose settle
  request carries `paymentPayload.extensions.bazaar` and
  `paymentPayload.resource`. There is no registration form or separate API
  call. Indexing can take up to 15 minutes after the settled call.
- **So the fields go in the challenge, and only when listing is on.** A
  settle that carries `extensions.bazaar` is what indexes a route, and Haven's
  SDK copies the merchant's whole `extensions` object from the challenge into
  the payment payload (`packages/sdk/src/x402.ts`, #2361), which the core
  forwards to Coinbase's settle call. A challenge that always carried the
  block would list every deployment on its first settled call. The deployment
  setting `DIRECTORY_LISTING` is therefore `off` by default; with it `off` the
  challenge carries no `extensions.bazaar`. Haven's demo (#4892) leaves it off:
  the owner decision of 2026-11-17 on [#4884](https://github.com/d-hinders/Haven-AI/issues/4884) keeps the demo unlisted and parks
  listing in #5254.
- With `DIRECTORY_LISTING=on` the proxy builds the block from the products
  file, and this document mirrors the same metadata so every reader sees it:

| Directory field | Where it lives | Kit source |
|---|---|---|
| Route key, `METHOD /path` with a specific method and absolute path | the challenge's `extensions.bazaar` (`method`) and the resource URL | `products[].route`. A templated product lists the route as the file writes it, `{name}` included, with `BASE_PATH` in front — the same rule as the discovery document (#5129). The concrete path is the buyer's, so the merchant cannot list it; a directory that needs one probes the route with `input_example`. |
| `description`, at most 500 characters | the route's challenge; verify and settle reject a longer one | `products[].description`, which the kit already caps at 300 (section 3) |
| `info.input` (an example request body) and its schema | `extensions.bazaar` | `products[].input_example`, `products[].input_schema` |
| `output.example` | `extensions.bazaar` | `products[].output_example` |
| `price` | the challenge's payment requirements | `products[].price` |
| `resource.iconUrl`, a public JPG, JPEG, PNG, WebP or GIF image (not SVG) | the challenge's `resource` object | the deployment's `ICON_URL` setting, also served here as `icon_url` |

The discovery document therefore gains, per product, the optional
`input_example`, `input_schema` and `output_example` of the products file, and
at the top level an optional `icon_url`. They are optional in version 1, so
the version does not change.

The seller guide does not give the full JSON schema of `extensions.bazaar` or
a required-or-optional table. Building the block, and checking it with
Coinbase's validator (`POST https://api.cdp.coinbase.com/platform/v2/x402/validate`
with `{"resource": ..., "method": ...}`, no API key; it checks reachability,
the 402 answer and the block), belongs with listing in #5254. The pilot builds
`DIRECTORY_LISTING=off` only.

One side effect to know when listing is turned on: Haven's SDK reads an
`extensions.bazaar` block as a sign of an MCP merchant
(`packages/sdk/src/mcp-merchant-transport.ts`) and tries an MCP `initialize`
POST first. That POST carries no payment, so the proxy answers it with the
challenge (402) and no `mcp-session-id`, and the SDK falls back cleanly, at the
cost of one extra unpaid request against the per-IP limit. A product with an
`input_schema` and no `model` answers that `initialize` body 400
`invalid_request_body` instead (section 3), unless its schema admits it, and a
product that pins a `model` answers it 400 `model_required`, because the `model`
check runs first; when listing is built
(#5254), that probe must still reach its 402, so this answer needs a decision
there.

Conditions the deployment inherits, from the same pages:

- **A settled call through Coinbase's facilitator is what lists a route.** A
  deployment settling through the x402.org facilitator is not in the Coinbase
  Bazaar; x402.org keeps a separate catalog.
- **Testnet routes surface in the discovery endpoints** once verify and settle
  have run through Coinbase on Base Sepolia, but curation needs live mainnet
  payments, so a Base Sepolia deployment is listed and never curated.
- **A route with no settlement for 30 days lapses** from the listing.
- **Metadata is content-checked.** A description that could read as an
  instruction to an agent gets the route rejected or delisted, so a product
  description states what the call does and nothing else.

Listing a deployment is not part of the kit epic's build (#4884); the fields
exist so a merchant that wants to be listed has nothing to retrofit.

### How an older kit is treated

A document with no `version` is not a kit document: the demo merchant's
own document (at `/` and `/.well-known/haven-demo-merchant`) has none, and it lacks fields version 1 requires, so a reader does
not read it as version 1. A reader that finds a higher version than it knows
reads the fields it knows and ignores unknown fields; it does not refuse the
document. A missing optional field means what the field tables say its
absence means (an absent `output_token_cap` is an uncapped product, an absent
`operator.contact` is no contact, and so on). The discovery document is a catalogue,
not an authority: a reader that cannot understand a product simply does not
offer it.

The sale record is stricter (section 5): Haven refuses a record whose `version`
it does not know, because it cannot know what the fields mean.

## 5. The sale record

After each settled call the merchant sends one sale record to Haven. The record
is JSON, `POST`ed to `POST /merchant/sales` with
`Authorization: Bearer <merchant key>` and `Content-Type: application/json`.

**The record is reporting, never a fulfilment signal (#4888).** Haven's answer
says only whether the sale was stored. A merchant delivers on its own
settlement result and never on Haven's answer, and never withholds because of
it. The proxy sends the record after settlement and does not wait for the
answer before it forwards the call.

**One reporter, two consumers (#4950).** The record is built and sent by the
shared core, `packages/merchant-payments/src/sale-report.ts`:
`buildSaleRecord` makes the record below and `reportSale` posts it with the
retry policy under *Delivery*. It takes the Haven base URL and the key as
arguments and reads no environment variable. `newMerchantReference`
(`merchant-reference.ts`) is the one `sale_<ULID>` generator; the settle-once
coordinator, the proxy and the demo merchant's skip-settle QA hook call it, and no other package defines one.

- **The demo merchant** (#4950) reports the sales of its Sales product,
  `field_notes`, paid into its Haven Sales account, and (#4953, dev and Stripe
  sandbox only) the joke's Stripe-settled sales: a payment its Stripe recorder
  sends, with the `settled_onchain` hash, to be shown as "Received in Stripe"
  against a deposit address the Sales account's owner registered (#4952). The
  registry is open only on a testnet Sales account (#5028), which the demo's
  Base Sepolia account is. The record is the same. Reporting needs
  `MERCHANT_SALES_KEY` and the existing
  `MERCHANT_HAVEN_BASE_URL`; `MERCHANT_SALES_ADDRESS` concerns `field_notes`
  only. The demo merchant README says how it holds what is in flight.
- **The paywall proxy** (#4898) will report every settled call with
  `HAVEN_MERCHANT_KEY`. The reporter takes Haven's API **origin** and appends
  `/merchant/sales` itself (`saleReportUrl`), so #4898 passes the origin, not
  the full route URL, whatever its setting is named.

The route and the merchant key (the Sales key) are Haven's (#4897); a
consumer only needs the URL and the key. The key's limits — what it can and cannot do, the accepted
residual, and how revocation works — are documented for merchants in
[`docs/security/merchant-key-limits.md`](../security/merchant-key-limits.md);
the kit README links there.

The owner reads the sales back through five owner-session routes (#4897), never
through the key: `GET /merchant-sales/summary` (the totals, and the breakdowns
by product, day and payer, for a UTC period), `GET /merchant-sales/payments`
(one row per transaction, newest first, keyset-paged, with the `total` of the
filter set), `GET /merchant-sales/facets` (every product and payer of the
period, unfiltered, for the filter menus; #4959), `GET
/merchant-sales/payments/:txHash` (one payment with its transfer legs) and
`DELETE /merchant-sales/payments/:txHash/record` (the owner clears a wrong
record: the record is deleted, the payment stays with no product, and a new
record for it is accepted). Every figure is computed from the indexed transfers
into the account, with zero-value transfers and transfers from the owner's own
addresses left out (the `own_moves` figure counts transactions paid only from them, the
same rows the list marks as own moves); a sale counts once with the amount Haven read, and a payment
with no record counts as revenue without a product. Each payer is a contact, one
of the owner's own addresses or a wallet; a read never says that a wallet
belongs to another Haven user or agent.

The summary and the list take the same filters (#4959), each repeatable:
`kind` (`sale`, `no_product`, `own_move`), `product_id` (sales only), `payer`
(an address; a payment from several payers matches when any of its transfers
is from it, and stays unattributed in `by_payer`) and `q`, a search of at least
2 characters. Both read one filtered relation, so for a filter set the summary's
figures agree with the list's rows. Stripe-held sales are in `revenue_raw`,
`sales` and the breakdowns; `revenue_in_account_raw`, `received_in_stripe` and
`by_day[].in_stripe_raw` carry the split under the same filters, and a
several-payer Stripe sale is `unattributed`. The search
matches a payer by the name the read shows, which comes only from the owner's
own contacts, accounts and agents, so another Haven user's name never matches.
It also matches a product by its label or id, the receipt number by substring,
and an address by prefix (`0x` and at least four hex digits). It does not search
the merchant's reference. The term is resolved to addresses and product ids
before the query runs, so paging stays exact. Each `by_payer` entry carries
`last_paid_at`, the payer's newest revenue payment in the period. Each `by_day`
row splits its sales by the products `by_product` names (the rest in
`other_products_raw`) and carries `without_product_raw`.

The summary, the payments page and the single-payment read each also carry
`usdc_rates` (#4963): today's USDC price in USD, EUR and SEK, so the page can show
the USDC figures in the owner's display currency. It is the registry's settlement
token for the account's chain, read once per answer (in parallel with the database
reads), `null` in a single currency with no usable quote, `null` as a whole when the
price read failed or Sales is off, and on the page's own level or the detail's
own branch, never on each row. It is a display rate at today's price: it books
nothing and the figures stay atomic USDC.

### Shape

```json
{
  "version": 1,
  "tx_hash": "0x9f2c4b1e7a3d5c8f0e6b2a4d7c9e1f3a5b7d9c0e2f4a6b8d0c2e4f6a8b0d2c4e",
  "chain": "eip155:84532",
  "product_id": "opper-gpt-6-sol-1k",
  "product_name": "Opper GPT-6 Sol, 1,000 output tokens",
  "amount": "10000",
  "payer": "0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a",
  "merchant_reference": "sale_01JB8Z3K4M5N6P7Q8R9S0T1V2W",
  "receipt_number": "FAK-5552735618149454",
  "vat_treatment": "SE_25"
}
```

| Field | Required | Meaning |
|---|---|---|
| `version` | Yes | The sale-record schema version. `1` is the only version. A record with an unknown version is refused by Haven with an answer that says so (#4897). A record with no `version` is read as version 1. |
| `tx_hash` | Yes | The settlement transaction hash, `0x`-prefixed, lower-case. It is the key Haven reads the chain with. |
| `chain` | Yes | CAIP-2 identifier of the chain the transaction is on. The same value as the discovery document's `network`. |
| `product_id` | Yes | The product's `id` from the products file. |
| `product_name` | No | The product's `name` when the products file has one; otherwise the proxy sends the `id`. |
| `amount` | Yes | The settled amount in whole atomic USDC units, as a decimal string. It must equal the product's `price`. |
| `payer` | Yes | The address that paid. For an EIP-3009 payment from a Haven agent this is the agent's delegate address, not the Haven account; for an ERC-7710 payment it is the agent's delegate smart account (see below). Haven checks its shape and does not store it: the Sales page's payer is the sender of the on-chain transfer (#5088). |
| `merchant_reference` | Yes | The merchant's own reference for the sale. A ULID generated once per payment (`sale_<ulid>`, `newMerchantReference` in the core) when the payment is reserved, kept in the consumed-payment store (section 6) and, on the demo merchant, on the settled payment (`SettledPayment.merchantReference`), sent, and logged. A payment has one reference however often its call is retried or its record resent. Haven stores it and does not interpret it. |
| `receipt_number` | When a VAT rule is configured | The number the payment's receipt carries (section 11), derived from `tx_hash`, so it is known at settlement whether or not the call later delivers. It lets the merchant find the sale on Haven from the receipt and the other way round. Absent when the deployment has no VAT rule and so issues no receipts. |
| `vat_treatment` | When a VAT rule is configured | The VAT treatment for this payment, `SE_25` or `REVERSE_CHARGE`, decided at settlement from the rule and the request's declaration (section 11). Absent with `receipt_number`. |

### The payer address

For an EIP-3009 payment from a Haven agent, `payer` is the agent's delegate
address, not the Haven account. The funding leg moves USDC from the Haven smart
account to the agent's delegate address; the delegate then signs the EIP-3009
authorization that the merchant settles. The on-chain transfer into the
merchant is therefore from the delegate, and the delegate is the address the
proxy reads from the payment payload's `from` field and writes into the record.
The Haven account never appears in the transfer and must not appear in the
record.

For an **ERC-7710** payment (the demo merchant's behaviour today, the kit's
after #5254; the kit itself advertises EIP-3009 only) the merchant redeems a
chain of delegations and the USDC moves **from the buyer's Haven account**
straight to the merchant. The merchant's own record and receipt name the
agent's **delegate smart account** as `payer` — the settlement child's
delegator (`agent_delegate_account` on the receipt; `party-model.ts`) — which
is neither the account the money left nor the delegate key.

Haven checks the record's `payer` for shape and does not store it (#5088,
owner decision 2). The Sales page's payer is the sender of the on-chain USDC
transfer: the delegate key on EIP-3009, the Haven account on ERC-7710. So one
buyer that pays by both schemes shows as two payers, each a **Wallet** unless
it is one of the merchant's own contacts, accounts or agents; the page says
that one buyer can appear as more than one wallet, and never that two rows are
the same buyer or that a payer uses Haven (#5088 owner decision 1; owner decision 2 on #4894).

For a buyer that is not a Haven agent, `payer` is whatever address signed the
authorization. The proxy does not guess an identity from it.

### What Haven checks, and what it takes on the merchant's word

Haven reads the transaction itself and stores the sale only when it finds a
USDC transfer into the merchant key's account (#4897). The split is:

| Field | Checked against the chain | Taken on the merchant's word |
|---|---|---|
| `tx_hash` | Yes: it is the lookup key, and the transaction must exist on `chain`. | |
| `chain` | Yes: the transaction must be on that chain. | |
| `amount` | Haven stores what the chain read gives (#4897 defines how several transfers in one transaction are summed); the record's value is not used. | |
| `payer` | Haven stores the sender or senders the chain read gives (#4897 defines several payers); the record's value is not used. | |
| asset and time | Yes: the transfer must be USDC, and its time comes from the chain. | |
| `product_id` | | Yes. Nothing on-chain names a product. |
| `product_name` | | Yes. Display only. |
| `merchant_reference` | | Yes. Stored, not interpreted. |
| `receipt_number` | | Yes. Haven can recompute it from `tx_hash` but stores what the merchant sent. |
| `vat_treatment` | | Yes. The merchant decides its own tax treatment; Haven records what it states. |
| `version` | | Shape-checked only; an unknown version is refused. |

A record whose hash paid a different Haven account gets the same answer as a
hash that paid nobody, so a merchant key cannot be used to test whether a hash
paid another account (#4897).

### The route and its answers

`POST /merchant/sales`, authenticated by the merchant key alone (the account is
the key's, never the record's), limited to 120 requests a minute per key, whichever header carries it. The
body is the record above, with no other field. Every answer below is documented
in Haven's OpenAPI spec, and a refusal carries `error` and `error_code` with the
same machine-readable code, and `message` in words.

| Situation | Answer |
|---|---|
| A new sale was stored | 201, the sale |
| An identical resend: the same transaction and the same `product_id`, `product_name`, `merchant_reference`, `receipt_number` and `vat_treatment` | 200, the same sale; nothing is written |
| A different record for a transaction that already has a sale on the account | 409 `sale_record_conflict`; the first record stands |
| The receipt is not found yet, or has fewer than 3 confirmations | 425 `transaction_not_visible`, with `Retry-After: 10` and `retry_after_seconds: 10`. The only 4xx answer the proxy retries |
| The transaction is confirmed but has no USDC transfer into the key's account | 422 `no_payment_to_account`. The same answer whether it paid another Haven account or nobody |
| `chain` is not `eip155:<the key account's chain id>` | 422 `chain_mismatch` |
| `version` is anything but 1 | 400 `unsupported_record_version`; version 1 is the only one |
| The chain could not be read | 503 `chain_unavailable`; nothing is stored. Retry |

The sale carries the amount, payer, token and time Haven read from the chain.
When one transaction carries several USDC transfers into the account, the sale
attaches to the transaction: its amount is the sum of the transfers that do not
come from the owner's own addresses, and its payer is the single sender when
every revenue transfer shares one, otherwise "several payers" (an own leg beside
one customer leg is the customer's sale). A sale is its own record,
not a match kind: it cannot block a receipt or an x402 match and it does not
change the receive balance.

### Delivery

The proxy sends **one record per payment**, once, after settlement, whatever
happens to the upstream call: the payment settled either way.
`saleReported` in the consumed-payment store records that it was sent, so a
retried call never sends a second, different record (#4897 refuses a second
record for the same transaction that differs from the first).

Delivery is at-least-once. The proxy writes the record to a bounded on-disk
outbox (`SALES_OUTBOX`, JSON Lines, 10,000 records) **before the first
attempt**, so a proxy that stops mid-delivery — between resends, or inside one —
loses nothing: the next proxy started on the same store and outbox sends it
(#5032). The core reporter then retries a 5xx, a timeout (no answer in 10 s) or
a network failure, and the answer #4897 defines for "the transaction is not
visible on the chain yet, retry" — 425 `transaction_not_visible` (Haven accepts
a record only after 3 confirmations, so a record sent straight after settlement
usually gets that answer first) — with exponential backoff (1 s, 4 s, 16 s),
each wait raised to the answer's `Retry-After` (capped at 60 s). After the last
retry the reporter returns the outcome to its caller. A record still undelivered
stays in the outbox, which a background task replays every 60 s at first, then
at growing intervals — 2, 4, 8, 16 and 32 minutes, and every hour after that —
until the record is 24 hours old; a record Haven accepts, or refuses for good,
is removed from the outbox by key, so no restart sends it again. The outbox
drops a record only after an attempt made by the running proxy finds it over 24
hours old (`sales_outbox_gave_up`), so one record gets at most 40 replays in its
24 hours. A record loaded from the file at startup is due at once, whatever its
age and `attempts`, so a proxy that was stopped for longer than 24 hours still
sends what it had queued (#5032). A 401 or a 403 from Haven's auth door — the
key is missing, wrong or revoked, or Sales is turned off for the account — is
not a refusal of the record: the outbox keeps it under the same 24-hour rule and
sends it once the key is accepted. A 429 (the 120-a-minute limit) is kept the
same way. A 401, 403 or 429 ends the pass: every remaining record would get the
same answer, so they are not attempted and are not charged an attempt. The
reporter does not resend a 429, so a consumer without an outbox (the demo
merchant) loses that record. Any other 4xx is not retried by the reporter: the
record was refused, and the reporter logs `sales_report_refused` with the
answer's status and code; the proxy's outbox removes it. When the outbox is
full the proxy keeps the records it has, logs `sales_outbox_full` for each
record it cannot add, and the merchant must clear the cause (section 12).
Haven's ingest is idempotent on chain, transaction hash and account, so a
resent identical record is harmless.

The demo merchant has no outbox (#4950). It reports only a payment
`settled_onchain`, once per transaction (an in-memory dedupe, so a replayed
payment header sends nothing more), without making the buyer wait, and after
the last retry it logs `sales_report_gave_up` and keeps nothing. A restart
forgets what was in flight, as it forgets the rest of its state.

## 6. The consumed-payment store

The demo merchant keeps settled payments in memory and serves a settled
payment again when it is presented again, including after a restart (the
shared core's settle-once coordinator, `packages/merchant-payments/src/settle-once.ts`,
over the in-memory store in `consumed-payment-store.ts`). The proxy needs the opposite: a
payment buys one call, remembered across restarts. The core calls a store
through one interface; each consumer supplies its own implementation and
policy.

### The interface

```ts
export type ConsumedPaymentState =
  | 'settling'
  | 'settlement_unknown'
  | 'settled'
  | 'forwarding'
  | 'delivered'
  | 'failed'
  | 'exhausted'

export interface ConsumedPaymentRecord {
  key: string
  state: ConsumedPaymentState
  productId: string
  chain: string
  payer: string
  amount: string
  /** The authorization's `validBefore`, in seconds. */
  validBefore: number
  /** When the key was reserved; bounds how long a `settling` record's holder is trusted. */
  reservedAt: string
  /** Generated once, at reservation; the sale record's `merchant_reference`. */
  merchantReference: string
  /**
   * SHA-256 of the full signed authorization: from, to, value, validAfter,
   * validBefore, nonce and the signature, in a canonical form (addresses and
   * hex lower-cased, integers in decimal) so the same authorization always
   * gives the same digest (`authorizationDigest` in the core). A change to the
   * encoding would turn every known key into `payment_mismatch`.
   */
  authorizationDigest: string
  /**
   * #5197: what the payment was first presented on, written by the
   * reservation and never changed. The proxy records the request's path here
   * and forwards a settled payment only on it. Absent when `reserve` was given
   * none (the demo merchant) and on a record made before the field existed.
   */
  firstPath?: string
  txHash?: string
  settledAt?: string
  forwardingStartedAt?: string
  forwardCount: number
  deliveredAt?: string
  failedAt?: string
  failureReason?: string
  upstreamStatus?: number
  saleReported: boolean
}

export interface ConsumedPaymentStore {
  /**
   * Reserve the key BEFORE verify and settle. Returns `reserved` for a new
   * key, or the existing record when the key is known.
   */
  reserve(input: {
    key: string
    productId: string
    chain: string
    payer: string
    amount: string
    validBefore: number
    merchantReference: string
    authorizationDigest: string
    now: string
    /** #5197: what the payment is first presented on. Optional: a store keeps it when given. */
    path?: string
  }): Promise<
    // The token is returned here and nowhere else. The store keeps only its
    // SHA-256, in a column ConsumedPaymentRecord omits, so neither reserve's
    // known-key answer nor get ever returns it.
    { reserved: true; reservationToken: string } | { reserved: false; record: ConsumedPaymentRecord }
  >

  /**
   * Record the settlement, as one conditional update on the record's state.
   * - With the reserving request's `reservationToken`: a `settling` record
   *   whose stored token hash matches moves straight to `forwarding`,
   *   forwardCount 1, and the answer is `forward`. This is the in-process
   *   first forward, the only one that needs no proof.
   * - Without a token: a `settlement_unknown` record, or a `settling` record
   *   with no token hash (cleared at startup, or by a later request past
   *   `RESERVATION_DEADLINE_MS`), becomes `settled`, and the
   *   answer is `settled`. Forwarding it needs a proof.
   * - Anything else changes nothing and answers `not_settleable`; the caller
   *   reads the record again and answers by its state.
   */
  markSettled(
    key: string,
    input: { txHash: string; settledAt: string; reservationToken?: string },
  ): Promise<'forward' | 'settled' | 'not_settleable'>

  /**
   * settling → settlement_unknown, clearing the token hash: the reserving
   * request gave up learning the settle outcome and answers 503.
   */
  markSettlementUnknown(key: string, now: string): Promise<void>

  /**
   * settling → removed: any failure before settlement (verify rejected,
   * settle definitely failed with the authorization unused).
   */
  release(key: string): Promise<void>

  /**
   * Atomically move a settled, failed or stale forwarding record to
   * forwarding. The core calls it only after it has verified a
   * SIGN-IN-WITH-X proof from the record's payer; the store checks no proof.
   */
  beginForwarding(key: string, now: string): Promise<'forward' | 'in_flight' | 'delivered' | 'exhausted'>

  markDelivered(key: string, input: { upstreamStatus: number; deliveredAt: string }): Promise<void>

  markFailed(key: string, input: { reason: string; failedAt: string }): Promise<void>

  markSaleReported(key: string): Promise<void>

  get(key: string): Promise<ConsumedPaymentRecord | null>
}
```

The core calls `reserve` before it sends a payment for verification, and
`markSettled`, `markSettlementUnknown` or `release` around its verify and
settle calls, in a `finally` so that a request that throws still leaves the
record in one of those states. The `finally` calls `release` only when the
settle call was never sent; once it may have been sent, it calls
`markSettlementUnknown`, never `release`, because a released key whose
settlement landed could be reserved again. **Every failure before settlement releases the reservation**, a
verify rejection included, so a header that never verifies cannot hold a key.
The key contains the payer and the nonce, which are public once the payment
settles (USDC's `AuthorizationUsed` event emits both), so **the key alone
authorizes nothing.** Every request whose key is known must also match the
record's `authorizationDigest` exactly. A request that does not is not that
payment: it is answered 402 `payment_mismatch` and does not touch the record,
whatever the record's state.
The consumer calls `beginForwarding`, `markDelivered` and `markFailed` around
its own work. The core keeps no map of its own: the store is the one place a
payment is recorded.

### The key

The key is the payment authorization's identity, not the transaction hash,
because a duplicate can arrive before the settlement transaction exists:

- EIP-3009: `eip3009:<chain>:<payer>:<nonce>`, lower-cased.
- ERC-7710: `erc7710:<chain>:<delegator>:<permissionContextHash>`, lower-cased.

The proxy accepts EIP-3009 only, so its keys are the first form. The key is
derivable from the payment header alone, which is what makes the one-call rule
survive a restart: the buyer presents the same header, the proxy derives the
same key, and the store answers.

**A known key is answered from the store first,** before the payment checks
section 8 makes before settlement, once its digest matches, and its answer
follows the record's state (section 8, *For a known key*). The body checks
(the size, JSON, `model`, the product's `input_schema`, the cap) still run on every request. Their failure
on a record that would be forwarded (`settled`, `failed`, or a `forwarding`
record older than the takeover threshold) is answered 200
`bad_request_after_settlement`: not forwarded, and no forward used, so a
re-presented payment can never carry an uncapped or oversized request
upstream. A record in any other state is answered by its state's own answer,
whatever the body: an unsettled one (`settling`, `settlement_unknown`) with
503 or 402, never a 200.

**The full authorization is public too.** The signed authorization is in the
settlement transaction's calldata, so after settlement anyone can rebuild the
exact header, and a digest match proves nothing about who presents it. What
the header could still buy is a forward: the retry of a `failed` call, the
takeover of a stale `forwarding` one, or the first forward of a payment whose
settlement a later request found on the chain. **Exactly one forward needs no
proof: the one made in-process by the request that holds the reservation.**
That request settles the payment (resolving a lost settle answer itself,
within `SETTLE_RESOLVE_MS`, while the record is still `settling`) and calls
`markSettled` with its `reservationToken`, which moves the record straight to
`forwarding` in one conditional update. The token lives only in that request's
memory; the store keeps its hash, never returns it, and **clears every token
hash at startup**, so a restart voids the exemption for every payment in
progress. No other request ever holds the token, so no other request can make
that forward, however exactly it rebuilds the header.

**Within its deadline, no other request resolves the holder's payment.** A
`settling` record that still has a token hash and is younger than
`RESERVATION_DEADLINE_MS` is answered 503 `settlement_unknown` to any other
request, which makes no verify, settle or chain read. Only a
`settlement_unknown` record (the holder has answered 503 and cleared its
token) or a `settling` record with no token hash (after a restart, or cleared
past the deadline, below) is resolved by a later request, from the
chain, and a payment found there becomes `settled`, never `forwarding`. So a holder that finishes within `RESERVATION_DEADLINE_MS` cannot
lose its `markSettled` to another request, and its buyer never needs a proof
for its own first forward.

**The holder has a deadline.** The token hash is trusted for
`RESERVATION_DEADLINE_MS` (120 s) from `reservedAt`. From `reservedAt` the
holder's worst case is the core's chain read before verify (the "chain first"
check in `packages/merchant-payments/src/cdp-settlement.ts`, bounded at 10 s as below),
verify at 30 s, the upstream slot wait at 10 s (taken after verify, section
7), settle at 30 s, and `SETTLE_RESOLVE_MS` (30 s): 110 s.
When the chain-first read finds the authorization already used, the recovery
that finds its transaction (`recoverUsedAuthorization` and its log-window scan
in the core's `cdp-settlement.ts`) replaces verify and settle and is bounded in total at
`SETTLE_RESOLVE_MS` (30 s). **The range it searches is the later of the signed
`validAfter` and `validBefore - 1,200 s`, less a 150-block margin (#5132).** The
kit refuses a `validBefore` more than 1,200 s ahead of its clock (the 300 s
advertised timeout plus 900 s of slack), so every settle call it ever sent for
the authorization was sent after `validBefore - 1,200 s`, and a transfer before
that moment was not caused by this kit. The bound comes from the signed
authorization alone, so it is the same on every presentation, after a release
and after a restart; the range is about 900 blocks, well inside the 21,600-block
cap, so it is searched in full. Not found in time, the holder answers 503
`settlement_unknown` as for a lost settle answer. An authorization used on-chain
before the range is refused, and the refusal says what is known — no transfer
for it was found in the time this proxy could have settled it — never that it
was not used to pay this merchant. That residual is accepted by the owner
(2026-12-04).
**Found and checked, the holder does not forward it** (amended by the review of
#4893). This holder never sent that settlement, and the authorization is
public in its calldata, so the request may be anyone's replay: another proxy on
the same `PAY_TO`, or a store restored from a backup that predates the
delivery. The holder records the settlement without its token (`settled`) and
answers 200 `payment_retry_needs_proof`: the payment settled, so the answer
stays 2xx, and a forward needs a `SIGN-IN-WITH-X` proof from the payer. The one
proof-free forward is a settlement the holder itself sent.
The check that a found event paid this merchant (below) runs inside the
`SETTLE_RESOLVE_MS` bound, not after it.
**Every chain read is bounded at 10 s in total.** The demo merchant's client
before #4890 was viem's default `http()` transport, whose 10 s timeout is per
attempt and which retries a timed-out read three times, so one hung read could
take about 41 s. The shared core (`packages/merchant-payments/src/cdp.ts`) does
both: it builds the transport with `retryCount: 0` and a 10 s timeout, and races
each chain read against `CHAIN_READ_TIMEOUT_MS` (10 s), as `withCdpTimeout`
does for verify and settle. A recovery search that does not finish inside
`SETTLE_RESOLVE_MS` is answered "outcome unknown, retry the same header", never
served. The resolve poll starts no read
that could end after `SETTLE_RESOLVE_MS` and cuts off one still running at
that bound, so the 110 s holds and leaves 10 s of margin. The deadline is measured on the process's monotonic clock
(the deadline only matters within one process, since a restart clears every
token hash), with `reservedAt` recorded for the log. A later request that finds a `settling` record older than that treats
it as tokenless: it clears the hash in one conditional update (state still
`settling`, `reservedAt` unchanged) and then resolves it from the chain as
after a restart. When that update changes no row, the holder or another later request got
there first: the later request reads the record again and acts only on what
the re-read finds, never on the strength of its own failed clear. A holder that hung and wakes late then gets `not_settleable`, and so
does a holder whose hash a restart cleared. **On `not_settleable` the holder
reads the record again and answers by its state, as any later request would:**
its own buyer then needs a proof, the same loss path as a restart mid-settle.

**The store's schema and its upgrade (#5197).** The `payments` table had one
shape from the first image until #5197, which adds `first_path TEXT`, nullable
and with no default. A new file gets the column from `CREATE TABLE`. An existing
file gets it at startup: inside the startup transaction, after `CREATE TABLE IF
NOT EXISTS` (which does nothing to an existing table), the store reads `PRAGMA
table_info(payments)` and runs `ALTER TABLE payments ADD COLUMN` for each added
column the table lacks. `ADD COLUMN` appends, so an upgraded file and a new one
have the same columns in the same order; a test compares the two `table_info`
results, from a file written with the schema frozen as it was before the
change. A failure rolls the transaction back and the proxy does not start.
There is no schema version number: the columns present are the version, and
every added column must be nullable without a default, so that an earlier image,
which names its columns in every statement and never the new ones, still reads
and writes the file. That is what makes going back to an earlier tag work on
the same volume. It was tested with the earlier image's insert statement
against a file this image created and against one it upgraded, and in the
review of #5197 by running the earlier store module against both; the earlier
image itself was not run. A change that cannot be an
added nullable column (a new constraint, a changed type, a dropped column) is
not covered by this and needs its own design.

**One proxy process per `PAYMENTS_DB`.** Clearing every token hash at startup
is safe only because no other process holds one. The proxy opens the database with
`PRAGMA locking_mode=EXCLUSIVE` and a write transaction at startup, and refuses
to start on `SQLITE_BUSY`; the operating system drops that lock when the
process dies, so a crash never blocks the next start. That makes deploying by
stop-then-start, never overlapping, and one replica per store, a requirement on
the operator (section 12). **Every other forward requires a
`SIGN-IN-WITH-X` header** (CAIP-122) signed by the record's payer address.
Without a valid one the answer is 200 `payment_retry_needs_proof` with a
challenge: nothing is forwarded and no forward is used. Haven's signer already
signs this proof (`haven_sign_siwx`). A buyer whose client cannot sign it gets
no further forward whenever the reserving request's own first forward does not
deliver: it failed, it never ran (a settlement found later on the chain, a
restart mid-settle, a holder past its deadline), or the proxy restarted
mid-forward. Its payment can then only be refunded by hand. The merchant
finds it in its log, or in the list the kit's `owed` command prints from the
store (below, *The owed list*, #5245).

**The challenge.** The answers that leave a record a proof could forward
(`upstream_failed_after_settlement`, `payment_retry_needs_proof`,
`payment_in_flight`, `bad_request_after_settlement`,
`payment_bound_to_other_path`, `sell_check_refused` and
`sell_check_rate_limited` on a settled payment,
`at_capacity_after_settlement`) carry a challenge under
`sign_in_with_x`. Any other answer whose retry would need a proof (503
`settlement_unknown`, when the settle lands later) is followed by one
`payment_retry_needs_proof` round trip, which carries it. The challenge is sent
in the `{ info, supportedChains }` form, built to what Haven's signer accepts
(`validateSiwxChallenge`, in `packages/sdk/src/siwx.ts` since #5199 and re-exported by `packages/signer/src/siwx.ts`), or Haven's buyer
cannot answer it:

- the proxy's URL is `https`;
- `domain` is the request URL's host, with no whitespace, and `uri` has the
  URL's scheme and host;
- `version` is `1`;
- `nonce` is alphanumeric, at least 8 characters;
- `issuedAt` is a parseable timestamp;
- `expirationTime` is an absolute timestamp, not in the past and at most 300 s
  away (the signer allows 30 s of clock skew on either edge);
- `supportedChains` offers the payment's chain as `eip155:<chainId>` with type
  `eip191`. The signer checks it against its own credential's chain, which for
  a Haven buyer is the payment's chain;
- every string field is a single line, and no scalar field is anything but a
  string.

**The challenge nonces are the proxy's, not the store's.** The proxy keeps
them in its own table in the `PAYMENTS_DB` file, outside the
`ConsumedPaymentStore` interface: **one live nonce per payment key**, issued
again unchanged while at least 60 s of it remain and replaced by a fresh one
after that, so a stranger replaying a public header cannot grow the table.
Expired rows are pruned on the same write. A proof is accepted only for that
key's live nonce, before it expires, and only once. **Retiring the nonce is
the acceptance point**, one conditional update (still this key's live nonce,
unexpired, not yet retired) made after the upstream slot is taken (section 7),
so of two concurrent requests with the same proof only one forwards; the other,
like a proof whose nonce or `expirationTime` lapsed while it waited, is
answered `payment_retry_needs_proof` with the key's live challenge. The next
answer after an accepted proof issues a new nonce. A proof whose recovered address is
not the record's `payer` is answered `payment_retry_needs_proof` with the same
challenge. **Answers to a known key whose digest matches, and that forward
nothing, are not rate-limited** (section 7). For a settled payment, the only
kind whose header is public, each costs one store read and at most one nonce
write per key per nonce lifetime, and no upstream call, so a replayed public
header buys a stranger nothing and costs the merchant almost nothing. The
states that read the chain (`settlement_unknown`, `settling` without a token)
are almost always left before the header is public. When a settle lands after
a 503 they are not, so **chain resolution is single-flight per key** within the
process: a request that finds a resolve of its key already running answers 503
`settlement_unknown` with `Retry-After` and reads nothing, and a burst of
replays costs one bounded resolve until it writes `settled`.
A 429 there would also be a non-2xx answer to a settled payment, which Haven
would read as a rejection after funding (section 8). The demo merchant needs neither: it serves a cached
result again and makes no second upstream call, so it asks for no proof.

### The states

| State | Meaning | Next states |
|---|---|---|
| `settling` | Reserved; verify and settle are in progress, in the reserving request (or that request's process died). | `forwarding` (settled by the reserving request), `settled` (resolved by a later request after a restart or after `RESERVATION_DEADLINE_MS`), `settlement_unknown`, removed |
| `settlement_unknown` | The reserving request did not learn the settle outcome within `SETTLE_RESOLVE_MS`, answered 503 and cleared its token; chain recovery has not yet found a transaction. | `settled`, removed |
| `settled` | Settlement was confirmed by a request that does not hold the reservation (chain resolution of a `settlement_unknown` record, or of a `settling` one after a restart or past `RESERVATION_DEADLINE_MS`), and the transaction hash is recorded. The call has not been forwarded; forwarding it needs a proof. | `forwarding` |
| `forwarding` | The upstream call is in flight. `forwardingStartedAt` bounds it. | `delivered`, `failed` |
| `delivered` | The upstream gave a complete answer the proxy can pass on (below) and the proxy wrote it to the buyer. | none |
| `failed` | The upstream call failed. The payment may be served again. | `forwarding`, `exhausted` |
| `exhausted` | The payment was forwarded `MAX_FORWARDS_PER_PAYMENT` times (3) and failed each time. | none |

`markSettled` with the reservation token is the atomic transition for the
reserving request's first forward. `beginForwarding` is the atomic transition
for every other forward, and the core calls it only once a proof has verified.
It returns `forward` when the record was `settled`, or `failed` with `forwardCount` below the cap, or
`forwarding` and older than the **takeover threshold** (it first marks that
record `failed`); it increments `forwardCount`. The takeover threshold is
`UPSTREAM_TIMEOUT_MS` plus 30 s, strictly longer than any call can run, so a
call that is still running is never taken over. It returns `in_flight` for a
younger `forwarding` record, `delivered` for a delivered one, and `exhausted`
when the cap is reached (it marks the record `exhausted`). The implementation
does this with one conditional update and checks the affected row count, so
two concurrent requests cannot both get `forward`.

A `settling` or `settlement_unknown` record is resolved by the core, not by
`beginForwarding`, either by the reserving request or, under the rule above,
by a later one: it looks for the USDC `AuthorizationUsed` event for the
authorization's payer and nonce, reading at the latest block as the core does
today (the event, not `authorizationState`, which is also true for a cancelled
nonce). The event alone is not enough, as in the core's `paidMerchant`
(`packages/merchant-payments/src/cdp.ts`): the record becomes `settled` only
when the event's transaction succeeded and moved exactly the product's price
in USDC from the payer to `PAY_TO`. An authorization used in a transaction
that did not pay this merchant (`used_elsewhere` in the core) is released and
refused 402 `payment_mismatch`. When the settle call's
answer is lost, the first request polls the chain for up to
`SETTLE_RESOLVE_MS` (30 s) before it answers, so an ordinary slow settle is
resolved within the request. Still not found, the answer is **503
`settlement_unknown`** with `Retry-After`, deliberately a non-2xx: Haven then
records a rejection after funding and its verify-then-sweep path takes over,
which checks the payment's status before it sweeps (section 8), so a payment
that lands later is found rather than swept, and one that never lands leaves
the funds on the delegate with a prompt to recover them. After `validBefore`
with no event, the authorization can no longer be executed, so nothing was
paid: the record is released and the payment is refused as unsettled (402
`settle_failed`).

### The owed list (#5245)

The proxy's command `owed [--json]` reads the store and lists the payments a
merchant may owe a buyer something for. It is a reader beside the interface
above, not a method of it: `ConsumedPaymentStore` and the SQLite store are
unchanged, and the command selects from the `payments` table itself.

| Section | States | Ordered by |
|---|---|---|
| `settled_not_delivered` | `settled`, `forwarding`, `failed`, `exhausted` | `settledAt`, then `key` |
| `outcome_unknown` | `settling`, `settlement_unknown` | `reservedAt`, then `key` |

A `delivered` record is never listed. The settled section is every record that
has a settlement and no delivery; the unknown section is every record whose
settlement the store does not know, and the command does not read the chain to
resolve it. Each row carries the payment's key, the address that paid, the
stored amount and the same amount in USDC (the core's `formatUsdcAtomic`), the
chain, the product, the path first presented on (null on a record made before
#5197), the transaction hash, the stored times and `validBefore`, the forwards
used and left, the last failure reason, the merchant reference and the
`saleReported` flag. It never reads the token hash or the authorization digest.

The forwards left are `MAX_FORWARDS_PER_PAYMENT` minus `forwardCount`, never
read from the state: a `failed` record whose third forward failed has none
left, although the store marks it `exhausted` only when a fourth is asked for.
A `forwarding` record is labelled as a forward that did not finish, which the
merchant's API may have completed, and its failure reason belongs to an
earlier attempt. The text output ends with the count and the USDC total per
chain of the settled section; the unknown section is not in it.

The command opens the file with `readOnly: true` and never through the proxy's
opener, whose startup takes the exclusive lock, creates the schema and clears
every token hash. It therefore writes nothing: the store's directory holds the
same bytes after a run. Two consequences:

- **The one-process rule holds for readers.** A running proxy's exclusive lock
  answers the command's first read with `SQLITE_BUSY`, and the command says the
  store is in use and exits 1. The merchant stops the proxy, or points
  `PAYMENTS_DB` at a copy: a copy of the directory taken with the proxy
  stopped, or a snapshot that includes the `-journal` file.
- **A store with an unfinished write is not read.** A proxy killed mid-write
  leaves a journal SQLite must roll back before any read, and a read-only
  connection cannot: SQLite answers `SQLITE_READONLY_ROLLBACK`. The command
  exits 1 and leaves the store and its journal as they are. The proxy's own
  start rolls the write back.

The command reads the columns the table has (`PRAGMA table_info`), so a store
made before `first_path` existed is listed with a null path and is not
upgraded. It cannot record that a refund was made: the store has no such
state, so a refunded payment stays listed. It names the payer only as the
address that paid, and where a refund goes is not decided here (#5254).

The text output escapes what it prints from the store (#5248): every character
the kit refuses in a products file (`FORBIDDEN_TEXT` in `src/products.ts`) is
written as `\xNN` or `\uNNNN`, so a store edited by hand, or written by
something other than the proxy, cannot put a control character on the terminal
or start a line of its own. `--json` is not escaped. A stored `validBefore`
that is not a valid time is listed in words, `not a valid time (stored: …)`,
instead of failing the command, and a `PAYMENTS_DB` that names a directory is
refused in words before the store is opened. `owed --help` prints the commands
and exits 0.

### Policy per consumer

- **Demo merchant.** An in-memory `Map` behind the interface. A known key
  returns the existing record; the merchant serves the cached result again,
  which is its current behaviour. `beginForwarding` returns `delivered` for a
  delivered record, and the merchant serves the cached result. Nothing is
  persisted, so a restart forgets settled payments, exactly as today. The
  reservation's `merchantReference` (from `newMerchantReference`, #4950) is
  also carried on the settled payment, which is what the demo merchant's sale
  report sends; it keeps no `saleReported` flag, only an in-memory
  per-transaction dedupe (section 5, *Delivery*).
- **Proxy.** A SQLite file at `PAYMENTS_DB`, using the built-in `node:sqlite`
  module (the repository runs Node 24, so no new dependency). A payments
  table keyed on `key`, with the fields above plus the token hash, and the
  challenge-nonce table (above). A payment buys one call: a `delivered`
  record is never forwarded again, a `failed` record is forwarded again on the
  same payment, and no payment is forwarded more than three times in all.

### Restart and crash answers

| Situation | Answer |
|---|---|
| Unknown key | Reserve, verify, settle. An unknown key is never served without a settlement. |
| `settling` or `settlement_unknown` after a restart, or `settling` past `RESERVATION_DEADLINE_MS` | Resolve from the chain as above. When the event is found the record becomes `settled` (the reservation's holder is gone), and the request is forwarded only with a valid `SIGN-IN-WITH-X` proof, else 200 `payment_retry_needs_proof`. Answer 503 `settlement_unknown` while the authorization is still valid and no event is found; 402 `settle_failed` after `validBefore`. |
| `settled` after a restart | Forward with a valid `SIGN-IN-WITH-X` proof, else 200 `payment_retry_needs_proof`. The settlement is recorded and the call was never made. |
| `forwarding` after a restart, older than the takeover threshold | Mark `failed`, then forward (within the cap) with a valid `SIGN-IN-WITH-X` proof, else 200 `payment_retry_needs_proof`. The process that was forwarding is gone and no call runs past its deadline. |
| `forwarding` after a restart, younger than the takeover threshold | Answer `payment_in_flight` (200) with `retry_after_seconds` set to the remaining time. |
| `delivered` after a restart | Answer `payment_already_delivered` (200): the payment already bought its one call. |
| `failed` after a restart | Forward, within the cap, with a valid `SIGN-IN-WITH-X` proof, else 200 `payment_retry_needs_proof`. |
| `exhausted` | Answer `payment_exhausted` (200). |

**The at-least-once window.** A call that completed upstream just before a
crash, before `markDelivered` ran, is recorded `forwarding` and is forwarded
again after the takeover threshold, when the payer presents it with a proof. The merchant may pay its upstream twice for
that payment. This is accepted: the alternative, never retrying a call whose
outcome was lost, would leave a buyer who paid with nothing.

### The same payment twice while it is in progress

While the first request is forwarding, the second gets HTTP 200 with
`error: "payment_in_flight"` and `retry_after_seconds`. While the first is
still settling, the second gets 503 `settlement_unknown` with `Retry-After`,
for the reason above. No second verify, settle or upstream call is made. The first request's
outcome decides the record.

### What "the upstream call failed" means

`UPSTREAM_TIMEOUT_MS` (180 s) is **one total deadline for the whole call**,
headers and body together. It is set from the budget before the call starts,
taken from the core's constants: the 10 s chain read before verify, verify at
`CDP_CALL_TIMEOUT_MS` (30 s), up to 10 s waiting for an upstream slot (section
7), settle at 30 s (`packages/merchant-payments/src/cdp.ts`), and
`SETTLE_RESOLVE_MS` (30 s), which is 110 s at worst. 110 s plus 180 s is
290 s, which leaves 10 s of Haven's hosted 300 s delivery wait for transit. That keeps the ordinary case
well inside Haven's deadline; it does not make a timeout impossible. When
every step runs to its limit Haven can still time out first, and records the
payment as funded but undelivered, which is the loss path the pilot accepts
(section 13). A call **failed** when any of these is true:

- the deadline passed before the response was complete;
- the connection was refused, reset, or the DNS lookup failed;
- the upstream answered 5xx, 408 or 429;
- the upstream answered 401, 403 or 407: the merchant's own key or account was
  refused, which is not the buyer's fault (logged as `upstream_auth_refused`;
  the merchant must fix its key);
- the upstream answered 402: several APIs answer 402 for their own billing state
  (an account out of credit), so it is logged as `upstream_payment_required`,
  distinct from a refused key (#5154). It is still a failed call, and it still
  stops the proxy selling that upstream's products (§7, *An upstream that
  refuses the merchant's key*);
- the response body was truncated: fewer bytes than `Content-Length`, or an
  SSE stream that ended without the upstream's terminal event (`data: [DONE]`
  for an OpenAI-compatible stream);
- the response was larger than the 5 MiB cap (section 7);
- the buyer disconnected before the response was written. The proxy then
  **aborts the upstream call**, so a disconnect does not keep spending.

A call **delivered** when the upstream answered with a complete body and any
other status: 2xx, 3xx, or a 4xx other than those above. Such a 4xx is the
upstream's answer to the buyer's own request (a malformed prompt, say);
retrying it would get the same answer and spend the merchant's money again. A
3xx is not followed. Every delivered answer reaches the buyer as a 2xx
(section 8): a 2xx is passed through, and a 3xx or 4xx is wrapped.

A partial response counts as failed only when the upstream's own framing says
it is incomplete. A complete body that is shorter than the buyer hoped is
delivered.

Each failed forward counts against the cap of three. The merchant may have
paid its upstream for a failed call too; the cap bounds what one payment can
cost.

## 7. The proxy's request handling

### Headers removed before forwarding

The proxy removes these request headers and never forwards them:

`PAYMENT-SIGNATURE`, `X-PAYMENT`, `X-Tax-Declaration`, `SIGN-IN-WITH-X`,
`Authorization`, `Cookie`, `Proxy-Authorization`, `Host`, `Content-Length`,
`Transfer-Encoding`, `Connection`, `Keep-Alive`, `TE`, `Trailer`, `Upgrade`,
`Expect`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`,
`Forwarded`, `X-Real-IP`, `x402-wallet`, `mcp-session-id`, `Payment-Reference`,
`Payment-Transaction`, `Payment-Product`, `Payment-Network`, `Payment-Payer`,
and any header the buyer names in `Connection` (`STRIPPED_REQUEST_HEADERS` and
`buildUpstreamHeaders` in `packages/paywall-proxy/src/forward.ts`). `Expect` is
removed because Node's `fetch` refuses it, so a buyer's `Expect: 100-continue`
would fail the call after settlement.

`PAYMENT-SIGNATURE` and `X-PAYMENT` are the buyer's payment; the upstream has no
use for them and must not see them. `X-Tax-Declaration` and `SIGN-IN-WITH-X` are
Haven buyer metadata, and `x402-wallet` (set by Haven's SDK) names the
payer's delegate address. `mcp-session-id` belongs to an MCP session the
upstream is not part of. `Authorization` is always removed, even when the upstream
key is sent as `Authorization`: the buyer's value is replaced, never forwarded.
The proxy sets `Host` to the upstream host and recomputes `Content-Length`. It
does not add `X-Forwarded-For` or any other forwarding header, so the upstream
sees the proxy's address and not the buyer's.

On the response side the proxy removes any upstream `PAYMENT-REQUIRED`,
`PAYMENT-RESPONSE`, `x-receipt-json` and `x-receipt-url` header and sets its own `PAYMENT-RESPONSE` with the
settlement. It forwards the upstream's other headers, including
`Content-Type` and `X-Opper-Cost`.

### The payment's reference (#5183)

A forwarded paid call carries four request headers the proxy sets from the
payment's own record, so an API whose call has a side effect can apply it once
and tie it to the payment:

| Header | Value |
|---|---|
| `Payment-Reference` | The `merchantReference` the store reserved for the payment. The same on every forward of one payment authorization — after a restart, and on a forward served on a `SIGN-IN-WITH-X` proof. It is generated once, when the payment is reserved. |
| `Payment-Transaction` | The settlement transaction hash (`record.txHash`). |
| `Payment-Product` | The product `id` the payment was reserved for (`record.productId`). |
| `Payment-Network` | The chain the payment settled on (`record.chain`, e.g. `eip155:84532`). |

The payer's address is not sent (owner decision 3, 2026-12-09): the design
withholds it from the upstream today, and an upstream can be a third party's
API. `Payment-Payer` is in the strip list anyway, so a caller cannot make the
upstream believe the proxy named a payer.

The headers are always sent on a paid call — there is no opt-in setting — and
only to the product's own upstream, a named upstream included. A free call
passes no payment and carries none of them. The reference is never disclosed to
the buyer: it appears in no answer, paid or unpaid.

**What the path binding does and does not remove (#5197).** The proxy forwards a
settled payment only on the path it was first presented on (section 3), so the
same reference no longer arrives for a different path target. It can still
arrive for a different target in three cases: the payment was recorded before
the path was kept, or while an earlier image ran; the merchant's API takes its
target from the query string or the body, which the binding does not cover; or
the merchant's API is called by something other than this proxy. An API that
keys on the reference alone grants once; an API that keys on reference plus
target grants twice. The README still tells a merchant's API to key on the
reference alone and refuse a repeat whose target differs.

### A worked example: a credit top-up (#5185)

The reference headers are only useful if a merchant's API uses them, so the kit
carries one worked example: a stand-in credit service that grants a fixed pack
of credits to an account named in the path, once per payment.

- **`packages/paywall-proxy/demo/credits-products.json`** — three products, one
  per pack size, on `POST /v1/accounts/{account}/credits/{small,medium,large}`,
  with the account declared as a path parameter (`[a-z0-9][a-z0-9-]{2,31}`); and
  the balance route, `GET /v1/accounts/{account}/balance`, as a free route.
- **`packages/paywall-proxy/demo/credits-api.mjs`** — the stand-in, plain
  JavaScript with no dependencies, outside `src/` and outside the image. It
  refuses a grant that does not carry the merchant's key, applies each
  `Payment-Reference` once, answers a repeat with the first answer it stored,
  and refuses a repeat whose account differs from the first. A harness switch
  makes it grant, store the answer, then fail to deliver it.
- **Two upstreams, one service.** The grant route names `credits`, which carries
  the merchant's key; the balance route names `credits_public`, whose auth is
  `none`, because a free route with a path parameter may not name a keyed
  upstream (§3, *Free routes*). The balance route is free so a buyer can read it
  before paying.
- **`packages/paywall-proxy/src/credits-example.test.ts`** — starts the stand-in
  as a process and the proxy in front of it with the example's own products
  file, then: refuses a grant without the key and grants nothing; pays for a
  pack and reads the balance up by the pack once; fails the answer after
  granting, presents the payment again with a `SIGN-IN-WITH-X` proof, and reads
  the balance unchanged and the answer the first result; presents the same
  payment on another account's path and reads exactly one grant; and runs
  `check --products` over the file.

The cross-account case is the one #5184 changes. Its check (a product naming a
check against the merchant's API before the buyer pays) has not shipped, so the
stand-in is what refuses the second target, and the test asserts the stand-in's
409. When #5184 ships, the example uses its check and the test asserts the
proxy's refusal instead. The second-forward case is a harness step in that
test. Haven's SDK now makes it too (#5199, section 8), and is tested against
the proxy in `haven-buyer-retry.test.ts`.

### The test buyer (#5159)

A merchant cannot see a first sale alone through Haven: a payment from their own
agent or account is a move between their accounts, so the Haven-agent path needs
a second Haven user and a public address. The owner chose a test buyer over a
marked test payment on Haven's side (2026-12-05): one script in the repository,
`packages/paywall-proxy/test-buyer/test-buyer.ts`, that pays one product once on
Base Sepolia with x402's own v2 exact client from a test wallet the merchant
funds from a faucet.

- **Outside the kit.** The script imports nothing from the proxy's sources and
  nothing in them imports it. The bundle has one entry, the image's runner stage
  copies `dist` only, and the ignore file keeps the directory out of the build
  context. The image and the proxy never read, create or hold a wallet key.
- **One network and one asset, as constants.** `eip155:84532` and Circle's test
  USDC are fixed in the script. Every option of the challenge must name both, or
  the script stops before it signs; the x402 client is registered for that
  network alone and is handed the one option that passed, without the
  challenge's extensions. A setting chooses the RPC endpoint for the balance
  read, and the script refuses an endpoint whose chain id is not 84532.
- **One way to sign.** The x402 client picks its signing method from the
  challenge. The script refuses any method other than the EIP-3009
  authorization, which names one payee and one amount and needs no approval, and
  a validity window above an hour.
- **No redirect, and a sale only on the proxy's word.** Neither request follows
  a redirect, so the signed header goes to the address the merchant gave. A sale
  is printed only when the answer's payment response reports success on Base
  Sepolia with a transaction hash.
- **The key.** Read from `TEST_BUYER_KEY`. The script has no call that creates
  one, answers a malformed or invalid value with a fixed message, and removes
  the key from every line it prints.
- **The same path as any buyer.** The proxy has no branch for this payment. The
  script's test pays the kit's own harness and counts one verify, one settle and
  one forward.
- **What it is on the Sales page.** A sale from a wallet outside Haven, counted
  like any other on the test network, with nothing on Haven's side marking it
  (owner decision 4). The script's output and the README say that it is the
  merchant's own test money, that it did not come from a Haven agent, and what
  that leaves unchecked: a public `https` address, an agent with an open budget,
  and the funding leg. To be looked at again before Base mainnet (the owner's
  go-live step, #5061) or fees (#5254 item 9).

### The upstream key

The key is read from `UPSTREAM_API_KEY`. It is sent in the header named by
`UPSTREAM_AUTH_HEADER` (default `Authorization`) with the scheme in
`UPSTREAM_AUTH_SCHEME` (default `Bearer`), so an upstream that wants
`x-api-key: $UPSTREAM_API_KEY` is configured rather than special-cased. The key appears in
no response, no error body and no log line. The proxy refuses to start without
it.

An upstream that needs no key is an explicit opt-out, not an optional key
(#5060). `UPSTREAM_AUTH` accepts only `none`; any other value is refused. With
`UPSTREAM_AUTH=none` the proxy sends no upstream auth header, `UPSTREAM_API_KEY`
is not required, and setting it — or `UPSTREAM_AUTH_HEADER` or
`UPSTREAM_AUTH_SCHEME` — is refused rather than ignored. The `started` line
carries `upstream_auth: "none"`. Unset, the rule above stands, so a forgotten
key still refuses startup instead of becoming an upstream 401 after the buyer
has paid. A buyer's own `Authorization` is stripped either way.

**A free route may name a keyed upstream (#5130).** The owners decided on
2026-12-04 that it may, with three limits (section 3, *Free routes*): the route's
own rate across all callers, no path parameters on a free route whose upstream
carries the key, and a README that says what the merchant accepts. A free call's
headers are built by the same `buildUpstreamHeaders` a paid call uses, so the
same strip list applies and a header the caller sends under the upstream's auth
header name is replaced by the merchant's key. An upstream whose auth is `none`
but which only the proxy can reach is as privileged as a keyed one: the proxy is
the only thing in front of it.

### Named upstreams

One proxy may sell products that live on different APIs (#5126). The
unprefixed `UPSTREAM_*` settings define the upstream called `default`.
`UPSTREAMS` is an optional comma-separated list of further names, each
`[a-z][a-z0-9_]*`, never `default`, never repeated. For a name `<N>`
(upper-cased), `UPSTREAM_<N>_BASE_URL` is required and
`UPSTREAM_<N>_API_KEY`, `_AUTH_HEADER`, `_AUTH_SCHEME`, `_AUTH` and
`_CHECK_PATH` mean what their unprefixed twins mean, with the same defaults and
refusals. One parsing function reads both, so a rule changes in one place, and
a refusal names the prefixed variable. `UPSTREAM_TIMEOUT_MS` stays one shared
setting.

- **Default is optional only with `UPSTREAMS` set.** Unset, the unprefixed
  settings are required exactly as before. Set, `default` exists when
  `UPSTREAM_BASE_URL` is set, and any other unprefixed upstream setting without
  it is refused. A product that names no upstream uses `default`.
- **Cross-check.** `loadConfig` does not read the products file, so one shared
  function, `assertUpstreamsConfigured`, runs after the products file loads in
  `start`, `check` and `report-sale`, and refuses a product whose upstream is
  not configured, naming the product and the upstream. The handler repeats it
  when it is built.
- **A key goes only to its own upstream.** The call site passes the matched
  product's upstream; `upstreamUrl`, `callUpstream` and the header builder take
  an upstream and not the whole config, and `upstreamFor` fails closed rather
  than fall back to `default`. The upstream comes only from the matched
  product. Product matching is unchanged (the route, then the body's `model`
  where products share a route), and nothing else in the request, no header,
  query or other body field, changes which upstream is called. Two products on
  one route with different models may sit on different upstreams.
- **Redaction.** Every upstream's key is in `secretValues`, after the existing
  entries, so the logger, the console redaction and the handler remove it. The
  `started` line keeps `upstream_auth` for the default upstream (left out when
  there is none) and, with `UPSTREAMS` set, adds `upstreams`: the names, nothing
  else about them.
- **Shared response rules.** Status classification, the 5 MiB response cap,
  `UPSTREAM_TIMEOUT_MS` and the rule that an event stream not ending in
  `data: [DONE]` is failed apply to every upstream and have no per-upstream
  form.

### An upstream that refuses the merchant's key (#5154)

A paid call is forwarded with the merchant's key. When the upstream answers 401,
403 or 407, or 402, the buyer has already paid for a call that will fail the same
way, so the proxy stops asking for payment for the products on that upstream.
The state is per upstream (`upstream-health.ts`), so one upstream's refusal stops
only the products on it.

- **The stop.** One refusal on a paid call is enough. An unpaid request for a
  product on that upstream is answered 503 `merchant_not_ready` with
  `reason_code` (`upstream_auth_refused` for 401, 403 and 407;
  `upstream_payment_required` for 402) and `retry_after_s`, before any verify or
  settle call. A payment header presented while the upstream is closed is
  answered the same way and is not settled. A refusal seen on a free route (the
  502 path) is logged and does not stop paid products (owner decision 3,
  2026-12-05).
- **The payment that was refused keeps today's answer.** It is recorded failed,
  logged, and answered 200 `upstream_failed_after_settlement` with the retry
  information (section 8). Nothing about money that has moved changes.
- **The resume, with `UPSTREAM_CHECK_PATH` set.** The proxy probes that path
  every `UPSTREAM_PROBE_INTERVAL_MS` (30 s) and reopens only when the probe
  answers a 2xx, so no buyer pays for the test. The probe is started by the first
  request that arrives at or after the interval; a proxy with no traffic probes
  nothing. A probe that fails restarts the interval.
- **The resume, without a check path.** After `UPSTREAM_COOL_DOWN_MS` (60 s) the
  proxy issues challenges again and lets one paid call through. If that call is
  delivered the upstream reopens; if it is refused the proxy stays closed for
  another 60 s. A call that never reaches the upstream (a payment refused at
  verify, a settle that failed, no upstream slot) gives the trial back, so the
  next paid call may be the trial.
- **The boundary.** The state lives in the proxy process: a restart starts
  selling again, and the first paid call after it is the evidence that decides.
  A known key — a payment that already settled — is never gated: it keeps
  today's answer.
- **What is logged.** `upstream_refused_stop` (with `upstream`, `reason`,
  `upstream_status`, `resume` and `retry_after_s`), `upstream_refused_stay_closed`
  for a refused trial, and `upstream_resumed` (with `upstream` and `via`, `probe`
  or `paid_call`). The upstream's name is in these lines and never in a response;
  the key is in neither.
- **`/healthz`.** It stays 200 for a proxy that is up and carries
  `upstreams_refusing`, the count of refusing upstreams, only when it is above
  zero. It never carries their names: `/healthz` is public and the README keeps
  upstream names private. The discovery document is unchanged.
- **The 503's body.** `{ error: "merchant_not_ready", message, reason_code,
  retry_after_s }`, the shape Haven's MCP-merchant path reads
  (`packages/mcp-server/src/tools/support/mcp-context.ts`). The kit's other 503s
  send `retry_after_seconds`; this one carries `retry_after_s` because that is
  the name Haven reads. A Haven agent paying the kit over plain HTTP gets
  `MERCHANT_NOT_READY` from this: `haven_quote_x402`
  (`packages/mcp-server/src/tools/plain-http-x402.ts`) maps the shape with the
  same classifier the MCP-merchant path uses, carries the reason code and the
  retry hint, and creates no payment (#5174). A 503 that is not this shape keeps
  the generic answer.
- **What a Haven agent reads from a check refusal.** A `400`
  `sell_check_refused` (section 8) met before payment is reported as
  `MERCHANT_CHECK_REFUSED`, in a sentence built from the `code` alone (#5198);
  met on a paid request, the after-funding answer names the code. One classifier in the SDK
  (`merchantCheckRefusalFor`, `packages/sdk/src/merchant-completion.ts`) decides
  it for the plain-HTTP quote, the pay tool's unpaid request, the reported paid
  request and the SDK's own paid retry. Its test input is the proxy's own
  output (`packages/paywall-proxy/src/__fixtures__/sell-check-refusals.json`),
  which a proxy test holds equal to what the proxy answers. A change to that
  file runs the sdk, mcp and mcp-server suites in CI as well as the proxy's,
  since none of them depends on the proxy. The `429` of a used-up check allowance is not this shape and keeps the
  generic answer.

### Body size limits

- Request body: 1 MiB. A larger body is refused with 413 before settlement.
  Inference prompts are far smaller; the limit exists so an unpaid request
  cannot make the proxy buffer an arbitrary body.
- Response body: 5 MiB, the same cap Haven's hosted path applies to a delivery
  (`packages/sdk/src/merchant-egress.ts`). The proxy buffers the upstream
  response up to the cap. A response over the cap is a failed call: the buyer
  gets the post-settlement failure body with `reason: "response_too_large"` and
  the same payment can be retried, within the cap of three forwards, with a
  smaller output cap.
- Upstream deadline: 180 s for the whole call, headers and body together
  (`UPSTREAM_TIMEOUT_MS`, section 6), set so that the 110 s worst-case budget
  before the call plus the call stays inside the 300 s Haven's hosted path
  waits for a delivery. A call that
  exceeds it is failed.

### Limiting unpaid requests

Unpaid requests are limited per client IP: 60 requests a minute with a burst of
10, and at most 10 concurrent unpaid requests per IP. The client IP is the connection's peer
address, or, when `CLIENT_IP_HEADER` names a header the merchant's own front
proxy sets (`X-Forwarded-For`, `CF-Connecting-IP`), that header's value; for a
list, its rightmost entry, the one the merchant's proxy appended. Behind a
reverse proxy without that setting every request has the reverse proxy's
address, and the limit is shared by every buyer. Over the limit the proxy
answers 429 with `Retry-After` and no challenge. **A payment header that fails
verification counts against the same limit**, and so does one that matches a
known key but not its `authorizationDigest` (402 `payment_mismatch`): a header
that has not verified is not yet a payment, and anyone can sign one with an
empty key or rebuild one from a settled payment. Once an IP is over the limit,
its requests with an unknown key are answered 429 before they are reserved. A
header that verifies is not counted against this limit, because every hosted
Haven buyer reaches the merchant from Haven's own servers, one shared address,
and counting honest payments would throttle all of them together. (On a product
with a check, the check's own per-address allowance does count the header,
before it is verified: "The check's limits" below, #5215.) A 429 comes before
settlement, so a Haven buyer recovers through verify-then-sweep (section 8). **A request whose
header matches a known key's digest is never answered 429**, so a payer whose
payment settled can always retry from behind a busy shared address (section 6).
A payment that verified is its own limit.

**Two global caps bound the merchant's own cost, whatever address requests
come from.** Concurrent verify calls are capped at 16: a request with an
unknown key over that cap is answered 503 `at_capacity` before it is
reserved, so concurrent junk headers cost at most 16 verify calls in flight,
however they are timed. A request holds its verify token from before `reserve`
until verify returns, and gives it back on any earlier exit too: `reserve`
finding a known record, the chain-first read finding the authorization used,
or a chain read that times out or fails. Requests with a payment header do not
count toward the 10 concurrent unpaid requests per IP (a header that fails
verification still counts toward the 60 a minute and the burst of 10); the verify cap bounds them instead, so
Haven's shared address is not limited to 10 payments in flight. Concurrent
upstream calls are capped at 32, and **a request takes its upstream slot after
verify and before settle**, so a header that has not verified never holds one.
It waits up to 10 s; if no slot is free the reservation is released (the settle
call was never sent) and the request is answered 503 `at_capacity`, so nothing
is settled for a call that will not be served.

**A forward for a known key** (a proof-backed retry, the first forward of a
`settled` record, a stale takeover) takes a slot too, waiting up to 10 s, after
its proof is checked and before the nonce is retired or `beginForwarding`
runs. If none is free it is answered 200 `at_capacity_after_settlement` with
`retry_after_seconds: 10` and the challenge: no forward is used, the nonce is
not retired (the challenge carries the key's live nonce, the same one or a
fresh one under the 60 s rule), and the answer to a settled payment stays 2xx
(section 8). **Every request that takes a slot and does not forward gives it
back before it answers**: a failed nonce retire, a `beginForwarding` answer of
`in_flight`, `delivered` or `exhausted`, a settle that fails, or a settle
whose outcome is not learned within `SETTLE_RESOLVE_MS`.

**A residual this design does not solve: a per-IP limit cannot tell hosted
Haven buyers apart.** Every hosted Haven buyer reaches the merchant from
Haven's own servers, and that one address also sends their unpaid traffic:
Haven fetches each challenge itself on quote and pay, and a listed MCP merchant
gets an unpaid `initialize` too. Enough of that traffic, or about ten failing
headers in a burst from one broken or hostile Haven agent (a Haven agent holds
its own delegate key, so it can spend or cancel its authorization's nonce, or
move the delegate's funds, before Haven relays it), puts Haven's address over
the limit at that merchant. Every hosted Haven buyer's next payment with an
unknown key is then answered 429 for up to a minute, after Haven funded its
delegate. Nothing is lost, since each recovers through verify-then-sweep, but
the throttle is shared. Haven can limit failed relays per agent on its side;
whether the kit should exempt or separately limit a known Haven address is an
open owner question (section 13).

### Free routes' limits (#5130)

A free route has its own limits, separate from the per-address unpaid limit and
from the 32 upstream slots, so free traffic cannot take what payments need. A
free request counts against them whether or not it carries a payment header, and
the order is the per-address limits, then the route's rate, then the in-flight
cap; a request refused by an earlier limit takes nothing from a later one.

- **Per address:** 60 free forwards a minute with a burst of 10, and 10 at once,
  counted against the same client address the unpaid limit uses. Over it the
  answer is 429 `rate_limited`. Buyers whose free call goes through Haven's
  servers share one address, so they share this rate.
- **Per route, across all callers:** at most `rate_per_minute` forwards to the
  upstream in any 60 seconds for that route, whatever address they come from,
  with no burst above it. The default is 60; the products file sets it per route.
  Over it the answer is 429 `free_route_rate_limited` with `Retry-After`, and the
  upstream is not reached. The count is in memory, for the one process the kit
  runs as; a restart resets it. This is the one number that bounds what
  anonymous callers can spend on the merchant's upstream: the per-address rate
  does not bound a caller with many addresses, and the in-flight cap bounds
  concurrency, not volume.
- **In flight, across all callers:** 16 free forwards at once, taken without
  waiting and never queued with paid calls. Over it the answer is 503
  `free_at_capacity`, and the upstream is not reached.

A flood of free traffic therefore cannot take the per-address allowance or the
upstream slots a payment uses: a paid call is still verified, settled and served
while the free in-flight cap is reached, and a fresh payment from an address
that is flooding a free route is not answered 429 because of its free traffic.

### The check's limits (#5184)

A product's `sell_check` has its own bounds, separate from every limit above and
from the 32 upstream slots a paid forward uses.

- **An unpaid request's check draws from a per-address allowance:** 60 checks a
  minute with a burst of 10, counted against the same client address the unpaid
  limit uses. Over it the answer is 429 `rate_limited` with `Retry-After`, and
  the check is not made. It is a rate limit and never `unavailable`: a Haven
  buyer must be able to tell "ask again later" from "the merchant cannot
  answer".
- **A payment header the store does not know counts as unpaid (#5215, owner
  decision 2026-12-20).** Its key is the payer and nonce the caller wrote, which
  cost nothing to change, so it is no basis for an allowance: as first built,
  the check on such a header drew from a per-payment allowance keyed by them,
  and 40 forged headers from one address reached the merchant's check 40 times.
  For 40 unpaid requests the issue recorded 9; re-measured in the review of the
  fix it is 10, the burst. The check now draws from the
  same per-address allowance as an unpaid request's (`sellCheckUnpaidLimiter`,
  keyed by the client address), and its 429 is counted in `unpaid_traffic` as
  `sell_check_per_address`. One address holds at most 10 such checks in flight
  (`unpaidConcurrentPerIp`), counted on its own: it is not the address's 10
  unpaid request slots, so the rule above that a request with a payment header
  does not count toward those still holds.
- **A payment the store holds draws from its own allowance, of the same size,
  counted per payment.** That is a settled payment presented again
  (`forwardWithProof`). An honest payment needs at most three checks, because
  it is forwarded at most three times.
- **Each draws from its own cap on checks in flight, taken without waiting.**
  Three gates, one for unpaid checks, one for headers the store does not know
  and one for payments it holds, each holding at most 16 checks at once. A
  header nothing has verified never holds the gate of payments the store holds.
  It has a gate of its own, and not the unpaid one, so that a flood of plain
  unpaid checks still cannot stop the check of a first payment (#5184's owner
  decision 7, as far as it can hold once such a header counts as unpaid). One
  address cannot fill that gate, because 10 is fewer than 16;
  `sell-check-unverified.test.ts` pins that the two limits stay in that order.
  No gate is the 32 upstream slots: a check in flight never holds one, so many
  checks cannot stop a paid forward from getting a slot. Over a cap the answer
  is the same 429 `rate_limited` before settlement.

**The cost the owner accepted with #5215.** Every hosted Haven buyer reaches the
merchant from one shared address, so on a product with a check those buyers
share one allowance (60 a minute, a burst of 10) and one count of 10 in flight
for the check on a first payment. The unpaid request that fetches the challenge
draws from the same allowance, so one purchase of such a product takes two
checks from the address. Measured at the default limits, one address buys a
product with a check 5 times in a row where it buys one without a check 9
times (`sell-check-unverified.test.ts` pins both); by arithmetic the sustained
rate is 30 purchases a minute, where the per-payment rule allowed 60. A hosted
purchase that makes a second unpaid request (a quote, then the payment's own
challenge fetch) takes three checks; that count is read from the README's
description of the hosted tools and is not measured. A buyer answered 429 on
its check has had nothing verified or settled: the check runs before verify.
What is not bounded per address is unchanged: several addresses together can
still fill a gate, as they could before, and a first payment is then answered
429.

The check's own deadline is 5 s. It runs before the buyer pays, so it is short:
`UPSTREAM_TIMEOUT_MS` (up to 180 s) is far too long to hold a buyer who has not
been charged yet. A check that does not answer in time refuses the sale.

A 401 or 403 from the check does **not** feed the #5154 upstream-health state.
The check is an unpaid-path call, and only a paid call's refusal closes an
upstream (owner decision 3, 2026-12-05); a free route's refusal is logged and
does not either. The consequence is fail-closed and visible: a merchant whose
key is refused sees every checked sale refused with `unavailable`, and `check`
names the refused key on its `upstream` line.

### Streamed responses

The proxy buffers the upstream response in full and does not stream. A request
with `stream: true` is accepted; the upstream's SSE body is buffered and
returned as one body, and the buyer's client parses the events in order, just
not incrementally.

The reason is Haven's hosted path: it reads the merchant response into a string
in full, with a 5 MiB cap enforced while reading
(`packages/sdk/src/merchant-egress.ts`, `packages/sdk/src/mcp-merchant-transport.ts`),
so a stream would never reach a hosted buyer incrementally. Buffering also lets
the proxy choose the status code when the upstream fails after settlement,
which it cannot do once response headers are on the wire. Real streaming is
later work, and it needs a Haven-side change first.

### The output-token cap

The cap is carried by `max_tokens` in the JSON body of an OpenAI-compatible
chat completions request. Opper's compatibility endpoint
(`POST /v3/compat/chat/completions`) accepts both `max_tokens` and
`max_completion_tokens`; the proxy sets `max_tokens` to the product's
`output_token_cap` and, when the buyer's body carries `max_completion_tokens`,
sets that to the cap too. It never raises a value the buyer set lower.

The proxy refuses a request whose cap it cannot set, before settlement, with
400 and `reason: "cap_not_settable"`: the body is not a JSON object, the route
is not the product's route, or the product has a cap and the body is not a chat
completions request. It does not forward a request whose cap it could not set.
A JSON object with no `messages` field at all is the narrower answer
`messages_required`, with `field: "/messages"` (#4989): the field the cap is set
on is missing, not the shape of the request. A body that has a `messages` field
the cap still cannot be set on keeps `cap_not_settable`.

The cap is advisory on the upstream API. When the upstream delivers more than
was paid for, the merchant absorbs the overage: the price is fixed, the buyer
is not charged again, and the proxy does not truncate the answer (truncating
would corrupt the goods). The proxy logs `overage_tokens` from
`usage.completion_tokens` when the upstream reports it, and the merchant's
recourse is to lower the cap or raise the price.

The cap can also deliver nothing. On a reasoning model the hidden reasoning
tokens count toward `max_tokens`, so a capped call can spend the whole cap on
reasoning and return `content: ""` with `finish_reason: "length"` — measured on
`gemini/gemma-4-31b` at a cap of 300 (297 of 297 completion tokens were
reasoning), and at 1,000 and 2,000 on one prompt (#5108). `overage_tokens`
cannot see it, because the completion is under the cap. The proxy logs
`empty_answer` after a delivered chat completion whose first choice has
`finish_reason: "length"` and empty or absent `message.content`, with `key`,
`product_id`, `completion_tokens` and `reasoning_tokens` when the upstream
reports them, and never the content. A choice whose `content` is null but whose
`tool_calls` is non-empty is an answer, not an empty one. A product with no cap
logs nothing: the proxy did not truncate that call. A streamed (SSE) answer is
not JSON, so neither `overage_tokens` nor `empty_answer` fires on it. The
logging cannot throw: an unparseable body still delivers.

## 8. Refusals before settlement, and every answer after it

Haven's SDK classifies the answer to a paid retry
(`decidePostFundingMerchantAnswer` in `packages/sdk/src/merchant-answer.ts`,
used by `packages/sdk/src/merchant-completion.ts`): it is **accepted** when the
HTTP status is 2xx and the body carries no in-band refusal, which is a
payment-required challenge, `_meta` with `success: false`, or an `isError`
result with no settlement hash. Anything else is
`MERCHANT_REJECTED_AFTER_FUNDING`. A Haven agent paying by EIP-3009 has already
moved USDC to its delegate address before the proxy sees the request, so a
rejection after funding leaves money on the delegate. The buyer's recourse is
the shipped verify-then-sweep rule (#4062,
`docs/architecture/04-x402-payment-sequence.md`): check
`haven_get_payment_status` first, because the merchant may still redeem the
authorization within its window, and only then `haven_sweep_delegate`.

The proxy therefore follows one rule: **before settlement, refuse with the
narrowest 4xx or 503 and make no verify or settle call; once a payment has
settled, answer 2xx with a machine-readable body.** The only non-2xx answers
to a request whose key the store knows are the two where the payment has not
settled (503 `settlement_unknown` while that cannot be told yet, 402
`settle_failed` once its authorization has expired unsettled), and 402
`payment_mismatch` for a request whose authorization does not match the
record's, because that request is not the payment. The proxy's 2xx bodies carry an `error` field, never `isError`, a
challenge or `success: false`, so Haven reads them as accepted: a payment that
reached the merchant is never reported as rejected.

The order of checks on a paid request is: the body checks (the size, JSON,
`model`, the product's `input_schema` on the body as sent, then the cap); then
derive the key and look it up in the store. A known key is answered by the table
*For a known key* below (a body-check failure on a settled key is 200
`bad_request_after_settlement`), and a re-forward of a settled payment, after
the payer's proof, first compares its path with the one the payment was first
presented on (#5197; 200 `payment_bound_to_other_path`, no forward used) and
then runs the product's `sell_check`, before the upstream slot (#5184), so a
refusal is 200 `sell_check_refused` with no forward used. An
unknown key runs the product's `sell_check` before the payment checks below
(#5184), so a refusal is 400 `sell_check_refused` and nothing is verified or
settled; then the payment checks, the per-IP rate limit and the verify cap
(section 7), then reserve, the chain read, verify, the upstream slot wait, and
settle. An unpaid request runs the same body checks and the same check before it
is given the challenge, so a body or a target that fails them is refused before
a payment is ever signed.

### A way in, and a wrong method (#4989)

An agent given only the base URL has to be able to find the products. `GET /`
(unless the products file sells `GET /` or lists it as free) and every unknown
path answer 404 `unknown_route` with `discovery_url`: the absolute URL of the
discovery document, `<origin>/.well-known/x402`, which is where the products and
the free routes are listed. The origin is `PUBLIC_BASE_URL` when set, otherwise
the request's `Host`. It is still a 404 for an unknown path, and the discovery
document is still served outside `BASE_PATH`. #5130: a path that is neither a
product nor a listed free route is still answered 404.

A path that is served, but not with the request's method, is a 405
`method_not_allowed` with an `Allow` header listing the methods it is served
with, and `expected` carrying the same list. `HEAD` is not a served method (the
products file's methods are `GET`, `POST`, `PUT`, `PATCH` and `DELETE`), so it
gets the 405 too. `OPTIONS` answers 204 with the same `Allow` and no body.
Neither makes a facilitator call. Every route that matches the path counts,
literal or not, paid or free (#5129, #5130), so a path sold by
`GET /v1/items/latest` and `DELETE /v1/items/{id}` answers `Allow: GET, DELETE`,
and a free `GET /v1/items` beside a paid `POST /v1/items` answers
`Allow: GET, POST`.

### A free route (#5130)

A request on a route the merchant listed as free is forwarded without a payment,
whatever header it carries. It makes no verify, settle or chain call, writes
nothing to the consumed-payment store, sends no sale record and issues no
receipt. Its answer is the upstream's own status and body, with the same
response-header strip, 5 MiB cap and deadline as a paid call, and never the paid
wrapper; a text body and the header values go through the proxy's secret
redaction. The limits are section 7's *Free routes' limits*.

| Condition | Status | Body `error` |
|---|---|---|
| The route is at its rate across all callers | 429 | `free_route_rate_limited`, with `retry_after_seconds` and `Retry-After` |
| The address is over its free per-address limit | 429 | `rate_limited` |
| The free forwards in flight are at the cap | 503 | `free_at_capacity`, with `retry_after_seconds` and `Retry-After` |
| The upstream answered 401, 402 or 403 | 502 | `free_upstream_auth_refused`, with no upstream body or headers |
| The upstream failed, timed out, answered 407, or its body was over 5 MiB | 502 | `free_upstream_failed`, with no upstream body or headers |
| The request body is over 1 MiB | 413 | `body_too_large` |

An upstream 402 is never passed on as a payment challenge. An upstream 407 is
not observable through the proxy's HTTP client (the Fetch standard turns a 407
into a network error), so it is answered as a failed call. Each free forward
logs one `free_forward` line with the route as listed (never the query string)
and either `upstream_status` or the `reason` there is none, and never a secret.
#5154: the `reason` is `upstream_auth_refused` for 401 and 403 and
`upstream_payment_required` for 402, so a merchant can tell the two apart. A free
route's refusal is logged and does not stop paid products.

### A refused path parameter (#5129, #5155)

A parameter segment that contains an encoded slash or backslash (`%2F`, `%5C`,
any case), does not decode, or decodes to exactly the route's own parameter in
braces (`%7Bid%7D` on `/v1/items/{id}`: the template sent unfilled) is refused
before any challenge and makes no upstream call. The answer is 400
`invalid_path_parameter`, with `field: "path"` and a `next`; when the value is
the unfilled parameter, `next` names it ("replace `{id}` in the path with a
value"). It is answered when no route without parameters matches the path and
the path fits a template in every other segment, before the method is looked at,
so it is the same for every method, `OPTIONS` included. Any other value in
braces, such as a GUID written `{…}`, is an ordinary value.

#5155 adds a fourth reason: the route declares what the parameter's value may be
(section 3, *Path parameters*), and the decoded value is neither in the allowed
list nor matched by the pattern. The answer is the same 400
`invalid_path_parameter`, with `field: "path"`, a `next` that names the
parameter and says what is allowed, and `allowed` or `pattern` carrying the
declaration. It is answered at the same point, before the method is looked at,
which is why startup requires every route on one path to carry the same
declaration.

### The shape of a refusal (#4989)

Every refusal body is JSON with `error` (a code) and `message` (words), and may
add:

| Field | Meaning |
|---|---|
| `field` | The field the request got wrong. A JSON pointer into the body (`/messages`, `/model`) for a body refusal; a dotted path into the payment payload (`accepted.amount`, `payload.authorization.value`) for a payment refusal. |
| `expected` | What would be accepted: the models sold on the route, the quoted value, the methods a path is sold with. |
| `next` | What to do next, in words. |

Each field carries only what the discovery document or the challenge already
publishes, so the no-oracle rules below still hold.

The unpaid 402 body is one shape with every other 402: `error` is a code
(`payment_required`) and `message` is a sentence. The `PAYMENT-REQUIRED` header
is still encoded from the challenge itself, whose `error` stays the sentence
"Payment required", so the header is byte-identical to before.

### A contract wallet cannot pay (#5162)

A buyer whose paying address is a contract wallet signs through its contract
(ERC-1271), or through ERC-6492 before it is deployed. The shared check
(`verifyAuthorization` in `packages/merchant-payments/src/payment-checks.ts`)
verifies the EIP-3009 signature with viem's top-level `verifyTypedData`, which
recovers a signer from the signature and compares addresses. It makes no chain
call, and viem's own docstring for that function says it "Only supports
Externally Owned Accounts. Does not support Contract Accounts." The recovery
lands on the wallet's owner, never on the wallet, so the payment is refused
before Coinbase's facilitator is asked.

The refusal names the reason and the way out: `payment_invalid`, with
`field: "payload.authorization.from"` and a `next` that says to pay from an
ordinary key. The message is "Invalid EIP-3009 signature: it does not recover to
the payer address. This merchant cannot verify a contract wallet (ERC-1271)
signature; pay from an ordinary key." The check is shared, so the demo merchant
answers the same way.

**The token and the facilitator would accept it.** The kit's own check is the
only thing that refuses. Two sources, read on 2026-12-07:

- **USDC on Base Sepolia.** The implementation behind
  `0x036CbD53842c5426634e7929541eC2318f3dCF7e` is
  `0xd74cc5d436923b8ba2c179b4bCA2841D8A52C5B5`, verified on Sourcify with
  `FiatTokenV2_2` source. Its `EIP3009._requireValidSignature` calls
  `SignatureChecker.isValidSignatureNow`, which uses `ECRecover.recover` for an
  address with no code and `isValidSignature` (ERC-1271) for one with code. A
  deployed contract wallet's signature is accepted; an undeployed one has no
  code, so it is not.
- **Coinbase's facilitator.** `@x402/evm` 2.29.0, the version this repository
  pins, reads `getCode(payer)` in `classifyErc6492Payer` and verifies through
  `verifyHashSignatureWithCode`: ERC-1271 `isValidSignature` when the payer has
  code, ECDSA recovery when it does not. An ERC-6492 counterfactual payer is
  accepted only when its factory is in the facilitator's allowed list. It then
  simulates `transferWithAuthorization` on the token, so the token's answer is
  the one that decides.

**Not supported, and why.** Supporting contract wallets would add a chain read
to the check on an unpaid caller's request, which has to sit behind the same
limits as the kit's other work for unpaid callers (section 7). That is the
owner's decision, not this issue's: #5162 builds the pinning test, this finding
and the refusal. A Haven agent pays by EIP-3009 from its delegate address, which
is an ordinary key, so Haven buyers are unaffected.

### x402 version 1, beside version 2 (#5161)

A deployment setting, `X402_V1`, off by default (owner decisions of 2026-12-20
on #5161: accept version 1 during the pilot, and as an opt-in). Off, the request
path takes none of this section's branches and every answer is what it was:
`x402-v1-off.test.ts` pins the unpaid 402's header and body, the refusal a
version 1 payment gets, that a version 2 answer carries `PAYMENT-RESPONSE` and
no `X-PAYMENT-RESPONSE`, and the discovery document's `payment` block, and was
green on the tree before the setting existed.

Where the two versions differ, read from x402's version 1 specification
(sections 5.1 to 5.3, read 2026-12-20:
<https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v1.md>)
and from the pinned packages (`@x402/core` 2.29.0 and the legacy `x402` 1.2.0),
and written out in `x402-v1.ts`. The specification gives the body, the option's
fields and the payload; it does not name the two headers, which come from the
client source: version 1
carries the challenge in the 402's JSON body, names the network (`base-sepolia`)
where version 2 has a CAIP-2 id, has `maxAmountRequired` for `amount` and the
resource inside each option, sends the payment in `X-PAYMENT` as
`{ x402Version: 1, scheme, network, payload }` with no echoed option and no
resource, and reads the settlement from `X-PAYMENT-RESPONSE`.

With the setting on:

- **The challenge.** `send402` writes the version 1 challenge as the 402's
  body (`refusalWithV1Challenge`: `error` and `message` first, as on every 402
  of the kit). It is derived from the same challenge object as the header, so
  the two cannot disagree. The `PAYMENT-REQUIRED` header is encoded from that
  object exactly as before. One body cannot hold both shapes: the legacy
  client's schema refuses a version 2 entry in `accepts`. This is the visible
  cost of the setting, and why it is opt-in: a client that reads the version 2
  challenge from the body does not find it.
- **The payment.** `isV1Payment` is true only for a decoded header whose
  `x402Version` is the number 1. In `handleUnknownKey`, inside the block whose
  failures are answered 402 and charged to the address, `normalizeV1Payment`
  refuses an envelope with any field beyond the four, a scheme other than the
  quoted one, or a network name other than the quoted network's, and returns
  the payment with the one quoted option as `accepted`, the quoted resource,
  and the client's signed payload untouched. From there the code path is the
  version 2 one: `verifyCdpAuthorization` (signature over the authorization for
  the deployment's chain id and USDC contract, receiver, amount, window,
  nonce), the reservation, and `settleThroughCdp`. The facilitator is sent the
  version 2 form.
- **What stands in for the two echo checks.** A version 2 payment's `accepted`
  must equal a quoted option and its `resource.url` must equal the request's. A
  version 1 payment carries neither, and neither is signed in either version,
  so the quoted values are used and there is nothing of the client's to
  compare. No check on a signed field is skipped. The kit issues one option per
  product, and `normalizeV1Payment` refuses to run on a challenge with any
  other number.
- **The key.** Unchanged: `eip3009`, the chain id, the payer and the nonce
  (section 6). One authorization is therefore one payment whichever version
  wraps it.
- **The answer.** A response whose request presented a version 1 payment is
  remembered for the life of that request (`v1Answers`), and
  `paymentResponseHeader` adds `X-PAYMENT-RESPONSE` for it beside
  `PAYMENT-RESPONSE`, with the network's version 1 name, which is what the
  legacy client's settle-response schema parses. A version 2 request gets
  `PAYMENT-RESPONSE` only from the kit, also when the payment it presents was
  first made as version 1. `X-PAYMENT-RESPONSE` is not in the strip list of
  section 7, so an upstream's own header of that name passes through, as it
  did before; when the kit adds its own, the delivery path drops the upstream's
  first, so a version 1 buyer gets one value and it is the kit's (review of
  #5221: without the drop both were sent, the upstream's first).
- **Where it shows.** `started` carries `x402_v1: true`, `check` prints an
  `x402 version 1` line, and the discovery document carries `x402_versions`.

One live version 1 payment has been made (2026-12-20, Base Sepolia, the legacy
`x402` 1.2.0 client against a proxy on `localhost`, recorded on #5161): the
live facilitator settled the version 2 form. Not done: no version 1
client other than the legacy `x402` 1.2.0 and the V1 scheme client of
`@x402/evm` 2.29.0 has been tried, and no legacy HTTP wrapper has read the
kit's 402 (`x402-fetch` is not a dependency; its 1.1.0 source was read); the demo merchant is unchanged and refuses
version 1 as before (the version cross-check in
`packages/merchant-payments/src/payment-checks.ts` is untouched).

### Before settlement (unknown key)

| Condition | Status | Body `error` | Challenge? | Haven classification | Buyer recourse |
|---|---|---|---|---|---|
| No payment header, route is a product | 402 | `payment_required`, with `message`; the challenge is in `PAYMENT-REQUIRED` | Yes, in `PAYMENT-REQUIRED` | No payment yet | Pay the challenge |
| Payment header does not match the challenge (network, asset, `pay_to`, amount, product) | 402 | `payment_mismatch`, with `field` and `expected` when exactly one quoted option shares the payment's method, scheme and network | Yes | Rejected after funding if the agent had funded | Fix the field named; verify, then sweep the delegate |
| The payment header cannot be read, or decodes without the payload fields | 402 | `payment_invalid`; when it decodes, `field` names the missing field (`payload`, `payload.authorization`, `payload.signature`, `payload.authorization.<field>`) and `next` says what to send | Yes | Rejected after funding if funded | Fix the field named; verify, then sweep the delegate |
| The payer's signature does not recover to `payload.authorization.from`, which is what a contract wallet (ERC-1271) produces (#5162) | 402 | `payment_invalid`, with `field: "payload.authorization.from"` and `next` | Yes | Rejected after funding if funded | Pay from an ordinary key; a contract wallet cannot pay the kit |
| The facilitator rejects the payment at verify | 402 | `payment_invalid` | Yes | Rejected after funding if funded | Verify, then sweep the delegate |
| Settle failed and the authorization is unused (the facilitator answered a definite failure, and no transfer is found on the chain) | 402 | `settle_failed` | Yes | Rejected after funding if funded | Verify, then sweep the delegate |
| Route is neither a product nor a listed free route, including `GET /` | 404 | `unknown_route`, with `discovery_url` | No | Rejected after funding if paid | Read the products at `discovery_url`; verify, then sweep the delegate |
| A free route is at its rate across all callers | 429 | `free_route_rate_limited`, with `retry_after_seconds` and `Retry-After` | No | No payment yet | Retry after the time given |
| The address is over its free per-address limit | 429 | `rate_limited` | No | No payment yet | Retry after the time given |
| The free forwards in flight are at the cap | 503 | `free_at_capacity`, with `retry_after_seconds` and `Retry-After` | No | No payment yet | Retry shortly |
| A free call's upstream answered 401, 402 or 403 | 502 | `free_upstream_auth_refused`, with no upstream body or headers | No | No payment yet | Nothing was delivered; the merchant's key was refused |
| A free call's upstream failed, timed out, answered 407, or its body was over 5 MiB | 502 | `free_upstream_failed`, with no upstream body or headers | No | No payment yet | Retry shortly |
| A path parameter is refused: it contains `%2F` or `%5C`, does not decode, is the route's own `{name}` sent unfilled, or is not one of the values the route declares (#5129, #5155) | 400 | `invalid_path_parameter`, with `field: "path"` and `next`; `allowed` or `pattern` when the route declares one | No | Rejected after funding if paid | Replace the parameter with a value; verify, then sweep the delegate |
| The path is sold, but not with this method | 405 | `method_not_allowed`, with `expected` and an `Allow` header | No | Rejected after funding if paid | Retry with a method in `Allow`; verify, then sweep the delegate |
| The product has an `input_schema` and the body fails it: not JSON, a non-JSON Content-Type, or a schema rule (section 3) | 400 | `invalid_request_body`, with `errors` | No | Rejected after funding if paid | Fix the body named by `errors`; if funded, verify, then sweep the delegate |
| The product declares a `sell_check` and it did not answer `sell` (#5184) | 400 | `sell_check_refused`, with `code` (`not_found`, `not_allowed` or `unavailable`) | No | No payment yet; rejected after funding if a Haven agent funded its delegate | Nothing was settled; if funded, verify, then sweep the delegate |
| The product's check allowance or its in-flight cap is used up (#5184) | 429 | `rate_limited`, with `retry_after_seconds` and `Retry-After` | No | No payment yet; rejected after funding if a Haven agent funded its delegate | Retry after `Retry-After`; if funded, verify, then sweep the delegate |
| Body is not JSON (the product, or on a shared route any product on it, has no `input_schema`) | 400 | `bad_request` | No | Rejected after funding if paid | Verify, then sweep the delegate |
| The route sells by `model` and the body has none | 400 | `model_required`, with `field: "/model"` and `expected` listing the models sold on the route | No | Rejected after funding if paid | Send one of the models in `expected`; verify, then sweep the delegate |
| The route sells by `model` and the body's `model` is not sold there | 400 | `model_not_sold`, with `field: "/model"` and `expected` listing the models sold on the route | No | Rejected after funding if paid | Send one of the models in `expected`; verify, then sweep the delegate |
| Product has a cap and the body has no `messages` field | 400 | `messages_required`, with `field: "/messages"` | No | Rejected after funding if paid | Send a chat-completions body; verify, then sweep the delegate |
| Product has a cap and the body cannot carry it | 400 | `cap_not_settable` | No | Rejected after funding if paid | Verify, then sweep the delegate |
| Body over 1 MiB | 413 | `body_too_large` | No | Rejected after funding if paid | Verify, then sweep the delegate |
| Rate limit: an unpaid request, or an unknown-key payment header from an IP over the limit (section 7) | 429 | `rate_limited` | No | No payment yet; rejected after funding if a Haven agent funded its delegate | Retry after `Retry-After`; verify, then sweep the delegate if funded |
| Coinbase's facilitator gave no answer at verify, or the settle call was never sent (the reservation is released; nothing settled) | 503 | `facilitator_unavailable`, with `Retry-After` | No | Rejected after funding if a Haven agent funded its delegate | Retry the same header after `Retry-After`; otherwise verify, then sweep the delegate |
| No verify capacity (before reserve), or no upstream slot within 10 s after verify (the reservation is released; nothing settled) | 503 | `at_capacity` | No | Rejected after funding if paid | Verify, then sweep the delegate |
| The product's upstream refused the merchant's key (401, 403, 407) or asked for payment (402), and the proxy has stopped selling that upstream's products (#5154) | 503 | `merchant_not_ready`, with `reason_code` (`upstream_auth_refused` or `upstream_payment_required`) and `retry_after_s` | No | No payment yet; rejected after funding if a Haven agent funded its delegate | Retry after `retry_after_s`; verify, then sweep the delegate if funded |
| Proxy not ready (missing upstream key) | 503 | `not_ready` | No | Rejected after funding if paid | Verify, then sweep the delegate |

**Precedence with `input_schema` (#4988, #4989).** The product is picked by
`model` before its `input_schema` runs, so a missing or unsold `model` answers
`model_required` / `model_not_sold` whatever the schema says. `messages_required`
is the other way round: a product whose schema requires `messages` answers
`invalid_request_body` first, and `messages_required` applies to products
without a schema.

Every refusal body is JSON with `error`, a human `message`, and, where it
applies, `retry_after_seconds`, `field`, `expected` and `next` (see *The shape
of a refusal*). `invalid_request_body` adds `errors`: the
first failure the validator finds (Ajv's `allErrors` is off, so a large array
cannot build one error per element), and never more than 10 entries of `{ path, rule }`, each string at most 200 characters, where
`path` is a JSON pointer into the body (`""` for the body itself, and a
missing property named by its pointer) and `rule` is the schema keyword that
failed (`required`, `maximum`, `type`, …), or `json` when the body does not
parse, or `content_type` for a non-JSON Content-Type (`schema` is the fallback
when the validator names no keyword). Neither carries a value from the body;
`path` names a field by pointer, which can include a property name the buyer
sent when the schema validates arbitrary keys. Except for the two rows that come out of the
verify and settle calls themselves, the proxy never calls the facilitator for
a request it will refuse.

### For a known key, and after settlement

Every answer to a settled payment is 2xx, because the payment reached the
merchant. The two exceptions are the payments that have not settled, at the
end of the table. The body's `error` field carries the outcome:

| Condition | Status | Body `error` |
|---|---|---|
| Upstream answered 2xx (delivered) | the upstream's 2xx | none: the upstream's body, unchanged |
| Upstream answered a 3xx or a buyer-side 4xx (delivered, section 6) | 200 | `upstream_answered`, with `upstream_status`, `upstream_content_type`, and the upstream body under `upstream_body`: the parsed JSON when the body is JSON, otherwise the body as a UTF-8 string, or base64 with `upstream_body_encoding: "base64"` when it is not valid UTF-8 |
| Upstream call failed (section 6) | 200 | `upstream_failed_after_settlement` |
| Same payment presented while a call is in flight | 200 | `payment_in_flight`, with the challenge |
| Same payment presented after its call was delivered | 200 | `payment_already_delivered` |
| A forward for a known key (with a valid proof) and no upstream slot free within 10 s | 200 | `at_capacity_after_settlement`, with `retry_after_seconds: 10` and the challenge; no forward used, the nonce not retired |
| The payment's three forwards all failed | 200 | `payment_exhausted` |
| Any forward other than the reserving request's first (a retry, a stale takeover, a settlement found on the chain by a later request) without a valid `SIGN-IN-WITH-X` from the payer (section 6) | 200 | `payment_retry_needs_proof`, with the challenge; nothing forwarded, no forward used |
| Header matches a known key but not its `authorizationDigest`, or the authorization was used in a transaction that did not pay this merchant, or no transfer for it was found in the time this proxy could have settled it (a cancellation, a nonce spent elsewhere, or a transfer before `validBefore - 1,200 s`, #5132) | 402 | `payment_mismatch`: not this payment, so a refusal; the record is untouched. The chain refusal's `message` says what the search proved — no transfer found in that time — never that the authorization was not used to pay this merchant |
| Payment settled for a different product | 200 | `payment_used_for_other_product` |
| A settled payment presented with a valid proof on another path than the one it was first presented on (#5197, section 3); a record with no path is not refused | 200 | `payment_bound_to_other_path`, with the challenge and `retry`; not forwarded, no forward used, the nonce not retired, the product's `sell_check` not called |
| A settled payment whose re-presented body fails the body checks | 200 | `bad_request_after_settlement`, with the challenge, and `errors` when the failure is the product's `input_schema`; not forwarded, no forward used |
| A settled payment whose re-forward the product's `sell_check` refused (#5184) | 200 | `sell_check_refused`, with `code` (`not_found`, `not_allowed` or `unavailable`), the challenge and `retry`; not forwarded, no forward used |
| A settled payment whose re-forward the check's allowance or in-flight cap stopped (#5184) | 200 | `sell_check_rate_limited`, with `retry_after_seconds`, the challenge and `retry`; not forwarded, no forward used |
| Settle outcome not yet known (`settling`, `settlement_unknown`, no `AuthorizationUsed` event yet) | 503 | `settlement_unknown`, with `Retry-After`: not settled, so a refusal; Haven's verify-then-sweep checks status before sweeping |
| A `settlement_unknown` payment whose authorization expired with no event on the chain | 402 | `settle_failed`: nothing was paid, so this is a refusal, and the buyer verifies then sweeps |

### The upstream-failure answer

```json
{
  "error": "upstream_failed_after_settlement",
  "message": "The payment settled and the upstream call failed. Retry the same request with the same payment header and a SIGN-IN-WITH-X proof signed by the payer over the challenge below; it will be served without a second charge.",
  "payment": {
    "tx_hash": "0x9f2c4b1e7a3d5c8f0e6b2a4d7c9e1f3a5b7d9c0e2f4a6b8d0c2e4f6a8b0d2c4e",
    "chain": "eip155:84532"
  },
  "reason": "upstream_timeout",
  "retry": {
    "same_payment": true,
    "after_seconds": 0,
    "forwards_left": 2,
    "proof": "SIGN-IN-WITH-X"
  },
  "sign_in_with_x": { "...": "the CAIP-122 challenge the retry signs" }
}
```

The response carries the standard `PAYMENT-RESPONSE` header with the settlement
transaction hash, so Haven can anchor the evidence. `reason` is one of
`upstream_timeout`, `upstream_unreachable`, `upstream_status`,
`upstream_auth_refused`, `upstream_payment_required` (#5154: an upstream 402,
distinct from a refused key), `response_too_large` or `buyer_disconnected`. A body
shorter than its `Content-Length`, a stream error mid-body, and an
event stream that ends without `data: [DONE]` are reported as
`upstream_unreachable`: the upstream did not deliver a complete answer. The
same payment presented again, with a `SIGN-IN-WITH-X` proof signed by the
payer over the challenge in this answer, gets the call it paid for, within the
cap, because the store recorded `failed`.

**Who can present the payment again.** Any buyer that kept its payment header
and can sign a `SIGN-IN-WITH-X` proof with the payer key can.

**A Haven buyer does, in one case, since #5199** (owner decisions of
2026-12-20). When the SDK's own paid request gets a failed-call answer that
carries a challenge, it presents the same payment again, in the same call:

- **Where.** `packages/sdk/src/settled-call-retry.ts`, called from the paid
  request of the path that holds the payer's key, for an EIP-3009 payment. The
  hosted path has no key: there the agent is told how to do the same with
  `haven_sign_siwx`, in the skill text and in the answer of a recorded failed
  call (owner decision 3: guidance, no new tool).
- **What it signs.** One sign-in message per retry, composed by
  `packages/sdk/src/siwx.ts` from a challenge it validated against the URL just
  paid. That module is the signer's, moved to the SDK unchanged so that both
  use one validator and one composer; it refuses a URL that is not https and a
  challenge whose domain or URI is another origin's. No new consent is asked of
  the owner (owner decision 2): the signature moves no money.
- **Its limits.** Only for the host just paid and only for this payment. "This
  payment" is Haven's fact, not the merchant's: the retry starts only after
  Haven recorded the failed call, which it does only for a payment whose
  settlement it verified, and every answer acted on must name the same
  settlement transaction. At most two retries, and at most two signatures,
  whatever `forwards_left` the answer claims; the cap is per paid request. The
  same request to the same URL, through the same send path as the paid request.
  The sign-in signed has the shape of the challenge this proxy issues. An
  allow-list, checked before the validator: six fields and the chain, no
  others; a `domain` that is exactly the host of the URL just paid and a `uri`
  that is exactly its origin and path; a nonce of 16 to 64 lower-case hex
  digits (this proxy issues 32); `issuedAt` and `expirationTime` as plain UTC
  timestamps. The validator alone accepts a host in any letter case, any
  single-line URI of the right origin, any string `Date.parse` reads and an
  alphanumeric nonce of eight characters or more, which on a path with no one looking is
  room for a merchant's own words. The flattened form of the same challenge
  and timestamps without milliseconds are accepted too. The signer's
  tool, where an agent asks for the signature, keeps the validator's wider
  grammar.
- **Where it stops, by name.** `payment_exhausted`,
  `bad_request_after_settlement`, `sell_check_refused`,
  `sell_check_rate_limited`, `payment_bound_to_other_path` and
  `payment_used_for_other_product` stop it. `payment_already_delivered` and
  `payment_in_flight` each have their own stop and are not retried.
  `payment_retry_needs_proof` is retried with the challenge it carries, and
  `at_capacity_after_settlement` after the wait it names, bounded at 15
  seconds; both count toward the two. An answer with no challenge, a challenge
  that fails validation, a non-2xx, a settled answer for another payment, a
  settled wrapper under an unknown error, and a retry that cannot be sent all
  stop it. It never pays again.
- **The payment header** is the one in the paid request's own receipt object.
  The retry makes no copy of it and stores it nowhere, and sends it only where
  the paid request went. The SDK already holds that receipt, header included,
  in its idempotency cache until the authorization's `validBefore`
  (`x402-funding-leg.ts`, since #1618), and returns it to the caller; both are
  unchanged. A test walks the client after a call with a retry and after one
  without, and finds the header in that one place both times. It is not
  logged, and it is not put in any answer beyond what was returned before.
- **What is recorded and returned.** A delivered retry is recorded as any
  delivered answer, and that record closes the failed-call event written
  before the retry (section 8 of the payment-sequence document). A retry that
  does not deliver leaves the event open and the caller gets the FIRST answer,
  the 200 that said the call failed. The retry's own answer is never returned:
  a non-2xx out of a paid request reads to every caller as a refusal of the
  paid request, and the local tools act on that by paying again. A retry
  answer that is an in-band refusal under a 2xx is likewise not recorded as a
  rejection after funding.
- **What counts as delivered.** Any 2xx that is not a settled wrapper. A
  merchant can therefore make a retry read as delivered with an empty or
  non-JSON 2xx, as it could on the first answer: the cost is a wrong
  "delivered" on the owner's record, not money.

**What it does not cover.** The retry runs inside the one paid request. It does
not run for a payment whose settle outcome was unknown (503
`settlement_unknown`), for a proxy that restarted mid-settle or crashed
mid-forward, and nothing goes looking for a failed call later. (A second call
with the same idempotency key presents the cached payment again and is treated
like the first.) `resumeX402Payment` does not present the kept header either;
it re-signs
the same nonce, which the proxy refuses with 402 `payment_mismatch`. For those
cases the 2026-12-03 decision stands (section 13): the merchant's log
(`upstream_failed_after_settlement`) is where the merchant sees it, the kit's
`owed` command lists it from the store with its amount and product (section 6,
*The owed list*, #5245), and the merchant refunds by hand.

**What the buyer's side records since #5199.** The SDK no longer records this
2xx as an accepted delivery. It reads the answer with a closed-set classifier
(`packages/sdk/src/merchant-call-failed.ts`: status 200, an `error` from the
set of this section's settled-and-not-delivered answers, and a `payment.tx_hash`
that is the same transaction the `PAYMENT-RESPONSE` header names), reports the
merchant's settlement hash to Haven, which verifies it on-chain, and then
records the reconciliation event `merchant_call_failed_after_settlement`. The
owner sees the payment as needing attention, with a sentence saying the money
is with the merchant. Haven records the event only for a payment whose
settlement it has verified, so that sentence never rests on the merchant's
answer alone. When Haven does not record it (the settlement could not be
verified in the SDK's retry window, or the event's own post failed), the SDK
writes nothing in its place (owner decision 5 on #5199, 2026-12-21). The
accepted record would say delivered, and once written it makes the event
unrecordable. With no record the payment reads as confirmed, with no
`delivered`, and the event can still be recorded later. That holds while a
settlement gets recorded for it: the backend's settlement sweep, which runs on
a two-minute tick, attributes the merchant's transfer by the payment's derived
nonce. If none is recorded after the fifteen-minute grace window, the status
reads `funded_but_unsettled` / `retry_original_x402_request`, which is false
for such a payment. A resume then cannot pay the merchant twice: with the
delegate's funds gone the SDK refuses before contacting the merchant
(`X402AlreadySettledError`); otherwise it re-signs the same derived nonce, with
new validity times, which a kit proxy refuses with 402 `payment_mismatch`, and
the SDK records that as a rejected retry (existing behaviour, not introduced
here). Whether the sweep runs in a given deployment was read from the code, not
observed. Such a request takes up to about 7 seconds longer,
while the settlement report is retried. On the hosted path the agent reports the same thing itself,
with `haven_report_x402_outcome` and outcome `call_failed`.
`payment_in_flight`, `payment_already_delivered` and
`payment_used_for_other_product` are not in the set: none of them is a failed
call for the request.

**Which buyer paths read the wrapper (#5241).** Two do: the local SDK's own paid
request (and its settled-call retry), and the agent's report on the plain-HTTP
path, `haven_report_x402_outcome`. Since #5241 that report also refuses
outcome `accepted` for any settled answer that is not a delivery (the eight
failed-call answers, `payment_in_flight`, `payment_used_for_other_product` and
a settled wrapper under an unknown, non-empty `error` with a well-formed
`payment.tx_hash`), and so does the backend evidence
route for such a `merchantResponse`; a failed call is handed back as the same
call with outcome `call_failed`. `payment_already_delivered` may still be
reported `accepted`. The hosted MCP completion path
(`completeX402MerchantCall`) does not read the wrapper: it decides on the HTTP
status and the MCP tool result alone, and calls none of the classifiers. A kit
proxy never reaches it, because that path sends the paid request as a JSON-RPC
`tools/call` to a merchant with an MCP endpoint, and a kit proxy is a
plain-HTTP merchant whose discovery document has no `mcp_url`. Owner decision
of 2026-12-21: documented, not built. An SDK test whose name starts
`#5241 documented, not built`, in the hosted `completeX402MerchantCall`
characterization, pins today's result (a 200 kit wrapper there is read as
delivered, and delivery evidence is posted); revisit if an MCP merchant adopts
the wrapper.

## 9. The limits Haven's hosted path puts on a response

`packages/sdk/src/merchant-egress.ts` installs the strict hosted policy:

| Use | Timeout | Byte cap |
|---|---|---|
| `quote` | 15 s | 256 KiB |
| `mcpSession` | 15 s | 256 KiB |
| `discovery` | 5 s | 64 KiB |
| `delivery` | 300 s | 5 MiB |

The policy also allows at most 3 GET redirects, and every hop is checked
against the URL rules before it connects. The delivery
body is read into a string in full, with the cap enforced while reading
(`packages/sdk/src/mcp-merchant-transport.ts`), so a hosted buyer receives the
whole body at once and never a stream.

These bound the kit's token caps. The 5 MiB cap is roughly 1.3 million tokens
of English text, so it is not the binding limit. The 300 s delivery timeout is,
and the proxy's own 180 s upstream deadline (section 6) sits inside it: at 30
to 50 output tokens a second, an upstream call can produce about 5,400 to
9,000 tokens within 180 s. A product whose cap is above that is cut off by the
proxy's deadline, and the call counts as failed. The planned Opper demo's 1,000-token cap (#4892) is well inside both limits.

## 10. Settlement cost per call

Read from the vendor's pages on 2026-11-17:

- <https://docs.cdp.coinbase.com/x402/seller/facilitator> — the pricing table.
- <https://docs.cdp.coinbase.com/x402/support/faq> — what counts as a
  transaction.
- <https://docs.cdp.coinbase.com/x402/network-support> — supported networks,
  including Base Sepolia.

The vendor states:

- **Price per settled call:** $0.001 per onchain facilitator transaction after
  the free tier. Verification is always free. A `settle` call that returns 2xx
  counts as one transaction; a `settle` call that fails with 4xx or 5xx,
  including a payment declined by compliance screening, is not billed. Gas is
  paid on-chain separately.
- **Free allowance:** the first 1,000 onchain transactions each month are free.
- **Base Sepolia:** the CDP facilitator supports `eip155:84532` with `exact`,
  `upto` and `batch-settlement`. The x402.org testnet facilitator supports Base
  Sepolia `exact` and `upto` with no API key.

The kit uses `exact`, so one settled call is one onchain transaction and costs
$0.001 after the free tier.

The smallest product price at which settlement cost is at most a stated share
of the price:

| Settlement share of the price | Smallest price | Atomic USDC |
|---|---|---|
| 10% | $0.01 | `"10000"` |
| 5% | $0.02 | `"20000"` |
| 1% | $0.10 | `"100000"` |

The planned Opper demo (#4892) prices its inference product at $0.01
(`"10000"`), so settlement is 10% of the price after the free tier and zero for the first 1,000 calls each
month. A $0.001 product would net nothing, which is why the demo does not use
one.

## 11. The receipt

The kit returns the same receipt the demo merchant returns today, built by
the shared core's `buildReceipt` (`packages/merchant-payments/src/receipt.ts`,
which the demo merchant calls from `packages/demo-merchant-mcp/src/invoice.ts`), so Haven's buyer-side
accounting reads a kit receipt with no change: its reader
(`packages/backend/src/modules/accounting/receipt-statement.ts`, documented
field by field in `docs/operations/merchant-receipt-shape.md`) is the
contract, and the shape is not changed. The code moves into the shared core
with #4890; the kit's use of it is built in #4913, in
`packages/paywall-proxy/src/receipt.ts`, which assembles the core's parameters
and defines no VAT computation, no receipt-number derivation and no declaration
verification of its own.

The proxy sends the receipt as the `x-receipt-json` response header only:
the receipt's JSON, base64-encoded so the header stays ASCII-safe, on the
response to a successful upstream call (section 6's definition of delivered).
The Haven SDK captures it and relays it to Haven next to the payment evidence;
the encoded header stays well under the 64 KiB (decoded) at which the SDK
drops it and the backend refuses it.

The demo merchant also returns the receipt as rendered text, inside its MCP
tool result. **A proxy has no carrier for that text:** the response body is
the upstream API's goods, which the proxy passes through unchanged on a 2xx
(a 3xx or 4xx it wraps in its own JSON, section 8). The JSON is the
receipt; the text is a render of it, and the renderer moves to the shared core
with #4890, so any reader that wants the text renders it from the header.

The proxy removes `x-receipt-json` and `x-receipt-url` from the upstream's
response, so an upstream cannot pass off its own receipt as the kit's. A
receipt that cannot be built never fails a settled call: the header is left
out and the failure is logged.

The keys stay the demo's Swedish bookkeeping keys (`fakturanummer`,
`saljare`, `kopare`, `rader[]`, `belopp_exkl_moms`, `moms_procent`,
`moms_belopp`, `totalt_inkl_moms`, `momsbehandling`, `valuta`, and the rest of
`InvoiceJson`). Only the values change: they come from the deployment instead
of the demo merchant's seller (its built-in demo seller, or `MERCHANT_SELLER_*`
since #4856). The receipt names no Haven address or
contact.

### Where each field comes from

| Receipt field | Source |
|---|---|
| `saljare.name`, `address`, `org_nr`, `moms_nr` | Deployment configuration: `SELLER_NAME`, `SELLER_ADDRESS`, `SELLER_ORG_NR`, `SELLER_VAT_NR`. With a VAT rule configured, name, organisation number and VAT number are required: on Base mainnet the proxy refuses to start without them; on a test network it starts with a warning and sends no receipt. Base mainnet itself is refused at startup in this release (#5061), and the rule stays for go-live. Haven's accounting reads `name`, `org_nr` and `moms_nr` from this block. |
| The support line in the rendered text | Deployment configuration: `SELLER_SUPPORT_CONTACT`, the merchant's own contact, never Haven's. |
| `saljare.iban`, `bic` | Deployment configuration, optional (`SELLER_IBAN`, `SELLER_BIC`); empty when unset. |
| `saljare.crypto_address` | Deployment configuration: `PAY_TO`. |
| `betalningssatt` | Deployment configuration: the network name from `NETWORK`. |
| `momsbehandling`, `moms_procent` | Deployment configuration (`VAT_RULE`) applied to the payment's declaration (below). |
| `rader[].beskrivning` | Products file: `<name> — <description>` (the `id` when there is no name), with no billing period for a per-call product. The composed line is at most 300 characters (section 3). |
| `totalt_inkl_moms` and the line's total | The amount that settled: the consumed-payment record's `amount`, fixed when the payment was reserved at the products file's price then. A price changed later does not reprice the receipt (#5033). |
| `belopp_exkl_moms`, `moms_belopp`, the line's VAT figures | Computed from the settled price and the treatment (below). |
| `fakturanummer` (the receipt number) | The payment: `FAK-` and the settlement transaction hash modulo 10^16 as 16 digits, the demo's `receiptNumberForTransaction`. The same transaction gives the same number after a restart. |
| `ocr_nummer` | The payment: the receipt number's digits plus a Luhn check digit. |
| `fakturadatum`, `forfallodatum` | The payment: the date of `settledAt` in the consumed-payment store, and 30 days later, so a retry on a later day gives the same receipt. |
| `kopare.identifierare`, `kopare.roll` | The payment: the payer address, which for a Haven agent paying by EIP-3009 is its delegate address (`roll: agent_delegate`), as in section 5. |
| `kopare.deklaration` | The payment: present only when the request carried an `X-Tax-Declaration` that verifies against the payer, on the payment's chain, and is unexpired. Display only; a declaration that fails any check is treated as absent and never refuses the purchase. |
| `kopare.receipt_email`, `kopare.billing_address`, `kopare.shipping_address` | The paid request: present only when the merchant asked for the field in its challenge (`haven-checkout-details`, the shape [`13-checkout-details.md`](13-checkout-details.md) §2 fixes) and the request carried it in `X-Checkout-Details` (#4873). Display only; a malformed or oversized header is treated as absent and never refuses the purchase. The demo merchant is the first merchant that asks; the proxy does not ask yet, so its receipts keep their exact shape. |
| `blockkedje_referens`, `status` | The payment: the settlement transaction hash, and `Betald`. |

### The VAT rule is a deployment setting

`VAT_RULE` is set by the merchant. For the pilot it has one value:

- `SE_25_WITH_EU_REVERSE_CHARGE`: the demo merchant's rule, with its two
  treatments. Swedish VAT at 25% is taken out of the price (`SE_25`) when the
  request carries no accepted declaration or a Swedish one. An accepted
  declaration from another EU country moves the receipt to `REVERSE_CHARGE`:
  the full price is the net amount, VAT is 0% and zero, and the rendered text
  names both VAT numbers.

**A seller to whom neither treatment applies configures no rule, and the kit
then sends no receipt.** Haven's reader accepts a receipt only when it states
VAT figures (`receipt-statement.ts`), and a receipt stating a VAT of zero
would be read as a stated zero, which is a tax claim the kit has no basis to
make. With no rule there is no `x-receipt-json` header, the sale record
carries no `receipt_number` and no `vat_treatment`, and no seller details are
required. The proxy logs `receipt: off (no VAT_RULE)` at startup.

The merchant decides its own tax treatment. The kit applies the rule the
merchant configures and makes no tax decision of its own: it neither computes
a treatment the merchant did not choose nor files tax. The price never changes
with the treatment: VAT is taken out of the price, never added to it. A rule
for another jurisdiction is later work, added as a new `VAT_RULE` value.

### Amounts below the smallest unit shown

The receipt states USDC amounts to the atomic unit, six decimals with
trailing zeros trimmed (the demo's `formatUsdc`), and computes VAT in atomic
units: the net amount is the price times 100 / 125 rounded down, and the VAT
is the remainder. The lines therefore always add up to the price, and no VAT
amount is ever smaller than the smallest unit the receipt shows. A $0.01 call
under `SE_25` states `0.008` net and `0.002` VAT.

Where a reader shows fewer decimals than the receipt (a fiat amount in
cents or öre), a per-call VAT can round to zero there; Haven books its own
fiat value at settlement and does not take the merchant's. A buyer that makes
thousands of calls gets thousands of receipts, one per call. A periodic
statement that sums them is later work and is not designed here.

## 12. Running and monitoring the kit

What the merchant runs:

- the proxy process (the container image, or Node 24 from this repository),
  behind HTTPS on a public host name the
  merchant controls. A shared tunnel domain works but ranks lower in Coinbase's
  directory;
- the products file at `PRODUCTS_FILE`, and the settings: `NETWORK`, `PAY_TO` and
  `OPERATOR_NAME` (the proxy refuses to start without them, §3),
  `ENDPOINT_NAME` and `ENDPOINT_DESCRIPTION` (the discovery document's name and
  description, §4; the name defaults to `OPERATOR_NAME` and the description to a
  sentence built from the products file and the network, #5006), optionally
  `OPERATOR_CONTACT`,
  `UPSTREAM_BASE_URL` (where calls are forwarded), optionally `UPSTREAMS` with
  `UPSTREAM_<NAME>_*` for further named upstreams, which make the unprefixed
  upstream settings optional (section 7, *Named upstreams*, #5126),
  `BASE_PATH` (the path prefix the products' routes are matched under; empty by
  default), `UPSTREAM_API_KEY` (with `UPSTREAM_AUTH_HEADER` and
  `UPSTREAM_AUTH_SCHEME` when the upstream wants them; or `UPSTREAM_AUTH=none`
  for an upstream that needs no key, which refuses the other three), optionally
  `UPSTREAM_CHECK_PATH` (the cheap authenticated `GET` path `check` calls to
  prove the upstream key, joined onto `UPSTREAM_BASE_URL`; unset, the check
  reaches no upstream, #5108; each named upstream has its own `upstream <name>`
  line), Coinbase facilitator
  credentials `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` (the pilot settles
  through Coinbase's facilitator only, because the #4890 core is Coinbase's
  client; startup builds one auth header locally before it listens, so a secret
  that cannot sign refuses startup, #5060), `RPC_URL` (the chain reads that resolve a lost settle answer and a
  used authorization; it defaults to the public `https://sepolia.base.org` on
  Base Sepolia and stays required on Base mainnet, where real money would rest
  on a rate-limited public node, #5006; Base mainnet is refused at startup in
  this release, #5061, and the rule stays for go-live), `PAYMENTS_DB`, optionally
  `PUBLIC_BASE_URL` (the public origin the challenge's `resource.url` names; it
  must be `https` in
  production, and without it the proxy derives `http://<Host>`; Haven's
  signer answers a retry challenge only for an `https` origin), optionally
  `CLIENT_IP_HEADER` (the header a front proxy sets to the client's address,
  for the per-IP limits, section 7), `PORT` and
  `HOST`, `UPSTREAM_TIMEOUT_MS` (at most 180 s) and `RESERVATION_DEADLINE_MS`
  (at least the holder's 110 s worst case), which the proxy refuses to start
  outside those bounds, an empty `UPSTREAM_AUTH_SCHEME` sending the key bare
  (an `x-api-key` style header), optionally `VAT_RULE` with the seller settings (section 11) and `DIRECTORY_LISTING` with `ICON_URL` (section 4, off by default), and, for sales
  reporting, `HAVEN_SALES_URL` and `HAVEN_MERCHANT_KEY` (`SALES_OUTBOX`
  defaults to `sales-outbox.jsonl` beside `PAYMENTS_DB`, #5006);
- persistent disk for the consumed-payment store (`PAYMENTS_DB`) and the
  sales outbox (`SALES_OUTBOX`), used by exactly one proxy process at a time
  (the proxy locks `PAYMENTS_DB` at startup, section 6), so the deployment
  stops the old process before it starts the new one and never runs a second
  replica on the same store. A stop (`SIGTERM`, `SIGINT` or `SIGHUP`, #5156)
  stops taking connections and waits for every request handler in flight for
  up to the drain limit: the holder's 110 s worst case before the upstream call
  plus `UPSTREAM_TIMEOUT_MS`, 290 s by default, and for each answer to have
  left the process (`finish`), so a call that started before the signal ends
  with its own answer, sent whole, and its own record. It does not use
  `server.close()`, which in Node 24 also destroys connections it judges idle,
  among them one still writing a paid answer; it stops listening, ends idle
  connections, and ends each busy one when its answer is out. At the limit it
  cuts what is left; a paid call cut while waiting on its upstream is recorded
  `failed` (`buyer_disconnected`), never left `forwarding`, which is what the
  stop before #5156 did (measured: the buyer saw the socket close and the
  record stayed `forwarding`). It logs `stopping` and `stopped`
  (`cut_at_limit`, `still_open`). A second signal cuts at once; a paid call cut
  that way while still settling stays `settling`, as after a crash, and the
  next proxy resolves it from the chain (section 6, *Restart and crash
  answers*). A request on a connection that was still answering when the stop
  began gets 503 `stopping`. The process holds the lock
  until it exits, so the host must wait that long before it kills it
  (`docker run --stop-timeout 300`; Railway's `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`,
  default 0), and a replacement started during the drain exits with the locked
  message. Losing `PAYMENTS_DB` loses the one-call rule
  for payments already delivered, so it is backed up like any other
  ledger, by a disk snapshot or by a copy taken with the proxy stopped: the
  exclusive lock shuts every other process out of the file, readers included,
  so an external `sqlite3 .backup` cannot run while the proxy does, and the kit
  has no backup command of its own (#5158). A restored backup does not charge
  again for payments delivered after it: a later presentation finds the
  settlement on the chain and, never having sent it, does not forward it
  without a proof (section 6). With the payer's proof it forwards it once more,
  so such a payment can be served one more time than it was paid for, to its
  own payer only (observed for #5158). One `PAY_TO` per
  `PAYMENTS_DB`: two stores on one receiving address would each owe the payer
  a proof-backed call;
- a health route, `GET /healthz`, which needs no payment and reports
  readiness (the upstream key present, the store and outbox writable), the
  commit the build was made from (#5151), and, with sales reporting on,
  `sales.reporting`: what Haven last said about the Sales key, in `check`'s four
  words (`accepted`, `refused`, `Sales off for the account`, `not verified`),
  and the outbox depth (#5153). #5154: while an upstream is refusing the
  merchant's key it also carries `upstreams_refusing`, the count of refusing
  upstreams, and never their names. It carries no traffic counts: it is public,
  and per-product counts there would publish the merchant's demand;
- a pre-flight check, `haven-paywall-proxy check` (#5008), which the merchant
  runs with the proxy stopped before real traffic. It prints one line per check
  (`ok`, `fail`, `skipped` or `not verified`, and a reason in words) for the
  settings (the same `loadConfig` refusal startup makes), the products file (the
  same `loadProductsFile`, then the upstream cross-check of §7, the free-route rule and the reserved-path refusal of §3, *Refused routes*), the RPC's `eth_chainId` against `NETWORK`, the
  upstream (one authenticated `GET` to `UPSTREAM_CHECK_PATH`, and one line per
  named upstream to its own check path, classified by the
  live path's own `classifyUpstreamStatus`, so a refused key is named before a
  buyer pays, #5108; #5154: a 402 prints `asked for payment`, distinct from
  `refused the key`), the
  Coinbase key (one authenticated `GET …/supported`, and `exact` on the
  configured network), the Sales key (`POST /merchant/sales` with the body `{}`:
  `401` is a refused key, `403` is Sales off for the account, `400` with Haven's
  `error_code` is an accepted key, and nothing is written), and the store and
  outbox (the directory, and the store's exclusive lock when the file exists).
  It exits non-zero when any check fails, makes no call that can move money or
  settle, and never prints a secret or an error's message. It does not replace
  `/healthz`, which stays the running proxy's readiness probe.
  `check --products` (#5156) prints the settings and products lines only, with
  the same refusals; it opens no store and makes no network call, so it runs
  beside a running proxy and answers whether an edited products file would be
  accepted;
- the owed list, `haven-paywall-proxy owed [--json]` (#5245; section 6, *The
  owed list*), which the merchant runs with the proxy stopped, or with
  `PAYMENTS_DB` naming a copy of the store. It prints the payments that settled
  and were never delivered, and apart from them the ones whose settlement the
  store does not know: as text with a final count and USDC total per chain for
  the settled ones, or with `--json` as one JSON object per line. It reads
  `PAYMENTS_DB` itself and needs no other setting (not `loadConfig`); in the
  text output it reads `PRODUCTS_FILE` when set, for the products' names, and a
  products file that does not load costs only the names. It opens the store
  read-only, writes nothing, makes no network call and moves no money. It exits
  0 when the store was read, 1 when it was not (the variable unset, no file at
  the path, a directory at the path, a file that is not a payment store, a
  store in use by a running proxy, a store with an unfinished write), and 2 for
  any other argument list; `owed --help` prints the commands and exits 0. In
  the text output it escapes the characters the kit refuses in a products file,
  and a stored `validBefore` that is not a valid time is listed in words;
- the command line's own answers (#5151): `--help` (and `help`) prints the
  commands, one line each, and exits 0; `--version` (and `version`) prints the
  commit the build was made from — the same value the image's
  `org.opencontainers.image.revision` label carries, and the same value the
  `started` log line and `/healthz` carry, so a merchant reporting a problem
  can name the build without `docker inspect`; and `example-products` /
  `example-settings` print the two example files as they were at that commit,
  to standard output and nothing else, so `docker run … example-products >
  products.json` writes a usable file. The image carries the examples of the
  commit it was built from, not the ones on the repository's default branch
  (#5152). None of these reads a setting, opens `PAYMENTS_DB` or makes a
  network call, and none requires a setting to be present;
- a Haven account that receives the money, with Sales turned on (#4885) when
  the sales should appear on Haven's Sales page.

### Preview mode (#5160)

A developer who wants to see what the kit does can start it with no Coinbase
account at all. `PREVIEW=on` is one explicit setting, off by default, and it
changes three things:

- **Startup.** `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` are not required, and
  setting either with `PREVIEW=on` refuses startup, so the mode cannot be on by
  accident next to a real key. No facilitator client and no chain reader are
  built. Without `PREVIEW`, startup is exactly as before: a missing or unusable
  secret refuses with #5060's message.
- **What it serves.** `/healthz` (with `"preview":true`), the discovery document
  (with `preview: { takes_payment: false, statement }`), and the 402 challenge
  for every product — built from the same products file and the same settings as
  a real run, because issuing a 402 needs nothing from Coinbase. The `started`
  line carries `"preview":true`.
- **What it refuses.** Every request that presents a payment is answered `402
  preview_no_payment` before the payment's key is derived, before the store is
  read, and before any verify or settle call: nothing can settle and no sale
  record is written. `check` prints the `coinbase key` line as `skipped` with
  the reason, and still exits non-zero when another check fails.

It is local only. A `PUBLIC_BASE_URL` that is not a loopback origin refuses
startup, and a request whose `Host` is not a loopback name is answered `403
preview_local_only` without a payment request. The reason is the buyer's cost,
not the merchant's: a Haven agent pays only a public `https` URL, and on the
kit's EIP-3009 path it funds its delegate address before it presents a payment,
so a preview it could reach would cost it a funding leg on every attempt. A
tunnel that rewrites `Host` defeats the check; a buyer that reaches the preview
through one meets `preview_no_payment` and nothing is charged, but the proxy has
asked for a payment it cannot take. Haven's product-list read refuses an address
that is not public, so a preview cannot fill the Products tab or confirm the
first-run step on the Sales page.

**It is not a way to run without a facilitator.** Preview takes no payment at
all; it is a way to see the payment request. A paid call still needs the
merchant's own Coinbase developer key, and the 2026-11-20 decision on #5005
stands in its second sentence: there is no Haven-run facilitator. What that
decision's first sentence becomes is "requires the key to take a payment"
(owner decision, 2026-12-05, on #5160).

What the merchant monitors:

- **Settlement.** Verify and settle failures and facilitator timeouts; a
  burst means buyers are paying and not being served.
- **Upstream health.** The rate of `upstream_failed_after_settlement`,
  `payment_exhausted` and `payment_in_flight` answers, and any
  `upstream_auth_refused`, which means the merchant's own key is wrong. Every failed call is a payment
  the merchant owes a retry.
- **Buyers asked to pay (#5153).** The `unpaid_traffic` line: the requests
  answered without a payment, counted in memory and written as one line a
  minute (and once at shutdown), never one per request, and nothing for a
  minute with none. It carries `challenges` (the unpaid 402s, by product id; a
  402 refusing a payment header the buyer sent is not counted),
  `unknown_route` (404), `method_not_allowed` (405) and `rate_limited` (429, by
  the limit that answered: `unpaid_per_address`, `free_per_address`,
  `free_per_route`, `sell_check_per_address`, section 7). It never carries an
  address, a path, a query, a header or a body.
  `rate_limited.unpaid_per_address` is where hosted Haven buyers being throttled
  would show (section 13).
- **A product's check (#5184).** One `sell_check` line per check made, with
  `product_id` and `answer` (`sell`, or the code it refused with: `not_found`,
  `not_allowed`, `unavailable`). The check's own body is never logged, and
  neither is a value the buyer sent. A run of `unavailable` means the merchant's
  check route is down or its key is refused, and every checked sale is being
  refused; `check` names a refused key on its `upstream` line.
- **Stops (#5156).** A `stopped` line with `cut_at_limit` above 0: calls were
  still open at the drain limit, and a paid one among them is owed a retry.
- **Retry proofs.** The rate of `payment_retry_needs_proof` answers. A spike
  means strangers are replaying public payment headers, or paying buyers
  cannot sign the proof and are owed a refund by hand; `owed` lists those
  payments (#5245).
- **Overage.** `overage_tokens` in the log: a product whose answers often run
  over its cap is priced too low or capped too high (section 7).
- **Empty answers.** `empty_answer` in the log: a capped answer that came back
  empty because the hidden reasoning spent the whole cap (section 7). A product
  whose answers often come back empty needs a larger cap, or a model that does
  not reason.
- **Sales reporting.** What Haven says about the key: one probe after the
  proxy listens (`check`'s Sales-key call, which writes nothing and does not
  hold up startup) logs a `sales_key` line with the state, `source:
  "startup_probe"` and the reason, and `setting: "HAVEN_MERCHANT_KEY"` when the
  key is refused; after that each sale report Haven answers about the key (a
  401, a 403, an accepted record, or one of the route's own refusals of the
  record: 400 `invalid_request`/`invalid_record`, 409 `sale_record_conflict`,
  422 `no_payment_to_account`/`chain_mismatch`) moves the state, with
  `source: "sale_report"`, and a line is written only when it changes, so a key
  revoked while the proxy runs shows as `refused` at the next report. A 429 or
  no answer leaves it as it is (#5153). Then the outbox depth and
  `sales_report_refused` lines. The depth counts the records waiting for a replay — a record in its first delivery
  round is in the file but not counted — so a growing depth means Haven is not
  receiving the sales. A refused record with a 401 or 403 means the key is wrong
  or Sales is off for the account, and the record is kept; a refused record with
  any other status means its shape is wrong and it was dropped. The depth can
  stay above zero for up to an hour after Haven recovers, because the wait
  between replays grows to one hour, and `sales_outbox_gave_up.attempts` rises
  to up to 40.
- **Cost.** Coinbase facilitator usage against the 1,000 free transactions a
  month (section 10), and the upstream provider's spend.
- **Money.** The receiving account's balance in Haven against the settled
  calls in the proxy's log.
- **Listing**, only with `DIRECTORY_LISTING=on`: a route with no settled call
  for 30 days lapses from Coinbase's directory (section 4).
- **Disk.** The size of `PAYMENTS_DB` and `SALES_OUTBOX`, and the outbox's
  10,000-record bound.

Secrets (`UPSTREAM_API_KEY` and each `UPSTREAM_<NAME>_API_KEY`, the Coinbase credentials, `HAVEN_MERCHANT_KEY`)
are rotated by the merchant. The proxy never logs them. It reads them once, at
startup, so a rotated key — the Haven merchant key included — takes effect only
when the proxy is started again; a container must be created again, because
`docker restart` keeps the environment it was created with. Sale records in the
outbox carry no key and are sent with the key the proxy has at the time, so
records queued under a refused key go out after the restart, within the
outbox's 24 hours. The README's
*Changing a running deployment* has the routine (#5158).

## 13. What this document does not decide

- The sales ingest route's path (`POST /merchant/sales`) is settled by #4897 (section 5); the merchant key's format is #4896's.
- The licence and the distribution decision come after the pilot (owner decision on [#4884](https://github.com/d-hinders/Haven-AI/issues/4884)).
- Listing a deployment in Coinbase's directory, and any other directory, is outside the kit epic (#4884) and parked in #5254; section 4 names the fields and keeps them off by default.
- **Owner decision (2026-12-05, recorded on #5148):** per-IP limits cannot tell hosted Haven buyers apart, because they all reach a merchant from Haven's servers (section 7). The pilot accepts the shared throttle for now; the question is reopened only if a pilot shows Haven buyers being throttled. A request whose header matches a known key's digest is never answered 429 (section 7), so the exposure is unpaid and unverified requests. The evidence is read from the proxy's `unpaid_traffic` lines, `rate_limited.unpaid_per_address` (section 12, #5153): a run of those counts on a deployment Haven buyers use is what the shared throttle looks like.
- **Owner decision (2026-12-20, #5199):** the first of the cases below, a call that fails after settlement, is now retried by Haven's SDK in the same paid request, at most twice, with the proof (section 8). The other cases are unchanged.
- **Owner decision (2026-12-03):** a Haven buyer has paid for nothing, until a Haven-side retry path exists, whenever its payment needs any forward other than the reserving request's first, because that forward needs a `SIGN-IN-WITH-X` proof the SDK does not send yet (section 6). The cases: its call fails after settlement (section 8); its settle outcome is unknown, the proxy answers 503 `settlement_unknown`, and the settle lands later; the proxy restarts mid-settle, or the holder passes `RESERVATION_DEADLINE_MS`, and the settle had landed; the proxy crashes mid-forward; and Haven's own 300 s deadline passes first when every step runs to its limit (all section 6). **Decided 2026-12-03 (owner, recorded on #4884): the pilot accepts that.** The merchant refunds by hand from its log. A Haven-side retry (which would present the payment again with a `SIGN-IN-WITH-X` proof) is not built before the first live payment and is later work in #5254.
- A periodic statement that sums a buyer's per-call receipts is later work (section 11).
- ERC-7710 support, and advertising it when a facilitator supports it, is
  #5254's. The kit advertises EIP-3009 only.
- Opper's terms for the demo are checked in #4892 before the demo is shown
  outside Haven.
- The proxy's money-path classification is the owner's decision recorded on
  #4893: a control file until a QA scenario drives it, runtime once #4892
  deploys it with a harness address.

