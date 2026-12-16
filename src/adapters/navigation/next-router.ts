import { useEffect, useRef, useState, useTransition } from 'react'

import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { type NavRoute, createNavTools } from './core'
import { browserCanGoBack, browserEntry, webRoute } from './web-route'

export type { NavRoute } from './core'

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
// How long a navigation that is not pending gets to show a new route.
const GRACE_MS = 300

/**
 * `nav.*` for Next's app router. Call it in a client component that stays
 * mounted across navigations, such as one in the root layout, and give the
 * result to the bridge's tools.
 */
export function useNextRouterTools(state: NextRouterState): Tools {
  const latest = useRef(state)
  const [listeners] = useState(() => new Set<() => void>())
  const search = state.searchParams.toString()
  const [isPending, startTransition] = useTransition()
  const pending = useRef(isPending)
  const mounted = useRef(true)

  useEffect(() => {
    latest.current = state
    pending.current = isPending
  })
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const listener of [...listeners]) listener()
    }
  }, [listeners])
  // After the effect above, so a listener reads the new route.
  useEffect(() => {
    for (const listener of [...listeners]) listener()
  }, [listeners, state.pathname, search])

  const [tools] = useState(() => {
    const current = (): NavRoute => {
      const { pathname, searchParams, params } = latest.current
      return webRoute(
        { pathname, search: searchParams.toString(), hash: window.location.hash },
        browserCanGoBack(window),
        params ?? {},
      )
    }
    const url = () => `${latest.current.pathname}?${latest.current.searchParams.toString()}`
    // Next renders nothing new for a redirect back to this page. Never resolves if the route changes.
    const unchanged = (from: string) =>
      new Promise<void>((resolve) => {
        const until = performance.now() + SETTLE_MS
        const check = () => {
          if (!mounted.current || url() !== from || performance.now() > until) return
          if (pending.current) setTimeout(check, GRACE_MS)
          else resolve()
        }
        setTimeout(check, GRACE_MS)
      })
    return requires(
      'next-router',
      () => typeof latest.current.router?.push === 'function' && typeof window !== 'undefined',
      'useRouter() from next/navigation, in a browser',
      // A server render builds the tools too, with nothing to warn about.
      typeof window !== 'undefined',
    )(
      createNavTools(
        {
          current,
          navigate: (to, opts) => {
            const next = new URL(to, window.location.href)
            const { pathname, searchParams } = latest.current
            // Next renders nothing new for the URL it is on, so there is no change to wait for.
            const here = next.pathname === pathname && next.searchParams.toString() === new URLSearchParams(searchParams.toString()).toString()
            const from = url()
            // Our transition, so isPending covers Next's own until the new page renders.
            startTransition(() => latest.current.router[opts?.replace ? 'replace' : 'push'](to as never))
            return here ? Promise.resolve() : unchanged(from)
          },
          back: () => latest.current.router.back(),
          entry: () => browserEntry(window),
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
