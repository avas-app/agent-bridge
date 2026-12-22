# agent-bridge for Android

Lets `agent-bridge` drive a native Android debug build through `agent-bridge daemon` ([protocol](../../docs/protocol.md)). Views and Compose.

## Install

`minSdk` 21 or higher.

```kotlin
// settings.gradle.kts
dependencyResolutionManagement { repositories { maven("https://jitpack.io") } }

// app/build.gradle.kts
debugImplementation("dev.avas.agent-bridge:agent-bridge:0.10.0")
releaseImplementation("dev.avas.agent-bridge:agent-bridge-noop:0.10.0")
```

The version is an [agent-bridge release](https://github.com/avas-app/agent-bridge/releases), 0.10.0 or later. JitPack builds a version the first time someone asks for it, so that first sync can take several minutes.

If the group doesn't resolve, use `com.github.avas-app.agent-bridge`.

Android blocks cleartext sockets, so allow them to the dev machine in `src/debug/AndroidManifest.xml`:

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:networkSecurityConfig="@xml/agent_bridge_network_security" />
</manifest>
```

## Use

```kotlin
class App : Application() {
    override fun onCreate() {
        super.onCreate()
        AgentBridge.register("cart.add", "Add an item: [id]") { args ->
            cart.add(args[0].jsonPrimitive.content)
            JsonNull
        }
        AgentBridge.registerRestore("cart", pending = { cart.changed }) { cart.reset(); JsonNull }
        AgentBridge.start(this)
    }
}
```

Tools run on the main thread unless you pass a `dispatcher`.

An emulator reaches the daemon at `ws://10.0.2.2:8099`. A device needs `adb reverse tcp:8099 tcp:8099`, or `AgentBridge.start(this, url = …, token = …)`; add any other host to your own network security config.

Built in: `bridge.*`, `app.info`, `prefs.get/set/remove`, `link.open`, `screen.snapshot/press/fill/scroll/swipe/pan`, and `net.*` for requests through `AgentBridge.okHttpInterceptor()`. See [docs/android.md](../../docs/android.md). A view's `testID` is its string tag, else its resource id name ([which views are listed](../../docs/android.md#views)).

## Develop

```sh
./gradlew :agent-bridge:test :agent-bridge-noop:test apiCheck
./gradlew apiDump # after a deliberate API change; both dumps must stay identical
./gradlew -p ../../examples/android installDebug
```
