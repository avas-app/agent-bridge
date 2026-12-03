package com.avasapp.agentbridge

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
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
import org.robolectric.Shadows.shadowOf
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Fails commits to one file, and counts reads of the undo journal. */
private class Faults(base: Context) : ContextWrapper(base) {
    var failing: String? = null
    var journalReads = 0

    override fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
        val real = super.getSharedPreferences(name, mode)
        return object : SharedPreferences by real {
            private fun read() {
                if (name.endsWith(".journal")) journalReads++
            }
            override fun getAll(): MutableMap<String, *> = real.all.also { read() }
            override fun contains(key: String): Boolean = real.contains(key).also { read() }
            override fun edit(): SharedPreferences.Editor {
                val editor = real.edit()
                return object : SharedPreferences.Editor by editor {
                    override fun commit() = name != failing && editor.commit()
                }
            }
        }
    }
}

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

    private val user get() = context.getSharedPreferences("user", Context.MODE_PRIVATE)

    private fun restore(from: Registry = registry): Result = runBlocking { from.dispatch(Call("r", "prefs.restore"), "dev1") }

    @Test
    fun `restore leaves a value the app changed since, and says so`() {
        user.edit().putString("name", "Ada").putString("city", "Bath").commit()
        call("prefs.set", """["name", "agent", {"file":"user"}]""")
        call("prefs.set", """["city", "agent", {"file":"user"}]""")
        user.edit().putString("name", "Grace").commit()
        val restored = restore()
        assertEquals("Grace", user.getString("name", null))
        assertEquals("Bath", user.getString("city", null))
        assertTrue(restored.value.toString(), "\"skipped\"" in restored.value.toString() && "name" in restored.value.toString())
        assertNull(restored.pending)
    }

    @Test
    fun `an app update drops the journal`() {
        user.edit().putInt("n", 1).commit()
        call("prefs.set", """["n", 2, {"file":"user"}]""")
        @Suppress("DEPRECATION")
        shadowOf(context.packageManager).getInternalMutablePackageInfo(context.packageName).versionCode = 7
        val updated = Registry({ Dispatchers.Unconfined }, LogBuffer(), "load2").also { installAppTools(it, context) }
        assertNull(restore(updated).pending)
        assertEquals(2, user.getInt("n", 0))
    }

    @Test
    fun `a failed restore keeps only its own entry`() {
        val faults = Faults(context)
        val flaky = Registry({ Dispatchers.Unconfined }, LogBuffer(), "load2").also { installAppTools(it, faults) }
        runBlocking {
            flaky.dispatch(Call("1", "prefs.set", Json.parseToJsonElement("""["a", 1, {"file":"broken"}]""") as JsonArray), "dev1")
            // Several, so the journal's order can't put all of them ahead of the broken one.
            repeat(8) { i -> flaky.dispatch(Call("b$i", "prefs.set", Json.parseToJsonElement("""["b$i", 2, {"file":"user"}]""") as JsonArray), "dev1") }
        }
        faults.failing = "broken"
        val failed = restore(flaky)
        assertTrue(!failed.ok && "broken" in failed.error!!)
        assertEquals(emptySet<String>(), user.all.keys)
        assertEquals("""["prefs"]""", failed.pending.toString())
        faults.failing = null
        assertNull(restore(flaky).pending)
        assertTrue(!context.getSharedPreferences("broken", Context.MODE_PRIVATE).contains("a"))
    }

    @Test
    fun `knows what is pending without reading the disk again`() {
        val faults = Faults(context)
        val counted = Registry({ Dispatchers.Unconfined }, LogBuffer(), "load2").also { installAppTools(it, faults) }
        runBlocking { counted.dispatch(Call("1", "prefs.set", Json.parseToJsonElement("""["a", 1]""") as JsonArray), "dev1") }
        val before = faults.journalReads
        val reply = runBlocking { counted.dispatch(Call("2", "bridge.ping"), "dev1") }
        runBlocking { counted.dispatch(Call("3", "bridge.pending"), "dev1") }
        assertEquals("""["prefs"]""", reply.pending.toString())
        assertEquals(before, faults.journalReads)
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
