---
'@avasapp/agent-bridge': patch
---

Fixes on Windows: `dials serve --exec` and the dials screenshot command run in the Windows shell instead of failing for lack of `/bin/sh`; `init` keeps the `^` in the version range it installs; `init` and `dials check` print and write paths with forward slashes; and a `--on-activity` command that runs too long is reported as stopped.
