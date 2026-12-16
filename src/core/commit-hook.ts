// The one wrapper on the DevTools hook's `onCommitFiberRoot`: it counts commits
// for settle() and, on hooks without `getFiberRoots`, records the roots.
import { activeHost } from './host'

export type FiberRoot = {
  current: unknown
  pendingLanes?: number
  suspendedLanes?: number
}

export type DevToolsHook = {
  renderers?: Map<number, unknown>
  getFiberRoots?: (rendererId: number) => Set<unknown>
  onCommitFiberRoot?: (...args: unknown[]) => unknown
}

/** Gets the root that committed; ignore the argument if you only count. */
export type CommitListener = (root: unknown) => void

export type CommitState = { commits: number; listeners: Set<CommitListener> }

type Handler = (...args: unknown[]) => unknown

type Install = {
  state: CommitState
  /** Our wrappers, and others' handlers seen to call one of them. */
  inChain: WeakSet<Handler>
  /** The wrapper handling the commit now. */
  running?: Handler
  nested: boolean
}

// On the hook, so a Fast Refresh of this module finds the same counter.
const INSTALL = Symbol.for('@avasapp/agent-bridge/commits')
// On the hook, so every wrapper and every bundled copy of this file sees the same roots.
const ROOTS = Symbol.for('@avasapp/agent-bridge/roots')

type Tracked = DevToolsHook & { [ROOTS]?: Set<FiberRoot>; [INSTALL]?: Install }

export const devToolsHook = () =>
  (globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: DevToolsHook })
    .__REACT_DEVTOOLS_GLOBAL_HOOK__

function record(hook: Tracked, root: unknown) {
  const r = root as
    | (FiberRoot & { current?: { child?: unknown; memoizedState?: { element?: unknown } | null } })
    | null
    | undefined
  if (!r?.current) return
  const state = r.current.memoizedState
  const roots = (hook[ROOTS] ??= new Set())
  const empty = r.current.child === null && !r.pendingLanes
  if (empty || (state && state.element === null)) roots.delete(r)
  else roots.add(r)
}

/**
 * Wraps `onCommitFiberRoot`. Another tool's handler on top may or may not call
 * ours, which only a commit can tell: wrap it, and step back out if it does.
 */
export function installCommitHook(): CommitState | null {
  const hook = devToolsHook() as Tracked | undefined
  if (!hook) return null
  const install = (hook[INSTALL] ??= {
    state: { commits: 0, listeners: new Set() },
    inChain: new WeakSet(),
    nested: false,
  })
  const below = hook.onCommitFiberRoot as Handler | undefined
  if (below && install.inChain.has(below)) return install.state
  const wrapped: Handler = function (this: unknown, ...args) {
    const outer = install.running
    if (outer && outer !== wrapped) {
      install.nested = true
      return below?.apply(this, args)
    }
    install.running = wrapped
    install.nested = false
    try {
      count(hook, install.state, args[1])
      return below?.apply(this, args)
    } finally {
      install.running = outer
      if (install.nested && below && hook.onCommitFiberRoot === wrapped) {
        install.inChain.add(below)
        hook.onCommitFiberRoot = below
      }
    }
  }
  install.inChain.add(wrapped)
  hook.onCommitFiberRoot = wrapped
  return install.state
}

function count(hook: Tracked, state: CommitState, root: unknown) {
  state.commits += 1
  try {
    if (!hook.getFiberRoots) record(hook, root)
  } catch {
    // Tracking must never break React's commit.
  }
  // The wrapper stays once installed, so idle commits stop here.
  if (!state.listeners.size) return
  for (const listener of state.listeners) {
    try {
      listener(root)
    } catch {
      // A listener must never break React's commit.
    }
  }
}

/**
 * Starts recording roots on a hook that can't list them. A root is only seen
 * once it commits afterwards, so call this before the app first renders.
 */
export function installRootTracking(): void {
  const hook = devToolsHook()
  if (hook && !hook.getFiberRoots) installCommitHook()
}

/** The hook's own roots, or the ones recorded from its commits. */
export function hookRoots(hook: DevToolsHook): FiberRoot[] {
  if (!hook.getFiberRoots) return [...((hook as Tracked)[ROOTS] ?? [])]
  const roots: FiberRoot[] = []
  for (const id of hook.renderers?.keys() ?? [])
    for (const root of hook.getFiberRoots(id)) roots.push(root as FiberRoot)
  return roots
}

/** The roots on screen: the host's own when it lists them, else the DevTools hook's. */
export function liveRoots(hook: DevToolsHook | undefined = devToolsHook()): FiberRoot[] {
  const own = activeHost()?.roots
  if (own) return own()
  return hook ? hookRoots(hook) : []
}
