import { afterEach, describe, expect, test } from 'bun:test'
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws'

import { parseAppMessage } from '../../../shared/wire'
import { daemonTransport } from '../daemon-transport'
import type { TransportContext } from '../../types'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

async function server(port = 0) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port })
  const connections: Array<{ ws: ServerSocket; messages: Array<Record<string, any>> }> = []
  wss.on('connection', (ws) => {
    const messages: Array<Record<string, any>> = []
    connections.push({ ws, messages })
    ws.on('message', (data) => messages.push(parseAppMessage(String(data)) as Record<string, any>))
  })
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  const close = () => {
    for (const ws of wss.clients) ws.terminate()
    return new Promise<void>((resolve) => wss.close(() => resolve()))
  }
  cleanups.push(close)
  return { port: (wss.address() as { port: number }).port, connections, close }
}

async function until<T>(get: () => T | undefined | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = get()
    if (value) return value
    if (Date.now() > deadline) throw new Error('timed out')
    await Bun.sleep(10)
  }
}

function context(extra: Partial<TransportContext> = {}) {
  let tools = [{ name: 'add' }]
  const ctx: TransportContext = {
    info: () => ({ deviceId: 'abc', name: 'Demo', platform: 'ios', protocol: 1, tools }),
    dispatch: async (call) => {
      if (call.tool === 'grow') tools = [...tools, { name: 'more' }]
      if (call.tool === 'boom') throw new Error('no dispatch')
      return { id: call.id, from: 'abc', ok: true, value: call.args, ms: 0 }
    },
    ...extra,
  }
  return ctx
}

function start(ctx: TransportContext, options: Parameters<typeof daemonTransport>[0]) {
  const stop = daemonTransport(options).start(ctx)
  cleanups.push(stop)
  return stop
}

describe('daemonTransport', () => {
  test('says hello, answers calls and listTools, and reports new tools', async () => {
    const s = await server()
    start(context(), { url: `ws://127.0.0.1:${s.port}`, token: 't' })
    const c = await until(() => s.connections[0])
    expect(await until(() => c.messages[0])).toMatchObject({
      type: 'hello',
      protocolVersion: 1,
      token: 't',
      device: { deviceId: 'abc', tools: [{ name: 'add' }] },
    })
    const say = (m: unknown) => c.ws.send(JSON.stringify(m))
    say({ type: 'welcome', protocolVersion: 1 })
    say({ type: 'call', id: 'd1', tool: 'add', args: [1, 2] })
    expect(await until(() => c.messages[1])).toEqual({ type: 'result', id: 'd1', from: 'abc', ok: true, value: [1, 2], ms: 0 })
    say({ type: 'call', id: 'd2', tool: 'boom' })
    expect(await until(() => c.messages[2])).toMatchObject({ id: 'd2', ok: false, error: 'no dispatch' })
    say({ type: 'listTools' })
    expect(await until(() => c.messages[3])).toEqual({ type: 'toolsChanged', tools: [{ name: 'add' }] })
    say({ type: 'call', id: 'd3', tool: 'grow' })
    expect(await until(() => c.messages[5])).toMatchObject({ type: 'toolsChanged', tools: [{ name: 'add' }, { name: 'more' }] })
  })

  test('reconnects with backoff after a drop and says hello again', async () => {
    const s = await server()
    start(context(), { url: `ws://127.0.0.1:${s.port}` })
    const first = await until(() => s.connections[0])
    await until(() => first.messages[0])
    // Never welcomed, so each drop waits longer than the one before.
    const gaps: number[] = []
    for (let i = 0; i < 3; i++) {
      const dropped = Date.now()
      s.connections[i]?.ws.terminate()
      const next = await until(() => s.connections[i + 1])
      gaps.push(Date.now() - dropped)
      expect((await until(() => next.messages[0])).type).toBe('hello')
    }
    expect(gaps[0]).toBeGreaterThanOrEqual(200)
    expect(gaps[1]).toBeGreaterThanOrEqual(450)
    expect(gaps[2]).toBeGreaterThanOrEqual(950)
  })

  test('a welcome that does not last keeps the backoff growing, and warns once', async () => {
    const real = console.warn
    const warnings: unknown[] = []
    console.warn = (...args) => void warnings.push(args)
    cleanups.push(() => {
      console.warn = real
    })
    const s = await server()
    start(context(), { url: `ws://127.0.0.1:${s.port}` })
    const gaps: number[] = []
    for (let i = 0; i < 3; i++) {
      const c = await until(() => s.connections[i])
      await until(() => c.messages[0])
      c.ws.send(JSON.stringify({ type: 'welcome', protocolVersion: 1 }))
      c.ws.send(JSON.stringify({ type: 'error', code: 'duplicate', message: 'no' }))
      await Bun.sleep(30)
      const dropped = Date.now()
      c.ws.terminate()
      await until(() => s.connections[i + 1])
      gaps.push(Date.now() - dropped)
    }
    expect(gaps[2]).toBeGreaterThanOrEqual(950)
    expect(warnings).toHaveLength(1)
  })

  test('keeps trying while the daemon is down', async () => {
    const s = await server()
    await s.close()
    start(context(), { url: `ws://127.0.0.1:${s.port}` })
    await Bun.sleep(400)
    const back = await server(s.port)
    const c = await until(() => back.connections[0])
    expect((await until(() => c.messages[0])).type).toBe('hello')
  })

  test('stops reconnecting once stopped', async () => {
    const s = await server()
    const stop = start(context(), { url: `ws://127.0.0.1:${s.port}` })
    await until(() => s.connections[0]?.messages[0])
    stop()
    await Bun.sleep(600)
    expect(s.connections).toHaveLength(1)
  })

  test('dials the dev-server host on port 8099, else localhost', () => {
    const real = globalThis.WebSocket
    const urls: string[] = []
    globalThis.WebSocket = class {
      constructor(url: string) {
        urls.push(url)
      }
      close() {}
    } as unknown as typeof WebSocket
    try {
      daemonTransport().start(context())()
      daemonTransport().start(context({ devServerHost: () => '10.0.2.2' }))()
      daemonTransport().start(context({ devServerHost: () => 'buildbox:8081' }))()
      daemonTransport().start(context({ devServerHost: () => '[fd7a::1]:8081' }))()
      daemonTransport().start(context({ devServerHost: () => 'fd7a::1' }))()
    } finally {
      globalThis.WebSocket = real
    }
    expect(urls).toEqual(['ws://localhost:8099', 'ws://10.0.2.2:8099', 'ws://buildbox:8099', 'ws://[fd7a::1]:8099', 'ws://[fd7a::1]:8099'])
  })
})

test('an https page that dials ws:// is told it needs wss://', async () => {
  const g = globalThis as { location?: unknown }
  const before = g.location
  g.location = { protocol: 'https:' }
  const warnings: string[] = []
  const warn = console.warn
  console.warn = (text: string) => warnings.push(text)
  class Blocked {
    constructor() {
      throw new Error('SecurityError: An insecure WebSocket connection may not be initiated from a page loaded over HTTPS.')
    }
  }
  try {
    start(context({ devServerHost: () => 'devbox:3000', webSocket: Blocked as never }), {})
    await until(() => warnings.length > 0)
  } finally {
    console.warn = warn
    g.location = before
  }
  expect(warnings[0]).toContain('ws://devbox:8099')
  expect(warnings[0]).toContain('wss://')
})
