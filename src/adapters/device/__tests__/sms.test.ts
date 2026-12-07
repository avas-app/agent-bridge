import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'

import { deviceTools as noopDeviceTools } from '../../../noop/device'
import type { ToolFn, Tools } from '../../../runtime/types'
import { deviceTools } from '../../device'

function emitter() {
  const bus = new EventEmitter()
  return {
    emit: (e: string, p: unknown) => bus.emit(e, p),
    addListener: (e: string, l: (p: unknown) => void) => bus.on(e, l),
    listenerCount: (e: string) => bus.listenerCount(e),
  }
}

const OTP_VERIFY = 'com.faizalshap.otpVerify:otpReceived'
const CONSENT = 'AKV_SMS_RETRIEVED'
const AUTOCOMPLETE = 'com.jmlavoier.otpAutocomplete:otpReceived'
const TEXT = 'Your code is 482913'

let bus: ReturnType<typeof emitter>
let expoOtp: ReturnType<typeof emitter>
let expoRetriever: ReturnType<typeof emitter>
const g = globalThis as { expo?: unknown }

beforeEach(() => {
  bus = emitter()
  expoOtp = emitter()
  expoRetriever = emitter()
  g.expo = { modules: { ExpoOtpAutofill: expoOtp, SmsRetriever: expoRetriever } }
})
afterEach(() => {
  delete g.expo
})

const tools = (extra: Record<string, unknown> = {}): Tools =>
  deviceTools({ sms: true, reactNative: { DeviceEventEmitter: bus, ...extra } as never })
const sms = (t: Tools, ...args: unknown[]) => {
  const tool = t['device.sms'] as { run: ToolFn }
  return tool.run(...args) as Promise<Record<string, unknown>>
}
const listen = (target: ReturnType<typeof emitter>, event: string) => {
  const listener = mock()
  target.addListener(event, listener)
  return listener
}

test('is left out without sms: true, and release builds expose nothing', () => {
  expect(deviceTools({ reactNative: {} as never })['device.sms']).toBeUndefined()
  expect((noopDeviceTools as (o: unknown) => Tools)({ sms: true })).toEqual({})
})

describe('JS emit', () => {
  test('each library gets the payload its native side sends', async () => {
    const verify = listen(bus, OTP_VERIFY)
    const consent = listen(bus, CONSENT)
    const autocomplete = listen(bus, AUTOCOMPLETE)
    const autofill = listen(expoOtp, 'onOtpReceived')
    const retriever = listen(expoRetriever, 'onMessage')

    expect(await sms(tools(), TEXT)).toEqual({
      via: [
        'react-native-otp-verify',
        '@eabdullazyanov/react-native-sms-user-consent',
        '@peacechen/react-native-otp-autocomplete',
        'expo-otp-autofill',
        'expo-sms-retriever',
      ],
      listeners: 5,
    })
    expect(verify.mock.calls).toEqual([[TEXT]])
    expect(consent.mock.calls).toEqual([[{ sms: TEXT }]])
    expect(autocomplete.mock.calls).toEqual([[TEXT]])
    expect(autofill.mock.calls).toEqual([[{ message: TEXT }]])
    expect(retriever.mock.calls).toEqual([[{ value: TEXT, otp: '482913' }]])
  })

  test('via names only what listens, and listeners counts them all', async () => {
    listen(bus, OTP_VERIFY)
    listen(bus, OTP_VERIFY)
    expect(await sms(tools(), TEXT)).toEqual({ via: ['react-native-otp-verify'], listeners: 2 })
  })

  test('nobody listening says so and names the emulator path', async () => {
    delete g.expo
    const result = await sms(tools(), TEXT)
    expect(result).toMatchObject({ via: [], listeners: 0 })
    expect(result.hint).toContain('emu sms send')
    expect(result.hint).toContain('need the AgentBridgeSms native module')
  })

  test('expo-sms-retriever gets the first number, as its own getOTP does', async () => {
    const retriever = listen(expoRetriever, 'onMessage')
    await sms(tools(), 'Order 12: your code is 482913')
    expect(retriever.mock.calls[0]?.[0]).toMatchObject({ otp: '12' })
  })

  test('an emitter without listenerCount is emitted to but not counted as heard', async () => {
    delete g.expo
    const emit = mock()
    const result = await sms(tools({ DeviceEventEmitter: { emit } }), TEXT)
    expect(emit).toHaveBeenCalledWith(OTP_VERIFY, TEXT)
    expect(result).toMatchObject({ via: [], listeners: 0 })
    expect(result.hint).toBeDefined()
  })

  test('hash goes on its own line, and bad input is rejected', async () => {
    const verify = listen(bus, OTP_VERIFY)
    await sms(tools(), TEXT, { hash: 'FA+9qCX9VSu' })
    expect(verify).toHaveBeenCalledWith(`${TEXT}\nFA+9qCX9VSu`)
    await expect(sms(tools(), TEXT, { hash: 'short' })).rejects.toThrow('11-character')
    await expect(sms(tools(), '')).rejects.toThrow('SMS text')
  })
})

describe('native module', () => {
  const withNative = (deliver: (...args: unknown[]) => unknown) =>
    tools({ TurboModuleRegistry: { get: (name: string) => (name === 'AgentBridgeSms' ? { deliver } : null) } })

  test('goes first, and a delivery skips the JS emit', async () => {
    const verify = listen(bus, OTP_VERIFY)
    const deliver = mock(async () => ({ delivered: ['com.x.Receiver'], registered: ['com.x.Receiver'] }))
    expect(await sms(withNative(deliver), TEXT)).toEqual({ via: ['native:com.x.Receiver'], listeners: 1 })
    expect(deliver).toHaveBeenCalledWith(TEXT, null)
    expect(verify).not.toHaveBeenCalled()
  })

  test('absent (TurboModuleRegistry.get returns null) means the JS emit', async () => {
    listen(bus, OTP_VERIFY)
    const t = tools({ TurboModuleRegistry: { get: () => null } })
    expect(await sms(t, TEXT)).toEqual({ via: ['react-native-otp-verify'], listeners: 1 })
  })

  test('nothing delivered falls back to the JS emit and lists the registered receivers', async () => {
    const verify = listen(bus, OTP_VERIFY)
    const deliver = mock(async () => ({ delivered: [], registered: ['com.other.Receiver'] }))
    expect(await sms(withNative(deliver), TEXT)).toEqual({
      via: ['react-native-otp-verify'],
      listeners: 1,
      registered: ['com.other.Receiver'],
    })
    expect(verify).toHaveBeenCalledTimes(1)
  })

  test('with the module linked, nothing heard points at registered receivers, not at linking it', async () => {
    delete g.expo
    const deliver = mock(async () => ({ delivered: [], registered: ['com.other.Receiver'] }))
    const result = await sms(withNative(deliver), TEXT)
    expect(result).toMatchObject({ via: [], listeners: 0, registered: ['com.other.Receiver'] })
    expect(result.hint).toContain('pass receiver')
    expect(result.hint).not.toContain('need the AgentBridgeSms native module')
  })

  test('a named receiver that does not match delivers nothing, not even from JS', async () => {
    const verify = listen(bus, OTP_VERIFY)
    const deliver = mock(async () => ({ delivered: [], registered: ['com.other.Receiver'] }))
    expect(await sms(withNative(deliver), TEXT, { receiver: 'com.x.Missing' })).toEqual({
      via: [],
      listeners: 0,
      registered: ['com.other.Receiver'],
      hint: 'No receiver matched com.x.Missing',
    })
    expect(deliver).toHaveBeenCalledWith(TEXT, 'com.x.Missing')
    expect(verify).not.toHaveBeenCalled()
  })

  test('a receiver that threw comes back in failed, beside what was delivered', async () => {
    const failed = [{ receiver: 'com.x.Broken', error: 'java.lang.IllegalStateException' }]
    const deliver = async () => ({ delivered: ['com.x.Fine'], registered: ['com.x.Broken', 'com.x.Fine'], failed })
    expect(await sms(withNative(deliver), TEXT)).toEqual({ via: ['native:com.x.Fine'], listeners: 1, failed })
  })

  test('when every matched receiver threw, there is no JS emit and no "no receiver matched"', async () => {
    const verify = listen(bus, OTP_VERIFY)
    const failed = [{ receiver: 'com.x.Broken', error: 'java.lang.IllegalStateException' }]
    const deliver = async () => ({ delivered: [], registered: ['com.x.Broken'], failed })
    expect(await sms(withNative(deliver), TEXT, { receiver: 'com.x.Broken' })).toEqual({
      via: [],
      listeners: 0,
      failed,
      hint: 'The receiver threw (see failed)',
    })
    expect(verify).not.toHaveBeenCalled()
  })

  test('a rejection reaches the caller without a JS emit', async () => {
    const verify = listen(bus, OTP_VERIFY)
    const fails = async () => {
      throw new Error('Play Services classes are missing')
    }
    await expect(sms(withNative(fails), TEXT)).rejects.toThrow('Play Services')
    expect(verify).not.toHaveBeenCalled()
  })
})
