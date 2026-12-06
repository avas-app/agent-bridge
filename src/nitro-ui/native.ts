/** What `@avasapp/agent-bridge-nitro` offers: a scroll view found from a window point, and touches. */
export type ScrollState = {
  offsetX: number
  offsetY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export type NativeGestures = {
  enabled: boolean
  scrollState: (x: number, y: number) => ScrollState
  scrollTo: (x: number, y: number, offsetX: number, offsetY: number, animated: boolean) => ScrollState
  swipe: (
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs: number,
    steps: number,
  ) => Promise<void>
}

type Proxy = {
  hasHybridClass?: (name: string) => boolean
  getHybridClass?: (name: string) => NativeGestures
}

export const NATIVE_CLASS = 'agentbridge.AgentBridgeNitro'
export const PACKAGE = '@avasapp/agent-bridge-nitro'

let loaded: NativeGestures | null | undefined

/**
 * The native module when the app has it and is a debug build, else null. It is
 * found through Nitro's registry, so an app without the package still starts.
 */
export function loadNative(): NativeGestures | null {
  if (loaded !== undefined) return loaded
  try {
    const proxy = (globalThis as { NitroModulesProxy?: Proxy }).NitroModulesProxy
    const native = proxy?.hasHybridClass?.(NATIVE_CLASS) ? proxy.getHybridClass?.(NATIVE_CLASS) : undefined
    loaded = native?.enabled ? native : null
  } catch {
    loaded = null
  }
  return loaded
}
