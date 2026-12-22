# @avasapp/agent-bridge

Let coding agents drive a running app directly: Expo or React Native, a React web page, NitroUI, or a native iOS or Android app. Seed data, flip flags, fake realtime messages, navigate and check the screen in **milliseconds**, without tapping through the app. It works alongside device tools such as [agent-device](https://github.com/callstack/agent-device) and [Argent](https://github.com/software-mansion/argent): they open the app and handle native UI, and agent-bridge handles everything inside the app. Use it from a shell, from [flows](docs/flows.md) or as an [MCP server](docs/mcp.md).

![The same checks with agent-device alone (22.4 s) and with agent-bridge (1.4 s): hide a tab, turn on dark mode, fill in a form, seed data, fake a live message and undo it all](examples/expo/media/demo.gif)

The same 19 checks on [the example app](examples/expo), at real speed: 22.4 s with agent-device alone, 1.4 s with agent-bridge. With [Argent](https://github.com/software-mansion/argent) instead of agent-device it is [17.1 s against 1.4 s](examples/expo/media/demo-argent.gif) while screen recording (Argent alone takes 11.6 s without the recorder). On [a web page](examples/web-demo) the same checks take 0.6 s with agent-bridge and 8.0 s with [Playwright MCP](https://github.com/microsoft/playwright-mcp) alone. Most calls take a few milliseconds ([benchmarks](docs/benchmarks.md)).

Works on Expo (dev-tools socket) and on bare React Native (CDP over Metro). Nothing ships to users: every entry point compiles to an empty stub in release builds, and `agent-bridge assert-absent` checks a JS bundle, APK, AAB, IPA or .app in CI ([security](docs/security.md)). Not React Native? Read [native iOS](docs/ios.md), [native Android](native/android/README.md), [NitroUI](docs/nitro-ui.md) or [web pages](docs/web.md).

## What's in it

| Package | For |
|---|---|
| [`@avasapp/agent-bridge`](https://www.npmjs.com/package/@avasapp/agent-bridge) (npm) | The in-app runtime for React Native, Expo, web pages and NitroUI; [adapters](docs/adapters.md); the CLI, flows, daemon and [MCP server](docs/mcp.md) |
| [`@avasapp/agent-bridge/dom`](docs/webviews.md#iframes) | Iframes: `exposeFrame` in the framed page, `registerFrame` in the parent, and `createDom` |
| [`/navigation`, `/history-router`, `/next-router`, `/react-router`](docs/adapters.md#web-routers) | `nav.*` for web routers, or for any router you describe |
| [`/storage`, `/store`, `/web-storage`](docs/adapters.md#your-own-storage-or-store) | Tools for your own storage or store, and `localStorage` and `sessionStorage` |
| [`/websocket`, `/eventsource`](docs/realtime.md#websocket-and-eventsource) | Realtime tools for an app's own `WebSocket` or `EventSource` |
| [`@avasapp/agent-bridge-nitro`](packages/nitro) (npm) | Native scroll, swipe and pan for NitroUI apps |
| [`AgentBridge`](docs/ios.md) (Swift package) | Native UIKit and SwiftUI apps |
| [`agent-bridge`](native/android/README.md) (Kotlin, JitPack) | Native Android apps, Views and Compose |
| [Agent skill](skills/agent-bridge/SKILL.md) | Tells Claude Code, Cursor, Codex and other agents when and how to drive the app |

Apps that have no Metro or debugger (web pages, NitroUI, native apps) dial out to `agent-bridge daemon` over [a small WebSocket protocol](docs/protocol.md), so a client in another language can join too.

## Install

```sh
npx @avasapp/agent-bridge init
```

Run it in the app. It installs the package, writes a dev-only `src/dev/agent-bridge.tsx` wired for the libraries it finds, adds a smoke flow and the agent skill, and prints the two lines to paste into your root component. Agents run it as `init --json`; see [the CLI](docs/cli.md#init).

### Manual setup

```sh
bun add -d @avasapp/agent-bridge   # or npm / yarn / pnpm
```

The package ships an agent skill that tells your agent when and how to drive the app. Add it to Claude Code, Cursor, Codex and other agents:

```sh
npx skills add avas-app/agent-bridge
```

In Claude Code you can install it as a plugin instead:

```
/plugin marketplace add avas-app/agent-bridge
/plugin install agent-bridge@agent-bridge
```

## In the app

Mount the hook in a file that only runs in development. You choose every tool; [adapters](docs/adapters.md) for common libraries are one import away.

```tsx
import { cdpTransport, useAgentBridge } from '@avasapp/agent-bridge'
import { expoTransport } from '@avasapp/agent-bridge/expo'
import { queryTools } from '@avasapp/agent-bridge/tanstack-query'
import { storeTools } from '@avasapp/agent-bridge/zustand'
import { mmkvTools } from '@avasapp/agent-bridge/react-native-mmkv'
// import { asyncStorageTools } from '@avasapp/agent-bridge/async-storage'
// import { secureStoreTools } from '@avasapp/agent-bridge/secure-store'
// import { reduxTools } from '@avasapp/agent-bridge/redux'
// import { jotaiTools } from '@avasapp/agent-bridge/jotai'
import { routerTools } from '@avasapp/agent-bridge/expo-router'
import { networkTools } from '@avasapp/agent-bridge/network'
import { router, useNavigationContainerRef } from 'expo-router'

export function AgentBridge() {
  const queryClient = useQueryClient()
  useAgentBridge({
    name: 'my-app',
    transports: [expoTransport(), cdpTransport()],
    tools: {
      ...queryTools(queryClient),
      ...storeTools(
        { settings: useSettingsStore, auth: useAuthStore },
        // Masks these paths in every store.* output; `store.set` and
        // `store.call` never echo the whole store. An action's return value
        // is matched by store path only if it is a piece of the state itself,
        // not a copy; use a hook function for those.
        { redact: { auth: ['accessToken', 'refreshToken', 'user.phone'] } },
      ),
      ...mmkvTools({ storage }),
      // Redux and Jotai state often holds tokens: add `redact` before wiring them.
      // ...reduxTools(store, { redact: { auth: ['token'] } }),
      // ...jotaiTools(getDefaultStore(), { user: userAtom }),
      // AsyncStorage and SecureStore often hold tokens: wire them only if you accept that.
      // ...asyncStorageTools(AsyncStorage),
      // ...secureStoreTools(SecureStore, ['authToken'], { keychainService: 'auth' }),
      ...routerTools(router, { navigation: useNavigationContainerRef() }),
      ...networkTools(),
      // Your own tools: any function, JSON in and out.
      'auth.signIn': (session) => signInWith(session),
    },
  })
  return null
}
```

Every app also gets `screen.snapshot` (one short line per element), `screen.press` (taps, long presses, Switch toggles), `screen.fill`, `screen.setValue` (Switch, Slider, Picker, SegmentedControl), `screen.scroll`, `screen.waitFor`, `screen.findText`, `app.reload`, and `bridge.restore` to undo everything the agent changed, even across a reload in a session. On React Native and NitroUI, `diag.tree`, `diag.inspect` and `diag.renders.*` show the React tree, a component's props and hooks, and why it re-rendered. See [built-in tools and restore](docs/built-in-tools.md), including how to give agents your own hooks and register their undo.

Most flows need the app in a known state first, such as a user signed in locally with every request mocked. Define that once as a [scenario](docs/scenarios.md).

Apps reach the agent over one of three transports: `expoTransport()` (Expo's dev server), `cdpTransport()` (Metro's debugger, the default) or `daemonTransport()`, which dials out to [`agent-bridge daemon`](docs/daemon.md) and needs neither.

## On a web page

```tsx
import { useAgentBridge } from '@avasapp/agent-bridge/web'
import { queryTools } from '@avasapp/agent-bridge/tanstack-query'

useAgentBridge({ name: 'my-site', tools: { ...queryTools(queryClient) } })
```

Run `agent-bridge daemon` and open the page. The adapters and the `screen.*` tools work on any react-dom page, Next.js and Vite included, and production builds resolve the entry to an empty stub. `agent-bridge run flows/ --open <url>` opens the page in a headless browser, runs the flows and closes it. [Dials](docs/dials.md) work on web pages too (`dials serve --open <url>`). Web routers, `localStorage`, `WebSocket` and `EventSource` have [adapters](docs/adapters.md#where-each-adapter-works), and an iframe is reached with [`/dom`](docs/webviews.md#iframes). See [web pages](docs/web.md) for pages on another host or `https://`.

## From the agent

```sh
npx @avasapp/agent-bridge session start            # hold one connection; call/tools/run reuse it
npx @avasapp/agent-bridge tools
npx @avasapp/agent-bridge call scenario.apply '["signedIn", {"user": {"name": "Ada"}}]'
npx @avasapp/agent-bridge call query.pin '[["features"], {"beta": false}]'
npx @avasapp/agent-bridge call screen.press '"add-plant"'
npx @avasapp/agent-bridge call screen.waitFor '"Name is required"'
npx @avasapp/agent-bridge run flows/add-plant.flow.mjs --strict   # fail if the app logged an error
npx @avasapp/agent-bridge run flows/ --bail                        # every *.flow.mjs in order, restore after each
npx @avasapp/agent-bridge session stop             # runs bridge.restore, then disconnects
```

Agents should run `./node_modules/.bin/agent-bridge` rather than `npx`, which is slower and can print npm warnings into their output. See [the CLI](docs/cli.md) for flows, batch mode, the REPL, sessions and the `connect()` client. Agents that prefer MCP tools to a shell can run `agent-bridge mcp`; see [the MCP server](docs/mcp.md).

No device tool is needed. Pair one (such as agent-device or Argent) with the bridge for what it can't reach: system alerts, permission prompts, the keyboard, screenshots, and one real tap per flow. Argent's tap, swipe, screenshot and UI tree tools work next to the bridge as they are. Its debugger tools do too on Expo apps (the bridge uses the dev-tools socket) and on React Native 0.85 and later, which let several debuggers attach. Before 0.85, Metro's debugger socket takes one client at a time, so a bare React Native app on `--transport cdp` and a tool that holds the debugger open (Argent's debugger tools, React Native DevTools) can take it from each other.

The screen tools measure with Fabric, so they need React Native's New Architecture; on the old one the tools that need positions fail with an error that says so (`snapshot {all: true}` and `findText` still return text, without rects).

## Docs

- [Built-in tools and restore](docs/built-in-tools.md)
- [Native iOS apps](docs/ios.md): the `AgentBridge` Swift package
- [Native Android apps](native/android/README.md): the `agent-bridge` Kotlin library, and [what its screen tools reach](docs/android.md)
- [The CLI and the client](docs/cli.md): init, doctor, arguments, batch and REPL, the activity hook, the runtime and `connect()`
- [Sessions](docs/sessions.md): one connection for all of an agent's calls, and what survives a reload
- [Flows](docs/flows.md): run checks without a model in the loop, and where flows go
- [MCP server](docs/mcp.md): serve the app's tools as MCP tools
- [Daemon](docs/daemon.md): for apps with no Metro or debugger
- [Troubleshooting](docs/troubleshooting.md): the messages the CLI and daemon report, and their fixes
- [Dials](docs/dials.md) (beta): tune values live in a web panel, then write them into source
- [Scenarios](docs/scenarios.md): signed-in state, strict network, fixtures, gates
- [Adapters](docs/adapters.md): TanStack Query, Zustand, Redux, Jotai, MMKV, AsyncStorage, SecureStore, Expo Router, React Navigation, web routers, web storage, network. An adapter that needs an API the platform lacks warns once and its tools throw a clear error; [where each one works](docs/adapters.md#where-each-adapter-works)
- [WebViews](docs/webviews.md)
- [NitroUI](docs/nitro-ui.md): drive a NitroUI dev build through the daemon
- [Web pages](docs/web.md): Next.js, Vite or any React page: adapters, `screen.*`, images, `https://`
- [Realtime](docs/realtime.md): Ably, socket.io, `WebSocket`, `EventSource`, any other library
- [Device events](docs/device-events.md): deep links, app state, offline, push notifications, OTP SMS, the clock
- [The app ↔ daemon protocol](docs/protocol.md): for a client in another language
- [Security and release builds](docs/security.md)
- [Benchmarks](docs/benchmarks.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT © Avas Enterprises
