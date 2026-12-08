import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'

import { version } from '../../../package.json'
import { daemonSocket } from '../../daemon/protocol'
import { runAppDaemon } from '../../daemon/server'
import { startFakeApp } from '../../daemon/__tests__/fake-app'
import { leanMcpFlags } from '../args'
import { createRemoteConnector, type RemoteDeps } from '../remote'
import { type Connector, startMcpServer } from '../server'

const ENV = ['AGENT_BRIDGE_STATE_DIR', 'AGENT_BRIDGE_METRO', 'AGENT_BRIDGE_SESSION', 'AGENT_BRIDGE_ON_ACTIVITY']
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const cleanups: Array<() => unknown> = []
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ab-thin-'))
  for (const key of ENV) delete process.env[key]
  process.env.AGENT_BRIDGE_STATE_DIR = dir
  // Nothing listens here, so the Metro transports fail at once.
  process.env.AGENT_BRIDGE_METRO = '127.0.0.1:1'
})
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  rmSync(dir, { recursive: true, force: true })
  for (const key of ENV) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

type Req = { id: number; op: string; [key: string]: any }

type FakeDaemonOptions = {
  /** The `daemon` field of `list`; null leaves it out, as a daemon from before sessions does. */
  info?: { protocol?: number; version?: string; token?: boolean } | null
  /** Refuse daemon.exit, as with a session open. */
  busy?: boolean
}

const device = { deviceId: 'd1', name: 'Demo', platform: 'ios', protocol: 1, tools: [{ name: 'who' }] }

async function fakeDaemon({ info = {}, busy }: FakeDaemonOptions = {}) {
  const seen: Req[] = []
  const sockets = new Set<Socket>()
  let closed = false
  const close = () =>
    new Promise<void>((done) => {
      if (closed) return done()
      closed = true
      server.close(() => done())
      for (const socket of sockets) socket.destroy()
    })
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    createInterface({ input: socket }).on('line', (line) => {
      const req = JSON.parse(line) as Req
      seen.push(req)
      const reply = (body: object) => socket.write(`${JSON.stringify({ id: req.id, ...body })}\n`)
      if (req.op === 'list')
        reply({
          apps: [],
          listening: 'ws://127.0.0.1:8099',
          ...(info && { daemon: { protocol: 2, version, pid: 1, token: false, ...info } }),
        })
      else if (req.op === 'session.open') reply({ name: req.name, state: {} })
      else if (req.op === 'session.info') reply({ device, transport: 'daemon' })
      else if (req.op === 'session.call')
        reply({ result: { id: '1', from: 'd1', ok: true, value: { tool: req.tool, args: req.args }, ms: 0 }, ms: 1 })
      else if (req.op === 'session.stop') reply({ restore: req.keep ? null : { id: 'restore', from: '', ok: true, value: {}, ms: 0 } })
      else if (req.op === 'daemon.exit') {
        if (busy) return void reply({ error: '1 session is open' })
        reply({})
        setTimeout(() => void close(), 10)
      }
    })
  })
  await new Promise<void>((done) => server.listen(daemonSocket(), done))
  cleanups.push(close)
  return {
    seen,
    of: (op: string) => seen.filter((r) => r.op === op),
    push: (message: object) => {
      for (const socket of sockets) socket.write(`${JSON.stringify(message)}\n`)
    },
    close,
  }
}

const localConnector = (): Connector => ({
  connect: async () => ({
    transport: 'daemon',
    device: { ...device, tools: [{ name: 'local.only' }] } as never,
    call: async () => 'local' as never,
    timed: async () => ({ value: 'local' as never, ms: 0, appMs: 0, logs: [] }),
    tools: () => [{ name: 'local.only' }],
    close: () => {},
  }),
  takeNotice: () => undefined,
  sessionName: () => 'local',
  stop: async () => null,
})

function connectorFor(flags: Parameters<typeof createRemoteConnector>[0] = {}, deps: Partial<RemoteDeps> = {}) {
  const logs: string[] = []
  const connector = createRemoteConnector(
    flags,
    { device: flags.device },
    {
      version,
      local: async () => localConnector(),
      spawn: () => Promise.resolve(false),
      startMs: 100,
      log: (line) => logs.push(line),
      ...deps,
    },
  )
  cleanups.push(() => connector.stop())
  return { connector, logs }
}

function mcp(connector: Connector) {
  const input = new PassThrough()
  const output = new PassThrough()
  const server = startMcpServer({
    input,
    output,
    connect: connector.connect,
    takeNotice: connector.takeNotice,
    sessionName: connector.sessionName,
    pushes: connector.pushes,
  })
  cleanups.push(() => server.close())
  const waiting = new Map<number, (message: any) => void>()
  const notes: any[] = []
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.id === undefined) notes.push(message)
    else waiting.get(message.id)?.(message)
  })
  let id = 0
  const rpc = (method: string, params?: object) =>
    new Promise<any>((done) => {
      waiting.set(++id, done)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const tools = async () => (await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name) as string[]
  const call = async (name: string, args: unknown[] = []) =>
    (await rpc('tools/call', { name, arguments: { args } })).result
  return { rpc, tools, call, notes, input }
}

describe('the thin MCP entry', () => {
  test('takes a plain mcp run and leaves the rest to the CLI', () => {
    expect(leanMcpFlags(['mcp', '--keep', '--device', 'x'])).toEqual({ keep: true, device: 'x' })
    expect(leanMcpFlags(['mcp', '--no-session'])).toBeNull()
    expect(leanMcpFlags(['mcp', '--help'])).toBeNull()
    expect(leanMcpFlags(['call', 'who'])).toBeNull()
  })

  test('serves tools through a session the daemon holds', async () => {
    process.env.AGENT_BRIDGE_ON_ACTIVITY = 'true'
    const daemon = await fakeDaemon()
    const client = mcp(connectorFor({ device: 'Demo' }).connector)
    expect(await client.tools()).toEqual(['who', 'agent_bridge_status'])
    const result = await client.call('who', [1])
    expect(JSON.parse(result.content[0].text)).toEqual({ tool: 'who', args: [1] })

    // The env is left out of the matcher: a failure would print every variable in it.
    const { hook, ...open } = daemon.of('session.open')[0] as Req
    expect(open).toMatchObject({
      name: `mcp-${process.pid}`,
      owner: 'client',
      project: resolve(import.meta.dir, '../../..'),
      options: { metro: '127.0.0.1:1', device: 'Demo', idleMs: 0, keep: false },
    })
    expect(hook.command).toBe('true')
    expect(hook.env.AGENT_BRIDGE_STATE_DIR).toBe(dir)
    expect(daemon.of('session.open')).toHaveLength(1)
  })

  test('looks again when the daemon pushes a tool change', async () => {
    const daemon = await fakeDaemon()
    const client = mcp(connectorFor().connector)
    await client.rpc('initialize', {})
    await client.tools()
    const before = daemon.of('session.info').length
    daemon.push({ push: 'session.tools', session: `mcp-${process.pid}`, tools: [] })
    await Bun.sleep(50)
    expect(daemon.of('session.info').length).toBe(before + 1)
  })

  test('says once that its session stopped, then opens a new one', async () => {
    const daemon = await fakeDaemon()
    const client = mcp(connectorFor().connector)
    await client.call('who')
    daemon.push({ push: 'session.gone', session: `mcp-${process.pid}`, reason: 'stop' })
    await Bun.sleep(20)
    expect((await client.call('who')).content[0].text).toContain('stopped')
    expect((await client.call('who')).isError).toBeUndefined()
    expect(daemon.of('session.open')).toHaveLength(2)
  })

  test('says its session stopped when the daemon goes, without starting one on its own', async () => {
    let spawned = 0
    const daemon = await fakeDaemon()
    const { connector } = connectorFor({}, { spawn: async () => (spawned++, false) })
    await connector.connect()
    await daemon.close()
    await Bun.sleep(20)
    expect(connector.takeNotice()).toContain('stopped')
    await expect(connector.connect({ background: true })).rejects.toThrow('No agent-bridge daemon')
    expect(spawned).toBe(0)
  })

  for (const keep of [false, true])
    test(`exit sends session.stop${keep ? ' with keep' : ''}`, async () => {
      const daemon = await fakeDaemon()
      const { connector } = connectorFor({ keep })
      await connector.connect()
      const restore = await connector.stop()
      expect(daemon.of('session.open')[0]?.options.keep).toBe(keep)
      expect(daemon.of('session.stop')).toMatchObject([{ session: `mcp-${process.pid}`, keep }])
      expect(restore ? restore.ok : restore).toBe(keep ? null : true)
    })

  test('runs the session itself when no daemon can be started', async () => {
    const { connector, logs } = connectorFor()
    const client = mcp(connector)
    expect(await client.tools()).toContain('local_only')
    await client.call('local_only')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('in this process')
  })

  test('uses the daemon it starts', async () => {
    let daemon: Awaited<ReturnType<typeof fakeDaemon>> | undefined
    const { connector, logs } = connectorFor(
      {},
      {
        startMs: 2000,
        spawn: () => {
          void fakeDaemon().then((d) => {
            daemon = d
          })
          return new Promise<false>(() => {})
        },
      },
    )
    await connector.connect()
    expect(daemon?.of('session.open')).toHaveLength(1)
    expect(logs).toEqual([])
  })

  for (const [what, options, asked] of [
    ['from before sessions', { info: null }, 0],
    ['older with a session open', { info: { version: '0.0.1' }, busy: true }, 1],
    ['older and started with a token', { info: { version: '0.0.1', token: true } }, 0],
  ] as const)
    test(`keeps the session in process beside a daemon ${what}`, async () => {
      const daemon = await fakeDaemon(options)
      const { connector, logs } = connectorFor()
      const bridge = await connector.connect()
      expect(bridge.tools()).toEqual([{ name: 'local.only' }])
      expect(daemon.of('daemon.exit')).toHaveLength(asked)
      expect(daemon.of('session.open')).toHaveLength(0)
      expect(logs).toHaveLength(1)
    })

  test('replaces an older daemon that holds no session', async () => {
    const old = await fakeDaemon({ info: { version: '0.0.1' } })
    let next: Awaited<ReturnType<typeof fakeDaemon>> | undefined
    const { connector } = connectorFor(
      {},
      {
        startMs: 2000,
        spawn: () => {
          void fakeDaemon().then((d) => {
            next = d
          })
          return new Promise<false>(() => {})
        },
      },
    )
    await connector.connect()
    expect(old.of('daemon.exit')).toHaveLength(1)
    expect(next?.of('session.open')).toHaveLength(1)
  })
})

test('two MCP processes on the real daemon get separate sessions, each restored on exit', async () => {
  const daemon = await runAppDaemon({ port: 0 })
  cleanups.push(() => daemon.stop())
  const apps = ['Alpha', 'Beta'].map((name) =>
    startFakeApp(daemon, {
      name,
      deviceId: `thin-${name}`,
      tools: [{ name: 'who' }, { name: 'bridge.ping' }, { name: 'bridge.restore' }],
    }),
  )
  for (const app of apps) {
    cleanups.push(() => app.ws.terminate())
    await app.welcomed
  }
  const run = (device: string) => {
    const child = spawn(process.execPath, [resolve(import.meta.dir, '../main.ts'), 'mcp', '--device', device], {
      env: process.env,
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    cleanups.push(() => child.kill('SIGKILL'))
    const waiting: Array<(message: any) => void> = []
    createInterface({ input: child.stdout }).on('line', (line) => {
      const message = JSON.parse(line)
      if (message.id !== undefined) waiting.shift()?.(message)
    })
    const rpc = (method: string, params?: object) =>
      new Promise<any>((done) => {
        waiting.push(done)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`)
      })
    const exited = new Promise((done) => child.once('exit', done))
    return { child, rpc, exited }
  }
  const [a, b] = [run('Alpha'), run('Beta')]
  const status = async (client: typeof a) =>
    JSON.parse((await client.rpc('tools/call', { name: 'agent_bridge_status' })).result.content[0].text)
  const [first, second] = [await status(a), await status(b)]
  expect(first).toMatchObject({ connected: true, app: { name: 'Alpha' }, session: `mcp-${a.child.pid}` })
  expect(second).toMatchObject({ connected: true, app: { name: 'Beta' }, session: `mcp-${b.child.pid}` })
  const who = await a.rpc('tools/call', { name: 'who', arguments: {} })
  expect(JSON.parse(who.result.content[0].text).id).toBe('thin-Alpha')

  const restores = (i: number) => apps[i]?.received.filter((m) => m.tool === 'bridge.restore').length
  a.child.stdin.end()
  await a.exited
  expect([restores(0), restores(1)]).toEqual([1, 0])
  // Killed outright: the daemon sees the socket close and restores.
  b.child.kill('SIGKILL')
  for (let i = 0; i < 200 && !restores(1); i++) await Bun.sleep(10)
  expect(restores(1)).toBe(1)
}, 20_000)
