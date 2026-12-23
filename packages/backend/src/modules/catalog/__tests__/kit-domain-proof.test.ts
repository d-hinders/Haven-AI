/**
 * #5263: the domain-proof file the merchant kit serves is one Haven accepts.
 *
 * Both sides read the same fixture. Here: the URL and the line are what Haven
 * hands the merchant, and the bytes pass Haven's own check. In the kit
 * (`packages/paywall-proxy/src/listing-proof.test.ts`): a running proxy given
 * that URL and that line serves exactly those bytes at that path.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ownershipInstructions, verifyDomainOwnership, type OwnershipClaim } from '../ownership.js'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/kit-domain-proof.json', import.meta.url), 'utf8')) as {
  claim: Omit<OwnershipClaim, 'tokenIssuedAt'> & { tokenIssuedAt: string }
  secret: string
  url: string
  line: string
  served_body: string
}
const claim: OwnershipClaim = { ...fixture.claim, tokenIssuedAt: new Date(fixture.claim.tokenIssuedAt) }
const NOW = new Date('2026-12-24T12:00:00.000Z')

describe("the merchant kit's domain-proof file (#5263)", () => {
  it("the fixture's URL and line are the ones Haven gives the merchant", () => {
    const { well_known } = ownershipInstructions(claim, fixture.secret)
    expect(well_known.url).toBe(fixture.url)
    expect(well_known.content).toBe(fixture.line)
  })

  it('the bytes the kit serves pass the ownership check, read at that URL and with no DNS record', async () => {
    const asked: string[] = []
    const result = await verifyDomainOwnership(claim, fixture.secret, {
      now: NOW,
      fetchText: async (url) => {
        asked.push(url)
        return { ok: true, status: 200, body: fixture.served_body, headers: {}, finalUrl: url }
      },
      resolveTxt: async () => {
        throw new Error('the file was enough; DNS must not be asked')
      },
    })
    expect(asked).toEqual([fixture.url])
    expect(result).toEqual({ ok: true, method: 'well-known', verifiedAt: NOW })
  })
})
