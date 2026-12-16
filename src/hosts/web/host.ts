import type { Host } from '../../core/host'
import { measureDomOrFabric } from '../../core/measure'
import { domScreen } from './dom-screen'
import { webRoots } from './roots'

// There is no view-shot on a page, and diag.* is left out until it is checked here.
const OMITTED = /^(screen\.capture|diag\.)/

/** `win` is passed in so the host runs without a browser. */
export function createWebHost(win: Pick<Window, 'innerWidth' | 'innerHeight' | 'location'>): Host {
  return {
    platform: 'web',
    runtime: 'web',
    window: () => ({ width: win.innerWidth, height: win.innerHeight }),
    measure: measureDomOrFabric,
    canMeasure: () => true,
    reload: () => win.location.reload(),
    origin: () => win.location.origin,
    devServerHost: () => win.location.host || null,
    screen: domScreen,
    roots: webRoots,
    omitTools: (name) => OMITTED.test(name),
  }
}
