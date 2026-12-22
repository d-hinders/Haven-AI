# Claude Code reset procedure

Use this procedure only when the active client is Claude Code and the user explicitly requested a reset.

## Reset

1. If `~/.claude.json` exists, create a timestamped backup before mutation. If the repository has `.mcp.json`, back it up separately before removing project-scope entries. User and local scope are stored through Claude's user configuration; project scope is stored in the repository `.mcp.json`.
2. Remove every Haven pair — not only the bare names — from user, local, and project scopes. Ignore only an explicit not-found result. Start with the bare pair:

   ```bash
   claude mcp remove haven -s user
   claude mcp remove haven -s local
   claude mcp remove haven -s project
   claude mcp remove haven-signer -s user
   claude mcp remove haven-signer -s local
   claude mcp remove haven-signer -s project
   ```

   A default setup now names the pair from the agent's display name ([#3737](https://github.com/d-hinders/Haven-AI/issues/3737)): enumerate every additional Haven entry in `claude mcp list` (anything named `haven-<slug>` / `haven-signer-<slug>`) and run the same three scope commands with that exact name. A reset that removes only the bare names leaves named pairs live.

3. Delete `~/.haven` — but **not before** the tombstone step. This procedure does not
   restate it: follow [SKILL.md](../SKILL.md) *Required Sequence* step 4, which
   enumerates the real agent directories (never a path built from an agent id — a
   named agent's directory is its slug, [#1696](https://github.com/d-hinders/Haven-AI/issues/1696)),
   tombstones each one, and **verifies** `{"tombstoned": true}` and the presence of
   `TOMBSTONE.json` before any key material is deleted. Deleting `~/.haven` outright
   first destroys the very record a stale long-lived host needs in order to say which
   agent it is parked on ([#2175](https://github.com/d-hinders/Haven-AI/issues/2175)).

## Verify

1. Inspect `~/.claude.json` and confirm no key under `mcpServers` contains `haven` case-insensitively — the bare pair or a named `haven-<slug>` / `haven-signer-<slug>` pair alike.
2. Inspect the repository `.mcp.json` when present and confirm its `mcpServers` contains no Haven entry.
3. If a stale hand-edited entry remains, restore safety by removing only that verified Haven entry from the corresponding backed-up config structure, then inspect both files again.
4. Confirm `~/.haven` holds no live credential material — `identity.json`,
   `signer.json` and runtime files gone from every agent directory. A retired
   directory that still holds `bin/haven-signer.mjs` and `TOMBSTONE.json` is
   **correct, not residue**: `SKILL.md` *Required Sequence* step 4 preserves it
   deliberately so a stale long-lived host can name the agent it is parked on.
   `npx @haven_ai/connect@latest --doctor --runtime claude-code` reports such a
   directory as `retired`; that is a clean result (any published connector gives
   this inventory — the doctor reads local files, and its one channel-sensitive
   check, `signer_runtime`, has no install left to pass on after a reset). Do **not** delete `~/.haven`
   outright to make this check read "absent" — that destroys the diagnosis this
   reset exists to leave behind ([#2175](https://github.com/d-hinders/Haven-AI/issues/2175)).
   Full absence is correct only after the user confirms every long-lived host
   has restarted, per step 4's own condition.
5. Confirm `claude mcp list` has no Haven row.
6. Report every backup path, removed entry and scope, both config-scan results, credential-directory result, and list result.

Do not continue unless all three checks are clean.

## Reconnect And Retest

1. Ask the user to restart Claude Code so in-memory MCP connections are dropped.
2. Guide the user to run the published connector:

   ```bash
   npx -y <connector_package> --setup <token> --api <url>
   ```

   Use the package the target backend's own setup response names — its
   `connector_package`, which is also the package named inside its
   `connector_command`. Since #2422 that dist-tag is set per deployment by
   `HAVEN_CONNECTOR_CHANNEL` and is `@latest` only in production; pinning
   `@latest` by hand against a `@dev` backend installs a signer that skews
   against it.

3. Verify the new agent's `signer.json` contains `x402_binding_signer`. A default setup writes it to `~/.haven/agents/<slug>/signer.json`, where `<slug>` is the name in the new `haven-<slug>` pair; only a `--bare` run, or `--replace` without `--name`, names the directory by the agent id instead. The connector's output names the file (`Stored local signer credential locally: …`); otherwise list `~/.haven/agents/` — a directory holding `TOMBSTONE.json` is a retired one, not the new one. If missing, report the likely deployed backend configuration fault; do not patch it manually.
4. Confirm `claude mcp list` shows the agent's pair — `haven-<slug>` and `haven-signer-<slug>` on a named-by-default setup, `haven` and `haven-signer` on a `--bare` setup or an older install — connected and the signer tools are available.
5. Run a small real payment only after separate explicit authorization. Confirm signing and settlement without manual intervention.

Stop and report the failing command and output when any phase fails.
