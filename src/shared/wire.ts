// Messages between an app and `agent-bridge daemon` (docs/protocol.md). Bundled
// into apps, so it imports nothing but types and constants.
import {
  type CallMessage,
  type DeviceInfo,
  type ResultMessage,
  RUNTIMES,
  type ToolInfo,
} from './protocol'

export const DAEMON_PORT = 8099

export type HelloMessage = {
  type: 'hello'
  protocolVersion: number
  token?: string
  device: DeviceInfo
}

export type AppMessage =
  | HelloMessage
  | ({ type: 'result' } & ResultMessage)
  | { type: 'event'; name: string; data?: unknown }
  | { type: 'toolsChanged'; tools: ToolInfo[] }

export type RefusalCode = 'unauthorized' | 'protocol' | 'bad-message' | 'duplicate'

export type DaemonMessage =
  | { type: 'welcome'; protocolVersion: number }
  | { type: 'error'; code: RefusalCode; message: string }
  | ({ type: 'call' } & CallMessage)
  | { type: 'listTools' }

type Fields = Record<string, unknown>

const isObject = (v: unknown): v is Fields =>
  !!v && typeof v === 'object' && !Array.isArray(v)

function need(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`Invalid message: ${what}`)
}

const text = (v: unknown) => typeof v === 'string' && v.length > 0
const optionalString = (v: unknown) => v === undefined || typeof v === 'string'

function checkTools(tools: unknown) {
  need(Array.isArray(tools), 'tools must be an array')
  for (const t of tools as unknown[])
    need(
      isObject(t) && text(t.name) && optionalString(t.description),
      'each tool needs a name, and a string description if any',
    )
}

function checkDevice(device: unknown) {
  need(isObject(device), 'device must be an object')
  need(text(device.deviceId), 'device.deviceId must be a non-empty string')
  need(text(device.name), 'device.name must be a non-empty string')
  need(text(device.platform), 'device.platform must be a non-empty string')
  need(typeof device.protocol === 'number', 'device.protocol must be a number')
  need(optionalString(device.loadId), 'device.loadId must be a string')
  need(optionalString(device.installId), 'device.installId must be a string')
  need(optionalString(device.origin), 'device.origin must be a string')
  need(optionalString(device.openId), 'device.openId must be a string')
  need(
    device.runtime === undefined ||
      (RUNTIMES as readonly unknown[]).includes(device.runtime),
    `device.runtime must be one of ${RUNTIMES.join(', ')}`,
  )
  checkTools(device.tools)
}

type Checks = Record<string, (m: Fields) => void>

const checks: Record<'app' | 'daemon', Checks> = {
  app: {
    hello: (m) => {
      need(Number.isInteger(m.protocolVersion), 'protocolVersion must be an integer')
      need(optionalString(m.token), 'token must be a string')
      checkDevice(m.device)
    },
    result: (m) => {
      need(text(m.id), 'id must be a non-empty string')
      need(text(m.from), 'from must be a non-empty string')
      need(typeof m.ok === 'boolean', 'ok must be a boolean')
      need(m.ok === true || typeof m.error === 'string', 'a failed result needs an error string')
      need(typeof m.ms === 'number', 'ms must be a number')
      need(m.logs === undefined || Array.isArray(m.logs), 'logs must be an array')
      need(optionalString(m.loadId), 'loadId must be a string')
      need(m.pending === undefined || Array.isArray(m.pending), 'pending must be an array')
      need(m.journal === undefined || typeof m.journal === 'number', 'journal must be a number')
    },
    event: (m) => need(text(m.name), 'name must be a non-empty string'),
    toolsChanged: (m) => checkTools(m.tools),
  },
  daemon: {
    welcome: (m) =>
      need(Number.isInteger(m.protocolVersion), 'protocolVersion must be an integer'),
    error: (m) => need(text(m.code) && typeof m.message === 'string', 'error needs code and message'),
    call: (m) => {
      need(text(m.id), 'id must be a non-empty string')
      need(text(m.tool), 'tool must be a non-empty string')
      need(m.args === undefined || Array.isArray(m.args), 'args must be an array')
      need(optionalString(m.journalAck), 'journalAck must be a string')
      need(optionalString(m.journalKey), 'journalKey must be a string')
    },
    listTools: () => {},
  },
}

// Maps, so a `type` off the wire can only reach a check listed above.
const byType = {
  app: new Map(Object.entries(checks.app)),
  daemon: new Map(Object.entries(checks.daemon)),
}

/** Null for a `type` this version doesn't know, so newer senders can add messages. Throws on a malformed one. */
function parse(from: 'app' | 'daemon', frame: string): Fields | null {
  let message: unknown
  try {
    message = JSON.parse(frame)
  } catch {
    throw new Error('Invalid message: not JSON')
  }
  need(isObject(message) && text(message.type), 'expected an object with a type')
  const check = byType[from].get(message.type as string)
  if (!check) return null
  check(message)
  return message
}

export const parseAppMessage = (frame: string) =>
  parse('app', frame) as AppMessage | null

export const parseDaemonMessage = (frame: string) =>
  parse('daemon', frame) as DaemonMessage | null
