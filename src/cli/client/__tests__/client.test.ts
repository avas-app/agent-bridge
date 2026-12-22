import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import WebSocket from 'ws'

import { cdpTransport } from '../../../core/transports/cdp-transport'
import { createLogCapture } from '../../../core/logs'
import { createRegistry } from '../../../core/registry'
import type { Tools } from '../../../core/types'
import {
  type CallMessage,
  type DeviceInfo,
  PLUGIN_NAME,
  PROTOCOL_VERSION,
} from '../../../shared/protocol'
import { createActivityHook, withActivityHook } from '../activity-hook'
import { AgentBridgeCallError, connect } from '../index'
import { openConnection } from '../open'
import { startFakeMetro } from './fake-metro'

const tools: Tools = {
  'demo.echo': (...args: unknown[]) => args,
  'demo.later': async (ms: number) => {
    await new Promise((r) => setTimeout(r, ms))
    return 'done'
  },
  'screen.waitFor': async (_t: string, options: { timeoutMs: number }) => {
    await new Promise((r) => setTimeout(r, 1200))
    return options.timeoutMs
  },
  'demo.fail': () => {
    throw new Error('it broke')
  },
}

function appContext(name: string, deviceId: string) {
  const registry = createRegistry(() => tools)
  const info = (): DeviceInfo => ({
    deviceId,
    name,
    platform: 'ios',
    protocol: PROTOCOL_VERSION,
    tools: registry.list(),
  })
  return {
    info,
    dispatch: (call: CallMessage) => registry.dispatch(call, deviceId),
  }
}

/** An app connected to Expo's broadcast socket, answering like expoTransport. */
async function fakeExpoApp(metro: string, name: string, deviceId: string) {
  const context = appContext(name, deviceId)
  const ws = new WebSocket(`ws://${metro}/expo-dev-plugins/broadcast`)
  await new Promise((r) => ws.once('open', r))
  const send = (method: string, payload: unknown) =>
    ws.send(
      JSON.stringify({
        messageKey: { pluginName: PLUGIN_NAME, method },
        payload,
      }),
    )
  ws.on('message', async (data) => {
    const { messageKey, payload } = JSON.parse(String(data))
    if (messageKey.pluginName !== PLUGIN_NAME) return
    if (messageKey.method === 'hello') send('hello:reply', context.info())
    if (
      messageKey.method === 'call' &&
      (!payload.to || payload.to === deviceId)
    ) {
      send('result', await context.dispatch(payload))
    }
  })
  return ws
}

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

describe('CDP transport', () => {
  test('calls tools, including async ones and non-ASCII payloads', async () => {
    const metro = await startFakeMetro({
      hostUri: (port) => `fakehost:${port}`,
      acceptOrigin: (port) => `http://fakehost:${port}`,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )

    const bridge = await connect({ metro: metro.metro, transport: 'cdp' })
    cleanups.push(bridge.close)
    expect(bridge.transport).toBe('cdp')

    const car = String.fromCodePoint(0x1f697)
    expect(await bridge.call('demo.echo', `Ride ${car}`, { n: 1 })).toEqual([
      `Ride ${car}`,
      { n: 1 },
    ])
    expect(await bridge.call('demo.later', 20)).toBe('done')
    await expect(bridge.call('demo.fail')).rejects.toBeInstanceOf(
      AgentBridgeCallError,
    )
  })

  test('a one-off call runs the on-activity command, also when the call fails', async () => {
    const metro = await startFakeMetro({
      hostUri: (port) => `fakehost:${port}`,
      acceptOrigin: (port) => `http://fakehost:${port}`,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )
    const dir = mkdtempSync(join(tmpdir(), 'ab-hook-'))
    cleanups.push(() => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Windows keeps a folder locked while a command still runs in it.
      }
    })
    const bridge = withActivityHook(
      await connect({ metro: metro.metro, transport: 'cdp' }),
      createActivityHook({ command: 'touch ran', cwd: dir, report: () => {} }),
    )
    cleanups.push(bridge.close)
    await expect(bridge.call('demo.fail')).rejects.toThrow('it broke')
    for (let i = 0; i < 100 && !existsSync(join(dir, 'ran')); i++)
      await new Promise((r) => setTimeout(r, 20))
    expect(existsSync(join(dir, 'ran'))).toBe(true)
  })

  test('timed returns the errors the reply carried, escaped for Hermes', async () => {
    const metro = await startFakeMetro({
      acceptOrigin: (port) => `http://localhost:${port}`,
    })
    const capture = createLogCapture()
    const registry = createRegistry(
      () => ({
        'app.logError': (message: string) =>
          capture.record('error', [message]),
        'app.fail': () => {
          capture.record('error', ['before failing'])
          throw new Error('failed')
        },
      }),
      capture,
    )
    const context = appContext('Fake Phone', 'dev-cdp')
    cleanups.push(
      metro.close,
      cdpTransport().start({
        info: context.info,
        dispatch: (call) => registry.dispatch(call, 'dev-cdp'),
      }),
    )
    const bridge = await connect({ metro: metro.metro, transport: 'cdp' })
    cleanups.push(bridge.close)

    const car = String.fromCodePoint(0x1f697)
    const { logs } = await bridge.timed('app.logError', `no ${car}`)
    expect(logs).toMatchObject([
      { level: 'error', message: `no ${car}`, during: 'app.logError' },
    ])
    const failure = await bridge.call('app.fail').catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(AgentBridgeCallError)
    expect((failure as AgentBridgeCallError).logs).toMatchObject([
      { message: 'before failing' },
    ])
  })

  test('explains a dropped socket in terms of the Origin it sent', async () => {
    const metro = await startFakeMetro({
      hostUri: (port) => `fakehost:${port}`,
      acceptOrigin: () => 'http://somewhere-else:1',
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )
    await expect(
      connect({ metro: metro.metro, transport: 'cdp' }),
    ).rejects.toThrow('Origin sent: http://fakehost:')
  })

  test('says so when the debugger cannot run code, instead of blaming the app', async () => {
    const metro = await startFakeMetro({
      acceptOrigin: (port) => `http://localhost:${port}`,
      noEvaluate: true,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )
    const failure = connect({ metro: metro.metro, transport: 'cdp' })
    await expect(failure).rejects.toThrow("can't run code")
    await expect(failure).rejects.toThrow('--transport expo')
  })

  test('a call that times out while the debugger is busy fails, not crashes', async () => {
    const metro = await startFakeMetro({
      acceptOrigin: (port) => `http://localhost:${port}`,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )
    const bridge = await connect({
      metro: metro.metro,
      transport: 'cdp',
      timeoutMs: 50,
    })
    cleanups.push(bridge.close)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    cleanups.push(() => process.off('unhandledRejection', onUnhandled))

    // Hermes answers Runtime.evaluate only once the JS thread is free, so
    // the reply's timeout can fire while the evaluate is still pending.
    metro.live.evaluateDelayMs = 150
    await expect(bridge.call('demo.echo', 1)).rejects.toThrow(
      'No reply to "demo.echo" within 50 ms',
    )
    await new Promise((r) => setTimeout(r, 200))
    expect(unhandled).toEqual([])
  })

  test('a call times out when the debugger never answers, as after a reload', async () => {
    const metro = await startFakeMetro({
      acceptOrigin: (port) => `http://localhost:${port}`,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )
    const bridge = await connect({
      metro: metro.metro,
      transport: 'cdp',
      timeoutMs: 50,
    })
    cleanups.push(bridge.close)
    metro.live.hangCommands = true
    const outcome = await Promise.race([
      bridge.call('demo.echo', 1).then(
        () => 'answered',
        (error: Error) => error.message,
      ),
      new Promise((r) => setTimeout(() => r('still waiting'), 1000)),
    ])
    expect(outcome).toBe('No reply to "demo.echo" within 50 ms')
  })

  test('auto falls back to CDP when Metro has no Expo socket', async () => {
    const metro = await startFakeMetro({
      acceptOrigin: (port) => `http://localhost:${port}`,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start(appContext('Fake Phone', 'dev-cdp')),
    )
    const bridge = await connect({ metro: metro.metro })
    cleanups.push(bridge.close)
    expect(bridge.transport).toBe('cdp')
    expect(await bridge.call('demo.echo', 1)).toEqual([1])
  })
})

describe('a timeoutMs argument stretches the call timeout', () => {
  test('connect() waits for a tool that was told to wait longer', async () => {
    const metro = await startFakeMetro({ expo: true })
    cleanups.push(metro.close)
    cleanups.push(await fakeExpoApp(metro.metro, 'Fake', 'dev-1').then((ws) => () => ws.close()))
    const bridge = await connect({ metro: metro.metro, transport: 'expo', timeoutMs: 1000 })
    cleanups.push(bridge.close)
    await expect(bridge.call('demo.later', 1200)).rejects.toThrow('within 1000 ms')
    expect(await bridge.call('screen.waitFor', 'x', { timeoutMs: 1300 })).toBe(1300)
  }, 10_000)
})

describe('opening a connection never hangs', () => {
  const started = async (options: Parameters<typeof startFakeMetro>[0]) => {
    const metro = await startFakeMetro(options)
    cleanups.push(metro.close)
    return metro
  }

  test('Metro accepts TCP but never answers /json/list', async () => {
    const metro = await started({})
    metro.live.hangList = true
    const t0 = Date.now()
    await expect(
      openConnection({ metro: metro.metro, transport: 'cdp', timeoutMs: 300 }),
    ).rejects.toThrow('Timed out after 300 ms')
    expect(Date.now() - t0).toBeLessThan(2000)
  }, 5000)

  test('Metro never completes the websocket upgrade (Expo and CDP)', async () => {
    const metro = await started({ expo: true })
    metro.live.hangUpgrade = true
    for (const transport of ['auto', 'expo', 'cdp'] as const) {
      await expect(
        openConnection({ metro: metro.metro, transport, timeoutMs: 300 }),
      ).rejects.toThrow(/Timed out after 300 ms|Could not open|closed/)
    }
  }, 5000)

  test('an abort stops the attempt', async () => {
    const metro = await started({ expo: true })
    metro.live.hangUpgrade = true
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 100)
    await expect(
      openConnection({ metro: metro.metro, signal: abort.signal }),
    ).rejects.toThrow('aborted')
  }, 5000)

  test('the inspector never answers Runtime.enable', async () => {
    const metro = await started({})
    metro.live.hangCommands = true
    await expect(
      openConnection({ metro: metro.metro, transport: 'cdp', timeoutMs: 300 }),
    ).rejects.toThrow('Timed out after 300 ms')
  }, 5000)
})

describe('Expo transport', () => {
  test('addresses one device when several share the socket', async () => {
    const metro = await startFakeMetro({ expo: true })
    cleanups.push(metro.close)
    const a = await fakeExpoApp(metro.metro, 'Phone A', 'dev-a')
    const b = await fakeExpoApp(metro.metro, 'Phone B', 'dev-b')
    cleanups.push(
      () => a.close(),
      () => b.close(),
    )

    await expect(
      connect({ metro: metro.metro, transport: 'expo' }),
    ).rejects.toThrow('2 apps are connected')

    const bridge = await connect({
      metro: metro.metro,
      transport: 'expo',
      device: 'Phone B',
    })
    cleanups.push(bridge.close)
    expect(bridge.device.deviceId).toBe('dev-b')
    const { value, appMs, logs } = await bridge.timed('demo.echo', 'hi')
    expect(value).toEqual(['hi'])
    expect(logs).toEqual([])
    expect(appMs).toBeGreaterThanOrEqual(0)
    await expect(bridge.call('demo.fail')).rejects.toThrow(
      'demo.fail: it broke',
    )
  })
})
