package app.notes.mobile

import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Headers
import okhttp3.Headers.Companion.headersOf
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

class HttpServerApiTest {
    private val http = MockWebServer()
    private lateinit var api: HttpServerApi

    @Before
    fun setUp() {
        http.start()
        api = HttpServerApi(OkHttpClient(), http.url("/").toString(), "secret")
    }

    @After
    fun tearDown() = http.close()

    private fun reply(code: Int, body: String = "", headers: Headers = headersOf()) {
        http.enqueue(MockResponse(code, headers, body))
    }

    @Test
    fun listsFiles() {
        reply(200, """[{"path":"a/b.md","etag":"1","mtime":5}]""")
        assertEquals(mapOf("a/b.md" to "1"), api.list())
        val request = http.takeRequest()
        assertEquals("/api/files", request.target)
        assertEquals("Bearer secret", request.headers["Authorization"])
    }

    @Test
    fun incompleteListingsAreErrors() {
        for (body in listOf("""[{"path":"a.md"}]""", """[{"path":"a.md","etag":"1"}""", "<html>")) {
            reply(200, body)
            assertThrows(Exception::class.java) { api.list() }
        }
        reply(500)
        assertThrows(IOException::class.java) { api.list() }
    }

    @Test
    fun pathsAreEncodedPerSegment() {
        reply(200, "x")
        api.get("Ä b/100% #1+?.md")
        assertEquals("/api/files/%C3%84%20b/100%25%20%231%2B%3F.md", http.takeRequest().target)
    }

    @Test
    fun downloadsCarryTheBareEtag() {
        for ((header, etag) in listOf("abc" to "abc", "\"abc\"" to "abc", "W/\"abc\"" to "abc", null to null)) {
            reply(200, "x", if (header != null) headersOf("ETag", header) else headersOf())
            assertEquals(etag, api.get("a.md")!!.etag)
        }
    }

    @Test
    fun missingFileIsNull() {
        reply(404)
        assertNull(api.get("a.md"))
    }

    @Test
    fun putReportsConflicts() {
        reply(200, """{"etag":"2"}""")
        assertTrue(api.put("a.md", "x".toByteArray(), "1"))
        assertEquals("1", http.takeRequest().headers["If-Match"])
        reply(409, "server content")
        assertFalse(api.put("a.md", "x".toByteArray(), "1"))
    }

    @Test
    fun newFilesNeverReplaceAServerFile() {
        reply(200, """{"etag":"2"}""")
        assertTrue(api.put("a.md", "x".toByteArray(), null))
        val request = http.takeRequest()
        assertEquals("*", request.headers["If-None-Match"])
        assertNull(request.headers["If-Match"])
    }

    @Test
    fun redirectedWritesAreNotMistakenForSuccess() {
        for (write in listOf({ api.put("a.md", "new".toByteArray(), "1") }, { api.delete("a.md", "1") })) {
            reply(301, headers = headersOf("Location", "/moved"))
            reply(200, "old content")
            assertThrows(IOException::class.java) { val _ = write() }
        }
    }

    @Test
    fun deleteSendsIfMatchAndReportsConflicts() {
        reply(204)
        assertTrue(api.delete("a.md", "1"))
        val request = http.takeRequest()
        assertEquals("DELETE", request.method)
        assertEquals("1", request.headers["If-Match"])
        reply(404)
        assertTrue(api.delete("a.md", "1"))
        reply(409)
        assertFalse(api.delete("a.md", "1"))
        reply(500)
        assertThrows(IOException::class.java) { api.delete("a.md", "1") }
    }

    @Test
    fun proofIsNeededForPlainHttpToOtherDevices() {
        for (url in listOf("http://192.168.1.10:8080", "HTTP://nas.lan", "http://127.0.0.1.example")) {
            assertEquals(url, true, needsProof(url))
        }
        for (url in listOf("https://notes.example", "http://localhost:8080", "http://127.0.0.1:1", "http://[::1]")) {
            assertEquals(url, false, needsProof(url))
        }
    }

    @Test
    fun proofIsTheValueOfTheServer() {
        // Also in server/test/health.test.ts and serverProof.test.ts.
        assertEquals(
            "e1599fca19e26710d1675d55606568918da0d5725822e10af5c251cd970f1d58",
            serverProof("secret", "0123456789abcdef0123456789abcdef"),
        )
    }

    @Test
    fun proofFetchedThroughARedirectIsRefused() {
        serve("secret")
        MockWebServer().use { other ->
            other.start()
            other.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.url.queryParameter("challenge") == null) return MockResponse(200, headersOf(), "[]")
                    return MockResponse(302, headersOf("Location", http.url(request.target).toString()))
                }
            }
            val api = HttpServerApi(OkHttpClient(), other.url("/").toString(), "secret", needsProof = true)
            assertThrows(IOException::class.java) { api.list() }
            assertEquals(1, other.requestCount)
            assertNull(other.takeRequest().headers["Authorization"])
        }
    }

    /** Answers like a server that knows [token], or like another device if that is null. */
    private fun serve(token: String?) {
        http.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val challenge = request.url.queryParameter("challenge")
                if (challenge == null) return MockResponse(200, headersOf(), "[]")
                val proof = token?.let { ""","proof":"${serverProof(it, challenge)}"""" } ?: ""
                return MockResponse(200, headersOf(), """{"ok":true$proof}""")
            }
        }
    }

    @Test
    fun theTokenOnlyGoesToAServerThatKnowsIt() {
        var time = 0L
        val api = HttpServerApi(OkHttpClient(), http.url("/").toString(), "secret", true) { time }
        for (other in listOf(null, "other")) {
            serve(other)
            assertThrows(IOException::class.java) { api.list() }
            assertThrows(IOException::class.java) { api.put("a.md", "x".toByteArray(), null) }
            repeat(2) { assertNull(http.takeRequest().headers["Authorization"]) }
        }
        serve("secret")
        api.list()
        api.list()
        assertEquals("/api/health", http.takeRequest().url.encodedPath)
        repeat(2) { assertEquals("Bearer secret", http.takeRequest().headers["Authorization"]) }

        // Later, in another network.
        time += 60_000_000_000
        serve(null)
        assertThrows(IOException::class.java) { api.list() }
        assertNull(http.takeRequest().headers["Authorization"])
        assertEquals(8, http.requestCount)
    }
}
