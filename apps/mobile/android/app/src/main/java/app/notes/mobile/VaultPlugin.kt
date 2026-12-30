package app.notes.mobile

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import kotlin.concurrent.thread

/**
 * Native Capacitor plugin exposing the 9-method VaultFS interface over Android SAF
 * (Storage Access Framework), plus lifecycle helpers for folder picking and URI persistence.
 *
 * All paths are vault-relative POSIX strings (forward slashes, no leading slash).
 * The file logic lives in [VaultFiles].
 */
@CapacitorPlugin(name = "VaultPlugin")
class VaultPlugin : Plugin() {

    companion object {
        private const val PREFS_NAME = "vault"
        private const val PREF_KEY = "vault_tree_uri"
        /** Far more than any note has. */
        private const val MAX_OPENED_BYTES = 10 * 1024 * 1024
    }

    /** The open vault (set by setRoot). */
    private var files: VaultFiles? = null
    private var tree: SafDocTree? = null

    private fun vault(): VaultFiles = files ?: throw IllegalStateException("No vault folder open")

    private fun open(uri: Uri): VaultFiles =
        SafDocTree(context.contentResolver, uri).let { opened ->
            tree = opened
            VaultFiles(opened).also { files = it }
        }

    // ── Lifecycle ──────────────────────────────────────────────────────────────

    /**
     * Launch the SAF folder picker. Keeps access to the chosen folder, but the open vault
     * stays active until [setRoot]: its notes must not be saved into another folder.
     */
    @PluginMethod
    fun pickFolder(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
        }
        startActivityForResult(call, intent, "pickFolderResult")
    }

    @ActivityCallback
    @Suppress("unused")
    private fun pickFolderResult(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK) {
            call.reject("Folder picker cancelled")
            return
        }
        val uri = result.data?.data ?: run { call.reject("No URI returned"); return }
        context.contentResolver.takePersistableUriPermission(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        )
        call.resolve(JSObject().put("uri", uri.toString()))
    }

    /** Count the notes of a picked folder without opening it as the vault. */
    @PluginMethod
    fun inspectFolder(call: PluginCall) = withPath(call, "uri") { uri ->
        val overview = VaultFiles(SafDocTree(context.contentResolver, Uri.parse(uri))).inspect()
        JSObject()
            .put("noteCount", overview.noteCount)
            .put("isEmpty", overview.isEmpty)
            .put("complete", overview.complete)
    }

    /** Return the saved vault URI (SharedPreferences), or null if none / permission revoked. */
    @PluginMethod
    fun getSavedFolder(call: PluginCall) {
        val uriStr = context.getSharedPreferences(PREFS_NAME, 0).getString(PREF_KEY, null)
        if (uriStr == null) {
            call.resolve(JSObject().put("uri", JSObject.NULL))
            return
        }
        val uri = Uri.parse(uriStr)
        val stillHeld = context.contentResolver.persistedUriPermissions.any {
            it.uri == uri && it.isReadPermission && it.isWritePermission
        }
        call.resolve(JSObject().put("uri", if (stillHeld) uriStr else JSObject.NULL))
    }

    /**
     * Activate a vault URI, remember it as the current vault and repair what an
     * interrupted save may have left behind.
     */
    @PluginMethod
    fun setRoot(call: PluginCall) {
        val uriStr = call.getString("uri") ?: run { call.reject("uri required"); return }
        try {
            val uri = Uri.parse(uriStr)
            val vault = open(uri)
            persistUri(uri)
            val store = EtagStore(context)
            vault.recover(store.loadLegacy())
            store.clearLegacy()
        } catch (e: Exception) {
            // Opening reports an unreadable folder itself; recovery runs again next time.
            Log.w("VaultPlugin", "recovery failed: ${e.message}")
        }
        call.resolve()
    }

    // ── VaultFS methods ───────────────────────────────────────────────────────

    @PluginMethod
    fun readFile(call: PluginCall) = withPath(call) { path ->
        val bytes = vault().read(path) ?: throw FileNotFoundException("ENOENT: $path")
        JSObject().put("content", bytes.toString(Charsets.UTF_8))
    }

    @PluginMethod
    fun writeFile(call: PluginCall) = withPath(call) { path ->
        val content = call.getString("content") ?: throw IllegalArgumentException("content required")
        vault().write(path, content.toByteArray(Charsets.UTF_8))
        null
    }

    /** Rename a file or folder within the same directory, replacing an existing target (see [VaultFiles.rename]). */
    @PluginMethod
    fun renameFile(call: PluginCall) = withPath(call, "from") { from ->
        val to = call.getString("to") ?: throw IllegalArgumentException("to required")
        vault().rename(from, to)
        null
    }

    /** Move a file or folder to another folder (see [VaultFiles.move]). */
    @PluginMethod
    fun moveFile(call: PluginCall) = withPath(call, "from") { from ->
        val to = call.getString("to") ?: throw IllegalArgumentException("to required")
        vault().move(from, to)
        null
    }

    @PluginMethod
    fun deleteFile(call: PluginCall) = withPath(call) { path ->
        vault().delete(path)
        null
    }

    /** List one level of a directory. Rejects if the listing is unavailable or incomplete. */
    @PluginMethod
    fun listDirectory(call: PluginCall) = withPath(call) { path ->
        val entries = JSArray()
        for (doc in vault().list(path)) {
            val entry = JSObject()
                .put("name", doc.name)
                .put("path", VaultFiles.join(path, doc.name))
                .put("isDirectory", doc.isDir)
            if (doc.mtime > 0) entry.put("mtime", doc.mtime)
            entries.put(entry)
        }
        JSObject().put("entries", entries)
    }

    @PluginMethod
    fun exists(call: PluginCall) = withPath(call) { path ->
        JSObject().put("exists", vault().exists(path))
    }

    @PluginMethod
    fun mkdir(call: PluginCall) = withPath(call) { path ->
        vault().mkdir(path)
        null
    }

    @PluginMethod
    fun stat(call: PluginCall) = withPath(call) { path ->
        val doc = vault().stat(path) ?: throw FileNotFoundException("ENOENT: $path")
        JSObject().put("mtime", doc.mtime)
    }

    @PluginMethod
    fun writeBinaryFile(call: PluginCall) = withPath(call) { path ->
        val base64 = call.getString("base64") ?: throw IllegalArgumentException("base64 required")
        vault().write(path, Base64.decode(base64, Base64.DEFAULT))
        null
    }

    @PluginMethod
    fun readBinaryFile(call: PluginCall) = withPath(call) { path ->
        val bytes = vault().read(path) ?: throw FileNotFoundException("ENOENT: $path")
        JSObject().put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    /** Open a file with the app the user has installed for its type. */
    @PluginMethod
    fun openFile(call: PluginCall) = withPath(call) { path ->
        val doc = vault().stat(path) ?: throw FileNotFoundException("ENOENT: $path")
        val uri = tree!!.uriOf(doc.id)
        view(uri)
        null
    }

    private fun view(uri: Uri) {
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, context.contentResolver.getType(uri) ?: "*/*")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            activity.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            throw IOException("no installed app can open this kind of file")
        }
    }

    // ── Files outside the vault ───────────────────────────────────────────────

    /** Lets the user choose any file. The app keeps read access, so that a link to it works later. */
    @PluginMethod
    fun pickFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        startActivityForResult(call, intent, "pickFileResult")
    }

    @ActivityCallback
    @Suppress("unused")
    private fun pickFileResult(call: PluginCall, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            call.resolve(JSObject().put("uri", JSObject.NULL).put("name", ""))
            return
        }
        val kept = context.contentResolver.persistedUriPermissions
        if (kept.none { it.uri == uri } && !mayLinkAnotherFile(kept.size, Build.VERSION.SDK_INT)) {
            call.reject("too many files outside the vault are linked. Copy it into the vault folder first.")
            return
        }
        try {
            context.contentResolver
                .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            call.resolve(JSObject().put("uri", uri.toString()).put("name", displayName(uri)))
        } catch (_: SecurityException) {
            call.reject("its app does not give lasting access to it. Save it on the device first.")
        }
    }

    /**
     * Opens a file linked with [pickFile]. Notes come from other devices as well, so any
     * other address in a link is refused.
     */
    @PluginMethod
    fun openDocument(call: PluginCall) = withPath(call, "uri") { link ->
        // The link has more characters encoded than the address the permission is stored for.
        val wanted = Uri.decode(link)
        val permission = context.contentResolver.persistedUriPermissions.firstOrNull {
            it.isReadPermission && Uri.decode(it.uri.toString()) == wanted
        } ?: throw IOException("this file was linked on another device, or access to it was lost")
        view(permission.uri)
        null
    }

    // ── "Open with" from other apps ───────────────────────────────────────────

    /** The file another app asked us to open, until the page takes it. */
    private var openedFile: Uri? = null

    /** Also called with the intent that starts the app. */
    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        val uri = intent.data
        if (intent.action != Intent.ACTION_VIEW || uri?.scheme != "content") return
        // Started again from the list of recent apps: that file was opened before.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        openedFile = uri
        notifyListeners("fileOpened", null)
    }

    @PluginMethod
    fun takeOpenedFile(call: PluginCall) {
        val uri = openedFile
        openedFile = null
        if (uri == null) {
            call.resolve(JSObject().put("file", JSObject.NULL))
            return
        }
        try {
            val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytesUpTo(MAX_OPENED_BYTES) }
                ?: throw IOException("the file cannot be read")
            val file = JSObject()
                .put("uri", uri.toString())
                .put("name", displayName(uri))
                .put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
            call.resolve(JSObject().put("file", file))
        } catch (e: Exception) {
            call.reject("Cannot open the file: ${e.message}")
        }
    }

    // ── Export ────────────────────────────────────────────────────────────────

    /** Lets the user choose where to save, then writes the vault there as a zip. */
    @PluginMethod
    fun exportZip(call: PluginCall) {
        if (files == null) {
            call.reject("No vault folder open")
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/zip")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name") ?: "vault.zip")
        startActivityForResult(call, intent, "exportZipResult")
    }

    @ActivityCallback
    @Suppress("unused")
    private fun exportZipResult(call: PluginCall, result: ActivityResult) {
        val target = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || target == null) {
            call.resolve(JSObject().put("name", JSObject.NULL))
            return
        }
        // Not on the plugin thread: saves and other calls go on during a long export.
        thread(name = "notes-export") {
            val resolver = context.contentResolver
            try {
                val out = resolver.openOutputStream(target, "wt")
                    ?: throw IOException("the chosen file cannot be written")
                out.use { exportVault(vault(), it, DocumentsContract.getDocumentId(target)) }
                call.resolve(JSObject().put("name", displayName(target)))
            } catch (e: Throwable) { // also OutOfMemoryError for a huge attachment
                try {
                    DocumentsContract.deleteDocument(resolver, target)
                } catch (_: Exception) {
                    // An incomplete file stays behind; the error below is reported anyway.
                }
                call.reject(e.message ?: e.toString())
            }
        }
    }

    private fun displayName(uri: Uri): String {
        val columns = arrayOf(OpenableColumns.DISPLAY_NAME)
        val name = try {
            context.contentResolver.query(uri, columns, null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        } catch (_: Exception) {
            null
        }
        return name ?: "the chosen file"
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    /** Runs a call that takes a path, turning every failure into a rejection. */
    private inline fun withPath(call: PluginCall, key: String = "path", block: (String) -> JSObject?) {
        val path = call.getString(key) ?: run { call.reject("$key required"); return }
        try {
            val result = block(path)
            if (result == null) call.resolve() else call.resolve(result)
        } catch (e: Exception) {
            call.reject("${call.methodName} failed: ${e.message}")
        }
    }

    private fun persistUri(uri: Uri) {
        context.getSharedPreferences(PREFS_NAME, 0).edit()
            .putString(PREF_KEY, uri.toString())
            .apply()
    }
}

/** Everything in the stream; throws if that is more than [limit] bytes. */
internal fun InputStream.readBytesUpTo(limit: Int): ByteArray {
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
    while (true) {
        val count = read(buffer)
        if (count < 0) return out.toByteArray()
        if (out.size() + count > limit) throw IOException("it is too large for a note")
        out.write(buffer, 0, count)
    }
}
