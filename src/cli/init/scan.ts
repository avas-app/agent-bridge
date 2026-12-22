import { join, relative } from 'node:path'

import { escapeRegex } from '../../shared/escape-regex'
import { type ReadFs, posix } from './detect'

/** A variable the scan found, and the file (relative to the app) that creates it. */
export type Found = { name: string; file: string }

export type ScanResult = {
  stores: Found[]
  mmkv: Found[]
  socketIo: Found[]
  ably: Found[]
  /** Realtime tools the app already exports from where its client is created. */
  realtimeTools: Found[]
  /** Calls to `wrapFetch`: the app already routes its own fetch through the bridge. */
  wrapFetch: Found[]
  /** Files that call useAgentBridge or import the package root: the app may mount the bridge already. */
  bridgeUsers: string[]
}

const CODE = /\.(tsx?|jsx?|mjs|cjs)$/
const TESTS = /\.(test|spec)\.|(^|\/)__tests__\//

const imports = (text: string, module: string) =>
  new RegExp(
    `(from\\s+|require\\(\\s*)['"]${escapeRegex(module)}(/[\\w./-]+)?['"]`,
  ).test(text)

// `: Type` between the name and `=`, as in `export const storage: MMKV = new MMKV()`.
const TYPED = '(?:\\s*:[^=]+)?'
const PATTERNS: Array<[Exclude<keyof ScanResult, 'bridgeUsers'>, string, RegExp]> = [
  ['stores', 'zustand', new RegExp(`export\\s+const\\s+(use\\w+)${TYPED}\\s*=\\s*create\\w*\\s*[<(]`, 'g')],
  ['mmkv', 'react-native-mmkv', new RegExp(`export\\s+const\\s+(\\w+)${TYPED}\\s*=\\s*(?:new\\s+MMKV|createMMKV)\\s*[<(]`, 'g')],
  ['socketIo', 'socket.io-client', new RegExp(`(?:const|let)\\s+(\\w+)${TYPED}\\s*=\\s*io\\s*\\(`, 'g')],
  ['ably', 'ably', new RegExp(`(?:const|let)\\s+(\\w+)${TYPED}\\s*=\\s*new\\s+(?:Ably\\.)?Realtime(?:\\.Promise)?\\s*\\(`, 'g')],
  ['realtimeTools', '@avasapp/agent-bridge', /export\s+const\s+(\w+)\s*=\s*(?:socketIoTools|ablyTools)\s*\(/g],
  ['wrapFetch', '@avasapp/agent-bridge', /\b(wrapFetch)\s*\(/g],
]

// The bridge file init writes shows its TODOs as commented-out code.
const COMMENTED = /^\s*(\/\/.*$|\/\*[\s\S]*?\*\/)/gm

/**
 * Finds zustand stores, MMKV instances and realtime clients with regexes, in
 * src/, app/, lib/ and the app's top-level files. A miss only costs a comment.
 */
export function scan(
  dir: string,
  fs: ReadFs,
  { maxFiles = 2000, maxBytes = 512 * 1024 } = {},
): ScanResult {
  const files: string[] = []
  const walk = (d: string, deep: boolean) => {
    const entries = fs.list(d).sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const e of entries) {
      if (files.length >= maxFiles) return
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const path = join(d, e.name)
      if (e.dir) {
        if (deep) walk(path, true)
      } else if (CODE.test(e.name) && !TESTS.test(posix(relative(dir, path)))) {
        files.push(path)
      }
    }
  }
  walk(dir, false)
  for (const sub of ['src', 'app', 'lib']) walk(join(dir, sub), true)

  const result: ScanResult = { stores: [], mmkv: [], socketIo: [], ably: [], realtimeTools: [], wrapFetch: [], bridgeUsers: [] }
  for (const path of files) {
    const source = fs.read(path)
    if (!source || source.length > maxBytes) continue
    const text = source.replace(COMMENTED, '')
    if (/\buseAgentBridge\s*\(|(from\s+|require\(\s*)['"]@avasapp\/agent-bridge['"]/.test(text))
      result.bridgeUsers.push(posix(relative(dir, path)))
    for (const [key, module, re] of PATTERNS) {
      if (!imports(text, module)) continue
      for (const m of text.matchAll(re))
        result[key].push({ name: m[1]!, file: posix(relative(dir, path)) })
    }
  }
  return result
}
