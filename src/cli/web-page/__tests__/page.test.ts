import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DeviceInfo } from '../../../shared/protocol'
import {
  chromeArgs,
  findChrome,
  launchBrowser,
  type LaunchBrowser,
  launchPlaywright,
  type Playwright,
} from '../browser'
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
  return { state, options: { launch, apps, pollMs: 5, settleMs: 20 } }
}

const openIdIn = (url: string) => new globalThis.URL(url).searchParams.get('agentBridgeOpen') ?? undefined
/** What the launched URL was, without the one-time id. */
const asTyped = (url: string) => url.replace(/[?&]agentBridgeOpen=[0-9a-f]+/, '')

test('closes the browser after a run', async () => {
  const { state, options } = fake([app('new')])
  expect(await withPage(URL, options, async (found) => found.deviceId)).toBe('new')
  expect(state.launched.map(asTyped)).toEqual([URL])
  expect(state.closed).toBe(1)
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

test('two pages with the run open id before the first match is an error naming both', async () => {
  const { state, options } = fake([])
  const apps = async () => {
    if (!state.launched.length) return []
    const openId = openIdIn(state.launched[0]!)
    return [app('one', { openId }), app('two', { openId })]
  }
  await expect(openPage(URL, { ...options, apps })).rejects.toThrow(/one.*two/)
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

test('the page is matched by the id in its URL, whatever else connects meanwhile', async () => {
  let launched = ''
  const options = {
    pollMs: 5,
    launch: async (url: string) => {
      launched = url
      return { close: async () => {} }
    },
    // A tab opened just after the browser started, then the page itself.
    apps: async () => (launched ? [app('tab'), app('mine', { openId: openIdIn(launched) })] : []),
  }
  expect((await openPage(`${URL}?a=%20b#/route`, options)).app.deviceId).toBe('mine')
  expect(launched).toBe(`${URL}?a=%20b&agentBridgeOpen=${openIdIn(launched)}#/route`)
})

test('two new pages that report no id are not guessed between', async () => {
  const { state, options } = fake([app('one'), app('two')])
  await expect(openPage(URL, options)).rejects.toThrow(/2 web pages from .* one, http:\/\/localhost:5301 two/)
  expect(state.closed).toBe(1)
})

test('a page with another run\'s id is never this one', async () => {
  const { options } = fake([app('other-run', { openId: 'abc' })])
  await expect(openPage(URL, { ...options, timeoutMs: 40 })).rejects.toThrow('No bridge checked in')
})

/** Runs `fn` with process.exit recorded instead of taken. */
async function withoutExit(fn: (exits: number[]) => Promise<void>) {
  const exits: number[] = []
  const exit = process.exit
  process.exit = ((code: number) => void exits.push(code)) as typeof process.exit
  try {
    await fn(exits)
  } finally {
    process.exit = exit
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeAllListeners(signal)
  }
}

test('Ctrl-C during a run closes the browser and lets the run finish', () =>
  withoutExit(async (exits) => {
    const { state, options } = fake([app('new')])
    const codes: number[] = []
    const result = await withPage(URL, { ...options, onStop: (code) => codes.push(code) }, async (_app, stop) => {
      process.emit('SIGINT', 'SIGINT')
      await new Promise((r) => setTimeout(r, 30))
      expect(state.closed).toBe(1)
      expect(exits).toEqual([])
      return (stop.reason as Error).message
    })
    expect(result).toBe('Stopped by SIGINT')
    expect(codes).toEqual([130])
    expect(exits).toEqual([])
    // A second one ends a run that hangs.
    process.emit('SIGINT', 'SIGINT')
    expect(exits).toEqual([130])
  }))

test('a browser that dies during a run aborts it with why', async () => {
  let die = (_why: string) => {}
  const { options } = fake([app('new')])
  const exited = new Promise<string>((resolve) => (die = resolve))
  const launch: LaunchBrowser = async (url, o) => ({ ...(await options.launch(url, o)), exited })
  const reason = await withPage(URL, { ...options, launch }, async (_app, stop) => {
    die('chrome exited (signal SIGKILL)')
    await new Promise((r) => setTimeout(r, 10))
    return (stop.reason as Error | undefined)?.message
  })
  expect(reason).toBe('The browser closed: chrome exited (signal SIGKILL)')
})

/** A Playwright whose page never finishes loading. */
function fakePlaywright() {
  const state = { options: [] as Array<Record<string, unknown>>, closed: 0 }
  const playwright: Playwright = {
    chromium: {
      launch: async (options) => {
        state.options.push(options as Record<string, unknown>)
        return {
          newPage: async () => ({ goto: () => new Promise(() => {}) }),
          close: async () => void state.closed++,
        }
      },
    },
  }
  return { state, playwright }
}

test('a stop during a slow load closes Playwright at once', async () => {
  const { state, playwright } = fakePlaywright()
  const stop = new AbortController()
  const run = launchPlaywright(playwright, URL, { signal: stop.signal })
  setTimeout(() => stop.abort(), 20)
  await expect(run).rejects.toThrow('aborted')
  await new Promise((r) => setTimeout(r, 10))
  expect(state.closed).toBe(1)
})

test('Playwright keeps the sandbox unless CHROME_NO_SANDBOX=1 or root', async () => {
  const before = process.env.CHROME_NO_SANDBOX
  const sandbox = async (value?: string) => {
    if (value === undefined) delete process.env.CHROME_NO_SANDBOX
    else process.env.CHROME_NO_SANDBOX = value
    const { state, playwright } = fakePlaywright()
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 10)
    await launchPlaywright(playwright, URL, { signal: stop.signal }).catch(() => {})
    return state.options[0]?.chromiumSandbox
  }
  try {
    expect(await sandbox()).toBe(process.getuid?.() !== 0)
    expect(await sandbox('1')).toBe(false)
  } finally {
    if (before === undefined) delete process.env.CHROME_NO_SANDBOX
    else process.env.CHROME_NO_SANDBOX = before
  }
})

test('a sandbox Playwright cannot start says what to set', async () => {
  const playwright: Playwright = {
    chromium: {
      launch: async () => {
        throw new Error('Chromium sandboxing failed!')
      },
    },
  }
  await expect(launchPlaywright(playwright, URL)).rejects.toThrow('set CHROME_NO_SANDBOX=1')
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

/** A `chrome` that writes its arguments to a file, then does `then`. */
function fakeChrome(then: string) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-chrome-'))
  const path = join(dir, 'chrome')
  const args = join(dir, 'args')
  writeFileSync(path, `#!/bin/sh\necho "$@" > ${args}\n${then}\n`)
  chmodSync(path, 0o755)
  const profile = async () => {
    for (;;) {
      const found = existsSync(args) && /--user-data-dir=(\S+)/.exec(readFileSync(args, 'utf8'))
      if (found) return found[1]!
      await new Promise((r) => setTimeout(r, 10))
    }
  }
  return { dir, path, args, profile }
}

test.skipIf(process.platform === 'win32')('the profile is removed when Chrome exits on its own', async () => {
  const chrome = fakeChrome('sleep 0.2; exit 1')
  const before = process.env.CHROME_PATH
  process.env.CHROME_PATH = chrome.path
  try {
    const browser = await launchBrowser(URL, {})
    const profile = await chrome.profile()
    await browser.exited
    expect(existsSync(profile)).toBe(false)
    await browser.close()
  } finally {
    if (before === undefined) delete process.env.CHROME_PATH
    else process.env.CHROME_PATH = before
    rmSync(chrome.dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === 'win32')('the profile is removed when the CLI exits without closing', async () => {
  const chrome = fakeChrome('exec sleep 30')
  const run = join(chrome.dir, 'run.ts')
  writeFileSync(
    run,
    `import { existsSync } from 'node:fs'
import { launchBrowser } from ${JSON.stringify(join(import.meta.dir, '../browser'))}
await launchBrowser(${JSON.stringify(URL)}, {})
while (!existsSync(${JSON.stringify(chrome.args)})) await new Promise((r) => setTimeout(r, 10))
await new Promise((r) => setTimeout(r, 50))
process.exit(0)
`,
  )
  try {
    const child = spawnSync(process.execPath, [run], { env: { ...process.env, CHROME_PATH: chrome.path }, timeout: 4000 })
    expect(child.status).toBe(0)
    expect(existsSync(await chrome.profile())).toBe(false)
  } finally {
    rmSync(chrome.dir, { recursive: true, force: true })
  }
})
