import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

import { entryNamed, resetWebViews, timing } from '../../adapters/webview/host-core'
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
  const unregister = registerFrame(f.iframe, { name: 'mini', allowedOrigins: [MINI] })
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
    registerFrame(f.iframe, { name: 'mini', allowedOrigins: [MINI] })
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

  test('a password shown before the first read stays hidden', async () => {
    const f = connect({ html: '<input data-testid="old" type="password">' })
    const input = (testID: string) => f.child.document.querySelector(`[data-testid=${testID}]`) as any
    f.child.document.body.insertAdjacentHTML('beforeend', '<div><input data-testid="late" type="password"></div>')
    for (const testID of ['old', 'late']) {
      input(testID).value = 'hunter2'
      input(testID).type = 'text'
    }
    await tick()
    const snapshot = await run('webview.snapshot')
    expect(JSON.stringify(snapshot)).not.toContain('hunter2')
    const filled = await run('webview.fill', 'late', 'hunter3')
    expect(filled.filled).toBe('[redacted]')
    expect(JSON.stringify(filled)).not.toContain('hunter')
  })

  test('a disallowed page rejects the calls in flight', async () => {
    const f = connect()
    await run('webview.snapshot')
    const outcome = run('webview.waitFor', 'late', { timeoutMs: 5000 }).catch((error: Error) => error.message)
    await Promise.resolve()
    await Promise.resolve()
    f.childSays({ __agentBridge: 1, kind: 'hello', doc: 'other' }, 'https://evil.example.net')
    const first = await Promise.race([outcome, tick().then(() => 'still waiting')])
    expect(String(first)).toContain('evil.example.net, which is not allowed')
    expect((await run('webview.list'))[0]).toMatchObject({ url: 'https://evil.example.net', allowed: false })
  })

  test('changing the passed allowedOrigins after registering allows nothing more', async () => {
    timing.handshakeMs = 50
    const origins = [MINI]
    const f = frame({ childOrigin: 'https://evil.example.net' })
    registerFrame(f.iframe, { name: 'mini', allowedOrigins: origins })
    origins.push('https://evil.example.net')
    exposeFrame({ allowedOrigins: [APP], window: f.child as unknown as globalThis.Window })
    await tick()
    await expect(run('webview.snapshot')).rejects.toThrow(/which is not allowed/)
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

  const BAD_LISTS: unknown[] = [undefined, [], ['*'], ['null'], ['https://*.example.com'], [APP, 'data:text/html,x'], ['preview.example.com']]

  test('both ends refuse a missing, wildcard or opaque allowedOrigins', () => {
    const f = frame()
    const window = f.child as unknown as globalThis.Window
    for (const list of BAD_LISTS) {
      expect(() => exposeFrame({ allowedOrigins: list as string[], window })).toThrow(/allowedOrigins/)
      expect(() => registerFrame(f.iframe, { name: 'mini', allowedOrigins: list as string[] })).toThrow(/allowedOrigins/)
    }
    expect(() => exposeFrame({ allowedOrigins: [APP, 'file:///x'], window })).toThrow('"file:///x"')
  })

  test('a sandboxed parent or frame (origin null) is ignored', async () => {
    const f = connect()
    let pressed = 0
    f.child.document.querySelector('button')!.addEventListener('click', () => pressed++)
    await run('webview.snapshot')
    const before = f.sent.length
    f.parentSays({ __agentBridge: 1, kind: 'probe' }, 'null')
    f.childSays({ __agentBridge: 1, kind: 'hello', doc: 'x' }, 'null')
    f.childSays({ type: 'spam' }, 'null')
    await tick()
    expect(f.sent.length).toBe(before)
    expect(await run('webview.messages')).toEqual([])
    expect((await run('webview.list'))[0]).toMatchObject({ allowed: true, ready: true })
  })

  test('nothing but the probe is posted to *', async () => {
    const f = frame()
    const targets: Array<[string, string]> = []
    for (const end of [(f.iframe as any).contentWindow, (f.child as any).parent]) {
      const post = end.postMessage
      end.postMessage = (data: any, target: string) => {
        targets.push([data.kind ?? 'send', target])
        post(data, target)
      }
    }
    registerFrame(f.iframe, { name: 'mini', allowedOrigins: [MINI] })
    exposeFrame({ allowedOrigins: [APP], window: f.child as unknown as globalThis.Window })
    await run('webview.snapshot')
    await run('webview.send', { type: 'theme' })
    expect(targets.filter(([, target]) => target === '*').every(([kind]) => kind === 'probe')).toBe(true)

    entryNamed('mini').origin = undefined
    const channel = entryNamed('mini').channel
    const count = targets.length
    expect(() => channel.send({ secret: 1 })).toThrow(/origin is unknown/)
    expect(() => channel.call({ op: 'fill', nonce: 'n', token: 't', allowed: [] })).toThrow(/origin is unknown/)
    expect(targets.length).toBe(count)
  })

  test('a hello from a disallowed origin only records that origin', async () => {
    const f = connect()
    await run('webview.snapshot')
    const entry = entryNamed('mini')
    const { token, loaded } = entry
    const reply = run('webview.waitFor', 'late', { timeoutMs: 1000 })
    const refused = reply.catch((error: Error) => error.message)
    await Promise.resolve()
    await Promise.resolve()
    expect(entry.pending.size).toBe(1)

    f.childSays({ __agentBridge: 1, kind: 'hello', doc: 'evil', url: 'https://evil.example.net/x' }, 'https://evil.example.net')
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    const url = 'https://evil.example.net'
    expect(entry).toMatchObject({ origin: url, url, handshake: false, token, loaded })
    expect(entry.pending.size).toBe(0)
    expect(String(await refused)).toContain('not allowed')
  })

  test('the framed URL is sent only after init', async () => {
    const f = frame()
    const got: any[] = []
    f.parent.addEventListener('message', (e: any) => got.push(e.data))
    exposeFrame({ allowedOrigins: [APP], window: f.child as unknown as globalThis.Window })
    await tick()
    expect(got.map((m) => m.kind)).toEqual(['hello'])
    expect(JSON.stringify(got)).not.toContain(`${MINI}/app`)
    registerFrame(f.iframe, { name: 'mini', allowedOrigins: [MINI] })
    await run('webview.snapshot')
    expect(got.find((m) => m.kind === 'state')).toMatchObject({ url: `${MINI}/app` })
    expect((await run('webview.url')).url).toBe(`${MINI}/app`)
  })

  test('a secret filled into the frame is not in the message log', async () => {
    connect()
    await run('webview.fill', 'One-time code', 'ZX-90871')
    expect(JSON.stringify(await run('webview.messages'))).not.toContain('ZX-90871')
  })

  test('webview.snapshot takes max and viewport, with or without a name', async () => {
    connect()
    for (const args of [[{ max: 1 }], ['mini', { max: 1 }]]) {
      const snapshot = await run('webview.snapshot', ...args)
      expect(snapshot.elements).toHaveLength(1)
      expect(snapshot.truncated).toBe(true)
    }
    // happy-dom has no layout, so nothing is on screen.
    expect((await run('webview.snapshot', { viewport: true })).elements).toEqual([])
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
  expect(noop.registerFrame({} as HTMLIFrameElement, { name: 'a', allowedOrigins: [APP] })()).toBeUndefined()
  expect((await noop.createDom().snapshot()).elements).toEqual([])
})
