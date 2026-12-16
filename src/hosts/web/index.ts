import { startBridge } from '../../core/core'
import { daemonTransport } from '../../core/transports/daemon-transport'
import type { AgentBridgeOptions } from '../../core/types'
import { useBridge } from '../../core/use-bridge'
import { createWebHost } from './host'

// Built on first use so importing this module needs no browser.
let webHost: ReturnType<typeof createWebHost> | undefined
const hostOf = () => (webHost ??= createWebHost(window))

const withDefaults = (options: AgentBridgeOptions): AgentBridgeOptions => ({
  ...options,
  transports: options.transports ?? [daemonTransport()],
})

/** Starts the bridge outside React. Returns a function that stops it. */
export function startAgentBridge(options: AgentBridgeOptions = {}): () => void {
  return startBridge({ ...withDefaults(options), host: options.host ?? hostOf() })
}

/**
 * Exposes `tools` to coding agents while mounted. Tools are read on every call,
 * so passing a fresh object each render is fine. Transports start once.
 */
export function useAgentBridge(options: AgentBridgeOptions = {}): void {
  useBridge(startBridge, withDefaults(options), hostOf)
}

export * from '../../core/public'
