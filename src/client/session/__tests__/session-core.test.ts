import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ResultMessage } from '../../../shared/protocol'
import type { Connection } from '../../connection'
import { type SessionOptions, openSession } from '../session'

/** An app behind a Connection: no sockets. `store.set` hands back a journal. */
function fakeApp(deviceId: string) {
  const app = {
    loadId: 'load-1',
    restores: 0,
    closed: 0,
    adopted: [] as unknown[],
    open: async (): Promise<Connection> => ({
      transport: 'expo',
      device: {
        deviceId,
        name: deviceId,
        platform: 'ios',
        protocol: 1,
        loadId: app.loadId,
        tools: [],
      },
      pin: { name: deviceId, platform: 'ios' },
      call: async (tool, args) => {
        const reply = {
          id: '1',
          from: deviceId,
          ok: true,
          value: {},
          ms: 0,
          loadId: app.loadId,
        } as ResultMessage
        if (tool === 'bridge.restore') app.restores++
        if (tool === 'bridge.adopt') app.adopted.push(args[0])
        if (tool === 'store.set')
          return {
            ...reply,
            journal: 1,
            journalData: { store: { [deviceId]: { key: 'old' } } },
          }
        return reply
      },
      close: () => {
        app.closed++
      },
    }),
  }
  return app
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ab-core-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const options = (
  name: string,
  app: ReturnType<typeof fakeApp>,
  extra: Partial<SessionOptions> = {},
): SessionOptions => ({
  name,
  metro: 'localhost:1',
  project: dir,
  idleMs: 0,
  healthMs: 0,
  pid: 1,
  socket: name,
  others: () => [],
  log: () => {},
  open: app.open,
  ...extra,
})

test('stop restores and disconnects; keep leaves the app as it is', async () => {
  for (const keep of [false, true]) {
    const app = fakeApp('dev')
    let closes = 0
    const session = await openSession(
      options('s', app, { onClose: () => closes++ }),
    )
    await session.start()
    const restore = await session.stop(keep)
    expect(app.restores).toBe(keep ? 0 : 1)
    expect(restore === null).toBe(keep)
    expect(app.closed).toBe(1)
    expect(closes).toBe(1)
    expect(await session.done).toBe('stop')
    expect(await session.handle({ id: 1, op: 'tools' })).toEqual({
      id: 1,
      error: 'Session "s" is stopping',
    })
  }
})

test('two sessions in one process keep separate journals', async () => {
  const apps = [fakeApp('a'), fakeApp('b')] as const
  const sessions = await Promise.all(
    apps.map((app, i) => openSession(options(`s${i}`, app))),
  )
  for (const session of sessions) {
    await session.start()
    await session.handle({ id: 1, op: 'call', tool: 'store.set' })
  }
  apps[0].loadId = 'load-2'
  for (const session of sessions)
    await session.handle({ id: 2, op: 'call', tool: 'bridge.pending' })
  expect(apps[0].adopted).toEqual([{ store: { a: { key: 'old' } } }])
  expect(apps[1].adopted).toEqual([])
  apps[1].loadId = 'load-2'
  await sessions[1]!.handle({ id: 3, op: 'call', tool: 'bridge.pending' })
  expect(apps[1].adopted).toEqual([{ store: { b: { key: 'old' } } }])
  await Promise.all(sessions.map((s) => s.stop(true)))
})

test('an idle session restores and tears itself down', async () => {
  const app = fakeApp('dev')
  const states: number[] = []
  const logs: string[] = []
  const session = await openSession(
    options('idle', app, {
      idleMs: 30,
      log: (text) => logs.push(text),
      onStateChange: (state) => states.push(state.lastCallAt),
    }),
  )
  expect(states).toEqual([])
  await session.start()
  // The idle timer is unref'd, so something else has to hold the test open.
  const hold = setTimeout(() => {}, 2000)
  expect(await session.done).toBe('idle')
  clearTimeout(hold)
  expect(app.restores).toBe(1)
  expect(app.closed).toBe(1)
  expect(states.length).toBe(1)
  expect(logs.at(-1)).toContain('stopped (idle)')
})

test('the device is claimed against the sessions the host reports', async () => {
  const app = fakeApp('dev')
  const claimed: Awaited<ReturnType<typeof openSession>>['state'][] = []
  const shared = {
    others: () => claimed,
    onClaim: (state: (typeof claimed)[number]) => claimed.push(state),
  }
  const results = await Promise.allSettled(
    ['first', 'second'].map((name) => openSession(options(name, app, shared))),
  )
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(claimed.map((s) => s.name)).toEqual(['first'])
  expect(app.closed).toBe(1)
  if (results[0]!.status === 'fulfilled') await results[0]!.value.stop(true)
})
