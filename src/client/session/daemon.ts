import { appendFileSync, chmodSync, rmSync } from 'node:fs'
import { type Server, type Socket, createServer } from 'node:net'
import { createInterface } from 'node:readline'

import type { ResultMessage } from '../../shared/protocol'
import { ACTIVITY_ENV } from '../activity-hook'
import { metroHost } from '../discover'
import { type SessionRequest, type SessionResponse, encodeLine } from './protocol'
import { type SessionOptions, openSession } from './session'
import {
  type SessionState,
  projectRoot,
  checkName,
  listSessions,
  readSession,
  removeSessionFiles,
  sessionFiles,
  stateDir,
  writePrivate,
} from './state'

export type DaemonOptions = Pick<
  SessionOptions,
  | 'name'
  | 'device'
  | 'transport'
  | 'idleMs'
  | 'timeoutMs'
  | 'healthMs'
  | 'reloadWaitMs'
  | 'attemptMs'
  | 'adoptRetryMs'
  | 'adoptTimeoutMs'
  | 'pingMs'
  | 'discoveryMs'
> & {
  /** Default: $AGENT_BRIDGE_METRO, else localhost:8081. */
  metro?: string
  /** Project the session belongs to. Default: the one at the current directory. */
  project?: string
  /** Shell command run after calls, at most once a minute. Default: $AGENT_BRIDGE_ON_ACTIVITY. */
  onActivity?: string
}

/**
 * What the app daemon changes about a session it holds. It also stops the
 * session from reading this process's environment or throwing out of a callback.
 */
export type Hosting = {
  open: NonNullable<SessionOptions['open']>
  /** Sessions this process holds, which may have no state file yet. */
  others: () => SessionState[]
  onClaim: (state: SessionState) => void
  onClose: (reason: string) => void
  /** Asked once connected: true leaves the app untouched and fails the open. */
  abandoned: () => boolean
  hook?: { command: string; env: Record<string, string> }
}

export type SessionDaemon = {
  state: SessionState
  /** Answers one request, as a client of the socket would get it. */
  request: (req: SessionRequest) => Promise<SessionResponse>
  /** Tears down: bridge.restore unless `keep`, then close and remove the socket. */
  stop: (keep?: boolean) => Promise<ResultMessage | null>
  /** Resolves with the reason ("stop", "idle", a signal) once torn down. */
  done: Promise<string>
}

/**
 * Connects to one app and serves calls on a local socket until stopped or
 * idle. Throws the connect error if the app can't be reached, or if another
 * live session already drives this app.
 */
export async function runSessionDaemon(
  options: DaemonOptions,
  host?: Hosting,
): Promise<SessionDaemon> {
  const name = checkName(options.name)
  const dir = stateDir()
  const files = sessionFiles(name, dir)

  const running = readSession(name, dir)
  if (running)
    throw new Error(`Session "${name}" is already running (pid ${running.pid})`)

  const guard = <A extends unknown[]>(fn: (...args: A) => void) =>
    host
      ? (...args: A) => {
          try {
            fn(...args)
          } catch (error) {
            console.error(`session "${name}": ${String(error)}`)
          }
        }
      : fn

  const clients = new Set<Socket>()
  const closeClients = () => {
    for (const socket of clients) socket.end()
  }
  const server: Server = createServer((socket) => {
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => {})
    const lines = createInterface({ input: socket })
    lines.on('error', () => {})
    lines.on('line', async (line) => {
      let req: SessionRequest
      try {
        req = JSON.parse(line) as SessionRequest
      } catch {
        return
      }
      if (!req || typeof req !== 'object') return
      const res = await session.handle(req)
      if (!socket.writableEnded) socket.write(encodeLine(res))
      if (req.op === 'stop' && !req.dryRun) closeClients()
    })
  })
  if (host) server.on('error', () => {})

  const session = await openSession({
    ...options,
    name,
    metro: metroHost(options.metro),
    project: options.project ?? projectRoot(),
    onActivity: host
      ? host.hook?.command
      : (options.onActivity ?? process.env[ACTIVITY_ENV]),
    onActivityEnv: host?.hook?.env,
    pid: process.pid,
    socket: files.socket,
    open: host?.open,
    others: () => [...(host?.others() ?? []), ...listSessions(dir)],
    onClaim: host?.onClaim,
    log: guard((text: string) =>
      appendFileSync(files.log, `${new Date().toISOString()} ${text}\n`, {
        mode: 0o600,
      }),
    ),
    onStateChange: guard((state: SessionState) =>
      writePrivate(files.state, JSON.stringify(state, null, 2)),
    ),
    onClose: (reason) => {
      guard(() => {
        server.close()
        removeSessionFiles(name, dir)
      })()
      guard(() => host?.onClose(reason))()
    },
  })
  if (host) session.state.host = 'daemon'
  if (host?.abandoned()) {
    session.discard()
    throw new Error(`Opening session "${name}" was abandoned`)
  }

  // Done once the clients have their answers (or after 2 s regardless).
  const done = session.done.then(
    (reason) =>
      new Promise<string>((resolve) => {
        if (reason === 'idle') closeClients()
        const deadline = Date.now() + 2000
        const settle = () => {
          if (!clients.size || Date.now() > deadline) resolve(reason)
          else setTimeout(settle, 10)
        }
        settle()
      }),
  )

  if (process.platform !== 'win32') rmSync(files.socket, { force: true })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(files.socket, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error) {
    session.discard()
    throw error
  }
  if (process.platform !== 'win32') chmodSync(files.socket, 0o600)
  await session.start()

  return {
    state: session.state,
    request: async (req) => {
      const res = await session.handle(req)
      if (req.op === 'stop' && !req.dryRun) closeClients()
      return res
    },
    stop: async (keep = false) => {
      const restore = await session.stop(keep)
      closeClients()
      return restore
    },
    done,
  }
}
