package com.margelo.nitro.agentbridge

import android.app.Activity
import android.content.pm.ApplicationInfo

// R8 rule in docs/nitro-ui.md makes active() false in release builds, which strips GestureDriver.
internal object Gate {
  fun activity(): Activity {
    // NitroUI's host holds the one Activity; reading it by name keeps this module free of the renderer.
    val host = Class.forName("com.margelo.nitro.renderer.AndroidHost")
    return host.getMethod("getActivity").invoke(host.getField("INSTANCE").get(null)) as Activity
  }

  @JvmStatic
  fun active(): Boolean = try {
    (activity().applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
  } catch (error: Throwable) {
    false
  }

  fun require() = check(active()) { "Not available in release builds" }
}
