import type { LogEntry } from '../shared/protocol'

export class AgentBridgeCallError extends Error {
  constructor(
    readonly tool: string,
    message: string,
    /** Errors the app attached to the failed reply. */
    readonly logs: LogEntry[] = [],
    /** Through a session: the app reloaded, so its pending restores are lost. */
    readonly notice?: string,
  ) {
    super(`${tool}: ${message}${notice ? `\nWarning: ${notice}` : ''}`)
    this.name = 'AgentBridgeCallError'
  }
}
