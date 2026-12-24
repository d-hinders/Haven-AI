# @haven_ai/paywall-proxy

The merchant kit's paywall proxy: x402 in front of any HTTP API, settled through
the shared merchant payment core. A merchant that sells an HTTP API runs the
kit's container image, fills in a products file and a few settings, and accepts
x402 payments without changing their own code and without a Stripe account. The
money lands in the merchant's own Sales account.

## Preview: a 402 on localhost, with no account anywhere

You can see what the kit does before you have a Haven account, a Coinbase
account or a public address. Preview mode serves the discovery document and the
402 challenge for every product, and takes no payment.

1. **Get the code and build it.** Node 24 or newer. From a fresh clone:

   ```bash
   git clone https://github.com/d-hinders/Haven-AI.git
   cd Haven-AI
   npm ci
   npm run build -w packages/paywall-proxy
   export KIT="$PWD"
   ```

   `npm ci` installs the whole workspace from `package-lock.json`; without it
   the build stops at `sh: tsup: command not found`. The next two steps write
   their files into this directory, so the start command below finds them.
2. **Write a products file.** Copy [`products.example.json`](products.example.json)
   to `products.json` and keep a route you want to see.
3. **Write the settings.** Copy [`.env.example`](.env.example) to `.env`, then:
   - set `PREVIEW=on`;
   - set `PAY_TO` to any EVM address you control — your own wallet is fine. In
     preview it is only echoed in the challenge and receives nothing. The
     `.env.example` placeholder `0xYOUR_SALES_ACCOUNT_ADDRESS` is not a valid
     address and refuses startup, so replace it; the comment above it there
     describes the paid setup, where the address is your Sales account's, and
     preview needs no Haven account;
   - leave `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` out — setting either with
     `PREVIEW=on` refuses startup;
   - set `PRODUCTS_FILE=./products.json` and `PAYMENTS_DB=./payments.sqlite`;
   - leave `PUBLIC_BASE_URL` out, or set it to a loopback origin such as
     `http://localhost:8080` — anything else refuses startup.
4. **Start it:**

   ```bash
   node --env-file=.env "$KIT/packages/paywall-proxy/dist/index.js"
   ```

   What you should see: a `started` line carrying `"preview":true`.
5. **Ask for a product.** With the example products file:

   ```bash
   curl -s -i http://localhost:8080/v1/lookup
   # HTTP/1.1 402 Payment Required
   # PAYMENT-REQUIRED: <base64 challenge>
   # {"error":"payment_required","message":"Payment required","x402Version":2,...}
   ```

   `GET http://localhost:8080/.well-known/x402` is the discovery document, and
   `GET http://localhost:8080/healthz` carries `"preview":true`.
6. **Present a payment.** Any payment is refused with `402 preview_no_payment`
   before it is verified or settled: nothing is charged and no sale record is
   written.

What preview cannot do:

- **It is local only.** A request whose `Host` is not a loopback name is
  answered `403 preview_local_only`, without a payment request. A tunnel that
  rewrites `Host` defeats this: a buyer that reaches the preview through it
  meets `402 preview_no_payment` and nothing is charged, but the proxy has
  asked a Haven agent for a payment it cannot take — and on the kit's EIP-3009
  path the agent funds its delegate address before it presents one, so the
  attempt costs it a funding leg.
- **It cannot fill Haven's Products tab.** Haven's product-list read refuses an
  address that is not public, so a preview cannot fill the Products tab or
  confirm the first-run step on the Sales page. Do not enter a preview under
  **Product list address**.
- **It is not a way to run without a facilitator.** It takes no payment at all;
  a paid call needs your own Coinbase developer key
  ([Coinbase developer keys](#coinbase-developer-keys)).

For a paid call, go to
[Quickstart: a first paid call on Base Sepolia](#quickstart-a-first-paid-call-on-base-sepolia).

## Quickstart: a first paid call on Base Sepolia

Read [What the kit cannot do yet](#what-the-kit-cannot-do-yet) first: it lists,
in one place, what this release cannot do.

**This page may be newer than your image.** The README on `dev` describes the
newest `dev-` image. A `pilot-` image is built only at each release, so this page can describe a feature your image does not have
yet, and an image refuses a products file that uses a field it does not know.
Read the README and the example files that belong to your image instead:
[The files that match your image](#the-files-that-match-your-image) says where.
Where it matters, a feature's own section names the first image that carries
it.

You need:

1. A Haven account with Sales turned on, to receive into. This release runs on
   Base Sepolia only, so you and the paying agent both use Haven's dev
   environment:
   - Sign up and sign in on the dev dashboard,
     `https://haven-ai-frontend-git-dev-daniels-projects-f3327ba2.vercel.app`.
     Your passkey is bound to that exact domain and does not work on any other.
   - Do not use `haven-ai-frontend.vercel.app`: that is Haven's production
     dashboard, on Base mainnet.
   - Haven's dev API origin is `https://havenbackend-dev-8b95.up.railway.app`
     (you set it as `HAVEN_SALES_URL` in step 5).

   Step 1 under *Then* turns Sales on and gives you `PAY_TO`. The production
   setup on Base comes later.
2. Your own Coinbase developer keys: a CDP secret API key (key id and secret),
   created in the Coinbase Developer Platform. Haven does not offer its key.
3. An upstream HTTP API and its API key. For a first test call any public
   API that needs no key will do (set `UPSTREAM_AUTH=none`): Haven's
   2026-11-26 Railway test used the echo service `https://httpbin.org/anything`
   as `UPSTREAM_BASE_URL`.
4. An RPC URL for Base Sepolia, unless you use the public default
   ([Settings](#settings)).
5. Docker, and a public `https` address for the proxy: a Haven agent pays only
   a public `https` URL, never `localhost` or a private address. For a first
   test call, a quick tunnel from your own machine is enough (step 7).

Then:

1. **Copy the Sales account's receiving address.** Turn Sales on in **Settings →
   Business → Sales**, open **Sales → Setup → Receiving address** and choose
   **Show address**. It is `PAY_TO`.
   What you should see: the Sales account's address in the Receive dialog, and
   the Sales page's Overview. Every payment the proxy settles arrives there as
   USDC.
2. **Create your Coinbase developer keys.** In the Coinbase Developer Platform,
   create a secret API key ([Coinbase developer keys](#coinbase-developer-keys)).
   What you should see: the key listed in the CDP portal, and
   `coinbase key: ok (exact on eip155:84532)` when you run the check in step 6.
3. **Create a Sales key.** On **Sales → Setup → Sales keys**, create a key. It is
   `HAVEN_MERCHANT_KEY`, and it lets the proxy report each sale to Haven
   ([Sales reporting](#sales-reporting)).
   What you should see: `sales key: ok (the key was accepted)` when you run the
   check in step 6.
4. **Write the products file.** `<short-sha>` below is the tag you pin
   ([Which tag to pin](#which-tag-to-pin)). **Look at the tag before you run
   the command.** An image older than `dev-44b1e80`, `pilot-48a6ea0` among
   them, does not carry its examples: the command below answers
   `Unknown command`, exits 2 and leaves an empty `products.json`, and step 5's
   command has no settings example to print either. For such an image, skip
   both commands and take the two files from the repository at the image's
   commit instead
   ([The files that match your image](#the-files-that-match-your-image)). On a
   newer image, print the example the image carries — the one that matches the
   build you pinned — and edit it:

   ```bash
   docker run --rm ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> \
     example-products > products.json
   ```

   Running from source, copy [`products.example.json`](products.example.json)
   instead. Then set your routes, prices and descriptions
   ([The products file](#the-products-file)).
   What you should see: the proxy starts, and its `started` log line lists your
   product ids under `products`.
5. **Write the settings.** Running the image, print the settings example the
   image carries:

   ```bash
   docker run --rm ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> \
     example-settings > .env
   ```

   For an image older than `dev-44b1e80`, take `.env.example` from the same
   commit as the products file. Running from source, copy
   [`.env.example`](.env.example) instead. Docker
   reads it with `--env-file`; running from source, load it with
   `node --env-file=.env` ([Running from source](#running-from-source)). Inside
   the image, the proxy refuses to start without these:

   | Variable | Value |
   |---|---|
   | `NETWORK` | `eip155:84532` (Base Sepolia). |
   | `PAY_TO` | The address from step 1. |
   | `OPERATOR_NAME` | Who operates the endpoint. |
   | `UPSTREAM_BASE_URL`, `UPSTREAM_API_KEY` | Your upstream API and its key. An upstream that needs no key: set `UPSTREAM_AUTH=none` and leave `UPSTREAM_API_KEY` out. |
   | `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | The keys from step 2. |

   Also set these. The proxy starts without them, but the pilot needs the first
   two, every Haven buyer needs the third, and a buyer whose paid call failed
   needs the fourth:

   | Variable | Value |
   |---|---|
   | `HAVEN_MERCHANT_KEY`, `HAVEN_SALES_URL` | The Sales key from step 3, and Haven's dev API origin, `https://havenbackend-dev-8b95.up.railway.app`. Sales reporting is required for the pilot; it is optional only for a merchant that just wants to accept payments ([Sales reporting](#sales-reporting)). |
   | `PUBLIC_BASE_URL` | The public `https` origin the proxy is reached at. Without it the challenge names `http://` and the `Host` header, and a Haven agent will not pay a plain `http` origin. |
   | `OPERATOR_CONTACT` | A URL or address a buyer can use to reach you. Without it the discovery document's `on_failure_after_settlement` term says you published no contact, so a buyer whose paid call failed has nowhere to go ([The discovery document](#the-discovery-document)). |

   Delete the `PRODUCTS_FILE` and `PAYMENTS_DB` lines: the image sets both
   ([Run it as a container](#run-it-as-a-container)). Running from source, keep
   them ([Running from source](#running-from-source)). Every other setting has a
   default; [All settings](#all-settings) lists them.

   **Hosting on Railway?** Do not write a `.env` file. Put these settings in
   the Railway service's variables, and run the step 6 check on Railway, not
   on your machine. That way the Coinbase secret and the Sales key never sit in
   a file on your laptop. [Host it on Railway](#host-it-on-railway) has the
   steps. Then come back for step 8.
6. **Check the settings.** With the proxy not running:

   ```bash
   docker run --rm --env-file .env \
     -v "$PWD/products.json:/config/products.json:ro" \
     -v haven-kit-data:/data \
     ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> check
   ```

   `<short-sha>` is the tag you pin: see [Which tag to pin](#which-tag-to-pin).
   On an Apple Silicon Mac, add `--platform linux/amd64`.
   What you should see: one line per check, each `ok`, and exit code 0
   ([Check the deployment before real traffic](#check-the-deployment-before-real-traffic)).
7. **Run the proxy.**

   ```bash
   docker run -d --name haven-paywall-proxy \
     --stop-timeout 300 \
     --env-file .env \
     -v "$PWD/products.json:/config/products.json:ro" \
     -v haven-kit-data:/data \
     -p 8080:8080 \
     ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha>
   ```

   On an Apple Silicon Mac, add `--platform linux/amd64` here too.
   `--stop-timeout 300` gives a call in flight time to finish when the
   container is stopped ([Stopping the proxy](#stopping-the-proxy)).

   Then give it a public `https` address. Pick the one that fits:

   - **A first test call: a quick tunnel (test only).** Keep the container on
     your machine and put a Cloudflare quick tunnel in front. It needs no
     account:

     ```bash
     docker network create haven-kit
     docker network connect haven-kit haven-paywall-proxy
     docker run -d --name haven-kit-tunnel --network haven-kit \
       cloudflare/cloudflared:2025.10.0 tunnel --url http://haven-paywall-proxy:8080
     sleep 10   # the tunnel takes a few seconds to get its address
     docker logs haven-kit-tunnel 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com'
     ```

     Set `PUBLIC_BASE_URL` to the `https://….trycloudflare.com` address the
     last command prints, and `CLIENT_IP_HEADER=CF-Connecting-IP`, then recreate
     the proxy container (`docker stop haven-paywall-proxy && docker rm
     haven-paywall-proxy`, the `docker run` above, then `docker network connect`
     again). A new address can take a few minutes to resolve: wait, do not
     restart the tunnel. The address changes every time the tunnel starts, so
     update `PUBLIC_BASE_URL` and recreate the proxy each time. The tunnel works only while your machine runs: use it to test, never
     for real traffic. `CLIENT_IP_HEADER` can stay set when you later call the
     proxy on `localhost`: a request that carries no such header is counted
     against the connection's own address.
   - **Your own host.** Put your HTTPS front (your host's edge, or a reverse
     proxy) in front of port 8080 at `PUBLIC_BASE_URL`.
   - **Railway.** Railway runs the image itself, with its own recipe: a
     two-line Dockerfile, a volume, no published port and two more variables.
     It needs a paid Railway plan or an active trial. See
     [Host it on Railway](#host-it-on-railway).

   What you should see: `status: ok` on `/healthz`, your products in the
   discovery document, and a 402 whose challenge carries the product's `price`
   as `amount` and your `PAY_TO` as `payTo`. Nothing is forwarded upstream for
   an unpaid call. To check by hand, against your public address and one of
   your own product routes:

   ```bash
   curl -s https://<your-public-address>/healthz
   curl -s https://<your-public-address>/.well-known/x402
   curl -s -i https://<your-public-address>/<one-of-your-routes>
   ```

   For a `POST` route, send a body shaped like the product's `input_example`.
   On the machine the proxy runs on, the same three checks work without a
   public address:

   ```bash
   curl -s http://localhost:8080/healthz
   curl -s http://localhost:8080/.well-known/x402
   curl -s -i http://localhost:8080/<one-of-your-routes>
   ```
8. **See a first sale with the test buyer.** One command pays one of your
   products once, from a test wallet of your own, with x402's own client. It
   needs no second Haven user and, pointed at `http://localhost:8080`, no public
   address. [The test buyer](#the-test-buyer) has the three steps: a test key,
   faucet money, the command. For this run on `localhost`, leave
   `PUBLIC_BASE_URL` out, or set it to the loopback origin you call, such as
   `http://localhost:8080`: the challenge then names the address the test buyer
   calls. The proxy reads its settings when it starts, so restart it
   after you change it (in the container: recreate it, step 7), and set the public `https` origin of
   step 5 again before step 9: a Haven agent still needs it. A live run of the
   test buyer against `localhost` with `PUBLIC_BASE_URL` set to a public address
   has not been made. What you should see:
   - The script prints the product, the amount, the transaction hash and the
     status of the answer.
   - The proxy logs `payment_settled` and `payment_delivered` for that payment.
     A `sales_report_retry` line with status 425 may follow before
     `sales_report_accepted`; that is expected
     ([Sales reporting](#sales-reporting)).
   - The sale on your Sales page.

   This is your own test money and it counts as a sale. It did not come from a
   Haven agent, so it leaves three things unchecked: a public `https` address,
   an agent with an open budget, and the funding leg. Step 9 checks them.
9. **Pay once with a Haven agent.** The buyer must be a different Haven user
   from you. Before this step you need four things on that second user, set
   up as [A buyer for the first paid call](#a-buyer-for-the-first-paid-call)
   describes:
   - a second Haven account on the same dev dashboard;
   - an agent connected to it;
   - a budget with no recipient pin;
   - Base Sepolia test USDC on that account.

   Then give that agent the URL of one of your product routes and let it pay.
   What you should see:
   - The agent gets the upstream API's answer, with a `PAYMENT-RESPONSE` header
     carrying the settlement transaction hash.
   - The proxy logs `payment_settled` and `payment_delivered` for that payment.
   - The USDC arrives in your Sales account, and the transaction is visible on
     Base Sepolia.
   - The same payment header presented again gets `payment_already_delivered`:
     one payment buys one call.
   - The sale on your Sales page. To see your products on its **Products** tab
     too, enter your proxy's origin as the product list address
     ([The Products tab](#the-sales-account-and-its-receiving-address)).

Before you take real traffic, read [Running it for real](#running-it-for-real):
what you run, and what you monitor.

## What Haven does not do

- **Haven is not in the payment path.** The buyer pays your address directly,
  through Coinbase's facilitator. Haven does not relay, hold or forward the
  payment.
- **Haven does not hold your keys.** Your upstream API key, your Coinbase
  credentials and your receiving address are yours and stay in your deployment.
  Haven never supplies its own Coinbase key; you use your own.
- **Haven does not settle.** The proxy asks Coinbase's facilitator to verify and
  settle, and reads the chain when an answer is lost. Haven operates neither.
- Haven does not operate the proxy and receives nothing from it.

## Licence

The kit has no licence yet. A merchant in Haven's pilot may run and modify the
kit to evaluate Haven. Do not redistribute it. A licence comes before general
availability.

The kit is published as a container image. The npm package
`@haven_ai/paywall-proxy` is private and is not published; to run the kit without the image, see
[Running from source](#running-from-source).

## The parts

| Part | What it is | Required | In this release |
|---|---|---|---|
| Paywall proxy | This package. Answers an unpaid call with an x402 challenge, has the payment verified and settled by Coinbase's facilitator, then forwards the call upstream with your API key. | Yes | Yes |
| Products file | One JSON file mapping a route or model to a fixed price, with an optional output-token cap and a description. | Yes | Yes |
| Discovery document | A public, machine-readable list of your products, served by the proxy at `/.well-known/x402`. | Yes | Yes |
| Receipt | Your own receipt for a paid call, returned as the `x-receipt-json` response header. | When you configure a VAT rule | Yes |
| Sales reporter | After each settled call, a small record sent to Haven. | Required for the pilot | Yes |

## Running it for real

You run:

- The kit's container image, or Node 24 and this repository when you run from
  source.
- The proxy process, behind HTTPS on a public host name you control.
- A products file, and the settings listed in [Settings](#settings).
- Persistent disk for the consumed-payment store (`PAYMENTS_DB`). Exactly one
  proxy process uses it at a time: the proxy locks the file at startup and
  refuses to start while another process holds it. Deploy by stopping the old
  process before starting the new one, and never run two replicas on one store.
  A stop lets calls in flight finish first, when the host gives it time
  ([Stopping the proxy](#stopping-the-proxy)).
  Back the file up like a ledger: losing it loses the one-call rule for payments
  already delivered ([Back up and restore `/data`](#back-up-and-restore-data)).
- Persistent disk for the sales outbox (`SALES_OUTBOX`), when you report sales.
  It holds the records Haven has not accepted yet, so it belongs on the same
  disk as `PAYMENTS_DB` and is backed up with it.
- A Sales account that receives the money.
- Your own Coinbase developer (CDP) secret API key.
- An RPC URL for the network, unless you run on Base Sepolia: there the proxy
  uses the public `https://sepolia.base.org` when `RPC_URL` is unset.

You monitor:

- **Settlement.** Verify and settle failures, and facilitator timeouts. A burst
  means buyers are paying and not being served.
- **Upstream health.** The rate of `upstream_failed_after_settlement`,
  `payment_exhausted` and `payment_in_flight` answers, and any
  `upstream_auth_refused`, which means your own upstream key is wrong.
- **Buyers asked to pay.** The `unpaid_traffic` lines: how many buyers were
  asked to pay for each product, and how many requests were answered 404, 405
  or 429 ([Log output](#log-output)). Challenges with no settled calls after
  them mean buyers see your prices and do not pay; a run of
  `rate_limited.unpaid_per_address`, or of `rate_limited.sell_check_per_address`
  on a product with a check, can be hosted Haven buyers, who all reach you from
  one address.
- **Retry proofs.** The rate of `payment_retry_needs_proof` answers.
- **Overage.** `overage` log lines, when an upstream answer runs past the
  product's output-token cap.
- **Empty answers.** `empty_answer` log lines: a delivered chat completion whose
  `finish_reason` is `length` and whose content is empty, which on a reasoning
  model means the hidden reasoning spent the whole output-token cap. The line
  carries `completion_tokens` and `reasoning_tokens` when the upstream reports
  them, never the content. A streamed answer is not inspected.
- **Sales reporting.** What Haven says about the key (`sales_key` lines and
  `sales.reporting` on `/healthz`), the outbox depth (`/healthz` and the
  `sales_outbox_*` lines) and `sales_report_refused` lines. The depth counts the records waiting
  for a replay — a record in its first delivery round is in the file but not
  counted — so a growing depth means Haven is not receiving the sales. A refused
  record with a 401 or 403 means the key is wrong or Sales is off for the
  account, and the record is kept; a refused record with any other status means
  its shape is wrong and it was dropped. The depth can stay above zero for up to
  an hour after Haven recovers, because the wait between replays grows to one
  hour, and `sales_outbox_gave_up.attempts` rises to up to 40.
- **Cost.** Coinbase facilitator usage against the 1,000 free transactions a
  month, and your upstream provider's spend.
- **Money.** The receiving account's balance in Haven against the settled calls
  in the proxy's log.
- **Disk.** The size of `PAYMENTS_DB` and `SALES_OUTBOX`, and the outbox's
  10,000-record bound.

## The Sales account and its receiving address

Sign in to Haven's dev dashboard (the URL is in the
[Quickstart](#quickstart-a-first-paid-call-on-base-sepolia)) and turn Sales on:
**Settings → Business → Sales**. Haven creates the Sales account the money
arrives in.

Then open **Sales → Setup → Receiving address** and choose **Show address**.
Copy that address. It is `PAY_TO`.

**The Products tab.** Haven lists your products on the Sales page's
**Products** tab once it knows where your proxy runs. Once the proxy is up,
enter its public origin, `PUBLIC_BASE_URL` with no path, under **Sales → Setup →
Product list address**. Haven reads [the discovery document](#the-discovery-document)
from `<origin>/.well-known/x402` and lists what it finds. An account has one
product list address, and saving a different one marks every product the old
address listed as *No longer offered*; past sales keep their names. Without an
address, sales still arrive and show the product the sale record names.

## Coinbase developer keys

The proxy settles through Coinbase's facilitator, so it needs a **secret API
key** from your own Coinbase Developer Platform (CDP) account. Haven does not
supply its key.

Open the CDP portal's API keys page,
<https://portal.cdp.coinbase.com/projects/api-keys> (checked 2026-11-23: an
unauthenticated visit redirects to the portal's sign-in with that path), and
create a **Secret API key** — the server-side key type, not a Client API key.
Set it up like this. These are the settings Haven used for a key that settled on Base Sepolia:

| Setting | Value | Why |
|---|---|---|
| Signature algorithm | **Ed25519**, the portal's default | The client accepts either an Ed25519 key or an ECDSA PEM, and an Ed25519 secret is one base64 line, which fits a Docker `--env-file`. |
| Mode | **Live** | A Live key settled on Base Sepolia in Haven's own test; a Sandbox key has not been tried. |
| IP allowlist | **Allow requests from any IP address** | A Railway service has no fixed outbound IP unless you enable static outbound IPs. |
| Permissions | Leave **Trade**, **Transfer**, **Receive**, **Export** and **Manage** unticked | A leaked key with them could move the Coinbase account's funds, or export or re-permission its CDP wallets. *View* is ticked by default; if verify or settle is refused without it, tick it. |

Check each setting on the page when you create the key. The portal's layout
changes, and this table records the settings Haven's key was created with, not
a promise about today's form.

The modal shows the key's **ID** and its **secret**. The ID is
`CDP_API_KEY_ID`; the secret is `CDP_API_KEY_SECRET`. Copy both from the modal:
the portal does not download a key file by default.

**In a Docker `--env-file`.** The file holds one line per variable, so the
secret must be one line. An Ed25519 secret is one base64 line and fits:

```
CDP_API_KEY_ID=…
CDP_API_KEY_SECRET=…
```

The ID is shown either as a UUID (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, what
the portal issued in Haven's own test on 2026-11-24) or in the
older `organizations/…/apiKeys/…` form; the kit accepts both.

An ECDSA secret is a PEM block of several lines, and `--env-file` cannot carry
it: use an Ed25519 key for the container path.

**In a Railway variable.** Railway keeps a multi-line value: a PEM pasted into
the variable arrives in the container with its line breaks intact (checked
2026-11-23 on a Railway service). Either key type works there; Ed25519 is still
the simpler one.

The proxy reads the pair once, at startup, and builds one auth header locally
before it listens. A secret that cannot sign — the `.env.example` placeholder,
or well-formed junk — refuses startup, naming `CDP_API_KEY_SECRET` and never
printing its value. The same dry run is the first half of the `coinbase key`
check ([Check the deployment before real traffic](#check-the-deployment-before-real-traffic)).

## The products file

Copy [`products.example.json`](products.example.json) and edit it. The file is
JSON, read from `PRODUCTS_FILE`. The proxy refuses to start when the file is
missing, is not valid JSON, or fails validation, and the refusal names the
product and the field. A file it cannot read says which way: no file at the
path (check the path, and that the file is mounted into the container), a
directory instead of a file, or a file this user may not read.

| Field | Required | Meaning |
|---|---|---|
| `version` | Yes | The products-file schema version. `1` is the only version. |
| `products[].id` | Yes | Stable, unique, lower-case identifier. It is the key the discovery document lists. |
| `products[].name` | No | Human name. When absent the document omits it; the receipt line and the sale record use the `id`. |
| `products[].route` | Yes | `METHOD /path`, matched against the request's method and path after `BASE_PATH`. A whole segment written `{name}` is a path parameter, so one product can sell a family of paths such as `GET /v1/items/{id}` ([Path parameters](#path-parameters)). A route with no brace is matched exactly, as before. There is no wildcard: a `*` in the path is refused when the file is loaded, and the refusal names the route, so a path with a literal `*` in it cannot be sold. A `GET` route that would be served at a path the proxy answers itself, such as `/healthz`, is refused too ([Paths the proxy answers itself](#paths-the-proxy-answers-itself)). The discovery document lists it with `BASE_PATH` in front, so the listed route is how a buyer calls the product. |
| `products[].model` | No | When present, the request body's `model` must equal it, or the request is refused before settlement. |
| `products[].price` | Yes | The price in whole atomic USDC units, as a decimal string. USDC has 6 decimals, so `"10000"` is $0.01. A JSON number is refused. |
| `products[].output_token_cap` | No | The maximum output tokens one purchase buys. Required for an inference product. |
| `products[].description` | Yes | Shown in the 402 challenge and in the discovery document. The receipt line joins the name and the description and is at most 300 characters. |
| `products[].input_example` | No | An example request body, carried into the discovery document. It must pass the proxy's own checks, because a directory probes the route with it. |
| `products[].input_schema` | No | A JSON Schema (draft 2020-12) the request body must pass before the proxy quotes or settles. Also carried into the discovery document. |
| `products[].output_example` | No | An example response body, for the same block. |
| `products[].output_schema` | No | A JSON object describing the shape of the answer. Carried into the discovery document only: it is served, never enforced. A value that is not a JSON object is refused at startup, naming the product. |
| `products[].path_parameters` | No | What each path parameter's value may be, by parameter name ([Path parameters](#path-parameters)). Each entry is either `{ "allowed": ["…"] }` or `{ "pattern": "…" }`. A declaration for a parameter the route does not have, an empty list, and a pattern the language does not support are refused at startup, naming the product. |
| `products[].upstream` | No | The name of the upstream this product is forwarded to ([Named upstreams](#named-upstreams)). Absent: the default upstream, the `UPSTREAM_*` settings. A name the deployment does not configure is refused at startup, naming the product and the name. Never shown in the discovery document. |
| `products[].sell_check` | No | A `GET` route on this product's own upstream that the proxy calls **before** it asks for payment, with the request's path parameters and nothing else, and which answers `sell` or refuses ([A check before the buyer pays](#a-check-before-the-buyer-pays)). Every parameter it names must be one the product's route has. A route that is not a `GET`, a parameter the route does not have, and a check route that a sold or free route can match are refused at startup, naming the product. Never shown in the discovery document. |
| `free_routes[]` | No | Routes the proxy forwards **without** a payment ([Free routes](#free-routes)). Each entry names its `route` and, optionally, its `upstream`, `rate_per_minute` and `path_parameters`. A route that is neither a product nor a listed free route is still answered 404. |
| `free_routes[].route` | Yes | `METHOD /path`, with the same grammar and the same `{name}` path parameters as a product's route. Matched as one set with the products: a route that is both, or two templates that can match the same path with one method, refuse startup. |
| `free_routes[].upstream` | No | The name of the upstream this free route is forwarded to. Absent: the default upstream. A name the deployment does not configure is refused at startup, naming the route. A free route with a `{name}` parameter may not name an upstream whose auth is not `none`. Never shown in the discovery document. |
| `free_routes[].rate_per_minute` | No | At most this many forwards to the upstream in any 60 seconds for this route, across all callers, with no burst above it. A whole number from 1 to 100000. Default `60`. |
| `free_routes[].path_parameters` | No | The same declaration as `products[].path_parameters`, for a free route's parameter ([Path parameters](#path-parameters)). |

The network is one setting of the deployment, not a field per product. A
products file that names a network is refused at startup.

**Give every product that takes a body an `input_schema`.** With one, the proxy
checks each request body against it before it answers with a price and again
before it settles a payment, so a buyer is never charged for a body your API
cannot serve. The body must be JSON, sent as `application/json` (or an `application/…+json`
type) or with no Content-Type; a `text/plain` body is refused. A body that
fails is answered 400 `invalid_request_body` (a payment the proxy already
settled gets 200 `bad_request_after_settlement` instead), with an `errors` list
of `{ path, rule }`: the field, as a JSON pointer, and the schema rule it
failed; the proxy reports the first failure it finds. The list never repeats
a value the buyer sent, though a path can contain a property name they sent
when your schema validates arbitrary keys. **Without a schema the proxy cannot
refuse a body before payment**: it forwards whatever it is sent. A schema with
`"additionalProperties": false` also refuses a field your API does not accept,
so a buyer is not charged for a body your API answers 400 to.

The dialect is JSON Schema draft 2020-12. At startup the proxy refuses, naming
the product: a schema it cannot compile; an unknown keyword; a `$ref` that
points outside the schema (only `#...` references, so loading never makes a
network call); `input_schema` on a `GET` or `DELETE` route, which has no body;
and an `input_example` that fails its own schema. `format` is not checked.
Three things that fail startup when you paste a schema from elsewhere: a
`"$schema"` naming draft-07 (or any dialect other than 2020-12), OpenAPI's
`example` keyword (2020-12 spells it `examples`), and `x-*` extension keys.
Remove them.

### Paths the proxy answers itself

The proxy answers two requests before it looks at your routes: `GET /healthz`,
its readiness probe, and `GET /.well-known/x402`, the discovery document. With
`HAVEN_LISTING_PROOF_URL` and `HAVEN_LISTING_PROOF` set it answers a third,
Haven's domain-proof file, at the path in that URL
([Get listed in Haven's catalogue](#get-listed-in-havens-catalogue)). They all
sit outside `BASE_PATH`. A `GET` product or a `GET` free route served at one of
these paths would load and not be served there, so the proxy refuses to start,
`check` prints `products: fail`, and the refusal names the route and the path.
A route there with another method, such as `POST /healthz`, does receive its
requests and is not refused.

What is compared is the path the route is **served** at, which is `BASE_PATH`
followed by the route's path. So `BASE_PATH=/.well-known` with the route
`GET /x402` is refused, and so is `BASE_PATH=/healthz` with the route `GET /`
(that route would still answer at `/healthz/`, with the trailing slash, but
`/healthz` itself is the health answer, so it is refused).
With `BASE_PATH=/api`, the route `GET /healthz` is served at `/api/healthz` and
is fine. A route with a parameter in that position, such as `GET /{page}`, is
not refused: it serves every other value, and a request for `/healthz` still
gets the health answer.

## Path parameters

A route can sell a family of paths instead of one. Write a parameter as a whole
segment in braces:

```json
{ "id": "item", "route": "GET /v1/items/{id}", "price": "30000", "description": "One item." }
```

`GET /v1/items/123` is then quoted this product's price, and the challenge's
`resource.url` ends in `/v1/items/123`. The discovery document lists the route
as the file writes it, `GET /v1/items/{id}`, with `BASE_PATH` in front; a buyer
calls it with each `{name}` replaced by a value. A route with no brace is
matched exactly, as before.

**The grammar.** A parameter is a whole segment `{name}`, where `name` matches
`[A-Za-z_][A-Za-z0-9_]*`. A brace anywhere else refuses startup, naming the
product: an unclosed or stray brace, an empty name, a parameter that is only
part of a segment (`/items/x{id}`), and the same name twice in one route. There
is no way to write a literal brace. `haven-paywall-proxy check` refuses the same
file. A parameter is the only way to sell a family of paths: there is no
wildcard, and a route with a `*` in it is refused the same way.

**One segment, and precedence.** A parameter matches exactly one non-empty path
segment, so `GET /v1/items`, `GET /v1/items/` and `GET /v1/items/1/extra` are
404 `unknown_route` for `GET /v1/items/{id}`. For one method, a route without
parameters wins over a route with them: with `GET /v1/items/latest` and
`GET /v1/items/{id}` both in the file, `GET /v1/items/latest` is quoted the
literal product's price. The 405 and `OPTIONS` answers count every route that
matches the path, literal or not, so `Allow` lists every method the path is sold
with.

**Two startup rules.** Two routes that are the same up to parameter names
(`POST /a/{x}` and `POST /a/{y}`) are one route, so the existing rule applies:
each product must name a different `model`. Two different routes with parameters
that can match the same path with the same method (`GET /a/{x}/b` and
`GET /a/c/{y}`) refuse startup and name both products, because the price would
be ambiguous.

**What a parameter value may be.** The proxy refuses, before any challenge and
with no upstream call, a parameter segment that contains an encoded slash or
backslash (`%2F`, `%5C`, any case), does not decode, or decodes to exactly the
route's own parameter in braces (`%7Bid%7D` on `/v1/items/{id}`: the template
sent unfilled). Any other value in braces, such as a GUID written `{…}`, is an
ordinary value. The refusal is 400 `invalid_path_parameter`, with
`field: "path"` and a `next`; when the value is the unfilled parameter, `next`
names it. It is answered when no route without parameters matches the path and
the path fits a template in every other segment, before the method is looked at,
so it is the same for every method, `OPTIONS` included.

A segment that is `.` or `..`, encoded or not, never reaches the matcher: URL
parsing removes it, so `/v1/items/%2e%2e/other` arrives as `/v1/other` and is
matched, quoted and forwarded as that path.

**What a value may be.** A route may declare, per parameter, either the values
it allows or a pattern the value must match. Write it under `path_parameters`,
keyed by the parameter's name:

```json
{
  "id": "org",
  "route": "GET /v1/orgs/{orgnr}",
  "price": "30000",
  "description": "One organisation.",
  "path_parameters": { "orgnr": { "pattern": "[0-9]{6}-[0-9]{4}" } }
}
```

```json
{
  "id": "ticker",
  "route": "GET /v1/tickers/{symbol}",
  "price": "30000",
  "description": "One ticker.",
  "path_parameters": { "symbol": { "allowed": ["AAPL", "MSFT"] } }
}
```

A value that is not allowed is refused before any challenge, verify or settle
call and with no upstream call: 400 `invalid_path_parameter`, with
`field: "path"`, a `next` that names the parameter and says what is allowed, and
`allowed` or `pattern` carrying the declaration. It is not answered 402. The
declaration is checked against the value after percent-decoding, which is what
your API receives, so `%41APL` is the allowed value `AAPL`.

**The pattern language.** A pattern is a small regular-expression subset:
literal characters, `.` (one code point), `[...]` classes with ranges and `^`
negation, `\d \D \w \W \s \S`, `\` escaping, `*`, `+`, `?`, `{n}`, `{n,m}`,
`{n,}`, `(...)` groups and `|` alternation. The whole value must match, so there
are no anchors. The proxy compiles the pattern to a Thompson NFA and simulates
it as a set of states, so matching is linear in the length of the value whatever
the pattern: a value from an unpaid caller cannot make the proxy backtrack. A
pattern the language does not support (`^`, `$`, a backreference, lookaround, an
unbalanced bracket, a quantifier with nothing before it, or one that compiles to
more than 1,000 states) is refused when the products file is loaded, naming the
product. The state count is checked as the pattern is compiled, so a nested
repetition is refused rather than expanded; a pattern whose expansion visits
more nodes than the compiler will visit is refused too.

**Startup rules for a declaration.** A declaration for a parameter the route
does not have, an empty `allowed` list, a repeated or slash-containing allowed
value, and a pattern the language does not support are refused at startup,
naming the product. Two products on one route (they differ by `model`) must
carry the same declaration, and so must two routes on one path that differ by
method (`GET /items/{id}` and `DELETE /items/{id}`): a refused parameter is
answered before the method is looked at, so the declaration has to be the same
for every method, `OPTIONS` included. Startup refuses the file otherwise, naming
both routes. A free route's parameter may carry the same declaration. The
comparison is exact, so two declarations that list the same values in a
different order are treated as different and refused.

**An older image refuses the field.** `path_parameters` is a new field under
`version: 1`, so an older proxy image given a file that carries it refuses
startup (it refuses an unknown field). Images from `dev-6533046` on read it;
`pilot-48a6ea0` does not. Upgrade the image before you add a declaration.

**What the proxy does not promise.** The refused values are a list, not a
promise about your API. An upstream that decodes a path twice or strips `;`
parameters can still be steered by a value the proxy accepts.

**An upstream 404 is a paid call.** An upstream 3xx, or a 4xx other than 401,
402, 403, 407, 408 and 429, is a delivered call and the payment is used. With a
literal route a 404 from your API meant you listed a wrong path; with a
parameter it is the ordinary answer to an unknown id, and the buyer has paid for
it. For an identifier with a known shape (an organisation number, a registration
plate, a ticker), declare it under `path_parameters` so a value that cannot be
right is refused before the buyer is asked to pay.

**Records.** The buyer's receipt and the sale record name the product, not the
concrete path, and wherever either shows a route it is the route as listed,
template included. The `payment_settled` and `payment_delivered` log lines carry
the concrete path, without the query, so you can see which path a payment
bought.

**A settled payment is forwarded only on the path it was first presented on.**
A payment that settled on `/v1/items/1` and whose upstream call failed can be
presented again, with its proof, on `/v1/items/1`. Presented with a valid proof
on `/v1/items/2` it is answered 200 `payment_bound_to_other_path`: nothing is
forwarded, no forward is used, and the answer carries `retry` and the proof
challenge but not the path the payment belongs to. Your log gets a
`payment_path_refused` line with the payment's key. Without a valid proof the
answer is `payment_retry_needs_proof` on every path alike, so only the payer
learns that the path differs. What is compared:

- The request's path as the proxy parses it (`/v1/items/./1` is `/v1/items/1`),
  after `BASE_PATH` and without the query string: the value the
  `payment_settled` log line carries, and the path that is forwarded. A retry may change
  the query.
- The path is not percent-decoded before it is compared, and the comparison is
  exact, case included: `/v1/items/a%62c` and `/v1/items/abc` are two paths,
  and so are `/v1/items/1` and `/v1/items/12`. A buyer retries on the URL it paid on.
- The path is the one on the first request that presented the payment to this
  store, whether or not that request is the one that recorded the settlement.

**A payment recorded before the proxy kept the path has none**, and is forwarded
on any path of its product, as it was then. Such payments exist only in a store
that an earlier image wrote to
([Move to a newer image tag](#move-to-a-newer-image-tag)); each still buys one
delivered call.

## A check before the buyer pays

A product can name a check the proxy makes against your API **before** it asks
for payment, so a buyer is not charged for a call you would refuse: a target
that does not exist, or a product this target may not buy. Declare it with
`sell_check`:

```json
{
  "id": "credits-small",
  "route": "POST /v1/accounts/{account}/credits/small",
  "price": "10000",
  "description": "One top-up of 100 credits on the account named in the path.",
  "sell_check": "GET /v1/accounts/{account}/check"
}
```

Your API answers `sell` on that route when the target may buy, and anything else
when it may not. The proxy calls it before the challenge, before a payment is
verified, and again on every forward of a settled payment.

**What the check sees.** The request's path parameters and nothing else: not the
body and not the query. The proxy sends a `GET` to your check route on the
product's own upstream, with each `{name}` filled from the request's path, your
key as a forward carries it, and none of the buyer's headers. So a product whose
target is named in the body or the query string cannot use the check: it keeps
`input_schema` as its only guard.

**What your API answers.** The body, with surrounding whitespace removed, must
be exactly `sell`. Anything else refuses, and the proxy tells the caller one code
from a closed set — never your words, and never a value the buyer sent:

| Your answer | The caller is told | What it means |
|---|---|---|
| `200`, body exactly `sell` | nothing: the sale proceeds | the target may buy |
| `200`, any other body (`refuse`, an unknown value, one that does not parse) | `not_allowed` | you answered and did not say sell |
| `404` | `not_found` | the target does not exist |
| any other status, a timeout, a network error, a body over 4 KiB | `unavailable` | you could not answer |

A check that does not answer within 5 seconds refuses the sale. The deadline is
short on purpose: the check runs before the buyer pays, so it must not hold a
buyer who has not been charged.

**Where it decides.** Wherever `input_schema` decides: on the unpaid request,
before the challenge; on a payment the proxy has not seen before it is verified;
and on a settled payment that is forwarded again. The last one matters because
the check's answer can change between the sale and the retry: an account that
was open when the buyer paid can be closed when the call is forwarded again. A
retry arrives on the path the payment was sold on
([Path parameters](#path-parameters)); the one exception is a payment recorded
before the proxy kept the path, which can arrive on another path of its product
and is checked for that one. The check runs after the payer's proof and before
the upstream slot, so a request that will not forward costs you no check call,
and a refusal does not retire the proof: the same proof forwards once the check
accepts. Nothing settles and nothing is forwarded without a
`sell` from the check made for that request.

**What a refused caller is answered.** Before settlement it is `400`
`sell_check_refused` with `code` and no challenge: the proxy does not ask for a
payment it would refuse. On a settled payment it is `200` `sell_check_refused`
with `code`, the challenge and `retry`: nothing was forwarded and no forward was
used, so the same payment can be presented again once the check accepts.

**The limits.** The check has its own bounds, separate from the paid path's:

- **An unpaid request's check is counted per client address:** 60 a minute with
  a burst of 10. Over it the answer is `429` `rate_limited` with `Retry-After`,
  and your API is not called. It is a rate limit and never `unavailable`, so a
  Haven buyer can tell "ask again later" from "the merchant cannot answer".
- **A payment header the proxy has not seen counts as unpaid here.** Until a
  payment is in the proxy's store its header is not yet a payment: the payer
  and the nonce in it are whatever the caller wrote. Its check is counted
  against the client address, from the same allowance as an unpaid request's,
  and one address has at most 10 such checks in flight. The unpaid request that
  fetches the challenge draws from that allowance too, so buying a product with
  a check takes two checks from the address: at these limits one address buys
  such a product 5 times in a row, and about 30 times a minute after that.
  Every hosted Haven buyer reaches you from one shared address, so those buyers
  share that allowance between them. One answered `429` on its check has had
  nothing verified or settled and can try again.
- **A payment the proxy holds draws from its own allowance, of the same size,
  counted per payment.** That is a settled payment presented again. An honest
  payment needs at most three checks, because it is forwarded at most three
  times.
- **Each draws from its own cap on checks in flight, taken without waiting.**
  Three gates, one for unpaid checks, one for headers the proxy has not seen and
  one for payments it holds, each holding at most 16 checks at once. So a flood
  of checks from requests with no payment header cannot stop the check of a
  first payment, and neither can stop the check of a payment the proxy holds.
  Headers the proxy has not seen share one cap: one address holds at most 10 of
  its 16, and several addresses together can fill it, in which case a first
  payment is answered `429` before anything is verified. None of them is the 32 upstream
  slots a paid forward uses, so many checks in flight cannot stop a paid
  forward from getting a slot.

**What a Haven buyer is owed when the check refuses its paid request.** The
buyer has already funded its delegate address before the proxy sees the request,
so "not charged" means **you did not settle**: nothing was verified, nothing was
settled, and the buyer recovers the amount on Haven's side (verify, then sweep
the delegate). Nothing reached your API.

**What a Haven buyer is told.** Haven's buyer tools report the refusal as
itself, with your check's code (#5198):

- **Before it pays** (`haven_quote_x402`, and `haven_pay_x402_quote`'s own
  unpaid request): the answer is `MERCHANT_CHECK_REFUSED`. The agent is told
  which code you gave, that the call created no payment and funded nothing, and
  that `not_found` and `not_allowed` are final for this target while
  `unavailable` means try again later. Nothing else from your answer is
  returned. Before #5198 the same refusal read as a malformed request.
- **On its paid request**, which the agent sends itself and reports with
  `haven_report_x402_outcome`: the report's reason names your code, says a kit
  answers this before it verifies or settles and that Haven has not verified
  that, and keeps the route to recover the funded amount.
- **A rate-limited check is not reported as a refusal.** The `429` keeps
  Haven's ordinary answer for a non-402.

The sentences Haven writes are its own, keyed on the code; your answer's
`message` is not copied into them. The agent has your whole answer on its paid
request, because it made that request itself.

**What a buyer whose payment already settled is owed.** If the payment settled
and a later forward of it is refused by the check, the buyer has paid and
received nothing. Your log shows it (`sell_check_refused` with the payment's
key), and you refund by hand, as for a forward that failed. The `owed` command
lists the payment with its amount and product
([Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)).
The proxy cannot undo a settlement.

**What the check reveals.** Anyone can send an unpaid request and learn, within
the rate limit, whether a target exists and whether it may buy. That is accepted
for this feature, and the rate limit is the only bound. **Do not declare a check
on a product where the existence of a target is itself private.**

**Startup rules.** The check route must be a `GET` (the proxy sends it no body,
and a check must not have a side effect); every parameter it names must be one
the product's route has; and it must not be a route the proxy serves. "Also" is
judged by the proxy's own route matching, parameters included, not by comparing
the two strings: a check route that a sold or free template can match is refused,
naming the product, because the proxy would answer it instead of calling it.

**An older image refuses the field.** `sell_check` is a new field under
`version: 1`, so an older proxy image given a file that carries it refuses
startup (it refuses an unknown field). Upgrade the image before you add a check.

## Free routes

A free route is a route the proxy forwards **without** a payment, so one proxy
can stand in front of an API that has both paid and unpaid routes — a status
route, a list endpoint, documentation. List it under `free_routes`:

```json
{
  "version": 1,
  "products": [{ "id": "lookup", "route": "GET /v1/lookup", "price": "20000", "description": "One lookup." }],
  "free_routes": [
    { "route": "GET /v1/status" },
    { "route": "GET /v1/docs", "upstream": "public", "rate_per_minute": 30 }
  ]
}
```

There is no wildcard and no "forward everything else" setting: a path that is
neither a product nor a listed free route is still answered 404, and a free
route with a `*` in its path is refused when the file is loaded, like a
product's. The example file lists no free route, so a copy of it forwards
nothing unpaid; you add this block yourself. A free route
makes no verify, settle or chain call, writes nothing to the payments store,
sends no sale record and issues no receipt. Its answer is your upstream's own
status and body, with the same response-header strip, 5 MiB cap and deadline as
a paid call, and never the paid wrapper. A text body and the header values go
through the proxy's secret redaction.

**Read this before you list a free route.** A free route may name an upstream
that carries your key, and that is a decision you make, not one the proxy makes
for you. If you do:

- anyone who finds the route gets whatever your upstream returns to **your**
  key, up to the limits below;
- an upstream route that echoes request headers can hand your key to the
  caller. The proxy redacts the key written out in full in a text body and in
  the header values, but not an encoded or partial copy;
- a call that is free at the proxy can still be billed to your account by your
  upstream.

So list as free only a call you know costs you nothing, or whose cost you
accept. The proxy does not judge whether a route is safe to give away.

**The limits.** A free route has three, and they are separate from the paid
path's limits:

- **The route's rate, across all callers.** At most `rate_per_minute` forwards
  to your upstream in any 60 seconds for that route, whatever address they come
  from, with no burst above it. The default is `60`; set it per route in the
  products file. Past it the answer is 429 `free_route_rate_limited` with
  `Retry-After`, and your upstream is not reached. The count is in memory, for
  the one process the proxy runs as; a restart resets it. This is the one number
  that bounds what anonymous callers can spend on your upstream: the per-address
  rate does not bound a caller with many addresses, and the in-flight cap bounds
  concurrency, not volume.
- **A per-address rate and concurrency.** 60 a minute with a burst of 10, and 10
  at once, per client address. Past it the answer is 429 `rate_limited`. Buyers
  whose free call goes through Haven's servers share one address, so they share
  this rate.
- **A cap on free forwards in flight.** 16 across all callers, never queued with
  paid calls. Past it the answer is 503 `free_at_capacity`. Free traffic
  therefore cannot take the per-address allowance or the 32 upstream slots that
  payments use.

The order is the per-address limits, then the route's rate, then the in-flight
cap; a request refused by an earlier limit takes nothing from a later one. A
free request counts against them whether or not it carries a payment header.

**No path parameters on a keyed upstream.** A free route with a `{name}`
parameter may not name an upstream whose auth is not `none`: startup refuses it
and `check` fails, naming the route. Otherwise anyone could walk through ids in
the path with your key and pay nothing. A free route on an upstream whose auth
is `none` may carry parameters, with the same rules for refused values as a
product. The limit covers the **path only**: a free route that takes an id in
the query string or the request body can be walked, up to the route's rate. An
upstream whose auth is `none` but which only the proxy can reach is as
privileged as a keyed one — the proxy is the only thing in front of it.

**Every free route is published.** The discovery document lists them under
`free_routes`, with `BASE_PATH` in front, so anyone who reads it can call them.
There is no switch to leave a free route out of the document.

**Anyone can keep a free route at its rate.** A caller that spends the route's
rate denies it to every other caller, who is then answered 429 on it — and a
paid flow that depends on that free call cannot be reached. The rate therefore
trades your upstream cost against that denial.

**The alternative that needs no free route.** Sell the call as a product at a
small price instead: the products file accepts a price as low as 1 atomic unit
(`"1"`, $0.000001), and every call is then a settled payment. No payment that
small has been settled in a test, so treat it as untested.

**The file shape.** `free_routes` is a new top-level key under `version: 1`, so
an older proxy image given a file that carries it refuses startup (it refuses an
unknown top-level field). Images from `dev-fb3611c` on read it;
`pilot-48a6ea0` does not. Upgrade the image before you add free routes.

**What a free call answers.** Your upstream's own status and body, except that
an upstream 401, 402 or 403 is answered by the proxy itself with 502
`free_upstream_auth_refused`, no upstream body or headers, and a log line: on a
keyed upstream those statuses mean your key was refused, and an anonymous caller
is not told so in your upstream's words. An upstream 402 is never passed on as a
payment challenge. An upstream 407 is not observable through the proxy's HTTP
client (the Fetch standard turns a 407 into a network error), so it is answered
as a failed call, 502 `free_upstream_failed`, with no upstream body either. A
timeout, an unreachable upstream or a body over 5 MiB is the same 502
`free_upstream_failed`.

**Matching.** Free routes and products are matched as one set, under the same
rules as [Path parameters](#path-parameters). A free route and a product on the
same method and path, or that are the same route up to parameter names, or two
templates that can match the same path with the same method, refuse startup and
name both. A literal wins over a template whichever of the two is free: a free
`GET /v1/items/latest` beside a paid `GET /v1/items/{id}` is allowed, and it is
your choice. A free `GET /v1/items` beside a paid `POST /v1/items` is allowed,
and the 405 answer's `Allow` header lists both methods.

**Haven's own tools.** `haven_quote_x402` and `haven_pay_x402_quote` expect a
402 challenge. A free route answers 200 with your upstream's body, so a quote or
pay call on it fails with `API_ERROR` (the SDK's `X402UnexpectedStatusError`,
carrying the status). A buyer's agent should call a free route directly, as a
plain HTTP request, and not through the payment tools.

## Settings

Copy [`.env.example`](.env.example) and fill it in. The proxy reads the process
environment; it does not load a `.env` file itself. In the container, Docker's
`--env-file .env` loads it; running from source, `node --env-file=.env` loads it
([Running from source](#running-from-source)). The file is not a shell file: do
not `source` it.

To the proxy, an empty value is the same as an unset one, for every setting
except `UPSTREAM_AUTH_SCHEME` and `UPSTREAM_<NAME>_AUTH_SCHEME`: there an empty
value counts as set: the key is then sent bare, with no scheme in front of it,
and where the scheme must be unset (with `UPSTREAM_AUTH=none`) an empty one
refuses startup ([All settings](#all-settings)). In the container, delete the `PRODUCTS_FILE`
and `PAYMENTS_DB` lines rather than emptying them: the image sets both, and an
empty line replaces the image's value, so the proxy refuses to start.

Required:

| Variable | Meaning |
|---|---|
| `NETWORK` | The one network this deployment settles on, as a CAIP-2 id. `eip155:84532` is Base Sepolia. There is no default. `eip155:8453` (Base mainnet) is refused at startup in this release. |
| `PAY_TO` | The address that receives every payment: your Sales account's receiving address ([The Sales account and its receiving address](#the-sales-account-and-its-receiving-address)). |
| `OPERATOR_NAME` | Who operates the endpoint. The discovery document shows it. |
| `PRODUCTS_FILE` | The products file ([The products file](#the-products-file)). The container image sets it. |
| `PAYMENTS_DB` | The consumed-payment store. One proxy process per file. The container image sets it. |
| `UPSTREAM_BASE_URL` | Where paid calls are forwarded ([How a paid call reaches your API](#how-a-paid-call-reaches-your-api)). Optional when `UPSTREAMS` is set ([Named upstreams](#named-upstreams)). |
| `UPSTREAM_API_KEY` | The key paid calls are forwarded with. Optional when `UPSTREAMS` is set and there is no default upstream. |
| `CDP_API_KEY_ID` | Your Coinbase developer key id ([Coinbase developer keys](#coinbase-developer-keys)). Required unless `PREVIEW=on` ([Preview](#preview-a-402-on-localhost-with-no-account-anywhere)). |
| `CDP_API_KEY_SECRET` | Your Coinbase developer key secret ([Coinbase developer keys](#coinbase-developer-keys)). Required unless `PREVIEW=on` ([Preview](#preview-a-402-on-localhost-with-no-account-anywhere)). |

The optional, receipt and sales-reporting settings are in
[All settings](#all-settings), under *Reference*.

What you should see: the proxy starts and logs its events as JSON lines on
stdout ([Log output](#log-output) says which other lines can appear). The
first is `started`, with `port`, `network`, `network_label`, `pay_to`,
`operator`, `products`, `base_path`, `rpc` (`"default (public Base Sepolia)"`
when `RPC_URL` is unset on Base Sepolia, otherwise `"configured"` — the line
never prints the URL itself, because a provider URL can embed a key),
`upstream_auth` (`"key"` or `"none"`; the default upstream's, left out when `UPSTREAMS` is set and there is no default), `upstreams` (only when `UPSTREAMS` is set: the names, never a key or a host), `sales_reporting`
(`"off (no HAVEN_MERCHANT_KEY)"`, or, with the key set, `"not verified"`: the
proxy asks Haven about the key just after it starts listening, and the answer
follows as a `sales_key` line, [Log output](#log-output)), `sales_outbox_depth` when reporting is on (the
records waiting for a replay), and
`receipt` (`"on"`, `"off (no VAT_RULE)"` or `"off (seller details missing)"`). With
`X402_V1=on` the line also carries `"x402_v1":true`; without it the field is
absent ([x402 version 1](#x402-version-1)). While the proxy serves Haven's
domain-proof file it carries `"listing_proof":"served"`
([Get listed in Haven's catalogue](#get-listed-in-havens-catalogue)). A
missing or invalid setting refuses startup and names every problem at once,
never a secret's value.

## How a paid call reaches your API

Once a call is paid, the proxy sends it to `UPSTREAM_BASE_URL` like this. A
product on a named upstream follows the same rules with that upstream's own
`UPSTREAM_<NAME>_*` settings ([Named upstreams](#named-upstreams)):

- **Path.** The proxy removes `BASE_PATH` from the request path, then appends
  what is left to the path of `UPSTREAM_BASE_URL`, without its trailing slash. A
  path in `UPSTREAM_BASE_URL` is kept. With `UPSTREAM_BASE_URL=https://api.example.com/v2`
  and `BASE_PATH=/api`, a call to `/api/v1/fortune` reaches
  `https://api.example.com/v2/v1/fortune`. A request outside `BASE_PATH` is
  answered `unknown_route` and goes nowhere.
- **Query string.** The buyer's query string is forwarded as it was sent. It
  replaces any query string you write into `UPSTREAM_BASE_URL`, even when the
  buyer sent none, so do not put one there.
- **Method and body.** The method is unchanged. A `GET` or `HEAD` is sent with no
  body. A product with `output_token_cap` has its body's output limit set to the
  cap ([The products file](#the-products-file)), but the proxy never raises a
  value the buyer set lower: a buyer who sends a lower `max_tokens` or
  `max_completion_tokens` keeps it, and the effective limit is the buyer's. A
  redirect from your API is not followed.
- **Headers.** The buyer's headers are forwarded, except the payment headers,
  `Authorization`, `Cookie`, the hop-by-hop and forwarding headers, `Expect`,
  and any header the buyer names in `Connection`. The full list is in the
  design, [§ 7](../../docs/architecture/12-merchant-kit.md#7-the-proxys-request-handling).
  The proxy then sends your key as `Authorization: Bearer <UPSTREAM_API_KEY>`
  (the header and scheme are settings, see [All settings](#all-settings)), or no
  key with `UPSTREAM_AUTH=none`. Your API sees the proxy's address, not the
  buyer's.
- **The payment's own reference.** A paid call also carries four headers the
  proxy sets from the payment's record. A caller cannot set them: a value under
  any of these names, or under `Payment-Payer`, is removed before forwarding.

  | Header | What it is |
  |---|---|
  | `Payment-Reference` | The reference the proxy reserved for this payment. The same value on every forward of one payment authorization, including after a restart. It is generated once, when the payment is reserved. |
  | `Payment-Transaction` | The settlement transaction hash. |
  | `Payment-Product` | The `id` of the product the payment was reserved for. |
  | `Payment-Network` | The chain the payment settled on, as `eip155:84532`. |

  The payer's address is not sent. The headers are always sent on a paid call —
  there is no setting to turn them off — and only to the product's own upstream,
  a named upstream included. A free route carries none of them.

**An API next to the proxy.** `UPSTREAM_BASE_URL` must be an address the proxy
can reach from where it runs:

- **In a container on your machine,** `localhost` is the container itself, not
  your machine. Run your API in a container on the same Docker network as the
  proxy (`docker network create`, then `--network` on both) and use its
  container name, for example `http://my-api:9000`.
- **On Railway,** a second service in the same project is reached over Railway's
  private network, at `http://<service-name>.railway.internal:<port>`. Your API
  must listen on IPv6 as well (`::`), not only IPv4 (`0.0.0.0`). Haven's own test had
  to make that change. Railway's private networking documentation has the
  details.

### An API with a side effect

A paid call can be forwarded more than once: the design accepts an at-least-once
window, and a payment whose call failed can be presented again with a proof. If
your call grants credits, places an order or does anything else that must happen
once, key it on `Payment-Reference`:

- **Apply once per `Payment-Reference`, keyed on the reference alone, and answer
  a repeat with the first result.** The reference is the same on every forward
  of one payment authorization, so a repeat is recognisable. A buyer who retries
  with a new authorization carries a new reference, and that is not a repeat.
- **Refuse a repeat whose target differs from the first.** The proxy forwards a
  settled payment only on the path it was first presented on
  ([Path parameters](#path-parameters)), so a repeat normally arrives for the
  same target. Keep the guard anyway, for two cases the proxy does not cover: a
  payment recorded before the proxy kept the path is forwarded on any path of
  its product, and a target your API reads from the query string or the body is
  not part of the path. An API that keys on the reference alone grants once; an
  API that keys on reference plus target grants twice.
- **Grant only on a call that carries your own key.** The transaction hash is
  public, so anyone who knows it can send it. With `UPSTREAM_AUTH=none` your API
  cannot tell the proxy from anyone else, so the reference is only as
  trustworthy as the key on the call.
- **Join to the sale record on the transaction hash**, not on the reference:
  `report-sale --new-reference` sends a sale under a fresh reference, so the
  reference in the header and the one in the sale record can differ.

**A Haven buyer's first hash may be a funding transaction.** On the EIP-3009
bridge the Haven account funds the agent's delegate in one transaction, and the
delegate pays you in another. Haven's activity list shows the funding hash, and
`Payment-Transaction` carries the settlement hash — the one your API saw. So a
buyer who says "I paid, here is the transaction" from Haven's list may give you a
hash your API never saw, from an address (the account) that is not the payer you
saw (the delegate). Ask for the settlement hash or the Haven payment id, or look
the sale up by amount and time.

The payer's address is withheld for a related reason: for a Haven buyer the payer
is the delegate address, which rotates with the agent's credentials, so it would
have been a poor key for "the same customer" anyway.

### When your API refuses your key

A paid call is forwarded with your key. If your API answers `401`, `403` or
`407`, or `402`, the proxy treats it as your key or account being refused. A
`402` is its own case: several APIs answer it for their own billing state, such
as an account out of credit, so the proxy reports it as
`upstream_payment_required` and a `401`, `403` or `407` as
`upstream_auth_refused`.

The buyer has already paid for that call, so the proxy stops asking for payment
for the products on that upstream. An unpaid request is answered `503`
`merchant_not_ready` with a `reason_code` (`upstream_auth_refused` or
`upstream_payment_required`) and `retry_after_s`, before any verify or settle
call. A payment header presented while the upstream is closed is not settled.
The payment that was refused keeps today's answer: it is recorded failed and
answered `200` `upstream_failed_after_settlement` with the retry information
([What the proxy answers](#what-the-proxy-answers)).

One refusal on a paid call is enough. A refusal seen on a free route is logged
and does not stop paid products.

The proxy starts selling again in one of two ways:

- **With `UPSTREAM_CHECK_PATH` set**, it probes that path every 30 seconds and
  reopens only when the probe answers a 2xx, so no buyer pays for the test. The
  probe is started by the first request that arrives at or after the interval; a
  proxy with no traffic probes nothing.
- **Without it**, after a 60-second cool-down it issues challenges again and
  lets one paid call through. If that call is delivered the upstream reopens; if
  it is refused the proxy stays closed for another 60 seconds. A call that never
  reaches your API (a payment refused at verify, a settle that failed, no
  upstream slot) gives the trial back, so the next paid call may be the trial.

The state is per upstream ([Named upstreams](#named-upstreams)), so one
upstream's refusal stops only the products on it. It lives in the proxy process:
a restart starts selling again, and the first paid call after it is the evidence
that decides. `/healthz` carries `upstreams_refusing`, the count of refusing
upstreams, and never their names.

**A Haven agent paying the kit over plain HTTP gets `MERCHANT_NOT_READY` from
this.** Haven's buyer side maps a `503` `merchant_not_ready` to
`MERCHANT_NOT_READY` on its MCP-merchant path and on its plain-HTTP quote path
(`haven_quote_x402`), carrying the `reason_code` and the `retry_after_s` hint and
creating no payment (#5174).

## Selling a call with a side effect

A paid call can be forwarded more than once: the design accepts an at-least-once
window, and a payment whose call failed can be presented again with a proof
([An API with a side effect](#an-api-with-a-side-effect)). This section is the
worked example: a credit top-up that grants once per payment, in
[`demo/credits-products.json`](demo/credits-products.json) and
[`demo/credits-api.mjs`](demo/credits-api.mjs), with the test that proves it in
`src/credits-example.test.ts`.

**The products file.** Three packs, one product each, on a route whose account
is a path parameter with a declared pattern; and the balance route as a free
route:

```json
{
  "version": 1,
  "products": [
    {
      "id": "credits-small",
      "route": "POST /v1/accounts/{account}/credits/small",
      "price": "10000",
      "description": "One top-up of 100 credits on the account named in the path, applied once per payment.",
      "upstream": "credits",
      "path_parameters": { "account": { "pattern": "[a-z0-9][a-z0-9-]{2,31}" } }
    }
  ],
  "free_routes": [
    {
      "route": "GET /v1/accounts/{account}/balance",
      "upstream": "credits_public",
      "rate_per_minute": 60,
      "path_parameters": { "account": { "pattern": "[a-z0-9][a-z0-9-]{2,31}" } }
    }
  ]
}
```

The file lists `credits-medium` and `credits-large` the same way. Two upstreams,
both the same service: `credits` carries your key, and `credits_public` carries
none, because a free route with a path parameter may not name a keyed upstream
([Free routes](#free-routes)). The balance route is free so a buyer can read it
before paying, and so the live step can record the balance before and after.

**What the API does.** The stand-in is the smallest service with the shape the
section above asks for:

- **It grants only on a call that carries your key.** The settlement hash is
  public, so anyone who knows it can send it; the key is the only proof the call
  came from your proxy. A call without it is refused and nothing is granted.
- **It applies each `Payment-Reference` once and answers a repeat with the
  first answer it gave.** The reference is the same on every forward of one
  payment authorization, so a repeat is recognisable.
- **It refuses a repeat whose account differs from the first.** The proxy
  already refuses a settled payment presented on another account's path, so
  this guard is a second one, for a payment recorded before the proxy kept the
  path; keying on the reference alone grants once, keying on reference plus
  account grants twice.
- **It stores the answer before it answers.** A service that dies after
  committing still has the answer for the repeat.

**What the buyer is answered when the grant fails after settlement.** The proxy
answers `200` `upstream_failed_after_settlement` with a `SIGN-IN-WITH-X`
challenge. The buyer presents the same payment header again with a proof signed
by the payer, and the proxy forwards it once more; the API answers the repeat
with the answer it stored, so the buyer gets the grant's result and the balance
does not move. The test does this with the harness's signer. Haven's SDK does
it too since #5199, for a call that fails after settlement
([Who can pay](#who-can-pay)).

**What you do then.** Nothing to re-grant: the API's stored answer is the
answer. If the API cannot answer at all, the payment is used and the buyer has
paid for a call that did not deliver; reconcile by `Payment-Reference` and
`Payment-Transaction` against your own records, and answer the buyer from them.
Never grant a second time on a repeat.

**A mistyped account is a paid call unless the product declares a check.** The
example file declares no `sell_check`, so it cannot refuse an account that does
not exist before settlement: the declared pattern is the only guard. A value
that cannot be an account is refused before the buyer is asked to pay, and a
value that fits the pattern but names no account is a paid call your API answers
404 to. A product that declares a `sell_check` refuses such a target before the
buyer pays ([A check before the buyer pays](#a-check-before-the-buyer-pays)).

**Running it.** The stand-in is plain JavaScript outside `src/`, so the image
does not carry it and the package's build never compiles it. Run it beside the
proxy, on the same network:

```bash
CREDITS_API_KEY=<your key> PORT=9000 node demo/credits-api.mjs
```

It listens on `127.0.0.1` by default; set `HOST=::` when it runs as a second
service that the proxy reaches over IPv6 (Railway's private network, as
[How a paid call reaches your API](#how-a-paid-call-reaches-your-api) says).

```bash
PRODUCTS_FILE=demo/credits-products.json
UPSTREAMS=credits,credits_public
UPSTREAM_CREDITS_BASE_URL=http://credits-api:9000
UPSTREAM_CREDITS_API_KEY=<your key>
UPSTREAM_CREDITS_PUBLIC_BASE_URL=http://credits-api:9000
UPSTREAM_CREDITS_PUBLIC_AUTH=none
```

`check --products` accepts the file with those settings, and the test starts the
stand-in as a process and the proxy in front of it.

**The live step.** One paid top-up on Base Sepolia, from a Haven agent with an
open budget. It needs the proxy on a public `https` address, the stand-in as a
second service (it is outside the image), your own Coinbase developer key and a
receiving account. The smallest pack is $0.01 (`"10000"`), so the agent's budget
for the period must be at least that; if it is lower, raising the budget is a
prerequisite. Record on the issue: Haven's payment id, the settlement
transaction hash, and the balance before and after, read from the stand-in's
free balance route; which client the buyer ran in (one with Haven's local signer
beside it, one Haven server pair installed, or both pairs named in the prompt);
that the stand-in's received `Payment-Transaction` equals the settlement hash
Haven shows for the payment (the stand-in's `GET /__control/grants` reports it);
where the account id came from; and that the agent read the free balance route
before paying.

## Named upstreams

By default every product is forwarded to the one upstream the `UPSTREAM_*`
settings describe. To sell products that live on different APIs from one
proxy, name the other upstreams and say which product uses which.

1. List the names in `UPSTREAMS`, comma-separated, each lower-case letters,
   digits and `_`, starting with a letter. `default` is not a valid name: the
   unprefixed `UPSTREAM_*` settings are the upstream called `default`.
2. For each name, set the same settings with the name in them, upper-cased:
   `UPSTREAM_<NAME>_BASE_URL` (required), `UPSTREAM_<NAME>_API_KEY`,
   `UPSTREAM_<NAME>_AUTH_HEADER`, `UPSTREAM_<NAME>_AUTH_SCHEME`,
   `UPSTREAM_<NAME>_AUTH` and `UPSTREAM_<NAME>_CHECK_PATH`. Each means what its
   unprefixed twin means, with the same defaults and the same refusals, and the
   refusal names the prefixed variable.
3. Add `"upstream": "<name>"` to each product that is not on the default
   upstream.

```
UPSTREAMS=search
UPSTREAM_SEARCH_BASE_URL=https://search.example.com
UPSTREAM_SEARCH_API_KEY=your-search-api-key
UPSTREAM_SEARCH_AUTH_HEADER=x-api-key
UPSTREAM_SEARCH_AUTH_SCHEME=
```

Rules:

- With `UPSTREAMS` unset, nothing changes: the `UPSTREAM_*` settings are
  required as before and every product uses them.
- With `UPSTREAMS` set, the default upstream is optional. It exists when
  `UPSTREAM_BASE_URL` is set; any other unprefixed upstream setting without
  `UPSTREAM_BASE_URL` is refused. A product with no `upstream` field uses it,
  so such a product is refused at startup when there is no default upstream.
- A product that names an upstream nobody configured is refused by `start`,
  `check` and `report-sale` alike, naming the product and the upstream.
- A call is forwarded to the matched product's upstream and with that
  upstream's key only. The upstream is never read from the request: not from a
  header, the query string or the body. Products on one route are still told
  apart by their `model`, so two models on one route may sit on two upstreams.
- The upstream's name and host are your private wiring: the proxy puts them in
  no discovery document and adds them to no response (a delivered upstream
  response is the upstream's own text). The `started` line names the upstreams
  and prints no key; every upstream's key is removed from every log line.
- #5154: the refusal state is per upstream. One upstream's refusal stops only
  the products on it; the products on the others keep selling
  ([When your API refuses your key](#when-your-api-refuses-your-key)).
- `check` prints one `upstream <name>` line per named upstream. With no default
  upstream configured there is no plain `upstream` line.
- The response rules are shared and have no per-upstream form: the status
  classification, the 5 MiB response cap, `UPSTREAM_TIMEOUT_MS`, and the rule
  that an event stream that does not end in `data: [DONE]` is treated as
  failed.

## Log output

The proxy writes its events as JSON lines on stdout: one line per event, with
`time` and `event`. These are the lines to build alerts on. Other lines appear
in the same output, and are not JSON:

- **The payment library's own line.** On a paid call, `@x402/core` prints
  `[x402] extension responses: {…}` on stdout.
- **The payment core's warnings.** When verify, settle or a chain read fails,
  lines starting `[x402] CDP …` go to stderr, followed by an object that can
  span several lines. The same outcomes are also logged as JSON events
  (`settle_error`, `payment_refused`, `settlement_unknown`), so you do not need
  to parse these lines.
- **A refused start.** A missing or invalid setting prints its problems as plain
  text on stderr and exits non-zero.

A JSON log pipeline should skip the lines that do not start with `{`. Once the
proxy is running, every line, JSON or not, passes through the same redaction,
so a configured secret is never printed. A refused start happens before that,
and its messages name variables, never their values.

**Stopping.** A stop logs `stopping` (`signal`, `in_flight`, `drain_limit_s`)
and then `stopped` (`cut_at_limit`, and `still_open` when calls were cut: those
whose handler had not finished when the proxy let go)
([Stopping the proxy](#stopping-the-proxy)). A `stopped` line with
`cut_at_limit` above 0 counts calls that may be owed a retry; the
`upstream_failed_after_settlement` lines name the paid ones, and the `owed`
command lists the ones still undelivered once the proxy has stopped
([Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)). A request handler
that fails during a stop logs `stop_handler_error` with the error's class.

The `started` line carries `products` (the ids) and, when the products file
lists free routes, `free_routes`: one entry per route with its `route`,
`rate_per_minute` and `upstream_auth` (`key` or `none`). Each free forward logs
one `free_forward` line with the route as listed (never the query string) and
either `upstream_status` or the `reason` there is none.

**An upstream that refuses your key (#5154).** A paid call whose upstream
answers `401`, `402`, `403` or `407` logs `upstream_refused_stop` with
`upstream`, `reason` (`upstream_auth_refused` for 401, 403 and 407;
`upstream_payment_required` for 402), `upstream_status`, `resume` (`probe` or
`cool_down`) and `retry_after_s`. A trial call that is refused logs
`upstream_refused_stay_closed` with the same fields. The proxy logs
`upstream_resumed` with `upstream` and `via` (`probe` or `paid_call`) when it
starts selling again. The upstream's name is in these lines and never in a
response; the key is in neither. A free route's refusal logs `free_forward` with
the same `reason` and does not stop paid products.

**A product's check (#5184).** Each check the proxy makes logs one `sell_check`
line with `product_id` and `answer`: `sell`, or the code it refused with
(`not_found`, `not_allowed` or `unavailable`). The check's own body is never
logged, and neither is a value the buyer sent. A check that could not be made
because the allowance or the in-flight cap was used up logs nothing here; the
429 is counted in `unpaid_traffic` as `sell_check_per_address` when the request
carried no payment, or a payment header the proxy had not seen.

**Requests answered without a payment.** The proxy counts the requests it
answers without taking a payment and writes the counts as one `unpaid_traffic`
line a minute, and one more when it stops. A minute with none writes nothing, so
however many such requests arrive the log grows by at most one line a minute.
The line carries `window_seconds` and, each only when it is not zero:

- `challenges`: the 402s that asked for a payment (the request carried no
  payment header), by product id, such as `{"lookup":12,"chat":3}`. A 402 that
  refuses a payment header the buyer sent is not counted here (one refused
  at verify or settle is its own `payment_refused` line);
- `unknown_route`: 404s; `method_not_allowed`: 405s;
- `rate_limited`: 429s, by the limit that answered them: `unpaid_per_address`
  (unpaid and unverified requests from one address), `free_per_address` (free
  forwards from one address), `free_per_route` (a free route's own rate) and
  `sell_check_per_address` (a product's check, for an unpaid request or a
  payment header the proxy has not seen).

It never carries a client address, a path, a query string, a header or a body.
Every hosted Haven buyer reaches you from Haven's servers, one shared address,
so `rate_limited.unpaid_per_address` is where Haven buyers being throttled would
show, and `rate_limited.sell_check_per_address` for the check of a product that
has one. The counts are in the log, not on `/healthz`, because `/healthz` is public
and per-product counts there would publish your demand.

**What Haven says about the Sales key.** With `HAVEN_MERCHANT_KEY` set, the
proxy makes `check`'s Sales-key call once, just after it starts listening
(`POST {HAVEN_SALES_URL}/merchant/sales` with the body `{}`, which writes
nothing; it does not hold up startup), and logs the answer as a `sales_key`
line with `state`, `source` (`startup_probe`) and `reason`. `state` is one of
`check`'s four answers: `accepted`, `refused`, `Sales off for the account`, or
`not verified` (Haven did not answer, answered 429, or `HAVEN_SALES_URL` is not
Haven's API origin; the reason says which). A `refused` line also carries
`setting: "HAVEN_MERCHANT_KEY"`. After that, each sale report Haven answers
about the key keeps the state current, with `source: "sale_report"`: a start
that left it `not verified` is settled by the first such report, and a key
revoked while the proxy runs shows as `refused` at the next. A line is written
only when the state changes. `/healthz` carries the same words as
`sales.reporting`.

## Check the deployment before real traffic

Before you take a real payment, run the check. It reads the same settings the
proxy reads, and it adds the network calls startup does not make:

```bash
node packages/paywall-proxy/dist/index.js check
```

In the container, `check` runs through the image's entrypoint: the command is
in step 6 of the [Quickstart](#quickstart-a-first-paid-call-on-base-sepolia).

It prints one line per check (`ok`, `fail`, `skipped` or `not verified`, and a
reason in words) and exits non-zero when any check fails:

```
settings: ok
products: ok (2 products: lookup, chat; 1 free route)
  free route "GET /v1/status": 60 a minute, upstream "default" carries the key
rpc: ok (eip155:84532 at sepolia.base.org)
upstream: ok (GET /v3/compat/models at api.example.com answered 200)
coinbase key: ok (exact on eip155:84532)
sales key: ok (the key was accepted)
store: ok (will be created at /var/lib/paywall-proxy/payments.sqlite)
outbox: ok (will be created at /var/lib/paywall-proxy/sales-outbox.jsonl)
```

What each line means:

| Line | What it checks |
|---|---|
| `settings` | The same validation startup runs. A missing or invalid setting prints its problem, one line each, and the checks that need it print `skipped (settings invalid)`. |
| `products` | The products file, with the same validation startup runs: the products, and the free routes with their upstreams and the no-path-parameters rule, and no `GET` route on a path the proxy answers itself. On success it prints the product count and ids, the free-route count, and one indented line per free route with its rate and whether its upstream carries the key. |
| `rpc` | `eth_chainId` on `RPC_URL` (or the Base Sepolia default), compared with `NETWORK`. A wrong chain fails. An unreachable node fails naming the host only, because a provider URL can embed a key. |
| `upstream` | One authenticated `GET` to `UPSTREAM_CHECK_PATH` on `UPSTREAM_BASE_URL`, with the same header a paid call carries. `ok` is a 2xx. `401`, `402`, `403` and `407` print `refused the key (<status>)`; with `UPSTREAM_AUTH=none` they print `refused a call without a key (<status>)`. `408`, `429` and `5xx` print `answered <status>`. Any other status, such as a `404`, prints `answered <status> to GET <path>; check UPSTREAM_CHECK_PATH`. An unreachable upstream prints `did not answer`, naming the host only. It never prints the key or the response body, and a `GET` buys no inference call. `skipped` when `UPSTREAM_CHECK_PATH` is unset. With `UPSTREAMS`, each named upstream has its own line, `upstream <name>`, that works the same way and names its own variable (`UPSTREAM_<NAME>_CHECK_PATH`). |
| `coinbase key` | A local signing dry run with `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` (no network call), then one authenticated `GET …/supported`, and that the facilitator lists `exact` on your network. A secret that cannot sign prints `CDP_API_KEY_SECRET cannot sign a request (not a usable Ed25519 or EC key)`; a key the facilitator refuses prints `refused the key (401)`; a facilitator that cannot be reached prints `did not answer`. `not verified` means the client could not exercise the key, and says why. |
| `x402 version 1` | Printed only with `X402_V1=on`, and always `ok`: it checks nothing. It says the setting is on, because the setting changes the body of every 402 that carries a challenge ([x402 version 1](#x402-version-1)). |
| `sales key` | `POST {HAVEN_SALES_URL}/merchant/sales` with `HAVEN_MERCHANT_KEY` and the body `{}`. A `401` prints `the key is missing, wrong or revoked, or its account is no longer a merchant account`; `403` is Sales off for the account; `400` with Haven's `error_code` `invalid_request` or `invalid_record` is an accepted key; a `400` without one of those prints `HAVEN_SALES_URL is not Haven's API origin (400 without Haven's error_code)`; a `429` prints `not verified (rate limited)`. Nothing is written. `skipped` when `HAVEN_MERCHANT_KEY` is unset. |
| `store` | That `PAYMENTS_DB`'s directory exists and is writable, and, when the file exists, that it can take the exclusive lock. `in use by a running proxy; stop it first` means a proxy is running. A missing file prints `will be created at <path>`, so a mistyped path is visible and no ledger is created there. |
| `outbox` | The same directory check for `SALES_OUTBOX`, and its depth when the file exists. It never replays or changes it. |

Run it with the proxy stopped: the store check takes the same exclusive lock the
proxy takes, so a running proxy makes it fail.

**Check an edited products file while the proxy runs.** `check --products`
prints only the `settings` and `products` lines, and exits 0 when both pass. It
opens no store and makes no network call, so it runs beside a running proxy:

```bash
docker run --rm --env-file .env \
  -v "$PWD/products.json:/config/products.json:ro" \
  ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> check --products
```

The `products` line is the same as in the full check, with the same refusals
startup makes. The running proxy keeps the products file it read when it
started: restart it to use the edited one
([Stopping the proxy](#stopping-the-proxy)). The check makes no call that can
move money or settle (no verify, no settle, no sale record), and it never prints
a secret or an error's message. A line that failed because something did not
answer or could not be read keeps the error's class and adds, in the kit's own
words, what to check next: which setting, or what this machine must be able to
reach.

`GET /healthz` is a different thing: it is the running proxy's readiness probe.
`check` is what you run before you start it.

## Run it as a container

The kit is published as a container image, so you do not need Node, a clone or a
build:

```
ghcr.io/d-hinders/haven-paywall-proxy
```

The image sets two paths for you, and you do not put them in the env file:

| Path | What it is |
|---|---|
| `PRODUCTS_FILE=/config/products.json` | Your products file, mounted read-only. On Railway, your own Dockerfile copies it into the image instead ([Host it on Railway](#host-it-on-railway)). |
| `PAYMENTS_DB=/data/payments.sqlite` | The consumed-payment store, on the `/data` volume. `SALES_OUTBOX` defaults to `sales-outbox.jsonl` beside it, so the outbox lands at `/data/sales-outbox.jsonl`. |

The `docker run` command is step 7 of the
[Quickstart](#quickstart-a-first-paid-call-on-base-sepolia).

### Which tag to pin

Every command in this README writes the tag as `dev-<short-sha>`. This is the
one rule for what to put there:

- **Pin a tag with a commit in its name, not `dev` or `pilot`.** Those two move:
  `dev` whenever a change to the kit is merged to `dev`, `pilot` at each
  release. A moving tag pulls config-breaking changes into your container on
  restart.
- **Pin the newest `pilot-<short-sha>` tag when the registry lists one;
  otherwise the newest `dev-<short-sha>`.** A `pilot-` image is built at each
  release, a `dev-` image whenever the kit changes on `dev`, so a newer `dev-`
  tag is normal and does not change the rule.

**Store changes.** An image that changes the payment store upgrades an existing
`/data` itself when it starts
([Move to a newer image tag](#move-to-a-newer-image-tag)); there is no step for
you. So far one image line does: every image built from the change that binds a
settled payment to its path (#5197) or later adds one column, for that path.

`<short-sha>` is the commit the image was built from, shortened to seven
characters. The image's `org.opencontainers.image.revision` label carries the
full hash (below).

The tags are listed on the
[package page](https://github.com/d-hinders/Haven-AI/pkgs/container/haven-paywall-proxy),
but that page does not order them by date. This prints the tag the rule names,
using the registry's public API and `docker buildx`:

```bash
IMG=ghcr.io/d-hinders/haven-paywall-proxy
TOKEN=$(curl -s "https://ghcr.io/token?scope=repository:d-hinders/haven-paywall-proxy:pull" | sed -E 's/.*"token":"([^"]+)".*/\1/')
TAGS=$(curl -s -H "Authorization: Bearer $TOKEN" https://ghcr.io/v2/d-hinders/haven-paywall-proxy/tags/list | grep -oE '"(dev|pilot)-[0-9a-f]+"' | tr -d '"')
KIND=dev; printf '%s\n' $TAGS | grep -q '^pilot-' && KIND=pilot
for t in $(printf '%s\n' $TAGS | grep "^$KIND-"); do
  printf '%s %s\n' "$(docker buildx imagetools inspect "$IMG:$t" --format '{{ .Image.Created }}')" "$t"
done | sort | tail -1
```

It prints the build time and the tag, for example
`2026-11-26 11:42:35.540553599 +0000 UTC pilot-48a6ea0`. It looks at `dev-`
tags only when no `pilot-` tag is listed. It asks the registry about each tag
of the kind it selected, one at a time, and prints only when it has finished:
with dozens of tags that can take a minute or more, with nothing on the screen
meanwhile. If it prints nothing, the tag list
could not be read: pick the tag from the package page by the rule above.

### The files that match your image

The README, `products.example.json` and `.env.example` on `dev` belong to the
newest `dev-` image. For any other image, use the ones from the commit it was
built from:

- **From `dev-44b1e80` on, the image prints its own examples:**
  `example-products` and `example-settings` (quickstart steps 4 and 5).
- **For any image, the repository at the image's commit** holds all three. The
  commit is the `<short-sha>` in the tag's name, so no Docker command is
  needed:

  ```
  https://github.com/d-hinders/Haven-AI/tree/<short-sha>/packages/paywall-proxy
  ```

  For `pilot-48a6ea0` that is
  `https://github.com/d-hinders/Haven-AI/tree/48a6ea0/packages/paywall-proxy`.
  Follow that README for that image's products file, settings and commands.
  Keep the tag rule and the script from this page: an older README's script
  can print a `dev-` tag while a `pilot-` tag is listed.

**Read the commit inside the image.** Images from `dev-b9657c0` on carry
`org.opencontainers.image.revision`, the commit they were built from, beside
the Dockerfile's own labels; older tags do not:

```
docker inspect ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> \
  --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}'
```

From `dev-44b1e80` on, the image prints the same commit, so a merchant who
reports a problem can name the build without `docker inspect`:

```bash
docker run --rm ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> --version
```

`--help` lists every command the image answers.

**Apple Silicon.** The image is published for `linux/amd64` only. On an Apple
Silicon Mac, add `--platform linux/amd64` to `docker run`; the image then runs
under emulation, and Docker warns about the platform.

**Use a named volume for `/data` (recommended).** Docker creates it with the
image directory's ownership, so the container's non-root user can write it. A
host-directory bind mount is the second choice, and it has two caveats: the
directory must be writable by uid 1000, and SQLite file locking across Docker
Desktop bind mounts on macOS is not dependable. A store the process cannot open
for a permission reason says so in words — it names the directory and says it is
not writable — rather than printing a bare error class.

**One container per `/data` volume.** The proxy locks `PAYMENTS_DB` and refuses
to start while another process holds it. So: stop the old container before
starting the new one, never scale above one replica on a volume, and run
`report-sale`, `owed` and the full `check` with the proxy container stopped
(`check --products` runs beside it,
[Check the deployment before real traffic](#check-the-deployment-before-real-traffic);
`owed` can read a copy of the store instead,
[Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)).
A second container started on the same volume exits non-zero with the store's
locked message.

**Back `/data` up like a ledger**: a disk snapshot, or a copy with the proxy
stopped ([Back up and restore `/data`](#back-up-and-restore-data)). Nothing can
read the store while the proxy holds its lock, `sqlite3 .backup` included.

The image's entrypoint is the CLI, so the subcommands run through it:

```bash
docker run --rm --env-file .env -v haven-kit-data:/data \
  ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> report-sale 0x<transaction-hash>
```

`--help` lists them all: `check`, `check --products`, `report-sale`, `owed`,
`example-products`, `example-settings`, `--version` and `--help`. The last four
read no setting and open no store, so they run without `--env-file` or a volume.
`check --products` reads the settings and the products file only, so it needs
`--env-file` and the products file but no volume. `owed` needs the volume and
no `--env-file`
([Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)).

Put the tag you pin in place of `dev-<short-sha>` ([Which tag to pin](#which-tag-to-pin)).
An image older than `dev-44b1e80` answers only `check` and `report-sale`, and an
image built before #5245 does not have `owed`.

### Stopping the proxy

On `SIGTERM`, `SIGINT` or `SIGHUP` (`docker stop`, Ctrl-C, a closed terminal, a
process manager), the proxy:

1. stops taking new connections;
2. lets every call in flight finish, a paid one included, and sends each answer
   whole, even to a slow reader, for up to its *drain limit*: the 110 s a paid call can spend before its upstream call (the chain
   read, verify, the wait for an upstream slot, settle and the settle search)
   plus `UPSTREAM_TIMEOUT_MS`. That is 290 s with the default upstream timeout,
   and a lower `UPSTREAM_TIMEOUT_MS` shortens it;
3. exits 0.

It logs `stopping`, with `signal`, `in_flight` and `drain_limit_s`, when the
stop begins, and `stopped`, with `cut_at_limit`, when it ends. Open
connections with nothing in progress are closed when the stop begins. A request
sent on a connection that was still answering is answered 503 `stopping` with
`Retry-After: 5`, before any payment, and that connection is closed.

A call still open at the drain limit is cut, and `cut_at_limit` counts it. A
paid call cut while it waits on its upstream is recorded failed
(`upstream_failed_after_settlement` with `reason: "buyer_disconnected"`), as when
a buyer goes away, so its buyer can get the call with the same payment and a
`SIGN-IN-WITH-X` proof ([Who can pay](#who-can-pay)).

A second signal while the proxy drains cuts what is left at once, without
waiting for the drain limit. A paid call cut that way while its payment is still
settling is left as after a crash: the stopped proxy cannot know whether the
transfer landed, so the record stays `settling` and the `stopped` line counts
it in `still_open`. The next proxy resolves it from the chain when the buyer
presents the payment again, and the buyer then gets the call with a
`SIGN-IN-WITH-X` proof ([Who can pay](#who-can-pay)). Send one signal and let
the drain run, unless you mean to cut.

**Give the host that long.** A host that kills the container before the drain
ends cuts the calls in flight anyway, and no `stopped` line is written:

- **Docker:** `--stop-timeout 300` on `docker run` (Quickstart step 7 carries
  it), or `docker stop -t 300`. Docker documents a default of 10 s, and on
  Docker Desktop we measured 1 s (2026-12-05). With the step 7 command and no
  `--stop-timeout`, a 15 s call was cut when `docker stop` ran a second after
  it started (the client saw the connection close, and the container exited
  137). With `--stop-timeout 300`, the same call answered 200 and the proxy
  logged `stopped` with `cut_at_limit` 0.
- **Railway:** set the service variable `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` to
  `300` ([Host it on Railway](#host-it-on-railway)). Railway's default is 0
  seconds between `SIGTERM` and `SIGKILL`, so without it Railway cuts the calls
  in flight at once. Railway's documentation, read on 2026-12-05, names no
  maximum. Haven has not run this on Railway.

The stopping proxy holds the store's lock until it exits, so a new container
started on the same volume during the drain exits with `PAYMENTS_DB is locked by
another process.` Start the new one once the old one has exited: `docker stop`
returns then.

### Running from source

The package requires Node 24 or newer (`engines.node` is `>=24`). From a fresh
clone, install the workspace's dependencies before building: the build runs
`tsup`, which a fresh clone does not have.

```bash
git clone https://github.com/d-hinders/Haven-AI.git
cd Haven-AI
npm ci
npm run build -w packages/paywall-proxy
export KIT="$PWD"
```

`npm ci` installs the whole workspace from `package-lock.json`. Without it the
build stops at `sh: tsup: command not found`.

Then put your settings and products file in a directory of their own and start
the proxy from there. `.env.example` is not a shell file: do not `source` it or
`.` it, because its values are unquoted and a shell reads
`OPERATOR_NAME=Your Company` as a command. Load it with Node's own loader, which
reads the file as written:

```bash
mkdir -p ~/haven-kit && cd ~/haven-kit
cp "$KIT/packages/paywall-proxy/products.example.json" products.json
cp "$KIT/packages/paywall-proxy/.env.example" .env
# fill in .env and products.json
```

`PRODUCTS_FILE` and `PAYMENTS_DB` stay set when you run from source: the image
sets them to `/config/products.json` and `/data/payments.sqlite`, and nothing
else does. `.env.example`'s `./products.json` and `./payments.sqlite` are
relative to the directory you start the proxy from, so they are the two files in
`~/haven-kit` above.

Before you start it, run `check` with the proxy stopped (see
[Check the deployment before real traffic](#check-the-deployment-before-real-traffic)):
it tells you whether the settings, the products file, the RPC, the Coinbase key
and the Sales key work, and exits non-zero when one does not.

```bash
node --env-file=.env "$KIT/packages/paywall-proxy/dist/index.js" check
```

Then start it:

```bash
node --env-file=.env "$KIT/packages/paywall-proxy/dist/index.js"
```

Then check it:

```bash
curl -s http://127.0.0.1:8080/healthz
# {"status":"ok","commit":"<the build's commit>","network":"eip155:84532"}
# with HAVEN_MERCHANT_KEY set, it also carries "sales":{"reporting":"accepted","outbox_depth":0}
# ("reporting" is what Haven said about the key: accepted, refused,
#  Sales off for the account, or not verified)
# while an upstream is refusing your key, it also carries "upstreams_refusing":1
# (a count, never the upstream's name)

curl -s http://127.0.0.1:8080/.well-known/x402
# the discovery document: your products, prices, network, asset, pay_to, operator

curl -s -i -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"your-provider/your-model","messages":[{"role":"user","content":"hi"}]}'
# HTTP/1.1 402 Payment Required
# PAYMENT-REQUIRED: <base64 challenge>
# {"error":"payment_required","message":"Payment required","x402Version":2,
#  "resource":{...},"accepts":[{"scheme":"exact","network":"eip155:84532",
#  "amount":"10000","payTo":"0x...","maxTimeoutSeconds":300,"asset":"0x036CbD53842c5426634e7929541eC2318f3dCF7e",
#  "extra":{"name":"USDC","version":"2"}}],...}
```

The same three checks work against the container, at its published port. Use one of your own product routes in place of the chat route, and for a `GET` route leave out `-X POST` and the body.

## Host it on Railway

Railway is one worked example, not a requirement: any host that gives the
container a public `https` origin and a persistent disk works. **It needs a paid
Railway plan or an active trial.** On an expired trial, creating the project
fails with "Your trial has expired. Please select a plan to continue using
Railway." (Haven's own test, 2026-11-24). For a first test call without a
Railway plan, use the quick tunnel in Quickstart step 7. Haven's own demo
is configured to run on Railway too, and its settings are in
[`docs/operations/railway-services.md`](../../docs/operations/railway-services.md)
§ *Paywall-proxy (the #4892 demo)*. That recipe builds from source, because the
demo's products file lives in the repository; this one deploys the published
image with your own products file, which is why the two are kept apart.

**The products file.** Railway cannot mount a single file into a container: a
volume mounts a directory. So the image's `PRODUCTS_FILE=/config/products.json`
has nothing to read unless the file is in the image. Put a two-line Dockerfile
beside your `products.json`, in your own repository or in a folder you deploy
with `railway up`:

```dockerfile
FROM ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha>
COPY products.json /config/products.json
```

Put the tag you pin in place of `dev-<short-sha>` ([Which tag to pin](#which-tag-to-pin)). Railway builds this
Dockerfile and deploys it, so the products file stays in version control and a
change to it is a commit and a redeploy. The base image declares
`VOLUME ["/data"]`, and Railway accepts a build that inherits it (checked
2026-11-23). The copied file is readable by the image's non-root user without
`--chown` (checked 2026-11-23: `COPY` leaves it `root:root` mode 644, which uid
1000 can read).

**The service.** One service, one replica, one volume mounted at `/data`, and
the healthcheck path `/healthz`:

| Setting | Value |
|---|---|
| Source | the folder or repository with the Dockerfile above at its root |
| Volume | one, mounted at `/data` |
| Replicas | one. The proxy locks `PAYMENTS_DB`, and a second process on the same store refuses to start |
| Healthcheck | `/healthz` |
| Sleep | your choice; see *Sleep* below |

**Variables.** Set the variables from Quickstart step 5, with these values on
Railway (`PUBLIC_BASE_URL` is in step 5 already; the other three are new):

| Variable | Value |
|---|---|
| `PUBLIC_BASE_URL` | the service's `https://` Railway domain, with no port |
| `CLIENT_IP_HEADER` | `X-Real-IP`, the client address Railway's edge sets (what Haven's own service uses) |
| `RAILWAY_RUN_UID` | `0` — see *Volume ownership* below |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `300`, so a redeploy lets calls in flight finish. Railway's default, 0, cuts them ([Stopping the proxy](#stopping-the-proxy)) |

Do not set `PORT`: Railway injects it, and the proxy listens on it (checked
2026-11-23: the container saw `PORT=8080`, the proxy logged `port=8080`, and
the public domain served `/healthz` with no port setting). Do not paste
`PRODUCTS_FILE` or `PAYMENTS_DB` from `.env.example`: they would override the
image's paths, and the image's paths are the ones this recipe mounts. Delete
those two lines, as Quickstart step 5 says.

**Step by step.** This order works (followed end to end on 2026-11-26, from a
folder holding only the Dockerfile and `products.json`, with the Railway CLI;
the dashboard does the same things):

1. **Create the project and the service.** `railway init` creates a project
   and `railway add` adds an empty service (or, in the dashboard, connect your
   repository as the service's source). A new project's first environment
   is called `production` by Railway, whatever network you run; the name does
   not change anything here. `railway init` links the folder it is run in to
   that project: run every later `railway up` from that same folder, or run
   `railway link` first. With Railway CLI 5.62.1, `railway up --ci` from a
   folder no project is linked to creates a new project and service named after
   the folder and deploys there (Haven's own test, 2026-11-27, got a stray
   project that way).
2. **Add the volume** at `/data` (`railway volume add`, mount path `/data`).
3. **Generate the domain** (`railway domain`). Do this before the variables:
   `PUBLIC_BASE_URL` is that domain, and it does not exist until you generate
   it.
4. **Set the variables**, including `RAILWAY_RUN_UID=0`, before the first
   deploy. Paste the secrets (`CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`,
   `HAVEN_MERCHANT_KEY`) straight into the service's variables. In the
   dashboard, an edit is held as a *staged change* until you click **Deploy**
   on the banner at the top of the canvas (Railway's staged-changes guide,
   checked 2026-11-26): a variable you pasted is not in the service until you
   do. With no source deployed yet, applying runs nothing.
5. **Run the check on Railway.** Add a third line to the Dockerfile for one
   deploy:

   ```dockerfile
   CMD ["check"]
   ```

   The image's entrypoint is the proxy's CLI, so this deploy runs `check` with
   the service's own variables and volume, prints one line per check in the
   deploy log, and exits. No proxy is running yet, so the store's lock is free.
   Deploy it from the folder with `railway up` (it uploads the folder and
   builds the Dockerfile at its root), or by pushing it to the connected
   repository. Checked 2026-11-26: every line `ok`, and the store and outbox
   lines named `/data`. Do this before you set the healthcheck: the check
   container exits without serving `/healthz`.
6. **Deploy the proxy.** Remove the `CMD` line and deploy again. What you
   should see: the `started` line in the deploy log, and `status: ok` on
   `https://<your-domain>/healthz`.
7. **Set the healthcheck, replicas and sleep** in the service's settings:
   the healthcheck path `/healthz`, one replica, and Serverless (Railway's
   new name for Sleep) as you choose. Railway's healthcheck page puts the
   path "under your service settings", and its scaling guide puts replicas
   in the service settings' *Scale* section (both checked 2026-11-26).

**Volume ownership, and the non-root user.** Railway mounts a volume as `root`
(Railway's volumes page, checked 2026-11-23), so a volume at `/data` is not
writable by the image's `node` user (uid 1000). The proxy then exits at startup
with:

```
PAYMENTS_DB cannot be opened: the directory "/data" is not writable by this process. …
```

Railway's documented answer is the service variable `RAILWAY_RUN_UID=0`, which
runs the container as root (checked 2026-11-23: with it, the container's first
process ran as uid 0; without it, as uid 1000). That gives up the image's
non-root posture for this service: the proxy process can write anywhere in the
container, and a compromise of the proxy is no longer contained by the user
boundary. The alternative is a host where you can set the volume's ownership to
uid 1000; Railway does not offer that.

Checked on a Railway volume on 2026-11-26: with `RAILWAY_RUN_UID=0`, `check`
named `/data/payments.sqlite` and `/data/sales-outbox.jsonl`, and the proxy
logged `started` with the store open. If you see the error above instead, the
variable is missing.

**Check before the first deploy.** `check` cannot run inside the running
service: it takes the store's exclusive lock and fails with `in use by a
running proxy; stop it first`. On Railway, run it as its own deploy (step 5
above). To run it on your own machine instead, you need the same settings in a
local `.env`, secrets included:

```bash
docker run --rm --env-file .env \
  -v "$PWD/products.json:/config/products.json:ro" \
  -v haven-kit-data:/data \
  ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> check
```

Use the same tag as your Dockerfile ([Which tag to pin](#which-tag-to-pin)).

**Redeploys.** Railway does not run two deployments of a service with a volume
at once: it stops the old container before starting the new one, so the store
lock is never contended, and a redeploy has a window with no container
serving (Railway's healthcheck documentation, checked 2026-11-23). With
`RAILWAY_DEPLOYMENT_DRAINING_SECONDS` set, that window lasts as long as the
longest call still in flight, up to the drain limit: the old container stops
taking connections at `SIGTERM` and holds the store until its calls are done. On
2026-11-26 a second deploy on the same volume started cleanly, but the first
deploy was the `check` run, which had already exited: taking the lock over from
a running proxy is still untested on Railway. In Docker on 2026-12-05, a second
proxy started on the volume while the first ran exited at once with
`PAYMENTS_DB is locked by another process`, and started cleanly once the first
was stopped. A buyer's call in that window gets a connection error, not a
charge.

**Sleep.** Railway's Sleep setting (now called Serverless) stops an idle service after about ten
minutes without traffic and cold-starts it on the next request
([`railway-services.md`](../../docs/operations/railway-services.md) § *Sleep*).
Haven's own demo is configured with Sleep on. With Sleep on, a buyer's first
call after an idle period waits for the container to start — measured at
3.8–5.0 s for Haven's demo — and then gets the normal 402 challenge; nothing is
charged for the wait. With Sleep off the service answers immediately and bills
for the time it is up.

## Changing a running deployment

The proxy reads its settings once, when it starts. A changed key, a new image
tag or a restored `/data` takes effect only when the container is created
again: `docker restart` keeps the settings the container was created with, even
when the env file has changed since. Each routine below therefore stops the
container, removes it, and runs it again with the quickstart's
[step 7](#quickstart-a-first-paid-call-on-base-sepolia) command. On Railway, a
changed variable is held as a staged change until you click **Deploy**, and that
deploy does the same ([Host it on Railway](#host-it-on-railway)).

**What a stop does to a call in flight.** `docker stop` lets the calls in
flight finish and sends their answers before the proxy exits, for as long as
the container's stop timeout allows: the step 7 command sets
`--stop-timeout 300`. A call still open when the host kills the container is
cut, and a paid one among them may already be settled: its buyer can get the
call only by presenting the same payment again with a `SIGN-IN-WITH-X` proof,
which a Haven agent does not do yet ([Who can pay](#who-can-pay)). Send one
stop and let it run ([Stopping the proxy](#stopping-the-proxy)). A buyer who
calls while no container is running gets a connection error, not a charge.

The examples use the quickstart's names: the container `haven-paywall-proxy`,
the volume `haven-kit-data`, and `dev-<short-sha>` for the tag you pin. On an
Apple Silicon Mac, add `--platform linux/amd64` to each `docker run`.

### Change a key

Change one key at a time, and revoke the old key last: a key revoked while the
proxy still uses it fails real calls.

1. **Create the new key** where the old one came from:
   - the upstream key, at your upstream provider;
   - the Coinbase key, in the CDP portal, with the same settings as the first
     one ([Coinbase developer keys](#coinbase-developer-keys));
   - the Sales key, on **Sales → Setup → Sales keys**, on the same Sales account
     as the old one.
2. **Change the setting** in your env file (on Railway, in the service's
   variables):
   - upstream: `UPSTREAM_API_KEY`, or `UPSTREAM_<NAME>_API_KEY` for a named
     upstream;
   - Coinbase: both `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET`;
   - Sales: `HAVEN_MERCHANT_KEY`.
3. **Run `check` with the new settings while the proxy still serves.** Leave
   out the `/data` volume, so `check` does not need the store the running proxy
   has locked:

   ```bash
   docker run --rm --env-file .env \
     -v "$PWD/products.json:/config/products.json:ro" \
     ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> check
   ```

   Its `store` and `outbox` lines then describe the container's own empty
   directory, not your volume. If the changed key's line fails, fix the value
   and run it again; the running proxy still has the old key, and nothing has
   changed for buyers.
4. **Stop the proxy, remove it, and start it again** with the step 7 command:

   ```bash
   docker stop haven-paywall-proxy && docker rm haven-paywall-proxy
   ```

5. **Revoke the old key** where you created it.

What you should see: the changed key's line in `check` turns `ok`:

- upstream: `upstream: ok (GET <path> at <host> answered 200)`. The line is
  `skipped` when `UPSTREAM_CHECK_PATH` is unset; then only a paid call proves
  the key;
- Coinbase: `coinbase key: ok (exact on eip155:84532)`;
- Sales: `sales key: ok (the key was accepted)`. After step 4 the running
  proxy logs a `sales_key` line with `state` `accepted` and `source`
  `startup_probe`, and `/healthz` carries `"reporting":"accepted"`.

A key the provider has already revoked shows as `fail` on its line, saying
why.

Why the order matters:

- **Upstream key.** The proxy settles a payment before it forwards the call. If
  the upstream refuses the key, the buyer has paid and gets
  `upstream_auth_refused` with nothing delivered. So the old key stays valid
  until the proxy runs with the new one.
- **Coinbase key.** A secret that cannot sign refuses startup, and `check`
  says so, so a secret that was cut short when pasted is caught at step 3,
  while the old key still serves.
- **Sales key.** A sale record in the outbox does not carry the Sales key (its
  `key` field is the payment's): it is sent with whatever Sales key the proxy
  has when it sends it. Records queued while the old
  key was refused are sent with the new key once the proxy runs with it; the
  outbox's first pass comes about a minute after the start. A refused key is a
  401, and the outbox keeps such a record for 24 hours
  ([Sales reporting](#sales-reporting)), so finish the change within a day of
  revoking the old key. The new key must belong to the same Sales account: a
  record for a payment that went to another account's address is refused (422
  `no_payment_to_account`) and dropped.

### Move to a newer image tag

Which tag to move to is the rule in [Which tag to pin](#which-tag-to-pin). Read
[The files that match your image](#the-files-that-match-your-image) for the new
tag's products file and settings before you move.

**The payment store upgrades itself.** An image that needs a store column an
existing `/data` lacks adds it when it starts, in the same transaction as its
startup write: every payment and every challenge nonce is kept, and the new
column is empty on the payments already there. You run no command for it. If the
upgrade fails the transaction is rolled back, the proxy does not start, and the
file is as it was. The one column added so far is the path a payment was first
presented on ([Path parameters](#path-parameters)); a payment recorded before it
has none.

1. **Check the new tag while the old one still serves.** Run `check` with the
   new tag and no `/data` volume, so it does not need the store the running
   proxy has locked:

   ```bash
   docker run --rm --env-file .env \
     -v "$PWD/products.json:/config/products.json:ro" \
     ghcr.io/d-hinders/haven-paywall-proxy:<new-tag> check
   ```

   Its `store` line (and its `outbox` line, when `HAVEN_MERCHANT_KEY` is set)
   then says `will be created at /data/…`: it describes the container's own
   empty directory, not your volume. Every other line tests your settings and
   products file against the new image.
2. **Stop and remove the old container:**

   ```bash
   docker stop haven-paywall-proxy && docker rm haven-paywall-proxy
   ```

3. **Start the new tag** with the step 7 command, on the same `haven-kit-data`
   volume, with `<new-tag>` in place of the old tag.

What you should see: `/healthz` answers `"status":"ok"` again, with the new
build's `commit` (images from `dev-44b1e80` on carry it), and
`docker run --rm ghcr.io/d-hinders/haven-paywall-proxy:<new-tag> --version`
prints the same commit.

Between steps 2 and 3 no container serves, and a buyer's call gets a connection
error, not a charge. The new container cannot start before the old one is gone:
a second proxy on the same volume exits with `PAYMENTS_DB is locked by another
process.`

**To go back**, do steps 2 and 3 again with the old tag, so keep a note of the
tag you moved from. Going back works on the same volume: an added store column
may be left empty, and an earlier image names only the columns it knows. Two
things follow while the earlier image runs. It does not know the rule the
column carries, so it forwards a settled payment on any path of its product,
as it always did. And a payment it records has no path, so that payment is
forwarded on any path of its product after you move forward again too. This
was tested by running the earlier image's own write statement against a store
this image created and against one it upgraded, and in review by running the
earlier image's store code against both. The earlier image itself was not run.

**On Railway**, run step 1 on your own machine, with a local `.env` holding the
service's variables and no `/data` volume
([Host it on Railway](#host-it-on-railway), *Check before the first deploy*).
Do not run it as a `check` deploy on a live service: Railway stops the running
container first, so that deploy takes the proxy offline until the next one, and
it fails the healthcheck. Then change the tag in your Dockerfile's `FROM` line
and deploy; Railway stops the old container before it starts the new one.

### Back up and restore `/data`

`/data` holds the payment store (`payments.sqlite`) and the sales outbox
(`sales-outbox.jsonl`, created when the first record is queued). Back it up like
a ledger. Two ways work:

- **A snapshot of the disk or volume**, taken by your host (on Railway, a volume
  backup).
- **A copy of the directory with the proxy stopped.** The proxy holds
  SQLite's exclusive lock on the store while it runs, so no SQLite client can
  open it then, `sqlite3 .backup` included. A plain file copy can still read
  the bytes, but a copy taken from a running proxy is not a backup. The kit has
  no backup command of its own. On Railway, use a volume backup.

To copy, with the proxy stopped:

```bash
docker stop haven-paywall-proxy && docker rm haven-paywall-proxy
BACKUP="backup-$(date +%Y-%m-%d-%H%M)"
mkdir "$BACKUP" && chmod 777 "$BACKUP"
docker run --rm --entrypoint sh \
  -v haven-kit-data:/data -v "$PWD/$BACKUP:/backup" \
  ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> -c 'cp -a /data/. /backup/'
```

A new directory for each copy keeps one backup from mixing with another. The
`chmod` lets the container's user (uid 1000) write into it. Then start the proxy
again with the step 7 command.

To restore, stop and remove the proxy (`docker stop haven-paywall-proxy &&
docker rm haven-paywall-proxy`), then copy the backup onto a new volume, so the
old one is left as it was. `BACKUP` is the backup directory you restore from:

```bash
docker volume create haven-kit-data-restored
docker run --rm --entrypoint sh \
  -v haven-kit-data-restored:/data -v "$PWD/$BACKUP:/backup:ro" \
  ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> -c 'cp -a /backup/. /data/'
```

Then run `check` and start the proxy with `haven-kit-data-restored` in place of
`haven-kit-data`, and use that name in every later command (`check`,
`report-sale`, the next backup).

What you should see: `check` prints `store: ok (the file at
/data/payments.sqlite can take the exclusive lock)`, and the proxy logs
`started`.

**What a restore loses.** A payment settled after the backup is unknown to the
restored store. If its buyer presents that payment again, the proxy finds the
settlement on the chain. It does not charge again, and it does not forward the
call without a proof that the request comes from the payer: it answers 200
`payment_retry_needs_proof`. With the payer's `SIGN-IN-WITH-X` proof it forwards
the call once more, still without a charge, and after that it answers
`payment_already_delivered`. So each such payment can be served once more than
it was paid for, and only to its own payer. A Haven agent does not present a
payment again in this case: its retry runs only inside the request that paid
([Who can pay](#who-can-pay)).

A sale record still waiting in the outbox when the backup was taken is restored
with it and sent. A sale record queued after the backup and not yet accepted by
Haven is lost, and `report-sale` cannot rebuild it: it reads the payment from
the store, and for a payment the restored store never saw it answers
`PAYMENTS_DB has no payment with transaction hash …`. That payment is usually
not reported when its buyer presents it again either: only when the proxy could
not read the settlement's transaction at once, and finds it later, is the sale
reported then. Records Haven had already accepted stay on your Sales page.

## Who can pay

**Any x402 buyer that pays USDC on your `NETWORK` can pay — including x402's
own v2 EVM client, which signs `validAfter: "0"`.** The kit does not limit the
signed validity window (`validBefore - validAfter`). It refuses a payment whose
`validBefore` is more than 1,200 s ahead of its clock (the 300 s advertised
timeout plus 900 s of slack), and it bounds the recovery search that proves a
payment did not land from that same bound: the search starts at the later of the
signed `validAfter` and `validBefore - 1,200 s`, less a margin. Every settle
call the kit ever sent for an authorization was sent after
`validBefore - 1,200 s`, so a transfer before that moment was not caused by this
kit. The bound comes from the signed authorization alone, so it is the same on
every presentation, after a release and after a restart. The searched range is
about 900 blocks, well inside the 21,600-block cap the search can cover in full.

**One residual, accepted by the owner (2026-12-04).** An authorization used
on-chain before `validBefore - 1,200 s` is refused, even if that earlier use
paid this merchant — for example a transfer the buyer sent itself, or a proxy
whose clock was far off. The refusal says what is known: no transfer for it was
found in the time this proxy could have settled it. It does not claim the
authorization was never used to pay this merchant.

**x402's own v2 EVM client works.** The exact EVM scheme's client in
`@x402/evm` — tested on **2.29.0**, the version this repository pins — signs
`validAfter: "0"` and `validBefore: now + maxTimeoutSeconds`, so its window is
the whole unix epoch; the kit accepts it. Haven's own SDK signs with a
different library and is unaffected.

**A version 1 client can pay only where the deployment turns it on.** By
default the kit challenges with `x402Version: 2` and refuses a version 1
payment. With `X402_V1=on` a version 1 client can pay; [x402 version
1](#x402-version-1) says what that changes and what has been tested.

Beyond that, a payment from the merchant's own agent or account is a move
between your accounts. Haven shows it as "Moved between your accounts" and it is
**not a sale**, so it does not appear as revenue on the Sales page. The proxy
does not ask who the buyer is; it accepts any wallet that signs the EIP-3009
authorization its challenge asks for, and the sale record's `payer` is that
wallet's address. A payment from [The test buyer](#the-test-buyer) is one of
those: it comes from a wallet outside Haven, so it is a sale, though the money
is your own.

What has been tested: on Haven's own runs, every live paid call but one came
from a Haven agent. The one, on 2026-12-20, was a single payment of 0.01 test
USDC on Base Sepolia from a plain-key wallet outside Haven, made with x402's own
v2 EVM client through [The test buyer](#the-test-buyer) against a proxy on
`localhost` (the transaction is recorded on #5132). A buyer outside Haven paying
a proxy at a public address has not been tried. The kit's own tests pay with
a plain wallet that signs the authorization, against a stand-in for Coinbase's
facilitator, and with x402's own v2 EVM client against a stand-in chain.

**A contract wallet cannot pay the kit.** A buyer whose paying address is a
contract wallet (a smart account, a Safe, an ERC-4337 account) signs through its
contract with ERC-1271, or with ERC-6492 before it is deployed. The kit's own
check recovers a signer from the signature and compares addresses, and it makes
no chain call, so it cannot verify a contract wallet's signature. The payment is
refused with `payment_invalid` and this message, before Coinbase's facilitator
is asked:

> Invalid EIP-3009 signature: it does not recover to the payer address. This
> merchant cannot verify a contract wallet (ERC-1271) signature; pay from an
> ordinary key.

The refusal is the kit's, not the chain's. USDC v2.2 on Base Sepolia validates
an EIP-3009 signature through `SignatureChecker`, which falls back to ERC-1271
for a signer that has code, and `@x402/evm` 2.29.0's `exact` facilitator
verifies a payer with code through `isValidSignature` before it simulates the
transfer. Both would accept a deployed contract wallet's payment. Supporting it
in the kit would add a chain read to the check on an unpaid caller's request, so
it is the owner's decision and is not built here (#5162). A Haven agent pays by
EIP-3009 from its delegate address, which is an ordinary key, so this does not
affect Haven buyers.

**A Haven agent needs an open budget.** An agent whose budget is pinned to one
recipient cannot pay an arbitrary merchant, because the pin restricts the
transfer to that recipient.

If the upstream call fails after settlement, the buyer gets HTTP 200 with
`error: "upstream_failed_after_settlement"` and the transaction hash. The
payment settled, so the answer stays 2xx. Serving the call again needs a
`SIGN-IN-WITH-X` proof signed by the payer. A Haven buyer whose SDK holds the
payer's key does that itself, in the same request: it presents the same payment
again with the proof, at most twice, and only to the URL it paid (#5199). So a
call that failed once and works on a retry is delivered without you doing
anything, and without a second charge. A Haven agent on the hosted path is told
how to do the same.

When the retries do not deliver either, the buyer has paid for nothing and your
log is where you see it. The buyer's owner sees it too: Haven does not record
the answer as a delivered purchase. Once it has verified the settlement
on-chain it shows the payment as needing attention, and says the money is with
you. For the pilot you refund that buyer by hand.

Haven does not retry in the other cases where a settled payment needs a second
forward: a settle whose outcome was unknown, or a proxy that restarted in the
middle. Those too are a refund by hand.

The `owed` command lists every payment in the store that settled and was never
delivered, with its amount, product, transaction hash and the address that
paid, so you do not have to rebuild that list from the log
([Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)).

A Haven buyer whose agent pays through the EIP-3009 bridge makes two transfers
for one sale: one from its account to the agent's own address, then the payment
to your `PAY_TO`. Only the second reaches you; the buyer's history shows both.

These are the rules of the sale, and the discovery document states them in its
`terms` object, so a buyer's agent can read them before it pays. `terms` is the
one place they are written for the buyer; this section is the merchant's view of
the same facts.

## x402 version 1

x402 has two wire versions. The kit speaks version 2. A buyer whose client
speaks only version 1 (the older `x402` npm package) cannot pay a deployment
unless that deployment sets `X402_V1=on`. The setting is off by default, and a
deployment that does not set it answers exactly as it did before the setting
existed.

**What turning it on changes for every caller.** The JSON body of every 402
that carries a challenge (the unpaid challenge, and a refusal of a payment for
a product) carries the version 1 challenge instead of the version 2 one. A 402
with no challenge in it, such as preview's refusal of a payment, is unchanged:

```text
{"error":"payment_required","message":"Payment required","x402Version":1,
 "accepts":[{"scheme":"exact","network":"base-sepolia","maxAmountRequired":"10000",
             "resource":"https://…/your/route","description":"…","mimeType":"application/json",
             "payTo":"0x…","maxTimeoutSeconds":300,"asset":"0x…","extra":{"name":"USDC","version":"2"}}]}
```

A version 1 client reads the challenge from the body, and one body cannot hold
both: the legacy fetch wrapper parses every entry of `accepts` with the `x402`
package's schema, and that schema refuses a version 2 entry (the wrapper is
`x402-fetch` 1.1.0, read from its published source and not run here; the schema
is measured on `x402` 1.2.0). The `PAYMENT-REQUIRED` header is not changed. It carries the version 2
challenge, encoded as before, and a version 2 client reads it from there.
**A client that reads the version 2 challenge from the body instead of the
header will not find it on a deployment with the setting on.** Haven's SDK
(`parsePaymentRequired`), x402's version 2 client (`@x402/core` 2.29.0) and [the test
buyer](#the-test-buyer) read the header.

**How a version 1 payment is taken.** A version 1 client sends it in
`X-PAYMENT`, as `{ x402Version: 1, scheme, network, payload }`. The kit reads a
payment from either header, as before, and goes by the version the payload
declares: only the number 1 makes it a version 1 payment.

1. Its envelope is compared with the version 1 option the same request is
   quoted: the scheme, and the network by its version 1 name (`base-sepolia`).
   Any other field in the envelope refuses the payment.
2. It then goes through the same checks as a version 2 payment, with the option
   the kit quoted: the signature over the authorization for this deployment's
   chain and USDC contract, the receiver, the amount, the validity window and
   the nonce. Then the same verify and settle calls to Coinbase's facilitator,
   and the same record in the store.
3. Two version 2 checks compare what the client echoed (the option, and the
   resource URL) with what was quoted. A version 1 payment echoes neither, so
   there is nothing of the client's to compare. Neither is signed in either
   version; what binds a payment is the amount and receiver it signed.

One authorization is one payment whichever version wraps it: the store's key is
the payment method, the chain, the payer and the nonce, so the same authorization presented as version 1 and
then as version 2 buys one call.

**What the buyer gets back.** An answer about a settled payment, to a request
that presented a version 1 payment, carries `X-PAYMENT-RESPONSE` beside
`PAYMENT-RESPONSE`. A refusal carries neither. The header's value is
base64 JSON with `success`, `transaction`, `payer` and the network's version 1
name. A request that presented a version 2 payment gets `PAYMENT-RESPONSE`
from the kit only, as before. When the kit sends its own `X-PAYMENT-RESPONSE`,
a header of that name from your API is dropped, so the buyer gets one value and
it is the kit's; in every other case such a header from your API passes
through, as it always has.

**Where you see the setting.** The `started` line carries `"x402_v1":true`,
`check` prints an `x402 version 1` line, and the discovery document's `payment`
object lists `x402_versions: [2, 1]`. With the setting off none of the three is
there.

**What has been tested, and what has not.** The kit's tests pay with the legacy
`x402` package's own client at **1.2.0**, the version this repository pins for
the test, and with the V1 scheme client of `@x402/evm` 2.29.0 handed the body's
challenge, both against a stand-in chain and a stand-in for Coinbase's
facilitator. One live version 1 payment has been made: on 2026-12-20, 0.01 test
USDC on Base Sepolia, built by the legacy `x402` 1.2.0 client from the body's
challenge and sent in `X-PAYMENT` to a proxy on `localhost` (the transaction is
recorded on #5161). Coinbase's facilitator settled it and the answer carried
`X-PAYMENT-RESPONSE`. No other version 1 client
has been tried, and no legacy HTTP wrapper has read the kit's 402: the `x402`
package builds and signs a payment but does not itself read a response. From
its published source (read, not run), `x402-fetch` 1.1.0 reads `x402Version`
and `accepts` from the body, parses each entry, sends the payment in
`X-PAYMENT`, and by default refuses to pay more than 0.10 USDC for one call
unless its caller raises that limit. What Coinbase's facilitator is sent for a version 1 payment is
the version 2 form, with the option the kit quoted and the buyer's signed
authorization unchanged; the one live payment above is the evidence that the
live facilitator settles that form.

## The test buyer

The test buyer is one script in this repository that pays one of your products
once on Base Sepolia, so you can see a first sale on your own. It pays with
x402's own v2 client (`@x402/evm`, the version this repository pins) from a test
wallet whose key you supply.

It is a script you run beside your proxy, from a clone of this repository:
`packages/paywall-proxy/test-buyer/test-buyer.ts`. It is not in the kit's image
and it is not a command of the proxy. The image and the running proxy never
read, create or hold a wallet key; that does not change.

**It pays test USDC on Base Sepolia and nothing else.** The network and the
asset are fixed in the script. No setting or option changes them, and a
challenge that names any other network or asset is refused before anything is
signed.

You need Node 24 and the repository's dependencies: the `git clone` and `npm ci`
lines of [Running from source](#running-from-source). You do not need to build
the proxy from source; the script works against the container too.

1. **Make a test wallet and put its key in a file.** Create a new key in a
   wallet tool you already use, for this purpose only. Never use a key that
   holds or receives real funds, and never your Sales account's. The script
   does not create a key. Write it to a file outside the repository, readable
   by you only:

   ```bash
   mkdir -p ~/haven-kit
   printf 'TEST_BUYER_KEY=0x<your test key>\n' > ~/haven-kit/test-buyer.env
   chmod 600 ~/haven-kit/test-buyer.env
   ```
2. **Fund the wallet from a faucet, by hand.** Open Circle's faucet,
   `https://faucet.circle.com`, pick USDC and Base Sepolia, and paste the test
   wallet's address. Haven funds nothing. The wallet needs no ETH: the payment
   is a signed authorization, and Coinbase's facilitator sends the transaction.
3. **Run it against one product route.** From the repository's root, with your
   proxy running:

   ```bash
   node --env-file="$HOME/haven-kit/test-buyer.env" \
     packages/paywall-proxy/test-buyer/test-buyer.ts \
     http://localhost:8080/<one-of-your-routes>
   ```

   For a `POST` route add `--data` with a body shaped like the product's
   `input_example`; `--method` names any other method. `--max-usdc <amount>`
   sets the most the script pays for the call, in test USDC with at most six
   decimals; without it the limit is 1 test USDC, and a higher price is refused
   before anything is signed. The command is the same
   for a public address; a run against one has not been tried.

What you should see:

```text
Product:      <the product's description> (<its URL>)
Amount:       0.01 test USDC (10000 atomic units), from 0x<test wallet> to 0x<your PAY_TO>
Transaction:  0x<settlement transaction hash>
              https://sepolia.basescan.org/tx/0x<settlement transaction hash>
Answer:       HTTP 200

This was your own test money, paid from a wallet outside Haven, and it counts as a sale:
it appears on your Sales page like a payment from any other buyer.
It did not come from a Haven agent. This run therefore did not check:
  - that your proxy is reachable at a public https address (a Haven agent pays only those);
  - that an agent with an open budget (no recipient pin) can pay you;
  - the funding leg from a Haven account to its agent's address.
See "A buyer for the first paid call" in the README before you announce the endpoint.
```

The proxy logs `payment_settled` and `payment_delivered`, and the sale appears
on your Sales page with the test wallet's address as its payer.

**It is a sale, and it is your own money.** The payment goes through the same
verify and settle path as any buyer's: the proxy has no branch for it and cannot
tell it from a customer's. So it is counted among your sales on the test
network, and nothing on Haven's side marks it (owner decision, 2026-12-05; to be
looked at again before Base mainnet or fees). The rule in
[Who can pay](#who-can-pay) is unchanged: a payment from your own Haven agent or
account is still a move between your accounts and not a sale.

**It is not a Haven agent.** A run tells you the proxy can take a payment and
forward the call. It does not tell you that a Haven agent can pay you. Before
you announce the endpoint, make one payment as
[A buyer for the first paid call](#a-buyer-for-the-first-paid-call) describes.

What the script refuses, each before it signs anything:

- a challenge that names a network other than Base Sepolia, or an asset other
  than Base Sepolia test USDC, in any of its options;
- an RPC endpoint that is not on Base Sepolia;
- a price above 1 test USDC, unless you pass `--max-usdc <amount>` for that run;
- a challenge that asks for a transfer method other than the EIP-3009
  authorization, or for a payment valid for more than an hour;
- a wallet that cannot cover the price. The message names the wallet, what it
  holds and the price, and says to fund it from a faucet;
- a balance it could not read;
- a missing or malformed `TEST_BUYER_KEY`. The script does not print the key,
  and removes it from every line it writes.

Each run signs a new authorization and pays once. The script follows no
redirect: the challenge comes from the address you gave, and the signed payment
goes to that address only.

It prints a sale only when the proxy's answer names a successful settlement on
Base Sepolia with a transaction hash. Otherwise it prints the proxy's status,
error code and message, and exits with a non-zero code. It says "No sale was
made" only when the answer is a `4xx` with an error code in its body and no
payment response, which it takes as the proxy's own refusal. For every other
answer without a settlement (a `5xx`, a `2xx`, a `4xx` without an error code,
or a payment response it could not read or that reports no success) it says
the proxy may not know yet whether the payment settled. For a redirect it says
that it does not follow one. In both cases, check the proxy's log and the
wallet's balance before you run it again.

`Answer` is the status of the proxy's answer to the paid call. When the payment
settled and the call was not delivered, the proxy answers with an error code in
the body (for example `upstream_failed_after_settlement`), and the script
prints that code under the status.

| Setting | Meaning |
|---|---|
| `TEST_BUYER_KEY` | The test wallet's private key, `0x` and 64 hexadecimal characters. Required. Read by the script only. |
| `TEST_BUYER_RPC_URL` | A Base Sepolia RPC endpoint for the balance read. Default `https://sepolia.base.org`. |

## A buyer for the first paid call

For a first sale on your own, use [The test buyer](#the-test-buyer). This
section is the second step: a Haven agent as the buyer, which is what your
customers' agents are.

This section sets up a Haven agent as the buyer. It must belong to a different
Haven user: a payment from your own agent or account is a move between your
accounts, not a sale ([Who can pay](#who-can-pay)). So the first paid call
with a Haven agent needs a second Haven user: a colleague, or a second account of your own on
another email address.

1. **A second Haven user on the dev frontend.** Sign up on the dev frontend,
   `https://haven-ai-frontend-git-dev-daniels-projects-f3327ba2.vercel.app`
   ([`docs/operations/dev-environment.md`](../../docs/operations/dev-environment.md)).
   This release runs on Base Sepolia, so both sides use Haven's dev
   environment.
2. **Connect an agent through that user's dashboard.** The connect flow gives
   the command for the dev environment; run it and let the agent connect. The
   command belongs to the connect flow, so it is not repeated here.
3. **Give the agent a budget with no recipient pin.** A budget pinned to one
   recipient cannot pay an arbitrary merchant, because the pin restricts the
   transfer to that recipient. Leave the recipient unpinned.
4. **Put Base Sepolia USDC on that account.** On that user's dashboard, open
   **Add funds**. Under **Get test USDC**, choose **Open Circle's faucet**, pick
   USDC and Base Sepolia there, and paste the account address the dialog shows.
5. **Hand the agent the product URL.** Give it the route from your products
   file at your `PUBLIC_BASE_URL`, for example
   `https://your-service.up.railway.app/v1/chat/completions`, and let it pay.
   When the route carries a path parameter, replace each `{name}` with a value:
   `GET /v1/items/{id}` is called as
   `https://your-service.up.railway.app/v1/items/123`.

What you should see: the agent gets the upstream answer with a
`PAYMENT-RESPONSE` header, the proxy logs `payment_settled` and
`payment_delivered`, and the USDC arrives in your Sales account.

## Get listed in Haven's catalogue

Haven agents find merchants in Haven's catalogue. You can list your proxy there
yourself, with no approval step. You need three things:

- **The proxy running on a public https address, taking payments.** A preview
  (`PREVIEW=on`) cannot be listed.
- **An address that is yours for as long as you are listed**, with
  `PUBLIC_BASE_URL` set to that `https` origin and the proxy restarted before you
  submit. Your own domain works, and so does a platform address such as
  `your-service.up.railway.app`. The listing check does not catch a wrong
  `PUBLIC_BASE_URL`, but buyers' tools do: the challenge names that address, and
  a buyer's retry of a failed call is refused when it differs from the address
  they called.
- **One product Haven can call from your discovery document alone.** Haven takes
  the first of your first 20 products that is a `GET` or `POST` route with no
  path parameter, and tries no other. A `POST` product also needs an
  `input_example`, a JSON object of at most 16 KiB and 32 levels. An unpaid call
  to that product, with that example as the body, must answer 402: anything else,
  a redirect or a 400 included, fails the check. Try it before you submit.

1. **Submit your address, without a path.** Haven first asks this exact address
   whether it is an MCP server, with one `POST`. Your proxy answers 404 at `/`,
   unless you sell a product there; the path of a `POST` product would count as
   one more unpaid call to it.

   ```bash
   curl -s -X POST https://havenbackend-dev-8b95.up.railway.app/catalog/submit \
     -H 'Content-Type: application/json' \
     -d '{"resource_url":"https://api.example.com/","merchant_name":"Example"}'
   # {"id":"<submission id>","verify_token":"<token>","status":"submitted"}
   ```

2. **Read the proof to publish.**

   ```bash
   curl -s https://havenbackend-dev-8b95.up.railway.app/catalog/submit/<submission id>
   ```

   While the proof is open the answer carries `instructions`, with the proof in two
   forms: a file (`well_known`) and a DNS record (`dns_txt`). If there is no
   `instructions`, the proof is not switched on at that Haven address yet. Copy
   what you need now: Haven stops showing it once the listing is live.
3. **Publish the proof, one way or the other.** You have seven days from the
   submission.
   - **The file, on any address.** The proxy serves it. Set both values from the
     same answer, and restart the proxy:

     ```bash
     HAVEN_LISTING_PROOF_URL=<instructions.well_known.url>
     HAVEN_LISTING_PROOF=<instructions.well_known.content>
     ```

     Check it with `curl` on that URL: it answers the one line.
   - **The DNS record, on a domain whose DNS you control.** Publish
     `instructions.dns_txt.value`, exactly, as a TXT record at
     `instructions.dns_txt.name`.
4. **Wait, and read the status again.** Haven looks every five minutes. The
   status goes from `submitted` to `ownership_verified`, then to
   `verified_payable`, and the listing is then live. `failed` means the proof
   expired or three checks in a row failed; submit again, and publish the new
   proof.
5. **Keep the proof in place for as long as you want to be listed.** Haven looks
   for it again about once a day. When it is missing Haven looks twice more within
   about 40 minutes, and then takes the listing down. A proxy that is down at that
   time cannot serve the file, so it counts as missing too. Submit again to come
   back: you get a new proof, and a new merchant page in the catalogue. Ask Haven
   if you want your old page back.

**Leaving.** There is no command that takes a listing down. **Remove the proof
itself**: unset both settings and restart, or delete the DNS record. Stopping the
proxy is not enough when your proof is a DNS record: Haven then sees an address
that is still yours, and the next one to list it could be shown under your name.
Then wait until `GET /catalog/submit/<submission id>` answers
`failed`, which takes about a day. Give the address up after that, not before:
until the listing is down, it points at that address under your name.

To check your product, Haven asks the submitted address whether it is an MCP
server, reads `https://<your host>/.well-known/x402`, and sends **one unpaid
request** to the product, with your `input_example` as the body for a `POST`.
It pays nothing. The request counts against your limit on unpaid calls, and a product
with a `sell_check` runs that check. Haven repeats this about once a
day, and three failures in a row take the listing down. Each request has five
seconds to answer, so on Railway keep Sleep off while you are listed: a cold start
has been measured at 3.8 to 5.0 s.

**What the listing shows and means.** One product, not your whole list: its name,
description, address and network. The Verified mark means that you control the
domain and that the address answered with a payment request Haven's agents could
pay. It says nothing about the quality of what you sell, and it is not an
approval by Haven. Haven stores no price: a buyer gets it from your proxy when it
asks. The buyer pays your address directly, and no payment passes through Haven.

The kit runs on Base Sepolia only, so the listing is a test-network listing. Of
agents, only those on Base Sepolia find it; people see it in a Haven Marketplace
that lists test networks.

Haven ran this on 2026-12-23 on its dev address, with this kit on Base Sepolia
behind a Cloudflare quick tunnel: listed four minutes after the submission, and
found and quoted by an agent. Haven then removed the proof. The next day the
tunnel was lost too, before Haven's daily look, and the listing left the catalogue
by itself. A hosted deployment has not been tried, and neither has removing the
proof while the proxy stays up.

## Reference

### All settings

Required settings are in [Settings](#settings).

Optional:

| Variable | Meaning |
|---|---|
| `ENDPOINT_NAME` | The endpoint's human name, shown in the discovery document. Default `OPERATOR_NAME`. |
| `ENDPOINT_DESCRIPTION` | The endpoint's description, shown in the discovery document. Default: a sentence built from the products file and the network, for example "Pay-per-call API by Acme: 2 products, paid in USDC on Base Sepolia testnet." |
| `RPC_URL` | An RPC URL for the network. Default on Base Sepolia: the public `https://sepolia.base.org`. Required on Base mainnet, where real money would rest on a rate-limited public node; Base mainnet is refused at startup in this release, and the rule stays for go-live. |
| `OPERATOR_CONTACT` | A URL or address a reader can use to reach you. |
| `ICON_URL` | A public image URL (JPG, PNG, WebP or GIF), for a directory listing. |
| `UPSTREAM_AUTH_HEADER` | The header the upstream key is sent in. Default `Authorization`. |
| `UPSTREAM_AUTH_SCHEME` | The scheme before the key. Default `Bearer`; set it empty to send the key bare, for an `x-api-key` style header. |
| `UPSTREAM_AUTH` | Set to `none` for an upstream that needs no key. Then `UPSTREAM_API_KEY`, `UPSTREAM_AUTH_HEADER` and `UPSTREAM_AUTH_SCHEME` must be unset, and the proxy sends no upstream auth header. Unset: `UPSTREAM_API_KEY` is required. |
| `UPSTREAM_CHECK_PATH` | A cheap authenticated `GET` path on `UPSTREAM_BASE_URL` that `check` calls to prove the upstream key, for example `/v3/compat/models`. It is joined onto `UPSTREAM_BASE_URL` the way a paid call's path is, so it starts with `/` and carries no query string. Unset: the `upstream` line prints `skipped` and `check` reaches no upstream. #5154: the running proxy also probes it every 30 seconds while the upstream is refusing the merchant's key, and reopens only when the probe answers a 2xx ([When your API refuses your key](#when-your-api-refuses-your-key)). |
| `UPSTREAMS` | Names of further upstreams, comma-separated ([Named upstreams](#named-upstreams)). Each name `<NAME>` is read from `UPSTREAM_<NAME>_BASE_URL` (required), `UPSTREAM_<NAME>_API_KEY`, `UPSTREAM_<NAME>_AUTH_HEADER`, `UPSTREAM_<NAME>_AUTH_SCHEME`, `UPSTREAM_<NAME>_AUTH` and `UPSTREAM_<NAME>_CHECK_PATH`, with the meaning, defaults and refusals of the unprefixed settings. Unset: one upstream, as before. With it set, the unprefixed `UPSTREAM_*` settings are optional and define the upstream called `default`. |
| `BASE_PATH` | The path prefix your products' routes are matched under. Empty by default. The discovery document lists each route with it in front. |
| `PUBLIC_BASE_URL` | The public origin the challenge names. Set it whenever the proxy is reached through an `https` front: without it the challenge names `http://<Host>`, and a Haven agent does not pay a plain `http` origin. |
| `CLIENT_IP_HEADER` | The header your own front proxy sets to the client's address, for the per-IP limits. |
| `PORT`, `HOST` | Listen address. Defaults `8080` and `0.0.0.0`. |
| `UPSTREAM_TIMEOUT_MS` | The whole upstream call's deadline, at most `180000`. |
| `RESERVATION_DEADLINE_MS` | How long the request that reserved a payment is trusted to finish settling, at least `110000`. |
| `HAVEN_LISTING_PROOF_URL`, `HAVEN_LISTING_PROOF` | Haven's domain-proof file, for a listing in Haven's catalogue: `instructions.well_known.url` and `instructions.well_known.content` from one answer of `GET /catalog/submit/<id>`. Set both, or neither. The proxy then serves that line at that URL's path, with no payment. A malformed value refuses startup, and so does a URL whose host is not `PUBLIC_BASE_URL`'s ([Get listed in Haven's catalogue](#get-listed-in-havens-catalogue)). |
| `DIRECTORY_LISTING` | Coinbase's directory listing. Off by default, and `on` is refused in this release. |
| `X402_V1` | `on` accepts x402 version 1 clients beside version 2. Off by default; off, nothing changes. On, the JSON body of every 402 that carries a challenge has the version 1 challenge instead of the version 2 one (the `PAYMENT-REQUIRED` header keeps the version 2 challenge), and a version 1 payment is checked and settled like a version 2 one ([x402 version 1](#x402-version-1)). Any other non-empty value refuses startup; an empty value is the same as unset. |
| `PREVIEW` | `on` starts preview mode: the discovery document and the 402 challenge for every product, with no Coinbase settings, and every payment refused before any verify or settle call. Off by default. Local only: a non-loopback `PUBLIC_BASE_URL` refuses startup, and a request whose `Host` is not a loopback name is answered `403 preview_local_only`. Refused together with `CDP_API_KEY_ID` or `CDP_API_KEY_SECRET`. It is not a way to run without a facilitator — it takes no payment at all ([Preview](#preview-a-402-on-localhost-with-no-account-anywhere)). |

Receipt (optional). With no `VAT_RULE` the proxy sends no receipt and needs no
seller detail:

| Variable | Meaning |
|---|---|
| `VAT_RULE` | Your tax rule. The pilot has one value, `SE_25_WITH_EU_REVERSE_CHARGE`: 25% Swedish VAT taken out of the price, and reverse charge when the buyer's accepted declaration names another EU country. Unset: no receipt. |
| `SELLER_NAME` | Your legal name, on the receipt's seller block. Required with `VAT_RULE`. |
| `SELLER_ORG_NR` | Your organisation number. Required with `VAT_RULE`. |
| `SELLER_VAT_NR` | Your VAT registration number. Required with `VAT_RULE`. |
| `SELLER_ADDRESS` | Your address, on the seller block. Optional. |
| `SELLER_IBAN`, `SELLER_BIC` | Your bank details, on the seller block. Optional. |
| `SELLER_SUPPORT_CONTACT` | Your own support contact. Optional, and never Haven's. The proxy sends the receipt as JSON only, and that shape carries no support line, so this value has no effect on the receipt the proxy emits. |

On Base mainnet the proxy refuses to start with `VAT_RULE` set and any of
`SELLER_NAME`, `SELLER_ORG_NR` or `SELLER_VAT_NR` missing. On a test network it
starts with a warning and sends no receipt. Base mainnet itself is refused at
startup in this release, and the rule stays for go-live.

Sales reporting: required for Haven's pilot; optional for a merchant that only
wants to accept payments. With no `HAVEN_MERCHANT_KEY` the proxy reports
nothing and starts exactly as without it. With the key set, reporting is on and
the key and Haven's origin are required: a key that is not a Sales key, or a
missing or unusable Haven origin, refuses startup and names the variable.

| Variable | Meaning |
|---|---|
| `HAVEN_MERCHANT_KEY` | Your Haven Sales key (`sk_merchant_…`), created on **Sales → Setup → Sales keys**. It is receive-only: it authenticates the sales routes and nothing else. The proxy never logs it and never returns it. |
| `HAVEN_SALES_URL` | Haven's API origin: `https://havenbackend-dev-8b95.up.railway.app` on Base Sepolia. The proxy appends `/merchant/sales` itself, so give the origin and no path. |
| `SALES_OUTBOX` | The file the proxy keeps every sale record in until Haven accepts it or refuses it for good. One proxy process per file, on persistent disk. Default `sales-outbox.jsonl` in the same directory as `PAYMENTS_DB`. |

### The discovery document

`GET /.well-known/x402` returns the document. It is built from the products file,
the deployment's settings, and the kit's own constants (`terms` and `payment`,
which describe what the handler does for every product and are not products-file
content). Answering it verifies nothing, settles nothing and makes no
facilitator call. Changing the products file changes the document when the proxy
restarts. Each product's `route` is the products-file path with `BASE_PATH` in
front, so it is the path a buyer calls.

| Field | Meaning |
|---|---|
| `version` | The kit document version. `1` is the only version. |
| `operator.name` | Who operates the endpoint: your `OPERATOR_NAME`. |
| `operator.contact` | Your `OPERATOR_CONTACT`, when set. |
| `name`, `description` | Your `ENDPOINT_NAME` and `ENDPOINT_DESCRIPTION`. Defaults: the name is your `OPERATOR_NAME`; the description is a sentence built from the products file and the network, for example "Pay-per-call API by Acme: 2 products, paid in USDC on Base Sepolia testnet." |
| `network` | The CAIP-2 id, the same value the challenge advertises. |
| `network_name` | The chain's display name: `Base mainnet` or `Base Sepolia testnet`. |
| `testnet` | Whether that chain is a test network. |
| `asset` | The USDC contract address on that network. |
| `asset_symbol` | `USDC`. |
| `asset_decimals` | `6`. |
| `pay_to` | Your receiving address. Every product is paid to it. |
| `settlement` | `{"scheme":"exact","facilitator":"coinbase-cdp","methods":["eip3009"]}`. |
| `terms` | The rules of the sale, true for every product: `one_payment_one_call`, `replay`, `payment_response`, `upstream_answered`, `on_failure_after_settlement`. Each entry is a code the handler answers with plus one sentence. |
| `payment` | How to pay: `headers` (`PAYMENT-SIGNATURE`, preferred, and `X-PAYMENT`), `preferred_header`, `x402_version: 2`, and `spec`, the x402 v2 specification. With `X402_V1=on` it also carries `x402_versions: [2, 1]`, every version a payment may be made in; without the setting the field is absent. |
| `products[]` | Every product in the products file, with one change: `route` carries `BASE_PATH` in front of the path, so it is the absolute path a buyer calls. A path parameter is listed as the file writes it, `{name}`, and the buyer replaces it with a value. The other fields are as the file spells them: `id`, `name`, `model`, `price`, `price_usdc`, `output_token_cap`, `description`, and the optional `input_example`, `input_schema`, `output_example` and `output_schema`. |
| `products[].price_usdc` | The same price as a decimal USDC string with no trailing zeros: `"0.01"` for `"10000"`, `"0.018"` for `"18000"`, `"0.0001"` for `"100"`. `price` stays the atomic string. |
| `products[].output_schema` | The shape of the answer, when the products file carries one beside `output_example`. Served only, never enforced. |
| `products[].path_parameters` | What each path parameter's value may be, by parameter name, so an agent can check a value before it calls: `{ "allowed": ["…"] }` or `{ "pattern": "…" }` per parameter. Omitted when the route declares nothing, so a document for a route without a declaration is unchanged. |
| `products[].sell_check` | Never listed: the check route is your private wiring, like `upstream`. A buyer learns a product has a check only by calling it and being refused. |
| `free_routes[]` | The routes the proxy forwards without a payment ([Free routes](#free-routes)), listed apart from the products. Each entry is `{ "route": "METHOD /path" }`, with `BASE_PATH` in front, so it is the absolute path a buyer calls. The field is omitted when the products file lists no free route, so a document for a deployment with no free route is unchanged. The upstream is never listed: it is your private wiring. |
| `free_routes[].path_parameters` | The same declaration as `products[].path_parameters`, for a free route's parameter. Omitted when the route declares nothing. |
| `updated` | The products file's last change, an RFC 3339 timestamp. |
| `icon_url` | Your `ICON_URL`, when set. |

`terms` says nothing about retries or the payer-signed `SIGN-IN-WITH-X` proof.
For the pilot the recourse is your refund by hand, and `terms` does not state
it; the `owed` command lists the payments it applies to
([Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)). `on_failure_after_settlement`
names your `OPERATOR_CONTACT` when you set one, and says you published none when
you did not.

Every field above is optional for readers: a reader that knows version 1 reads
the fields it knows and ignores the rest, and `price` is unchanged.

It is not the demo merchant's document. The demo merchant serves
`/.well-known/haven-demo-merchant` and `/`, and names an `mcp_url`; Haven's SDK
probes those paths and acts on `mcp_url` for MCP merchants. The kit's document
is at `/.well-known/x402` only, carries no `mcp_url`, and is a catalogue for
agents, directories and Haven.

### What the proxy answers

Before settlement it refuses with the narrowest 4xx or 503 and makes no verify
or settle call. Once a payment has settled it answers 2xx with a machine
readable body, so Haven never reads a payment that reached you as rejected.

| Condition | Status | Body `error` |
|---|---|---|
| No payment header, route is a product | 402 | `payment_required`, with `message`; the challenge is in `PAYMENT-REQUIRED` |
| Payment does not match the challenge | 402 | `payment_mismatch`, with `field` and `expected` when exactly one quoted option shares the payment's method, scheme and network |
| The payment header cannot be read, or decodes without the payload fields | 402 | `payment_invalid`; when it decodes, `field` names the missing field (`payload`, `payload.authorization`, `payload.signature`, `payload.authorization.<field>`) and `next` says what to send |
| The authorization is used on-chain, and no transfer for it was found in the time this proxy could have settled it (a cancellation, a nonce spent elsewhere, or a transfer before `validBefore - 1,200 s`) | 402 | `payment_mismatch`, with a `message` that says no transfer was found in that time — never that the authorization was not used to pay this merchant |
| The facilitator rejects the payment at verify | 402 | `payment_invalid` |
| Settle failed and the authorization is unused | 402 | `settle_failed` |
| Route is neither a product nor a listed free route, including `GET /` | 404 | `unknown_route`, with `discovery_url` |
| A path parameter is refused: it contains `%2F` or `%5C`, does not decode, is the route's own `{name}` sent unfilled, or is not one of the values the route declares | 400 | `invalid_path_parameter`, with `field: "path"` and `next`; `allowed` or `pattern` when the route declares one |
| The path is served, but not with this method | 405 | `method_not_allowed`, with `expected` and an `Allow` header |
| A free route is at its rate across all callers | 429 | `free_route_rate_limited`, with `retry_after_seconds` and `Retry-After` |
| Too many free forwards from one address | 429 | `rate_limited` |
| The free forwards in flight are at the cap | 503 | `free_at_capacity`, with `retry_after_seconds` and `Retry-After` |
| The product's upstream refused the merchant's key (401, 403, 407) or asked for payment (402), and the proxy has stopped selling that upstream's products | 503 | `merchant_not_ready`, with `reason_code` (`upstream_auth_refused` or `upstream_payment_required`) and `retry_after_s`; no challenge, and no verify or settle call |
| The proxy is stopping, and the request came on a connection that was still answering | 503 | `stopping`, with `message` and `Retry-After`; the connection is closed |
| A free call's upstream refused the merchant's key (401, 402, 403) | 502 | `free_upstream_auth_refused` |
| A free call's upstream failed, timed out or answered 407 | 502 | `free_upstream_failed` |
| The product has an `input_schema` and the body fails it (not JSON, not sent as JSON, or a schema rule) | 400 | `invalid_request_body`, with `errors` |
| The product declares a `sell_check` and it did not answer `sell` | 400 | `sell_check_refused`, with `code` (`not_found`, `not_allowed` or `unavailable`); no challenge, and no verify or settle call |
| The product's check allowance or its in-flight cap is used up | 429 | `rate_limited`, with `retry_after_seconds` and `Retry-After` |
| Body is not JSON (no `input_schema`) | 400 | `bad_request` |
| The route sells by `model` and the body has none | 400 | `model_required`, with `field: "/model"` and `expected` |
| The route sells by `model` and the body's `model` is not sold there | 400 | `model_not_sold`, with `field: "/model"` and `expected` |
| Product has a cap and the body has no `messages` field | 400 | `messages_required`, with `field: "/messages"` |
| Product has a cap and the body cannot carry it | 400 | `cap_not_settable` |
| Body over 1 MiB | 413 | `body_too_large` |
| Too many unpaid or unverified requests from one address | 429 | `rate_limited` |
| The facilitator gave no answer, or no capacity | 503 | `facilitator_unavailable`, `at_capacity` |
| Upstream call failed after settlement | 200 | `upstream_failed_after_settlement` |
| A settled payment whose re-forward the product's `sell_check` refused | 200 | `sell_check_refused`, with `code`, the challenge and `retry`; nothing forwarded, no forward used |
| A settled payment whose re-forward the check's allowance or in-flight cap stopped | 200 | `sell_check_rate_limited`, with `retry_after_seconds`, the challenge and `retry`; nothing forwarded, no forward used |
| A settled payment presented, with a valid proof, on another path than the one it was first presented on | 200 | `payment_bound_to_other_path`, with the challenge and `retry`; nothing forwarded, no forward used |
| Same payment while its call is in flight | 200 | `payment_in_flight` |
| Same payment after its call was delivered | 200 | `payment_already_delivered` |
| A retry that needs a `SIGN-IN-WITH-X` proof | 200 | `payment_retry_needs_proof` |
| Settle outcome not known yet | 503 | `settlement_unknown` |
| Preview mode, and the request presents a payment | 402 | `preview_no_payment`, with `message`; no challenge, and no verify or settle call ([Preview](#preview-a-402-on-localhost-with-no-account-anywhere)) |
| Preview mode, and the request's `Host` is not a loopback name | 403 | `preview_local_only`, with `message`; no payment request |

Every refusal carries `error` (a code) and `message` (words), and may add
`field` (the field the request got wrong: a JSON pointer into the body such as
`/messages`, or a dotted path into the payment payload such as
`accepted.amount`), `expected` (what would be accepted) and `next` (what to do
next). An unknown path also carries `discovery_url`, the absolute URL of the
discovery document, so an agent given only your base URL can find the products.
`OPTIONS` on a sold path answers 204 with the same `Allow` header and makes no
facilitator call.

The full table, with the buyer's recourse for each, is in the design,
[§ 8](../../docs/architecture/12-merchant-kit.md#8-refusals-before-settlement-and-every-answer-after-it).

### The receipt

With a VAT rule configured, a paid call returns your own receipt as the
`x-receipt-json` response header: the receipt's JSON, base64-encoded so the
header stays ASCII-safe. It is sent with the response headers of a delivered
call — a 2xx passed through, or a 3xx/4xx the proxy wraps into a 200 — and it
is the JSON only. A proxy has no carrier for the rendered text, because the
response body is your upstream API's goods; a reader that wants the text
renders it from the header.

The receipt carries:

- your seller block, from the settings above: name, address, organisation
  number, VAT number, optional bank details, and the receiving address;
- the buyer block: the payer address the proxy verified the payment from, and
  the buyer's declaration when the request carried an `X-Tax-Declaration` that
  verifies against that payer, on this network, and is unexpired. A
  declaration that fails any check is treated as absent and never refuses the
  purchase;
- the VAT treatment your rule gives that declaration, and the VAT figures it
  implies;
- one line built from the products file entry: `<name> — <description>` (the
  `id` when there is no name), the price that settled (the products file's
  price when the payment was made, kept even if you change the price later),
  and no billing period for a per-call product;
- a receipt number derived from the settlement transaction hash, so the same
  transaction gives the same number after a restart and on a retry, and an OCR
  reference derived from it;
- the settlement transaction hash and the status.

**The merchant decides its own tax treatment.** The kit applies the rule you
configure and makes no tax decision of its own: it neither computes a
treatment you did not choose nor files tax. The price never changes with the
treatment — VAT is taken out of the price, never added to it.

**With no VAT rule configured, no receipt is sent.** Haven's reader accepts a
receipt only when it states VAT figures, and a receipt stating a VAT of zero
would be read as a stated zero — a tax claim the kit has no basis to make. A
seller the Swedish rule does not fit configures no rule, and the proxy logs
`receipt: "off (no VAT_RULE)"` at startup.

The receipt names no Haven address or contact: the seller block and the
support contact are yours. The proxy removes `x-receipt-json` and
`x-receipt-url` from your upstream's response, so an upstream cannot pass off
its own receipt as the kit's. A receipt that cannot be built never fails a
settled call: the header is left out and the failure is logged.

The shape is the one Haven's accounting reads, documented field by field in
[`docs/operations/merchant-receipt-shape.md`](../../docs/operations/merchant-receipt-shape.md).

### Sales reporting

With `HAVEN_MERCHANT_KEY` set, the proxy sends Haven one sale record for each
settled call, so the sale appears on your Sales account's Sales page. The record
is the one in the design,
[§ 5](../../docs/architecture/12-merchant-kit.md#5-the-sale-record): the settlement's transaction hash, the
chain, the product's `id` and name from the products file, the amount, the payer
address, the `merchantReference` the proxy reserved for the payment, and — when
the deployment issues a receipt — the receipt number and the VAT treatment the
buyer's receipt carries. With no VAT rule the record states neither.

**The buyer never waits on Haven.** The record is sent after settlement and
before the call is forwarded, and the proxy does not wait for the answer: the
buyer's response is the same, and as fast, whether Haven accepts the record,
refuses it, is slow, or is unreachable.

**Haven's answer is a record, not a go-ahead.** Whatever Haven answers to a
sale record, it only says whether the sale was stored for your Sales page. It
is never a reason to deliver a call or to withhold one. The proxy delivers on
its own settlement result from Coinbase, and anything you build around it
should do the same.

**Delivery, and the resend limit.** The record is written to the outbox
(`SALES_OUTBOX`) *before* the first attempt, so a proxy that stops mid-delivery
— between resends, or inside one — loses nothing: the next proxy started on the
same store and outbox sends it. The proxy then resends a record Haven answers
with a 5xx, a timeout, a network failure, or the route's one retry answer (425
`transaction_not_visible`, which is normal straight after settlement: Haven
accepts a record once the transaction has three confirmations) after 1 s, 4 s
and 16 s, or after the wait Haven's answer asks for when that is longer (at
most 60 s). A record still undelivered after those three resends stays in the
outbox, which replays it at growing intervals — every 60 s at first, then 2, 4,
8, 16 and 32 minutes, and every hour after that — until it is 24 hours old.
**The outbox drops a record only after an attempt made by the running proxy
finds it over 24 hours old; it logs `sales_outbox_gave_up` and drops it then.**
So a record is attempted at most 4 + 30 times in total, and never more than 40
outbox replays in its 24 hours. A record Haven accepts, or refuses for good, is
removed from the outbox by key, so no restart sends it again.

A 401 or a 403 is not a refusal of the record: Haven's auth door answers 401
when the key is missing, wrong or revoked (or the account is no longer a
merchant account), and 403 when Sales is turned off for the account. Neither
says anything about the record, so the outbox keeps it under the same 24-hour
rule as a 5xx, and sends it once the key is accepted. While such an answer
persists the outbox tries one record a pass — every remaining record would get
the same answer — so a record is dropped at its first refused attempt after 24
hours, which can be later than 24 hours. `sales_report_refused` with a 401 or
403 is written on every attempt and does not mean the record was dropped. A 429
(Haven's 120-a-minute limit per key) is kept the same way and also ends the
pass. Every other 4xx is a refusal: the record's shape is wrong, resending it
changes nothing, and the proxy logs `sales_report_refused` once with the
answer's status and error code and removes the record. A 404, or a 400 without
Haven's error code, from a wrong `HAVEN_SALES_URL` is one of those — run
`haven-paywall-proxy check` before a start and it catches the URL first.

After a refused key, fix the key and restart the proxy: the outbox sends every
queued record on the first pass after the start, whatever its age, and drains
over the next passes. Do not run `report-sale` for those sales. A sale's record
is still queued while its transaction hash is in the `SALES_OUTBOX` file, and a
sale logged as `sales_outbox_full` was never queued. Do not run `report-sale`
for a sale whose record may still be in the outbox: wait for its
`sales_outbox_gave_up` line. A rebuilt record sent while the original is still
queued wins on Haven (409 `sale_record_conflict`, "the first stands"), and the
original — which carries the buyer's VAT treatment — is then refused.

The outbox holds at most 10,000 records. When it is full the proxy keeps what it
has and logs `sales_outbox_full` for each record it cannot add; it is the newest
sale's record that is not kept. Clear the cause (Haven unreachable, or a key
that is being refused) and the outbox drains. The file is JSON Lines, rewritten
whole on every change, and it is the record: a restart picks it up where it left
off. Haven's ingest is idempotent on an identical record, so a resend is
harmless.

**Rolling back.** An older image reads this file, but it gives up on any entry
whose `attempts` is 4 or more at that entry's first undelivered replay, and it
drops a queued record on its first 401 or 403. Rolling the image back while
Haven is unreachable therefore drops the records that had already been replayed
four times.

**Reporting a past sale again.** A sale whose record was cleared on Haven, or
that was never recorded, can be sent again from the payment the proxy kept:

```bash
# Stop the proxy first: the command opens PAYMENTS_DB, and one process per store.
node packages/paywall-proxy/dist/index.js report-sale 0x<transaction-hash>
# {"outcome":"accepted","status":201,"code":null,"attempts":1,"tx_hash":"0x…","merchant_reference":"sale_…"}
```

The command rebuilds the record from the store's payment — the same product,
payer, amount and `merchantReference` — and posts it with the same retry policy.
It exits 0 only when Haven accepted the record. Two options:

- `--new-reference` sends the record with a fresh `sale_<ULID>` instead of the
  reference the store reserved, for a sale Haven still holds under the old one.
- `--vat-treatment SE_25|REVERSE_CHARGE` states the VAT treatment the buyer's
  receipt carried. The buyer's tax declaration is not stored, so a re-reported
  sale otherwise states the rule's default treatment.

Run it with the proxy's environment (the same variables), and with the proxy
stopped: `PAYMENTS_DB` is locked by the running proxy, and the command refuses
to open it.

**What the key can and cannot do.** The Sales key is receive-only: it
authenticates the sales routes and nothing else, cannot move funds, sign, or
change signers, budgets or agents. Haven stores a sale only against a USDC
transfer it reads from the chain into the key's own account, taking the amount,
payer, token and time from the chain and never from the record, so a wrong or
malicious record cannot create revenue or reach another account. The limits, and
how revocation works, are in
[`docs/security/merchant-key-limits.md`](../../docs/security/merchant-key-limits.md).

**What you should see.** After a paid call, one `sales_report_accepted` line
with the transaction hash and the merchant reference, and the sale on your
Sales account's Sales page. A `sales_report_retry` line may come first: each
resend described above logs one, with the status (`null` when there was no
answer), the attempt number and `delay_ms`, the wait before the next attempt
(after a 425, 10000 on the first two resends and 16000 on the third: Haven asks
for ten seconds, and the proxy waits the longer of that and its own delay). One with status 425 straight after a sale is
expected, because Haven accepts the record once the transaction has three
confirmations, and it is normally followed by `sales_report_accepted`. When the
three resends run out the proxy logs `sales_report_gave_up` and the record
stays in the outbox, whose lines follow. Each outbox replay that again gets a
425, a 5xx, a timeout or a network failure logs `sales_report_gave_up` too,
with `attempts` 1; neither means the record was dropped
(`sales_outbox_gave_up` does). A refused record logs `sales_report_refused`
with the status and error code; a record whose first delivery round ended
without Haven accepting or refusing it logs `sales_outbox_queued` and then, on a later replay,
`sales_outbox_accepted`. A record Haven accepts or refuses for good logs
`sales_outbox_removed` with the reason. No line, and no response, ever carries
the key.

### Payments that settled and were not delivered

`owed` lists the payments in the store that settled and were never delivered:
the ones you may owe a buyer something for. It reads the store and nothing
else. It writes nothing, makes no network call, reads no chain and moves no
money.

```bash
# Stop the proxy first, or set PAYMENTS_DB to a copy of the store (below).
PAYMENTS_DB=./data/payments.sqlite PRODUCTS_FILE=./products.json \
  node packages/paywall-proxy/dist/index.js owed
```

```text
Settled, not delivered: 2 payments

1. 0.01 USDC on eip155:84532, settled 2026-12-20T09:00:02.000Z
   state:                failed (buyer can still retry)
   forwards:             1 of 3 used, 2 left
   address that paid:    0x52908400098527886e0f7030069857d2e4169ee7
   product:              lookup (Company lookup)
   path:                 /v1/lookup
   transaction:          0x7f3a499dcfbf133e810918c374162df02615e663544d3ec13ab012ee91ef0360
   key:                  eip3009:84532:0x52908400098527886e0f7030069857d2e4169ee7:0x2858e2371835a24466e745932bd3a37a7fb344833203aa38b5da7227c269b815
   merchant reference:   sale_01MAD26P5FD7E39EQBJ5Z36QKD
   reserved:             2026-12-20T09:00:00.000Z
   valid until:          2026-12-20T09:05:00.000Z
   last forward started: 2026-12-20T09:00:02.000Z
   last failure:         upstream_error at 2026-12-20T09:00:03.000Z
   sale reported:        no

2. 0.25 USDC on eip155:84532, settled 2026-12-20T09:01:02.000Z
   state:                forwarding (forward did not finish: your API may have received and completed this call; check it before refunding)
   forwards:             2 of 3 used, 1 left
   address that paid:    0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a
   product:              report
   path:                 /v1/report
   transaction:          0xc56f0b73e35686aca4d5bbc4868b1c91680b8dcc045a3106fa561aa0a93a17fa
   key:                  eip3009:84532:0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a:0x028a87877d1a51c8b9c615de41801216bbcbe300f4bc980cebbf66f8bb3dc2d7
   merchant reference:   sale_01MAD26P5G51QD2XB761TCNYNK
   reserved:             2026-12-20T09:01:00.000Z
   valid until:          2026-12-20T09:06:00.000Z
   last forward started: 2026-12-20T09:01:10.000Z
   earlier failure:      upstream_error at 2026-12-20T09:01:03.000Z
   sale reported:        no

Outcome unknown: 1 payment (the store does not know whether it settled)

1. 0.01 USDC on eip155:84532, reserved 2026-12-20T09:06:00.000Z
   state:                settlement_unknown
   expires:              2026-12-20T09:11:00.000Z
   address that paid:    0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a
   product:              lookup (Company lookup)
   path:                 /v1/lookup
   key:                  eip3009:84532:0x7a3f9c2e1b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a:0x7eec0c53de7ac937e155d664099c21678214e281769e386e90c94e8974da8eeb
   merchant reference:   sale_01MAD26P5JKDFHQSTSJF06HAA7

Settled, not delivered: 2 payments, 0.26 USDC on eip155:84532. The outcome-unknown payments are not in this total.
```

With the image, the store is where the image's `PAYMENTS_DB` already points, so
the volume is all the command needs:

```bash
docker stop haven-paywall-proxy
docker run --rm -v haven-kit-data:/data:ro \
  ghcr.io/d-hinders/haven-paywall-proxy:dev-<short-sha> owed
```

The command opens the store read-only, so the volume can be mounted read-only
(`:ro`), as above. Without the products file mounted at `/config/products.json`
the command prints one line on standard error saying the file could not be
loaded and lists the products by id.

**The two lists.**

- **Settled, not delivered**: payments in the states `settled`, `forwarding`,
  `failed` and `exhausted`. Each settled and has a transaction hash, and none
  has a recorded delivery. Oldest settlement first.
- **Outcome unknown**: payments in the states `settling` and
  `settlement_unknown`. The store does not know whether these settled, and the
  command does not read the chain to find out. `expires` is the time after
  which the buyer's authorization can no longer be used. Oldest reservation
  first.

A delivered payment is never listed. When there is nothing to list the command
prints one line, `No payment is owed: …`, and exits 0.

**What each settled row says.** After the state comes one of three labels:

| Label | Meaning |
|---|---|
| `buyer can still retry` | Fewer than three forwards were used, so the proxy has not stopped forwarding this payment: its buyer can present it again with a `SIGN-IN-WITH-X` proof, without a second charge ([Who can pay](#who-can-pay)). |
| `no retry left` | All three forwards were used. The proxy forwards this payment no more. A `failed` row whose third forward failed says this too, although the store marks it `exhausted` only when a fourth is asked for. |
| `forward did not finish: your API may have received and completed this call; check it before refunding` | The state is `forwarding`: the store shows a forward that started and has neither a delivery nor a failure recorded for it, as after a proxy that was killed in the middle of a call. Look the call up in your own system first. |

`forwards` gives the count the labels are computed from. `last failure` is the
reason and time of the last failed forward. On a `forwarding` row it is
labelled `earlier failure`, because it belongs to an attempt before the one
that did not finish (`failure_reason` and `failed_at` in the JSON output are
the same two values, under the same caveat).

**The last line is not an amount to refund.** It is the count and the USDC
total, per chain, of the payments that settled without a recorded delivery. A
buyer who can still retry may yet be served, and a `forwarding` call may have
been completed by your API. The payments whose outcome is unknown are not in
the total.

**The list never clears.** The command cannot know that you refunded a payment:
the store has no such state and the command writes nothing. A refunded payment
stays listed for as long as its record is undelivered, so keep your own record
of what you refunded, by `key` or by `tx_hash`.

**The address that paid** is the payer the payment's authorization named. The
command says nothing about where a refund should go; that is decided in the
refund work of [#5254](https://github.com/d-hinders/Haven-AI/issues/5254).

**The proxy must be stopped, or a copy read.** A running proxy holds the
store's lock, which shuts readers out too. Run against it, the command exits 1
and says `PAYMENTS_DB is in use by a running proxy`. Either stop the proxy, run
the command and start the proxy again, or set `PAYMENTS_DB` to a copy of the
store. A copy is one of:

- the directory copied with the proxy stopped, as in
  [Back up and restore `/data`](#back-up-and-restore-data);
- a disk or volume snapshot that includes the `payments.sqlite-journal` file
  when there is one beside the store.

Never the `payments.sqlite` file copied alone from a running proxy: it can hold
half of a write, and without the `-journal` file beside it nothing can tell.

**A store with an unfinished write.** A proxy killed in the middle of a write
leaves a change that has to be rolled back before the store can be read, and
rolling it back is a write. The command does not do it: it exits 1, lists
nothing, leaves the store and its `-journal` file as they are, and says the
store has an unfinished write. Start the proxy and stop it once (its start
rolls the half-written change back), then run the command again. If you were
reading a copy, copy again with the proxy stopped.

**Control characters are shown as escapes.** Text mode writes every character
the kit refuses in a products file (`FORBIDDEN_TEXT` in `src/products.ts`: the
C0 and C1 controls, DEL, the line and paragraph separators, the bidi controls
and the zero-width format characters) as `\xNN` or `\uNNNN`, in every field it
prints from the store and from the products file. A store edited by hand, or
written by something other than the proxy, therefore cannot put a control
character on the terminal or start a line of its own. `--json` is not escaped:
it is the machine-readable form, and its bytes are the stored bytes.

**A stored `valid_before` that is not a valid time** is listed in words rather
than failing the command: the row's `valid until` (or `expires` in the unknown
section) reads `not a valid time (stored: <value>)`, with the stored value
escaped as above, and the command still exits 0. `--json` prints the stored
value as it is (`null` for a value that is not a number).

**`--json`** prints one JSON object per listed payment, one per line, and
nothing else: no headings and no total. The first line of the list above:

```json
{"section":"settled_not_delivered","state":"failed","key":"eip3009:84532:0x52908400098527886e0f7030069857d2e4169ee7:0x2858e2371835a24466e745932bd3a37a7fb344833203aa38b5da7227c269b815","payer":"0x52908400098527886e0f7030069857d2e4169ee7","amount":"10000","amount_usdc":"0.01","chain":"eip155:84532","product_id":"lookup","first_path":"/v1/lookup","tx_hash":"0x7f3a499dcfbf133e810918c374162df02615e663544d3ec13ab012ee91ef0360","reserved_at":"2026-12-20T09:00:00.000Z","settled_at":"2026-12-20T09:00:02.000Z","valid_before":1797757500,"forwarding_started_at":"2026-12-20T09:00:02.000Z","failed_at":"2026-12-20T09:00:03.000Z","forwards_used":1,"forwards_left":2,"failure_reason":"upstream_error","merchant_reference":"sale_01MAD26P5FD7E39EQBJ5Z36QKD","sale_reported":false}
```

| Field | Value |
|---|---|
| `section` | `settled_not_delivered` or `outcome_unknown`. |
| `state` | The stored state. |
| `key` | The payment's key in the store. |
| `payer` | The address that paid. |
| `amount`, `amount_usdc` | The stored amount in USDC base units, as a string, and the same amount in USDC. |
| `chain`, `product_id` | As stored. |
| `first_path` | The path the payment was first presented on; `null` for a payment recorded before the proxy kept it. |
| `tx_hash` | The settlement's transaction hash; `null` in the unknown section. |
| `reserved_at`, `settled_at`, `forwarding_started_at`, `failed_at` | Times as stored (ISO 8601, UTC); `null` when the store has none. |
| `valid_before` | The authorization's expiry as stored, in unix seconds. The text output prints it as a time (`valid until`, or `expires` in the unknown section), or as `not a valid time (stored: …)` when the stored value is not a valid time. |
| `forwards_used`, `forwards_left` | Integers; they add up to three for a payment forwarded at most three times. |
| `failure_reason` | The reason of the last failed forward, or `null`. |
| `merchant_reference` | The sale record's reference. |
| `sale_reported` | `true` when the store recorded that the sale record was accepted. |

**Settings and exit codes.** The command reads `PAYMENTS_DB` and needs no other
setting. In the text output it also reads `PRODUCTS_FILE`, when that is set, to
print a product's `name` beside its id; a product with no name, or one no
longer in the file, is shown by id, and a products file that cannot be loaded
costs only the names. `--json` reads no products file. `owed --help` prints the
commands, byte for byte what `haven-paywall-proxy --help` prints, and exits 0
before `PAYMENTS_DB` is read. Exit code 0: the store was read, an empty list
included. 1: the store was not read, because `PAYMENTS_DB` is unset, names no
file, names a directory, names a file that is not a payment store or cannot be
opened, is in use by a running proxy, or has an unfinished write; nothing is
listed and no file is created. 2: any other argument list (`owed help`,
`owed --json --help`).

## Haven's own demo on Base Sepolia

The demo this section describes was parked: [#4892](https://github.com/d-hinders/Haven-AI/issues/4892)
was closed as not planned on 2026-11-26, and nothing is deployed. Haven has run
a private test of this proxy in front of Opper's inference API on `dev`, on Base
Sepolia, with test money only. It is not listed in any directory or catalogue,
it is not Haven selling, and it may be taken down without notice: it is not an
endpoint a reader can call. It receives into a Haven dev account until Opper has
its own, and then into Opper's.

- Products: [`demo/opper-products.json`](demo/opper-products.json). Two models
  on Opper's one chat-completions route (`POST /v3/compat/chat/completions`),
  each with its own output-token cap. Products on one route are told apart by
  `model`, so one model cannot be sold at two caps on the same route.
  A reasoning model's hidden reasoning tokens count against `output_token_cap`,
  so a capped call can come back short or empty: `gemini/gemma-4-31b` returned
  `content: ""` with `finish_reason: "length"` at a cap of 300, and at 1,000 and
  2,000 on one prompt. An empty answer can come from the buyer's own limit as
  well as your cap, since the proxy never raises a `max_tokens` the buyer set
  lower, so raising the cap alone will not fix that case. Size the cap with
  headroom and check a paid call. The proxy logs `empty_answer` when a capped
  answer comes back empty, and a streamed answer is not inspected.
- Where it was configured and what it is set to:
  [`docs/operations/railway-services.md`](../../docs/operations/railway-services.md)
  § *Paywall-proxy (the #4892 demo)*. The secrets are listed in
  [`docs/operations/secret-rotation.md`](../../docs/operations/secret-rotation.md).
- It says what it is: `OPERATOR_NAME` and `ENDPOINT_DESCRIPTION` name it an
  internal technical demo run by Haven, and every product description in the
  demo file starts the same way, so the 402 challenge and the discovery
  document both say so.
- Its receipts carry Haven's demo seller (Haven Demo AB, the demo merchant's
  `DEMO_SELLER`) for as long as Haven keeps the test up, never the pilot
  partner's details.

### Running the same thing yourself

To run this demo as your own merchant endpoint, change these:

| What | Variable | Change it to |
|---|---|---|
| Your upstream key | `UPSTREAM_API_KEY` | Your own Opper key (or your own provider's, with its `UPSTREAM_BASE_URL`). |
| Your receiving account | `PAY_TO` | Your own Sales account's receiving address ([Quickstart](#quickstart-a-first-paid-call-on-base-sepolia) step 1). |
| Your Coinbase keys | `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | A secret API key from your own Coinbase Developer Platform account ([Coinbase developer keys](#coinbase-developer-keys)). |
| Who you are | `OPERATOR_NAME`, `ENDPOINT_NAME`, `ENDPOINT_DESCRIPTION`, and optionally `OPERATOR_CONTACT` | Your own name and description, without the "internal technical demo" wording. |
| Your chain access | `RPC_URL` | Your own Base Sepolia RPC URL, or unset it to use the public `https://sepolia.base.org`. Haven's deployment references its own backend's provider URL, which you cannot use. |
| Where you run it | `PUBLIC_BASE_URL`, `CLIENT_IP_HEADER`, `PAYMENTS_DB` | Your own `https` origin, the client-address header your own host's edge sets (or unset), and a path on your own persistent disk ([Host it on Railway](#host-it-on-railway) is one worked example). |
| Your receipt | `VAT_RULE`, `SELLER_*` | Your own legal details, or unset `VAT_RULE` for no receipt. |
| Your products | `PRODUCTS_FILE` | Your own copy of the demo file, with your prices and descriptions. |

Check your upstream provider's terms allow you to offer calls made with your
key to other parties before you take a real payment.

## What the kit cannot do yet

This is the one list of what the kit cannot do in this release. Each line links
to the section that explains it.

<!-- Maintainers: this list is the merchant's view, not the design document's.
     Add a line only when the README already states the limit somewhere, and
     link to that section. When a slice of #5148 or another issue lifts a limit,
     delete its line in the same pull request that lifts it, and keep the
     wording here consistent with the section it links to. A limit that a slice
     removes before this one merges is left out. -->

### Who can pay

- **A buyer outside Haven has paid once, on `localhost`.** One live payment
  from a plain-key wallet outside Haven settled on Base Sepolia on 2026-12-20,
  against a proxy on `localhost` ([Who can pay](#who-can-pay)). A buyer outside
  Haven paying a proxy at a public address has not been tried.
- **A version 1 client can pay only where the deployment sets `X402_V1=on`,
  and one live version 1 payment has been made, on `localhost`.** By default the kit challenges
  with `x402Version: 2` and refuses a version 1 payment ([Who can
  pay](#who-can-pay)). With the setting on, the body of every 402 that carries a challenge changes shape
  ([x402 version 1](#x402-version-1)).
- **A Haven agent needs an open budget.** An agent whose budget is pinned to one
  recipient cannot pay an arbitrary merchant ([Who can pay](#who-can-pay)).
  #5254 item 11 (ERC-7710 in the kit) is what lifts it.
- **A payment from your own agent or account is not a sale.** It is a move
  between your accounts, so it does not appear as revenue on the Sales page
  ([Who can pay](#who-can-pay)).
- **A Haven agent paying over plain HTTP gets `MERCHANT_NOT_READY`.** The kit
  answers `503` `merchant_not_ready` while its upstream refuses your key, and
  Haven's buyer side maps that shape on its MCP-merchant path and on its
  plain-HTTP quote path (`haven_quote_x402`), carrying the reason code and the
  retry hint and creating no payment (#5174)
  ([When your API refuses your key](#when-your-api-refuses-your-key)).
- **A Haven agent refused by a product's check gets `MERCHANT_CHECK_REFUSED`.**
  The kit answers `400` `sell_check_refused` with a code, and Haven's buyer
  tools report that code on the quote, on the pay tool's own unpaid request and
  in the reason of a reported paid request (#5198).

### What can be sold

- **A route cannot use a wildcard.** A `*` in a route is refused when the
  products file is loaded, so a family of paths is sold only through a path
  parameter ([The products file](#the-products-file)).
- **A price is fixed.** Every product is sold under x402's `exact` scheme at one
  price in whole atomic USDC units, so a price cannot vary with what the call
  uses ([The products file](#the-products-file)).
- **An upstream 404 is a paid call, unless the product declares a check.** A 404
  from your API is a delivered call and the payment is used; only a declared
  path parameter can refuse a value that cannot be right before the buyer pays
  ([Path parameters](#path-parameters)), and a declared `sell_check` can refuse a
  target your API says it will not sell
  ([A check before the buyer pays](#a-check-before-the-buyer-pays)).
- **A mistyped account is a paid call unless the product declares a check.** A
  value that fits a product's declared path pattern but names no account is a
  paid call your API answers 404 to, unless the product declares a `sell_check`
  that answers `404` for it
  ([Selling a call with a side effect](#selling-a-call-with-a-side-effect)).
- **A streamed answer is not inspected for an empty result.** The `empty_answer`
  log line covers a non-streamed chat completion only
  ([Running it for real](#running-it-for-real)).

### How it runs

- **The image runs on `linux/amd64` only.** On an Apple Silicon Mac it runs
  under emulation ([Which tag to pin](#which-tag-to-pin)).
- **One container per `/data` volume, and the full `check`, `report-sale` and
  `owed` need the proxy stopped.** The proxy locks the store and refuses to start while
  another process holds it, so you cannot scale above one replica
  ([Run it as a container](#run-it-as-a-container)). `check --products` runs
  beside a running proxy, and `owed` can read a copy of the store
  ([Payments that settled and were not delivered](#payments-that-settled-and-were-not-delivered)).
- **A stop drains.** Calls in flight finish for up to the drain limit, 290 s by
  default, when the host waits that long
  ([Stopping the proxy](#stopping-the-proxy)).
- **Taking the store's lock over from a running proxy is untested.** Railway
  stops the old container before starting the new one, but a takeover from a
  running proxy has not been tried ([Host it on Railway](#host-it-on-railway)).
- **A Coinbase Sandbox key has not been tried.** Only a Live key has settled on
  Base Sepolia ([Coinbase developer keys](#coinbase-developer-keys)).
- **A change to the products file on Railway is a commit and a redeploy.** The
  file is copied into the image, so there is no reload without a restart
  ([Host it on Railway](#host-it-on-railway)).
- **The kit has no licence yet.** A pilot merchant may run and modify it to
  evaluate Haven, but not redistribute it ([Licence](#licence)). A licence is an
  owner step on #4884.
- **Base Sepolia only.** The kit refuses `NETWORK=eip155:8453` at startup
  ([Settings](#settings)). The regulatory review in #4888 was
  decided on 2026-12-21 and does not open mainnet: that is a separate go-live
  step by the owner (#5061).
- **No Coinbase directory listing.** `DIRECTORY_LISTING=on` is refused at
  startup ([All settings](#all-settings)). It is parked in #5254. Haven's own
  catalogue takes your proxy
  ([Get listed in Haven's catalogue](#get-listed-in-havens-catalogue)).
- **No command takes a listing in Haven's catalogue down.** Remove the proof itself
  and wait for the listing to fail before you give the address up
  ([Get listed in Haven's catalogue](#get-listed-in-havens-catalogue)).

## Where the design lives

- [`docs/architecture/12-merchant-kit.md`](../../docs/architecture/12-merchant-kit.md):
  the design this package is built to. Read it before changing behaviour; this
  README is the merchant's path through it.
- [`docs/security/merchant-key-limits.md`](../../docs/security/merchant-key-limits.md):
  what a Haven Sales key can and cannot do, for the sales reporter.
