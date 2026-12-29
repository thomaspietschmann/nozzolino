package app.notes.mobile

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.zip.ZipInputStream

class VaultZipTest {
    private val tree = FakeDocTree()
    private val files = VaultFiles(tree)

    private fun export(archiveId: String? = null): Map<String, ByteArray> {
        val out = ByteArrayOutputStream()
        exportVault(files, out, archiveId)
        val entries = LinkedHashMap<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(out.toByteArray())).use { zip ->
            while (true) entries[(zip.nextEntry ?: break).name] = zip.readBytes()
        }
        return entries
    }

    @Test
    fun containsNotesAndAttachmentsWithTheirFolders() {
        val image = ByteArray(300) { it.toByte() }
        tree.put("Übersicht.md", "# Grüße")
        tree.put("projects/deep/Plan.md", "plan")
        files.write("projects/deep/Plan/pic.png", image)
        val zip = export()
        assertEquals(
            listOf("projects/deep/Plan.md", "projects/deep/Plan/pic.png", "Übersicht.md"),
            zip.keys.toList(),
        )
        assertEquals("# Grüße", zip["Übersicht.md"]!!.toString(Charsets.UTF_8))
        assertArrayEquals(image, zip["projects/deep/Plan/pic.png"])
    }

    @Test
    fun leavesOutHiddenAndTemporaryFilesAndTheArchiveItself() {
        tree.put("a.md", "a")
        tree.put(".stfolder/x", "x")
        tree.put(".hidden.md", "x")
        tree.put("a.md.tmp", "x")
        tree.put("old.zip", "earlier export")
        tree.put("vault.zip", "being written")
        assertEquals(setOf("a.md", "old.zip"), export(archiveId = "vault.zip").keys)
    }

    @Test
    fun failsRatherThanLeavingOutAnUnreadableFile() {
        tree.put("a.md", "a")
        tree.put("b.md", "b")
        tree.onCall = { op, id -> if (op == "read" && id == "b.md") throw IOException("EIO") }
        assertThrows(IOException::class.java) { export() }
    }
}
