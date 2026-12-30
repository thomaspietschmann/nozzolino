package app.notes.mobile

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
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
    fun tearDown() = http.shutdown()

    private fun reply(code: Int, body: String = "") {
        http.enqueue(MockResponse().setResponseCode(code).setBody(body))
    }

    @Test
    fun listsFiles() {
        reply(200, """[{"path":"a/b.md","etag":"1","mtime":5}]""")
        assertEquals(mapOf("a/b.md" to "1"), api.list())
        val request = http.takeRequest()
        assertEquals("/api/files", request.path)
        assertEquals("Bearer secret", request.getHeader("Authorization"))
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
        assertEquals("/api/files/%C3%84%20b/100%25%20%231%2B%3F.md", http.takeRequest().path)
    }

    @Test
    fun downloadsCarryTheBareEtag() {
        for ((header, etag) in listOf("abc" to "abc", "\"abc\"" to "abc", "W/\"abc\"" to "abc", null to null)) {
            val response = MockResponse().setBody("x")
            if (header != null) response.setHeader("ETag", header)
            http.enqueue(response)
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
        assertEquals("1", http.takeRequest().getHeader("If-Match"))
        reply(409, "server content")
        assertFalse(api.put("a.md", "x".toByteArray(), "1"))
    }

    @Test
    fun newFilesNeverReplaceAServerFile() {
        reply(200, """{"etag":"2"}""")
        assertTrue(api.put("a.md", "x".toByteArray(), null))
        val request = http.takeRequest()
        assertEquals("*", request.getHeader("If-None-Match"))
        assertNull(request.getHeader("If-Match"))
    }

    @Test
    fun redirectedWritesAreNotMistakenForSuccess() {
        for (write in listOf({ api.put("a.md", "new".toByteArray(), "1") }, { api.delete("a.md", "1") })) {
            http.enqueue(MockResponse().setResponseCode(301).setHeader("Location", "/moved"))
            reply(200, "old content")
            assertThrows(IOException::class.java) { write() }
        }
    }

    @Test
    fun deleteSendsIfMatchAndReportsConflicts() {
        reply(204)
        assertTrue(api.delete("a.md", "1"))
        val request = http.takeRequest()
        assertEquals("DELETE", request.method)
        assertEquals("1", request.getHeader("If-Match"))
        reply(404)
        assertTrue(api.delete("a.md", "1"))
        reply(409)
        assertFalse(api.delete("a.md", "1"))
        reply(500)
        assertThrows(IOException::class.java) { api.delete("a.md", "1") }
    }
}
