import type { Tools } from '../../core/types'
import {
  type Cell,
  type Entry,
  describeCells,
  isObject,
  preview,
  readState,
  redactNamed,
  restoreCells,
  same,
} from './store-common'

export type CreateStoreToolsOptions = {
  /** The tool prefix: `name.get`, `name.set`, ... Pending undo is kept by this name. Default `store`. */
  name?: string
  /** The whole state. */
  get: () => unknown
  /** Replaces the whole state, so restore can remove a key the agent added. */
  set: (state: unknown) => unknown
  /** Held while the state is snapshotted, for a store that loads on its first subscriber. */
  subscribe?: (listener: () => void) => (() => void) | void
  /** Paths to hide (`['token', 'user.phone']`), `true` for everything, or a hook `(path, value)`. */
  redact?: true | string[] | ((path: string, value: unknown) => unknown)
}

// A state that is not an object is one value, under this name.
const WHOLE = '(value)'
// A key the state did not have.
const MISSING = undefined

const isRecord = (v: unknown): v is Record<string, unknown> => isObject(v) && !Array.isArray(v)

// Pending changes by tool prefix, so tools rebuilt on every render still find them.
const byName = new Map<string, Map<string, Entry>>()

/** `get`, `set`, `commit` and `restore` for any store. */
export function createStoreTools(options: CreateStoreToolsOptions): Tools {
  const { name = 'store', redact } = options
  let saved = byName.get(name)
  if (!saved) byName.set(name, (saved = new Map()))
  const entries = saved

  const rule =
    typeof redact === 'function'
      ? (_: string, path: string, value: unknown) => redact(path, value)
      : redact && { [name]: redact }
  const show = (value: unknown) => redactNamed(rule, name, value)
  const showKey = (key: string, value: unknown) => {
    if (key === WHOLE) return preview(show(value))
    const shown = show({ [key]: value })
    return preview(isRecord(shown) ? shown[key] : shown)
  }
  const pick = (state: unknown, key: string) =>
    key === WHOLE ? state : isRecord(state) && key in state ? state[key] : MISSING
  const cell = (key: string): Cell => ({
    get: async () => pick(await options.get(), key),
    set: async (value) => {
      if (key === WHOLE) return options.set(value)
      const next = { ...((await options.get()) as Record<string, unknown>) }
      if (value === MISSING) delete next[key]
      else next[key] = value
      return options.set(next)
    },
  })

  return {
    [`${name}.get`]: {
      description:
        'The state, or a path inside it: (), ("user.name"), ("user", "name") or (["user", "name"]). A last { pick: ["a.b", "c"] } returns just those fields; { keys: true } lists keys and their types without values. Redacted paths print as "[redacted]".',
      run: async (...path: unknown[]) => readState(show(await options.get()), path, `${name}.get`),
    },
    [`${name}.set`]: {
      maxArgs: 1,
      description: `Shallow-merge an object into the state (any other value replaces it). Returns what you set, as it is now. Each key is snapshotted on its first ${name}.set since the last restore (or ${name}.commit); bridge.restore puts it back, and leaves alone a key the app changed after you.`,
      run: async (value: unknown) => {
        if (value === undefined) throw new Error(`${name}.set needs a value`)
        const unsubscribe = options.subscribe?.(() => {})
        try {
          const before = await options.get()
          const merge = isRecord(before) && isRecord(value)
          const keys = merge ? Object.keys(value) : [WHOLE]
          const originals = keys.map((key) => [key, pick(before, key)] as const)
          await options.set(merge ? { ...before, ...value } : value)
          const state = await options.get()
          for (const [key, original] of originals)
            entries.set(key, {
              original: entries.has(key) ? entries.get(key)!.original : original,
              after: pick(state, key),
            })
          const shown = show(state)
          return merge && isRecord(shown) ? Object.fromEntries(keys.map((k) => [k, shown[k]])) : shown
        } finally {
          unsubscribe?.()
        }
      },
    },
    [`${name}.commit`]: {
      maxArgs: 0,
      description:
        'Keep the state as it is now: drops the pending snapshot, so bridge.restore leaves it alone. Returns { committed } (false when nothing was pending).',
      run: () => {
        const committed = entries.size > 0
        entries.clear()
        return { committed }
      },
    },
    [`${name}.restore`]: {
      maxArgs: 0,
      pending: ({ detail }: { detail?: boolean } = {}) => {
        if (!entries.size) return false
        if (!detail) return true
        const state = options.get()
        const late = state instanceof Promise
        return Object.fromEntries(
          [...entries]
            .filter(([key, e]) => late || !same(e.original, pick(state, key)))
            .map(([key, e]) => [
              key,
              {
                snapshot: showKey(key, e.original),
                current: late ? '(async)' : showKey(key, pick(state, key)),
              },
            ]),
        )
      },
      description: `Undo the agent: put back each key changed with ${name}.set. Returns their names; one the app changed after the agent is left alone and returned as { restored, skipped }. Lost when the JS reloads: restore before app.reload.`,
      run: async () => {
        const unsubscribe = options.subscribe?.(() => {})
        try {
          return describeCells(await restoreCells(entries, cell), 'keys')
        } finally {
          unsubscribe?.()
        }
      },
    },
  }
}
