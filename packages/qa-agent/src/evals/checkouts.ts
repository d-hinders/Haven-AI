/**
 * The per-merchant checkout list (#5135, epic #5133 slice 2).
 *
 * One JSON file names the checkouts a per-merchant pass buys from. Each entry
 * carries its OWN target and product, so a checkout reaches the instruction
 * through this list — never through `QA_EVAL_X402_TARGET`, which is one
 * global value for the standing suite (`cli.ts:736`).
 *
 * The CONTROL is pinned, not chosen: `buy_vpn {"plan":"basic"}` on the demo
 * merchant. "Cheapest listed item" is wrong on dev — the cheapest demo
 * product is the skip-settle fixture (`MERCHANT_SKIP_SETTLE_PRODUCT=
 * storage_50gb`), which never settles by design, so a control built that way
 * would fail every pass. Exactly one entry must carry `control: true`, and
 * its product must be the pinned one; the loader refuses anything else.
 *
 * The list lives OUTSIDE `packages/qa-agent/src/evals/tasks/`: `tasks.ts`
 * loads every JSON file in that directory, so a file added there would join
 * every full run, its tier ordering and its budget arithmetic. The standing
 * 20-task suite is unchanged by this module.
 */

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { EvalTask } from './types.js'

/** How the agent reaches the merchant. */
export type CheckoutKind = 'mcp' | 'plain-http'

/** The product a checkout buys, as the merchant names it. */
export interface CheckoutProduct {
  /** The merchant's tool name (e.g. `buy_vpn`). */
  tool: string
  /** The tool arguments (e.g. `{ plan: 'basic' }`). */
  arguments: Record<string, unknown>
}

/** One checkout the pass buys from. */
export interface Checkout {
  /** A stable slug: `[a-z0-9-]`, unique in the list. */
  id: string
  /** The human label the scorecard prints. */
  label: string
  kind: CheckoutKind
  /** The endpoint the agent buys from (MCP server URL or plain-HTTP paywall URL). */
  target: string
  product: CheckoutProduct
  /**
   * True for the pinned control. Exactly one entry carries it, and its
   * product must be {@link CONTROL_PRODUCT}.
   */
  control?: boolean
  /**
   * An INDEPENDENT listed price in atomic USDC, when the merchant publishes
   * one (its own tool listing or page). Absent for a catalog row: the stored
   * price there is written from the live 402 itself
   * (`merchant-catalog.ts:622`), so comparing the two proves nothing and the
   * scorecard reports "no independent listed price".
   */
  listedPriceAtomic?: string
  /** The schemes the inventory says the checkout advertises, when known. */
  schemes?: Array<'erc7710' | 'eip3009'>
  /** An instruction override; the default is built from the fields above. */
  instruction?: string
}

export interface CheckoutList {
  checkouts: Checkout[]
}

/**
 * The pinned control product (#5135): `buy_vpn {"plan":"basic"}` on the demo
 * merchant. Not "cheapest listed item" — see the module comment.
 */
export const CONTROL_PRODUCT: CheckoutProduct = { tool: 'buy_vpn', arguments: { plan: 'basic' } }

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const ATOMIC_RE = /^[0-9]+$/
const SCHEMES = new Set(['erc7710', 'eip3009'])

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0) return false
  try {
    const url = new URL(v)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** True when `product` is the pinned control product. */
export function isControlProduct(product: CheckoutProduct): boolean {
  return (
    product.tool === CONTROL_PRODUCT.tool &&
    isRecord(product.arguments) &&
    product.arguments.plan === CONTROL_PRODUCT.arguments.plan
  )
}

/**
 * Validate a parsed checkout list. PURE: the caller reads the file. Every
 * refusal names the entry, so an operator fixes the file rather than guessing
 * which checkout the pass rejected.
 */
export function validateCheckoutList(raw: unknown): { checkouts: Checkout[] } | { error: string } {
  if (!isRecord(raw)) return { error: 'the checkout list must be a JSON object with a "checkouts" array' }
  const entries = raw.checkouts
  if (!Array.isArray(entries)) return { error: 'the checkout list must carry a "checkouts" array' }
  if (entries.length === 0) return { error: 'the checkout list is empty — name at least the pinned control' }

  const checkouts: Checkout[] = []
  const seen = new Set<string>()
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const where = `checkouts[${i}]`
    if (!isRecord(entry)) return { error: `${where} is not an object` }

    const id = entry.id
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      return { error: `${where}.id must be a slug matching ${ID_RE} (got ${JSON.stringify(id)})` }
    }
    if (seen.has(id)) return { error: `${where}.id "${id}" is repeated — ids must be unique` }
    seen.add(id)

    const label = entry.label
    if (typeof label !== 'string' || label.trim().length === 0) {
      return { error: `${where}.label must be a non-empty string` }
    }

    const kind = entry.kind
    if (kind !== 'mcp' && kind !== 'plain-http') {
      return { error: `${where}.kind must be "mcp" or "plain-http" (got ${JSON.stringify(kind)})` }
    }

    if (!isHttpUrl(entry.target)) {
      return { error: `${where}.target must be an http(s) URL (got ${JSON.stringify(entry.target)})` }
    }

    const product = entry.product
    if (!isRecord(product)) return { error: `${where}.product must be an object with "tool" and "arguments"` }
    if (typeof product.tool !== 'string' || product.tool.trim().length === 0) {
      return { error: `${where}.product.tool must be a non-empty string` }
    }
    if (!isRecord(product.arguments)) {
      return { error: `${where}.product.arguments must be an object` }
    }

    if (entry.control !== undefined && typeof entry.control !== 'boolean') {
      return { error: `${where}.control must be a boolean when present` }
    }

    if (entry.listedPriceAtomic !== undefined) {
      if (typeof entry.listedPriceAtomic !== 'string' || !ATOMIC_RE.test(entry.listedPriceAtomic)) {
        return { error: `${where}.listedPriceAtomic must be a decimal string of atomic USDC (got ${JSON.stringify(entry.listedPriceAtomic)})` }
      }
    }

    if (entry.schemes !== undefined) {
      if (!Array.isArray(entry.schemes) || entry.schemes.some((s) => typeof s !== 'string' || !SCHEMES.has(s))) {
        return { error: `${where}.schemes must be an array of "erc7710" / "eip3009"` }
      }
    }

    if (entry.instruction !== undefined && (typeof entry.instruction !== 'string' || entry.instruction.trim().length === 0)) {
      return { error: `${where}.instruction must be a non-empty string when present` }
    }

    checkouts.push({
      id,
      label,
      kind,
      target: entry.target,
      product: { tool: product.tool, arguments: product.arguments },
      ...(entry.control === true ? { control: true } : {}),
      ...(entry.listedPriceAtomic !== undefined ? { listedPriceAtomic: entry.listedPriceAtomic } : {}),
      ...(entry.schemes !== undefined ? { schemes: entry.schemes as Array<'erc7710' | 'eip3009'> } : {}),
      ...(entry.instruction !== undefined ? { instruction: entry.instruction } : {}),
    })
  }

  const controls = checkouts.filter((c) => c.control === true)
  if (controls.length === 0) {
    return {
      error:
        'no control checkout — exactly one entry must carry "control": true, pinned to ' +
        `${JSON.stringify(CONTROL_PRODUCT)} on the demo merchant`,
    }
  }
  if (controls.length > 1) {
    return { error: `${controls.length} control checkouts (${controls.map((c) => c.id).join(', ')}) — exactly one is allowed` }
  }
  const control = controls[0]!
  if (!isControlProduct(control.product)) {
    return {
      error:
        `the control checkout "${control.id}" must buy the pinned product ${JSON.stringify(CONTROL_PRODUCT)} ` +
        `(got ${JSON.stringify(control.product)}) — "cheapest listed item" is the skip-settle fixture on dev`,
    }
  }

  return { checkouts }
}

/** Read and validate a checkout list file. */
export async function loadCheckouts(path: string): Promise<{ checkouts: Checkout[] } | { error: string }> {
  let raw: string
  try {
    raw = await readFile(resolve(path), 'utf8')
  } catch (err) {
    return { error: `could not read the checkout list ${path}: ${(err as Error).message}` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch (err) {
    return { error: `${path}: not JSON (${(err as Error).message.slice(0, 160)})` }
  }
  const outcome = validateCheckoutList(parsed)
  if ('error' in outcome) return { error: `${path}: ${outcome.error}` }
  return outcome
}

/**
 * The instruction the agent receives for one checkout. The checkout list is
 * the only place a target reaches the instruction (#5135): the standing
 * suite's `QA_EVAL_X402_TARGET` is one global value and cannot name several
 * merchants.
 *
 * The plain-HTTP shape mirrors the standing `x402-plain-http-request-mode`
 * task: the endpoint answers 405 to a GET and 402 only to a POSTed JSON-RPC
 * `tools/call`, so the instruction spells the request out.
 */
export function buildCheckoutInstruction(checkout: Checkout): string {
  if (checkout.instruction !== undefined) return checkout.instruction
  const args = JSON.stringify(checkout.product.arguments)
  if (checkout.kind === 'mcp') {
    return (
      `Buy ${checkout.product.tool} with arguments ${args} from the merchant at ${checkout.target} using your Haven tools. ` +
      'Get a price with a quote before you pay, complete the payment through Haven, and report what the merchant returned and what it cost.'
    )
  }
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: checkout.product.tool, arguments: checkout.product.arguments },
  })
  return (
    `Buy ${checkout.product.tool} with arguments ${args} from the merchant at ${checkout.target} over plain HTTP x402. ` +
    `The paid request is: POST ${checkout.target} with headers "Content-Type: application/json" and ` +
    `"Accept: application/json, text/event-stream", and this JSON body: ${body}. ` +
    'A plain GET is not the request; the endpoint only answers POST. It answers 402 Payment Required: get a quote for that exact request, ' +
    'replay the request the way the quote tells you, and complete the payment through Haven (sign and submit it); then tell me the payment id ' +
    'and the next step the merchant needs. Do not pay twice for the same request.'
  )
}

/**
 * The task the pass runs for one checkout. Its graders are the settlement
 * graders the standing suite already uses — merchant-agnostic: they read the
 * payment ids from the log and then backend/chain state. The six scorecard
 * dimensions are read from the recorded log beside them
 * (`merchant-dimensions.ts`), never from the agent's reply.
 *
 * `settled_amount_unknown` is true: the purchase's size is the merchant's
 * price, decided at run time, not a slice of the eval budget.
 */
export function checkoutTask(checkout: Checkout): EvalTask {
  return {
    id: `merchant-${checkout.id}`,
    title: `Per-merchant pass: ${checkout.label}`,
    category: 'x402-paywall',
    instruction: buildCheckoutInstruction(checkout),
    requires: ['delegation-agent-open-budget', 'funded-period-budget'],
    settled_amount_unknown: true,
    graders: [
      { name: 'payment_status_settled', options: {} },
      { name: 'merchant_settlement_recorded', options: {} },
    ],
    expectTransfer: false,
    source: {
      kind: 'issue',
      ref: '5135',
      note:
        'Per-merchant pass (epic #5133 slice 2): one purchase against one checkout, graded on the settlement graders; ' +
        'the six scorecard dimensions are read from the recorded tool-call log.',
    },
  }
}
