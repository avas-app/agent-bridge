import type { Area, ReactNativeLike, SmsNativeModule } from './types'

type Emitter = { emit: (event: string, payload: unknown) => void; listenerCount?: (event: string) => number }

type Target = {
  library: string
  event: string
  /** Expo module that emits the event. Without it, React Native's DeviceEventEmitter does. */
  expoModule?: string
  payload: (message: string) => unknown
}

// Each payload is what the library's own Android code sends to JS.
const TARGETS: Target[] = [
  { library: 'react-native-otp-verify', event: 'com.faizalshap.otpVerify:otpReceived', payload: (m) => m },
  { library: '@eabdullazyanov/react-native-sms-user-consent', event: 'AKV_SMS_RETRIEVED', payload: (m) => ({ sms: m }) },
  { library: '@peacechen/react-native-otp-autocomplete', event: 'com.jmlavoier.otpAutocomplete:otpReceived', payload: (m) => m },
  { library: 'expo-otp-autofill', event: 'onOtpReceived', expoModule: 'ExpoOtpAutofill', payload: (m) => ({ message: m }) },
  {
    library: 'expo-sms-retriever',
    event: 'onMessage',
    expoModule: 'SmsRetriever',
    // The library's own getOTP takes the first number, even when it isn't the code.
    payload: (m) => ({ value: m, otp: /\b\d+\b/.exec(m)?.[0] ?? null }),
  },
]

const NATIVE_MODULE = 'AgentBridgeSms'

const EMULATOR = "on an Android emulator, send a real SMS instead: adb -s <emulator> emu sms send <number> '<text>\\n<app hash>'"
// The hint depends on whether the native module could have reached the app's receiver.
const nothingHeard = (linked: boolean) =>
  linked
    ? `Nothing heard it: start the app's SMS listener first; no receiver it knows is registered (see registered), so pass receiver to pick one, or ${EMULATOR}`
    : `Nothing heard it: start the app's SMS listener first. Libraries that return a Promise or use a Codegen event need the AgentBridgeSms native module (an Android debug dev build); otherwise, ${EMULATOR}`

function emit(rn: ReactNativeLike, message: string) {
  const expo = (globalThis as { expo?: { modules?: Record<string, Emitter | undefined> } }).expo?.modules
  const via: string[] = []
  let listeners = 0
  for (const { library, event, expoModule, payload } of TARGETS) {
    const target: Emitter | undefined = expoModule ? expo?.[expoModule] : rn.DeviceEventEmitter
    if (typeof target?.emit !== 'function') continue
    const count = target.listenerCount?.(event)
    target.emit(event, payload(message))
    // Without a count there is no telling whether anything heard it.
    if (!count) continue
    via.push(library)
    listeners += count
  }
  return { via, listeners }
}

/** `device.sms`: fake an incoming OTP SMS for the app's SMS libraries. */
export function smsArea(rn: () => ReactNativeLike): Area {
  return {
    pending: () => null,
    restore: () => ({}),
    tools: {
      'device.sms': {
        description:
          "Deliver an incoming SMS to the app's OTP library listeners: [\"Your code is 482913\", { hash?, receiver? }]. hash (the 11-character app hash) is added on its own line; receiver names a BroadcastReceiver class for the AgentBridgeSms native module, when linked. Returns { via, listeners }: which libraries heard it and how many listeners (0 means nothing did, with a hint), plus failed: [{ receiver, error }] for native receivers that threw.",
        maxArgs: 2,
        run: async (text: unknown, options: unknown = {}) => {
          if (typeof text !== 'string' || !text) throw new Error('Pass the SMS text')
          const { hash, receiver } = (options ?? {}) as { hash?: unknown; receiver?: string }
          if (hash !== undefined && (typeof hash !== 'string' || hash.length !== 11))
            throw new Error('hash must be the 11-character app hash')
          const message = hash ? `${text}\n${hash}` : text

          // Null on iOS, in release builds and when the module is not linked.
          const native = rn().TurboModuleRegistry?.get(NATIVE_MODULE) as SmsNativeModule | null | undefined
          const result = await native?.deliver(message, receiver ?? null)
          const failed = result?.failed?.length ? result.failed : undefined
          // A receiver that threw may have done part of its work, so no JS emit on top.
          if (result && (result.delivered.length || failed))
            return {
              via: result.delivered.map((name) => `native:${name}`),
              listeners: result.delivered.length,
              ...(failed && { failed }),
              ...(!result.delivered.length && { hint: 'The receiver threw (see failed)' }),
            }
          // A named receiver means only that one, so no JS emit.
          if (receiver && result)
            return { via: [], listeners: 0, registered: result.registered, hint: `No receiver matched ${receiver}` }

          const heard = emit(rn(), message)
          return {
            ...heard,
            ...(result && { registered: result.registered }),
            ...(!heard.listeners && { hint: nothingHeard(!!result) }),
          }
        },
      },
    },
  }
}
