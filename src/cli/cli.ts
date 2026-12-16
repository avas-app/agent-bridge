#!/usr/bin/env node
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import {
  type AgentBridge,
  AgentBridgeCallError,
  type ConnectOptions,
  connect,
  type LogEntry,
  listDevices,
} from './client/index'
import { type FlowRun, parseScenarioFlag, runFlows } from './flows/flow'
import { checkRunFlags, failedRun, loadFlows, logToStderr, selectFlows, writeReport } from './flows/flow-cli'
import { resolveFlowFiles } from './flows/flow-files'
import { renderJson, renderJunit } from './flows/flow-report'
import { parseCallArgv, readArgFile, runBatch } from './client/batch'
import { daemonStatus } from './client/daemon'
import { metroHost } from './client/discover'
import { logLine } from './client/log-lines'
import { assertListening, noAppHint } from './client/metro-hint'
import { renderResult, renderText } from './client/output'
import { isSnapshotText, withCompactSnapshot } from './client/snapshot-format'
import { DEFAULT_HISTORY_FILE, runRepl } from './client/repl'
import {
  DAEMON_COMMAND,
  daemonMain,
  sessionCommand,
  sessionFor,
} from './session/cli'
import {
  createActivityHook,
  sessionHookWarning,
  withActivityHook,
} from './client/activity-hook'
import { hookMarker, projectRoot } from './session/state'
import { connectSession } from './session/client'
import { dialsCommand } from './dials-panel/cli'
import { appDaemonCommand } from './daemon/cli'
import { nodeIo, runInit } from './init/index'
import { mcpMain } from './mcp/run'
import type { OpenOptions } from './client/open'
import { withPage } from './web-page/page'
import { scanBundles } from '../shared/assert-absent'
import { runMain } from '../shared/run-main'

const HELP = `agent-bridge: drive a running React Native app from an agent

Usage
  agent-bridge init                       Set up this app: install, write the dev-only bridge
                                          file and a smoke flow, print the line to mount it. In a NitroUI
                                          or native iOS/Android project it only prints the steps
  agent-bridge devices                    Apps connected to the daemon or to Metro
  agent-bridge tools                      Tools the app exposes
  agent-bridge call <tool> [args]         Call a tool. args: a JSON array, or one JSON value
  agent-bridge call <tool> @args.json     Same, read from a file (@- is stdin): no argv size limit
  agent-bridge call <tool> '"/feed"' @feed.json
                                          With several words each is one argument; @file is
                                          that file's JSON. A string starting with @: '"@user"'
  agent-bridge call --batch               Read \`tool args\` lines from stdin (args may be @file); one JSON line per call, one connection
  agent-bridge repl                       Interactive prompt (history, tab completion, .help). With
                                          stdin not a terminal it behaves like call --batch
  agent-bridge run <flow|dir|glob>...     Run flows in order on one connection: export default
                                          async ({ step, call, expect }) => {}. A directory means
                                          its *.flow.mjs. Each flow ends with bridge.restore, even
                                          on failure (--keep skips it); a scenario export is
                                          applied first. Exits 1 if any flow failed
  agent-bridge run <flow...> --open <url> [--headed]
                                          Open a web page in a muted headless browser, wait for its
                                          bridge on the daemon, run the flows, close the browser
  agent-bridge scenarios                  Scenarios the app defines (scenario.apply applies one)
  agent-bridge mcp                        Serve the app's tools as an MCP server on stdio (add to your agent's MCP
                                          config). Uses this project's session, or starts one and
                                          runs bridge.restore on exit (--keep: don't)
  agent-bridge daemon [--host <addr>] [--port <n>] [--token <secret>|auto]
                                          For apps that dial out with daemonTransport() (see docs/protocol.md).
                                          Listens on 127.0.0.1:8099; any other --host needs --token
                                          (16+ characters, or auto to make one)
  agent-bridge assert-absent <files...>   Fail if a release build contains the bridge: JS bundles,
                                          .apk, .aab, .ipa, .app, .xcarchive

Sessions: one connection for all of an agent's calls
  agent-bridge session start [--name n] [--idle 15m]   Connect once in the background
  agent-bridge session stop [--name n] [--keep]        bridge.restore (unless --keep), then end
  agent-bridge session stop --dry-run                  List what bridge.restore would undo; keep running
  agent-bridge session list | status [--name n]
  call, tools, repl and run use this project's running session (the only one, or the one
  matching --metro/--device), and print its name. With several, pass --session <name>.

Dials: tune values live from a web panel (see docs/dials.md)
  agent-bridge dials list [--json]        App dials merged with the saved picks
  agent-bridge dials resume               Apply the saved picks to the app
  agent-bridge dials clear [id...]        Drop saved picks (after the values are committed)
  agent-bridge dials check [--live]       Exit 1 if dial.* calls are left in source (--live: app dials with no source call)
  agent-bridge dials serve [--port N] [--host H] [--tailscale] [--screenshot-cmd '<cmd {out}>'] [--outline <color>] [--new-key] [--idle 8h] [--no-session] [--open <url> [--headed]] [--exec '<cmd>']
                                          Panel server; prints one URL with a key (kept in .agent-bridge/dials-key; --new-key replaces it).
                                          Starts a session (--metro/--device) if the project has none and stops it on exit; --no-session skips that.
                                          --open opens a web page (as run --open does) and keeps it open with the panel.
                                          --exec runs <cmd> on each Commit (JSON on stdin, $DIALS_COMMIT_ID), in place of dials wait
  agent-bridge dials wait [--timeout <s>] [--json]   Block until the panel asks for a commit (exit 2 on timeout)
  agent-bridge dials show [--json]                    The current commit request and its status
  agent-bridge dials commit-status <writing|done|failed|cancelled> [<id>] [--message <text>] [--reload]
  agent-bridge dials cancel                            Cancel a commit that is stuck

Options
  --metro <host:port>    Metro dev server (env AGENT_BRIDGE_METRO, default localhost:8081)
  --device <text>        Pick an app when several are connected
  --transport <name>     auto (default), daemon, expo or cdp
  --timeout <ms>         Per-call timeout (default 10000)
  --on-activity <cmd>    Shell command run after a call, at most once a minute (env AGENT_BRIDGE_ON_ACTIVITY)
  --out <file>           call: write the result to a file and print its size and shape
                         (--batch: a directory, one <n>-<tool>.json per call)
                         run: the report file (with --reporter json|junit)
                         a result with an \`image\` data URL is saved to a file and printed as { path, mimeType, bytes }
  --stop-on-error        call --batch: stop after the first failed call
  --full                 call: print results over 32 KB instead of a summary
  --json                 call screen.snapshot: print JSON with rects, not one line per element (call --batch and repl stay JSON)
                         (--out also writes JSON)
  --strict               run: fail a flow if the app logged an error
  --bail                 run: stop at the first failed flow
  --grep <text>          run: only flows whose name or path (relative to here) contains text
  --open <url>           run, dials serve: open this web page and use it (needs \`agent-bridge daemon\`)
  --headed               with --open: show the browser window
  --keep                 run: no bridge.restore after each flow (session stop: keep the session)
  --reporter <name>      run: text (default), json or junit; step lines and flow output go to stderr
  --scenario <name>      run: also apply this scenario (repeatable). Options as
                         JSON after "=": --scenario 'signedIn={"user":{"name":"Ada"}}'
  --session <name>       Use this session (env AGENT_BRIDGE_SESSION)
  --no-session           Connect directly even if a session is running

init options
  --dir <path>           The app (default: the current directory)
  --out <file>           Bridge file path, inside the app (default src/dev/agent-bridge.tsx, or dev/)
  --dry-run              Print what it would do and the files; change nothing
  --force                Regenerate files init wrote that are still unedited (edited ones get a .new copy)
  --no-install           Print the install command instead of running it
  --no-skill             Don't run \`npx skills add avas-app/agent-bridge\`
  --network, --no-network  Wire networkTools into a new bridge file (asked in a terminal; off otherwise)
  --json                 Machine-readable report on stdout; never prompts
  --yes, -y              Never prompt
`

/** Errors a failed call brought back, for printing before the failure. */
const failedLogs = (error: unknown): LogEntry[] =>
  error instanceof AgentBridgeCallError ? error.logs : []

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      metro: { type: 'string' },
      device: { type: 'string' },
      transport: { type: 'string' },
      timeout: { type: 'string' },
      'on-activity': { type: 'string' },
      strict: { type: 'boolean' },
      out: { type: 'string' },
      full: { type: 'boolean' },
      batch: { type: 'boolean' },
      'stop-on-error': { type: 'boolean' },
      scenario: { type: 'string', multiple: true },
      bail: { type: 'boolean' },
      grep: { type: 'string' },
      reporter: { type: 'string' },
      name: { type: 'string' },
      idle: { type: 'string' },
      keep: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      session: { type: 'string' },
      'no-session': { type: 'boolean' },
      dir: { type: 'string' },
      force: { type: 'boolean' },
      'no-install': { type: 'boolean' },
      'no-skill': { type: 'boolean' },
      network: { type: 'boolean' },
      'no-network': { type: 'boolean' },
      json: { type: 'boolean' },
      live: { type: 'boolean' },
      port: { type: 'string' },
      host: { type: 'string' },
      tailscale: { type: 'boolean' },
      token: { type: 'string' },
      'new-key': { type: 'boolean' },
      'no-reload': { type: 'boolean' },
      reload: { type: 'boolean' },
      message: { type: 'string' },
      'screenshot-cmd': { type: 'string' },
      outline: { type: 'string' },
      exec: { type: 'string' },
      open: { type: 'string' },
      headed: { type: 'boolean' },
      // Internal: `dials serve --open` to its session process.
      'app-id': { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, ...rest] = positionals
  if (!command || values.help) {
    process.stdout.write(HELP)
    return
  }
  const options: ConnectOptions = {
    metro: values.metro,
    device: values.device,
    transport: values.transport as ConnectOptions['transport'],
    timeoutMs: values.timeout ? Number(values.timeout) : undefined,
  }
  /** `app`: connect to this daemon app directly, whatever session is running. */
  const withBridge = async (
    fn: (bridge: AgentBridge) => Promise<void>,
    app?: { id: string; stop: AbortSignal },
  ) => {
    const session = app ? null : sessionFor(values)
    if (session)
      console.error(
        `Using session "${session.name}" (${session.device.name} on ${session.metro})`,
      )
    const warning =
      session && sessionHookWarning(session, values['on-activity'])
    if (warning) console.error(`warning: ${warning}`)
    const project = projectRoot()
    const direct: ConnectOptions & Pick<OpenOptions, 'follow'> = app
      ? { ...options, device: app.id, transport: 'daemon', follow: app.stop }
      : options
    const opened = session
      ? await connectSession({
          name: session.name,
          timeoutMs: options.timeoutMs,
        })
      : await connect(direct)
    const bridge = withActivityHook(
      opened,
      createActivityHook({
        command: values['on-activity'],
        // A session runs the variable's command itself.
        useEnv: !session,
        cwd: project,
        // A one-off call exits before its command ends; the marker carries a failure to the next call.
        marker: session ? undefined : hookMarker(project),
        report: (text) => console.error(`warning: ${text}`),
      }),
    )
    try {
      await fn(bridge)
    } finally {
      bridge.close()
    }
  }

  const batch = async (bridge: AgentBridge) => {
    const { failed } = await runBatch(bridge, process.stdin, {
      stopOnError: values['stop-on-error'],
      full: values.full,
      outDir: values.out,
    })
    if (failed) process.exitCode = 1
  }

  switch (command) {
    case 'init':
      process.exitCode = await runInit(
        {
          dir: values.dir,
          out: values.out,
          dryRun: values['dry-run'],
          force: values.force,
          install: !values['no-install'],
          skill: !values['no-skill'],
          network: values.network ? true : values['no-network'] ? false : undefined,
          json: values.json,
          yes: values.yes,
        },
        nodeIo(),
      )
      return
    case 'devices': {
      const devices = await listDevices(options)
      const daemon = devices.length ? null : await daemonStatus()
      if (daemon) {
        console.log('No apps connected.')
        console.error(`The daemon is waiting for apps on ${daemon.listening}.`)
      } else if (!devices.length) {
        const metro = metroHost(options.metro)
        await assertListening(metro)
        console.log('No apps connected.')
        console.error(await noAppHint(metro))
      }
      const width = Math.max(5, ...devices.map((d) => d.transport.length))
      for (const d of devices) {
        const extra =
          d.tools !== undefined ? `  ${d.tools} tools  ${d.deviceId}` : ''
        console.log(`${d.transport.padEnd(width)} ${d.name}${extra}`)
      }
      return
    }
    case 'tools':
      return withBridge(async (bridge) => {
        console.log(`${bridge.device.name} via ${bridge.transport}`)
        for (const t of bridge.tools())
          console.log(`  ${t.name.padEnd(22)} ${t.description ?? ''}`)
      })
    case 'call': {
      if (values.batch) {
        if (rest.length)
          throw new Error('call --batch reads calls from stdin; pass no tool')
        return withBridge((bridge) => batch(bridge))
      }
      const [tool, ...words] = rest
      if (!tool) throw new Error('Usage: agent-bridge call <tool> [args]')
      if (words.filter((w) => w === '@-').length > 1)
        throw new Error('Only one argument can be @- (stdin)')
      // Parsed before connecting, so a bad file fails fast.
      const stdin = words.includes('@-') ? await readStdin() : ''
      const args = parseCallArgv(words, (path) =>
        path === '-' ? stdin : readArgFile(path),
      )
      return withBridge(async (bridge) => {
        const { value, ms, appMs, logs, notice } = await bridge
          .timed(tool, ...withCompactSnapshot(tool, args, values.json || !!values.out))
          .catch((error: unknown) => {
            for (const e of failedLogs(error)) console.error(logLine(e))
            throw error
          })
        console.log(
          isSnapshotText(tool, value)
            ? await renderText(value, { out: values.out, full: values.full, tool })
            : await renderResult(value, { out: values.out, full: values.full, tool }),
        )
        for (const e of logs) console.error(logLine(e))
        if (notice) console.error(`Warning: ${notice}`)
        console.error(
          `${tool} via ${bridge.transport}: ${ms.toFixed(1)} ms round trip, ${appMs} ms in the app`,
        )
      })
    }
    case 'repl':
      if (values.out)
        throw new Error(
          'repl has no --out; use `call --batch --out <dir>` to write results to files',
        )
      return withBridge(async (bridge) => {
        if (!process.stdin.isTTY) return batch(bridge)
        // Prompt and colours only when someone is looking at the output.
        await runRepl(bridge, {
          input: process.stdin,
          output: process.stdout,
          tty: !!process.stdout.isTTY,
          historyFile: DEFAULT_HISTORY_FILE,
          full: values.full,
        })
      })
    case 'run': {
      if (!rest.length)
        throw new Error('Usage: agent-bridge run <flow file | directory | glob>...')
      const machine = checkRunFlags({ reporter: values.reporter, out: values.out })
      const open = values.open
      if (values.headed && open === undefined) throw new Error('--headed needs --open <url>')
      if (open !== undefined) {
        const clash = (['metro', 'device', 'session'] as const).find((f) => values[f])
        if (clash) throw new Error(`--open picks the app itself; drop --${clash}`)
        if (values.transport && values.transport !== 'daemon')
          throw new Error('--open connects through the daemon; drop --transport')
      }
      const reporter = values.reporter ?? 'text'
      const files = await resolveFlowFiles(rest)
      const { entries: loaded, failures } = await loadFlows(files)
      const entries = selectFlows(loaded, values.grep)
      if (!entries.length && !failures.length) {
        if (!machine) throw new Error(`--grep ${values.grep}: no flow matches`)
        failures.push(failedRun('', `--grep ${values.grep}`, 'no flow matches'))
      }
      // Fail on a bad --out folder now, not after every flow ran.
      if (machine && values.out) await mkdir(dirname(values.out), { recursive: true })
      const extra = (values.scenario ?? []).map(parseScenarioFlag)
      // The report goes to stdout or --out; step lines go to stderr then, so a pipe gets clean JSON or XML.
      const finish = async (runs: FlowRun[]) => {
        const failed = runs.filter((r) => r.status === 'failed')
        if (machine) {
          const doc = reporter === 'json' ? renderJson(runs) : renderJunit(runs)
          if (values.out) await writeReport(values.out, doc)
          else console.log(doc)
        }
        const log = machine ? console.error : console.log
        if (runs.length > 1 || machine) {
          log('')
          for (const r of runs)
            log(
              `${r.status === 'passed' ? 'PASS' : r.status === 'failed' ? 'FAIL' : 'SKIP'} ${r.name}${r.status === 'skipped' ? '' : ` (${(r.ms / 1000).toFixed(1)} s)`}${r.error ? `: ${r.error}` : ''}`,
            )
          const count = (st: string) => runs.filter((r) => r.status === st).length
          log(
            `${count('passed')} passed, ${failed.length} failed${count('skipped') ? `, ${count('skipped')} skipped` : ''}`,
          )
        }
        if (failed.length) process.exitCode = 1
      }
      // Set with --open: aborts on Ctrl-C or when the browser goes away.
      let stop: AbortSignal | undefined
      let stoppedBy: number | undefined
      const execute = (bridge: AgentBridge) =>
        runFlows(bridge, entries, {
          scenarios: extra,
          strict: values.strict,
          bail: values.bail,
          keep: values.keep,
          signal: stop,
          single: entries.length === 1 && !machine,
          print: machine ? (line) => console.error(line) : undefined,
        })
      let runs: FlowRun[]
      if (!entries.length) runs = []
      else {
        try {
          const run = (bridge: AgentBridge) => (machine ? logToStderr(() => execute(bridge)) : execute(bridge))
          let result: FlowRun[] = []
          const connected = async (bridge: AgentBridge) => {
            result = await run(bridge)
          }
          if (open === undefined) await withBridge(connected)
          else
            await withPage(
              open,
              { headed: values.headed, onStop: (code) => (stoppedBy = code) },
              (app, signal) => {
                stop = signal
                return withBridge(connected, { id: app.installId ?? app.deviceId, stop: signal })
              },
            )
          runs = result
        } catch (error) {
          // Connecting failed: nothing ran, but CI still gets a report saying why.
          if (!machine && !stoppedBy) throw error
          const why = error instanceof Error ? error.message : String(error)
          if (!machine) console.error(why)
          runs = entries.map((e) => failedRun(e.file, e.name, why))
        }
      }
      await finish([...failures, ...runs])
      if (stoppedBy) process.exitCode = stoppedBy
      return
    }
    case 'scenarios':
      return withBridge(async (bridge) => {
        if (!bridge.tools().some((t) => t.name === 'scenario.list')) {
          console.log(
            `${bridge.device.name} defines no scenarios (pass \`scenarios\` to useAgentBridge).`,
          )
          return
        }
        const list = await bridge.call<
          Array<{ name: string; description?: string; options?: unknown; active: boolean }>
        >('scenario.list')
        console.log(`${bridge.device.name} via ${bridge.transport}`)
        for (const s of list) {
          console.log(
            `  ${s.name.padEnd(20)} ${s.active ? '(active) ' : ''}${s.description ?? ''}`,
          )
          if (s.options)
            console.log(`  ${''.padEnd(20)} options: ${JSON.stringify(s.options)}`)
        }
      })
    case 'mcp':
      return mcpMain(
        values,
        options,
        (createRequire(import.meta.url)('@avasapp/agent-bridge/package.json') as { version: string })
          .version,
      )
    case 'dials':
      return dialsCommand(rest[0], rest.slice(1), values, (fn) => withBridge(fn))
    case 'session':
      return sessionCommand(rest[0], values)
    case 'daemon':
      return appDaemonCommand(values)
    case DAEMON_COMMAND:
      return daemonMain(values)
    case 'assert-absent': {
      if (!rest.length)
        throw new Error('Usage: agent-bridge assert-absent <bundles or app archives...>')
      const { found, scanned, code } = await scanBundles(rest)
      if (found.length) {
        console.error(
          `agent-bridge is in a release build: ${found.join(', ')}`,
        )
        process.exitCode = 1
      } else {
        const kinds = Object.entries(code).map(([kind, n]) => `${n} ${kind}`)
        console.log(
          `agent-bridge is absent from ${rest.length} file(s): scanned ${scanned}, code: ${kinds.join(', ') || 'none'}.`,
        )
      }
      return
    }
    default:
      throw new Error(`Unknown command "${command}".\n\n${HELP}`)
  }
}

runMain(main)
