---
'@avasapp/agent-bridge': minor
---

New: `agent-bridge daemon` and `daemonTransport()`. Apps dial out to the daemon over WebSocket, for runtimes with no Metro or debugger; the CLI and MCP server find them first, then Expo and CDP. Protocol v1 is written down in `docs/protocol.md`.
