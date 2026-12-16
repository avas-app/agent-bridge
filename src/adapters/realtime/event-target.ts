import {
  createRealtimeTap,
  type MessageSummary,
  type RealtimeConnection,
  type RealtimeTap,
} from './tap'

// oxlint-disable-next-line no-explicit-any -- WebSocket and EventSource handlers take any event
type Handler = (event: any) => void

/** The part of a WebSocket or EventSource this adapter uses. */
export type EventTargetLike = {
  readyState?: number
  send?(data: unknown): void
  addEventListener(type: string, listener: Handler, options?: unknown): void
  removeEventListener(type: string, listener: Handler, options?: unknown): void
  onmessage?: Handler | null
  onopen?: Handler | null
  onclose?: Handler | null
  onerror?: Handler | null
}

/** What `realtime.emit` delivers: a MessageEvent-shaped object. */
export type MessageEventLike = { type: string; data: unknown }

export type EventTargetToolsOptions = {
  /** Tool name prefix. Defaults to "realtime". */
  namespace?: string
  /** What to log for a message. Defaults to its data, shown parsed when it is JSON. */
  describe?: (message: MessageEventLike) => MessageSummary
}

export type EventTargetConfig = {
  /** Whether `type` carries a message; the rest are connection lifecycle events. */
  message: (type: string) => boolean
  /** readyState -> state name. */
  state: (readyState: number) => string
  /** State name -> readyState. */
  readyState: (state: string) => number
  /** States the agent may pick, for error messages. */
  states: readonly string[]
  /** The event the app sees when it becomes `state`, if any. */
  event: (state: string) => string | undefined
  /** Fields of the fake event for `event`, e.g. a close code. */
  fields: (event: string) => Record<string, unknown>
  /** The on* properties the app may set, and the event type each one is for. */
  props: Record<string, string>
  /** Appended to `realtime.emit`'s description. */
  usage: string
}

// WebSocket.send takes a string; anything else is JSON, as realtime.emit says.
const encode = (value: unknown): string =>
  typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)

// A JSON object or array in a payload is shown parsed, so credential keys redact.
const asJson = (data: unknown): unknown => {
  if (typeof data !== 'string') return data
  const text = data.trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return data
  try {
    return JSON.parse(text)
  } catch {
    return data
  }
}

const defaultDescribe = (message: MessageEventLike): MessageSummary => ({ data: asJson(message.data) })

type Tracked = {
  /** What is registered on the real target: the tap's listener, or the app's own. */
  registered: Handler
  unsubscribe?: () => void
  viaProperty?: boolean
}

/**
 * Patches a WebSocket or EventSource instance so an agent can see its messages,
 * fake incoming ones and fake the connection. `realtime.restore` puts the
 * instance back: the handlers, `send` and `readyState` it had before.
 */
export function installEventTarget(
  target: EventTargetLike,
  options: EventTargetToolsOptions,
  config: EventTargetConfig,
): RealtimeTap<MessageEventLike> {
  const methods = target as Record<string, unknown>
  const add = target.addEventListener
  const remove = target.removeEventListener
  const realSend = target.send

  const listeners = new Map<string, Map<Handler, Tracked>>()
  const lifecycle = new Map<string, Set<Handler>>()

  const realState = () => (typeof target.readyState === 'number' ? target.readyState : 0)

  const fire = (event: string) => {
    const payload = { type: event, ...config.fields(event) }
    for (const handler of [...(lifecycle.get(event) ?? [])]) handler(payload)
  }

  const readyOwn = Object.getOwnPropertyDescriptor(target, 'readyState')
  let real = realState()
  let faked: string | null = null
  let overridden = false

  const overrideReadyState = (on: boolean) => {
    if (on === overridden) return
    overridden = on
    if (on) {
      real = realState()
      Object.defineProperty(target, 'readyState', {
        configurable: true,
        enumerable: true,
        get: () => config.readyState(faked as string),
      })
    } else if (readyOwn) Object.defineProperty(target, 'readyState', readyOwn)
    else delete methods.readyState
  }

  const connection: RealtimeConnection = {
    state: () => (faked === null ? config.state(realState()) : config.state(real)),
    states: config.states,
    live: 'open',
    fake: (state, previous) => {
      faked = state
      overrideReadyState(state !== null)
      const now = state ?? config.state(real)
      if (now === previous) return
      const event = config.event(now)
      if (event) fire(event)
    },
  }

  const tap = createRealtimeTap<MessageEventLike>({
    namespace: options.namespace,
    describe: options.describe ?? defaultDescribe,
    toMessage: (values, { channel }) => ({ type: channel, data: encode(values[0]) }),
    emitUsage: config.usage,
    connection,
    onRestore: () => uninstall(),
  })

  function addListener(type: string, listener: Handler, viaProperty = false) {
    let tracked = listeners.get(type)
    if (!tracked) listeners.set(type, (tracked = new Map()))
    if (config.message(type)) {
      const wrapped = tap.wrap(type, (message) => listener(message))
      add.call(target, type, wrapped.listener)
      tracked.set(listener, { registered: wrapped.listener, unsubscribe: wrapped.unsubscribe, viaProperty })
    } else {
      add.call(target, type, listener)
      const handlers = lifecycle.get(type) ?? new Set<Handler>()
      handlers.add(listener)
      lifecycle.set(type, handlers)
      tracked.set(listener, { registered: listener, viaProperty })
    }
  }

  function removeListener(type: string, listener: Handler) {
    const tracked = listeners.get(type)?.get(listener)
    if (!tracked) return remove.call(target, type, listener)
    listeners.get(type)!.delete(listener)
    tracked.unsubscribe?.()
    remove.call(target, type, tracked.registered)
    if (!config.message(type)) lifecycle.get(type)?.delete(listener)
  }

  methods.addEventListener = function (type: string, listener: Handler, opts?: unknown) {
    if (typeof listener !== 'function') return add.call(target, type, listener, opts)
    return addListener(type, listener)
  }
  methods.removeEventListener = function (type: string, listener: Handler, opts?: unknown) {
    if (typeof listener !== 'function') return remove.call(target, type, listener, opts)
    return removeListener(type, listener)
  }

  if (typeof realSend === 'function')
    methods.send = function (this: unknown, data: unknown) {
      tap.sent('message', { data: asJson(data) })
      return realSend.call(target, data)
    }

  const propOwn = new Map<string, PropertyDescriptor | undefined>()
  const propFns = new Map<string, Handler>()
  for (const [prop, type] of Object.entries(config.props)) {
    const own = Object.getOwnPropertyDescriptor(target, prop)
    propOwn.set(prop, own)
    const initial = methods[prop]
    if (typeof initial === 'function') propFns.set(prop, initial as Handler)
    Object.defineProperty(target, prop, {
      configurable: true,
      enumerable: own?.enumerable ?? true,
      get: () => propFns.get(prop) ?? null,
      set: (value: unknown) => {
        const previous = propFns.get(prop)
        if (previous) removeListener(type, previous)
        if (typeof value === 'function') {
          propFns.set(prop, value as Handler)
          addListener(type, value as Handler, true)
        } else propFns.delete(prop)
      },
    })
  }

  function uninstall() {
    const keep: Array<[string, Handler]> = []
    for (const [type, tracked] of listeners)
      for (const [listener, entry] of tracked) {
        entry.unsubscribe?.()
        remove.call(target, type, entry.registered)
        if (!entry.viaProperty) keep.push([type, listener])
      }
    listeners.clear()
    lifecycle.clear()
    for (const [prop] of Object.entries(config.props)) {
      const fn = propFns.get(prop)
      const own = propOwn.get(prop)
      if (own) Object.defineProperty(target, prop, own)
      else delete methods[prop]
      if (fn) methods[prop] = fn
    }
    propFns.clear()
    for (const [type, listener] of keep) add.call(target, type, listener)
    methods.addEventListener = add
    methods.removeEventListener = remove
    if (typeof realSend === 'function') methods.send = realSend
    overrideReadyState(false)
  }

  return tap
}
