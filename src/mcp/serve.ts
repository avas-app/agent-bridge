import { type Connector, startMcpServer } from './server'

export const sessionStopped = (name: string) =>
  `The session "${name}" this server was using stopped (session stop, or its idle time ran out). Stopping runs bridge.restore, so state changed through it was most likely undone. This call did not run; call again and the server uses a new session.`

/** Serves a connector on stdin/stdout until the input ends, then stops its session. */
export async function serveMcp(
  connector: Connector,
  { version, pollMs }: { version?: string; pollMs?: number },
) {
  const server = startMcpServer({
    input: process.stdin,
    output: process.stdout,
    connect: connector.connect,
    takeNotice: connector.takeNotice,
    sessionName: connector.sessionName,
    pushes: connector.pushes,
    log: (line) => console.error(line),
    pollMs,
    version,
  })
  const quit = () => server.close()
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
    process.on(signal, quit)
  await server.done
  const restore = await connector.stop()
  if (restore && !restore.ok) console.error(`bridge.restore failed: ${restore.error}`)
}
