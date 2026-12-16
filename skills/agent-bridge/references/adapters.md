<!-- Generated from docs/adapters.md. Edit that file, not this one; run `bun run generate`. -->

# Adapters

## Where each adapter works

An adapter that can't run somewhere warns once in the console
(`agent-bridge: <adapter> needs <needs>; its tools are off here`) and its tools
throw (`<tool> is not available here: needs <needs>`) instead of failing quietly.
`*.restore` tools never throw for that, so `bridge.restore` stays clean.
The check is for the API an adapter needs, not the platform. An app can guard
its own tools the same way with `requires` from the package root.

| Adapter | React Native | Expo web (react-native-web) | Web page |
| --- | --- | --- | --- |
| `tanstack-query`, `zustand`, `redux`, `jotai` | yes | yes | yes |
| `async-storage` | yes | yes | yes (pass a web storage) |
| `network`, `realtime`, `ably`, `socket.io` | yes | yes | yes |
| `device.offline`, `device.setTime`, `device.restore` | yes | yes | yes (`offline` with NetInfo needs React Native) |
| `device.openUrl`, `device.appState` | yes | yes | no |
| `device.notification`, `device.sms` | yes | needs the native module | no |
| `react-native-mmkv` | yes | yes (v3+ web build, localStorage) | yes |
| `secure-store` | yes | no | no |
| `react-native-webview` | yes | no WebViews yet | no WebViews yet |
| `expo-router` | yes | yes | no |
| `react-navigation` | yes | yes | no |
