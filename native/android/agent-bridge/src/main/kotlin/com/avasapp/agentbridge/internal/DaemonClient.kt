package com.avasapp.agentbridge.internal

import java.net.UnknownServiceException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

private const val NORMAL_CLOSE = 1000
private const val MAX_HELLO_BYTES = 64 * 1024
private const val MAX_FRAME_BYTES = 16 * 1024 * 1024

/** Dials out to `agent-bridge daemon`, reconnecting with backoff and saying hello again each time. */
internal class DaemonClient(
    private val url: String,
    private val token: String?,
    private val info: () -> DeviceInfo,
    private val dispatch: suspend (Call) -> Result,
    private val warn: (String) -> Unit,
    private val firstRetryMs: Long = 250,
    private val maxRetryMs: Long = 3000,
    /** How long a welcomed connection must last before the backoff and the warning start over. */
    private val stableMs: Long = 10_000,
) {
    private val http = OkHttpClient.Builder()
        .pingInterval(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var current: Connection? = null
    private var retry: Job? = null
    private var delayMs = firstRetryMs
    private var stopped = false
    private var warned = false

    fun start() {
        val request = Request.Builder().url(url).build()
        connect(request)
    }

    @Synchronized
    fun stop() {
        stopped = true
        retry?.cancel()
        current?.socket?.close(NORMAL_CLOSE, null)
        current = null
        scope.cancel()
        http.dispatcher.executorService.shutdown()
    }

    /** Sends `toolsChanged` if the list differs from what the daemon last got. */
    fun toolsMaybeChanged() {
        synchronized(this) { current }?.sendTools(always = false)
    }

    @Synchronized
    private fun connect(request: Request) {
        if (stopped) return
        val connection = Connection(request)
        current = connection
        connection.socket = http.newWebSocket(request, connection)
    }

    @Synchronized
    private fun dropped(connection: Connection) {
        if (stopped || current !== connection) return
        current = null
        val wait = delayMs
        delayMs = (delayMs * 2).coerceAtMost(maxRetryMs)
        retry = scope.launch {
            delay(wait)
            connect(connection.request)
        }
    }

    @Synchronized
    private fun warnOnce(text: String) {
        if (warned) return
        warned = true
        warn(text)
    }

    private inner class Connection(val request: Request) : WebSocketListener() {
        @Volatile
        lateinit var socket: WebSocket
        private var listed: List<ToolInfo>? = null
        private var welcomed = false

        private var stable: Job? = null

        private fun send(message: AppMessage): Boolean = socket.send(message.toJson().toString())

        // Past the daemon's frame limit the socket would be cut, so say why instead.
        private fun reply(result: Result) {
            val text = result.toJson().toString()
            if (text.toByteArray().size <= MAX_FRAME_BYTES) {
                socket.send(text)
            } else {
                send(Result(result.id, result.from, false, result.ms, error = "The result is too large to send"))
            }
        }

        @Synchronized
        fun sendTools(always: Boolean) {
            if (!always && !welcomed) return
            val tools = info().tools
            if (!always && tools == listed) return
            listed = tools
            send(ToolsChanged(tools))
        }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            socket = webSocket
            synchronized(this) {
                var device = info()
                if (Hello(PROTOCOL_VERSION.toLong(), token, device).toJson().toString().toByteArray().size > MAX_HELLO_BYTES) {
                    // The full list follows in toolsChanged, after welcome.
                    device = device.copy(tools = device.tools.map { ToolInfo(it.name) })
                }
                listed = device.tools
                send(Hello(PROTOCOL_VERSION.toLong(), token, device))
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val message = try {
                parseDaemonMessage(text)
            } catch (_: IllegalArgumentException) {
                return
            }
            when (message) {
                is Welcome -> {
                    stable?.cancel()
                    stable = scope.launch {
                        delay(stableMs)
                        synchronized(this@DaemonClient) {
                            delayMs = firstRetryMs
                            warned = false
                        }
                    }
                    synchronized(this) { welcomed = true }
                    sendTools(always = false)
                }
                is Refusal -> warnOnce("the daemon at $url refused this app: ${message.message}")
                is ListTools -> sendTools(always = true)
                is Call -> scope.launch {
                    reply(dispatch(message))
                    sendTools(always = false)
                }
                null -> {}
            }
        }

        private fun gone() {
            stable?.cancel()
            dropped(this)
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(NORMAL_CLOSE, null)
            gone()
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = gone()

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (t is UnknownServiceException) {
                warnOnce("Android blocks cleartext traffic to $url. In src/debug/AndroidManifest.xml set android:networkSecurityConfig=\"@xml/agent_bridge_network_security\" on <application>.")
            } else {
                warnOnce("can't reach the daemon at $url: ${t.message}")
            }
            gone()
        }
    }
}
