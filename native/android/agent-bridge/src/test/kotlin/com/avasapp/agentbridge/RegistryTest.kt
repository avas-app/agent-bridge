package com.avasapp.agentbridge

import com.avasapp.agentbridge.internal.Call
import com.avasapp.agentbridge.internal.LogBuffer
import com.avasapp.agentbridge.internal.Registry
import com.avasapp.agentbridge.internal.Tool
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RegistryTest {
    @Test
    fun `a failure after the tool ran is a failed result`() {
        val registry = Registry({ error("no main thread") }, LogBuffer(), "load1")
        registry.add("a.restore", Tool(null, Dispatchers.Unconfined, pending = { true }) { JsonNull })
        val result = runBlocking { registry.dispatch(Call("1", "a.restore"), "dev1") }
        assertFalse(result.ok)
        assertTrue(result.error!!, "no main thread" in result.error!!)
    }
}
