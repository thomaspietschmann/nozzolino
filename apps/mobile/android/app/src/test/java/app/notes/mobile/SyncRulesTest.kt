package app.notes.mobile

import app.notes.mobile.SyncAction.ACKNOWLEDGE
import app.notes.mobile.SyncAction.CONFLICT
import app.notes.mobile.SyncAction.DELETE_LOCAL
import app.notes.mobile.SyncAction.DELETE_REMOTE
import app.notes.mobile.SyncAction.FORGET
import app.notes.mobile.SyncAction.PULL
import app.notes.mobile.SyncAction.PUSH
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class SyncRulesTest {
    @Test
    fun decisionTable() {
        // local, known, server
        val table = mapOf(
            Triple("a", null, "a") to ACKNOWLEDGE,
            Triple("b", "a", "b") to ACKNOWLEDGE,
            Triple("a", "a", "b") to PULL,
            Triple("b", "a", "a") to PUSH,
            Triple("b", "a", "c") to CONFLICT,
            Triple("a", null, "b") to CONFLICT,
            Triple(null, null, "a") to PULL,
            Triple("a", null, null) to PUSH,
            Triple(null, "a", "a") to DELETE_REMOTE,
            Triple("a", "a", null) to DELETE_LOCAL,
            // An edit beats a delete.
            Triple(null, "a", "b") to PULL,
            Triple("b", "a", null) to PUSH,
            Triple(null, "a", null) to FORGET,
        )
        for ((state, expected) in table) {
            assertEquals("$state", expected, decide(state.first, state.second, state.third))
        }
    }

    @Test
    fun syncablePaths() {
        val expected = mapOf(
            "note.md" to true,
            "a/b.md" to true,
            "Note/uuid.png" to true,
            "files/doc.pdf" to true,
            "X.sync-conflict-20260101-120000-LOCAL.md" to false,
            "a/X.sync-conflict-20260101-120000-LOCAL.md" to false,
            ".x.md.tmp" to false,
            "x.tmp" to false,
            ".obsidian/app.json" to false,
            "a/.trash/b.md" to false,
            "../outside.md" to false,
            "/absolute.md" to false,
            "" to false,
        )
        for ((path, syncable) in expected) assertEquals(path, syncable, isSyncable(path))
    }

    /** The same addresses as in serverUrl.test.ts. */
    @Test
    fun plainHttpIsOnlyForPrivateAddresses() {
        val allowed = listOf(
            "https://notes.example.com", "http://10.0.0.2:8080", " HTTP://10.0.0.2:8080 ",
            "http://192.168.1.5", "http://172.16.0.1", "http://172.31.255.1",
            "http://100.64.0.7:8080", "http://[fd00::2]:8080", "http://[fe80::1]",
            "http://nas.lan:8080", "http://server.home.arpa", "http://localhost:8080",
        )
        val refused = listOf(
            "http://notes.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1",
            "http://192.169.1.1", "http://10.0.0.2.example.com", "http://10.0.0.2@example.com",
            "http://evil-lan", "http://fd00.example.com", "http://[2001:db8::1]", "ftp://10.0.0.2",
            "10.0.0.2:8080", "",
        )
        for (url in allowed) assertEquals(url, true, serverUrlAllowed(url))
        for (url in refused) assertEquals(url, false, serverUrlAllowed(url))
        assertEquals(true, SyncConfig("server", "http://10.0.0.2", "t", "content://v").isRunnable)
        assertEquals(false, SyncConfig("server", "http://8.8.8.8", "t", "content://v").isRunnable)
    }

    @Test
    fun massDeletes() {
        assertEquals(false, isMassDelete(deletes = 0, knownCount = 9, localCount = 0, serverCount = 0))
        assertEquals(true, isMassDelete(deletes = 1, knownCount = 1, localCount = 0, serverCount = 1))
        assertEquals(true, isMassDelete(deletes = 3, knownCount = 3, localCount = 3, serverCount = 0))
        assertEquals(false, isMassDelete(deletes = 3, knownCount = 4, localCount = 1, serverCount = 4))
        assertEquals(true, isMassDelete(deletes = 4, knownCount = 7, localCount = 3, serverCount = 7))
        assertEquals(false, isMassDelete(deletes = 6, knownCount = 100, localCount = 94, serverCount = 100))
    }

    @Test
    fun etagMatchesTheServer() {
        // printf hello | shasum -a 256
        assertEquals("2cf24dba5fb0a30e", etagOf("hello".toByteArray()))
    }

    @Test
    fun etagScopeSeparatesVaultsAndServers() {
        val scope = etagScope("content://vault", "https://a.example")
        assertEquals(scope, etagScope("content://vault", "https://a.example/"))
        assertNotEquals(scope, etagScope("content://other", "https://a.example"))
        assertNotEquals(scope, etagScope("content://vault", "https://b.example"))
    }

    @Test
    fun etagsSurviveEncoding() {
        val etags = mapOf("a/ä \"b\".md" to "1", "c.md" to "2")
        assertEquals(etags, decodeEtags(encodeEtags(etags)))
        assertEquals(emptyMap<String, String>(), decodeEtags(null))
        assertEquals(emptyMap<String, String>(), decodeEtags("{broken"))
    }
}
