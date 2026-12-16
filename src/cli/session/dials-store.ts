// <project>/.agent-bridge/dials.json: the picks that outlive a session.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

import { isAlive } from './state'

export type DialValue = unknown

/** What a dial looks like on the wire (the fields the store and CLI read). */
export type DialInfo = {
  id: string
  type: string
  value: DialValue
  original: DialValue
  label?: string
  group?: string
  desc?: string
  screens?: string[]
  onScreen?: boolean
  min?: number
  max?: number
  step?: number
  options?: unknown[]
  tokenPath?: string
  renders?: number
}

export type SavedDial = {
  value: DialValue
  original: DialValue
  type: string
  history: DialValue[]
  updatedAt: number
}

export type DialsFile = Record<string, SavedDial>

export type CommitStatus = 'requested' | 'taken' | 'writing' | 'done' | 'failed' | 'cancelled'

export const inFlight = (commit: CommitRequest | null) =>
  !!commit && ['requested', 'taken', 'writing'].includes(commit.status)

export type CommitRequest = {
  id: string
  ids: string[]
  note?: string
  revertOthers: boolean
  values: Record<
    string,
    {
      value: DialValue
      original: DialValue
      type: string
      source?: { file: string; line: number }
      /** Left on its default: write `original` back as the literal and remove the dial call. */
      kept?: true
    }
  >
  status: CommitStatus
  message?: string
  at: number
}

/** The commit request lives in dials.json beside the dial entries, under this key. */
export const COMMIT_KEY = 'commit'

/** When each dial was first seen and whether it was touched, under this key in dials.json. */
export const SEEN_KEY = '~seen'

export type SeenDial = {
  firstSeen: number
  round: number
  /** Its call was found in the project's source; only these are kept without Keep. */
  src?: true
  touched?: true
  /** `manual`: the user pressed Keep. `tune`: Tune again; the dial waits for new rounds from now. */
  keep?: 'manual'
}

export type SeenFile = {
  /** The newest round: its number and when its first dial was seen. */
  round: { n: number; at: number }
  dials: Record<string, SeenDial>
}

/** New dials first seen within this long of a round's start join that round. */
export const ROUND_WINDOW_MS = 2 * 60_000
/** An untouched dial on its default is kept once this many newer rounds arrived... */
export const KEEP_AFTER_ROUNDS = 2
/** ...or once it was first seen this long ago. */
export const KEEP_AFTER_MS = 2 * 60 * 60_000

export type KeptReason = 'rounds' | 'age' | 'manual'

export const HISTORY_CAP = 20

export const dialsPath = (project: string) =>
  join(project, '.agent-bridge', 'dials.json')

const waitersDir = (project: string) => join(project, '.agent-bridge', 'dials-waiters')

/** A waiter whose file wasn't refreshed for this long is gone (killed, or its pid reused). */
export const WAITER_STALE_MS = 3000

/** Marks that `dials wait` is listening in this process. Call `beat` while waiting and `unmark` when done. */
export function markWaiter(project: string): { beat: () => void; unmark: () => void } {
  const file = join(waitersDir(project), String(process.pid))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '')
  return {
    beat: () => {
      try {
        const now = new Date()
        utimesSync(file, now, now)
      } catch {
        try {
          writeFileSync(file, '')
        } catch {}
      }
    },
    unmark: () => rmSync(file, { force: true }),
  }
}

/** Whether a live `dials wait` is listening for this project's commits. */
export function agentWaiting(project: string, now = Date.now()): boolean {
  let names: string[]
  try {
    names = readdirSync(waitersDir(project))
  } catch {
    return false
  }
  return names.some((name) => {
    const file = join(waitersDir(project), name)
    try {
      if (now - statSync(file).mtimeMs < WAITER_STALE_MS && isAlive(Number(name))) return true
    } catch {
      return false
    }
    rmSync(file, { force: true })
    return false
  })
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function readRaw(project: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(dialsPath(project), 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function readDials(project: string): DialsFile {
  const { [COMMIT_KEY]: _commit, [SEEN_KEY]: _seen, ...dials } = readRaw(project)
  return dials as DialsFile
}

const emptySeen = (): SeenFile => ({ round: { n: 0, at: 0 }, dials: {} })

export function readSeen(project: string): SeenFile {
  const seen = readRaw(project)[SEEN_KEY] as SeenFile | undefined
  return seen && typeof seen === 'object' && seen.round && seen.dials ? seen : emptySeen()
}

export function readCommit(project: string): CommitRequest | null {
  const commit = readRaw(project)[COMMIT_KEY] as CommitRequest | undefined
  return commit && typeof commit === 'object' && typeof commit.status === 'string' ? commit : null
}

function writeRaw(project: string, data: Record<string, unknown>) {
  const file = dialsPath(project)
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

const LOCK_STALE_MS = 10_000
const LOCK_GIVE_UP_MS = 5_000
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Runs `fn` while holding <dials.json>.lock, so read-modify-write cycles from several processes don't interleave. */
export function withDialsLock<T>(project: string, fn: () => T): T {
  const lock = `${dialsPath(project)}.lock`
  mkdirSync(dirname(lock), { recursive: true })
  const started = Date.now()
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'))
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        // A holder that died leaves the file behind; critical sections take milliseconds.
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true })
      } catch {}
      if (Date.now() - started > LOCK_GIVE_UP_MS) rmSync(lock, { force: true })
      pause(5)
    }
  }
  try {
    return fn()
  } finally {
    rmSync(lock, { force: true })
  }
}

type Parts = { dials: DialsFile; commit: CommitRequest | null; seen: SeenFile }

/** Writes the three parts of dials.json, or removes the file when all are empty. Call inside the lock. */
function writeParts(project: string, { dials, commit, seen }: Parts) {
  const hasSeen = Object.keys(seen.dials).length > 0
  if (!commit && !hasSeen && !Object.keys(dials).length) return void rmSync(dialsPath(project), { force: true })
  writeRaw(project, { ...dials, ...(commit && { [COMMIT_KEY]: commit }), ...(hasSeen && { [SEEN_KEY]: seen }) })
}

const readParts = (project: string): Parts => ({
  dials: readDials(project),
  commit: readCommit(project),
  seen: readSeen(project),
})

/** Re-reads the dial entries inside the lock, lets `fn` change them, and writes them with the rest of the file kept. */
export function updateDials(project: string, fn: (saved: DialsFile) => DialsFile): DialsFile {
  return withDialsLock(project, () => {
    const parts = readParts(project)
    const next = fn(parts.dials)
    writeParts(project, { ...parts, dials: next })
    return next
  })
}

/** Like updateDials for the seen record; `fn` returning undefined leaves the file alone. */
export function updateSeen(project: string, fn: (seen: SeenFile) => SeenFile | undefined): SeenFile {
  return withDialsLock(project, () => {
    const parts = readParts(project)
    const next = fn(parts.seen)
    if (!next) return parts.seen
    writeParts(project, { ...parts, seen: next })
    return next
  })
}

/** Writes the dial entries and keeps the commit request that sits in the same file. */
export function writeDials(project: string, dials: DialsFile) {
  updateDials(project, () => dials)
}

/**
 * Reads the commit request inside the lock; `fn` returns the new one (null removes it,
 * undefined leaves the file alone). Returns what `fn` returned.
 */
export function updateCommit(
  project: string,
  fn: (commit: CommitRequest | null) => CommitRequest | null | undefined,
): CommitRequest | null | undefined {
  return withDialsLock(project, () => {
    const parts = readParts(project)
    const next = fn(parts.commit)
    if (next === undefined) return undefined
    writeParts(project, { ...parts, commit: next })
    return next
  })
}

/** Sets or (with null) removes the commit request; the dial entries stay. */
export function writeCommit(project: string, commit: CommitRequest | null) {
  updateCommit(project, () => commit)
}

/** Moves a requested commit to taken. Null when none is waiting, so two waiters never both get it. */
export function takeCommit(project: string): CommitRequest | null {
  const taken = updateCommit(project, (c) => (c?.status === 'requested' ? { ...c, status: 'taken' } : undefined))
  return taken ?? null
}

/** Cancels a commit that has not finished (the agent died, or the user changed their mind). Null when none is in flight. */
export function cancelCommit(project: string): CommitRequest | null {
  const next = updateCommit(project, (c) => (c && inFlight(c) ? { ...c, status: 'cancelled' } : undefined))
  return next ?? null
}

/**
 * Folds the app's dials into `saved`. A dial at its original value with no
 * entry is not saved. Returns the new file and whether anything changed.
 */
export function mergeDials(
  saved: DialsFile,
  dials: DialInfo[],
  now = Date.now(),
): { next: DialsFile; changed: boolean } {
  const next: DialsFile = { ...saved }
  let changed = false
  for (const dial of dials) {
    const old = saved[dial.id]
    if (!old && same(dial.value, dial.original)) continue
    if (old && same(old.value, dial.value) && old.type === dial.type) continue
    // The first change's previous value is the original.
    const history = old ? [...old.history, old.value] : [dial.original]
    next[dial.id] = {
      value: dial.value,
      original: old?.original ?? dial.original,
      type: dial.type,
      history: history.slice(-HISTORY_CAP),
      updatedAt: now,
    }
    changed = true
  }
  return { next, changed }
}

/** Removes entries (all with no ids). Returns the ids removed. */
export function clearDials(project: string, ids: string[] = []): string[] {
  let gone: string[] = []
  updateDials(project, (saved) => {
    gone = ids.length ? ids.filter((id) => id in saved) : Object.keys(saved)
    const next = { ...saved }
    for (const id of gone) delete next[id]
    return next
  })
  // A committed dial is gone from source; forget when it was seen too.
  if (ids.length)
    updateSeen(project, (seen) => {
      if (!ids.some((id) => id in seen.dials)) return undefined
      const dials = { ...seen.dials }
      for (const id of ids) delete dials[id]
      return { ...seen, dials }
    })
  return gone
}

/** id -> value, the argument of dial.apply. */
export const savedValues = (saved: DialsFile): Record<string, DialValue> =>
  Object.fromEntries(Object.entries(saved).map(([id, d]) => [id, d.value]))

export const hasSavedDials = (project: string) =>
  existsSync(dialsPath(project)) && Object.keys(readDials(project)).length > 0

/**
 * Collects dial changes and writes them at most every `throttleMs`, with a trailing write.
 * Only the ids a call names are kept; the file is re-read inside the lock at write time.
 */
export function createDialsStore(project: string, throttleMs = 250) {
  const pending: DialInfo[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastWrite = 0
  const write = () => {
    clearTimeout(timer)
    timer = undefined
    if (!pending.length) return
    const batch = pending.splice(0)
    lastWrite = Date.now()
    try {
      // Picks and the touched mark go in one write, so a failed write can't leave a pick untouched.
      withDialsLock(project, () => {
        const parts = readParts(project)
        // One merge per recorded value, so a throttled burst still lands in the history.
        const dials = batch.reduce((acc, dial) => mergeDials(acc, [dial]).next, parts.dials)
        const touched = Object.keys(dials).filter((id) => dials[id] !== parts.dials[id])
        const seen = touched.length ? (markTouched(parts.seen, touched) ?? parts.seen) : parts.seen
        writeParts(project, { ...parts, dials, seen })
      })
    } catch {
      pending.unshift(...batch)
    }
  }
  return {
    record(dials: DialInfo[], ids: string[]) {
      const mine = dials.filter((dial) => ids.includes(dial.id))
      pending.push(...mine)
      if (!mine.length || timer) return
      const wait = Math.max(0, lastWrite + throttleMs - Date.now())
      timer = setTimeout(write, wait)
      ;(timer as { unref?: () => void }).unref?.()
    },
    flush: write,
  }
}

/** Adds an entry for ids with none, in the newest round, without starting a round. */
function addEntries(seen: SeenFile, ids: string[], now: number): SeenFile {
  const fresh = ids.filter((id) => !(id in seen.dials))
  if (!fresh.length) return seen
  const dials = { ...seen.dials }
  for (const id of fresh) dials[id] = { firstSeen: now, round: seen.round.n }
  return { ...seen, dials }
}

/**
 * Notes dial calls found in source. Ids new to source join the newest round when it began less
 * than ROUND_WINDOW_MS ago, otherwise they start a new one. Undefined when nothing is new.
 */
export function noteSeen(seen: SeenFile, ids: string[], now = Date.now()): SeenFile | undefined {
  const fresh = [...new Set(ids)].filter((id) => !seen.dials[id]?.src)
  if (!fresh.length) return undefined
  const round =
    seen.round.n > 0 && now - seen.round.at < ROUND_WINDOW_MS ? seen.round : { n: seen.round.n + 1, at: now }
  const dials = { ...seen.dials }
  for (const id of fresh) {
    const { keep, touched } = dials[id] ?? {}
    dials[id] = { firstSeen: now, round: round.n, src: true, ...(touched && { touched }), ...(keep && { keep }) }
  }
  return { round, dials }
}

/** Marks dials as changed by the user at least once, so they are never kept on their own. */
export function markTouched(seen: SeenFile, ids: string[], now = Date.now()): SeenFile | undefined {
  const todo = [...new Set(ids)].filter((id) => !seen.dials[id]?.touched)
  if (!todo.length) return undefined
  const base = addEntries(seen, todo, now)
  const dials = { ...base.dials }
  for (const id of todo) dials[id] = { ...(dials[id] as SeenDial), touched: true }
  return { ...base, dials }
}

/**
 * Keep (true) or Tune again (false). Tune again puts the dial in the newest round with the clock
 * restarted, so it is kept again only after two more rounds or two more hours untouched.
 */
export function setKept(seen: SeenFile, id: string, keep: boolean, now = Date.now()): SeenFile {
  const base = addEntries(seen, [id], now)
  const { keep: _old, ...entry } = base.dials[id] as SeenDial
  const next: SeenDial = keep ? { ...entry, keep: 'manual' } : { ...entry, firstSeen: now, round: base.round.n }
  return { ...base, dials: { ...base.dials, [id]: next } }
}

/** Why a dial counts as kept, or null. A dial off its default is never kept. */
export function keptReason(
  seen: SeenFile,
  dial: Pick<DialInfo, 'id' | 'value' | 'original'>,
  now = Date.now(),
): KeptReason | null {
  const entry = seen.dials[dial.id]
  if (!entry || !same(dial.value, dial.original)) return null
  if (entry.keep === 'manual') return 'manual'
  // A dial not found in source may sit on a screen or device opened late; only Keep settles it.
  if (entry.touched || !entry.src) return null
  if (seen.round.n - entry.round >= KEEP_AFTER_ROUNDS) return 'rounds'
  if (now - entry.firstSeen >= KEEP_AFTER_MS) return 'age'
  return null
}

/**
 * Notes the dial calls in source (`calls`, from scanDialCalls) and marks touched the dials the
 * user has picks for or that sit off their default. Returns the seen record to judge dials by.
 */
export function recordSeen(
  project: string,
  calls: Pick<DialInfo, 'id'>[],
  app: Pick<DialInfo, 'id' | 'value' | 'original'>[] = [],
  now = Date.now(),
): SeenFile {
  const sourceIds = calls.map((c) => c.id)
  const changed = (saved: DialsFile) => [
    ...Object.keys(saved),
    ...app.filter((d) => !same(d.value, d.original)).map((d) => d.id),
  ]
  const apply = (seen: SeenFile, saved: DialsFile) => {
    const noted = noteSeen(seen, sourceIds, now)
    return markTouched(noted ?? seen, changed(saved), now) ?? noted
  }
  // Most polls bring nothing new; skip the lock then.
  const current = readParts(project)
  if (!apply(current.seen, current.dials)) return current.seen
  return withDialsLock(project, () => {
    const parts = readParts(project)
    const next = apply(parts.seen, parts.dials)
    if (!next) return parts.seen
    writeParts(project, { ...parts, seen: next })
    return next
  })
}
