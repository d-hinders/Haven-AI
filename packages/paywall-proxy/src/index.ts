/**
 * Entry point: `node dist/index.js`, configured by environment variables
 * (docs/architecture/12-merchant-kit.md §12). Refuses to start, with a message
 * that names what is wrong and never prints a secret, when configuration is
 * missing or invalid.
 *
 * The commands, each listed by `--help` (`cli.ts`):
 *
 * - `check` (#5008): before any real traffic, tell a developer whether the
 *   deployment will work — settings, products file, RPC, Coinbase key, Sales
 *   key, store and outbox — one line per check, non-zero when any fails. It
 *   runs with the proxy stopped and makes no call that can move money.
 * - `report-sale <tx-hash>` (#4898): send a past settled call to Haven again,
 *   for a sale whose record was cleared or never recorded. It is named in the
 *   README, and it needs the proxy stopped because it opens `PAYMENTS_DB` (§6:
 *   one process per store).
 * - `owed [--json]` (#5245): list the payments in `PAYMENTS_DB` that settled
 *   and were never delivered, and apart from them the ones whose settlement
 *   the store does not know. It opens the store read-only, so it writes
 *   nothing and makes no network call; it needs the proxy stopped, or
 *   `PAYMENTS_DB` naming a copy of the store, because a running proxy's lock
 *   shuts readers out too.
 * - `example-products`, `example-settings` (#5151): print the two example files
 *   as they were at the commit this build was made from, so a merchant who
 *   runs the image writes `products.json` and `.env` without a clone — and
 *   gets the examples that match the build they pinned, not the ones on the
 *   repository's default branch (#5152).
 * - `--version` (#5151): the commit this build was made from, the same value
 *   the image's `org.opencontainers.image.revision` label carries.
 * - `--help`: the commands.
 *
 * The last three read no setting, open no store and make no network call.
 */
import { buildVersion, exampleText } from './build.js'
import { runCheckCommand } from './check.js'
import { parseCommand, USAGE } from './cli.js'
import { ConfigError } from './config.js'
import { startProxy } from './main.js'
import { runOwedCommand } from './owed.js'
import { ProductsFileError } from './products.js'
import { runReportSaleCommand } from './report-sale.js'
import { StoreLockedError, StorePermissionError } from './sqlite-store.js'

async function run(): Promise<void> {
  const command = parseCommand(process.argv.slice(2))
  switch (command.kind) {
    case 'help':
      process.stdout.write(USAGE)
      return
    case 'version':
      process.stdout.write(`${buildVersion()}\n`)
      return
    case 'example':
      // The file's bytes and nothing else: `docker run … example-products >
      // products.json` has to write a usable file.
      process.stdout.write(exampleText(command.name))
      return
    case 'check':
      process.exitCode = await runCheckCommand(command.args, process.env)
      return
    case 'report-sale':
      process.exitCode = await runReportSaleCommand(command.args, process.env)
      return
    case 'owed':
      process.exitCode = await runOwedCommand(command.args, process.env)
      return
    case 'unknown':
      console.error(`Unknown command "${command.command}". Run "haven-paywall-proxy --help" for the commands.`)
      process.exitCode = 2
      return
    case 'proxy':
      break
  }

  // #5156: SIGTERM, SIGINT and SIGHUP all stop the proxy the same way: calls in
  // flight finish (up to the drain limit), then it exits. A second signal cuts
  // what is left at once. SIGHUP used to end the process with no log line. The
  // handlers are installed before startup: `started` is logged before
  // `startProxy` returns, so a signal sent on that line must not find the
  // default action (exit with no log). A signal during startup stops the proxy
  // as soon as it is up.
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined
  let pending: NodeJS.Signals | undefined
  const stop = (signal: NodeJS.Signals): void => {
    if (proxy === undefined) {
      // A second signal during startup does not wait for it: exit now, as
      // before #5156.
      if (pending !== undefined) process.exit(1)
      pending = signal
      return
    }
    void proxy.close({ signal }).then(() => process.exit(0))
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, stop)
  try {
    proxy = await startProxy(process.env)
  } catch (err) {
    if (
      err instanceof ConfigError ||
      err instanceof ProductsFileError ||
      err instanceof StoreLockedError ||
      err instanceof StorePermissionError
    ) {
      console.error(err.message)
    } else {
      // The class only: an upstream or driver message is not ours to print next to a key.
      console.error(`The proxy cannot start (${err instanceof Error ? err.name : 'UnknownError'}).`)
    }
    process.exit(1)
  }
  if (pending !== undefined) stop(pending)
}

void run()
