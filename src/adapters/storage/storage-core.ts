import type { Tools } from '../../core/types'
import { type KeyIo, type KeyUndo, change, describeRestore, restore, toStored } from './storage-undo'

type Awaitable<T> = T | Promise<T>

export type CreateStorageToolsOptions = {
  /** The tool prefix: `name.list`, `name.get`, ... Pending undo is kept by this name. */
  name: string
  /**
   * The object behind `read` and `write` (a `Storage`, an MMKV instance). When a
   * rebuild brings another one while changes are pending, the tools refuse to run.
   * Without it, one name must mean one storage.
   */
  target?: unknown
  keys: () => Awaitable<readonly string[]>
  /** The string under a key, null when it is missing. */
  read: (key: string) => Awaitable<string | null | undefined>
  write: (key: string, value: string) => Awaitable<unknown>
  remove: (key: string) => Awaitable<unknown>
  /**
   * Keys whose values are secrets (`true`: all of them). `list` and `get` print
   * them as `[redacted, N chars]`; `get` shows one with `{full:true}`.
   */
  redact?: boolean | readonly string[] | ((key: string) => boolean)
}

/** What the built-in adapters need on top of the public options. */
export type StorageCoreOptions = Omit<CreateStorageToolsOptions, 'read' | 'write' | 'remove'> & {
  read: (key: string, at?: unknown) => Awaitable<string | null | undefined>
  write: (key: string, value: string, at?: unknown) => Awaitable<unknown>
  remove: (key: string, at?: unknown) => Awaitable<unknown>
  /** Saved with a key's first change and passed back to `read`, `write` and `remove` by restore. */
  at?: (key: string) => unknown
  /** Values of many keys at once, for storages that have a batch read. */
  readMany?: (keys: readonly string[]) => Promise<readonly (readonly [string, string | null])[]>
  pending: KeyUndo
  /** The undo id of a key, where one name can mean several items. */
  id?: (key: string) => string
  label?: (id: string) => string
  /** The error to throw when the old value could not be read, instead of the storage's own. */
  readError?: (key: string, error: unknown) => unknown
  descriptions?: Partial<Record<'list' | 'get' | 'set' | 'delete' | 'restore', string>>
  /** Why the storage can't be reached any more, so restore reports it instead of throwing. */
  gone?: () => string | undefined
}

/** Where a tool call finds its storage. */
type Backend = {
  // Throws if the storage can't be used; the getter throws if it changes during the call.
  open: () => () => StorageCoreOptions
  // Why the pending changes can't be put back any more.
  lost: () => string | undefined
}

const LIST_LIMIT = 50
const VALUE_CHARS = 200

const clip = (value: string | null) =>
  value !== null && value.length > VALUE_CHARS
    ? `${value.slice(0, VALUE_CHARS)}… (${value.length} chars)`
    : value

export const hide = (value: string | null) =>
  value === null ? null : `[redacted, ${value.length} chars]`

export function storageCore(options: StorageCoreOptions): Tools {
  return coreTools(options, { open: () => () => options, lost: () => options.gone?.() })
}

function coreTools(options: StorageCoreOptions, backend: Backend): Tools {
  const { name, redact, pending, id = (key) => key, label = (i) => i } = options
  const { descriptions = {} } = options
  const ioFor = (now: () => StorageCoreOptions, key: string, at: unknown): KeyIo => ({
    read: async () => (await now().read(key, at)) ?? null,
    write: async (v) => void (await now().write(key, v, at)),
    remove: async () => void (await now().remove(key, at)),
  })
  const read = async (now: () => StorageCoreOptions, key: string) => ioFor(now, key, undefined).read()
  const secret = ({ redact }: StorageCoreOptions, key: string) =>
    typeof redact === 'function' ? redact(key) : Array.isArray(redact) ? redact.includes(key) : redact === true
  const apply = async (key: string, value: string | null) => {
    const now = backend.open()
    const { readError, at: atFor } = now()
    const at = atFor?.(key)
    try {
      await change(
        pending,
        id(key),
        { key, at },
        ioFor(now, key, at),
        value,
        readError && ((error) => readError(key, error)),
      )
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'QuotaExceededError')
        throw new Error(`${name} is full; nothing was changed`)
      throw error
    }
  }

  return {
    [`${name}.list`]: {
      description:
        descriptions.list ??
        'Keys with their values, cut to 200 characters. {limit} (default 50) caps the rows, {prefix} filters keys. Returns {total, keys}.',
      run: async (list?: { limit?: number; prefix?: string }) => {
        const now = backend.open()
        const all = (await now().keys()).filter((k) => !list?.prefix || k.startsWith(list.prefix))
        const shown = all.slice(0, list?.limit ?? LIST_LIMIT)
        const { readMany } = now()
        const rows = readMany
          ? await readMany(shown)
          : await Promise.all(shown.map(async (k) => [k, await read(now, k)] as const))
        const latest = now()
        return {
          total: all.length,
          keys: Object.fromEntries(rows.map(([k, v]) => [k, secret(latest, k) ? hide(v) : clip(v)])),
        }
      },
    },
    [`${name}.get`]: {
      description:
        descriptions.get ??
        'A key\'s string value (null when missing); parsed as JSON when {json:true}.' +
          (redact ? ' Secret keys are redacted to their length unless {full:true}.' : ''),
      run: async (key: string, get?: { json?: boolean; full?: boolean }) => {
        const now = backend.open()
        const raw = await read(now, key)
        if (raw !== null && !get?.full && secret(now(), key)) return hide(raw)
        return get?.json && raw !== null ? JSON.parse(raw) : raw
      },
    },
    [`${name}.set`]: {
      description:
        descriptions.set ??
        'Set a value. Objects, arrays, numbers and booleans are stored as JSON strings.',
      run: async (key: string, value: unknown) => {
        await apply(key, toStored(`${name}.set`, key, value))
        return true
      },
    },
    [`${name}.delete`]: {
      description: descriptions.delete ?? 'Delete a key.',
      run: async (key: string) => {
        if (typeof key !== 'string' || !key)
          throw new Error(`${name}.delete needs the key name as a non-empty string`)
        await apply(key, null)
        return true
      },
    },
    [`${name}.restore`]: {
      // Always a plain true: bridge.pending must not show key names or values.
      pending: () => pending.size > 0,
      description:
        descriptions.restore ??
        `Undo the agent: put back keys changed with ${name}.set or ${name}.delete, deleting ones that did not exist. Returns how many; a key the app has written since is left alone and returned in {skipped}. Lost when the JS reloads: restore before app.reload.`,
      run: async () => {
        const reason = pending.size ? backend.lost() : undefined
        if (reason !== undefined) {
          const skipped = [...pending.keys()].map(label)
          pending.clear()
          return { restored: 0, skipped, reason, dropped: true }
        }
        if (!pending.size) return 0
        const now = backend.open()
        const done = await restore(pending, (key, at) => ioFor(now, key, at), label)
        return describeRestore(done, 'Those keys')
      },
    },
  }
}

// One storage per tool prefix: tools rebuilt on every render share its pending
// changes and all call through the newest options.
// On globalThis, because `/storage` and `/web-storage` are built with a copy of this module each.
const KEY = Symbol.for('@avasapp/agent-bridge/storages')

function storages(): Map<string, NamedStorage> {
  const g = globalThis as unknown as Record<symbol, Map<string, NamedStorage> | undefined>
  return (g[KEY] ??= new Map())
}

type NamedOptions = CreateStorageToolsOptions & Pick<StorageCoreOptions, 'gone'>
type NamedStorage = {
  // The target the pending changes were made in.
  target: unknown
  latest: NamedOptions
  pending: KeyUndo
}

const NO_TARGET = Symbol('no target')
const targetOf = (options: NamedOptions) => options.target ?? NO_TARGET

/** `storageCore` with its pending changes kept by name, one storage per name. */
export function namedStorageCore(options: NamedOptions): Tools {
  const { name } = options
  const byName = storages()
  let saved = byName.get(name)
  if (saved) saved.latest = options
  else byName.set(name, (saved = { target: targetOf(options), latest: options, pending: new Map() }))
  const record = saved
  const pending = record.pending
  const moved = () =>
    `${name} now points at another storage while ${pending.size || 1} change(s) are pending; run ${name}.restore or bridge.restore first, or reload`
  const latest = (): StorageCoreOptions => ({ ...record.latest, pending })
  return coreTools(
    { ...options, pending },
    {
      open: () => {
        if (!pending.size) record.target = targetOf(record.latest)
        const target = record.target
        const now = () => {
          if (targetOf(record.latest) !== target) throw new Error(moved())
          return latest()
        }
        now()
        return now
      },
      lost: () =>
        record.latest.gone?.() ?? (targetOf(record.latest) !== record.target ? moved() : undefined),
    },
  )
}
