import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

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

  test('warns once and every tool throws a clear error when the API is missing', () => {
    const guard = requires('missing', () => false, 'the API')
    const first = guard({ 'x.one': { run: () => 'ok' } })
    const second = guard({ 'x.two': () => 'ok' })
    expect(() => run(first, 'x.one')).toThrow('x.one is not available here: needs the API')
    expect(() => run(second, 'x.two')).toThrow('x.two is not available here: needs the API')
    expect(warnings).toEqual(['agent-bridge: missing needs the API; its tools are off here'])
  })

  test('a check that throws counts as missing', () => {
    const tools = requires('throws', () => {
      throw new Error('no module')
    }, 'the module')({ 'x.one': () => 1 })
    expect(() => run(tools, 'x.one')).toThrow('x.one is not available here: needs the module')
  })

  test('an API that arrives later turns the tools on', () => {
    let here = false
    const tools = requires('later', () => here, 'the API')({ 'x.one': () => 'ok' })
    expect(() => run(tools, 'x.one')).toThrow('x.one is not available here')
    here = true
    expect(run(tools, 'x.one')).toBe('ok')
  })
})
