import type { DeviceInfo, LogEntry, ToolInfo } from '../../shared/protocol'
import type { TransportName } from './connection'
import { checkTimeoutMs, checkTransport } from '../flags'
import { callTimeout } from './call-timeout'
import { daemonAppName, daemonStatus } from './daemon'
import { listCdpTargets, metroHost } from './discover'
import { listExpoDevices } from './expo'
import { explainConnectError } from './metro-hint'
import { openConnection } from './open'

export type ConnectOptions = {
  /** Metro's host:port. Defaults to $AGENT_BRIDGE_METRO, then localhost:8081. */
  metro?: string
  /** Part of the app's name or device name, when more than one is connected. */
  device?: string
  /** "auto" tries a running `agent-bridge daemon`, then Expo's socket, then CDP. */
  transport?: 'auto' | TransportName
  /** Per-call timeout. Default 10 s; stretched when a call's own `timeoutMs` argument is longer. */
  timeoutMs?: number
}

export class AgentBridgeCallError extends Error {
  constructor(
    readonly tool: string,
    message: string,
    /** Errors the app attached to the failed reply. */
    readonly logs: LogEntry[] = [],
    /** Through a session: the app reloaded, so its pending restores are lost. */
    readonly notice?: string,
  ) {
    super(`${tool}: ${message}${notice ? `\nWarning: ${notice}` : ''}`)
    this.name = 'AgentBridgeCallError'
  }
}

/** `logs`: errors the app recorded since its previous reply. */
export type Timed<T> = {
  value: T
  ms: number
  appMs: number
  logs: LogEntry[]
  /** Through a session: the app reloaded since the previous call, so its restores are lost. */
  notice?: string
}

export type AgentBridge = {
  transport: TransportName
  device: DeviceInfo
  /** Calls a tool and returns its value; throws AgentBridgeCallError if the tool threw. */
  call: <T = unknown>(tool: string, ...args: unknown[]) => Promise<NoInfer<T>>
  /** Like `call`, plus the round trip and the time spent inside the app. */
  timed: <T = unknown>(
    tool: string,
    ...args: unknown[]
  ) => Promise<Timed<NoInfer<T>>>
  tools: () => ToolInfo[]
  close: () => void
}

export async function connect(
  options: ConnectOptions = {},
): Promise<AgentBridge> {
  const timeoutMs = checkTimeoutMs(options.timeoutMs ?? 10_000)
  if (options.transport !== undefined) checkTransport(options.transport)
  const conn = await openConnection(options).catch(async (error: unknown) => {
    throw await explainConnectError(error, metroHost(options.metro), options.device)
  })
  const timed = async <T>(
    tool: string,
    ...args: unknown[]
  ): Promise<Timed<T>> => {
    const t0 = performance.now()
    const result = await conn.call(tool, args, callTimeout(timeoutMs, tool, args))
    const ms = performance.now() - t0
    const logs = result.logs ?? []
    if (!result.ok) throw new AgentBridgeCallError(tool, result.error, logs)
    return { value: result.value as T, ms, appMs: result.ms, logs }
  }

  return {
    transport: conn.transport,
    device: conn.device,
    timed,
    call: async <T>(tool: string, ...args: unknown[]) =>
      (await timed<T>(tool, ...args)).value,
    tools: () => conn.device.tools,
    close: conn.close,
  }
}

export type ListedDevice = {
  transport: TransportName
  name: string
  deviceId?: string
  tools?: number
}

/** Apps on a running daemon, apps with the bridge on Expo's socket, then every React Native page Metro knows. */
export async function listDevices(
  options: Pick<ConnectOptions, 'metro'> = {},
): Promise<ListedDevice[]> {
  const metro = metroHost(options.metro)
  const [daemon, expo, cdp] = await Promise.all([
    daemonStatus(),
    listExpoDevices(metro).catch(() => []),
    listCdpTargets(metro).catch(() => []),
  ])
  return [
    ...(daemon?.apps ?? []).map((d) => ({
      transport: 'daemon' as const,
      name: daemonAppName(d),
      deviceId: d.deviceId,
      tools: d.tools.length,
    })),
    ...expo.map((d) => ({
      transport: 'expo' as const,
      name: d.name,
      deviceId: d.deviceId,
      tools: d.tools.length,
    })),
    ...cdp.map((t) => ({
      transport: 'cdp' as const,
      name: `${t.title}${t.deviceName ? ` [${t.deviceName}]` : ''}`,
    })),
  ]
}

export {
  type FlowApi,
  type FlowExpect,
  type FlowModule,
  type FlowResult,
  type FlowRun,
  type FlowScenario,
  type RunFlowOptions,
  runFlow,
  runFlows,
} from '../flows/flow'
export { type SessionConnectOptions, connectSession } from '../session/client'
export { type SessionState, listSessions } from '../session/state'
export type { DeviceInfo, LogEntry, Runtime, ToolInfo } from '../../shared/protocol'
export type { TransportName } from './connection'
