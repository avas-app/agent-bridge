// Every public entry, listed once. scripts/generate-entries.mjs writes package.json's `exports` and the
// production gates from it, and tsup.config.ts takes its entry lists from it.

export interface AppEntry {
  /** The import path under the package name, '' for the package itself. */
  subpath: string
  /** The module under src/, without the extension. */
  module: string
  /** The comment at the top of the gate, where the default one would be wrong. */
  gateComment?: string[]
  /** Also shipped as ESM, picked by the "production" and "development" export conditions. */
  esm?: {
    /** Modules that need a file of their own, so a page that never imports them can drop them. */
    separate: Record<string, string>
  }
}

export const appEntries: AppEntry[] = [
  { subpath: '', module: 'core/index' },
  {
    subpath: 'nitro-ui',
    module: 'hosts/nitro-ui/index',
    gateComment: [
      "NitroUI's bundler inlines NODE_ENV and drops the dead branch, so a release",
      'bundle never includes the bridge, the same way react/index.js works.',
    ],
  },
  {
    subpath: 'web',
    module: 'hosts/web/index',
    gateComment: [
      'For a bundler that picks the CommonJS file: a production build gets the',
      'stub. ESM bundlers use the "production" export condition instead.',
    ],
    esm: { separate: { 'use-bridge': 'core/use-bridge' } },
  },
  { subpath: 'expo', module: 'hosts/expo/index' },
  {
    subpath: 'dom',
    module: 'dom/index',
    gateComment: [
      'For a bundler that picks the CommonJS file: a production build gets the',
      'stub. ESM bundlers use the "production" export condition instead.',
    ],
    esm: { separate: {} },
  },
  { subpath: 'tanstack-query', module: 'adapters/store/tanstack-query' },
  { subpath: 'zustand', module: 'adapters/store/zustand' },
  { subpath: 'redux', module: 'adapters/store/redux' },
  { subpath: 'jotai', module: 'adapters/store/jotai' },
  { subpath: 'react-native-mmkv', module: 'adapters/storage/react-native-mmkv' },
  { subpath: 'expo-router', module: 'adapters/navigation/expo-router' },
  { subpath: 'react-navigation', module: 'adapters/navigation/react-navigation' },
  // The web ones ship as ESM too, like the web entry their pages import.
  { subpath: 'navigation', module: 'adapters/navigation/core', esm: { separate: {} } },
  { subpath: 'history-router', module: 'adapters/navigation/history-router', esm: { separate: {} } },
  { subpath: 'next-router', module: 'adapters/navigation/next-router', esm: { separate: {} } },
  { subpath: 'react-router', module: 'adapters/navigation/react-router', esm: { separate: {} } },
  { subpath: 'react-native-webview', module: 'adapters/webview/react-native-webview' },
  { subpath: 'network', module: 'adapters/network/index' },
  { subpath: 'dials', module: 'dials/index', esm: { separate: {} } },
  { subpath: 'realtime', module: 'adapters/realtime/index' },
  { subpath: 'ably', module: 'adapters/realtime/ably' },
  { subpath: 'socket.io', module: 'adapters/realtime/socket-io' },
  { subpath: 'websocket', module: 'adapters/realtime/websocket' },
  { subpath: 'eventsource', module: 'adapters/realtime/event-source' },
  { subpath: 'async-storage', module: 'adapters/storage/async-storage' },
  { subpath: 'secure-store', module: 'adapters/storage/secure-store' },
  { subpath: 'device', module: 'adapters/device/index' },
  { subpath: 'storage', module: 'adapters/storage/storage' },
  { subpath: 'web-storage', module: 'adapters/storage/web-storage', esm: { separate: {} } },
  { subpath: 'store', module: 'adapters/store/store' },
]

/** Entries that run in Node, on the agent's machine: ESM and CommonJS, with no gate. */
export const nodeEntries = [{ subpath: 'client', module: 'cli/client/index' }]

/** A folder's stub is its noop.ts; a module that shares its folder has <name>.noop.ts. */
export const noopModule = (module: string) =>
  module.endsWith('/index') ? module.replace(/index$/, 'noop') : `${module}.noop`

export const gateName = (entry: AppEntry) => entry.subpath || 'index'
