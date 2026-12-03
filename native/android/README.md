# agent-bridge for Android

Lets `agent-bridge` drive a native Android debug build through `agent-bridge daemon` ([protocol](../../docs/protocol.md)). Views today; Compose comes next.

## Install

```kotlin
// settings.gradle.kts
dependencyResolutionManagement { repositories { maven("https://jitpack.io") } }

// app/build.gradle.kts
debugImplementation("com.github.avas-app.agent-bridge:agent-bridge:<tag>")
releaseImplementation("com.github.avas-app.agent-bridge:agent-bridge-noop:<tag>")
```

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

Built in: `bridge.*`, `app.info`, `prefs.get/set/remove`, `link.open`, and `screen.snapshot/press/fill/scroll`. A view's `testID` is its string tag, else its resource id name.

## Develop

```sh
./gradlew :agent-bridge:test :agent-bridge-noop:test
./gradlew -p ../../examples/android installDebug
```
