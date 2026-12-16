// Checks every dist/entries/*.cjs gate after a build:
// - both branches point at files that exist,
// - the production stub requires nothing and never contains the runtime marker,
// - the stub exports every value the real module exports (so a release build
//   can't crash on a missing export), apart from RUNTIME_MARKER itself.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { build } from 'esbuild'

import { loadsModule } from './esm-loads.mjs'

const MARKER = '@avasapp/agent-bridge/runtime'
const DIALS_MARKER = '@avasapp/agent-bridge/dials'
const require = createRequire(import.meta.url)
const problems = []

const exportNames = (cjsText) => {
  const block = cjsText.match(/__export\(\w+, \{([\s\S]*?)\}\);/)
  return block ? [...block[1].matchAll(/(\w+): \(\) =>/g)].map((m) => m[1]) : []
}

for (const gate of readdirSync('dist/entries')) {
  const text = readFileSync(`dist/entries/${gate}`, 'utf8')
  const [noop, real] = [
    ...new Set([...text.matchAll(/require\('\.\.\/([^']+)'\)/g)].map((m) => `dist/${m[1]}`)),
  ]
  if (!noop || !real) {
    problems.push(
      `${gate}: expected a production branch and a development branch`,
    )
    continue
  }
  for (const file of [noop, real])
    if (!existsSync(file)) problems.push(`${gate}: ${file} is missing`)
  if (!existsSync(noop) || !existsSync(real)) continue

  const noopText = readFileSync(noop, 'utf8')
  if (noopText.includes('require('))
    problems.push(`${gate}: ${noop} requires another module`)
  for (const marker of [MARKER, DIALS_MARKER])
    if (noopText.includes(marker))
      problems.push(`${gate}: ${noop} contains the marker ${marker}`)

  const stub = require(`../${noop}`)
  for (const name of exportNames(readFileSync(real, 'utf8'))) {
    if (name !== 'RUNTIME_MARKER' && name !== 'DIALS_MARKER' && !(name in stub))
      problems.push(`${gate}: stub is missing export "${name}"`)
  }
}

// The web and dom entries also ship as ESM, picked by the "production" and "development" export conditions.
const esmExports = (text) => {
  const block = text.match(/export \{([\s\S]*?)\};?\s*$/)
  return block ? block[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : []
}
for (const [name, dir, use] of [
  ['web', 'dist/hosts/web', 'startAgentBridge()'],
  ['dom', 'dist/dom', "exposeFrame({ allowedOrigins: [] }); registerFrame(document.body, { name: 'a' }); createDom()"],
]) {
  const [noopEsm, realEsm] = [`${dir}/noop.js`, `${dir}/index.js`]
  if (!existsSync(noopEsm) || !existsSync(realEsm)) {
    problems.push(`${name}: ${existsSync(noopEsm) ? realEsm : noopEsm} is missing`)
    continue
  }
  const noopText = readFileSync(noopEsm, 'utf8')
  if (loadsModule(noopText)) problems.push(`${name}: ${noopEsm} imports another module`)
  for (const marker of [MARKER, DIALS_MARKER])
    if (noopText.includes(marker)) problems.push(`${name}: ${noopEsm} contains the marker ${marker}`)
  const stubNames = esmExports(noopText)
  for (const exported of esmExports(readFileSync(realEsm, 'utf8')))
    if (exported !== 'RUNTIME_MARKER' && !stubNames.includes(exported))
      problems.push(`${name}: ${noopEsm} is missing export "${exported}"`)

  // A page's bundler tree-shakes the ESM entry; the marker must survive that, or assert-absent passes on a dev bundle.
  // One use at a time: any of them alone has to keep it.
  for (const call of use.split('; ')) {
    const imported = call.slice(0, call.indexOf('('))
    const pageBundle = await build({
      stdin: { contents: `import { ${imported} } from './${realEsm}'; ${call}`, resolveDir: process.cwd() },
      bundle: true,
      minify: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      external: ['react'],
      logLevel: 'silent',
    })
    if (!pageBundle.outputFiles[0].text.includes(MARKER))
      problems.push(`a minified page bundle of ${imported} from ${realEsm} lost the runtime marker; assert-absent would pass on it`)
  }
}

if (!readFileSync('dist/core/index.cjs', 'utf8').includes(MARKER)) {
  problems.push(
    'dist/core/index.cjs lost the runtime marker; assert-absent would pass on anything',
  )
}

// A page's bundler tree-shakes the ESM entry; the marker must survive that, or assert-absent passes on a dev bundle.
const pageBundle = await build({
  stdin: { contents: "import { startAgentBridge } from './dist/hosts/web/index.js'; startAgentBridge()", resolveDir: process.cwd() },
  bundle: true,
  minify: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  external: ['react'],
  logLevel: 'silent',
})
if (!pageBundle.outputFiles[0].text.includes(MARKER))
  problems.push('a minified page bundle of dist/hosts/web/index.js lost the runtime marker; assert-absent would pass on it')

if (!readFileSync('dist/dials/index.cjs', 'utf8').includes(DIALS_MARKER)) {
  problems.push(
    'dist/dials/index.cjs lost the dials marker; assert-absent would pass on a bundle with dials',
  )
}

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`Entry gates OK (${readdirSync('dist/entries').length}).`)
