// Every protocol/fixtures case, sent through a running daemon. DAEMON_IMPL=server|bun-server.
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

import { parseDaemonMessage } from '../../src/shared/wire'

const impl = process.env.DAEMON_IMPL ?? 'bun-server'
const { runAppDaemon } = (await import(`../../src/daemon/${impl}`)) as typeof import('../../src/daemon/server')

const dir = mkdtempSync(join(tmpdir(), 'ab-fix-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

type Case = { name: string; message: any }
const read = (kind: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, `../../protocol/fixtures/${kind}.json`), 'utf8'))
const frames = read('frames') as { invalid: string[]; unknown: string[] }
const hello = read('hello') as { valid: Case[]; invalid: Case[] }
const TOKEN = 's3cret-long-enough'

const until = async (ready: () => boolean) => {
  const end = Date.now() + 2000
  while (!ready() && Date.now() < end) await Bun.sleep(2)
  expect(ready()).toBe(true)
}

async function daemon(token?: string) {
  const d = await runAppDaemon({ port: 0, socket: join(dir, 's.sock'), token })
  cleanups.push(() => d.stop())
  return d
}

function socket(url: string) {
  const ws = new WebSocket(url)
  const received: any[] = []
  const state = { closed: undefined as number | undefined }
  ws.onmessage = (e) => {
    // Everything the daemon sends must pass the daemon-side parser.
    expect(parseDaemonMessage(String(e.data))).not.toBeNull()
    received.push(JSON.parse(String(e.data)))
  }
  ws.onclose = (e) => {
    state.closed = e.code
  }
  cleanups.push(() => ws.close())
  const open = new Promise((resolve) => (ws.onopen = resolve))
  return { ws, received, state, open }
}

function client(path: string) {
  const s = createConnection(path)
  const got: any[] = []
  createInterface({ input: s }).on('line', (l) => got.push(JSON.parse(l)))
  cleanups.push(() => s.destroy())
  return { got, say: (m: unknown) => s.write(`${JSON.stringify(m)}\n`) }
}

const device = { deviceId: 'fx', name: 'Demo', platform: 'ios', protocol: 1, tools: [{ name: 'a' }] }

async function joined() {
  const d = await daemon()
  const app = socket(d.url)
  await app.open
  app.ws.send(JSON.stringify({ type: 'hello', protocolVersion: 1, device }))
  await until(() => app.received.some((m) => m.type === 'welcome'))
  const c = client(d.socket)
  c.say({ id: 1, op: 'attach', deviceId: 'fx' })
  await until(() => app.received.some((m) => m.type === 'listTools'))
  app.ws.send(JSON.stringify({ type: 'toolsChanged', tools: device.tools }))
  await until(() => c.got.some((m) => m.id === 1 && m.device))
  c.got.length = 0
  let n = 1
  const call = async (fixture: any = { tool: 'a' }) => {
    const id = ++n
    const before = app.received.filter((m) => m.type === 'call').length
    c.say({ id, op: 'call', call: { ...fixture, id: fixture.id ?? 'x' } })
    await until(() => app.received.filter((m) => m.type === 'call').length > before)
    return { id, sent: app.received.filter((m) => m.type === 'call').at(-1) }
  }
  /** Proves what was sent before it has been handled, and the app is still connected. */
  const barrier = async () => {
    app.ws.send(JSON.stringify({ type: 'event', name: 'barrier' }))
    await until(() => c.got.some((m) => m.name === 'barrier'))
    c.got.splice(c.got.findIndex((m) => m.name === 'barrier'), 1)
  }
  return { app, c, call, barrier }
}

describe(`fixtures through ${impl}`, () => {
  for (const { name, message } of hello.valid)
    test(`hello valid: ${name}`, async () => {
      const app = socket((await daemon(message.token ? TOKEN : undefined)).url)
      await app.open
      app.ws.send(JSON.stringify(message.token ? { ...message, token: TOKEN } : message))
      await until(() => app.received.length > 0)
      expect(app.received[0]).toEqual({ type: 'welcome', protocolVersion: 1 })
    })

  for (const { name, message } of [
    ...hello.invalid,
    ...frames.invalid.map((f) => ({ name: `frame ${JSON.stringify(f)}`, message: f })),
  ])
    test(`first message refused: ${name}`, async () => {
      const app = socket((await daemon()).url)
      await app.open
      app.ws.send(typeof message === 'string' ? message : JSON.stringify(message))
      await until(() => app.state.closed !== undefined)
      expect(app.state.closed).toBe(1008)
      expect(app.received).toMatchObject([{ type: 'error', code: 'bad-message' }])
    })

  for (const frame of frames.unknown)
    test(`unknown frame ignored before and after hello: ${frame}`, async () => {
      const app = socket((await daemon()).url)
      await app.open
      app.ws.send(frame)
      app.ws.send(JSON.stringify({ type: 'hello', protocolVersion: 1, device }))
      app.ws.send(frame)
      await until(() => app.received.length > 0)
      await Bun.sleep(30)
      expect(app.received).toEqual([{ type: 'welcome', protocolVersion: 1 }])
      expect(app.state.closed).toBeUndefined()
    })

  for (const { name, message } of read('result').valid as Case[])
    test(`result forwarded: ${name}`, async () => {
      const { app, c, call } = await joined()
      const { id, sent } = await call()
      app.ws.send(JSON.stringify({ ...message, id: sent.id }))
      await until(() => c.got.length > 0)
      const { type: _, ...result } = message
      expect(c.got[0]).toEqual({ id, result: { ...result, id: 'x' } })
    })

  for (const { name, message } of read('event').valid as Case[])
    test(`event forwarded: ${name}`, async () => {
      const { app, c } = await joined()
      app.ws.send(JSON.stringify(message))
      await until(() => c.got.length > 0)
      expect(c.got[0]).toEqual({ push: 'event', name: message.name, ...('data' in message && { data: message.data }) })
    })

  for (const { name, message } of read('toolsChanged').valid as Case[])
    test(`toolsChanged forwarded: ${name}`, async () => {
      const { app, c } = await joined()
      app.ws.send(JSON.stringify(message))
      await until(() => c.got.length > 0)
      expect(c.got[0]).toEqual({ push: 'tools', tools: message.tools })
    })

  for (const kind of ['result', 'event', 'toolsChanged'])
    for (const { name, message } of read(kind).invalid as Case[])
      test(`${kind} invalid ignored: ${name}`, async () => {
        const { app, c, call, barrier } = await joined()
        const { sent } = await call()
        app.ws.send(JSON.stringify(message.id === undefined ? message : { ...message, id: sent.id }))
        await barrier()
        expect(c.got).toEqual([])
        expect(app.state.closed).toBeUndefined()
      })

  for (const frame of frames.invalid)
    test(`bad frame from a connected app ignored: ${JSON.stringify(frame)}`, async () => {
      const { app, c, barrier } = await joined()
      app.ws.send(frame)
      await barrier()
      expect(c.got).toEqual([])
      expect(app.state.closed).toBeUndefined()
    })

  for (const { name, message } of read('call').valid as Case[])
    test(`call reaches the app: ${name}`, async () => {
      const { call } = await joined()
      const { type: _, id: __, ...rest } = message
      const { sent } = await call(rest)
      expect(sent).toEqual({ ...rest, type: 'call', id: sent.id })
    })

  // welcome and listTools are checked by every case above; the error codes here.
  test('error codes: unauthorized, protocol, duplicate', async () => {
    const d = await daemon(TOKEN)
    const refused = async (m: object, code: string) => {
      const app = socket(d.url)
      await app.open
      app.ws.send(JSON.stringify({ type: 'hello', protocolVersion: 1, token: TOKEN, device, ...m }))
      await until(() => app.state.closed !== undefined)
      expect(app.received).toMatchObject([{ type: 'error', code }])
    }
    await refused({ token: 'wrong' }, 'unauthorized')
    await refused({ protocolVersion: 2 }, 'protocol')
    const first = socket(d.url)
    await first.open
    first.ws.onmessage = (e) => {
      if (JSON.parse(String(e.data)).type === 'listTools')
        first.ws.send(JSON.stringify({ type: 'toolsChanged', tools: [] }))
    }
    first.ws.send(JSON.stringify({ type: 'hello', protocolVersion: 1, token: TOKEN, device }))
    await Bun.sleep(50)
    await refused({}, 'duplicate')
  })

  // The unix side, which the fixtures don't cover: split and large lines in both directions.
  test('large and split unix-socket lines survive', async () => {
    const { app, barrier } = await joined()
    await barrier()
    const path = join(dir, 's.sock')
    const s = createConnection(path)
    cleanups.push(() => s.destroy())
    const got: any[] = []
    createInterface({ input: s }).on('line', (l) => got.push(JSON.parse(l)))
    s.write('{"id":1,"op":"attach","deviceId":"fx"}\n')
    await until(() => app.received.filter((m) => m.type === 'listTools').length > 1)
    app.ws.send(JSON.stringify({ type: 'toolsChanged', tools: device.tools }))
    await until(() => got.some((m) => m.id === 1))
    s.pause()
    const big = 'café 😀 '.repeat(700_000)
    const line = Buffer.from(`${JSON.stringify({ id: 2, op: 'call', call: { id: 'x', tool: 'a', args: [big] } })}\n`)
    for (let i = 0; i < line.length; i += 99_991) s.write(line.subarray(i, i + 99_991))
    await until(() => app.received.some((m) => m.type === 'call'))
    const sent = app.received.find((m) => m.type === 'call')
    expect(sent.args[0] === big).toBe(true)
    for (let i = 0; i < 2; i++)
      app.ws.send(JSON.stringify({ type: 'event', name: 'big', data: big }))
    app.ws.send(JSON.stringify({ type: 'result', id: sent.id, from: 'fx', ok: true, value: big, ms: 1 }))
    await Bun.sleep(200)
    s.resume()
    await until(() => got.some((m) => m.id === 2))
    expect(got.filter((m) => m.push === 'event' && m.data === big)).toHaveLength(2)
    expect(got.find((m) => m.id === 2).result.value === big).toBe(true)
  })
})
