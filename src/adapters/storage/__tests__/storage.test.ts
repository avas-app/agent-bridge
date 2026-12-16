import { describe, expect, test } from 'bun:test'

import { pendingByArea, restoreTools } from '../../../core/tools/restore'
import type { ToolFn, Tools } from '../../../core/types'
import { secureStoreTools } from '../secure-store'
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

describe('createStorageTools names and failures', () => {
  const make = (name: string, data: Map<string, string>, target?: unknown) =>
    createStorageTools({
      name,
      target,
      keys: () => [...data.keys()],
      read: (key) => data.get(key),
      write: (key, value) => void data.set(key, value),
      remove: (key) => void data.delete(key),
    })

  test('refuses one name for two targets', () => {
    const first = new Map<string, string>()
    make('shared', first, first)
    make('shared', first, first)
    const second = new Map<string, string>()
    expect(() => make('shared', second, second)).toThrow(
      'storage name "shared" is already used by another storage; give each one its own name',
    )
  })

  test('a failed first write leaves nothing pending', async () => {
    const data = new Map([['k', 'old']])
    let full = true
    const tools = createStorageTools({
      name: 'quota',
      keys: () => [...data.keys()],
      read: (key) => data.get(key),
      write: (key, value) => {
        if (full) throw Object.assign(new Error('exceeded the quota'), { name: 'QuotaExceededError' })
        data.set(key, value)
      },
      remove: (key) => void data.delete(key),
    })
    await expect(run(tools, 'quota.set', 'k', 'new')).rejects.toThrow('quota is full; nothing was changed')
    expect(pendingByArea(tools)).toEqual({})
    // A later write snapshots what is there then.
    data.set('k', 'app')
    full = false
    await run(tools, 'quota.set', 'k', 'new')
    expect(await run(tools, 'quota.restore')).toBe(1)
    expect(data.get('k')).toBe('app')
  })

  test('a failed write to a protected secure-store key is not blamed on the read', async () => {
    const tools = secureStoreTools(
      {
        getItemAsync: async () => 'old',
        setItemAsync: async () => {
          throw new Error('keychain is locked')
        },
        deleteItemAsync: async () => {},
      },
      ['pin'],
      { requireAuthentication: true },
    )
    await expect(run(tools, 'secureStore.set', 'pin', '1')).rejects.toThrow(/^keychain is locked$/)
  })
})
