// The socket to `agent-bridge daemon`. The thin MCP loads this, so it stays free of the transports.
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

import {
  type DaemonPush,
  type DaemonRequest,
  type DaemonResponse,
  daemonSocket,
} from '../daemon/protocol'
import { encodeLine } from './session/protocol'

/** A failure on the daemon's side of discovery; Metro hints don't apply to it. */
export class DaemonError extends Error {}
/** No daemon answers on the socket. */
export class NoDaemon extends DaemonError {}
/** The daemon answers but has no app that fits. */
export class NoDaemonApp extends DaemonError {}

const REPLY_MS = 2000

type Request = DaemonRequest extends infer R ? (R extends DaemonRequest ? Omit<R, 'id'> : never) : never

/** `linkLost`: set here when the socket closed before the daemon answered. Never sent. */
export type LinkReply = DaemonResponse & { linkLost?: boolean }

export type Link = {
  request: (req: Request, waitMs?: number) => Promise<DaemonResponse>
  send: (req: Request, reply: (res: LinkReply) => void) => number
  /** Stops waiting for the reply to a `call`, and tells the daemon to. */
  cancel: (id: number) => void
  onPush: (listener: (push: DaemonPush) => void) => void
  onClose: (listener: () => void) => void
  /** Ends the opening attempt: the signal no longer cuts the link. */
  opened: () => void
  close: () => void
}

/** `send` as a promise that rejects on an error reply, or if none comes in time. */
export const requester =
  (send: Link['send'], giveUp: () => void, where: string): Link['request'] =>
  (req, waitMs = 0) =>
    new Promise((done, fail) => {
      const timer = setTimeout(() => {
        fail(new NoDaemon(`The daemon ${where} didn't answer`))
        giveUp()
      }, REPLY_MS + waitMs)
      send(req, (res) => {
        clearTimeout(timer)
        if (res.error) fail(new DaemonError(res.error))
        else done(res)
      })
    })

export function openLink(signal?: AbortSignal): Promise<Link> {
  const path = daemonSocket()
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    const waiting = new Map<number, (res: LinkReply) => void>()
    const pushes: Array<(push: DaemonPush) => void> = []
    const closes: Array<() => void> = []
    let seq = 0
    const abort = () => socket.destroy()
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const send: Link['send'] = (req, reply) => {
      const id = ++seq
      waiting.set(id, reply)
      socket.write(encodeLine({ ...req, id }))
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
      for (const [id, done] of waiting) done({ id, error: 'The daemon closed the connection', linkLost: true })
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
        request: requester(send, () => socket.destroy(), `on ${path}`),
        onPush: (listener) => pushes.push(listener),
        onClose: (listener) => closes.push(listener),
        opened: () => signal?.removeEventListener('abort', abort),
        close: () => socket.end(),
      }),
    )
  })
}
