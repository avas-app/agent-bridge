# Native iOS apps

The `AgentBridge` Swift package connects a UIKit app to `agent-bridge daemon`. iOS 15 or later.
In Release every call does nothing.

The bridge is compiled in wherever `DEBUG` is defined. Custom configurations (for example
"Staging") must not define `DEBUG`, or the bridge goes live in them.

Add `https://github.com/avas-app/agent-bridge` as a package dependency, version 0.10.0 or later
(earlier versions don't have the package), and link the `AgentBridge` product. In a `Package.swift`:

```swift
.package(url: "https://github.com/avas-app/agent-bridge", from: "0.10.0")
```

Then start it:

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
`defaults.get` / `defaults.set` / `defaults.remove` / `defaults.restore`, `link.open`, and
`screen.snapshot` / `screen.press` / `screen.fill` / `screen.scroll` with the
[same targets](built-in-tools.md) as React Native.

`bridge.restore` puts back the values the agent changed, also after a relaunch of the same app
version. A key the app has written since is left alone and reported as `skipped`. The journal
and the install id are files in Application Support; keys starting with `agentBridge.` are refused.

The screen tools read UIKit views: `accessibilityIdentifier` is the `testID`. `{long:true}`
isn't supported. A press is refused (unless `force`) when the view that would take it, or one
above it, is disabled or takes no touches. Segmented controls, steppers, sliders and date
pickers can't be pressed.

## SwiftUI

SwiftUI content is read from its accessibility tree (`source: "swiftui"`): identifier → `testID`,
label → `text` or `label`, value → `value`, traits → kind, `disabled` and `selected`. Press uses
`accessibilityActivate()`. A `TextField` is the UITextField SwiftUI draws it with, so `screen.fill`
works. `List` rows that SwiftUI has not rendered are not in the tree; `{scroll:true}` pages for them.

One control is listed once: when both engines report it (same frame ± 1 pt, compatible role; or a
SwiftUI toggle over its `UISwitch`), the one that can act is kept. A blank `List` row cell is dropped when something in it can be pressed or
filled; otherwise it takes the row's text, so pressing the text selects the row.

## Gestures

`screen.swipe` and `screen.pan` send real touches, so scroll views, page controllers and
`UIPanGestureRecognizer` views react. Both take a direction or `{from, to | by | direction, distance}`,
then `{duration, steps}`, as on Android. A swipe lifts at speed and flings; a pan rests before it
lifts. `screen.press` taps with a touch when a view has only a tap recognizer (`via: "touch"`).

## Network mocks

`net.mock`, `net.mocks`, `net.unmock` and `net.restore` work like the React Native ones, without
handlers, `net.log` and `net.strict`. They answer `URLSession.shared` as it is; a session built from
a custom configuration needs `AgentBridge.configure(config)` first. A request no mock matches goes
to the network. `bridge.restore` removes the mocks.

## Private APIs

The accessibility automation flag and the touch synthesis use private APIs (the same ones KIF and
EarlGrey use). They live only in the `AgentBridgeDebugAX` target, which is empty unless `DEBUG` is
defined, and every symbol is looked up at runtime: a missing one gives an error, not a crash.
`native/apple/scripts/check-release.sh` checks that a Release build has none of their names.

## Example

```sh
cd examples/ios
xcodegen generate
xcodebuild test -project AgentBridgeExample.xcodeproj -scheme AgentBridgeExample \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro'
```

`native/apple/scripts/check-release.sh` builds the example for the simulator in Debug and Release
and checks that the bridge and the private-API names are only in the Debug app.
