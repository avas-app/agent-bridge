// The diag tools' logic, given a way to read the fiber roots and the window
// size. tools/diag.ts wires it up. No react-native imports.
import type { Fiber } from '../find-text-core'
import type { Window } from '../screen/elements'
import type { DiagFiber } from './fiber'
import { type InspectQuery, inspectComponent } from './inspect'
import { componentTree, type TreeOptions } from './tree'

export { componentKey, componentName, type DiagFiber, fiberId, findFiber, isComposite, peekFiberId, SKIP, STOP, walkFibers } from './fiber'
export type { Inspection, InspectQuery } from './inspect'
export { discardRenders, recordingState, startRenders, stopRenders } from './renders'
export type { ComponentRenders, RenderBudget, RenderReason, RenderSummary, SlowCommit, StopOptions } from './renders'
export type { TreeOptions, TreeResult } from './tree'

export function createDiag(env: { roots: () => Fiber[]; window: () => Window }) {
  const roots = () => env.roots() as unknown as DiagFiber[]
  return {
    tree: (options?: TreeOptions) => componentTree(roots(), options),
    inspect: (query: InspectQuery) => inspectComponent(roots(), env.window, query),
  }
}
