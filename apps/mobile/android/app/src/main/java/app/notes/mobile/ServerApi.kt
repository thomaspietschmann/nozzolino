package app.notes.mobile

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** [etag] is what the server claims for [bytes]; null if a proxy dropped the header. */
class Download(val bytes: ByteArray, val etag: String?)

/** The sync server's file API. Every method throws on network and unexpected HTTP errors. */
interface ServerApi {
    /** Path to etag of every file on the server. */
    fun list(): Map<String, String>

    /** File content, or null if it no longer exists. */
    fun get(path: String): Download?

    /**
     * Returns false if the server version is not [ifMatch] (409). Null means that the file
     * must not exist on the server yet.
     */
    fun put(path: String, bytes: ByteArray, ifMatch: String?): Boolean

    /** Returns false if the server version is not [ifMatch] (409). */
    fun delete(path: String, ifMatch: String): Boolean
}

/**
 * Whether the server has to prove itself before it gets the token: over plain HTTP anybody can
 * answer at the address, e.g. in a hotel network. Mirrors serverProof.ts in packages/sync.
 */
fun needsProof(serverUrl: String): Boolean {
    val url: HttpUrl = serverUrl.trim().toHttpUrlOrNull() ?: return false
    val isLoopback = url.host == "localhost" || url.host == "::1" ||
        Regex("""127\.\d+\.\d+\.\d+""").matches(url.host)
    return !url.isHttps && !isLoopback
}

/** What only a server that knows the token can answer. Same as in server/src/auth.ts. */
fun serverProof(token: String, challenge: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(token.trim().toByteArray(), "HmacSHA256"))
    return mac.doFinal("notes-app sync server\n$challenge".toByteArray())
        .joinToString("") { "%02x".format(it) }
}

/** The client is made for one pass; [needsProof] only differs from the default in tests. */
class HttpServerApi(
    private val http: OkHttpClient,
    baseUrl: String,
    private val token: String,
    private val needsProof: Boolean = needsProof(baseUrl),
    private val now: () -> Long = System::nanoTime,
) : ServerApi {
    private companion object {
        /** During a long pass the device may get into another network. */
        const val PROOF_LIFETIME_NS = 30_000_000_000L
    }

    private val apiUrl = "${baseUrl.trimEnd('/')}/api"
    private val filesUrl = "$apiUrl/files"
    private var provenAt: Long? = null

    /** Following a redirect would let another device pass on the proof of the right server. */
    private val direct = http.newBuilder().followRedirects(false).build()

    /** Throws instead of sending the token to a server that has not proven itself. */
    private fun request(path: String? = null): Request.Builder {
        if (needsProof && provenAt.let { it == null || now() - it >= PROOF_LIFETIME_NS }) prove()
        return Request.Builder()
            .url(if (path == null) filesUrl else "$filesUrl/${encodePath(path)}")
            .header("Authorization", "Bearer $token")
    }

    private fun prove() {
        provenAt = null
        val challenge = ByteArray(16).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
        val health = Request.Builder().url("$apiUrl/health?challenge=$challenge").build()
        direct.newCall(health).execute().use { res ->
            requireSuccess(res)
            if (JSONObject(res.body.string()).optString("proof") != serverProof(token, challenge)) {
                throw IOException("the server did not prove that it knows the token")
            }
        }
        provenAt = now()
    }

    /** Encode each path segment but keep the slashes (matches SyncClient.encodePath). */
    private fun encodePath(path: String): String =
        path.split('/').joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }

    private fun requireSuccess(res: Response) {
        if (!res.isSuccessful) throw IOException("${res.request.method} failed: ${res.code}")
        // OkHttp follows a redirected PUT or DELETE as a GET, which changes nothing.
        val sent = generateSequence(res) { it.priorResponse }.last().request.method
        if (res.request.method != sent) throw IOException("$sent was redirected")
    }

    override fun list(): Map<String, String> =
        http.newCall(request().get().build()).execute().use { res ->
            requireSuccess(res)
            // Malformed entries throw: a partial listing would look like deletions.
            val entries = JSONArray(res.body.string())
            (0 until entries.length()).associate { i ->
                val entry = entries.getJSONObject(i)
                entry.getString("path") to entry.getString("etag")
            }
        }

    override fun get(path: String): Download? =
        http.newCall(request(path).get().build()).execute().use { res ->
            if (res.code == 404) return null
            requireSuccess(res)
            // Proxies may quote the etag or mark it weak.
            val etag = res.header("ETag")?.removePrefix("W/")?.trim('"')
            Download(res.body.bytes(), etag?.ifEmpty { null })
        }

    override fun put(path: String, bytes: ByteArray, ifMatch: String?): Boolean {
        val req = request(path).put(bytes.toRequestBody("application/octet-stream".toMediaType()))
        if (ifMatch != null) req.header("If-Match", ifMatch) else req.header("If-None-Match", "*")
        return http.newCall(req.build()).execute().use { res ->
            if (res.code == 409) return false
            requireSuccess(res)
            true
        }
    }

    override fun delete(path: String, ifMatch: String): Boolean =
        http.newCall(request(path).delete().header("If-Match", ifMatch).build()).execute().use { res ->
            if (res.code == 409) return false
            if (res.code != 404) requireSuccess(res)
            true
        }
}
