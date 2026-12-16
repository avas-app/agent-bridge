import { describe, expect, test } from 'bun:test'
import { createMemoryRouter, redirect } from 'react-router'

import type { ToolFn, Tools } from '../../../core/types'
import { reactRouterTools } from '../react-router'

const run = async (tools: Tools, name: string, ...args: unknown[]): Promise<any> => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

const app = () =>
  createMemoryRouter(
    [
      { path: '/' },
      { path: '/posts/:id', loader: () => new Promise((resolve) => setTimeout(() => resolve(null), 50)) },
      { path: '/private', loader: () => redirect('/') },
    ],
    { initialEntries: ['/'] },
  )

describe('reactRouterTools', () => {
  test('nav.current reads the router state', async () => {
    expect(await run(reactRouterTools(app()), 'nav.current')).toEqual({
      pathname: '/',
      href: '/',
      params: {},
      canGoBack: false,
    })
  })

  test('nav.navigate waits for the loader and returns path and query params', async () => {
    const route = await run(reactRouterTools(app()), 'nav.navigate', '/posts/7?tab=a')
    expect(route).toEqual({ pathname: '/posts/7', href: '/posts/7?tab=a', params: { id: '7', tab: 'a' }, canGoBack: true })
  })

  test('nav.navigate warns on a redirect', async () => {
    const router = app()
    const tools = reactRouterTools(router)
    await run(tools, 'nav.navigate', '/posts/1')
    const route = await run(tools, 'nav.navigate', '/private')
    expect(route.pathname).toBe('/')
    expect(route.warning).toContain('asked for /private')
  })

  test('{replace:true} adds no entry', async () => {
    const router = app()
    const tools = reactRouterTools(router)
    await run(tools, 'nav.navigate', '/posts/1')
    await run(tools, 'nav.navigate', '/posts/2', { replace: true })
    expect((await run(tools, 'nav.back')).pathname).toBe('/')
  })

  test('nav.back returns the earlier route, or false', async () => {
    const tools = reactRouterTools(app())
    expect(await run(tools, 'nav.back')).toBe(false)
    await run(tools, 'nav.navigate', '/posts/1')
    expect(await run(tools, 'nav.back')).toEqual({ pathname: '/', href: '/', params: {}, canGoBack: false })
  })
})
