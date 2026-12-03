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

/**
 * `prefs.*`. The value each key had before the agent first touched it is kept on disk,
 * so `prefs.restore` still undoes it after the app restarts.
 */
internal class PrefsTools(private val context: Context) {
    private val journal get() = open(JOURNAL)
    private fun open(file: String): SharedPreferences = context.getSharedPreferences(file, Context.MODE_PRIVATE)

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
        is Set<*> -> JsonArray(value.map { JsonPrimitive(it.toString()) })
        else -> JsonNull
    }

    private fun SharedPreferences.Editor.write(key: String, type: String, value: JsonElement): SharedPreferences.Editor {
        val primitive = value as? JsonPrimitive
        val number = primitive?.takeIf { !it.isString }
        fun bad(): Nothing = throw IllegalArgumentException("$value is not a $type")
        return when (type) {
            "boolean" -> putBoolean(key, number?.booleanOrNull ?: bad())
            "int" -> putInt(key, number?.intOrNull ?: bad())
            "long" -> putLong(key, number?.longOrNull ?: bad())
            "float" -> putFloat(key, number?.floatOrNull ?: bad())
            "string" -> putString(key, primitive?.takeIf { it.isString }?.content ?: bad())
            "set" -> putStringSet(
                key,
                (value as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: bad() }?.toSet() ?: bad(),
            )
            else -> throw IllegalArgumentException("Unknown type \"$type\": boolean, int, long, float, string or set")
        }
    }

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

    private fun remember(file: String, key: String) {
        val id = JsonArray(listOf(JsonPrimitive(file), JsonPrimitive(key))).toString()
        if (journal.contains(id)) return
        val old = open(file).all[key]
        val entry = buildJsonObject {
            typeOf(old)?.let {
                put("type", it)
                put("value", toJson(old))
            }
        }
        check(journal.edit().putString(id, entry.toString()).commit()) { "Could not save the undo for $key, so did not change it" }
    }

    private fun restore(): JsonElement {
        var restored = 0
        for ((id, saved) in journal.all) {
            val (file, key) = (Json.parseToJsonElement(id) as JsonArray).map { it.jsonPrimitive.content }
            val entry = Json.parseToJsonElement(saved as String).jsonObject
            val type = entry["type"]?.jsonPrimitive?.content
            val editor = open(file).edit()
            if (type == null) editor.remove(key) else editor.write(key, type, entry.getValue("value"))
            check(editor.commit()) { "Could not restore $key in $file" }
            journal.edit().remove(id).commit()
            restored++
        }
        return buildJsonObject { put("restored", restored) }
    }

    fun register(registry: Registry) {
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
            val editor = open(file).edit().write(key, type, value)
            remember(file, key)
            check(editor.commit()) { "Could not write $key" }
            toJson(open(file).all[key])
        }
        registry.builtin("prefs.remove", "Delete [key, {file}] from $HELP prefs.restore undoes it.", maxArgs = 2) { args ->
            val key = args.string(0, "prefs.remove takes a key")
            val file = fileOf(args.getOrNull(1))
            val had = open(file).contains(key)
            if (had) {
                remember(file, key)
                check(open(file).edit().remove(key).commit()) { "Could not remove $key" }
            }
            buildJsonObject { put("removed", had) }
        }
        registry.builtin("prefs.restore", "Put back every preference the agent changed.", pending = { journal.all.isNotEmpty() }) { restore() }
    }
}
