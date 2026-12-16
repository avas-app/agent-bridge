import type { Tools } from '../../core/types'
import { type CreateStorageToolsOptions, namedStorageCore } from './storage-core'

export type { CreateStorageToolsOptions }

/** `list`, `get`, `set`, `delete` and `restore` for any string storage. */
export function createStorageTools(options: CreateStorageToolsOptions): Tools {
  return namedStorageCore(options)
}
