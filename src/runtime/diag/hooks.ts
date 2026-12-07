// A function component's hooks, from the linked list on `memoizedState`.
import type { DiagFiber } from './fiber'
import { serializer } from './values'

export type HookInfo = { kind: string; value?: unknown; deps?: unknown }

type HookNode = { memoizedState: unknown; queue: unknown; next: HookNode | null }
type Context = { memoizedValue: unknown; next: Context | null }

// How many list nodes each hook takes; the rest take one.
const NODES: Record<string, number> = {
  useContext: 0,
  useDebugValue: 0,
  useHostTransitionStatus: 0,
  useTransition: 2,
  useActionState: 3,
  useFormState: 3,
}

const EFFECTS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useImperativeHandle'])

// `in` and for-in run a Proxy's traps, which may throw: the serializer then says so.
function isEffect(s: unknown): s is { deps: unknown } {
  try {
    return !!s && typeof s === 'object' && 'create' in s && 'deps' in s
  } catch {
    return false
  }
}

// `{current}` and nothing else, checked without listing a big state object's keys.
function isRef(s: unknown): s is { current: unknown } {
  try {
    if (!s || typeof s !== 'object' || !('current' in s)) return false
    for (const key in s) if (key !== 'current') return false
    // An app's own `current` getter is not called.
    return !Object.getOwnPropertyDescriptor(s, 'current')?.get
  } catch {
    return false
  }
}

function nodesOf(fiber: DiagFiber): HookNode[] {
  const nodes: HookNode[] = []
  for (let n = fiber.memoizedState as HookNode | null; n && typeof n === 'object' && 'next' in n; n = n.next)
    nodes.push(n)
  return nodes
}

function contextsOf(fiber: DiagFiber): Context[] {
  const list: Context[] = []
  for (let c = fiber.dependencies?.firstContext as Context | null | undefined; c; c = c.next)
    list.push(c)
  return list
}

export function hooksOf(fiber: DiagFiber, show = serializer()): HookInfo[] {
  const nodes = nodesOf(fiber)
  const types = fiber._debugHookTypes ?? []
  const expected = types.reduce((sum, t) => sum + (NODES[t] ?? 1), 0)

  // No hook names (a production build), or they don't line up with the list: guess from the shape.
  if (!types.length || expected !== nodes.length)
    return nodes.map(({ memoizedState: s, queue }) => {
      if (queue) return { kind: 'state', value: show(s) }
      if (isEffect(s)) return { kind: 'effect', deps: show(s.deps) }
      if (isRef(s)) return { kind: 'ref', value: show(s.current) }
      return { kind: 'hook', value: show(s) }
    })

  const contexts = contextsOf(fiber)
  // `use(context)` reads contexts too; then they can't be paired with the useContext calls.
  const paired = types.filter((t) => t === 'useContext').length === contexts.length
  let at = 0
  let context = 0
  return types.map((kind) => {
    const state = nodes[at]?.memoizedState
    at += NODES[kind] ?? 1
    if (kind === 'useContext')
      return paired ? { kind, value: show(contexts[context++]?.memoizedValue) } : { kind }
    if (NODES[kind] === 0) return { kind }
    if (EFFECTS.has(kind)) return isEffect(state) ? { kind, deps: show(state.deps) } : { kind }
    if ((kind === 'useMemo' || kind === 'useCallback') && Array.isArray(state))
      return { kind, value: show(state[0]), deps: show(state[1]) }
    if (kind === 'useRef' && isRef(state)) return { kind, value: show(state.current) }
    return { kind, value: show(state) }
  })
}
