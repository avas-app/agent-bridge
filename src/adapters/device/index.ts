import { ON_BRIDGE_START } from '../../core/lifecycle'
import { requires } from '../../core/requires'
import type { Tools } from '../../core/types'
import { appStateArea } from './app-state'
import { clockArea } from './clock'
import { linkArea } from './link'
import { notificationArea } from './notification'
import { offlineArea } from './offline'
import { smsArea } from './sms'
import { type Area, type DeviceToolsOptions, loadReactNative, type ReactNativeLike } from './types'

export {
  defaultSmsPlugins,
  emitterPlugin,
  expoEventPlugin,
  otpAutofillPlugin,
  promisePlugin,
  type SmsContext,
  type SmsPlugin,
} from './sms-plugins'
export type { DeviceToolsOptions, NetInfoLike, NotificationsLike, ReactNativeLike } from './types'

/**
 * Fake what comes from outside the JS: an incoming deep link, the app going
 * to the background, going offline, a push notification and (opt in) the clock and an SMS.
 * `device.restore` undoes all of it.
 */
export function deviceTools(options: DeviceToolsOptions = {}): Tools {
  const rn = () => options.reactNative ?? loadReactNative()
  // Guard each area on the React Native API it reads, not on the platform:
  // react-native-web has all of these, a plain web page has no module at all.
  const guard = (area: Area, pick: (rn: ReactNativeLike) => unknown, needs: string): Area => ({
    ...area,
    tools: requires('device', () => Boolean(pick(rn())), needs)(area.tools),
  })
  const emitter = (native: ReactNativeLike) => native.DeviceEventEmitter?.emit
  const areas: Area[] = [
    guard(linkArea(rn, options.navigation), (native) => native.Linking?.getInitialURL, "React Native's Linking"),
    guard(appStateArea(rn), (native) => native.AppState, "React Native's AppState"),
    guard(offlineArea(rn, options.NetInfo), emitter, "React Native's DeviceEventEmitter"),
  ]
  if (options.Notifications)
    areas.push(
      guard(notificationArea(rn, options.Notifications), emitter, "React Native's DeviceEventEmitter"),
    )
  if (options.time) areas.push(clockArea())
  const sms = options.sms
    ? guard(
        smsArea(rn, options.sms === true ? undefined : options.sms.plugins),
        emitter,
        "React Native's DeviceEventEmitter",
      )
    : undefined
  if (sms) areas.push(sms)

  const tools: Tools = Object.assign({}, ...areas.map((a) => a.tools))
  tools['device.restore'] = {
    description: 'Undo every device event: deep link, app state, offline and clock.',
    pending: () => {
      const pending = Object.assign({}, ...areas.map((a) => a.pending()))
      return Object.keys(pending).length ? pending : false
    },
    run: () => {
      const results = areas.map((a) => a.restore())
      // Each area reports its own `restored`; the total is true if any area undid something.
      return { ...Object.assign({}, ...results), restored: results.some((r) => Boolean(r.restored)) }
    },
  }
  // On both, so overriding or filtering one keeps it; `startBridge` runs it once.
  if (sms?.start)
    for (const name of ['device.sms', 'device.restore'])
      Object.assign(tools[name] as object, { [ON_BRIDGE_START]: sms.start })
  // Restore is a device tool too: off where the rest of device is.
  const restore = tools['device.restore']
  tools['device.restore'] = requires('device', () => Boolean(rn()), 'React Native')({
    'device.restore': restore,
  })['device.restore'] as typeof restore
  return tools
}
