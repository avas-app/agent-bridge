import { activeHost, requireHost } from './host'
import type { LogCapture } from './logs'
import { appTools } from './tools/app'
import { bridgeTools } from './tools/bridge'
import { diagTools } from './tools/diag'
import { logTools } from './tools/logs'
import { restoreTools } from './tools/restore'
import { scenarioTools } from './tools/scenario'
import { screenTools } from './tools/screen'
import { captureTools } from './tools/screen-capture'
import type { Scenarios, Tools } from './types'

// Each area of built-in tools lives in its own file under ./tools.
// `getTools` returns every tool the app exposes, built-ins included.
export function builtinTools(
  listTools: () => unknown,
  getTools: () => Tools,
  logs: LogCapture,
  getScenarios?: () => Scenarios,
): Tools {
  const all: Tools = {
    ...bridgeTools(listTools),
    ...appTools(() => requireHost().reload(), getTools),
    ...logTools(logs),
    ...restoreTools(getTools),
    ...screenTools(),
    ...diagTools(),
    ...activeHost()?.tools?.(),
    ...captureTools(() => activeHost()?.viewShot?.()),
    // Only when the app defines scenarios, so `tools` doesn't list empty ones.
    ...(getScenarios && scenarioTools(getScenarios, getTools)),
  }
  const omit = activeHost()?.omitTools
  if (!omit) return all
  return Object.fromEntries(Object.entries(all).filter(([name]) => !omit(name)))
}
