// `agent-bridge dials list|resume|clear|check|serve|wait|show|commit-status|cancel`
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

import WebSocket from 'ws'

import type { AgentBridge } from '../client/index'
import { metroHost } from '../client/discover'
import { openSessionLink, sessionRequest } from '../session/client'
import type { SessionResponse } from '../session/protocol'
import { startSession } from '../session/cli'
import { type SessionState, inProject, listSessions, projectRoot } from '../session/state'
import {
  type DialInfo,
  clearDials,
  dialsPath,
  agentWaiting,
  readCommit,
  cancelCommit,
  keptReason,
  markWaiter,
  recordSeen,
  readDials,
  savedValues,
  takeCommit,
  updateCommit,
} from '../session/dials-store'
import type { CommitRequest } from '../session/dials-store'
import { type OpenPage, openPage, pageOrigin } from '../web-page/page'
import { createDialsServer, tailscaleAddress } from './server'

export type DialsFlags = {
  json?: boolean
  live?: boolean
  port?: string
  host?: string
  tailscale?: boolean
  timeout?: string
  message?: string
  'screenshot-cmd'?: string
  outline?: string
  'new-key'?: boolean
  'no-reload'?: boolean
  reload?: boolean
  metro?: string
  device?: string
  idle?: string
  'no-session'?: boolean
  exec?: string
  open?: string
  headed?: boolean
}

type WithBridge = (fn: (bridge: AgentBridge) => Promise<void>) => Promise<void>

const SKIP = new Set(['node_modules', 'dist', 'build', '.agent-bridge', '.git'])
const SOURCE = /\.(?:[cm]?[jt]sx?)$/
const CALL =
  /\bdial\.(color|number|enum|boolean|text|token|variant|use(?:Color|Number|Enum|Boolean|Text|Token|Variant))\(\s*(['"`])((?:(?!\2)[^\n])*)\2/g

export type DialCall = { file: string; line: number; type: string; id: string }

/** Every `dial.use<Type>("id", ...)` (or older `dial.<type>(...)`) call under `root`. */
export function scanDialCalls(root: string): DialCall[] {
  const found: DialCall[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP.has(entry)) continue
      const path = join(dir, entry)
      let stat
      try {
        stat = statSync(path)
      } catch {
        continue
      }
      if (stat.isDirectory()) walk(path)
      else if (SOURCE.test(entry) && !entry.endsWith('.d.ts')) {
        const text = readFileSync(path, 'utf8')
        for (const m of text.matchAll(CALL)) {
          const line = text.slice(0, m.index).split('\n').length
          found.push({ file: relative(root, path).split(sep).join('/'), line, type: (m[1] as string).replace(/^use/, '').toLowerCase(), id: m[3] as string })
        }
      }
    }
  }
  walk(root)
  return found
}

const STATUSES = ['writing', 'done', 'failed', 'cancelled'] as const

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const SIGNO: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }

function describeCommit(commit: CommitRequest): string {
  const lines = [`Commit requested (${commit.id}): ${commit.ids.length} dial(s)`]
  if (commit.note) lines.push(`Note: ${commit.note}`)
  for (const [id, v] of Object.entries(commit.values))
    lines.push(
      `  ${id}: ${v.kept ? `${JSON.stringify(v.original)} kept as is` : `${JSON.stringify(v.original)} -> ${JSON.stringify(v.value)}`}${v.source ? `  (${v.source.file}:${v.source.line})` : ''}`,
    )
  if (commit.revertOthers) lines.push('Revert every other dial to its original.')
  lines.push('When you start editing run `agent-bridge dials commit-status writing`, then `done` or `failed --message <why>`.')
  return lines.join('\n')
}

/** App dials, or none when the app has no dial tools. */
async function appDials(bridge: AgentBridge): Promise<DialInfo[]> {
  if (!bridge.tools().some((t) => t.name === 'dial.list')) return []
  return bridge.call<DialInfo[]>('dial.list')
}

export async function dialsCommand(
  sub: string | undefined,
  rest: string[],
  flags: DialsFlags,
  withBridge: WithBridge,
  project = projectRoot(),
  start: typeof startSession = startSession,
  open: typeof openPage = openPage,
): Promise<void> {
  switch (sub) {
    case 'list': {
      let app: DialInfo[] = []
      try {
        await withBridge(async (bridge) => {
          app = await appDials(bridge)
        })
      } catch (error) {
        console.error(`No app connected (${error instanceof Error ? error.message : String(error)}); showing saved dials only.`)
      }
      const saved = readDials(project)
      const now = Date.now()
      const seen = app.length ? recordSeen(project, scanDialCalls(project), app, now) : null
      const rows = [
        ...app.map((d) => {
          const why = seen && keptReason(seen, d, now)
          return { ...d, saved: d.id in saved, kept: !!why, ...(why && { keptBy: why }) }
        }),
        ...Object.entries(saved)
          .filter(([id]) => !app.some((d) => d.id === id))
          .map(([id, s]) => ({ id, type: s.type, value: s.value, original: s.original, saved: true, kept: false })),
      ] as Array<{ id: string; type: string; value: unknown; original: unknown; saved: boolean; kept: boolean; keptBy?: string }>
      if (flags.json) return void console.log(JSON.stringify(rows, null, 2))
      if (!rows.length) return void console.log('No dials.')
      for (const r of rows)
        console.log(
          `${r.id.padEnd(28)} ${r.type.padEnd(8)} ${JSON.stringify(r.value)}  (was ${JSON.stringify(r.original)})${r.saved ? '  saved' : ''}${r.kept ? `  kept (${r.keptBy})` : ''}${app.some((d) => d.id === r.id) ? '' : '  not in app'}`,
        )
      const kept = rows.filter((r) => r.kept).length
      if (kept)
        console.log(`\n${kept} dial${kept === 1 ? ' is' : 's are'} kept as is; the user can send ${kept === 1 ? 'it' : 'them'} with Commit in the panel.`)
      const queued = readCommit(project)
      if (queued?.status === 'requested')
        console.log(
          `\nCommit ${queued.id.slice(0, 8)} is queued (${queued.ids.length} dial${queued.ids.length === 1 ? '' : 's'}${queued.note ? `, note: ${JSON.stringify(queued.note)}` : ''}); run \`agent-bridge dials wait --json\` to take it.`,
        )
      return
    }
    case 'resume': {
      const values = savedValues(readDials(project))
      if (!Object.keys(values).length) return void console.log(`Nothing saved in ${dialsPath(project)}.`)
      return withBridge(async (bridge) => {
        const out = await bridge.call<{ applied: string[]; unknown: string[] }>('dial.apply', values)
        console.log(`applied ${out.applied.length}, unknown ${out.unknown.length}${out.unknown.length ? `: ${out.unknown.join(', ')}` : ''}`)
      })
    }
    case 'clear': {
      const gone = clearDials(project, rest)
      console.log(gone.length ? `Cleared ${gone.join(', ')}.` : 'Nothing to clear.')
      return
    }
    case 'check': {
      const calls = scanDialCalls(project)
      if (flags.live) {
        const ids = new Set(calls.map((c) => c.id))
        let missing: string[] = []
        await withBridge(async (bridge) => {
          missing = (await appDials(bridge)).map((d) => d.id).filter((id) => !ids.has(id))
        })
        if (missing.length) {
          console.error(`Dials with no source call: ${missing.join(', ')}`)
          process.exitCode = 1
        } else console.log('Every app dial has a source call.')
        return
      }
      for (const c of calls) console.log(`${c.file}:${c.line}:${c.id}`)
      if (calls.length) {
        console.error(`${calls.length} dial call(s) left in source; unwrap them before committing.`)
        process.exitCode = 1
      } else console.log('No dial calls in source.')
      return
    }
    case 'serve': {
      if (flags.outline !== undefined && !flags.outline.trim()) throw new Error('--outline needs a colour, e.g. --outline "#FF3EA5"')
      const tail = flags.tailscale ? tailscaleAddress() : undefined
      const port = flags.port === undefined ? undefined : Number(flags.port)
      if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port < 65536))
        throw new Error(`--port must be 0-65535, got "${flags.port}"`)
      if (flags.open !== undefined) {
        pageOrigin(flags.open)
        const clash = (['metro', 'device', 'no-session'] as const).find((f) => flags[f])
        if (clash) throw new Error(`--open starts its own session on the page; drop --${clash}`)
        const running = listSessions().find((s) => inProject(s.project, project))
        if (running)
          throw new Error(`--open needs its own session, but "${running.name}" is running: agent-bridge session stop --name ${running.name}`)
      } else if (flags.headed) throw new Error('--headed needs --open <url>')
      if (!agentBridgeIgnored(project))
        console.error('Warning: .agent-bridge/ is not git-ignored, so the panel key could be committed. Add `.agent-bridge/` to .gitignore.')
      // `on`, not `once`: a second Ctrl-C during the session start must not skip stopping it.
      let quit = () => {}
      const stopped = new Promise<void>((resolve) => (quit = resolve))
      const stopping = new AbortController()
      const onSignal = () => {
        stopping.abort()
        quit()
      }
      for (const sig of STOP_SIGNALS) process.on(sig, onSignal)
      let page: OpenPage | undefined
      let opened: SessionState | undefined
      let releasing = false
      let gone: string | undefined
      const release = async () => {
        releasing = true
        for (const sig of STOP_SIGNALS) process.off(sig, onSignal)
        await page?.close()
      }
      if (flags.open !== undefined) {
        try {
          page = await open(flags.open, { headed: flags.headed, signal: stopping.signal })
          void page.exited?.then((why) => {
            if (releasing) return
            gone = `The browser closed: ${why}`
            onSignal()
          })
          opened = await start(
            { transport: 'daemon', 'app-id': page.app.installId ?? page.app.deviceId, idle: flags.idle ?? '8h' },
            { cwd: project, base: 'dials' },
          )
          console.error(`Opened ${flags.open}; session "${opened.name}" (${opened.device.name}) stops when the panel does.`)
        } catch (error) {
          await release()
          if (gone) throw new Error(gone)
          if (stopping.signal.aborted) return
          throw error
        }
      }
      const panel = createDialsServer({
        project,
        key: panelKey(project, !!flags['new-key']),
        host: tail?.ip ?? flags.host,
        port,
        screenshotCmd: flags['screenshot-cmd'],
        outline: flags.outline?.trim(),
        exec: flags.exec,
      })
      const bound = await panel.listen().catch(async (error: unknown) => {
        if (opened) await sessionRequest(opened, { op: 'stop', keep: true }).catch(() => null)
        await release()
        throw error
      })
      console.log(`http://${tail?.name ?? (bound.host === '0.0.0.0' ? 'localhost' : bound.host)}:${bound.port}/?key=${panel.key}`)
      console.error('Dials panel running; Ctrl-C to stop.')
      let starting: Promise<SessionState | undefined> = Promise.resolve(opened)
      if (!flags.open && !flags['no-session'] && !listSessions().some((s) => inProject(s.project, project)))
        starting = start(
          { metro: flags.metro, device: flags.device, idle: flags.idle ?? '8h' },
          { cwd: project, base: 'dials' },
        ).then(
          (own) => {
            console.error(`Started session "${own.name}" (${own.device.name}); it stops when the panel does.`)
            return own
          },
          (error: unknown) => {
            console.error(
              `Couldn't start a bridge session (${error instanceof Error ? error.message : String(error)}). The panel stays empty until \`agent-bridge session start\` runs in the project.`,
            )
            return undefined
          },
        )
      if (!flags.exec && !agentWaiting(project))
        console.error('Run `agent-bridge dials wait --json` in the background, or pass --exec, to receive commits from the panel.')
      await stopped
      try {
        const own = await starting
        if (own) {
          // --keep: leave the app as the user tuned it.
          const res = await sessionRequest(own, { op: 'stop', keep: true }).catch(() => null)
          if (res && !res.error) console.error(`Stopped session "${own.name}".`)
        }
      } finally {
        await release()
      }
      await panel.close()
      if (gone) throw new Error(gone)
      return
    }
    case 'wait': {
      const seconds = flags.timeout === undefined ? undefined : Number(flags.timeout)
      if (seconds !== undefined && !(seconds >= 0)) throw new Error(`--timeout is in seconds, got "${flags.timeout}"`)
      const deadline = seconds === undefined ? Infinity : Date.now() + seconds * 1000
      const waiter = markWaiter(project)
      // A signal skips `finally`; unmark on the way out so the panel stops saying an agent listens.
      const onSignal = (sig: NodeJS.Signals) => {
        waiter.unmark()
        process.exit(128 + (SIGNO[sig] ?? 1))
      }
      for (const sig of STOP_SIGNALS) process.on(sig, onSignal)
      try {
        for (;;) {
          waiter.beat()
          const taken = takeCommit(project)
          if (taken) {
            console.log(flags.json ? JSON.stringify(taken, null, 2) : describeCommit(taken))
            return
          }
          if (Date.now() >= deadline) {
            console.error('No commit requested before the timeout.')
            process.exitCode = 2
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      } finally {
        for (const sig of STOP_SIGNALS) process.off(sig, onSignal)
        waiter.unmark()
      }
    }
    case 'commit-status': {
      const status = rest[0]
      if (!status || !STATUSES.includes(status as (typeof STATUSES)[number]))
        throw new Error(`Usage: agent-bridge dials commit-status <${STATUSES.join('|')}> [<commit id>] [--message <text>] [--reload]`)
      const wanted = rest[1]
      const next = updateCommit(project, (commit) => {
        if (!commit) throw new Error('No commit request to update.')
        if (wanted && !commit.id.startsWith(wanted))
          throw new Error(`The current request is a different commit (${commit.id.slice(0, 8)}), not ${wanted}.`)
        if (commit.status === 'cancelled' && status !== 'cancelled')
          throw new Error(`Commit ${commit.id.slice(0, 8)} was cancelled; leave the files as they are.`)
        if (commit.status === 'requested' && status !== 'cancelled')
          throw new Error(`Commit ${commit.id.slice(0, 8)} has not been taken yet; run \`dials wait\` first.`)
        const { message: _old, ...kept } = commit
        return { ...kept, status: status as (typeof STATUSES)[number], ...(flags.message ? { message: flags.message } : {}) }
      })
      console.log(`commit ${next?.id.slice(0, 8)}: ${status}`)
      // The app reloads itself after a hook-count error; a second reload from here crashes Expo Go mid-load.
      if (status === 'done' && flags.reload) {
        const sessions = listSessions().filter((s) => inProject(s.project, project))
        // Metro's reload never reaches a web page, so a page is told over the bridge.
        const pages = sessions.filter((s) => s.device.platform === 'web')
        await Promise.all(pages.map(reloadPage))
        const app = sessions.find((s) => s.device.platform !== 'web')
        if (app || !pages.length || flags.metro) {
          const host = metroHost(flags.metro ?? app?.metro)
          if (await reloadApps(host)) console.log(`Reloaded the app through Metro (${host}).`)
          else console.error(`Couldn't reach Metro at ${host} to reload the app; reload it yourself (r in Metro).`)
        }
      }
      return
    }
    case 'show': {
      const commit = readCommit(project)
      if (flags.json) return void console.log(JSON.stringify(commit, null, 2))
      if (!commit) return void console.log('No commit.')
      console.log(`Status: ${commit.status}${commit.message ? ` (${commit.message})` : ''}`)
      console.log(describeCommit(commit))
      return
    }
    case 'cancel': {
      const commit = cancelCommit(project)
      console.log(commit ? `commit ${commit.id.slice(0, 8)}: cancelled` : 'No commit in flight.')
      return
    }
    default:
      throw new Error('Usage: agent-bridge dials list [--json] | resume | clear [id...] | check [--live] | serve [--port N] [--tailscale] [--host H] [--screenshot-cmd <cmd>] [--outline <color>] [--new-key] [--metro H] [--device D] [--idle 8h] [--no-session] [--open <url> [--headed]] [--exec <cmd>] | wait [--timeout <s>] [--json] | show [--json] | commit-status <writing|done|failed|cancelled> [<commit id>] [--message <text>] [--reload] | cancel')
  }
}

/** Looks for an `.agent-bridge/` line in .gitignore files from the project up to the repo root. */
function agentBridgeIgnored(project: string): boolean {
  for (let dir = resolve(project); ; dir = dirname(dir)) {
    try {
      if (/^\/?\.agent-bridge\/?\s*$/m.test(readFileSync(join(dir, '.gitignore'), 'utf8'))) return true
    } catch {}
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return false
  }
}

/** The panel key kept in <project>/.agent-bridge/dials-key, so a restart keeps the link; `rotate` makes a new one. */
export function panelKey(project: string, rotate = false): string {
  const dir = join(project, '.agent-bridge')
  const file = join(dir, 'dials-key')
  if (!rotate) {
    try {
      const saved = readFileSync(file, 'utf8').trim()
      if (/^[0-9a-f]{32}$/.test(saved)) {
        if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600)
        return saved
      }
    } catch {}
  }
  const key = randomBytes(16).toString('hex')
  mkdirSync(dir, { recursive: true })
  const temp = join(dir, `dials-key.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(temp, `${key}\n`, { flag: 'wx', mode: 0o600 })
  renameSync(temp, file)
  return key
}

const PAGE_RELOAD_MS = 3000

async function reloadPage(session: SessionState): Promise<void> {
  const name = session.device.name
  const link = openSessionLink(session)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<SessionResponse>((done) => {
    timer = setTimeout(() => done({ id: 0, error: `no answer in ${PAGE_RELOAD_MS / 1000} s` }), PAGE_RELOAD_MS)
  })
  const reply = link.then((l) => l.request({ op: 'call', tool: 'app.reload', args: [] }))
  const res = await Promise.race([reply, late]).catch((e: Error): SessionResponse => ({ id: 0, error: e.message }))
  clearTimeout(timer)
  link.then((l) => l.close(), () => {})
  const error = res.error ?? (res.result && !res.result.ok ? res.result.error : undefined)
  // A page that dropped the connection by reloading did what was asked; one already gone has nothing to reload.
  const gone = !!error && (res.linkLost || /is gone|not connected/.test(error))
  if (!error || (!gone && /reload|disconnected/i.test(error))) console.log(`Reloaded the page "${name}".`)
  else console.error(`Skipped the page "${name}" (${error}); reload it yourself if it is still open.`)
}

/** Asks Metro to reload every connected app, like pressing r in its terminal. */
export function reloadApps(metro: string, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${metro}/message`)
    const done = (ok: boolean) => {
      clearTimeout(timer)
      ws.removeAllListeners()
      ws.on('error', () => {})
      ws.terminate()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    ws.on('open', () => ws.send(JSON.stringify({ version: 2, method: 'reload' }), (error) => done(!error)))
    ws.on('error', () => done(false))
  })
}
