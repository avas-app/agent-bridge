---
'@avasapp/agent-bridge': minor
---

The CLI runs itself on Bun when `bun` is on `PATH`, so the daemon, sessions and the MCP server use about half the memory. Set `AGENT_BRIDGE_RUNTIME=node` to stay on Node.
