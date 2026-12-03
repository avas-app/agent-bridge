import { devToolsHook, hookRoots } from '../runtime/commit-hook'
import type { Fiber } from '../runtime/find-text-core'
import type { Host } from '../runtime/host'
import { TOOL_DESCRIPTIONS } from '../runtime/tools/descriptions'
import type { Tools } from '../runtime/types'
import { nitroScreen } from './screen'
import { type NitroSocket, standardSocket } from './socket'

type Frame = { x: number; y: number; width: number; height: number }

/** The NitroUI modules the host reads, passed in so it runs without them. */
export type NitroModules = {
  Platform: { OS: string }
  DevBundles: {
    getServerURL: () => string
    openAfterRestart: (serverURL: string, useSavedBundle: boolean) => void
  }
  Application: { reloadRuntime: () => void }
  WebSocket: new (url: string) => NitroSocket
}

function unsupported(name: string): Tools[string] {
  const original = (TOOL_DESCRIPTIONS as Record<string, string>)[name]
  return {
    description: original ? `Not supported on NitroUI yet: ${original}` : 'Not supported on NitroUI yet.',
    run: () => {
      throw new Error(`${name} is not supported on NitroUI yet; use agent-device`)
    },
  }
}

export function createNitroHost(nitro: NitroModules): Host {
  const serverURL = () => {
    try {
      return nitro.DevBundles.getServerURL() || null
    } catch {
      return null
    }
  }
  let warned = false
  return {
    get platform() {
      return nitro.Platform.OS
    },
    runtime: 'nitroui',
    window() {
      const hook = devToolsHook()
      const roots = hook ? hookRoots(hook) : []
      if (!roots.length && !warned) {
        warned = true
        console.warn(
          'agent-bridge has not seen a NitroUI root: import @avasapp/agent-bridge/nitro-ui before renderRoot (see "Import order" in docs/nitro-ui.md)',
        )
      }
      for (const root of roots) {
        const view = (root as { containerInfo?: { rootView?: { getFrame?: () => Frame } } })
          .containerInfo?.rootView
        const frame = view?.getFrame?.()
        if (frame && frame.width > 0) return { width: frame.width, height: frame.height }
      }
      return { width: 0, height: 0 }
    },
    measure(fiber: Fiber) {
      const view = fiber.stateNode as { getFrameInWindow?: () => Frame } | null
      const frame = view?.getFrameInWindow?.()
      return frame ? { x: frame.x, y: frame.y, width: frame.width, height: frame.height } : null
    },
    reload() {
      const url = serverURL()
      // Without this the new runtime opens the server picker.
      if (url) nitro.DevBundles.openAfterRestart(url, false)
      nitro.Application.reloadRuntime()
    },
    devServerHost: () => serverURL()?.replace(/^[a-z]+:\/\//i, '').split('/')[0] || null,
    webSocket: standardSocket(nitro.WebSocket),
    screen: nitroScreen,
    tools: () => ({
      'screen.scroll': unsupported('screen.scroll'),
      'screen.swipe': unsupported('screen.swipe'),
      'screen.pan': unsupported('screen.pan'),
    }),
  }
}
