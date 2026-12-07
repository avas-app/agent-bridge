package com.avasapp.agentbridge

import java.io.File
import java.util.jar.JarFile
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkerTest {
    @Test
    fun `the compiled bridge carries the runtime marker`() {
        val source = File(AgentBridge::class.java.protectionDomain!!.codeSource.location.toURI())
        val classes = if (source.isDirectory) {
            source.walk().filter { it.name == "RuntimeMarker.class" }.map { it.readText(Charsets.ISO_8859_1) }.toList()
        } else {
            JarFile(source).use { jar ->
                listOf(jar.getInputStream(jar.getEntry("com/avasapp/agentbridge/internal/RuntimeMarker.class")).readBytes().toString(Charsets.ISO_8859_1))
            }
        }
        assertTrue(classes.any { "AGENT_BRIDGE_NATIVE_RUNTIME" in it })
    }

    @Test
    fun `R8 is told to keep the marker`() {
        val rules = File(System.getProperty("agentBridge.consumerRules")!!).readText()
        assertTrue("-keep class com.avasapp.agentbridge.internal.RuntimeMarker { *; }" in rules)
    }
}
