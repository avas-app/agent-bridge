import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as React from 'react'

import { devToolsHook, installCommitHook } from '../../commit-hook'
import { fiberRoots } from '../../find-text-core'
import { diagTools } from '../../tools/diag'
import { restoreTools } from '../../tools/restore'
import type { ToolFn, Tools } from '../../types'
import { createDiag, discardRenders, startRenders, stopRenders } from '..'
import type { RenderSummary } from '../renders'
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
afterEach(async () => {
  discardRenders()
  await dom.unmountAll()
})
afterAll(() => dom.restore())

const listeners = () => installCommitHook()!.listeners.size

const Theme = React.createContext('dark')
const set = {} as { count: (n: number) => void; theme: (t: string) => void; basket: () => void }

function Label({ n }: { n: number }) {
  return h('b', null, n)
}
function Plain() {
  return h('i', null, 'plain')
}
function Under() {
  return h('i', null, 'under')
}
const Still = React.memo(function Still() {
  return h(Under)
})
const Themed = React.memo(function Themed() {
  return h('i', null, React.useContext(Theme))
})
function Counter() {
  const [count, setCount] = React.useState(0)
  const double = React.useMemo(() => count * 2, [count])
  set.count = setCount
  return h('div', null, h(Label, { n: double }), h(Plain), h(Still))
}
class Basket extends React.Component<object, { n: number }> {
  override state = { n: 0 }
  override render() {
    set.basket = () => this.setState({ n: this.state.n + 1 })
    return h('p', null, this.state.n)
  }
}
const still = [h(Counter, { key: 'c' }), h(Basket, { key: 'b' }), h(Themed, { key: 't' })]
function App() {
  const [theme, setTheme] = React.useState('dark')
  set.theme = setTheme
  return h(Theme.Provider, { value: theme }, still)
}

const byName = (summary: RenderSummary) =>
  Object.fromEntries(summary.components.map((c) => [c.name, [c.renders, c.reasons]]))

describe('diag.renders', () => {
  test('counts what rendered and why, and leaves bailed-out subtrees out', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.count(1))
    await dom.act(() => set.count(2))
    const summary = stopRenders()
    expect(byName(summary)).toEqual({
      Counter: [2, { hooks: 2 }],
      Label: [2, { props: 2 }],
      Plain: [2, { parent: 2 }],
    })
    expect(summary).toMatchObject({ commits: 2, renders: 6, timing: true, truncated: false })
    expect(summary.slowest).toHaveLength(2)
    expect([...summary.slowest[0]!.components].sort()).toEqual(['Counter', 'Label', 'Plain'])
    expect(summary.slowest[0]!.ms).toBeGreaterThan(0)
    for (const c of summary.components) {
      expect(c.selfMs).toBeGreaterThanOrEqual(0)
      expect(c.totalMs!).toBeGreaterThanOrEqual(c.selfMs!)
    }
  })

  test('tells context and class state apart', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.theme('light'))
    await dom.act(() => set.basket())
    expect(byName(stopRenders())).toEqual({
      App: [1, { hooks: 1 }],
      Themed: [1, { context: 1 }],
      Basket: [1, { state: 1 }],
    })
  })

  test('counts mounts, including a subtree mounted by a later commit', async () => {
    const { rerender } = await dom.render(h('div'))
    startRenders()
    await rerender(h('div', null, h(Still)))
    await rerender(h('div', null, h(Still)))
    await rerender(h('div'))
    const summary = stopRenders()
    expect(byName(summary)).toEqual({ Still: [1, { mount: 1 }], Under: [1, { mount: 1 }] })
    expect(summary.commits).toBe(3)
  })

  test('sees memo with a compare function and forwardRef', async () => {
    const Compared = React.memo(
      function Compared(_: { n: number }) {
        return null
      },
      (a, b) => a.n === b.n,
    )
    const Forwarded = React.forwardRef(function Forwarded(_: { n: number }, _ref) {
      return null
    })
    const both = (n: number, m: number) => h('div', null, h(Compared, { n }), h(Forwarded, { n: m }))
    const { rerender } = await dom.render(both(1, 1))
    startRenders()
    await rerender(both(1, 2))
    await rerender(both(2, 2))
    expect(byName(stopRenders())).toEqual({
      Forwarded: [2, { props: 1, parent: 1 }],
      Compared: [1, { props: 1 }],
    })
  })

  test('sorts by renders and cuts at limit', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.count(1))
    await dom.act(() => set.basket())
    await dom.act(() => set.basket())
    await dom.act(() => set.basket())
    const summary = stopRenders({ limit: 1 })
    expect(summary.components.map((c) => c.name)).toEqual(['Basket'])
    expect(summary.more).toBe(3)
  })

  test('subscribes only between start and stop, and restarts on a second start', async () => {
    await dom.render(h(App))
    const idle = listeners()
    expect(idle).toBe(0)
    diagTools()
    expect(listeners()).toBe(0)
    expect(startRenders()).toEqual({ recording: true })
    await dom.act(() => set.basket())
    expect(startRenders()).toEqual({ recording: true, restarted: true })
    expect(listeners()).toBe(1)
    expect(stopRenders()).toMatchObject({ commits: 0, renders: 0 })
    expect(listeners()).toBe(0)
    expect(() => stopRenders()).toThrow('not recording')
  })

  test('is pending while recording, and bridge.restore ends it', async () => {
    await dom.render(h(App))
    let all: Tools = {}
    all = { ...diagTools(), ...restoreTools(() => all) }
    const call = (name: string) => (all[name] as { run: ToolFn }).run()
    expect(call('bridge.pending')).toEqual({})
    call('diag.renders.start')
    await dom.act(() => set.basket())
    expect(call('bridge.pending')).toEqual({ diag: { renders: { commits: 1, renders: 1 } } })
    expect(await call('bridge.restore')).toMatchObject({ 'diag.restore': { stopped: true } })
    expect(listeners()).toBe(0)
    expect(call('bridge.pending')).toEqual({})
    expect(() => stopRenders()).toThrow('not recording')
  })

  test('a budget within limits passes and says what it counted', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.count(1))
    const summary = stopRenders({
      budget: { maxCommitMs: 10_000, maxRenders: { Label: 1, Still: 0 }, maxTotalRenders: 3 },
    })
    expect(summary.budget).toEqual({ passed: true, renders: { Label: 1, Still: 0 } })
  })

  test('a broken budget lists every breach and still ends the recording', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.count(1))
    await dom.act(() => set.count(2))
    let message = ''
    try {
      stopRenders({ budget: { maxCommitMs: 0, maxRenders: { Label: 1, Plain: 1 }, maxTotalRenders: 5 } })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('Label rendered 2 times (max 1)')
    expect(message).toContain('Plain rendered 2 times (max 1)')
    expect(message).toContain('6 renders in total (max 5)')
    expect(message).toMatch(/a commit took [\d.]+ ms \(max 0\) rendering Counter/)
    expect(listeners()).toBe(0)
    expect(() => stopRenders()).toThrow('not recording')
  })

  test('a mistyped budget keeps the recording', async () => {
    await dom.render(h(App))
    startRenders()
    expect(() => stopRenders({ budget: { maxRender: 1 } as never })).toThrow('Unknown budget key maxRender')
    expect(() => stopRenders({ budget: { maxRenders: { Row: '3' } } as never })).toThrow('maxRenders.Row')
    expect(() => stopRenders({ limit: 0 })).toThrow('limit')
    expect(() => stopRenders({ top: 1 } as never)).toThrow('Unknown diag.renders.stop option top')
    expect(listeners()).toBe(1)
    stopRenders()
  })

  test('past the commit cap keeps counting totals, but not per component', async () => {
    await dom.render(h(App))
    const run = async () => {
      startRenders({ commits: 2 })
      for (let i = 0; i < 4; i++) await dom.act(() => set.basket())
    }
    await run()
    expect(listeners()).toBe(1)
    const summary = stopRenders()
    expect(summary).toMatchObject({ commits: 4, renders: 4, truncated: true })
    expect(summary.components).toMatchObject([{ name: 'Basket', renders: 2 }])
    await run()
    expect(stopRenders({ budget: { maxTotalRenders: 4, maxCommitMs: 10_000 } }).budget).toEqual({ passed: true })
    await run()
    expect(() => stopRenders({ budget: { maxTotalRenders: 3 } })).toThrow('4 renders in total (max 3)')
    await run()
    expect(() => stopRenders({ budget: { maxRenders: { Basket: 100 } } })).toThrow('maxRenders cannot be checked')
  })

  test('past the commit cap a slow commit still breaks maxCommitMs', async () => {
    await dom.render(h(App))
    startRenders({ commits: 0 })
    await dom.act(() => set.basket())
    expect(() => stopRenders({ budget: { maxCommitMs: 0 } })).toThrow(/a commit took [\d.]+ ms \(max 0\), past the commit cap/)
  })

  test('fails a maxRenders name that nothing rendered or mounted goes by', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.count(1))
    expect(() => stopRenders({ budget: { maxRenders: { Lable: 5 } } })).toThrow(
      /no component named Lable rendered or is mounted \(closest: Label/,
    )
  })

  test('says "1 time" for one', async () => {
    await dom.render(h(App))
    startRenders()
    await dom.act(() => set.basket())
    expect(() => stopRenders({ budget: { maxRenders: { Basket: 0 }, maxTotalRenders: 0 } })).toThrow(
      /Basket rendered 1 time \(max 0\)\n- 1 render in total \(max 0\)\n1 commit;/,
    )
  })

  test('cannot tell about context when the contexts read shift, so does not blame the parent', async () => {
    const First = React.createContext(1)
    const Second = React.createContext(1)
    let both = true
    function Reader() {
      if (both) React.use(First)
      React.use(Second)
      return null
    }
    const view = await dom.render(h(Reader))
    startRenders()
    both = false
    // New element, same (empty) props by value: only the contexts differ.
    await view.rerender(h(Reader))
    expect(byName(stopRenders())).toEqual({ Reader: [1, { unknown: 1 }] })
  })

  test('stops adding component types past the cap, still counting every render', async () => {
    await dom.render(h(App))
    startRenders({ types: 1 })
    await dom.act(() => set.count(1))
    const summary = stopRenders()
    expect(summary).toMatchObject({ renders: 3, truncated: true })
    expect(summary.components.map((c) => c.name)).toEqual(['Counter'])
    startRenders({ types: 1 })
    await dom.act(() => set.count(2))
    expect(stopRenders({ budget: { maxTotalRenders: 3 } }).budget).toEqual({ passed: true })
  })
})

// Hand-made fibers, for props React itself would read while copying them.
function commitProps(...pairs: [prev: object, next: object][]) {
  let sibling: object | null = null
  for (const [prev, next] of [...pairs].reverse()) {
    const type = function Odd() {}
    sibling = { tag: 0, type, flags: 1, memoizedProps: next, alternate: { memoizedProps: prev }, child: null, sibling }
  }
  const listener = [...installCommitHook()!.listeners].at(-1)!
  listener({ current: { tag: 3, child: sibling, alternate: { child: null } } })
}

describe('diag.renders on awkward props and trees', () => {
  test('compares own props without calling getters or walking the prototype', () => {
    let calls = 0
    const getter = () => ({
      get n() {
        calls++
        return 1
      },
    })
    const inherited = (n: number) => Object.create({ n }) as object
    startRenders()
    commitProps([getter(), getter()], [inherited(1), inherited(2)], [{ a: 1 }, { b: 1 }], [{ a: 1 }, { a: 1 }])
    const summary = stopRenders()
    expect(calls).toBe(0)
    expect(summary.components.map((c) => c.reasons)).toEqual([
      { props: 1 },
      { parent: 1 },
      { props: 1 },
      { parent: 1 },
    ])
  })

  test('props that throw cost one reason, not the recording', () => {
    const bad = () =>
      new Proxy(
        {},
        {
          ownKeys() {
            throw new Error('trap')
          },
        },
      )
    startRenders()
    commitProps([bad(), bad()], [{ a: 1 }, { a: 2 }])
    const summary = stopRenders({ budget: { maxTotalRenders: 2 } })
    expect(summary).toMatchObject({ renders: 2, truncated: false, unreadable: 1 })
    expect(summary.components.map((c) => c.reasons)).toEqual([{ unknown: 1 }, { props: 1 }])
  })

  test('a mounted tree that throws at stop skips the typo check and keeps the summary', async () => {
    const Hostile = React.memo(function Hostile() {
      return null
    })
    await dom.render(h(Hostile))
    startRenders()
    Object.defineProperty(Hostile, 'displayName', {
      configurable: true,
      get() {
        throw new Error('boom')
      },
    })
    expect(stopRenders({ budget: { maxRenders: { Lable: 0 } } }).budget).toEqual({
      passed: true,
      renders: { Lable: 0 },
      unchecked: ['Lable'],
    })
  })

  test('the walk for mounted names is capped', async () => {
    await dom.render(h(App))
    startRenders({ mounted: 2 })
    expect(stopRenders({ budget: { maxRenders: { Lable: 0 } } }).budget?.unchecked).toEqual(['Lable'])
  })

  test('a slow commit of dropped types is not blamed on the commit cap', async () => {
    await dom.render(h(App))
    startRenders({ types: 0 })
    await dom.act(() => set.basket())
    expect(() => stopRenders({ budget: { maxCommitMs: 0 } })).toThrow(
      /\(max 0\), of component types past the type cap/,
    )
  })

  test('once stopped, a commit does not go through the listeners', async () => {
    await dom.render(h(App))
    startRenders()
    stopRenders()
    const { listeners: set_ } = installCommitHook()!
    expect(set_.size).toBe(0)
    let walked = 0
    set_[Symbol.iterator] = function () {
      walked++
      return Set.prototype.values.call(this) as SetIterator<never>
    }
    await dom.act(() => set.basket())
    delete (set_ as { [Symbol.iterator]?: unknown })[Symbol.iterator]
    expect(walked).toBe(0)
  })
})

describe('diag.inspect {target} past React Native wrappers', () => {
  type Kids = { children?: React.ReactNode }
  const wrapper = (name: string) =>
    Object.assign(({ children }: Kids) => h('div', null, children), { displayName: name })
  const View = wrapper('View')
  const Text = wrapper('Text')
  const Pressable = wrapper('Pressable')
  const Animated = wrapper('Animated(View)')
  const AnimatedCounter = wrapper('AnimatedCounter')
  const tree = (label: string) =>
    h(Animated, null, h(Pressable, null, h(View, null, h(Text, null, label))))
  function CartRow() {
    return tree('Pay now')
  }

  test('gives the first app component, or the nearest with wrappers: true', async () => {
    await dom.render(h(CartRow))
    const found = diag.inspect({ target: 'Pay now' })
    expect(found.name).toBe('CartRow')
    expect(found.owners).toEqual([])
    const nearest = diag.inspect({ target: 'Pay now', wrappers: true })
    expect(nearest.name).toBe('Text')
    expect(nearest.owners.map((o) => o.name)).toEqual(['View', 'Pressable', 'Animated(View)', 'CartRow'])
  })

  test('keeps app names that only start like a wrapper, and falls back when all are wrappers', async () => {
    await dom.render(h(AnimatedCounter, null, h(Text, null, 'seven')))
    expect(diag.inspect({ target: 'seven' }).name).toBe('AnimatedCounter')
    await dom.unmountAll()
    await dom.render(tree('alone'))
    expect(diag.inspect({ target: 'alone' }).name).toBe('Text')
    expect(() => diag.inspect({ id: 1, wrappers: true })).toThrow('diag.inspect takes')
  })
})
