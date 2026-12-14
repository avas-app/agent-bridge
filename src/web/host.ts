import type { Host } from '../runtime/host'
import { measureDomOrFabric } from '../runtime/measure'

// screen.* and diag.* read React Native shaped props, which a DOM page doesn't have.
const RN_ONLY = /^(screen|diag)\./

/** `win` is passed in so the host runs without a browser. */
export function createWebHost(win: Pick<Window, 'innerWidth' | 'innerHeight' | 'location'>): Host {
  return {
    platform: 'web',
    runtime: 'web',
    window: () => ({ width: win.innerWidth, height: win.innerHeight }),
    measure: measureDomOrFabric,
    canMeasure: () => true,
    reload: () => win.location.reload(),
    devServerHost: () => win.location.host || null,
    omitTools: (name) => RN_ONLY.test(name),
  }
}
