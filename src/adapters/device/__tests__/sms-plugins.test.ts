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

const bridge = (tools: Tools | (() => Tools)) => {
  const stop = startBridge({ tools, transports: [], host: { platform: 'test', runtime: 'test' } as never })
  let stopped = false
  const once = () => {
    if (!stopped) stop()
    stopped = true
  }
  stops.push(once)
  return once
}

const quiet = async (body: (warn: ReturnType<typeof mock>) => unknown) => {
  const original = console.warn
  const warn = mock()
  console.warn = warn
  try {
    await body(warn)
  } finally {
    console.warn = original
  }
}

const otpSetup = () => {
  const otp = fakeOtpModule()
  const rn = reactNative({ OtpAutofill: otp.module })
  const make = (plugins?: SmsPlugin[]) => deviceTools({ sms: plugins ? { plugins } : true, reactNative: rn as never })
  const wrapped = () => otp.module.startListening !== otp.start
  return { otp, rn, make, wrapped }
}

const startAgain = /already running.*start it again/

describe('overlapping bridges', () => {
  test('stopping the older bridge leaves the newer one hearing, and a running wait alive', async () => {
    const { otp, make, wrapped } = otpSetup()
    const stopA = bridge(make())
    const wait = otp.module.startListening()
    const b = make()
    const stopB = bridge(b)
    stopA()
    expect(await sms(b)).toMatchObject({ listeners: 1 })
    expect(await wait).toBe('Your code is 482913')
    stopB()
    expect(wrapped()).toBe(false)
    expect(otp.module.stopListening).toBe(otp.stop)
  })

  test('stopping the newer bridge puts the older one’s plugins back', () => {
    const live = new Set<string>()
    const plugin = (name: string): SmsPlugin => ({
      name,
      install: () => (live.add(name), () => void live.delete(name)),
      deliver: () => 0,
    })
    const { make } = otpSetup()
    const stopA = bridge(make([plugin('a')]))
    const stopB = bridge(make([plugin('b')]))
    expect([...live]).toEqual(['b'])
    stopB()
    expect([...live]).toEqual(['a'])
    stopA()
    expect([...live]).toEqual([])
  })
})

describe('stacked plugins', () => {
  const on = (name: string) =>
    promisePlugin({ name, module: 'OtpAutofill', method: 'startListening', cancel: 'stopListening', resolve: (m) => `${name}: ${m}` })

  test('undos run in reverse order of install', () => {
    const calls: string[] = []
    const plugin = (name: string): SmsPlugin => ({ name, install: () => () => calls.push(name), deliver: () => 0 })
    const stop = bridge(otpSetup().make([plugin('first'), plugin('second')]))
    stop()
    expect(calls).toEqual(['second', 'first'])
  })

  test('two plugins on one method: the first one wins, with a warning, and nothing is left behind', () =>
    quiet(async (warn) => {
      const { otp, make, wrapped } = otpSetup()
      const tools = make([on('first'), on('second')])
      const stop = bridge(tools)
      expect(warn.mock.calls.join()).toMatch(/second.*OtpAutofill\.startListening.*first/)
      const wait = otp.module.startListening()
      expect(await sms(tools, 'hi')).toEqual({ via: ['first'], listeners: 1 })
      expect(await wait).toBe('first: hi')
      stop()
      expect(wrapped()).toBe(false)
      expect(otp.module.stopListening).toBe(otp.stop)
    }))

  test('restoring over and over adds no layers', () =>
    quiet(async () => {
      const { otp, make, wrapped } = otpSetup()
      const tools = make([on('first'), on('second')])
      const stop = bridge(tools)
      for (let i = 0; i < 3; i++) await run(tools, 'device.restore')
      void otp.module.startListening().catch(() => {})
      expect(otp.start).toHaveBeenCalledTimes(1)
      stop()
      expect(wrapped()).toBe(false)
      expect(otp.module.stopListening).toBe(otp.stop)
    }))
})

describe('tools added after the bridge started', () => {
  const late = () => {
    const setup = otpSetup()
    let on = false
    const tools = () => (on ? setup.make() : {})
    const stop = bridge(tools)
    on = true
    return { ...setup, tools: setup.make(), stop }
  }

  test('the first device.sms installs, says a running wait is not seen, and the stop undoes', async () => {
    const { otp, tools, stop, wrapped } = late()
    void otp.module.startListening().catch(() => {})
    const first = await sms(tools)
    expect(first).toMatchObject({ listeners: 0 })
    expect(first.hint).toMatch(startAgain)
    const next = otp.module.startListening()
    expect(await sms(tools)).toEqual({ via: ['@avasapp/react-native-otp-autofill'], listeners: 1 })
    expect(await next).toBe('Your code is 482913')
    expect((await sms(tools)).hint).not.toMatch(startAgain)
    stop()
    expect(wrapped()).toBe(false)
  })

  test('bridge.restore installs too', async () => {
    const { tools, stop, wrapped } = late()
    await run(tools, 'device.restore')
    expect(wrapped()).toBe(true)
    stop()
    expect(wrapped()).toBe(false)
  })

  test('with no bridge running nothing is installed', async () => {
    const { make, wrapped } = otpSetup()
    const tools = make()
    await sms(tools)
    await run(tools, 'device.restore')
    expect(wrapped()).toBe(false)
  })
})

describe('the start hook and rebuilt definitions', () => {
  test('device.restore overridden: still installed at start', () => {
    const { make, wrapped } = otpSetup()
    bridge({ ...make(), 'device.restore': { run: () => ({}) } })
    expect(wrapped()).toBe(true)
  })

  test('both tools carry it and it installs once', () => {
    const install = mock(() => () => {})
    bridge(otpSetup().make([{ name: 'once', install, deliver: () => 0 }]))
    expect(install).toHaveBeenCalledTimes(1)
  })

  test('definitions rebuilt without it: the first device.sms installs', async () => {
    const { make, wrapped } = otpSetup()
    const rebuilt: Tools = Object.fromEntries(
      Object.entries(make()).map(([name, def]) => [name, { run: (def as { run: ToolFn }).run }]),
    )
    bridge(rebuilt)
    expect(wrapped()).toBe(false)
    expect((await sms(rebuilt)).hint).toMatch(startAgain)
    expect(wrapped()).toBe(true)
  })
})

describe('promisePlugin leaves the method’s own behaviour alone', () => {
  const setup = (start: () => unknown) => {
    const stopWaiting = mock((..._args: unknown[]) => {})
    const module = { start, stop: stopWaiting }
    const plugin = promisePlugin({ name: 'p', module: 'M', method: 'start', cancel: 'stop', resolve: (m) => m })
    const tools = deviceTools({ sms: { plugins: [plugin] }, reactNative: reactNative({ M: module }) as never })
    bridge(tools)
    return { module, tools, stopWaiting }
  }

  test('a synchronous throw stays synchronous', () => {
    const { module } = setup(() => {
      throw new Error('not linked')
    })
    let thrown: unknown
    try {
      void (module.start() as Promise<unknown>).catch(() => {})
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({ message: 'not linked' })
  })

  test('a result that is not a Promise comes back as it is, and nothing is pending', async () => {
    const result = { id: 1 }
    const { module, tools } = setup(() => result)
    expect(module.start()).toBe(result)
    expect(await sms(tools)).toMatchObject({ listeners: 0 })
  })

  test('cancel is called with no arguments after delivery', async () => {
    const { module, tools, stopWaiting } = setup(() => new Promise(() => {}))
    const wait = module.start() as Promise<unknown>
    await sms(tools, 'hi')
    expect(await wait).toBe('hi')
    expect(stopWaiting.mock.calls).toEqual([[]])
  })
})
