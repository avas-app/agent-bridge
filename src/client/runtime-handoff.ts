import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, isAbsolute, join, sep } from 'node:path'

/** Oldest Bun the CLI runs on; an older one hands the run back to Node. */
export const MIN_BUN = '1.2.0'

export type HandoffEnv = {
  env: Record<string, string | undefined>
  platform: string
  /** Node flags the CLI was started with; Bun wouldn't get them. */
  execArgv: readonly string[]
  isBun: boolean
  hasExecve: boolean
  isExecutable: (path: string) => boolean
}

const isExecutable = (path: string) => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// A relative entry or a package's bin folder would run whatever `bun` the project ships.
const trusted = (dir: string) => isAbsolute(dir) && !dir.split(sep).includes('node_modules')

/** The Bun to run the CLI on, or null to stay on Node. */
export function bunToRunOn(h: HandoffEnv): string | null {
  if (h.isBun || !h.hasExecve || h.platform === 'win32') return null
  if (h.env.AGENT_BRIDGE_RUNTIME === 'node' || h.execArgv.length || h.env.NODE_OPTIONS?.trim()) return null
  for (const dir of (h.env.PATH ?? '').split(delimiter)) {
    if (!trusted(dir)) continue
    const path = join(dir, 'bun')
    if (h.isExecutable(path)) return path
  }
  return null
}

export function olderThan(version: string, min: string): boolean {
  const a = version.split('.').map(Number)
  const b = min.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y
  }
  return false
}

type Execve = (file: string, args: string[], env: NodeJS.ProcessEnv) => never

/**
 * Re-runs the CLI on Bun when it's installed: about half the memory of Node for
 * the same code. `process.execve` replaces this process, so Node's memory is freed.
 */
export function handOffToBun(binPath: string): void {
  const execve = (process as { execve?: Execve }).execve
  const bun = bunToRunOn({
    env: process.env,
    platform: process.platform,
    execArgv: process.execArgv,
    isBun: !!process.versions.bun,
    hasExecve: typeof execve === 'function',
    isExecutable,
  })
  if (!bun || !execve) return
  try {
    execve(bun, [bun, binPath, ...process.argv.slice(2)], { ...process.env, AGENT_BRIDGE_NODE: process.execPath })
  } catch {
    // execve failed before replacing us: carry on with Node.
  }
}

/** On a Bun too old for the CLI, runs it on Node instead; resolves false when Bun is fine. */
export function backToNode(binPath: string): Promise<boolean> {
  const node = process.env.AGENT_BRIDGE_NODE
  const version = process.versions.bun
  if (!version || !node || !olderThan(version, MIN_BUN)) return Promise.resolve(false)
  return new Promise((resolve) => {
    const child = spawn(node, [binPath, ...process.argv.slice(2)], {
      stdio: 'inherit',
      env: { ...process.env, AGENT_BRIDGE_RUNTIME: 'node' },
    })
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.on(signal, () => child.kill(signal))
    child.on('exit', (code, signal) => {
      process.exitCode = code ?? (signal ? 1 : 0)
      resolve(true)
    })
  })
}
