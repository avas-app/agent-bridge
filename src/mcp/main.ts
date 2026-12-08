// `agent-bridge mcp` as a thin front for a session the app daemon holds.
import { version } from '../../package.json'
import type { ConnectOptions } from '../client/index'
import { runMain } from '../shared/run-main'
import { leanMcpFlags } from './args'
import { createRemoteConnector } from './remote'
import { serveMcp } from './serve'

// bin.ts only loads this when the arguments parse.
const flags = leanMcpFlags(process.argv.slice(2)) as NonNullable<ReturnType<typeof leanMcpFlags>>
const options: ConnectOptions = {
  metro: flags.metro,
  device: flags.device,
  transport: flags.transport as ConnectOptions['transport'],
  timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
}

runMain(() =>
  serveMcp(
    createRemoteConnector(flags, options, {
      version,
      local: async () => (await import('./run')).createConnector(flags, options),
    }),
    { version },
  ),
)
