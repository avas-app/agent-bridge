// Production build of the runtime entry. Imports nothing, so release bundles
// carry none of the bridge.
const inert = () => ({ name: 'noop', start: () => () => {} })

export const startAgentBridge = (): (() => void) => () => {}
export const useAgentBridge = (): void => {}
// Nothing runs in a release build, so nothing is guarded: hand the tools back.
export const requires =
  (_adapter: string, _check: () => boolean, _needs: string) =>
  <T>(tools: T): T =>
    tools
export const cdpTransport = inert
export const daemonTransport = inert
export const settle = (): Promise<{ commits: number; ms: number }> =>
  Promise.resolve({ commits: 0, ms: 0 })
export const onRestore = (): void => {}
export const createGate = (name: string) => ({
  name,
  closed: false,
  close: () => () => {},
  subscribe: () => () => {},
})
