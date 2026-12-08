import { ON_BRIDGE_START } from '../runtime/lifecycle'
import type { Tools } from '../runtime/types'
import { appStateArea } from './device/app-state'
import { clockArea } from './device/clock'
import { linkArea } from './device/link'
import { notificationArea } from './device/notification'
import { offlineArea } from './device/offline'
import { smsArea } from './device/sms'
import { type Area, type DeviceToolsOptions, loadReactNative } from './device/types'

export {
  defaultSmsPlugins,
  emitterPlugin,
  expoEventPlugin,
  otpAutofillPlugin,
  promisePlugin,
  type SmsContext,
  type SmsPlugin,
} from './device/sms-plugins'
export type { DeviceToolsOptions, NetInfoLike, NotificationsLike, ReactNativeLike } from './device/types'

/**
 * Fake what comes from outside the JS: an incoming deep link, the app going
 * to the background, going offline, a push notification and (opt in) the clock and an SMS.
 * `device.restore` undoes all of it.
 */
export function deviceTools(options: DeviceToolsOptions = {}): Tools {
  const rn = () => options.reactNative ?? loadReactNative()
  const areas: Area[] = [
    linkArea(rn, options.navigation),
    appStateArea(rn),
    offlineArea(rn, options.NetInfo),
  ]
  if (options.Notifications) areas.push(notificationArea(rn, options.Notifications))
  if (options.time) areas.push(clockArea())
  const sms = options.sms ? smsArea(rn, options.sms === true ? undefined : options.sms.plugins) : undefined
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
  return tools
}
