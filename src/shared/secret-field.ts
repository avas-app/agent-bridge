// On the window, since every injected call is a fresh copy of this code.
type Page = { __agentBridgePasswords?: WeakSet<Element>; __agentBridgeWatched?: WeakSet<Node> }
const pageOf = (node: Node): Page => ((node.ownerDocument ?? (node as Document)).defaultView ?? globalThis) as Page
const passwordsOf = (el: Element) => (pageOf(el).__agentBridgePasswords ??= new WeakSet())

const isPassword = (type: string | null) => type?.toLowerCase() === 'password'

/**
 * Remembers every password field from now on, so one switched to text before
 * anything read the page stays secret. Covers open shadow roots and same-origin frames.
 */
export function watchSecretFields(root: Document | ShadowRoot): void {
  const watched = (pageOf(root).__agentBridgeWatched ??= new WeakSet())
  if (watched.has(root)) return
  watched.add(root)
  const enter = (node: Element) => {
    if (node.tagName === 'INPUT' && isPassword(node.getAttribute('type'))) passwordsOf(node).add(node)
    if (node.shadowRoot) watchSecretFields(node.shadowRoot)
    if (node.tagName === 'IFRAME') frame(node as HTMLIFrameElement)
  }
  const scan = (node: Document | ShadowRoot | Element) => {
    if ('tagName' in node) enter(node)
    node.querySelectorAll('*').forEach(enter)
  }
  const frame = (el: HTMLIFrameElement) => {
    try {
      if (el.contentDocument) watchSecretFields(el.contentDocument)
    } catch {
      // Cross-origin: it can't be read either.
    }
  }
  const view = (root.ownerDocument ?? (root as Document)).defaultView
  if (view?.MutationObserver) {
    new view.MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'childList') {
          record.addedNodes.forEach((n) => n.nodeType === 1 && scan(n as Element))
          continue
        }
        const el = record.target as Element
        // The old value too: it may have been a password only between two callbacks.
        if (el.tagName === 'INPUT' && (isPassword(record.oldValue) || isPassword(el.getAttribute('type'))))
          passwordsOf(el).add(el)
      }
    }).observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['type'],
      attributeOldValue: true,
    })
  }
  // A frame's document is replaced when it loads; load doesn't bubble, so it is captured.
  root.addEventListener(
    'load',
    (event) => {
      const el = event.target as Element | null
      if (el?.tagName === 'IFRAME') frame(el as HTMLIFrameElement)
    },
    true,
  )
  scan(root)
}

/**
 * A field whose value must not leave the page: passwords, one-time codes, PINs, card details and tokens.
 * `name` is its accessible name, for a field only a <label> says is a code.
 */
export function isSecretField(el: Element, name = ''): boolean {
  const tag = el.tagName.toUpperCase()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  const attr = (key: string) => (el.getAttribute(key) ?? '').toLowerCase()
  const passwords = passwordsOf(el)
  // "Show password" turns it into a text field: it stays secret.
  if (attr('type') === 'password') passwords.add(el)
  if (passwords.has(el)) return true
  const tokens = attr('autocomplete').split(/\s+/)
  if (tokens.some((t) => /^(one-time-code|current-password|new-password|cc-number|cc-csc|cc-exp(-month|-year)?)$/.test(t)))
    return true
  // Errs towards hiding: "zipcode" matches too.
  return /otp|code|pin|passcode|pass(word|wd)?|pwd|cvv|cvc|secret|token/.test(
    `${attr('name')} ${attr('id')} ${attr('aria-label')} ${attr('placeholder')} ${name.toLowerCase()}`,
  )
}
