import { defineConfig } from 'tsup'

const appEntries = {
  'runtime/index': 'src/runtime/index.ts',
  'nitro-ui/index': 'src/nitro-ui/index.ts',
  'expo/index': 'src/expo/index.ts',
  'adapters/tanstack-query': 'src/adapters/tanstack-query.ts',
  'adapters/zustand': 'src/adapters/zustand.ts',
  'adapters/redux': 'src/adapters/redux.ts',
  'adapters/jotai': 'src/adapters/jotai.ts',
  'adapters/react-native-mmkv': 'src/adapters/react-native-mmkv.ts',
  'adapters/expo-router': 'src/adapters/expo-router.ts',
  'adapters/react-navigation': 'src/adapters/react-navigation.ts',
  'adapters/react-native-webview': 'src/adapters/react-native-webview.ts',
  'network/index': 'src/network/index.ts',
  'dials/index': 'src/dials/index.ts',
  'realtime/index': 'src/realtime/index.ts',
  'adapters/ably': 'src/adapters/ably.ts',
  'adapters/socket-io': 'src/adapters/socket-io.ts',
  'adapters/async-storage': 'src/adapters/async-storage.ts',
  'adapters/secure-store': 'src/adapters/secure-store.ts',
  'adapters/device': 'src/adapters/device.ts',
}

const noopEntries = {
  'noop/index': 'src/noop/index.ts',
  'noop/nitro-ui': 'src/noop/nitro-ui.ts',
  'noop/expo': 'src/noop/expo.ts',
  'noop/tanstack-query': 'src/noop/tanstack-query.ts',
  'noop/zustand': 'src/noop/zustand.ts',
  'noop/redux': 'src/noop/redux.ts',
  'noop/jotai': 'src/noop/jotai.ts',
  'noop/react-native-mmkv': 'src/noop/react-native-mmkv.ts',
  'noop/expo-router': 'src/noop/expo-router.ts',
  'noop/react-navigation': 'src/noop/react-navigation.ts',
  'noop/react-native-webview': 'src/noop/react-native-webview.ts',
  'noop/network': 'src/noop/network.ts',
  'noop/dials': 'src/noop/dials.ts',
  'noop/realtime': 'src/noop/realtime.ts',
  'noop/ably': 'src/noop/ably.ts',
  'noop/socket-io': 'src/noop/socket-io.ts',
  'noop/async-storage': 'src/noop/async-storage.ts',
  'noop/secure-store': 'src/noop/secure-store.ts',
  'noop/device': 'src/noop/device.ts',
}

export default defineConfig([
  // In the app: CommonJS for Metro, reached through entries/*.cjs.
  {
    entry: { ...appEntries, ...noopEntries },
    format: ['cjs'],
    dts: { entry: appEntries },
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
  // On the agent's machine: the client library and the CLI.
  {
    entry: { 'client/index': 'src/client/index.ts', cli: 'src/cli.ts', daemon: 'src/daemon/main.ts', mcp: 'src/mcp/main.ts', bin: 'src/bin.ts' },
    format: ['esm'],
    dts: { entry: { 'client/index': 'src/client/index.ts' } },
    target: 'node20',
    platform: 'node',
  },
  {
    entry: { 'client/index': 'src/client/index.ts' },
    format: ['cjs'],
    target: 'node20',
    platform: 'node',
  },
])
