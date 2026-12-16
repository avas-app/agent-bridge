import commonjs from '@rollup/plugin-commonjs'
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { rollup } from 'rollup'

import { renderGate } from '../../scripts/generate-entries.mjs'
import { appEntries, noopModule } from '../entries'

const gate = renderGate(appEntries[0]!, noopModule)
const noop = '../core/noop.cjs'
const real = '../core/index.cjs'

/** Runs the gate as a CommonJS module and returns what it exports. */
function load(code: string, process: unknown): unknown {
  const module = { exports: undefined as unknown }
  new Function('module', 'require', 'process', code)(module, (id: string) => id, process)
  return module.exports
}

/** What a bundler with a define does: the value replaces the expression, and no `process` exists. */
const inlined = (value: string) => gate.replaceAll('process.env.NODE_ENV', JSON.stringify(value))

test('a gate picks by NODE_ENV', () => {
  expect(load(gate, { env: { NODE_ENV: 'production' } })).toBe(noop)
  expect(load(gate, { env: { NODE_ENV: 'development' } })).toBe(real)
})

test('a gate keeps the bridge out when nothing defines NODE_ENV or process', () => {
  expect(load(gate, undefined)).toBe(noop)
})

test('a gate follows an inlined NODE_ENV on a page with no process', () => {
  expect(load(inlined('development'), undefined)).toBe(real)
  expect(load(inlined('production'), undefined)).toBe(noop)
})

/** Runs code where `process` is not declared at all, unlike `load`, where it is an undefined parameter. */
function loadWithoutProcess(code: string): unknown {
  const context = { module: { exports: undefined as unknown }, require: (id: string) => id }
  runInNewContext(code, context)
  return context.module.exports
}

test('a gate keeps the bridge out where process is undeclared', () => {
  expect(loadWithoutProcess(gate)).toBe(noop)
})

test('a gate survives Rollup smallest tree-shaking with nothing replaced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-'))
  try {
    mkdirSync(join(dir, 'entries'))
    mkdirSync(join(dir, 'core'))
    writeFileSync(join(dir, 'entries/gate.cjs'), gate)
    writeFileSync(join(dir, 'core/noop.cjs'), "module.exports = { is: 'noop' }")
    writeFileSync(join(dir, 'core/index.cjs'), "module.exports = { is: 'real' }")
    const build = await rollup({ input: join(dir, 'entries/gate.cjs'), treeshake: 'smallest', plugins: [commonjs()] })
    const { output } = await build.generate({ format: 'cjs' })
    const module = { exports: {} as { is?: string } }
    runInNewContext(output[0].code, { module, exports: module.exports })
    expect(module.exports.is).toBe('noop')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
