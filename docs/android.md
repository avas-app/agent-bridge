# Android

`agent-bridge` (Kotlin) drives a native Android debug build through [`agent-bridge daemon`](cli.md#daemon). Setup and the Gradle coordinates are in [native/android](../native/android/README.md). This page covers what the screen and network tools can reach.

## Views

- A view is listed when it is an input or a control, has text or a content description, or has a `testID`. A container (other than a scrollable or a `WebView`) or a button's part that has only a resource id gets no line in a text snapshot, but `within`, targets and the JSON snapshot still find it; a string tag always lists.
- A clickable view with no click listener is listed as a button only if it has a content description or is a `Button`, spinner or action-menu view. `screen.press` runs `performClick` and, when that returns false, tries the clickable views around it. A disabled one is refused unless `{force:true}`.
- `screen.press` and `screen.fill` take `{within: target}` to search only inside one element, such as one of two lists.
- `{scroll:true}` pages each scrollable in turn (vertical ones first, largest first) until the target renders, and puts back those it did not find it in.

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
- `screen.scroll` and `{scroll:true}` use `ScrollBy` and `ScrollToIndex`, so a `LazyColumn` row that isn't composed yet is paged to. For a lazy list or pager, `offset` and `max` are Compose's own numbers, not points: a lazy list or grid reports about item index × 500 plus the pixels into that item, a pager reports pixels.
- A link inside a `Text` is listed as a button named by its words.
- Views inside an `AndroidView` sit under its Compose ancestors, so `within` its `testTag` and `{scroll:true}` reach them.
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
- Both return once the lists and views under the starting point stop moving, or after about 1 second.

## Network mocks

Add the interceptor to the app's `OkHttpClient`:

```kotlin
OkHttpClient.Builder().addInterceptor(AgentBridge.okHttpInterceptor()).build()
```

It does nothing in a release build (`agent-bridge-noop` returns a pass-through) and until the bridge starts. A request no mock matches goes to the network.

- OkHttp is the app's to bring: `agent-bridge-noop` only compiles against it, so a release build of an app without OkHttp doesn't pull it in. `agent-bridge` (debug) uses OkHttp for its own socket and adds it as an implementation dependency.
- The log keeps a text, JSON or form response body: up to 64 KB when its length is known, and when it is not (chunked, or gzip that OkHttp unpacks) the first 64 KB, copied as the app reads it, so a body the app never reads is not logged; the entry says `pending` while the app is still reading, and notes a body it closed early. Event streams, binary bodies, bodies of unknown length with no `Content-Type` and bodies the app asked to receive encoded are not kept; those entries carry a `note`. A request body is read only for text of a known length up to 64 KB, never for multipart or one-shot bodies.
- `AgentBridge.stop()` drops the mocks and the log; `net.restore` removes only the mocks, like the React Native tool.

`net.mock`, `net.mocks`, `net.unmock`, `net.log`, `net.entry`, `net.clear` and `net.restore` match the [React Native tools](built-in-tools.md): same match keys (`"/path"`, `{url, path, method, body, graphql}`), responses (`{status, json, body, headers}` or `{offline:true}`) and options (`times`, `delayMs`, `priority`). `bridge.restore` removes the mocks. `net.strict`, `net.waitFor` and `net.mockFromLog` are not there yet.
