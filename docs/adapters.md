# Adapters

| Import | Tools | Needs |
| --- | --- | --- |
| `@avasapp/agent-bridge/tanstack-query` | `query.list` `get` `set` `pin` `unpin` `unpinAll` `refetch` `invalidate` `restore` | your `QueryClient` |
| `@avasapp/agent-bridge/zustand` | `store.list` `get` `set` `call` `restore` | your stores |
| `@avasapp/agent-bridge/redux` | `redux.list` `get` `dispatch` `set` `commit` `restore` | your Redux or Redux Toolkit store, and `bridgeReducer()` around its root reducer |
| `@avasapp/agent-bridge/jotai` | `jotai.list` `get` `set` `commit` `restore` | a Jotai store and the atoms you name |
| `@avasapp/agent-bridge/react-native-mmkv` | `mmkv.list` `keys` `get` `set` `delete` `restore` | your MMKV instances |
| `@avasapp/agent-bridge/async-storage` | `asyncStorage.list` `get` `set` `delete` `restore` | your AsyncStorage |
| `@avasapp/agent-bridge/secure-store` | `secureStore.list` `get` `set` `delete` `restore` | `expo-secure-store` and the keys your app uses |
| `@avasapp/agent-bridge/web-storage` | `localStorage.list` `get` `set` `delete` `restore`, and the same for `sessionStorage.*` | a page's `localStorage` / `sessionStorage` |
| `@avasapp/agent-bridge/storage` | `<name>.list` `get` `set` `delete` `restore` | `createStorageTools`, for [your own storage](#your-own-storage-or-store) |
| `@avasapp/agent-bridge/store` | `<name>.get` `set` `commit` `restore` | `createStoreTools`, for [your own store](#your-own-storage-or-store) |
| `@avasapp/agent-bridge/expo-router` | `router.navigate` `push` `replace` `back` `dismiss` `dismissAll` `current` | `router` and `useNavigationContainerRef()` from expo-router |
| `@avasapp/agent-bridge/react-navigation` | `nav.navigate` `push` `replace` `popTo` `back` `popToTop` `current` | your container ref (`createNavigationContainerRef()`), for apps on `@react-navigation/native` without expo-router |
| `@avasapp/agent-bridge/history-router` | `nav.navigate` `back` `current` | nothing: the History API, see [Web routers](#web-routers) |
| `@avasapp/agent-bridge/next-router` | `nav.navigate` `back` `current` | `useRouter()`, `usePathname()` and `useSearchParams()` from next/navigation |
| `@avasapp/agent-bridge/react-router` | `nav.navigate` `back` `current` | your data router (React Router 6.4+) |
| `@avasapp/agent-bridge/navigation` | `nav.navigate` `back` `current`, and `reset` if you give one | your own router's functions |
| `@avasapp/agent-bridge/react-native-webview` | `webview.list` `snapshot` `press` `fill` `waitFor` `url` `reload` `messages` `message` `send` `receive` `restore` | `useWebViewTools` on each WebView, see [WebViews](webviews.md) |
| `@avasapp/agent-bridge/network` | `net.log` `entry` `waitFor` `mock` `mockFromLog` `mocks` `unmock` `strict` `clear` `restore` | nothing: patches `fetch` and `XMLHttpRequest` in dev |
| `@avasapp/agent-bridge/ably` | `realtime.channels` `log` `emit` `mute` `unmute` `connection` `restore` | your Ably `Realtime` client, see [Realtime](realtime.md) |
| `@avasapp/agent-bridge/socket.io` | `realtime.channels` `log` `emit` `mute` `unmute` `connection` `restore` | your socket.io `Socket` |
| `@avasapp/agent-bridge/websocket` | `realtime.channels` `log` `emit` `mute` `unmute` `connection` `restore` | your `WebSocket`, see [Realtime](realtime.md#websocket-and-eventsource) |
| `@avasapp/agent-bridge/eventsource` | `realtime.channels` `log` `emit` `mute` `unmute` `connection` `restore` | your `EventSource` |
| `@avasapp/agent-bridge/device` | `device.openUrl` `appState` `offline` `notification` `setTime` `sms` `restore` | see [Device events](device-events.md) |
| `@avasapp/agent-bridge/realtime` | `realtime.channels` `log` `emit` `mute` `unmute` `restore` | two lines in your own subscribe function |

<!-- agent:start -->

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

`redact` names the keys that hold secrets (a list, a function of the key, or `true` for all): they print as `[redacted, N chars]`, and `get` shows one with `{full:true}`.<!-- agent:skip:start --> Restore works like `asyncStorage.restore` below.<!-- agent:skip:end -->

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

<!-- agent:skip:start -->
## Details

**Redux and Jotai.** They have their own prefixes (`redux.*`, `jotai.*`), so mounting them next to `storeTools` never clashes with `store.*`, and each has its own snapshot and `restore`. Both snapshot on the agent's first change (`redux.set`/`redux.dispatch`, `jotai.set`), `bridge.restore` puts it back, `*.commit` drops a snapshot, and `bridge.pending` shows what a restore would change. `redact` is by slice or atom name: `{ auth: ['token', 'user.phone'] }`, `{ session: true }` for a whole slice or atom, or a hook `(name, path, value)` that is also called for the whole value with path `''`.

`reduxTools(store, { redact })` works with `configureStore` or `createStore`. `redux.get` reads the whole state or a path from a slice (`redux.get auth user.name`, with `{pick}` and `{keys}` as in `store.get`). `redux.dispatch '{"type":"cart/add","payload":"apple"}'` sends a plain action through your reducers and middleware (no thunks; types starting `@@agent-bridge/` are reserved) and returns `{changed: [slices]}`. `redux.set auth '{"token":"abc"}'` merges into a slice without running your reducers. `set` and `restore` replace the state through one action that `bridgeReducer` handles, so wrap the root reducer where the store is created (and again after `store.replaceReducer`, which drops the wrapper). The action carries no state, so redux-logger, devtools and Reactotron never see your tokens; they see one `@@agent-bridge/replace` action. In release builds `bridgeReducer` returns the reducer unchanged. Without the wrapper they fail with that instruction and change nothing. `redux.set` merges into object slices only; array slices are refused.

```ts
const store = configureStore({ reducer: bridgeReducer(rootReducer) })
// in AgentBridge: tools: { ...reduxTools(store, { redact: { auth: ['token'] } }) }
```

Restore is per slice for `redux.set`: each slice is snapshotted the first time `redux.set` changes it, and restore puts back only those, so changes the app made to other slices meanwhile stay. A slice the app changed after the agent set it (a rotated token) is left alone and returned as `{restored, skipped: [slices]}`. `redux.dispatch` can't know what an action touches, so its first call snapshots the whole state and restore puts all of it back, including what the app changed in other slices after that. Prefer `redux.set` when you only need a value. State listeners, sagas and listener middleware see the replace action, not the actions that were undone, so side effects they started are not undone.

With redux-persist, put `bridgeReducer` inside `persistReducer`: `persistReducer(config, bridgeReducer(rootReducer))`. Then the saved copy follows a restore, because persistReducer sees a real state change. `_persist` is never snapshotted or put back. Snapshots live in memory: **restore before reloading**, since the saved copy keeps what the agent set until then.

`jotaiTools(store, { user: userAtom, count: countAtom }, { redact })` takes the store your app uses (`getDefaultStore()`, or the one under your `Provider`) and the atoms to expose by name. `jotai.list` returns each as `read-write` or `read-only` (a derived atom with no `write`). `jotai.get user name` reads a value or a path and awaits async atoms. `jotai.set count 5` sets a writable atom and returns its new value; a read-only atom is refused. A writable derived atom is set and restored through its own `write`. An atom is snapshotted on its first `jotai.set`; `jotai.restore` sets each back, newest first, and if one fails the rest are still restored and the error names it. The snapshot of an atom is read after mounting it, so `atomWithStorage` snapshots the stored value (set and restore write through to the storage). If its storage is async (AsyncStorage) and the atom isn't mounted yet, `jotai.get` it first. After each write the adapter reads the atom back: `jotai.set` refuses an atom whose value isn't the one sent (an action atom `atom(null, write)` or `atomWithReducer`: its write already ran and can't be undone, so leave those out and use your own tool), and a restore write that doesn't take is reported as failed and stays pending. An atom the app changed after the agent set it is left alone and returned as `{restored, skipped}`. Snapshots are kept by atom name, so a Fast Refresh that makes new atom objects still restores to the atom now under that name. The store must be the one your atoms live in: `<Provider>` without a `store` prop creates its own, out of reach of `getDefaultStore()`, so pass `<Provider store={store}>`. `atomFamily` members can't be named, and a derived atom that exposes a redacted atom's value is not hidden: redact it too.

`asyncStorage.list` returns `{total, keys}` with each value cut to 200 characters (`{limit}` defaults to 50, `{prefix}` filters keys); `asyncStorage.get` returns the whole string. Pass the storage object the app uses: AsyncStorage v3's `createAsyncStorage('name')` instances are separate from the default export. Both storages are async, and `*.restore` waits for each write. A restore puts back each key the agent changed to what it held before the agent's first write to it, and deletes keys that did not exist; keys it can't put back stay pending and the call throws. A key the app has written since the agent did (a rotated token, a persisted blob) is left alone and returned as `{restored, skipped: [keys]}`. These originals live in memory: **restore before reloading**. A JS reload loses them while the values stay on disk, and `app.reload` replies with `lost` naming the restores still pending. `set` needs a key and a value (use `delete` to remove one).

SecureStore holds secrets, so `secureStore.get` returns `[redacted, N chars]` unless you pass `{full:true}`, and `bridge.pending` only says that something is pending. `secureStore.set` and `delete` can still change them, so wire it only in dev builds you trust. SecureStore cannot list its keys: `secureStoreTools(SecureStore, ['authToken'], options)` takes the keys your app uses for `secureStore.list` (set or not, and length, never the value); any other key is reachable by name with `secureStore.get`. `options` must match what the app passes to SecureStore, or the tools see a different item: one object (`{keychainService: 'auth'}`), or a function of the key for mixed options. Every read, write, delete and restore uses them, so a restored secret keeps its `keychainAccessible` and `requireAuthentication`. Keys with `requireAuthentication` show `{authRequired: true}` in `list` and are not read there, because a read prompts for Face ID or fails on a simulator without biometrics; the first `set` or `delete` of such a key still reads it once to save the old value, and changes nothing if that read fails.

A pin keeps seeded data in place through refetches until you unpin it. `net.mock('/inbox', { status: 500 })` or `{ offline: true }` fails a route (the newest mock is tried first; `{ priority }` reorders mocks from the same source); `net.entry <id>` returns a logged request with whole bodies and its headers (any header whose name contains auth, cookie, token, secret, session, password, signature or api-key is cut unless you pass `{"full": true}`: Authorization keeps only its scheme word, others at most 4 characters and a quarter of the value) and `net.mockFromLog <id> [patch]` turns its response into a mock; apps can fake a whole backend with `mockRequests` or `mockApi` from the same import, and turn on strict mode with `strictNetwork` (see [Scenarios](scenarios.md)).

**Matching requests.** A string match is a URL substring, so `"/orders"` also answers `/orders/5/items`. For anything exact use the object form, where every key given must match: `{ path: "/orders/:id" }` matches the whole path on any host and ignores the query (`:name` is one segment, `*` the rest, a trailing slash is optional either way, `/` matches a bare host, `:name` counts only as a whole segment so `/items:batchGet` is literal, matching ignores case and also tries the percent-decoded URL, no `?`, `#` or spaces; a relative URL without a leading `/` or a `//host/...` URL is not matched); `{ body: { status: "open" } }` matches a JSON request body that contains those keys (objects by key, arrays by length and position, other values by `===`; form and binary bodies never match); `{ graphql: "GetUser" }` matches a request whose `operationName` is that, in a single JSON body or the `?operationName=` query (a batched array body does not match; match it with `body`). `url` and `method` work as before. `net.mock` and `net.mocks` return `matches`, the mock in words. A body check needs the request body: for `fetch(new Request(...))` it is read from a clone, but only when its content type is JSON or text (binary bodies are never read or logged), and a mock with only `body` or `graphql` (no `url` or `path`) looks at every request, so it makes every such Request wait for that read. `net.mockFromLog` on a POST whose body was not kept returns a `warning`: the mock then matches every operation to that URL. `net.waitFor` returns once the response body has been read. In strict mode, a request that only matched mocks by URL is blocked, the error names those mocks, and `net.strict` lists blocked GraphQL requests by operation.

`net.waitFor(match, { timeoutMs?, status?, sinceId? })` waits for a request that matches the same way to finish and returns its entry. Requests already in the log count, so pass `sinceId` (an id from `net.log`) to ignore older ones. Body and graphql matches need the logged request body (JSON up to 1 MB; a Request object's body is logged only when a mock read it). `networkTools({ logSize })` sets how many requests the log keeps (default 100).

`router.navigate`, `push` and `replace` need the navigation container to wait for the new screen. They then return the route the app ended on, an object like `router.current`'s (not the href string they used to return), throw if it landed on `+not-found`, and add a `warning` when the route is not the href: a different path, or a `?key=value` of the href missing from the route's params (a redirect, or nothing happened). Before the container has mounted they return `{href, warning}`.

**React Navigation.** `navTools(navigationRef)` is for apps that use `@react-navigation/native` directly. Its tools are `nav.*`, not `router.*`, so it never clashes with `routerTools` if both are mounted. `nav.navigate Profile '{"id":3}'` goes to a route by name (and params; `{"screen": "Name"}` params reach a nested screen). In a stack, React Navigation 7 pushes unless that screen is already focused, so use `nav.popTo` (v7 only) to go back to an earlier one. `nav.push` and `nav.replace` act on the focused stack and throw when the focused navigator is tabs or a drawer, because the action would reach a parent. `nav.back` pops once. `nav.popToTop` pops the nearest stack and does nothing when it is already at its first screen, so it never pops a parent. Each waits for the new screen and returns the route the app ended on: `{ name, params, path, stack, canGoBack }`, where `path` is the names from the root navigator down to the screen and `stack` is the nearest stack's screens. A `warning` says so when the screens asked for (the whole `screen` chain) are not at the end of the path, or when `push`/`replace` changed nothing. An unknown name throws and lists the known names (those in the navigators mounted now); a screen in a navigator that has not been opened yet needs `nav.navigate Parent '{"screen":"Name"}'`. Pass `getStateFromPath` from `@react-navigation/native` and your `linking` object, with a `config`, to let `nav.navigate` take a path like `/post/7` or a URL starting with one of `linking.prefixes`. With a static config or `linking: { enabled: 'auto' }` there is no `config` to pass, so paths throw: use route names.

```ts
// in AgentBridge: tools: { ...navTools(navigationRef, { linking, getStateFromPath }) }
```

**Modals.** `router.back` pops the navigator and knows nothing about modals or sheets your app renders itself, so it can pop the screen under an open one. `router.dismiss` and `router.dismissAll` close route-based modals. For app-rendered modals there is no reliable way to press hardware back from JS (iOS has no back button, and Android's `BackHandler` cannot be fired from outside), so register a tool with your own modal system and let the agent call it:

```ts
// in AgentBridge: tools: { ...routerTools(router, { navigation }), 'modal.close': () => modalStore.getState().closeTop() }
```

<!-- agent:skip:end -->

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

<!-- agent:end -->
