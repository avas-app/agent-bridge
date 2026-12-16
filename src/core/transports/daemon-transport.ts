import { failedResult, PROTOCOL_VERSION } from '../../shared/protocol'
import {
  type AppMessage,
  DAEMON_PORT,
  parseDaemonMessage,
} from '../../shared/wire'
import type { Socket, SocketConstructor, Transport, TransportContext } from '../types'

export type DaemonTransportOptions = {
  /** Default: `ws://<dev-server host>:8099`, else `ws://localhost:8099`. */
  url?: string
  /** Needed when the daemon was started with `--token`. */
  token?: string
}

const OPEN = 1
const FIRST_RETRY_MS = 250
const MAX_RETRY_MS = 3000
/** How long a welcomed connection must last before the backoff and the warning start over. */
const STABLE_MS = 10_000

function defaultUrl(context: TransportContext) {
  const server = context.devServerHost?.() || 'localhost'
  // Drops the dev server's port; a bare IPv6 address has several colons and none.
  const host = /^(\[.*\]|[^:]*)(:\d+)?$/.exec(server)?.[1] ?? `[${server}]`
  return `ws://${host}:${DAEMON_PORT}`
}

// Browsers block ws:// from an https:// page, except on localhost.
function httpsHint(url: string): string {
  const page = (globalThis as { location?: { protocol?: string } }).location
  if (page?.protocol !== 'https:' || !url.startsWith('ws:')) return ''
  return ". An https:// page needs the daemon behind a TLS proxy and daemonTransport({ url: 'wss://…' })"
}

/**
 * Dials out to `agent-bridge daemon`, for apps with no Metro or debugger.
 * Reconnects with backoff after a drop, and says hello again each time.
 */
export function daemonTransport(options: DaemonTransportOptions = {}): Transport {
  return {
    name: 'daemon',
    start(context) {
      const url = options.url ?? defaultUrl(context)
      let socket: Socket | null = null
      let timer: ReturnType<typeof setTimeout> | undefined
      let delay = FIRST_RETRY_MS
      let stopped = false
      let stable: ReturnType<typeof setTimeout> | undefined
      let warned = false

      const warn = (text: string) => {
        if (warned) return
        warned = true
        console.warn(`agent-bridge: ${text}`)
      }

      const retry = () => {
        if (stopped) return
        clearTimeout(timer)
        timer = setTimeout(connect, delay)
        delay = Math.min(delay * 2, MAX_RETRY_MS)
      }

      function connect() {
        const WebSocket =
          context.webSocket ?? (globalThis as { WebSocket?: SocketConstructor }).WebSocket
        let ws: Socket
        try {
          if (!WebSocket) throw new Error('there is no global WebSocket')
          ws = new WebSocket(url)
        } catch (error) {
          warn(`can't reach the daemon at ${url}: ${String(error).replace(/\.$/, '')}${httpsHint(url)}`)
          retry()
          return
        }
        socket = ws
        let listed = ''
        const send = (message: AppMessage) => {
          if (ws.readyState === OPEN) ws.send(JSON.stringify(message))
        }
        const sendTools = (always: boolean) => {
          const { tools } = context.info()
          const next = JSON.stringify(tools)
          if (!always && next === listed) return
          listed = next
          send({ type: 'toolsChanged', tools })
        }
        ws.onopen = () => {
          const device = context.info()
          listed = JSON.stringify(device.tools)
          send({
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            ...(options.token !== undefined && { token: options.token }),
            device,
          })
        }
        ws.onmessage = ({ data }) => {
          let message: ReturnType<typeof parseDaemonMessage>
          try {
            message = parseDaemonMessage(String(data))
          } catch {
            return
          }
          if (message?.type === 'welcome') {
            clearTimeout(stable)
            stable = setTimeout(() => {
              delay = FIRST_RETRY_MS
              warned = false
            }, STABLE_MS)
          } else if (message?.type === 'error') {
            warn(`the daemon at ${url} refused this app: ${message.message}`)
          } else if (message?.type === 'listTools') {
            sendTools(true)
          } else if (message?.type === 'call') {
            const { type: _, ...call } = message
            const from = context.info().deviceId
            void context
              .dispatch(call)
              .then((result) => send({ type: 'result', ...result }))
              .catch((error: unknown) =>
                send({ type: 'result', ...failedResult(call.id, from, error) }),
              )
              .then(() => sendTools(false))
          }
        }
        // A close always follows an error.
        ws.onerror = () => {}
        ws.onclose = () => {
          if (socket !== ws) return
          socket = null
          clearTimeout(stable)
          retry()
        }
      }

      connect()
      return () => {
        stopped = true
        clearTimeout(timer)
        clearTimeout(stable)
        const open = socket
        socket = null
        open?.close()
      }
    },
  }
}
