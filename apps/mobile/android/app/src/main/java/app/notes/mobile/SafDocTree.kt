package app.notes.mobile

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.IOException

/** [DocTree] backed by the Storage Access Framework. */
class SafDocTree(private val resolver: ContentResolver, private val treeUri: Uri) : DocTree {

    private companion object {
        val PROJECTION = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_LAST_MODIFIED,
        )
    }

    override val rootId: String = DocumentsContract.getTreeDocumentId(treeUri)

    fun uriOf(id: String): Uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, id)

    private fun query(uri: Uri): List<Doc> {
        // A null cursor means the provider failed. It must not look like an empty folder:
        // the sync engines would read that as "every file was deleted".
        val cursor = resolver.query(uri, PROJECTION, null, null, null)
            ?: throw IOException("Storage provider returned no listing")
        return cursor.use {
            val extras = it.extras
            if (extras != null && (extras.getBoolean(DocumentsContract.EXTRA_LOADING) ||
                    extras.getString(DocumentsContract.EXTRA_ERROR) != null)
            ) {
                throw IOException("Storage provider returned an incomplete listing")
            }
            val idIdx = it.getColumnIndexOrThrow(Document.COLUMN_DOCUMENT_ID)
            val nameIdx = it.getColumnIndexOrThrow(Document.COLUMN_DISPLAY_NAME)
            val mimeIdx = it.getColumnIndexOrThrow(Document.COLUMN_MIME_TYPE)
            val mtimeIdx = it.getColumnIndex(Document.COLUMN_LAST_MODIFIED)
            val out = ArrayList<Doc>(it.count)
            while (it.moveToNext()) {
                val name = it.getString(nameIdx) ?: continue
                val mtime = if (mtimeIdx < 0 || it.isNull(mtimeIdx)) 0L else it.getLong(mtimeIdx)
                out.add(
                    Doc(it.getString(idIdx), name, it.getString(mimeIdx) == Document.MIME_TYPE_DIR, mtime),
                )
            }
            out
        }
    }

    override fun stat(id: String): Doc? =
        try {
            query(uriOf(id)).firstOrNull()
        } catch (_: IOException) {
            null
        }

    private fun describe(uri: Uri?): Doc =
        uri?.let { stat(DocumentsContract.getDocumentId(it)) }
            ?: throw IOException("Storage provider did not return the document")

    override fun list(parentId: String): List<Doc> =
        query(DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId))

    override fun create(parentId: String, mimeType: String, name: String): Doc =
        describe(DocumentsContract.createDocument(resolver, uriOf(parentId), mimeType, name))

    override fun rename(id: String, name: String): Doc =
        describe(DocumentsContract.renameDocument(resolver, uriOf(id), name))

    override fun move(id: String, fromParentId: String, toParentId: String): Doc =
        describe(DocumentsContract.moveDocument(resolver, uriOf(id), uriOf(fromParentId), uriOf(toParentId)))

    override fun delete(id: String) {
        if (!DocumentsContract.deleteDocument(resolver, uriOf(id))) throw IOException("Delete failed")
    }

    override fun read(id: String): ByteArray =
        resolver.openInputStream(uriOf(id))?.use { it.readBytes() }
            ?: throw IOException("Cannot open input stream")

    override fun write(id: String, bytes: ByteArray) {
        resolver.openOutputStream(uriOf(id), "wt")?.use { it.write(bytes) }
            ?: throw IOException("Cannot open output stream")
    }
}
