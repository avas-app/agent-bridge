// Release-bundles the Expo example with every public app entry imported, then checks that Metro
// picked only gates and stubs. Needs `bun run build` and `npm ci` in examples/expo/.
import { execFileSync, spawn } from 'node:child_process'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { loadEntries } from './generate-entries.mjs'

const root = resolve(import.meta.dirname, '..')
const app = join(root, 'examples', 'expo')
const platforms = process.argv.length > 2 ? process.argv.slice(2) : ['android', 'web']

const { appEntries, noopModule } = await loadEntries()
const { name } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const stubs = new Set(appEntries.map((e) => noopModule(e.module)))
// What a release bundle may hold of the library: the gates and the stubs they pick.
const allowed = (file) =>
  /^dist\/entries\/.+\.cjs$/.test(file) || stubs.has(file.match(/^dist\/(.+)\.c?js$/)?.[1])

const filesUnder = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))

const probe = join(app, 'metro-release-probe.js')
const manifest = join(app, 'package.json')
const original = readFileSync(manifest, 'utf8')
const problems = []

const restore = () => {
  writeFileSync(manifest, original)
  rmSync(probe, { force: true })
}

// The export runs async, in its own process group: a signal handler can't run during execFileSync.
let exporting
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    if (exporting) process.kill(-exporting.pid, 'SIGKILL')
    restore()
    process.exit(1)
  })

const run = (command, args) =>
  new Promise((done, fail) => {
    exporting = spawn(command, args, { cwd: app, stdio: 'inherit', detached: true })
    exporting.on('error', fail)
    exporting.on('exit', (code) => {
      exporting = undefined
      if (code === 0) done()
      else fail(new Error(`${command} ${args.join(' ')} exited with ${code}`))
    })
  })

try {
  const specifiers = appEntries.map((e) => (e.subpath ? `${name}/${e.subpath}` : name))
  writeFileSync(
    probe,
    `${specifiers.map((s, i) => `import * as e${i} from '${s}'`).join('\n')}\n` +
      `globalThis.probe = [${specifiers.map((_, i) => `e${i}`).join(', ')}]\n`,
  )
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), main: './metro-release-probe.js' }))

  for (const platform of platforms) {
    const out = join(app, 'dist', `metro-release-${platform}`)
    rmSync(out, { recursive: true, force: true })
    await run('npx', ['expo', 'export', '--platform', platform, '--output-dir', out, '--source-maps', '--no-bytecode', '--clear'])
    const files = filesUnder(out)
    const bundles = files.filter((f) => f.endsWith('.js'))
    const sources = files
      .filter((f) => f.endsWith('.map'))
      .flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).sources)
    const library = sources.filter((s) => /(^|\/)dist\//.test(s) && !s.includes('/node_modules/'))
    const bundled = library.map((s) => s.slice(s.lastIndexOf('dist/')))
    console.log(`\n${platform}: library modules in the bundle:\n  ${[...bundled].sort().join('\n  ')}`)
    if (!bundled.length)
      problems.push(`${platform}: found no library module in the source map, so nothing was checked`)
    for (const file of bundled) if (!allowed(file)) problems.push(`${platform}: bundled ${file}`)
    try {
      execFileSync('node', [join(root, 'dist/bin.js'), 'assert-absent', ...bundles], { stdio: 'inherit' })
    } catch {
      problems.push(`${platform}: assert-absent failed`)
    }
  }
} finally {
  restore()
}

if (problems.length) {
  console.error(`\n${problems.join('\n')}`)
  process.exit(1)
}
console.log(`\nMetro release bundles hold only gates and stubs (${platforms.join(', ')}).`)
