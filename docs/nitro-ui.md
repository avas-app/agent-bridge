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
| `app.reload` | reloads the runtime from the same dev server |
| Your own tools, `app.restore`, `logs.*`, scenarios | as in React Native |

Screens under a modal are listed as disabled, as are views inside one with `isUserInteractionEnabled` off. NitroUI has no getter for `setHidden`, so a view hidden through its ref is still listed.

NitroUI views have no `testID` or accessibility props: target inputs by placeholder and everything else by text.

## Not yet

`screen.scroll`, `screen.swipe`, `screen.pan` and `{"scroll":true}` fail with an error; use [agent-device](https://github.com/callstack/agent-device) for those. Rows a `List` has not rendered are not in the snapshot. The React Native adapters (network mocks, storage, navigation, dials) don't apply.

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
