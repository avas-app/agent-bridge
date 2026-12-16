---
'@avasapp/agent-bridge': minor
---

Plug in any storage or store: `createStorageTools` from `@avasapp/agent-bridge/storage` and `createStoreTools` from `@avasapp/agent-bridge/store`. New `localStorageTools` and `sessionStorageTools` from `@avasapp/agent-bridge/web-storage`. Existing adapters keep their tool names. A first write that fails no longer leaves a pending entry, and a full storage is reported as `<name> is full; nothing was changed`.
