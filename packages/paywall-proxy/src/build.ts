/**
 * What this build carries (#5151): the commit it was made from, and the two
 * example files as they were at that commit.
 *
 * `tsup.config.ts` replaces the three `__BUILD_*__` identifiers at build time.
 * The commit is `resolveBuildCommit` (`build-commit.ts`): the image's
 * `BUILD_COMMIT` build argument — the same value its
 * `org.opencontainers.image.revision` label carries — or `git rev-parse HEAD`
 * for a build from source. A build with neither carries the empty string, and
 * `--version` says so rather than inventing a value.
 *
 * The example files are read from the package directory at build time, so the
 * image prints the examples of the commit it was built from, not the ones on
 * the repository's default branch (#5152).
 */

declare const __BUILD_COMMIT__: string | undefined
declare const __BUILD_PRODUCTS_EXAMPLE__: string | undefined
declare const __BUILD_SETTINGS_EXAMPLE__: string | undefined

/** The commit this build was made from, or `''` when the build had none. */
export const BUILD_COMMIT: string = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : ''

/** The two example files, by the name the command line uses for each. */
export const EXAMPLE_FILES = {
  products: 'products.example.json',
  settings: '.env.example',
} as const

export type ExampleName = keyof typeof EXAMPLE_FILES

const EXAMPLES: Readonly<Record<ExampleName, string>> = {
  products: typeof __BUILD_PRODUCTS_EXAMPLE__ === 'string' ? __BUILD_PRODUCTS_EXAMPLE__ : '',
  settings: typeof __BUILD_SETTINGS_EXAMPLE__ === 'string' ? __BUILD_SETTINGS_EXAMPLE__ : '',
}

/**
 * What `--version` prints: the commit, or a value that says the build had none.
 * Never a made-up one.
 */
export function buildVersion(commit: string = BUILD_COMMIT): string {
  return commit === '' ? 'unknown (no commit recorded at build time)' : commit
}

/**
 * One example file, exactly as it was at the commit this build was made from:
 * the file's bytes and nothing else, so `docker run … example-products >
 * products.json` writes a usable file.
 */
export function exampleText(name: ExampleName): string {
  return EXAMPLES[name]
}
