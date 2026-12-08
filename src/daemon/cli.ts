import { randomBytes } from 'node:crypto'

import { parseDuration } from '../client/session/state'
import { runAppDaemon } from './server'

export type AppDaemonFlags = { host?: string; port?: string; token?: string; idle?: string }

/** `agent-bridge daemon`: runs in the foreground until SIGINT or SIGTERM, or --idle runs out. */
export async function appDaemonCommand(flags: AppDaemonFlags) {
  const port = flags.port === undefined ? undefined : Number(flags.port)
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535))
    throw new Error(`--port ${flags.port} is not a port`)
  const auto = flags.token === 'auto'
  const token = auto ? randomBytes(24).toString('base64url') : flags.token
  const daemon = await runAppDaemon({
    host: flags.host,
    port,
    token,
    idleMs: flags.idle === undefined ? 0 : parseDuration(flags.idle),
    log: (line) => console.log(line),
  })
  // Before anything is printed: whoever reads it may signal at once.
  const signalled = new Promise<void>((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => resolve())
  })
  console.log(`Apps connect to ${daemon.url}${token ? ' with the token' : ''}`)
  if (auto) console.log(`In the app: daemonTransport({ token: '${token}' })`)
  console.log(`CLI and MCP socket: ${daemon.socket}`)
  await Promise.race([signalled, daemon.exit])
  await daemon.stop()
}
