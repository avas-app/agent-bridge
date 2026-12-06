package com.margelo.nitro.agentbridge

import android.app.Activity
import android.content.pm.ApplicationInfo
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import com.margelo.nitro.core.Promise

class HybridAgentBridgeNitro : HybridAgentBridgeNitroSpec() {
  companion object : HybridAgentBridgeNitroSpec.Companion {
    // Looked for in the app's classes to find this code in a build.
    private const val MARKER = "AGENT_BRIDGE_NITRO_NATIVE"
    private val main = Handler(Looper.getMainLooper())

    // NitroUI's host holds the one Activity; reading it by name keeps this module free of the renderer.
    private fun activity(): Activity {
      val host = Class.forName("com.margelo.nitro.renderer.AndroidHost")
      val instance = host.getField("INSTANCE").get(null)
      val found = host.getMethod("getActivity").invoke(instance) as Activity
      check(found.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
        "Not available in release builds"
      }
      return found
    }

    private fun density(root: View) = root.resources.displayMetrics.density

    // androidx classes are matched by name so this module needs no androidx dependency.
    private fun hasAncestorNamed(view: View, name: String): Boolean {
      var type: Class<*>? = view.javaClass
      while (type != null) {
        if (type.simpleName == name) return true
        type = type.superclass
      }
      return false
    }

    private fun isRecycler(view: View) = hasAncestorNamed(view, "RecyclerView")

    private fun isScroller(view: View) =
      view is ScrollView || view is HorizontalScrollView ||
        hasAncestorNamed(view, "NestedScrollView") || isRecycler(view)

    private fun recyclerValue(view: View, method: String): Int =
      view.javaClass.getMethod(method).invoke(view) as Int

    private fun scrollerAt(root: View, x: Float, y: Float): View {
      var found: View? = null
      fun walk(view: View, left: Float, top: Float) {
        if (view.visibility != View.VISIBLE) return
        val inside = left >= 0 && top >= 0 && left < view.width && top < view.height
        if (!inside) return
        if (isScroller(view)) found = view
        if (view is ViewGroup) {
          for (i in 0 until view.childCount) {
            val child = view.getChildAt(i)
            walk(child, left + view.scrollX - child.left, top + view.scrollY - child.top)
          }
        }
      }
      walk(root, x, y)
      return checkNotNull(found) { "No scroll view at ($x, $y) [$MARKER]" }
    }

    private fun scrollerAtPoint(x: Double, y: Double): View {
      val root = activity().window.decorView
      val d = density(root)
      return scrollerAt(root, (x * d).toFloat(), (y * d).toFloat())
    }

    private fun stateOf(view: View): ScrollState {
      val d = density(view)
      val (offsetX, offsetY) = view.scrollX to view.scrollY
      val (rangeX, rangeY) = if (isRecycler(view)) {
        recyclerValue(view, "computeHorizontalScrollRange") to recyclerValue(view, "computeVerticalScrollRange")
      } else {
        val content = (view as? ViewGroup)?.getChildAt(0)
        (content?.width ?: 0) to (content?.height ?: 0)
      }
      val (x, y) = if (isRecycler(view)) {
        recyclerValue(view, "computeHorizontalScrollOffset") to recyclerValue(view, "computeVerticalScrollOffset")
      } else {
        offsetX to offsetY
      }
      return ScrollState(
        offsetX = x / d.toDouble(),
        offsetY = y / d.toDouble(),
        maxX = maxOf(0, rangeX - view.width + view.paddingLeft + view.paddingRight) / d.toDouble(),
        maxY = maxOf(0, rangeY - view.height + view.paddingTop + view.paddingBottom) / d.toDouble(),
        width = view.width / d.toDouble(),
        height = view.height / d.toDouble(),
      )
    }

    override val enabled: Boolean
      get() = try {
        activity()
        true
      } catch (error: Throwable) {
        false
      }

    override fun scrollState(x: Double, y: Double): ScrollState = stateOf(scrollerAtPoint(x, y))

    override fun scrollTo(x: Double, y: Double, offsetX: Double, offsetY: Double, animated: Boolean): ScrollState {
      val view = scrollerAtPoint(x, y)
      val d = density(view)
      val state = stateOf(view)
      val targetX = (offsetX.coerceIn(0.0, state.maxX) * d).toInt()
      val targetY = (offsetY.coerceIn(0.0, state.maxY) * d).toInt()
      if (isRecycler(view)) {
        view.scrollBy(targetX - (state.offsetX * d).toInt(), targetY - (state.offsetY * d).toInt())
      } else if (animated && view is ScrollView) {
        view.smoothScrollTo(targetX, targetY)
      } else if (animated && view is HorizontalScrollView) {
        view.smoothScrollTo(targetX, targetY)
      } else {
        view.scrollTo(targetX, targetY)
      }
      return stateOf(view)
    }

    override fun swipe(
      fromX: Double,
      fromY: Double,
      toX: Double,
      toY: Double,
      durationMs: Double,
      steps: Double,
    ): Promise<Unit> {
      val root = activity().window.decorView
      val d = density(root)
      val count = maxOf(1, steps.toInt())
      val interval = maxOf(1L, (durationMs / count).toLong())
      val promise = Promise<Unit>()
      val down = SystemClock.uptimeMillis()
      fun send(action: Int, x: Double, y: Double) {
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, (x * d).toFloat(), (y * d).toFloat(), 0)
        try {
          root.dispatchTouchEvent(event)
        } finally {
          event.recycle()
        }
      }
      main.post {
        try {
          send(MotionEvent.ACTION_DOWN, fromX, fromY)
          for (i in 1..count) {
            val t = i.toDouble() / count
            main.postDelayed({
              try {
                val x = fromX + (toX - fromX) * t
                val y = fromY + (toY - fromY) * t
                send(if (i == count) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE, x, y)
                if (i == count) promise.resolve(Unit)
              } catch (error: Throwable) {
                promise.reject(error)
              }
            }, interval * i)
          }
        } catch (error: Throwable) {
          promise.reject(error)
        }
      }
      return promise
    }
  }
}
