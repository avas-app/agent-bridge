import type { Tools } from '../../core/types'
import { storageCore } from './storage-core'
import type { KeyUndo } from './storage-undo'

/** The AsyncStorage surface this adapter uses. */
export type AsyncStorageLike = {
  getAllKeys: () => Promise<readonly string[]>
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
  multiGet?: (
    keys: readonly string[],
  ) => Promise<readonly (readonly [string, string | null])[]>
}

// Pending changes per storage, so tools rebuilt on every render still find them.
const originals = new WeakMap<AsyncStorageLike, KeyUndo>()

/** Read and write AsyncStorage. Values are returned as they are: wire a storage without secrets. */
export function asyncStorageTools(storage: AsyncStorageLike): Tools {
  let pending = originals.get(storage)
  if (!pending) originals.set(storage, (pending = new Map()))
  return storageCore({
    name: 'asyncStorage',
    pending,
    keys: () => storage.getAllKeys(),
    read: (key) => storage.getItem(key),
    readMany: storage.multiGet && ((keys) => storage.multiGet!(keys)),
    write: (key, value) => storage.setItem(key, value),
    remove: (key) => storage.removeItem(key),
  })
}
