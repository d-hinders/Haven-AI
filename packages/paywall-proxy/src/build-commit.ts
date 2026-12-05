/**
 * The commit a build was made from (#5151).
 *
 * `BUILD_COMMIT` wins when the build sets it: the image passes it as a build
 * argument, and the publish workflow passes the same value as the image's
 * `org.opencontainers.image.revision` label, so `--version` and `docker
 * inspect` agree. Otherwise the commit is read from `git rev-parse HEAD`,
 * which is what a build from source has. A build with neither — a tarball with
 * no `.git` and no build argument — resolves to the empty string, and
 * `--version` says so rather than inventing a value.
 *
 * This module is the build's own logic: `tsup.config.ts` imports it, and the
 * bundle does not. `src/build.ts` is what the running process reads.
 */
import { execFileSync } from 'node:child_process'

/** Reads the commit of the tree being built. Injected by tests. */
export type GitHead = () => string

export function resolveBuildCommit(
  env: Readonly<Record<string, string | undefined>> = process.env,
  gitHead: GitHead = readGitHead,
): string {
  const fromEnv = env.BUILD_COMMIT?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  try {
    return gitHead().trim()
  } catch {
    return ''
  }
}

function readGitHead(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}
