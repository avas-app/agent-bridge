---
'@avasapp/agent-bridge': minor
---

Iframe support: `@avasapp/agent-bridge/dom` adds `registerFrame` (parent) and `exposeFrame` (framed page), so the `webview.*` tools work on an iframe, plus `createDom`. New `webview.scroll`, snapshot `ref`s usable as targets, accessible names and roles, and one-time codes and PINs are hidden like passwords, in `screen.*` too. Targets take a CSS `selector`, `webview.snapshot` takes `max` and `viewport` and lists headings and images, `press` and `fill` refuse hidden and inert elements unless `force`, `cc-number`, `cc-csc` and `cc-exp` fields, tokens and fields named `pass` or `pwd` are hidden too, a password stays hidden even if shown as text before the first read,, and the WebView page script is built for older WebViews.
