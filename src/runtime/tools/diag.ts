import { devToolsHook, installRootTracking } from '../commit-hook'
import {
  createDiag,
  discardRenders,
  type InspectQuery,
  recordingState,
  startRenders,
  type StopOptions,
  stopRenders,
  type TreeOptions,
} from '../diag'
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
    'diag.renders.start': {
      description: TOOL_DESCRIPTIONS['diag.renders.start'],
      maxArgs: 0,
      run: () => startRenders(),
    },
    'diag.renders.stop': {
      description: TOOL_DESCRIPTIONS['diag.renders.stop'],
      maxArgs: 1,
      run: (options?: StopOptions) => stopRenders(options),
    },
    'diag.restore': {
      description: TOOL_DESCRIPTIONS['diag.restore'],
      maxArgs: 0,
      run: () => discardRenders(),
      pending: (options) => {
        const state = recordingState()
        if (!state) return false
        return options?.detail ? { renders: state } : true
      },
    },
    'diag.tree': {
      description: TOOL_DESCRIPTIONS['diag.tree'],
      maxArgs: 1,
      run: (options?: TreeOptions) => diag.tree(options),
    },
  }
}
