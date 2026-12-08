package com.avasapp.agentbridge.internal.screen

import com.avasapp.agentbridge.internal.Registry
import java.text.BreakIterator
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

private const val PAGE_LIMIT = 40
private const val PAGE_STEP = 0.9
private const val STILL_SAMPLES = 3
// 3 frames a sample, so about 1 s.
private const val REST_LIMIT = 20
private const val SWIPE_MS = 250.0
private const val PAN_MS = 600.0
private val DIRECTIONS = listOf("up", "down", "left", "right")

private const val TARGET_HELP =
    "target is a string (testID, label, placeholder or text) or an object that must match every key it sets: {testID, label, placeholder, text, at:[x,y], index}."

private fun options(value: JsonElement?, tool: String, vararg known: String): JsonObject {
    val given = value.orNull() ?: return JsonObject(emptyMap())
    require(given is JsonObject) { "$tool options are an object; got $given" }
    val unknown = given.keys.filter { it !in known }
    require(unknown.isEmpty()) { "Unknown $tool option ${unknown.joinToString(", ") { "\"$it\"" }}. Valid: ${known.joinToString(", ")}" }
    return given
}

private fun JsonObject.within(): Target? = this["within"].orNull()?.let { Target.parse(it) }

private fun JsonObject.flag(key: String): Boolean {
    val value = this[key].orNull() ?: return false
    return requireNotNull((value as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull) { "\"$key\" is true or false; got $value" }
}

private fun JsonObject.int(key: String): Int? {
    val value = this[key].orNull() ?: return null
    return requireNotNull((value as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull) { "\"$key\" is an integer; got $value" }
}

private fun graphemes(text: String): List<String> {
    val breaks = BreakIterator.getCharacterInstance()
    breaks.setText(text)
    val out = mutableListOf<String>()
    var start = breaks.first()
    var end = breaks.next()
    while (end != BreakIterator.DONE) {
        out += text.substring(start, end)
        start = end
        end = breaks.next()
    }
    return out
}

internal class ScreenTools(
    private val source: ScreenSource,
    private val frame: suspend () -> Unit = { delay(16) },
    private val touch: Touch? = null,
) {
    /** Waits until no layout pass is due, so the next read sees the result of an action. */
    private suspend fun settle() {
        var frames = 0
        do frame() while (++frames < 30 && source.busy())
        frame()
    }

    /** Waits for a fling or page change to stop: [look] reads the same for a few samples, or about 1 s passes. */
    private suspend fun rest(look: () -> Any) {
        settle()
        var last = look()
        var still = 0
        var samples = 0
        while (still < STILL_SAMPLES && ++samples < REST_LIMIT) {
            repeat(3) { frame() }
            val now = look()
            still = if (now == last) still + 1 else 0
            last = now
        }
    }

    private fun reread(found: Found): Found = source.collect().found.firstOrNull { it.handle.key === found.handle.key } ?: found

    fun snapshot(args: JsonArray): JsonElement {
        val options = options(args.getOrNull(0), "screen.snapshot", "all", "format", "kinds", "within")
        val format = (options["format"].orNull() as? JsonPrimitive)?.content
        require(format == null || format == "json" || format == "text") { "screen.snapshot format is \"json\" or \"text\", not \"$format\"" }
        val kinds = kinds(options["kinds"].orNull())
        val all = options.flag("all")
        val found = source.collect().found
        val shown = found.filterNot { it.hidden }
        var pool = if (all) found else shown.filter { it.onScreen }
        val hidden = if (all) 0 else found.count { it.hidden && !it.quiet }
        val within = options["within"].orNull()
        var scoped = ""
        var items = pool
        if (within != null) {
            val scope = scopeOf(found, Target.parse(within), all)
            requireNotNull(scope.element.rect) { "${describe(scope.element)} has no position, so it can't scope a snapshot" }
            scoped = describe(scope.element)
            items = items.filter { it !== scope && generateSequence(it.parent) { p -> p.parent }.any { p -> p === scope } }
        }
        if (kinds.isNotEmpty()) items = items.filter { it.element.kind in kinds }
        if (format == "text") items = items.filterNot { it.quiet }
        val elements = items.map {
            if (all) it.element.copy(onScreen = it.onScreen, hidden = true.takeIf { _ -> it.hidden }) else it.element
        }
        if (format != "text") return buildJsonObject {
            put("elements", JsonArray(elements.map { it.toJson() }))
            if (hidden > 0) put("hidden", hidden)
        }
        val empty = if (kinds.isNotEmpty() || scoped.isNotEmpty()) {
            val what = if (kinds.isNotEmpty()) "${kinds.joinToString("/")} " else ""
            "(no ${what}elements${if (scoped.isNotEmpty()) " inside $scoped" else ""})"
        } else {
            "(nothing on screen)"
        }
        val lines = items.mapIndexed { i, item -> TextLine(elements[i], matchIndex(pool, item)) }
        return JsonPrimitive(snapshotText(lines, hidden, empty))
    }

    private fun kinds(value: JsonElement?): List<String> {
        if (value == null) return emptyList()
        val list = if (value is JsonArray) value.toList() else listOf(value)
        return list.map {
            val kind = (it as? JsonPrimitive)?.content
            require(kind in ELEMENT_KINDS) {
                "screen.snapshot kinds are ${ELEMENT_KINDS.joinToString(", ")}; $it is not one (a line that starts with switch, checkbox or another role is a button: ask for \"button\")"
            }
            kind!!
        }
    }

    private fun matchIndex(pool: List<Found>, found: Found): Int? {
        val e = found.element
        val name = e.testID ?: e.label ?: e.placeholder ?: e.text
        if (name.isNullOrEmpty()) return null
        return matchTarget(pool, Target.parse(JsonPrimitive(name))).indexOf(found).takeIf { it >= 0 }
    }

    private fun scopeOf(found: List<Found>, within: Target, all: Boolean): Found {
        if (within.index == null) {
            val matches = matchTarget(found.filter { !it.hidden && (all || it.onScreen) }, within)
            require(matches.size <= 1) { "within $within matches ${matches.size} elements; add an index to it" }
        }
        return resolveTarget(found, within, offscreen = all)
    }

    /** [found] cut down to what is inside the `within` element, if one was given. */
    private fun inside(found: List<Found>, scope: Any?): List<Found> =
        if (scope == null) found else found.filter { f -> generateSequence(f.parent) { it.parent }.any { it.handle.key === scope } }

    /** The element a target means, paged to and scrolled into view first when [scroll] is set. */
    private suspend fun resolve(target: Target, scroll: Boolean, index: Int?, afterText: Boolean, within: Target? = null, prefer: (Found) -> Boolean): Found {
        require(!scroll || target.at == null) { "{at:[x,y]} is a point on the screen and can't be scrolled to; drop {scroll:true} or target by text or testID" }
        val scope = within?.let { scopeOf(source.collect().found, it, scroll) }
        val key = scope?.handle?.key
        var note = ""
        if (scroll && !rendered(target, index, key)) note = page(target, index, key, lists(scope))
        val found = try {
            resolveTarget(inside(source.collect().found, key), target, prefer, index, offscreen = scroll, afterText = afterText)
        } catch (error: IllegalArgumentException) {
            val where = scope?.let { " Searched inside ${describe(it.element)}." }.orEmpty()
            throw if (note.isEmpty() && where.isEmpty()) error else IllegalArgumentException("${error.message}.$where $note".trim())
        }
        if (found.onScreen) return found
        val shown = bringIntoView(found)
        require(shown.onScreen) { "${describe(shown.element)} is not on screen and no scrollable around it can bring it into view" }
        return shown
    }

    private fun rendered(target: Target, index: Int?, scope: Any?) =
        matchTarget(inside(source.collect().found, scope).filterNot { it.hidden }, target).size > (target.index ?: index ?: 0)

    private fun scrollableAgain(key: Any) = source.collect().scrollables.firstOrNull { it.key === key }

    /** What paging may move: vertical lists first, each group largest first. With [scope], the lists in it, else the one around it. */
    private fun lists(scope: Found?): List<Scroller> {
        val now = source.collect()
        var pool = now.scrollables.filterNot { it.hidden }
        if (scope != null) {
            val held = inside(now.found, scope.handle.key).plus(scope).mapNotNull { it.scroller?.key }
            val own = pool.filter { it.key === scope.handle.key || (it.key in held && it.key !== scope.scroller?.key) }
            pool = own.ifEmpty { listOfNotNull(scope.scroller) }
        }
        return pool.sortedWith(compareBy<Scroller> { it.horizontal }.thenByDescending { s -> s.viewport()?.let { it.width * it.height } ?: 0.0 })
    }

    private suspend fun page(target: Target, index: Int?, scope: Any?, lists: List<Scroller>): String {
        if (lists.isEmpty()) return "{scroll:true} found no scrollable on screen to page"
        var pages = 0
        for (list in lists) {
            val tried = pageList(target, index, scope, list.key) ?: return ""
            pages += tried
        }
        return "{scroll:true} paged ${if (lists.size == 1) "the list" else "${lists.size} lists"} $pages page(s) without rendering a match, then scrolled back"
    }

    // Pages one list forward from where it is, then from its start. Null when the target rendered, else the pages tried.
    private suspend fun pageList(target: Target, index: Int?, scope: Any?, key: Any): Int? {
        val start = (scrollableAgain(key) ?: return 0).offset()
        var pages = 0
        suspend fun sweep(): Boolean {
            while (pages < PAGE_LIMIT) {
                val now = scrollableAgain(key) ?: return false
                if (!now.canScroll(true)) return false
                val view = now.viewport() ?: return false
                now.scrollBy((if (now.horizontal) view.width else view.height) * PAGE_STEP)
                pages++
                settle()
                if (rendered(target, index, scope)) return true
            }
            return false
        }
        if (sweep()) return null
        scrollableAgain(key)?.scrollToStart()
        settle()
        if (rendered(target, index, scope) || sweep()) return null
        scrollableAgain(key)?.restore(start) { settle() }
        return pages
    }

    // Innermost first: a list that can't move the target leaves it to the one around it.
    private suspend fun bringIntoView(found: Found): Found {
        var current = found
        var scroller = current.scroller
        while (scroller != null) {
            val view = scroller.viewport()
            val rect = current.element.rect
            if (view != null && rect != null && current.handle.key !== scroller.key) {
                val outside = if (scroller.horizontal) {
                    rect.centerX < view.x || rect.centerX > view.x + view.width
                } else {
                    rect.centerY < view.y || rect.centerY > view.y + view.height
                }
                if (outside || !current.onScreen) {
                    scroller.scrollBy(if (scroller.horizontal) rect.centerX - view.centerX else rect.centerY - view.centerY)
                    settle()
                    current = reread(current)
                }
            }
            scroller = scroller.parent
        }
        return current
    }

    suspend fun press(args: JsonArray): JsonElement {
        val target = Target.parse(args.getOrNull(0))
        val options = options(args.getOrNull(1), "screen.press", "force", "index", "scroll", "long", "within")
        val long = options.flag("long")
        val found = resolve(target, options.flag("scroll"), options.int("index"), false, options.within()) { it.handle.canPress }
        require(options.flag("force") || (found.element.disabled != true && !found.handle.blocked(long))) {
            "${describe(found.element)} is disabled; pass {\"force\":true} as the last argument to act on it anyway"
        }
        val via = found.handle.press(long)
        settle()
        val element = found.element.toJson()
        return if (via == null) element else JsonObject(element + ("via" to JsonPrimitive(via)))
    }

    suspend fun fill(args: JsonArray): JsonElement {
        val target = Target.parse(args.getOrNull(0))
        val text = requireNotNull((args.getOrNull(1) as? JsonPrimitive)?.takeIf { it.isString }?.content) { "screen.fill takes a target and a string" }
        val options = options(args.getOrNull(2), "screen.fill", "submit", "type", "index", "scroll", "within")
        val found = resolve(target, options.flag("scroll"), options.int("index"), true, options.within()) { it.handle.isInput }
        require(found.handle.isInput) { "${describe(found.element)} is not a text input" }
        require(found.element.editable != false) { "${describe(found.element)} is not editable" }
        var filled = ""
        if (options.flag("type") && text.isNotEmpty()) {
            var typed = ""
            for (key in graphemes(text)) {
                typed += key
                filled = found.handle.setText(typed)
                settle()
            }
        } else {
            filled = found.handle.setText(text)
        }
        settle()
        // Read before submitting: a submit often clears the field.
        val kept = source.collect().found.firstOrNull { it.handle.key === found.handle.key }?.element?.value ?: filled
        if (options.flag("submit")) {
            found.handle.submit()
            settle()
        }
        val after = reread(found).element
        return buildJsonObject {
            put("filled", kept)
            put("element", after.toJson())
        }
    }

    suspend fun scroll(args: JsonArray): JsonElement {
        val arg = requireNotNull(args.getOrNull(0).orNull()) { "screen.scroll takes a target, {to: target}, {toEnd:true}, {toStart:true} or {by: points}" }
        val options = options(args.getOrNull(1), "screen.scroll", "within", "index")
        val commands = listOf("to", "toEnd", "toStart", "by")
        var command = "to"
        var value: JsonElement = arg
        if (arg is JsonObject && commands.any { it in arg }) {
            require(arg.size == 1) { "screen.scroll takes one of {to: target}, {toEnd:true}, {toStart:true} or {by: points}; got $arg" }
            command = arg.keys.single()
            value = arg.getValue(command)
        }
        if (command == "toEnd" || command == "toStart") {
            require(value == JsonPrimitive(true)) { "{$command} must be true; got $value" }
        }
        val within = options["within"].orNull()?.let { raw ->
            val found = resolveTarget(source.collect().found, Target.parse(raw), offscreen = true)
            requireNotNull(found.scroller) { "${describe(found.element)} is not a scrollable or inside one" }
        }
        var element: Found? = null
        var scroller = within
        when (command) {
            "to" -> {
                val target = Target.parse(value)
                val index = options.int("index")
                var note = ""
                if (target.at == null && !rendered(target, index, null)) note = page(target, index, null, within?.let(::listOf) ?: lists(null))
                var found = try {
                    resolveTarget(source.collect().found, target, index = index, offscreen = true)
                } catch (error: IllegalArgumentException) {
                    throw if (note.isEmpty()) error else IllegalArgumentException("${error.message}. $note")
                }
                scroller = within ?: requireNotNull(found.scroller) { "${describe(found.element)} is not inside a scrollable" }
                val view = scroller.viewport()
                val rect = found.element.rect
                if (view != null && rect != null && found.handle.key !== scroller.key) {
                    val delta = if (scroller.horizontal) rect.centerX - view.centerX else rect.centerY - view.centerY
                    if (abs(delta) >= 1) {
                        scroller.scrollBy(delta)
                        settle()
                        found = reread(found)
                    }
                }
                element = if (found.onScreen) found else bringIntoView(found)
            }
            else -> {
                scroller = scroller ?: requireNotNull(lists(null).firstOrNull()) { "No scrollable on screen to scroll" }
                when (command) {
                    "toEnd" -> scroller.scrollToEnd()
                    "toStart" -> scroller.scrollToStart()
                    else -> scroller.scrollBy(
                        requireNotNull((value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull) {
                            "{by} is a number of points (negative scrolls back); got $value"
                        },
                    )
                }
                settle()
            }
        }
        val now = scroller?.let { scrollableAgain(it.key) }
        return buildJsonObject {
            now?.offset()?.let { put("offset", round(it)) }
            now?.max()?.let { put("max", round(it)) }
            element?.let {
                put("element", it.element.toJson())
                put("onScreen", it.onScreen)
            }
        }
    }

    private fun point(value: JsonElement, name: String): Pair<Double, Double> {
        val numbers = (value as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> !p.isString }?.doubleOrNull }
        require(numbers != null && numbers.size == 2 && numbers.all { it != null }) { "$name is [x, y] in points; got $value" }
        return numbers[0]!! to numbers[1]!!
    }

    private fun number(options: JsonObject, key: String): Double? {
        val value = options[key].orNull() ?: return null
        return requireNotNull((value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull) { "\"$key\" is a number; got $value" }
    }

    /** One finger drag. [arg] is a direction ("up", the way the finger moves) or {from, to, by, direction, distance}. */
    private suspend fun drag(tool: String, args: JsonArray, defaultMs: Double): JsonElement {
        val touch = requireNotNull(touch) { "$tool is not available on this device" }
        val screen = requireNotNull(touch.screen()) { "No window on screen to touch" }
        val first = requireNotNull(args.getOrNull(0).orNull()) { "$tool takes a direction (\"up\", \"down\", \"left\", \"right\") or {from, to, by, direction, distance}" }
        val gesture = if (first is JsonPrimitive) buildJsonObject { put("direction", first) } else first as? JsonObject
        requireNotNull(gesture) { "$tool takes a direction or an object; got $first" }
        val unknown = gesture.keys.filter { it !in listOf("from", "to", "by", "direction", "distance") }
        require(unknown.isEmpty()) { "Unknown $tool key ${unknown.joinToString(", ") { "\"$it\"" }}. Valid: from, to, by, direction, distance" }
        val options = options(args.getOrNull(1), tool, "duration", "steps")

        val direction = (gesture["direction"].orNull() as? JsonPrimitive)?.content
        require(direction == null || direction in DIRECTIONS) { "direction is up, down, left or right; got \"$direction\"" }
        val given = listOf("to", "by", "direction").count { gesture[it].orNull() != null }
        require(given == 1) { "$tool needs exactly one of to, by or direction" }

        // A target starts the finger at its centre; no start means the middle of the screen.
        val fromRaw = gesture["from"].orNull()
        var size = Double.NaN
        val start: Pair<Double, Double>? = when (fromRaw) {
            null -> null
            is JsonArray -> point(fromRaw, "from")
            else -> {
                val found = resolve(Target.parse(fromRaw), false, null, false) { true }
                val rect = requireNotNull(found.element.rect) { "${describe(found.element)} has no position to start from" }
                size = if (direction == "left" || direction == "right") rect.width else rect.height
                rect.centerX to rect.centerY
            }
        }
        val vertical = direction == "up" || direction == "down"
        if (size.isNaN()) size = if (vertical) screen.height else screen.width
        val distance = number(gesture, "distance") ?: (size * 0.6)
        require(distance > 0) { "distance is more than 0 points" }

        val to: Pair<Double, Double>
        val from: Pair<Double, Double>
        if (direction != null) {
            val dx = when (direction) { "left" -> -distance; "right" -> distance; else -> 0.0 }
            val dy = when (direction) { "up" -> -distance; "down" -> distance; else -> 0.0 }
            from = start ?: ((screen.centerX - dx / 2) to (screen.centerY - dy / 2))
            to = (from.first + dx) to (from.second + dy)
        } else {
            val end = gesture["to"].orNull()
            from = start ?: (screen.centerX to screen.centerY)
            to = if (end != null) {
                point(end, "to")
            } else {
                val by = point(gesture.getValue("by"), "by")
                (from.first + by.first) to (from.second + by.second)
            }
        }
        val duration = number(options, "duration") ?: defaultMs
        require(duration >= 16) { "duration is at least 16 ms; got $duration" }
        val steps = options.int("steps") ?: (duration / 16).roundToInt().coerceAtLeast(2)
        require(steps in 1..500) { "steps is between 1 and 500; got $steps" }
        // Taken before the drag, while what is under the finger is still under it.
        val motion = source.motion(from.first, from.second)
        touch.drag(from.first, from.second, to.first, to.second, duration.roundToLong(), steps)
        rest(motion)
        return buildJsonObject {
            put("from", JsonArray(listOf(JsonPrimitive(round(from.first)), JsonPrimitive(round(from.second)))))
            put("to", JsonArray(listOf(JsonPrimitive(round(to.first)), JsonPrimitive(round(to.second)))))
            put("duration", duration.roundToLong())
            put("steps", steps)
        }
    }

    suspend fun swipe(args: JsonArray) = drag("screen.swipe", args, SWIPE_MS)
    suspend fun pan(args: JsonArray) = drag("screen.pan", args, PAN_MS)

    private fun round(value: Double) = (value * 100).roundToInt() / 100.0

    fun register(registry: Registry) {
        registry.builtin("screen.snapshot", "Buttons, inputs, text, and testID or labelled views on screen, with rects. Options: {format:\"json\"|\"text\", all, kinds, within}.") { snapshot(it) }
        registry.builtin("screen.press", "Press a button, then wait for the layout. $TARGET_HELP Options: {force, index, scroll, long, within: target}.") { press(it) }
        registry.builtin("screen.fill", "Type into an input, replacing what is there. $TARGET_HELP Options: {submit, type, index, scroll, within: target}.") { fill(it) }
        registry.builtin("screen.swipe", "A quick finger swipe that flings lists and flips pages: \"up\" | \"down\" | \"left\" | \"right\" (the way the finger moves) or {from: [x,y] | target, to: [x,y] | by: [dx,dy] | direction, distance}; then {duration (ms, 250), steps}. Without from it is centred on the screen; distance defaults to 60% of the screen (or of the from element).") { swipe(it) }
        registry.builtin("screen.pan", "A slow finger drag, for sliders, draggable views and pull-to-refresh: the same arguments as screen.swipe, duration 600 ms by default.") { pan(it) }
        registry.builtin("screen.scroll", "Scroll a list or scroll view: a target (or {to}), {toEnd:true}, {toStart:true} or {by: points}; then {within, index}. $TARGET_HELP") { scroll(it) }
    }
}
