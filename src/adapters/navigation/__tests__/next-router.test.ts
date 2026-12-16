import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement, startTransition, Suspense, use, useState } from 'react'
import { renderToString } from 'react-dom/server'

import { setupReactDom } from '../../../core/diag/__tests__/react-dom-harness'
import { resetRequires } from '../../../core/requires'
import type { ToolFn, Tools } from '../../../core/types'
import { useNextRouterTools } from '../next-router'

const run = async (tools: Tools, name: string, ...args: unknown[]): Promise<any> => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

let dom: Awaited<ReturnType<typeof setupReactDom>>
beforeEach(async () => {
  dom = await setupReactDom()
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('http://localhost/')
})
afterEach(async () => {
  await dom.unmountAll()
  dom.restore()
})

// A fake app router: a new URL renders a few ms later.
async function app() {
  let url = new URL('http://localhost/')
  const stack: URL[] = []
  let tools: Tools = {}
  let rerender = () => {}
  const move = (next: URL) => {
    if (next.href === url.href) return
    setTimeout(() => {
      url = next
      rerender()
    }, 5)
  }
  const router = {
    push: (href: string) => {
      stack.push(url)
      move(new URL(href, url))
    },
    replace: (href: string) => move(new URL(href, url)),
    back: () => move(stack.pop()!),
  }
  function App() {
    const id = url.pathname.match(/^\/posts\/(.+)$/)?.[1]
    tools = useNextRouterTools({ router, pathname: url.pathname, searchParams: url.searchParams, params: id ? { id } : {} })
    return null
  }
  const view = await dom.render(createElement(App))
  rerender = () => void view.rerender(createElement(App))
  return { tools: () => tools, stack }
}

describe('useNextRouterTools', () => {
  test('nav.back goes to the earlier URL', async () => {
    const { tools } = await app()
    await run(tools(), 'nav.navigate', '/posts/1')
    // happy-dom's history never grows from the fake router.
    window.history.pushState({ __abIdx: 1 }, '', '/')
    expect(await run(tools(), 'nav.back')).toMatchObject({ pathname: '/' })
  })

  test('navigate, current and back follow the rendered URL', async () => {
    const { tools } = await app()
    const first = tools()
    expect(await run(first, 'nav.current')).toMatchObject({ pathname: '/', href: '/', params: {} })
    const route = await run(first, 'nav.navigate', '/posts/7?tab=a')
    expect(route).toMatchObject({ pathname: '/posts/7', href: '/posts/7?tab=a', params: { id: '7', tab: 'a' } })
    expect(route.warning).toBeUndefined()
    expect(tools()).toBe(first)
  })

  test('navigating to the current URL returns without waiting', async () => {
    const { tools } = await app()
    const t0 = performance.now()
    await run(tools(), 'nav.navigate', '/')
    expect(performance.now() - t0).toBeLessThan(2000)
  })
})

// The app router: the URL changes inside a transition that stays pending until the page is ready.
async function transitionApp(target: (href: string) => string, delay: number) {
  let tools: Tools = {}
  let show: (next: Promise<string>) => void = () => {}
  const first = Object.assign(Promise.resolve('/'), { status: 'fulfilled', value: '/' })
  const router = {
    push: (href: string) =>
      startTransition(() =>
        show(new Promise((resolve) => setTimeout(() => resolve(target(href)), delay))),
      ),
    replace: () => {},
    back: () => {},
  }
  function App() {
    const [page, setPage] = useState<Promise<string>>(first)
    show = setPage
    const pathname = use(page)
    tools = useNextRouterTools({ router, pathname, searchParams: new URLSearchParams() })
    return null
  }
  const view = await dom.render(createElement(Suspense, null, createElement(App)))
  return { tools: () => tools, view }
}

const timed = async (promise: Promise<any>) => {
  const t0 = performance.now()
  const route = await promise
  return { route, ms: performance.now() - t0 }
}

describe('useNextRouterTools when the route does not change', () => {
  test('a redirect back to the same page does not wait for the timeout', async () => {
    const { tools } = await transitionApp(() => '/', 20)
    const { route, ms } = await timed(run(tools(), 'nav.navigate', '/private'))
    expect(route.warning).toContain('asked for /private')
    expect(ms).toBeLessThan(2000)
  })

  test('a slow page is still waited for', async () => {
    const { tools } = await transitionApp((href) => href, 900)
    const { route } = await timed(run(tools(), 'nav.navigate', '/slow'))
    expect(route.pathname).toBe('/slow')
  })

  test('unmounting ends the wait', async () => {
    const { tools, view } = await transitionApp((href) => href, 5000)
    const done = timed(run(tools(), 'nav.navigate', '/slow'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    await view.rerender(null)
    expect((await done).ms).toBeLessThan(2000)
  })
})

describe('useNextRouterTools on the server', () => {
  test('rendering warns about nothing, calling a tool does', () => {
    const scope = globalThis as { window?: unknown }
    const saved = scope.window
    delete scope.window
    const warnings: unknown[] = []
    const warn = console.warn
    console.warn = (message: unknown) => warnings.push(message)
    resetRequires()
    try {
      let tools: Tools = {}
      const router = { push: () => {}, replace: () => {}, back: () => {} }
      renderToString(
        createElement(() => {
          tools = useNextRouterTools({ router, pathname: '/', searchParams: new URLSearchParams() })
          return null
        }),
      )
      expect(warnings).toEqual([])
      expect(() => (tools['nav.current'] as { run: ToolFn }).run()).toThrow('not available here')
      expect(warnings).toHaveLength(1)
    } finally {
      console.warn = warn
      scope.window = saved
    }
  })
})
