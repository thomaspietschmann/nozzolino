package app.notes.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

private fun String.etag() = etagOf(toByteArray())

class SyncPassTest {
    private val tree = FakeDocTree()
    private val server = FakeServer()
    private val known = HashMap<String, String>()
    private var active = true

    private class FakeServer : ServerApi {
        val files = sortedMapOf<String, String>()
        val calls = ArrayList<String>()
        var onCall: (String) -> Unit = {}

        private fun record(call: String) {
            calls.add(call)
            onCall(call)
        }

        override fun list(): Map<String, String> {
            onCall("LIST")
            return files.mapValues { it.value.etag() }
        }

        /** What a proxy answers instead of the file, with its etag header. */
        var hijacked: Download? = null

        override fun get(path: String): Download? {
            record("GET $path")
            return hijacked ?: files[path]?.let { Download(it.toByteArray(), it.etag()) }
        }

        override fun put(path: String, bytes: ByteArray, ifMatch: String?): Boolean {
            record("PUT $path")
            if (files[path]?.etag() != ifMatch) return false
            files[path] = bytes.toString(Charsets.UTF_8)
            return true
        }

        override fun delete(path: String, ifMatch: String): Boolean {
            record("DELETE $path")
            if (files[path] != null && files[path]?.etag() != ifMatch) return false
            files.remove(path)
            return true
        }
    }

    private fun synced(path: String, content: String) {
        tree.put(path, content)
        server.files[path] = content
        known[path] = content.etag()
    }

    private fun run() = SyncPass(VaultFiles(tree), server, known, { active }).run()

    @Test
    fun syncsNestedNotesAndAttachmentsButNoScratchFiles() {
        tree.put("a/b.md", "nested")
        tree.put("Note/img.png", "image")
        tree.put("X.sync-conflict-20260101-120000-LOCAL.md", "copy")
        tree.put(".x.md.tmp", "temp")
        server.files["c/d.md"] = "remote"
        server.files["y.tmp"] = "temp"
        server.files[".hidden/z.md"] = "hidden"

        assertEquals(PassResult.Done(emptyList(), emptyList()), run())
        assertEquals("nested", server.files["a/b.md"])
        assertEquals("image", server.files["Note/img.png"])
        assertEquals("remote", tree.text("c/d.md"))
        assertEquals(5, server.files.size)
        assertEquals(5, tree.files().size)
        assertEquals(setOf("a/b.md", "Note/img.png", "c/d.md"), known.keys)
    }

    @Test
    fun unknownDifferingFileIsLeftForTheForegroundEngine() {
        tree.put("A.md", "local")
        server.files["A.md"] = "server"
        assertEquals(PassResult.Done(listOf("A.md"), emptyList()), run())
        assertEquals("local", tree.text("A.md"))
        assertEquals("server", server.files["A.md"])
        assertNull(known["A.md"])
    }

    @Test
    fun updatesInBothDirections() {
        synced("A.md", "1")
        synced("B.md", "1")
        tree.put("A.md", "2")
        server.files["B.md"] = "2"
        run()
        assertEquals("2", server.files["A.md"])
        assertEquals("2", tree.text("B.md"))
        assertEquals("2".etag(), known["A.md"])
        assertEquals("2".etag(), known["B.md"])
    }

    @Test
    fun deletesArePropagatedAndForgotten() {
        for (name in listOf("A", "B", "C", "D")) synced("$name.md", name)
        tree.remove("A.md")
        server.files.remove("B.md")
        tree.remove("C.md")
        server.files.remove("C.md")
        run()
        assertEquals(setOf("D.md"), server.files.keys)
        assertEquals(setOf("D.md"), tree.files())
        assertEquals(setOf("D.md"), known.keys)
    }

    @Test
    fun editsBeatDeletes() {
        synced("A.md", "1")
        synced("B.md", "1")
        tree.remove("A.md")
        server.files["A.md"] = "2"
        server.files.remove("B.md")
        tree.put("B.md", "2")
        run()
        assertEquals("2", tree.text("A.md"))
        assertEquals("2", server.files["B.md"])
    }

    @Test
    fun remoteDeleteRejectedByTheServerKeepsTheEtag() {
        synced("A.md", "1")
        synced("B.md", "1")
        tree.remove("A.md")
        server.onCall = { if (it == "DELETE A.md") server.files["A.md"] = "edited meanwhile" }
        assertEquals(PassResult.Done(listOf("A.md"), emptyList()), run())
        assertEquals("edited meanwhile", server.files["A.md"])
        run()
        assertEquals("edited meanwhile", tree.text("A.md"))
    }

    @Test
    fun emptySideDeletesNothing() {
        synced("A.md", "1")
        synced("B.md", "1")
        val content = server.files.toMap()
        server.files.clear()
        assertEquals(PassResult.Held(2), run())
        assertEquals(setOf("A.md", "B.md"), tree.files())

        server.files.putAll(content)
        tree.remove("A.md")
        tree.remove("B.md")
        assertEquals(PassResult.Held(2), run())
        assertEquals(content, server.files)
        assertEquals(2, known.size)
    }

    @Test
    fun massDeleteChangesNothingAtAll() {
        for (i in 1..10) synced("$i.md", "$i")
        for (i in 1..7) tree.remove("$i.md")
        tree.put("New.md", "new")
        assertEquals(PassResult.Held(7), run())
        assertEquals(10, server.files.size)
        assertEquals(emptyList<String>(), server.calls)
    }

    @Test
    fun movedNotesAreNoMassDeletion() {
        for (i in 1..8) synced("$i.md", "$i")
        // Six moved on the phone; one of them also got rewritten links.
        for (i in 1..6) tree.remove("$i.md")
        for (i in 1..5) tree.put("sub/$i.md", "$i")
        tree.put("sub/6.md", "rewritten")
        assertEquals(PassResult.Done(emptyList(), emptyList()), run())
        assertEquals((1..6).map { "sub/$it.md" }.toSet() + setOf("7.md", "8.md"), server.files.keys)

        // And back again on the server side.
        for (i in 1..6) server.files["$i.md"] = server.files.remove("sub/$i.md")!!
        assertEquals(PassResult.Done(emptyList(), emptyList()), run())
        assertEquals((1..8).map { "$it.md" }.toSet(), tree.files())
    }

    @Test
    fun onlyFilesThatAreReallyGoneCount() {
        for (i in 1..10) synced("$i.md", "$i")
        for (i in 1..8) tree.remove("$i.md")
        for (i in 1..2) tree.put("sub/$i.md", "$i")
        assertEquals(PassResult.Held(6), run())
        assertEquals(10, server.files.size)
    }

    @Test
    fun failedListingsAbortBeforeAnyChange() {
        synced("sub/A.md", "1")
        synced("B.md", "1")
        tree.onCall = { op, id -> if (op == "list" && id == "sub") throw IOException("revoked") }
        assertThrows(IOException::class.java) { run() }
        tree.onCall = { _, _ -> }
        server.onCall = { if (it == "LIST") throw IOException("offline") }
        assertThrows(IOException::class.java) { run() }
        assertEquals(2, server.files.size)
        assertEquals(2, tree.files().size)
    }

    @Test
    fun aDownloadThatDoesNotMatchItsEtagIsNotWritten() {
        synced("A.md", "1")
        server.files["A.md"] = "2"
        val page = "<html>login</html>".toByteArray()
        for (etag in listOf(null, "2".etag(), "\"other\"")) {
            server.hijacked = Download(page, etag)
            assertEquals(PassResult.Done(emptyList(), listOf("A.md")), run())
            assertEquals("1", tree.text("A.md"))
            assertEquals("1".etag(), known["A.md"])
        }
        // Without the header, the listing vouches for the content.
        server.hijacked = Download("2".toByteArray(), null)
        assertEquals(PassResult.Done(emptyList(), emptyList()), run())
        assertEquals("2", tree.text("A.md"))
    }

    @Test
    fun oneFailingFileDoesNotStopTheOthers() {
        for (name in listOf("A", "B", "C")) server.files["$name.md"] = name
        synced("Z.md", "1")
        server.files["Z.md"] = "2"
        server.onCall = { if (it == "GET A.md") throw IOException("500") }
        tree.onCall = { op, id -> if (op == "read" && id == "Z.md") throw IOException("unreadable") }
        assertEquals(PassResult.Done(emptyList(), listOf("Z.md", "A.md")), run())
        assertEquals("B", tree.text("B.md"))
        assertEquals("C", tree.text("C.md"))
        assertEquals("1", tree.text("Z.md"))
        assertEquals("2", server.files["Z.md"])
    }

    @Test
    fun aFileTooLargeForMemoryDoesNotStopTheOthers() {
        tree.put("A.mp4", "huge")
        tree.put("B.md", "new")
        tree.onCall = { op, id -> if (op == "read" && id == "A.mp4") throw OutOfMemoryError() }
        assertEquals(PassResult.Done(emptyList(), listOf("A.mp4")), run())
        assertEquals("new", server.files["B.md"])
    }

    @Test
    fun noteCreatedOnTheServerMeanwhileIsNotOverwritten() {
        tree.put("A.md", "mine")
        server.onCall = { if (it == "PUT A.md") server.files["A.md"] = "theirs" }
        assertEquals(PassResult.Done(listOf("A.md"), emptyList()), run())
        assertEquals("theirs", server.files["A.md"])
        assertNull(known["A.md"])
    }

    @Test
    fun entriesGoneOnBothSidesDoNotHideAMassDelete() {
        for (i in 1..7) synced("$i.md", "$i")
        for (i in 1..4) tree.remove("$i.md")
        for (i in 8..20) known["$i.md"] = "old"
        assertEquals(PassResult.Held(4), run())
        assertEquals(7, server.files.size)
    }

    @Test
    fun fileSavedDuringTheDownloadIsNotOverwritten() {
        synced("A.md", "1")
        server.files["A.md"] = "2"
        server.onCall = { if (it == "GET A.md") tree.put("A.md", "typed meanwhile") }
        assertEquals(PassResult.Done(listOf("A.md"), emptyList()), run())
        assertEquals("typed meanwhile", tree.text("A.md"))
        assertEquals("1".etag(), known["A.md"])
    }

    @Test
    fun returningToTheForegroundStopsBeforeTheNextWrite() {
        synced("A.md", "1")
        server.files["A.md"] = "2"
        tree.put("B.md", "new")
        server.onCall = { if (it.startsWith("GET") || it.startsWith("PUT")) active = false }
        assertEquals(PassResult.Cancelled, run())
        assertEquals("1", tree.text("A.md"))
        assertEquals(1, server.calls.size)
    }

    @Test
    fun interruptedSaveIsRestoredInsteadOfDeletedOnTheServer() {
        synced("A.md", "1")
        synced("B.md", "1")
        tree.remove("A.md")
        tree.put(".A.md.notes-bak", "1")
        run()
        assertEquals("1", tree.text("A.md"))
        assertEquals("1", server.files["A.md"])
    }
}
