// The engine-neutral half of the screen tools: what an element is, and what an engine must be able to do with it.
package com.avasapp.agentbridge.internal.screen

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.roundToInt

internal val ELEMENT_KINDS = listOf("button", "input", "text", "view", "webview")

/** In dp, in the coordinates of the app's window. */
internal data class Rect(val x: Double, val y: Double, val width: Double, val height: Double) {
    val centerX get() = x + width / 2
    val centerY get() = y + height / 2
    fun contains(px: Double, py: Double) = px >= x && px <= x + width && py >= y && py <= y + height
}

/** The JS runtime's `ScreenElement` (src/runtime/screen/elements.ts). */
internal data class ScreenElement(
    val kind: String,
    val text: String? = null,
    val testID: String? = null,
    val label: String? = null,
    val placeholder: String? = null,
    val value: String? = null,
    val editable: Boolean? = null,
    val role: String? = null,
    val disabled: Boolean? = null,
    val checked: Boolean? = null,
    val selected: Boolean? = null,
    val expanded: Boolean? = null,
    val rect: Rect? = null,
    val onScreen: Boolean? = null,
    val hidden: Boolean? = null,
    val source: String? = null,
    val native: String? = null,
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("kind", kind)
        text?.let { put("text", it) }
        testID?.let { put("testID", it) }
        label?.let { put("label", it) }
        placeholder?.let { put("placeholder", it) }
        value?.let { put("value", it) }
        editable?.let { put("editable", it) }
        role?.let { put("role", it) }
        disabled?.let { put("disabled", it) }
        checked?.let { put("checked", it) }
        selected?.let { put("selected", it) }
        expanded?.let { put("expanded", it) }
        put("rect", rect?.let { r ->
            buildJsonObject {
                put("x", r.x.roundToInt())
                put("y", r.y.roundToInt())
                put("width", r.width.roundToInt())
                put("height", r.height.roundToInt())
            }
        } ?: kotlinx.serialization.json.JsonNull)
        onScreen?.let { put("onScreen", it) }
        hidden?.let { put("hidden", it) }
        source?.let { put("source", it) }
        native?.let { put("native", it) }
    }
}

/** What an engine can do with one element. */
internal interface ElementHandle {
    /** The same element after a re-read, e.g. the View. */
    val key: Any
    /** Pressable itself, not just through an ancestor. */
    val canPress: Boolean
    val isInput: Boolean
    /** Returns how it pressed ("ancestor" when an ancestor took it), or null for the element itself. */
    fun press(long: Boolean): String?

    /** Whether the view a press would reach, or one around it, is disabled. */
    fun blocked(long: Boolean): Boolean
    /** Replaces the input's text; returns what the input holds afterwards. */
    fun setText(text: String): String
    fun submit()
}

internal interface Scroller {
    val key: Any
    val horizontal: Boolean
    val hidden: Boolean
    val parent: Scroller?
    /** In dp. Null when the viewport has no size. */
    fun viewport(): Rect?
    fun offset(): Double?
    fun max(): Double?
    fun canScroll(forward: Boolean): Boolean
    fun scrollBy(dp: Double)
    fun scrollToStart()
    fun scrollToEnd()

    /** Goes back to where [offset] read [start]. */
    suspend fun restore(start: Double?, settle: suspend () -> Unit) {
        scrollToStart()
        settle()
        if (start != null && start > 0) {
            scrollBy(start)
            settle()
        }
    }
}

internal class Found(
    val element: ScreenElement,
    val handle: ElementHandle,
    val onScreen: Boolean,
    /** On a window or view the user can't reach. */
    val hidden: Boolean,
    /** The element above this one in the tree, for `within`. */
    val parent: Found?,
    /** The nearest enclosing scrollable, or the element itself when it is one. */
    val scroller: Scroller?,
    /** Named only by a resource id on layout: left out of text snapshots. */
    val quiet: Boolean = false,
)

internal class Collected(val found: List<Found>, val scrollables: List<Scroller>)

/** Reads the screen. Call on the main thread. */
internal interface ScreenSource {
    fun collect(): Collected
    /** Whether a layout pass is still due. */
    fun busy(): Boolean
    /** A cheap reading of what a finger put down at [x], [y] could move; it changes while that moves. */
    fun motion(x: Double, y: Double): () -> Any
}
