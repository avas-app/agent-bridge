package com.avasapp.agentbridge

import android.content.Context
import java.io.File
import java.lang.reflect.Modifier
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Test

/** Compiled and run by both agent-bridge and agent-bridge-noop, so their APIs can't drift. */
class PublicApiTest {
    @Suppress("unused")
    private fun everyCall(context: Context) {
        AgentBridge.start(context)
        AgentBridge.start(context, url = "ws://localhost:8099", token = "t", name = "Demo")
        AgentBridge.register("a.b") { args -> args }
        AgentBridge.register("a.c", "Does c", Dispatchers.Default) { JsonNull }
        AgentBridge.registerRestore("a", pending = { false }, run = { JsonNull })
        AgentBridge.registerRestore("a", "Undo a", Dispatchers.Default, { true }) { JsonNull }
        AgentBridge.unregister("a.b")
        AgentBridge.log(LogLevel.WARN, "careful")
        AgentBridge.log(LogLevel.ERROR, "broke", IllegalStateException())
        val started: Boolean = AgentBridge.isStarted
        AgentBridge.stop()
    }

    @Test
    fun `public signatures match api txt`() {
        val methods = AgentBridge::class.java.declaredMethods
            .filter { Modifier.isPublic(it.modifiers) && !it.isSynthetic && '$' !in it.name }
            .map { m ->
                val kind = if (Modifier.isStatic(m.modifiers)) "static " else ""
                "$kind${m.returnType.simpleName} ${m.name}(${m.parameterTypes.joinToString { it.simpleName }})"
            }
        val actual = (methods + LogLevel.values().map { "LogLevel.$it" }).sorted().joinToString("\n", postfix = "\n")
        assertEquals(File(System.getProperty("agentBridge.api")!!).readText(), actual)
    }
}
