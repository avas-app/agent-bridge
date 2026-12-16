import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

import { resetRequires } from '../../../core/requires'
import type { ToolFn, Tools } from '../../../core/types'
import { historyRouterTools } from '../history-router'

const run = async (tools: Tools, name: string, ...args: unknown[]): Promise<any> => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

const page = (url = 'http://localhost/') => {
  const win = new Window({ url })
  return { win, tools: historyRouterTools({ window: win as never }) }
}

describe('historyRouterTools', () => {
  afterEach(resetRequires)

  test('nav.current reads the URL', async () => {
    const { tools } = page('http://localhost/inbox?tag=a&tag=b&q=x%20y#top')
    expect(await run(tools, 'nav.current')).toEqual({
      pathname: '/inbox',
      href: '/inbox?tag=a&tag=b&q=x%20y#top',
      params: { tag: ['a', 'b'], q: 'x y' },
      canGoBack: false,
    })
  })

  test('nav.navigate pushes, tells the app and returns the route', async () => {
    const { win, tools } = page()
    let pops = 0
    win.addEventListener('popstate', () => pops++)
    const route = await run(tools, 'nav.navigate', '/settings?tab=2')
    expect(route).toEqual({ pathname: '/settings', href: '/settings?tab=2', params: { tab: '2' }, canGoBack: true })
    expect(pops).toBe(1)
  })

  test('{replace:true} adds no entry', async () => {
    const { win, tools } = page()
    await run(tools, 'nav.navigate', '/login', { replace: true })
    expect(win.history.length).toBe(1)
    expect(win.location.pathname).toBe('/login')
  })

  test('nav.navigate warns when the app redirects', async () => {
    const { win, tools } = page()
    win.addEventListener('popstate', () => {
      if (win.location.pathname === '/private') win.history.replaceState(null, '', '/login')
    })
    const route = await run(tools, 'nav.navigate', '/private')
    expect(route.pathname).toBe('/login')
    expect(route.warning).toContain('asked for /private')
  })

  test('another origin is refused', async () => {
    const { tools } = page()
    await expect(run(tools, 'nav.navigate', 'https://example.com/x')).rejects.toThrow('another origin')
  })

  test('nav.back returns the earlier route, or false', async () => {
    const { tools } = page()
    expect(await run(tools, 'nav.back')).toBe(false)
    await run(tools, 'nav.navigate', '/a')
    expect((await run(tools, 'nav.back')).pathname).toBe('/')
  })

  test('warns once and refuses without the History API', async () => {
    const warnings: unknown[] = []
    const warn = console.warn
    console.warn = (message: unknown) => warnings.push(message)
    try {
      const tools = historyRouterTools({ window: {} as never })
      await expect(run(tools, 'nav.current')).rejects.toThrow('needs the History API')
      expect(warnings).toHaveLength(1)
    } finally {
      console.warn = warn
    }
  })
})
