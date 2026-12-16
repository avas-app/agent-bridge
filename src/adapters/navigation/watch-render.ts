import { onCommit, nextFrame } from '../../core/screen/settle'
import { liveRoots } from '../../core/commit-hook'

/** Watches for React rendering from now on. Says it did when there is no React to ask. */
export function watchRender(win: Window) {
  const roots = liveRoots()
  const before = roots.map((root) => root.current)
  let seen = false
  const off = onCommit(() => (seen = true))
  // A plain web build has no DevTools hook to count commits: a swapped tree or a changed DOM shows one.
  const Observer = (win as Window & typeof globalThis).MutationObserver
  const observer = Observer && win.document ? new Observer(() => (seen = true)) : undefined
  observer?.observe(win.document, { subtree: true, childList: true, attributes: true, characterData: true })
  const changed = () =>
    !roots.length ||
    seen ||
    !!observer?.takeRecords().length ||
    roots.some((root, i) => root.current !== before[i])

  return {
    async rendered(): Promise<boolean> {
      if (changed()) return true
      await nextFrame()
      return changed()
    },
    stop() {
      off()
      observer?.disconnect()
    },
  }
}
