// Ports of src/runtime/screen/targets.ts and snapshot-text.ts: same matching, same lines.
package com.avasapp.agentbridge.internal.screen

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.roundToInt

private val TARGET_KEYS = listOf("testID", "label", "placeholder", "text", "at", "index")

internal class Target(
    val raw: JsonElement,
    val name: String? = null,
    val testID: String? = null,
    val label: String? = null,
    val placeholder: String? = null,
    val text: String? = null,
    val at: Pair<Double, Double>? = null,
    val index: Int? = null,
) {
    override fun toString() = raw.toString()

    companion object {
        /** Rejects what would otherwise match everything, like a typo'd key. */
        fun parse(raw: JsonElement?): Target {
            if (raw is JsonPrimitive && raw.isString) return Target(raw, name = raw.content)
            require(raw is JsonObject) { "A target is a string or an object with ${TARGET_KEYS.joinToString(", ")}; got ${raw ?: "nothing"}" }
            val unknown = raw.keys.filter { it !in TARGET_KEYS }
            require(unknown.isEmpty()) {
                "Unknown target key ${unknown.joinToString(", ") { "\"$it\"" }}. Valid keys: ${TARGET_KEYS.joinToString(", ")}"
            }
            fun string(key: String) = raw[key]?.let {
                require(it is JsonPrimitive && it.isString) { "Target \"$key\" must be a string; got $it" }
                it.content
            }
            val at = raw["at"]?.let { value ->
                val numbers = (value as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> !p.isString }?.doubleOrNull }
                require(numbers != null && numbers.size == 2 && numbers.all { it != null }) {
                    "Target \"at\" must be [x, y] in window points; got $value"
                }
                numbers[0]!! to numbers[1]!!
            }
            val index = raw["index"]?.let {
                requireNotNull((it as? JsonPrimitive)?.takeIf { p -> !p.isString }?.intOrNull) { "Target \"index\" must be an integer; got $it" }
            }
            return Target(raw, null, string("testID"), string("label"), string("placeholder"), string("text"), at, index)
        }
    }
}

private typealias Test = (ScreenElement) -> Boolean

private fun tiers(target: Target): List<Test> {
    val name = target.name
    if (name != null) return listOf(
        { e -> e.testID == name },
        { e -> e.label == name },
        { e -> e.placeholder == name },
        { e -> e.text == name },
        { e -> e.text?.contains(name) == true },
    )
    val fields: Test = { e ->
        (target.testID == null || e.testID == target.testID) &&
            (target.at == null || e.rect?.contains(target.at.first, target.at.second) == true) &&
            (target.label == null || e.label == target.label) &&
            (target.placeholder == null || e.placeholder == target.placeholder)
    }
    val text = target.text ?: return listOf(fields)
    return listOf(
        { e -> fields(e) && e.text == text },
        { e -> fields(e) && e.text?.contains(text) == true },
    )
}

// A view that is only a label must not shadow a button or text that shows the same words.
private fun labelOnly(f: Found) = with(f.element) {
    kind == "view" && testID.isNullOrEmpty() && text.isNullOrEmpty() && placeholder.isNullOrEmpty() && !f.handle.canPress
}

private fun area(f: Found) = f.element.rect?.let { it.width * it.height } ?: 0.0

/** Matches from the first tier that has any. */
internal fun matchTarget(found: List<Found>, target: Target): List<Found> {
    val (quiet, listed) = found.partition { it.quiet }
    for (pool in listOf(listed.filterNot(::labelOnly), listed.filter(::labelOnly), quiet)) {
        for (test in tiers(target)) {
            val matches = pool.filter { test(it.element) }
            // Innermost first, so a point on an icon means the icon, not its screen.
            if (matches.isNotEmpty()) return if (target.at != null) matches.sortedBy(::area) else matches
        }
    }
    return emptyList()
}

private fun quote(text: String) = JsonPrimitive(text).toString()

/** One line an agent can read, e.g. `button #save-plant "Save plant"`. */
internal fun describe(e: ScreenElement, max: Int = 40, wholeIds: Boolean = false): String {
    fun clip(s: String) = if (s.length > max) s.take(max - 1) + "…" else s
    fun id(s: String) = if (wholeIds) s else clip(s)
    val stated = e.checked != null || e.selected != null || e.expanded != null
    val bits = mutableListOf(if (stated && !e.role.isNullOrEmpty()) e.role else e.kind)
    if (!e.testID.isNullOrEmpty()) bits += "#${e.testID}"
    if (!e.text.isNullOrEmpty()) bits += quote(clip(e.text))
    if (!e.label.isNullOrEmpty() && e.label != e.text) bits += "label=${quote(id(e.label))}"
    if (!e.placeholder.isNullOrEmpty()) bits += "placeholder=${quote(id(e.placeholder))}"
    if (e.value != null) bits += "value=${quote(clip(e.value))}"
    if (e.checked != null) bits += if (e.checked) "checked" else "unchecked"
    if (e.selected != null) bits += if (e.selected) "selected" else "unselected"
    if (e.expanded != null) bits += if (e.expanded) "expanded" else "collapsed"
    if (e.disabled == true) bits += "disabled"
    return bits.joinToString(" ")
}

internal class TextLine(val element: ScreenElement, val index: Int? = null)

internal fun snapshotText(lines: List<TextLine>, hidden: Int = 0, empty: String = "(nothing on screen)"): String {
    val base = lines.map { line ->
        val e = line.element
        val bits = mutableListOf(describe(e, 80, true))
        if (e.editable == false) bits += "readonly"
        if (e.onScreen == false) bits += "offscreen"
        if (e.hidden == true) bits += "hidden"
        bits.joinToString(" ")
    }
    val seen = base.groupingBy { it }.eachCount()
    val out = base.mapIndexed { i, text ->
        val e = lines[i].element
        val index = lines[i].index
        val repeats = (seen[text] ?: 0) > 1
        val named = listOf(e.testID, e.text, e.label, e.placeholder).any { !it.isNullOrEmpty() }
        val bits = mutableListOf(text)
        if (repeats && index != null) bits += "index=$index"
        val rect = e.rect
        if (rect != null && ((repeats && index == null) || !named)) bits += "@${rect.centerX.roundToInt()},${rect.centerY.roundToInt()}"
        bits.joinToString(" ")
    }.toMutableList()
    if (hidden > 0) out += "($hidden hidden: on screens not in front; {all:true} lists them)"
    return if (lines.isNotEmpty() || hidden > 0) out.joinToString("\n") else empty
}

private fun onScreenSummary(found: List<Found>, max: Int = 15): String {
    val on = found.filter { it.onScreen && !it.hidden && !it.quiet }
    if (on.isEmpty()) return "nothing"
    val shown = on.take(max).map { describe(it.element) }.toMutableList()
    if (on.size > max) shown += "+${on.size - max} more"
    return shown.joinToString("; ")
}

/**
 * The one on-screen element a target means. When several match, those that can do
 * what the caller wants ([prefer]) win; still several is an error.
 */
internal fun resolveTarget(
    found: List<Found>,
    target: Target,
    prefer: ((Found) -> Boolean)? = null,
    index: Int? = null,
    offscreen: Boolean = false,
    afterText: Boolean = false,
): Found {
    val reachable = found.filterNot { it.hidden }
    var matches = matchTarget(reachable.filter { it.onScreen }, target)
    val asked = index ?: target.index
    if (offscreen && (matches.isEmpty() || asked != null)) matches = matchTarget(reachable, target)
    if (matches.isEmpty()) {
        val other = matchTarget(found, target).firstOrNull()
        require(other?.hidden != true) {
            "$target matches ${describe(other!!.element)}, which is not in front (hidden, or behind a dialog or another activity). screen.snapshot {all:true} lists it"
        }
        require(other == null) {
            "$target matches ${describe(other!!.element)}, which is not on screen. Pass {scroll:true} to scroll it into view, or use screen.scroll"
        }
        val unrendered = if (offscreen) "" else ". A list renders only the rows near its window: pass {scroll:true} to page it for a row it has not rendered yet"
        throw IllegalArgumentException("Nothing on screen matches $target. On screen: ${onScreenSummary(found)}$unrendered")
    }
    val preferred = prefer?.let { matches.filter(it) }.orEmpty()
    if (preferred.isNotEmpty()) matches = preferred
    val pick = asked ?: if (target.at != null) 0 else null
    if (pick != null) {
        return requireNotNull(matches.getOrNull(pick)) { "$target has ${matches.size} match(es); index $pick is out of range" }
    }
    require(matches.size == 1) {
        val list = matches.take(10).mapIndexed { i, f -> "$i: ${describe(f.element)}" }.joinToString("; ")
        val raw = target.raw
        val example = if (raw is JsonObject) {
            "${JsonObject(raw + ("index" to JsonPrimitive(1)))} (index inside the target)"
        } else {
            val options = JsonObject(mapOf("index" to JsonPrimitive(1)))
            val args = if (afterText) listOf(raw, JsonPrimitive("<text>"), options) else listOf(raw, options)
            "${JsonArray(args)} (index as the last argument)"
        }
        "$target matches ${matches.size} elements; pick one with an index, e.g. $example, or use a narrower target. $list"
    }
    return matches[0]
}

internal fun JsonElement?.orNull(): JsonElement? = if (this == null || this is JsonNull) null else this
