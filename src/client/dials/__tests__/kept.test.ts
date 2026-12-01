import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import {
  KEEP_AFTER_MS,
  ROUND_WINDOW_MS,
  type SeenFile,
  clearDials,
  createDialsStore,
  dialsPath,
  keptReason,
  markTouched,
  noteSeen,
  readCommit,
  readDials,
  readSeen,
  recordSeen,
  setKept,
  updateSeen,
  writeCommit,
  writeDials,
} from '../../session/dials-store'
import { encodeLine } from '../../session/protocol'
import type { SessionRequest } from '../../session/protocol'
import type { SessionState } from '../../session/state'
import { createDialsServer } from '../server'

let dir = ''
const closers: Array<() => unknown> = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dials-kept-'))
})
afterEach(async () => {
  while (closers.length) await closers.pop()?.()
  rmSync(dir, { recursive: true, force: true })
})

const empty = (): SeenFile => ({ round: { n: 0, at: 0 }, dials: {} })
const MIN = 60_000
const T0 = 1_000_000_000
const atDefault = (id: string) => ({ id, value: 1, original: 1 })
const writeSource = (ids = ['card.gap', 'card.radius']) =>
  writeFileSync(join(dir, 'App.tsx'), ids.map((id) => `dial.number('${id}', 1)`).join('\n'))

describe('rounds', () => {
  test('new ids within the window join the round; later ones start a new one', () => {
    let seen = noteSeen(empty(), ['a', 'b'], T0)!
    seen = noteSeen(seen, ['c'], T0 + ROUND_WINDOW_MS - 1)!
    expect(seen.round.n).toBe(1)
    expect(seen.dials.c?.round).toBe(1)
    seen = noteSeen(seen, ['d'], T0 + ROUND_WINDOW_MS)!
    expect(seen.round).toEqual({ n: 2, at: T0 + ROUND_WINDOW_MS })
    expect(seen.dials.d).toEqual({ firstSeen: T0 + ROUND_WINDOW_MS, round: 2, src: true })
    expect(noteSeen(seen, ['a', 'd'], T0 + 10 * MIN)).toBeUndefined()
  })

  test('kept after two newer rounds, not after one', () => {
    let seen = noteSeen(empty(), ['a'], T0)!
    seen = noteSeen(seen, ['b'], T0 + 3 * MIN)!
    expect(keptReason(seen, atDefault('a'), T0 + 3 * MIN)).toBeNull()
    seen = noteSeen(seen, ['c'], T0 + 6 * MIN)!
    expect(keptReason(seen, atDefault('a'), T0 + 6 * MIN)).toBe('rounds')
    expect(keptReason(seen, atDefault('b'), T0 + 6 * MIN)).toBeNull()
  })

  test('kept two hours after it was first seen, with no new rounds', () => {
    const seen = noteSeen(empty(), ['a'], T0)!
    expect(keptReason(seen, atDefault('a'), T0 + KEEP_AFTER_MS - 1)).toBeNull()
    expect(keptReason(seen, atDefault('a'), T0 + KEEP_AFTER_MS)).toBe('age')
  })

  test('a dial off its default is never kept', () => {
    const seen = noteSeen(empty(), ['a'], T0)!
    expect(keptReason(seen, { id: 'a', value: 2, original: 1 }, T0 + KEEP_AFTER_MS)).toBeNull()
  })

  test('a touched dial is never kept on its own, even back on its default', () => {
    let seen = noteSeen(empty(), ['a'], T0)!
    seen = markTouched(seen, ['a'], T0 + MIN)!
    seen = noteSeen(seen, ['b'], T0 + 3 * MIN)!
    seen = noteSeen(seen, ['c'], T0 + 6 * MIN)!
    expect(keptReason(seen, atDefault('a'), T0 + 3 * KEEP_AFTER_MS)).toBeNull()
  })
})

describe('Keep and Tune again', () => {
  test('Keep keeps at once; Tune again restarts the clock in the newest round', () => {
    let seen = noteSeen(empty(), ['a'], T0)!
    seen = setKept(seen, 'a', true, T0 + MIN)
    expect(keptReason(seen, atDefault('a'), T0 + MIN)).toBe('manual')

    seen = noteSeen(seen, ['b'], T0 + 3 * MIN)!
    seen = noteSeen(seen, ['c'], T0 + 6 * MIN)!
    seen = setKept(seen, 'a', false, T0 + 7 * MIN)
    expect(seen.dials.a).toEqual({ firstSeen: T0 + 7 * MIN, round: 3, src: true })
    expect(keptReason(seen, atDefault('a'), T0 + 7 * MIN)).toBeNull()
    seen = noteSeen(seen, ['d'], T0 + 10 * MIN)!
    seen = noteSeen(seen, ['e'], T0 + 13 * MIN)!
    expect(keptReason(seen, atDefault('a'), T0 + 13 * MIN)).toBe('rounds')
  })

  test('Keep works on a touched dial that is back on its default', () => {
    const seen = setKept(markTouched(noteSeen(empty(), ['a'], T0)!, ['a'], T0)!, 'a', true, T0)
    expect(keptReason(seen, atDefault('a'), T0)).toBe('manual')
  })
})

describe('persistence', () => {
  test('the seen record survives a reload of the state file, beside picks and the commit', () => {
    const commit = { id: 'c1', ids: ['x'], revertOthers: false, values: {}, status: 'requested' as const, at: 1 }
    writeCommit(dir, commit)
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }], [], T0)
    updateSeen(dir, (s) => setKept(s, 'a', true, T0))
    const store = createDialsStore(dir, 0)
    store.record([{ id: 'b', type: 'number', value: 5, original: 1 }], ['b'])
    store.flush()

    const raw = JSON.parse(readFileSync(dialsPath(dir), 'utf8')) as Record<string, unknown>
    expect(Object.keys(raw).sort()).toEqual(['b', 'commit', '~seen'])
    const seen = readSeen(dir)
    expect(seen.dials.a).toEqual({ firstSeen: T0, round: 1, src: true, keep: 'manual' })
    expect(seen.dials.b?.touched).toBe(true)
    expect(Object.keys(readDials(dir))).toEqual(['b'])
    expect(readCommit(dir)?.id).toBe('c1')
  })

  test('clearing ids forgets them; clearing everything keeps the seen record', () => {
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }], [], T0)
    clearDials(dir, ['a'])
    expect(Object.keys(readSeen(dir).dials)).toEqual(['b'])
    clearDials(dir)
    expect(Object.keys(readSeen(dir).dials)).toEqual(['b'])
  })
})

const twoDials = [
  { id: 'card.gap', type: 'number', value: 12, original: 12 },
  { id: 'card.radius', type: 'number', value: 8, original: 8 },
]

/** A session with two dials on their defaults; dial.set answers ok. */
async function fakeSession(dials: unknown[] = twoDials) {
  const socket = join(dir, 'app.sock')
  const server: Server = createServer((conn) => {
    conn.on('error', () => {})
    createInterface({ input: conn }).on('line', (line) => {
      const req = JSON.parse(line) as SessionRequest
      const ok = (v: unknown) => ({ id: req.id, result: { id: '', from: '', ok: true, value: v, ms: 0 } })
      const res =
        req.tool === 'dial.list'
          ? ok(dials)
          : req.tool === 'dial.set'
            ? ok(null)
            : { id: req.id, error: 'nope' }
      conn.write(encodeLine(res))
    })
  })
  await new Promise<void>((r) => server.listen(socket, r))
  closers.push(() => server.close())
  const state: SessionState = {
    name: 'one',
    pid: process.pid,
    socket,
    metro: 'localhost:8081',
    project: dir,
    device: { name: 'Phone', deviceId: 'one', platform: 'ios' },
    transport: 'expo',
    startedAt: 1,
    lastCallAt: 1,
    idleMs: 0,
  }
  return state
}

describe('panel server', () => {
  test('marks kept dials and commits only kept ones with their original value', async () => {
    writeSource()
    const session = await fakeSession()
    let now = T0
    const panel = createDialsServer({ project: dir, key: 'k', sessions: () => [session], now: () => now })
    closers.push(panel.close)
    const { port } = await panel.listen()
    const base = `http://127.0.0.1:${port}`
    const get = async () => ((await (await fetch(`${base}/api/dials?key=k`)).json()) as { dials: Array<{ id: string; kept?: string }> }).dials

    expect((await get()).map((d) => d.kept)).toEqual([undefined, undefined])
    now = T0 + KEEP_AFTER_MS
    expect((await get()).map((d) => d.kept)).toEqual(['age', 'age'])

    const tune = await fetch(`${base}/api/keep?key=k`, { method: 'POST', body: JSON.stringify({ id: 'card.radius', keep: false }) })
    expect(tune.status).toBe(200)
    expect((await get()).map((d) => d.kept)).toEqual(['age', undefined])

    const res = await fetch(`${base}/api/commit?key=k`, { method: 'POST', body: JSON.stringify({ ids: ['card.gap'] }) })
    expect(res.status).toBe(200)
    expect(readCommit(dir)?.values).toEqual({
      'card.gap': { value: 12, original: 12, type: 'number', source: { file: 'App.tsx', line: 1 }, kept: true },
    })
  })
})

describe('review fixes', () => {
  test('a dial with a saved pick is touched, even in a file from before the seen record', () => {
    writeDials(dir, { a: { value: 1, original: 1, type: 'number', history: [1, 3], updatedAt: 1 } })
    const seen = recordSeen(dir, [{ id: 'a' }], [atDefault('a')], T0)
    expect(seen.dials.a?.touched).toBe(true)
    expect(keptReason(readSeen(dir), atDefault('a'), T0 + KEEP_AFTER_MS)).toBeNull()
  })

  test('rounds come from new calls in source, not from dials mounting', () => {
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], [atDefault('a')], T0)
    // Screens B and C mount dials that were in source all along.
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], [atDefault('b')], T0 + 3 * MIN)
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], [atDefault('c')], T0 + 6 * MIN)
    expect(keptReason(readSeen(dir), atDefault('a'), T0 + 6 * MIN)).toBeNull()
    // The agent adds calls twice.
    recordSeen(dir, [{ id: 'a' }, { id: 'd' }], [], T0 + 9 * MIN)
    recordSeen(dir, [{ id: 'a' }, { id: 'd' }, { id: 'e' }], [], T0 + 12 * MIN)
    expect(keptReason(readSeen(dir), atDefault('a'), T0 + 12 * MIN)).toBe('rounds')
  })

  test('a mounted dial missing from source is kept only by Keep', () => {
    recordSeen(dir, [{ id: 'a' }], [atDefault('x')], T0)
    let seen = markTouched(readSeen(dir), [], T0) ?? readSeen(dir)
    seen = setKept(seen, 'x', false, T0)
    expect(keptReason(seen, atDefault('x'), T0 + 3 * KEEP_AFTER_MS)).toBeNull()
    expect(keptReason(setKept(seen, 'x', true, T0), atDefault('x'), T0)).toBe('manual')
  })

  test('a pick and its touched mark land in one write', () => {
    const real = fs.renameSync
    let calls = 0
    const spy = spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      if (++calls === 2) throw new Error('disk full')
      real(a, b)
    }) as typeof fs.renameSync)
    try {
      const store = createDialsStore(dir, 0)
      store.record([{ id: 'b', type: 'number', value: 5, original: 1 }], ['b'])
      store.flush()
      store.flush()
    } finally {
      spy.mockRestore()
    }
    expect(readDials(dir).b?.value).toBe(5)
    expect(readSeen(dir).dials.b?.touched).toBe(true)
  })

  test('the panel marks touched on set, and on a snapshot off the default', async () => {
    writeSource()
    const session = await fakeSession([...twoDials, { id: 'card.pad', type: 'number', value: 4, original: 2 }])
    const panel = createDialsServer({ project: dir, key: 'k', sessions: () => [session], now: () => T0 })
    closers.push(panel.close)
    const { port } = await panel.listen()
    const base = `http://127.0.0.1:${port}`
    await fetch(`${base}/api/dials?key=k`)
    expect(readSeen(dir).dials['card.pad']?.touched).toBe(true)
    expect(readSeen(dir).dials['card.gap']?.touched).toBeUndefined()

    await fetch(`${base}/api/dials/set?key=k`, { method: 'POST', body: JSON.stringify({ id: 'card.gap', value: 12 }) })
    expect(readSeen(dir).dials['card.gap']?.touched).toBe(true)
    await fetch(`${base}/api/dials/set?key=k`, { method: 'POST', body: JSON.stringify({ id: 'card.radius', value: 9, save: false }) })
    expect(readSeen(dir).dials['card.radius']?.touched).toBeUndefined()
  })

  test('Commit treats the ids the panel shows as kept as kept', async () => {
    writeSource()
    const session = await fakeSession()
    const panel = createDialsServer({ project: dir, key: 'k', sessions: () => [session], now: () => T0 })
    closers.push(panel.close)
    const { port } = await panel.listen()
    const res = await fetch(`http://127.0.0.1:${port}/api/commit?key=k`, {
      method: 'POST',
      body: JSON.stringify({ ids: ['card.gap'], kept: ['card.gap'] }),
    })
    expect(res.status).toBe(200)
    expect(readCommit(dir)?.values['card.gap']?.kept).toBe(true)
  })
})
