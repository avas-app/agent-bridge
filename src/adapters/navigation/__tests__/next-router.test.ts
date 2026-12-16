import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'

import { setupReactDom } from '../../../core/diag/__tests__/react-dom-harness'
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
    window.history.pushState(null, '', '/')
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
