/**
 * Agent-facing onboarding guidance — canonical copy (#2523, epic #2519).
 *
 * Two exports, one source:
 *
 * 1. **The shared sentences** — the rules an agent must follow when it runs the
 *    connector. They appear in the backend's `setup_prompt`
 *    (`routes/agent-connection-setups.ts` `buildSetupPrompt`) AND in the runbook
 *    below. Before this file they existed once, inline in the route; the runbook
 *    would have been a second copy, and a second copy of a rule is how the two
 *    drift into contradicting each other in front of an agent that has no way to
 *    tell which is current.
 * 2. **`HAVEN_AGENT_RUNBOOK_MD`** — the runbook served as
 *    `packages/frontend/public/for-agents.md`, written to the agent whose user
 *    has no Haven account yet. `llms-full.txt`'s quickstart addresses the owner;
 *    this addresses the agent, and its job is to say which steps are the human's
 *    and exactly what to say at each hand-off.
 *
 * The frontend keeps the runbook as a static file rather than importing it:
 * `packages/frontend` has zero `@haven_ai/*` dependencies by design (standalone
 * Vercel deploys), and `public/` is served as-is. A byte-equality test
 * (`src/lib/__tests__/for-agents-runbook.test.ts`) pins the served file to this
 * string, exactly as `agent-skill-bundle.test.ts` pins the skill.
 *
 * Wording constraints, recorded because they are not stylistic (owner
 * constraints 2026-09-04, and `docs/regulatory/casp-risk-guardrails.md`
 * § Product Copy Rules): the human keeps every signature; there is no headless
 * account path; the runbook must never suggest the agent enters the user's
 * password; the owner-signed budget is what authorises a payment, and Haven
 * constructs and relays.
 */

/** Secret hygiene — the one rule that survives every mode and every runtime. */
export const AGENT_SECRET_HYGIENE_SENTENCE =
  'Do not print private keys, API keys, credential file contents, or config secrets in chat or logs.'

/**
 * What to do when a Haven result carries `client_update`. Shared by the runbook
 * (onboarding) and the haven-pay skill (every later session), so the rule an
 * agent meets in both places is one text.
 */
export const AGENT_CLIENT_UPDATE_SENTENCE =
  'If a Haven result carries `client_update`, that client is out of date: run its `upgrade_command` exactly as given — a connector command may name your pair with `--name <slug>` — then any repair line it prints, then retry. `required: true` means payments are refused until you do.'

/** Where the signing key is made, and what Haven receives instead of it. */
export const AGENT_LOCAL_KEY_SENTENCE =
  'The Haven connector generates the signing key locally and sends Haven only the public signing address plus proof.'

/** Sandboxed environments: the command does not change, the environment does. */
export const AGENT_NETWORK_ACCESS_SENTENCE =
  'Network access is expected: this command downloads the npm package and contacts the Haven API, so if your environment is sandboxed, run it with network access enabled or request network access escalation; that changes the execution environment, not the command, and is not a command modification.'

/** #2483: `--json` is a SHOULD addressed to agents, not to a human pasting the command. */
export const AGENT_JSON_MODE_SENTENCE =
  'If you are an AI agent running this command yourself rather than a human pasting it, you should append --json: the connector then emits one machine-readable, secret-free result object on stdout with progress on stderr, and returns promptly instead of blocking while it waits for the budget approval.'

/** #2483: one gate at a time — the approval relay comes before anything else. */
export const AGENT_APPROVAL_RELAY_JSON_SENTENCE =
  "When a --json outcome reports approval.required: true, your first action must be to relay the approval instruction to me in your own reply — if the outcome carries approval.url, give me that link; otherwise tell me to return to Haven and approve this agent's budget — before verifying the connection, restarting anything, or any other step. Never build that link yourself: relay the one the outcome gave you or none at all. Any restart the outcome asks for is a separate instruction to give me afterwards, once the approval is done."

/** #2486: the prose-mode twin of the sentence above; each mode relays exactly once. */
export const AGENT_APPROVAL_RELAY_PROSE_SENTENCE =
  "If you ran the command without --json, the connector waits for the approval itself and prints its next steps when it finishes: relay the budget-approval instruction to me — the approval link if those steps printed one, otherwise that you need to return to Haven and approve this agent's budget — only if those printed next steps still ask for it. If they report the budget as already approved, there is nothing for me to approve."

/**
 * #2551, handed to #2528 by PR #2567 so a third writer would not land on the
 * money-path prompt file for one line.
 *
 * The connector's `wiring_collision` refusal is the THIRD case where the agent
 * owes its user a decision rather than an action of its own — beside
 * `approval.required` and the runtime-refusal retry. Named explicitly because
 * the other two are, and an unnamed relay case is one an agent resolves by
 * guessing: here it would guess `--replace` (silently displacing a working
 * agent) or `--name` (quietly wiring a second one). Both are the user's call.
 */
export const AGENT_WIRING_COLLISION_RELAY_SENTENCE =
  'If the connector refuses with wiring_collision, this machine is already wired to a different agent: relay that refusal to me with the superseded_agent_ids and suggested_name it carries, and let me choose whether to replace the existing wiring or add this agent alongside it. Never pick for me by adding --replace or --name yourself.'

/**
 * #1719: the permitted changes, the second bounded by the refusal's own list.
 * #3689 added the third: the re-run the wiring_collision refusal itself asks
 * for, with the one flag the user chose — never one the agent picks.
 */
export const AGENT_COMMAND_MODIFICATION_SENTENCE =
  'Only three changes to the command above are permitted, and no others: appending --json; re-running it once with --runtime <name> added, only if the connector refuses because it could not determine the agent runtime, naming the harness you are running in and using one of the values that refusal lists; and re-running it once with the one flag I chose added, only after I have answered a wiring_collision relay — --name <the suggested_name or a name I gave> to add alongside, or --replace to replace — keeping any change already made. If that re-run is refused too, relay the refusal to me and stop. Never invent a runtime name and never change anything else.'

/**
 * The agent-facing section every published README carries (#2533, A6).
 *
 * ONE string, six copies, one instrument. All five npm READMEs plus the repo
 * README open with dashboard-first instructions, which strand the reader this
 * epic exists for: an agent whose user has no account yet. This is the entry
 * that redirects them, and it is defined here rather than written six times
 * because six hand-maintained copies is exactly the drift #2310 was about —
 * `agent-guidance.test.ts` fails if any copy differs by a byte.
 *
 * TWO links, and the second is not redundant. The path is correct wherever
 * Haven is actually served and needs no host we do not own (#2520's rule); the
 * GitHub URL is the one that resolves for a reader on npmjs.com, who has no
 * origin to resolve a path against. A path alone would be unfollowable in the
 * place these READMEs are most often read; an absolute app host alone would be
 * a host nobody owns. Naming both is the honest answer, and the runbook itself
 * is committed at that path, so the fallback is a real file rather than a
 * promise.
 *
 * Interrogative, not declarative-with-a-question-mark. `llms.txt` states the
 * same idea declaratively because there it is a LINK TITLE in a list; an H2
 * whose job is to catch the right reader and let everyone else skip is a
 * question. The mismatched mood was a haven-design-reviewer finding, fixed
 * while it was cheap: the string is byte-pinned in six files, so the cost of
 * changing it only ever goes up.
 *
 * It says what the agent CANNOT do first. The account and the passkey are the
 * user's, always — stating that up front is what stops an agent trying, and it
 * is the epic invariant no slice may weaken.
 */
export const AGENT_README_SECTION_MD = `## Are you an AI agent whose user has no Haven account yet?

Read **\`/for-agents.md\`** on the Haven host your user gave you — or
[the copy in this repository](https://github.com/d-hinders/Haven-AI/blob/dev/packages/frontend/public/for-agents.md)
if you do not have that host yet.

Your user creates the account and the passkey: those are theirs, they need a
human, and you should never ask for their password. You can do everything else
— including running the connector command from the setup prompt they paste you,
and managing the account from the shell with \`@haven_ai/cli\`.`

/**
 * The runbook, served at `/for-agents.md`.
 *
 * Every link is a same-origin path (#2520): resolve it against the host the
 * file was fetched from. The npm dist-tags are the placeholder `<channel>`
 * rather than literals — the connector's command, and (since #3430) nothing
 * of the CLI's, whose login runs the manifest's own `packages.cli.one_liner`
 * — for two reasons that point the same way: a published
 * package must not hard-code one (#2423, guarded by
 * `scripts/release-bump.test.mjs`), and this string is committed as a static
 * file, so baking in a channel `release-bump.mjs` later rewrites would put the
 * served copy out of parity at exactly the moment nobody is reading it. The
 * page tells the agent to run the command its setup prompt hands it, where the
 * tag is real and deployment-correct, and to run the CLI command the manifest
 * itself serves (`packages.cli.one_liner`) instead of assembling one:
 * `packages.cli.channel` carries the FULL spec, so the old
 * `npx @haven_ai/cli@<channel>` template filled with that field produced
 * `npx @haven_ai/cli@@haven_ai/cli@dev` (#3430, the 2026-09-28 cold run).
 *
 * The budget-approval hand-off is now a LINK when the connector has one, and a
 * tab when it does not — #2528 landed the half of this that was missing.
 * `ConnectOutcome` (`packages/connect/src/runtime.ts`) carries
 * `approval: { required, expires_at, url? }`; `url` is the same-origin
 * `approval_url` the register response returns, so the agent relays a
 * destination instead of "return to Haven".
 *
 * The step-5 hand-off is TWO blockquotes, not one with the alternative in
 * brackets. It was the bracket form briefly, to save ~110 bytes against the
 * size ceiling, and haven-design-reviewer was right to push back: this
 * section's own header says "Send these as your own message", so every other
 * script in it is paste-ready. A bracketed either/or inside the quote makes
 * the agent perform text surgery on something presented as copyable — and a
 * naive relay ships the raw brackets to the human, which reads as broken
 * rather than as a choice. Two quotes cost bytes and buy back the property
 * the section is built on. Do not re-compress this to save them.
 *
 * `AGENT_WIRING_COLLISION_RELAY_SENTENCE` is deliberately NOT in this page's
 * rule list, though it IS in the setup prompt (#2551 via #2567). This page's
 * list is already a curated subset of the prompt's — it omits the network and
 * local-key sentences and adds the prose-relay one — and a collision can only
 * happen to an agent that is running the connector, which means it is holding
 * the prompt, where the sentence is. Repeating it here would cost every agent
 * that fetches this page bytes for a rule it will be handed at the moment it
 * applies.
 *
 * TWO limits, stated because the copy below depends on both. First, `url` is
 * OPTIONAL and its absence is normal: a backend older than #2528 sends none,
 * and `approval.required: false` carries none because there is nothing to
 * approve — so every sentence here has to work with and without it, which is
 * why they read "if the outcome carries a link". Second, the outcome still has
 * NO setup id: #2528 added the link only, and the connector's own status poll
 * (`GET /:setupId/connector-status`) still answers `{ status, approved_budget }`.
 * An agent must not construct an approval URL out of parts — it has the whole
 * one or it has none. `?next=` / `?via=agent` / `?setup=` are the hand-off
 * link shapes from #2522.
 */
export const HAVEN_AGENT_RUNBOOK_MD = `# Haven for agents — set your user up to let you pay

You are an AI agent whose user has no Haven account yet, or has one but has not connected you.

> Links below are paths on this same host: resolve them against the URL you fetched this file from.

## What Haven is, in three sentences

Your user gives you a **budget on their own account** — not their wallet, and not a key to their funds. The budget is a delegation they sign, enforced on-chain: a payment over it, to the wrong recipient, or past its expiry is refused at execution time, not by a dashboard promise. The budget also ENDS on a date your user chooses — 30, 90 (default), 180 or 365 days out — and that day is enforced on-chain too. When the budget ends, your authority to pay ends with it; ask your user to renew it (a new approval on the agent's page, or a new \`budget grant\`). Haven constructs and relays the payments; you get an agent credential and a signing key made on your machine, and your user can revoke the budget without you and without Haven.

## The sequence

Four of the six steps are your user's — each needs a human signature or a human decision. The rest is yours. If they already have a funded account, start at step 3.

**Never do a passkey step in your own or an embedded browser.** Account creation, login, budget approval, later budget changes and key rotation all need your user's passkey, and a browser you drive may not support one. If you have a shell on the user's machine, open the link in their default browser — \`open "<url>"\` on macOS, \`xdg-open "<url>"\` on Linux, \`start "" "<url>"\` on Windows — and pass it quoted: the signup link carries \`&\`, which an unquoted shell cuts. Otherwise send them the link.

1. **HUMAN — create the account.** Name, email, password, then a passkey. Never offer to enter any of it: you must not have their password, and the passkey is bound to their device. With a terminal, \`<packages.cli.one_liner> login --api <api-url>\` afterwards gets you a scoped session for steps 3-4 (that flag or \`HAVEN_API_URL\`, on the first command — the session then remembers the backend; **the CLI's built-in default is Haven's hosted production backend**, so on any other deployment an omitted flag connects you somewhere real and wrong rather than failing) — they approve a code in the browser, you never hold their password. That command is the manifest's \`packages.cli.one_liner\` (\`/.well-known/haven.json\`) — run it as given: \`packages.cli.channel\` serves the full spec. Do not hold the process open while you wait: under \`--json\`, pass \`--no-wait\` to get the link object back at once, then poll it with \`haven login --poll <device_code>\` — one round per invocation, exit 3 while it is still pending, 0 once approved. It can set up agents and read the account; it cannot sign, approve a budget, move funds, or rotate any agent's keys.
2. **HUMAN — fund it.** USDC only, no ETH: Haven sponsors the gas. \`/.well-known/haven.json\` names \`chains.default\` as the deployment's expected chain, but after login \`haven wallets funding\` prints the address, the amount and which chain in one place; confirm that chain before you message your user. Without a CLI session, the dashboard's funding card shows the address and amount and its Receive-funds screen names the chain; never assume one: a testnet deployment and production both call themselves Haven. Before you write that message, read the manifest: \`environment\` says whether this deployment is \`production\`, and each \`chains.supported\` entry says whether that chain is a \`testnet\`. Real money is at stake only on a non-testnet chain of a \`production\` deployment — tell your user which case theirs is.
3. **HUMAN — create the agent, set its budget**, and paste you the **setup prompt** it hands back. With a CLI session (step 1) you can do this step yourself: \`haven agents connect --name <n> --budget <amount> --token USDC --period <minutes>\` prints the same connector command and approval link; add \`--run\` to do step 4 too.
4. **YOU — run the connector command** in that prompt (see What you run). It makes your signing key locally, registering only the public address.
5. **HUMAN — approve the budget** with their passkey, in the Haven tab they created the agent in: it advances to the approval step by itself once your run registers.
6. **YOU — verify, then pay.**

## Budget changes later (second token, raise, revoke)

The first budget rides the setup in The sequence. After the agent exists, a CLI session can construct the LATER changes — a second token, a bigger amount, a recipient pin, a stop — and hand your user a link; the human still signs, every time:

\`\`\`
haven budget grant <agentId> --amount <n> --token USDC --period <minutes> [--recipient <address>] [--wait]
haven budget revoke <agentId> <delegationHash> [--wait]
\`\`\`

The CLI never signs: it prints a dashboard link, your user opens it and signs with their passkey or wallet. \`--wait\` polls until the human's signature lands. The hash for \`revoke\` is in \`haven budget show <agentId> --hashes\`.

## Hand-off scripts

Send these as your own message, \`<host>\` replaced by the host you fetched this file from. Say what you cannot do, not only what they must.

**Before signup** (step 1):

> I can do everything except the parts that need your signature. Please open \`<host>/signup?next=/agents&via=agent\` — name, email, password, then a passkey. That is your account's key: I should not have it, and I will never ask for your password. Already have one? \`<host>/login?next=/agents\`.

**At the passkey step:**

> The passkey must be made on your own device — it is what keeps the account yours, so nobody, Haven included, can move your funds without you. If this browser cannot, open \`<host>/onboarding?next=/agents\` on your phone and finish there.

**At funding** (step 2):

> Your Haven account needs USDC before I can pay for anything — USDC only, no ETH: Haven sponsors the gas. Before you send anything, let me get you the exact address **and network** — \`haven wallets funding\` prints both, and the funding card on \`<host>/dashboard\` shows the same. Please do not send to an address or a chain I have not confirmed with you; a small amount first is fine.

**At the budget** (step 3):

> On \`<host>/agents\`, create an agent for me and set a budget — say 25 USDC per day. That is the limit I cannot exceed. It hands back a setup prompt: paste it to me and I run it here.

**At budget approval** (step 5) — the moment your run reports that approval is required, before anything else. Send the first if your run carried \`approval.url\`, the second if it did not.

> Setup is done on my side. Approve the budget here: <approval.url>. Approve it with your passkey; nothing can be spent until you do.

> Setup is done on my side. Go back to the Haven tab where you created the agent — it should now be asking you to approve the budget. Approve it with your passkey; nothing can be spent until you do.

## What you run

The setup prompt carries a **connector command** shaped like this:

\`\`\`
npx -y @haven_ai/connect@<channel> --setup EXAMPLE-SETUP-TOKEN-NOT-REAL --api <api-url> --ack-local-tools
\`\`\`

Run the prompt's version, not this one: the token is one-time, the API URL is the backend's own, and \`<channel>\` is the npm tag your prompt names — never a tag you pick. The rules below come from that prompt, so "me" in them is your user, not Haven.

- ${AGENT_JSON_MODE_SENTENCE}
- ${AGENT_APPROVAL_RELAY_JSON_SENTENCE}
- ${AGENT_APPROVAL_RELAY_PROSE_SENTENCE}
- ${AGENT_COMMAND_MODIFICATION_SENTENCE}
- ${AGENT_SECRET_HYGIENE_SENTENCE}

If the approval wait times out, nothing is lost — your agent is registered and the budget is still waiting to be approved. Send your user the \`approval.url\` your run reported, or, if it carried none, ask them to finish it in that same Haven tab. The outcome carries no setup id, so never assemble an approval link out of parts — relay the whole one it gave you or none at all.

## How to verify

Call \`haven_get_agent\`, one of the Haven MCP tools the connector wires into your runtime in step 4. It returns identity plus \`spend_authority_readiness\`:

- \`ready\` — a budget is live: you have the authority to pay. It does not say the account holds funds — the \`allowances[]\` rows carry \`funds_cover_remaining\`, and \`false\` there is a heads-up to mention to your user, not a refusal.
- \`needs_approval\` — no budget can pay. \`allowances[]\` empty with \`budgetEndedAt\` set: your budget ENDED on that date; waiting will not help — ask your user to set a new one in their Haven tab. \`allowances[]\` empty with \`budgetEndedAt\` null: nobody approved one yet; ask your user again — there is no queue. Rows, all spent: it refills at \`budgetRefillsAt\`; tell your user, then wait or ask them to raise it (\`null\`: it ends first; ask them to renew it).
- \`revoked\` — the credential is not active; ask your user to create a new agent.

\`ready\` covers hosted identity and the budget only, not your local signer. Check that with \`npx -y @haven_ai/connect@<channel> --doctor\`, the same tag your prompt named — a separate command, so the command-modification rule does not bind it.

## If you cannot open a browser

This section is for an agent with no way to open a browser at all. If you have a shell on your user's machine, use the rule in The sequence instead: open each passkey link in their default browser. With no browser, nothing here needs one. Steps 1-3 — account, funding, budget — are links: hand your user the full \`<host>/…\` URL and ask them to say when it is done. Step 5 is a link only when your run reported one in \`approval.url\` — otherwise it is the tab they already have open. Then poll \`haven_get_agent\` until it reads \`ready\`. Do not route around the sign-in wall — it makes the account theirs, not yours.

## If something breaks

Client out of date? What changed: [/releases](/releases). ${AGENT_CLIENT_UPDATE_SENTENCE}

Something else wrong? \`haven feedback submit "<text>"\` sends it to Haven — it needs \`haven login\` first. Never put a credential in that text: no API key, no delegate key, no session token, no recovery phrase.

## Vocabulary

| Term | What it is |
|---|---|
| **setup prompt** | The text the dashboard hands your user to paste to you. Carries the command and its rules. |
| **connector command** | The \`npx -y @haven_ai/connect@…\` line you run. One-time token, one use. |
| **agent credential** | Your API key (\`sk_agent_…\`), written to \`~/.haven\`. It identifies you; alone it cannot move money. |
| **delegate key** | Your signing key, made on this machine and never sent anywhere. |
| **budget** | The on-chain delegation your user signed. It authorises the payment; Haven constructs and relays it. |

Next: [your agent hit a 402](/402.md) · [everything agent-readable](/llms.txt)
`

/**
 * The **onboarding prompt** — the whole-onboarding text a user pastes to their
 * agent (#2535, epic #2519). The dashboard offered it on `/agents` to a
 * signed-in user with no agents until #4065 put the connect flow there
 * instead.
 *
 * ## It is NOT the "setup prompt", and the distinction is load-bearing
 *
 * `setup prompt` is one of the four canonical agent-facing terms
 * (`docs/product/copy-guidelines.md` § Agent-facing vocabulary, settled by
 * #2533 and swept by #2576): it names the text the CONNECT MODAL hands back,
 * which carries a one-time setup token and the connector command. This string
 * is a different object with a different lifetime — it exists before any setup
 * does, contains no token and no secret, and is therefore safe to render to a
 * signed-in user who has not created an agent yet. Calling both "the setup
 * prompt" would undo the disambiguation those two issues paid for, so this one
 * is the **onboarding prompt** wherever it is named.
 *
 * ## Why a shared export rather than a route
 *
 * The issue offered `GET /agent-connection-setups/agent-prompt` or a static
 * export. The export wins on cost and on the #2523 precedent: no new route, no
 * auth question, and no `owner_cli` allow-list entry — and the allow-list is
 * fail-closed by design, so every entry is a decision. The route would only
 * earn those three if the prompt had to vary per user, and it deliberately does
 * not: it names commands and links, never account state.
 *
 * ## What keeps it from drifting from the setup prompt
 *
 * The two are built from the SAME sentence constants above — this one reuses
 * the approval-relay and secret-hygiene rules verbatim rather than paraphrasing
 * them, which is the whole reason those constants exist. A test asserts that
 * containment, so a reworded copy here fails rather than quietly disagreeing
 * with what `buildSetupPrompt` tells the same agent minutes later.
 *
 * The frontend no longer renders this. It kept a byte-pinned copy for the
 * `/agents` "Set up with your AI agent" card until #4065 replaced that card
 * with the inline connect flow (a signed-in user with no agents is already
 * in the flow that ends by handing the agent a setup prompt). Agents still
 * reach the onboarding path through `/for-agents.md` and `llms.txt`; this
 * export stays published.
 *
 * ## The origin placeholder
 *
 * `{{HAVEN_ORIGIN}}` is substituted by the renderer with the host the user is
 * actually signed in to, so dev, preview and production each produce a truthful
 * prompt from one string. It is a placeholder rather than a build-time constant
 * for the same reason `<channel>` is one in the runbook: this text is committed,
 * and a baked host is wrong everywhere except where it was baked.
 *
 * ## Wording constraints (same as the runbook's, and not stylistic)
 *
 * The human keeps every signature; there is no headless account path; it must
 * never suggest the agent enters the user's password; the owner-signed budget
 * is what authorises a payment, and Haven constructs and relays. Every command
 * it names exists at merge time — `haven login` (#2526) and
 * `haven agents connect` (#2527) both landed before this shipped, which is the
 * condition #2535 made blocking.
 *
 * ## No chain name (#3431)
 *
 * The funding line says "USDC", never "USDC on Base": this string is committed
 * once and served from every deployment, and dev deploys Base Sepolia only —
 * naming Base here would be the same funding-step trap #2591 already fixed in
 * `HAVEN_AGENT_RUNBOOK_MD` above. This prompt does not re-teach the chain: it
 * tells the agent to read `/for-agents.md` first, and that page names the
 * SOURCE of the chain (`haven wallets funding`, the dashboard's Receive-funds
 * screen) rather than guessing.
 */
export const AGENT_ONBOARDING_PROMPT = `I have a Haven account and I am signed in at {{HAVEN_ORIGIN}}. Please set up Haven so you can pay for things within a budget I approve.

Start by reading {{HAVEN_ORIGIN}}/for-agents.md — it is written for you and explains which steps are mine.

Then:

1. Run \`<packages.cli.one_liner> login\`. That command is the manifest's \`packages.cli.one_liner\` (\`/.well-known/haven.json\`) — run it as given: \`packages.cli.channel\` serves the full spec. It prints a link and a code and does not need my password — it must never ask for it. Give me the link straight away and wait for me to approve it in my browser.
2. Once I have approved, run \`haven agents connect --name <a name you choose> --budget <amount> --token USDC --period <minutes>\` with the budget I tell you. If I have not given you one, ask me before running it. Add \`--run\` to complete the connection in the same step.
3. ${AGENT_APPROVAL_RELAY_JSON_SENTENCE}
4. Once I have approved the budget, verify with the \`haven_get_agent\` tool: \`ready\` means I have given you the authority to pay — it does not confirm the account holds funds, so if its allowances rows carry \`funds_cover_remaining: false\`, tell me and still try the payment; \`needs_approval\` with no allowances rows and \`budgetEndedAt\` set means my budget ended on that date — tell me, and I will set a new one; with no rows and no \`budgetEndedAt\`, my approval has not landed yet; with rows, the budget is spent — it refills at \`budgetRefillsAt\` (\`null\`: it ends first), so tell me, and I can raise or renew it.

Two things only I can do: approving that budget with my passkey, and funding the account with USDC — no ETH, Haven sponsors the gas. Tell me if either is missing rather than working around it.

${AGENT_SECRET_HYGIENE_SENTENCE}`
