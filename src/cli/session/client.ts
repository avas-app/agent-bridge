import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

import type { TransportName } from '../client/connection'
import { explicitMetro } from '../client/discover'
import { type AgentBridge, AgentBridgeCallError, type Timed } from '../client/index'
import {
  type SessionRequest,
  type SessionResponse,
  encodeLine,
} from './protocol'
import { type SessionState, pickSession, projectRoot } from './state'

/** The socket to a session closed or never opened (not an error the app or the session reported). */
export class SessionLinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionLinkError'
  }
}

type Link = {
  request: (req: Omit<SessionRequest, 'id'>) => Promise<SessionResponse>
  close: () => void
}

/** Opens a session's socket. Requests are matched to responses by id. */
export function openSessionLink(state: SessionState): Promise<Link> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(state.socket)
    const waiting = new Map<number, (res: SessionResponse) => void>()
    let seq = 0
    let open = false
    let lastError = ''
    const gone = () =>
      `Session "${state.name}" closed the connection${lastError && `: ${lastError}`}`
    socket.once('connect', () => {
      open = true
      resolve({
        request: (req) =>
          new Promise((done, fail) => {
            if (socket.destroyed || socket.writableEnded) {
              fail(new SessionLinkError(gone()))
              return
            }
            const id = ++seq
            waiting.set(id, done)
            socket.write(encodeLine({ ...req, id }))
          }),
        close: () => socket.end(),
      })
    })
    socket.on('error', (error) => {
      lastError = error.message
      if (!open)
        reject(
          new SessionLinkError(
            `Session "${state.name}" isn't answering on ${state.socket}: ${error.message}`,
          ),
        )
    })
    socket.on('close', () => {
      for (const [id, done] of waiting) done({ id, error: gone(), linkLost: true })
      waiting.clear()
    })
    // readline re-emits the socket's errors; without a listener they go uncaught
    const lines = createInterface({ input: socket })
    lines.on('error', () => {})
    lines.on('line', (line) => {
      const res = JSON.parse(line) as SessionResponse
      waiting.get(res.id)?.(res)
      waiting.delete(res.id)
    })
  })
}

export async function sessionRequest(
  state: SessionState,
  req: Omit<SessionRequest, 'id'>,
): Promise<SessionResponse> {
  const link = await openSessionLink(state)
  try {
    return await link.request(req)
  } finally {
    link.close()
  }
}

export type SessionConnectOptions = {
  /** Session name. Defaults to $AGENT_BRIDGE_SESSION, else the only session (matching --metro/--device when given). */
  name?: string
  metro?: string
  device?: string
  transport?: 'auto' | TransportName
  /** Per-call timeout. Default: the session's (10 s). */
  timeoutMs?: number
}

/**
 * Like `connect()`, through a running session (`agent-bridge session start`):
 * no discovery, and the app stays connected when this closes.
 */
export async function connectSession(
  options: SessionConnectOptions = {},
): Promise<AgentBridge & { session: SessionState }> {
  const state = pickSession({
    name: options.name ?? process.env.AGENT_BRIDGE_SESSION,
    metro: explicitMetro(options.metro),
    device: options.device,
    transport: options.transport,
  })
  if (!state) {
    const where = [
      explicitMetro(options.metro) && `on Metro ${explicitMetro(options.metro)}`,
      options.device && `on a device matching "${options.device}"`,
      options.transport && options.transport !== 'auto' && `using ${options.transport}`,
    ].filter(Boolean)
    throw new Error(
      `No single session matches (looked for sessions ${
        where.length
          ? where.join(', ')
          : `started in ${projectRoot()}, or in an app folder under it`
      }). Start one with \`agent-bridge session start\`, or name it.`,
    )
  }
  const link = await openSessionLink(state)
  const info = await link.request({ op: 'info' })
  if (info.error || !info.device || !info.transport) {
    link.close()
    throw new Error(info.error ?? `Session "${state.name}" sent no device`)
  }
  const device = info.device

  const timed = async <T>(
    tool: string,
    ...args: unknown[]
  ): Promise<Timed<T>> => {
    const res = await link.request({
      op: 'call',
      tool,
      args,
      timeoutMs: options.timeoutMs,
    })
    if (res.error || !res.result) {
      const why = res.error ?? 'No result'
      if (res.linkLost) throw new SessionLinkError(why)
      // Keep the notice: the reload is often why the call failed.
      throw res.notice
        ? new AgentBridgeCallError(tool, why, [], res.notice)
        : new Error(why)
    }
    const result = res.result
    const logs = result.logs ?? []
    if (!result.ok)
      throw new AgentBridgeCallError(tool, result.error, logs, res.notice)
    // Other extra fields on the result pass through as they are.
    const {
      id: _id,
      from: _from,
      ok: _ok,
      ms: appMs,
      value,
      loadId: _loadId,
      pending: _pending,
      ...extra
    } = result
    return {
      ...extra,
      value: value as T,
      ms: res.ms ?? 0,
      appMs,
      logs,
      ...(res.notice && { notice: res.notice }),
    }
  }

  return {
    session: info.state ?? state,
    transport: info.transport,
    device,
    timed,
    call: async <T>(tool: string, ...args: unknown[]) =>
      (await timed<T>(tool, ...args)).value,
    tools: () => device.tools,
    close: link.close,
  }
}
