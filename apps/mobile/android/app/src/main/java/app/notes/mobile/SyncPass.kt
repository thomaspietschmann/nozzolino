package app.notes.mobile

import java.io.IOException

sealed class PassResult {
    data class Done(val conflicts: List<String>, val failed: List<String>) : PassResult()

    /** Nothing was changed because [deletes] planned deletions look like a missing vault. */
    data class Held(val deletes: Int) : PassResult()
    object Cancelled : PassResult()
}

/**
 * One native reconciliation of the vault with the server.
 *
 * [known] maps each path to its last synced etag and is updated as files settle; the
 * caller persists it, also after a cancelled pass. [mayContinue] is checked before every
 * change, so that the pass stops as soon as the app returns to the foreground.
 */
class SyncPass(
    private val files: VaultFiles,
    private val server: ServerApi,
    private val known: MutableMap<String, String>,
    private val mayContinue: () -> Boolean,
    private val log: (String) -> Unit = {},
) {
    /** Throws, without having changed anything, if either side cannot be listed. */
    fun run(): PassResult {
        if (!mayContinue()) return PassResult.Cancelled
        files.restoreBackups()
        val remote = server.list().filterKeys(::isSyncable)
        val localPaths = files.walk(::isSyncable)

        val failed = ArrayList<String>()
        val local = HashMap<String, String>()
        for (path in localPaths) {
            if (!mayContinue()) return PassResult.Cancelled
            val etag = try {
                files.read(path)?.let(::etagOf)
            } catch (e: Throwable) { // also OutOfMemoryError for a huge attachment
                log("cannot read $path: ${e.message}")
                null
            }
            // Listed but not readable is not the same as deleted: leave the path alone.
            if (etag == null) failed.add(path) else local[path] = etag
        }

        val skipped = failed.toSet()
        val plan = (remote.keys + local.keys + known.keys)
            .filter { it !in skipped }
            .associateWith { decide(local[it], known[it], remote[it]) }

        val goneLocally = plan.filterValues { it == SyncAction.DELETE_REMOTE }.keys.toList()
        val goneRemotely = plan.filterValues { it == SyncAction.DELETE_LOCAL }.keys.toList()
        var deletes = goneLocally.size + goneRemotely.size
        val present = remote.keys + localPaths
        val knownCount = known.keys.count { it in present }
        fun suspicious() = isMassDelete(deletes, knownCount, localPaths.size, remote.size)
        // Moved files are not missing. An empty side stays suspicious whatever was moved.
        if (suspicious() && localPaths.isNotEmpty() && remote.isNotEmpty()) {
            val onlyLocal = localPaths.filter { it !in remote && it !in known }
            val onlyRemote = remote.keys.filter { it !in localPaths && it !in known }
            deletes -= countMoved(goneLocally, known, onlyLocal.associateWith { local[it] })
            deletes -= countMoved(goneRemotely, known, onlyRemote.associateWith { remote[it] })
        }
        if (suspicious()) return PassResult.Held(deletes)

        val conflicts = ArrayList<String>()
        for ((path, action) in plan) {
            if (!mayContinue()) return PassResult.Cancelled
            try {
                val settled = apply(path, action, local[path], remote[path])
                if (!settled) conflicts.add(path)
            } catch (e: Throwable) {
                log("$action $path failed: ${e.message}")
                failed.add(path)
            }
        }
        return if (mayContinue()) PassResult.Done(conflicts, failed) else PassResult.Cancelled
    }

    /** Returns false if the path changed in the meantime and has to be looked at again. */
    private fun apply(path: String, action: SyncAction, local: String?, remote: String?): Boolean {
        when (action) {
            SyncAction.ACKNOWLEDGE -> known[path] = remote!!
            SyncAction.FORGET -> known.remove(path)
            SyncAction.CONFLICT -> return false
            SyncAction.PULL -> {
                val download = server.get(path) ?: return false
                val bytes = download.bytes
                // Not a login or error page of a proxy, and nothing truncated.
                if (etagOf(bytes) != (download.etag ?: remote)) {
                    throw IOException("downloaded content does not match its etag")
                }
                if (!mayContinue() || !files.replaceIf(path, local, bytes)) return false
                known[path] = etagOf(bytes)
            }
            SyncAction.PUSH -> {
                val bytes = files.read(path) ?: return false
                if (!mayContinue() || !server.put(path, bytes, remote)) return false
                known[path] = etagOf(bytes)
            }
            SyncAction.DELETE_LOCAL -> {
                if (!files.deleteIf(path, local!!)) return false
                known.remove(path)
            }
            SyncAction.DELETE_REMOTE -> {
                if (!files.isAbsent(path) || !server.delete(path, remote!!)) return false
                known.remove(path)
            }
        }
        if (action != SyncAction.ACKNOWLEDGE) log("$action $path")
        return true
    }
}
