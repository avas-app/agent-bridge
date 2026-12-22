#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { version } from '../../package.json'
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
import { timeoutFlag, transportFlag } from './flags'
import { HELP, commandHelp, isCommand, unknownCommand } from './help'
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
import { doctorCommand } from './doctor/doctor'
import { appDaemonCommand } from './daemon/cli'
import { nodeIo, runInit } from './init/index'
import { mcpMain } from './mcp/run'
import type { OpenOptions } from './client/open'
import { withPage } from './web-page/page'
import { scanBundles } from '../shared/assert-absent'
import { runMain } from '../shared/run-main'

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
      version: { type: 'boolean', short: 'v' },
    },
  })
  const [command, ...rest] = positionals
  if (values.version) {
    console.log(version)
    return
  }
  const about = command === 'help' ? rest[0] : values.help ? command : undefined
  if (about !== undefined && about !== DAEMON_COMMAND) {
    if (!isCommand(about)) throw new Error(unknownCommand(about))
    process.stdout.write(commandHelp(about))
    return
  }
  if (!command || command === 'help' || values.help) {
    process.stdout.write(HELP)
    return
  }
  if (!isCommand(command) && command !== DAEMON_COMMAND) throw new Error(unknownCommand(command))
  // `dials wait --timeout` is in seconds and checks itself.
  const dialsWait = command === 'dials' && rest[0] === 'wait'
  // `doctor` and `devices` don't check flags they have no use for.
  const usesTimeout = !dialsWait && command !== 'doctor' && command !== 'devices'
  const options: ConnectOptions = {
    metro: values.metro,
    device: values.device,
    transport: command === 'doctor' ? undefined : transportFlag(values.transport),
    timeoutMs: usesTimeout ? timeoutFlag(values.timeout) : undefined,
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
    case 'doctor':
      process.exitCode = await doctorCommand(values)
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
      return mcpMain(values, options, version)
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
  }
}

runMain(main)
