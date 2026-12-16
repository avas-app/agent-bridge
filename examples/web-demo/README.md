# Example: the README demo on a web page

A small plant app (React, TanStack Query core, zustand and a server-sent events feed) with the same checks as [the app demo](../../example/flows/demo.flow.mjs): hide a tab behind a flag, dark mode, a form, seeded data, a fake live message, and undo it all. `screen.*` works on the page as it does in the app, with no hand-written DOM tools; `src/bridge.tsx` adds only `page.navigate` and `page.png` next to the adapters.

![The same checks with Playwright MCP alone (8.0 s) and with agent-bridge (0.6 s)](media/demo-web.gif)

```sh
(cd ../.. && bun install && bun run build)   # the page uses this repo's build
npm install && npm run build
npx agent-bridge daemon &                      # in another terminal
npm run serve                                  # open http://localhost:5301
npm run demo                                   # the checks through agent-bridge
npx agent-bridge run flows/demo.flow.mjs --open http://localhost:5301   # or without opening the page yourself
```

Without the bridge, the same checks through [Playwright MCP](https://github.com/microsoft/playwright-mcp): snapshot, click and type through the page, change the fake backend and reload for the flag and the data, and have the backend push the message.

```sh
PORT=5301 BRIDGE=0 npm run serve
npx playwright install chromium
npm run demo:playwright-mcp
```

The fake backend answers after 150 ms (`LATENCY_MS`). Numbers are in [benchmarks](../../docs/benchmarks.md#web-pages).
