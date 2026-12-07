import { expect, test } from 'bun:test'

import { bunToRunOn, type HandoffEnv } from '../runtime-handoff'

const base = (over: Partial<HandoffEnv> = {}): HandoffEnv => ({
  env: { PATH: '/usr/bin:/home/me/.bun/bin' },
  platform: 'linux',
  execArgv: [],
  isBun: false,
  hasExecve: true,
  isExecutable: (path) => path === '/home/me/.bun/bin/bun',
  ...over,
})

test('finds bun on PATH', () => {
  expect(bunToRunOn(base())).toBe('/home/me/.bun/bin/bun')
})

test('stays on Node when AGENT_BRIDGE_RUNTIME=node', () => {
  expect(bunToRunOn(base({ env: { PATH: '/home/me/.bun/bin', AGENT_BRIDGE_RUNTIME: 'node' } }))).toBeNull()
})

test('stays on Node without bun, execve, or on Windows', () => {
  expect(bunToRunOn(base({ isExecutable: () => false }))).toBeNull()
  expect(bunToRunOn(base({ env: {} }))).toBeNull()
  expect(bunToRunOn(base({ hasExecve: false }))).toBeNull()
  expect(bunToRunOn(base({ platform: 'win32' }))).toBeNull()
})

test('never hands off from Bun itself', () => {
  expect(bunToRunOn(base({ isBun: true }))).toBeNull()
})

test('keeps Node when it was started with Node flags', () => {
  expect(bunToRunOn(base({ execArgv: ['--inspect'] }))).toBeNull()
})

test('skips empty PATH entries', () => {
  const seen: string[] = []
  bunToRunOn(base({ env: { PATH: ':/x:' }, isExecutable: (p) => (seen.push(p), false) }))
  expect(seen).toEqual(['/x/bun'])
})
