package com.avasapp.agentbridge

import android.widget.Toolbar
import android.view.MenuItem
import android.app.Activity
import android.app.AlertDialog
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.avasapp.agentbridge.internal.screen.ScreenTools
import com.avasapp.agentbridge.internal.screen.ViewEngine
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private class Rows : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    override fun getItemCount() = 100
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(
        TextView(parent.context).apply { layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 50) },
    ) {}
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        (holder.itemView as TextView).text = "Item $position"
    }
}

private class Named(private val name: String, private val picked: (String) -> Unit) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    override fun getItemCount() = 100
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(
        LinearLayout(parent.context).apply {
            layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 50)
            addView(Button(context), LinearLayout.LayoutParams(200, 50))
            addView(Button(context), LinearLayout.LayoutParams(100, 50))
        },
    ) {}
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        val row = holder.itemView as ViewGroup
        (row.getChildAt(0) as Button).apply { text = "$name $position"; setOnClickListener { picked("$name $position") } }
        (row.getChildAt(1) as Button).apply { text = "Go"; setOnClickListener { picked("go $name $position") } }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w400dp-h800dp-mdpi")
class ScreenToolsTest {
    private val activity = Robolectric.buildActivity(Activity::class.java)
        .apply { get().setTheme(android.R.style.Theme_Material_Light_NoActionBar) }
        .setup()
        .get()
    private var count = 0
    private var submitted: String? = null
    private val tools = ScreenTools(ViewEngine(), frame = { idle() })

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun show(vararg views: View, height: Int = 40) {
        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        for (view in views) column.addView(view, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height))
        activity.setContentView(column)
        idle()
    }

    private fun form(): Array<View> {
        val title = TextView(activity).apply { text = "Count: 0" }
        val add = Button(activity).apply {
            tag = "add"
            text = "Add"
            setOnClickListener { title.text = "Count: ${++count}" }
        }
        val name = EditText(activity).apply {
            tag = "name"
            hint = "Name"
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_SEND
            setOnEditorActionListener { v, action, _ ->
                if (action == EditorInfo.IME_ACTION_SEND) submitted = v.text.toString()
                true
            }
        }
        val agree = CheckBox(activity).apply { text = "Agree" }
        val card = LinearLayout(activity).apply {
            contentDescription = "Open card"
            setOnClickListener { count = 99 }
            addView(TextView(activity).apply { text = "Card title" }, LinearLayout.LayoutParams(100, 20))
        }
        val off = Button(activity).apply {
            id = androidx.recyclerview.R.id.item_touch_helper_previous_elevation
            text = "Off"
            isEnabled = false
            setOnClickListener { count = -1 }
        }
        return arrayOf(title, add, name, agree, card, off)
    }

    private fun args(json: String) = Json.parseToJsonElement(json) as JsonArray
    private fun text(options: String = """{"format":"text"}"""): String = tools.snapshot(args("[$options]")).jsonPrimitive.content
    private fun press(json: String): JsonElement = runBlocking { tools.press(args(json)) }
    private fun fill(json: String): JsonElement = runBlocking { tools.fill(args(json)) }
    private fun scroll(json: String): JsonElement = runBlocking { tools.scroll(args(json)) }

    @Test
    fun `snapshot reads like the JS runtime's`() {
        show(*form())
        assertEquals(
            """
            text "Count: 0"
            button #add "Add"
            input #name placeholder="Name" value=""
            checkbox "Agree" unchecked
            button "Card title" label="Open card"
            button #item_touch_helper_previous_elevation "Off" disabled
            """.trimIndent(),
            text(),
        )
        val add = tools.snapshot(args("[]")).jsonObject.getValue("elements").jsonArray[1].jsonObject
        assertEquals("view", add.getValue("source").jsonPrimitive.content)
        assertEquals("android.widget.Button", add.getValue("native").jsonPrimitive.content)
        val rect = add.getValue("rect").jsonObject.mapValues { it.value.jsonPrimitive.content.toInt() }
        assertEquals(mapOf("x" to 0, "y" to top() + 40, "width" to 400, "height" to 40), rect)
    }

    /** Where the content starts under the status bar. */
    private fun top(): Int {
        val at = IntArray(2)
        (activity.findViewById<ViewGroup>(android.R.id.content)).getLocationInWindow(at)
        return at[1]
    }

    @Test
    fun `presses by testID, text, label and point`() {
        show(*form())
        press("""["add"]""")
        press("""[{"text":"Add"}]""")
        assertEquals(2, count)
        assertTrue("\"Count: 2\"" in text())
        press("""[{"at":[10,${top() + 60}]}]""")
        assertEquals(3, count)
        press("""["Open card"]""")
        assertEquals(99, count)
        press("""["Agree"]""")
        assertTrue("checkbox \"Agree\" checked" in text())
    }

    @Test
    fun `refuses a disabled button unless forced`() {
        show(*form())
        assertThrows(IllegalArgumentException::class.java) { press("""["Off"]""") }
        press("""["Off", {"force":true}]""")
        assertEquals(-1, count)
    }

    @Test
    fun `refuses to press through a disabled ancestor`() {
        val row = LinearLayout(activity).apply {
            setOnClickListener { count = 1 }
            setOnLongClickListener { count = 2; true }
            isEnabled = false
            addView(TextView(activity).apply { tag = "inner"; text = "Inner" }, LinearLayout.LayoutParams(100, 20))
        }
        val box = LinearLayout(activity).apply {
            isEnabled = false
            addView(Button(activity).apply { tag = "boxed"; setOnClickListener { count = 3 } }, LinearLayout.LayoutParams(100, 40))
        }
        show(row, box)
        for (call in listOf("""["inner"]""", """["inner", {"long":true}]""", """["boxed"]""")) {
            val error = assertThrows(IllegalArgumentException::class.java) { press(call) }
            assertTrue(error.message!!, "disabled" in error.message!!)
        }
        assertEquals(0, count)
        press("""["inner", {"force":true}]""")
        assertEquals(1, count)
    }

    @Test
    fun `fills and submits`() {
        show(*form())
        val reply = fill("""["Name", "Ada", {"submit":true}]""").jsonObject
        assertEquals("Ada", reply.getValue("filled").jsonPrimitive.content)
        assertEquals("Ada", submitted)
        assertTrue("input #name placeholder=\"Name\" value=\"Ada\"" in text())
        assertThrows(IllegalArgumentException::class.java) { fill("""["add", "x"]""") }
    }

    @Test
    fun `scrolls a ScrollView to a target and to either end`() {
        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        repeat(60) { i -> column.addView(TextView(activity).apply { text = "Line $i" }, LinearLayout.LayoutParams(200, 50)) }
        activity.setContentView(ScrollView(activity).apply { addView(column) })
        idle()
        assertTrue("\"Line 50\"" !in text())
        assertEquals("true", scroll("""["Line 50"]""").jsonObject.getValue("onScreen").toString())
        assertTrue("\"Line 50\"" in text())
        assertEquals("0.0", scroll("""[{"toStart":true}]""").jsonObject.getValue("offset").toString())
        scroll("""[{"by":100}]""")
        assertTrue("\"Line 0\"" !in text())
    }

    @Test
    fun `pages a RecyclerView to a row it has not bound`() {
        activity.setContentView(RecyclerView(activity).apply {
            layoutManager = LinearLayoutManager(activity)
            adapter = Rows()
        })
        idle()
        assertEquals("true", scroll("""["Item 80"]""").jsonObject.getValue("onScreen").toString())
        scroll("""[{"toStart":true}]""")
        assertTrue("\"Item 0\"" in text())
        scroll("""[{"toEnd":true}]""")
        assertTrue("\"Item 99\"" in text())
    }

    @Test
    fun `a dialog hides what is behind it`() {
        show(*form())
        AlertDialog.Builder(activity).setMessage("Sure?").setPositiveButton("Yes", null).show()
        idle()
        val shown = text()
        assertTrue(shown, "\"Sure?\"" in shown && "#add" !in shown && "hidden: on screens not in front" in shown)
        assertThrows(IllegalArgumentException::class.java) { press("""["add"]""") }
    }

    @Test
    fun `presses the toolbar overflow button`() {
        val bar = Toolbar(activity)
        bar.menu.add("Settings").setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        show(bar, height = 60)
        assertTrue(text(), "button label=\"More options\"" in text())
        press("""["More options"]""")
        idle()
        assertTrue(text(), "\"Settings\"" in text())
    }

    @Test
    fun `a container with only a resource id is not listed`() {
        val plain = LinearLayout(activity).apply {
            id = androidx.compose.ui.R.id.compose_view_saveable_id_tag
            addView(TextView(activity).apply { text = "Inside" }, LinearLayout.LayoutParams(100, 20))
        }
        val tagged = LinearLayout(activity).apply { tag = "tagged" }
        val item = LinearLayout(activity).apply {
            setOnClickListener { }
            addView(View(activity).apply { id = androidx.compose.ui.R.id.consume_window_insets_tag }, LinearLayout.LayoutParams(20, 20))
            addView(LinearLayout(activity).apply {
                id = androidx.compose.ui.R.id.hide_in_inspector_tag
                addView(TextView(activity).apply { id = androidx.compose.ui.R.id.inspection_slot_table_set; text = "Home" })
            })
        }
        val list = ScrollView(activity).apply { id = androidx.compose.ui.R.id.wrapped_composition_tag }
        show(plain, tagged, item, list)
        assertEquals("text \"Inside\"\nview #tagged\nbutton \"Home\"\nview #wrapped_composition_tag", text())
    }

    @Test
    fun `fill with submit reports what was typed when the app clears the field`() {
        val input = EditText(activity).apply {
            tag = "chat"
            isSingleLine = true
            setOnEditorActionListener { v, _, _ -> v.text = ""; true }
        }
        show(input)
        val reply = fill("""["chat", "Hello", {"submit":true}]""").jsonObject
        assertEquals("Hello", reply.getValue("filled").jsonPrimitive.content)
        assertEquals("", reply.getValue("element").jsonObject.getValue("value").jsonPrimitive.content)
    }

    @Test
    fun `scroll pages each list and within picks one`() {
        var picked = ""
        fun list(name: String) = RecyclerView(activity).apply {
            tag = name
            layoutManager = LinearLayoutManager(activity)
            adapter = Named(name) { picked = it }
        }
        show(list("top"), list("bottom"), height = 200)
        press("""["bottom 60", {"scroll":true}]""")
        assertEquals("bottom 60", picked)
        press("""["Go", {"within":"top","index":0}]""")
        assertTrue(picked, picked.startsWith("go top"))
        press("""["Go", {"within":"bottom","index":0}]""")
        assertTrue(picked, picked.startsWith("go bottom"))
        press("""["top 70", {"scroll":true,"within":"top"}]""")
        assertEquals("top 70", picked)
        assertThrows(IllegalArgumentException::class.java) { press("""["bottom 5", {"scroll":true,"within":"top"}]""") }
    }

    private fun row(child: View) = LinearLayout(activity).apply {
        setOnClickListener { count++ }
        addView(child, LinearLayout.LayoutParams(40, 40))
        addView(TextView(activity).apply { text = "Podcast" }, LinearLayout.LayoutParams(100, 20))
    }

    @Test
    fun `a press walks past a clickable view that has no listener`() {
        val avatar = android.widget.ImageView(activity).apply { tag = "avatar"; contentDescription = "Cover"; isClickable = true }
        show(row(avatar))
        assertEquals("ancestor", press("""["avatar"]""").jsonObject.getValue("via").jsonPrimitive.content)
        assertEquals(1, count)
    }

    @Test
    fun `a clickable view without a listener or description is not a button`() {
        show(View(activity).apply { tag = "scrim"; isClickable = true })
        assertEquals("view #scrim", text())
        val error = assertThrows(IllegalArgumentException::class.java) { press("""["scrim"]""") }
        assertTrue(error.message!!, "Nothing here handles a press" in error.message!!)
    }

    @Test
    fun `refuses a disabled control inside a clickable row`() {
        for (more in listOf(android.widget.ImageView(activity), TextView(activity))) {
            show(row(more.apply { tag = "more"; isClickable = true; isEnabled = false }))
            val error = assertThrows(IllegalArgumentException::class.java) { press("""["more"]""") }
            assertTrue(error.message!!, "disabled" in error.message!!)
        }
        assertEquals(0, count)
    }

    @Test
    fun `an id-only container is a target and a scope but not a line`() {
        fun button(into: Int) = Button(activity).apply { text = "Go"; setOnClickListener { count = into } }
        val section = LinearLayout(activity).apply {
            id = androidx.compose.ui.R.id.compose_view_saveable_id_tag
            addView(button(1), LinearLayout.LayoutParams(100, 40))
        }
        show(section, button(2))
        assertEquals("button \"Go\" index=0\nbutton \"Go\" index=1", text())
        press("""["Go", {"within":"compose_view_saveable_id_tag"}]""")
        assertEquals(1, count)
        assertEquals("button \"Go\"", text("""{"format":"text","within":"compose_view_saveable_id_tag"}"""))
        val elements = tools.snapshot(args("[]")).jsonObject.getValue("elements").jsonArray
        assertTrue(elements.toString(), elements.any { it.jsonObject["testID"]?.jsonPrimitive?.content == "compose_view_saveable_id_tag" })
    }
}
