// Everything the bridge needs from the platform it runs on. Imports no
// react-native, so another renderer can plug in its own host.
import type { FiberRoot } from './commit-hook'
import type { Fiber, Rect } from './find-text-core'
import type { ViewShot } from './tools/screen-capture'
import type { SocketConstructor, Tools } from './types'

/**
 * How the screen tools read and drive host elements that aren't React Native's.
 * The tools understand React Native shaped props (onPress, onLongPress,
 * onChangeText, onValueChange, testID, accessibilityState, style, ...), so a
 * host translates its own elements into that shape.
 */
export type ScreenAdapter = {
  /**
   * The props the tools see for a fiber, or undefined to read its own. Return
   * the same functions for the same fiber props: handler identity says whether
   * two fibers are one control.
   */
  props?: (fiber: Fiber) => Record<string, unknown> | null | undefined
  /**
   * The object with `scrollTo` or `scrollToOffset` (and optionally
   * `scrollToEnd`) for a fiber, or undefined to use its `stateNode`.
   */
  instance?: (fiber: Fiber) => object | null | undefined
  /** Writes the text of an input that keeps its own; undefined when not handled. */
  setText?: (fiber: Fiber, text: string) => boolean | undefined
  /** The text an input holds after a fill, where it can differ from what was typed; undefined when unknown. */
  readText?: (fiber: Fiber) => string | undefined
  /** The text a host fiber displays, null for none, or undefined to read React Native or DOM shaped fibers. */
  text?: (fiber: Fiber) => string | null | undefined
  /** Set when nothing here can scroll: what `{scroll:true}` fails with. */
  scrollError?: string
}

export type Host = {
  /** Shown in `agent-bridge devices`, e.g. `ios`. */
  platform: string
  runtime: 'rn' | 'nitroui' | 'web'
  window: () => { width: number; height: number }
  /** Where a host fiber is in the window, synchronously; null when not displayed. */
  measure: (fiber: Fiber) => Rect | null
  /** False when nothing at all can be measured here. Defaults to true. */
  canMeasure?: () => boolean
  reload: () => void
  /** A web page's origin, sent to the daemon. */
  origin?: () => string | undefined
  /** The one-time id `--open` put in a web page's URL. */
  openId?: () => string | undefined
  /** An install id that outlives a reload, when the host has one. */
  installId?: () => string | undefined
  /** host:port of the dev server the JS came from, when the host can tell. */
  devServerHost?: () => string | null
  /** The WebSocket `daemonTransport()` uses where there is no global one. */
  webSocket?: SocketConstructor
  /** Built-in tools this host adds or replaces. */
  tools?: () => Tools
  /** Built-in tools to leave out, by name, e.g. `(name) => name.startsWith('screen.')`. */
  omitTools?: (name: string) => boolean
  /** react-native-view-shot or the like, for `screen.capture`. */
  viewShot?: () => ViewShot | undefined
  screen?: ScreenAdapter
  /** The React roots on screen, for a host whose pages may have no DevTools hook to list them. */
  roots?: () => FiberRoot[]
}

// On globalThis: each package entry bundles its own copy of this file.
const KEY = Symbol.for('@avasapp/agent-bridge/host')

type Holder = { [KEY]?: Host }

export const activeHost = (): Host | undefined => (globalThis as Holder)[KEY]

export function setHost(host: Host | undefined): void {
  ;(globalThis as Holder)[KEY] = host
}

export function requireHost(): Host {
  const host = activeHost()
  if (!host) throw new Error('No agent-bridge host: start the bridge first')
  return host
}

export function instanceOf(fiber: Fiber): Record<string, unknown> | null {
  const adapted = activeHost()?.screen?.instance?.(fiber)
  const node = adapted === undefined ? fiber.stateNode : adapted
  return node && typeof node === 'object' ? (node as Record<string, unknown>) : null
}
