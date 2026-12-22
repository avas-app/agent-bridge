// `agent-bridge doctor`: checks of the setup. Never starts a session or calls a tool.
// A wrong verdict is worse than none: what can't be told is a warning that says "not checked".
import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

import { engines, version } from '../../../package.json'
import type { DeviceInfo } from '../../shared/protocol'
import { daemonStatus } from '../client/daemon'
import { explicitMetro, listCdpTargets, metroHost } from '../client/discover'
import { listExpoDevices } from '../client/expo'
import { findMetros } from '../client/metro-hint'
import { olderThan } from '../client/runtime-handoff'
import { PACKAGE } from '../init/detect'
import { type SessionResponse, encodeLine } from '../session/protocol'
import { type SessionState, inProject, listSessions } from '../session/state'
import { countApps, probeCdp, targetLabel } from './apps'
import { type Project, isOwnPackage, projectDir, readProject } from './project'

export type Check = {
  name: 'node' | 'package' | 'bridge' | 'metro' | 'daemon' | 'session' | 'app' | 'doctor'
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

/** The user's Node: under Bun, `process.versions.node` is Bun's own number. */
async function userNode(): Promise<string | undefined> {
  if (!process.versions.bun) return process.versions.node
  const node = process.env.AGENT_BRIDGE_NODE
  if (!node) return undefined
  const asked = new Promise<string>((done, failed) =>
    execFile(node, ['--version'], (error, stdout) => (error ? failed(error) : done(stdout.trim().replace(/^v/, '')))),
  )
  return within<string | undefined>(asked, undefined)
}

function nodeCheck(found: string | undefined): Check {
  if (!found)
    return warn('node', 'Running on Bun, so Node was not checked', `\`node --version\` must be ${engines.node}`)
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
    `No file in src/, app/, lib/ or dev/ calls useAgentBridge${kind === 'web' ? ' or startAgentBridge' : ''}`,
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
    lines.on('line', (line) => {
      try {
        finish(JSON.parse(line) as SessionResponse)
      } catch {
        finish(null)
      }
    })
    socket.once('connect', () => socket.write(encodeLine({ id: 1, op: 'info' })))
  })
}

const sameApp = (session: SessionState, app: DeviceInfo) =>
  app.name === session.device.name && app.platform === session.device.platform

/** Whether the session's app is there, or undefined when that can't be asked. */
async function sessionConnected(session: SessionState, daemonApps: DeviceInfo[] | undefined) {
  if (session.transport === 'daemon') return daemonApps?.some((d) => sameApp(session, d))
  if (session.transport === 'expo')
    return (await within(listExpoDevices(session.metro), undefined))?.some((d) => sameApp(session, d))
  const targets = await within(listCdpTargets(session.metro), undefined)
  return targets?.some((t) => session.device.name.endsWith(`(${targetLabel(t)})`))
}

async function sessionCheck(session: SessionState, daemonApps: DeviceInfo[] | undefined) {
  const reply = await sessionInfo(session)
  const stop = `agent-bridge session stop --name ${session.name}`
  if (!reply?.device) return { session, check: warn('session', `Session "${session.name}" does not answer`, stop) }
  const connected = await sessionConnected(session, daemonApps)
  const label = `Session "${session.name}": ${session.device.name} via ${session.transport}`
  if (connected) return { session, check: ok('session', `${label}, connected`), device: reply.device }
  return {
    session,
    check:
      connected === undefined
        ? warn('session', `${label}, connection not checked`, `Run \`agent-bridge tools --session ${session.name}\``)
        : warn('session', `${label}, app not connected`, `Open the app (the next call reconnects), or ${stop}`),
  }
}

export async function doctor(options: DoctorOptions = {}): Promise<Check[]> {
  const root = projectDir(options.dir)
  const project = readProject(root)
  const metro = metroHost(options.metro)
  const asked = !!explicitMetro(options.metro)
  const needsMetro = asked || project.kind === 'rn' || project.kind === 'monorepo'

  // For each: null or [] is "none", undefined is "could not ask".
  const [daemon, metroUp] = await Promise.all([
    within(daemonStatus(), undefined),
    needsMetro || project.kind === 'none' ? metroAnswers(metro) : false,
  ])
  let sessions: SessionState[] | undefined
  let unread = ''
  try {
    sessions = listSessions()
  } catch (error) {
    unread = error instanceof Error ? error.message : String(error)
  }
  const [expo, targets, checked] = await Promise.all([
    metroUp ? within(listExpoDevices(metro), []) : [],
    metroUp ? within(listCdpTargets(metro), undefined) : [],
    Promise.all((sessions ?? []).filter((s) => inProject(s.project, root)).map((s) => sessionCheck(s, daemon === null ? [] : daemon?.apps))),
  ])

  const wanted = options.device?.toLowerCase()
  const apps = countApps({
    kind: project.kind,
    wanted,
    daemon: daemon?.apps ?? [],
    expo,
    sessions: checked.flatMap((c) => (c.device ? [{ session: c.session, device: c.device }] : [])),
    ownMetro: needsMetro,
  })
  let unchecked: { why: string; fix: string } | undefined
  let absent = ''
  if (!apps.some((a) => a.sure) && targets?.length) {
    // An app that only may be this project's still keeps the debugger closed.
    const probe = apps.length
      ? { unchecked: 'another app answers', fix: 'Pick one with --device, or run `agent-bridge tools`' }
      : await probeCdp(metro, targets, { wanted, sessions, sure: needsMetro || !!wanted, ms: STEP_MS })
    if ('app' in probe) apps.push(probe.app)
    else if ('absent' in probe) absent = probe.absent
    else unchecked = { why: probe.unchecked, fix: probe.fix }
  }
  const answers = apps.some((a) => a.sure)

  const checks: Array<Check | null> = [nodeCheck(options.nodeVersion ?? (await userNode()))]
  checks.push(packageCheck(project), bridgeCheck(project, answers))

  if (metroUp) checks.push(ok('metro', `Metro answers on ${metro}`))
  else if (needsMetro) {
    const down = await metroCheck(metro)
    // An app on the daemon works without Metro.
    checks.push(answers ? { ...down, status: 'warn' } : down)
  }

  if (daemon) {
    const on = daemon.apps.map((d) => `${d.name} (${d.platform})`).join(', ')
    checks.push(ok('daemon', `Listening on ${daemon.listening}; ${on ? `apps: ${on}` : 'no apps'}`))
  } else if (daemon === undefined) {
    checks.push(warn('daemon', 'The daemon could not be asked: not checked', 'Run `agent-bridge devices`'))
  } else if (project.usesDaemon) {
    const down = fail('daemon', 'No daemon is running, and this app connects through it', 'agent-bridge daemon')
    checks.push(answers ? { ...down, status: 'warn' } : down)
  }

  if (!sessions) checks.push(fail('session', `Sessions could not be read: ${unread}`, 'Check AGENT_BRIDGE_STATE_DIR'))
  else if (!checked.length) checks.push(ok('session', 'No session for this project'))
  else checks.push(...checked.map((c) => c.check))

  for (const a of apps) {
    const text = `${a.name} (${a.platform}), ${a.tools} tool${a.tools === 1 ? '' : 's'}, via ${a.via}`
    checks.push(
      a.sure
        ? ok('app', text)
        : warn('app', `${text}: matched by its kind only, it may be another project's app`, `Pass --device ${JSON.stringify(a.name)} if it is this one`),
    )
  }
  if (unchecked && targets)
    checks.push(warn('app', `Metro sees ${targets.map(targetLabel).join('; ')}: not checked (${unchecked.why})`, unchecked.fix))
  else if (!apps.length) {
    if (absent && targets)
      checks.push(
        fail(
          'app',
          `Metro sees ${targets.map(targetLabel).join('; ')}, but the bridge does not answer (${absent})`,
          'Mount useAgentBridge and reload; a release build has no bridge',
        ),
      )
    else if (!targets || daemon === undefined)
      checks.push(warn('app', 'No app answers so far: not checked (Metro or the daemon could not be asked)', 'Run `agent-bridge devices`'))
    else
      checks.push(
        fail(
          'app',
          wanted ? `No app matching "${options.device}" answers` : 'No app of this project answers',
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
  // --json must still print its one document.
  const checks = await doctor(flags).catch((error: unknown) => [
    fail('doctor', error instanceof Error ? error.message : String(error), 'Fix that and run doctor again'),
  ])
  const failed = checks.some((c) => c.status === 'fail')
  console.log(flags.json ? JSON.stringify({ ok: !failed, checks }, null, 2) : formatChecks(checks))
  return failed ? 1 : 0
}
