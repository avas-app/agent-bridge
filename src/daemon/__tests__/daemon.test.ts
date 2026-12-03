import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { PassThrough } from 'node:stream'
import WebSocket from 'ws'

import { connect, listDevices } from '../../client/index'
import { runFlows } from '../../client/flow'
import { runRepl } from '../../client/repl'
import { connectSession } from '../../client/session/client'
import { runSessionDaemon } from '../../client/session/daemon'
import { startMcpServer } from '../../mcp/server'
import type { DeviceInfo } from '../../shared/protocol'
import { type AppDaemon, runAppDaemon } from '../server'
import { daemonSocket } from '../protocol'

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
      if (deaf) return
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
    const d = await daemon({ host: '0.0.0.0', token: 's3cret' })
    expect(d.url).toBe(`ws://0.0.0.0:${d.port}`)
  })

  test('refuses a wrong or missing token', async () => {
    const d = await daemon({ token: 's3cret' })
    for (const token of ['nope', undefined]) {
      const app = fakeApp(d, { token })
      await expect(app.welcomed).rejects.toThrow('wrong or missing token')
      expect(app.received).toEqual([{ type: 'error', code: 'unauthorized', message: 'wrong or missing token' }])
    }
    expect(await listDevices({ metro: METRO })).toEqual([])
    await fakeApp(d, { token: 's3cret' }).welcomed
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

  test('forwards events and tool changes to attached clients', async () => {
    const d = await daemon()
    const app = fakeApp(d)
    await app.welcomed
    const { connectDaemon } = await import('../../client/daemon')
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
    expect(statSync(d.socket).mode & 0o777).toBe(0o600)
    await expect(runAppDaemon({ port: 0 })).rejects.toThrow('already running')
    await d.stop()
    expect(existsSync(d.socket)).toBe(false)
  })

  test('the command removes its socket on SIGINT and SIGTERM', async () => {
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
})
