---
'@avasapp/agent-bridge': minor
---

The device, secure-store, react-native-mmkv and NitroUI tools now warn once where the API they need is missing, and throw a clear error when called, instead of failing quietly. `*.restore` tools never throw for this. `requires` is exported from the package root so apps can guard their own tools the same way.
