package app.notes.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class FollowUpsTest {
    private val pending = sortedSetOf<String>()
    private val followUps = FollowUps { pending.add(it) }

    /** Runs the oldest pending work; like WorkManager, it must not replace itself. */
    private fun runNext(keepGoing: Boolean = true) {
        val name = pending.first()
        pending.remove(name)
        followUps.afterPass(name, keepGoing)
        assertEquals("work replaced itself", false, name in pending)
    }

    @Test
    fun everyPassIsFollowedByExactlyOneOther() {
        followUps.afterPass(null, keepGoing = true)
        repeat(5) {
            assertEquals(1, pending.size)
            runNext()
        }
    }

    @Test
    fun independentlyStartedChainsMerge() {
        followUps.afterPass(null, keepGoing = true)
        runNext()
        followUps.afterPass(null, keepGoing = true) // e.g. the periodic work
        assertEquals(2, pending.size)
        runNext()
        assertEquals(1, pending.size)
    }

    @Test
    fun endsWhenTheAppIsVisibleOrSyncIsOff() {
        followUps.afterPass(null, keepGoing = true)
        runNext(keepGoing = false)
        assertEquals(0, pending.size)
    }
}
