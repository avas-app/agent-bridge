import { afterEach, expect, test } from 'bun:test'

import type { ResultMessage } from '../../../shared/protocol'
import { startBridge } from '../../../core/core'
import { daemonTransport } from '../../../core/transports/daemon-transport'
import type { Fiber, Rect } from '../../../core/find-text-core'
import { setHost } from '../../../core/host'
import { TOOL_DESCRIPTIONS } from '../../../core/tools/descriptions'
import { composite, installHook, tree } from '../../../core/screen/__tests__/fake-tree'
import type { TransportContext } from '../../../core/types'
import { prepareDevToolsHook } from '../devtools-hook'
import { createNitroHost, type NitroModules } from '../host'
import type { NativeGestures } from '../native'
import { type NitroSocket, standardSocket } from '../socket'

let cleanup: Array<() => void> = []
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo()
  setHost(undefined)
})

const WINDOW = { x: 0, y: 0, width: 400, height: 800 }

/** A View HybridObject: frames come from methods, there is no scrollTo. */
const nativeView = (frame: Rect) => ({
  getFrame: () => frame,
  getFrameInWindow: () => frame,
  setHidden: () => {},
  setGestureRecognizers: () => {},
})

function nativeInput(frame: Rect, initial: string, log: string[]) {
  let value = initial
  return {
    ...nativeView(frame),
    get text() {
      return value
    },
    setText(next: string) {
      log.push(`setText ${next}`)
      value = next
    },
  }
}

const row = (y: number): Rect => ({ x: 20, y, width: 200, height: 40 })

function host(type: string, props: Record<string, unknown>, stateNode: object, ...children: Fiber[]) {
  const fiber: Fiber = { tag: 5, type, memoizedProps: props, stateNode, child: null, sibling: null, return: null }
  return tree(fiber, ...children)
}

const label = (children: string | string[], y: number) => host('Text', { children }, nativeView(row(y)))

const view = (y: number, props: Record<string, unknown>, ...children: Fiber[]) =>
  host('View', props, nativeView(row(y)), ...children)

/** The TextInput component over its host, which gets none of the change handlers. */
function textInput(y: number, own: Record<string, unknown>, log: string[]) {
  const { placeholder, defaultValue } = own as { placeholder?: string; defaultValue?: string }
  const input = nativeInput(row(y), defaultValue ?? '', log)
  const fiber = tree(
    composite(own),
    host('TextInput', { multiline: false, initialText: defaultValue ?? '', placeholder }, input),
  )
  return { fiber, input }
}

/** A recognizer as the HybridObject is: `state` is a getter on its prototype. */
function recognizer<T extends object>(callbacks: T) {
  const proto = {
    get state() {
      return 0
    },
  }
  return Object.assign(Object.create(proto) as { state: number; isEnabled: boolean }, { isEnabled: true }, callbacks)
}

function app(screen: Fiber[], native: NativeGestures | null = null) {
  const reloads: string[] = []
  const modules: NitroModules = {
    Platform: { OS: 'ios' },
    DevBundles: {
      getServerURL: () => 'http://192.168.1.5:8081',
      openAfterRestart: (url) => reloads.push(`open ${url}`),
    },
    Application: { reloadRuntime: () => reloads.push('reload') },
    WebSocket: class {} as never,
  }
  const container = { rootView: nativeView(WINDOW) }
  const rootFiber: Fiber = tree(
    { tag: 3, memoizedProps: null, stateNode: null, child: null, sibling: null, return: null },
    ...screen,
  )
  const root = { current: Object.assign(rootFiber, { memoizedState: { element: {} } }), containerInfo: container }
  rootFiber.stateNode = root
  const fake = installHook([root])
  delete (fake.hook as { getFiberRoots?: unknown }).getFiberRoots
  cleanup.push(fake.remove)
  let context!: TransportContext
  cleanup.push(
    startBridge({
      host: createNitroHost(modules, () => native),
      transports: [{ name: 'fake', start: (c) => ((context = c), () => {}) }],
    }),
  )
  fake.commit()
  const reply = async (tool: string, ...args: unknown[]) =>
    (await context.dispatch({ type: 'call', id: '1', tool, args } as never)) as ResultMessage & {
      value?: any
      error?: string
    }
  const call = async (tool: string, ...args: unknown[]) => {
    const result = await reply(tool, ...args)
    expect(result.error).toBeUndefined()
    return result.value
  }
  return { call, reply, context, reloads }
}

test('snapshot lists text, buttons and inputs with their window rects', async () => {
  const tap = recognizer({ onTap: () => {} })
  const { call, context } = app([
    label(['Count: ', '3'], 40),
    view(100, { gestureRecognizers: [tap] }, label('Increment', 100)),
    textInput(160, { placeholder: 'Name', defaultValue: 'Ada', onTextChanged: () => {} }, []).fiber,
    label('Below the fold', 900),
  ])
  expect(context.info()).toMatchObject({ platform: 'ios', runtime: 'nitroui' })
  expect(context.devServerHost?.()).toBe('192.168.1.5:8081')
  expect(await call('screen.snapshot')).toMatchObject({
    elements: [
      { kind: 'text', text: 'Count: 3', rect: row(40) },
      { kind: 'button', text: 'Increment', rect: row(100) },
      { kind: 'input', placeholder: 'Name', value: 'Ada', editable: true, rect: row(160) },
    ],
  })
})

test('press calls onTap with the recognizer and the view', async () => {
  const seen: unknown[][] = []
  const tap = recognizer({ onTap: (...args: unknown[]) => seen.push(args) })
  const button = view(100, { gestureRecognizers: [tap] }, label('Increment', 100))
  const off = Object.assign(recognizer({ onTap: () => seen.push([]) }), { isEnabled: false })
  const { call, reply } = app([button, view(160, { gestureRecognizers: [off] }, label('Off', 160))])
  await call('screen.press', 'Increment')
  expect(seen).toEqual([[tap, button.stateNode]])
  expect((await reply('screen.press', 'Off')).error).toContain('disabled')
})

test('long press reads Began then Ended from the recognizer', async () => {
  const states: number[][] = []
  const hold = recognizer({
    onLongPress: (arg: { state: number }) => states.push([arg.state, hold.state]),
  })
  const { call, reply } = app([view(100, { gestureRecognizers: [hold] }, label('Hold me', 100))])
  await call('screen.press', 'Hold me', { long: true })
  expect(states).toEqual([[1, 1], [3, 3]])
  expect(hold.state).toBe(0)
  expect((await reply('screen.press', 'Hold me')).error).toContain('only has a long press')
})

test('fill runs onBeforeTextChange, setText, then onTextChanged', async () => {
  const log: string[] = []
  const { fiber, input } = textInput(
    160,
    {
      placeholder: 'Code',
      onBeforeTextChange: (edit: { text: string; proposedText: string }) => {
        log.push(`before ${edit.proposedText}`)
        return edit.proposedText.toUpperCase()
      },
      onTextChanged: (change: { text: string }) => log.push(`changed ${change.text}`),
    },
    log,
  )
  const { call, reply } = app([fiber])
  const result = await call('screen.fill', 'Code', 'abc')
  expect(log).toEqual(['before abc', 'setText ABC', 'changed ABC'])
  expect(input.text).toBe('ABC')
  expect(result.element.value).toBe('ABC')
  expect((await reply('screen.fill', 'Code', 'x', { submit: true })).error).toContain('no submit event')
})

test('scroll, swipe and pan name the package when it is not installed', async () => {
  const pan = recognizer({ onPan: () => {} })
  const { reply } = app([
    view(100, { gestureRecognizers: [pan] }, label('Drag me', 100)),
    label('Below the fold', 900),
  ])
  expect((await reply('screen.scroll', { toEnd: true })).error).toContain('install @avasapp/agent-bridge-nitro')
  expect((await reply('screen.swipe', 'up')).error).toBe(
    'screen.swipe needs @avasapp/agent-bridge-nitro: install @avasapp/agent-bridge-nitro, rebuild the app, or use agent-device',
  )
  expect((await reply('screen.press', 'Below the fold', { scroll: true })).error).toContain(
    'Scrolling is not supported on NitroUI yet; install @avasapp/agent-bridge-nitro',
  )
})

/** A scroll view whose content moves with the native offset, and the module that moves it. */
function scrolling(viewport: Rect, contentHeight: number, touched?: boolean) {
  const calls: string[] = []
  let offset = 0
  const native: NativeGestures = {
    enabled: true,
    scrollState: () => ({
      offsetX: 0,
      offsetY: offset,
      maxX: 0,
      maxY: contentHeight - viewport.height,
      width: viewport.width,
      height: viewport.height,
    }),
    scrollTo: (x, y, offsetX, offsetY, animated) => {
      calls.push(`scrollTo ${x},${y} -> ${offsetX},${offsetY} ${animated}`)
      offset = Math.min(offsetY, contentHeight - viewport.height)
      return native.scrollState(x, y)
    },
    swipe: async (...args) => {
      calls.push(`swipe ${args.join(',')}`)
      return touched
    },
  }
  const shifted = (y: number) => ({
    ...nativeView({ ...row(y), x: 20 }),
    getFrameInWindow: () => ({ ...row(y), x: 20, y: y - offset }),
  })
  const content = host(
    'ScrollViewContent',
    {},
    {
      ...nativeView(viewport),
      getFrameInWindow: () => ({ ...viewport, y: viewport.y - offset, height: contentHeight }),
    },
    host('Text', { children: 'Top item' }, shifted(100)),
    host('Text', { children: 'Bottom item' }, shifted(1500)),
  )
  const scroll = host('ScrollView', {}, nativeView(viewport), content)
  return { scroll, native, calls, offset: () => offset }
}

test('screen.scroll moves the native scroll view until an item below the fold shows', async () => {
  const { scroll, native, calls, offset } = scrolling(WINDOW, 1700)
  const { call } = app([scroll], native)
  const before = await call('screen.snapshot')
  expect(before.elements.map((e: { text: string }) => e.text)).toEqual(['Top item'])
  await call('screen.scroll', 'Bottom item')
  expect(calls[0]).toContain('scrollTo')
  expect(offset()).toBeGreaterThan(0)
  expect((await call('screen.snapshot')).elements.map((e: { text: string }) => e.text)).toContain('Bottom item')
  await call('screen.scroll', { toStart: true })
  expect(offset()).toBe(0)
  await call('screen.scroll', { toEnd: true })
  expect(offset()).toBe(900)
})

test('{scroll:true} brings a target below the fold into view before pressing', async () => {
  const { scroll, native, offset } = scrolling(WINDOW, 1700)
  let tapped = 0
  const tap = recognizer({ onTap: () => tapped++ })
  const inner = scroll.child as Fiber
  const buy = host(
    'View',
    { gestureRecognizers: [tap] },
    { ...nativeView(row(1300)), getFrameInWindow: () => ({ ...row(1300), y: 1300 - offset() }) },
    host('Text', { children: 'Buy' }, { ...nativeView(row(1300)), getFrameInWindow: () => ({ ...row(1300), y: 1300 - offset() }) }),
  )
  let last = inner.child as Fiber
  while (last.sibling) last = last.sibling
  last.sibling = buy
  buy.return = inner
  const { call } = app([scroll], native)
  await call('screen.press', 'Buy', { scroll: true })
  expect(tapped).toBe(1)
  expect(offset()).toBeGreaterThan(0)
})

test('swipe takes a direction or {from, to}, with the same defaults as Android', async () => {
  const { native, calls } = scrolling(WINDOW, 1700)
  const { call, reply } = app([label('x', 40)], native)
  // 60% of the 800 high window, centred on the screen.
  expect(await call('screen.swipe', 'up', { duration: 160, steps: 4 })).toMatchObject({ from: [200, 640], to: [200, 160], duration: 160, steps: 4 })
  expect(calls).toEqual(['swipe 200,640,200,160,160,4'])
  await call('screen.swipe', { from: [10, 700], by: [0, -400] })
  expect(calls[1]).toBe('swipe 10,700,10,300,250,16')
  expect((await reply('screen.swipe', 'sideways')).error).toContain('direction is up, down, left or right')
  expect((await reply('screen.swipe', { to: [1, 1], by: [1, 1] })).error).toContain('exactly one of to, by or direction')
  expect((await reply('screen.swipe', 'up', { speed: 3 })).error).toContain('Unknown screen.swipe option')
})

test('pan calls onPan with Began, Changed and Ended and a growing translation', async () => {
  const seen: string[] = []
  const pan = recognizer({
    onPan: (r: any) => seen.push(`${r.state} ${JSON.stringify(r.translation())}`),
  })
  const { call } = app([view(100, { gestureRecognizers: [pan] }, label('Drag me', 100))])
  const result = await call('screen.pan', { from: 'Drag me', by: [40, -20] }, { duration: 32, steps: 2 })
  expect(result).toMatchObject({ via: 'recognizer', from: [120, 120], to: [160, 100] })
  expect(seen).toEqual(['1 {"x":0,"y":0}', '2 {"x":20,"y":-10}', '2 {"x":40,"y":-20}', '3 {"x":40,"y":-20}'])
  expect(Object.getOwnPropertyDescriptor(pan, 'translation')).toBeUndefined()
  expect(pan.state).toBe(0)
})

test('pan from a point finds the recognizer under it', async () => {
  const seen: number[] = []
  const pan = recognizer({ onPan: (r: any) => seen.push(r.translation().x) })
  const { call } = app([view(100, { gestureRecognizers: [pan] }, label('Drag me', 100))])
  await call('screen.pan', { from: [120, 120], to: [220, 120] }, { duration: 32, steps: 2 })
  expect(seen).toEqual([0, 50, 100, 100])
})

test('pan fails clearly when the recognizer will not take a shadowed state', async () => {
  let called = 0
  const pan = recognizer({ onPan: () => called++ })
  Object.defineProperty(pan, 'state', { get: () => 0, configurable: false })
  const { reply } = app([view(100, { gestureRecognizers: [pan] }, label('Drag me', 100))])
  const result = await reply('screen.pan', { from: 'Drag me', by: [40, -20] }, { duration: 32, steps: 2 })
  expect(result.error).toContain("Could not set the pan recognizer's state")
  expect(called).toBe(0)
})

test('pan on a view with no pan recognizer drags a finger, 600 ms by default', async () => {
  const { native, calls } = scrolling(WINDOW, 1700, true)
  const { call } = app([label('Plain', 100)], native)
  const result = await call('screen.pan', { from: 'Plain', by: [0, 50] })
  expect(result).toMatchObject({ via: 'touch', duration: 600, steps: 38 })
  expect(calls).toEqual(['swipe 120,120,120,170,600,38'])
})

test('a drag on iOS says "scroll" when the module moved the scroll view, as 0.1.0 always does', async () => {
  for (const touched of [false, undefined]) {
    const { call } = app([label('Plain', 100)], scrolling(WINDOW, 1700, touched).native)
    expect(await call('screen.swipe', 'up', { duration: 16, steps: 1 })).toMatchObject({ via: 'scroll' })
  }
})

test('hidden screens, transparent views and Suspense fallbacks are not listed', async () => {
  const screen = (name: string) => host('NavigationScreen', {}, nativeView(WINDOW), label(name, 100))
  const offscreen = Object.assign(composite(), { tag: 22, memoizedState: {} })
  const { call } = app([
    host('NavigationTabs', { selectedIndex: 1 }, nativeView(WINDOW), screen('First'), screen('Second')),
    view(200, { style: { opacity: 0 } }, label('Faded', 200)),
    tree(offscreen, label('Suspended', 300)),
  ])
  const { elements } = await call('screen.snapshot')
  expect(elements.map((e: { text: string }) => e.text)).toEqual(['Second'])
})

test('app.reload restarts the runtime against the same server', async () => {
  const { call, reloads } = app([label('x', 40)])
  await call('app.reload')
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(reloads).toEqual(['open http://192.168.1.5:8081', 'reload'])
})

test('daemonTransport talks over nitro-networking, dialing the dev server host', async () => {
  const sockets: Fake[] = []
  class Fake implements NitroSocket {
    sent: string[] = []
    open = () => {}
    message = (_: string) => {}
    constructor(readonly url: string) {
      sockets.push(this)
    }
    send = async (data: string) => void this.sent.push(data)
    close = () => {}
    addOnOpenedListener = (listener: () => void) => (this.open = listener)
    addOnMessageReceivedListener = (listener: (data: string) => void) => (this.message = listener)
    addOnClosedListener = () => {}
    addOnErrorListener = () => {}
  }
  const nitro = createNitroHost({
    Platform: { OS: 'android' },
    DevBundles: { getServerURL: () => 'http://10.0.2.2:8081', openAfterRestart: () => {} },
    Application: { reloadRuntime: () => {} },
    WebSocket: Fake,
  })
  cleanup.push(startBridge({ host: nitro, transports: [daemonTransport()] }))
  const [socket] = sockets as [Fake]
  expect(socket.url).toBe('ws://10.0.2.2:8099')
  socket.open()
  socket.message(JSON.stringify({ type: 'call', id: '7', tool: 'screen.pan' }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(socket.sent.map((m) => JSON.parse(m).type).slice(0, 2)).toEqual(['hello', 'result'])
})

test('a bundle without React Refresh gets a hook the roots can be tracked on', () => {
  const scope = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: any }
  delete scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
  cleanup.push(() => delete scope.__REACT_DEVTOOLS_GLOBAL_HOOK__)
  prepareDevToolsHook()
  const hook = scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
  expect(hook.inject({})).toBe(1)
  expect(hook.supportsFiber).toBe(true)
})

test('a fill that onBeforeTextChange blocks fails and leaves the input alone', async () => {
  const log: string[] = []
  const veto = (edit: { text: string }) => edit.text
  const { fiber } = textInput(160, { placeholder: 'Locked', defaultValue: 'old', onBeforeTextChange: veto }, log)
  const { reply } = app([fiber])
  expect((await reply('screen.fill', 'Locked', 'new')).error).toContain('onBeforeTextChange rejected')
  expect(log).toEqual([])
})

test('a filtered fill reports the text the input kept', async () => {
  const digits = (edit: { proposedText: string }) => edit.proposedText.replace(/\D/g, '').slice(0, 4)
  const { fiber } = textInput(160, { placeholder: 'Pin', onBeforeTextChange: digits }, [])
  const { call } = app([fiber])
  expect(await call('screen.fill', 'Pin', '1a2b345')).toMatchObject({ filled: '1234', element: { value: '1234' } })
})

test('a tap handler reads Ended from its own recognizer', async () => {
  const states: number[][] = []
  const tap = recognizer({ onTap: (arg: { state: number }) => states.push([arg.state, tap.state]) })
  const { call } = app([view(100, { gestureRecognizers: [tap] }, label('Go', 100))])
  await call('screen.press', 'Go')
  expect(states).toEqual([[3, 3]])
  expect(tap.state).toBe(0)
})

test('press taps a zero-duration long press, as NitroUI buttons are built', async () => {
  const seen: string[] = []
  const press = recognizer({
    minimumPressDuration: 0,
    onLongPress: ({ state }: { state: number }) => {
      if (state === 3) seen.push('tapped')
    },
  })
  const { call } = app([host('Text', { children: 'Push', gestureRecognizers: [press] }, nativeView(row(100)))])
  await call('screen.press', 'Push')
  expect(seen).toEqual(['tapped'])
})

const navScreen = (name: string, y: number, props: Record<string, unknown> = {}) =>
  host(
    'NavigationScreen',
    props,
    nativeView(WINDOW),
    view(y, { gestureRecognizers: [recognizer({ onTap: () => {} })] }, label(name, y)),
  )

const listed = (elements: { text: string; disabled?: boolean }[]) =>
  elements.map((e) => (e.disabled ? `${e.text} (disabled)` : e.text))

test('screens under a modal are listed but cannot be pressed', async () => {
  const { call, reply } = app([
    host(
      'NavigationStack',
      {},
      nativeView(WINDOW),
      navScreen('Buried', 100, { presentation: 'card' }),
      navScreen('Under', 160, { presentation: 'card' }),
      navScreen('Sheet', 220, { presentation: 'modal' }),
    ),
  ])
  expect(listed((await call('screen.snapshot')).elements)).toEqual(['Under (disabled)', 'Sheet'])
  expect((await reply('screen.press', 'Under')).error).toContain('disabled')
})

const split = (props: Record<string, unknown>, native: object, ...routes: string[]) =>
  host(
    'NavigationSplit',
    props,
    { ...nativeView(WINDOW), ...native },
    navScreen('Placeholder', 100),
    navScreen('Inspector', 160),
    ...routes.map((name, i) => navScreen(name, 220 + i * 60)),
  )

test('a split view lists the sidebar, the top detail and only what is open', async () => {
  const closed = app([split({ inspectorVisible: false }, { isCollapsed: false }, 'Sidebar')])
  expect(listed((await closed.call('screen.snapshot')).elements)).toEqual(['Placeholder', 'Sidebar'])
})

test('a split view with an inspector and details', async () => {
  const { call } = app([split({ inspectorVisible: true }, { isCollapsed: false }, 'Sidebar', 'Old', 'Detail')])
  expect(listed((await call('screen.snapshot')).elements)).toEqual(['Inspector', 'Sidebar', 'Detail'])
})

test('a collapsed split view shows only the top route', async () => {
  const { call } = app([split({ inspectorVisible: false }, { isCollapsed: true }, 'Sidebar', 'Detail')])
  expect(listed((await call('screen.snapshot')).elements)).toEqual(['Detail'])
})

test('an ancestor without user interaction disables its subtree', async () => {
  const log: string[] = []
  const tapped: string[] = []
  const tap = recognizer({ onTap: () => tapped.push('tap') })
  const imperative = host(
    'View',
    {},
    { ...nativeView(row(300)), isUserInteractionEnabled: false },
    view(300, { gestureRecognizers: [recognizer({ onTap: () => {} })] }, label('Ref off', 300)),
  )
  const { call, reply } = app([
    view(
      100,
      { isUserInteractionEnabled: false },
      view(100, { gestureRecognizers: [tap] }, label('Prop off', 100)),
      textInput(160, { placeholder: 'Name' }, log).fiber,
    ),
    imperative,
  ])
  const { elements } = await call('screen.snapshot')
  expect(elements.filter((e: { kind: string }) => e.kind !== 'text')).toMatchObject([
    { disabled: true },
    { editable: false },
    { disabled: true },
  ])
  expect((await reply('screen.press', 'Prop off')).error).toContain('disabled')
  expect((await reply('screen.fill', 'Name', 'x')).error).toContain('not editable')
  expect([tapped, log]).toEqual([[], []])
})

test('a view made transparent through its ref hides its subtree', async () => {
  const faded = host('View', {}, { ...nativeView(row(100)), opacity: 0 }, label('Gone', 100))
  const { call } = app([faded, label('Here', 200)])
  expect((await call('screen.snapshot')).elements.map((e: { text: string }) => e.text)).toEqual(['Here'])
})

test('a bridge loaded after the first commit warns once about the import order', () => {
  const scope = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: any }
  delete scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
  const warn = console.warn
  const warnings: string[] = []
  console.warn = (message: string) => void warnings.push(message)
  cleanup.push(() => {
    console.warn = warn
    delete scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
  })
  prepareDevToolsHook()
  const nitro = createNitroHost({} as NitroModules)
  expect(nitro.window()).toEqual({ width: 0, height: 0 })
  nitro.window()
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain('docs/nitro-ui.md')
})

function fakeSocket(send: (data: string) => Promise<void>) {
  const state = { closes: 0, message: (_: string | ArrayBuffer) => {}, closed: () => {} }
  const Socket = standardSocket(
    class implements NitroSocket {
      send = send
      close = () => {
        state.closes++
        state.closed()
      }
      addOnOpenedListener = () => {}
      addOnMessageReceivedListener = (listener: (data: string | ArrayBuffer) => void) => (state.message = listener)
      addOnClosedListener = (listener: () => void) => (state.closed = listener)
      addOnErrorListener = () => {}
    },
  )
  return { socket: new Socket('ws://x'), state }
}

test('binary frames arrive as text', () => {
  const { socket, state } = fakeSocket(async () => {})
  const received: unknown[] = []
  socket.onmessage = ({ data }) => received.push(data)
  state.message(new TextEncoder().encode('{"a":"é"}').buffer as ArrayBuffer)
  expect(received).toEqual(['{"a":"é"}'])
})

test('a failed send reports an error and closes the socket once', async () => {
  const { socket, state } = fakeSocket(async () => {
    throw new Error('send failed')
  })
  const events: string[] = []
  socket.onerror = () => events.push('error')
  socket.onclose = () => events.push('close')
  socket.send('a')
  socket.send('b')
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(events).toEqual(['error', 'close'])
  expect(state.closes).toBe(1)
})
