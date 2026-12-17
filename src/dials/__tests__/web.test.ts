import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'

import { startToolHooks } from '../../core/lifecycle'
import { highlight, rects, resetHighlight } from '../highlight'
import { dialTools } from '../index'
import { mountOutline, overlayView } from '../overlay'
import { defaultReload, installRefreshRecovery, resetRecoveryForTests } from '../recover'
import { addOwner, register, resetRegistry, set } from '../registry'

let at = { x: 40, y: 60, width: 200, height: 100 }
// A component fiber whose first host is a DOM element at `at`.
const owner = () => ({
  tag: 0,
  child: { tag: 5, stateNode: { getBoundingClientRect: () => at }, child: null, sibling: null, return: null, memoizedProps: {} },
})

let window: Window
let doc: Document
let stop: () => void
const g = globalThis as Record<string, unknown>
const PAGE = ['document', 'innerWidth', 'innerHeight', 'devicePixelRatio'] as const
let before: (PropertyDescriptor | undefined)[]

beforeEach(() => {
  before = PAGE.map((k) => Object.getOwnPropertyDescriptor(g, k))
  window = new Window()
  doc = window.document as unknown as Document
  Object.assign(g, { document: doc, innerWidth: 800, innerHeight: 600, devicePixelRatio: 2 })
  at = { x: 40, y: 60, width: 200, height: 100 }
  resetRegistry()
  resetHighlight()
  register('card.gap', { type: 'number', def: 8 })
  addOwner('card.gap', owner())
  stop = mountOutline(doc)
})
afterEach(async () => {
  stop()
  resetHighlight()
  PAGE.forEach((k, i) => (before[i] ? Object.defineProperty(g, k, before[i]!) : delete g[k]))
  await window.happyDOM.close()
})

const box = () => doc.querySelector('[data-agent-bridge-outline]') as HTMLElement | null
const corners = () => [...(box()?.children ?? [])] as HTMLElement[]
// Every corner has a dark edge behind it, so the coloured ones are the odd children.
const coloured = () => corners().filter((_, i) => i % 2 === 1)

test('draws four corners around the measured rect', () => {
  expect(box()).toBeNull()
  highlight('card.gap', { color: '#ff0000' })
  expect(box()!.parentElement).toBe(doc.documentElement)
  expect(box()!.style.position).toBe('fixed')
  expect(corners()).toHaveLength(8)
  const [tl, , , br] = coloured()
  expect([tl!.style.left, tl!.style.top, tl!.style.borderColor]).toEqual(['36px', '56px', '#ff0000'])
  expect([br!.style.left, br!.style.top]).toEqual(['232px', '152px'])
  expect(tl!.style.pointerEvents).toBe('none')
})

const frame = () => new Promise((r) => window.requestAnimationFrame(r))

test('follows a scroll, hides while the value changes and goes on clear and stop', async () => {
  highlight('card.gap')
  at = { ...at, y: 10 }
  window.dispatchEvent(new window.Event('scroll'))
  await frame()
  expect(coloured()[0]!.style.top).toBe('6px')
  set('card.gap', 12)
  expect(box()).toBeNull()
  highlight('card.gap')
  expect(box()).not.toBeNull()
  highlight(null)
  expect(box()).toBeNull()
  highlight('card.gap')
  stop()
  expect(box()).toBeNull()
})

test('stays out of a transformed body, and undoes a transform on html', () => {
  doc.body.style.transform = 'translate(30px, 40px) scale(1.5)'
  // Stands in for layout: html scaled 2x and moved to (20, -100), which the box inherits.
  const proto = window.HTMLElement.prototype
  const real = proto.getBoundingClientRect
  proto.getBoundingClientRect = function (this: typeof proto) {
    if (!this.hasAttribute('data-agent-bridge-outline')) return real.call(this)
    return { x: 20, y: -100, left: 20, top: -100, width: 200, height: 200 } as ReturnType<typeof real>
  }
  try {
    highlight('card.gap')
  } finally {
    proto.getBoundingClientRect = real
  }
  expect(box()!.parentElement).toBe(doc.documentElement)
  expect(box()!.style.transform).toBe('translate(-10px,50px) scale(0.5,0.5)')
})

test('several overlays share one box and one set of listeners, refreshed once per frame', async () => {
  const add = mock(window.addEventListener.bind(window))
  window.addEventListener = add as typeof window.addEventListener
  const stopSecond = mountOutline(doc)
  expect(add).not.toHaveBeenCalled()
  highlight('card.gap')
  expect(doc.querySelectorAll('[data-agent-bridge-outline]')).toHaveLength(1)
  let measured = 0
  addOwner('card.gap', {
    tag: 0,
    child: { tag: 5, stateNode: { getBoundingClientRect: () => (measured++, at) }, child: null, sibling: null, return: null, memoizedProps: {} },
  })
  for (let i = 0; i < 5; i++) window.dispatchEvent(new window.Event('scroll'))
  expect(measured).toBe(0)
  await frame()
  expect(measured).toBe(1)
  stopSecond()
  expect(box()).not.toBeNull()
  stop()
  expect(box()).toBeNull()
})

test('on a page the DOM outline is used even where React Native’s View resolves', () => {
  mock.module('react-native', () => ({ View: 'View', Dimensions: { get: () => ({ width: 1, height: 1 }) } }))
  expect(overlayView()).toBeUndefined()
  delete g.document
  expect(overlayView()).toBe('View' as never)
})

test('reports the viewport and pixel ratio in the rects’ units', () => {
  expect(rects('card.gap')).toEqual({ rects: [at], scale: 2, window: { width: 800, height: 600 } })
})

test('a page reloads with location.reload, React Native with DevSettings', () => {
  const devSettings = mock(() => {})
  mock.module('react-native', () => ({ Dimensions: { get: () => ({ width: 1, height: 1 }) }, DevSettings: { reload: devSettings } }))
  const reload = mock(() => {})
  defaultReload({ document: {}, location: { reload } })()
  expect([reload.mock.calls.length, devSettings.mock.calls.length]).toEqual([1, 0])
  defaultReload({})()
  expect([reload.mock.calls.length, devSettings.mock.calls.length]).toEqual([1, 1])
})

type Listener = (event: { error?: unknown; preventDefault?(): void }) => void
const hooks = new Error('Rendered fewer hooks than expected.')

/** A page whose React renderer offers Fast Refresh (`hot()`), with the clock at `t`. */
function fakePage(refresh = true) {
  const listeners = new Set<Listener>()
  const renderer = refresh ? { scheduleRefresh: mock(() => {}) } : {}
  const logged: unknown[][] = []
  const log = (...a: unknown[]) => void logged.push(a)
  const env = {
    document: {},
    console: { error: log },
    __REACT_DEVTOOLS_GLOBAL_HOOK__: { renderers: new Map([[1, renderer]]) },
    addEventListener: (_: 'error', l: Listener) => void listeners.add(l),
    removeEventListener: (_: 'error', l: Listener) => void listeners.delete(l),
  }
  const clock = { t: 0 }
  const reload = mock(() => {})
  const prevented = mock(() => {})
  let changed = () => {}
  const changes = (cb: () => void) => {
    changed = cb
    return () => void (changed = () => {})
  }
  return {
    env,
    log,
    renderer,
    clock,
    reload,
    prevented,
    listeners,
    changes,
    install: () => installRefreshRecovery(env, reload, () => clock.t, changes),
    hot: () => (env.__REACT_DEVTOOLS_GLOBAL_HOOK__.renderers.get(1) as { scheduleRefresh(): void }).scheduleRefresh(),
    change: () => changed(),
    throwError: (error: unknown = hooks) => listeners.forEach((l) => l({ error, preventDefault: prevented })),
    settle: () => new Promise((r) => setTimeout(r, 80)),
  }
}

test('a hook-count error right after a Fast Refresh reloads the page', async () => {
  resetRecoveryForTests()
  const p = fakePage()
  const original = p.renderer.scheduleRefresh
  p.install()
  p.clock.t = 60_000
  p.hot()
  p.clock.t += 1_000
  p.throwError(new Error('boom'))
  p.throwError()
  await p.settle()
  expect([p.reload.mock.calls.length, p.prevented.mock.calls.length, original!.mock.calls.length]).toEqual([1, 1, 1])
  resetRecoveryForTests()
})

test('outside the window after a hot update the page neither reloads nor swallows the error', async () => {
  resetRecoveryForTests()
  const p = fakePage()
  p.install()
  p.clock.t = 60_000
  p.throwError()
  p.env.console.error(hooks)
  p.hot()
  p.clock.t += 3_001
  p.throwError()
  // With Fast Refresh on the page, a dial change is not a hot update.
  p.change()
  p.throwError()
  await p.settle()
  expect([p.reload.mock.calls.length, p.prevented.mock.calls.length]).toEqual([0, 0])
  resetRecoveryForTests()
})

test('without Fast Refresh on the page, a dial change opens the window', async () => {
  resetRecoveryForTests()
  const p = fakePage(false)
  p.install()
  p.clock.t = 60_000
  p.throwError()
  await p.settle()
  expect(p.reload.mock.calls.length).toBe(0)
  p.change()
  p.throwError()
  await p.settle()
  expect(p.reload.mock.calls.length).toBe(1)
  resetRecoveryForTests()
})

test('the disposer removes the listener and puts console.error and Fast Refresh back', async () => {
  resetRecoveryForTests()
  const p = fakePage()
  const original = p.renderer.scheduleRefresh
  const dispose = p.install()!
  expect(p.env.console.error).not.toBe(p.log)
  dispose()
  expect([p.listeners.size, p.env.console.error, p.renderer.scheduleRefresh]).toEqual([0, p.log, original!])
  expect(p.install()).toBeInstanceOf(Function)
  resetRecoveryForTests()
})

test('a page installs recovery when the bridge starts and removes it when the bridge stops', () => {
  resetRecoveryForTests()
  const listeners = new Set<unknown>()
  Object.assign(window, { addEventListener: () => {} })
  const add = g.addEventListener
  const remove = g.removeEventListener
  g.addEventListener = (_: string, l: unknown) => void listeners.add(l)
  g.removeEventListener = (_: string, l: unknown) => void listeners.delete(l)
  try {
    const tools = dialTools()
    expect(listeners.size).toBe(0)
    const stopHooks = startToolHooks(() => tools)
    expect(listeners.size).toBe(1)
    stopHooks()
    expect(listeners.size).toBe(0)
  } finally {
    g.addEventListener = add
    g.removeEventListener = remove
    resetRecoveryForTests()
  }
})

test('/dials gives page bundlers ESM and leaves Metro on the gate', async () => {
  const { exports } = (await Bun.file(new URL('../../../package.json', import.meta.url)).json()) as { exports: Record<string, Record<string, string>> }
  // Order matters. Metro asserts "import" on Expo web but not "production", so "import" would ship live dials.
  expect(Object.entries(exports['./dials']!).slice(1)).toEqual([
    ['react-native', './dist/entries/dials.cjs'],
    ['production', './dist/dials/noop.js'],
    ['development', './dist/dials/index.js'],
    ['default', './dist/entries/dials.cjs'],
  ])
})
