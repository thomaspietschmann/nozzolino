package app.notes.mobile

import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/** One document as reported by the storage provider. [mtime] is epoch ms, 0 when unknown. */
data class Doc(val id: String, val name: String, val isDir: Boolean, val mtime: Long = 0L)

/** What a folder contains, found out without reading files. [complete] is false if time ran out. */
data class FolderOverview(val noteCount: Int, val isEmpty: Boolean, val complete: Boolean)

/** Thin, mockable view of a SAF document tree. Every method throws on failure. */
interface DocTree {
    val rootId: String

    /** Children of a directory. Must throw rather than return an incomplete listing. */
    fun list(parentId: String): List<Doc>

    /** Fresh metadata of one document. Null or an exception if the id does not exist. */
    fun stat(id: String): Doc?
    fun create(parentId: String, mimeType: String, name: String): Doc
    fun rename(id: String, name: String): Doc

    /** Moves a document between folders. Not supported by every provider. */
    fun move(id: String, fromParentId: String, toParentId: String): Doc
    fun delete(id: String)
    fun read(id: String): ByteArray
    fun write(id: String, bytes: ByteArray)
}

/**
 * Vault-relative file access on top of a [DocTree], shared by [VaultPlugin] and the
 * native sync pass.
 *
 * All operations hold a process-wide lock, so the background pass never observes the
 * middle of a save made by the WebView (SAF cannot rename over an existing file, so
 * replacing one takes several steps).
 */
class VaultFiles(private val tree: DocTree) {

    companion object {
        const val MIME_DIR = "vnd.android.document/directory"

        /**
         * The only MIME type for which the provider keeps the display name verbatim;
         * with "text/plain" a new "Note.md" is created as "Note.md.txt".
         */
        const val MIME_FILE = "application/octet-stream"

        /** The previous version of a file while its replacement is moved into place. */
        const val BACKUP_SUFFIX = ".notes-bak"

        /** Written by atomicWrite in packages/vault before it renames the file into place. */
        const val TEMP_SUFFIX = ".tmp"

        /** A server download that has not been moved into place yet. */
        const val DOWNLOAD_SUFFIX = ".notes-tmp"

        private val LOCK = Any()

        fun isRoot(path: String) = path.isEmpty() || path == "."
        fun baseName(path: String) = path.substringAfterLast('/')
        fun parentOf(path: String) = path.substringBeforeLast('/', "")
        fun join(dir: String, name: String) = if (isRoot(dir)) name else "$dir/$name"
        private fun hidden(path: String, suffix: String) =
            join(parentOf(path), ".${baseName(path)}$suffix")
    }

    /** Vault-relative path to document id. */
    private val ids = ConcurrentHashMap<String, String>()

    // ── Reading ──────────────────────────────────────────────────────────────

    /** Lists one directory level; throws if it is missing or cannot be read completely. */
    fun list(path: String): List<Doc> = synchronized(LOCK) {
        if (isRoot(path)) return@synchronized listInto("", tree.rootId)
        // Not from the id cache: a provider may list a stale folder id as empty.
        val dir = locate(path) ?: throw FileNotFoundException("ENOENT: $path")
        listInto(path, dir.id)
    }

    /** Fresh metadata, or null if the path does not exist. */
    fun stat(path: String): Doc? = synchronized(LOCK) {
        val cached = ids[path]
        if (cached != null) {
            try {
                tree.stat(cached)?.let { return@synchronized it }
            } catch (_: Exception) {
                // Stale id, see read(). Shared storage throws for ids of removed files.
            }
        }
        locate(path)
    }

    fun exists(path: String): Boolean = stat(path) != null

    /** Current content, or null if the file does not exist. Throws if it cannot be read. */
    fun read(path: String): ByteArray? = synchronized(LOCK) {
        val cached = ids[path]
        if (cached != null) {
            try {
                return@synchronized tree.read(cached)
            } catch (_: Exception) {
                // The cached id may be stale (file replaced externally); look it up again.
            }
        }
        locate(path)?.let { tree.read(it.id) }
    }

    /** Recursively lists all files accepted by [accept], skipping dot-folders. */
    fun walk(accept: (String) -> Boolean): List<String> {
        val out = ArrayList<String>()
        walkDirs { dir, docs ->
            for (doc in docs) {
                val path = join(dir, doc.name)
                if (!doc.isDir && accept(path)) out.add(path)
            }
        }
        return out
    }

    /** Counts the notes, giving up after [timeLimitMs]. Throws if the folder is unreadable. */
    fun inspect(timeLimitMs: Long = 3_000): FolderOverview {
        val deadline = System.nanoTime() + timeLimitMs * 1_000_000
        var noteCount = 0
        var isEmpty = true
        val pending = ArrayDeque(listOf(tree.rootId))
        while (pending.isNotEmpty()) {
            if (System.nanoTime() >= deadline) return FolderOverview(noteCount, isEmpty, false)
            val id = pending.removeLast()
            val docs = try {
                tree.list(id)
            } catch (e: Exception) {
                if (id == tree.rootId) throw e
                continue // not readable, so its notes would not be indexed either
            }
            for (doc in docs) {
                if (doc.name.startsWith(".") || doc.name == "node_modules") continue
                isEmpty = false
                if (doc.isDir) pending.addLast(doc.id)
                else if (doc.name.endsWith(".md") && ".sync-conflict-" !in doc.name) noteCount++
            }
        }
        return FolderOverview(noteCount, isEmpty, true)
    }

    // ── Writing ──────────────────────────────────────────────────────────────

    /** Writes in place, creating the file and its parents as needed. */
    fun write(path: String, bytes: ByteArray) = synchronized(LOCK) {
        val cached = ids[path]
        if (cached != null) {
            try {
                tree.write(cached, bytes)
                return@synchronized
            } catch (_: Exception) {
                // Stale id, see read().
            }
        }
        tree.write(locate(path)?.id ?: createFile(path), bytes)
    }

    /**
     * Replaces the file only if its current content still has [expectedEtag] (null: only
     * if it does not exist). Returns false, leaving the file alone, if it does not.
     */
    fun replaceIf(path: String, expectedEtag: String?, bytes: ByteArray): Boolean =
        synchronized(LOCK) {
            if (freshEtag(path) != expectedEtag) return@synchronized false
            val temp = hidden(path, DOWNLOAD_SUFFIX)
            locate(temp)?.let { tree.delete(it.id) }
            forget(temp)
            try {
                tree.write(createFile(temp), bytes)
                rename(temp, path)
            } catch (e: Exception) {
                try {
                    locate(temp)?.let { tree.delete(it.id) }
                } catch (_: Exception) {
                    // Removed by the next recovery.
                }
                throw e
            }
            true
        }

    /** Deletes the file only if its current content still has [expectedEtag]. */
    fun deleteIf(path: String, expectedEtag: String): Boolean = synchronized(LOCK) {
        if (freshEtag(path) != expectedEtag) return@synchronized false
        delete(path)
        true
    }

    fun delete(path: String) = synchronized(LOCK) {
        // Leftovers of an interrupted save would bring the note back on the next recovery.
        for (suffix in listOf(BACKUP_SUFFIX, TEMP_SUFFIX)) {
            locate(hidden(path, suffix))?.let { tree.delete(it.id) }
        }
        locate(path)?.let { tree.delete(it.id) }
        forget(path)
    }

    /** True if the path is really gone, bypassing the id cache. */
    fun isAbsent(path: String): Boolean = synchronized(LOCK) { locate(path) == null }

    fun mkdir(path: String) {
        synchronized(LOCK) { ensureDir(path) }
    }

    /**
     * Renames within one directory, replacing an existing target. The old target is kept
     * under a hidden backup name until the new file is in place and is put back if the
     * rename fails, so there is always a complete copy on disk. A folder takes its contents
     * along; a target folder is only replaced while it is empty.
     */
    fun rename(from: String, to: String) = synchronized(LOCK) {
        if (parentOf(from) != parentOf(to)) {
            throw IOException("Cannot move between folders: $from -> $to")
        }
        val siblings = list(parentOf(from)).associateBy { it.name }
        var source = siblings[baseName(from)] ?: throw FileNotFoundException("ENOENT: $from")
        if (from == to) return@synchronized
        dropTemp(from, siblings.values)
        val backupName = baseName(hidden(to, BACKUP_SUFFIX))
        val backup = siblings[baseName(to)]?.let { target ->
            if (target.isDir != source.isDir || (target.isDir && tree.list(target.id).isNotEmpty())) {
                throw IOException("Target exists: $to")
            }
            siblings[backupName]?.let { tree.delete(it.id) }
            renameExact(target, backupName)
        }
        if (backup == null && from.equals(to, ignoreCase = true)) {
            // Shared storage ignores case, so "note.md" blocks the name "Note.md".
            source = renameExact(source, backupName)
        }
        forget(from)
        forget(to)
        try {
            ids[to] = renameExact(source, baseName(to)).id
        } catch (e: Exception) {
            if (backup != null) ids[to] = renameExact(backup, baseName(to)).id
            if (source.name == backupName) renameExact(source, baseName(from))
            throw e
        }
        if (backup != null) {
            try {
                tree.delete(backup.id)
            } catch (_: Exception) {
                // Harmless leftover, removed by the next recovery.
            }
        }
    }

    /**
     * Moves a file or folder with its contents to another folder, keeping its name. Never
     * replaces anything: throws if the target folder has that name, in any case. Providers
     * that cannot move get a verified copy before the original is deleted.
     */
    fun move(from: String, to: String) = synchronized(LOCK) {
        val name = baseName(to)
        if (baseName(from) != name) throw IOException("Cannot rename while moving: $from -> $to")
        if (from == to) return@synchronized
        if (to.startsWith("$from/")) throw IOException("Cannot move a folder into itself: $to")
        val source = locate(from) ?: throw FileNotFoundException("ENOENT: $from")
        val fromParent = parentOf(from).let { if (isRoot(it)) tree.rootId else locate(it)!!.id }
        val toParent = ensureDir(parentOf(to))
        if (tree.list(toParent).any { it.name.equals(name, ignoreCase = true) }) {
            throw IOException("Target exists: $to")
        }
        dropTemp(from, tree.list(fromParent))
        forget(from)
        forget(to)
        val moved = try {
            tree.move(source.id, fromParent, toParent)
        } catch (e: Exception) {
            if (locate(from) != null && locate(to) == null) {
                copyThenDelete(source, toParent, name)
            } else {
                // The provider moved it, but could not describe the result.
                locate(to)?.takeIf { locate(from) == null } ?: throw e
            }
        }
        if (moved.name != name) {
            // Another file took the name in the meantime.
            tree.move(moved.id, toParent, fromParent)
            throw IOException("Provider moved to '${moved.name}' instead of '$name'")
        }
        ids[to] = moved.id
    }

    /** The name [path] is about to be free; see [delete] for why its temp file must go. */
    private fun dropTemp(path: String, siblings: Collection<Doc>) {
        val temp = hidden(path, TEMP_SUFFIX)
        siblings.firstOrNull { it.name == baseName(temp) }?.let { attempt { tree.delete(it.id) } }
        forget(temp)
    }

    private fun copyThenDelete(source: Doc, toParent: String, name: String): Doc {
        val tempName = ".$name$DOWNLOAD_SUFFIX"
        tree.list(toParent).firstOrNull { it.name == tempName }?.let { tree.delete(it.id) }
        var copy: Doc? = null
        try {
            val temp = tree.create(toParent, if (source.isDir) MIME_DIR else MIME_FILE, tempName)
            copy = temp
            fill(source, temp)
            if (!sameContent(source, temp)) throw IOException("Copy of '$name' is not identical")
            copy = renameExact(temp, name)
            tree.delete(source.id)
            return copy
        } catch (e: Exception) {
            // Keep the original. If it is gone after all, the copy is the only version.
            val originalIntact = try {
                copy != null && sameContent(source, copy)
            } catch (_: Exception) {
                false
            }
            if (originalIntact || copy?.name == tempName) {
                try {
                    copy?.let { tree.delete(it.id) }
                } catch (_: Exception) {
                    // A leftover copy; the original is still there.
                }
            }
            throw e
        }
    }

    /** Copies the content of [source] into the empty document [target]. */
    private fun fill(source: Doc, target: Doc) {
        if (!source.isDir) return tree.write(target.id, tree.read(source.id))
        for (child in tree.list(source.id)) {
            val copy = tree.create(target.id, if (child.isDir) MIME_DIR else MIME_FILE, child.name)
            fill(child, if (copy.name == child.name) copy else renameExact(copy, child.name))
        }
    }

    private fun sameContent(a: Doc, b: Doc): Boolean {
        if (a.isDir != b.isDir) return false
        if (!a.isDir) return tree.read(a.id).contentEquals(tree.read(b.id))
        val others = tree.list(b.id).associateBy { it.name }
        val docs = tree.list(a.id)
        return docs.size == others.size &&
            docs.all { doc -> others[doc.name]?.let { sameContent(doc, it) } ?: false }
    }

    // ── Recovery ─────────────────────────────────────────────────────────────

    /**
     * Puts back files whose replacement was interrupted and removes backups that are no
     * longer needed. Safe while the app is running.
     */
    fun restoreBackups() = synchronized(LOCK) {
        walkDirs { dir, docs -> repair(dir, docs, backupsOnly = true, emptyMap()) }
    }

    /**
     * Repairs everything an interrupted save can leave behind. Only call this while no
     * save is in progress, because leftover temp files are deleted.
     *
     * [legacyEtags] are the etags recorded by app versions that created pulled notes as
     * "Name.md.txt"; such a file is renamed back if its content matches.
     */
    fun recover(legacyEtags: Map<String, String> = emptyMap()) = synchronized(LOCK) {
        walkDirs { dir, docs -> repair(dir, docs, backupsOnly = false, legacyEtags) }
    }

    private fun repair(
        dir: String,
        docs: List<Doc>,
        backupsOnly: Boolean,
        legacyEtags: Map<String, String>,
    ) {
        val files = docs.filter { !it.isDir }
        val names = docs.mapTo(HashSet()) { it.name }
        // Folders pass through a backup name too when only the case of their name changes.
        val leftovers = docs.mapNotNull { doc -> leftoverOf(doc.name)?.let { it to doc } }
            .filter { (leftover, doc) -> !doc.isDir || leftover.kind == LeftoverKind.BACKUP }

        // Backups sort first: they are known to be complete, a temp file may not be.
        for ((leftover, doc) in leftovers.sortedBy { it.first.kind }) {
            if (backupsOnly && leftover.kind != LeftoverKind.BACKUP) continue
            attempt {
                val restorable = when (leftover.kind) {
                    LeftoverKind.BACKUP -> true
                    LeftoverKind.TEMP -> tree.read(doc.id).isNotEmpty()
                    LeftoverKind.DOWNLOAD -> false
                }
                if (leftover.target !in names && restorable) {
                    renameExact(doc, leftover.target)
                    names.add(leftover.target)
                } else if (!doc.isDir || tree.list(doc.id).isEmpty()) {
                    tree.delete(doc.id)
                }
                forget(join(dir, doc.name))
            }
        }

        for (doc in files) {
            if (!doc.name.endsWith(".md.txt")) continue
            val target = doc.name.removeSuffix(".txt")
            val etag = legacyEtags[join(dir, target)] ?: continue
            if (target in names) continue
            attempt {
                if (etagOf(tree.read(doc.id)) == etag) {
                    renameExact(doc, target)
                    forget(join(dir, doc.name))
                }
            }
        }
    }

    /** One file that cannot be repaired must not keep the vault from opening. */
    private inline fun attempt(block: () -> Unit) {
        try {
            block()
        } catch (_: Exception) {
            // Left in place for the next recovery.
        }
    }

    private enum class LeftoverKind { BACKUP, TEMP, DOWNLOAD }
    private class Leftover(val target: String, val kind: LeftoverKind)

    private fun leftoverOf(name: String): Leftover? {
        // Syncthing uses ".syncthing.<name>.tmp" for its own running transfers.
        if (!name.startsWith(".") || name.startsWith(".syncthing.")) return null
        fun strip(suffix: String) =
            if (name.endsWith(suffix)) name.substring(1).removeSuffix(suffix) else null
        strip(BACKUP_SUFFIX)?.let { return Leftover(it, LeftoverKind.BACKUP) }
        strip(DOWNLOAD_SUFFIX)?.let { return Leftover(it, LeftoverKind.DOWNLOAD) }
        // atomicWrite's temp name; older versions created it with an extra ".txt".
        (strip(".md.tmp") ?: strip(".md.tmp.txt"))?.let {
            return Leftover("$it.md", LeftoverKind.TEMP)
        }
        return null
    }

    // ── Lookup helpers (call with the lock held) ─────────────────────────────

    private fun walkDirs(visit: (String, List<Doc>) -> Unit) {
        fun go(dir: String, id: String) {
            val docs = synchronized(LOCK) { listInto(dir, id) }
            for (doc in docs) {
                if (doc.isDir && !doc.name.startsWith(".")) go(join(dir, doc.name), doc.id)
            }
            visit(dir, docs)
        }
        go("", tree.rootId)
    }

    private fun listInto(dir: String, id: String): List<Doc> {
        val docs = tree.list(id)
        // Drop children that disappeared since the last listing.
        val present = docs.mapTo(HashSet()) { join(dir, it.name) }
        ids.keys.filter { !isRoot(it) && parentOf(it) == dir && it !in present }.forEach(::forget)
        for (doc in docs) ids[join(dir, doc.name)] = doc.id
        return docs
    }

    /** Looks the path up in fresh listings, ignoring cached ids. */
    private fun locate(path: String): Doc? {
        var id = tree.rootId
        var dir = ""
        var doc: Doc? = null
        for (segment in path.split('/')) {
            if (doc != null && !doc.isDir) return null
            doc = listInto(dir, id).firstOrNull { it.name == segment } ?: return null
            id = doc.id
            dir = join(dir, segment)
        }
        return doc
    }

    private fun freshEtag(path: String): String? = locate(path)?.let { etagOf(tree.read(it.id)) }

    private fun ensureDir(path: String): String {
        if (isRoot(path)) return tree.rootId
        locate(path)?.let {
            if (!it.isDir) throw IOException("Not a folder: $path")
            return it.id
        }
        return createExact(ensureDir(parentOf(path)), MIME_DIR, path)
    }

    private fun createFile(path: String): String =
        createExact(ensureDir(parentOf(path)), MIME_FILE, path)

    /** Creates a document and makes sure the provider used exactly the requested name. */
    private fun createExact(parentId: String, mimeType: String, path: String): String {
        val name = baseName(path)
        val doc = tree.create(parentId, mimeType, name)
        val id = if (doc.name == name) {
            doc.id
        } else {
            try {
                renameExact(doc, name).id
            } catch (e: Exception) {
                // The document is still empty and has its original id again.
                tree.delete(doc.id)
                throw e
            }
        }
        ids[path] = id
        return id
    }

    /** Renames and undoes it if the provider picked another name, e.g. "Note (1).md". */
    private fun renameExact(doc: Doc, name: String): Doc {
        val renamed = tree.rename(doc.id, name)
        if (renamed.name == name) return renamed
        tree.rename(renamed.id, doc.name)
        throw IOException("Provider renamed to '${renamed.name}' instead of '$name'")
    }

    private fun forget(path: String) {
        ids.keys.removeAll { it == path || it.startsWith("$path/") }
    }
}
