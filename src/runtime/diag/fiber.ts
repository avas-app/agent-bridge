// What the diag tools read off React's fibers. No react-native imports.
import type { Fiber } from '../find-text-core'

export type DiagFiber = Omit<Fiber, 'child' | 'sibling' | 'return'> & {
  key?: string | null
  elementType?: unknown
  alternate?: DiagFiber | null
  memoizedState?: unknown
  dependencies?: { firstContext?: unknown } | null
  _debugHookTypes?: string[] | null
  child: DiagFiber | null
  sibling: DiagFiber | null
  return: DiagFiber | null
}

const FUNCTION = 0
export const CLASS = 1
const INDETERMINATE = 2
const FORWARD_REF = 11
// memo() with a compare function: transparent, its child is the component.
const MEMO = 14
const SIMPLE_MEMO = 15
// HostComponent, HostHoistable, HostSingleton.
const HOSTS = new Set([5, 26, 27])

export const hasHooks = (f: DiagFiber) =>
  f.tag === FUNCTION || f.tag === INDETERMINATE || f.tag === FORWARD_REF || f.tag === SIMPLE_MEMO

/** A component the app (or a library) wrote: function, class, forwardRef or memo. */
export const isComposite = (f: DiagFiber) => hasHooks(f) || f.tag === CLASS

export const isHost = (f: DiagFiber) => HOSTS.has(f.tag)

/** A property's value without calling a getter, so no app code runs. */
export const read = (o: object, key: string): unknown => {
  for (let at: object | null = o; at; at = Object.getPrototypeOf(at)) {
    const d = Object.getOwnPropertyDescriptor(at, key)
    if (d) return d.value
  }
  return undefined
}

// React's dev build makes displayName on memo and forwardRef its own accessor, safe to call.
const displayName = (type: object): unknown => {
  const get = Object.getOwnPropertyDescriptor(type, 'displayName')?.get
  return get && /react\.(memo|forward_ref)\b/.test(String(read(type, '$$typeof')))
    ? get.call(type)
    : read(type, 'displayName')
}

const nameFrom = (type: unknown): string | undefined => {
  if (!type || (typeof type !== 'function' && typeof type !== 'object')) return undefined
  for (const own of [displayName(type), read(type, 'name')])
    if (typeof own === 'string' && own) return own
  // forwardRef holds `render`; a memo element's type is an object holding `type`.
  return nameFrom(read(type, 'render') ?? (typeof type === 'object' ? read(type, 'type') : undefined))
}

const memoOf = (f: DiagFiber) => (f.return?.tag === MEMO ? f.return : null)

export function componentName(f: DiagFiber): string {
  if (isHost(f)) return typeof f.type === 'string' ? f.type : (nameFrom(f.type) ?? 'Host')
  const outer = (memoOf(f)?.type ?? f.elementType) as object | null | undefined
  const wrapper = outer && displayName(outer)
  if (typeof wrapper === 'string' && wrapper) return wrapper
  return nameFrom(f.type) ?? 'Anonymous'
}

export const componentKey = (f: DiagFiber): string | null => f.key ?? memoOf(f)?.key ?? null

type Ids = { map: WeakMap<object, number>; next: number }

// On globalThis, so ids survive a Fast Refresh of this module.
const IDS = Symbol.for('@avasapp/agent-bridge/fiber-ids')
const ids = (): Ids =>
  ((globalThis as { [IDS]?: Ids })[IDS] ??= { map: new WeakMap(), next: 1 })

/** The id a fiber (or its alternate) already has. */
export function peekFiberId(f: DiagFiber): number | undefined {
  const { map } = ids()
  return map.get(f) ?? (f.alternate ? map.get(f.alternate) : undefined)
}

/** One id per mounted component: React swaps between a fiber and its `alternate`. */
export function fiberId(f: DiagFiber): number {
  const store = ids()
  const id = peekFiberId(f) ?? store.next++
  store.map.set(f, id)
  if (f.alternate) store.map.set(f.alternate, id)
  return id
}

export const STOP = Symbol('stop')
export const SKIP = Symbol('skip')

/**
 * Depth-first, parents before children, holding at most two stack entries per
 * level. `visit` returns what the children get, SKIP to leave them out, or STOP.
 * The roots' own siblings are not walked.
 */
export function walkFibers<T>(
  roots: DiagFiber[],
  initial: T,
  visit: (fiber: DiagFiber, above: T) => T | typeof SKIP | typeof STOP,
): void {
  for (const root of roots) {
    const stack: [DiagFiber, T][] = [[root, initial]]
    while (stack.length) {
      const [fiber, above] = stack.pop() as [DiagFiber, T]
      if (fiber !== root && fiber.sibling) stack.push([fiber.sibling, above])
      const below = visit(fiber, above)
      if (below === STOP) return
      if (below !== SKIP && fiber.child) stack.push([fiber.child, below])
    }
  }
}

/** The current fiber with this id: only a walk from the roots is sure not to land on a stale alternate. */
export function findFiber(roots: DiagFiber[], id: number): DiagFiber | null {
  let found: DiagFiber | null = null
  walkFibers(roots, 0, (fiber) => {
    if (peekFiberId(fiber) !== id) return 0
    found = fiber
    return STOP
  })
  return found
}
