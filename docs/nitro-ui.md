# NitroUI

`@avasapp/agent-bridge/nitro-ui` drives a [NitroUI](https://github.com/margelo/nitro-ui) dev build. NitroUI has no Metro or debugger, so the app dials out to [`agent-bridge daemon`](cli.md#daemon). Written against NitroUI 0.3.

## Setup

```sh
bun add @avasapp/agent-bridge nitro-ui-core nitro-ui-dev nitro-networking nitro-ui-renderer
```

```tsx
import { useAgentBridge } from '@avasapp/agent-bridge/nitro-ui'

export function App() {
  useAgentBridge({
    name: 'my-app',
    tools: { 'counter.set': (value: number) => setCount(value) },
  })
  // ...
}
```

Then run `agent-bridge daemon` on the dev machine, start the app, and use `agent-bridge devices`, `call`, flows or the MCP server as usual.

The app dials `ws://<dev server host>:8099`, taken from the NitroUI server it loaded its code from. For an Android device or emulator that reaches the dev server through `adb reverse`, also run `adb reverse tcp:8099 tcp:8099`. When the daemon runs with `--host` and `--token`, pass `transports: [daemonTransport({ token })]`.

## Import order

Import `@avasapp/agent-bridge/nitro-ui` statically, in a module that `src/index.tsx` imports, so it runs before `registerApp` or `renderRoot`. The bridge finds the screen by watching React's commits, and a screen that rendered before the import and never updates again is not seen. A lazy `require` or an import from inside an effect is too late.

## What works

| Tool | On NitroUI |
|---|---|
| `screen.snapshot`, `screen.findText`, `screen.waitFor` | `Text`, views with a tap or long-press recognizer (buttons) and `TextInput`, with window rects |
| `screen.press` | calls the tap recognizer's `onTap(recognizer, view)` with `recognizer.state` reading `Ended`; a long press with `minimumPressDuration = 0` and no tap runs as below |
| `screen.press` with `{"long":true}` | calls `onLongPress` twice, with `recognizer.state` reading `Began` then `Ended` |
| `screen.fill` | `onBeforeTextChange`, then `setText`, then `onTextChanged`. It fails when `onBeforeTextChange` rejects the edit, and `filled` is the text the input kept. NitroUI inputs have no submit event, so press the submit button instead of `{"submit":true}` |
| `screen.scroll`, `{"scroll":true}` | with [`@avasapp/agent-bridge-nitro`](#scroll-swipe-and-pan): moves the native scroll view of a `ScrollView`, as in React Native |
| `screen.swipe`, `screen.pan` | with the same package, see [below](#scroll-swipe-and-pan) |
| `app.reload` | reloads the runtime from the same dev server |
| Your own tools, `app.restore`, `logs.*`, scenarios | as in React Native |

Screens under a modal are listed as disabled, as are views inside one with `isUserInteractionEnabled` off. NitroUI has no getter for `setHidden`, so a view hidden through its ref is still listed.

NitroUI views have no `testID` or accessibility props: target inputs by placeholder and everything else by text.

## Scroll, swipe and pan

NitroUI has no scroll API, so these need the native package in a debug build:

```sh
bun add -d @avasapp/agent-bridge-nitro && bun run nitro-ui prepare
```

The package ships no generated code: `nitro-ui prepare` (your `postinstall`) runs nitrogen for it.

To keep the Kotlin out of a release APK altogether, add this to the app's R8 rules (the example's `android/app/proguard-rules.pro`). Without it the code is still there but refuses to run:

```
-assumevalues class com.margelo.nitro.agentbridge.Gate {
  boolean active() return false;
}
```

Rebuild the app once. Without the package, `screen.scroll`, `screen.swipe`, `screen.pan` and `{"scroll":true}` fail with an error that names it. The package does nothing in release builds (Swift under `#if DEBUG`, Kotlin behind the debuggable flag), and the JS side finds it through Nitro's registry, so an app without it starts as before.

- `screen.scroll` and `{"scroll":true}` work as in React Native: `{to}`, `{toEnd}`, `{toStart}`, `{by}`. The native module finds the `UIScrollView` or Android scroll view under the middle of the `ScrollView` and moves it.
- `screen.swipe` and `screen.pan` take what they take on Android: a direction (`"up"`, the way the finger moves) or `{from: [x, y] | target, to: [x, y] | by: [dx, dy] | direction, distance}`, then `{duration, steps}`. Swipe lasts 250 ms and pan 600 ms by default.
- `screen.pan` on a view with a `PanGestureRecognizer` calls `onPan` with `Began`, `Changed` for each step and `Ended`; `recognizer.translation(view)` and `velocity(view)` read the distance so far. Anywhere else it drags a finger, like `screen.swipe`.
- A finger drag sends touch events through the window on Android. On iOS it moves the scroll view under the start point, because synthesizing touches needs private API; a swipe that does not start on a scroll view fails. The offset moves in `steps` writes over `duration`, so `onScroll` fires on each; there is no fling on iOS (Android has one), and the reply says `via: "scroll"`.
- The module is on only when the build configuration defines `DEBUG`; a custom dev configuration such as "Staging" that maps to release reports it disabled.

Rows a `List` has not rendered are not in the snapshot. The React Native adapters (network mocks, storage, navigation, dials) don't apply.

## Release builds

NitroUI inlines `process.env.NODE_ENV` in production bundles, so a release build gets empty stubs. Check the JS or Hermes bytecode bundle:

```sh
npx @avasapp/agent-bridge assert-absent path/to/main.hbc
```

## Example

[`examples/nitroui`](../examples/nitroui) has a counter, a form, a long-press item, a draggable box and a long list. It uses the library from this repo:

```sh
bun install && bun run build
cd examples/nitroui && bun install && bun run start
```

Run `bun install` there again after rebuilding the library.
