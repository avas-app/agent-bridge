package com.avasapp.agentbridge.internal.screen

import android.util.Log
import android.view.View
import android.view.ViewGroup
import java.util.WeakHashMap

private const val COMPOSE_VIEW = "androidx.compose.ui.platform.AndroidComposeView"

/** Compose is the app's to bring: this class names none of its types, so an app without it never loads them. */
internal class ComposeEngine : SubtreeEngine {
    private val keys = WeakHashMap<View, Map<Int, Any>>()
    private var broken = false
    // Where the walk of each AndroidView's views starts, filled while its host is read.
    private val holders = WeakHashMap<View, Walk>()

    // The offset of the scroll that ran last, read until it stops moving.
    private var watch: (() -> Float)? = null
    private var watched: Float? = null

    /** The same object for the same node on every read: scrollers and elements are matched by identity. */
    fun keysFor(view: View, ids: List<Int>): Map<Int, Any> {
        val before = keys[view].orEmpty()
        return ids.associateWith { before[it] ?: Any() }.also { keys[view] = it }
    }

    fun scrolled(offset: () -> Float) {
        watch = offset
        watched = null
    }

    override fun busy(): Boolean {
        if (broken) return false
        return try {
            if (ComposeReader.recomposing()) return true
            val read = watch ?: return false
            val now = read()
            val moving = watched != now
            watched = now
            if (!moving) watch = null
            moving
        } catch (error: Throwable) {
            fail(error)
            false
        }
    }

    override fun collect(view: View, walk: Walk, descend: (View, Walk) -> Unit): Boolean {
        holders.remove(view)?.let { place ->
            if (view is ViewGroup) for (i in 0 until view.childCount) descend(view.getChildAt(i), place)
            return true
        }
        if (broken || view.javaClass.name != COMPOSE_VIEW) return false
        try {
            holders.putAll(ComposeReader.read(this, view, walk))
        } catch (error: Exception) {
            fail(error)
            return false
        } catch (error: LinkageError) {
            fail(error)
            return false
        }
        if (view is ViewGroup) for (i in 0 until view.childCount) descend(view.getChildAt(i), walk)
        return true
    }

    /** Runs an action on Compose; a linkage error turns the engine off, as a failed read does, instead of repeating. */
    fun <T> guard(block: () -> T): T = try {
        block()
    } catch (error: LinkageError) {
        fail(error)
        throw IllegalStateException("Compose can't be driven with this Compose version: $error")
    }

    private fun fail(error: Throwable) {
        broken = true
        Log.w("AgentBridge", "Compose screens can't be read with this Compose version; they show as plain views: $error")
    }
}

/** The engine for a Compose-less classpath is none at all. */
internal fun composeEngineOrNull(): ComposeEngine? =
    if (runCatching { Class.forName(COMPOSE_VIEW, false, ComposeEngine::class.java.classLoader) }.isSuccess) ComposeEngine() else null
