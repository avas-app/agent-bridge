import type { ToolFn, Tools } from './types'

// One warning per adapter for the whole process, however many tool objects it
// guards: an adapter rebuilt on every render still warns once.
const warned = new Set<string>()

/** Forgets what has been warned about. For tests. */
export const resetRequires = (): void => warned.clear()

/**
 * Guards an adapter's tools for an environment that may not have what they
 * need. `check` is asked when the tools are built and on every call, so an
 * adapter whose API arrives later comes on by itself.
 *
 * When `check` is false or throws, it warns once in the console
 * (`agent-bridge: <adapter> needs <needs>; its tools are off here`) and every
 * tool it wraps throws (`<tool> is not available here: needs <needs>`).
 * `*.restore` tools are left alone: there is nothing to refuse, and
 * `bridge.restore` must not report an error for an area that is off.
 *
 * Ask for the missing API, not the platform: react-native-web provides
 * `AppState` and `Linking`, so a device area that only needs those still works
 * there.
 */
export function requires(
  adapter: string,
  check: () => boolean,
  needs: string,
  checkOnBuild = true,
): <T extends Tools>(tools: T) => T {
  const available = (): boolean => {
    let why = ''
    try {
      if (check()) return true
    } catch (error) {
      why = ` (${error instanceof Error ? error.message : String(error)})`
    }
    const key = `${adapter}:${needs}`
    if (!warned.has(key)) {
      warned.add(key)
      console.warn(`agent-bridge: ${adapter} needs ${needs}; its tools are off here${why}`)
    }
    return false
  }

  const guard = (tool: string, run: ToolFn): ToolFn =>
    // A tool may carry hooks as properties (ON_BRIDGE_START); keep them.
    Object.assign((...args: unknown[]) => {
      if (!available()) throw new Error(`${tool} is not available here: needs ${needs}`)
      return run(...args)
    }, run)

  return <T extends Tools>(tools: T): T => {
    if (checkOnBuild) available()
    const out: Tools = {}
    for (const [name, definition] of Object.entries(tools))
      out[name] = name.endsWith('.restore')
        ? definition
        : typeof definition === 'function'
          ? guard(name, definition)
          : { ...definition, run: guard(name, definition.run) }
    return out as T
  }
}
