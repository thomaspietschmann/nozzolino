package app.notes.mobile

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/** Preference key for one vault + server combination, so that switching either is safe. */
fun etagScope(vaultUri: String, serverUrl: String): String =
    "etags:" + sha256Hex("$vaultUri\n${serverUrl.trimEnd('/')}".toByteArray())

fun encodeEtags(etags: Map<String, String>): String = JSONObject(etags).toString()

fun decodeEtags(raw: String?): MutableMap<String, String> {
    val out = HashMap<String, String>()
    if (raw == null) return out
    try {
        val obj = JSONObject(raw)
        for (key in obj.keys()) out[key] = obj.getString(key)
    } catch (_: JSONException) {
        // Starting without etags is safe: differing files become conflicts, not overwrites.
        out.clear()
    }
    return out
}

/** Last synced etag per path. Shared by the native pass and the JS engine. */
class EtagStore(context: Context) {
    private companion object {
        /** Unscoped map written by older versions of the native service. */
        const val KEY_LEGACY = "etag_map"
    }

    private val prefs = context.getSharedPreferences("sync_state", 0)

    fun load(scope: String): MutableMap<String, String> = decodeEtags(prefs.getString(scope, null))

    fun save(scope: String, etags: Map<String, String>) {
        prefs.edit().putString(scope, encodeEtags(etags)).apply()
    }

    fun loadLegacy(): Map<String, String> = decodeEtags(prefs.getString(KEY_LEGACY, null))

    fun clearLegacy() {
        prefs.edit().remove(KEY_LEGACY).apply()
    }
}
