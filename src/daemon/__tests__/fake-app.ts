import WebSocket from 'ws'

import type { DeviceInfo } from '../../shared/protocol'
import type { AppDaemon } from '../server'

export type FakeOptions = Partial<DeviceInfo> & {
  token?: string
  origin?: string
  deaf?: boolean
  /** Replaces the reply to a call; undefined keeps the usual one. */
  answer?: (call: { tool: string; args: unknown[] }) => object | undefined
}

let apps = 0
/** An app speaking the protocol over `ws`, as a native client would. */
export function startFakeApp(
  d: Pick<AppDaemon, 'url'>,
  { token, origin, deaf, answer, ...device }: FakeOptions = {},
) {
  const info: DeviceInfo = {
    deviceId: `app${++apps}`,
    name: 'Demo',
    platform: 'ios',
    protocol: 1,
    runtime: 'ios',
    tools: [{ name: 'who' }, { name: 'bridge.ping' }, { name: 'bridge.restore' }],
    ...device,
  }
  const ws = new WebSocket(d.url, origin ? { origin } : undefined)
  const received: Array<Record<string, any>> = []
  const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()))
  let muted = deaf
  const welcomed = new Promise<void>((resolve, reject) => {
    ws.on('error', reject)
    ws.once('close', () => reject(new Error(received.at(-1)?.message ?? 'closed')))
    ws.on('open', () =>
      ws.send(JSON.stringify({ type: 'hello', protocolVersion: 1, ...(token && { token }), device: info })),
    )
    ws.on('message', (data) => {
      const m = JSON.parse(String(data))
      received.push(m)
      if (m.type === 'welcome') resolve()
      if (muted) return
      if (m.type === 'listTools') ws.send(JSON.stringify({ type: 'toolsChanged', tools: info.tools }))
      if (m.type !== 'call' || m.tool === 'hang') return
      const reply = { type: 'result', id: m.id, from: info.deviceId, ms: 0 }
      const custom = answer?.(m)
      if (custom) return ws.send(JSON.stringify({ ...reply, ok: true, loadId: info.loadId, ...custom }))
      ws.send(
        JSON.stringify(
          info.tools.some((t) => t.name === m.tool)
            ? { ...reply, ok: true, value: m.tool === 'who' ? { id: info.deviceId, args: m.args } : 'ok' }
            : { ...reply, ok: false, error: `Unknown tool "${m.tool}"` },
        ),
      )
    })
  })
  welcomed.catch(() => {})
  const app = {
    info,
    ws,
    received,
    welcomed,
    closed,
    mute: () => {
      muted = true
    },
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    close: async () => {
      ws.close()
      await closed
    },
  }
  return app
}
