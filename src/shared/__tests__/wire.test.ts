import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parseAppMessage, parseDaemonMessage } from '../wire'

const DIR = join(import.meta.dir, '../../../protocol/fixtures')
const read = (file: string) => JSON.parse(readFileSync(join(DIR, file), 'utf8'))
const parsers = { app: parseAppMessage, daemon: parseDaemonMessage }
type Case = { name: string; message: unknown }

const kinds = readdirSync(DIR).filter((f) => f !== 'frames.json')
// result-image.json is an extra `result` case, not a message kind of its own.
const kindFiles = kinds.filter((f) => f !== 'result-image.json')

test('there is a fixture file for every message kind', () => {
  expect(kindFiles.sort()).toEqual(
    ['call', 'error', 'event', 'hello', 'listTools', 'result', 'toolsChanged', 'welcome'].map((k) => `${k}.json`),
  )
})

for (const file of kinds) {
  const fixture = read(file) as { from: 'app' | 'daemon'; type: string; valid: Case[]; invalid: Case[] }
  const parse = parsers[fixture.from]
  describe(file, () => {
    for (const c of fixture.valid)
      test(`accepts: ${c.name}`, () => {
        expect(parse(JSON.stringify(c.message)) as unknown).toEqual(c.message)
        expect((c.message as { type: string }).type).toBe(fixture.type)
      })
    for (const c of fixture.invalid)
      test(`rejects: ${c.name}`, () => {
        expect(() => parse(JSON.stringify(c.message))).toThrow('Invalid message')
      })
  })
}

describe('raw frames', () => {
  const frames = read('frames.json') as { invalid: string[]; unknown: string[] }
  for (const parse of Object.values(parsers)) {
    test(`${parse === parseAppMessage ? 'app' : 'daemon'} side`, () => {
      for (const frame of frames.invalid) expect(() => parse(frame)).toThrow('Invalid message')
      for (const frame of frames.unknown) expect(parse(frame)).toBeNull()
    })
  }
})
