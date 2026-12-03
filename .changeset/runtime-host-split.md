---
'@avasapp/agent-bridge': patch
---

The runtime no longer depends on `react-native` outside its React Native host. `useAgentBridge` and `startAgentBridge` take an optional `host` for other renderers, and screen tools find fiber roots on DevTools hooks that have no `getFiberRoots`.
