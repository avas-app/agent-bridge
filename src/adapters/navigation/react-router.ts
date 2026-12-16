import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { type NavRoute, createNavTools } from './core'
import { webRoute } from './web-route'

export type { NavRoute } from './core'

type RouterState = {
  location: { pathname: string; search: string; hash: string; key: string }
  matches: { params: Record<string, string | undefined> }[]
  navigation: { state: string }
}

/** A data router from `createBrowserRouter` and the like. Passed in, so this adds no dependency. */
export type ReactRouterLike = {
  state: RouterState
  // `never`: navigate is overloaded per app's types.
  navigate(to: never, options?: never): Promise<unknown> | unknown
  // oxlint-disable-next-line no-explicit-any -- the library passes its state and more
  subscribe(listener: (...args: any[]) => void): () => void
}

// Loaders run before the location changes.
const SETTLE_MS = 10_000

// The browser and hash routers number their history entries; elsewhere only the first location is keyed "default".
function canGoBack(router: ReactRouterLike): boolean {
  const { key } = router.state.location
  const entry = (globalThis as { history?: { state?: { key?: unknown; idx?: unknown } | null } }).history?.state
  if (entry?.key === key && typeof entry.idx === 'number') return entry.idx > 0
  return key !== 'default'
}

/** `nav.*` for React Router 6.4+ with a data router, e.g. `createBrowserRouter`. */
export function reactRouterTools(router: ReactRouterLike): Tools {
  const navigate = router?.navigate as (to: unknown, options?: unknown) => unknown
  const current = (): NavRoute =>
    webRoute(router.state.location, canGoBack(router), router.state.matches.at(-1)?.params)

  return requires(
    'react-router',
    () => typeof router.navigate === 'function' && typeof router.subscribe === 'function' && !!router.state,
    'a React Router data router (createBrowserRouter, React Router 6.4+)',
  )(
    createNavTools(
      {
        current,
        navigate: (to, opts) => navigate.call(router, to, opts),
        // 6.x resolves navigate(-1) before the popstate, so only an idle router ends the wait.
        back: () => void navigate.call(router, -1),
        entry: () => router.state.location.key,
        subscribe: (listener) =>
          router.subscribe(() => {
            if (router.state.navigation.state === 'idle') listener()
          }),
      },
      { settleMs: SETTLE_MS },
    ),
  )
}
