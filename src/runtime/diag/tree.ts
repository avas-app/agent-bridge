import {
  componentKey,
  componentName,
  type DiagFiber,
  fiberId,
  findFiber,
  isComposite,
  isHost,
  SKIP,
  STOP,
  walkFibers,
} from './fiber'

export type TreeOptions = {
  /** A component id: only it and what is under it. */
  root?: number
  /** Levels below the top to list; 0 is the top only. */
  depth?: number
  /** Case-insensitive part of the component name. */
  name?: string
  /** Also list host views. */
  hosts?: boolean
  cursor?: string
  limit?: number
}

export type TreeNode = {
  id: number
  name: string
  key: string | null
  /** Levels below the top of what was asked for. */
  depth: number
  /** Direct children of the same sort, whether or not they are listed. */
  children: number
}

export type TreeResult = { nodes: TreeNode[]; nextCursor?: string }

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

const TREE_KEYS = ['root', 'depth', 'name', 'hosts', 'cursor', 'limit']

export const unknownComponent = (id: number) =>
  new Error(`No mounted component has id ${id}: it may have unmounted. Run diag.tree again`)

function whole(value: unknown, what: string, min: number): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || (value as number) < min)
    throw new Error(`diag.tree ${what} is a whole number from ${min}; got ${JSON.stringify(value)}`)
  return value as number
}

export function componentTree(roots: DiagFiber[], options: TreeOptions = {}): TreeResult {
  const unknown = Object.keys(options).filter((k) => !TREE_KEYS.includes(k))
  if (unknown.length)
    throw new Error(`Unknown diag.tree option ${unknown.join(', ')}. Valid: ${TREE_KEYS.join(', ')}`)
  const { root, name, hosts, cursor } = options
  const depth = whole(options.depth, 'depth', 0)
  const limit = Math.min(whole(options.limit, 'limit', 1) ?? DEFAULT_LIMIT, MAX_LIMIT)
  if (cursor !== undefined && !/^\d+$/.test(String(cursor)))
    throw new Error(`diag.tree cursor is the nextCursor of an earlier reply; got ${JSON.stringify(cursor)}`)
  const start = Number(cursor ?? 0)

  let from = roots
  if (root !== undefined) {
    const fiber = findFiber(roots, root)
    if (!fiber) throw unknownComponent(root)
    from = [fiber]
  }

  const listed = (f: DiagFiber) => isComposite(f) || (!!hosts && isHost(f))
  const childCount = (f: DiagFiber) => {
    let count = 0
    for (let c = f.child; c; c = c.sibling)
      walkFibers([c], 0, (below) => {
        if (!listed(below)) return 0
        count++
        return SKIP
      })
    return count
  }

  const wanted = name?.toLowerCase()
  const nodes: TreeNode[] = []
  let seen = 0
  let more = false as boolean
  // `level` is the depth a listed fiber here would have.
  walkFibers(from, 0, (fiber, level) => {
    if (!listed(fiber)) return level
    if (wanted === undefined || componentName(fiber).toLowerCase().includes(wanted)) {
      if (nodes.length === limit) {
        more = true
        return STOP
      }
      if (seen++ >= start)
        nodes.push({
          id: fiberId(fiber),
          name: componentName(fiber),
          key: componentKey(fiber),
          depth: level,
          children: childCount(fiber),
        })
    }
    return depth !== undefined && level >= depth ? SKIP : level + 1
  })
  return { nodes, ...(more && { nextCursor: String(start + limit) }) }
}
