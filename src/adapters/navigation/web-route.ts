// What the web router adapters share: the route shape from URL parts.
import type { CurrentRoute } from './core'

export function webRoute(
  url: { pathname: string; search: string; hash: string },
  canGoBack: boolean,
  pathParams: Record<string, string | string[] | undefined> = {},
): CurrentRoute {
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

// The Navigation API knows; `history.length` also counts entries ahead and other sites'.
export function browserCanGoBack(win: Window): boolean {
  const navigation = (win as { navigation?: { canGoBack?: boolean } }).navigation
  return navigation?.canGoBack ?? win.history.length > 1
}
