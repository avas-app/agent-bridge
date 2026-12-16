import { expect, test } from 'bun:test'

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
