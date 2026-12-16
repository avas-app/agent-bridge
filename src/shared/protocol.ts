export const PROTOCOL_VERSION = 1

/** `agent-bridge assert-absent` fails when a bundle contains this string. */
export const RUNTIME_MARKER = '@avasapp/agent-bridge/runtime'

/** Same check for the dials code, which app files import directly. */
export const DIALS_MARKER = '@avasapp/agent-bridge/dials'

/** Plugin name on Expo's dev-tools broadcast socket. */
export const PLUGIN_NAME = 'agent-bridge'

/** The one global the CDP transport installs. App code never touches it. */
export const CDP_GLOBAL = '__AGENT_BRIDGE__'

/** CDP binding the app calls to push a result back to the client. */
export const CDP_REPLY_BINDING = '__agentBridgeReply'

export type CallMessage = {
  id: string
  tool: string
  args?: unknown[]
  /** Device to run on. Expo's socket broadcasts, so every app sees every call. */
  to?: string
  /** A session's own: the journal tag it holds, so the reply carries the journal only when it is stale. */
  journalAck?: string
  /** A session's own secret; the runtime keeps the first one it gets and ignores the journal calls of anyone else. */
  journalKey?: string
}

/** An error or warning the app logged, threw or left unhandled. */
export type LogEntry = {
  level: 'error' | 'warn'
  message: string
  /** First lines of the stack, when there was an Error. */
  stack?: string
  /** Date.now() in the app. */
  at: number
  /** The tool that was running when it was logged. */
  during?: string
  /** Otherwise, the last tool that had finished. */
  after?: string
}

/** `logs`: errors the app recorded since its previous reply. Old clients ignore the extra fields. */
export type ResultMessage = (
  | { id: string; from: string; ok: true; value: unknown; ms: number }
  | { id: string; from: string; ok: false; error: string; ms: number }
) & {
  logs?: LogEntry[]
  /** Id of this JS bundle load; a reload changes it, Fast Refresh does not. */
  loadId?: string
  /** Areas (`store`, `query`, ...) whose `*.restore` has something to undo. */
  pending?: string[]
  /** Goes up when something persistent changed that a restore could undo. */
  journal?: number
  /** What each area could undo from storage; sent only to a session that proved it holds the key and a stale tag. */
  journalData?: Record<string, unknown>
}

/** A reply for a call the transport could not even dispatch (a rejected dispatch). */
export function failedResult(id: string, from: string, error: unknown): ResultMessage {
  return {
    id,
    from,
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ms: 0,
  }
}

export type ToolInfo = { name: string; description?: string }

export const RUNTIMES = ['rn', 'nitroui', 'ios', 'android', 'web'] as const

export type Runtime = (typeof RUNTIMES)[number]

export type DeviceInfo = {
  deviceId: string
  /** Same across reconnects and, where the app can store it, restarts. Daemon only. */
  installId?: string
  name: string
  platform: string
  protocol: number
  /** What the app is built with. Absent over Expo and CDP. */
  runtime?: Runtime
  /** A web page's `location.origin`, so `--open <url>` can tell which app is its page. */
  origin?: string
  /** The one-time id `--open` put in the page's URL. */
  openId?: string
  /** Same as ResultMessage.loadId. Absent from older runtimes. */
  loadId?: string
  tools: ToolInfo[]
}

/**
 * JSON with every non-ASCII UTF-16 unit escaped as \uXXXX. Hermes refuses to
 * compile an evaluated expression that contains an astral character, even as
 * an escape inside a string literal, but decodes these escapes in JSON.parse.
 */
export function toAsciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}
