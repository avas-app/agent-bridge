const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' }

/**
 * The iframe channel's `allowedOrigins`, as browsers write them. An opaque origin
 * is every sandboxed page at once and can only be posted to with `*`, so it is refused.
 */
export function frameOrigins(list: unknown, who: string): string[] {
  if (!Array.isArray(list) || !list.length)
    throw new Error(`${who} needs allowedOrigins, e.g. ['https://preview.example.com']`)
  return list.map((entry) => {
    const origin = typeof entry === 'string' && !entry.includes('*') ? originOf(entry) : 'null'
    if (origin === 'null')
      throw new Error(`${who}: allowedOrigins entry ${JSON.stringify(entry)} is not an http(s) origin`)
    return origin
  })
}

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
