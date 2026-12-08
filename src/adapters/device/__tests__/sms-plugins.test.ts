import { afterEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'

import * as noop from '../../../noop/device'
import { startBridge } from '../../../runtime/core'
import { restoreTools } from '../../../runtime/tools/restore'
import { ON_BRIDGE_START } from '../../../runtime/lifecycle'
import type { ToolFn, Tools } from '../../../runtime/types'
import * as real from '../../device'
import { deviceTools, emitterPlugin, expoEventPlugin, otpAutofillPlugin, promisePlugin, type SmsPlugin } from '../../device'

const g = globalThis as { expo?: unknown }
const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  delete g.expo
})

function emitter() {
  const bus = new EventEmitter()
  return {
    emit: (e: string, p: unknown) => bus.emit(e, p),
    addListener: (e: string, l: (p: unknown) => void) => bus.on(e, l),
    listenerCount: (e: string) => bus.listenerCount(e),
  }
}

/** Shaped like the real module: a second start cancels the first, stop rejects the pending wait. */
function fakeOtpModule() {
  let current: { resolve: (m: string) => void; reject: (e: Error) => void } | undefined
  const stop = mock(() => {
    current?.reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }))
    current = undefined
  })
  const start = mock(() => {
    stop.getMockImplementation()!()
    return new Promise<string>((resolve, reject) => {
      current = { resolve, reject }
    })
  })
  return {
    module: { startListening: start, stopListening: stop, getAppHash: async () => 'FA+9qCX9VSu' },
    start,
    stop,
    receive: (message: string) => current?.resolve(message),
  }
}

const reactNative = (modules: Record<string, unknown> = {}) => ({
  DeviceEventEmitter: emitter(),
  TurboModuleRegistry: { get: (name: string) => modules[name] ?? null },
})

type RN = ReturnType<typeof reactNative>

/** The tools, with the start hook run as `startBridge` runs it. */
function started(rn: RN, sms: true | { plugins?: SmsPlugin[] } = true) {
  const tools = deviceTools({ sms, reactNative: rn as never })
  const hook = (tools['device.restore'] as unknown as { [ON_BRIDGE_START]: () => () => void })[ON_BRIDGE_START]
  stops.push(hook())
  return tools
}
const run = (tools: Tools, name: string, ...args: unknown[]) =>
  (tools[name] as { run: ToolFn }).run(...args) as Promise<Record<string, unknown>>
const sms = (tools: Tools, text = 'Your code is 482913') => run(tools, 'device.sms', text)

describe('helpers', () => {
  test('emitterPlugin emits its payload and counts the listeners', () => {
    const rn = reactNative()
    const listener = mock()
    rn.DeviceEventEmitter.addListener('my:sms', listener)
    const plugin = emitterPlugin('mine', 'my:sms', (m) => ({ body: m }))
    expect(plugin.deliver('hi', { reactNative: rn as never })).toBe(1)
    expect(listener.mock.calls).toEqual([[{ body: 'hi' }]])
    expect(plugin.install).toBeUndefined()
  })

  test('expoEventPlugin emits on its Expo module, and is 0 without it', () => {
    const context = { reactNative: reactNative() as never }
    const plugin = expoEventPlugin('mine', 'MyModule', 'onSms', (m) => m)
    expect(plugin.deliver('hi', context)).toBe(0)
    const module = emitter()
    const listener = mock()
    module.addListener('onSms', listener)
    g.expo = { modules: { MyModule: module } }
    expect(plugin.deliver('hi', context)).toBe(1)
    expect(listener.mock.calls).toEqual([['hi']])
    expect(plugin.install).toBeUndefined()
  })

  const mine = () =>
    promisePlugin({ name: 'mine', module: 'Mine', method: 'startListening', resolve: (m) => ({ body: m }) })

  test('promisePlugin with no pending call has 0 listeners', async () => {
    const otp = fakeOtpModule()
    const tools = started(reactNative({ Mine: otp.module }), { plugins: [mine()] })
    expect(await sms(tools)).toMatchObject({ via: [], listeners: 0 })
  })

  test('promisePlugin resolves the pending call with resolve(message), once', async () => {
    const otp = fakeOtpModule()
    const tools = started(reactNative({ Mine: otp.module }), { plugins: [mine()] })
    const wait = otp.module.startListening()
    expect(await sms(tools, 'hi')).toEqual({ via: ['mine'], listeners: 1 })
    expect(await wait).toEqual({ body: 'hi' } as never)
    expect(await sms(tools)).toMatchObject({ listeners: 0 })
  })

  test('a call the library settled itself is no longer pending', async () => {
    const otp = fakeOtpModule()
    const tools = started(reactNative({ Mine: otp.module }), { plugins: [mine()] })
    const wait = otp.module.startListening()
    otp.receive('a real SMS')
    expect(await wait).toBe('a real SMS')
    expect(await sms(tools)).toMatchObject({ listeners: 0 })
  })

  test('absent module or method: nothing to install, nothing heard', async () => {
    const other = { somethingElse: () => {} }
    for (const modules of [{}, { Mine: other }]) {
      const tools = started(reactNative(modules), { plugins: [mine()] })
      expect(await sms(tools)).toMatchObject({ listeners: 0 })
    }
    expect(Object.keys(other)).toEqual(['somethingElse'])
  })
})

describe('otpAutofillPlugin', () => {
  const setup = () => {
    const otp = fakeOtpModule()
    const rn = reactNative({ OtpAutofill: otp.module })
    return { otp, rn, tools: started(rn) }
  }

  test('is in the defaults and resolves the wait with the raw message, then stops the native listener', async () => {
    const { otp, tools } = setup()
    const wait = otp.module.startListening()
    expect(await sms(tools)).toEqual({ via: ['@avasapp/react-native-otp-autofill'], listeners: 1 })
    expect(await wait).toBe('Your code is 482913')
    expect(otp.stop).toHaveBeenCalledTimes(1)
  })

  test('a cancelled call is dropped', async () => {
    const { otp, tools } = setup()
    const wait = otp.module.startListening()
    otp.module.stopListening()
    await expect(wait).rejects.toThrow('cancelled')
    expect(await sms(tools)).toMatchObject({ listeners: 0 })
  })

  test('a second startListening replaces the first', async () => {
    const { otp, tools } = setup()
    const first = otp.module.startListening()
    const firstResult = first.catch((e) => e.code)
    const second = otp.module.startListening()
    expect(await firstResult).toBe('CANCELLED')
    expect(await sms(tools)).toMatchObject({ listeners: 1 })
    expect(await second).toBe('Your code is 482913')
  })

  test('wraps only once the bridge starts, and the stop puts the methods back', () => {
    const otp = fakeOtpModule()
    const tools = deviceTools({ sms: true, reactNative: reactNative({ OtpAutofill: otp.module }) as never })
    expect(otp.module.startListening).toBe(otp.start)
    const stop = (tools['device.restore'] as unknown as { [ON_BRIDGE_START]: () => () => void })[ON_BRIDGE_START]()
    expect(otp.module.startListening).not.toBe(otp.start)
    expect(otp.module.stopListening).not.toBe(otp.stop)
    stop()
    expect(otp.module.startListening).toBe(otp.start)
    expect(otp.module.stopListening).toBe(otp.stop)
  })

  test('starting twice (two renders, Fast Refresh) does not stack wrappers', () => {
    const { otp, rn } = setup()
    started(rn)
    for (const stop of stops.splice(0)) stop()
    expect(otp.module.startListening).toBe(otp.start)
  })

  test('deliver from tools made again still finds the wait', async () => {
    const { otp, rn } = setup()
    const wait = otp.module.startListening()
    const fresh = deviceTools({ sms: true, reactNative: rn as never })
    expect(await sms(fresh)).toMatchObject({ listeners: 1 })
    expect(await wait).toBe('Your code is 482913')
  })

  test('the native module goes first, and a named receiver skips plugins', async () => {
    const otp = fakeOtpModule()
    const deliver = mock(async () => ({ delivered: [], registered: ['com.x.Receiver'] }))
    const tools = started(reactNative({ OtpAutofill: otp.module, AgentBridgeSms: { deliver } }))
    void otp.module.startListening()
    expect(await run(tools, 'device.sms', 'hi', { receiver: 'com.x.Missing' })).toMatchObject({ listeners: 0 })
    expect(await sms(tools)).toMatchObject({ listeners: 1, registered: ['com.x.Receiver'] })
  })
})

describe('custom plugins and the bridge', () => {
  const custom = () => {
    const undo = mock()
    const install = mock(() => undo)
    const deliver = mock(() => 2)
    return { undo, install, deliver, plugin: { name: 'custom', install, deliver } }
  }

  test('replace the defaults and show in via', async () => {
    const rn = reactNative()
    rn.DeviceEventEmitter.addListener('com.faizalshap.otpVerify:otpReceived', mock())
    const c = custom()
    const tools = started(rn, { plugins: [c.plugin] })
    expect(await sms(tools, 'hi')).toEqual({ via: ['custom'], listeners: 2 })
    expect(c.deliver).toHaveBeenCalledWith('hi', { reactNative: rn })
  })

  test('bridge.restore runs the undo and installs again, and the bridge stop only undoes', async () => {
    const c = custom()
    const tools = deviceTools({ sms: { plugins: [c.plugin] }, reactNative: reactNative() as never })
    const all = (): Tools => ({ ...restoreTools(all), ...tools })
    const stop = startBridge({
      tools,
      transports: [],
      host: { platform: 'test', runtime: 'test' } as never,
    })
    expect(c.install).toHaveBeenCalledTimes(1)
    await run(all(), 'bridge.restore')
    expect(c.undo).toHaveBeenCalledTimes(1)
    expect(c.install).toHaveBeenCalledTimes(2)
    stop()
    expect(c.undo).toHaveBeenCalledTimes(2)
    await run(all(), 'bridge.restore')
    expect(c.install).toHaveBeenCalledTimes(2)
  })

  test('a wait from before bridge.restore is dropped, and the next one is caught', async () => {
    const otp = fakeOtpModule()
    const tools = started(reactNative({ OtpAutofill: otp.module }))
    void otp.module.startListening().catch(() => {})
    await run(tools, 'device.restore')
    expect(await sms(tools)).toMatchObject({ listeners: 0 })
    const next = otp.module.startListening()
    expect(await sms(tools)).toMatchObject({ listeners: 1 })
    expect(await next).toBe('Your code is 482913')
  })

  test('a plugin that fails to install leaves the others working', async () => {
    const warn = console.warn
    console.warn = mock()
    try {
      const broken = { name: 'broken', install: () => { throw new Error('no') }, deliver: () => 0 }
      const c = custom()
      started(reactNative(), { plugins: [broken, c.plugin] })
      expect(c.install).toHaveBeenCalledTimes(1)
      expect(console.warn).toHaveBeenCalledTimes(1)
    } finally {
      console.warn = warn
    }
  })

  test('release builds export every plugin name, doing nothing', () => {
    expect(Object.keys(noop).sort()).toEqual(Object.keys(real).sort())
    expect(noop.defaultSmsPlugins).toEqual([])
    expect(noop.otpAutofillPlugin.deliver()).toBe(0)
    expect(otpAutofillPlugin.name).toBe(noop.otpAutofillPlugin.name)
  })
})
