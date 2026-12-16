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
  test('refuses one name for two targets', () => {
    const make = (target: object) => createStoreTools({ name: 'twice', target, get: () => ({}), set: () => {} })
    const first = {}
    make(first)
    make(first)
    expect(() => make({})).toThrow(
      'store name "twice" is already used by another store; give each one its own name',
    )
  })

  test('restores through the store a key was first written through', async () => {
    const a = { state: { n: 1 } as unknown }
    const b = { state: { n: 100 } as unknown }
    const make = (box: typeof a) =>
      createStoreTools({ name: 'first', get: () => box.state, set: (next) => void (box.state = next) })
    await run(make(a), 'first.set', { n: 2 })
    expect(await run(make(b), 'first.restore')).toEqual(['n'])
    expect(a.state).toEqual({ n: 1 })
    expect(b.state).toEqual({ n: 100 })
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
