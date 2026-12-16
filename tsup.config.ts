import { dirname } from 'node:path'

import { defineConfig, type Options } from 'tsup'

import { appEntries, nodeEntries, noopModule } from './src/entries'

// An import of use-bridge becomes a link to its own file, so a page that never calls
// useAgentBridge can drop it, and React with it.
const keepUseBridgeSeparate: NonNullable<Options['esbuildPlugins']>[number] = {
  name: 'keep-use-bridge-separate',
  setup(build) {
    build.onResolve({ filter: /core\/use-bridge$/ }, (args) =>
      args.kind === 'import-statement' ? { path: './use-bridge.js', external: true } : undefined,
    )
  },
}

// A page has no React Native; an empty module keeps esbuild's dynamic-require shim out of the ESM build.
const noReactNative: NonNullable<Options['esbuildPlugins']>[number] = {
  name: 'no-react-native',
  setup(build) {
    build.onResolve({ filter: /^react-native$/ }, () => ({ path: 'react-native', namespace: 'empty' }))
    build.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'module.exports = {}' }))
  },
}

// dist/ mirrors src/, so an entry's output path is its module path.
const toEntries = (modules: string[]) => Object.fromEntries(modules.map((m) => [m, `src/${m}.ts`]))

const app = toEntries(appEntries.map((e) => e.module))
const noops = toEntries(appEntries.map((e) => noopModule(e.module)))
const client = toEntries(nodeEntries.map((e) => e.module))

// The ESM entries, with each separate module built next to the entry that imports it.
const esm = Object.fromEntries(
  appEntries.flatMap(({ module, esm }) => {
    if (!esm) return []
    const separate = Object.entries(esm.separate).map(([name, from]) => [`${dirname(module)}/${name}`, `src/${from}.ts`])
    return [...Object.entries(toEntries([module, noopModule(module)])), ...separate]
  }),
)

export default defineConfig([
  // In the app: CommonJS for Metro, reached through dist/entries/*.cjs.
  {
    entry: { ...app, ...noops },
    format: ['cjs'],
    dts: { entry: app },
    target: 'es2020',
    platform: 'neutral',
    external: [
      'react',
      'react-native-view-shot',
      'react-native',
      'nitro-ui-core',
      'nitro-ui-dev',
      'nitro-networking',
      'nitro-ui-renderer/hybrids',
      'expo/devtools',
      '@tanstack/query-core',
    ],
    outExtension: () => ({ js: '.cjs' }),
  },
  // In a web page: ESM, for bundlers that tree-shake and read export conditions.
  {
    // use-bridge is its own entry so react stays out of a page that only calls startAgentBridge.
    entry: esm,
    format: ['esm'],
    target: 'es2020',
    platform: 'browser',
    external: ['react'],
    noExternal: ['react-native'],
    // Shared chunks would make a production stub import one.
    splitting: false,
    esbuildPlugins: [keepUseBridgeSeparate, noReactNative],
  },
  // On the agent's machine: the client library and the CLI.
  {
    entry: { ...client, cli: 'src/cli/cli.ts', daemon: 'src/cli/daemon/main.ts', bin: 'src/cli/bin.ts' },
    format: ['esm'],
    dts: { entry: client },
    target: 'node20',
    platform: 'node',
  },
  {
    entry: client,
    format: ['cjs'],
    target: 'node20',
    platform: 'node',
  },
])
