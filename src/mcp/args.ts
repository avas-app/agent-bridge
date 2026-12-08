import { parseArgs } from 'node:util'

import type { SessionFlags } from '../client/session/pick'

/**
 * The flags of an `mcp` run the thin entry can serve; null for everything else
 * (--no-session connects directly, so it needs the full CLI).
 */
export function leanMcpFlags(argv: readonly string[]): SessionFlags | null {
  if (argv[0] !== 'mcp') return null
  try {
    return parseArgs({
      args: argv.slice(1),
      options: {
        metro: { type: 'string' },
        device: { type: 'string' },
        transport: { type: 'string' },
        timeout: { type: 'string' },
        keep: { type: 'boolean' },
        'on-activity': { type: 'string' },
        session: { type: 'string' },
      },
    }).values
  } catch {
    return null
  }
}
