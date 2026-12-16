import { describe, expect, mock, test } from 'bun:test'

import { startBridge } from '../core'
import { ON_BRIDGE_START } from '../lifecycle'
import type { Tools } from '../types'

const host = { platform: 'test', runtime: 'test' } as never
const hooked = (hook: () => () => void) => ({ run: () => 1, [ON_BRIDGE_START]: hook })

describe('tool start hooks', () => {
  test('startBridge runs a hook on start, once per hook, and its stop on stop', () => {
    const stop = mock()
    const hook = mock(() => stop)
    const tools: Tools = { a: hooked(hook), b: hooked(hook), plain: () => 1 }
    const stopBridge = startBridge({ tools: () => tools, transports: [], host })
    expect(hook).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
    stopBridge()
    stopBridge()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  test('a failing hook or stop is warned about and does not stop the others', () => {
    const original = console.warn
    const warn = mock()
    console.warn = warn
    try {
      const stop = mock()
      const bad = () => {
        throw new Error('no')
      }
      const badStop = () => () => bad()
      startBridge({ tools: { a: hooked(bad), b: hooked(badStop), c: hooked(() => stop) }, transports: [], host })()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      console.warn = original
    }
  })
})
