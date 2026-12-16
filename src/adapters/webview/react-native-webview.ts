import { useEffect, useMemo, useState } from 'react'

import { register, type WebViewLike, type WebViewOptions, type WebViewRedact } from './webview-host'

export { webviewTools } from './tools'
export type { WebViewLike, WebViewOptions, WebViewRedact }

/**
 * Registers a react-native-webview so agents can read and drive it. Spread
 * `props` on the WebView and give it `wrap(onMessage)` as its `onMessage`:
 *
 * ```tsx
 * const ref = useRef<WebView>(null)
 * const webview = useWebViewTools(ref, { name: 'checkout' })
 * <WebView ref={ref} {...webview.props} onMessage={webview.wrap(onMessage)} />
 * ```
 *
 * The bridge's own replies never reach `onMessage`. Add `webviewTools()` to the
 * bridge's tools.
 */
export function useWebViewTools(
  ref: { current: WebViewLike | null },
  options: WebViewOptions,
) {
  const host = useMemo(() => register(ref, options), [ref, options.name])
  // The token changes after a page that isn't allowed: render the new props.
  const [version, setVersion] = useState(0)
  host.update(options, () => setVersion((v) => v + 1))
  useEffect(() => {
    host.mount()
    return host.dispose
  }, [host])
  // Runs after every render: the ref may hold a new instance by now.
  useEffect(() => host.mount())
  const props = useMemo(
    () => host.props(),
    [host, version, options.injectedJavaScriptBeforeContentLoaded],
  )
  return { props, wrap: host.wrap }
}
