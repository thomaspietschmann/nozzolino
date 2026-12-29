package app.notes.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.concurrent.thread

class SyncOwnershipTest {
    private var now = 1_000L
    private val ownership = SyncOwnership { now }

    @Test
    fun nativeRunsInAProcessWithoutActivity() {
        assertTrue(ownership.nativeMayRun())
    }

    @Test
    fun nativeWaitsForTheJsEngine() {
        ownership.onVisible()
        assertFalse(ownership.nativeMayRun())
        ownership.onHidden()
        assertFalse(ownership.nativeMayRun())
        assertTrue(ownership.release())
        assertTrue(ownership.nativeMayRun())
        ownership.onVisible()
        assertFalse(ownership.nativeMayRun())
    }

    @Test
    fun lateReleaseIsIgnoredWhileVisible() {
        ownership.onVisible()
        assertFalse(ownership.release())
        ownership.onHidden()
        assertFalse(ownership.nativeMayRun())
    }

    @Test
    fun nativeTakesOverFromASuspendedWebView() {
        ownership.onVisible()
        ownership.onHidden()
        now += SyncOwnership.GRACE_MS
        assertTrue(ownership.nativeMayRun())
    }

    @Test
    fun onlyOnePassRunsAndStopWaitsForIt() {
        val slot = PassSlot()
        assertTrue(slot.awaitIdle(0))
        val pass = slot.tryEnter()!!
        assertNull(slot.tryEnter())
        assertFalse(slot.awaitIdle(1))

        var finished = false
        val worker = thread {
            while (!pass.cancelled) Thread.sleep(1)
            finished = true
            slot.leave(pass)
        }
        slot.cancel()
        assertTrue(slot.awaitIdle(5_000))
        assertEquals(true, finished)
        worker.join()
        assertNotNull(slot.tryEnter())
    }
}
