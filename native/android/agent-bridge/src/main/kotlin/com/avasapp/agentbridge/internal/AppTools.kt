package com.avasapp.agentbridge.internal

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Build
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The host the daemon is reachable at: the emulator's alias for the dev machine, else `adb reverse`. */
internal fun defaultHost(): String {
    val emulator = Build.HARDWARE in listOf("ranchu", "goldfish") ||
        Build.FINGERPRINT.startsWith("generic") ||
        Build.PRODUCT.startsWith("sdk")
    return if (emulator) "10.0.2.2" else "localhost"
}

internal fun JsonArray.string(index: Int, what: String): String =
    requireNotNull((getOrNull(index) as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotEmpty() }?.content) { what }

@Suppress("DEPRECATION")
internal fun Context.versionCode(): Long {
    val info = packageManager.getPackageInfo(packageName, 0)
    return if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
}

internal fun installAppTools(registry: Registry, context: Context) {
    registry.builtin("app.info", "The app's package, version, device and screen size in dp.", maxArgs = 0) {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        val metrics = context.resources.displayMetrics
        buildJsonObject {
            put("platform", "android")
            put("packageName", context.packageName)
            put("name", context.applicationInfo.loadLabel(context.packageManager).toString())
            put("versionName", info.versionName)
            put("versionCode", context.versionCode())
            put("debuggable", context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
            put("sdk", Build.VERSION.SDK_INT)
            put("release", Build.VERSION.RELEASE)
            put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            put("window", buildJsonObject {
                put("width", (metrics.widthPixels / metrics.density).roundToInt())
                put("height", (metrics.heightPixels / metrics.density).roundToInt())
            })
        }
    }
    registry.builtin("link.open", "Open a deep link in this app: [url]. {external:true} lets any app take it.", maxArgs = 2) { args ->
        val url = args.string(0, "link.open takes a URL string")
        val external = ((args.getOrNull(1) as? JsonObject)?.get("external") as? JsonPrimitive)?.booleanOrNull == true
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (!external) intent.setPackage(context.packageName)
        try {
            context.startActivity(intent)
        } catch (error: ActivityNotFoundException) {
            throw IllegalArgumentException("Nothing${if (external) "" else " in this app"} handles $url", error)
        }
        buildJsonObject { put("opened", url) }
    }
    PrefsTools(context).register(registry)
}
