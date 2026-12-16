// What the web router adapters share: the route shape from URL parts.
import type { NavRoute } from './core'

export function webRoute(
  url: { pathname: string; search: string; hash: string },
  canGoBack: boolean,
  pathParams: Record<string, string | string[] | undefined> = {},
): NavRoute {
  const params: Record<string, string | string[]> = {}
  const query = new URLSearchParams(url.search)
  for (const key of new Set(query.keys())) {
    const values = query.getAll(key)
    params[key] = values.length > 1 ? values : values[0]!
  }
  for (const [key, value] of Object.entries(pathParams)) if (value !== undefined) params[key] = value
  const search = url.search && !url.search.startsWith('?') ? `?${url.search}` : url.search
  return { pathname: url.pathname, href: `${url.pathname}${search}${url.hash}`, params, canGoBack }
}

// Our own position in the history, stamped on the entries the History adapter pushes.
const IDX = '__abIdx'

export function historyIndex(win: Window): number | undefined {
  const index = (win.history.state as { [IDX]?: unknown } | null | undefined)?.[IDX]
  return typeof index === 'number' ? index : undefined
}

export const pushedState = (win: Window) => ({ [IDX]: (historyIndex(win) ?? 0) + 1 })

type NavigationApi = { canGoBack?: boolean; currentEntry?: { key?: string } | null }

const navigationApi = (win: Window) => (win as { navigation?: NavigationApi }).navigation

// Without the Navigation API only a stamp says so: `history.length` counts entries ahead and other sites'.
export function browserCanGoBack(win: Window): boolean {
  return navigationApi(win)?.canGoBack ?? (historyIndex(win) ?? 0) > 0
}

export const browserEntry = (win: Window): unknown => navigationApi(win)?.currentEntry?.key ?? historyIndex(win)
