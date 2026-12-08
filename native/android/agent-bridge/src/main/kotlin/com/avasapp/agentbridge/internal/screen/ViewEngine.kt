package com.avasapp.agentbridge.internal.screen

import android.content.res.Resources
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import android.widget.AbsSpinner
import android.widget.AdapterView
import android.widget.Button
import android.widget.CheckBox
import android.widget.CompoundButton
import android.widget.EditText
import android.widget.RadioButton
import android.widget.TextView

/** Reads a subtree the View walk can't see into, such as a Compose host. */
internal interface SubtreeEngine {
    /** True when this engine took the view itself. Its child views are left to [descend]. */
    fun collect(view: View, walk: Walk, descend: (View, Walk) -> Unit): Boolean

    /** Whether something this engine started is still moving. */
    fun busy(): Boolean = false
}

/** Where a walk is, and what it has collected. */
internal class Walk(
    val window: Window,
    val hidden: Boolean,
    val parent: Rec?,
    val button: Rec?,
    val scroller: Scroller?,
    val out: MutableList<Rec>,
    val scrollables: MutableList<Scroller>,
) {
    fun under(parent: Rec? = this.parent, button: Rec? = this.button, hidden: Boolean = this.hidden, scroller: Scroller? = this.scroller) =
        Walk(window, hidden, parent, button, scroller, out, scrollables)
}

/** Maps pixels of one window to dp in the app window's coordinates. */
internal class Window(val density: Float, val offsetX: Int, val offsetY: Int) {
    fun rectOf(left: Float, top: Float, right: Float, bottom: Float) =
        Rect(((left + offsetX) / density).toDouble(), ((top + offsetY) / density).toDouble(), ((right - left) / density).toDouble(), ((bottom - top) / density).toDouble())

    fun rectOf(view: View): Rect {
        val at = IntArray(2)
        view.getLocationInWindow(at)
        return Rect(
            ((at[0] + offsetX) / density).toDouble(),
            ((at[1] + offsetY) / density).toDouble(),
            (view.width / density).toDouble(),
            (view.height / density).toDouble(),
        )
    }
}

/** A [Found] still being filled in: text arrives from the views under it. */
internal class Rec(
    var element: ScreenElement,
    val handle: ElementHandle,
    val onScreen: Boolean,
    val hidden: Boolean,
    val parent: Rec?,
    val scroller: Scroller?,
) {
    val texts = mutableListOf<String>()
}

private const val FRAMEWORK_PACKAGE = 0x01

// Data binding's own tags are not the app's.
private fun tagOf(view: View): String? =
    (view.tag as? String)?.takeIf { it.isNotBlank() && !it.startsWith("layout/") && !it.startsWith("binding_") }

internal fun testIdOf(view: View): String? {
    tagOf(view)?.let { return it }
    val id = view.id
    // Package 0 is a generated id; the framework's own ids (android:id/content) name nothing of the app's.
    if (id == View.NO_ID || id ushr 24 == 0 || id ushr 24 == FRAMEWORK_PACKAGE) return null
    return try {
        view.resources.getResourceEntryName(id)
    } catch (_: Resources.NotFoundException) {
        null
    }
}

private fun isAdapterItem(view: View) = (view.parent as? AdapterView<*>)?.onItemClickListener != null

// The toolbar's overflow button overrides performClick and sets no listener. A bare container or selectable text is not a control.
private fun clicksItself(view: View) =
    view !is TextView && (view !is ViewGroup || view is AbsSpinner || !view.contentDescription.isNullOrBlank()) &&
        view.createAccessibilityNodeInfo()?.actionList?.any { it.id == AccessibilityNodeInfo.ACTION_CLICK } == true

internal fun isPressable(view: View): Boolean =
    view !is EditText && (view is CompoundButton || isAdapterItem(view) || (view.isClickable && (view.hasOnClickListeners() || view is Button || clicksItself(view))))

private fun children(view: View): List<View> =
    if (view is ViewGroup) (0 until view.childCount).map { view.getChildAt(it) } else emptyList()

/** Whether a clickable view wraps an input or two or more controls: then it is layout, and its loose text stays text. */
private fun wrapsControls(view: View): Boolean {
    var controls = 0
    val todo = ArrayDeque(children(view))
    while (todo.isNotEmpty()) {
        val next = todo.removeLast()
        if (next is EditText) return true
        if (isPressable(next)) {
            if (++controls >= 2) return true
        } else {
            todo.addAll(children(next))
        }
    }
    return false
}

private class ViewHandle(private val view: View) : ElementHandle {
    override val key: Any get() = view
    override val canPress: Boolean get() = isPressable(view)
    override val isInput: Boolean get() = view is EditText

    private fun chainFrom(start: View) = generateSequence(start) { it.parent as? View }

    private fun pressTarget(long: Boolean): View? =
        chainFrom(view).firstOrNull { if (long) it.isLongClickable else isPressable(it) || (it === view && it.hasOnClickListeners()) }

    override fun blocked(long: Boolean): Boolean = pressTarget(long)?.let { target -> chainFrom(target).any { !it.isEnabled } } == true

    override fun press(long: Boolean): String? {
        val target = requireNotNull(pressTarget(long)) {
            if (long) "Nothing here handles a long press" else "Nothing here handles a press: neither the element nor an ancestor has a click listener"
        }
        if (long) {
            target.performLongClick()
            return if (target === view) null else "ancestor"
        }
        val list = target.parent as? AdapterView<*>
        if (!target.hasOnClickListeners() && target !is CompoundButton && list?.onItemClickListener != null) {
            val position = list.getPositionForView(target)
            list.performItemClick(target, position, list.getItemIdAtPosition(position))
        } else {
            target.performClick()
        }
        return if (target === view) null else "ancestor"
    }

    override fun setText(text: String): String {
        val input = view as EditText
        input.requestFocus()
        input.setText(text)
        // Input filters (maxLength) may have shortened it.
        input.setSelection(input.text.length)
        return input.text.toString()
    }

    override fun submit() {
        val input = view as EditText
        val action = input.imeOptions and EditorInfo.IME_MASK_ACTION
        input.onEditorAction(if (action == EditorInfo.IME_ACTION_UNSPECIFIED) EditorInfo.IME_ACTION_DONE else action)
    }
}

/** The View tree of every window. [extensions] take over subtrees such as Compose hosts. */
internal class ViewEngine(
    private val roots: () -> List<View> = { windowRoots() },
    private val extensions: List<SubtreeEngine> = emptyList(),
) : ScreenSource {
    override fun busy(): Boolean =
        roots().any { it.visibility == View.VISIBLE && it.isLayoutRequested } || extensions.any { it.busy() }

    override fun collect(): Collected {
        val windows = roots().filter { it.isAttachedToWindow }
        // A stopped activity's decor view is set invisible.
        val shown = windows.map { it.visibility == View.VISIBLE }
        val activities = windows.indices.filter { paramsOf(windows[it])?.type == WindowManager.LayoutParams.TYPE_BASE_APPLICATION }
        val base = windows.getOrNull(activities.lastOrNull { shown[it] } ?: shown.indexOfFirst { it })
        val origin = IntArray(2).also { base?.getLocationOnScreen(it) }
        // A window that takes every touch, like a dialog, hides the ones opened before it.
        val modal = windows.indices.lastOrNull { shown[it] && isModal(windows[it]) } ?: 0

        val out = mutableListOf<Rec>()
        val scrollables = mutableListOf<Scroller>()
        windows.forEachIndexed { index, root ->
            val at = IntArray(2).also { root.getLocationOnScreen(it) }
            val window = Window(root.resources.displayMetrics.density, at[0] - origin[0], at[1] - origin[1])
            walk(root, Walk(window, !shown[index] || index < modal, null, null, null, out, scrollables))
        }
        return Collected(finish(out), scrollables)
    }

    private fun paramsOf(root: View) = root.layoutParams as? WindowManager.LayoutParams

    private fun isModal(root: View): Boolean {
        val flags = paramsOf(root)?.flags ?: return false
        val through = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        return flags and through == 0
    }

    private fun walk(view: View, at: Walk) {
        if (extensions.any { it.collect(view, at, ::walk) }) return
        val hidden = at.hidden ||
            view.visibility != View.VISIBLE ||
            view.alpha == 0f ||
            view.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        val own = scrollerOf(view, at.window, hidden, at.scroller)?.also { at.scrollables += it }
        val scroller = own ?: at.scroller

        val input = view as? EditText
        val pressable = isPressable(view)
        val testID = testIdOf(view)
        val label = view.contentDescription?.toString()?.takeIf { it.isNotBlank() }
        val text = (view as? TextView)?.takeIf { it !is EditText }?.text?.toString()?.replace(Regex("\\s+"), " ")?.trim().orEmpty()

        fun record(): Rec {
            val rec = Rec(
                element(view, at.window, testID, label, input, pressable),
                ViewHandle(view),
                !hidden && isOnScreen(view),
                hidden,
                at.parent,
                scroller,
            )
            at.out += rec
            return rec
        }

        // A Switch has its own text; a clickable layout takes the text under it unless it wraps controls.
        val button = pressable && !wrapsControls(view)
        // A resource id alone names layout, not content: containers and a button's own parts would drown the snapshot.
        val named = testID != null && (tagOf(view) != null || own != null || view.isLongClickable || ((view !is ViewGroup || view is WebView) && at.button == null))
        var rec = if (input != null || pressable || named || label != null) record() else null
        val owner = when {
            button -> rec
            input != null -> null
            else -> at.button
        }
        // A hidden view's text must not show up in a visible button.
        if (text.isNotEmpty() && (!hidden || owner?.hidden != false)) {
            val target = owner ?: rec ?: record().also { rec = it }
            target.texts += text
        }
        val inner = at.under(parent = rec ?: at.parent, button = if (input != null) null else if (button) rec else at.button, hidden = hidden, scroller = scroller)
        for (child in children(view)) walk(child, inner)
    }

    private fun element(view: View, window: Window, testID: String?, label: String?, input: EditText?, pressable: Boolean): ScreenElement {
        var element = ScreenElement(
            kind = when {
                input != null -> "input"
                pressable -> "button"
                else -> "view"
            },
            testID = testID,
            label = label,
            disabled = true.takeIf { !view.isEnabled },
            selected = true.takeIf { view.isSelected },
            rect = window.rectOf(view),
            source = "view",
            native = view.javaClass.name,
        )
        if (view is CompoundButton) {
            element = element.copy(
                checked = view.isChecked,
                role = when (view) {
                    is CheckBox -> "checkbox"
                    is RadioButton -> "radio"
                    else -> "switch"
                },
            )
        }
        if (input != null) {
            element = element.copy(
                value = input.text.toString(),
                placeholder = input.hint?.toString()?.takeIf { it.isNotEmpty() },
                editable = input.isEnabled && input.keyListener != null && input.inputType != InputType.TYPE_NULL,
            )
        }
        return element
    }

    private fun isOnScreen(view: View): Boolean {
        if (!view.isShown || view.width <= 0 || view.height <= 0) return false
        val visible = android.graphics.Rect()
        return view.getGlobalVisibleRect(visible) && !visible.isEmpty
    }

    private fun finish(records: List<Rec>): List<Found> {
        val done = HashMap<Rec, Found>()
        return records.map { rec ->
            var element = rec.element
            if (rec.texts.isNotEmpty()) {
                element = element.copy(text = rec.texts.joinToString(" "), kind = if (element.kind == "view") "text" else element.kind)
            }
            Found(element, rec.handle, rec.onScreen, rec.hidden, rec.parent?.let { done[it] }, rec.scroller).also { done[rec] = it }
        }
    }
}
