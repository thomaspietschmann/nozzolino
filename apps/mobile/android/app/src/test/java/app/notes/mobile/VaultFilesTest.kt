package app.notes.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class VaultFilesTest {
    private val tree = FakeDocTree()
    private val files = VaultFiles(tree)

    private fun String.etag() = etagOf(toByteArray())

    @Test
    fun newNotesKeepTheirExactName() {
        tree.onCall = { op, _ -> assertFalse("the provider changed the name", op == "rename") }
        files.write("sub/Note.md", "a".toByteArray())
        assertEquals(setOf("sub/Note.md"), tree.files())
    }

    @Test
    fun replacedCopiesKeepTheirExactName() {
        assertTrue(files.replaceIf("Note.md", null, "a".toByteArray()))
        assertEquals(setOf("Note.md"), tree.files())
    }

    @Test
    fun creationFailsRatherThanUsingAnotherName() {
        // Shared storage ignores case, so the provider picks "Note (1).md".
        tree.put("note.md", "x")
        assertThrows(IOException::class.java) { files.write("Note.md", "a".toByteArray()) }
        assertEquals(setOf("note.md"), tree.files())
    }

    @Test
    fun renameCanChangeOnlyTheCase() {
        tree.put("note.md", "x")
        files.rename("note.md", "Note.md")
        assertEquals(setOf("Note.md"), tree.files())
    }

    @Test
    fun renameOntoANameTakenInAnotherCaseChangesNothing() {
        tree.put("a.md", "a")
        tree.put("note.md", "x")
        assertThrows(IOException::class.java) { files.rename("a.md", "Note.md") }
        assertEquals(setOf("a.md", "note.md"), tree.files())
    }

    @Test
    fun renameReplacesTheTargetAndLeavesNothingBehind() {
        tree.put("Note.md", "old")
        tree.put(".Note.md.tmp", "new")
        files.rename(".Note.md.tmp", "Note.md")
        assertEquals("new", tree.text("Note.md"))
        assertEquals(setOf("Note.md"), tree.files())
    }

    @Test
    fun failedRenameKeepsTheOldNote() {
        tree.put("Note.md", "old")
        tree.put(".Note.md.tmp", "new")
        tree.onCall = { op, id ->
            if (op == "rename" && id == ".Note.md.tmp") throw IOException("boom")
        }
        assertThrows(IOException::class.java) { files.rename(".Note.md.tmp", "Note.md") }
        assertEquals("old", tree.text("Note.md"))
        assertEquals("old", files.read("Note.md")!!.toString(Charsets.UTF_8))
    }

    @Test
    fun thereIsACompleteCopyAtEveryStepOfASave() {
        tree.put("Note.md", "old")
        tree.put(".Note.md.tmp", "new")
        tree.onCall = { _, _ ->
            assertTrue(tree.files().any { it != ".Note.md.tmp" && tree.text(it) in setOf("old", "new") })
        }
        files.rename(".Note.md.tmp", "Note.md")
    }

    @Test
    fun renameAcrossFoldersIsRejected() {
        tree.put("a/Note.md", "x")
        assertThrows(IOException::class.java) { files.rename("a/Note.md", "b/Note.md") }
        assertEquals(setOf("a/Note.md"), tree.files())
    }

    private fun withoutMoveSupport(alsoFailing: (String, String) -> Boolean = { _, _ -> false }) {
        tree.onCall = { op, id ->
            if (op == "move") throw UnsupportedOperationException()
            if (alsoFailing(op, id)) throw IOException("boom")
        }
    }

    @Test
    fun moveKeepsTheNameAndCreatesTheFolder() {
        for (supported in listOf(true, false)) {
            if (!supported) withoutMoveSupport()
            tree.put("a/Note.md", "x")
            tree.put("a/Note/sub/1.png", "one")
            files.read("a/Note.md")
            files.move("a/Note.md", "b/c/Note.md")
            files.move("a/Note", "b/c/Note")
            assertEquals(setOf("b/c/Note.md", "b/c/Note/sub/1.png"), tree.files())
            assertEquals("x", files.read("b/c/Note.md")!!.toString(Charsets.UTF_8))
            assertNull(files.read("a/Note.md"))
            files.move("b/c/Note.md", "Note.md")
            assertEquals("x", tree.text("Note.md"))
            tree.remove("b")
            tree.remove("Note.md")
        }
    }

    @Test
    fun moveNeverReplacesAnything() {
        tree.put("Note.md", "mine")
        tree.put("work/note.md", "other")
        tree.put("Dir/1.png", "one")
        assertThrows(IOException::class.java) { files.move("Note.md", "work/Note.md") }
        assertThrows(IOException::class.java) { files.move("Dir", "Dir/sub/Dir") }
        assertThrows(IOException::class.java) { files.move("gone.md", "work/gone.md") }
        assertEquals(setOf("Note.md", "work/note.md", "Dir/1.png"), tree.files())
        assertEquals("other", tree.text("work/note.md"))
    }

    @Test
    fun aMoveThatFailsHalfwayKeepsTheOriginal() {
        for (failing in listOf("write", "rename", "delete")) {
            tree.put("Dir/1.png", "one")
            tree.put("Dir/2.png", "two")
            var failed = false
            withoutMoveSupport { op, _ -> (op == failing && !failed).also { if (it) failed = true } }
            assertThrows(IOException::class.java) { files.move("Dir", "b/Dir") }
            assertEquals(failing, setOf("Dir/1.png", "Dir/2.png"), tree.files())
        }
    }

    @Test
    fun inspectCountsNotesWithoutReadingThem() {
        tree.onCall = { op, _ -> assertEquals("list", op) }
        assertEquals(FolderOverview(0, isEmpty = true, complete = true), files.inspect())
        tree.put("A.md", "a")
        tree.put("sub/B.md", "b")
        tree.put("sub/B.sync-conflict-20240101-120000-AAAAAAA.md", "b")
        tree.put(".trash/C.md", "c")
        tree.put("x.pdf", "")
        assertEquals(FolderOverview(2, isEmpty = false, complete = true), files.inspect())
        assertFalse(files.inspect(timeLimitMs = 0).complete)
    }

    @Test
    fun renamedFolderTakesItsContentsAlong() {
        tree.put("Old/1.png", "one")
        tree.put("Old/sub/2.png", "two")
        files.read("Old/1.png")
        files.rename("Old", "New")
        assertEquals(setOf("New/1.png", "New/sub/2.png"), tree.files())
        assertFalse(files.exists("Old/1.png"))
        assertEquals("one", files.read("New/1.png")!!.toString(Charsets.UTF_8))
        files.rename("New", "new")
        assertEquals(setOf("new/1.png", "new/sub/2.png"), tree.files())
    }

    @Test
    fun renameNeverReplacesAFolderWithContents() {
        tree.put("Old/1.png", "one")
        tree.put("New/2.png", "two")
        tree.put("Note.md", "n")
        assertThrows(IOException::class.java) { files.rename("Old", "New") }
        assertThrows(IOException::class.java) { files.rename("Note.md", "New") }
        assertEquals(setOf("Old/1.png", "New/2.png", "Note.md"), tree.files())
    }

    @Test
    fun recoverRestoresAnInterruptedFolderRename() {
        tree.put(".New.notes-bak/1.png", "one")
        files.recover()
        assertEquals(setOf("New/1.png"), tree.files())
    }

    @Test
    fun recoverRestoresInterruptedSaves() {
        tree.put("sub/.A.md.notes-bak", "old A")
        tree.put("sub/.A.md.tmp", "possibly truncated")
        tree.put(".B.md.tmp", "B from an old version")
        tree.put(".C.md.tmp.txt", "C from an old version")
        tree.put(".D.md.tmp", "")
        files.recover()
        assertEquals(setOf("sub/A.md", "B.md", "C.md"), tree.files())
        assertEquals("old A", tree.text("sub/A.md"))
    }

    @Test
    fun recoverRemovesStaleLeftoversButNotForeignFiles() {
        tree.put("A.md", "current")
        tree.put(".A.md.tmp", "stale")
        tree.put(".A.md.notes-bak", "stale")
        tree.put(".img.png.notes-tmp", "partial download")
        tree.put(".syncthing.B.md.tmp", "running transfer")
        tree.put(".other.tmp", "not ours")
        files.recover()
        assertEquals(setOf("A.md", ".syncthing.B.md.tmp", ".other.tmp"), tree.files())
        assertEquals("current", tree.text("A.md"))
    }

    @Test
    fun recoverRenamesOnlyNotesThatWerePulledUnderTheWrongName() {
        tree.put("Pulled.md.txt", "pulled")
        tree.put("Mine.md.txt", "written by the user")
        files.recover(mapOf("Pulled.md" to "pulled".etag(), "Mine.md" to "other".etag()))
        assertEquals(setOf("Pulled.md", "Mine.md.txt"), tree.files())
    }

    @Test
    fun oneBrokenLeftoverDoesNotStopRecovery() {
        tree.put(".A.md.tmp", "a")
        tree.put(".B.md.tmp", "b")
        tree.onCall = { op, id -> if (op == "read" && id == ".A.md.tmp") throw IOException("boom") }
        files.recover()
        assertEquals("b", tree.text("B.md"))
    }

    @Test
    fun restoreBackupsLeavesTempFilesOfRunningSavesAlone() {
        tree.put("A.md", "a")
        tree.put(".A.md.tmp", "being saved")
        tree.put(".New.md.tmp", "being created")
        tree.put(".B.md.notes-bak", "b")
        files.restoreBackups()
        assertEquals(setOf("A.md", ".A.md.tmp", ".New.md.tmp", "B.md"), tree.files())
    }

    @Test
    fun leftoverTempFilesDoNotReviveNotesThatAreGone() {
        for (name in listOf("Deleted", "Synced", "Renamed", "Moved")) {
            tree.put("$name.md", "new")
            tree.put(".$name.md.tmp", "old")
        }
        files.delete("Deleted.md")
        files.deleteIf("Synced.md", "new".etag())
        files.rename("Renamed.md", "Other.md")
        files.move("Moved.md", "sub/Moved.md")
        files.recover()
        assertEquals(setOf("Other.md", "sub/Moved.md"), tree.files())
    }

    @Test
    fun leftoverBackupsDoNotReviveDeletedNotes() {
        tree.put("A.md", "current")
        tree.put(".A.md.notes-bak", "old")
        files.restoreBackups()
        assertEquals(setOf("A.md"), tree.files())

        tree.put(".A.md.notes-bak", "old")
        files.delete("A.md")
        files.restoreBackups()
        assertEquals(emptySet<String>(), tree.files())
    }

    @Test
    fun replaceIfOnlyWritesOverTheExpectedContent() {
        tree.put("A.md", "edited")
        assertFalse(files.replaceIf("A.md", "synced".etag(), "server".toByteArray()))
        assertFalse(files.replaceIf("A.md", null, "server".toByteArray()))
        assertEquals("edited", tree.text("A.md"))
        assertTrue(files.replaceIf("A.md", "edited".etag(), "server".toByteArray()))
        assertTrue(files.replaceIf("new/B.md", null, "b".toByteArray()))
        assertEquals("server", tree.text("A.md"))
        assertEquals(setOf("A.md", "new/B.md"), tree.files())
    }

    @Test
    fun interruptedDownloadLeavesTheOldFile() {
        tree.put("A.md", "old")
        tree.onCall = { op, _ -> if (op == "write") throw IOException("disk full") }
        assertThrows(IOException::class.java) {
            files.replaceIf("A.md", "old".etag(), "server".toByteArray())
        }
        assertEquals("old", tree.text("A.md"))
        assertEquals(setOf("A.md"), tree.files())
    }

    @Test
    fun deleteIfKeepsEditedFiles() {
        tree.put("A.md", "edited")
        assertFalse(files.deleteIf("A.md", "synced".etag()))
        assertTrue(files.deleteIf("A.md", "edited".etag()))
        assertNull(tree.text("A.md"))
    }

    @Test
    fun listingErrorsAreNotAnEmptyFolder() {
        tree.put("sub/A.md", "a")
        tree.onCall = { op, id -> if (op == "list" && id == "sub") throw IOException("revoked") }
        assertThrows(IOException::class.java) { files.list("sub") }
        assertThrows(IOException::class.java) { files.walk { true } }
        assertThrows(IOException::class.java) { files.list("missing") }
    }

    @Test
    fun externallyRemovedFilesAreNoticed() {
        tree.put("A.md", "a")
        files.list("")
        tree.remove("A.md")
        assertFalse(files.exists("A.md"))
        assertNull(files.read("A.md"))
        files.write("A.md", "again".toByteArray())
        assertEquals("again", tree.text("A.md"))
    }
}
