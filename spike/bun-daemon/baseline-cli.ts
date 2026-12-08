// The current daemon alone, bundled the same way as bun-cli.ts, for the benchmark.
import { parseArgs } from 'node:util'

import { appDaemonCommand } from '../../src/daemon/cli'

const { values } = parseArgs({ options: { port: { type: 'string' } } })
await appDaemonCommand(values)
