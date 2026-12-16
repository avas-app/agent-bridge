const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' }

/**
 * The origin of a URL as browsers write it: scheme, host and non-default port,
 * lower case, without credentials. Anything that isn't http(s)/ws(s) (about:,
 * data:, file:, an html string) is the opaque origin `null`.
 */
export function originOf(value: string): string {
  const found = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)/i.exec(value.trim())
  if (!found) return 'null'
  const scheme = (found[1] as string).toLowerCase()
  if (!(scheme in DEFAULT_PORTS)) return 'null'
  // Anything before the last "@" is credentials, not the host.
  const authority = (found[2] as string).slice((found[2] as string).lastIndexOf('@') + 1).toLowerCase()
  const port = /:(\d*)$/.exec(authority)
  const host = port ? authority.slice(0, -port[0].length) : authority
  if (!host) return 'null'
  const keep = port?.[1] && port[1] !== DEFAULT_PORTS[scheme] ? `:${port[1]}` : ''
  return `${scheme}//${host}${keep}`
}
