# Android

`agent-bridge` (Kotlin) drives a native Android debug build through [`agent-bridge daemon`](cli.md#daemon). Setup and the Gradle coordinates are in [native/android](../native/android/README.md). This page covers what the screen and network tools can reach.

## Compose

Compose screens are read from the merged semantics tree, the way `compose-ui-test` reads it, and show up in `screen.snapshot` with `source: "compose"`, beside any View nodes in the same window.

| Compose | Snapshot |
|---|---|
| `Modifier.testTag` | `testID` |
| `contentDescription` | `label` |
| `Text`, `EditableText` | `text`, or `value` (and `placeholder` from the label text) on an input |
| `OnClick`, `OnLongClick`, a role (button, checkbox, switch, radio, tab) | `button`, with `role`, `checked`, `selected` |
| `SetText` | `input` |
| `Disabled`, `InvisibleToUser` | `disabled`, `hidden` |

- `screen.press` runs the node's `OnClick` (or `OnLongClick` with `{long:true}`) and refuses a disabled node unless `{force:true}`. `screen.fill` runs `SetText`; `{submit:true}` runs the field's IME action.
- `screen.scroll` and `{scroll:true}` use `ScrollBy` and `ScrollToIndex`, so a `LazyColumn` row that isn't composed yet is paged to. For a lazy list, `offset` and `max` count items, not points.
- Only the merged tree is read: a `testTag` on a child of a clickable parent that merges its children is not listed.
- Compose is optional. The library only touches Compose classes when the app has them, and a Compose version it can't read falls back to plain views with a warning in logcat.

## Gestures

`screen.swipe` and `screen.pan` send a MotionEvent sequence (down, steady moves, up) through the root view, so RecyclerView flings, ViewPager page changes and Compose `draggable` / `pointerInput` all react.

```json
["up"]
[{"from": "box", "by": [120, 0]}]
[{"from": [200, 600], "to": [200, 200]}, {"duration": 400, "steps": 20}]
```

- The first argument is a direction (`"up"` is the way the finger moves, so it scrolls a list down) or `{from, to | by | direction, distance}`. `from` is a point in dp or a target; give exactly one of `to`, `by` or `direction`.
- Without `from`, a direction swipe is centred on the screen. `distance` defaults to 60% of the screen, or of the `from` element.
- A swipe lasts 250 ms and flings; a pan lasts 600 ms. Both take `{duration, steps}` as the second argument.

## Network mocks

Add the interceptor to the app's `OkHttpClient`:

```kotlin
OkHttpClient.Builder().addInterceptor(AgentBridge.okHttpInterceptor()).build()
```

It does nothing in a release build (`agent-bridge-noop` returns a pass-through) and until the bridge starts. A request no mock matches goes to the network.

- OkHttp is the app's to bring: `agent-bridge-noop` only compiles against it, so a release build of an app without OkHttp doesn't pull it in. `agent-bridge` (debug) uses OkHttp for its own socket and adds it as an implementation dependency.
- The log keeps a body only for text, JSON or form content of a known length up to 64 KB, so streams (SSE, long polls) and downloads reach the app untouched; other entries carry a `note`. A request body is read only on the same terms, never for multipart, one-shot or unknown-length bodies.
- `AgentBridge.stop()` drops the mocks and the log; `net.restore` removes only the mocks, like the React Native tool.

`net.mock`, `net.mocks`, `net.unmock`, `net.log`, `net.entry`, `net.clear` and `net.restore` match the [React Native tools](built-in-tools.md): same match keys (`"/path"`, `{url, path, method, body, graphql}`), responses (`{status, json, body, headers}` or `{offline:true}`) and options (`times`, `delayMs`, `priority`). `bridge.restore` removes the mocks. `net.strict`, `net.waitFor` and `net.mockFromLog` are not there yet.
