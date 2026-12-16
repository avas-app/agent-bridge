import { devToolsHook, type FiberRoot, hookRoots } from '../../core/commit-hook'

const CONTAINER = '__reactContainer$'
const LEGACY = '_reactRootContainer'

type Marked = Record<string, unknown>

function rootOf(node: Marked, key: string): FiberRoot | null {
  const value = node[key] as { stateNode?: unknown; _internalRoot?: unknown } | null | undefined
  // createRoot marks the container with its HostRoot fiber; the legacy render() holds the root itself.
  const root = (key === LEGACY ? value?._internalRoot : value?.stateNode) as FiberRoot | undefined
  return root && typeof root === 'object' && root.current ? root : null
}

// Containers seen so far. The whole page is scanned again only when none is left or a second has passed,
// so settle's per-frame checks stay cheap on a large DOM.
const known = new Set<Marked>()
let scannedAt = Number.NEGATIVE_INFINITY
const RESCAN_MS = 1000

function collect(node: Marked, found: Set<FiberRoot>): boolean {
  let any = false
  for (const key of Object.keys(node)) {
    if (!key.startsWith(CONTAINER) && key !== LEGACY) continue
    const root = rootOf(node, key)
    if (root) {
      found.add(root)
      any = true
    }
  }
  return any
}

/**
 * Finds React roots the way React marks them on their container elements, so a
 * page needs no DevTools hook (plain esbuild or Vite builds have none).
 */
export function domRoots(doc: Document | undefined): FiberRoot[] {
  if (!doc) return []
  const found = new Set<FiberRoot>()
  for (const node of known) {
    const attached = node === (doc as unknown) || (node as unknown as Node).isConnected
    if (!attached || !collect(node, found)) known.delete(node)
  }
  const t = performance.now()
  if (!found.size || t - scannedAt > RESCAN_MS) {
    scannedAt = t
    for (const node of [doc, ...Array.from(doc.querySelectorAll('*'))] as unknown as Marked[])
      if (collect(node, found)) known.add(node)
  }
  return [...found]
}

/** Roots found in the page, plus any the DevTools hook knows. */
export function webRoots(): FiberRoot[] {
  const hook = devToolsHook()
  const doc = (globalThis as { document?: Document }).document
  return [...new Set([...domRoots(doc), ...(hook ? hookRoots(hook) : [])])]
}
