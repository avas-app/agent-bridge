<!-- Generated from docs/web.md. Edit that file, not this one; run `bun run generate`. -->

# Web pages

`@avasapp/agent-bridge/web` exposes tools from a page in a browser: a Next.js or Vite app, or a dev tool such as a preview that frames another app. The page dials out to [`agent-bridge daemon`](https://github.com/avas-app/agent-bridge/blob/main/docs/cli.md#daemon), and agents call its tools through the CLI, flows or the MCP server as usual. It imports no React Native, and React only for `useAgentBridge`.

## Setup

```ts
import { startAgentBridge } from '@avasapp/agent-bridge/web'

startAgentBridge({
  name: 'preview',
  tools: {
    'preview.route': (path: string) => router.push(path),
    'preview.screenshot': async () => ({ image: await toPng(frame) }),
  },
})
```

In React, `useAgentBridge({ name, tools })` does the same while the component is mounted. Then run `agent-bridge daemon` and open the page. `agent-bridge devices` shows it with runtime `web`.

The page dials `ws://<page hostname>:8099`. Pass `transports: [daemonTransport({ url })]` for another address. `https://` pages need the daemon behind a TLS proxy ([below](#a-page-on-another-host)): browsers block `ws://` from an `https://` page, except on `localhost`.

## Navigation

`nav.navigate`, `nav.back` and `nav.current` come from a [web router adapter](adapters.md#web-routers): the History API, Next's app router or React Router. Use the History API one only without a router library, or with one that listens to `popstate`; Next and React Router have their own.

```ts
import { historyRouterTools } from '@avasapp/agent-bridge/history-router'

startAgentBridge({ tools: { ...historyRouterTools(), ...tools } })
```

## A page on another host

Without a token the daemon listens on `127.0.0.1` and refuses pages whose origin isn't `localhost`. For a page served from another name, such as `http://devbox:3000` opened on a laptop, run the daemon on a reachable address with a token, and give the page the same token:

```sh
agent-bridge daemon --host 0.0.0.0 --token "$AGENT_BRIDGE_TOKEN"   # at least 16 characters
```

```ts
import { daemonTransport, startAgentBridge } from '@avasapp/agent-bridge/web'

startAgentBridge({
  transports: [daemonTransport({ token: process.env.NEXT_PUBLIC_AGENT_BRIDGE_TOKEN })],
  tools,
})
```

Pick a fixed token rather than `--token auto`, so a daemon restart doesn't need a page rebuild. The token sits in the dev bundle, so keep the daemon on a network you trust, such as Tailscale ([security](https://github.com/avas-app/agent-bridge/blob/main/docs/security.md)). A page opened through an SSH forward at `http://localhost:<port>` needs no token: forward 8099 too.

On an `https://` page, put the daemon behind TLS too. With Tailscale, `serve` gives both a real certificate on the machine's tailnet name:

```sh
agent-bridge daemon --token "$AGENT_BRIDGE_TOKEN"
tailscale serve --bg --https=8443 http://127.0.0.1:3000   # the page
tailscale serve --bg --https=8444 http://127.0.0.1:8099   # the daemon
```

```ts
daemonTransport({ url: 'wss://devbox.<tailnet>.ts.net:8444', token })
```

`next dev` serves its dev files only to listed origins, so add `allowedDevOrigins: ['devbox.<tailnet>.ts.net']` to `next.config`.

## Iframes

A page framed by yours, on any origin, is read and driven with the `webview.*` tools: [Iframes](webview.md#iframes).

## Images

A tool returns an image as a data URL in `image`. Other fields stay as data:

```ts
'preview.screenshot': async () => ({ image: canvas.toDataURL('image/png'), width: 390, height: 844 })
```

The MCP server hands it to the agent as an image. `agent-bridge call` writes it to a file and prints `{ path, mimeType, bytes }` in its place; `--out shot.png` picks the file. PNG, JPEG, WebP and GIF work, up to about 12 MB of base64 (the daemon's 16 MB frame).

## Built-in tools

`bridge.*`, `app.reload` (reloads the page), `app.restore`, `bridge.logs` and `scenario.*` work as in an app.

`screen.snapshot`, `findText`, `waitFor`, `press`, `fill`, `setValue` and `scroll` work on a React page rendered with react-dom, with no hand-written DOM tools. The page needs no React DevTools hook: the bridge finds React's roots on their container elements.

- Targets: `data-testid` is the `testID`; `aria-label`, `aria-labelledby` and a `<label>` (wrapping or `for=`) are the label; `placeholder` and the text work as they do in an app.
- `press` clicks the element, so React's handlers and the browser's link and form defaults run. It works on buttons, links, `role=button|link|tab|menuitem|checkbox|switch`, checkboxes, radios, `<summary>` and anything with `onClick`. `disabled` and `aria-disabled` are refused; `aria-hidden` and `hidden` content is left out.
- `fill` sets the value the way a keystroke does, so `onChange` runs. `{submit:true}` submits the form (or sends Enter when there is none).
- `setValue` flips a checkbox, radio or `role=switch` with `true`/`false`, and picks a `<select>` option by value.
- Passwords, one-time codes and PINs are shown as `[hidden]`.
- Not handled: `contenteditable`, and anything inside an iframe or shadow root ([iframes](webview.md#iframes) have their own tools).

`screen.capture` and `diag.*` are left out. Take a screenshot with your browser tool. A page can still add its own tools for what an agent should read or do.

## Network mocking

`@avasapp/agent-bridge/network` works in a page: `networkTools()` patches the page's `fetch` and `XMLHttpRequest`, so `net.mock`, `net.log`, `net.waitFor` and `net.strict` answer and read its requests as they do in an app ([details](adapters.md)).

```ts
import { networkTools } from '@avasapp/agent-bridge/network'
import { startAgentBridge } from '@avasapp/agent-bridge/web'

startAgentBridge({ name: 'preview', tools: { ...networkTools() } })
```

A `WebSocket` or `EventSource` is not covered: see [the websocket and eventsource adapters](realtime.md#websocket-and-eventsource).

## Release builds

The `/web` entry's `production` export condition (`/dom` works the same way) gives an empty stub and its `development` condition the ESM build. Vite and webpack set one of them by themselves (Next.js too, on either bundler; webpack's `mode: 'none'` counts as `production`). Rollup's node-resolve 16 sets one unless your `exportConditions` already names one: it follows the `NODE_ENV` environment variable and picks `production` when that is unset, so run a dev build with `NODE_ENV=development`.

A bundler that sets neither, such as esbuild or Bun.build, gets the CommonJS file and has to do one of these:

- pass the condition: esbuild `--conditions=production` (or `development`), Bun.build `conditions: ['production']`;
- replace `process.env.NODE_ENV`: esbuild `--define:process.env.NODE_ENV='"production"'`, Rollup `@rollup/plugin-replace`. `bun build` replaces it with `development` unless told otherwise.

With neither, a page that has no `process` gets the stub, but the bridge's code is still in the bundle. In a Node server bundle, also set `NODE_ENV=production` at runtime.

In a React Native or Expo app, never add `development` or `production` to Metro's `unstable_conditionNames`: it makes `/web` and `/dom` skip the release gate.

Check the output with `agent-bridge assert-absent dist/assets/*.js` (Vite) or `$(find .next/static -name "*.js")` (Next.js). [examples/web](https://github.com/avas-app/agent-bridge/blob/main/examples/web) is a working page, and [examples/web-demo](https://github.com/avas-app/agent-bridge/blob/main/examples/web-demo) runs [the benchmark](https://github.com/avas-app/agent-bridge/blob/main/docs/benchmarks.md#web-pages) on one.
