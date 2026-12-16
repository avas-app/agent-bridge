// A NitroUI-shaped renderer: the minimal DevTools hook, no getFiberRoots, no
// DOM, host props translated by the host's screen adapter.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { prepareDevToolsHook } from '../../../hosts/nitro-ui/devtools-hook'
import { devToolsHook } from '../../commit-hook'
import type { Fiber } from '../../find-text-core'
import { type Host, setHost } from '../../host'
import { composite, host, RECT, tree, WINDOW } from '../../screen/__tests__/fake-tree'
import { diagTools } from '../../tools/diag'
import type { ToolFn } from '../../types'
import type { DiagFiber } from '../fiber'
import type { HookInfo } from '../hooks'
import type { Inspection } from '../inspect'
import type { RenderSummary } from '../renders'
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

  test('records renders without timing, and cannot check a time budget there', () => {
    // Two commits as a build with no profiler timer leaves them: PayButton re-renders, App does not.
    const { type } = named(composite(), 'PayButton')
    const commit = () => {
      const was = Object.assign(composite({ title: 'Pay now' }), { type }) as DiagFiber
      const now = Object.assign(composite({ title: 'Paid' }), {
        type,
        flags: 1,
        alternate: was,
      })
      const oldApp = tree(named(composite(), 'App'), was as unknown as Fiber)
      const newApp = Object.assign(tree(named(composite(), 'App'), now), { alternate: oldApp })
      const current = Object.assign(tree({ ...composite(), tag: 3 }, newApp), {
        alternate: tree({ ...composite(), tag: 3 }, oldApp),
      })
      devToolsHook()!.onCommitFiberRoot!(1, { current })
    }
    call('diag.renders.start')
    commit()
    commit()
    const summary = call<RenderSummary>('diag.renders.stop')
    expect(summary).toMatchObject({ commits: 2, renders: 2, timing: false, truncated: false })
    expect(summary.components).toEqual([{ name: 'PayButton', renders: 2, reasons: { props: 2 } }])
    expect(summary.slowest[0]).not.toHaveProperty('ms')
    call('diag.renders.start')
    commit()
    expect(() => call('diag.renders.stop', { budget: { maxCommitMs: 16 } })).toThrow('no render timing')
  })
})
