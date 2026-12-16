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

describe('canGoBack without the Navigation API', () => {
  test('false when opened from another site', async () => {
    const { win, tools } = page()
    win.history.pushState(null, '', '/x')
    win.history.pushState(null, '', '/y')
    expect(win.history.length).toBe(3)
    expect((await run(tools, 'nav.current')).canGoBack).toBe(false)
  })

  test('false again after navigating and going back', async () => {
    const { tools } = page()
    expect((await run(tools, 'nav.navigate', '/a')).canGoBack).toBe(true)
    expect((await run(tools, 'nav.back')).canGoBack).toBe(false)
  })

  test("push counts up and replace keeps the app's state", async () => {
    const { win, tools } = page()
    await run(tools, 'nav.navigate', '/a')
    await run(tools, 'nav.navigate', '/b')
    expect(win.history.state).toEqual({ __abIdx: 2 })
    win.history.replaceState({ ...(win.history.state as object), mine: 1 }, '')
    await run(tools, 'nav.navigate', '/c', { replace: true })
    expect(win.history.state).toEqual({ __abIdx: 2, mine: 1 })
  })

  test('back to an entry with the same URL does not warn', async () => {
    const { tools } = page()
    await run(tools, 'nav.navigate', '/')
    expect((await run(tools, 'nav.back')).warning).toBeUndefined()
  })
})

// happy-dom fires hashchange from pushState itself, which browsers do not.
function bareWindow(href: string) {
  const events: Event[] = []
  const win = {
    location: new URL(href),
    history: {
      state: null as unknown,
      pushState(state: unknown, _: string, url: string) {
        this.state = state
        win.location = new URL(url)
      },
    },
    PopStateEvent: Event,
    HashChangeEvent: class extends Event {
      oldURL: string
      newURL: string
      constructor(type: string, init: { oldURL: string; newURL: string }) {
        super(type)
        this.oldURL = init.oldURL
        this.newURL = init.newURL
      }
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: (event: Event) => events.push(event),
  }
  return { win, events }
}

describe('hash-only navigate', () => {
  test('fires hashchange with the old and new URL', async () => {
    const { win, events } = bareWindow('http://localhost/docs')
    const tools = historyRouterTools({ window: win as never })
    await run(tools, 'nav.navigate', '#part')
    await run(tools, 'nav.navigate', '/other#part')
    const hashes = events.filter((event) => event.type === 'hashchange') as HashChangeEvent[]
    expect(hashes.map(({ oldURL, newURL }) => ({ oldURL, newURL }))).toEqual([
      { oldURL: 'http://localhost/docs', newURL: 'http://localhost/docs#part' },
    ])
  }, 15_000)
})
