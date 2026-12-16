import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { navTools } from './core'
import { browserCanGoBack, webRoute } from './web-route'

export type { CurrentRoute } from './core'

export type HistoryRouterOptions = {
  /** Another window to drive, e.g. a same-origin frame's. Default: this page's. */
  window?: Window
}

/**
 * `nav.*` on the History API, for a single-page app whatever routes it: any
 * router that listens for `popstate` follows.
 */
export function historyRouterTools(options: HistoryRouterOptions = {}): Tools {
  const win = () => options.window ?? window

  // pushState announces nothing, so tell the app the way a back button would.
  const move = (to: string, replace?: boolean) => {
    const w = win()
    const url = new URL(to, w.location.href)
    if (url.origin !== w.location.origin) throw new Error(`${to} is on another origin; nav.navigate stays in this app`)
    w.history[replace ? 'replaceState' : 'pushState'](null, '', url.href)
    const PopState = (w as Window & typeof globalThis).PopStateEvent
    w.dispatchEvent(new PopState('popstate', { state: null }))
  }

  return requires(
    'history-router',
    () => typeof win().history.pushState === 'function',
    'the History API (window.history)',
  )(
    navTools({
      current: () => webRoute(win().location, browserCanGoBack(win())),
      navigate: (to, opts) => move(to, opts?.replace),
      back: () => win().history.back(),
      subscribe: (listener) => {
        const w = win()
        w.addEventListener('popstate', listener)
        return () => w.removeEventListener('popstate', listener)
      },
    }),
  )
}
