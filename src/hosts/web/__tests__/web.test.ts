import { afterEach, expect, test } from 'bun:test'

import { startBridge } from '../../../core/core'
import { activeHost, setHost } from '../../../core/host'
import type { TransportContext } from '../../../core/types'
import * as noop from '../noop'
import * as real from '../index'
import { createWebHost } from '../host'

const fakeWindow = (host = 'buildbox:3018') =>
  ({ innerWidth: 390, innerHeight: 844, location: { host, origin: `http://${host}`, reload: () => reloads++ } }) as unknown as Window
let reloads = 0

class FakeSocket {
  static all: FakeSocket[] = []
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readyState = 1
  constructor(public url: string) {
    FakeSocket.all.push(this)
    queueMicrotask(() => this.onopen?.())
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {}
  addEventListener(type: string, fn: (e: { data: string }) => void) {
    ;(this as Record<string, unknown>)[`on${type}`] = fn
  }
}

const g = globalThis as Record<string, unknown>
const realWindow = g.window
const realWebSocket = g.WebSocket
afterEach(() => {
  setHost(undefined)
  g.window = realWindow
  g.WebSocket = realWebSocket
  FakeSocket.all = []
})

test('the web host reads the page', () => {
  const host = createWebHost(fakeWindow())
  expect(host.platform).toBe('web')
  expect(host.runtime).toBe('web')
  expect(host.origin?.()).toBe('http://buildbox:3018')
  expect(host.window()).toEqual({ width: 390, height: 844 })
  expect(host.canMeasure?.()).toBe(true)
  expect(host.devServerHost?.()).toBe('buildbox:3018')
  host.reload()
  expect(reloads).toBe(1)
})

const OPEN_ID = '0123456789abcdef'

function storage(from = new Map<string, string>()) {
  const stored = new Map(from)
  return {
    stored,
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
  }
}

/** A tab: its `name` and sessionStorage outlive a reload, the host doesn't. */
function tab(sessionStorage = storage()) {
  const win = { ...fakeWindow(), name: '', location: { search: '' }, sessionStorage }
  const load = (search = '') => {
    win.location.search = search
    return createWebHost(win as never)
  }
  return { win, load }
}

test('the web host keeps the id --open put in the URL across a reload', () => {
  const first = tab()
  expect(first.load().openId?.()).toBeUndefined()
  expect(first.load().installId?.()).toBeUndefined()
  expect(first.win.name).toBe('')
  const opened = first.load(`?a=1&agentBridgeOpen=${OPEN_ID}`)
  expect(opened.openId?.()).toBe(OPEN_ID)
  expect(opened.installId?.()).toStartWith(`open-${OPEN_ID}-`)
  // A router dropped the query, then the page reloaded.
  const reloaded = first.load()
  expect(reloaded.openId?.()).toBe(OPEN_ID)
  expect(reloaded.installId?.()).toBe(opened.installId?.())
})

test('a duplicated tab is another app: same URL and sessionStorage, its own window.name', () => {
  const search = `?agentBridgeOpen=${OPEN_ID}`
  const first = tab()
  const original = first.load(search)
  const copy = tab(storage(first.win.sessionStorage.stored)).load(search)
  expect(copy.openId?.()).toBe(OPEN_ID)
  expect(copy.installId?.()).not.toBe(original.installId?.())
})

test('a window.name the app set is left alone', () => {
  const page = tab()
  page.win.name = 'checkout'
  expect(page.load(`?agentBridgeOpen=${OPEN_ID}`).installId?.()).toBe(`open-${OPEN_ID}`)
  expect(page.win.name).toBe('checkout')
})

test('only an id the CLI could have made is taken from the page', () => {
  for (const bad of ['f00', `${OPEN_ID}0`, OPEN_ID.toUpperCase(), 'x'.repeat(16), '<script>']) {
    const page = tab()
    const host = page.load(`?agentBridgeOpen=${encodeURIComponent(bad)}`)
    expect(host.openId?.()).toBeUndefined()
    expect(host.installId?.()).toBeUndefined()
    page.win.sessionStorage.setItem('@avasapp/agent-bridge/open-id', bad)
    expect(page.load().openId?.()).toBeUndefined()
  }
})

test('the web host leaves out screen.capture and diag.* but keeps the rest', () => {
  const host = createWebHost(fakeWindow())
  for (const name of ['screen.capture', 'diag.anything']) expect(host.omitTools?.(name)).toBe(true)
  for (const name of ['screen.snapshot', 'screen.press', 'bridge.tools', 'app.reload', 'logs.recent', 'demo.hello']) expect(host.omitTools?.(name)).toBe(false)
})

test('bridge.tools lists screen tools but not screen.capture or diag.* on the web', async () => {
  const host = createWebHost(fakeWindow())
  let ctx: TransportContext | undefined
  const stop = startBridge({
    host,
    tools: { 'demo.hello': () => 'hi' },
    transports: [{ name: 't', start: (c) => ((ctx = c), () => {}) }],
  })
  const tools = (await ctx!.dispatch({ type: 'call', id: '1', tool: 'bridge.tools', args: [] } as never)) as { result?: unknown }
  const names = JSON.stringify(tools)
  expect(names).toContain('demo.hello')
  expect(names).toContain('bridge.tools')
  expect(names).toContain('screen.snapshot')
  expect(names).not.toContain('screen.capture')
  expect(names).not.toContain('diag.')
  stop()
})

test('startAgentBridge dials the daemon on the page host and says hello as web', () => {
  g.window = fakeWindow('buildbox:3018')
  g.WebSocket = FakeSocket
  const stop = real.startAgentBridge({ name: 'page' })
  expect(activeHost()?.runtime).toBe('web')
  expect(FakeSocket.all[0]?.url).toBe('ws://buildbox:8099')
  return new Promise<void>((resolve) =>
    queueMicrotask(() =>
      queueMicrotask(() => {
        const hello = JSON.parse(FakeSocket.all[0]!.sent[0]!)
        expect(hello.type).toBe('hello')
        expect(JSON.stringify(hello)).toContain('"web"')
        stop()
        resolve()
      }),
    ),
  )
})

test('the production stub exports what the real entry does', () => {
  const missing = Object.keys(real).filter((name) => !(name in noop))
  expect(missing).toEqual([])
})

test('useAgentBridge renders on a server, where there is no window', async () => {
  const { createElement } = await import('react')
  const { renderToString } = await import('react-dom/server')
  const g = globalThis as { window?: unknown }
  const saved = g.window
  delete g.window
  // A fresh copy: the shared one may have built its host in an earlier test.
  const fresh = (await import(`../index?ssr=${Date.now()}`)) as typeof real
  try {
    const Page = () => {
      fresh.useAgentBridge({ name: 'page' })
      return null
    }
    expect(() => renderToString(createElement(Page))).not.toThrow()
  } finally {
    g.window = saved
  }
})
