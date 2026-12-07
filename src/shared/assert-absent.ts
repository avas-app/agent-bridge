import { createReadStream } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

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

async function isZip(path: string): Promise<boolean> {
  const handle = await open(path)
  try {
    const head = Buffer.alloc(4)
    await handle.read(head, 0, 4, 0)
    return head.toString('latin1') === 'PK\x03\x04'
  } finally {
    await handle.close()
  }
}

async function filesUnder(dir: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await filesUnder(path)))
    // A symlinked directory is skipped (its files are real elsewhere in the bundle); a linked file is read.
    else if (entry.isFile() || (await stat(path)).isFile()) files.push(path)
  }
  return files.sort()
}

type Part = { name: string; chunks: () => AsyncIterable<Buffer> }

/** What to read inside a .app or .xcarchive directory. */
async function directoryParts(dir: string): Promise<Part[]> {
  const kind = /\.(app|xcarchive)[/\\]*$/i.exec(dir)?.[1]?.toLowerCase()
  if (!kind) throw new Error(`${dir} is a directory: pass a bundle file, a .app or an .xcarchive.`)
  // dSYMs stay on the build machine; only Products ships.
  const files = await filesUnder(kind === 'xcarchive' ? join(dir, 'Products') : dir)
  const parts = files.map((path) => ({
    name: relative(dir, path).split(sep).join('/'),
    chunks: () => fileChunks(path),
  }))
  const ok = kind === 'app' ? parts.length : parts.some((p) => /\.app\//.test(p.name))
  if (!ok) throw new Error(`${dir} has no app to check.`)
  return parts
}

async function archiveParts(file: string): Promise<Part[]> {
  const entries = await zipEntries(file).catch((error: Error) => {
    throw new Error(`${file}: ${error.message}`)
  })
  // An archive with no code in it would pass without having checked anything.
  const code = /\.(apk|aab)$/i.test(file) ? /\.dex$/ : /\.ipa$/i.test(file) ? /^Payload\/[^/]+\.app\// : /./
  if (!entries.some((e) => code.test(e.name))) throw new Error(`${file} has no app code to check.`)
  // An AAB's BUNDLE-METADATA (mapping files, symbols) never reaches a device.
  return entries.filter((e) => !e.name.startsWith('BUNDLE-METADATA/'))
}

/**
 * Where the bridge is: a bundle file's path, or `archive!file (markers)` for a file
 * inside an APK, AAB, IPA, .app or .xcarchive.
 */
export async function bundlesWithBridge(files: string[]): Promise<string[]> {
  const found: string[] = []
  for (const file of files) {
    const directory = (await stat(file)).isDirectory()
    if (!directory && !/\.(apk|aab|ipa)$/i.test(file) && !(await isZip(file))) {
      if ((await markersIn(fileChunks(file))).length) found.push(file)
      continue
    }
    const parts = await (directory ? directoryParts(file) : archiveParts(file))
    for (const part of parts) {
      const markers = await markersIn(part.chunks())
      if (markers.length) found.push(`${file}!${part.name} (${markers.join(', ')})`)
    }
  }
  return found
}
