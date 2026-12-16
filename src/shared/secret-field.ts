/**
 * A field whose value must not leave the page: passwords, one-time codes, PINs, card details and tokens.
 * `name` is its accessible name, for a field only a <label> says is a code.
 */
export function isSecretField(el: Element, name = ''): boolean {
  // On the window, since every injected call is a fresh copy of this code.
  const win = (el.ownerDocument?.defaultView ?? globalThis) as { __agentBridgePasswords?: WeakSet<Element> }
  const passwords = (win.__agentBridgePasswords ??= new WeakSet())
  const tag = el.tagName.toUpperCase()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  const attr = (key: string) => (el.getAttribute(key) ?? '').toLowerCase()
  // "Show password" turns it into a text field: it stays secret.
  if (attr('type') === 'password') passwords.add(el)
  if (passwords.has(el)) return true
  const tokens = attr('autocomplete').split(/\s+/)
  if (tokens.some((t) => /^(one-time-code|current-password|new-password|cc-number|cc-csc|cc-exp(-month|-year)?)$/.test(t)))
    return true
  // Errs towards hiding: "zipcode" matches too.
  return /otp|code|pin|passcode|cvv|cvc|secret|token/.test(
    `${attr('name')} ${attr('id')} ${attr('aria-label')} ${attr('placeholder')} ${name.toLowerCase()}`,
  )
}
