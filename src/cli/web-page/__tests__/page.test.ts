import { expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DeviceInfo } from '../../../shared/protocol'
import { chromeArgs, findChrome, launchBrowser, type LaunchBrowser } from '../browser'
import { openPage, pageOrigin, withPage } from '../page'

const URL = 'http://localhost:5301/plants'

const app = (deviceId: string, extra: Partial<DeviceInfo> = {}): DeviceInfo => ({
  deviceId,
  installId: `i-${deviceId}`,
  name: 'web',
  platform: 'web',
  runtime: 'web',
  origin: 'http://localhost:5301',
  protocol: 1,
  tools: [],
  ...extra,
})

/** A launcher that records, and the daemon apps that appear once it has run. */
function fake(appears: DeviceInfo[], before: DeviceInfo[] = []) {
  const state = { launched: [] as string[], closed: 0 }
  const launch: LaunchBrowser = async (url) => {
    state.launched.push(url)
    return { close: async () => void state.closed++ }
  }
  const apps = async () => (state.launched.length ? [...before, ...appears] : before)
  return { state, options: { launch, apps, pollMs: 5 } }
}

test('closes the browser after a run', async () => {
  const { state, options } = fake([app('new')])
  expect(await withPage(URL, options, async (found) => found.deviceId)).toBe('new')
  expect(state).toEqual({ launched: [URL], closed: 1 })
})

test('closes the browser when the run fails', async () => {
  const { state, options } = fake([app('new')])
  const run = withPage(URL, options, async () => {
    throw new Error('expected "Saved" on screen')
  })
  await expect(run).rejects.toThrow('expected "Saved"')
  expect(state.closed).toBe(1)
})

test('a page that never checks in times out naming the URL, and the browser is closed', async () => {
  const { state, options } = fake([app('other', { origin: 'http://localhost:9999' })])
  const run = withPage(URL, { ...options, timeoutMs: 30 }, async () => {})
  await expect(run).rejects.toThrow(
    /No bridge checked in from http:\/\/localhost:5301\/plants within 0\.03 s.*http:\/\/localhost:9999/,
  )
  expect(state.closed).toBe(1)
})

test('apps that were there before the browser opened are not the page', async () => {
  const tab = app('tab')
  const native = app('phone', { runtime: 'rn', origin: undefined })
  // The same tab after a reconnect or reload keeps its install id.
  const again = app('tab2', { installId: tab.installId })
  const { options } = fake([native, again, app('mine')], [tab])
  expect((await openPage(URL, options)).app.deviceId).toBe('mine')
})

test('a page bundled without an origin still counts', async () => {
  const { options } = fake([app('old', { origin: undefined })])
  expect((await openPage(URL, options)).app.deviceId).toBe('old')
})

test('a browser that exits ends the wait with why', async () => {
  let closed = 0
  const run = openPage(URL, {
    apps: async () => [],
    pollMs: 5,
    launch: async () => ({ close: async () => void closed++, exited: Promise.resolve('code 1') }),
  })
  await expect(run).rejects.toThrow('closed before http://localhost:5301/plants checked in: code 1')
  expect(closed).toBe(1)
})

test('an abort ends the wait and closes the browser', async () => {
  const { state, options } = fake([])
  const stop = new AbortController()
  const run = openPage(URL, { ...options, signal: stop.signal })
  setTimeout(() => stop.abort(), 20)
  await expect(run).rejects.toThrow('Stopped')
  expect(state.closed).toBe(1)
})

test('nothing is launched without a daemon or with a bad URL', async () => {
  const { state, options } = fake([])
  await expect(openPage(URL, { ...options, apps: async () => null })).rejects.toThrow('agent-bridge daemon')
  await expect(openPage('localhost:5301', options)).rejects.toThrow('http or https')
  expect(state.launched).toEqual([])
  expect(() => pageOrigin('plants')).toThrow('full URL')
})

test('finds CHROME_PATH first, then the usual paths', () => {
  expect(findChrome({ CHROME_PATH: '/x/chrome' }, 'linux', () => true)).toBe('/x/chrome')
  expect(() => findChrome({ CHROME_PATH: '/x/chrome' }, 'linux', () => false)).toThrow('does not exist')
  expect(findChrome({}, 'linux', (p) => p === '/usr/bin/chromium')).toBe('/usr/bin/chromium')
  expect(findChrome({}, 'linux', () => false)).toBeNull()
})

test('Chrome is always muted, and headless unless --headed', () => {
  expect(chromeArgs(URL, '/p')).toContain('--mute-audio')
  expect(chromeArgs(URL, '/p')).toContain('--headless=new')
  expect(chromeArgs(URL, '/p', { headed: true })).toContain('--mute-audio')
  expect(chromeArgs(URL, '/p', { headed: true })).not.toContain('--headless=new')
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test.skipIf(process.platform === 'win32')('close kills the browser and its child processes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-chrome-'))
  const script = join(dir, 'chrome')
  const pids = join(dir, 'pids')
  writeFileSync(script, `#!/bin/sh\nsleep 30 &\necho "$$ $!" > ${pids}\nwait\n`)
  chmodSync(script, 0o755)
  const before = process.env.CHROME_PATH
  process.env.CHROME_PATH = script
  try {
    const browser = await launchBrowser(URL, {})
    let written = ''
    while (!written.endsWith('\n')) {
      await new Promise((r) => setTimeout(r, 10))
      try {
        written = readFileSync(pids, 'utf8')
      } catch {}
    }
    await browser.close()
    await new Promise((r) => setTimeout(r, 100))
    expect(written.trim().split(' ').map(Number).filter(alive)).toEqual([])
  } finally {
    if (before === undefined) delete process.env.CHROME_PATH
    else process.env.CHROME_PATH = before
    rmSync(dir, { recursive: true, force: true })
  }
})
