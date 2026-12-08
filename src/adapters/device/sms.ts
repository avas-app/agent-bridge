import { startWhileRunning } from '../../runtime/lifecycle'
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

function uninstall() {
  const st = deviceState()
  const undos = st.smsInstalled?.undos ?? []
  delete st.smsInstalled
  // Last first, so a plugin that wrapped on top of another comes off before it.
  for (const undo of undos.reverse()) undo()
}

/** Makes the installed plugins match the newest owner's. The same ones stay, with their pending waits. */
function sync() {
  const st = deviceState()
  const owner = st.smsOwners?.at(-1)
  const installed = st.smsInstalled?.plugins
  if (
    owner &&
    installed?.length === owner.plugins.length &&
    installed.every((plugin, i) => plugin === owner.plugins[i])
  )
    return
  uninstall()
  if (!owner) return
  const undos: (() => void)[] = []
  st.smsInstalled = { plugins: owner.plugins, undos }
  for (const plugin of owner.plugins) {
    try {
      const undo = plugin.install?.({ reactNative: owner.reactNative() })
      if (undo) undos.push(undo)
    } catch (error) {
      console.warn(`[agent-bridge] the SMS plugin ${plugin.name} did not install`, error)
    }
  }
}

const LATE = ' The SMS plugins were only installed by this call, so a wait that was already running is not seen: start it again.'

/** `device.sms`: fake an incoming OTP SMS for the app's SMS libraries. */
export function smsArea(rn: () => ReactNativeLike, plugins: readonly SmsPlugin[] = defaultSmsPlugins): Area {
  const start = () => {
    const st = deviceState()
    const owner = { plugins, reactNative: rn }
    ;(st.smsOwners ??= []).push(owner)
    sync()
    return () => {
      st.smsOwners = st.smsOwners?.filter((other) => other !== owner)
      sync()
    }
  }
  // For tools added after the bridge started, or definitions rebuilt without the start hook.
  const startLate = () => !deviceState().smsOwners?.length && startWhileRunning(start)
  return {
    pending: () => null,
    restore: () => {
      // Undone and installed again: the bridge stays up, and the app's next wait still has to be seen.
      if (!startLate()) {
        uninstall()
        sync()
      }
      return {}
    },
    start,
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
          const late = startLate()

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
            ...(!heard.listeners && { hint: nothingHeard(!!result) + (late ? `.${LATE}` : '') }),
          }
        },
      },
    },
  }
}
