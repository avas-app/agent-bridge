---
'@avasapp/agent-bridge': patch
---

- The Swift package and the Android library can be installed by version, starting with 0.10.0, and `agent-bridge init` prints that version for them.
- `ws` is now 8.23.0 or later, which fixes [a memory exhaustion bug](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) that a client could trigger on `agent-bridge daemon`.
