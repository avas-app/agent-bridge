---
'@avasapp/agent-bridge': minor
---

Plug in any storage or store: `createStorageTools` from `@avasapp/agent-bridge/storage` and `createStoreTools` from `@avasapp/agent-bridge/store`. New `localStorageTools` and `sessionStorageTools` from `@avasapp/agent-bridge/web-storage`. Existing adapters keep their tool names. Each name is one backend: rebuilt tools call through the newest options, and a swapped `target` is refused only while changes are pending. A first write that fails no longer leaves a pending entry, and a full storage is reported as `<name> is full; nothing was changed`.
