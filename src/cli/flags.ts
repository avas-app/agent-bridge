// Flag values checked before connecting: a bad one otherwise ends in a connection error.
import type { TransportName } from './client/connection'

const TRANSPORTS = ['auto', 'daemon', 'expo', 'cdp'] as const

/** setTimeout turns anything longer into 1 ms. */
const MAX_MS = 2 ** 31 - 1

export function checkTimeoutMs(ms: number, name = 'timeoutMs', given: unknown = ms): number {
  if (typeof ms === 'number' && ms > 0 && ms <= MAX_MS) return ms
  throw new Error(`${name} must be a positive number of milliseconds, got ${JSON.stringify(String(given))} (at most ${MAX_MS})`)
}

export function checkTransport(value: string, name = 'transport'): 'auto' | TransportName {
  const known = TRANSPORTS.find((t) => t === value)
  if (known) return known
  throw new Error(`${name} must be ${TRANSPORTS.slice(0, -1).join(', ')} or ${TRANSPORTS.at(-1)}, got ${JSON.stringify(value)}`)
}

// Empty is what an unset shell variable leaves, so it means "not given".

/** `--timeout <ms>`, or undefined when not given. */
export const timeoutFlag = (value: string | undefined) =>
  value?.trim() ? checkTimeoutMs(Number(value), '--timeout', value) : undefined

export const transportFlag = (value: string | undefined) =>
  value?.trim() ? checkTransport(value, '--transport') : undefined
