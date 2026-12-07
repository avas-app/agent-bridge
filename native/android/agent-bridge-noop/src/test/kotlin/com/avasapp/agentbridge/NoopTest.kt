package com.avasapp.agentbridge

import java.io.File
import java.util.jar.JarFile
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NoopTest {
    @Test
    fun `no class carries the runtime marker`() {
        val classes = classBytes(AgentBridge::class.java)
        assertTrue(classes.isNotEmpty())
        assertFalse(classes.any { "AGENT_BRIDGE_NATIVE_RUNTIME" in it })
    }

    private fun classBytes(of: Class<*>): List<String> {
        val source = File(of.protectionDomain!!.codeSource.location.toURI())
        if (source.isDirectory) return source.walk().filter { it.extension == "class" }.map { it.readText(Charsets.ISO_8859_1) }.toList()
        return JarFile(source).use { jar ->
            jar.entries().asSequence().filter { it.name.endsWith(".class") }
                .map { jar.getInputStream(it).readBytes().toString(Charsets.ISO_8859_1) }.toList()
        }
    }
}
