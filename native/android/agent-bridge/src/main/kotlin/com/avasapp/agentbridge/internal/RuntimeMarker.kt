package com.avasapp.agentbridge.internal

/** `agent-bridge assert-absent` fails on a release build that contains this; consumer-rules.pro keeps it through R8. */
internal object RuntimeMarker {
    const val VALUE = "AGENT_BRIDGE_NATIVE_RUNTIME"
}
