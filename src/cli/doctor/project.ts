// What `doctor` can tell about the app from its files alone.
import { dirname, join, relative } from 'node:path'

import { PACKAGE, detect, findUp, isWorkspaceRoot } from '../init/detect'
import { nodeFs as fs } from '../init/index'
import { detectNative } from '../init/native'
import { scan } from '../init/scan'

export type Project = {
  dir: string
  kind: 'rn' | 'web' | 'nitro' | 'native' | 'monorepo' | 'none'
  /** monorepo: the app folders to run in. */
  apps: string[]
  /** The installed package's version, from the nearest node_modules. */
  installed?: string
  /** Files, relative to `dir`, that mount the bridge. */
  bridge: string[]
  /** The bridge dials out, so it needs `agent-bridge daemon`. */
  usesDaemon: boolean
}

function installedVersion(dir: string): string | undefined {
  const found = findUp(dir, fs, (d) => fs.exists(join(d, 'node_modules', PACKAGE, 'package.json')))
  return found && fs.readJson(join(found, 'node_modules', PACKAGE, 'package.json'))?.version
}

function kindOf(dir: string): Pick<Project, 'kind' | 'apps'> {
  const native = detectNative(dir, fs)
  if (native) return { kind: native.platforms.includes('nitro-ui') ? 'nitro' : 'native', apps: [] }
  const pkg = fs.readJson(join(dir, 'package.json'))
  if (!pkg) return { kind: 'none', apps: [] }
  const deps = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies }
  if (deps['react-native']) return { kind: 'rn', apps: [] }
  if (isWorkspaceRoot(dir, fs)) {
    const found = detect(dir, fs)
    const apps = 'error' in found ? (found.workspaces ?? []) : []
    if (apps.length) return { kind: 'monorepo', apps }
  }
  return { kind: deps['react-dom'] || deps[PACKAGE] ? 'web' : 'none', apps: [] }
}

export function readProject(dir: string): Project {
  const { kind, apps } = kindOf(dir)
  const bridge = new Set<string>()
  if (kind === 'rn' || kind === 'web' || kind === 'nitro') {
    for (const file of scan(dir, fs).bridgeUsers) bridge.add(file)
    // Where `init` writes it; the scan doesn't walk `dev/`.
    for (const ext of ['tsx', 'ts', 'jsx', 'js'])
      for (const folder of ['src/dev', 'dev']) {
        const file = join(dir, folder, `agent-bridge.${ext}`)
        if (fs.exists(file)) bridge.add(relative(dir, file))
      }
  }
  return {
    dir,
    kind,
    apps,
    installed: installedVersion(dir),
    bridge: [...bridge],
    usesDaemon:
      kind === 'web' || kind === 'nitro' || kind === 'native' ||
      [...bridge].some((f) => /\bdaemonTransport\s*\(/.test(fs.read(join(dir, f)) ?? '')),
  }
}

export const isOwnPackage = (dir: string) => fs.readJson(join(dir, 'package.json'))?.name === PACKAGE
