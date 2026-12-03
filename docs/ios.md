# Native iOS apps

The `AgentBridge` Swift package connects a UIKit app to `agent-bridge daemon`. iOS 15 or later.
In Release every call does nothing.

Add the repository as a package dependency and link the `AgentBridge` product:

```swift
import AgentBridge

AgentBridge.register("store.set", description: "Set a value: [key, value].") { args in
    try store.set(args)
    return true
}
AgentBridge.registerRestore("store", pending: { store.isDirty ? true : nil }) {
    store.reset()
    return true
}
AgentBridge.start() // ws://localhost:8099; AgentBridge.start(url:token:) for another daemon
```

Tools run on the main actor; `registerOffMain` runs one off it. `AgentBridge.logError` sends an
error with the next reply.

The app's `Info.plist` needs `NSAppTransportSecurity` → `NSAllowsLocalNetworking`. A real device
also needs `NSLocalNetworkUsageDescription`, the Mac's URL and a daemon started with `--host` and `--token`.

## Built-in tools

`bridge.ping`, `bridge.tools`, `bridge.logs`, `bridge.pending`, `bridge.restore`, `app.info`,
`defaults.get` / `defaults.set` / `defaults.remove` (undone by `bridge.restore`), `link.open`, and
`screen.snapshot` / `screen.press` / `screen.fill` / `screen.scroll` with the
[same targets](built-in-tools.md) as React Native.

The screen tools read UIKit views: `accessibilityIdentifier` is the `testID`. SwiftUI content is
not listed yet. A view driven only by a gesture recognizer can't be pressed, and `{long:true}`
isn't supported.

## Example

```sh
cd examples/ios
xcodegen generate
xcodebuild test -project AgentBridgeExample.xcodeproj -scheme AgentBridgeExample \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro'
```
