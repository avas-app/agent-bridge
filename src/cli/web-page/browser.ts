import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type Browser = {
  close: () => Promise<void>
  /** Resolves with why, if the browser goes away on its own. */
  exited?: Promise<string>
}

export type LaunchBrowser = (url: string, options: { headed?: boolean }) => Promise<Browser>

const HINT =
  'No Chrome or Chromium found for --open. Set CHROME_PATH to one, install Google Chrome, or run `npm i -D playwright-core && npx playwright-core install chromium`.'

function commonPaths(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === 'darwin')
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
  if (platform === 'win32')
    return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap((root) =>
      root ? [join(root, 'Google/Chrome/Application/chrome.exe')] : [],
    )
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ]
}

/** CHROME_PATH, then the usual install paths; null when there is none. */
export function findChrome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (env.CHROME_PATH) {
    if (!exists(env.CHROME_PATH)) throw new Error(`CHROME_PATH ${env.CHROME_PATH} does not exist`)
    return env.CHROME_PATH
  }
  return commonPaths(env, platform).find(exists) ?? null
}

export const chromeArgs = (
  url: string,
  profile: string,
  { headed, noSandbox }: { headed?: boolean; noSandbox?: boolean } = {},
) => [
  ...(headed ? [] : ['--headless=new']),
  '--mute-audio',
  '--no-first-run',
  '--no-default-browser-check',
  // A covered or headless window must not slow the page's timers down.
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  // Root and CHROME_NO_SANDBOX=1 only: Chrome can't sandbox as root.
  ...(noSandbox ? ['--no-sandbox'] : []),
  `--user-data-dir=${profile}`,
  url,
]

async function spawnChrome(path: string, url: string, headed?: boolean): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'agent-bridge-chrome-'))
  const group = process.platform !== 'win32'
  const noSandbox = process.getuid?.() === 0 || process.env.CHROME_NO_SANDBOX === '1'
  const child = spawn(path, chromeArgs(url, profile, { headed, noSandbox }), {
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: group,
  })
  // Read to the end, or Chrome blocks on a full pipe.
  let said = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    said = (said + chunk.toString()).slice(-8000)
  })
  // The group holds Chrome's renderer and GPU processes too.
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (group && child.pid) process.kill(-child.pid, signal)
      else child.kill(signal)
    } catch {}
  }
  const exited = new Promise<string>((resolve) => {
    child.once('exit', (code, signal) => {
      // The last of stderr can arrive just after the exit.
      setTimeout(() => {
        const sandbox = said.includes('No usable sandbox')
          ? '. This system blocks its sandbox: use an installed Google Chrome, or set CHROME_NO_SANDBOX=1 to run without one'
          : ''
        resolve(`${path} exited (${signal ?? `code ${code}`})${sandbox}`)
      }, 50)
    })
  })
  const removeProfile = () => rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  const onExit = () => kill('SIGKILL')
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (error) => reject(new Error(`Couldn't start ${path}: ${error.message}`)))
    })
  } catch (error) {
    removeProfile()
    throw error
  }
  process.on('exit', onExit)
  return {
    exited,
    close: async () => {
      child.stderr?.destroy()
      if (child.exitCode === null && child.signalCode === null) {
        kill('SIGTERM')
        const force = setTimeout(() => kill('SIGKILL'), 3000)
        await exited
        clearTimeout(force)
      }
      kill('SIGKILL')
      process.off('exit', onExit)
      removeProfile()
    },
  }
}

type Playwright = {
  chromium: {
    launch: (options: object) => Promise<{
      newPage: () => Promise<{ goto: (url: string) => Promise<unknown> }>
      close: () => Promise<void>
    }>
  }
}

/** playwright-core from this package's install, else the project's; null when neither has it. */
async function loadPlaywright(): Promise<Playwright | null> {
  const name: string = 'playwright-core'
  const load = async (specifier: string) => {
    const module = (await import(specifier)) as Playwright & { default?: Playwright }
    return module.chromium ? module : (module.default ?? null)
  }
  try {
    return await load(name)
  } catch {}
  try {
    const found = createRequire(join(process.cwd(), 'noop.js')).resolve(name)
    return await load(pathToFileURL(found).href)
  } catch {
    return null
  }
}

async function launchPlaywright(
  playwright: Playwright,
  url: string,
  headed?: boolean,
): Promise<Browser> {
  const browser = await playwright.chromium.launch({
    headless: !headed,
    args: ['--mute-audio'],
    // The CLI closes it on signals itself.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  try {
    const page = await browser.newPage()
    await page.goto(url)
  } catch (error) {
    await browser.close()
    throw error
  }
  return { close: () => browser.close() }
}

/** Opens `url` in a Chrome found on the machine, else in playwright-core's Chromium. Always muted. */
export const launchBrowser: LaunchBrowser = async (url, { headed }) => {
  const path = findChrome()
  if (path) return spawnChrome(path, url, headed)
  const playwright = await loadPlaywright()
  if (!playwright) throw new Error(HINT)
  return launchPlaywright(playwright, url, headed)
}
