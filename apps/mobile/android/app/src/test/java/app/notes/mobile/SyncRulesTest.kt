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

    @Test
    fun massDeletes() {
        assertEquals(false, isMassDelete(deletes = 0, knownCount = 9, localCount = 0, serverCount = 0))
        assertEquals(true, isMassDelete(deletes = 1, knownCount = 1, localCount = 0, serverCount = 1))
        assertEquals(true, isMassDelete(deletes = 3, knownCount = 3, localCount = 3, serverCount = 0))
        assertEquals(false, isMassDelete(deletes = 5, knownCount = 6, localCount = 1, serverCount = 6))
        assertEquals(true, isMassDelete(deletes = 6, knownCount = 10, localCount = 4, serverCount = 10))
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
