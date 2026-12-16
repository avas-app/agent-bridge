import {
  type EventTargetLike,
  type EventTargetToolsOptions,
  installEventTarget,
} from './event-target'
import { realtimeAdapter } from './patch'

/** An EventSource, typed structurally. */
export type EventSourceLike = EventTargetLike

export type EventSourceToolsOptions = EventTargetToolsOptions

// EventSource.readyState: CONNECTING 0, OPEN 1, CLOSED 2 (there is no CLOSING).
const STATES = ['connecting', 'open', 'closed'] as const
const READY: Record<string, number> = { connecting: 0, open: 1, closed: 2 }

/**
 * See, fake and drop events on an app's own `EventSource`: `realtime.*`, where
 * the channel is the event name ("message" or a named event such as "price").
 * Patches the source, so call it where you create it, before the app adds
 * handlers. Calling it again is free.
 */
export const eventSourceTools = realtimeAdapter<EventSourceLike, EventSourceToolsOptions>(
  (source, options = {}) => {
    // React Native has no EventSource; the tools stay empty rather than break.
    if (typeof EventSource === 'undefined') return { tools: {} }
    return installEventTarget(source, options, {
      message: (type) => type !== 'open' && type !== 'error',
      state: (readyState) => (readyState === 0 ? 'connecting' : readyState === 1 ? 'open' : 'closed'),
      readyState: (state) => READY[state] ?? 2,
      states: STATES,
      event: (state) => (state === 'open' ? 'open' : undefined),
      fields: () => ({}),
      props: { onmessage: 'message', onopen: 'open', onerror: 'error' },
      usage:
        'EventSource: [event, message] where event is the event name ("message" or a named event); a string goes as is, anything else is JSON.',
    })
  },
)
