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
import { daemonSocket } from '../../daemon/protocol'
import { sessionFiles, writePrivate } from '../../session/state'
import { doctor, doctorCommand, formatChecks } from '../doctor'

const cleanups: Array<() => unknown> = []
const saved = {
  ports: probe.ports,
  state: process.env.AGENT_BRIDGE_STATE_DIR,
  metro: process.env.AGENT_BRIDGE_METRO,
  node: process.env.AGENT_BRIDGE_NODE,
}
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
  for (const [key, value] of [['AGENT_BRIDGE_STATE_DIR', saved.state], ['AGENT_BRIDGE_METRO', saved.metro], ['AGENT_BRIDGE_NODE', saved.node]] as const)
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

/** A Metro with these debugger targets that counts the debuggers opened on it. */
async function countingMetro(titles: string[]) {
  const opened = { count: 0 }
  const server = createServer((req, res) => {
    if (req.url === '/status') res.end('packager-status:running')
    else if (req.url === '/json/list') {
      const { port } = server.address() as AddressInfo
      res.end(JSON.stringify(titles.map((title) => ({ title, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/inspector/debug` }))))
    } else {
      res.statusCode = 404
      res.end()
    }
  })
  server.on('upgrade', (req, socket) => {
    if (req.url?.startsWith('/inspector/')) opened.count++
    socket.destroy()
  })
  const { port } = await listen(server)
  return { metro: `127.0.0.1:${port}`, port, opened }
}

type FakeApp = { name: string; platform?: string; runtime?: string }

const device = ({ name, platform = 'web', runtime }: FakeApp) => ({ deviceId: `id-${name}`, name, platform, runtime, protocol: PROTOCOL_VERSION, tools: [] })

async function fakeDaemon(apps: FakeApp[]) {
  await listen(
    createNetServer((socket) =>
      socket.on('data', (data) => {
        const { id } = JSON.parse(String(data))
        socket.write(`${JSON.stringify({ id, apps: apps.map(device), listening: '127.0.0.1:8099' })}\n`)
      }),
    ),
    daemonSocket(),
  )
}

type FakeSession = { project: string; transport: string; metro: string; device: { deviceId: string; name: string; platform: string } }

async function fakeSession(name: string, session: FakeSession) {
  const files = sessionFiles(name)
  const state = { name, pid: process.pid, socket: files.socket, ...session }
  await listen(
    createNetServer((socket) =>
      socket.on('data', () =>
        socket.write(`${JSON.stringify({ id: 1, state, transport: session.transport, device: { ...session.device, tools: [{}] } })}\n`),
      ),
    ),
    files.socket,
  )
  writePrivate(files.state, JSON.stringify(state))
}

const webApp = (extra: Record<string, unknown> = {}) =>
  project({
    'package.json': { dependencies: { 'react-dom': '1' } },
    'src/bridge.ts': 'useAgentBridge({})',
    ...installed(),
    ...extra,
  })

async function json(options: Parameters<typeof doctorCommand>[0]) {
  const lines: string[] = []
  const log = console.log
  console.log = (text: string) => void lines.push(text)
  try {
    const code = await doctorCommand({ ...options, json: true })
    return { code, report: JSON.parse(lines.join('\n')) as { ok: boolean; checks: Array<{ name: string; status: string; message: string }> } }
  } finally {
    console.log = log
  }
}

const apps = async (options: Parameters<typeof doctor>[0]) => (await doctor(options)).filter((c) => c.name === 'app')

const of = async (options: Parameters<typeof doctor>[0]) => {
  const checks = await doctor(options)
  return Object.fromEntries(checks.map((c) => [c.name, c]))
}

describe('doctor', () => {
  test('everything down fails quickly and names the fixes', async () => {
    const t0 = performance.now()
    const checks = await of({ dir: rnApp(), metro: '127.0.0.1:1', nodeVersion: '22.0.0' })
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
    const fake = await startFakeMetro()
    cleanups.push(fake.close)
    const checks = await of({ dir: rnApp(), metro: fake.metro })
    expect(checks.metro?.status).toBe('ok')
    expect(checks.app).toMatchObject({ status: 'fail', fix: expect.stringContaining('release build') })
    expect(checks.app?.message).toContain('app.test (Fake Phone)')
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

  test('does not open a debugger held by a session under another host spelling', async () => {
    const { metro, port, opened } = await countingMetro(['Sprout'])
    await fakeSession('other', {
      project: '/elsewhere',
      transport: 'cdp',
      metro: `localhost:${port}`,
      device: { deviceId: 'd9', name: 'other (Sprout)', platform: 'ios' },
    })
    const checks = await of({ dir: rnApp(), metro })
    expect(opened.count).toBe(0)
    expect(checks.app).toMatchObject({ status: 'warn', message: expect.stringContaining('not checked') })
    expect(checks.app?.message).toContain('Sprout')
    expect(checks.app?.message).toContain('"other"')
  })

  test('does not probe when several debugger targets are left', async () => {
    const { metro, opened } = await countingMetro(['One', 'Two'])
    const checks = await of({ dir: rnApp(), metro })
    expect(opened.count).toBe(0)
    expect(checks.app).toMatchObject({ status: 'warn', fix: expect.stringContaining('--device') })
    expect(checks.app?.message).toContain('One; Two')
    await of({ dir: rnApp(), metro, device: 'two' })
    expect(opened.count).toBe(1)
  })

  test('does not probe when an app of the project already answers', async () => {
    const { metro, opened } = await countingMetro(['Sprout'])
    await fakeDaemon([{ name: 'mine', platform: 'ios', runtime: 'rn' }])
    await of({ dir: rnApp(), metro })
    expect(opened.count).toBe(0)
  })

  test('a debugger that cannot be opened is not checked, not failed', async () => {
    const checks = await of({ dir: rnApp(), metro: await metroWith(['Sprout']) })
    expect(checks.app).toMatchObject({ status: 'warn', message: expect.stringContaining('not checked') })
  })

  test("another project's app on the daemon does not count", async () => {
    await fakeDaemon([{ name: 'preview', runtime: 'web' }])
    const checks = await of({ dir: rnApp(), metro: '127.0.0.1:1' })
    expect(checks.metro?.status).toBe('fail')
    expect(checks.app?.status).toBe('fail')
  })

  test('a daemon app of the right kind is only a guess', async () => {
    await fakeDaemon([{ name: 'preview', runtime: 'web' }])
    const dir = webApp({ 'src/bridge.ts': '' })
    const checks = await of({ dir })
    expect(checks.app).toMatchObject({ status: 'warn', message: expect.stringContaining('another project') })
    expect(checks.app?.message).toContain('preview')
    expect(checks.bridge?.status).toBe('warn')
    expect((await of({ dir, device: 'preview' })).app?.status).toBe('ok')
  })

  test("a guess does not downgrade Metro", async () => {
    await fakeDaemon([{ name: 'other-rn', platform: 'ios', runtime: 'rn' }])
    const dir = rnApp()
    expect((await of({ dir, metro: '127.0.0.1:1' })).metro?.status).toBe('fail')
    expect((await of({ dir, metro: '127.0.0.1:1', device: 'other-rn' })).metro?.status).toBe('warn')
  })

  test('every session of the project counts, and --device picks among them', async () => {
    const { metro, opened } = await countingMetro(['One', 'Two'])
    const dir = rnApp()
    for (const [name, title] of [['default', 'One'], ['default-2', 'Two']] as const)
      await fakeSession(name, { project: dir, transport: 'cdp', metro, device: { deviceId: name, name: `app-${title} (${title})`, platform: 'ios' } })
    expect((await apps({ dir, metro })).map((c) => c.status)).toEqual(['ok', 'ok'])
    expect((await apps({ dir, metro, device: 'two' })).map((c) => c.message)).toEqual([expect.stringContaining('app-Two')])
    expect(opened.count).toBe(0)
  })

  test("another project's session on Metro is not checked, not a missing bridge", async () => {
    const { metro } = await countingMetro(['One', 'Two'])
    await fakeSession('other', { project: '/elsewhere', transport: 'cdp', metro, device: { deviceId: 'd', name: 'x (One)', platform: 'ios' } })
    const checks = await of({ dir: rnApp(), metro, device: 'two' })
    expect(checks.app?.status).toBe('warn')
    expect(JSON.stringify(checks.app)).not.toContain('Mount useAgentBridge')
  })

  test('a commented-out daemonTransport does not ask for the daemon', async () => {
    const dir = rnApp({ 'src/dev/agent-bridge.tsx': '// daemonTransport()\n/* daemonTransport() */\nuseAgentBridge({})' })
    expect((await of({ dir, metro: '127.0.0.1:1' })).daemon).toBeUndefined()
  })

  test('no daemon is only a warning when the app answers another way', async () => {
    const fake = await startFakeMetro()
    cleanups.push(fake.close)
    const dir = rnApp({ 'src/dev/agent-bridge.tsx': 'useAgentBridge({ transports: [daemonTransport()] })' })
    await fakeSession('default', { project: dir, transport: 'cdp', metro: fake.metro, device: { deviceId: 'd', name: 'mine (app.test (Fake Phone) [Fake Phone])', platform: 'ios' } })
    expect((await of({ dir, metro: fake.metro })).daemon?.status).toBe('warn')
  })

  test('--dir that does not exist is named', async () => {
    const dir = join(tmp, 'nope')
    const { code, report } = await json({ dir })
    expect(code).toBe(1)
    expect(report.checks).toEqual([expect.objectContaining({ status: 'fail', message: expect.stringContaining(dir) })])
  })

  test('--dir at a native project inside a JS repo checks that folder', async () => {
    const root = project({ 'package.json': { dependencies: { 'react-dom': '1' } }, 'mobile/App.xcodeproj/project.pbxproj': '' })
    const checks = await of({ dir: join(root, 'mobile') })
    expect(checks.package).toBeUndefined()
    expect(checks.daemon?.status).toBe('fail')
  })

  for (const source of ["import { startAgentBridge } from '@avasapp/agent-bridge/web'", 'startAgentBridge({})', "await import('@avasapp/agent-bridge/web')"])
    test(`a web project mounts the bridge with ${source}`, async () => {
      expect((await of({ dir: webApp({ 'src/bridge.ts': source }) })).bridge?.status).toBe('ok')
    })

  test('--json is one document when a check throws', async () => {
    writeFileSync(join(tmp, 'file'), '')
    process.env.AGENT_BRIDGE_STATE_DIR = join(tmp, 'file')
    const { fake, dir } = { fake: await countingMetro(['Sprout']), dir: rnApp() }
    const { code, report } = await json({ dir, metro: fake.metro })
    expect(code).toBe(1)
    expect(report.checks.find((c) => c.name === 'session')?.status).toBe('fail')
    expect(report.checks.find((c) => c.name === 'package')?.status).toBe('ok')
    // The sessions could not be read, so a debugger may be held.
    expect(fake.opened.count).toBe(0)
  })

  // bin.js never hands over to Bun on Windows.
  test.skipIf(process.platform === 'win32')("under Bun the Node check reports the user's Node", async () => {
    const node = join(tmp, 'node')
    writeFileSync(node, '#!/bin/sh\necho v18.19.0\n', { mode: 0o755 })
    process.env.AGENT_BRIDGE_NODE = node
    const dir = rnApp()
    expect((await of({ dir, metro: '127.0.0.1:1' })).node).toMatchObject({ status: 'fail', message: expect.stringContaining('18.19.0') })
    delete process.env.AGENT_BRIDGE_NODE
    expect((await of({ dir, metro: '127.0.0.1:1' })).node).toMatchObject({ status: 'warn', message: expect.stringContaining('not checked') })
  })
})
