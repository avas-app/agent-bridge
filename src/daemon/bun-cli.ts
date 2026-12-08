import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'

import { runAppDaemon } from './bun-server'

export type AppDaemonFlags = { host?: string; port?: string; token?: string }

/** SPIKE copy of cli.ts for bun-server. `agent-bridge daemon`: runs in the foreground until SIGINT or SIGTERM. */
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
    log: (line) => console.log(line),
  })
  // Before anything is printed: whoever reads it may signal at once.
  const signalled = new Promise<void>((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => resolve())
  })
  console.log(`Apps connect to ${daemon.url}${token ? ' with the token' : ''}`)
  if (auto) console.log(`In the app: daemonTransport({ token: '${token}' })`)
  console.log(`CLI and MCP socket: ${daemon.socket}`)
  await signalled
  await daemon.stop()
}

const { values } = parseArgs({
  args: process.argv.slice(process.argv[2] === 'daemon' ? 3 : 2),
  options: { host: { type: 'string' }, port: { type: 'string' }, token: { type: 'string' } },
})
appDaemonCommand(values).catch((error: Error) => {
  console.error(error.message)
  process.exit(1)
})
