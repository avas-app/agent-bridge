package com.avasapp.agentbridge

import android.content.Context
import com.avasapp.agentbridge.internal.Call
import com.avasapp.agentbridge.internal.LogBuffer
import com.avasapp.agentbridge.internal.Registry
import com.avasapp.agentbridge.internal.Result
import com.avasapp.agentbridge.internal.installAppTools
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PrefsToolsTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val registry = Registry({ Dispatchers.Unconfined }, LogBuffer(), "load1").also { installAppTools(it, context) }

    private fun call(tool: String, args: String = "[]"): Result = runBlocking {
        registry.dispatch(Call("1", tool, Json.parseToJsonElement(args) as JsonArray), "dev1")
    }

    @Test
    fun `restore puts back what was there, even after a restart`() {
        val prefs = context.getSharedPreferences("user", Context.MODE_PRIVATE)
        prefs.edit().putLong("since", 5L).putString("name", "Ada").commit()
        val options = """{"file":"user"}"""
        call("prefs.set", """["since", 9, $options]""")
        call("prefs.set", """["since", 10, $options]""")
        call("prefs.set", """["flag", true, $options]""")
        val removed = call("prefs.remove", """["name", $options]""")
        assertEquals(10L, prefs.getLong("since", 0))
        assertEquals("""["prefs"]""", removed.pending.toString())

        val restarted = Registry({ Dispatchers.Unconfined }, LogBuffer(), "load2").also { installAppTools(it, context) }
        val restored = runBlocking { restarted.dispatch(Call("2", "bridge.restore"), "dev2") }
        assertNull(restored.pending)
        assertEquals(5L, prefs.getLong("since", 0))
        assertEquals("Ada", prefs.getString("name", null))
        assertTrue(!prefs.contains("flag"))
    }

    @Test
    fun `reads one key or all`() {
        call("prefs.set", """["count", 2]""")
        assertEquals("2", call("prefs.get", """["count"]""").value.toString())
        assertEquals("""{"count":2}""", call("prefs.get").value.toString())
    }

    @Test
    fun `app info names the package`() {
        assertTrue(context.packageName in call("app.info").value.toString())
    }
}
