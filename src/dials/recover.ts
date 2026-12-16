// Fast Refresh keeps a component's state when its hook calls look unchanged. `dial.*` runs hooks
// without a `use` name, so React Refresh can't see them: deleting or adding a call (what a commit
// does) leaves React with a different hook count and the screen dies. Reloading is the clean state.
const HOOK_COUNT = /Rendered (fewer|more) hooks than/
// A hook-count error this soon after start is the app's own bug (or comes back after every
// reload); leave it on screen rather than reload in a loop.
const SETTLE_MS = 5_000

type Handler = (error: unknown, isFatal?: boolean) => void
type Env = {
  console?: { error: (...args: unknown[]) => void }
  ErrorUtils?: { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void }
  expo?: { reloadAppAsync?: (reason?: string) => unknown }
  // A web page; React Native has no `document`.
  document?: unknown
  location?: { reload(): void }
  addEventListener?: (type: 'error', listener: (event: { error?: unknown; message?: unknown; preventDefault?(): void }) => void) => void
}

let installed = false

export const isHookCountError = (error: unknown) =>
  HOOK_COUNT.test(String((error as { message?: unknown } | null)?.message ?? error))

/** Chains onto the global error handler once; a hook-count error reloads the app instead of leaving it white. */
export function installRefreshRecovery(
  env: Env = globalThis as Env,
  reload: () => void = defaultReload(env),
  now: () => number = Date.now,
): boolean {
  const utils = env.ErrorUtils
  const page = !!env.document && !!env.addEventListener
  if (installed || (!utils && !page)) return false
  installed = true
  const started = now()
  let scheduled = false
  const recover = () => {
    if (now() - started < SETTLE_MS) return false
    if (!scheduled) setTimeout(reload, 50)
    scheduled = true
    return true
  }
  if (utils) {
    const previous = utils.getGlobalHandler()
    utils.setGlobalHandler((error, isFatal) => {
      if (isHookCountError(error) && recover()) return
      previous?.(error, isFatal)
    })
  } else {
    // react-dom reports an uncaught render error with reportError, which fires `error` on window.
    env.addEventListener!('error', (event) => {
      if (isHookCountError(event.error ?? event.message) && recover()) event.preventDefault?.()
    })
  }
  // React 19 reports an uncaught render error through console.error, not the global handler.
  const log = env.console
  if (log) {
    const original = log.error
    log.error = (...args: unknown[]) => {
      if (args.some(isHookCountError)) recover()
      return original.apply(log, args)
    }
  }
  return true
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
