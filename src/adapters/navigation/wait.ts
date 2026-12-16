// How every router adapter waits for a navigation to land.
import { settle as settleScreen } from '../../core/screen/settle'

/** Calls `done` when the route changes; returns an unsubscribe. */
export type Subscribe = (done: () => void) => (() => void) | void

/**
 * Runs `go` and resolves at the next change `subscribe` announces, or, with
 * `awaitResult`, when a promise `go` returned resolves. Gives up waiting after
 * `ms`, or after a tick when there is nothing to subscribe to.
 */
export function waitForChange(
  go: () => unknown,
  subscribe: Subscribe | undefined,
  ms: number,
  awaitResult = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let off: (() => void) | void
    const stop = () => {
      off?.()
      clearTimeout(timer)
    }
    const done = () => {
      stop()
      resolve()
    }
    const fail = (error: unknown) => {
      stop()
      reject(error)
    }
    const timer = setTimeout(done, subscribe ? ms : 0)
    off = subscribe?.(done)
    try {
      const result = go()
      if (awaitResult && typeof (result as PromiseLike<unknown> | undefined)?.then === 'function')
        (result as PromiseLike<unknown>).then(done, fail)
    } catch (error) {
      fail(error)
    }
  })
}

/** `waitForChange`, then until React has rendered the new screen. */
export async function navigated(
  go: () => unknown,
  subscribe: Subscribe | undefined,
  ms: number,
  awaitResult?: boolean,
): Promise<void> {
  await waitForChange(go, subscribe, ms, awaitResult)
  await settleScreen()
}
