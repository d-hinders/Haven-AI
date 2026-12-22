import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'tsup'
import { resolveBuildCommit } from './src/build-commit'

/**
 * #5151: the commit this build was made from, and the two example files as
 * they are at that commit, baked into the bundle.
 *
 * The commit is `resolveBuildCommit` (`src/build-commit.ts`): the image's
 * `BUILD_COMMIT` build argument — the same value the publish workflow puts in
 * the `org.opencontainers.image.revision` label — or `git rev-parse HEAD` for
 * a build from source. A build with neither carries the empty string, and
 * `--version` says so rather than inventing a value.
 *
 * The example files are read from the package directory, which is the working
 * directory `npm run build -w packages/paywall-proxy` and the Dockerfile's
 * build step both use. A missing file fails the build rather than shipping an
 * empty one.
 */
function readExample(file: string): string {
  const candidates = [join(process.cwd(), file), join(process.cwd(), 'packages', 'paywall-proxy', file)]
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // try the next one
    }
  }
  throw new Error(`tsup.config.ts: cannot read ${file} from ${candidates.join(' or ')}`)
}

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  dts: false,
  clean: true,
  sourcemap: true,
  splitting: false,
  treeshake: true,
  banner: { js: '#!/usr/bin/env node' },
  define: {
    __BUILD_COMMIT__: JSON.stringify(resolveBuildCommit()),
    __BUILD_PRODUCTS_EXAMPLE__: JSON.stringify(readExample('products.example.json')),
    __BUILD_SETTINGS_EXAMPLE__: JSON.stringify(readExample('.env.example')),
  },
})
