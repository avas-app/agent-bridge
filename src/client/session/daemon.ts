import { appendFileSync, chmodSync, rmSync } from 'node:fs'
import { type Server, type Socket, createServer } from 'node:net'
import { createInterface } from 'node:readline'

import type { ResultMessage } from '../../shared/protocol'
import { ACTIVITY_ENV } from '../activity-hook'
import { metroHost } from '../discover'
import { type SessionRequest, encodeLine } from './protocol'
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

export type SessionDaemon = {
  state: SessionState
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
): Promise<SessionDaemon> {
  const name = checkName(options.name)
  const dir = stateDir()
  const files = sessionFiles(name, dir)

  const running = readSession(name, dir)
  if (running)
    throw new Error(`Session "${name}" is already running (pid ${running.pid})`)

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
      const res = await session.handle(req)
      if (!socket.writableEnded) socket.write(encodeLine(res))
      if (req.op === 'stop' && !req.dryRun) closeClients()
    })
  })

  const session = await openSession({
    ...options,
    name,
    metro: metroHost(options.metro),
    project: options.project ?? projectRoot(),
    onActivity: options.onActivity ?? process.env[ACTIVITY_ENV],
    pid: process.pid,
    socket: files.socket,
    others: () => listSessions(dir),
    log: (text) =>
      appendFileSync(files.log, `${new Date().toISOString()} ${text}\n`, {
        mode: 0o600,
      }),
    onStateChange: (state) =>
      writePrivate(files.state, JSON.stringify(state, null, 2)),
    onClose: () => {
      server.close()
      removeSessionFiles(name, dir)
    },
  })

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
    stop: async (keep = false) => {
      const restore = await session.stop(keep)
      closeClients()
      return restore
    },
    done,
  }
}
