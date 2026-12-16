import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

import { resetWebViews, timing } from '../../adapters/webview/host-core'
import { startLogCapture } from '../../core/logs'
import type { ToolFn, Tools } from '../../core/types'
import { exposeFrame, registerFrame, webviewTools } from '../index'
import * as noop from '../noop'

const tools: Tools = webviewTools()
const run = (name: string, ...args: unknown[]) => {
  const tool = tools[name]
  if (!tool) throw new Error(`missing ${name}`)
  return (typeof tool === 'function' ? tool : (tool.run as ToolFn))(...args) as Promise<any>
}

const APP = 'https://preview.example.com'
const MINI = 'https://mini.example.org'
const PAGE = `
  <button data-testid="pay">Pay</button>
  <label for="name">Full name</label><input id="name">
  <label for="c">One-time code</label><input id="c">
  <input data-testid="pin" name="pin" value="4321">
  <input data-testid="sms" autocomplete="one-time-code" value="998877">
`

/**
 * Two windows joined the way a browser joins a page and its frame: a message is
 * delivered later, with the sender's real origin, only when targetOrigin matches.
 */
function frame({ childOrigin = MINI, src = `${MINI}/app`, html = PAGE } = {}) {
  const parent = new Window({ url: `${APP}/preview` })
  const child = new Window({ url: `${childOrigin}/app` })
  child.document.body.innerHTML = html
  const sent: Array<Record<string, any>> = []
  const ends = { toChild: {} as any, toParent: {} as any }
  const deliver = (to: Window, data: unknown, origin: string, source: unknown) =>
    setTimeout(() => {
      const event = new to.MessageEvent('message', { data, origin } as never)
      Object.defineProperty(event, 'source', { value: source })
      to.dispatchEvent(event)
    }, 0)
  ends.toChild.postMessage = (data: any, target: string) => {
    sent.push(data)
    if (target === '*' || target === childOrigin) deliver(child, structuredClone(data), APP, ends.toParent)
  }
  ends.toParent.postMessage = (data: any, target: string) => {
    if (target === '*' || target === APP) deliver(parent, structuredClone(data), childOrigin, ends.toChild)
  }
  const iframe = parent.document.createElement('iframe') as unknown as HTMLIFrameElement
  iframe.setAttribute('data-src', '')
  Object.defineProperty(iframe, 'src', { value: src })
  const attribute = iframe.getAttribute.bind(iframe)
  iframe.getAttribute = (name) => (name === 'src' ? src : attribute(name))
  Object.defineProperty(iframe, 'contentWindow', { value: ends.toChild })
  Object.defineProperty(child, 'parent', { value: ends.toParent, configurable: true })
  return {
    parent,
    child,
    iframe,
    sent,
    /** A message from the framed page, as it would arrive. */
    childSays: (data: unknown, origin = childOrigin) => deliver(parent, data, origin, ends.toChild),
    parentSays: (data: unknown, origin = APP, source: unknown = ends.toParent) => deliver(child, data, origin, source),
  }
}

const tick = () => new Promise((r) => setTimeout(r, 10))
let logs: ReturnType<typeof startLogCapture>

function connect(options: Parameters<typeof frame>[0] = {}, allowedParents = [APP]) {
  const f = frame(options)
  const unregister = registerFrame(f.iframe, { name: 'mini' })
  const stop = exposeFrame({ allowedOrigins: allowedParents, window: f.child as unknown as globalThis.Window })
  return { ...f, unregister, stop }
}

beforeEach(() => {
  logs = startLogCapture()
  logs.capture.clear()
})
afterEach(() => {
  resetWebViews()
  logs.stop()
})

describe('iframe channel', () => {
  test('webview.* reads, presses and fills the framed page', async () => {
    const f = connect()
    let pressed = 0
    f.child.document.querySelector('button')!.addEventListener('click', () => pressed++)

    const snapshot = await run('webview.snapshot')
    expect(snapshot.url).toBe(`${MINI}/app`)
    expect(snapshot.elements[0]).toMatchObject({ testID: 'pay', text: 'Pay', ref: 'e1' })

    await run('webview.press', 'pay')
    expect(pressed).toBe(1)

    const filled = await run('webview.fill', 'Full name', 'Ada')
    expect(filled.filled).toBe('Ada')
    expect(f.child.document.querySelector('input')!.value).toBe('Ada')
    expect((await run('webview.list'))[0]).toMatchObject({ name: 'mini', ready: true, allowed: true })
  })

  test('finds a page that was exposed before the frame was registered', async () => {
    const f = frame()
    exposeFrame({ allowedOrigins: [APP], window: f.child as unknown as globalThis.Window })
    await tick()
    registerFrame(f.iframe, { name: 'mini' })
    expect((await run('webview.snapshot')).elements[0]).toMatchObject({ testID: 'pay' })
  })

  test('a framed page on an origin that is not allowed is not read', async () => {
    connect({ childOrigin: 'https://evil.example.net' })
    await tick()
    await expect(run('webview.snapshot')).rejects.toThrow(/evil\.example\.net, which is not allowed/)
    expect((await run('webview.list'))[0]).toMatchObject({ allowed: false, ready: false })
  })

  test('the framed page ignores a parent it did not list', async () => {
    timing.handshakeMs = 50
    const f = connect({}, ['https://other.example.com'])
    f.iframe.dispatchEvent(new (f.parent.Event as any)('load'))
    await expect(run('webview.snapshot')).rejects.toThrow(/did not check in\. Call exposeFrame/)
  })

  test('messages with another token are dropped, both ways', async () => {
    const f = connect()
    let pressed = 0
    f.child.document.querySelector('button')!.addEventListener('click', () => pressed++)
    await run('webview.snapshot')

    f.parentSays({ __agentBridge: 1, kind: 'call', t: 'forged', nonce: 'n', op: 'press', target: 'pay' })
    await tick()
    expect(pressed).toBe(0)

    const reply = run('webview.press', 'pay')
    await Promise.resolve()
    await Promise.resolve()
    const call = [...f.sent].reverse().find((m) => m.op === 'press')!
    f.childSays({ __agentBridge: 1, kind: 'reply', t: 'forged', nonce: call.nonce, ok: true, result: 'forged' })
    f.childSays({ __agentBridge: 1, kind: 'log', t: 'forged', message: 'forged log' })
    expect(await reply).toMatchObject({ element: { testID: 'pay' } })
    expect(logs.capture.read().map((e) => e.message).join()).not.toContain('forged')
  })

  test('the framed page ignores a window that is not its parent', async () => {
    const f = connect()
    let pressed = 0
    f.child.document.querySelector('button')!.addEventListener('click', () => pressed++)
    await run('webview.snapshot')
    const token = f.sent.find((m) => m.kind === 'init')!.t
    f.parentSays({ __agentBridge: 1, kind: 'call', t: token, nonce: 'n', op: 'press', target: 'pay' }, APP, {})
    await tick()
    expect(pressed).toBe(0)
  })

  test('refs resolve, and go stale after a new snapshot', async () => {
    connect()
    const first = await run('webview.snapshot')
    const pay = first.elements.find((e: any) => e.testID === 'pay').ref
    expect((await run('webview.press', pay)).element).toMatchObject({ testID: 'pay', ref: pay })
    expect((await run('webview.press', { ref: pay })).element).toMatchObject({ testID: 'pay' })

    const second = await run('webview.snapshot')
    expect(second.elements[0].ref).not.toBe(pay)
    await expect(run('webview.press', pay)).rejects.toThrow(`Ref ${pay} is stale or unknown`)
    await expect(run('webview.press', { ref: pay })).rejects.toThrow(`Ref ${pay} is stale or unknown`)
  })

  test('a new document does not reuse refs', async () => {
    const f = connect()
    const first = await run('webview.snapshot')
    delete (f.child as any).__agentBridgeRefs
    const second = await run('webview.snapshot')
    expect(second.elements[0].ref).toBe(`e${first.elements.length + 1}`)
  })

  test('one-time codes and PINs are never echoed', async () => {
    connect()
    const { elements } = await run('webview.snapshot')
    expect(elements.find((e: any) => e.testID === 'pin').value).toBe('[hidden]')
    expect(elements.find((e: any) => e.testID === 'sms').value).toBe('[hidden]')
    const filled = await run('webview.fill', 'One-time code', '123456')
    expect(filled.filled).toBe('[redacted]')
    expect(JSON.stringify(filled)).not.toContain('123456')
  })

  test('webview.scroll scrolls the page or an element', async () => {
    const f = connect()
    let scrolled: unknown[] = []
    ;(f.child as any).scrollBy = (...args: unknown[]) => (scrolled = args)
    await run('webview.scroll', { dy: 300 })
    expect(scrolled).toEqual([0, 300])
    ;(f.child.document.querySelector('button') as any).scrollBy = (...args: unknown[]) => (scrolled = args)
    await run('webview.scroll', 'pay', { dx: 20 })
    expect(scrolled).toEqual([20, 0])
  })

  test('messages, send and receive', async () => {
    const f = connect()
    await run('webview.snapshot')
    const inChild: unknown[] = []
    const inParent: unknown[] = []
    f.child.addEventListener('message', (e: any) => e.data.__agentBridge || inChild.push(e.data))
    f.parent.addEventListener('message', (e: any) => e.data.__agentBridge || inParent.push(e.data))
    await run('webview.send', { type: 'theme' })
    f.childSays({ type: 'ready' })
    await tick()
    await run('webview.receive', { type: 'fake' })
    expect(inChild).toEqual([{ type: 'theme' }])
    expect(inParent).toEqual([{ type: 'ready' }, { type: 'fake' }])
    expect((await run('webview.messages')).map((m: any) => m.via)).toEqual([
      'webview.send',
      'onMessage',
      'webview.receive',
    ])
  })

  test('page errors reach the bridge log', async () => {
    const f = connect()
    await run('webview.snapshot')
    ;(f.child as any).console.error('boom in the frame')
    await tick()
    expect(logs.capture.read().map((e) => e.message)).toContain('[webview mini, page output] boom in the frame')
  })

  test('a press that leaves the page resolves as a navigation', async () => {
    const f = connect()
    await run('webview.snapshot')
    f.child.document.querySelector('button')!.addEventListener('click', () => {
      f.child.dispatchEvent(new (f.child.Event as any)('pagehide'))
    })
    expect(await run('webview.press', 'pay')).toMatchObject({ navigated: true })
  })

  test('unregistering removes it', async () => {
    const f = connect()
    f.unregister()
    f.stop()
    expect(await run('webview.list')).toEqual([])
  })
})

test('the production stub does nothing', async () => {
  expect(noop.webviewTools()).toEqual({})
  expect(noop.exposeFrame({ allowedOrigins: [APP] })()).toBeUndefined()
  expect(noop.registerFrame({} as HTMLIFrameElement, { name: 'a' })()).toBeUndefined()
  expect((await noop.createDom().snapshot()).elements).toEqual([])
})
