import { createHash, timingSafeEqual } from 'node:crypto'
import { chmodSync, rmSync } from 'node:fs'
import { type Server, type Socket, createConnection, createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { type WebSocket, WebSocketServer } from 'ws'

import { version } from '../../package.json'
import type { AppPin, Connection } from '../client/connection'
import { connectDaemon, type Link, requester } from '../client/daemon'
import { openConnection, type OpenOptions } from '../client/open'
import { encodeLine } from '../client/session/protocol'
import { createGate } from './gate'
import { isLoopback } from './loopback'
import { type DeviceInfo, PROTOCOL_VERSION, type ResultMessage, type ToolInfo } from '../shared/protocol'
import {
  type AppMessage,
  DAEMON_PORT,
  type DaemonMessage,
  parseAppMessage,
  type RefusalCode,
} from '../shared/wire'
import {
  DAEMON_PROTOCOL,
  type DaemonPush,
  type DaemonRequest,
  type DaemonResponse,
  daemonSocket,
  matchesPin,
} from './protocol'
import { createSessions, isSessionOp } from './sessions'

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
  /** How long a new socket has to say hello. Default 2 s. */
  helloMs?: number
  /** How long an app has to answer when a client attaches. Default 3 s. */
  attachMs?: number
  /** Ask to exit after this long with no app, client or session. Default 0: never. */
  idleMs?: number
}

export type AppDaemon = {
  /** Where apps connect. */
  url: string
  port: number
  socket: string
  /** Resolves when the daemon wants to be stopped: it was idle, or a client asked. */
  exit: Promise<'idle' | 'asked'>
  /** Stops every session, restoring each, then disconnects apps and clients. */
  stop: () => Promise<void>
}

type Client = {
  send: (message: DaemonResponse | DaemonPush) => void
  app?: App
  /** Aborted once the client has left. */
  gone: AbortSignal
  /** Drops a call still in flight, by the client's request id. */
  calls: Map<number, () => void>
}

type App = {
  ws: WebSocket
  device: DeviceInfo
  clients: Set<Client>
  pending: Map<string, (result: ResultMessage) => void>
  /** Called on the next toolsChanged. */
  refreshed: Set<() => void>
  probe?: Promise<void>
}

/** Fits the largest reply, a `screen.capture` of about 4 MB of base64, with room to spare. */
const MAX_FRAME = 16 * 1024 * 1024
const MAX_HELLO = 64 * 1024
const MIN_TOKEN = 16
const REFUSE_MS = 500

export { isLoopback } from './loopback'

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

/** Resolves once `ready` holds, checked whenever a listener is called, or after `ms` or an abort. */
export const waitUntil = (
  listeners: Set<() => void>,
  ready: () => boolean,
  ms: number,
  signal: AbortSignal,
) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      listeners.delete(check)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const check = () => {
      if (ready()) done()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
    listeners.add(check)
    check()
  })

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
  const log = options.log ?? (() => {})
  const probeMs = options.probeMs ?? 2000

  const apps = new Map<string, App>()
  /** Every pin seen since the daemon started, so a client can wait for an app that is reloading. */
  const known: DeviceInfo[] = []
  const arrivals = new Set<() => void>()
  /** Pairs of install ids seen answering side by side, so a pin to one never moves to the other. */
  const rivals = new Set<string>()
  const pair = (a: string, b: string) => JSON.stringify([a, b].sort())
  const isRival = (pin: AppPin, d: DeviceInfo) =>
    !!pin.installId && !!d.installId && rivals.has(pair(pin.installId, d.installId))
  let seq = 0

  let askExit: (why: 'idle' | 'asked') => void = () => {}
  const exit = new Promise<'idle' | 'asked'>((resolve) => {
    askExit = resolve
  })
  const sockets = new Set<Socket>()
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let stopping: Promise<void> | undefined
  const quiet = () => !apps.size && !sockets.size && !sessions.count()
  const rearm = () => {
    clearTimeout(idleTimer)
    if (!options.idleMs || stopping || !quiet()) return
    idleTimer = setTimeout(() => {
      if (quiet()) askExit('idle')
    }, options.idleMs)
  }
  const sessions = createSessions({
    connect: (o, onTools) => connectInProcess(o, onTools),
    changed: () => rearm(),
  })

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
    rearm()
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
  const probe = (app: App) =>
    (app.probe ??= refresh(app, probeMs).then((ok) => {
      app.probe = undefined
      if (!ok) drop(app, 'did not answer after another app connected in its place')
    }))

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
    maxPayload: MAX_FRAME,
    // Without a token, a web page open in a browser on this machine must not pose as an app.
    verifyClient: ({ origin }: { origin?: string }) =>
      token !== undefined || localOrigin(origin || undefined),
  })
  const alive = new WeakSet<WebSocket>()
  const gate = createGate()
  wss.on('connection', (ws, req) => {
    ws.on('error', () => {})
    const address = req.socket.remoteAddress ?? ''
    const release = gate.admit(address)
    if (!release) return ws.terminate()
    let app: App | undefined
    let greeted = false
    let penalised = false
    alive.add(ws)
    const refuse = (code: RefusalCode, message: string) => {
      greeted = true
      log(`refused an app: ${message}`)
      toApp(ws, { type: 'error', code, message })
      ws.close(1008, code)
    }
    const helloTimer = setTimeout(() => ws.terminate(), options.helloMs ?? 2000)
    const join = async (device: DeviceInfo) => {
      const same = apps.get(device.deviceId)
      if (same) {
        await probe(same)
        if (ws.readyState !== ws.OPEN) return
        if (apps.has(device.deviceId))
          return refuse('duplicate', `an app with deviceId ${device.deviceId} is already connected and answering`)
      }
      const pin: AppPin = { name: device.name, platform: device.platform, runtime: device.runtime }
      const twins = [...apps.values()].filter((a) => matchesPin(a.device, pin))
      app = { ws, device, clients: new Set(), pending: new Map(), refreshed: new Set() }
      apps.set(device.deviceId, app)
      rearm()
      if (!known.some((d) => matchesPin(d, pin))) known.push(device)
      toApp(ws, { type: 'welcome', protocolVersion: PROTOCOL_VERSION })
      log(`connected: ${label(device)}, ${device.tools.length} tools`)
      for (const twin of twins)
        void probe(twin).then(() => {
          const a = twin.device.installId
          const b = device.installId
          if (apps.get(twin.device.deviceId) === twin && a && b && a !== b) rivals.add(pair(a, b))
        })
      for (const arrived of arrivals) arrived()
    }
    ws.on('pong', () => alive.add(ws))
    ws.on('close', () => {
      clearTimeout(helloTimer)
      // A refused guess keeps its slot for the whole delay, so hanging up early buys nothing.
      if (!penalised) release()
      if (app) drop(app, 'socket closed')
    })
    ws.on('message', (data) => {
      if (ws.readyState !== ws.OPEN) return
      alive.add(ws)
      if (!app) {
        if (greeted) return
        if ((data as Buffer).length > MAX_HELLO)
          return refuse('bad-message', `hello must be under ${MAX_HELLO / 1024} KiB`)
      }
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
      if (token !== undefined && !sameToken(message.token, token)) {
        greeted = true
        penalised = true
        gate.failed(address)
        clearTimeout(helloTimer)
        setTimeout(() => {
          release()
          if (ws.readyState === ws.OPEN) refuse('unauthorized', 'wrong or missing token')
        }, REFUSE_MS)
        return
      }
      if (message.protocolVersion !== PROTOCOL_VERSION)
        return refuse(
          'protocol',
          `this daemon speaks protocol ${PROTOCOL_VERSION}, the app ${message.protocolVersion}`,
        )
      greeted = true
      gate.succeeded(address)
      clearTimeout(helloTimer)
      release()
      void join(message.device)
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

  const handle = async (client: Client, req: DaemonRequest) => {
    if (req.op === 'list') {
      const { pin, waitMs } = req
      if (pin && waitMs && known.some((d) => matchesPin(d, pin))) {
        const back = () =>
          [...apps.values()].some((a) => matchesPin(a.device, pin) && !isRival(pin, a.device))
        await waitUntil(arrivals, back, waitMs, client.gone)
      }
      await Promise.all([...apps.values()].map((a) => a.probe))
      const devices = [...apps.values()].map((a) => a.device)
      const others = pin && devices.filter((d) => isRival(pin, d)).map((d) => d.deviceId)
      const daemon = { protocol: DAEMON_PROTOCOL, version, pid: process.pid, token: token !== undefined }
      client.send({ id: req.id, apps: devices, rivals: others, listening: url, daemon })
    } else if (req.op === 'attach') {
      const app = apps.get(req.deviceId)
      const attachMs = options.attachMs ?? 3000
      const answered = app && (await refresh(app, attachMs))
      // Gone while the app was asked: adding it now would leave it there for good.
      if (client.gone.aborted) return
      if (app && !answered && apps.get(req.deviceId) === app) {
        // Calls in flight mean its code runs and is only busy; a reload leftover has none.
        if (app.pending.size > 0) {
          client.send({ id: req.id, error: `${app.device.name} is busy and did not answer within ${attachMs} ms; try again` })
          return
        }
        const error = `${app.device.name} did not answer within ${attachMs} ms, so the daemon dropped it; it can reconnect once its code runs`
        drop(app, 'did not answer when a client attached')
        client.send({ id: req.id, error })
        return
      }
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
      const forget = () => {
        app.pending.delete(id)
        client.calls.delete(req.id)
      }
      app.pending.set(id, (result) => {
        forget()
        client.send({ id: req.id, result: { ...result, id: call.id } })
      })
      client.calls.set(req.id, forget)
      toApp(app.ws, { ...call, type: 'call', id, to: undefined })
    } else if (req.op === 'cancel') {
      client.calls.get(req.request)?.()
    } else if (isSessionOp(req)) {
      await sessions.handle(client, req)
    } else if (req.op === 'daemon.exit') {
      const open = sessions.count()
      if (open) {
        client.send({ id: req.id, error: `${open} session${open === 1 ? ' is' : 's are'} open` })
        return
      }
      // Before the reply, so no session can open on a daemon that agreed to go.
      void sessions.stop()
      client.send({ id: req.id })
      askExit('asked')
    } else {
      const { id, op } = req as { id: number; op: string }
      client.send({ id, error: `Unknown request "${op}"` })
    }
  }

  const fail = (client: Client, id: number) => (error: unknown) =>
    client.send({ id, error: error instanceof Error ? error.message : String(error) })

  /** A client of this daemon with no socket, for the sessions it holds. */
  const localLink = (signal: AbortSignal | undefined, onTools: (tools: ToolInfo[]) => void) => {
    const gone = new AbortController()
    const waiting = new Map<number, (res: DaemonResponse) => void>()
    const pushes: Array<(push: DaemonPush) => void> = []
    const closes: Array<() => void> = []
    let id = 0
    const client: Client = {
      calls: new Map(),
      gone: gone.signal,
      // Later, as off a socket: a reply must not run inside the loop that sent it.
      send: (message) =>
        queueMicrotask(() => {
          if (gone.signal.aborted) return
          try {
            if ('push' in message) {
              if (message.push === 'tools') onTools(message.tools)
              for (const listener of pushes) listener(message)
              return
            }
            if (message.device) onTools(message.device.tools)
            waiting.get(message.id)?.(message)
            waiting.delete(message.id)
          } catch (error) {
            log(`in-process client: ${String(error)}`)
          }
        }),
    }
    const close = () => {
      if (gone.signal.aborted) return
      gone.abort()
      signal?.removeEventListener('abort', close)
      client.app?.clients.delete(client)
      for (const forget of client.calls.values()) forget()
      for (const [requestId, done] of waiting) done({ id: requestId, error: 'The daemon closed the connection' })
      waiting.clear()
      for (const listener of closes) listener()
    }
    const send: Link['send'] = (req, reply) => {
      const request = { ...req, id: ++id } as DaemonRequest
      if (gone.signal.aborted) {
        reply({ id: request.id, error: 'The daemon closed the connection' })
        return request.id
      }
      waiting.set(request.id, reply)
      handle(client, request).catch(fail(client, request.id))
      return request.id
    }
    const link: Link = {
      send,
      request: requester(send, close, 'in this process'),
      cancel: (request) => {
        if (waiting.delete(request)) client.calls.get(request)?.()
      },
      onPush: (listener) => pushes.push(listener),
      onClose: (listener) => closes.push(listener),
      opened: () => signal?.removeEventListener('abort', close),
      close,
    }
    if (signal?.aborted) close()
    else signal?.addEventListener('abort', close, { once: true })
    return link
  }

  const connectInProcess = (
    o: OpenOptions,
    onTools: (tools: ToolInfo[]) => void,
  ): Promise<Connection> =>
    openConnection(o, (device, signal, pin) =>
      connectDaemon(device, signal, pin, async (cut) => localLink(cut, onTools)),
    )

  const server: Server = createServer((socket) => {
    sockets.add(socket)
    const gone = new AbortController()
    const client: Client = {
      calls: new Map(),
      gone: gone.signal,
      send: (message) => {
        if (!socket.destroyed) socket.write(encodeLine(message))
      },
    }
    rearm()
    socket.on('error', () => {})
    socket.on('close', () => {
      sockets.delete(socket)
      client.app?.clients.delete(client)
      for (const forget of client.calls.values()) forget()
      gone.abort()
      sessions.leave(client)
      rearm()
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
      // `null` or a number parses, and reading its id would throw uncaught.
      if (!req || typeof req !== 'object') {
        socket.destroy()
        return
      }
      handle(client, req).catch(fail(client, req.id))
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

  rearm()
  return {
    url,
    port,
    socket: socketFile,
    exit,
    stop: () => {
      stopping ??= (async () => {
        clearTimeout(idleTimer)
        // While apps are still connected: a restore needs them.
        await sessions.stop()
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
