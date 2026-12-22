package com.margelo.nitro.agentbridge

import com.margelo.nitro.core.Promise

class HybridAgentBridgeNitro : HybridAgentBridgeNitroSpec() {
  companion object : HybridAgentBridgeNitroSpec.Companion {
    override val enabled: Boolean
      get() = false

    override fun scrollState(x: Double, y: Double): ScrollState = unavailable()

    override fun scrollTo(x: Double, y: Double, offsetX: Double, offsetY: Double, animated: Boolean): ScrollState =
      unavailable()

    override fun swipe(
      fromX: Double,
      fromY: Double,
      toX: Double,
      toY: Double,
      durationMs: Double,
      steps: Double,
    ): Promise<Boolean> = unavailable()

    private fun unavailable(): Nothing = error("Not available in release builds")
  }
}
