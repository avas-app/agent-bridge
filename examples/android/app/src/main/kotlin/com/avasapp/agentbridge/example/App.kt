package com.avasapp.agentbridge.example

import android.app.Application
import com.avasapp.agentbridge.AgentBridge
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive

object Counter {
    var onChange: (() -> Unit)? = null
    var value = 0
        set(next) {
            field = next
            onChange?.invoke()
        }
}

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        var before: Int? = null
        AgentBridge.register("counter.set", "Set the counter: [value]") { args ->
            val next = args[0].jsonPrimitive.int
            if (before == null) before = Counter.value
            Counter.value = next
            JsonPrimitive(next)
        }
        AgentBridge.registerRestore("counter", pending = { before != null }) {
            before?.let { Counter.value = it }
            before = null
            JsonNull
        }
        AgentBridge.start(this)
    }
}
