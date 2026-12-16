import { describe, expect, test } from 'bun:test'

import type { ToolFn, Tools } from '../../../core/types'
import { navTools } from '../core'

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

describe('navTools', () => {
  test('waits for the router to announce the change, then unsubscribes', async () => {
    const router = screenRouter()
    expect((await run(navTools(router), 'nav.navigate', '/b')).pathname).toBe('/b')
    expect(router.listeners.size).toBe(0)
  })

  test('nav.reset is there only when the router has reset', async () => {
    const { reset: _, ...plain } = screenRouter()
    expect(navTools(plain)['nav.reset']).toBeUndefined()
    expect((await run(navTools(screenRouter()), 'nav.reset')).pathname).toBe('/')
  })

  test('gives up after settleMs and warns', async () => {
    const router = { ...screenRouter(), navigate: () => {} }
    const route = await run(navTools(router, { settleMs: 20 }), 'nav.navigate', '/b')
    expect(route.warning).toContain('asked for /b')
  })
})
