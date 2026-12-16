import { expect, test } from 'bun:test'

import pkg from '../../package.json'
import { appEntries, gateName, nodeEntries, noopModule } from '../entries'

// Metro release asserts "import" but not "production", so "import" must never pick real code.
test('an ESM entry gives its real build only to "development" bundlers outside React Native', () => {
  const exports = pkg.exports as unknown as Record<string, Record<string, string>>
  const esm = appEntries.filter((e) => e.esm)
  expect(esm.map((e) => e.subpath)).toEqual(['web', 'navigation', 'history-router', 'next-router', 'react-router', 'dials'])
  for (const entry of esm) {
    const map = exports[`./${entry.subpath}`]!
    expect(Object.keys(map)).toEqual(['types', 'react-native', 'production', 'development', 'default'])
    expect(map.default).toBe(`./dist/entries/${gateName(entry)}.cjs`)
    expect(map['react-native']).toBe(map.default!)
    expect(map.production).toBe(`./dist/${noopModule(entry.module)}.js`)
    expect(map.development).toBe(`./dist/${entry.module}.js`)
  }
})

test('any other app entry has only its types and a gate', () => {
  const exports = pkg.exports as unknown as Record<string, Record<string, string>>
  for (const entry of appEntries.filter((e) => !e.esm)) {
    const map = exports[entry.subpath ? `./${entry.subpath}` : '.']!
    expect(Object.keys(map)).toEqual(['types', 'default'])
    expect(map.default).toBe(`./dist/entries/${gateName(entry)}.cjs`)
  }
})

test('no subpath is both a Node entry and an app entry', () => {
  const app = new Set(appEntries.map((e) => e.subpath))
  expect(nodeEntries.filter((e) => app.has(e.subpath))).toEqual([])
})

test('the web router entries ship as ESM, so a Vite build can drop them', () => {
  for (const subpath of ['navigation', 'history-router', 'next-router', 'react-router'])
    expect(appEntries.find((e) => e.subpath === subpath)?.esm).toBeDefined()
})
