/**
 * The chain facts the harness reads directly, in one place (#1530).
 *
 * These were duplicated across six scenario files. That is the same defect
 * #1526 fixed twice in one day — a rule kept by hand in N places has drifted
 * in at least one of them — and the preflight needed them too, so the choice
 * was to consolidate or to add a seventh copy.
 *
 * Testnet only. The harness runs against Base Sepolia by construction; a
 * mainnet address here would be a bug, not a configuration option.
 */

import { ethers } from 'ethers'

/**
 * The RPC node the harness OBSERVES through — the endpoint every on-chain
 * assertion in this suite reads (#2511).
 *
 * Default: the Base Sepolia public endpoint. Overridable with
 * `QA_RPC_URL_BASE_SEPOLIA` so an operator can move the observer to a
 * dedicated provider node when the public endpoint degrades.
 *
 * This is deliberately a SEPARATE knob from the backend's
 * `RPC_URL_BASE_SEPOLIA`: the harness deliberately reads a SECOND node (the
 * backend writes through its own `RPC_URL_BASE_SEPOLIA`), so an on-chain
 * assertion verified on the node the backend wrote through would only prove
 * the backend agrees with itself. Pointing both at the same endpoint would
 * quietly delete that independence — if you set this variable, set it to a
 * node the backend does NOT write through.
 */
export const BASE_SEPOLIA_RPC =
  process.env.QA_RPC_URL_BASE_SEPOLIA?.trim() || 'https://sepolia.base.org'

/**
 * Which observer node this run is watching, by CLASS — never by value (#2511).
 *
 * A provider URL embeds an API key (`…/v2/<KEY>`), so the endpoint itself must
 * never reach a log, a report or an issue body. What a triager actually needs
 * is one bit: was this run watching the shared public endpoint, whose outages
 * arrive as scenario failures rather than as Haven defects, or a dedicated one.
 *
 * It exists as a function rather than an inline ternary in `run.ts` so the
 * secret-safety property can be ASSERTED. The wiring it reports on was
 * unreachable from CI between PR #2553 and #2511 — `chain.ts` read the variable
 * and `qa-dev.yml` never passed it — and the reason nobody noticed is that a
 * set variable and an unset one produced identical logs.
 */
export function describeObserverRpc(raw = process.env.QA_RPC_URL_BASE_SEPOLIA): string {
  return raw?.trim()
    ? 'dedicated (QA_RPC_URL_BASE_SEPOLIA set)'
    : `PUBLIC ${'https://sepolia.base.org'} — outages here read as scenario failures`
}

/** Base Sepolia USDC — the asset every money-flow leg moves. */
export const SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'

/** Base Sepolia chain id. */
export const BASE_SEPOLIA_CHAIN_ID = 84532

/** Read-only ERC-20 surface; the harness never writes through this. */
export const ERC20_BALANCE_ABI = ['function balanceOf(address) view returns (uint256)'] as const

/** USDC has 6 decimals; kept here so no caller re-derives it. */
export const USDC_DECIMALS = 6

// ── Reads the harness makes on the OBSERVER node (#3344) ─────────────────────
//
// Two gating legs used to claim an on-chain effect they never read from any
// node: `within-budget-settle` trusted the payment record's `confirmed`, and
// `delegation-lifecycle` trusted `revoked: true`. A backend defect that records
// the state without the chain effect then still passed the harness that gates
// promotion (#2968, #3294, #1754 are that class). These helpers read the chain
// itself, on the harness's own node — never the backend's.


/** DelegationManager on Base Sepolia (backend `rails/delegation-contracts.ts`). */
export const DELEGATION_MANAGER_BASE_SEPOLIA = '0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3'

const DISABLED_DELEGATIONS_ABI = ['function disabledDelegations(bytes32) view returns (bool)'] as const
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)')

/** Waits before the second and the third ask of a read the node's gateway failed. */
const OBSERVER_RETRY_DELAYS_MS = [500, 1_500]

/** A gateway in front of the node answering for it: no result came back, so nothing was read. */
const GATEWAY_STATUSES = new Set([502, 503, 504])

const observerRetries = new Map<number, number>()

/**
 * An ethers provider that asks again when the observer's gateway answers 502,
 * 503 or 504 (#2769). ethers repeats only a 429 on its own, so one such answer
 * to one balance read failed a leg, and with it the whole run (run 51327835728:
 * a different leg in each attempt).
 *
 * Reads only. A transaction is never sent twice, even though the harness sends
 * none through this provider today. Any other error is thrown at once: it is an
 * answer, and repeating the question would hide it. After the last attempt the
 * node's own error is thrown unchanged, so the failure still names the provider.
 */
class ObserverProvider extends ethers.JsonRpcProvider {
  override async _send(
    payload: ethers.JsonRpcPayload | Array<ethers.JsonRpcPayload>,
  ): Promise<Array<ethers.JsonRpcResult>> {
    const readOnly = [payload].flat().every(({ method }) => !/^eth_send|sign/i.test(method))
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await super._send(payload)
      } catch (err) {
        const status = (err as { response?: { statusCode?: number } } | null)?.response?.statusCode
        if (!readOnly || status === undefined || !GATEWAY_STATUSES.has(status)) throw err
        if (attempt >= OBSERVER_RETRY_DELAYS_MS.length) throw err
        observerRetries.set(status, (observerRetries.get(status) ?? 0) + 1)
        await new Promise((resolve) => setTimeout(resolve, OBSERVER_RETRY_DELAYS_MS[attempt]))
      }
    }
  }
}

/**
 * What was asked again since the last call, as one line for the run's log, or
 * null. The caller prints it AFTER a leg's result: the runner writes
 * `• <leg> … ` before the leg runs, and `qa-failure-issue.mjs` reads
 * `• <leg> … FAIL — …` as one line, so nothing may be printed in between.
 */
export function takeObserverRetries(): string | null {
  if (observerRetries.size === 0) return null
  const counts = [...observerRetries].map(([status, n]) => `${status} ×${n}`).join(', ')
  observerRetries.clear()
  return `observer node reads asked again after a gateway error: ${counts}`
}

/**
 * The observer node as an ethers provider. One per call: the harness is short-lived.
 *
 * The network is given and static. Left to detect it, ethers asks for the chain id
 * with the first read, and when that fails it prints "failed to detect network" to
 * the console and keeps asking for as long as the outage lasts, past the end of the
 * leg. That breaks the result lines of this leg and the ones after it.
 */
export function observerProvider(url: string = BASE_SEPOLIA_RPC): ethers.JsonRpcProvider {
  return new ObserverProvider(url, BASE_SEPOLIA_CHAIN_ID, { staticNetwork: true })
}

/** The minimal read surface these helpers use, so tests can pass a fake. */
export interface ReceiptReader {
  getTransactionReceipt(hash: string): Promise<ethers.TransactionReceipt | null>
}

/**
 * Wait for a transaction receipt, tolerating an observer that has not yet
 * indexed a just-mined tx. Returns null on timeout; the caller names the leg.
 * The one copy (#3344) — two scenarios carried their own before.
 */
export async function waitForReceipt(
  provider: ReceiptReader,
  hash: string,
  { timeoutMs, intervalMs = 3_000 }: { timeoutMs: number; intervalMs?: number },
): Promise<ethers.TransactionReceipt | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const receipt = await provider.getTransactionReceipt(hash).catch(() => null)
    if (receipt) return receipt
    if (Date.now() >= deadline) return null
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

/** Every USDC `Transfer` in a receipt, decoded. */
export function usdcTransfers(receipt: Pick<ethers.TransactionReceipt, 'logs'>): Array<{ from: string; to: string; value: bigint }> {
  const out: Array<{ from: string; to: string; value: bigint }> = []
  for (const log of receipt.logs ?? []) {
    if (log.address?.toLowerCase() !== SEPOLIA_USDC.toLowerCase()) continue
    if (log.topics?.[0] !== TRANSFER_TOPIC || log.topics.length < 3) continue
    out.push({
      from: ethers.getAddress(ethers.dataSlice(log.topics[1], 12)),
      to: ethers.getAddress(ethers.dataSlice(log.topics[2], 12)),
      value: BigInt(log.data),
    })
  }
  return out
}

/**
 * Prove a settlement on the observer: the receipt exists, has status 1, and
 * carries the exact USDC `Transfer(from → to, amount)`.
 *
 * `status` alone is not proof. On the delegation rail the tx hash Haven records
 * is the ERC-4337 bundler transaction (`waitForUserOperationReceipt`), and a
 * user operation whose inner call reverts still leaves that transaction at
 * status 1. The Transfer log is the money moving.
 */
export async function proveUsdcTransfer(
  txHash: string,
  expected: { from: string; to: string; amount: bigint },
  { timeoutMs, intervalMs, provider = observerProvider() }: { timeoutMs: number; intervalMs?: number; provider?: ReceiptReader },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const receipt = await waitForReceipt(provider, txHash, { timeoutMs, intervalMs })
  if (!receipt) {
    return { ok: false, error: `no receipt for ${txHash} on the observer node within ${Math.round(timeoutMs / 1000)}s (observer: ${describeObserverRpc()})` }
  }
  if (receipt.status !== 1) return { ok: false, error: `receipt ${txHash} has status ${receipt.status} on the observer node` }
  const seen = usdcTransfers(receipt)
  const match = seen.find(
    (t) => t.from.toLowerCase() === expected.from.toLowerCase() && t.to.toLowerCase() === expected.to.toLowerCase() && t.value === expected.amount,
  )
  if (match) return { ok: true }
  const saw = seen.length ? seen.map((t) => `${t.from}→${t.to} ${t.value}`).join(', ') : 'none'
  return {
    ok: false,
    error:
      `receipt ${txHash} (status 1) carries no USDC Transfer ${expected.from}→${expected.to} of ${expected.amount} ` +
      `(USDC transfers in it: ${saw}) — a 4337 user operation whose inner call reverted still leaves the bundler tx at status 1`,
  }
}

/**
 * Strip URLs from an RPC error before it reaches a grader detail: ethers v6
 * errors can serialise the request URL, and the observer URL
 * (`QA_RPC_URL_BASE_SEPOLIA`) embeds the provider API key. Grader details
 * land in the eval report, a public artifact (this repo is public).
 */
export function redactUrls(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi, '<url redacted>')
}

/** The minimal log + height surface {@link proveUsdcTransferSince} reads. */
export interface LogReader {
  getBlockNumber(): Promise<number>
  getLogs(filter: { address: string; topics: Array<string | null>; fromBlock: number; toBlock: number }): Promise<
    Array<{ data: string; transactionHash: string }>
  >
}

/**
 * The widest `eth_getLogs` block range the probe asks for in one request
 * (inclusive). Alchemy's free tier refuses anything over 10 blocks; an agent
 * eval session spans ~70 Base Sepolia blocks, so one `fromBlock..latest` read
 * always failed there and every real transfer graded as missing (eval pilot,
 * 2026-10-19). Ten works on every plan.
 */
export const GET_LOGS_MAX_RANGE = 10

/**
 * Blocks at the tip the probe re-reads on every poll. A load-balanced
 * provider can answer `getBlockNumber` from a node ahead of the one answering
 * `getLogs`, so a block read right at the tip can come back empty before its
 * logs are indexed; re-reading the last few heals that.
 */
export const GET_LOGS_TIP_RESCAN = 3

/**
 * Prove an exact USDC `Transfer(from -> to, amount)` was emitted at or after
 * `fromBlock`, read from the observer's logs (#3505), in windows of at most
 * {@link GET_LOGS_MAX_RANGE} blocks. Each poll scans the blocks it has not
 * scanned yet plus the last {@link GET_LOGS_TIP_RESCAN} below them; a failed
 * window is retried on the next poll, so no block is skipped. For settlements whose tx
 * hash the merchant does not hand back (an erc7710 redemption is submitted by
 * the merchant's facilitator), the chain is still the evidence: a throwaway
 * treasury has exactly one reason to pay this payee. Polled to a deadline for
 * the same observer-lag reason as {@link waitForReceipt}.
 */
export async function proveUsdcTransferSince(
  expected: { from: string; to: string; amount: bigint },
  {
    fromBlock,
    timeoutMs,
    intervalMs = 3_000,
    provider = observerProvider(),
  }: { fromBlock: number; timeoutMs: number; intervalMs?: number; provider?: LogReader },
): Promise<{ ok: true; txHash: string } | { ok: false; error: string }> {
  const deadline = Date.now() + timeoutMs
  const pad = (address: string) => ethers.zeroPadValue(address, 32)
  let last = 'no read yet'
  let next = fromBlock
  const near = new Set<string>()
  for (;;) {
    let head: number | undefined
    try {
      head = await provider.getBlockNumber()
    } catch (err) {
      last = `getBlockNumber failed: ${redactUrls(String((err as Error)?.message ?? err))}`
    }
    if (head !== undefined) {
      try {
        let start = Math.max(fromBlock, next - GET_LOGS_TIP_RESCAN)
        let first = true
        // At least one window per poll, even past the deadline: a call must
        // never fail without reading the chain at all.
        while (start <= head && (first || Date.now() < deadline)) {
          first = false
          const end = Math.min(start + GET_LOGS_MAX_RANGE - 1, head)
          const logs = await provider.getLogs({
            address: SEPOLIA_USDC,
            topics: [TRANSFER_TOPIC, pad(expected.from), pad(expected.to)],
            fromBlock: start,
            toBlock: end,
          })
          const hit = logs.find((log) => BigInt(log.data) === expected.amount)
          if (hit) return { ok: true, txHash: hit.transactionHash }
          for (const log of logs) near.add(log.transactionHash)
          next = Math.max(next, end + 1)
          start = end + 1
        }
        const scanned = next > head ? `scanned to block ${head}` : `scanned to block ${next - 1} of head ${head} (deadline)`
        last = near.size
          ? `${near.size} Transfer(s) from that payer to that payee, none of exactly ${expected.amount}; ${scanned}`
          : `no Transfer from that payer to that payee; ${scanned}`
      } catch (err) {
        last = `getLogs failed: ${redactUrls(String((err as Error)?.message ?? err))}`
      }
    }
    if (Date.now() >= deadline) {
      return {
        ok: false,
        error:
          `no USDC Transfer ${expected.from}→${expected.to} of ${expected.amount} since block ${fromBlock} ` +
          `on the observer after ${Math.round(timeoutMs / 1000)}s (${last}; observer: ${describeObserverRpc()})`,
      }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

/** One read of `DelegationManager.disabledDelegations(hash)` at `latest` on the observer. */
export function readDisabled(hash: string): Promise<boolean> {
  return new ethers.Contract(DELEGATION_MANAGER_BASE_SEPOLIA, DISABLED_DELEGATIONS_ABI, observerProvider()).disabledDelegations(hash, {
    blockTag: 'latest',
  }) as Promise<boolean>
}

/**
 * Wait until the DelegationManager reports a delegation hash as disabled, read
 * at `latest` on the observer (which can lag the node the backend wrote to).
 * `read` is injectable for tests; the default is the real contract read.
 */
export async function waitForDisabled(
  delegationHash: string,
  {
    timeoutMs,
    intervalMs = 3_000,
    read = readDisabled,
  }: { timeoutMs: number; intervalMs?: number; read?: (hash: string) => Promise<boolean> },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const deadline = Date.now() + timeoutMs
  let last: string = 'no read yet'
  for (;;) {
    try {
      if ((await read(delegationHash)) === true) return { ok: true }
      last = 'disabledDelegations returned false'
    } catch (err) {
      last = `read failed: ${redactUrls(String((err as Error)?.message ?? err))}`
    }
    if (Date.now() >= deadline) {
      return { ok: false, error: `delegation ${delegationHash} is not disabled on-chain after ${Math.round(timeoutMs / 1000)}s (${last}; observer: ${describeObserverRpc()})` }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
