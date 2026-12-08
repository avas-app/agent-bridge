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

    // OkHttp is compileOnly in the noop: an app that never calls okHttpInterceptor() may not have it.
    @Test
    fun `the noop loads and runs with OkHttp absent`() {
        val parent = AgentBridge::class.java.classLoader
        val loader = object : ClassLoader(parent) {
            override fun loadClass(name: String, resolve: Boolean): Class<*> {
                if (name.startsWith("okhttp3.") || name.startsWith("okio.")) throw ClassNotFoundException(name)
                if (!name.startsWith("com.avasapp.agentbridge.")) return super.loadClass(name, resolve)
                synchronized(this) {
                    findLoadedClass(name)?.let { return it }
                    val bytes = parent.getResourceAsStream(name.replace('.', '/') + ".class")!!.readBytes()
                    return defineClass(name, bytes, 0, bytes.size)
                }
            }
        }
        // Initialising links the class; reflecting over its methods would load OkHttp, which an app never does.
        val bridge = Class.forName("com.avasapp.agentbridge.AgentBridge", true, loader)
        assertTrue(bridge.classLoader === loader)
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
