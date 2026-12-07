package com.avasapp.agentbridge

import android.content.pm.ApplicationInfo
import com.avasapp.agentbridge.internal.Hello
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AgentBridgeTest {
    @Test
    fun `keeps one deviceId across stop and start`() {
        val app = RuntimeEnvironment.getApplication()
        app.applicationInfo.flags = app.applicationInfo.flags or ApplicationInfo.FLAG_DEBUGGABLE
        val daemon = FakeDaemon()
        val server = MockWebServer()
        repeat(2) { server.enqueue(MockResponse().withWebSocketUpgrade(daemon)) }
        server.start()
        val url = "ws://${server.hostName}:${server.port}"
        fun deviceId(): String {
            AgentBridge.start(app, url)
            val id = (daemon.next() as Hello).device.deviceId
            AgentBridge.stop()
            return id
        }
        try {
            assertEquals(deviceId(), deviceId())
        } finally {
            AgentBridge.stop()
            runCatching { server.shutdown() }
        }
    }
}
