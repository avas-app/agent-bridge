---
'@avasapp/agent-bridge': minor
---

`agent-bridge mcp` now has the app daemon hold its session, so each MCP server is a small process and many of them share one. With no daemon running it starts `agent-bridge daemon --idle 15m`; stopping the daemon runs `bridge.restore` for every session it holds. `session start` and `--no-session` work as before. The daemon also takes `--idle`.
