import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { resetRequires } from '../../../core/requires'
import { pendingByArea, restoreTools } from '../../../core/tools/restore'
import type { ToolFn, Tools } from '../../../core/types'
import { createStorageTools } from '../storage'
import { localStorageTools, sessionStorageTools } from '../web-storage'

const run = async (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

function fakeStorage(entries: [string, string][]) {
  const data = new Map(entries)
  return {
    data,
    get length() {
      return data.size
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
}

const globals = globalThis as { window?: unknown }
const realWindow = globals.window
const realWarn = console.warn
const warnings: string[] = []

beforeEach(() => {
  resetRequires()
  warnings.length = 0
  console.warn = (message?: unknown) => void warnings.push(String(message))
})
afterEach(() => {
  globals.window = realWindow
  console.warn = realWarn
})

for (const [name, make] of [
  ['localStorage', localStorageTools],
  ['sessionStorage', sessionStorageTools],
] as const)
  describe(`${name}Tools`, () => {
    // One per area, as in a browser: a name belongs to one storage object.
    const storage = fakeStorage([['theme', 'dark'], ['old', '1']])
    test('get, set, delete, list, and undo through bridge.restore', async () => {
      globals.window = { [name]: storage }
      const tools = make()
      expect(await run(tools, `${name}.list`)).toEqual({ total: 2, keys: { theme: 'dark', old: '1' } })
      await run(tools, `${name}.set`, 'theme', 'light')
      await run(tools, `${name}.set`, 'user', { id: 1 })
      await run(tools, `${name}.delete`, 'old')
      expect(await run(tools, `${name}.get`, 'theme')).toBe('light')
      expect(await run(tools, `${name}.get`, 'user', { json: true })).toEqual({ id: 1 })
      expect(await run(tools, `${name}.list`, { prefix: 'us' })).toEqual({ total: 1, keys: { user: '{"id":1}' } })
      await run(restoreTools(() => tools), 'bridge.restore')
      expect([...storage.data].sort()).toEqual([['old', '1'], ['theme', 'dark']])
    })

    test('is off, with one warning, where reading it throws', async () => {
      globals.window = Object.defineProperty({}, name, {
        get: () => {
          throw new Error('The operation is insecure.')
        },
      })
      const tools = make()
      await expect(run(tools, `${name}.get`, 'k')).rejects.toThrow(
        `${name}.get is not available here: needs window.${name}`,
      )
      expect(warnings).toEqual([
        `agent-bridge: ${name} needs window.${name}; its tools are off here (The operation is insecure.)`,
      ])
      await run(restoreTools(() => tools), 'bridge.restore')
    })

    test('is off where there is a window without it, as in React Native', async () => {
      globals.window = {}
      const tools = make()
      await expect(run(tools, `${name}.list`)).rejects.toThrow(`${name}.list is not available here: needs window.${name}`)
      expect(warnings).toEqual([`agent-bridge: ${name} needs window.${name}; its tools are off here`])
      await run(restoreTools(() => tools), 'bridge.restore')
    })

    test('refuses another storage under its name while changes are pending', async () => {
      globals.window = { [name]: storage }
      const tools = make()
      await run(tools, `${name}.set`, 'theme', 'light')
      const other = fakeStorage([])
      createStorageTools({
        name,
        target: other,
        keys: () => [],
        read: other.getItem,
        write: other.setItem,
        remove: other.removeItem,
      })
      await expect(run(tools, `${name}.set`, 'theme', 'x')).rejects.toThrow(`${name} now points at another storage`)
      expect(await run(make(), `${name}.restore`)).toBe(1)
      expect([other.data.size, storage.data.get('theme')]).toEqual([0, 'dark'])
    })

    test('restore reports, not throws, when the storage is gone', async () => {
      globals.window = { [name]: storage }
      const tools = make()
      await run(tools, `${name}.set`, 'theme', 'light')
      globals.window = Object.defineProperty({}, name, {
        get: () => {
          throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' })
        },
      })
      const gone = { restored: 0, skipped: ['theme'], reason: 'The operation is insecure.', dropped: true }
      expect(await run(make(), `${name}.restore`)).toEqual(gone)
      expect(pendingByArea(tools)).toEqual({})
      expect(await run(tools, `${name}.restore`)).toBe(0)
      storage.data.set('theme', 'dark')
    })
  })

test('a second copy of the module, as in another entry, sees the same pending changes', async () => {
  const local = fakeStorage([['theme', 'light']])
  globals.window = { localStorage: local }
  // The query makes Bun load the files again.
  const path = '../storage-core.ts?second-copy'
  const second = (await import(path)) as typeof import('../storage-core')
  const tools = second.namedStorageCore({
    name: 'localStorage',
    target: local,
    keys: () => [...local.data.keys()],
    read: local.getItem,
    write: local.setItem,
    remove: local.removeItem,
  })
  await run(localStorageTools(), 'localStorage.set', 'theme', 'dark')
  expect(await run(tools, 'localStorage.restore')).toBe(1)
  expect(local.data.get('theme')).toBe('light')
})
