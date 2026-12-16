---
'@avasapp/agent-bridge': minor
---

Native-only adapters (device, secure-store, react-native-mmkv, react-native-webview and the NitroUI host) now warn once where the API they need is missing and their tools throw a clear error instead of failing quietly. `requires` is exported from the package root so apps and web-only adapters can guard their own tools the same way.
