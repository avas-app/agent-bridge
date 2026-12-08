@file:OptIn(InternalComposeUiApi::class, ExperimentalComposeApi::class)

package com.avasapp.agentbridge.internal.screen

import android.view.View
import android.view.ViewGroup
import java.util.IdentityHashMap
import androidx.compose.ui.layout.LayoutInfo
import androidx.compose.runtime.ExperimentalComposeApi
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.InternalComposeUiApi
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import kotlin.math.max
import kotlin.math.min

private const val UNLIMITED = 1e7f
// LazyLayoutSemantics reports a lazy list's position as item index * 500 + pixels into that item.
private const val LAZY_ITEM = 500

private fun SemanticsNode.has(key: androidx.compose.ui.semantics.SemanticsPropertyKey<*>) = config.contains(key)
private fun SemanticsNode.ancestors() = generateSequence(this) { it.parent }
private fun SemanticsNode.clickable(long: Boolean) = config.getOrNull(if (long) SemanticsActions.OnLongClick else SemanticsActions.OnClick)?.action != null
private fun SemanticsNode.settable() = config.getOrNull(SemanticsActions.SetText)?.action != null || has(SemanticsProperties.EditableText)

private fun SemanticsNode.find(id: Int): SemanticsNode? =
    if (this.id == id) this else children.firstNotNullOfOrNull { it.find(id) }

/** The merged semantics tree of a Compose host, read the way compose-ui-test reads it. */
internal object ComposeReader {
    fun recomposing(): Boolean = Recomposer.runningRecomposers.value.any { it.hasPendingWork }

    /** Reads the host and returns, for each AndroidView holder in it, where a walk of its views starts. */
    fun read(engine: ComposeEngine, view: View, at: Walk): Map<View, Walk> {
        val owner = (view as RootForTest).semanticsOwner
        val ids = mutableListOf<Int>()
        fun collectIds(node: SemanticsNode) {
            ids += node.id
            node.children.forEach(::collectIds)
        }
        collectIds(owner.rootSemanticsNode)
        val keys = engine.keysFor(view, ids)
        val place = IntArray(2).also { view.getLocationInWindow(it) }
        val clip = floatArrayOf(place[0].toFloat(), place[1].toFloat(), (place[0] + view.width).toFloat(), (place[1] + view.height).toFloat())
        val hidden = at.hidden || !view.isShown || view.alpha == 0f
        val out = mutableListOf<Rec>()
        val scrollables = mutableListOf<Scroller>()
        val places = IdentityHashMap<LayoutInfo, Walk>()

        fun visit(node: SemanticsNode, parent: Rec?, enclosing: Scroller?, cover: Boolean, bounds: FloatArray, linkName: String?) {
            val here = hidden || cover || node.has(SemanticsProperties.InvisibleToUser)
            val box = node.boundsInWindow
            val onScreen = !here && node.layoutInfo.isPlaced &&
                min(box.right, bounds[2]) > max(box.left, bounds[0]) && min(box.bottom, bounds[3]) > max(box.top, bounds[1])
            var scroller = enclosing
            var inner = bounds
            scrollerOf(engine, owner, node, keys.getValue(node.id), at.window, here, enclosing)?.let {
                scroller = it
                scrollables += it
                inner = floatArrayOf(max(bounds[0], box.left), max(bounds[1], box.top), min(bounds[2], box.right), min(bounds[3], box.bottom))
            }
            var rec = parent
            element(node, at.window, linkName)?.let {
                rec = Rec(it, ComposeHandle(engine, owner, node, keys.getValue(node.id)), onScreen, here, parent, scroller)
                out += rec!!
            }
            places[node.layoutInfo] = at.under(parent = rec, scroller = scroller, hidden = here)
            val links = linkNames(node)
            var link = 0
            for (child in node.children) {
                val name = if (child.isLink()) links.getOrNull(link++) else null
                visit(child, rec, scroller, here, inner, name)
            }
        }
        visit(owner.rootSemanticsNode, at.parent, at.scroller, false, clip, null)
        at.out += out
        at.scrollables += scrollables
        return holdersIn(view).mapNotNull { holder ->
            val place = generateSequence(layoutOf(holder)) { it.parentInfo }.firstNotNullOfOrNull { places[it] }
            place?.let { holder to it }
        }.toMap()
    }

    private fun holdersIn(view: View): List<View> {
        fun children(of: View) = (of as? ViewGroup)?.let { group -> (0 until group.childCount).map(group::getChildAt) }.orEmpty()
        return children(view).flatMap { children(it) }.filter { layoutOf(it) != null }
    }

    // AndroidViewHolder is Compose's internal class; without it the views keep the host's ancestors, as before.
    private fun layoutOf(holder: View): LayoutInfo? =
        runCatching { holder.javaClass.getMethod("getLayoutNode").invoke(holder) as? LayoutInfo }.getOrNull()

    // The marker's key is not public API, so it is matched by name.
    private fun SemanticsNode.isLink() = config.any { it.key.name == "LinkTestMarker" }

    // A link in a Text is its own clickable node with no words; the words are in the parent's annotations, in the same order.
    private fun linkNames(node: SemanticsNode): List<String> = try {
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().flatMap { text ->
            text.getLinkAnnotations(0, text.length).map { text.text.substring(it.start, it.end).replace(Regex("\\s+"), " ").trim() }
        }
    } catch (_: LinkageError) {
        emptyList()
    }

    private fun element(node: SemanticsNode, window: Window, linkName: String?): ScreenElement? {
        val config = node.config
        val testID = config.getOrNull(SemanticsProperties.TestTag)?.takeIf { it.isNotBlank() }
        val label = config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString(" ")?.takeIf { it.isNotBlank() }
        val text = config.getOrNull(SemanticsProperties.Text)?.joinToString(" ") { it.text }?.replace(Regex("\\s+"), " ")?.trim()?.takeIf { it.isNotEmpty() } ?: linkName?.takeIf { it.isNotEmpty() }
        val input = node.settable()
        val role = config.getOrNull(SemanticsProperties.Role)
        val toggle = config.getOrNull(SemanticsProperties.ToggleableState)
        val pressable = node.clickable(false) || node.clickable(true)
        if (testID == null && label == null && text == null && !input && !pressable) return null

        val box = node.boundsInWindow
        return ScreenElement(
            kind = when {
                input -> "input"
                pressable || role == Role.Button || role == Role.Checkbox || role == Role.Switch || role == Role.RadioButton || role == Role.Tab -> "button"
                text != null -> "text"
                else -> "view"
            },
            text = text.takeIf { !input },
            testID = testID,
            label = label,
            placeholder = text.takeIf { input },
            value = if (input) config.getOrNull(SemanticsProperties.EditableText)?.text.orEmpty() else null,
            editable = if (input) !node.has(SemanticsProperties.Disabled) && config.getOrNull(SemanticsActions.SetText)?.action != null else null,
            role = when (role) {
                Role.Checkbox -> "checkbox"
                Role.RadioButton -> "radio"
                Role.Switch -> "switch"
                Role.Tab -> "tab"
                Role.Image -> "image"
                else -> null
            },
            disabled = true.takeIf { node.has(SemanticsProperties.Disabled) },
            checked = toggle?.let { it == ToggleableState.On },
            selected = config.getOrNull(SemanticsProperties.Selected)?.takeIf { it },
            rect = window.rectOf(box.left, box.top, box.right, box.bottom),
            source = "compose",
        )
    }

    private fun scrollerOf(engine: ComposeEngine, owner: SemanticsOwner, node: SemanticsNode, key: Any, window: Window, hidden: Boolean, parent: Scroller?): Scroller? {
        val config = node.config
        val vertical = config.getOrNull(SemanticsProperties.VerticalScrollAxisRange)
        val horizontal = config.getOrNull(SemanticsProperties.HorizontalScrollAxisRange)
        if (config.getOrNull(SemanticsActions.ScrollBy)?.action == null || (vertical == null && horizontal == null)) return null
        return ComposeScroller(engine, owner, node.id, key, vertical == null, window, hidden, parent)
    }
}

private class ComposeHandle(private val engine: ComposeEngine, private val owner: SemanticsOwner, first: SemanticsNode, override val key: Any) : ElementHandle {
    private val id = first.id
    private var last = first

    private fun node(): SemanticsNode = requireNotNull(owner.rootSemanticsNode.find(id)) { "This element is no longer on screen" }.also { last = it }

    override val canPress get() = last.clickable(false) || last.clickable(true)
    override val isInput get() = last.settable()

    private fun target(long: Boolean) = (runCatching { node() }.getOrNull() ?: last).ancestors().firstOrNull { it.clickable(long) }

    override fun blocked(long: Boolean) = target(long)?.ancestors()?.any { it.has(SemanticsProperties.Disabled) } == true

    override fun press(long: Boolean): String? = engine.guard {
        node()
        val target = requireNotNull(target(long)) {
            if (long) "Nothing here handles a long press" else "Nothing here handles a press: neither the element nor an ancestor has a click action"
        }
        val action = target.config.getOrNull(if (long) SemanticsActions.OnLongClick else SemanticsActions.OnClick)!!.action!!
        action()
        Snapshot.sendApplyNotifications()
        if (target.id == id) null else "ancestor"
    }

    override fun setText(text: String): String = engine.guard {
        val node = node()
        val set = requireNotNull(node.config.getOrNull(SemanticsActions.SetText)?.action) { "This element can't take text" }
        node.config.getOrNull(SemanticsActions.RequestFocus)?.action?.invoke()
        set(AnnotatedString(text))
        Snapshot.sendApplyNotifications()
        text
    }

    override fun submit() = engine.guard {
        val submit = requireNotNull(node().config.getOrNull(SemanticsActions.OnImeAction)?.action) { "This input has no IME action to submit" }
        submit()
        Snapshot.sendApplyNotifications()
    }
}

private class ComposeScroller(
    private val engine: ComposeEngine,
    private val owner: SemanticsOwner,
    private val id: Int,
    override val key: Any,
    override val horizontal: Boolean,
    private val window: Window,
    override val hidden: Boolean,
    override val parent: Scroller?,
) : Scroller {
    private fun node() = owner.rootSemanticsNode.find(id)

    private fun range(): ScrollAxisRange? = node()?.config?.let {
        if (horizontal) it.getOrNull(SemanticsProperties.HorizontalScrollAxisRange) else it.getOrNull(SemanticsProperties.VerticalScrollAxisRange)
    }

    // A lazy list counts in items, not pixels, and says so by being able to jump to an index.
    private fun byItems() = node()?.config?.getOrNull(SemanticsActions.ScrollToIndex)?.action != null

    private fun unit(value: Float): Double = if (byItems()) value.toDouble() else value / window.density.toDouble()

    override fun viewport(): Rect? = node()?.boundsInWindow?.let { window.rectOf(it.left, it.top, it.right, it.bottom) }?.takeIf { it.width > 0 && it.height > 0 }
    override fun offset() = range()?.let { unit(it.value()) }
    override fun max() = range()?.let { unit(it.maxValue()) }

    override fun canScroll(forward: Boolean): Boolean {
        val range = range() ?: return false
        val ahead = if (range.reverseScrolling) !forward else forward
        return if (ahead) range.value() < range.maxValue() else range.value() > 0f
    }

    private fun by(pixels: Float) = engine.guard {
        val node = requireNotNull(node()) { "This list is no longer on screen" }
        val scroll = requireNotNull(node.config.getOrNull(SemanticsActions.ScrollBy)?.action) { "This list can't be scrolled" }
        range()?.let { r -> engine.scrolled { r.value() } }
        if (horizontal) scroll(pixels, 0f) else scroll(0f, pixels)
        Snapshot.sendApplyNotifications()
    }

    private fun toIndex(index: Int): Boolean = engine.guard {
        val jump = node()?.config?.getOrNull(SemanticsActions.ScrollToIndex)?.action
        if (jump == null) {
            false
        } else {
            range()?.let { r -> engine.scrolled { r.value() } }
            jump(index)
            Snapshot.sendApplyNotifications()
            true
        }
    }

    // An index past the end is refused, so a doubling probe and a bisection find the last row.
    private fun tryIndex(index: Int) = try {
        toIndex(index)
    } catch (_: IllegalArgumentException) {
        false
    }

    private fun jumpToLast(): Boolean {
        if (!tryIndex(0)) return false
        var ok = 0
        var bad = 1
        while (bad < Int.MAX_VALUE / 2 && tryIndex(bad)) {
            ok = bad
            bad *= 2
        }
        while (bad - ok > 1) {
            val mid = ok + (bad - ok) / 2
            if (tryIndex(mid)) ok = mid else bad = mid
        }
        return tryIndex(ok)
    }

    override fun scrollBy(dp: Double) = by((dp * window.density).toFloat())

    // A pager reports plain pixels, so correcting by what is left over after the jump suits both.
    override suspend fun restore(start: Double?, settle: suspend () -> Unit) {
        if (!byItems() || start == null) return super.restore(start, settle)
        scrollToStart()
        settle()
        if (start <= 0) return
        tryIndex((start / LAZY_ITEM).toInt())
        settle()
        val left = start - (offset() ?: return)
        if (left != 0.0) {
            by(left.toFloat())
            settle()
        }
    }
    override fun scrollToStart() {
        if (!toIndex(0)) by(-UNLIMITED)
    }

    override fun scrollToEnd() {
        val info = node()?.config?.getOrNull(SemanticsProperties.CollectionInfo)
        val count = info?.let { if (horizontal) it.columnCount else it.rowCount } ?: -1
        // Lazy lists report no count (-1), so they are probed for their last row.
        if (count > 0 && tryIndex(count - 1)) return
        if (!jumpToLast()) by(UNLIMITED)
    }
}
