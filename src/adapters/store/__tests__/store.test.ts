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
