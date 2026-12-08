---
'@avasapp/agent-bridge': patch
---

`agent-bridge daemon` uses less memory: it loads only the daemon's code and runs with `bun --smol`, or on Node with `--max-semi-space-size=1`.
