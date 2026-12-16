// Fast Refresh keeps a component's state when its hook calls look unchanged. `dial.*` runs hooks
// without a `use` name, so React Refresh can't see them: deleting or adding a call (what a commit
// does) leaves React with a different hook count and the screen dies. Reloading is the clean state.
const HOOK_COUNT = /Rendered (fewer|more) hooks than/
// A hook-count error this soon after start is the app's own bug (or comes back after every
// reload); leave it on screen rather than reload in a loop.
const SETTLE_MS = 5_000
// On a page only a hot update makes one of ours; any other is the app's own and stays on screen.
const HOT_MS = 3_000

type Handler = (error: unknown, isFatal?: boolean) => void
type Listener = (event: { error?: unknown; message?: unknown; preventDefault?(): void }) => void
type Renderer = { scheduleRefresh?: (...args: unknown[]) => unknown }
type Env = {
  console?: { error: (...args: unknown[]) => void }
  ErrorUtils?: { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void }
  expo?: { reloadAppAsync?: (reason?: string) => unknown }
  // A web page; React Native has no `document`.
  document?: unknown
  location?: { reload(): void }
  addEventListener?: (type: 'error', listener: Listener) => void
  removeEventListener?: (type: 'error', listener: Listener) => void
  __REACT_DEVTOOLS_GLOBAL_HOOK__?: { renderers?: Map<unknown, unknown> }
}
/** Calls back when a dial value changes, until the returned function is called. */
type Changes = (cb: () => void) => () => void

let installed = false

export const isHookCountError = (error: unknown) =>
  HOOK_COUNT.test(String((error as { message?: unknown } | null)?.message ?? error))

/**
 * Calls `hot` on each React Fast Refresh, whichever bundler drives it (Vite, webpack, Turbopack):
 * all of them end in the renderer's `scheduleRefresh`. Undefined when no renderer has one.
 */
function watchFastRefresh(env: Env, hot: () => void): (() => void) | undefined {
  const undo: (() => void)[] = []
  for (const renderer of (env.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values() ?? []) as Iterable<Renderer>) {
    const original = renderer.scheduleRefresh
    if (typeof original !== 'function') continue
    const wrapped = (...args: unknown[]) => {
      hot()
      return original.apply(renderer, args)
    }
    renderer.scheduleRefresh = wrapped
    undo.push(() => {
      if (renderer.scheduleRefresh === wrapped) renderer.scheduleRefresh = original
    })
  }
  return undo.length ? () => undo.forEach((u) => u()) : undefined
}

/**
 * Chains onto the global error handler once; a hook-count error reloads the app instead of leaving it white.
 * React Native: any time after start. A page: only just after a Fast Refresh, or after a dial change where
 * the page has none. Returns what removes it, or undefined when nothing was installed.
 */
export function installRefreshRecovery(
  env: Env = globalThis as Env,
  reload: () => void = defaultReload(env),
  now: () => number = Date.now,
  changes?: Changes,
): (() => void) | undefined {
  const utils = env.ErrorUtils
  const page = !!env.document && !!env.addEventListener
  if (installed || (!utils && !page)) return undefined
  installed = true
  const undo: (() => void)[] = []
  const started = now()
  let hotAt = -Infinity
  if (page) {
    const hot = () => void (hotAt = now())
    const off = watchFastRefresh(env, hot) ?? changes?.(hot)
    if (off) undo.push(off)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = true
  const recover = () => {
    if (!active || (page ? now() - hotAt > HOT_MS : now() - started < SETTLE_MS)) return false
    timer ??= setTimeout(reload, 50)
    return true
  }
  if (utils) {
    const previous = utils.getGlobalHandler()
    const handler: Handler = (error, isFatal) => {
      if (isHookCountError(error) && recover()) return
      previous?.(error, isFatal)
    }
    utils.setGlobalHandler(handler)
    undo.push(() => {
      if (utils.getGlobalHandler() === handler) utils.setGlobalHandler(previous)
    })
  }
  if (page) {
    // react-dom reports an uncaught render error with reportError, which fires `error` on window.
    const listener: Listener = (event) => {
      if (isHookCountError(event.error ?? event.message) && recover()) event.preventDefault?.()
    }
    env.addEventListener!('error', listener)
    undo.push(() => env.removeEventListener?.('error', listener))
  }
  // React 19 reports an uncaught render error through console.error, not the global handler.
  const log = env.console
  if (log) {
    const original = log.error
    const wrapped = (...args: unknown[]) => {
      if (args.some(isHookCountError)) recover()
      return original.apply(log, args)
    }
    log.error = wrapped
    undo.push(() => {
      // Someone else's wrapper on top keeps calling ours, which now only passes through.
      if (log.error === wrapped) log.error = original
    })
  }
  return () => {
    if (!active) return
    active = false
    installed = false
    if (timer) clearTimeout(timer)
    for (const u of undo.reverse()) u()
  }
}

export function defaultReload(env: Env) {
  return () => {
    // Expo's reload keeps native modules; DevSettings.reload in Expo Go loses them.
    const viaExpo = env.expo?.reloadAppAsync
    try {
      if (typeof viaExpo === 'function') return void viaExpo('agent-bridge dials: hook count changed')
      if (env.document && env.location) return env.location.reload()
      ;(require('react-native') as { DevSettings: { reload(): void } }).DevSettings.reload()
    } catch {
      // nothing else to try
    }
  }
}

export const resetRecoveryForTests = () => {
  installed = false
}
