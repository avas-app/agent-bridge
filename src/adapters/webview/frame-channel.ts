// The iframe channel: the framed page runs exposeFrame (src/dom/expose.ts) and the
// two talk over postMessage. The browser's event.origin and event.source say who
// is talking; the token, new for every document, ties a message to that document.
import { frameOrigins, originOf } from '../../shared/origin'
import { RUNTIME_MARKER } from '../../shared/protocol'
import {
  allowedOrigins,
  checkedIn,
  dropPending,
  loaded,
  navigated,
  notAllowed,
  type PageOptions,
  pageReported,
  randomNonce,
  record,
  registerPage,
  requireVerified,
  safeStringify,
} from './host-core'

export type FrameOptions = PageOptions & {
  /** Origins the framed page may be read and driven on, besides the origin of the iframe's `src`. */
  allowedOrigins: string[]
}

/**
 * Registers an iframe so the `webview.*` tools read and drive it. The framed page
 * calls `exposeFrame`. List its origin in `allowedOrigins`; the origin of the
 * iframe's `src` is allowed too. Returns a function that unregisters it.
 */
export function registerFrame(iframe: HTMLIFrameElement, options: FrameOptions): () => void {
  let listedFrom = options.allowedOrigins
  let listed = frameOrigins(listedFrom, 'registerFrame')
  // A use, so a bundler keeps the marker assert-absent looks for.
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(RUNTIME_MARKER)] = true
  const view = iframe.ownerDocument.defaultView as unknown as Window & typeof globalThis
  /** The id of the framed document that last said hello. */
  let current: string | undefined
  let receiving = false

  const srcOrigin = (): string | undefined => {
    const src = iframe.getAttribute('src')
    if (!src) return undefined
    try {
      return originOf(new URL(src, iframe.ownerDocument.baseURI).href)
    } catch {
      return undefined
    }
  }
  const post = (message: unknown, origin: string) => iframe.contentWindow?.postMessage(message, origin)
  // Carries nothing, so any origin may have it.
  const probe = () => iframe.contentWindow?.postMessage({ __agentBridge: 1, kind: 'probe' }, '*')

  const page = registerPage(options, (entry) => {
    const trustSrc = () => {
      if (!entry.initialOrigin || entry.initialOrigin === 'null') entry.initialOrigin = srcOrigin() ?? 'null'
    }

    const onMessage = (event: MessageEvent) => {
      if (!iframe.contentWindow || event.source !== iframe.contentWindow || event.origin === 'null') return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.__agentBridge !== 1) {
        // webview.receive's own event is already logged.
        if (!receiving)
          record(entry, 'page→app', 'onMessage', typeof data === 'string' ? data : safeStringify(data))
        return
      }
      trustSrc()
      const allowed = allowedOrigins(entry).includes(event.origin)
      const url =
        typeof data.url === 'string' && originOf(data.url) === event.origin ? data.url : undefined
      if (data.kind === 'hello' && typeof data.doc === 'string') {
        if (!allowed) {
          // Only enough to refuse calls: it must not settle or replace the allowed page's state.
          entry.origin = event.origin
          entry.url = event.origin
          entry.handshake = false
          dropPending(entry, notAllowed(entry).message)
          // Calls still waiting for a check-in are refused now too.
          for (const listener of [...entry.onHandshake]) listener()
          return
        }
        if (data.doc !== current) {
          // The full URL follows in a state message, after init.
          navigated(entry, event.origin)
          entry.token = randomNonce()
          current = data.doc
        }
        entry.origin = event.origin
        // Its script is running, whether or not the load event has fired or been seen.
        entry.loaded = true
        entry.nativeLoaded = true
        post({ __agentBridge: 1, kind: 'init', doc: data.doc, t: entry.token }, event.origin)
        checkedIn(entry)
        return
      }
      if (!allowed || event.origin !== entry.origin || data.t !== entry.token) return
      if (data.kind === 'state') entry.url = url ?? entry.url
      else if (data.kind === 'bye') {
        navigated(entry, undefined)
        current = undefined
        entry.token = randomNonce()
      } else pageReported(entry, data)
    }
    const onLoad = () => {
      trustSrc()
      entry.origin ??= srcOrigin()
      entry.nativeLoaded = true
      loaded(entry)
      probe()
    }

    const target = (): string => {
      if (!entry.origin || entry.origin === 'null')
        throw new Error(`WebView "${entry.options.name}": the framed page's origin is unknown, so nothing was sent`)
      return entry.origin
    }

    return {
      // Validated once: changing the array the app passed changes nothing.
      listedOrigins: () => {
        const next = (entry.options as FrameOptions).allowedOrigins
        if (next !== listedFrom) {
          listed = frameOrigins(next, 'registerFrame')
          listedFrom = next
        }
        return listed
      },
      mounted: () => !!iframe.contentWindow,
      attach: () => {
        trustSrc()
        view.addEventListener('message', onMessage)
        iframe.addEventListener('load', onLoad)
      },
      detach: () => {
        view.removeEventListener('message', onMessage)
        iframe.removeEventListener('load', onLoad)
      },
      call: ({ token, allowed: _, ...request }) =>
        post({ __agentBridge: 1, kind: 'call', t: token, ...request }, target()),
      send: (data) => {
        post(data, target())
        return typeof data === 'string' ? data : safeStringify(data)
      },
      reload: () => {
        // A cross-origin location can't be reloaded from here: the page does it.
        if (entry.handshake)
          post(
            { __agentBridge: 1, kind: 'call', t: entry.token, nonce: randomNonce(), op: 'reload' },
            target(),
          )
        else iframe.setAttribute('src', iframe.getAttribute('src') ?? '')
      },
      receive: async (data) => {
        requireVerified(entry)
        record(entry, 'page→app', 'webview.receive', typeof data === 'string' ? data : safeStringify(data))
        receiving = true
        try {
          view.dispatchEvent(
            new view.MessageEvent('message', { data, origin: entry.origin, source: iframe.contentWindow }),
          )
        } finally {
          receiving = false
        }
        return undefined
      },
      noCheckIn: () =>
        `Call exposeFrame({ allowedOrigins: ['${view.location.origin}'] }) from @avasapp/agent-bridge/dom in the framed page`,
    }
  })

  page.mount()
  probe()
  return page.dispose
}
