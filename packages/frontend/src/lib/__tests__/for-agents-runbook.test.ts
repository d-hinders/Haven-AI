import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
// Canonical runbook lives in the SDK source. The frontend serves it as a static
// file in `public/` and keeps zero @haven_ai/* runtime dependencies (standalone
// Vercel deploys), so the parity is asserted here against the SDK source via a
// relative path — exactly as agent-skill-bundle.test.ts does for the skill.
import {
  HAVEN_AGENT_RUNBOOK_MD,
  AGENT_APPROVAL_RELAY_JSON_SENTENCE,
  AGENT_APPROVAL_RELAY_PROSE_SENTENCE,
  AGENT_COMMAND_MODIFICATION_SENTENCE,
  AGENT_JSON_MODE_SENTENCE,
  AGENT_SECRET_HYGIENE_SENTENCE,
} from '../../../../sdk/src/agent-guidance'
import { buildManifestFrom } from '../capability-manifest'
import { PUBLIC_SURFACES } from '@/lib/discovery-surfaces'

/**
 * Guard for the agent onboarding runbook served at `/for-agents.md` (#2523).
 *
 * The file an agent fetches is a static artifact; the string it must equal is
 * SDK source that the backend's setup prompt also reads from. Nothing in a
 * build regenerates the file, so this test is the mechanism that keeps the two
 * from drifting — the same arrangement as the skill (#2334's lesson: a copy no
 * instrument compares is a copy that will differ).
 */

const PUBLIC_DIR = join(__dirname, '../../../public')
const served = readFileSync(join(PUBLIC_DIR, 'for-agents.md'), 'utf8')

describe('/for-agents.md (#2523)', () => {
  it('is byte-for-byte the canonical SDK runbook', () => {
    expect(served).toBe(HAVEN_AGENT_RUNBOOK_MD)
  })

  it('stays small enough for an agent to read cheaply', () => {
    // The issue's budget is ~6 KB: this page is fetched mid-task by a model
    // paying for every token of it. A regression here is prose creep, so the
    // ceiling is stated rather than left to judgement. It sits at 7000 rather
    // than 6144 because the first cold read of the draft (recorded in the PR)
    // came back with five things it could not answer from the page — where
    // `haven_get_agent` comes from, how to run `--doctor` without breaking the
    // command-modification rule, whose voice the imported bullets speak in, where the
    // setup id comes from, and whether the user needs gas as well as USDC.
    // Answering those cost ~480 bytes and is the whole point of the page.
    // It moved again for the approval hand-off: saying what is actually true
    // about the connector's outcome takes more words than naming a link that
    // does not exist (haven-reviewer, blocking @ 1ba1b920).
    //
    // 7400 → 7800 for #2528 (the page is 7781 bytes at this commit), and the
    // two things NOT done to avoid it are the
    // reason the number is defensible. `approval.url` made the hand-off
    // conditional, so the page now has to carry BOTH branches — the link and
    // the tab — plus the rule that an agent may relay a link but never build
    // one. That is ~230 bytes of contract, not prose creep. Trimmed first:
    // the step-5 script went from two blockquotes back to one with the
    // alternative in brackets (~110 bytes), and
    // `AGENT_WIRING_COLLISION_RELAY_SENTENCE` was kept OUT of this page's
    // rule list and left in the setup prompt alone (~440 bytes), on the
    // reasoning recorded above that export.
    //
    // 7800 -> 8100 for #2526 (the page is 8289 bytes at this commit). The
    // device-code login is the one addition this page's own premise demands:
    // step 1 tells an agent it must not have the user's password, and until
    // now the page offered no alternative to asking for one. The 257 bytes buy
    // the existence of `haven login`, that the human approves it in a browser,
    // and its scope in both directions, key rotation included on the CANNOT
    // side — `rotate-key` was briefly allow-listed and the owner removed it on
    // 2026-09-05, so all three copies of this runbook say the same thing the
    // approval screen does.
    //
    // 8100 -> 8400 for #2527 (the page is 8289 bytes at this commit). Step 3
    // told an agent to wait for its human to build the setup in a dashboard;
    // with a CLI session it can now do that step itself, and a runbook that
    // does not say so sends the agent back to a browser it does not need. The
    // 226 bytes buy the command, its four required flags and `--run`.
    // Deliberately NOT added: the refusal contract and the `--status`/`--wait`
    // shapes, which live in the CLI README where someone debugging a run is
    // already looking. Deliberately NOT added, and the reason
    // the number stays this small: the full hand-off script (~600 bytes), on
    // the grounds that the CLI prints its own code and link, so an agent that
    // knows the command exists does not need this page to compose the message.
    //
    // 8400 -> 8600 for #2534 (the page is 8527 bytes at this commit). Two
    // additions, both the command's own publicity: step 2 names
    // `haven wallets funding`, and the funding hand-off offers to paste what
    // it prints — the same facts the endpoint and the dashboard card serve,
    // from one source. The shape/amount/explorer stay in the command's own
    // output on purpose; this page names the command, it does not re-teach it.
    //
    // 8600 -> 9200 for #2591 (the page is 9102 bytes at this commit). The cold
    // run of 2026-09-06 escalated the funding step to its user rather than
    // acting on it, and was right to: this page said "USDC on Base" while the
    // deployment it was fetched from reports Base Sepolia. That is the one
    // step where a confused human sends real money somewhere irreversible, and
    // a static file served from every deployment cannot name a chain — so it
    // now names the SOURCE of the chain instead and tells the agent not to
    // assume one. The second 100-odd bytes buy the `--api` flag: the CLI
    // defaults to localhost, no agent-facing surface said so, and the same run
    // reported that an agent following the prose path alone fails silently
    // against a host that is not Haven.
    //
    // 9200 -> 9900 for #2539 (the page is 9785 bytes at this commit). The
    // issue's own acceptance criterion names this page as a place the budget
    // grant/revoke commands must be named: the whole epic is "later budget
    // changes are dashboard-only", and a runbook that stops at the first
    // budget leaves the agent describing clicks again. The ~680 bytes buy the
    // two commands, where the revoke hash comes from, and the one sentence
    // that keeps the page's own rule intact — the CLI constructs and hands
    // off; the human still signs, every time. Deliberately NOT added: the
    // flag-by-flag reference and the refusal shapes (CLI README's job, same
    // split #2527 recorded).
    //
    // #2619 moved the page to 9810 bytes (the "At funding" script names the
    // funding card's page, `<host>/dashboard`, instead of "the dashboard") —
    // under the ceiling, so the bound was unchanged.
    //
    // 9900 -> 10100 for #2618 (the page is 10059 bytes at this commit). The
    // step-1 sentence now names the non-blocking login sequence — under
    // `--json`, pass `--no-wait` and finish with `haven login --poll
    // <device_code>` — because the cold run it fixes hung its whole turn on
    // the ten-minute poll, then killed the process and lost the code. The
    // ~250 bytes buy the way to run the flow an agent can actually keep.
    //
    // 9900 -> 10100 for #2617 (the page is 9976 bytes at this commit, on top
    // of #2619's rewording). Step 1 told an agent to run a bare
    // `npx @haven_ai/cli`, which resolves to the `latest` dist-tag — whatever
    // that happens to be, deployment by deployment — while the connector
    // command was already tagged. The ~166 bytes name the channel
    // (`@<channel>`, the connector's own placeholder) and say where the tag
    // comes from: `/.well-known/haven.json` (`packages.cli.channel`), never a
    // tag the agent picks. Deliberately NOT added: restating the manifest's
    // other fields, which are one fetch away.
    //
    // Deliberately NOT added, and the reason the number is not higher: the
    // well-known manifest's own shape. The page says to read the chain from
    // the command; enumerating `environment` and `chains.deployable` here
    // would duplicate a JSON document that is one fetch away and would go
    // stale the first time its shape changed.
    //
    // Raised 10100 -> 10300 by #2618, whose step-1 sentence names the
    // non-blocking login sequence (`--no-wait` under --json, then
    // `haven login --poll <device_code>`) — the flow an agent runs without
    // holding its turn open for ten minutes. The served page is 10,224 bytes
    // with both #2617's channel text and #2618's no-wait text; the ceiling
    // clears it with headroom for the next small addition.
    //
    // 10300 -> 10600 for #2709 (the page is 10543 bytes at this commit). Step 2
    // told the agent never to assume the chain and gave it nothing to read the
    // deployment from; the manifest now answers `environment` honestly on
    // production and marks each chain entry `testnet`, and the ~320 bytes tell
    // the agent to read both before it writes the funding message — both,
    // because production lists a testnet beside its mainnets, so `environment`
    // alone would have let it call test funds real money (haven-design-reviewer
    // on the first wording).
    // 10600 -> 10700 for #2710 (the page is 10607 bytes at this commit).
    // The manifest can name a deployment default, but a funded wallet is the
    // authority for the actual receiving chain; this small clause says both
    // instead of letting an agent turn a default into a transfer instruction.
    // 10700 -> 10900 for #3304 (the page is 10877 bytes at this commit). An
    // agent looks for this page when something has already failed; the 270
    // bytes are the one thing it needs then: a `client_update` on a result
    // means that client must be updated before retrying, `required: true`
    // means payments stop until it is, and where the release notes are. Since
    // #3412 it DOES promise `upgrade_command` runs as given: for the connector,
    // signer and MCP it is the connector doctor, which works on an existing
    // install and prints the exact repair line (before #3412 it was a bare
    // setup re-run that stopped at "Missing --setup"). Trimmed
    // from a first draft about twice as long that also restated the manifest
    // path — `/releases` itself names it.
    // #3430 SHRANK the page to 10870 bytes (at this commit), the first
    // shrink: step 1 told the agent to fill a `npx @haven_ai/cli@<channel>`
    // template from `packages.cli.channel`, but the manifest serves the FULL
    // spec under that name, so the literal substitution produced
    // `npx @haven_ai/cli@@haven_ai/cli@dev`. The command is now the
    // manifest's own `packages.cli.one_liner`, run as given — so the change
    // needed no raise, and the headroom grew instead.
    //
    // 10900 -> 11000 for #3596 (the page is 10914 bytes at this commit). The
    // runbook is now also served as linked step files at
    // `/agent-skills/<step>.md`, byte-sliced at `## ` boundaries, so a
    // cross-reference that only made sense beside its neighbour had to be
    // reworded: step 1's "(below)" named "## What you run" instead of
    // trusting proximity, and "If you cannot open a browser"'s "Steps 1-3"
    // got its own three-word gloss (account, funding, budget) rather than
    // depending on a reader who had just read "## The sequence". Net +34
    // bytes; the dropped ", as above" trailing clause paid 10 bytes of it back.
    // Review added "Budget changes later"'s "setup above" -> "setup in The
    // sequence" (+10 bytes).
    //
    // 11000 -> 11200 for #3597, merged on top of #3596 (the page is 11126
    // bytes at this commit): "If something breaks" gains a second paragraph
    // sending an agent to `haven feedback submit "<text>"` and repeating the
    // never-a-credential rule (+212 bytes over #3596's 10914).
    //
    // 11200 -> 11500 for #3689 (2026-10-06; the page is 11430 bytes at this
    // commit, 11126 before it): the command-modification rule gains its third
    // permitted change — the one re-run, with the flag the user chose, that the
    // connector's own wiring_collision refusal asks for. The prompt that
    // authorised the command forbade it, so a user who chose "alongside" saw
    // the agent's harness block the re-run. That clause is +295 bytes and the
    // rename to "the command-modification rule" +9; nothing unrelated was
    // trimmed to fit.
    //
    // 11500 -> 11700 for #3731 (2026-10-07; the page is 11619 bytes at this
    // commit, 11430 before it): the "How to verify" `ready` bullet stops
    // claiming "you can pay" — it states readiness is authority and names
    // `funds_cover_remaining` as the heads-up it is (+189 bytes). Nothing
    // unrelated was trimmed to fit.
    //
    // 11700 -> 11800 for #3892 (2026-10-10; the page is 11703 bytes at this
    // commit, 11694 before it): the "Budget changes later" hash sentence now
    // names `haven budget show <agentId> --hashes`, the only command that
    // prints the delegation hash `haven budget revoke` needs, instead of
    // `haven agents show <agentId>`, which prints none (+9 bytes). Nothing
    // unrelated was trimmed to fit.
    //
    // 11800 -> 12000 for #4350 (2026-10-23; the page is 11942 bytes at this
    // commit, 11703 before it): the "What Haven is" paragraph names the
    // owner-chosen end date — 30/90/180/365 days, on-chain, renewal a new
    // approval (+239 bytes). Nothing unrelated was trimmed to fit.
    //
    // 12000 -> 12200 for #4355 (2026-10-23; the page is 12102 bytes at this
    // commit, 11942 before it): the "How to verify" `needs_approval` bullet
    // stops saying "nobody approved yet" for an agent whose budget is merely
    // spent for the period — it names both causes (no rows vs spent rows) and
    // `budgetRefillsAt` (+160 bytes, after cutting the first draft by ~110).
    // Nothing unrelated was trimmed to fit.
    //
    // 12200 -> 12400 for #4352 (2026-10-23; the page is 12264 bytes at this
    // commit, 12102 before it): the same bullet now names THREE causes —
    // `budgetEndedAt` set (the budget ended; waiting will not help), no rows
    // without it (nobody approved), spent rows (`budgetRefillsAt`) —
    // +162 bytes. Nothing unrelated was trimmed to fit.
    //
    // #4675 SHRANK the page to 12240 bytes (2026-11-05): the account step and
    // the signup hand-off script drop " or a wallet" (−24 bytes), because
    // signup is passkey-only and a wallet joins an existing account's signer
    // set later. Under the ceiling, so the bound is unchanged.
    //
    // #4746 grew it to 12260 bytes (2026-11-09): § If something breaks opens
    // with "Client out of date? What changed: [/releases](/releases)." instead
    // of ending on the pointer (+20 bytes). Under the ceiling, so the bound is
    // unchanged.
    //
    // 12400 -> 13200 for #5109 (2026-11-30; the page is 12975 bytes at this
    // commit, 12260 before it): § The sequence gains the passkey-browser rule
    // — never do a passkey step in your own or an embedded browser; open the
    // link in the user's default browser with `open "<url>"` / `xdg-open
    // "<url>"` / `start "" "<url>"`, quoted because the signup link carries
    // `&`; otherwise send the link (+~470 bytes) — and § If you cannot open a
    // browser now says it is for an agent with no browser at all, so it no
    // longer reads as permission for an agent that has one (+~245 bytes).
    // Nothing unrelated was trimmed to fit.
    expect(Buffer.byteLength(served, 'utf8')).toBeLessThan(13200)
  })

  it('treats chains.default as expected only and confirms funding after login', () => {
    expect(served).toContain('`chains.default` as the deployment\'s expected chain')
    expect(served).toContain('confirm that chain before you message your user')
  })

  it('states the rules in the SDK words the setup prompt also uses', () => {
    // The point of the shared module: these sentences reach the agent through
    // two routes (this page, and the pasted setup prompt) and must be one text.
    for (const sentence of [
      AGENT_JSON_MODE_SENTENCE,
      AGENT_APPROVAL_RELAY_JSON_SENTENCE,
      AGENT_APPROVAL_RELAY_PROSE_SENTENCE,
      AGENT_COMMAND_MODIFICATION_SENTENCE,
      AGENT_SECRET_HYGIENE_SENTENCE,
    ]) {
      expect(served).toContain(sentence)
    }
  })

  it('carries the right hand-off for each human-only step', () => {
    // Every step the human must do themselves, each as a link the agent can
    // paste. `via=agent` and `next=` are the #2522 shapes.
    expect(served).toContain('/signup?next=/agents&via=agent')
    expect(served).toContain('/login?next=/agents')
    expect(served).toContain('/onboarding?next=/agents')
    // The approval step, RE-BASED by #2528. It used to be guarded as "never a
    // link" because `ConnectOutcome` carried no URL to relay. It carries one
    // now (`approval.url`), so the page offers it — and the invariant that
    // actually survives is narrower and more important than the old one:
    //
    //   an agent may relay the link it was GIVEN; it must never CONSTRUCT one.
    //
    // That is why the assertions below are about assembly, not about links.
    // The outcome still has no setup id, so a page that taught an agent to
    // build `?setup=…` would be teaching it to guess.
    expect(served).not.toContain('?setup=<setup-id>')
    expect(served).toContain('never assemble an approval link out of parts')
    expect(served).toContain('The outcome carries no setup id')
    // Both branches must be present, because `approval.url` is optional: a
    // backend older than #2528 sends none, and an agent that only learned the
    // link branch would have nothing to say there.
    expect(served).toContain('approval.url')
    expect(served).toContain('Go back to the Haven tab where you created the agent')
    // The CLASS, not the instances. Removing `<approval_url>` and
    // `?setup=<setup-id>` once left the sentence they were instances OF
    // standing in the no-browser section — "Every human step is a link" —
    // which contradicted the fix 30 lines above it (haven-reviewer, blocking
    // @ 718275cc). A universal claim about the human steps is the shape that
    // keeps coming back, and it is still wrong under #2528: step 5 is a link
    // only sometimes, and steps 4 and 6 are not human steps at all.
    for (const universal of ['every human step', 'each human step', 'every step is a link']) {
      expect(served.toLowerCase()).not.toContain(universal)
    }
    // Conditional, not universal, in the other direction too.
    expect(served).toContain('Step 5 is a link only when your run reported one')
  })

  it('sends every passkey step to the user\'s default browser, never the agent\'s (#5109)', () => {
    // The rule lives in § The sequence — not the preamble (which becomes
    // `what-haven-is.md`) and not a hand-off blockquote (which is sent to the
    // human word for word). It names the passkey steps, never "every human
    // step": funding is not one.
    const sequence = served.slice(
      served.indexOf('## The sequence'),
      served.indexOf('## Budget changes later'),
    )
    expect(sequence).toContain('Never do a passkey step in your own or an embedded browser.')
    expect(sequence).toContain('open the link in their default browser')
    expect(sequence).toContain('Otherwise send them the link.')
    // The commands are quoted, because the signup link carries `&` and
    // Windows `start` reads a quoted first argument as the window title.
    expect(sequence).toContain('`open "<url>"` on macOS')
    expect(sequence).toContain('`xdg-open "<url>"` on Linux')
    expect(sequence).toContain('`start "" "<url>"` on Windows')
    expect(sequence).toContain('pass it quoted')
    // The no-browser section is now scoped to an agent with no browser at all,
    // so it cannot read as permission for one that has a browser.
    expect(served).toContain('This section is for an agent with no way to open a browser at all.')
  })

  it('tags every step with the actor who performs it', () => {
    const steps = served.split('\n').filter((line) => /^\d+\. \*\*(HUMAN|YOU)/.test(line))
    expect(steps).toHaveLength(6)
    // Four HUMAN steps, not three: account, funding, budget, approval. The
    // page's own prose says four for the same reason — an agent that relays
    // three of them leaves the user stuck at whichever one it dropped.
    expect(steps.filter((s) => s.includes('HUMAN'))).toHaveLength(4)
    expect(served).toContain("Four of the six steps are your user's")
  })

  it('never suggests the agent supplies the account credentials', () => {
    // Owner constraint (2026-09-04): the human keeps every signature, and the
    // runbook must never suggest the agent enters the user's password. The
    // literals are the shapes an instruction to do so would take.
    expect(served).not.toMatch(/enter (?:their|the user's) password/i)
    expect(served).not.toMatch(/I (?:will|can) (?:create|make) (?:the|your) passkey/i)
    expect(served).toContain('I will never ask for your password')
    // Positive control: the same matcher family finds what IS there, so a
    // "no match" above is a fact about the text and not about the regex.
    expect(served).toMatch(/you must not have their password/i)
  })

  it('answers the five questions the first cold read could not', () => {
    // Each of these is a gap a fresh agent hit when given only this page (run
    // recorded in the PR body). They are asserted so a later trim cannot
    // quietly reopen one.
    expect(served).toContain('one of the Haven MCP tools the connector wires into your runtime')
    expect(served).toContain('npx -y @haven_ai/connect@<channel> --doctor')
    expect(served).toContain('so the command-modification rule does not bind it')
    expect(served).toContain('"me" in them is your user, not Haven')
    // #2528 re-based this one: the URL half became false when `approval.url`
    // shipped. The surviving half — no setup id, so never build a link — is
    // asserted above; what belongs in THIS list is the cold-read gap it
    // answers, which is what an agent should do when there is no link.
    expect(served).toContain('if it carried none, ask them to finish it in that same Haven tab')
    expect(served).toContain('no ETH: Haven sponsors the gas')
    // #2591: the chain is READ, never assumed. The page is one static file
    // served from every deployment, so any chain name it states is wrong
    // somewhere — and "somewhere" includes a testnet, where the user sends
    // real money to an address that will never hold it.
    expect(served).not.toMatch(/USDC on Base\b/)
    expect(served).toContain('and which chain')
    expect(served).toContain('never assume one')
    // An agent WITHOUT a CLI session still needs a route to the chain. The
    // first draft of this step named only the command, which left a
    // no-terminal agent told to read a number from somewhere it cannot reach
    // — and "never assume one" then has no alternative to offer.
    expect(served).toMatch(/the dashboard's funding card shows the address and amount and its\s+Receive-funds screen names the chain/)
    // The hand-off carries it too, because that is the sentence the human
    // actually reads before opening a wallet.
    expect(served).toContain('let me get you the exact address **and network**')
    expect(served).toMatch(/do not send to an address or a chain I have not\s+confirmed/)
    // Positive control: the matcher family finds what IS there, so the
    // negative above is a fact about the page and not about the regex.
    expect(served).toMatch(/USDC\b/)

    // #2591: the CLI's API base. It defaults to localhost, so an agent that
    // followed this page's prose and skipped the well-known manifest was
    // talking to nothing — a silent, misattributable failure on a command
    // this page told it to run.
    expect(served).toContain('--api <api-url>')
    expect(served).toContain('HAVEN_API_URL')
    // #2617 tagged the CLI login; #3430 REBASED that guarantee on the field
    // that works. The manifest serves the full spec (`@haven_ai/cli@dev`)
    // under `packages.cli.channel`, so a template filled from it is NOT
    // runnable — the page now names the manifest's own runnable command
    // (`packages.cli.one_liner`) instead, with the reason it must never be
    // assembled from `packages.cli.channel`.
    expect(served).toContain('<packages.cli.one_liner> login --api <api-url>')
    expect(served).toContain("That command is the manifest's `packages.cli.one_liner`")
    expect(served).toContain('run it as given')
    expect(served).toContain('`packages.cli.channel` serves the full spec')
    // NOT "defaults to localhost". It does not — `commands.ts:22` sets
    // DEFAULT_API to Haven's hosted PRODUCTION backend, and has since #535
    // (2026-06-25). The CLI's own `--help` still says localhost, which is
    // where the first draft of this sentence got it: I read the help text and
    // laundered it into three agent-served copies as fact (haven-reviewer,
    // blocking). The correction matters because the truth is the more
    // dangerous of the two — an omitted flag on a dev deployment does not fail
    // loudly, it connects to production — and an agent told "you are talking
    // to nothing" would treat a working command as proof it got the flag
    // right. The stale help line is fixed under #2590.
    expect(served).not.toMatch(/defaults to localhost/)
    expect(served).toContain("the CLI's built-in default is Haven's hosted production backend")
    expect(served).toContain('connects you somewhere real and wrong rather than failing')
    // Not "every command needs it": `baseUrlFor` (commands.ts:209) prefers the
    // saved session, so the flag is load-bearing on the first command only.
    expect(served).not.toMatch(/every `haven` command needs/)
    expect(served).toContain('on the first command')
    // #2534: step 2 names the command that prints the funding facts, so an
    // agent with a CLI session can hand its human a paste-ready instruction
    // instead of pointing at a dashboard screen. #2591 REWORDED that sentence
    // — the chain joined the address and the amount — so the assertion is
    // re-based on the property #2534 was protecting rather than on its
    // phrasing. Both facts are still pinned, one of them twice: the command is
    // named, and what it prints now includes the chain (asserted above).
    expect(served).toContain('`haven wallets funding` prints the address, the amount')
  })

  it('names no npm dist-tag of its own', () => {
    // #2423's guard (scripts/release-bump.test.mjs) forbids a published package
    // hard-coding a connector channel in a re-run hint, and this string ships
    // inside @haven_ai/sdk. It matters twice over here: the served file is a
    // committed artifact, so a baked-in channel would also fall out of parity
    // with the SDK the moment release-bump.mjs rewrote the constant.
    const hardCodedChannel = /@haven_ai\/connect@[a-z][a-z0-9-]*/
    expect(hardCodedChannel.test(served)).toBe(false)
    // Positive control: the same pattern on the shape it is meant to catch.
    expect(hardCodedChannel.test('npx -y @haven_ai/connect@latest --doctor')).toBe(true)
  })

  it('is advertised in the discovery surfaces an agent reads first', () => {
    expect(PUBLIC_SURFACES).toContain('/for-agents.md')
  })

  it('names the connector command shape the backend actually builds', () => {
    // `buildConnectorCommand` in routes/agent-connection-setups.ts emits
    // `npx -y <package> --setup <token> --api <url> --ack-local-tools`. The
    // example here must carry that flag set with an obviously fake token,
    // never a shorter command an agent might run as-is.
    expect(served).toContain('npx -y @haven_ai/connect@<channel> --setup EXAMPLE-SETUP-TOKEN-NOT-REAL')
    expect(served).toContain('--ack-local-tools')
    // The example is illustrative, and the page says so in as many words —
    // `shellQuote` leaves an ordinary token and URL unquoted, and the package
    // tag is per-deployment (`config.connectorChannel`), so an agent that
    // reconstructs the command from this page rather than from its prompt is
    // wrong on both counts.
    expect(served).toContain("Run the prompt's version, not this one")
    expect(served).not.toMatch(/hv_setup_[0-9a-f]/)
  })

  it('renders a runnable step-1 command from a real manifest (#3430)', () => {
    // The criterion, stated so it cannot pass on a copy of itself: the command
    // TEMPLATE is taken from the served text, the VALUE from a manifest built
    // the way `/.well-known/haven.json` builds one — no command literal is
    // repeated here. The served file is byte-pinned to the SDK runbook above,
    // so pinning the served copy pins the SDK constant too.
    //
    // The defect this closes: step 1 told the agent to fill a
    // `npx @haven_ai/cli@<channel>` template from `packages.cli.channel`, but
    // the manifest serves the FULL spec under that name — literal substitution
    // produced `npx @haven_ai/cli@@haven_ai/cli@dev`, which one 2026-09-28
    // cold agent noticed and the other ran as read. The template must compose
    // with the manifest's own value into a command with no `@@`.
    const manifest = buildManifestFrom('https://preview.test', {
      hosted_mcp_url: 'https://mcp.test',
      connector_package: '@haven_ai/connect@dev',
      cli_package: '@haven_ai/cli@dev',
      openapi_url: 'https://api.test/openapi.json',
      chains: { default: 8453, deployable: [84532], supported: [8453, 84532] },
    })
    const oneLiner = manifest.packages.cli.one_liner
    expect(oneLiner).toBeDefined()
    // A real manifest serves a full spec under `channel` — the very value the
    // old template mangled.
    expect(manifest.packages.cli.channel).toBe('@haven_ai/cli@dev')

    const step1 = served.split('\n').find((line) => /^\d+\. \*\*HUMAN — create the account\./.test(line))
    expect(step1).toBeDefined()
    const template = (step1?.match(/`[^`]*<packages\.cli\.one_liner>[^`]*`/g) ?? []).find((span) =>
      span.endsWith('login --api <api-url>`'),
    )
    expect(template).toBeDefined()
    const rendered = (template as string).slice(1, -1).replace('<packages.cli.one_liner>', oneLiner as string)
    // Runnable: no `@@` from a spec filled into a tag slot, no unfilled
    // placeholder, and the package the manifest entry names.
    expect(rendered).not.toContain('@@')
    expect(rendered).not.toContain('<packages.cli')
    expect(rendered.startsWith('npx ')).toBe(true)
    expect(rendered).toContain(`${manifest.packages.cli.name}@`)
  })
})
