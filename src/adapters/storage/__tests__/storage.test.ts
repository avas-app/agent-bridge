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

  test('adopts a new target while nothing is pending', async () => {
    const first = new Map([['k', 'first']])
    const old = make('refresh', first, first)
    const second = new Map([['k', 'second']])
    make('refresh', second, second)
    await run(old, 'refresh.set', 'k', 'new')
    expect([first.get('k'), second.get('k')]).toEqual(['first', 'new'])
    expect(await run(old, 'refresh.restore')).toBe(1)
    expect(second.get('k')).toBe('second')
  })

  for (const targeted of [true, false])
    test(`refuses ${targeted ? 'a new target' : 'a call without a target'} while changes are pending`, async () => {
      const name = `swap ${targeted}`
      const first = new Map([['k', 'first']])
      const old = make(name, first, first)
      await run(old, `${name}.set`, 'k', 'new')
      const second = new Map([['k', 'second']])
      const tools = make(name, second, targeted ? second : undefined)
      const message = `${name} now points at another storage while 1 change(s) are pending; run ${name}.restore or bridge.restore first, or reload`
      for (const t of [old, tools]) {
        await expect(run(t, `${name}.list`)).rejects.toThrow(message)
        await expect(run(t, `${name}.get`, 'k')).rejects.toThrow(message)
        await expect(run(t, `${name}.set`, 'k', 'x')).rejects.toThrow(message)
        await expect(run(t, `${name}.delete`, 'k')).rejects.toThrow(message)
      }
      expect(await run(tools, `${name}.restore`)).toEqual({ restored: 0, skipped: ['k'], reason: message, dropped: true })
      expect([first.get('k'), second.get('k')]).toEqual(['new', 'second'])
      expect(await run(tools, `${name}.get`, 'k')).toBe('second')
    })

  test('a write whose storage changed while the old value was read goes nowhere', async () => {
    let finish = (_: string) => {}
    const written: string[] = []
    const build = (target: object, read: () => string | Promise<string>) =>
      createStorageTools({
        name: 'midway',
        target,
        keys: () => [],
        read,
        write: (_, value) => void written.push(value),
        remove: () => {},
      })
    const set = run(build({}, () => new Promise<string>((resolve) => (finish = resolve))), 'midway.set', 'k', 'new')
    const next = build({}, () => 'other')
    finish('old')
    await expect(set).rejects.toThrow('midway now points at another storage')
    expect(written).toEqual([])
    expect(pendingByArea(next)).toEqual({})
  })

  test('restore keeps a key whose write is still in flight', async () => {
    const data = new Map([['k', 'old']])
    let finish = () => {}
    let slow = true
    const tools = createStorageTools({
      name: 'inflight',
      keys: () => [...data.keys()],
      read: (key) => data.get(key),
      write: async (key, value) => {
        if (slow) await new Promise<void>((resolve) => (finish = resolve))
        data.set(key, value)
      },
      remove: (key) => void data.delete(key),
    })
    const set = run(tools, 'inflight.set', 'k', 'new')
    await Bun.sleep(0)
    slow = false
    await expect(run(tools, 'inflight.restore')).rejects.toThrow('k (being written)')
    finish()
    await set
    expect(await run(tools, 'inflight.restore')).toBe(1)
    expect(data.get('k')).toBe('old')
  })

  test('secure-store restores the item it changed after a rebuild picks other options', async () => {
    const items = new Map([['a/pin', 'old']])
    const id = (key: string, o?: { keychainService?: string }) => `${o?.keychainService}/${key}`
    const store = {
      getItemAsync: async (k: string, o?: { keychainService?: string }) => items.get(id(k, o)) ?? null,
      setItemAsync: async (k: string, v: string, o?: { keychainService?: string }) => void items.set(id(k, o), v),
      deleteItemAsync: async (k: string, o?: { keychainService?: string }) => void items.delete(id(k, o)),
    }
    await run(secureStoreTools(store, ['pin'], { keychainService: 'a' }), 'secureStore.set', 'pin', 'new')
    expect(await run(secureStoreTools(store, ['pin'], { keychainService: 'b' }), 'secureStore.restore')).toBe(1)
    expect([...items]).toEqual([['a/pin', 'old']])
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
