import {
  type EventTargetLike,
  type EventTargetToolsOptions,
  installEventTarget,
} from './event-target'
import { realtimeAdapter } from './patch'

/** A WebSocket, typed structurally. */
export type WebSocketLike = EventTargetLike & { send?(data: unknown): void }

export type WebSocketToolsOptions = EventTargetToolsOptions

// WebSocket.readyState: CONNECTING 0, OPEN 1, CLOSING 2, CLOSED 3.
const STATES = ['connecting', 'open', 'closing', 'closed'] as const

/**
 * See, fake and drop messages on an app's own `WebSocket`: `realtime.*`, where
 * the channel is the "message" event. Patches the socket, so call it where you
 * create it, before the app adds handlers. Calling it again is free.
 */
export const webSocketTools = realtimeAdapter<WebSocketLike, WebSocketToolsOptions>(
  (socket, options = {}) =>
    installEventTarget(socket, options, {
      adapter: 'websocket',
      message: (type) => type === 'message',
      state: (readyState) => STATES[readyState] ?? 'closed',
      readyState: (state) => STATES.indexOf(state as (typeof STATES)[number]),
      states: STATES,
      event: (state) => (state === 'open' ? 'open' : state === 'closed' ? 'close' : undefined),
      fields: (event, { code = 1000, reason = '', wasClean = code !== 1006 }) =>
        event === 'close' ? { code, reason, wasClean } : {},
      connectionUsage:
        'WebSocket: ["closed", { code?, reason?, wasClean? }] sets the close event (default 1000, clean).',
      props: { onmessage: 'message', onopen: 'open', onclose: 'close', onerror: 'error' },
      usage:
        'WebSocket: [event, message] with event "message"; a string goes as is, anything else is JSON.',
    }),
)
