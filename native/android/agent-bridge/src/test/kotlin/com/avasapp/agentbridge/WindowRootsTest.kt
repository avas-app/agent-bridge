package com.avasapp.agentbridge

import android.app.Activity
import com.avasapp.agentbridge.internal.screen.ResumedActivities
import com.avasapp.agentbridge.internal.screen.windowRoots
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WindowRootsTest {
    @Test
    fun `falls back to the resumed activities when the window list can't be read`() {
        val tracked = ResumedActivities()
        RuntimeEnvironment.getApplication().registerActivityLifecycleCallbacks(tracked)
        val controller = Robolectric.buildActivity(Activity::class.java).setup()
        val hidden = { throw NoSuchFieldException("mViews") }
        assertEquals(listOf(controller.get().window.decorView), windowRoots(tracked::decorViews, hidden))
        controller.pause()
        val error = assertThrows(IllegalStateException::class.java) { windowRoots(tracked::decorViews, hidden) }
        assertTrue("use agent-device" in error.message!!)
    }
}
