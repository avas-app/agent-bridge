// The framed page's side of the iframe channel (adapters/webview/frame-channel.ts).
import { randomNonce } from '../shared/nonce'
import { frameOrigins } from '../shared/origin'
import { RUNTIME_MARKER } from '../shared/protocol'
import { createDom, type DomOp, type DomTarget, runOp } from './engine'
import { watchPage } from './watch'

export type ExposeFrameOptions = {
  /** Origins of the parent pages that may read and drive this one, e.g. `https://preview.example.com`. */
  allowedOrigins: string[]
  /** For tests. */
  window?: Window
}

const QUEUED_ERRORS = 20

/**
 * Lets the page that frames this one read and drive it through `registerFrame`.
 * Does nothing in a page that isn't framed. Returns a function that stops it.
 */
export function exposeFrame({ allowedOrigins, window: given }: ExposeFrameOptions): () => void {
  const origins = frameOrigins(allowedOrigins, 'exposeFrame')
  // A use, so a bundler keeps the marker assert-absent looks for.
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(RUNTIME_MARKER)] = true
  const win = (given ?? globalThis.window) as (Window & typeof globalThis) | undefined
  if (!win || win.parent === win) return () => {}
  const parent = win.parent
  const doc = randomNonce()
  const dom = createDom(win)
  const stringify = win.JSON.stringify.bind(win.JSON)
  let session: { token: string; origin: string } | undefined
  const errors: string[] = []

  const post = (message: Record<string, unknown>, origin: string) =>
    parent.postMessage({ __agentBridge: 1, ...message }, origin)
  const send = (message: Record<string, unknown>) => {
    if (session) post({ t: session.token, ...message }, session.origin)
  }
  const url = () => String(win.location.href)
  // No URL: it is sent only once a parent has answered with init. A target that doesn't match gets nothing.
  const hello = () => {
    for (const origin of origins) post({ kind: 'hello', doc }, origin)
  }

  const onMessage = (event: MessageEvent) => {
    if (event.source !== parent || !origins.includes(event.origin)) return
    const data = event.data as Record<string, unknown> | null
    if (!data || typeof data !== 'object' || data.__agentBridge !== 1) return
    if (data.kind === 'probe') hello()
    else if (data.kind === 'init') {
      if (data.doc !== doc || typeof data.t !== 'string') return
      session = { token: data.t, origin: event.origin }
      send({ kind: 'state', url: url() })
      for (const message of errors.splice(0)) send({ kind: 'log', message })
    } else if (data.kind === 'call') {
      if (!session || data.t !== session.token || event.origin !== session.origin) return
      const { nonce } = data
      if (data.op === 'reload') return win.location.reload()
      runOp(dom, data as { op: DomOp; target?: DomTarget; text?: string; options?: Record<string, unknown> }).then(
        (result) => send({ kind: 'reply', nonce, ok: true, result }),
        (error: unknown) =>
          send({ kind: 'reply', nonce, ok: false, error: error instanceof Error ? error.message : String(error) }),
      )
    }
  }
  const onHide = () => send({ kind: 'bye' })
  // Back from the back/forward cache: the parent forgot this document at pagehide.
  const onShow = (event: PageTransitionEvent) => {
    if (event.persisted) hello()
  }

  const unwatch = watchPage(win, stringify, {
    error: (message) => {
      if (session) send({ kind: 'log', message })
      else if (errors.length < QUEUED_ERRORS) errors.push(message)
    },
    navigated: () => send({ kind: 'state', url: url() }),
  })
  win.addEventListener('message', onMessage)
  win.addEventListener('pagehide', onHide)
  win.addEventListener('pageshow', onShow)
  hello()

  return () => {
    send({ kind: 'bye' })
    session = undefined
    unwatch()
    win.removeEventListener('message', onMessage)
    win.removeEventListener('pagehide', onHide)
    win.removeEventListener('pageshow', onShow)
  }
}
