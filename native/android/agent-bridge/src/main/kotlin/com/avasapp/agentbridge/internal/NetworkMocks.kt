package com.avasapp.agentbridge.internal

import java.nio.charset.Charset
import okio.ForwardingSource
import okio.buffer
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.asResponseBody
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import java.io.IOException
import java.io.InterruptedIOException
import java.net.URLDecoder

private const val LOG_SIZE = 100
private const val BODY_LIMIT = 64_000L
private const val PREVIEW = 2048
private val KEYS = listOf("url", "path", "method", "body", "graphql")
private val RESPONSE_KEYS = listOf("status", "json", "body", "headers", "offline")
private val CREDENTIALS = setOf("authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key")
private const val NEED = "A mock needs a match: a URL substring or {url?, path?, method?, body?, graphql?} with one of url, path, body or graphql"

private val lenient = Json { isLenient = true }

private fun cut(text: String) = if (text.length <= PREVIEW) text else text.take(PREVIEW) + "… (+${text.length - PREVIEW} chars)"

/** What a body check sees of a request. */
internal class Probe(val url: String, val body: String?) {
    val json: JsonElement? by lazy { body?.let { runCatching { lenient.parseToJsonElement(it) }.getOrNull() } }
}

private fun subset(spec: JsonElement, actual: JsonElement?): Boolean = when (spec) {
    is JsonObject -> actual is JsonObject && spec.all { (k, v) -> k in actual && subset(v, actual[k]) }
    is JsonArray -> actual is JsonArray && actual.size == spec.size && spec.indices.all { subset(spec[it], actual[it]) }
    else -> spec == actual
}

private fun query(url: String, name: String): String? {
    val search = Regex("\\?([^#]*)").find(url)?.groupValues?.get(1) ?: return null
    return search.split('&').firstNotNullOfOrNull { pair ->
        val at = pair.indexOf('=')
        val key = if (at < 0) pair else pair.substring(0, at)
        if (decode(key) == name) decode(if (at < 0) "" else pair.substring(at + 1)) else null
    }
}

private fun decode(text: String) = try {
    URLDecoder.decode(text, "UTF-8")
} catch (_: IllegalArgumentException) {
    text
}

private fun operationName(probe: Probe): String? =
    ((probe.json as? JsonObject)?.get("operationName") as? JsonPrimitive)?.takeIf { it.isString }?.content ?: query(probe.url, "operationName")

/** "/orders/:id" is one segment, "*" the rest of the path; the query is ignored and a trailing slash is optional. */
private fun pathRegex(path: String): Regex {
    require(path.startsWith("/")) { "path is just the path, starting with \"/\", e.g. \"/orders/:id\"; use url to pin a host" }
    require(!path.contains('?') && !path.contains('#')) { "path has no query or hash; the query is ignored, use url to match it" }
    require(path.none { it.isWhitespace() }) { "path has no spaces; write a space as %20" }
    var trimmed = path
    while (trimmed.length > 1 && trimmed.endsWith("/")) trimmed = trimmed.dropLast(1)
    val pattern = StringBuilder()
    var at = if (trimmed == "/") 1 else 0
    for (token in Regex("/:[A-Za-z_][A-Za-z0-9_]*(?=/|$)|\\*").findAll(trimmed)) {
        pattern.append(Regex.escape(trimmed.substring(at, token.range.first)))
        pattern.append(if (token.value == "*") "[^?#]*" else "/[^/?#]+")
        at = token.range.last + 1
    }
    if (at < trimmed.length) pattern.append(Regex.escape(trimmed.substring(at)))
    return Regex("^(?:[a-z][a-z0-9+.-]*://[^/?#]*)?$pattern/?(?:[?#].*)?$", RegexOption.IGNORE_CASE)
}

internal class Matcher(
    val matches: String,
    private val method: String?,
    private val tests: List<(String) -> Boolean>,
    private val probes: List<(Probe) -> Boolean>,
) {
    val needsBody get() = probes.isNotEmpty()
    fun test(method: String, url: String) = (this.method == null || this.method == method) && tests.all { it(url) }
    fun testBody(url: String, body: String?): Boolean {
        val probe = Probe(url, body)
        return try {
            probes.all { it(probe) }
        } catch (_: Exception) {
            false
        }
    }
}

internal fun compileMatch(match: JsonElement?): Matcher {
    val spec = if (match is JsonPrimitive && match.isString) buildJsonObject { put("url", match.content) } else match as? JsonObject
    requireNotNull(spec) { NEED }
    val unknown = spec.keys.filter { it !in KEYS }
    require(unknown.isEmpty()) { "Unknown match key ${unknown.joinToString(", ") { "\"$it\"" }}; the keys are ${KEYS.joinToString(", ")}" }
    require(listOf("url", "path", "body", "graphql").any { spec[it].let { v -> v != null && v !is JsonNull } }) { NEED }

    val parts = mutableListOf<String>()
    val tests = mutableListOf<(String) -> Boolean>()
    val probes = mutableListOf<(Probe) -> Boolean>()
    var method: String? = null
    spec["method"]?.let {
        require(it is JsonPrimitive && it.isString) { "method must be a string such as \"POST\"" }
        method = it.content.uppercase()
    }
    parts += method ?: "any method"

    spec["url"]?.let { url ->
        if (url is JsonPrimitive && url.isString) {
            tests += { u -> u.contains(url.content) }
            parts += "URL containing ${JsonPrimitive(url.content)}"
        } else {
            val source = ((url as? JsonObject)?.get("regex") as? JsonPrimitive)?.takeIf { it.isString }?.content
            requireNotNull(source) { "url must be a string, or {regex, flags?}" }
            val flags = ((url as JsonObject)["flags"] as? JsonPrimitive)?.content.orEmpty()
            val options = buildSet {
                if ('i' in flags) add(RegexOption.IGNORE_CASE)
                if ('m' in flags) add(RegexOption.MULTILINE)
                if ('s' in flags) add(RegexOption.DOT_MATCHES_ALL)
            }
            val regex = Regex(source, options)
            tests += { u -> regex.containsMatchIn(u) }
            parts += "URL matching /$source/$flags"
        }
    }
    spec["path"]?.let { raw ->
        val path = requireNotNull((raw as? JsonPrimitive)?.takeIf { it.isString }?.content) { "path is just the path, starting with \"/\", e.g. \"/orders/:id\"" }
        val regex = pathRegex(path)
        // The URL as sent or percent-decoded, so "/café" also matches "/caf%C3%A9".
        tests += { u -> regex.matches(u) || regex.matches(decode(u)) }
        parts += "path $path (whole path, any host)"
    }
    spec["body"]?.takeIf { it !is JsonNull }?.let { body ->
        require((body is JsonObject && body.isNotEmpty()) || (body is JsonArray && body.isNotEmpty())) {
            "body must be a non-empty JSON object or an array to look for in the request body"
        }
        probes += { p -> p.json != null && subset(body, p.json) }
        parts += "JSON body containing ${cut(body.toString())}"
    }
    spec["graphql"]?.takeIf { it !is JsonNull }?.let { name ->
        val operation = (name as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotEmpty() }?.content
        requireNotNull(operation) { "graphql must be an operation name such as \"GetUser\"" }
        probes += { p -> operationName(p) == operation }
        parts += "GraphQL operation ${JsonPrimitive(operation)}"
    }
    return Matcher(parts.joinToString(", "), method, tests, probes)
}

private class Canned(val status: Int, val body: String, val headers: Map<String, String>, val offline: Boolean)

private fun canned(response: JsonElement?): Canned {
    require(response is JsonObject) { "response must be an object, e.g. {status: 500}" }
    val unknown = response.keys.filter { it !in RESPONSE_KEYS }
    require(unknown.isEmpty()) { "Unknown response key ${unknown.joinToString(", ") { "\"$it\"" }}; the keys are ${RESPONSE_KEYS.joinToString(", ")}" }
    if ((response["offline"] as? JsonPrimitive)?.booleanOrNull == true) return Canned(0, "", emptyMap(), true)
    val status = response["status"]?.let { s ->
        requireNotNull((s as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 100..599 }) { "status is a number from 100 to 599; got $s" }
    } ?: 200
    val headers = (response["headers"] as? JsonObject)?.mapValues { (k, v) ->
        requireNotNull((v as? JsonPrimitive)?.takeIf { it.isString }?.content) { "headers are strings; \"$k\" is $v" }
    }.orEmpty()
    val json = response["json"]
    val body = when {
        json != null && json !is JsonNull -> json.toString()
        else -> (response["body"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    }
    val typed = if (json != null && json !is JsonNull && headers.keys.none { it.equals("content-type", true) }) headers + ("content-type" to "application/json") else headers
    return Canned(status, body, typed, false)
}

private class Mock(
    val id: String,
    val seq: Int,
    val raw: JsonElement,
    val matcher: Matcher,
    val response: JsonElement,
    val canned: Canned,
    val times: Int?,
    val delayMs: Long,
    val priority: Double,
    var hits: Int = 0,
)

/** A body copied as the app reads it. Guarded by itself, so net.log never holds up the app's reads. */
private class Tee(private val charset: Charset) {
    private val kept = Buffer()
    private var cut = false
    private var ended = false
    private var closed = false

    @Synchronized
    fun add(sink: Buffer, count: Long) {
        val room = BODY_LIMIT - kept.size
        if (count > room) cut = true
        if (room > 0) sink.copyTo(kept, sink.size - count, minOf(count, room))
    }

    @Synchronized
    fun end() {
        ended = true
    }

    @Synchronized
    fun close() {
        closed = true
    }

    class Read(val body: String?, val note: String?, val open: Boolean)

    @Synchronized
    fun read(): Read {
        val bytes = kept.clone().readByteArray()
        val length = if (charset == Charsets.UTF_8) wholeCharacters(bytes) else bytes.size
        val open = !ended && !closed
        val note = when {
            open -> "response body still streaming"
            !ended -> "response body incomplete (app stopped reading)"
            cut -> "response body cut at 64 KB"
            else -> null
        }
        return Read(String(bytes, 0, length, charset).takeIf { length > 0 }, note, open)
    }

    // The length without a UTF-8 character that was split at the end.
    private fun wholeCharacters(bytes: ByteArray): Int {
        var lead = bytes.size - 1
        while (lead >= 0 && bytes.size - lead < 4 && bytes[lead].toInt() and 0xC0 == 0x80) lead--
        if (lead < 0) return bytes.size
        val first = bytes[lead].toInt() and 0xFF
        val needs = when {
            first >= 0xF0 -> 4
            first >= 0xE0 -> 3
            first >= 0xC0 -> 2
            else -> 1
        }
        return if (bytes.size - lead < needs) lead else bytes.size
    }
}

private class Entry(
    val id: Int,
    val method: String,
    val url: String,
    val startedAt: Long,
    var status: Int? = null,
    var ms: Long = 0,
    var requestBody: String? = null,
    var responseBody: String? = null,
    var streamed: Tee? = null,
    var requestHeaders: Map<String, String> = emptyMap(),
    var responseHeaders: Map<String, String> = emptyMap(),
    var error: String? = null,
    var note: String? = null,
    var mocked: Boolean = false,
    var pending: Boolean = true,
)

/** The agent's mocks and the request log of every call through [interceptor]. */
internal class NetworkMocks {
    private val lock = Any()
    private val mocks = mutableListOf<Mock>()
    private val log = mutableListOf<Entry>()
    private var nextSeq = 1
    private var nextLog = 1

    /** Off until the bridge starts in a debuggable app: until then the interceptor changes nothing. */
    @Volatile
    var enabled = false

    val interceptor = Interceptor { chain -> if (enabled) intercept(chain) else chain.proceed(chain.request()) }

    /** Stops the agent's mocks and log from outliving its session. */
    fun reset() = synchronized(lock) {
        mocks.clear()
        log.clear()
    }

    fun hasMocks() = synchronized(lock) { mocks.isNotEmpty() }

    private fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url.toString()
        val body = bodyOf(request)
        val started = System.currentTimeMillis()
        val entry = Entry(0, request.method, url, started, requestBody = body, requestHeaders = request.headers.toMultimap().mapKeys { it.key.lowercase() }.mapValues { it.value.joinToString(", ") })
        val mock = synchronized(lock) {
            val found = mocks.sortedWith(compareByDescending<Mock> { it.priority }.thenByDescending { it.seq })
                .firstOrNull { it.matcher.test(request.method, url) && (!it.matcher.needsBody || it.matcher.testBody(url, body)) }
            found?.let { m ->
                m.hits++
                if (m.times != null && m.hits >= m.times) mocks.remove(m)
            }
            found
        }
        val logged = record(entry, mock != null)
        val began = System.nanoTime()
        fun finish(after: Entry.() -> Unit) = synchronized(lock) {
            logged.ms = (System.nanoTime() - began) / 1_000_000
            logged.pending = false
            logged.after()
        }
        try {
            if (mock != null) {
                if (mock.delayMs > 0) Thread.sleep(mock.delayMs)
                val answer = mock.canned
                if (answer.offline) throw IOException("Network request failed (mocked offline by ${mock.id})")
                val text = answer.body
                val response = Response.Builder()
                    .request(request)
                    .protocol(Protocol.HTTP_1_1)
                    .code(answer.status)
                    .message(if (answer.status in 200..299) "OK" else "Mock")
                    .apply { answer.headers.forEach { (k, v) -> addHeader(k, v) } }
                    .body(text.toResponseBody(answer.headers.entries.firstOrNull { it.key.equals("content-type", true) }?.value?.toMediaTypeOrNull()))
                    .build()
                finish { status = answer.status; responseBody = text.take(BODY_LIMIT.toInt()); responseHeaders = answer.headers.mapKeys { it.key.lowercase() } }
                return response
            }
            val response = chain.proceed(request)
            // Peeking an unbounded body would hold the response back until it ends: only small, known-length text is peeked.
            val reply = response.body
            val length = reply?.contentLength() ?: -1L
            val encoded = response.header("content-encoding")?.equals("identity", true) == false
            val text = reply != null && !encoded && textual(reply.contentType())
            val peek = if (text && length in 0..BODY_LIMIT) runCatching { response.peekBody(BODY_LIMIT).string() }.getOrNull() else null
            // Unknown length (chunked, or gzip OkHttp unpacked) is copied as the app reads it.
            val type = reply?.contentType()
            val tee = if (text && type != null && length < 0 && response.code != 101) Tee(type.charset(Charsets.UTF_8) ?: Charsets.UTF_8) else null
            finish {
                status = response.code
                responseBody = peek
                if (tee != null) {
                    streamed = tee
                } else if (peek == null) {
                    note = "response body not captured: it is binary, untyped, an event stream, encoded or over 64 KB"
                }
                responseHeaders = response.headers.toMultimap().mapKeys { it.key.lowercase() }.mapValues { it.value.joinToString(", ") }
            }
            return if (tee != null) response.newBuilder().body(copied(reply!!, tee)).build() else response
        } catch (error: IOException) {
            finish { this.error = error.message ?: error.javaClass.simpleName }
            throw error
        } catch (error: InterruptedException) {
            finish { this.error = "interrupted" }
            Thread.currentThread().interrupt()
            throw InterruptedIOException("Request interrupted while waiting for mock ${mock?.id}")
        }
    }

    /** Passes [body] through, keeping the first bytes the app reads. It never reads on its own. */
    private fun copied(body: ResponseBody, tee: Tee): ResponseBody {
        val source = object : ForwardingSource(body.source()) {
            override fun read(sink: Buffer, byteCount: Long): Long {
                val count = try {
                    super.read(sink, byteCount)
                } catch (error: IOException) {
                    tee.close()
                    throw error
                }
                if (count > 0) tee.add(sink, count) else if (count == -1L) tee.end()
                return count
            }

            override fun close() {
                tee.close()
                super.close()
            }
        }
        return source.buffer().asResponseBody(body.contentType(), -1L)
    }

    private fun bodyOf(request: okhttp3.Request): String? {
        val body = request.body ?: return null
        // Unknown-length, one-shot and multipart bodies would be buffered or consumed before the real send.
        if (body.isOneShot() || body.isDuplex() || !textual(body.contentType())) return null
        return try {
            if (body.contentLength() !in 0..BODY_LIMIT) return null
            val buffer = Buffer()
            body.writeTo(buffer)
            buffer.readUtf8()
        } catch (_: Exception) {
            null
        }
    }

    private fun textual(type: MediaType?) =
        type == null || (type.type == "text" && type.subtype != "event-stream") || type.subtype.contains("json") || type.subtype == "x-www-form-urlencoded"

    private fun record(entry: Entry, mocked: Boolean): Entry = synchronized(lock) {
        val logged = Entry(nextLog++, entry.method, entry.url, entry.startedAt, requestBody = entry.requestBody, requestHeaders = entry.requestHeaders, mocked = mocked)
        log += logged
        if (log.size > LOG_SIZE) log.removeAt(0)
        logged
    }

    private fun entryJson(e: Entry, full: Boolean, headers: Boolean = false, whole: Boolean = false): JsonObject = buildJsonObject {
        put("id", e.id)
        put("method", e.method)
        put("url", e.url)
        put("startedAt", e.startedAt)
        e.status?.let { put("status", it) }
        put("ms", e.ms)
        val streamed = e.streamed?.read()
        if (e.pending || streamed?.open == true) put("pending", true)
        e.requestBody?.let { put("requestBody", if (full) it else cut(it)) }
        val reply = e.responseBody ?: streamed?.body
        reply?.let { put("responseBody", if (full) it else cut(it)) }
        if (headers) {
            fun shown(map: Map<String, String>) = JsonObject(map.mapValues { (k, v) -> JsonPrimitive(if (!whole && k in CREDENTIALS) v.take(6) + "…" else v) })
            put("requestHeaders", shown(e.requestHeaders))
            put("responseHeaders", shown(e.responseHeaders))
        }
        e.error?.let { put("error", it) }
        (e.note ?: streamed?.note)?.let { put("note", it) }
        if (e.mocked) put("mocked", true)
    }

    private fun options(value: JsonElement?, tool: String, vararg known: String): JsonObject {
        if (value == null || value is JsonNull) return JsonObject(emptyMap())
        require(value is JsonObject) { "$tool options are an object; got $value" }
        val unknown = value.keys.filter { it !in known }
        require(unknown.isEmpty()) { "Unknown $tool option ${unknown.joinToString(", ") { "\"$it\"" }}. Valid: ${known.joinToString(", ")}" }
        return value
    }

    private fun flag(options: JsonObject, key: String) = (options[key] as? JsonPrimitive)?.booleanOrNull == true

    fun mock(args: JsonArray): JsonElement {
        val match = args.getOrNull(0)
        val matcher = compileMatch(match)
        val response = args.getOrNull(1)
        val canned = canned(response)
        val options = options(args.getOrNull(2), "net.mock", "times", "delayMs", "priority")
        val times = options["times"]?.takeIf { it !is JsonNull }?.let { requireNotNull((it as? JsonPrimitive)?.intOrNull?.takeIf { n -> n >= 1 }) { "times is a whole number of 1 or more; got $it" } }
        val delay = options["delayMs"]?.takeIf { it !is JsonNull }?.let { requireNotNull((it as? JsonPrimitive)?.longOrNull?.takeIf { n -> n >= 0 }) { "delayMs is 0 or more; got $it" } } ?: 0L
        val priority = options["priority"]?.takeIf { it !is JsonNull }?.let { requireNotNull((it as? JsonPrimitive)?.doubleOrNull) { "priority is a number; got $it" } } ?: 0.0
        return synchronized(lock) {
            val seq = nextSeq++
            val added = Mock("agent-$seq", seq, match!!, matcher, response!!, canned, times, delay, priority)
            mocks += added
            val shadows = mocks.filter { it !== added && it.matcher.matches == matcher.matches }.map { it.id }
            buildJsonObject {
                put("id", added.id)
                put("matches", matcher.matches)
                if (shadows.isNotEmpty()) put("shadows", JsonArray(shadows.map { JsonPrimitive(it) }))
            }
        }
    }

    fun mocks(args: JsonArray): JsonElement {
        val full = flag(options(args.getOrNull(0), "net.mocks", "full"), "full")
        return synchronized(lock) {
            JsonArray(
                mocks.sortedWith(compareByDescending<Mock> { it.priority }.thenByDescending { it.seq }).map { m ->
                    buildJsonObject {
                        put("id", m.id)
                        put("source", "agent")
                        put("match", m.raw)
                        put("matches", m.matcher.matches)
                        val shown = shownResponse(m.response, full)
                        put("response", shown.first)
                        if (shown.second) put("truncated", true)
                        m.times?.let { put("times", it) }
                        put("hits", m.hits)
                        if (m.delayMs > 0) put("delayMs", m.delayMs)
                        if (m.priority != 0.0) put("priority", m.priority)
                    }
                },
            )
        }
    }

    private fun shownResponse(response: JsonElement, full: Boolean): Pair<JsonElement, Boolean> {
        if (full || response !is JsonObject) return response to false
        var truncated = false
        val shown = response.mapValues { (k, v) ->
            val text = if (k == "json" && v !is JsonNull) v.toString() else (v as? JsonPrimitive)?.takeIf { k == "body" && it.isString }?.content
            if (text != null && cut(text) != text) {
                truncated = true
                JsonPrimitive(cut(text))
            } else {
                v
            }
        }
        return JsonObject(shown) to truncated
    }

    fun unmock(args: JsonArray): JsonElement {
        val id = args.getOrNull(0)?.takeIf { it !is JsonNull }?.let { requireNotNull((it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content) { "net.unmock takes a mock id from net.mocks, or nothing" } }
        return synchronized(lock) {
            val before = mocks.size
            mocks.removeAll { id == null || it.id == id }
            JsonPrimitive(before - mocks.size)
        }
    }

    fun restore(): JsonElement = synchronized(lock) {
        val count = mocks.size
        mocks.clear()
        JsonPrimitive(count)
    }

    fun clearLog(): JsonElement = synchronized(lock) {
        val count = log.size
        log.clear()
        JsonPrimitive(count)
    }

    fun log(args: JsonArray): JsonElement {
        val filter = options(args.getOrNull(0), "net.log", "url", "method", "since", "sinceId", "limit", "full", "clear")
        fun text(key: String) = (filter[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        fun long(key: String) = filter[key]?.takeIf { it !is JsonNull }?.let { requireNotNull((it as? JsonPrimitive)?.longOrNull) { "$key is a number; got $it" } }
        val method = text("method")?.uppercase()
        val since = long("since")
        require(since == null || since >= 100_000_000_000) { "since is an epoch time in ms (e.g. Date.now()); use sinceId for log ids" }
        val sinceId = long("sinceId")
        val limit = long("limit")?.toInt() ?: 20
        val full = flag(filter, "full")
        return synchronized(lock) {
            val found = log.filter { e ->
                (text("url") == null || e.url.contains(text("url")!!)) && (method == null || e.method == method) &&
                    (since == null || e.startedAt >= since) && (sinceId == null || e.id > sinceId)
            }.asReversed().take(limit).map { entryJson(it, full) }
            if (flag(filter, "clear")) log.clear()
            JsonArray(found)
        }
    }

    fun entry(args: JsonArray): JsonElement {
        val id = requireNotNull((args.getOrNull(0) as? JsonPrimitive)?.intOrNull) { "net.entry takes a request id from net.log" }
        val whole = flag(options(args.getOrNull(1), "net.entry", "full"), "full")
        return synchronized(lock) {
            entryJson(requireNotNull(log.firstOrNull { it.id == id }) { "No logged request with id $id; it may have left the log" }, full = true, headers = true, whole = whole)
        }
    }

    fun register(registry: Registry) {
        registry.builtin("net.mock", "Answer matching requests that go through AgentBridge.okHttpInterceptor() with a canned response until unmocked. [match, response, {times, delayMs, priority}]. match: \"/path\" (any URL containing it) or {url: string | {regex, flags}, path: \"/orders/:id\" (the whole path on any host, query ignored; :name is one segment, * the rest), method, body: JSON subset the JSON request body must contain, graphql: \"OperationName\"}; every key given must match and one of url, path, body, graphql is required. response: {status, json, body, headers} or {offline: true}. The newest mock is tried first unless another has a higher priority. Returns {id, matches, shadows?}.") { mock(it) }
        registry.builtin("net.mocks", "Active mocks in the order they are tried, each with `matches` in words. Bodies over ~2 KB are cut unless {full:true}.") { mocks(it) }
        registry.builtin("net.unmock", "Remove one mock by id, or every mock when no id. Returns how many.") { unmock(it) }
        registry.builtin("net.log", "Recent requests, newest first: method, url, startedAt (epoch ms), status, ms, bodies (~2 KB), error, mocked. Filter {url, method, since, sinceId, limit (20), full, clear}.") { log(it) }
        registry.builtin("net.entry", "One logged request by id with whole bodies and lower-case headers. Authorization, Cookie, Set-Cookie, Proxy-Authorization and X-Api-Key values are cut unless {full:true} is the second argument.") { entry(it) }
        registry.builtin("net.clear", "Empty the request log. Returns how many entries it held.") { clearLog() }
        registry.builtin("net.restore", "Undo the agent's network changes: remove its mocks. Returns how many.", pending = { hasMocks() }) { restore() }
    }
}
