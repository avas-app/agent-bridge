import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'

import { bundlesWithBridge, scanBundles } from '../assert-absent'

const dir = mkdtempSync(join(tmpdir(), 'assert-absent-'))
const file = (name: string, text: string | Buffer) => {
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

/** A thin 64-bit Mach-O; `cryptid` adds LC_ENCRYPTION_INFO_64. */
function macho(text = '', cryptid?: number) {
  const commands = cryptid === undefined ? [] : [0x2c, 24, 0x4000, 0x1000, cryptid, 0]
  const header = [0xfeedfacf, 0x0100000c, 0, 2, commands.length ? 1 : 0, commands.length * 4, 0, 0]
  return Buffer.concat([Buffer.from(new Uint32Array([...header, ...commands]).buffer), Buffer.from(text)])
}

function fat(slice: Buffer) {
  const header = Buffer.alloc(4096)
  ;[0xcafebabe, 1, 0x0100000c, 0, 4096, slice.length, 12].forEach((v, i) => header.writeUInt32BE(v, i * 4))
  return Buffer.concat([header, slice])
}

const plist = (executable: string) =>
  `<?xml version="1.0"?><plist><dict><key>CFBundleExecutable</key>\n\t<string>${executable}</string></dict></plist>`

test('an IPA is checked in its executable, frameworks and JS bundle', async () => {
  const ipa = zip('debug.ipa', {
    'Payload/A.app/A': macho(),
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
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  put('Debug.app/Debug', macho())
  put('Debug.app/Debug.debug.dylib', NATIVE)
  const app = join(dir, 'Debug.app')
  expect(await bundlesWithBridge([`${app}/`])).toEqual([`${app}/!Debug.debug.dylib (${NATIVE})`])

  put('R.xcarchive/Products/Applications/R.app/R', macho())
  put('R.xcarchive/dSYMs/R.app.dSYM/Contents/Resources/DWARF/R', NATIVE)
  const archive = join(dir, 'R.xcarchive')
  expect(await bundlesWithBridge([archive])).toEqual([])
  put('R.xcarchive/Products/Applications/R.app/Frameworks/N.framework/N', 'AGENT_BRIDGE_NITRO_NATIVE')
  expect(await bundlesWithBridge([archive])).toEqual([
    `${archive}!Products/Applications/R.app/Frameworks/N.framework/N (AGENT_BRIDGE_NITRO_NATIVE)`,
  ])
})

test('compressed, empty and unknown files are errors, not passes', async () => {
  const cases: Array<[string, Buffer, string]> = [
    ['web.js', gzipSync(NATIVE), 'compressed'],
    ['app.tar.gz', gzipSync(NATIVE), 'compressed'],
    ['app.xz', Buffer.from('fd377a585a0000', 'hex'), 'compressed'],
    ['app.zst', Buffer.from('28b52ffd00', 'hex'), 'compressed'],
    ['app.tar', Buffer.concat([Buffer.alloc(257), Buffer.from('ustar\0')]), 'compressed'],
    ['empty.js', Buffer.alloc(0), 'is empty'],
    ['bundle.js.br', Buffer.from('abc'), 'not a JS bundle'],
    ['notes.txt', Buffer.from('abc'), 'not a JS bundle'],
  ]
  for (const [name, content, message] of cases)
    await expect(bundlesWithBridge([file(name, content)])).rejects.toThrow(message)
})

test('every bundle shape is searched as it is', async () => {
  const hermes = Buffer.concat([Buffer.from('c61fbc03', 'hex'), Buffer.from(NATIVE)])
  for (const name of ['a.jsbundle', 'index.android.bundle', 'a.hbc', 'a.cjs', 'a.mjs', 'no-extension']) {
    const path = file(name, hermes)
    expect(await bundlesWithBridge([path])).toEqual([path])
  }
})

test('zips inside an archive are opened', async () => {
  const inner = readFileSync(zip('inner.apk', { 'classes.dex': dex(NATIVE) }))
  for (const [name, entry] of [
    ['set.apks', 'splits/base-master.apk'],
    ['lib.apk', 'assets/lib.aar'],
    ['upload.zip', 'build/app.ipa'],
  ] as const) {
    const outer = zip(name, { 'classes.dex': dex(), [entry]: inner })
    expect(await bundlesWithBridge([outer])).toEqual([`${outer}!${entry}!classes.dex (${NATIVE})`])
  }
  mkdirSync(join(dir, 'Nested.app'))
  writeFileSync(join(dir, 'Nested.app/Nested'), macho())
  writeFileSync(join(dir, 'Nested.app/extra.zip'), inner)
  const app = join(dir, 'Nested.app')
  expect(await bundlesWithBridge([app])).toEqual([`${app}!extra.zip!classes.dex (${NATIVE})`])
})

test('zips nested too deep and unknown zips without code are errors', async () => {
  let content = readFileSync(zip('level.zip', { 'classes.dex': dex() }))
  for (let i = 0; i < 3; i++) content = readFileSync(zip('level.zip', { 'in.zip': content }))
  expect(await bundlesWithBridge([file('three.zip', content)])).toEqual([])
  const four = zip('four.zip', { 'in.zip': content })
  await expect(bundlesWithBridge([four])).rejects.toThrow('nested too deep')
  await expect(bundlesWithBridge([zip('docs.zip', { 'a.txt': 'x' })])).rejects.toThrow('no app code')
})

test('an encrypted Mach-O is an error, thin or fat', async () => {
  for (const [name, binary] of [
    ['thin.ipa', macho('', 1)],
    ['fat.ipa', fat(macho('', 1))],
  ] as const) {
    const ipa = zip(name, { 'Payload/A.app/A': binary })
    await expect(bundlesWithBridge([ipa])).rejects.toThrow(`encrypted binary ${ipa}!Payload/A.app/A`)
  }
  const plain = zip('plain.ipa', { 'Payload/A.app/A': fat(macho('', 0)) })
  expect(await bundlesWithBridge([plain])).toEqual([])
})

test('an app without its main executable is an error', async () => {
  const bare = zip('bare.ipa', { 'Payload/A.app/Info.plist': plist('A') })
  await expect(bundlesWithBridge([bare])).rejects.toThrow('no main executable')
  const wrong = zip('wrong.ipa', {
    'Payload/A.app/Info.plist': plist('A'),
    'Payload/A.app/Frameworks/B.framework/B': macho(),
    'Payload/A.app/Other': macho(),
  })
  await expect(bundlesWithBridge([wrong])).rejects.toThrow('no main executable')
  const binaryPlist = zip('bplist.ipa', {
    'Payload/A.app/Info.plist': 'bplist00',
    'Payload/A.app/Frameworks/B.framework/B': macho(),
  })
  await expect(bundlesWithBridge([binaryPlist])).rejects.toThrow('no main executable')
  mkdirSync(join(dir, 'Text.app'))
  writeFileSync(join(dir, 'Text.app/readme'), 'x')
  await expect(bundlesWithBridge([join(dir, 'Text.app')])).rejects.toThrow('no main executable')
  const named = zip('named.ipa', { 'Payload/A.app/Info.plist': plist('A'), 'Payload/A.app/A': macho() })
  expect(await bundlesWithBridge([named])).toEqual([])
})

test('a central directory larger than the file and a dangling symlink are named', async () => {
  const huge = readFileSync(zip('huge.apk', { 'classes.dex': dex() }))
  huge.writeUInt32LE(0xfffffff0, huge.length - 10)
  await expect(bundlesWithBridge([file('huge.apk', huge)])).rejects.toThrow('huge.apk: bad zip directory')
  mkdirSync(join(dir, 'Link.app'))
  symlinkSync(join(dir, 'gone'), join(dir, 'Link.app/dangling'))
  await expect(bundlesWithBridge([join(dir, 'Link.app')])).rejects.toThrow('dangling: broken symlink')
})

test('a scan counts the files and the code it read', async () => {
  const apk = zip('count.apk', { 'classes.dex': dex(), 'classes2.dex': dex(), 'res/a.xml': 'x' })
  expect(await scanBundles([apk])).toEqual({ found: [], scanned: 3, code: { dex: 2 } })
})
