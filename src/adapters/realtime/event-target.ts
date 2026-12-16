import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import {
  createRealtimeTap,
  type MessageSummary,
  type RealtimeConnection,
  type RealtimeTap,
} from './tap'

// oxlint-disable-next-line no-explicit-any -- WebSocket and EventSource handlers take any event
type Handler = (event: any) => void
type Listener = Handler | { handleEvent: Handler }

/** The part of a WebSocket or EventSource this adapter uses. */
export type EventTargetLike = {
  readyState?: number
  url?: string
  send?(data: unknown): void
  addEventListener(type: string, listener: Handler, options?: unknown): void
  removeEventListener(type: string, listener: Handler, options?: unknown): void
  onmessage?: Handler | null
  onopen?: Handler | null
  onclose?: Handler | null
  onerror?: Handler | null
}

/** What `realtime.emit` delivers: a MessageEvent-shaped object. */
export type MessageEventLike = {
  type: string
  data: unknown
  origin?: string
  lastEventId?: string
  target?: unknown
  currentTarget?: unknown
}

export type EventTargetToolsOptions = {
  /** Tool name prefix. Defaults to "realtime". */
  namespace?: string
  /** What to log for a message. Defaults to its data, shown parsed when it is JSON. */
  describe?: (message: MessageEventLike) => MessageSummary
}

export type EventTargetConfig = {
  /** The name `requires()` warns under. */
  adapter: string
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
  /** Fields of the fake event for `event`, e.g. a close code, with what the agent passed. */
  fields: (event: string, details: Record<string, unknown>) => Record<string, unknown>
  /** The on* properties the app may set, and the event type each one is for. */
  props: Record<string, string>
  /** Extra fields of a fake message event. */
  messageFields?: Record<string, unknown>
  /** Appended to `realtime.emit`'s description. */
  usage: string
  /** Appended to `realtime.connection`'s description. */
  connectionUsage?: string
}

// WebSocket.send takes a string; anything else is JSON, as realtime.emit says.
const encode = (value: unknown): string =>
  typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)

// Binary data is named, not kept. A JSON object or array is shown parsed, so credential keys redact.
const readable = (data: unknown): unknown => {
  if (typeof Blob !== 'undefined' && data instanceof Blob) return `<Blob ${data.size} bytes>`
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data))
    return `<${data.constructor.name} ${data.byteLength} bytes>`
  if (typeof data !== 'string') return data
  const text = data.trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return data
  try {
    return JSON.parse(text)
  } catch {
    return data
  }
}

const defaultDescribe = (message: MessageEventLike): MessageSummary => ({ data: readable(message.data) })

const findDescriptor = (target: object, key: string): PropertyDescriptor | undefined => {
  for (let o: object | null = target; o; o = Object.getPrototypeOf(o)) {
    const found = Object.getOwnPropertyDescriptor(o, key)
    if (found) return found
  }
  return undefined
}

const captureOf = (options: unknown) =>
  typeof options === 'boolean' ? options : Boolean((options as { capture?: boolean })?.capture)

type Entry = {
  type: string
  /** The app's listener, or the prop name for an on* handler. */
  key: unknown
  capture: boolean
  /** What is registered on the target in its place. */
  wrapper: Handler
  call: Handler
  drop: () => void
}

// Present in every tool set, so the agent gets told why rather than finding nothing.
function unusableTools(namespace: string, adapter: string): Tools {
  const tools: Tools = {}
  // No `pending`: it would read a tap that nothing feeds.
  for (const [name, tool] of Object.entries(createRealtimeTap({ namespace }).tools))
    tools[name] = name.endsWith('.restore')
      ? { ...(tool as object), run: () => ({}) }
      : ({ ...(tool as object), pending: undefined } as Tools[string])
  return requires(
    adapter,
    () => false,
    'an instance to tap (this one has no addEventListener/removeEventListener)',
  )(tools)
}

/**
 * Patches a WebSocket or EventSource instance so an agent can see its messages,
 * fake incoming ones and fake the connection. Each listener is wrapped as it is
 * added and stays where the app put it; after `realtime.restore` the wrappers
 * only call through, until the next `realtime.*` call.
 */
export function installEventTarget(
  target: EventTargetLike,
  options: EventTargetToolsOptions,
  config: EventTargetConfig,
): Pick<RealtimeTap<MessageEventLike>, 'tools'> {
  if (
    typeof target?.addEventListener !== 'function' ||
    typeof target.removeEventListener !== 'function'
  )
    return { tools: unusableTools(options.namespace ?? 'realtime', config.adapter) }

  const methods = target as unknown as Record<string, unknown>
  const add = target.addEventListener
  const remove = target.removeEventListener
  const realSend = target.send
  const sendOwn = Object.getOwnPropertyDescriptor(target, 'send')
  const entries: Entry[] = []
  let active = false

  // Where the library keeps readyState decides how the real value is read while faked.
  const readyOwn = Object.getOwnPropertyDescriptor(target, 'readyState')
  const readyFound = findDescriptor(target, 'readyState')
  let real = 0
  let faked: string | null = null

  const realState = (): number => {
    if (faked === null) return target.readyState ?? 0
    if (readyFound?.get) return readyFound.get.call(target) as number
    return real
  }

  const overrideReadyState = (on: boolean) => {
    if (on) {
      real = realState()
      Object.defineProperty(target, 'readyState', {
        configurable: true,
        enumerable: true,
        get: () => config.readyState(faked as string),
        set: (value: number) => {
          real = value
          readyOwn?.set?.call(target, value)
        },
      })
    } else if (!readyOwn) delete methods.readyState
    else
      Object.defineProperty(
        target,
        'readyState',
        readyOwn.get ? readyOwn : { ...readyOwn, value: real },
      )
  }

  const origin = () => /^[a-z]+:\/\/[^/?#]+/i.exec(String(target.url ?? ''))?.[0] ?? ''
  const eventFor = (type: string, fields: Record<string, unknown>) => ({
    type,
    target,
    currentTarget: target,
    ...fields,
  })

  const connection: RealtimeConnection = {
    state: () => config.state(realState()),
    states: config.states,
    live: 'open',
    usage: config.connectionUsage,
    fake: (state, previous, details = {}) => {
      if (state === null) {
        if (faked === null) return
        const last = realState()
        faked = null
        real = last
        overrideReadyState(false)
      } else {
        if (faked === null) overrideReadyState(true)
        faked = state
      }
      const now = state ?? config.state(realState())
      if (now === previous) return
      const type = config.event(now)
      if (!type) return
      const event = eventFor(type, config.fields(type, state === null ? {} : details))
      for (const entry of entries.filter((e) => e.type === type)) entry.call(event)
    },
  }

  const tap = createRealtimeTap<MessageEventLike>({
    namespace: options.namespace,
    describe: options.describe ?? defaultDescribe,
    toMessage: (values, { channel }) =>
      eventFor(channel, {
        data: encode(values[0]),
        origin: origin(),
        ...config.messageFields,
      }) as unknown as MessageEventLike,
    emitUsage: config.usage,
    connection,
    onRestore: () => disarm(),
  })

  const find = (type: string, key: unknown, capture: boolean) =>
    entries.find((e) => e.type === type && e.key === key && e.capture === capture)

  function track(
    type: string,
    key: unknown,
    invoke: Handler,
    { capture = false, once = false, native = true, nativeOptions = undefined as unknown, signal = undefined as AbortSignal | undefined } = {},
  ) {
    let tapped: ReturnType<typeof tap.wrap> | undefined
    const call: Handler = (event) => {
      // Done here, not natively, so a muted message doesn't use up the listener.
      if (once) {
        if (!entries.includes(entry)) return
        entry.drop()
      }
      invoke(event)
    }
    const entry: Entry = {
      type,
      key,
      capture,
      call,
      wrapper: (event) => (active && tapped ? tapped.listener(event) : call(event)),
      drop: () => {
        const at = entries.indexOf(entry)
        if (at < 0) return
        entries.splice(at, 1)
        tapped?.unsubscribe()
        signal?.removeEventListener('abort', entry.drop)
        if (native) remove.call(target, type, entry.wrapper, capture)
      },
    }
    if (config.message(type)) tapped = tap.wrap(type, call)
    entries.push(entry)
    signal?.addEventListener('abort', entry.drop, { once: true })
    if (native) add.call(target, type, entry.wrapper, nativeOptions)
    return entry
  }

  methods.addEventListener = function (type: string, listener: Listener, opts?: unknown) {
    const object = typeof listener === 'object' && listener !== null
    if (typeof listener !== 'function' && !object)
      return add.call(target, type, listener as unknown as Handler, opts)
    const settings = (typeof opts === 'object' && opts) as
      | { once?: boolean; signal?: AbortSignal }
      | false
    const signal = (settings && settings.signal) || undefined
    const capture = captureOf(opts)
    if (signal?.aborted || find(type, listener, capture)) return
    track(
      type,
      listener,
      (event) =>
        typeof listener === 'function'
          ? listener.call(target, event)
          : listener.handleEvent?.call(listener, event),
      {
        capture,
        signal,
        once: Boolean(settings && settings.once),
        nativeOptions: settings ? { ...settings, once: false } : opts,
      },
    )
  }
  methods.removeEventListener = function (type: string, listener: Listener, opts?: unknown) {
    const entry = find(type, listener, captureOf(opts))
    if (entry) entry.drop()
    else remove.call(target, type, listener as Handler, opts)
  }

  // react-native-sse's own remove-all would otherwise leave entries that block a re-add.
  const removeAll = methods.removeAllEventListeners as ((type?: string) => void) | undefined
  if (typeof removeAll === 'function')
    methods.removeAllEventListeners = function (type?: string) {
      for (const entry of [...entries]) if (!type || entry.type === type) entry.drop()
      return removeAll.call(target, type)
    }

  for (const [prop, type] of Object.entries(config.props)) {
    if (!(prop in target)) continue
    // A native accessor dispatches on its own; a plain field is read and called by the library.
    const native = Boolean(findDescriptor(target, prop)?.set)
    let handler: Handler | null = null
    let entry: Entry | undefined
    const set = (value: unknown) => {
      handler = typeof value === 'function' ? (value as Handler) : null
      if (!handler) {
        entry?.drop()
        entry = undefined
      } else
        entry ??= track(type, prop, (event) => handler?.call(target, event), { native })
    }
    const initial = methods[prop]
    if (native) methods[prop] = null
    Object.defineProperty(target, prop, {
      configurable: true,
      enumerable: true,
      get: () => (native || !entry ? handler : entry.wrapper),
      set: (value: unknown) => {
        if (!entry || value !== entry.wrapper) set(value)
      },
    })
    set(initial)
  }

  const send = function (data: unknown) {
    tap.sent('message', { data: readable(data) })
    return realSend!.call(target, data)
  }

  function arm() {
    active = true
    if (typeof realSend === 'function') methods.send = send
  }

  function disarm() {
    active = false
    if (methods.send !== send) return
    if (sendOwn) Object.defineProperty(target, 'send', sendOwn)
    else delete methods.send
  }

  arm()

  const tools: Tools = {}
  for (const [name, tool] of Object.entries(tap.tools)) {
    const definition = tool as Extract<typeof tool, { run: unknown }>
    tools[name] = name.endsWith('.restore')
      ? definition
      : {
          ...definition,
          run: (...args: unknown[]) => {
            arm()
            return definition.run(...args)
          },
        }
  }
  return { tools }
}
