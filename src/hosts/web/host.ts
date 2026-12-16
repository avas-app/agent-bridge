import type { Host } from '../../core/host'
import { measureDomOrFabric } from '../../core/measure'
import { domScreen } from './dom-screen'
import { webRoots } from './roots'

// There is no view-shot on a page, and diag.* is left out until it is checked here.
const OMITTED = /^(screen\.capture|diag\.)/

const OPEN_PARAM = 'agentBridgeOpen'

type WebWindow = Pick<Window, 'innerWidth' | 'innerHeight' | 'location'> & Partial<Pick<Window, 'sessionStorage'>>

/** Kept in sessionStorage, so a reload that lost the parameter still reports it. */
function readOpenId(win: WebWindow): string | undefined {
  const given = new URLSearchParams(win.location.search).get(OPEN_PARAM) ?? undefined
  const key = '@avasapp/agent-bridge/open-id'
  try {
    if (given) win.sessionStorage?.setItem(key, given)
    return given ?? win.sessionStorage?.getItem(key) ?? undefined
  } catch {
    // Storage can be blocked.
    return given
  }
}

/** `win` is passed in so the host runs without a browser. */
export function createWebHost(win: WebWindow): Host {
  const openId = readOpenId(win)
  return {
    platform: 'web',
    runtime: 'web',
    window: () => ({ width: win.innerWidth, height: win.innerHeight }),
    measure: measureDomOrFabric,
    canMeasure: () => true,
    reload: () => win.location.reload(),
    origin: () => win.location.origin,
    openId: () => openId,
    // Only for `--open` pages: a duplicated tab copies sessionStorage, and must stay a different app.
    installId: () => openId && `open-${openId}`,
    devServerHost: () => win.location.host || null,
    screen: domScreen,
    roots: webRoots,
    omitTools: (name) => OMITTED.test(name),
  }
}
