/** One key in one storage: how to read, write and delete it. */
export type KeyIo = {
  read: () => Promise<string | null>
  write: (value: string) => Promise<void>
  remove: () => Promise<void>
}

type Entry = {
  key: string
  // What the adapter needs to reach the same item again (plain data, never functions).
  at: unknown
  // The value from before the agent's first write (null: the key did not exist).
  original: Promise<string | null>
  // What the agent left in the key, to tell later app writes from its own.
  last: string | null
  // Writes in flight and started, and whether any has landed: a key no write reached is not pending.
  writing: number
  writes: number
  written: boolean
}

/** Pending changes of one storage, shared by every rebuild of its tools. */
export type KeyUndo = Map<string, Entry>

/** The value to store, or an error before anything is read or changed. */
export function toStored(tool: string, key: unknown, value: unknown): string {
  if (typeof key !== 'string' || !key)
    throw new Error(`${tool} needs the key name as a non-empty string`)
  if (value === undefined || value === null)
    throw new Error(`${tool} needs a value; use the delete tool to remove "${key}"`)
  const stored = typeof value === 'string' ? value : JSON.stringify(value)
  if (typeof stored !== 'string')
    throw new Error(`${tool} cannot store that value as JSON`)
  return stored
}

/**
 * Saves the key's first original, then writes (`value`) or deletes (null).
 * `readError` replaces the error thrown when the original can't be read.
 */
export async function change(
  undo: KeyUndo,
  id: string,
  { key, at }: { key: string; at?: unknown },
  io: KeyIo,
  value: string | null,
  readError: (error: unknown) => unknown = (error) => error,
): Promise<void> {
  let entry = undo.get(id)
  const first = !entry
  if (!entry) {
    // The promise goes in first so two writes to one key can't both snapshot.
    entry = { key, at, original: io.read(), last: null, writing: 0, writes: 0, written: false }
    undo.set(id, entry)
  }
  entry.writing += 1
  entry.writes += 1
  try {
    const original = await entry.original
    if (first) entry.last = original
  } catch (error) {
    if (undo.get(id) === entry) undo.delete(id)
    throw readError(error)
  }
  try {
    if (value === null) await io.remove()
    else await io.write(value)
    entry.last = value
    entry.written = true
  } finally {
    entry.writing -= 1
    if (!entry.written && !entry.writing && undo.get(id) === entry) undo.delete(id)
  }
}

/**
 * Puts keys back. A key the app wrote since the agent did is left alone and listed
 * in `skipped`; one the agent is still writing stays pending, in `failed`.
 */
export async function restore(
  undo: KeyUndo,
  ioFor: (key: string, at: unknown) => KeyIo,
  label: (id: string) => string,
): Promise<{ restored: number; skipped: string[]; failed: string[] }> {
  let restored = 0
  const skipped: string[] = []
  const failed: string[] = []
  for (const [id, entry] of [...undo]) {
    const writes = entry.writes
    const busy = () => {
      const found = entry.writing > 0 || entry.writes !== writes
      if (found) failed.push(`${label(id)} (being written)`)
      return found
    }
    if (busy()) continue
    try {
      const io = ioFor(entry.key, entry.at)
      const original = await entry.original
      const current = await io.read()
      if (busy()) continue
      if (current !== entry.last) {
        undo.delete(id)
        skipped.push(label(id))
        continue
      }
      if (original === null) await io.remove()
      else await io.write(original)
      if (busy()) continue
      undo.delete(id)
      restored += 1
    } catch {
      failed.push(label(id))
    }
  }
  return { restored, skipped, failed }
}

export function describeRestore(
  r: { restored: number; skipped: string[]; failed: string[] },
  what: string,
): number | { restored: number; skipped: string[] } {
  if (r.failed.length)
    throw new Error(
      `Restored ${r.restored}, could not restore: ${r.failed.join(', ')}. ${what} stay pending; run it again.`,
    )
  return r.skipped.length
    ? { restored: r.restored, skipped: r.skipped }
    : r.restored
}
