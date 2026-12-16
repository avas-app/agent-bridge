// Knows when React has committed what a tool caused. It counts commits through
// the DevTools hook and reads each root's pending lanes to see whether an update
// is still queued.
import { installCommitHook, liveRoots } from '../commit-hook'
import { activeHost } from '../host'

export type SettleResult = { commits: number; ms: number }

// Sync, input, default and transition lanes: work that renders soon. Retry,
// idle and offscreen lanes can stay pending indefinitely.
const UPDATE_LANES = (1 << 22) - 1

const now = () => performance.now()

/** Calls `listener` after every React commit. Returns an unsubscribe. */
export function onCommit(listener: () => void): () => void {
  const state = installCommitHook()
  state?.listeners.add(listener)
  return () => state?.listeners.delete(listener)
}

/** True while any root has an update queued that React hasn't committed. */
function busy(): boolean {
  return liveRoots().some(
    ({ pendingLanes, suspendedLanes }) =>
      typeof pendingLanes === 'number' &&
      (pendingLanes & ~(suspendedLanes ?? 0) & UPDATE_LANES) !== 0,
  )
}

export const nextFrame = () =>
  new Promise<void>((resolve) => {
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => unknown })
      .requestAnimationFrame
    // A hidden browser tab runs no frames.
    const hidden = (globalThis as { document?: { hidden?: boolean } }).document?.hidden === true
    if (raf && !hidden) raf(() => resolve())
    else setTimeout(resolve, 16)
  })

/**
 * Resolves once React has committed the renders queued so far: after a tick
 * (TanStack Query notifies on a timeout), then until a frame passes with no
 * commit and nothing queued. Returns right away when nothing was queued, and
 * gives up after `maxMs` (default 500).
 */
export async function settle(
  options: { maxMs?: number } = {},
): Promise<SettleResult> {
  const maxMs = options.maxMs ?? 500
  const t0 = now()
  const state = installCommitHook()
  const start = state?.commits ?? 0
  const result = (): SettleResult => ({
    commits: (state?.commits ?? 0) - start,
    ms: Math.round((now() - t0) * 100) / 100,
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  if (!state) {
    // No DevTools hook, so no commit counter: a host that lists its own roots can still see queued updates.
    if (activeHost()?.roots) while (busy() && now() - t0 < maxMs) await nextFrame()
    return result()
  }
  let seen = state.commits
  if (seen === start && !busy()) return result()
  while (now() - t0 < maxMs) {
    await nextFrame()
    if (state.commits === seen && !busy()) break
    seen = state.commits
  }
  return result()
}
