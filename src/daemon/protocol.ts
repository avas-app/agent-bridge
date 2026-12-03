// Newline-delimited JSON between `agent-bridge daemon` and the CLI or MCP server on its unix socket.
import type { AppPin } from '../client/connection'
import { socketPath, stateDir } from '../client/session/state'
import type { CallMessage, DeviceInfo, ResultMessage, ToolInfo } from '../shared/protocol'

export type DaemonRequest = { id: number } & (
  | {
      op: 'list'
      /** With `waitMs`: if no app matches but one did before, wait that long for it to come back. */
      pin?: AppPin
      waitMs?: number
    }
  | { op: 'attach'; deviceId: string }
  | { op: 'call'; call: CallMessage }
  /** The client gave up on the `call` it sent with id `request`. Not answered. */
  | { op: 'cancel'; request: number }
)

export type DaemonResponse = {
  id: number
  error?: string
  apps?: DeviceInfo[]
  /** With `pin`: deviceIds that match its name but ran beside its install, so are another app. */
  rivals?: string[]
  /** Where apps connect, with `apps`. */
  listening?: string
  device?: DeviceInfo
  result?: ResultMessage
}

/** Sent to a client about the app it attached to. */
export type DaemonPush =
  | { push: 'gone'; reason: string }
  | { push: 'event'; name: string; data?: unknown }
  | { push: 'tools'; tools: ToolInfo[] }

/** `@` can't be in a session name, so this never collides with a session's socket. */
export const daemonSocket = (dir = stateDir()) => socketPath('apps@daemon', dir)

export const matchesPin = (device: DeviceInfo, pin: AppPin) =>
  device.name === pin.name &&
  device.platform === pin.platform &&
  (pin.runtime === undefined || device.runtime === pin.runtime)
