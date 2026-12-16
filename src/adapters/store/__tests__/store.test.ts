import { describe, expect, test } from 'bun:test'

import { pendingByArea, restoreTools } from '../../../core/tools/restore'
import type { ToolFn, Tools } from '../../../core/types'
import { type CreateStoreToolsOptions, createStoreTools } from '../store'

const run = async (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

let count = 0
function setup<T>(initial: T, options: Partial<CreateStoreToolsOptions> = {}) {
  const box = { state: initial as unknown }
  // A fresh name each time: pending undo is kept by name.
  const name = `s${count++}`
  const tools = createStoreTools({
    name,
    get: () => box.state,
    set: (next) => {
      box.state = next
    },
    ...options,
  })
  return { box, name, tools }
}

describe('createStoreTools', () => {
  test('gets, merges and restores by key', async () => {
    const { box, name, tools } = setup<Record<string, unknown>>({ user: { name: 'a' }, n: 1 })
    expect(await run(tools, `${name}.get`, 'user.name')).toBe('a')
    expect(await run(tools, `${name}.set`, { n: 2, added: true })).toEqual({ n: 2, added: true })
    await run(tools, `${name}.set`, { n: 3 })
    expect(pendingByArea(tools, true)).toEqual({
      [name]: { n: { snapshot: 1, current: 3 }, added: { snapshot: null, current: true } },
    })
    await run(restoreTools(() => tools), 'bridge.restore')
    expect(box.state).toEqual({ user: { name: 'a' }, n: 1 })
    expect(pendingByArea(tools)).toEqual({})
  })

  test('leaves a key the app changed after the agent', async () => {
    const { box, name, tools } = setup({ a: 1, b: 1 })
    await run(tools, `${name}.set`, { a: 2, b: 2 })
    box.state = { a: 9, b: 2 }
    expect(await run(tools, `${name}.restore`)).toEqual({ restored: ['b'], skipped: ['a'] })
    expect(box.state).toEqual({ a: 9, b: 1 })
  })

  test('replaces a state that is not an object, and commit keeps it', async () => {
    const { box, name, tools } = setup(1)
    await run(tools, `${name}.set`, 2)
    expect(await run(tools, `${name}.restore`)).toEqual(['(value)'])
    expect(box.state).toBe(1)
    await run(tools, `${name}.set`, 3)
    expect(await run(tools, `${name}.commit`)).toEqual({ committed: true })
    expect(await run(tools, `${name}.restore`)).toEqual([])
    expect(box.state).toBe(3)
  })

  test('redacts what it prints and subscribes while snapshotting', async () => {
    const events: string[] = []
    const { name, tools } = setup(
      { token: 'secret', n: 1 },
      { redact: ['token'], subscribe: () => (events.push('on'), () => events.push('off')) },
    )
    expect(await run(tools, `${name}.get`)).toEqual({ token: '[redacted]', n: 1 })
    expect(await run(tools, `${name}.set`, { token: 'other' })).toEqual({ token: '[redacted]' })
    expect(pendingByArea(tools, true)).toEqual({
      [name]: { token: { snapshot: '[redacted]', current: '[redacted]' } },
    })
    expect(events).toEqual(['on', 'off'])
  })
})

describe('createStoreTools names, races and missing keys', () => {
  // A component: each render reads the state into a constant and rebuilds the tools around it.
  function component(name: string, defer: (render: () => void) => void) {
    const app = { state: { n: 1, other: 'a' } as Record<string, unknown>, tools: {} as Tools }
    const render = () => {
      const snapshot = app.state
      app.tools = createStoreTools({
        name,
        get: () => snapshot,
        set: (next) => {
          app.state = next as Record<string, unknown>
          defer(render)
        },
      })
    }
    render()
    return { app, render }
  }

  for (const [when, defer] of [
    ['at once', (render: () => void) => render()],
    ['later', (render: () => void) => void setTimeout(render, 0)],
  ] as const)
    test(`restores a React-state store that re-renders ${when}`, async () => {
      const name = `react ${when}`
      const { app, render } = component(name, defer)
      await run(app.tools, `${name}.set`, { n: 2, added: true })
      app.state = { ...app.state, other: 'b' }
      render()
      expect(await run(app.tools, `${name}.restore`)).toEqual(['added', 'n'])
      expect(app.state).toEqual({ n: 1, other: 'b' })
    })

  const boxed = (name: string, state: Record<string, unknown>, target?: unknown) => {
    const box = { state }
    const tools = createStoreTools({
      name,
      target,
      get: () => box.state,
      set: (next) => void (box.state = next as Record<string, unknown>),
    })
    return { box, tools }
  }

  test('adopts a new target while nothing is pending', async () => {
    boxed('refresh', { n: 1 }, {})
    const second = boxed('refresh', { n: 10 }, {})
    await run(second.tools, 'refresh.set', { n: 11 })
    expect(await run(second.tools, 'refresh.restore')).toEqual(['n'])
    expect(second.box.state).toEqual({ n: 10 })
  })

  for (const [what, target] of [['a new target', {}], ['no target', undefined]] as const)
    test(`refuses ${what} while changes are pending, and drops them on restore`, async () => {
      const name = `swap ${what}`
      const first = boxed(name, { n: 1 }, {})
      await run(first.tools, `${name}.set`, { n: 2 })
      const second = boxed(name, { n: 100 }, target)
      const message = `${name} now points at another store while 1 change(s) are pending; run ${name}.restore or bridge.restore first, or reload`
      for (const { tools } of [first, second]) {
        await expect(run(tools, `${name}.get`)).rejects.toThrow(message)
        await expect(run(tools, `${name}.set`, { n: 3 })).rejects.toThrow(message)
        await expect(run(tools, `${name}.commit`)).rejects.toThrow(message)
      }
      expect(pendingByArea(second.tools, true)).toEqual({ [name]: true })
      expect(await run(second.tools, `${name}.restore`)).toEqual({
        restored: [],
        skipped: ['n'],
        reason: message,
        dropped: true,
      })
      expect([first.box.state, second.box.state]).toEqual([{ n: 2 }, { n: 100 }])
      expect(await run(second.tools, `${name}.get`)).toEqual({ n: 100 })
    })

  test('restore keeps a key whose set is still in flight', async () => {
    let state: unknown = { n: 1 }
    let finish = () => {}
    let slow = true
    const tools = createStoreTools({
      name: 'inflight',
      get: () => state,
      set: async (next) => {
        if (slow) await new Promise<void>((resolve) => (finish = resolve))
        state = next
      },
    })
    const set = run(tools, 'inflight.set', { n: 2 })
    await Bun.sleep(0)
    slow = false
    await expect(run(tools, 'inflight.restore')).rejects.toThrow('n (being written)')
    finish()
    await set
    expect(await run(tools, 'inflight.restore')).toEqual(['n'])
    expect(state).toEqual({ n: 1 })
  })

  test('two sets at once keep the original from before both', async () => {
    let state: unknown = { n: 1 }
    const finish: (() => void)[] = []
    let slow = true
    const tools = createStoreTools({
      name: 'race',
      get: () => state,
      set: async (next) => {
        state = next
        if (slow) await new Promise<void>((resolve) => finish.push(resolve))
      },
    })
    const one = run(tools, 'race.set', { n: 2 })
    await Bun.sleep(0)
    const two = run(tools, 'race.set', { n: 3 })
    await Bun.sleep(0)
    finish[1]!()
    await two
    finish[0]!()
    await one
    slow = false
    expect(await run(tools, 'race.restore')).toEqual(['n'])
    expect(state).toEqual({ n: 1 })
  })

  test('a failed first set leaves nothing pending', async () => {
    const tools = createStoreTools({
      name: 'failing',
      get: () => ({ n: 1 }),
      set: () => {
        throw new Error('read only')
      },
    })
    await expect(run(tools, 'failing.set', { n: 2 })).rejects.toThrow('read only')
    expect(pendingByArea(tools)).toEqual({})
  })

  test('puts back a key that was there as undefined', async () => {
    const { box, name, tools } = setup<Record<string, unknown>>({ a: undefined })
    await run(tools, `${name}.set`, { a: 'x', b: 'y' })
    expect(await run(tools, `${name}.restore`)).toEqual(['b', 'a'])
    expect(Object.keys(box.state as object)).toEqual(['a'])
    expect((box.state as { a?: unknown }).a).toBeUndefined()
  })
})
