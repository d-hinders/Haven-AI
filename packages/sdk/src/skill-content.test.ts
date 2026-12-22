import { describe, expect, it } from 'vitest'
import { HAVEN_SKILL_MD, HAVEN_SKILL_BODY_MD, SKILL_FOLDER_NAME } from './skill-content.js'
import {
  AGENT_APPROVAL_RELAY_JSON_SENTENCE,
  AGENT_CLIENT_UPDATE_SENTENCE,
  AGENT_COMMAND_MODIFICATION_SENTENCE,
  AGENT_SECRET_HYGIENE_SENTENCE,
  AGENT_WIRING_COLLISION_RELAY_SENTENCE,
  HAVEN_AGENT_RUNBOOK_MD,
} from './agent-guidance.js'

describe('generic skill content', () => {
  it('contains no secrets and no per-agent values', () => {
    expect(HAVEN_SKILL_MD).not.toMatch(/0x[0-9a-fA-F]{40}/)
    expect(HAVEN_SKILL_MD).not.toMatch(/sk_agent_/)
    expect(HAVEN_SKILL_MD).not.toMatch(/delegate_key|private_key|HAVEN_API_KEY/)
    expect(HAVEN_SKILL_MD).not.toMatch(/\$\{/)
  })

  it('directs the agent to runtime tools for identity, budget, and payment', () => {
    expect(HAVEN_SKILL_MD).toContain('haven_get_agent')
    expect(HAVEN_SKILL_MD).toContain('haven_get_allowances')
    expect(HAVEN_SKILL_MD).toContain('haven_pay')
    expect(HAVEN_SKILL_MD).toContain('haven_quote_x402')
    expect(HAVEN_SKILL_MD).toContain('haven_pay_x402_quote')
    expect(HAVEN_SKILL_MD).toContain('haven_get_payment_status')
    // #2145 gave the backend a real producer for this trigger
    // (agent-payment-status.ts emits it when the funding leg confirmed but no
    // merchant response was ever recorded). The skill must tell the agent to
    // gate on the structured field rather than claim the trigger is dead.
    expect(HAVEN_SKILL_MD).toContain("nextAction: 'retry_original_x402_request'")
    expect(HAVEN_SKILL_MD).toContain('instead of paying again')
    expect(HAVEN_SKILL_MD).toContain('mcp_transport')
    expect(HAVEN_SKILL_MD).toContain('expires_at')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_pay_mcp_tool')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_quote_mcp_tool')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_quote_catalog_purchase')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven-signer__haven_sign_x402')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_settle_mcp_tool')
    expect(HAVEN_SKILL_MD).toContain('x402_expected')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven-signer__haven_sign')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_submit')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven-signer__haven_x402_sign_header')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_complete_mcp_tool')
    expect(HAVEN_SKILL_MD).toContain('PAYMENT_WINDOW_EXPIRED')
    expect(HAVEN_SKILL_MD).toContain('MERCHANT_REJECTED_AFTER_FUNDING')
    expect(HAVEN_SKILL_MD).toContain('PRICE_EXCEEDS_MAX')
    expect(HAVEN_SKILL_MD).toContain('local Haven signer')
    expect(HAVEN_SKILL_MD).not.toContain('Haven signs')
  })

  it('points the agent at the non-secret agent.json for fast first-turn orientation', () => {
    expect(HAVEN_SKILL_MD).toContain('agent.json')
    // The orientation note must steer the agent to the live tool before paying,
    // since the file only carries the configured (not remaining) budget.
    expect(HAVEN_SKILL_MD).toContain('live remaining')
  })

  it('names haven_get_agent as the one-shot bootstrap with a readiness signal', () => {
    expect(HAVEN_SKILL_MD).toContain('recommended first call')
    expect(HAVEN_SKILL_MD).toContain('needs_approval')
  })

  it('splits needs_approval into "ended", "never approved" and "spent for this period" (#4355, #4352)', () => {
    expect(HAVEN_SKILL_MD).toContain(
      '`needs_approval` with no `allowances[]`\n' +
        '  rows and `budgetEndedAt` set means the budget ENDED on that date — waiting\n' +
        '  will not help, ask the owner to set a new one; with no rows and no\n' +
        '  `budgetEndedAt`, nobody approved a budget yet; with rows (all at remaining 0) the',
    )
  })

  it('carries the stale-tool-list reconnect rule with the in-flight carve-out (#3816)', () => {
    // The hosted surface is stateless: a client that loaded tools/list before
    // a deploy is never told the schema moved. The skill is the agent's own
    // notes — exactly where the field case wrote a permanent "schema
    // conflict" — so the rule here must point at the live schema, not freeze
    // a field list.
    expect(HAVEN_SKILL_MD).toContain('## Stale tool list')
    expect(HAVEN_SKILL_MD).toContain('contract_fingerprint')
    expect(HAVEN_SKILL_MD).toContain('server_version')
    expect(HAVEN_SKILL_MD).toMatch(/reconnect or restart\s+the session before continuing/)
    expect(HAVEN_SKILL_MD).toContain('never hand-build or reshape a payload')
    expect(HAVEN_SKILL_MD).toContain('signer skew, not a stale list')
    expect(HAVEN_SKILL_MD).toContain('keep its')
    expect(HAVEN_SKILL_MD).toContain('after reconnecting,')
    expect(HAVEN_SKILL_MD).toContain('resume through')
    expect(HAVEN_SKILL_MD).toContain('haven_resume_x402_payment')
    expect(HAVEN_SKILL_MD).toContain('Never pay again')
  })

  it('tells a later session what to do with client_update, in the runbook\'s own words', () => {
    // The runbook is read once at onboarding; the skill loads every session.
    // Without this, an agent past setup meets client_update with no instruction.
    expect(HAVEN_SKILL_MD).toContain(AGENT_CLIENT_UPDATE_SENTENCE)
    expect(HAVEN_AGENT_RUNBOOK_MD).toContain(AGENT_CLIENT_UPDATE_SENTENCE)
  })

  it('has valid skill frontmatter and the expected folder name', () => {
    expect(HAVEN_SKILL_MD.startsWith('---\nname: haven-pay\n')).toBe(true)
    expect(SKILL_FOLDER_NAME).toBe('haven-pay')
  })

  it('names the guided catalog-purchase flow as the primary MCP-merchant path (#1306)', () => {
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_discover_tools')
    expect(HAVEN_SKILL_MD).toContain('mcp__haven__haven_prepare_catalog_purchase')
    expect(HAVEN_SKILL_MD).toContain('catalog_id')
    // A cap is REQUIRED on this tool, unlike the manual-fallback tools.
    expect(HAVEN_SKILL_MD).toMatch(/cap is REQUIRED/)
    // #1351: the skill teaches the human-unit spelling as the default, and
    // still says what the atomic one means — an agent that reads only this
    // must not write max_amount "1" meaning one dollar.
    expect(HAVEN_SKILL_MD).toContain('max_amount_human')
    expect(HAVEN_SKILL_MD).toMatch(/max_amount_human.*"1".*1 USDC/s)
    expect(HAVEN_SKILL_MD).toMatch(/0\.000001 USDC/)
  })

  it('teaches read-only MCP quotes before an explicit capped purchase (#1397)', () => {
    expect(HAVEN_SKILL_MD).toMatch(/haven_quote_catalog_purchase[\s\S]*?informational only/i)
    expect(HAVEN_SKILL_MD).toMatch(/haven_quote_mcp_tool[\s\S]*?fresh quote/i)
    expect(HAVEN_SKILL_MD).toMatch(/never reserves a price/i)
  })

  it('keeps one Haven pair per task when several are configured (#3738)', () => {
    // (a) ask which agent, (b) the pair mapping, (c) identity by agent id.
    expect(HAVEN_SKILL_MD).toContain('**When more than one Haven pair is configured**')
    expect(HAVEN_SKILL_MD).toContain('ask before any payment tool')
    expect(HAVEN_SKILL_MD).toContain(
      '`haven-<slug>` with `haven-signer-<slug>`, bare `haven` with\n`haven-signer`, Codex `haven` with `haven_signer`',
    )
    expect(HAVEN_SKILL_MD).toContain('`haven_get_agent` returns `id` and `delegateAddress`')
    expect(HAVEN_SKILL_MD).toContain('compare the delegate address alone when a signer has no recorded\nagent id')
  })

  it('tells the agent to follow the response guidance fields first (#1308)', () => {
    expect(HAVEN_SKILL_MD).toContain('next_action')
    expect(HAVEN_SKILL_MD).toContain('next_tool')
    expect(HAVEN_SKILL_MD).toContain('next_arguments')
    expect(HAVEN_SKILL_MD).toMatch(/follow those fields first/i)
    expect(HAVEN_SKILL_MD).toContain('safe_to_continue')
  })

  it('says only the hosted quote checks the remaining budget; the local quote checks only a stated price (#4345)', () => {
    expect(HAVEN_SKILL_MD).toContain(
      "- **If the quote says stop, stop.** The hosted quote checks the agent's\n" +
        '  remaining budget at quote time, and it can check a price you state\n' +
        '  (`expected_amount`). On the local runtime (`@haven_ai/mcp`) the quote\n' +
        '  checks only a price you state; the budget is checked when you pay.\n',
    )
  })

  it('names the not-compared state among the reasons a quote stops (#4830)', () => {
    // A stated price nobody compared must never read as a match: the skill
    // names the field and the cause-following step beside the two decided
    // stops, so an agent that meets it does not pay on an unchecked price.
    expect(HAVEN_SKILL_MD).toContain('price_comparison_made: false')
    expect(HAVEN_SKILL_MD).toContain('the price could not be compared at')
    expect(HAVEN_SKILL_MD).toContain('re-quote once')
  })

  it('signs and settles by payment_id only, never a bare merchant_url/tool_name pass', () => {
    // Signing: payment_id + payment_required only; typed_data is never relayed
    // by the agent on the preferred path.
    expect(HAVEN_SKILL_MD).toMatch(/payment_id[\s\S]*?payment_required[\s\S]*?ONLY/)
    expect(HAVEN_SKILL_MD).toContain('never relay')
    // Settling: payment_id + signature + payment_header only; merchant_url /
    // tool_name are the explicit version-skew fallback, both or none.
    expect(HAVEN_SKILL_MD).toMatch(/payment_id[\s\S]*?signature[\s\S]*?payment_header[\s\S]*?ONLY/)
    expect(HAVEN_SKILL_MD).toMatch(/both or\s+none/)
  })

  // #3423 item 5: the catalog-path Signing/Settle prose used to describe only
  // the EIP-3009 shape. erc7710 (chosen per merchant, not a blanket default)
  // signs with haven_sign and settles with NO payment_header; EIP-3009 signs
  // with haven_sign_x402 and settles WITH payment_header. Both must be named.
  it('describes both settlement shapes in the catalog Signing/Settle paragraphs (#3423)', () => {
    const settle = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('**Settle:**'),
      HAVEN_SKILL_MD.indexOf('Step-by-step alternative'),
    )
    expect(settle).toMatch(/erc7710[\s\S]*?no\s+`payment_header`/i)
    expect(settle).toMatch(/EIP-3009[\s\S]*?payment_header/)
    expect(settle).not.toMatch(/live default/i)

    const signing = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('**Signing:**'),
      HAVEN_SKILL_MD.indexOf('**Settle:**'),
    )
    expect(signing).toContain('mcp__haven-signer__haven_sign`')
    expect(signing).toContain('mcp__haven-signer__haven_sign_x402')
    expect(signing).toMatch(/chosen per merchant/i)
  })

  // #3423 review round 1 (F4-2): a paragraph-scoped assertion for the
  // catalog step-4 sentence that hands an http row off to haven_quote_x402.
  it('names haven_quote_x402 for a plain-HTTP catalog row in the catalog-purchase step 4 paragraph (#3423)', () => {
    const step4 = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('4. Then FOLLOW THE RESPONSE'),
      HAVEN_SKILL_MD.indexOf('**Signing:**'),
    )
    expect(step4).toMatch(/plain-HTTP x402 paywall[\s\S]*?haven_quote_x402/)
    // #5252: the handoff carries the row's whole declared call, not the URL alone.
    expect(step4).toMatch(/with the call the\s+row declares \(`url`, and `method`, `headers` and `body` when it has\s+them\)/)
    expect(step4).toMatch(/degraded or has no tool name[\s\S]*?haven_pay_mcp_tool/)
  })

  // #3423 review round 1 (D3): erc7710 requires BOTH the merchant advertising
  // it AND the account being on the delegation rail — an erc7710-only
  // merchant against a non-delegation account REFUSES, it does not silently
  // fall back to EIP-3009 (see requireSettleableSelection / cap-price.ts).
  it('states erc7710 needs the delegation rail too, and that a non-delegation account refuses rather than falling back (#3423 D3)', () => {
    const signing = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('**Signing:**'),
      HAVEN_SKILL_MD.indexOf('**Settle:**'),
    )
    expect(signing).toMatch(/erc7710[\s\S]*?delegation rail/i)
    expect(signing).toMatch(/NOT on the\s+delegation rail is\s+refused/i)
    expect(signing).toContain('does not fall back to EIP-3009')
  })

  // #5205: the preference is decided among the merchant's options on the
  // account's network. A 402 can offer several networks, and the rule as it
  // was written read as if another network's erc7710 entry could be chosen.
  it('states the scheme is chosen among the options on the account\'s network (#5205)', () => {
    const signing = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('**Signing:**'),
      HAVEN_SKILL_MD.indexOf('**Settle:**'),
    )
    expect(signing).toMatch(/erc7710"\\?`? on your account's\s+network AND your account is on the delegation rail/)
    expect(signing).toMatch(/options on your account's network only/)
  })

  // #3423 review round 2 (N1): "used when the merchant does not advertise
  // erc7710" was too narrow — `selectX402SettlementScheme` also picks
  // EIP-3009 for a merchant that advertises BOTH, when the account is off
  // the delegation rail (delegationRail is checked first; the standard
  // fallback runs whenever no erc7710 selection was made, not only when none
  // was offered). The corrected sentence says "used otherwise, whenever the
  // merchant offers a standard entry" instead of naming just one condition.
  it('does not narrow EIP-3009 to "merchant does not advertise erc7710" — it is the otherwise case (#3423 N1)', () => {
    const signing = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('**Signing:**'),
      HAVEN_SKILL_MD.indexOf('**Settle:**'),
    )
    expect(signing).toMatch(/EIP-3009[\s\S]*?used otherwise[\s\S]*?standard entry/i)
    expect(signing).not.toMatch(/used when the merchant does not advertise/i)
  })

  // #3423 review round 1 (D4): `settled: false` means something different per
  // scheme — EIP-3009 has a funding leg that can fail to confirm; erc7710 has
  // none, so `settled: false` there means unverified settlement, not funding.
  it('distinguishes what settled: false means per scheme in the Settle paragraph (#3423 D4)', () => {
    const settle = HAVEN_SKILL_MD.slice(
      HAVEN_SKILL_MD.indexOf('**Settle:**'),
      HAVEN_SKILL_MD.indexOf('Step-by-step alternative'),
    )
    expect(settle).toMatch(/EIP-3009[\s\S]*?settled: false[\s\S]*?funding has not confirmed/)
    expect(settle).toMatch(/erc7710[\s\S]*?settlement is not yet verified/)
    expect(settle).toMatch(/do not re-pay/)
  })

  it('never tells the agent to pass haven_complete_mcp_tool a `payment_required` (#2353)', () => {
    // The tool has never declared `payment_required`; since #1307 the 402 is
    // read from the stored record by payment_id. This skill told agents to
    // pass it anyway, the hosted server silently stripped it, and the call
    // succeeded — so the agent believed it had pinned the 402 it quoted.
    //
    // A blanket `not.toContain('payment_required')` is NOT available here:
    // the signer paragraph above legitimately names the field (the signer
    // fetches it, and an older backend needs it re-sent), and
    // `haven_pay_x402_quote` really does declare it. So this guards the one
    // sentence that was wrong, by the shape that made it wrong — an
    // imperative to PASS the field — rather than by the field's mere
    // presence.
    const complete = HAVEN_SKILL_MD.slice(HAVEN_SKILL_MD.indexOf('haven_complete_mcp_tool'))
    expect(complete).not.toMatch(/Pass\s+`payment_required`/)
    // And it says what to send instead, with the reason, so a future edit
    // that deletes the correction is visible rather than merely silent.
    expect(complete).toMatch(/does not take\s+`payment_required`/)
    expect(complete).toMatch(/`payment_id`\s+and the signer's\s+`payment_header`\s+ONLY/)
  })

  it('names the declared `to` field for haven_pay, not `recipient` (#2393)', () => {
    // The hosted haven_pay schema (packages/mcp-server/src/tools/contracts.ts,
    // re-exported by tools.ts) declares
    // `token`, `amount`, `to` and `idempotency_key`. `recipient` is
    // haven_send's spelling. This skill told agents to send `recipient` to
    // haven_pay, which the server refuses (`to` is required) — shipped
    // guidance mis-naming a field on a money-path tool. Same defect class as
    // #2353, pinned the same way: guard the specific shape that was wrong,
    // not the field's mere presence (the word `recipient` is still correct
    // elsewhere in the skill, e.g. the decline paragraph).
    // The corrected sentence names the declared field:
    expect(HAVEN_SKILL_MD).toMatch(/haven_pay` with\s*\n?`to`/)
    // The old wrong shape (haven_pay with recipient) is gone:
    expect(HAVEN_SKILL_MD).not.toMatch(/haven_pay` with\s*\n?recipient/)
  })

  it('distinguishes stop-and-sweep from verify-then-sweep (#1300 mutation guard)', () => {
    expect(HAVEN_SKILL_MD).toContain('MERCHANT_UNRESPONSIVE_AFTER_FUNDING')
    expect(HAVEN_SKILL_MD).toContain('Stop-and-sweep')
    expect(HAVEN_SKILL_MD).toContain('Verify-then-sweep')
    expect(HAVEN_SKILL_MD).toContain('NOT proof of rejection')
    expect(HAVEN_SKILL_MD).toContain('ONCE')
    expect(HAVEN_SKILL_MD).toMatch(/only sweep|sweep only/i)
  })

  it('reports post-purchase results from agent_summary and remaining allowance, no extra calls (#1310)', () => {
    expect(HAVEN_SKILL_MD).toContain('agent_summary')
    expect(HAVEN_SKILL_MD).toContain('purchase_summary')
    expect(HAVEN_SKILL_MD).toMatch(/result[\s\S]*never use[\s\S]*whether[\s\S]*paid/i)
    expect(HAVEN_SKILL_MD).toMatch(/remaining post-purchase allowance/)
    expect(HAVEN_SKILL_MD).toMatch(/Do not\s+call[\s\S]*?again just to\s+report/)
  })

  // #1332: the body derivation is a regex over the canonical string; these pin
  // the invariants that make it safe, LOUDLY at the source. If a future edit
  // reformats the front matter so the strip stops matching, the first
  // assertion fails here rather than the Codex AGENTS.md write silently
  // carrying raw YAML as prose; if the front matter ever grows a block scalar
  // containing a literal `---` line, the truncated match leaks front-matter
  // fragments and the starts-with assertion fails.
  it('HAVEN_SKILL_BODY_MD is the canonical skill minus exactly the front matter (#1332)', () => {
    expect(HAVEN_SKILL_BODY_MD).not.toBe(HAVEN_SKILL_MD) // the strip DID something
    expect(HAVEN_SKILL_MD.endsWith(HAVEN_SKILL_BODY_MD)).toBe(true) // a pure prefix removal
    expect(HAVEN_SKILL_BODY_MD.startsWith('# Haven: pay from a Haven wallet')).toBe(true)
    expect(HAVEN_SKILL_BODY_MD).not.toContain('name: haven-pay')
    expect(HAVEN_SKILL_BODY_MD).not.toMatch(/^---/m) // no front-matter fragments leaked
  })
})

/**
 * The onboarding section (#2537, D2).
 *
 * The skill triggers on "pay" and on a 402 and assumes the agent is already
 * connected. An agent asked to *set Haven up* had no guidance at all, and the
 * failure that produces is specific rather than vague: it reaches for a
 * payment tool, because those are the only tools it has. Hence the section,
 * and hence the first assertion below — the sentence that says the tools
 * cannot do this is the one doing the work.
 */
describe('onboarding and setup section (#2537)', () => {
  const section = HAVEN_SKILL_MD.slice(
    HAVEN_SKILL_MD.indexOf('## Onboarding and setup'),
    HAVEN_SKILL_MD.indexOf('## Identity and budget'),
  )

  it('exists, and is reachable — the front matter names the setup trigger too', () => {
    expect(section.length).toBeGreaterThan(500)
    // A section a runtime never loads is not guidance. The description is what
    // decides whether this skill is in context when the user says "set Haven
    // up", and it used to name only paying.
    const frontMatter = HAVEN_SKILL_MD.slice(0, HAVEN_SKILL_MD.indexOf('\n---\n', 4))
    expect(frontMatter).toMatch(/create a Haven account, create an agent, or connect one/)
    // #3735: the same rule for the payment-URL hand-off, which starts before
    // any 402 is seen.
    expect(frontMatter).toMatch(/hits an HTTP 402 \(x402\) paywall, or another tool returns an x402 payment URL/)
  })

  it('says the payment tools cannot create authority', () => {
    expect(section).toContain('None of the tools below creates authority')
    expect(section).toMatch(/opens an account, mints a\s+credential, or approves a budget/)
  })

  it('quotes the shared rule sentences VERBATIM rather than restating them', () => {
    // The epic's rule: a sentence on more than one surface has one home. These
    // four also reach the agent through the backend setup prompt and the
    // /for-agents.md runbook. Comparing against the imported constant is what
    // makes a retyped near-copy fail — a `toContain('relay the approval')`
    // would pass on a paraphrase, which is the drift this is here to stop.
    for (const sentence of [
      AGENT_APPROVAL_RELAY_JSON_SENTENCE,
      AGENT_COMMAND_MODIFICATION_SENTENCE,
      AGENT_WIRING_COLLISION_RELAY_SENTENCE,
      AGENT_SECRET_HYGIENE_SENTENCE,
    ]) {
      expect(section).toContain(sentence)
    }
  })

  it('resolves the two referents BEFORE the sentences that need them', () => {
    // They are written in the user's voice for a prompt that has the connector
    // command printed directly above them. Neither is true here: the reader is
    // the agent, and this file prints no command. Both are named rather than
    // left to inference, the same way the runbook names the first.
    expect(section).toContain('"me" and "I" below are your user, never')
    expect(section).toMatch(/"the command above" is that connector command, not anything printed\s*\n?in this file/)
    // ORDER, not just presence — and this is the assertion, not the two above.
    // The first draft put the gloss after the bullets, so an agent reading
    // top-to-bottom met `relay ... to me` before it learned whose "me" that
    // was, on the one instruction this section calls highest-priority. Both
    // review passes found it independently. A future edit that moves the
    // paragraph back below the list fails here rather than shipping.
    expect(section.indexOf('below are your user')).toBeLessThan(
      section.indexOf(AGENT_APPROVAL_RELAY_JSON_SENTENCE),
    )
  })

  it('names only commands that exist, and describes funding as the human step', () => {
    expect(section).toContain('haven login')
    expect(section).toContain('haven agents connect')
    // `haven wallets funding` was B4/#2534 — open with no PR when this section
    // was drafted, so the section described funding as the human step it is
    // and this assertion pinned the omission, with a note to flip it when B4
    // landed. **B4 landed as PR #2589 while this branch was open**, so it is
    // flipped: the command is named, verified against `commands.ts:186` and
    // `args.ts:132` on the rebased branch rather than on the strength of the
    // merge notification.
    expect(section).toContain('haven wallets funding')
    // What did NOT change is the boundary. The command composes the message;
    // it does not move money. An agent that read "there is a funding command"
    // as "I can fund it" would be wrong in the most expensive direction, so
    // the sentence says which half is still the human's.
    expect(section).toContain('you cannot send the money')
    expect(section).toMatch(/that transfer is\s+theirs/)
    // #2591: the chain comes from the command, never from an assumption. The
    // cold run of 2026-09-06 flagged "USDC on Base" on a Base Sepolia
    // deployment as the one place a user could send real money to the wrong
    // place; this section must not reintroduce a hard-coded chain.
    expect(section).toContain('Read the chain from there rather')
    expect(section).not.toMatch(/USDC to it on Base\b/)
  })

  it('keeps the four human-only steps whole', () => {
    // Dropping one leaves the user stuck at exactly that step with an agent
    // that believes it is finished — the same failure the runbook's own
    // four-of-six assertion guards.
    expect(section).toContain("Four steps are your user's, and each one needs a human")
    for (const step of [
      'create the account',
      'fund the wallet',
      "approve every agent's budget",
      'rotate a\ncredential',
    ]) {
      expect(section).toContain(step)
    }
  })

  it('never suggests the agent supplies the account credentials', () => {
    // Standing owner constraint (2026-09-04), asserted on every surface that
    // addresses an agent about onboarding.
    expect(section).not.toMatch(/enter (?:their|the user's) password/i)
    expect(section).toContain('you never see or ask for their password')
    // Positive control: the same matcher family finds what IS there, so the
    // negative above is a fact about the text and not about the regex.
    expect(section).toMatch(/ask for their password/i)
  })

  it('describes the login session as scoped, and names what it cannot do', () => {
    // `owner_cli` is an allow-list (packages/backend/src/middleware/owner-cli.ts).
    // An agent that believes the session is its user's full authority will
    // promise things it cannot deliver; rotate-key in particular was
    // allow-listed briefly and removed by the owner on 2026-09-05.
    expect(section).toContain('allow-list')
    expect(section).toMatch(/cannot approve a\s+budget, rotate a key, change a signer or move money/)
  })
})

describe('plain-HTTP settlement report (#3475)', () => {
  it("tells the agent to hand the merchant's PAYMENT-RESPONSE to haven_report_x402_outcome as payment_response (#3764)", () => {
    const start = HAVEN_SKILL_MD.indexOf('**Direct transfer / non-MCP paywall:**')
    const end = HAVEN_SKILL_MD.indexOf('**Catalog tool arguments:**')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const paragraph = HAVEN_SKILL_MD.slice(start, end)
    // #3727 folded the settlement into the outcome report: the raw header rides
    // `payment_response` on the SAME call — not a second tool.
    expect(paragraph).toContain('PAYMENT-RESPONSE')
    expect(paragraph).toContain('payment_response')
    expect(paragraph).toContain('mcp__haven__haven_report_x402_outcome')
    expect(paragraph).toContain('SAME')
    // The standalone evidence tool is named ONLY as the answer-driven remedy.
    expect(paragraph).toContain('mcp__haven__haven_report_settlement_evidence')
    expect(paragraph).toMatch(/haven_report_settlement_evidence[^.]*only when the outcome answer/)
  })
})

describe('x402 payment URL handed back by another tool (#3735)', () => {
  // Sliced the #3475 way: the new paragraph's own heading up to the next
  // heading the #3475 test also anchors on, so each assertion is about THIS
  // paragraph and not a sentence elsewhere in the skill.
  const start = HAVEN_SKILL_MD.indexOf('**An x402 payment URL handed back by another tool:**')
  const end = HAVEN_SKILL_MD.indexOf('**Catalog tool arguments:**')
  const paragraph = HAVEN_SKILL_MD.slice(start, end)

  it('sits between the non-MCP paywall paragraph and the catalog arguments heading', () => {
    const directTransfer = HAVEN_SKILL_MD.indexOf('**Direct transfer / non-MCP paywall:**')
    expect(directTransfer).toBeGreaterThan(-1)
    expect(start).toBeGreaterThan(directTransfer)
    expect(end).toBeGreaterThan(start)
  })

  it('quotes the exact request: url, method, headers, and body as a JSON string', () => {
    expect(paragraph).toContain('mcp__haven__haven_quote_x402')
    for (const field of ['`url`', '`method`', '`headers`', '`body`']) expect(paragraph).toContain(field)
    expect(paragraph).toMatch(/`body` is a JSON \*\*string\*\*, not an object/)
  })

  it('always sends Content-Type: application/json on a JSON POST quote', () => {
    expect(paragraph).toContain('headers: {"Content-Type": "application/json"}')
    expect(paragraph).toMatch(/On a JSON POST always pass/)
  })

  it('tells a local-runtime agent that haven_pay_x402 does the round trip itself', () => {
    // The local runtime's haven_pay_x402_quote takes a `quote` object, not
    // `payment_required`, and replays the request itself; the hosted-only
    // bullets must not read as instructions there.
    expect(paragraph).toMatch(/On the local runtime\*\* \(`@haven_ai\/mcp`\), `haven_pay_x402` with that\s+same `url`, `method`, `headers` and `body` probes, pays and retries/)
    // #3739: three hosted bullets now — pay from the request, the paid retry, and the payment_required fallback.
    expect(paragraph).toMatch(/the next three points are for the hosted tools/)
  })

  it('#3739: the hosted pay takes the quote\'s next_arguments, so the challenge is never copied', () => {
    expect(paragraph).toMatch(/\*\*Pay from the request\.\*\*/)
    expect(paragraph).toMatch(/the quote result's `next_arguments`/)
    expect(paragraph).toMatch(/no `payment_required`/)
    expect(paragraph).toMatch(/the challenge never passes through you/)
  })

  it('says the paid retry repeats the method, body and Content-Type, with the payment header', () => {
    expect(paragraph).toMatch(/the same\s+method, body and `Content-Type` to `retry_url`/)
    expect(paragraph).toContain('`PAYMENT-SIGNATURE`')
    expect(paragraph).toContain('`X-PAYMENT`')
  })

  it('hands payment_required over verbatim, and says why', () => {
    // Worded "copy … verbatim", not "pass …": the #2353 guard above refuses an
    // imperative to PASS `payment_required` anywhere after
    // haven_complete_mcp_tool, and this paragraph is about a different tool.
    // #3739: it is now the fallback mode, after "Pay from the request".
    expect(paragraph).toMatch(/If you pass `payment_required` instead, copy it verbatim/)
    expect(paragraph).toMatch(/to `mcp__haven__haven_pay_x402_quote`\s+exactly as returned/)
    expect(paragraph).toMatch(/never retyped, trimmed or "corrected"/)
    expect(paragraph).toContain('`extensions`')
  })

  it('prefers the x402 URL over a deposit address, with the reasons, and without a false binding claim', () => {
    expect(paragraph).toMatch(/Prefer the x402 URL over the deposit address or web link/)
    expect(paragraph).toContain("merchant's own machine-readable challenge")
    expect(paragraph).toMatch(/merchant's own\s+reference \(the invoice id\)/)
    expect(paragraph).toContain('settlement evidence')
    expect(paragraph).toMatch(/bound\s+to its payee and amount on-chain too/)
  })

  it('pays exactly one route and never falls back to the deposit address', () => {
    expect(paragraph).toMatch(/Pay exactly one route, and never fall back silently/)
    expect(paragraph).toMatch(/do not then pay the deposit address/)
    expect(paragraph).toContain('mcp__haven__haven_sweep_delegate')
    expect(paragraph).toMatch(/budget pinned to one recipient/)
  })

  it("checks delivery in the merchant's own tool, with any merchant named only as an example", () => {
    expect(paragraph).toMatch(/Check delivery in the merchant's own tool/)
    // No merchant is named as the case; an example is labelled as one.
    expect(paragraph).not.toMatch(/bitrefill/i)
    expect(paragraph).toMatch(/own tool\*\* after paying \(a get-invoice\s+tool, say\)/)
  })

  it('is reachable — the front matter names the hand-off case beside the 402 trigger', () => {
    const frontMatter = HAVEN_SKILL_MD.slice(0, HAVEN_SKILL_MD.indexOf('\n---\n', 4))
    expect(frontMatter).toMatch(/hits an HTTP 402 \(x402\) paywall, or another tool returns an x402 payment URL/)
  })
})

describe('leaked-credential guidance (#3722)', () => {
  const start = HAVEN_SKILL_MD.indexOf('## If the credential may have leaked')
  const section = HAVEN_SKILL_MD.slice(start).replace(/\s+/g, ' ')

  it('exists, and names the owner-ruled remedies by their real control names', () => {
    expect(start).toBeGreaterThan(-1)
    expect(section).toContain('choose Replace signing key: the old budget is revoked on-chain and a new one is issued')
    expect(section).toContain('use Stop budget on the agent\'s budget, or Remove agent… to end every budget')
    expect(section).toContain('Pausing only blocks payments through Haven; the budget stays live on-chain.')
  })

  it('discloses that ending the budget does not recover agent-wallet funds', () => {
    expect(section).toContain('also controls any funds already in the agent wallet, and ending the budget does not recover them')
  })

  it('never offers pause or revoke as the remedy anywhere in the skill', () => {
    expect(HAVEN_SKILL_MD).not.toMatch(/pause or revoke/i)
    expect(HAVEN_SKILL_MD).not.toMatch(/^## Revoke$/m)
  })
})

describe('#3774: the step after the merchant retry is split by scheme', () => {
  it('eip3009 reports the outcome; erc7710 records settlement evidence, and says the outcome report does not apply', () => {
    expect(HAVEN_SKILL_MD).toMatch(/\*\*EIP-3009\*\* scheme[\s\S]*?mcp__haven__haven_report_x402_outcome/)
    expect(HAVEN_SKILL_MD).toMatch(/\*\*erc7710\*\* scheme[\s\S]*?mcp__haven__haven_report_settlement_evidence/)
    expect(HAVEN_SKILL_MD).toMatch(/`mcp__haven__haven_report_x402_outcome`\s+does not apply on erc7710/)
    expect(HAVEN_SKILL_MD).toMatch(/do not re-quote at once/)
  })
})

describe('#4469: the delivery-verdict guidance claims only what ships', () => {
  // The receipt read carries the verdict (haven_list_receipts / haven_get_receipt
  // after #4469), but NO owner surface reads it: no file under
  // packages/frontend/src reads delivery_quality/deliveryQuality other than this
  // skill text. So the sentence must not say the owner sees it. Pinned WHOLE,
  // not only by the frontend↔SDK parity assertion, so a reword on both copies
  // still has to pass this.
  it('pins the whole sentence, and never claims the owner reads the verdict', () => {
    expect(HAVEN_SKILL_MD).toContain(
      'A re-report replaces your\nearlier verdict; the receipt then carries it beside the payment, so a junk\ndelivery does not read as a success.',
    )
    expect(HAVEN_SKILL_MD).not.toContain('the owner does not read a junk delivery as a success')
  })
})

describe('#3778: the relay rule for delivered codes and credentials', () => {
  // Sliced the #3735 way: the section's own heading up to the next heading,
  // so every assertion is about THIS section and not a phrase elsewhere.
  const start = HAVEN_SKILL_MD.indexOf('### Relay a delivered code or credential to the owner — immediately, verbatim')
  const end = HAVEN_SKILL_MD.indexOf('## If the credential may have leaked')
  const section = HAVEN_SKILL_MD.slice(start, end)

  it('has its own section between the outcome-report guidance and the leak guidance', () => {
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
  })

  it('pins the relay rule: immediate, verbatim and complete, never paraphrased or withheld', () => {
    expect(section).toContain('### Relay a delivered code or credential to the owner — immediately, verbatim')
    expect(section).toContain('relay it to the user\nin your next message, verbatim and complete')
    expect(section).toContain('Never paraphrase, truncate,\nsummarize or withhold it')
    expect(section).toMatch(/a code relayed "later" is a code the session may lose/)
  })

  it('pins the delivery_reference NON-SECRET pointer rule and its refusal signal', () => {
    expect(section).toContain('Haven deliberately does not store it.')
    expect(section).toContain('Report only the NON-SECRET pointer with')
    expect(section).toContain('delivery_reference — merchant, product, value, order id')
    expect(section).toMatch(/A value shaped like a code, token or key is refused there/)
    expect(section).toMatch(/its only safe path is\nto the owner/)
  })

  it('pins the Bitrefill SIWX recovery line', () => {
    expect(section).toContain('the\ndocumented recovery is a SIWX sign-in on bitrefill.com from the same wallet\nthat paid, or a Bitrefill support ticket quoting the invoice id.')
  })
})

describe('SIWX sign-in-first guidance for multi-call flows (#3838)', () => {
  // Sliced the #3475 way: the paragraph's own opening line up to the next
  // paragraph, so each assertion is about THIS paragraph and not a sentence
  // elsewhere in the skill.
  const start = HAVEN_SKILL_MD.indexOf('Sign in BEFORE a multi-call flow:')
  const end = HAVEN_SKILL_MD.indexOf('On THIS path Haven never sends the')
  const paragraph = HAVEN_SKILL_MD.slice(start, end)

  it('instructs signing in before the first paid call — not only reactively on a 402', () => {
    // Fails on the old reactive wording as the only trigger: "If the 402
    // carries a sign-in-with-x extension, call ..." fires only AFTER a paid
    // 402 and never tells an agent about to make several calls to sign in
    // first. It equally fails if this paragraph is deleted.
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
  })

  it('covers merchants that document or offer a session, and reuses it for the waived calls', () => {
    expect(paragraph).toMatch(/documents or offers a\nsign-in session/)
    expect(paragraph).toMatch(/waives the merchant's micro-fees/)
    expect(paragraph).toContain('make every now-free call')
    expect(paragraph).toContain('pay only where the merchant still')
    expect(paragraph).toContain('`invoice/pay`')
  })

  it('sends the free session calls from the agent itself, never through the quote tools', () => {
    expect(paragraph).toContain('YOURSELF with the `SIGN-IN-WITH-X` header set')
    expect(paragraph).toContain('never pass a merchant\nsession token to `mcp__haven__haven_quote_x402` or')
    expect(paragraph).toContain('`mcp__haven__haven_pay_x402_quote` (their unpaid probe refuses a 200 with')
    expect(paragraph).toContain('X402_PROBE_NOT_PAYMENT_REQUIRED')
  })

  it('keeps the redirect safety rules in meaning', () => {
    expect(paragraph).toContain('Sign at the FINAL URL after redirects')
    expect(paragraph).toMatch(/never forward\n`SIGN-IN-WITH-X` or a session token across a redirect/)
  })

  it('pins the fallback: an old signer or a refused sign-in pays each call normally', () => {
    expect(paragraph).toContain('tools/list has no `haven_sign_siwx` (a signer older than 0.9.0-alpha.0)')
    expect(paragraph).toMatch(/or the sign-in is refused, pay each call normally instead\./)
  })
})

/**
 * #4721 (epic #4718): the passport guidance on `haven_get_agent`. Pinned as
 * whole sentences — a polarity flip ("always present verifyUrl as proof")
 * would otherwise keep every keyword in place.
 */
describe('passport guidance (#4721)', () => {
  const flat = HAVEN_SKILL_MD.replace(/\s+/g, ' ')
  it('tells the agent to hand the UID and chain id to a merchant that asks', () => {
    expect(flat).toContain(
      'Give those two fields to a merchant that asks for them; never present `verifyUrl` as proof, because a merchant checks the UID against a Haven verifier it already trusts.',
    )
  })
  it('says what presenting the UID discloses (#4721 spec review)', () => {
    expect(flat).toContain(
      'Presenting the UID lets anyone link your delegate address to your treasury on EAS, so give it only to a merchant that asks.',
    )
  })
  it('never lets the agent call a passport "verified"', () => {
    expect(flat).toContain('A passport says the agent is governed and revocable — never call it "verified".')
  })
})
