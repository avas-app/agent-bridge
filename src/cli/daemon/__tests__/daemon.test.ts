import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection, createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import WebSocket from 'ws'

import { connect, listDevices } from '../../client/index'
import { runFlows } from '../../flows/flow'
import { runRepl } from '../../client/repl'
import { connectSession } from '../../session/client'
import { runSessionDaemon } from '../../session/daemon'
import { startMcpServer } from '../../mcp/server'
import type { DeviceInfo } from '../../../shared/protocol'
import { type AppDaemon, runAppDaemon, waitUntil } from '../server'
import { daemonSocket } from '../protocol'
import { connectDaemon } from '../../client/daemon'

const stateDir = mkdtempSync(join(tmpdir(), 'ab-daemon-'))
const previous = process.env.AGENT_BRIDGE_STATE_DIR
beforeAll(() => {
  process.env.AGENT_BRIDGE_STATE_DIR = stateDir
})
afterAll(() => {
  if (previous === undefined) delete process.env.AGENT_BRIDGE_STATE_DIR
  else process.env.AGENT_BRIDGE_STATE_DIR = previous
  rmSync(stateDir, { recursive: true, force: true })
})

/** Nothing listens here, so the Metro transports fail at once. */
const METRO = '127.0.0.1:1'
const TOKEN = 'a-long-test-token'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

async function daemon(options: Parameters<typeof runAppDaemon>[0] = {}) {
  const d = await runAppDaemon({ port: 0, ...options })
  cleanups.push(() => d.stop())
  return d
}

type FakeOptions = Partial<DeviceInfo> & { token?: string; origin?: string; deaf?: boolean }

let apps = 0
/** An app speaking the protocol over `ws`, as a native client would. */
function fakeApp(d: AppDaemon, { token, origin, deaf, ...device }: FakeOptions = {}) {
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
  cleanups.push(() => ws.terminate())
  return app
}

async function bridge(options: Parameters<typeof connect>[0] = {}) {
  const b = await connect({ metro: METRO, timeoutMs: 2000, ...options })
  cleanups.push(() => b.close())
  return b
}

describe('agent-bridge daemon', () => {
  test('a call round-trips, and auto discovery picks the daemon first', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const b = await bridge()
    expect(b.transport).toBe('daemon')
    expect(b.device.runtime).toBe('ios')
    expect(await b.call<unknown>('who', 1, 'two')).toEqual({ id: app.info.deviceId, args: [1, 'two'] })
    await expect(b.call('nope')).rejects.toThrow('Unknown tool')
    expect((await listDevices({ metro: METRO }))[0]).toMatchObject({
      transport: 'daemon',
      name: 'Demo [ios, ios]',
      tools: 3,
    })
  })

  test('binds loopback only by default', async () => {
    const d = await daemon()
    expect(d.url).toBe(`ws://127.0.0.1:${d.port}`)
    const outside = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)?.address
    if (!outside) return
    const refused = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: outside, port: d.port })
      socket.once('connect', () => {
        socket.destroy()
        resolve(false)
      })
      socket.once('error', () => resolve(true))
    })
    expect(refused).toBe(true)
  })

  test('refuses another --host without a token', async () => {
    await expect(runAppDaemon({ host: '0.0.0.0', port: 0 })).rejects.toThrow('needs --token')
    expect(existsSync(daemonSocket())).toBe(false)
    const d = await daemon({ host: '0.0.0.0', token: TOKEN })
    expect(d.url).toBe(`ws://0.0.0.0:${d.port}`)
  })

  test('refuses a wrong or missing token', async () => {
    const d = await daemon({ token: TOKEN })
    for (const token of ['nope', undefined]) {
      const app = fakeApp(d, { token })
      await expect(app.welcomed).rejects.toThrow('wrong or missing token')
      expect(app.received).toEqual([{ type: 'error', code: 'unauthorized', message: 'wrong or missing token' }])
    }
    expect(await listDevices({ metro: METRO })).toEqual([])
    await fakeApp(d, { token: TOKEN }).welcomed
    expect(await listDevices({ metro: METRO })).toHaveLength(1)
  })

  test('without a token, refuses a web page from another origin', async () => {
    const d = await daemon()
    await expect(fakeApp(d, { origin: 'https://example.com' }).welcomed).rejects.toThrow()
    await fakeApp(d, { origin: 'http://localhost:8099' }).welcomed
  })

  test('keeps the pin across a reconnect, and calls reach the new connection', async () => {
    const d = await daemon()
    const first = fakeApp(d)
    await first.welcomed
    const session = await runSessionDaemon({ name: 'pin', metro: METRO, idleMs: 0, healthMs: 0, timeoutMs: 2000 })
    cleanups.push(() => session.stop(true))
    const b = await connectSession({ name: 'pin' })
    cleanups.push(() => b.close())
    expect(await b.call<{ id: string }>('who')).toMatchObject({ id: first.info.deviceId })
    await first.close()
    const other = fakeApp(d, { name: 'Other' })
    await other.welcomed
    // Read-only, so the session repeats it on the new connection; it waits for the app to come back.
    const ping = b.call('bridge.ping')
    await Bun.sleep(200)
    const second = fakeApp(d)
    await second.welcomed
    expect(await ping).toBe('ok')
    expect(await b.call<{ id: string }>('who')).toMatchObject({ id: second.info.deviceId })
    expect(session.state.transport).toBe('daemon')
  })

  test.each([
    ['nitroui', false],
    ['rn', true],
  ] as const)('a session whose %s app is gone says so', async (runtime, triesMetro) => {
    const d = await daemon()
    const app = fakeApp(d, { runtime })
    await app.welcomed
    const session = await runSessionDaemon({ name: `gone-${runtime}`, metro: METRO, idleMs: 0 })
    cleanups.push(() => session.stop(true))
    const b = await connectSession({ name: `gone-${runtime}` })
    cleanups.push(() => b.close())
    await app.close()
    const error = await b.call('bridge.ping').then(
      () => '',
      (e: Error) => e.message,
    )
    expect(error).toContain(`Reconnecting failed: Demo (ios, ${runtime}) is not connected to the daemon; connected: none`)
    expect(error.includes('Expo socket')).toBe(triesMetro)
  }, 15_000)

  test('fails a call in flight when the app disconnects', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const b = await bridge()
    const call = b.call('hang')
    await Bun.sleep(50)
    await app.close()
    await expect(call).rejects.toThrow('disconnected from the daemon')
    await expect(b.call('who')).rejects.toThrow('disconnected from the daemon')
  })

  test('drops a leftover socket when an app with its pin connects again', async () => {
    const d = await daemon({ probeMs: 100 })
    const leftover = fakeApp(d, { deaf: true })
    await leftover.welcomed
    const reloaded = fakeApp(d)
    await reloaded.welcomed
    expect((await listDevices({ metro: METRO })).map((x) => x.deviceId)).toEqual([reloaded.info.deviceId])
    await leftover.closed
  })

  test('routes two apps by pin', async () => {
    const d = await daemon()
    const a = fakeApp(d, { name: 'Alpha' })
    const z = fakeApp(d, { name: 'Zulu', platform: 'android', runtime: 'android' })
    await Promise.all([a.welcomed, z.welcomed])
    await expect(bridge()).rejects.toThrow('pick one with --device')
    const alpha = await bridge({ device: 'alpha' })
    const zulu = await bridge({ device: 'zulu' })
    const [x, y] = await Promise.all([alpha.call<{ id: string }>('who'), zulu.call<{ id: string }>('who')])
    expect([x.id, y.id]).toEqual([a.info.deviceId, z.info.deviceId])
  })

  test('says what the daemon has when nothing matches', async () => {
    await daemon()
    await expect(bridge({ transport: 'daemon' })).rejects.toThrow('No app is connected to the daemon')
    await expect(bridge()).rejects.toThrow(/Nothing is listening on 127[\s\S]*No app is connected to the daemon/)
  })

  test('the connect signal stops bounding a link once it is open', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const attempt = new AbortController()
    const conn = await connectDaemon(undefined, attempt.signal)
    cleanups.push(() => conn.close())
    attempt.abort()
    await new Promise((r) => setTimeout(r, 50))
    expect(await conn.call('who', [], 2000)).toMatchObject({ ok: true, value: { id: app.info.deviceId } })
  })

  test('forwards events and tool changes to attached clients', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const conn = await connectDaemon()
    cleanups.push(() => conn.close())
    const event = new Promise((resolve) => conn.onEvent?.((name, data) => resolve([name, data])))
    app.send({ type: 'toolsChanged', tools: [{ name: 'fresh' }] })
    app.send({ type: 'event', name: 'moved', data: 7 })
    expect(await event).toEqual(['moved', 7])
    expect(conn.device.tools).toEqual([{ name: 'fresh' }])
  })

  test('flows, repl and MCP work over it', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const b = await bridge()
    const [run] = await runFlows(
      b,
      [{ file: 'f', name: 'f', module: { default: async ({ call }) => void (await call('who')) } }],
      { print: () => {} },
    )
    expect(run?.status).toBe('passed')

    const input = new PassThrough()
    const output = new PassThrough()
    let printed = ''
    output.on('data', (chunk) => {
      printed += chunk
    })
    const repl = runRepl(b, { input, output, tty: false })
    input.end('who 5\n')
    await repl
    expect(printed).toContain(app.info.deviceId)

    const requests = new PassThrough()
    const replies = new PassThrough()
    let out = ''
    replies.on('data', (chunk) => {
      out += chunk
    })
    const server = startMcpServer({
      input: requests,
      output: replies,
      connect: () => connect({ metro: METRO }),
      pollMs: 0,
      log: () => {},
    })
    const rpc = (id: number, method: string, params: unknown = {}) =>
      requests.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    rpc(2, 'tools/call', { name: 'who', arguments: {} })
    const until = Date.now() + 5000
    while (!out.includes('"id":2') && Date.now() < until) await Bun.sleep(20)
    expect(out.split('\n').find((l) => l.includes('"id":2'))).toContain(app.info.deviceId)
    requests.end()
    await server.done
  })

  test('the socket is 0600, one daemon runs at a time, and stop removes it', async () => {
    const d = await daemon()
    if (process.platform !== 'win32') expect(statSync(d.socket).mode & 0o777).toBe(0o600)
    await expect(runAppDaemon({ port: 0 })).rejects.toThrow('already running')
    await d.stop()
    expect(existsSync(d.socket)).toBe(false)
  })

  test.skipIf(process.platform === 'win32')('the command removes its socket on SIGINT and SIGTERM', async () => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const child = spawn(process.execPath, [join(import.meta.dir, '../../cli.ts'), 'daemon', '--port', '0'], {
        env: { ...process.env, AGENT_BRIDGE_STATE_DIR: stateDir },
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      cleanups.push(() => child.kill('SIGKILL'))
      let out = ''
      await new Promise<void>((resolve) =>
        child.stdout.on('data', (chunk) => {
          out += chunk
          if (out.includes('CLI and MCP socket')) resolve()
        }),
      )
      expect(existsSync(daemonSocket())).toBe(true)
      const code = new Promise((resolve) => child.once('exit', resolve))
      child.kill(signal)
      expect(await code).toBe(0)
      expect(existsSync(daemonSocket())).toBe(false)
    }
  })

  test('drops an app that does not answer when a client attaches', async () => {
    const d = await daemon({ attachMs: 300 })
    const dead = fakeApp(d, { deaf: true })
    await dead.welcomed
    await expect(connectDaemon()).rejects.toThrow('did not answer')
    await dead.closed
    expect(await listDevices({ metro: METRO })).toEqual([])
  })

  test('keeps an app that is busy with a call when another client attaches', async () => {
    const d = await daemon({ attachMs: 300 })
    const app = fakeApp(d, { tools: [{ name: 'hang' }, { name: 'bridge.ping' }] })
    await app.welcomed
    const first = await bridge()
    first.call('hang').catch(() => {})
    await Bun.sleep(50)
    app.mute()
    await expect(connectDaemon()).rejects.toThrow('busy')
    expect(app.ws.readyState).toBe(WebSocket.OPEN)
  })

  test('limits what a socket can send, before and after hello', async () => {
    const d = await daemon()
    const raw = async () => {
      const ws = new WebSocket(d.url)
      cleanups.push(() => ws.terminate())
      ws.on('error', () => {})
      const closed = new Promise<boolean>((resolve) => ws.once('close', () => resolve(true)))
      await new Promise((resolve) => ws.once('open', resolve))
      return { ws, closed }
    }
    const big = await raw()
    big.ws.send(JSON.stringify({ type: 'newer', pad: 'x'.repeat(65 * 1024) }))
    expect(await Promise.race([big.closed, Bun.sleep(1000).then(() => false)])).toBe(true)

    const app = fakeApp(d)
    await app.welcomed
    app.send({ type: 'event', name: 'shot', data: 'x'.repeat(5 * 1024 * 1024) })
    await Bun.sleep(200)
    expect(app.ws.readyState).toBe(WebSocket.OPEN)
    app.send({ type: 'event', name: 'flood', data: 'x'.repeat(17 * 1024 * 1024) })
    await app.closed
  })

  test('caps the sockets waiting to say hello', async () => {
    const d = await daemon()
    let open = 0
    for (let i = 0; i < 20; i++) {
      const ws = new WebSocket(d.url)
      cleanups.push(() => ws.terminate())
      ws.on('error', () => {})
      ws.on('open', () => open++)
      ws.on('close', () => open--)
    }
    await Bun.sleep(300)
    expect(open).toBe(16)
  })

  test('wants a long token, and is slow to refuse a wrong one', async () => {
    await expect(runAppDaemon({ port: 0, token: 'fifteen-chars-x' })).rejects.toThrow('at least 16')
    const d = await daemon({ token: TOKEN })
    const started = Date.now()
    const app = fakeApp(d, { token: 'a-wrong-test-token' })
    app.ws.once('open', () => app.send({ type: 'hello', protocolVersion: 1, token: TOKEN, device: app.info }))
    await expect(app.welcomed).rejects.toThrow('wrong or missing token')
    expect(Date.now() - started).toBeGreaterThanOrEqual(450)
    expect(app.received.map((m) => m.type)).toEqual(['error'])
  })

  test('--token auto makes one and prints it', async () => {
    const child = spawn(process.execPath, [join(import.meta.dir, '../../cli.ts'), 'daemon', '--port', '0', '--token', 'auto'], {
      env: { ...process.env, AGENT_BRIDGE_STATE_DIR: stateDir },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    cleanups.push(() => child.kill('SIGKILL'))
    let out = ''
    await new Promise<void>((resolve) =>
      child.stdout.on('data', (chunk) => {
        out += chunk
        if (out.includes('CLI and MCP socket')) resolve()
      }),
    )
    const token = /daemonTransport\(\{ token: '([\w-]+)' \}\)/.exec(out)?.[1] as string
    expect(token).toHaveLength(32)
    expect(out.split(token)).toHaveLength(2)
    const url = /ws:\/\/[\d.:]+/.exec(out)?.[0] as string
    await fakeApp({ url } as AppDaemon, { token }).welcomed
    const code = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGTERM')
    await code
  })

  test('a pin goes back to its own install when two apps share a name', async () => {
    const d = await daemon({ probeMs: 200 })
    const a = fakeApp(d, { installId: 'install-a' })
    await a.welcomed
    const b = fakeApp(d, { installId: 'install-b' })
    await b.welcomed
    const pin = { name: 'Demo', platform: 'ios', runtime: 'ios', installId: 'install-a' }
    const first = await connectDaemon(undefined, undefined, pin)
    cleanups.push(() => first.close())
    expect(first.pin).toEqual(pin)
    expect(first.device.deviceId).toBe(a.info.deviceId)
    await a.close()
    const waiting = connectDaemon(undefined, undefined, pin)
    await Bun.sleep(100)
    const back = fakeApp(d, { installId: 'install-a' })
    const again = await waiting
    cleanups.push(() => again.close())
    expect(again.device.deviceId).toBe(back.info.deviceId)
  })

  test('a pin never moves to an install that ran beside it, but follows a new one', async () => {
    const d = await daemon({ probeMs: 100 })
    const a = fakeApp(d, { installId: 'js-1' })
    await a.welcomed
    const session = await runSessionDaemon({ name: 'twin', metro: METRO, idleMs: 0, healthMs: 0, timeoutMs: 2000 })
    cleanups.push(() => session.stop(true))
    const client = await connectSession({ name: 'twin' })
    cleanups.push(() => client.close())
    await a.close()
    // A JS reload: a new install id, since it lives in memory.
    const reloaded = fakeApp(d, { installId: 'js-2' })
    await reloaded.welcomed
    await client.call('bridge.ping')
    const other = fakeApp(d, { installId: 'other' })
    await other.welcomed
    await Bun.sleep(200)
    await reloaded.close()
    const pin = { name: 'Demo', platform: 'ios', runtime: 'ios', installId: 'js-2' }
    await expect(connectDaemon(undefined, undefined, pin)).rejects.toThrow('is not connected to the daemon')
    const call = client.call<{ id: string }>('who').catch((error: Error) => error.message)
    expect(await call).toBeString()
  }, 30_000)

  test('forgets a call the client gave up on', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const socket = createConnection(d.socket)
    cleanups.push(() => socket.destroy())
    let out = ''
    socket.on('data', (chunk) => {
      out += chunk
    })
    const say = (m: unknown) => socket.write(`${JSON.stringify(m)}\n`)
    say({ id: 1, op: 'attach', deviceId: app.info.deviceId })
    await Bun.sleep(100)
    say({ id: 2, op: 'call', call: { id: 'c1', tool: 'hang' } })
    await Bun.sleep(100)
    say({ id: 3, op: 'cancel', request: 2 })
    await Bun.sleep(50)
    const sent = app.received.find((m) => m.type === 'call')
    app.send({ type: 'result', id: sent?.id, from: app.info.deviceId, ok: true, ms: 0 })
    await Bun.sleep(100)
    expect(out.trim().split('\n').map((l) => JSON.parse(l).id)).toEqual([1])
  })

  test('the client tells the daemon when a call times out', async () => {
    const ops: Array<Record<string, any>> = []
    const device = { deviceId: 'x', name: 'Demo', platform: 'ios', protocol: 1, tools: [] }
    const fake = createServer((socket) => {
      createInterface({ input: socket }).on('line', (line) => {
        const req = JSON.parse(line)
        ops.push(req)
        if (req.op === 'list') socket.write(`${JSON.stringify({ id: req.id, apps: [device] })}\n`)
        if (req.op === 'attach') socket.write(`${JSON.stringify({ id: req.id, device })}\n`)
      })
    })
    await new Promise<void>((resolve) => fake.listen(daemonSocket(), resolve))
    cleanups.push(() => new Promise((resolve) => fake.close(resolve)))
    const conn = await connectDaemon()
    cleanups.push(() => conn.close())
    await expect(conn.call('hang', [], 50)).rejects.toThrow('No reply')
    await Bun.sleep(50)
    const call = ops.find((o) => o.op === 'call')
    expect(ops.at(-1)).toMatchObject({ op: 'cancel', request: call?.id })
  })

  test('another app cannot take over a deviceId that still answers', async () => {
    const d = await daemon({ probeMs: 100 })
    const first = fakeApp(d, { deviceId: 'same' })
    await first.welcomed
    await expect(fakeApp(d, { deviceId: 'same' }).welcomed).rejects.toThrow('already connected')
    expect(first.ws.readyState).toBe(WebSocket.OPEN)
  })

  test('a deviceId that stopped answering is replaced', async () => {
    const d = await daemon({ probeMs: 100 })
    const dead = fakeApp(d, { deviceId: 'same', deaf: true })
    await dead.welcomed
    await fakeApp(d, { deviceId: 'same' }).welcomed
    await dead.closed
  })

  test('does not wait for an app on behalf of a client that already left', async () => {
    const gone = new AbortController()
    gone.abort()
    const started = Date.now()
    await waitUntil(new Set(), () => false, 2000, gone.signal)
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('--open over a reload', () => {
  const page = (d: AppDaemon) =>
    fakeApp(d, { platform: 'web', runtime: 'web', installId: 'open-abc', openId: 'abc' })

  test('connects by install id when a reload changed the deviceId, and again after another', async () => {
    const d = await daemon()
    const first = page(d)
    await first.welcomed
    await first.close()
    // Gone between check-in and the first connect.
    let next: ReturnType<typeof page> | undefined
    setTimeout(() => (next = page(d)), 150)
    const stop = new AbortController()
    const b = await bridge({ device: 'open-abc', transport: 'daemon', follow: stop.signal } as never)
    expect(await b.call<unknown>('who')).toMatchObject({ id: next!.info.deviceId })
    await next!.close()
    setTimeout(() => (next = page(d)), 150)
    await new Promise((r) => setTimeout(r, 30))
    expect(await b.call<unknown>('who')).toMatchObject({ id: next!.info.deviceId })
  })

  test('once stopped, calls fail with why instead of waiting', async () => {
    const d = await daemon()
    const app = page(d)
    await app.welcomed
    const stop = new AbortController()
    const b = await bridge({ device: 'open-abc', transport: 'daemon', follow: stop.signal } as never)
    const hung = b.call('hang')
    const failed = hung.then(String, (error: Error) => error.message)
    await new Promise((r) => setTimeout(r, 30))
    await app.close()
    stop.abort(new Error('The browser closed: it crashed'))
    expect(await failed).toContain('The browser closed: it crashed')
    await expect(b.call('who')).rejects.toThrow('The browser closed: it crashed')
  })

  test('a session for the page starts when the reload changed the deviceId', async () => {
    const d = await daemon()
    const first = page(d)
    await first.welcomed
    await first.close()
    let next: ReturnType<typeof page> | undefined
    setTimeout(() => (next = page(d)), 150)
    const session = await runSessionDaemon({ name: 'opened', appId: 'open-abc', transport: 'daemon', metro: METRO, idleMs: 0, healthMs: 0 })
    cleanups.push(() => session.stop())
    expect(session.state.device.deviceId).toBe(next!.info.deviceId)
  })

  const tabOf = (d: AppDaemon, installId: string) =>
    fakeApp(d, { platform: 'web', runtime: 'web', installId, openId: 'abc' })

  async function duplicated(firstId: string, copyId: string) {
    const d = await daemon()
    const first = tabOf(d, firstId)
    await first.welcomed
    const stop = new AbortController()
    const b = await bridge({ device: firstId, transport: 'daemon', follow: stop.signal } as never)
    const copy = tabOf(d, copyId)
    await copy.welcomed
    const who = async () => (await b.call<{ id: string }>('who')).id
    expect(await who()).toBe(first.info.deviceId)
    await first.close()
    return { d, who }
  }

  test('a run stays on its tab when a duplicate appears mid-run', async () => {
    const { d, who } = await duplicated('open-abc-1', 'open-abc-2')
    let next: ReturnType<typeof tabOf> | undefined
    setTimeout(() => (next = tabOf(d, 'open-abc-1')), 150)
    await new Promise((r) => setTimeout(r, 30))
    expect(await who()).toBe(next!.info.deviceId)
  })

  test('a tab that lost its window.name is followed by open id, past the duplicate', async () => {
    const { d, who } = await duplicated('open-abc-1', 'open-abc-2')
    let next: ReturnType<typeof tabOf> | undefined
    setTimeout(() => (next = tabOf(d, 'open-abc-3')), 150)
    await new Promise((r) => setTimeout(r, 30))
    expect(await who()).toBe(next!.info.deviceId)
  })

  test('two tabs that share an install id never fail a run', async () => {
    const { d, who } = await duplicated('open-abc', 'open-abc')
    const next = tabOf(d, 'open-abc')
    await next.welcomed
    await new Promise((r) => setTimeout(r, 30))
    expect(await who()).toBe(next.info.deviceId)
  })
})
