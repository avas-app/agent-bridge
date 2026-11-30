import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const fixture = join(import.meta.dir, 'compiler-fixture.ts')

function render(body: string) {
  const source = `import { useState } from 'react'
import { dial } from 'dials'
export function Probe({ n }) {
  const [x] = useState('x')
${body}
  return x + n + ':' + size + ':' + mode
}`
  const run = Bun.spawnSync(['bun', fixture, source], { cwd: join(import.meta.dir, '../../..') })
  const out = run.stdout.toString()
  if (!out) throw new Error(run.stderr.toString())
  return JSON.parse(out) as { ok: boolean; compiled: boolean; texts: string[]; error?: string }
}

describe('dials under the React Compiler', () => {
  test('dial.use* calls keep their hooks on re-render and follow dial.set', () => {
    const res = render(`  const mode = dial.useEnum('probe.mode', 'a', ['a', 'b'])
  const size = dial.useNumber('probe.size', 12)`)
    expect(res.compiled).toBe(true)
    expect(res.error).toBeUndefined()
    expect(res.texts).toEqual(['x1:12:a', 'x2:12:a', 'x2:12:b'])
  }, 20000)

  test('the short dial.* names lose their hooks once memoised (#118)', () => {
    const res = render(`  const mode = dial.enum('probe.mode', 'a', ['a', 'b'])
  const size = dial.number('probe.size', 12)`)
    expect(res.error).toContain('Rendered fewer hooks than expected')
  }, 20000)
})
