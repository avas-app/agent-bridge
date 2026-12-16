// The code that runs inside the page, bundled with its imports into one injected
// string. Everything arrives as arguments (`win` is the page's window, `post`
// sends a string to the app), which is also how the tests run it against a DOM.
//
// `pageMain` is the one fixed script behind every webview.* call. What the
// agent asked for is data in `argsJson`; none of it is evaluated.

import { createDom, type DomOp, type DomTarget, runOp } from '../../dom/engine'
import { watchPage } from '../../dom/watch'
import { watchSecretFields } from '../../shared/secret-field'

/** Runs before the page's own scripts: page errors and navigation go to the app. */
export function bootMain(
  win: any, // oxlint-disable-line no-explicit-any -- the page's window
  post: (message: string) => void,
  token: string,
): void {
  if (win.__agentBridgeBoot) return
  win.__agentBridgeBoot = true
  try {
    watchSecretFields(win.document)
  } catch {
    // Never break the page.
  }
  // Kept in this closure, and JSON.stringify taken now, before the page can replace it.
  const stringify = win.JSON.stringify.bind(win.JSON)
  const queue: string[] = []
  // The native bridge object can arrive after this script runs (on iOS it
  // isn't there at document start). Messages wait for it, and it is looked for
  // every 25 ms and at DOMContentLoaded, so the check-in doesn't wait for the
  // load event, which waits for every subresource.
  const flush = (): boolean => {
    try {
      if (!win.ReactNativeWebView) return false
      while (queue.length) post(queue.shift() as string)
      return true
    } catch {
      return true // Never break the page.
    }
  }
  const send = (payload: Record<string, unknown>) => {
    queue.push(stringify({ __agentBridge: 1, t: token, ...payload }))
    flush()
  }
  if (!flush()) {
    let tries = 0
    const timer = win.setInterval(() => {
      if (flush() || ++tries > 400) win.clearInterval(timer)
    }, 25)
  }
  win.document.addEventListener('DOMContentLoaded', flush)
  const where = () => ({ url: String(win.location.href), origin: String(win.location.origin) })
  const state = (name: string) => send({ kind: 'state', state: name, ...where() })

  watchPage(win, stringify, {
    error: (message) => send({ kind: 'log', level: 'error', message }),
    navigated: () => state('navigated'),
  })
  state('loading')
  win.addEventListener('load', () => state('loaded'))
}

/** One webview.* call: reads or drives the page, then replies over `post`. */
export function pageMain(
  win: any, // oxlint-disable-line no-explicit-any -- the page's window
  argsJson: string,
  post: (message: string) => void,
): void {
  const args = JSON.parse(argsJson) as {
    nonce: string
    token: string
    op: DomOp
    allowed: string[]
    target?: DomTarget
    text?: string
    options?: Record<string, unknown>
  }
  const origin = String(win.location.origin)
  const reply = (ok: boolean, payload: unknown) => {
    try {
      post(
        JSON.stringify(
          ok
            ? { __agentBridge: 1, t: args.token, kind: 'reply', nonce: args.nonce, origin, ok, result: payload }
            : { __agentBridge: 1, t: args.token, kind: 'reply', nonce: args.nonce, origin, ok, error: payload },
        ),
      )
    } catch {
      // Nothing to tell the app with.
    }
  }
  const fail = (error: unknown) =>
    reply(false, error instanceof Error ? error.message : String(error))

  // Nothing outside the allowed origins is read, not even to say what is there.
  if (!args.allowed.includes(origin)) {
    reply(false, `Origin ${origin} is not allowed (allowed: ${args.allowed.join(', ') || 'none'})`)
    return
  }

  try {
    runOp(createDom(win), args).then((result) => reply(true, result), fail)
  } catch (error) {
    fail(error)
  }
}
