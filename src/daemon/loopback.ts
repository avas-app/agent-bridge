/** Also takes socket addresses, which Node may give as IPv4-mapped IPv6 (`::ffff:127.0.0.1`). */
export const isLoopback = (host: string) => {
  const h = host.startsWith('::ffff:') ? host.slice(7) : host
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h)
}
