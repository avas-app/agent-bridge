// Writes what follows from src/entries.ts:
// - package.json's `main`, `types` and `exports` (committed),
// - with --gates, after tsup: dist/entries/*.cjs, which pick the real module or its stub.
// With --check, writes nothing and fails if package.json is stale.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { transform } from 'esbuild'

const root = resolve(import.meta.dirname, '..')

export async function loadEntries() {
  const { code } = await transform(readFileSync(join(root, 'src/entries.ts'), 'utf8'), { loader: 'ts', format: 'esm' })
  return import(`data:text/javascript,${encodeURIComponent(code)}`)
}

export function render(pkg, { appEntries, nodeEntries, noopModule, gateName }) {
  const exports = {}
  const key = (subpath) => (subpath ? `./${subpath}` : '.')
  for (const entry of appEntries) {
    const gate = `./dist/entries/${gateName(entry)}.cjs`
    exports[key(entry.subpath)] = {
      types: `./dist/${entry.module}.d.cts`,
      // Metro asserts "import" but never "production", so only "development" may pick the real ESM build.
      ...(entry.esm && {
        'react-native': gate,
        production: `./dist/${noopModule(entry.module)}.js`,
        development: `./dist/${entry.module}.js`,
      }),
      default: gate,
    }
  }
  for (const { subpath, module } of nodeEntries)
    exports[key(subpath)] = { types: `./dist/${module}.d.ts`, import: `./dist/${module}.js`, require: `./dist/${module}.cjs` }
  exports['./package.json'] = './package.json'
  const next = { ...pkg, main: exports['.'].default, types: exports['.'].types, exports }
  return `${JSON.stringify(next, null, 2)}\n`
}

export const renderGate = (entry, noopModule) => `'use strict'

${(entry.gateComment ?? [
  'Metro inlines NODE_ENV and drops the dead branch, so a release bundle',
  'never includes the bridge, the same way react/index.js works.',
])
  .map((line) => `// ${line}`)
  .join('\n')}
// Reading NODE_ENV throws where nothing defines it or \`process\`. A define leaves a plain string here.
// The value is used, so tree-shaking can't delete the read.
let unreadable = true
try {
  unreadable = process.env.NODE_ENV === null
} catch {}

if (unreadable) {
  module.exports = require('../${noopModule(entry.module)}.cjs')
} else if (process.env.NODE_ENV === 'production') {
  module.exports = require('../${noopModule(entry.module)}.cjs')
} else {
  module.exports = require('../${entry.module}.cjs')
}
`

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const entries = await loadEntries()
  const file = join(root, 'package.json')
  const current = readFileSync(file, 'utf8')
  const next = render(JSON.parse(current), entries)
  if (process.argv.includes('--check')) {
    if (current !== next) {
      console.error('package.json is stale: run `bun run generate`.')
      process.exit(1)
    }
    console.log('Generated entries are up to date.')
  } else {
    if (current !== next) writeFileSync(file, next)
    if (process.argv.includes('--gates')) {
      mkdirSync(join(root, 'dist/entries'), { recursive: true })
      for (const entry of entries.appEntries)
        writeFileSync(join(root, `dist/entries/${entries.gateName(entry)}.cjs`), renderGate(entry, entries.noopModule))
    }
  }
}
