import type { Tools } from '../../core/types'
import { type KeyIo, type KeyUndo, change, describeRestore, restore, toStored } from './storage-undo'

type Awaitable<T> = T | Promise<T>

export type CreateStorageToolsOptions = {
  /** The tool prefix: `name.list`, `name.get`, ... Pending undo is kept by this name. */
  name: string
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
  /** The error to throw when a write or delete failed, instead of the storage's own. */
  changeError?: (key: string, error: unknown) => unknown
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
      await change(pending, id(key), io, value)
    } catch (error) {
      throw options.changeError ? options.changeError(key, error) : error
    }
  }

  return {
    [`${name}.list`]: {
      description:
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
        'Set a value. Objects, arrays, numbers and booleans are stored as JSON strings.',
      run: async (key: string, value: unknown) => {
        await apply(key, toStored(`${name}.set`, key, value))
        return true
      },
    },
    [`${name}.delete`]: {
      description: 'Delete a key.',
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
      description: `Undo the agent: put back keys changed with ${name}.set or ${name}.delete, deleting ones that did not exist. Returns how many; a key the app has written since is left alone and returned in {skipped}. Lost when the JS reloads: restore before app.reload.`,
      run: async () => describeRestore(await restore(pending, label), 'Those keys'),
    },
  }
}
