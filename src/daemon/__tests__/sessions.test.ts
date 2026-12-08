import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openLink } from '../../client/daemon'
import { connect } from '../../client/index'
import { connectSession } from '../../client/session/client'
import { runSessionDaemon } from '../../client/session/daemon'
import { listSessions } from '../../client/session/state'
import type { DaemonPush, DaemonResponse, SessionOpenOptions } from '../protocol'
import { type AppDaemon, runAppDaemon } from '../server'
import { type FakeOptions, startFakeApp } from './fake-app'

const stateDir = mkdtempSync(join(tmpdir(), 'ab-hosted-'))
const project = mkdtempSync(join(tmpdir(), 'ab-hosted-project-'))
const previous = process.env.AGENT_BRIDGE_STATE_DIR
beforeAll(() => {
  process.env.AGENT_BRIDGE_STATE_DIR = stateDir
})
afterAll(() => {
  if (previous === undefined) delete process.env.AGENT_BRIDGE_STATE_DIR
  else process.env.AGENT_BRIDGE_STATE_DIR = previous
  rmSync(stateDir, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
})

/** Nothing listens here, so the Metro transports fail at once. */
const METRO = '127.0.0.1:1'
const OPTIONS: SessionOpenOptions = { metro: METRO, transport: 'daemon', healthMs: 0 }

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

async function daemon(options: Parameters<typeof runAppDaemon>[0] = {}) {
  const d = await runAppDaemon({ port: 0, ...options })
  cleanups.push(() => d.stop())
  return d
}

/** An app that journals `store.set`, as the runtime does. */
async function app(d: Pick<AppDaemon, 'url'>, options: FakeOptions = {}) {
  const loadId = options.loadId ?? 'load-1'
  const fake = startFakeApp(d, {
    loadId,
    answer: ({ tool }) => {
      if (tool === 'store.set')
        return { value: {}, journal: 1, journalData: { store: { [options.name ?? 'Demo']: { key: 'old' } } } }
      if (tool === 'bridge.adopt' || tool === 'bridge.pending' || tool === 'bridge.restore')
        return { value: {} }
      return undefined
    },
    ...options,
  })
  cleanups.push(() => fake.ws.terminate())
  await fake.welcomed
  const calls = (tool: string) => fake.received.filter((m) => m.type === 'call' && m.tool === tool)
  return { ...fake, calls }
}

async function client() {
  const link = await openLink()
  cleanups.push(() => link.close())
  const pushes: DaemonPush[] = []
  link.onPush((push) => pushes.push(push))
  const send = (req: Parameters<typeof link.send>[0]) =>
    new Promise<DaemonResponse>((resolve) => link.send(req, resolve))
  const open = (
    name: string,
    owner: 'client' | 'named' = 'client',
    options: SessionOpenOptions = {},
  ) => send({ op: 'session.open', name, project, owner, options: { ...OPTIONS, ...options } })
  const call = (session: string, tool: string, args: unknown[] = []) =>
    send({ op: 'session.call', session, tool, args })
  return { link, pushes, send, open, call }
}

const until = async (ready: () => boolean) => {
  for (let i = 0; i < 300 && !ready(); i++) await Bun.sleep(10)
  expect(ready()).toBe(true)
}

describe('sessions in the app daemon', () => {
  test('the undo journal survives an app reload', async () => {
    const d = await daemon()
    const first = await app(d)
    const c = await client()
    expect((await c.open('s')).state?.transport).toBe('daemon')
    await c.call('s', 'store.set')
    await first.close()
    const second = await app(d, { loadId: 'load-2' })
    const res = await c.call('s', 'bridge.pending')
    expect(res.result?.ok).toBe(true)
    await until(() => second.calls('bridge.adopt').length > 0)
    expect(second.calls('bridge.adopt')[0]?.args).toEqual([{ store: { Demo: { key: 'old' } } }])
    expect(listSessions()[0]?.device.deviceId).toBe(second.info.deviceId)
  })

  test('a client that leaves restores its session; keep skips that', async () => {
    const d = await daemon()
    for (const keep of [false, true]) {
      const target = await app(d, { name: `Keep-${keep}` })
      const c = await client()
      await c.open(`keep-${keep}`, 'client', { keep, device: `Keep-${keep}` })
      c.link.close()
      await until(() => !listSessions().length)
      expect(target.calls('bridge.restore')).toHaveLength(keep ? 0 : 1)
    }
  })

  test('a client session lasts until every client that used it has left', async () => {
    const d = await daemon()
    const target = await app(d)
    const opener = await client()
    const other = await client()
    await opener.open('shared')
    await other.call('shared', 'who')
    opener.link.close()
    await Bun.sleep(100)
    expect((await other.call('shared', 'who')).result?.ok).toBe(true)
    expect(target.calls('bridge.restore')).toHaveLength(0)
    other.link.close()
    await until(() => !listSessions().length)
    expect(target.calls('bridge.restore')).toHaveLength(1)
  })

  test('a named session outlives its client and ends on idle', async () => {
    const d = await daemon()
    const target = await app(d)
    const c = await client()
    await c.open('long', 'named', { idleMs: 400 })
    const watcher = await client()
    await watcher.call('long', 'who')
    c.link.close()
    expect(listSessions().map((s) => s.name)).toEqual(['long'])
    await until(() => watcher.pushes.some((p) => p.push === 'session.gone'))
    expect(watcher.pushes.at(-1)).toEqual({ push: 'session.gone', session: 'long', reason: 'idle' })
    expect(target.calls('bridge.restore')).toHaveLength(1)
    expect(listSessions()).toEqual([])
  })

  test('two clients get two sessions with their own journals', async () => {
    const d = await daemon()
    const apps = [await app(d, { name: 'Alpha' }), await app(d, { name: 'Bravo' })] as const
    const clients = [await client(), await client()] as const
    await clients[0].open('a', 'client', { device: 'Alpha' })
    await clients[1].open('b', 'client', { device: 'Bravo' })
    await clients[0].call('a', 'store.set')
    await clients[1].call('b', 'store.set')
    await apps[0].close()
    const reloaded = await app(d, { name: 'Alpha', loadId: 'load-2' })
    await clients[0].call('a', 'bridge.pending')
    await clients[1].call('b', 'bridge.pending')
    await until(() => reloaded.calls('bridge.adopt').length > 0)
    expect(reloaded.calls('bridge.adopt')[0]?.args).toEqual([{ store: { Alpha: { key: 'old' } } }])
    expect(apps[1].calls('bridge.adopt')).toHaveLength(0)
  })

  test('one device has one session, whichever process holds it', async () => {
    const d = await daemon()
    await app(d)
    const c = await client()
    const both = await Promise.all([c.open('one'), c.open('two')])
    expect(both.filter((r) => r.error)).toHaveLength(1)
    expect(both.find((r) => r.error)?.error).toContain('already belongs to session')
    const winner = both.find((r) => !r.error)?.name as string
    const detached = { metro: METRO, transport: 'daemon' as const, idleMs: 0, healthMs: 0 }
    await expect(runSessionDaemon({ name: 'detached', ...detached })).rejects.toThrow(
      `already belongs to session "${winner}"`,
    )
    await expect(runSessionDaemon({ name: winner, ...detached })).rejects.toThrow('already running')

    await c.send({ op: 'session.stop', session: winner })
    const own = await runSessionDaemon({ name: 'detached', ...detached })
    cleanups.push(() => own.stop(true))
    expect((await c.open('three')).error).toContain('already belongs to session "detached"')
    expect((await c.open('detached')).error).toBe('Session "detached" is already running')
  })

  test('the socket and state file of a hosted session work like a detached one', async () => {
    const d = await daemon()
    const target = await app(d)
    const c = await client()
    await c.open('plain', 'named')
    expect(listSessions()[0]).toMatchObject({ name: 'plain', host: 'daemon', pid: process.pid, project })
    const b = await connectSession({ name: 'plain' })
    expect(await b.call<{ id: string }>('who')).toMatchObject({ id: target.info.deviceId })
    b.close()
    expect((await c.send({ op: 'session.list' })).sessions?.map((s) => s.name)).toEqual(['plain'])
  })

  test('old clients attach and call beside a session', async () => {
    const d = await daemon()
    const target = await app(d)
    const c = await client()
    await c.open('s')
    const b = await connect({ metro: METRO, timeoutMs: 2000 })
    cleanups.push(() => b.close())
    expect(await b.call<{ id: string }>('who')).toMatchObject({ id: target.info.deviceId })
    expect((await c.call('s', 'who')).result?.ok).toBe(true)
  })

  test('a session whose callbacks throw leaves the others and the relay working', async () => {
    const d = await daemon()
    await app(d, { name: 'Alpha' })
    await app(d, { name: 'Bravo' })
    // Writing to a directory throws, in the log and in the state file.
    mkdirSync(join(stateDir, 'broken.log'))
    mkdirSync(join(stateDir, 'broken.json'))
    cleanups.push(() => {
      rmSync(join(stateDir, 'broken.log'), { recursive: true, force: true })
      rmSync(join(stateDir, 'broken.json'), { recursive: true, force: true })
    })
    const c = await client()
    await c.open('fine', 'client', { device: 'Bravo' })
    expect((await c.open('broken', 'client', { device: 'Alpha' })).error).toBeUndefined()
    expect((await c.call('broken', 'who')).result?.ok).toBe(true)
    expect((await c.send({ op: 'session.stop', session: 'broken' })).restore?.ok).toBe(true)
    expect((await c.call('fine', 'who')).result?.ok).toBe(true)
    const b = await connect({ metro: METRO, device: 'Alpha', timeoutMs: 2000 })
    cleanups.push(() => b.close())
    expect(await b.call<unknown>('who')).toBeDefined()
  })

  test('a client that leaves while its session opens leaves nothing behind', async () => {
    const d = await daemon()
    // Known to the daemon but away, so the open below waits for it.
    const first = await app(d)
    const c = await client()
    await c.open('first')
    await c.send({ op: 'session.stop', session: 'first' })
    await first.close()
    const leaving = await client()
    void leaving.open('late')
    await Bun.sleep(50)
    leaving.link.close()
    const back = await app(d)
    await Bun.sleep(300)
    expect(listSessions()).toEqual([])
    expect(back.calls('bridge.restore')).toHaveLength(0)
    expect((await c.send({ op: 'session.list' })).sessions).toEqual([])
    expect((await c.open('late')).error).toBeUndefined()
  })

  test('a line that is not a request leaves the daemon and its sessions running', async () => {
    const d = await daemon()
    await app(d)
    const c = await client()
    const { state } = await c.open('s')
    for (const path of [d.socket, state!.socket]) {
      const raw = createConnection(path)
      await new Promise((resolve) => raw.once('connect', resolve))
      raw.write('null\n7\n')
      await Bun.sleep(50)
      raw.destroy()
    }
    expect((await c.call('s', 'who')).result?.ok).toBe(true)
  })

  test('a stopped session says so before its name can be taken again', async () => {
    const d = await daemon()
    await app(d)
    const c = await client()
    await c.open('s')
    const onItsSocket = await connectSession({ name: 's' })
    cleanups.push(() => onItsSocket.close())
    await c.send({ op: 'session.stop', session: 's' })
    expect(c.pushes).toEqual([{ push: 'session.gone', session: 's', reason: 'stop' }])
    expect((await c.open('s')).error).toBeUndefined()
    await Bun.sleep(100)
    expect(c.pushes).toHaveLength(1)
  })

  test('says when the app offers other tools', async () => {
    const d = await daemon()
    const target = await app(d)
    const c = await client()
    await c.open('s')
    const tools = [...target.info.tools, { name: 'new' }]
    target.send({ type: 'toolsChanged', tools })
    await until(() => c.pushes.length > 0)
    expect(c.pushes[0]).toEqual({ push: 'session.tools', session: 's', tools })
    expect((await c.send({ op: 'session.tools', session: 's' })).device?.tools).toEqual(tools)
  })

  test('stopping the daemon restores every session first', async () => {
    const d = await daemon()
    const apps = [await app(d, { name: 'Alpha' }), await app(d, { name: 'Bravo' })]
    const c = await client()
    await c.open('a', 'client', { device: 'Alpha' })
    await c.open('b', 'named', { device: 'Bravo' })
    await d.stop()
    for (const target of apps) expect(target.calls('bridge.restore')).toHaveLength(1)
    expect(listSessions()).toEqual([])
  })

  test('SIGTERM and SIGINT on the daemon restore every session', async () => {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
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
      const url = /Apps connect to (ws:\S+)/.exec(out)?.[1] as string
      const apps = [await app({ url }, { name: 'Alpha' }), await app({ url }, { name: 'Bravo' })]
      const c = await client()
      expect((await c.open('a', 'client', { device: 'Alpha' })).error).toBeUndefined()
      expect((await c.open('b', 'named', { device: 'Bravo' })).error).toBeUndefined()
      const code = new Promise((resolve) => child.once('exit', resolve))
      child.kill(signal)
      expect(await code).toBe(0)
      for (const target of apps) {
        await target.closed
        expect(target.calls('bridge.restore')).toHaveLength(1)
      }
      expect(listSessions()).toEqual([])
    }
  }, 30_000)

  test("the activity hook runs with the opening client's environment", async () => {
    const d = await daemon()
    await app(d)
    const c = await client()
    const out = join(project, 'hook.out')
    await c.send({
      op: 'session.open',
      name: 's',
      project,
      owner: 'client',
      options: OPTIONS,
      hook: { command: 'echo "$WHOSE" > hook.out', env: { PATH: process.env.PATH ?? '', WHOSE: 'client' } },
    })
    await c.call('s', 'who')
    await until(() => existsSync(out) && readFileSync(out, 'utf8').trim() === 'client')
    expect(listSessions()[0]?.hook).toBe(true)
  })

  test('an idle daemon asks to exit, but not while a session is open', async () => {
    const d = await daemon({ idleMs: 150 })
    let exit: string | undefined
    void d.exit.then((why) => {
      exit = why
    })
    const target = await app(d)
    const c = await client()
    await c.open('s', 'named')
    c.link.close()
    await target.close()
    await Bun.sleep(400)
    expect(exit).toBeUndefined()
    const back = await client()
    await back.send({ op: 'session.stop', session: 's', keep: true })
    back.link.close()
    await until(() => exit === 'idle')
  })

  test('replays protocol/fixtures/daemon/sessions.json', async () => {
    const d = await daemon()
    await app(d, { deviceId: 'fixture-app' })
    const c = await client()
    const file = join(import.meta.dir, '../../../protocol/fixtures/daemon/sessions.json')
    const { steps } = JSON.parse(readFileSync(file, 'utf8').replaceAll('$PROJECT', project)) as {
      steps: Array<{ name: string; request: Parameters<typeof c.send>[0]; reply: object }>
    }
    for (const step of steps) {
      const reply = await c.send(step.request)
      expect({ step: step.name, ...reply }).toMatchObject({ step: step.name, ...step.reply })
      if (!('error' in step.reply)) expect({ step: step.name, error: reply.error }).toEqual({ step: step.name, error: undefined })
    }
    expect(await d.exit).toBe('asked')
  })
})
