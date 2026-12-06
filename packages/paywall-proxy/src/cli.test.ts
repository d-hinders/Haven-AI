/**
 * The command line (#5151): `--help`, `--version`, and the two example
 * commands.
 *
 * The example commands are tested against the BUILT bundle, because that is
 * the artifact that ships: the text is baked in at build time, so a test that
 * read the source files through the source module would compare a file with
 * itself. `beforeAll` runs the package's own `tsup` build with a known
 * `BUILD_COMMIT`, then each case spawns `node dist/index.js …` and compares
 * standard output with the file in the source tree.
 *
 * The build needs `@haven_ai/sdk` and `@haven_ai/merchant-payments` built
 * first, which `npm run test -w packages/paywall-proxy` does.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildVersion } from './build.js'
import { resolveBuildCommit } from './build-commit.js'
import { runChecks } from './check.js'
import { parseCommand, USAGE } from './cli.js'
import { CDP_SECRET, PAY_TO, SALES_KEY, UPSTREAM_KEY } from './test-harness.js'

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))
const bundle = join(packageDir, 'dist', 'index.js')

/** A commit that is not this tree's, so a value read from `.git` cannot pass by accident. */
const BUILD_COMMIT = '0123456789abcdef0123456789abcdef01234567'

const require = createRequire(import.meta.url)
const tsupBin = join(dirname(require.resolve('tsup/package.json')), 'dist/cli-default.js')

const dirs: string[] = []

// Every case here spawns `node` on the built bundle, about 1 s a process on a
// quiet machine, and some cases spawn four. Under preflight's load the 5 s
// default timed out `the commands that need no configuration` (#5156's first
// preflight), so the file's cases get the time their processes take.
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => {
  execFileSync(process.execPath, [tsupBin], {
    cwd: packageDir,
    env: { ...process.env, BUILD_COMMIT },
    stdio: 'pipe',
  })
}, 180_000)

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

interface CliRun {
  stdout: string
  stderr: string
  status: number
}

/** Run the built CLI. `env` is the whole environment: `{}` means no settings at all. */
function runCli(args: readonly string[], env: Record<string, string> = {}, cwd = packageDir): CliRun {
  try {
    const stdout = execFileSync(process.execPath, [bundle, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { stdout, stderr: '', status: 0 }
  } catch (err) {
    const failed = err as { stdout?: string; stderr?: string; status?: number }
    return { stdout: failed.stdout ?? '', stderr: failed.stderr ?? '', status: failed.status ?? -1 }
  }
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('parseCommand', () => {
  it('maps each command and its aliases', () => {
    expect(parseCommand([])).toEqual({ kind: 'proxy' })
    expect(parseCommand(['help'])).toEqual({ kind: 'help' })
    expect(parseCommand(['--help'])).toEqual({ kind: 'help' })
    expect(parseCommand(['version'])).toEqual({ kind: 'version' })
    expect(parseCommand(['--version'])).toEqual({ kind: 'version' })
    expect(parseCommand(['example-products'])).toEqual({ kind: 'example', name: 'products' })
    expect(parseCommand(['example-settings'])).toEqual({ kind: 'example', name: 'settings' })
    expect(parseCommand(['check', '--x'])).toEqual({ kind: 'check', args: ['--x'] })
    expect(parseCommand(['report-sale', '0xabc'])).toEqual({ kind: 'report-sale', args: ['0xabc'] })
    expect(parseCommand(['nonsense'])).toEqual({ kind: 'unknown', command: 'nonsense' })
  })
})

describe('--help', () => {
  it('prints the usage, one line per command, and exits 0', () => {
    for (const args of [['--help'], ['help']]) {
      const { stdout, status } = runCli(args)
      expect(status).toBe(0)
      expect(stdout).toBe(USAGE)
      const lines = stdout.split('\n').filter((line) => line.trim() !== '')
      for (const command of ['report-sale', 'example-products', 'example-settings', '--help', '--version', 'check --products']) {
        expect(lines.filter((line) => line.includes(command))).toHaveLength(1)
      }
      // #5156: `check` has two lines, the whole check and `check --products`.
      expect(lines.filter((line) => line.startsWith('  check  '))).toHaveLength(1)
    }
  })
})

describe('an unknown command', () => {
  it('exits 2 and names the command', () => {
    const { stderr, status } = runCli(['nonsense'])
    expect(status).toBe(2)
    expect(stderr).toContain('Unknown command "nonsense"')
  })
})

describe('--version', () => {
  it('prints the commit the build was made from, and exits 0', () => {
    for (const args of [['--version'], ['version']]) {
      const { stdout, status } = runCli(args)
      expect(status).toBe(0)
      expect(stdout).toBe(`${BUILD_COMMIT}\n`)
    }
  })

  it('says so when the build had no commit, never a made-up one', () => {
    expect(buildVersion('')).toBe('unknown (no commit recorded at build time)')
    expect(buildVersion(BUILD_COMMIT)).toBe(BUILD_COMMIT)
  })
})

describe('the commit a build was made from', () => {
  it("uses BUILD_COMMIT when the build sets it — the image's path", () => {
    expect(resolveBuildCommit({ BUILD_COMMIT })).toBe(BUILD_COMMIT)
    expect(resolveBuildCommit({ BUILD_COMMIT: ` ${BUILD_COMMIT} ` })).toBe(BUILD_COMMIT)
  })

  it('reads git HEAD when the build sets no commit — the source path', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: packageDir, encoding: 'utf8' }).trim()
    expect(resolveBuildCommit({}, () => head)).toBe(head)
  })

  it('resolves to nothing when there is no commit at all', () => {
    const none = (): string => {
      throw new Error('no git here')
    }
    expect(resolveBuildCommit({}, none)).toBe('')
    expect(resolveBuildCommit({ BUILD_COMMIT: '   ' }, none)).toBe('')
  })
})

describe('the example commands', () => {
  it('prints the products example exactly as it is in the source tree', () => {
    const { stdout, status } = runCli(['example-products'])
    expect(status).toBe(0)
    expect(stdout).toBe(readFileSync(join(packageDir, 'products.example.json'), 'utf8'))
  })

  it('prints the settings example exactly as it is in the source tree', () => {
    const { stdout, status } = runCli(['example-settings'])
    expect(status).toBe(0)
    expect(stdout).toBe(readFileSync(join(packageDir, '.env.example'), 'utf8'))
  })

  it('prints nothing else on standard output, so a redirect writes a usable file', () => {
    const dir = tempDir('cli-example-')
    const file = join(dir, 'products.json')
    writeFileSync(file, runCli(['example-products']).stdout)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1 })
  })

  it("the printed products example passes the same build's check products line", async () => {
    const dir = tempDir('cli-check-')
    const productsFile = join(dir, 'products.json')
    writeFileSync(productsFile, runCli(['example-products']).stdout)
    const report = await runChecks(
      {
        NETWORK: 'eip155:84532',
        PAY_TO,
        OPERATOR_NAME: 'Acme',
        PRODUCTS_FILE: productsFile,
        PAYMENTS_DB: join(dir, 'payments.sqlite'),
        UPSTREAM_BASE_URL: 'https://api.example.com',
        UPSTREAM_API_KEY: UPSTREAM_KEY,
        CDP_API_KEY_ID: 'cdp-key-id',
        CDP_API_KEY_SECRET: CDP_SECRET,
        RPC_URL: 'https://rpc.example.com',
        HAVEN_MERCHANT_KEY: SALES_KEY,
        HAVEN_SALES_URL: 'https://api.haven.example',
      },
      {
        readChainId: async () => 84532,
        preflight: async () => {},
        createFacilitator: async () => ({
          verify: async () => {
            throw new Error('check must never verify a payment')
          },
          settle: async () => {
            throw new Error('check must never settle a payment')
          },
          getSupported: async () => ({
            kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }],
            extensions: [],
            signers: {},
          }),
        }),
        fetch: async () => new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } }),
      },
    )
    expect(report.lines.find((line) => line.name === 'products')).toMatchObject({ status: 'ok' })
  })
})

describe('a stop signal (#5156)', () => {
  /** Start the built proxy with test settings, send `signal` once it has started, and collect its log. */
  function stopWith(signal: NodeJS.Signals): Promise<{ code: number | null; events: Record<string, unknown>[] }> {
    const dir = tempDir('cli-signal-')
    const productsFile = join(dir, 'products.json')
    writeFileSync(productsFile, JSON.stringify({ version: 1, products: [{ id: 'p', route: 'GET /x', price: '10000', description: 'A test product.' }] }))
    const env = {
      PATH: process.env.PATH ?? '',
      NETWORK: 'eip155:84532',
      PAY_TO,
      OPERATOR_NAME: 'Test operator',
      PRODUCTS_FILE: productsFile,
      PAYMENTS_DB: join(dir, 'payments.sqlite'),
      UPSTREAM_BASE_URL: 'http://127.0.0.1:9',
      UPSTREAM_API_KEY: UPSTREAM_KEY,
      CDP_API_KEY_ID: 'cdp-key-id',
      CDP_API_KEY_SECRET: CDP_SECRET,
      RPC_URL: 'http://127.0.0.1:1',
      PORT: '0',
      HOST: '127.0.0.1',
    }
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bundle], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let sent = false
      const kill = setTimeout(() => child.kill('SIGKILL'), 20_000)
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8')
        if (!sent && out.includes('"event":"started"')) {
          sent = true
          child.kill(signal)
        }
      })
      child.on('error', reject)
      child.on('exit', (code) => {
        clearTimeout(kill)
        const events = out
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as Record<string, unknown>)
        resolve({ code, events })
      })
    })
  }

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    it(`${signal} logs the stop and exits 0`, async () => {
      const { code, events } = await stopWith(signal)
      expect(code).toBe(0)
      expect(events.map((e) => e.event)).toEqual(['started', 'stopping', 'stopped'])
      expect(events[1]).toMatchObject({ signal, in_flight: 0, drain_limit_s: 290 })
      expect(events[2]).toMatchObject({ cut_at_limit: 0 })
    }, 30_000)
  }
})

describe('the commands that need no configuration', () => {
  it('runs with no setting at all, opens no store and writes no file', () => {
    const dir = tempDir('cli-empty-')
    for (const args of [['--help'], ['--version'], ['example-products'], ['example-settings']]) {
      const { status } = runCli(args, {}, dir)
      expect(status).toBe(0)
    }
    expect(readdirSync(dir)).toEqual([])
  })
})
