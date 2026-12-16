import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { type CreateStorageToolsOptions, createStorageTools } from './storage'

export type WebStorageToolsOptions = Pick<CreateStorageToolsOptions, 'redact'>

function webStorageTools(
  name: 'localStorage' | 'sessionStorage',
  options: WebStorageToolsOptions,
): Tools {
  // Looked up on every call: in some privacy modes reading it throws.
  const storage = () => window[name]
  return requires(
    name,
    () => typeof window !== 'undefined' && !!storage(),
    `window.${name}`,
  )(
    createStorageTools({
      ...options,
      name,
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
