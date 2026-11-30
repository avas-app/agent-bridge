import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

describe('rounds', () => {
  test('new ids within the window join the round; later ones start a new one', () => {
    let seen = noteSeen(empty(), ['a', 'b'], T0)!
    seen = noteSeen(seen, ['c'], T0 + ROUND_WINDOW_MS - 1)!
    expect(seen.round.n).toBe(1)
    expect(seen.dials.c?.round).toBe(1)
    seen = noteSeen(seen, ['d'], T0 + ROUND_WINDOW_MS)!
    expect(seen.round).toEqual({ n: 2, at: T0 + ROUND_WINDOW_MS })
    expect(seen.dials.d).toEqual({ firstSeen: T0 + ROUND_WINDOW_MS, round: 2 })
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
    expect(seen.dials.a).toEqual({ firstSeen: T0 + 7 * MIN, round: 3 })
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
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }], T0)
    updateSeen(dir, (s) => setKept(s, 'a', true, T0))
    const store = createDialsStore(dir, 0)
    store.record([{ id: 'b', type: 'number', value: 5, original: 1 }], ['b'])
    store.flush()

    const raw = JSON.parse(readFileSync(dialsPath(dir), 'utf8')) as Record<string, unknown>
    expect(Object.keys(raw).sort()).toEqual(['b', 'commit', '~seen'])
    const seen = readSeen(dir)
    expect(seen.dials.a).toEqual({ firstSeen: T0, round: 1, keep: 'manual' })
    expect(seen.dials.b?.touched).toBe(true)
    expect(Object.keys(readDials(dir))).toEqual(['b'])
    expect(readCommit(dir)?.id).toBe('c1')
  })

  test('clearing ids forgets them; clearing everything keeps the seen record', () => {
    recordSeen(dir, [{ id: 'a' }, { id: 'b' }], T0)
    clearDials(dir, ['a'])
    expect(Object.keys(readSeen(dir).dials)).toEqual(['b'])
    clearDials(dir)
    expect(Object.keys(readSeen(dir).dials)).toEqual(['b'])
  })
})

/** A session with two dials on their defaults. */
async function fakeSession() {
  const socket = join(dir, 'app.sock')
  const server: Server = createServer((conn) => {
    conn.on('error', () => {})
    createInterface({ input: conn }).on('line', (line) => {
      const req = JSON.parse(line) as SessionRequest
      const ok = (v: unknown) => ({ id: req.id, result: { id: '', from: '', ok: true, value: v, ms: 0 } })
      const res =
        req.tool === 'dial.list'
          ? ok([
              { id: 'card.gap', type: 'number', value: 12, original: 12 },
              { id: 'card.radius', type: 'number', value: 8, original: 8 },
            ])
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
    expect(readCommit(dir)?.values).toEqual({ 'card.gap': { value: 12, original: 12, type: 'number', kept: true } })
  })
})
