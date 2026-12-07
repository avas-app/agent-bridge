import { devToolsHook, installRootTracking } from '../commit-hook'
import { createDiag, type InspectQuery, type TreeOptions } from '../diag'
import { fiberRoots } from '../find-text-core'
import { requireHost } from '../host'
import type { Tools } from '../types'
import { TOOL_DESCRIPTIONS } from './descriptions'

export function diagTools(): Tools {
  const diag = createDiag({
    roots: () => {
      installRootTracking()
      return fiberRoots(devToolsHook())
    },
    window: () => requireHost().window(),
  })
  return {
    'diag.inspect': {
      description: TOOL_DESCRIPTIONS['diag.inspect'],
      maxArgs: 1,
      run: (query: InspectQuery) => diag.inspect(query),
    },
    'diag.tree': {
      description: TOOL_DESCRIPTIONS['diag.tree'],
      maxArgs: 1,
      run: (options?: TreeOptions) => diag.tree(options),
    },
  }
}
