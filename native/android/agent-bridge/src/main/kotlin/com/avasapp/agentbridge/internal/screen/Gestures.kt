package com.avasapp.agentbridge.internal.screen

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/** Puts a finger on the screen. Coordinates are dp in the app window, like every rect the screen tools report. */
internal interface Touch {
    /** The app window, in dp. */
    fun screen(): Rect?

    /** Finger down at the start, steady moves, up at the end. */
    suspend fun drag(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Long, steps: Int)
}

/** Sends MotionEvents through the root view of the window under the finger, as the input system would. Call on the main thread. */
internal class MotionTouch(
    private val roots: () -> List<View>,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) : Touch {
    private class Space(val root: View, val originX: Int, val originY: Int)

    // The same base window and modal rule as ViewEngine.collect, so a dialog on top takes the finger.
    private fun spaces(): List<Space> {
        val windows = roots().filter { it.isAttachedToWindow && it.visibility == View.VISIBLE }
        val base = windows.lastOrNull { (it.layoutParams as? WindowManager.LayoutParams)?.type == WindowManager.LayoutParams.TYPE_BASE_APPLICATION } ?: windows.firstOrNull()
        val origin = IntArray(2).also { base?.getLocationOnScreen(it) }
        return windows.map { root ->
            val at = IntArray(2).also { root.getLocationOnScreen(it) }
            Space(root, at[0] - origin[0], at[1] - origin[1])
        }
    }

    override fun screen(): Rect? = spaces().firstOrNull()?.let { s ->
        val density = s.root.resources.displayMetrics.density
        Rect(0.0, 0.0, s.root.width / density.toDouble(), s.root.height / density.toDouble())
    }

    override suspend fun drag(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Long, steps: Int) {
        val all = spaces()
        // Topmost window that holds the start point; else the topmost.
        val space = all.lastOrNull { s ->
            val density = s.root.resources.displayMetrics.density
            val x = fromX * density - s.originX
            val y = fromY * density - s.originY
            x >= 0 && y >= 0 && x <= s.root.width && y <= s.root.height
        } ?: requireNotNull(all.lastOrNull()) { "No window on screen to touch" }
        val density = space.root.resources.displayMetrics.density
        fun px(x: Double, y: Double) = floatArrayOf((x * density - space.originX).toFloat(), (y * density - space.originY).toFloat())

        val downTime = SystemClock.uptimeMillis()
        val interval = (durationMs.toDouble() / steps).coerceAtLeast(1.0)
        fun send(action: Int, at: Double, x: Double, y: Double) {
            check(space.root.isAttachedToWindow) { "The window closed during the gesture" }
            val p = px(x, y)
            val event = MotionEvent.obtain(downTime, downTime + at.roundToInt(), action, p[0], p[1], 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            try {
                space.root.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
        }

        var lastX = fromX
        var lastY = fromY
        var up = false
        try {
            send(MotionEvent.ACTION_DOWN, 0.0, fromX, fromY)
            for (step in 1..steps) {
                pause(interval.toLong())
                lastX = fromX + (toX - fromX) * step / steps
                lastY = fromY + (toY - fromY) * step / steps
                send(MotionEvent.ACTION_MOVE, interval * step, lastX, lastY)
            }
            up = true
            send(MotionEvent.ACTION_UP, interval * steps, toX, toY)
        } finally {
            if (!up && space.root.isAttachedToWindow) send(MotionEvent.ACTION_CANCEL, interval * steps, lastX, lastY)
        }
    }
}
