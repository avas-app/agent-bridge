import { afterEach, describe, expect, test } from 'bun:test'

import { type Host, setHost } from '../../../core/host'
import { watchRender } from '../watch-render'

// A plain web build: the host lists the roots, and no DevTools hook counts commits.
describe('watchRender without a DevTools hook', () => {
  const scope = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }
  const hook = scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
  afterEach(() => {
    setHost(undefined)
    scope.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook
  })

  test('sees a commit by the swapped tree', async () => {
    delete scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
    const root = { current: {} }
    setHost({ roots: () => [root] } as unknown as Host)
    const idle = watchRender({} as Window)
    expect(await idle.rendered()).toBe(false)
    idle.stop()
    const watch = watchRender({} as Window)
    root.current = {}
    expect(await watch.rendered()).toBe(true)
    watch.stop()
  })
})
