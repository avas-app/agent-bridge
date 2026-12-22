import { expect, test } from 'bun:test'

import { bunToRunOn, type HandoffEnv, leanNodeArgs, MIN_BUN, olderThan } from '../runtime-handoff'

// Unix PATHs, and the handoff never runs on Windows.
const unix = test.skipIf(process.platform === 'win32')

const base = (over: Partial<HandoffEnv> = {}): HandoffEnv => ({
  env: { PATH: '/usr/bin:/home/me/.bun/bin' },
  platform: 'linux',
  execArgv: [],
  isBun: false,
  hasExecve: true,
  isExecutable: (path) => path === '/home/me/.bun/bin/bun',
  ...over,
})

unix('finds bun on PATH', () => {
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

unix('skips empty PATH entries', () => {
  const seen: string[] = []
  bunToRunOn(base({ env: { PATH: ':/x:' }, isExecutable: (p) => (seen.push(p), false) }))
  expect(seen).toEqual(['/x/bun'])
})

unix('never runs a bun from a relative PATH entry or a package bin folder', () => {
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

unix('keeps Node when NODE_OPTIONS is set', () => {
  expect(bunToRunOn(base({ env: { PATH: '/home/me/.bun/bin', NODE_OPTIONS: '--require ./proxy.cjs' } }))).toBeNull()
  expect(bunToRunOn(base({ env: { PATH: '/home/me/.bun/bin', NODE_OPTIONS: ' ' } }))).toBe('/home/me/.bun/bin/bun')
})

test('compares Bun versions', () => {
  expect(olderThan('1.1.38', MIN_BUN)).toBe(true)
  expect(olderThan('1.2.0', MIN_BUN)).toBe(false)
  expect(olderThan('1.10.0', '1.2.0')).toBe(false)
  expect(olderThan('0.9', '1.2.0')).toBe(true)
})

test('trims the Node heap once, and leaves chosen flags alone', () => {
  expect(leanNodeArgs(base())).toEqual(['--max-semi-space-size=1'])
  expect(leanNodeArgs(base({ execArgv: ['--max-semi-space-size=1'] }))).toBeNull()
  expect(leanNodeArgs(base({ execArgv: ['--inspect'] }))).toBeNull()
  expect(leanNodeArgs(base({ env: { NODE_OPTIONS: '--max_semi_space_size=8' } }))).toBeNull()
  expect(leanNodeArgs(base({ env: { NODE_OPTIONS: '--require ./proxy.cjs' } }))).not.toBeNull()
  expect(leanNodeArgs(base({ env: { AGENT_BRIDGE_RUNTIME: 'node' } }))).not.toBeNull()
})

test('needs execve to trim the Node heap', () => {
  expect(leanNodeArgs(base({ hasExecve: false }))).toBeNull()
  expect(leanNodeArgs(base({ platform: 'win32' }))).toBeNull()
  expect(leanNodeArgs(base({ isBun: true }))).toBeNull()
})
