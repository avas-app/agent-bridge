plugins {
    id("com.android.library") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.21" apply false
}

// JitPack serves a multi-module build under <group>.<repo>; locally and in composite builds it is com.avasapp.
val jitpackGroup: String? = System.getenv("JITPACK")?.let { "${System.getenv("GROUP")}.${System.getenv("ARTIFACT")}" }

subprojects {
    group = jitpackGroup ?: "com.avasapp"
    version = System.getenv("VERSION") ?: "0.0.0-SNAPSHOT"
}
