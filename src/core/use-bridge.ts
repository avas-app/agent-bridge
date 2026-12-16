// Apart from core.ts, and given `start` rather than importing it, so a bundle that only
// starts the bridge never imports react.
import { useEffect, useRef } from 'react'

import type { startBridge } from './core'
import type { Host } from './host'
import type { AgentBridgeOptions } from './types'

/** `useAgentBridge` for the entry whose host `defaultHost` returns; called only in the effect, so server rendering never builds it. */
export function useBridge(start: typeof startBridge, options: AgentBridgeOptions, defaultHost: () => Host): void {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })
  useEffect(() => {
    const { transports, name, host } = latest.current
    return start({
      name,
      transports,
      host: host ?? defaultHost(),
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
