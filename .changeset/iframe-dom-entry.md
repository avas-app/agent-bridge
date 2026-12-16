---
'@avasapp/agent-bridge': minor
---

Iframe support: `@avasapp/agent-bridge/dom` adds `registerFrame` (parent) and `exposeFrame` (framed page), so the `webview.*` tools work on an iframe, plus `createDom`. New `webview.scroll`, snapshot `ref`s usable as targets, accessible names and roles, and one-time codes and PINs are hidden like passwords, in `screen.*` too.
