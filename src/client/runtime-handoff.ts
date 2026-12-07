import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'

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

/** The Bun to run the CLI on, or null to stay on Node. */
export function bunToRunOn(h: HandoffEnv): string | null {
  if (h.isBun || !h.hasExecve || h.platform === 'win32') return null
  if (h.env.AGENT_BRIDGE_RUNTIME === 'node' || h.execArgv.length) return null
  for (const dir of (h.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const path = join(dir, 'bun')
    if (h.isExecutable(path)) return path
  }
  return null
}

/**
 * Re-runs the CLI on Bun when it's installed: about half the memory of Node for
 * the same code. `process.execve` replaces this process, so Node's memory is freed.
 */
export function handOffToBun(cliPath: string): void {
  const execve = (process as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve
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
    execve(bun, [bun, cliPath, ...process.argv.slice(2)], process.env)
  } catch {
    // execve failed before replacing us: carry on with Node.
  }
}
