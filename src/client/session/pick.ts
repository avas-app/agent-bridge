import { explicitMetro } from '../discover'
import { type SessionState, pickSession } from './state'

export type SessionFlags = {
  metro?: string
  device?: string
  transport?: string
  timeout?: string
  name?: string
  idle?: string
  keep?: boolean
  'on-activity'?: string
  'dry-run'?: boolean
  session?: string
  'no-session'?: boolean
}

/** The session `call`, `tools`, `repl` and `run` should go through, or null to connect directly. */
export function sessionFor(
  flags: SessionFlags,
  skip?: (session: SessionState) => boolean,
): SessionState | null {
  if (flags['no-session']) return null
  return pickSession({
    name: flags.session ?? process.env.AGENT_BRIDGE_SESSION,
    metro: explicitMetro(flags.metro),
    device: flags.device,
    transport: flags.transport,
    skip,
  })
}
