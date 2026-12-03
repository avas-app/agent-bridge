import { createHash, timingSafeEqual } from 'node:crypto'
import { chmodSync, rmSync } from 'node:fs'
import { type Server, type Socket, createConnection, createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { type WebSocket, WebSocketServer } from 'ws'

import type { AppPin } from '../client/connection'
import { type DeviceInfo, PROTOCOL_VERSION, type ResultMessage } from '../shared/protocol'
import {
  type AppMessage,
  DAEMON_PORT,
  type DaemonMessage,
  parseAppMessage,
  type RefusalCode,
} from '../shared/wire'
import {
  type DaemonPush,
  type DaemonRequest,
  type DaemonResponse,
  daemonSocket,
  matchesPin,
} from './protocol'

export type AppDaemonOptions = {
  /** Where apps connect. Default 127.0.0.1; any other address needs `token`. */
  host?: string
  /** Default 8099; 0 picks a free port. */
  port?: number
  /** Apps whose hello carries another token, or none, are refused. */
  token?: string
  /** The unix socket for the CLI and MCP. */
  socket?: string
  log?: (line: string) => void
  /** How often apps are pinged; one that missed the last ping is dropped. Default 5 s. */
  heartbeatMs?: number
  /** How long an older app with the same pin has to answer before it is taken for a leftover of a reload. Default 2 s. */
  probeMs?: number
  /** How long a new socket has to say hello. Default 5 s. */
  helloMs?: number
}

export type AppDaemon = {
  /** Where apps connect. */
  url: string
  port: number
  socket: string
  stop: () => Promise<void>
}

type Client = { send: (message: DaemonResponse | DaemonPush) => void; app?: App }

type App = {
  ws: WebSocket
  device: DeviceInfo
  clients: Set<Client>
  pending: Map<string, (result: ResultMessage) => void>
  /** Called on the next toolsChanged. */
  refreshed: Set<() => void>
  probe?: Promise<void>
}

export const isLoopback = (host: string) =>
  host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)

/** The hosts a simulator or emulator reaches this machine's loopback by. */
const LOCAL_ORIGINS = new Set(['localhost', '127.0.0.1', '[::1]', '10.0.2.2', '10.0.3.2'])

function localOrigin(origin: string | undefined) {
  if (origin === undefined) return true
  try {
    return LOCAL_ORIGINS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

const digest = (text: string) => createHash('sha256').update(text).digest()
const sameToken = (given: string | undefined, wanted: string) =>
  given !== undefined && timingSafeEqual(digest(given), digest(wanted))

const label = (d: DeviceInfo) =>
  `${d.name} (${d.platform}${d.runtime ? `, ${d.runtime}` : ''}, ${d.deviceId})`

/** Whether something accepts connections on a unix socket. */
const answers = (path: string) =>
  new Promise<boolean>((resolve) => {
    const probe = createConnection(path)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })

const listen = (start: (done: () => void) => void, server: NodeJS.EventEmitter) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    start(() => {
      server.removeListener('error', reject)
      resolve()
    })
  })

export async function runAppDaemon(options: AppDaemonOptions = {}): Promise<AppDaemon> {
  const host = options.host ?? '127.0.0.1'
  const { token } = options
  if (token === '') throw new Error('--token must not be empty')
  if (!isLoopback(host) && token === undefined)
    throw new Error(
      `--host ${host} is reachable by other machines, so it needs --token <secret>; apps pass the same one to daemonTransport({ token })`,
    )
  const socketFile = options.socket ?? daemonSocket()
  const unix = process.platform !== 'win32'
  if (await answers(socketFile))
    throw new Error(`An agent-bridge daemon is already running on ${socketFile}`)
  const log = options.log ?? (() => {})
  const probeMs = options.probeMs ?? 2000

  const apps = new Map<string, App>()
  /** Every pin seen since the daemon started, so a client can wait for an app that is reloading. */
  const known: DeviceInfo[] = []
  const arrivals = new Set<() => void>()
  let seq = 0

  const toApp = (ws: WebSocket, message: DaemonMessage) => ws.send(JSON.stringify(message))

  const drop = (app: App, reason: string) => {
    if (apps.get(app.device.deviceId) !== app) return
    apps.delete(app.device.deviceId)
    log(`disconnected: ${label(app.device)}: ${reason}`)
    const error = `${app.device.name} disconnected from the daemon (${reason})`
    for (const [id, done] of app.pending) done({ id, from: '', ok: false, error, ms: 0 })
    app.pending.clear()
    for (const done of app.refreshed) done()
    for (const client of app.clients) client.send({ push: 'gone', reason: error })
    app.clients.clear()
    app.ws.terminate()
  }

  /** Asks the app for its tools; false if it didn't answer in time. */
  const refresh = (app: App, ms: number) =>
    new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer)
        app.refreshed.delete(answered)
        resolve(ok)
      }
      const answered = () => done(apps.get(app.device.deviceId) === app)
      const timer = setTimeout(() => done(false), ms)
      app.refreshed.add(answered)
      toApp(app.ws, { type: 'listTools' })
    })

  // A reload can leave the old socket open with no JS behind it, which still answers WebSocket pings.
  const probe = (app: App) => {
    app.probe ??= refresh(app, probeMs).then((ok) => {
      app.probe = undefined
      if (!ok) drop(app, 'did not answer after another app with its pin connected')
    })
  }

  const receive = (app: App, message: AppMessage) => {
    if (message.type === 'result') {
      const { type: _, ...result } = message
      app.pending.get(result.id)?.(result)
    } else if (message.type === 'toolsChanged') {
      app.device = { ...app.device, tools: message.tools }
      for (const done of app.refreshed) done()
      for (const client of app.clients) client.send({ push: 'tools', tools: message.tools })
    } else if (message.type === 'event') {
      for (const client of app.clients)
        client.send({ push: 'event', name: message.name, data: message.data })
    }
  }

  const wss = new WebSocketServer({
    host,
    port: options.port ?? DAEMON_PORT,
    // Without a token, a web page open in a browser on this machine must not pose as an app.
    verifyClient: ({ origin }: { origin?: string }) =>
      token !== undefined || localOrigin(origin || undefined),
  })
  const alive = new WeakSet<WebSocket>()
  wss.on('connection', (ws) => {
    let app: App | undefined
    alive.add(ws)
    const refuse = (code: RefusalCode, message: string) => {
      log(`refused an app: ${message}`)
      toApp(ws, { type: 'error', code, message })
      ws.close(1008, code)
    }
    const helloTimer = setTimeout(() => ws.terminate(), options.helloMs ?? 5000)
    ws.on('pong', () => alive.add(ws))
    ws.on('error', () => {})
    ws.on('close', () => {
      clearTimeout(helloTimer)
      if (app) drop(app, 'socket closed')
    })
    ws.on('message', (data) => {
      if (ws.readyState !== ws.OPEN) return
      alive.add(ws)
      let message: AppMessage | null
      try {
        message = parseAppMessage(String(data))
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        if (app) log(`ignored from ${label(app.device)}: ${why}`)
        else refuse('bad-message', why)
        return
      }
      if (!message) return
      if (app) {
        if (message.type !== 'hello') receive(app, message)
        return
      }
      if (message.type !== 'hello') return refuse('bad-message', 'the first message must be hello')
      if (token !== undefined && !sameToken(message.token, token))
        return refuse('unauthorized', 'wrong or missing token')
      if (message.protocolVersion !== PROTOCOL_VERSION)
        return refuse(
          'protocol',
          `this daemon speaks protocol ${PROTOCOL_VERSION}, the app ${message.protocolVersion}`,
        )
      clearTimeout(helloTimer)
      const { device } = message
      const same = apps.get(device.deviceId)
      if (same) drop(same, 'it connected again')
      const pin: AppPin = { name: device.name, platform: device.platform, runtime: device.runtime }
      const twins = [...apps.values()].filter((a) => matchesPin(a.device, pin))
      app = { ws, device, clients: new Set(), pending: new Map(), refreshed: new Set() }
      apps.set(device.deviceId, app)
      if (!known.some((d) => matchesPin(d, pin))) known.push(device)
      toApp(ws, { type: 'welcome', protocolVersion: PROTOCOL_VERSION })
      log(`connected: ${label(device)}, ${device.tools.length} tools`)
      for (const twin of twins) probe(twin)
      for (const arrived of arrivals) arrived()
    })
  })
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) ws.terminate()
      else {
        alive.delete(ws)
        ws.ping()
      }
    }
  }, options.heartbeatMs ?? 5000)

  /** Resolves once an app matching `pin` is connected, or after `ms`. */
  const arrival = (pin: AppPin, ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        arrivals.delete(check)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const check = () => {
        if ([...apps.values()].some((a) => matchesPin(a.device, pin))) done()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done)
      arrivals.add(check)
      check()
    })

  const handle = async (client: Client, req: DaemonRequest, gone: AbortSignal) => {
    if (req.op === 'list') {
      const { pin, waitMs } = req
      if (pin && waitMs && known.some((d) => matchesPin(d, pin)))
        await arrival(pin, waitMs, gone)
      await Promise.all([...apps.values()].map((a) => a.probe))
      client.send({ id: req.id, apps: [...apps.values()].map((a) => a.device), listening: url })
    } else if (req.op === 'attach') {
      const app = apps.get(req.deviceId)
      if (app) await refresh(app, 1000)
      if (!app || apps.get(req.deviceId) !== app) {
        client.send({ id: req.id, error: `No app with id ${req.deviceId} is connected` })
        return
      }
      client.app?.clients.delete(client)
      client.app = app
      app.clients.add(client)
      client.send({ id: req.id, device: app.device })
    } else if (req.op === 'call') {
      const app = client.app
      const { call } = req
      if (!app || apps.get(app.device.deviceId) !== app) {
        const error = app ? `${app.device.name} disconnected from the daemon` : 'No app attached'
        client.send({ id: req.id, result: { id: call.id, from: '', ok: false, error, ms: 0 } })
        return
      }
      // Clients pick their own ids, so two could collide at the app.
      const id = `d${++seq}`
      const forget = () => app.pending.delete(id)
      app.pending.set(id, (result) => {
        forget()
        gone.removeEventListener('abort', forget)
        client.send({ id: req.id, result: { ...result, id: call.id } })
      })
      gone.addEventListener('abort', forget, { once: true })
      toApp(app.ws, { ...call, type: 'call', id, to: undefined })
    } else {
      const { id, op } = req as { id: number; op: string }
      client.send({ id, error: `Unknown request "${op}"` })
    }
  }

  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    const gone = new AbortController()
    const client: Client = {
      send: (message) => {
        if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
      },
    }
    socket.on('error', () => {})
    socket.on('close', () => {
      sockets.delete(socket)
      client.app?.clients.delete(client)
      gone.abort()
    })
    const lines = createInterface({ input: socket })
    lines.on('error', () => {})
    lines.on('line', (line) => {
      let req: DaemonRequest
      try {
        req = JSON.parse(line) as DaemonRequest
      } catch {
        socket.destroy()
        return
      }
      handle(client, req, gone.signal).catch((error: unknown) => {
        client.send({ id: req.id, error: error instanceof Error ? error.message : String(error) })
      })
    })
  })

  let url = ''
  let port = 0
  const closeApps = () => {
    clearInterval(heartbeat)
    for (const ws of wss.clients) ws.terminate()
    return new Promise<void>((resolve) => wss.close(() => resolve()))
  }
  try {
    await listen((done) => wss.once('listening', done), wss)
    port = (wss.address() as { port: number }).port
    url = `ws://${host.includes(':') ? `[${host}]` : host}:${port}`
    // Left by a daemon that was killed; nothing answered on it above.
    if (unix) rmSync(socketFile, { force: true })
    await listen((done) => server.listen(socketFile, done), server)
    if (unix) chmodSync(socketFile, 0o600)
  } catch (error) {
    await closeApps()
    server.close()
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
      throw new Error(`Port ${options.port ?? DAEMON_PORT} on ${host} is in use; pass --port`, {
        cause: error,
      })
    throw error
  }
  wss.on('error', (error) => log(`websocket server: ${error.message}`))

  let stopping: Promise<void> | undefined
  return {
    url,
    port,
    socket: socketFile,
    stop: () => {
      stopping ??= (async () => {
        for (const app of [...apps.values()]) drop(app, 'the daemon stopped')
        const closed = new Promise<void>((resolve) => server.close(() => resolve()))
        for (const socket of sockets) socket.end()
        const cut = setTimeout(() => {
          for (const socket of sockets) socket.destroy()
        }, 500)
        await Promise.all([closed, closeApps()])
        clearTimeout(cut)
        if (unix) rmSync(socketFile, { force: true })
      })()
      return stopping
    },
  }
}
