// diag runs inside the app: what it costs on a ~1000-component tree, and what it keeps.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import * as React from 'react'

import { devToolsHook } from '../../commit-hook'
import { fiberRoots } from '../../find-text-core'
import { diagTools } from '../../tools/diag'
import { createDiag } from '..'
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
    // Loose bounds: they catch a quadratic walk, not a slow machine.
    expect(ms.firstPage).toBeLessThan(50)
    expect(ms.lastPage).toBeLessThan(100)
    expect(ms.noMatch).toBeLessThan(100)
    expect(ms.inspectById).toBeLessThan(100)
    expect(ms.inspectByTarget).toBeLessThan(1000)
    // Every component gets an id, the most the id map can hold.
    for (let cursor: string | undefined = '0'; cursor; )
      cursor = diag.tree({ cursor, limit: 100 }).nextCursor
    await dom.unmountAll()
  }
  await run()
  // React itself holds on to the last tree it rendered, diag or not: render another.
  await dom.render(h('ul', null, h('li', null, 'next')))
  await dom.unmountAll()
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    Bun.gc(true)
  }
  const alive = refs.filter((r) => r.deref()).length
  console.log(`diag retention: ${alive} of ${refs.length} prop objects alive after unmount and GC`)
  // JavaScriptCore scans the stack conservatively, so a few may linger.
  expect(alive).toBeLessThan(refs.length / 20)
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
