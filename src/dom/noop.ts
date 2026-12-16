// Production build of /dom: nothing is read, driven or listened to.
import type { FrameOptions } from '../adapters/webview/frame-channel'
import type { Dom } from './engine'
import type { ExposeFrameOptions } from './expose'

const inert = () => Promise.resolve({ settled: { ms: 0, capped: false } })

export function createDom(_win?: Window): Dom {
  return {
    snapshot: () => Promise.resolve({ url: '', title: '', elements: [] }),
    press: inert,
    fill: inert,
    scroll: inert,
    waitFor: inert,
  } as unknown as Dom
}

export function exposeFrame(_options: ExposeFrameOptions): () => void {
  return () => {}
}

export function registerFrame(_iframe: HTMLIFrameElement, _options: FrameOptions): () => void {
  return () => {}
}

export const webviewTools = () => ({})
