import type { Tools } from './types'

// A symbol, so it survives `{ ...tools }` without becoming part of the public tool shape.
export const ON_BRIDGE_START = Symbol.for('@avasapp/agent-bridge/on-bridge-start')

type Hook = () => () => void
type Hooked = { [ON_BRIDGE_START]?: Hook }

const warn = (error: unknown) => console.warn('[agent-bridge] a tool hook failed', error)

function runAll(stops: (() => void)[]) {
  for (const stop of stops.splice(0)) {
    try {
      stop()
    } catch (error) {
      warn(error)
    }
  }
}

// On globalThis, so every bundled copy of an entry sees the same running bridges.
const RUNNING = Symbol.for('@avasapp/agent-bridge/running-bridges')
const running = () =>
  ((globalThis as { [RUNNING]?: { count: number; late: (() => void)[] } })[RUNNING] ??= { count: 0, late: [] })

/** Starts `hook` now if a bridge is running, until the last one stops. False if none is. */
export function startWhileRunning(hook: Hook): boolean {
  if (!running().count) return false
  running().late.push(hook())
  return true
}

/** Runs the start hooks among `tools` and returns what undoes them. */
export function startToolHooks(tools: () => Tools): () => void {
  const stops: (() => void)[] = []
  running().count++
  try {
    const hooks = new Set(Object.values(tools()).map((definition) => (definition as Hooked)[ON_BRIDGE_START]))
    for (const hook of hooks) {
      try {
        if (hook) stops.push(hook())
      } catch (error) {
        warn(error)
      }
    }
  } catch (error) {
    warn(error)
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    runAll(stops)
    if (!--running().count) runAll(running().late)
  }
}
