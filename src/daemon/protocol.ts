// Newline-delimited JSON between `agent-bridge daemon` and the CLI or MCP server on its unix socket.
import type { AppPin, TransportName } from '../client/connection'
import type { SessionRequest, SessionResponse } from '../client/session/protocol'
import { type SessionState, socketPath, stateDir } from '../client/session/state'
import type { CallMessage, DeviceInfo, ToolInfo } from '../shared/protocol'

/** 1 had list, attach, call and cancel and announced no version; 2 adds sessions. */
export const DAEMON_PROTOCOL = 2

/** Sent with every `list` reply. A reply without it is from an older daemon. */
export type DaemonInfo = {
  protocol: number
  version: string
  pid: number
  /** Started with --token, which a replacement would need too. */
  token: boolean
}

/** `client`: stops when the last socket using it closes. `named`: lives until stopped or idle. */
export type SessionOwner = 'client' | 'named'

/** Nothing here is read from the daemon's environment, so send what the client's says. */
export type SessionOpenOptions = {
  /** Default localhost:8081. */
  metro?: string
  device?: string
  transport?: 'auto' | TransportName
  /** Default 15 minutes for `named`, never for `client`. */
  idleMs?: number
  /** `client`: skip bridge.restore when the session stops on its own. */
  keep?: boolean
  timeoutMs?: number
  healthMs?: number
  reloadWaitMs?: number
  attemptMs?: number
  adoptRetryMs?: number
  adoptTimeoutMs?: number
  pingMs?: number
  discoveryMs?: number
}

export type SessionOp =
  | {
      op: 'session.open'
      name?: string
      /** Absolute path: dials are saved there and the hook runs there. */
      project: string
      owner: SessionOwner
      options?: SessionOpenOptions
      /** The activity hook, with the environment it runs in. */
      hook?: { command: string; env: Record<string, string> }
    }
  | ({ op: 'session.call'; session: string; tool: string } & Pick<
      SessionRequest,
      'args' | 'timeoutMs' | 'save'
    >)
  | { op: 'session.tools'; session: string }
  | { op: 'session.info'; session: string }
  | ({ op: 'session.stop'; session: string } & Pick<SessionRequest, 'keep' | 'dryRun'>)
  | { op: 'session.list' }

export type DaemonRequest = { id: number } & (
  | SessionOp
  /** Refused while a session is open. */
  | { op: 'daemon.exit' }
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

export type DaemonResponse = Omit<SessionResponse, 'linkLost'> & {
  /** session.open: the session's name. */
  name?: string
  /** session.list. */
  sessions?: SessionState[]
  /** With `apps`. */
  daemon?: DaemonInfo
  apps?: DeviceInfo[]
  /** With `pin`: deviceIds that match its name but ran beside its install, so are another app. */
  rivals?: string[]
  /** Where apps connect, with `apps`. */
  listening?: string
}

/** Sent to a client about the app it attached to, or the sessions it uses. */
export type DaemonPush =
  | { push: 'session.tools'; session: string; tools: ToolInfo[] }
  | { push: 'session.gone'; session: string; reason: string }
  | { push: 'gone'; reason: string }
  | { push: 'event'; name: string; data?: unknown }
  | { push: 'tools'; tools: ToolInfo[] }

/** `@` can't be in a session name, so this never collides with a session's socket. */
export const daemonSocket = (dir = stateDir()) => socketPath('apps@daemon', dir)

export const matchesPin = (device: DeviceInfo, pin: AppPin) =>
  device.name === pin.name &&
  device.platform === pin.platform &&
  (pin.runtime === undefined || device.runtime === pin.runtime)
