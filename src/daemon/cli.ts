import { runAppDaemon } from './server'

export type AppDaemonFlags = { host?: string; port?: string; token?: string }

/** `agent-bridge daemon`: runs in the foreground until SIGINT or SIGTERM. */
export async function appDaemonCommand(flags: AppDaemonFlags) {
  const port = flags.port === undefined ? undefined : Number(flags.port)
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535))
    throw new Error(`--port ${flags.port} is not a port`)
  const daemon = await runAppDaemon({
    host: flags.host,
    port,
    token: flags.token,
    log: (line) => console.log(line),
  })
  console.log(`Apps connect to ${daemon.url}${flags.token ? ' with the token' : ''}`)
  console.log(`CLI and MCP socket: ${daemon.socket}`)
  await new Promise<void>((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => resolve())
  })
  await daemon.stop()
}
