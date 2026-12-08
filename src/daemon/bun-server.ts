// SPIKE: protocol v1 on Bun.serve and Bun.listen. Not shipped.
import type { ServerWebSocket, Socket } from 'bun'
import { chmodSync, rmSync } from 'node:fs'

import { DAEMON_PORT } from '../shared/wire'
import { createCore, localOrigin, MAX_FRAME } from './core'
import { isLoopback } from './loopback'
import { daemonSocket } from './protocol'
import type { AppDaemon, AppDaemonOptions } from './server'

export { waitUntil } from './core'
export type { AppDaemon, AppDaemonOptions } from './server'

const MIN_TOKEN = 16

type AppData = {
  link?: ReturnType<ReturnType<typeof createCore>['connectApp']>
  alive: boolean
}

type ClientData = {
  link: ReturnType<ReturnType<typeof createCore>['connectClient']>
  /** The start of a line still missing its newline. */
  partial: Buffer[]
  /** What the socket has not taken yet. */
  out: Buffer[]
  ending: boolean
}

const answers = async (path: string) => {
  try {
    const probe = await Bun.connect({ unix: path, socket: { data() {} } })
    probe.end()
    return true
  } catch {
    return false
  }
}

/** Bun's socket.write takes what fits and drops the rest, so the rest is kept for `drain`. */
const flush = (socket: Socket<ClientData>) => {
  const { out } = socket.data
  while (out.length > 0) {
    const chunk = out[0]!
    const wrote = socket.write(chunk)
    if (wrote < chunk.length) {
      if (wrote > 0) out[0] = chunk.subarray(wrote)
      return
    }
    out.shift()
  }
  if (socket.data.ending) socket.end()
}

const send = (socket: Socket<ClientData>, text: string) => {
  const { out } = socket.data
  if (out.length > 0) {
    out.push(Buffer.from(text))
    return
  }
  const bytes = Buffer.from(text)
  const wrote = socket.write(bytes)
  // -1: closed.
  if (wrote >= 0 && wrote < bytes.length) out.push(bytes.subarray(wrote))
}

export async function runAppDaemon(options: AppDaemonOptions = {}): Promise<AppDaemon> {
  const host = options.host ?? '127.0.0.1'
  const { token } = options
  if (token !== undefined && token.length < MIN_TOKEN)
    throw new Error(`--token must be at least ${MIN_TOKEN} characters; --token auto makes one`)
  if (!isLoopback(host) && token === undefined)
    throw new Error(
      `--host ${host} is reachable by other machines, so it needs --token <secret>; apps pass the same one to daemonTransport({ token })`,
    )
  const socketFile = options.socket ?? daemonSocket()
  const unix = process.platform !== 'win32'
  if (await answers(socketFile))
    throw new Error(`An agent-bridge daemon is already running on ${socketFile}`)

  let url = ''
  const core = createCore(options, () => url)
  const peers = new Set<ServerWebSocket<AppData>>()

  let server: ReturnType<typeof Bun.serve<AppData>>
  try {
    server = Bun.serve<AppData>({
      hostname: host,
      // No dev error pages, and apps send no request bodies.
      development: false,
      maxRequestBodySize: 64 * 1024,
      port: options.port ?? DAEMON_PORT,
      fetch(req, srv) {
        // Without a token, a web page open in a browser on this machine must not pose as an app.
        if (token === undefined && !localOrigin(req.headers.get('origin') || undefined))
          return new Response('Unauthorized', { status: 401 })
        if (srv.upgrade(req, { data: { alive: true } })) return undefined
        return new Response('Upgrade Required', { status: 426 })
      },
      websocket: {
        maxPayloadLength: MAX_FRAME,
        // A send past this is dropped silently; `ws` buffers without a limit.
        backpressureLimit: 4 * MAX_FRAME,
        perMessageDeflate: false,
        // The daemon's own heartbeat decides who is dead.
        idleTimeout: 0,
        sendPings: false,
        open(ws) {
          peers.add(ws)
          ws.data.link = core.connectApp(ws, ws.remoteAddress)
        },
        message(ws, data) {
          ws.data.alive = true
          ws.data.link?.message(data)
        },
        pong(ws) {
          ws.data.alive = true
        },
        close(ws) {
          peers.delete(ws)
          ws.data.link?.closed()
        },
      },
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
      throw new Error(`Port ${options.port ?? DAEMON_PORT} on ${host} is in use; pass --port`, {
        cause: error,
      })
    throw error
  }
  const port = server.port!
  url = `ws://${host.includes(':') ? `[${host}]` : host}:${port}`

  const sockets = new Set<Socket<ClientData>>()
  let emptied: (() => void) | undefined
  const gone = (socket: Socket<ClientData>) => {
    if (!sockets.delete(socket)) return
    socket.data.link.closed()
    if (sockets.size === 0) emptied?.()
  }
  let listener: ReturnType<typeof Bun.listen<ClientData>>
  try {
    // Left by a daemon that was killed; nothing answered on it above.
    if (unix) rmSync(socketFile, { force: true })
    listener = Bun.listen<ClientData>({
      unix: socketFile,
      socket: {
        open(socket) {
          const link = core.connectClient((message) => {
            if (sockets.has(socket)) send(socket, `${JSON.stringify(message)}\n`)
          })
          socket.data = { link, partial: [], out: [], ending: false }
          sockets.add(socket)
        },
        data(socket, chunk) {
          const { partial, link } = socket.data
          let start = 0
          // Split on the byte, so a character cut across two chunks is decoded whole.
          for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
            let line = chunk.subarray(start, end)
            if (partial.length > 0) {
              line = Buffer.concat([...partial, line])
              partial.length = 0
            }
            start = end + 1
            if (!link.line(line.toString())) return void socket.terminate()
          }
          // Copied, so a short tail doesn't pin the whole chunk.
          if (start < chunk.length) partial.push(Buffer.from(chunk.subarray(start)))
        },
        drain: flush,
        close: gone,
        error() {},
      },
    })
    if (unix) chmodSync(socketFile, 0o600)
  } catch (error) {
    await server.stop(true)
    throw error
  }

  const heartbeat = setInterval(() => {
    for (const ws of peers) {
      if (!ws.data.alive) ws.terminate()
      else {
        ws.data.alive = false
        ws.ping()
      }
    }
  }, options.heartbeatMs ?? 5000)

  let stopping: Promise<void> | undefined
  return {
    url,
    port,
    socket: socketFile,
    stop: () => {
      stopping ??= (async () => {
        core.dropAll('the daemon stopped')
        listener.stop(false)
        const closed = new Promise<void>((resolve) => {
          emptied = resolve
          if (sockets.size === 0) resolve()
        })
        for (const socket of sockets) {
          socket.data.ending = true
          flush(socket)
        }
        const cut = setTimeout(() => {
          for (const socket of sockets) {
            socket.terminate()
            gone(socket)
          }
        }, 500)
        clearInterval(heartbeat)
        for (const ws of peers) ws.terminate()
        await Promise.all([closed, server.stop(true)])
        clearTimeout(cut)
        if (unix) rmSync(socketFile, { force: true })
      })()
      return stopping
    },
  }
}
