// The one wrapper on the DevTools hook's `onCommitFiberRoot`: it counts commits
// for settle() and, on hooks without `getFiberRoots`, records the roots.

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

export type CommitState = { commits: number; listeners: Set<() => void> }

// The state lives on the installed wrapper, so a Fast Refresh of this module
// finds the same counter instead of wrapping twice.
const STATE = Symbol.for('@avasapp/agent-bridge/commits')
// On the hook, so every wrapper and every bundled copy of this file sees the same roots.
const ROOTS = Symbol.for('@avasapp/agent-bridge/roots')

type Tracked = DevToolsHook & { [ROOTS]?: Set<FiberRoot> }

export const devToolsHook = () =>
  (globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: DevToolsHook })
    .__REACT_DEVTOOLS_GLOBAL_HOOK__

function record(hook: Tracked, root: unknown) {
  const r = root as
    | (FiberRoot & { current?: { memoizedState?: { element?: unknown } | null } })
    | null
    | undefined
  if (!r?.current) return
  const state = r.current.memoizedState
  const roots = (hook[ROOTS] ??= new Set())
  if (state && state.element === null) roots.delete(r)
  else roots.add(r)
}

export function installCommitHook(): CommitState | null {
  const hook = devToolsHook() as Tracked | undefined
  if (!hook) return null
  const current = hook.onCommitFiberRoot as
    | (((...args: unknown[]) => unknown) & { [STATE]?: CommitState })
    | undefined
  const existing = current?.[STATE]
  if (existing) return existing
  const state: CommitState = { commits: 0, listeners: new Set() }
  const wrapped = function (this: unknown, ...args: unknown[]) {
    state.commits += 1
    try {
      if (!hook.getFiberRoots) record(hook, args[1])
    } catch {
      // Tracking must never break React's commit.
    }
    for (const listener of state.listeners) {
      try {
        listener()
      } catch {
        // A listener must never break React's commit.
      }
    }
    return current?.apply(this, args)
  }
  Object.defineProperty(wrapped, STATE, { value: state })
  hook.onCommitFiberRoot = wrapped
  return state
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
