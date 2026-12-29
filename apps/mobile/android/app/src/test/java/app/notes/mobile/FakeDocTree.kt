package app.notes.mobile

import java.io.FileNotFoundException
import java.io.IOException

/**
 * In-memory tree with the naming rules of Android's ExternalStorageProvider: path-based
 * ids, an extension added for "text/plain", case-insensitive name collisions and no
 * overwriting on create or rename.
 */
class FakeDocTree : DocTree {
    private class Node(val bytes: ByteArray?, val isDir: Boolean = bytes == null)

    private val nodes = sortedMapOf<String, Node>("" to Node(null))
    override val rootId = ""

    /** Called before each operation with its name and document id; may throw. */
    var onCall: (String, String) -> Unit = { _, _ -> }

    fun put(path: String, content: String) {
        VaultFiles.parentOf(path).takeIf { it.isNotEmpty() }?.let(::putDir)
        nodes[path] = Node(content.toByteArray())
    }

    private fun putDir(path: String) {
        VaultFiles.parentOf(path).takeIf { it.isNotEmpty() }?.let(::putDir)
        nodes[path] = Node(null)
    }

    fun remove(path: String) {
        nodes.keys.removeAll { it == path || it.startsWith("$path/") }
    }

    fun text(path: String): String? = nodes[path]?.bytes?.toString(Charsets.UTF_8)
    fun files(): Set<String> = nodes.filterValues { !it.isDir }.keys.toSet()

    private fun node(id: String) = nodes[id] ?: throw FileNotFoundException(id)
    private fun doc(id: String) = Doc(id, VaultFiles.baseName(id), node(id).isDir)

    override fun list(parentId: String): List<Doc> {
        onCall("list", parentId)
        node(parentId)
        return nodes.keys.filter { it.isNotEmpty() && VaultFiles.parentOf(it) == parentId }.map(::doc)
    }

    override fun stat(id: String): Doc? =
        if (id in nodes) doc(id) else throw IllegalArgumentException("Failed to determine if $id is child")

    private fun freeId(parent: String, name: String): String {
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        return generateSequence(0) { it + 1 }
            .map { if (it == 0) name else "${name.substring(0, dot)} ($it)${name.substring(dot)}" }
            .map { VaultFiles.join(parent, it) }
            .first { id -> nodes.keys.none { it.equals(id, ignoreCase = true) } }
    }

    override fun create(parentId: String, mimeType: String, name: String): Doc {
        onCall("create", VaultFiles.join(parentId, name))
        val isDir = mimeType == VaultFiles.MIME_DIR
        val actual = if (mimeType == "text/plain" && !name.endsWith(".txt")) "$name.txt" else name
        val id = freeId(parentId, actual)
        nodes[id] = Node(if (isDir) null else ByteArray(0))
        return doc(id)
    }

    override fun rename(id: String, name: String): Doc {
        onCall("rename", id)
        node(id)
        val newId = freeId(VaultFiles.parentOf(id), name)
        for (key in nodes.keys.filter { it == id || it.startsWith("$id/") }) {
            nodes[newId + key.substring(id.length)] = nodes.remove(key)!!
        }
        return doc(newId)
    }

    override fun move(id: String, fromParentId: String, toParentId: String): Doc {
        onCall("move", id)
        node(id)
        val newId = freeId(toParentId, VaultFiles.baseName(id))
        for (key in nodes.keys.filter { it == id || it.startsWith("$id/") }) {
            nodes[newId + key.substring(id.length)] = nodes.remove(key)!!
        }
        return doc(newId)
    }

    override fun delete(id: String) {
        onCall("delete", id)
        node(id)
        remove(id)
    }

    override fun read(id: String): ByteArray {
        onCall("read", id)
        return node(id).bytes ?: throw IOException("is a folder: $id")
    }

    override fun write(id: String, bytes: ByteArray) {
        onCall("write", id)
        if (node(id).isDir) throw IOException("is a folder: $id")
        nodes[id] = Node(bytes)
    }
}
