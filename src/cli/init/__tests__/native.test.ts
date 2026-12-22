import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { nodeFs, runInit } from '../index'
import { detectNative } from '../native'
import { cleanupFixtures, fixture, readTree, testIo } from './fixtures'

afterEach(cleanupFixtures)

const platforms = (tree: Record<string, string>, sub = '') =>
  detectNative(join(fixture(tree), sub), nodeFs)?.platforms

const pkg = (json: object) => JSON.stringify(json)
const GRADLE_APP = 'plugins {\n  id("com.android.application")\n}\n'

describe('detectNative', () => {
  test('NitroUI by dependency or by nitro-ui.json', () => {
    expect(platforms({ 'package.json': pkg({ dependencies: { 'nitro-ui-core': '0.3.0' } }) })).toEqual(['nitro-ui'])
    expect(
      platforms({
        'package.json': pkg({ workspaces: ['Modules/*'] }),
        'ios/nitro-ui.json': '{}',
        'ios/App.xcodeproj/project.pbxproj': '',
        'android/app/build.gradle.kts': GRADLE_APP,
      }),
    ).toEqual(['nitro-ui'])
  })

  test('native iOS: an Xcode project or a Package.swift that builds an iOS app', () => {
    expect(platforms({ 'App.xcodeproj/project.pbxproj': '' })).toEqual(['ios'])
    expect(platforms({ 'project.yml': 'targets:\n  A:\n    type: application\n    platform: iOS\n' })).toEqual(['ios'])
    expect(
      platforms({ 'Package.swift': 'platforms: [.iOS(.v16)], targets: [.executableTarget(name: "A")]' }),
    ).toEqual(['ios'])
    expect(platforms({ 'Package.swift': 'platforms: [.iOS(.v16)], targets: [.target(name: "Lib")]' })).toBeUndefined()
    expect(platforms({ 'Package.swift': 'targets: [.executableTarget(name: "cli")]' })).toBeUndefined()
  })

  test('native Android: a module that applies com.android.application', () => {
    for (const [file, text] of [
      ['app/build.gradle.kts', GRADLE_APP],
      ['app/build.gradle', "apply plugin: 'com.android.application'\n"],
      ['mobile/build.gradle.kts', 'plugins { alias(libs.plugins.android.application) }\n'],
    ] as const)
      expect(platforms({ [file]: text })).toEqual(['android'])
    expect(platforms({ 'build.gradle.kts': 'id("com.android.application") version "8" apply false' })).toBeUndefined()
    expect(platforms({ 'lib/build.gradle.kts': 'id("com.android.library")' })).toBeUndefined()
  })

  test('both platforms in one repo', () => {
    expect(platforms({ 'ios/App.xcodeproj/project.pbxproj': '', 'android/app/build.gradle.kts': GRADLE_APP })).toEqual([
      'ios',
      'android',
    ])
  })

  test('React Native apps and their native folders are left to the RN plan', () => {
    const rn = {
      'package.json': pkg({ dependencies: { 'react-native': '0.80.0', 'nitro-ui-core': '1' } }),
      'android/app/build.gradle': "apply plugin: 'com.android.application'",
      'ios/App.xcodeproj/project.pbxproj': '',
    }
    expect(platforms(rn)).toBeUndefined()
    expect(platforms(rn, 'ios')).toBeUndefined()
    expect(platforms(rn, 'android')).toBeUndefined()
    expect(platforms({ 'package.json': pkg({ name: 'web' }) })).toBeUndefined()
  })
})

describe('detectNative exclusions', () => {
  test('a folder deep inside a React Native app, with react-native in any dependency field', () => {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const rn = {
        'package.json': pkg({ [field]: { 'react-native': '0.80.0' } }),
        'android/app/build.gradle': "apply plugin: 'com.android.application'",
      }
      expect(platforms(rn, 'android/app')).toBeUndefined()
      expect(platforms(rn, 'android')).toBeUndefined()
    }
  })

  test('a monorepo root with a NitroUI tool is not an app', () => {
    const root = pkg({ workspaces: ['apps/*'], devDependencies: { 'nitro-ui-cli': '0.3.0' } })
    expect(platforms({ 'package.json': root })).toBeUndefined()
  })
})

describe('init on a project without React Native', () => {
  const run = async (tree: Record<string, string>, json = false) => {
    const dir = fixture(tree)
    const io = testIo(dir)
    expect(await runInit({ json }, io)).toBe(0)
    expect(readTree(dir)).toEqual(tree)
    expect(io.execs).toEqual([])
    return io.out.join('\n')
  }

  test('NitroUI: install, hook and daemon', async () => {
    const out = await run({
      'package.json': pkg({ dependencies: { 'nitro-ui-core': '0.3.0', 'nitro-ui-renderer': '0.3.0' } }),
      'bun.lock': '',
    })
    expect(out).toContain('bun add @avasapp/agent-bridge nitro-ui-dev nitro-networking\n')
    expect(out).toContain('bun add -D @avasapp/agent-bridge-nitro && bun run nitro-ui prepare')
    expect(out).toContain("from '@avasapp/agent-bridge/nitro-ui'")
    expect(out).toContain('npx @avasapp/agent-bridge daemon')
    expect(out).not.toContain('expo')
  })

  test('iOS: the package and a DEBUG-only start', async () => {
    const out = await run({ 'App.xcodeproj/project.pbxproj': '' })
    expect(out).toContain('https://github.com/avas-app/agent-bridge\n')
    expect(out).toMatch(/#if DEBUG\n\s+AgentBridge\.start\(\)\n\s+#endif/)
  })

  test('Android: JitPack, debug and no-op artifacts, start', async () => {
    const report = JSON.parse(await run({ 'app/build.gradle.kts': GRADLE_APP }, true))
    const { version } = report
    expect(version).toMatch(/^\d+\.\d+\.\d+/)
    expect(report.platforms[0].platform).toBe('android')
    const code = report.platforms[0].steps.map((s: { code?: string }) => s.code).join('\n')
    expect(code).toContain('maven("https://jitpack.io")')
    expect(code).toContain(`debugImplementation("dev.avas.agent-bridge:agent-bridge:${version}")`)
    expect(code).toContain(`releaseImplementation("dev.avas.agent-bridge:agent-bridge-noop:${version}")`)
    expect(code).toContain('AgentBridge.start(this)')
  })
})
