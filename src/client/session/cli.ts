// The `agent-bridge session ...` commands and the hidden daemon entry point.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

import type { ResultMessage } from '../../shared/protocol'
import type { TransportName } from '../connection'
import { ACTIVITY_ENV } from '../activity-hook'
import { openLink } from '../daemon'
import { explicitMetro, metroHost } from '../discover'
import { sessionRequest } from './client'
import { runSessionDaemon } from './daemon'
import {
  type SessionState,
  checkName,
  formatDuration,
  isAlive,
  listSessions,
  parseDuration,
  pickSession,
  readSession,
  sessionFiles,
  writePrivate,
} from './state'

export const DAEMON_COMMAND = '__session-daemon'

export type SessionFlags = {
  metro?: string
  device?: string
  transport?: string
  timeout?: string
  name?: string
  idle?: string
  keep?: boolean
  'on-activity'?: string
  'dry-run'?: boolean
  session?: string
  'no-session'?: boolean
}

/** The session `call`, `tools`, `repl` and `run` should go through, or null to connect directly. */
export function sessionFor(
  flags: SessionFlags,
  skip?: (session: SessionState) => boolean,
): SessionState | null {
  if (flags['no-session']) return null
  return pickSession({
    name: flags.session ?? process.env.AGENT_BRIDGE_SESSION,
    metro: explicitMetro(flags.metro),
    device: flags.device,
    transport: flags.transport,
    skip,
  })
}

const describeRestore = (restore: ResultMessage | null | undefined) => {
  if (!restore) return 'App state kept (--keep).'
  if (restore.ok) return `bridge.restore: ${JSON.stringify(restore.value)}`
  if (/Unknown tool/.test(restore.error))
    return 'The app has no bridge.restore; nothing was undone.'
  return `bridge.restore failed: ${restore.error}`
}

/** The one session a stop/status means: named, the only one, or the only match. */
function chosen(flags: SessionFlags): SessionState {
  const name = flags.name ?? flags.session ?? process.env.AGENT_BRIDGE_SESSION
  if (name) {
    const state = readSession(checkName(name))
    if (!state) throw new Error(`No session named "${name}" is running`)
    return state
  }
  const all = listSessions()
  if (all.length === 1) return all[0] as SessionState
  const match = sessionFor({ ...flags, session: undefined })
  if (match) return match
  throw new Error(
    all.length
      ? `Several sessions are running (${all.map((s) => s.name).join(', ')}); pass --name`
      : 'No session is running',
  )
}

function freeName(base = 'default'): string {
  const taken = new Set(listSessions().map((s) => s.name))
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`
  return name
}

/** Spawns a session daemon in `cwd` (its project) and resolves once it has connected. */
export async function startSession(
  flags: SessionFlags,
  { cwd, base }: { cwd?: string; base?: string } = {},
): Promise<SessionState> {
  const name = checkName(flags.name ?? freeName(base))
  const running = readSession(name)
  if (running)
    throw new Error(`Session "${name}" is already running (pid ${running.pid})`)
  const files = sessionFiles(name)
  rmSync(files.error, { force: true })

  const args = [
    DAEMON_COMMAND,
    '--name',
    name,
    '--metro',
    metroHost(flags.metro),
  ]
  args.push('--idle', String(parseDuration(flags.idle ?? '15m')))
  if (flags.device) args.push('--device', flags.device)
  if (flags.transport) args.push('--transport', flags.transport)
  if (flags.timeout) args.push('--timeout', flags.timeout)
  const child = spawn(
    process.execPath,
    [...process.execArgv, resolve(process.argv[1] as string), ...args],
    {
      detached: true,
      stdio: 'ignore',
      cwd,
      windowsHide: true,
      // By environment, so the command isn't in the daemon's argv (`ps`).
      env: flags['on-activity']
        ? { ...process.env, [ACTIVITY_ENV]: flags['on-activity'] }
        : process.env,
    },
  )

  // Ready when the daemon has written its state; failed when it wrote an error.
  const state = await new Promise<SessionState>((resolve, reject) => {
    const deadline = Date.now() + 30_000
    let exited = false
    child.once('exit', () => {
      exited = true
    })
    const tick = setInterval(() => {
      const ready = readSession(name)
      const failed = existsSync(files.error)
      if (ready && ready.pid === child.pid) {
        clearInterval(tick)
        resolve(ready)
      } else if (failed || exited || Date.now() > deadline) {
        clearInterval(tick)
        if (!exited) child.kill()
        const reason = failed
          ? readFileSync(files.error, 'utf8')
          : exited
            ? `The session exited early; see ${files.log}`
            : `The session didn't connect within 30 s; see ${files.log}`
        rmSync(files.error, { force: true })
        reject(new Error(reason))
      }
    }, 50)
  })
  child.unref()
  return state
}

async function start(flags: SessionFlags) {
  const state = await startSession(flags)
  const idle = state.idleMs
    ? `, stops after ${formatDuration(state.idleMs)} idle`
    : ''
  console.log(
    `Session "${state.name}": ${state.device.name} via ${state.transport}${idle}`,
  )
  console.log(
    '`call`, `tools`, `repl` and `run` go through it; `agent-bridge session stop` undoes and ends it.',
  )
}

/** One line per area: the area, then the detail bridge.pending gave. */
const describePending = (pending: Record<string, unknown>) =>
  Object.entries(pending)
    .map(([area, detail]) =>
      detail === true ? `  ${area}` : `  ${area}: ${JSON.stringify(detail)}`,
    )
    .join('\n')

async function stopThroughDaemon(state: SessionState, keep: boolean) {
  try {
    const link = await openLink()
    try {
      const res = await link.request({ op: 'session.stop', session: state.name, keep }, 60_000)
      return `Stopped session "${state.name}". ${describeRestore(res.restore)}`
    } finally {
      link.close()
    }
  } catch (error) {
    return `Session "${state.name}" didn't stop: ${error instanceof Error ? error.message : String(error)}`
  }
}

async function stop(flags: SessionFlags) {
  const state = chosen(flags)
  const dryRun = !!flags['dry-run']
  const res = await sessionRequest(state, {
    op: 'stop',
    keep: !!flags.keep,
    dryRun,
  }).catch(() => null)
  if (dryRun && (!res || res.error)) {
    // Never SIGTERM here: the daemon's teardown runs bridge.restore.
    console.log(
      `Dry run failed: ${res?.error ?? `session "${state.name}" didn't answer`}. Nothing was stopped or restored; check \`agent-bridge session list\`.`,
    )
    return
  }
  if ((!res || res.error) && state.host === 'daemon') {
    // `pid` is the whole daemon, so no SIGTERM: ask it over its own socket.
    console.log(await stopThroughDaemon(state, !!flags.keep))
    return
  }
  if (!res || res.error) {
    // The daemon isn't answering: SIGTERM runs the same teardown.
    if (isAlive(state.pid)) process.kill(state.pid, 'SIGTERM')
    console.log(`Session "${state.name}" didn't answer; sent it SIGTERM.`)
    return
  }
  if (dryRun && res.restore !== undefined) {
    // A daemon from before --dry-run ignores it and does a real stop.
    console.log(
      `Stopped session "${state.name}": its daemon predates --dry-run, so it stopped and did not just list. ${describeRestore(res.restore)}`,
    )
    return
  }
  if (dryRun) {
    const areas = Object.keys(res.pending ?? {})
    console.log(
      !res.pending
        ? `Session "${state.name}" is still running. The app has no bridge.pending, so nothing can be listed.`
        : areas.length
          ? `Session "${state.name}" is still running. bridge.restore would undo:\n${describePending(res.pending)}`
          : `Session "${state.name}" is still running. Nothing is pending; bridge.restore would undo nothing.`,
    )
    return
  }
  console.log(
    `Stopped session "${state.name}". ${describeRestore(res.restore)}`,
  )
  if (res.pending && Object.keys(res.pending).length)
    console.log(
      `Warning: still pending, and a later bridge.restore will undo it (run store.commit to keep a store as it is):\n${describePending(res.pending)}`,
    )
  if (res.notice) console.log(`Warning: ${res.notice}`)
}

function list() {
  const sessions = listSessions()
  if (!sessions.length) console.log('No sessions.')
  for (const s of sessions) {
    const left = s.idleMs
      ? `${formatDuration(s.lastCallAt + s.idleMs - Date.now())} left`
      : 'no idle limit'
    console.log(
      `${s.name.padEnd(12)} ${s.device.name}  ${s.transport}  ${s.metro}  ${left}  ${s.host === 'daemon' ? 'daemon ' : ''}pid ${s.pid}`,
    )
  }
}

async function status(flags: SessionFlags) {
  const state = chosen(flags)
  const res = await sessionRequest(state, { op: 'info' })
  if (res.error) throw new Error(res.error)
  console.log(
    JSON.stringify({ ...res.state, tools: res.device?.tools.length }, null, 2),
  )
}

export async function sessionCommand(
  sub: string | undefined,
  flags: SessionFlags,
) {
  switch (sub) {
    case 'start':
      return start(flags)
    case 'stop':
      return stop(flags)
    case 'list':
      return list()
    case 'status':
      return status(flags)
    default:
      throw new Error('Usage: agent-bridge session start|stop|list|status')
  }
}

/** The detached process `session start` spawns. Never writes to stdout/stderr. */
export async function daemonMain(flags: SessionFlags) {
  const name = checkName(flags.name ?? 'default')
  let daemon: Awaited<ReturnType<typeof runSessionDaemon>>
  try {
    daemon = await runSessionDaemon({
      name,
      metro: flags.metro,
      device: flags.device,
      transport: flags.transport as 'auto' | TransportName | undefined,
      idleMs: parseDuration(flags.idle ?? '15m'),
      timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
    })
  } catch (error) {
    writePrivate(
      sessionFiles(name).error,
      error instanceof Error ? error.message : String(error),
    )
    process.exit(1)
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
    process.on(signal, () => void daemon.stop())
  await daemon.done
  process.exit(0)
}
