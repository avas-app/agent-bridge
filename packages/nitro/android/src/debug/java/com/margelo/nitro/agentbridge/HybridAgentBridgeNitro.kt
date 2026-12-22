package com.margelo.nitro.agentbridge

import com.margelo.nitro.core.Promise

class HybridAgentBridgeNitro : HybridAgentBridgeNitroSpec() {
  companion object : HybridAgentBridgeNitroSpec.Companion {
    override val enabled: Boolean
      get() = Gate.active()

    override fun scrollState(x: Double, y: Double): ScrollState {
      Gate.require()
      return GestureDriver.scrollState(x, y)
    }

    override fun scrollTo(x: Double, y: Double, offsetX: Double, offsetY: Double, animated: Boolean): ScrollState {
      Gate.require()
      return GestureDriver.scrollTo(x, y, offsetX, offsetY, animated)
    }

    override fun swipe(
      fromX: Double,
      fromY: Double,
      toX: Double,
      toY: Double,
      durationMs: Double,
      steps: Double,
    ): Promise<Boolean> {
      Gate.require()
      return GestureDriver.swipe(fromX, fromY, toX, toY, durationMs, steps)
    }
  }
}
