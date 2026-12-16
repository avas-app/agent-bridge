import { expect, test } from 'bun:test'

import pkg from '../../package.json'
import { appEntries } from '../entries'

// Metro release asserts "import" but not "production", so "import" must never pick real code.
test('an ESM entry gives its real build only to "development" bundlers outside React Native', () => {
  const exports = pkg.exports as unknown as Record<string, Record<string, string>>
  for (const entry of appEntries.filter((e) => e.esm)) {
    const map = exports[`./${entry.subpath}`]!
    expect(Object.keys(map)).toEqual(['types', 'react-native', 'production', 'development', 'default'])
    expect(map['react-native']).toBe(map.default!)
    expect(map.development).toBe(`./dist/${entry.module}.js`)
  }
})
