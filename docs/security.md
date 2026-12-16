# Security and release builds

## What runs where

- **On your machine:** `agent-bridge run` and `runFlow` run the flow module you point them at, with your permissions, the same as `node flow.mjs`. Only run flows you'd run as scripts. In CI, don't run flows from untrusted forks with secrets in the environment, as with any test.
- **In the app:** the bridge only calls tools and scenarios the app registered. Arguments and scenario options arrive as JSON data. Over CDP the client evaluates one fixed call with the message as a JSON string; the Expo transport sends plain JSON. Nothing the agent sends is evaluated as code.
- **Who can reach it:** anyone who can reach Metro's debugger can already run any code in a dev build. The bridge adds no new way in, and release builds carry none of it (`assert-absent` checks).

## The daemon

`agent-bridge daemon` listens on `127.0.0.1` with no token, and refuses web pages from other origins. Any other `--host` needs `--token` (at least 16 characters; `--token auto` makes a random one), a wrong one is answered only after 500 ms, an address that sends 5 wrong ones is locked out for a minute (doubling each time), each remote address may hold only 4 sockets before hello (apps on this machine never share that pool), and the socket is plain `ws://`, so keep it on a network you trust (such as Tailscale). The CLI side is a unix socket only your user can open.

## Iframes

`exposeFrame` lets the listed parent origins read and drive a framed page, and `registerFrame` lists the frame origins it trusts. Both refuse `'*'` and opaque (`'null'`) origins, and every message carrying a token, URL, fill text, snapshot or log is posted to an exact origin. Only a data-less probe uses `'*'`. See [WebViews](webviews.md#iframes).

## Storage values

`mmkv.get` and `asyncStorage.get` return values as they are, so wire only storage without secrets. `secureStore.get` returns `[redacted, N chars]` unless called with `{full:true}`, `secureStore.list` never shows values, and `bridge.pending` shows no keys or values for it. `secureStore.set` and `secureStore.delete` still work, and `*.restore` keeps the old value in memory until it runs. `agent-bridge init` leaves all of these commented out.

## Release builds

Every entry point is gated on `process.env.NODE_ENV`, like `react/index.js`: Metro inlines it and a release bundle gets empty stubs. The native libraries are compiled out of release builds: [iOS](ios.md) under `#if DEBUG`, [Android](../native/android/README.md) through the `-noop` artifact, [NitroUI](nitro-ui.md) as its page describes. Check what you ship in CI:

```sh
npx @avasapp/agent-bridge assert-absent path/to/main.jsbundle
npx @avasapp/agent-bridge assert-absent app-release.apk
npx @avasapp/agent-bridge assert-absent app-release.aab
npx @avasapp/agent-bridge assert-absent build/MyApp.xcarchive   # or MyApp.ipa, MyApp.app
```

It exits 1 and names the file that holds a marker:

| Marker | Means |
|---|---|
| `@avasapp/agent-bridge/runtime` | the JS runtime |
| `@avasapp/agent-bridge/dials` | the dials code |
| `AGENT_BRIDGE_NATIVE_RUNTIME` | the Swift package or Kotlin library |
| `AGENT_BRIDGE_NITRO_NATIVE` | `@avasapp/agent-bridge-nitro`'s native code |

Every file in an APK, AAB, IPA, zip or `.app` is searched, including zips inside them (3 levels); an AAB's `BUNDLE-METADATA` and an archive's dSYMs are not, since they don't ship. A passing run says how many files and how much code it read.

What it can't check is an error, not a pass: an archive with no app code, an app without its main executable, an encrypted binary (an IPA downloaded from the App Store: check the one you upload), a compressed or tar file, an empty file, and any other file that isn't a JS bundle (`.js`, `.cjs`, `.mjs`, `.jsbundle`, `.bundle`, `.hbc` or Hermes bytecode).
