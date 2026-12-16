import { startBridge } from './core'
import { rnHost } from '../hosts/react-native/host'
import type { AgentBridgeOptions } from './types'
import { useBridge } from './use-bridge'

/** Starts the bridge outside React. Returns a function that stops it. */
export function startAgentBridge(options: AgentBridgeOptions = {}): () => void {
  return startBridge({ ...options, host: options.host ?? rnHost })
}

/**
 * Exposes `tools` to coding agents while mounted. Tools are read on every call,
 * so passing a fresh object each render is fine. Transports start once.
 */
export function useAgentBridge(options: AgentBridgeOptions = {}): void {
  useBridge(startBridge, options, () => rnHost)
}

export * from './public'
// Exported so the marker survives minification in a CommonJS bundle; the web entry's ESM keeps it through startBridge.
export { RUNTIME_MARKER } from '../shared/protocol'
