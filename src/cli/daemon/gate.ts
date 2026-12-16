import { isLoopback } from './loopback'

/** Sockets one remote address may hold before saying a good hello. */
export const MAX_WAITING_PER_ADDRESS = 4
/** Sockets all remote addresses together may hold before hello; loopback has its own pool of the same size. */
export const MAX_WAITING = 16
/** Wrong tokens a remote address may send before it is locked out. */
export const FREE_FAILURES = 5
export const LOCKOUT_MS = 60_000
export const MAX_LOCKOUT_MS = 60 * 60_000
/** Remote addresses remembered for lockouts; the oldest is forgotten first. */
const MAX_TRACKED = 1024

type Record = { waiting: number; failures: number; lockedUntil: number }

/**
 * Decides which sockets may wait for hello. Loopback (simulators, `adb reverse`) never
 * shares a pool with strangers, so remote sockets can't crowd out local apps.
 */
export function createGate(now: () => number = Date.now) {
  const records = new Map<string, Record>()
  let loopbackWaiting = 0
  let remoteWaiting = 0

  const record = (address: string) => {
    let r = records.get(address)
    if (r) {
      records.delete(address)
    } else {
      r = { waiting: 0, failures: 0, lockedUntil: 0 }
      if (records.size >= MAX_TRACKED) {
        for (const [key, old] of records) {
          if (old.waiting === 0) {
            records.delete(key)
            break
          }
        }
      }
    }
    records.set(address, r)
    return r
  }

  return {
    /** Returns a release function, or undefined when the socket must be closed now. */
    admit(address: string): (() => void) | undefined {
      if (isLoopback(address)) {
        if (loopbackWaiting >= MAX_WAITING) return undefined
        loopbackWaiting++
        let held = true
        return () => {
          if (held) loopbackWaiting--
          held = false
        }
      }
      const r = record(address)
      if (r.lockedUntil > now()) return undefined
      if (r.waiting >= MAX_WAITING_PER_ADDRESS || remoteWaiting >= MAX_WAITING) return undefined
      r.waiting++
      remoteWaiting++
      let held = true
      return () => {
        if (!held) return
        held = false
        r.waiting--
        remoteWaiting--
      }
    },
    failed(address: string) {
      if (isLoopback(address)) return
      const r = record(address)
      r.failures++
      const over = r.failures - FREE_FAILURES
      if (over >= 0) r.lockedUntil = now() + Math.min(LOCKOUT_MS * 2 ** over, MAX_LOCKOUT_MS)
    },
    succeeded(address: string) {
      const r = records.get(address)
      if (r) {
        r.failures = 0
        r.lockedUntil = 0
      }
    },
  }
}
