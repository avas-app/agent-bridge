import type { DeviceInfo } from '../../shared/protocol'
import { daemonStatus } from '../client/daemon'
import { type Browser, type LaunchBrowser, launchBrowser } from './browser'

export type OpenPageOptions = {
  headed?: boolean
  /** How long the page has to check in. Default 30 s. */
  timeoutMs?: number
  pollMs?: number
  /** Stops the wait and closes the browser. */
  signal?: AbortSignal
  launch?: LaunchBrowser
  /** The daemon's apps, or null when no daemon runs. */
  apps?: () => Promise<DeviceInfo[] | null>
}

export type OpenPage = { app: DeviceInfo; close: () => Promise<void> }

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
  // Apps already there are never this page, even on the same URL (a tab you have open).
  const known = new Set(before.flatMap((d) => [d.deviceId, d.installId]))
  const fits = (d: DeviceInfo) =>
    d.runtime === 'web' &&
    !known.has(d.deviceId) &&
    !(d.installId && known.has(d.installId)) &&
    // A page bundled before the bridge sent its origin has none.
    (d.origin === undefined || d.origin === origin)

  const browser: Browser = await (options.launch ?? launchBrowser)(url, {
    headed: options.headed,
  })
  try {
    let gone: string | undefined
    void browser.exited?.then((why) => (gone = why))
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (options.signal?.aborted) throw new Error('Stopped while waiting for the page')
      const now = (await apps()) ?? []
      const app = now.find(fits)
      if (app) return { app, close: browser.close }
      if (gone) throw new Error(`The browser closed before ${url} checked in: ${gone}`)
      if (Date.now() >= deadline) {
        const others = now.filter((d) => d.runtime === 'web' && d.origin && d.origin !== origin)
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

/** Runs `fn` with `url` open, and closes the browser however it ends, Ctrl-C included. */
export async function withPage<T>(
  url: string,
  options: OpenPageOptions,
  fn: (app: DeviceInfo) => Promise<T>,
): Promise<T> {
  const aborted = new AbortController()
  let opening: Promise<OpenPage> | undefined
  const onSignal = (signal: (typeof SIGNALS)[number]) => {
    aborted.abort()
    void (async () => {
      // A launch still in flight closes its own browser once it sees the abort.
      const page = await opening?.catch(() => undefined)
      await page?.close()
      process.exit(128 + SIGNO[signal])
    })()
  }
  for (const signal of SIGNALS) process.on(signal, onSignal)
  try {
    opening = openPage(url, { ...options, signal: aborted.signal })
    const page = await opening
    try {
      return await fn(page.app)
    } finally {
      await page.close()
    }
  } finally {
    // Left on after an abort, so a second Ctrl-C can't cut the close short.
    if (!aborted.signal.aborted) for (const signal of SIGNALS) process.off(signal, onSignal)
  }
}
