import { afterEach, describe, expect, test } from 'bun:test'

import { devToolsHook, installCommitHook, installRootTracking } from '../../commit-hook'
import { fiberRoots } from '../../find-text-core'
import { createScreen } from '..'
import { onCommit, settle } from '../settle'
import { composite, installHook, pressable, rnText, tree, WINDOW } from './fake-tree'

let remove = () => {}
afterEach(() => remove())

/** A hook like react-refresh's: it hears commits but cannot list roots. */
function bareHook(root: { current: unknown; pendingLanes?: number }) {
  const fake = installHook([root as never])
  delete (fake.hook as { getFiberRoots?: unknown }).getFiberRoots
  remove = fake.remove
  return fake
}

const screen = () =>
  createScreen({ roots: () => fiberRoots(devToolsHook()), window: () => WINDOW })

describe('roots without getFiberRoots', () => {
  test('snapshot and press find the roots recorded from commits', async () => {
    let presses = 0
    const root = { current: tree(composite(), pressable({ onPress: () => presses++ }, rnText('Add'))) }
    const fake = bareHook(root)
    installRootTracking()
    expect(screen().snapshot()).toEqual({ elements: [] })
    fake.commit()
    expect(screen().snapshot()).toMatchObject({ elements: [{ kind: 'button', text: 'Add' }] })
    await screen().press('Add')
    expect(presses).toBe(1)
    expect(fake.original).toHaveLength(1)
  })

  test('shares one wrapper with settle, which sees queued work on tracked roots', async () => {
    const root = { current: composite(), pendingLanes: 32 }
    const fake = bareHook(root)
    installRootTracking()
    const wrapper = fake.hook.onCommitFiberRoot
    const stop = onCommit(() => {})
    expect(fake.hook.onCommitFiberRoot).toBe(wrapper)
    stop()
    fake.commit()
    setTimeout(() => {
      root.pendingLanes = 0
      fake.commit()
    }, 20)
    expect((await settle()).ms).toBeGreaterThanOrEqual(18)
  })

  test('keeps roots across a handler chained over ours, and drops unmounted ones', () => {
    const root = { current: Object.assign(tree(composite(), composite()), { memoizedState: { element: {} as unknown } }) }
    const fake = bareHook(root)
    installRootTracking()
    fake.commit()
    const ours = fake.hook.onCommitFiberRoot
    fake.hook.onCommitFiberRoot = (...args) => ours(...args)
    installRootTracking()
    expect(fiberRoots(devToolsHook())).toEqual([root.current])
    root.current.memoizedState.element = null
    fake.commit()
    expect(fiberRoots(devToolsHook())).toEqual([])
  })

  test('adds no layers under a handler that chains to ours', () => {
    const fake = bareHook({ current: composite() })
    const state = installCommitHook()
    const ours = fake.hook.onCommitFiberRoot
    let theirs = 0
    const top = (...args: unknown[]) => {
      theirs++
      ours(...args)
    }
    fake.hook.onCommitFiberRoot = top
    let heard = 0
    state?.listeners.add(() => heard++)
    for (let i = 0; i < 3; i++) {
      expect(installCommitHook()).toBe(state)
      fake.commit()
    }
    expect(fake.hook.onCommitFiberRoot).toBe(top)
    expect(installCommitHook()).toBe(state)
    expect(fake.hook.onCommitFiberRoot).toBe(top)
    expect([state?.commits, heard, theirs, fake.original.length]).toEqual([3, 3, 3, 3])
  })

  test('re-attaches to a handler that replaced ours without chaining', () => {
    const fake = bareHook({ current: composite() })
    const state = installCommitHook()
    let theirs = 0
    fake.hook.onCommitFiberRoot = () => void theirs++
    expect(installCommitHook()).toBe(state)
    fake.commit()
    fake.commit()
    expect([state?.commits, theirs]).toEqual([2, 2])
  })

  test('drops a root that committed with nothing mounted', () => {
    const root = { current: tree(composite(), composite()) }
    const fake = bareHook(root)
    installRootTracking()
    fake.commit()
    expect(fiberRoots(devToolsHook())).toHaveLength(1)
    root.current.child = null
    fake.commit()
    expect(fiberRoots(devToolsHook())).toEqual([])
  })

  test('leaves a hook with getFiberRoots alone', () => {
    const fake = installHook([])
    remove = fake.remove
    const before = fake.hook.onCommitFiberRoot
    installRootTracking()
    expect(fake.hook.onCommitFiberRoot).toBe(before)
  })
})
