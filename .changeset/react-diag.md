---
'@avasapp/agent-bridge': minor
---

Four new dev-only tools read the React tree. `diag.tree` lists the components and `diag.inspect` shows one component's props, class state and hooks. `diag.renders.start` and `diag.renders.stop` record which components each commit renders and why, and `stop` can take a budget that fails when a limit is broken. Nothing is recorded or tracked until you call one, and they work on React Native, NitroUI and react-dom.
