# Example: a plain web page

A Vite page that exposes two tools: `demo.hello` returns text, `demo.png` returns a PNG it draws in a canvas. `nav.*` come from the History adapter. `src/card.tsx` is a React card with a few [dials](../../docs/dials.md).

It also frames `frame.html` from a second origin (`127.0.0.1` when you open `localhost`). The framed page calls `exposeFrame`, so `webview.*` reads and drives it.

```sh
(cd ../.. && bun install && bun run build)   # the page uses this repo's build
npm install
npx agent-bridge daemon &                      # in another terminal
npm run dev                                    # open http://localhost:5173
npx agent-bridge list
npx agent-bridge call demo.hello '"you"'
npx agent-bridge call demo.png '"hi"'          # saves the PNG and prints its path
npx agent-bridge call dial.highlight card.radius   # outlines the card
npx agent-bridge call webview.snapshot         # the framed page
npx agent-bridge call webview.fill '"Name"' '"Ada"'
npx agent-bridge call nav.navigate '"/settings"'
npx agent-bridge call nav.current
npm run check:release                          # the release build holds none of the bridge
```

For a page opened from another machine, start the daemon with `--host 0.0.0.0 --token <secret>` and run the page with `VITE_AGENT_BRIDGE_TOKEN=<secret> npm run dev`.
