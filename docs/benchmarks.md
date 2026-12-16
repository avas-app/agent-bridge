# Benchmarks

![The same checks with agent-device alone (22.4 s) and with agent-bridge (1.4 s): hide a tab, turn on dark mode, fill in a form, seed data, fake a live message and undo it all](../examples/expo/media/demo.gif)

The same checks on [the example app](../examples/expo) in Expo Go, both at real speed, all on one Mac:

- **agent-device alone** ([`demo-agent-device.mjs`](../examples/expo/flows/demo-agent-device.mjs)) taps and types through the UI, edits the fake backend and reloads to change the flag and the data, and asks the realtime server to push a message.
- **agent-device + agent-bridge** ([`demo.flow.mjs`](../examples/expo/flows/demo.flow.mjs)) makes each change with one call, then undoes them all with `bridge.restore`.

[Argent](https://github.com/software-mansion/argent) 0.32.0 gets the same comparison, Argent alone against Argent + agent-bridge on one Mac, simulator and Metro (a different simulator from the agent-device recording, so compare within each pair; [`demo-argent.mjs`](../examples/expo/flows/demo-argent.mjs) against the same `demo.flow.mjs`):

![The same checks with Argent alone (17.1 s) and with Argent + agent-bridge (1.4 s)](../examples/expo/media/demo-argent.gif)

| Take | Wall time |
| --- | --- |
| Argent alone, while screen recording | 16.4 s and 17.1 s (two takes, 20 steps) |
| Argent alone, not recording | 11.6 s and 11.7 s |
| Argent + agent-bridge, while screen recording | 1.38 s |

Argent does the taps and typing with a `describe` lookup and a `gesture-tap` per element, and `await-ui-element` for the checks. Its `debugger-reload-metro` leaves Expo Go 57 with "Cannot find native module 'ExpoAsset'", and opening the project URL again does not reload, so the reload is `shake` plus a tap on the dev menu's Reload button. The two reloads (about 1.5 s each, plus 1.4–4.5 s for the app to come back) are most of the time. Argent alone takes 20 steps against agent-bridge's 19 plus `bridge.restore`. Full-size clips: [Argent](../examples/expo/media/demo-argent.mp4), [Argent + agent-bridge](../examples/expo/media/demo-argent-bridge.mp4), [side by side](../examples/expo/media/demo-argent-x.mp4).

agent-device 0.21.15 won't press or fill most of this screen by selector on the iOS 27 simulator ([callstack/agent-device#2996](https://github.com/callstack/agent-device/issues/2996)), so the agent-device side looks up each element's frame and taps its centre. That adds one lookup per tap or fill.

| Call | Round trip |
| --- | --- |
| `bridge.ping` | 1–4 ms |
| `screen.findText`, `screen.waitFor` (already there) | 3–9 ms |
| `screen.fill`, `screen.press` | 20–120 ms, render included |
| `query.pin`, `store.call`, `router.navigate` | 11–55 ms, render included |
| 19 steps, no pauses | 1.3–1.5 s wall, 0.9 s of it waiting on the fake backend |

```
19 steps with agent-bridge:       1.4 s wall
same checks, agent-device alone:  22.4 s wall
same flow from another machine:   ~57 ms per call (network)
same screen check via a11y tree:  450–970 ms
```

## Web pages

![The same checks with Playwright MCP alone (8.0 s) and with agent-bridge (0.6 s)](../examples/web-demo/media/demo-web.gif)

The same checks on a web page ([examples/web-demo](../examples/web-demo)), in headless Chrome on one Linux box, with a fake backend that answers after 150 ms:

- **Playwright MCP 0.0.86 alone** ([`demo-playwright-mcp.mjs`](../examples/web-demo/demo-playwright-mcp.mjs)) looks up refs in a snapshot, clicks and types, changes the fake backend and reloads for the flag and the data, and has the backend push the message. It has 18 steps: without the bridge there is no muting the live feed.
- **agent-bridge** ([`demo.flow.mjs`](../examples/web-demo/flows/demo.flow.mjs)) makes each change with one call and undoes them with `bridge.restore`.

| Take | Wall time |
| --- | --- |
| Playwright MCP alone | 8.3–9.1 s, 8.6 s mean (5 runs) |
| agent-bridge | 617–645 ms (5 runs), 0.46 s of it waiting on the fake backend |

Playwright MCP waits about 0.5 s for the page to settle after each click, which is most of its time. Single calls through one `agent-bridge run` connection, 200 each: `bridge.ping`, `query.get`, `store.get` 0.3–0.9 ms median, under 1.6 ms at p95; a tool returning a PNG data URL 1.3 ms median.

## CLI overhead

Every CLI call is a new process. Measured on one Linux box (machine-dependent), that is roughly 90–100 ms with the bin and 280–320 ms through `npx` (about 55 and 250 ms with a session running), all of it startup rather than the bridge. For a timing check, or more than a handful of calls, write a flow file and use `agent-bridge run` (see [the CLI](cli.md#flows)).

Measured against the fake Metro used in the tests (Node 24, the built CLI, 30 calls): 665 ms per call for separate `call`s, 54 ms per call with a session running; a batch of 30 through a session took 80 ms in total (about 2.7 ms per call, one process start included), and a direct batch adds about 0.3 ms per call after its single 660 ms start.

## Transports

| | Expo dev-tools socket | CDP |
| --- | --- | --- |
| Round trip, local | 0.5 ms | 1.3 ms |
| Emoji in payloads | yes | yes (escaped for you) |
| Works with | Expo CLI | any RN app on Metro |

`connect()` tries Expo first and falls back to CDP.
