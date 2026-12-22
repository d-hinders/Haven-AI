/**
 * #5185: the worked example — a credit top-up that grants once per payment.
 *
 * The example is `demo/credits-products.json` and `demo/credits-api.mjs`: a
 * stand-in credit service with one paid grant route per pack size and one free
 * balance route. This test starts the stand-in as a process, starts the proxy
 * in front of it with the example's own products file, and pays for a pack the
 * way a buyer does. It is the test the README's § *Selling a call with a side
 * effect* points at.
 *
 * The second-forward and cross-account cases are harness steps: Haven's signer
 * can sign the `SIGN-IN-WITH-X` proof, but Haven's SDK has no retry that
 * presents the kept payment again (#5199).
 */
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { runProductsCheck } from './check.js'
import {
  newBuyer,
  startCreditsStandIn,
  startHarness,
  type CreditsStandIn,
  type Harness,
} from './test-harness.js'

/** The example's own products file, so the test exercises the file a merchant copies. */
const DEMO_PRODUCTS = fileURLToPath(new URL('../demo/credits-products.json', import.meta.url))
/** A fixed origin, so the challenge's resource URL and the proof's binding are stable. */
const PUBLIC = 'https://credits.test'
const ACCOUNT = 'acme-001'
const OTHER_ACCOUNT = 'acme-002'
const SMALL = `/v1/accounts/${ACCOUNT}/credits/small`
const BALANCE = `/v1/accounts/${ACCOUNT}/balance`
/** The fake facilitator's settlement hash (`FakeFacilitator.settleResult`). */
const TX = `0x${'1'.repeat(64)}`

let h: Harness | undefined
let standIn: CreditsStandIn | undefined

afterEach(async () => {
  await h?.stop()
  await standIn?.close()
  h = undefined
  standIn = undefined
})

/**
 * Start the stand-in and the proxy in front of it, with the example's products
 * file and the two upstreams it names: `credits` carries the merchant's key,
 * and `credits_public` carries none, because a free route with a path
 * parameter may not name a keyed upstream.
 */
async function startExample(): Promise<{ h: Harness; standIn: CreditsStandIn }> {
  const started = await startCreditsStandIn()
  try {
    const harness = await startHarness({
      env: {
        PUBLIC_BASE_URL: PUBLIC,
        PRODUCTS_FILE: DEMO_PRODUCTS,
        UPSTREAMS: 'credits,credits_public',
        UPSTREAM_CREDITS_BASE_URL: started.url,
        UPSTREAM_CREDITS_API_KEY: started.key,
        UPSTREAM_CREDITS_PUBLIC_BASE_URL: started.url,
        UPSTREAM_CREDITS_PUBLIC_AUTH: 'none',
      },
    })
    return { h: harness, standIn: started }
  } catch (err) {
    await started.close()
    throw err
  }
}

/** Read an account's balance from the stand-in's free route, with no payment. */
async function balanceOf(service: CreditsStandIn, account: string): Promise<number> {
  const res = await fetch(`${service.url}/v1/accounts/${account}/balance`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { credits: number }).credits
}

describe('the worked example: a credit top-up that grants once per payment (#5185)', () => {
  it("the grant route refuses a call that does not carry the merchant's key, and grants nothing", async () => {
    standIn = await startCreditsStandIn()
    const res = await fetch(`${standIn.url}${SMALL}`, {
      method: 'POST',
      headers: { 'payment-reference': 'ref-without-the-key' },
    })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: 'merchant_key_required' })
    expect(await balanceOf(standIn, ACCOUNT)).toBe(0)
    expect(await standIn.grants()).toHaveLength(0)
  })

  it("a paid top-up through the proxy raises the account's balance by the pack once", async () => {
    ;({ h, standIn } = await startExample())
    const buyer = newBuyer()
    const paid = await buyer.pay(h, SMALL, { method: 'POST' })
    const res = await fetch(`${h.base}${SMALL}`, { method: 'POST', headers: { 'payment-signature': paid.header } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ account: ACCOUNT, pack: 'small', credits: 100, balance: 100, applied: true })

    // The balance route is a free route of the products file: no payment, no
    // challenge, and it reads the grant the paid call made.
    const balance = await fetch(`${h.base}${BALANCE}`)
    expect(balance.status).toBe(200)
    expect(await balance.json()).toMatchObject({ account: ACCOUNT, credits: 100 })

    // The stand-in received the payment's own reference and settlement hash.
    const grants = await standIn.grants()
    expect(grants).toHaveLength(1)
    expect(grants[0]).toMatchObject({
      account: ACCOUNT,
      pack: 'small',
      credits: 100,
      product: 'credits-small',
      network: 'eip155:84532',
    })
    expect(grants[0]!.transaction).toBe(TX)
  })

  it('a payment presented again after a failed answer grants once, and the answer is the first result', async () => {
    ;({ h, standIn } = await startExample())
    // The stand-in grants, stores its answer, then fails to deliver it.
    await standIn.setFailAfterGrant(true)
    const buyer = newBuyer()
    const paid = await buyer.pay(h, SMALL, { method: 'POST' })
    const first = await fetch(`${h.base}${SMALL}`, { method: 'POST', headers: { 'payment-signature': paid.header } })
    const firstBody = (await first.json()) as Record<string, any>
    expect(firstBody).toMatchObject({ error: 'upstream_failed_after_settlement', reason: 'upstream_status' })
    expect(firstBody.sign_in_with_x).toBeDefined()
    // The grant was applied even though the answer failed.
    expect(await balanceOf(standIn, ACCOUNT)).toBe(100)

    // The harness signs the proof Haven's signer would sign, over this resource.
    const proof = await buyer.signIn(firstBody.sign_in_with_x, `${PUBLIC}${SMALL}`)
    const again = await fetch(`${h.base}${SMALL}`, {
      method: 'POST',
      headers: { 'payment-signature': paid.header, 'sign-in-with-x': proof },
    })
    expect(again.status).toBe(200)
    // The stand-in answered the repeat with the answer it stored the first time.
    expect(await again.json()).toMatchObject({ account: ACCOUNT, pack: 'small', credits: 100, balance: 100, applied: true })
    // Unchanged: one grant, not two.
    expect(await balanceOf(standIn, ACCOUNT)).toBe(100)
    expect(await standIn.grants()).toHaveLength(1)
  })

  it("the same payment presented on another account's path is refused by the proxy, and exactly one grant exists", async () => {
    ;({ h, standIn } = await startExample())
    await standIn.setFailAfterGrant(true)
    const buyer = newBuyer()
    const paid = await buyer.pay(h, SMALL, { method: 'POST' })
    const first = await fetch(`${h.base}${SMALL}`, { method: 'POST', headers: { 'payment-signature': paid.header } })
    const firstBody = (await first.json()) as Record<string, any>
    expect(firstBody.error).toBe('upstream_failed_after_settlement')

    // #5197: a settled payment is forwarded only on the path it was first
    // presented on. The buyer presents the same payment on the other account's
    // path, is asked for a proof bound to that path, signs it, and the proxy
    // refuses, so the stand-in is not called for the second account.
    const otherPath = `/v1/accounts/${OTHER_ACCOUNT}/credits/small`
    const asked = await fetch(`${h.base}${otherPath}`, { method: 'POST', headers: { 'payment-signature': paid.header } })
    const askedBody = (await asked.json()) as Record<string, any>
    expect(askedBody.error).toBe('payment_retry_needs_proof')
    expect(askedBody.sign_in_with_x.info.uri).toBe(`${PUBLIC}${otherPath}`)

    const proof = await buyer.signIn(askedBody.sign_in_with_x, `${PUBLIC}${otherPath}`)
    const second = await fetch(`${h.base}${otherPath}`, {
      method: 'POST',
      headers: { 'payment-signature': paid.header, 'sign-in-with-x': proof },
    })
    expect(second.status).toBe(200)
    const secondBody = (await second.json()) as Record<string, any>
    expect(secondBody.error).toBe('payment_bound_to_other_path')
    expect(secondBody.retry.forwards_left).toBe(firstBody.retry.forwards_left)

    // The stand-in's own guard is still there, and still needed: a payment the
    // proxy recorded before it kept the path is forwarded on any path of its
    // product. Called directly, as the proxy would call it for such a payment,
    // the stand-in refuses a reference it applied to another account.
    const [grant] = await standIn.grants()
    const direct = await fetch(`${standIn.url}${otherPath}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${standIn.key}`, 'payment-reference': grant!.reference },
    })
    expect(direct.status).toBe(409)
    expect(await direct.json()).toMatchObject({ error: 'payment_reference_already_applied', account: ACCOUNT })

    expect(await balanceOf(standIn, ACCOUNT)).toBe(100)
    expect(await balanceOf(standIn, OTHER_ACCOUNT)).toBe(0)
    expect(await standIn.grants()).toHaveLength(1)
  })

  it('check --products accepts the example file', async () => {
    ;({ h, standIn } = await startExample())
    const report = runProductsCheck(h.env)
    expect(report.exitCode).toBe(0)
    const products = report.lines.find((line) => line.name === 'products')
    expect(products?.status).toBe('ok')
    expect(products?.reason).toContain('credits-small')
    expect(products?.reason).toContain('1 free route')
    expect(products?.details?.join('\n')).toContain('free route "GET /v1/accounts/{account}/balance"')
  })
})
