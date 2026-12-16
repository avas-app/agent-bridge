import { requires } from '../../core/requires'
import type { ToolDefinition, ToolFn, Tools } from '../../core/types'
import { createNavTools, type NavRoute } from './core'
import { watchRender } from './watch-render'
import { browserCanGoBack, browserEntry, pushedState, webRoute } from './web-route'

export type { NavRoute } from './core'

export type HistoryRouterOptions = {
  /** Another window to drive, e.g. a same-origin frame's. Default: this page's. */
  window?: Window
}

/**
 * `nav.*` on the History API, for a single-page app with no router library or
 * one that listens for `popstate`. Next and React Router have their own adapters.
 */
export function historyRouterTools(options: HistoryRouterOptions = {}): Tools {
  const win = () => options.window ?? window

  // pushState announces nothing, so tell the app the way a back button would.
  const move = (to: string, replace?: boolean) => {
    const w = win()
    const oldURL = w.location.href
    const url = new URL(to, oldURL)
    if (url.origin !== w.location.origin) throw new Error(`${to} is on another origin; nav.navigate stays in this app`)
    if (replace) w.history.replaceState(w.history.state, '', url.href)
    else w.history.pushState(pushedState(w), '', url.href)
    const { PopStateEvent, HashChangeEvent } = w as Window & typeof globalThis
    w.dispatchEvent(new PopStateEvent('popstate', { state: w.history.state }))
    const newURL = w.location.href
    const from = new URL(oldURL)
    if (from.hash !== url.hash && from.pathname === url.pathname && from.search === url.search)
      w.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL }))
  }

  const tools = createNavTools({
    current: () => webRoute(win().location, browserCanGoBack(win())),
    navigate: (to, opts) => move(to, opts?.replace),
    back: () => win().history.back(),
    entry: () => browserEntry(win()),
    subscribe: (listener) => {
      const w = win()
      w.addEventListener('popstate', listener)
      return () => w.removeEventListener('popstate', listener)
    },
  })

  // A router that ignores `popstate` leaves the old screen under the new URL.
  const navigate = tools['nav.navigate'] as Exclude<ToolDefinition, ToolFn>
  const page = () => `${win().location.pathname}${win().location.search}`
  tools['nav.navigate'] = {
    ...navigate,
    run: async (to: string, opts?: { replace?: boolean }) => {
      const from = page()
      const watch = watchRender(win())
      try {
        const route = (await navigate.run(to, opts)) as NavRoute & { warning?: string }
        if (route.warning || page() === from || (await watch.rendered())) return route
        return {
          ...route,
          warning: `the URL changed to ${route.href} but React rendered nothing; the app's router may ignore popstate`,
        }
      } finally {
        watch.stop()
      }
    },
  }

  return requires(
    'history-router',
    () => typeof win().history.pushState === 'function',
    'the History API (window.history)',
  )(tools)
}
