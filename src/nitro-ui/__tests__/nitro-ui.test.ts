import { afterEach, expect, test } from 'bun:test'

import type { ResultMessage } from '../../shared/protocol'
import { startBridge } from '../../runtime/core'
import { daemonTransport } from '../../runtime/daemon-transport'
import type { Fiber, Rect } from '../../runtime/find-text-core'
import { setHost } from '../../runtime/host'
import { composite, installHook, tree } from '../../runtime/screen/__tests__/fake-tree'
import type { TransportContext } from '../../runtime/types'
import { prepareDevToolsHook } from '../devtools-hook'
import { createNitroHost, type NitroModules } from '../host'
import type { NitroSocket } from '../socket'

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

function app(screen: Fiber[]) {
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
      host: createNitroHost(modules),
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

test('scroll, swipe and pan say they are not supported', async () => {
  const pan = recognizer({ onPan: () => {} })
  const { reply } = app([
    view(100, { gestureRecognizers: [pan] }, label('Drag me', 100)),
    label('Below the fold', 900),
  ])
  for (const tool of ['screen.scroll', 'screen.swipe', 'screen.pan'])
    expect((await reply(tool, { toEnd: true })).error).toBe(`${tool} is not supported on NitroUI yet; use agent-device`)
  expect((await reply('screen.press', 'Below the fold', { scroll: true })).error).toContain(
    'Scrolling is not supported on NitroUI yet',
  )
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
