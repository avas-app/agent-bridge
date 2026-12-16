import type { Tools } from '../../core/types'
import { type KeyIo, type KeyUndo, change, describeRestore, restore, toStored } from './storage-undo'

type Awaitable<T> = T | Promise<T>

export type CreateStorageToolsOptions = {
  /** The tool prefix: `name.list`, `name.get`, ... Pending undo is kept by this name. */
  name: string
  /**
   * The object behind `read` and `write` (a `Storage`, an MMKV instance). A name
   * already used with another target is refused. Without it, one name must mean one storage.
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
export type StorageCoreOptions = CreateStorageToolsOptions & {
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

const LIST_LIMIT = 50
const VALUE_CHARS = 200

const clip = (value: string | null) =>
  value !== null && value.length > VALUE_CHARS
    ? `${value.slice(0, VALUE_CHARS)}… (${value.length} chars)`
    : value

export const hide = (value: string | null) =>
  value === null ? null : `[redacted, ${value.length} chars]`

export function storageCore(options: StorageCoreOptions): Tools {
  const { name, keys, readMany, redact, pending, id = (key) => key, label = (i) => i } = options
  const { descriptions = {}, readError } = options
  const read = async (key: string) => (await options.read(key)) ?? null
  const secret = (key: string) =>
    typeof redact === 'function' ? redact(key) : Array.isArray(redact) ? redact.includes(key) : redact === true
  const apply = async (key: string, value: string | null) => {
    const io: KeyIo = {
      read: () => read(key),
      write: async (v) => void (await options.write(key, v)),
      remove: async () => void (await options.remove(key)),
    }
    try {
      await change(pending, id(key), io, value, readError && ((error) => readError(key, error)))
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
        const all = (await keys()).filter((k) => !list?.prefix || k.startsWith(list.prefix))
        const shown = all.slice(0, list?.limit ?? LIST_LIMIT)
        const rows = readMany
          ? await readMany(shown)
          : await Promise.all(shown.map(async (k) => [k, await read(k)] as const))
        return {
          total: all.length,
          keys: Object.fromEntries(rows.map(([k, v]) => [k, secret(k) ? hide(v) : clip(v)])),
        }
      },
    },
    [`${name}.get`]: {
      description:
        descriptions.get ??
        'A key\'s string value (null when missing); parsed as JSON when {json:true}.' +
          (redact ? ' Secret keys are redacted to their length unless {full:true}.' : ''),
      run: async (key: string, get?: { json?: boolean; full?: boolean }) => {
        const raw = await read(key)
        if (raw !== null && !get?.full && secret(key)) return hide(raw)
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
        const reason = pending.size ? options.gone?.() : undefined
        if (reason !== undefined) {
          const skipped = [...pending.keys()].map(label)
          pending.clear()
          return { restored: 0, skipped, reason }
        }
        return describeRestore(await restore(pending, label), 'Those keys')
      },
    },
  }
}

// Pending changes by tool prefix, so tools rebuilt on every render still find them.
const byName = new Map<string, { target?: unknown; pending: KeyUndo }>()

/** `storageCore` with its pending changes kept by name, one `target` per name. */
export function namedStorageCore(
  options: CreateStorageToolsOptions & Pick<StorageCoreOptions, 'gone'>,
): Tools {
  const { name, target } = options
  let saved = byName.get(name)
  if (!saved) byName.set(name, (saved = { pending: new Map() }))
  if (target !== undefined) {
    if (saved.target !== undefined && saved.target !== target)
      throw new Error(`storage name "${name}" is already used by another storage; give each one its own name`)
    saved.target = target
  }
  return storageCore({ ...options, pending: saved.pending })
}
