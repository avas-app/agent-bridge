package com.avasapp.agentbridge

import android.content.Context
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import okhttp3.Interceptor

public enum class LogLevel { ERROR, WARN }

/** The release stand-in for `agent-bridge`: the same API, doing nothing. */
public object AgentBridge {
    public val isStarted: Boolean
        get() = false

    @JvmStatic
    @JvmOverloads
    public fun start(context: Context, url: String? = null, token: String? = null, name: String? = null) {}

    @JvmStatic
    public fun okHttpInterceptor(): Interceptor = Interceptor { chain -> chain.proceed(chain.request()) }

    @JvmStatic
    public fun stop() {}

    @JvmStatic
    public fun register(
        name: String,
        description: String? = null,
        dispatcher: CoroutineDispatcher? = null,
        run: suspend (args: JsonArray) -> JsonElement,
    ) {}

    @JvmStatic
    public fun registerRestore(
        name: String,
        description: String? = null,
        dispatcher: CoroutineDispatcher? = null,
        pending: () -> Boolean,
        run: suspend () -> JsonElement,
    ) {}

    @JvmStatic
    public fun unregister(name: String) {}

    @JvmStatic
    @JvmOverloads
    public fun log(level: LogLevel, message: String, error: Throwable? = null) {}
}
