import type { ToolFn, Tools } from './types'

// One warning per adapter for the whole process, however many tool objects it
// guards: an adapter rebuilt on every render still warns once.
const warned = new Set<string>()

const available = (check: () => boolean): boolean => {
  try {
    return check()
  } catch {
    // A check that reads a missing module throws; that means it is not here.
    return false
  }
}

/**
 * Guards an adapter's tools for an environment that may not have what they
 * need. `check` is asked on every call, so an adapter whose API arrives later
 * (a WebView mounting) comes on by itself.
 *
 * When `check` is false the first call warns once in the console
 * (`agent-bridge: <adapter> needs <needs>; its tools are off here`) and every
 * tool it wraps throws (`<tool> is not available here: needs <needs>`).
 *
 * Ask for the missing API, not the platform: react-native-web provides
 * `AppState` and `Linking`, so a device area that only needs those still works
 * there. Reused by web-only adapters the same way, and exported for apps.
 */
export function requires(
  adapter: string,
  check: () => boolean,
  needs: string,
): (tools: Tools) => Tools {
  const guard = <T extends ToolFn>(tool: string, run: T): T =>
    ((...args: unknown[]) => {
      if (!available(check)) {
        if (!warned.has(adapter)) {
          warned.add(adapter)
          console.warn(`agent-bridge: ${adapter} needs ${needs}; its tools are off here`)
        }
        throw new Error(`${tool} is not available here: needs ${needs}`)
      }
      return run(...args)
    }) as T

  return (tools) => {
    const out: Tools = {}
    for (const [name, definition] of Object.entries(tools))
      out[name] =
        typeof definition === 'function'
          ? guard(name, definition)
          : { ...definition, run: guard(name, definition.run) }
    return out
  }
}
