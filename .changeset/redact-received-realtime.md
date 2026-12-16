---
'@avasapp/agent-bridge': patch
---

Received realtime messages are now redacted in `realtime.log`, the same as sent ones, unless `{ full: true }` is passed.
