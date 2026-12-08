// The bridge without a platform: must never import react-native.
import { useEffect, useRef } from 'react'

import { type DeviceInfo, PROTOCOL_VERSION } from '../shared/protocol'
import { builtinTools } from './builtin-tools'
import { cdpTransport } from './cdp-transport'
import { installRootTracking } from './commit-hook'
import { type Host, setHost } from './host'
import { startToolHooks } from './lifecycle'
import { loadId } from './load-id'
import { startLogCapture } from './logs'
import { createRegistry } from './registry'
import type { AgentBridgeOptions, Tools, TransportContext } from './types'

// Before the app's first render, which is the only commit of a screen that never updates.
installRootTracking()

const randomId = () => Math.random().toString(36).slice(2, 10)

// On globalThis, so Fast Refresh and the other entries' copies keep it; a JS reload makes a new one.
const INSTALL = Symbol.for('@avasapp/agent-bridge/install-id')
const installId = () =>
  ((globalThis as { [INSTALL]?: string })[INSTALL] ??= randomId() + randomId())

export function startBridge(
  options: AgentBridgeOptions & { host: Host },
): () => void {
  const { host } = options
  setHost(host)
  installRootTracking()
  const deviceId = randomId()
  const userTools = (): Tools =>
    typeof options.tools === 'function'
      ? options.tools()
      : (options.tools ?? {})
  const { scenarios } = options
  const getScenarios = scenarios
    ? () => (typeof scenarios === 'function' ? scenarios() : scenarios)
    : undefined
  const logs = startLogCapture()
  const allTools = (): Tools => ({
    ...builtinTools(() => registry.list(), allTools, logs.capture, getScenarios),
    ...userTools(),
  })
  const registry = createRegistry(allTools, logs.capture, loadId)
  const info = (): DeviceInfo => ({
    deviceId,
    installId: installId(),
    name: options.name ?? host.platform,
    platform: host.platform,
    runtime: host.runtime,
    protocol: PROTOCOL_VERSION,
    loadId,
    tools: registry.list(),
  })
  const context: TransportContext = {
    info,
    devServerHost: () => host.devServerHost?.(),
    webSocket: host.webSocket,
    dispatch: (call) => registry.dispatch(call, deviceId),
  }
  const stopHooks = startToolHooks(userTools)
  const stops = (options.transports ?? [cdpTransport()]).map((t) =>
    t.start(context),
  )
  return () => {
    for (const stop of stops) stop()
    logs.stop()
    stopHooks()
  }
}

/** `useAgentBridge` for the entry whose host is `defaultHost`. */
export function useBridge(options: AgentBridgeOptions, defaultHost: Host): void {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })
  useEffect(() => {
    const { transports, name, host } = latest.current
    return startBridge({
      name,
      transports,
      host: host ?? defaultHost,
      tools: () => {
        const { tools } = latest.current
        return typeof tools === 'function' ? tools() : (tools ?? {})
      },
      // Decided at mount: scenario.* tools are there or not for the bridge's life.
      scenarios: latest.current.scenarios
        ? () => {
            const { scenarios } = latest.current
            return typeof scenarios === 'function' ? scenarios() : (scenarios ?? {})
          }
        : undefined,
    })
  }, [])
}
