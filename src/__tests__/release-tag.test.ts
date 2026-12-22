import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { notesFor, remoteCommit, versionOf } from '../../scripts/release-tag.mjs'

test('only npm release tags of this package have a version', () => {
  expect(versionOf('@avasapp/agent-bridge@0.10.0')).toBe('0.10.0')
  expect(versionOf('@avasapp/agent-bridge@0.8.0-beta.5')).toBe('0.8.0-beta.5')
  for (const tag of ['0.10.0', 'v0.10.0', '@avasapp/agent-bridge-nitro@0.1.0', '@avasapp/agent-bridge@1.0.0;ls', ''])
    expect(() => versionOf(tag)).toThrow('is not an')
})

test('release notes are that version alone', () => {
  const text = '# x\n\n## 0.10.0\n\n### New\n\n- a\n\n## 0.1.0\n\n- b\n'
  expect(notesFor(text, '0.10.0')).toBe('### New\n\n- a')
  expect(notesFor(text, '0.1.0')).toBe('- b')
  expect(notesFor(text.replaceAll('\n', '\r\n'), '0.10.0')).toBe('### New\n\n- a')
  expect(() => notesFor(text, '0.1')).toThrow('no "## 0.1" section')
})

test('the changelog has notes for the current version', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
  expect(notesFor(readFileSync('CHANGELOG.md', 'utf8'), version)).not.toBe('')
})

test('an annotated tag gives its commit, not the tag object', () => {
  const out = 'aaa\trefs/tags/0.9.0\nbbb\trefs/tags/0.10.0\nccc\trefs/tags/0.10.0^{}'
  expect(remoteCommit(out, '0.10.0')).toBe('ccc')
  expect(remoteCommit(out, '0.9.0')).toBe('aaa')
  expect(remoteCommit(out, '0.1.0')).toBeUndefined()
})
