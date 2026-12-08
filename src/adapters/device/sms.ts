import { defaultSmsPlugins, type SmsPlugin } from './sms-plugins'
import { type Area, deviceState, type ReactNativeLike, type SmsNativeModule } from './types'

const NATIVE_MODULE = 'AgentBridgeSms'

const EMULATOR = "on an Android emulator, send a real SMS instead: adb -s <emulator> emu sms send <number> '<text>\\n<app hash>'"
// The hint depends on whether the native module could have reached the app's receiver.
const nothingHeard = (linked: boolean) =>
  linked
    ? `Nothing heard it: start the app's SMS listener first; no receiver it knows is registered (see registered), so pass receiver to pick one, or ${EMULATOR}`
    : `Nothing heard it: start the app's SMS listener first. Codegen-event libraries, and Promise ones without a plugin, need the AgentBridgeSms native module (an Android debug dev build); otherwise, ${EMULATOR}`

function deliver(plugins: readonly SmsPlugin[], reactNative: ReactNativeLike, message: string) {
  const via: string[] = []
  let listeners = 0
  for (const plugin of plugins) {
    const count = plugin.deliver(message, { reactNative })
    if (!count) continue
    via.push(plugin.name)
    listeners += count
  }
  return { via, listeners }
}

function disarm() {
  const st = deviceState()
  const undos = st.smsUndos ?? []
  delete st.smsUndos
  for (const undo of undos) undo()
}

function arm(plugins: readonly SmsPlugin[], rn: () => ReactNativeLike) {
  disarm()
  const undos: (() => void)[] = []
  deviceState().smsUndos = undos
  for (const plugin of plugins) {
    try {
      const undo = plugin.install?.({ reactNative: rn() })
      if (undo) undos.push(undo)
    } catch (error) {
      console.warn(`[agent-bridge] the SMS plugin ${plugin.name} did not install`, error)
    }
  }
}

/** `device.sms`: fake an incoming OTP SMS for the app's SMS libraries. */
export function smsArea(rn: () => ReactNativeLike, plugins: readonly SmsPlugin[] = defaultSmsPlugins): Area {
  return {
    pending: () => null,
    restore: () => {
      // Undone and installed again: the bridge stays up, and the app's next wait still has to be seen.
      if (deviceState().smsUndos) arm(plugins, rn)
      return {}
    },
    start: () => {
      arm(plugins, rn)
      return disarm
    },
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
          // A receiver that threw may have done part of its work, so no plugins on top.
          if (result && (result.delivered.length || failed))
            return {
              via: result.delivered.map((name) => `native:${name}`),
              listeners: result.delivered.length,
              ...(failed && { failed }),
              ...(!result.delivered.length && { hint: 'The receiver threw (see failed)' }),
            }
          // A named receiver means only that one, so no plugins.
          if (receiver && result)
            return { via: [], listeners: 0, registered: result.registered, hint: `No receiver matched ${receiver}` }

          const heard = deliver(plugins, rn(), message)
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
