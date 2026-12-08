plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    `maven-publish`
}

android {
    namespace = "com.avasapp.agentbridge"
    compileSdk = 36
    defaultConfig {
        minSdk = 21
        consumerProguardFiles("consumer-rules.pro")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    publishing { singleVariant("release") { withSourcesJar() } }
    sourceSets["test"].kotlin.srcDir("../api-test/kotlin")
    testOptions { unitTests.isIncludeAndroidResources = true }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
    explicitApi()
}

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    compileOnly("androidx.recyclerview:recyclerview:1.4.0")
    compileOnly("androidx.compose.ui:ui:1.8.3")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.15.1")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("androidx.recyclerview:recyclerview:1.4.0")
    testImplementation("androidx.viewpager2:viewpager2:1.1.0")
    testImplementation("androidx.compose.ui:ui:1.8.3")
    testImplementation("androidx.compose.foundation:foundation:1.8.3")
    testImplementation("androidx.compose.ui:ui-test-junit4:1.8.3")
    testImplementation("androidx.compose.ui:ui-test-manifest:1.8.3")
}

// Only the tests have @Composable code; the plugin would add $stable fields to the public API.
configurations.matching { it.name.startsWith("kotlinCompilerPluginClasspath") && it.name.endsWith("UnitTest") }.configureEach {
    project.dependencies.add(name, "org.jetbrains.kotlin:kotlin-compose-compiler-plugin-embeddable:2.2.21")
}

tasks.withType<Test>().configureEach {
    testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    systemProperty("agentBridge.fixtures", rootDir.resolve("../../protocol/fixtures").path)
    systemProperty("agentBridge.consumerRules", projectDir.resolve("consumer-rules.pro").path)
}

publishing {
    publications {
        register<MavenPublication>("release") {
            artifactId = "agent-bridge"
            afterEvaluate { from(components["release"]) }
        }
    }
}
