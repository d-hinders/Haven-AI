/**
 * The command line (#5151): what the kit answers before it is configured.
 *
 * `--help` and `help` print the commands, `--version` and `version` print the
 * commit the build was made from, and `example-products` / `example-settings`
 * print the two example files as they were at that commit. None of them reads
 * a setting, opens `PAYMENTS_DB` or makes a network call: they are answered
 * before `startProxy` is reached, so a merchant can run them on a machine with
 * no configuration at all.
 */

export const USAGE = `Usage: haven-paywall-proxy [command]

Commands:
  (no command)  run the proxy
  check  check the deployment before real traffic
  check --products  check the settings and the products file only, beside a running proxy
  report-sale <tx-hash> [--vat-treatment SE_25|REVERSE_CHARGE] [--new-reference]  send a past settled call to Haven again
  owed [--json]  list the payments that settled and were never delivered, with the proxy stopped or from a copy of the store
  example-products  print the products example file, as it was at this build's commit
  example-settings  print the settings example file, as it was at this build's commit
  help, --help  print this help
  version, --version  print the commit this build was made from
`

export type Command =
  | { kind: 'proxy' }
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'example'; name: 'products' | 'settings' }
  | { kind: 'check'; args: string[] }
  | { kind: 'report-sale'; args: string[] }
  | { kind: 'owed'; args: string[] }
  | { kind: 'unknown'; command: string }

export function parseCommand(argv: readonly string[]): Command {
  const [command, ...args] = argv
  switch (command) {
    case undefined:
      return { kind: 'proxy' }
    case 'help':
    case '--help':
      return { kind: 'help' }
    case 'version':
    case '--version':
      return { kind: 'version' }
    case 'example-products':
      return { kind: 'example', name: 'products' }
    case 'example-settings':
      return { kind: 'example', name: 'settings' }
    case 'check':
      return { kind: 'check', args }
    case 'report-sale':
      return { kind: 'report-sale', args }
    case 'owed':
      return { kind: 'owed', args }
    default:
      return { kind: 'unknown', command }
  }
}
