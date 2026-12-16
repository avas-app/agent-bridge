import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

import {
  type DaemonPush,
  type DaemonRequest,
  type DaemonResponse,
  daemonSocket,
  matchesPin,
} from '../daemon/protocol'
import type { CallMessage, DeviceInfo, ResultMessage } from '../../shared/protocol'
import { type AppPin, type Connection, createPending, describePin, newCallId } from './connection'
import { pickOne } from './discover'

/** A failure on the daemon's side of discovery; Metro hints don't apply to it. */
export class DaemonError extends Error {}
/** No daemon answers on the socket. */
export class NoDaemon extends DaemonError {}
/** The daemon answers but has no app that fits. */
export class NoDaemonApp extends DaemonError {}

const REPLY_MS = 2000
/** How long to wait for a pinned app the daemon knows to come back from a reload. */
const REJOIN_MS = 3000

type Request = DaemonRequest extends infer R ? (R extends DaemonRequest ? Omit<R, 'id'> : never) : never

type Link = {
  request: (req: Request, waitMs?: number) => Promise<DaemonResponse>
  send: (req: Request, reply: (res: DaemonResponse) => void) => number
  /** Stops waiting for the reply to a `call`, and tells the daemon to. */
  cancel: (id: number) => void
  onPush: (listener: (push: DaemonPush) => void) => void
  onClose: (listener: () => void) => void
  /** Ends the opening attempt: the signal no longer cuts the link. */
  opened: () => void
  close: () => void
}

function openLink(signal?: AbortSignal): Promise<Link> {
  const path = daemonSocket()
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    const waiting = new Map<number, (res: DaemonResponse) => void>()
    const pushes: Array<(push: DaemonPush) => void> = []
    const closes: Array<() => void> = []
    let seq = 0
    const abort = () => socket.destroy()
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const send: Link['send'] = (req, reply) => {
      const id = ++seq
      waiting.set(id, reply)
      socket.write(`${JSON.stringify({ ...req, id })}\n`)
      return id
    }
    const cancel: Link['cancel'] = (request) => {
      if (waiting.delete(request) && !socket.destroyed)
        socket.write(`${JSON.stringify({ op: 'cancel', request, id: ++seq })}\n`)
    }
    socket.on('error', (error) =>
      reject(new NoDaemon(`No agent-bridge daemon answers on ${path} (${error.message}). Start one with \`agent-bridge daemon\`.`)),
    )
    socket.on('close', () => {
      signal?.removeEventListener('abort', abort)
      reject(new NoDaemon(`The daemon on ${path} closed the connection`))
      for (const [id, done] of waiting) done({ id, error: 'The daemon closed the connection' })
      waiting.clear()
      for (const listener of closes) listener()
    })
    const lines = createInterface({ input: socket })
    lines.on('error', () => {})
    lines.on('line', (line) => {
      const message = JSON.parse(line) as DaemonResponse | DaemonPush
      if ('push' in message) {
        for (const listener of pushes) listener(message)
        return
      }
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    })
    socket.once('connect', () =>
      resolve({
        send,
        cancel,
        request: (req, waitMs = 0) =>
          new Promise((done, fail) => {
            const timer = setTimeout(() => {
              fail(new NoDaemon(`The daemon on ${path} didn't answer`))
              socket.destroy()
            }, REPLY_MS + waitMs)
            send(req, (res) => {
              clearTimeout(timer)
              if (res.error) fail(new DaemonError(res.error))
              else done(res)
            })
          }),
        onPush: (listener) => pushes.push(listener),
        onClose: (listener) => closes.push(listener),
        opened: () => signal?.removeEventListener('abort', abort),
        close: () => socket.end(),
      }),
    )
  })
}

/** The daemon's apps and where it listens for them, or null when none runs. */
export async function daemonStatus(): Promise<{ apps: DeviceInfo[]; listening: string } | null> {
  let link: Link | undefined
  try {
    link = await openLink()
    const res = await link.request({ op: 'list' })
    return { apps: res.apps ?? [], listening: res.listening ?? '' }
  } catch (error) {
    if (error instanceof DaemonError) return null
    throw error
  } finally {
    link?.close()
  }
}

export const daemonAppName = (d: DeviceInfo) =>
  `${d.name} [${d.platform}${d.runtime ? `, ${d.runtime}` : ''}]`

const label = (d: DeviceInfo) => `${daemonAppName(d)} ${d.deviceId}`

export async function connectDaemon(
  device?: string,
  signal?: AbortSignal,
  pin?: AppPin,
): Promise<Connection> {
  const link = await openLink(signal)
  try {
    const listed = await link.request(
      pin ? { op: 'list', pin, waitMs: REJOIN_MS } : { op: 'list' },
      pin ? REJOIN_MS : 0,
    )
    const all = listed.apps ?? []
    const connected = all.map(label).join('; ') || 'none'
    let candidates = all
    if (pin) {
      candidates = all.filter((d) => matchesPin(d, pin) && !listed.rivals?.includes(d.deviceId))
      if (pin.openId) candidates = candidates.filter((d) => d.openId === pin.openId)
      const same = candidates.filter((d) => pin.installId && d.installId === pin.installId)
      if (same.length) candidates = same
      // Never "pick one" mid-run: the latest to check in is the one that just reloaded.
      if (pin.openId) candidates = candidates.slice(-1)
    }
    if (pin && !candidates.length)
      throw new NoDaemonApp(`${describePin(pin)} is not connected to the daemon; connected: ${connected}`)
    const wanted = device?.toLowerCase()
    // An install id survives a reload, which the label's deviceId doesn't.
    const installed = wanted ? candidates.filter((d) => d.installId?.toLowerCase() === wanted) : []
    if (installed.length) candidates = installed
    if (!installed.length && !candidates.some((d) => !wanted || label(d).toLowerCase().includes(wanted)))
      throw new NoDaemonApp(
        device
          ? `No app on the daemon matches "${device}". Connected: ${connected}`
          : `No app is connected to the daemon on ${listed.listening}.`,
      )
    let chosen: DeviceInfo
    try {
      chosen = pickOne(candidates, installed.length ? undefined : device, label)
    } catch (error) {
      throw new DaemonError((error as Error).message)
    }

    const pending = createPending()
    const events: Array<(name: string, data: unknown) => void> = []
    let lost = ''
    let info: DeviceInfo | undefined
    const fail = (reason: string) => {
      lost ||= reason
      pending.failAll(lost)
    }
    link.onPush((push) => {
      if (push.push === 'gone') fail(push.reason)
      else if (push.push === 'tools' && info) info.tools = push.tools
      else if (push.push === 'event') for (const listener of events) listener(push.name, push.data)
    })
    link.onClose(() => fail('The daemon socket closed'))
    info = (await link.request({ op: 'attach', deviceId: chosen.deviceId }, 1000)).device as DeviceInfo
    const attached = info
    link.opened()
    return {
      transport: 'daemon',
      device: attached,
      pin: {
        name: attached.name,
        platform: attached.platform,
        runtime: attached.runtime,
        ...(attached.installId && { installId: attached.installId }),
        ...(attached.openId && { openId: attached.openId }),
      },
      onEvent: (listener) => events.push(listener),
      call(tool, args, timeoutMs, extra) {
        if (lost) return Promise.resolve<ResultMessage>({ id: '', from: '', ok: false, error: lost, ms: 0 })
        const call: CallMessage = { id: newCallId(), tool, args, ...extra }
        const reply = pending.wait(call.id, tool, timeoutMs)
        const request = link.send({ op: 'call', call }, (res) => {
          if (res.result) pending.settle(res.result)
          else pending.settle({ id: call.id, from: '', ok: false, error: res.error ?? 'No result', ms: 0 })
        })
        return reply.catch((error: unknown) => {
          link.cancel(request)
          throw error
        })
      },
      close: link.close,
      lost: () => !!lost,
    }
  } catch (error) {
    link.close()
    throw error
  }
}

/** How long an app may take to come back from a reload. */
const REATTACH_MS = 10_000

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })

/** Attaches to the app with this installId or deviceId, waiting for one that is mid-reload. */
export async function awaitDaemonApp(
  id: string,
  signal?: AbortSignal,
  stop?: AbortSignal,
  pin?: AppPin,
): Promise<Connection> {
  const deadline = Date.now() + REATTACH_MS
  for (;;) {
    try {
      return await (pin ? connectDaemon(undefined, signal, pin) : connectDaemon(id, signal))
    } catch (error) {
      if (error instanceof NoDaemon || signal?.aborted || stop?.aborted || Date.now() >= deadline) throw error
      await pause(100, stop)
    }
  }
}

/**
 * A connection to one app that attaches again after a reload. Once `stop`
 * aborts, every call fails with its reason.
 */
export async function followDaemonApp(id: string, stop: AbortSignal): Promise<Connection> {
  let conn = await awaitDaemonApp(id, undefined, stop)
  let again: Promise<void> | undefined
  const listeners: Array<(name: string, data: unknown) => void> = []
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
  const failed = (error: string): ResultMessage => ({ id: '', from: '', ok: false, error, ms: 0 })
  const reattach = () =>
    // With an open id, the pin also keeps out tabs the daemon saw beside this one.
    (again ??= awaitDaemonApp(id, undefined, stop, conn.pin.openId ? conn.pin : undefined)
      .then((next) => {
        conn.close()
        conn = next
        for (const listener of listeners) next.onEvent?.(listener)
      })
      .finally(() => {
        again = undefined
      }))
  return {
    transport: 'daemon',
    get device() {
      return conn.device
    },
    get pin() {
      return conn.pin
    },
    onEvent: (listener) => {
      listeners.push(listener)
      conn.onEvent?.(listener)
    },
    async call(tool, args, timeoutMs, extra) {
      if (stop.aborted) return failed(message(stop.reason))
      if (conn.lost?.()) {
        try {
          await reattach()
        } catch (error) {
          return failed(message(stop.aborted ? stop.reason : error))
        }
      }
      const result = await conn.call(tool, args, timeoutMs, extra)
      // A crashed browser drops the socket just before its exit is seen.
      if (!result.ok && conn.lost?.()) await pause(200, stop)
      return !result.ok && stop.aborted ? failed(message(stop.reason)) : result
    },
    close: () => conn.close(),
  }
}
