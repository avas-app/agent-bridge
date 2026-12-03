package com.avasapp.agentbridge.internal.screen

import android.annotation.SuppressLint
import android.view.View

/** The root view of every window of this process, oldest first, as Espresso's RootsOracle reads them. */
@SuppressLint("PrivateApi", "DiscouragedPrivateApi")
internal fun windowRoots(): List<View> {
    val type = Class.forName("android.view.WindowManagerGlobal")
    val instance = type.getDeclaredMethod("getInstance").invoke(null)
    val field = type.getDeclaredField("mViews").apply { isAccessible = true }
    return (field.get(instance) as List<*>).filterIsInstance<View>()
}
