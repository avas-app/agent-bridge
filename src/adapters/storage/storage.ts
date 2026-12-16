import type { Tools } from '../../core/types'
import { type CreateStorageToolsOptions, storageCore } from './storage-core'
import type { KeyUndo } from './storage-undo'

export type { CreateStorageToolsOptions }

// Pending changes by tool prefix, so tools rebuilt on every render still find them.
const byName = new Map<string, KeyUndo>()

/** `list`, `get`, `set`, `delete` and `restore` for any string storage. */
export function createStorageTools(options: CreateStorageToolsOptions): Tools {
  let pending = byName.get(options.name)
  if (!pending) byName.set(options.name, (pending = new Map()))
  return storageCore({ ...options, pending })
}
