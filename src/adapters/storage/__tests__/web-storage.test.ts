import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { resetRequires } from '../../../core/requires'
import { restoreTools } from '../../../core/tools/restore'
import type { ToolFn, Tools } from '../../../core/types'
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
    test('get, set, delete, list, and undo through bridge.restore', async () => {
      const storage = fakeStorage([['theme', 'dark'], ['old', '1']])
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
  })
