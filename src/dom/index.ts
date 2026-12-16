// `@avasapp/agent-bridge/dom`: the DOM engine, and both ends of the iframe channel.
import { RUNTIME_MARKER } from '../shared/protocol'
import { createDom as createEngine, type Dom } from './engine'

export { type FrameOptions, registerFrame } from '../adapters/webview/frame-channel'
export type { WebViewRedact } from '../adapters/webview/host-core'
export { webviewTools } from '../adapters/webview/tools'
export type {
  Dom,
  DomElement,
  DomFillOptions,
  DomPressOptions,
  DomScrollOptions,
  DomSettled,
  DomSnapshotOptions,
  DomTarget,
  DomWaitOptions,
} from './engine'
export { exposeFrame, type ExposeFrameOptions } from './expose'

/** Read and drive a window from your own code. */
export function createDom(win: Window = window): Dom {
  // A use, so a bundler keeps the marker assert-absent looks for.
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(RUNTIME_MARKER)] = true
  return createEngine(win)
}
