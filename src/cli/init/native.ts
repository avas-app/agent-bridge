// NitroUI and native iOS/Android projects: `init` changes nothing there and prints the steps.
import { join } from 'node:path'

import { PACKAGE, type ReadFs, findUp, isWorkspaceRoot } from './detect'
import { type PackageManager, detectPackageManager } from './package-manager'
import { DOCS } from './render'

const ANDROID_DOCS = DOCS.replace(/docs$/, 'native/android/README.md')

export type Platform = 'nitro-ui' | 'ios' | 'android'

export type NativeProject = { dir: string; platforms: Platform[]; pm: PackageManager; deps: string[] }

export type NativeStep = { step: string; code?: string }

const NITRO_DEPS = ['nitro-ui-core', 'nitro-ui-renderer', 'nitro-ui-dev', 'nitro-ui-cli']

const isIos = (dir: string, fs: ReadFs) =>
  fs.list(dir).some((e) => e.dir && e.name.endsWith('.xcodeproj')) ||
  // XcodeGen: the .xcodeproj is generated, often not committed.
  /^(?=[\s\S]*type:\s*application\b)(?=[\s\S]*platform:\s*\[?\s*iOS\b)/.test(fs.read(join(dir, 'project.yml')) ?? '') ||
  // A Package.swift is an app only when it builds one for iOS; most are libraries.
  /^(?=[\s\S]*\.iOS(Application)?\()(?=[\s\S]*\.(iOSApplication|executableTarget)\()/.test(
    fs.read(join(dir, 'Package.swift')) ?? '',
  )

// `apply false` only declares the plugin for the modules below.
const APPLIES_ANDROID_APP =
  /^(?!\s*\/\/)(?!.*\bapply\s*\(?\s*false).*(com\.android\.application|libs\.plugins\.[\w.]*android[\w.]*application)/im

const isAndroid = (dir: string, fs: ReadFs) => {
  const modules = (d: string) => [
    d,
    ...fs.list(d).filter((e) => e.dir && !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => join(d, e.name)),
  ]
  return modules(dir).some((d) =>
    ['build.gradle', 'build.gradle.kts'].some((f) => APPLIES_ANDROID_APP.test(fs.read(join(d, f)) ?? '')),
  )
}

/** Undefined for React Native apps, monorepo roots and anything unrecognised. */
export function detectNative(
  dir: string,
  fs: ReadFs,
  env: { userAgent?: string } = {},
): NativeProject | undefined {
  // The nearest package.json: `--dir android/app` inside a React Native app is not a native app.
  const owner = findUp(dir, fs, (d) => fs.exists(join(d, 'package.json')))
  const pkg = owner ? fs.readJson(join(owner, 'package.json')) : undefined
  const all = Object.keys({ ...pkg?.peerDependencies, ...pkg?.devDependencies, ...pkg?.dependencies })
  if (all.includes('react-native')) return undefined
  const deps = owner === dir ? all : []
  const root = findUp(dir, fs, (d) => isWorkspaceRoot(d, fs)) ?? dir
  const found = (platforms: Platform[]): NativeProject => ({
    dir,
    platforms,
    pm: detectPackageManager(dir, root, fs, env.userAgent),
    deps,
  })
  // A NitroUI app may itself have workspaces (its Modules/), so its config file comes first.
  if (['.', 'ios', 'android'].some((d) => fs.exists(join(dir, d, 'nitro-ui.json')))) return found(['nitro-ui'])
  if (isWorkspaceRoot(dir, fs)) return undefined
  if (NITRO_DEPS.some((d) => deps.includes(d))) return found(['nitro-ui'])
  const platforms: Platform[] = []
  if (isIos(dir, fs) || isIos(join(dir, 'ios'), fs)) platforms.push('ios')
  if (isAndroid(dir, fs) || isAndroid(join(dir, 'android'), fs)) platforms.push('android')
  return platforms.length ? found(platforms) : undefined
}

const ADD: Record<PackageManager, string> = {
  bun: 'bun add',
  pnpm: 'pnpm add',
  yarn: 'yarn add',
  npm: 'npm install',
}

const RUN: Record<PackageManager, string> = { bun: 'bun run', pnpm: 'pnpm run', yarn: 'yarn', npm: 'npm run' }

function platformSteps(platform: Platform, p: NativeProject, version: string): NativeStep[] {
  if (platform === 'nitro-ui') {
    const missing = [PACKAGE, 'nitro-ui-core', 'nitro-ui-dev', 'nitro-networking', 'nitro-ui-renderer'].filter(
      (d) => !p.deps.includes(d),
    )
    return [
      {
        step: 'Install',
        code: [
          ...(missing.length ? [`${ADD[p.pm]} ${missing.join(' ')}`] : []),
          `${ADD[p.pm]} -D ${PACKAGE}-nitro && ${RUN[p.pm]} nitro-ui prepare`,
        ].join('\n'),
      },
      {
        step: 'Call the hook in your app, in a module that src/index.tsx imports statically, then rebuild',
        code: `import { useAgentBridge } from '${PACKAGE}/nitro-ui'\n\nuseAgentBridge({ name: 'my-app', tools: {} })  // inside a component`,
      },
    ]
  }
  if (platform === 'ios')
    return [
      {
        step: `Add the Swift package, version ${version}, and link the AgentBridge product (iOS 15+)`,
        code: 'https://github.com/avas-app/agent-bridge',
      },
      {
        step: 'Start it when the app launches',
        code: 'import AgentBridge\n\n#if DEBUG\nAgentBridge.start()\n#endif',
      },
      { step: 'In Info.plist, set NSAppTransportSecurity → NSAllowsLocalNetworking' },
    ]
  return [
    {
      step: 'Add the JitPack repository (settings.gradle.kts)',
      code: 'dependencyResolutionManagement { repositories { maven("https://jitpack.io") } }',
    },
    {
      step: 'Add the library (app/build.gradle.kts), from JitPack; the first sync can take several minutes. If the group does not resolve, use com.github.avas-app.agent-bridge',
      code: `debugImplementation("dev.avas.agent-bridge:agent-bridge:${version}")\nreleaseImplementation("dev.avas.agent-bridge:agent-bridge-noop:${version}")`,
    },
    { step: 'Start it in Application.onCreate', code: 'AgentBridge.start(this)' },
    { step: 'Allow cleartext sockets to the dev machine in src/debug/AndroidManifest.xml (see the page above)' },
  ]
}

const PAGE: Record<Platform, string> = {
  'nitro-ui': `${DOCS}/nitro-ui.md`,
  ios: `${DOCS}/ios.md`,
  android: ANDROID_DOCS,
}

const NAME: Record<Platform, string> = { 'nitro-ui': 'NitroUI', ios: 'Native iOS', android: 'Native Android' }

export type NativeReport = {
  ok: true
  version: string
  dir: string
  platforms: Array<{ platform: Platform; docs: string; steps: NativeStep[] }>
}

export function nativeReport(p: NativeProject, version: string): NativeReport {
  const run: NativeStep = {
    step: 'Run the daemon, start the app, then check it connected',
    code: `npx ${PACKAGE} daemon\nnpx ${PACKAGE} devices`,
  }
  return {
    ok: true,
    version,
    dir: p.dir,
    platforms: p.platforms.map((platform) => ({
      platform,
      docs: PAGE[platform],
      steps: [...platformSteps(platform, p, version), run],
    })),
  }
}

export function formatNativeReport(r: NativeReport): string {
  const L = [`agent-bridge init ${r.version}: nothing changed, set this up by hand.`]
  for (const { platform, docs, steps } of r.platforms) {
    L.push('', `${NAME[platform]} (${docs})`)
    steps.forEach((s, i) => {
      L.push(`  ${i + 1}. ${s.step}`)
      if (s.code) L.push(...s.code.split('\n').map((l) => (l ? `       ${l}` : '')))
    })
  }
  return L.join('\n')
}
