import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { ON_BRIDGE_START } from '../lifecycle'
import type { ToolFn, Tools } from '../types'
import { requires } from '../requires'

const run = (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

const warnings: string[] = []
const realWarn = console.warn
beforeEach(() => {
  warnings.length = 0
  console.warn = (message?: unknown) => void warnings.push(String(message))
})
afterEach(() => {
  console.warn = realWarn
})

describe('requires', () => {
  test('hands the tools back untouched when the API is there', () => {
    const tools = requires('present', () => true, 'the API')({
      'x.one': { run: () => 'ok' },
      'x.two': () => 'ok',
    })
    expect(run(tools, 'x.one')).toBe('ok')
    expect(run(tools, 'x.two')).toBe('ok')
    expect(warnings).toEqual([])
  })

  test('warns when the tools are built, once, and every tool throws a clear error', () => {
    const guard = requires('missing', () => false, 'the API')
    const first = guard({ 'x.one': { run: () => 'ok' } })
    expect(warnings).toEqual(['agent-bridge: missing needs the API; its tools are off here'])
    const second = guard({ 'x.two': () => 'ok' })
    expect(() => run(first, 'x.one')).toThrow('x.one is not available here: needs the API')
    expect(() => run(second, 'x.two')).toThrow('x.two is not available here: needs the API')
    expect(warnings).toHaveLength(1)
  })

  test('warns for each different thing an adapter needs', () => {
    requires('two', () => false, 'one API')({ 'x.one': () => 1 })
    requires('two', () => false, 'another API')({ 'x.two': () => 2 })
    expect(warnings).toHaveLength(2)
  })

  test('a check that throws counts as missing, and the warning says why', () => {
    const tools = requires('throws', () => {
      throw new Error('no module')
    }, 'the module')({ 'x.one': () => 1 })
    expect(() => run(tools, 'x.one')).toThrow('x.one is not available here: needs the module')
    expect(warnings).toEqual(['agent-bridge: throws needs the module; its tools are off here (no module)'])
  })

  test('leaves *.restore tools alone', () => {
    const restore = { run: () => ({ restored: false }) }
    const tools = requires('restores', () => false, 'the API')({ 'x.restore': restore })
    expect(tools['x.restore']).toBe(restore)
  })

  test("keeps a function tool's own properties", () => {
    const start = () => () => {}
    const tool = Object.assign(() => 'ok', { [ON_BRIDGE_START]: start })
    const tools = requires('props', () => true, 'the API')({ 'x.one': tool })
    expect((tools['x.one'] as unknown as { [ON_BRIDGE_START]: unknown })[ON_BRIDGE_START]).toBe(start)
  })

  test('an API that arrives later turns the tools on', () => {
    let here = false
    const tools = requires('later', () => here, 'the API')({ 'x.one': () => 'ok' })
    expect(() => run(tools, 'x.one')).toThrow('x.one is not available here')
    here = true
    expect(run(tools, 'x.one')).toBe('ok')
  })
})
