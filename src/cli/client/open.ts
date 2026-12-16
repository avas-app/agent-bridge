import { connectCdp } from './cdp'
import {
  type AppPin,
  type Connection,
  OpenGaveUp,
  type TransportName,
} from './connection'
import { connectDaemon, followDaemonApp, NoDaemon, NoDaemonApp } from './daemon'
import { metroHost } from './discover'
import { connectExpo } from './expo'

export type OpenOptions = {
  metro?: string
  device?: string
  /** Only this app (a previous connection's `pin`), whatever else is connected. */
  pin?: AppPin
  transport?: 'auto' | TransportName
  /**
   * Give up on each transport (the daemon, Expo's socket, then CDP) after this long,
   * whatever step is stuck. Budgeted separately so a slow Expo upgrade
   * doesn't leave CDP no time. Default 15 s.
   */
  timeoutMs?: number
  /** How long Expo's socket waits for hello replies. Default 600 ms. */
  discoveryMs?: number
  /** Abort the attempt, closing any socket it opened. */
  signal?: AbortSignal
  /** `--open`: `device` is the app's id; attach again after reloads until this aborts. */
  follow?: AbortSignal
}

const OPEN_MS = 15_000

/** Rejects when `signal` aborts, whatever `work` is doing. */
export const abortable = <T>(work: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort)
    })
  })

/**
 * One transport's attempt within its own budget. Every step inside is bounded
 * on its own; this covers a step that isn't, and closes a connection that
 * lands after the deadline or abort.
 */
function phase(
  options: OpenOptions,
  run: (signal: AbortSignal) => Promise<Connection>,
): Promise<Connection> {
  const ms = options.timeoutMs ?? OPEN_MS
  const timeout = AbortSignal.timeout(ms)
  const signal = options.signal
    ? AbortSignal.any([timeout, options.signal])
    : timeout
  const attempt = run(signal)
  attempt.then(
    (late) => {
      if (signal.aborted) late.close()
    },
    () => {},
  )
  return abortable(attempt, signal).catch((error) => {
    if (!signal.aborted) throw error
    throw new OpenGaveUp(
      timeout.aborted
        ? `Timed out after ${ms} ms opening a connection`
        : 'Connecting was aborted',
    )
  })
}

/** Native runtimes have no Metro; only the daemon can reach them. */
const daemonOnly = (pin?: AppPin) =>
  pin?.runtime === 'nitroui' || pin?.runtime === 'ios' || pin?.runtime === 'android'

/** A raw connection to one app: the daemon first, then Expo's socket, then CDP, unless forced. */
export async function openConnection(
  options: OpenOptions = {},
): Promise<Connection> {
  if (options.follow && options.device) return followDaemonApp(options.device, options.follow)
  const asked = options.transport ?? 'auto'
  const want = asked === 'auto' && daemonOnly(options.pin) ? 'daemon' : asked
  let daemonNote: string | undefined
  if (want === 'auto' || want === 'daemon') {
    try {
      return await phase(options, (signal) =>
        connectDaemon(options.device, signal, options.pin),
      )
    } catch (error) {
      if (want === 'daemon' || options.signal?.aborted) throw error
      if (error instanceof NoDaemonApp) daemonNote = error.message
      else if (!(error instanceof NoDaemon) && !(error instanceof OpenGaveUp)) throw error
    }
  }
  try {
    return await openThroughMetro(options, want)
  } catch (error) {
    if (daemonNote) Object.assign(error as Error, { daemonNote })
    throw error
  }
}

async function openThroughMetro(
  options: OpenOptions,
  want: 'auto' | TransportName,
): Promise<Connection> {
  const metro = metroHost(options.metro)
  let expoError: unknown
  if (want !== 'cdp') {
    try {
      return await phase(options, (signal) =>
        connectExpo(metro, options.device, options.discoveryMs, signal, options.pin),
      )
    } catch (error) {
      if (want === 'expo' || options.signal?.aborted) throw error
      expoError = error
    }
  }
  try {
    return await phase(options, (signal) =>
      connectCdp(metro, options.device, signal, options.pin),
    )
  } catch (error) {
    const expoNote = expoError ? ` (Expo socket: ${String(expoError)})` : ''
    const text = `${error instanceof Error ? error.message : String(error)}${expoNote}`
    throw error instanceof OpenGaveUp ? new OpenGaveUp(text) : new Error(text)
  }
}
