package com.avasapp.agentbridge.internal

import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val RESTORE = ".restore"
private const val RESTORE_ALL = "bridge.restore"
private val QUIET = setOf("bridge.ping", "bridge.pending")

internal class Tool(
    val description: String?,
    val dispatcher: CoroutineDispatcher? = null,
    val maxArgs: Int? = null,
    /** On a `*.restore` tool: whether there is something to undo. */
    val pending: (() -> Boolean)? = null,
    val run: suspend (JsonArray) -> JsonElement,
)

internal class Registry(
    private val main: () -> CoroutineDispatcher,
    val logs: LogBuffer,
    val loadId: String,
) {
    private val builtins = LinkedHashMap<String, Tool>()
    private val added = LinkedHashMap<String, Tool>()

    @Volatile
    var onChange: (() -> Unit)? = null

    init {
        builtin("bridge.ping", "Round-trip check. Returns the app clock.") {
            buildJsonObject {
                put("pong", true)
                put("at", System.currentTimeMillis())
            }
        }
        builtin("bridge.tools", "Every tool this app exposes.") {
            JsonArray(
                list().map { tool ->
                    buildJsonObject {
                        put("name", tool.name)
                        tool.description?.let { put("description", it) }
                    }
                },
            )
        }
        builtin("bridge.logs", "Errors and warnings the app logged, newest last. Options: {level: \"error\"|\"warn\"|\"all\", limit, clear}.") { args ->
            val options = args.getOrNull(0) as? JsonObject
            val level = (options?.get("level") as? JsonPrimitive)?.content ?: "all"
            val limit = (options?.get("limit") as? JsonPrimitive)?.content?.toIntOrNull()
            val found = logs.read(level, limit)
            if ((options?.get("clear") as? JsonPrimitive)?.content == "true") logs.clear()
            JsonArray(found.map { it.toJson() })
        }
        builtin("bridge.pending", "What bridge.restore would undo right now, per area. Empty when nothing is pending. Changes nothing.", maxArgs = 0) {
            JsonObject(pendingByArea())
        }
        builtin(RESTORE_ALL, "Undo what the agent changed: runs every *.restore tool in name order and returns each result or error.") {
            restoreAll()
        }
    }

    @Synchronized
    fun builtin(name: String, description: String, maxArgs: Int? = null, pending: (() -> Boolean)? = null, run: suspend (JsonArray) -> JsonElement) {
        builtins[name] = Tool(description, null, maxArgs, pending, run)
    }

    fun add(name: String, tool: Tool) {
        require(name.isNotEmpty()) { "A tool needs a name" }
        synchronized(this) { added[name] = tool }
        onChange?.invoke()
    }

    fun remove(name: String) {
        synchronized(this) { added.remove(name) } ?: return
        onChange?.invoke()
    }

    @Synchronized
    private fun all(): Map<String, Tool> = LinkedHashMap(builtins).apply { putAll(added) }

    fun list(): List<ToolInfo> = all().map { ToolInfo(it.key, it.value.description) }.sortedBy { it.name }

    private suspend fun invoke(tool: Tool, args: JsonArray): JsonElement =
        withContext(tool.dispatcher ?: main()) { tool.run(args) }

    private suspend fun pendingByArea(): Map<String, JsonElement> {
        val restorers = all().filter { it.key.endsWith(RESTORE) && it.key != RESTORE_ALL && it.value.pending != null }
        if (restorers.isEmpty()) return emptyMap()
        return withContext(main()) {
            val out = LinkedHashMap<String, JsonElement>()
            for ((name, tool) in restorers) {
                val area = name.removeSuffix(RESTORE)
                try {
                    if (tool.pending!!()) out[area] = JsonPrimitive(true)
                } catch (error: Throwable) {
                    // A hook that throws still means something may be pending: never drop the area.
                    out[area] = JsonPrimitive("pending check failed: ${describe(error)}")
                }
            }
            out
        }
    }

    private suspend fun restoreAll(): JsonElement {
        val results = LinkedHashMap<String, JsonElement>()
        // One at a time, so restorers never race each other on shared state.
        for ((name, tool) in all().filter { it.key.endsWith(RESTORE) && it.key != RESTORE_ALL }.toSortedMap()) {
            results[name] = try {
                invoke(tool, JsonArray(emptyList()))
            } catch (error: Throwable) {
                coroutineContext.ensureActive()
                buildJsonObject { put("error", describe(error)) }
            }
        }
        return JsonObject(results)
    }

    suspend fun dispatch(call: Call, from: String): Result {
        // The client's health ping and pending check must not take errors meant for the next real call.
        val quiet = call.tool in QUIET
        if (!quiet) logs.begin(call.tool)
        val started = System.nanoTime()
        fun ms() = (System.nanoTime() - started) / 10_000 / 100.0
        val result = try {
            val tools = all()
            val tool = tools[call.tool]
                ?: throw IllegalArgumentException("Unknown tool \"${call.tool}\". Known: ${tools.keys.sorted().joinToString(", ")}")
            val args = call.args ?: JsonArray(emptyList())
            val max = tool.maxArgs
            require(max == null || args.size <= max) {
                "${call.tool} takes at most $max argument${if (max == 1) "" else "s"}, got ${args.size}. A JSON array is spread into the arguments; wrap it once more to pass an array as one argument."
            }
            Result(call.id, from, true, 0.0, value = invoke(tool, args)).copy(ms = ms())
        } catch (error: Throwable) {
            // Only our own cancellation goes unanswered; a tool's timeout is a failed call.
            coroutineContext.ensureActive()
            Result(call.id, from, false, ms(), error = describe(error))
        } finally {
            if (!quiet) logs.end(call.tool)
        }
        return try {
            val errors = if (quiet) emptyList() else logs.takeErrors()
            val pending = pendingByArea().keys
            result.copy(
                loadId = loadId,
                logs = errors.takeIf { it.isNotEmpty() }?.let { list -> JsonArray(list.map { it.toJson() }) },
                pending = pending.takeIf { it.isNotEmpty() }?.let { areas -> JsonArray(areas.map { JsonPrimitive(it) }) },
            )
        } catch (error: Throwable) {
            coroutineContext.ensureActive()
            Result(call.id, from, false, ms(), error = "The reply could not be built: ${describe(error)}", loadId = loadId)
        }
    }
}

internal fun describe(error: Throwable): String = error.message ?: error.javaClass.simpleName
