---
'@avasapp/agent-bridge': minor
---

Add `wrapFetch` to `@avasapp/agent-bridge/network`, for a fetch the bridge can't patch, such as react-native-nitro-fetch's. Wrapped requests show up in `net.log` and can be mocked or blocked by strict mode. When network tools are on, `init` reports a TODO for apps that use nitro-fetch.
