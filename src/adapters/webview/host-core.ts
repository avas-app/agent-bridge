// The shared half of the webview.* tools: a registry of pages, the message log,
// redaction, allowed origins and the calls waiting for a reply. How a page is
// reached is a Channel (webview-host.ts, frame-channel.ts).
import { logToBridge } from '../../core/logs'
import { randomNonce } from '../../shared/nonce'
import { originOf } from '../../shared/origin'

/**
 * Keeps secrets out of the message log. Either dotted paths into JSON message
 * bodies (`['token', 'user.phone']`), or a hook called for the whole body
 * (`path` is `''`) and every nested value of a JSON body with its dotted path;
 * what it returns is logged instead. Redaction is by key: a secret inside a
 * string value is not found by a path list; scrub values in the hook. A body that isn't JSON (a script from
 * `injectJavaScript`, plain text) can only be redacted by the hook.
 */
export type WebViewRedact =
  | string[]
  | ((webview: string, path: string, value: unknown) => unknown)

/** What every registered page has, whichever way it is reached. */
export type PageOptions = {
  /** What agents call this page: `webview.press`'s `webview` option, `webview.snapshot <name>`. */
  name: string
  /** Origins besides the page first loaded that may be read and driven, e.g. `https://pay.example.com`. */
  allowedOrigins?: string[]
  redact?: WebViewRedact
  /** How long a call waits for the page to load and its script to check in (default 10 000 ms). */
  firstLoadTimeoutMs?: number
}

export type MessageEntry = {
  id: number
  at: number
  webview: string
  direction: 'page→app' | 'app→page'
  via: 'onMessage' | 'postMessage' | 'injectJavaScript' | 'webview.send' | 'webview.receive'
  body: string
}

type Pending = {
  op: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type CallRequest = {
  op: string
  nonce: string
  token: string
  allowed: string[]
  [arg: string]: unknown
}

/** How the app reaches one page: react-native-webview, or an iframe's postMessage. */
export type Channel = {
  /** The validated allowedOrigins, where the channel checks them itself. */
  listedOrigins?: () => string[]
  mounted: () => boolean
  /** Hooks into the instance for the message log; safe to repeat. */
  attach: () => void
  detach: () => void
  call: (request: CallRequest) => void
  /** `webview.send`: delivers to the page, and returns the body to log. */
  send: (data: unknown) => string
  reload: () => void
  /** `webview.receive`: hands the app a message as if the page had sent it. */
  receive: (data: unknown) => Promise<unknown>
  /** Why a loaded page's script never checked in. */
  noCheckIn: () => string
}

export type Entry = {
  options: PageOptions
  channel: Channel
  /** As the platform reports it (native code, a message's origin), never what a page says about itself. */
  url: string | undefined
  origin: string | undefined
  /** The origin of the first top-level page native code reported, or an iframe's src. */
  initialOrigin: string | undefined
  loaded: boolean
  /** The current document's script has checked in, from an allowed origin. */
  handshake: boolean
  /** The platform reported the current document finished loading. */
  nativeLoaded: boolean
  warnedDuplicate: boolean
  /** Secret shared with the page's script; every adapter message must carry it. */
  token: string
  /** Called when the token changes, so the hook renders the new props. */
  onRotate: (() => void) | undefined
  onHandshake: Set<() => void>
  log: MessageEntry[]
  pending: Map<string, Pending>
  /** The next snapshot's first ref: a new document must not reuse an old one's. */
  nextRef: number
  /** Loaded-state listeners for webview.reload. */
  onLoaded: Set<() => void>
}

export { originOf, randomNonce }

export const LOG_CAPACITY = 100
export const BODY_CHARS = 2048
export const CALL_TIMEOUT_MS = 10_000

const registry = new Map<string, Entry>()
let nextId = 1

export const entries = (): Entry[] => [...registry.values()]

export function entryNamed(name?: string): Entry {
  if (name === undefined) {
    if (registry.size === 1) return registry.values().next().value as Entry
    if (!registry.size) throw new Error('No WebView is registered (useWebViewTools)')
    throw new Error(
      `Several WebViews are registered; say which: ${[...registry.keys()].join(', ')}`,
    )
  }
  const entry = registry.get(name)
  if (!entry)
    throw new Error(
      `Unknown WebView "${name}". Registered: ${[...registry.keys()].join(', ') || 'none'}`,
    )
  return entry
}

// The opaque origin `null` is every data: page and every html string, so it is
// allowed only when the app lists it in allowedOrigins.
export const allowedOrigins = (entry: Entry): string[] => {
  const explicit =
    entry.channel.listedOrigins?.() ??
    (entry.options.allowedOrigins ?? []).map((o) => (o.trim().toLowerCase() === 'null' ? 'null' : originOf(o)))
  const initial = entry.initialOrigin && entry.initialOrigin !== 'null' ? [entry.initialOrigin] : []
  return [...new Set([...initial, ...explicit])]
}

const isAllowed = (entry: Entry, origin: string | undefined) =>
  origin !== undefined && allowedOrigins(entry).includes(origin)

const REDACTED = '[redacted]'

function redactValue(
  redact: WebViewRedact,
  name: string,
  value: unknown,
  path: string,
  seen: object[] = [],
): unknown {
  if (typeof value === 'function') return value
  if (typeof redact === 'function') {
    if (path) value = redact(name, path, value)
  } else if (path && redact.some((p) => path === p || path.startsWith(`${p}.`))) {
    return REDACTED
  }
  if (typeof value !== 'object' || value === null || seen.includes(value)) return value
  const next = [...seen, value]
  const items = Object.entries(value).map(
    ([k, v]) => [k, redactValue(redact, name, v, path ? `${path}.${k}` : k, next)] as const,
  )
  return Array.isArray(value) ? items.map(([, v]) => v) : Object.fromEntries(items)
}

/** A message body as it is logged: redacted, and always a string. */
export function redactBody(entry: Entry, body: string): string {
  const { redact, name } = entry.options
  if (!redact) return body
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    // Not JSON: only the hook can say what in it is secret.
    if (typeof redact !== 'function') return body
    const out = redact(name, '', body)
    return typeof out === 'string' ? out : JSON.stringify(out)
  }
  if (typeof parsed !== 'object' || parsed === null) {
    if (typeof redact !== 'function') return body
    const out = redact(name, '', parsed)
    return typeof out === 'string' ? out : JSON.stringify(out)
  }
  return JSON.stringify(redactValue(redact, name, parsed, ''))
}

export function record(
  entry: Entry,
  direction: MessageEntry['direction'],
  via: MessageEntry['via'],
  body: unknown,
): void {
  const text = typeof body === 'string' ? body : safeStringify(body)
  entry.log.push({
    id: nextId++,
    at: Date.now(),
    webview: entry.options.name,
    direction,
    via,
    body: redactBody(entry, text),
  })
  if (entry.log.length > LOG_CAPACITY) entry.log.shift()
}

export const safeStringify = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** A log entry as an agent reads it: the body cut at 2 KB, with its full size. */
export function shown(message: MessageEntry): Record<string, unknown> {
  const { body, ...rest } = message
  if (body.length <= BODY_CHARS) return { ...rest, body }
  return { ...rest, body: body.slice(0, BODY_CHARS), truncated: true, size: body.length }
}

export function messageById(id: number): MessageEntry {
  for (const entry of registry.values()) {
    const found = entry.log.find((m) => m.id === id)
    if (found) return found
  }
  throw new Error(`No message ${id} in the log (it keeps the last ${LOG_CAPACITY} per WebView)`)
}

/** Tunable for tests. */
export const timing: { handshakeMs: number | undefined } = { handshakeMs: undefined }
export const DEFAULT_LOAD_WAIT_MS = 10_000

const PAGE_LOG_CHARS = 500

/** A new top-level document: what was waiting on the old one is settled. */
export function navigated(entry: Entry, url: string | undefined): void {
  entry.handshake = false
  entry.nativeLoaded = false
  entry.loaded = false
  if (url !== undefined) {
    entry.url = url
    entry.origin = originOf(url)
    entry.initialOrigin ??= entry.origin
  }
  for (const [nonce, pending] of [...entry.pending]) {
    entry.pending.delete(nonce)
    clearTimeout(pending.timer)
    // A press or fill that navigates has done its job; a wait can't continue
    // on a page it never saw, so the agent asks again.
    if (pending.op === 'press' || pending.op === 'fill')
      pending.resolve({ navigated: true, url: entry.url ?? null })
    else
      pending.reject(
        new Error(
          `The page navigated to ${entry.url ?? 'another page'} during webview.${pending.op}; call it again on the new page`,
        ),
      )
  }
}

export function dropPending(entry: Entry, why: string) {
  for (const [nonce, pending] of entry.pending) {
    clearTimeout(pending.timer)
    pending.reject(new Error(why))
    entry.pending.delete(nonce)
  }
}

export const notAllowed = (entry: Entry) =>
  new Error(
    `WebView "${entry.options.name}" is on ${entry.origin ?? 'an unknown origin'}, which is not allowed (allowed: ${allowedOrigins(entry).join(', ') || 'none'}). Add it to allowedOrigins to read or drive it`,
  )

const handshakeError = (entry: Entry) =>
  new Error(
    entry.nativeLoaded
      ? `WebView "${entry.options.name}" loaded but its page script did not check in. ${entry.channel.noCheckIn()}`
      : `WebView "${entry.options.name}" is still loading`,
  )

/** Why nothing may be sent to or read from the page right now, if so. */
function refusal(entry: Entry): Error | null {
  if (entry.origin === undefined)
    return new Error(`WebView "${entry.options.name}" has not loaded a page yet`)
  if (!isAllowed(entry, entry.origin)) return notAllowed(entry)
  return null
}

export function requireVerified(entry: Entry): void {
  const why = refusal(entry) ?? (entry.handshake ? null : handshakeError(entry))
  if (why) throw why
}

export const isCurrentAllowed = (entry: Entry): boolean | undefined =>
  entry.origin === undefined ? undefined : isAllowed(entry, entry.origin)

// Waits for the current document's script to check in.
function awaitHandshake(entry: Entry): Promise<void> {
  return new Promise((resolve, reject) => {
    const settleNow = () => {
      // Before the first native load event there is nothing to refuse yet.
      const why = entry.origin === undefined ? null : refusal(entry)
      if (why) return done(why)
      if (entry.handshake) return done()
    }
    const timer = setTimeout(() => done(refusal(entry) ?? handshakeError(entry)), timing.handshakeMs ?? entry.options.firstLoadTimeoutMs ?? DEFAULT_LOAD_WAIT_MS)
    const done = (error?: Error) => {
      clearTimeout(timer)
      entry.onHandshake.delete(settleNow)
      if (error) reject(error)
      else resolve()
    }
    entry.onHandshake.add(settleNow)
    settleNow()
  })
}

/** Runs one page operation and waits for its reply. */
export async function callPage(
  entry: Entry,
  op: 'snapshot' | 'press' | 'fill' | 'scroll' | 'waitFor',
  args: Record<string, unknown>,
  timeoutMs = CALL_TIMEOUT_MS,
): Promise<unknown> {
  const { name } = entry.options
  if (!entry.channel.mounted()) throw new Error(`WebView "${name}" is not mounted`)
  entry.channel.attach()
  // The platform has to have said where the page is, and the page script has to
  // have checked in from there, before anything is sent to it.
  await awaitHandshake(entry)
  if (!entry.channel.mounted()) throw new Error(`WebView "${name}" is not mounted`)
  requireVerified(entry)
  const allowed = allowedOrigins(entry)
  const nonce = randomNonce()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.pending.delete(nonce)
      reject(
        new Error(
          `No reply from WebView "${name}" in ${Math.round(timeoutMs / 1000)} s. Is a page loaded${entry.loaded ? '' : ' (it is still loading)'}?`,
        ),
      )
    }, timeoutMs)
    entry.pending.set(nonce, { op, resolve, reject, timer })
    try {
      const extra =
        op === 'snapshot' ? { options: { ...(args.options as object | undefined), firstRef: entry.nextRef } } : {}
      entry.channel.call({ ...args, ...extra, op, nonce, allowed, token: entry.token })
    } catch (error) {
      entry.pending.delete(nonce)
      clearTimeout(timer)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

/** Sends a message the agent wrote, the way the app would. */
export function sendToPage(entry: Entry, data: unknown): void {
  if (!entry.channel.mounted()) throw new Error(`WebView "${entry.options.name}" is not mounted`)
  entry.channel.attach()
  requireVerified(entry)
  record(entry, 'app→page', 'webview.send', entry.channel.send(data))
}

/** What the page's script reported, once its token and origin are checked. */
export function pageReported(entry: Entry, message: Record<string, unknown>): void {
  if (message.kind === 'log') {
    // Only errors reach the bridge; console.warn is left out on purpose. It is
    // page output: cut, on one line, and labelled so it can't pass for the app's.
    const text = String(message.message).replace(/\s*[\r\n]+\s*/g, ' ⏎ ').slice(0, PAGE_LOG_CHARS)
    logToBridge('error', `[webview ${entry.options.name}, page output] ${text}`)
  } else if (message.kind === 'reply' && typeof message.nonce === 'string') {
    const pending = entry.pending.get(message.nonce)
    if (!pending) return
    entry.pending.delete(message.nonce)
    clearTimeout(pending.timer)
    if (message.ok === true && pending.op === 'snapshot') {
      const elements = (message.result as { elements?: unknown[] } | undefined)?.elements
      entry.nextRef += elements?.length ?? 0
    }
    if (message.ok === true) pending.resolve(message.result)
    else pending.reject(new Error(String(message.error)))
  }
}

export function loaded(entry: Entry): void {
  entry.loaded = true
  for (const listener of [...entry.onLoaded]) listener()
}

export function checkedIn(entry: Entry): void {
  entry.handshake = true
  for (const listener of [...entry.onHandshake]) listener()
}

/**
 * A page the app has set up. `mount` makes it reachable and `dispose` takes it
 * away again; both are safe to repeat, so a Strict Mode remount registers it once.
 */
export function registerPage(options: PageOptions, channel: (entry: Entry) => Channel) {
  const entry = {
    options,
    url: undefined,
    origin: undefined,
    initialOrigin: undefined,
    loaded: false,
    handshake: false,
    nativeLoaded: false,
    warnedDuplicate: false,
    token: randomNonce(),
    onRotate: undefined,
    onHandshake: new Set(),
    log: [],
    pending: new Map(),
    nextRef: 1,
    onLoaded: new Set(),
  } as Partial<Entry> as Entry
  entry.channel = channel(entry)

  return {
    entry,
    mount: () => {
      const name = entry.options.name
      const existing = registry.get(name)
      if (existing && existing !== entry) {
        // Two live WebViews under one name would steal each other's calls.
        if (!entry.warnedDuplicate) {
          entry.warnedDuplicate = true
          console.error(
            `agent-bridge: a WebView named "${name}" is already registered; this one is not reachable. Give each WebView its own name.`,
          )
        }
        return
      }
      entry.warnedDuplicate = false
      registry.set(name, entry)
      entry.channel.attach()
    },
    dispose: () => {
      entry.channel.detach()
      dropPending(entry, 'The WebView was unmounted')
      if (registry.get(entry.options.name) === entry) registry.delete(entry.options.name)
    },
  }
}

/** Forgets the message logs and any call still waiting for a reply. */
export function restoreAll(): { cleared: number } {
  let cleared = 0
  for (const entry of registry.values()) {
    cleared += entry.log.length
    entry.log = []
    dropPending(entry, 'Cleared by webview.restore')
  }
  return { cleared }
}

/** Unregisters everything. For tests. */
export function resetWebViews(): void {
  for (const entry of registry.values()) {
    entry.channel.detach()
    dropPending(entry, 'reset')
  }
  registry.clear()
  nextId = 1
  timing.handshakeMs = undefined
}
