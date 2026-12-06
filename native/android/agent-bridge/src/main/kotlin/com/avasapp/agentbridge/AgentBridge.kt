package com.avasapp.agentbridge

import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log
import com.avasapp.agentbridge.internal.DAEMON_PORT
import com.avasapp.agentbridge.internal.DaemonClient
import com.avasapp.agentbridge.internal.DeviceInfo
import com.avasapp.agentbridge.internal.LogBuffer
import com.avasapp.agentbridge.internal.NetworkMocks
import com.avasapp.agentbridge.internal.OWN_PREFS
import com.avasapp.agentbridge.internal.PROTOCOL_VERSION
import com.avasapp.agentbridge.internal.Registry
import com.avasapp.agentbridge.internal.RuntimeMarker
import com.avasapp.agentbridge.internal.Tool
import com.avasapp.agentbridge.internal.defaultHost
import com.avasapp.agentbridge.internal.installAppTools
import com.avasapp.agentbridge.internal.screen.ResumedActivities
import com.avasapp.agentbridge.internal.screen.MotionTouch
import com.avasapp.agentbridge.internal.screen.ScreenTools
import com.avasapp.agentbridge.internal.screen.ViewEngine
import com.avasapp.agentbridge.internal.screen.composeEngineOrNull
import com.avasapp.agentbridge.internal.screen.windowRoots
import java.util.UUID
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import okhttp3.Interceptor

public enum class LogLevel { ERROR, WARN }

/**
 * Lets a coding agent drive this debug build through `agent-bridge daemon`.
 * Depend on it with `debugImplementation`, and on `agent-bridge-noop` with `releaseImplementation`.
 */
public object AgentBridge {
    private const val TAG = "AgentBridge"
    private const val INSTALL_FILE = "$OWN_PREFS.install"

    private val loadId = randomId()
    private val deviceId = randomId()
    private val logs = LogBuffer()
    private val registry = Registry({ Dispatchers.Main }, logs, loadId)
    private val network = NetworkMocks()
    private var client: DaemonClient? = null
    private var installed = false

    public val isStarted: Boolean
        @Synchronized get() = client != null

    /**
     * Connects to the daemon, and reconnects until [stop]. Does nothing unless the app is debuggable.
     *
     * @param url default `ws://10.0.2.2:8099` on an emulator, else `ws://localhost:8099` (for `adb reverse`).
     * @param token needed when the daemon was started with `--token`.
     * @param name how the app shows in `agent-bridge devices`; default its label.
     */
    @JvmStatic
    @JvmOverloads
    @Synchronized
    public fun start(context: Context, url: String? = null, token: String? = null, name: String? = null) {
        val app = context.applicationContext
        if (app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) {
            Log.w(TAG, "Not starting: this build is not debuggable. Use agent-bridge-noop for release builds.")
            return
        }
        stop()
        network.enabled = true
        if (!installed) {
            installAppTools(registry, app)
            val activities = ResumedActivities()
            (app as? Application)?.registerActivityLifecycleCallbacks(activities)
            val roots = { windowRoots(activities::decorViews) }
            ScreenTools(ViewEngine(roots, listOfNotNull(composeEngineOrNull())), touch = MotionTouch(roots)).register(registry)
            network.register(registry)
            installed = true
        }
        val installId = installId(app)
        val address = url ?: "ws://${defaultHost()}:$DAEMON_PORT"
        val appName = name ?: app.applicationInfo.loadLabel(app.packageManager).toString().ifBlank { app.packageName }
        Log.i(TAG, "${RuntimeMarker.VALUE} connecting to $address")
        val next = DaemonClient(
            address,
            token,
            info = { DeviceInfo(deviceId, appName, "android", PROTOCOL_VERSION.toDouble(), "android", loadId, registry.list(), installId) },
            dispatch = { registry.dispatch(it, deviceId) },
            warn = { Log.w(TAG, it) },
        )
        try {
            next.start()
        } catch (error: IllegalArgumentException) {
            Log.e(TAG, "Not a WebSocket URL: $address", error)
            next.stop()
            return
        }
        client = next
        registry.onChange = next::toolsMaybeChanged
    }

    /**
     * Add this to the app's OkHttpClient (`addInterceptor`) so the agent can log and mock its requests with `net.*`.
     * It changes nothing until [start] runs in a debuggable app, and a request no mock matches goes to the network.
     */
    @JvmStatic
    public fun okHttpInterceptor(): Interceptor = network.interceptor

    @JvmStatic
    @Synchronized
    public fun stop() {
        network.enabled = false
        network.reset()
        registry.onChange = null
        client?.stop()
        client = null
    }

    /**
     * Adds or replaces a tool. [run] gets the call's arguments and returns JSON; what it throws
     * is the call's error. It runs on the main thread unless [dispatcher] says otherwise.
     */
    @JvmStatic
    public fun register(
        name: String,
        description: String? = null,
        dispatcher: CoroutineDispatcher? = null,
        run: suspend (args: JsonArray) -> JsonElement,
    ) {
        registry.add(name, Tool(description, dispatcher, run = run))
    }

    /**
     * Adds `<name>.restore`: [run] undoes what the agent changed in that area, as part of
     * `bridge.restore`. While [pending] is true, `bridge.pending` lists the area. [pending]
     * runs on the main thread.
     */
    @JvmStatic
    public fun registerRestore(
        name: String,
        description: String? = null,
        dispatcher: CoroutineDispatcher? = null,
        pending: () -> Boolean,
        run: suspend () -> JsonElement,
    ) {
        registry.add("$name.restore", Tool(description, dispatcher, pending = pending, run = { run() }))
    }

    @JvmStatic
    public fun unregister(name: String) {
        registry.remove(name)
    }

    /** Records a line for `bridge.logs`; errors also go out with the next reply. */
    @JvmStatic
    @JvmOverloads
    public fun log(level: LogLevel, message: String, error: Throwable? = null) {
        logs.record(level.name.lowercase(), message, error)
    }

    private fun installId(context: Context): String {
        val own = context.getSharedPreferences(INSTALL_FILE, Context.MODE_PRIVATE)
        return own.getString("installId", null) ?: (randomId() + randomId()).also { own.edit().putString("installId", it).apply() }
    }

    private fun randomId() = UUID.randomUUID().toString().replace("-", "").take(8)
}
