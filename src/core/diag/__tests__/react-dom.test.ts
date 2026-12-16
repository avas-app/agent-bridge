import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as React from 'react'

import { devToolsHook } from '../../commit-hook'
import { fiberRoots } from '../../find-text-core'
import { createDiag } from '..'
import type { DiagFiber } from '../fiber'
import { type HookInfo, hooksOf } from '../hooks'
import { serializer } from '../values'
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
afterEach(() => dom.unmountAll())
afterAll(() => dom.restore())

const Theme = React.createContext('dark')
let bump: () => void = () => {}

function Row({ label }: { label: string }) {
  return h('li', null, label)
}

function Counter({ title }: { title: string; onDone?: () => void }) {
  const [count, setCount] = React.useState(1)
  const [total] = React.useReducer((s: number) => s, 10)
  const ref = React.useRef('kept')
  const double = React.useMemo(() => count * 2, [count])
  const theme = React.useContext(Theme)
  const [pending] = React.useTransition()
  const callback = React.useCallback(function onTap() {}, [])
  React.useLayoutEffect(() => {}, [count])
  React.useDebugValue(count)
  const [last] = React.useState('last')
  bump = () => setCount((n) => n + 1)
  void [total, ref, double, theme, pending, callback, last]
  return h('div', { 'data-testid': 'counter' }, h('b', null, title), h('span', null, `count ${count}`))
}

class Basket extends React.Component<{ owner: string }, { items: string[] }> {
  override state = { items: ['fern'] }
  override render() {
    return h('p', null, `basket of ${this.props.owner}`)
  }
}

const Memoed = React.memo(Row)
const Compared = React.memo(
  function Compared(_: { n: number }) {
    return null
  },
  () => false,
)
const Forwarded = React.forwardRef(function Forwarded(_: object, _ref) {
  return null
})

const list = (n: number) =>
  h('ul', null, Array.from({ length: n }, (_, i) => h(Row, { key: `r${i}`, label: `row ${i}` })))
function List({ n }: { n: number }) {
  return list(n)
}
function App({ n = 3 }: { n?: number }) {
  return h('main', null, h(Counter, { title: 'Checkout' }), h(Basket, { owner: 'Sam' }), h(List, { n }))
}

const idOf = (name: string) => diag.tree({ name }).nodes[0]!.id

describe('diag.tree', () => {
  test('lists composite components with depth, keys and child counts', async () => {
    await dom.render(h(App))
    const { nodes, nextCursor } = diag.tree()
    expect(nextCursor).toBeUndefined()
    expect(nodes.map((n) => [n.name, n.depth, n.children, n.key])).toEqual([
      ['App', 0, 3, null],
      ['Counter', 1, 0, null],
      ['Basket', 1, 0, null],
      ['List', 1, 3, null],
      ['Row', 2, 0, 'r0'],
      ['Row', 2, 0, 'r1'],
      ['Row', 2, 0, 'r2'],
    ])
  })

  test('pages with a default of 20 and a cap of 100', async () => {
    await dom.render(h(App, { n: 150 }))
    const first = diag.tree()
    expect(first.nodes).toHaveLength(20)
    expect(first.nextCursor).toBe('20')
    const second = diag.tree({ cursor: first.nextCursor, limit: 500 })
    expect(second.nodes).toHaveLength(100)
    expect(second.nextCursor).toBe('120')
    const last = diag.tree({ cursor: '120', limit: 100 })
    expect(last.nodes).toHaveLength(34)
    expect(last.nextCursor).toBeUndefined()
    // A page that ends on the last match has no cursor.
    expect(diag.tree({ cursor: '134' }).nextCursor).toBeUndefined()
    expect(() => diag.tree({ limit: 0 })).toThrow('limit')
    expect(() => diag.tree({ cursor: 'x' })).toThrow('nextCursor')
    expect(() => diag.tree({ nmae: 'Row' } as never)).toThrow('Unknown diag.tree option nmae')
  })

  test('filters by name, depth and root, and lists hosts when asked', async () => {
    await dom.render(h(App))
    expect(diag.tree({ name: 'ro' }).nodes).toHaveLength(3)
    expect(diag.tree({ depth: 0 }).nodes).toMatchObject([{ name: 'App', children: 3 }])
    expect(diag.tree({ root: idOf('List') }).nodes.map((n) => n.name)).toEqual(['List', 'Row', 'Row', 'Row'])
    expect(diag.tree({ root: idOf('List'), hosts: true }).nodes.map((n) => n.name)).toEqual([
      'List',
      'ul',
      'Row',
      'li',
      'Row',
      'li',
      'Row',
      'li',
    ])
    expect(() => diag.tree({ root: 999_999 })).toThrow('may have unmounted')
  })

  test('names memo and forwardRef components once, keeping their keys', async () => {
    await dom.render(
      h(React.Fragment, null, h(Memoed, { key: 'm', label: 'a' }), h(Compared, { key: 'c', n: 1 }), h(Forwarded)),
    )
    expect(diag.tree().nodes.map((n) => [n.name, n.key])).toEqual([
      ['Row', 'm'],
      ['Compared', 'c'],
      ['Forwarded', null],
    ])
  })

  test('keeps ids across commits', async () => {
    const view = await dom.render(h(App))
    const before = diag.tree().nodes.map((n) => n.id)
    expect(new Set(before).size).toBe(before.length)
    for (let i = 0; i < 3; i++) {
      await dom.act(() => bump())
      await view.rerender(h(App))
      expect(diag.tree().nodes.map((n) => n.id)).toEqual(before)
    }
  })
})

describe('diag.inspect', () => {
  const values = (hooks: HookInfo[] | undefined) => hooks!.map((x) => [x.kind, x.value])

  test('reads props and hooks by id, current after a re-render', async () => {
    await dom.render(h(Theme.Provider, { value: 'light' }, h(App)))
    const id = idOf('Counter')
    expect(values(diag.inspect({ id }).hooks)).toEqual([
      ['useState', 1],
      ['useReducer', 10],
      ['useRef', 'kept'],
      ['useMemo', 2],
      ['useContext', 'light'],
      ['useTransition', false],
      ['useCallback', '[Function onTap]'],
      ['useLayoutEffect', undefined],
      ['useDebugValue', undefined],
      ['useState', 'last'],
    ])
    for (const expected of [2, 3]) {
      await dom.act(() => bump())
      const after = diag.inspect({ id })
      expect(after.hooks![0]).toEqual({ kind: 'useState', value: expected })
      expect(after.hooks![3]).toEqual({ kind: 'useMemo', value: expected * 2, deps: [expected] })
      expect(after.hooks![7]).toEqual({ kind: 'useLayoutEffect', deps: [expected] })
    }
    expect(diag.inspect({ id })).toMatchObject({ name: 'Counter', props: { title: 'Checkout' } })
    expect(diag.inspect({ id }).owners.map((o) => o.name)).toEqual(['App'])
    expect(diag.inspect({ id })).not.toHaveProperty('state')
  })

  test('reads class state', async () => {
    await dom.render(h(App))
    const found = diag.inspect({ id: idOf('Basket') })
    expect(found).toMatchObject({ props: { owner: 'Sam' }, state: { items: ['fern'] } })
    expect(found).not.toHaveProperty('hooks')
  })

  test('takes a screen selector and gives the nearest component and its owners', async () => {
    await dom.render(h(App))
    const row = diag.inspect({ target: { text: 'row 1' } })
    expect(row).toMatchObject({ name: 'Row', key: 'r1', props: { label: 'row 1' } })
    expect(row.owners.map((o) => o.name)).toEqual(['List', 'App'])
    expect(diag.inspect({ id: row.owners[0]!.id }).name).toBe('List')
    expect(diag.inspect({ target: 'Checkout' }).name).toBe('Counter')
    // After updates the match's `return` chain may run through stale alternates.
    await dom.act(() => bump())
    await dom.act(() => bump())
    expect(diag.inspect({ target: 'count 3' })).toMatchObject({ id: idOf('Counter'), name: 'Counter' })
    expect(() => diag.inspect({ target: 'nowhere' })).toThrow('Nothing on screen matches')
    expect(() => diag.inspect({ target: { text: 'row' } })).toThrow('matches 3 elements')
  })

  test('rejects bad queries and unmounted ids', async () => {
    const view = await dom.render(h(App))
    const id = idOf('Row')
    await view.rerender(h(App, { n: 0 }))
    expect(() => diag.inspect({ id })).toThrow('may have unmounted')
    expect(() => diag.inspect({})).toThrow('takes {id}')
    expect(() => diag.inspect({ id, target: 'x' })).toThrow('takes {id}')
  })

  test('caps huge and cyclic props and runs no app code', async () => {
    let ran = 0
    const cycle: Record<string, unknown> = { name: 'loop' }
    cycle.self = cycle
    const shared = { n: 1 }
    const props = {
      cycle,
      twice: [shared, shared],
      long: 'x'.repeat(10_000),
      wide: Array.from({ length: 10_000 }, (_, i) => i),
      deep: { a: { b: { c: { d: { e: 1 } } } } },
      trap: {
        get secret() {
          ran++
          return 1
        },
        toJSON() {
          ran++
          return 'replaced'
        },
      },
      onPress: () => ran++,
      map: new Map([['k', new Set([1])]]),
      when: new Date(0),
      element: h(Row, { label: 'x' }),
      node: document.createElement('div'),
      keys: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, i])),
      set: new Set(Array.from({ length: 200 }, (_, i) => i)),
      bytes: new Uint8Array(1_000_000),
    }
    function Big(_: typeof props) {
      return null
    }
    await dom.render(h(Big, props))
    const got = diag.inspect({ id: idOf('Big') }).props as Record<string, any>
    expect(ran).toBe(0)
    expect(got.cycle).toEqual({ name: 'loop', self: '[Circular]' })
    expect(got.twice).toEqual([{ n: 1 }, { n: 1 }])
    expect(got.long.length).toBeLessThan(600)
    expect(got.wide).toHaveLength(51)
    expect(got.wide[50]).toBe('… 9950 more')
    expect(got.deep).toEqual({ a: { b: { c: '[Object]' } } })
    expect(got.trap).toEqual({ secret: '[Getter]', toJSON: '[Function toJSON]' })
    expect(got.onPress).toBe('[Function onPress]')
    expect(got.map).toEqual({ k: [1] })
    expect(got.when).toBe('1970-01-01T00:00:00.000Z')
    expect(got.element).toBe('<Row>')
    expect(got.node).toBe('[DOM node]')
    expect(Object.keys(got.keys)).toHaveLength(51)
    expect(got.set[50]).toBe('… 150 more')
    expect(got.bytes).toBe('[Binary 1000000 bytes]')
  })

  test('keeps the whole reply bounded', async () => {
    const rows = Array.from({ length: 50 }, () => Array.from({ length: 50 }, () => 'y'.repeat(500)))
    function Huge(_: { rows: string[][] }) {
      return null
    }
    await dom.render(h(Huge, { rows }))
    expect(JSON.stringify(diag.inspect({ id: idOf('Huge') })).length).toBeLessThan(30_000)
  })
})

describe('diag.inspect on awkward values', () => {
  const inspectProps = async (props: Record<string, unknown>, after?: () => void) => {
    function Odd(_: Record<string, unknown>) {
      return null
    }
    await dom.render(h(Odd, props))
    after?.()
    return diag.inspect({ id: idOf('Odd') }).props as Record<string, any>
  }

  const fail = () => {
    throw new Error('trap')
  }
  const throwing = () =>
    new Proxy({} as object, {
      get: fail,
      has: fail,
      ownKeys: fail,
      getPrototypeOf: fail,
      getOwnPropertyDescriptor: fail,
    })

  test('shows a Proxy with throwing traps as [Unreadable]', async () => {
    const got = await inspectProps({ trap: throwing(), list: [1, throwing()], ok: 2 })
    expect(got).toEqual({ trap: '[Unreadable]', list: [1, '[Unreadable]'], ok: 2 })
  })

  test('shows a revoked Proxy as [Unreadable]', async () => {
    const all = [Proxy.revocable({}, {}), Proxy.revocable([], {}), Proxy.revocable(() => {}, {})]
    const got = await inspectProps(
      { object: all[0]!.proxy, array: all[1]!.proxy, fn: all[2]!.proxy, ok: 2 },
      () => all.forEach((p) => p.revoke()),
    )
    expect(got).toEqual({ object: '[Unreadable]', array: '[Unreadable]', fn: '[Unreadable]', ok: 2 })
  })

  test('guesses hook kinds past a Proxy that throws', () => {
    const revoked = Proxy.revocable({}, {})
    revoked.revoke()
    const node = (memoizedState: unknown, next: unknown = null) => ({ memoizedState, queue: null, next })
    const fiber = { memoizedState: node(revoked.proxy, node(throwing())) } as unknown as DiagFiber
    expect(hooksOf(fiber)).toEqual([
      { kind: 'hook', value: '[Unreadable]' },
      { kind: 'hook', value: '[Unreadable]' },
    ])
  })

  // The shape React Native's deepFreezeAndThrowOnMutationInDev leaves behind.
  function identity(value: unknown) {
    return value
  }
  const freeze = <T extends object>(object: T): T => {
    const keys = Object.keys(object)
    for (const key of keys) {
      const value = (object as Record<string, unknown>)[key]
      Object.defineProperty(object, key, { get: identity.bind(null, value) })
      Object.defineProperty(object, key, { set: () => {} })
    }
    Object.freeze(object)
    for (const key of keys) {
      const value = (object as Record<string, unknown>)[key]
      if (value && typeof value === 'object' && !Object.isFrozen(value)) freeze(value)
    }
    return object
  }

  test("calls a 'bound identity' getter only on a frozen object", () => {
    let ran = 0
    function identity() {
      return ++ran
    }
    const open = (target: object, key: string) => Object.defineProperty(target, key, { get: identity.bind(null), enumerable: true })
    expect(serializer()({ a: open({}, 'n'), b: open([], '0') })).toEqual({ a: { n: '[Getter]' }, b: ['[Getter]'] })
    expect(ran).toBe(0)
  })

  test('reads values React Native froze, and still calls no other getter', async () => {
    let ran = 0
    const mine = () => ++ran
    const accessors: unknown[] = []
    Object.defineProperty(accessors, 0, { get: mine, enumerable: true })
    const got = await inspectProps({
      style: freeze({ flexDirection: 'row', gap: 14, nested: { a: null } }),
      styles: freeze([{ gap: 6 }, null, [{ flex: 1 }]]),
      accessors,
    })
    expect(got.style).toEqual({ flexDirection: 'row', gap: 14, nested: { a: null } })
    expect(got.styles).toEqual([{ gap: 6 }, null, [{ flex: 1 }]])
    expect(got.accessors).toEqual(['[Getter]'])
    expect(ran).toBe(0)
  })

  test('names memo and forwardRef elements in props', async () => {
    const Press = React.forwardRef(function Press(_: object, _ref) {
      return null
    })
    const Named = React.memo(function Inner() {
      return null
    })
    Named.displayName = 'Pressable'
    const got = await inspectProps({
      items: [h(React.memo(Row), { label: 'a' }), h(React.memo(Press)), h(Press), h(Named)],
    })
    expect(got.items).toEqual(['<Row>', '<Press>', '<Press>', '<Pressable>'])
    await dom.render(h(Named))
    expect(diag.tree({ name: 'Pressable' }).nodes).toHaveLength(1)
  })

  test('shares one size cap across props, state and hooks', async () => {
    const big = () => Array.from({ length: 40 }, () => 'y'.repeat(500))
    function Hefty(_: { rows: string[] }) {
      React.useState(big)
      React.useState(big)
      React.useState(big)
      return null
    }
    await dom.render(h(Hefty, { rows: big() }))
    const found = diag.inspect({ id: idOf('Hefty') })
    expect(found.hooks).toHaveLength(3)
    expect(JSON.stringify(found).length).toBeLessThan(25_000)
  })
})
