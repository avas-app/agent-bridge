<!-- Generated from docs/adapters.md. Edit that file, not this one; run `bun run generate`. -->

# Adapters

## Where each adapter works

An adapter that can't run somewhere warns once in the console
(`agent-bridge: <adapter> needs <needs>; its tools are off here`) and its tools
throw (`<tool> is not available here: needs <needs>`) instead of failing quietly.
`*.restore` tools never throw for that, so `bridge.restore` stays clean.
The check is for the API an adapter needs, not the platform. An app can guard
its own tools the same way with `requires` from the package root.

| Adapter | React Native | Expo web (react-native-web) | Web page |
| --- | --- | --- | --- |
| `tanstack-query`, `zustand`, `redux`, `jotai` | yes | yes | yes |
| `async-storage` | yes | yes | yes (pass a web storage) |
| `storage`, `store` | yes | yes | yes |
| `web-storage` | no | yes | yes |
| `network`, `realtime`, `ably`, `socket.io`, `websocket`, `eventsource` | yes | yes | yes |
| `device.offline`, `device.setTime`, `device.restore` | yes | yes | yes (`offline` with NetInfo needs React Native) |
| `history-router`, `next-router`, `react-router` | no | yes (not `next-router`) | yes |
| `device.openUrl`, `device.appState` | yes | yes | no |
| `device.notification`, `device.sms` | yes | needs the native module | no |
| `react-native-mmkv` | yes | yes (v3+ web build, localStorage) | yes |
| `secure-store` | yes | no | no |
| `react-native-webview` | yes | no WebViews yet | no WebViews yet |
| `expo-router` | yes | yes | no |
| `react-navigation` | yes | yes | no |

## react-native-nitro-fetch

`fetch` imported from `react-native-nitro-fetch` is not the global one, so `net.*` and strict mode can't see it. Wrap it once and use the wrapped one everywhere:

```ts
import { fetch as nitroFetch } from 'react-native-nitro-fetch'
import { wrapFetch } from '@avasapp/agent-bridge/network'

export const apiFetch = wrapFetch(nitroFetch)
```

Arguments, `init` options such as `stream` included, reach nitro-fetch as they are. Release builds return `nitroFetch` itself. Wrap the library's own `fetch`, not a helper around it: a helper that builds the URL or awaits something first is logged and matched as two requests, the helper's arguments and the real one. In dev builds, calling `wrapFetch` also starts logging global `fetch` and `XMLHttpRequest`.

- Only `fetch` is covered. `prefetch`, `prefetchOnAppStart`, `nitroFetchOnWorklet` and nitro-fetch's `XMLHttpRequest` are not logged, mocked or blocked.
- A `stream: true` response body is not logged.
- Mocked and blocked replies are the platform's `Response`, not nitro-fetch's: `url` is empty, and on React Native there may be no `body` stream or `bytes()`, so code that reads a stream needs the real server.

## Your own storage or store

`createStorageTools` takes any storage that holds strings under keys. `read`, `write`, `remove` and `keys` may be async.

```ts
import { createStorageTools } from '@avasapp/agent-bridge/storage'

const cache = new Map<string, string>()

// cache.list, cache.get, cache.set, cache.delete, cache.restore
const cacheTools = createStorageTools({
  name: 'cache',
  keys: () => [...cache.keys()],
  read: (key) => cache.get(key),
  write: (key, value) => cache.set(key, value),
  remove: (key) => cache.delete(key),
  redact: ['token'],
})

// in AgentBridge: tools: { ...cacheTools }
```

`redact` names the keys that hold secrets (a list, a function of the key, or `true` for all): they print as `[redacted, N chars]`, and `get` shows one with `{full:true}`.

Give each storage its own name: one name is one backend. Tools rebuilt under a name share its pending changes, and every tool, `restore` included, calls through the functions of the newest build, so a value captured at render is fine. Pass `target` (the object behind `read` and `write`, e.g. an MMKV instance) so a swapped storage is noticed; without it the name is trusted to mean one storage, and two storages under it are not told apart.

A build with another `target` (none counts as one) is taken as is while nothing is pending, e.g. after a Fast Refresh re-runs `new MMKV()`. With changes pending, the name's tools throw `<name> now points at another storage while N change(s) are pending; run <name>.restore or bridge.restore first, or reload`, and nothing is written to the new storage. `restore` then drops the undo and returns `{restored: 0, skipped, reason, dropped: true}`; running it again cannot bring those values back. A key still being written when `restore` runs stays pending: run it again.

`createStoreTools` takes any store with a whole state to read and replace:

```ts
import { createStoreTools } from '@avasapp/agent-bridge/store'

// cart.get, cart.set, cart.commit, cart.restore
const cartTools = createStoreTools({
  name: 'cart',
  get: () => cartStore.state,
  set: (state) => cartStore.replace(state),
  redact: ['token'],
})
```

Name each store: `name` defaults to `store`, which is also the zustand adapter's prefix. One name is one backend, and `target` and Fast Refresh work as they do for storage (the dropped result is `{restored: [], skipped, reason, dropped: true}`). `get` and `set` come from the newest build, so a React state store can pass the value from the render. `set` must replace the state, not merge into it, so restore can remove a key the agent added. `cart.set` shallow-merges an object into the state (any other value replaces it), and each key is restored on its own: one the app changed after the agent is left alone and returned as `{restored, skipped}`. Pass `subscribe` for a store that only loads once something subscribes.

## Web storage

`localStorageTools()` and `sessionStorageTools()` from `@avasapp/agent-bridge/web-storage` work on the page's storage; `{ redact: ['token'] }` hides secrets as above. Where reading the storage throws (some privacy modes) they warn once and are off. If access is lost after a change, `restore` drops the undo and returns `{restored: 0, skipped, reason, dropped: true}`.



## Web routers

All three give the same tools and the same route: `pathname`, `href` (with the query and hash), `params` (the query's, plus path params from Next and React Router) and `canGoBack`. `nav.navigate` takes a path and `{replace:true}`, waits for the screen, and adds a `warning` if the app ended somewhere else. `nav.back` returns the route, or `false` when there is nowhere to go. `canGoBack` comes from the browser's Navigation API. Without it, the History and Next adapters only know about entries the History adapter pushed (React Router keeps its own count), and say `false` when they can't tell.

```ts
import { historyRouterTools } from '@avasapp/agent-bridge/history-router'
startAgentBridge({ tools: historyRouterTools() })
```

The History adapter is for single-page apps with no router library, or with one that listens to `popstate`: it calls `pushState`, then fires `popstate` (and `hashchange` when only the hash differs). For Next and for React Router data routers use their adapters below. In a React app, `nav.navigate` adds a `warning` when the URL changed but nothing rendered.

```tsx
'use client'
import { useNextRouterTools } from '@avasapp/agent-bridge/next-router'
import { useAgentBridge } from '@avasapp/agent-bridge/web'
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation'

export function AgentBridge() {
  const tools = useNextRouterTools({
    router: useRouter(),
    pathname: usePathname(),
    searchParams: useSearchParams(),
    params: useParams(),
  })
  useAgentBridge({ tools })
  return null
}
```

Render it in the root layout, so it stays mounted across pages, inside `<Suspense>` as `useSearchParams` needs.

```ts
import { reactRouterTools } from '@avasapp/agent-bridge/react-router'
const router = createBrowserRouter(routes)
startAgentBridge({ tools: reactRouterTools(router) })
```

## Your own router

`createNavTools` makes the same tools from four functions. `subscribe` must call its listener once the route has changed; `current` returns the route above. Add `reset` to get `nav.reset`.

```ts
import { createNavTools } from '@avasapp/agent-bridge/navigation'

const tools = createNavTools({
  current: () => ({ pathname: app.path, href: app.path, params: {}, canGoBack: app.depth > 0 }),
  navigate: (to, options) => app.go(to, options?.replace),
  back: () => app.back(),
  subscribe: (listener) => app.onRouteChange(listener), // returns an unsubscribe
})
```
