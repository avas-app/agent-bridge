import { expect, test } from 'bun:test'

import { bunToRunOn, type HandoffEnv, MIN_BUN, olderThan } from '../runtime-handoff'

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

test('never runs a bun from a relative PATH entry or a package bin folder', () => {
  const seen: string[] = []
  const found = bunToRunOn(
    base({
      env: { PATH: '.:bin:/repo/node_modules/.bin:/home/me/.bun/bin' },
      isExecutable: (p) => (seen.push(p), true),
    }),
  )
  expect(found).toBe('/home/me/.bun/bin/bun')
  expect(seen).toEqual(['/home/me/.bun/bin/bun'])
})

test('keeps Node when NODE_OPTIONS is set', () => {
  expect(bunToRunOn(base({ env: { PATH: '/home/me/.bun/bin', NODE_OPTIONS: '--require ./proxy.cjs' } }))).toBeNull()
  expect(bunToRunOn(base({ env: { PATH: '/home/me/.bun/bin', NODE_OPTIONS: ' ' } }))).toBe('/home/me/.bun/bin/bun')
})

test('compares Bun versions', () => {
  expect(olderThan('1.1.38', MIN_BUN)).toBe(true)
  expect(olderThan('1.2.0', MIN_BUN)).toBe(false)
  expect(olderThan('1.10.0', '1.2.0')).toBe(false)
  expect(olderThan('0.9', '1.2.0')).toBe(true)
})
