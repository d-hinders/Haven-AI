/**
 * The npm dist-tag a release version publishes under — and the ONE place that
 * rule is written down on the JavaScript side (#2423, slice 3 of epic #2420;
 * simplified by #5138).
 *
 * `.github/workflows/publish.yml` derives the `--tag` for `npm publish` from
 * the version with a shell `case`. `packages/sdk/src/connector-channel.ts`
 * bakes the same answer into the published packages so their "re-run the
 * connector" hints name the channel the user actually installed from. Two
 * consumers of one rule is exactly how the two drift, so:
 *
 *   - this module is the JS half, used by `scripts/release-bump.mjs` to write
 *     `HAVEN_CONNECTOR_CHANNEL` at bump time;
 *   - `scripts/release-bump.test.mjs` **executes** the workflow's own `case`
 *     block, in `bash`, over a version table and asserts it returns exactly
 *     what {@link channelForVersion} returns. Not a text comparison — the
 *     workflow's shell is run, so a rewritten-but-equivalent `case` passes and
 *     a rewritten-and-different one fails.
 *
 * The rule itself, in full:
 *
 *   | version                          | channel  |
 *   |----------------------------------|----------|
 *   | `0.15.0-alpha.0`                 | `latest` |
 *   | `0.0.0-dev.202609021200.abc1234` | `dev`    |
 *   | `0.16.0`                         | `latest` |
 *
 * Read as one sentence: a dev-channel snapshot publishes under `dev`, and every
 * production version — prerelease or stable — publishes under `latest`.
 *
 * #5138 removed the second production tag. Until then a prerelease published
 * under its own label (`alpha`) and a second job moved `latest` onto it with a
 * long-lived npm token, because OIDC authorises `npm publish` and nothing else.
 * The two tags had pointed at the same version since #2536, so the second
 * mutation bought nothing and cost a credential that npm revokes in January
 * 2027. Publishing straight to `latest` needs no second mutation at all.
 */

import { readFile } from 'node:fs/promises'
import { looksLikeSnapshotVersion } from './release-snapshot-version.mjs'

/**
 * The channel (npm dist-tag) `version` publishes under.
 *
 * Mirrors the shell in `publish.yml`:
 *   `0.0.0-dev.*` → `dev`, everything else → `latest`.
 */
export function channelForVersion(version) {
  if (typeof version !== 'string' || version === '') {
    throw new Error(`channelForVersion: expected a version string, got ${JSON.stringify(version)}`)
  }
  return looksLikeSnapshotVersion(version) ? 'dev' : 'latest'
}

/** Where the build-time constant lives, and the literal that carries it. */
export const CONNECTOR_CHANNEL_FILE = 'packages/sdk/src/connector-channel.ts'
export const CONNECTOR_CHANNEL_CONSTANT = 'HAVEN_CONNECTOR_CHANNEL'
const CHANNEL_PATTERN = /^(export const HAVEN_CONNECTOR_CHANNEL\s*=\s*)(['"]).*?\2/m

/**
 * Rewrite the constant in `source` to `channel`. Returns the new source, or
 * `null` when the declaration is not found — the caller decides how loudly to
 * fail, and the bump script fails hard, because a release that silently skips
 * this ships hints pointing at the wrong channel.
 */
export function rewriteConnectorChannel(source, channel) {
  const updated = source.replace(CHANNEL_PATTERN, `$1$2${channel}$2`)
  return updated === source && !CHANNEL_PATTERN.test(source) ? null : updated
}

/** Read the constant's current value out of `source`. */
export function readConnectorChannel(source) {
  const match = source.match(/^export const HAVEN_CONNECTOR_CHANNEL\s*=\s*(['"])(.+?)\1/m)
  return match ? match[2] : null
}

/**
 * Extract the dist-tag `case` block from `publish.yml` and wrap it in a
 * runnable shell function.
 *
 * Deliberately extraction-then-execution rather than a regex over the file: the
 * question is "does the workflow compute the same channel", and only running it
 * answers that. A text check answers "does this string appear", in the
 * reassuring direction.
 */
export async function publishWorkflowChannelScript(workflowPath) {
  const yaml = await readFile(workflowPath, 'utf8')
  // The block, verbatim from the workflow, from `case "$version" in` through
  // its matching `esac`. Indentation is preserved; shell does not care.
  // Refuse ambiguity rather than guess. The extractor below is non-greedy and
  // would otherwise take the FIRST `case "$version" in` block, which need not
  // be the dist-tag one — slice 1 (#2463) plausibly adds a snapshot-version
  // block above it. Taking the wrong block does not fail silently (the
  // extracted shell dies on an unbound `tag` under `set -eu`), but it fails as
  // a confusing unbound-variable error on an unrelated pull request instead of
  // saying what is actually wrong. Raised in review on this change; named here
  // so the next editor repoints the guard deliberately.
  const blocks = yaml.match(/^(\s*)case "\$version" in\n[\s\S]*?\n\1esac$/gm) ?? []
  if (blocks.length > 1) {
    throw new Error(
      `${workflowPath} now contains ${blocks.length} \`case "$version" in\` blocks, and this ` +
        'guard cannot know which one selects the npm dist-tag. Repoint the extraction at the ' +
        'right block (anchor it on the enclosing step, not on the case header) — do NOT delete ' +
        `the guard: the rule it pins is still live in ${CONNECTOR_CHANNEL_FILE}.`,
    )
  }

  const match = yaml.match(/^(\s*)case "\$version" in\n[\s\S]*?\n\1esac$/m)
  if (!match) {
    throw new Error(
      `Could not find the dist-tag \`case "$version" in\` block in ${workflowPath}. ` +
        'If publish.yml stopped deriving the tag from the version this way, this guard ' +
        'must be repointed rather than deleted — the rule it pins is still live in ' +
        `${CONNECTOR_CHANNEL_FILE}.`,
    )
  }
  return `set -eu\nversion="$1"\n${match[0]}\nprintf '%s' "$tag"\n`
}
