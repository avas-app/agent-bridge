import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { resetRequires } from '../../../core/requires'
import { restoreTools } from '../../../core/tools/restore'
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
  resetRequires()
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
  test('building it warns once per missing API and those tools throw a clear error', () => {
    const tools = deviceTools()
    deviceTools()
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toStartWith("agent-bridge: device needs React Native's Linking; its tools are off here (")
    expect(warnings[1]).toStartWith("agent-bridge: device needs React Native's AppState; its tools are off here (")
    expect(() => run(tools, 'device.openUrl', 'myapp://x')).toThrow(
      "device.openUrl is not available here: needs React Native's Linking",
    )
    expect(() => run(tools, 'device.appState', 'background')).toThrow('device.appState is not available here')
    expect(warnings).toHaveLength(2)
  })

  test('device.offline needs no React Native without NetInfo', () => {
    const tools = deviceTools()
    expect(run(tools, 'device.offline', true)).toEqual({ offline: true })
    expect(run(tools, 'device.restore')).toMatchObject({ restored: true })
  })

  test('device.offline with NetInfo needs the event emitter', () => {
    const tools = deviceTools({ NetInfo: {} })
    expect(() => run(tools, 'device.offline', true)).toThrow(
      "device.offline is not available here: needs React Native's DeviceEventEmitter",
    )
  })

  test('a faked clock can be undone with device.restore and bridge.restore', async () => {
    const RealDate = globalThis.Date
    const tools = deviceTools({ time: true })
    run(tools, 'device.setTime', '2030-01-01T00:00:00Z')
    expect(run(tools, 'device.restore')).toMatchObject({ restored: true })
    expect(globalThis.Date).toBe(RealDate)
    run(tools, 'device.setTime', '2030-01-01T00:00:00Z')
    const result = (await run(restoreTools(() => tools), 'bridge.restore')) as Record<string, object>
    expect(result['device.restore']).toMatchObject({ restored: true })
    expect(globalThis.Date).toBe(RealDate)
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
