import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

import { bundlesWithBridge } from '../assert-absent'

const dir = mkdtempSync(join(tmpdir(), 'assert-absent-'))
const file = (name: string, text: string) => {
  const p = join(dir, name)
  writeFileSync(p, text)
  return p
}

test('a bundle with only the dials code fails', async () => {
  const dist = await Bun.file(join(import.meta.dir, '../../../dist/dials/index.cjs'))
    .text()
    .catch(() => null)
  // The built file exists after `bun run build`; the marker must be in it.
  if (dist !== null) expect(dist).toContain('@avasapp/agent-bridge/dials')
  const { DIALS_MARKER } = await import('../../dials/index')
  const bundle = file('app.js', `var x = ${JSON.stringify(DIALS_MARKER)}`)
  expect(await bundlesWithBridge([bundle])).toEqual([bundle])
})

test('the runtime marker and a clean bundle', async () => {
  const rt = file('rt.js', '@avasapp/agent-bridge/runtime')
  const clean = file('clean.js', 'var a = 1')
  expect(await bundlesWithBridge([rt, clean])).toEqual([rt])
})

test('the release stub has no marker', async () => {
  const text = await Bun.file(join(import.meta.dir, '../../noop/dials.ts')).text()
  expect(text).not.toContain('@avasapp/agent-bridge')
})

const NATIVE = 'AGENT_BRIDGE_NATIVE_RUNTIME'

/** A minimal zip; `zip64` moves the entry sizes, offsets and count into ZIP64 records. */
function zip(name: string, entries: Record<string, string | Buffer>, { store = false, zip64 = false } = {}) {
  const u16 = (...v: number[]) => Buffer.from(new Uint16Array(v).buffer)
  const u32 = (...v: number[]) => Buffer.from(new Uint32Array(v).buffer)
  const u64 = (...v: number[]) => Buffer.from(new BigUint64Array(v.map(BigInt)).buffer)
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let at = 0
  for (const [path, content] of Object.entries(entries)) {
    const raw = Buffer.from(content)
    const data = store ? raw : deflateRawSync(raw)
    const method = store ? 0 : 8
    const local = Buffer.concat([
      u32(0x04034b50), u16(20, 0, method, 0, 0), u32(0, data.length, raw.length),
      u16(path.length, 0), Buffer.from(path), data,
    ])
    const extra = zip64 ? Buffer.concat([u16(1, 24), u64(raw.length, data.length, at)]) : Buffer.alloc(0)
    const max = 0xffffffff
    directory.push(Buffer.concat([
      u32(0x02014b50), u16(45, 45, 0, method, 0, 0),
      u32(0, zip64 ? max : data.length, zip64 ? max : raw.length),
      u16(path.length, extra.length, 0, 0, 0), u32(0, zip64 ? max : at), Buffer.from(path), extra,
    ]))
    files.push(local)
    at += local.length
  }
  const cd = Buffer.concat(directory)
  const n = directory.length
  const end = zip64
    ? Buffer.concat([
        u32(0x06064b50), u64(44), u16(45, 45), u32(0, 0), u64(n, n, cd.length, at),
        u32(0x07064b50, 0), u64(at + cd.length), u32(1),
        u32(0x06054b50), u16(0, 0, 0xffff, 0xffff), u32(0xffffffff, 0xffffffff), u16(0),
      ])
    : Buffer.concat([u32(0x06054b50), u16(0, 0, n, n), u32(cd.length, at), u16(0)])
  const p = join(dir, name)
  writeFileSync(p, Buffer.concat([...files, cd, end]))
  return p
}

const dex = (marker = '') => Buffer.concat([Buffer.from('dex\n035\0'), Buffer.alloc(100), Buffer.from(marker)])

test('an APK names the dex and the bundle that hold a marker', async () => {
  const apk = zip('debug.apk', {
    'AndroidManifest.xml': 'x',
    'classes.dex': dex(),
    'classes2.dex': dex(NATIVE),
    'assets/index.android.bundle': `var a = "@avasapp/agent-bridge/runtime"`,
    'lib/arm64-v8a/libx.so': 'AGENT_BRIDGE_NITRO_NATIVE',
  })
  expect(await bundlesWithBridge([apk])).toEqual([
    `${apk}!classes2.dex (${NATIVE})`,
    `${apk}!assets/index.android.bundle (@avasapp/agent-bridge/runtime)`,
    `${apk}!lib/arm64-v8a/libx.so (AGENT_BRIDGE_NITRO_NATIVE)`,
  ])
})

test('a clean APK passes, and BUNDLE-METADATA in an AAB is not shipped', async () => {
  const apk = zip('release.apk', { 'classes.dex': dex(), 'assets/main.hbc': 'x' })
  const aab = zip('release.aab', { 'base/dex/classes.dex': dex(), 'BUNDLE-METADATA/x/proguard.map': NATIVE })
  expect(await bundlesWithBridge([apk, aab])).toEqual([])
})

test('feature modules of an AAB, stored entries, ZIP64 and a renamed zip are read', async () => {
  const entries = { 'base/dex/classes.dex': dex(), 'feature/dex/classes.dex': dex(NATIVE) }
  for (const file of [
    zip('stored.aab', entries, { store: true }),
    zip('big.aab', entries, { zip64: true }),
    zip('renamed.bin', entries),
  ])
    expect(await bundlesWithBridge([file])).toEqual([`${file}!feature/dex/classes.dex (${NATIVE})`])
})

test('a marker split across read chunks is found', async () => {
  // File and inflate streams hand out 64 KiB and 16 KiB chunks.
  for (const edge of [16384, 65536]) {
    const content = Buffer.alloc(edge + 100, 'a')
    content.write(NATIVE, edge - 5)
    const apk = zip(`split-${edge}.apk`, { 'classes.dex': content })
    expect(await bundlesWithBridge([apk])).toHaveLength(1)
    const plain = file(`split-${edge}.js`, content.toString())
    expect(await bundlesWithBridge([plain])).toEqual([plain])
  }
})

test('an IPA is checked in its executable, frameworks and JS bundle', async () => {
  const ipa = zip('debug.ipa', {
    'Payload/A.app/A': 'macho',
    'Payload/A.app/Frameworks/B.framework/B': NATIVE,
    'Payload/A.app/main.jsbundle': '@avasapp/agent-bridge/dials',
  })
  expect(await bundlesWithBridge([ipa])).toEqual([
    `${ipa}!Payload/A.app/Frameworks/B.framework/B (${NATIVE})`,
    `${ipa}!Payload/A.app/main.jsbundle (@avasapp/agent-bridge/dials)`,
  ])
})

test('archives that cannot be checked are errors, not passes', async () => {
  const noDex = zip('nodex.apk', { 'assets/a.txt': 'x' })
  await expect(bundlesWithBridge([noDex])).rejects.toThrow('no app code')
  const noApp = zip('noapp.ipa', { 'a.txt': 'x' })
  await expect(bundlesWithBridge([noApp])).rejects.toThrow('no app code')
  await expect(bundlesWithBridge([file('broken.apk', 'not a zip')])).rejects.toThrow('broken.apk: ')
  await expect(bundlesWithBridge([dir])).rejects.toThrow('is a directory')
  mkdirSync(join(dir, 'Empty.app'))
  await expect(bundlesWithBridge([join(dir, 'Empty.app')])).rejects.toThrow('no app')
})

test('a .app and an .xcarchive are walked; dSYMs are skipped', async () => {
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  put('Debug.app/Debug', 'macho')
  put('Debug.app/Debug.debug.dylib', NATIVE)
  const app = join(dir, 'Debug.app')
  expect(await bundlesWithBridge([`${app}/`])).toEqual([`${app}/!Debug.debug.dylib (${NATIVE})`])

  put('R.xcarchive/Products/Applications/R.app/R', 'macho')
  put('R.xcarchive/dSYMs/R.app.dSYM/Contents/Resources/DWARF/R', NATIVE)
  const archive = join(dir, 'R.xcarchive')
  expect(await bundlesWithBridge([archive])).toEqual([])
  put('R.xcarchive/Products/Applications/R.app/Frameworks/N.framework/N', 'AGENT_BRIDGE_NITRO_NATIVE')
  expect(await bundlesWithBridge([archive])).toEqual([
    `${archive}!Products/Applications/R.app/Frameworks/N.framework/N (AGENT_BRIDGE_NITRO_NATIVE)`,
  ])
})
