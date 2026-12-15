// Walks React's committed fiber tree. Kept free of react-native imports so it
// can be tested with a fake tree, and so it bundles on web.
import { type DevToolsHook, liveRoots } from './commit-hook'
import { activeHost } from './host'
import { measureDomOrFabric } from './measure'

export type Fiber = {
  tag: number
  /** The host component's name on native ('RCTText'), or tag on web. */
  type?: unknown
  memoizedProps: unknown
  stateNode: unknown
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}

export type Rect = { x: number; y: number; width: number; height: number }

export const HOST_COMPONENT = 5
export const HOST_TEXT = 6

export function fiberRoots(hook: DevToolsHook | undefined): Fiber[] {
  return liveRoots(hook).map((root) => root.current as Fiber)
}

/** Where a host component is in the window, or null when it isn't displayed. */
export function measureHost(host: Fiber): Rect | null {
  const active = activeHost()
  return active ? active.measure(host) : measureDomOrFabric(host)
}

/**
 * The text a fiber renders and the host component that displays it. React
 * Native gives text its own fiber; react-dom puts a lone string child in the
 * host component's props instead.
 */
// DOM elements whose contents are code or markup, never text on screen.
const NOT_TEXT = new Set(['style', 'script', 'noscript', 'template'])

export function textOf(fiber: Fiber): { text: string; host: Fiber | null } | null {
  if (fiber.tag === HOST_TEXT && typeof fiber.memoizedProps === 'string') {
    let host = fiber.return
    while (host && host.tag !== HOST_COMPONENT) host = host.return
    if (typeof host?.type === 'string' && NOT_TEXT.has(host.type)) return null
    return { text: fiber.memoizedProps, host }
  }
  if (fiber.tag === HOST_COMPONENT) {
    const adapted = activeHost()?.screen?.text?.(fiber)
    if (adapted !== undefined) return adapted ? { text: adapted, host: fiber } : null
  }
  const children = (fiber.memoizedProps as { children?: unknown } | null)
    ?.children
  if (
    fiber.tag === HOST_COMPONENT &&
    !fiber.child &&
    !(typeof fiber.type === 'string' && NOT_TEXT.has(fiber.type)) &&
    (typeof children === 'string' || typeof children === 'number')
  ) {
    return { text: String(children), host: fiber }
  }
  return null
}
