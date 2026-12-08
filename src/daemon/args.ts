import { parseArgs } from 'node:util'

import type { AppDaemonFlags } from './cli'

/**
 * The flags of a plain `daemon [--host] [--port] [--token] [--idle]` run, which the small
 * entry can serve; null for everything else, which the full CLI handles.
 */
export function leanDaemonFlags(argv: readonly string[]): AppDaemonFlags | null {
  if (argv[0] !== 'daemon') return null
  try {
    return parseArgs({
      args: argv.slice(1),
      options: { host: { type: 'string' }, port: { type: 'string' }, token: { type: 'string' }, idle: { type: 'string' } },
    }).values
  } catch {
    return null
  }
}
