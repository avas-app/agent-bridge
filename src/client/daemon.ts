import {
  type DaemonPush,
  type DaemonResponse,
  matchesPin,
} from '../daemon/protocol'
import type { CallMessage, DeviceInfo, ResultMessage } from '../shared/protocol'
import { type AppPin, type Connection, createPending, describePin, newCallId } from './connection'
import { DaemonError, type Link, openLink } from './daemon-link'
import { pickOne } from './discover'

export { DaemonError, type Link, NoDaemon, openLink, requester } from './daemon-link'

/** The daemon answers but has no app that fits. */
export class NoDaemonApp extends DaemonError {}

/** How long to wait for a pinned app the daemon knows to come back from a reload. */
const REJOIN_MS = 3000

/** The daemon's apps and where it listens for them, or null when none runs. */
export async function daemonStatus(): Promise<{ apps: DeviceInfo[]; listening: string } | null> {
  let link: Link | undefined
  try {
    link = await openLink()
    const res = await link.request({ op: 'list' })
    return { apps: res.apps ?? [], listening: res.listening ?? '' }
  } catch (error) {
    if (error instanceof DaemonError) return null
    throw error
  } finally {
    link?.close()
  }
}

export const daemonAppName = (d: DeviceInfo) =>
  `${d.name} [${d.platform}${d.runtime ? `, ${d.runtime}` : ''}]`

const label = (d: DeviceInfo) => `${daemonAppName(d)} ${d.deviceId}`

export async function connectDaemon(
  device?: string,
  signal?: AbortSignal,
  pin?: AppPin,
  open: (signal?: AbortSignal) => Promise<Link> = openLink,
): Promise<Connection> {
  const link = await open(signal)
  try {
    const listed = await link.request(
      pin ? { op: 'list', pin, waitMs: REJOIN_MS } : { op: 'list' },
      pin ? REJOIN_MS : 0,
    )
    const all = listed.apps ?? []
    const connected = all.map(label).join('; ') || 'none'
    let candidates = all
    if (pin) {
      candidates = all.filter((d) => matchesPin(d, pin) && !listed.rivals?.includes(d.deviceId))
      const same = candidates.filter((d) => pin.installId && d.installId === pin.installId)
      if (same.length) candidates = same
    }
    if (pin && !candidates.length)
      throw new NoDaemonApp(`${describePin(pin)} is not connected to the daemon; connected: ${connected}`)
    const wanted = device?.toLowerCase()
    if (!candidates.some((d) => !wanted || label(d).toLowerCase().includes(wanted)))
      throw new NoDaemonApp(
        device
          ? `No app on the daemon matches "${device}". Connected: ${connected}`
          : `No app is connected to the daemon on ${listed.listening}.`,
      )
    let chosen: DeviceInfo
    try {
      chosen = pickOne(candidates, device, label)
    } catch (error) {
      throw new DaemonError((error as Error).message)
    }

    const pending = createPending()
    const events: Array<(name: string, data: unknown) => void> = []
    let lost = ''
    let info: DeviceInfo | undefined
    const fail = (reason: string) => {
      lost ||= reason
      pending.failAll(lost)
    }
    link.onPush((push) => {
      if (push.push === 'gone') fail(push.reason)
      else if (push.push === 'tools' && info) info.tools = push.tools
      else if (push.push === 'event') for (const listener of events) listener(push.name, push.data)
    })
    link.onClose(() => fail('The daemon socket closed'))
    const reply = await link.request({ op: 'attach', deviceId: chosen.deviceId }, 1000)
    // A copy: in the daemon the reply holds its own record of the app.
    info = { ...(reply.device as DeviceInfo) }
    const attached = info
    link.opened()
    return {
      transport: 'daemon',
      device: attached,
      pin: {
        name: attached.name,
        platform: attached.platform,
        runtime: attached.runtime,
        ...(attached.installId && { installId: attached.installId }),
      },
      onEvent: (listener) => events.push(listener),
      call(tool, args, timeoutMs, extra) {
        if (lost) return Promise.resolve<ResultMessage>({ id: '', from: '', ok: false, error: lost, ms: 0 })
        const call: CallMessage = { id: newCallId(), tool, args, ...extra }
        const reply = pending.wait(call.id, tool, timeoutMs)
        const request = link.send({ op: 'call', call }, (res) => {
          if (res.result) pending.settle(res.result)
          else pending.settle({ id: call.id, from: '', ok: false, error: res.error ?? 'No result', ms: 0 })
        })
        return reply.catch((error: unknown) => {
          link.cancel(request)
          throw error
        })
      },
      close: link.close,
    }
  } catch (error) {
    link.close()
    throw error
  }
}
