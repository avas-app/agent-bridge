// SPIKE: server.ts's logic with the transports taken out. server.ts still has its own copy.
import type { AppPin } from '../client/connection'
import { createGate } from './gate'
import { type DeviceInfo, PROTOCOL_VERSION, type ResultMessage } from '../shared/protocol'
import { type AppMessage, type DaemonMessage, parseAppMessage, type RefusalCode } from '../shared/wire'
import { type DaemonPush, type DaemonRequest, type DaemonResponse, matchesPin } from './protocol'
import type { AppDaemonOptions } from './server'

/** What `ws`'s WebSocket and Bun's ServerWebSocket have in common. */
export type Peer = {
  send(data: string): unknown
  close(code?: number, reason?: string): void
  terminate(): void
  readonly readyState: number
}

export type Client = {
  send: (message: DaemonResponse | DaemonPush) => void
  app?: App
  calls: Map<number, () => void>
}

type App = {
  ws: Peer
  device: DeviceInfo
  clients: Set<Client>
  pending: Map<string, (result: ResultMessage) => void>
  refreshed: Set<() => void>
  probe?: Promise<void>
}

const OPEN = 1
export const MAX_FRAME = 16 * 1024 * 1024
const MAX_HELLO = 64 * 1024
const REFUSE_MS = 500

/** The hosts a simulator or emulator reaches this machine's loopback by. */
const LOCAL_ORIGINS = new Set(['localhost', '127.0.0.1', '[::1]', '10.0.2.2', '10.0.3.2'])

export function localOrigin(origin: string | undefined) {
  if (origin === undefined) return true
  try {
    return LOCAL_ORIGINS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

const digest = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest()
const sameToken = (given: string | undefined, wanted: string) =>
  given !== undefined && crypto.timingSafeEqual(digest(given), digest(wanted))

const label = (d: DeviceInfo) =>
  `${d.name} (${d.platform}${d.runtime ? `, ${d.runtime}` : ''}, ${d.deviceId})`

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

export function createCore(options: AppDaemonOptions, url: () => string) {
  const { token } = options
  const log = options.log ?? (() => {})
  const probeMs = options.probeMs ?? 2000
  const gate = createGate()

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

  const toApp = (ws: Peer, message: DaemonMessage) => ws.send(JSON.stringify(message))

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

  /** For each app socket; undefined when the gate cut it. */
  const connectApp = (ws: Peer, address: string) => {
    const release = gate.admit(address)
    if (!release) {
      ws.terminate()
      return undefined
    }
    let app: App | undefined
    let greeted = false
    let penalised = false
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
        if (ws.readyState !== OPEN) return
        if (apps.has(device.deviceId))
          return refuse('duplicate', `an app with deviceId ${device.deviceId} is already connected and answering`)
      }
      const pin: AppPin = { name: device.name, platform: device.platform, runtime: device.runtime }
      const twins = [...apps.values()].filter((a) => matchesPin(a.device, pin))
      app = { ws, device, clients: new Set(), pending: new Map(), refreshed: new Set() }
      apps.set(device.deviceId, app)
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
    return {
      closed: () => {
        clearTimeout(helloTimer)
        if (!penalised) release()
        if (app) drop(app, 'socket closed')
      },
      message: (data: string | Buffer) => {
        if (ws.readyState !== OPEN) return
        if (!app) {
          if (greeted) return
          if (Buffer.byteLength(data) > MAX_HELLO)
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
            if (ws.readyState === OPEN) refuse('unauthorized', 'wrong or missing token')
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
      },
    }
  }

  const handle = async (client: Client, req: DaemonRequest, gone: AbortSignal) => {
    if (req.op === 'list') {
      const { pin, waitMs } = req
      if (pin && waitMs && known.some((d) => matchesPin(d, pin))) {
        const back = () =>
          [...apps.values()].some((a) => matchesPin(a.device, pin) && !isRival(pin, a.device))
        await waitUntil(arrivals, back, waitMs, gone)
      }
      await Promise.all([...apps.values()].map((a) => a.probe))
      const devices = [...apps.values()].map((a) => a.device)
      const others = pin && devices.filter((d) => isRival(pin, d)).map((d) => d.deviceId)
      client.send({ id: req.id, apps: devices, rivals: others, listening: url() })
    } else if (req.op === 'attach') {
      const app = apps.get(req.deviceId)
      const attachMs = options.attachMs ?? 3000
      if (app && !(await refresh(app, attachMs)) && apps.get(req.deviceId) === app) {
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
    } else {
      const { id, op } = req as { id: number; op: string }
      client.send({ id, error: `Unknown request "${op}"` })
    }
  }

  const connectClient = (send: Client['send']) => {
    const gone = new AbortController()
    const client: Client = { calls: new Map(), send }
    return {
      /** False on a line that isn't JSON: the caller cuts the socket. */
      line: (line: string) => {
        let req: DaemonRequest
        try {
          req = JSON.parse(line) as DaemonRequest
        } catch {
          return false
        }
        handle(client, req, gone.signal).catch((error: unknown) => {
          client.send({ id: req.id, error: error instanceof Error ? error.message : String(error) })
        })
        return true
      },
      closed: () => {
        client.app?.clients.delete(client)
        for (const forget of client.calls.values()) forget()
        gone.abort()
      },
    }
  }

  return {
    connectApp,
    connectClient,
    dropAll: (reason: string) => {
      for (const app of [...apps.values()]) drop(app, reason)
    },
  }
}
