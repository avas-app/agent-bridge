import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import { type Server as NetServer, type AddressInfo, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { version } from '../../../../package.json'
import { startFakeMetro } from '../../client/__tests__/fake-metro'
import { probe } from '../../client/metro-hint'
import { createRegistry } from '../../../core/registry'
import { cdpTransport } from '../../../core/transports/cdp-transport'
import { PROTOCOL_VERSION } from '../../../shared/protocol'
import { sessionFiles, writePrivate } from '../../session/state'
import { doctor, doctorCommand, formatChecks } from '../doctor'

const cleanups: Array<() => unknown> = []
const saved = { ports: probe.ports, state: process.env.AGENT_BRIDGE_STATE_DIR, metro: process.env.AGENT_BRIDGE_METRO }
let tmp = ''

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ab-doctor-'))
  process.env.AGENT_BRIDGE_STATE_DIR = join(tmp, 'state')
  delete process.env.AGENT_BRIDGE_METRO
  probe.ports = []
})
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
  probe.ports = saved.ports
  for (const [key, value] of [['AGENT_BRIDGE_STATE_DIR', saved.state], ['AGENT_BRIDGE_METRO', saved.metro]] as const)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  rmSync(tmp, { recursive: true, force: true })
})

function project(files: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmp, 'app-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return dir
}

const installed = (v = version) => ({ 'node_modules/@avasapp/agent-bridge/package.json': { version: v } })
const rnApp = (extra: Record<string, unknown> = {}) =>
  project({
    'package.json': { dependencies: { 'react-native': '1', '@avasapp/agent-bridge': '1' } },
    'src/dev/agent-bridge.tsx': 'useAgentBridge({})',
    ...installed(),
    ...extra,
  })

async function listen(server: Server | NetServer, at: number | string = 0) {
  await new Promise<void>((r) => (typeof at === 'string' ? server.listen(at, r) : server.listen(at, '127.0.0.1', r)))
  cleanups.push(() => new Promise((r) => server.close(r)))
  return server.address() as AddressInfo
}

async function metroWith(titles: string[]) {
  const server = createServer((req, res) => {
    if (req.url === '/status') res.end('packager-status:running')
    else if (req.url === '/json/list')
      res.end(JSON.stringify(titles.map((title) => ({ title, webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' }))))
    else {
      res.statusCode = 404
      res.end()
    }
  })
  return `127.0.0.1:${(await listen(server)).port}`
}

const of = async (options: Parameters<typeof doctor>[0]) => {
  const checks = await doctor(options)
  return Object.fromEntries(checks.map((c) => [c.name, c]))
}

describe('doctor', () => {
  test('everything down fails quickly and names the fixes', async () => {
    const t0 = performance.now()
    const checks = await of({ dir: rnApp(), metro: '127.0.0.1:1' })
    expect(performance.now() - t0).toBeLessThan(10_000)
    expect(checks.node?.status).toBe('ok')
    expect(checks.package?.status).toBe('ok')
    expect(checks.bridge?.status).toBe('ok')
    expect(checks.metro).toMatchObject({ status: 'fail', fix: expect.stringContaining('--metro') })
    expect(checks.app?.status).toBe('fail')
    expect(checks.daemon).toBeUndefined()
    expect(checks.session?.status).toBe('ok')
  })

  test('says where Metro is when it is not on the chosen host', async () => {
    const other = await metroWith(['Sprout'])
    probe.ports = [Number(other.split(':')[1])]
    const checks = await of({ dir: rnApp(), metro: '127.0.0.1:1' })
    expect(checks.metro?.message).toContain(`but does on ${other} (Sprout)`)
    expect(checks.metro?.fix).toContain(`--metro ${other}`)
  })

  test('a debugger target without the bridge is called out', async () => {
    const checks = await of({ dir: rnApp(), metro: await metroWith(['Sprout']) })
    expect(checks.metro?.status).toBe('ok')
    expect(checks.app).toMatchObject({ status: 'fail', fix: expect.stringContaining('release build') })
    expect(checks.app?.message).toContain('Sprout')
  })

  test('an app that answers over CDP, and a session holding the debugger', async () => {
    const fake = await startFakeMetro()
    cleanups.push(fake.close)
    const registry = createRegistry(() => ({ 'demo.a': () => 1 }))
    let calls = 0
    const stop = cdpTransport().start({
      info: () => ({ deviceId: 'd1', name: 'sprout', platform: 'ios', protocol: PROTOCOL_VERSION, tools: registry.list() }),
      dispatch: (call) => (calls++, registry.dispatch(call, 'd1')),
    })
    cleanups.push(() => stop?.())
    const dir = rnApp()
    const checks = await of({ dir, metro: fake.metro })
    expect(checks.app).toMatchObject({ status: 'ok', message: 'sprout (app.test (Fake Phone) [Fake Phone]) (ios), 1 tool, via cdp' })
    expect(calls).toBe(0)

    const files = sessionFiles('default')
    const device = { deviceId: 'd1', name: 'sprout (app.test (Fake Phone) [Fake Phone])', platform: 'ios' }
    const state = { name: 'default', pid: process.pid, socket: files.socket, project: dir, transport: 'cdp', metro: fake.metro, device }
    await listen(
      createNetServer((socket) =>
        socket.on('data', () => socket.write(`${JSON.stringify({ id: 1, state, transport: 'cdp', device: { ...device, tools: [{}, {}] } })}\n`)),
      ),
      files.socket,
    )
    writePrivate(files.state, JSON.stringify(state))
    const held = await of({ dir, metro: fake.metro })
    expect(held.session).toMatchObject({ status: 'ok', message: expect.stringContaining('connected') })
    expect(held.app?.message).toContain('2 tools, via cdp')
  })

  test('old Node, a missing package and a missing bridge file', async () => {
    const dir = project({ 'package.json': { dependencies: { 'react-native': '1' } } })
    const checks = await of({ dir, metro: '127.0.0.1:1', nodeVersion: '18.20.0' })
    expect(checks.node?.status).toBe('fail')
    expect(checks.package).toMatchObject({ status: 'fail', fix: 'npx @avasapp/agent-bridge init' })
    expect(checks.bridge?.status).toBe('warn')
  })

  test('another installed version is a warning', async () => {
    const dir = rnApp(installed('0.0.1'))
    expect((await of({ dir, metro: '127.0.0.1:1' })).package?.status).toBe('warn')
  })

  test('a web project skips Metro and needs the daemon', async () => {
    const dir = project({ 'package.json': { dependencies: { 'react-dom': '1' } }, ...installed() })
    const checks = await of({ dir })
    expect(checks.metro).toBeUndefined()
    expect(checks.daemon).toMatchObject({ status: 'fail', fix: 'agent-bridge daemon' })
  })

  test('a session that does not answer is a warning', async () => {
    const dir = rnApp()
    const hung = createNetServer((socket) => void socket.resume())
    const files = sessionFiles('default')
    await listen(hung, files.socket)
    writePrivate(
      files.state,
      JSON.stringify({ name: 'default', pid: process.pid, socket: files.socket, project: dir, transport: 'cdp', metro: 'x:1', device: {} }),
    )
    const checks = await of({ dir, metro: '127.0.0.1:1' })
    expect(checks.session).toMatchObject({ status: 'warn', fix: expect.stringContaining('session stop --name default') })
  }, 15_000)

  test('exits 1 only on a fail, and --json is one object', async () => {
    const lines: string[] = []
    const log = console.log
    console.log = (text: string) => void lines.push(text)
    try {
      expect(await doctorCommand({ dir: rnApp(), metro: '127.0.0.1:1', json: true })).toBe(1)
    } finally {
      console.log = log
    }
    expect(JSON.parse(lines.join(''))).toMatchObject({ ok: false, checks: expect.any(Array) })
    expect(formatChecks([{ name: 'app', status: 'fail', message: 'No app answers', fix: 'Open it' }])).toBe(
      'fail  app      No app answers\n               fix: Open it',
    )
  })
})
