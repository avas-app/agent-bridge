import { describe, expect, test } from 'bun:test'

import { restoreTools } from '../../../core/tools/restore'
import type { ToolFn, Tools } from '../../../core/types'
import { createStorageTools } from '../storage'

const run = async (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

// An app's own storage: everything it takes to plug one in.
function cacheStorage(data: Map<string, string>, redact?: string[]) {
  return createStorageTools({
    name: 'cache',
    redact,
    keys: () => [...data.keys()],
    read: (key) => data.get(key),
    write: (key, value) => void data.set(key, value),
    remove: (key) => void data.delete(key),
  })
}

describe('createStorageTools', () => {
  test('lists, reads, writes, deletes and restores', async () => {
    const data = new Map([['a', '1'], ['gone', 'x']])
    const tools = cacheStorage(data)
    expect(Object.keys(tools)).toEqual(['cache.list', 'cache.get', 'cache.set', 'cache.delete', 'cache.restore'])
    expect(await run(tools, 'cache.list')).toEqual({ total: 2, keys: { a: '1', gone: 'x' } })
    await run(tools, 'cache.set', 'a', { n: 2 })
    await run(tools, 'cache.set', 'b', 'new')
    await run(tools, 'cache.delete', 'gone')
    expect(await run(tools, 'cache.get', 'a', { json: true })).toEqual({ n: 2 })
    expect(await run(tools, 'cache.get', 'gone')).toBeNull()
    // Rebuilt tools (a re-render) still find what is pending.
    expect(await run(cacheStorage(data), 'cache.restore')).toBe(3)
    expect([...data]).toEqual([['a', '1'], ['gone', 'x']])
    await expect(run(tools, 'cache.set', 'a', null)).rejects.toThrow('cache.set needs a value')
  })

  test('redacts secret keys unless asked for in full', async () => {
    const tools = cacheStorage(new Map([['token', 'secret']]), ['token'])
    expect(await run(tools, 'cache.list')).toEqual({ total: 1, keys: { token: '[redacted, 6 chars]' } })
    expect(await run(tools, 'cache.get', 'token')).toBe('[redacted, 6 chars]')
    expect(await run(tools, 'cache.get', 'token', { full: true })).toBe('secret')
  })

  test('bridge.restore undoes it', async () => {
    const data = new Map<string, string>()
    const tools = cacheStorage(data)
    await run(tools, 'cache.set', 'k', 'v')
    await run(restoreTools(() => tools), 'bridge.restore')
    expect(data.size).toBe(0)
  })
})
