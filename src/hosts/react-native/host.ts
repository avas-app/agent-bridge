import { DevSettings, Dimensions, Platform } from 'react-native'

import type { Host } from '../../core/host'
import { hasFabric, measureDomOrFabric } from '../../core/measure'
import { type ExpoHost, selectReload } from '../../core/tools/app'
import { loadViewShot } from '../../core/tools/capture'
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
