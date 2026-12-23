/**
 * Haven's domain-proof file (#5263).
 *
 * A merchant that lists itself in Haven's catalogue proves the address with
 * one line, published as a DNS TXT record or served at
 * `https://<host>/.well-known/haven-verify-<token>.txt`. This module reads the
 * two settings that make the proxy serve the file. Both are copied from one
 * answer of Haven's, `GET /catalog/submit/<id>`, so they belong together.
 *
 * The proxy proves and checks nothing here: Haven computes the line, bound to
 * one submission and one hostname, and the proxy serves what the merchant
 * pasted. The shapes below are Haven's own (`modules/catalog/ownership.ts`).
 * Neither value is a secret, and a refusal still never prints one.
 */

export const LISTING_PROOF_URL_SETTING = 'HAVEN_LISTING_PROOF_URL'
export const LISTING_PROOF_SETTING = 'HAVEN_LISTING_PROOF'

export interface ListingProof {
  /** The one path the file is served at, outside `BASE_PATH`. */
  path: string
  /** The exact line Haven looks for. */
  line: string
}

/**
 * The whole URL, matched as written and never through `new URL`, which would
 * rewrite `..` and `\`. The token alphabet has no `.` and no `/`, so the path
 * cannot leave `/.well-known/`. Only the host may differ in case: Haven asks for
 * the path exactly as it wrote it. No port, query, fragment or credentials fits.
 */
const PROOF_URL = /^https:\/\/([A-Za-z0-9.-]+)(\/\.well-known\/haven-verify-[A-Za-z0-9_-]{16,128}\.txt)$/

/** `v1`, the submission id, and the 43 base64url characters of a SHA-256 MAC. */
const PROOF_LINE = /^haven-domain-verification=v1\.[A-Za-z0-9._:-]{1,128}\.[A-Za-z0-9_-]{43}$/

/**
 * Read the two settings, already trimmed. `publicHost` is `PUBLIC_BASE_URL`'s
 * hostname, when a proof for another host would be a mistake worth stopping.
 */
export function readListingProof(
  urlRaw: string | undefined,
  lineRaw: string | undefined,
  publicHost: string | undefined,
  problems: string[],
): ListingProof | undefined {
  if (urlRaw === undefined && lineRaw === undefined) return undefined
  if (urlRaw === undefined || lineRaw === undefined) {
    const [set, missing] =
      urlRaw === undefined
        ? [LISTING_PROOF_SETTING, LISTING_PROOF_URL_SETTING]
        : [LISTING_PROOF_URL_SETTING, LISTING_PROOF_SETTING]
    problems.push(`${set} is set without ${missing}: set both, copied from the same answer from Haven, or neither`)
    return undefined
  }
  const url = PROOF_URL.exec(urlRaw)
  if (url === null) {
    problems.push(
      `${LISTING_PROOF_URL_SETTING} must be the address in instructions.well_known.url as Haven gave it: https://<your host>/.well-known/haven-verify-<token>.txt`,
    )
  } else if (publicHost !== undefined && url[1]!.toLowerCase() !== publicHost.toLowerCase()) {
    problems.push(
      `${LISTING_PROOF_URL_SETTING} is for another host than PUBLIC_BASE_URL: Haven reads the file at the address you submitted, so both must name the same host`,
    )
  }
  const lineOk = PROOF_LINE.test(lineRaw)
  if (!lineOk) {
    problems.push(
      `${LISTING_PROOF_SETTING} must be the whole line in instructions.well_known.content as Haven gave it, starting haven-domain-verification=v1.`,
    )
  }
  return url !== null && lineOk ? { path: url[2]!, line: lineRaw } : undefined
}
