import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'

import { highlight, rects, resetHighlight } from '../highlight'
import { mountOutline } from '../overlay'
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
  expect(box()!.parentElement).toBe(doc.body)
  expect(box()!.style.position).toBe('fixed')
  expect(corners()).toHaveLength(8)
  const [tl, , , br] = coloured()
  expect([tl!.style.left, tl!.style.top, tl!.style.borderColor]).toEqual(['36px', '56px', '#ff0000'])
  expect([br!.style.left, br!.style.top]).toEqual(['232px', '152px'])
  expect(tl!.style.pointerEvents).toBe('none')
})

test('follows a scroll, hides while the value changes and goes on clear and stop', () => {
  highlight('card.gap')
  at = { ...at, y: 10 }
  window.dispatchEvent(new window.Event('scroll'))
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

test('a hook-count error on a page reloads it, from the error event', async () => {
  resetRecoveryForTests()
  let listener: (event: { error?: unknown; preventDefault?(): void }) => void = () => {}
  const reload = mock(() => {})
  const prevented = mock(() => {})
  let t = 0
  const env = { document: {}, addEventListener: (_: 'error', l: typeof listener) => void (listener = l) }
  expect(installRefreshRecovery(env, reload, () => t)).toBe(true)
  t = 10_000
  listener({ error: new Error('boom'), preventDefault: prevented })
  listener({ error: new Error('Rendered fewer hooks than expected.'), preventDefault: prevented })
  await new Promise((r) => setTimeout(r, 80))
  expect([reload.mock.calls.length, prevented.mock.calls.length]).toEqual([1, 1])
  resetRecoveryForTests()
})
