// What every host's entry exports besides its own startAgentBridge and useAgentBridge.
import { RUNTIME_MARKER } from '../shared/protocol'
import { cdpTransport } from './cdp-transport'
import { createGate } from './gate'
import { settle } from './screen/settle'
import { onRestore } from './undo'

// Exported so the marker survives minification in every non-release bundle.
export { cdpTransport, RUNTIME_MARKER }
export { daemonTransport, type DaemonTransportOptions } from './daemon-transport'
// For app side effects a scenario must hold off, e.g. a realtime connection.
export { createGate }
export type { Gate } from './gate'
export type { OptionsSchema } from './options-schema'
// For custom tools that change what's on screen: await settle() before
// returning so the agent's next check sees the render.
export { settle }
// For custom tools that change something bridge.restore doesn't know about:
// register how to put it back.
export { onRestore }
export type { Host, ScreenAdapter } from './host'
export type { SettleResult } from './screen/settle'
export type { ScreenElement, Target } from './screen'
export type {
  AgentBridgeOptions,
  Scenario,
  ScenarioContext,
  Scenarios,
  ToolDefinition,
  ToolFn,
  Tools,
  Transport,
} from './types'
export type {
  CallMessage,
  DeviceInfo,
  LogEntry,
  ResultMessage,
  Runtime,
  ToolInfo,
} from '../shared/protocol'
