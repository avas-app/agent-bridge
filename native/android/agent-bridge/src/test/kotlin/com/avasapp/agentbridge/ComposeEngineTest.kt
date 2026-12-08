package com.avasapp.agentbridge

import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import android.widget.Button
import androidx.activity.ComponentActivity
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.avasapp.agentbridge.internal.screen.ComposeEngine
import com.avasapp.agentbridge.internal.screen.MotionTouch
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
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w400dp-h800dp-mdpi")
class ComposeEngineTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private var count by mutableIntStateOf(0)
    private var name by mutableStateOf("")
    private var offset by mutableIntStateOf(0)
    private var forced = 0

    private fun frame() {
        rule.mainClock.advanceTimeByFrame()
        rule.waitForIdle()
    }

    private val engine = ComposeEngine()
    private val roots = { listOf(rule.activity.window.decorView) }
    private val tools by lazy {
        ScreenTools(ViewEngine(roots, listOf(engine)), frame = { frame() }, touch = MotionTouch(roots, pause = { rule.mainClock.advanceTimeBy(it); rule.waitForIdle() }))
    }

    private fun args(json: String) = Json.parseToJsonElement(json) as JsonArray
    private fun text(): String = tools.snapshot(args("""[{"format":"text"}]""")).jsonPrimitive.content
    private fun elements() = tools.snapshot(args("[]")).jsonObject.getValue("elements").jsonArray.map { it.jsonObject }
    private fun press(json: String): JsonElement = runBlocking { tools.press(args(json)) }
    private fun fill(json: String): JsonElement = runBlocking { tools.fill(args(json)) }
    private fun scroll(json: String): JsonElement = runBlocking { tools.scroll(args(json)) }

    @OptIn(ExperimentalFoundationApi::class)
    private fun show() = rule.setContent {
        Column {
            BasicText("Count: $count", Modifier.testTag("title"))
            Box(Modifier.testTag("add").clickable { count++ }) { BasicText("Add") }
            Box(Modifier.testTag("off").clickable(enabled = false) { forced++ }) { BasicText("Off") }
            Box(Modifier.size(10.dp).semantics { contentDescription = "Decorative" })
            BasicTextField(name, { name = it }, Modifier.testTag("name"))
            Box(Modifier.height(100.dp)) {
                LazyColumn(Modifier.testTag("list")) {
                    items((0 until 100).toList()) { BasicText("Row $it", Modifier.height(40.dp)) }
                }
            }
            Box(Modifier.size(300.dp, 60.dp)) {
                Box(
                    Modifier.offset(x = offset.dp).testTag("drag").size(40.dp).background(Color.Red)
                        .draggable(rememberDraggableState { offset += it.toInt() }, Orientation.Horizontal),
                )
            }
        }
    }

    @Test
    fun `reads compose nodes in the View engine's shape`() {
        show()
        val title = elements().first { it["testID"]?.jsonPrimitive?.content == "title" }
        assertEquals("compose", title.getValue("source").jsonPrimitive.content)
        assertEquals("text", title.getValue("kind").jsonPrimitive.content)
        assertEquals("Count: 0", title.getValue("text").jsonPrimitive.content)
        assertTrue(title.getValue("rect").jsonObject.getValue("width").jsonPrimitive.content.toInt() > 0)
        val shown = text()
        assertTrue(shown, "button #add \"Add\"" in shown)
        assertTrue(shown, "input #name" in shown)
        assertTrue(shown, "button #off \"Off\" disabled" in shown)
        assertTrue(shown, "label=\"Decorative\"" in shown)
    }

    @Test
    fun `presses by testID and by text`() {
        show()
        press("""["add"]""")
        press("""[{"text":"Add"}]""")
        assertEquals(2, count)
        assertTrue(text(), "\"Count: 2\"" in text())
    }

    @Test
    fun `refuses a disabled node unless forced`() {
        show()
        assertThrows(IllegalArgumentException::class.java) { press("""["off"]""") }
        assertEquals(0, forced)
        press("""["off", {"force":true}]""")
        assertEquals(1, forced)
    }

    @Test
    fun `fills a text field`() {
        show()
        val reply = fill("""["name", "Ada"]""").jsonObject
        assertEquals("Ada", reply.getValue("filled").jsonPrimitive.content)
        assertEquals("Ada", name)
        assertTrue(text(), "value=\"Ada\"" in text())
        assertThrows(IllegalArgumentException::class.java) { fill("""["add", "x"]""") }
    }

    @Test
    fun `scrolls a lazy list to a row and to either end`() {
        show()
        assertTrue("\"Row 70\"" !in text())
        assertEquals("true", scroll("""["Row 70"]""").jsonObject.getValue("onScreen").toString())
        assertTrue("\"Row 70\"" in text())
        scroll("""[{"toStart":true}]""")
        assertTrue(text(), "\"Row 0\"" in text())
        scroll("""[{"toEnd":true}]""")
        assertTrue(text(), "\"Row 99\"" in text())
    }

    @Test
    fun `presses a row that is not composed yet with scroll`() {
        rule.setContent {
            var picked by remember { mutableStateOf("none") }
            Column {
                BasicText("Picked $picked", Modifier.testTag("picked"))
                Box(Modifier.height(100.dp)) {
                    LazyColumn { items((0 until 100).toList()) { BasicText("Row $it", Modifier.height(40.dp).clickable { picked = "$it" }) } }
                }
            }
        }
        press("""["Row 60", {"scroll":true}]""")
        assertTrue(text(), "\"Picked 60\"" in text())
    }

    @Test
    fun `a pan moves a draggable node`() {
        show()
        val before = elements().first { it["testID"]?.jsonPrimitive?.content == "drag" }.getValue("rect").jsonObject.getValue("x").jsonPrimitive.content.toInt()
        runBlocking { tools.pan(args("""[{"from":"drag","by":[120,0]}]""")) }
        assertTrue("dragged $offset", offset in 90..120)
        val after = elements().first { it["testID"]?.jsonPrimitive?.content == "drag" }.getValue("rect").jsonObject.getValue("x").jsonPrimitive.content.toInt()
        assertTrue("$before -> $after", after - before in 90..120)
    }

    @Test
    fun `a compose-free engine list leaves compose views as plain views`() {
        show()
        val plain = ScreenTools(ViewEngine(roots, emptyList()), frame = { frame() })
        val shown = plain.snapshot(args("""[{"format":"text"}]""")).jsonPrimitive.content
        assertTrue(shown, "#add" !in shown)
    }

    @Test
    fun `the engine class names no compose type, so an app without compose never loads one`() {
        val types = (ComposeEngine::class.java.declaredMethods.flatMap { it.parameterTypes.toList() + it.returnType } +
            ComposeEngine::class.java.declaredFields.map { it.type }).map { it.name }
        assertTrue(types.toString(), types.none { it.startsWith("androidx.compose") })
    }

    @Test
    fun `fill reports the text the field kept`() {
        var short by mutableStateOf("")
        rule.setContent { BasicTextField(short, { short = it.take(3) }, Modifier.testTag("short")) }
        assertEquals("Ada", fill("""["short", "Adaline"]""").jsonObject.getValue("filled").jsonPrimitive.content)
    }

    @Test
    fun `scrolls to the end of a very long lazy list`() {
        rule.setContent {
            Box(Modifier.height(100.dp)) {
                LazyColumn { items((0 until 200_000).toList()) { BasicText("Row $it", Modifier.height(40.dp)) } }
            }
        }
        scroll("""[{"toEnd":true}]""")
        assertTrue(text(), "\"Row 199999\"" in text())
    }

    @Test
    fun `a linkage error in an action turns the engine off`() {
        show()
        assertThrows(IllegalStateException::class.java) { engine.guard { throw NoSuchMethodError("x") } }
        val shown = text()
        assertTrue(shown, "#add" !in shown)
    }

    @Test
    fun `a failed search scrolls a lazy list back to where it was`() {
        show()
        scroll("""[{"by":330}]""")
        val before = text()
        val offset = scroll("""[{"by":0}]""").jsonObject.getValue("offset")
        assertThrows(IllegalArgumentException::class.java) { scroll("""["nope"]""") }
        assertEquals(offset, scroll("""[{"by":0}]""").jsonObject.getValue("offset"))
        assertEquals(before, text())
    }

    @Test
    fun `a view inside AndroidView keeps its compose ancestors`() {
        var tapped = 0
        rule.setContent {
            Column(Modifier.testTag("page").height(200.dp).verticalScroll(rememberScrollState())) {
                Box(Modifier.size(100.dp, 600.dp))
                AndroidView(
                    factory = { Button(it).apply { text = "Native"; setOnClickListener { tapped++ } } },
                    modifier = Modifier.testTag("holder").size(200.dp, 60.dp),
                )
            }
        }
        rule.waitForIdle()
        press("""["Native", {"scroll":true}]""")
        assertEquals(1, tapped)
        press("""["Native", {"within":"holder"}]""")
        assertEquals(2, tapped)
        val scoped = tools.snapshot(args("""[{"within":"holder","format":"text"}]""")).jsonPrimitive.content
        assertTrue(scoped, "button \"Native\"" in scoped)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun `names a text link from its words`() {
        var opened = ""
        rule.setContent {
            BasicText(
                buildAnnotatedString {
                    append("Read our ")
                    withLink(LinkAnnotation.Clickable("a") { opened = "privacy" }) { append("Privacy policy") }
                    append(" and ")
                    withLink(LinkAnnotation.Clickable("b") { opened = "terms" }) { append("Terms") }
                },
            )
        }
        rule.waitForIdle()
        assertTrue(text(), "button \"Privacy policy\"" in text() && "button \"Terms\"" in text())
        press("""["Terms"]""")
        assertEquals("terms", opened)
    }
}
