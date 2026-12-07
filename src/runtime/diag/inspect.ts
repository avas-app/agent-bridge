import type { Fiber } from '../find-text-core'
import { collectElements, type Window } from '../screen/elements'
import { resolveTarget, showTarget, type Target } from '../screen/targets'
import {
  CLASS,
  componentKey,
  componentName,
  type DiagFiber,
  fiberId,
  findFiber,
  hasHooks,
  isComposite,
} from './fiber'
import { type HookInfo, hooksOf } from './hooks'
import { unknownComponent } from './tree'
import { serializer } from './values'

export type InspectQuery = { id?: number; target?: Target }

export type ComponentRef = { id: number; name: string }

export type Inspection = ComponentRef & {
  key: string | null
  /** The components around it, nearest first. */
  owners: ComponentRef[]
  props: unknown
  /** Class components only. */
  state?: unknown
  /** Function components only, in call order. */
  hooks?: HookInfo[]
}

const MAX_OWNERS = 30

const USAGE = 'diag.inspect takes {id} (from diag.tree) or {target} (a screen selector)'

function ownersOf(fiber: DiagFiber): ComponentRef[] {
  const owners: ComponentRef[] = []
  for (let f = fiber.return; f && owners.length < MAX_OWNERS; f = f.return)
    if (isComposite(f)) owners.push({ id: fiberId(f), name: componentName(f) })
  return owners
}

/** The id of the component that renders what a screen selector matches. */
function idAt(roots: DiagFiber[], window: Window, target: Target): number {
  const found = collectElements(roots as unknown as Fiber[], window)
  // Reading needs no scrolling, so a rendered match off screen counts.
  const match = resolveTarget(found, target, undefined, { offscreen: true })
  let f: DiagFiber | null = match.fiber as unknown as DiagFiber
  while (f && !isComposite(f)) f = f.return
  if (!f) throw new Error(`No component renders ${showTarget(target)}: it is a bare host view`)
  return fiberId(f)
}

export function inspectComponent(
  roots: DiagFiber[],
  window: () => Window,
  query: InspectQuery,
): Inspection {
  if (!query || typeof query !== 'object') throw new Error(USAGE)
  const keys = Object.keys(query)
  if (keys.length !== 1 || (keys[0] !== 'id' && keys[0] !== 'target')) throw new Error(USAGE)
  const id = query.target !== undefined ? idAt(roots, window(), query.target) : query.id
  if (typeof id !== 'number') throw new Error(USAGE)
  const fiber = findFiber(roots, id)
  if (!fiber) throw unknownComponent(id)
  return {
    id,
    name: componentName(fiber),
    key: componentKey(fiber),
    owners: ownersOf(fiber),
    props: serializer()(fiber.memoizedProps),
    ...(fiber.tag === CLASS && { state: serializer()(fiber.memoizedState) }),
    ...(hasHooks(fiber) && { hooks: hooksOf(fiber) }),
  }
}
