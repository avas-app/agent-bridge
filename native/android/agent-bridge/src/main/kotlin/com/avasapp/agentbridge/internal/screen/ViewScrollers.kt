package com.avasapp.agentbridge.internal.screen

import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import androidx.recyclerview.widget.RecyclerView
import kotlin.math.roundToInt

// RecyclerView and NestedScrollView are the app's to bring; only touch their classes when it has them.
private fun has(name: String) = runCatching { Class.forName(name) }.isSuccess
private val hasRecyclerView by lazy { has("androidx.recyclerview.widget.RecyclerView") }

private fun isNestedScrollView(view: View) =
    generateSequence<Class<*>>(view.javaClass) { it.superclass }.any { it.name == "androidx.core.widget.NestedScrollView" }

internal fun scrollerOf(view: View, window: Window, hidden: Boolean, parent: Scroller?): Scroller? = when {
    view is ScrollView || isNestedScrollView(view) -> FrameScroller(view as ViewGroup, false, window, hidden, parent)
    view is HorizontalScrollView -> FrameScroller(view, true, window, hidden, parent)
    view is AbsListView -> ListScroller(view, window, hidden, parent)
    hasRecyclerView -> RecyclerScrollers.of(view, window, hidden, parent)
    else -> null
}

private abstract class ViewScroller(
    private val view: View,
    override val horizontal: Boolean,
    protected val window: Window,
    override val hidden: Boolean,
    override val parent: Scroller?,
) : Scroller {
    override val key: Any get() = view
    override fun viewport(): Rect? = window.rectOf(view).takeIf { it.width > 0 && it.height > 0 }
    override fun canScroll(forward: Boolean): Boolean {
        val direction = if (forward) 1 else -1
        return if (horizontal) view.canScrollHorizontally(direction) else view.canScrollVertically(direction)
    }
    protected fun pixels(dp: Double) = (dp * window.density).roundToInt()
    protected fun dp(pixels: Int) = (pixels / window.density).toDouble()
}

/** ScrollView, HorizontalScrollView and NestedScrollView: one child, positioned by scrollX/scrollY. */
private class FrameScroller(
    private val view: ViewGroup,
    horizontal: Boolean,
    window: Window,
    hidden: Boolean,
    parent: Scroller?,
) : ViewScroller(view, horizontal, window, hidden, parent) {
    private fun limit(): Int {
        val child = view.getChildAt(0) ?: return 0
        val margins = child.layoutParams as? ViewGroup.MarginLayoutParams
        val content = if (horizontal) {
            child.width + view.paddingLeft + view.paddingRight + (margins?.let { it.leftMargin + it.rightMargin } ?: 0) - view.width
        } else {
            child.height + view.paddingTop + view.paddingBottom + (margins?.let { it.topMargin + it.bottomMargin } ?: 0) - view.height
        }
        return content.coerceAtLeast(0)
    }

    private fun position() = if (horizontal) view.scrollX else view.scrollY

    private fun moveTo(pixels: Int) {
        val to = pixels.coerceIn(0, limit())
        if (horizontal) view.scrollTo(to, view.scrollY) else view.scrollTo(view.scrollX, to)
    }

    override fun offset() = dp(position())
    override fun max() = dp(limit())
    override fun canScroll(forward: Boolean) = if (forward) position() < limit() else position() > 0
    override fun scrollBy(dp: Double) = moveTo(position() + pixels(dp))
    override fun scrollToStart() = moveTo(0)
    override fun scrollToEnd() = moveTo(limit())
}

private class ListScroller(private val view: AbsListView, window: Window, hidden: Boolean, parent: Scroller?) :
    ViewScroller(view, false, window, hidden, parent) {
    override fun offset(): Double? = null
    override fun max(): Double? = null
    override fun scrollBy(dp: Double) = view.scrollListBy(pixels(dp))
    override fun scrollToStart() = view.setSelection(0)
    override fun scrollToEnd() = view.setSelection((view.count - 1).coerceAtLeast(0))
}

private object RecyclerScrollers {
    fun of(view: View, window: Window, hidden: Boolean, parent: Scroller?): Scroller? =
        (view as? RecyclerView)?.let {
            val layout = it.layoutManager
            Recycler(it, layout != null && layout.canScrollHorizontally() && !layout.canScrollVertically(), window, hidden, parent)
        }

    private class Recycler(private val list: RecyclerView, horizontal: Boolean, window: Window, hidden: Boolean, parent: Scroller?) :
        ViewScroller(list, horizontal, window, hidden, parent) {
        // Estimates from the rows laid out, as RecyclerView's own scrollbar uses.
        override fun offset() = dp(if (horizontal) list.computeHorizontalScrollOffset() else list.computeVerticalScrollOffset())

        override fun max() = dp(
            if (horizontal) {
                list.computeHorizontalScrollRange() - list.computeHorizontalScrollExtent()
            } else {
                list.computeVerticalScrollRange() - list.computeVerticalScrollExtent()
            }.coerceAtLeast(0),
        )

        override fun scrollBy(dp: Double) = if (horizontal) list.scrollBy(pixels(dp), 0) else list.scrollBy(0, pixels(dp))
        override fun scrollToStart() = list.scrollToPosition(0)
        override fun scrollToEnd() = list.scrollToPosition(((list.adapter?.itemCount ?: 0) - 1).coerceAtLeast(0))
    }
}
