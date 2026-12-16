import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { type CreateStorageToolsOptions, namedStorageCore } from './storage-core'

export type WebStorageToolsOptions = Pick<CreateStorageToolsOptions, 'redact'>

// A build that can't read the storage is still the same storage.
const seen: { localStorage?: Storage; sessionStorage?: Storage } = {}

function webStorageTools(
  name: 'localStorage' | 'sessionStorage',
  options: WebStorageToolsOptions,
): Tools {
  // Looked up on every call: in some privacy modes reading it throws.
  const storage = () => window[name]
  try {
    seen[name] = storage()
  } catch {}
  const gone = () => {
    try {
      storage().getItem('')
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  return requires(
    name,
    () => typeof window !== 'undefined' && !!storage(),
    `window.${name}`,
  )(
    namedStorageCore({
      ...options,
      name,
      target: seen[name],
      gone,
      keys: () => {
        const s = storage()
        return Array.from({ length: s.length }, (_, i) => s.key(i) as string)
      },
      read: (key) => storage().getItem(key),
      write: (key, value) => storage().setItem(key, value),
      remove: (key) => storage().removeItem(key),
    }),
  )
}

/** Read and write the page's `localStorage`. Pass `redact` for keys that hold secrets. */
export const localStorageTools = (options: WebStorageToolsOptions = {}): Tools =>
  webStorageTools('localStorage', options)

/** Read and write the page's `sessionStorage`. Pass `redact` for keys that hold secrets. */
export const sessionStorageTools = (options: WebStorageToolsOptions = {}): Tools =>
  webStorageTools('sessionStorage', options)
