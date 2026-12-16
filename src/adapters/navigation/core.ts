import type { Tools } from '../../core/types'
import { navigated, type Subscribe } from './wait'

/** Where the app is, for a router that works on URLs. */
export type NavRoute = {
  pathname: string
  /** `pathname` with the query and hash. */
  href: string
  /** Path params where the router has them, and the query's. A repeated key is an array. */
  params: Record<string, string | string[]>
  canGoBack: boolean
}

/** What `createNavTools` needs from a router. */
export type NavRouter<R extends NavRoute = NavRoute> = {
  current(): R
  navigate(to: string, options?: { replace?: boolean }): unknown
  back(): unknown
  /** Drops the history and starts over at `to`. Adds `nav.reset`. */
  reset?(to?: string): unknown
  /** Tells the current history entry from others, e.g. its key, so going back to the same URL is not a failure. */
  entry?(): unknown
  /** Calls `listener` once the route has changed; returns an unsubscribe. */
  subscribe: Subscribe
}

export type CreateNavToolsOptions = {
  /** The longest a tool waits for `subscribe` to announce the change. Default 1000. */
  settleMs?: number
}

const decode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const trimmed = (path: string) => decode(path).replace(/(.)\/+$/, '$1')

// Only an absolute path says where the app should end up.
function missed(to: string, route: NavRoute): boolean {
  if (!to.startsWith('/')) return false
  const url = new URL(to, 'http://x')
  if (trimmed(url.pathname) !== trimmed(route.pathname)) return true
  return [...url.searchParams].some(([key, value]) => ![route.params[key]].flat().includes(value))
}

/** `nav.*` for any router: give it `current`, `navigate`, `back` and `subscribe`. */
export function createNavTools<R extends NavRoute>(router: NavRouter<R>, options: CreateNavToolsOptions = {}): Tools {
  const ms = options.settleMs ?? 1000
  const subscribe: Subscribe = (done) => router.subscribe(done)

  // Resolves once the new screen has rendered, with the route the app ended on.
  const go = async (fn: () => unknown): Promise<R> => {
    await navigated(fn, subscribe, ms, true)
    return router.current()
  }

  const tools: Tools = {
    'nav.navigate': {
      description:
        'Go to a path or URL, e.g. ["/settings?tab=2"]; {replace:true} as a second argument replaces the current entry. Returns the route it ended on (pathname, href, params, canGoBack), with a `warning` if that is not the path or query asked for.',
      maxArgs: 2,
      run: async (to: string, opts?: { replace?: boolean }) => {
        if (typeof to !== 'string' || !to) throw new Error('give a path, e.g. nav.navigate /settings')
        const route = await go(() => router.navigate(to, opts))
        return missed(to, route)
          ? { ...route, warning: `asked for ${to} but the app is on ${route.href}; it may have redirected, or the navigation did not run` }
          : route
      },
    },
    'nav.back': {
      description:
        'Go back once if it can. Returns the route it ended on, or false if it could not. Ignores modals and sheets the app renders itself: close those with the app\'s own tool.',
      maxArgs: 0,
      run: async () => {
        const before = router.current()
        if (!before.canGoBack) return false
        const entry = router.entry?.()
        const route = await go(() => router.back())
        return route.href === before.href && router.entry?.() === entry
          ? { ...route, warning: `asked to go back but the app is still on ${route.href}` }
          : route
      },
    },
    'nav.current': {
      description: 'The current route: pathname, href, params, canGoBack.',
      maxArgs: 0,
      run: (): R => router.current(),
    },
  }
  if (router.reset)
    tools['nav.reset'] = {
      description: 'Drop the history and start over, at a path if one is given. Returns the route it ended on.',
      maxArgs: 1,
      run: (to?: string) => go(() => router.reset!(to)),
    }
  return tools
}
