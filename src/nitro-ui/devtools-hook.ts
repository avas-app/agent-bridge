import { installRootTracking } from '../runtime/commit-hook'

/**
 * NitroUI's dev server installs React Refresh's hook before the app bundle. A
 * bundle loaded without it gets a minimal one, so the renderer still reports commits.
 */
export function prepareDevToolsHook(): void {
  const scope = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }
  if (!scope.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
    const renderers = new Map<number, unknown>()
    scope.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers,
      inject(renderer: unknown) {
        const id = renderers.size + 1
        renderers.set(id, renderer)
        return id
      },
      onCommitFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onScheduleFiberRoot() {},
      checkDCE() {},
    }
  }
  installRootTracking()
}
