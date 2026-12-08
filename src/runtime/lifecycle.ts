import type { Tools } from './types'

// A symbol, so it survives `{ ...tools }` without becoming part of the public tool shape.
export const ON_BRIDGE_START = Symbol.for('@avasapp/agent-bridge/on-bridge-start')

type Hooked = { [ON_BRIDGE_START]?: () => () => void }

/** Runs the start hooks among `tools` and returns what undoes them. */
export function startToolHooks(tools: () => Tools): () => void {
  const warn = (error: unknown) => console.warn('[agent-bridge] a tool hook failed', error)
  const stops: (() => void)[] = []
  try {
    for (const definition of Object.values(tools())) {
      try {
        const stop = (definition as Hooked)[ON_BRIDGE_START]?.()
        if (stop) stops.push(stop)
      } catch (error) {
        warn(error)
      }
    }
  } catch (error) {
    warn(error)
  }
  return () => {
    for (const stop of stops) {
      try {
        stop()
      } catch (error) {
        warn(error)
      }
    }
  }
}
