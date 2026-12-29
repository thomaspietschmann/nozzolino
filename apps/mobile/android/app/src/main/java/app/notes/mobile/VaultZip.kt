package app.notes.mobile

import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Writes all notes and attachments with their folders into a zip, one file at a time.
 * Leaves out hidden and temporary files, like the desktop export. [archiveId] is the
 * document being written, which may lie in the vault itself. Throws if a file cannot be
 * read: an incomplete export must not look like a complete one.
 */
fun exportVault(files: VaultFiles, out: OutputStream, archiveId: String? = null) {
    val paths = files.walk { path ->
        val name = VaultFiles.baseName(path)
        !name.startsWith(".") && !name.endsWith(".tmp")
    }
    ZipOutputStream(out).use { zip ->
        for (path in paths.sorted()) {
            if (archiveId != null && path.endsWith(".zip") && files.stat(path)?.id == archiveId) {
                continue
            }
            val bytes = files.read(path) ?: continue // deleted since the listing
            zip.putNextEntry(ZipEntry(path))
            zip.write(bytes)
            zip.closeEntry()
        }
    }
}
