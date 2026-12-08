package com.avasapp.agentbridge

import okio.buffer
import okio.GzipSink
import okio.Buffer
import com.avasapp.agentbridge.internal.Call
import com.avasapp.agentbridge.internal.LogBuffer
import com.avasapp.agentbridge.internal.NetworkMocks
import com.avasapp.agentbridge.internal.Registry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import okio.BufferedSink
import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class NetworkMocksTest {
    private val server = MockWebServer().apply {
        enqueue(MockResponse().setBody("""{"real":true}"""))
        enqueue(MockResponse().setBody("""{"real":true}"""))
        enqueue(MockResponse().setBody("""{"real":true}"""))
        start()
    }
    private val network = NetworkMocks().apply { enabled = true }
    private val client = OkHttpClient.Builder().addInterceptor(network.interceptor).build()

    @After
    fun stop() = server.shutdown()

    private fun args(json: String) = Json.parseToJsonElement(json) as JsonArray
    private fun get(path: String) = client.newCall(Request.Builder().url(server.url(path)).build()).execute()
    private fun mock(json: String): JsonElement = network.mock(args(json))

    @Test
    fun `a matching mock answers without reaching the server`() {
        val added = mock("""["/orders", {"status":201,"json":{"id":7},"headers":{"x-a":"b"}}]""").jsonObject
        assertEquals("agent-1", added.getValue("id").jsonPrimitive.content)
        assertTrue(added.getValue("matches").jsonPrimitive.content, "URL containing \"/orders\"" in added.getValue("matches").jsonPrimitive.content)
        get("/orders?x=1").use { response ->
            assertEquals(201, response.code)
            assertEquals("b", response.header("x-a"))
            assertTrue(response.header("content-type")!!.startsWith("application/json"))
            assertEquals("""{"id":7}""", response.body!!.string())
        }
        assertEquals(0, server.requestCount)
        val log = network.log(args("[]")).jsonArray.single().jsonObject
        assertEquals("true", log.getValue("mocked").toString())
        assertEquals("201", log.getValue("status").toString())
    }

    @Test
    fun `a request no mock matches goes through to the server`() {
        mock("""[{"path":"/orders/:id","method":"POST"}, {"status":500}]""")
        get("/orders/5").use { response ->
            assertEquals(200, response.code)
            assertEquals("""{"real":true}""", response.body!!.string())
        }
        assertEquals(1, server.requestCount)
        val entry = network.entry(args("[1]")).jsonObject
        assertEquals("""{"real":true}""", entry.getValue("responseBody").jsonPrimitive.content)
    }

    @Test
    fun `path, method, body and graphql all have to match`() {
        mock("""[{"path":"/orders/:id","method":"POST","body":{"qty":2}}, {"status":202}]""")
        val post = { path: String, body: String ->
            client.newCall(Request.Builder().url(server.url(path)).post(body.toRequestBody()).build()).execute().use { it.code }
        }
        assertEquals(202, post("/orders/9?x=1", """{"qty":2,"extra":1}"""))
        assertEquals(200, post("/orders/9", """{"qty":3}"""))
        assertEquals(200, post("/orders/9/items", """{"qty":2}"""))
        mock("""[{"graphql":"GetUser","method":"POST"}, {"json":{"data":1}}]""")
        assertEquals(200, post("/graphql", """{"operationName":"GetUser"}"""))
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `times, offline and priority`() {
        mock("""["/a", {"status":418}, {"times":1}]""")
        assertEquals(418, get("/a").use { it.code })
        assertEquals(200, get("/a").use { it.code })
        mock("""["/b", {"offline":true}]""")
        assertThrows(IOException::class.java) { get("/b") }
        mock("""["/c", {"status":201}, {"priority":5}]""")
        mock("""["/c", {"status":202}]""")
        assertEquals(201, get("/c").use { it.code })
        assertEquals(3, network.mocks(args("[]")).jsonArray.size)
    }

    @Test
    fun `restore and unmock clear mocks`() {
        mock("""["/a", {"status":418}]""")
        mock("""["/b", {"status":418}]""")
        assertEquals(JsonPrimitive(1), network.unmock(args("""["agent-1"]""")))
        assertEquals(JsonPrimitive(1), network.restore())
        assertEquals(200, get("/b").use { it.code })
        assertEquals(0, network.mocks(args("[]")).jsonArray.size)
        assertEquals(JsonPrimitive(1), network.clearLog())
    }

    @Test
    fun `bridge restore clears the mocks and bridge pending lists them`() {
        val registry = Registry({ Dispatchers.Unconfined }, LogBuffer(), "load1")
        network.register(registry)
        mock("""["/a", {"status":418}]""")
        val pending = runBlocking { registry.dispatch(Call("1", "bridge.pending"), "d") }
        assertTrue(pending.value.toString(), "net" in pending.value!!.jsonObject)
        val restored = runBlocking { registry.dispatch(Call("2", "bridge.restore"), "d") }
        assertTrue(restored.ok)
        assertEquals(200, get("/a").use { it.code })
    }

    @Test
    fun `bad mocks are refused with a reason`() {
        for (call in listOf("""[{"nothing":1}, {}]""", """[{"path":"orders"}, {}]""", """["/a", {"status":99}]""", """["/a", {"jsn":{}}]""", """["/a"]""")) {
            assertThrows(call, IllegalArgumentException::class.java) { mock(call) }
        }
    }

    @Test
    fun `it changes nothing until the bridge starts`() {
        val idle = NetworkMocks()
        val plain = OkHttpClient.Builder().addInterceptor(idle.interceptor).build()
        idle.mock(args("""["/a", {"status":418}]"""))
        plain.newCall(Request.Builder().url(server.url("/a")).build()).execute().use { assertEquals(200, it.code) }
        assertEquals(0, idle.log(args("[]")).jsonArray.size)
    }

    @Test(timeout = 10_000)
    fun `a streaming response reaches the caller before it ends`() {
        server.enqueue(MockResponse().setHeader("content-type", "text/event-stream").setBody("data: x\n\n".repeat(300_000)).throttleBody(1024, 1, TimeUnit.SECONDS))
        // The three responses queued in the setup come first.
        repeat(3) { get("/warm").close() }
        val streamed = get("/events")
        assertEquals(200, streamed.code)
        streamed.close()
        val entry = network.log(args("[]")).jsonArray.first().jsonObject
        assertTrue(entry.toString(), "responseBody" !in entry)
        assertTrue(entry.toString(), "note" in entry)
    }

    @Test
    fun `small json responses are logged and big or binary ones are not`() {
        repeat(3) { get("/warm").close() }
        network.clearLog()
        server.enqueue(MockResponse().setHeader("content-type", "application/json").setBody("""{"real":true}"""))
        server.enqueue(MockResponse().setHeader("content-type", "application/json").setBody("x".repeat(200_000)))
        server.enqueue(MockResponse().setHeader("content-type", "image/png").setBody("png"))
        get("/ok").use { it.body!!.string() }
        get("/big").use { it.body!!.string() }
        get("/img").use { it.body!!.string() }
        val log = network.log(args("""[{"full":true}]""")).jsonArray.map { it.jsonObject }.reversed()
        assertEquals("""{"real":true}""", log[0].getValue("responseBody").jsonPrimitive.content)
        assertTrue(log[1].toString().take(300), "responseBody" !in log[1] && "note" in log[1])
        assertTrue(log[2].toString(), "responseBody" !in log[2] && "note" in log[2])
    }

    @Test
    fun `a streamed request body is sent once and intact`() {
        var writes = 0
        val body = object : RequestBody() {
            override fun contentType() = "application/json".toMediaType()
            override fun contentLength() = -1L
            override fun writeTo(sink: BufferedSink) {
                writes++
                sink.writeUtf8("""{"a":1}""")
            }
        }
        client.newCall(Request.Builder().url(server.url("/up")).post(body).build()).execute().close()
        assertEquals(1, writes)
        assertEquals("""{"a":1}""", server.takeRequest().body.readUtf8())
        val oneShot = object : RequestBody() {
            override fun contentType() = "text/plain".toMediaType()
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) {
                writes++
                sink.writeUtf8("once")
            }
        }
        client.newCall(Request.Builder().url(server.url("/up")).post(oneShot).build()).execute().close()
        assertEquals(2, writes)
        assertEquals("once", server.takeRequest().body.readUtf8())
    }

    @Test
    fun `a multipart or binary request body is not read`() {
        val png = ByteArray(10).toRequestBody("image/png".toMediaType())
        client.newCall(Request.Builder().url(server.url("/up")).post(png).build()).execute().close()
        val entry = network.log(args("[]")).jsonArray.first().jsonObject
        assertTrue(entry.toString(), "requestBody" !in entry)
    }

    @Test
    fun `reset drops the mocks and the log`() {
        mock("""["/a", {"status":418}]""")
        get("/a").close()
        network.reset()
        assertEquals(0, network.mocks(args("[]")).jsonArray.size)
        assertEquals(0, network.log(args("[]")).jsonArray.size)
    }

    @Test(timeout = 10_000)
    fun `an interrupted delay finishes the log entry`() {
        mock("""["/slow", {"status":200}, {"delayMs":5000}]""")
        var failure: Throwable? = null
        val caller = Thread { failure = runCatching { get("/slow") }.exceptionOrNull() }
        caller.start()
        while (network.log(args("[]")).jsonArray.isEmpty()) Thread.sleep(10)
        caller.interrupt()
        caller.join()
        assertTrue(failure.toString(), failure is InterruptedIOException)
        assertTrue(network.log(args("[]")).jsonArray.single().jsonObject.toString(), "pending" !in network.log(args("[]")).jsonArray.single().jsonObject)
    }

    private fun warm() {
        repeat(3) { get("/warm").close() }
        network.clearLog()
    }

    private fun logged() = network.log(args("""[{"full":true}]""")).jsonArray.first().jsonObject

    @Test
    fun `a chunked or gzip reply is logged as the app reads it`() {
        warm()
        server.enqueue(MockResponse().setHeader("content-type", "application/json").setChunkedBody("""{"chunked":true}""", 4))
        server.enqueue(
            MockResponse().setHeader("content-type", "application/json").setHeader("content-encoding", "gzip")
                .setBody(Buffer().also { out -> GzipSink(out).buffer().use { it.writeUtf8("""{"zipped":true}""") } }),
        )
        assertEquals("""{"chunked":true}""", get("/chunked").use { it.body!!.string() })
        assertEquals("""{"chunked":true}""", logged().getValue("responseBody").jsonPrimitive.content)
        assertEquals("""{"zipped":true}""", get("/gzip").use { it.body!!.string() })
        assertEquals("""{"zipped":true}""", logged().getValue("responseBody").jsonPrimitive.content)
    }

    @Test(timeout = 10_000)
    fun `an endless chunked reply is not read ahead of the app`() {
        warm()
        server.enqueue(
            MockResponse().setHeader("content-type", "application/x-ndjson").setChunkedBody("{}\n".repeat(300_000), 600)
                .throttleBody(1024, 1, TimeUnit.SECONDS),
        )
        get("/stream").use { response ->
            assertEquals("{}", response.body!!.source().readUtf8Line())
            assertTrue(logged().toString(), logged().getValue("responseBody").jsonPrimitive.content.startsWith("{}\n"))
        }
    }

    @Test
    fun `a long chunked reply keeps its first 64 KB`() {
        warm()
        server.enqueue(MockResponse().setHeader("content-type", "text/plain").setChunkedBody("x".repeat(200_000), 4096))
        assertEquals(200_000, get("/long").use { it.body!!.string().length })
        val entry = network.entry(args("[${logged().getValue("id")}]")).jsonObject
        assertEquals(64_000, entry.getValue("responseBody").jsonPrimitive.content.length)
        assertTrue(entry.toString().takeLast(200), "note" in entry)
    }

    private fun chunked(body: String, type: String? = "text/plain") = MockResponse().setChunkedBody(body, 4096).apply {
        if (type != null) setHeader("content-type", type)
    }

    @Test
    fun `a reply the app stops reading is not shown as complete`() {
        warm()
        server.enqueue(chunked("x".repeat(50_000)))
        get("/part").use { response ->
            response.body!!.source().readByte()
            assertEquals("true", logged()["pending"].toString())
            assertTrue(logged().toString().takeLast(200), "still streaming" in logged().getValue("note").jsonPrimitive.content)
        }
        assertTrue(logged().toString().takeLast(200), "pending" !in logged())
        assertEquals("response body incomplete (app stopped reading)", logged().getValue("note").jsonPrimitive.content)
        server.enqueue(chunked("done"))
        get("/all").use { it.body!!.string() }
        assertTrue(logged().toString(), "note" !in logged() && "pending" !in logged())
    }

    @Test
    fun `a streamed reply with no content type is not copied`() {
        warm()
        server.enqueue(chunked("raw bytes", type = null))
        assertEquals("raw bytes", get("/raw").use { it.body!!.string() })
        assertTrue(logged().toString(), "responseBody" !in logged())
        assertTrue(logged().toString(), "not captured" in logged().getValue("note").jsonPrimitive.content)
    }

    @Test
    fun `the 64 KB cut keeps whole characters`() {
        warm()
        server.enqueue(chunked("€".repeat(30_000), "text/plain; charset=utf-8"))
        get("/euros").use { it.body!!.string() }
        assertEquals("€".repeat(21_333), logged().getValue("responseBody").jsonPrimitive.content)
    }
}
