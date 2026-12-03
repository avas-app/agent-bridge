package com.avasapp.agentbridge.internal

import android.content.Context
import android.content.SharedPreferences
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** Prefix of agent-bridge's own preference files. */
internal const val OWN_PREFS = "com.avasapp.agentbridge"
private const val JOURNAL = "$OWN_PREFS.journal"
private const val HELP = "SharedPreferences; {file} names another one than the default."

private class Undo(val file: String, val key: String, val versionCode: Long, val was: JsonObject, val agent: JsonObject)

/**
 * `prefs.*`. The value each key had before the agent first touched it is kept on disk,
 * so `prefs.restore` still undoes it after the app restarts.
 */
internal class PrefsTools(private val context: Context) {
    private val journal get() = open(JOURNAL)
    private fun open(file: String): SharedPreferences = context.getSharedPreferences(file, Context.MODE_PRIVATE)

    // Kept in memory: bridge.pending is asked after every call, on the main thread.
    @Volatile
    private var pending = false

    private fun fileOf(options: JsonElement?): String {
        val file = ((options as? JsonObject)?.get("file") as? JsonPrimitive)?.content ?: "${context.packageName}_preferences"
        require(file != JOURNAL && file != "$OWN_PREFS.install") { "$file is agent-bridge's own" }
        return file
    }

    private fun typeOf(value: Any?): String? = when (value) {
        is Boolean -> "boolean"
        is Int -> "int"
        is Long -> "long"
        is Float -> "float"
        is String -> "string"
        is Set<*> -> "set"
        else -> null
    }

    private fun toJson(value: Any?): JsonElement = when (value) {
        is Boolean -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is String -> JsonPrimitive(value)
        is Set<*> -> JsonArray(value.map { it.toString() }.sorted().map { JsonPrimitive(it) })
        else -> JsonNull
    }

    private fun decode(type: String, value: JsonElement): Any {
        val primitive = value as? JsonPrimitive
        val number = primitive?.takeIf { !it.isString }
        fun bad(): Nothing = throw IllegalArgumentException("$value is not a $type")
        return when (type) {
            "boolean" -> number?.booleanOrNull ?: bad()
            "int" -> number?.intOrNull ?: bad()
            "long" -> number?.longOrNull ?: bad()
            "float" -> number?.floatOrNull ?: bad()
            "string" -> primitive?.takeIf { it.isString }?.content ?: bad()
            "set" -> (value as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: bad() }?.toSet() ?: bad()
            else -> throw IllegalArgumentException("Unknown type \"$type\": boolean, int, long, float, string or set")
        }
    }

    private fun SharedPreferences.Editor.put(key: String, value: Any?) {
        when (value) {
            null -> remove(key)
            is Boolean -> putBoolean(key, value)
            is Int -> putInt(key, value)
            is Long -> putLong(key, value)
            is Float -> putFloat(key, value)
            is String -> putString(key, value)
            is Set<*> -> putStringSet(key, value.map { it as String }.toSet())
        }
    }

    /** A value with its type, or an empty object for a key that isn't there. */
    private fun encode(value: Any?): JsonObject = buildJsonObject {
        typeOf(value)?.let {
            put("type", it)
            put("value", toJson(value))
        }
    }

    private fun valueOf(saved: JsonObject): Any? =
        saved["type"]?.let { decode(it.jsonPrimitive.content, saved.getValue("value")) }

    // The type already stored wins when the new value fits it, so the app's getX still works.
    private fun typeFor(value: JsonElement, existing: String?): String {
        if (value is JsonArray) return "set"
        val primitive = requireNotNull((value as? JsonPrimitive)?.takeIf { it !is JsonNull }) {
            "prefs.set takes a string, number, boolean or array of strings; use prefs.remove to delete"
        }
        if (primitive.isString) return "string"
        if (primitive.booleanOrNull != null) return "boolean"
        return when {
            existing == "float" -> "float"
            existing == "long" && primitive.longOrNull != null -> "long"
            primitive.intOrNull != null -> "int"
            primitive.longOrNull != null -> "long"
            else -> "float"
        }
    }

    private fun idOf(file: String, key: String) = JsonArray(listOf(JsonPrimitive(file), JsonPrimitive(key))).toString()

    private fun parse(id: String, saved: Any?): Undo? = try {
        val (file, key) = (Json.parseToJsonElement(id) as JsonArray).map { it.jsonPrimitive.content }
        val entry = Json.parseToJsonElement(saved as String).jsonObject
        Undo(file, key, entry.getValue("versionCode").jsonPrimitive.content.toLong(), entry.getValue("was").jsonObject, entry.getValue("agent").jsonObject)
    } catch (_: Exception) {
        null
    }

    private fun remember(file: String, key: String, next: Any?) {
        val id = idOf(file, key)
        val current = encode(open(file).all[key])
        val kept = journal.getString(id, null)?.let { parse(id, it) }
        val entry = buildJsonObject {
            put("versionCode", context.versionCode())
            // A value the app wrote since the agent's last one is the new original.
            put("was", if (kept != null && kept.agent == current) kept.was else current)
            put("agent", encode(next))
        }
        check(journal.edit().putString(id, entry.toString()).commit()) { "Could not save the undo for $key, so did not change it" }
        pending = true
    }

    /** Drops entries there is nothing left to undo for: unreadable, from another app version, or never applied. */
    private fun load(logs: LogBuffer) {
        val version = context.versionCode()
        for ((id, saved) in journal.all) {
            val undo = parse(id, saved)
            val stale = undo == null || undo.versionCode != version
            if (!stale && encode(open(undo!!.file).all[undo.key]) != undo.was) continue
            if (stale) logs.record("warn", "prefs: dropped the undo for $id, saved by another version of the app")
            journal.edit().remove(id).commit()
        }
        pending = journal.all.isNotEmpty()
    }

    private fun restore(): JsonElement {
        var restored = 0
        val skipped = mutableListOf<JsonObject>()
        val failed = mutableListOf<String>()
        for ((id, saved) in journal.all) {
            try {
                val undo = parse(id, saved)
                val current = undo?.let { encode(open(it.file).all[it.key]) }
                val reason = when {
                    undo == null -> "the saved undo can't be read"
                    current != undo.was && current != undo.agent -> "changed since the agent set it"
                    else -> null
                }
                if (reason == null && current != undo!!.was) {
                    val editor = open(undo.file).edit()
                    editor.put(undo.key, valueOf(undo.was))
                    check(editor.commit()) { "could not write it" }
                }
                val removal = journal.edit()
                removal.remove(id)
                check(removal.commit()) { "could not clear the saved undo" }
                if (reason == null) {
                    restored++
                } else {
                    skipped += buildJsonObject {
                        put("file", undo?.file)
                        put("key", undo?.key ?: id)
                        put("reason", reason)
                    }
                }
            } catch (error: Exception) {
                failed += "$id: ${describe(error)}"
            }
        }
        pending = journal.all.isNotEmpty()
        check(failed.isEmpty()) { "Restored $restored, skipped ${skipped.size}; could not restore ${failed.joinToString("; ")}" }
        return buildJsonObject {
            put("restored", restored)
            if (skipped.isNotEmpty()) put("skipped", JsonArray(skipped))
        }
    }

    fun register(registry: Registry) {
        load(registry.logs)
        registry.builtin("prefs.get", "Read [key?, {file}] from $HELP Without a key, every entry.", maxArgs = 2) { args ->
            val first = args.getOrNull(0)
            val key = (first as? JsonPrimitive)?.takeIf { it.isString }?.content
            val all = open(fileOf(if (first is JsonObject) first else args.getOrNull(1))).all
            if (key != null) toJson(all[key]) else JsonObject(all.toSortedMap().mapValues { toJson(it.value) })
        }
        registry.builtin("prefs.set", "Write [key, value, {file, type}] to $HELP prefs.restore undoes it.", maxArgs = 3) { args ->
            val key = args.string(0, "prefs.set takes a key and a value")
            val value = requireNotNull(args.getOrNull(1)) { "prefs.set takes a key and a value" }
            val options = args.getOrNull(2) as? JsonObject
            val file = fileOf(options)
            val type = (options?.get("type") as? JsonPrimitive)?.content ?: typeFor(value, typeOf(open(file).all[key]))
            val next = decode(type, value)
            remember(file, key, next)
            val editor = open(file).edit()
            editor.put(key, next)
            check(editor.commit()) { "Could not write $key" }
            toJson(open(file).all[key])
        }
        registry.builtin("prefs.remove", "Delete [key, {file}] from $HELP prefs.restore undoes it.", maxArgs = 2) { args ->
            val key = args.string(0, "prefs.remove takes a key")
            val file = fileOf(args.getOrNull(1))
            val had = open(file).contains(key)
            if (had) {
                remember(file, key, null)
                val editor = open(file).edit()
                editor.remove(key)
                check(editor.commit()) { "Could not remove $key" }
            }
            buildJsonObject { put("removed", had) }
        }
        registry.builtin("prefs.restore", "Put back every preference the agent changed.", pending = { pending }) { restore() }
    }
}
