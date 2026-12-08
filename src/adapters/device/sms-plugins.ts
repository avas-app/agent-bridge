import type { ReactNativeLike } from './types'

export type SmsContext = { reactNative: ReactNativeLike }

/** One way of handing an SMS to a library. */
export type SmsPlugin = {
  /** Listed in `via` when something heard the SMS. */
  name: string
  /** Runs when the bridge starts, for what has to be in place before the app listens. Returns the undo. */
  install?: (context: SmsContext) => () => void
  /** Delivers the message and returns how many listeners got it. */
  deliver: (message: string, context: SmsContext) => number
}

type Emitter = { emit: (event: string, payload: unknown) => void; listenerCount?: (event: string) => number }
type Payload = (message: string) => unknown

function emitTo(target: Emitter | undefined, event: string, payload: Payload, message: string) {
  if (typeof target?.emit !== 'function') return 0
  const count = target.listenerCount?.(event)
  target.emit(event, payload(message))
  // Without a count there is no telling whether anything heard it.
  return count ?? 0
}

/** For a library that listens on React Native's `DeviceEventEmitter`. */
export function emitterPlugin(name: string, event: string, payload: Payload): SmsPlugin {
  return {
    name,
    deliver: (message, { reactNative }) => emitTo(reactNative.DeviceEventEmitter, event, payload, message),
  }
}

/** For a library that listens to an Expo module's event. */
export function expoEventPlugin(name: string, expoModule: string, event: string, payload: Payload): SmsPlugin {
  return {
    name,
    deliver: (message) => {
      const expo = (globalThis as { expo?: { modules?: Record<string, Emitter | undefined> } }).expo?.modules
      return emitTo(expo?.[expoModule], event, payload, message)
    },
  }
}

type Method = (...args: unknown[]) => unknown
type Wait = { owner: string; pending?: (value: unknown) => void; cancel?: () => void }

// On globalThis, so a plugin object made again (a re-render, Fast Refresh) finds the wait the installed wrapper saw.
const WAITS = Symbol.for('@avasapp/agent-bridge/device/sms-waits')
const waits = () => ((globalThis as { [WAITS]?: Map<string, Wait> })[WAITS] ??= new Map<string, Wait>())

/**
 * For a library whose native method returns a Promise of the SMS: wraps the method, and `deliver`
 * resolves the newest call still pending with `resolve(message)`. `cancel` names the method that ends a wait;
 * it is called with no arguments after a delivery.
 */
export function promisePlugin({
  name,
  module,
  method,
  cancel,
  resolve,
}: {
  name: string
  module: string
  method: string
  cancel?: string
  resolve: (message: string) => unknown
}): SmsPlugin {
  const key = `${module}.${method}`
  return {
    name,
    install: ({ reactNative }) => {
      const target = reactNative.TurboModuleRegistry?.get(module) as Record<string, Method | undefined> | null | undefined
      const original = target?.[method]
      if (!target || typeof original !== 'function') return () => {}
      const taken = waits().get(key)
      if (taken) {
        console.warn(`[agent-bridge] the SMS plugin ${name} did not install: ${key} is already wrapped by ${taken.owner}`)
        return () => {}
      }
      const wait: Wait = { owner: name }
      const wrapped: Method = (...args) => {
        const result = original.apply(target, args) as PromiseLike<unknown> | undefined
        if (typeof result?.then !== 'function') return result
        return new Promise((done, fail) => {
          const settle = (value: unknown) => done(value)
          wait.pending = settle
          const forget = () => {
            if (wait.pending === settle) wait.pending = undefined
          }
          result.then(
            (value) => (forget(), done(value)),
            (error) => (forget(), fail(error)),
          )
        })
      }
      target[method] = wrapped
      const originalCancel = cancel ? target[cancel] : undefined
      let wrappedCancel: Method | undefined
      if (cancel && typeof originalCancel === 'function') {
        wrappedCancel = (...args) => {
          wait.pending = undefined
          return originalCancel.apply(target, args)
        }
        target[cancel] = wrappedCancel
        wait.cancel = () => void originalCancel.apply(target, [])
      }
      waits().set(key, wait)
      return () => {
        // Something that wrapped on top of ours stays.
        if (target[method] === wrapped) target[method] = original
        if (cancel && wrappedCancel && target[cancel] === wrappedCancel) target[cancel] = originalCancel
        wait.pending = undefined
        if (waits().get(key) === wait) waits().delete(key)
      }
    },
    deliver: (message) => {
      const wait = waits().get(key)
      const pending = wait?.pending
      if (!wait || !pending) return 0
      const value = resolve(message)
      wait.pending = undefined
      pending(value)
      // The native side is still listening for an SMS the app now has.
      wait.cancel?.()
      return 1
    },
  }
}

/** `@avasapp/react-native-otp-autofill`: `waitForOtp` and `useOtp` resolve with the message. */
export const otpAutofillPlugin = promisePlugin({
  name: '@avasapp/react-native-otp-autofill',
  module: 'OtpAutofill',
  method: 'startListening',
  cancel: 'stopListening',
  resolve: (message) => message,
})

// Each payload is what the library's own Android code sends to JS.
export const defaultSmsPlugins: readonly SmsPlugin[] = [
  emitterPlugin('react-native-otp-verify', 'com.faizalshap.otpVerify:otpReceived', (m) => m),
  emitterPlugin('@eabdullazyanov/react-native-sms-user-consent', 'AKV_SMS_RETRIEVED', (m) => ({ sms: m })),
  emitterPlugin('@peacechen/react-native-otp-autocomplete', 'com.jmlavoier.otpAutocomplete:otpReceived', (m) => m),
  expoEventPlugin('expo-otp-autofill', 'ExpoOtpAutofill', 'onOtpReceived', (m) => ({ message: m })),
  // The library's own getOTP takes the first number, even when it isn't the code.
  expoEventPlugin('expo-sms-retriever', 'SmsRetriever', 'onMessage', (m) => ({
    value: m,
    otp: /\b\d+\b/.exec(m)?.[0] ?? null,
  })),
  otpAutofillPlugin,
]
