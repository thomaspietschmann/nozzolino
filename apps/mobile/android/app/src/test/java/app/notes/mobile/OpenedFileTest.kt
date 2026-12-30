package app.notes.mobile

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class OpenedFileTest {
    @Test
    fun readsOnlyFilesOfSensibleSize() {
        val bytes = ByteArray(20_000) { it.toByte() }
        assertArrayEquals(bytes, bytes.inputStream().readBytesUpTo(bytes.size))
        assertThrows(IOException::class.java) { bytes.inputStream().readBytesUpTo(bytes.size - 1) }
    }
}
