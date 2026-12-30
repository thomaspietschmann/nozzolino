package app.notes.mobile

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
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

/** Names of home networks. One without a dot, such as "nas", is never a public one either. */
private val PRIVATE_NAME = Regex("^[^.]+$|\\.(localhost|local|lan|internal|home\\.arpa)$")

/** Unusual spellings of an IPv4 address, e.g. 167772165. OkHttp takes them for names. */
private val NUMBER = Regex("0x[0-9a-f]*|[0-9]+")

/**
 * Whether the app may connect to a server address: any with HTTPS, but plain HTTP only to a
 * host that can only be in a home network or VPN. Mirrors serverUrl.ts in packages/sync.
 */
fun serverUrlAllowed(address: String): Boolean {
    val url = address.trim().toHttpUrlOrNull() ?: return false
    return url.isHttps || isPrivateHost(url.host)
}

/** [fullHost] as OkHttp reports it: in lower case, an IPv6 address without brackets. */
private fun isPrivateHost(fullHost: String): Boolean {
    val host = fullHost.removeSuffix(".")
    if (NUMBER.matches(host)) return false
    if (':' in host) {
        return host == "::1" || Regex("^(f[cd]..|fe[89ab].):").containsMatchIn(host)
    }
    val ipv4 = Regex("""(0|[1-9]\d{0,2})\.(\d{1,3})\.\d{1,3}\.\d{1,3}""").matchEntire(host)
        ?: return PRIVATE_NAME.containsMatchIn(host)
    val (a, b) = ipv4.destructured.toList().map(String::toInt)
    return a == 10 || a == 127 || (a == 100 && b in 64..127) || (a == 169 && b == 254) ||
        (a == 172 && b in 16..31) || (a == 192 && b == 168)
}

/**
 * Whether the app may keep access to one more file outside the vault. Android keeps 128 such
 * grants per app (512 from Android 11) and silently drops the oldest beyond that, which is
 * probably the one for the vault folder.
 */
fun mayLinkAnotherFile(kept: Int, sdk: Int): Boolean = kept < if (sdk >= 30) 480 else 100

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

/**
 * How many of the deleted paths in [gone] turned up elsewhere on the same side, as after
 * moving notes to another folder: a new file with the same content, or a note with the same
 * name, because moving rewrites its relative links. [arrived] maps each new path to its etag,
 * which may be unknown. Each new file accounts for one deletion. Same rule as findMoved in
 * packages/sync.
 */
fun countMoved(gone: List<String>, known: Map<String, String>, arrived: Map<String, String?>): Int {
    fun nameOf(path: String) =
        if (path.endsWith(".md")) "name:${path.substringAfterLast('/')}" else null
    val byKey = HashMap<String, MutableList<String>>()
    for ((path, etag) in arrived) {
        for (key in listOfNotNull(etag?.let { "etag:$it" }, nameOf(path))) {
            byKey.getOrPut(key) { ArrayList() }.add(path)
        }
    }
    val used = HashSet<String>()
    var moved = 0
    for (path in gone) {
        val found = listOfNotNull("etag:${known[path]}", nameOf(path))
            .flatMap { byKey[it].orEmpty() }
            .firstOrNull { it !in used } ?: continue
        used.add(found)
        moved++
    }
    return moved
}
