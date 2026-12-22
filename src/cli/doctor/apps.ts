// Which answering apps count for this project, and when a debugger may be opened to ask.
import type { DeviceInfo, Runtime } from '../../shared/protocol'
import { connectCdp } from '../client/cdp'
import type { CdpTarget } from '../client/discover'
import type { SessionState } from '../session/state'
import type { Project } from './project'

export type App = {
  name: string
  platform: string
  tools: number
  via: 'daemon' | 'expo' | 'cdp'
  id: string
  runtime?: Runtime
  /** False: counted only because it is the kind of app this project could be. */
  sure: boolean
}

type Answers = {
  kind: Project['kind']
  /** --device, lowercased. */
  wanted?: string
  daemon: DeviceInfo[]
  expo: DeviceInfo[]
  /** This project's sessions that have their app. */
  sessions: Array<{ session: SessionState; device: DeviceInfo }>
  /** The Metro asked is this project's own. */
  ownMetro: boolean
}

const RUNTIMES_OF: Partial<Record<Project['kind'], Runtime[]>> = {
  rn: ['rn'],
  web: ['web'],
  nitro: ['nitroui'],
  native: ['ios', 'android'],
}

const row = (via: App['via'], d: DeviceInfo, sure: boolean): App => ({
  name: d.name,
  platform: d.platform,
  tools: d.tools.length,
  via,
  id: d.deviceId,
  runtime: d.runtime,
  sure,
})

export function countApps({ kind, wanted, daemon, expo, sessions, ownMetro }: Answers): App[] {
  const apps = [...daemon.map((d) => row('daemon', d, false)), ...expo.map((d) => row('expo', d, ownMetro))]
  for (const { session, device } of sessions) {
    // A session's own name for its app: over CDP it carries the debugger target.
    const { name, platform } = session.device
    const listed = apps.find((a) => a.via === session.transport && a.name === name && a.platform === platform)
    if (listed) listed.sure = true
    else apps.push(row(session.transport, { ...device, name: session.transport === 'cdp' ? name : device.name }, true))
  }
  if (wanted)
    return apps
      .filter((a) => `${a.name} ${a.platform} ${a.id}`.toLowerCase().includes(wanted))
      .map((a) => ({ ...a, sure: true }))
  const fits = (a: App) => !a.runtime || (RUNTIMES_OF[kind]?.includes(a.runtime) ?? true)
  return apps.filter((a) => a.sure || fits(a))
}

export const targetLabel = (t: CdpTarget) => `${t.title}${t.deviceName ? ` [${t.deviceName}]` : ''}`

const portOf = (metro: string) => metro.match(/:(\d+)$/)?.[1] ?? '8081'

export type Probe = { app: App } | { absent: string } | { unchecked: string; fix: string }

const PICK = 'Pick one with --device, or run `agent-bridge tools`'

/**
 * Before React Native 0.85 a second debugger takes the socket from the first,
 * so one is opened only when no session can be holding it and there is no
 * choice of target.
 */
export async function probeCdp(
  metro: string,
  targets: CdpTarget[],
  { wanted, sessions, sure, ms }: { wanted?: string; sessions?: SessionState[]; sure: boolean; ms: number },
): Promise<Probe> {
  if (!sessions) return { unchecked: 'the sessions could not be read, so one may hold the debugger', fix: PICK }
  // By port: localhost, 127.0.0.1 and a host name can all be one Metro.
  const holder = sessions.find((s) => s.transport === 'cdp' && portOf(s.metro) === portOf(metro))
  if (holder)
    return {
      unchecked: `session "${holder.name}" may hold the debugger`,
      fix: `Run \`agent-bridge tools --session ${holder.name}\`, or run doctor again after that session ends`,
    }
  const left = wanted ? targets.filter((t) => targetLabel(t).toLowerCase().includes(wanted)) : targets
  const [only] = left
  if (!only) return { unchecked: 'no debugger target matches --device', fix: PICK }
  if (left.length > 1) return { unchecked: `${left.length} debugger targets`, fix: PICK }
  const signal = AbortSignal.timeout(ms)
  try {
    const conn = await connectCdp(metro, targetLabel(only), signal)
    conn.close()
    return { app: row('cdp', conn.device, sure) }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    // connectCdp says this only after it reached the app and found no bridge.
    return !signal.aborted && why.startsWith("agent-bridge isn't running")
      ? { absent: why }
      : { unchecked: why, fix: PICK }
  }
}
