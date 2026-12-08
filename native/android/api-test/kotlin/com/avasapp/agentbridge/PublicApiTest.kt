package com.avasapp.agentbridge

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertNotNull
import org.junit.Test

/** Compiled by both agent-bridge and agent-bridge-noop, so call sites work against either. */
class PublicApiTest {
    @Test
    fun `every documented call compiles`() {
        assertNotNull(::everyCall)
    }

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
        val interceptor: okhttp3.Interceptor = AgentBridge.okHttpInterceptor()
        AgentBridge.stop()
    }
}
