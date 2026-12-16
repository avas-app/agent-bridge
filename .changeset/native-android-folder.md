---
'@avasapp/agent-bridge': patch
---

The React Native Android module moved from `android/` to `native/react-native-android/`. Autolinking finds it through `react-native.config.js`; only a hand-written path into the package needs updating.
