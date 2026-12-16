/**
 * A field whose value must not leave the page: passwords, one-time codes and PINs.
 * `name` is its accessible name, for a field only a <label> says is a code.
 */
export function isSecretField(el: Element, name = ''): boolean {
  const tag = el.tagName.toUpperCase()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  const attr = (key: string) => (el.getAttribute(key) ?? '').toLowerCase()
  if (attr('type') === 'password') return true
  const tokens = attr('autocomplete').split(/\s+/)
  if (tokens.some((t) => ['one-time-code', 'current-password', 'new-password'].includes(t))) return true
  // Errs towards hiding: "zipcode" matches too.
  return /otp|code|pin|passcode/.test(
    `${attr('name')} ${attr('id')} ${attr('aria-label')} ${attr('placeholder')} ${name.toLowerCase()}`,
  )
}
