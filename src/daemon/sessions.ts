// The sessions the app daemon holds: names, claims, who uses each, and teardown.
import { isAbsolute } from 'node:path'

import type { Connection } from '../client/connection'
import { type Hosting, type SessionDaemon, runSessionDaemon } from '../client/session/daemon'
import type { SessionRequest } from '../client/session/protocol'
import { type SessionState, checkName, readSession } from '../client/session/state'
import type { OpenOptions } from '../client/open'
import type { ToolInfo } from '../shared/protocol'
import type { DaemonPush, DaemonRequest, DaemonResponse, SessionOp } from './protocol'

export type SessionClient = {
  send: (message: DaemonResponse | DaemonPush) => void
  /** Aborted once the socket has closed. */
  gone: AbortSignal
}

type OpenRequest = { id: number } & Extract<SessionOp, { op: 'session.open' }>

type Hosted = {
  daemon: SessionDaemon
  owner: OpenRequest['owner']
  keep: boolean
  /** The sockets that opened or called it. */
  members: Set<SessionClient>
}

const NAMED_IDLE_MS = 15 * 60_000
const DEFAULT_METRO = 'localhost:8081'
const TIMINGS = [
  'timeoutMs',
  'healthMs',
  'reloadWaitMs',
  'attemptMs',
  'adoptRetryMs',
  'adoptTimeoutMs',
  'pingMs',
  'discoveryMs',
] as const

export const isSessionOp = (req: DaemonRequest): req is Extract<DaemonRequest, SessionOp> =>
  req.op.startsWith('session.')

export function createSessions(deps: {
  /** Reaches an app from inside the daemon; `onTools` hears the app's tool list change. */
  connect: (options: OpenOptions, onTools: (tools: ToolInfo[]) => void) => Promise<Connection>
  /** A session opened or ended. */
  changed: () => void
}) {
  const hosted = new Map<string, Hosted>()
  /** From the claim until the session has let go of its app. */
  const claimed = new Map<string, SessionState>()
  const opening = new Map<string, Promise<unknown>>()
  const shutdown = new AbortController()

  const freeName = (base: string) => {
    const taken = (name: string) => opening.has(name) || claimed.has(name) || !!readSession(name)
    let name = base
    for (let n = 2; taken(name); n++) name = `${base}-${n}`
    return name
  }

  const open = async (client: SessionClient, req: OpenRequest): Promise<DaemonResponse> => {
    const { owner, project, hook } = req
    const options = req.options ?? {}
    if (owner !== 'client' && owner !== 'named') throw new Error('owner must be "client" or "named"')
    if (typeof project !== 'string' || !isAbsolute(project))
      throw new Error('project must be an absolute path')
    if (shutdown.signal.aborted) throw new Error('The daemon is stopping')
    const name = req.name
      ? checkName(req.name)
      : freeName(owner === 'client' ? 'client' : 'default')
    if (opening.has(name) || claimed.has(name) || readSession(name))
      throw new Error(`Session "${name}" is already running`)

    const keep = !!options.keep
    const left = owner === 'client' ? AbortSignal.any([client.gone, shutdown.signal]) : shutdown.signal
    const members = new Set<SessionClient>()
    const push = (message: DaemonPush) => {
      for (const member of members) member.send(message)
    }
    let tools: string | undefined
    const onTools = (next: ToolInfo[]) => {
      const text = JSON.stringify(next)
      if (tools !== undefined && tools !== text)
        push({ push: 'session.tools', session: name, tools: next })
      tools = text
    }
    // Only the first connect is cut by `left`: a later one may be what restores.
    let connected = false
    const hosting: Hosting = {
      open: (o) =>
        deps.connect(
          connected ? o : { ...o, signal: o.signal ? AbortSignal.any([o.signal, left]) : left },
          onTools,
        ),
      others: () => [...claimed.values()],
      onClaim: (state) => claimed.set(name, state),
      // Pushed here, while the name is still this session's: it is free after this.
      onClose: (reason) => {
        claimed.delete(name)
        hosted.delete(name)
        push({ push: 'session.gone', session: name, reason })
        deps.changed()
      },
      abandoned: () => {
        connected = true
        return left.aborted
      },
      hook,
    }

    const run = (async () => {
      const daemon = await runSessionDaemon(
        {
          name,
          project,
          metro: options.metro ?? DEFAULT_METRO,
          device: options.device,
          transport: options.transport,
          idleMs: options.idleMs ?? (owner === 'named' ? NAMED_IDLE_MS : 0),
          ...Object.fromEntries(TIMINGS.map((key) => [key, options[key]])),
        },
        hosting,
      )
      if (left.aborted) {
        await daemon.stop(keep)
        throw new Error(`Opening session "${name}" was abandoned`)
      }
      if (!claimed.has(name)) throw new Error(`Session "${name}" ended while opening`)
      if (!client.gone.aborted) members.add(client)
      hosted.set(name, { daemon, owner, keep, members })
      return daemon.state
    })()
    opening.set(name, run)
    try {
      const state = await run
      return { id: req.id, name, state }
    } catch (error) {
      claimed.delete(name)
      throw error
    } finally {
      opening.delete(name)
      deps.changed()
    }
  }

  const find = (name: string) => {
    const session = hosted.get(name)
    if (!session) throw new Error(`No session named "${name}" is hosted by this daemon`)
    return session
  }

  return {
    handle: async (client: SessionClient, req: Extract<DaemonRequest, SessionOp>) => {
      if (req.op === 'session.open') return client.send(await open(client, req))
      if (req.op === 'session.list')
        return client.send({ id: req.id, sessions: [...hosted.values()].map((s) => s.daemon.state) })
      const session = find(req.session)
      let request: SessionRequest
      if (req.op === 'session.call') {
        const { tool, args, timeoutMs, save } = req
        request = { id: req.id, op: 'call', tool, args, timeoutMs, save }
      } else if (req.op === 'session.stop') {
        request = { id: req.id, op: 'stop', keep: req.keep, dryRun: req.dryRun }
      } else if (req.op === 'session.tools') {
        request = { id: req.id, op: 'tools' }
      } else if (req.op === 'session.info') {
        request = { id: req.id, op: 'info' }
      } else {
        throw new Error(`Unknown request "${(req as { op: string }).op}"`)
      }
      if (request.op === 'call' || request.op === 'tools') session.members.add(client)
      client.send(await session.daemon.request(request))
    },
    /** The client's socket closed. */
    leave: (client: SessionClient) => {
      for (const session of hosted.values())
        if (session.members.delete(client) && !session.members.size && session.owner === 'client')
          void session.daemon.stop(session.keep).catch(() => {})
    },
    /** Sessions open or opening. */
    count: () => new Set([...claimed.keys(), ...opening.keys()]).size,
    /** Refuses new sessions, then stops each one: restore, unless it was opened with `keep`. */
    stop: async () => {
      shutdown.abort()
      await Promise.allSettled([...opening.values()])
      await Promise.allSettled(
        [...hosted.values()].map(async (session) => {
          await session.daemon.stop(session.keep)
          await session.daemon.done
        }),
      )
    },
  }
}
