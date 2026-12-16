// Real react-dom under happy-dom, reporting to the hook NitroUI installs.
// react-dom reads the DOM globals and the DevTools hook when it is first
// imported, so every diag test must get it from here.
import { Window } from 'happy-dom'
import type { ReactNode } from 'react'

import { prepareDevToolsHook } from '../../../hosts/nitro-ui/devtools-hook'
import { installRootTracking } from '../../commit-hook'

const scope = globalThis as Record<string, unknown>
const HOOK = '__REACT_DEVTOOLS_GLOBAL_HOOK__'
const window = new Window()
let hook: unknown
let domPromise: Promise<typeof import('react-dom/client')> | undefined

/** Sets the globals React needs; returns what renders and cleans up. */
export async function setupReactDom() {
  const names = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT', HOOK]
  const before = names.map((n) => [n, Object.getOwnPropertyDescriptor(scope, n)] as const)
  Object.assign(scope, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  if (hook) scope[HOOK] = hook
  else delete scope[HOOK]
  prepareDevToolsHook()
  hook = scope[HOOK]
  installRootTracking()
  const React = await import('react')
  const { createRoot } = await (domPromise ??= import('react-dom/client'))
  const mounted: { unmount: () => void }[] = []
  return {
    async render(node: ReactNode) {
      const container = window.document.createElement('div')
      window.document.body.appendChild(container)
      const root = createRoot(container as never)
      mounted.push(root)
      await React.act(() => root.render(node))
      return {
        rerender: (next: ReactNode) => React.act(() => root.render(next)),
        container,
      }
    },
    act: (fn: () => void) => React.act(fn),
    async unmountAll() {
      for (const root of mounted.splice(0)) await React.act(() => root.unmount())
      window.document.body.innerHTML = ''
    },
    restore() {
      for (const [name, descriptor] of before) {
        delete scope[name]
        if (descriptor) Object.defineProperty(scope, name, descriptor)
      }
    },
  }
}
