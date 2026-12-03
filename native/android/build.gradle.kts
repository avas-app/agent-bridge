plugins {
    id("com.android.library") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.21" apply false
    id("org.jetbrains.kotlinx.binary-compatibility-validator") version "0.18.1"
}

// JitPack serves a multi-module build under <group>.<repo>; locally and in composite builds it is the custom domain's.
val jitpackGroup: String? = System.getenv("JITPACK")?.let { "${System.getenv("GROUP")}.${System.getenv("ARTIFACT")}" }

subprojects {
    group = jitpackGroup ?: "dev.avas.agent-bridge"
    version = System.getenv("VERSION") ?: "0.0.0-SNAPSHOT"
}

// apiCheck holds each module to its own dump; this holds the two dumps to each other.
val apiMatch by tasks.registering {
    val real = file("agent-bridge/api/agent-bridge.api")
    val noop = file("agent-bridge-noop/api/agent-bridge-noop.api")
    doLast { check(real.readText() == noop.readText()) { "agent-bridge and agent-bridge-noop expose different APIs: compare $real and $noop" } }
}
subprojects { tasks.matching { it.name == "apiCheck" }.configureEach { dependsOn(apiMatch) } }
