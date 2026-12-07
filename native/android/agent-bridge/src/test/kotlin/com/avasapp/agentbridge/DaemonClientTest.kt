package com.avasapp.agentbridge

import com.avasapp.agentbridge.internal.AppMessage
import com.avasapp.agentbridge.internal.Call
import com.avasapp.agentbridge.internal.DaemonClient
import com.avasapp.agentbridge.internal.DeviceInfo
import com.avasapp.agentbridge.internal.Hello
import com.avasapp.agentbridge.internal.ListTools
import com.avasapp.agentbridge.internal.LogBuffer
import com.avasapp.agentbridge.internal.Refusal
import com.avasapp.agentbridge.internal.Registry
import com.avasapp.agentbridge.internal.Result
import com.avasapp.agentbridge.internal.Tool
import com.avasapp.agentbridge.internal.ToolsChanged
import com.avasapp.agentbridge.internal.Welcome
import com.avasapp.agentbridge.internal.parseAppMessage
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

internal class FakeDaemon : WebSocketListener() {
    val received = LinkedBlockingQueue<AppMessage>()
    val sockets = LinkedBlockingQueue<WebSocket>()
    override fun onOpen(webSocket: WebSocket, response: Response) {
        sockets.add(webSocket)
    }
    override fun onMessage(webSocket: WebSocket, text: String) {
        received.add(parseAppMessage(text)!!)
    }
    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(code, null)
    }
    fun next(): AppMessage = checkNotNull(received.poll(5, TimeUnit.SECONDS)) { "nothing from the app" }
    // A tool added while the socket was opening sends toolsChanged at any point.
    fun result(): Result = generateSequence(::next).filterIsInstance<Result>().first()
    fun socket(): WebSocket = checkNotNull(sockets.poll(5, TimeUnit.SECONDS)) { "the app did not connect" }
}

class DaemonClientTest {
    private var server = MockWebServer()
    private var daemon = FakeDaemon()
    private val retired = mutableListOf<MockWebServer>()
    private val logs = LogBuffer()
    private val registry = Registry({ Dispatchers.Default }, logs, "load1")
    private lateinit var client: DaemonClient

    @Before
    fun start() {
        repeat(2) { server.enqueue(MockResponse().withWebSocketUpgrade(daemon)) }
        server.start()
        client = DaemonClient(
            "ws://${server.hostName}:${server.port}",
            "s3cret",
            info = { DeviceInfo("dev1", "Demo", "android", 1.0, "android", "load1", registry.list()) },
            dispatch = { registry.dispatch(it, "dev1") },
            warn = {},
            firstRetryMs = 20,
        )
        registry.onChange = client::toolsMaybeChanged
        client.start()
    }

    @After
    fun stop() {
        client.stop()
        (retired + server).forEach { runCatching { it.shutdown() } }
    }

    /** Drops the default client, and starts a server it never reached. */
    private fun freshServer(connections: Int) {
        client.stop()
        retired += server
        daemon = FakeDaemon()
        server = MockWebServer()
        repeat(connections) { server.enqueue(MockResponse().withWebSocketUpgrade(daemon)) }
        server.start()
    }

    private fun connect(): WebSocket {
        val socket = daemon.socket()
        val hello = daemon.next() as Hello
        assertEquals("s3cret", hello.token)
        assertEquals(1L, hello.protocolVersion)
        assertEquals("dev1", hello.device.deviceId)
        assertEquals("android", hello.device.runtime)
        socket.send(Welcome(1).toJson().toString())
        return socket
    }

    @Test
    fun `answers each call with one result and listTools with toolsChanged`() {
        val socket = connect()
        socket.send("""{"type":"somethingNewer"}""")
        socket.send("not json")
        socket.send(Call("d1", "bridge.ping").toJson().toString())
        val ping = daemon.next() as Result
        assertEquals("d1", ping.id)
        assertTrue(ping.ok)
        assertEquals("dev1", ping.from)
        socket.send(Call("d2", "nope").toJson().toString())
        assertTrue((daemon.next() as Result).error!!.startsWith("Unknown tool \"nope\""))
        socket.send(ListTools.toJson().toString())
        assertTrue((daemon.next() as ToolsChanged).tools.any { it.name == "bridge.ping" })
        assertNull(daemon.received.poll(200, TimeUnit.MILLISECONDS))
    }

    @Test
    fun `answers a call it can't parse when the id is readable`() {
        val socket = connect()
        socket.send("""{"type":"call","id":"d9","tool":""}""")
        val result = daemon.result()
        assertEquals("d9", result.id)
        assertFalse(result.ok)
        assertTrue(result.error!!, "tool" in result.error!!)
    }

    @Test
    fun `a reply that can't be built is a failed result`() {
        registry.add("deep", Tool(null) { (1..200_000).fold(JsonArray(emptyList())) { inner, _ -> JsonArray(listOf(inner)) } })
        val socket = connect()
        socket.send(Call("d1", "deep").toJson().toString())
        assertFalse(daemon.result().ok)
    }

    @Test
    fun `a dispatch or tool list that throws doesn't escape the client`() {
        freshServer(1)
        val warnings = LinkedBlockingQueue<String>()
        var broken = false
        client = DaemonClient(
            "ws://${server.hostName}:${server.port}",
            "s3cret",
            info = {
                check(!broken) { "no tool list" }
                DeviceInfo("dev1", "Demo", "android", 1.0, "android", "load1", registry.list())
            },
            dispatch = { error("no dispatch") },
            warn = { warnings.add(it) },
        )
        client.start()
        val socket = connect()
        socket.send(Call("d1", "bridge.ping").toJson().toString())
        assertTrue("no dispatch" in daemon.result().error!!)
        broken = true
        socket.send(ListTools.toJson().toString())
        assertTrue(generateSequence { warnings.poll(5, TimeUnit.SECONDS) }.any { "no tool list" in it })
    }

    @Test
    fun `backs off after the daemon refuses the token`() {
        val socket = connect()
        socket.send(Refusal("unauthorized", "wrong or missing token").toJson().toString())
        socket.close(1008, "unauthorized")
        assertNull(daemon.sockets.poll(1500, TimeUnit.MILLISECONDS))
    }

    private fun another(warn: (String) -> Unit = {}) = DaemonClient(
        "ws://${server.hostName}:${server.port}",
        "s3cret",
        info = { DeviceInfo("dev1", "Demo", "android", 1.0, "android", "load1", registry.list()) },
        dispatch = { registry.dispatch(it, "dev1") },
        warn = warn,
        firstRetryMs = 20,
        refusedRetryMs = 100,
    )

    @Test
    fun `warns on every lasting refusal`() {
        freshServer(2)
        val warnings = LinkedBlockingQueue<String>()
        client = another { warnings.add(it) }
        client.start()
        repeat(2) {
            val socket = connect()
            socket.send(Refusal("protocol", "too old").toJson().toString())
            assertTrue("too old" in checkNotNull(warnings.poll(5, TimeUnit.SECONDS)))
            socket.close(1008, "protocol")
        }
    }

    @Test
    fun `clients share one OkHttpClient`() {
        assertSame(client.http, another().http)
    }

    @Test
    fun `says when the tool list changes`() {
        val socket = connect()
        socket.send(Call("d1", "bridge.ping").toJson().toString())
        daemon.next()
        registry.add("counter.set", Tool("Set it") { JsonNull })
        assertTrue((daemon.next() as ToolsChanged).tools.any { it.name == "counter.set" })
    }

    @Test
    fun `carries logged errors and pending restores, and a tool timeout is a failure`() {
        var dirty = false
        registry.add("counter.set", Tool(null) { args ->
            dirty = true
            logs.record("error", "boom")
            args.first()
        })
        registry.add("counter.restore", Tool(null, pending = { dirty }) { dirty = false; JsonPrimitive("done") })
        registry.add("slow", Tool(null) { withTimeout(1) { delay(1000) }; JsonNull })
        val socket = connect()
        socket.send(Call("d1", "counter.set", JsonArray(listOf(JsonPrimitive(3)))).toJson().toString())
        var result = daemon.result()
        assertEquals(JsonPrimitive(3), result.value)
        assertNotNull(result.logs)
        assertEquals("""["counter"]""", result.pending.toString())
        socket.send(Call("d2", "bridge.restore").toJson().toString())
        result = daemon.result()
        assertEquals("""{"counter.restore":"done"}""", result.value.toString())
        assertNull(result.pending)
        socket.send(Call("d3", "slow").toJson().toString())
        assertFalse(daemon.result().ok)
    }

    @Test
    fun `reconnects after a drop with the same deviceId`() {
        connect().close(1001, "restarting")
        connect()
    }
}
