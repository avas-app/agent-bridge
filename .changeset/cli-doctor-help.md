---
'@avasapp/agent-bridge': minor
---

New `agent-bridge doctor` command checks the setup (Node, package, bridge file, Metro, daemon, sessions, app) and says how to fix what is wrong. New `--version` / `-v`. Each command now has its own help (`agent-bridge call --help`), and an unknown command prints a short list instead of the full text. A bad `--timeout` or `--transport`, or a bad `timeoutMs` or `transport` passed to `connect()`, now fails with a message naming it instead of a connection error.
