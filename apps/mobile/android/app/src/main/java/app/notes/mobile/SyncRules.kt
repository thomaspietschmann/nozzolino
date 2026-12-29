package app.notes.mobile

import java.security.MessageDigest

/** sha256, first 16 hex chars: the ETag used by the sync server (ADR-0009). */
fun etagOf(bytes: ByteArray): String = sha256Hex(bytes).substring(0, 16)

fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

/**
 * Whether a path takes part in sync; mirrors defaultShouldSync in packages/sync.
 * Also rejects "..", because it applies to paths sent by the server.
 */
fun isSyncable(path: String): Boolean {
    val segments = path.split('/')
    if (segments.any { it.isEmpty() || it.startsWith(".") }) return false
    val name = segments.last()
    return !name.contains(".sync-conflict-") && !name.endsWith(".tmp")
}

enum class SyncAction {
    /** Both sides are equal; record the etag. */
    ACKNOWLEDGE,
    PULL,
    PUSH,
    DELETE_LOCAL,
    DELETE_REMOTE,

    /** Gone on both sides; drop the recorded etag. */
    FORGET,

    /** Both sides changed; left to the foreground engine, which creates the conflict copy. */
    CONFLICT,
}

/**
 * Three-way decision for one path. Null means "not there"; [known] is the last synced
 * etag. An edited side always beats a delete.
 */
fun decide(local: String?, known: String?, server: String?): SyncAction = when {
    local == null && server == null -> SyncAction.FORGET
    local == server -> SyncAction.ACKNOWLEDGE
    local == null -> if (server == known) SyncAction.DELETE_REMOTE else SyncAction.PULL
    server == null -> if (local == known) SyncAction.DELETE_LOCAL else SyncAction.PUSH
    local == known -> SyncAction.PULL
    server == known -> SyncAction.PUSH
    else -> SyncAction.CONFLICT
}

/**
 * More deletions than this in one pass are suspicious if they also hit most of the vault.
 * Same limit as MASS_DELETE_MIN in packages/sync.
 */
private const val MAX_UNQUESTIONED_DELETES = 3

/**
 * True if the planned deletions look like a missing vault rather than like user actions.
 * [knownCount] counts the synced files that still exist on at least one side.
 */
fun isMassDelete(deletes: Int, knownCount: Int, localCount: Int, serverCount: Int): Boolean {
    if (deletes == 0) return false
    if (localCount == 0 || serverCount == 0) return true
    return deletes > MAX_UNQUESTIONED_DELETES && deletes * 2 > knownCount
}
