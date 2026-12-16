---
'@avasapp/agent-bridge': minor
---

`agent-bridge run --open <url>` and `dials serve --open <url>` open a web page in a muted headless browser (an installed Chrome, or the optional peer `playwright-core`), wait for its bridge on the daemon and close it afterwards. Web pages now send their origin to the daemon.
