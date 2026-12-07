// A NitroUI-shaped renderer: the minimal DevTools hook, no getFiberRoots, no
// DOM, host props translated by the host's screen adapter.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { prepareDevToolsHook } from '../../../nitro-ui/devtools-hook'
import { devToolsHook } from '../../commit-hook'
import type { Fiber } from '../../find-text-core'
import { type Host, setHost } from '../../host'
import { composite, host, RECT, tree, WINDOW } from '../../screen/__tests__/fake-tree'
import { diagTools } from '../../tools/diag'
import type { ToolFn } from '../../types'
import type { DiagFiber } from '../fiber'
import type { HookInfo } from '../hooks'
import type { Inspection } from '../inspect'
import type { TreeResult } from '../tree'

const scope = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: any }
const original = scope.__REACT_DEVTOOLS_GLOBAL_HOOK__

const named = (fiber: Fiber, name: string, extra: Partial<DiagFiber> = {}): Fiber =>
  Object.assign(fiber, { type: { [name]() {} }[name], ...extra })

// A production build: no _debugHookTypes.
const hooks = {
  memoizedState: 7,
  queue: {},
  next: { memoizedState: { current: 'r' }, queue: null, next: { memoizedState: ['m', []], queue: null, next: null } },
}

const label = Object.assign(host({ content: 'Pay now' }, null), { type: 'Text' })
const button = named(composite({ title: 'Pay now' }), 'PayButton', { memoizedState: hooks } as never)
const app = named(composite(), 'App')
const root = tree({ ...composite(), tag: 3 }, tree(app, tree(button, label)))

beforeAll(() => {
  delete scope.__REACT_DEVTOOLS_GLOBAL_HOOK__
  prepareDevToolsHook()
  devToolsHook()!.onCommitFiberRoot!(1, { current: root })
  setHost({
    platform: 'ios',
    runtime: 'nitroui',
    window: () => WINDOW,
    measure: () => RECT,
    reload() {},
    screen: {
      text: (f) => (f.memoizedProps as { content?: string }).content ?? null,
    },
  } satisfies Host)
})
afterAll(() => {
  setHost(undefined)
  scope.__REACT_DEVTOOLS_GLOBAL_HOOK__ = original
})

const call = <T>(name: string, ...args: unknown[]) =>
  ((diagTools()[name] as { run: ToolFn }).run(...args)) as T

describe('diag on a NitroUI-shaped tree', () => {
  test('lists the roots recorded from commits', () => {
    expect(call<TreeResult>('diag.tree').nodes.map((n) => n.name)).toEqual(['App', 'PayButton'])
    expect(call<TreeResult>('diag.tree', { hosts: true }).nodes.at(-1)).toMatchObject({ name: 'Text', depth: 2 })
  })

  test('inspects what the host adapter says is on screen, guessing hook kinds', () => {
    const found = call<Inspection>('diag.inspect', { target: 'Pay now' })
    expect(found).toMatchObject({ name: 'PayButton', props: { title: 'Pay now' } })
    expect(found.owners.map((o) => o.name)).toEqual(['App'])
    expect(found.hooks).toEqual([
      { kind: 'state', value: 7 },
      { kind: 'ref', value: 'r' },
      { kind: 'hook', value: ['m', []] },
    ] satisfies HookInfo[])
  })
})
