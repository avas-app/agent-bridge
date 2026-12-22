# @avasapp/agent-bridge-nitro

## 0.2.0

### Minor Changes

- iOS: a swipe drags with real touch events. It reaches any view, fires real recognizers and flings; it used to move the scroll view under the start point and fail anywhere else. Release builds have none of the touch code. Rebuild the app, and use it with `@avasapp/agent-bridge` 0.11.0 or later so the reply says `via: "touch"`.

## 0.1.0

### Minor Changes

- New: `@avasapp/agent-bridge-nitro`, a native module for NitroUI debug builds. With it, `screen.scroll`, `{scroll:true}`, `screen.swipe` and `screen.pan` work on NitroUI. It does nothing in release builds.
