package app.notes.mobile

/**
 * Keeps background passes going at a shorter interval than the 15 minutes that WorkManager
 * allows for periodic work: each pass schedules the next one as one-time work.
 *
 * Work cannot replace itself while it runs, so the chain alternates between two unique
 * names. Replacing the other name also merges chains that were started independently.
 */
class FollowUps(private val replace: (name: String) -> Unit) {
    companion object {
        const val DELAY_MINUTES = 5L
        val NAMES = listOf("notes-sync-next-a", "notes-sync-next-b")
    }

    /**
     * [current] is the name of the work that has just run a pass, null for any other
     * trigger. The chain ends with [keepGoing] false and restarts when the app is hidden.
     */
    fun afterPass(current: String?, keepGoing: Boolean) {
        if (keepGoing) replace(NAMES.first { it != current })
    }
}
