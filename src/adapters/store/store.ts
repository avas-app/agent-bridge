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
  /**
   * The store behind `get` and `set`. A name already used with another target is
   * refused. Without it, one name must mean one store.
   */
  target?: unknown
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
const MISSING = Symbol('missing')

const isRecord = (v: unknown): v is Record<string, unknown> => isObject(v) && !Array.isArray(v)

// Each key is restored through the store it was first written through.
type StoreEntry = Entry &
  Pick<CreateStoreToolsOptions, 'get' | 'set'> & {
    // Sets in flight, and whether any has landed: a key no set reached is not pending.
    writing: number
    written: boolean
  }

// Pending changes by tool prefix, so tools rebuilt on every render still find them.
const byName = new Map<string, { target?: unknown; entries: Map<string, StoreEntry> }>()

/** `get`, `set`, `commit` and `restore` for any store. */
export function createStoreTools(options: CreateStoreToolsOptions): Tools {
  const { name = 'store', target, redact } = options
  let saved = byName.get(name)
  if (!saved) byName.set(name, (saved = { entries: new Map() }))
  if (target !== undefined) {
    if (saved.target !== undefined && saved.target !== target)
      throw new Error(`store name "${name}" is already used by another store; give each one its own name`)
    saved.target = target
  }
  const entries = saved.entries

  const rule =
    typeof redact === 'function'
      ? (_: string, path: string, value: unknown) => redact(path, value)
      : redact && { [name]: redact }
  const show = (value: unknown) => redactNamed(rule, name, value)
  const showKey = (key: string, value: unknown) => {
    if (key === WHOLE) return preview(show(value))
    if (value === MISSING) return null
    const shown = show({ [key]: value })
    return preview(isRecord(shown) ? shown[key] : shown)
  }
  const pick = (state: unknown, key: string) =>
    key === WHOLE ? state : isRecord(state) && key in state ? state[key] : MISSING
  const cell = (key: string): Cell => {
    const { get, set } = entries.get(key)!
    return {
      get: async () => pick(await get(), key),
      set: async (value) => {
        if (key === WHOLE) return set(value)
        const next = { ...((await get()) as Record<string, unknown>) }
        if (value === MISSING) delete next[key]
        else next[key] = value
        return set(next)
      },
    }
  }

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
          const next = merge ? { ...before, ...value } : value
          // Recorded before the set, so a second set can't take this one's value as the original.
          const touched = keys.map((key) => {
            let entry = entries.get(key)
            if (!entry) {
              const { get, set } = options
              entry = { original: pick(before, key), after: pick(next, key), get, set, writing: 0, written: false }
              entries.set(key, entry)
            }
            entry.writing += 1
            return [key, entry] as const
          })
          let landed = false
          try {
            await options.set(next)
            landed = true
          } finally {
            for (const [key, entry] of touched) {
              entry.writing -= 1
              entry.written ||= landed
              if (!entry.written && !entry.writing && entries.get(key) === entry) entries.delete(key)
            }
          }
          const state = await options.get()
          for (const [key, entry] of touched) entry.after = pick(state, key)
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
        return Object.fromEntries(
          [...entries].flatMap(([key, e]) => {
            const state = e.get()
            const late = state instanceof Promise
            const current = late ? undefined : pick(state, key)
            if (!late && same(e.original, current)) return []
            const snapshot = showKey(key, e.original)
            return [[key, { snapshot, current: late ? '(async)' : showKey(key, current) }]]
          }),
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
