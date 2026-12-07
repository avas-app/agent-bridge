import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { isEncrypted, isMachO } from './macho'
import { DIALS_MARKER, RUNTIME_MARKER } from './protocol'
import { zipEntries } from './zip'

/**
 * Strings that only dev builds may contain. Kept here, not in protocol.ts: that file is
 * bundled into apps, which would then carry every marker.
 */
export const RELEASE_MARKERS = [
  RUNTIME_MARKER,
  DIALS_MARKER,
  // native/android and native/apple
  'AGENT_BRIDGE_NATIVE_RUNTIME',
  // @avasapp/agent-bridge-nitro
  'AGENT_BRIDGE_NITRO_NATIVE',
]

const OVERLAP = Math.max(...RELEASE_MARKERS.map((m) => m.length)) - 1
const MAX_ZIP_DEPTH = 3
// `ustar`, which marks a tar, sits at byte 257.
const HEAD = 262

async function markersIn(chunks: AsyncIterable<Buffer>): Promise<string[]> {
  const found = new Set<string>()
  let tail: Buffer = Buffer.alloc(0)
  for await (const chunk of chunks) {
    const window = Buffer.concat([tail, chunk])
    for (const marker of RELEASE_MARKERS) if (window.includes(marker)) found.add(marker)
    tail = window.subarray(-OVERLAP)
  }
  return RELEASE_MARKERS.filter((m) => found.has(m))
}

const fileChunks = (path: string): AsyncIterable<Buffer> => createReadStream(path)

async function firstBytes(chunks: AsyncIterable<Buffer>, length: number): Promise<Buffer> {
  const read: Buffer[] = []
  let total = 0
  for await (const chunk of chunks) {
    read.push(chunk)
    if ((total += chunk.length) >= length) break
  }
  return Buffer.concat(read).subarray(0, length)
}

const isZip = (head: Buffer) => head.toString('latin1', 0, 4) === 'PK\x03\x04'
const isHermes = (head: Buffer) => head.toString('hex', 0, 4) === 'c61fbc03'
const isCompressed = (head: Buffer) =>
  /^(1f8b|fd377a585a00|28b52ffd)/.test(head.toString('hex', 0, 6)) || head.toString('latin1', 257, 262) === 'ustar'

function codeKind(name: string, head: Buffer): string | undefined {
  if (isMachO(head)) return 'mach-o'
  if (/\.dex$/.test(name)) return 'dex'
  if (isHermes(head) || /\.([cm]?js|jsbundle|bundle|hbc)$/i.test(name)) return 'js'
  if (/\.so$/.test(name)) return 'so'
  return undefined
}

async function filesUnder(dir: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await filesUnder(path)))
    else if (entry.isFile()) files.push(path)
    else {
      const target = await stat(path).catch(() => {
        throw new Error(`${path}: broken symlink`)
      })
      // A symlinked directory is skipped (its files are real elsewhere in the bundle); a linked file is read.
      if (target.isFile()) files.push(path)
    }
  }
  return files.sort()
}

type Part = { name: string; path?: string; chunks: () => AsyncIterable<Buffer> }

type Scan = {
  found: string[]
  /** Files read, and how many of them were code, by kind. */
  scanned: number
  code: Record<string, number>
}

/** One input's files, for the checks on what an app must hold. */
type Seen = { machO: Set<string>; plists: Map<string, string>; names: string[] }

/** A .app and an .xcarchive as parts. */
async function directoryParts(dir: string, kind: string): Promise<Part[]> {
  // dSYMs stay on the build machine; only Products ships.
  const files = await filesUnder(kind === 'xcarchive' ? join(dir, 'Products') : dir)
  return files.map((path) => ({
    name: relative(dir, path).split(sep).join('/'),
    path,
    chunks: () => fileChunks(path),
  }))
}

async function archiveParts(file: string, label: string): Promise<Part[]> {
  const entries = await zipEntries(file).catch((error: Error) => {
    throw new Error(`${label}: ${error.message}`)
  })
  // An AAB's BUNDLE-METADATA (mapping files, symbols) never reaches a device.
  return entries.filter((e) => !e.name.startsWith('BUNDLE-METADATA/'))
}

/** Runs `use` on a file holding the part, copying it out of its archive if needed. */
async function onDisk(part: Part, use: (path: string) => Promise<void>): Promise<void> {
  if (part.path) return use(part.path)
  const dir = await mkdtemp(join(tmpdir(), 'agent-bridge-'))
  try {
    const path = join(dir, 'part')
    await pipeline(part.chunks(), createWriteStream(path))
    await use(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function search(label: string, part: Part, scan: Scan) {
  const markers = await markersIn(part.chunks())
  if (markers.length) scan.found.push(`${label} (${markers.join(', ')})`)
}

/** `prefix` is the input and any zips opened so far, each followed by `!`. */
async function scanParts(prefix: string, parts: Part[], depth: number, scan: Scan, seen?: Seen) {
  for (const part of parts) {
    const label = prefix + part.name
    const head = await firstBytes(part.chunks(), HEAD)
    seen?.names.push(part.name)
    if (isZip(head)) {
      if (depth >= MAX_ZIP_DEPTH) throw new Error(`${label}: zips nested too deep to check`)
      await onDisk(part, async (path) => scanParts(`${label}!`, await archiveParts(path, label), depth + 1, scan))
      continue
    }
    scan.scanned++
    const kind = codeKind(part.name, head)
    if (kind) scan.code[kind] = (scan.code[kind] ?? 0) + 1
    if (kind !== 'mach-o') {
      await search(label, part, scan)
      if (seen && /(^|\/)Info\.plist$/.test(part.name)) seen.plists.set(part.name, await text(part))
      continue
    }
    seen?.machO.add(part.name)
    await onDisk(part, async (path) => {
      const encrypted = await isEncrypted(path).catch((error: Error) => {
        throw new Error(`${label}: ${error.message}`)
      })
      if (encrypted) throw new Error(`encrypted binary ${label}: check the build before App Store encryption`)
      await search(label, { ...part, chunks: () => fileChunks(path) }, scan)
    })
  }
}

async function text(part: Part): Promise<string> {
  return (await firstBytes(part.chunks(), 1 << 20)).toString('utf8')
}

/** Throws unless the app at `app` (a path prefix ending in `/`, or '') has its main executable. */
function requireExecutable(file: string, app: string, seen: Seen) {
  const plist = seen.plists.get(`${app}Info.plist`) ?? seen.plists.get(`${app}Contents/Info.plist`)
  const name = plist && /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1]
  const places = [app, `${app}Contents/MacOS/`]
  // A binary Info.plist isn't parsed: any Mach-O where the executable lives will do.
  const found = name
    ? places.some((p) => seen.machO.has(p + name))
    : [...seen.machO].some((m) => places.includes(m.slice(0, m.lastIndexOf('/') + 1)))
  if (!found) throw new Error(`${file}: no main executable${app ? ` in ${app}` : ''}, so nothing to check.`)
}

const appsIn = (seen: Seen, pattern: RegExp) => [
  ...new Set(seen.names.flatMap((n) => pattern.exec(n)?.[0] ?? [])),
]

async function scanDirectory(dir: string, scan: Scan) {
  const kind = /\.(app|xcarchive)[/\\]*$/i.exec(dir)?.[1]?.toLowerCase()
  if (!kind) throw new Error(`${dir} is a directory: pass a bundle file, a .app or an .xcarchive.`)
  const parts = await directoryParts(dir, kind)
  const seen: Seen = { machO: new Set(), plists: new Map(), names: [] }
  await scanParts(`${dir}!`, parts, 0, scan, seen)
  const apps = kind === 'app' ? (parts.length ? [''] : []) : appsIn(seen, /^Products\/Applications\/[^/]+\.app\//)
  if (!apps.length) throw new Error(`${dir} has no app to check.`)
  for (const app of apps) requireExecutable(dir, app, seen)
}

async function scanArchive(file: string, scan: Scan) {
  const seen: Seen = { machO: new Set(), plists: new Map(), names: [] }
  const inner: Scan = { found: scan.found, scanned: 0, code: {} }
  await scanParts(`${file}!`, await archiveParts(file, file), 0, inner, seen)
  scan.scanned += inner.scanned
  for (const [kind, n] of Object.entries(inner.code)) scan.code[kind] = (scan.code[kind] ?? 0) + n
  // An archive with no code in it would pass without having checked anything.
  const noCode = () => new Error(`${file} has no app code to check.`)
  if (/\.(apk|aab)$/i.test(file)) {
    if (!seen.names.some((n) => /\.dex$/.test(n))) throw noCode()
  } else if (/\.ipa$/i.test(file)) {
    const apps = appsIn(seen, /^Payload\/[^/]+\.app\//)
    if (!apps.length) throw noCode()
    for (const app of apps) requireExecutable(file, app, seen)
  } else if (!Object.keys(inner.code).length) throw noCode()
}

async function scanBundle(file: string, head: Buffer, scan: Scan) {
  if (!head.length) throw new Error(`${file} is empty: nothing to check.`)
  if (isCompressed(head)) throw new Error(`${file} is compressed or a tar: unpack it and check what is inside.`)
  if (!isHermes(head) && !/\.([cm]?js|jsbundle|bundle|hbc)$/i.test(file))
    throw new Error(`${file} is not a JS bundle, APK, AAB, IPA, zip, .app or .xcarchive.`)
  scan.scanned++
  scan.code.js = (scan.code.js ?? 0) + 1
  if ((await markersIn(fileChunks(file))).length) scan.found.push(file)
}

/**
 * Searches each input. `found` holds a bundle file's path, or `archive!file (markers)` for a
 * file inside an archive or app. Throws on anything it can't check in full.
 */
export async function scanBundles(files: string[]): Promise<Scan> {
  const scan: Scan = { found: [], scanned: 0, code: {} }
  for (const file of files) {
    if ((await stat(file)).isDirectory()) {
      await scanDirectory(file, scan)
      continue
    }
    const head = await firstBytes(fileChunks(file), HEAD)
    if (isZip(head) || /\.(apk|aab|ipa)$/i.test(file)) await scanArchive(file, scan)
    else await scanBundle(file, head, scan)
  }
  return scan
}

export const bundlesWithBridge = async (files: string[]): Promise<string[]> => (await scanBundles(files)).found
