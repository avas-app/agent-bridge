// The webview.* tools, over whatever is registered: react-native-webviews or iframes.
import { settle } from '../../core/screen/settle'
import type { Tools } from '../../core/types'
import {
  allowedOrigins,
  BODY_CHARS,
  callPage,
  type Entry,
  entries,
  entryNamed,
  isCurrentAllowed,
  messageById,
  restoreAll,
  sendToPage,
  shown,
} from './host-core'

type Options = { webview?: string; index?: number }
type SnapshotOptions = { max?: number; viewport?: boolean }
type ScrollOptions = Options & { dx?: number; dy?: number }

// `[name] <data>`: with one argument it is the data.
function nameAndData(args: unknown[], tool: string): [Entry, unknown] {
  if (args.length === 0 || args.length > 2)
    throw new Error(`${tool} takes [name] <json>`)
  return args.length === 2 ? [entryNamed(String(args[0])), args[1]] : [entryNamed(), args[0]]
}

const TARGET_HELP =
  'target is a ref from webview.snapshot (e12), a string (testID, label, placeholder, text, then role) or an object that must match every key it sets: {testID, label, placeholder, text, role, ref, selector, index}. selector is a CSS selector. testID is data-testid, data-test-id or data-cy. Several matches: add an index, in the target or as {index:n}.'

const WHICH =
  'Give {webview: name} as the last argument when more than one WebView is registered.'

/** Read and drive the WebViews registered with `useWebViewTools`. */
export function webviewTools(): Tools {
  return {
    'webview.list': {
      maxArgs: 0,
      description:
        'The registered WebViews: name, current url, whether the page has loaded, whether its origin is allowed (a page outside the allowed origins is never read or driven), and the allowed origins.',
      run: () =>
        entries().map((entry) => ({
          name: entry.options.name,
          mounted: entry.channel.mounted(),
          url: entry.url ?? null,
          loaded: entry.loaded,
          ready: entry.handshake,
          allowed: isCurrentAllowed(entry) ?? null,
          origins: allowedOrigins(entry),
        })),
    },
    'webview.snapshot': {
      maxArgs: 2,
      description:
        'Buttons, links, inputs, text and testID/aria-label elements in a WebView page, in the same shape as screen.snapshot (kind, text, testID, label, placeholder, value, role, checked, disabled, rect). Pierces open shadow roots and same-origin iframes; a cross-origin iframe shows as "iframe (cross-origin, not reachable)". Headings and images are listed too. Arguments: [name], {max, viewport}: max caps the list (truncated:true), viewport:true lists only what is on screen.',
      run: (first?: string | SnapshotOptions, second?: SnapshotOptions) => {
        const name = typeof first === 'string' ? first : undefined
        const { max, viewport } = (typeof first === 'string' ? second : (first ?? second)) ?? {}
        return callPage(entryNamed(name), 'snapshot', { options: { max, viewport } })
      },
    },
    'webview.press': {
      maxArgs: 2,
      description: `Click a button, link or control in a WebView page, then wait for the page to settle (next frame, then 100 ms without DOM changes, at most 2 s). Not undone by webview.restore. ${TARGET_HELP} Disabled elements are refused; {force:true} presses anyway. ${WHICH}`,
      run: (target: unknown, options: Options & { force?: boolean } = {}) =>
        callPage(entryNamed(options.webview), 'press', {
          target,
          options: { force: options.force, index: options.index },
        }),
    },
    'webview.fill': {
      maxArgs: 3,
      description: `Set an input's value in a WebView page through the native value setter and dispatch input and change events, so React and Vue inputs pick it up, then wait for the page to settle. Not undone by webview.restore. ${TARGET_HELP} {submit:true} also presses Enter. Hidden or inert elements are refused; {force:true} fills anyway. ${WHICH}`,
      run: (
        target: unknown,
        text: string,
        options: Options & { submit?: boolean; force?: boolean } = {},
      ) =>
        callPage(entryNamed(options.webview), 'fill', {
          target,
          text,
          options: { submit: options.submit, force: options.force, index: options.index },
        }),
    },
    'webview.scroll': {
      maxArgs: 2,
      description: `Scroll a WebView page, or the element a target names, by {dy, dx} pixels (positive is down and right): [target] {dy:600}. ${TARGET_HELP} ${WHICH}`,
      run: (first: unknown, second?: ScrollOptions) => {
        // With one argument, {dy} or {dx} means the page itself.
        const alone =
          second === undefined && typeof first === 'object' && first !== null && ('dy' in first || 'dx' in first)
        const options = ((alone ? first : second) ?? {}) as ScrollOptions
        return callPage(entryNamed(options.webview), 'scroll', {
          target: alone ? null : first,
          options: { dx: options.dx, dy: options.dy, index: options.index },
        })
      },
    },
    'webview.waitFor': {
      maxArgs: 2,
      description: `Wait until a target is on the WebView page, or gone with {gone:true}, then wait for the page to settle. Default timeout 5000 ms; a timeout lists what is on the page. ${TARGET_HELP} ${WHICH}`,
      run: (
        target: unknown,
        options: Options & { gone?: boolean; timeoutMs?: number } = {},
      ) =>
        callPage(
          entryNamed(options.webview),
          'waitFor',
          { target, options: { gone: options.gone, timeoutMs: options.timeoutMs } },
          (options.timeoutMs ?? 5000) + 5000,
        ),
    },
    'webview.url': {
      maxArgs: 1,
      description: 'The URL a WebView is on, as it last reported it. Arguments: [name].',
      run: (name?: string) => {
        const entry = entryNamed(name)
        return { url: entry.url ?? null, allowed: isCurrentAllowed(entry) ?? null }
      },
    },
    'webview.reload': {
      maxArgs: 1,
      description:
        'Reload the page, and wait up to 10 s for it to load again. Arguments: [name].',
      run: async (name?: string) => {
        const entry = entryNamed(name)
        if (!entry.channel.mounted()) throw new Error(`WebView "${entry.options.name}" is not mounted`)
        const loaded = new Promise<boolean>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            entry.onLoaded.delete(done)
            resolve(true)
          }
          const timer = setTimeout(() => {
            entry.onLoaded.delete(done)
            resolve(false)
          }, 10_000)
          entry.onLoaded.add(done)
        })
        entry.loaded = false
        entry.channel.reload()
        return { reloaded: true, loaded: await loaded, url: entry.url ?? null }
      },
    },
    'webview.messages': {
      maxArgs: 2,
      description: `The last 100 messages in both directions, oldest first, with timestamps: page → app (onMessage) and app → page (postMessage, injectJavaScript, and what webview.send delivered). Bodies are cut at ${BODY_CHARS / 1024} KB (truncated:true, size); webview.message <id> returns one in full. Bodies are redacted by the WebView's redact option. Arguments: [name], {limit}. Without a name, every WebView's, merged by time.`,
      run: (first?: string | { limit?: number }, second?: { limit?: number }) => {
        const name = typeof first === 'string' ? first : undefined
        const options = (typeof first === 'string' ? second : first) ?? {}
        const all = (name === undefined ? entries() : [entryNamed(name)])
          .flatMap((entry) => entry.log)
          .sort((a, b) => a.id - b.id)
        return (options.limit !== undefined ? all.slice(-options.limit) : all).map(shown)
      },
    },
    'webview.message': {
      maxArgs: 1,
      description:
        'One logged message in full, by the id webview.messages shows (redacted like the log).',
      run: (id: number) => messageById(Number(id)),
    },
    'webview.send': {
      maxArgs: 2,
      description:
        'Deliver a message to the page as if the app had sent it (WebView postMessage): a string as is, anything else as JSON. Arguments: [name] <json>. Refused when the page is outside the allowed origins. It is logged, and not undone.',
      run: async (...args: unknown[]) => {
        const [entry, data] = nameAndData(args, 'webview.send')
        sendToPage(entry, data)
        return { sent: true }
      },
    },
    'webview.receive': {
      maxArgs: 2,
      description:
        "Run the app's onMessage handler with a fake page message, without the page sending it: a string as is, anything else as JSON. Arguments: [name] <json>. Then waits for the render. Errors from the handler come back as errors. Not undone: mock what the handler does with onRestore.",
      run: async (...args: unknown[]) => {
        const [entry, data] = nameAndData(args, 'webview.receive')
        const result = await entry.channel.receive(data)
        await settle()
        return { delivered: true, ...(result === undefined ? {} : { result }) }
      },
    },
    'webview.restore': {
      maxArgs: 0,
      description:
        'Clear the message logs and drop any call still waiting for a reply. webview.press, fill and send change the page and the app and are not undone: reload the page, or mock host handlers with onRestore.',
      run: () => restoreAll(),
    },
  }
}
