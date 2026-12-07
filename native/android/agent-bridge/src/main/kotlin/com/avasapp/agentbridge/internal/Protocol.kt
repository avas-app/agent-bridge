package com.avasapp.agentbridge.internal

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** docs/protocol.md, version 1. */
internal const val PROTOCOL_VERSION = 1
internal const val DAEMON_PORT = 8099
private val RUNTIMES = listOf("rn", "nitroui", "ios", "android", "web")

internal data class ToolInfo(val name: String, val description: String? = null)

internal data class DeviceInfo(
    val deviceId: String,
    val name: String,
    val platform: String,
    val protocol: Double,
    val runtime: String?,
    val loadId: String?,
    val tools: List<ToolInfo>,
    val installId: String? = null,
)

internal sealed interface Message {
    fun toJson(): JsonObject
}

internal sealed interface AppMessage : Message
internal sealed interface DaemonMessage : Message

internal data class Hello(val protocolVersion: Long, val token: String?, val device: DeviceInfo) : AppMessage {
    override fun toJson() = message("hello") {
        put("protocolVersion", protocolVersion)
        token?.let { put("token", it) }
        put("device", buildJsonObject {
            put("deviceId", device.deviceId)
            device.installId?.let { put("installId", it) }
            put("name", device.name)
            put("platform", device.platform)
            put("protocol", number(device.protocol))
            device.runtime?.let { put("runtime", it) }
            device.loadId?.let { put("loadId", it) }
            put("tools", toolsJson(device.tools))
        })
    }
}

internal data class Result(
    val id: String,
    val from: String,
    val ok: Boolean,
    val ms: Double,
    /** Null when absent; [JsonNull] is a present null. */
    val value: JsonElement? = null,
    val error: String? = null,
    val logs: JsonArray? = null,
    val loadId: String? = null,
    val pending: JsonArray? = null,
    val journal: Double? = null,
    val journalData: JsonElement? = null,
) : AppMessage {
    override fun toJson() = message("result") {
        put("id", id)
        put("from", from)
        put("ok", ok)
        value?.let { put("value", it) }
        error?.let { put("error", it) }
        put("ms", number(ms))
        logs?.let { put("logs", it) }
        loadId?.let { put("loadId", it) }
        pending?.let { put("pending", it) }
        journal?.let { put("journal", number(it)) }
        journalData?.let { put("journalData", it) }
    }
}

internal data class ToolsChanged(val tools: List<ToolInfo>) : AppMessage {
    override fun toJson() = message("toolsChanged") { put("tools", toolsJson(tools)) }
}

internal data class Event(val name: String, val data: JsonElement? = null) : AppMessage {
    override fun toJson() = message("event") {
        put("name", name)
        data?.let { put("data", it) }
    }
}

internal data class Welcome(val protocolVersion: Long) : DaemonMessage {
    override fun toJson() = message("welcome") { put("protocolVersion", protocolVersion) }
}

internal data class Refusal(val code: String, val message: String) : DaemonMessage {
    override fun toJson() = message("error") {
        put("code", code)
        put("message", message)
    }
}

internal data class Call(
    val id: String,
    val tool: String,
    val args: JsonArray? = null,
    val journalAck: String? = null,
    val journalKey: String? = null,
) : DaemonMessage {
    override fun toJson() = message("call") {
        put("id", id)
        put("tool", tool)
        args?.let { put("args", it) }
        journalAck?.let { put("journalAck", it) }
        journalKey?.let { put("journalKey", it) }
    }
}

internal object ListTools : DaemonMessage {
    override fun toJson() = message("listTools") {}
}

private fun message(type: String, fields: JsonObjectBuilder.() -> Unit) = buildJsonObject {
    put("type", type)
    fields()
}

internal fun number(value: Double): JsonPrimitive =
    if (value % 1.0 == 0.0 && kotlin.math.abs(value) < 1e15) JsonPrimitive(value.toLong()) else JsonPrimitive(value)

private fun toolsJson(tools: List<ToolInfo>) = JsonArray(
    tools.map { tool ->
        buildJsonObject {
            put("name", tool.name)
            tool.description?.let { put("description", it) }
        }
    },
)

private fun need(ok: Boolean, what: String) = require(ok) { "Invalid message: $what" }

private fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun JsonElement?.literal(): JsonPrimitive? = (this as? JsonPrimitive)?.takeIf { !it.isString && it !is JsonNull }

private fun JsonObject.text(key: String): String =
    this[key].string()?.takeIf { it.isNotEmpty() } ?: throw IllegalArgumentException("Invalid message: $key must be a non-empty string")

private fun JsonObject.optionalString(key: String): String? {
    val value = this[key] ?: return null
    return value.string() ?: throw IllegalArgumentException("Invalid message: $key must be a string")
}

private fun JsonObject.integer(key: String): Long =
    this[key].literal()?.longOrNull ?: throw IllegalArgumentException("Invalid message: $key must be an integer")

private fun JsonObject.double(key: String): Double =
    this[key].literal()?.doubleOrNull ?: throw IllegalArgumentException("Invalid message: $key must be a number")

private fun JsonObject.optionalArray(key: String): JsonArray? {
    val value = this[key] ?: return null
    return value as? JsonArray ?: throw IllegalArgumentException("Invalid message: $key must be an array")
}

private fun tools(value: JsonElement?): List<ToolInfo> {
    need(value is JsonArray, "tools must be an array")
    return (value as JsonArray).map {
        need(it is JsonObject, "each tool must be an object")
        val tool = it as JsonObject
        ToolInfo(tool.text("name"), tool.optionalString("description"))
    }
}

private fun device(value: JsonElement?): DeviceInfo {
    need(value is JsonObject, "device must be an object")
    val d = value as JsonObject
    val runtime = d.optionalString("runtime")
    need(runtime == null || runtime in RUNTIMES, "device.runtime must be one of ${RUNTIMES.joinToString()}")
    return DeviceInfo(
        d.text("deviceId"), d.text("name"), d.text("platform"), d.double("protocol"),
        runtime, d.optionalString("loadId"), tools(d["tools"]), d.optionalString("installId"),
    )
}

private fun frame(text: String): Pair<String, JsonObject> {
    val element = try {
        Json.parseToJsonElement(text)
    } catch (error: Exception) {
        throw IllegalArgumentException("Invalid message: not JSON", error)
    }
    need(element is JsonObject, "expected an object with a type")
    val message = element as JsonObject
    return message.text("type") to message
}

/** The id of a `call` frame, even one that is otherwise malformed. */
internal fun callIdOf(text: String): String? = try {
    val (type, m) = frame(text)
    if (type == "call") m["id"].string()?.takeIf { it.isNotEmpty() } else null
} catch (_: IllegalArgumentException) {
    null
}

/** Null for a `type` this version doesn't know. Throws [IllegalArgumentException] on a malformed one. */
internal fun parseDaemonMessage(text: String): DaemonMessage? {
    val (type, m) = frame(text)
    return when (type) {
        "welcome" -> Welcome(m.integer("protocolVersion"))
        "error" -> {
            val message = m["message"].string()
            need(message != null, "error needs a message")
            Refusal(m.text("code"), message!!)
        }
        "call" -> Call(m.text("id"), m.text("tool"), m.optionalArray("args"), m.optionalString("journalAck"), m.optionalString("journalKey"))
        "listTools" -> ListTools
        else -> null
    }
}

internal fun parseAppMessage(text: String): AppMessage? {
    val (type, m) = frame(text)
    return when (type) {
        "hello" -> Hello(m.integer("protocolVersion"), m.optionalString("token"), device(m["device"]))
        "result" -> {
            val ok = m["ok"].literal()?.booleanOrNull
            need(ok != null, "ok must be a boolean")
            val error = m["error"].string()
            need(ok == true || error != null, "a failed result needs an error string")
            Result(
                m.text("id"), m.text("from"), ok!!, m.double("ms"), m["value"], error,
                m.optionalArray("logs"), m.optionalString("loadId"), m.optionalArray("pending"),
                if (m["journal"] == null) null else m.double("journal"), m["journalData"],
            )
        }
        "toolsChanged" -> ToolsChanged(tools(m["tools"]))
        "event" -> Event(m.text("name"), m["data"])
        else -> null
    }
}
