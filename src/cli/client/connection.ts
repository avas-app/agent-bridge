import WebSocket from 'ws'

import type { CallMessage, DeviceInfo, ResultMessage } from '../../shared/protocol'

export type TransportName = 'daemon' | 'expo' | 'cdp'

/**
 * What stays the same when an app reloads: its deviceId is new on every
 * bridge start, but the name it gives, its platform and (over CDP) the
 * debugger target don't change.
 */
export type AppPin = {
  name: string
  platform: string
  runtime?: string
  target?: string
  /** Preferred, not required: an app that keeps it only in memory gets a new one on reload. */
  installId?: string
  /** `--open` pages: the run's open id, which outlives the tab's install id. */
  openId?: string
}

export const describePin = (pin: AppPin) =>
  `${pin.name} (${[pin.platform, pin.runtime, pin.target].filter(Boolean).join(', ')})`

export type Connection = {
  transport: TransportName
  device: DeviceInfo
  /** Identifies this app across reloads; pass it back to reconnect to it alone. */
  pin: AppPin
  call: (
    tool: string,
    args: unknown[],
    timeoutMs: number,
    extra?: Pick<CallMessage, 'journalAck' | 'journalKey'>,
  ) => Promise<ResultMessage>
  close: () => void
  /** The app has gone, so no later call can reach it. Daemon transport only. */
  lost?: () => boolean
  /** Events the app sent. Only the daemon transport carries them. */
  onEvent?: (listener: (name: string, data: unknown) => void) => void
}

/** How long a socket may take to open (TCP connect plus the upgrade). */
export const OPEN_SOCKET_MS = 5000

/** An open that ran out of time or was aborted, as opposed to one that failed. */
export class OpenGaveUp extends Error {}

/**
 * Opens a socket and resolves once it is open, or rejects after `timeoutMs` or
 * when `signal` aborts (a server that accepts TCP but never finishes the
 * upgrade would otherwise leave this pending). A persistent error listener
 * keeps later socket errors from surfacing as unhandled; they show up as a
 * close instead.
 */
export function openSocket(
  url: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = OPEN_SOCKET_MS,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined)
    let opened = false
    const giveUp = (why: string) => {
      if (opened) return
      reject(new OpenGaveUp(`Could not open ${url}: ${why}`))
      ws.terminate()
    }
    const timer = setTimeout(
      () => giveUp(`no answer within ${timeoutMs} ms`),
      timeoutMs,
    )
    const onAbort = () => giveUp('aborted')
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    const settled = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    ws.on('error', (event: unknown) => {
      if (opened) return
      settled()
      const message = (event as { message?: string })?.message ?? String(event)
      reject(new Error(`Could not open ${url}: ${message}`))
    })
    ws.once('close', () => {
      settled()
      if (!opened) reject(new Error(`${url} closed before opening`))
    })
    ws.once('open', () => {
      settled()
      opened = true
      resolve(ws)
    })
  })
}

export const newCallId = () =>
  `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** Waits for a reply keyed by call id, with a timeout that names the tool. */
export function createPending() {
  const waiting = new Map<string, (result: ResultMessage) => void>()
  return {
    wait(id: string, tool: string, timeoutMs: number): Promise<ResultMessage> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Error(`No reply to "${tool}" within ${timeoutMs} ms`))
        }, timeoutMs)
        waiting.set(id, (result) => {
          clearTimeout(timer)
          waiting.delete(id)
          resolve(result)
        })
      })
    },
    settle(result: ResultMessage) {
      const done = waiting.get(result.id)
      if (typeof done === 'function') done(result)
    },
    failAll(reason: string) {
      for (const [id, done] of waiting) {
        done({ id, from: '', ok: false, error: reason, ms: 0 })
      }
    },
  }
}
