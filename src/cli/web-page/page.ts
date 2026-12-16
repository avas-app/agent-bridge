import { randomBytes } from 'node:crypto'

import type { DeviceInfo } from '../../shared/protocol'
import { daemonStatus } from '../client/daemon'
import { type Browser, type LaunchBrowser, launchBrowser } from './browser'

export type OpenPageOptions = {
  headed?: boolean
  /** How long the page has to check in. Default 30 s. */
  timeoutMs?: number
  pollMs?: number
  /** How long a lone match without an open id must stand before it is taken. Default 1 s. */
  settleMs?: number
  /** Stops the wait and closes the browser. */
  signal?: AbortSignal
  launch?: LaunchBrowser
  /** The daemon's apps, or null when no daemon runs. */
  apps?: () => Promise<DeviceInfo[] | null>
}

export type OpenPage = {
  app: DeviceInfo
  close: () => Promise<void>
  /** Resolves with why, if the browser goes away on its own. */
  exited?: Promise<string>
}

const daemonApps = async () => (await daemonStatus())?.apps ?? null

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const SIGNO = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }

export function pageOrigin(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`--open takes a full URL such as http://localhost:3000, not ${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error(`--open takes an http or https URL, not ${url}`)
  return parsed.origin
}

/** Opens `url` in a browser and resolves once that page's bridge has checked in with the daemon. */
export async function openPage(url: string, options: OpenPageOptions = {}): Promise<OpenPage> {
  const origin = pageOrigin(url)
  const apps = options.apps ?? daemonApps
  const timeoutMs = options.timeoutMs ?? 30_000
  const before = await apps()
  if (!before)
    throw new Error('--open needs the daemon the page dials: run `agent-bridge daemon` first')
  const openId = randomBytes(8).toString('hex')
  const target = new URL(url)
  // In the query, not the hash, which hash routers own; appended so the rest stays as typed.
  const param = `agentBridgeOpen=${openId}`
  target.search = target.search ? `${target.search}&${param}` : param
  // Apps already there are never this page, even on the same URL (a tab you have open).
  const known = new Set(before.flatMap((d) => [d.deviceId, d.installId]))
  // A page bundled before the bridge reported the open id: the origin is all there is.
  const older = (d: DeviceInfo) =>
    d.openId === undefined &&
    !known.has(d.deviceId) &&
    !(d.installId && known.has(d.installId)) &&
    (d.origin === undefined || d.origin === origin)

  const browser: Browser = await (options.launch ?? launchBrowser)(target.href, {
    headed: options.headed,
    signal: options.signal,
  })
  const found = (app: DeviceInfo): OpenPage => ({ app, close: browser.close, exited: browser.exited })
  try {
    let gone: string | undefined
    void browser.exited?.then((why) => (gone = why))
    const deadline = Date.now() + timeoutMs
    let alone: { id: string; since: number } | undefined
    for (;;) {
      if (options.signal?.aborted) throw new Error('Stopped while waiting for the page')
      const now = ((await apps()) ?? []).filter((d) => d.runtime === 'web')
      const exact = now.filter((d) => d.openId === openId)
      if (exact.length > 1)
        throw new Error(
          `Two pages say they are the one --open opened; close one: ${exact.map((d) => `${d.origin ?? 'no origin'} ${d.deviceId}`).join(', ')}`,
        )
      if (exact[0]) return found(exact[0])
      const matches = now.filter(older)
      if (matches.length > 1)
        throw new Error(
          `${matches.length} web pages from ${origin} checked in and none says it is the one --open opened; update @avasapp/agent-bridge in the page, or close the others: ${matches.map((d) => `${d.origin ?? 'no origin'} ${d.deviceId}`).join(', ')}`,
        )
      const [only] = matches
      if (only) {
        if (alone?.id !== only.deviceId) alone = { id: only.deviceId, since: Date.now() }
        // The opened page may still be on its way in.
        if (Date.now() - alone.since >= (options.settleMs ?? 1000)) return found(only)
      }
      if (gone) throw new Error(`The browser closed before ${url} checked in: ${gone}`)
      if (Date.now() >= deadline) {
        const others = now.filter((d) => d.origin && d.origin !== origin)
        throw new Error(
          `No bridge checked in from ${url} within ${timeoutMs / 1000} s. Check that the page loads, calls startAgentBridge or useAgentBridge, and can reach the daemon.${others.length ? ` Web pages that did: ${others.map((d) => d.origin).join(', ')}.` : ''}`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 100))
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}

/**
 * Runs `fn` with `url` open and closes the browser however it ends. Ctrl-C, or
 * the browser going away, closes it and aborts `stop`; `fn` then finishes on
 * its own. A second Ctrl-C exits.
 */
export async function withPage<T>(
  url: string,
  options: OpenPageOptions & { onStop?: (exitCode: number) => void },
  fn: (app: DeviceInfo, stop: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController()
  let opening: Promise<OpenPage> | undefined
  let closing: Promise<void> | undefined
  // A launch still in flight closes its own browser once it sees the abort.
  const close = () => (closing ??= opening?.then((page) => page.close()).catch(() => {}))
  let exitCode: number | undefined
  let closed = false
  let done = false
  const onSignal = (signal: (typeof SIGNALS)[number]) => {
    if (exitCode !== undefined) {
      // Never before the browser is gone.
      if (closed) process.exit(exitCode)
      return
    }
    exitCode = 128 + SIGNO[signal]
    options.onStop?.(exitCode)
    stop.abort(new Error(`Stopped by ${signal}`))
    void close()?.then(() => (closed = true))
  }
  for (const signal of SIGNALS) process.on(signal, onSignal)
  try {
    opening = openPage(url, { ...options, signal: stop.signal })
    const page = await opening
    void page.exited?.then((why) => {
      if (!done) stop.abort(new Error(`The browser closed: ${why}`))
    })
    return await fn(page.app, stop.signal)
  } finally {
    done = true
    await close()
    // Left on after a signal, so a second Ctrl-C can still end a run that hangs.
    if (exitCode === undefined) for (const signal of SIGNALS) process.off(signal, onSignal)
  }
}
