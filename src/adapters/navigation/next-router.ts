import { useEffect, useRef, useState } from 'react'

import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { type CurrentRoute, navTools } from './core'
import { browserCanGoBack, webRoute } from './web-route'

export type { CurrentRoute } from './core'

/** `useRouter()` from next/navigation. Passed in, so this adds no dependency. */
export type NextRouterLike = {
  push(href: never): void
  replace(href: never): void
  back(): void
}

export type NextRouterState = {
  router: NextRouterLike
  /** `usePathname()` */
  pathname: string
  /** `useSearchParams()` */
  searchParams: { toString(): string }
  /** `useParams()`, to have path params in `nav.current`. */
  params?: Record<string, string | string[] | undefined> | null
}

// `next dev` can take seconds to compile the page being opened.
const SETTLE_MS = 10_000

/**
 * `nav.*` for Next's app router. Call it in a client component that stays
 * mounted across navigations, such as one in the root layout, and give the
 * result to the bridge's tools.
 */
export function useNextRouterTools(state: NextRouterState): Tools {
  const latest = useRef(state)
  const [listeners] = useState(() => new Set<() => void>())
  const search = state.searchParams.toString()

  useEffect(() => {
    latest.current = state
  })
  // After the effect above, so a listener reads the new route.
  useEffect(() => {
    for (const listener of [...listeners]) listener()
  }, [listeners, state.pathname, search])

  const [tools] = useState(() => {
    const current = (): CurrentRoute => {
      const { pathname, searchParams, params } = latest.current
      return webRoute(
        { pathname, search: searchParams.toString(), hash: window.location.hash },
        browserCanGoBack(window),
        params ?? {},
      )
    }
    return requires(
      'next-router',
      () => typeof latest.current.router?.push === 'function' && typeof window !== 'undefined',
      'useRouter() from next/navigation, in a browser',
    )(
      navTools(
        {
          current,
          navigate: (to, opts) => {
            const next = new URL(to, window.location.href)
            const { pathname, searchParams } = latest.current
            // Next renders nothing new for the URL it is on, so there is no change to wait for.
            const here = next.pathname === pathname && next.searchParams.toString() === new URLSearchParams(searchParams.toString()).toString()
            latest.current.router[opts?.replace ? 'replace' : 'push'](to as never)
            return here ? Promise.resolve() : undefined
          },
          back: () => latest.current.router.back(),
          subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
        },
        { settleMs: SETTLE_MS },
      ),
    )
  })
  return tools
}
