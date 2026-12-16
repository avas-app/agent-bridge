import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import type { ToolFn, Tools } from '../../../core/types'
import { networkState, resetNetworkState } from '../../network/state'
import { deviceTools } from '..'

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
  resetNetworkState()
})

/** react-native-web's exports, as far as the device areas read them. */
function webRN() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  return {
    Linking: { getInitialURL: () => Promise.resolve(null) },
    AppState: { currentState: 'active' },
    DeviceEventEmitter: {
      emit: (event: string, payload: unknown) => {
        for (const listener of listeners.get(event) ?? []) listener(payload)
      },
      addListener: (event: string, listener: (payload: unknown) => void) => {
        ;(listeners.get(event) ?? listeners.set(event, new Set()).get(event)!).add(listener)
        return { remove: () => listeners.get(event)?.delete(listener) }
      },
      listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    },
    Platform: { OS: 'web' },
  }
}

describe('device on a plain web page (no react-native module)', () => {
  test('loading it warns once and every tool throws a clear error', () => {
    const tools = deviceTools()
    expect(() => run(tools, 'device.offline', true)).toThrow(
      "device.offline is not available here: needs React Native's DeviceEventEmitter",
    )
    expect(() => run(tools, 'device.openUrl', 'myapp://x')).toThrow(
      "device.openUrl is not available here: needs React Native's Linking",
    )
    expect(() => run(tools, 'device.appState', 'background')).toThrow('device.appState is not available here')
    // A tools object rebuilt later does not warn again.
    expect(() => run(deviceTools(), 'device.restore')).toThrow('device.restore is not available here')
    expect(warnings).toEqual([
      "agent-bridge: device needs React Native's DeviceEventEmitter; its tools are off here",
    ])
  })
})

describe('device where react-native-web provides the APIs', () => {
  test('the areas that only need AppState, Linking and the emitter still work', async () => {
    const tools = deviceTools({ reactNative: webRN() as never })
    expect(run(tools, 'device.appState', 'background')).toEqual({ state: 'background', previous: 'active' })
    expect(await run(tools, 'device.openUrl', 'myapp://orders/5')).toMatchObject({
      url: 'myapp://orders/5',
    })
    expect(run(tools, 'device.offline', true)).toEqual({ offline: true })
    expect(networkState().deviceOffline).toBe(true)
    expect(run(tools, 'device.restore')).toMatchObject({ restored: true })
    expect(warnings).toEqual([])
  })
})
