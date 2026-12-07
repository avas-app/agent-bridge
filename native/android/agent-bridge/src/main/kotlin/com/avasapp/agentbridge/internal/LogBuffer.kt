package com.avasapp.agentbridge.internal

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val CAPACITY = 200
private const val STACK_LINES = 10
private const val MESSAGE_CHARS = 2000

internal data class LogEntry(
    val level: String,
    val message: String,
    val at: Long,
    val stack: String? = null,
    val during: String? = null,
    val after: String? = null,
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("level", level)
        put("message", message)
        put("at", at)
        stack?.let { put("stack", it) }
        during?.let { put("during", it) }
        after?.let { put("after", it) }
    }
}

/** A ring buffer of entries, each tagged with the tool call it happened in or after. */
internal class LogBuffer(private val now: () -> Long = System::currentTimeMillis) {
    private val entries = ArrayDeque<Pair<Long, LogEntry>>()
    private val running = mutableListOf<String>()
    private var seq = 0L
    private var sent = 0L
    private var lastTool: String? = null

    @Synchronized
    fun record(level: String, message: String, error: Throwable? = null) {
        val full = if (error == null) message else "$message ${error.javaClass.simpleName}: ${error.message}".trim()
        val during = running.lastOrNull()
        entries.addLast(
            ++seq to LogEntry(
                level,
                if (full.length > MESSAGE_CHARS) full.take(MESSAGE_CHARS) + "..." else full,
                now(),
                error?.stackTraceToString()?.lineSequence()?.take(STACK_LINES)?.joinToString("\n"),
                during,
                if (during == null) lastTool else null,
            ),
        )
        if (entries.size > CAPACITY) entries.removeFirst()
    }

    @Synchronized
    fun begin(tool: String) {
        running.add(tool)
    }

    @Synchronized
    fun end(tool: String) {
        val at = running.lastIndexOf(tool)
        if (at >= 0) running.removeAt(at)
        lastTool = tool
    }

    /** Errors recorded since the last time this was called. */
    @Synchronized
    fun takeErrors(): List<LogEntry> {
        val since = sent
        sent = seq
        return entries.filter { it.first > since && it.second.level == "error" }.map { it.second }
    }

    @Synchronized
    fun read(level: String = "all", limit: Int? = null): List<LogEntry> {
        val found = entries.map { it.second }.filter { level == "all" || it.level == level }
        return if (limit == null) found else found.takeLast(limit.coerceAtLeast(0))
    }

    @Synchronized
    fun clear() = entries.clear()
}
