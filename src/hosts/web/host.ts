import type { Host } from '../../core/host'
import { measureDomOrFabric } from '../../core/measure'
import { watchSecretFields } from '../../shared/secret-field'
import { domScreen } from './dom-screen'
import { webRoots } from './roots'

// There is no view-shot on a page, and diag.* is left out until it is checked here.
const OMITTED = /^(screen\.capture|diag\.)/

const OPEN_PARAM = 'agentBridgeOpen'

type WebWindow = Pick<Window, 'innerWidth' | 'innerHeight' | 'location'> &
  Partial<Pick<Window, 'document' | 'sessionStorage' | 'name'>>

/** Kept in sessionStorage, so a reload that lost the parameter still reports it. */
function readOpenId(win: WebWindow): string | undefined {
  const valid = (id: string | null | undefined) => (id && /^[0-9a-f]{16}$/.test(id) ? id : undefined)
  const given = valid(new URLSearchParams(win.location.search).get(OPEN_PARAM))
  const key = '@avasapp/agent-bridge/open-id'
  try {
    if (given) win.sessionStorage?.setItem(key, given)
    return given ?? valid(win.sessionStorage?.getItem(key))
  } catch {
    // Storage can be blocked.
    return given
  }
}

/** `window.name` survives a reload but, unlike sessionStorage, isn't copied to a duplicated tab. */
function readTabId(win: WebWindow): string | undefined {
  const prefix = 'agentBridge:'
  if (!win.name) win.name = prefix + Math.random().toString(36).slice(2, 10)
  // A name the app set is left alone.
  return win.name.startsWith(prefix) ? win.name.slice(prefix.length) : undefined
}

/** `win` is passed in so the host runs without a browser. */
export function createWebHost(win: WebWindow): Host {
  if (win.document) watchSecretFields(win.document)
  const openId = readOpenId(win)
  const tabId = openId && readTabId(win)
  return {
    platform: 'web',
    runtime: 'web',
    window: () => ({ width: win.innerWidth, height: win.innerHeight }),
    measure: measureDomOrFabric,
    canMeasure: () => true,
    reload: () => win.location.reload(),
    origin: () => win.location.origin,
    openId: () => openId,
    // Only for `--open` pages: per tab, so a duplicate with the same open id is another app.
    installId: () => openId && (tabId ? `open-${openId}-${tabId}` : `open-${openId}`),
    devServerHost: () => win.location.host || null,
    screen: domScreen,
    roots: webRoots,
    omitTools: (name) => OMITTED.test(name),
  }
}
