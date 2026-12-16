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
   * The store behind `get` and `set`. When a rebuild brings another one while
   * changes are pending, the tools refuse to run. Without it, one name must mean one store.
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

type StoreEntry = Required<Entry> & {
  // Whether any set has landed: a key no set reached is not pending.
  written: boolean
}

// One store per tool prefix: tools rebuilt on every render share its pending
// changes and all call through the newest options.
type NamedStore = {
  // The target the pending changes were made in.
  target: unknown
  latest: CreateStoreToolsOptions
  entries: Map<string, StoreEntry>
}
const byName = new Map<string, NamedStore>()

const NO_TARGET = Symbol('no target')
const targetOf = (options: CreateStoreToolsOptions) => options.target ?? NO_TARGET

// Lets a store backed by React state re-render before it is read back.
const rendered = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** `get`, `set`, `commit` and `restore` for any store. */
export function createStoreTools(options: CreateStoreToolsOptions): Tools {
  const { name = 'store' } = options
  let saved = byName.get(name)
  if (saved) saved.latest = options
  else byName.set(name, (saved = { target: targetOf(options), latest: options, entries: new Map() }))
  const record = saved
  const entries = record.entries

  const moved = () =>
    `${name} now points at another store while ${entries.size || 1} change(s) are pending; run ${name}.restore or bridge.restore first, or reload`
  const lost = () => entries.size > 0 && targetOf(record.latest) !== record.target
  // Throws if the store can't be used; the getter throws if it changes during the call.
  const open = () => {
    if (!entries.size) record.target = targetOf(record.latest)
    const target = record.target
    const now = () => {
      if (targetOf(record.latest) !== target) throw new Error(moved())
      return record.latest
    }
    now()
    return now
  }

  const show = (value: unknown) => {
    const { redact } = record.latest
    const rule =
      typeof redact === 'function'
        ? (_: string, path: string, value: unknown) => redact(path, value)
        : redact && { [name]: redact }
    return redactNamed(rule, name, value)
  }
  const showKey = (key: string, value: unknown) => {
    if (key === WHOLE) return preview(show(value))
    if (value === MISSING) return null
    const shown = show({ [key]: value })
    return preview(isRecord(shown) ? shown[key] : shown)
  }
  const pick = (state: unknown, key: string) =>
    key === WHOLE ? state : isRecord(state) && key in state ? state[key] : MISSING
  const cell = (now: () => CreateStoreToolsOptions, key: string): Cell => ({
    get: async () => pick(await now().get(), key),
    set: async (value) => {
      let next = value
      if (key !== WHOLE) {
        const state = { ...((await now().get()) as Record<string, unknown>) }
        if (value === MISSING) delete state[key]
        else state[key] = value
        next = state
      }
      await now().set(next)
      await rendered()
    },
  })

  return {
    [`${name}.get`]: {
      description:
        'The state, or a path inside it: (), ("user.name"), ("user", "name") or (["user", "name"]). A last { pick: ["a.b", "c"] } returns just those fields; { keys: true } lists keys and their types without values. Redacted paths print as "[redacted]".',
      run: async (...path: unknown[]) => {
        const now = open()
        const state = await now().get()
        now()
        return readState(show(state), path, `${name}.get`)
      },
    },
    [`${name}.set`]: {
      maxArgs: 1,
      description: `Shallow-merge an object into the state (any other value replaces it). Returns what you set, as it is now. Each key is snapshotted on its first ${name}.set since the last restore (or ${name}.commit); bridge.restore puts it back, and leaves alone a key the app changed after you.`,
      run: async (value: unknown) => {
        if (value === undefined) throw new Error(`${name}.set needs a value`)
        const now = open()
        const unsubscribe = now().subscribe?.(() => {})
        try {
          const before = await now().get()
          now()
          const merge = isRecord(before) && isRecord(value)
          const keys = merge ? Object.keys(value) : [WHOLE]
          const next = merge ? { ...before, ...value } : value
          // Recorded before the set, so a second set can't take this one's value as the original.
          const touched = keys.map((key) => {
            let entry = entries.get(key)
            if (!entry) {
              entry = { original: pick(before, key), after: pick(next, key), writing: 0, writes: 0, written: false }
              entries.set(key, entry)
            }
            entry.writing += 1
            entry.writes += 1
            return [key, entry] as const
          })
          let landed = false
          let state: unknown = next
          try {
            await now().set(next)
            landed = true
            await rendered()
            // A store swapped during the set can't be read back.
            if (targetOf(record.latest) === record.target) {
              state = await now().get()
              for (const [key, entry] of touched) entry.after = pick(state, key)
            }
          } finally {
            for (const [key, entry] of touched) {
              entry.writing -= 1
              entry.written ||= landed
              if (!entry.written && !entry.writing && entries.get(key) === entry) entries.delete(key)
            }
          }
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
        open()
        const committed = entries.size > 0
        entries.clear()
        return { committed }
      },
    },
    [`${name}.restore`]: {
      maxArgs: 0,
      pending: ({ detail }: { detail?: boolean } = {}) => {
        if (!entries.size) return false
        if (!detail || lost()) return true
        return Object.fromEntries(
          [...entries].flatMap(([key, e]) => {
            const state = record.latest.get()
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
        if (lost()) {
          const skipped = [...entries.keys()].reverse()
          const reason = moved()
          entries.clear()
          return { restored: [], skipped, reason, dropped: true }
        }
        const now = open()
        const unsubscribe = now().subscribe?.(() => {})
        try {
          return describeCells(await restoreCells(entries, (key) => cell(now, key)), 'keys')
        } finally {
          unsubscribe?.()
        }
      },
    },
  }
}
