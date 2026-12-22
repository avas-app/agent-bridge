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
  /** Whether touches were sent; false when iOS moved the scroll view instead. Version 0.1.0 resolves to undefined. */
  swipe: (
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs: number,
    steps: number,
  ) => Promise<boolean | undefined>
}

type Proxy = { getHybridClass?: (name: string) => NativeGestures }

export const NATIVE_CLASS = 'agentbridge.AgentBridgeNitro'
export const PACKAGE = '@avasapp/agent-bridge-nitro'

let loaded: NativeGestures | null = null

/**
 * The native module when the app has it and is a debug build, else null. It is
 * found through Nitro's registry, so an app without the package still starts.
 * Only a hit is kept: the module may register after the first look.
 */
export function loadNative(): NativeGestures | null {
  if (loaded) return loaded
  try {
    const proxy = (globalThis as { NitroModulesProxy?: Proxy }).NitroModulesProxy
    const native = proxy?.getHybridClass?.(NATIVE_CLASS)
    if (native?.enabled) loaded = native
  } catch {
    // not registered: getHybridClass throws for an unknown class
  }
  return loaded
}
