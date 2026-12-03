package com.avasapp.agentbridge.internal.screen

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.view.View

/** The root view of every window of this process, oldest first. [fallback] covers an Android version that hides them. */
internal fun windowRoots(fallback: () -> List<View> = { emptyList() }, read: () -> List<View> = ::reflectedRoots): List<View> =
    try {
        read()
    } catch (error: Exception) {
        fallback().ifEmpty { throw IllegalStateException("screen roots unavailable on this Android version; use agent-device", error) }
    }

// As Espresso's RootsOracle reads them.
@SuppressLint("PrivateApi", "DiscouragedPrivateApi")
private fun reflectedRoots(): List<View> {
    val type = Class.forName("android.view.WindowManagerGlobal")
    val instance = type.getDeclaredMethod("getInstance").invoke(null)
    val field = type.getDeclaredField("mViews").apply { isAccessible = true }
    return (field.get(instance) as List<*>).filterIsInstance<View>()
}

/** The resumed activities, for when the window list can't be read. Dialogs are not among them. */
internal class ResumedActivities : Application.ActivityLifecycleCallbacks {
    private val resumed = LinkedHashSet<Activity>()

    fun decorViews(): List<View> = resumed.mapNotNull { it.window?.peekDecorView() }

    override fun onActivityResumed(activity: Activity) {
        resumed.add(activity)
    }

    override fun onActivityPaused(activity: Activity) {
        resumed.remove(activity)
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
    override fun onActivityStarted(activity: Activity) {}
    override fun onActivityStopped(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}
}
