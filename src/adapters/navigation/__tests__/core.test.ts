import { describe, expect, test } from 'bun:test'

import type { ToolFn, Tools } from '../../../core/types'
import { createNavTools } from '../core'
import { waitForChange } from '../wait'

const run = async (tools: Tools, name: string, ...args: unknown[]): Promise<any> => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

function screenRouter() {
  let path = '/a'
  const listeners = new Set<() => void>()
  const move = (to: string) =>
    void setTimeout(() => {
      path = to
      for (const listener of listeners) listener()
    }, 5)
  const current = () => ({ pathname: path, href: path, params: {}, canGoBack: path !== '/' })
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return { current, navigate: move, back: () => move('/'), reset: (to = '/') => move(to), subscribe, listeners }
}

describe('createNavTools', () => {
  test('waits for the router to announce the change, then unsubscribes', async () => {
    const router = screenRouter()
    expect((await run(createNavTools(router), 'nav.navigate', '/b')).pathname).toBe('/b')
    expect(router.listeners.size).toBe(0)
  })

  test('nav.reset is there only when the router has reset', async () => {
    const { reset: _, ...plain } = screenRouter()
    expect(createNavTools(plain)['nav.reset']).toBeUndefined()
    expect((await run(createNavTools(screenRouter()), 'nav.reset')).pathname).toBe('/')
  })

  test('gives up after settleMs and warns', async () => {
    const router = { ...screenRouter(), navigate: () => {} }
    const route = await run(createNavTools(router, { settleMs: 20 }), 'nav.navigate', '/b')
    expect(route.warning).toContain('asked for /b')
  })
})

describe('waitForChange', () => {
  const waited = async (awaitResult?: boolean) => {
    const t0 = performance.now()
    await waitForChange(() => Promise.resolve(), () => {}, 100, awaitResult)
    return performance.now() - t0
  }

  test('a returned promise ends the wait only when asked to', async () => {
    expect(await waited()).toBeGreaterThanOrEqual(90)
    expect(await waited(true)).toBeLessThan(90)
  })
})

describe('nav.back on the same URL', () => {
  const sameUrl = (entry?: () => unknown, move = () => {}) => {
    const listeners = new Set<() => void>()
    return createNavTools({
      current: () => ({ pathname: '/a', href: '/a', params: {}, canGoBack: true }),
      navigate: () => {},
      back: () =>
        void setTimeout(() => {
          move()
          for (const listener of listeners) listener()
        }, 5),
      entry,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
  }

  test('no warning when the history entry changed', async () => {
    let key = 2
    const tools = sameUrl(() => key, () => key--)
    expect((await run(tools, 'nav.back')).warning).toBeUndefined()
  })

  test('warns when neither the URL nor the entry changed', async () => {
    expect((await run(sameUrl(() => 2), 'nav.back')).warning).toContain('still on /a')
    expect((await run(sameUrl(), 'nav.back')).warning).toContain('still on /a')
  })
})
