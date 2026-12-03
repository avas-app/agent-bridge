import { DevSettings, Dimensions, Platform } from 'react-native'

import type { Host } from '../host'
import { hasFabric, measureDomOrFabric } from '../measure'
import { type ExpoHost, selectReload } from '../tools/app'
import { loadViewShot } from '../tools/capture'
import { rnDevServerHost } from './dev-host'

export const rnHost: Host = {
  // Getters and closures: nothing touches react-native until it is asked for.
  get platform() {
    return Platform.OS
  },
  get runtime() {
    return Platform.OS === 'web' ? ('web' as const) : ('rn' as const)
  },
  window: () => Dimensions.get('window'),
  measure: measureDomOrFabric,
  canMeasure: hasFabric,
  reload: () =>
    selectReload(globalThis as ExpoHost, () => DevSettings.reload())(),
  devServerHost: rnDevServerHost,
  viewShot: loadViewShot,
}
