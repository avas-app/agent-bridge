// Measuring through globals only, so it needs no react-native import.
import type { Fiber, Rect } from './find-text-core'

type DomElement = {
  getBoundingClientRect: () => Rect
  checkVisibility?: () => boolean
  getClientRects?: () => { length: number }
}

type FabricUIManager = {
  measureInWindow: (
    shadowNode: unknown,
    callback: (x: number, y: number, width: number, height: number) => void,
  ) => void
}

const fabric = () =>
  (globalThis as { nativeFabricUIManager?: FabricUIManager }).nativeFabricUIManager

export const hasFabric = () => !!fabric()

/**
 * Where a host component is in the window, or null when it isn't displayed.
 * On web (react-dom, react-native-web) the host is a DOM element. On native,
 * Fabric's UIManager measures the shadow node synchronously in its latest
 * committed layout, and returns an empty rect for one that isn't laid out.
 */
export function measureDomOrFabric(host: Fiber): Rect | null {
  const node = host.stateNode as DomElement | { node?: unknown } | null
  if (node && 'getBoundingClientRect' in node) {
    const displayed = node.checkVisibility
      ? node.checkVisibility()
      : (node.getClientRects?.().length ?? 1) > 0
    if (!displayed) return null
    const r = node.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const ui = fabric()
  const shadowNode = (node as { node?: unknown } | null)?.node
  if (!ui || !shadowNode) return null
  let rect: Rect | null = null
  ui.measureInWindow(shadowNode, (x, y, width, height) => {
    rect = { x, y, width, height }
  })
  return rect
}
