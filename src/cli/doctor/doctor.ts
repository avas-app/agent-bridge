// `agent-bridge doctor`: read-only checks of the setup. Never starts a session or calls a tool.
import { createConnection } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { engines, version } from '../../../package.json'
import type { DeviceInfo } from '../../shared/protocol'
import { connectCdp } from '../client/cdp'
import { daemonStatus } from '../client/daemon'
import { type CdpTarget, explicitMetro, listCdpTargets, metroHost } from '../client/discover'
import { listExpoDevices } from '../client/expo'
import { findMetros } from '../client/metro-hint'
import { olderThan } from '../client/runtime-handoff'
import { PACKAGE } from '../init/detect'
import { type SessionResponse, encodeLine } from '../session/protocol'
import { type SessionState, inProject, listSessions, projectRoot } from '../session/state'
import { type Project, isOwnPackage, readProject } from './project'

export type Check = {
  name: 'node' | 'package' | 'bridge' | 'metro' | 'daemon' | 'session' | 'app'
  status: 'ok' | 'warn' | 'fail'
  message: string
  /** What to do, unless ok. */
  fix?: string
}

export type DoctorOptions = {
  dir?: string
  metro?: string
  device?: string
  nodeVersion?: string
}

type App = { name: string; platform: string; tools: number; via: 'daemon' | 'expo' | 'cdp'; id: string }

const STEP_MS = 2500

const ok = (name: Check['name'], message: string): Check => ({ name, status: 'ok', message })
const warn = (name: Check['name'], message: string, fix: string): Check => ({ name, status: 'warn', message, fix })
const fail = (name: Check['name'], message: string, fix: string): Check => ({ name, status: 'fail', message, fix })

/** `work`, or `fallback` when it fails or takes longer than `ms`. */
function within<T>(work: Promise<T>, fallback: T, ms = STEP_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work.catch(() => fallback),
    new Promise<T>((done) => {
      timer = setTimeout(() => done(fallback), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

function nodeCheck(found: string): Check {
  const min = engines.node.replace(/^>=\s*/, '')
  return olderThan(found, min)
    ? fail('node', `Node ${found}, but agent-bridge needs ${engines.node}`, `Use Node ${min} or newer`)
    : ok('node', `Node ${found}`)
}

function packageCheck({ dir, kind, apps, installed }: Project): Check | null {
  if (kind === 'monorepo')
    return warn('package', 'This is a monorepo root, so the app was not checked', `Run doctor with ${apps.map((a) => `--dir ${a}`).join(' or ')}`)
  if (kind === 'none' || kind === 'native' || isOwnPackage(dir)) return null
  if (!installed)
    return fail('package', `${PACKAGE} is not installed here`, kind === 'rn' ? `npx ${PACKAGE} init` : `npm install -D ${PACKAGE}`)
  return installed === version
    ? ok('package', `${PACKAGE} ${installed}`)
    : warn('package', `The project has ${installed}, this CLI is ${version}`, 'Run ./node_modules/.bin/agent-bridge, or update the dependency')
}

function bridgeCheck({ kind, bridge }: Project, appAnswers: boolean): Check | null {
  if (kind !== 'rn' && kind !== 'web' && kind !== 'nitro') return null
  if (bridge.length) return ok('bridge', `Mounted from ${bridge.join(', ')}`)
  if (appAnswers) return ok('bridge', 'No file found, but the app answers')
  return warn(
    'bridge',
    'No file in src/, app/, lib/ or dev/ calls useAgentBridge',
    kind === 'rn' ? `npx ${PACKAGE} init` : 'Call useAgentBridge in a dev-only component (see the README)',
  )
}

async function metroAnswers(metro: string): Promise<boolean> {
  try {
    const res = await fetch(`http://${metro}/status`, { signal: AbortSignal.timeout(1500) })
    return (await res.text()).includes('packager-status:running')
  } catch {
    return false
  }
}

async function metroCheck(metro: string): Promise<Check> {
  const found = await findMetros(metro)
  const [first] = found
  if (!first)
    return fail('metro', `Metro does not answer on ${metro}`, 'Start Metro, or pass --metro <host:port> (env AGENT_BRIDGE_METRO)')
  const where = found.map((f) => `${f.metro}${f.apps.length ? ` (${f.apps.join(', ')})` : ''}`).join('; ')
  return fail('metro', `Metro does not answer on ${metro}, but does on ${where}`, `Pass --metro ${first.metro} or set AGENT_BRIDGE_METRO=${first.metro}`)
}

/** A session's `info` reply, which neither reaches the app nor counts as use. */
function sessionInfo(session: SessionState): Promise<SessionResponse | null> {
  return new Promise((done) => {
    const socket = createConnection(session.socket)
    const finish = (reply: SessionResponse | null) => {
      clearTimeout(timer)
      socket.destroy()
      done(reply)
    }
    const timer = setTimeout(() => finish(null), STEP_MS)
    socket.on('error', () => finish(null))
    socket.on('close', () => finish(null))
    const lines = createInterface({ input: socket })
    lines.on('error', () => {})
    lines.on('line', (line) => finish(JSON.parse(line) as SessionResponse))
    socket.once('connect', () => socket.write(encodeLine({ id: 1, op: 'info' })))
  })
}

const targetLabel = (t: CdpTarget) => `${t.title}${t.deviceName ? ` [${t.deviceName}]` : ''}`

const sameApp = (session: SessionState, app: DeviceInfo) =>
  app.name === session.device.name && app.platform === session.device.platform

async function sessionCheck(session: SessionState, daemonApps: DeviceInfo[]) {
  const reply = await sessionInfo(session)
  const stop = `agent-bridge session stop --name ${session.name}`
  if (!reply?.device) return { check: warn('session', `Session "${session.name}" does not answer`, stop) }
  const connected =
    session.transport === 'daemon'
      ? daemonApps.some((d) => sameApp(session, d))
      : session.transport === 'expo'
        ? (await within(listExpoDevices(session.metro), [])).some((d) => sameApp(session, d))
        : (await within(listCdpTargets(session.metro), [])).some((t) => session.device.name.endsWith(`(${targetLabel(t)})`))
  const label = `Session "${session.name}": ${session.device.name} via ${session.transport}`
  return connected
    ? { check: ok('session', `${label}, connected`), device: reply.device }
    : { check: warn('session', `${label}, app not connected`, `Open the app (the next call reconnects), or ${stop}`) }
}

/** Asks each debugger target whether the bridge is in it. */
async function probeCdp(metro: string, targets: CdpTarget[]) {
  const apps: App[] = []
  let why = ''
  await Promise.all(
    targets.slice(0, 3).map(async (target) => {
      try {
        const conn = await connectCdp(metro, targetLabel(target), AbortSignal.timeout(STEP_MS))
        const { name, platform, tools, deviceId } = conn.device
        apps.push({ name, platform, tools: tools.length, via: 'cdp', id: deviceId })
        conn.close()
      } catch (error) {
        why = error instanceof Error ? error.message : String(error)
      }
    }),
  )
  return { apps, why }
}

const appRow = (via: App['via']) => (d: DeviceInfo): App => ({
  name: d.name,
  platform: d.platform,
  tools: d.tools.length,
  via,
  id: d.deviceId,
})

export async function doctor(options: DoctorOptions = {}): Promise<Check[]> {
  const root = projectRoot(resolve(options.dir ?? process.cwd()))
  const project = readProject(root)
  const metro = metroHost(options.metro)
  const asked = !!explicitMetro(options.metro)
  const needsMetro = asked || project.kind === 'rn' || project.kind === 'monorepo'

  const [daemon, metroUp] = await Promise.all([
    within(daemonStatus(), null),
    needsMetro || project.kind === 'none' ? metroAnswers(metro) : false,
  ])
  const daemonApps = daemon?.apps ?? []
  const sessions = listSessions().filter((s) => inProject(s.project, root))
  const [expo, targets, checked] = await Promise.all([
    metroUp ? within(listExpoDevices(metro), []) : [],
    metroUp ? within(listCdpTargets(metro), []) : [],
    Promise.all(sessions.map(async (session) => ({ session, ...(await sessionCheck(session, daemonApps)) }))),
  ])

  let apps: App[] = [...daemonApps.map(appRow('daemon')), ...expo.map(appRow('expo'))]
  let why = ''
  // Before React Native 0.85 a second debugger takes the socket from the first, so leave a session's alone.
  const holder = listSessions().find((s) => s.transport === 'cdp' && s.metro === metro)
  if (holder) {
    for (const { session, device } of checked)
      if (session.name === holder.name && device) apps.push(appRow('cdp')(device))
    if (!apps.length) why = `session "${holder.name}" holds the debugger`
  } else if (!expo.length && targets.length) {
    const probed = await probeCdp(metro, targets)
    apps.push(...probed.apps)
    why = probed.why
  }
  const wanted = options.device?.toLowerCase()
  if (wanted) apps = apps.filter((a) => `${a.name} ${a.platform} ${a.id}`.toLowerCase().includes(wanted))

  const checks: Array<Check | null> = [nodeCheck(options.nodeVersion ?? process.versions.node)]
  checks.push(packageCheck(project), bridgeCheck(project, apps.length > 0))

  if (metroUp) checks.push(ok('metro', `Metro answers on ${metro}`))
  else if (needsMetro) {
    const down = await metroCheck(metro)
    // An app on the daemon works without Metro.
    checks.push(apps.length ? { ...down, status: 'warn' } : down)
  }

  if (daemon) {
    const on = daemonApps.map((d) => `${d.name} (${d.platform})`).join(', ')
    checks.push(ok('daemon', `Listening on ${daemon.listening}; ${on ? `apps: ${on}` : 'no apps'}`))
  } else if (project.usesDaemon) {
    checks.push(fail('daemon', 'No daemon is running, and this app connects through it', 'agent-bridge daemon'))
  }

  if (!checked.length) checks.push(ok('session', 'No session for this project'))
  else checks.push(...checked.map((c) => c.check))

  for (const a of apps) checks.push(ok('app', `${a.name} (${a.platform}), ${a.tools} tool${a.tools === 1 ? '' : 's'}, via ${a.via}`))
  if (!apps.length) {
    if (targets.length && !wanted)
      checks.push(
        fail(
          'app',
          `Metro sees ${targets.map(targetLabel).join('; ')}, but the bridge does not answer${why && ` (${why})`}`,
          'Mount useAgentBridge and reload; a release build has no bridge',
        ),
      )
    else
      checks.push(
        fail(
          'app',
          wanted ? `No app matching "${options.device}" answers` : 'No app answers',
          project.kind === 'web' ? 'Open the page with `agent-bridge daemon` running' : 'Open a dev build of the app with the bridge mounted',
        ),
      )
  }
  return checks.filter((c): c is Check => c !== null)
}

export function formatChecks(checks: Check[]): string {
  return checks
    .map((c) => `${c.status.padEnd(5)} ${c.name.padEnd(8)} ${c.message}${c.fix ? `\n               fix: ${c.fix}` : ''}`)
    .join('\n')
}

/** Prints the checks and returns the exit code: 1 only when one failed. */
export async function doctorCommand(flags: DoctorOptions & { json?: boolean }): Promise<number> {
  const checks = await doctor(flags)
  const failed = checks.some((c) => c.status === 'fail')
  console.log(flags.json ? JSON.stringify({ ok: !failed, checks }, null, 2) : formatChecks(checks))
  return failed ? 1 : 0
}
