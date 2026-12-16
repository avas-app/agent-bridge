import { WebSocket } from 'nitro-networking'
import { Platform } from 'nitro-ui-core'
import { DevBundles } from 'nitro-ui-dev'
import { Application } from 'nitro-ui-renderer/hybrids'

import { startBridge } from '../../core/core'
import { daemonTransport } from '../../core/transports/daemon-transport'
import type { AgentBridgeOptions } from '../../core/types'
import { useBridge } from '../../core/use-bridge'
import { prepareDevToolsHook } from './devtools-hook'
import { createNitroHost } from './host'
import { loadNative } from './native'

// At import, so it is in place before NitroUI's renderer first commits.
prepareDevToolsHook()

const nitroHost = createNitroHost({ Platform, DevBundles, Application, WebSocket }, loadNative)

const withDefaults = (options: AgentBridgeOptions): AgentBridgeOptions => ({
  ...options,
  transports: options.transports ?? [daemonTransport()],
})

/** Starts the bridge outside React. Returns a function that stops it. */
export function startAgentBridge(options: AgentBridgeOptions = {}): () => void {
  return startBridge({ ...withDefaults(options), host: options.host ?? nitroHost })
}

/**
 * Exposes `tools` to coding agents while mounted. Tools are read on every call,
 * so passing a fresh object each render is fine. Transports start once.
 */
export function useAgentBridge(options: AgentBridgeOptions = {}): void {
  useBridge(startBridge, withDefaults(options), () => nitroHost)
}

export * from '../../core/public'
// Exported so the marker survives minification in a CommonJS bundle.
export { RUNTIME_MARKER } from '../../shared/protocol'
