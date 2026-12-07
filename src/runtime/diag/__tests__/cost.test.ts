// diag runs inside the app: what it costs on a ~1000-component tree, and what it keeps.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import * as React from 'react'

import { heapStats } from 'bun:jsc'

import { devToolsHook, installCommitHook } from '../../commit-hook'
import { fiberRoots } from '../../find-text-core'
import { diagTools } from '../../tools/diag'
import { createDiag, discardRenders, startRenders, stopRenders } from '..'
import { setupReactDom } from './react-dom-harness'

const h = React.createElement
const diag = createDiag({
  roots: () => fiberRoots(devToolsHook()),
  window: () => ({ width: 400, height: 800 }),
})

let dom: Awaited<ReturnType<typeof setupReactDom>>
beforeAll(async () => {
  dom = await setupReactDom()
})
afterAll(async () => {
  await dom.unmountAll()
  dom.restore()
})

function Cell({ label }: { label: string; data: object }) {
  const [on] = React.useState(false)
  return h('li', { 'data-on': on }, label)
}
function Row({ i, data }: { i: number; data: object[] }) {
  return h('ul', null, data.map((d, j) => h(Cell, { key: j, label: `cell ${i}.${j}`, data: d })))
}
function Grid({ data }: { data: object[][] }) {
  return h('div', null, data.map((d, i) => h(Row, { key: i, i, data: d })))
}

function time(fn: () => unknown): number {
  const runs: number[] = []
  for (let i = 0; i < 7; i++) {
    const start = performance.now()
    fn()
    runs.push(performance.now() - start)
  }
  return runs.sort((a, b) => a - b)[3]!
}

/**
 * Collects until under `most` of the refs are alive, and says how many are.
 * React holds on to the last tree it rendered, diag or not, so each round renders
 * another. Several rounds: now and then one is not enough, and a real leak
 * outlasts them all.
 */
async function released(refs: WeakRef<object>[], most: number): Promise<number> {
  let alive = refs.length
  for (let i = 0; i < 10 && alive >= most; i++) {
    const { rerender } = await dom.render(h('ul', null, h('li', null, 'next')))
    await rerender(h('ul', null, h('li', null, `next ${i}`)))
    await dom.unmountAll()
    await collect()
    alive = refs.filter((r) => r.deref()).length
  }
  return alive
}

test('tree and inspect are quick on a 1000-component tree and keep nothing alive', async () => {
  const refs: WeakRef<object>[] = []
  // Its own function, so no local here holds the data once it returns.
  const run = async () => {
    const data = Array.from({ length: 40 }, () =>
      Array.from({ length: 25 }, () => {
        const item = { n: 1 }
        refs.push(new WeakRef(item))
        return item
      }),
    )
    await dom.render(h(Grid, { data }))
    const lastPage = { cursor: '1040', limit: 100 }
    expect(diag.tree(lastPage).nodes).toHaveLength(1)
    const { id } = diag.tree(lastPage).nodes[0]!
    const ms = {
      firstPage: time(() => diag.tree()),
      lastPage: time(() => diag.tree(lastPage)),
      noMatch: time(() => diag.tree({ name: 'nothing' })),
      inspectById: time(() => diag.inspect({ id })),
      inspectByTarget: time(() => diag.inspect({ target: 'cell 39.24' })),
    }
    console.log(
      'diag cost, median ms:',
      Object.entries(ms).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', '),
    )
    // Every component gets an id, the most the id map can hold.
    for (let cursor: string | undefined = '0'; cursor; )
      cursor = diag.tree({ cursor, limit: 100 }).nextCursor
    await dom.unmountAll()
  }
  await run()
  // JavaScriptCore scans the stack conservatively, so a few may linger.
  const alive = await released(refs, refs.length / 20)
  console.log(`diag retention: ${alive} of ${refs.length} prop objects alive after unmount and GC`)
  expect(alive).toBeLessThan(refs.length / 20)
})

async function collect(): Promise<number> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    Bun.gc(true)
  }
  return heapStats().heapSize
}

test('recording adds little to a commit on a 1000-component tree, and idle adds nothing', async () => {
  let all: (n: number) => void = () => {}
  let one: (n: number) => void = () => {}
  function Leaf({ n }: { n: number }) {
    const [own, setOwn] = React.useState(0)
    one = setOwn
    return h('li', null, n + own)
  }
  function Big() {
    const [n, setN] = React.useState(0)
    all = setN
    return h(
      'div',
      null,
      Array.from({ length: 40 }, (_, i) =>
        h(Row, { key: i, i: i + n, data: Array.from({ length: 25 }, () => ({})) }),
      ),
      h(Leaf, { n: 0 }),
    )
  }
  await dom.render(h(Big))
  // The last committed root, replayed: the same walk with none of React's render noise.
  let committed: unknown
  const spy = (r: unknown) => void (committed = r)
  const state = installCommitHook()!
  state.listeners.add(spy)
  const replay = () => {
    const runs: number[] = []
    for (let i = 0; i < 201; i++) {
      const start = performance.now()
      devToolsHook()!.onCommitFiberRoot!(1, committed)
      runs.push(performance.now() - start)
    }
    return runs.sort((a, b) => a - b)[100]!
  }
  const measure = async (update: () => void) => {
    state.listeners.add(spy)
    await dom.act(update)
    state.listeners.delete(spy)
    expect(state.listeners.size).toBe(0)
    const idle = replay()
    startRenders()
    const recording = replay()
    const { renders, commits } = stopRenders()
    return { idle, recording, perCommit: renders / commits }
  }
  const full = await measure(() => all(1))
  const leaf = await measure(() => one(1))
  for (const [name, m] of Object.entries({ 'all rows re-render': full, 'one leaf re-renders': leaf }))
    console.log(
      `diag renders cost, ${name} (${m.perCommit} renders), median ms per commit: idle ${m.idle.toFixed(4)}, recording ${m.recording.toFixed(4)}`,
    )
  expect(full.perCommit).toBeGreaterThan(1000)
  expect(leaf.perCommit).toBe(1)
})

test('stop frees what a recording held', async () => {
  const refs: WeakRef<object>[] = []
  const mount = async () => {
    const types = Array.from({ length: 1000 }, (_, i) => {
      const type = Object.assign(() => null, { displayName: `Made${i}` })
      refs.push(new WeakRef(type))
      return type
    })
    await dom.render(h('div', null, types.map((t, i) => h(t, { key: i }))))
  }
  // Warm up, so code and React's own caches are in the baseline.
  startRenders()
  await mount()
  discardRenders()
  await dom.unmountAll()
  await released(refs, 50)
  refs.length = 0
  const before = await collect()
  startRenders()
  await mount()
  await dom.unmountAll()
  const { rerender } = await dom.render(h('ul'))
  await rerender(h('ul', null, h('li', null, 'next')))
  await dom.unmountAll()
  const held = await collect()
  const aliveHeld = refs.filter((r) => r.deref()).length
  stopRenders()
  const alive = await released(refs, 50)
  const after = await collect()
  const kb = (n: number) => `${((n - before) / 1024).toFixed(0)} KB`
  console.log(
    `diag renders heap over baseline, 1000 component types: recording ${kb(held)}, after stop ${kb(after)}; types alive ${aliveHeld} -> ${alive}`,
  )
  expect(aliveHeld).toBe(1000)
  // JavaScriptCore scans the stack conservatively, so a few may linger.
  expect(alive).toBeLessThan(50)
})

test('a tree walk stops at the page instead of reading the whole tree', () => {
  let reads = 0
  const chain = (n: number): any => ({
    tag: 0,
    type: function Item() {},
    get child() {
      reads++
      return n ? chain(n - 1) : null
    },
    sibling: null,
    return: null,
  })
  const walker = createDiag({ roots: () => [chain(10_000)], window: () => ({ width: 1, height: 1 }) })
  walker.tree({ limit: 5 })
  expect(reads).toBeLessThan(30)
  reads = 0
  walker.tree({ depth: 3, limit: 100 })
  expect(reads).toBeLessThan(30)
})

// Timings above are only printed: shared CI makes millisecond limits flaky, so walks are counted.
test('walks and recording read each fiber a fixed number of times, and skip bailed-out subtrees', () => {
  let reads = 0
  const fiber = (child: object | null, sibling: object | null, alternate?: object): any => ({
    tag: 0,
    type: function Item() {},
    flags: 1,
    alternate,
    get child() {
      reads++
      return child
    },
    get sibling() {
      reads++
      return sibling
    },
    return: null,
  })
  const list = (n: number) => {
    let next: object | null = null
    for (let i = 0; i < n; i++) next = fiber(fiber(null, null), next)
    return fiber(next, null)
  }
  const size = 2001
  const walker = createDiag({ roots: () => [list(1000)], window: () => ({ width: 1, height: 1 }) })
  walker.tree({ name: 'nothing' })
  expect(reads).toBeLessThanOrEqual(size * 4)
  reads = 0
  expect(() => walker.inspect({ id: -1 })).toThrow()
  expect(reads).toBeLessThanOrEqual(size * 4)

  startRenders()
  const listener = [...installCommitHook()!.listeners].at(-1)!
  const top = list(1000)
  reads = 0
  listener({ current: top })
  expect(reads).toBeLessThanOrEqual(size * 8)
  // The same child as the alternate: nothing under it is visited.
  const bailed = list(1000)
  const child = bailed.child
  const again = fiber(child, null, { child })
  reads = 0
  listener({ current: again })
  expect(reads).toBeLessThan(10)
  expect(stopRenders().renders).toBe(size + 1)
})

test('registering the tools wraps no hook and creates no id store', () => {
  const scope = globalThis as unknown as Record<symbol, unknown>
  const ids = Symbol.for('@avasapp/agent-bridge/fiber-ids')
  const store = scope[ids]
  delete scope[ids]
  const handler = devToolsHook()!.onCommitFiberRoot
  diagTools()
  expect(scope[ids]).toBeUndefined()
  expect(devToolsHook()!.onCommitFiberRoot).toBe(handler)
  scope[ids] = store
})
