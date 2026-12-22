/**
 * The stand-in credit service for the worked example (#5185).
 *
 * It is not any real merchant's API: it is the smallest service that shows the
 * shape the kit's README asks a merchant's API to have when a paid call has a
 * side effect. Two routes, and two control routes the test harness uses:
 *
 * - `POST /v1/accounts/{account}/credits/{pack}` — grant a fixed pack of
 *   credits to the account named in the path. It refuses a call that does not
 *   carry the merchant's own key, applies each `Payment-Reference` once, and
 *   answers a repeat with the first answer it gave. A repeat whose account
 *   differs from the first is refused: the reference is the key, not the
 *   reference plus the target.
 * - `GET /v1/accounts/{account}/balance` — read an account's balance. It is a
 *   free route of the products file, so it carries no key and no payment.
 * - `POST /__control/fail-after-grant` — the harness switch: grant, store the
 *   answer, then fail to deliver it. It is not a route of the products file, so
 *   the proxy answers 404 for it and a buyer cannot reach it.
 * - `GET /__control/grants` — what the service has applied, one entry per
 *   `Payment-Reference`, including the `Payment-Transaction` it received. The
 *   live step reads it to show the hash the service saw.
 *
 * Plain JavaScript with no dependencies, outside `src/`, so the package's build
 * never compiles it and the container image never carries it. Run it beside the
 * proxy:
 *
 *   CREDITS_API_KEY=<the merchant's key> PORT=9000 node demo/credits-api.mjs
 *
 * It prints one JSON line, `{"port":<n>}`, once it is listening, so a test can
 * start it on port 0 and read the port it got.
 */
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 0)
/** Where it listens. `::` for a second service on a host that reaches it over IPv6 (Railway's private network). */
const HOST = process.env.HOST ?? '127.0.0.1'
/** The merchant's key the grant route requires. Empty: every grant is refused. */
const KEY = process.env.CREDITS_API_KEY ?? ''
const KEY_HEADER = (process.env.CREDITS_API_KEY_HEADER ?? 'authorization').toLowerCase()
const KEY_SCHEME = process.env.CREDITS_API_KEY_SCHEME ?? 'Bearer'

/** The packs the products file sells, and what each grants. */
const PACKS = { small: 100, medium: 500, large: 2000 }

/** account -> credits granted so far. */
const balances = new Map()
/** `Payment-Reference` -> the first answer this service gave for it. */
const applied = new Map()
/** The harness switch: grant, store the answer, then fail to deliver it. */
let failAfterGrant = false

function send(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) })
  res.end(text)
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

/** Whether the call carries the merchant's own key. The transaction hash is public, so this is the only proof of origin. */
function carriesKey(req) {
  const value = req.headers[KEY_HEADER]
  if (typeof value !== 'string' || KEY === '') return false
  return KEY_SCHEME === '' ? value === KEY : value === `${KEY_SCHEME} ${KEY}`
}

const GRANT = /^\/v1\/accounts\/([^/]+)\/credits\/([^/]+)$/
const BALANCE = /^\/v1\/accounts\/([^/]+)\/balance$/

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://stand-in')
  const path = url.pathname

  // ---- the harness switch, outside the products file ----------------------
  if (req.method === 'POST' && path === '/__control/fail-after-grant') {
    if (!carriesKey(req)) return send(res, 401, { error: 'merchant_key_required' })
    const text = await readBody(req)
    let on = true
    try {
      on = JSON.parse(text).on !== false
    } catch {
      // no body: switch it on
    }
    failAfterGrant = on
    return send(res, 200, { fail_after_grant: failAfterGrant })
  }
  if (req.method === 'GET' && path === '/__control/grants') {
    if (!carriesKey(req)) return send(res, 401, { error: 'merchant_key_required' })
    return send(res, 200, { grants: [...applied.values()] })
  }

  // ---- the free balance route --------------------------------------------
  const balanceMatch = BALANCE.exec(path)
  if (req.method === 'GET' && balanceMatch) {
    const account = decodeURIComponent(balanceMatch[1])
    return send(res, 200, { account, credits: balances.get(account) ?? 0 })
  }

  // ---- the paid grant route ----------------------------------------------
  const grantMatch = GRANT.exec(path)
  if (req.method === 'POST' && grantMatch) {
    // Grant only on a call that carries the merchant's own key: the settlement
    // hash is public, so anyone who knows it can send it.
    if (!carriesKey(req)) return send(res, 401, { error: 'merchant_key_required' })
    const account = decodeURIComponent(grantMatch[1])
    const pack = decodeURIComponent(grantMatch[2])
    const credits = PACKS[pack]
    if (credits === undefined) return send(res, 404, { error: 'unknown_pack', pack })
    const reference = req.headers['payment-reference']
    if (typeof reference !== 'string' || reference === '') {
      return send(res, 400, { error: 'payment_reference_required' })
    }

    const first = applied.get(reference)
    if (first !== undefined) {
      // The same payment, presented again. Answer with the first answer, and
      // refuse a repeat whose target differs from the first: keying on the
      // reference alone grants once, keying on reference plus target grants
      // twice.
      if (first.account !== account) {
        return send(res, 409, { error: 'payment_reference_already_applied', account: first.account, pack: first.pack })
      }
      return send(res, first.status, first.body)
    }

    const balance = (balances.get(account) ?? 0) + credits
    balances.set(account, balance)
    const body = { account, pack, credits, balance, applied: true }
    applied.set(reference, {
      reference,
      account,
      pack,
      credits,
      balance,
      status: 200,
      body,
      transaction: req.headers['payment-transaction'] ?? null,
      product: req.headers['payment-product'] ?? null,
      network: req.headers['payment-network'] ?? null,
    })
    if (failAfterGrant) {
      // The grant is applied and the answer stored; the answer itself fails, as
      // a service that dies after committing would.
      return send(res, 503, { error: 'answer_failed_after_grant' })
    }
    return send(res, 200, body)
  }

  send(res, 404, { error: 'unknown_route' })
})

server.listen(PORT, HOST, () => {
  const address = server.address()
  process.stdout.write(`${JSON.stringify({ port: address.port })}\n`)
})
