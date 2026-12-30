package app.notes.mobile

import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class ManifestTest {
    private fun parse(path: String): Element =
        DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(path)).documentElement

    /** The sync token and etags must not leave the device through backup or device transfer. */
    @Test
    fun appDataIsExcludedFromBackupAndTransfer() {
        val app = parse("src/main/AndroidManifest.xml").getElementsByTagName("application").item(0) as Element
        assertEquals("false", app.getAttribute("android:allowBackup"))
        assertEquals("@xml/data_extraction_rules", app.getAttribute("android:dataExtractionRules"))

        val rules = parse("src/main/res/xml/data_extraction_rules.xml")
        for (section in listOf("cloud-backup", "device-transfer")) {
            val excludes = (rules.getElementsByTagName(section).item(0) as Element)
                .getElementsByTagName("exclude")
            val domains = (0 until excludes.length)
                .map { excludes.item(it) as Element }
                .filter { it.getAttribute("path") == "." }
                .map { it.getAttribute("domain") }
            assertEquals(setOf("root", "file", "database", "sharedpref", "external"), domains.toSet())
        }
    }

    @Test
    fun otherAppsCanOpenMarkdownFiles() {
        val filters = parse("src/main/AndroidManifest.xml").getElementsByTagName("intent-filter")
        val view = (0 until filters.length).map { filters.item(it) as Element }.single {
            val action = it.getElementsByTagName("action").item(0) as Element
            action.getAttribute("android:name") == "android.intent.action.VIEW"
        }
        val data = view.getElementsByTagName("data")
        val accepted = (0 until data.length).map { data.item(it) as Element }
            .map { it.getAttribute("android:scheme") to it.getAttribute("android:mimeType") }
        assertEquals(listOf("content" to "text/markdown", "content" to "text/x-markdown"), accepted)
    }
}
