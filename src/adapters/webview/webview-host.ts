// The react-native-webview channel: the injected script, the native load events
// that say where the page is, and onMessage. The hook and the tools
// (react-native-webview.ts) are thin over this.
import { webViewMark } from '../../core/screen/webview-mark'
import {
  allowedOrigins,
  type CallRequest,
  checkedIn,
  type Entry,
  loaded,
  navigated,
  originOf,
  type PageOptions,
  pageReported,
  randomNonce,
  record,
  registerPage,
  requireVerified,
  safeStringify,
} from './host-core'
import { PAGE_BUNDLE } from './webview-page.generated'

export * from './host-core'

/** What the adapter needs from a react-native-webview instance. */
export type WebViewLike = {
  injectJavaScript: (script: string) => void
  postMessage: (data: string) => void
  reload: () => void
}

export type WebViewOptions = PageOptions & {
  /** Your own `injectedJavaScriptBeforeContentLoaded`; it runs after the adapter's. */
  injectedJavaScriptBeforeContentLoaded?: string
  /** The adapter listens to these; pass yours here so spreading `props` doesn't replace them. */
  onLoadStart?: (event: NativeEvent) => void
  onLoadEnd?: (event: NativeEvent) => void
  onNavigationStateChange?: (event: NativeNavState) => void
}

/** What react-native-webview tells the app, from native code, not from the page. */
export type NativeEvent = { nativeEvent?: { url?: string; isTopFrame?: boolean } }
export type NativeNavState = { url?: string; loading?: boolean }

type Ref = { current: WebViewLike | null }

/** What only this channel keeps about a page. */
type Native = {
  ref: Ref
  options: WebViewOptions
  /** A check-in for this url arrived before native said the load started (the two race). */
  orphanLoading: string | undefined
  /** Native reported a load start whose check-in hasn't come yet. */
  startPending: boolean
  handler: ((event: unknown) => unknown) | undefined
  /** The instance whose methods are patched, and how to put them back. */
  patched: { instance: WebViewLike; undo: () => void } | null
}

/** JSON as a JS string literal, safe in any engine (U+2028/2029 escaped). */
const literal = (value: string): string =>
  JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

// The page-side code is built into a string at build time
// (scripts/generate-webview-page.mjs): Hermes can't give a function's source.
// The token is a literal inside the boot script and never reaches `window`. The
// native postMessage is captured now, before the page's own scripts run.
const bootScript = (token: string) =>
  `(function(){var rn=window.ReactNativeWebView,p=rn&&rn.postMessage&&rn.postMessage.bind(rn);${PAGE_BUNDLE}.bootMain(window,function(s){(p||window.ReactNativeWebView.postMessage.bind(window.ReactNativeWebView))(s)},${literal(token)})})();true;`

/** The script for one call: fixed source, arguments as a JSON string. */
export const callScript = (argsJson: string): string =>
  `${PAGE_BUNDLE}.pageMain(window,${literal(argsJson)},function(s){window.ReactNativeWebView.postMessage(s)});true;`


const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== 'string' || !value.startsWith('{') || !value.includes('__agentBridge')) return null
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    return parsed && parsed.__agentBridge === 1 ? parsed : null
  } catch {
    return null
  }
}

// Puts the adapter's hooks on the WebView instance so the app's own
// postMessage and injectJavaScript calls land in the log. Ours go around them.
// They stay on until the WebView unmounts (webview.restore leaves them).
function attach(entry: Entry, native: Native): void {
  const instance = native.ref.current
  if (native.patched && native.patched.instance === instance) return
  native.patched?.undo()
  native.patched = null
  if (!instance) return
  const { postMessage, injectJavaScript } = instance
  const inject = injectJavaScript.bind(instance)
  const post = postMessage.bind(instance)
  instance.postMessage = (data: string) => {
    record(entry, 'app→page', 'postMessage', data)
    return post(data)
  }
  instance.injectJavaScript = (script: string) => {
    record(entry, 'app→page', 'injectJavaScript', script)
    return inject(script)
  }
  native.patched = {
    instance,
    undo: () => {
      instance.postMessage = postMessage
      instance.injectJavaScript = injectJavaScript
    },
  }
  originals.set(native, { inject, post })
}

// The unpatched methods, bound: what the adapter itself calls.
const originals = new WeakMap<Native, { inject: (s: string) => void; post: (d: string) => void }>()

function rotateToken(entry: Entry): void {
  entry.token = randomNonce()
  entry.onRotate?.()
}

/** What native code says about the top-level page. */
function seeNative(
  entry: Entry,
  native: Native,
  event: { nativeEvent?: { url?: string; isTopFrame?: boolean } } | undefined,
  kind: 'start' | 'end' | 'nav' | 'message',
): boolean {
  const info = event?.nativeEvent
  if (info?.isTopFrame === false || typeof info?.url !== 'string') return false
  const origin = originOf(info.url)
  entry.initialOrigin ??= origin
  const orphan = kind === 'start' && native.orphanLoading === info.url
  if (kind === 'start') native.orphanLoading = undefined
  if (orphan) {
    // The page's check-in came first: it belongs to this load.
    entry.url = info.url
    entry.origin = origin
  } else if (kind === 'start' || origin !== entry.origin) {
    navigated(entry, info.url)
    if (kind === 'start') native.startPending = true
  }
  // A page that isn't allowed ran the script that carries the token, so it
  // may have seen it: the next pages get a new one.
  if (!allowedOrigins(entry).includes(origin) && kind !== 'message') rotateToken(entry)
  else entry.url = info.url
  if (kind === 'end') {
    entry.nativeLoaded = true
    loaded(entry)
  }
  return true
}

function onOwnMessage(
  entry: Entry,
  native: Native,
  message: Record<string, unknown>,
  event: { nativeEvent?: { url?: string; isTopFrame?: boolean } },
): void {
  // Only what native code says counts: the page's own claims about where it is
  // are ignored. From anywhere but an allowed top-level page, nothing is used.
  // Forged by a frame that never saw the token, or left over from before a rotation.
  if (message.t !== entry.token) return
  if (!seeNative(entry, native, event, 'message')) return
  if (entry.origin === undefined || !allowedOrigins(entry).includes(entry.origin)) return
  const url = event.nativeEvent?.url as string
  if (message.kind === 'state') {
    if (message.state === 'loading') {
      // With native's start already seen this is that load's check-in; without
      // it, the start may still come (they race).
      const started = native.startPending
      native.startPending = false
      navigated(entry, url)
      native.orphanLoading = started ? undefined : url
    }
    if (message.state === 'loaded') loaded(entry)
    checkedIn(entry)
  } else pageReported(entry, message)
}

/** A WebView the app has set up: what useWebViewTools does, without React. */
export function register(ref: Ref, options: WebViewOptions) {
  const native: Native = {
    ref,
    options,
    orphanLoading: undefined,
    startPending: false,
    handler: undefined,
    patched: null,
  }
  const webview = () => {
    const instance = ref.current
    if (!instance) throw new Error(`WebView "${native.options.name}" is not mounted`)
    return instance
  }
  const page = registerPage(options, (entry) => ({
    mounted: () => !!ref.current,
    attach: () => attach(entry, native),
    detach: () => {
      native.patched?.undo()
      native.patched = null
    },
    call: (request: CallRequest) => {
      const instance = webview()
      const script = callScript(JSON.stringify(request))
      ;(originals.get(native)?.inject ?? instance.injectJavaScript.bind(instance))(script)
    },
    send: (data) => {
      const instance = webview()
      const body = typeof data === 'string' ? data : JSON.stringify(data)
      ;(originals.get(native)?.post ?? instance.postMessage.bind(instance))(body)
      return body
    },
    reload: () => webview().reload(),
    receive: async (data) => {
      if (!native.handler)
        throw new Error(
          `WebView "${entry.options.name}" has no onMessage handler: pass wrap(onMessage) to the WebView`,
        )
      requireVerified(entry)
      const body = typeof data === 'string' ? data : JSON.stringify(data)
      record(entry, 'page→app', 'webview.receive', body)
      return native.handler({
        nativeEvent: {
          data: body,
          url: entry.url ?? '',
          title: '',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          lockIdentifier: 0,
          target: 0,
        },
      })
    },
    noCheckIn: () =>
      "Spread useWebViewTools' props and pass wrap(onMessage) as onMessage; if you set your own injectedJavaScriptBeforeContentLoaded, pass it through useWebViewTools options instead",
  }))
  const { entry } = page

  const wrap = (onMessage?: (event: never) => unknown) => {
    native.handler = onMessage as ((event: unknown) => unknown) | undefined
    return (event: { nativeEvent?: { data?: unknown; url?: string; isTopFrame?: boolean } }) => {
      const data = event?.nativeEvent?.data
      // Our own traffic never reaches the app's handler.
      const own = asRecord(data)
      if (own) return onOwnMessage(entry, native, own, event)
      record(entry, 'page→app', 'onMessage', typeof data === 'string' ? data : safeStringify(data))
      return native.handler?.(event)
    }
  }

  // The props to spread: the boot script, and the load events that tell the
  // adapter, from native code, which page it is talking to.
  const props = () => ({
    injectedJavaScriptBeforeContentLoaded: `${webViewMark(native.options.name)}${bootScript(entry.token)}${native.options.injectedJavaScriptBeforeContentLoaded ?? ''}`,
    // Forced: in a sub-frame the script's token would be in reach of a page that isn't the app's.
    injectedJavaScriptBeforeContentLoadedForMainFrameOnly: true as const,
    onLoadStart: (event: NativeEvent) => {
      seeNative(entry, native, event, 'start')
      native.options.onLoadStart?.(event)
    },
    onLoadEnd: (event: NativeEvent) => {
      seeNative(entry, native, event, 'end')
      native.options.onLoadEnd?.(event)
    },
    onNavigationStateChange: (state: NativeNavState) => {
      seeNative(entry, native, { nativeEvent: state }, 'nav')
      native.options.onNavigationStateChange?.(state)
    },
  })

  return {
    ...page,
    wrap,
    props,
    /** The latest render's options, and how to render again when the token changes. */
    update: (next: WebViewOptions, onRotate: () => void) => {
      native.options = next
      entry.options = next
      entry.onRotate = onRotate
    },
  }
}
