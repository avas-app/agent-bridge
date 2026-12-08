package com.avasapp.agentbridge

import android.app.Activity
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import com.avasapp.agentbridge.internal.screen.MotionTouch
import com.avasapp.agentbridge.internal.screen.ScreenTools
import com.avasapp.agentbridge.internal.screen.ViewEngine
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

private class Pages : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    override fun getItemCount() = 3
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(
        TextView(parent.context).apply { layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT) },
    ) {}
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        (holder.itemView as TextView).text = "Page $position"
    }
}

private class SwipeRows : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    override fun getItemCount() = 100
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(
        TextView(parent.context).apply { layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 50) },
    ) {}
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        (holder.itemView as TextView).text = "Item $position"
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w400dp-h800dp-mdpi")
class GesturesTest {
    private val activity = Robolectric.buildActivity(Activity::class.java)
        .apply { get().setTheme(android.R.style.Theme_Material_Light_NoActionBar) }
        .setup()
        .get()
    private val looper = shadowOf(Looper.getMainLooper())
    private val roots = { listOf(activity.window.decorView) }
    private val tools = ScreenTools(
        ViewEngine(roots),
        frame = { looper.idleFor(Duration.ofMillis(16)) },
        touch = MotionTouch(roots, pause = { looper.idleFor(Duration.ofMillis(it)) }),
    )

    private fun args(json: String) = Json.parseToJsonElement(json) as JsonArray
    private fun swipe(json: String) = runBlocking { tools.swipe(args(json)) }.jsonObject
    private fun pan(json: String) = runBlocking { tools.pan(args(json)) }.jsonObject

    @Test
    fun `a swipe up scrolls a RecyclerView`() {
        val list = RecyclerView(activity).apply {
            layoutManager = LinearLayoutManager(activity)
            adapter = SwipeRows()
        }
        activity.setContentView(list)
        looper.idle()
        assertEquals(0, list.computeVerticalScrollOffset())
        val reply = swipe("""["up"]""")
        looper.idleFor(Duration.ofSeconds(1))
        assertTrue("offset ${list.computeVerticalScrollOffset()}", list.computeVerticalScrollOffset() > 100)
        assertEquals("250", reply.getValue("duration").toString())
        swipe("""["down", {"duration":100,"steps":4}]""")
        looper.idleFor(Duration.ofSeconds(1))
        assertEquals(0, list.computeVerticalScrollOffset())
    }

    @Test
    fun `a swipe left turns a ViewPager2 page`() {
        val pager = ViewPager2(activity).apply { adapter = Pages() }
        activity.setContentView(pager, ViewGroup.LayoutParams(400 * 1, 800))
        looper.idle()
        assertEquals(0, pager.currentItem)
        swipe("""[{"direction":"left","distance":250}]""")
        looper.idleFor(Duration.ofSeconds(2))
        assertEquals(1, pager.currentItem)
        swipe("""["right"]""")
        looper.idleFor(Duration.ofSeconds(2))
        assertEquals(0, pager.currentItem)
    }

    @Test
    fun `a pan from an element moves a draggable view`() {
        val box = object : View(activity) {
            var downX = 0f
            override fun onTouchEvent(event: MotionEvent): Boolean {
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> downX = event.rawX - translationX
                    MotionEvent.ACTION_MOVE -> translationX = event.rawX - downX
                }
                return true
            }
        }.apply { tag = "box" }
        activity.setContentView(FrameLayout(activity).apply { addView(box, FrameLayout.LayoutParams(100, 100)) })
        looper.idle()
        val reply = pan("""[{"from":"box","by":[150,0]}]""")
        assertEquals(150f, box.translationX, 1f)
        assertEquals("600", reply.getValue("duration").toString())
    }

    @Test
    fun `bad arguments are refused`() {
        activity.setContentView(FrameLayout(activity))
        for (call in listOf("""[]""", """["sideways"]""", """[{"to":[1,1],"by":[1,1]}]""", """[{"from":[1,2]}]""", """[{"direction":"up","speed":3}]""")) {
            assertThrows(call, IllegalArgumentException::class.java) { swipe(call) }
        }
    }

    private fun recorder(throwOn: Int = -1): Pair<FrameLayout, MutableList<Int>> {
        val seen = mutableListOf<Int>()
        val view = object : FrameLayout(activity) {
            override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                seen += event.actionMasked
                if (seen.size == throwOn) error("boom")
                return true
            }
        }
        activity.setContentView(view)
        looper.idle()
        return view to seen
    }

    @Test
    fun `a gesture that fails midway ends with a cancel`() {
        val (view, seen) = recorder(throwOn = 3)
        assertThrows(IllegalStateException::class.java) {
            runBlocking { MotionTouch({ listOf(view) }, pause = {}).drag(10.0, 10.0, 50.0, 50.0, 100, 5) }
        }
        assertEquals(MotionEvent.ACTION_CANCEL, seen.last())
    }

    @Test
    fun `a gesture stops when its window goes away`() {
        val (view, seen) = recorder()
        var pauses = 0
        val touch = MotionTouch({ listOf(view) }, pause = { if (++pauses == 2) activity.setContentView(FrameLayout(activity)) })
        assertThrows(IllegalStateException::class.java) { runBlocking { touch.drag(10.0, 10.0, 50.0, 50.0, 100, 5) } }
        assertEquals(listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE), seen)
    }

    @Test
    fun `a swipe returns once what it moved has stopped`() {
        var steps = 0
        val box = object : View(activity) {
            override fun onTouchEvent(event: MotionEvent): Boolean {
                if (event.actionMasked == MotionEvent.ACTION_UP) glide()
                return true
            }
            fun glide() {
                translationX -= 4f
                if (++steps < 40) postDelayed({ glide() }, 16)
            }
        }.apply { tag = "box" }
        activity.setContentView(FrameLayout(activity).apply { addView(box, FrameLayout.LayoutParams(300, 300)) })
        looper.idle()
        swipe("""[{"from":"box","by":[-100,0]}]""")
        assertEquals(40, steps)
    }

    @Test
    fun `a screen that keeps changing does not slow a swipe`() {
        var frames = 0
        val tools = ScreenTools(
            ViewEngine(roots),
            frame = { frames++; looper.idleFor(Duration.ofMillis(16)) },
            touch = MotionTouch(roots, pause = { looper.idleFor(Duration.ofMillis(it)) }),
        )
        var ticks = 0
        val ticker = object : TextView(activity) {
            fun tick() {
                text = "Tick ${ticks++}"
                if (ticks < 1000) postDelayed({ tick() }, 16)
            }
        }
        activity.setContentView(ticker)
        ticker.tick()
        looper.idleFor(Duration.ofMillis(16))
        runBlocking { tools.swipe(args("""["up"]""")) }
        assertTrue("waited $frames frames", frames < 30)
    }
}
