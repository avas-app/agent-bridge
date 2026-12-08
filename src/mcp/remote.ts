// The MCP's side of a session the app daemon holds. Keep this import graph small: it is the thin entry.
import { ACTIVITY_ENV, createActivityHook, sessionHookWarning, withActivityHook } from '../client/activity-hook'
import type { Link } from '../client/daemon-link'
import { metroHost } from '../client/discover'
import type { AgentBridge, ConnectOptions } from '../client/index'
import { connectSession } from '../client/session/client'
import { SessionLinkError, timedResult } from '../client/session/link'
import { type SessionFlags, sessionFor } from '../client/session/pick'
import { projectRoot, readSession } from '../client/session/state'
import type { DaemonPush, DaemonResponse } from '../daemon/protocol'
import type { ResultMessage } from '../shared/protocol'
import { NoDaemonSessions, openSessionDaemon } from './daemon-start'
import { sessionStopped } from './serve'
import type { Connector } from './server'

/** Opening connects to the app, which may try three transports. */
const OPEN_MS = 60_000

export type RemoteDeps = {
  version: string
  /** Today's in-process connector, for when no daemon can hold the session. */
  local: () => Promise<Connector>
  spawn?: () => Promise<false>
  startMs?: number
  log?: (line: string) => void
}

export function createRemoteConnector(
  flags: SessionFlags,
  options: ConnectOptions,
  deps: RemoteDeps,
): Connector {
  const log = deps.log ?? ((line: string) => console.error(line))
  const timeoutMs = options.timeoutMs
  let link: Link | undefined
  const closedLinks = new WeakSet<Link>()
  let session: string | undefined
  let transport: AgentBridge['transport'] | undefined
  let local: Connector | undefined
  let pinned: string | undefined
  let ending = false
  let notice: string | undefined
  let changed: () => void = () => {}
  const hook = createActivityHook({
    command: flags['on-activity'],
    // A session runs the variable's command itself, so only the flag applies here.
    useEnv: false,
    cwd: projectRoot(),
    report: (text) => log(`agent-bridge mcp: warning: ${text}`),
  })

  const stopped = (name: string) => {
    notice = sessionStopped(name)
  }

  const lost = () => {
    if (session && !ending) stopped(session)
    session = undefined
    transport = undefined
  }

  const onPush = (push: DaemonPush) => {
    if (!('session' in push) || push.session !== session) return
    if (push.push === 'session.gone') lost()
    else changed()
  }

  const daemon = async (start: boolean) => {
    if (link) return link
    const next = await openSessionDaemon({
      version: deps.version,
      start,
      spawn: deps.spawn,
      startMs: deps.startMs,
    })
    if (ending) {
      next.close()
      throw new Error('This server is stopping')
    }
    next.onPush(onPush)
    next.onClose(() => {
      closedLinks.add(next)
      if (link !== next) return
      link = undefined
      lost()
    })
    link = next
    return next
  }

  /** The raw reply, whatever it says; a session's own error is not the link's. */
  const send = (on: Link, request: Parameters<Link['send']>[0]) =>
    new Promise<DaemonResponse & { linkLost?: boolean }>((resolve) => {
      const done = (res: DaemonResponse) =>
        resolve(closedLinks.has(on) ? { ...res, linkLost: true } : res)
      if (closedLinks.has(on)) done({ id: 0, error: 'The daemon closed the connection' })
      else on.send(request, done)
    })

  const open = async (background: boolean): Promise<void> => {
    // A background retry never starts a daemon: someone may be restarting theirs with other flags.
    const on = await daemon(!background)
    if (session) return
    const command = process.env[ACTIVITY_ENV]?.trim()
    const res = await on.request(
      {
        op: 'session.open',
        name: `mcp-${process.pid}`,
        project: projectRoot(),
        owner: 'client',
        options: {
          metro: metroHost(options.metro),
          device: options.device,
          transport: options.transport,
          idleMs: 0,
          keep: !!flags.keep,
          timeoutMs,
        },
        ...(command && { hook: { command, env: stringEnv() } }),
      },
      OPEN_MS,
    )
    session = res.name as string
  }
  let opening: Promise<void> | null = null

  const own = async (background: boolean) => {
    if (!session || !link) {
      opening ??= open(background).finally(() => {
        opening = null
      })
      await opening
    }
    const on = link as Link
    const name = session as string
    const info = await send(on, { op: 'session.tools', session: name })
    if (info.error || !info.device || !info.transport) {
      if (info.linkLost) throw new SessionLinkError(info.error as string)
      throw new Error(info.error ?? `Session "${name}" sent no device`)
    }
    const device = info.device
    transport = info.transport
    const timed: AgentBridge['timed'] = async <T>(tool: string, ...args: unknown[]) => {
      if (session !== name || link !== on) throw new SessionLinkError(`Session "${name}" stopped`)
      return timedResult<T>(
        tool,
        await send(on, { op: 'session.call', session: name, tool, args, timeoutMs }),
      )
    }
    const bridge: AgentBridge & { session: string } = {
      session: name,
      transport: info.transport,
      device,
      timed,
      call: async <T>(tool: string, ...args: unknown[]) => (await timed<T>(tool, ...args)).value,
      tools: () => device.tools,
      // The link stays: closing it would end the session.
      close: () => {},
    }
    return withActivityHook(bridge, hook)
  }

  const named = async (name: string) =>
    withActivityHook(await connectSession({ name, timeoutMs }), hook)

  const connect = async ({ background = false } = {}): Promise<AgentBridge> => {
    if (local) return local.connect({ background })
    if (ending) throw new Error('This server is stopping')
    if (!session) {
      if (pinned) {
        if (readSession(pinned)) return named(pinned)
        stopped(pinned)
        pinned = undefined
      }
      const existing = sessionFor(flags, (s) => s.name.startsWith('mcp-'))
      if (existing) {
        pinned = existing.name
        const warning = sessionHookWarning(existing, flags['on-activity'])
        if (warning) log(`agent-bridge mcp: warning: ${warning}`)
        return named(pinned)
      }
    }
    try {
      return await own(background)
    } catch (error) {
      if (!(error instanceof NoDaemonSessions)) throw error
      log(`agent-bridge mcp: ${error.message}. Running the session in this process.`)
      local = await deps.local()
      return local.connect({ background })
    }
  }

  return {
    connect,
    takeNotice: () => {
      const n = notice
      notice = undefined
      return n ?? local?.takeNotice()
    },
    stop: async (): Promise<ResultMessage | null | undefined> => {
      ending = true
      if (local) return local.stop()
      const on = link
      if (!on) return null
      const res = session
        ? await send(on, { op: 'session.stop', session, keep: !!flags.keep })
        : undefined
      session = undefined
      link = undefined
      on.close()
      return res?.restore
    },
    sessionName: () => local?.sessionName() ?? session ?? pinned,
    pushes: {
      // Only the daemon's own apps report tool changes; other transports are still polled.
      active: () => !local && !!session && transport === 'daemon',
      subscribe: (listener) => {
        changed = listener
      },
    },
  }
}

const stringEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
  )
